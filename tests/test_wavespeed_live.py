"""Live Wavespeed model rows (COREPRODUC-827): conversion, price rule, cache, Auto, and payload.

No test reads the network: each fakes ``live._fetch`` with small inline entries shaped like
``GET /api/v3/models`` (checked against the real list on 2026-12-08).
"""

from __future__ import annotations

import urllib.error
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from vinci_core.cost import resolve_model
from vinci_daemon.app import create_app
from vinci_protocol.enums import Capability
from vinci_protocol.models import JobRequest
from vinci_provider_wavespeed import WavespeedProvider, live
from vinci_provider_wavespeed.plugin import _covered
from vinci_runtime.engine import Engine

from ts_module import run_ts

HAPPYWAN = "wavespeed:alibaba/happywan/image-to-video"


def _entry(
    route: str,
    kind: str,
    price: Any,
    props: dict[str, Any],
    required: tuple[str, ...] = ("prompt",),
    description: str = "",
) -> dict[str, Any]:
    schema = {"type": "object", "properties": props, "required": list(required)}
    return {
        "model_id": route,
        "name": route,
        "type": kind,
        "base_price": price,
        "description": description,
        "sort_order": 0,
        "api_schema": {"api_schemas": [{"type": "model_run", "request_schema": schema}]},
    }


PROMPT = {"prompt": {"type": "string"}}
VIDEO_OPTIONS = {
    "aspect_ratio": {"type": "string", "enum": ["16:9", "9:16", "1:1"]},
    "duration": {"type": "integer", "default": 5, "minimum": 2, "maximum": 45},
    "resolution": {"type": "string", "default": "720p", "enum": ["480p", "720p", "1080p"]},
    "generate_audio": {"type": "boolean", "default": True},
}
HAPPYWAN_I2V = _entry(
    "alibaba/happywan/image-to-video",
    "image-to-video",
    0.1,
    PROMPT | VIDEO_OPTIONS | {"image": {"type": "string"}, "last_image": {"type": "string"}},
    description="Alibaba HappyWan Image-to-Video animates a first-frame image into a video.",
)
HAPPYWAN_T2V = _entry(
    "alibaba/happywan/text-to-video", "text-to-video", 0.1, PROMPT | VIDEO_OPTIONS
)
HAILUO = _entry(  # bills per clip: base × seconds over-estimates it, never under-charges
    "minimax/hailuo-2.3/i2v-standard",
    "image-to-video",
    0.28,
    PROMPT
    | {
        "image": {"type": "string"},
        "duration": {"type": "integer", "default": 6, "enum": [6, 10]},
    },
)
CHEAP_T2I = _entry(  # cheaper than every curated text-to-image row
    "acme/tiny-image/text-to-image",
    "text-to-image",
    0.001,
    PROMPT | {"size": {"type": "string", "default": "1024*1024"}, "seed": {"type": "integer"}},
)


@pytest.fixture(autouse=True)
def _fresh_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each test starts with no cached list and a fixed clock."""
    monkeypatch.setattr(live, "_cache", {})
    monkeypatch.setattr(live, "monotonic", lambda: 1000.0)


def _fake_list(monkeypatch: pytest.MonkeyPatch, entries: list[dict[str, Any]]) -> list[str]:
    """Turn live rows on and fake the model list; returns the log of reads (one key per read)."""
    reads: list[str] = []

    def fetch(base: str, api_key: str) -> list[Any]:
        reads.append(api_key)
        return entries

    monkeypatch.setenv("VINCI_LIVE_MODELS", "1")
    monkeypatch.setattr(live, "_fetch", fetch)
    return reads


def test_happywan_row_follows_the_price_rule() -> None:
    rows = live.to_rows([HAPPYWAN_I2V, HAILUO, CHEAP_T2I], skip=set())
    spec = rows.models[0]
    assert spec.id == HAPPYWAN
    assert spec.display_name == "Alibaba HappyWan Image To Video"
    assert spec.provider == "wavespeed" and spec.live and spec.quality_tier == "fast"
    assert [c.value for c in spec.capabilities] == ["i2v"]
    assert spec.constraints.durations == list(range(2, 46))
    assert spec.constraints.max_duration == 45
    assert spec.constraints.resolutions == ["720p"]  # the default only: no resolution is sent
    assert spec.constraints.aspect_ratios == ["16:9", "9:16", "1:1"]
    assert spec.constraints.end_frame and spec.constraints.max_input_images == 1
    prices = spec.pricing.clip_prices
    assert (prices["2"], prices["5"], prices["45"]) == (0.2, 0.5, 4.5)
    assert spec.pricing.amount == 0.5 and spec.pricing.unit == "video"
    assert spec.pricing.snapshot_at == live.SNAPSHOT_AT  # fixed: the job cache keys on it
    assert spec.secret_names == ["WAVESPEED_API_KEY"]
    assert rows.endpoints[HAPPYWAN] == "alibaba/happywan/image-to-video"
    assert "last_image" in rows.inputs["alibaba/happywan/image-to-video"]
    hailuo, image = rows.models[1], rows.models[2]
    assert hailuo.pricing.clip_prices == {"6": 1.68, "10": 2.8} and hailuo.pricing.amount == 1.68
    assert image.pricing.unit == "image" and image.pricing.amount == 0.001
    assert image.pricing.clip_prices == {} and image.constraints.durations == []


def test_rows_vinci_cannot_drive_are_skipped() -> None:
    bundled = WavespeedProvider(api_key=None)._catalog
    skip = _covered(bundled.endpoints)
    image = {"image": {"type": "string"}}
    entries = [
        _entry("bytedance/seedance-2.0/image-to-video", "image-to-video", 0.24, PROMPT | image),
        _entry("kwaivgi/kling-v2.6-pro/image-to-video", "image-to-video", 0.07, PROMPT | image),
        _entry("bytedance/seedream-v4.5/edit", "image-to-image", 0.04, PROMPT | image),
        _entry("acme/v2v", "video-to-video", 0.1, PROMPT | {"video": {"type": "string"}}),
        _entry("acme/ref/reference-to-video", "reference-to-video", 0.1, PROMPT),
        _entry("openai/sora-2/text-to-video", "text-to-video", 0.1, PROMPT),
        _entry("bytedance/seedance-2.0/image-to-video-spicy", "image-to-video", 0.24, PROMPT | image),
        _entry("acme/free/text-to-image", "text-to-image", 0, PROMPT),
        _entry("acme/unpriced/text-to-image", "text-to-image", None, PROMPT),
        _entry("acme/no-prompt/text-to-image", "text-to-image", 0.01, {"text": {}}),
        _entry("acme/no-still/image-to-video", "image-to-video", 0.1, PROMPT),
        _entry("acme/no-still/image-to-image", "image-to-image", 0.1, PROMPT),
        _entry("acme/mask/image-to-image", "image-to-image", 0.1, PROMPT | image, ("mask_image",)),
        {"model_id": "acme/broken", "type": "text-to-image", "base_price": 0.1},
    ]
    assert live.to_rows(entries, skip).models == []
    kept = live.to_rows([*entries, HAPPYWAN_I2V], skip)
    assert [m.id for m in kept.models] == [HAPPYWAN]


def test_fetch_failure_keeps_bundled_rows_for_300s(monkeypatch: pytest.MonkeyPatch) -> None:
    reads: list[float] = []
    clock = [1000.0]

    def fail(base: str, api_key: str) -> list[Any]:
        reads.append(clock[0])
        raise urllib.error.URLError("offline")

    monkeypatch.setenv("VINCI_LIVE_MODELS", "1")
    monkeypatch.setattr(live, "_fetch", fail)
    monkeypatch.setattr(live, "monotonic", lambda: clock[0])
    provider = WavespeedProvider(api_key="ws-test")
    bundled = len(provider._bundled.models)
    assert len(provider.catalog()) == bundled
    clock[0] += 299
    assert len(provider.catalog()) == bundled and len(reads) == 1  # no read in the failure window
    clock[0] += 2
    provider.catalog()
    assert len(reads) == 2


def test_success_is_kept_an_hour(monkeypatch: pytest.MonkeyPatch) -> None:
    reads = _fake_list(monkeypatch, [HAPPYWAN_I2V])
    clock = [1000.0]
    monkeypatch.setattr(live, "monotonic", lambda: clock[0])
    provider = WavespeedProvider(api_key="ws-test")
    assert HAPPYWAN in {m.id for m in provider.catalog()}
    clock[0] += 3599
    provider.catalog()
    assert len(reads) == 1
    clock[0] += 2
    provider.catalog()
    assert len(reads) == 2
    assert Capability.I2V in provider.capabilities()


def test_off_without_key_or_with_env_zero(monkeypatch: pytest.MonkeyPatch) -> None:
    reads = _fake_list(monkeypatch, [HAPPYWAN_I2V])
    assert HAPPYWAN not in {m.id for m in WavespeedProvider(api_key=None).catalog()}
    monkeypatch.setenv("VINCI_LIVE_MODELS", "0")
    assert HAPPYWAN not in {m.id for m in WavespeedProvider(api_key="ws-test").catalog()}
    assert reads == []


def test_auto_never_picks_a_live_row(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_list(monkeypatch, [CHEAP_T2I])
    catalog = WavespeedProvider(api_key="ws-test")._catalog
    cheap = catalog.by_id("wavespeed:acme/tiny-image/text-to-image")
    curated = [m for m in catalog.by_capability("t2i") if not m.live]
    assert curated and all(cheap.pricing.amount < m.pricing.amount for m in curated)
    assert not resolve_model(catalog, JobRequest(capability=Capability.T2I)).live
    hint = catalog.cheapest("t2i")
    assert hint is not None and not hint.live
    pinned = JobRequest(capability=Capability.T2I, model_id=cheap.id)
    assert resolve_model(catalog, pinned).id == cheap.id  # a person's pick runs


def test_picked_live_row_is_priced_by_length(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_list(monkeypatch, [HAPPYWAN_I2V])
    provider = WavespeedProvider(api_key="ws-test")
    inputs = {"prompt": "a horse", "image": "https://cdn.example/a.png"}
    ten = JobRequest(capability=Capability.I2V, model_id=HAPPYWAN, inputs=inputs | {"duration": 10})
    assert provider.estimate(ten).amount == 1.0
    plain = JobRequest(capability=Capability.I2V, model_id=HAPPYWAN, inputs=inputs)
    assert provider.estimate(plain).amount == 0.5  # Wavespeed's default 5 s


def test_live_submit_sends_only_schema_inputs(monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_list(monkeypatch, [HAPPYWAN_I2V, HAPPYWAN_T2V])
    monkeypatch.setenv("VINCI_ALLOW_LIVE_SPEND", "1")
    provider = WavespeedProvider(api_key="ws-test")
    sent: list[tuple[str, dict[str, Any]]] = []

    def post(url: str, headers: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
        sent.append((url, body))
        return {"data": {"id": f"job-{len(sent)}"}}

    monkeypatch.setattr(provider, "_post_json", post)
    monkeypatch.setattr(provider, "_provider_image", lambda value: f"https://cdn.example/{value}")
    inputs = {
        "prompt": "a horse",
        "image": "still",
        "last_frame_url": "end",
        "duration": 7,
        "aspect_ratio": "9:16",
        "resolution": "1080p",  # never sent: Wavespeed's 720p default is the price shown
        "size": "1920*1080",
        "generate_audio": False,
        "seed": 3,  # not in this schema
    }
    req = JobRequest(capability=Capability.I2V, model_id=HAPPYWAN, inputs=inputs)
    provider.estimate(req)
    assert provider.submit(req).ref == "job-1"
    url, body = sent[0]
    assert url.endswith("/api/v3/alibaba/happywan/image-to-video")
    assert body == {
        "prompt": "a horse",
        "image": "https://cdn.example/still",
        "last_image": "https://cdn.example/end",
        "duration": 7,
        "aspect_ratio": "9:16",
    }
    # A live text-to-video row keeps its own route: no swap to image-to-video, no still.
    t2v = JobRequest(
        capability=Capability.T2V,
        model_id="wavespeed:alibaba/happywan/text-to-video",
        inputs=inputs,
    )
    provider.estimate(t2v)
    provider.submit(t2v)
    url, body = sent[1]
    assert url.endswith("/api/v3/alibaba/happywan/text-to-video")
    assert body == {"prompt": "a horse", "duration": 7, "aspect_ratio": "9:16"}


def test_engine_and_daemon_list_live_rows(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _fake_list(monkeypatch, [HAPPYWAN_I2V])
    monkeypatch.setenv("VINCI_HOME", str(tmp_path))
    monkeypatch.setenv("VINCI_SKIP_HOME_LOCK", "1")
    monkeypatch.setenv("WAVESPEED_API_KEY", "ws-test")
    engine = Engine(tmp_path)
    rows = {row["id"]: row for row in engine.models()}
    assert rows[HAPPYWAN]["live"] is True
    assert rows["wavespeed:kling-2.6-pro:2026-08"]["live"] is False
    body = TestClient(create_app(engine)).get("/models", params={"capability": "i2v"}).json()
    assert HAPPYWAN in {row["id"] for row in body["models"]}
    # The lockfile pins curated rows only: a live row is not in it.
    engine.catalog_refresh()
    assert HAPPYWAN not in engine.config.catalog_lock_path.read_text(encoding="utf-8")


def test_studio_default_is_never_a_live_row() -> None:
    """A live row ranks after the curated rows, even when cheaper; it stays in the menu."""
    script = """
const curated = { id: "wavespeed:nano-banana:2026-09", provider: "wavespeed", capabilities: ["t2i"], quality_tier: "fast", pricing: { amount: 0.038, unit: "image", currency: "USD" } };
const liveRow = { id: "wavespeed:acme/tiny-image/text-to-image", provider: "wavespeed", capabilities: ["t2i"], quality_tier: "fast", live: true, pricing: { amount: 0.001, unit: "image", currency: "USD" } };
const picked = defaultModelFor("image", ["wavespeed"], [liveRow, curated]);
if (picked.id !== curated.id) throw new Error("default should be the curated row, got " + picked.id);
const order = modelsFor("image", ["wavespeed"], [liveRow, curated]).map((row) => row.id);
if (order.join() !== [curated.id, liveRow.id].join()) throw new Error("order " + order.join());
// On a host (credits), a curated own-key row and a live row are both USD: the curated one still wins.
setPriceUnit("credits");
const hosted = defaultModelFor("image", ["wavespeed"], [liveRow, curated]);
if (hosted.id !== curated.id) throw new Error("hosted default should be the curated row, got " + hosted.id);
"""
    names = ["defaultModelFor", "modelsFor", "setPriceUnit"]
    result = run_ts("apps/studio/lib/model-capabilities.ts", names, script)
    assert result.returncode == 0, result.stderr or result.stdout
