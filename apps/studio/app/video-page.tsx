"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RunClock } from "../lib/progress";
import type { RunAction, RunProblem } from "./ui/plain-text";
import { clipPrice } from "../lib/canvas-node";
import { daemonHasPath } from "../lib/daemon-routes";
import { finishedRunsKey } from "../lib/image-page";
import { withProject } from "../lib/projects";
import { money } from "../lib/model-capabilities";
import { ImageFeed, useFeedTrash } from "./image-feed";
import { VideoPanel, type PendingRef } from "./video-panel";
import { VideoPresetOverlay } from "./video-preset-overlay";
import { plainError } from "./ui/plain-text";
import { usePasteFile } from "./ui/focus";
import {
  VIDEO_HOW_STEPS,
  applyFavorites,
  applyPreset,
  fitRefMode,
  closestAspect,
  defaultVideoModelId,
  extendFromItem,
  feedFromLibrary,
  feedFromRuns,
  generateCost,
  videoBlock,
  presetFixes,
  toggleFavorite,
  videoModels,
  withPendingCards,
  type LibraryRow,
  type MentionRow,
  type VideoAsset,
  type VideoFeedItem,
  type VideoModel,
  type VideoRun,
  type VideoRefMode,
} from "../lib/video-page";

const FAV_KEY = "vinci-video-favorites";
const API = "/vinci-api";

function readFavs(): string[] {
  try {
    const raw = localStorage.getItem(FAV_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Same-origin file URL (not a host's direct `media_url`): lastFrameFile draws it on a canvas. */
function fileUrl(assetId: string): string {
  return `${API}/assets/${encodeURIComponent(assetId)}/file`;
}

/**
 * Draw the last frame of a clip. Used by Extend (Higgsfield: last frame + same settings).
 *
 * Args:
 *   url: Clip file URL.
 * Returns:
 *   A PNG file of the last decoded frame.
 */
async function lastFrameFile(url: string): Promise<File> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  video.src = url;
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("Could not read the last frame.")), 8000);
    const ok = () => {
      window.clearTimeout(timer);
      resolve();
    };
    video.onloadeddata = ok;
    video.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("Could not read the last frame."));
    };
    video.load();
  });
  const end = Number.isFinite(video.duration) && video.duration > 0.1 ? Math.max(0, video.duration - 0.05) : 0;
  if (end > 0) {
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 1500);
      video.onseeked = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.currentTime = end;
    });
  }
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth || 960;
  canvas.height = video.videoHeight || 540;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not read the last frame.");
  ctx.drawImage(video, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not read the last frame.");
  return new File([blob], "last-frame.png", { type: "image/png" });
}

/**
 * Read width/height of a still so a start frame can set aspect.
 *
 * Args:
 *   url: Still file URL.
 *   fallback: Asset width/height when the daemon already stored them.
 */
async function stillSize(
  url: string,
  fallback?: { width?: number; height?: number },
): Promise<{ width: number; height: number } | null> {
  if (fallback?.width && fallback?.height) return { width: fallback.width, height: fallback.height };
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Higgsfield Video page: left panel + History feed + Change overlay.
 *
 * Loads GET /library?tool=video when the #471 index exists; otherwise /runs.
 */
export function VideoPage({
  models,
  connected,
  availability,
  selected,
  modelId,
  onModelId,
  modelPicks,
  onPickModel,
  hosted = false,
  prompt,
  onPrompt,
  aspect,
  onAspect,
  resolution,
  onResolution,
  quality,
  onQuality,
  duration,
  onDuration,
  seed,
  onSeed,
  steps,
  onSteps,
  extendMode,
  refMode,
  onRefMode,
  onExtendMode,
  startId,
  endId,
  clipId,
  audioId,
  extraIds,
  onStart,
  onEnd,
  onClip,
  onAudio,
  onExtra,
  onRemoveStart,
  onRemoveEnd,
  onRemoveClip,
  onRemoveAudio,
  onRemoveExtra,
  audioOn,
  onAudioOn,
  motion,
  onMotion,
  motions,
  cast,
  busy,
  locked,
  clock,
  clocks,
  pendingCount,
  problem,
  problems,
  onProblemAction,
  runs,
  mediaReady = true,
  assets,
  ready,
  onGenerate,
  onIngest,
  onLog,
}: {
  models: VideoModel[];
  /** Doctor provider ids. Mock stays only when this list has no real provider. */
  connected?: readonly string[];
  /** Lower is more usable. Tiebreak after modelsFor, not a new sort. */
  availability?: (model: VideoModel) => number;
  selected?: VideoModel;
  modelId: string;
  onModelId: (id: string) => void;
  /** The model a person last picked on each page (this page, the rail flyout, All tools, Ctrl+K). Read in effects. */
  modelPicks: { readonly current: Partial<Record<string, string>> };
  /** On a host (Vinci Platform): no vinci:// link button on the cards. */
  hosted?: boolean;
  /** A person's pick on this page (picker, preset, Extend). */
  onPickModel: (id: string) => void;
  prompt: string;
  onPrompt: (value: string) => void;
  aspect: string;
  onAspect: (value: string) => void;
  resolution: string;
  onResolution: (value: string) => void;
  /** The picked quality, for a row that lists `constraints.qualities` (Veo 3.1 on Higgsfield). */
  quality: string;
  onQuality: (value: string) => void;
  duration: string;
  onDuration: (value: string) => void;
  seed: string;
  onSeed: (value: string) => void;
  steps: string;
  onSteps: (value: string) => void;
  extendMode: boolean;
  /** Start frame, Start + End, or References (COREPRODUC-667). */
  refMode: VideoRefMode;
  onRefMode: (mode: VideoRefMode) => void;
  onExtendMode: (value: boolean) => void;
  startId: string | null;
  endId: string | null;
  clipId: string | null;
  audioId: string | null;
  extraIds: string[];
  onStart: (id: string) => void;
  onEnd: (id: string) => void;
  onClip: (id: string) => void;
  onAudio: (id: string) => void;
  onExtra: (id: string) => void;
  onRemoveStart: () => void;
  onRemoveEnd: () => void;
  onRemoveClip: () => void;
  onRemoveAudio: () => void;
  onRemoveExtra: (id: string) => void;
  audioOn: boolean;
  onAudioOn: (value: boolean) => void;
  motion: string;
  onMotion: (value: string) => void;
  motions: string[];
  cast: MentionRow[];
  /** Any run in flight: the pending cards show. */
  busy: boolean;
  /** A run that is not an Image or Video Generate (canvas, Re-run) holds Generate; page runs do not (COREPRODUC-792). */
  locked: boolean;
  /** The run in flight, for the pending card's progress bar. */
  clock?: RunClock | null;
  /** One clock per pending card, one card per Video job; null: its run is not posted yet. */
  clocks?: (RunClock | null)[];
  /** Pending cards while busy: one per Video job in flight. */
  pendingCount: number;
  /** Why the last Generate was refused (above Generate), and the runs that failed (red cards). */
  problem?: RunProblem | null;
  problems?: RunProblem[];
  onProblemAction?: (action: RunAction) => void;
  runs: VideoRun[];
  /** False until the first GET /runs answered: /library waits for it, so a start asks it once. */
  mediaReady?: boolean;
  assets: VideoAsset[];
  ready: (model: VideoModel) => boolean;
  onGenerate: () => void;
  onIngest: (file: File) => Promise<{ id: string; mime?: string; width?: number; height?: number }>;
  onLog: (message: string) => void;
}) {
  const videoRows = useMemo(
    () => videoModels(models, connected, availability),
    [availability, connected, models],
  );
  const [libraryItems, setLibraryItems] = useState<LibraryRow[] | null>(null);
  const [favs, setFavs] = useState<string[]>([]);
  const [overlay, setOverlay] = useState(false);
  const didDefault = useRef(false);

  useEffect(() => {
    setFavs(readFavs());
  }, []);

  // Ask /library once the first feeds are in, then again only when a run adds outputs. Bug fixed
  // (first occurrence 2026-12-15, startup trace): [runs, busy] asked twice on each start (mount, then
  // the first GET /runs) and again when a run began.
  const doneKey = useMemo(() => finishedRunsKey(runs), [runs]);
  useEffect(() => {
    if (!mediaReady) return;
    let cancelled = false;
    (async () => {
      try {
        if (!(await daemonHasPath(API, "/library"))) {
          if (!cancelled) {
            setLibraryItems(null);
            console.info("[video-page] feed source=runs (no /library)");
          }
          return;
        }
        const res = await fetch(`${API}${withProject("/library?tool=video")}`); // the tab's project only
        if (!res.ok) {
          if (!cancelled) {
            setLibraryItems(null);
            console.info("[video-page] feed source=runs (no /library)", { status: res.status });
          }
          return;
        }
        const body = (await res.json()) as { items?: LibraryRow[] };
        if (!cancelled) {
          setLibraryItems(body.items || []);
          console.info("[video-page] feed source=library", { count: (body.items || []).length });
        }
      } catch (err) {
        if (!cancelled) {
          setLibraryItems(null);
          console.info("[video-page] feed source=runs", { err: String(err) });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doneKey, mediaReady]);

  useEffect(() => {
    if (didDefault.current || !videoRows.length) return;
    // A model a person picked stays and gets its presets. Bug fixed (first occurrence 2026-11-12,
    // reported in production, COREPRODUC-622): the page had its own "picked" flag, false on each open, so a rail
    // flyout, All tools or Ctrl+K pick, or an earlier pick here, was replaced by this default.
    const kept = modelPicks.current.video === modelId && videoRows.some((row) => row.id === modelId);
    const next = kept ? modelId : defaultVideoModelId(videoRows, ready);
    if (!next) return;
    didDefault.current = true;
    // A kept model keeps the settings chosen with it; only the ones it cannot use get its presets.
    // Bug fixed (first occurrence 2026-11-12, live UI check): each visit set the presets again.
    const row = videoRows.find((item) => item.id === next);
    const defaults = kept ? presetFixes(row, { duration, aspect, resolution }) : applyPreset(row);
    if (next !== modelId) {
      console.info("[video-page] default model", { id: next });
      onModelId(next);
    }
    if (defaults.duration) onDuration(defaults.duration);
    if (defaults.aspect && !startId) onAspect(defaults.aspect);
    if (defaults.resolution) onResolution(defaults.resolution);
  }, [aspect, duration, modelId, modelPicks, onAspect, onDuration, onModelId, onResolution, ready, resolution, startId, videoRows]);

  const ratioKey = (selected?.constraints?.aspect_ratios || []).join(",");
  // Match a new start frame's aspect once (per frame and model); then a person's pick stays. Bug fixed
  // (first occurrence 2026-11-12, live UI check): onAspect is a new function on each render, so this
  // effect ran on each render and put every aspect click back.
  const onAspectRef = useRef(onAspect);
  useEffect(() => {
    onAspectRef.current = onAspect;
  }, [onAspect]);
  const aspectFor = useRef("");
  useEffect(() => {
    if (!startId) return;
    const ratios = ratioKey ? ratioKey.split(",") : [];
    const key = `${startId}|${ratioKey}`;
    if (!ratios.length || aspectFor.current === key) return;
    const asset = assets.find((row) => row.id === startId);
    let cancelled = false;
    void stillSize(fileUrl(startId), asset).then((size) => {
      if (cancelled || !size) return;
      aspectFor.current = key;
      const next = closestAspect(size.width, size.height, ratios);
      if (next) {
        console.info("[video-page] start frame set aspect", { startId, next, w: size.width, h: size.height });
        onAspectRef.current(next);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [assets, ratioKey, startId]);

  const completed = useMemo(() => {
    const rows = libraryItems ? feedFromLibrary(libraryItems) : feedFromRuns(runs, assets);
    return applyFavorites(rows, favs);
  }, [assets, favs, libraryItems, runs]);

  const items = useMemo(() => withPendingCards(completed, busy ? pendingCount : 0), [busy, completed, pendingCount]);

  const favorite = useCallback(
    async (item: VideoFeedItem) => {
      const next = toggleFavorite(favs, item.id);
      setFavs(next);
      try {
        localStorage.setItem(FAV_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      try {
        await fetch(`${API}/library/items/${encodeURIComponent(item.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ favorite: !item.favorite }),
        });
      } catch {
        /* local heart still applies until #471 lands */
      }
      console.info("[video-page] favorite", { id: item.id, on: !item.favorite });
    },
    [favs],
  );

  const copyPrompt = useCallback(
    async (item: VideoFeedItem) => {
      try {
        await navigator.clipboard.writeText(item.prompt);
        onLog("Prompt copied.");
      } catch (err) {
        onLog(plainError(err));
      }
    },
    [onLog],
  );

  const more = useCallback(
    async (item: VideoFeedItem) => {
      const uri = `vinci://assets/${item.assetId}`;
      try {
        await navigator.clipboard.writeText(uri);
        onLog("Copied the file link.");
      } catch (err) {
        onLog(plainError(err));
      }
    },
    [onLog],
  );

  const pickPreset = useCallback(
    (id: string) => {
      const row = videoRows.find((item) => item.id === id);
      const next = applyPreset(row);
      onPickModel(next.modelId);
      onDuration(next.duration);
      onAspect(next.aspect);
      onResolution(next.resolution);
      setOverlay(false);
      console.info("[video-page] preset", { id: next.modelId, duration: next.duration, aspect: next.aspect });
      onLog(`Using ${row?.display_name || id}.`);
    },
    [onAspect, onDuration, onLog, onPickModel, onResolution, videoRows],
  );

  // The slot a file is uploading into, with a local preview (COREPRODUC-659: a frame upload showed nothing).
  const [uploading, setUploading] = useState<PendingRef | null>(null);

  // A model that cannot take the input mode moves to the first mode it takes (COREPRODUC-667).
  useEffect(() => {
    const next = fitRefMode(selected, refMode);
    if (next !== refMode) onRefMode(next);
  }, [onRefMode, refMode, selected]);

  const addFile = useCallback(
    async (file: File, slot?: string) => {
      const type = file.type || "";
      const kind = type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : "image";
      // The slot clicked, else the mode's next one: Start; Start, then End; or one more Reference.
      const label =
        kind === "video" ? "Clip" : kind === "audio" ? "Audio" : extendMode ? "Start"
          : slot || (refMode === "refs" ? "Reference" : refMode === "start" || !startId ? "Start" : "End");
      const url = URL.createObjectURL(file);
      setUploading({ label, kind, url });
      console.info("[video-page] upload", { label, kind, bytes: file.size });
      try {
        const asset = await onIngest(file);
        const mime = asset.mime || file.type || "";
        if (mime.startsWith("video/")) {
          onClip(asset.id);
          onExtendMode(true);
          // A clip turns on Extend Video; say so (COREPRODUC-650 video-9).
          onLog(extendMode ? "Clip added." : "Clip added. Switched to Extend Video: the new clip continues it.");
          return;
        }
        if (mime.startsWith("audio/")) {
          onAudio(asset.id);
          onLog("Audio added.");
          return;
        }
        if (label === "Start") {
          onStart(asset.id);
          onLog("Start frame added.");
          return;
        }
        if (label === "End") {
          onEnd(asset.id);
          onLog("End frame added.");
          return;
        }
        onExtra(asset.id);
        onLog("Reference added.");
      } catch (err) {
        onLog(plainError(err));
      } finally {
        setUploading(null);
        URL.revokeObjectURL(url);
      }
    },
    [extendMode, onAudio, onClip, onEnd, onExtendMode, onExtra, onIngest, onLog, onStart, refMode, startId],
  );
  // A pasted photo, clip or voice note goes where a dropped file goes (COREPRODUC-809).
  usePasteFile(uploading ? null : (file) => void addFile(file));

  const extend = useCallback(
    async (item: VideoFeedItem) => {
      const next = extendFromItem(item);
      onExtendMode(true);
      onClip(next.clipId);
      onPrompt(next.prompt);
      if (next.modelId) onPickModel(next.modelId);
      if (next.duration) onDuration(next.duration);
      if (next.aspect) onAspect(next.aspect);
      if (next.resolution) onResolution(next.resolution);
      if (next.seed) onSeed(next.seed);
      if (next.steps) onSteps(next.steps);
      console.info("[video-page] extend", { clipId: next.clipId, modelId: next.modelId });
      try {
        const file = await lastFrameFile(fileUrl(next.clipId));
        const asset = await onIngest(file);
        onStart(asset.id);
        onLog("Extend filled the last frame and the settings.");
      } catch (err) {
        onLog("Extend filled the settings. Add a last frame if it is still empty.");
      }
    },
    [onAspect, onClip, onDuration, onExtendMode, onIngest, onLog, onPickModel, onPrompt, onResolution, onSeed, onStart, onSteps],
  );

  const onTrash = useFeedTrash(libraryItems !== null, onLog);

  /**
   * Recreate (COREPRODUC-729): the clip's prompt, model and settings go back in the panel, as a new
   * clip (not Extend). The seed stays out, so Generate makes a new take.
   */
  const recreate = useCallback(
    (item: VideoFeedItem) => {
      onExtendMode(false);
      onSeed(""); // a seed typed earlier would repeat an old take (CodeRabbit on #710)
      onPrompt(item.prompt);
      if (videoRows.some((row) => row.id === item.modelId)) onPickModel(item.modelId);
      if (item.duration) onDuration(item.duration);
      if (item.aspect) onAspect(item.aspect);
      if (item.resolution) onResolution(item.resolution);
      if (item.steps) onSteps(item.steps);
      console.info("[video-page] recreate", { id: item.id, modelId: item.modelId, duration: item.duration });
      onLog("Recreate filled the prompt and the settings. Press Generate to make it again.");
    },
    [onAspect, onDuration, onExtendMode, onLog, onPickModel, onPrompt, onResolution, onSeed, onSteps, videoRows],
  );

  const cost = money(generateCost(clipPrice(selected, duration, undefined, undefined, { resolution, quality })), selected?.pricing?.currency);
  const hint = uploading ? "Wait for the upload to finish." : videoBlock(selected, { prompt, startId, clipId, extendMode });

  return (
    <div className="video-page" data-testid="video-page">
      <VideoPanel
        models={videoRows}
        selected={selected}
        prompt={prompt}
        onPrompt={onPrompt}
        aspect={aspect}
        onAspect={onAspect}
        resolution={resolution}
        onResolution={onResolution}
        quality={quality}
        onQuality={onQuality}
        duration={duration}
        onDuration={onDuration}
        seed={seed}
        onSeed={onSeed}
        steps={steps}
        onSteps={onSteps}
        extendMode={extendMode}
        onExtendMode={onExtendMode}
        refMode={refMode}
        onRefMode={onRefMode}
        startId={startId}
        endId={endId}
        clipId={clipId}
        audioId={audioId}
        extraIds={extraIds}
        onAddFile={(file, slot) => void addFile(file, slot)}
        uploading={uploading}
        onRemoveStart={onRemoveStart}
        onRemoveEnd={onRemoveEnd}
        onRemoveClip={onRemoveClip}
        onRemoveAudio={onRemoveAudio}
        onRemoveExtra={onRemoveExtra}
        audioOn={audioOn}
        onAudioOn={onAudioOn}
        motion={motion}
        onMotion={onMotion}
        motions={motions}
        cast={cast}
        cost={cost}
        busy={locked}
        disabled={locked || !selected || Boolean(hint)}
        hint={hint}
        problem={problem}
        onProblemAction={onProblemAction}
        onGenerate={onGenerate}
        onOpenPresets={() => setOverlay(true)}
      />
      <div className="video-main">
        <ImageFeed
          clock={clock}
          clocks={clocks}
          problems={problems}
          onProblemAction={onProblemAction}
          items={items}
          steps={VIDEO_HOW_STEPS}
          emptyLayout="stage"
          emptyTestId="video-how"
          feedTestId="video-feed"
          pendingTestId="video-feed-pending"
          hoverTestId="video-card-hover"
          onFavorite={(item) => void favorite(item)}
          onCopyPrompt={(item) => void copyPrompt(item)}
          onExtend={(item) => void extend(item)}
          onMore={hosted ? undefined : (item) => void more(item)}
          onRecreate={recreate}
          onTrash={onTrash}
          modelName={(id) => models.find((row) => row.id === id)?.display_name || id}
        />
      </div>
      {overlay ? (
        <VideoPresetOverlay
          models={videoRows}
          value={selected?.id || ""}
          onPick={pickPreset}
          onClose={() => setOverlay(false)}
        />
      ) : null}
    </div>
  );
}
