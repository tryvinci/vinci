import { type OlfEpisode, type OlfSeason, type OlfShow, type OlfTake, type ReviewState, type ShowRoute, durationSeconds, episodeGroups, episodeShots, filmKeyframe, mediaMissing } from "./shows";
import { shotDecision } from "./shows-assets";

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

/** The steps of an episode: one for each shot, as long as the shot. */
export function episodeSteps(show: OlfShow, episode: OlfEpisode, ctx: GridContext): Step[] {
  return episodeShots(episode).map((id) => ({ id, tone: shotTone(show, id, ctx), weight: durationSeconds(show.shots[id]?.duration) || 1 }));
}

/** The still of an episode: the first approved keyframe a shot shows, in story order, else the first one with a file. */
export function episodeStill(show: OlfShow, episode: OlfEpisode | undefined): OlfTake | undefined {
  const shown = episodeShots(episode)
    .map((id) => filmKeyframe(show, id))
    .filter((take): take is OlfTake => Boolean(take?.file && !mediaMissing(show, take)));
  return shown.find((take) => take.status === "approved") || shown[0];
}

/** `season/01` -> 1; a season ID with no number keeps its text. */
function seasonNumber(id: string): string {
  return String(Number(id.slice(id.indexOf("/") + 1)) || id);
}

/** The short name of a season in the breadcrumb: `S1`; the episodes in no season: `Episodes`. */
export function seasonShort(season: OlfSeason | null): string {
  return season ? `S${seasonNumber(season.id)}` : "Episodes";
}

/** The title of a season card: its title, else `Season 1`; the episodes in no season: `Other episodes`. */
export function seasonTitle(season: OlfSeason | null): string {
  return season ? season.title || `Season ${seasonNumber(season.id)}` : "Other episodes";
}

/** The season group of an episode, or of a season ID ("" for the episodes in no season). */
export function groupOf(show: OlfShow, find: { episode?: string; season?: string }) {
  return episodeGroups(show).find(({ season, episodes }) => (find.episode ? episodes.some((ep) => ep.id === find.episode) : (season?.id || "") === find.season));
}

/**
 * The episodes that Find episode lists, by season: all of them for an empty search. A code names its
 * season and episode (`s7e4`, `S7 E04`, `season 7`, `e4`); other words are in the title of the episode
 * or of its season.
 */
export function findEpisodes(show: OlfShow, query: string) {
  const bare = (words: string) => words.toLowerCase().replace(/season|episode/g, (word) => word[0]).replace(/[\s·.]/g, "").replace(/([se])0+(?=\d)/g, "$1");
  const want = bare(query);
  const code = /^(?:s(\d+))?(?:e(\d+))?$/.exec(want);
  return episodeGroups(show)
    .map(({ season, episodes }) => ({
      season,
      episodes: episodes.filter((ep) => {
        if (!want) return true;
        if (code) return (!code[1] || bare(seasonShort(season)) === `s${code[1]}`) && (!code[2] || bare(ep.id) === `e${code[2]}`);
        return [ep.title || "Episode", season?.title || ""].some((words) => bare(words).includes(want));
      }),
    }))
    .filter((group) => group.episodes.length);
}

/**
 * Where `#shows/<slug>/direct` opens: the season grid for two or more seasons (episodes in no season
 * count as one more), else the episode grid when the one season has two or more episodes, else the
 * shot grid of the one episode. A show with no episodes opens on an empty episode grid, to add the first one.
 */
export function directTop(show: OlfShow): ShowRoute {
  const groups = episodeGroups(show);
  if (groups.length > 1) return { view: "seasons" };
  const [one] = groups;
  if (one?.episodes.length === 1) return { view: "direct", episode: one.episodes[0].id, at: "" };
  return { view: "season", season: one?.season?.id || "" };
}
