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


def _color_at(film: Path, at: float) -> tuple[int, ...]:
    """The color in the middle of the frame at ``at`` seconds."""
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{at:.3f}", "-i", str(film), "-frames:v", "1"]
    raw = subprocess.run(
        [*cmd, "-vf", "crop=2:2,format=rgb24", "-f", "rawvideo", "-"],
        check=True,
        capture_output=True,
    )
    return tuple(raw.stdout[:3])


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg joins the clips")
def test_a_fade_can_stand_after_a_hard_cut(tmp_path: Path) -> None:
    parts = []
    for i, (color, _) in enumerate(FILM):
        Image.new("RGB", (320, 180), color).save(still := tmp_path / f"{i}.png")
        parts.append(
            normalize_clip(still, tmp_path / f"{i}.mp4", 0, LONG, 320, 180, 24, still=True)
        )
    film = join_clips(parts, [how for _, how in FILM], tmp_path / "film.mp4", fade=FADE)
    start = 0.0
    for i, (color, how) in enumerate(FILM):
        start -= FADE if how == "fade" else 0  # it starts over the end of the clip before it
        seen = _color_at(film, start + FADE + 0.2)  # after its own fade, before the next one
        assert max(abs(a - b) for a, b in zip(seen, color, strict=True)) < 40, (i, seen, color)
        start += LONG
    assert probe(film)["duration"] == pytest.approx(start, abs=0.15)
