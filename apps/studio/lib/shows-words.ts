/**
 * The words of a show (COREPRODUC-1013): what people call its seasons and its episodes, as its template says
 * (`vinci_olf/templates.py`; the engine checks each name). A show with no words of its own has the ones of always, and
 * only there an episode is known by its code (`E02`). IDs, addresses and the arguments of the engine never change.
 */
import type { OlfEpisode, OlfShow } from "./shows";
import { filmsOf, variantOf } from "./shows-films";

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

/** True for a movie: its scenes are its first page, and its one film has no name of its own. */
export const isMovie = (show: (Named & Pick<OlfShow, "episodes">) | null | undefined): boolean => show?.template === "movie" && filmsOf(show).length < 2;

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
type Its = Named & Pick<OlfShow, "title" | "episodes" | "frame">;
/** What they read of an episode. */
type Ep = Pick<OlfEpisode, "id" | "title" | "of" | "frame">;

/** The title of an episode, else `Episode`, `Film 2`. The one film of a movie has the name of the movie. */
export function episodeTitle(show: Its, episode: Pick<OlfEpisode, "id" | "title"> | undefined): string {
  if (isMovie(show)) return show.title;
  return episode?.title || (coded(show) || !episode?.id ? level(show, "episode").one : `${level(show, "episode").one} ${Number(episode.id.slice(1))}`);
}

/** The name of an episode: its title, and its format or version when it is not the first one of its film: `First rain · Tall`. */
export const episodeName = (show: Its, episode: Ep | undefined): string => placed(episodeTitle(show, episode), variantOf(show, episode));

/** The code of an episode, `E02`. Another format or version has the one of its film. */
export const codeOf = (episode: Pick<OlfEpisode, "id" | "of">): string => (episode.of || episode.id).toUpperCase();

/** How a sentence calls an episode: `E02`, `First rain`, `First rain · Tall`, or the name of the movie. */
export function episodeCall(show: Its, id: string): string {
  const episode: Ep = show.episodes.find((one) => one.id === id) || { id };
  return coded(show) ? placed(codeOf(episode), variantOf(show, episode)) : episodeName(show, episode);
}

/** The same after `to` or `for`, where the movie is `the movie`. */
export const inWords = (show: Its, id: string): string => (isMovie(show) ? placed("the movie", variantOf(show, show.episodes.find((one) => one.id === id))) : episodeCall(show, id));

/** An episode in a list: `E02 · Low Tide`, or its name alone. */
export const episodeLine = (show: Its, episode: Ep): string => placed(coded(show) ? codeOf(episode) : "", episodeName(show, episode));

/**
 * The scenes on the page of a movie, as cards. None for another show, and for a movie of one scene: it opens at its shots.
 *
 * Args:
 *   film: Another format or version of the movie; "": the first one, which has the first page.
 */
export function movieScenes(show: (Named & Pick<OlfShow, "episodes">) | null | undefined, film = ""): OlfEpisode["scenes"] {
  const own = isMovie(show) ? show?.episodes.find((one) => !film || one.id === film) : undefined;
  return own && own.scenes.length > 1 ? own.scenes : [];
}

/** The place of a scene in its episode, from 1; 0 for a scene that the show does not have. */
const sceneNumber = (show: Pick<OlfShow, "episodes">, scene: string): number => (show.episodes.find((one) => scene.startsWith(`${one.id}/`))?.scenes.findIndex((one) => one.id === scene) ?? -1) + 1;

/** `Scene 4`, as the director of a movie counts them. */
export const sceneCall = (show: Pick<OlfShow, "episodes">, scene: string): string => `Scene ${sceneNumber(show, scene) || "?"}`;

/**
 * Where something is in its show, before its own words: `E02`, `First rain`, in a movie `Scene 4` or `Tall · Scene 4`, and ""
 * for a place that needs none (the full cut of a movie, a movie of one scene).
 *
 * Args:
 *   shot: The shot that it is about, if it is about one.
 */
export function homeOf(show: Its, episode: string, shot = ""): string {
  if (!isMovie(show)) return episodeCall(show, episode);
  const scene = shot.slice(0, shot.lastIndexOf("/"));
  return placed(variantOf(show, show.episodes.find((one) => one.id === episode)), shot && movieScenes(show, episode).some((one) => one.id === scene) ? sceneCall(show, scene) : "");
}

/** `E02 · Shot 03`, `First rain · Full cut`, `Scene 4 · Shot 12`, `Full cut`. */
export const placed = (home: string, words: string): string => [home, words].filter(Boolean).join(" · ");
