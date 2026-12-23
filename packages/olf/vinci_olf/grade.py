"""The color grade of one clip of the cut (SPEC.md, the episode ``cut`` list): COREPRODUC-904.

Four whole numbers become one color matrix. The Studio's preview (an SVG ``feColorMatrix`` in sRGB)
and the export (``vinci_media.normalize_clip``) use the same 12 numbers, so they show one color.
"""

from __future__ import annotations

import logging
from typing import Any

from vinci_olf.project import OlfError

log = logging.getLogger(__name__)
FIELDS = ("warmth", "brightness", "contrast", "saturation")
LUMA = (0.2126, 0.7152, 0.0722)  # Rec. 709: how much red, green and blue add to the brightness
# What 100 does: red +25 % and blue -35 %, a gain of 1.5, a slope of 1.5, and twice the color.
RED, BLUE, GAIN, SLOPE = 0.25, 0.35, 0.5, 0.5


def clean_grade(value: Any) -> dict[str, int] | None:
    """Check a grade and return it without its zeros; ``None`` when nothing is left.

    Raises:
        OlfError: It is not a map of the four fields, or a value is not a whole number from
            -100 to 100.
    """
    if value is None:
        return None
    if not isinstance(value, dict):
        raise OlfError(f"grade must hold {', '.join(FIELDS)}, not {value!r}")
    if unknown := [key for key in value if key not in FIELDS]:
        raise OlfError(f"a grade has no field {unknown[0]!r}: use {', '.join(FIELDS)}")
    for key, number in value.items():
        if isinstance(number, bool) or not isinstance(number, int) or not -100 <= number <= 100:
            raise OlfError(f"grade.{key} must be a whole number from -100 to 100, not {number!r}")
    return {key: int(value[key]) for key in FIELDS if value.get(key)} or None


def read_grade(row: dict[str, Any]) -> dict[str, int] | None:
    """The grade of a cut row as a person wrote it. A wrong one is an issue on the issues page
    (``schema.json``), so the clip plays with no grade and the Cut screen still opens."""
    try:
        return clean_grade(row.get("grade"))
    except OlfError as exc:
        log.warning("cut clip %s: no grade used: %s", row.get("take"), exc)
        return None


def matrix(grade: dict[str, int] | None) -> list[float] | None:
    """One color matrix for a grade: 3 rows (red, green, blue) of 4 numbers, or ``None``.

    Each row is ``red, green, blue, offset`` for gamma-encoded sRGB values from 0 to 1. The steps
    are warmth, brightness, contrast (around 0.5), then saturation (around the Rec. 709 luma),
    multiplied into one matrix, so nothing clips between them.
    """
    if not grade:
        return None
    warm, bright, contrast, color = (grade.get(key, 0) / 100 for key in FIELDS)
    # Green takes back the brightness that red and blue change, so a gray keeps its luma.
    green = (LUMA[2] * BLUE - LUMA[0] * RED) / LUMA[1]
    tint = (1 + RED * warm, 1 + green * warm, 1 - BLUE * warm)
    gain = (1 + GAIN * bright) * (1 + SLOPE * contrast)
    keep = 1 + color
    out: list[float] = []
    for row in range(3):
        mix = [LUMA[i] * (1 - keep) + (keep if i == row else 0) for i in range(3)]
        out += [round(gain * tint[i] * mix[i], 6) for i in range(3)]
        out.append(round(-SLOPE * contrast / 2, 6))  # 0.5 stays 0.5
    return out
