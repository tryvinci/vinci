"""The words and the place of a proposed new take in the Studio (apps/studio/lib/shows-take.ts, COREPRODUC-911)."""

from __future__ import annotations

from ts_module import run_ts

NAMES = "takeChanges newWords takeClip takeWaits takeOffer inPlace pageThreads heldBy"
HELPERS = """
const { threadTree } = await import("./apps/studio/lib/shows.ts");
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
"""


def _run(body: str) -> None:
    proc = run_ts("apps/studio/lib/shows-take.ts", NAMES.split(), HELPERS + body)
    assert proc.returncode == 0, proc.stderr


def test_the_changes_in_words() -> None:
    _run(
        """
const show = { shots: {}, bible: { prop: [{ id: "prop/oil-can", data: {}, files: {} }], character: [{ id: "char/mira", data: { name: "Mira" }, files: {} }] } };
const say = (changes, before) => takeChanges(show, { changes, before }).map(({ label, before, after }) => `${label}: ${before} > ${after}`);
eq(say({ framing: "close_up", lens: null, amount: 0.2, hold_start: 1 }, { framing: "wide", lens: "50mm", amount: null, hold_start: 0 }),
  ["Framing: Wide > Close up", "Lens: 50mm > Not set", "Amount: Not set > 0.2", "Hold at start: 0 > 1"], "camera");
eq(say({ characters: ["char/mira", "char/gone"], props: [], center: [0.5, 0.4] }, { characters: null, props: ["prop/oil-can"], center: null }),
  ["Characters: Not set > Mira and Gone", "Props: Oil can > None", "Center: Not set > 0.5, 0.4"], "lists");
eq(say({ render: "engine" }, { render: null }), ["Made by: A video model > A camera move over the picture"], "a free move (COREPRODUC-1064)");
const shot = "e01/s01/sh010";
const pillow = { shots: { [shot]: { camera: { template: { id: "cam/pillow-shot" } } } }, bible: { camerawork: [{ id: "cam/pillow-shot", data: { camera: { render: "engine" } } }] } };
eq(takeChanges(pillow, { shot, changes: { render: "model" }, before: { render: null } }).map((row) => [row.before, row.after]), [["A camera move over the picture", "A video model"]], "its camera template moves the picture");
const film = { episodes: [{ scenes: [{ shots: [shot], characters: ["char/ira"] }] }], bible: { character: [{ id: "char/ira", data: {}, files: {}, used_in: [] }, { id: "char/mira", data: {}, files: {}, used_in: [shot] }] } };
const lines = (changes, before) => takeChanges(film, { shot, changes, before }).filter((row) => row.field === "dialogue").map((row) => [row.before, row.after])[0];
const said = [{ speaker: "char/ira", line: "Go." }];
eq(lines({ dialogue: said }, { dialogue: null }), ["Not set", "Ira, off screen: “Go.”"], "the shot shows only Mira (COREPRODUC-1047)");
eq(lines({ dialogue: said, characters: ["char/ira"] }, { dialogue: said, characters: ["char/mira"] }), ["Ira, off screen: “Go.”", "Ira: “Go.”"], "the new take shows the speaker");
eq(lines({ dialogue: said, characters: [] }, { dialogue: said, characters: null }), ["Ira: “Go.”", "Ira, off screen: “Go.”"], "the shot had the cast of its scene");
eq(lines({ dialogue: [{ ...said[0], delivery: "slow, close to a whisper" }] }, { dialogue: said }), ["Ira, off screen: “Go.”", "Ira, off screen: “Go.” (slow, close to a whisper)"], "only how it is said changes (COREPRODUC-1052)");
eq(newWords("She walks. It is dark.", "She walks. She stops. It is dark."), "… She stops. …", "only the new sentence");
eq(newWords("She walks.", "She runs."), "She runs.", "all of it is new");
eq(newWords("She walks. It is dark.", "She walks."), "She walks.", "a sentence went away");
eq(newWords("Not set", "She walks."), "She walks.", "there was none");
"""
    )


def test_what_waits_for_the_director() -> None:
    _run(
        """
const waits = (...rows) => takeWaits({ messages: rows.map((row) => ({ proposal: row && { kind: "take", current: true, ...row } })) });
eq(waits(null, { state: "open" }), "New take proposed", "open");
eq(["ready", "failed", "in_film", "stale", "rendering"].map((state) => waits({ state })), ["New take ready", "New take failed", "", "", ""], "the other states");
eq(waits({ state: "rendering", run: "r1" }), "New take waits for approval", "over a spend limit");
eq(waits({ state: "ready", current: false }, { state: "in_film" }), "", "a replaced one waits for nothing");
eq(takeWaits({ messages: [{ proposal: { state: "open", current: true } }] }), "", "a color is no take");
const film = (state, current = true) => takeWaits({ messages: [{ proposal: { kind: "film", state, current } }] });
eq([film("open"), film("failed"), film("in_film"), film("stale"), film("open", false)], ["New film proposed", "New film failed", "", "", ""], "a film (COREPRODUC-1023)");
eq(["open", "ready", "failed", "in_film", "used"].map((state) => waits({ kind: "entry", state })), ["New look proposed", "New look ready", "New look failed", "", ""], "a changed bible entry");
"""
    )


def test_the_clip_and_two_takes_in_its_place() -> None:
    _run(
        """
const row = (index, take) => ({ index, take, in: 1, out: 3, matrix: [1], file: "old.mp4" });
const cut = { episode: "e01", revision: "r", clips: [row(0, "a/v1"), row(1, "a/v1"), row(2, "b/v1")] };
eq(takeClip(cut, { episode: "e01", at: { clip: 1, revision: "r" } }).index, 1, "the engine's place");
eq(takeClip(cut, { episode: "e01", at: { clip: 1, revision: "older" } }), undefined, "another version of the cut");
eq(takeClip(cut, { episode: "e02", at: { clip: 1, revision: "r" } }), undefined, "another episode");
eq(takeClip(cut, { episode: "e01", at: null }), undefined, "stale");
const pair = { shot: "a", index: 1, old: "a/v1", made: "a/v2", shown: "a/v2" };
const take = (id) => ({ id, kind: "video", file: `${id}.mp4`, stale: false });
const put = inPlace({ takes: {} }, cut, pair, take("a/v2")).clips;
eq([put.length, put[0].index, put[0].take, put[0].file, put[0].in, put[0].out, put[0].matrix], [1, 1, "a/v2", "a/v2.mp4", 1, 3, [1]], "its trim and its color");
eq(inPlace({ takes: {} }, cut, pair, take("a/v3")) === cut, true, "a third take");
eq(inPlace({ takes: {} }, cut, { ...pair, index: 2 }, take("a/v2")) === cut, true, "the clip moved");
eq(inPlace({ takes: {} }, cut, null, take("a/v2")) === cut, true, "no compare");
"""
    )


def test_the_card_that_has_the_price_of_a_shot() -> None:
    """The page of the shot has its own button only when no card of the list has that price (COREPRODUC-1012)."""
    _run(
        """
const show = { takes: { "s/kf1": { kind: "keyframe" }, "s/v1": { kind: "video" } } };
const offer = (row) => ({ kind: "take", current: true, state: "open", shot: "s", makes: "keyframe", ...row });
const by = { role: "agent" };
const thread = (id, proposal, more) => ({ id, created: "1", messages: [{ by, proposal }, { by }], ...more });
const found = (rows, kind = "keyframe") => takeOffer(show, rows, threadTree(rows), "s", kind);
eq(found([]), undefined, "no thread");
eq(["open", "failed", "rendering"].map((state) => found([thread("a", offer({ state }))])),
  [{ thread: "a", rendering: false }, { thread: "a", rendering: false }, { thread: "a", rendering: true }], "it waits, can be tried again, or renders");
eq(["ready", "approved", "rejected", "stale", "in_film"].map((state) => found([thread("a", offer({ state }))])), [undefined, undefined, undefined, undefined, undefined], "nothing to pay");
eq([offer({ current: false }), offer({ shot: "t" }), offer({ makes: "video" })].map((row) => found([thread("a", row)])), [undefined, undefined, undefined], "a replaced one, another shot, another kind");
eq(found([thread("a", offer({ shot: undefined, makes: undefined, clip: { take: "s/v1" } }))], "video"), { thread: "a", rendering: false }, "the clip of a cut");
const hidden = thread("a", offer());
hidden.messages[0].hidden = true;
eq(found([hidden]), undefined, "a hidden message");
eq(found([thread("a", offer(), { settled_at: "2" })]), undefined, "a settled thread");
const kid = thread("kid", offer(), { started_by: { thread: "top", agent: "A" } });
eq(found([thread("top"), kid]), { thread: "kid", rendering: false }, "the thread of a helper");
eq(found([thread("top", undefined, { settled_at: "2" }), kid]), undefined, "the list folds a helper below its settled thread");
eq(found([thread("a", offer(), { settled_at: "2" }), thread("b", offer())]), { thread: "b", rendering: false }, "the one that is open");
"""
    )


def test_a_note_that_the_take_does_not_answer_holds_its_shot() -> None:
    """``heldBy``. Bug fixed before release (found in a review, 0 reports, COREPRODUC-1044): a note
    counted until a person settled it, also after the change was made."""
    _run(
        """
const take = { id: "e01/s01/sh010/kf2", provenance: { created: "2026-12-28T10:00:30Z" } };
const by = { d: "director", a: "agent" };
// "d 20 here": the director writes at 10:00:20 and cites the shot; "there": another shot; "hidden": the marks are.
const message = (text, proposal) => { const [who, at, ...words] = text.split(" "), cite = { here: "e01/s01/sh010", there: "e01/s01/sh020" }; return { by: { role: by[who] }, created: `2026-12-28T10:00:${at}Z`, text: "Darker", hidden: words.includes("hidden"), ...(words.includes("old") && { replaced_by: "m-2" }), cites: words.flatMap((word) => (cite[word] ? [{ shot: cite[word] }] : [])), proposal }; };
const held = (rows, more, proposal, one = take) => { const threads = [{ id: "th-1", created: "1", settled_at: null, messages: rows.map((row) => message(row, proposal)), ...more }, { id: "top", created: "0", settled_at: "2026-12-28T10:00:40Z", messages: [] }]; return Boolean(heldBy(threads, threadTree(threads), one)); };
const step = (changes) => ({ kind: "make", makes: "keyframe", current: true, state: "open", left: ["e01/s01/sh010", "e01/s01/sh020"], changes });
const on = { shot: "e01/s01/sh010" }, below = { started_by: { thread: "top", agent: "A" } }; // the talk above is settled at 10:00:40
for (const [what, want, ...given] of [
  ["a frame of it, after the take", true, ["d 31 here"]],
  ["in the same second", true, ["d 30 here"]],
  ["before the take: it is the answer", false, ["d 20 here"]],
  ["a mark of an agent", true, ["a 31 here"]],
  ["another shot", false, ["d 31 there"]],
  ["a note beside the shot that cites nothing", true, ["d 31"], on],
  ["the same, and its answer is the take", false, ["d 20", "a 25"], on],
  ["the agent only says that it is done", false, ["d 20", "a 40"], on],
  ["still too dark", true, ["d 20 here", "a 25", "d 40"]],
  ["about two shots: later words name no shot", false, ["d 20 here there", "d 40"]],
  ["the talk that made the show goes on", false, ["d 20 here", "d 40"], { start: true }],
  ["a picture in that talk", true, ["d 40 here"], { start: true }],
  ["settled", false, ["d 31 here"], { settled_at: "2026-12-28T10:00:40Z" }],
  ["a helper's note below a settled talk", false, ["a 31 here"], below],
  ["the director's words in it from before that", false, ["a 31 here", "d 35"], below],
  ["a new no of the director in it", true, ["a 31 here", "d 45"], below],
  ["that no in the same second", true, ["a 31 here", "d 40"], below],
  ["a late answer of the helper", false, ["a 31 here", "a 45 here"], below],
  ["its marks are hidden", false, ["d 31 here hidden"]],
  ["a corrected message", false, ["d 31 here old"]],
  ["a take with no time", true, ["d 20 here"], {}, undefined, { id: take.id }],
  ...["open", "rendering", "failed"].map((state) => [`an agent offers another take: ${state}`, true, ["d 20 here", "a 25"], {}, { kind: "take", shot: on.shot, current: true, state }]),
  ...["ready", "approved", "rejected", "stale", "in_film"].map((state) => [`that offer is ${state}`, false, ["d 20 here", "a 25"], {}, { kind: "take", shot: on.shot, current: true, state }]),
  ["a newer offer took its place", false, ["d 20 here"], {}, { kind: "take", shot: on.shot, current: false, state: "open" }],
  ["an offer for another shot", false, ["d 20 here"], {}, { kind: "take", shot: "e01/s01/sh020", current: true, state: "open" }],
  // A step with other directions for some shots (COREPRODUC-1061).
  ["a step gives it other directions", true, ["a 25"], {}, step({ [on.shot]: {} })],
  ["the step gives them to another shot, and this one is a new try", false, ["a 25"], {}, step({ "e01/s01/sh020": {} })],
  ["the step made this shot, and the others are left", false, ["a 25"], {}, { ...step({ [on.shot]: {} }), left: [] }],
  ["the director said not now", false, ["a 25"], {}, { ...step({ [on.shot]: {} }), state: "over" }],
]) eq(held(...given), want, what);
"""
    )


def test_a_thread_with_a_take_for_the_page_stays_on_it() -> None:
    _run(
        """
const thread = (id, cite, proposal, up) => ({ id, created: "1", messages: [{ cites: cite ? [{ shot: cite }] : [], proposal }], ...(up && { started_by: { thread: up, agent: "A" } }) });
const rows = [thread("main", "x"), thread("kid", "", { kind: "take", episode: "e01" }, "main"), thread("other", "y"), thread("color", "", { episode: "e01" }), thread("cited", "s")];
const ids = pageThreads(rows, threadTree(rows), (cite) => cite.shot === "s", (one) => one.episode === "e01").map((row) => row.id);
eq(ids, ["main", "kid", "cited"], "the take's thread, the one above it, and the one that cites the page");
"""
    )
