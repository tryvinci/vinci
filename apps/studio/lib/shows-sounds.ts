import { type OlfCite, type OlfClip, type OlfCut, type OlfShow, type OlfSoundRef, entryName, findEntry, firstName } from "./shows";

/**
 * The sounds of a cut in the viewer (COREPRODUC-867): `GET /olf/sounds` gives each spoken line, own
 * sound, music and effect at its real time (`vinci_olf.sounds`); these helpers place them on the sound
 * track, name them, and find the sound that a citation points at.
 */

/** One sound of a cut. `from` and `to` are seconds in the cut, `time` and `end` seconds in the take's file. */
export type OlfSound = {
  kind: OlfSoundRef["kind"];
  /** The clip that plays it; null for music and effects. */
  clip: number | null;
  take: string;
  output: string;
  /** The spoken line, from 1; null when nobody can say where the lines are (the take is one sound). */
  line: number | null;
  speaker: string | null;
  name: string;
  words: string;
  from: number;
  to: number;
  time: number;
  end: number;
  /** How loud it is, 12 values a second (0 to 1); empty when it was not measured. */
  peaks: number[];
  stale: boolean | null;
};
export type OlfCaption = [from: number, to: number, words: string];

/** Who or what a sound is, in a word or two: on its block, and on a chip. */
export function soundName(sound: Pick<OlfSoundRef, "kind"> & { name?: string }): string {
  if (sound.kind === "clip") return "Clip sound";
  if (sound.kind === "music") return "Music";
  if (sound.kind === "sfx") return "Effect";
  return sound.name || "Dialogue";
}

/** True for music or an effect: it belongs to the cut, not to a shot, so only the full cut plays it. */
export function isCue(sound?: Pick<OlfSoundRef, "kind">): boolean {
  return sound?.kind === "music" || sound?.kind === "sfx";
}

/** On a page with several shots: the shot of a cited sound, before its name (`Shot 03 · `). A cue has none. */
export function soundPlace(cite: Pick<OlfCite, "take" | "sound">, heading: (shot: string) => string): string {
  return isCue(cite.sound) ? "" : `${heading(cite.take.slice(0, cite.take.lastIndexOf("/")))} · `;
}

/** A time for a screen reader: whole seconds (`0:23`), or tenths when the sound starts and ends in the same one. */
function spoken(from: number, to: number): string {
  const same = Math.round(from) === Math.round(to);
  const text = (at: number) => {
    const n = same ? Math.round(at * 10) / 10 : Math.round(at);
    return `${Math.floor(n / 60)}:${(n % 60).toFixed(same ? 1 : 0).padStart(same ? 4 : 2, "0")}`;
  };
  return `${text(from)} to ${text(to)}`;
}

/** The whole name of a sound: `Tomas, What if it goes out?, 0:23 to 0:24`. */
export function soundLabel(sound: OlfSound): string {
  const parts = [soundName(sound), sound.words, sound.kind === "missing" ? "no voice yet" : "", spoken(sound.from, sound.to)];
  return parts.filter(Boolean).join(", ");
}

/** The sound as a citation says it (`vinci_olf.sounds.cited` checks it, and writes the rest again). */
export function soundRef(sound: OlfSound): OlfSoundRef {
  const { kind, line, speaker, name, words } = sound;
  return { kind, ...(line ? { line } : {}), ...(speaker ? { speaker, name } : {}), ...(words ? { words } : {}) };
}

/**
 * The sound of a list that a citation points at, or undefined. A take can play more than once: the
 * play in the cited clip wins, then the first one. A take whose lines have no times any more is found
 * by its second.
 */
export function citedSound(sounds: readonly OlfSound[], cite: Pick<OlfCite, "take" | "time" | "sound"> & { cut?: { clip: number } }): OlfSound | undefined {
  const { sound } = cite;
  if (!sound) return undefined;
  const same = sounds.filter((row) => row.kind === sound.kind && row.take === cite.take);
  const lines = same.filter((row) => row.line === (sound.line ?? null));
  const inside = same.filter((row) => cite.time >= row.time - 0.05 && cite.time <= row.end + 0.05);
  const fits = lines.length ? lines : inside;
  return fits.find((row) => row.clip === cite.cut?.clip) || fits[0];
}

/** Where the viewer hears a citation of a sound: the cited second, the sound's start and end, and if it is one spoken line. Null: it is not in this viewer. */
export function soundSpan(sounds: readonly OlfSound[], cite: Parameters<typeof citedSound>[1]): { at: number; from: number; to: number; line: boolean } | null {
  const row = citedSound(sounds, cite);
  if (!row) return null;
  // A line with no voice on a still has no seconds of its own: the place in the cut is all there is.
  const at = Math.min(Math.max(row.from + cite.time - row.time, row.from), row.to);
  return { at: row.kind === "missing" && row.time === 0 && !cite.time ? row.from : at, from: row.from, to: row.to, line: Boolean(row.line) };
}

/** The voice line (or missing line) at a second of the cut; between two lines of a clip, none. */
export function soundAt(sounds: readonly OlfSound[], seconds: number): OlfSound | undefined {
  const here = sounds.filter((row) => seconds >= row.from && seconds < row.to);
  return ["voice", "missing", "clip", "sfx", "music"].flatMap((kind) => here.filter((row) => row.kind === kind))[0];
}

/** True when a cut plays what a citation points at: its take, or for a sound a shot (a voice is no clip). */
export function inCut(cut: OlfCut | null | undefined, cite: Pick<OlfCite, "take" | "shot" | "sound">): boolean {
  return Boolean(cut?.clips.some((clip) => clip.take === cite.take || (cite.sound && clip.shot === cite.shot)));
}

/** The subtitle at a second. */
export function captionAt(captions: readonly OlfCaption[], seconds: number): string {
  return captions.find(([from, to]) => seconds >= from && seconds < to)?.[2] || "";
}

/** The sounds that the cut itself tells, before (or without) `GET /olf/sounds`: a take as one sound, with no loudness. */
export function plainSounds(show: OlfShow, cut: OlfCut): OlfSound[] {
  const base = { output: "", line: null, speaker: null, time: 0, peaks: [] };
  const voices = cut.clips.flatMap((clip): OlfSound[] => {
    const take = clip.audio === "separate" ? clip.dialogue_take : null;
    if (!take?.file) return [];
    const length = Math.min(take.length || clip.length, clip.length);
    const [who, ...others] = new Set(clip.dialogue.map((row) => row.speaker).filter(Boolean));
    const name = who && !others.length ? firstName(entryName(findEntry(show, who), who)) : "";
    return [{ ...base, kind: "voice", clip: clip.index, take: take.take, name, words: clip.dialogue.map((row) => row.line).filter(Boolean).join(" "), from: clip.start, to: clip.start + length, end: length, stale: take.stale ?? null }];
  });
  const cues = cut.audio.map((row): OlfSound => {
    const length = Math.min(row.length || 1, Math.max(cut.duration - row.start, 0.5));
    return { ...base, kind: row.kind === "sfx" ? "sfx" : "music", clip: null, take: row.take, name: "", words: row.label, from: row.start, to: row.start + length, end: length, stale: row.stale ?? null };
  });
  return [...voices, ...cues];
}

/**
 * The sounds of a viewer that plays one take (`takeCut`), from the sounds of the cut that has it.
 *
 * Args:
 *   clip: The viewer's clip: the cut's own one from second 0, or a take that no cut plays.
 *   saved: The clip of the cut that it stands for, when there is one.
 *   ofCut: The sounds of the cut.
 *   ofTake: The sounds of the take on its own, for its own sound when the cut does not play it.
 */
export function takeSounds(clip: OlfClip, saved: OlfClip | undefined, ofCut: readonly OlfSound[], ofTake: readonly OlfSound[]): OlfSound[] {
  if (!saved) return [...ofTake];
  const near = ofCut.filter((row) => row.clip === saved.index && (row.kind !== "clip" || row.take === clip.take));
  // A line with no voice is on the picture, so its take is the one on screen.
  const moved = near.map((row) => ({ ...row, take: row.kind === "missing" ? clip.take : row.take, clip: 0, from: row.from - saved.start, to: row.to - saved.start }));
  // Two takes compared in one clip: the other one brings its own sound, in the clip's trims.
  const own = clip.take === saved.take ? [] : ofTake.filter((row) => row.kind === "clip");
  return [
    ...moved,
    ...own.flatMap((row) => {
      const [time, end] = [Math.max(row.time, clip.in), Math.min(row.end, clip.out)];
      if (end <= time) return [];
      const rate = row.peaks.length / Math.max(row.end - row.time, 0.01);
      return [{ ...row, time, end, from: time - clip.in, to: end - clip.in, peaks: row.peaks.slice(Math.floor((time - row.time) * rate), Math.ceil((end - row.time) * rate)) }];
    }),
  ];
}

/** The subtitles of a viewer that plays one clip of the cut, from its second 0. */
export function takeCaptions(saved: OlfClip | undefined, captions: readonly OlfCaption[]): OlfCaption[] {
  if (!saved) return [];
  const inside = captions.filter(([from]) => from >= saved.start - 0.001 && from < saved.start + saved.length);
  return inside.map(([from, to, words]) => [from - saved.start, to - saved.start, words]);
}

/** Sounds of one lane in rows, so two that play at once do not cover each other. */
export function soundRows(sounds: readonly OlfSound[]): OlfSound[][] {
  const rows: OlfSound[][] = [];
  for (const sound of sounds) {
    const free = rows.find((row) => row[row.length - 1].to <= sound.from + 0.001);
    if (free) free.push(sound);
    else rows.push([sound]);
  }
  return rows;
}

/**
 * How wide the timeline is with touch, in px for each second: each clip is at least 44 px and each
 * sound 28 px wide, so a finger can pick it, and a second is 32 to 88 px (COREPRODUC-881).
 */
export function touchScale(cut: OlfCut, sounds: readonly OlfSound[]): number {
  const short = Math.max(...cut.clips.map((clip) => 44 / Math.max(clip.length, 0.1)), ...sounds.map((row) => 28 / Math.max(row.to - row.from, 0.1)), 0);
  return Math.min(Math.max(short, 32), 88);
}

/** The loudness as one filled shape, the same above and below the middle, in a box of `peaks.length - 1` × 2. */
export function wavePath(peaks: readonly number[]): string {
  if (peaks.length < 2) return "";
  // The root keeps a soft voice visible beside a loud one.
  const up = peaks.map((peak, i) => `${i} ${(1 - Math.max(Math.sqrt(Math.min(peak, 1)), 0.04)).toFixed(3)}`);
  const down = peaks.map((peak, i) => `${i} ${(1 + Math.max(Math.sqrt(Math.min(peak, 1)), 0.04)).toFixed(3)}`).reverse();
  return `M${up.join("L")}L${down.join("L")}Z`;
}
