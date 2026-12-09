"""Models newer than the connector snapshot, read live from the free model lists (COREPRODUC-827).

A fake transport answers the list tools. No network, no price preview at catalog time, no spend.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import vinci_mcp.adapter as adapter
from vinci_mcp.adapter import McpProvider
from vinci_protocol.enums import Capability
from vinci_protocol.models import JobRequest
from vinci_storage.cas import ContentAddressedStore

NEW_IMAGE = {
    "id": "nova_image_9",
    "name": "Nova Image 9",
    "output_type": "image",
    "medias": [{"roles": ["image_references"]}],
    "aspect_ratios": ["auto", "1:1", "16:9"],
}
NEW_VIDEO = {
    "id": "nova_video_3",
    "name": "Nova Video 3",
    "output_type": "video",
    "medias": [{"roles": ["start_image"]}],
    "aspect_ratios": ["16:9"],
    "duration_range": {"min": 5, "max": 10},
}
KNOWN = {"id": "seedream_v4_5", "name": "Seedream 4.5", "output_type": "image", "medias": []}
SAME_NAME = {"id": "soul_2_b", "name": "Soul 2.0", "output_type": "image", "medias": []}
TOOLS = ["models_explore", "generate_image", "generate_video", "estimate_image_cost"]


class Transport:
    """A loopback Higgsfield or Magnific: the list tools, the price preview and generate."""

    url = "http://127.0.0.1:9/mcp"

    def __init__(self, token: str = "tok-1", tools: list[str] = TOOLS, fail: str = "") -> None:
        self.token, self.tools, self.fail = token, tools, fail
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def bearer(self) -> str:
        return self.token

    def call(self, method: str, params: dict[str, Any]) -> Any:
        if method == "tools/list":
            return {"tools": [{"name": n} for n in self.tools]}
        name, args = str(params["name"]), params.get("arguments") or {}
        self.calls.append((name, args))
        if self.fail == "raise":
            raise ConnectionError("down")
        if self.fail == "refuse":
            return {"isError": True, "content": [{"type": "text", "text": "not allowed"}]}
        if name == "models_explore":
            items = [KNOWN, SAME_NAME, NEW_IMAGE] if args["type"] == "image" else [NEW_VIDEO]
            return {"structuredContent": {"items": items}}
        if name == "images_models_list":
            return {"structuredContent": {"models": [{"slug": "nova-img", "name": "Nova Img"}]}}
        if name == "video_models_list":
            return {"structuredContent": {"models": []}}
        if name == "estimate_image_cost":
            return {"structuredContent": {"cost": {"credits": 3}}}
        return {"structuredContent": {"results": [{"id": "h1", "status": "queued"}]}}

    def listed(self) -> list[str]:
        return [name for name, _ in self.calls]


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """Live reads on, an empty cache, and a fake monotonic clock (``clock[0]``)."""
    now = [1000.0]
    monkeypatch.setenv("VINCI_LIVE_MODELS", "1")
    monkeypatch.setattr(adapter, "_LIVE", {})
    monkeypatch.setattr(adapter, "time", SimpleNamespace(monotonic=lambda: now[0]))
    return now


def test_a_new_model_is_listed_unpriced_and_live_and_snapshot_rows_win(
    clock: list[float], caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", logger="vinci.mcp.adapter")
    transport = Transport()
    specs = {s.id: s for s in McpProvider(transport, provider_id="mcp_higgsfield").catalog()}  # type: ignore[arg-type]
    new = specs["mcp_higgsfield:nova_image_9"]
    assert new.live and new.pricing.amount == 0  # the Studio shows "price varies"
    assert [c.value for c in new.capabilities] == ["t2i", "i2i"]
    assert new.constraints.aspect_ratios == ["1:1", "16:9"]
    assert specs["mcp_higgsfield:nova_video_3"].live
    known = specs["mcp_higgsfield:seedream_v4_5"]  # in the snapshot: its price, not live
    assert not known.live and known.pricing.amount == 1
    assert "mcp_higgsfield:soul_2_b" not in specs  # a snapshot model's name: left out
    # The free lists only: no price preview and no generate at catalog time.
    assert transport.calls == [
        ("models_explore", {"action": "list", "type": "image", "limit": 100}),
        ("models_explore", {"action": "list", "type": "video", "limit": 100}),
    ]
    assert "provider=mcp_higgsfield listed=4 added=2" in caplog.text
    assert "tok-1" not in caplog.text  # never the token
    magnific = Transport(tools=["images_models_list", "video_models_list", "images_generate"])
    rows = {s.id: s for s in McpProvider(magnific, provider_id="mcp_magnific").catalog()}  # type: ignore[arg-type]
    assert rows["mcp_magnific:nova-img"].live
    assert magnific.listed() == ["images_models_list", "video_models_list"]


def test_a_read_is_reused_for_an_hour_per_sign_in(clock: list[float]) -> None:
    transport = Transport()
    provider = McpProvider(transport, provider_id="mcp_higgsfield")  # type: ignore[arg-type]
    provider.catalog()
    clock[0] += 3599
    McpProvider(transport, provider_id="mcp_higgsfield").catalog()  # type: ignore[arg-type]
    # A new adapter (the hosted backend builds one per request) reuses the read.
    assert transport.listed().count("models_explore") == 2  # one read: image and video
    other = Transport(token="tok-2")  # another sign-in reads its own lists
    McpProvider(other, provider_id="mcp_higgsfield").catalog()  # type: ignore[arg-type]
    assert other.listed().count("models_explore") == 2
    clock[0] += 2
    provider.catalog()
    assert transport.listed().count("models_explore") == 4


@pytest.mark.parametrize("fail", ["raise", "refuse"])
def test_a_failed_read_keeps_the_snapshot_for_five_minutes(
    clock: list[float], fail: str, caplog: pytest.LogCaptureFixture
) -> None:
    transport = Transport(fail=fail)
    provider = McpProvider(transport, provider_id="mcp_higgsfield")  # type: ignore[arg-type]
    specs = provider.catalog()
    assert len(specs) > 50 and not any(s.live for s in specs)  # the snapshot only
    assert "mcp live models failed provider=mcp_higgsfield" in caplog.text
    clock[0] += 299
    provider.catalog()
    assert transport.listed() == ["models_explore"]  # not asked again yet
    clock[0] += 2
    provider.catalog()
    assert transport.listed() == ["models_explore", "models_explore"]


def test_off_reads_no_list(clock: list[float], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VINCI_LIVE_MODELS", "0")
    transport = Transport()
    specs = McpProvider(transport, provider_id="mcp_higgsfield").catalog()  # type: ignore[arg-type]
    assert transport.calls == [] and not any(s.live for s in specs)


def test_a_live_row_needs_its_generate_tool_in_tools_list(clock: list[float]) -> None:
    transport = Transport(tools=["models_explore", "generate_image"])  # no generate_video
    ids = {s.id for s in McpProvider(transport, provider_id="mcp_higgsfield").catalog()}  # type: ignore[arg-type]
    assert "mcp_higgsfield:nova_image_9" in ids and "mcp_higgsfield:nova_video_3" not in ids


def test_a_live_row_estimates_and_runs_like_an_unpriced_row(
    clock: list[float], tmp_path: Path
) -> None:
    transport = Transport()
    cas = ContentAddressedStore(tmp_path / "cas")
    provider = McpProvider(transport, cas=cas, provider_id="mcp_higgsfield")  # type: ignore[arg-type]
    job = JobRequest(
        capability=Capability.T2I,
        model_id="mcp_higgsfield:nova_image_9",
        inputs={"prompt": "a lamp", "aspect_ratio": "16:9"},
    )
    assert provider.estimate(job).amount == 0  # unpriced: the run checks the live price only
    ref = provider.submit(job)
    assert ref.ref == "h1"
    params = {"model": "nova_image_9", "prompt": "a lamp", "count": 1, "use_unlim": False}
    params["aspect_ratio"] = "16:9"
    assert transport.calls[-2:] == [
        ("estimate_image_cost", {"params": params}),
        ("generate_image", {"params": params}),
    ]
    # Auto (no model id) never picks a live row.
    auto = JobRequest(capability=Capability.T2I, inputs={"prompt": "a lamp"})
    assert provider.estimate(auto).model_id != job.model_id
