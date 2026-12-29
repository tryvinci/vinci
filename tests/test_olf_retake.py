"""A new take that an agent proposes in a review thread, and that the director confirms
(vinci.olf_retake, POST /olf/retake, vinci_olf.retake): COREPRODUC-910."""

from __future__ import annotations

import json
import re
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import vinci_olf.render as olf_render
from fastapi.testclient import TestClient
from vinci_daemon import olf_agents
from vinci_daemon.app import create_app
from vinci_olf import load, stale
from vinci_olf.edit import set_select, set_take
from vinci_provider_sdk.mock import MockProvider
from vinci_runtime.engine import Engine

from test_olf_agents import Show, note, prompts, show, wait  # noqa: F401
from test_olf_grade_proposal import cut, proposals
from test_olf_threads import SHOT, Call, call, client, director, listed, path  # noqa: F401

KF1, V1, V2, V3, V4 = (f"{SHOT}/{name}" for name in ("kf1", "v1", "v2", "v3", "v4"))
TURN = "Mira turns to the window, the key in her hand."
WAS = "Mira looks up from the key toward the door."


@pytest.fixture
def film(client: TestClient, path: str) -> str:  # noqa: F811
    """The show with an approved video (v2) of the chosen keyframe, in the cut of e02."""
    set_take(load(path), KF1, status="approved")
    set_select(load(path), SHOT, keyframe="kf1")
    body = {"path": path, "shot": SHOT, "kind": "video"}
    assert client.post("/olf/render", json=body).json()["takes"] == [V2]
    set_take(load(path), V2, status="approved")
    cut(path, {"take": KF1, "out": 1}, {"take": V2, "in": 0.5, "out": 1.5, "grade": {"warmth": 5}})
    return path


@pytest.fixture
def ask(client: TestClient, call: Call, film: str) -> Callable[..., dict[str, Any]]:  # noqa: F811
    """The agent proposes a take in a new thread (or ``thread``): the tool's answer."""

    def run(changes: Any = None, **more: Any) -> dict[str, Any]:
        thread = more.pop("thread", "") or director(client, film, text="She must turn")["thread"]
        fields = {"take": V2, "changes": changes or {"description": TURN}, "text": "She turns."}
        return call("retake", **fields | {"propose": True, "thread": thread} | more)

    return run


def confirm(client: TestClient, path: str, made: dict[str, Any], **more: Any) -> Any:  # noqa: F811
    """The director's request: the answer's JSON, or the refusal as ``(status, reason)``."""
    body = {"path": path, "thread": made["thread"], "message": made["id"]} | more
    answer = client.post("/olf/retake", json=body)
    return answer.json() if answer.status_code == 200 else (answer.status_code, answer.json())


def files(path: str) -> dict[str, bytes]:  # noqa: F811
    """Every file of the show but its threads, by its place."""
    root = Path(path)
    every = {str(f.relative_to(root)): f for f in root.rglob("*") if f.is_file()}
    return {name: f.read_bytes() for name, f in every.items() if not name.startswith("threads/")}


def runs(client: TestClient) -> int:  # noqa: F811
    return len(client.app.state.engine.store.list_runs())  # type: ignore[attr-defined]


def priced(monkeypatch: pytest.MonkeyPatch, total: float, unpriced: tuple[str, ...] = ()) -> None:
    """Each plan costs ``total`` from now on. The fake provider still makes it for nothing."""
    real = getattr(olf_render.plan_render, "real", olf_render.plan_render)

    def plan(*args: Any, **kwargs: Any) -> Any:
        result, job = real(*args, **kwargs)
        return result | {"total": total, "unpriced": list(unpriced)}, job

    plan.real = real  # type: ignore[attr-defined]
    monkeypatch.setattr(olf_render, "plan_render", plan)


def test_look_shows_the_directions_and_writes_nothing(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
) -> None:
    was, before = files(film), runs(client)
    seen = call("retake", take=V2, time=1)
    assert (seen["episode"], seen["clip"], seen["shot"], seen["kind"]) == ("e02", 1, SHOT, "video")
    assert seen["starts_from"] == "kf1"
    now = {key: row["now"] for key, row in seen["directions"].items()}
    assert now["description"] == WAS and now["framing"] == "close_up" and now["ease"] is None
    assert now["characters"] == ["char/mira"] and now["props"] == ["prop/brass-key"]
    assert "push_in" in seen["directions"]["move"]["one_of"]
    assert "50mm" in seen["directions"]["lens"]["one_of"]
    assert "prop/bell" in seen["directions"]["props"]["one_of"]
    assert now["duration"] == 4 and now["dialogue"][0]["line"] == "You kept the key?"
    assert seen["fixed"] == {"trim": {"in": "0.5s", "out": "1.5s"}} and "price" not in seen
    assert seen["directions"]["render"]["now"] == "model"
    assert not {"canvas", "template"} & set(seen["directions"])
    # Changes without propose: what they are in the file, and the price.
    tried = call("retake", take=V2, changes={"description": TURN, "move": "push_in"})
    assert tried["changes"] == {"description": TURN} and tried["before"] == {"description": WAS}
    assert tried["new_keyframe"] is False and tried["price"]["total"] == 0
    assert [row["node"] for row in tried["price"]["plan"]] == ["video"]
    assert files(film) == was and runs(client) == before and listed(client, film) == []


def test_propose_confirm_use_in_film_and_undo(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    root = Path(film)
    was, before = files(film), runs(client)
    made = ask({"description": TURN, "amount": 0.2, "ease": "in"}, agent="Claude")
    (row,) = listed(client, film)
    message = row["messages"][1]
    assert message["id"] == made["id"] and message["text"] == "She turns."
    assert message["by"] == {"role": "agent", "name": "Claude"} and row["waiting"] is False
    shown = message["proposal"]
    clip = {"index": 1, "take": V2, "output": load(film).docs[V2].data["output"], "nth": 1, "of": 1}
    stored = {"episode": "e02", "clip": clip | {"in": 0.5, "out": 1.5}, "kind": "take"}
    stored |= {"revision": shown["at"]["revision"]}
    stored |= {"changes": {"description": TURN, "amount": 0.2, "ease": "in"}}
    stored |= {"before": {"description": WAS, "amount": None, "ease": None}}
    assert made["proposal"] == stored
    state = {"state": "open", "current": True, "new_take": None, "why": "", "at": shown["at"]}
    assert shown == stored | state and shown["at"]["clip"] == 1
    kept = (root / "threads" / f"{row['id']}.yaml").read_text()
    assert "kind: take" in kept and "state:" not in kept and "new_take" not in kept
    assert files(film) == was and runs(client) == before  # the agent wrote only its message

    plan = confirm(client, film, made, dry_run=True)
    assert plan["proposal"] == shown and plan["total"] == 0 and plan["unpriced"] == []
    assert [(r["node"], r["model"]) for r in plan["plan"]] == [("video", "mock:mp4:v1")]
    # The director hears first which takes get stale: the ones of this shot that are fresh now.
    assert plan["stale"] == [f"{SHOT}/{name}" for name in ("kf1", "kf2", "v1", "v2")]
    assert files(film) == was and runs(client) == before

    done = confirm(client, film, made, max_total=plan["total"])["proposal"]
    assert (done["state"], done["new_take"], done["why"]) == ("ready", V3, "")
    assert runs(client) == before + 1
    now = files(film)
    scene = "episodes/e02/scenes/s03.yaml"
    new = {f"takes/{SHOT}/v3{end}" for end in (".yaml", ".mp4")} | {f"takes/{SHOT}/v3.inputs.json"}
    assert {name for name in now if now[name] != was.get(name)} <= new | {scene, "assets/lock.yaml"}
    lines = zip(was[scene].splitlines(), now[scene].splitlines(), strict=True)
    changed = [b.decode().strip() for a, b in lines if a != b]
    assert changed == [
        f'description: "{TURN}"',
        "camera: { framing: close_up, angle: eye_level, lens: 50mm, move: push_in, "
        "amount: 0.2, ease: in }",
    ]
    p = load(film)
    assert p.docs[V3].data["status"] == "draft" and p.docs[V2].data["status"] == "approved"
    assert p.docs[V3].data["extensions"]["x-vinci"]["proposal"] == made["id"]
    assert stale(p, V3) is False and stale(p, V2) is True
    assert p.docs["e02"].data["cut"][1]["take"] == V2  # the film plays the old take

    # A second press, and a new price, only say how it stands.
    for again in ({"max_total": 0}, {"dry_run": True}):
        assert confirm(client, film, made, **again) == {"proposal": done}
    assert runs(client) == before + 1 and files(film) == now

    def play(take: str) -> dict[str, Any]:
        at = proposals(client, film)[0]["at"]
        body = {"path": film, "episode": "e02", "fields": {"take": take}} | at
        answer = client.patch("/olf/cut", json=body)
        assert answer.status_code == 200, answer.text
        return answer.json()  # type: ignore[no-any-return]

    clips = play(V3)["clips"]
    assert [c["take"] for c in clips] == [KF1, V3]
    assert (clips[1]["in"], clips[1]["out"], clips[1]["grade"]) == (0.5, 1.5, {"warmth": 5})
    assert proposals(client, film)[0]["state"] == "in_film"
    play(V2)
    assert files(film) == now and proposals(client, film)[0] == done


def test_a_higher_price_needs_a_new_confirm(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, was, before = ask(), files(film), runs(client)
    priced(monkeypatch, 0.5)
    seen = confirm(client, film, made, dry_run=True)["total"]
    priced(monkeypatch, 0.75)
    status, why = confirm(client, film, made, max_total=seen)
    assert status == 400 and "the price changed: this render costs $0.75" in why["detail"]
    status, why = confirm(client, film, made)
    assert status == 400 and "send max_total" in why["detail"]
    assert client.post("/olf/retake", content="{}").status_code == 422
    for wrong in (-1, "NaN"):
        body = {"path": film, "thread": made["thread"], "message": made["id"], "max_total": wrong}
        assert client.post("/olf/retake", json=body).status_code == 422
    priced(monkeypatch, 0, ("some/model",))  # per token: there is no price to confirm
    status, why = confirm(client, film, made, max_total=9)
    assert status == 400 and "no flat price" in why["detail"]
    assert files(film) == was and runs(client) == before
    assert proposals(client, film)[0]["state"] == "open"
    priced(monkeypatch, 0.75)
    assert confirm(client, film, made, max_total=0.75)["proposal"]["state"] == "ready"


def test_two_presses_start_one_render(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, before = ask(), runs(client)
    started, go, submits = threading.Event(), threading.Event(), []
    real = MockProvider.submit

    def slow(self: Any, req: Any) -> Any:
        submits.append(req)
        started.set()
        assert go.wait(20)
        return real(self, req)

    monkeypatch.setattr(MockProvider, "submit", slow)
    answers: list[Any] = []
    first = threading.Thread(
        target=lambda: answers.append(confirm(client, film, made, max_total=0))
    )
    first.start()
    assert started.wait(20)
    second = confirm(client, film, made, max_total=0)["proposal"]  # at once: it does not wait
    assert second["state"] == "rendering" == proposals(client, film)[0]["state"]
    # The show names it, so its page does not offer the same render, also with the thread settled.
    done = client.patch(
        "/olf/threads", json={"path": film, "thread": made["thread"], "settled": True}
    )
    now = client.get("/olf/project", params={"path": film}).json()
    assert done.is_success and now["renders"] == [{"shot": SHOT, "kind": "video"}]
    go.set()
    first.join(20)
    assert answers[0]["proposal"]["state"] == "ready"
    assert len(submits) == 1 and runs(client) == before + 1


def test_a_failed_render_leaves_the_show_as_it_was(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, was = ask(), files(film)

    def fail(*args: Any) -> Any:
        raise RuntimeError("the model is busy")

    with monkeypatch.context() as broken:
        broken.setattr(MockProvider, "submit", fail)
        done = confirm(client, film, made, max_total=0)["proposal"]
        assert done["state"] == "failed" and done["why"] and done["new_take"] is None
    assert files(film) == was and proposals(client, film)[0] == done
    assert confirm(client, film, made, dry_run=True)["total"] == 0  # and again, with a new price
    assert confirm(client, film, made, max_total=0)["proposal"]["state"] == "ready"


def test_an_error_before_the_render_does_not_leave_it_rendering(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """COREPRODUC-911: the run store failed after the "rendering" mark, which then stayed."""
    made, was = ask(), files(film)

    def locked(*_: Any) -> Any:
        raise RuntimeError("database is locked")

    with monkeypatch.context() as patch:
        patch.setattr("vinci_olf.retake.attempts", locked)
        with pytest.raises(RuntimeError, match="locked"):
            confirm(client, film, made, max_total=0)
    assert proposals(client, film)[0]["state"] == "open" and files(film) == was
    assert confirm(client, film, made, max_total=0)["proposal"]["state"] == "ready"


def test_a_restart_during_the_render_and_before_the_record(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, was = ask(), files(film)
    engine = client.app.state.engine  # type: ignore[attr-defined]

    class Killed(BaseException):
        """The process ends: nothing after this point runs."""

    def killed(*args: Any, **kwargs: Any) -> Any:
        raise Killed

    def restarted() -> TestClient:
        return TestClient(create_app(Engine(tmp_path / "home")))

    p = load(film)
    from vinci_olf.retake import confirm as engine_confirm

    with monkeypatch.context() as crash:
        crash.setattr(engine, "_run_generate", killed)
        with pytest.raises(Killed):
            engine_confirm(p, made["thread"], made["id"], engine=engine, max_total=0)
    again = restarted()
    lost = proposals(again, film)[0]
    assert lost["state"] == "failed" and "Vinci stopped" in lost["why"]
    assert files(film) == was

    # The next one ends, and Vinci stops before it writes the take.
    with monkeypatch.context() as crash:
        crash.setattr(olf_render, "record_parked", killed)
        with pytest.raises(Killed):
            engine_confirm(p, made["thread"], made["id"], engine=engine, max_total=0)
    assert files(film) == was
    again = restarted()
    waits = proposals(again, film)[0]
    assert waits["state"] == "rendering" and "when the show loads" in waits["why"]
    before = runs(again)
    assert confirm(again, film, made, max_total=0)["proposal"]["state"] == "rendering"
    assert runs(again) == before  # it is paid: no second one
    again.get("/olf/project", params={"path": film})
    done = proposals(again, film)[0]
    assert (done["state"], done["new_take"]) == ("ready", V3) and stale(load(film), V3) is False
    now = files(film)
    again.get("/olf/project", params={"path": film})
    assert files(film) == now


def test_a_render_over_a_spend_limit_waits_for_the_cost_page(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    made, was = ask(), files(film)
    engine = client.app.state.engine  # type: ignore[attr-defined]
    engine.update_settings(require_approval_over=-1)

    def parked() -> str:
        waits = confirm(client, film, made, max_total=0)["proposal"]
        assert waits["state"] == "rendering" and "Cost page" in waits["why"]
        rows = [r for r in engine.store.list_runs() if r["state"] == "awaiting_approval"]
        assert len(rows) == 1 and files(film) == was
        assert waits["run"] == rows[0]["id"]  # for the card's link to the Cost page
        return str(rows[0]["id"])

    client.post(f"/runs/{parked()}/cancel")
    failed = proposals(client, film)[0]
    assert (failed["state"], failed["why"]) == ("failed", "You cancelled the render.")
    client.post(f"/runs/{parked()}/approve")
    done = proposals(client, film)[0]
    assert (done["state"], done["new_take"]) == ("ready", V3) and stale(load(film), V3) is False


def test_a_change_of_the_director_wins(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The shot changed: before the confirm the proposal is stale, during the render the shot keeps
    the director's words."""

    def edit(**fields: Any) -> None:
        body = {"path": film, "shot": SHOT, "fields": fields}
        assert client.patch("/olf/shot", json=body).status_code == 200

    made = ask()
    edit(move="static")  # another direction: this proposal does not touch it
    assert proposals(client, film)[0]["state"] == "open"
    edit(description="My words")
    gone = proposals(client, film)[0]
    assert gone["state"] == "stale" and gone["at"] is None
    for how in ({"dry_run": True}, {"max_total": 0}):
        status, why = confirm(client, film, made, **how)
        assert status == 409 and "changed after this proposal" in why["detail"]
    edit(description=WAS)
    assert proposals(client, film)[0]["state"] == "open"
    cut(film, {"take": KF1})
    assert proposals(client, film)[0]["state"] == "stale"
    cut(film, {"take": V2})
    real = MockProvider.submit

    def meanwhile(self: Any, req: Any) -> Any:
        edit(description="My words")
        return real(self, req)

    monkeypatch.setattr(MockProvider, "submit", meanwhile)
    done = confirm(client, film, made, max_total=0)["proposal"]
    p = load(film)
    assert done["state"] == "ready" and p.docs[SHOT].data["description"] == "My words"
    assert stale(p, V3) is True


def test_the_newest_proposal_of_a_shot_is_the_current_one(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    first = ask()
    thread = first["thread"]
    warm = {"take": V2, "grade": {"warmth": 40}, "propose": True, "text": "Warmer"}
    call("grade", thread=thread, **warm)
    second = ask({"move": "static"}, thread=thread)
    assert [m["current"] for m in proposals(client, film)] == [False, True, True]
    status, why = confirm(client, film, first, max_total=0)
    assert status == 409 and "newer take" in why["detail"]
    assert confirm(client, film, second, max_total=0)["proposal"]["state"] == "ready"
    read = call("threads", thread=thread)["threads"][0]["messages"]
    assert read[3]["proposal"]["new_take"] == V3 and read[2]["proposal"]["state"] == "open"
    for other in ({"message": "m-000000000000"}, {"thread": "th-000000000000"}):
        status, why = confirm(client, film, second, **other)
        assert status == 400 and "no proposed take" in why["detail"]


def test_one_play_of_a_take_that_plays_twice(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    episode = cut(film, {"take": V2, "out": 1}, {"take": KF1}, {"take": V2, "in": 1, "out": 2})
    was = episode.read_bytes()
    assert "more than once" in ask()["error"]
    made = ask(take="", episode="e02", clip=2)
    done = confirm(client, film, made, max_total=0)["proposal"]
    assert done["at"]["clip"] == 2

    def play(take: str) -> list[str]:
        at = offers()[-1]["at"]
        body = {"path": film, "episode": "e02", "fields": {"take": take}} | at
        return [c["take"] for c in client.patch("/olf/cut", json=body).json()["clips"]]

    def offers() -> list[dict[str, Any]]:
        rows = [m for t in listed(client, film) for m in t["messages"]]
        return [m["proposal"] for m in rows if "proposal" in m]

    assert play(V3) == [V2, KF1, V3]
    assert offers()[0]["state"] == "in_film"
    assert play(V2) == [V2, KF1, V2] and episode.read_bytes() == was
    assert offers()[0]["state"] == "ready"
    cut(film, {"take": V3}, {"take": V2, "out": 1}, {"take": V2, "in": 1, "out": 2})
    assert offers()[0]["state"] == "stale"  # a third play: which one is not sure


HAND = """
cut:   # my edit
  # take: {v2} is the good one
  - {{ take: {kf1}, out: 1.0s }}
  - {{ take: {v2}, in: 0+12, out: 2.0s, transition: fade, audio: separate }}   # she looks up
  - {{ out: "1.50s", take: {v2} }}
"""


def test_undo_gives_the_same_file_also_when_it_is_written_by_hand(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    made = ask()
    assert confirm(client, film, made, max_total=0)["proposal"]["state"] == "ready"
    episode = cut(film)
    text = episode.read_text() + HAND.format(kf1=KF1, v2=V2)
    episode.write_text(text)
    for clip in (1, 2):
        seen = client.get("/olf/cut", params={"path": film, "episode": "e02"}).json()["revision"]
        body = {"path": film, "episode": "e02", "clip": clip, "revision": seen}
        new = client.patch("/olf/cut", json=body | {"fields": {"take": V3}}).json()
        assert new["clips"][clip]["take"] == V3 and new["revision"] != seen
        old, now = text.splitlines(), episode.read_text().splitlines()
        assert [n for n, (a, b) in enumerate(zip(old, now, strict=True)) if a != b] == [
            len(old) - 3 + clip
        ]
        body |= {"revision": new["revision"], "fields": {"take": V2}}
        assert client.patch("/olf/cut", json=body).json()["revision"] == seen
        assert episode.read_text() == text


def test_a_take_that_is_too_short_does_not_change_the_film(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    made = ask()
    assert confirm(client, film, made, max_total=0)["proposal"]["new_take"] == V3
    for take, length in ((V2, "4.0s"), (V3, "3.0s")):
        file = Path(film) / "takes" / f"{take}.yaml"
        lines = file.read_text().splitlines(keepends=True)
        kept = [line for line in lines if not line.startswith("duration:")]
        file.write_text("".join(kept) + f"duration: {length}\n")

    def use(row: dict[str, Any], **fields: Any) -> str:
        episode = cut(film, row)
        was = episode.read_bytes()
        body = {"path": film, "episode": "e02", "clip": 0, "fields": fields}
        answer = client.patch("/olf/cut", json=body)
        if answer.status_code == 200:
            return "ok"
        assert answer.status_code == 400 and episode.read_bytes() == was
        return str(answer.json()["detail"])

    assert "its trim (1 s to 3.5 s) does not fit v3 (3 s long)" in use(
        {"take": V2, "in": 1, "out": 3.5}, take=V3
    )
    assert "it plays 4 s, and v3 would play 3 s" in use({"take": V2}, take=V3)
    assert "it plays 3 s, and v2 would play 4 s" in use({"take": V3}, take=V2)
    assert use({"take": V2}, take=V3, out=3) == "ok"  # the director said what it plays
    assert use({"take": V2, "out": 3}, take=V3) == "ok"
    # Separate dialogue that fits the old take and not the new one.
    body = {"path": film, "shot": SHOT, "kind": "audio"}
    (speech,) = client.post("/olf/render", json=body).json()["takes"]
    file = Path(film) / "takes" / f"{speech}.yaml"
    lines = file.read_text().splitlines(keepends=True)
    kept = [line for line in lines if not line.startswith("duration:")]
    file.write_text("".join(kept) + "duration: 3.6s\n")
    set_select(load(film), SHOT, audio=speech.rsplit("/", 1)[1])
    why = use({"take": V2, "audio": "separate"}, take=V3)
    assert "would play 3 s, less than its dialogue (3.6 s)" in why


def test_a_new_composition_draws_a_new_keyframe(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    """A video cannot change the picture that it starts from, so the price has both steps."""
    made = ask({"framing": "wide", "props": []})
    assert made["new_keyframe"] is True and made["proposal"]["new_keyframe"] is True
    assert made["proposal"]["before"] == {"framing": "close_up", "props": ["prop/brass-key"]}
    plan = confirm(client, film, made, dry_run=True)
    assert [row["node"] for row in plan["plan"]] == ["keyframe", "video"]
    done = confirm(client, film, made, max_total=0)["proposal"]
    p = load(film)
    assert done["new_take"] == V3 and p.docs[V3].data["inputs"]["first_frame"] == f"{SHOT}/kf3"
    assert p.docs[f"{SHOT}/kf3"].data["status"] == "draft"
    assert p.docs[SHOT].data["select"] == {"keyframe": "kf1"}  # the choice stays the director's
    assert stale(p, V3) is False and stale(p, f"{SHOT}/kf3") is False
    # The agent can ask for one when only the words change.
    seen = call("retake", take=V2, changes={"description": "She stands"}, new_keyframe=True)
    assert [row["node"] for row in seen["price"]["plan"]] == ["keyframe", "video"]


def test_the_next_take_starts_from_the_picture_of_the_take_in_the_film(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    """Not from the keyframe that was chosen before that take, which has the old picture."""
    assert (
        confirm(client, film, ask({"framing": "wide"}), max_total=0)["proposal"]["new_take"] == V3
    )
    cut(film, {"take": V3})
    assert call("retake", take=V3)["starts_from"] == "kf3"
    done = confirm(client, film, ask({"description": TURN}, take=V3), max_total=0)["proposal"]
    p = load(film)
    assert done["new_take"] == V4 and p.docs[V4].data["inputs"]["first_frame"] == f"{SHOT}/kf3"
    assert p.docs[SHOT].data["select"] == {"keyframe": "kf1"} and stale(p, V4) is False


def test_a_newer_choice_of_the_director_wins_and_a_rejected_picture_never_comes_back(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    """Withdraw and Reject leave ``select.keyframe`` as it is, so its status and its times say it."""

    def later(kf: str, field: str) -> None:  # this time of a keyframe is after the take
        file = Path(film) / "takes" / f"{SHOT}/{kf}.yaml"
        text, found = re.subn(
            rf"(?m)^( *{field}:).*$", r'\1 "2099-01-01T00:00:00Z"', file.read_text()
        )
        assert found == 1
        file.write_text(text)

    def starts(**status: str) -> str | None:
        for kf, now in status.items():
            set_take(load(film), f"{SHOT}/{kf}", status=now)
        found: str | None = call("retake", take=V3)["starts_from"]
        return found

    assert (
        confirm(client, film, ask({"framing": "wide"}), max_total=0)["proposal"]["new_take"] == V3
    )
    cut(film, {"take": V3})
    assert starts() == "kf3"  # kf1 is the chosen one, approved before v3
    later("kf1", "approved_at")
    assert starts() == "kf1"  # approved after v3
    assert starts(kf1="draft") == "kf3"  # Withdraw approval is not a newer choice
    assert starts(kf1="rejected") == "kf3"
    assert starts(kf3="rejected") is None  # both are out: the price has a new keyframe
    seen = call("retake", take=V3, changes={"description": TURN})
    assert [row["node"] for row in seen["price"]["plan"]] == ["keyframe", "video"]
    assert starts(kf1="draft") == "kf1"  # the chosen one is the only one left
    # The same for a keyframe that was drawn after v3: approved, then withdrawn.
    set_select(load(film), SHOT, keyframe="kf2")
    later("kf2", "created")
    assert starts(kf3="draft") == "kf3"  # a pick with no approval (``vinci olf select``)
    starts(kf2="approved")
    later("kf2", "approved_at")  # not the clock: v3 can be from the same second
    assert starts() == "kf2"
    assert starts(kf2="draft") == "kf3"


def test_a_still_gets_a_new_still(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    seen = call("retake", take=KF1)
    assert seen["kind"] == "keyframe" and seen["starts_from"] is None
    assert "framing" in seen["directions"] and "move" not in seen["directions"]
    assert "move cannot change for a new keyframe" in ask({"move": "pan"}, take=KF1)["error"]
    done = confirm(client, film, ask({"angle": "low"}, take=KF1), max_total=0)["proposal"]
    assert (done["state"], done["new_take"]) == ("ready", f"{SHOT}/kf3")


def test_the_model_of_the_take_in_the_film_makes_the_new_one(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, asked, real = ask({"angle": "low"}), [], olf_render.plan_render

    def plan(*args: Any, **kwargs: Any) -> Any:
        asked.append((kwargs["model"], kwargs["keyframe_model"]))
        return real(*args, **kwargs)

    monkeypatch.setattr(olf_render, "plan_render", plan)
    confirm(client, film, made, dry_run=True)
    assert asked.pop() == ("mock:mp4:v1", "mock:png:v1")
    file = Path(film) / "takes" / f"{V2}.yaml"
    file.write_text(file.read_text().replace("mock:mp4:v1", "gone:model"))
    confirm(client, film, made, dry_run=True)
    assert asked.pop() == (None, "mock:png:v1")  # routing picks: that model is not connected
    confirm(client, film, made, dry_run=True, model="mock:mp4:v1")
    assert asked.pop() == ("mock:mp4:v1", "mock:png:v1")
    status, why = confirm(client, film, made, dry_run=True, model="no:model")
    assert status == 400 and "no connected model" in why["detail"]


@pytest.mark.parametrize(
    ("arguments", "reason"),
    [
        ({"changes": None}, "needs changes"),
        ({"changes": {}}, "at least one direction"),
        ({"changes": "wide"}, "at least one direction"),
        ({"changes": {"model": "best"}}, "model cannot change"),
        ({"changes": {"duration": "soon"}}, "duration must be seconds"),
        ({"changes": {"dialogue": "Hello"}}, "dialogue must be a list"),
        ({"changes": {"dialogue": [{"speaker": "char/none", "line": "Hi"}]}}, "no such character"),
        ({"take": KF1, "changes": {"duration": "9s"}}, "duration cannot change"),
        ({"shot": SHOT, "kind": "video"}, "not both"),
        ({"take": "", "shot": SHOT}, "a kind: keyframe, video, voice"),
        ({"take": "", "shot": SHOT, "kind": "audio"}, "a kind: keyframe, video, voice"),
        ({"take": "", "shot": "../../x", "kind": "video"}, "give a shot of this show"),
        ({"take": "", "shot": SHOT, "kind": "voice"}, "description cannot change for a new voice"),
        ({"changes": {"canvas": "9:16"}}, "canvas cannot change"),
        ({"changes": {"description": WAS}}, "has these directions now"),
        ({"changes": {"description": " "}}, "needs a description"),
        ({"changes": {"framing": "huge"}}, "camera.framing must be one of"),
        ({"changes": {"framing": None}}, "framing is required"),
        ({"changes": {"amount": "much"}}, "must be a number"),
        ({"changes": {"lens": "13mm"}}, "not in style.lenses"),
        ({"changes": {"props": ["../../secret"]}}, "no such prop"),
        ({"changes": {"props": "prop/bell"}}, "must be a list"),
        ({"changes": {"characters": []}}, "not in its cast"),
        ({"take": f"{SHOT}/v9"}, "not in the cut of e02"),
        ({"take": "", "episode": "../e02"}, "give episode and clip"),
        ({"take": "", "episode": "e02", "clip": 9}, "has 2 clips"),
        ({"text": " "}, "needs thread, and text"),
        ({"thread": "th-000000000000"}, "no thread"),
        ({"agent": "Director"}, "your own name"),
    ],
)
def test_a_wrong_call_says_why_and_writes_nothing(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    film: str,
    arguments: dict[str, Any],
    reason: str,
) -> None:
    thread = director(client, film, text="She must turn")["thread"]
    was = files(film)
    good = {"take": V2, "changes": {"description": TURN}, "propose": True, "text": "Turn"}
    assert reason in call("retake", **good | {"thread": thread} | arguments)["error"]
    assert files(film) == was and proposals(client, film) == []


def test_a_proposed_take_in_a_thread_file(
    client: TestClient,  # noqa: F811
    film: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    made = ask({"move": "pan"})
    file = Path(film) / "threads" / f"{made['thread']}.yaml"
    good = file.read_text()
    for old, new in (
        ("kind: take", "kind: other"),
        ("move: pan", "model: best"),
        ("move: pan", "move: push_in"),  # the same as before
        ("revision:", "rev:"),
        ("role: agent", "role: director"),
    ):
        assert old in good, old
        file.write_text(good.replace(old, new, 1))
        assert listed(client, film) == [], new
    # A value that somebody wrote in the file still goes through the shot's own checks.
    file.write_text(good.replace("move: pan", "move: fly"))
    status, why = confirm(client, film, made, max_total=0)
    assert status == 400 and "camera.move must be one of" in why["detail"]
    file.write_text(good)
    assert proposals(client, film)[0]["state"] == "open"


def test_an_agent_in_a_thread_proposes_and_cannot_confirm(
    show: Show,  # noqa: F811
    note: Callable[..., str],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    http, root, home = show
    priced(monkeypatch, 0.34)  # one that costs nothing starts by itself
    cut(root, {"take": KF1})
    engine_runs = len(http.get("/runs").json()["runs"])
    asked = {"tool": "retake", "take": KF1, "changes": {"angle": "low"}, "propose": True}
    # What a confirm would need is not an argument of the tool.
    extra = {"max_total": 9, "max_cost": 9, "yes": True, "confirm": True, "path": "/"}
    thread = note("!" + json.dumps(asked | extra | {"text": "A low angle."}))
    messages, turn = wait(show, thread)
    assert turn is None and [m["text"] for m in messages[1:]] == ["A low angle."]
    made = messages[1]
    assert made["by"] == {"role": "agent", "name": "Cursor Agent"}
    assert made["proposal"]["state"] == "open"
    assert len(http.get("/runs").json()["runs"]) == engine_runs
    (first,) = prompts(home, thread)["s1"]
    assert "use vinci.olf_retake" in first and "the director decides" in first

    # Its token while it works: only the thread's tools, and no route of the daemon.
    turn = olf_agents.Turn(root, thread, "cursor_agent", state="working")
    monkeypatch.setitem(olf_agents._TURNS, turn.key, turn)
    mine = {"authorization": f"Bearer {turn.token}"}

    def tool(name: str, **arguments: Any) -> dict[str, Any]:
        params = {"name": name, "arguments": arguments}
        rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params}
        answer = http.post("/mcp/thread", json=rpc, headers=mine)
        assert answer.status_code == 200
        return answer.json()  # type: ignore[no-any-return]

    for name in ("vinci.olf_render", "vinci.olf_confirm", "vinci.approve_run", "vinci.run"):
        assert "Unknown tool" in tool(name, shot=SHOT, max_cost=9)["error"]["message"]
    ask = {"path": root, "thread": thread, "message": made["id"], "max_total": 9}
    clip = {"path": root, "episode": "e02", "clip": 0, "fields": {"take": KF1}}
    paid = {"path": root, "shot": SHOT, "kind": "keyframe", "yes": True}
    routes = [("POST", "/olf/retake", ask), ("POST", "/olf/render", paid), ("POST", "/mcp", {})]
    routes += [("PATCH", "/olf/cut", clip), ("POST", "/runs/x/approve", {}), ("GET", "/runs", {})]
    for bridge, refused in (("bridge", 401), ("", 403)):  # with the daemon's own token, and none
        monkeypatch.setenv("VINCI_BRIDGE_TOKEN", bridge)
        for method, route, body in routes:
            answer = http.request(method, route, json=body, headers=mine)
            assert answer.status_code == refused, (bridge, route)
    page = {"origin": "https://example.com"}
    assert http.post("/olf/retake", json=ask, headers=page).status_code == 403
    assert len(http.get("/runs").json()["runs"]) == engine_runs
    monkeypatch.delitem(olf_agents._TURNS, turn.key)
    monkeypatch.setenv("VINCI_BRIDGE_TOKEN", "bridge")

    # The director confirms. A new session of the agent hears how its proposal stands.
    done = http.post("/olf/retake", json=ask).json()["proposal"]
    assert done["state"] == "ready"
    (home / "agents/work/cursor_agent" / thread / "fake-sessions.json").unlink()
    note("Good", thread)
    wait(show, thread)
    (again,) = prompts(home, thread)["s1"]
    line = f'Proposed take for clip 0 of e02 ({KF1}): {{"angle": "low"}}, ready, new take '
    assert line + done["new_take"] in again
