"""A paid job is not paid again when its answer or its result was lost (COREPRODUC-926).

A fake Wavespeed on this computer counts the submits. No network, no spend.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from vinci_core.cost import now_utc
from vinci_protocol.models import WorkflowSpec
from vinci_runtime import engine as runtime
from vinci_runtime.engine import Engine

ROUTE = "bytedance/seedream-v4.5"


class Killed(BaseException):
    """The process ends: nothing after this point runs."""


class Wavespeed:
    """The fake provider: ``jobs`` that it took, and how it answers."""

    def __init__(self) -> None:
        self.jobs: list[dict[str, Any]] = []
        self.answer = "ok"  # ok; lost (takes the job, no answer); deaf (takes nothing); a status
        self.status = "completed"
        self.outputs = [f"data:text/plain;base64,{'QUJD'}"]
        self.listed = True
        self.reads = 0

    @property
    def submits(self) -> int:
        return sum(1 for job in self.jobs if job["ours"])

    def take(self, model: str = ROUTE, ours: bool = True, minutes: float = 0) -> dict[str, Any]:
        at = (datetime.now(UTC) + timedelta(minutes=minutes)).isoformat().replace("+00:00", "Z")
        job = {"id": f"job-{len(self.jobs)}", "model": model, "created_at": at, "ours": ours}
        self.jobs.append(job)
        return job


@pytest.fixture
def wavespeed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Wavespeed]:
    fake = Wavespeed()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_: Any) -> None:
            pass

        def reply(self, data: Any, code: int = 200) -> None:
            body = json.dumps({"code": code, "data": data}).encode()
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self) -> None:  # noqa: N802
            asked = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/api/v3/predictions":
                fake.reads += 1
                if not fake.listed:
                    return self.reply({}, 503)
                rows = [
                    {"id": job["id"], "model": job["model"]}
                    for job in fake.jobs
                    if asked["start_time"] <= job["created_at"] <= asked["end_time"]
                ]
                return self.reply({"items": rows, "has_more": False})
            if fake.answer in ("ok", "lost"):
                job = fake.take(self.path.removeprefix("/api/v3/"))
            if fake.answer == "ok":
                return self.reply({"id": job["id"]})
            if fake.answer in ("lost", "deaf"):
                return self.connection.close()  # the connection breaks: no answer
            return self.reply({}, int(fake.answer))

        def do_GET(self) -> None:  # noqa: N802
            if self.path.endswith("/result"):
                found = self.path.split("/")[-2] in [job["id"] for job in fake.jobs]
                done = fake.outputs if fake.status == "completed" else []
                row = {"status": fake.status, "outputs": done, "error": "no luck"}
                return self.reply(row if found else {}, 200 if found else 404)
            self.reply({}, 410 if self.path == "/gone" else 200)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("WAVESPEED_API_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("WAVESPEED_API_KEY", "test-key")
    monkeypatch.setenv("VINCI_ALLOW_LIVE_SPEND", "1")
    monkeypatch.setenv("VINCI_LIVE_MODELS", "0")
    monkeypatch.setattr(runtime, "LOST_PAUSE", 0.0)
    yield fake
    server.shutdown()


@pytest.fixture
def engine(tmp_path: Path, wavespeed: Wavespeed) -> Engine:
    made = Engine(home=tmp_path / "home")
    made.init_home(demo=False)
    return made


def draw(engine: Engine, prompt: str = "a lamp") -> dict[str, Any]:
    """One picture, as the Studio asks for it."""
    model = next(m.id for m in engine.catalog().models if m.id.startswith("wavespeed:seedream"))
    node = {"id": "a", "type": "generate", "capability": "t2i", "model_id": model}
    spec = {"id": "t", "version": "1", "nodes": [node | {"params": {"prompt": prompt}}]}
    return engine.start_run(None, {}, workflow=WorkflowSpec.model_validate(spec))


def restarted(engine: Engine) -> Engine:
    """Vinci starts again on the same home, as the daemon does."""
    again = Engine(home=engine.config.home)
    again.recover_interrupted_jobs()
    return again


def spent(engine: Engine) -> int:
    """How many receipts have a cost."""
    jobs = engine.store.list_jobs()
    return sum(1 for job in jobs if job.receipt and job.receipt.computed_cost)


def test_a_lost_answer_finds_its_job(engine: Engine, wavespeed: Wavespeed) -> None:
    """The connection breaks after the provider took the job: the run goes on with that job."""
    wavespeed.take(minutes=-30)  # an old job, and one of another model: not ours
    wavespeed.take("google/nano-banana-pro/edit")
    before = wavespeed.submits
    wavespeed.answer = "lost"
    assert draw(engine)["state"] == "completed"
    assert wavespeed.submits == before + 1 and spent(engine) == 1


def test_a_lost_answer_with_no_job_says_that_nothing_is_paid(
    engine: Engine, wavespeed: Wavespeed
) -> None:
    wavespeed.answer = "deaf"
    with pytest.raises(RuntimeError, match="it has no job for this request"):
        draw(engine)
    wavespeed.answer = "ok"
    assert draw(engine)["state"] == "completed" and wavespeed.submits == 1


@pytest.mark.parametrize("why", ["two jobs fit", "no list", "HTTP 502"])
def test_a_lost_answer_that_nobody_can_check_warns(
    engine: Engine, wavespeed: Wavespeed, why: str
) -> None:
    wavespeed.answer = "502" if why == "HTTP 502" else "lost"
    wavespeed.listed = why == "two jobs fit"
    if wavespeed.listed:
        wavespeed.take(ours=False)
    with pytest.raises(RuntimeError, match="can still have started this job and charge"):
        draw(engine)
    if wavespeed.listed:
        return
    # The next try cannot look either: it sends nothing. With the list back, it finds the job.
    with pytest.raises(OSError):
        draw(engine)
    taken, wavespeed.listed, wavespeed.answer = wavespeed.submits, True, "ok"
    assert draw(engine)["state"] == "completed" and wavespeed.submits == 1
    assert taken == (0 if why == "HTTP 502" else 1)


@pytest.mark.parametrize("moment", ["submit", "wait"])
def test_a_restart_does_not_pay_again(
    engine: Engine, wavespeed: Wavespeed, monkeypatch: pytest.MonkeyPatch, moment: str
) -> None:
    """Vinci is killed before the job ID is saved (submit), or during the render (wait)."""
    provider = engine.providers["wavespeed"]
    real = provider.submit

    def killed(*args: Any) -> Any:
        if moment == "submit":
            real(*args)
        raise Killed

    with monkeypatch.context() as crash:
        if moment == "submit":
            crash.setattr(provider, "submit", killed)
        else:
            crash.setattr(engine, "_wait_status", killed)
        with pytest.raises(Killed):
            draw(engine)
    again = restarted(engine)
    (lost,) = again.store.list_runs()
    assert lost["state"] == "failed" and "can still charge" in lost["error"]
    assert draw(again)["state"] == "completed"
    assert wavespeed.submits == 1 and spent(again) == 1
    assert {job.state.value for job in again.store.list_jobs()} == {"failed", "completed"}
    draw(again, "a door")  # another request is a job of its own
    assert wavespeed.submits == 2


@pytest.mark.parametrize("end", ["failed", "gone", "old"])
def test_a_job_that_cannot_finish_is_made_again(
    engine: Engine, wavespeed: Wavespeed, monkeypatch: pytest.MonkeyPatch, end: str
) -> None:
    with monkeypatch.context() as crash:
        crash.setattr(engine, "_wait_status", lambda *_: (_ for _ in ()).throw(TimeoutError("slow")))
        with pytest.raises(TimeoutError):
            draw(engine)
    (job,) = engine.store.list_jobs()
    if end == "failed":
        wavespeed.status = "failed"
    elif end == "gone":
        wavespeed.jobs[0]["id"] = "other"
    else:
        wavespeed.status = "processing"
        job.timings.created_at = now_utc() - timedelta(days=2)
        engine.store.put_job(job)
    monkeypatch.setattr(engine, "_wait_status", lambda *_: (_ for _ in ()).throw(TimeoutError("slow")))
    with pytest.raises(TimeoutError):
        draw(engine)
    assert wavespeed.submits == 2


def test_a_refused_or_a_failed_job_is_not_looked_for(engine: Engine, wavespeed: Wavespeed) -> None:
    wavespeed.answer = "400"
    with pytest.raises(OSError):
        draw(engine)
    wavespeed.answer, wavespeed.status = "ok", "failed"
    with pytest.raises(RuntimeError, match="no luck"):
        draw(engine)
    wavespeed.status = "completed"
    assert draw(engine)["state"] == "completed"
    assert wavespeed.submits == 2 and wavespeed.reads == 0


def test_two_tries_that_share_a_job_have_one_cost(
    engine: Engine, wavespeed: Wavespeed, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same request a second time while the first still renders: one job, one receipt."""
    waits, go, real = threading.Event(), threading.Event(), engine._wait_status

    def slow(*args: Any) -> Any:
        waits.set()
        assert go.wait(20)
        return real(*args)

    monkeypatch.setattr(engine, "_wait_status", slow)
    first = threading.Thread(target=draw, args=(engine,))
    first.start()
    assert waits.wait(20)
    monkeypatch.setattr(engine, "_wait_status", real)
    assert draw(engine)["state"] == "completed"
    go.set()
    first.join(20)
    assert [run["state"] for run in engine.store.list_runs()] == ["completed"] * 2
    assert wavespeed.submits == 1 and spent(engine) == 1


def test_a_result_that_is_gone_does_not_block_the_request(
    engine: Engine, wavespeed: Wavespeed, monkeypatch: pytest.MonkeyPatch
) -> None:
    good, base = wavespeed.outputs, engine.providers["wavespeed"]._base()  # type: ignore[attr-defined]
    wavespeed.outputs = [f"{base}/gone"]
    with pytest.raises(OSError):
        draw(engine)
    wavespeed.outputs = good
    assert draw(engine)["state"] == "completed" and wavespeed.submits == 2


def test_a_job_found_by_its_time_is_not_a_cached_answer(
    engine: Engine, wavespeed: Wavespeed
) -> None:
    """Another program made it: the person can ask again and gets a picture of their own."""
    wavespeed.answer = "deaf"
    wavespeed.take(ours=False)
    draw(engine)
    wavespeed.answer = "ok"
    draw(engine)
    assert wavespeed.submits == 1


def test_a_journal_keeps_its_own_rules(
    engine: Engine, wavespeed: Wavespeed, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(engine, "_require_journal_writer_live", lambda: None)
    engine._journal = object()  # type: ignore[attr-defined]
    wavespeed.answer = "lost"
    with pytest.raises(ConnectionError):
        draw(engine)
    assert wavespeed.reads == 0 and engine.store.list_jobs() == []
