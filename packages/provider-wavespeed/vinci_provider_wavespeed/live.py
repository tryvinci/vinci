"""Live Wavespeed model rows (COREPRODUC-827).

With a key, the daemon lists every Wavespeed model it can drive, read from Wavespeed's free model
list (``GET /api/v3/models``), next to the curated rows of ``catalogs/wavespeed.json``. A live row
runs only when a person picks it: Auto routing and the "cheapest" hint skip it (``ModelSpec.live``).

Price rule (measured 2026-12-08 against the live list): ``base_price`` is the price at the schema
defaults, and for a video model with a ``duration`` input it is the price per second. A live video
row prices each length as ``base_price × seconds``: exact for a per-second model, an over-estimate
for a per-clip one (Hailuo), never an under-charge. Its submit sends only the prompt, images, end
frame, length, aspect ratio and seed, so every other option (resolution, size, audio, count) stays
at Wavespeed's default: the price the row shows.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import threading
import urllib.request
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime
from time import monotonic
from typing import Any

from vinci_core.catalog import reject_sunset_defaults
from vinci_protocol.enums import Capability
from vinci_protocol.models import ModelConstraints, ModelSpec, Pricing

log = logging.getLogger("vinci.provider.wavespeed")

LIST_TTL = 3600.0  # a good list is kept one hour
FAIL_TTL = 300.0  # a failed read keeps no rows 5 minutes: a dead network must not stall /models
TIMEOUT = 10.0
# Fixed, not the fetch time: the job cache keys on a row's snapshot_at, and a moving time would pay
# again for takes already made.
SNAPSHOT_AT = datetime(2026, 12, 8, tzinfo=UTC)
_CAPS = {
    "text-to-image": Capability.T2I,
    "image-to-image": Capability.I2I,
    "text-to-video": Capability.T2V,
    "image-to-video": Capability.I2V,
}
# The inputs a live submit can fill. A schema that requires another input is skipped.
SENT = frozenset({"prompt", "image", "images", "last_image", "duration", "aspect_ratio", "seed"})


@dataclass(frozen=True)
class LiveRows:
    """Live rows, the route of each row, and the input names each route's schema lists."""

    models: list[ModelSpec] = field(default_factory=list)
    endpoints: dict[str, str] = field(default_factory=dict)
    inputs: dict[str, frozenset[str]] = field(default_factory=dict)


_EMPTY = LiveRows()
_cache: dict[str, tuple[float, LiveRows]] = {}  # base URL + key hash -> (expiry, rows)
_lock = threading.Lock()  # one read at a time: callers wait for it, not start their own


def live_rows(base: str, api_key: str | None, skip: set[str]) -> LiveRows:
    """The live rows for one key, from the cache or a fresh read of the model list.

    Off (no rows, no read) without a key or when ``VINCI_LIVE_MODELS`` is "0". A good list is kept
    ``LIST_TTL`` seconds; a failed read keeps no rows for ``FAIL_TTL`` seconds, so the caller falls
    back to the bundled catalog.

    Args:
        base: The Wavespeed API base URL (``WAVESPEED_API_URL`` or the public host).
        api_key: The person's Wavespeed key, or None.
        skip: Routes the curated rows already drive (curated rows win).

    Returns:
        The live rows; empty when off or when the list cannot be read.
    """
    if not api_key or os.environ.get("VINCI_LIVE_MODELS", "1").strip() == "0":
        return _EMPTY
    # The key is never logged or kept: the cache keys on a short hash of it.
    key = f"{base}|{hashlib.sha256(api_key.encode('utf-8')).hexdigest()[:12]}"
    with _lock:
        hit = _cache.get(key)
        if hit is not None and hit[0] > monotonic():
            return hit[1]
        try:
            data = _fetch(base, api_key)
            rows, ttl = to_rows(data, skip), LIST_TTL
            caps = Counter(m.capabilities[0].value for m in rows.models)
            log.info(
                "wavespeed live models: %d listed, %d kept (%s); next read in %ds",
                len(data),
                len(rows.models),
                " ".join(f"{cap}={n}" for cap, n in sorted(caps.items())) or "none",
                LIST_TTL,
            )
        except Exception as exc:  # noqa: BLE001 — any failure falls back to the bundled rows
            rows, ttl = _EMPTY, FAIL_TTL
            log.warning(
                "wavespeed live models: read failed (%s, status=%s); bundled rows only for %ds",
                type(exc).__name__,
                getattr(exc, "code", None),
                FAIL_TTL,
            )
        _cache[key] = (monotonic() + ttl, rows)
        return rows


def _fetch(base: str, api_key: str) -> list[Any]:
    """Read the raw model list (free, read-only).

    Raises:
        urllib.error.URLError: The network or the HTTP status failed.
        ValueError: The body is not a model list.
    """
    request = urllib.request.Request(
        f"{base}/api/v3/models", headers={"Authorization": f"Bearer {api_key}"}, method="GET"
    )
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        body = json.loads(response.read().decode("utf-8"))
    if not isinstance(body, dict) or body.get("code", 200) != 200:
        raise ValueError("not a model list")
    data = body.get("data")
    if not isinstance(data, list):
        raise ValueError("model list has no data")
    return data


def to_rows(data: list[Any], skip: set[str]) -> LiveRows:
    """Turn model list entries into live rows; an entry Vinci cannot drive is left out.

    Args:
        data: The ``data`` list of ``GET /api/v3/models``.
        skip: Routes the curated rows already drive.

    Returns:
        The rows, the route of each, and each route's schema input names.
    """
    rows = LiveRows()
    for entry in data:
        try:
            made = _to_spec(entry, skip)
        except (ValueError, TypeError, KeyError, AttributeError):  # a malformed entry, or Sora
            continue
        if made is None or made[0].id in rows.endpoints:
            continue
        spec, names = made
        route = spec.id.removeprefix("wavespeed:")
        rows.models.append(spec)
        rows.endpoints[spec.id] = route
        rows.inputs[route] = names
    return rows


def _num(value: Any) -> int | float:
    """A length as an int when it is whole (5, not 5.0), so it matches a ``clip_prices`` key."""
    number = float(value)
    return int(number) if number.is_integer() else number


def _display_name(route: str, description: str) -> str:
    """A readable name from the route, cased as the description writes each word.

    "alibaba/happywan/image-to-video" with "Alibaba HappyWan Image-to-Video animates..." gives
    "Alibaba HappyWan Image To Video".
    """
    found: list[str] = re.findall(r"[\w.]+", description)
    cased = {w.lower(): w for w in reversed(found)}  # the first spelling wins
    words = [cased.get(w.lower(), w) for w in route.replace("-", "/").replace("_", "/").split("/")]
    return " ".join(w[:1].upper() + w[1:] for w in words if w)


def _to_spec(entry: dict[str, Any], skip: set[str]) -> tuple[ModelSpec, frozenset[str]] | None:
    """One model list entry as a live row and its schema input names; None when it is skipped."""
    route = str(entry.get("model_id") or "")
    cap = _CAPS.get(str(entry.get("type")))
    price = entry.get("base_price")
    # Adult ("spicy") variants are never listed: 18 on 2026-12-08, mostly image-to-video.
    if not route or cap is None or route in skip or "spicy" in route.lower():
        return None
    reject_sunset_defaults(route)  # Sora: ValueError, skipped by the caller
    if isinstance(price, bool) or not isinstance(price, (int, float)):
        return None
    if not (math.isfinite(price) and price > 0):
        return None
    schemas = (entry.get("api_schema") or {}).get("api_schemas") or []
    run: dict[str, Any] = next((s for s in schemas if s.get("type") == "model_run"), {})
    schema = run.get("request_schema") or {}
    props: dict[str, Any] = schema.get("properties") or {}
    if "prompt" not in props or set(schema.get("required") or []) - SENT:
        return None
    if cap is Capability.I2I and not {"image", "images"} & props.keys():
        return None
    if cap is Capability.I2V and "image" not in props:
        return None
    duration = props.get("duration") or {}
    if isinstance(duration.get("enum"), list):
        lengths = [_num(s) for s in duration["enum"]]
    elif duration.get("minimum") is not None and duration.get("maximum") is not None:
        lengths = list(range(math.ceil(duration["minimum"]), math.floor(duration["maximum"]) + 1))
    else:  # one length, or none (the model makes one clip)
        lengths = [_num(duration["default"])] if "default" in duration else []
    if cap in (Capability.T2V, Capability.I2V):
        unit = "video"
        # Per second: each offered length is base × seconds; the default length is `amount`.
        default = _num(duration["default"]) if "default" in duration else max(lengths, default=0)
        clip_prices = {str(s): round(price * s, 6) for s in lengths}
        amount = round(price * default, 6) if lengths else float(price)
    else:
        unit, amount, clip_prices = "image", float(price), {}
    resolution = props.get("resolution") or {}
    images = props.get("images") or {}
    most = images.get("maxItems") if isinstance(images.get("maxItems"), int) else None
    spec = ModelSpec(
        id=f"wavespeed:{route}",
        display_name=_display_name(route, str(entry.get("description") or "")),
        provider="wavespeed",
        capabilities=[cap],
        constraints=ModelConstraints(
            aspect_ratios=[str(a) for a in (props.get("aspect_ratio") or {}).get("enum") or []],
            durations=[float(s) for s in lengths],
            max_duration=max(lengths) if lengths else None,
            # Only the default: the submit sends no resolution, so Wavespeed makes its default.
            resolutions=[str(resolution["default"])] if "default" in resolution else [],
            end_frame="last_image" in props,
            max_input_images=most or (1 if "image" in props else None),
        ),
        pricing=Pricing(unit=unit, amount=amount, snapshot_at=SNAPSHOT_AT, clip_prices=clip_prices),
        quality_tier="fast",
        live=True,
        secret_names=["WAVESPEED_API_KEY"],
    )
    return spec, frozenset(props)
