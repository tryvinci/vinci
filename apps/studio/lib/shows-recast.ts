import { type OlfEntryProposal, type OlfPlan, type OlfProposal, type OlfShow, andList, entryName, episodeOf, episodeShots, findEntry, isStep, isWorldProposal, mediaMissing, shotLabel, shownKeyframe, takesOf, words } from "./shows";
import type { TakeChange } from "./shows-take";
import { type Named, counted, homeOf } from "./shows-words";

/** A changed bible entry that an agent proposes (COREPRODUC-912): its words, its shots by episode, and their price. */

/** An affected shot in the dry run of `POST /olf/recast` (`vinci_olf.recast._row`); `kind` null: it has no take yet. */
export type RecastShot = { shot: string; take: string | null; clips: number; new_take: string | null; file: string | null; kind: "video" | "keyframe" | null; plan: { node: string; model: string; label?: string; amount: number; made?: boolean }[]; total: number; unpriced: string[]; notes: string[]; error: string };
/** The dry run: `chosen` can render now; `pictures` are the entry's reference pictures that are drawn again. */
export type RecastPrice = { shots: RecastShot[]; pictures: { path: string; model: string; label?: string; amount: number; unpriced: boolean; made?: boolean }[]; chosen: string[]; total: number; unpriced: string[]; attempt: number };
/** The dry run as the card has it: `plan` is there when there is something to confirm. */
export type RecastPlan = OlfPlan & { price?: RecastPrice };

/** The name of the step that draws a reference picture of the entry again. */
export const REFERENCE = "reference_picture";

/** One shot in the card's list. `state` is null when nobody confirmed a render of it; `price` is undefined with no price on screen. */
export type RecastRow = { shot: string; place: string; clips: number; /** Its new take is a first picture, and the film plays the video of the old one. What comes next: the approval of the picture, the render of its video, or the approval of that. */ half: "" | "picture" | "render" | "approve"; /** The film plays its new picture as the video that starts from it. */ filmed: boolean; still?: string; video?: string; state: OlfEntryProposal["renders"][number]["state"] | null; why: string; made: string | null; old: string | null; /** The place of its first clip in the cut, or -1. */ clip: number; price?: number; can: boolean; error: string };

/** `Shot 03`: the shot's place in its episode, as the director view counts them. */
export function shotPlace(show: OlfShow, shot: string): string {
  const home = episodeOf(show, shot);
  const at = home ? episodeShots(home).indexOf(shot) : -1;
  return at < 0 ? shotLabel(shot) : `Shot ${String(at + 1).padStart(2, "0")}`;
}

/** The same for a text about more than one episode: `E02 Shot 03`, `First rain Shot 03`. */
export const longPlace = (show: OlfShow, shot: string, episodes: number): string => `${episodes > 1 ? `${homeOf(show, shot.split("/")[0], shot)} ` : ""}${shotPlace(show, shot)}`;

export const hasVideo = (show: OlfShow, shot: string): boolean => Boolean(show.shots[shot]?.takes?.some((id) => show.takes[id]?.kind === "video"));

/** What changes in the entry, in words: `Outfit default`, the old words, the new ones. */
export function entryChanges({ changes, before }: Pick<OlfEntryProposal, "changes" | "before">): TakeChange[] {
  const say = (value: string | string[] | null) => (Array.isArray(value) ? value.join(", ") : value || "").trim();
  return Object.keys(changes).map((field) => {
    const [group, name] = field.split(".");
    const label = { forms: `Form ${name}`, outfits: `Outfit ${name}`, negative: "Not in the picture" }[group] || words(name || group);
    return { field, label, before: say(before[field]), after: say(changes[field]) };
  });
}

/** The entry's name and its kind: `Mira · character`; the style of the show has no name of its own. */
export function entryTitle(show: OlfShow, entry: string): string {
  const kind = { char: "character", loc: "location", prop: "prop" }[entry.split("/")[0]];
  return kind ? `${entryName(findEntry(show, entry), entry)} · ${kind}` : "The style of the show";
}

/** The shots of a proposal by episode, in the order of the show: what is known of each one now, with its price when there is one. */
export function recastRows(show: OlfShow, proposal: OlfEntryProposal, price?: RecastPrice): { episode: string; rows: RecastRow[] }[] {
  const renders = new Map(proposal.renders.map((row) => [row.shot, row]));
  const prices = new Map(price?.shots.map((row) => [row.shot, row]));
  const all = [...new Set([...proposal.shots, ...renders.keys(), ...[...prices.values()].filter((row) => row.kind).map((row) => row.shot)])];
  const rows = all.map((shot): RecastRow => {
    const [done, cost] = [renders.get(shot), prices.get(shot)];
    const played = done?.new_take || cost?.take || "";
    const take = show.takes[played];
    const first = take?.kind === "keyframe" ? take : show.takes[String(take?.inputs?.first_frame || "")] || (take ? undefined : shownKeyframe(show, shot));
    const [still, video] = [first, take].map((one) => (one?.file && !mediaMissing(show, one) ? one.file : undefined));
    const clips = done?.clips ?? cost?.clips ?? proposal.clips[shot] ?? 0; // of the kind of its new take
    // An approval puts the video in the film. Bug fixed before release (found in a review, 0 reports, COREPRODUC-1044): beside
    // that film the card said "not in the film yet".
    const made = show.takes[done?.new_take || ""];
    const videos = made ? takesOf(show, shot, "video").filter((one) => one.inputs?.first_frame === made.id && one.status !== "rejected") : [];
    const good = videos.some((one) => one.status === "approved");
    const half = made?.kind !== "keyframe" || !hasVideo(show, shot) || good ? "" : made.status !== "approved" ? "picture" : videos.some((one) => !one.stale) ? "approve" : "render";
    return { shot, place: shotPlace(show, shot), clips, half, filmed: !clips && good, still, video: still ? undefined : video, state: done?.state || null, why: done?.why || "", made: done?.new_take || null, old: done?.old || null, clip: done?.clip ?? -1, price: cost && !done?.new_take ? cost.total : undefined, can: Boolean(price?.chosen.includes(shot)), error: cost?.error || "" };
  });
  const order = show.episodes.map((one) => one.id);
  const home = (shot: string) => shot.split("/")[0];
  const shots = show.episodes.flatMap(episodeShots);
  const place = (list: string[], id: string) => (list.includes(id) ? list.indexOf(id) : list.length);
  const groups = [...new Set(rows.map((row) => home(row.shot)))].sort((a, b) => place(order, a) - place(order, b));
  return groups.map((episode) => ({ episode, rows: rows.filter((row) => home(row.shot) === episode).sort((a, b) => place(shots, a.shot) - place(shots, b.shot)) }));
}

/**
 * The dry run for the chosen shots only: the engine's own amounts, added up in the engine's order. A model
 * that draws or renders for more than one shot is one row with a count. `place` names a shot in a note.
 */
export function tally(price: RecastPrice, chosen: (shot: string) => boolean, place = shotLabel): OlfPlan {
  const rows = price.shots.filter((row) => price.chosen.includes(row.shot) && chosen(row.shot));
  const pictures = rows.length ? price.pictures.filter((row) => !row.made) : []; // the first step drew them
  const plan = new Map<string, { node: string; model: string; label?: string; amount: number; count: number }>();
  const steps = [...pictures.map((row) => ({ ...row, node: REFERENCE })), ...rows.flatMap((row) => row.plan)];
  for (const { node, model, label, amount } of steps) {
    const key = `${node} ${model}`;
    const old = plan.get(key) || { node, model, label, amount: 0, count: 0 };
    plan.set(key, { ...old, amount: old.amount + amount, count: old.count + 1 });
  }
  const sum = (amounts: number[]) => amounts.reduce((a, b) => a + b, 0);
  const notes = new Map<string, string[]>();
  for (const row of rows) for (const note of row.notes) notes.set(note, [...(notes.get(note) || []), row.shot]);
  return {
    plan: [...plan.values()],
    total: sum(rows.map((row) => row.total)) + sum(pictures.map((row) => row.amount)),
    unpriced: [...new Set([...rows.flatMap((row) => row.unpriced), ...pictures.filter((row) => row.unpriced).map((row) => row.model)])],
    notes: [
      ...[...notes].map(([note, shots]) => (shots.length < rows.length ? `${andList(shots.map(place))}: ${note}` : note)),
      ...(steps.some((step) => (step as { made?: boolean }).made) ? ["the parts that the last try finished cost nothing again"] : []),
    ],
  };
}

/** The revision of an episode's cut that a proposal has seen: "" when its clip is gone, undefined when it is not about that cut. */
export function toldCut(proposal: OlfProposal, episode: string): string | undefined {
  if (proposal.kind === "film") return undefined; // it has seen the sounds too: `OlfCut.film`
  if (proposal.kind === "entry") return proposal.revisions[episode];
  if (isStep(proposal) || isWorldProposal(proposal) || !proposal.clip) return undefined; // the next take of a shot: no cut has to play it
  return proposal.episode === episode ? proposal.at?.revision || "" : undefined;
}

/** `9 shots in 2 episodes`, `1 shot`. */
export function shotsText(groups: readonly { rows: readonly unknown[] }[], show?: Named): string {
  const n = groups.reduce((sum, group) => sum + group.rows.length, 0);
  return `${count(n)}${groups.length > 1 ? ` in ${counted(show, "episode", groups.length)}` : ""}`;
}

/** `1 shot`, `9 shots`. */
export const count = (n: number): string => `${n} ${n === 1 ? "shot" : "shots"}`;
