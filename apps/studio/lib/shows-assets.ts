import {
  type OlfCut,
  type OlfShow,
  type OlfTake,
  type OlfThread,
  REVIEW_LABELS,
  type ReviewState,
  type ThreadTree,
  andList,
  cutTake,
  entryName,
  episodeOf,
  episodeShots,
  isWorldProposal,
  fileUrl,
  filmKeyframe,
  findEntry,
  mediaMissing,
  reviewState,
  reviewTakes,
  takeName,
} from "./shows";
import { madeShots, proposalShots } from "./shows-take";
import { coded, counted, episodeCall, homeOf, isMovie, placed, sceneCall } from "./shows-words";
import { pointWords } from "./shows-world";

/** What waits for the director: the decision of one shot, and the shots that a review thread touched (COREPRODUC-874). */

/** `Shot 03`: a shot's place in its episode, as the director counts them. */
export function shotNumber(ids: readonly string[], id: string): string {
  return `Shot ${String(ids.indexOf(id) + 1).padStart(2, "0")}`;
}

/** The engine's words with the shots of an episode as a director knows them: `e01/s01/sh030/v2` and `takes/e01/s01/sh030/v2.mp4` are `Shot 03 · v2`. */
export function plainShots(ids: readonly string[], text: string): string {
  return text.replace(/(?:\btakes\/)?([\w-]+\/[\w-]+\/[\w-]+)(?:\/(\w+)(?:\.\w+)?)?/g, (all: string, id: string, take?: string) =>
    ids.includes(id) ? `${shotNumber(ids, id)}${take ? ` · ${take}` : ""}` : all,
  );
}

/** The engine's words with the names of the world: `char/mira (description) changed` is `Mira (description) changed`. */
export function plainNames(show: OlfShow, text: string): string {
  return text.replace(/\b(?:char|loc|prop|cam)\/[\w-]+/g, (id) => entryName(findEntry(show, id), id));
}

/** The URL of the still that stands for a shot, or for one take of it, or "" when it has none. */
export function stillOf(show: OlfShow, id: string | undefined, takeId?: string): string {
  const still = id ? filmKeyframe(show, id, takeId) : undefined;
  return still?.file && !mediaMissing(show, still) ? fileUrl(show.path, still.file) : "";
}

/** What the director calls a part of the show that a thread brings to its end: `Scene 2`, `First rain`, `E02 · Shot 03`, `Mira`. */
export function partName(show: OlfShow, id: string): string {
  const own = show.episodes.find((one) => id === one.id || id.startsWith(`${one.id}/`));
  if (!own) return entryName(findEntry(show, id), id);
  if (id === own.id) return episodeCall(show, id);
  if (id.split("/").length === 2) return placed(homeOf(show, own.id), sceneCall(show, id));
  return placed(homeOf(show, own.id, id), shotNumber(episodeShots(own), id));
}

/** The place of a thread by the shots that it touched: `E01 · Shot 07`, `E01 · Shots 03, 07 and 12`, `4 shots in 2 episodes`, `First rain · 10 shots` (in two formats), or "". `bare`: only the shots, where the page names their episode. */
export function threadPlace(show: OlfShow, tree: ThreadTree, thread: OlfThread, bare = false): string {
  if (thread.entry) return thread.entry === "world" ? "World" : pointWords(show, { entry: thread.entry, part: "" }); // where the director wrote it
  if (thread.of?.length) return andList(thread.of.map((id) => partName(show, id)));
  const touched = threadShots(tree, thread);
  const homes = show.episodes.flatMap((episode) => {
    const ids = episodeShots(episode).filter((id) => touched.has(id));
    return ids.length ? [{ episode, ids }] : [];
  });
  if (homes.length > 1) {
    const [all, films] = [`${homes.reduce((n, home) => n + home.ids.length, 0)} shots`, [...new Set(homes.map(({ episode }) => episode.of || episode.id))]];
    return films.length > 1 ? `${all} in ${counted(show, "episode", films.length)}` : placed(isMovie(show) ? "" : episodeCall(show, films[0]), all);
  }
  if (!homes.length) return "";
  const names = homes[0].ids.map((id) => shotNumber(episodeShots(homes[0].episode), id).slice(5));
  const words = names.length === 1 ? `Shot ${names[0]}` : names.length > 4 ? `${names.length} shots` : `Shots ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const scenes = new Set(homes[0].ids.map((id) => homeOf(show, homes[0].episode.id, id)));
  return bare ? words : placed(scenes.size === 1 ? [...scenes][0] : "", words); // a movie: the shots of more scenes have no one place
}

/**
 * The words of a shot's state, the same on its card and on its page (review round 2 of #894: after a
 * half write the two disagreed).
 *
 * Returns:
 *   state: The colour; words: what the person reads; open: the shot waits for a decision.
 */
export function shotDecision(show: OlfShow, id: string, cut: OlfCut | null, working: boolean): { state: ReviewState; words: string; take?: OlfTake; open: boolean } {
  const { state, take } = reviewState(show, id);
  if (working) return { state: "unapproved", words: "Take in work", take, open: true };
  const chosen = take ? show.shots[id]?.select?.[take.kind] : undefined;
  const inCut = cutTake(cut, id);
  // "Cut unchanged": the take the shot uses is not the one the saved cut plays.
  const unchanged = Boolean(inCut && chosen && takeName(inCut) !== chosen);
  // The time rule (plan: "reopen a decision when the underlying take changes"): the newest draft reopens the
  // shot when it was rendered after the chosen take's approval, or when either time is unknown. A draft the
  // director passed over (it was there at the approval) is only a note on the approved take.
  const kept = state === "unapproved" && take ? reviewTakes(show, id).find((other) => other.status === "approved" && takeName(other.id) === chosen && !mediaMissing(show, other)) : undefined;
  const at = Date.parse(kept?.approved_at || ""); // set_take writes it (COREPRODUC-884); none: the draft reopens
  const made = Date.parse(take?.provenance?.created || "");
  // `created` counts whole seconds: a draft from the approval's own second counts as newer (the safe side).
  if (kept && take && made < Math.floor(at / 1000) * 1000) {
    return { state: "approved", words: `Approved ${takeName(kept.id)} · ${takeName(take.id)} newer${unchanged ? " · cut unchanged" : ""}`, take: kept, open: false };
  }
  if (state === "approved" && unchanged) return { state, words: "Approved · cut unchanged", take, open: false };
  return { state, words: REVIEW_LABELS[state], take, open: state !== "approved" };
}

/**
 * The shots that a thread touched: it, or a thread that its agents started, is about the shot, cites a take of it or
 * proposes a change of its clip or a look that it shows (a new take of a proposal is a take of the same shot). A message that
 * was corrected counts as its correction says. Activity counts the same (`shots` in vinci_olf/activity.py).
 */
export function threadShots(tree: ThreadTree, thread: OlfThread): Set<string> {
  const own = thread.messages
    .filter((row) => !row.replaced_by)
    .flatMap(({ cites, proposal }) => [...cites.map((cite) => cite.shot), ...proposalShots(proposal)]);
  return new Set([...(thread.shot ? [thread.shot] : []), ...own, ...(tree.kids.get(thread.id) || []).flatMap((kid) => [...threadShots(tree, kid)])]);
}

/** A take that waits for approval, of a shot that the thread touched. */
export type ThreadAsset = { shot: string; episode: string; /** `Shot 03`. */ name: string; take: OlfTake; state: ReviewState; words: string };

/**
 * The unapproved videos of a thread, for the panel of its page: one row for each shot that it touched, or that its steps
 * made, whose take waits for approval now, in the order of the story. An approved shot has no row, nor has one
 * whose take or file is gone. The state is the one of the shot's card (`shotDecision`).
 *
 * Args:
 *   busy: The renders that run now, by shot: the words then say so. A shot is not back before its new take is there.
 *
 * Returns:
 *   rows: The videos. why: with no row, the reason in one sentence.
 */
export function threadAssets(show: OlfShow, tree: ThreadTree, thread: OlfThread, busy: Record<string, string> = {}): { rows: ThreadAsset[]; why: string } {
  const touched = new Set([...threadShots(tree, thread), ...madeShots(tree, thread)]);
  const all = show.episodes.flatMap((episode) => {
    const ids = episodeShots(episode);
    return ids.filter((id) => touched.has(id)).map((id) => ({ shot: id, episode: episode.id, name: shotNumber(ids, id), now: shotDecision(show, id, null, false) }));
  });
  const rows = all.flatMap(({ now: { state, take, words }, ...row }) => (state === "unapproved" && take ? [{ ...row, take, state, words: busy[row.shot] ? shotDecision(show, row.shot, null, true).words : words }] : []));
  const approved = all.filter((row) => row.now.state === "approved").length;
  const why = rows.length ? "" : !all.length ? "This thread has not touched a shot yet." : approved < all.length ? "No shot that this thread touched has a take to approve." : approved === 1 ? "The shot that this thread touched is approved." : "Every shot that this thread touched is approved.";
  return { rows, why };
}
