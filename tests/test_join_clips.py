"""The clips of an export joined with hard cuts and fades (``vinci_media.join_clips``)."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest
from PIL import Image
from vinci_media import join_clips, normalize_clip, probe

LONG, FADE = 1.5, 0.5  # seconds
FILM = [  # the color of each clip, and how it starts
    ((230, 20, 20), "cut"),
    ((20, 200, 20), "cut"),
    ((20, 20, 230), "fade"),
    ((230, 230, 20), "fade"),
    ((230, 20, 230), "cut"),
    ((20, 220, 220), "fade"),
]
# Pictures a second and seconds of picture in the file of each clip. Its sound has all of ``LONG``.
SOURCES = {
    "a still": None,
    "a video of the free test model": (2, LONG),
    "a sound that is longer than its picture": (24, 0.6),
}


def _color_at(film: Path, at: float) -> tuple[int, ...]:
    """The color in the middle of the frame at ``at`` seconds."""
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{at:.3f}", "-i", str(film), "-frames:v", "1"]
    raw = subprocess.run(
        [*cmd, "-vf", "crop=2:2,format=rgb24", "-f", "rawvideo", "-"],
        check=True,
        capture_output=True,
    )
    return tuple(raw.stdout[:3])


def _source(folder: Path, i: int, color: tuple[int, int, int], video: tuple[int, float]) -> Path:
    """A video file in one color, with ``video`` as in ``SOURCES``."""
    rate, seconds = video
    picture = f"color=0x{bytes(color).hex()}:s=320x180:r={rate}:d={seconds}"
    cmd = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", picture]
    cmd += ["-f", "lavfi", "-t", str(LONG), "-i", "anullsrc=r=48000:cl=stereo"]
    subprocess.run([*cmd, "-pix_fmt", "yuv420p", str(done := folder / f"{i}-in.mp4")], check=True)
    return done


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg joins the clips")
@pytest.mark.parametrize("source", SOURCES)
def test_each_clip_is_in_a_film_with_cuts_and_fades(tmp_path: Path, source: str) -> None:
    parts, video = [], SOURCES[source]
    for i, (color, _) in enumerate(FILM):
        Image.new("RGB", (320, 180), color).save(file := tmp_path / f"{i}.png")
        if video:
            file = _source(tmp_path, i, color, video)
        parts.append(
            normalize_clip(file, tmp_path / f"{i}.mp4", 0, LONG, 320, 180, 24, still=not video)
        )
    film = join_clips(parts, [how for _, how in FILM], tmp_path / "film.mp4", fade=FADE)
    start = 0.0
    for i, (color, how) in enumerate(FILM):
        start -= FADE if how == "fade" else 0  # it starts over the end of the clip before it
        seen = _color_at(film, start + FADE + 0.2)  # after its own fade, before the next one
        assert len(seen) == 3, f"the film ends before clip {i}"
        assert max(abs(a - b) for a, b in zip(seen, color, strict=True)) < 40, (i, seen, color)
        start += LONG
    assert probe(film)["duration"] == pytest.approx(start, abs=0.15)
