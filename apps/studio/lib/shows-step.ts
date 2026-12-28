import { type OlfMessage, type OlfShow, type OlfStep, type OlfThread, type OlfTurn, type ThreadTree, andList, entryName, episodeOf, episodeShots, findEntry, isSettled, isStep } from "./shows";
import { shotNumber } from "./shows-assets";
import { homeOf, isMovie, placed } from "./shows-words";

/**
 * The next step of a show, as an agent offers it in the talk (`vinci_olf.steps`): which one waits for the director, and the
 * words of its popup and of its card (`app/shows-step.tsx`).
 */

const NOUN = { picture: "picture", keyframe: "picture", video: "video", audio: "voice" };
/** What a press does, and what the page says while it is done. Shots and their voices are rendered, as on the page of a shot. */
const VERB = { picture: ["Draw", "Drawing"], keyframe: ["Draw", "Drawing"], video: ["Render", "Rendering"], audio: ["Render", "Rendering"] };

/** A step that waits for the director, and its message. */
export type OpenStep = { thread: OlfThread; row: OlfMessage; step: OlfStep };

/**
 * The steps of these threads that wait for the director, the oldest first: a newer one never takes the place of a popup
 * under the pointer. While its own agent still works, a step does not ask yet: the agent can offer another one.
 */
export function openSteps(threads: readonly OlfThread[], tree: ThreadTree, turns: Record<string, OlfTurn>): OpenStep[] {
  return threads
    .filter((thread) => !isSettled(tree, thread) && !["starting", "working"].includes(turns[thread.id]?.state || ""))
    .flatMap((thread) => thread.messages.flatMap((row) => (isStep(row.proposal) && row.proposal.current && row.proposal.state === "open" ? [{ thread, row, step: row.proposal }] : [])))
    .sort((a, b) => a.row.created.localeCompare(b.row.created));
}

/** True while a step of a thread is at work. */
export const stepWorks = (thread: OlfThread): boolean => thread.messages.some(({ proposal }) => isStep(proposal) && proposal.state === "rendering");

/** The entries, the shots or the takes that a step names. */
export const stepIds = (step: OlfStep): string[] => (step.kind === "make" ? Object.keys(step.of) : step.takes);

const shotOf = (take: string): string => take.slice(0, take.lastIndexOf("/"));

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** `6 pictures`, `2 pictures and 1 video`: takes by their kind. */
function takesWords(show: OlfShow, ids: readonly string[]): string {
  const kinds = ids.map((id) => NOUN[show.takes[id]?.kind as keyof typeof NOUN] || "take");
  return andList([...new Set(kinds)].map((kind) => counted(kinds.filter((one) => one === kind).length, kind)));
}

/** What a press on a step does: `Draw 3 pictures`, `Draw Mira`, `Render 6 videos`, `Approve 6 pictures`. */
export function stepTitle(show: OlfShow, step: OlfStep, ids: readonly string[] = stepIds(step)): string {
  if (step.kind === "approve") return `Approve ${takesWords(show, ids)}`;
  const one = step.makes === "picture" && ids.length === 1;
  return `${VERB[step.makes][0]} ${one ? stepName(show, ids[0]) : counted(ids.length, NOUN[step.makes])}`;
}

/** The verb of the button with the price. */
export const stepVerb = (step: OlfStep): string => (step.kind === "make" ? VERB[step.makes][0] : "Approve");

/** `Shot 03`, `Shots 01–04 and 07`: the numbers of some shots of an episode. */
function numbers(all: readonly string[], ids: readonly string[]): string {
  const places = all.flatMap((id, at) => (ids.includes(id) ? [at] : []));
  const runs: number[][] = [];
  for (const at of places) {
    const last = runs[runs.length - 1];
    if (last && at === last[last.length - 1] + 1) last.push(at);
    else runs.push([at]);
  }
  const name = (at: number) => shotNumber(all, all[at]).slice(5);
  // Two in a row are two numbers: `01 and 02`.
  const parts = runs.flatMap((run) => (run.length > 2 ? [`${name(run[0])}–${name(run[run.length - 1])}`] : run.map(name)));
  return `${places.length === 1 ? "Shot" : "Shots"} ${andList(parts)}`;
}

/** Some shots as the director counts them: `Shots 01–04 and 07`, with their film (`Low Tide · Shot 03`) when the show has more than one. */
function shotNames(show: OlfShow, shots: readonly string[]): string {
  return andList(
    show.episodes.flatMap((episode) => {
      const all = episodeShots(episode);
      const own = shots.filter((id) => all.includes(id));
      if (!own.length) return [];
      const homes = new Set(own.map((id) => (show.episodes.length > 1 || isMovie(show) ? homeOf(show, episode.id, id) : "")));
      return [placed(homes.size === 1 ? [...homes][0] : "", numbers(all, own))]; // shots of more scenes of a movie have no one place
    }),
  );
}

/** The name of one entry, one shot, or the shot of one take: `Mira`, `Shot 03`. */
export function stepName(show: OlfShow, id: string): string {
  const entry = findEntry(show, id);
  return entry ? entryName(entry) : shotNames(show, [show.takes[id] ? shotOf(id) : id]) || entryName(undefined, id);
}

/** The words below the picture of one of these takes: `Shot 03`. The line above has its film, so only takes of more films say theirs. */
export function pictureWords(show: OlfShow, take: string, takes: readonly string[]): string {
  const all = episodeShots(episodeOf(show, shotOf(take)));
  if (all.length && takes.every((one) => all.includes(shotOf(one)))) return shotNumber(all, shotOf(take));
  return stepName(show, take).replace(/ (?=\d+$)/, "\u00a0"); // two lines: the film, and the shot with its number
}

/** What a step names, in words: `Mira, Jon and Lamp`, `Shots 01–08`. "" when its title says that already (one character). */
export function stepNames(show: OlfShow, step: OlfStep, ids: readonly string[] = stepIds(step)): string {
  if (step.kind === "approve") return shotNames(show, ids.map(shotOf));
  if (step.makes !== "picture") return shotNames(show, ids);
  return ids.length === 1 ? "" : andList(ids.map((id) => stepName(show, id)));
}

/** `Shot 03 has an open note.`: the shots of these takes, where somebody waits for a change (`heldBy`). "" for none. */
export function heldWords(show: OlfShow, takes: readonly string[]): string {
  const shots = [...new Set(takes.map(shotOf))];
  return shots.length ? `${shotNames(show, shots)} ${shots.length === 1 ? "has" : "have"} an open note.` : "";
}

/** How a step stands, for its card in the talk: `Drawing 2 of 3 · Tom`, `Ready`, `2 of 3 ready`, `Not approved`. */
export function stepStand(show: OlfShow, step: OlfStep): string {
  const { state, work, left } = step;
  const all = stepIds(step).length;
  const made = Array.isArray(step.made) ? step.made.length : Object.keys(step.made).length;
  const done = step.kind === "make" ? "ready" : "approved";
  if (state === "rendering" && step.kind === "make") {
    if (work?.stop) return "Stopping after this one…";
    return `${VERB[step.makes][1]}${work && work.of > 1 ? ` ${work.n} of ${work.of} · ${stepName(show, work.now)}` : "…"}`;
  }
  if (state === "open") return step.current ? "Waits for you" : "A newer step is in this thread";
  if (state === "stale") return `Nothing of this is left to ${step.kind === "make" ? "make" : "approve"}`;
  if (made && left.length) return `${made} of ${all} ${done}`;
  return made ? (step.kind === "make" ? "Ready" : "Approved") : step.kind === "make" ? "Not made" : "Not approved";
}

/** The amounts to choose from for a budget: the first ones that pay for this step too. */
export const budgetChoices = (total: number): number[] => [5, 10, 25, 50, 100, 250, 500, 1000].filter((one) => one >= total).slice(0, 3);

/** A typed amount in dollars: `12`, `$12.50`, `12,50`, `1,250`. Null for anything else, and for nothing. */
export function budgetAmount(text: string): number | null {
  const said = text.trim().replace(/^\$\s*/, "").replace(/,(?=\d{1,2}$)/, ".").replace(/,(?=\d{3}\b)/g, "");
  return /^\d+(\.\d{1,2})?$/.test(said) && Number(said) > 0 ? Number(said) : null;
}
