from __future__ import annotations

import argparse
import asyncio
import functools
import hashlib
import json
import logging
import os
import socket
import sys
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import yaml
from fastapi import FastAPI, Form, HTTPException, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.encoders import jsonable_encoder
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from pydantic import BaseModel, Field
from vinci_core.paths import default_home
from vinci_core.templates import get_template, preview_svg
from vinci_mcp.server import handle_rpc
from vinci_protocol.constants import PROTOCOL_VERSION
from vinci_protocol.models import WorkflowSpec
from vinci_runtime.engine import Engine
from vinci_storage.durable_journal import JournalConfigError, JournalError, journal_from_env
from vinci_storage.home_persistence import persistence_from_env

from vinci_daemon import projects
from vinci_daemon.bridge_auth import BridgeAuthMiddleware, agent_token
from vinci_daemon.durable_ops import client_operation_id, with_journal_ack
from vinci_daemon.durable_receipts import commit_run_receipt_before_complete
from vinci_daemon.journal_heartbeat import JournalWriterHeartbeat, attach_heartbeat
from vinci_daemon.journal_middleware import JournalHealthMiddleware
from vinci_daemon.outbox_dispatch import reconcile_pending_outbox
from vinci_daemon.persistence_middleware import PersistenceHealthMiddleware
from vinci_daemon.phone import FROM_PHONE, Door
from vinci_daemon.phone import routes as phone_routes
from vinci_daemon.resident import IdleExitController, daemon_fingerprint, idle_seconds_from_env
from vinci_daemon.sockets import PatientSocket

DAEMON_PORT = 4310
_OAUTH_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "testserver"}
STUDIO_HTML = Path(__file__).with_name("studio.html")
STUDIO_ICON = Path(__file__).with_name("studio-icon.svg")
STUDIO_MANIFEST = {
    "name": "Vinci Studio",
    "short_name": "Vinci",
    "start_url": "/studio",
    "display": "standalone",
    "background_color": "#09090b",
    "theme_color": "#09090b",
    "icons": [{"src": "/studio/icon.svg", "sizes": "any", "type": "image/svg+xml"}],
}


class RunBody(BaseModel):
    skill: str | None = None
    workflow: dict[str, Any] | None = None
    workflow_path: str | None = None
    inputs: dict[str, Any] = Field(default_factory=dict)
    max_cost: float | None = None
    preference: str | None = None
    model_id: str | None = None
    project_id: str | None = None  # the Studio project the run belongs to (COREPRODUC-702)


class ProviderBody(BaseModel):
    id: str
    from_env: str | None = None
    secret: str | None = None
    extra_secret: str | None = None
    extra_from_env: str | None = None
    url: str | None = None
    account_id: str | None = None
    label: str | None = None
    authorize_url: str | None = None


class CollabBody(BaseModel):
    snapshot: dict[str, Any] = Field(default_factory=dict)
    name: str | None = None


class AgentPlanBody(BaseModel):
    brief: str = ""


class InitBody(BaseModel):
    demo: bool | None = False  # null: pick live when live spend is on and a live model is ready


class SettingsBody(BaseModel):
    preference: str | None = None
    monthly_cap_usd: float | None = None
    require_approval_over: float | None = None
    gsheet_id: str | None = None
    gsheet_tab: str | None = None
    output_destination_kind: str | None = None
    output_local_dir: str | None = None
    output_photos_album: str | None = None
    output_r2_prefix: str | None = None


class LibraryItemPatch(BaseModel):
    favorite: bool | None = None


class InstallSkillBody(BaseModel):
    path: str


class ComfyImportBody(BaseModel):
    graph: dict[str, Any]
    run: bool = False
    inputs: dict[str, Any] = Field(default_factory=dict)
    max_cost: float | None = None


class AdaptTargetBody(BaseModel):
    preset_id: str | None = None
    width: int | None = None
    height: int | None = None
    prompt: str | None = None


class AdaptEstimateBody(BaseModel):
    source_asset: str
    targets: list[AdaptTargetBody]
    layout: str = "fit_pad_crop"
    model_id: str | None = None


class AdaptRunBody(AdaptEstimateBody):
    fit_mode: str = "fit"
    max_cost: float | None = None


class PresetByteCapBody(BaseModel):
    max_bytes: int
    op: str = "lte"


class PresetMarginsBody(BaseModel):
    left: int = 0
    right: int = 0
    top: int = 0
    bottom: int = 0


class PresetCreateBody(BaseModel):
    id: str | None = None
    label: str
    partner: str | None = None
    platform: str | None = None
    width: int
    height: int
    byte_cap: PresetByteCapBody | None = None
    safe_rect_margins_px: PresetMarginsBody | None = None


class BatchItemBody(BaseModel):
    asset_id: str | None = None
    source_url: str | None = None
    preset_ids: list[str]


class BatchBody(BaseModel):
    items: list[BatchItemBody]
    fit_mode: str = "pad"
    layout: str = "fit_pad_crop"


def _oauth_redirect_uri(request: Request) -> str:
    """Callback URL for provider sign-in.

    A configured public origin wins. Otherwise only loopback (and the test
    client host) may supply the host, so a forged Host header cannot receive
    the authorization code.
    """
    configured = os.environ.get("VINCI_PUBLIC_BASE_URL", "").strip().rstrip("/")
    if configured:
        base = configured
    else:
        host = (request.url.hostname or "").lower()
        if FROM_PHONE in request.scope:  # the provider sends the browser back to this computer
            raise HTTPException(400, "sign in to a provider on the computer where Vinci runs")
        if host not in _OAUTH_LOOPBACK_HOSTS:
            raise HTTPException(
                status_code=400,
                detail="set VINCI_PUBLIC_BASE_URL before starting OAuth on a public host",
            )
        base = str(request.base_url).rstrip("/")
    return f"{base}/providers/oauth/callback"


def _etag_json(request: Request, payload: Any) -> Response:
    """JSON with a weak ETag, or an empty 304 when ``If-None-Match`` names it.

    ``no-cache`` makes the browser ask each time, so a new key or model shows at once, while an
    unchanged answer costs a 304 with no body instead of the whole JSON.

    Args:
        request: The call, for its ``If-None-Match`` header.
        payload: The JSON body.
    Returns:
        A 200 JSONResponse, or a 304 Response, both with ``ETag`` and ``Cache-Control``.
    """
    response = JSONResponse(jsonable_encoder(payload))
    etag = f'W/"{hashlib.sha256(response.body).hexdigest()[:16]}"'
    headers = {"ETag": etag, "Cache-Control": "private, no-cache"}
    raw_tags = request.headers.get("if-none-match", "").split(",")
    asked = {t.strip().removeprefix("W/") for t in raw_tags}
    if "*" in asked or etag.removeprefix("W/") in asked:
        return Response(status_code=304, headers=headers)
    response.headers.update(headers)
    return response


def _media(request: Request, blob: bytes, mime: str) -> Response:
    """The bytes of a media file, or the part of it that a ``Range`` header asks for.

    WebKit (the Mac app, Safari) shows and plays no video without the parts. Bug fixed (each video
    on the Assets page of the Mac app, found on 2026-12-26 in a test, 0 reports, COREPRODUC-989):
    the file of a library item ignored the header.

    Args:
        request: The call, for its ``Range`` header.
        blob: The whole file.
        mime: Its media type.
    Returns:
        A 200 Response with the file, or a 206 one with the part.

    Raises:
        HTTPException: 416, the range is not valid or not in the file.
    """
    total = len(blob)
    range_header = request.headers.get("range")
    if range_header and range_header.startswith("bytes="):
        spec = range_header.removeprefix("bytes=").split("-", 1)
        try:
            start = int(spec[0]) if spec[0] else 0
            end = int(spec[1]) if len(spec) > 1 and spec[1] else total - 1
        except ValueError:
            raise HTTPException(status_code=416, detail="invalid range") from None
        end = min(end, total - 1)
        if start > end or start >= total:
            raise HTTPException(status_code=416, detail="range not satisfiable")
        chunk = blob[start : end + 1]
        headers = {
            "Content-Range": f"bytes {start}-{end}/{total}",
            "Accept-Ranges": "bytes",
            "Content-Length": str(len(chunk)),
        }
        return Response(content=chunk, status_code=206, media_type=mime, headers=headers)
    return Response(
        content=blob,
        media_type=mime,
        headers={"Accept-Ranges": "bytes", "Content-Length": str(total)},
    )


@functools.lru_cache(maxsize=1)
def _studio_html(mtime_ns: int) -> str:
    """The 180 KB studio.html, read once per file version (``mtime_ns`` is the cache key)."""
    return STUDIO_HTML.read_text(encoding="utf-8")


def _has_active_work(eng: Any) -> bool:
    """True while a job or run is queued or running, or an agent works in a review thread
    (COREPRODUC-843, 898).

    One indexed ``LIMIT 1`` query on the store's tables, not a scan of every run, so ``/healthz``
    and the idle-exit watch can ask often. A store without SQL tables (a test fake) lists jobs.

    Args:
        eng: The daemon engine.
    Returns:
        True when any job, run or agent is in flight.
    """
    agents = sys.modules.get("vinci_daemon.olf_agents")  # loaded only when vinci_olf is installed
    if agents and any(turn.busy for turn in list(agents._TURNS.values())):
        return True
    store = eng.store
    conn, lock = getattr(store, "_conn", None), getattr(store, "_lock", None)
    if conn is None or lock is None:
        return any(str(getattr(j, "state", "")) in ("queued", "running") for j in store.list_jobs())
    sql = (
        "SELECT 1 FROM jobs WHERE state IN ('queued','running') "
        "UNION ALL SELECT 1 FROM runs WHERE state IN ('queued','running') LIMIT 1"
    )
    with lock:
        return conn.execute(sql).fetchone() is not None


def _import_limit() -> int | None:
    """The largest .volf a show import unpacks to (``vinci_olf.package.MAX_BYTES``), or None
    when the Shows engine is not installed."""
    try:
        from vinci_olf.package import MAX_BYTES
    except ImportError:
        return None
    return MAX_BYTES


def create_app(engine: Engine | None = None, sheets_client: Any | None = None) -> FastAPI:
    persistence = None
    journal = None
    journal_token = None
    heartbeat: JournalWriterHeartbeat | None = None
    if engine is None:
        journal_token = None
        persistence_lock_held = False
        home_path = Path(os.environ.get("VINCI_HOME", str(default_home()))).expanduser()
        try:
            journal = journal_from_env(home_path)
        except JournalConfigError as exc:
            raise RuntimeError(str(exc)) from exc
        persistence = persistence_from_env(home_path)
        try:
            if persistence is not None and journal is None:
                persistence.acquire_lock()
                persistence_lock_held = True
                persistence.restore_if_present()
            elif persistence is not None and journal is not None:
                # Compaction-only; acknowledged metadata comes from the durable ledger.
                persistence.acquire_lock()
                persistence_lock_held = True
            if journal is not None:
                journal_token = journal.acquire_writer()
            eng = Engine(home=home_path)
            eng._journal = journal  # noqa: SLF001 — outbox output receipts
            eng._journal_token = journal_token  # noqa: SLF001
            if journal is not None and journal_token is not None:

                def _receipt_hook(run_id: str, run_body: dict[str, Any], parent_op_id: str) -> None:
                    commit_run_receipt_before_complete(
                        journal,
                        eng,
                        parent_op_id=parent_op_id,
                        run_id=run_id,
                        run_body=run_body,
                    )

                eng._commit_run_receipt_hook = _receipt_hook  # noqa: SLF001
                if os.environ.get("VINCI_TEST_DISABLE_HEARTBEAT") != "1":
                    heartbeat = JournalWriterHeartbeat(journal, journal_token, eng)
                    attach_heartbeat(eng, heartbeat)
                    heartbeat.start()
                reconcile_pending_outbox(journal, eng)
            elif journal is None:  # one daemon per home: a run from before is not running now
                eng.recover_interrupted_jobs()
        except Exception:
            if heartbeat is not None:
                heartbeat.stop()
            if journal is not None and journal_token is not None:
                try:
                    release_tok = heartbeat.token if heartbeat is not None else journal_token
                    journal.release_writer(release_tok)
                except JournalError:
                    pass
            if persistence_lock_held and persistence is not None:
                try:
                    persistence.release_lock()
                except Exception:  # noqa: BLE001 — best-effort unlock for restart
                    pass
            raise
    else:
        eng = engine
        heartbeat = None

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.persistence = persistence
        app.state.journal = journal
        app.state.journal_token = journal_token
        app.state.journal_heartbeat = heartbeat
        snapshot_role = os.environ.get("VINCI_HOME_SNAPSHOT_ROLE", "compact")
        if persistence is not None and snapshot_role == "compact":
            persistence.start_background()
        if os.environ.get("VINCI_EMIT_READY", "") == "1":
            from vinci_daemon.desktop_boot import emit_ready

            port = int(os.environ.get("VINCI_DAEMON_PORT", str(DAEMON_PORT)))
            nonce = os.environ.get("VINCI_READY_NONCE", os.environ.get("VINCI_LAUNCH_NONCE", ""))
            emit_ready(port, nonce)
        if app.state.olf_recover:  # agents that worked when the last daemon ended
            app.state.olf_recover(Path(eng.config.home))
        await door.start()
        yield
        ends = [door.close()]
        if agents := sys.modules.get("vinci_daemon.olf_agents"):  # only when vinci_olf is installed
            ends.append(run_in_threadpool(agents.shut_down))
        await asyncio.gather(*ends)  # the Mac app gives all of this 8 seconds
        if heartbeat is not None:
            heartbeat.stop()
        if journal is not None and journal_token is not None:
            journal.release_writer(heartbeat.token if heartbeat is not None else journal_token)
        if persistence is not None:
            persistence.stop()

    app = FastAPI(title="vinci-daemon", version="0.8.0", lifespan=lifespan)
    app.state.engine = eng
    door = app.state.door = Door(app, Path(eng.config.home))  # the person's phone
    app.state.olf_recover = None
    app.state.sheets_client = sheets_client
    app.state.persistence = persistence
    app.state.journal = journal
    app.state.journal_token = journal_token
    # Resident daemon (COREPRODUC-843): a client restarts a daemon whose fingerprint is not its own;
    # every request but a /healthz probe restarts the idle-exit clock (main() starts the watch).
    fingerprint = daemon_fingerprint()
    app.state.fingerprint = fingerprint
    idle = app.state.idle_exit = IdleExitController()

    def touch_idle_clock(app: Any) -> Any:
        """Plain ASGI wrapper (no BaseHTTPMiddleware): streams and ranges pass through unchanged."""

        async def asgi(scope: Any, receive: Any, send: Any) -> None:
            # A health poll must not keep a resident daemon alive.
            if scope["type"] == "http" and scope["path"] != "/healthz":
                idle.touch()
                door.saw(scope)
            await app(scope, receive, send)

        return asgi

    app.add_middleware(touch_idle_clock)  # innermost: only requests past bridge auth count

    desktop = os.environ.get("VINCI_DESKTOP", "") == "1"
    selfhost = desktop or os.environ.get("VINCI_SELFHOST", "") == "1" or bool(
        os.environ.get("VINCI_BRIDGE_TOKEN", "").strip()
    )
    if not selfhost:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=["*"],
            allow_methods=["*"],
            allow_headers=["*"],
        )
    app.add_middleware(JournalHealthMiddleware)
    if journal is None:
        app.add_middleware(PersistenceHealthMiddleware)
    app.add_middleware(BridgeAuthMiddleware)

    @app.get("/")
    def root() -> RedirectResponse:
        return RedirectResponse(url="/studio")

    @app.get("/studio", response_class=HTMLResponse)
    def studio() -> str:
        return _studio_html(STUDIO_HTML.stat().st_mtime_ns)

    @app.get("/studio/manifest.webmanifest")
    def studio_manifest() -> Response:
        return Response(
            content=json.dumps(STUDIO_MANIFEST),
            media_type="application/manifest+json",
        )

    @app.get("/studio/icon.svg")
    def studio_icon() -> Response:
        return Response(STUDIO_ICON.read_text(encoding="utf-8"), media_type="image/svg+xml")

    def route_paths() -> dict[str, dict[str, Any]]:
        """``paths`` of ``/openapi.json``, plus ``/bootstrap`` when ``VINCI_STUDIO_BOOTSTRAP=1``.

        The Studio boots from ``/bootstrap`` when it is listed. The local e2e specs intercept the
        separate boot calls (``/doctor``, ``/models``, ``/runs``), so the local list leaves it out.
        """
        extra = ["/bootstrap"] if os.environ.get("VINCI_STUDIO_BOOTSTRAP", "") == "1" else []
        return {p: {} for p in sorted([*app.openapi()["paths"], *extra])}

    @app.get("/routes")
    def route_list(response: Response) -> dict[str, Any]:
        """Studio boot probe: ``paths`` of ``/openapi.json`` (~2 KB instead of 90 KB)."""
        response.headers["Cache-Control"] = "public, max-age=300"
        return {"paths": route_paths()}

    # Kept out of /openapi.json: /routes lists it only on opt-in.
    @app.get("/bootstrap", include_in_schema=False)
    def bootstrap(project: str = "") -> dict[str, Any]:
        """The Studio's whole start in one call (COREPRODUC-842), as the hosted ``/bootstrap``.

        Args:
            project: The project the tab asks for; used when it exists and is open, else the
                default project, else the newest open one.
        Returns:
            doctor, models, skills, templates, presets, settings, routes, projects, picked_project,
            board, board_rev, runs and assets.
        """
        started = time.monotonic()
        rows = projects.store(eng).all()
        open_rows = [p for p in rows if not p.get("archived_at")]
        picked = next((p for p in open_rows if p["id"] == project), None) or next(
            (p for p in open_rows if p.get("default")), None
        ) or (open_rows[0] if open_rows else None)
        pid = picked["id"] if picked else ""
        saved = projects.store(eng).get(pid) if pid else {"board": None, "board_rev": 0}
        out = {
            "doctor": doctor(),
            "models": eng.models(),
            "skills": skills()["skills"],
            "templates": eng.templates(),
            "presets": eng.adapt_presets(),
            "settings": eng.settings(),
            "routes": route_paths(),
            "projects": rows,
            "picked_project": pid or None,
            "board": saved["board"],
            "board_rev": saved["board_rev"],
            "runs": list_runs(pid)["runs"],
            "assets": list_assets(pid)["assets"],
        }
        logging.getLogger("vinci.daemon").info(
            "bootstrap project=%s asked=%s runs=%d assets=%d ms=%.1f",
            pid, project, len(out["runs"]), len(out["assets"]), (time.monotonic() - started) * 1000,
        )
        return out

    @app.get("/healthz")
    def healthz() -> dict[str, str]:
        """Health, build ``fingerprint`` and ``busy`` ("1" while a job or run is in flight)."""
        journal_state = app.state.journal
        if journal_state is not None and not journal_state.healthy():
            raise HTTPException(status_code=503, detail="journal_unhealthy")
        persistence = app.state.persistence
        if journal_state is None and persistence is not None and not persistence.healthy:
            raise HTTPException(status_code=503, detail="persistence_unhealthy")
        try:
            busy = _has_active_work(eng)
        except Exception:  # noqa: BLE001 - a failed check counts as busy, as the idle watch does
            logging.getLogger("vinci.daemon").exception("healthz: busy check failed")
            busy = True
        payload: dict[str, str] = {
            "status": "ok",
            **eng.handshake(),
            "fingerprint": fingerprint,
            "busy": "1" if busy else "0",
        }
        if desktop:
            payload["desktop"] = "1"
            payload["pid"] = str(os.getpid())
            payload["launch_nonce"] = os.environ.get("VINCI_LAUNCH_NONCE", "")
        return payload

    @app.get("/handshake")
    def handshake() -> dict[str, str]:
        return eng.handshake()

    @app.post("/init")
    def init(body: InitBody, request: Request) -> dict[str, Any]:
        return with_journal_ack(
            request,
            method="POST",
            path="/init",
            payload=body.model_dump(),
            blob_keys=[],
            build_response=lambda: eng.init_home(demo=body.demo),
        )

    @app.get("/doctor")
    def doctor() -> dict[str, Any]:
        # File limits the Studio checks before an upload (COREPRODUC-710): no cap on a local
        # upload (it streams to disk); a .volf import unpacks to at most vinci_olf's limit.
        return eng.doctor() | {"limits": {"upload_bytes": None, "import_bytes": _import_limit()}}

    @app.get("/settings")
    def get_settings() -> dict[str, Any]:
        return eng.settings()

    @app.patch("/settings")
    def patch_settings(body: SettingsBody, request: Request) -> dict[str, Any]:
        def _apply() -> dict[str, Any]:
            try:
                return eng.update_settings(
                    preference=body.preference,
                    monthly_cap_usd=body.monthly_cap_usd,
                    require_approval_over=body.require_approval_over,
                    gsheet_id=body.gsheet_id,
                    gsheet_tab=body.gsheet_tab,
                    output_destination_kind=body.output_destination_kind,
                    output_local_dir=body.output_local_dir,
                    output_photos_album=body.output_photos_album,
                    output_r2_prefix=body.output_r2_prefix,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

        return with_journal_ack(
            request,
            method="PATCH",
            path="/settings",
            payload=body.model_dump(exclude_none=True),
            blob_keys=[],
            build_response=_apply,
        )

    @app.post("/runs")
    def create_run(body: RunBody, request: Request) -> dict[str, Any]:
        spec = WorkflowSpec.model_validate(body.workflow) if body.workflow else None
        if spec is None and body.workflow_path:
            path = Path(body.workflow_path).expanduser().resolve()
            if not path.is_file():
                raise HTTPException(status_code=400, detail="workflow file not found")
            loaded = yaml.safe_load(path.read_text(encoding="utf-8"))
            spec = WorkflowSpec.model_validate(loaded)

        op_id = client_operation_id(request)
        project_id = projects.stamp(eng, body.project_id)  # fixed at the start: a run never moves

        def _accept() -> dict[str, Any]:
            run = _start()
            projects.store(eng).link("run", str(run.get("id")), project_id, only_once=True)
            return run

        def _start() -> dict[str, Any]:
            try:
                if getattr(eng, "_journal", None) is None:
                    return eng.start_run(
                        body.skill,
                        body.inputs,
                        max_cost=body.max_cost,
                        preference=body.preference,
                        workflow=spec,
                        model_id=body.model_id,
                    )
                return eng.accept_run(
                    body.skill,
                    body.inputs,
                    max_cost=body.max_cost,
                    preference=body.preference,
                    workflow=spec,
                    model_id=body.model_id,
                    operation_id=op_id,
                )
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=400, detail=f"{type(exc).__name__}: {exc}") from exc

        return with_journal_ack(
            request,
            method="POST",
            path="/runs",
            payload=body.model_dump(exclude_none=True),
            blob_keys=[],
            build_response=_accept,
            operation_id=op_id,
        )

    @app.get("/runs")
    def list_runs(project: str = "") -> dict[str, Any]:
        """Every run, or with ``project`` that project's runs without Shows renders."""
        runs = eng.store.list_runs()
        return {"runs": projects.filter_runs(eng, runs, project) if project else runs}

    @app.get("/runs/{run_id}")
    def get_run(run_id: str) -> dict[str, Any]:
        run = eng.store.get_run(run_id)
        if run is None:
            raise HTTPException(status_code=404, detail="run not found")
        return run

    @app.post("/runs/{run_id}/approve")
    def approve_run(run_id: str, request: Request) -> dict[str, Any]:
        path = f"/runs/{run_id}/approve"

        def _approve() -> dict[str, Any]:
            try:
                run = eng.approve_run(run_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="run not found") from exc
            except ValueError as exc:  # approved twice (two Studio tabs): 409, not a 500
                raise HTTPException(
                    status_code=409, detail="This run does not wait for approval now."
                ) from exc
            if run.get("olf"):  # a Shows render: its takes go in the show (COREPRODUC-804)
                from vinci_olf.render import record_parked

                record_parked(eng, run_id)
                run = eng.store.get_run(run_id) or run
            return run

        return with_journal_ack(
            request,
            method="POST",
            path=path,
            payload={"run_id": run_id},
            blob_keys=[],
            build_response=_approve,
        )

    @app.post("/runs/{run_id}/cancel")
    def cancel_run(run_id: str, request: Request) -> dict[str, Any]:
        path = f"/runs/{run_id}/cancel"

        def _cancel() -> dict[str, Any]:
            try:
                return eng.cancel_run(run_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="run not found") from exc

        return with_journal_ack(
            request,
            method="POST",
            path=path,
            payload={"run_id": run_id},
            blob_keys=[],
            build_response=_cancel,
        )

    @app.get("/jobs/{job_id}")
    def get_job(job_id: str) -> dict[str, Any]:
        job = eng.store.get_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="job not found")
        return job.model_dump(mode="json")

    @app.get("/events")
    async def events(run_id: str | None = None, sse: bool = Query(default=False)) -> Any:
        if not sse:
            return {"events": eng.store.list_events(run_id)}

        async def gen() -> AsyncIterator[str]:
            last = 0
            idle = 0
            while idle < 50:
                rows = eng.store.list_events(run_id, after_id=last)
                if not rows:
                    idle += 1
                    yield ": keepalive\n\n"
                    await asyncio.sleep(0.05)
                    continue
                idle = 0
                for row in rows:
                    last = int(row["id"])
                    yield f"data: {json.dumps(row, default=str)}\n\n"
                run = eng.store.get_run(run_id) if run_id else None
                if run and run["state"] in {"completed", "failed", "cancelled"}:
                    break

        return StreamingResponse(gen(), media_type="text/event-stream")

    @app.get("/find")
    def find(q: str = "", limit: int = 20) -> dict[str, Any]:
        return {"query": q, "hits": eng.find(q, limit=limit)}

    @app.get("/library")
    def list_library(
        kind: str | None = None,
        model: str | None = None,
        provider: str | None = None,
        date: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        q: str | None = None,
        tool: str | None = None,
        section: str | None = None,
        limit: int = 100,
        project: str = "",
    ) -> dict[str, Any]:
        out = eng.list_library(
            kind=kind,
            model=model,
            provider=provider,
            date=date,
            date_from=date_from,
            date_to=date_to,
            q=q,
            tool=tool,
            section=section,
            limit=10_000 if project else limit,  # filtered below, then cut to the limit
        )
        if project:
            ids = projects.asset_ids(eng, project)
            items = [item for item in out["items"] if str(item.get("asset_id")) in ids]
            out["items"] = items[:limit]
        return out

    @app.post("/library/scan")
    def scan_library() -> dict[str, Any]:
        return eng.list_library()

    @app.get("/library/items/{item_id}")
    def get_library_item(item_id: str) -> dict[str, Any]:
        item = eng.get_library_item(item_id)
        if item is None:
            raise HTTPException(status_code=404, detail="library item not found")
        return item

    @app.patch("/library/items/{item_id}")
    def patch_library_item(
        item_id: str, body: LibraryItemPatch, request: Request
    ) -> dict[str, Any]:
        if body.favorite is None:
            raise HTTPException(status_code=400, detail="favorite is required")

        def _patch() -> dict[str, Any]:
            try:
                return eng.favorite_library_item(item_id, body.favorite is True)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="library item not found") from exc

        return with_journal_ack(
            request,
            method="PATCH",
            path=f"/library/items/{item_id}",
            payload={"item_id": item_id, "favorite": body.favorite},
            blob_keys=[],
            build_response=_patch,
        )

    @app.post("/library/items/{item_id}/restore")
    def restore_library_item(item_id: str, request: Request) -> dict[str, Any]:
        def _restore() -> dict[str, Any]:
            try:
                return eng.restore_library_item(item_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="library item not found") from exc

        return with_journal_ack(
            request,
            method="POST",
            path=f"/library/items/{item_id}/restore",
            payload={"item_id": item_id},
            blob_keys=[],
            build_response=_restore,
        )

    @app.delete("/library/items/{item_id}")
    def delete_library_item(
        item_id: str, request: Request, purge: bool = False
    ) -> dict[str, Any]:
        def _delete() -> dict[str, Any]:
            try:
                if purge:
                    return eng.purge_library_item(item_id)
                return eng.delete_library_item(item_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="library item not found") from exc

        return with_journal_ack(
            request,
            method="DELETE",
            path=f"/library/items/{item_id}",
            payload={"item_id": item_id, "purge": purge},
            blob_keys=[],
            build_response=_delete,
        )

    @app.get("/library/items/{item_id}/file")
    def library_item_file(item_id: str, request: Request) -> Response:
        try:
            path, blob, mime = eng.library_media(item_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="library item not found") from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="library media not found") from exc
        if path is not None:
            return FileResponse(path, media_type=mime)
        return _media(request, blob or b"", mime)

    @app.get("/assets")
    def list_assets(project: str = "") -> dict[str, Any]:
        """Every asset, or with ``project`` that project's uploads and run outputs."""
        assets = eng.store.list_assets()
        if project:
            ids = projects.asset_ids(eng, project)
            assets = [a for a in assets if a.id in ids]
        return {"assets": [a.model_dump(mode="json") for a in assets]}

    @app.post("/assets")
    async def upload_asset(
        request: Request, file: UploadFile, project_id: str = Form("")
    ) -> dict[str, Any]:
        project_id = projects.stamp(eng, project_id or None) or ""
        # The upload streams from its spooled file into the store, never whole in memory.
        # (COREPRODUC-710)
        asset = await run_in_threadpool(
            eng.ingest_stream,
            file.file,
            mime=file.content_type or "application/octet-stream",
            filename=file.filename,
        )
        dumped = asset.model_dump(mode="json")
        projects.store(eng).link("asset", str(asset.id), project_id)
        return with_journal_ack(
            request,
            method="POST",
            path="/assets",
            payload={
                "filename": file.filename,
                "bytes": asset.bytes,
                "project_id": project_id or None,
            },
            blob_keys=[str(asset.id)],
            build_response=lambda: dumped,
        )

    @app.get("/assets/{asset_id}")
    def get_asset(asset_id: str) -> dict[str, Any]:
        asset = eng.store.get_asset(asset_id)
        if asset is None:
            raise HTTPException(status_code=404, detail="asset not found")
        return asset.model_dump(mode="json")

    @app.get("/assets/{asset_id}/file")
    def asset_file(asset_id: str, request: Request) -> Response:
        if not eng.cas.exists(asset_id):
            raise HTTPException(status_code=404, detail="asset not found")
        asset = eng.store.get_asset(asset_id)
        mime = asset.mime if asset else "application/octet-stream"
        return _media(request, eng.cas.get(asset_id), mime)

    @app.get("/receipts/{job_id}")
    def get_receipt(job_id: str) -> dict[str, Any]:
        receipt = eng.store.get_receipt(job_id)
        if receipt is None:
            raise HTTPException(status_code=404, detail="receipt not found")
        dumped = receipt.model_dump(mode="json")
        return {"uri": f"vinci://receipts/{job_id}", **dumped}

    @app.get("/models")
    def models(
        request: Request,
        capability: str | None = None,
        max_price: float | None = Query(default=None),
    ) -> Response:
        # ETag + 304: an unchanged list costs no body on the next Studio load.
        return _etag_json(request, {
            "protocol_version": PROTOCOL_VERSION,
            "models": eng.models(capability=capability, max_price=max_price),
        })

    @app.get("/skills")
    def skills(q: str | None = None) -> dict[str, Any]:
        hits = eng.skills.search(q or "")
        return {"skills": [eng.skills.inspect_skill(s) for s in hits]}

    @app.get("/templates")
    def templates() -> dict[str, Any]:
        return {"templates": eng.templates()}

    @app.get("/templates/{template_id}")
    def get_template_row(template_id: str) -> dict[str, Any]:
        try:
            return get_template(template_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="template not found") from exc

    @app.get("/templates/{template_id}/preview.svg")
    def template_preview(template_id: str) -> Response:
        return Response(preview_svg(template_id), media_type="image/svg+xml")

    @app.post("/skills/install")
    def install_skill(body: InstallSkillBody, request: Request) -> dict[str, Any]:
        def _install() -> dict[str, Any]:
            try:
                return eng.install_skill(body.path)
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=400, detail=f"{type(exc).__name__}: {exc}") from exc

        return with_journal_ack(
            request,
            method="POST",
            path="/skills/install",
            payload=body.model_dump(),
            blob_keys=[],
            build_response=_install,
        )

    @app.post("/workflows/import/comfy")
    def import_comfy(body: ComfyImportBody, request: Request) -> dict[str, Any]:
        def _import() -> dict[str, Any]:
            try:
                spec = eng.import_comfy_graph(body.graph)
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=400, detail=f"{type(exc).__name__}: {exc}") from exc
            if not body.run:
                return {"workflow": spec.model_dump(mode="json")}
            try:
                return eng.start_run(
                    None,
                    body.inputs,
                    max_cost=body.max_cost,
                    workflow=spec,
                )
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=400, detail=f"{type(exc).__name__}: {exc}") from exc

        return with_journal_ack(
            request,
            method="POST",
            path="/workflows/import/comfy",
            payload=body.model_dump(exclude_none=True),
            blob_keys=[],
            build_response=_import,
        )

    @app.get("/cost/report")
    def cost_report(by: str = "provider") -> dict[str, Any]:
        return eng.cost_report(by=by)

    @app.get("/adapt/presets")
    def adapt_presets() -> dict[str, Any]:
        return {"presets": eng.adapt_presets()}

    @app.post("/adapt/estimate")
    def adapt_estimate(body: AdaptEstimateBody) -> dict[str, Any]:
        try:
            return eng.estimate_adapt(
                source_asset=body.source_asset,
                targets=[t.model_dump(exclude_none=True) for t in body.targets],
                layout=body.layout,
                model_id=body.model_id,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/adapt/run")
    def adapt_run(body: AdaptRunBody, request: Request) -> dict[str, Any]:
        op_id = client_operation_id(request)

        def _run() -> dict[str, Any]:
            try:
                return eng.run_adapt(
                    source_asset=body.source_asset,
                    targets=[t.model_dump(exclude_none=True) for t in body.targets],
                    layout=body.layout,
                    fit_mode=body.fit_mode,
                    model_id=body.model_id,
                    max_cost=body.max_cost,
                    receipt_parent_op_id=op_id,
                )
            except PermissionError as exc:
                raise HTTPException(status_code=403, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=500, detail=f"{type(exc).__name__}: {exc}") from exc

        blob_keys = [body.source_asset] if body.source_asset else []
        return with_journal_ack(
            request,
            method="POST",
            path="/adapt/run",
            payload=body.model_dump(exclude_none=True),
            blob_keys=blob_keys,
            build_response=_run,
            operation_id=op_id,
        )

    @app.get("/presets")
    def list_presets() -> dict[str, Any]:
        return {"presets": eng.adapt_presets()}

    @app.post("/presets")
    def create_preset(body: PresetCreateBody, request: Request) -> dict[str, Any]:
        def _create() -> dict[str, Any]:
            try:
                preset = eng.save_custom_preset(body.model_dump(exclude_none=True))
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            return {"preset": preset}

        return with_journal_ack(
            request,
            method="POST",
            path="/presets",
            payload=body.model_dump(exclude_none=True),
            blob_keys=[],
            build_response=_create,
        )

    @app.delete("/presets/{preset_id}")
    def delete_preset(preset_id: str, request: Request) -> dict[str, Any]:
        def _delete() -> dict[str, Any]:
            try:
                eng.remove_custom_preset(preset_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="preset not found") from exc
            return {"deleted": preset_id}

        return with_journal_ack(
            request,
            method="DELETE",
            path=f"/presets/{preset_id}",
            payload={"preset_id": preset_id},
            blob_keys=[],
            build_response=_delete,
        )

    @app.post("/adapts/batch")
    def create_adapt_batch(body: BatchBody, request: Request) -> dict[str, Any]:
        batch_op_id = client_operation_id(request)

        def _batch() -> dict[str, Any]:
            try:
                return eng.start_adapt_batch(
                    [item.model_dump(exclude_none=True) for item in body.items],
                    fit_mode=body.fit_mode,
                    layout=body.layout,
                    operation_id=batch_op_id,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=500, detail=f"{type(exc).__name__}: {exc}") from exc

        asset_ids = [str(i.asset_id) for i in body.items if i.asset_id]
        return with_journal_ack(
            request,
            method="POST",
            path="/adapts/batch",
            payload=body.model_dump(exclude_none=True),
            blob_keys=asset_ids,
            build_response=_batch,
            operation_id=batch_op_id,
        )

    @app.get("/adapts/batch/{batch_id}/bundle.zip")
    def adapt_batch_bundle(batch_id: str) -> Response:
        try:
            data = eng.adapt_batch_bundle(batch_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="batch not found") from exc
        return Response(
            content=data,
            media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="bundle.zip"'},
        )

    @app.get("/adapts/batch/{batch_id}")
    def adapt_batch_status(batch_id: str) -> dict[str, Any]:
        try:
            return eng.adapt_batch_status(batch_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="batch not found") from exc

    @app.post("/integrations/gsheet/sync")
    def gsheet_sync(request: Request) -> dict[str, Any]:
        path = "/integrations/gsheet/sync"
        from vinci_runtime.sheets import sync_sheet

        from vinci_daemon.gsheet_live import SheetsConfigError, build_live_sheet_client

        settings = eng.settings()
        if not settings.get("gsheet_id") or not settings.get("gsheet_tab"):
            raise HTTPException(
                status_code=501,
                detail=(
                    "Google Sheet sync is not configured: set gsheet_id and gsheet_tab "
                    "via PATCH /settings."
                ),
            )
        client = app.state.sheets_client
        if client is None:
            try:
                client = build_live_sheet_client()
            except SheetsConfigError as exc:
                raise HTTPException(status_code=501, detail=str(exc)) from exc
        def _sync() -> dict[str, Any]:
            try:
                return sync_sheet(
                    eng,
                    client,
                    sheet_id=str(settings["gsheet_id"]),
                    tab=str(settings["gsheet_tab"]),
                    public_base=str(request.base_url).rstrip("/"),
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=500, detail=f"{type(exc).__name__}: {exc}") from exc

        return with_journal_ack(
            request,
            method="POST",
            path=path,
            payload={"gsheet_id": settings.get("gsheet_id"), "tab": settings.get("gsheet_tab")},
            blob_keys=[],
            build_response=_sync,
        )

    @app.get("/providers")
    def providers() -> dict[str, Any]:
        return eng.doctor()["providers"]

    @app.post("/providers")
    def add_provider(body: ProviderBody, request: Request) -> dict[str, Any]:
        def _add() -> dict[str, Any]:
            try:
                return eng.add_provider(
                    body.id,
                    from_env=body.from_env,
                    secret=body.secret,
                    extra_secret=body.extra_secret,
                    extra_from_env=body.extra_from_env,
                    url=body.url,
                    account_id=body.account_id,
                    label=body.label,
                    authorize_url=body.authorize_url,
                )
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="unknown provider") from exc
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

        return with_journal_ack(
            request,
            method="POST",
            path="/providers",
            payload={"id": body.id},
            blob_keys=[],
            build_response=_add,
        )

    @app.delete("/providers/{name}")
    def delete_provider(name: str, request: Request) -> dict[str, str]:
        def _remove() -> dict[str, str]:
            eng.remove_provider(name)
            return {"removed": name}

        return with_journal_ack(
            request,
            method="DELETE",
            path=f"/providers/{name}",
            payload={"name": name},
            blob_keys=[],
            build_response=_remove,
        )

    @app.post("/providers/{name}/oauth")
    def oauth_start(name: str, request: Request) -> dict[str, Any]:
        def _oauth() -> dict[str, Any]:
            redirect_uri = _oauth_redirect_uri(request)
            try:
                return eng.oauth_start(name, redirect_uri)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="unknown provider") from exc
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc

        return with_journal_ack(
            request,
            method="POST",
            path=f"/providers/{name}/oauth",
            payload={"name": name},
            blob_keys=[],
            build_response=_oauth,
        )

    @app.post("/providers/{name}/disconnect")
    def oauth_disconnect(name: str, request: Request) -> dict[str, Any]:
        def _drop() -> dict[str, str]:
            try:
                return eng.disconnect_oauth(name)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail="unknown provider") from exc

        return with_journal_ack(
            request,
            method="POST",
            path=f"/providers/{name}/disconnect",
            payload={"name": name},
            blob_keys=[],
            build_response=_drop,
        )

    @app.get("/providers/oauth/callback", response_class=HTMLResponse)
    def oauth_callback(
        request: Request,
        code: str = "",
        state: str = "",
        error: str = "",
    ) -> HTMLResponse:
        from vinci_mcp.connectors import connector_for
        from vinci_mcp.oauth import callback_block_reason, discard_pending, result_page

        blocked = callback_block_reason(state)
        if error:
            discard_pending(state)
            blocked = blocked or "authorization was denied"
        if blocked:
            return HTMLResponse(result_page("", blocked), status_code=400)

        def _finish() -> dict[str, Any]:
            try:
                return eng.oauth_callback(code=code, state=state, error=error)
            except ValueError as exc:
                return {"ok": False, "detail": str(exc)}

        body = with_journal_ack(
            request,
            method="GET",
            path="/providers/oauth/callback",
            payload={"has_code": bool(code), "has_state": bool(state)},
            blob_keys=[],
            build_response=_finish,
        )
        if not body.get("ok"):
            return HTMLResponse(result_page("", str(body.get("detail") or "Sign-in failed.")))
        # A preset (Higgsfield, Magnific) has a name; another server gets "Signed in".
        connector = connector_for(str(body.get("id") or ""))
        return HTMLResponse(result_page(connector.label if connector else ""))

    @app.post("/agent/plan")
    def agent_plan(body: AgentPlanBody) -> dict[str, Any]:
        return eng.plan_brief(body.brief)

    @app.get("/collab/sessions")
    def collab_list() -> dict[str, Any]:
        return {"sessions": eng.collab_list()}

    @app.post("/collab/sessions")
    def collab_create(body: CollabBody, request: Request) -> dict[str, Any]:
        return with_journal_ack(
            request,
            method="POST",
            path="/collab/sessions",
            payload=body.model_dump(exclude_none=True),
            blob_keys=[],
            build_response=lambda: eng.collab_create(body.name),
        )

    @app.get("/collab/sessions/{sid}")
    def collab_get(sid: str) -> dict[str, Any]:
        try:
            return eng.collab_get(sid)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="session not found") from exc

    @app.put("/collab/sessions/{sid}")
    def collab_put(sid: str, body: CollabBody, request: Request) -> dict[str, Any]:
        return with_journal_ack(
            request,
            method="PUT",
            path=f"/collab/sessions/{sid}",
            payload={"sid": sid, "name": body.name},
            blob_keys=[],
            build_response=lambda: eng.collab_put(sid, body.snapshot, body.name),
        )

    @app.post("/catalog/refresh")
    def catalog_refresh(request: Request) -> dict[str, Any]:
        return with_journal_ack(
            request,
            method="POST",
            path="/catalog/refresh",
            payload={},
            blob_keys=[],
            build_response=lambda: eng.catalog_refresh(),
        )

    @app.get("/jobs")
    def list_jobs() -> dict[str, Any]:
        return {"jobs": [j.model_dump(mode="json") for j in eng.store.list_jobs()]}

    @app.post("/mcp", response_model=None)
    async def mcp(request: Request) -> dict[str, Any] | Response:
        message = await request.json()
        method = str(message.get("method") or "") if isinstance(message, dict) else ""
        if method.startswith("notifications/"):
            return Response(status_code=202)  # MCP: a notification gets 202 and no body
        from vinci_storage.journal_payload import mcp_ledger_payload, mcp_operation_id_suffix

        ledger_payload = mcp_ledger_payload(message)
        op_suffix = mcp_operation_id_suffix(message)
        base_op = request.headers.get("x-vinci-operation-id", "").strip()
        mcp_op_id = f"{base_op}:{op_suffix}" if base_op else None

        durable_op = mcp_op_id or base_op or client_operation_id(request)

        def _rpc() -> dict[str, Any]:
            result = handle_rpc(eng, message, operation_id=durable_op)
            return result or {}

        # Bug fixed (first occurrence, 2026-12-23 code read, 0 reports, COREPRODUC-861): a tool ran
        # on the event loop, so the daemon answered nobody else until it ended (a frame, a render).
        return await run_in_threadpool(
            with_journal_ack,
            request,
            method="POST",
            path="/mcp",
            payload=ledger_payload,
            blob_keys=[],
            build_response=_rpc,
            operation_id=durable_op,
        )

    @app.get("/mcp")
    def mcp_info() -> dict[str, Any]:
        from vinci_mcp.server import TOOL_NAMES, tool_schemas

        return {"name": "vinci", "tools": list(TOOL_NAMES), "schemas": tool_schemas()}

    @app.get("/mcp/address")
    def mcp_address(request: Request) -> dict[str, str]:
        """Where the person's own agent connects, and its token ("" when it needs none)."""
        port = (request.scope.get("server") or ("", eng.config.daemon_port))[1]
        token = "" if FROM_PHONE in request.scope else agent_token()  # it works only here
        return {"url": f"http://127.0.0.1:{port}/mcp", "token": token}

    app.include_router(projects.router)  # Studio projects (COREPRODUC-702)
    app.include_router(phone_routes(door))

    if app_version := os.environ.get("VINCI_APP_VERSION"):  # the Mac or Windows app updates itself
        from vinci_daemon import updates

        bundle = os.environ.get("VINCI_APP_BUNDLE")
        newer = updates.Updates(
            app_version, Path(eng.config.home) / "updates", Path(bundle) if bundle else None
        )
        app.include_router(updates.routes(newer, lambda: _has_active_work(eng)))

    try:  # OLF movie engine (Studio Shows page); off when vinci-olf is not installed
        from vinci_daemon.olf_agents import router as olf_agents_router
        from vinci_daemon.olf_models import router as olf_models_router
        from vinci_daemon.olf_routes import router as olf_router
        from vinci_daemon.olf_team import recover as olf_recover
        from vinci_daemon.olf_view import router as olf_view_router
    except ImportError:
        logging.getLogger("vinci.olf").info("olf routes off: vinci_olf is not installed")
    else:
        app.state.olf_recover = olf_recover
        app.include_router(olf_router)
        app.include_router(olf_agents_router)
        app.include_router(olf_models_router)
        app.include_router(olf_view_router)
    return app


def main() -> None:
    from vinci_daemon.desktop_boot import configure_desktop
    from vinci_daemon.home_lock import acquire_home_daemon_lock, release_home_daemon_lock

    parser = argparse.ArgumentParser(prog="vinci-daemon")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("VINCI_DAEMON_PORT", DAEMON_PORT)),
        help="TCP port; 0 picks a free loopback port",
    )
    parser.add_argument(
        "--desktop",
        action="store_true",
        help="Desktop bundle mode: scoped CORS, healthz-only auth bypass",
    )
    parser.add_argument("--parent-pid", type=int, default=0, help="Exit when parent process dies")
    parser.add_argument("--launch-nonce", default="", help="Per-launch nonce echoed on /healthz")
    args = parser.parse_args()
    if args.desktop:
        if not os.environ.get("VINCI_BRIDGE_TOKEN", "").strip():
            raise SystemExit("desktop mode requires VINCI_BRIDGE_TOKEN")
        configure_desktop(args.launch_nonce, args.parent_pid)
        os.environ["VINCI_EMIT_READY"] = "1"
        os.environ["VINCI_READY_NONCE"] = args.launch_nonce
    home_path = Path(os.environ.get("VINCI_HOME", str(default_home()))).expanduser()
    acquire_home_daemon_lock(home_path)
    sock = PatientSocket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    bind_port = args.port if args.port != 0 else 0
    sock.bind((args.host, bind_port))
    port = int(sock.getsockname()[1])
    os.environ["VINCI_DAEMON_PORT"] = str(port)
    import uvicorn

    built: dict[str, FastAPI] = {}

    def factory() -> FastAPI:
        built["app"] = create_app()
        return built["app"]

    config = uvicorn.Config(
        factory,
        host=args.host,
        port=port,
        factory=True,
        log_level=os.environ.get("VINCI_LOG_LEVEL", "info"),
    )
    server = uvicorn.Server(config)
    idle_seconds = idle_seconds_from_env()
    if idle_seconds > 0:  # resident daemon (COREPRODUC-843): exit once idle and no job runs
        # Build the app now so the watch can read its engine (serve() skips a loaded config).
        config.load()
        app = built["app"]

        def on_idle() -> None:
            server.should_exit = True

        app.state.idle_exit.start(idle_seconds, on_idle, lambda: _has_active_work(app.state.engine))
    try:
        server.run(sockets=[sock])
    finally:
        release_home_daemon_lock()


if __name__ == "__main__":
    main()
