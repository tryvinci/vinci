"""The sounds of a cut and the subtitles that follow the voice (vinci_olf.sounds, COREPRODUC-867,
868)."""

from __future__ import annotations

import math
import re
import shutil
import wave
from array import array
from pathlib import Path
from typing import Any

import pytest
from test_olf import SCENE, _demo_engine, edit, show  # noqa: F401 - the fixture
from vinci_olf import OlfError, load, resolve, stale
from vinci_olf import sounds as engine
from vinci_olf.cut import cut_view
from vinci_olf.edit import set_clip, set_cut, set_select
from vinci_olf.export import LEAD, SHORTEST, cues, export
from vinci_olf.render import LINE_GAP, render
from vinci_olf.sounds import line_times, sound_view, sounds, take_lines, take_view

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg reads the sound")
SHOT, OTHER = "e02/s03/sh014", "e02/s03/sh015"
SECOND_LINE = 'delivery: whisper }\n      - { speaker: char/mira, line: "All this time." }'
GAP, HUM = 0.0, 0.002  # digital silence, and a room that is quiet but not silent


def wav(path: Path, *parts: tuple[float, float]) -> None:
    """Write a sound: each part is its loudness (0 to 1) and its seconds."""
    data = array("h")
    for loud, length in parts:
        data.extend(round(32000 * loud * math.sin(n * 0.35)) for n in range(round(length * 16000)))
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(data.tobytes())


@pytest.fixture(autouse=True)
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("VINCI_HOME", str(tmp_path / "home"))
    return tmp_path / "home"


@pytest.fixture
def spoken(show: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:  # noqa: F811
    """The sample with two lines in ``SHOT``, a chosen dialogue take, and a cut of its still."""
    edit(show / SCENE, "delivery: whisper }", SECOND_LINE)
    demo = _demo_engine(tmp_path, monkeypatch)
    render(load(show), SHOT, kind="keyframe", engine=demo)
    render(load(show), SHOT, kind="audio", engine=demo)
    set_select(load(show), SHOT, audio="a1")
    set_cut(load(show), "e02", [{"take": f"{SHOT}/kf1", "audio": "separate"}])
    return show


def lines(root: Path) -> list[dict[str, Any]]:
    p = load(root)
    return take_lines(p, f"{SHOT}/a1", resolve(p, SHOT)["dialogue"])["lines"]


def recorded(root: Path, *parts: tuple[float, float], kept: str = "") -> None:
    """Give the dialogue take another file, with other line times in its take file, or none."""
    wav(root / f"takes/{SHOT}/a1.wav", *parts)
    take = root / f"takes/{SHOT}/a1.yaml"
    text = re.sub(r"(?m)^extensions:.*\n(?:[ ].*\n)*", "", take.read_text(encoding="utf-8"))
    text += f"extensions: {{ x-vinci: {{ lines: {kept} }} }}\n" if kept else ""
    take.write_text(text, encoding="utf-8")


def test_a_render_keeps_where_each_line_is(spoken: Path) -> None:
    p = load(spoken)
    kept = p.docs[f"{SHOT}/a1"].data["extensions"]["x-vinci"]["lines"]
    (_, first), (second, _) = kept
    assert second - first == pytest.approx(LINE_GAP, abs=0.002)
    assert not stale(p, f"{SHOT}/a1")  # it is in no hash
    one, two = lines(spoken)
    assert (one["source"], one["words"], two["words"]) == (
        "take",
        "You kept the key?",
        "All this time.",
    )
    assert one["end"] <= first and two["time"] >= second


@pytest.mark.parametrize(
    ("parts", "source"),
    [
        # A pause inside line 1 does not count: the engine joins lines with digital silence.
        (((0.5, 0.6), (HUM, 0.4), (0.5, 0.5), (GAP, 0.3), (0.5, 1.0)), "joined"),
        (((HUM, 0.2), (0.5, 1.3), (HUM, 0.3), (0.5, 1.0)), "pauses"),
    ],
)
def test_the_file_of_an_older_take_shows_its_lines(spoken: Path, parts: Any, source: str) -> None:
    recorded(spoken, *parts)
    one, two = lines(spoken)
    assert one["source"] == two["source"] == source
    assert (one["end"], two["time"]) == (pytest.approx(1.5, abs=0.02), pytest.approx(1.8, abs=0.02))
    assert two["end"] == pytest.approx(2.8, abs=0.02)


@pytest.mark.parametrize("wrong", ["later", "{ x-vinci: later }"])
def test_extensions_that_a_person_changed_do_not_stop_the_sounds(spoken: Path, wrong: str) -> None:
    """The times then come from the file (found in the review of COREPRODUC-1012)."""
    recorded(spoken, (HUM, 0.2), (0.5, 1.3), (HUM, 0.3), (0.5, 1.0))
    with (spoken / f"takes/{SHOT}/a1.yaml").open("a", encoding="utf-8") as take:
        take.write(f"extensions: {wrong}\n")
    assert [line["source"] for line in lines(spoken)] == ["pauses", "pauses"]
    assert len(sound_view(load(spoken), episode="e02")["sounds"]) == 2


def test_no_times_when_the_parts_do_not_fit_the_lines(spoken: Path) -> None:
    three = ((0.5, 0.5), (HUM, 0.4), (0.5, 0.5), (HUM, 0.4), (0.5, 0.5))
    recorded(spoken, *three)
    assert lines(spoken) == []
    view = cut_view(load(spoken), "e02")
    assert line_times(load(spoken), view) == {}
    # The subtitles share the clip as before, and the take is one sound with all the words.
    assert cues(view, times={}) == [(0, 2, "You kept the key?"), (2, 4, "All this time.")]
    (row,) = sounds(load(spoken), view)
    assert (row["kind"], row["line"], row["source"], row["from"]) == ("voice", None, "", 0)
    assert row["words"] == "You kept the key? All this time." and row["name"] == "Mira"
    for wrong in ("[[1, 0], [2, 3]]", "[1, 2]", "x"):  # a take file that a person changed
        recorded(spoken, *three, kept=wrong)
        assert lines(spoken) == []


def test_the_cut_answers_with_its_sounds(spoken: Path) -> None:
    recorded(spoken, (GAP, 0.2), (0.5, 1.3), (GAP, 0.3), (0.25, 1.0))
    view = sound_view(load(spoken), episode="e02")
    one, two = view["sounds"]
    keys = ("kind", "clip", "take", "line", "name", "words", "from", "to")
    assert [one[k] for k in keys] == [
        *("voice", 0, f"{SHOT}/a1", 1, "Mira", "You kept the key?"),
        *(pytest.approx(0.2, abs=0.02), pytest.approx(1.5, abs=0.02)),
    ]
    assert len(one["peaks"]) == pytest.approx(1.3 * engine.PER_SECOND, abs=2)
    assert max(one["peaks"]) == pytest.approx(0.49, abs=0.02)
    assert max(two["peaks"]) == pytest.approx(0.24, abs=0.02)
    assert view["captions"] == [
        [pytest.approx(0.1, abs=0.02), pytest.approx(1.5, abs=0.02), "You kept the key?"],
        [pytest.approx(1.7, abs=0.02), pytest.approx(2.8, abs=0.02), "All this time."],
    ]
    assert view["revision"] == cut_view(load(spoken), "e02")["revision"]
    # The trim of the picture does not move the voice, and a voice past the clip's end is cut.
    set_clip(load(spoken), "e02", 0, **{"out": 2.0})
    one, two = sound_view(load(spoken), episode="e02")["sounds"]
    assert two["to"] == 2.0 and two["end"] == 2.0
    # One take: the same sounds, in the time of its file.
    (first, _) = sounds(load(spoken), take_view(load(spoken), f"{SHOT}/a1"))
    assert first["from"] == first["time"] == one["time"]
    with pytest.raises(OlfError, match="no such take"):
        sound_view(load(spoken), take="e02/s03/sh014/a9")


def test_a_line_with_no_voice_take_is_missing(spoken: Path) -> None:
    set_select(load(spoken), SHOT, audio=None)
    view = sound_view(load(spoken), episode="e02")
    keys = ("kind", "take", "line", "words", "from", "to", "peaks")
    assert [[row[k] for k in keys] for row in view["sounds"]] == [
        ["missing", f"{SHOT}/kf1", 1, "You kept the key?", 0, 2, []],
        ["missing", f"{SHOT}/kf1", 2, "All this time.", 2, 4, []],
    ]
    assert view["captions"] == [[0, 2, "You kept the key?"], [2, 4, "All this time."]]


def test_own_sound_music_and_effects(
    spoken: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from vinci_olf.cues import add_cue, place_cue, render_cue

    demo = _demo_engine(tmp_path, monkeypatch)
    for kind, words in (("music", "Slow piano"), ("sfx", "Old door")):
        cue = add_cue(load(spoken), "e02", kind, words, 3)
        take = render_cue(load(spoken), cue, engine=demo)["takes"][0]
        place_cue(load(spoken), "e02", take, start=2.5, volume=1, duck=False)
    rows = sounds(load(spoken), cut_view(load(spoken), "e02"))
    music, effect = rows[2:]
    assert (music["kind"], music["clip"], music["words"]) == ("music", None, "Slow piano")
    assert (effect["kind"], effect["from"], effect["to"]) == ("sfx", 2.5, 4.0)  # the cut's end


def test_the_own_sound_of_a_clip(
    spoken: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    render(load(spoken), OTHER, kind="video", engine=_demo_engine(tmp_path, monkeypatch))
    set_cut(load(spoken), "e02", [{"take": f"{OTHER}/v1", "in": 0.5, "out": 1.5}])
    monkeypatch.setattr(engine, "measure", lambda p, file: {"length": 2.0, "peaks": [0.5] * 24})
    (row,) = sounds(load(spoken), cut_view(load(spoken), "e02"))
    keys = ("kind", "clip", "take", "from", "to", "time", "end")
    assert [row[k] for k in keys] == ["clip", 0, f"{OTHER}/v1", 0, 1, 0.5, 1.5]
    assert len(row["peaks"]) == engine.PER_SECOND
    monkeypatch.setattr(engine, "measure", lambda p, file: {"length": 2.0, "peaks": [0.0] * 24})
    assert sounds(load(spoken), cut_view(load(spoken), "e02")) == []  # a silent sound is no sound


def test_a_file_is_measured_once_and_outside_the_show(
    spoken: Path, home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = {f: f.read_bytes() for f in spoken.rglob("*") if f.is_file()}
    first = sound_view(load(spoken), episode="e02")
    (kept,) = (home / "cache/olf-sounds").iterdir()
    assert {f: f.read_bytes() for f in spoken.rglob("*") if f.is_file()} == before
    real, reads = engine.samples, []
    monkeypatch.setattr(engine, "samples", lambda path: reads.append(path) or real(path))
    assert sound_view(load(spoken), episode="e02") == first and reads == []
    for damaged in ("{", '{"version": 0}', "[]"):  # half a file, or one of another version
        kept.write_text(damaged, encoding="utf-8")
        assert sound_view(load(spoken), episode="e02") == first
    assert len(reads) == 3
    recorded(spoken, (0.5, 1.0), (GAP, 0.3), (0.5, 0.5))  # another file: no old answer
    assert sound_view(load(spoken), episode="e02") != first and len(reads) == 4


def test_a_damaged_file_has_no_sound_and_stops_nothing(spoken: Path) -> None:
    (spoken / f"takes/{SHOT}/a1.wav").write_bytes(b"not a sound")
    (row,) = sound_view(load(spoken), episode="e02")["sounds"]
    assert row["peaks"] == [] and row["line"] is None
    (spoken / f"takes/{SHOT}/a1.wav").write_bytes(b"")
    assert sound_view(load(spoken), episode="e02")["captions"] == [
        [0, 2, "You kept the key?"],
        [2, 4, "All this time."],
    ]


def test_subtitles_follow_the_voice() -> None:
    clip = {"index": 0, "start": 10.0, "length": 6.0}
    clip |= {"dialogue": [{"line": word, "speaker": "char/mira"} for word in ("One", "Two", "End")]}
    view = {"clips": [clip]}
    shared = [(10.0, 12.0, "One"), (12.0, 14.0, "Two"), (14.0, 16.0, "End")]
    assert cues(view) == cues(view, times={}) == cues(view, times={0: [(10.0, 11.0)]}) == shared
    first, second, third = cues(view, times={0: [(10.0, 10.4), (13.0, 14.95), (15.0, 15.2)]})
    assert first == (10.0, 10.0 + SHORTEST, "One")  # no lead before the clip, and time to read it
    assert second == (13.0 - LEAD, 14.95, "Two")
    assert third == (14.95, 15.95, "End")  # the lead does not cover the voice before it
    # The least time never runs into the next line, and never past the clip.
    first, _, third = cues(view, times={0: [(10.0, 10.2), (10.5, 12.0), (15.8, 17.0)]})
    assert first[1] == pytest.approx(10.4) and third[1] == 16.0
    # A voice that starts after the clip is not heard: no subtitle.
    late = cues(view, times={0: [(10.0, 11.0), (12.0, 13.0), (16.5, 17.0)]})
    assert [text for _, _, text in late] == ["One", "Two"]


def test_an_export_times_its_subtitles(spoken: Path) -> None:
    recorded(spoken, (GAP, 0.5), (0.5, 1.0), (GAP, 0.3), (0.5, 1.2))
    export(load(spoken), "e02", aspects=("16:9",))
    srt = (spoken / "exports/e02/e02.srt").read_text(encoding="utf-8")
    assert "00:00:00,400 --> 00:00:01,510\nYou kept the key?" in srt
    assert "00:00:01,700 --> 00:00:03,000\nAll this time." in srt
    export(load(spoken), "e02", aspects=("16:9",), sound=False)  # nobody speaks: as before
    srt = (spoken / "exports/e02/e02.srt").read_text(encoding="utf-8")
    assert "00:00:00,000 --> 00:00:02,000\nMira: You kept the key?" in srt
