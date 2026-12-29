/**
 * The films of a show, each with its other formats and versions (`vinci_olf/films.py`, COREPRODUC-1060): tall for phones,
 * square for a feed, another end. Each one is an episode of its own; `of` names the first one of its film.
 */
import type { OlfEpisode, OlfShow } from "./shows";

type Its = Pick<OlfShow, "episodes" | "frame">;
type One = Pick<OlfEpisode, "id" | "of" | "frame">;

/** The formats, as a board has them from left to right. */
export const FORMATS: readonly [aspect: string, name: string][] = [["16:9", "Wide"], ["9:16", "Tall"], ["1:1", "Square"]];

/** The format of an episode: its own, else the one of the project. */
export const frameOf = (show: Pick<OlfShow, "frame">, episode: Pick<OlfEpisode, "frame"> | undefined): string => episode?.frame || show.frame || "16:9";

/** The films of these episodes, each with all its formats, as a board has them, and the versions of a format, as they were made. */
export function filmsOf(show: Its, episodes: readonly OlfEpisode[] = show.episodes): { first: OlfEpisode; all: OlfEpisode[] }[] {
  const column = (one: OlfEpisode) => FORMATS.findIndex(([aspect]) => aspect === frameOf(show, one));
  return episodes.filter((one) => !one.of).map((first) => ({ first, all: [first, ...show.episodes.filter((one) => one.of === first.id)].sort((a, b) => column(a) - column(b)) }));
}

/** An episode beside the others of its film: `Tall`, `Wide B`, `B`; "" for a film that has only one. */
export function formatOf(show: Its, episode: One): string {
  const first = episode.of || episode.id;
  const all = show.episodes.filter((one) => (one.of || one.id) === first);
  const frame = frameOf(show, episode);
  const alike = all.filter((one) => frameOf(show, one) === frame);
  const name = FORMATS.find(([aspect]) => aspect === frame)?.[1] || frame;
  const letter = alike.length > 1 ? String.fromCharCode(65 + alike.findIndex((one) => one.id === episode.id)) : "";
  return [alike.length < all.length ? name : "", letter].filter(Boolean).join(" ");
}

/** What the name of an episode says more than its title: its format and version, but nothing for the first one of its film. */
export const variantOf = (show: Its, episode: One | undefined): string => (episode?.of ? formatOf(show, episode) : "");
