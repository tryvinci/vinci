"""The letters in a picture (vinci_media.letters): subtitles, the e-conte sheet, names on figures."""

from __future__ import annotations

import sys
import unicodedata
from pathlib import Path

import pytest
from PIL import Image, ImageDraw, ImageFont
from vinci_media import letters
from vinci_media.episode import _caption

fonts = pytest.mark.skipif(
    sys.platform not in ("darwin", "win32"), reason="Linux has the fonts of these alphabets or not"
)
LINES = {
    "Hindi": "तुम फिर देर से आए",
    "Bengali": "তুমি আবার দেরি করলে",
    "Punjabi": "ਤੁਸੀਂ ਕਿੱਥੇ ਹੋ",
    "Gujarati": "તમે ક્યાં હતા",
    "Odia": "ଆପଣ କେମିତି",
    "Tamil": "நீ மீண்டும் தாமதம்",
    "Telugu": "కృష్ణుడు వచ్చాడు",
    "Kannada": "ಕೃಷ್ಣ ಬಂದನು",
    "Malayalam": "വീട്ടിലേക്ക് മടങ്ങി",
    "Sinhala": "ශ්‍රී ලංකාව",
    "Thai": "ม้าวิ่งอยู่ที่นี่",
    "Lao": "ສະບາຍດີ",
    "Burmese": "ကျွန်တော် ပြန်လာပြီ",
    "Khmer": "ខ្ញុំស្រឡាញ់អ្នក",
    "Japanese": "また遅いね",
    "Korean": "또 늦었네",
    "Chinese": "你又迟到了",
    "Arabic": "لقد تأخرت مرة أخرى",
    "Hebrew": "שוב איחרת",
    "Armenian": "Բարեւ ուշ եկար",
    "Georgian": "გამარჯობა",
    "Amharic": "ሰላም ነው",
    "Tibetan": "བཀྲ་ཤིས་བདེ་ལེགས",
}


def drawn(text: str, size: int = 40) -> Image.Image:
    """One row as a picture."""
    return letters._drawn(text, size, "white", letters.font(size).getmetrics()[0])


def same(one: Image.Image, two: Image.Image) -> bool:
    return one.size == two.size and one.tobytes() == two.tobytes()


def test_plain_text_looks_as_before(monkeypatch: pytest.MonkeyPatch) -> None:
    """Latin, Greek and Cyrillic letters stay with Pillow, and need no other library."""
    monkeypatch.setitem(sys.modules, "resvg_py", None)
    font = letters.font(30)
    texts = ["Mira: “You're late…” — 5 €", "Élodie, Žofie, Ты опять"]
    if sys.platform in ("darwin", "win32"):  # a font on Linux can be without these signs
        texts += ["Việt", "Hawaiʻi", "Ούτε, ὦ ἄνδρες", "ґанок", "♪ La la ♪ →"]
    for text in texts:
        for mode, back in (("RGB", "navy"), ("RGBA", (0, 0, 0, 150))):
            ours, pillow = Image.new(mode, (500, 60), back), Image.new(mode, (500, 60), back)
            letters.write(ours, (250, 30), text, font, "white", "mm")
            ImageDraw.Draw(pillow).text((250, 30), text, font=font, fill="white", anchor="mm")
            assert same(ours, pillow), text
        assert letters.length(text, font) == font.getlength(text)
        assert letters.depth(text, font) == 30


@fonts
def test_an_accent_of_its_own_is_above_its_letter() -> None:
    """Unicode has no m with a grave accent: Pillow draws the accent at the right of the letter."""
    font = letters.font(40)
    for text in ("m\u0300", "за\u0301мок", "Ọlọ\u0301run", "रमा: m\u0300"):
        pieces = [piece for piece, _ in letters._pieces(text)]
        assert any("\u0300" in one or "\u0301" in one for one in pieces if len(one) > 1), pieces
    letter, row = Image.new("RGB", (80, 80)), Image.new("RGB", (80, 80))
    ImageDraw.Draw(letter).text((20, 20), "m", font=font, fill="white")
    letters.write(row, (20, 20), "m\u0300", font, "white")
    first, top, last, _ = letter.getbbox() or (0, 0, 0, 0)
    left, _, right, _ = row.crop((0, 0, 80, top)).getbbox() or (0, 0, 0, 0)
    assert first < left < right < last
    assert abs(letters.length("m\u0300", font) - (last - first)) < 3  # as wide as the letter alone


@fonts
@pytest.mark.parametrize("name", ["Hindi", "Japanese", "Thai", "Arabic", "English"])
def test_a_long_text_is_measured_row_by_row(name: str, monkeypatch: pytest.MonkeyPatch) -> None:
    """To measure is to draw, and a wide picture takes long: a text of 1000 signs took 12 seconds."""
    seen, length = [], letters.length

    def measure(text: str, font: ImageFont.FreeTypeFont) -> float:
        seen.append(len(text))
        return length(text, font)

    monkeypatch.setattr(letters, "length", measure)
    text = " ".join([LINES.get(name, "You are late again")] * 30)
    rows = letters.wrap(text, letters.font(20), 400)
    assert len(rows) > 6 and " ".join(rows).replace(" ", "").endswith(text[-5:].replace(" ", ""))
    assert sum(seen) <= 5 * len(text) and max(seen) <= 3 * max(map(len, rows))


def test_rows_of_plain_text() -> None:
    font = letters.font(20)
    rows = letters.wrap("You kept the key?\nThen  light the lamp and go", font, 180)
    assert rows[0] == "You kept the key?" and " ".join(rows[1:]) == "Then light the lamp and go"
    assert all(letters.length(row, font) <= 180 for row in rows)
    assert letters.wrap("", font, 180) == [""]
    assert letters.wrap("Jose\u0301", font, 180) == ["José"]  # as a Mac writes it in a file name
    long = "Donaudampfschifffahrtsgesellschaft"  # one word has no place to break
    assert letters.wrap(f"Die {long} ruft", font, 180) == ["Die", long, "ruft"]


@fonts
@pytest.mark.parametrize("name", LINES)
def test_each_alphabet_has_its_own_letters(name: str) -> None:
    """Without the right font each letter is the same empty box."""
    signs = [one for one in LINES[name] if one.isalpha()][:4]
    pictures = {drawn(one).tobytes() for one in signs}
    assert len(pictures) == len(set(signs)) > 1


@fonts
@pytest.mark.parametrize("name", LINES)
def test_a_latin_name_a_song_and_an_emoji_do_not_spoil_a_line(name: str) -> None:
    """The font of an alphabet has no ♪, and another font that has both does not join the letters."""
    line = drawn(LINES[name])
    right = name in ("Arabic", "Hebrew")
    for before, after in (("Mira: ", " ♪"), ("“", "” 🙂 OK!"), ("", "?"), ("2026: ", ", 5 km")):
        text = f"{before}{LINES[name]}{after}"
        if right and after[-1] in "km":
            continue  # the number is a part of the sentence, at its left
        row = drawn(text)
        found = [
            x
            for x in range(row.width - line.width + 1)
            if same(row.crop((x, 0, x + line.width, row.height)), line)
        ]
        assert len(found) == 1, text
        if not right and after.endswith("OK!"):  # nor does the emoji spoil the Latin words
            end = drawn("OK!")
            assert same(row.crop((row.width - end.width, 0, row.width, row.height)), end), text


@fonts
def test_each_sign_has_its_own_picture() -> None:
    """A sign that the Latin font does not have made each letter of the row a box."""
    for signs in ("🙂🎬⭐✅", ("❤️", "👨‍👩‍👧", "👍🏽", "1️⃣"), "₹₽₩₺", "★☆✓✗"):
        assert len({drawn(one).tobytes() for one in signs}) == 4, signs
    price, number = drawn("Only ₹500"), drawn("500")
    assert same(price.crop((price.width - number.width, 0, price.width, price.height)), number)


@fonts
def test_the_signs_of_a_word_join() -> None:
    font = letters.font(40)
    assert letters.length("क्ष", font) < letters.length("क", font) + letters.length("ष", font)
    word = "مرحبا"  # a zero width non-joiner between two letters keeps them apart
    assert letters.length(word, font) < letters.length("\u200c".join(word), font)


@fonts
def test_arabic_goes_from_right_to_left() -> None:
    word = drawn("مرحبا")
    row = drawn("مرحبا.")  # its full stop is at the left
    assert row.width > word.width
    assert same(row.crop((row.width - word.width, 0, row.width, row.height)), word)
    mixed = drawn("Mira: مرحبا")  # the line of an English speaker name starts at the left
    assert same(mixed.crop((mixed.width - word.width, 0, mixed.width, mixed.height)), word)


@pytest.mark.parametrize(
    "row",
    [
        "הנחה של 50%",
        "זה עולה ₪500",
        "זה עולה 500₪",
        "זה עולה 500€",
        "₪1,200.50 זה הרבה",
        "السعر €500 اليوم",
        "من 10% إلى 20%",
    ],
)
def test_a_number_and_its_sign_stay_with_the_words(row: str) -> None:
    """In a part of its own, the sign is on the other side of the number. The order was compared
    with a browser."""
    assert [piece for piece, _ in letters._pieces(row)] == [row]


@pytest.mark.parametrize(
    ("row", "pieces"),
    [
        ("iPhone 15 זה טוב", ["iPhone 15 ", "זה טוב"]),
        ("רשת 5G מהירה", ["רשת", " 5G ", "מהירה"]),
        ("شبكة 5G سريعة", ["شبكة", " 5G ", "سريعة"]),
        ("זה 10km מכאן", ["זה", " 10km ", "מכאן"]),
        ("חם כאן, 5°C היום", ["חם כאן", ", 5°C ", "היום"]),
        ("זה 1.5M צפיות", ["זה", " 1.5M ", "צפיות"]),
        ("في 12:30pm غدا", ["في", " 12:30pm ", "غدا"]),
        ("רק 1,000km מכאן", ["רק", " 1,000km ", "מכאן"]),
        pytest.param("🙂 ₪500 OK", ["🙂", " ₪500 OK"], marks=fonts),
    ],
)
def test_a_number_stays_with_its_latin_word(row: str, pieces: list[str]) -> None:
    """In two parts, 5G is G5 in a line from right to left."""
    assert [piece for piece, _ in letters._pieces(row)] == pieces


@fonts
def test_rows_of_an_alphabet_with_no_spaces() -> None:
    font, text = (
        letters.font(20),
        "また遅いね。「鍵を持っていたの？」嵐の夜に、海へ投げ捨てたと思っていたよ。",
    )
    rows = letters.wrap(text, font, 150)
    assert len(rows) > 3 and "".join(rows) == text
    assert all(letters.length(row, font) <= 150 for row in rows)
    for width in range(60, 200, 7):
        rows = letters.wrap(text, font, width)
        assert not any(row[0] in letters.CLOSES or row[-1] in letters.OPENS for row in rows), width
    thai = "คุณมาสายอีกแล้วฉันคิดว่าคุณโยนกุญแจลงทะเล"  # one part, wider than the row
    rows = letters.wrap(thai, font, 150)
    assert len(rows) > 1 and "".join(rows) == thai
    assert not any(unicodedata.category(row[0]).startswith("M") for row in rows)
    assert letters.wrap("तुम फिर देर से आए", font, 60) != ["तुम फिर देर से आए"]
    assert " ".join(letters.wrap("तुम फिर देर से आए", font, 60)) == "तुम फिर देर से आए"


def test_a_letter_below_another_one_stays_there() -> None:
    """In Khmer and Burmese a sign puts the next letter below: no row ends between them."""
    assert letters._signs("ម្តង") == ["ម្ត", "ង"]
    assert letters._signs("သတ္တိ") == ["သ", "တ္တိ"]


@fonts
def test_each_row_of_a_hebrew_line_starts_at_the_right() -> None:
    """Also a row that starts with a Latin word."""
    rows = letters.wrap("קניתי אתמול iPhone חדש", letters.font(20), 100)
    assert any("iPhone" in row[:7] for row in rows) and all(map(letters._leftward, rows)), rows


@fonts
@pytest.mark.parametrize("name", LINES)
def test_the_box_of_a_subtitle_holds_its_letters(name: str, tmp_path: Path) -> None:
    """In Khmer, Burmese and Telugu some signs go far below the line."""
    font = letters.font(45)
    image = Image.open(_caption(tmp_path / "cue.png", " ".join([LINES[name]] * 3), font, 900))
    edge = [*range(4), *range(image.height - 4, image.height)]
    white = [y for y in edge if any(image.getpixel((x, y))[0] for x in range(image.width))]
    assert image.width <= 900 and not white
    alpha = image.convert("L")  # the letters: the box itself is black
    ink = [y for y in range(image.height) if alpha.crop((0, y, image.width, y + 1)).getbbox()]
    gaps = [b - a for a, b in zip(ink, ink[1:], strict=False) if b - a > 1]
    if name in ("Khmer", "Burmese", "Telugu"):
        assert gaps, "two rows touch"


def test_the_dark_box_stays_under_the_letters() -> None:
    image = Image.new("RGBA", (300, 80), (0, 0, 0, 150))
    letters.write(image, (150, 40), "रमा ★", letters.font(30), "white", "mm")
    assert image.getchannel("A").getextrema() == (150, 255)


@fonts
@pytest.mark.parametrize("line", ["שלום.", "שלום Mira."])
def test_the_full_stop_of_a_hebrew_line_is_at_the_left(line: str) -> None:
    row = drawn(line)
    stop = row.crop((0, 0, 4, row.height)).getbbox()
    assert stop and stop[3] - stop[1] < 12  # only the dot, and no letter


@fonts
def test_a_sign_as_wide_as_a_sentence_is_whole() -> None:
    for sign in ("﷽", "ஔ"):
        assert drawn(sign * 25).width > 20 * drawn(sign).width


def test_a_text_is_no_part_of_the_drawing(tmp_path: Path) -> None:
    """A script from another person must not show a file of this computer."""
    Image.new("RGB", (60, 60), "red").save(tmp_path / "secret.png")
    picture = f'<image href="{tmp_path / "secret.png"}" width="60" height="60"/>'
    row = drawn(f"र</text>{picture}<text>& र").convert("RGB")
    assert not any(red > 100 > green for _, (red, green, _) in row.getcolors(1 << 24) or ())


@fonts
def test_a_sign_that_no_file_can_hold_stops_nothing() -> None:
    assert same(drawn("नमस्ते\x01"), drawn("नमस्ते"))
    assert drawn("\x01").width == 1
