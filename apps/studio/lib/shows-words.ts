/**
 * The words of a show (COREPRODUC-1013): what people call its seasons and its episodes, as its template says
 * (`vinci_olf/templates.py`; the engine checks each name). A show with no words of its own has the ones of always, and
 * only there an episode is known by its code (`E02`). IDs, addresses and the arguments of the engine never change.
 */
import type { OlfEpisode, OlfShow } from "./shows";

export type Level = { one: string; many: string };
export type Levels = { season: Level; episode: Level };
/** What a show, or its row in a list, says about its words. */
export type Named = { template?: string; levels?: Levels };

const USUAL: Levels = { season: { one: "Season", many: "Seasons" }, episode: { one: "Episode", many: "Episodes" } };

/** The names of a level: `Film`, `Films`. */
export const level = (show: Named | null | undefined, name: keyof Levels): Level => show?.levels?.[name] || USUAL[name];

/** True when an episode has a code on the screen (`E02`), as in a series; else it has its name. */
export const coded = (show: Named | null | undefined): boolean => level(show, "episode").one === USUAL.episode.one;

/** True when a season has a number on the screen (`S1`). */
export const numbered = (show: Named | null | undefined): boolean => level(show, "season").one === USUAL.season.one;

/** True for a movie: its scenes are its first page, and its one episode has no name of its own. */
export const isMovie = (show: (Named & Pick<OlfShow, "episodes">) | null | undefined): boolean => show?.template === "movie" && show.episodes.length < 2;

/** A name inside a sentence: `film`, `TV spot`. */
export const small = (name: string): string => name.replace(/(^|[ -])(\p{Lu})(?=\p{Ll})/gu, (all) => all.toLowerCase());

/** `1 film`, `5 films`. */
export const counted = (show: Named | null | undefined, name: keyof Levels, n: number): string => `${n} ${small(level(show, name)[n === 1 ? "one" : "many"])}`;

/** What one episode is, inside a sentence: `episode`, `film`, `movie`. `a`: with its article, `an episode`. */
export function thing(show: (Named & Pick<OlfShow, "episodes">) | null | undefined, a = false): string {
  const word = isMovie(show) ? "movie" : small(level(show, "episode").one);
  return a ? `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}` : word;
}

/** What the episode functions read of a show. */
type Its = Named & Pick<OlfShow, "title" | "episodes">;

/** The name of an episode: its title, else `Episode`, `Film 2`. The one episode of a movie has the name of the movie. */
export function episodeName(show: Its, episode: Pick<OlfEpisode, "id" | "title"> | undefined): string {
  if (isMovie(show)) return show.title;
  return episode?.title || (coded(show) || !episode?.id ? level(show, "episode").one : `${level(show, "episode").one} ${Number(episode.id.slice(1))}`);
}

/** How a sentence calls an episode: `E02`, `First rain`, or the name of the movie. */
export const episodeCall = (show: Its, id: string): string => (coded(show) ? id.toUpperCase() : episodeName(show, show.episodes.find((one) => one.id === id) || { id }));

/** The same after `to` or `for`, where the movie is `the movie`. */
export const inWords = (show: Its, id: string): string => (isMovie(show) ? "the movie" : episodeCall(show, id));

/** An episode in a list: `E02 · Low Tide`, or its name alone. */
export const episodeLine = (show: Its, episode: Pick<OlfEpisode, "id" | "title">): string => (coded(show) ? `${episode.id.toUpperCase()} · ${episodeName(show, episode)}` : episodeName(show, episode));

/** The scenes on the first page of a movie, as cards. None for another show, and for a movie of one scene: it opens at its shots. */
export const movieScenes = (show: (Named & Pick<OlfShow, "episodes">) | null | undefined): OlfEpisode["scenes"] => (isMovie(show) && (show?.episodes[0]?.scenes.length || 0) > 1 ? show?.episodes[0].scenes || [] : []);

/** The place of a scene in its episode, from 1; 0 for a scene that the show does not have. */
const sceneNumber = (show: Pick<OlfShow, "episodes">, scene: string): number => (show.episodes.find((one) => scene.startsWith(`${one.id}/`))?.scenes.findIndex((one) => one.id === scene) ?? -1) + 1;

/** `Scene 4`, as the director of a movie counts them. */
export const sceneCall = (show: Pick<OlfShow, "episodes">, scene: string): string => `Scene ${sceneNumber(show, scene) || "?"}`;

/**
 * Where something is in its show, before its own words: `E02`, `First rain`, in a movie `Scene 4`, and "" for a place
 * that needs none (the full cut of a movie, a movie of one scene).
 *
 * Args:
 *   shot: The shot that it is about, if it is about one.
 */
export function homeOf(show: Its, episode: string, shot = ""): string {
  if (!isMovie(show)) return episodeCall(show, episode);
  const scene = shot.slice(0, shot.lastIndexOf("/"));
  return shot && movieScenes(show).some((one) => one.id === scene) ? sceneCall(show, scene) : "";
}

/** `E02 · Shot 03`, `First rain · Full cut`, `Scene 4 · Shot 12`, `Full cut`. */
export const placed = (home: string, words: string): string => [home, words].filter(Boolean).join(" · ");
