"""The next step of a show in the talk (apps/studio/lib/shows-step.ts): which one asks the director, and its words."""

from __future__ import annotations

from ts_module import run_ts

NAMES = "budgetAmount budgetChoices changedFilm changedShots heldWords openSteps pictureWords sameShots stepName stepNames stepStand stepTitle stepWorks"
HELPERS = """
const { threadFamily, threadTree, workFolds } = await import("./apps/studio/lib/shows.ts");
const { threadAssets, threadShots } = await import("./apps/studio/lib/shows-assets.ts");
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
const scene = (id, count, heading) => ({ id, heading, shots: Array.from({ length: count }, (_, n) => `${id}/sh0${n + 1}0`) });
const show = (episodes, more = {}) => ({
  path: "/show", title: "Pellow", issues: [], seasons: [], episodes, ...more,
  bible: { character: [["mira", "Mira"], ["tom", "Tom"]].map(([id, name]) => ({ id: `char/${id}`, data: { name }, files: {}, used_in: [] })), location: [], prop: [{ id: "prop/lamp", data: {}, files: {}, used_in: [] }], voice: [] },
  shots: Object.fromEntries(episodes.flatMap((one) => one.scenes.flatMap((row) => row.shots.map((id) => [id, { id, takes: ["kf1", "v1"].map((name) => `${id}/${name}`), select: {} }])))),
  takes: Object.fromEntries(episodes.flatMap((one) => one.scenes.flatMap((row) => row.shots.flatMap((id) => [["kf1", "keyframe"], ["v1", "video"], ["a1", "audio"]].map(([name, kind]) => [`${id}/${name}`, { id: `${id}/${name}`, kind, status: "draft", file: `${name}.x` }]))))),
});
const one = show([{ id: "e01", title: "Low Tide", scenes: [scene("e01/s01", 5), scene("e01/s02", 3)] }]);
const two = show([{ id: "e01", title: "Low Tide", scenes: [scene("e01/s01", 3)] }, { id: "e02", title: "High Water", scenes: [scene("e02/s01", 3)] }]);
const movie = show([{ id: "e01", title: "", scenes: [scene("e01/s01", 3, "INT. TOWER - NIGHT"), scene("e01/s02", 2, "EXT. HARBOUR - DAY")] }], { template: "movie" });
const step = (makes, ids, more = {}) => ({ kind: "make", makes, of: Object.fromEntries(ids.map((id) => [id, ""])), made: {}, left: ids, state: "open", current: true, ...more });
const ask = (takes, more = {}) => ({ kind: "approve", takes, made: [], left: takes, state: "open", current: true, ...more });
const all = (of) => of.episodes.flatMap((ep) => ep.scenes.flatMap((row) => row.shots));
"""


def _run(body: str) -> None:
    proc = run_ts("apps/studio/lib/shows-step.ts", NAMES.split(), HELPERS + body)
    assert proc.returncode == 0, proc.stderr


def test_the_words_of_a_step() -> None:
    _run(
        """
const say = (of, row, ids) => [stepTitle(of, row, ids), stepNames(of, row, ids)];
const people = ["char/mira", "char/tom", "prop/lamp"], shots = all(one);
eq(say(one, step("picture", people)), ["Draw 3 pictures", "Mira, Tom and Lamp"], "characters and a thing");
eq(say(one, step("picture", people), ["char/tom"]), ["Draw Tom", ""], "one: the title has its name");
eq(say(one, step("keyframe", shots)), ["Draw 8 pictures", "Shots 01–08"], "all shots");
eq(say(one, step("video", [0, 1, 2, 4, 6].map((n) => shots[n]))), ["Render 5 videos", "Shots 01–03, 05 and 07"], "some of them");
eq(say(one, step("audio", shots.slice(2, 4))), ["Render 2 voices", "Shots 03 and 04"], "two in a row are two numbers");
eq(say(one, step("keyframe", [shots[2]])), ["Draw 1 picture", "Shot 03"], "one shot");
eq(say(two, step("keyframe", all(two))), ["Draw 6 pictures", "E01 · Shots 01–03 and E02 · Shots 01–03"], "two episodes");
eq(say(movie, step("video", movie.episodes[0].scenes[1].shots))[1], "Scene 2 · Shots 04 and 05", "a scene of a movie");
eq(say(movie, step("video", all(movie)))[1], "Shots 01–05", "two scenes of a movie");
const [kf, v] = [shots.map((id) => `${id}/kf1`), shots.map((id) => `${id}/v1`)];
eq(say(one, ask([...kf.slice(0, 2), v[4]])), ["Approve 2 pictures and 1 video", "Shots 01, 02 and 05"], "takes by their kind");
eq(say(one, ask(["e01/s01/sh010/kf9"])), ["Approve 1 take", "Shot 01"], "a take that is gone");
eq([stepName(one, "prop/lamp"), stepName(one, kf[7]), stepName(two, "e02/s01/sh020/v1")], ["Lamp", "Shot 08", "E02 · Shot 02"], "names below pictures");
const below = (of, takes) => takes.map((take) => pictureWords(of, take, takes));
eq(below(two, ["e02/s01/sh010/kf1", "e02/s01/sh020/kf1"]), ["Shot 01", "Shot 02"], "one episode: the line above names it");
eq(below(movie, all(movie).slice(2, 4).map((id) => `${id}/kf1`)), ["Shot 03", "Shot 04"], "two scenes of a movie: its numbers go on");
eq(below(two, ["e01/s01/sh010/kf1", "e02/s01/sh010/kf1"]), ["E01 · Shot\u00a001", "E02 · Shot\u00a001"], "two episodes");
eq([[], [kf[2]], [kf[2], v[2], kf[4]]].map((ids) => heldWords(one, ids)), ["", "Shot 03 has an open note.", "Shots 03 and 05 have an open note."], "who waits for a change");
"""
    )


def test_the_shots_that_get_other_directions() -> None:
    """New takes with other directions in one step (COREPRODUC-1061): what changes in each shot, and the ones that stay."""
    _run(
        """
const [a, b, c, d] = all(one), far = "e02/s01/sh010";
const words = { [a]: { changes: { description: "She waits. The lamp is behind her.", framing: "close_up" }, before: { description: "She waits.", framing: "wide" } }, [c]: { changes: { lens: "85mm" }, before: { lens: null }, new_keyframe: true } };
const rows = (of, step) => changedShots(of, step, step.left).map(({ name, text, more, picture }) => [name, text, more, picture]);
const three = step("video", [a, b, c, d], { changes: words });
eq(rows(one, three), [["Shot 01", "Framing: Wide → Close up · … The lamp is behind her.", true, false], ["Shot 03", "Lens: Not set → 85mm · A new first picture", false, true]], "the short ones first, and what is new of a description");
eq(changedShots(one, three)[0].changes.map((row) => [row.label, row.before]), [["Description", "She waits."], ["Framing", "Wide"]], "each one with its old words");
eq([sameShots(one, three), sameShots(one, three, [a, b])], ["Shots 02 and 04 as they are written.", "Shot 02 as it is written."], "the others");
eq([sameShots(one, three, [a, c]), rows(one, { ...three, left: [b, c] }).map(([name]) => name)], ["", ["Shot 03"]], "only what is left");
const both = step("keyframe", [a, far], { changes: { [a]: words[a] } });
eq([changedShots(two, both)[0].name, sameShots(two, both)], ["E01 · Shot 01", "E02 · Shot 01 as it is written."], "shots of two episodes");
eq([changedFilm(two, [far, "e02/s01/sh020"]), changedFilm(two, [a, far]), changedFilm(one, [a, b])], ["E02", "", ""], "the film of the shots, when the show has more");
eq([changedShots(one, step("keyframe", [a])), changedShots(one, step("picture", ["char/mira"])), changedShots(one, ask([`${a}/kf1`]))], [[], [], []], "none");
"""
    )


def test_how_a_step_stands() -> None:
    _run(
        """
const ids = ["char/mira", "char/tom"], shots = all(one).slice(0, 3), takes = shots.map((id) => `${id}/kf1`);
const work = (n, of, now, more) => ({ state: "rendering", work: { n, of, now, ...more } });
for (const [row, want] of [
  [step("picture", ids, work(2, 2, "char/tom")), "Drawing 2 of 2 · Tom"],
  [step("video", shots, work(1, 3, shots[0])), "Rendering 1 of 3 · Shot 01"],
  [step("picture", ids, work(1, 1, "char/mira")), "Drawing…"],
  [step("keyframe", shots, work(1, 3, shots[0], { stop: true })), "Stopping after this one…"],
  [step("picture", ids), "Waits for you"],
  [step("picture", ids, { current: false }), "A newer step is in this thread"],
  [step("keyframe", shots, { state: "done", made: { [shots[0]]: takes[0] }, left: shots.slice(1) }), "1 of 3 ready"],
  [step("picture", ids, { state: "done", made: { "char/mira": "a.png", "char/tom": "b.png" }, left: [] }), "Ready"],
  [step("picture", ids, { state: "over" }), "Not made"],
  [step("picture", ids, { state: "stale" }), "Nothing of this is left to make"],
  [ask(takes, { state: "done", made: takes, left: [] }), "Approved"],
  [ask(takes, { state: "done", made: takes.slice(1), left: takes.slice(0, 1) }), "2 of 3 approved"],
  [ask(takes, { state: "over" }), "Not approved"],
  [ask(takes, { state: "stale" }), "Nothing of this is left to approve"],
]) eq(stepStand(one, row), want, want);
"""
    )


def test_the_oldest_step_asks_first_and_none_while_its_agent_works() -> None:
    _run(
        """
const thread = (id, rows, more = {}) => ({ id, created: "1", settled_at: null, messages: rows.map(([created, proposal], n) => ({ id: `${id}-${n}`, created, by: { role: "agent" }, cites: [], text: "", proposal })), ...more });
const open = step("picture", ["char/mira"]), old = step("picture", ["char/mira"], { current: false }), done = step("video", ["e01/s01/sh010"], { state: "done" });
const rows = [
  thread("late", [["2026-12-29T10:00:09Z", open]]),
  thread("main", [["2026-12-29T10:00:01Z", old], ["2026-12-29T10:00:05Z", open], ["2026-12-29T10:00:06Z", undefined]]),
  thread("ready", [["2026-12-29T10:00:02Z", done]]),
  thread("settled", [["2026-12-29T10:00:03Z", open]], { settled_at: "2026-12-29T10:00:04Z" }),
  thread("kid", [["2026-12-29T10:00:03Z", open]], { started_by: { thread: "main", agent: "A" } }),
];
const tree = threadTree(rows), asks = (turns, threads = rows) => openSteps(threads, tree, turns).map((one) => one.row.id);
eq(asks({}), ["kid-0", "main-1", "late-0"], "the oldest first");
eq(asks({ kid: { state: "working" }, main: { state: "starting" }, late: { state: "done" } }), ["late-0"], "its own agent still works");
eq(asks({}, threadFamily(rows, tree, ["main"])), ["kid-0", "main-1"], "the page of a thread has the steps of its helpers");
eq([threadFamily(rows, tree, ["kid"]), threadFamily(rows, tree, []), threadFamily(rows, tree, ["gone"])].map((of) => of.map((one) => one.id)), [["kid"], [], []], "not those above it");
eq([thread("a", [["1", open]]), thread("b", [["1", step("video", [], { state: "rendering" })]])].map(stepWorks), [false, true], "at work");
"""
    )


def test_the_takes_of_a_step_are_in_the_viewer_of_its_talk() -> None:
    """A thread shows the takes that wait and that it touched: also the ones that a step made or asks about. Its
    place stays the one that its words name: a talk that draws a whole film is about the film."""
    _run(
        """
const [a, b, c] = all(one);
const talk = (proposal, more = {}) => ({ id: "th", created: "1", settled_at: null, messages: [{ id: "m", by: { role: "agent" }, created: "1", cites: [], text: "", proposal }], ...more });
const look = (proposal) => { const own = talk(proposal), rows = [own]; return [threadAssets(one, threadTree(rows), own, {}).rows.map((row) => row.shot), [...threadShots(threadTree(rows), own)]]; };
eq(look(step("video", [a, b], { state: "done", made: { [a]: `${a}/v1`, [b]: `${b}/v1` }, left: [] })), [[a, b], []], "what it made");
eq(look(ask([`${c}/v1`])), [[c], []], "what it asks about");
eq(look(step("video", [a, b])), [[], []], "an offer touched nothing yet");
eq(look(step("picture", ["char/mira"], { state: "done", made: { "char/mira": "a.png" }, left: [] })), [[], []], "a character is no shot");
"""
    )


def test_a_budget() -> None:
    _run(
        """
eq([0.08, 5, 5.01, 80, 900, 5000].map(budgetChoices), [[5, 10, 25], [5, 10, 25], [10, 25, 50], [100, 250, 500], [1000], []], "each one pays for this step");
for (const [text, want] of [["12", 12], [" $12.50 ", 12.5], ["12,50", 12.5], ["1,250", 1250], ["1,250.75", 1250.75], ["0.5", 0.5], ["", null], ["0", null], ["-4", null], ["ten", null], ["12.345", null], ["1e3", null], ["5 dollars", null]])
  eq(budgetAmount(text), want, `the amount ${JSON.stringify(text)}`);
eq(["0", "$0.00", "", "-4", "3"].map((text) => budgetAmount(text, true)), [0, 0, null, null, 3], "nothing is an amount too, with Go on without me");
"""
    )


def test_the_end_of_a_step_does_not_fold() -> None:
    """``workFolds`` folds the good end of a helper in the time at work: its thread tells it. The end of a step says what
    was paid, and it is told only here."""
    _run(
        """
const at = (n) => `2026-12-29T10:00:0${n}Z`, by = { role: "agent", name: "Claude Code" };
const rows = (end) => [
  { id: "m1", by: { role: "director", name: "D" }, created: at(1), text: "Go on", cites: [] },
  { id: "m2", by, created: at(2), text: "Two agents work on it.", cites: [], interim: true },
  { id: "m3", by, created: at(3), text: "2 pictures are ready, for $0.08.", cites: [], event: "done", ...end },
  { id: "m4", by, created: at(4), text: "Now the shots.", cites: [] },
];
const folded = (end) => workFolds(rows(end)).flatMap((fold) => [...fold.hidden]);
eq(folded({ thread: "th-2" }), ["m2", "m3"], "the end of a helper");
eq(folded({ answers: "m0" }), ["m2"], "the end of a step");
"""
    )
