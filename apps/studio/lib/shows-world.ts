import { assetMediaSrc } from "./asset-urls";
import { NEW_THREAD, type OlfData, type OlfEntry, type OlfEntryProposal, type OlfFault, type OlfShow, type OlfTake, type OlfThread, type ShowRoute, entryName, episodeOf, episodeShots, filmKeyframe, mediaMissing, mediaUrl, fileUrl, findEntry, shotState, takeName, takesOf } from "./shows";
import { coded, episodeCall, homeOf, isMovie, placed } from "./shows-words";

/**
 * World (COREPRODUC-1024): the characters, places, things and the look of a show as one list of cards. The
 * engine gives the entries (`show.bible`, `show.style`); these helpers give each one its words, its pictures, its
 * shots and its place in the list.
 */

export type WorldKind = "Character" | "Place" | "Thing" | "Look";
/** `views`: a drawn sheet with four views side by side. `why`: its line in the row of looks. */
/** `words`: what this picture shows, when the entry has other words now (the look from before, or the one that went back). */
export type WorldPicture = { src: string; file: string; name: string; why: string; views: boolean; words?: string };
export type WorldRow = {
  /** `char/mira`; the look: `style`. */
  id: string;
  kind: WorldKind;
  name: string;
  words: string;
  /** The shots that use it, in the order of the story. */
  shots: string[];
  /** The shots that have only the voice of this person. */
  heard: string[];
  /** The one that a render takes first. */
  pictures: WorldPicture[];
  /** Its first picture was there, and its file is not. */
  gone: boolean;
  /** What is wrong with it: a file is gone, or Vinci cannot read it. */
  fault?: OlfFault;
  /** Vinci can draw it: it has no picture (`new`), or a drawn one from before its words changed (`again`). */
  draw: "new" | "again" | "";
  palette: string[];
};

/** What a note points at on the page: an entry, and a side, a word or the voice of it ("": all of it). */
export type WorldPoint = { entry: string; part: string };
/** The side of a drawn sheet, from left to right (`cast.sheet_prompt`). */
export const SIDES = ["from the front", "from three quarters", "from the side", "from the back"];
export const VOICE = "the voice";
/** The place of a note about the world as a whole, in a thread's `entry`. */
export const WORLD = "world";
/** More entries than this come in groups. */
const MANY = 12;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export const plural = count;

/** The page of the world, or of one entry of it. `thread`: the thread to open there. */
export function worldRoute(entry = "", thread = ""): Extract<ShowRoute, { view: "direct" }> {
  return { view: "direct", episode: "", at: "world", ...(entry && entry !== WORLD ? { entry } : {}), ...(thread ? { thread } : {}) };
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");

/** The words of the look: what a person says about it, not the fields of the file. */
function lookWords(data: OlfData): string {
  const look = (data.look && typeof data.look === "object" ? data.look : {}) as OlfData;
  const { medium: _, palette: __, grade, grain, ...rest } = look;
  const said = [text(grade), text(grain) === "none" ? "no grain" : text(grain) && `${text(grain)} grain`, ...Object.values(rest).map(text)].filter(Boolean);
  const words = said.join(", ");
  return words ? `${words[0].toUpperCase()}${words.slice(1)}.` : "";
}

/** The pictures of an entry: its sheets, its forms, then its references. */
function picturesOf(show: OlfShow, entry: OlfEntry): { rows: WorldPicture[]; lost: boolean } {
  const { data, files } = entry;
  const list = (value: unknown) => (Array.isArray(value) ? value : []).filter((one): one is string => typeof one === "string" && Boolean(one));
  const map = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value as OlfData) : []);
  const named = (name: string) => `${name[0]?.toUpperCase() || ""}${name.slice(1).replace(/[-_]/g, " ")}`;
  const refs: { ref: string; name: string; views: boolean }[] = [
    ...[...(typeof data.sheet === "string" && data.sheet ? [data.sheet] : []), ...list(data.sheets)].map((ref, i) => ({ ref, name: i ? `Picture ${i + 1}` : "Now", views: !i && Boolean(entry.views) })),
    ...map(data.forms).flatMap(([name, form]) => map((form as OlfData | null)?.views).flatMap(([side, ref]) => (typeof ref === "string" && side === "front" ? [{ ref, name: named(name), views: false }] : []))),
    ...list(data.references).map((ref, i) => ({ ref, name: i ? `Picture ${i + 1}` : "Now", views: false })),
    ...map(data.references).flatMap(([name, ref]) => (typeof ref === "string" ? [{ ref, name: named(name), views: false }] : [])),
  ].filter((row, i, all) => all.findIndex((other) => other.ref === row.ref) === i);
  const rows = refs.flatMap(({ ref, name, views }) => (files[ref] ? [{ file: files[ref], src: mediaUrl(show, files[ref]), name, why: "", views }] : []));
  return { rows, lost: refs.length > 0 && !files[refs[0].ref] };
}

/** A finished frame of the film: the picture of the look. The last approved one, because a film ends in its light. */
function lookPicture(show: OlfShow, shots: readonly string[]): WorldPicture[] {
  const takes = shots.map((id) => filmKeyframe(show, id)).filter((take): take is OlfTake => Boolean(take?.file && !mediaMissing(show, take)));
  const take = takes.filter((one) => one.status === "approved").at(-1) || takes.at(-1);
  return take?.file ? [{ src: fileUrl(show.path, take.file), file: take.file, name: "Now", why: "", views: false }] : [];
}

/** Every entry of the show, in the order of the page: the kinds, and in a kind the most used one first. */
export function worldRows(show: OlfShow): WorldRow[] {
  const story = show.episodes.flatMap(episodeShots);
  const place = new Map(story.map((id, i) => [id, i]));
  const ordered = (shots: readonly string[]) => shots.filter((id) => place.has(id)).sort((a, b) => (place.get(a) || 0) - (place.get(b) || 0));
  const kinds = [["Character", show.bible.character], ["Place", show.bible.location], ["Thing", show.bible.prop]] as const;
  const rows = kinds.flatMap(([kind, entries]) =>
    (entries || [])
      .map((entry): WorldRow => {
        const { rows: pictures, lost: gone } = picturesOf(show, entry);
        return { id: entry.id, kind, name: entryName(entry), words: text(entry.data.description), shots: ordered(entry.used_in), heard: ordered(entry.heard_in || []), pictures, gone, fault: faultOf(show, entry.id), draw: entry.draw || "", palette: [] };
      })
      .concat(unread(show, kind, ordered))
      .sort((a, b) => b.shots.length - a.shots.length),
  );
  const { style } = show;
  if (!style) return rows;
  const look = (style.data.look && typeof style.data.look === "object" ? style.data.look : {}) as OlfData;
  const palette = (Array.isArray(look.palette) ? look.palette : []).filter((one): one is string => typeof one === "string" && /^#[0-9a-f]{3,8}$/i.test(one));
  return [...rows, { id: "style", kind: "Look", name: text(look.medium) || "The look", words: lookWords(style.data), shots: story, heard: [], pictures: lookPicture(show, story), gone: false, fault: faultOf(show, "style"), draw: "", palette }];
}

const faultOf = (show: OlfShow, id: string): OlfFault | undefined => show.faults?.find((fault) => fault.entry === id);

/** The kind of an entry by the first part of its ID. */
export const WORLD_KIND: Record<string, WorldKind> = { char: "Character", loc: "Place", prop: "Thing", style: "Look" };

/** The entries of a kind that Vinci cannot read: the show has no more of them than a name and the shots that ask for them. */
function unread(show: OlfShow, kind: WorldKind, ordered: (shots: readonly string[]) => string[]): WorldRow[] {
  const known = (id: string) => ([show.bible.character, show.bible.location, show.bible.prop] as const).some((rows) => rows?.some((entry) => entry.id === id));
  return (show.faults || [])
    .filter((fault) => WORLD_KIND[fault.entry.split("/")[0]] === kind && kind !== "Look" && !known(fault.entry))
    .map((fault) => ({ id: fault.entry, kind, name: fault.name, words: "", shots: ordered(fault.used_in), heard: [], pictures: [], gone: false, fault, draw: "", palette: [] }));
}

/** The line below a name: `Character · 8 shots`, `Only heard · 2 shots`, `The look · every shot`, `New character · no picture yet`. */
export function worldFacts(row: WorldRow): string {
  if (row.fault?.kind === "file") return "Vinci cannot read it";
  if (row.gone) return "Picture is gone";
  if (row.kind === "Look") return "The look · every shot";
  if (!row.shots.length && row.heard.length) return `Only heard · ${count(row.heard.length, "shot")}`;
  if (!row.shots.length && !row.pictures.length) return `New ${row.kind.toLowerCase()} · no picture yet`;
  return `${row.kind} · ${row.shots.length ? count(row.shots.length, "shot") : "in no shot yet"}`;
}

/** The entry of an ID, also of a voice: the character that has it. "" when the show has none. */
export function worldEntry(show: OlfShow, id: string): string {
  if (id === "style") return show.style ? id : "";
  if (id.startsWith("voice/")) return show.bible.character.find((entry) => entry.data.voice === id)?.id || "";
  if (faultOf(show, id)) return id;
  const entry = findEntry(show, id);
  return entry && ([show.bible.character, show.bible.location, show.bible.prop] as const).some((rows) => rows?.includes(entry)) ? id : "";
}

/** Who, where and what is in a shot, in this order: the line above its title. */
export function shotWorld(show: OlfShow, rows: readonly WorldRow[], shot: string): WorldRow[] {
  return rows.filter((row) => row.kind !== "Look" && row.shots.includes(shot));
}

export type WorldGroup = { name: string; first: number; rows: WorldRow[]; /** How many the show has. */ all: number };

/**
 * The cards in groups: one group with no name for a small show, else four. A search shows only what has its words.
 *
 * Args:
 *   find: The words of the search, or "".
 *   open: The groups that show all of their cards.
 */
export function worldGroups(rows: readonly WorldRow[], find = "", open: ReadonlySet<string> = new Set()): WorldGroup[] {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = rows.filter((row) => words.every((word) => `${row.name} ${row.words}`.toLowerCase().includes(word)));
  if (rows.length <= MANY) return hits.length ? [{ name: "", first: hits.length, rows: hits, all: hits.length }] : [];
  const kinds = [["Characters", "Character", 8], ["Places", "Place", 4], ["Things", "Thing", 4], ["Look", "Look", 4]] as const;
  return kinds.flatMap(([name, kind, first]) => {
    const all = hits.filter((row) => row.kind === kind);
    return all.length ? [{ name, first, rows: words.length || open.has(name) ? all : all.slice(0, first), all: all.length }] : [];
  });
}

export const isMany = (rows: readonly WorldRow[]): boolean => rows.length > MANY;

/** `2 characters · 3 places · 3 things`. */
export function worldTally(rows: readonly WorldRow[]): string {
  return (["Character", "Place", "Thing"] as const)
    .map((kind) => rows.filter((row) => row.kind === kind).length)
    .map((n, i) => (n ? count(n, ["character", "place", "thing"][i]) : ""))
    .filter(Boolean)
    .join(" · ");
}

/** The words of an entry in pieces, each up to its comma or full stop: a press on one puts it in the note. */
export function phrases(words: string): string[] {
  return words.replace(/([,.;:!?])\s+/g, "$1\n").split("\n").filter(Boolean);
}

/** A piece as the note names it: without the comma at its end. */
export const bare = (phrase: string): string => phrase.replace(/[,.;:!?]+$/, "");

/** What a chip of the note says: `Mira`, `Mira, from the side`, `Mira's voice`, or the words themselves. */
export function pointWords(show: OlfShow, { entry, part }: WorldPoint): string {
  const name = entry === "style" ? "The look" : (!findEntry(show, entry) && faultOf(show, entry)?.name) || entryName(findEntry(show, entry), entry);
  if (!part) return name;
  if (part === VOICE) return `${name}'s voice`;
  return SIDES.includes(part) ? `${name}, ${part}` : part;
}

/** Where a shot is, in words: `Shot 03`, and in a show of more films `E02 · Shot 03`, `First rain · Shot 03`; in a movie `Scene 4 · Shot 12`. */
export function shotCall(show: OlfShow, shot: string): string {
  const episode = episodeOf(show, shot);
  const words = `Shot ${String(episodeShots(episode).indexOf(shot) + 1).padStart(2, "0")}`;
  return episode && (show.episodes.length > 1 || isMovie(show)) ? placed(homeOf(show, episode.id, shot), words) : words;
}

/** The number of a shot on its small picture, with the code of the episode in a show that has more than one (`E02 03`). */
export function shotTag(show: OlfShow, shot: string): string {
  const episode = episodeOf(show, shot);
  const n = String(episodeShots(episode).indexOf(shot) + 1).padStart(2, "0");
  return show.episodes.length > 1 && episode && coded(show) ? `${episodeCall(show, episode.id)} ${n}` : n;
}

/** The threads of an entry's page (`id`), or of World (every one that is about the world). */
export function worldThreads(threads: readonly OlfThread[], id: string): OlfThread[] {
  const about = (thread: OlfThread) => [thread.entry || "", ...thread.messages.flatMap((row) => (row.replaced_by ? [] : [...(row.about || []).map((one) => one.entry), row.proposal?.kind === "entry" ? row.proposal.entry : ""]))].filter(Boolean);
  return threads.filter((thread) => (id ? about(thread).includes(id) : about(thread).length > 0));
}

/** The entry that a thread is about, for its picture and its place; "" for World and for a thread about something else. */
export function threadEntry(show: OlfShow, thread: Pick<OlfThread, "entry">): string {
  return thread.entry && thread.entry !== WORLD ? worldEntry(show, thread.entry) : "";
}

/** The picture of the entry that a thread is about. */
export function threadFace(show: OlfShow, thread: Pick<OlfThread, "entry">): WorldPicture | undefined {
  const id = threadEntry(show, thread);
  return id ? worldRows(show).find((row) => row.id === id)?.pictures[0] : undefined;
}

/** A spoken line of a character in the film: the voice take that the film plays, and its shot. */
export function voiceTake(show: OlfShow, id: string, shots: readonly string[]): OlfTake | undefined {
  const spoken = shots.filter((shot) => show.shots[shot]?.dialogue?.some((line) => line.speaker === id));
  const found = spoken.flatMap((shot) => {
    const takes = takesOf(show, shot, "audio").filter((take) => take.status !== "rejected" && !mediaMissing(show, take));
    const picked = show.shots[shot]?.select?.audio;
    const take = takes.find((one) => takeName(one.id) === picked) || takes.find((one) => one.status === "approved") || takes[0];
    return take ? [take] : [];
  });
  return found.find((take) => take.status === "approved") || found[0];
}

/* ---------- the way back ---------- */

/** What kind of page a place is. A step inside one kind (the next shot, the next entry) is no step in. The page of a new talk has the project. */
const level = (route: ShowRoute): string => (route.view === "season" || route.view === "seasons" || (route.view === "direct" && route.thread === NEW_THREAD) ? "grid" : route.view !== "direct" ? route.view : route.at === "world" ? (route.entry ? "entry" : "world") : route.at.includes("/") ? "shot" : route.at || "grid");
const same = (a: ShowRoute, b: ShowRoute): boolean =>
  level(a) === level(b) && (a.view === "direct" && b.view === "direct" ? a.at === b.at && a.scene === b.scene && a.entry === b.entry && (a.at === "world" || a.episode === b.episode) : JSON.stringify(a) === JSON.stringify(b));

/**
 * The places on the way to the one on screen, itself last. A shot that was opened from an entry goes back to that
 * entry, and an entry that was opened from a shot to that shot.
 */
export function stepTrail(trail: readonly ShowRoute[], to: ShowRoute): ShowRoute[] {
  const now = trail.at(-1);
  const into = to.view === "direct" && to.into;
  if (to.view === "direct" && to.into) to = { ...to, into: undefined };
  if (!now) return [to];
  if (same(now, to)) return [...trail.slice(0, -1), to];
  const before = trail.at(-2);
  if (before && !into && same(before, to)) return [...trail.slice(0, -2), to];
  return [...(level(now) === level(to) ? trail.slice(0, -1) : trail), to].slice(-20);
}

/** The page before the one on screen when it is of this kind (`shot`, `entry`); the last grid also when others came between. */
export function trailBack(trail: readonly ShowRoute[], kind: "shot" | "entry" | "grid"): Extract<ShowRoute, { view: "direct" | "seasons" | "season" }> | undefined {
  const found = kind === "grid" ? trail.slice(0, -1).findLast((one) => level(one) === kind) : trail.at(-2);
  return found && level(found) === kind ? (found as Extract<ShowRoute, { view: "direct" | "seasons" | "season" }>) : undefined;
}

/** How many lines of a character have a spoken take: they keep the old voice until somebody speaks them again. */
export function voiceLines(show: OlfShow, id: string): number {
  return Object.values(show.shots).reduce((sum, shot) => sum + (takesOf(show, shot.id, "audio").length ? (shot.dialogue || []).filter((line) => line.speaker === id).length : 0), 0);
}

/* ---------- a new look ---------- */

/** The pieces of a text that changed: the old ones that went, and the new ones in their place. */
export function changedPhrases(before: string, after: string): { out: string[]; came: string[] } {
  const [old, now] = [before, after].map((words) => phrases(words.trim().replace(/\s+/g, " ")));
  const [had, has] = [new Set(old.map(bare)), new Set(now.map(bare))];
  return { out: old.map(bare).filter((one) => !has.has(one)), came: now.map(bare).filter((one) => !had.has(one)) };
}

/** Small words that end the name of a thing: `yellow duffle coat | over a cream sweater`. */
const ENDS = /^(over|under|with|on|in|of|at|to|from|that|which|who|is|has|for|by|as)$/i;

/**
 * Short names of two looks, from the words that differ: `Navy duffle coat` and `Yellow duffle coat`. "" for both when one
 * of them has no clear name: more than one part of the words changed, or the name is not two to four words long, or it
 * has two parts (`a long and heavy coat`).
 */
export function lookNames(before: string, after: string): [string, string] {
  const { out, came } = changedPhrases(before, after);
  if (out.length !== 1 || came.length !== 1) return ["", ""];
  const [a, b] = [out[0], came[0]].map((words) => words.replace(/^(an?|the)\s+/i, "").split(" "));
  let from = 0;
  while (from < Math.min(a.length, b.length) - 1 && a[from] === b[from]) from += 1;
  const name = (list: string[]) => {
    const rest = list.slice(from);
    const end = rest.findIndex((word, i) => i > 0 && ENDS.test(word));
    const words = end < 0 ? rest : rest.slice(0, end);
    return words.length > 1 && words.length < 5 && !words.some((word) => /^(and|or)$/i.test(word)) ? `${words[0][0].toUpperCase()}${words.join(" ").slice(1)}` : "";
  };
  const names: [string, string] = [name(a), name(b)];
  return names[0] && names[1] && names[0] !== names[1] ? names : ["", ""];
}

/** The names of the old and the new look of a proposal. */
function namesOf(look: Pick<OlfEntryProposal, "before" | "changes">): [string, string] {
  const words = (value: string | string[] | null | undefined) => (typeof value === "string" ? value : "");
  const field = Object.keys(look.changes).find((key) => /description$/.test(key)) || Object.keys(look.changes)[0];
  return lookNames(words(look.before[field]), words(look.changes[field]));
}

/** What a card says of the look that the entry has (`get`), the name of the other one (`other`), and the button that gives it that one again. */
export function backWords(look: Pick<OlfEntryProposal, "before" | "changes" | "worn">): { get: string; other: string; back: string } {
  const [was, now] = namesOf(look).map((name) => name && `${name[0].toLowerCase()}${name.slice(1)}`);
  const what = Object.keys(look.changes).every((key) => String(look.before[key]) === String(look.changes[key])) ? "picture" : "look"; // the words were there before
  const both = [was || `old ${what}`, now || `new ${what}`];
  const [has, other] = look.worn === "old" ? both : both.reverse();
  return { get: `New shots get the ${has} now.`, other, back: `Put the ${other} back` };
}

/**
 * The look of a proposal that one press can give the entry again, for $0 (`POST /olf/recast/back`): the `old` one, and
 * after that the `new` one, which a take shows already. "" when there is none, or when a picture of it is gone.
 *
 * Bug fixed before release (first occurrence, found in a review, 0 reports, COREPRODUC-1040): only the old one had a way
 * back. After it, a show with first pictures only had no button for the new look, and its paid takes stayed out of date.
 */
export function otherLook(look: OlfEntryProposal): "old" | "new" | "" {
  if (!look.current || look.state === "rendering") return "";
  if (look.worn === "new") return look.drawn.every((one) => one.old) ? "old" : "";
  return look.worn === "old" && look.renders.some((row) => row.new_take) && look.drawn.every((one) => one.file) ? "new" : "";
}

/** The newest look of an entry whose new picture is drawn, from the threads about it, with its place. None when the entry has another look since. */
export function drawnLook(threads: readonly OlfThread[], id: string): { look: OlfEntryProposal; thread: string; message: string } | undefined {
  const all = threads.flatMap((thread) => thread.messages.flatMap((row) => (row.proposal?.kind === "entry" && row.proposal.entry === id && row.proposal.current && row.proposal.drawn?.length && row.proposal.state !== "stale" ? [{ at: row.created, look: row.proposal, thread: thread.id, message: row.id }] : [])));
  const newest = all.sort((a, b) => (a.at < b.at ? 1 : -1))[0];
  return newest?.look.worn ? { look: newest.look, thread: newest.thread, message: newest.message } : undefined;
}

/**
 * The pictures of an entry with those of its new look: the new one is the first, then the old one. **Now** is the picture
 * that the entry has, so the one that new takes follow.
 *
 * Bug fixed before release (first occurrence, found in a review, 0 reports, COREPRODUC-1040): it followed the film, so
 * after Undo all the old picture was "Now" while the entry had the new one.
 */
export function lookPictures(show: OlfShow, row: WorldRow, look: OlfEntryProposal | undefined): WorldPicture[] {
  const drawn = look?.drawn?.[0];
  if (!look?.worn || !drawn) return row.pictures;
  const [was, name] = namesOf(look);
  const isNew = look.worn === "new";
  const views = drawn.path === "sheet" && Boolean(row.pictures[0]?.views);
  // The files come from the proposal: the show loads again a moment after it.
  const said = (words: unknown) => String(words || "").trim().replace(/\s+/g, " ");
  const own = { Before: said(look.before.description), New: said(look.changes.description), Now: "" };
  const one = (file: string, src: string, words: string, why: keyof typeof own): WorldPicture => ({ file, src, name: words || why, why: words && why, views, ...(own[why] ? { words: own[why] } : {}) });
  const others = row.pictures.filter(({ file }) => file !== drawn.old && file !== drawn.file);
  return [
    isNew && drawn.file ? one(drawn.file, mediaUrl(show, drawn.file), name, "Now") : one(`${drawn.asset}.png`, assetMediaSrc(drawn.asset), name, "New"),
    ...(drawn.old ? [one(drawn.old, mediaUrl(show, drawn.old), was, isNew ? "Before" : "Now")] : []),
    // The look of a form or an outfit: the first picture of the entry is another one.
    ...others.map((other) => (other.name === "Now" ? { ...other, name: "First picture" } : other)),
  ];
}

/* ---------- what a new picture does to finished shots ---------- */

/** The shots of these entries whose pictures and videos are fresh in `from` and out of date in `to`, as the grid marks them (`shotState`). */
const agedOf = (shots: ReadonlySet<string>, from: OlfShow, to: OlfShow): number => [...shots].filter((shot) => shotState(from, shot) === "fresh" && shotState(to, shot) === "stale").length;

/** The shots of these entries, and the show with other `stale` marks on their pictures and videos. */
function marked(show: OlfShow, entries: readonly string[], stale: (take: OlfTake) => boolean): [ReadonlySet<string>, OlfShow] {
  const shots = new Set(worldRows(show).filter((row) => entries.includes(row.id)).flatMap((row) => row.shots));
  const seen = (take: OlfTake) => take.kind !== "audio" && take.status !== "rejected" && shots.has(take.id.slice(0, take.id.lastIndexOf("/")));
  return [shots, { ...show, takes: Object.fromEntries(Object.entries(show.takes).map(([id, take]) => [id, seen(take) ? { ...take, stale: stale(take) } : take])) }];
}

/**
 * How many shots a new picture of these entries makes out of date: each one that shows one of them in a picture or a
 * video, and that is not out of date yet. A take keeps the whole entry in its hash (`resolve`), so any other picture of
 * the entry makes it stale.
 */
export function agedShots(show: OlfShow, entries: readonly string[]): number {
  const [shots, after] = marked(show, entries, () => true);
  return agedOf(shots, show, after);
}

/**
 * What the other look of an entry does to its shots (`otherLook`): `aged` are the ones that it makes out of date, and
 * `fresh` the ones that are out of date only until then. A take that fits the entry of now shows the look of now, and one
 * that does not fit shows the other one.
 */
export function swappedShots(show: OlfShow, look: Pick<OlfEntryProposal, "entry">): { aged: number; fresh: number } {
  const [shots, after] = marked(show, [look.entry], (take) => !take.stale);
  return { aged: agedOf(shots, show, after), fresh: agedOf(shots, after, show) };
}

/** The sentence before a press that gives an entry another picture; "" when no shot changes. */
export const agedWords = (shots: number, many = false): string => (shots ? `${shots === 1 ? "1 shot shows" : `${shots} shots show`} ${many ? "them" : "it"}. Your film stays as it is, and ${shots === 1 ? "this shot is" : "these shots are"} marked as out of date.` : "");
