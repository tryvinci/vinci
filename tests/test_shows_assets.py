"""The takes that a review thread touched (apps/studio/lib/shows-assets.ts, COREPRODUC-874) and where Activity opens a thread."""

from __future__ import annotations

from ts_module import run_ts

HELPERS = """
const { threadTree } = await import("./apps/studio/lib/shows.ts");
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
"""
# Two episodes with three shots each; every shot has one approved take, and some a newer one that waits.
SHOW = """
const take = (id, status = "draft", extra = {}) => [id, { id, kind: "video", status, file: id + ".mp4", provenance: { created: "2026-12-23T10:00:00Z" }, ...extra }];
const shots = ["e01/s01/sh010", "e01/s01/sh020", "e01/s02/sh010", "e02/s01/sh010", "e02/s01/sh020"];
const show = {
  path: "/show", issues: [],
  episodes: ["e01", "e02"].map((id) => ({ id, scenes: [{ id: "s01", shots: shots.filter((shot) => shot.startsWith(id)) }] })),
  shots: Object.fromEntries(shots.map((id) => [id, { id, takes: [id + "/v1"] }])),
  takes: Object.fromEntries(shots.map((id) => take(id + "/v1", "approved", { approved_at: "2026-12-23T09:00:00Z" }))),
};
const draft = (id, extra) => { const [key, row] = take(id, "draft", extra); show.takes[key] = row; show.shots[id.slice(0, id.lastIndexOf("/"))].takes.push(id); };
const cites = (...takes) => ({ id: "m", cites: takes.map((one) => ({ take: one, shot: one.slice(0, one.lastIndexOf("/")) })) });
const thread = (id, messages, boss) => ({ id, messages, updated: "2026-12-23T10:00:00Z", created: "2026-12-23T10:00:00Z", ...(boss ? { started_by: { thread: boss, agent: "x" } } : {}) });
const assets = (list, busy) => { const { rows, why } = threadAssets(show, threadTree(list), list[0], busy); return why || rows.map((row) => `${row.name} ${row.take.id} ${row.words}`); };
"""


def _run(body: str) -> None:
    names = "threadAssets threadShots".split()
    proc = run_ts("apps/studio/lib/shows-assets.ts", names, HELPERS + SHOW + body)
    assert proc.returncode == 0, proc.stderr


def test_one_row_for_each_shot_that_waits_in_the_order_of_the_story() -> None:
    """The thread, its helpers and their helpers count; a shot is there once, with its newest take."""
    _run(
        """
draft("e01/s01/sh010/v2"); draft("e01/s01/sh010/v3"); draft("e02/s01/sh020/v2"); draft("e01/s02/sh010/v2");
const proposal = { kind: "take", episode: "e01", clip: { take: "e01/s02/sh010/v1" }, new_take: "e01/s02/sh010/v2" };
const list = [
  thread("top", [cites("e02/s01/sh020/v1", "e01/s01/sh010/v2"), cites("e01/s01/sh010/v1", "e01/s01/sh020/v1")]),
  thread("kid", [{ ...cites(), proposal }], "top"),
  thread("deep", [cites("e02/s01/sh010/v1", "e01/s01/sh010/v3")], "kid"),
  thread("other", [cites("e02/s01/sh010/v1")]),
];
eq(assets(list), ["Shot 01 e01/s01/sh010/v3 Unapproved take", "Shot 03 e01/s02/sh010/v2 Unapproved take", "Shot 02 e02/s01/sh020/v2 Unapproved take"], "no approved shot, no duplicate");
eq(assets(list, { "e01/s01/sh010": "video", "e02/s01/sh010": "video" }).map((row) => row.includes("in work")), [true, false, false], "a render that runs changes the words, and brings no approved shot back");
eq([...threadShots(threadTree(list), list[3])], ["e02/s01/sh010"], "another thread has its own");
const look = { kind: "entry", entry: "char/mira", shots: ["e02/s01/sh020", "e01/s01/sh020"], renders: [], clips: {} };
eq(assets([thread("top", [{ ...cites(), proposal: look }])]), ["Shot 02 e02/s01/sh020/v2 Unapproved take"], "a proposed look touches each of its shots");
"""
    )


def test_what_is_left_out() -> None:
    """A take that is gone, a lost file, a sound, a shot that the show has not, and what a corrected message cited."""
    _run(
        """
draft("e01/s01/sh010/v2", { file: "" }); draft("e02/s01/sh010/v2");
const note = (...takes) => [thread("top", [cites(...takes)])];
eq(assets(note("e01/s01/sh010/v9", "e09/s01/sh010/v1")), "No shot that this thread touched has a take to approve.", "its file is gone, and a deleted shot");
eq(assets(note("e02/s01/sh010/v7")), ["Shot 01 e02/s01/sh010/v2 Unapproved take"], "the cited take is gone: the one that waits now");
const [voice, line] = take("e02/s01/sh010/a1", "draft", { kind: "audio" }); show.takes[voice] = line; show.shots["e02/s01/sh010"].takes.push(voice);
eq(assets(note(voice)), ["Shot 01 e02/s01/sh010/v2 Unapproved take"], "a cited voice: the video of its shot, not the sound");
eq(assets(note("e01/music-1/m1")), "This thread has not touched a shot yet.", "music with no shot");
eq(assets([thread("top", [{ ...cites("e02/s01/sh010/v1"), replaced_by: "m2" }, cites()])]), "This thread has not touched a shot yet.", "the correction cites nothing");
"""
    )


def test_why_the_panel_is_empty() -> None:
    _run(
        """
const note = (...takes) => assets([thread("top", [cites(...takes)])]);
eq(note(), "This thread has not touched a shot yet.", "no shot");
eq(note("e01/s01/sh010/v1"), "The shot that this thread touched is approved.", "one");
eq(note("e01/s01/sh010/v1", "e02/s01/sh010/v1"), "Every shot that this thread touched is approved.", "all");
delete show.takes["e01/s01/sh020/v1"];
eq(note("e01/s01/sh010/v1", "e01/s01/sh020/v1"), "No shot that this thread touched has a take to approve.", "one has no take at all");
"""
    )


def test_where_activity_opens_a_thread() -> None:
    """COREPRODUC-872: one shot keeps its place; more than one, or none, has its own page."""
    proc = run_ts(
        "apps/studio/lib/shows-activity.ts",
        ["activityRoute", "activityPlace"],
        HELPERS
        + """
const row = (more) => ({ id: "th-1", episode: "e02", shot: "e02/s03/sh014", cut: false, ...more });
const at = (more) => { const { at, episode } = activityRoute(row(more)); return `${at} ${episode}`.trim(); };
eq([at({ shots: 1 }), at({ shots: 1, cut: true }), at({ shots: 3 }), at({ shots: 0, episode: "", shot: "" }), at({})], ["e02/s03/sh014 e02", "cut e02", "thread", "thread", "e02/s03/sh014 e02"], "places; no number is an older daemon");
eq([activityPlace(row({ shots: 1, number: 7 })), activityPlace(row({ shots: 1 })), activityPlace(row({ shots: 3 })), activityPlace(row({ shots: 0, episode: "" }))], ["E02 \\u00b7 Shot 07", "E02 \\u00b7 s03/sh014", "3 shots", ""], "words; no number: an older daemon, or a shot that is gone");
""",
    )
    assert proc.returncode == 0, proc.stderr


def test_activity_groups_snoozes_and_questions() -> None:
    """COREPRODUC-913: the groups, the words of a snooze, and the question that waits for the director."""
    proc = run_ts(
        "apps/studio/lib/shows-activity.ts",
        ["activityGroup", "activityWords", "snoozeUntil", "snoozeText", "openQuestion", "answerText"],
        HELPERS
        + """
const snoozed = { at: "2026-12-24T10:00:00Z", until: null };
eq(["needs_you", "done", "working", "settled"].map((state) => activityGroup({ state })), ["you", "you", "working", "settled"], "groups");
eq([activityGroup({ state: "done", snoozed }), activityGroup({ state: "settled", snoozed })], ["snoozed", "settled"], "a snooze; settled wins");
eq([activityWords({ state: "needs_you", why: "question" }), activityWords({ state: "done", why: "" }), activityWords({ state: "settled", why: "" })], ["Question", "Done", ""], "words");
const now = new Date(2026, 11, 24, 15, 30);
eq(new Date(snoozeUntil("hour", now)).getTime() - now.getTime(), 3600e3, "one hour");
eq(new Date(snoozeUntil("tomorrow", now)).getHours(), 9, "tomorrow at nine");
eq([snoozeUntil("answer", now), snoozeText(null, now), snoozeText(snoozeUntil("tomorrow", now), now)], [null, "Until a new answer", "Until tomorrow"], "until an answer");
eq(activityWords({ state: "done", why: "", snoozed }, now), "Until a new answer", "a snoozed row says until when");
const q = [{ question: "Longer?", options: [{ label: "Yes", detail: "" }, { label: "No", detail: "" }] }];
const msg = (id, role, created, more = {}) => ({ id, by: { role, name: role }, created, ...more });
const thread = (id, messages, settled_at = null) => ({ id, messages, settled_at });
const asked = thread("a", [msg("m1", "director", "1"), msg("m2", "agent", "2", { questions: q })]);
eq(openQuestion([asked])?.row.id, "m2", "an open question");
eq(openQuestion([thread("a", [...asked.messages, msg("m3", "director", "3")])]), null, "the director answered");
eq(openQuestion([thread("a", asked.messages, "4")]), null, "settled");
const newer = thread("b", [msg("m4", "agent", "5", { questions: q })]);
eq(openQuestion([asked, newer])?.row.id, "m4", "the newer question");
eq([answerText(q, [""]), answerText(q, [" Yes "])], [null, "Longer?\\nYes"], "the answer waits for every question");
""",
    )
    assert proc.returncode == 0, proc.stderr


def test_the_engine_s_words_name_a_shot_as_the_page_does() -> None:
    """Bug fixed (first occurrence, found by a review, 0 reports, COREPRODUC-1042): the reason why
    a film cannot be exported named a file path."""
    proc = run_ts(
        "apps/studio/lib/shows-assets.ts",
        ["plainShots", "plainNames"],
        HELPERS
        + SHOW
        + """
show.bible = { character: [{ id: "char/mira", data: { name: "Mira Sol" }, files: {}, used_in: [] }], location: [], prop: [], voice: [], camerawork: [] };
eq(plainNames(show, "char/mira (description) and 1 more changed"), "Mira Sol (description) and 1 more changed", "a person");
eq(plainNames(show, "loc/old-pier (light) changed"), "Old pier (light) changed", "a place that the show lost");
eq(plainNames(show, "the shot's description changed"), "the shot's description changed", "no name");
const ids = ["e02/s01/sh010", "e02/s03/sh016"];
eq(plainShots(ids, "the film needs takes/e02/s03/sh016/v1.mp4, which is not in the show any more"), "the film needs Shot 02 · v1, which is not in the show any more", "a file");
eq(plainShots(ids, "e02/s01/sh010/kf2 is stale. See e02/s03/sh016."), "Shot 01 · kf2 is stale. See Shot 02.", "a take and a shot");
eq(plainShots(ids, "takes/e01/s01/sh010/v1.mp4 and exports/e02/e02.srt stay"), "takes/e01/s01/sh010/v1.mp4 and exports/e02/e02.srt stay", "not in this episode");
""",
    )
    assert proc.returncode == 0, proc.stderr
