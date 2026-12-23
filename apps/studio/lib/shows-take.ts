import { type OlfCite, type OlfClip, type OlfCut, type OlfEntryProposal, type OlfShow, type OlfTake, type OlfTakeProposal, type OlfThread, type ThreadTree, andList, entryName, findEntry, mediaMissing, threadsAbove, words } from "./shows";

/** A new take that an agent proposes (COREPRODUC-911): its words, its clip, and the two takes in one place. */

/** The names of the directions, as the shot page has them (`vinci_olf.proposal.FIELDS`). */
const LABELS: Record<string, string> = { hold_start: "Hold at start", hold_end: "Hold at end" };

/** One direction that changes, in words. */
export type TakeChange = { field: string; label: string; before: string; after: string };

/** The part of a description that is new, with "…" for the sentences it shares with the old one; all of it when only words went away. */
export function newWords(before: string, after: string): string {
  const [old, now] = [before, after].map((text) => text.trim().split(/(?<=[.!?…])\s+/));
  const most = Math.min(old.length, now.length);
  let start = 0;
  while (start < most && old[start] === now[start]) start += 1;
  let end = 0;
  while (end < most - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end += 1;
  const fresh = now.slice(start, now.length - end).join(" ");
  return fresh ? `${start ? "… " : ""}${fresh}${end ? " …" : ""}` : after;
}

/** What a new take changes in its shot, in words: `Framing`, `Close up`, `Wide`. A field that the shot does not set is "Not set". */
export function takeChanges(show: OlfShow, { changes, before }: Pick<OlfTakeProposal, "changes" | "before">): TakeChange[] {
  const say = (field: string, value: OlfTakeProposal["changes"][string] | undefined): string => {
    if (value === null || value === undefined || value === "") return "Not set";
    if (field === "characters" || field === "props") return andList((value as string[]).map((id) => entryName(findEntry(show, id), id))) || "None";
    if (Array.isArray(value)) return value.join(", ");
    return typeof value === "string" && field !== "description" ? words(value) : String(value);
  };
  return Object.keys(changes).map((field) => ({ field, label: LABELS[field] || words(field), before: say(field, before[field]), after: say(field, changes[field]) }));
}

/** The clip of a proposed take in the cut on the page, or undefined while the page has another version of the cut. */
export function takeClip(cut: OlfCut | null | undefined, { episode, at }: OlfTakeProposal): OlfClip | undefined {
  return at && cut?.episode === episode && cut.revision === at.revision ? cut.clips.find((clip) => clip.index === at.clip) : undefined;
}

/** What a thread's proposed take or look waits for, in words for the thread's row; "" when nothing waits for the director. */
export function takeWaits(thread: OlfThread): string {
  const say = (kind: "take" | "entry", what: string) => {
    const row = thread.messages.map(({ proposal }) => proposal).findLast((one) => one?.kind === kind && one.current) as OlfTakeProposal | OlfEntryProposal | undefined;
    const now = row?.state === "rendering" ? (row.run ? "waits for approval" : "") : { open: "proposed", ready: "ready", failed: "failed", in_film: "", stale: "" }[row?.state || "stale"];
    return now && `${what} ${now}`;
  };
  return [say("take", "New take"), say("entry", "New look")].filter(Boolean).join(" · ");
}

/** Two takes of one clip to look at in turn: the one from before the proposal and the new one. `shown` goes on screen now. */
export type TakePair = { shot: string; index: number; old: string; made: string; shown: string };

/**
 * A take in the place of a pair's clip: with the clip's trim, sound and color, so both takes play the same
 * seconds and look as they do in the film. The cut has this clip only (`takeCut` finds it there).
 *
 * Returns:
 *   The cut to give to `takeCut`: as it is for a take that is not in the pair, or when the clip left the cut.
 */
export function inPlace(show: OlfShow, cut: OlfCut | null, pair: TakePair | null, take: OlfTake): OlfCut | null {
  if (!pair || !cut || (take.id !== pair.old && take.id !== pair.made)) return cut;
  const clip = cut.clips.find((row) => row.index === pair.index && (row.take === pair.old || row.take === pair.made));
  if (!clip) return cut;
  const kind = take.kind === "video" ? "video" : "keyframe";
  return { ...cut, clips: [{ ...clip, take: take.id, kind, file: take.file, stale: take.stale, missing: mediaMissing(show, take) }] };
}

/**
 * The threads of a page: the ones that cite what it shows, and the ones with a new take or a new look for it.
 * The clip plays that take after **Use in film**, so a thread that cites only the old one must not leave the page.
 */
export function pageThreads(threads: readonly OlfThread[], tree: ThreadTree, cites: (cite: OlfCite) => boolean, takes: (proposal: OlfTakeProposal | OlfEntryProposal) => boolean): OlfThread[] {
  const about = threads.filter((thread) => thread.messages.some(({ proposal }) => proposal?.kind && takes(proposal)));
  const ids = new Set(about.flatMap((thread) => [thread.id, ...threadsAbove(tree, thread.id).map((up) => up.id)]));
  return threads.filter((thread) => ids.has(thread.id) || thread.messages.some((row) => row.cites.some(cites)));
}
