import {
  type OlfCut,
  type OlfShow,
  type OlfTake,
  type OlfThread,
  REVIEW_LABELS,
  type ReviewState,
  type ThreadTree,
  cutTake,
  entryName,
  episodeOf,
  episodeShots,
  fileUrl,
  filmKeyframe,
  findEntry,
  mediaMissing,
  reviewState,
  reviewTakes,
  takeName,
} from "./shows";

/** What waits for the director: the decision of one shot, and the shots that a review thread touched (COREPRODUC-874). */

/** `Shot 03`: a shot's place in its episode, as the director counts them. */
export function shotNumber(ids: readonly string[], id: string): string {
  return `Shot ${String(ids.indexOf(id) + 1).padStart(2, "0")}`;
}

/** The URL of the still that stands for a shot, or for one take of it, or "" when it has none. */
export function stillOf(show: OlfShow, id: string | undefined, takeId?: string): string {
  const still = id ? filmKeyframe(show, id, takeId) : undefined;
  return still?.file && !mediaMissing(show, still) ? fileUrl(show.path, still.file) : "";
}

/** The place of a thread by the shots that it touched: `E01 · Shot 07`, `E01 · Shots 03, 07 and 12`, `4 shots in 2 episodes`, or "". */
export function threadPlace(show: OlfShow, tree: ThreadTree, thread: OlfThread): string {
  const touched = threadShots(tree, thread);
  const homes = show.episodes.flatMap((episode) => {
    const ids = episodeShots(episode).filter((id) => touched.has(id));
    return ids.length ? [{ episode, ids }] : [];
  });
  if (homes.length > 1) return `${homes.reduce((n, home) => n + home.ids.length, 0)} shots in ${homes.length} episodes`;
  if (!homes.length) return "";
  const names = homes[0].ids.map((id) => shotNumber(episodeShots(homes[0].episode), id).slice(5));
  const words = names.length === 1 ? `Shot ${names[0]}` : names.length > 4 ? `${names.length} shots` : `Shots ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${homes[0].episode.id.toUpperCase()} · ${words}`;
}

/** Where a shot is in the story: `First Light · Cliff path`, the episode and the location of its scene. */
export function shotSetting(show: OlfShow, id: string): string {
  const episode = episodeOf(show, id);
  const place = findEntry(show, episode?.scenes.find((scene) => scene.shots.includes(id))?.location);
  return [episode?.title || episode?.id.toUpperCase(), entryName(place)].filter(Boolean).join(" · ");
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
 * The shots that a thread touched: it, or a thread that its agents started, cites a take of the shot or
 * proposes a change of its clip or a look that it shows (a new take of a proposal is a take of the same shot). A message that
 * was corrected counts as its correction says. Activity counts the same (`shots` in vinci_olf/activity.py).
 */
export function threadShots(tree: ThreadTree, thread: OlfThread): Set<string> {
  const own = thread.messages
    .filter((row) => !row.replaced_by)
    .flatMap(({ cites, proposal }) => [...cites.map((cite) => cite.shot), ...(proposal?.kind === "entry" ? proposal.shots : proposal ? [proposal.clip.take.slice(0, proposal.clip.take.lastIndexOf("/"))] : [])]);
  return new Set([...own, ...(tree.kids.get(thread.id) || []).flatMap((kid) => [...threadShots(tree, kid)])]);
}

/** A take that waits for approval, of a shot that the thread touched. */
export type ThreadAsset = { shot: string; episode: string; /** `Shot 03`. */ name: string; take: OlfTake; state: ReviewState; words: string };

/**
 * The unapproved videos of a thread, for the panel of its page: one row for each shot that it touched
 * whose take waits for approval now, in the order of the story. An approved shot has no row, nor has one
 * whose take or file is gone. The state is the one of the shot's card (`shotDecision`).
 *
 * Args:
 *   busy: The renders that run now, by shot: the words then say so. A shot is not back before its new take is there.
 *
 * Returns:
 *   rows: The videos. why: with no row, the reason in one sentence.
 */
export function threadAssets(show: OlfShow, tree: ThreadTree, thread: OlfThread, busy: Record<string, string> = {}): { rows: ThreadAsset[]; why: string } {
  const touched = threadShots(tree, thread);
  const all = show.episodes.flatMap((episode) => {
    const ids = episodeShots(episode);
    return ids.filter((id) => touched.has(id)).map((id) => ({ shot: id, episode: episode.id, name: shotNumber(ids, id), now: shotDecision(show, id, null, false) }));
  });
  const rows = all.flatMap(({ now: { state, take, words }, ...row }) => (state === "unapproved" && take ? [{ ...row, take, state, words: busy[row.shot] ? shotDecision(show, row.shot, null, true).words : words }] : []));
  const approved = all.filter((row) => row.now.state === "approved").length;
  const why = rows.length ? "" : !all.length ? "This thread has not touched a shot yet." : approved < all.length ? "No shot that this thread touched has a take to approve." : approved === 1 ? "The shot that this thread touched is approved." : "Every shot that this thread touched is approved.";
  return { rows, why };
}
