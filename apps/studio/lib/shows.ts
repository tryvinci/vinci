/**
 * Shows page (OLF movie engine): types and pure helpers.
 *
 * The daemon serves an OLF project folder under `/olf/*` (vinci_olf). A show is a bible
 * (characters, locations, props, voices, style) plus seasons (optional), episodes, scenes
 * and shots. Each shot has keyframe and video takes; a take is stale when its inputs changed.
 * Flow: the bible locks the look, the shot page draws keyframes (cheap stills) and renders video
 * from the chosen one, and the director's grids show what waits for a decision.
 *
 * Pure functions. No React or DOM, and only relative imports: tests load this file on its own
 * (tests/test_shows_lib.py inlines ./shows-credits, which also gives it `setShowsCredits`).
 * The page is app/shows-page.tsx.
 */

import type { OlfQuestion } from "./shows-activity";
import { showsInCredits } from "./shows-credits";
import { type Levels, type Named, counted, level } from "./shows-words";

export const OLF_API = "/vinci-api/olf";
export const RECENT_KEY = "vinci-shows-recent-v1";
export const CLOSED_KEY = "vinci-shows-closed-v1"; // set by Close show: the next visit opens no show by itself
/** A window event: the person pressed Shows in the rail while Shows is on screen. An open show closes (COREPRODUC-1022). */
export const HOME_EVENT = "vinci-shows-home";
export const TEXT_MODEL_KEY = "vinci-shows-text-model-v1"; // the text model a person picked last
/**
 * True when the director view (`#shows/<slug>/direct`, COREPRODUC-850) is on. It is then the only view
 * of an episode: Storyboard and Shots are gone (product owner, 2026-12-25, COREPRODUC-971), and their old
 * links open its grid (`episodeRoute`). The Studio of a website (the static build) never has it, and no
 * setting turns it on there (product owner, 2026-12-24, for security, COREPRODUC-931), so the website keeps
 * the two old views. The local Studio shows them only with `localStorage["vinci-shows-direct-v1"] = "0"`,
 * for a test of the website's views.
 */
export function directOn(): boolean {
  if (process.env.NEXT_PUBLIC_VINCI_STUDIO_HOST) return false;
  try {
    return typeof window !== "undefined" && window.localStorage.getItem("vinci-shows-direct-v1") !== "0";
  } catch {
    return true; // no storage (a blocked frame): the default
  }
}
export const COPY_PROMPT = "copy"; // the "Your agent · copy prompt" text model: copy the prompt, run no model
export const RECENT_LIMIT = 6;

export type OlfIssue = { level: "error" | "warning"; where: string; message: string };
/**
 * A shot's camera as resolved: its own fields, plus the ones its camerawork template fills. Of
 * the template, the view has its ID and its words for the prompts.
 */
export type OlfCamera = {
  framing?: string;
  angle?: string;
  lens?: string;
  move?: string;
  direction?: string;
  amount?: number;
  ease?: string;
  hold_start?: number;
  hold_end?: number;
  center?: number[];
  /** `engine`: a held drawing, only the frame moves ($0, no video model). Default: `model`. */
  render?: string;
  /** The shape of a drawing larger than the frame (`21:9`), for a pan or a tilt across it. */
  canvas?: string;
  template?: { id: string; keyframe?: string; prompt?: string; avoid?: string[] };
};
export type OlfShot = {
  id: string;
  scene: string;
  error: string | null;
  takes: string[];
  /** A short name for people (SPEC.md, Shot fields); none: `shotTitle` makes one from the description. */
  title?: string | null;
  duration?: number | string;
  description?: string;
  camera?: OlfCamera;
  /** The lines that a voice of this shot speaks. */
  dialogue?: { speaker: string; line: string; delivery?: string }[] | null;
  select?: Record<string, string> | null;
  control?: Record<string, string> | null;
  /** The staging plan: one pill per character (vinci_olf.layout). It is in no hash. */
  pills?: OlfPills;
  /** The 3D pill frame that a keyframe gets as its layout (`control.storyboard`), as a file. */
  storyboard?: string | null;
  /** The pin video a `render: reference` video follows (`control.reference_video`), as a file. */
  reference_video?: string | null;
};

/** A flat stand-in for one character: its centre and eye line (0 to 1 of the frame), its head
 * height as a part of the frame height, and where it looks. */
export type OlfPill = { slot: string; id: string | null; name: string | null; x: number; y: number; size: number; facing: string | null; color?: string; stripe?: string };
/** A shot's pills when it starts (and ends, when they move), and the 180° line warning. */
export type OlfPills = { start: OlfPill[]; end: OlfPill[] | null; aspect: string; stated: boolean; crosses: string | null };
/** `POST /olf/previs`: the e-conte sheet and the animatic in previs/<episode>/. */
export type OlfPrevis = { files: string[]; cuts: number; runtime: number };
export type OlfTake = {
  id: string;
  kind: "keyframe" | "video" | "audio";
  status: string;
  /** When the take became approved (ISO UTC, set by the engine); none for an approval from before 2026-12-22. */
  approved_at?: string;
  stale: boolean | null;
  file: string | null;
  output?: string;
  duration?: string;
  notes?: string;
  inputs?: Record<string, unknown>;
  provenance?: {
    provider?: string;
    model?: string;
    model_version?: string;
    seed?: number;
    created?: string;
    prompt?: string;
    negative_prompt?: string;
    cost?: { amount: number; currency: string };
  };
  audio_source?: string;
  /** Checks on the render (the palette check: does it keep the forms' colors?). */
  qa?: { check: string; score?: number; pass?: boolean }[];
  /** `approved_by`: the agent that approved it while the director was away (COREPRODUC-1090). */
  extensions?: { "x-vinci"?: { approved_by?: string } };
};
export type OlfLicense = { owner: string; terms: string; attribution?: string; ai_training?: string };
// Bible data is free-form YAML, so its fields are read loosely.
export type OlfData = Record<string, any>;
export type OlfEntry = {
  id: string;
  /** The entry's YAML file, relative to the project. */
  file?: string;
  data: OlfData;
  files: Record<string, string>;
  used_in: string[];
  /** Characters: the shots that have their voice and not their picture (COREPRODUC-1047). */
  heard_in?: string[];
  /** Takes that go stale when the entry's render fields change. */
  impact?: number;
  /** License of the main asset from the lock file; null before the first render locks it. */
  license?: OlfLicense | null;
  /** Characters: shots per form. */
  forms_usage?: Record<string, number>;
  /** Characters, places and props: `new`: it has no picture. `again`: its words changed since Vinci drew it. "": nothing to draw. */
  draw?: "new" | "again" | "";
  /** Characters: the sheet is a drawn one, with four views side by side. */
  views?: boolean;
};
export type OlfFault = { entry: string; name: string; kind: "picture" | "file"; file: string; why: string; /** The shots that ask for the entry. */ used_in: string[] };
export type OlfLook = { form: string | null; outfit: string | null };
export type OlfScene = {
  id: string;
  heading?: string;
  location?: string;
  variant?: string;
  mood?: string;
  characters?: string[];
  script?: string;
  /** Each cast member's form and outfit for the whole scene. */
  looks?: Record<string, OlfLook>;
  shots: string[];
};
export type OlfSeason = { id: string; title?: string | null; synopsis?: string | null; episodes: string[] };
export type OlfEpisode = {
  id: string;
  /** The episode's YAML file, relative to the project. */
  file?: string;
  season?: string | null;
  title?: string;
  /** Its format (`9:16`), when the engine says it: a film can have another one than its project. */
  frame?: string;
  /** The film that this one is another format or version of (`shows-films.ts`). */
  of?: string | null;
  synopsis?: string;
  forms?: Record<string, string> | null;
  outfits?: Record<string, string> | null;
  scenes: OlfScene[];
};
export type BibleKind = "character" | "location" | "prop" | "voice" | "camerawork";
export type OlfShow = {
  path: string;
  spec: string;
  show: string;
  title: string;
  /** The template and its words (`shows-words.ts`); unset: a series with the words of always. */
  template?: string;
  levels?: Levels;
  /** The aspect of every picture (`16:9`). */
  frame?: string;
  license?: OlfLicense | null;
  issues: OlfIssue[];
  /** What is wrong with an entry of its world (`vinci_olf.world.faults`): `picture`: the file is gone; `file`: Vinci cannot read the entry. */
  faults?: OlfFault[];
  style: OlfEntry | null;
  bible: Record<BibleKind, OlfEntry[]>;
  seasons: OlfSeason[];
  episodes: OlfEpisode[];
  shots: Record<string, OlfShot>;
  takes: Record<string, OlfTake>;
  /** Bible file -> short content hash: a replaced image keeps its name but gets a new URL. */
  hashes?: Record<string, string>;
  /** The renders that run now. A host names the run (202): the page polls it. This computer's engine names none: `GET /olf/threads` has the ones of now, and the page loads the show again when they are others. */
  renders?: { run_id?: string; shot: string; kind: RenderKind }[];
  /** A host's sample (`sample:lamp-oil`): read-only, always the current version. Make a copy to change it. */
  read_only?: boolean;
  /** Which files this is: `GET /olf/threads` gives another one after a take or a shot changed (COREPRODUC-874). */
  stamp?: string;
  /** A draft (COREPRODUC-1013): the thread that started this show, while the show has no take; else "". */
  start?: string;
  /** The open thread that was written in last: the show opens on it (COREPRODUC-1060). "" for none, unset on a host. */
  talk?: string;
};
/** A row of `GET /olf/shows`: the open screen lists the daemon's (or the host's) shows. */
export type OlfShowRow = {
  path: string;
  title: string;
  /** The IDs of the open projects that have it; a host sends none. */
  projects?: string[];
  updated_at?: string;
  /** The card facts of a local daemon (`vinci_olf.api.show_card`); a host may send none. */
  seasons?: number;
  episodes?: number;
  shots?: number;
  /** The scenes of a movie (`template`), whose `steps` are the ones of its scenes. */
  scenes?: number;
  /** As in `OlfShow`. */
  template?: string;
  levels?: Levels;
  /** The first approved keyframe of the first episode, relative to the show; none: a placeholder. */
  still?: string | null;
  /** The state of each episode, in story order. */
  steps?: ReviewState[];
  /** As in `OlfShow`. */
  start?: string;
};
/**
 * A model a person may pick for a step (design: the video model menu). Currency `PLAN` is an agent
 * CLI (Claude Code, Codex...): it bills the person's own sign-in, so Vinci shows no price for it.
 * `tools`: the CLI keeps some of its own tools (file reads, for example), so the question warns.
 */
/** `brand`: the host's label for a model it offers itself ("Vinci" on app.tryvinci.com); none on own-account rows. */
export type OlfChoice = { id: string; name: string; provider: string; amount: number; currency?: string; unpriced: boolean; tools?: boolean; brand?: string };
/** `GET /olf/models`: the choices, and the model routing picks with no choice (null: none). */
export type OlfModels = { choices: OlfChoice[]; auto: { model: string; amount: number; currency?: string; unpriced: boolean } | null };
/**
 * A step on the person's own account (hosted Studio, COREPRODUC-615): a Wavespeed key in USD, or a
 * Higgsfield or Magnific sign-in in its credits. Vinci charges it 0 credits, so `total` leaves it out.
 */
export type OlfOwnStep = { node?: string; model?: string; amount: number; currency: string };
export type OlfPlan = {
  plan?: { node: string; model: string; /** The name of the model, for a person. */ label?: string; amount: number; currency?: string; capability?: string; extensions?: string[]; /** How many shots it is for. */ count?: number }[];
  choices?: OlfChoice[];
  total?: number;
  /** Live models with no flat price (per-token billing): they need a confirm, like a paid total. */
  unpriced?: string[];
  /** Steps on the person's own accounts, each in its unit (a host only). */
  own?: OlfOwnStep[];
  takes?: string[];
  error?: string;
  /** The plan waits for a model pick in the step's menu (a reference shot with no routed model):
   * `error` says what to pick or connect, and the shot page shows it as a hint (COREPRODUC-793). */
  pick?: boolean;
  /** Things to know before the render, such as an engine move that enlarges its keyframe. */
  notes?: string[];
};
export type RenderKind = "keyframe" | "video" | "audio";
/** Why a take is stale (`GET /olf/stale`): the changed fields since it was rendered or kept. */
export type OlfStaleCause = {
  take: string;
  stale: boolean;
  known: boolean;
  summary: string;
  changes: { field: string; label: string; before: unknown; after: unknown }[];
};
/** Camera values a shot may use (SPEC.md, Shots; the same enums as schema.json). */
export const FRAMINGS = ["extreme_wide", "wide", "medium", "medium_close", "close_up", "extreme_close_up", "insert"];
export const ANGLES = ["eye_level", "low", "high", "overhead", "dutch"];
export const MOVES = ["static", "pan", "tilt", "push_in", "pull_out", "dolly", "truck", "crane", "orbit", "handheld", "shake"];
export const EASES = ["none", "in", "out", "in_out"];
export const RENDERS = ["model", "engine", "reference"]; // reference: the pin video (COREPRODUC-732)
/** What Use draws: the frame, and for a `render: reference` shot its pin video too (base64; `raw`:
 * a raw H.264 stream the daemon or host wraps as an MP4). */
export type Drawn = string | { frame: string; video: string; raw: boolean };
/** Drawing shapes for a pan (wider than the frame) or a tilt (taller). */
export const CANVASES = ["21:9", "2:1", "9:16", "1:1"];
/** A pill's stripe when it has no color of its own (a pill keeps its character's color). */
export const SLOT_COLORS: Record<string, string> = { a: "#1c9fb8", b: "#e08a00", c: "#c2255c" };
/** The pin stripes of `vinci_olf.layout` (`STRIPES` of each of its `COLORS`, in order): the color a
 * character's pin wears, and its word in a prompt. */
export const PIN_STRIPES: [string, string][] = [
  ["#e3261f", "red"],
  ["#ffe600", "yellow"],
  ["#1fa84a", "green"],
  ["#1f5fe3", "blue"],
  ["#d81fb5", "magenta"],
  ["#ff7a00", "orange"],
  ["#9fe01f", "lime"],
  ["#ff5fa2", "pink"],
  ["#8a4b1d", "brown"],
  ["#7a1fd8", "purple"],
];

/** A character's pin stripes for the whole show, as `vinci_olf.layout.staging` gives them: the bible's
 * characters, sorted by ID, take the colors in turn. A shot gives another color only when an earlier
 * character of that shot has this one (its pills then say so).
 *
 * @returns The stripe color and its word, or undefined when `id` is not a character of the show.
 */
export function showStripe(show: OlfShow, id: string): [string, string] | undefined {
  const ids = (show.bible.character || []).map((entry) => entry.id).sort();
  const n = ids.indexOf(id);
  return n < 0 ? undefined : PIN_STRIPES[n % PIN_STRIPES.length];
}
/** Frames in one second of seconds+frames notation (`3+12` is 3.5 s), as in the engine. */
export const FRAMES = 24;
/** One render of a batch (`POST /olf/batch`): what, why, its price, and its takes or error. */
export type OlfBatchJob = {
  shot: string;
  kind: RenderKind | null;
  /** Keyframe variations to draw (the `keyframes` batch draws 2 per shot). */
  count?: number;
  why?: string;
  plan?: OlfPlan["plan"];
  total?: number;
  unpriced?: string[];
  own?: OlfOwnStep[];
  takes?: string[];
  error?: string;
};
export type OlfBatch = { mode: "stale" | "animate" | "keyframes"; jobs: OlfBatchJob[]; total: number; unpriced: string[]; own?: OlfOwnStep[]; takes: string[] };
export type OlfShotDetail = {
  resolved: OlfData;
  /** Which level set each field (`project`, `bible`, `season`, `episode`, `scene`, `shot`). */
  origins: {
    forms: Record<string, string>;
    outfits: Record<string, string>;
    /** Each camera field's origin: a level, or the camerawork template that fills it (`cam/tu-slow`). */
    camera_fields?: Record<string, string>;
  } & Record<string, unknown>;
  hashes: { keyframe: string; video: string | null; audio: string };
  prompts: { keyframe: string; video: string };
  references: { asset: string; file: string | null }[];
  plans: { video: OlfPlan; keyframe: OlfPlan; audio?: OlfPlan };
};
export type ShotState = "error" | "empty" | "fresh" | "stale";
/** The color of one clip: whole numbers from -100 to 100. A field that is not there is 0 (`vinci_olf.grade`). */
export type OlfGrade = { warmth?: number; brightness?: number; contrast?: number; saturation?: number };
/** One clip of the cut on the timeline (vinci_olf.cut.cut_view). */
export type OlfClip = {
  index: number;
  take: string;
  shot: string;
  kind: "keyframe" | "video";
  file: string | null;
  in: number;
  out: number;
  length: number;
  /** Seconds from the start of the episode; a fade starts 0.5 s before the clip before it ends. */
  start: number;
  transition: "cut" | "fade";
  audio: "own" | "separate";
  /** The shot's chosen dialogue take (`select.audio`), which plays when `audio` is `separate`. */
  dialogue_take: { take: string; file: string | null; length: number; status?: string; stale?: boolean | null } | null;
  /** The color grade, or null. An older host sends neither this nor `matrix`. */
  grade?: OlfGrade | null;
  /** The grade as the export applies it, or null: 3 rows (red, green, blue) of red, green, blue, offset, on sRGB values from 0 to 1. */
  matrix?: number[] | null;
  stale: boolean | null;
  missing: boolean;
  dialogue: { speaker?: string; line?: string; delivery?: string }[];
};
export type OlfCut = {
  episode: string;
  file: string;
  format: { resolution: string; fps: number };
  /** Names this state of the clips: `PATCH /olf/cut` with an old one answers 409. */
  revision?: string;
  /** Names the clips and the sounds together: a proposed film has the one that it saw (`vinci_olf.film`). */
  film?: string;
  /** After a change: what the director may have to look at, in sentences. */
  notes?: string[];
  clips: OlfClip[];
  duration: number;
  stale: number;
  missing: number;
  audio: OlfCueRow[];
  /** The daemon can sign exports with C2PA (c2pa-python is installed). */
  c2pa?: boolean;
  /** The files of the last exports, the film first; `old`: the episode changed after that. Unset on a website. */
  exports?: { file: string; at: string; old: boolean }[];
};
/** One music or SFX take of the episode's audio list, on the timeline (COREPRODUC-551). */
export type OlfCueRow = {
  index: number;
  take: string;
  cue: string;
  kind: string | null;
  label: string;
  file: string | null;
  start: number;
  length: number;
  volume: number;
  duck: boolean;
  stale: boolean | null;
  missing: boolean;
};
export type OlfExport = { files: string[]; duration: number; clips: number; subtitles: number };

export const BIBLE_KINDS: { id: BibleKind; label: string }[] = [
  { id: "character", label: "Characters" },
  { id: "location", label: "Locations" },
  { id: "prop", label: "Props" },
  { id: "voice", label: "Voices" },
  { id: "camerawork", label: "Camerawork" },
];

/** `season/01` with title `First Light` -> `Season 1 · First Light`; with the words of `show`, `Campaign 1 · First Light`. */
export function seasonLabel(season: OlfSeason, show?: Named): string {
  const number = Number(season.id.slice(season.id.indexOf("/") + 1)) || season.id;
  return [`${level(show, "season").one} ${number}`, season.title].filter(Boolean).join(" · ");
}

/** Episodes grouped for the navigator: each season in its own order, then episodes in no season. */
export function episodeGroups(show: OlfShow): { season: OlfSeason | null; episodes: OlfEpisode[] }[] {
  const byId = new Map(show.episodes.map((episode) => [episode.id, episode]));
  const groups = (show.seasons || []).map((season) => ({
    season,
    episodes: season.episodes.map((id) => byId.get(id)).filter((ep): ep is OlfEpisode => Boolean(ep)),
  }));
  const placed = new Set(groups.flatMap((group) => group.episodes.map((episode) => episode.id)));
  const rest = show.episodes.filter((episode) => !placed.has(episode.id));
  return [...groups, ...(rest.length ? [{ season: null, episodes: rest }] : [])].filter((group) => group.episodes.length);
}

const FRAMING_SHORT: Record<string, string> = {
  extreme_wide: "EWS",
  wide: "WS",
  medium: "MS",
  medium_close: "MCU",
  close_up: "CU",
  extreme_close_up: "ECU",
  insert: "INS",
};

/** Card label: `CU · 50mm`. */
export function framingShort(camera: OlfCamera | undefined): string {
  if (!camera) return "Shot";
  const framing = FRAMING_SHORT[camera.framing || ""] || words(camera.framing) || "Shot";
  return [framing, camera.lens].filter(Boolean).join(" · ");
}

/** An episode's shots in play order: scenes in their order, shots by number. */
export function episodeShots(episode: OlfEpisode | undefined): string[] {
  return (episode?.scenes || []).flatMap((scene) => scene.shots);
}

export function episodeOf(show: OlfShow, shotId: string): OlfEpisode | undefined {
  return show.episodes.find((episode) => episodeShots(episode).includes(shotId));
}

/** The shots before and after `shotId` in its episode. */
export function neighbors(episode: OlfEpisode | undefined, shotId: string): { prev?: string; next?: string } {
  const order = episodeShots(episode);
  const at = order.indexOf(shotId);
  return at < 0 ? {} : { prev: order[at - 1], next: order[at + 1] };
}

/** Seconds as `m:ss`: 52 -> `0:52`. */
export function runtimeText(total: number): string {
  const whole = Math.round(total);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** `4`, `4s`, `2.5` or seconds+frames (`3+12`: a frame is 1/24 s) as seconds. */
export function durationSeconds(value: number | string | undefined): number {
  const text = String(value ?? "");
  const parts = /^(\d+)\+(\d{1,2})$/.exec(text);
  return parts ? Number(parts[1]) + Number(parts[2]) / FRAMES : Number(text.replace(/s$/, "")) || 0;
}

/** A length as seconds+frames, the notation of storyboards, to the nearest frame: 3.5 -> `3+12`. */
export function frames(value: number | string | undefined): string {
  if (value === undefined || value === null || value === "") return "";
  const total = Math.round(durationSeconds(value) * FRAMES);
  return `${Math.floor(total / FRAMES)}+${String(total % FRAMES).padStart(2, "0")}`;
}

/** One row of the Camerawork menu: `Track up to the eyes · T.U. · Engine $0 · 3+00`. */
export function templateLabel(data: OlfData): string {
  const how = data.camera?.render === "engine" ? "Engine $0" : "Model";
  return [data.name || data.id, data.notation, how, data.timing?.default].filter(Boolean).join(" · ");
}

/**
 * The Camerawork menu of a shot: the show's own templates first, then the library by family. A
 * library template that the show has a copy of (its `source`) is listed one time, as the show's.
 */
export function cameraworkMenu(show: OlfShow, library: readonly OlfData[]): { label: string; rows: { value: string; label: string; data: OlfData }[] }[] {
  const mine = show.bible.camerawork || [];
  const copied = new Set(mine.map((entry) => String(entry.data.source || "").split("@")[0]));
  // `data`: the template itself, for the visual preset picker (its camera, name, intent).
  const groups = [{ label: "In this show", rows: mine.map((entry) => ({ value: entry.id, label: templateLabel(entry.data), data: entry.data })) }];
  for (const row of library) {
    if (copied.has(row.id)) continue;
    const label = `Library · ${words(row.family)}`;
    const group = groups.find((g) => g.label === label) || groups[groups.push({ label, rows: [] }) - 1];
    group.rows.push({ value: row.id, label: templateLabel(row), data: row });
  }
  return groups.filter((group) => group.rows.length);
}

/** The storyboard numbers: shots, shots with an approved keyframe, stale takes, runtime. */
export function episodeStats(
  show: OlfShow,
  episode: OlfEpisode | undefined,
): { shots: number; approved: number; stale: number; runtime: number } {
  const ids = episodeShots(episode);
  const approved = ids.filter((id) => takesOf(show, id, "keyframe").some((take) => take.status === "approved")).length;
  const runtime = ids.reduce((sum, id) => sum + durationSeconds(show.shots[id]?.duration), 0);
  return { shots: ids.length, approved, stale: countTakes(show, ids).stale, runtime };
}

/**
 * The take that a shot gives the film, as the engine picks it (`pick_take` in vinci_olf/cut.py): its approved video, the
 * chosen one first, else its approved keyframe, which plays as a still.
 */
export function filmTake(show: OlfShow, shotId: string): OlfTake | undefined {
  for (const kind of ["video", "keyframe"] as const) {
    const approved = takesOf(show, shotId, kind).filter((take) => take.status === "approved");
    const take = approved.find((one) => takeName(one.id) === show.shots[shotId]?.select?.[kind]) || approved[0];
    if (take) return take;
  }
  return undefined;
}

/**
 * True when a shot of the episode has an approved keyframe or video: what "Use approved takes"
 * needs (`cut.use_approved` refuses with "no approved takes yet" otherwise, COREPRODUC-650 shows-11).
 */
export function hasApprovedTakes(show: OlfShow, episode: OlfEpisode | undefined): boolean {
  return episodeShots(episode).some((id) => filmTake(show, id));
}

/** The keyframe a video renders from: only `select.keyframe` (keyframes first). */
export function chosenKeyframe(show: OlfShow, shotId: string): OlfTake | undefined {
  const name = show.shots[shotId]?.select?.keyframe;
  return name ? show.takes[`${shotId}/${name}`] : undefined;
}

/** Card footer: `kf1 · v1 approved`, `kf1 chosen`, `3 keyframes`, or `No takes yet`. */
export function takesSummary(show: OlfShow, shotId: string): string {
  const keyframe = chosenKeyframe(show, shotId);
  const picked = show.shots[shotId]?.select?.video;
  const videos = takesOf(show, shotId, "video");
  const video = videos.find((take) => takeName(take.id) === picked) || videos[0];
  if (keyframe && video) {
    return `${takeName(keyframe.id)} · ${takeName(video.id)}${video.status === "approved" ? " approved" : ""}`;
  }
  if (keyframe) return `${takeName(keyframe.id)} chosen`;
  const count = takesOf(show, shotId, "keyframe").length;
  return count ? `${count} ${count === 1 ? "keyframe" : "keyframes"}` : "No takes yet";
}

/** Where a value came from, for people: `episode` -> `from episode`; none -> `default`. */
export function levelLabel(level: unknown): string {
  return typeof level === "string" && level ? `from ${level}` : "default";
}

/** URL of a media file inside the open project (the daemon checks it stays inside). */
export function fileUrl(projectPath: string, rel: string): string {
  return `${OLF_API}/file?path=${encodeURIComponent(projectPath)}&rel=${encodeURIComponent(rel)}`;
}

/** URL of a bible file; its content hash makes a replaced image (same name) load again. */
export function mediaUrl(show: OlfShow, rel: string): string {
  const hash = show.hashes?.[rel];
  return fileUrl(show.path, rel) + (hash ? `&v=${hash}` : "");
}

/**
 * A shot's label without its episode: `e01/s02/sh010` -> `s02/sh010`. Shot numbers restart in each
 * scene, so the last part alone named two shots "sh010" in one episode's Shots table (2026-11-13
 * production crawl, COREPRODUC-642). The full IDs were always unique.
 */
export function shotLabel(id: string): string {
  return id.split("/").slice(1).join("/") || id;
}

/**
 * A shot's name for people: its `title`, else the first words of its description (the first clause,
 * cut at a word to about 28 characters with `…`, and no final full stop), else its file label.
 * `The cliff path at dusk. The white lighthouse…` -> `The cliff path at dusk`.
 *
 * Bugs fixed (found in real tests on 2026-12-28, 0 reports, COREPRODUC-1042): in every version, one
 * word before a comma was the whole name, so two shots with "Anju, Basheer and Dev …" were "Anju".
 * And before release, a name ended inside a bracket: "Nila speaks (softly".
 */
export function shotTitle(show: OlfShow, id: string): string {
  const shot = show.shots[id];
  const own = (shot?.title || "").replace(/\s+/g, " ").trim();
  if (own) return own;
  const words = (shot?.description || "").replace(/\s+/g, " ").trim();
  const whole = (text: string) => text.replace(/\s+\([^)]*$/, ""); // without half a bracket
  const clause = whole(words.split(/^\S+, /.test(words) ? /[.!?;:](?:\s|$)/ : /[.!?;:,](?:\s|$)/)[0].replace(/^["“]+|["”]+$/g, ""));
  if (!clause) return shotLabel(id);
  const cut = clause.length <= 28 ? clause : whole(clause.slice(0, 29).replace(/\s+\S*$/, "") || clause.slice(0, 28));
  return cut.replace(/[\s.,;:!?—–-]+$/, "") + (cut === clause ? "" : "…");
}

/** Last segment of a take ID: `e02/s03/sh014/kf1` -> `kf1`. */
export function takeName(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1);
}

function takeNumber(id: string): number {
  return Number(/\d+$/.exec(id)?.[0] || 0);
}

const KIND_ORDER: Record<string, number> = { keyframe: 0, video: 1, audio: 2 };

/** A shot's takes: keyframes, then videos, then audio; newest first in each kind. */
export function takesOf(show: OlfShow, shotId: string, kind?: OlfTake["kind"]): OlfTake[] {
  const rows = (show.shots[shotId]?.takes || []).map((id) => show.takes[id]).filter(Boolean);
  return rows
    .filter((take) => !kind || take.kind === kind)
    .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || takeNumber(b.id) - takeNumber(a.id));
}

/** The keyframe a shot shows: `select.keyframe`, else its newest keyframe. */
export function shownKeyframe(show: OlfShow, shotId: string): OlfTake | undefined {
  const picked = show.shots[shotId]?.select?.keyframe;
  const keyframes = takesOf(show, shotId, "keyframe");
  return keyframes.find((take) => takeName(take.id) === picked) || keyframes[0];
}

/**
 * The picture of a take in the director view: the first frame of a video, else `shownKeyframe` (the editor pages show
 * that one: it is the picked keyframe). Without `takeId`: the picked video of the shot. Bug fixed (first occurrence,
 * 2026-12-24 usage test, 0 reports, COREPRODUC-953): a new take with a new picture showed the old one, also approved.
 */
export function filmKeyframe(show: OlfShow, shotId: string, takeId = `${shotId}/${show.shots[shotId]?.select?.video}`): OlfTake | undefined {
  const take = show.takes[takeId];
  const own = take?.kind === "keyframe" ? take.id : take?.inputs?.first_frame;
  return takesOf(show, shotId, "keyframe").find((one) => one.id === own) || shownKeyframe(show, shotId);
}

/**
 * The stale takes of a shot that ask for a new one, newest first in each kind (keyframe, video, dialogue). A kind asks for
 * nothing when its newest take or its chosen one is fresh and not rejected; a stale draft is not its newest take, because
 * nobody decided for it (`reviewState`). The director view also leaves out what its grid does not count: a rejected take,
 * and a keyframe that no page of it shows (`showsKeyframe`).
 *
 * Bug fixed (since 2026-11-09, 2 of 2 shots in the test of v0.5.0, 0 reports, COREPRODUC-983): each old take counted, so
 * the editor said "Stale" for good, also after a new keyframe and a new video were approved.
 */
export function staleTakes(show: OlfShow, shotId: string): OlfTake[] {
  const select = show.shots[shotId]?.select;
  const good = (kind: OlfTake["kind"]) =>
    takesOf(show, shotId, kind)
      .filter((take) => (take.stale ? take.status === "approved" : take.status !== "rejected"))
      .some((take, index) => !take.stale && (!index || takeName(take.id) === select?.[kind]));
  const left = (take: OlfTake) => directOn() && (take.status === "rejected" || (take.kind === "keyframe" && !showsKeyframe(show, shotId)));
  return takesOf(show, shotId).filter((take) => take.stale && !good(take.kind) && !left(take));
}

/** Card state: error (cannot resolve), empty (no takes), stale (a take asks for a new one: `staleTakes`), fresh. */
export function shotState(show: OlfShow, shotId: string): ShotState {
  const shot = show.shots[shotId];
  if (!shot || shot.error) return "error";
  if (!takesOf(show, shotId).length) return "empty";
  return staleTakes(show, shotId).length ? "stale" : "fresh";
}

/** Counts for a header line: shots, takes and the stale takes that ask for a new one. */
export function countTakes(show: OlfShow, shotIds: readonly string[]): { shots: number; takes: number; stale: number } {
  const count = (takes: typeof staleTakes) => shotIds.flatMap((id) => takes(show, id)).length;
  return { shots: shotIds.length, takes: count(takesOf), stale: count(staleTakes) };
}

export function issueCounts(issues: readonly OlfIssue[]): { errors: number; warnings: number } {
  const errors = issues.filter((issue) => issue.level === "error").length;
  return { errors, warnings: issues.length - errors };
}

/** The show only hears this person: no shot has them in its picture, so they need none of their own (COREPRODUC-1047). */
export const onlyHeard = (entry: OlfEntry): boolean => !entry.used_in.length && Boolean(entry.heard_in?.length);

/** The characters with no picture that the shots wait for: the ones in a shot, and each one that the plan of a draft names. */
export function undrawn(show: OlfShow): OlfEntry[] {
  return show.bible.character.filter((row) => row.draw === "new" && (row.used_in.length || (show.start && !onlyHeard(row))));
}

/** The engine's words for a character of a shot with no picture (`validate.NO_PICTURE`). */
const NO_PICTURE = "a character needs a sheet or another reference image";

/** The errors to tell the person. A character with no picture (`undrawn`) is no fault where it is drawn: in World of the local Studio, and by the agent of a draft (COREPRODUC-1013). */
export function openErrors(show: OlfShow): number {
  return show.issues.filter((issue) => issue.level === "error" && !((show.start || directOn()) && issue.message === NO_PICTURE)).length;
}

/**
 * The errors that no entry of the world has on its page (COREPRODUC-1024): a scene file that does not read, a lost take.
 * A lost picture, an entry that Vinci cannot read (and each error that comes from it) and a character with no picture
 * have a place there (`faults`, `draw`).
 */
export function looseErrors(show: OlfShow): OlfIssue[] {
  const placed = (show.faults || []).flatMap((fault) => [fault.file, fault.entry]);
  return show.issues.filter((issue) => issue.level === "error" && issue.message !== NO_PICTURE && !placed.some((one) => `${issue.where} ${issue.message}`.includes(one)));
}

/** The text with a capital as its first letter: none in Georgian (`capital` in `vinci_olf/names.py`). */
const capital = (text: string): string => (/^\p{Script=Georgian}/u.test(text) ? text : text.slice(0, 1).toUpperCase() + text.slice(1));

/** `close_up` -> `Close up`. */
export function words(value: string | undefined): string {
  return capital(String(value || "").replace(/_/g, " "));
}

/** The jobs of a batch that can run (the others carry the engine's reason). */
export function readyJobs(batch: OlfBatch | null | undefined): OlfBatchJob[] {
  return (batch?.jobs || []).filter((job) => !job.error);
}

/**
 * The two batches of an episode for the director's grid: each render is on one button only, and its result is on a page
 * of the director.
 *
 * Returns:
 *   `stale` without the keyframe of a shot whose page shows only videos (`showsKeyframe`), and `animate` without the
 *   videos that `stale` renders too (an approved keyframe whose old video is stale).
 */
export function gridBatches<T extends { stale: OlfBatch; animate: OlfBatch }>(show: OlfShow, batches: T): T {
  const only = (batch: OlfBatch, keep: (job: OlfBatchJob) => boolean): OlfBatch => {
    const jobs = batch.jobs.filter(keep);
    return { ...batch, jobs, total: jobs.reduce((sum, job) => sum + (job.total || 0), 0), unpriced: [...new Set(jobs.flatMap((job) => job.unpriced || []))], own: jobs.flatMap((job) => job.own || []) };
  };
  const stale = only(batches.stale, (job) => job.kind !== "keyframe" || showsKeyframe(show, job.shot));
  const again = new Set(readyJobs(stale).map((job) => `${job.shot} ${job.kind}`));
  return { ...batches, stale, animate: only(batches.animate, (job) => !again.has(`${job.shot} ${job.kind}`)) };
}

/** `kf1`, `kf1 and kf2`, `kf1, kf2 and kf3`. */
export function andList(items: readonly string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items[0] || "";
}

/** The question before a paid render: `Spend $0.42 on 2 renders? openai:img has no flat price.` */
export function spendText(total: number | undefined, unpriced: readonly string[] | undefined, what: string, own?: readonly OlfOwnStep[]): string {
  const extra = unpriced?.length ? ` ${unpriced.join(", ")} ${unpriced.length === 1 ? "has" : "have"} no flat price.` : "";
  return `Spend ${costText(total, own)} on ${what}?${extra}`;
}

/** True for a price in another unit than the page's own (a person's own account on a host). */
function ownUnit(currency: string | undefined): currency is string {
  const c = (currency || "").toLowerCase();
  return Boolean(c) && c !== "plan" && c !== "credits" && (showsInCredits() || c.endsWith("credits"));
}

/** A price in its own unit: `$0.040` (USD) or `4 Higgsfield credits`. */
function unitPrice(amount: number, currency: string): string {
  const n = Number(amount || 0);
  if (currency.toUpperCase() === "USD") return n === 0 ? "$0" : `$${n.toFixed(3)}`;
  return `${Number(n.toFixed(2))} ${currency.replace(/\s*credits$/i, "")} ${n === 1 ? "credit" : "credits"}`;
}

/** Own-account prices summed per unit: `4 Higgsfield credits on your account`, `$0.040 on your key`. */
export function ownParts(own: readonly OlfOwnStep[] | undefined): string[] {
  const sums = new Map<string, number>();
  for (const row of own || []) sums.set(row.currency, (sums.get(row.currency) || 0) + Number(row.amount || 0));
  return [...sums].map(([currency, n]) => `${unitPrice(n, currency)} on your ${currency.toUpperCase() === "USD" ? "key" : "account"}`);
}

/**
 * A plan's cost: the Vinci price, plus what the person's own accounts pay (COREPRODUC-615). A plan
 * only on own accounts shows only their part: `4 Higgsfield credits on your account`.
 */
export function costText(total: number | undefined, own?: readonly OlfOwnStep[]): string {
  const parts = ownParts(own);
  return [...(total || !parts.length ? [price(total)] : []), ...parts].join(" + ");
}

/** A model menu row: the name, the host brand unless the name says it, and the price ("your plan" for an agent CLI, its own unit for an own account). */
export function choiceLabel(row: OlfChoice): string {
  const cost = row.currency === "PLAN" ? "your plan" : row.unpriced ? "price varies" : ownUnit(row.currency) ? unitPrice(row.amount, row.currency) : price(row.amount);
  const brand = row.brand && !row.name.toLowerCase().includes(row.brand.toLowerCase()) ? ` · ${row.brand}` : "";
  return `${row.name}${brand} · ${cost}`;
}

/** True when a choice runs on the person's own account (its price is not in the page's unit). */
export function isOwnChoice(row: OlfChoice | undefined): boolean {
  return ownUnit(row?.currency);
}

/** The menu's first row, routing's own pick: `Auto · GPT-6 Luna` (the ID when it is not a choice). */
export function autoLabel(model: string | undefined, choices: readonly OlfChoice[] | undefined): string {
  return model ? `Auto · ${choices?.find((row) => row.id === model)?.name || model}` : "Auto";
}

/**
 * The question before a text step: its price, or for an agent CLI, whose sign-in it bills. A CLI
 * that keeps its tools gets a warning: a script can carry instructions for the agent.
 */
export function textStepQuestion(plan: OlfPlan, choices: readonly OlfChoice[], what: string): string {
  const id = plan.plan?.[0]?.model || "a text model";
  const cli = choices.find((row) => row.id === id && row.currency === "PLAN");
  if (!cli) return spendText(plan.total, plan.unpriced, `${what} from ${id}`);
  const tools = cli.tools ? " It can use its own tools, such as reading your files: use it only with scripts you trust." : "";
  return `Write ${what} with ${cli.name}? It runs on your own ${cli.name} sign-in and bills that account. Vinci adds no charge.${tools}`;
}

/** What a card says while it renders. */
export function busyText(kind: string | undefined): string {
  return kind === "video" ? "Rendering video…" : kind === "audio" ? "Speaking dialogue…" : "Drawing keyframe…";
}

export function price(amount: number | undefined): string {
  const value = Number(amount || 0);
  if (showsInCredits()) return `${Number(value.toFixed(2))} ${value === 1 ? "credit" : "credits"}`;
  if (value === 0) return "$0";
  // A short spoken line costs less than a cent (priced by its characters, COREPRODUC-603).
  return value < 0.01 ? "$" + value.toFixed(5).replace(/0+$/, "") : `$${value.toFixed(2)}`;
}

/** Words before a name that are no name. `BEFORE` in `vinci_olf/names.py` is the same list (a test compares them). */
export const BEFORE = new Set(
  ("a an the miss sir old young little el la los las le les un una une der die das ein eine il lo " +
    "herr frau г-н г-жа д-р श्रीमती सुश्री د أ م أ-د מר גב פרופ ד-ר עו-ד " +
    // Dr., Prof., Mrs. and the like, with no point (`TITLES` there).
    "dr mr mrs ms prof sr sra srta dra profa st mt lt sgt capt dott avv hr fr str dhr mevr drs mme mlle inż mgr ks św ul sv doç öğr uzm sn ts ths gs pgs bs tp bpk sdr " +
    "проф др доц акад инж св гр тов зам ул просп наб пл пер вул κα κος κοσ δρ αγ λεωφ οδ डॉ डा प्रो श्री पं मि कु सौ स्व ডা প্রো মি মো শ্রী ਡਾ ਪ੍ਰੋ ਸ਼੍ਰੀ ડૉ ડો પ્રો શ્રી பேரா திரு డా " +
    "ప్రొ శ్రీ ಡಾ ಪ್ರೊ ಶ್ರೀ ഡോ പ്രൊഫ ശ്രീ ดร นพ พญ ผอ").split(" "),
);
/** A first word that is no name without the next one (`WITH_NEXT` there): 이 형사, أم سالم. */
const WITH_NEXT = /^(?:[\uac00-\ud7af]|أم|ام|أبو|ابو|عبد)$/u;

/** What a person is called by, for a label: `Mira` for Mira Sol, `Ahuja` for Dr. Ahuja, `Young` for Mr. Young, `Mother` for Tom's mother, `이 형사` as it is. */
export function firstName(name: string): string {
  const parts = name.trim().split(/\s+/);
  const bare = (part: string) => part.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  const at = parts.findIndex((part) => !BEFORE.has(bare(part)) && !/^\p{L}{2,}\.$/u.test(part) && !/['’]s$/i.test(part)); // Gen. Petrov, Tom's mother
  return capital(at < 0 ? parts[parts.length - 1] : parts.slice(at, at + (WITH_NEXT.test(parts[at]) ? 2 : 1)).join(" "));
}

/**
 * Display name of a bible entry: its `name`, else its ID slug (`prop/brass-key` -> `Brass key`).
 * A voice without a name is named after its slug, as in the design (`voice/mira` -> `Mira's voice`).
 */
export function entryName(entry: OlfEntry | undefined, id = entry?.id || ""): string {
  if (entry?.data.name) return String(entry.data.name);
  const slug = words(id.slice(id.lastIndexOf("/") + 1).replace(/-/g, " ")); // also for one that the show lost or cannot read
  return id.startsWith("voice/") ? `${slug}'s voice` : slug;
}

/**
 * Spoken lines with their speakers: `Mira: “…”`, and `Ira, off screen: “…”` for a voice from outside the picture
 * (COREPRODUC-1047). `inPicture`: who the picture shows.
 */
export function spokenLines(show: OlfShow, rows: OlfShot["dialogue"], inPicture: readonly string[]): string[] {
  return (rows || []).map((row) => `${entryName(findEntry(show, row.speaker), row.speaker)}${!inPicture.includes(row.speaker) ? ", off screen" : ""}: “${row.line}”`);
}

/** Who is in the picture of a shot. */
export const shownIn = (show: OlfShow, shot: string): string[] => show.bible.character.filter((row) => row.used_in.includes(shot)).map((row) => row.id);

export function findEntry(show: OlfShow, id: string | undefined): OlfEntry | undefined {
  if (!id) return undefined;
  for (const kind of BIBLE_KINDS) {
    const hit = show.bible[kind.id]?.find((entry) => entry.id === id);
    if (hit) return hit;
  }
  return undefined;
}

/** A character's sheets: the primary `sheet` first, then each of `sheets`, with its project file. */
export function sheetsOf(entry: OlfEntry): { image: string; file?: string }[] {
  const extra = Array.isArray(entry.data.sheets) ? entry.data.sheets : [];
  return [entry.data.sheet, ...extra]
    .filter((image): image is string => typeof image === "string" && !!image)
    .map((image) => ({ image, file: entry.files[image] }));
}

/** A script as scenes and shots (`POST /olf/script/preview`), before anything is written. */
export type OlfScriptShot = {
  description: string;
  duration: string;
  camera: OlfCamera;
  dialogue?: OlfShot["dialogue"];
};
export type OlfScriptPreview = {
  scenes: { heading: string; location: string | null; variant: string | null; characters: string[]; script: string; shots: OlfScriptShot[] }[];
  characters: { name: string; id: string; new: boolean }[];
  locations: { name: string; id: string; new: boolean }[];
  shots: number;
  runtime: number;
  /** One keyframe on the routed model (New show: "2 keyframe options per shot · est."). */
  keyframe?: { model: string; amount: number; currency?: string; unpriced: boolean } | null;
};
/** A text-model step (`/olf/draft`, `/olf/script/model`): the plan, then the model's text. */
/** A text step's answer; `prompt` is the whole prompt when the step was only copied (`copy: true`). */
export type OlfTextStep = OlfPlan & { text: string | null; preview?: OlfScriptPreview; prompt?: string };
export const KEYFRAME_OPTIONS = 2; // keyframes a new show draws per shot (vinci_olf.batch)

/** `2 scenes · 1 character found`, under the script box. */
export function scriptFound(view: OlfScriptPreview | null | undefined): string {
  const scenes = view?.scenes.length || 0;
  const cast = view?.characters.length || 0;
  if (!scenes) return "No scenes yet";
  return `${scenes} ${scenes === 1 ? "scene" : "scenes"} · ${cast} ${cast === 1 ? "character" : "characters"} found`;
}

/** `2 keyframe options per shot · est. $0.84`; a model with no flat price says so instead. */
export function keyframeEstimate(view: OlfScriptPreview | null | undefined): { text: string; total: number; unpriced: boolean; own: OlfOwnStep[] } {
  const head = `${KEYFRAME_OPTIONS} keyframe options per shot`;
  const kf = view?.keyframe;
  if (!view?.shots || !kf) return { text: head, total: 0, unpriced: false, own: [] };
  const sum = kf.amount * KEYFRAME_OPTIONS * view.shots;
  // On the person's own key (COREPRODUC-615) the keyframes cost 0 credits; the key pays the sum.
  const own = ownUnit(kf.currency) ? [{ amount: sum, currency: kf.currency }] : [];
  const total = own.length ? 0 : sum;
  return { text: `${head} · ${kf.unpriced ? `${kf.model} has no flat price` : `est. ${costText(total, own)}`}`, total, unpriced: kf.unpriced, own };
}

/** What a script adds to the bible, as the design's notice says it. A new character needs a sheet. */
export function newEntries(view: OlfScriptPreview | null | undefined): { places: string[]; people: string[]; notes: string[] } {
  const places = (view?.locations || []).filter((row) => row.new).map((row) => row.name);
  const people = (view?.characters || []).filter((row) => row.new).map((row) => row.name);
  const one = (list: string[], a: string, many: string) => (list.length === 1 ? a : many);
  const notes = [
    places.length
      ? `New ${one(places, "location", "locations")} found: ${andList(places)}. We will add ${one(places, "it", "them")} to the bible with a text description. You can upload reference images later.`
      : "",
    people.length
      ? `New ${one(people, "character", "characters")} found: ${andList(people)}. We will add ${one(people, "it", "them")} to the bible. Add a sheet for each in the bible: render stays off until then.`
      : "",
  ].filter(Boolean);
  return { places, people, notes };
}

/** Recent show folders from localStorage (newest first). Bad values give an empty list. */
export function parseRecent(raw: string | null | undefined): string[] {
  try {
    const rows = JSON.parse(raw || "[]");
    return Array.isArray(rows) ? rows.filter((row) => typeof row === "string" && row.trim()).slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function pushRecent(rows: readonly string[], path: string): string[] {
  return [path, ...rows.filter((row) => row !== path)].slice(0, RECENT_LIMIT);
}

/** Last folder name of a path, for a recent-shows row. */
export function folderName(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** When a show changed, for its card: `Just now`, `5 min ago`, `2 h ago`, `Yesterday`, `3 days ago`, then `Nov 2`.
 *
 * Args:
 *   iso: `updated_at` from `GET /olf/shows`; an empty or bad value gives "".
 *   now: the clock (a test passes its own).
 */
export function updatedText(iso: string | null | undefined, now = new Date()): string {
  const at = new Date(iso || "");
  if (!iso || Number.isNaN(at.getTime())) return "";
  const min = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ago`;
  if (min < 48 * 60) return "Yesterday";
  if (min < 7 * 24 * 60) return `${Math.floor(min / (24 * 60))} days ago`;
  const year = at.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric", year });
}

/** The frame of the cards of a show, or of one of its episodes (`data-frame`): a tall or square one; undefined: wide. */
export function cardFrame(show: Pick<OlfShow, "frame">, episode?: Pick<OlfEpisode, "frame">): string | undefined {
  const frame = episode?.frame || show.frame || "";
  return ["9:16", "1:1"].includes(frame) ? frame : undefined;
}

/** The facts of a show's card: `2 seasons · 5 episodes · Yesterday`, `5 films · Yesterday`, `12 scenes · Yesterday`, `12 shots · 5 min ago`, or `Plan · Just now` for a draft. */
export function showFacts(row: OlfShowRow): string {
  const { seasons = 0, episodes = 0, shots = 0, scenes = 0 } = row;
  const n = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
  const size = row.start ? "Plan" : row.episodes === undefined ? "" : seasons > 1 ? `${counted(row, "season", seasons)} · ${counted(row, "episode", episodes)}` : episodes > 1 ? counted(row, "episode", episodes) : scenes > 1 ? n(scenes, "scene") : n(shots, "shot");
  return [size, updatedText(row.updated_at)].filter(Boolean).join(" · ");
}

/** The cards that match a search: by title, and by folder name for a show in a folder (a host's `show:<id>` has none). */
export function matchShows<T extends { path: string; title: string }>(rows: readonly T[], query: string): T[] {
  const words = query.trim().toLowerCase();
  if (!words) return [...rows];
  return rows.filter((row) =>
    `${row.title} ${row.path.startsWith("show:") ? "" : folderName(row.path)}`.toLowerCase().includes(words),
  );
}

/** Short hash for display: `sha256:ae3b54…68bc0578`. */
export function shortHash(hash: string | null | undefined): string {
  if (!hash) return "";
  const [algo, hex] = hash.includes(":") ? hash.split(":", 2) : ["", hash];
  return `${algo ? algo + ":" : ""}${hex.slice(0, 8)}…${hex.slice(-8)}`;
}

/** Time on the timeline: 21.43 -> `0:21.4`. */
export function clockText(seconds: number): string {
  const tenths = Math.max(0, Math.round(seconds * 10));
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

/** The time of a playhead with its frame, as `minutes:seconds:frame`: 1.5 s at 24 fps is `00:01:12`. */
export function frameClock(seconds: number, fps: number): string {
  const frames = Math.max(0, Math.floor(seconds * fps + 1e-6));
  const whole = Math.floor(frames / fps + 1e-6);
  return [Math.floor(whole / 60), whole % 60, Math.floor(frames - whole * fps + 1e-6)].map((part) => String(part).padStart(2, "0")).join(":");
}

/** The clip under the playhead (inside a fade the later clip wins), and the second inside its take. */
export function clipAt(cut: OlfCut, seconds: number): { clip: OlfClip; offset: number } | null {
  const clip = [...cut.clips].reverse().find((row) => seconds >= row.start) || cut.clips[0];
  return clip ? { clip, offset: clip.in + Math.min(Math.max(seconds - clip.start, 0), clip.length) } : null;
}

/**
 * The video files the Cut preview loads before the playhead reaches them: the next `count` video
 * clips after the clip under the playhead, without its own file. A clip that starts cold made the
 * playhead run on while the picture stood still (COREPRODUC-680).
 */
export function upcomingVideos(cut: OlfCut, seconds: number, count = 2): string[] {
  const here = clipAt(cut, seconds)?.clip;
  const files = cut.clips
    .slice(here ? cut.clips.indexOf(here) + 1 : 0)
    .filter((clip) => clip.kind === "video" && clip.file && !clip.missing && clip.file !== here?.file) // a missing file is never asked for
    .map((clip) => clip.file as string);
  return [...new Set(files)].slice(0, count);
}

export const FADE = 0.5; // seconds a fade overlaps the clip before it (vinci_olf.cut.FADE)

/** The first second in the cut that shows only this clip (after its fade in). */
export function clipStart(clip: OlfClip): number {
  return clip.start + (clip.transition === "fade" ? FADE : 0);
}

/**
 * The fade under the playhead: the clip before, the clip that fades in, each with its offset
 * in its take, and how far the fade is (`mix`, 0 to 1). `null` outside a fade.
 */
export function fadeAt(
  cut: OlfCut,
  seconds: number,
): { from: { clip: OlfClip; offset: number }; to: { clip: OlfClip; offset: number }; mix: number } | null {
  const index = cut.clips.findIndex(
    (clip, i) => i > 0 && clip.transition === "fade" && seconds >= clip.start && seconds < clip.start + FADE,
  );
  if (index < 1) return null;
  const to = cut.clips[index];
  const from = cut.clips[index - 1];
  return {
    from: { clip: from, offset: from.in + Math.min(seconds - from.start, from.length) },
    to: { clip: to, offset: to.in + (seconds - to.start) },
    mix: Math.min(Math.max((seconds - to.start) / FADE, 0), 1),
  };
}

/**
 * Ruler marks: every 1, 2, 5, 10, 15, 30 or 60 s (at most about eight), then the end.
 *
 * Args:
 *   duration: The cut's length in seconds.
 *   room: The ruler's width in px; the mark before the end drops when its label would touch the end's.
 */
export function timelineTicks(duration: number, room = Infinity): number[] {
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300].find((size) => duration / size <= (room < Infinity ? Math.max(8, room / 160) : 8)) || 600; // a longer ruler has more labels
  const marks: number[] = [];
  for (let at = 0; at < duration - step * 0.4; at += step) marks.push(at);
  // On a narrow ruler (`room` px), the mark before the end drops only when its label would touch the end's.
  const last = marks[marks.length - 1];
  if (marks.length > 1 && ((duration - last) / (duration || 1)) * room < 44) marks.pop();
  return [...marks, Math.round(duration * 10) / 10];
}

/** Dialogue block words, as in the design: `a1 · Mira Sol` (the take, who speaks, then `stale`). */
export function dialogueLabel(show: OlfShow, clip: OlfClip): string {
  const speakers = [...new Set(clip.dialogue.map((line) => line.speaker).filter(Boolean))] as string[];
  const names = speakers.map((id) => entryName(findEntry(show, id), id));
  const take = clip.dialogue_take;
  return [take ? takeName(take.take) : "no dialogue take", ...names, take?.stale ? "stale" : null].filter(Boolean).join(" · ");
}

/** Clips that play separate dialogue, but whose shot has no chosen dialogue take with a file. */
export function silentClips(cut: OlfCut): OlfClip[] {
  return cut.clips.filter((clip) => clip.audio === "separate" && !clip.dialogue_take?.file);
}

/** Timeline block words, as in the design: `s03/sh014` over `v1 · stale`, `kf only` or `fade`. */
export function clipLabel(clip: OlfClip): { shot: string; take: string } {
  const take = clip.kind === "keyframe" ? "kf only" : takeName(clip.take);
  const marks = [take, clip.transition === "fade" ? "fade" : null, clip.missing ? "missing" : clip.stale ? "stale" : null];
  return { shot: shotLabel(clip.shot), take: marks.filter(Boolean).join(" · ") };
}

/** The subtitle showing at a time: each dialogue line gets an equal share of its clip (as in export). */
export function cueAt(cut: OlfCut, seconds: number): string {
  for (const clip of cut.clips) {
    const lines = clip.dialogue.map((row) => row.line).filter((line): line is string => Boolean(line));
    if (!lines.length || seconds < clip.start || seconds >= clip.start + clip.length) continue;
    return lines[Math.min(lines.length - 1, Math.floor(((seconds - clip.start) / clip.length) * lines.length))];
  }
  return "";
}

/** Where the Shows page is. Storyboard and Shots are the old views of an episode, on a website only (`directOn`). */
export type ShowRoute =
  | { view: "storyboard" | "shots" | "cut"; episode: string }
  /** The shot editor, on a website only (`shotRoute`). */
  | { view: "shot"; shot: string }
  | { view: "bible"; entry: string }
  | { view: "issues" }
  /**
   * Director review (flag-gated): the episode grid (`at` ""), its full cut ("cut"), one shot (its ID), or a
   * review thread on its own page ("thread": it is in no episode, so its address names none), or the show's
   * world ("world", COREPRODUC-1024).
   */
  | { view: "direct"; episode: string; at: string; /** The scene of a movie whose shots are on the screen (`e01/s04`, COREPRODUC-1013); unset: all of them, and the grid of its scenes. */ scene?: string; /** The entry of the world on screen (`char/mira`, `style`). */ entry?: string; /** Pressed on a shot or an entry: Back returns there. */ into?: true; /** On a phone: the conversation, in the place of the pictures. */ talk?: true; /** The 3D stage of the shot, in the place of its page (COREPRODUC-1012). */ stage?: true; /** The review thread to open there (a link from Activity). */ thread?: string }
  /** The grid of a show's seasons (flag-gated, as `direct`): `direct` with no episode opens it for a show of two or more seasons. */
  | { view: "seasons" }
  /** The grid of one season's episodes (its ID, `season/01`); "" lists the episodes in no season. */
  | { view: "season"; season: string };

/** The page of a shot: the director's, or the shot editor on a website (`directOn`). */
export function shotRoute(shot: string): ShowRoute {
  return directOn() ? { view: "direct", episode: shot.split("/")[0], at: shot } : { view: "shot", shot };
}

/** In the place of a thread's ID: the page where the person writes the first note of a thread about the whole show (COREPRODUC-1021). */
export const NEW_THREAD = "new";

/**
 * The page of a thread. A thread is in no episode, so its address names none; one that brings a film, a scene or a shot to
 * its end (`of`) has that in its panel.
 */
export function threadRoute(thread: string, of: readonly string[] = []): Extract<ShowRoute, { view: "direct" }> {
  // The one film, scene or shot that has all its parts.
  const [film, scene, shot] = [1, 2, 3].map((depth) => {
    const parts = new Set(of.map((id) => id.split("/").slice(0, depth).join("/")));
    const [one] = parts;
    return parts.size === 1 && /^e\d/.test(one) && one.split("/").length === depth ? one : "";
  });
  if (!film) return { view: "direct", episode: "", at: "thread", thread };
  return { view: "direct", episode: film, at: shot, ...(scene && !shot ? { scene } : {}), thread };
}

/** The thread in the middle of the page of a route; "" for a page with none, and for a new one that is not sent yet. */
export const talkOf = (route: ShowRoute): string => (route.view === "direct" && route.thread && route.thread !== NEW_THREAD ? route.thread : "");

/**
 * A place of the show with the talk of the page that is open now: the panel goes there, and the talk stays
 * (COREPRODUC-1060). A route that names its own thread keeps it. The grids of the seasons and the episodes are the first
 * page of the project. The field of a new talk stays beside the project; beside a shot, the film or World the person
 * writes about that place, so those pages have a field of their own.
 */
export function withTalk(route: ShowRoute, from: ShowRoute): ShowRoute {
  const thread = (from.view === "direct" && from.thread) || "";
  if (!thread) return route;
  if (route.view === "seasons" || route.view === "season") return threadRoute(thread);
  return route.view !== "direct" || route.thread || (thread === NEW_THREAD && route.at) ? route : { ...route, thread };
}

/**
 * A link of an agent to a place of this show (`#shows/1789f090/direct/e01/s01/sh040`), with the talk that has it: the panel
 * goes there, and the talk stays. A link to another show, and one that names its own talk, stay as they are.
 * `#show/e01/cut` and `#show/world/char/mira` are places of this show: an agent does not know its key. `#show/exports/…` is a
 * file of an export: its address saves it.
 */
export function linkWithTalk(link: string, { path, title }: Pick<OlfShow, "path" | "title">, thread: string): string {
  const own = /^#show\/(.+)$/.exec(link)?.[1];
  if (own?.startsWith("exports/")) return fileUrl(path, own);
  if (own === "share") return `${OLF_API}/share?path=${encodeURIComponent(path)}`;
  const [, slug = "", part = ""] = own ? ["", showKey(path), own.startsWith("world") ? own : `direct/${own}`] : /^#shows\/([^/]+)\/(.+)$/.exec(link) || [];
  const route = slugKey(slug) === showKey(path) ? partRoute(part) : null;
  // The address as the page writes it: a second press on the same link is no step in the history.
  return route ? `#shows/${showSlug(path, title || folderName(path))}/${routePart(withTalk(route, threadRoute(thread)))}` : link;
}

/** The page of an episode's shots: the director's grid, or its Storyboard on a website (`directOn`). */
export function episodeRoute(episode: string): ShowRoute {
  return directOn() ? { view: "direct", episode, at: "" } : { view: "storyboard", episode };
}

/**
 * The 8 characters that pick a show out in a URL: a host's show id (`show:<id>`), else a hash of the
 * local folder path (FNV-1a, hex), so the title part can change without breaking a link (COREPRODUC-698).
 */
export function showKey(path: string): string {
  if (path.startsWith("show:")) return path.slice(5, 13);
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i += 1) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193) >>> 0; // each UTF-16 unit
  return hash.toString(16).padStart(8, "0");
}

/** A show's slug in the URL: its title, then its key: `Lamp Oil` → `lamp-oil-b1b8cc8b`. */
export function showSlug(path: string, title: string): string {
  const words = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `${words ? words.replace(/-+$/, "") + "-" : ""}${showKey(path)}`;
}

/** The key at the end of a slug (`lamp-oil-b1b8cc8b` → `b1b8cc8b`); the title part is ignored. */
export function slugKey(slug: string): string {
  return slug.slice(-8);
}

/** A Shows place as the URL says it: `cut/e01`, `shot/e01/s03/sh010`, `bible/char/ada`, `issues`. */
export function routePart(route: ShowRoute): string {
  if (route.view === "shot") return `shot/${route.shot}`;
  if (route.view === "bible") return `bible/${route.entry}`;
  if (route.view === "issues" || route.view === "seasons") return route.view;
  if (route.view === "season") return route.season || "season"; // a season ID starts with `season/`
  if (route.view === "direct" && route.at === "thread") return `direct/thread/${route.thread}`;
  if (route.view === "direct" && route.at === "world") return ["world", route.entry, route.talk && "talk", route.thread].filter(Boolean).join("/");
  // A shot ID starts with its episode, so `direct/e01/s01/sh010` names the episode and the shot.
  if (route.view === "direct" && route.scene) return ["direct", route.scene, route.thread].filter(Boolean).join("/");
  if (route.view === "direct") return ["direct", ...(route.at.includes("/") ? [route.at] : [route.episode, route.at]), route.stage && "stage", route.thread].filter(Boolean).join("/");
  return `${route.view}/${route.episode}`;
}

/** The Shows place a URL part names, or null for a part this page does not know. */
export function partRoute(part: string): ShowRoute | null {
  const [view, ...rest] = part.split("/");
  const arg = rest.join("/");
  if (view === "issues" || view === "seasons") return { view };
  if (view === "season") return { view, season: arg ? `season/${arg}` : "" };
  // `direct` alone: the page picks the active or first episode.
  // A place the show may not have (`direct/e01/zzz`) stays in the route, so the page can say it is unknown.
  if (view === "direct") {
    const thread = /^th-[0-9a-f]{12}$/.test(rest[rest.length - 1] || "") ? rest.pop() : undefined; // `direct/e01/cut/th-3f9a1c2b7d10`
    if (rest.join("/") === `thread/${NEW_THREAD}`) return threadRoute(NEW_THREAD);
    if (rest.length === 2 && rest[1] === NEW_THREAD) return { view, episode: rest[0], at: "", thread: NEW_THREAD }; // `direct/e01/new`
    if (rest[0] === "thread") return { view, episode: "", at: thread ? "thread" : "", ...(thread ? { thread } : {}) }; // `direct/thread/th-3f9a1c2b7d10`
    if (rest.length === 2 && /^s\d+$/.test(rest[1])) return { view, episode: rest[0], at: "", scene: rest.join("/"), ...(thread ? { thread } : {}) }; // `direct/e01/s04`
    const stage = rest.length > 3 && rest[rest.length - 1] === "stage" && Boolean(rest.pop()); // `direct/e01/s01/sh010/stage`
    return { view, episode: rest[0] || "", at: rest.length > 2 ? rest.join("/") : rest[1] || "", ...(stage ? { stage } : {}), ...(thread ? { thread } : {}) };
  }
  // `world`, `world/char/mira`, `world/char/mira/talk`, each with the thread to open there.
  if (view === "world") {
    const thread = /^th-[0-9a-f]{12}$/.test(rest.at(-1) || "") ? rest.pop() : undefined;
    const talk = rest.at(-1) === "talk" && Boolean(rest.pop());
    return { view: "direct", episode: "", at: "world", ...(rest.length ? { entry: rest.join("/") } : {}), ...(talk ? { talk } : {}), ...(thread ? { thread } : {}) };
  }
  if (!arg) return null;
  if (view === "storyboard" || view === "shots" || view === "cut") return { view, episode: arg };
  if (view === "shot") return { view: "shot", shot: arg };
  if (view === "bible") return { view: "bible", entry: arg };
  return null;
}

/**
 * A step of the Shows guide: the card text and what it points at (a `data-testid`, or a `data-guide`
 * hook where a test ID is shared by kinds, such as Approve), first match wins.
 * `chapter`: the part of Shows the step teaches (Show, Bible, Storyboard, Shot, Cut).
 * `dim`: darken the page around the target; off for a step that works in a whole area (the wizard, the stage).
 * `tip`: one line that goes past the step (what an expert knows). `mark`: a step that only teaches;
 * its Got it button saves this mark, and the guide goes on.
 */
export type GuideStep = { n: number; total: number; chapter: string; title: string; copy: string; targets: string[]; dim: boolean; tip?: string; mark?: string };

/**
 * The next step of the Shows guide of a website, read from the show itself (not from clicks), so a reload, a detour
 * or another path still lands on the right card. The course: make a show, open its bible, take one
 * shot from the Storyboard through the 3D stage, a keyframe and a video, then put it in the Cut.
 *
 * Args:
 *   show: The open show, or null on the open screen.
 *   route: Where the Shows page is.
 *   creating: The New show form is open.
 *   stage: The engine has the 3D scene lab (`/olf/scene`): the guide stages the shot in 3D before
 *     its keyframe, so the keyframe follows a 3D pin frame, not the flat 2D pills.
 *   marks: The teaching steps done in this browser ("bible").
 *
 * Returns:
 *   The step for the guide card, or "done" when the show has an approved video and the Cut is open.
 *   Null: the local app has no guide, its agent leads in the talk (COREPRODUC-1060).
 */
export function guideStep(show: OlfShow | null, route: ShowRoute, creating: boolean, stage = false, marks: string[] = []): GuideStep | "done" | null {
  if (directOn()) return null;
  const x = stage ? 1 : 0; // the shot editor has a Stage step before the keyframe
  const step = (n: number, chapter: string, title: string, copy: string, targets: string[], more: Partial<GuideStep> = {}): GuideStep => ({ n, total: 10 + x, chapter, title, copy, targets, dim: true, ...more });
  if (!show) {
    return creating
      ? step(2, "Show", "Set up the show", "Give it a name, add your first character with a character sheet, and paste a script.", ["setup-create", "setup-next"], { dim: false, tip: "You can add more characters, places and sheets later in the bible." })
      : step(1, "Show", "Start a show", "A show turns a script into shots. Click New show to start.", ["shows-start"], { tip: "To look around first, open the sample show: it is in the ⋯ menu." });
  }
  if (issueCounts(show.issues).errors) {
    return step(3, "Show", "Fix the issues first", "Render stays off while the show has errors. A new character often needs a sheet: open it in the Bible and add one.", ["shows-banner", "shows-section-bible", "shows-tab-bible"]);
  }
  if (!marks.includes("bible")) {
    return route.view === "bible"
      ? step(4, "Bible", "The character sheet", "The sheet is the face that each keyframe copies. Add a form or an outfit here when the look changes.", ["sheet-view", "shows-entry"], { mark: "bible", tip: "When you change an entry, only the takes that used it go stale. Re-render them from the storyboard." })
      : step(3, "Bible", "Open the bible", "The bible is the memory of your show: characters, places, props, voices and the style. Each render reads it, so a face stays the same in every shot.", ["shows-section-bible", "shows-tab-bible", "show-more"]);
  }
  const shot = route.view === "shot" ? route.shot : "";
  if (Object.values(show.takes).some((take) => take.kind === "video" && take.status === "approved")) {
    if (route.view === "cut") return "done";
    return step(10 + x, "Cut", "Open the Cut", "Go back to the storyboard and click Cut. The Cut plays your approved shots in order, with dialogue and sound.", ["shows-section-cut", "shot-back"]);
  }
  const here = "episode" in route ? show.episodes.find((ep) => ep.id === route.episode) : undefined;
  if (!Object.keys(show.shots).length || (here && !shot && !episodeShots(here).length)) { // no shot, or none in the episode on screen
    return step(5, "Storyboard", "Add your first shot", "Paste a script with Shot list from script, or add a scene and a shot by hand.", ["script-open", "add-shot", "add-scene", "new-episode"]);
  }
  if (!shot || !show.shots[shot]) {
    return step(5, "Storyboard", "Open a shot", "Each card is one shot of your script. Click a card to open its page.", ["shot-card", "shots-row", "shows-section-storyboard", "shows-tab-storyboard"], { tip: "Get the still right on each card first: a still costs much less than a video." });
  }
  if (!takesOf(show, shot, "keyframe").length) {
    if (stage && !show.shots[shot].storyboard) {
      return step(6, "Shot", "Stage the shot in 3D", "Click Auto-stage this shot (or copy the prompt to your own agent and drop its HTML file). To adjust pins, drag them, click Save as try, wait for the new try, then click Use as keyframe layout.", ["scene-lab-use-try", "scene-lab-empty", "shot-step-stage"], { dim: false, tip: "Each character appears as a striped pin in a 3D set seen through this shot's camera." });
    }
    return step(6 + x, "Shot", "Draw a keyframe", `A keyframe is the still that gives the video its look${stage ? ". It follows your 3D layout" : ""}. The price is on the button.`, ["render-keyframe", "shot-step-keyframe"], { tip: "Set Keyframes per draw to 2 or more to compare takes side by side." });
  }
  if (!chosenKeyframe(show, shot)) {
    return step(7 + x, "Shot", "Approve a keyframe", "Click the best take in the strip, then Approve. The video starts from it.", ["approve-keyframe", "strip-keyframe", "shot-step-keyframe"]);
  }
  if (!takesOf(show, shot, "video").length) {
    return step(8 + x, "Shot", "Render the video", "Click Continue to Video, then render. The price is on the button.", ["render-video", "shot-next-video", "shot-step-video"], { tip: "A video costs more than a still. If the keyframe is wrong, fix it first." });
  }
  return step(9 + x, "Shot", "Approve the video", "Play the take. Approve it, or render again for a new take. The Cut uses approved takes only.", ["approve-video", "strip-video", "shot-step-video"]);
}

/** A shot's review state in the director view (COREPRODUC-850): the take that waits for a decision. */
export type ReviewState = "approved" | "unapproved" | "missing" | "empty" | "error";
export const REVIEW_LABELS: Record<ReviewState, string> = {
  approved: "Approved",
  unapproved: "Unapproved take",
  missing: "Missing media",
  empty: "No takes",
  error: "Error",
};

/** True when the videos of a shot start from its chosen keyframe: `from_keyframe` in vinci_olf/resolve.py. */
const fromKeyframe = (shot?: OlfShot) =>
  (shot?.control?.first_frame ?? (/^(engine|reference)$/.test(shot?.camera?.render || "") ? "keyframe" : "")) === "keyframe";

/** The page of a shot shows a new keyframe: the shot has no video, or each one is stale and the next starts from a keyframe. */
function showsKeyframe(show: OlfShow, shotId: string): boolean {
  const videos = takesOf(show, shotId, "video").filter((take) => take.status !== "rejected");
  return !videos.length || (fromKeyframe(show.shots[shotId]) && videos.every((video) => video.stale));
}

/**
 * The one render that a shot asks for now, or null when it waits for a decision or for nothing (COREPRODUC-1012).
 *
 * A shot with no picture asks for a keyframe, one with an approved keyframe for its video, and a stale take for a new
 * one. A fresh keyframe that waits for approval comes before a video: the video would start from the old one. It is a
 * render that a batch of the engine does too (`jobs` in vinci_olf/batch.py; tests/test_shows_next_step.py compares them).
 *
 * Returns:
 *   kind: What to render; again: it is a new take of a stale one.
 */
export function nextRender(show: OlfShow, shotId: string): { kind: RenderKind; again: boolean } | null {
  const shot = show.shots[shotId];
  if (!shot) return null;
  if (shot.error) return shot.takes?.length ? null : { kind: "keyframe", again: false }; // the row says why it cannot start
  const usable = (kind: OlfTake["kind"]) => takesOf(show, shotId, kind).filter((take) => take.status !== "rejected");
  const keyframes = usable("keyframe");
  const videos = usable("video");
  const asks = (kind: OlfTake["kind"]) => staleTakes(show, shotId).some((take) => take.kind === kind && take.status !== "rejected");
  const chosen = chosenKeyframe(show, shotId);
  const good = chosen && !chosen.stale && chosen.status !== "rejected" ? chosen : undefined;
  const ready = good?.status === "approved"; // the next video can start from it
  const used = (keyframe: OlfTake | undefined, rows = videos) => rows.some((take) => take.inputs?.first_frame === keyframe?.id);
  const waits = (good ? [good] : keyframes.filter((take) => !take.stale)).some((take) => !used(take)); // one with no video yet: it is approved first
  const keyframe = { kind: "keyframe" as const, again: keyframes.length > 0 };
  if (!videos.length) return ready ? { kind: "video", again: false } : waits ? null : keyframe;
  if (asks("video")) return ready || !fromKeyframe(shot) || (good && used(good)) ? { kind: "video", again: true } : waits ? null : keyframe;
  // The director approved another keyframe than the one of the video. A rejected video from it counts: the old one stays.
  if (ready && fromKeyframe(shot) && !used(good, takesOf(show, shotId, "video").filter((take) => !take.stale))) return { kind: "video", again: false };
  return asks("audio") && shot.dialogue?.length ? { kind: "audio", again: true } : null; // a line that is gone has no voice
}

/**
 * The take of a shot that waits for a decision with no choice in it: it is fresh, its file is there, and no other fresh
 * take of its kind is approved or chosen. A press approves it with others (a new look of an entry), so the card of the shot
 * shows this take. With another good take (a newer draft, or a withdrawn approval) the page of the shot asks which one.
 *
 * Bugs fixed before release (found in two reviews, 0 reports, COREPRODUC-1044): after a new look or new words the old
 * approved take kept the shot out, so the button did not come back; and after a withdrawn approval the press approved
 * another picture than the one on the card.
 */
export function undecidedTake(show: OlfShow, shotId: string): OlfTake | undefined {
  const { state, take } = reviewState(show, shotId);
  if (state !== "unapproved" || !take || take.stale) return undefined;
  const good = (one: OlfTake) => one.status === "approved" || (one.status !== "rejected" && takeName(one.id) === show.shots[shotId]?.select?.[one.kind]);
  return takesOf(show, shotId, take.kind).some((one) => one !== take && !one.stale && good(one)) ? undefined : take;
}

/**
 * The takes a director can compare for one shot: its videos, else its keyframes, newest first. A
 * rejected take is left out; an audio take is the dialogue of a shot, not its picture.
 *
 * While every video is stale and the next one starts from a keyframe, that keyframe comes first: the chosen one, or,
 * when that one is stale too or none is chosen, the fresh ones (**Re-render stale** makes one, and the engine never
 * chooses it).
 * `_shown` in vinci_olf/marks.py has the same rule for the agents. Bug fixed before release (first occurrence, found
 * in the test of v0.5.0, COREPRODUC-981): that keyframe was on no page of the director, and the card still said
 * "Stale", as if the render had failed.
 */
export function reviewTakes(show: OlfShow, shotId: string): OlfTake[] {
  const usable = (kind: OlfTake["kind"]) => takesOf(show, shotId, kind).filter((take) => take.status !== "rejected");
  const [videos, keyframes] = [usable("video"), usable("keyframe")];
  if (!videos.length) return keyframes;
  if (!showsKeyframe(show, shotId)) return videos;
  const from = videos.map((video) => video.inputs?.first_frame);
  const chosen = keyframes.find((take) => takeName(take.id) === show.shots[shotId]?.select?.keyframe);
  const next = keyframes.filter((take) => (chosen && !chosen.stale ? take === chosen : take.stale === false));
  return [...next.filter((take) => !from.includes(take.id)), ...videos];
}

/**
 * The review state of a shot: the newest take of its picture (`reviewTakes`) decides. A take that
 * is newer than the approved one waits for approval again, as the prototype's time rule says. A draft that does not fit
 * the show any more does not wait: a take of its kind that fits decides, the chosen one first, as in `staleTakes`.
 *
 * Bug fixed before release (2 occurrences, a test and a review, 0 reports, COREPRODUC-1040): with an earlier look of a
 * character back, each shot said "Unapproved take, Stale" for its draft of the other look.
 *
 * Returns:
 *   The state and the take it is about (none for an empty or broken shot).
 */
export function reviewState(show: OlfShow, shotId: string): { state: ReviewState; take?: OlfTake } {
  const shot = show.shots[shotId];
  if (!shot || shot.error) return { state: "error" };
  const takes = reviewTakes(show, shotId);
  // The old video, when the first take is the keyframe of the next one. That keyframe waits until it is approved and
  // chosen. Then the state is about the old video, so it says "Stale", also when nobody approved that one (review of
  // #972: the page said "Unapproved take" after Approve).
  const old = takes[0]?.kind === "keyframe" ? takes.find((take) => take.kind === "video") : undefined;
  const decided = old && takes[0].status === "approved" && shot.select?.keyframe === takeName(takes[0].id);
  const [first] = takes;
  const fits = first?.stale && first.status !== "approved" ? takes.filter((one) => one.kind === first.kind && !one.stale) : [];
  const take = decided ? old : fits.find((one) => takeName(one.id) === shot.select?.[one.kind]) || fits[0] || first;
  if (!take) return { state: "empty" };
  if (mediaMissing(show, take)) return { state: "missing", take };
  return { state: decided || (!old && take.status === "approved") ? "approved" : "unapproved", take };
}

/** A take with no file, or whose file the engine reports missing (deleted from disk, or a wrong hash). */
export function mediaMissing(show: OlfShow, take: OlfTake): boolean {
  return !take.file || fileMissing(show, take.file);
}

/** The engine reports this show file missing (`<file> is missing`, vinci_olf/project.py). */
function fileMissing(show: OlfShow, file: string): boolean {
  return !!show.issues?.some((issue) => issue.message.includes(`${file} is missing`));
}

/**
 * The saved cut with every clip whose file the engine reports missing marked `missing`: a clip of the
 * saved cut does not say so (review round 2 of #894: the viewer then asked for the file and said
 * "Could not load"), and a missing file is never asked for. The same for a separate voice, which then has no file, and
 * for a music or SFX cue: they stop an export (COREPRODUC-1022).
 */
export function markMissing(show: OlfShow, cut: OlfCut): OlfCut {
  const gone = (file?: string | null) => !!file && fileMissing(show, file);
  const clips = cut.clips.map((clip) => ({
    ...clip,
    missing: clip.missing || gone(clip.file),
    dialogue_take: gone(clip.dialogue_take?.file) ? { ...clip.dialogue_take!, file: null } : clip.dialogue_take,
  }));
  return { ...cut, clips, missing: clips.filter((clip) => clip.missing).length, audio: cut.audio?.map((row) => ({ ...row, missing: row.missing || gone(row.file) })) };
}

/** The take a saved cut plays for a shot (its first occurrence), or undefined when the shot is not in it. */
export function cutTake(cut: OlfCut | null | undefined, shotId: string): string | undefined {
  return cut?.clips.find((clip) => clip.shot === shotId)?.take;
}

/**
 * One take as a cut of one clip, so a shot plays in the same viewer as the full cut. The cut's own
 * clip of that take keeps its trims and dialogue; another take plays whole, with its own sound.
 *
 * Args:
 *   show: The open show.
 *   take: The take on screen.
 *   cut: The episode's saved cut, when it is loaded.
 *   real: The real length of the file, when it is known: the take's own field can be a frame short.
 */
export function takeCut(show: OlfShow, take: OlfTake, cut?: OlfCut | null, real?: number | null): OlfCut {
  const shotId = take.id.slice(0, take.id.lastIndexOf("/"));
  const saved = cut?.clips.find((clip) => clip.take === take.id);
  const length = saved?.length || real || durationSeconds(take.duration) || durationSeconds(show.shots[shotId]?.duration) || 3;
  const clip: OlfClip = saved
    ? { ...saved, index: 0, start: 0, transition: "cut" }
    : { index: 0, take: take.id, shot: shotId, kind: take.kind === "video" ? "video" : "keyframe", file: take.file, in: 0, out: length, length, start: 0, transition: "cut", audio: "own", dialogue_take: null, stale: take.stale, missing: mediaMissing(show, take), dialogue: [] };
  return { episode: shotId.split("/")[0], file: "", format: cut?.format || { resolution: "1920x1080", fps: 24 }, clips: [clip], duration: length, stale: clip.stale ? 1 : 0, missing: clip.missing ? 1 : 0, audio: [] };
}

/** One mark on a picture (an agent's box or arrow, or a director's point): positions are fractions (0 to 1) from the top left. */
export type OlfMark = { n: number; label: string; x: number; y: number } & ({ kind: "box"; w: number; h: number } | { kind: "arrow"; x2: number; y2: number } | { kind: "point" });

/** One message of a review thread on one picture: a frame or a range of a take, with its marks (`vinci_olf.threads`). */
export type OlfNote = {
  id: string;
  /** The thread and the message: Hide marks changes the message. */
  thread: string;
  message: string;
  by: string;
  text: string;
  shot: string;
  take: string;
  kind: "keyframe" | "video";
  /** Seconds in the take's file; `end` is null for one frame. */
  time: number;
  end: number | null;
  /** The marks show before this second: the start of the next frame. */
  until: number;
  /** The real length of the take's file (the take's own field can be a frame short); null for a still. */
  duration: number | null;
  /** The picture's own pixels, for its shape. */
  size: [number, number];
  /** The asset the agent saw: a take with another file does not get the marks. */
  output: string;
  hidden: boolean;
  /** Its thread is settled: its marks are on the picture only when the person picks it. */
  settled: boolean;
  created: string;
  marks: OlfMark[];
  /** The note points at this sound, not at the picture; `n`: its citation's number, `cut`: where the director heard it. */
  sound?: OlfSoundRef;
  n?: number;
  cut?: OlfDraftCite["cut"];
};

/**
 * A cited sound (`vinci_olf.sounds.cited`, COREPRODUC-867): a spoken line, a line with no voice yet
 * (`missing`), the own sound of a clip, music or an effect. `from` and `to`: the whole line, in seconds of
 * the take's file. The client gives `kind` and `line`; the engine writes the rest.
 */
export type OlfSoundRef = { kind: "voice" | "missing" | "clip" | "music" | "sfx"; line?: number; speaker?: string; name?: string; words?: string; from?: number; to?: number };

/** A citation of a message: a frame or range of a take, its number in the thread and at most one mark. */
export type OlfCite = Pick<OlfNote, "shot" | "take" | "kind" | "time" | "end" | "until" | "duration" | "output" | "sound" | "cut"> & { n: number; size?: [number, number]; mark?: Omit<OlfMark, "n"> };

/** A review thread as `GET /olf/threads` gives it, the newest message first. Settled is the director's word for done. */
export type OlfThread = {
  id: string;
  title: string;
  created: string;
  /** Where the thread started (an episode ID, or ""): not a tie. */
  episode?: string;
  /** The shot that a note is about when it cites no picture: the shot had none (COREPRODUC-1012). */
  shot?: string;
  /** What it is about in the show's world: an entry (`char/mira`, `style`), or `world` for all of it (COREPRODUC-1024). */
  entry?: string;
  /** This thread started the show (COREPRODUC-1013): its page has the plan. */
  start?: boolean;
  /** The parts of the show that it brings to their end: scenes, an episode, shots (COREPRODUC-1060). */
  of?: string[];
  settled_at: string | null;
  /** The director wrote last. */
  waiting: boolean;
  /** The number of the thread's next citation: the engine keeps it, also after a delete. */
  next_cite?: number;
  /** The agent that started this thread, and its thread ("" for an agent outside the threads); none: the director did. */
  started_by?: { thread: string; agent: string };
  messages: OlfMessage[];
  /** The next note that the agent predicts after its answer (`lib/shows-predict.ts`). */
  next?: { after: string; text: string };
};

/**
 * Words of an agent that the director quotes: `message` has them, from the letter `at` of its text on the page.
 * The engine adds `by`, the agent's name.
 */
export type OlfQuote = { message: string; by?: string; text: string; at: number; comment: string };

/**
 * One message of a thread: `parts` are text and `{cite: n}`, n the thread's number of a citation.
 * `by.thread`: an agent wrote it from that thread (a task or a message); with `event`, the work there ended.
 * `interim`: other agents still worked for its writer, so it is not the last answer (COREPRODUC-902).
 * `quotes`: words of agents that the director answers, each with the comment on them (COREPRODUC-1089).
 * `answers`: Vinci tells how the step of that message ended (`OlfStep`); `started`: the threads that the director started then.
 */
export type OlfMessage = { id: string; by: { role: "director" | "agent"; name: string; thread?: string }; event?: "done" | "failed" | "stopped"; answers?: string; started?: string[]; interim?: boolean; created: string; text: string; parts: (string | { cite: number })[]; hidden: boolean; replaced_by?: string; cites: OlfCite[]; /** The entries that it points at, and which side or words of each ("": all of it). */ about?: { entry: string; part: string }[]; quotes?: OlfQuote[]; files?: OlfFile[]; proposal?: OlfProposal; /** Of `vinci.olf_ask`: a card asks them, so the talk folds the text. */ questions?: OlfQuestion[] };

/**
 * A color grade that an agent proposes for one clip of a cut (`vinci_olf.proposal`, COREPRODUC-906).
 * `clip` names the clip as the agent saw it: its take, the take's file, and which play of the take it is
 * (`nth` `of`). `state`, `at` (the clip's place and the cut's revision now; null when stale) and `current`
 * (no newer proposal in the thread is for this clip) come from the cut on each read.
 */
export type OlfGradeProposal = ProposedClip & {
  kind?: undefined;
  grade: OlfGrade | null;
  before: OlfGrade | null;
  state: "open" | "in_film" | "stale";
};

/** What an agent proposes for one clip of a cut: the same fields for a color and for a new take. */
type ProposedClip = {
  episode: string;
  clip: { index: number; take: string; output: string; nth: number; of: number; in: number; out: number };
  revision: string;
  at: { clip: number; revision: string } | null;
  current: boolean;
};

/**
 * A new take of the clip's shot that an agent proposes (`vinci_olf.retake`, COREPRODUC-910): the shot's
 * directions that change, as its file has them (null: the shot says nothing there). `new_take` is the take
 * that its render made. `why`: what the render waits for, or why it failed; `run`: the run to approve on
 * the Cost page. `current`: no newer proposal in the thread is for this shot.
 *
 * With no `clip`, it is the next take of the `shot` (COREPRODUC-1012): `makes` is its kind and `last` the take of that
 * kind before it. The director approves or rejects that one, and the state says so.
 */
export type OlfTakeProposal = Omit<ProposedClip, "clip" | "revision"> & {
  kind: "take";
  clip?: ProposedClip["clip"];
  shot?: string;
  makes?: RenderKind;
  last?: string | null;
  changes: OlfDirections;
  before: OlfDirections;
  new_keyframe?: true;
  state: "open" | "rendering" | "ready" | "in_film" | "failed" | "stale" | "approved" | "rejected";
  new_take: string | null;
  why: string;
  run?: string;
};

/**
 * A changed bible entry that an agent proposes, with a new take of each shot that uses it (`vinci_olf.recast`,
 * COREPRODUC-912): the new words by field, and the ones from before (null: it had none). `pictures`: the reference pictures that
 * are drawn again. `shots`: what would render when it was proposed; `clips`: how often the film shows each one.
 * `renders`: each shot that the director confirmed, with `old`, the take that it plays or played, and `clip`,
 * the place of its first clip. `revisions`: the cut of each episode now, for Use in film.
 */
export type OlfEntryProposal = {
  kind: "entry";
  entry: string;
  changes: Record<string, string | string[]>;
  before: Record<string, string | string[] | null>;
  pictures?: string[];
  shots: string[];
  /**
   * `drawn`: the first step is done, so the new pictures are there and no shot is asked yet (COREPRODUC-1024). `used`:
   * the entry has the look; only when `shots` is empty, so no take showed the entry at the time of the proposal.
   */
  state: Exclude<OlfTakeProposal["state"], "approved" | "rejected"> | "drawn" | "used";
  /** The new pictures: `path` as in `pictures`, `asset` the hash of the file in the daemon's store, `file` and `old` the new and the old one in the show, null when it is not there. */
  drawn: { path: string; asset: string; old: string | null; file: string | null }[];
  /** The look that the entry has now, whatever the film plays; "": a third one (COREPRODUC-1040). */
  worn: "new" | "old" | "";
  current: boolean;
  why: string;
  run?: string;
  clips: Record<string, number>;
  renders: { shot: string; state: "waiting" | "rendering" | "ready" | "in_film" | "failed"; new_take: string | null; clips: number; clip: number | null; old: string | null; why: string; run?: string }[];
  revisions: Record<string, string>;
};

/** Directions of a shot by field (`vinci_olf.proposal.FIELDS`). */
export type OlfDirections = Record<string, string | number | string[] | number[] | { speaker: string; line: string }[] | null>;

/**
 * Something about an entry of the world that makes no take (`vinci_olf.entries`, COREPRODUC-1024). `picture`: a picture
 * on a note as the picture of the entry; `src` is its file in the show, and `used`: the entry has it now. `new`: someone
 * or something new, in words only; `used`: it has a picture. `stale`: it does not fit the show any more.
 */
export type OlfWorldProposal = { kind: "picture" | "new"; entry: string; file?: string; was?: string; src?: string | null; state: "open" | "used" | "stale"; current: boolean };

/**
 * Another film of an episode that an agent proposes (`vinci_olf.film`, COREPRODUC-1023): the whole new cut and the whole
 * new list of sounds. `changes`: each one in words (with shot IDs) and its second in the new film. `length`: before and
 * after. `to_make`: how many new sounds have no file yet; they cost money. `at.revision` names the film now.
 */
export type OlfFilmProposal = {
  kind: "film";
  episode: string;
  revision: string;
  cut: { take: string }[];
  /** A new sound has a `kind`; its `take` comes when it is made. */
  audio: { take?: string; kind?: "music" | "sfx"; description?: string }[];
  /** `out`: the shot that leaves the film. */
  changes: { text: string; at: number; out?: string }[];
  length: [number, number];
  state: "open" | "rendering" | "failed" | "in_film" | "stale";
  current: boolean;
  at: { revision: string };
  to_make: number;
  why: string;
  run?: string;
};

/**
 * The next step of the show, as an agent offers it in its thread (`vinci_olf.steps`): make pictures, videos or voices,
 * approve takes, start threads, connect a provider, delete something, bring in a show, or make something that is no shot (`run`). `of`: the entries (`makes` is `picture`) or the shots, each with what it had then.
 * `made`: what each one got since; of an approval, the approved takes; of threads, the ID of each one that started, by its
 * place in `threads`. `left`: what a press would still make, approve or start. `work`: how far it is. `over`: it is
 * answered, and something is left. `current`: no newer step is in the thread.
 */
export type OlfStep = { state: "open" | "rendering" | "done" | "over" | "stale"; current: boolean; left: string[]; work?: { n: number; of: number; now: string; stop?: boolean } } & (
  | { kind: "make"; makes: "picture" | RenderKind; of: Record<string, string>; /** Other directions for some of its shots: each one gets them with its new take. */ changes?: Record<string, Pick<OlfTakeProposal, "changes" | "before" | "new_keyframe">>; made: Record<string, string> }
  | { kind: "approve"; takes: string[]; made: string[] }
  | { kind: "start"; threads: ProposedThread[]; made: Record<string, string> }
  | { kind: "connect"; /** "": the person chooses one. */ provider: string; made: string[] }
  | { kind: "delete"; what: { id: string; name: string; about: string }[]; made: string[] }
  | { kind: "import"; made: string[] }
  | { kind: "run"; /** What it is, in a few words. */ name: string; makes: string; model: string; skill: string; inputs: Record<string, unknown>; made: string[] }
);

/** A thread that an agent proposes (`vinci.olf_propose`): its whole task, and the parts of the show that it brings to their end. */
export type ProposedThread = { title: string; text: string; of: string[] };

export type OlfProposal = OlfGradeProposal | OlfTakeProposal | OlfEntryProposal | OlfFilmProposal | OlfWorldProposal | OlfStep;

/** True for a proposal that makes no take. */
export const isWorldProposal = (one: OlfProposal | undefined): one is OlfWorldProposal => one?.kind === "picture" || one?.kind === "new";
/** True for the next step of the show. */
export const isStep = (one: OlfProposal | undefined): one is OlfStep => one?.kind === "make" || one?.kind === "approve" || one?.kind === "start" || one?.kind === "connect" || one?.kind === "delete" || one?.kind === "import" || one?.kind === "run";

/**
 * A file of a message (`vinci_olf.attachments`, COREPRODUC-865): `id` is `asset/<sha256>`. `file` is its
 * place in the show, "" when the show lost it; a file of the draft has none yet (it is an upload).
 */
export type OlfFile = { id: string; name: string; type: string; size: number; file?: string };

/** A citation in the composer, as `POST /olf/threads` checks it (`vinci_olf.threads.check_cite`). */
export type OlfDraftCite = {
  take: string;
  output: string;
  kind: "keyframe" | "video";
  /** Seconds in the take's file: the start of the frame on screen, and of the next frame. */
  time: number;
  until: number;
  size?: [number, number];
  /** A range: the start of its last frame (`until` is then the start of the frame after it); none for one frame. */
  end?: number | null;
  /** Where in the cut the director saw it (display only: the anchor is the take). */
  cut?: { episode: string; clip: number; time: number };
  mark?: { kind: "point"; x: number; y: number } | { kind: "box"; x: number; y: number; w: number; h: number };
  /** The citation points at this sound of the take (then it has no mark). */
  sound?: OlfSoundRef;
};

/** An agent CLI on this computer that can answer in a thread (`GET /olf/agents`); `ready` false: its npm adapter (`package`, `name@version`) is not installed yet. */
export type OlfAgent = { id: string; name: string; ready: boolean; package: string };

/** What an agent can work with, as it says itself (`GET /olf/agents/model`), and the choice for a talk; no `models`: it gives no choice. */
export type OlfAgentModels = { model: string; effort: string; models: { id: string; name: string; about: string }[]; efforts: { id: string; name: string }[]; /** Why the agent did not say them: mostly it is not signed in. */ error?: string };

/**
 * How the model menu shows a model. "Default (recommended)" of Claude Code stands for a model that its description
 * names; OpenCode writes the provider before the name.
 *
 * Returns:
 *   `name`: the model; `about`: the rest.
 */
export function modelWords({ id, name, about }: OlfAgentModels["models"][number]): { name: string; about: string } {
  if (id === "default" && about) {
    const [first, ...rest] = about.split(" · ");
    return { name: first, about: ["Default", ...rest].join(" · ") };
  }
  const at = name.indexOf(" / ");
  return at < 0 ? { name, about } : { name: name.slice(at + 3), about: about || name.slice(0, at) };
}

/**
 * An agent's turn in a thread (`turns` of `GET /olf/threads`). A turn that ends well leaves this list:
 * its answer is a message. `waiting`: no agent runs, the threads in `helpers` work for it and wake it.
 * `helpers`: the threads that work for this turn now, directly or not: Stop ends them too.
 * `read`: the last message of the thread that the agent got.
 */
export type OlfTurn = { agent: string; name: string; state: "starting" | "working" | "waiting" | "stopped" | "failed"; step: string; error: string; read?: string; helpers?: string[] };

/** True while the work of a turn is not over (it can be stopped), also while it waits for other agents. */
export const turnLive = (turn: OlfTurn | undefined): boolean => turn?.state === "starting" || turn?.state === "working" || turn?.state === "waiting";

/** True for the director's message that the agent at work in the thread did not read yet. It reads it before its next step (`turn.read`: the last message that it got). */
export function unread({ messages }: Pick<OlfThread, "messages">, turn: OlfTurn | undefined, row: OlfMessage): boolean {
  const read = messages.findIndex((one) => one.id === turn?.read);
  return row.by.role === "director" && turnLive(turn) && read >= 0 && messages.findIndex((one) => one.id === row.id) > read;
}

/** A message as it reads now: its last correction, which shows in its place. */
export function latest(thread: Pick<OlfThread, "messages">, row: OlfMessage): OlfMessage {
  const newer = row.replaced_by && thread.messages.find((one) => one.id === row.replaced_by);
  return newer ? latest(thread, newer) : row;
}

/** How the threads that agents started belong together (COREPRODUC-898): the thread above each one, and the ones that each started, the oldest first. */
export type ThreadTree = { above: Map<string, OlfThread>; kids: Map<string, OlfThread[]> };

/** The tree of a show's threads (`started_by`). A deleted parent is no parent, nor is one in a loop (a file that a person changed). */
export function threadTree(threads: readonly OlfThread[]): ThreadTree {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const starter = (thread: OlfThread) => byId.get(thread.started_by?.thread || "");
  const tree: ThreadTree = { above: new Map(), kids: new Map() };
  // By ID in the same second (`created` has whole seconds): the list's own order changes with each message, and rows must not swap.
  for (const thread of [...threads].sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id))) {
    const up = starter(thread);
    const seen = new Set<string>();
    let one = up;
    while (one && one !== thread && !seen.has(one.id)) {
      seen.add(one.id);
      one = starter(one);
    }
    if (!up || one === thread) continue;
    tree.above.set(thread.id, up);
    tree.kids.set(up.id, [...(tree.kids.get(up.id) || []), thread]);
  }
  return tree;
}

/** The threads above one: the thread that started it, then the one that started that, and so on. */
export function threadsAbove(tree: ThreadTree, id: string): OlfThread[] {
  const rows: OlfThread[] = [];
  for (let up = tree.above.get(id); up; up = tree.above.get(up.id)) rows.push(up);
  return rows;
}

/** These threads and all that agents started below them, in the order of the list. */
export function threadFamily(threads: readonly OlfThread[], tree: ThreadTree, ids: readonly string[]): OlfThread[] {
  const own = new Set<string>();
  const add = (id: string) => void (own.has(id) || (own.add(id), tree.kids.get(id)?.forEach((kid) => add(kid.id))));
  ids.forEach(add);
  return threads.filter((thread) => own.has(thread.id));
}

/**
 * True when a thread is settled, or one above it: the list folds a thread that an agent started below the one that started
 * it. The director's words from after that open it again, as they open a settled thread ("No, this one is too dark").
 */
export function isSettled(tree: ThreadTree, thread: OlfThread): boolean {
  let said = ""; // the director's last words from this thread up to the settled one
  for (const row of [thread, ...threadsAbove(tree, thread.id)]) {
    if (row.settled_at && row.settled_at > said) return true;
    for (const one of row.messages) if (one.by.role === "director" && one.created > said) said = one.created;
  }
  return false;
}

/** True for a message by the agent of its own thread: not a task, a message or a result from another thread. */
const ownWords = (row: OlfMessage): boolean => row.by.role === "agent" && row.by.thread === undefined;

/** What a thread's agent said last, up to a time, when nobody wrote there after it (`olf_team.answer`): the result that its parent got. */
export function agentAnswer(thread: OlfThread | undefined, until = "~"): OlfMessage | undefined {
  const last = thread?.messages.filter((row) => !row.event && row.created <= until).pop();
  return last && ownWords(last) ? last : undefined;
}

export type AgentState = "working" | "waiting" | "done" | "failed" | "stopped" | "none";
export const AGENT_LABELS: Record<AgentState, string> = { working: "Working", waiting: "Waiting", done: "Done", failed: "Failed", stopped: "Stopped", none: "No answer" };

/** The last result of a thread in the thread that started it. */
const toldAbove = (thread: OlfThread | undefined, above: OlfThread | undefined): OlfMessage | undefined =>
  above?.messages.filter((row) => row.event && row.by.thread === thread?.id).pop();

/** The name of the agent that works in a thread: its turn's, else that of its own last words, else (it failed before it said a word) that of its result. */
export const agentName = (thread: OlfThread | undefined, turn: OlfTurn | undefined, above?: OlfThread): string =>
  turn?.name || thread?.messages.filter(ownWords).pop()?.by.name || toldAbove(thread, above)?.by.name || "Agent";

/**
 * How the work in a thread stands. Without a turn (it ended well, its line was closed, the daemon
 * started again), the newer one tells it: the result in the thread above, or the agent's own words.
 */
export function agentState(thread: OlfThread | undefined, turn: OlfTurn | undefined, above?: OlfThread): AgentState {
  if (turn) return turn.state === "starting" ? "working" : turn.state;
  const own = thread?.messages.filter(ownWords).pop();
  const told = toldAbove(thread, above);
  if (told?.event && !(own && own.created > told.created)) return told.event;
  return own && !own.interim ? "done" : "none"; // interim: it stopped before its last answer
}

/** What came before the newest words of an agent, folded in one row: `id` is its first message, `label` its time at work. */
export type WorkFold = { id: string; hidden: ReadonlySet<string>; label: string };

/**
 * The work to fold in a thread (COREPRODUC-902), as T3 Code does ("Worked for 14s"): for each note, what
 * its agent said while others worked for it, and their good ends, once it says something newer. A long
 * message stays when the newest words are only a short sign-off (T3 Code's sizes): it is the answer.
 * A proposed color stays too: its card is what the director decides on. So does the end of a step, which says what was paid.
 *
 * Args:
 *   rows: The messages in order, each correction in the place of its first version.
 */
export function workFolds(rows: readonly OlfMessage[]): WorkFold[] {
  const parts: OlfMessage[][] = []; // a note, or a message from another thread, and all that follows it
  for (const row of rows) {
    if (parts.length && (ownWords(row) || row.event)) parts[parts.length - 1].push(row);
    else parts.push([row]);
  }
  return parts.flatMap((part) => {
    const end = part.map(ownWords).lastIndexOf(true);
    const last = part[end]?.text.length;
    const stays = (row: OlfMessage) => last <= 260 && row.text.length >= Math.max(180, 1.5 * last);
    const hidden = part.slice(0, Math.max(end, 0)).filter((row) => (row.interim ? !row.proposal && !stays(row) : row.event === "done" && !row.answers));
    if (!hidden.some((row) => row.interim)) return [];
    // The time at work, without the wait from an agent's words to the result that wakes it.
    const time = (row: OlfMessage) => Date.parse(row.created) / 1000;
    const gaps = part.slice(1, end + 1).map((row, i) => (row.event && ownWords(part[i]) ? 0 : time(row) - time(part[i])));
    const secs = Math.max(1, Math.round(gaps.reduce((sum, gap) => sum + gap, 0)) || 0);
    const label = `Worked for ${secs < 60 ? "" : `${Math.floor(secs / 60)}m `}${secs % 60}s`;
    return [{ id: hidden[0].id, hidden: new Set(hidden.map((row) => row.id)), label }];
  });
}

/** "1 agent", "2 agents". */
export const agentCount = (n: number): string => `${n} ${n === 1 ? "agent" : "agents"}`;

/** One agent of the list above the composer; no `thread`: it was deleted, and its agent still works. */
export type AgentRow = { id: string; thread?: OlfThread; turn?: OlfTurn; level: number };

/**
 * The agents of the work that goes on in a show: each one that works or waits with nobody at work
 * above it, and below it the threads that agents started since the director's last note there (the
 * ones that ended too, so the count goes up to the total). Empty when nothing works.
 */
export function agentTeam(threads: readonly OlfThread[], tree: ThreadTree, turns: Record<string, OlfTurn>): AgentRow[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const kids = (id: string) => tree.kids.get(id) || [];
  const works = (id: string): boolean => turnLive(turns[id]) || kids(id).some((kid) => works(kid.id));
  const rows: AgentRow[] = [];
  const add = (id: string, level: number, since: string) => {
    rows.push({ id, thread: byId.get(id), turn: turns[id], level });
    for (const kid of kids(id)) if (kid.created >= since || works(kid.id)) add(kid.id, level + 1, since);
  };
  for (const id of Object.keys(turns)) {
    if (!turnLive(turns[id]) || threadsAbove(tree, id).some((up) => turnLive(turns[up.id]))) continue;
    add(id, 0, byId.get(id)?.messages.filter((row) => row.by.role === "director").pop()?.created || "");
  }
  return rows;
}

/** The shot that shows a thread: the first one that it cites, else the one that it is about, else that of the nearest thread above it. None: no page of a shot has it. */
export function threadShot(show: OlfShow, tree: ThreadTree, thread: OlfThread): string | undefined {
  for (const one of [thread, ...threadsAbove(tree, thread.id)]) {
    const shot = one.messages.flatMap((row) => row.cites).find((cite) => episodeOf(show, cite.shot))?.shot || (one.shot && episodeOf(show, one.shot) ? one.shot : "");
    if (shot) return shot;
  }
  return undefined;
}

/** An npm spec in two parts: "@scope/name@1.2.3" gives ["@scope/name", "1.2.3"]. */
export function packageParts(spec: string): [string, string] {
  const at = spec.lastIndexOf("@");
  return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, ""];
}

/**
 * The agent that the composer offers ("" is No agent): in a thread, the one that answered there last
 * (its turn, else the newest message by an agent of this computer), else the one this computer remembers.
 * Only an agent that is ready counts: one that needs its adapter is never started by a default.
 */
export function offeredAgent(agents: readonly OlfAgent[], thread: OlfThread | undefined, turn: OlfTurn | undefined, remembered: string): string {
  const ready = agents.filter((agent) => agent.ready);
  if (turn && ready.some((agent) => agent.id === turn.agent)) return turn.agent;
  const names = new Map(ready.map((agent) => [agent.name, agent.id]));
  const last = [...(thread?.messages || [])].reverse().find((row) => ownWords(row) && names.has(row.by.name)); // not an agent of another thread
  if (last) return names.get(last.by.name) || "";
  return ready.some((agent) => agent.id === remembered) ? remembered : "";
}

/**
 * What a screen reader hears when turns change: a start and an end, never a step. Each line names the
 * agent and the thread (`title`; "" for a deleted thread, which is no news). A helper (`boss` gives the thread it works for, else "") is news only
 * when it failed, or when it was stopped alone (its boss was not stopped or deleted too): its good end
 * is in its boss's answer.
 */
export function turnNews(before: Record<string, OlfTurn>, after: Record<string, OlfTurn>, title: (thread: string) => string, boss: (thread: string) => string = () => ""): string {
  const lines: string[] = [];
  for (const thread of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, now] = [before[thread], after[thread]];
    const name = title(thread);
    const where = `in ${name}`;
    const up = boss(thread);
    if (!name || (up && now?.state !== "failed" && (now?.state !== "stopped" || after[up]?.state === "stopped" || !title(up)))) continue;
    if (!turnLive(was) && turnLive(now)) lines.push(`${now.name} is working ${where}.`);
    else if (turnLive(was) && !now) lines.push(`${was.name} answered ${where}.`);
    else if (turnLive(was) && now?.state === "stopped") lines.push(`${now.name} stopped ${where}.`);
    else if (now?.state === "failed" && (turnLive(was) || !was || was.error !== now.error)) lines.push(`${now.name} could not answer ${where}: ${now.error}`);
  }
  return lines.join(" ");
}

/** The number that the next citation of a thread gets (numbers are never used again, also after a delete). */
export function nextCite(thread: OlfThread | undefined): number {
  return thread?.next_cite || Math.max(0, ...(thread?.messages.flatMap((message) => message.cites.map((cite) => cite.n)) || [])) + 1;
}

/** Where the composer's text has a token `[n]` of one of its `count` citations (numbered from `first`). */
export type CiteSpan = { start: number; end: number; place: number };
export function citeSpans(text: string, first: number, count: number): CiteSpan[] {
  return [...text.matchAll(/\[(\d+)\]/g)].flatMap((match) => {
    const place = Number(match[1]) - first + 1;
    return place >= 1 && place <= count ? [{ start: match.index, end: match.index + match[0].length, place }] : [];
  });
}

/**
 * A place beside a chip, never in it: a press or a tap inside `[n]` goes to its nearer side, or to
 * `side` (the end of a selection that takes the whole chip).
 */
export function chipCaret(spans: readonly CiteSpan[], at: number, side?: "start" | "end"): number {
  const span = spans.find((one) => at > one.start && at < one.end);
  return !span ? at : side ? span[side] : at - span.start <= span.end - at ? span.start : span.end;
}

/**
 * What a key does at a chip of the composer: a chip acts as one character. ← and → step over it;
 * Backspace after it or Delete before it removes its `[n]`, and its citation when no other `[n]` of it
 * is left (the later numbers then move down by one). Null: the key is the browser's own.
 */
export function chipKey(text: string, first: number, count: number, at: number, key: string): { text: string; caret: number; place: number | null } | null {
  const spans = citeSpans(text, first, count);
  const side = key === "ArrowLeft" || key === "Backspace" ? "end" : "start";
  const span = spans.find((one) => one[side] === at);
  if (!span || !["ArrowLeft", "ArrowRight", "Backspace", "Delete"].includes(key)) return null;
  if (key.startsWith("Arrow")) return { text, caret: key === "ArrowLeft" ? span.start : span.end, place: null };
  const [before, after] = [text.slice(0, span.start), text.slice(span.end)];
  if (citeSpans(before + after, first, count).some((one) => one.place === span.place)) return { text: before + after, caret: span.start, place: null };
  const down = (part: string) => citeTokens(part, first, count, (other) => first + other - (other > span.place ? 2 : 1));
  return { text: down(before) + down(after), caret: down(before).length, place: span.place };
}

/**
 * A director's message as the composer's draft, to correct it: its words with `[n]` for each citation
 * (renumbered from `first`, the thread's next number), and its citations as they were sent.
 */
export function editDraft(message: OlfMessage, first: number): { text: string; cites: OlfDraftCite[] } {
  const place = (n: number) => message.cites.findIndex((cite) => cite.n === n);
  const text = message.parts.map((part) => (typeof part === "string" ? part : `[${first + place(part.cite)}]`)).join("");
  // Each field as the engine keeps it (a range, a place in the cut, a point), less what it adds itself.
  const cites = message.cites.map((cite) => Object.fromEntries(Object.entries(cite).filter(([key]) => !["n", "shot", "duration", "gone", "changed"].includes(key))) as unknown as OlfDraftCite);
  return { text, cites };
}

/**
 * The composer's text as a message's parts: a token `[n]` of one of its `count` citations (numbered
 * from `first`) becomes `{cite: k}`, k its place in the message; any other text stays text.
 */
export function draftParts(text: string, first: number, count: number): (string | { cite: number })[] {
  const parts: (string | { cite: number })[] = [];
  for (const [i, piece] of text.split(/(\[\d+\])/).entries()) {
    const place = i % 2 ? Number(piece.slice(1, -1)) - first + 1 : 0;
    if (place >= 1 && place <= count) parts.push({ cite: place });
    else if (piece && typeof parts[parts.length - 1] === "string") parts[parts.length - 1] += piece;
    else if (piece) parts.push(piece);
  }
  return parts;
}

/**
 * The composer's text with each token of its `count` citations (numbered from `first`) changed by
 * `to(place)`: a new number, or null to remove the token (and the space before it). Other text stays.
 */
export function citeTokens(text: string, first: number, count: number, to: (place: number) => number | null): string {
  return text.replace(/( ?)\[(\d+)\]/g, (whole, space: string, n: string) => {
    const place = Number(n) - first + 1;
    if (place < 1 || place > count) return whole;
    const next = to(place);
    return next === null ? "" : `${space}[${next}]`;
  });
}

/**
 * The messages of review threads as the notes that the director view shows, oldest first: one for each
 * picture that a message cites. A corrected message and a message with no citation are left out.
 */
export function threadNotes(threads: readonly OlfThread[]): OlfNote[] {
  const notes = threads.flatMap((thread) =>
    thread.messages
      .filter((message) => !message.replaced_by)
      .flatMap((message) => {
        const pictures = new Map<string, OlfCite[]>();
        for (const cite of message.cites) {
          const key = `${cite.take} ${cite.time} ${cite.end} ${cite.sound ? cite.n : ""}`; // one picture: the same frame or range
          pictures.set(key, [...(pictures.get(key) || []), cite]);
        }
        return [...pictures.values()].map((cites, i): OlfNote => {
          const { shot, take, kind, time, end, until, duration, output, size, sound, cut, n } = cites[0];
          const by = message.by.name || (message.by.role === "director" ? "Director" : "Agent");
          const marks = cites.flatMap((cite) => (cite.mark ? [{ ...cite.mark, n: cite.n } as OlfMark] : []));
          const id = i ? `${message.id}-${i}` : message.id;
          const settled = Boolean(thread.settled_at);
          return { id, thread: thread.id, message: message.id, by, text: message.text, shot, take, kind, time, end, until, duration, output, size: size || [16, 9], hidden: message.hidden, settled, created: message.created, marks, ...(sound ? { sound, n, cut } : {}) };
        });
      }),
  );
  return notes.sort((a, b) => a.created.localeCompare(b.created));
}

/**
 * How many open notes a shot has: one for each picture of it that a message cites, and one for a thread on it whose notes
 * cite nothing ("Too dark, make it morning"). A settled or hidden one is not open (`isSettled`).
 *
 * Bug fixed before release (first occurrence, found in a review, 0 reports, COREPRODUC-1044): a note that cites nothing did
 * not count, so one press approved the shot that it wants to change.
 */
export function openNotes({ notes, threads, tree }: { notes: readonly OlfNote[]; threads: readonly OlfThread[]; tree: ThreadTree }, shot: string): number {
  const open = threads.filter((thread) => !isSettled(tree, thread));
  const cited = notes.filter((note) => note.shot === shot && !note.hidden && open.some((thread) => thread.id === note.thread));
  const plain = open.filter((thread) => thread.shot === shot && !notes.some((note) => note.thread === thread.id && note.shot === shot) && thread.messages.some((row) => row.by.role === "director"));
  return cited.length + plain.length;
}

/** True while the note's take still has the picture that the agent marked. */
export function noteLive(show: OlfShow, note: OlfNote): boolean {
  return Boolean(note.output) && show.takes[note.take]?.output === note.output;
}

/**
 * Seconds past the playhead that the player seeks to: Chromium cuts a seek to whole microseconds, so a
 * seek to a frame's exact start showed the frame before it (40 % of the paused positions). The engine
 * finds an agent's frame at the same place (`vinci_olf.marks.NUDGE`).
 */
export const NUDGE = 1e-5;

/** True when a note is on the picture at `offset` seconds in `take`. A keyframe has one picture, and a cited sound has none. */
export function noteCovers(note: Pick<OlfNote, "take" | "kind" | "time" | "until" | "sound">, take: string, offset: number): boolean {
  if (note.take !== take || note.sound) return false;
  if (note.kind === "keyframe") return true;
  return offset + NUDGE >= note.time && offset + NUDGE < note.until;
}

/**
 * Where a note's marks first show on a cut's timeline, or null when the cut plays no part of them. A
 * range that starts in a fade opens after it, where its picture is clear.
 */
export function noteStart(cut: OlfCut, note: OlfNote): number | null {
  return noteSpan(cut, note)?.[0] ?? null;
}

/**
 * Where a note's marks show on a cut's timeline: the second they first show (as `noteStart`) and the
 * second after its last frame in that clip, or null when the cut plays no part of them. A range chip
 * plays this span.
 */
export function noteSpan(cut: OlfCut, note: Pick<OlfNote, "take" | "kind" | "time" | "until">): [number, number] | null {
  for (const [i, clip] of cut.clips.entries()) {
    if (clip.take !== note.take) continue;
    const next = cut.clips[i + 1];
    const end = clip.in + Math.min(clip.length, next ? next.start - clip.start : clip.length); // the next clip wins in its fade
    const [first, last] = note.kind === "keyframe" ? [clip.in, end] : [Math.max(note.time, clip.in), Math.min(note.until, end)];
    if (last - first < 2 * NUDGE) continue;
    const clear = clip.in + (clip.transition === "fade" && i ? FADE : 0);
    return [clip.start + (clear < last - 2 * NUDGE ? Math.max(first, clear) : first) - clip.in, clip.start + last - clip.in];
  }
  return null;
}

/**
 * Where a draft citation shows in the viewer: the place in the cut where the director cited it (a cut
 * can play a take twice) while that place still shows this frame, else as `noteStart`. Null: nowhere.
 */
export function draftStart(cut: OlfCut, cite: OlfDraftCite): number | null {
  const at = cite.cut?.time ?? -1;
  const fps = cut.format.fps || 24;
  const same = cut.clips.some((clip) => clip.take === cite.take && at >= clip.start - NUDGE && at < clip.start + clip.length && (cite.kind === "keyframe" || Math.abs(clip.in + at - clip.start - cite.time) < 1 / fps));
  return same ? at : noteStart(cut, cite as unknown as OlfNote);
}

/**
 * The range that **Range** opens: whole frames from the frame at `seconds`, one second long (the
 * whole cut when it is shorter), moved back when the cut ends sooner.
 *
 * Returns:
 *   The first frame and the frame after the last one, counted in the cut's frames.
 */
export function rangeAt(cut: OlfCut, seconds: number): [number, number] {
  const fps = cut.format.fps || 24;
  const frames = Math.max(Math.round(cut.duration * fps), 1);
  const length = Math.min(Math.round(fps), frames);
  const first = Math.min(Math.max(Math.floor((seconds + NUDGE) * fps), 0), frames - length);
  return [first, first + length];
}

/**
 * The part of each clip that a range of a cut plays, in order: one citation each, as the engine keeps
 * a range (`time` and `end` the starts of its first and last frame in the take, `until` the start of
 * the frame after it; `end` is null for one frame). The trims count, and in a fade the clip that comes
 * in owns the time, as in `noteStart`. A keyframe clip is its one picture.
 *
 * Args:
 *   cut: What the viewer plays (a cut, or a take as a cut of one clip).
 *   from: The cut's second where the range starts (a frame's start).
 *   to: The cut's second after its last frame.
 */
export function rangeParts(cut: OlfCut, from: number, to: number): { clip: OlfClip; at: number; time: number; end: number | null; until: number }[] {
  const fps = cut.format.fps || 24;
  return cut.clips.flatMap((clip, i) => {
    const next = cut.clips[i + 1];
    const [start, stop] = [Math.max(from, clip.start), Math.min(to, clip.start + clip.length, next ? next.start : Infinity)];
    // The cut's frames that show this clip: a clip can start or stop inside a frame, and that frame is of the clip at its start.
    const [a, b] = [start, stop].map((seconds) => Math.ceil((seconds - NUDGE) * fps));
    if (b <= a) return [];
    if (clip.kind === "keyframe") return [{ clip, at: a / fps, time: 0, end: null, until: 0.001 }];
    const [first, last] = [a, b - 1].map((n) => Math.floor((clip.in + n / fps - clip.start + NUDGE) * fps)); // the take's frames that the viewer shows there
    return [{ clip, at: a / fps, time: first / fps, end: last > first ? last / fps : null, until: (last + 1) / fps }];
  });
}
