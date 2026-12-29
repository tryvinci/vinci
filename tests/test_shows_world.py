"""The entries, groups, words, faults and looks of World in the Studio (apps/studio/lib/shows-world.ts, COREPRODUC-1024)."""

from __future__ import annotations

from pathlib import Path

from vinci_olf.validate import NO_PICTURE

from ts_module import run_ts

NAMES = (
    "worldRows worldGroups worldFacts worldEntry worldTally phrases bare changedPhrases lookNames lookPictures "
    "drawnLook backWords otherLook swappedShots agedShots agedWords voiceLines voiceTake pointWords stepTrail trailBack worldRoute shotCall shotTag"
)
HELPERS = """
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
const entry = (id, name, more = {}) => ({ id, data: { name, description: `${name}, in words.`, ...more.data }, files: more.files || {}, used_in: more.used_in || [], file: "", ...(more.draw ? { draw: more.draw } : {}) });
const shots = ["e01/s01/sh010", "e01/s01/sh020"];
const show = {
  path: "/s", title: "Show", hashes: {},
  bible: {
    character: [entry("char/tomas", "Tomas", { data: { sheet: "sheet.png" }, files: {}, used_in: [shots[1]] }), entry("char/mira", "Mira", { data: { sheet: "a.png", voice: "voice/mira" }, files: { "a.png": "bible/characters/mira/a.png" }, used_in: shots })],
    location: [entry("loc/cliff", "Cliff", { used_in: shots, draw: "new" })], prop: [entry("prop/can", "Can", { draw: "new" })], voice: [], camerawork: [],
  },
  style: null,
  faults: [{ entry: "char/tomas", name: "Tomas", kind: "picture", file: "bible/characters/tomas/sheet.png", why: "missing", used_in: [shots[1]] }, { entry: "char/ada", name: "Ada", kind: "file", file: "bible/characters/ada/ada.yaml", why: "bad", used_in: [shots[1], shots[0]] }],
  episodes: [{ id: "e01", scenes: [{ id: "e01/s01", location: "loc/cliff", characters: ["char/ada"], shots }] }],
  shots: Object.fromEntries(shots.map((id) => [id, { id, takes: [`${id}/a1`], dialogue: [{ speaker: "char/mira", line: "Hello." }] }])),
  takes: Object.fromEntries(shots.map((id) => [`${id}/a1`, { id: `${id}/a1`, kind: "audio", status: "approved", file: "a.wav" }])),
  issues: [],
};
"""


def _run(body: str) -> None:
    proc = run_ts("apps/studio/lib/shows-world.ts", NAMES.split(), HELPERS + body)
    assert proc.returncode == 0, proc.stderr


def test_the_entries_and_their_faults() -> None:
    _run(
        """
const rows = worldRows(show);
eq(rows.map((row) => `${row.name}: ${worldFacts(row)}`), [
  "Mira: Character · 2 shots", "Ada: Vinci cannot read it", "Tomas: Picture is gone", "Cliff: Place · 2 shots", "Can: New thing · no picture yet"], "the most used first in its kind");
eq(rows.map((row) => [row.gone, row.fault?.kind || "", row.draw]), [[false, "", ""], [false, "file", ""], [true, "picture", ""], [false, "", "new"], [false, "", "new"]], "faults and what can be drawn");
eq(rows[1].shots, shots, "the shots of an entry with a broken file");
eq(worldFacts({ ...rows[2], fault: { ...rows[2].fault, kind: "file" } }), "Vinci cannot read it", "a picture out of the show is a fault of the file");
eq(["voice/mira", "char/ada", "char/nobody", "style"].map((id) => worldEntry(show, id)), ["char/mira", "char/ada", "", ""], "which page an address opens");
eq(worldTally(rows), "3 characters · 1 place · 1 thing", "tally");
eq(["char/ada", "char/soot", "prop/oil-can"].map((entry) => pointWords(show, { entry, part: "" })), ["Ada", "Soot", "Oil can"], "a name with no file, and of an entry that is out of the show");
eq(voiceLines(show, "char/mira"), 2, "spoken lines");
"""
    )


def test_a_person_who_is_only_heard() -> None:
    """No shot shows them (COREPRODUC-1047): the page counts the shots that have their voice, and plays it."""
    _run(
        """
const ira = { ...entry("char/ira", "Ira", { draw: "new" }), heard_in: [shots[1], shots[0], "e09/s01/sh010"] };
const heard = { ...show, faults: [], bible: { ...show.bible, character: [ira, ...show.bible.character] } };
for (const shot of shots) heard.shots = { ...heard.shots, [shot]: { ...heard.shots[shot], dialogue: [{ speaker: "char/ira", line: "Go." }] } };
const row = worldRows(heard).find((one) => one.id === "char/ira");
eq([worldFacts(row), row.shots, row.heard], ["Only heard · 2 shots", [], shots], "in the order of the story");
eq(voiceTake(heard, "char/ira", row.heard)?.id, `${shots[0]}/a1`, "a line of the voice");
eq(worldFacts({ ...row, shots: [shots[0]], heard: [shots[1]] }), "Character · 1 shot", "one picture shows the person");
eq(worldFacts({ ...row, heard: [] }), "New character · no picture yet", "no shot has the person");
"""
    )


def test_many_entries_come_in_groups() -> None:
    _run(
        """
const many = { ...show, faults: [], bible: { ...show.bible, character: Array.from({ length: 24 }, (_, i) => entry(`char/c${i}`, `Person ${i}`)) } };
const rows = worldRows(many);
eq(worldGroups(rows).map((group) => [group.name, group.rows.length, group.all]), [["Characters", 8, 24], ["Places", 1, 1], ["Things", 1, 1]], "the first of each kind");
eq(worldGroups(rows, "", new Set(["Characters"]))[0].rows.length, 24, "all of them");
eq(worldGroups(rows, "person 23").map((group) => group.rows.map((row) => row.name)), [["Person 23"]], "a search");
eq(worldGroups(rows, "nobody"), [], "nothing has this name");
"""
    )


def test_what_a_new_look_changes() -> None:
    _run(
        """
const before = "Young keeper, about 17. Amber eyes, a navy duffle coat over a cream sweater, brown boots.";
const after = "Young keeper, about 17. Amber eyes, a yellow duffle coat over a cream sweater, brown boots.";
eq(changedPhrases(before, after), { out: ["a navy duffle coat over a cream sweater"], came: ["a yellow duffle coat over a cream sweater"] }, "only the piece that differs");
eq(lookNames(before, after), ["Navy duffle coat", "Yellow duffle coat"], "names");
eq(lookNames(before, `${before} One scar.`), ["", ""], "no name when nothing went");
eq(phrases("A, b. C").map(bare), ["A", "b", "C"], "pieces");
const mira = worldRows(show)[0];
const [was, now] = ["bible/characters/mira/a.png", "bible/characters/mira/sheet-2.png"];
const look = (state, worn = "old", more = {}) => ({ kind: "entry", entry: "char/mira", current: true, state, worn, drawn: [{ path: "sheet", asset: "abc", old: was, file: worn === "new" ? now : null }], before: { description: before }, changes: { description: after }, ...more });
eq(lookPictures(show, mira, look("drawn")).map((one) => `${one.name} ${one.why}`), ["Yellow duffle coat New", "Navy duffle coat Now"], "the new one waits beside the one of now");
const film = { ...mira, pictures: [{ ...mira.pictures[0], file: now }] };
// "Now" is the picture that the entry has, also when the film does not play it: ready, or after Undo all.
for (const state of ["in_film", "ready", "rendering"])
  eq(lookPictures(show, film, look(state, "new")).map((one) => `${one.name} ${one.why} ${one.file}`), [`Yellow duffle coat Now ${now}`, `Navy duffle coat Before ${was}`], state);
// The words below a picture are its own ones, when the entry has other words now.
eq(lookPictures(show, film, look("ready", "new")).map((one) => one.words), [undefined, before], "the old picture has the old words");
eq(lookPictures(show, mira, look("drawn")).map((one) => one.words), [after, undefined], "the new picture has the new words");
eq(lookPictures(show, film, look("drawn", "old", { drawn: [{ path: "forms.ember.views.front", asset: "abc", old: "e.png", file: null }] })).map((one) => one.name), ["Yellow duffle coat", "Navy duffle coat", "First picture"], "the look of a form");
eq(lookPictures(show, film, look("ready", "")).map((one) => one.file), [now], "the person gave a third picture");
eq(lookPictures(show, film, look("ready", "new", { drawn: [{ path: "sheet", asset: "abc", old: null, file: now }] })).length, 1, "the old picture is gone");
eq(lookPictures(show, film, look("ready", "new", { changes: { description: after.replace("brown", "green") } })).map((one) => `${one.name}${one.why}`), ["Now", "Before"], "no name when two parts change");
eq(backWords(look("ready", "new")), { get: "New shots get the yellow duffle coat now.", other: "navy duffle coat", back: "Put the navy duffle coat back" }, "the way back");
eq(backWords(look("ready", "old")), { get: "New shots get the navy duffle coat now.", other: "yellow duffle coat", back: "Put the yellow duffle coat back" }, "and the way to the new one again");
eq(backWords(look("ready", "new", { before: { description: null } })), { get: "New shots get the new look now.", other: "old look", back: "Put the old look back" }, "no name");
eq(backWords(look("used", "new", { changes: { description: "The same." }, before: { description: "The same." } })), { get: "New shots get the new picture now.", other: "old picture", back: "Put the old picture back" }, "the words were there before");
// Which look one press can give the entry: the other one of the two, while its picture is there.
const made = { renders: [{ shot: "a", new_take: "a/kf2" }] };
const both = (state, worn, more = {}) => otherLook({ ...look(state, worn), renders: [], drawn: [{ path: "sheet", asset: "abc", old: was, file: now }], ...more });
eq([both("ready", "new"), both("used", "new"), both("in_film", "new")], ["old", "old", "old"], "the old one");
eq([both("ready", "old", made), both("in_film", "old", made), both("failed", "old", made)], ["new", "new", "new"], "the new one, when a take shows it");
eq([both("open", "old"), both("drawn", "old"), both("rendering", "old", made), both("ready", "", made), both("ready", "old", { ...made, current: false })], ["", "", "", "", ""], "not yet, or not any more");
eq([both("ready", "new", { drawn: [{ path: "sheet", asset: "abc", old: null, file: now }] }), both("ready", "old", { ...made, drawn: [{ path: "sheet", asset: "abc", old: was, file: null }] })], ["", ""], "its picture is gone");
eq([both("ready", "new", { drawn: [] }), both("ready", "old", { ...made, drawn: [] })], ["old", "new"], "only the words changed");
eq(lookPictures(show, mira, undefined).length, 1, "no new look");
const thread = (created, proposal) => ({ messages: [{ created, proposal, cites: [] }] });
eq(drawnLook([thread("2", look("drawn")), thread("3", look("stale")), thread("1", look("ready"))], "char/mira")?.look.state, "drawn", "the newest that still fits");
eq(drawnLook([thread("2", look("open", "old", { drawn: [] }))], "char/mira"), undefined, "nothing is drawn");
eq(drawnLook([thread("2", look("used", "new", { shots: [] }))], "char/mira")?.look.state, "used", "a look that no take shows");
"""
    )


def test_a_look_has_a_clear_name_or_none() -> None:
    _run(
        """
const names = (a, b) => lookNames(a, b);
eq(names("Grey beard, round glasses, a brown wax jacket.", "Grey beard, small square glasses, a green wax jacket."), ["", ""], "two parts change");
eq(names("Old man, a brown wax jacket.", "Old man, a green wax jacket."), ["Brown wax jacket", "Green wax jacket"], "one part");
eq(names("Short hair.", "Long hair."), ["Short hair", "Long hair"], "two words");
eq(names("A hat, red.", "A hat, blue."), ["", ""], "one word says nothing");
eq(names("A coat over a long red scarf.", "A coat over a long blue scarf."), ["Red scarf", "Blue scarf"], "after the first words");
eq(names("A dented old tin oil can.", "A shiny new brass oil can."), ["", ""], "five words are cut off nowhere");
eq(names("A red coat.", "An extraordinarily long and heavy winter coat."), ["", ""], "one of the two has no clear name");
"""
    )


def test_the_shots_that_a_new_picture_makes_old() -> None:
    _run(
        """
const [a, b] = shots;
const still = (id, more = {}) => ({ id, kind: "keyframe", status: "approved", stale: false, file: "a.png", ...more });
const made = (...rows) => ({ ...show, shots: Object.fromEntries(shots.map((id) => [id, { ...show.shots[id], takes: [`${id}/a1`, ...rows.map((row) => row.id).filter((one) => one.startsWith(id))] }])), takes: { ...show.takes, ...Object.fromEntries(rows.map((row) => [row.id, row])) } });
eq(agedShots(show, ["loc/cliff"]), 0, "a voice alone has no picture");
eq(agedShots(made(still(`${a}/kf1`), still(`${b}/kf1`)), ["loc/cliff"]), 2, "both show it");
eq(agedShots(made(still(`${a}/kf1`), still(`${b}/kf1`)), ["char/tomas", "prop/can"]), 1, "one shot has Tomas, none has the can");
eq(agedShots(made(still(`${a}/kf1`), still(`${b}/kf1`)), ["char/mira", "loc/cliff"]), 2, "a shot with both counts one time");
eq(agedShots(made(still(`${a}/kf1`, { stale: true }), still(`${b}/kf1`)), ["loc/cliff"]), 1, "one is out of date already");
eq(agedShots(made(still(`${a}/kf1`, { status: "rejected" })), ["loc/cliff"]), 0, "a rejected take asks for nothing");
eq(agedWords(0), "", "nothing to say");
eq(agedWords(1), "1 shot shows it. Your film stays as it is, and this shot is marked as out of date.", "one");
eq(agedWords(7, true), "7 shots show them. Your film stays as it is, and these shots are marked as out of date.", "more");
"""
    )


def test_back_goes_to_the_page_that_opened_it() -> None:
    _run(
        """
const shot = (at) => ({ view: "direct", episode: "e01", at });
const grid = shot("");
let trail = [grid, shot("e01/s01/sh010"), worldRoute("char/mira")].reduce(stepTrail, []);
eq(trailBack(trail, "shot")?.at, "e01/s01/sh010", "from an entry to its shot");
trail = stepTrail(trail, worldRoute("char/tomas"));
eq(trailBack(trail, "shot")?.at, "e01/s01/sh010", "the next entry is no step in");
trail = stepTrail(trail, shot("e01/s01/sh010"));
eq([trail.length, trailBack(trail, "grid")?.at], [2, ""], "back is no new step");
const fresh = { ...grid, thread: "new" };
eq(trailBack([fresh, shot("e01/s01/sh010"), shot("e01/s01/sh020")].reduce(stepTrail, []), "grid"), fresh, "the field of a new talk has the project beside it");
"""
    )


def test_the_place_of_a_shot_has_the_words_of_its_show() -> None:
    _run(
        """
const more = [...show.episodes, { id: "e02", title: "Rooftops", scenes: [] }];
const film = { season: { one: "Campaign", many: "Campaigns" }, episode: { one: "Film", many: "Films" } };
eq([show, { ...show, episodes: more }, { ...show, episodes: more, levels: film }].map((one) => [shotCall(one, shots[1]), shotTag(one, shots[1])]),
  [["Shot 02", "02"], ["E01 \\u00b7 Shot 02", "E01 02"], ["Film 1 \\u00b7 Shot 02", "02"]], "one episode, more, and films");
"""
    )


def test_a_name_on_a_shot_opens_its_entry_and_back_returns_to_the_shot() -> None:
    _run(
        """
const grid = { view: "direct", episode: "e01", at: "" };
const shot = { view: "direct", episode: "e01", at: shots[0] };
const mira = worldRoute("char/mira");
const walk = (...way) => way.reduce((trail, to) => stepTrail(trail, to), []);
const way = [grid, mira, { ...shot, into: true }, { ...mira, into: true }];
eq(trailBack(walk(...way), "shot"), shot, "the name was pressed on the shot");
eq(trailBack(walk(...way, shot), "entry"), mira, "and the shot was opened from the entry");
eq(trailBack(walk(...way, shot, mira), "shot"), undefined, "Back and Back: no way round in a circle");
"""
    )


def test_the_studio_knows_the_words_of_the_engine_for_no_picture() -> None:
    lib = Path(__file__).parent.parent / "apps/studio/lib/shows.ts"
    assert f'const NO_PICTURE = "{NO_PICTURE}";' in lib.read_text(encoding="utf-8")
