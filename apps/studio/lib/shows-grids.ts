import { type OlfEpisode, type OlfScene, type OlfSeason, type OlfShow, type OlfTake, type ReviewState, type ShowRoute, durationSeconds, entryName, episodeGroups, episodeShots, filmKeyframe, findEntry, mediaMissing, runtimeText } from "./shows";
import { shotDecision } from "./shows-assets";
import { filmsOf } from "./shows-films";
import { type Named, codeOf, coded, episodeName, level, numbered, sceneCall, small } from "./shows-words";

/**
 * One grid at every level (docs/VINCI_SHOWS_DIRECTOR_PLAN.md, "One grid at every level"): a show, a
 * season, an episode and a shot use one card, with a still, a name, one line of facts, and a thin line
 * with one step for each item below it.
 */

/**
 * The tone of one step, in the status colours of the prototype's season card. Each comes from a state
 * the Studio has (no new review state): a take waits for a decision (`shotDecision` is open), a render
 * runs, an open note asks a change, the take is approved, or the shot has nothing yet.
 */
export type Tone = "decide" | "work" | "change" | "approved" | "quiet";
/** One step of a card's line. `weight`: its share of the line (a shot's length, else 1). */
export type Step = { id: string; tone: Tone; weight: number };
/** What a grid knows besides the show: the renders that run (by shot) and the open notes of a shot. */
export type GridContext = { busy: Record<string, string>; notes: (shot: string) => number };

/** The tone of one shot: a render that runs first, then a take that waits, then a note that asks a change. */
export function shotTone(show: OlfShow, id: string, ctx: GridContext): Tone {
  if (ctx.busy[id]) return "work";
  const { state, open } = shotDecision(show, id, null, false);
  if (open && state !== "empty") return "decide"; // unapproved, missing media or an error
  if (ctx.notes(id)) return "change";
  return state === "approved" ? "approved" : "quiet";
}

/** The tone of a group (an episode, a season): the first that any item has; approved only when all are. */
export function groupTone(tones: readonly Tone[]): Tone {
  const first = (["decide", "work", "change"] as const).find((tone) => tones.includes(tone));
  return first || (tones.length && tones.every((tone) => tone === "approved") ? "approved" : "quiet");
}

/** The mark on a picture: something waits, renders or has an open note. */
export const dotOf = (tone: Tone): Tone | "" => (tone === "approved" || tone === "quiet" ? "" : tone);

/** A home card's step from the daemon's episode state (`vinci_olf.api.show_card`). */
export function reviewTone(state: ReviewState): Tone {
  return state === "approved" ? "approved" : state === "empty" ? "quiet" : "decide";
}

/** The facts of a group in words: `2 to decide · 1 in work · 1 change`, `All approved`, `Nothing to decide`. A change is a note that is open. */
export function tally(tones: readonly Tone[]): string {
  const n = (tone: Tone) => tones.filter((one) => one === tone).length;
  const change = n("change");
  const parts = [n("decide") ? `${n("decide")} to decide` : "", n("work") ? `${n("work")} in work` : "", change ? `${change} ${change === 1 ? "change" : "changes"}` : ""].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return !tones.length ? "No shots yet" : tones.every((tone) => tone === "approved") ? "All approved" : "Nothing to decide";
}

/** The state of a film or a scene on its card: `tally`, and `Not started` while no shot has a take. */
export const stateOf = (tones: readonly Tone[]): string => (tones.length && tones.every((tone) => tone === "quiet") ? "Not started" : tally(tones));

/** The state of a film on the board of a campaign: `3 to decide`, `Approved`, and how far it is while nothing waits: `2 of 5 approved`. */
export function boardState(tones: readonly Tone[]): string {
  const done = tones.filter((tone) => tone === "approved").length;
  if (done && done === tones.length) return "Approved";
  return done && tones.every((tone) => tone === "approved" || tone === "quiet") ? `${done} of ${tones.length} approved` : stateOf(tones);
}

/** `1 stale`: the approved shots whose plan changed after the take, as their cards say; "" for none. */
export function staleText(show: OlfShow, ids: readonly string[], ctx: GridContext): string {
  const stale = ids.filter((id) => shotTone(show, id, ctx) === "approved" && shotDecision(show, id, null, false).take?.stale);
  return stale.length ? `${stale.length} stale` : "";
}

/** The steps of an episode: one for each shot, as long as the shot. */
export function episodeSteps(show: OlfShow, episode: OlfEpisode, ctx: GridContext): Step[] {
  return shotSteps(show, episodeShots(episode), ctx);
}

/** The steps of these shots, for a scene or an episode. */
export function shotSteps(show: OlfShow, ids: readonly string[], ctx: GridContext): Step[] {
  return ids.map((id) => ({ id, tone: shotTone(show, id, ctx), weight: durationSeconds(show.shots[id]?.duration) || 1 }));
}

/** The still of an episode: the first approved keyframe a shot shows, in story order, else the first one with a file. */
export function episodeStill(show: OlfShow, episode: OlfEpisode | undefined): OlfTake | undefined {
  return shotStill(show, episodeShots(episode));
}

/** The same for these shots. */
export function shotStill(show: OlfShow, ids: readonly string[]): OlfTake | undefined {
  const shown = ids
    .map((id) => filmKeyframe(show, id))
    .filter((take): take is OlfTake => Boolean(take?.file && !mediaMissing(show, take)));
  return shown.find((take) => take.status === "approved") || shown[0];
}

/** `season/01` -> 1; a season ID with no number keeps its text. */
function seasonNumber(id: string): string {
  return String(Number(id.slice(id.indexOf("/") + 1)) || id);
}

/** The short name of a season in the breadcrumb: `S1`, or its title where a season has no code (`Spring`); the episodes in no season: `Episodes`, `Films`. */
export function seasonShort(season: OlfSeason | null, show?: Named): string {
  if (!season) return level(show, "episode").many;
  return numbered(show) ? `S${seasonNumber(season.id)}` : seasonTitle(season, show);
}

/** The title of a season card: its title, else `Season 1`, `Campaign 1`; the episodes in no season: `Other episodes`. */
export function seasonTitle(season: OlfSeason | null, show?: Named): string {
  return season ? season.title || `${level(show, "season").one} ${seasonNumber(season.id)}` : `Other ${small(level(show, "episode").many)}`;
}

/** What a card says of its place, before the state: `S1` for a season with a title and a code, else "". */
export const seasonCode = (season: OlfSeason | null, show?: Named): string => (season?.title && numbered(show) ? seasonShort(season) : "");

/** The season group of an episode, or of a season ID ("" for the episodes in no season). */
export function groupOf(show: OlfShow, find: { episode?: string; season?: string }) {
  return episodeGroups(show).find(({ season, episodes }) => (find.episode ? episodes.some((ep) => ep.id === find.episode) : (season?.id || "") === find.season));
}

/**
 * The episodes that Find episode lists, by season: all of them for an empty search. A code names its
 * season and episode (`s7e4`, `S7 E04`, `season 7`, `e4`) in a show that has codes on the screen; other words
 * are in the title of the episode or of its season.
 */
export function findEpisodes(show: OlfShow, query: string) {
  const bare = (words: string) => words.toLowerCase().replace(/season|episode/g, (word) => word[0]).replace(/[\s·.]/g, "").replace(/([se])0+(?=\d)/g, "$1");
  const want = bare(query);
  const code = coded(show) ? /^(?:s(\d+))?(?:e(\d+))?$/.exec(want) : null;
  return episodeGroups(show)
    .map(({ season, episodes }) => ({
      season,
      episodes: episodes.filter((ep) => {
        if (!want) return true;
        if (code) return (!code[1] || bare(seasonShort(season)) === `s${code[1]}`) && (!code[2] || bare(codeOf(ep)) === `e${code[2]}`);
        return [episodeName(show, ep), season?.title || ""].some((words) => bare(words).includes(want));
      }),
    }))
    .filter((group) => group.episodes.length);
}

/** `2 of 5 films approved`, for the line below the title. */
export const approvedOf = (tones: readonly Tone[], what: string): string => `${tones.filter((tone) => tone === "approved").length} of ${tones.length} ${what} approved`;

/** The length of a film on its card: `30 s`, `1:52` from 100 seconds; "" for none. */
export function lengthText(ids: readonly string[], show: OlfShow): string {
  const total = ids.reduce((sum, id) => sum + (durationSeconds(show.shots[id]?.duration) || 0), 0);
  return total >= 99.5 ? runtimeText(total) : total ? `${Math.max(1, Math.round(total))} s` : "";
}

/** What the first shot shows: the words of a card with no picture. */
export const firstWords = (show: OlfShow, ids: readonly string[]): string => ids.map((id) => show.shots[id]?.description || "").find(Boolean) || "";

/** The place and the time of a scene from its heading: `EXT. CLIFF PATH - DAWN` is `Cliff path`, `Dawn`. */
export function headingPlace(heading = ""): { place: string; time: string } {
  const said = (text = "") => {
    const line = text.trim();
    return line === line.toUpperCase() ? line.charAt(0) + line.slice(1).toLowerCase() : line; // capitals are the habit of a script
  };
  const [place, ...time] = heading.replace(/^\s*(?:(?:INT|EXT|EST|I|E)[./ ]+)+/i, "").split(/\s+[-–—]\s+/);
  return { place: said(place), time: said(time.pop()) };
}

/** The card of a scene in words: its place (the entry of its location, else its heading, else `Scene 4`), and `Scene 4 · Night · 5 shots`. */
export function sceneWords(show: OlfShow, scene: OlfScene): { name: string; facts: string; call: string } {
  const [call, { place, time }] = [sceneCall(show, scene.id), headingPlace(scene.heading)];
  const n = scene.shots.length;
  return { name: entryName(findEntry(show, scene.location)) || place || call, call, facts: [call, time, n ? `${n} ${n === 1 ? "shot" : "shots"}` : ""].filter(Boolean).join(" · ") };
}

/**
 * Where `#shows/<slug>/direct` opens: the season grid for two or more seasons (episodes in no season
 * count as one more), else the episode grid when the one season has two or more episodes, else the
 * shot grid of the one episode (a movie: its grid of scenes, at the same address). A campaign opens on its board, also with one
 * film. A show with no episodes opens on an empty episode grid, to add the first one.
 */
export function directTop(show: OlfShow): ShowRoute {
  const groups = episodeGroups(show);
  if (groups.length > 1) return { view: "seasons" };
  const [one] = groups;
  if (show.template !== "ad" && one && filmsOf(show, one.episodes).length === 1) return { view: "direct", episode: one.episodes[0].id, at: "" };
  return { view: "season", season: one?.season?.id || "" };
}
