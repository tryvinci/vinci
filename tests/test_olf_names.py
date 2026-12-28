"""Names in every alphabet (``vinci_olf.names``), and the scripts and entries that have them
(COREPRODUC-1035)."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from vinci_olf import OlfError, load, validate
from vinci_olf.author import add_character, add_entry, add_episode, new_show
from vinci_olf.names import (
    BEFORE,
    capitals,
    first_name,
    free_id,
    id_part,
    id_words,
    mentioned,
    same,
    slug,
)
from vinci_olf.script import cue, import_script, parse, preview, speaker, tagged
from vinci_olf.validate import NO_PICTURE

from test_olf_plan import Change, change, root, thread  # noqa: F401
from ts_module import run_ts

HINDI = """INT. रसोई - NIGHT

रमा खिड़की खोलती है। बारिश हो रही है।

रमा
(धीरे से)
तुम फिर देर से आए।

मोहन (V.O.)
माफ़ करना।

EXT. सड़क - DAY

रमा
चलो।
"""


@pytest.mark.parametrize(
    ("name", "part", "back"),
    [
        ("Lamp Room", "lamp-room", "lamp room"),
        ("Café del Mar", "cafe-del-mar", "cafe del mar"),
        ("Élodie", "elodie", "elodie"),
        ("Straße", "strasse", "strasse"),
        ("Łukasz", "lukasz", "lukasz"),
        ("O'Neil", "o-neil", "o neil"),
        ("रमा", "xn--r2bd7b", "रमा"),
        ("डॉ. आहूजा", "xn----ztd0era6j5a0a6c", "डॉ आहूजा"),
        ("花子", "xn--i8s592g", "花子"),
        ("Анна", "xn--80aa2ba", "анна"),
        ("김민수", "xn--4k0bm4xcwe", "김민수"),
        ("مريم", "xn--wgb3bbt", "مريم"),
        ("!?", "", ""),
    ],
)
def test_a_name_of_each_alphabet_has_an_id_that_can_be_read_back(
    name: str, part: str, back: str
) -> None:
    assert id_part(name) == part and re.fullmatch("[a-z0-9-]*", part)
    assert id_words(f"char/{part}") == back


def test_ids_of_two_names_differ_and_stay_short() -> None:
    names = [
        "रमा",
        "राम",
        "राज",
        "ガク",
        "カク",
        "ม้า",
        "มา",
        "Bar 花子",
        "Bar 太郎",
        "花子",
        "太郎",
    ]
    assert len({id_part(name) for name in names}) == len(names)
    assert len(id_part("一個非常大的房子" * 20)) < 200  # a file name has at most 255 characters
    assert free_id("char", "Hạ", {"char/ha"}) == "char/ha-2"
    assert id_words("char/xn--$$") == "xn  $$"  # not one of ours: as it is
    assert slug("रमा") == "" and slug("Folge 3: Über uns") == "folge-3-uber-uns"


def test_one_name_in_two_spellings() -> None:
    for one, two in (
        ("ELODIE", "Élodie"),
        ("ÉLODIE", "Elodie"),
        ("ΝΙΚΟΣ", "Νίκος"),
        ("АРТЕМ", "Артём"),
        ("STRASSE", "Straße"),
        ("Jose\u0301", "José"),  # as a Mac writes it in a file name
        ("علی\u200cرضا", "علیرضا"),  # a sign that only parts two letters
        ("OLD-PETE", "Old Pete"),
        ("AYŞE HANIM", "Ayşe Hanım"),  # a capital I is i or ı
        ("ŞAHİN", "Şahin"),
        ("林健太", "林 健太"),
        ("이형사", "이 형사"),
    ):
        assert same(one, two) and same(two, one), (one, two)
    for one, two in (("HÀ", "Hạ"), ("ガク", "カク"), ("रमा", "राम"), ("Mira", "Mira Sol")):
        assert not same(one, two), (one, two)


FIRST = {
    "Mira Sol": "Mira",
    "The runner": "Runner",
    "Dr. Ahuja": "Ahuja",
    "The Old Man": "Man",
    "La Abuela": "Abuela",
    "Old Pete": "Pete",
    "Mr. Young": "Young",  # each word of it is in the list
    "Tom's mother": "Mother",
    "Man #2": "Man",
    "रमा शर्मा": "रमा",
    "O'Neil": "O'Neil",
    "Léa Martin": "Léa",  # not the word "la"
    "L.A. Woman": "L.A.",
    "გიორგი მაისურაძე": "გიორგი",  # no capital as the first letter
    "डॉ. मेहरा": "मेहरा",
    'ד"ר לוי': "לוי",
    "גב' כהן": "כהן",
    "د. أحمد": "أحمد",
    "Проф. Иванов": "Иванов",
    "κος Παππάς": "Παππάς",
    "Gen. Petrov": "Petrov",
    "Sig. Rossi": "Rossi",
    "Sig Hansen": "Sig",
    "г-н Петров": "Петров",
    "น.ส. พร": "น.ส.",
    "이 형사": "이 형사",  # Detective Lee: the surname alone is no name
    "أم سالم": "أم سالم",  # the mother of Salem
    "عبد الله بن عمر": "عبد الله",
    "The": "The",
    "": "",
}


def test_what_a_person_is_called_by_here_and_in_the_studio() -> None:
    """The Studio makes some labels itself: it has the same list of words."""
    assert {name: first_name(name) for name in FIRST} == FIRST
    assert first_name(None, "char/old-pete") == "Pete"
    body = f"""
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (!same([...BEFORE].sort(), {json.dumps(sorted(BEFORE))})) throw new Error("the list");
for (const [name, want] of Object.entries({json.dumps(FIRST)}))
  if (firstName(name) !== want) throw new Error(`${{name}}: ${{firstName(name)}}`);
"""
    result = run_ts("apps/studio/lib/shows.ts", ["BEFORE", "firstName"], body)
    assert result.returncode == 0, result.stderr


def test_an_action_names_a_person_and_not_a_word() -> None:
    """Bug fixed (since the first script import, found 2026-12-28, 0 reports): "The runner" was in
    each scene whose action has the word "the", and each picture there was drawn with that person.
    """
    people = {"a": "The runner", "b": "Old Pete", "c": "Dawn", "d": "Dr. Ahuja", "e": "Mira Sol"}
    for text, want in {
        "Mira opens the door.": ["e"],
        "An old lamp turns at dawn.": [],
        "Dawn waits. The runner stops.": ["a", "c"],
        "OLD PETE and MIRA wait for Dr. Ahuja.": ["b", "d", "e"],
        "Mira's lamp, Pete-style": ["b", "e"],
        "dr. rao waits.": [],
        "mira waits for pete.": ["b", "e"],  # a person who writes no capitals
        "Admiral Miranda": [],
    }.items():
        assert mentioned(text, people) == want, text
    people = {"a": "Guard 1", "b": "Guard 2", "c": "Mira", "d": "Mira Sol", "e": "Tom's mother"}
    for text, want in {
        "Guard 1 runs.": ["a"],
        "GUARD 1 and Guard 2 run. The Guard falls.": ["a", "b"],
        "Mira Sol waits.": ["d"],
        "Mira waits.": ["c"],
        "Tom's boat is gone.": [],
        "Tom's mother waits.": ["e"],
    }.items():
        assert mentioned(text, people) == want, text
    people = {"a": "Young Mira", "b": "Mr. Young", "c": "Dawn", "d": "Miss Sol"}
    for text, want in {
        "Young Mira waits at dawn.": ["a"],
        "Mr. Young waits.": ["b"],
        "Young waits for Mira and Dawn.": ["a", "b", "c"],
        "YOUNG MIRA waits. Young runs.": ["a", "b"],
        "young mira waits.": ["a"],
        "Dawn, Young Mira wait.": ["a", "c"],  # the name before a whole one
        "Young Mira, Young, run.": ["a", "b"],  # and the one after it
    }.items():
        assert mentioned(text, people) == want, text
    people = {"a": "Mira Sol", "b": "Mira Sol Young", "c": "Mr. Young"}
    assert mentioned("Mira Sol Young waits.", people) == ["a", "b"]
    others = {"a": "रमा शर्मा", "b": "花子", "c": "민수", "d": "Анна"}
    for text, want in {
        "रमा दरवाज़ा खोलती है।": ["a"],
        "रमाकांत आता है।": [],
        "花子が傘を開く。": ["b"],
        "민수가 문을 연다.": ["c"],
        "Анна ждёт.": ["d"],
    }.items():
        assert mentioned(text, others) == want, text
    # In these alphabets the next word touches a name.
    inside = {"a": "花", "b": "花子", "c": "ปู", "d": "店員", "e": "店員A"}
    for text, want in {
        "花子が傘を開く。": ["b"],
        "花が花子を呼ぶ。": ["a", "b"],
        "ปูเปิดประตู": ["c"],
        "ปู่เปิดประตู": [],  # a grandfather
        "店員Aが来る。": ["e"],
        "店員が来る。": ["d"],
    }.items():
        assert mentioned(text, inside) == want, text
    assert mentioned("山田 花子が走る。", {"a": "山田 花子", "b": "花子"}) == ["a"]


def test_a_name_is_not_a_part_of_another_word() -> None:
    """Fixed before a release (first occurrence, found by a review): 이 형사 was in each scene, also
    in "children play at the sea", and so in the pictures that the person pays for."""
    people = {"a": "이 형사", "b": "정 반장", "c": "민수", "d": "지은", "e": "유리", "f": "김 형사"}
    for text, want in {
        "아이들이 뛰어논다.": [],
        "비가 정말 많이 온다. 손님이 없다.": [],
        "이 형사가 커피를 마신다.": ["a"],
        "정 반장과 이 형사는 말이 없다.": ["a", "b"],
        "민수에게는 김치가 없다.": ["c"],
        "지은이의 우산. 지은이가 웃고 민수도 웃는다.": ["c", "d"],
        "유리창이 깨진다.": [],
        "유리가 창을 연다.": ["e"],
        "민수씨와 유리네 집": ["c", "e"],
        "민수에겐 시간이 없다. 지은뿐이다.": ["c", "d"],
        "이형사였다.": ["a"],
    }.items():
        assert mentioned(text, people) == want, text
    # A verb that starts like a name: erases, passes.
    people = {"a": "지우", "b": "지나"}
    for text, want in {
        "선생님이 칠판을 지우고 나간다.": [],
        "여자가 화장을 지우며 운다.": [],
        "지나가는 사람들. 버스가 지나가고 봄이 지나고.": [],
        "지나가 지우를 본다.": ["a", "b"],
    }.items():
        assert mentioned(text, people) == want, text
    people = {"a": "林 健太", "b": "男", "c": "ケン", "d": "母", "e": "森"}
    for text, want in {
        "朝の森林に霧が流れる。": [],
        "林は本を読む。酔った男性。": ["a"],
        "林健太が走る。": ["a"],
        "扉が開き、林先生が入る。": ["a"],
        "林刑事と森氏が来た。": ["a", "e"],
        "男が立つ。母国の歌。ケンカになる。": ["b"],
        "ケンが母を呼ぶ。": ["c", "d"],
    }.items():
        assert mentioned(text, people) == want, text
    assert mentioned("山田花子が走る。", {"a": "山田 花子", "b": "花子"}) == ["a"]
    people = {"a": "王", "b": "小王", "c": "李娜", "d": "女"}
    for text, want in {
        "国王走进大厅。": [],
        "小王跑来。": ["b"],
        "王坐下。": ["a"],
        "李娜看着王。": ["a", "c"],
        "李娜看着王医生坐下。": ["a", "c"],
        "他看着女。": ["d"],
        "他看着女医生。": [],
    }.items():
        assert mentioned(text, people) == want, text
    people = {"a": "डॉ. मेहरा", "b": "İbrahim", "c": "أم سالم"}
    for text, want in {
        "डॉ. कपूर दवा देते हैं।": [],
        "मेहरा जी आते हैं।": ["a"],
        "İBRAHİM içeri girer.": ["b"],
        "أم تحمل طفلها.": [],
        "تدخل أم سالم.": ["c"],
    }.items():
        assert mentioned(text, people) == want, text


def test_who_speaks_in_each_alphabet() -> None:
    """Bug fixed (since the first script import, each time, 0 reports): the line of JOSÉ was a picture
    of an action, and it had no voice."""
    for line, name in {
        "MIRA": "MIRA",
        "MIRA (V.O.) (CONT’D) ^": "MIRA",
        "MIRA (into phone)": "MIRA",
        "MAN #1": "MAN #1",
        "СОСЕДКА №2": "СОСЕДКА №2",
        "GARDE N°2": "GARDE N°2",
        "MIRA'S MOTHER (50s)": "MIRA'S MOTHER",
        "JOSÉ": "JOSÉ",
        "ÉLODIE MÜLLER (V.O.)": "ÉLODIE MÜLLER",
        "АННА": "АННА",
        "L’HOMME": "L’HOMME",
        "@McClane (O.S.)": "McClane",
        "@Anna (old)": "Anna (old)",
        "रमा": "रमा",
        "डॉ. आहूजा": "डॉ. आहूजा",
        "डॉ॰ आहूजा": "डॉ॰ आहूजा",
        "रमा (फ़ोन पर)": "रमा",
        "花子（電話で）": "花子",
        "花子": "花子",
        "店員A": "店員A",
        "HERR WEIß": "HERR WEIß",
        "MARCEL·LÍ": "MARCEL·LÍ",
        "გიორგი": "გიორგი",
        "ශ්\u200dරියා": "ශ්\u200dරියා",
        "علی\u200cرضا": "علی\u200cرضا",
        "ג׳ורג׳": "ג׳ורג׳",
        'ד"ר לוי': 'ד"ר לוי',
        "פרופ' לוי": "פרופ' לוי",
        "בת־שבע": "בת־שבע",
        "約翰·史密斯": "約翰·史密斯",
        "ジョン・スミス": "ジョン・スミス",
        "アーノルド・シュワルツェネッガー": "アーノルド・シュワルツェネッガー",
        "山田\u3000太郎": "山田\u3000太郎",
        "男 #1": "男 #1",
        "นาย ก.": "นาย ก.",
        "นางสาวสุภาพร ศรีสวัสดิ์": "นางสาวสุภาพร ศรีสวัสดิ์",
        "Mira": "",
        "Mira (old)": "",
        "1947": "",
        "FADE OUT:": "",
        "[WS 24mm 4s] Rain.": "",
        "वह गया.": "",
        "הוא רץ.": "",
        "გიორგი გარბის.": "",
        '"שלום"': "",
        "เขาเดินไปที่หน้าต่างแล้วมองออกไป": "",
        "雨の夜に花子が傘を開いて歩く": "",
        "रसोई - रात": "",
        "रमा कमरे में है और बारिश हो रही है": "",
        "花子、傘を開く": "",
        "@!!": "",
    }.items():
        assert speaker(line) == name, line
    for name in ("Mira", "José", "Анна", "रमा", "花子", "გიორგი", "Anna (old)", "Man #2"):
        assert same(speaker(cue(name)), name), name
    assert cue("გიორგი") == "გიორგი" and capitals("Léa გიორგი ß") == "LÉA გიორგი SS"


def test_the_name_of_a_new_person() -> None:
    names = {
        "ỌLỌ́RUN": "Ọlọ́run",
        "O'NEIL": "O'Neil",
        "MIRA'S MOTHER": "Mira's Mother",
        "HERR WEIß": "Herr Weiß",
        "İBRAHİM": "İbrahim",
        "DR.\u00a0AHUJA": "Dr. Ahuja",
        "KEʻALA": "Keʻala",
        "GUARD 2B": "Guard 2B",
        "R2D2": "R2D2",
        "THE 2ND COOK": "The 2nd Cook",
        "店員A": "店員A",
        "DJケン": "DJケン",
    }
    view = preview("INT. BAR - DAY\n\n" + "\n\n".join(f"{name}\nHello." for name in names))
    assert [row["name"] for row in view["characters"]] == list(names.values())
    known = {"char/an-nguyen": "An Nguyễn", "char/young-kim": "Young Kim"}
    view = preview("AN\nHello.\n\nYOUNG\nHi.\n\nKIM\nHi.", characters=known)
    assert [row["id"] for row in view["characters"]] == list(known)
    known = {"char/mira": "Young Mira", "char/two": "Mr. Young"}
    assert preview("YOUNG\nHello.", characters=known)["characters"][0]["id"] == "char/two"


def test_a_script_in_turkish_and_in_japanese_has_no_person_two_times() -> None:
    """Fixed before a release (first occurrence, found by a review): the cue AYŞE HANIM made a second
    Ayşe Hanım, "Ayşe Hanim", and the director paid for both."""
    script = """INT. MUTFAK KAPISI - GECE

Ayşe Hanım kapıyı yavaşça açar. Yağmur hızla yağıyor.

AYŞE HANIM
Kim o?

DR. IŞIK
Benim.

İPEK ŞAHİN
Gel.

Michael kapıda durur.

MICHAEL
Hello.
"""
    view = preview(script)
    names = [row["name"] for row in view["characters"]]
    assert names == ["Ayşe Hanım", "Dr. Işık", "İpek Şahin", "Michael"]
    assert view["locations"][0]["name"] == "Mutfak kapısı"
    known = {f"char/{n}": name for n, name in enumerate(names)}
    assert [row["id"] for row in preview(script, characters=known)["characters"]] == list(known)
    # One Turkish name in an English script says nothing about the other cues.
    text = "INT. INN - DAY\n\nIşık smiles at his mirror in silence.\n\nMIRA\nHi.\n\nIŞIK\nHi, Mira."
    assert [row["name"] for row in preview(text)["characters"]] == ["Mira", "Işik"]
    known = {"char/hayashi": "林 健太", "char/lee": "이 형사"}
    view = preview("林健太\nうん。\n\n林\nはい。\n\n이형사\n네.", characters=known)
    assert [row["id"] for row in view["characters"]] == list(known)


def test_the_hidden_signs_of_a_script_from_word() -> None:
    """They say that the next letters go to the right or to the left."""
    script = "INT. בית - NIGHT\n\n\u200fדוד\u200f (בטלפון)\u200f\n(לוחש)\u200f\n\u202bשלום.\u202c"
    line = {"speaker": "דוד", "line": "שלום.", "delivery": "לוחש"}
    assert parse(script)[0]["beats"] == [line]
    script = "FADE\u00a0IN:\n\nINT. A - DAY\n\nRain.\n\nSMASH\u00a0CUT TO:\n\nSun."
    script += "\n\nFADE TO\u00a0BLACK."
    assert [beat["action"] for beat in parse(script)[0]["beats"]] == ["Rain.", "Sun."]


def test_a_place_with_no_letter_is_one_place() -> None:
    script = "INT. ??? - NIGHT\n\nRain.\n\nINT. 🏠 - DAY\n\nSun.\n\nINT. ??? - DAY\n\nRain."
    view = preview(script)
    rows = {row["id"]: row["name"] for row in view["locations"]}
    assert rows == {"loc/untitled": "???", "loc/untitled-2": "🏠"}
    assert not any(row["new"] for row in preview(script, locations=rows)["locations"])


def test_a_script_in_hindi() -> None:
    view = preview(HINDI)
    rama, mohan = ({"name": n, "id": f"char/{id_part(n)}", "new": True} for n in ("रमा", "मोहन"))
    assert view["characters"] == [rama, mohan]
    assert [(row["name"], row["variants"]) for row in view["locations"]] == [
        ("रसोई", ["night"]),
        ("सड़क", ["day"]),
    ]
    assert [len(scene["shots"]) for scene in view["scenes"]] == [3, 1]
    first = view["scenes"][0]["shots"]
    assert [shot["description"] for shot in first[:2]] == ["रमा खिड़की खोलती है।", "बारिश हो रही है।"]
    assert first[2]["dialogue"] == [
        {"speaker": rama["id"], "line": "तुम फिर देर से आए।", "delivery": "धीरे से"},
        {"speaker": mohan["id"], "line": "माफ़ करना।"},  # (V.O.): nobody sees him
    ]
    assert view["scenes"][0]["characters"] == [rama["id"]]
    assert preview(tagged(HINDI))["characters"] == view["characters"]


def test_the_time_that_a_line_needs() -> None:
    """A line in Japanese has no spaces: it was one word, and its shot was too short."""
    script = "花子\n（小声で）\n{}\n"
    one, two = (
        preview(script.format(text))["scenes"][0]["shots"][0]
        for text in ("うん。", "どうしてこんなに遅くまで起きているの？早く寝なさい。")
    )
    assert one["duration"] == "1.5s" and two["duration"] == "5.5s"
    assert one["dialogue"][0]["delivery"] == "小声で"


@pytest.mark.parametrize("dash", ["-", "–", "—"])
def test_headings_titles_and_quotes(dash: str) -> None:
    (scene,) = parse(
        f"INT. CAFÉ {dash} NUIT\n\nDr. Ahuja paie. « Merci ! » dit-il. Élodie sort seule. ¿Y él no?"
    )
    assert (scene["place"], scene["time"]) == ("CAFÉ", "NUIT")
    assert [beat["action"] for beat in scene["beats"]] == [
        "Dr. Ahuja paie.",
        "« Merci ! » dit-il.",
        "Élodie sort seule.",
        "¿Y él no?",
    ]
    (scene,) = parse(
        f"EXT. PIER {dash} DAY {dash} LATER\n\nIt is 3.5 m long, e.g. this one. It ends there."
    )
    assert (scene["place"], scene["time"]) == (f"PIER {dash} DAY", "LATER")
    assert len(scene["beats"]) == 2


def test_the_sentences_of_an_action() -> None:
    """Fixed before a release (first occurrence, found by a review): the point of ``डॉ.`` cut a
    sentence in two, so the person paid for a picture of nothing."""
    whole = """डॉ. कपूर धीरे से दवा देते हैं।
रमा आज सुबह डॉ. मेहरा से फिर मिलती है।
प्रो. शर्मा और पं. शास्त्री आते हैं।
मैदान में एम. एस. धोनी खड़े हैं।
डॉ. जोशी येथे रोज बसतात.
يدخل د. أحمد إلى الغرفة.
يجلس م. سامي ود. ليلى معا.
يدخل أ.د. محمد إلى الغرفة.
ডা. সেন ঘরে ঢোকেন।
டாக்டர் எஸ். ராஜா வருகிறார்.
டி. வி. ஓடுகிறது.
அங்கே கே. பாலு நிற்கிறார்.
பேரா. குமார் சிரிக்கிறார்.
Машина стоит на ул. Ленина у старого дома.
В комнату входит А. С. Пушкин с письмом.
Проф. Иванов курит.
В 1990 г. Анна была ещё ребёнком.
น.ส. พร เดินเข้ามา
Herr Ä. Özil lacht.
The door opens and Homer J. Simpson walks in.
He works for the U.S. Army in Texas.
Ο κ. Παππάς μπαίνει.
Ο κος. Παππάς μπαίνει.
Il sig. Rossi e l'ing. Bianchi entrano.
El general de los EE. UU. baja.
Она живёт на пр. Мира с сестрой.
O Eng. Costa e a Dra. Ana discutem.
เวลา 7.30 น. ฝนตกหนัก
Am 3. Oktober regnet es in Berlin.
In the hall Mr. Smith waits... for J. R. Ewing.""".split("\n")
    for line in whole:
        assert [beat["action"] for beat in parse(line)[0]["beats"]] == [line]
    for text, want in {
        "वह घर पर नहीं है. रमा सो रही है.": ["वह घर पर नहीं है.", "रमा सो रही है."],
        "रमा सो रही है। डॉ. कपूर दवा देते हैं।": ["रमा सो रही है।", "डॉ. कपूर दवा देते हैं।"],
        "She waits at home... Then the door opens.": [
            "She waits at home...",
            "Then the door opens.",
        ],
        "She opens her bag. Nothing. She empties it.": [
            "She opens her bag. Nothing.",
            "She empties it.",
        ],
        "Rain. Mira runs to the door.": ["Rain. Mira runs to the door."],
        "Night. Rain. Mira runs to the door.": ["Night. Rain. Mira runs to the door."],
        "창밖에는 하루 종일 비. 민수가 문을 연다.": [
            "창밖에는 하루 종일 비.",
            "민수가 문을 연다.",
        ],
        "It is 7 a.m. Mira wakes up.": ["It is 7 a.m.", "Mira wakes up."],
        "She holds up option B. The crowd is silent.": [
            "She holds up option B.",
            "The crowd is silent.",
        ],
        "Она берёт хлеб, соль и т. д. Анна ждёт.": ["Она берёт хлеб, соль и т. д.", "Анна ждёт."],
        # Nothing, in two words.
        "She knocks. No answer. She waits.": ["She knocks. No answer.", "She waits."],
        "वह बैग खोलती है। कुछ नहीं। वह रोती है।": ["वह बैग खोलती है। कुछ नहीं।", "वह रोती है।"],
        "Kapıyı açar. Kimse yok. Geri döner.": ["Kapıyı açar. Kimse yok.", "Geri döner."],
    }.items():
        assert [beat["action"] for beat in parse(text)[0]["beats"]] == want, text
    # Fixed before a release (first occurrence, found by a review): all of these were one shot.
    for line in (
        "Doors slam. Phones ring. Tom runs. Mira hides. Sirens wail. Everyone freezes.",
        "Tom draws. The sheriff on the balcony falls into the water trough. Horses bolt.",
        "Иван молчит. Мария плачет. Дверь хлопает. Звонит телефон.",
        "Ayşe ağlıyor. Mehmet susuyor. Kapı çalıyor. Köpek havlıyor.",
        "민수가 뛴다. 지은이 운다. 문이 닫힌다. 불이 꺼진다.",
        "门开了。王明走进来。灯灭了。李娜哭了。",
    ):
        beats = [beat["action"] for beat in parse(line)[0]["beats"]]
        assert beats == re.findall(r"[^ .。][^.。]*[.。]", line), line


def test_a_place_in_turkish() -> None:
    (scene,) = preview("INT. BÜYÜK GEMİ - GECE\n\nDeniz sakin.")["locations"]
    assert scene["name"] == "Büyük gemi"


def test_two_speakers_and_two_places_never_share_an_id(tmp_path: Path) -> None:
    script = "INT. HÀ - DAY\n\nHÀ\nXin chào.\n\nHẠ\nChào.\n\nHÀ\nĐi.\n\nINT. HẠ - DAY\n\nHA\nVâng."
    view = preview(script)
    assert [(row["name"], row["id"]) for row in view["characters"]] == [
        ("Hà", "char/ha"),
        ("Hạ", "char/ha-2"),
    ]
    assert [row["id"] for row in view["locations"]] == ["loc/ha", "loc/ha-2"]
    p = new_show(tmp_path / "show", "Hà Nội")
    episode = add_episode(p, "Một")
    made = import_script(load(p.root), episode, script)
    assert made["characters"] == ["char/ha", "char/ha-2"]
    errors = [i.message for i in validate(load(p.root)) if i.level == "error"]
    assert set(errors) == {NO_PICTURE}


def test_a_place_is_not_another_one_that_starts_the_same() -> None:
    """Bug fixed (since the first script import, found 2026-12-28, 0 reports)."""
    known = {"loc/kitchen-garden": "Kitchen garden"}
    (scene,) = preview("INT. KITCHEN - DAY\n\nRain.", locations=known)["scenes"]
    assert scene["location"] == "loc/kitchen"
    (scene,) = preview("INT. KITCHEN GARDEN - DAY\n\nRain.", locations=known)["scenes"]
    assert scene["location"] == "loc/kitchen-garden"


def test_entries_in_each_alphabet(tmp_path: Path) -> None:
    show = new_show(tmp_path / "show", "रोशनी").root
    assert add_character(load(show), "रमा शर्मा", "A baker.") == "char/xn--r2bd7b"
    assert add_character(load(show), "रमा वर्मा", "Another one.").startswith("char/xn----")
    assert add_character(load(show), "The runner", "Fast.") == "char/runner"
    assert add_character(load(show), "The runner", "Another one.") == "char/the-runner"
    assert add_entry(load(show), "location", "रसोई", "A small kitchen.") == "loc/xn--o1b3fya0f"
    assert add_entry(load(show), "prop", "Hà", "A cup.") == "prop/ha"
    assert add_entry(load(show), "prop", "Hạ", "Another cup.") == "prop/ha-2"
    with pytest.raises(OlfError, match="the bible has prop/ha for 'HA' already"):
        add_entry(load(show), "prop", "HA", "A cup.")
    with pytest.raises(OlfError, match="a letter or a digit"):
        add_character(load(show), "?!", "Nobody.")
    names = {key: doc.data["name"] for key, doc in load(show).of_kind("character").items()}
    assert names["char/xn--r2bd7b"] == "रमा शर्मा"


def test_a_plan_in_hindi_and_a_place_that_starts_like_another(
    root: Path,  # noqa: F811
    change: Change,  # noqa: F811
) -> None:
    """Bug fixed before release (first occurrence, found by a test): the words of the Kitchen went
    into the Kitchen garden."""
    rows = [("location", "Kitchen garden"), ("location", "Kitchen"), ("character", "रमा शर्मा")]
    entries = [{"kind": k, "name": n, "description": f"{n}, in words."} for k, n in rows]
    view = change(entries=entries, episode={"script": HINDI})
    assert {row["name"] for row in view["places"]} == {"Kitchen garden", "Kitchen", "रसोई", "सड़क"}
    assert [row["name"] for row in view["characters"]] == ["मोहन", "रमा शर्मा"]
    script = change()["episodes"][0]["script"]
    assert "\nरमा शर्मा\n(धीरे से)\nतुम फिर देर से आए।" in script
    said = [shot.get("says") for shot in view["episodes"][0]["shots"]]
    again = change(episode={"id": "e01", "script": script})
    assert [shot.get("says") for shot in again["episodes"][0]["shots"]] == said
    assert said.count(None) == 2 and len(load(root).of_kind("character")) == 2
