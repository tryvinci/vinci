"""The words of a show in the Studio (apps/studio/lib/shows-words.ts, COREPRODUC-1013): the names that its
template gives to a season and an episode, and a movie by its scenes."""

from __future__ import annotations

from ts_module import run_ts

LIB = "apps/studio/lib/shows-words.ts"
NAMES = (
    "coded counted episodeCall episodeLine episodeName homeOf inWords isMovie level movieScenes "
    "placed sceneCall small thing"
).split()
HELPERS = """
const { activityPlace, activityScopes } = await import("./apps/studio/lib/shows-activity.ts");
const { firstWords, findEpisodes, headingPlace, lengthText, sceneWords, seasonCode, seasonShort, seasonTitle } =
  await import("./apps/studio/lib/shows-grids.ts");
const { threadPlace } = await import("./apps/studio/lib/shows-assets.ts");
const { longPlace, shotsText } = await import("./apps/studio/lib/shows-recast.ts");
const { partRoute, routePart, seasonLabel, showFacts } = await import("./apps/studio/lib/shows.ts");
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
const scene = (id, shots, more = {}) => ({ id, shots: shots.map((n) => `${id}/sh0${n}0`), ...more });
const ep = (id, title, scenes = [scene(`${id}/s01`, [1, 2])]) => ({ id, title, scenes });
const show = (episodes, more = {}) => ({
  path: "/show", title: "Pellow", issues: [], takes: {}, bible: { character: [], location: [], prop: [], voice: [] },
  shots: Object.fromEntries(episodes.flatMap((one) => one.scenes.flatMap((row) => row.shots.map((id) => [id, { duration: "15s", description: `See ${id}` }])))),
  seasons: [{ id: "season/01", episodes: episodes.map((one) => one.id) }], episodes, ...more });
const named = (s, e) => ({ season: { one: s, many: `${s}s` }, episode: { one: e, many: `${e}s` } });
const series = show([ep("e01", "First Light"), ep("e02")]);
const ad = show([ep("e01", "First rain"), ep("e02")], { template: "ad", levels: named("Campaign", "Film") });
const odd = show([ep("e01", "First rain"), ep("e02")], { levels: named("Aaa", "Bbb") });
const movie = show([ep("e01", "Part 1", [scene("e01/s01", [1, 2], { heading: "EXT. MARKET STREET - NIGHT" }), scene("e01/s02", [1])])],
  { template: "movie", levels: named("Volume", "Part") });
const short = show([ep("e01", "Part 1")], { template: "movie", levels: named("Volume", "Part") });
"""


def _run(body: str) -> None:
    proc = run_ts(LIB, NAMES, HELPERS + body)
    assert proc.returncode == 0, proc.stderr or proc.stdout


def test_a_series_has_the_words_and_the_codes_of_always() -> None:
    _run("""
eq([coded(series), isMovie(series), thing(series, true), counted(series, "episode", 2)], [true, false, "an episode", "2 episodes"], "words");
eq(series.episodes.map((one) => episodeLine(series, one)), ["E01 \\u00b7 First Light", "E02 \\u00b7 Episode"], "lines");
eq([homeOf(series, "e02", "e02/s01/sh010"), inWords(series, "e02"), episodeName(series, series.episodes[1])], ["E02", "E02", "Episode"], "places");
eq([seasonShort(series.seasons[0]), seasonShort(null), seasonTitle(null), seasonLabel(series.seasons[0])], ["S1", "Episodes", "Other episodes", "Season 1"], "seasons");
eq(showFacts({ path: "", title: "", episodes: 2, shots: 4 }), "2 episodes", "card");
eq(findEpisodes(series, "e2").flatMap((one) => one.episodes.map((row) => row.id)), ["e02"], "found by its code");
""")


def test_an_ad_campaign_calls_its_films_by_name() -> None:
    _run("""
eq([coded(ad), thing(ad, true), counted(ad, "episode", 1), counted(ad, "season", 2)], [false, "a film", "1 film", "2 campaigns"], "words");
eq(ad.episodes.map((one) => episodeLine(ad, one)), ["First rain", "Film 2"], "lines");
eq([homeOf(ad, "e01", "e01/s01/sh020"), inWords(ad, "e02")], ["First rain", "Film 2"], "places");
eq([seasonShort(ad.seasons[0], ad), seasonCode({ id: "season/01", title: "Spring" }, ad), seasonLabel({ id: "season/02", title: "Spring" }, ad)], ["Campaign 1", "", "Campaign 2 \\u00b7 Spring"], "seasons");
eq(findEpisodes(ad, "e2").length, 0, "no codes to find");
eq(findEpisodes(ad, "film 2").flatMap((one) => one.episodes.map((row) => row.id)), ["e02"], "found by its name");
eq(showFacts({ path: "", title: "", episodes: 5, shots: 4, levels: ad.levels }), "5 films", "card");
eq([lengthText(["e01/s01/sh010", "e01/s01/sh020"], ad), firstWords(ad, ["e01/s01/sh020"])], ["30 s", "See e01/s01/sh020"], "the card of a film");
eq([longPlace(ad, "e01/s01/sh010", 2), shotsText([{ rows: [1] }, { rows: [1] }], ad)], ["First rain Shot 01", "2 shots in 2 films"], "a change of a look");
const row = { show: "/show", show_title: "Pellow", id: "th-1", episode: "e01", shot: "e01/s01/sh010", cut: false, number: 1 };
eq([activityPlace({ ...row, home: "First rain" }), activityPlace({ ...row, home: null }), activityPlace({ ...row, home: "", cut: true })], ["First rain \\u00b7 Shot 01", "E01 \\u00b7 Shot 01", "Full cut"], "Activity");
eq(activityScopes([row], ad, "").map((one) => one.name), ["All shows", "Pellow", "Campaign 1", "First rain", "Film 2"], "the scope menu");
eq(activityScopes([{ ...row, home: "First rain" }, { ...row, id: "th-2", episode: "e02", home: "Rooftops" }], null, "/show").map((one) => one.name), ["All shows", "Pellow", "First rain", "Rooftops"], "of another show");
""")


def test_names_that_nobody_expects_are_used_as_they_are() -> None:
    _run("""
eq([coded(odd), thing(odd, true), counted(odd, "season", 2), episodeName(odd, odd.episodes[1]), seasonTitle(null, odd)], [false, "a bbb", "2 aaas", "Bbb 2", "Other bbbs"], "words");
eq(["TV spot", "Ad", "Short-Form Film"].map(small), ["TV spot", "ad", "short-form film"], "inside a sentence");
""")


def test_a_movie_has_scenes_and_no_episode() -> None:
    _run("""
eq([isMovie(movie), thing(movie, true), inWords(movie, "e01"), episodeName(movie, movie.episodes[0])], [true, "a movie", "the movie", "Pellow"], "words");
eq([movieScenes(movie).length, movieScenes(short).length, movieScenes(ad).length], [2, 0, 0], "one scene opens at its shots");
eq([homeOf(movie, "e01", "e01/s02/sh010"), homeOf(movie, "e01"), homeOf(short, "e01", "e01/s01/sh010"), placed("", "Full cut")], ["Scene 2", "", "", "Full cut"], "places");
eq(sceneWords(movie, movie.episodes[0].scenes[0]), { name: "Market street", call: "Scene 1", facts: "Scene 1 \\u00b7 Night \\u00b7 2 shots" }, "a card");
eq(sceneWords(movie, movie.episodes[0].scenes[1]).name, "Scene 2", "no heading, no place");
eq(["INT./EXT. CAR - NIGHT", "Int. The old house \\u2014 day", "KITCHEN", "", "EXT. BAY - PIER - DAWN"].map(headingPlace),
   [{ place: "Car", time: "Night" }, { place: "The old house", time: "day" }, { place: "Kitchen", time: "" }, { place: "", time: "" }, { place: "Bay", time: "Dawn" }], "headings");
const [tree, by] = [{ kids: new Map() }, { role: "director", name: "" }];
const note = (...shots) => ({ id: "th-1", messages: [{ id: "m", by, text: "", cites: shots.map((shot) => ({ shot })) }] });
eq([threadPlace(movie, tree, note("e01/s02/sh010")), threadPlace(movie, tree, note("e01/s01/sh010", "e01/s02/sh010")), threadPlace(movie, tree, note("e01/s02/sh010"), true)],
   ["Scene 2 \\u00b7 Shot 03", "Shots 01 and 03", "Shot 03"], "a thread");
eq(showFacts({ path: "", title: "", episodes: 1, shots: 3, scenes: 2, template: "movie" }), "2 scenes", "the card of the show");
const place = { view: "direct", episode: "e01", at: "", scene: "e01/s02" };
eq([routePart(place), partRoute("direct/e01/s02")], ["direct/e01/s02", place], "its address");
eq(partRoute("direct/e01/s02/sh010").scene, undefined, "a shot keeps its address");
""")
