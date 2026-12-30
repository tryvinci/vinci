"""The steps that an agent offers in its thread (``vinci_olf.steps``, ``vinci_daemon.olf_steps``): it
makes pictures, videos and voices, asks for approvals, or proposes threads, and the director answers
with a press. They take the place of the one button of a plan."""

from __future__ import annotations

import json
import re
import shutil
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from vinci_core.catalog import Catalog
from vinci_daemon import olf_agents, olf_steps
from vinci_mcp.server import TOOL_NAMES
from vinci_olf import OlfError, load, proposal, stale, steps
from vinci_olf.author import set_shot
from vinci_olf.cut import takes
from vinci_olf.edit import set_take
from vinci_olf.project import read
from vinci_olf.threads import brings, folder, post, settle, threads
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

    def run(kind: Any, of: Any = None, by: dict[str, str] = AGENT, **more: Any) -> dict[str, Any]:
        said = {"text": "Shall I?", "by": by, "thread": thread, **more}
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
    asked = (step["makes"], step["left"], engine, step.get("changes"), step.get("model", ""))
    costs = steps.price(load(root), *asked)
    work = {} if work is None else work
    made, failed = steps.make(root, newest(root)["id"], step, costs["each"], work, engine)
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
    line = {"node": "pictures", "model": "mock:png:v1", "label": "Mock PNG", "count": 1}
    assert sent["price"]["plan"] == [line | {"amount": PRICE}] and sent["cannot"] == {}
    assert sent["message"]["text"] == "Shall I?" and stands(root) == ("open", {}, ["char/mira"])
    assert paid == []  # an offer makes nothing
    assert press(root, engine) == "1 picture is ready, for $0.04."
    assert stands(root) == ("done", {"char/mira": "sheet.png"}, [])

    assert coming() == "offer the first pictures of the shots of e01 (vinci.olf_make)"
    sent = offer("pictures", ["e01"])
    assert sent["price"]["plan"] == [line | {"amount": pytest.approx(4 * PRICE), "count": 4}]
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
    assert coming() == "" == steps.following(load(root), [SHOTS[0]])  # nor in a talk about a shot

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


def test_a_shot_that_does_not_start_from_its_picture_is_in_the_step(
    root: Path,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
) -> None:
    """Regression (since 0.7.0, found with a real agent, COREPRODUC-1090): a step for the videos of
    an episode left such a shot out and did not say it, and ``following`` said nothing was left."""
    scene, line = root / "episodes/e01/scenes/s02.yaml", "control: {first_frame: keyframe}\n"
    before = scene.read_text(encoding="utf-8")
    assert before.count(line) == 1
    scene.write_text(before.replace(line, ""), encoding="utf-8")
    offer("pictures", ["char/mira"])
    press(root, engine)
    offer("pictures", ["e01"])
    press(root, engine)
    steps.approve(root, [f"{shot}/kf1" for shot in SHOTS])
    assert list(offer("videos", ["e01"])["message"]["proposal"]["of"]) == SHOTS
    offer("videos", ["e01/s01"])
    press(root, engine)
    steps.approve(root, [f"{shot}/v1" for shot in SHOTS[:3]])
    assert steps.following(load(root)) == "offer the videos of e01 (vinci.olf_make)"
    assert list(offer("videos", ["e01"])["message"]["proposal"]["of"]) == SHOTS[3:]
    press(root, engine)
    steps.approve(root, [f"{SHOTS[3]}/v1"])
    assert steps.following(load(root)) == ""


def words(root: Path, shot: str) -> str:  # noqa: F811
    """What happens in a shot, as its file says it."""
    return str(load(root).docs[shot].data["description"])


def test_other_directions_for_some_shots(
    root: Path,  # noqa: F811
    thread: str,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
) -> None:
    """Two pictures have a fault, and a third shot has none yet: one question with one price
    (COREPRODUC-1061)."""
    one, two, three, _ = SHOTS
    offer("pictures", [one, two])
    press(root, engine)
    old, said = words(root, one), "She walks beside the wall, not on top of it."
    new = {one: {"description": said}, two: {"framing": "close_up"}}
    sent = offer("pictures", [three], changes=new)
    row = sent["message"]["proposal"]
    assert row["of"] == {one: f"{one}/kf1", two: f"{two}/kf1", three: ""}
    assert list(row["changes"]) == [one, two]
    assert row["changes"][one] == {"changes": new[one], "before": {"description": old}}
    assert sent["price"]["total"] == pytest.approx(3 * PRICE)
    assert words(root, one) == old  # an offer changes no shot
    assert press(root, engine) == "3 pictures are ready, for $0.12."
    made = {one: f"{one}/kf2", two: f"{two}/kf2", three: f"{three}/kf1"}
    assert stands(root) == ("done", made, [])
    now = load(root)
    assert words(root, one) == said and now.docs[two].data["camera"]["framing"] == "close_up"
    assert not any(stale(now, take) for take in made.values())
    assert said in now.docs[f"{one}/kf2"].data["provenance"]["prompt"]

    # A video starts from its approved picture. Another framing needs a new one: the price has both.
    steps.approve(root, list(made.values()))
    offer("videos", [one])
    press(root, engine)
    slower, closer = {"move": "push_in", "ease": "in"}, {"framing": "close_up"}
    sent = offer("videos", changes={one: slower | closer})
    assert sent["message"]["proposal"]["changes"][one]["new_keyframe"] is True
    assert sent["price"]["total"] == pytest.approx(2 * PRICE)
    assert press(root, engine) == "1 video is ready, for $0.08."
    assert load(root).docs[f"{one}/v2"].data["inputs"]["first_frame"] == f"{one}/kf3"
    sent = offer("videos", changes={one: {"move": "pull_out"}})
    assert "new_keyframe" not in sent["message"]["proposal"]["changes"][one]
    assert sent["price"]["total"] == pytest.approx(PRICE)


@pytest.fixture
def models(paid: list[str], monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    """More picture models, as a real provider has them: one for words, and one for pictures. The
    fake provider makes the picture of each with its own model."""
    real, by_id = Engine.catalog, Catalog.by_id
    rows = {"Fine": (0.14, ["t2i"]), "Fine Edit": (0.14, ["i2i"]), "Fine Edit 4K": (0.24, ["i2i"])}
    rows |= {"Bold 4K": (0.3, ["i2i"]), "Bold V3.0 Image To Image": (0.5, ["i2i"])}

    def more(self: Any) -> Any:
        found = real(self)
        (png,) = [m for m in found.models if m.id == "mock:png:v1"]
        for name, (amount, does) in rows.items():
            own = {"id": f"mock:{name.lower().replace(' ', '-')}:v1", "display_name": name}
            own |= {"capabilities": does, "pricing": png.pricing.model_dump() | {"amount": amount}}
            found.models.append(type(png).model_validate(png.model_dump() | own))
        return found

    def known(self: Any, name: str) -> Any:
        mine = any(m.id == name for m in self.models)
        return by_id(self, name if mine else re.sub("^mock:(fine|bold).*", "mock:png:v1", name))

    monkeypatch.setattr(Engine, "catalog", more)
    monkeypatch.setattr(Catalog, "by_id", known)


def test_the_model_that_the_director_names(
    root: Path,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
    models: None,
) -> None:
    """The director wants another model than the cheapest one (COREPRODUC-1064)."""
    one, two, three, _ = SHOTS
    offer("pictures", ["char/mira"], model="fine")
    assert newest(root)["proposal"]["model"] == "fine"
    assert press(root, engine) == "1 picture is ready, for $0.14."

    # One name is good for each shot: this one has a sheet to draw from, so its model edits.
    sent = offer("pictures", [one], model="  Fine ")
    (line,) = sent["price"]["plan"]
    assert (line["model"], line["label"]) == ("mock:fine-edit:v1", "Fine Edit")
    assert press(root, engine) == "1 picture is ready, for $0.14."
    made = load(root).docs[f"{one}/kf1"].data["provenance"]
    assert made["model"] == "mock:fine-edit:v1"

    # The next picture of a shot has the model of the last one, until the director names another.
    new = {one: {"description": "A door."}}
    assert offer("pictures", changes=new)["price"]["total"] == pytest.approx(0.14)
    assert offer("pictures", changes=new, model="fine 4k")["price"]["total"] == pytest.approx(0.24)
    assert offer("pictures", changes=new, model="Bold 3")["price"]["total"] == pytest.approx(0.5)
    assert offer("pictures", changes=new, model="mock:png:v1")["price"]["total"] == PRICE
    assert "model" not in offer("pictures", [two])["message"]["proposal"]  # the routing picks
    assert press(root, engine) == "1 picture is ready, for $0.04."

    # A name that is not clear: the names and the prices, and no message in the talk.
    before = threads(root)
    rows = r"Mock PNG \(\$0.04\), Fine Edit \(\$0.14\), Fine Edit 4K \(\$0.24\), Bold 4K"
    for name in ("Kling", "?"):
        with pytest.raises(OlfError, match=rf"no model .* called '{re.escape(name)}'.*{rows}"):
            offer("pictures", [two, three], model=name)
    with pytest.raises(OlfError, match="more than one model .*there are: Fine Edit 4K .*, Bold 4K"):
        offer("pictures", [three], model="4K")
    with pytest.raises(OlfError, match="model is 90 characters long: at most 80"):
        offer("pictures", [two], model="x" * 90)
    assert threads(root) == before


def test_a_free_camera_move(
    root: Path,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
    paid: list[str],  # noqa: F811
) -> None:
    """A video with no video model: the camera moves over the approved picture (COREPRODUC-1064)."""
    one = SHOTS[0]
    offer("pictures", [one])
    press(root, engine)
    steps.approve(root, [f"{one}/kf1"])
    ran = len(paid)
    slow = {"render": "engine", "move": "push_in", "amount": 1.2}
    sent = offer("videos", changes={one: slow}, model="Mock MP4")  # no model has a part in it
    free = {"node": "videos", "model": "local:ffmpeg:v1", "label": "Camera move"}
    assert sent["price"]["plan"] == [free | {"amount": 0.0, "count": 1}]
    assert sent["message"]["proposal"]["changes"][one]["before"]["render"] is None
    assert press(root, engine) == "1 video is ready."
    now = load(root)
    assert now.docs[one].data["camera"]["render"] == "engine" and len(paid) == ran
    assert not stale(now, f"{one}/v1")
    # Back to a video model, and a move that a still picture cannot do.
    sent = offer("videos", changes={one: {"render": "model"}})
    assert sent["price"]["total"] == PRICE
    with pytest.raises(OlfError, match="the engine cannot make a dolly move"):
        offer("videos", changes={one: {"move": "dolly"}})
    with pytest.raises(OlfError, match="render cannot change for a new keyframe"):
        offer("pictures", changes={one: {"render": "engine"}})


def test_directions_that_changed_since_the_offer(
    root: Path,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
) -> None:
    one, two = SHOTS[:2]
    offer("pictures", changes={one: {"description": "A door."}, two: {"description": "A key."}})
    set_shot(load(root), two, description="The person wrote this.")
    text = press(root, engine)
    assert text == "1 picture is ready, for $0.04."  # the price leaves out the other one
    assert (words(root, one), words(root, two)) == ("A door.", "The person wrote this.")
    step = newest(root)["proposal"]
    costs = steps.price(load(root), "keyframe", step["left"], engine, step["changes"])
    assert costs["cannot"] == {two: "its directions changed after this offer: ask for a new one"}
    # The person writes while the step is at work: their words stay, and this one is not made.
    offer("pictures", changes={one: {"description": "A gate."}})
    step = newest(root)["proposal"]
    set_shot(load(root), one, description="No gate here.")
    made, failed = steps.make(root, "m-1", step, {one: PRICE}, {}, engine)
    assert made == [] and "changed after this offer" in failed[one]
    assert words(root, one) == "No gate here." and len(takes(load(root), one, "keyframe")) == 1


@pytest.mark.parametrize(
    ("kind", "changes", "says"),
    [
        ("pictures", ["e01/s01/sh010"], "changes: give the new directions of each shot by its ID"),
        ("pictures", {"char/mira": {"description": "x"}}, "for another look .* vinci.olf_recast"),
        ("pictures", {"e01/s01/sh010": {}}, "changes of e01/s01/sh010: give the directions"),
        ("pictures", {"e01/s01/sh010": {"color": "red"}}, "sh010: color cannot change"),
        (
            "pictures",
            {"e01/s01/sh010": {"framing": "huge"}},
            "changes of e01/s01/sh010: camera.framing",
        ),
        (
            "pictures",
            {"e01/s01/sh010": {"description": None}},
            "sh010: it has these directions now",
        ),
        ("videos", {"e01/s01/sh010": {"move": "push_in"}}, "it has no picture: offer that first"),
    ],
)
def test_directions_that_cannot_be(
    root: Path,  # noqa: F811
    offer: Offer,
    kind: str,
    changes: Any,
    says: str,
) -> None:
    if isinstance(changes, dict) and changes.get(SHOTS[0], {}).get("description", "") is None:
        changes = {SHOTS[0]: {"description": words(root, SHOTS[0])}}  # the words of now
    before = threads(root)
    with pytest.raises(OlfError, match=f"(?i){says}"):
        offer(kind, changes=changes)
    assert threads(root) == before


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


WORDS = {"changes": {"description": "A door."}, "before": {"description": "A gate."}}
CHANGED = {"kind": "make", "makes": "video", "of": {"e01/s01/sh010": ""}}


@pytest.mark.parametrize(
    "row",
    [
        {"kind": "make", "makes": "film", "of": {"e01/s01/sh010": ""}},
        {"kind": "make", "makes": "video", "of": {}},
        {"kind": "make", "makes": "video", "of": {"char/mira": ""}},
        {"kind": "make", "makes": "picture", "of": {"../x": ""}},
        {"kind": "make", "makes": "video", "of": {"e01/s01/sh010": 3}},
        CHANGED | {"changes": {"e01/s01/sh020": WORDS}},
        CHANGED | {"changes": {"e01/s01/sh010": {"changes": {}, "before": {}}}},
        CHANGED | {"changes": {"e01/s01/sh010": WORDS | {"before": {}}}},
        CHANGED | {"makes": "picture", "of": {"char/mira": ""}, "changes": {"char/mira": WORDS}},
        {"kind": "approve", "takes": []},
        {"kind": "approve", "takes": ["e01/s01/sh010"]},
        {"kind": "start", "threads": []},
        {"kind": "start", "threads": [{"title": "A", "text": "", "of": []}]},
        {"kind": "start", "threads": [{"title": "A", "text": "B", "of": ["../x"]}]},
        {"kind": "start", "threads": [{"title": "A", "text": "B", "of": ["style"]}]},
    ],
)
def test_a_damaged_step(root: Path, thread: str, row: dict[str, Any]) -> None:  # noqa: F811
    assert not proposal.whole(row)
    with pytest.raises(OlfError):
        post(load(root), by=AGENT, thread=thread, text="x", proposal=row)
    assert len(threads(root)[0]["messages"]) == 1


def scene(n: int, *of: str, **more: Any) -> dict[str, Any]:
    """A proposed thread for one scene."""
    text = f"Make scene {n}: the pictures, then the videos."
    return {"title": f"Scene {n}", "text": text, "of": list(of or (f"e01/s{n:02d}",))} | more


def test_threads_side_by_side(
    root: Path,  # noqa: F811
    thread: str,  # noqa: F811
    offer: Offer,
    engine: Engine,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """COREPRODUC-1060: the talk proposes a thread for each part, and each one goes on by itself."""

    def coming(*of: str) -> str:
        return steps.following(load(root), of)

    offer("pictures", ["char/mira"])
    assert coming("e01/s01") == "offer the pictures of char/mira (vinci.olf_make)"
    assert coming("e01/s02").startswith("offer the first pictures")  # she is not in it
    press(root, engine)
    small = "offer the first pictures of the shots of e01 (vinci.olf_make)"
    assert coming() == small  # four shots: one thread makes them well
    monkeypatch.setattr(steps, "SMALL", 3)
    split = "propose a thread for each of e01/s01, e01/s02 (vinci.olf_propose), so that they go on "
    assert coming() == f"{split}at the same time"

    said = {"text": "Two at once?", "by": AGENT, "thread": thread}
    given = [scene(1), scene(2), {"title": "  The\n music ", "text": " A quiet piano. "}]
    sent = steps.propose(load(root), given=given, **said)
    rows = sent["message"]["proposal"]["threads"]
    assert rows[2] == {"title": "The music", "text": "A quiet piano.", "of": []}
    assert stands(root) == ("open", {}, ["0", "1", "2"])
    # About what it still costs: a picture and a video for each shot, and nothing for another task.
    about = [steps.estimate(load(root), one["of"], engine) for one in rows]
    assert about == [pytest.approx(6 * PRICE), pytest.approx(2 * PRICE), None]
    assert steps.estimate(load(root), ["char/mira"], engine) == 0  # it has its picture

    p = load(root)
    two = post(p, by=ME, text=rows[1]["text"], title="Scene 2", of=rows[1]["of"])["thread"]
    end = {"by": ME, "thread": thread, "text": "Started Scene 2.", "event": "done"}
    post(p, answers=sent["message"]["id"], started=["", two, ""], **end)
    found = {row["id"]: row for row in threads(root)}
    talk = next(
        m for m in found[thread]["messages"] if m.get("proposal", {}).get("kind") == "start"
    )
    state = talk["proposal"]
    assert (state["state"], state["made"], state["left"]) == ("done", {"1": two}, ["0", "2"])
    assert (found[two]["title"], found[two]["of"]) == ("Scene 2", ["e01/s02"])
    assert (brings(found[two]), brings(found[thread])) == (["e01/s02"], [])
    # The talk leaves that part to its thread, and brings the rest on.
    assert coming() == "offer the first pictures of the shots of e01/s01 (vinci.olf_make)"
    assert coming("e01/s02") == "offer the first pictures of the shots of e01/s02 (vinci.olf_make)"
    one = post(p, by=ME, text="The other one", title="Scene 1", of=["e01/s01"])["thread"]
    assert coming().startswith("leave e01/s01 to ") and coming().endswith("bring them to the end")
    settle(root, one, True)
    assert "of e01/s01" in coming()  # nobody makes it now


@pytest.mark.parametrize(
    ("given", "says"),
    [
        (None, "give one or more threads"),
        ([], "give one or more threads"),
        (["Scene 1"], "give one or more threads"),
        ([scene(1, title=" ")], "thread 1: title needs 1 to 60 characters"),
        ([scene(1, of=[]), scene(2, text="")], "thread 2: text needs 1 to 4000 characters"),
        ([scene(1, title="x" * 61)], "thread 1: title needs"),
        ([scene(1, of="e01")], "thread 1: of is a list of IDs"),
        ([scene(1, "e01/s09")], "thread 1: no e01/s09 in this show"),
        ([scene(1, "style")], "thread 1: no style in this show"),
    ],
)
def test_threads_that_cannot_be(root: Path, thread: str, given: Any, says: str) -> None:  # noqa: F811
    with pytest.raises(OlfError, match=says):
        steps.propose(load(root), given=given, text="Shall I?", by=AGENT, thread=thread)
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
    # A thread about one shot brings that shot to its end, and leaves the others.
    assert prompts(show[2], talk)[1] == (
        "Result of your step from Vinci:\n> Approved 1 picture.\n\n"
        f"Approved: {take} (vinci.olf_frame, take).\n"
        f"Next in this part: offer the videos of {SHOT} (vinci.olf_make)."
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


def test_a_budget_pays_for_a_new_take_and_a_new_look(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    paid: list[str],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An agent proposes with ``vinci.olf_retake`` and ``vinci.olf_recast``: with no budget each one
    asks (COREPRODUC-1061)."""
    client, path, home = show
    said = {"propose": True, "text": "Closer, and lower."}
    take = {"tool": "retake", "shot": SHOT, "kind": "keyframe", **said}
    talk = ask(take | {"changes": {"angle": "low"}})
    (offered,) = offers(until(show, quiet), talk)
    assert offered["proposal"]["state"] == "open" and paid == []

    client.put("/olf/budget", json={"path": path, "limit": 0.15})
    ask(take | {"changes": {"angle": "high"}}, thread=talk)
    ready = lambda t: quiet(t) and offers(t, talk)[-1]["proposal"]["state"] == "ready"  # noqa: E731
    found = until(show, ready)
    assert offers(found, talk)[-1]["proposal"]["new_take"] == f"{SHOT}/kf2" and len(paid) == 1
    assert olf_steps.budget(home, path) == {"limit": 0.15, "used": pytest.approx(PRICE)}
    assert load(path).docs[f"{SHOT}/kf2"].data["status"] == "draft"  # it approves nothing

    # A new look: only her two pictures. The director sees them, then decides about the shots.
    look = {"tool": "recast", "entry": "char/mira", "changes": {"description": "Red hair."}}
    talk = ask(look | said)
    drawn = lambda t: quiet(t) and offers(t, talk)[-1]["proposal"]["state"] == "drawn"  # noqa: E731
    found = until(show, drawn)
    assert offers(found, talk)[-1]["proposal"]["renders"] == [] and len(paid) == 3
    assert olf_steps.budget(home, path) == {"limit": 0.15, "used": pytest.approx(3 * PRICE)}

    # The next one does not fit, and one that is not made gives its money back.
    talk = ask(take | {"changes": {"angle": "low"}})
    assert offers(until(show, quiet), talk)[-1]["proposal"]["state"] == "open"
    monkeypatch.setattr("vinci_olf.retake.render", broken_render)
    client.put("/olf/budget", json={"path": path, "limit": 5})
    talk = ask(take | {"changes": {"angle": "overhead"}})
    until(show, lambda t: quiet(t) and olf_steps.budget(home, path) == {"limit": 5, "used": 0})
    assert len(paid) == 3


def test_a_new_take_that_costs_nothing(show: Show, ask: Ask) -> None:  # noqa: F811
    """Regression (since 0.7.0, 1 of 3 tests with a real agent, 0 reports, COREPRODUC-1069): the card
    waited for a press, but a step of ``vinci.olf_make`` that costs nothing starts by itself."""
    _client, path, _home = show
    said = {"propose": True, "text": "Closer, and lower."}
    talk = ask(
        {"tool": "retake", "shot": SHOT, "kind": "keyframe", "changes": {"angle": "low"}} | said
    )
    state = lambda t: offers(t, talk)[-1]["proposal"]["state"]  # noqa: E731
    until(show, lambda t: quiet(t) and state(t) == "ready")
    # The director still chooses between the two.
    assert load(path).docs[f"{SHOT}/kf2"].data["status"] == "draft"


def broken_render(p: Any, shot: str, **opts: Any) -> Any:
    """The model says no."""
    if opts.get("dry_run"):
        return steps.render(p, shot, **opts)
    raise OlfError("the model said no")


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


def propose(*rows: dict[str, Any]) -> dict[str, Any]:
    """The agent's call: threads for the two scenes, and one more task."""
    music = {"title": "The music", "text": "A quiet piano. !quiet", "of": []}
    first = {"title": "The gate", "text": "Make the gate scene.", "of": ["e02/s03"]}
    return {"tool": "propose", "threads": list(rows or (first, music)), "text": "At once?"}


def test_the_director_starts_threads(show: Show, ask: Ask, paid: list[str]) -> None:  # noqa: F811
    """COREPRODUC-1060: the agent proposes, the director starts, and each thread is a talk of its
    own with an agent like the one that proposed it."""
    client, path, home = show
    talk = ask(propose())
    found = until(show, quiet)
    (offered,) = offers(found, talk)
    assert len(found) == 1 and offered["proposal"]["state"] == "open"
    assert activity(show, talk) == ("needs_you", "approval")
    about = answer(show, talk, offered["id"], dry_run=True).json()["about"]
    assert about[0] == pytest.approx(5 * PRICE) and about[1] is None  # one shot has a picture
    assert "choose one thread" in answer(show, talk, offered["id"], threads=[]).text
    assert "choose one thread" in answer(show, talk, offered["id"], threads=[7]).text

    assert answer(show, talk, offered["id"], threads=[0]).json() == {}
    assert answer(show, talk, offered["id"]).status_code == 409  # the press came twice
    found = until(show, lambda t: quiet(t) and len(t) == 2)
    ended = found[talk]["messages"][-1]
    (new,) = [key for key in found if key != talk]
    assert (ended["text"], ended["started"]) == ("Started 1 thread.", [new, ""])
    assert ended["answers"] == offered["id"] and len(found[talk]["messages"]) == 3  # no agent woke
    row = found[new]
    assert (row["title"], row["of"], row["episode"]) == ("The gate", ["e02/s03"], "")
    assert "started_by" not in row  # the director did
    first, said = row["messages"][:2]
    assert (first["by"]["role"], first["text"]) == ("director", "Make the gate scene.")
    assert said["by"]["name"] == "Cursor Agent" and paid == []
    (prompt,) = prompts(home, new)
    assert olf_agents.ABOUT_PART.format(of="e02/s03") in prompt
    assert prompt.endswith("Director: Make the gate scene.")
    assert activity(show, talk) == ("done", "")
    # The talk hears it with the next note: what works now, and what the director left out.
    ask({"quiet": True}, thread=talk, text="Go on")
    until(show, quiet)
    told = prompts(home, talk)[-1]
    assert f"Started: The gate in {new}.\nNot started: The music.\n" in told
    assert f"leave e02/s03 to {new}" in told
    # The thread brings its part on, step by step.
    ask(make("e02/s03"), thread=new)
    (one,) = offers(until(show, quiet), new)
    total = answer(show, new, one["id"], dry_run=True).json()["total"]
    assert answer(show, new, one["id"], max_total=total).status_code == 200
    until(show, lambda t: quiet(t) and "Next in this part: " in prompts(home, new)[-1])


def test_all_threads_or_none(show: Show, ask: Ask, tmp_path: Path) -> None:  # noqa: F811
    client, path, home = show
    talk = ask(propose())
    (offered,) = offers(until(show, quiet), talk)
    assert answer(show, talk, offered["id"], decline=True).json() == {}
    found = until(show, lambda t: quiet(t) and len(t[talk]["messages"]) == 4)
    assert len(found) == 1 and offers(found, talk)[0]["proposal"]["state"] == "over"
    assert "Not started: The gate, The music." in prompts(home, talk)[-1]
    ask(propose(), thread=talk)
    again = offers(until(show, quiet), talk)[-1]
    settle(path, talk, True)
    assert "this talk is settled" in answer(show, talk, again["id"]).text
    settle(path, talk, False)
    (tmp_path / "fakes" / "cursor-agent").rename(tmp_path / "gone")  # the agent is uninstalled
    refused = answer(show, talk, again["id"])
    assert refused.status_code == 400 and "is not installed" in refused.text
    assert len(until(show, quiet)) == 1
    (tmp_path / "gone").rename(tmp_path / "fakes" / "cursor-agent")
    assert answer(show, talk, again["id"]).status_code == 200  # all of them
    found = until(show, lambda t: quiet(t) and len(t) == 3)
    ended = next(m for m in found[talk]["messages"] if m.get("started"))
    assert set(ended["started"]) == set(found) - {talk}
    assert ended["text"] == "Started 2 threads."
    client.request("DELETE", "/olf/threads", json={"path": path, "thread": ended["started"][1]})
    assert offers(until(show, quiet), talk)[-1]["proposal"]["state"] == "done"


def test_no_agent_answers_a_step_itself(show: Show, note: Callable[..., str]) -> None:  # noqa: F811
    """Only the director's page confirms a price or approves."""
    client, path, _home = show
    assert not {"vinci.olf_make", "vinci.olf_approve", "vinci.olf_propose"} & set(TOOL_NAMES)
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
