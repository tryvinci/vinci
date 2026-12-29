"""A film in more than one format or version (``vinci_olf.films``, COREPRODUC-1060)."""

from __future__ import annotations

import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from vinci_olf import OlfError, films, load, stale, steps
from vinci_olf.api import show_card, summary
from vinci_olf.author import ASPECTS, delete_item
from vinci_olf.cut import cut_view
from vinci_olf.edit import set_select
from vinci_olf.export import export
from vinci_olf.project import read, write
from vinci_runtime.engine import Engine

from test_olf_plan import (  # noqa: F401 - fixtures
    MIRA,
    Change,
    change,
    engine,
    errors,
    paid,
    root,
    thread,
)
from test_olf_steps import AGENT, press

SCRIPT = """\
INT. LAMP ROOM - NIGHT

[WS 24mm 2s] The great lamp turns above the sea.

[MS 35mm 2s] Mira climbs the last step.

MIRA
You are late again.
"""
SHOTS = ["e01/s01/sh010", "e01/s01/sh020", "e01/s01/sh030"]
SAME = ("output", "status", "kind")


@pytest.fixture
def make(root: Path, thread: str, engine: Engine) -> Callable[..., str]:  # noqa: F811
    """The agent offers something and the director presses: how it ended."""

    def run(kind: str, *of: str, **more: Any) -> str:
        said = {"text": "Shall I?", "by": AGENT, "thread": thread, **more}
        steps.offer(load(root), kind=kind, of=list(of), engine=engine, **said)
        return press(root, engine)

    return run


@pytest.fixture
def film(root: Path, change: Change, make: Any, paid: list[str]) -> list[str]:  # noqa: F811
    """**First light**: three shots with approved pictures and videos, and one voice, in the film.
    It gives the prompts of what is made after that."""
    if not shutil.which("ffmpeg"):
        pytest.skip("the mock video model runs ffmpeg")
    change(entries=[MIRA], episode={"title": "First light", "script": SCRIPT}, template="ad")
    make("pictures", "char/mira")
    make("pictures", "e01")
    steps.approve(root, [f"{shot}/kf1" for shot in SHOTS])
    make("videos", "e01")
    steps.approve(root, [f"{shot}/v1" for shot in SHOTS])
    make("voices", "e01")
    paid.clear()
    return paid


def data(root: Path, key: str) -> dict[str, Any]:  # noqa: F811
    return load(root).docs[key].data


def test_another_version_has_all_takes_for_nothing(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    make: Any,
    film: list[str],
) -> None:
    media = {path for path in root.rglob("*") if path.suffix in (".png", ".mp4", ".mp3", ".wav")}
    done = change(episode={"of": "e01", "title": "First light, a slow end"})
    assert done["changed"] == ["new film: e02, e01 in 16:9: 3 shots, with 7 takes of e01"]
    row = next(one for one in done["episodes"] if one["id"] == "e02")
    assert (row["title"], row["of"], "frame" in row) == ("First light, a slow end", "e01", False)
    p = load(root)
    assert errors(root) == [] and film == []  # nothing was made
    assert {path for path in root.rglob("*") if path in media} == media
    assert not [path for path in (root / "takes/e02").rglob("*") if path.suffix in (".png", ".mp4")]
    for key in p.of_kind("take"):
        if key.startswith("e01/"):
            twin = key.replace("e01/", "e02/", 1)
            assert all(p.docs[twin].data[name] == p.docs[key].data[name] for name in SAME), key
            assert stale(p, twin) is False and stale(p, key) is False
    view = cut_view(p, "e02")  # the same film plays
    assert [clip["take"] for clip in view["clips"]] == [
        f"{s}/v1".replace("e01", "e02") for s in SHOTS
    ]
    assert view["duration"] == cut_view(p, "e01")["duration"]
    assert steps.following(p) == ""  # nothing to make

    # Only what the director changes is made again, and only there.
    new = {"e02/s01/sh020": {"description": "Mira waits on the last step, in the dark."}}
    assert make("pictures", changes=new).startswith("1 picture is ready")
    assert len(film) == 1 and "waits on the last step" in film[0]
    assert "climbs" in data(root, "e01/s01/sh020")["description"]
    assert "e01/s01/sh020/kf2" not in load(root).docs and "e02/s01/sh020/kf2" in load(root).docs


def test_another_format_starts_from_the_approved_pictures(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    make: Any,
    film: list[str],
) -> None:
    make("voices", SHOTS[2])
    set_select(load(root), SHOTS[2], audio="a1")  # the older one is better
    film.clear()
    done = change(episode={"of": "e01", "frame": "9:16"})
    start = ", 3 of them start from an approved picture of e01"
    assert done["changed"] == [f"new film: e02, e01 in 9:16: 3 shots{start}, with 2 takes of e01"]
    assert "the first pictures of the shots of e02" in done["next"]
    p = load(root)
    assert errors(root) == []
    assert p.defaults("e02") == {
        **p.defaults("e01"),
        "aspect": "9:16",
        "resolution": ASPECTS["9:16"],
    }
    assert "cut" not in p.docs["e02"].data  # no video of the first film fits
    voices = ["e02/s01/sh030/a1", "e02/s01/sh030/a2"]  # they say the same words
    assert [key for key in p.of_kind("take") if key.startswith("e02/")] == voices
    assert [stale(p, key) for key in voices] == [False, False]
    assert [p.docs[f"e02/s01/sh0{n}0"].data.get("select") for n in (1, 3)] == [
        None,
        {"audio": "a1"},
    ]
    approved = {shot: p.docs[f"{shot}/kf1"].data["output"] for shot in SHOTS}
    for shot, asset in approved.items():
        assert p.docs[shot.replace("e01", "e02")].data["control"] == {"storyboard": asset}

    make("pictures", "e02")
    assert len(film) == 3
    for prompt in film:
        assert "Draw it again for a tall 9:16 picture" in prompt
        assert "pin" not in prompt and "stand-in" not in prompt  # no words of a 3D layout
    take = data(root, "e02/s01/sh010/kf1")
    assert take["provenance"]["parameters"]["aspect_ratio"] == "9:16"
    assert take["inputs"]["references"][0] == approved[SHOTS[0]]  # for a model that takes one
    assert "Image 1 is this same moment" in film[0]
    # A new picture of the first film does not change the tall one.
    make("pictures", SHOTS[0])
    assert stale(load(root), "e02/s01/sh010/kf1") is False


def test_a_format_without_approved_pictures_is_drawn_from_its_words(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    make: Any,
    paid: list[str],  # noqa: F811
) -> None:
    change(entries=[MIRA], episode={"title": "First light", "script": SCRIPT})
    make("pictures", "char/mira")
    make("pictures", "e01")
    done = change(episode={"of": "e01", "frame": "1:1", "title": "For the feed"})
    assert done["changed"] == ["new film: e02, e01 in 1:1: 3 shots"]
    assert "control" not in data(root, "e02/s01/sh010")
    assert films.called(load(root), "e02") == "For the feed · Square"


def test_names_and_the_card_of_the_show(root: Path, change: Change, film: list[str]) -> None:  # noqa: F811
    change(
        episode={"id": "e02", "title": "The maker", "script": SCRIPT.replace("Mira", "The potter")}
    )
    for given in ({}, {"frame": "9:16"}, {"frame": "9:16"}, {"frame": "1:1"}):
        change(episode={"of": "e01", **given})
    p = load(root)
    names = [films.called(p, one) for one in sorted(p.of_kind("episode"))]
    says = ["First light", "The maker"]
    kinds = ["Wide B", "Tall A", "Tall B", "Square"]
    assert names == [*says, *(f"First light · {kind}" for kind in kinds)]
    assert steps.called(p, "e04/s01/sh020") == "Shot 02 of First light · Tall A"
    # A version of a version, and a tall one of a tall one, belong to the first film.
    change(episode={"of": "e04"})
    assert films.table(load(root)) == dict.fromkeys(("e03", "e04", "e05", "e06", "e07"), "e01")
    assert films.aspect_of(load(root), "e07") == "9:16"

    card = show_card(load(root))
    assert (card["episodes"], card["shots"]) == (2, 6)  # films, and their shots
    assert card["steps"] == ["empty", "empty"]  # the tall one has no pictures yet
    assert card["homes"] == {"e01": "First light", "e02": "The maker"} | {
        one: f"First light · {kind}"
        for one, kind in zip(("e03", "e04", "e05", "e06", "e07"), [*kinds, "Tall C"], strict=True)
    }
    rows = {row["id"]: (row["frame"], row["of"]) for row in summary(load(root))["episodes"]}
    assert rows["e01"] == ("16:9", None) and rows["e06"] == ("1:1", "e01")

    # In a series an episode has its code, and a movie counts its scenes.
    change(template="series")
    assert show_card(load(root))["homes"]["e04"] == "E01 · Tall A"
    assert "e01" not in show_card(load(root))["homes"]


def test_a_movie_with_a_tall_copy_is_one_movie(root: Path, change: Change) -> None:  # noqa: F811
    scenes = f"{SCRIPT}\nEXT. CLIFF - DAWN\n\n[EWS 24mm 2s] A small boat comes.\n"
    change(template="movie", episode={"title": "The last night", "script": scenes})
    change(episode={"of": "e01", "frame": "9:16"})
    card = show_card(load(root))
    assert (card["episodes"], card["scenes"], card["shots"], len(card["steps"])) == (1, 2, 4, 2)
    assert card["homes"] == {
        "e01": "",
        "e01/s01": "Scene 1",
        "e01/s02": "Scene 2",
        "e02": "Tall",
        "e02/s01": "Tall · Scene 1",
        "e02/s02": "Tall · Scene 2",
    }


@pytest.mark.parametrize(
    ("given", "says"),
    [
        ({"of": "e09"}, "one of e01"),
        ({"frame": "9:16"}, "of must be the film"),
        ({"of": "e01", "frame": "4:5"}, "frame must be one of"),
        ({"of": "e01", "script": SCRIPT}, "give only frame and title"),
        ({"of": "e01", "id": "e01"}, "the new film is e02"),
    ],
)
def test_a_wrong_wish_writes_nothing(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    given: dict[str, Any],
    says: str,
) -> None:
    change(episode={"title": "First light", "script": SCRIPT})
    with pytest.raises(OlfError, match=says):
        change(episode=given)
    assert list(load(root).of_kind("episode")) == ["e01"]


@pytest.mark.parametrize(
    "rows",
    ["x", ["e02"], {"e02": ["e01"]}, {"e02": "e02"}, {"e09": "e01"}, {"e01": "e02", "e02": "e01"}],
)
def test_a_table_that_was_edited_by_hand(root: Path, change: Change, rows: Any) -> None:  # noqa: F811
    """Each film is then a film of its own, and the show opens."""
    for name in ("e01", "e02"):
        change(episode={"id": name, "title": name, "script": SCRIPT})
    path = root / "bible/show.yaml"
    write(read(path) | {"extensions": {"vinci": {"films": rows}}}, path)
    p = load(root)
    assert films.table(p) == {} and show_card(p)["episodes"] == 2


def test_a_film_that_nobody_wants_goes_again(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    make: Any,
    film: list[str],
) -> None:
    """It has takes, but they are the ones of the first film: nothing that was paid for is lost."""
    before = {path for path in root.rglob("*") if path.is_file() and "threads" not in path.parts}
    for given in ({}, {"frame": "9:16"}):
        change(episode={"of": "e01", **given})
        change(episode={"id": "e02", "remove": True})
        p = load(root)
        assert list(p.of_kind("episode")) == ["e01"] and films.table(p) == {}
        assert errors(root) == [] and all(path.is_file() for path in before)
    # The number is free again, and the next film is no copy of the first one.
    change(episode={"id": "e02", "title": "The maker", "script": SCRIPT})
    assert films.called(load(root), "e02") == "The maker"
    # A picture of its own was paid for, so the film stays.
    change(episode={"of": "e01", "frame": "9:16"})
    make("pictures", "e03/s01/sh010")
    with pytest.raises(OlfError, match="e03 stays"):
        change(episode={"id": "e03", "remove": True})


def test_a_delete_keeps_the_files_of_another_version(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    film: list[str],
) -> None:
    for given in ({}, {"frame": "9:16"}):
        change(episode={"of": "e01", **given})
    for one in ("e01", SHOTS[0]):
        with pytest.raises(OlfError, match="nothing was deleted"):
            delete_item(load(root), one)
    delete_item(load(root), "e03")
    delete_item(load(root), "e02")
    assert films.table(load(root)) == {} and errors(root) == []
    delete_item(load(root), SHOTS[0])  # now nothing else has its files
    assert SHOTS[0] not in load(root).docs


def test_the_next_one_takes_the_place_of_a_first_film(root: Path, change: Change) -> None:  # noqa: F811
    change(episode={"title": "First light", "script": SCRIPT})
    for given in ({"title": "Slow"}, {"frame": "9:16"}, {"frame": "1:1"}):
        change(episode={"of": "e01", **given})
    delete_item(load(root), "e01")
    p = load(root)
    assert films.table(p) == {"e03": "e02", "e04": "e02"}
    assert [films.called(p, one) for one in ("e02", "e03")] == ["Slow", "First light · Tall"]


def test_a_tall_film_is_exported_whole(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
    make: Any,
    film: list[str],
) -> None:
    """A tall film needs no crop, and its file has the name of its format."""
    from vinci_media import probe

    change(episode={"of": "e01", "frame": "9:16"})
    make("pictures", "e02")
    steps.approve(root, [f"{shot}/kf1".replace("e01", "e02") for shot in SHOTS])
    make("videos", "e02")
    steps.approve(root, [f"{shot}/v1".replace("e01", "e02") for shot in SHOTS])
    done = export(load(root), "e02", aspects=["16:9", "9:16"], subtitles=False)
    assert [file for file in done["files"] if file.endswith(".mp4")] == ["exports/e02/e02-9x16.mp4"]
    seen = probe(root / "exports/e02/e02-9x16.mp4")
    assert (seen["width"], seen["height"]) == (1080, 1920)
    wide = export(load(root), "e01", aspects=["16:9", "9:16"], subtitles=False)
    names = [file for file in wide["files"] if file.endswith(".mp4")]
    assert names == ["exports/e01/e01-16x9.mp4", "exports/e01/e01-9x16.mp4"]
