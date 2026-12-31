import { isStep, isWorldProposal, type OlfCite, type OlfClip, type OlfCut, type OlfEntryProposal, type OlfFilmProposal, type OlfProposal, type OlfShow, type OlfTake, type OlfTakeProposal, type OlfThread, type ThreadTree, type OlfGradeProposal, andList, durationSeconds, entryName, findEntry, isSettled, mediaMissing, shownIn, spokenLines, threadsAbove, words } from "./shows";

/** A new take that an agent proposes (COREPRODUC-911): its words, its clip, and the two takes in one place. */

/** The names of the directions, as the shot page has them (`vinci_olf.proposal.FIELDS`). */
const LABELS: Record<string, string> = { hold_start: "Hold at start", hold_end: "Hold at end", duration: "Length", render: "Made by" };
/** What makes the video of a shot (`camera.render`). A shot that says nothing has what its camera template says, else a video model. */
const MAKER: Record<string, string> = { engine: "A camera move over the picture", reference: "A video model that follows a recorded move" };

/** The shot that a proposal is about: the one of its clip, or the one that it names. */
export function proposalShot({ clip, shot }: Pick<OlfTakeProposal, "clip" | "shot">): string {
  return clip ? clip.take.slice(0, clip.take.lastIndexOf("/")) : shot || "";
}

/** The shots that a proposal is about: none for a film, for the next step of the show, or for an entry of the world that makes no take. */
export const proposalShots = (one: OlfProposal | undefined): readonly string[] => (!one || one.kind === "film" || isStep(one) || isWorldProposal(one) ? [] : one.kind === "entry" ? one.shots : [proposalShot(one)]);

/** The shots that got a take in a step of the show, or whose take it asks to approve. */
const stepShots = (one: OlfProposal | undefined): readonly string[] => (!isStep(one) || (one.kind !== "make" && one.kind !== "approve") ? [] : one.kind === "approve" ? one.takes.map((take) => take.slice(0, take.lastIndexOf("/"))) : one.makes === "picture" ? [] : Object.keys(one.made));

/** The shots whose takes the steps of a thread, and of the threads below it, made. Its place does not name them: a thread that draws a whole film is about the film. */
export const madeShots = (tree: ThreadTree, thread: OlfThread): string[] => [...thread.messages.flatMap(({ proposal }) => stepShots(proposal)), ...(tree.kids.get(thread.id) || []).flatMap((kid) => madeShots(tree, kid))];

/** The new take of a shot that an agent offers in a message, while it waits for the director or renders. */
function offered({ hidden, proposal: one }: OlfThread["messages"][number], shot: string): OlfTakeProposal | undefined {
  return !hidden && one?.kind === "take" && one.current && proposalShot(one) === shot && ["open", "rendering", "failed"].includes(one.state) ? one : undefined;
}

/** True while a step that gives a shot other directions waits for the director, or is at work on it. */
const changing = ({ hidden, proposal: one }: OlfThread["messages"][number], shot: string): boolean => Boolean(!hidden && one?.kind === "make" && one.current && ["open", "rendering"].includes(one.state) && one.changes?.[shot] && one.left.includes(shot));

/**
 * The open thread that wants something else than `take`, the one of its shot that waits for a decision: somebody wrote
 * about the shot after the take was made, or an agent offers another take there. The popup that asks to approve the take
 * with others says so. Words from before the take do not count: the take is the answer to them.
 *
 * Bug fixed before release (found in a review, 0 reports, COREPRODUC-1044): each open note held its shot until a person
 * settled it, also after the agent made the change, and for the video of the shot. And after the director settled a talk,
 * the notes of the threads that its agent had started still held the shots (`isSettled`).
 */
export function heldBy(threads: readonly OlfThread[], tree: ThreadTree, take: OlfTake): OlfThread | undefined {
  const shot = take.id.slice(0, take.id.lastIndexOf("/"));
  const made = take.provenance?.created || ""; // both are UTC in whole seconds; with no time each note counts
  return threads.find((thread) => {
    if (isSettled(tree, thread)) return false;
    const rows = thread.messages.filter((row) => !row.hidden && !row.replaced_by);
    const shots = new Set(rows.flatMap((row) => row.cites.map((cite) => cite.shot)));
    // A thread about this shot only: also its words with no citation are about it ("Still too dark"). Not in the talk that
    // made the show: "Now make the videos" is no note on the one shot that it cited before.
    const own = shots.size ? shots.size === 1 && shots.has(shot) && !thread.start : thread.shot === shot;
    return rows.some((row) => (row.created >= made && (row.cites.some((cite) => cite.shot === shot) || (own && row.by.role === "director"))) || offered(row, shot) || changing(row, shot));
  });
}

/**
 * The thread where an agent's new take of a shot waits for the director, or renders. Its card has the price, so the page
 * of the shot has no price of its own for the same kind, only the way to that card (COREPRODUC-1012). A settled thread
 * offers nothing, and neither does one that an agent started below it: the list folds both.
 *
 * Returns:
 *   The thread, the message with its card, and if its take renders now; undefined when no agent offers one.
 */
export function takeOffer(show: OlfShow, threads: readonly OlfThread[], tree: ThreadTree, shot: string, kind: string): { thread: string; message: string; rendering: boolean } | undefined {
  const makes = (row?: OlfTakeProposal) => row && (row.makes || show.takes[row.clip?.take || ""]?.kind || "video");
  for (const thread of threads) {
    const row = thread.messages.find((one) => makes(offered(one, shot)) === kind);
    if (row && !isSettled(tree, thread)) return { thread: thread.id, message: row.id, rendering: offered(row, shot)?.state === "rendering" };
  }
  return undefined;
}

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

/**
 * What a new take changes in its shot, in words: `Framing`, `Close up`, `Wide`. A field that the shot does not set is "Not set".
 * A line says if its speaker is outside the picture, before and after the change.
 */
export function takeChanges(show: OlfShow, proposal: Pick<OlfTakeProposal, "clip" | "shot" | "changes" | "before">): TakeChange[] {
  const { changes, before } = proposal;
  const shot = proposalShot(proposal);
  const ofScene = () => show.episodes.flatMap((episode) => episode.scenes).find((scene) => scene.shots.includes(shot))?.characters;
  const cast = ({ characters }: OlfTakeProposal["changes"]) => (characters === undefined ? shownIn(show, shot) : ((characters as string[] | null) ?? ofScene() ?? [])); // null: the shot has the ones of its scene
  const say = (field: string, value: OlfTakeProposal["changes"][string] | undefined, fields: OlfTakeProposal["changes"]): string => {
    if (field === "render") return MAKER[String(value ?? findEntry(show, show.shots[shot]?.camera?.template?.id)?.data.camera?.render)] || "A video model";
    if (value === null || value === undefined || value === "") return "Not set";
    if (field === "characters" || field === "props") return andList((value as string[]).map((id) => entryName(findEntry(show, id), id))) || "None";
    if (field === "duration") return `${+durationSeconds(value as string).toFixed(2)} s`;
    if (field === "dialogue") {
      const rows = value as { speaker: string; line: string; delivery?: string }[];
      // A new voice often changes only how a line is said (COREPRODUC-1052).
      return spokenLines(show, rows, cast(fields)).map((line, at) => (rows[at].delivery ? `${line} (${rows[at].delivery})` : line)).join(" ") || "None";
    }
    if (Array.isArray(value)) return value.join(", ");
    return typeof value === "string" && field !== "description" ? words(value) : String(value);
  };
  return Object.keys(changes).map((field) => ({ field, label: LABELS[field] || words(field), before: say(field, before[field], before), after: say(field, changes[field], changes) }));
}

/** The clip of a proposed take in the cut on the page, or undefined while the page has another version of the cut. */
export function takeClip(cut: OlfCut | null | undefined, { episode, at }: OlfTakeProposal): OlfClip | undefined {
  return at && cut?.episode === episode && cut.revision === at.revision ? cut.clips.find((clip) => clip.index === at.clip) : undefined;
}

/** What a thread's proposed take, look or film waits for, in words for the thread's row; "" when nothing waits for the director. */
export function takeWaits(thread: OlfThread): string {
  const say = (kind: "take" | "entry" | "film", what: string) => {
    const words = { open: "proposed", drawn: "drawn", ready: "ready", failed: "failed", in_film: "", used: "", stale: "", approved: "", rejected: "" };
    const rows = thread.messages.flatMap(({ proposal }) => (proposal?.kind === kind && proposal.current ? [proposal] : []));
    const now = rows.map((row) => (row.state === "rendering" ? (row.run ? "waits for approval" : "") : words[row.state])).findLast(Boolean); // a shot has one for each kind
    return now ? `${what} ${now}` : "";
  };
  const world = thread.messages.map(({ proposal }) => proposal).filter(isWorldProposal).findLast((one) => one.current && one.state === "open");
  return [say("take", "New take"), say("entry", "New look"), say("film", "New film"), world ? `${world.kind === "new" ? "Someone new" : "New picture"} proposed` : ""].filter(Boolean).join(" · ");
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
 * The threads of a page: the ones that cite what it shows, the ones that are about its `shot`, and the ones with a new take or a new look for it.
 * The clip plays that take after **Use in film**, so a thread that cites only the old one must not leave the page.
 */
export function pageThreads(threads: readonly OlfThread[], tree: ThreadTree, cites: (cite: OlfCite) => boolean, takes: (proposal: OlfTakeProposal | OlfEntryProposal | OlfFilmProposal) => boolean, shot = ""): OlfThread[] {
  const about = threads.filter((thread) => thread.messages.some(({ proposal }) => proposal?.kind && !isStep(proposal) && !isWorldProposal(proposal) && takes(proposal)));
  const ids = new Set(about.flatMap((thread) => [thread.id, ...threadsAbove(tree, thread.id).map((up) => up.id)]));
  return threads.filter((thread) => ids.has(thread.id) || (shot && thread.shot === shot) || thread.messages.some((row) => row.cites.some(cites)));
}
