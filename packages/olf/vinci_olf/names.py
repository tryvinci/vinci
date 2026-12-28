"""Names in every alphabet: the ID that a name gets, what a person is called by, and which entry a
name means.

An ID has only ``a`` to ``z``, digits and dashes (``schema.json``). A name with other letters is
written there as in a web address (Punycode, RFC 3492), so each name has an ID of its own.

Bugs fixed (in each version with a script import, found 2026-12-28, 0 reports, COREPRODUC-1035):

- All names in another alphabet had the ID ``char/untitled``, so two speakers were one character and
  all places one place. The forms refused such a name.
- The first word was the first name, so ``The runner`` was in each scene whose action has "the".
- A place was found by its first word: ``INT. KITCHEN`` was in the Kitchen garden.

Fixed before a release (first occurrences, found by two reviews): 이 of 이 형사 (Detective Lee) was
found inside other words, so he was in every scene. ``डॉ.`` was the first name of each doctor. The
cue AYŞE HANIM made a second Ayşe Hanım, and 林健太 was not 林 健太.
"""

from __future__ import annotations

import contextlib
import re
import unicodedata
from collections.abc import Collection, Container, Iterable, Mapping
from functools import lru_cache
from typing import Any

# Letters that Unicode does not split into a letter from A to Z and an accent.
LETTERS = str.maketrans(
    {"æ": "ae", "œ": "oe", "ø": "o", "ł": "l", "đ": "d", "ð": "d", "þ": "th", "ı": "i"}
)
LONGEST = 40  # letters of another alphabet in an ID: Punycode needs up to 4 characters for each
# Short forms before a name, also with no point: Dr. Ahuja, डॉ. मेहरा, ул. Ленина. In a script their
# point is no end of a sentence. `casefold` writes κος as κοσ, and the Studio does not.
TITLES = frozenset(
    "dr mr mrs ms prof sr sra srta dra profa st mt lt sgt capt dott avv hr fr str dhr mevr "
    "drs mme mlle inż mgr ks św ul sv doç öğr uzm sn ts ths gs pgs bs tp bpk sdr "
    "проф др доц акад инж св гр тов зам ул просп наб пл пер вул κα κος κοσ δρ αγ λεωφ οδ "
    "डॉ डा प्रो श्री पं मि कु सौ स्व ডা প্রো মি মো শ্রী ਡਾ ਪ੍ਰੋ ਸ਼੍ਰੀ ડૉ ડો પ્રો શ્રી பேரா திரு డా ప్రొ శ్రీ "
    "ಡಾ ಪ್ರೊ ಶ್ರೀ ഡോ പ്രൊഫ ശ്രീ ดร นพ พญ ผอ".split()
)
# Words before a name that are no name (`firstName` in the Studio has the same list).
BEFORE = TITLES | frozenset(
    "a an the miss sir old young little el la los las le les un una une der die das ein eine il lo "
    "herr frau г-н г-жа д-р श्रीमती सुश्री د أ م أ-د מר גב פרופ ד-ר עו-ד".split()
)
DOTTED = re.compile(r"[^\W\d_]{2,}\.")  # each other title has its point: Gen. Petrov, Sig. Rossi
# A first word that is no name without the next one: a Korean surname (이 형사), and the "mother
# of", "father of" and "servant of" of an Arabic name (أم سالم, عبد الله).
WITH_NEXT = re.compile("[\uac00-\ud7af]|أم|ام|أبو|ابو|عبد")
OWNER = re.compile(r"['’]s$", re.I)  # the Tom's of Tom's mother
# Alphabets where the next word follows with no space: Thai, Lao, Burmese, Khmer, Japanese, Chinese,
# and Korean with its particles.
TOUCHING = re.compile(
    "[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]"
)
HAN, KATAKANA = "[\u3400-\u9fff\uf900-\ufaff]", "[\u30a1-\u30fa\u30fc]"
# What can follow a name in Korean: 민수가, 지은이의, 민수씨에게는, 민수였다. The last one ends the
# word, and 고, 며 and 다 are not here: 지나가는 (who pass) is not 지나, 지우고 (erases) not 지우.
PARTICLES = (
    "이?(?:씨|님|군|양|네)*(?:에게서?|한테서?|께서?|으?로|랑|하고|와|과|보다|처럼|까지|부터|마저|조차"
    "|마다|밖에|뿐|만)*(?:이|가|은|는|을|를|의|도|나|아|야|에겐|한텐|(?:이?라|이)(?:는|고|도|며|다|나)"
    "|이?였다|이었다|입니다|예요|이에요)?"
)
# A surname of one sign stands before these, in Japanese and in Chinese: 林先生, 王医生.
AFTER = (
    "先生|刑事|社長|会長|部長|課長|店長|教授|博士|医師|警部|巡査|監督|選手|先輩|夫人|氏|君|様|殿"
    "|老师|老師|医生|醫生|警官|太太|小姐|女士|经理|經理|总|總|叔|姨|哥|姐|爷|奶奶"
)
HIDDEN = re.compile("[\u00ad\u200c\u200d\u2060\ufeff]")  # no signs: they only join or part letters


def tokens(text: str) -> str:
    """The words of a text with a dash between them. A mark, for example a vowel sign of Hindi,
    belongs to its letter."""
    text = unicodedata.normalize("NFC", HIDDEN.sub("", str(text)))
    kept = "".join(c if unicodedata.category(c)[0] in "LMN" else " " for c in text)
    return "-".join(kept.split())


def _small(text: str) -> str:
    """The text in small letters, to compare it. The Turkish I, ı, İ and i are one letter: a capital
    I does not say which one it is."""
    return text.casefold().replace("i\u0307", "i").replace("ı", "i")


def words(name: str) -> str:
    """The words of a name in small letters: ``Old Pete`` -> ``old-pete``."""
    return _small(tokens(name))


def plain(text: str) -> str:
    """The text with no accents: ``élodie`` -> ``elodie``, ``νίκοσ`` -> ``νικοσ``. Marks that make
    another letter (a vowel sign of Hindi, Japanese ガ) stay."""
    split = unicodedata.normalize("NFD", text.translate(LETTERS))
    return unicodedata.normalize("NFC", re.sub("[\u0300-\u036f]", "", split))


def capital(text: str) -> str:
    """The text with a capital as its first letter. In Georgian the first letter stays small: only a
    whole sign or headline has capitals, and most fonts do not have them."""
    return text[:1].title() + text[1:]


def capitals(text: str) -> str:
    """The text in capitals, but not in Georgian (``capital``)."""
    return "".join(one if one == one.title() else one.upper() for one in text)


def slug(text: str) -> str:
    """A text as a file name: ``Café del Mar`` -> ``cafe-del-mar``, and "" for one in another
    alphabet."""
    return re.sub(r"[^a-z0-9]+", "-", plain(words(text))).strip("-")


def id_part(name: str) -> str:
    """A name as the last part of an ID: ``Lamp Room`` -> ``lamp-room``, ``रमा`` -> ``xn--r2bd7b``.
    "" for a name with no letter and no digit."""
    part = plain(words(name))
    if part.isascii():
        return part
    return "xn--" + part[:LONGEST].strip("-").encode("punycode").decode()


def id_words(entry: str) -> str:
    """The words of an ID: ``loc/lamp-room`` -> ``lamp room``, ``char/xn--r2bd7b`` -> ``रमा``."""
    part = entry.rpartition("/")[2]
    with contextlib.suppress(UnicodeError):  # a hand-written ID that only looks like one of ours
        part = part[4:].encode().decode("punycode") if part.startswith("xn--") else part
    return part.replace("-", " ")


def free_id(prefix: str, name: str, taken: Container[str]) -> str:
    """The ID of a new entry: ``char/ha``, and ``char/ha-2`` when another name has it."""
    part = id_part(name) or "untitled"
    ids = (f"{prefix}/{part}" + (f"-{n}" if n > 1 else "") for n in range(1, 10_000))
    return next(one for one in ids if one not in taken)


def _first(name: str) -> str:
    """The first word of a name that is one: not ``The``, ``Dr.`` or ``Tom's``. When none is, the
    last word: ``Young`` for Mr. Young. Two words when the first needs the next (``WITH_NEXT``)."""
    parts = str(name).split()
    for i, one in enumerate(parts):
        if words(one) not in BEFORE and not DOTTED.fullmatch(one) and not OWNER.search(one):
            return " ".join(parts[i : i + 2]) if WITH_NEXT.fullmatch(one) else one
    return parts[-1] if parts else ""


def first_name(name: Any, entry: Any = "") -> str:
    """What a person is called by: ``Mira`` for Mira Sol, ``Ahuja`` for Dr. Ahuja, ``Runner`` for
    The runner, ``Mother`` for Tom's mother, ``이 형사`` as it is. ``entry``: the ID, for a person
    with no name."""
    return capital(_first(name or id_words(str(entry))))


def _key(name: str) -> str:
    """What the spellings of a name have in common. In an alphabet with no space between the words,
    a space says nothing: 林 健太 and 林健太 are one person."""
    form = words(name) or name  # a place with no letter: ???
    return form.replace("-", "") if TOUCHING.search(form) else form


def same(one: str, two: str) -> bool:
    """True for two spellings of one name. The case does not matter, nor do the accents when one of
    them has none: ``ELODIE`` is Élodie, but the Vietnamese Hà and Hạ are two people."""
    a, b = _key(one), _key(two)
    return a == b or plain(a) == b or a == plain(b)


class Names:
    """The entries of one kind by their names: ``find`` gives the one that a name means (``same``).

    Attributes:
        ids: Each ID that is taken.
    """

    def __init__(self, rows: Mapping[str, str], *, people: bool = False) -> None:
        """``rows``: ID -> name. ``people``: a first name finds its person too."""
        self.ids: set[str] = set(rows)
        self._whole: dict[tuple[str, bool], str] = {}
        self._first: dict[tuple[str, bool], str] = {}
        for key, name in rows.items():
            self.add(key, name)
            self._put(self._first, _key(first_name(name)) if people else "", key)
            self._put(self._first, _key(id_words(key)), key)
        for key, name in rows.items() if people else ():
            # NGUYỄN is An Nguyễn, and AN too: a word of `BEFORE` can be a name. It comes last:
            # YOUNG is Mr. Young, not Young Mira.
            self._put(self._first, _key("".join(name.split()[:1])), key)

    def _put(self, table: dict[tuple[str, bool], str], form: str, key: str) -> None:
        if form:
            table.setdefault((form, False), key)
            table.setdefault((plain(form), True), key)

    def add(self, key: str, name: str) -> None:
        """A new entry, by its whole name."""
        self.ids.add(key)
        self._put(self._whole, _key(name), key)

    def find(self, name: str) -> str | None:
        """The ID of the entry with this name, else with this first name or ID, or None."""
        form = _key(name)
        for table in (self._whole, self._first):
            for one in ((form, False), (plain(form), False), (form, True)):
                if key := table.get(one):
                    return key
        return None


@lru_cache(maxsize=4096)
def _forms(name: str) -> tuple[str, str, tuple[str, ...]]:
    """The whole name and the first one in small letters, and how a text writes the first one."""
    one = tokens(_first(name))
    forms = (one, one.upper(), one.replace("i", "İ").upper(), capital(one))  # İBRAHİM in Turkish
    return words(name), _small(one), forms if one else ()


def _alone(name: str, where: str) -> str:
    """The pattern that finds a name in an alphabet of ``TOUCHING`` as a word of its own.

    The signs beside it say it: 林 is not in 森林, 유리 not in 유리창, ケン not in ケンカ. In Thai
    they say nothing: แม่ (mother) is also in แม่น้ำ (river)."""
    one = re.escape(name).replace(r"\-", "-?")  # 林 健太 also as 林健太
    if re.search("[\uac00-\ud7af]", name):  # Korean has spaces: only particles follow a name
        return f"(?<=-){one}{PARTICLES}(?=-)"
    if re.fullmatch(f"{KATAKANA}+", name):  # one word
        return f"(?<!{KATAKANA}){one}(?!{KATAKANA})"
    if re.fullmatch(HAN, name):
        # 女医生 is a doctor who is a woman, so she is not 女.
        end = f"{one}(?!{HAN})" + ("" if name in "男女" else f"|{one}(?={AFTER})")
        if re.search("[\u3040-\u30ff]", where):  # in Japanese a kana comes after a name
            return f"(?<!{HAN})(?:{end})"
        # In Chinese a verb touches it: a name starts the words (王坐下), or ends them (看着王).
        return f"(?<!{HAN}){one}|{end}"
    return one


def _has(where: str, name: str, names: Iterable[str]) -> bool:
    """True when a text (``tokens`` with a dash at both ends) has a name as whole words. In an
    alphabet with no space between the words, a longer one of ``names`` is another name."""
    if not TOUCHING.search(name):
        return f"-{name}-" in where
    where, name = where.casefold(), name.casefold()  # 店員A
    for longer in names:  # 花子 is not 花
        if name in longer and name != longer:
            where = where.replace(longer, " ").replace(longer.replace("-", ""), " ")
    # A mark after the name makes another word of it: ปู่ is not ปู.
    found = re.finditer(_alone(name, where), where)
    return any(unicodedata.category(where[one.end()])[0] != "M" for one in found)


def proper(text: str, things: Mapping[str, str]) -> frozenset[str]:
    """The things (ID -> name) of one word that a script writes with its capital inside a sentence:
    ``She opens a Can``. There the same word in small letters is another one: ``Nadia can hear it``.

    A capital at the start of a sentence says nothing, nor do the capitals of a first mention
    (``the LANTERN``). Bug fixed before release (first occurrence, found in a review, 0 reports,
    COREPRODUC-1042): the product Can was in the picture of a crowd.
    """
    found = set()
    for key, name in things.items():
        one = str(name).strip()
        if "-" in tokens(one) or one[:1] == one[:1].lower() or one == one.upper():
            continue
        for at in re.finditer(rf"(?<!\w){re.escape(one)}(?!\w)", text):
            before = text[: at.start()].rstrip(" \t\"'“”‘’«»„(¿¡—–-")
            if before and before[-1] not in ".!?…:;\n\r]":
                found.add(key)
                break
    return frozenset(found)


def whole_names(
    text: str, things: Mapping[str, str], named: Collection[str] = frozenset()
) -> list[str]:
    """The things (ID -> name) whose whole name a text says, in any case. Its last word alone is no
    name: the ``can`` of "She can run" is not the Oil can. The Great lamp is not the Lamp too.
    ``named``: the ones that need their capital here (``proper``)."""
    said, names = f"-{tokens(text)}-", {key: words(name) for key, name in things.items()}
    where, found = _small(said), set()
    for key, name in sorted(names.items(), key=lambda row: -len(row[1])):
        if key in named and not any(
            f"-{one}-" in said for one in (tokens(things[key]), tokens(things[key]).upper())
        ):
            continue
        if name and _has(where, name, names.values()):
            found.add(key)
            where = re.sub(f"-{re.escape(name)}(?=-)", "- ", where)
    return [key for key in things if key in found]


def mentioned(text: str, people: Mapping[str, str]) -> list[str]:
    """The people (ID -> name) that a text names: by the whole name, or by the first name with its
    capital, so ``at dawn`` is not Dawn. In a text with no capitals it needs none. A whole name goes
    before a first one: ``Guard 1 runs`` is not about Guard 2."""
    said = f"-{tokens(text)}-"
    low = _small(said)
    small = said == said.lower()  # a person who writes no capitals
    rows = {key: _forms(name) for key, name in people.items()}
    names = {one for whole, first, _ in rows.values() for one in (whole, first)}

    def has(where: str, name: str) -> bool:
        return _has(where, name, names)

    found = {key for key, (whole, _, _) in rows.items() if "-" in whole and has(low, whole)}
    for whole in sorted((rows[key][0] for key in found), key=len, reverse=True):
        said = re.sub(f"-{whole}(?=-)", "- ", said, flags=re.I)  # Young Mira is not Mr. Young
    low = _small(said)
    for whole_name in (True, False):
        named = {rows[key][1] for key in found}
        for key, (whole, first, forms) in rows.items():
            if first in named or ("-" not in whole) != whole_name:
                continue
            if any(has(said, one) for one in forms) or (first and small and has(low, first)):
                found.add(key)
    return [key for key in people if key in found]
