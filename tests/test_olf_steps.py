"""The steps that an agent offers in its thread (``vinci_olf.steps``, ``vinci_daemon.olf_steps``): it
makes pictures, videos and voices, or asks for approvals, and the director answers with a press.
They take the place of the one button of a plan."""

from __future__ import annotations

import json
import shutil
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from vinci_daemon import olf_agents, olf_steps
from vinci_mcp.server import TOOL_NAMES
from vinci_olf import OlfError, load, proposal, steps
from vinci_olf.edit import set_take
from vinci_olf.project import read
from vinci_olf.threads import folder, post, settle, threads
from vinci_runtime.engine import Engine

from test_olf_agents import SHOT, Show, note, show  # noqa: F401 - fixtures
from test_olf_plan import (  # noqa: F401 - fixtures
    MIRA,
    PRICE,
    TOM,
    Change,
    change,
    engine,
    paid,
    root,
    thread,
    whole,
)
from test_olf_team import Ask, ask, prompts, quiet, until  # noqa: F401 - fixtures

AGENT = {"role": "agent", "name": "Claude"}
ME = {"role": "director", "name": ""}
SHOTS = ["e01/s01/sh010", "e01/s01/sh020", "e01/s01/sh030", "e01/s02/sh010"]
Offer = Callable[..., dict[str, Any]]


@pytest.fixture
def offer(
    root: Path,  # noqa: F811
    thread: str,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> Offer:
    """The agent offers a step in the talk of a planned film: the answer of ``steps.offer``."""
    whole(change)

    def run(kind: Any, of: Any, by: dict[str, str] = AGENT) -> dict[str, Any]:
        said = {"text": "Shall I?", "by": by, "thread": thread}
        return steps.offer(load(root), kind=kind, of=of, engine=engine, **said)

    return run


def newest(root: Path) -> dict[str, Any]:  # noqa: F811
    """The last offer of the talk, as the page gets it."""
    return [m for m in threads(root)[0]["messages"] if m.get("proposal")][-1]


def stands(root: Path) -> tuple[Any, ...]:  # noqa: F811
    row = newest(root)["proposal"]
    return row["state"], row["made"], row["left"]


def press(root: Path, engine: Engine, work: dict[str, Any] | None = None) -> str:  # noqa: F811
    """The director's press on the last offer, with no daemon: how its work ended."""
    (talk,) = threads(root)
    step = steps.offered(root, talk["id"], newest(root)["id"])
    costs = steps.price(load(root), step["makes"], step["left"], engine)
    work = {} if work is None else work
    made, failed = steps.make(root, step["makes"], costs["each"], work, engine)
    return steps.result(load(root), step["makes"], costs["each"], made, failed)


# --- the engine ---


def test_a_film_step_by_step(
    root: Path,  # noqa: F811
    thread: str,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> None:
    def coming() -> str:
        return steps.following(load(root))

    assert coming() == "offer the pictures of char/mira (vinci.olf_make)"
    sent = offer("pictures", ["char/mira"])
    line = {"node": "pictures", "model": "mock:png:v1", "amount": PRICE, "count": 1}
    assert sent["price"]["plan"] == [line] and sent["cannot"] == {}
    assert sent["message"]["text"] == "Shall I?" and stands(root) == ("open", {}, ["char/mira"])
    assert paid == []  # an offer makes nothing
    assert press(root, engine) == "1 picture is ready, for $0.04."
    assert stands(root) == ("done", {"char/mira": "sheet.png"}, [])

    assert coming() == "offer the first pictures of the shots of e01 (vinci.olf_make)"
    sent = offer("pictures", ["e01"])
    row = {"node": "pictures", "model": "mock:png:v1", "amount": pytest.approx(4 * PRICE)}
    assert sent["price"]["plan"] == [row | {"count": 4}]
    assert press(root, engine) == "4 pictures are ready, for $0.16."
    pictures = [f"{shot}/kf1" for shot in SHOTS]
    assert stands(root) == ("done", dict(zip(SHOTS, pictures, strict=True)), [])

    assert coming() == f"when they are good, ask for the approval of {', '.join(pictures)}"
    said = {"text": "All four are good.", "by": AGENT, "thread": thread}
    steps.ask(load(root), given=pictures, **said)
    assert stands(root) == ("open", [], pictures)
    assert steps.approve(root, pictures[:3]) == (pictures[:3], [])
    assert stands(root) == ("open", pictures[:3], pictures[3:])
    assert coming().endswith(f"approval of {pictures[3]}")
    steps.approve(root, pictures[3:])
    assert stands(root) == ("done", pictures, [])

    assert coming() == "offer the videos of e01 (vinci.olf_make)"
    offer("videos", ["e01/s01", "e01/s02/sh010"])
    assert press(root, engine) == "4 videos are ready, for $0.16."
    videos = [f"{shot}/v1" for shot in SHOTS]
    steps.ask(load(root), given=videos, **said)
    assert steps.approve(root, videos) == (videos, [])
    assert [row["take"] for row in load(root).docs["e01"].data["cut"]] == videos  # the film
    assert coming() == ""

    offer("voices", ["e01"])  # one shot has a spoken line
    assert press(root, engine) == "1 voice is ready, for $0.04."
    assert stands(root)[1] == {SHOTS[2]: f"{SHOTS[2]}/a1"}


@pytest.mark.parametrize(
    ("kind", "of", "says"),
    [
        ("films", ["e01"], "kind must be one of pictures, videos, voices"),
        ("pictures", [], "of: give the IDs of what to make"),
        ("pictures", "e01", "of: give the IDs of what to make"),
        ("pictures", ["e01", "e07"], "no e07 in this show"),
        ("pictures", ["style/main"], "no style/main in this show"),
        ("pictures", ["char/mira", "e01"], "Offer the characters and things first"),
        ("videos", ["char/mira"], "Offer the characters and things first"),
        ("videos", ["e01/s01/sh010"], "it has no picture: offer that first"),
        ("videos", ["e01"], r"no picture of e01/s01/sh010, .* is approved \(vinci.olf_approve\)"),
        ("voices", ["e01/s02"], "each shot has its voice"),
    ],
)
def test_an_offer_that_cannot_be(root: Path, offer: Offer, kind: str, of: Any, says: str) -> None:  # noqa: F811
    before = threads(root)
    with pytest.raises(OlfError, match=says):
        offer(kind, of)
    assert threads(root) == before


def test_what_is_there_is_not_made_again(
    root: Path,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
) -> None:
    first = SHOTS[0]
    offer("pictures", ["char/mira"])
    press(root, engine)
    with pytest.raises(
        OlfError, match="it has its picture: for another look, use vinci.olf_recast"
    ):
        offer("pictures", ["char/mira"])
    offer("pictures", [first])
    press(root, engine)
    row = offer("pictures", ["e01"])["message"]["proposal"]
    assert list(row["of"]) == SHOTS[1:]  # of an episode only the ones that have none
    # A shot by its own ID is made again, and the first picture is still there.
    row = offer("pictures", [first, "e01/s02"])["message"]["proposal"]
    assert row["of"] == {first: f"{first}/kf1", SHOTS[3]: ""}
    press(root, engine)
    assert stands(root)[1] == {first: f"{first}/kf2", SHOTS[3]: f"{SHOTS[3]}/kf1"}
    # A video starts from an approved picture of the words of now.
    with pytest.raises(OlfError, match="its picture is not approved: ask for that first"):
        offer("videos", [first])
    steps.approve(root, [f"{first}/kf2"])
    sent = offer("videos", [first, SHOTS[3]])
    assert list(sent["message"]["proposal"]["of"]) == [first]
    assert "its picture is not approved" in sent["cannot"][SHOTS[3]]


def test_takes_that_nobody_can_approve(
    root: Path,  # noqa: F811
    thread: str,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
) -> None:
    for _ in range(3):
        offer("pictures", SHOTS[:1])
        press(root, engine)
    one, two, three = (f"{SHOTS[0]}/kf{n}" for n in (1, 2, 3))
    set_take(load(root), one, status="approved")
    set_take(load(root), two, status="rejected")
    for given, says in (
        (None, "takes: give the IDs of the takes"),
        ([f"{SHOTS[0]}/kf9"], "no shot has a take e01/s01/sh010/kf9"),
        ([one], "kf1 is approved already: leave it out"),
        ([two], "kf2 is rejected already: leave it out"),
    ):
        with pytest.raises(OlfError, match=says):
            steps.ask(load(root), given=given, text="Good", by=AGENT, thread=thread)
    set_take(load(root), one, status="candidate")
    with pytest.raises(OlfError, match="two takes of e01/s01/sh010: give the better one"):
        steps.ask(load(root), given=[one, three], text="Good", by=AGENT, thread=thread)
    steps.ask(load(root), given=[three], text="Good", by=AGENT, thread=thread)
    set_take(load(root), three, status="rejected")  # by hand, before the answer
    assert stands(root) == ("stale", [], [])
    done, (why,) = steps.approve(root, [f"{SHOTS[0]}/kf9"])  # and one that is gone
    assert done == [] and why == "Shot 01 is not approved: the take is gone"


def test_one_that_fails_and_a_stop(
    root: Path,  # noqa: F811
    thread: str,  # noqa: F811
    change: Change,  # noqa: F811
    engine: Engine,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> None:
    ann = {"kind": "character", "name": "Ann", "description": "A nurse of 30 with red hair."}
    change(entries=[ann, MIRA, TOM])
    said = {"text": "Shall I?", "by": AGENT, "thread": thread, "engine": engine}
    every = ["char/ann", "char/mira", "char/tom"]
    steps.offer(load(root), kind="pictures", of=every, **said)
    text = press(root, engine)
    assert text == "2 of 3 pictures are ready, for $0.08. No picture of Tom: the model said no."
    assert stands(root) == ("open", {k: "sheet.png" for k in every[:2]}, ["char/tom"])
    # With no answer in the thread (Vinci closed in the middle), a press makes the rest.
    assert press(root, engine) == "1 picture is ready, for $0.04." and len(paid) == 3

    class Work(dict[str, Any]):
        """The person presses Stop while the second one is made."""

        def get(self, key: str, default: Any = None) -> Any:
            return key == "stop" and self["n"] == 2 if "n" in self else default

    change(
        episode={
            "script": "INT. SHED - DAY\n\n[WS 2s] A goat.\n\n[CU 2s] Hay.\n\n[CU 2s] A door.\n"
        }
    )
    steps.offer(load(root), kind="pictures", of=["e01"], **said)
    work = Work()
    assert press(root, engine, work) == "2 of 3 pictures are ready, for $0.08."
    assert work == {"n": 2, "now": "e01/s01/sh020"} and stands(root)[2] == ["e01/s01/sh030"]


def test_a_talk_has_one_step_at_a_time(root: Path, thread: str, offer: Offer) -> None:  # noqa: F811
    first = offer("pictures", ["char/mira"])["message"]["id"]
    second = offer("pictures", ["prop/oil-can"])["message"]["id"]
    rows = {m["id"]: m["proposal"] for m in threads(root)[0]["messages"] if m.get("proposal")}
    assert (rows[first]["current"], rows[second]["current"]) == (False, True)
    with pytest.raises(OlfError, match="or a newer one is there") as error:
        steps.offered(root, thread, first)
    assert error.value.status == 409
    # Other words of the director leave it open; an answer ends it.
    post(load(root), by=ME, thread=thread, text="Is the can old enough?")
    assert steps.offered(root, thread, second)["left"] == ["prop/oil-can"]
    post(load(root), by=ME, thread=thread, text="Not now.", answers=second)
    assert stands(root) == ("over", {}, ["prop/oil-can"])
    with pytest.raises(OlfError, match="answered already"):
        steps.offered(root, thread, second)
    for wrong in (threads(root)[0]["messages"][0]["id"], "m-000000000000"):
        with pytest.raises(OlfError, match="has no step"):
            post(load(root), by=ME, thread=thread, text="Not now.", answers=wrong)


def test_an_older_app_reads_the_words_of_a_step(root: Path, thread: str, offer: Offer) -> None:  # noqa: F811
    """It hides the thread for a kind of proposal that it does not know."""
    step = offer("pictures", ["char/mira"])["message"]["id"]
    post(load(root), by=ME, thread=thread, text="Not now.", answers=step)
    *_, asked, answer = read(folder(root) / f"{thread}.yaml")["messages"]
    assert "proposal" not in asked and asked["parts"] == ["Shall I?"]
    assert asked["offer"] == {"kind": "make", "makes": "picture", "of": {"char/mira": ""}}
    assert answer["answers"] == step and answer["parts"] == ["Not now."]


@pytest.mark.parametrize(
    "row",
    [
        {"kind": "make", "makes": "film", "of": {"e01/s01/sh010": ""}},
        {"kind": "make", "makes": "video", "of": {}},
        {"kind": "make", "makes": "video", "of": {"char/mira": ""}},
        {"kind": "make", "makes": "picture", "of": {"../x": ""}},
        {"kind": "make", "makes": "video", "of": {"e01/s01/sh010": 3}},
        {"kind": "approve", "takes": []},
        {"kind": "approve", "takes": ["e01/s01/sh010"]},
    ],
)
def test_a_damaged_step(root: Path, thread: str, row: dict[str, Any]) -> None:  # noqa: F811
    assert not proposal.whole(row)
    with pytest.raises(OlfError):
        post(load(root), by=AGENT, thread=thread, text="x", proposal=row)
    assert len(threads(root)[0]["messages"]) == 1


def test_no_model_is_connected(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    thread: str,  # noqa: F811
    tmp_path: Path,
) -> None:
    """The offer is there all the same: the director connects a model, and then presses it."""
    whole(change)
    bare = Engine(tmp_path / "bare")
    bare.init_home(demo=False)
    said = {"text": "Shall I?", "by": AGENT, "thread": thread, "engine": bare}
    for of in (["char/mira"], ["e01"]):
        sent = steps.offer(load(root), kind="pictures", of=of, **said)
        assert sent["price"]["connect"] and sent["price"]["each"] == {} == sent["cannot"]
    assert stands(root) == ("open", {}, SHOTS)


# --- the daemon ---


def answer(show: Show, thread: str, message: str, **body: Any) -> httpx.Response:  # noqa: F811
    """The director's press."""
    client, path, _home = show
    row = {"path": path, "thread": thread, "message": message} | body
    return client.post("/olf/step", json=row)


def offers(found: dict[str, Any], thread: str) -> list[dict[str, Any]]:  # noqa: F811
    return [m for m in found[thread]["messages"] if m.get("proposal")]


def make(*of: str, kind: str = "pictures", text: str = "Shall I?") -> dict[str, Any]:
    """The agent's call."""
    return {"tool": "make", "kind": kind, "of": list(of), "text": text}


def activity(show: Show, thread: str) -> tuple[str, str]:  # noqa: F811
    client, path, _home = show
    rows = client.get("/olf/activity", params={"path": path}).json()["threads"]
    return next((row["state"], row["why"]) for row in rows if row["id"] == thread)


def test_what_costs_nothing_starts_at_once(show: Show, ask: Ask) -> None:  # noqa: F811
    client, path, home = show
    talk = ask(make("e02/s03/sh015", "e02/s03/sh016", text="The next two."))
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    first, offered, ended, last = found[talk]["messages"]
    # The offer is its answer: no other last words after it.
    assert offered["text"] == "The next two." and offered["by"]["name"] == "Cursor Agent"
    assert offered["proposal"]["state"] == "done"
    made = [f"e02/s03/sh{n}/kf1" for n in ("015", "016")]
    assert list(offered["proposal"]["made"].values()) == made
    assert ended["by"] == {"role": "agent", "name": "Vinci", "thread": ""}
    assert (ended["text"], ended["event"]) == ("2 pictures are ready.", "done")
    assert ended["answers"] == offered["id"] and last["by"]["name"] == "Cursor Agent"
    # The agent wakes by itself, and hears what it made and what is not there.
    (_, woken) = prompts(home, talk)
    assert woken == (
        "Result of your step from Vinci:\n> 2 pictures are ready.\n\n"
        f"Made: {', '.join(made)} (vinci.olf_frame, take).\n"
        "Next in the show: when they are good, ask for the approval of "
        f"{SHOT}/kf1, {', '.join(made)}."
    )
    assert activity(show, talk) == ("done", "")
    row = client.get("/olf/activity", params={"path": path}).json()["threads"][0]
    assert row["agent"] == "Cursor Agent"  # not Vinci


def test_a_price_waits_for_the_director(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> None:
    client, path, home = show
    talk = ask(make("e02"))
    found = until(show, quiet)
    (offered,) = offers(found, talk)
    assert offered["proposal"]["state"] == "open" and paid == []
    assert list(offered["proposal"]["of"]) == ["e02/s03/sh015", "e02/s03/sh016"]
    assert activity(show, talk) == ("needs_you", "approval")
    assert client.get("/olf/threads", params={"path": path}).json()["budget"] is None

    costs = answer(show, talk, offered["id"], dry_run=True).json()
    assert costs["total"] == pytest.approx(2 * PRICE)
    assert costs["plan"][0]["count"] == 2 and costs["notes"] == []
    refused = answer(show, talk, offered["id"], max_total=PRICE)
    assert refused.status_code == 400 and "the price changed: it costs $0.08" in refused.text
    assert "more than the $0.00 you confirmed" in answer(show, talk, offered["id"]).text
    assert paid == []

    assert answer(show, talk, offered["id"], max_total=costs["total"]).status_code == 200
    second = answer(show, talk, offered["id"], max_total=costs["total"])  # the press came twice
    assert second.status_code == 409
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    assert found[talk]["messages"][2]["text"] == "2 pictures are ready, for $0.08."
    assert len(paid) == 2 and answer(show, talk, offered["id"], max_total=1).status_code == 409
    assert "2 pictures are ready, for $0.08." in prompts(home, talk)[1]


def test_the_director_says_not_now(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> None:
    _client, _path, home = show
    talk = ask(make("e02"))
    (offered,) = offers(until(show, quiet), talk)
    assert answer(show, talk, offered["id"], decline=True, max_total=9).json() == {}
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    assert offers(found, talk)[0]["proposal"]["state"] == "over"
    assert [found[talk]["messages"][2][key] for key in ("text", "event")] == ["Not now.", "stopped"]
    (_, told) = prompts(home, talk)
    assert told.startswith(
        "Result of your step from Vinci:\n> Not now.\n\nThe director ended it.\n"
        "Not made: e02/s03/sh015, e02/s03/sh016.\nNext in the show: "
    )
    refused = answer(show, talk, offered["id"], max_total=1)
    assert refused.status_code == 409 and "answered already" in refused.text and paid == []
    assert activity(show, talk) == ("done", "")


def test_other_words_while_a_step_waits(show: Show, ask: Ask, paid: list[str]) -> None:  # noqa: F811
    """The offer stays, but not while its agent works on these words: the next one can be new."""
    talk = ask(make("e02"))
    until(show, quiet)
    ask({"sleep": 1}, thread=talk, text="Is it warm enough?")
    assert activity(show, talk) == ("working", "")
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    assert offers(found, talk)[0]["proposal"]["state"] == "open"
    assert activity(show, talk) == ("needs_you", "approval")


def test_an_approval(show: Show, note: Callable[..., str]) -> None:  # noqa: F811
    client, path, _home = show
    take = f"{SHOT}/kf1"
    asks = {"tool": "approve", "takes": [take], "text": "It is good."}
    talk = note("Is it good?\n!" + json.dumps(asks), shot=SHOT)  # not about the whole show
    (offered,) = offers(until(show, quiet), talk)
    assert offered["proposal"]["left"] == [take] and offered["text"] == "It is good."
    assert activity(show, talk) == ("needs_you", "approval")
    assert load(path).docs[take].data["status"] == "draft"  # the agent approved nothing
    assert answer(show, talk, offered["id"]).json() == {}
    p = load(path)
    assert p.docs[take].data["status"] == "approved"
    assert p.docs[SHOT].data["select"]["keyframe"] == "kf1"
    assert take in [row["take"] for row in p.docs["e02"].data["cut"]]
    assert answer(show, talk, offered["id"]).status_code == 409
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    said, last = found[talk]["messages"][2:]
    assert (said["text"], said["event"]) == ("Approved 1 picture.", "done")
    assert said["answers"] == offered["id"] and last["by"]["name"] == "Cursor Agent"
    # A thread about one shot does not bring the whole show on: no next step in its prompt.
    assert prompts(show[2], talk)[1] == (
        "Result of your step from Vinci:\n> Approved 1 picture.\n\n"
        f"Approved: {take} (vinci.olf_frame, take)."
    )


def test_a_budget_pays_with_no_question(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> None:
    client, path, home = show

    def budget(limit: float | None) -> Any:
        return client.put("/olf/budget", json={"path": path, "limit": limit})

    def left() -> Any:
        return client.get("/olf/threads", params={"path": path}).json()["budget"]

    assert budget(0).status_code == budget(-1).status_code == 422
    assert budget(0.1).json() == {"budget": {"limit": 0.1, "used": 0.0}}
    talk = ask(make("e02"))
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    assert found[talk]["messages"][2]["text"] == "2 pictures are ready, for $0.08."
    assert left() == {"limit": 0.1, "used": pytest.approx(0.08)} and len(paid) == 2
    # Its agent knows it too: found with a real one, which offered to set the budget that was there.
    assert prompts(home, talk)[1].endswith("\nThe director's budget has $0.02 left of $0.10.")
    # The next one does not fit: it waits for a press, and the budget stays as it is.
    ask(make(SHOT), thread=talk)
    found = until(show, lambda t: quiet(t) and len(offers(t, talk)) == 2)
    waits = offers(found, talk)[1]
    assert waits["proposal"]["state"] == "open" and len(paid) == 2
    assert answer(show, talk, waits["id"], max_total=PRICE).status_code == 200
    until(show, lambda t: quiet(t) and offers(t, talk)[1]["proposal"]["state"] == "done")
    assert left()["used"] == pytest.approx(0.08) and len(paid) == 3
    # It is no part of the show, which can go to other people.
    files = [f for f in Path(path).rglob("*") if f.is_file()]
    assert not [f for f in files if b"budget" in f.read_bytes()]
    assert budget(None).json() == {"budget": None} == {"budget": left()}
    assert json.loads((home / "agents/budgets.json").read_text()) == {}


def test_a_new_show_has_no_budget_of_a_deleted_one(show: Show) -> None:  # noqa: F811
    client, _path, _home = show
    made = client.post("/olf/new", json={"title": "Low Tide"}).json()["path"]
    assert client.put("/olf/budget", json={"path": made, "limit": 5}).json()["budget"]["limit"] == 5
    shutil.rmtree(made)  # as a person does it, in the folder of the shows
    assert client.post("/olf/new", json={"title": "Low Tide"}).json()["path"] == made
    assert client.get("/olf/threads", params={"path": made}).json()["budget"] is None


def test_what_is_not_made_goes_back_to_the_budget(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, path, home = show
    real = steps.render

    def broken(p: Any, shot: str, **opts: Any) -> Any:
        if shot.endswith("sh016") and not opts.get("dry_run"):
            raise OlfError(f"run r-1 is failed: no file {path}/x.png in {Path.home()}/y")
        return real(p, shot, **opts)

    monkeypatch.setattr(steps, "render", broken)
    client.put("/olf/budget", json={"path": path, "limit": 1})
    talk = ask(make("e02"))
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    ended = found[talk]["messages"][2]
    # The show can go to other people: no path of this computer, and no run.
    assert ended["text"] == (
        "1 of 2 pictures is ready, for $0.04. No picture of Shot 03: no file the show/x.png in ~/y."
    )
    assert olf_steps.budget(home, path) == {"limit": 1.0, "used": pytest.approx(PRICE)}
    row = offers(found, talk)[0]["proposal"]
    assert (row["state"], row["left"]) == ("over", ["e02/s03/sh016"])
    told = prompts(home, talk)[1]
    assert "\n\nMade: e02/s03/sh015/kf1" in told
    assert "Not made: e02/s03/sh016." in told


@pytest.fixture
def slow(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each picture takes 0.6 seconds."""
    real = steps.render

    def render(*args: Any, **opts: Any) -> Any:
        time.sleep(0 if opts.get("dry_run") else 0.6)
        return real(*args, **opts)

    monkeypatch.setattr(steps, "render", render)


def test_a_stop(show: Show, ask: Ask, slow: None) -> None:  # noqa: F811
    _client, _path, home = show
    talk = ask(make("e02"))
    working = lambda t: [m for m in offers(t, talk) if m["proposal"]["state"] == "rendering"]  # noqa: E731
    found = until(show, lambda t: quiet(t) and working(t))
    (offered,) = offers(found, talk)
    assert offered["proposal"]["work"] == {"n": 1, "of": 2, "now": "e02/s03/sh015"}
    assert activity(show, talk) == ("working", "")
    assert answer(show, talk, offered["id"], max_total=1).status_code == 409
    assert answer(show, talk, offered["id"], stop=True).json() == {}
    found = until(show, lambda t: len(t[talk]["messages"]) == 3)
    ended = found[talk]["messages"][2]
    assert (ended["text"], ended["event"]) == (
        "Stopped. 1 of 2 pictures is ready.",
        "stopped",
    )
    assert offers(found, talk)[0]["proposal"]["left"] == ["e02/s03/sh016"]
    time.sleep(0.3)
    assert len(prompts(home, talk)) == 1  # the next word is the director's
    assert answer(show, talk, offered["id"], stop=True).json() == {}  # it is over already


@pytest.mark.parametrize("gone", ["deleted", "settled", "no room"])
def test_the_thread_goes_while_the_step_is_at_work(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    slow: None,
    monkeypatch: pytest.MonkeyPatch,
    gone: str,
) -> None:
    """The step ends also when its thread cannot say it: deleted, settled, or a full disk."""
    client, path, home = show
    talk = ask(make("e02"))
    until(show, lambda t: quiet(t) and proposal.WORKING)
    if gone == "deleted":
        last = threads(path)[0]["messages"][-1]["id"]
        body = {"path": path, "thread": talk, "last": last}
        assert client.request("DELETE", "/olf/threads", json=body).json() == {"thread": None}
    elif gone == "settled":
        settle(path, talk, True)
    else:

        def full(*_args: Any, **_opts: Any) -> None:
            raise OSError(28, "No space left on device")

        monkeypatch.setattr("vinci_olf.threads.post", full)
    for _ in range(100):
        if not proposal.WORKING:
            break
        time.sleep(0.05)
    assert not proposal.WORKING
    made = [take for take in load(path).of_kind("take") if not take.startswith(SHOT)]
    if gone == "deleted":  # after the one in work, nobody sees what comes
        assert made == ["e02/s03/sh015/kf1"] and threads(path) == []
    else:  # a settled talk stays settled, and the work is in the show
        assert len(made) == 2 and bool(threads(path)[0]["settled_at"]) == (gone == "settled")
        assert len(threads(path)[0]["messages"]) == 2 and len(prompts(home, talk)) == 1


def test_after_a_restart_the_step_waits_again(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> None:
    """Vinci closed after the first of two pictures: a press makes the other one."""
    _client, path, _home = show
    talk = ask(make("e02"))
    (offered,) = offers(until(show, quiet), talk)
    steps.render(load(path), "e02/s03/sh015", kind="keyframe", yes=True, engine=_engine(show))
    (now,) = offers(until(show, quiet), talk)
    assert now["proposal"]["state"] == "open"
    assert now["proposal"]["left"] == ["e02/s03/sh016"]
    costs = answer(show, talk, offered["id"], dry_run=True).json()
    assert costs["total"] == pytest.approx(PRICE)


def _engine(show: Show) -> Engine:  # noqa: F811
    engine = Engine(show[2])  # noqa: F811
    engine.init_home(demo=True)
    return engine


def test_a_helper_offers_a_step(show: Show, ask: Ask, paid: list[str]) -> None:  # noqa: F811
    text = "Draw the last one\n!" + json.dumps(make("e02/s03/sh016"))
    parent = ask({"tool": "start", "to": "opencode", "text": text})
    found = until(show, lambda t: len(t) == 2 and quiet(t))
    (child,) = [key for key in found if key != parent]
    (offered,) = offers(found, child)
    assert offered["proposal"]["state"] == "open"
    assert activity(show, parent) == ("needs_you", "approval")  # the page of the parent has it
    settle(show[1], child, True)
    assert activity(show, parent) == ("done", "")


def test_no_agent_answers_a_step_itself(show: Show, note: Callable[..., str]) -> None:  # noqa: F811
    """Only the director's page confirms a price or approves."""
    client, path, _home = show
    assert not {"vinci.olf_make", "vinci.olf_approve"} & set(TOOL_NAMES)
    talk = note("slow, please")  # an agent at work, with a token of its talk
    turn = next(turn for turn in olf_agents._TURNS.values() if turn.thread == talk)
    assert turn.token
    headers = {"authorization": f"Bearer {turn.token}"}
    body = {"path": path, "thread": talk, "message": "m-000000000000", "max_total": 9}
    assert client.post("/olf/step", json=body, headers=headers).status_code == 401
    limit = {"path": path, "limit": 100}
    assert client.put("/olf/budget", json=limit, headers=headers).status_code == 401
    params = {"name": "vinci.olf_make", "arguments": {"path": path, "thread": talk} | body}
    rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params}
    result = client.post("/mcp", json=rpc).json()["result"]
    assert result["isError"] and "only for an agent that answers" in result["content"][0]["text"]
    stop = {"path": path, "thread": talk, "stop": True}
    assert client.post("/olf/threads/agent", json=stop).status_code == 200
