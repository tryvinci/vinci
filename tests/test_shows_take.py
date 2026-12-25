"""The words and the place of a proposed new take in the Studio (apps/studio/lib/shows-take.ts, COREPRODUC-911)."""

from __future__ import annotations

from ts_module import run_ts

NAMES = "takeChanges newWords takeClip takeWaits inPlace pageThreads"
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
const show = { bible: { prop: [{ id: "prop/oil-can", data: {}, files: {} }], character: [{ id: "char/mira", data: { name: "Mira" }, files: {} }] } };
const say = (changes, before) => takeChanges(show, { changes, before }).map(({ label, before, after }) => `${label}: ${before} > ${after}`);
eq(say({ framing: "close_up", lens: null, amount: 0.2, hold_start: 1 }, { framing: "wide", lens: "50mm", amount: null, hold_start: 0 }),
  ["Framing: Wide > Close up", "Lens: 50mm > Not set", "Amount: Not set > 0.2", "Hold at start: 0 > 1"], "camera");
eq(say({ characters: ["char/mira", "char/gone"], props: [], center: [0.5, 0.4] }, { characters: null, props: ["prop/oil-can"], center: null }),
  ["Characters: Not set > Mira and char/gone", "Props: Oil can > None", "Center: Not set > 0.5, 0.4"], "lists");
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
eq(["open", "ready", "failed", "in_film"].map((state) => waits({ kind: "entry", state })), ["New look proposed", "New look ready", "New look failed", ""], "a changed bible entry");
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


def test_a_thread_with_a_take_for_the_page_stays_on_it() -> None:
    _run(
        """
const thread = (id, cite, proposal, up) => ({ id, created: "1", messages: [{ cites: cite ? [{ shot: cite }] : [], proposal }], ...(up && { started_by: { thread: up, agent: "A" } }) });
const rows = [thread("main", "x"), thread("kid", "", { kind: "take", episode: "e01" }, "main"), thread("other", "y"), thread("color", "", { episode: "e01" }), thread("cited", "s")];
const ids = pageThreads(rows, threadTree(rows), (cite) => cite.shot === "s", (one) => one.episode === "e01").map((row) => row.id);
eq(ids, ["main", "kid", "cited"], "the take's thread, the one above it, and the one that cites the page");
"""
    )
