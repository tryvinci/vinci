from __future__ import annotations

import logging
import math
import os
import re
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import quote

from vinci_core.catalog import Catalog
from vinci_core.cost import (
    asked_seconds,
    estimate_from_spec,
    fit_duration,
    idempotency_key,
    resolve_model,
)
from vinci_protocol.enums import ErrorCode, JobState
from vinci_protocol.models import (
    Estimate,
    JobRequest,
    JobStatus,
    ModelSpec,
    ProviderAuth,
    ProviderJobRef,
    ProviderManifest,
    VinciError,
)
from vinci_provider_sdk.catalog_provider import CatalogBackedProvider

from vinci_provider_wavespeed.live import LiveRows, live_rows

log = logging.getLogger("vinci.provider.wavespeed")


def _image_input(req: JobRequest) -> str | None:
    # Start-frame keys first: only video runs send them, and they win over `image` (COREPRODUC-644).
    for key in (
        "first_frame_url",
        "start_image_url",
        "image",
        "media",
        "image_url",
    ):
        value = req.inputs.get(key)
        if isinstance(value, str) and value:
            return value
    return None


def _references(req: JobRequest, first: str) -> list[str]:
    """Every reference image, the primary one first (OLF sends ``image_urls``; Studio one image)."""
    urls = req.inputs.get("image_urls")
    more = [x for x in urls if isinstance(x, str) and x] if isinstance(urls, list) else []
    return list(dict.fromkeys([first, *more]))


# Edit routes that take a list of references (`images`), and the most each takes (Wavespeed API
# docs, checked 2026-11-09): the route suffix to add for an edit, and the limit.
_LIST_ROUTES = {"bytedance/seedream-v4.5": ("/edit", 10), "google/nano-banana-pro/edit": ("", 14)}
# Seedream sets its shape only with `size` ("width*height", default 2048*2048); it has no
# `aspect_ratio` (Wavespeed API docs, checked 2026-11-10). Sizes the docs suggest, else about
# 2048*2048 pixels in the asked shape, in steps of 16 (COREPRODUC-566).
_SEEDREAM_SIZES = {"1:1": "2048*2048", "16:9": "2560*1440", "9:16": "1440*2560", "4:3": "2688*2016",
                   "3:4": "2016*2688", "3:2": "2688*1792", "2:3": "1792*2688"}  # fmt: skip


def _covered(endpoints: dict[str, str]) -> set[str]:
    """Routes the curated rows drive: their own, the image route a text route swaps to, and a
    list route's edit route. A live row never repeats one: curated rows win (COREPRODUC-827)."""
    routes = set(endpoints.values())
    routes |= {route.replace("/text-to-video", "/image-to-video", 1) for route in routes}
    return routes | {route + suffix for route, (suffix, _) in _LIST_ROUTES.items()}


def _seedream_size(aspect: object) -> str | None:
    """The Seedream `size` for an aspect ratio such as "16:9", or None for a malformed one."""
    w, _, h = str(aspect).partition(":")
    if not (w.isdigit() and h.isdigit() and int(w) and int(h)):
        return None
    if str(aspect) in _SEEDREAM_SIZES:
        return _SEEDREAM_SIZES[str(aspect)]
    shape = int(w) / int(h)
    width = round((2048 * 2048 * shape) ** 0.5 / 16) * 16
    return f"{width}*{round(width / shape / 16) * 16}"


def _pair(value: object, sep: str = "x") -> tuple[int, int] | None:
    """(a, b) from "AxB", "A*B" or "A×B" (or from "a:b" with sep=":"), or None for anything else."""
    a, _, b = str(value or "").replace("×", "x").replace("*", "x").partition(sep)
    if a.strip().isdigit() and b.strip().isdigit() and int(a) and int(b):
        return int(a), int(b)
    return None


# InfiniteTalk bills per second (720p $0.06, 480p $0.03), minimum 3s, cap 10 minutes.
# https://wavespeed.ai/docs/docs-api/wavespeed-ai/infinitetalk
_TALK_MODEL = "wavespeed:infinitetalk:2026-08"
_TALK_PER_SEC = {"480p": 0.03, "720p": 0.06}
# Layer3 bitrate index -> kbps. Index 0 and 15 are invalid. MPEG-2.5 matches MPEG2.
_MP3_KBPS = {
    (3, 1): [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
    (2, 1): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
    (0, 1): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
}
# Version 3 is MPEG1, version 2 is MPEG2, version 0 is MPEG-2.5. Index 3 is reserved.
_MP3_RATE = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]}


def _talk_tier(resolution: Any) -> str:
    if resolution == "480p":
        return "480p"
    return "720p"


def _wav_seconds(blob: bytes) -> float | None:
    if len(blob) < 12 or blob[:4] != b"RIFF" or blob[8:12] != b"WAVE":
        return None
    pos = 12
    byte_rate = 0
    data_size = 0
    while pos + 8 <= len(blob):
        kind = blob[pos : pos + 4]
        size = int.from_bytes(blob[pos + 4 : pos + 8], "little")
        data = blob[pos + 8 : pos + 8 + size]
        if kind == b"fmt " and len(data) >= 12:
            byte_rate = int.from_bytes(data[8:12], "little")
        elif kind == b"data":
            data_size = size
        pos += 8 + size + (size % 2)
    if byte_rate <= 0 or data_size <= 0:
        return None
    return data_size / byte_rate


def _mp3_frame(blob: bytes, i: int) -> tuple[int, int, int] | None:
    """One MPEG layer3 frame: byte length, sample count, and sample rate."""
    if i + 4 > len(blob) or blob[i] != 0xFF or blob[i + 1] & 0xE0 != 0xE0:
        return None
    version = (blob[i + 1] >> 3) & 0x3
    layer = (blob[i + 1] >> 1) & 0x3
    bitrate_index = (blob[i + 2] >> 4) & 0xF
    sample_index = (blob[i + 2] >> 2) & 0x3
    padding = (blob[i + 2] >> 1) & 0x1
    rates = _MP3_KBPS.get((version, layer))
    sample_rates = _MP3_RATE.get(version)
    if rates is None or sample_rates is None or sample_index > 2 or bitrate_index in {0, 15}:
        return None
    kbps = rates[bitrate_index]
    sample_rate = sample_rates[sample_index]
    if kbps <= 0:
        return None
    samples = 1152 if version == 3 else 576
    scale = 144 if version == 3 else 72
    size = scale * kbps * 1000 // sample_rate + padding
    if size < 4 or i + size > len(blob):
        return None
    return size, samples, sample_rate


def _mp3_seconds(blob: bytes) -> float | None:
    """Sum each layer3 frame. A later frame can use a different bitrate."""
    start = 0
    if blob[:3] == b"ID3" and len(blob) >= 10:
        words = blob[6:10]
        size = (
            ((words[0] & 0x7F) << 21)
            | ((words[1] & 0x7F) << 14)
            | ((words[2] & 0x7F) << 7)
            | (words[3] & 0x7F)
        )
        start = 10 + size
    end = min(len(blob) - 4, start + 4096)
    pos = next((i for i in range(start, max(start, end)) if _mp3_frame(blob, i)), None)
    if pos is None:
        return None
    seconds = 0.0
    # Past 600s the bill is capped, so stop reading.
    while seconds < 600:
        frame = _mp3_frame(blob, pos)
        if frame is None:
            break
        size, samples, rate = frame
        seconds += samples / rate
        pos += size
    return seconds or None


def _hint_number(value: Any) -> float | None:
    """Parsed duration hint. ``None`` when it is absent or not a number."""
    if isinstance(value, bool) or value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _hint_seconds(value: Any) -> int | None:
    """Positive duration hint in whole seconds. ``0.5`` becomes ``1``."""
    number = _hint_number(value)
    if number is None or not math.isfinite(number) or number <= 0:
        return None
    return math.ceil(number)


def _remote_audio(value: Any) -> bool:
    return isinstance(value, str) and value.startswith(("http://", "https://", "data:"))


def _as_int(value: Any) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value)
    text = str(value).strip()
    if text.isdigit():
        return int(text)
    return None


class WavespeedProvider(CatalogBackedProvider):
    catalog_name = "wavespeed"
    provider_id = "wavespeed"
    secret_name = "WAVESPEED_API_KEY"
    manifest = ProviderManifest(
        id="wavespeed",
        display_name="Wavespeed",
        auth=ProviderAuth(env_vars=["WAVESPEED_API_KEY"]),
        docs_url="https://wavespeed.ai/docs",
    )

    def __init__(self, api_key: str | None = None, *, cas: Any | None = None) -> None:
        super().__init__(api_key=api_key)
        self._cas = cas

    @property
    def _catalog(self) -> Catalog:
        """The catalog estimate, submit and the model list read: bundled plus live rows."""
        return self.live_catalog()

    @_catalog.setter
    def _catalog(self, value: Catalog) -> None:
        self._bundled = value  # the base class sets the bundled file here

    def live_catalog(self) -> Catalog:
        """The bundled catalog plus the live rows of Wavespeed's model list (COREPRODUC-827).

        Returns:
            The bundled catalog alone without a key, with ``VINCI_LIVE_MODELS=0``, or when the
            list cannot be read; else a copy with the live rows and their routes added.
        """
        live = self._live()
        if not live.models:
            return self._bundled
        bundled = self._bundled
        return Catalog(
            models=[*bundled.models, *live.models],
            snapshot_id=bundled.snapshot_id,
            endpoints={**bundled.endpoints, **live.endpoints},
            source=bundled.source,
        )

    def _live(self) -> LiveRows:
        return live_rows(self._base(), self._api_key, _covered(self._bundled.endpoints))

    def estimate(self, req: JobRequest) -> Estimate:
        spec = resolve_model(self._catalog, req)
        if spec.id != _TALK_MODEL:
            return super().estimate(req)
        key = req.idempotency_key or idempotency_key(spec.id, req.inputs)
        tier = _talk_tier(req.inputs.get("resolution"))
        audio = req.inputs.get("audio")
        # The submit sends the audio and no duration, so a local file wins over a hint.
        heard = self._local_audio_seconds(audio)
        hint = req.inputs.get("duration")
        hint_number = _hint_number(hint)
        seconds = math.ceil(heard) if heard else _hint_seconds(hint)
        # Zero, NaN, and infinity are not lengths. A missing hint is rejected
        # only when a store is configured.
        bad_hint = hint_number is not None and (not math.isfinite(hint_number) or hint_number <= 0)
        remote_unpriced = (
            _remote_audio(audio)
            and not heard
            and (bad_hint or (seconds is None and self._cas is not None))
        )
        if remote_unpriced:
            raise ValueError(
                "infinitetalk needs a positive duration when the audio is a remote URL"
            )
        self._estimated.add(key)
        # Unknown local audio prices one 5s block. A known length uses the documented 3s minimum.
        billed = 5 if seconds is None else min(600, max(3, seconds))
        amount = _TALK_PER_SEC[tier] * billed
        base = estimate_from_spec(spec, billed / 5)
        return base.model_copy(update={"amount": amount, "unit_count": billed / 5})

    def _local_audio_seconds(self, value: Any) -> float | None:
        # A URL is not a digest. The local store raises ValueError on it.
        if (
            not isinstance(value, str)
            or not value
            or value.startswith(("http://", "https://", "data:"))
            or self._cas is None
        ):
            return None
        if not self._cas.exists(value):
            return None
        blob = self._cas.get(value)
        return _wav_seconds(blob) or _mp3_seconds(blob)

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }

    def _base(self) -> str:
        return os.environ.get("WAVESPEED_API_URL", "https://" + "api.wavespeed.ai").rstrip("/")

    def _submit_live(self, req: JobRequest, spec: ModelSpec) -> ProviderJobRef:
        endpoint = self._catalog.endpoint_for(spec.id)
        if not endpoint:
            raise ValueError(f"no endpoint mapping for {spec.id}")
        url = f"{self._base()}/api/v3/{endpoint}"
        payload: dict[str, Any] = {}
        if spec.live:
            # Its own branch: no route swap, no size or tier rules of the curated rows.
            payload = self._live_payload(req, spec, endpoint)
        elif endpoint.endswith("seedvr2/image"):
            image = self._provider_image(_image_input(req))
            if not image:
                raise ValueError("seedvr2 image upscale needs a still")
            target = str(
                req.inputs.get("resolution") or req.inputs.get("target_resolution") or "4k"
            ).lower()
            if target not in {"2k", "4k", "8k"}:
                target = "4k"
            payload["image"] = image
            payload["target_resolution"] = target
        elif endpoint == "wavespeed-ai/infinitetalk":
            # InfiniteTalk lip-syncs a still or a video to `audio`; video has its own v2v route.
            audio = self._provider_image(req.inputs.get("audio"))
            if not audio:
                raise ValueError("infinitetalk needs an audio track")
            video = req.inputs.get("video")
            if isinstance(video, str) and video:
                url += "/video-to-video"
                payload["video"] = self._provider_image(video)
            else:
                image = self._provider_image(_image_input(req))
                if not image:
                    raise ValueError("infinitetalk needs a still or a video")
                payload["image"] = image
            payload["audio"] = audio
            prompt = req.inputs.get("prompt")
            if isinstance(prompt, str) and prompt.strip():
                payload["prompt"] = prompt.strip()
            # Studio's catalog lists this model as 1280x720; Wavespeed wants 480p or 720p.
            # An omitted resolution is the displayed 720p default, not Wavespeed's 480p.
            resolution = req.inputs.get("resolution")
            if resolution in {None, "", "1280x720"}:
                resolution = "720p"
            if resolution in {"480p", "720p"}:
                payload["resolution"] = resolution
        elif "/reference-to-video" in endpoint:
            # Seedance reference mode (COREPRODUC-732): a pin video carries the camera and the
            # timing, pictures carry the look. It has no first frame: the two modes do not mix.
            # Wavespeed tags media "@Video 1", "@Image 1"; OLF writes "@Video1", "@Image1".
            text = re.sub(r"@(Video|Image|Audio)(\d)", r"@\1 \2", self.prompt_text(req))
            payload["prompt"] = text
            videos = [v for v in req.inputs.get("reference_videos") or [] if isinstance(v, str)]
            images = [v for v in req.inputs.get("reference_images") or [] if isinstance(v, str)]
            if not videos:
                raise ValueError("a reference video render needs reference_videos")
            payload["reference_videos"] = [self._provider_image(v) or v for v in videos[:3]]
            payload["reference_images"] = [self._provider_image(v) or v for v in images[:9]]
            duration = _as_int(req.inputs.get("duration"))
            if duration is not None:
                payload["duration"] = duration
            if req.inputs.get("aspect_ratio"):
                payload["aspect_ratio"] = str(req.inputs["aspect_ratio"])
            resolution = str(req.inputs.get("resolution") or "480p")  # the catalog row's tier
            payload["resolution"] = resolution if resolution in {"480p", "720p"} else "480p"
            payload["generate_audio"] = False  # a show adds dialogue and sound itself
        else:
            payload["prompt"] = self.prompt_text(req)
            first = _image_input(req)
            listed = bool(first) and endpoint in _LIST_ROUTES  # these routes read every reference
            image = None if listed else self._provider_image(first)
            if image and "/text-to-video" in endpoint:
                # t2v+i2v models: the text route drops the still, so send it to the image route.
                # Keeps a variant suffix (text-to-video-turbo -> image-to-video-turbo). Rewrites the
                # endpoint only, never the base URL (WAVESPEED_API_URL can be any host).
                route = endpoint.replace("/text-to-video", "/image-to-video", 1)
                url = f"{self._base()}/api/v3/{route}"
            if listed and first:
                # Seedream edits live on /edit; both routes take `images`, not `image`.
                suffix, limit = _LIST_ROUTES[endpoint]
                url += suffix
                refs = _references(req, first)[:limit]
                payload["images"] = [self._provider_image(ref) or ref for ref in refs]
            elif image:
                payload["image"] = image
            last = req.inputs.get("last_frame_url") or req.inputs.get("tail_image_url")
            if isinstance(last, str) and last:
                payload["last_image"] = self._provider_image(last) or last
            duration = _as_int(req.inputs.get("duration"))
            if duration is not None:
                payload["duration"] = duration
            aspect = req.inputs.get("aspect_ratio")
            if aspect:
                payload["aspect_ratio"] = str(aspect)
            size = req.inputs.get("size") or req.inputs.get("resolution")
            seedream = endpoint.startswith("bytedance/seedream")
            shape, ratio = _pair(size), _pair(aspect, ":")
            # Wavespeed's `size` is "W*H": a tier label such as "2k" or "768p" is not one
            # (COREPRODUC-578). On Seedream, a canvas resolution pill of another shape gave square
            # stills at 16:9 and 9:16, so it gives way to the aspect size (COREPRODUC-576).
            if shape is None:
                size = None
            elif seedream and ratio and not req.inputs.get("size"):
                if abs(shape[0] / shape[1] - ratio[0] / ratio[1]) >= 0.02:
                    size = None
            if size:
                payload["size"] = str(size).replace("x", "*").replace("×", "*")
            elif aspect and seedream and _seedream_size(aspect):
                # Seedream reads no aspect_ratio: a 16:9 show got 2048x2048 keyframes before.
                payload["size"] = _seedream_size(aspect)
            if endpoint.startswith("alibaba/wan-2.6") and not image:
                # Wan's text route sets its shape only with `size` (1920*1080 or 1080*1920 at
                # 1080p): the 1920x1080 chip made a landscape clip for a 9:16 ask, and a request
                # with no size got Wan's 1280*720 for the 1080p price. It gets the row's size (as
                # the image route gets its tier), turned to the asked aspect (COREPRODUC-597).
                pair = _pair(next(iter(spec.constraints.resolutions), "")) or shape
                if pair and ratio and ratio[0] != ratio[1]:
                    if (pair[0] > pair[1]) != (ratio[0] > ratio[1]):
                        pair = (pair[1], pair[0])
                if pair:
                    payload["size"] = f"{pair[0]}*{pair[1]}"
            if endpoint.startswith(("google/nano-banana-pro", "bytedance/seedance-2.0")):
                # These read their tier from `resolution`, not `size` (Nano Banana Pro 1k/2k $0.14,
                # 4k $0.24; Seedance 2.0 is priced at 720p). Only a tier the row lists goes out, so
                # the 1k/2k row cannot bill 4k, and a row with one tier always asks for it, even
                # when a stale "2k" is asked (COREPRODUC-582, COREPRODUC-595).
                tiers = [str(r).lower() for r in spec.constraints.resolutions]
                tier = str(req.inputs.get("resolution") or "").lower()
                if tier not in tiers and len(tiers) == 1:
                    tier = tiers[0]
                if tier in tiers:
                    payload["resolution"] = tier
            if image and endpoint.startswith("alibaba/wan-2.6"):
                # Wan's image route reads a `resolution` tier, not `size`, so it made 720p ($0.10/s)
                # for the row's 1080p price ($0.15/s). It asks for the row's tier now, also when a
                # stale chip of another size is in the request (COREPRODUC-595).
                pair = _pair(next(iter(spec.constraints.resolutions), ""))
                if pair:
                    payload["resolution"] = f"{min(pair)}p"
            if endpoint.startswith(("kwaivgi/kling-v2.6", "kwaivgi/kling-v3.0")):
                # Sound is priced by the row: a silent row sends false (Kling 2.6 Pro text to video
                # adds sound unless told not to, at twice the price, COREPRODUC-595), and a row
                # whose unit has audio, such as "Kling 2.6 Pro (sound)", sends true
                # (COREPRODUC-599).
                payload["sound"] = "audio" in spec.pricing.unit
            seed = _as_int(req.inputs.get("seed"))
            if endpoint.startswith("alibaba/wan-2.6") and seed is not None:
                # Wan 2.6 takes `seed` (-1 is random), so a take can be made again; the other
                # Wavespeed routes in the catalog list none (API pages, 2026-11-11, COREPRODUC-583).
                payload["seed"] = seed
        body = self._post_json(url, self._headers(), payload)
        ref = str(body.get("id") or body.get("request_id") or "")
        data = body.get("data")
        if not ref and isinstance(data, dict):
            ref = str(data.get("id") or "")
        if not ref:
            raise RuntimeError("wavespeed submit missing job id")
        return ProviderJobRef(provider="wavespeed", ref=ref)

    def find_submitted(
        self, model_id: str, since: datetime, until: datetime, known: set[str]
    ) -> str | None:
        """The ID of a job of this model that Vinci does not know, or None (COREPRODUC-926).

        Wavespeed takes no idempotency key, and its free list of jobs has no prompt (API pages and
        a live read, 2026-12-24). So only the model, the time and "not known" can tell a job.

        Args:
            model_id: The catalog row of the lost submit.
            since: When the submit started.
            until: The latest time that its job can have.
            known: The IDs of all jobs that Vinci has.
        Returns:
            The ID, or None when the list has no such job.
        Raises:
            LookupError: More than one job fits, or the list has more pages.
            urllib.error.URLError: The list did not answer.
        """
        route = self._catalog.endpoint_for(model_id) or ""
        edit = _LIST_ROUTES.get(route, ("", 0))[0]  # the routes that _submit_live swaps to
        still = route.replace("/text-to-video", "/image-to-video", 1)
        routes = {route, still, route + edit, route + "/video-to-video"}
        slack = timedelta(minutes=1)  # this computer's clock can be a little off
        body = {
            "page": 1,
            "page_size": 100,
            "start_time": (since - slack).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "end_time": (until + slack).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
        data = self._post_json(f"{self._base()}/api/v3/predictions", self._headers(), body)["data"]
        ours = [str(row["id"]) for row in data["items"] if row["model"] in routes]
        new = [ref for ref in ours if ref not in known]
        log.info("wavespeed jobs of %s: %d listed, %d not known", route, len(ours), len(new))
        if len(new) > 1 or data.get("has_more"):
            raise LookupError(f"{len(new)} unknown jobs fit")
        return new[0] if new else None

    def _live_payload(self, req: JobRequest, spec: ModelSpec, route: str) -> dict[str, Any]:
        """The submit body of a live row: only inputs its schema lists, and none that sets a price.

        Resolution, size, audio, count and quality are never sent, so Wavespeed makes its
        defaults: the price the row shows (``live.py``, COREPRODUC-827).

        Args:
            req: The job request.
            spec: The live row.
            route: Its Wavespeed route.

        Returns:
            prompt; the start image as ``image``, or the references as ``images``; ``last_image``;
            the fitted ``duration`` (the length the estimate priced); ``aspect_ratio``; ``seed``.
        """
        names = self._live().inputs.get(route, frozenset())
        payload: dict[str, Any] = {"prompt": self.prompt_text(req)}
        first = _image_input(req)
        if first and "image" in names:
            payload["image"] = self._provider_image(first)
        elif first and "images" in names:
            refs = _references(req, first)[: spec.constraints.max_input_images or 1]
            payload["images"] = [self._provider_image(ref) or ref for ref in refs]
        last = req.inputs.get("last_frame_url") or req.inputs.get("tail_image_url")
        if isinstance(last, str) and last and "last_image" in names:
            payload["last_image"] = self._provider_image(last) or last
        seconds = asked_seconds(req.inputs.get("duration"))
        if seconds and "duration" in names:
            payload["duration"] = fit_duration(seconds, spec.constraints)
        aspect = str(req.inputs.get("aspect_ratio") or "")
        ratios = spec.constraints.aspect_ratios
        if aspect and "aspect_ratio" in names and (not ratios or aspect in ratios):
            payload["aspect_ratio"] = aspect
        seed = _as_int(req.inputs.get("seed"))
        if seed is not None and "seed" in names:
            payload["seed"] = seed
        log.info("wavespeed live submit route=%s fields=%s", route, sorted(payload))
        return payload

    def _provider_image(self, value: str | None) -> str | None:
        """Turn a local asset id into a Wavespeed download URL.

        Image-to-video rejects a content digest. Public URLs pass through.
        """
        if not value or value.startswith(("http://", "https://", "data:")):
            return value
        cas = self._cas
        if cas is None or not cas.exists(value):
            return value
        blob = cas.get(value)
        from vinci_provider_sdk.local_image import sniff_media_mime

        mime = sniff_media_mime(blob)
        ext = {
            "image/png": "png",
            "image/jpeg": "jpg",
            "image/webp": "webp",
            "image/gif": "gif",
            "video/mp4": "mp4",
            "audio/mpeg": "mp3",
            "audio/wav": "wav",
        }.get(mime or "")
        if mime is None or ext is None:
            raise ValueError("unsupported local media format")
        import urllib.request

        headers = self._headers()
        headers["Content-Type"] = mime
        headers["file"] = f"still.{ext}"
        request = urllib.request.Request(
            f"{self._base()}/api/v3/media/upload/binary",
            data=blob,
            headers=headers,
            method="POST",
        )
        body = self._open_json(request)
        data = body.get("data") if isinstance(body.get("data"), dict) else body
        download = data.get("download_url") if isinstance(data, dict) else None
        if not isinstance(download, str) or not download.startswith("https://"):
            raise RuntimeError("wavespeed upload missing download_url")
        return download

    def _status_live(self, ref: ProviderJobRef) -> JobStatus | None:
        task_id = ref.ref.strip()
        if not task_id:
            return None
        url = f"{self._base()}/api/v3/predictions/{quote(task_id, safe='-._~')}/result"
        body = self._get_json(url, self._headers())
        data = body.get("data") if isinstance(body.get("data"), dict) else body
        raw = str((data or {}).get("status") or "").lower()
        if raw in {"created"}:
            state = JobState.QUEUED
        elif raw in {"processing"}:
            state = JobState.RUNNING
        elif raw in {"completed"}:
            state = JobState.COMPLETED
        elif raw in {"cancelled", "canceled"}:
            state = JobState.CANCELLED
        elif raw in {"failed", "timeout", "deleted"}:
            return JobStatus(
                state=JobState.FAILED,
                error=VinciError(
                    code=ErrorCode.UNKNOWN,
                    message=str((data or {}).get("error") or raw),
                    retryable=raw in {"timeout"},
                ),
            )
        else:
            state = JobState.RUNNING
        outputs: list[str] = []
        for item in (data or {}).get("outputs") or []:
            if isinstance(item, str) and item:
                outputs.append(item)
            elif isinstance(item, dict):
                for key in ("url", "image", "video"):
                    if item.get(key):
                        outputs.append(str(item[key]))
                        break
        if state == JobState.COMPLETED:
            progress = 1.0
        elif state == JobState.RUNNING:
            progress = 0.5
        else:
            progress = 0.1
        return JobStatus(state=state, outputs=outputs, progress=progress)
