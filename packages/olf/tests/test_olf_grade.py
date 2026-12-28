"""The color grade of a clip in the cut (COREPRODUC-904): the preview and the export agree."""

from __future__ import annotations

import os
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from vinci_media.episode import _color
from vinci_olf import OlfError
from vinci_olf.grade import FIELDS, LUMA, clean_grade, matrix, read_grade

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="the export runs ffmpeg")
WIDE, HIGH, SIDE = 1280, 720, 160  # a chart of 8 x 4 patches, 160 px each (the last row half)
PATCHES = [(v, v, v) for v in (0, 16, 48, 96, 128, 176, 224, 255)] + [
    *[(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0), (0, 255, 255), (255, 0, 255)],
    *[(196, 132, 102), (243, 203, 176), (92, 58, 40), (40, 70, 110), (110, 160, 210)],
    *[(60, 90, 50), (200, 170, 60), (150, 40, 60), (230, 120, 30), (30, 110, 120)],
    *[(100, 80, 150), (20, 20, 40), (40, 24, 16), (250, 240, 220), (180, 190, 200)],
    *[(70, 60, 55), (128, 90, 140), (90, 140, 90)],
]
GRADES = [{key: value} for key in FIELDS for value in (-100, 20, 100)] + [
    {"warmth": 20, "brightness": 5, "contrast": 10, "saturation": -10},
    {"warmth": 100, "brightness": 100, "contrast": 100, "saturation": 100},
    {"warmth": -100, "brightness": -60, "contrast": 100, "saturation": 60},
    {"warmth": 60, "brightness": 40, "contrast": -80, "saturation": -100},
]


def _ffmpeg(*args: str, data: bytes | None = None) -> bytes:
    done = subprocess.run(["ffmpeg", "-v", "error", "-y", *args], input=data, capture_output=True)
    assert done.returncode == 0, done.stderr.decode()
    return done.stdout


def _chart(path: Path, *, tagged: bool) -> Path:
    """The patches as a picture (PNG), or as a lossless BT.709 video with or without color tags."""
    row = [b"".join(bytes(rgb) * SIDE for rgb in PATCHES[i : i + 8]) for i in range(0, 32, 8)]
    raw = b"".join(line * SIDE for line in row)[: WIDE * HIGH * 3].ljust(WIDE * HIGH * 3, b"\0")
    source = ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{WIDE}x{HIGH}", "-i", "-"]
    if path.suffix == ".png":
        _ffmpeg(*source, "-frames:v", "1", str(path), data=raw)
        return path
    space = "bt709" if tagged else "unknown"
    tags = f"range={'tv' if tagged else 'unknown'}:colorspace={space}"
    vf = "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int"
    vf += f",format=yuv420p,setparams={tags}:color_primaries={space}:color_trc={space}"
    vf += ",loop=11:1:0,setpts=N/24/TB"
    _ffmpeg(*source, "-vf", vf, "-c:v", "libx264", "-qp", "0", "-r", "24", str(path), data=raw)
    return path


def _patches(path: Path, second: float = 0.2) -> list[tuple[float, ...]]:
    """The middle of each patch as a browser shows it: RGB from 0 to 1.

    A video is read as BT.709 in limited range here in Python, so a wrong matrix in the export
    does not cancel out in the check.
    """
    still = path.suffix == ".png"
    form = "rgb24" if still else "yuv420p"
    seek = [] if still else ["-ss", str(second)]
    out = ["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", form, "-"]
    data = _ffmpeg(*seek, "-i", str(path), *out)
    found = []
    for n in range(len(PATCHES)):
        x, y = n % 8 * SIDE + SIDE // 2, n // 8 * SIDE + SIDE // 2
        if still:
            at = (y * WIDE + x) * 3
            found.append(tuple(v / 255 for v in data[at : at + 3]))
            continue
        size, half = WIDE * HIGH, (y // 2) * (WIDE // 2) + x // 2
        luma = (data[y * WIDE + x] - 16) / 219
        blue, red = ((data[size + k * size // 4 + half] - 128) / 224 for k in (0, 1))
        rgb = (
            luma + 1.5748 * red,
            luma - 0.187324 * blue - 0.468124 * red,
            luma + 1.8556 * blue,
        )
        found.append(tuple(min(max(v, 0.0), 1.0) for v in rgb))
    return found


def _apply(rgb: tuple[float, ...], m: list[float] | None) -> tuple[float, ...]:
    """What ``feColorMatrix`` does to one color."""
    if m is None:
        return rgb
    rows = (m[i : i + 4] for i in (0, 4, 8))
    return tuple(
        min(max(sum(a * b for a, b in zip(row, (*rgb, 1.0), strict=True)), 0), 1) for row in rows
    )


def _worst(got: list[tuple[float, ...]], want: list[tuple[float, ...]]) -> float:
    pairs = zip(got, want, strict=True)
    return max(abs(a - b) * 255 for one, two in pairs for a, b in zip(one, two, strict=True))


def test_matrix_is_one_affine_step() -> None:
    assert matrix(None) is None and matrix({}) is None
    luma = lambda rgb: sum(k * v for k, v in zip(LUMA, rgb, strict=True))  # noqa: E731
    gray, skin = (0.5, 0.5, 0.5), (0.7, 0.5, 0.4)
    warm = _apply(gray, matrix({"warmth": 100}))
    assert warm[0] > 0.6 and warm[2] < 0.35 and luma(warm) == pytest.approx(0.5, abs=1e-5)
    assert _apply((0, 0, 0), matrix({"brightness": 100})) == (0, 0, 0)  # black stays black
    assert _apply(gray, matrix({"contrast": 100})) == pytest.approx(gray)
    flat = _apply(skin, matrix({"saturation": -100}))
    assert flat == pytest.approx([luma(skin)] * 3, abs=1e-5)
    # No clipping between the steps: a light that brightness puts over white comes back in contrast.
    over = _apply((0.9, 0.9, 0.9), matrix({"brightness": 100, "contrast": -100}))
    assert over[0] == pytest.approx(0.9 * 1.5 * 0.5 + 0.25, abs=1e-5)


def test_grade_values_are_checked() -> None:
    assert clean_grade({"contrast": 10, "warmth": 20, "brightness": 0}) == {
        "warmth": 20,
        "contrast": 10,
    }
    assert clean_grade({"warmth": 0}) is None and clean_grade({}) is None
    for bad in ({"warmth": 101}, {"warmth": 1.5}, {"warmth": True}, {"warmth": "20"}, {"hue": 1}):
        with pytest.raises(OlfError, match="grade"):
            clean_grade(bad)
        assert read_grade({"grade": bad}) is None  # by hand in the YAML: an issue, not a crash
    with pytest.raises(OlfError, match="grade must hold"):
        clean_grade([20])


@needs_ffmpeg
@pytest.mark.parametrize("source", ["tagged.mp4", "untagged.mp4", "still.png"])
def test_export_shows_the_matrix(tmp_path: Path, source: str) -> None:
    from vinci_media import normalize_clip

    chart = _chart(tmp_path / source, tagged=source == "tagged.mp4")
    before = _patches(chart)
    # The LUT's path goes into an ffmpeg filter. Windows has its ":" in "C:" and allows no other.
    folder = tmp_path / ("it's, a [b] c;d" if os.name == "nt" else "it's, a [b]: c;d")

    def worst_of(i: int) -> float:
        m = matrix(GRADES[i])
        done = normalize_clip(
            *(chart, folder / f"{i}.mp4", 0, 0.4, WIDE, HIGH, 24),
            still=chart.suffix == ".png",
            matrix=m,
        )
        return _worst(_patches(done), [_apply(rgb, m) for rgb in before])

    with ThreadPoolExecutor(4) as pool:
        worst = list(pool.map(worst_of, range(len(GRADES))))
    assert max(worst) <= 3, dict(zip(map(str, GRADES), worst, strict=True))
    assert not list(folder.glob("*.cube"))


@needs_ffmpeg
@pytest.mark.parametrize("frame", [(WIDE, HIGH), (WIDE // 2, HIGH // 2)])
@pytest.mark.parametrize("source", ["tagged.mp4", "untagged.mp4", "small.mp4", "still.png"])
def test_a_clip_with_no_grade_keeps_its_colors(
    tmp_path: Path, source: str, frame: tuple[int, int]
) -> None:
    """COREPRODUC-907: a small clip and a still changed color in an HD export."""
    from vinci_media import normalize_clip

    chart = _chart(tmp_path / "chart.png", tagged=False)
    if source == "small.mp4":  # BT.601 with no tags, as many models make a clip under 720 lines
        vf = "scale=640:360:flags=accurate_rnd+full_chroma_int:out_color_matrix=smpte170m"
        vf += ":out_range=tv,format=yuv420p,setparams=colorspace=unknown,loop=11:1:0"
        clip = tmp_path / source
        _ffmpeg("-i", str(chart), "-vf", vf, "-c:v", "libx264", "-qp", "0", str(clip))
    else:
        clip = _chart(tmp_path / source, tagged=source == "tagged.mp4")
    done = normalize_clip(
        *(clip, tmp_path / "done.mp4", 0, 0.4, *frame, 24), still=source == "still.png"
    )
    assert _color(done) == ("bt709", "bt709")  # named, so its size does not change its colors
    if frame != (WIDE, HIGH):  # the check reads the big frame: the numbers stay in a plain scale
        full = tmp_path / "full.mp4"
        _ffmpeg("-i", str(done), "-vf", f"scale={WIDE}:{HIGH}", "-qp", "0", str(full))
        done = full
    assert _worst(_patches(done), _patches(chart)) <= 5


# ---------- The cut ----------


def _take(show: Path, name: str, kind: str = "video", more: str = "") -> None:
    """A minimal take file, as ``test_olf._take``."""
    path = show / "takes" / f"{name}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    head = f"id: {name}\nkind: {kind}\nstatus: approved\noutput: asset/{'0' * 64}\n"
    path.write_text(head + more, encoding="utf-8")


@pytest.fixture
def show(tmp_path: Path) -> Path:
    """Tidewatch with a cut that the director edited: sh015, sh014, then sh015 again."""
    root = Path(shutil.copytree(CONFORMANCE, tmp_path / "tidewatch"))
    for name in (f"{A}/v1", f"{A}/v2", f"{B}/v1"):
        _take(root, name, more="duration: 5.0s\n")
    _take(root, f"{A}/a1", "audio", "duration: 1.0s\n")
    episode = root / "episodes/e02/episode.yaml"
    episode.write_text(episode.read_text() + CUT, encoding="utf-8")
    return root


A, B = "e02/s03/sh014", "e02/s03/sh015"
CONFORMANCE = Path(__file__).parents[1] / "conformance/tidewatch"
MORE = "transition: fade, audio: separate, grade: { contrast: -5 }"
CUT = f"""cut:
  - {{ take: {B}/v1, in: 1s, out: 3s, grade: {{ warmth: 20 }} }}
  - {{ take: {A}/v1, in: 0+12, out: 4.5s, {MORE} }}
  - {{ take: {B}/v1, transition: fade }}
"""


def _rows(show: Path) -> str:
    text = (show / "episodes/e02/episode.yaml").read_text()
    return text[text.index("cut:\n") :]


def test_a_grade_belongs_to_one_clip(show: Path) -> None:
    from vinci_olf import load
    from vinci_olf.cut import cut_view
    from vinci_olf.edit import set_clip
    from vinci_olf.otio import timeline
    from vinci_olf.resolve import stale
    from vinci_olf.validate import validate

    p = load(show)
    before = {t: (stale(p, t), dict(p.docs[t].data)) for t in p.of_kind("take")}
    grade = {"saturation": -10, "contrast": 0, "warmth": 20}
    set_clip(p, "e02", 2, grade=grade)
    assert _rows(show) == CUT.replace(
        "/v1, transition: fade }", "/v1, transition: fade, grade: { warmth: 20, saturation: -10 } }"
    )
    p = load(show)
    assert {t: (stale(p, t), dict(p.docs[t].data)) for t in p.of_kind("take")} == before
    clips = cut_view(p, "e02")["clips"]
    assert [clip["grade"] for clip in clips] == [
        *({"warmth": 20}, {"contrast": -5}, {"warmth": 20, "saturation": -10})
    ]
    assert clips[2]["matrix"] == matrix({"warmth": 20, "saturation": -10})
    assert not [i for i in validate(p) if "grade" in i.message]
    video = timeline(cut_view(p, "e02"), rate=24, base="../..")["tracks"]["children"][0]
    notes = [row["metadata"] for row in video["children"] if row["OTIO_SCHEMA"] == "Clip.2"]
    assert notes[0] == {"olf": {"grade": {"warmth": 20}, "matrix": matrix({"warmth": 20})}}
    for empty in (None, {}, {"warmth": 0}):  # no grade: nothing is written, and no matrix
        set_clip(load(show), "e02", 2, grade=grade)
        set_clip(load(show), "e02", 2, grade=empty)
        assert _rows(show) == CUT
    last = cut_view(load(show), "e02")["clips"][2]
    assert last["grade"] is None and last["matrix"] is None
    # A wrong grade by hand is an issue, and the Cut screen still opens.
    (show / "episodes/e02/episode.yaml").write_text(
        (show / "episodes/e02/episode.yaml").read_text().replace("warmth: 20", "warmth: 300")
    )
    assert cut_view(load(show), "e02")["clips"][0]["matrix"] is None
    assert any("300 is greater than the maximum" in i.message for i in validate(load(show)))


def test_use_approved_keeps_the_directors_edit(show: Path) -> None:
    from vinci_olf import load
    from vinci_olf.cut import use_approved
    from vinci_olf.edit import set_take

    notes: list[str] = []
    use_approved(load(show), "e02", notes)  # v2 is the newest approved take of sh014
    assert _rows(show) == CUT.replace(f"{A}/v1", f"{A}/v2") and notes == []
    # The new take is shorter than the trim: the clip plays it without the trim, and says so.
    _take(show, f"{A}/v3", more="duration: 4.0s\n")
    use_approved(load(show), "e02", notes)
    assert f"{{ take: {A}/v3, {MORE} }}" in _rows(show)
    assert notes == [
        f"{A} plays without its trim: its trim (0.5 s to 4.5 s) does not fit v3 (4 s long). "
        "Set the trim again."
    ]
    # A shot with no approved take leaves the cut, and comes back at its place in play order.
    set_take(load(show), f"{B}/v1", status="rejected")
    notes.clear()
    assert [row["take"] for row in use_approved(load(show), "e02", notes)] == [f"{A}/v3"]
    assert notes == [f"{B} left the cut: it has no approved take."] * 2
    set_take(load(show), f"{B}/v1", status="approved")
    assert [row["take"] for row in use_approved(load(show), "e02")] == [f"{A}/v3", f"{B}/v1"]


def test_an_approved_take_joins_the_cut(show: Path) -> None:
    """The director's Approve changes the clips of its own shot, and nothing else."""
    from vinci_olf import load
    from vinci_olf.cut import cut_view, join
    from vinci_olf.edit import set_cut, set_take

    def rows() -> list[dict[str, Any]]:
        return [dict(row) for row in load(show).docs["e02"].data.get("cut") or []]

    before = rows()
    assert join(load(show), f"{A}/v2") == []  # both clips of the shot get it and keep their edit
    assert rows() == [
        row | ({"take": f"{A}/v2"} if row["take"].startswith(f"{A}/") else {}) for row in before
    ]
    text = (show / "episodes/e02/episode.yaml").read_bytes()
    assert join(load(show), f"{A}/v2") == []  # again: nothing is written
    assert (show / "episodes/e02/episode.yaml").read_bytes() == text
    # A take that is too short for the trim plays without it, and the director gets a sentence.
    _take(show, f"{A}/v3", more="duration: 4.0s\n")
    assert [note.split(":")[0] for note in join(load(show), f"{A}/v3")] == [
        f"{A} plays without its trim"
    ]
    # A shot that is not in the cut goes in at its place. A shot with no approved take stays there.
    set_cut(load(show), "e02", [row for row in rows() if row["take"].startswith(f"{A}/")])
    set_take(load(show), f"{A}/v1", status="draft")
    set_take(load(show), f"{A}/v2", status="draft")
    set_take(load(show), f"{A}/v3", status="draft")
    join(load(show), f"{B}/v1")
    assert [row["take"] for row in rows()][-1] == f"{B}/v1"
    assert {row["take"] for row in rows()[:-1]} == {f"{A}/v3"}
    with pytest.raises(OlfError, match="no approved takes yet"):
        join(load(show), f"{A}/v3")
    # An approved voice is heard: the clips of its shot play it as separate sound.
    _take(show, f"{B}/a1", kind="audio")
    assert join(load(show), f"{B}/a1") == []
    assert [clip["audio"] for clip in cut_view(load(show), "e02")["clips"]][-1] == "separate"


def test_an_approved_keyframe_keeps_the_videos_of_the_film(show: Path) -> None:
    """Bug fixed (COREPRODUC-1022, first occurrence, before release, found by a reviewer): a new
    keyframe put the older approved video back in the film, in place of the one in use."""
    from vinci_olf import load
    from vinci_olf.cut import join
    from vinci_olf.edit import set_cut, set_take

    def rows(*takes: str) -> list[str]:
        if takes:
            set_cut(load(show), "e02", [{"take": f"{A}/{name}"} for name in takes])
        return [row["take"].split("/")[-1] for row in load(show).docs["e02"].data.get("cut") or []]

    for name in ("kf2", "kf3"):
        _take(show, f"{A}/{name}", kind="keyframe")
    set_take(load(show), f"{A}/v2", status="draft")
    set_take(load(show), f"{A}/v1", status="approved")
    rows("v2", "kf2")  # the shot is in the film two times: a video in use, and a still
    assert join(load(show), f"{A}/kf3") == [] and rows() == ["v2", "kf3"]
    set_cut(load(show), "e02", [{"take": f"{B}/v1"}])
    assert join(load(show), f"{A}/kf3") == [] and rows() == ["v1"]  # it has an approved video
    set_take(load(show), f"{A}/v1", status="draft")
    assert rows("v2") == ["v2"]
    assert join(load(show), f"{A}/kf3") == [] and rows() == ["v2"]  # a draft video in use stays
    assert join(load(show), f"{A}/kf3", use=True) == [] and rows() == ["kf3"]  # Use in film
    set_cut(load(show), "e02", [{"take": f"{B}/v1"}])
    assert join(load(show), f"{A}/kf3") == [] and rows() == ["kf3", "v1"]  # its place in the story


def test_words_in_a_cut_are_named_and_stay(show: Path) -> None:
    """Bug fixed (COREPRODUC-1022, first occurrence, before release, found by a reviewer): words in
    the cut list were a ValueError (HTTP 500), after the approval was saved."""
    from vinci_olf import load
    from vinci_olf.cut import cut_view, join, use_approved
    from vinci_olf.edit import set_clip

    file = show / "episodes/e02/episode.yaml"
    file.write_text(file.read_text().replace("cut:\n", "cut:\n  - TODO the storm\n"))
    text = file.read_bytes()
    for run in (
        lambda p: join(p, f"{A}/v2"),
        lambda p: use_approved(p, "e02"),
        lambda p: set_clip(p, "e02", 1, out=2),
        lambda p: cut_view(p, "e02"),
    ):
        with pytest.raises(OlfError, match=r"row 1 of the cut in .*yaml is no clip: 'TODO the"):
            run(load(show))
    assert file.read_bytes() == text
    file.write_text(file.read_text().split("cut:\n")[0] + "cut: TODO\n")
    with pytest.raises(OlfError, match="is no list of clips"):
        join(load(show), f"{A}/v2")


def test_place_of_a_new_shot() -> None:
    from vinci_olf.cut import _place

    assert _place(["a"], ["c"], ["c", "a", "a", "d", "a"]) == 3  # after the first run of "a"
    assert _place(["x"], ["c"], ["d", "c"]) == 1  # nothing before it plays: in front of "c"
    assert _place([], [], ["d"]) == 0


def test_one_clip_takes_another_take(show: Path) -> None:
    from vinci_olf import load
    from vinci_olf.edit import set_clip

    set_clip(load(show), "e02", 1, take=f"{A}/v2")
    after = CUT.replace(f"{A}/v1", f"{A}/v2")
    assert _rows(show) == after
    _take(show, f"{A}/v3", more="duration: 4.0s\n")
    for take, why in {
        f"{B}/v1": f"this clip plays {A}: pick another take of that shot",
        f"{A}/v9": "no such video or keyframe take",
        f"{A}/a1": "no such video or keyframe take",
        f"{A}/v3": r"does not fit v3 \(4 s long\). Change the trim \(in, out\) too",
    }.items():
        with pytest.raises(OlfError, match=why):
            set_clip(load(show), "e02", 1, take=take)
        assert _rows(show) == after  # nothing was written
    set_clip(load(show), "e02", 1, take=f"{A}/v3", out=3)
    assert f"{A}/v3, in: 0+12, out: 3s, {MORE} }}" in _rows(show)
    with pytest.raises(OlfError, match="in must be a time in seconds"):
        set_clip(load(show), "e02", 1, **{"in": "soon"})


def test_a_change_on_an_old_cut_is_refused(show: Path) -> None:
    from vinci_olf import load
    from vinci_olf.cut import change_cut, cut_view

    seen = cut_view(load(show), "e02")["revision"]
    new = change_cut(load(show), "e02", clip=0, fields={"out": 2}, seen=seen)
    assert new["revision"] not in ("", seen) and new["clips"][0]["out"] == 2 and new["notes"] == []
    text = _rows(show)
    for change in ({"clip": 1, "fields": {"out": 2}}, {"approved": True}):
        with pytest.raises(OlfError, match="The cut changed after you opened it") as refused:
            change_cut(load(show), "e02", seen=seen, **change)
        assert refused.value.status == 409 and _rows(show) == text
    change_cut(load(show), "e02", clip=0, fields={"out": 3})  # an old caller sends no revision
    assert cut_view(load(show), "e02")["revision"] == seen  # the same cut has the same name


@needs_ffmpeg
def test_export_grades_one_clip(show: Path, tmp_path: Path) -> None:
    """A graded clip between clips with no color tags: each keeps its own colors in both files."""
    from vinci_media import probe
    from vinci_olf import load
    from vinci_olf.edit import set_cut
    from vinci_olf.export import export

    chart = _chart(show / "takes/chart.mp4", tagged=False)
    lock = show / "assets/lock.yaml"
    entry = f"asset/{'0' * 64}:\n  uri: takes/chart.mp4\n  hash: sha256:{'0' * 64}\n"
    entry += "  type: video/mp4\n  source: generated\n"
    entry += "  license: { owner: me, terms: all-rights-reserved }\n"
    lock.write_text(lock.read_text() + entry, encoding="utf-8")
    manifest = show / "project.yaml"
    manifest.write_text(manifest.read_text().replace("1920x1080", f"{WIDE}x{HIGH}"))
    grade = {"warmth": 60, "contrast": 20}
    cut = [{"take": f"{A}/v1", "out": 0.4}, {"take": f"{B}/v1", "out": 0.4, "grade": grade}]
    set_cut(load(show), "e02", [*cut, cut[0]])
    files = export(load(show), "e02", subtitles=False)["files"]
    wide, before = show / files[0], _patches(chart)
    graded = [_apply(rgb, matrix(grade)) for rgb in before]
    worst = [_worst(_patches(wide, at), want) for at, want in [(0.2, before), (0.6, graded)]]
    worst.append(_worst(_patches(wide, 1.0), before))
    assert max(worst) <= 4 and probe(show / files[1])["height"] == 1920  # encoded 2 times


@needs_ffmpeg
@pytest.mark.parametrize("source", ["tagged.mp4", "untagged.mp4", "still.png"])
def test_an_agent_sees_the_colors_of_the_export(tmp_path: Path, source: str) -> None:
    """``vinci.olf_grade`` shows the frame that the browser and the export show."""
    from vinci_olf.marks import _graded, _picture

    chart = _chart(tmp_path / source, tagged=source == "tagged.mp4")
    kind = "keyframe" if source == "still.png" else "video"
    frame = _picture({"take": "t", "kind": kind, "path": chart, "time": 0.2, "seek": 0.2})
    spots = [(n % 8 * SIDE + SIDE // 2, n // 8 * SIDE + SIDE // 2) for n in range(len(PATCHES))]
    for grade in (None, *GRADES):
        picture = _graded(frame, grade)
        got = [tuple(v / 255 for v in picture.getpixel(spot)) for spot in spots]
        want = [_apply(rgb, matrix(grade)) for rgb in _patches(chart)]
        assert _worst(got, want) <= 8, grade
