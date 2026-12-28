"""Scripts to OLF scenes and shots (Claude Design screens 1 and 5; COREPRODUC-547, -548).

``parse`` reads Fountain or plain text in any alphabet, without AI: a scene heading starts a scene,
a character cue (``speaker``) starts a dialogue line, and each action sentence or dialogue line
becomes one shot, numbered in steps of 10 when written. A paragraph that starts with a shot tag,
``[WS 24mm 4s] The lamp turns.``, is one shot with that framing, lens and length. A text model
(``t2t``) writes tagged scripts: "Shot list from script" asks it to split a script into shots, and
"Draft from idea" asks it for a script. A model's reply is parsed like any script, and each new
file is checked against the OLF schema before it is written.
"""

from __future__ import annotations

import itertools
import logging
import re
import unicodedata
import uuid
from typing import Any

from ruamel.yaml.scalarstring import LiteralScalarString

from vinci_olf.author import _list_value, add_template
from vinci_olf.edit import _save
from vinci_olf.names import (
    HIDDEN,
    TITLES,
    Names,
    capital,
    capitals,
    first_name,
    free_id,
    id_words,
    mentioned,
    proper,
    same,
    slug,
    tokens,
    whole_names,
    words,
)
from vinci_olf.project import OlfError, Project, write
from vinci_olf.render import run_one
from vinci_olf.validate import schema_errors
from vinci_olf.world import cast_of

log = logging.getLogger(__name__)
TAGS = {
    "EWS": "extreme_wide",
    "WS": "wide",
    "MS": "medium",
    "MCU": "medium_close",
    "CU": "close_up",
    "ECU": "extreme_close_up",
    "INS": "insert",
}
ABBR = {framing: tag for tag, framing in TAGS.items()}
LENSES = {  # the lens a framing usually gets (design: WS 24mm, MS 35mm, CU 50mm, ECU 85mm)
    "extreme_wide": "24mm",
    "wide": "24mm",
    "medium": "35mm",
    "medium_close": "50mm",
    "close_up": "50mm",
    "extreme_close_up": "85mm",
    "insert": "85mm",
}
HEADING = re.compile(
    r"^(?:\.(?=\w)|(?P<io>INT\.?/EXT|EXT\.?/INT|I/E|INT|EXT|EST)[.\s])\s*(?P<rest>.+)$", re.I
)
SPLIT = re.compile(r"(.*)\s[-–—]\s(.*)")  # LAMP ROOM - NIGHT: the last dash of a heading
# The signs of a name in capitals.
LOUD = re.compile(r"[^\W\d_](?:[^\W_]|[\u0300-\u036f .'’·#№°\-])*")
LETTERS = r"[^\W\d_](?:[^\W\d_]|[\u0300-\u036f])*"  # a digit ends a word: Guard 2B, R2D2
# In an alphabet with no capitals: what is between two words of a name (डॉ. आहूजा, ジョン・スミス,
# 约翰·史密斯, ד"ר לוי, גב' כהן, בת־שבע), and what can be the end of one (ג׳ורג׳, นาย ก.).
BETWEEN = re.compile(r"[.॰'’׳]? #?|[\u3000・·་'’׳\"״־.-]")
END = re.compile(r"['’׳]$|(?<=[\s.]\w)\.$")
KATAKANA = re.compile("[ァ-ヺー]+")  # one word, also when it is long: シュワルツェネッガー
# Hidden signs of a text from Word or a web page: the next letters go to the right, or to the left.
DIRECTION = re.compile("[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]")
NOTE = re.compile(r"\s*[(（][^()（）]*[)）]$")  # after the name: (V.O.), (into phone)
# A part of such a note that says: nobody sees who speaks. ``OFF`` only alone: not (off his look).
OUTSIDE = re.compile(
    r"\b(?:(?i:v\. ?o|o\. ?[sc]|v/o|o/[sc]|voice[ -]?over|off[ -]?(?:screen|camera|stage))"
    r"|VO|OS|OC)\b|^(?i:off|vo|os|oc)$"
)
AIMED = re.compile(r"\b(?:to|at|towards?|look(?:s|ing)?)\b", re.I)  # (to Tom, off screen)
HOW = re.compile(r"[(（](.*)[)）]")  # a line between the name and the words: (quietly)
PAUSES = {"", "beat", "pause", "a beat", "a pause", "long pause", "then", "continuing", "cont'd"}
TAG = re.compile(
    r"^\[(?P<abbr>[A-Z]{2,3})(?:\s+(?P<lens>\d+mm))?(?:\s+(?P<sec>\d+(?:\.\d+)?)s)?\]\s*"
)
SENTENCE = re.compile(  # the gaps after a sentence (`_sentences` drops one before a small letter)
    r"(?<=[.!?])\s+(?=[\"'(¿¡«“‘„]|[^\W\d_])|(?<=[।॥۔؟])\s+|(?<=[。！？])\s*(?![\s。！？」』）”’])"
)
OWN_STOP = re.compile("[।॥۔。]")  # in a text with one, a point is only in a short form: एस. के. राव
# Short forms whose point is no end of a sentence: il sig. Rossi, los EE. UU., p. ej. Manzanas, and
# the letters S, M, L, N and R of a name in Tamil, Telugu, Kannada and Malayalam: எஸ். ராஜா. The last
# three only with their capital: "av." ends a sentence in Swedish, and "eng." in German.
SHORT = TITLES | set(
    "sig ing пр ee ej எஸ் எம் எல் என் ஆர் ఎస్ ఎం ఎల్ ఎన్ ఆర్ ಎಸ್ ಎಂ ಎಲ್ ಎನ್ ಆರ್ എസ് എം എൽ എൻ ആർ".split()
)
CAPITAL = {"Av", "Cad", "Eng"}
ARTICLE = re.compile(r"^(?:\w*l|d|un)['’](?=\w\w)", re.I)  # l'ing. Bianchi, dell'avv. Rossi
LAST = re.compile(r"(?:\d ?[ap]\. ?m|\bт\. ?[дп])\.$", re.I)  # It is 7 a.m. Mira wakes up.
# After a letter with its point one of these starts a sentence: She holds up option B. The crowd...
START = re.compile("(?:The|An?|He|She|It|They|His|Her|Their|Nobody|Everyone|Then) ")
# With one of these a sentence of two words shows nothing new: No answer. Kimse yok. कुछ नहीं।
NO = set(
    "no not nichts kein keine rien niente нет yok tidak không لا نہیں नहीं नाही না নেই ਨਹੀਂ નહીં "
    "இல்லை లేదు ಇಲ್ಲ ഇല്ല 없다 없었다".split()
)
JOINED = (  # alphabets with no space between the words, and how many letters make one
    (re.compile("[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]"), 2),  # Japanese, Chinese
    (re.compile("[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]"), 5),  # Thai, Lao, Burmese, Khmer
)
SKIP = re.compile(
    r"^(?:[A-Z0-9\s.']+TO:|FADE\s(?:IN|OUT|TO\sBLACK)[.:]?|>.*<|={3,}|#.*)$"
)  # transitions, centered, breaks
# Words for the edit, which are no picture: as they are written there, or in capitals before more.
MONTAGE = r"(?:BEGIN )?(?:MONTAGE|SERIES OF SHOTS)"
EDIT = rf"(?:{MONTAGE}|END (?:OF )?(?:MONTAGE|SERIES(?: OF SHOTS)?)|INTERCUT|BACK TO SCENE)"
ASIDE = re.compile(rf"^(?:{EDIT}\b|(?i:{EDIT})[.:]?$|(?i:the end)[.!]?$)")
LAST_WORD = re.compile(r"^(?:fin|ende)[.!]?$", re.I)  # with words below it, FIN is a person
# MONTAGE - Mira runs. She falls.
IN_ONE = re.compile(rf"^({EDIT})\s*[-–—:.…]+\s*(?=.*[^\W\d_].*[.!?…।॥۔؟。！？])(.+)$")
# The mark of an item in a list: `-- `, `• `, `A) `, `1. `. A dash before a number is a minus.
ITEM = re.compile(r"^(?:--|[•*]|[A-Z]\)|\d{1,2}[.)]|[-–—](?!\s*\d))\s+(?=\S)")
TITLE_KEY = re.compile(
    r"^(?:title|credit|authors?|source|draft date|contact|notes|copyright):", re.I
)
MAX_SCRIPT = 200_000  # characters of one script
MOST = 8.0  # seconds of a shot with a voice from outside the picture
SPOKEN = "anime/kuchipaku-hold"  # the camerawork of a line in a 2D anime show
SHOTS_SYSTEM = (
    "You turn film scripts into shot lists. Reply with the script only, in Fountain. Keep every "
    "scene heading and every dialogue block (character cue, parenthetical, line) as written. "
    "Replace each action paragraph with one paragraph per shot, and start each shot paragraph "
    "with a tag [FRAMING LENS SECONDSs], for example [WS 24mm 4s]. FRAMING is one of "
    "EWS, WS, MS, MCU, CU, ECU, INS. Use only these lenses: {lenses}. Add no other text."
)
DRAFT_SYSTEM = (
    "You write short episode scripts in Fountain for an animated show. Reply with the script "
    "only: scene headings (INT. or EXT. PLACE - TIME, with TIME in English), action paragraphs, "
    "and dialogue blocks with the character cue in capitals (in an alphabet with no capitals, @ "
    "before the name). Write 2 or 3 scenes and less than 300 words. Use these characters when they "
    "fit: {cast}."
)


def _count(text: str) -> int:
    """How many words a text has, also in an alphabet with no space between them."""
    return len(text.split()) + sum(len(one.findall(text)) // size for one, size in JOINED)


def _loud(text: str) -> bool:
    """True for a text in capitals, of any alphabet that has them. ``WEIß`` is one too."""
    text = text.replace("ß", "ẞ")
    return text == text.upper() != text.lower()


def speaker(line: str) -> str:
    """The name that a character cue gives, or "" for a line that is no cue.

    A cue is a name in capitals of any alphabet (``JOSÉ (into phone)``), or ``@`` and a name as it
    is written (``@Žofie``). An alphabet with no capitals has only the form: at most four words, and
    no sign of a sentence (``रमा``).

    Bug fixed (since the first script import, each time, 0 reports, COREPRODUC-1035): only A to Z
    were capitals, and only ``(V.O.)`` was a note. So what JOSÉ, АННА, ``MAN #1`` or ``MIRA (into
    phone)`` said was a picture of an action, with no voice.
    """
    name = line.replace("\u00a0", " ").rstrip("^ ")  # ^: two people speak at the same time
    asked = name.startswith("@")
    name = name.removeprefix("@").strip()
    # After @, only a note in capitals is no part of the name: Anna (old) is not Anna.
    while (note := NOTE.search(name)) and (not asked or _loud(note[0]) or _outside(note[0])):
        name = name[: note.start()]
    if _loud(name):
        fine = bool(LOUD.fullmatch(name))
    else:
        parts = KATAKANA.sub("a", name).split()
        fine = len(parts) <= 4 and _count("".join(parts)) <= 5
        fine = fine and name.title() == name.lower() and any(map(str.isalpha, name))
        fine = fine and BETWEEN.sub("-", END.sub("", HIDDEN.sub("", name))) == tokens(name)
    return name if words(name) and (asked or fine) else ""


def _outside(line: str) -> str:
    """The note of a cue that says that nobody sees who speaks, else "": ``(V.O.)``, ``(O.S.,
    muffled)``. A person who speaks ``(into the phone)`` or ``(to Tom, off screen)`` is seen."""
    for found in re.finditer(r"[(（][^()（）]*[)）]", line):
        words = unicodedata.normalize("NFKC", found[0])[1:-1]  # some type Ｖ.Ｏ. in Japanese
        for part in re.split(r"[,;]", words):
            says = OUTSIDE.search(part.strip())
            if says and not AIMED.search(words[: words.index(says[0])]):
                return found[0]
    return ""


def _how(row: str) -> str:
    """How somebody speaks, from the note below their name: ``(V.O., quiet)`` is ``quiet``."""
    note = row[1:-1]
    if _outside(row):
        parts = [one.strip() for one in re.split(r"[,;]", note)]
        note = ", ".join(one for one in parts if one and not _outside(f"({one})"))
    return note.strip()


def _dotted(text: str) -> str:
    """The text with one sign for the small letter of the Turkish İ, which Python writes as two."""
    return unicodedata.normalize("NFC", text.replace("i\u0307", "i"))


def _turkish(text: str) -> dict[str, str]:
    """The words of a script in Turkish, by their form for a comparison, else {}. A name in Turkish
    in an English script does not make it one."""
    if text.count("ı") * 5 <= text.count("i"):
        return {}
    return {words(one): one for one in re.findall(LETTERS, text) if one != one.upper()}


def _lower(text: str, turkish: dict[str, str]) -> str:
    """A text in small letters. In Turkish the I of ``HANIM`` is ı, but not the one of ``MICHAEL``:
    as the script writes the word in another place, else ı."""
    if not turkish:
        return text.lower()

    def small(one: re.Match[str]) -> str:
        return turkish.get(words(one[0]), one[0].replace("I", "ı")).lower()

    return re.sub(LETTERS, small, text)


def _written(cue: str, turkish: dict[str, str]) -> str:
    """The name of a cue, as it is written: ``MIRA'S MOTHER`` -> ``Mira's Mother``. One in an
    alphabet with no capitals stays, with its Latin letters: ``店員A``."""
    if not _loud(cue) or any(unicodedata.category(one) == "Lo" for one in cue):
        return cue
    # `str.title` writes Ọlọ́Run: an accent of its own ends the word there.
    name = re.sub(LETTERS, lambda one: capital(_lower(one[0], turkish)), cue)
    return re.sub(r"(?<=['’])S\b|(?<=\d)(St|Nd|Rd|Th)\b", lambda one: one[0].lower(), _dotted(name))


def cue(name: str) -> str:
    """The line that makes a person speak: ``speaker`` reads the name from it."""
    loud = capitals(name)
    return loud if speaker(loud) == loud else f"@{name}"


def _short_form(text: str, after: str) -> bool:
    """True when a text ends with a short form and its point, which is no end of a sentence before
    ``after``: a title (``Dr.``, ``डॉ.``), an initial (``А. С. Пушкин``) or a form with more points
    (``U.S.``, ``น.ส.``)."""
    word = ARTICLE.sub("", text.split()[-1].lstrip("\"'(¿¡«“‘„"))
    if not word.endswith(".") or LAST.search(text):
        return False
    *more, last = word[:-1].split(".")
    if more:  # `He waits...` has no letters between its points
        short = all(0 < sum(map(str.isalpha, one)) < 4 for one in (*more, last))
    else:
        # One letter, in Tamil, Telugu, Kannada and Malayalam also with its marks (கே. ராஜா), and in
        # Arabic after "and" (ود. ليلى). In Korean, Japanese and Chinese it is a word: 비. (rain).
        one = last.removeprefix("و")
        if "\u0b80" <= one[:1] < "\u0d80":
            one = "".join(sign for sign in one if unicodedata.category(sign)[0] != "M")
        short = len(one) == 1 and one.isalpha() and one < "\u3000"
    return (short and not START.match(after)) or words(last) in SHORT or last in CAPITAL


def _sentences(text: str) -> list[str]:
    """The sentences of an action. ``3.5 m``, ``e.g. this`` and a short form stay whole.

    A sentence of one word goes with the one before it, and the first one with the next; one of two
    words does it with a ``NO``. Bug fixed (in every version with a script import, 0 reports,
    COREPRODUC-1039): "She opens her bag. Nothing." made a shot of "Nothing.", with a picture and a
    video to pay. A number is no word: "Day 3." waits for the next sentence. "Doors slam. Tom runs."
    are two shots.
    """
    out, start, own = [], 0, OWN_STOP.search(text)
    for gap in SENTENCE.finditer(text):
        said = text[max(start, gap.start() - 40) : gap.start()]  # its last word is enough
        after = text[gap.end() : gap.end() + 10]
        if after[:1].islower() or _short_form(said, after):
            continue
        if own and said.endswith("."):
            continue
        out.append((start, gap.start()))
        start = gap.end()
    whole: list[tuple[int, int, bool]] = []  # where a shot starts and ends, and if it waits
    for one, end in (*out, (start, len(text))):
        said = text[one:end]
        if not said.strip():
            continue
        count = sum(not one.strip(".,").isdigit() for one in said.split())
        count -= count == 2 and not NO.isdisjoint(words(said).split("-"))
        word = count < 2 and all(len(one.findall(said)) <= size for one, size in JOINED)
        if whole and (word or whole[-1][2]):  # with the sentence before it
            one, _, before = whole.pop()
            word = word and before
        whole.append((one, end, word))
    return [text[one:end].strip() for one, end, _ in whole]


def _heading(line: str) -> dict[str, Any] | None:
    """``INT. LAMP ROOM - NIGHT`` as heading, place, interior and time; None for other lines."""
    match = HEADING.match(line)
    if not match:
        return None
    rest = re.sub(r"\s*#[^#]*#$", "", match["rest"]).strip()  # a scene number: #12#
    place, time = found.groups() if (found := SPLIT.fullmatch(rest)) else (rest, "")
    inside = (match["io"] or "").upper().startswith(("INT", "I/E"))
    return {"heading": line.strip(), "place": place.strip(), "inside": inside, "time": time.strip()}


def _tag(text: str) -> tuple[dict[str, Any], str]:
    """The shot tag that a text starts with (``framing``, ``lens``, ``seconds``; empty without one),
    and the text after it."""
    found = TAG.match(text)
    if not found or not (found["abbr"] in TAGS or found["lens"] or found["sec"]):
        return {}, text  # "[TV] The news." is no tag
    tag = {"framing": TAGS.get(found["abbr"]), "lens": found["lens"]}
    tag["seconds"] = float(found["sec"]) if found["sec"] else None
    return tag, text[found.end() :].strip()


def _starts(text: str, at: int) -> bool:
    """True when the tag at this place starts a shot. With no lens and no seconds, one in the middle
    of a sentence is a part of it: ``Write [MS] Sol on the door.`` At the start of a line it is one.

    Bug fixed (in each version with tags, found in a review on 2026-12-28, 0 reports,
    COREPRODUC-1047): after ``؟``, ``۔``, ``」``, ``』`` and ``»``, and at the start of a line, it
    was a word of the picture before it."""
    tag, before = _tag(text[at:])[0], text[:at].rstrip()
    own = tag.get("lens") or tag.get("seconds") or text[:at].rstrip(" ").endswith("\n")
    return bool(tag and (own or not before or before[-1] in ".!?…:।。！？؟۔\"”’)]」』»"))


def _shots(text: str) -> list[tuple[dict[str, Any], str]]:
    """A paragraph or a speech, with its line breaks, as its shots: ``(tag, text)``. Each tag starts
    one, and the text before the first tag has none. Of two tags with nothing between them, the
    second one counts."""
    starts = [at.start() for at in re.finditer(r"\[", text) if _starts(text, at.start())]
    cuts = [0, *starts, len(text)]
    pieces = [_tag(text[a:b].replace("\n", " ").strip()) for a, b in itertools.pairwise(cuts)]
    last = len(pieces) - 1
    return [(tag, one) for n, (tag, one) in enumerate(pieces) if one or (tag and n == last)]


def _cue(line: str) -> tuple[str, dict[str, Any], str]:
    """The name of a speaker (``speaker``), the tag beside it, and the line without that tag:
    ``MIRA [CU 50mm 3s] (V.O.)``.

    Bug fixed (in each version with tags, found in a review on 2026-12-28, 0 reports,
    COREPRODUC-1047): a tag before the name or its note made a silent picture ``MIRA You are late.``
    """
    tag: dict[str, Any] = {}
    for found in re.findall(r"\[[^\[\]]*\]", line):
        if one := _tag(found)[0]:
            tag, line = one, " ".join(line.replace(found, " ").split())
    return speaker(line), tag, line


def _no_picture(rows: list[str]) -> bool:
    """True when the first row is a word for the edit: ``CUT TO:``, ``SERIES OF SHOTS``, ``FIN``."""
    alone = len(rows) == 1 and LAST_WORD.match(rows[0])
    return bool(SKIP.match(rows[0]) or ASIDE.match(rows[0]) or alone)


def _in_one(row: str) -> tuple[str, str] | None:
    """A word for the edit and the action behind it, else None: ``BACK TO SCENE - Tom brakes.``
    ``INTERCUT - INT. CAR / INT. HOUSE`` has two places, and no action."""
    if not (found := IN_ONE.match(row)):
        return None
    word, rest = found.groups()
    return None if word == "INTERCUT" and (_loud(rest) or _heading(rest)) else (word, rest)


def _aside(row: str) -> bool:
    """True for a word for the edit with more behind it than a name in capitals. It can be a title
    or an action, so who sent the script must know that it makes no shot: ``MONTAGE - Tom cries``.
    """
    rest = row[found.end() :] if (found := re.match(rf"{EDIT}\b", row)) else ""
    return any(map(str.isalpha, rest)) and not _loud(rest)


def _blocks(text: str) -> list[tuple[str, list[str]]]:
    """The paragraphs of a script, each as ``(list mark, rows)``. A heading, a word for the edit and
    a tag with no words are alone, and so is each item of a list: a list of shots needs no empty
    lines. Two items make a list, or a montage above one.

    Bug fixed (since the first script import, found in a real test on 2026-12-28, 0 reports,
    COREPRODUC-1047): ``SERIES OF SHOTS`` and ``THE END`` were pictures of words, and ``-- `` was in
    the words of a picture.
    """
    blocks: list[list[str]] = []
    for block in re.split(r"\n\s*\n", text):
        rows = [row.strip() for row in block.split("\n") if row.strip()]
        while rows:
            if found := _in_one(rows[0]):
                rows[:1] = found
            tag, words = _tag(rows[0])
            alone = _heading(rows[0]) or _no_picture(rows) or (tag and not words)
            blocks.append(rows[: 1 if alone else None])
            rows = rows[len(blocks[-1]) :]
    items, at = {0: 0}, 0  # how many each scene has
    spoken = [len(rows) > 1 and bool(_cue(rows[0])[0]) for rows in blocks]
    for rows, says in zip(blocks, spoken, strict=True):
        at += bool(_heading(rows[0]))
        items[at] = items.get(at, 0) + (0 if says else sum(bool(ITEM.match(row)) for row in rows))
    out: list[tuple[str, list[str]]] = []
    at, listed = 0, items[0] > 1
    for rows, says in zip(blocks, spoken, strict=True):
        if _heading(rows[0]):
            at += 1
            listed = items[at] > 1
        listed = listed or bool(re.match(MONTAGE, rows[0], re.I) and _no_picture(rows))
        starts = [n for n, row in enumerate(rows) if n == 0 or (listed and ITEM.match(row))]
        for a, b in itertools.pairwise([0, len(rows)] if says else [*starts, len(rows)]):
            mark = ITEM.match(rows[a]) if listed and not says else None
            first = rows[a][mark.end() :] if mark else rows[a]
            out.append((mark[0] if mark else "", [first, *rows[a + 1 : b]]))
    return out


def parse(text: str) -> list[dict[str, Any]]:
    """Split a script into scenes of beats, without AI.

    A tag before the words of a line, beside the name of who speaks, or alone above a shot, is the
    one of that shot, and nobody speaks a tag. Bugs fixed (in each version, found in a real test on
    2026-12-28 and in a review, 0 reports): the first was spoken, the last made an empty shot, and
    one directly above a name made a silent picture ``MIRA You are late.`` So a spoken line could
    get no length of its own in the plan.

    Returns:
        ``[{"heading", "place", "inside", "time", "script", "asides", "beats"}]``. ``asides`` has
        the lines for the edit whose words make no shot (``_aside``). A beat is an action
        ``{"action", "tag"}`` or a line ``{"speaker", "line", "delivery"?, "tag"?, "outside"?}``;
        ``tag`` holds the shot tag's ``framing``, ``lens`` and ``seconds`` (empty without one), and
        ``outside`` is true for a voice from outside the picture (``(V.O.)``). Text before the
        first heading, or a script without headings, is one scene with no heading.

    Raises:
        OlfError: The script is longer than 200,000 characters.
    """
    text = str(text or "")
    if len(text) > MAX_SCRIPT:
        raise OlfError(f"a script can have at most {MAX_SCRIPT:,} characters")
    body = unicodedata.normalize("NFC", DIRECTION.sub("", text).replace("\r\n", "\n"))
    body = re.sub(r"/\*.*?\*/|\[\[.*?\]\]", "", body, flags=re.S)
    scenes: list[dict[str, Any]] = []
    for mark, rows in _blocks(body):
        # Before the first scene: the title page and FADE IN.
        if not scenes and (TITLE_KEY.match(rows[0]) or _no_picture(rows)):
            continue
        if head := _heading(rows[0]):
            scenes.append(head | {"blocks": [], "asides": [], "beats": []})
            continue
        if not scenes:
            scenes.append(
                {
                    "heading": None,
                    "place": "",
                    "inside": False,
                    "time": "",
                    "blocks": [],
                    "asides": [],
                    "beats": [],
                }
            )
        blocks, beats = scenes[-1]["blocks"], scenes[-1]["beats"]
        if _no_picture(rows):
            blocks.append(rows[0])
            scenes[-1]["asides"] += [rows[0]] if _aside(rows[0]) else []
            continue
        # A line that is only a tag says how the next shot looks (an empty shot if none comes). One
        # that has a tag of its own keeps that.
        over = beats.pop()["tag"] if beats and beats[-1].get("action") == "" else {}
        who, own, name = _cue(rows[0]) if len(rows) > 1 else ("", {}, "")
        if who:
            lines = _shots("\n".join(r for r in rows[1:] if not HOW.fullmatch(r)))
            how = next(filter(None, (_how(r) for r in rows[1:] if HOW.fullmatch(r))), "")
            # Bug fixed (since the first script import, found in a review on 2026-12-28, 0 reports,
            # COREPRODUC-1047): with (O.S.) on the row below the name, the picture showed her.
            below = itertools.takewhile(HOW.fullmatch, rows[1:])
            outside = any(map(_outside, [name, *below]))
            if lines:
                lines[0], over = (lines[0][0] or own or over, lines[0][1]), {}
            for tag, said in lines:
                if said:
                    line: dict[str, Any] = {"speaker": who, "line": said, "delivery": how}
                    line |= {"tag": tag, "outside": outside}
                    beats.append({key: one for key, one in line.items() if one})
            plain = [name, *(" ".join(one for _, one in _shots(row)) for row in rows[1:])]
            blocks.append("\n".join(row for row in plain if row))  # the scene's script has no tags
            beats += [{"action": "", "tag": over}] if over else []  # nobody spoke: for the next one
            continue
        shots = _shots("\n".join(rows))
        if over and not shots[0][0]:
            shots[0] = (over, shots[0][1])
        has_tags = any(tag for tag, _ in shots)
        words = " ".join(one for _, one in shots) if has_tags else "\n".join(rows)
        blocks.append(f"{mark}{words}" if words else "")
        for tag, action in shots:
            # A model's shot and an item of a list: all of it is one shot.
            parts = [action] if tag or mark else _sentences(action)
            beats += [{"action": one, "tag": tag} for one in parts]
    for scene in scenes:
        scene["script"] = "\n\n".join(block for block in scene.pop("blocks") if block)
    return scenes


def _frame(beat: dict[str, Any], first: bool) -> tuple[str, float, str]:
    """Framing, seconds and lens of one beat: its tag, else a wide first shot, a medium action
    and a close-up line. A line lasts about 2.5 words a second; an action, 3 words plus 1 s."""
    tag = beat.get("tag") or {}
    count = _count(str(beat.get("line") or beat.get("action") or ""))
    if "line" in beat:
        framing, seconds = "close_up", min(max(count / 2.5 + 0.5, 1.5), 8.0)
    else:
        framing, seconds = "wide" if first else "medium", min(max(count / 3 + 1, 2.0), 6.0)
    framing = tag.get("framing") or framing
    seconds = round((tag.get("seconds") or seconds) * 2) / 2
    return framing, seconds, tag.get("lens") or LENSES[framing]


def _pictures(
    beats: list[dict[str, Any]], ids: dict[str, str], everyone: dict[str, str]
) -> list[dict[str, Any]]:
    """The shots of a scene. Each action is one, and so is each line of a person in the picture.

    A line from outside is heard over the picture before it, and the first one of a scene over the
    next action. It gets a shot of its own when it has a shot tag, when the shot would be longer
    than ``MOST``, and when its speaker is in that picture: the format says who is outside only by
    leaving them out of the shot's ``characters`` (SPEC.md, Dialogue).

    Bug fixed (since the first script import, found in a real test on 2026-12-28, 0 reports,
    COREPRODUC-1047): such a line was a close-up of a person who must not be seen.

    Args:
        beats: The beats of the scene (``parse``).
        ids: The ID of each speaker, by the name of the cue.
        everyone: The people that an action can name, ID -> name.

    Returns:
        For each shot: ``beat``, ``lines``, ``seconds``, ``people`` (who is surely in the picture:
        the speaker, or the ones that the last action with a name has) and ``apart``: a line from
        outside has it alone, so nobody else is in it.
    """
    rows: list[dict[str, Any]] = []
    waits: list[dict[str, Any]] = []
    around: list[str] = []

    def over(line: dict[str, Any]) -> None:
        who, seconds = ids[line["speaker"]], _frame(line, False)[1]
        if rows and not line.get("tag") and who not in rows[-1]["people"]:
            last = rows[-1]
            whole = max(last["own"], last["heard"] + seconds)
            if whole <= max(MOST, last["seconds"]):
                last["lines"].append(line)
                last |= {"heard": last["heard"] + seconds, "seconds": whole}
                return
        people = [one for one in around if one != who]
        rows.append({"beat": line, "lines": [line], "own": 0.0, "heard": seconds, "apart": True})
        rows[-1] |= {"seconds": seconds, "people": people}

    def flush() -> None:
        while waits:
            over(waits.pop(0))

    for beat in beats:
        if beat.get("outside"):
            if rows or beat.get("tag"):
                flush()
                over(beat)
            else:
                waits.append(beat)
            continue
        spoken = "line" in beat
        people = [ids[beat["speaker"]]] if spoken else mentioned(beat["action"], everyone) or around
        if spoken or any(ids[line["speaker"]] in people for line in waits):
            flush()
        seconds, around = _frame(beat, not rows)[1], people
        rows.append({"beat": beat, "lines": [beat] if spoken else [], "apart": False})
        rows[-1] |= {"own": 0.0, "heard": seconds} if spoken else {"own": seconds, "heard": 0.0}
        rows[-1] |= {"seconds": seconds, "people": people}
        flush()
    flush()
    return rows


def called(name: str) -> str:
    """What the words of a shot call a person: ``Mira`` for Mira Sol, but ``Old Thomas``."""
    first = first_name(name)
    return first if name.startswith(first) else name


def spoken_words(line: dict[str, Any], people: dict[str, str], place: str) -> str:
    """The words of the picture of a line: who speaks and what they do meanwhile. For a voice from
    outside they say who listens, or the place when nobody is there.

    Args:
        line: The line, as a shot has it.
        people: Who is in the picture, ID -> what they are called.
        place: The name of the place, or "".
    """
    if name := people.get(line["speaker"]):
        # What she does meanwhile is in the picture. Bug fixed (in each version, found in a real
        # test on 2026-12-28, 0 reports): "(tired)" made "Mira tireds.", and "(looks at the
        # drawing)" was not in the picture at all.
        how = str(line.get("delivery") or "")
        return f"{name} speaks{'' if how.lower().strip(' .') in PAUSES else f' ({how})'}."
    *more, last = people.values() or [""]
    if more:
        return f"{', '.join(more)} and {last} listen."
    return f"{last} listens." if last else f"{place or 'The place'}, with nobody in it."


def usual_words(p: Project, shot_id: str) -> list[str]:
    """The words that ``preview`` gives the picture of a shot where somebody speaks, for its people
    of now: one for each way that a cue calls a person. [] when nobody speaks."""
    said = [line for line in p.docs[shot_id].data.get("dialogue") or [] if isinstance(line, dict)]
    if not said:
        return []
    names, scene = bible_names(p), p.docs.get(shot_id.rsplit("/", 1)[0])
    place = names["locations"].get(str((scene.data if scene else {}).get("location")), "")
    cast = {key: names["characters"].get(key, key) for key in cast_of(p, shot_id)}
    return [
        spoken_words(said[0], {key: call(name) for key, name in cast.items()}, place)
        for call in (called, str, first_name)
    ]


def follow_cast(p: Project, shot_id: str, was: list[str]) -> str | None:
    """The new words of a shot's picture after a change of who is in it: "Mira speaks." is no
    picture of a shot that she is not in. None when the words stay, as all words do that are not the
    ones of the script reader.

    Args:
        p: The show with the new cast.
        shot_id: The shot.
        was: ``usual_words`` from before the change.
    """
    old = p.docs[shot_id].data.get("description")
    pairs = zip(was, usual_words(p, shot_id), strict=False)  # none when its lines went too
    return next((new for one, new in pairs if one == old != new), None)


def shot_tag(shot: dict[str, Any], seconds: float | None = None) -> str:
    """The tag of a shot, ``[WS 24mm 4s]``. ``seconds``: another length."""
    camera, length = shot.get("camera") or {}, str(shot.get("duration") or "")
    length = length if seconds is None else f"{seconds:g}s"
    tag = ABBR.get(str(camera.get("framing")), "MS")
    tag += f" {camera['lens']}" if re.fullmatch(r"\d+mm", str(camera.get("lens"))) else ""
    return f"[{tag} {length}]" if re.fullmatch(r"\d+(\.\d+)?s", length) else f"[{tag}]"


def shot_text(
    shot: dict[str, Any], cast: list[str], names: dict[str, str], scene: list[str], place: str
) -> str:
    """A shot as the words of a script. ``preview`` reads the same shot from them.

    Args:
        shot: ``description``, ``duration``, ``camera`` and ``dialogue``.
        cast: Who is in its picture. A speaker who is not in it is a voice from outside.
        names: The names of the characters.
        scene: The ``characters`` of its scene: one of them is off screen (O.S.), another speaker is
            a voice over (V.O.).
        place: The name of the scene's place.
    """
    lines = [line for line in shot.get("dialogue") or [] if isinstance(line, dict)]
    outside = [str(line.get("speaker")) not in cast for line in lines]
    out: list[str] = []
    people = {key: called(names.get(key, key)) for key in cast}
    apart = bool(lines) and shot.get("description") == spoken_words(lines[0], people, place)
    if not lines or (outside[0] and not apart):
        out.append(f"{shot_tag(shot)} {shot.get('description')}")
    for n, line in enumerate(lines):
        who, tag = str(line.get("speaker")), ""
        if not out and all(outside[1:]):  # the first line has the tag: the others add their length
            length = re.fullmatch(r"(\d+(?:\.\d+)?)s", str(shot.get("duration") or ""))
            rest = sum(_frame(one, False)[1] for one in lines[1:])
            tag = shot_tag(shot, max(float(length[1]) - rest, 0.5) if length and rest else None)
            # A line that is as the rules make it has no tag: other words of it get another length.
            framing, seconds, lens = _frame(line, False)
            usual = (f"[{ABBR[framing]} {lens} {seconds:g}s]", f"[{ABBR[framing]} {seconds:g}s]")
            tag = "" if tag in usual and not outside[0] else f"{tag} "
        note = "" if not outside[n] else " (O.S.)" if who in scene else " (V.O.)"
        how = f"\n({line['delivery']})" if line.get("delivery") else ""
        out.append(f"{cue(names.get(who, who))}{note}{how}\n{tag}{line.get('line')}")
    return "\n\n".join(out)


def tagged(text: str) -> str:
    """The script with each action paragraph replaced by tagged shots (the rules' shot list).

    The demo text model answers "Shot list from script" with this, so a $0 run takes the same
    path as a real model.
    """
    lenses = [*LENSES.values(), *re.findall(r"\b\d+mm\b", str(text or ""))]
    view, out = preview(text, lenses=lenses), list[str]()
    names = {row["id"]: row["name"] for row in view["characters"]}
    places = {row["id"]: row["name"] for row in view["locations"]}
    for scene, parsed in zip(view["scenes"], parse(text), strict=True):
        out += [parsed["heading"]] if parsed["heading"] else []
        cast, place = scene["characters"], places.get(scene["location"], "")
        for shot in scene["shots"]:
            out.append(shot_text(shot, shot.get("characters", cast), names, cast, place))
    return "\n\n".join(out) + "\n"


def bible_names(p: Project) -> dict[str, Any]:
    """What ``preview`` needs from a show: characters, locations and things (ID -> name), the
    variants of each location, and the style lenses."""
    rows = {kind: p.of_kind(kind) for kind in ("character", "location")}
    style = p.docs.get("style")
    return {
        "characters": {k: str(d.data.get("name") or k) for k, d in rows["character"].items()},
        "locations": {k: str(d.data.get("name") or k) for k, d in rows["location"].items()},
        "variants": {k: list(d.data.get("variants") or []) for k, d in rows["location"].items()},
        "things": {k: str(d.data.get("name") or id_words(k)) for k, d in p.of_kind("prop").items()},
        "lenses": [str(x) for x in ((style.data.get("lenses") if style else None) or [])],
    }


def preview(
    text: str,
    *,
    characters: dict[str, str] | None = None,
    locations: dict[str, str] | None = None,
    variants: dict[str, list[str]] | None = None,
    lenses: list[str] | None = None,
    things: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Turn a script into the scenes and shots that ``import_script`` writes, without writing.

    Args:
        text: Fountain or plain text.
        characters: Known characters, ID -> name. A cue matches a name, a first name or an ID.
        locations: Known locations, ID -> name. A heading's place matches a name or an ID.
        variants: The variants of known locations. A scene gets its time as the variant when
            the location lists it (or lists none); a new location lists the times it is used at.
        lenses: The style lenses. A shot gets the usual lens of its framing only when listed.
        things: Known things (props), ID -> name. A shot whose words say the whole name of one has
            it in ``props`` (``names.whole_names``).

    Returns:
        ``{"scenes": [{"heading", "location", "variant", "characters", "script", "shots"}],
        "characters": [{"name", "id", "new"}], "locations": [{"name", "id", "new", ...}],
        "asides": [line], "shots": count, "runtime": seconds}``. New entries get IDs from their
        names. ``asides``: see ``parse``.
    """
    characters, locations, lenses = characters or {}, locations or {}, lenses or []
    variants = variants or {}
    cast: dict[str, dict[str, Any]] = {}  # ID -> the row of the answer
    places: dict[str, dict[str, Any]] = {}
    people, rooms = Names(characters, people=True), Names(locations)

    def entry(prefix: str, name: str, shown: str) -> dict[str, Any]:
        """The row of a person or a place. A new name gets an ID of its own."""
        rows, index, known = (cast, people, characters)
        if prefix == "loc":
            rows, index, known = (places, rooms, locations)
        key = index.find(name)
        if key is None:
            key = free_id(prefix, name, index.ids)
            index.add(key, name)
        row = {"name": known.get(key, shown), "id": key, "new": key not in known}
        return rows.setdefault(key, row)

    turkish = _turkish(text)
    scenes, parsed = [], parse(text)
    speakers = {
        name: entry("char", name, _written(name, turkish))
        for name in (b["speaker"] for scene in parsed for b in scene["beats"] if "speaker" in b)
    }
    ids = {name: row["id"] for name, row in speakers.items()}
    # Bug fixed (in every version with a script import, 0 reports, COREPRODUC-1039): a person who
    # sleeps in one scene and speaks in the next one was not in the first.
    everyone = characters | {key: row["name"] for key, row in cast.items()}
    named_things = proper(text, things or {})
    for scene in parsed:
        loc, variant = None, None
        if scene["place"]:
            place = scene["place"]
            loc = entry("loc", place, _dotted(capital(_lower(place, turkish))))
            loc.setdefault("inside", scene["inside"])
            loc.setdefault("variants", [])
            variant = slug(scene["time"]) or None  # a word of the prompt: none in another alphabet
            if variant and loc["new"] and variant not in loc["variants"]:
                loc["variants"].append(variant)
            elif (
                variant and not loc["new"] and variant not in (variants.get(loc["id"]) or [variant])
            ):
                variant = None  # the validator allows only a variant the location lists
        # A person named in the action is in the scene too, so their sheet is used. One who is only
        # heard is not.
        beats = scene["beats"]
        named = mentioned(" ".join(b.get("action", "") for b in beats), everyone)
        seen = [ids[b["speaker"]] for b in beats if "speaker" in b and not b.get("outside")]
        in_scene = list(dict.fromkeys(seen + named))
        # Only a voice from outside asks who each action names: a long script has thousands.
        voices = any(b.get("outside") for b in beats)
        who = everyone if voices else {}
        place = loc["name"] if loc else ""
        shots = []
        for i, row in enumerate(_pictures(beats, ids, who)):
            beat, people = row["beat"], row["people"]
            framing, _, lens = _frame(beat, i == 0)
            outside = {ids[one["speaker"]] for one in row["lines"] if one.get("outside")}
            cast_of = [one for one in in_scene if one not in outside]
            if row["apart"]:
                cast_of = people
                if not (beat.get("tag") or {}).get("framing"):
                    framing = {0: "wide", 1: "close_up"}.get(len(people), "medium")
                    lens = (beat.get("tag") or {}).get("lens") or LENSES[framing]
            # The line stays in `dialogue`: an image model draws a quoted line as a caption.
            said = [
                {"speaker": ids[one["speaker"]]}
                | {key: one[key] for key in ("line", "delivery") if one.get(key)}
                for one in row["lines"]
            ]
            words = beat.get("action", "")
            if "line" in beat:
                shown = {key: called(everyone[key]) for key in people}
                if not row["apart"]:
                    # Her name as the cue has it: "Old Pete", and "Mira" for Mira Sol.
                    name = everyone[people[0]]
                    whole = same(beat["speaker"], name)
                    shown = {people[0]: name if whole else first_name(name)}
                words = spoken_words(said[0], shown, place)
            shot = {
                "description": words,
                "duration": f"{row['seconds']:g}s",
                "camera": {"framing": framing} | ({"lens": lens} if lens in lenses else {}),
            }
            shot |= {"dialogue": said} if said else {}
            shot |= {"characters": cast_of} if cast_of != in_scene else {}
            props = whole_names(words, things or {}, named_things)
            shots.append(shot | ({"props": props} if props else {}))
        scenes.append(
            {
                "heading": scene["heading"] or "Scene",
                "location": loc["id"] if loc else None,
                "variant": variant,
                "characters": in_scene,
                "script": scene["script"],
                "shots": shots,
            }
        )
    runtime = sum(float(s["duration"][:-1]) for scene in scenes for s in scene["shots"])
    count = sum(len(scene["shots"]) for scene in scenes)
    return {
        "scenes": scenes,
        "characters": list(cast.values()),
        "locations": list(places.values()),
        "asides": [one for scene in parsed for one in scene["asides"]],
        "shots": count,
        "runtime": runtime,
    }


def import_script(p: Project, episode_id: str, text: str) -> dict[str, Any]:
    """Add a script to an episode: its scenes and shots, and new locations and characters.

    A new location gets a text description; a new character gets a description and needs a
    sheet before it is valid (the issues page says so). Every file is checked against the OLF
    schema first, so nothing is written when one would be wrong.

    In a show whose ``style.look.medium`` is 2D anime, a shot of a line gets the camerawork
    template ``kuchipaku-hold`` (a held pose; only the mouth moves) and only its speaker in
    ``characters``, so the template's ``{a}`` is the speaker. A thing of the show is in ``props`` of
    each shot whose words say its whole name.

    Returns:
        ``{"scenes": [new scene IDs], "locations": [new IDs], "characters": [new IDs]}``, and
        ``"asides"`` when the script has some: the lines for the edit whose words make no shot.

    Raises:
        OlfError: The episode is missing, the script has no shots, or a file would be invalid.
    """
    episode = p.docs.get(episode_id)
    if episode is None or p.kind(episode_id) != "episode":
        raise OlfError(f"{episode_id}: no such episode")
    view = preview(text, **bible_names(p))
    if not view["shots"]:
        raise OlfError("the script has no action or dialogue to make shots from")
    style = p.docs.get("style")
    look = (style.data.get("look") if style else None) or {}
    anime = "anime" in str(look.get("medium") if isinstance(look, dict) else "").lower()
    spoken = f"cam/{SPOKEN.split('/')[1]}"
    files: list[tuple[Any, str, dict[str, Any]]] = []  # (path, OLF kind, data)
    for loc in (x for x in view["locations"] if x["new"]):
        side = "interior" if loc["inside"] else "exterior"
        data = {
            "id": loc["id"],
            "name": loc["name"],
            "description": f"{loc['name']} ({side}).",
        }
        data |= {"variants": loc["variants"]} if loc["variants"] else {}
        slug = loc["id"].split("/", 1)[1]
        files.append((p.root / "bible" / "locations" / slug / f"{slug}.yaml", "location", data))
    for char in (x for x in view["characters"] if x["new"]):
        data = {
            "id": char["id"],
            "name": char["name"],
            "description": f"{char['name']}.",
        }
        slug = char["id"].split("/", 1)[1]
        files.append((p.root / "bible" / "characters" / slug / f"{slug}.yaml", "character", data))
    numbers = [
        int(s.rsplit("/s", 1)[1]) for s in p.of_kind("scene") if s.startswith(f"{episode_id}/")
    ]
    scene_ids = []
    for n, scene in enumerate(view["scenes"], max(numbers, default=0) + 1):
        scene_id = f"{episode_id}/s{n:02d}"
        data = {"id": scene_id, "heading": scene["heading"]}
        data |= {k: scene[k] for k in ("location", "variant", "characters") if scene[k]}
        data |= {"script": LiteralScalarString(scene["script"] + "\n")} if scene["script"] else {}
        data["control"] = {"first_frame": "keyframe"}  # keyframes first: video animates the pick
        data["shots"] = [
            {"id": f"{scene_id}/sh{10 * i:03d}", **s} for i, s in enumerate(scene["shots"], 1)
        ]
        for shot in data["shots"] if anime else []:
            who = (shot.get("dialogue") or [{}])[0].get("speaker")
            if who in shot.get("characters", scene["characters"]):  # a voice from outside has none
                shot["characters"] = [who]
                shot["camera"] = shot["camera"] | {"template": spoken}
        files.append((episode.path.parent / "scenes" / f"s{n:02d}.yaml", "scene", data))
        scene_ids.append(scene_id)
    for path, kind, data in files:  # check every file before writing any (548: validate first)
        if problems := schema_errors(kind, data):
            raise OlfError(f"{data['id']} would not be valid OLF: {problems[0]}")
        if p.inside(path).exists():
            raise OlfError(f"{p.rel(path)} already exists; nothing was written")
    uses = any(
        "template" in s["camera"] for _, kind, d in files if kind == "scene" for s in d["shots"]
    )
    if uses and spoken not in p.docs:  # a show's own template of that name stays as it is
        add_template(p, SPOKEN)
    for path, _, data in files:
        write(data, p.inside(path), compact=True)
    listed = [s for s in episode.data.get("scenes") or [] if isinstance(s, str)]
    lines = episode.path.read_text(encoding="utf-8").splitlines(keepends=True)
    _list_value(lines, "scenes", [*listed, *scene_ids])  # one flow line: scenes: [e01/s01, ...]
    _save(episode.path, lines, lambda d: d.get("scenes") == [*listed, *scene_ids])
    new = {
        "scenes": scene_ids,
        "locations": [x["id"] for x in view["locations"] if x["new"]],
        "characters": [x["id"] for x in view["characters"] if x["new"]],
    }
    new |= {"asides": view["asides"]} if view["asides"] else {}
    log.info("episode %s: imported a script: %s (%d shots)", episode_id, new, view["shots"])
    return new


def copied(system: str, prompt: str) -> str:
    """The whole prompt of a text step, for the person's own agent (Claude Code, any chat)."""
    return f"{system} Reply in this chat only; create no files.\n\n---\n\n{prompt}"


def ask(
    prompt: str, system: str, *, mock_reply: str, copy: bool = False, **run: Any
) -> dict[str, Any]:
    """Run one text step (``t2t``) with the price first, as a render does (``render.run_one``).

    ``mock_reply`` is what the demo text model answers, so demo mode runs the same path at $0.
    With ``copy`` no model runs: the answer is the whole prompt, for the person to paste into
    their own agent (Claude Code, any chat) and to paste its reply into the script box. $0.

    Returns:
        ``{"plan", "total", "unpriced", "text"}``; ``text`` is None for a dry run. With ``copy``:
        ``{"prompt", "text": None}``.

    Raises:
        OlfError: No text model is connected, the price stops the step, or the run fails.
    """
    if copy:  # an agent with tools could write files: the reply is what the box needs
        log.info("text step: copied the prompt (%d characters), no model", len(prompt))
        return {"prompt": copied(system, prompt), "text": None}
    # olf_request is Vinci-only (providers send prompt and system): each ask is a new reply.
    params = {"prompt": prompt, "system": system, "mock_reply": mock_reply}
    result = run_one("t2t", params | {"olf_request": uuid.uuid4().hex}, **run)
    output = result.pop("output")
    result.pop("provenance")
    result["text"] = output.decode("utf-8", "replace") if output is not None else None
    log.info("text step: %s characters back", len(result["text"] or ""))
    return result


def split_with_model(text: str, *, lenses: list[str] | None = None, **run: Any) -> dict[str, Any]:
    """Ask a text model to split a script into tagged shots ("Shot list from script").

    Returns ``ask``'s result; parse ``text`` with ``preview``.
    """
    if not parse(text):
        raise OlfError("write or paste a script first")
    system = SHOTS_SYSTEM.format(lenses=", ".join(lenses or []) or "24mm, 35mm, 50mm, 85mm")
    return ask(str(text), system, mock_reply=tagged(text), **run)


def draft(idea: str, *, cast: list[str] | None = None, **run: Any) -> dict[str, Any]:
    """Ask a text model for a first episode script from an idea ("Draft from idea").

    Returns ``ask``'s result; ``text`` is a Fountain script.
    """
    idea = " ".join(str(idea or "").split())
    if not idea or len(idea) > 2000:
        raise OlfError("write the idea in one or two sentences (at most 2,000 characters)")
    who = cue(first_name(cast[0]) if cast else "Hero")
    demo = f"EXT. OPENING - DAY\n\n{idea}\n\n{who}\nThis is where it starts.\n"
    return ask(
        idea,
        DRAFT_SYSTEM.format(cast=", ".join(cast or []) or "invent one or two"),
        mock_reply=demo,
        **run,
    )
