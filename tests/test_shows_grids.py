"""One grid at every level (apps/studio/lib/shows-grids.ts): shot names, where `direct` opens, the URL
parts of the season grids, and the words and steps of a card."""

from __future__ import annotations

from ts_module import run_ts

LIB = "apps/studio/lib/shows-grids.ts"
NAMES = ["directTop", "tally", "stateOf", "groupTone", "reviewTone", "seasonShort", "seasonTitle", "episodeSteps", "groupOf"]
HELPERS = """
const { shotTitle, routePart, partRoute } = await import("./apps/studio/lib/shows.ts");
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
const ep = (id, shots = []) => ({ id, title: id.toUpperCase(), scenes: [{ id: "s01", shots }] });
const tv = (seasons, episodes) => ({ path: "/show", issues: [], seasons, episodes, shots: {}, takes: {} });
"""


def _run(body: str) -> None:
    proc = run_ts(LIB, NAMES, HELPERS + body)
    assert proc.returncode == 0, proc.stderr or proc.stdout


def test_a_shot_title_else_the_first_words_of_its_description() -> None:
    _run("""
const show = { shots: {
  "e01/s01/sh010": { title: "  The   lighthouse ", description: "Long words." },
  "e01/s01/sh020": { description: "The cliff path at dusk. The white lighthouse stands on the rock." },
  "e01/s01/sh030": { description: "Mira climbs the iron stair to the lamp room, slowly" },
  "e01/s01/sh040": { description: "" },
  "e01/s01/sh050": { description: "Anju, Basheer and Dev stand squeezed shoulder to shoulder, stiff and polite." },
  "e01/s01/sh060": { description: "Out on the sea wall, the can stands beside the bag." },
  "e01/s01/sh070": { description: "Nila speaks (softly, to the boat)." },
  "e01/s01/sh080": { description: "Conductor speaks (looks at the drawing)." },
  "e01/s01/sh090": { description: "Nila (8) looks at the rain." },
} };
eq(shotTitle(show, "e01/s01/sh010"), "The lighthouse", "the title, one line");
eq(shotTitle(show, "e01/s01/sh020"), "The cliff path at dusk", "the first clause");
eq(shotTitle(show, "e01/s01/sh030"), "Mira climbs the iron stair…", "cut at a word to 28 characters");
eq(shotTitle(show, "e01/s01/sh040"), "s01/sh040", "no words: the file label");
eq(shotTitle(show, "e01/s01/sh050"), "Anju, Basheer and Dev stand…", "one word before a comma says too little");
eq(shotTitle(show, "e01/s01/sh060"), "Out on the sea wall", "a clause before a comma");
eq(shotTitle(show, "e01/s01/sh070"), "Nila speaks", "a comma inside a bracket: not half of it");
eq(shotTitle(show, "e01/s01/sh080"), "Conductor speaks…", "a cut inside a bracket: not half of it");
eq(shotTitle(show, "e01/s01/sh090"), "Nila (8) looks at the rain", "a whole bracket stays");
eq(shotTitle(show, "e01/s01/sh999"), "s01/sh999", "a shot that is gone");
""")


def test_direct_opens_the_top_level_of_the_show() -> None:
    _run("""
const two = tv([{ id: "season/01", episodes: ["e01"] }, { id: "season/02", episodes: ["e02"] }], [ep("e01"), ep("e02")]);
eq(directTop(two), { view: "seasons" }, "two seasons: the season grid");
eq(directTop(tv([{ id: "season/01", episodes: ["e01"] }], [ep("e01"), ep("e02")])), { view: "seasons" }, "an episode in no season is one more group");
eq(directTop(tv([{ id: "season/01", episodes: ["e01", "e02"] }], [ep("e01"), ep("e02")])), { view: "season", season: "season/01" }, "one season, two episodes");
eq(directTop(tv([], [ep("e01"), ep("e02")])), { view: "season", season: "" }, "no seasons, two episodes");
eq(directTop(tv([], [ep("e01")])), { view: "direct", episode: "e01", at: "" }, "one episode: its shot grid");
eq(directTop(tv([], [])), { view: "season", season: "" }, "no episodes: the empty grid, with New episode");
eq(groupOf(two, { episode: "e02" }).season.id, "season/02", "the season of an episode");
eq([seasonShort(two.seasons[0]), seasonShort(null), seasonTitle({ id: "season/03" }), seasonTitle({ id: "season/01", title: "Lantern Sound" }), seasonTitle(null)],
   ["S1", "Episodes", "Season 3", "Lantern Sound", "Other episodes"], "season names");
""")


def test_the_season_grids_have_their_own_url_parts() -> None:
    _run("""
for (const place of [{ view: "seasons" }, { view: "season", season: "season/01" }, { view: "season", season: "" }]) {
  eq(partRoute(routePart(place)), place, "round trip " + routePart(place));
}
eq([routePart({ view: "seasons" }), routePart({ view: "season", season: "season/02" }), routePart({ view: "season", season: "" })], ["seasons", "season/02", "season"], "parts");
eq(partRoute("direct"), { view: "direct", episode: "", at: "" }, "an old link: the page picks the level");
eq(partRoute("direct/e01"), { view: "direct", episode: "e01", at: "" }, "an old episode link");
""")


def test_card_words_and_steps() -> None:
    _run("""
eq(tally(["decide", "decide", "work", "change", "approved"]), "2 to decide · 1 in work · 1 change", "the open work");
eq(tally(["change", "change"]), "2 changes", "plural");
eq([tally(["approved", "approved"]), tally(["approved", "quiet"]), tally([])], ["All approved", "Nothing to decide", "No shots yet"], "no open work");
eq([stateOf(["quiet", "quiet"]), stateOf(["approved", "quiet"]), stateOf([])], ["Not started", "Nothing to decide", "No shots yet"], "a film or a scene with no take");
eq([groupTone(["approved", "change", "decide"]), groupTone(["approved", "work"]), groupTone(["approved"]), groupTone(["approved", "quiet"]), groupTone([])],
   ["decide", "work", "approved", "quiet", "quiet"], "a group takes the first open tone; approved only when all are");
eq(["approved", "unapproved", "missing", "error", "empty"].map(reviewTone), ["approved", "decide", "decide", "decide", "quiet"], "home card steps");
// A shot grid step: a render that runs first, then a take that waits, then an open note; weight = the shot's length.
const take = (id, status) => [id, { id, kind: "keyframe", status, file: id + ".png", provenance: { created: "2026-12-23T10:00:00Z" } }];
const shots = ["e01/s01/sh010", "e01/s01/sh020", "e01/s01/sh030", "e01/s01/sh040"];
const show = { path: "/show", issues: [], seasons: [], episodes: [ep("e01", shots)],
  shots: Object.fromEntries(shots.map((id, i) => [id, { id, duration: i ? null : "3+00", takes: i === 3 ? [] : [id + "/kf1"] }])),
  takes: Object.fromEntries([take("e01/s01/sh010/kf1", "approved"), take("e01/s01/sh020/kf1", "draft"), take("e01/s01/sh030/kf1", "approved")]) };
const ctx = { busy: { "e01/s01/sh040": "keyframe" }, notes: (id) => (id === "e01/s01/sh030" ? 1 : 0) };
eq(episodeSteps(show, show.episodes[0], ctx).map((s) => [s.tone, s.weight]), [["approved", 3], ["decide", 1], ["change", 1], ["work", 1]], "one step for each shot");
""")
