"""**Go on without me** (``vinci_daemon.olf_alone``, COREPRODUC-1090): the director sets a budget and
goes away, and the agents decide in their place until the film is there."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from vinci_daemon import olf_agents, olf_alone, olf_steps
from vinci_olf import OlfError, load, proposal, steps
from vinci_olf.edit import set_take
from vinci_olf.project import own_fields, read
from vinci_olf.threads import post, settle, threads
from vinci_runtime.engine import Engine

from test_olf_agents import SHOT, Show, note, show  # noqa: F401 - fixtures
from test_olf_plan import (  # noqa: F401 - fixtures
    PRICE,
    Change,
    change,
    engine,
    paid,
    png,
    root,
    thread,
)
from test_olf_steps import (  # noqa: F401 - fixtures
    AGENT,
    ME,
    SHOTS,
    Offer,
    activity,
    make,
    offer,
    offers,
    press,
    propose,
    slow,
)
from test_olf_team import Ask, ask, prompts, quiet, said, until  # noqa: F401 - fixtures

NEXT = ["e02/s03/sh015", "e02/s03/sh016"]  # the shots of the sample show with no picture
stay_awake = olf_alone.stay_awake


@pytest.fixture(autouse=True)
def awake(monkeypatch: pytest.MonkeyPatch) -> list[bool]:
    """The computer of a test can go to sleep: how often the press, or an agent that starts, keeps it
    awake."""
    held: list[bool] = []
    monkeypatch.setattr(olf_alone, "stay_awake", lambda: held.append(True))
    return held


def away(show: Show, limit: float = 5, **more: Any) -> httpx.Response:  # noqa: F811
    """The director's press on Go on without me."""
    client, path, _home = show
    return client.put("/olf/budget", json={"path": path, "limit": limit, "alone": True, **more})


def rest(show: Show, talk: str, words: str) -> dict[str, dict[str, Any]]:  # noqa: F811
    """The threads when nothing works any more, and the last words of a talk have ``words``."""

    def over(found: dict[str, Any]) -> bool:
        last = found[talk]["messages"][-1]["text"]
        return quiet(found) and not proposal.WORKING and words in last

    return until(show, over)


def texts(found: dict[str, Any], talk: str) -> list[str]:
    return [message["text"] for message in found[talk]["messages"]]


def frame(*takes: str) -> list[dict[str, Any]]:
    """The agent's calls: it looks at takes."""
    return [{"tool": "frame", "take": take} for take in takes]


# --- the engine ---


def test_a_take_says_who_approved_it(root: Path, offer: Offer, engine: Engine) -> None:  # noqa: F811
    offer("pictures", [SHOTS[0]])
    press(root, engine)
    take = f"{SHOTS[0]}/kf1"

    def own() -> dict[str, Any]:
        return own_fields(load(root).docs[take].data)

    before = own()
    assert steps.approve(root, [take], by="Claude Code")[0] == [take]
    assert own() == before | {"approved_by": "Claude Code"}
    set_take(load(root), take, notes="Good.")  # no decision
    assert own()["approved_by"] == "Claude Code"
    set_take(load(root), take, status="approved", renew=True)  # the director's own
    assert own() == before and load(root).docs[take].data["status"] == "approved"
    steps.approve(root, [take], by="Claude Code")
    set_take(load(root), take, status="rejected")
    assert "approved_by" not in own()


def test_a_step_that_costs_more_than_is_left(root: Path, offer: Offer, paid: list[str]) -> None:  # noqa: F811
    """As long as a part of it fits, the agent makes that part. Else the step waits."""
    before = len(threads(root)[0]["messages"])
    says = r"this costs \$0.16, and the budget has \$0.10 left. That is enough for 2 of 4: "
    with pytest.raises(OlfError, match=f"{says}{SHOTS[0]}, {SHOTS[1]}. Make these, or the ones"):
        offer("pictures", ["e01"], most=0.1)
    assert len(threads(root)[0]["messages"]) == before
    for most in (4 * PRICE, PRICE / 2, 0.0, None):  # all of it, or no one
        assert offer("pictures", ["e01"], most=most)["price"]["total"] == pytest.approx(4 * PRICE)


# --- the work ---


@pytest.mark.parametrize("moment", [0, 30])
def test_the_film_is_made_without_the_director(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
    awake: list[bool],
    monkeypatch: pytest.MonkeyPatch,
    moment: float,
) -> None:
    """With steps that take longer than a moment, each one wakes the agent. With quick ones it is one
    turn."""
    monkeypatch.setattr(olf_alone, "MOMENT", moment)
    client, path, home = show
    assert away(show).json() == {"budget": {"limit": 5.0, "used": 0.0, "alone": True}}
    assert threads(path) == []  # nothing waits, and no talk is there
    talk = ask(text="Make the film: go on")
    found = rest(show, talk, "The film is ready.")
    assert len(found) == 1 and not [m for m in offers(found, talk) if m["proposal"]["left"]]
    # Each offer is there with what came of it, as when the director answers.
    looked = [f"{SHOT}/kf1", *(f"{shot}/kf1" for shot in NEXT)]
    now, videos = load(path), [f"{shot}/v1" for shot in (SHOT, *NEXT)]
    for take in (*looked, *videos):
        assert now.docs[take].data["status"] == "approved"
        assert own_fields(now.docs[take].data)["approved_by"] == "Cursor Agent"
    assert [row["take"] for row in now.docs["e02"].data["cut"]] == videos
    told = texts(found, talk)
    assert "Cursor Agent approved 3 pictures." in told and "Cursor Agent approved 3 videos." in told
    # The budget paid, and the agent always knew what is left.
    assert len(paid) >= 5
    spent = client.get("/olf/threads", params={"path": path}).json()["budget"]
    assert spent == {"limit": 5.0, "used": pytest.approx(PRICE * len(paid)), "alone": True}
    first, *later = prompts(home, talk)
    assert olf_alone.AWAY in first and first.endswith("budget has $5.00 left of $5.00.")
    assert bool(later) == (moment == 0)
    assert all(olf_alone.AGAIN in one and olf_alone.AWAY not in one for one in later)
    assert all(one.count("The director's budget has") == 1 for one in (first, *later))
    # What a tool told it already does not come again.
    assert all(one.count("Result of your step from Vinci") == 1 for one in later)
    assert not any("Cursor Agent approved" in one for one in later)
    assert activity(show, talk) == ("done", "") and len(awake) == 1 + len(prompts(home, talk))


def test_only_takes_that_somebody_looked_at(show: Show, ask: Ask) -> None:  # noqa: F811
    _client, path, _home = show
    away(show)
    take = f"{SHOT}/kf1"
    good = {"tool": "approve", "takes": [take], "text": "It is good."}
    talk = ask(good, *frame(take), good)
    refused, _seen, done = said(until(show, quiet), talk)
    assert f"nobody looked at {take}: look at each one first" in refused["error"]
    # It hears what comes next, and goes on in the same turn: its last words are there.
    assert done["next"].startswith(f"Approved: {take} (vinci.olf_frame, take).\nNext in the show: ")
    assert done["next"].endswith(olf_alone.ON)
    assert load(path).docs[take].data["status"] == "approved"
    talk = ask(good)
    assert "is approved already" in said(until(show, quiet), talk)[0]["error"]


def test_the_money_ends(show: Show, ask: Ask, paid: list[str]) -> None:  # noqa: F811
    client, path, _home = show
    away(show, 1.5 * PRICE)
    talk = ask(make("e02", text="Both."), make(NEXT[0], text="The first one."))
    found = until(show, lambda t: quiet(t) and "1 picture is ready, for $0.04." in texts(t, talk))
    assert "Both." not in texts(found, talk) and len(paid) == 1
    # Now no one fits: the step waits with its price, and the report is posted.
    talk = ask(make(NEXT[1], text="The last one."))
    found = until(show, quiet)
    (waits,) = offers(found, talk)
    assert waits["proposal"]["state"] == "open" and len(paid) == 1
    (told,) = said(found, talk)
    assert told["next"].startswith("The budget has $0.02 left. The director sees it with its price")
    assert told["next"].endswith(olf_alone.STUCK)
    assert activity(show, talk) == ("needs_you", "approval")
    # A budget of nothing: only what is free.
    away(show, 0)
    assert client.get("/olf/threads", params={"path": path}).json()["budget"]["limit"] == 0


def test_the_last_words_after_more_work(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Bug fixed before release (found with a real agent): it started a step, went on with another
    one in the same turn, and wrote its report. The report was not posted, because of the first."""
    monkeypatch.setattr(olf_alone, "MOMENT", 0)
    monkeypatch.setattr("vinci_olf.plan.following", lambda *_: "")  # no other work after it
    draw, over = steps.render, threading.Event()

    def later(*args: Any, **opts: Any) -> Any:
        """The step ends after the turn that started it."""
        assert opts.get("dry_run") or over.wait(20)
        return draw(*args, **opts)

    monkeypatch.setattr(steps, "render", later)
    away(show)
    take = f"{SHOT}/kf1"
    good = {"tool": "approve", "takes": [take], "text": "It is good."}
    talk = ask(make(NEXT[0], text="The next one."), *frame(take), good)
    until(show, lambda t: any(text.startswith("[") for text in texts(t, talk)))
    over.set()
    found = rest(show, talk, "The film is ready.")
    assert texts(found, talk)[1] == "The next one."
    assert len(said(found, talk)) == 3
    # And a step alone ends the turn: its words are the answer.
    talk = ask(make(NEXT[1], text="The last one."))
    found = rest(show, talk, "The film is ready.")
    assert not [text for text in texts(found, talk) if text.startswith("[")]


def test_a_step_that_ends_while_the_agent_works(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Bug fixed before release (found in a recording with a real agent): it heard of the end only
    after its report, and wrote the report a second time."""
    monkeypatch.setattr(olf_alone, "MOMENT", 0)
    _client, _path, home = show
    away(show)
    take, slow_one = f"{SHOT}/kf1", make(NEXT[0], text="The next one.")
    talk = ask(slow_one, {"sleep": 1}, *frame(take))
    found = rest(show, talk, "1 picture is ready")
    news = json.loads(texts(found, talk)[-1])[-1]["news"]
    assert news.startswith(f"{olf_agents.MEANWHILE}\n\n{olf_alone.AGAIN}\n\nResult of your step")
    assert f"Made: {NEXT[0]}/kf1 (vinci.olf_frame, take)." in news
    assert len(prompts(home, talk)) == 1 and len(found[talk]["messages"]) == 4
    # The end of a quick step is in the answer of its own tool, one time.
    monkeypatch.setattr(olf_alone, "MOMENT", 30)
    talk = ask(make(NEXT[1], text="The last one."), {"sleep": 0.3}, *frame(take))
    found = rest(show, talk, "1 picture is ready")
    assert "news" not in texts(found, talk)[-1] and len(prompts(home, talk)) == 1


def test_the_director_stops_a_step(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    slow: None,  # noqa: F811
) -> None:
    """The agent that waits for the step hears it, and does not go on by itself."""
    client, path, home = show
    away(show)
    talk = ask(make("e02", text="Both."))
    found = until(show, lambda t: proposal.WORKING and offers(t, talk))
    body = {"path": path, "thread": talk, "message": offers(found, talk)[0]["id"], "stop": True}
    assert client.post("/olf/step", json=body).status_code == 200
    found = until(show, lambda t: quiet(t) and not proposal.WORKING)
    assert texts(found, talk)[-1] == "Stopped. 1 of 2 pictures is ready."
    assert len(prompts(home, talk)) == 1


def test_what_the_director_would_answer(show: Show, ask: Ask) -> None:  # noqa: F811
    """No question, and no proposal that waits for a price of its own."""
    away(show)
    one = {"question": "Which?", "options": [{"label": "A"}, {"label": "B"}]}
    take = {"tool": "retake", "shot": SHOT, "kind": "keyframe", "changes": {"angle": "low"}}
    talk = ask(
        {"tool": "ask", "questions": [one]}, take | {"propose": True, "text": "Lower."}, take
    )
    found = until(show, quiet)
    asked, proposed, tried = said(found, talk)
    assert "nobody answers. Choose what fits the show best" in asked["error"]
    assert "Make the new take with vinci.olf_make" in proposed["error"]
    assert tried["changes"] == {"angle": "low"}  # to look is free
    assert len(texts(found, talk)) == 2


def test_proposals_take_effect_at_once(show: Show, ask: Ask, paid: list[str]) -> None:  # noqa: F811
    client, path, home = show
    away(show)
    take = f"{SHOT}/kf1"
    good = {"tool": "approve", "takes": [take], "text": "It is good."}
    warm = {"tool": "grade", "take": take, "grade": {"warmth": 40}}
    clips = [{"clip": 0, "out": 2}]
    talk = ask(
        *frame(take),
        good,
        warm | {"propose": True, "text": "Warmer."},
        {"tool": "cut", "clips": clips, "propose": True, "text": "Shorter."},
    )
    found = until(show, quiet)
    *_, graded, shorter = said(found, talk)
    assert "error" not in shorter, shorter
    assert graded["next"] == f"The clip has this color now. {olf_alone.ON}"
    assert shorter["next"] == f"The film is changed now. {olf_alone.ON}"
    (clip,) = load(path).docs["e02"].data["cut"]
    assert clip["grade"] == {"warmth": 40} and clip["out"] == "2s"
    states = [m["proposal"]["state"] for m in offers(found, talk)]
    assert states == ["done", "in_film", "in_film"]

    # A new sound is made first, for its price: the agent waits for it.
    sound = {"kind": "music", "description": "A quiet piano", "start": 0, "duration": 2}
    new = {"tool": "cut", "audio": [sound], "propose": True, "text": "Some music."}
    talk = ask(new)
    found = until(show, quiet)
    assert texts(found, talk)[1:3] == ["Some music.", "The new sound is in the show."]
    (made,) = said(found, talk)
    assert made["next"].startswith("The new sound is in the show.\n")
    assert made["next"].endswith(olf_alone.ON) and len(prompts(home, talk)) == 1
    assert len(load(path).docs["e02"].data["audio"]) == 1 and paid == ["A quiet piano"]
    assert 0 < olf_steps.budget(home, path)["used"] < PRICE  # type: ignore[index]

    # A picture that the director gave, for the character that it shows.
    blob = png("#373")
    digest = hashlib.sha256(blob).hexdigest()
    client.post("/assets", files={"file": ("mira.png", blob, "image/png")})
    given = {"path": path, "thread": talk, "files": [{"id": digest, "name": "mira.png"}]}
    assert client.post("/olf/threads", json=given).status_code == 200
    use = {"tool": "world", "do": "picture", "entry": "char/mira", "text": "Her?"}
    ask(use | {"file": f"asset/{digest}"}, thread=talk)
    found = until(show, quiet)
    assert offers(found, talk)[-1]["proposal"]["state"] == "used", texts(found, talk)[-1]


def test_a_new_look_goes_to_the_end(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Its pictures and its shots in one go, then the agent looks at the new takes."""
    monkeypatch.setattr(olf_alone, "MOMENT", 0)
    _client, path, home = show
    away(show)
    look = {"tool": "recast", "entry": "char/mira", "changes": {"description": "Red hair."}}
    talk = ask(look | {"propose": True, "text": "Red hair."})
    found = rest(show, talk, "The film is ready.")
    assert texts(found, talk)[1:3] == ["Red hair.", "1 of 1 shot has the new look."]
    assert f"Made: {SHOT}/kf2 (vinci.olf_frame, take)." in prompts(home, talk)[1]
    approved = offers(found, talk)[2]["proposal"]  # after the first pictures of the other shots
    assert approved["kind"] == "approve" and f"{SHOT}/kf2" in approved["made"]
    used = olf_steps.budget(home, path)["used"]  # type: ignore[index]
    assert used == pytest.approx(PRICE * len(paid))


def test_what_is_not_made_costs_nothing(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _client, path, home = show
    away(show)

    def broken(*_args: Any, **_opts: Any) -> Any:
        raise OlfError(f"the model said no to {path}")

    monkeypatch.setattr("vinci_olf.recast._run", broken)
    look = {"tool": "recast", "entry": "char/mira", "changes": {"description": "Red hair."}}
    talk = ask(look | {"propose": True, "text": "Red hair."})
    monkeypatch.setattr("vinci_olf.plan.following", lambda *_: "")  # no other work after it
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    ended = found[talk]["messages"][2]
    assert ended["text"] == "The new look was not made. The model said no to the show."
    assert ended["event"] == "failed" and paid == []
    assert olf_steps.budget(home, path)["used"] == 0  # type: ignore[index]


# --- threads ---


def test_threads_start_at_once_and_tell_the_talk(show: Show, ask: Ask) -> None:  # noqa: F811
    _client, path, home = show
    away(show)
    rows = [
        {"title": "The gate", "text": "Make the gate scene: go on.", "of": ["e02/s03"]},
        {"title": "The music", "text": "A quiet piano.", "of": []},
    ]
    talk = ask(propose(*rows), text="Two at once")
    # Not the last message: the agent of the talk read it, and answered.
    found = until(show, lambda t: quiet(t) and "All 2 threads have ended." in texts(t, talk)[:-1])
    assert len(found) == 3
    one, two = (key for key in sorted(found, key=lambda k: found[k]["created"]) if key != talk)
    assert "This scene is ready." in texts(found, one)[-1]  # with its videos, in the film
    assert len(load(path).docs["e02"].data["cut"]) == 3
    assert texts(found, talk)[:4] == [
        texts(found, talk)[0],
        "At once?",
        "Started 2 threads.",
        "All 2 threads have ended.",
    ]
    told = prompts(home, talk)[-1]
    assert f"Started: The gate in {one}, The music in {two}." in told
    assert "\nThe gate ended. Its last words:\n> This scene is ready.\n" in told
    assert "\nThe music ended. Its last words:\n> " in told
    assert offers(found, talk)[0]["proposal"]["state"] == "done"
    assert not olf_alone.PARTIES and not olf_alone.WAKING
    # Each of them read the rules once.
    assert all(olf_alone.AWAY in prompts(home, key)[0] for key in (one, two))


def test_a_thread_that_is_stopped_ends_too(show: Show, ask: Ask) -> None:  # noqa: F811
    client, path, home = show
    away(show)
    hold = {"title": "The gate", "text": 'Hold it.\n!{"hold": true}', "of": []}
    talk = ask(propose(hold))
    found = until(show, lambda t: len(t) == 2)
    (one,) = [key for key in found if key != talk]
    until(show, lambda t: (t[one]["turn"] or {}).get("state") == "working")
    client.post("/olf/threads/agent", json={"path": path, "thread": one, "stop": True})
    until(show, lambda t: quiet(t) and "The thread has ended." in texts(t, talk)[:-1])
    assert "\nThe gate was stopped by the director.\n" in prompts(home, talk)[-1]


# --- the press, and the way back ---


def test_the_press_while_threads_wait(show: Show, ask: Ask, paid: list[str]) -> None:  # noqa: F811
    client, path, home = show
    other, over = ask(text="Is it warm?"), ask(make(SHOT))
    parts = [{"title": one, "text": "Make it: go on.", "of": [one]} for one in NEXT]
    talk = ask(propose(*parts))
    (offered,) = offers(until(show, quiet), talk)
    body = {"path": path, "thread": talk, "message": offered["id"]}
    assert client.post("/olf/step", json=body).status_code == 200
    found = until(show, lambda t: quiet(t) and len(t) == 5)
    settle(path, over, True)
    first, second = offers(found, talk)[0]["proposal"]["made"].values()
    assert activity(show, first) == activity(show, second) == ("needs_you", "approval")
    assert paid == []

    assert away(show, thread=first, agent="cursor_agent").status_code == 200
    # Both threads that wait for the director go on, and then the talk that proposed them.
    found = rest(show, talk, "The film is ready.")
    for one in (first, second):
        # The press says yes to what they offered, so nobody offers it once more.
        assert texts(found, one)[2:4] == [
            "Go on without me. Spend up to $5.00 on this project.",
            "1 picture is ready, for $0.04.",
        ]
        assert texts(found, one)[-1] == "This scene is ready."
    assert texts(found, talk)[2:4] == ["Started 2 threads.", "All 2 threads have ended."]
    assert olf_alone.AWAY in prompts(home, first)[1] and olf_alone.AWAY in prompts(home, talk)[1]
    assert not olf_alone.PARTIES
    assert len(load(path).docs["e02"].data["cut"]) == 3
    # The others stay as they are.
    assert len(texts(found, other)) == 2 and found[over]["settled_at"]
    # In a talk where nothing waits, the press itself is the note.
    away(show, 0, thread=other)
    found = rest(show, other, "The film is ready.")
    assert texts(found, other)[2] == "Go on without me. Spend nothing."

    # Back again: the agent offers, and asks.
    assert client.put("/olf/budget", json={"path": path}).json() == {"budget": None}
    ask(make(SHOT), thread=talk)
    found = until(show, quiet)
    assert offers(found, talk)[-1]["proposal"]["state"] == "open"
    assert olf_alone.BACK in prompts(home, talk)[-1]
    ask({"quiet": True}, thread=talk)
    until(show, quiet)
    assert "Vinci: the director" not in prompts(home, talk)[-1]


def test_the_computer_is_awake_from_the_press_on(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
    slow: None,  # noqa: F811
    awake: list[bool],
) -> None:
    """The press can start a long render, and no agent works before its end."""
    talk = ask(make("e02", text="Both."))
    until(show, quiet)
    assert awake == []
    away(show, thread=talk)
    assert proposal.WORKING and not any(one.busy for one in olf_agents._TURNS.values())
    assert awake == [True]
    rest(show, talk, "The film is ready.")


def test_the_press_is_a_yes_to_the_threads_too(show: Show, ask: Ask) -> None:  # noqa: F811
    talk = ask(propose({"title": "The gate", "text": "Go on.", "of": ["e02/s03"]}))
    until(show, quiet)
    away(show, thread=talk, sends=True)  # words of the director come next: they are the press
    assert len(until(show, quiet)[talk]["messages"]) == 2
    away(show, thread=talk)
    found = rest(show, talk, "The film is ready.")
    assert texts(found, talk)[2:5] == [
        "Go on without me. Spend up to $5.00 on this project.",
        "Started 1 thread.",
        "The thread has ended.",
    ]


def test_the_press_where_no_agent_worked(show: Show, ask: Ask, tmp_path: Path) -> None:  # noqa: F811
    _client, path, _home = show
    talk = post(load(path), by=ME, text="A note to myself")["thread"]
    away(show, thread=talk)  # and none is chosen: it stays a note
    assert len(until(show, quiet)[talk]["messages"]) == 1
    (tmp_path / "fakes" / "cursor-agent").rename(tmp_path / "gone")
    refused = away(show, thread=talk, agent="cursor_agent")
    assert refused.status_code == 400 and "is not installed" in refused.text
    (tmp_path / "gone").rename(tmp_path / "fakes" / "cursor-agent")
    assert away(show, thread=talk, agent="cursor_agent").status_code == 200
    assert until(show, lambda t: quiet(t) and len(t[talk]["messages"]) > 3)


def test_a_new_show_starts_without_the_director(show: Show, ask: Ask) -> None:  # noqa: F811
    client, _path, home = show
    body = {"agent": "cursor_agent", "text": "Make a short film, with no questions", "limit": 3}
    made = client.post("/olf/start", json=body | {"alone": True}).json()
    root = made["path"]  # noqa: F811
    now = client.get("/olf/threads", params={"path": root}).json()
    assert now["budget"] == {"limit": 3.0, "used": 0.0, "alone": True}
    for _ in range(200):
        rows = client.get("/olf/threads", params={"path": root}).json()
        if not rows["turns"] and len(rows["threads"][0]["messages"]) > 1:
            break
        time.sleep(0.05)
    (prompt, *_) = prompts(home, made["thread"])
    assert olf_alone.AWAY in prompt and olf_agents.START in prompt
    plain = client.post("/olf/start", json=body | {"text": "Another one"}).json()["path"]
    assert olf_steps.budget(home, plain) == {"limit": 3.0, "used": 0.0}


def test_no_agent_sends_the_director_away(show: Show, note: Any) -> None:  # noqa: F811
    client, path, home = show
    talk = note("slow, please")
    turn = next(turn for turn in olf_agents._TURNS.values() if turn.thread == talk)
    headers = {"authorization": f"Bearer {turn.token}"}
    body = {"path": path, "limit": 9, "alone": True}
    assert client.put("/olf/budget", json=body, headers=headers).status_code == 401
    assert olf_steps.budget(home, path) is None
    client.post("/olf/threads/agent", json={"path": path, "thread": talk, "stop": True})


# --- the computer ---


def test_the_computer_stays_awake(monkeypatch: pytest.MonkeyPatch) -> None:
    held: list[str] = []

    class Hold:
        def __enter__(self) -> None:
            held.append("awake")

        def __exit__(self, *_: Any) -> None:
            held.append("can sleep")

    monkeypatch.setattr(olf_alone, "_held", Hold)
    monkeypatch.setattr(olf_alone, "PAUSE", 0.05)
    works = olf_agents.Turn("show", "th-1", "cursor_agent", state="working")
    monkeypatch.setattr(olf_agents, "_TURNS", {works.key: works})
    for _ in range(3):  # each agent that starts says it
        stay_awake()
    time.sleep(0.3)
    assert held == ["awake"]
    works.state = "failed"
    for _ in range(100):
        if len(held) == 2:
            break
        time.sleep(0.02)
    assert held == ["awake", "can sleep"]
    with olf_alone._AWAKE:  # and the next one can hold it again
        pass


def test_the_command_that_holds_it_ends(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """``caffeinate`` or ``systemd-inhibit``: it runs while the work does, and not after it."""
    log = tmp_path / "ran"
    for name in ("caffeinate", "systemd-inhibit"):
        fake = tmp_path / name
        fake.write_text(f'#!/bin/sh\necho "$0 $@" > "{log}"\nexec sleep 60\n')
        fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}:/bin:/usr/bin")
    before = threading.active_count()
    with olf_alone._held():
        for _ in range(100):
            if log.exists() and log.read_text():
                break
            time.sleep(0.02)
        assert log.read_text().split()[0].endswith(("caffeinate", "systemd-inhibit"))
    assert threading.active_count() <= before  # one of an earlier test can end meanwhile
    monkeypatch.setenv("PATH", str(tmp_path / "none"))
    with olf_alone._held():  # a computer that has neither can go to sleep: the work goes on
        pass


def test_the_file_of_the_budgets(show: Show) -> None:  # noqa: F811
    """It is on this computer, and an older version reads it as a budget."""
    _client, path, home = show
    away(show, 2)
    assert json.loads((home / "agents/budgets.json").read_text()) == {
        path: {"limit": 2.0, "used": 0.0, "alone": True}
    }
    (home / "agents/budgets.json").write_text(json.dumps({path: ["broken"]}))
    assert olf_steps.budget(home, path) is None
    assert read(next((Path(path) / "bible").glob("show.*")))  # and nothing of it is in the show
