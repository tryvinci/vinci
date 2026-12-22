"""Studio Shows page helpers (apps/studio/lib/shows.ts): takes, states, sheets, recent shows."""

from __future__ import annotations

from ts_module import run_ts

LIB = "apps/studio/lib/shows.ts"
NAMES = [
    "shotLabel",
    "takesOf",
    "shownKeyframe",
    "shotState",
    "countTakes",
    "frames",
    "durationSeconds",
    "templateLabel",
    "cameraworkMenu",
    "price",
    "setShowsCredits",
    "parseRecent",
    "pushRecent",
    "folderName",
    "shortHash",
    "fileUrl",
    "episodeGroups",
    "seasonLabel",
    "framingShort",
    "episodeShots",
    "episodeOf",
    "neighbors",
    "runtimeText",
    "episodeStats",
    "chosenKeyframe",
    "takesSummary",
    "levelLabel",
    "entryName",
    "clockText",
    "clipAt",
    "timelineTicks",
    "clipLabel",
    "cueAt",
    "readyJobs",
    "andList",
    "spendText",
    "costText",
    "isOwnChoice",
    "busyText",
    "dialogueLabel",
    "silentClips",
    "sheetsOf",
    "fadeAt",
    "scriptFound",
    "keyframeEstimate",
    "newEntries",
    "choiceLabel",
    "autoLabel",
    "textStepQuestion",
    "hasApprovedTakes",
    "upcomingVideos",
    "markMissing",
    "updatedText",
    "showKey",
    "showSlug",
    "slugKey",
    "routePart",
    "partRoute",
    "matchShows",
    "guideStep",
    "showStripe",
    "PIN_STRIPES",
    "reviewTakes",
    "reviewState",
    "cutTake",
    "takeCut",
    "mediaMissing",
    "noteLive",
    "noteCovers",
    "noteStart",
    "threadNotes",
    "nextCite",
    "draftParts",
    "citeTokens",
]
SHOW = """
const take = (id, kind, stale, file) => ({ id, kind, status: "draft", stale, file });
const show = {
  path: "/shows/tidewatch",
  shots: {
    "e02/s03/sh014": { id: "e02/s03/sh014", scene: "e02/s03", error: null, select: { keyframe: "kf1" },
      takes: ["e02/s03/sh014/kf1", "e02/s03/sh014/kf2", "e02/s03/sh014/v1"] },
    "e02/s03/sh015": { id: "e02/s03/sh015", scene: "e02/s03", error: null, takes: ["e02/s03/sh015/kf1"] },
    "e02/s03/sh016": { id: "e02/s03/sh016", scene: "e02/s03", error: null, takes: [] },
    "e02/s03/sh017": { id: "e02/s03/sh017", scene: "e02/s03", error: "unknown reference loc/attic", takes: [] },
  },
  takes: {
    "e02/s03/sh014/kf1": take("e02/s03/sh014/kf1", "keyframe", false, "takes/e02/s03/sh014/kf1.png"),
    "e02/s03/sh014/kf2": take("e02/s03/sh014/kf2", "keyframe", false, "takes/e02/s03/sh014/kf2.png"),
    "e02/s03/sh014/v1": take("e02/s03/sh014/v1", "video", true, "takes/e02/s03/sh014/v1.mp4"),
    "e02/s03/sh015/kf1": take("e02/s03/sh015/kf1", "keyframe", false, null),
  },
};
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(what + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
};
"""


def _run(body: str) -> None:
    proc = run_ts(LIB, NAMES, SHOW + body)
    assert proc.returncode == 0, proc.stderr or proc.stdout


def test_takes_and_states() -> None:
    _run(
        """
eq(takesOf(show, "e02/s03/sh014").map((t) => t.id.split("/").pop()), ["kf2", "kf1", "v1"], "keyframes first, newest first");
eq(shownKeyframe(show, "e02/s03/sh014").id, "e02/s03/sh014/kf1", "select.keyframe wins over the newest");
eq(shownKeyframe(show, "e02/s03/sh015").id, "e02/s03/sh015/kf1", "no select: the newest keyframe");
eq(shownKeyframe(show, "e02/s03/sh016"), undefined, "no takes");
eq(["e02/s03/sh014", "e02/s03/sh015", "e02/s03/sh016", "e02/s03/sh017"].map((id) => shotState(show, id)),
   ["stale", "fresh", "empty", "error"], "card states");
eq(countTakes(show, Object.keys(show.shots)), { shots: 4, takes: 4, stale: 1 }, "counts");
"""
    )


def test_has_approved_takes() -> None:
    """COREPRODUC-650 shows-11: "Use approved takes" is off until a keyframe or video is approved."""
    _run(
        """
const episode = { id: "e02", scenes: [{ id: "e02/s03", shots: Object.keys(show.shots) }] };
eq(hasApprovedTakes(show, episode), false, "nothing approved");
show.takes["e02/s03/sh015/kf1"].status = "approved";
eq(hasApprovedTakes(show, episode), true, "an approved keyframe");
eq(hasApprovedTakes(show, { id: "e01", scenes: [] }), false, "another episode");
eq(hasApprovedTakes(show, undefined), false, "no episode");
show.takes["e02/s03/sh015/kf1"].status = "draft";
show.takes["e02/s03/sh014/a1"] = { id: "e02/s03/sh014/a1", kind: "audio", status: "approved" };
show.shots["e02/s03/sh014"].takes.push("e02/s03/sh014/a1");
eq(hasApprovedTakes(show, episode), false, "an approved dialogue take alone makes no cut");
"""
    )


def test_text_helpers() -> None:
    _run(
        """
eq([frames(4), frames("2.5"), frames("4s"), frames(3.5), frames("0+18"), frames(10 / 24), frames(undefined)],
   ["4+00", "2+12", "4+00", "3+12", "0+18", "0+10", ""], "a length as seconds+frames");
eq([durationSeconds("3+12"), durationSeconds("0+06"), durationSeconds("4s"), durationSeconds(2.5), durationSeconds("x")],
   [3.5, 0.25, 4, 2.5, 0], "seconds of each form");
eq([price(0), price(0.42), price(undefined), price(0.0024)], ["$0", "$0.42", "$0", "$0.0024"], "price");
setShowsCredits(true);  // a host that bills in credits (COREPRODUC-588)
eq([price(0), price(1), price(11)], ["0 credits", "1 credit", "11 credits"], "price in credits");
// Own accounts on a host (COREPRODUC-615): their part goes beside the credits, in its own unit.
const hf = { amount: 4, currency: "Higgsfield credits" };
eq([costText(2, [hf]), costText(0, [hf, { amount: 1, currency: "Higgsfield credits" }]), costText(0, [{ amount: 0.04, currency: "USD" }]), costText(3)],
   ["2 credits + 4 Higgsfield credits on your account", "5 Higgsfield credits on your account", "$0.040 on your key", "3 credits"], "own accounts");
eq(spendText(0, [], "this video", [hf]), "Spend 4 Higgsfield credits on your account on this video?", "own spend");
eq(choiceLabel({ id: "vinci:mcp_higgsfield:minimax_hailuo", name: "Hailuo 2.3 Fast", provider: "mcp_higgsfield", amount: 4, currency: "Higgsfield credits", unpriced: false }),
   "Hailuo 2.3 Fast · 4 Higgsfield credits", "own row in the menu");
eq(choiceLabel({ id: "vinci:bytedance/seedance-2.5", name: "Seedance 2.5", provider: "vinci", amount: 29, currency: "credits", unpriced: false, brand: "Vinci" }),
   "Seedance 2.5 · Vinci · 29 credits", "host brand in the menu");
eq(choiceLabel({ id: "vinci:bytedance/seedance-2.5", name: "Vinci Video Pro", provider: "vinci", amount: 29, currency: "credits", unpriced: false, brand: "Vinci" }),
   "Vinci Video Pro · 29 credits", "a name that says the brand");
eq([isOwnChoice({ currency: "USD" }), isOwnChoice({ currency: "credits" }), isOwnChoice({ currency: "PLAN" })], [true, false, false], "own choice");
eq(keyframeEstimate({ shots: 3, keyframe: { model: "vinci:seedream", amount: 0.04, currency: "USD", unpriced: false } }),
   { text: "2 keyframe options per shot · est. $0.240 on your key", total: 0, unpriced: false, own: [{ amount: 0.24, currency: "USD" }] }, "keyframes on a key");
setShowsCredits(false);
eq(shortHash("sha256:" + "a".repeat(56) + "12345678"), "sha256:aaaaaaaa…12345678", "short hash");
eq(fileUrl("/my shows/t", "takes/e02/s03/sh014/kf1.png"),
   "/vinci-api/olf/file?path=%2Fmy%20shows%2Ft&rel=takes%2Fe02%2Fs03%2Fsh014%2Fkf1.png", "file url");
"""
    )


def test_recent_shows() -> None:
    _run(
        """
eq(parseRecent("not json"), [], "bad json");
eq(parseRecent(JSON.stringify(["/a", 3, "", "/b"])), ["/a", "/b"], "strings only");
let rows = [];
for (const path of ["/1", "/2", "/3", "/4", "/5", "/6", "/7", "/2"]) rows = pushRecent(rows, path);
eq(rows, ["/2", "/7", "/6", "/5", "/4", "/3"], "newest first, no duplicates, at most 6");
eq([folderName("/Users/me/shows/tidewatch/"), folderName("C:\\\\shows\\\\demo")], ["tidewatch", "demo"], "folder name");
"""
    )


def test_open_screen_cards() -> None:
    """The open screen's grid: when each show changed, and the search over titles and folder names."""
    _run(
        """
const now = new Date(2026, 10, 18, 12, 0);
const ago = (min) => new Date(now.getTime() - min * 60000).toISOString();
eq([ago(0), ago(5), ago(150), ago(30 * 60), ago(4 * 24 * 60)].map((iso) => updatedText(iso, now)),
   ["Just now", "5 min ago", "2 h ago", "Yesterday", "4 days ago"], "recent changes");
eq(updatedText(new Date(2026, 10, 2, 12).toISOString(), now), "Nov 2", "this year: month and day");
eq(updatedText(new Date(2025, 0, 9, 12).toISOString(), now), "Jan 9, 2025", "another year");
eq([updatedText(undefined, now), updatedText("", now), updatedText("x", now)], ["", "", ""], "no date");
const rows = [
  { path: "/home/me/.vinci/shows/tidewatch", title: "Tidewatch" },
  { path: "/work/lamp-oil", title: "Untitled" },
  { path: "show:abc", title: "Night Ferry" },
];
eq(matchShows(rows, "").length, 3, "no query: every card");
eq(matchShows(rows, "  TIDE ").map((r) => r.title), ["Tidewatch"], "title, any case");
eq(matchShows(rows, "lamp").map((r) => r.title), ["Untitled"], "folder name");
eq(matchShows(rows, "show").map((r) => r.title), [], "a host path is not searched");
"""
    )


def test_season_groups() -> None:
    _run(
        """
const ep = (id) => ({ id, title: id.toUpperCase(), scenes: [] });
const tv = {
  seasons: [
    { id: "season/02", title: "Ember Tide", episodes: ["e04", "e03"] },
    { id: "season/01", title: "First Light", episodes: ["e01", "e99"] },
    { id: "season/03", episodes: [] },
  ],
  episodes: [ep("e01"), ep("e02"), ep("e03"), ep("e04")],
};
const groups = episodeGroups(tv).map((g) => [g.season ? seasonLabel(g.season) : "none", g.episodes.map((e) => e.id)]);
eq(groups, [["Season 2 · Ember Tide", ["e04", "e03"]], ["Season 1 · First Light", ["e01"]], ["none", ["e02"]]],
   "season order kept, missing and empty dropped, loose episodes last");
eq(episodeGroups({ seasons: [], episodes: [ep("e01")] }).map((g) => g.season), [null], "no seasons: one group");
eq(seasonLabel({ id: "season/03", episodes: [] }), "Season 3", "no title");
"""
    )


def test_storyboard_helpers() -> None:
    _run(
        """
const ids = Object.keys(show.shots);
const episode = { id: "e02", scenes: [{ id: "e02/s03", shots: ids }] };
show.episodes = [episode];
eq([framingShort({ framing: "close_up", lens: "50mm" }), framingShort({ framing: "dutch" }), framingShort(undefined)],
   ["CU · 50mm", "Dutch", "Shot"], "card framing label");
eq([episodeShots(episode).length, episodeOf(show, "e02/s03/sh015").id, episodeOf(show, "e09/s01/sh001")], [4, "e02", undefined], "episode of a shot");
eq(neighbors(episode, "e02/s03/sh014"), { next: "e02/s03/sh015" }, "first shot: no previous");
eq(neighbors(episode, "e02/s03/sh017"), { prev: "e02/s03/sh016" }, "last shot: no next");
eq([runtimeText(52), runtimeText(125.4)], ["0:52", "2:05"], "runtime");
show.shots["e02/s03/sh014"].duration = "4s";
show.shots["e02/s03/sh015"].duration = 2.5;
eq(episodeStats(show, episode), { shots: 4, approved: 0, stale: 1, runtime: 6.5 }, "stats before approval");
show.takes["e02/s03/sh014/kf1"].status = "approved";
eq(episodeStats(show, episode).approved, 1, "a shot with an approved keyframe");
eq([chosenKeyframe(show, "e02/s03/sh014").id, chosenKeyframe(show, "e02/s03/sh015")],
   ["e02/s03/sh014/kf1", undefined], "only select.keyframe is chosen; the newest is not");
eq(ids.map((id) => takesSummary(show, id)), ["kf1 · v1", "1 keyframe", "No takes yet", "No takes yet"], "card footer");
show.takes["e02/s03/sh014/v1"].status = "approved";
eq(takesSummary(show, "e02/s03/sh014"), "kf1 · v1 approved", "approved video");
eq([levelLabel("episode"), levelLabel(undefined)], ["from episode", "default"], "origin label");
const named = (id, data = {}) => entryName({ id, data, files: {}, used_in: [] });
eq([named("prop/brass-key"), named("voice/mira"), named("char/mira", { name: "Mira Sol" })],
   ["Brass key", "Mira's voice", "Mira Sol"], "entry names");
"""
    )


def test_cut_helpers() -> None:
    _run(
        """
const clip = (index, take, start, length, extra = {}) => ({
  index, take, shot: take.split("/").slice(0, 3).join("/"), kind: take.includes("/kf") ? "keyframe" : "video",
  file: "x.mp4", in: 0.2, out: 0.2 + length, length, start, transition: "cut", audio: "own", stale: false,
  missing: false, dialogue: [], ...extra,
});
const cut = {
  episode: "e02", duration: 6.0, stale: 1, missing: 0, audio: [],
  clips: [
    clip(0, "e02/s03/sh014/v1", 0, 4, { dialogue: [{ line: "You kept the key?" }, { line: "I did." }], stale: true }),
    clip(1, "e02/s03/sh015/kf1", 3.5, 2.5, { transition: "fade" }),
  ],
};
eq([clockText(21.43), clockText(0), clockText(65.05)], ["0:21.4", "0:00.0", "1:05.1"], "clock text");
eq(clipAt(cut, 1).clip.index, 0, "first clip");
eq(clipAt(cut, 1).offset, 1.2, "the take second includes the in point");
eq(clipAt(cut, 3.7).clip.index, 1, "inside a fade, the later clip wins");
eq(clipAt({ ...cut, clips: [] }, 1), null, "no clips");
eq(timelineTicks(52), [0, 10, 20, 30, 40, 52], "design ruler: every 10 s, then the end");
eq(timelineTicks(6), [0, 1, 2, 3, 4, 5, 6], "a short cut: every second");
eq(timelineTicks(45, 1000), [0, 10, 20, 30, 40, 45], "a wide ruler keeps every mark");
eq(timelineTicks(45, 300), [0, 10, 20, 30, 45], "a narrow ruler drops the mark that touches the end");
eq(timelineTicks(2, 300), [0, 1, 2], "a short take keeps its middle mark");
eq([clipLabel(cut.clips[0]), clipLabel(cut.clips[1])],
   [{ shot: "s03/sh014", take: "v1 · stale" }, { shot: "s03/sh015", take: "kf only · fade" }], "block words");
eq([cueAt(cut, 1), cueAt(cut, 3), cueAt(cut, 5)], ["You kept the key?", "I did.", ""], "subtitles share the clip");
const speech = { take: "e02/s03/sh014/a1", file: "takes/e02/s03/sh014/a1.wav", length: 1.1 };
const withBible = { ...show, bible: { character: [{ id: "char/mira", data: { name: "Mira Sol" } }], location: [], prop: [], voice: [] } };
const spoken = clip(0, "e02/s03/sh014/v1", 0, 4, { audio: "separate", dialogue_take: speech,
  dialogue: [{ speaker: "char/mira", line: "You kept the key?" }, { speaker: "char/mira", line: "All this time." }] });
eq(dialogueLabel(withBible, spoken), "a1 · Mira Sol", "design words: the take, then who speaks (once)");
eq(dialogueLabel(withBible, { ...spoken, dialogue_take: null }), "no dialogue take · Mira Sol", "no take chosen");
eq(dialogueLabel(withBible, { ...spoken, dialogue_take: { ...speech, stale: true } }), "a1 · Mira Sol · stale", "an old line");
eq(silentClips({ ...cut, clips: [spoken, { ...spoken, index: 1, dialogue_take: null }, cut.clips[1]] }).map((c) => c.index),
   [1], "separate audio needs a chosen dialogue take with a file");
"""
    )


def test_batch_and_render_words() -> None:
    _run(
        """
const batch = { mode: "stale", total: 0.42, unpriced: [], takes: [], jobs: [
  { shot: "e02/s03/sh014", kind: "keyframe", why: "kf1 is stale", total: 0.21 },
  { shot: "e02/s03/sh014", kind: "audio", why: "a1 is stale", total: 0.21 },
  { shot: "e02/s03/sh017", kind: null, error: "unknown reference loc/attic" },
] };
eq(readyJobs(batch).map((job) => job.kind), ["keyframe", "audio"], "a job with an error does not run");
eq(readyJobs(null), [], "no batch yet");
eq([andList(["kf1"]), andList(["kf1", "kf2"]), andList(["kf1", "kf2", "a1"]), andList([])],
   ["kf1", "kf1 and kf2", "kf1, kf2 and a1", ""], "lists in words");
eq(spendText(0.42, [], "2 renders"), "Spend $0.42 on 2 renders?", "a paid batch");
eq(spendText(0, ["openai:img"], "this render"), "Spend $0 on this render? openai:img has no flat price.", "unpriced");
eq(spendText(0, ["a", "b"], "3 keyframes"), "Spend $0 on 3 keyframes? a, b have no flat price.", "two unpriced");
eq([busyText("video"), busyText("audio"), busyText("keyframe")],
   ["Rendering video…", "Speaking dialogue…", "Drawing keyframe…"], "card words while rendering");
"""
    )


def test_sheets() -> None:
    _run(
        """
const mira = { id: "char/mira", files: { "sheet.png": "c/sheet.png", "sheet-2.png": "c/sheet-2.png" }, data: {
  sheet: "sheet.png", sheets: ["sheet-2.png", "x.png", { image: "old.png" }] } };
eq(sheetsOf(mira), [{ image: "sheet.png", file: "c/sheet.png" }, { image: "sheet-2.png", file: "c/sheet-2.png" },
   { image: "x.png", file: undefined }], "the primary sheet first, then whole files; bad rows are skipped");
eq(sheetsOf({ id: "char/x", files: {}, data: {} }), [], "no sheet yet");
"""
    )


def test_preview_fades() -> None:
    _run(
        """
const at = (index, start, length, extra = {}) => ({ index, take: `e02/s03/sh01${index}/v1`, shot: "x", kind: "video",
  file: "x.mp4", in: 0, out: length, length, start, transition: "cut", audio: "own", dialogue_take: null,
  stale: false, missing: false, dialogue: [], ...extra });
const faded = { episode: "e02", duration: 7.5, stale: 0, missing: 0, audio: [],
  clips: [at(0, 0, 4), at(1, 3.5, 4, { transition: "fade", in: 1 })] };
eq(fadeAt(faded, 3.0), null, "before the fade: one clip");
const half = fadeAt(faded, 3.75);
eq([half.from.clip.index, half.to.clip.index, half.mix], [0, 1, 0.5], "half way: both clips, half mixed");
eq([half.from.offset, half.to.offset], [3.75, 1.25], "each clip at its own time in its take");
eq(fadeAt(faded, 4.0), null, "after the fade");
eq(fadeAt({ ...faded, clips: [at(0, 0, 4), at(1, 4, 4)] }, 4.1), null, "a cut has no fade");
"""
    )


def test_cut_preview_loads_the_next_clips() -> None:
    """COREPRODUC-680: the next video clips load before the playhead reaches them."""
    _run(
        """
const at = (index, start, file, kind = "video") => ({ index, take: `t${index}`, shot: "x", kind, file, in: 0,
  out: 4, length: 4, start, transition: "cut", audio: "own", dialogue_take: null, stale: false, missing: false,
  dialogue: [] });
const cut = { episode: "e01", duration: 20, stale: 0, missing: 0, audio: [],
  clips: [at(0, 0, "a.mp4"), at(1, 4, "b.png", "keyframe"), at(2, 8, "c.mp4"), at(3, 12, null),
    at(4, 14, "c.mp4"), at(5, 16, "d.mp4"), at(6, 18, "e.mp4")] };
eq(upcomingVideos(cut, 1), ["c.mp4", "d.mp4"], "the next two video files: not stills, not a clip with no file");
eq(upcomingVideos(cut, 9), ["d.mp4", "e.mp4"], "not the file on screen now, even when a later clip repeats it");
eq(upcomingVideos(cut, 19), [], "the last clip: nothing to load");
eq(upcomingVideos({ ...cut, clips: [] }, 0), [], "no clips");
cut.clips[5].missing = true;
eq(upcomingVideos(cut, 9), ["e.mp4"], "a file the engine reports missing is never asked for");
"""
    )


def test_script_preview_words() -> None:
    _run(
        """
const view = { scenes: [{ shots: [{}, {}] }, { shots: [{}] }], shots: 3, runtime: 9,
  characters: [{ name: "Mira Sol", id: "char/mira", new: false }, { name: "Guard", id: "char/guard", new: true }],
  locations: [{ name: "Cliff path", id: "loc/cliff-path", new: true }],
  keyframe: { model: "mock:png:v1", amount: 0.04, unpriced: false } };
eq(scriptFound(view), "2 scenes · 2 characters found", "found");
eq(scriptFound(null), "No scenes yet", "empty");
eq(keyframeEstimate(view), { text: "2 keyframe options per shot · est. $0.24", total: 0.24, unpriced: false, own: [] }, "price");
eq(keyframeEstimate({ ...view, keyframe: { model: "openai:img", amount: 0, unpriced: true } }).text,
   "2 keyframe options per shot · openai:img has no flat price", "no flat price");
const entries = newEntries(view);
eq([entries.places, entries.people], [["Cliff path"], ["Guard"]], "new entries");
eq(entries.notes[0], "New location found: Cliff path. We will add it to the bible with a text description. You can upload reference images later.", "design notice");
eq(entries.notes[1].startsWith("New character found: Guard."), true, "a new character needs a sheet");
"""
    )


def test_model_menu_words() -> None:
    """Model menus and the question before a text step: an agent CLI bills its own sign-in."""
    _run(
        """
const cli = { id: "claude_code:cli", name: "Claude Code", provider: "claude_code", amount: 0, currency: "PLAN", unpriced: true };
const luna = { id: "openai:gpt-6-luna:2026-11", name: "GPT-6 Luna", provider: "openai", amount: 0, currency: "USD", unpriced: true };
const mock = { id: "mock:llm:v1", name: "Mock text", provider: "mock", amount: 0, currency: "USD", unpriced: false };
eq([cli, luna, mock].map(choiceLabel), ["Claude Code · your plan", "GPT-6 Luna · price varies", "Mock text · $0"], "rows");
eq([autoLabel("mock:llm:v1", [mock]), autoLabel("mock:mp4:v1", [mock]), autoLabel(undefined, [])],
   ["Auto · Mock text", "Auto · mock:mp4:v1", "Auto"], "auto row");
const ask = (model, unpriced) => ({ plan: [{ node: "t2t", model, amount: 0 }], total: 0, unpriced });
eq(textStepQuestion(ask("claude_code:cli", ["claude_code:cli"]), [mock, cli], "a draft"),
   "Write a draft with Claude Code? It runs on your own Claude Code sign-in and bills that account. Vinci adds no charge.", "cli");
eq(textStepQuestion(ask("codex:cli", ["codex:cli"]), [{ ...cli, id: "codex:cli", name: "Codex", tools: true }], "a shot list"),
   "Write a shot list with Codex? It runs on your own Codex sign-in and bills that account. Vinci adds no charge. It can use its own tools, such as reading your files: use it only with scripts you trust.", "cli with tools");
eq(textStepQuestion(ask(luna.id, [luna.id]), [cli, luna], "a shot list"),
   "Spend $0 on a shot list from openai:gpt-6-luna:2026-11? openai:gpt-6-luna:2026-11 has no flat price.", "token-billed");
"""
    )


def test_camerawork_menu() -> None:
    """COREPRODUC-564: the Camerawork menu of a shot, and the label of each template."""
    _run(
        """
const tu = { id: "anime/tu-to-eyes", version: 1, family: "push", name: "Track up to the eyes", notation: "T.U.",
  camera: { move: "push_in", render: "engine" }, timing: { default: "3+00" } };
const talk = { id: "anime/kuchipaku-hold", version: 1, family: "dialogue", name: "Held pose, mouth only", notation: "Kuchipaku",
  camera: { move: "static", render: "model" }, timing: { default: "dialogue" } };
const slow = { id: "anime/tu-slow", version: 1, family: "push", name: "Slow track up", camera: { render: "engine" }, timing: { default: "4+00" } };
eq([tu, talk, { id: "cam/own" }].map(templateLabel),
   ["Track up to the eyes · T.U. · Engine $0 · 3+00", "Held pose, mouth only · Kuchipaku · Model · dialogue", "cam/own · Model"], "labels");
const none = { bible: {} };
eq(cameraworkMenu(none, [tu, talk, slow]).map((g) => [g.label, g.rows.map((r) => r.value)]),
   [["Library · Push", ["anime/tu-to-eyes", "anime/tu-slow"]], ["Library · Dialogue", ["anime/kuchipaku-hold"]]], "the library by family");
const mine = { bible: { camerawork: [
  { id: "cam/tu-to-eyes", data: { ...tu, id: "cam/tu-to-eyes", source: "anime/tu-to-eyes@1" } },
  { id: "cam/key-insert", data: { id: "cam/key-insert", name: "Slow push on an object", timing: { default: "2+00" } } },
] } };
eq(cameraworkMenu(mine, [tu, talk]).map((g) => [g.label, g.rows.map((r) => r.value)]),
   [["In this show", ["cam/tu-to-eyes", "cam/key-insert"]], ["Library · Dialogue", ["anime/kuchipaku-hold"]]], "a copy is listed one time, as the show's");
eq(cameraworkMenu(mine, []).length, 1, "an older daemon has no library: the show's own templates stay");
// The visual preset picker reads each row's template: its camera, name and intent.
eq(cameraworkMenu(none, [tu]).flatMap((g) => g.rows.map((r) => r.data.camera.render)), ["engine"], "rows carry the template");
"""
    )


def test_shot_label_keeps_the_scene() -> None:
    """COREPRODUC-642 (STU-05): two shots of one episode both read "sh010" in the Shots table."""
    _run("""
if (shotLabel("e01/s01/sh010") !== "s01/sh010") throw new Error("s01");
if (shotLabel("e01/s02/sh010") === shotLabel("e01/s01/sh010")) throw new Error("labels must differ");
if (shotLabel("sh010") !== "sh010") throw new Error("bare id");
""")


def test_show_slugs_and_places_in_the_url() -> None:
    """COREPRODUC-698: `#shows/lamp-oil-b1b8cc8b/cut/e01`; only the 8-character key picks the show."""
    _run("""
const hosted = "show:b1b8cc8bd1c04ded9a6d458a7a351af0";
if (showKey(hosted) !== "b1b8cc8b") throw new Error("a host's show id");
if (showSlug(hosted, "Lamp Oil") !== "lamp-oil-b1b8cc8b") throw new Error("title + key");
if (showSlug(hosted, "  Café: Night!! ") !== "cafe-night-b1b8cc8b") throw new Error("plain words");
if (showSlug(hosted, "") !== "b1b8cc8b") throw new Error("no title");
const local = showKey("/Users/me/shows/tidewatch");
if (!/^[0-9a-f]{8}$/.test(local) || local !== showKey("/Users/me/shows/tidewatch")) throw new Error("a stable path hash");
if (local === showKey("/Users/me/shows/tidewatch2")) throw new Error("paths differ");
if (showKey("/shows/\\u{1F600}") === showKey("/shows/\\u{1F601}")) throw new Error("both UTF-16 units count");
if (slugKey("another-title-b1b8cc8b") !== showKey(hosted)) throw new Error("a rename keeps the link");
const places = [
  { view: "storyboard", episode: "e02" }, { view: "shots", episode: "e01" }, { view: "cut", episode: "e01" },
  { view: "shot", shot: "e01/s03/sh010" }, { view: "bible", entry: "char/ada" }, { view: "issues" },
];
for (const place of places) {
  if (JSON.stringify(partRoute(routePart(place))) !== JSON.stringify(place)) throw new Error("round trip " + routePart(place));
}
if (routePart({ view: "shot", shot: "e01/s03/sh010" }) !== "shot/e01/s03/sh010") throw new Error("shot part");
if (partRoute("cut") !== null || partRoute("nope/e01") !== null || partRoute("") !== null) throw new Error("unknown parts");
// The director view (COREPRODUC-850): the grid, the full cut and one shot; `direct` alone names no episode.
const direct = [
  { view: "direct", episode: "e01", at: "" }, { view: "direct", episode: "e01", at: "cut" },
  { view: "direct", episode: "e01", at: "e01/s02/sh010" },
];
for (const place of direct) {
  if (JSON.stringify(partRoute(routePart(place))) !== JSON.stringify(place)) throw new Error("direct round trip " + routePart(place));
}
eq(routePart(direct[2]), "direct/e01/s02/sh010", "a shot names its episode once");
eq(partRoute("direct"), { view: "direct", episode: "", at: "" }, "direct alone: the page picks the episode");
eq(partRoute("direct/e01/zzz"), { view: "direct", episode: "e01", at: "zzz" }, "an unknown place stays unknown, so the page says so");
""")


def test_review_state_and_one_clip_cut() -> None:
    """The director view (COREPRODUC-850): the newest picture take decides a shot's state, and a take
    plays in the cut viewer as a cut of one clip (the saved clip keeps its trims and dialogue)."""
    _run("""
const s = JSON.parse(JSON.stringify(show));
s.shots["e02/s03/sh014"].duration = "4+00";
s.takes["e02/s03/sh014/v1"].status = "approved";
eq(reviewTakes(s, "e02/s03/sh014").map((t) => t.id), ["e02/s03/sh014/v1"], "videos before keyframes");
eq(reviewTakes(s, "e02/s03/sh015").map((t) => t.id), ["e02/s03/sh015/kf1"], "no video: the keyframes");
eq(reviewState(s, "e02/s03/sh014").state, "approved", "the newest take is approved");
s.shots["e02/s03/sh014"].takes.push("e02/s03/sh014/v2");
s.takes["e02/s03/sh014/v2"] = take("e02/s03/sh014/v2", "video", false, "takes/e02/s03/sh014/v2.mp4");
eq(reviewState(s, "e02/s03/sh014"), { state: "unapproved", take: s.takes["e02/s03/sh014/v2"] }, "a newer take waits again");
s.takes["e02/s03/sh014/v2"].status = "rejected";
eq(reviewState(s, "e02/s03/sh014").take.id, "e02/s03/sh014/v1", "a rejected take is out of review");
eq(reviewState(s, "e02/s03/sh015").state, "missing", "a take with no file");
eq(["e02/s03/sh016", "e02/s03/sh017"].map((id) => reviewState(s, id).state), ["empty", "error"], "no takes, a broken shot");
s.issues = [{ level: "error", where: "assets/lock.yaml", message: "asset/1: takes/e02/s03/sh014/v1.mp4 is missing or its hash does not match" }];
eq([reviewState(s, "e02/s03/sh014").state, mediaMissing(s, s.takes["e02/s03/sh014/kf1"])], ["missing", false], "a file gone from disk");
s.issues = [];
const clip = { index: 3, take: "e02/s03/sh014/v1", shot: "e02/s03/sh014", kind: "video", file: "takes/e02/s03/sh014/v1.mp4",
  in: 0.5, out: 2.5, length: 2, start: 9, transition: "fade", audio: "separate", dialogue_take: null, stale: false, missing: false, dialogue: [] };
const cut = { episode: "e02", file: "", format: { resolution: "1280x720", fps: 24 }, clips: [clip], duration: 11, stale: 0, missing: 0, audio: [] };
eq(cutTake(cut, "e02/s03/sh014"), "e02/s03/sh014/v1", "the take the cut plays");
eq(cutTake(cut, "e02/s03/sh015"), undefined, "a shot outside the cut");
const saved = takeCut(s, s.takes["e02/s03/sh014/v1"], cut);
eq([saved.duration, saved.clips[0].in, saved.clips[0].start, saved.clips[0].transition, saved.clips[0].audio], [2, 0.5, 0, "cut", "separate"], "the cut's clip, at 0");
const own = takeCut(s, s.takes["e02/s03/sh014/v2"], cut);
eq([own.duration, own.clips[0].in, own.clips[0].out, own.clips[0].audio, own.format.fps], [4, 0, 4, "own", 24], "another take plays whole, as long as its shot");
eq(takeCut(s, s.takes["e02/s03/sh015/kf1"]).clips[0].kind, "keyframe", "a keyframe is a held still");
eq(takeCut(s, s.takes["e02/s03/sh015/kf1"]).missing, 1, "with no file, the clip is missing");
""")


def test_media_missing_reads_the_engine_message(tmp_path) -> None:
    """`mediaMissing` (the director view's Missing media) matches the engine's words for a lost file:
    `Project.local_file` in vinci_olf/project.py. A change of that message must change both."""
    import json
    import shutil
    from pathlib import Path

    import pytest
    from vinci_olf.project import OlfError, load

    root = tmp_path / "tidewatch"
    shutil.copytree(Path(__file__).resolve().parents[1] / "packages/olf/conformance/tidewatch", root)
    (root / "bible/style/mood.png").unlink()
    with pytest.raises(OlfError) as lost:
        load(root).local_file("asset/2f58f14cb2a5a8f639984afb5442f682133dbb253ac6a924c7c7ebd5c4f26126")
    _run(
        f"""
const s = {{ issues: [{{ level: "error", where: "assets/lock.yaml", message: {json.dumps(str(lost.value))} }}] }};
eq(mediaMissing(s, {{ file: "bible/style/mood.png" }}), true, "the engine's message names the lost file");
eq(mediaMissing(s, {{ file: "bible/style/other.png" }}), false, "another file is not missing");
const cut = markMissing(s, {{ clips: [{{ file: "bible/style/mood.png", missing: false }}, {{ file: "bible/style/other.png", missing: false }}], missing: 0 }});
eq(cut.clips.map((clip) => clip.missing), [true, false], "a saved cut's clip of a lost file is marked missing");
eq(cut.missing, 1, "the cut counts it");
"""
    )


def test_guide_step_follows_the_show() -> None:
    """The Shows guide reads its step from the show, not from clicks: a reload keeps the card."""
    _run("""
const at = (s, route, marks = ["show", "bible"], creating = false, stage = false) => {
  const g = guideStep(s, route, creating, stage, marks);
  return g === "done" ? "done" : g.n + "/" + g.total + " " + g.chapter + " " + g.targets[0] + (g.dim ? "" : " lit");
};
const board = { view: "storyboard", episode: "e02" };
const shot = (id) => ({ view: "shot", shot: "e02/s03/" + id });
eq(at(null, board), "1/10 Show shows-new", "open screen");
eq(at(null, board, [], true), "2/10 Show setup-create lit", "wizard: not dimmed, people type in it");
const fresh = { ...show, issues: [], takes: { ...show.takes } };
delete fresh.takes["e02/s03/sh014/v1"];
// The bible comes before the first shot: open it, then the sheet lesson, whose Got it saves "bible".
eq(at(fresh, board, ["show"]), "3/10 Bible shows-section-bible", "open the bible");
eq(at(fresh, { view: "bible", entry: "char/mira" }, ["show"]), "4/10 Bible sheet-view", "the sheet lesson");
eq(guideStep(fresh, { view: "bible", entry: "char/mira" }, false, false, []).mark, "bible", "a Got it step");
eq(at(fresh, board), "5/10 Storyboard shot-card", "storyboard: open a shot");
eq(at(fresh, shot("sh016")), "6/10 Shot render-keyframe", "no keyframe yet");
eq(at(fresh, shot("sh015")), "7/10 Shot approve-keyframe", "a keyframe, none chosen: the keyframe's Approve, not an audio take's");
eq(at(fresh, shot("sh014")), "8/10 Shot render-video", "chosen keyframe, no video");
eq(at(fresh, shot("gone")), "5/10 Storyboard shot-card", "a shot that left the show");
eq(at({ ...fresh, issues: [{ level: "error" }] }, board, ["show"]), "3/10 Show shows-banner", "errors lock render first, before the bible");
eq(at({ ...fresh, shots: {}, takes: {} }, board), "5/10 Storyboard script-open", "an empty project: add a shot first");
// A video take: approve it; an approved video sends the person to the Cut, and the Cut ends the course.
const drafted = { ...show, issues: [], takes: { ...show.takes } };
eq(at(drafted, shot("sh014")), "9/10 Shot approve-video", "approve the video: the video's Approve, not the chosen keyframe's");
drafted.takes["e02/s03/sh014/v1"] = { ...drafted.takes["e02/s03/sh014/v1"], status: "approved" };
eq(at(drafted, shot("sh014")), "10/10 Cut shows-section-cut", "an approved video: open the Cut");
eq(guideStep(drafted, shot("sh014"), false, false, ["bible"]).targets[1], "shot-back", "from a shot page: back first");
eq(at(drafted, { view: "cut", episode: "e02" }), "done", "the Cut with an approved video ends the course");
// With the 3D scene lab: Stage comes before the keyframe, and the steps after it move up by one.
const staged = (s, route) => at(s, route, ["bible"], false, true);
eq(staged(null, board), "1/11 Show shows-new", "open screen, dimmed around New show");
eq(staged(fresh, shot("sh016")), "6/11 Shot scene-lab-use-try lit", "no layout: stage it in 3D, not dimmed");
fresh.shots["e02/s03/sh016"] = { ...fresh.shots["e02/s03/sh016"], storyboard: "storyboards/e02/s03/sh016.png" };
eq(staged(fresh, shot("sh016")), "7/11 Shot render-keyframe", "a 3D layout: draw the keyframe");
eq(staged(fresh, shot("sh015")), "8/11 Shot approve-keyframe", "a keyframe skips the stage");
eq(staged(fresh, shot("sh014")), "9/11 Shot render-video", "render the video");
eq(staged(drafted, shot("sh014")), "11/11 Cut shows-section-cut", "the Cut is the last step");
""")



def test_show_stripes_match_the_engine() -> None:
    """The Bible's stripe badge: the bible's characters, sorted by ID, take the engine's pin stripes in
    turn (vinci_olf.layout COLORS -> STRIPES), so the badge is the pin's real color."""
    from vinci_olf.layout import COLORS, STRIPES

    engine = [list(STRIPES[color]) for color in COLORS]
    _run(
        f"""
eq(PIN_STRIPES, {engine!r}, "the same stripes, in the same order, as the engine");
const cast3 = {{ bible: {{ character: [{{ id: "char/tomas" }}, {{ id: "char/mira" }}, {{ id: "char/ada" }}] }} }};
eq(showStripe(cast3, "char/ada"), ["#e3261f", "red"], "sorted by ID: ada first");
eq(showStripe(cast3, "char/mira"), ["#ffe600", "yellow"], "mira second");
eq(showStripe(cast3, "char/tomas"), ["#1fa84a", "green"], "tomas third");
eq(showStripe(cast3, "loc/lamp-room"), undefined, "not a character: no stripes");
const many = {{ bible: {{ character: Array.from({{ length: 11 }}, (_, i) => ({{ id: `char/c${{String(i).padStart(2, "0")}}` }})) }} }};
eq(showStripe(many, "char/c10"), ["#e3261f", "red"], "the eleventh takes the first color again");
"""
    )


def test_agent_notes_stay_on_their_picture() -> None:
    """An agent's marks show on their take, on their frame or range, while the take keeps its file."""
    _run(
        """
const id = "e02/s03/sh014/v1";
show.takes[id].output = "asset/aa";
const note = { take: id, kind: "video", time: 1, end: null, until: 1.041667, output: "asset/aa" };
eq(noteLive(show, note), true, "the same file");
eq(noteLive(show, { ...note, output: "asset/bb" }), false, "another file under the same take ID");
eq(noteLive(show, { ...note, take: "e02/s03/sh014/v9" }), false, "a take that is gone");
eq([0.958, 1, 1.03, 1.0417].map((at) => noteCovers(note, id, at)), [false, true, true, false], "one frame");
const film = { ...note, time: 0.041708, until: 0.083417 }; // 23.976 fps on the 24 fps steps of the viewer
eq([1 / 24, 2 / 24].map((at) => noteCovers(film, id, at)), [false, true], "a step that is before the frame shows the frame before");
eq([0.9, 1, 1.5, 2, 2.1].map((at) => noteCovers({ ...note, end: 2, until: 2.042 }, id, at)), [false, true, true, true, false], "a range");
eq(noteCovers(note, "e02/s03/sh014/v2", 1), false, "another take");
eq(noteCovers({ ...note, kind: "keyframe" }, id, 3), true, "a still has one picture");
const clip = (take, start, more) => ({ take, start, in: 0, length: 5, transition: "cut", ...more });
const cut = { clips: [clip("x", 0), clip(id, 5, { in: 0.5, length: 2 }), clip("y", 7)] };
eq(noteStart(cut, note), 5.5, "the trim counts");
eq(noteStart(cut, { ...note, time: 3, until: 3.042 }), null, "trimmed off");
eq(noteStart(cut, { ...note, time: 2.5, until: 2.542 }), null, "the clip's end is the next clip");
eq(noteStart(cut, { ...note, time: 0.458333, until: 0.5 }), null, "the trim starts on the next frame");
eq(noteStart(cut, { ...note, time: 0.48, until: 0.521 }), 5, "the frame that is on screen at the trim");
eq(noteStart(cut, { ...note, time: 0.2, until: 1 }), 5, "a range that starts before the trim");
const still = takeCut(show, { id: "e02/s03/sh014/v8", kind: "video", duration: "4s" }, null, 4.041667);
eq(noteStart(still, { ...note, take: "e02/s03/sh014/v8", time: 4, until: 5.04 }), 4, "the last frame of a file that is longer than its field");
const fade = { clips: [clip("x", 0), clip(id, 4.5, { transition: "fade" }), clip("y", 9, { transition: "fade" })] };
eq(noteStart(fade, { ...note, time: 0, until: 2 }), 5, "a range opens after the fade");
eq(noteStart(fade, { ...note, time: 0.25, until: 0.292 }), 4.75, "a frame that is only in the fade");
eq(noteStart(fade, { ...note, time: 4.75, until: 4.792 }), null, "the next clip covers it");
eq(noteStart({ clips: [] }, note), null, "not in the cut");
"""
    )


def test_threads_flatten_to_the_notes_of_the_page() -> None:
    """The director view reads threads and shows one note for each picture that a message cites."""
    _run(
        """
const at = { shot: "e01/s01/sh010", take: "e01/s01/sh010/v1", kind: "video", end: null, duration: 6, output: "asset/aa" };
const cite = (n, time, mark) => ({ ...at, n, time, until: time + 0.042, size: [1920, 1080], mark });
const box = { kind: "box", x: 0.1, y: 0.1, w: 0.2, h: 0.2, label: "Lamp" };
const by = (role, name) => ({ role, name });
const threads = [
  { id: "th-2", title: "", settled_at: null, waiting: false, messages: [
    { id: "m-3", by: by("agent", "Claude"), created: "2026-12-22T10:02:00Z", text: "Fixed", hidden: false, cites: [cite(1, 2, box)] },
  ] },
  { id: "th-1", title: "", settled_at: null, waiting: true, messages: [
    { id: "m-1", by: by("director", ""), created: "2026-12-22T10:00:00Z", text: "[1] [2] [3]", hidden: true, cites: [cite(1, 1, { kind: "point", x: 0.5, y: 0.5, label: "" }), cite(2, 1, box), cite(3, 4)] },
    { id: "m-2", by: by("agent", "Claude"), created: "2026-12-22T10:01:00Z", text: "Old", hidden: false, replaced_by: "m-4", cites: [cite(4, 1, box)] },
    { id: "m-5", by: by("agent", ""), created: "2026-12-22T10:03:00Z", text: "A reply", hidden: false, cites: [] },
  ] },
];
const notes = threadNotes(threads);
eq(notes.map((note) => note.id), ["m-1", "m-1-1", "m-3"], "oldest first; one note for each picture; no corrected message, no reply");
eq(notes.map((note) => note.by), ["Director", "Director", "Claude"], "the author");
eq(notes[0].marks.map((mark) => [mark.kind, mark.n]), [["point", 1], ["box", 2]], "two marks on one frame, by their numbers");
eq(notes[1].marks, [], "a frame with no mark");
eq([notes[0].thread, notes[0].message, notes[0].hidden, notes[0].size], ["th-1", "m-1", true, [1920, 1080]], "Hide marks names the message");
eq(threadNotes([{ ...threads[0], settled_at: "2026-12-22T10:05:00Z" }])[0].settled, true, "a settled thread's notes say so");
eq(threadNotes([{ ...threads[0], messages: [{ ...threads[0].messages[0], cites: [{ ...cite(1, 2), size: undefined }] }] }])[0].size, [16, 9], "no size: 16:9");
"""
    )


def test_composer_text_becomes_parts_and_keeps_its_numbers() -> None:
    """The composer's [n] tokens become citations of the message; removing a chip renumbers the rest."""
    _run(
        """
const cite = (n) => ({ n, take: "e01/s01/sh010/v1", time: 1, until: 1.04 });
eq(nextCite(undefined), 1, "a new thread starts at 1");
eq(nextCite({ messages: [{ cites: [cite(1), cite(4)] }, { cites: [] }] }), 5, "a number is never used again");
eq(draftParts("Warmer [1] and [2].", 1, 2), ["Warmer ", { cite: 1 }, " and ", { cite: 2 }, "."], "tokens become places");
eq(draftParts("[5] here [6]", 5, 2), [{ cite: 1 }, " here ", { cite: 2 }], "a reply's numbers start at the thread's next one");
eq(draftParts("Not [3] or [0] or [x]", 1, 2), ["Not [3] or [0] or [x]"], "other brackets stay text");
eq(draftParts("", 1, 0), [], "nothing");
const drop = (text, place, first, count) => citeTokens(text, first, count, (other) => (other === place ? null : first + other - (other > place ? 2 : 1)));
eq(drop("The lamp [1] is cold, and here [2] [3] ", 1, 1, 3), "The lamp is cold, and here [1] [2] ", "remove the first: the rest move down");
eq(drop("[4] a [5] b [6] and [9]", 2, 4, 3), "[4] a b [5] and [9]", "a reply's numbers; a number that is no chip stays");
eq(citeTokens("[1] and [2]", 1, 2, (place) => 6 + place), "[7] and [8]", "a draft that moves to another thread");
"""
    )
