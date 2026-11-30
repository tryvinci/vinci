/**
 * Video page rules (Higgsfield Video).
 *
 * Membership is `modelsFor("video")` (text-to-video, then image-to-video).
 * Preset cards are those catalog rows (no invented effect names).
 * Resolution tiles are catalog resolutions (the provider's default first picked); Quality tiles are
 * `constraints.qualities` of a sign-in row. Duration tiles are the Studio list
 * already used on the inspector, clipped by `max_duration`.
 * Extend copies the clip's last frame plus the run's own settings.
 */

import { takesEndFrame, takesReferences } from "./model-inputs";
import { fitToModel } from "./canvas-node";
import { modelsFor, optionDefault, tieBreakAvailability, withoutMockWhenConnected } from "./model-capabilities";
import { filterMentions, insertMention, mentionOpen, type MentionRow } from "./library";

export type { MentionRow };
export { filterMentions, insertMention, mentionOpen };

export type VideoModel = {
  id: string;
  display_name: string;
  provider: string;
  capabilities: string[];
  available?: boolean;
  pricing?: { amount?: number; unit?: string; currency?: string; option_prices?: Record<string, number> };
  constraints?: {
    aspect_ratios?: string[];
    resolutions?: string[];
    qualities?: string[]; // quality levels a sign-in row lists (Veo 3.1 basic/high/ultra)
    defaults?: Record<string, string>; // the provider's default resolution and quality
    max_input_images?: number | null;
    max_duration?: number;
    durations?: number[];
    end_frame?: boolean; // the hosted catalog lists an end image (COREPRODUC-667)
    max_references?: number; // open reference images the model takes
  };
  quality_tier?: string;
  status?: string;
};

/** The Video page's input modes (COREPRODUC-667). */
export type VideoRefMode = "start" | "start-end" | "refs";
export const VIDEO_REF_MODES: { mode: VideoRefMode; label: string }[] = [
  { mode: "start", label: "Start frame" },
  { mode: "start-end", label: "Start + End" },
  { mode: "refs", label: "References" },
];

export type VideoFeedItem = {
  id: string;
  assetId: string;
  prompt: string;
  modelId: string;
  createdAt: string;
  favorite: boolean;
  pending?: boolean;
  mediaKind: string;
  duration?: string;
  aspect?: string;
  resolution?: string;
  seed?: string;
  steps?: string;
  posterId?: string;
};

export type VideoControls = {
  duration: boolean;
  aspect: boolean;
  quality: boolean;
  audio: boolean;
  endFrame: boolean;
  advanced: boolean;
};

export type VideoRun = {
  id?: string;
  state?: string;
  outputs?: string[];
  created_at?: string;
  inputs?: {
    prompt?: unknown;
    model_id?: unknown;
    duration?: unknown;
    aspect_ratio?: unknown;
    resolution?: unknown;
    seed?: unknown;
    steps?: unknown;
  };
  skill?: string;
  workflow?: { nodes?: { model_id?: string; capability?: string }[] };
};

/** `poster_id`: the hosted Studio's first-frame JPEG (COREPRODUC-801); the local daemon has none. */
export type VideoAsset = { id: string; mime?: string; kind?: string; width?: number; height?: number; poster_id?: string };

export type LibraryRow = {
  id?: string;
  asset_id?: string;
  prompt?: string;
  model_id?: string;
  saved_at?: string;
  run_completed_at?: string;
  favorite?: boolean;
  media_kind?: string;
  mime?: string;
  trashed_at?: string | null;
  duration?: unknown;
  aspect_ratio?: unknown;
  resolution?: unknown;
  /** The run inputs the daemon saved with the file. The settings are here, not on the row. */
  params?: Record<string, unknown>;
};


export type VideoExtend = {
  clipId: string;
  prompt: string;
  modelId: string;
  duration: string;
  aspect: string;
  resolution: string;
  seed: string;
  steps: string;
};

export type VideoPresetDefaults = {
  modelId: string;
  duration: string;
  aspect: string;
  resolution: string;
};

/** Higgsfield Video empty strip: prompt, preset, generate. */
export const VIDEO_HOW_STEPS = [
  { n: "1", title: "Write a prompt", copy: "Describe the clip. Type @ to mention a person, place, or prop." },
  { n: "2", title: "Pick a model", copy: "Press Change to pick a model. The form follows that model." },
  { n: "3", title: "Generate", copy: "The price is on the button. The clip shows up in History." },
] as const;

/** Duration tiles already used by Studio. Do not add values the catalog cannot run. */
export const VIDEO_DURATION_PICKS = [3, 5, 6, 8, 10, 15] as const;

/** No Video model edits a region and the panel has no edit input, so there is no Edit tab (COREPRODUC-647). */
export const VIDEO_TABS = ["Create", "Motion control"] as const;

/** Families taken from catalog ids / display names. No invented labels. */
const FAMILIES: [string, string][] = [
  ["kling", "Kling"],
  ["wan", "Wan"],
  ["seedance", "Seedance"],
  ["hailuo", "Hailuo"],
  ["veo", "Veo"],
  ["dop", "DoP"],
];

/**
 * Models that belong on the Video page.
 *
 * `modelsFor("video")` keeps text-to-video and image-to-video. Stills stay out.
 * Mock is hidden when `connectedProviders` includes a real provider.
 * `availability` breaks ties only after the modelsFor rank.
 *
 * Args:
 *   models: Catalog rows.
 *   connectedProviders: Doctor ids. Omit to keep every provider in `models`, including mock.
 *   availability: Lower is more usable. Omit to keep modelsFor order.
 * Returns:
 *   Video rows for the picker and the preset overlay.
 */
export function videoModels(
  models: readonly VideoModel[],
  connectedProviders?: readonly string[],
  availability?: (row: VideoModel) => number,
): VideoModel[] {
  const providers = connectedProviders?.length
    ? connectedProviders
    : [...new Set(models.map((row) => row.provider).filter(Boolean))];
  let listed = modelsFor("video", providers, models);
  if (connectedProviders) listed = withoutMockWhenConnected(listed, connectedProviders);
  if (availability) listed = tieBreakAvailability("video", listed, availability);
  return listed;
}

/** True when the row is a video generator. */
export function isVideoModel(model: VideoModel | undefined): boolean {
  const caps = model?.capabilities || [];
  return caps.includes("t2v") || caps.includes("i2v");
}

/**
 * Duration tiles for a model: Studio picks that fit `max_duration`. A model whose catalog row
 * lists the exact lengths it takes (`durations`, from the provider's API docs) shows only those:
 * all of them when there are few (Kling 2.6: 5, 10), else the Studio picks among them.
 *
 * Args:
 *   max: Catalog max duration in seconds.
 *   allowed: Catalog `durations`, the exact lengths the model takes (empty: any up to max).
 */
export function durationOptions(max: number, allowed: readonly number[] = []): number[] {
  if (allowed.length) {
    if (allowed.length <= VIDEO_DURATION_PICKS.length) return [...allowed];
    // The longest length stays a tile: Seedance 2.5 runs 30s, but the tiles stopped at 15s (COREPRODUC-642).
    const picks = VIDEO_DURATION_PICKS.filter((n) => allowed.includes(n));
    const top = Math.max(...allowed);
    return picks.includes(top as (typeof VIDEO_DURATION_PICKS)[number]) ? picks : [...picks, top];
  }
  const cap = Number(max || 0);
  if (!cap) return [];
  const picks = VIDEO_DURATION_PICKS.filter((n) => n <= cap);
  if (!picks.length) return [cap];
  return [...new Set(picks)];
}

/**
 * Duration pills for a canvas video node: the Video page's tiles for its model, and the length the
 * run sends (fitted as `fitToModel` does), or "" when that is not a tile (a template reads the page).
 * Bug fixed (first seen 2026-11-13 production crawl, confirmed 2026-11-14, COREPRODUC-649): a Video
 * Gen node had no duration control, so the canvas always sent 5 s and could not make a 10 s clip.
 *
 * Args:
 *   model: The node's catalog row.
 *   asked: The node's `duration` param.
 * Returns:
 *   The tiles as strings ("5", "10") and the one picked.
 */
export function nodeDurations(model: Pick<VideoModel, "constraints"> | undefined, asked: unknown): { options: string[]; value: string } {
  const options = durationOptions(Number(model?.constraints?.max_duration || 0), model?.constraints?.durations).map(String);
  const value = String(fitToModel({ duration: asked }, model?.constraints).duration ?? "");
  return { options, value: options.includes(value) ? value : "" };
}

/**
 * Closest catalog aspect to a start-frame size.
 *
 * Args:
 *   width: Frame width.
 *   height: Frame height.
 *   ratios: Catalog aspect strings (`16:9`).
 */
export function closestAspect(width: number, height: number, ratios: readonly string[]): string {
  if (!width || !height || !ratios.length) return ratios[0] || "";
  const value = width / height;
  let best = ratios[0];
  let diff = Infinity;
  for (const ratio of ratios) {
    const parts = ratio.split(":");
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (!a || !b) continue;
    const d = Math.abs(value - a / b);
    if (d < diff) {
      diff = d;
      best = ratio;
    }
  }
  return best;
}

/** True when pricing already includes an audio unit. */
export function hasAudio(model: VideoModel | undefined): boolean {
  return (model?.pricing?.unit || "").toLowerCase().includes("audio");
}

/** True when the model takes an end frame: the catalog flag, else a first-last id. */
export function supportsEndFrame(model: VideoModel | undefined): boolean {
  return Boolean(model) && takesEndFrame(model as VideoModel);
}

/**
 * Why a model cannot take an input mode, or "" when it can. A mode it cannot take is grayed out,
 * with this as its hint (COREPRODUC-667: Siddhant's call, not hidden as Magnific does).
 *
 * Args:
 *   model: The selected model.
 *   mode: Start frame, Start + End, or References.
 */
export function refModeBlock(model: VideoModel | undefined, mode: VideoRefMode): string {
  const name = model?.display_name || "This model";
  if (!model) return "Pick a model first.";
  if (mode === "refs") return takesReferences(model) ? "" : `${name} takes no reference images.`;
  if (!(model.capabilities || []).includes("i2v")) return `${name} takes no start frame.`;
  if (mode === "start-end" && !supportsEndFrame(model)) return `${name} takes a start frame only, no end frame.`;
  return "";
}

/** The mode to keep after a model change: the same one if the model takes it, else the first it takes. */
export function fitRefMode(model: VideoModel | undefined, mode: VideoRefMode): VideoRefMode {
  if (!refModeBlock(model, mode)) return mode;
  return VIDEO_REF_MODES.find((row) => !refModeBlock(model, row.mode))?.mode || mode;
}

/** i2v-only models need a start frame (or an Extend last frame). */
export function needsStartFrame(model: VideoModel | undefined): boolean {
  const caps = model?.capabilities || [];
  return caps.includes("i2v") && !caps.includes("t2v");
}

/**
 * Why Generate is off on the Video page, or "" when it can run. The reason shows under the button
 * (COREPRODUC-638: an empty prompt ran a hidden default; Hailuo was off with no reason).
 *
 * Args:
 *   model: The selected model.
 *   page: The prompt, the start frame, the Extend clip and whether Extend is on.
 */
export function videoBlock(
  model: VideoModel | undefined,
  page: { prompt: string; startId?: string | null; clipId?: string | null; extendMode?: boolean },
): string {
  if (page.extendMode) return page.clipId || page.startId ? "" : "Add a clip or its last frame.";
  if (needsStartFrame(model) && !page.startId) return "This model needs a start frame. Add one above.";
  // Animating a start frame may leave the prompt empty; everything else needs one.
  if (!page.prompt.trim() && !(page.startId && (model?.capabilities || []).includes("i2v"))) return "Describe the shot first.";
  return "";
}

/**
 * Which left-panel tiles the selected model supports.
 *
 * Args:
 *   model: Catalog row.
 */
export function visibleVideoControls(model: VideoModel | undefined): VideoControls {
  return {
    duration: durationOptions(Number(model?.constraints?.max_duration || 0), model?.constraints?.durations).length > 0,
    aspect: Boolean(model?.constraints?.aspect_ratios?.length),
    quality: Boolean(model?.constraints?.resolutions?.length),
    audio: hasAudio(model),
    endFrame: supportsEndFrame(model),
    advanced: true,
  };
}

/**
 * Family tab label from the catalog name. Falls back to the provider.
 *
 * Args:
 *   model: Catalog row.
 */
export function modelFamily(model: VideoModel | undefined): string {
  const blob = `${model?.id || ""} ${model?.display_name || ""}`.toLowerCase();
  for (const [needle, label] of FAMILIES) {
    if (blob.includes(needle)) return label;
  }
  if (model?.provider === "mock") return "Mock";
  return model?.provider || "All";
}

/**
 * Overlay tabs: All, then families that exist in this catalog.
 *
 * Args:
 *   models: Video rows.
 */
export function presetTabs(models: readonly VideoModel[]): string[] {
  const seen: string[] = [];
  for (const row of models) {
    const family = modelFamily(row);
    if (!seen.includes(family)) seen.push(family);
  }
  return ["All", ...seen];
}

/**
 * Overlay filter chips derived from the catalog (no invented style tags).
 *
 * Args:
 *   models: Video rows.
 */
export function presetFilterChips(models: readonly VideoModel[]): string[] {
  const chips = ["All"];
  if (models.some((row) => (row.capabilities || []).includes("t2v"))) chips.push("t2v");
  if (models.some((row) => (row.capabilities || []).includes("i2v"))) chips.push("i2v");
  if (models.some((row) => hasAudio(row))) chips.push("Audio");
  if (models.some((row) => modelBadges(row).includes("New"))) chips.push("New");
  if (models.some((row) => modelBadges(row).includes("Beta"))) chips.push("Beta");
  return chips;
}

/**
 * Filter overlay cards by tab, chip, and search.
 *
 * Args:
 *   models: Video rows.
 *   tab: Family tab (`All` or a family).
 *   chip: Capability chip.
 *   query: Typed search.
 */
export function filterPresets(
  models: readonly VideoModel[],
  tab: string,
  chip: string,
  query: string,
): VideoModel[] {
  const q = query.trim().toLowerCase();
  return models.filter((row) => {
    if (tab !== "All" && modelFamily(row) !== tab) return false;
    const caps = row.capabilities || [];
    const badges = modelBadges(row);
    if (chip === "t2v" && !caps.includes("t2v")) return false;
    if (chip === "i2v" && !caps.includes("i2v")) return false;
    if (chip === "Audio" && !hasAudio(row)) return false;
    if (chip === "New" && !badges.includes("New")) return false;
    if (chip === "Beta" && !badges.includes("Beta")) return false;
    if (!q) return true;
    const blob = `${row.display_name} ${row.provider} ${row.id}`.toLowerCase();
    return blob.includes(q);
  });
}

/**
 * Fill the form from a picked catalog model. Prompt stays as typed.
 *
 * Args:
 *   model: Catalog row.
 */
export function applyPreset(model: VideoModel | undefined): VideoPresetDefaults {
  if (!model) return { modelId: "", duration: "", aspect: "", resolution: "" };
  const durs = durationOptions(Number(model.constraints?.max_duration || 0), model.constraints?.durations);
  const ratios = model.constraints?.aspect_ratios || [];
  const res = model.constraints?.resolutions || [];
  return {
    modelId: model.id,
    duration: durs.includes(5) ? "5" : String(durs[0] || ""),
    aspect: ratios[0] || "",
    resolution: optionDefault(model, "resolution", res),
  };
}

/**
 * Preset values only for the settings the model cannot use, so the settings a person chose stay.
 *
 * Args:
 *   model: The video model.
 *   current: The duration, aspect and resolution set now.
 * Returns:
 *   applyPreset's value for each setting that is empty or not in the model's lists; nothing for the others.
 */
export function presetFixes(
  model: VideoModel | undefined,
  current: { duration: string; aspect: string; resolution: string },
): Partial<VideoPresetDefaults> {
  const preset = applyPreset(model);
  const durs = durationOptions(Number(model?.constraints?.max_duration || 0), model?.constraints?.durations).map(String);
  const fits = (value: string, list: readonly string[]) => Boolean(value) && (!list.length || list.includes(value));
  return {
    ...(fits(current.duration, durs) ? {} : { duration: preset.duration }),
    ...(fits(current.aspect, model?.constraints?.aspect_ratios || []) ? {} : { aspect: preset.aspect }),
    ...(fits(current.resolution, model?.constraints?.resolutions || []) ? {} : { resolution: preset.resolution }),
  };
}

/** New / Beta badges from the catalog id or display name. */
export function modelBadges(model: VideoModel | undefined): string[] {
  const blob = `${model?.id || ""} ${model?.display_name || ""}`.toLowerCase();
  const badges: string[] = [];
  if (/\bnew\b/.test(blob)) badges.push("New");
  if (blob.includes("beta") || blob.includes("preview")) badges.push("Beta");
  return badges;
}

/** First ready video model (mock in demo), else the first row. */
export function defaultVideoModelId(
  models: readonly VideoModel[],
  ready: (model: VideoModel) => boolean,
): string {
  const rows = videoModels(models);
  return rows.find((row) => ready(row))?.id || rows[0]?.id || "";
}

/**
 * Build feed cards from GET /library items. Newest first. Video only. Skip trash.
 *
 * Args:
 *   items: Library index rows.
 */
export function feedFromLibrary(items: readonly LibraryRow[]): VideoFeedItem[] {
  const rows: VideoFeedItem[] = [];
  for (const item of items) {
    if (item.trashed_at) continue;
    const kind = item.media_kind || (item.mime?.startsWith("video/") ? "video" : "image");
    if (kind !== "video") continue;
    const assetId = item.asset_id || item.id || "";
    if (!assetId) continue;
    rows.push({
      id: item.id || assetId,
      assetId,
      prompt: String(item.prompt || ""),
      modelId: String(item.model_id || ""),
      createdAt: item.saved_at || item.run_completed_at || "",
      favorite: Boolean(item.favorite),
      mediaKind: "video",
      // Bug fixed (first occurrence 2026-11-19, COREPRODUC-729 e2e; 0 user reports): the daemon keeps the
      // settings in `params`, so a local card had no length or aspect, and Extend did not fill them.
      duration: String(item.params?.duration ?? item.duration ?? ""),
      aspect: String(item.params?.aspect_ratio ?? item.aspect_ratio ?? ""),
      resolution: String(item.params?.resolution ?? item.resolution ?? ""),
      seed: String(item.params?.seed ?? ""),
      steps: String(item.params?.steps ?? ""),
    });
  }
  rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return rows;
}

/**
 * Fallback when /library is missing: video outputs from /runs + /assets.
 *
 * Args:
 *   runs: Daemon run list (oldest first).
 *   assets: Asset index.
 */
export function feedFromRuns(runs: readonly VideoRun[], assets: readonly VideoAsset[]): VideoFeedItem[] {
  const byId = new Map(assets.map((row) => [row.id, row]));
  const rows: VideoFeedItem[] = [];
  for (const run of runs) {
    const prompt = String(run.inputs?.prompt || "");
    const modelId = String(
      run.inputs?.model_id || run.workflow?.nodes?.find((n) => n.model_id)?.model_id || "",
    );
    for (const assetId of run.outputs || []) {
      const asset = byId.get(assetId);
      const mime = asset?.mime || "";
      if (!mime.startsWith("video/") && asset?.kind !== "video") continue;
      rows.push({
        id: `${run.id || "run"}:${assetId}`,
        assetId,
        prompt,
        modelId,
        createdAt: run.created_at || "",
        favorite: false,
        mediaKind: "video",
        duration: run.inputs?.duration == null ? "" : String(run.inputs.duration),
        aspect: run.inputs?.aspect_ratio == null ? "" : String(run.inputs.aspect_ratio),
        resolution: run.inputs?.resolution == null ? "" : String(run.inputs.resolution),
        seed: run.inputs?.seed == null ? "" : String(run.inputs.seed),
        steps: run.inputs?.steps == null ? "" : String(run.inputs.steps),
        ...(asset?.poster_id ? { posterId: asset.poster_id } : {}),
      });
    }
  }
  return rows.reverse();
}

/**
 * Pending cards sit above completed rows while a run is in flight.
 *
 * Args:
 *   items: Completed feed.
 *   pending: How many Generate slots are running.
 */
export function withPendingCards(items: readonly VideoFeedItem[], pending: number): VideoFeedItem[] {
  const count = Math.max(0, Math.min(4, Math.floor(pending)));
  if (!count) return items.slice();
  const cards: VideoFeedItem[] = [];
  for (let i = 0; i < count; i += 1) {
    cards.push({
      id: `pending-${i}`,
      assetId: "",
      prompt: "",
      modelId: "",
      createdAt: "",
      favorite: false,
      pending: true,
      mediaKind: "video",
    });
  }
  return cards.concat(items);
}

/** Catalog price. Unknown price stays 0. */
export function generateCost(amount: number | undefined): number {
  return Number(amount || 0);
}

/**
 * Extend a History clip: last-frame slot is filled by the page; settings come from the card.
 *
 * Args:
 *   item: Feed card.
 */
export function extendFromItem(item: VideoFeedItem): VideoExtend {
  return {
    clipId: item.assetId,
    prompt: item.prompt,
    modelId: item.modelId,
    duration: item.duration || "",
    aspect: item.aspect || "",
    resolution: item.resolution || "",
    seed: item.seed || "",
    steps: item.steps || "",
  };
}

/** Toggle an id in the local favorite set. */
export function toggleFavorite(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((row) => row !== id) : [...ids, id];
}

/** Apply local favorite ids onto feed rows. */
export function applyFavorites(items: readonly VideoFeedItem[], ids: readonly string[]): VideoFeedItem[] {
  const set = new Set(ids);
  return items.map((row) => ({ ...row, favorite: row.favorite || set.has(row.id) || set.has(row.assetId) }));
}
