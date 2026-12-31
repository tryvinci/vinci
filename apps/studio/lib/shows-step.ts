import { type OlfMessage, type OlfShow, type OlfStep, type OlfThread, type OlfTurn, type ThreadTree, andList, entryName, episodeOf, episodeShots, findEntry, isSettled, isStep } from "./shows";
import { shotNumber } from "./shows-assets";
import { type TakeChange, newWords, takeChanges } from "./shows-take";
import { homeOf, isMovie, placed } from "./shows-words";

/**
 * The next step of a show, as an agent offers it in the talk (`vinci_olf.steps`): which one waits for the director, and the
 * words of its popup and of its card (`app/shows-step.tsx`, `app/shows-propose.tsx`).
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

/** The entries, the shots or the takes that a step names, or the places of its threads. */
export const stepIds = (step: OlfStep): string[] => (step.kind === "make" ? Object.keys(step.of) : step.kind === "start" ? step.threads.map((_, n) => String(n)) : step.kind === "delete" ? step.what.map((one) => one.id) : step.kind === "approve" ? step.takes : [step.kind]);

/** The providers that a card in the talk connects (`PROVIDERS` of `olf_steps.py`). */
export const PROVIDER_NAMES: Record<string, string> = { higgsfield: "Higgsfield", magnific: "Magnific", wavespeed: "Wavespeed", google: "Google", fal: "fal", elevenlabs: "ElevenLabs", cloudflare: "Cloudflare" };

const shotOf = (take: string): string => take.slice(0, take.lastIndexOf("/"));

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** `6 pictures`, `2 pictures and 1 video`: takes by their kind. */
function takesWords(show: OlfShow, ids: readonly string[]): string {
  const kinds = ids.map((id) => NOUN[show.takes[id]?.kind as keyof typeof NOUN] || "take");
  return andList([...new Set(kinds)].map((kind) => counted(kinds.filter((one) => one === kind).length, kind)));
}

/** What a press on a step does: `Draw 3 pictures`, `Draw Mira`, `Render 6 videos`, `Approve 6 pictures`, `Start 3 threads`. */
export function stepTitle(show: OlfShow, step: OlfStep, ids: readonly string[] = stepIds(step)): string {
  if (step.kind === "approve") return `Approve ${takesWords(show, ids)}`;
  if (step.kind === "start") return `Start ${counted(ids.length, "thread")}`;
  if (step.kind === "connect") return `Connect ${PROVIDER_NAMES[step.provider] || "a provider"}`;
  if (step.kind === "delete") return `Delete ${step.what.length === 1 ? step.what[0].name : counted(step.what.length, "thing")}`;
  if (step.kind === "import") return "Bring in a show";
  if (step.kind === "run") return step.name;
  const one = step.makes === "picture" && ids.length === 1;
  return `${VERB[step.makes][0]} ${one ? stepName(show, ids[0]) : counted(ids.length, NOUN[step.makes])}`;
}

/** The steps that are no work of the show: a card asks for them, and only the person answers. */
const ASKS = {
  connect: { verb: "Connect", is: "Connected", not: "Not connected" },
  delete: { verb: "Delete", is: "Deleted", not: "Not deleted" },
  import: { verb: "Choose a file", is: "One of your shows now", not: "No file" },
  run: { verb: "Make it", is: "Ready", not: "Not made" },
};

/** The verb of the button with the price. */
export const stepVerb = (step: OlfStep): string => (step.kind === "make" ? VERB[step.makes][0] : step.kind === "start" ? "Start" : step.kind === "approve" ? "Approve" : ASKS[step.kind].verb);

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

/** Some of these shots by their numbers, `Shot 03`: with their film when the shots are of more films. */
function among(show: OlfShow, some: readonly string[], shots: readonly string[]): string {
  const all = episodeShots(episodeOf(show, some[0] || ""));
  return some.length && shots.every((one) => all.includes(one)) ? numbers(all, some) : shotNames(show, some);
}

/** The words below the picture of one of these takes: `Shot 03`. The line above has its film, so only takes of more films say theirs. */
export function pictureWords(show: OlfShow, take: string, takes: readonly string[]): string {
  const words = among(show, [shotOf(take)], takes.map(shotOf)) || stepName(show, take);
  return words.includes(" · ") ? words.replace(/ (?=\d+$)/, "\u00a0") : words; // two lines: the film, and the shot with its number
}

/** What a step names, in words: `Mira, Jon and Lamp`, `Shots 01–08`. "" when its title says that already (one character). */
export function stepNames(show: OlfShow, step: OlfStep, ids: readonly string[] = stepIds(step)): string {
  if (step.kind !== "make" && step.kind !== "approve") return "";
  if (step.kind === "approve") return shotNames(show, ids.map(shotOf));
  if (step.makes !== "picture") return shotNames(show, ids);
  return ids.length === 1 ? "" : andList(ids.map((id) => stepName(show, id)));
}

/** A shot that gets other directions with its new take: `text` in one line, `changes` one by one. `picture`: a new first picture comes with its video. `more`: the line leaves the old description out. */
export type ChangedShot = { shot: string; name: string; text: string; changes: TakeChange[]; picture: boolean; more: boolean };

/** The other directions that a step has for its shots, by shot. */
const given = (step: OlfStep) => (step.kind === "make" && step.changes) || {};

/** The shots of a step that get other directions (COREPRODUC-1061). In one line the short ones come first: a description is long. */
export function changedShots(show: OlfShow, step: OlfStep, ids: readonly string[] = stepIds(step)): ChangedShot[] {
  return ids.filter((shot) => given(step)[shot]).map((shot) => {
    const changes = takeChanges(show, { shot, ...given(step)[shot] });
    const long = changes.filter((one) => one.field === "description");
    const line = changes.filter((one) => !long.includes(one)).map(({ label, before, after }) => `${label}: ${before} → ${after}`);
    const picture = Boolean(given(step)[shot].new_keyframe);
    if (picture) line.push("A new first picture");
    return { shot, name: among(show, [shot], ids), text: [...line, ...long.map(({ before, after }) => newWords(before, after))].join(" · "), changes, picture, more: long.length > 0 };
  });
}

/** The shots of a step that keep their directions, beside others that change: `Shots 06 and 07 as they are written.` "" for none. */
export function sameShots(show: OlfShow, step: OlfStep, ids: readonly string[] = stepIds(step)): string {
  const same = ids.filter((shot) => !given(step)[shot]);
  return same.length ? `${among(show, same, ids)} as ${same.length === 1 ? "it is" : "they are"} written.` : "";
}

/** The film above its shots that get other directions: `The Dawn Cup · Tall`. "" when the show has one film, or the shots are of more films: then each row says its own. */
export function changedFilm(show: OlfShow, ids: readonly string[]): string {
  const films = new Set(ids.map((id) => homeOf(show, episodeOf(show, id)?.id || "", id)));
  return show.episodes.length > 1 && films.size === 1 ? [...films][0] : "";
}

/** `Shot 03 has an open note.`: the shots of these takes, where somebody waits for a change (`heldBy`). "" for none. */
export function heldWords(show: OlfShow, takes: readonly string[]): string {
  const shots = [...new Set(takes.map(shotOf))];
  return shots.length ? `${shotNames(show, shots)} ${shots.length === 1 ? "has" : "have"} an open note.` : "";
}

/** How a step stands, for its card in the talk: `Drawing 2 of 3 · Tom`, `Ready`, `2 of 3 ready`, `Not approved`. */
export function stepStand(show: OlfShow, step: OlfStep): string {
  if (step.kind !== "make" && step.kind !== "approve" && step.kind !== "start") {
    if (step.state === "open") return step.current ? "Waits for you" : "A newer step is in this thread";
    if (step.state === "rendering") return step.work?.stop ? "Stopping…" : "Making it…";
    return ASKS[step.kind][step.state === "done" ? "is" : "not"];
  }
  const { state, work, left } = step;
  const all = stepIds(step).length;
  const made = Array.isArray(step.made) ? step.made.length : Object.keys(step.made).length;
  const done = { make: "ready", approve: "approved", start: "started" }[step.kind];
  if (state === "rendering" && step.kind === "make") {
    if (work?.stop) return "Stopping after this one…";
    return `${VERB[step.makes][1]}${work && work.of > 1 ? ` ${work.n} of ${work.of} · ${stepName(show, work.now)}` : "…"}`;
  }
  if (state === "open") return step.current ? "Waits for you" : "A newer step is in this thread";
  if (state === "stale") return `Nothing of this is left to ${step.kind}`;
  if (made && left.length) return `${made} of ${all} ${done}`;
  return made ? { make: "Ready", approve: "Approved", start: "Started" }[step.kind] : { make: "Not made", approve: "Not approved", start: "Not started" }[step.kind];
}

/** The amounts to choose from for a budget: the first ones that pay for this step too. */
export const budgetChoices = (total: number): number[] => [5, 10, 25, 50, 100, 250, 500, 1000].filter((one) => one >= total).slice(0, 3);

/** A typed amount in dollars: `12`, `$12.50`, `12,50`, `1,250`. Null for anything else, and for nothing: then only `free` steps can be meant. */
export function budgetAmount(text: string, free = false): number | null {
  const said = text.trim().replace(/^\$\s*/, "").replace(/,(?=\d{1,2}$)/, ".").replace(/,(?=\d{3}\b)/g, "");
  return /^\d+(\.\d{1,2})?$/.test(said) && (free || Number(said) > 0) ? Number(said) : null;
}
