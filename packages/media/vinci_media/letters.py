"""Letters in a picture: the subtitles, the e-conte sheet and the names on the figures.

Pillow draws the signs of one font file side by side. That is right for Latin, Greek and Cyrillic
letters, and these look as before. Hindi, Arabic or Japanese need another font, and many alphabets
join their signs: `resvg <https://github.com/linebender/resvg>`_ draws such a text with the fonts
of the computer.

Bug fixed (in each version with an export, found 2026-12-28, 0 reports, COREPRODUC-1035): a subtitle
in Hindi, Tamil, Japanese or Thai was a row of empty boxes, and one in Arabic had loose letters in
the wrong order.
"""

from __future__ import annotations

import io
import re
import unicodedata
from functools import lru_cache
from html import escape
from itertools import groupby
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

FONTS = (  # of Latin, Greek and Cyrillic letters
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "C:/Windows/Fonts/arial.ttf",
)
# Letters that join, change their place or go from right to left. Pillow cannot draw them, also when
# its font has them.
SHAPED = re.compile("[\u0590-\u109f\u1780-\u17ff\u2066-\u2069\ufb1d-\ufdff\ufe70-\ufefc]")
# The fonts of an alphabet by name: on a Mac, on Windows, on Linux. resvg takes the first one that
# the computer has. For a sign that this font does not have it takes any font, and then the letters
# of Hindi do not join, or each letter is a box.
FAMILIES = (
    ("\u0900-\u097f", "Kohinoor Devanagari, Nirmala UI, Noto Sans Devanagari"),
    ("\u0980-\u09ff", "Kohinoor Bangla, Nirmala UI, Noto Sans Bengali"),
    ("\u0a00-\u0a7f", "Mukta Mahee, Nirmala UI, Noto Sans Gurmukhi"),
    ("\u0a80-\u0aff", "Kohinoor Gujarati, Nirmala UI, Noto Sans Gujarati"),
    ("\u0b00-\u0b7f", "Noto Sans Oriya, Nirmala UI"),
    ("\u0b80-\u0bff", "Tamil Sangam MN, Nirmala UI, Noto Sans Tamil"),
    ("\u0c00-\u0c7f", "Kohinoor Telugu, Nirmala UI, Noto Sans Telugu"),
    ("\u0c80-\u0cff", "Noto Sans Kannada, Nirmala UI"),
    ("\u0d00-\u0d7f", "Malayalam Sangam MN, Nirmala UI, Noto Sans Malayalam"),
    ("\u0d80-\u0dff", "Sinhala Sangam MN, Nirmala UI, Noto Sans Sinhala"),
    ("\u0e00-\u0e7f", "Thonburi, Leelawadee UI, Noto Sans Thai"),
    ("\u0e80-\u0eff", "Lao Sangam MN, Leelawadee UI, Noto Sans Lao"),
    ("\u0f00-\u0fff", "Kailasa, Microsoft Himalaya, Noto Serif Tibetan"),
    ("\u1000-\u109f", "Noto Sans Myanmar, Myanmar Text"),
    ("\u1200-\u139f", "Kefa III, Kefa, Ebrima, Noto Sans Ethiopic"),
    ("\u1780-\u17ff", "Khmer Sangam MN, Leelawadee UI, Noto Sans Khmer"),
    ("\u0530-\u058f", "Mshtakan, Segoe UI, Noto Sans Armenian"),
    ("\u10a0-\u10ff", "Helvetica Neue, Segoe UI, Noto Sans Georgian"),
    ("\u20b6-\u20bf", "Helvetica Neue, Segoe UI, DejaVu Sans"),  # money that is new: ₹, ₺, ₽
)
RIGHT = (  # from right to left
    ("\u0600-\u06ff\u0750-\u077f\ufb50-\ufefc", "Geeza Pro, Segoe UI, Noto Sans Arabic"),
    ("\u0590-\u05ff\ufb1d-\ufb4f", "Arial Hebrew, Segoe UI, Noto Sans Hebrew"),
)
EAST = (  # they share signs: the first one whose own signs are in the row gives the font
    ("\u3040-\u30ff", "Hiragino Sans, Yu Gothic UI, Noto Sans CJK JP"),
    ("\uac00-\ud7af", "Apple SD Gothic Neo, Malgun Gothic, Noto Sans CJK KR"),
    ("\u3400-\u9fff", "PingFang SC, Hiragino Sans GB, Microsoft YaHei UI, Noto Sans CJK SC"),
)
EMOJI = (
    "\U0001f000-\U0001faff⌚⌛⏩-⏳☔☕⚡⚽⚾⛄⛔✅✊✋✨❌❎❓❔❕❗➕➖➗⭐⭕",
    "Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji",
)
SIGNS = "Arial Unicode MS, Segoe UI Symbol, DejaVu Sans"  # all other signs, as ★ and ✓
OTHER = "Arial, DejaVu Sans, Liberation Sans, sans-serif"
SUM = "$£€₪"
# The parts of a row in another alphabet. A number in an Arabic or Hebrew sentence stays with it, so
# does its sign (50%, ₪500), but not the one of 1.5M or 5°C: the order needs it.
PIECE = re.compile(
    "|".join(
        [
            *(
                f"((?:^[{SUM}][0-9.,]+ )?[{own}](?:[ -@\u200c-\u203a{SUM}{own}]*"
                f"(?:[0-9][%{SUM}]?(?![^\\W_]|°|[.,:][0-9])|[{own}]))?)"
                for own, _ in RIGHT
            ),
            *(f"([{own}](?:[ \u200c\u200d{own}]*[\u200c\u200d{own}])?)" for own, _ in FAMILIES),
            "((?:[\u3001-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff\uff01-\uff60]+ ?)+(?<! ))",
            f"((?:(?:.\ufe0f|[{EMOJI[0]}])[\ufe0f\u200d\u20e3\U000e0020-\U000e007f]*)+)",
        ]
    )
)
NO_XML = re.compile("[^\t\n\r\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")
# From right to left, and its end: the full stop of a line in Arabic is at the left.
RLI, PDI = "\u2067", "\u2069"
# Alphabets with no space between the words. A row in Japanese or Chinese can end after each sign,
# one in Thai, Lao, Burmese or Khmer only when a part between two spaces is wider than the row.
EACH = re.compile("[\u3001-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff60]")
JOINED = re.compile("[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]")
# No row ends with one of the first signs, and none starts with one of the second. In Burmese and
# Khmer the last two of the first ones put the next letter below.
OPENS = "「『（《【〈“‘เแโใไເແໂໃໄ\u1039\u17d2"
CLOSES = "」』）》】〉”’、。，．・：；？！ー々…ぁぃぅぇぉっゃゅょァィゥェォッャュョะาำๅๆະາຳ"


def font(size: int) -> Any:
    """The font of Latin, Greek and Cyrillic letters at ``size`` px, else Pillow's own."""
    path = next((one for one in FONTS if Path(one).is_file()), None)
    return ImageFont.truetype(path, size) if path else ImageFont.load_default(size)


@lru_cache(maxsize=4096)
def _has(sign: str) -> bool:
    """True for a sign that Pillow draws: its font has it, and the sign stands alone."""
    if sign.isascii() or SHAPED.match(sign):
        return sign.isascii()
    pictures = []
    for one in (sign, "\U0010fffe"):  # the second is no sign: its picture is the box of the font
        picture = Image.new("L", (100, 100))
        ImageDraw.Draw(picture).text((30, 30), one, font=font(30), fill="white")
        pictures.append(picture.tobytes())
    return pictures[0] != pictures[1]


def _plain(text: str) -> bool:
    """True for a row that Pillow draws. It puts an accent of its own (ọ́, m̀) beside the letter."""
    return all(map(_has, text)) and not any(map(unicodedata.combining, text))


def _leftward(text: str) -> bool:
    """True for a text that goes from right to left: its first letter says it."""
    sides = (unicodedata.bidirectional(one) for one in text)
    return next((side != "L" for side in sides if side in ("L", "R", "AL", "RLI")), False)


def _pieces(text: str) -> list[tuple[str, str]]:
    """The parts of a row that need one font each, with the names of this font."""
    east = next((names for own, names in EAST if re.search(f"[{own}]", text)), OTHER)
    fonts = [names for _, names in RIGHT + FAMILIES] + [east, EMOJI[1]]
    pieces, end = [], 0
    for own in [*PIECE.finditer(text), None]:
        for latin, group in groupby(text[end : own.start() if own else None], _has):
            signs = "".join(group)
            pieces += [(signs, OTHER)] if latin else [(sign, SIGNS) for sign in signs]
        if own:
            pieces.append((own[0], fonts[(own.lastindex or 1) - 1]))
            end = own.end()
    return pieces


def _part(words: str, names: str, size: int, fill: str, y: int, wide: int) -> Image.Image:
    """The words in one font as a picture of their width. ``wide``: how wide to draw at first."""
    import resvg_py

    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{wide}" height="{size * 4}">'
        f'<text x="{size}" y="{y}" font-size="{size}" fill="{fill}" '
        f'font-family="{names}, {OTHER}">{escape(words)}</text></svg>'
    )
    image = Image.open(io.BytesIO(resvg_py.svg_to_bytes(svg_string=svg))).convert("RGBA")
    left, _, right, _ = image.getchannel("A").getbbox() or (0, 0, 1, 1)
    if right == wide:  # the end is cut: ﷽ is one sign, and as wide as a sentence
        return _part(words, names, size, fill, y, wide * 2)
    return image.crop((left, 0, right, image.height))


@lru_cache(maxsize=32)
def _drawn(text: str, size: int, fill: str, ascent: int) -> Image.Image:
    """One row of any alphabet as a picture of its width. The picture starts ``size`` px above the
    row, because some signs are higher than a capital letter."""
    leftward, x = _leftward(text), 0.0
    places = []
    pieces = _pieces(NO_XML.sub("", text).strip(f"{RLI} "))
    for piece, names in reversed(pieces) if leftward else pieces:
        words = piece.strip()
        spaces = [len(piece) - len(piece.lstrip()), len(piece) - len(piece.rstrip())]
        x += spaces[leftward] * size * 0.28  # as wide as the space of Arial
        if words:
            words = f"{RLI}{words}{PDI}" if leftward else words
            part = _part(words, names, size, fill, size + ascent, (len(words) + 8) * size)
            places.append((part, round(x)))
            x += part.width + size * 0.08
            x += spaces[not leftward] * size * 0.28
    row = Image.new("RGBA", (places[-1][1] + places[-1][0].width if places else 1, size * 4))
    for part, at in places:
        row.paste(part, (at, 0))
    return row


def length(text: str, font: Any) -> float:
    """The width of a row in pixels."""
    if _plain(text):
        return float(font.getlength(text))
    return _drawn(text, int(font.size), "white", font.getmetrics()[0]).width


def depth(text: str, font: Any) -> int:
    """The height of a row in pixels, from its top to its deepest sign: at least the font's size.
    In Khmer, Burmese and Telugu some signs go far below the line."""
    if _plain(text):
        return int(font.size)
    box = _drawn(text, int(font.size), "white", font.getmetrics()[0]).getbbox()
    return max(int(font.size), box[3] - int(font.size) if box else 0)


def _signs(word: str) -> list[str]:
    """The parts of a word that a row can end after."""
    parts = [""]
    for one, then in zip(word, word[1:] + " ", strict=True):
        parts[-1] += one
        mark = unicodedata.category(then).startswith("M")
        if not (mark or one in OPENS or then in CLOSES or (one + then).isascii()):
            parts.append("")
    return [part for part in parts if part]


def _fitting(parts: list[str], font: Any, width: float, guess: float) -> int:
    """How many of the parts fit in one row: at least one.

    To measure a text in Hindi or Japanese is to draw it, so the whole of a long text is never
    measured: the search starts at ``guess`` parts, and each step goes to where the row ends if the
    next parts are as wide as these, at most twice as far.
    """
    fits, over = 1, len(parts) + 1
    while over - fits > 1:
        count = int(min(max(guess, fits + 1), over - 1))
        wide = length("".join(parts[:count]).strip(), font)
        fits, over = (count, over) if wide <= width else (fits, count)
        guess = count * min(width / max(wide, 1), 2)
    return fits


def _parts(text: str, font: Any, width: float) -> list[str]:
    """The parts of a text that a row can end after, each word with the space before it."""
    parts, guess = [], 2 * width / font.size
    for word in text.split():
        each = EACH.search(word)
        first, *others = _signs(word) if each or JOINED.search(word) else [word]
        if each or _fitting([first, *others], font, width, guess) <= len(others):
            parts += [f" {first}", *others]
        else:
            parts.append(f" {word}")
    return parts


def wrap(text: str, font: Any, width: float) -> list[str]:
    """The rows of a text for a width in pixels. A line break in the text starts a new row."""
    rows = []
    for paragraph in unicodedata.normalize("NFC", text).split("\n"):
        side, parts = RLI if _leftward(paragraph) else "", _parts(paragraph, font, width)
        # First as if each sign is half as wide as high, then as many as in the row before.
        guess = 2 * width / font.size * len(parts) / max(len(paragraph), 1)
        while True:
            guess = count = _fitting(parts, font, width, guess)
            rows.append(side + "".join(parts[:count]).strip())
            parts = parts[count:]
            if not parts:
                break
    return rows


def write(
    image: Image.Image, at: tuple[float, float], text: str, font: Any, fill: str, anchor: str = "la"
) -> None:
    """Write one row of text in a picture.

    Args:
        image: The picture, ``RGB`` or ``RGBA``.
        at: The place of the text in pixels.
        text: The row.
        font: The ``font`` that gives the size.
        fill: A color as ``white`` or ``#1b2a3a``.
        anchor: Which point of the text ``at`` is, as in Pillow: ``la``, ``ra`` or ``mm``.
    """
    if _plain(text):
        ImageDraw.Draw(image).text(at, text, font=font, fill=fill, anchor=anchor)
        return
    size, (ascent, descent) = int(font.size), font.getmetrics()
    row = _drawn(text, size, fill, ascent)
    x = at[0] - {"l": 0, "m": row.width / 2, "r": row.width}[anchor[0]]
    y = at[1] - (0 if anchor[1] == "a" else (ascent + descent) / 2) - size
    place = (round(x), round(y))
    if image.mode == "RGB":
        image.paste(row, place, row)
        return
    layer = Image.new("RGBA", image.size)  # `paste` would make the dark box thinner at the letters
    layer.paste(row, place)
    image.alpha_composite(layer)
