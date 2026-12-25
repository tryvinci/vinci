"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import dynamic from "next/dynamic";
import type { HostNote } from "./host-keys";
import { AgentConnect } from "./agent-connect";
import { AppVersion, RailUpdate } from "./app-update";
import { OutputSettingsPanel } from "./output-settings-panel";
import { defaultAppIdForPage, getApp } from "../lib/apps-catalog";
import type { LibraryItem as AssetItem } from "./assets-page";
import { daemonPaths, daemonPathsStrict } from "../lib/daemon-routes";
import {
  LAST_PROJECT_KEY,
  pickProject,
  projectFromSearch,
  projectHref,
  runBody,
  saveBoard,
  setCurrentProject,
  withProject,
  type Project,
} from "../lib/projects";
import { ProjectSwitcher } from "./project-switcher";
import { EMPTY_PRESET_DRAFT, type AdaptPresetRow, type AdaptTarget, type BatchStatus, type PresetDraft } from "./adapt-ui-shared";
import type { CanvasCtx } from "./canvas-workspace";
import { averageSeconds, modelKind, type RunClock } from "../lib/progress";
import { ImagePage } from "./image-page";
import { setShowsCredits } from "../lib/shows-credits";
import { assetMediaSrc, registerAssetMediaUrls } from "../lib/asset-urls";
import { bootUserKey, clearBootCache, isCacheForUser, readBootCache, writeBootCache } from "../lib/boot-cache";
import { emitStudioBootReady, type StudioBootTelemetry } from "../lib/boot-telemetry";
import { HOST_REQUEST_BYTES, type UploadLimits, setUploadLimits, uploadFile } from "../lib/upload";
import { imageBlock, qualityOptions } from "../lib/image-page";
import { nodeDurations, videoBlock, type VideoRefMode } from "../lib/video-page";
import { VinciLogo } from "./ui/logo";
import { DockIcon, DOCK_ICON } from "./ui/icons";
import { plainError, runProblem, type RunAction, type RunProblem } from "./ui/plain-text";
import { ApprovalList, AWAITING_EVENT, awaitingLine } from "./approvals";
import { availabilityRank, modelAvailability, rankModels } from "../lib/model-search";
import {
  classifyModel,
  connectedProviderIds,
  isUnpriced,
  modelsFor,
  money,
  optionDefault,
  providerName as knownName,
  setPriceUnit,
  unitOf,
  surfaceForPage,
  tieBreakAvailability,
  withoutMockWhenConnected,
  type Surface,
} from "../lib/model-capabilities";
import {
  addRef,
  clipPrice,
  countValue,
  fitToModel,
  MOTIONS,
  OPTICAL_NEUTRAL,
  pickListed,
  promptValue,
  refsOf,
  type RefRole,
} from "../lib/canvas-node";
import {
  autoImportPhotosExports,
  type ExportedOutputRow,
} from "../lib/mac-native";
import {
  EMPTY_GRAPH,
  HOME_VIEW,
  NODE_H,
  NODE_W,
  NODE_CATALOG,
  addNode as addGraphNode,
  blockedReason,
  commit,
  disconnect,
  duplicateNode,
  edgesForStyle,
  estimateRun,
  fitView,
  groupNodes,
  groupOf,
  instanceNodes,
  moveNodes,
  nodesInRect,
  nodeTypeOf,
  freeSpot,
  portY,
  portsFor,
  isEdited,
  preview,
  redo,
  removeNodes,
  runSet,
  runtimeGraph,
  expandCounts,
  inlineText,
  unrunnableSource,
  setEdgeStyle,
  setParams,
  settle,
  shortcutFor,
  startHistory,
  startParams,
  undo,
  ungroupNodes,
  zoomAt,
  type AddChipId,
  type AddPick,
  type EdgeStyle,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type MediaKind,
  type RunScope,
  type ShortcutId,
  type Viewport,
} from "../lib/canvas-graph";
import {
  PROJECT_STORAGE_KEY,
  activePage,
  addBoardPage,
  emptyProject,
  readProjectFile,
  removeBoardPage,
  writeActive,
  type BoardComment,
  type ProjectFile,
} from "../lib/canvas-board";
import {
  CLIENT_PAGES,
  FIND_ICON,
  FLYOUT_FEATURES,
  RAIL_GROUPS,
  SETTINGS_ICON,
  SETTINGS_SECTIONS,
  settingsSection,
  commandSearch,
  editTools,
  filterTools,
  isCommandHotkey,
  moveCommandIndex,
  parsePinned,
  pageFromUrl,
  DRAFT_STORAGE_KEY,
  pickCommandHit,
  railItemOn,
  serializePinned,
  tabLabel,
  togglePin,
  visibleCategories,
  PIN_STORAGE_KEY,
  TOOLS,
  type CommandHit,
  type CommandModel,
  type FlyoutKind,
  type PageId,
} from "../lib/studio-shell";
import {
  LIBRARY_STORAGE_KEY,
  asCastRow,
  asLibraryItem,
  mentionRole,
  mentionableItems,
  mentionedItems,
  parseLibraryStore,
  providerMentionInputs,
  serializeLibraryStore,
  upsertLibraryItem,
  LIBRARY_TABS,
  type LibraryItem,
  type LibraryTab,
} from "../lib/library";
import { topWindow, useUrlPart } from "./url-part";
import { ThemeChoice, showsTheme } from "./ui/theme-toggle";
import { directOn } from "../lib/shows";
import { useButtonFocus, useKeyboardMark, usePasteFile } from "./ui/focus";
import { templateTile } from "../lib/tiles";

// Shows (and its scene lab) loads only when the Shows page opens; boot starts it early for a #shows link.
const loadShowsPage = () => import("./shows-page");
const ShowsPage = dynamic(() => loadShowsPage().then((m) => m.ShowsPage), { ssr: false });
// Pages and panels the first screen does not show load on first use, so the start chunk stays small.
const AdaptFlowCanvas = dynamic(() => import("./adapt-flow-canvas").then((m) => m.AdaptFlowCanvas), { ssr: false });
const AdaptsPanel = dynamic(() => import("./adapts-panel").then((m) => m.AdaptsPanel), { ssr: false });
const AssetsPage = dynamic(() => import("./assets-page").then((m) => m.AssetsPage), { ssr: false });
const EffectShell = dynamic(() => import("./effect-shell").then((m) => m.EffectShell), { ssr: false }); // with effects-shell.css
const HostAccount = dynamic(() => import("./host-account").then((m) => m.HostAccount), { ssr: false });
const NextNoteSetting = dynamic(() => import("./shows-predict").then((m) => m.NextNoteSetting), { ssr: false });
const HostKeys = dynamic(() => import("./host-keys").then((m) => m.HostKeys), { ssr: false });
const LibraryPage = dynamic(() => import("./library-page").then((m) => m.LibraryPage), { ssr: false });
const VideoPage = dynamic(() => import("./video-page").then((m) => m.VideoPage), { ssr: false });
// The Canvas board, its chrome and inspector (COREPRODUC-846); boot starts it early for a #canvas link.
const loadCanvas = () => import("./canvas-workspace");
const CanvasWorkspace = dynamic(() => loadCanvas().then((m) => m.CanvasWorkspace), {
  ssr: false,
  loading: () => <div className="stage" />, // keeps the page's layout while the chunk loads
});
const CanvasInspectorPanel = dynamic(() => loadCanvas().then((m) => m.CanvasInspectorPanel), { ssr: false });

const API = "/vinci-api";
/** "1" once GET /doctor named a host at this origin: boot then asks /models beside /init (a host's /init is a no-op). */
const HOSTED_KEY = "vinci-studio-hosted";
/** Ensures the parent-frame boot telemetry ping fires at most once per page load. */
let bootTelemetrySent = false;
function emitBootOnce(payload: Omit<StudioBootTelemetry, "type">) {
  if (bootTelemetrySent) return;
  bootTelemetrySent = true;
  emitStudioBootReady(payload);
}

/** Visible label for a command row kind. The raw `hit.kind` stays for routing and scoring. */
function kindWord(kind: CommandHit["kind"]): string {
  if (kind === "tool") return "Tool";
  if (kind === "asset") return "File";
  if (kind === "project") return "Project";
  return "Model";
}

/** Hide internal asset URIs and hashes in Find results. */
function findHitUri(uri?: string): string {
  const value = (uri || "").trim();
  if (!value) return "File";
  if (/vinci:\/\//i.test(value) || /\b[0-9a-f]{32,}\b/i.test(value)) return "File";
  return value;
}
const CATS = ["all", "image", "motion", "upscale", "cinema", "ads", "clips", "audio"];
const KEY_ORDER = ["higgsfield", "magnific", "wavespeed", "google", "fal", "elevenlabs", "cloudflare", "mcp"];
const CONNECTOR_ORDER = ["mock", ...KEY_ORDER];
const ONBOARD_KEY = "vinci-onboard-v1";
const ONBOARD_STEPS = [
  {
    kicker: "1 / 3",
    title: "Make images and video here",
    copy: "Stills, video, and campaigns in one place. Connect a provider when you want live models.",
    next: "Continue",
    alt: "",
  },
  {
    kicker: "2 / 3",
    title: "Connect when you need live models",
    copy: "Work on this computer now. When you want live models, open Connect and paste a key.",
    next: "Start generating",
    alt: "Connect a key",
  },
  {
    kicker: "3 / 3",
    title: "Make a still",
    copy: "Open Image, pick a model, then Generate. The price is on the button.",
    next: "Open Image",
    alt: "",
  },
];
const CONNECTOR_GLYPH: Record<string, string> = {
  mock: "L",
  higgsfield: "H",
  magnific: "M",
  wavespeed: "W",
  google: "G",
  fal: "f",
  elevenlabs: "11",
  cloudflare: "CF",
  mcp: "MCP",
};

function ConnectorGlyph({ id }: { id: string }) {
  const common = { viewBox: "0 0 48 48", width: 28, height: 28, "aria-hidden": true as const };
  switch (id) {
    case "mock":
      return (
        <svg {...common}>
          <text x="24" y="30" textAnchor="middle" fontSize="14" fontWeight="700" fill="currentColor">
            L
          </text>
        </svg>
      );
    case "higgsfield":
      return (
        <svg {...common}>
          <path d="M24 9l13 15-13 15L11 24z" fill="none" stroke="currentColor" strokeWidth="2.5" />
        </svg>
      );
    case "magnific":
      return (
        <svg {...common}>
          <circle cx="19" cy="24" r="8" fill="none" stroke="currentColor" strokeWidth="2.5" />
          <circle cx="29" cy="24" r="8" fill="none" stroke="currentColor" strokeWidth="2.5" />
        </svg>
      );
    case "wavespeed":
      return (
        <svg {...common}>
          <path d="M10 30c4-10 8-10 12 0s8 10 12 0" fill="none" stroke="currentColor" strokeWidth="2.5" />
          <path d="M10 22c4-10 8-10 12 0s8 10 12 0" fill="none" stroke="currentColor" strokeWidth="2.5" />
        </svg>
      );
    case "google":
      return (
        <svg {...common}>
          <circle cx="18" cy="18" r="4" fill="currentColor" />
          <circle cx="30" cy="18" r="4" fill="currentColor" />
          <circle cx="18" cy="30" r="4" fill="currentColor" />
          <circle cx="30" cy="30" r="4" fill="currentColor" />
        </svg>
      );
    case "fal":
      return (
        <svg {...common}>
          <path d="M16 34V14h16" fill="none" stroke="currentColor" strokeWidth="2.8" />
          <path d="M16 24h11" stroke="currentColor" strokeWidth="2.8" />
        </svg>
      );
    case "elevenlabs":
      return (
        <svg {...common}>
          <rect x="14" y="12" width="6" height="24" rx="1.5" fill="currentColor" />
          <rect x="28" y="12" width="6" height="24" rx="1.5" fill="currentColor" />
        </svg>
      );
    case "cloudflare":
      return (
        <svg {...common}>
          <path d="M10 28h22l-6-12H16z" fill="none" stroke="currentColor" strokeWidth="2.5" />
        </svg>
      );
    default:
      if (id === "mcp" || id.startsWith("mcp_")) {
        return (
          <svg {...common}>
            <rect x="18" y="16" width="12" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="2.4" />
            <path d="M22 16V11M26 16V11" stroke="currentColor" strokeWidth="2.4" />
          </svg>
        );
      }
      return <>{CONNECTOR_GLYPH[id] || id.slice(0, 2).toUpperCase()}</>;
  }
}

function openConnectorPicker() {
  const el = document.getElementById("connect-select") as HTMLSelectElement | null;
  if (!el) return;
  el.focus();
  try {
    el.showPicker?.();
  } catch {
    /* ignore */
  }
}

export type Model = {
  id: string;
  display_name: string;
  provider: string;
  capabilities: string[];
  available?: boolean;
  pricing?: { amount?: number; unit?: string; currency?: string };
  constraints?: {
    aspect_ratios?: string[];
    max_duration?: number;
    durations?: number[];
    resolutions?: string[];
    qualities?: string[];
    defaults?: Record<string, string>;
    max_input_images?: number | null;
  };
  quality_tier?: string;
  own_key?: string;
};
type Skill = { id: string; tags?: string[]; workflow?: { nodes?: GraphNode[]; edges?: GraphEdge[] } };
export type Run = {
  id: string;
  state?: string;
  skill?: string;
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
  exported_outputs?: ExportedOutputRow[];
  estimate?: { total?: number; usd?: number }; // usd: runs on the user's own key, on a host that bills in credits
  nodes?: Record<string, { output?: string; outputs?: string[]; job_id?: string; error?: string }>;
  error?: unknown;
  workflow?: { nodes?: { id?: string; model_id?: string; capability?: string }[] };
  started_at?: string;
  awaiting_reason?: string;
};
/** `poster_id`: a video's stored first frame on the hosted Studio (COREPRODUC-801); the local daemon has none. */
export type Asset = { id: string; mime?: string; kind?: string; uri?: string; width?: number; height?: number; poster_id?: string };
type PlanStep = { id: string; title: string; skill: string; blurb?: string; note?: string };
type CastRow = { id?: string; name: string; assetId: string; kind?: string; refs?: string[]; soulId?: string };
type ProviderRow = {
  available?: boolean;
  configured?: boolean;
  display_name?: string;
  kind?: string;
  secret_name?: string;
  extra_secret_names?: string[];
  docs?: string;
  url?: string;
  authorize_url?: string;
  auth?: string;
  auth_state?: string;
};
/**
 * A host that serves this Studio with its own backend (Vinci Platform). It bills in `currency`,
 * serves only `pages`, and adds `links` (credits, sign-out) to the account menu.
 */
type StudioHost = {
  name: string;
  currency?: string;
  pages?: PageId[];
  links?: { title: string; href: string }[];
  /** The host app's home: the Vinci logo opens it in the top window. */
  home?: { title: string; href: string };
  keys?: string[];
  /** The signed-in user of the host (COREPRODUC-629): the account menu shows them, not the host name. */
  user?: { name?: string; email?: string; image?: string };
  /** Where the Credits page sends a person who needs more credits (a `mailto:` or a page), COREPRODUC-747. */
  credits_contact?: string;
};
/** The output destination block of `GET /settings`. */
type OutputDestination = {
  kind: string;
  local_dir?: string;
  photos_album?: string;
  r2_prefix?: string;
  r2_configured?: boolean;
};

/** `GET /bootstrap` (COREPRODUC-842): every boot call's answer in one body; the board is the picked project's. */
type BootBundle = {
  doctor: Doctor;
  models: Model[];
  skills: Skill[];
  templates: Template[];
  presets: AdaptPresetRow[];
  settings: { output_destination?: OutputDestination };
  routes?: Record<string, unknown>;
  projects: Project[];
  picked_project: string | null;
  board: unknown;
  board_rev: number;
  runs: Run[];
  assets: Asset[];
};

export type Doctor = {
  live_spend?: boolean;
  preference?: string;
  providers?: Record<string, ProviderRow>;
  budget?: { monthly_cap_usd?: number };
  host?: StudioHost;
  limits?: UploadLimits;
};
type AdaptEstimateBody = {
  total: number;
  note?: string;
  targets?: { safe_area?: Record<string, unknown> }[];
  pricing_unknown?: boolean;
};

type AdaptRunBody = {
  digests: string[];
  estimate: AdaptEstimateBody;
  outputs?: { validation?: Record<string, unknown> }[];
};

export type Template = {
  id: string;
  title: string;
  blurb: string;
  category: string;
  skill: string;
  page?: PageId;
  defaults?: Record<string, string | number>;
};

async function api<T>(path: string, opts?: RequestInit): Promise<T> {
  const res = await fetch(API + path, opts);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { detail?: string };
      detail = body.detail || JSON.stringify(body);
    } catch {
      /* ignore */
    }
    // The status lets a caller tell a session that ended (401 on a host) from other errors.
    throw Object.assign(new Error(detail), { status: res.status });
  }
  return (await res.json()) as T;
}

/** Run states that are not final. The local daemon answers POST /runs when the run ends; a host may answer at once. */
const RUN_GOING = new Set(["created", "queued", "running"]);
/** This browser's run ids, kept across reloads so canvas nodes find their results (COREPRODUC-665). */
const RUN_IDS_KEY = "vinci-studio-run-ids-v1";

/**
 * Start a run and wait for its final state. While the run is still going, poll GET /runs/{id}.
 *
 * Args:
 *   payload: The POST /runs body.
 * Returns:
 *   The run in a final state (completed, failed, cancelled or awaiting_approval).
 */
async function startRun(payload: object): Promise<Run> {
  return waitRun(await postRun(payload));
}

/** POST /runs: a host answers at once (its admission checks credits); the local daemon when the run ends. */
async function postRun(payload: object): Promise<Run> {
  return api<Run>("/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(runBody(payload)), // the run stays in the tab's project (COREPRODUC-702)
  });
}

/**
 * Poll a run until it reaches a final state. A run over a spend limit stops at `awaiting_approval`:
 * the Studio opens it in Cost report with its Approve button, and its `error` says why (COREPRODUC-786).
 */
async function waitRun(first: Run): Promise<Run> {
  let run = first;
  while (run.state && RUN_GOING.has(run.state)) {
    await new Promise((done) => setTimeout(done, 2000));
    run = await api<Run>(`/runs/${encodeURIComponent(run.id)}`);
  }
  return run.state === "awaiting_approval" ? { ...run, error: awaitingLine(run) } : run;
}

function opticalValue(value: unknown, fallback: string): string {
  if (value == null || value === "" || String(value).includes("{{")) return fallback;
  return String(value);
}

function stampOptical(
  params: Record<string, unknown> | undefined,
  camera: string,
  lens: string,
  look: string,
  motion: string,
  aperture: string,
  genre: string,
  lighting: string,
  palette: string,
): Record<string, unknown> {
  const out = { ...(params || {}) };
  out.camera = opticalValue(out.camera, camera);
  out.lens = opticalValue(out.lens, lens);
  out.look = opticalValue(out.look, look);
  out.aperture = opticalValue(out.aperture, aperture);
  out.genre = opticalValue(out.genre, genre);
  out.lighting = opticalValue(out.lighting, lighting);
  out.palette = opticalValue(out.palette, palette);
  out.motion = opticalValue(out.motion, motion);
  return out;
}

function opticalLabel(
  node: GraphNode,
  camera: string,
  lens: string,
  look: string,
  motion: string,
  aperture: string,
  genre: string,
  lighting: string,
  palette: string,
): string {
  const params = node.params || {};
  const bits = [
    opticalValue(params.lens, lens),
    opticalValue(params.aperture, aperture),
    opticalValue(params.look, look),
    opticalValue(params.genre, genre),
    opticalValue(params.camera, camera),
  ];
  const light = opticalValue(params.lighting, lighting);
  if (light && light !== "available") bits.push(light);
  const pal = opticalValue(params.palette, palette);
  if (pal && pal !== "filmic") bits.push(pal);
  const move = opticalValue(params.motion, motion);
  if (move && move !== "static") bits.push(move);
  return bits.filter(Boolean).join(" · ");
}

function wantsFrames(model?: Model): boolean {
  const blob = `${model?.id || ""} ${model?.display_name || ""}`.toLowerCase();
  return blob.includes("flf") || blob.includes("first-last") || blob.includes("first_last");
}

function panelFor(model: Model | undefined, page: string) {
  const caps = model?.capabilities || [];
  const blob = `${model?.id || ""} ${model?.display_name || ""}`.toLowerCase();
  const t2v = caps.includes("t2v");
  const i2v = caps.includes("i2v");
  const t2i = caps.includes("t2i");
  const i2i = caps.includes("i2i");
  const upscale = caps.includes("upscale");
  const videoJob = t2v || i2v;
  const tts = caps.includes("tts") && !videoJob && !t2i;
  const lipsync = caps.includes("lipsync") && !videoJob;
  const voice = (caps.includes("voice_clone") || caps.includes("sts")) && !videoJob && !t2i;
  const clip = upscale && !i2i && !videoJob && blob.includes("video");
  const imageUpscale = upscale && !videoJob && !clip;
  let stillAccept = "image/*";
  let stillLabel = "Still";
  let stillHint = "Optional.";
  if (clip) {
    stillAccept = "video/*";
    stillLabel = "Clip";
    stillHint = "Required.";
  } else if (lipsync) {
    stillAccept = "video/*,audio/*";
    stillLabel = "Video and audio";
    stillHint = "Required.";
  } else if (voice) {
    stillAccept = "audio/*";
    stillLabel = "Reference audio";
    stillHint = "Required.";
  } else if (imageUpscale || (i2v && !t2v) || (i2i && !t2i) || blob.includes("r2v")) {
    stillHint = "Required.";
  } else if (i2v && t2v) {
    stillHint = "Optional. A still runs image-to-video.";
  } else if (i2i && t2i) {
    stillHint = "Optional. A still edits this image.";
  }
  return {
    showStill: Boolean(i2v || (i2i && !videoJob) || clip || imageUpscale || lipsync || voice || blob.includes("r2v")),
    showFrames: wantsFrames(model),
    showOptical: Boolean((t2i || i2i || videoJob) && !tts && !lipsync && !voice),
    showMotion: videoJob,
    showScale: Boolean(upscale && i2i && !videoJob),
    showMagnific: Boolean(model?.provider === "magnific" && upscale && !blob.includes("precision") && !videoJob),
    showScene: page === "speak" && Boolean((t2i || i2v) && !tts && !lipsync && !voice),
    showCast: Boolean(t2i || i2i || i2v),
    stillAccept,
    stillLabel,
    stillHint,
  };
}

/**
 * modelsFor order, then hide mock when a real provider is connected,
 * then availabilityRank only inside an equal modelsFor rank.
 */
function rankSurface<T extends Model>(
  surface: Surface,
  rows: readonly T[],
  connectedProviders: readonly string[],
  doctor: { providers?: Record<string, { configured?: boolean; available?: boolean } | undefined>; live_spend?: boolean },
): T[] {
  const listed = withoutMockWhenConnected(rows, connectedProviders);
  return tieBreakAvailability(surface, listed, (row) =>
    availabilityRank(modelAvailability(row, doctor.providers?.[row.provider], !!doctor.live_spend)),
  );
}

function modelIdForNode(
  node: GraphNode,
  fallbackId: string,
  catalog: Model[],
  connected?: readonly string[],
): string {
  const cap = node.capability;
  const providers =
    connected && connected.length
      ? connected
      : [...new Set(catalog.map((row) => row.provider).filter(Boolean))];
  const matched = cap ? modelsFor("canvas", providers, catalog, { capability: cap }) : catalog;
  const rows = withoutMockWhenConnected(matched, providers);
  for (const id of [node.model_id, fallbackId]) {
    if (id && rows.some((row) => row.id === id)) return id;
  }
  return rows[0]?.id || fallbackId;
}

function graphFromSkill(
  skill: Skill,
  camera: string,
  lens: string,
  look: string,
  motion: string,
  aperture: string,
  genre: string,
  lighting: string,
  palette: string,
) {
  const wf = skill.workflow || { nodes: [], edges: [] };
  return {
    nodes: (wf.nodes || []).map((n, i) => ({
      ...n,
      params: stampOptical(n.params, camera, lens, look, motion, aperture, genre, lighting, palette),
      x: 40 + (i % 3) * (NODE_W + 40),
      y: 36 + Math.floor(i / 3) * (NODE_H + 40),
    })),
    edges: wf.edges || [],
  };
}

/** No <title>: the rail shows its labels, and a tooltip covered them. The button has the aria-label. */
/** The window whose URL the user sees: the host page around the Studio frame (same origin), else this one. */
/** The page the visible URL names (`#video`, `?page=video`), or "". */
function urlPage(): PageId | "" {
  if (typeof window === "undefined") return "";
  const { search, hash } = topWindow().location;
  return pageFromUrl(search, hash);
}

function RailIcon({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d={d} stroke="currentColor" />
    </svg>
  );
}

export function StudioClient() {
  const [page, setPage] = useState<PageId>("home");
  const [effectAppId, setEffectAppId] = useState(() => defaultAppIdForPage("speak"));
  const [navOpen, setNavOpen] = useState(false);
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsOpenRef = useRef(false);
  toolsOpenRef.current = toolsOpen;
  const toolsBtnRef = useRef<HTMLButtonElement>(null);
  const [toolsQuery, setToolsQuery] = useState("");
  const [toolsCategory, setToolsCategory] = useState("all");
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [commandIndex, setCommandIndex] = useState(0);
  /** Phone only: Settings shows its section list, not the open section (globals.css .settings-page.list). */
  const [settingsList, setSettingsList] = useState(false);
  /** The rail item just clicked: its flyout stays shut until the pointer leaves it (see globals.css). */
  const [flyoutOff, setFlyoutOff] = useState("");
  const [focusAssetId, setFocusAssetId] = useState<string | null>(null);
  const [view, setView] = useState<"canvas" | "timeline">("canvas");
  // Shows fills this top-bar slot with its own header (crumb, spec, actions), as in the Claude Design editor.
  const [showsTop, setShowsTop] = useState<HTMLElement | null>(null);
  const [showGrid, setShowGrid] = useState(true);
  const [dockMenu, setDockMenu] = useState<null | "zoom" | "more">(null);
  const [category, setCategory] = useState("all");
  const [models, setModels] = useState<Model[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  // GET /skills loads beside boot, not in its way: a click that needs skills before it answers awaits this.
  const skillsAskRef = useRef<Promise<Skill[]>>(Promise.resolve([]));
  const [templates, setTemplates] = useState<Template[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  // True once the first GET /runs + /assets answered: Image and Video then ask /library once, not twice.
  const [mediaReady, setMediaReady] = useState(false);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [doctor, setDoctor] = useState<Doctor>({});
  // False until /doctor answers (or boot fails): the shell does not yet know which pages it serves.
  const [booted, setBooted] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [modelId, setModelId] = useState("");
  const [camera, setCamera] = useState(OPTICAL_NEUTRAL.camera);
  const [lens, setLens] = useState(OPTICAL_NEUTRAL.lens);
  const [look, setLook] = useState(OPTICAL_NEUTRAL.look);
  const [lighting, setLighting] = useState(OPTICAL_NEUTRAL.lighting);
  const [palette, setPalette] = useState(OPTICAL_NEUTRAL.palette);
  const [motion, setMotion] = useState(OPTICAL_NEUTRAL.motion);
  const [aperture, setAperture] = useState(OPTICAL_NEUTRAL.aperture);
  const [genre, setGenre] = useState(OPTICAL_NEUTRAL.genre);
  const [scene, setScene] = useState("general");
  const [creativity, setCreativity] = useState(0);
  const [resemblance, setResemblance] = useState(0);
  const [hdr, setHdr] = useState(0);
  const [fractality, setFractality] = useState(0);
  const [optimizedFor, setOptimizedFor] = useState("standard");
  const [engine, setEngine] = useState("automatic");
  const [aspectRatio, setAspectRatio] = useState("");
  const [duration, setDuration] = useState("");
  const [scale, setScale] = useState("4x");
  const [uploadId, setUploadId] = useState<string | null>(null);
  /** The Image reference still uploading: local preview and progress (COREPRODUC-815). */
  const [refUpload, setRefUpload] = useState<{ url: string; share: number } | null>(null);
  const [graphHistory, setGraphHistory] = useState(() => startHistory(EMPTY_GRAPH));
  const graph = graphHistory.present;
  /** Every canvas edit goes through here so it can be undone. */
  const setGraph = useCallback((next: Graph | ((g: Graph) => Graph)) => {
    setGraphHistory((h) => commit(h, typeof next === "function" ? next(h.present) : next));
  }, []);
  const [selectedEdge, setSelectedEdge] = useState<GraphEdge | null>(null);
  const [viewport, setViewport] = useState<Viewport>(HOME_VIEW);
  const [canvasTool, setCanvasTool] = useState<"select" | "pan" | "note" | "comment">("select");
  const [runScope, setRunScope] = useState<RunScope>("upstream");
  const [project, setProject] = useState<ProjectFile>(() => emptyProject());
  const [comments, setComments] = useState<BoardComment[]>([]);
  const [editingComment, setEditingComment] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [menuEpoch, setMenuEpoch] = useState(0);
  const [projectReady, setProjectReady] = useState(false);
  const [panning, setPanning] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  /** Add menu at board coords; `from` set when opened from a node's output port. */
  const [addMenu, setAddMenu] = useState<{ x: number; y: number; from?: string; kind?: MediaKind | null } | null>(null);
  const [addChip, setAddChip] = useState<AddChipId | null>(null);
  const [addQuery, setAddQuery] = useState("");
  const [addIndex, setAddIndex] = useState(0);
  /** Graph before the current prompt edit; the whole edit lands as one undo step on blur. */
  const promptBaseRef = useRef<Graph | null>(null);
  // Removing a focused textarea need not fire blur (Firefox), and it unmounts on node switch (keyed),
  // page change, or leaving the canvas; settle the edit then too. Stable, since settlePrompt reads refs.
  const settleOnUnmount = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) settlePrompt();
  }, []);
  const boardRef = useRef<HTMLDivElement>(null);
  const spaceRef = useRef(false);
  const panRef = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  /** Pointer that started the current pan, marquee, or drag. Other pointers must not end it. */
  const gesturePointerRef = useRef<number | null>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  /** A run-affecting canvas edit since load; Generate then sends the canvas instead of the template skill. */
  const graphEdited = useMemo(() => isEdited(graphHistory), [graphHistory]);
  const [skillRef, setSkillRef] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  /** The one selected node (drawer, per-node actions); null when none or several are selected. */
  const selectedNode = selection.length === 1 ? selection[0] : null;
  const setSelectedNode = useCallback((id: string | null) => setSelection(id ? [id] : []), []);
  /** Marquee rectangle in board coords while dragging on empty canvas. */
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const marqueeRef = useRef<{ x: number; y: number; add: boolean } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
  /** Last run state per canvas node, shown on its card. */
  const [nodeRuns, setNodeRuns] = useState<Record<string, { state: "running" | "done" | "cached" | "error"; error?: string; startedAt?: number }>>({});
  /** Gear on a Magnific card opens the right inspector for that node. */
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const nodeRefInput = useRef<HTMLInputElement>(null);
  const nodeRefRole = useRef<RefRole>("style");
  const nodeRefTarget = useRef<string | null>(null);
  /** Bumped per loaded graph, so a run that finishes after a reset cannot badge the new graph's nodes. */
  const graphEpochRef = useRef(0);
  /** Loading a template, skill, or collab snapshot starts a fresh history and drops stale selection or drags. */
  const resetGraph = useCallback((next: Graph) => {
    setGraphHistory(startHistory(next));
    setViewport(HOME_VIEW);
    setSelection([]);
    setSelectedEdge(null);
    setNodeRuns({}); // states are keyed by node id; a new graph may reuse ids
    setInspectorOpen(false);
    graphEpochRef.current += 1;
    dragRef.current = null;
    if (!panRef.current && !marqueeRef.current) gesturePointerRef.current = null;
  }, []);
  const applyProject = useCallback((file: ProjectFile) => {
    const page = activePage(file);
    setProject(page.id === file.active ? file : { ...file, active: page.id });
    resetGraph(page.graph);
    setComments(page.comments || []);
    setViewport(page.viewport || HOME_VIEW);
  }, [resetGraph]);
  const [runIds, setRunIds] = useState<string[]>([]);
  /** The tab's Studio project (COREPRODUC-702): undefined until boot picks it, null when projects are off. */
  const [activeProject, setActiveProject] = useState<Project | null | undefined>(undefined);
  const [projects, setProjects] = useState<Project[]>([]);
  /** The saved board's revision and text; `boardStale` stops saves after another window saved first. */
  const boardRev = useRef(0);
  const boardSaved = useRef("");
  const boardStale = useRef(false);
  /** True while a project with no saved board shows the empty board it opened with: nothing to save yet. */
  const boardFresh = useRef(false);
  const boardSaving = useRef<Promise<void>>(Promise.resolve());
  /** The board on screen, as text. A save or a closing page sends it when it differs from `boardSaved`. */
  const boardLatest = useRef("");
  /** The project's saved board, fetched by `openProject` before boot loads anything else. */
  const boardLoaded = useRef<ProjectFile | null>(null);
  /** Set once the project and its board loaded: a later boot() (after Connect) keeps the live board. */
  const projectOpened = useRef(false);
  const [log, setLog] = useState("");
  /** A save got 409: saves stop until reload, so this warning stays (not the passing log line). */
  const [boardConflict, setBoardConflict] = useState(false);
  /** Set when a host answered 401 at start: the page shows this and a way to sign in again. */
  const [sessionEnded, setSessionEnded] = useState("");
  /** A run that holds the whole Studio (canvas, Re-run, plan, 3D): one at a time. */
  const [runBusy, setBusy] = useState(false);
  /** Image and Video page Generates in flight: they run side by side (COREPRODUC-791, COREPRODUC-792). */
  const [pageJobs, setPageJobs] = useState(0);
  /** Page jobs in flight (the source of `pageJobs`), and the top-bar line held for when the last one ends. */
  const pageLog = useRef({ jobs: 0, text: "", error: false });
  /** Next free pending-card key: each page job's cards get their own keys in `cardClocks`. */
  const cardSeq = useRef(0);
  const busy = runBusy || pageJobs > 0;
  const [findQ, setFindQ] = useState("pricing");
  const [findHits, setFindHits] = useState<{ uri?: string; transcript?: string }[]>([]);
  /** Cost report: the USD of each provider; null while it loads, or the error. */
  const [costs, setCosts] = useState<Record<string, number> | string | null>(null);
  const [approvalRun, setApprovalRun] = useState(""); // the run `#cost/<run_id>` names
  const [tlStatus, setTlStatus] = useState("Graph outputs in order");
  const [tlMedia, setTlMedia] = useState<{ src: string; video: boolean } | null>(null);
  const [keyDraft, setKeyDraft] = useState<Record<string, string>>({});
  const [connectId, setConnectId] = useState("");
  const connectIdRef = useRef(connectId); // the selection when a save ends (it can end on another one)
  connectIdRef.current = connectId;
  const [libTab, setLibTab] = useState<LibraryTab>("characters");
  const [brief, setBrief] = useState("");
  const [plan, setPlan] = useState<PlanStep[]>([]);
  const [yaw, setYaw] = useState(18);
  const [collabId, setCollabId] = useState("");
  const [collabName, setCollabName] = useState("Session");
  const [sessions, setSessions] = useState<{ id: string; name: string }[]>([]);
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [onboardStep, setOnboardStep] = useState(0);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [galleryQuery, setGalleryQuery] = useState("");
  const [pref, setPref] = useState("cheapest");
  const [maxCost, setMaxCost] = useState("");
  const [monthlyCap, setMonthlyCap] = useState("");
  const [outputDestKind, setOutputDestKind] = useState("none");
  const [outputLocalDir, setOutputLocalDir] = useState("");
  const [outputPhotosAlbum, setOutputPhotosAlbum] = useState("Vinci");
  const [outputR2Prefix, setOutputR2Prefix] = useState("vinci/outputs/");
  const [outputR2Configured, setOutputR2Configured] = useState(false);
  const [resolution, setResolution] = useState("");
  const [quality, setQuality] = useState("");
  const [batchCount, setBatchCount] = useState(1);
  const [firstFrameId, setFirstFrameId] = useState<string | null>(null);
  const [lastFrameId, setLastFrameId] = useState<string | null>(null);
  const [extendMode, setExtendMode] = useState(false);
  const [extendClipId, setExtendClipId] = useState<string | null>(null);
  const [audioId, setAudioId] = useState<string | null>(null);
  const [videoExtraIds, setVideoExtraIds] = useState<string[]>([]);
  /** Video inputs: Start frame, Start + End, or References; it decides what Generate sends (COREPRODUC-667). */
  const [videoRefMode, setVideoRefMode] = useState<VideoRefMode>("start");
  const [audioOn, setAudioOn] = useState(false);
  const [seed, setSeed] = useState("");
  const [steps, setSteps] = useState("");
  const [cast, setCast] = useState<CastRow[]>([]);
  const libraryItems = useMemo(() => cast.map(asLibraryItem), [cast]);
  const mentionItems = useMemo(() => mentionableItems(libraryItems), [libraryItems]);
  const [libraryReady, setLibraryReady] = useState(false);
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  /** Node or frame drag: pointer start (screen), node starts (graph units), selection on a plain click. */
  const dragRef = useRef<{
    starts: Record<string, { x: number; y: number }>;
    click: string[];
    x: number;
    y: number;
    moved: boolean;
    base: Graph;
  } | null>(null);
  const graphRef = useRef<Graph>(EMPTY_GRAPH);
  const trackedRef = useRef<string[]>([]);
  graphRef.current = graph;
  const linkFromRef = useRef<string | null>(null);
  const composeStillRef = useRef<HTMLInputElement>(null);
  const adaptFileRef = useRef<HTMLInputElement>(null);
  const oauthAttemptRef = useRef<Record<string, number>>({}); // per provider: a newer click or a sign-out ends a wait
  // Connect feedback per provider (no feedback before, 2026-11-18, COREPRODUC-689): the result and the
  // sign-in page link stay with their own card, and run messages in the shared log cannot replace them.
  const [notes, setNotes] = useState<Record<string, HostNote>>({});
  const [pending, setPending] = useState<Record<string, "in" | "out">>({});
  const localOnlyRef = useRef(false); // set by "Use local models"; boot() then keeps demo on
  const [adaptPresets, setAdaptPresets] = useState<AdaptPresetRow[]>([]);
  const [adaptSourceId, setAdaptSourceId] = useState<string | null>(null);
  const [adaptTargets, setAdaptTargets] = useState<AdaptTarget[]>([
    { preset_id: "amazon_828x300" },
    { preset_id: "inuxu_1200x720" },
  ]);
  const [adaptLayout, setAdaptLayout] = useState<"fit_pad_crop" | "ai_extend">("fit_pad_crop");
  const [adaptFit, setAdaptFit] = useState<"fit" | "pad" | "crop">("pad");
  const [adaptPartnerOnly, setAdaptPartnerOnly] = useState(true);
  const [adaptEstimateUsd, setAdaptEstimateUsd] = useState<number | null>(null);
  const [adaptNote, setAdaptNote] = useState("");
  const [adaptOutputs, setAdaptOutputs] = useState<string[]>([]);
  const [adaptValidations, setAdaptValidations] = useState<Record<string, unknown>[]>([]);
  const [adaptView, setAdaptView] = useState<"form" | "flow">("form");
  const [adaptBatch, setAdaptBatch] = useState<BatchStatus | null>(null);
  const [showSafe, setShowSafe] = useState(true);
  const [presetFormOpen, setPresetFormOpen] = useState(false);
  const [presetDraft, setPresetDraft] = useState<PresetDraft>(EMPTY_PRESET_DRAFT);

  const connected = useMemo(() => connectedProviderIds(doctor.providers), [doctor]);
  const connectedKey = connected.join("\0");
  /** True after the user picks a model. Auto-defaults stay false so a new key can replace mock. */
  const modelTouched = useRef(false);
  const urlReady = useRef(false); // boot has read the page from the URL; page changes may write it now
  const [draftReady, setDraftReady] = useState(false); // the session draft was read back
  /** The model each page had (picked there, or its default when it was left): one modelId serves all pages, so a page restores it. */
  const pagePicks = useRef<Partial<Record<PageId, string>>>({});
  /** Each page's aspect, duration and resolution: one state serves all pages, so a page restores its own. */
  const pageSettings = useRef<Partial<Record<PageId, { aspect: string; duration: string; resolution: string }>>>({});
  const seenConnected = useRef(connectedKey);

  const composeModels = useMemo(() => {
    const surface = surfaceForPage(page);
    if (page === "image") {
      const seen = new Set<string>();
      const rows: Model[] = [];
      for (const part of ["image", "image_edit"] as const) {
        for (const row of modelsFor(part, connected, models)) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          rows.push(row);
        }
      }
      return rankSurface("image", rows, connected, doctor);
    }
    return rankSurface(surface, modelsFor(surface, connected, models), connected, doctor);
  }, [models, page, connected, doctor]);


  function statusSuffix(row: Model): string {
    const status = modelAvailability(row, doctor.providers?.[row.provider], !!doctor.live_spend);
    if (status === "spend_off") return " · paid runs off";
    if (status === "not_enabled") return " · not enabled";
    if (status === "needs_key") return " · needs key";
    return "";
  }

  const galleryModels = useMemo(
    () => rankModels(composeModels, galleryQuery),
    [composeModels, galleryQuery],
  );

  useButtonFocus();
  useKeyboardMark();
  useEffect(() => {
    if (booted) showsTheme(page === "shows" && directOn()); // before boot the page is not known yet
  }, [page, booted]);
  useEffect(() => {
    setGalleryQuery("");
  }, [page]);

  useEffect(() => {
    if (page === "speak" || page === "upscale" || page === "adapts") {
      setEffectAppId(defaultAppIdForPage(page));
    }
  }, [page]);

  useEffect(() => {
    if (seenConnected.current !== connectedKey) {
      const held = models.find((m) => m.id === modelId);
      if (!held || held.provider === "mock") modelTouched.current = false;
      seenConnected.current = connectedKey;
    }
    if (!composeModels.length) return;
    const current = composeModels.find((m) => m.id === modelId);
    if (
      page === "upscale" &&
      current &&
      !modelTouched.current &&
      !classifyModel(current).functions.includes("image_upscale")
    ) {
      const still = composeModels.find((m) => classifyModel(m).functions.includes("image_upscale"));
      if (still && still.id !== modelId) {
        setModelId(still.id);
        return;
      }
    }
    const hasLive = composeModels.some((m) => m.provider !== "mock");
    if (current && (modelTouched.current || current.provider !== "mock" || !hasLive)) return;
    const next = composeModels.find((m) => m.provider !== "mock") || composeModels[0];
    if (next && next.id !== modelId) {
      modelTouched.current = false;
      setModelId(next.id);
    }
  }, [composeModels, modelId, page, connectedKey, models]);

  const selected = composeModels.find((m) => m.id === modelId) || composeModels[0];
  // The page run in flight: its progress bar fills over the model's average time (COREPRODUC-659).
  const [busySince, setBusySince] = useState<number | null>(null);
  useEffect(() => setBusySince(busy ? Date.now() : null), [busy]);
  const runClock = useMemo<RunClock | null>(
    () => (busySince && selected ? { startedAt: busySince, seconds: averageSeconds(runs, selected.id, modelKind(selected.capabilities)) } : null),
    [busySince, runs, selected],
  );
  // The cards of the Image and Video runs still going, by card number: the page that sent the run and the
  // clock from when it was posted, or null (not posted yet). The estimate is the one of the model the run was sent with.
  const [cardClocks, setCardClocks] = useState<Record<number, { page: PageId; clock: RunClock | null }> | null>(null);
  /** The clocks of one page's pending cards, so Image and Video each show only their own jobs. */
  const cardsOn = (p: PageId) => Object.values(cardClocks || {}).filter((c) => c.page === p).map((c) => c.clock);
  // Why the last Image or Video Generate was refused (red, above Generate), and the runs that failed
  // after they started (red cards). Bug fixed (first occurrence 2026-11-18, user report, COREPRODUC-692):
  // both showed only as dim text in the top bar, so the run seemed to stop with no warning.
  const [problem, setProblem] = useState<RunProblem | null>(null);
  const [failedRuns, setFailedRuns] = useState<{ page: PageId; problem: RunProblem }[]>([]);
  // A new prompt, model or page is a new try: the refusal clears, and one that comes back for the old
  // form later (a slow POST) is not shown (formRev).
  const formRev = useRef(0);
  useEffect(() => {
    formRev.current += 1;
    setProblem(null);
  }, [prompt, modelId, page]);
  /** Each feed shows only the red cards of runs it started. */
  const failedOn = (on: PageId) => failedRuns.filter((row) => row.page === on).map((row) => row.problem);
  const creditsHref = doctor.host?.links?.find((link) => link.title === "Credits")?.href;
  /** A host link: "#account" opens that Studio page (COREPRODUC-747); any other href opens in the host window. */
  const openHostLink = (href: string) => {
    const named = pageFromUrl("", href.startsWith("#") ? href : "");
    if (named) openPage(named);
    else (window.top || window).location.assign(href);
  };
  /** A refused or failed run; Add credits and Upgrade need the host's Credits page. */
  const problemOf = (err: unknown): RunProblem => {
    const found = runProblem(err);
    return found.action && found.action !== "connect" && !creditsHref ? { text: found.text } : found;
  };
  /** The button of a red message or card: Connect in the Studio, Credits in the host window. */
  const onProblemAction = (action: RunAction) => {
    console.info("[studio] run problem action", { action });
    if (action === "connect") openPage("keys");
    else if (creditsHref) openHostLink(creditsHref);
  };
  /** A running canvas node's clock, from its own model's average. */
  const nodeClock = (n: GraphNode): RunClock | null => {
    const run = nodeState(n.id);
    if (run?.state !== "running" || !run.startedAt) return null;
    const id = nodeModelId(n);
    const row = models.find((m) => m.id === id);
    return { startedAt: run.startedAt, seconds: averageSeconds(runs, id, modelKind(row?.capabilities || [n.capability || ""])) };
  };
  const mode = panelFor(selected, page);

  const loadMedia = useCallback(async (): Promise<{ runs: Run[]; assets: Asset[] }> => {
    const [runBody, assetBody] = await Promise.all([
      api<{ runs: Run[] }>(withProject("/runs")),
      api<{ assets: Asset[] }>(withProject("/assets")),
    ]);
    const nextRuns = runBody.runs || [];
    const nextAssets = assetBody.assets || [];
    setRuns(nextRuns);
    registerAssetMediaUrls(nextAssets); // before the tiles render with them
    setAssets(nextAssets);
    setMediaReady(true);
    return { runs: nextRuns, assets: nextAssets };
  }, []);

  const adaptPresetChoices = useMemo(() => {
    const rows = adaptPresets.slice();
    if (adaptPartnerOnly) {
      return rows.filter((p) => p.source === "partner" || p.source === "custom" || p.spec_kind === "client_partner");
    }
    return rows;
  }, [adaptPresets, adaptPartnerOnly]);

  const reloadPresets = useCallback(async () => {
    const body = await api<{ presets: AdaptPresetRow[] }>("/presets");
    setAdaptPresets(body.presets || []);
  }, []);

  /** Bumped per source pick: an older upload that ends later does not replace a newer source (CodeRabbit on #836). */
  const adaptPick = useRef(0);
  const uploadAdaptSource = useCallback(
    async (file: File) => {
      const pick = ++adaptPick.current;
      try {
        const asset = await uploadFile(API, file);
        if (pick !== adaptPick.current) return;
        setAdaptSourceId(asset.id);
        await loadMedia();
        setLog("Source added.");
      } catch (err) {
        setLog(plainError(err)); // a too-large file is refused before upload: say why
      }
    },
    [loadMedia],
  );

  const estimateAdapt = useCallback(async () => {
    if (!adaptSourceId) {
      setLog("Upload a still first.");
      return;
    }
    const body = await api<AdaptEstimateBody>("/adapt/estimate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source_asset: adaptSourceId,
        targets: adaptTargets,
        layout: adaptLayout,
      }),
    });
    setAdaptEstimateUsd(body.total);
    setAdaptNote(body.note || "");
    setLog(`Estimate ${money(body.total)} for ${adaptTargets.length} sizes.`);
  }, [adaptLayout, adaptSourceId, adaptTargets]);

  const runAdapt = useCallback(async () => {
    if (!adaptSourceId) {
      setLog("Upload a still first.");
      return;
    }
    const presetIds = adaptTargets.map((row) => row.preset_id).filter((id): id is string => Boolean(id));
    if (!presetIds.length) {
      setLog("Pick at least one size.");
      return;
    }
    setBusy(true);
    try {
      await estimateAdapt();
      const created = await api<{ batch_id: string }>("/adapts/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: [{ asset_id: adaptSourceId, preset_ids: presetIds }],
          fit_mode: adaptFit,
          layout: adaptLayout,
        }),
      });
      const status = await api<BatchStatus>(`/adapts/batch/${created.batch_id}`);
      setAdaptBatch(status);
      const outputs = status.items.flatMap((item) => item.output_asset_ids || []);
      setAdaptOutputs(outputs);
      setAdaptValidations(status.items.flatMap((item) => item.outputs || []));
      await loadMedia();
      const failed = status.items.filter((item) => item.status === "failed").length;
      setLog(
        failed
          ? `${failed} sizes failed. Check the results.`
          : `Done. ${outputs.length} sizes ready.`,
      );
    } catch (err) {
      setLog(plainError(err));
    } finally {
      setBusy(false);
    }
  }, [adaptFit, adaptLayout, adaptSourceId, adaptTargets, estimateAdapt, loadMedia]);

  const createPreset = useCallback(async () => {
    const width = Number(presetDraft.width);
    const height = Number(presetDraft.height);
    const body: Record<string, unknown> = {
      label: presetDraft.label.trim(),
      platform: presetDraft.platform.trim(),
      width,
      height,
    };
    if (presetDraft.kb.trim()) {
      body.byte_cap = { max_bytes: Math.round(Number(presetDraft.kb) * 1024), op: "lte" };
    }
    const margins = {
      left: Number(presetDraft.left || 0),
      right: Number(presetDraft.right || 0),
      top: Number(presetDraft.top || 0),
      bottom: Number(presetDraft.bottom || 0),
    };
    if (margins.left || margins.right || margins.top || margins.bottom) {
      body.safe_rect_margins_px = margins;
    }
    try {
      await api("/presets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      setPresetDraft(EMPTY_PRESET_DRAFT);
      setPresetFormOpen(false);
      await reloadPresets();
      setLog("Preset saved.");
    } catch (err) {
      setLog(plainError(err));
    }
  }, [presetDraft, reloadPresets]);

  const deletePreset = useCallback(
    async (id: string) => {
      try {
        await api(`/presets/${id}`, { method: "DELETE" });
        await reloadPresets();
        setLog("Preset deleted.");
      } catch (err) {
        setLog(plainError(err));
      }
    },
    [reloadPresets],
  );

  const boot = useCallback(async () => {
    try {
      // demo=null lets the daemon go live when live spend is on and a live model is ready.
      // Forcing demo here re-enabled mock, so "cheapest" templates rendered mock output with live keys.
      // "Use local models" pins demo for this session.
      // The route list (/routes, no sign-in; cached 5 min) comes first: it says whether one GET /bootstrap can boot it all.
      const pathsAsk = daemonPaths(API);
      // Stale-while-revalidate boot cache (COREPRODUC-845): paint last-known state before the
      // network settles on repeat visits. Fresh Playwright runs have empty storage, so nothing paints early.
      const cachedBoot = readBootCache();
      let authEnded = false;
      const watch401 = <T,>(req: Promise<T>): Promise<T> =>
        req.catch((err) => {
          // Surface 401 from any boot request immediately without waiting for openProject() or other calls.
          if ((err as { status?: number }).status === 401) {
            authEnded = true;
            clearBootCache();
            console.warn("[studio] start refused: the session ended", { detail: plainError(err) });
            setSessionEnded(plainError(err));
          }
          throw err;
        });
      const askInit = () =>
        watch401(
          api("/init", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ demo: localOnlyRef.current ? true : null }),
          }),
        );
      // The local daemon's /init turns on providers (and mock), which changes model rows; a host's
      // /init does nothing. So /models waits for /init unless this browser saw a host here before.
      let hostedBefore = false;
      try {
        hostedBefore = localStorage.getItem(HOSTED_KEY) === "1";
      } catch {
        /* no storage: wait for /init */
      }
      /** The shell (rail, title, page, limits) from /doctor alone. */
      const applyDoctor = (doc: Doctor, isLive = true): Doctor => {
        if (isLive && cachedBoot && !isCacheForUser(cachedBoot, doc)) {
          clearBootCache();
          setRuns([]);
          setAssets([]);
          setProjects([]);
          setModels([]);
        }
        setDoctor(doc);
        if (isLive) {
          try {
            localStorage.setItem(HOSTED_KEY, doc.host ? "1" : "0");
          } catch {
            /* ignore */
          }
        }
        // The server's file limits (COREPRODUC-710); a host that states none yet takes ~30 MB per request.
        setUploadLimits(doc.limits ?? (doc.host ? { upload_bytes: HOST_REQUEST_BYTES, import_bytes: HOST_REQUEST_BYTES } : null));
        const host = doc.host;
        if (host) {
          // A host bills in its own unit, serves some pages only, and has its own onboarding.
          setPriceUnit(host.currency);
          setShowsCredits(host.currency === "credits");
          // The page the URL names when the host serves it (reload, a link, Back), else today's choice.
          const asked = urlPage();
          // Settings > Agents, Appearance and Account show on every host (see served()): a host need not list them.
          const ok = (id: PageId | "") => !!id && (host.pages!.includes(id) || CLIENT_PAGES.includes(id) || id === "account");
          if (host.pages?.length) setPage((now) => (ok(asked) ? (asked as PageId) : ok(now) ? now : host.pages![0]));
        } else {
          openOnboardOnce();
          const asked = urlPage();
          // Credits ("account") is a host page only: a local #account link keeps the start page.
          if (asked && asked !== "account") setPage(asked);
        }
        urlReady.current = true;
        setBooted(true);
        return doc;
      };
      let cachePaintMs: number | null = null;
      if (cachedBoot?.doctor) {
        const cachedDoc = cachedBoot.doctor as Doctor;
        if (cachedDoc.host) {
          // On a hosted origin, never show private user identity, projects, runs or assets before
          // live auth confirms the same account (prevents cross-account flash on shared browsers).
          const { user: _omitUser, ...publicHost } = cachedDoc.host;
          applyDoctor({ ...cachedDoc, host: publicHost }, false);
          if (Array.isArray(cachedBoot.models)) setModels(cachedBoot.models as Model[]);
          if (Array.isArray(cachedBoot.templates)) setTemplates(cachedBoot.templates as Template[]);
        } else {
          applyDoctor(cachedDoc, false);
          if (Array.isArray(cachedBoot.models)) setModels(cachedBoot.models as Model[]);
          if (Array.isArray(cachedBoot.templates)) setTemplates(cachedBoot.templates as Template[]);
          if (Array.isArray(cachedBoot.projects)) setProjects(cachedBoot.projects as Project[]);
          if (Array.isArray(cachedBoot.runs)) setRuns([...(cachedBoot.runs as Run[])].reverse());
          if (Array.isArray(cachedBoot.assets)) {
            const cachedAssets = [...(cachedBoot.assets as Asset[])].reverse();
            registerAssetMediaUrls(cachedAssets);
            setAssets(cachedAssets);
          }
        }
        cachePaintMs = Math.round(performance.now());
      }
      /** Spend settings, output destination and the model, template and preset lists. */
      const applyCatalog = (
        doc: Doctor,
        modelBody: { models?: Model[] },
        tplBody: { templates?: Template[] },
        presetBody: { presets?: AdaptPresetRow[] },
        od: OutputDestination = { kind: "none" },
      ) => {
        setPref(doc.preference || "cheapest");
        setMonthlyCap(doc.budget?.monthly_cap_usd != null ? String(doc.budget.monthly_cap_usd) : "");
        setOutputDestKind(od.kind || "none");
        setOutputLocalDir(od.local_dir || "");
        setOutputPhotosAlbum(od.photos_album || "Vinci");
        setOutputR2Prefix(od.r2_prefix || "vinci/outputs/");
        setOutputR2Configured(Boolean(od.r2_configured));
        setModels(modelBody.models || []);
        setTemplates(tplBody.templates || []);
        setAdaptPresets(presetBody.presets || []);
      };
      const askedProject = projectFromSearch(topWindow().location.search);
      let lastProject = "";
      try {
        lastProject = localStorage.getItem(LAST_PROJECT_KEY) || "";
      } catch {
        /* no storage: the default project */
      }
      const wantedProject = askedProject || lastProject;
      // On a non-loopback hosted origin already known to serve /bootstrap, start /bootstrap in
      // parallel with /routes at t=0 so repeat hosted loads pay 1 HTTP hop instead of 2-3.
      const isLoopback = typeof window !== "undefined" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
      const eagerBootstrapAsk =
        hostedBefore && !isLoopback
          ? watch401(api<BootBundle>(`/bootstrap${wantedProject ? `?project=${encodeURIComponent(wantedProject)}` : ""}`))
          : null;
      /**
       * Boot from one `GET /bootstrap` (COREPRODUC-842) when the backend lists it: the doctor, the
       * catalog, the projects, the picked project's board and its feeds in one round trip. A 404 (a
       * host older than the frontend, during a deploy) or any other error but 401 falls back to the
       * parallel calls below. The local daemon lists it only with VINCI_STUDIO_BOOTSTRAP=1, so the
       * e2e specs, which intercept /doctor, /models and /runs, keep the parallel path.
       *
       * Args:
       *   skipInit: True on hosted origins (no /library route), where /init is a no-op.
       *
       * Returns:
       *   True when the Studio booted from it, or when the session ended (401).
       */
      const bootFromBundle = async (skipInit: boolean, useEager = false): Promise<boolean> => {
        let data: BootBundle;
        try {
          if (useEager && eagerBootstrapAsk) {
            data = await eagerBootstrapAsk;
          } else {
            if (!hostedBefore && !skipInit) await askInit(); // /doctor must show the mode a local /init sets
            data = await watch401(api<BootBundle>(`/bootstrap${wantedProject ? `?project=${encodeURIComponent(wantedProject)}` : ""}`));
          }
        } catch (err) {
          if (authEnded) return true; // watch401 already showed the sign-in prompt
          console.warn("[studio] /bootstrap failed; parallel boot", { detail: plainError(err) });
          return false;
        }
        // The Studio's own pick (URL, then last opened, then default) must be the project the server loaded.
        const picked = pickProject(data.projects || [], askedProject, lastProject);
        if ((picked?.id ?? null) !== (data.picked_project ?? null)) {
          console.info("[studio] /bootstrap loaded another project; parallel boot", { picked: picked?.id, loaded: data.picked_project });
          return false;
        }
        const doc = applyDoctor(data.doctor);
        applyCatalog(doc, data, data, data, data.settings?.output_destination);
        setSkills(data.skills || []);
        skillsAskRef.current = Promise.resolve(data.skills || []);
        await openProject(data); // the board comes from the bundle: no /projects or /board call
        setRuns(data.runs || []);
        registerAssetMediaUrls(data.assets || []); // before the tiles render with them
        setAssets(data.assets || []);
        setMediaReady(true);
        writeBootCache({
          userKey: bootUserKey(doc),
          doctor: doc,
          models: data.models || [],
          templates: data.templates || [],
          projects: data.projects || [],
          pickedProjectId: data.picked_project ?? null,
          runs: [...(data.runs || [])].reverse(),
          assets: [...(data.assets || [])].reverse(),
        });
        emitBootOnce({
          boot_ms: Math.round(performance.now()),
          cache_hit: cachePaintMs !== null,
          cache_paint_ms: cachePaintMs,
          source: "bootstrap",
          eager_bootstrap: Boolean(useEager && eagerBootstrapAsk),
          runs_count: (data.runs || []).length,
          assets_count: (data.assets || []).length,
        });
        console.info("[studio] booted from /bootstrap", { project: data.picked_project, runs: data.runs?.length, assets: data.assets?.length });
        // Cold /bootstrap skips waiting on the host user lookup and live provider model lists; silently
        // pull them in the background once the Studio is already painted.
        if (doc.host && !doc.host.user) {
          void api<Doctor>("/doctor")
            .then((fresh) => {
              if (fresh.host?.user) setDoctor(fresh);
            })
            .catch(() => {});
        }
        const hasOwnLive = Object.entries(doc.providers || {}).some(
          ([k, p]) => p.available && (k === "wavespeed" || k === "mcp_magnific" || k === "mcp_higgsfield"),
        );
        if (doc.host && hasOwnLive) {
          void api<{ models: Model[] }>("/models")
            .then((body) => {
              if (body.models?.length) setModels(body.models);
            })
            .catch(() => {});
        }
        return true;
      };
      if (eagerBootstrapAsk) {
        if (await bootFromBundle(true, true)) return;
      } else {
        const paths = await pathsAsk;
        if (paths.has("/bootstrap") && (await bootFromBundle(!paths.has("/library")))) return;
      }
      // /init and the catalog requests start together (before 2026-12-15 each one waited a round trip
      // for /init). /doctor waits for /init, so the demo or live mode /init sets is in its answer.
      const initAsk = askInit();
      const askModels = () => watch401(api<{ models: Model[] }>("/models"));
      const modelsAsk = hostedBefore ? askModels() : initAsk.then(askModels);
      console.info("[studio] boot", { modelsAfterInit: !hostedBefore });
      // Skills are off the start path: openTemplate, generate and the planner await this; the Skills
      // page fills when it answers.
      skillsAskRef.current = watch401(api<{ skills: Skill[] }>("/skills"))
        .then((body) => {
          const rows = body.skills || [];
          setSkills(rows);
          return rows;
        })
        .catch((err) => {
          console.warn("[studio] /skills did not load", { detail: plainError(err) });
          return [] as Skill[];
        });
      // The shell (rail, title, page) follows /doctor alone: it does not wait for the other requests.
      const doctorAsk = initAsk.then(() => watch401(api<Doctor>("/doctor"))).then((doc) => applyDoctor(doc, true));
      let freshBoot: { doc: Doctor; models: Model[]; templates: Template[] } | null = null;
      const settled = Promise.all([
        doctorAsk,
        modelsAsk,
        watch401(api<{ templates: Template[] }>("/templates")),
        watch401(api<{ presets: AdaptPresetRow[] }>("/presets")),
        watch401(api<{ output_destination: OutputDestination }>("/settings")),
      ]).then(([doc, modelBody, tplBody, presetBody, settingsBody]) => {
        applyCatalog(doc, modelBody, tplBody, presetBody, settingsBody.output_destination);
        freshBoot = { doc, models: modelBody.models || [], templates: tplBody.templates || [] };
      });
      // The project and its board load beside the requests above (and beside /init), not after them.
      // Both settle before the catch below, so its fallback board never races the project's board.
      const done = await Promise.allSettled([settled, openProject()]);
      if (authEnded) return; // a 401 on any boot request already showed the sign-in prompt
      for (const row of done) if (row.status === "rejected") throw row.reason;
      // The feeds stay last: an answered GET /runs means models and board are in (e2e specs wait on it).
      const media = await loadMedia();
      if (freshBoot) {
        const fb: { doc: Doctor; models: Model[]; templates: Template[] } = freshBoot;
        writeBootCache({
          userKey: bootUserKey(fb.doc),
          doctor: fb.doc,
          models: fb.models,
          templates: fb.templates,
          runs: [...media.runs].reverse(),
          assets: [...media.assets].reverse(),
        });
      }
      emitBootOnce({
        boot_ms: Math.round(performance.now()),
        cache_hit: cachePaintMs !== null,
        cache_paint_ms: cachePaintMs,
        source: "parallel",
        eager_bootstrap: false,
        runs_count: media.runs.length,
        assets_count: media.assets.length,
      });
    } catch (err) {
      setActiveProject((now) => (now === undefined ? null : now)); // the board still loads (from this browser)
      // A host answers 401 when the session ended. Bug fixed (first occurrence 2026-11-12, live UI
      // check): the Studio then showed the local Studio (all local pages, "Local", its first-run overlay).
      if ((err as { status?: number }).status === 401) {
        clearBootCache();
        console.warn("[studio] start refused: the session ended", { detail: plainError(err) });
        setSessionEnded(plainError(err));
        return;
      }
      setBooted(true); // a daemon that is down still gets the full local rail
      setMediaReady(true); // no feeds came: Image and Video still ask /library
      openOnboardOnce();
      setLog(plainError(err));
    }
  }, [loadMedia]);

  useEffect(() => {
    if (urlPage() === "shows") void loadShowsPage(); // a #shows link: fetch the Shows chunk while boot runs
    if (urlPage() === "canvas") void loadCanvas(); // a #canvas link: same for the Canvas chunk
    void boot();
  }, [boot]);

  /**
   * Pick the tab's project before any feed or board loads, so no work of another project shows
   * (COREPRODUC-702): the URL's `?project=`, else the one this browser opened last, else the default.
   * The pick goes into the URL in place, so a reload and a copied link keep it.
   */
  async function openProject(bundle?: Pick<BootBundle, "projects" | "board" | "board_rev">) {
    if (projectOpened.current) return;
    if (!bundle) {
      // Retry once if the early pre-/init probe failed; a second failure throws so projects are not disabled.
      const paths = await daemonPathsStrict(API).catch(() => daemonPathsStrict(API));
      if (!paths.has("/projects") && !paths.has("/projects/")) {
        console.info("[projects] off: the backend has no /projects");
        setActiveProject(null);
        return;
      }
    }
    // From GET /bootstrap the list and the picked project's board are in hand (COREPRODUC-842).
    const list = bundle ? bundle.projects || [] : (await api<{ projects: Project[] }>("/projects")).projects || [];
    let last = "";
    try {
      last = localStorage.getItem(LAST_PROJECT_KEY) || "";
    } catch {
      /* no storage: the default project */
    }
    const w = topWindow();
    const picked = pickProject(list, projectFromSearch(w.location.search), last);
    setCurrentProject(picked?.id || null, picked?.default);
    if (picked) {
      // The board loads here, before the feeds and before any edit. Bug fixed (first occurrence
      // 2026-11-18, crawl-fixes e2e of COREPRODUC-702 PR 2, before release): loaded later, it replaced
      // a node added in the meantime.
      try {
        const saved = bundle ?? (await api<{ board: unknown; board_rev: number }>(`/projects/${encodeURIComponent(picked.id)}/board`));
        boardRev.current = saved.board_rev;
        boardLoaded.current = saved.board ? readProjectFile(JSON.stringify(saved.board)) : null;
        if (boardLoaded.current) boardSaved.current = JSON.stringify(boardLoaded.current);
        boardStale.current = false; // a retry after a failed load: no save ran before it (CodeRabbit on #688)
        projectOpened.current = true; // a failed load leaves it unset, so the next boot() tries again
      } catch (err) {
        boardStale.current = true; // do not overwrite a board that did not load
        setLog(`The board did not load: ${plainError(err)}. Reload to try again.`);
      }
    }
    setProjects(list);
    setActiveProject(picked);
    if (!picked) return;
    try {
      localStorage.setItem(LAST_PROJECT_KEY, picked.id);
    } catch {
      /* ignore */
    }
    const href = projectHref(w.location.href, picked.id);
    if (href !== w.location.href) w.history.replaceState(w.history.state, "", href);
    console.info("[projects] opened", { id: picked.id, name: picked.name, projects: list.length });
  }

  /** First-run overlay of the local Studio. Boot opens it once it knows that no host serves this Studio. */
  function openOnboardOnce() {
    try {
      if (localStorage.getItem(ONBOARD_KEY) !== "done") setOnboardOpen(true);
    } catch {
      setOnboardOpen(true);
    }
  }

  useEffect(() => {
    try {
      const stored = parseLibraryStore(localStorage.getItem(LIBRARY_STORAGE_KEY));
      if (stored.length) {
        setCast(stored.map(asCastRow));
        console.info("[library] loaded", { count: stored.length });
      }
    } catch {
      /* ignore */
    }
    setLibraryReady(true);
  }, []);

  useEffect(() => {
    if (!libraryReady) return;
    try {
      localStorage.setItem(LIBRARY_STORAGE_KEY, serializeLibraryStore(libraryItems));
    } catch {
      /* ignore */
    }
  }, [libraryItems, libraryReady]);

  useEffect(() => {
    setModelsOpen(false);
  }, [page]);


  useEffect(() => {
    if (page !== "cost") return;
    void api<{ totals?: Record<string, number> }>("/cost/report")
      .then((body) => setCosts(Object.fromEntries(Object.entries(body.totals || {}).filter(([, amount]) => amount > 0))))
      .catch((err) => setCosts(plainError(err)));
  }, [page]);

  useEffect(() => {
    if (page !== "collab") return;
    void api<{ sessions: { id: string; name: string }[] }>("/collab/sessions")
      .then((body) => setSessions(body.sessions || []))
      .catch((err) => setLog(plainError(err)));
  }, [page]);

  useEffect(() => {
    function fromGesture(ev: PointerEvent) {
      const id = gesturePointerRef.current;
      return id === null || ev.pointerId === id;
    }
    function end() {
      gesturePointerRef.current = null;
      if (panRef.current) {
        panRef.current = null;
        setPanning(false);
      }
      const box = marqueeRef.current;
      if (box) {
        marqueeRef.current = null;
        setMarquee((m) => {
          if (m && m.w > 4 && m.h > 4) {
            const v = viewportRef.current;
            const hit = nodesInRect(graphRef.current, {
              x: (m.x - v.x) / v.zoom,
              y: (m.y - v.y) / v.zoom,
              w: m.w / v.zoom,
              h: m.h / v.zoom,
            });
            setSelection((sel) => (box.add ? [...new Set([...sel, ...hit])] : hit));
          }
          return null;
        });
      }
      const drag = dragRef.current;
      if (drag && !drag.moved) {
        setSelection(drag.click);
        setSelectedEdge(null);
      } else if (drag) {
        setGraphHistory((h) => settle(h, drag.base));
      }
      dragRef.current = null;
    }
    function move(ev: PointerEvent) {
      if (!fromGesture(ev)) return;
      // No button held: the pointerup was missed (released outside the window), so end the gesture.
      if (ev.buttons === 0 && (panRef.current || marqueeRef.current || dragRef.current)) return end();
      const pan = panRef.current;
      if (pan) {
        setViewport((v) => ({ ...v, x: pan.vx + ev.clientX - pan.x, y: pan.vy + ev.clientY - pan.y }));
        return;
      }
      const box = marqueeRef.current;
      const rect = boardRef.current?.getBoundingClientRect();
      if (box && rect) {
        const px = ev.clientX - rect.left;
        const py = ev.clientY - rect.top;
        setMarquee({ x: Math.min(box.x, px), y: Math.min(box.y, py), w: Math.abs(px - box.x), h: Math.abs(py - box.y) });
        return;
      }
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 4) return;
      if (!drag.moved) {
        // What moves becomes the selection, so Delete acts on the node just dragged.
        setSelection(Object.keys(drag.starts));
        setSelectedEdge(null);
      }
      drag.moved = true;
      const zoom = viewportRef.current.zoom;
      const dx = (ev.clientX - drag.x) / zoom;
      const dy = (ev.clientY - drag.y) / zoom;
      setGraphHistory((h) => preview(h, moveNodes(h.present, drag.starts, dx, dy)));
    }
    function up(ev: PointerEvent) {
      if (!fromGesture(ev)) return;
      end();
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", end);
    };
  }, []);

  const usable = (model?: Model) => {
    if (!model) return false;
    if (model.provider === "mock") return true;
    return !!model.available && !!doctor.live_spend;
  };
  const modelRank = useCallback(
    (row: { provider?: string }) =>
      availabilityRank(modelAvailability(row as Model, doctor.providers?.[row.provider || ""], !!doctor.live_spend)),
    [doctor],
  );

  const ratios = selected?.constraints?.aspect_ratios || [];
  const durs = useMemo(() => {
    const max = Number(selected?.constraints?.max_duration || 0);
    if (!max) return [] as number[];
    const picks = [3, 5, 6, 8, 10, 15].filter((n) => n <= max);
    if (!picks.length) picks.push(max);
    return [...new Set(picks)];
  }, [selected]);

  const projectRuns = useMemo(() => {
    if (activeProject) return runs; // GET /runs?project= already holds this project's runs only
    const ids = new Set(runIds);
    return ids.size ? runs.filter((r) => ids.has(r.id)) : runs.slice(-3);
  }, [activeProject, runIds, runs]);
  const lastRun = projectRuns.at(-1);
  /** Nodes of this browser's runs that are still going (a run started before a reload), with their start. */
  const goingNodes = useMemo(() => {
    const out: Record<string, number> = {};
    for (const run of projectRuns.filter((r) => r.state && RUN_GOING.has(r.state))) {
      const start = Date.parse(run.started_at || run.created_at || "") || Date.now();
      for (const id of [...Object.keys(run.nodes || {}), ...(run.workflow?.nodes || []).map((n) => n.id || "")]) if (id) out[id] = start;
    }
    return out;
  }, [projectRuns]);
  const hasGoing = Object.keys(goingNodes).length > 0;
  useEffect(() => {
    if (!hasGoing || busy) return; // a run this page started is polled by generate()
    const tick = window.setTimeout(() => void loadMedia().catch(() => {}), 3000);
    return () => window.clearTimeout(tick);
  }, [busy, hasGoing, loadMedia, runs]);
  /** A node's run state: this page's run, else a run still going from before a reload. */
  const nodeState = (id: string) => nodeRuns[id] ?? (goingNodes[id] ? { state: "running" as const, startedAt: goingNodes[id] } : undefined);
  const lastDigest = lastRun?.outputs?.[0];
  const canvasSelected = page === "canvas" ? graph.nodes.find((n) => n.id === selectedNode) : undefined;
  const wantsInsp = page === "canvas" && inspectorOpen && Boolean(canvasSelected);
  const lastStill = useMemo(() => {
    for (const run of [...projectRuns].reverse()) {
      for (const id of [...(run.outputs || [])].reverse()) {
        const row = assets.find((a) => a.id === id);
        if (row?.mime?.startsWith("image/")) return id;
      }
    }
    return assets.find((a) => a.mime?.startsWith("image/"))?.id || null;
  }, [assets, projectRuns]);

  function imageAssetId(id: string | null): string | null {
    if (!id) return null;
    const row = assets.find((item) => item.id === id);
    return row?.mime?.startsWith("image/") ? id : null;
  }

  /**
   * The still this page animates or edits. Video uses its start frame only. Bug fixed (first
   * occurrence, 2026-11-13 production crawl, COREPRODUC-639): a reference added on the Image page won
   * over the Video start frame, and a paid clip started from the wrong picture.
   */
  function pageStill(): string | null {
    return page === "video" ? imageAssetId(firstFrameId) : imageAssetId(uploadId) || imageAssetId(firstFrameId);
  }

  function animateStill(model?: Model): boolean {
    const caps = model?.capabilities || [];
    if (!caps.includes("i2v")) return false;
    if (!caps.includes("t2v")) return true;
    return Boolean(pageStill());
  }

  function skillFor(model?: Model): string {
    const caps = model?.capabilities || [];
    const videoJob = caps.includes("t2v") || caps.includes("i2v");
    if (page === "canvas" && skillRef && !graphEdited) return skillRef;
    if (caps.includes("voice_clone") && !videoJob && !caps.includes("t2i")) return "@tryvinci/voice-clone";
    if (caps.includes("tts") && !videoJob && !caps.includes("t2i")) return "@tryvinci/tts";
    if (caps.includes("lipsync") && !videoJob) return "@tryvinci/lipsync";
    if (caps.includes("upscale") && !caps.includes("i2i") && !caps.includes("t2i") && !videoJob) return "@tryvinci/video-upscale";
    if ((caps.includes("i2i") || caps.includes("upscale")) && !videoJob && !caps.includes("t2i")) return "@tryvinci/image-upscale";
    if (caps.includes("i2i") && caps.includes("t2i") && Boolean(pageStill()) && !videoJob) {
      return "@tryvinci/image-upscale";
    }
    if (videoJob) return "@tryvinci/video-generate";
    return "@tryvinci/image-generate";
  }

  function shownResolution(): string {
    const valid = selected?.constraints?.resolutions ?? [];
    return valid.includes(resolution) ? resolution : optionDefault(selected, "resolution", valid);
  }

  /** The quality the chips show: the pick when the model lists it, else the provider's default (or none). */
  function shownQuality(): string {
    const valid = qualityOptions(selected);
    return valid.includes(quality) ? quality : selected?.constraints?.defaults?.quality || "";
  }

  function modelListsResolution(modelId: string | undefined, value: unknown): boolean {
    const allowed = models.find((m) => m.id === modelId)?.constraints?.resolutions;
    return Boolean(allowed?.includes(String(value ?? "")));
  }

  function shotInputs(base: Record<string, unknown>) {
    const inputs = { ...base };
    // Send the aspect the chip shows: the picked one, else the model's first ratio. Bug fixed (first
    // occurrence 2026-11-11, hosted Studio check, COREPRODUC-585): with no pick the chip showed 16:9
    // but the run sent no aspect, so Seedream 4.5 made a square still.
    const aspect = aspectRatio || ratios[0];
    if (aspect && ratios.length) inputs.aspect_ratio = aspect;
    if (duration && mode.showMotion) inputs.duration = Number(duration);
    // Send the resolution the pills show. A value from another model is not on this list.
    const shown = shownResolution();
    if (shown) inputs.resolution = shown;
    // Send the quality the chips show (2026-11-21: Higgsfield got none and made "low" images).
    const level = shownQuality();
    if ((page === "image" || page === "video") && level) inputs.quality = level;
    if (scale && mode.showScale) inputs.scale = scale;
    if (mode.showOptical) {
      if (camera) inputs.camera = camera;
      if (lens) inputs.lens = lens;
      if (look) inputs.look = look;
      if (lighting) inputs.lighting = lighting;
      if (palette) inputs.palette = palette;
      if (aperture) inputs.aperture = aperture;
      if (genre) inputs.genre = genre;
    }
    if (motion && mode.showMotion) inputs.motion = motion;
    if (scene && mode.showScene) inputs.scene = scene;
    if (mode.showMagnific) {
      inputs.creativity = creativity;
      inputs.resemblance = resemblance;
      inputs.hdr = hdr;
      inputs.fractality = fractality;
      inputs.optimized_for = optimizedFor;
      inputs.engine = engine;
    }
    // On Video the input mode decides: References sends no frames, Start frame no end frame (COREPRODUC-667).
    const videoFrames = page !== "video" || extendMode || videoRefMode !== "refs";
    if ((mode.showFrames || page === "video") && firstFrameId && videoFrames) {
      inputs.first_frame_url = firstFrameId;
      inputs.start_image_url = firstFrameId;
      inputs.image = firstFrameId;
      inputs.media = firstFrameId;
    }
    if ((mode.showFrames || page === "video") && lastFrameId && (page !== "video" || (!extendMode && videoRefMode === "start-end"))) {
      inputs.last_frame_url = lastFrameId;
      inputs.tail_image_url = lastFrameId;
    }
    if (page === "video") {
      if (seed.trim()) inputs.seed = Number(seed) || seed;
      if (steps.trim()) inputs.steps = Number(steps);
      if (audioId) inputs.audio = audioId;
      if (extendClipId) inputs.video = extendClipId;
      // Open references go apart from the start frame, so a host keeps the run on text-to-video.
      if (!extendMode && videoRefMode === "refs" && videoExtraIds.length) inputs.reference_urls = videoExtraIds;
    }
    if (mode.showStill && uploadId && page !== "video") {
      inputs.media = uploadId;
      if (!inputs.image) inputs.image = uploadId;
    }
    if (mode.showCast || mode.showStill) {
      const urls: string[] = [];
      if (typeof inputs.image === "string" && inputs.image) urls.push(inputs.image);
      const mapped = providerMentionInputs(String(inputs.prompt || prompt), libraryItems, selected, urls);
      if (mapped.image_urls.length) {
        inputs.image_urls = mapped.image_urls;
        if (!inputs.image) inputs.image = mapped.image_urls[0];
      }
      if (mapped.soul_id) inputs.soul_id = mapped.soul_id;
    }
    return inputs;
  }

  /**
   * Attach @mentioned Library refs onto each generate node before /runs.
   *
   * Typed `@Name` (no popover click) still sends that character's stills.
   */
  function withMentionRefs(g: Graph, model?: Model): Graph {
    let next = g;
    for (const n of g.nodes) {
      const text = promptValue(n.params) || prompt;
      const chosen = mentionedItems(text, libraryItems);
      if (!chosen.length) continue;
      let params = n.params || {};
      for (const item of chosen) {
        for (const id of item.refs) params = addRef(params, mentionRole(item.kind), id);
      }
      const mapped = providerMentionInputs(
        text,
        libraryItems,
        model,
        refsOf(params).map((row) => row.assetId),
      );
      if (mapped.soul_id) params = { ...params, soul_id: mapped.soul_id };
      next = setParams(next, n.id, params);
    }
    return next;
  }

  function applyLibraryMention(nodeId: string, item: LibraryItem) {
    setGraph((g) => {
      let params = g.nodes.find((n) => n.id === nodeId)?.params || {};
      for (const id of item.refs) params = addRef(params, mentionRole(item.kind), id);
      console.info("[library] canvas mention", { nodeId, name: item.name, refs: item.refs.length });
      return setParams(g, nodeId, params);
    });
  }

  function stampSelected(patch: Record<string, unknown>) {
    if (!selectedNode) return;
    setGraph((g) => setParams(g, selectedNode, patch));
  }

  function stepHistory(dir: "undo" | "redo") {
    const next = dir === "undo" ? undo(graphHistory) : redo(graphHistory);
    if (next === graphHistory) return;
    setGraphHistory(next);
    // The delete notice is done once the delete is undone (COREPRODUC-650 canvas-8).
    setLog((cur) => (cur.endsWith("Undo with ⌘Z.") ? "" : cur));
    // Undoing an insert or duplicate must not leave its id selected (Delete and the drawer would point at nothing).
    const ids = new Set(next.present.nodes.map((n) => n.id));
    setSelection((sel) => sel.filter((id) => ids.has(id)));
    setSelectedEdge(null);
  }

  function boardSize(): { w: number; h: number } {
    const r = boardRef.current?.getBoundingClientRect();
    return { w: r?.width || 0, h: r?.height || 0 };
  }

  /** Zoom by `factor` around the board centre. */
  function zoomBy(factor: number) {
    const { w, h } = boardSize();
    setViewport((v) => zoomAt(v, v.zoom * factor, w / 2, h / 2));
  }

  function fitTo(nodes: GraphNode[]) {
    const { w, h } = boardSize();
    // offsetHeight ignores the board's zoom transform, so these are graph units.
    const heights = new Map<string, number>();
    boardRef.current?.querySelectorAll<HTMLElement>(".node[data-id]").forEach((el) => {
      if (el.dataset.id) heights.set(el.dataset.id, el.offsetHeight);
    });
    setViewport(fitView(nodes, w, h, undefined, heights));
  }

  function runShortcut(id: ShortcutId) {
    switch (id) {
      case "undo":
        return stepHistory("undo");
      case "redo":
        return stepHistory("redo");
      case "delete":
        return deleteSelection();
      case "addNode":
        return openAddMenu();
      case "clear":
        closeAddMenu();
        setCtxMenu(null);
        setRenamingGroup(null);
        setSheetOpen(false);
        setSelectedNode(null);
        setSelectedEdge(null);
        setInspectorOpen(false);
        setCanvasTool("select");
        setHistoryOpen(false);
        setMenuEpoch((n) => n + 1);
        return;
      case "comment":
        setCanvasTool((tool) => (tool === "comment" ? "select" : "comment"));
        return;
      case "duplicate": {
        if (!selection.length) return;
        const copies = selection.map((id) => {
          const src = graph.nodes.find((n) => n.id === id);
          return [id, (src?.capability || "node") + "-" + Math.random().toString(16).slice(2, 6)] as const;
        });
        setGraph((g) => copies.reduce((acc, [id, copyId]) => duplicateNode(acc, id, copyId), g));
        setSelection(copies.map(([, copyId]) => copyId));
        setLog(copies.length === 1 ? "Duplicated." : `Duplicated ${copies.length} steps.`);
        return;
      }
      case "selectAll":
        setSelection(graph.nodes.map((n) => n.id));
        setSelectedEdge(null);
        return;
      case "runSelection":
        return runNodes(selection);
      case "runAll": {
        const blocker = graph.nodes.length ? runBlocker(graph.nodes.map((n) => n.id)) : "Add a step first. Press N, or pick a card.";
        if (blocker) return setLog(blocker);
        return void generate({ graph: true });
      }
      case "group":
        return groupSelection();
      case "ungroup":
        return ungroupSelection();
      case "fit":
        return fitTo(graph.nodes);
      case "fitSelection": {
        // A selected wire is the selection (Delete removes it first), so fit its two ends.
        const ids = selectedEdge ? [selectedEdge.src, selectedEdge.dst] : selection;
        const rows = graph.nodes.filter((n) => ids.includes(n.id));
        return fitTo(rows.length ? rows : graph.nodes);
      }
      case "resetView": {
        const { w, h } = boardSize();
        return setViewport((v) => zoomAt(v, 1, w / 2, h / 2));
      }
      case "zoomIn":
        return zoomBy(1.2);
      case "zoomOut":
        return zoomBy(1 / 1.2);
      case "panMode":
        return setCanvasTool("pan");
      case "selectMode":
        return setCanvasTool("select");
      case "help":
        return setSheetOpen((open) => !open);
    }
  }

  function groupSelection() {
    if (selection.length < 2) {
      setLog("Select two or more steps to group. Shift-click, or drag a box.");
      return;
    }
    if (groupOf(graph, selection)) {
      setLog("Already a group. Double-click the title to rename.");
      return;
    }
    const id = "group-" + Math.random().toString(16).slice(2, 6);
    setGraph((g) => groupNodes(g, selection, id));
    setLog(`Grouped ${selection.length} steps. Double-click the title to rename.`);
  }

  function ungroupSelection() {
    const next = ungroupNodes(graph, selection);
    if (next === graph) {
      setLog("Nothing selected is in a group.");
      return;
    }
    setGraph(next);
    setLog("Ungrouped.");
  }

  /** Save the live board onto the active page, then open `id`. */
  function showPage(id: string) {
    if (id === project.active) return;
    const saved = writeActive(project, graph, comments, viewport);
    const page = saved.pages.find((row) => row.id === id);
    if (!page) return;
    setProject({ ...saved, active: id });
    resetGraph(page.graph);
    setComments(page.comments || []);
    setViewport(page.viewport || HOME_VIEW);
    setSelection([]);
    setSelectedEdge(null);
  }

  function createPage() {
    const id = "page-" + Math.random().toString(16).slice(2, 6);
    const saved = writeActive(project, graph, comments, viewport);
    const next = addBoardPage(saved, id);
    setProject(next);
    resetGraph({ nodes: [], edges: [] });
    setComments([]);
    setViewport(HOME_VIEW);
    setSelection([]);
    setSelectedEdge(null);
  }

  function deletePage(id: string) {
    const saved = writeActive(project, graph, comments, viewport);
    const next = removeBoardPage(saved, id);
    if (next === saved) return;
    setProject(next);
    if (next.active !== project.active) {
      const page = activePage(next);
      resetGraph(page.graph);
      setComments(page.comments || []);
      setViewport(page.viewport || HOME_VIEW);
      setSelection([]);
      setSelectedEdge(null);
    }
  }

  function scopeCost(scope: RunScope, ids: string[]) {
    if (scope === "page") return runCost(graph.nodes.map((n) => n.id), new Set(graph.nodes.map((n) => n.id)), true);
    if (scope === "node") return runCost(ids, new Set(ids), true);
    return runCost(ids);
  }

  function scopeBlocker(scope: RunScope, ids: string[]) {
    if (scope === "page") return runBlocker(graph.nodes.map((n) => n.id), true);
    if (scope === "node") return runBlocker(ids, true);
    return runBlocker(ids, false);
  }

  /** Selection-toolbar run. Card Run and "Run this node only" stay on `runNodes`. */
  function runScoped(scope: RunScope) {
    if (scope === "page") runNodes(graph.nodes.map((n) => n.id), true);
    else if (scope === "node") runNodes(selection, true);
    else runNodes(selection, false);
  }

  function applyEdgeStyle(style: EdgeStyle) {
    setProject((current) => ({ ...current, edgeStyle: style }));
    const pairs = edgesForStyle(graph, selection, selectedEdge);
    if (pairs.length) setGraph((g) => setEdgeStyle(g, pairs, style));
  }

  function instanceSelection() {
    if (!selection.length) return;
    const copies = selection.map((id) => {
      const src = graph.nodes.find((n) => n.id === id);
      return [id, (src?.capability || "node") + "-" + Math.random().toString(16).slice(2, 6)] as const;
    });
    setGraph((g) => instanceNodes(g, copies.map(([id]) => id), copies.map(([, copyId]) => copyId)));
    setSelection(copies.map(([, copyId]) => copyId));
    setLog(copies.length === 1 ? `Instanced ${copies[0][0]}.` : `Instanced ${copies.length} nodes.`);
  }

  function selectionAnchor(): { x: number; y: number; below: boolean } | null {
    const nodes = graph.nodes.filter((n) => selection.includes(n.id));
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    if (nodes.length) {
      for (const n of nodes) {
        left = Math.min(left, n.x || 0);
        right = Math.max(right, (n.x || 0) + NODE_W);
        top = Math.min(top, n.y || 0);
        bottom = Math.max(bottom, (n.y || 0) + NODE_H);
      }
    } else if (selectedEdge) {
      const a = graph.nodes.find((n) => n.id === selectedEdge.src);
      const b = graph.nodes.find((n) => n.id === selectedEdge.dst);
      if (!a || !b) return null;
      const x1 = (a.x || 0) + NODE_W;
      const y1 = (a.y || 0) + portY(0);
      const x2 = b.x || 0;
      const y2 = (b.y || 0) + portY(0);
      left = Math.min(x1, x2);
      right = Math.max(x1, x2);
      top = Math.min(y1, y2);
      bottom = Math.max(y1, y2);
    } else return null;
    const screenTop = top * viewport.zoom + viewport.y;
    const screenBottom = bottom * viewport.zoom + viewport.y;
    const below = screenTop < 56;
    return { x: ((left + right) / 2) * viewport.zoom + viewport.x, y: below ? screenBottom : screenTop, below };
  }

  /** True when a different pointer already owns the pan, marquee, or drag. */
  function gestureTaken(pointerId: number): boolean {
    const owner = gesturePointerRef.current;
    return owner !== null && owner !== pointerId;
  }

  /** Start a drag of `ids` (a node, a selection, or a frame's members); a plain click selects `click`. */
  function startDrag(ev: { clientX: number; clientY: number; pointerId: number }, ids: string[], click: string[]) {
    if (gestureTaken(ev.pointerId)) return;
    gesturePointerRef.current = ev.pointerId;
    dragRef.current = {
      starts: Object.fromEntries(graph.nodes.filter((n) => ids.includes(n.id)).map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }])),
      click,
      x: ev.clientX,
      y: ev.clientY,
      moved: false,
      base: graph,
    };
  }

  /** Right-click menu at the pointer, in board coords. */
  function openCtxMenu(ev: { clientX: number; clientY: number; preventDefault: () => void }) {
    ev.preventDefault();
    const r = boardRef.current?.getBoundingClientRect();
    if (!r) return;
    closeAddMenu();
    setCtxMenu({ x: Math.min(ev.clientX - r.left, r.width - 260), y: Math.min(ev.clientY - r.top, r.height - 280) });
  }

  /** Delete the selected wire, or else the selected nodes and their wires. */
  function deleteSelection() {
    if (selectedEdge) {
      setGraph((g) => disconnect(g, selectedEdge.src, selectedEdge.dst));
      setLog("Connection removed.");
      setSelectedEdge(null);
    } else if (selection.length) {
      const gone = selection;
      setGraph((g) => removeNodes(g, gone));
      setLog(gone.length === 1 ? "Deleted. Undo with ⌘Z." : `Deleted ${gone.length} steps. Undo with ⌘Z.`);
      setSelection([]);
    } else return;
  }

  async function ingest(file: File, onShare?: (share: number) => void): Promise<Asset> {
    // COREPRODUC-650 image-14: a 4 s upload showed nothing. The line goes when the upload ends;
    // callers then say what they did with the file. A caller that shows progress on the file itself
    // passes onShare, and the status line stays out of it (COREPRODUC-815).
    let uploading = onShare ? "" : `Uploading ${file.name}…`;
    if (uploading) setLog(uploading);
    const progress = onShare || ((share: number) => setLog((uploading = `Uploading ${file.name}… ${Math.round(share * 100)}%`))); // a large file on a host
    const asset = await uploadFile<Asset>(API, file, progress).finally(() => setLog((cur) => (cur === uploading ? "" : cur)));
    const mime = asset.mime && asset.mime !== "application/octet-stream" ? asset.mime : file.type || asset.mime;
    const stored = { ...asset, mime };
    setAssets((rows) => (rows.some((row) => row.id === stored.id) ? rows : [stored, ...rows]));
    return stored;
  }

  /** Media nodes with an upload in flight: a second paste makes a new node (CodeRabbit on #833). */
  const filling = useRef(new Set<string>());
  /** Upload `file` into Media node `id`: its asset, mime and kind (image, video or audio). */
  function fillMedia(id: string, file: File, done = "File added.") {
    const epoch = graphEpochRef.current; // a board page switch during the upload must not edit the new page
    filling.current.add(id);
    void ingest(file)
      .then((asset) => {
        if (epoch !== graphEpochRef.current) return setLog(`${file.name} is in Assets. The board changed before the upload ended.`);
        const kind = asset.mime?.startsWith("video/") ? "video" : asset.mime?.startsWith("audio/") ? "audio" : "image";
        setGraph((g) => setParams(g, id, { asset: asset.id, mime: asset.mime, kind }));
        setLog(done);
      })
      .catch((err) => setLog(plainError(err)))
      .finally(() => filling.current.delete(id));
  }

  /** A file pasted on the canvas (COREPRODUC-809): it fills the selected empty Media node, else a new one. */
  function pasteToCanvas(file: File) {
    const node = graph.nodes.find((n) => n.id === selectedNode);
    const empty = node?.capability === "media" && !node.params?.asset && !filling.current.has(node.id);
    const into = empty ? node.id : insertNode("media");
    fillMedia(into, file, "Pasted.");
  }

  /** The Image page's one reference, from the + button or a paste. */
  function addImageRef(file: File) {
    if (refUpload) return setLog("Wait for the upload to finish."); // one reference upload at a time (CodeRabbit on #842)
    setLog(""); // the chip shows this upload; an old "Reference added." would say otherwise
    const url = URL.createObjectURL(file);
    setRefUpload({ url, share: 0 }); // the chip shows the file and its progress (COREPRODUC-815)
    void ingest(file, (share) => setRefUpload((cur) => (cur?.url === url ? { url, share } : cur)))
      .then((asset) => {
        setUploadId(asset.id);
        setLog("Reference added.");
      })
      .catch((err) => setLog(plainError(err)))
      .finally(() => {
        setRefUpload((cur) => (cur?.url === url ? null : cur));
        URL.revokeObjectURL(url);
      });
  }

  function nodeDigest(id: string): string | null {
    for (const run of [...projectRuns].reverse()) {
      const row = run.nodes?.[id];
      if (row?.output) return row.output;
      if (row?.outputs?.[0]) return row.outputs[0];
    }
    const node = graph.nodes.find((n) => n.id === id);
    const asset = node?.params?.asset;
    if (typeof asset === "string" && asset && !asset.startsWith("{{")) return asset;
    return null;
  }

  async function generate(opts?: { nodeIds?: string[]; graph?: boolean; solo?: boolean }) {
    if (runBusy) return;
    const epoch = graphEpochRef.current;
    const model = selected;
    // Generate graph and node runs always send the canvas; animating a still is a page run.
    const animating = animateStill(model) && mode.showStill && !opts?.nodeIds?.length && !opts?.graph;
    const skill = skillFor(model);
    if (!model) {
      setLog("Models are still loading. Wait a moment and try again.");
      return;
    }
    // The same rule as the page's Generate button, for a run that skips it (a page that rerenders late).
    const pageRun = !opts?.nodeIds?.length && !opts?.graph && !(page === "canvas" && graphEdited);
    const blocked = !pageRun
      ? ""
      : page === "image"
        ? imageBlock(model, prompt, uploadId ? 1 : 0)
        : page === "video"
          ? videoBlock(model, { prompt, startId: firstFrameId, clipId: extendClipId, extendMode })
          : "";
    if (blocked) {
      setLog(blocked);
      return;
    }
    const generateNodes = graph.nodes.filter((n) => n.type === "generate");
    // A canvas run can get its image from an upstream node, so only page runs need one up front.
    // An edited canvas runs only from the Canvas page. Bug fixed (first occurrence 2026-11-11, hosted
    // Studio check, COREPRODUC-585): after a canvas edit, Generate on Image or Video ran the whole canvas
    // graph; the button showed 2 credits and the run asked for up to 17.
    const graphRun = !!opts?.graph || (page === "canvas" && graphEdited);
    const canvasRun = !animating && (!!opts?.nodeIds?.length || (graphRun && generateNodes.length > 0));
    // Image and Video page runs do not wait for each other; any other run waits for all of them (it shares
    // trackedRef). Bug fixed (first occurrence 2026-11-25, 1 customer report, COREPRODUC-791; Video:
    // COREPRODUC-792): one busy flag kept Generate off until the earlier run ended, a wait of 1-2 min.
    // Image and Video show a refusal above Generate and a failed run as a red card (COREPRODUC-692);
    // the canvas shows it on the node.
    const feedRun = !canvasRun && (page === "image" || page === "video");
    if (!feedRun && pageLog.current.jobs > 0) {
      // The ref, not the state: a click right after a start sees it. Say why, so the click does not look lost.
      console.info("[studio] run held: page jobs in flight", { jobs: pageLog.current.jobs, page });
      setLog("Wait for the Image and Video jobs to end, then run this.");
      return;
    }
    // Canvas nodes run on their pinned model or one the runtime picks: only page runs, targets that fall
    // back to the page model, and nodes pinned to it need it to be usable.
    const targets = new Set(opts?.nodeIds || []);
    const sent = targets.size ? graph.nodes.filter((n) => runSet(graph, targets, Boolean(opts?.solo)).has(n.id)) : generateNodes;
    const pageModelUsed =
      !canvasRun ||
      sent.some((n) => (targets.has(n.id) ? modelIdForNode(n, model.id, models, connected) : n.model_id) === model.id);
    if (pageModelUsed && model.provider !== "mock" && !usable(model)) {
      const status = modelAvailability(model, doctor.providers?.[model.provider], !!doctor.live_spend);
      if (status === "spend_off") {
        const text = "This model has a key, but paid runs are off. Turn on live spend, then try again.";
        setFailedRuns([]); // a click on Generate clears the old red cards
        if (page === "image" || page === "video") setProblem({ text });
        else setLog(text);
        return;
      }
      setPage("keys");
      setLog(
        status === "not_enabled"
          ? "This provider has a saved key but is not enabled. Open Connect."
          : "This model needs a key. Open Connect.",
      );
      return;
    }
    const inputs = runInputs(model);
    // GET /skills loads beside boot: a run with a skill before it answers waits for it.
    const skillRows = skill && !skills.some((s) => s.id === skill) ? await skillsAskRef.current : skills;
    const skillNodes = (skillRows.find((s) => s.id === skill)?.workflow?.nodes || []).filter((n) => n.type === "generate");
    // Skills like still-to-upscale generate their own media first; only a bare upscale needs a page image.
    const makesMedia = skillNodes.some((n) => n.capability === "t2i" || n.capability === "t2v");
    if (animating) {
      if (!inputs.media) {
        setLog("Add a still, then describe how it should move.");
        return;
      }
    } else if (!canvasRun && ((skill.includes("upscale") && !makesMedia) || page === "upscale") && !uploadId && !lastDigest) {
      setLog("Generate or drop a still first, then upscale.");
      return;
    }
    const held = pageLog.current;
    if (feedRun) setPageJobs(++held.jobs);
    else setBusy(true);
    setModelsOpen(false);
    setLog("Generating…");
    setProblem(null);
    setFailedRuns([]);
    const runPage = page;
    const rev = formRev.current;
    /** The refusal, unless the prompt, model or page changed while the run was sent. */
    const refuse = (found: RunProblem) => {
      if (formRev.current === rev) setProblem(found);
      else console.info("[studio] refusal not shown: the form changed", { text: found.text });
    };
    const times = feedRun && page === "image" && batchCount === 4 ? 4 : 1;
    // This job's cards are keyed first..first+times-1, so a job that ends leaves the other jobs' cards.
    const first = cardSeq.current;
    cardSeq.current += times;
    const dropCard = (i: number) =>
      setCardClocks((s) => {
        const left = s && Object.fromEntries(Object.entries(s).filter(([k]) => Number(k) !== first + i));
        return left && Object.keys(left).length ? left : null;
      });
    // Register the cards now, with their page: before this, the other page showed fallback cards (PR #796 review).
    if (feedRun) setCardClocks((s) => ({ ...s, ...Object.fromEntries(Array.from({ length: times }, (_, i) => [first + i, { page: runPage, clock: null }])) }));
    try {
      const payload: Record<string, unknown> = { inputs, preference: pref };
      if (animating) {
        payload.workflow = {
          id: "image-to-video",
          version: "1.0.0",
          preference: pref,
          nodes: [
            {
              id: "generate",
              type: "generate",
              capability: "i2v",
              model_id: model.id,
              params: {
                prompt: "{{inputs.prompt}}",
                image: "{{inputs.image}}",
                media: "{{inputs.media}}",
                aspect_ratio: "{{inputs.aspect_ratio}}",
                duration: "{{inputs.duration}}",
                resolution: "{{inputs.resolution}}",
                quality: "{{inputs.quality}}", // a sign-in row's quality pick (COREPRODUC-743)
                camera: "{{inputs.camera}}",
                lens: "{{inputs.lens}}",
                look: "{{inputs.look}}",
                lighting: "{{inputs.lighting}}",
                palette: "{{inputs.palette}}",
                motion: "{{inputs.motion}}",
                aperture: "{{inputs.aperture}}",
                genre: "{{inputs.genre}}",
                first_frame_url: "{{inputs.first_frame_url}}",
                last_frame_url: "{{inputs.last_frame_url}}",
                image_urls: "{{inputs.image_urls}}",
              },
            },
          ],
          edges: [],
        };
      }
      const cap = Number(maxCost);
      if (maxCost !== "" && !Number.isNaN(cap)) payload.max_cost = cap;
      /** A node's params as its pills show them for its model (see fitToModel). */
      const fitNode = (n: GraphNode): GraphNode => {
        const row = models.find((m) => m.id === n.model_id);
        return row ? { ...n, params: fitToModel(n.params || {}, row.constraints || {}) } : n; // no limits: no pills, so none sent
      };
      // Canvas nodes this run will show state on.
      let tracked: string[] = [];
      if (targets.size) {
        const keep = runSet(graph, targets, Boolean(opts?.solo));
        // Only generate nodes run and report back; a Text node in the set is not an error (COREPRODUC-640).
        tracked = [...keep].filter((id) => graph.nodes.find((n) => n.id === id)?.type === "generate");
        // Text nodes go in before the slice: "This node only" leaves them out of it (COREPRODUC-640).
        const filled = inlineText(graph);
        const slice = {
          ...filled,
          nodes: filled.nodes.filter((n) => keep.has(n.id)),
          edges: filled.edges.filter((e) => keep.has(e.src) && keep.has(e.dst)),
        };
        const runtime = runtimeGraph(withMentionRefs(slice, model));
        // Pin the models first, then copy for count: each copy runs on the model its node shows.
        const pinned = runtime.nodes.map((n) =>
          fitNode(targets.has(n.id) ? { ...n, model_id: modelIdForNode(n, model.id, models, connected) } : n),
        );
        const expanded = expandCounts({ nodes: pinned, edges: runtime.edges }, seedBase());
        payload.workflow = { id: "canvas-node", version: "1.0.0", preference: pref, nodes: expanded.nodes, edges: expanded.edges };
      } else if (!payload.workflow && graphRun && generateNodes.length) {
        tracked = generateNodes.map((n) => n.id);
        const runtime = runtimeGraph(withMentionRefs(inlineText(graph), model));
        const expanded = expandCounts({ nodes: runtime.nodes.map(fitNode), edges: runtime.edges }, seedBase());
        payload.workflow = { id: "canvas", version: "1.0.0", preference: pref, nodes: expanded.nodes, edges: expanded.edges };
      } else if (!payload.workflow) {
        payload.skill = skill;
        const only = skillNodes.length === 1 ? skillNodes[0] : undefined;
        const pageCanRun = Boolean(
          only?.capability && (model.capabilities || []).includes(only.capability),
        );
        if (skillNodes.length > 1) {
          // These nodes are routed later. The page resolution may not be in that model's list.
          delete inputs.resolution;
        } else if (only?.model_id && only.model_id !== model.id) {
          // The skill pins its own model. Keep the page resolution only if that model lists it.
          if (!modelListsResolution(only.model_id, inputs.resolution)) delete inputs.resolution;
        } else if (only && !pageCanRun) {
          delete inputs.resolution;
        }
        if (skillNodes.length <= 1 && (!only || pageCanRun)) payload.model_id = model.id;
      }
      trackedRef.current = tracked;
      if (tracked.length) setNodeRuns((prev) => ({ ...prev, ...Object.fromEntries(tracked.map((id) => [id, { state: "running" as const, startedAt: Date.now() }])) }));
      // Each picture of a batch has its own seed. Same inputs hit the cache: 4 runs gave 1 picture (COREPRODUC-575).
      const base = times > 1 ? Number(inputs.seed) || Math.floor(Math.random() * 2 ** 31) : 0;
      // The pictures of a batch run together. Bug fixed (first occurrence, 2026-11-13 production crawl,
      // COREPRODUC-642): count 4 waited for each run to end before posting the next, so the last started
      // about 60 s after the click. They are posted one after another (a host admits each against the
      // credits the earlier ones hold).
      // Each run is polled as soon as its POST answers, and its card has its own clock and leaves
      // the feed when that run ends. Bug fixed (first occurrence, 2026-11-18 prod logs, 1 user report):
      // a hosted POST takes 15-22 s (it submits to the provider), so the 4th run started about 50 s
      // after the click, but all 4 cards shared one clock and the results came back only together.
      // The 4 POSTs go out together. Bug fixed (2026-11-26, 1 user report): sent one after another, a
      // Higgsfield batch started its 4th picture about 45 s after the click (each POST 11-18 s in prod
      // logs, 3 cards "Waiting to start…"). A host still admits them one at a time (its admission lease,
      // COREPRODUC-646), so they cannot pass on credits that cover fewer runs. A host POST that answers
      // at once is COREPRODUC-687.
      const seconds = averageSeconds(runs, model?.id || "", modelKind(model?.capabilities || []));
      const startedAt = Date.now(); // when the POSTs are sent, not when React runs the updater
      if (feedRun) setCardClocks((s) => s && { ...s, ...Object.fromEntries(Array.from({ length: times }, (_, i) => [first + i, { page: runPage, clock: { startedAt, seconds } }])) });
      const answers = await Promise.allSettled(
        Array.from({ length: times }, async (_, i) => {
          const run = await postRun(times > 1 ? { ...payload, inputs: { ...inputs, seed: base + i } } : payload).catch((err) => {
            if (feedRun) dropCard(i); // never started
            throw err;
          });
          console.info("[studio] batch: run posted", { card: i, run: run.id, state: run.state });
          // When its run ends, the feed reloads (a host has no /library: its feed comes from /runs and
          // /assets), then its card leaves. This runs beside the batch, so a stalled reload cannot hold
          // it; it also handles a failed poll at once (the batch still reports it).
          const follow = waitRun(run);
          const leave = (ended?: Run) => {
            if (feedRun && ended?.state === "failed") {
              // This run's card turns red with its reason; the other cards go on (COREPRODUC-692).
              console.warn("[studio] run failed", { card: i, run: ended.id, error: ended.error });
              setFailedRuns((rows) => [...rows, { page: runPage, problem: problemOf(typeof ended.error === "string" ? ended.error : "") }]);
              dropCard(i);
              return;
            }
            if (!feedRun || times < 2) return;
            void loadMedia()
              .catch((err) => console.warn("[studio] batch: feed reload failed", { card: i, err: String(err) }))
              .finally(() => dropCard(i));
          };
          follow.then(leave, () => leave());
          return { run, follow };
        }),
      );
      const ok = answers.flatMap((a) => (a.status === "fulfilled" ? [a.value] : []));
      const posted = ok.map((a) => a.run);
      const followed = ok.map((a) => a.follow);
      let refused: unknown = answers.find((a): a is PromiseRejectedResult => a.status === "rejected")?.reason ?? null;
      if (posted.length) setRunIds((ids) => [...ids, ...posted.map((run) => run.id)]);
      if (!posted.length) throw refused ?? new Error("Generate did not start a run.");
      if (refused) console.warn("[studio] batch: some runs did not start", { started: posted.length, of: times, err: String(refused) });
      // One failed poll must not drop the runs that finish: keep their results, report the failure apart.
      const polled = await Promise.allSettled(followed);
      const started = polled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const lost = polled.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (!started.length) throw lost?.reason ?? new Error("Generate did not start a run.");
      if (lost) {
        refused = refused ?? lost.reason;
        console.warn("[studio] batch: a run could not be followed", { err: String(lost.reason) });
      }
      const body: Run = started.find((run) => run.state === "completed") || started[started.length - 1];
      // A refused POST (or a lost poll) in a batch: shown now, so a failed feed reload below cannot hide it.
      const refusedText = refused ? `${started.length} of ${times} came back. ${plainError(refused)}` : "";
      if (refused && feedRun) refuse({ ...problemOf(refused), text: refusedText });
      if (tracked.length) {
        const results = await nodeRunStates(body, tracked);
        if (epoch === graphEpochRef.current) setNodeRuns((prev) => ({ ...prev, ...results }));
        // Recorded: a later failure (media refresh) is logged but must not mark these nodes as errors.
        trackedRef.current = [];
      }
      await loadMedia();
      if (body.exported_outputs?.length) {
        autoImportPhotosExports(body.exported_outputs);
      }
      const line =
        body.state === "completed"
          ? page === "image"
            ? "Your still is in the feed."
            : page === "video"
              ? "Your clip is in History."
              : "Done. It is on the board."
          : feedRun && body.state === "failed"
            ? "" // its red card says why
            : plainError(typeof body.error === "string" ? body.error : "");
      // Page jobs share the top bar: it keeps "Generating…" until the last one ends (see finally). An error
      // line is held over a later success. Bug fixed (first occurrence 2026-11-25, COREPRODUC-792): the
      // first of two jobs to end said "Your still is in the feed." while the other still ran.
      if (!feedRun) setLog(line);
      else if (!held.error) {
        // An Image job and a Video job that overlap: keep both success lines, not only the last one.
        const text = line && held.text && !held.text.includes(line) ? `${held.text} ${line}` : line || held.text;
        Object.assign(held, { text, error: Boolean(line) && body.state !== "completed" });
      }
      if (refused && !feedRun) setLog(refusedText); // a feed keeps its success line; the red line says the rest
    } catch (err) {
      const message = plainError(err);
      console.warn("[studio] run refused", { page, status: (err as { status?: number }).status, message });
      if (feedRun) refuse(problemOf(err));
      else setLog(message); // a page job's refusal is red above Generate; its top-bar line is set in finally
      const failed = trackedRef.current;
      if (failed.length && epoch === graphEpochRef.current) setNodeRuns((prev) => ({ ...prev, ...Object.fromEntries(failed.map((id) => [id, { state: "error" as const, error: message }])) }));
    } finally {
      trackedRef.current = [];
      if (feedRun) {
        for (let i = 0; i < times; i += 1) dropCard(i);
        setPageJobs(--held.jobs);
        if (!held.jobs) {
          console.info("[studio] last page job ended", { line: held.text, error: held.error });
          setLog(held.text);
          Object.assign(held, { text: "", error: false });
        }
      } else setBusy(false);
    }
  }

  function applyLibraryParams(params: Record<string, unknown>) {
    const asString = (key: string) => (typeof params[key] === "string" ? params[key] : "");
    const asNumber = (key: string) => (typeof params[key] === "number" ? params[key] : null);
    if (asString("aspect_ratio")) setAspectRatio(asString("aspect_ratio"));
    if (params.duration != null) setDuration(String(params.duration));
    if (asString("resolution")) setResolution(asString("resolution"));
    if (asString("camera")) setCamera(asString("camera"));
    if (asString("lens")) setLens(asString("lens"));
    if (asString("look")) setLook(asString("look"));
    if (asString("lighting")) setLighting(asString("lighting"));
    if (asString("palette")) setPalette(asString("palette"));
    if (asString("motion")) setMotion(asString("motion"));
    if (asString("aperture")) setAperture(asString("aperture"));
    if (asString("genre")) setGenre(asString("genre"));
    if (asString("scene")) setScene(asString("scene"));
    if (asString("optimized_for")) setOptimizedFor(asString("optimized_for"));
    if (asString("engine")) setEngine(asString("engine"));
    if (asString("scale")) setScale(asString("scale"));
    const creativityN = asNumber("creativity");
    if (creativityN != null) setCreativity(creativityN);
    const resemblanceN = asNumber("resemblance");
    if (resemblanceN != null) setResemblance(resemblanceN);
    const hdrN = asNumber("hdr");
    if (hdrN != null) setHdr(hdrN);
    const fractalityN = asNumber("fractality");
    if (fractalityN != null) setFractality(fractalityN);
  }

  /** Re-run an Assets item with the sidecar params, then open the matching compose page. */
  async function rerunFromLibrary(item: AssetItem) {
    if (busy) {
      // As in generate: a Re-run must not end the Image and Video jobs' busy state and card clocks.
      setLog("Wait for the run in progress to end, then Re-run.");
      return;
    }
    const nextPage = (item.rerun_page as PageId) || "image";
    const params = item.params || {};
    const promptText = item.prompt || (typeof params.prompt === "string" ? params.prompt : "");
    setPrompt(promptText);
    if (item.model_id) setModelId(item.model_id);
    applyLibraryParams(params);
    setPage(nextPage);
    setBusy(true);
    setLog("Running it again…");
    try {
      const body = await startRun({
        skill: item.rerun_skill,
        model_id: item.model_id || undefined,
        inputs: { ...params, prompt: promptText },
        preference: pref,
      });
      setRunIds((ids) => [...ids, body.id]);
      await loadMedia();
      if (body.exported_outputs?.length) {
        autoImportPhotosExports(body.exported_outputs);
      }
      setLog(
        body.state === "completed"
          ? "Done. Your new file is ready."
          : plainError(typeof body.error === "string" ? body.error : ""),
      );
    } catch (err) {
      setLog(plainError(err));
    } finally {
      setBusy(false);
    }
  }

  /** Per-node states after a run: output present (cached when the job hit the runtime cache) or error. */
  async function nodeRunStates(body: Run, ids: string[]) {
    const next: typeof nodeRuns = {};
    const error = body.state === "completed" ? "" : plainError(typeof body.error === "string" ? body.error : "");
    await Promise.all(
      ids.map(async (id) => {
        const row = body.nodes?.[id];
        if (!row?.output && !row?.outputs?.length) {
          // The node's own error first (a refused run says why), then the run's (COREPRODUC-642).
          next[id] = { state: "error", error: (row?.error && plainError(row.error)) || error || "No output. Try again." };
          return;
        }
        const job = row.job_id ? await api<{ estimate?: { cached?: boolean } }>(`/jobs/${row.job_id}`).catch(() => null) : null;
        next[id] = { state: job?.estimate?.cached ? "cached" : "done" };
      }),
    );
    return next;
  }

  /**
   * Price of the model a node runs on, for the pre-run estimate. A run pins its targets (and ancestors
   * that set `model_id`); other ancestors are resolved by the runtime, so they count as unpriced.
   */
  function nodePrice(n: GraphNode, targets: Set<string>): number | null {
    if (!targets.has(n.id) && !n.model_id) return null;
    const id = modelIdForNode(n, selected?.id || "", models, connected);
    const row = models.find((m) => m.id === id);
    // A `{{inputs.x}}` param takes what this page sends with the run; speech is priced by its text.
    const text = n.params?.prompt ?? n.params?.text;
    // The node's resolution and quality pick the price of a sign-in row (COREPRODUC-743).
    const picks = { resolution: n.params?.resolution, quality: n.params?.quality };
    const one = row && !isUnpriced(row) ? clipPrice(row, n.params?.duration, runInputs(selected), text, picks) : null;
    // A node with count N runs N jobs (expandCounts), so it costs N times one (COREPRODUC-642).
    return one == null ? null : one * countValue(n.params);
  }

  /**
   * Aspect, resolution and duration pills of a node from its model's catalog row (card and inspector).
   * A video model that lists no resolution shows none: the image sizes 1K/2K/4K were offered and "4K"
   * was sent to Kling 3.0 Standard (COREPRODUC-649). Durations are the Video page's tiles.
   */
  function framePills(n: GraphNode) {
    const model = models.find((m) => m.id === nodeModelId(n));
    const video = n.capability === "t2v" || n.capability === "i2v";
    // Only what the model lists: a made-up 1K/2K/4K or 4:3 did nothing (COREPRODUC-653).
    const aspects = model?.constraints?.aspect_ratios || [];
    const resolutions = model?.constraints?.resolutions || [];
    const durations = video ? nodeDurations(model, n.params?.duration) : { options: [], value: "" };
    return {
      aspects,
      resolutions,
      durations: durations.options,
      aspect: pickListed(n.params?.aspect_ratio, aspects),
      resolution: pickListed(n.params?.resolution, resolutions),
      duration: durations.value,
    };
  }

  /**
   * The model a node runs on: its own pick, else the page model or the first that fits. Bug fixed (first
   * occurrence 2026-11-14, production Canvas crawl): a new node's pill said "Model" while it priced and
   * ran Seedream 4.5.
   */
  function nodeModelId(n: GraphNode): string {
    return n.model_id || modelIdForNode(n, selected?.id || "", models, connected);
  }

  /** The `pricing.currency` of the model a node runs on ("" when it has none). */
  function nodeCurrency(n: GraphNode): string {
    return models.find((m) => m.id === modelIdForNode(n, selected?.id || "", models, connected))?.pricing?.currency || "";
  }

  /**
   * Short pre-run cost of `ids` and what feeds them; `pinned` are the nodes the run pins to a model.
   * Units do not add up, so each one has its own total: the Studio's own first, then USD on a host's
   * own keys (COREPRODUC-613) and a provider's credits on a sign-in connector (COREPRODUC-614).
   */
  function runCost(ids: string[], pinned = new Set(ids), solo = false): { nodes: number; text: string } {
    const e = estimateRun(inlineText(graph), ids, (n) => nodePrice(n, pinned), solo); // wired text priced as sent
    const others = new Map<string, string>();
    for (const n of graph.nodes) {
      const currency = nodeCurrency(n);
      if (unitOf(currency) !== unitOf()) others.set(unitOf(currency), currency);
    }
    const extra = [...others].map(([unit, currency]) => {
      const total = estimateRun(inlineText(graph), ids, (n) => (unitOf(nodeCurrency(n)) === unit ? nodePrice(n, pinned) : 0), solo).total;
      return { total, text: total ? `${money(total, currency)}${unit === "usd" ? " on your keys" : ""}` : "" };
    });
    const own = e.total - extra.reduce((sum, x) => sum + x.total, 0);
    const parts = [
      e.nodes > e.unpriced && (own > 1e-9 || extra.every((x) => !x.total)) ? `up to ${money(own)}` : "",
      ...extra.map((x) => x.text),
      e.unpriced ? `${e.unpriced} not estimated` : "",
    ];
    return { nodes: e.nodes, text: parts.filter(Boolean).join(" + ") };
  }

  function runLabel(ids: string[], pinned?: Set<string>): string {
    const { nodes, text } = runCost(ids, pinned);
    return `Run ${nodes} step${nodes === 1 ? "" : "s"}. ${text}`;
  }

  /** Run `ids` plus what feeds them. `solo` is the context-menu item "Run this node only". */
  function runNodes(ids: string[], solo = false) {
    if (!ids.length) {
      setLog("Select a step to run.");
      return;
    }
    const blocker = runBlocker(ids, solo);
    if (blocker) {
      setLog(blocker);
      return;
    }
    void generate({ nodeIds: ids, solo });
  }

  /**
   * Open a template on its page with its skill's graph and shot defaults.
   *
   * Args:
   *   t: The template.
   *   rows: The skills to look in (the loaded ones by default).
   *   waited: True once GET /skills answered for this call.
   */
  function openTemplate(t: Template, rows: Skill[] = skills, waited = false) {
    const skill = rows.find((s) => s.id === t.skill);
    if (t.skill && !skill && !waited) {
      // GET /skills loads beside boot: a template opened before it answers waits for it.
      console.info("[studio] template waits for /skills", { id: t.id, skill: t.skill });
      void skillsAskRef.current.then((list) => openTemplate(t, list, true));
      return;
    }
    const defaults = t.defaults || {};
    const nextPrompt = prompt.trim() || String(defaults.prompt || "");
    const nextCamera = String(defaults.camera || OPTICAL_NEUTRAL.camera);
    const nextLens = String(defaults.lens || OPTICAL_NEUTRAL.lens);
    const nextLook = String(defaults.look || OPTICAL_NEUTRAL.look);
    const nextLighting = String(defaults.lighting || OPTICAL_NEUTRAL.lighting);
    const nextPalette = String(defaults.palette || OPTICAL_NEUTRAL.palette);
    const nextMotion = String(defaults.motion || OPTICAL_NEUTRAL.motion);
    const nextAperture = String(defaults.aperture || OPTICAL_NEUTRAL.aperture);
    const nextGenre = String(defaults.genre || OPTICAL_NEUTRAL.genre);
    const nextPage = t.page || "canvas";
    setPrompt(nextPrompt);
    setCamera(nextCamera);
    setLens(nextLens);
    setLook(nextLook);
    setLighting(nextLighting);
    setPalette(nextPalette);
    setMotion(nextMotion);
    setAperture(nextAperture);
    setGenre(nextGenre);
    if (defaults.scene) setScene(String(defaults.scene));
    if (defaults.aspect_ratio) setAspectRatio(String(defaults.aspect_ratio));
    if (defaults.duration != null) setDuration(String(defaults.duration));
    if (defaults.resolution) setResolution(String(defaults.resolution));
    setSkillRef(skill?.id || null);
    resetGraph(
      skill
        ? graphFromSkill(skill, nextCamera, nextLens, nextLook, nextMotion, nextAperture, nextGenre, nextLighting, nextPalette)
        : { nodes: [], edges: [] },
    );
    setSelectedNode(null);
    if (nextPage === "canvas") setView("canvas");
    setPage(nextPage);
  }

  /** A fresh node: generate nodes get the cinema stack; Media / Text / Note stay canvas-only. */
  function buildNode(capability: string, x: number, y: number, modelId?: string): GraphNode {
    const nodeType = nodeTypeOf(capability);
    const video = capability === "t2v" || capability === "i2v";
    const started = startParams(capability, { prompt, aspect_ratio: aspectRatio, duration, resolution });
    const params =
      nodeType === "generate"
        ? {
            camera,
            lens,
            look,
            lighting,
            palette,
            aperture,
            genre,
            ...(video ? { motion } : {}),
            ...started,
          }
        : started;
    return {
      id: capability + "-" + Math.random().toString(16).slice(2, 6),
      type: nodeType,
      capability,
      ...(modelId && nodeType === "generate" ? { model_id: modelId } : {}),
      params,
      x,
      y,
    };
  }

  /** The page prompt a run sends. No hidden default: Generate stays off until there is a prompt (COREPRODUC-638). */
  function runPrompt(): string {
    const text = prompt.trim();
    return page === "upscale" ? text || "upscale" : text;
  }

  /** Page inputs a run sends: the shot stack, plus the still as media and image when animating one. */
  function runInputs(model?: Model): Record<string, unknown> {
    const inputs = shotInputs({ prompt: runPrompt() });
    if (!(animateStill(model) && mode.showStill)) return inputs;
    // Video animates its own start frame only: no fallback to the last project still.
    const previous = model?.capabilities?.includes("t2v") || page === "video"
      ? null
      : [...projectRuns]
          .reverse()
          .flatMap((run) => [...(run.outputs || [])].reverse())
          .map((id) => imageAssetId(id))
          .find((id) => id) || null;
    const still = pageStill() || previous;
    return still ? { ...inputs, media: still, image: still } : inputs;
  }

  /** Page inputs a canvas run would send, as has-a-value flags (for `blockedReason`). */
  function pageInputFlags(): Record<string, boolean> {
    const sent = runInputs(selected);
    return Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, v != null && v !== ""]));
  }

  /** First reason the given nodes (and what feeds them, unless `solo`) cannot run, or null. */
  function runBlocker(ids: Iterable<string>, solo = false): string | null {
    const page = pageInputFlags();
    const filled = inlineText(graph); // what the run sends: Text nodes are in the prompts
    const set = runSet(graph, ids, solo);
    for (const id of set) {
      const node = filled.nodes.find((n) => n.id === id);
      const reason = node && node.type === "generate" ? blockedReason(node, page) : null;
      if (reason) return reason;
    }
    const src = unrunnableSource(filled, set);
    if (src) return `A canvas run cannot use the ${NODE_CATALOG.find((row) => row.capability === src.capability)?.label || "node"}'s text yet. Use a Text node.`;
    return null;
  }

  /** A random first seed for count copies with no seed of their own. */
  function seedBase(): number {
    return Math.floor(Math.random() * 2 ** 31);
  }

  /** Insert a node: beside `from` (and wired to it when the types fit), else at the board centre. */
  function insertNode(capability: string, from?: string, modelId?: string) {
    const src = from ? graph.nodes.find((n) => n.id === from) : undefined;
    const { w, h } = boardSize();
    // A new node opens selected, about 520 px tall. Its top goes where the open card ends above the dock
    // (16 px from the bottom, about 46 px tall): from the centre, its pills and Run row were under the dock
    // on a short screen (COREPRODUC-574). At least 56 px down, so its toolbar (Up to here) stays visible.
    const top = Math.max(56, Math.min(h / 2 - 80 * viewport.zoom, h - 520 * viewport.zoom - 80));
    const want = src
      ? { x: (src.x || 0) + NODE_W + 80, y: src.y || 0 }
      : w
        ? { x: (w / 2 - viewport.x) / viewport.zoom - NODE_W / 2, y: (top - viewport.y) / viewport.zoom }
        : { x: 60 + (graph.nodes.length % 3) * (NODE_W + 40), y: 80 }; // board not mounted (inspector on another page)
    const at = freeSpot(graph, want.x, want.y);
    const n = buildNode(capability, at.x, at.y, modelId);
    const next = addGraphNode(graph, n, src?.id, project.edgeStyle);
    setGraph(next);
    setSelectedNode(n.id);
    setSelectedEdge(null);
    const wired = next.edges.length > graph.edges.length;
    setLog(wired ? "Connected." : "Added.");
    return n.id;
  }

  function applyAddPick(pick: AddPick, from?: string) {
    if (pick.kind === "flow") {
      const template = templates.find((row) => row.id === pick.templateId);
      if (template) openTemplate(template);
      closeAddMenu();
      return;
    }
    insertNode(pick.capability, from, pick.kind === "model" ? pick.modelId : undefined);
    closeAddMenu();
  }

  function addNode(capability: string) {
    insertNode(capability);
    setSkillRef(null);
    setView("canvas");
    setPage("canvas");
  }

  /** Open the add menu at the board centre, or beside `from`'s output port filtered to what fits. */
  function openAddMenu(from?: string) {
    const { w, h } = boardSize();
    const src = from ? graph.nodes.find((n) => n.id === from) : undefined;
    let x = w / 2 - 150;
    let y = h / 2 - 150;
    if (src) {
      const right = ((src.x || 0) + NODE_W) * viewport.zoom + viewport.x;
      x = right + 96;
      y = ((src.y || 0) + portY(0)) * viewport.zoom + viewport.y - 22;
      if (x + 300 > w - 8) {
        // No room on the right: open under the node so the ghost wire stays visible.
        x = right - 280;
        y = ((src.y || 0) + NODE_H) * viewport.zoom + viewport.y + 32;
      }
    }
    setAddMenu({
      x: Math.max(8, Math.min(x, w - 372)),
      y: Math.max(56, Math.min(y, h - 300)),
      from: src?.id,
      kind: src ? portsFor(src).output : null,
    });
    setAddQuery("");
    setAddIndex(0);
    setAddChip(null);
  }

  function closeAddMenu() {
    setAddMenu(null);
    linkFromRef.current = null;
    setLinkFrom(null);
    setAddChip(null);
  }

  async function playTimeline() {
    setView("timeline");
    const incoming: Record<string, number> = {};
    for (const n of graph.nodes) incoming[n.id] = 0;
    for (const e of graph.edges) if (incoming[e.dst] != null) incoming[e.dst] += 1;
    const queue = graph.nodes.filter((n) => !incoming[n.id]).map((n) => n.id);
    const ordered: GraphNode[] = [];
    while (queue.length) {
      const id = queue.shift() as string;
      const node = graph.nodes.find((n) => n.id === id);
      if (node) ordered.push(node);
      for (const e of graph.edges) {
        if (e.src === id && incoming[e.dst] != null) {
          incoming[e.dst] -= 1;
          if (incoming[e.dst] === 0) queue.push(e.dst);
        }
      }
    }
    if (!ordered.length) {
      setLog("Add a step first. Press N, or pick a card.");
      return;
    }
    for (const n of ordered) {
      const digest = nodeDigest(n.id);
      setTlStatus("Playing…");
      if (!digest) {
        setTlMedia(null);
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      const asset = assets.find((a) => a.id === digest);
      const video = Boolean(
        asset?.mime?.startsWith("video/") || n.capability === "t2v" || n.capability === "i2v",
      );
      setTlMedia({ src: assetMediaSrc(digest, API), video });
      await new Promise((r) => setTimeout(r, video ? 5200 : 1400));
    }
    setTlStatus("Done");
  }

  /**
   * Show a Connect result for one provider: on its card on a host, and in the page log while that
   * provider is the picked one (the local Connect page).
   *
   * Args:
   *   id: The provider id.
   *   text: The message; "" clears it.
   *   error: The action failed (the card shows an alert).
   *   url: The sign-in page, linked while the Studio waits for the sign-in.
   */
  function note(id: string, text: string, error = false, url = "") {
    if (text) console.info("[connect]", { id, text, error });
    setNotes((n) => ({ ...n, [id]: { text, error, url } }));
    if (connectIdRef.current === id) setLog(text);
  }

  /** Mark a provider's action as running ("in" or "out"), or as done (no action). */
  function markPending(id: string, action?: "in" | "out") {
    setPending((p) => {
      const next = { ...p };
      if (action) next[id] = action;
      else delete next[id];
      return next;
    });
  }

  async function saveProvider(id: string) {
    note(id, "");
    const payload: Record<string, string> = { id };
    if (keyDraft[`key-${id}`]) payload.secret = keyDraft[`key-${id}`];
    else if (keyDraft[`env-${id}`]) payload.from_env = keyDraft[`env-${id}`];
    if (keyDraft[`extra-${id}`]) payload.extra_secret = keyDraft[`extra-${id}`];
    if (keyDraft[`url-${id}`]) payload.url = keyDraft[`url-${id}`];
    if (keyDraft[`acct-${id}`]) payload.account_id = keyDraft[`acct-${id}`];
    if (keyDraft[`label-${id}`]) payload.label = keyDraft[`label-${id}`];
    if (keyDraft[`authurl-${id}`]) payload.authorize_url = keyDraft[`authurl-${id}`];
    const fields = [`key-${id}`, `env-${id}`, `extra-${id}`];
    const sent = Object.fromEntries(fields.map((f) => [f, keyDraft[f]]));
    try {
      const body = await api<{ available?: boolean; test?: string }>("/providers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      await boot();
      // The fields keep nothing after a save: a filled field looked as if the save did nothing. A value
      // typed while the save ran is not saved, so it stays.
      setKeyDraft((d) => ({ ...d, ...Object.fromEntries(fields.filter((f) => d[f] === sent[f]).map((f) => [f, ""])) }));
      // The result shows under the connector it is for, not under one picked while it ran.
      note(
        id,
        body.available
          ? `${providerName(id)} is on.` + (doctor.live_spend ? "" : " Paid runs are off.") // not the raw id (COREPRODUC-789)
          : `${id} is saved. Add a key in Connect if it is still off.`,
      );
      setPage("keys");
    } catch (err) {
      note(id, plainError(err), true); // shown as an error, not as grey status text (COREPRODUC-642)
    }
  }

  /**
   * Forget a key or a sign-in on a host (`DELETE /providers/{id}`): Wavespeed models go back to the
   * host's credits; a signed-out provider's models leave the lists.
   */
  async function removeProvider(id: string) {
    setConnectId(id);
    oauthAttemptRef.current[id] = (oauthAttemptRef.current[id] || 0) + 1; // a sign-out ends a sign-in wait
    note(id, ""); // an old result must not show next to the new action
    markPending(id, "out");
    const name = doctor.providers?.[id]?.display_name || id;
    try {
      await api(`/providers/${encodeURIComponent(id)}`, { method: "DELETE" });
      await boot();
      note(id, id.startsWith("mcp_") ? `Signed out of ${name}.` : `${name} key removed.`);
    } catch (err) {
      console.warn("[connect] remove failed", { id, err });
      note(id, plainError(err), true);
    } finally {
      markPending(id);
    }
  }

  async function addNamedMcp() {
    const label = (keyDraft["label-mcp_new"] || "").trim();
    const raw = (keyDraft["slug-mcp_new"] || label || "custom").toLowerCase();
    const slug = raw.replace(/^mcp_/, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "custom";
    const id = `mcp_${slug}`;
    const payload: Record<string, string> = { id };
    if (label) payload.label = label;
    if (keyDraft["url-mcp_new"]) payload.url = keyDraft["url-mcp_new"];
    if (keyDraft["authurl-mcp_new"]) payload.authorize_url = keyDraft["authurl-mcp_new"];
    if (keyDraft["key-mcp_new"]) payload.secret = keyDraft["key-mcp_new"];
    try {
      const body = await api<{ available?: boolean; test?: string }>("/providers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      await boot();
      // The token is saved: the next "Another server" must not send it again.
      setKeyDraft((d) => (d["key-mcp_new"] === payload.secret ? { ...d, "key-mcp_new": "" } : d));
      setConnectId(id);
      setLog(body.available ? id + " enabled." : id + " saved. " + (body.test || "needs URL"));
      setPage("keys");
    } catch (err) {
      setLog(plainError(err));
    }
  }

  /**
   * Start a sign-in (`POST /providers/{id}/oauth`), open the provider's page, and wait up to five
   * minutes for the sign-in to land. A new click ends the old wait.
   *
   * Args:
   *   id: The provider id, such as `mcp_higgsfield`.
   */
  async function oauthStart(id: string) {
    const attempt = (oauthAttemptRef.current[id] || 0) + 1;
    oauthAttemptRef.current[id] = attempt;
    const live = () => oauthAttemptRef.current[id] === attempt; // false once a newer click or a sign-out took over
    note(id, "");
    markPending(id, "in");
    try {
      const body = await api<{ hint?: string; authorize_url?: string; mode?: string }>(
        `/providers/${encodeURIComponent(id)}/oauth`,
        { method: "POST" },
      );
      if (!live()) return; // a superseded reply opens no tab
      markPending(id);
      if (body.mode === "key") {
        note(id, body.hint || "Paste a key for this provider.");
        return;
      }
      if (body.authorize_url) window.open(body.authorize_url, "_blank", "noopener,noreferrer");
      if (body.mode !== "oauth") {
        note(id, body.hint || "Paste an access token.");
        return;
      }
      // The tab opens after an await, so a popup blocker can stop it without a sign: link the page too.
      note(id, "Waiting for sign-in. Finish it in the other tab.", false, body.authorize_url || "");
      // Five minutes, not one: a person can miss the new sign-in tab for a while (seen 2026-11-12, COREPRODUC-614).
      for (let i = 0; i < 150; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (!live()) return;
        let next: Doctor;
        try {
          next = await api<Doctor>("/doctor");
        } catch {
          continue;
        }
        if (!live()) return;
        const row = next.providers?.[id];
        if (row?.auth_state === "needs_reconnect") {
          note(id, `${id} needs you to sign in again.`, true);
          return;
        }
        if (row?.auth_state === "connected") {
          await boot();
          if (live()) note(id, `${row.display_name || id} is connected.`);
          return;
        }
      }
      // No confirmed sign-in in five minutes: usually the provider's page never sent the browser back (seen 2026-11-23,
      // a new user's 4 Magnific tries; it needs an account there, Magnific MCP needs a paid plan).
      if (live()) note(id, "Sign-in timed out: Studio could not confirm the sign-in. Check the provider's tab: you need an account on that site (Magnific: a paid plan). Then click Sign in again.", true);
    } catch (err) {
      console.warn("[connect] sign-in failed", { id, err });
      if (live()) note(id, plainError(err), true);
    } finally {
      if (live()) markPending(id);
    }
  }

  async function planBrief() {
    try {
      const body = await api<{ steps?: PlanStep[] }>("/agent/plan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ brief }),
      });
      setPlan(body.steps || []);
      setLog((body.steps || []).length ? "Plan ready. Press Run plan." : "No templates match. Try a shorter brief.");
    } catch (err) {
      setLog(plainError(err));
    }
  }

  async function runPlan() {
    if (!plan.length || busy) return;
    setBusy(true);
    try {
      const skillRows = await skillsAskRef.current; // GET /skills loads beside boot
      for (const step of plan) {
        const inputs = shotInputs({ prompt: brief.trim() || step.blurb || step.title });
        const planned = (skillRows.find((s) => s.id === step.skill)?.workflow?.nodes || []).filter(
          (n) => n.type === "generate",
        );
        const only = planned.length === 1 ? planned[0] : undefined;
        const pinnedElsewhere = Boolean(only?.model_id && only.model_id !== selected?.id);
        const pinnable = Boolean(
          only?.capability &&
            usable(selected) &&
            !pinnedElsewhere &&
            (selected?.capabilities || []).includes(only.capability),
        );
        if (pinnedElsewhere) {
          if (!modelListsResolution(only?.model_id, inputs.resolution)) delete inputs.resolution;
        } else if (!pinnable) {
          // A lip-sync or audio step must not inherit a still model's resolution.
          delete inputs.resolution;
        }
        const body = await startRun({
          skill: step.skill,
          inputs,
          model_id: pinnable ? selected?.id : undefined,
          preference: pref,
          max_cost: 0,
        });
        setRunIds((ids) => [...ids, body.id]);
      }
      await loadMedia();
      setLog("Plan complete.");
    } catch (err) {
      setLog(plainError(err));
    } finally {
      setBusy(false);
    }
  }

  async function generate3d() {
    if (busy) return;
    const subject = prompt.trim() || brief.trim();
    if (!subject) {
      setLog("Write the subject in the Image prompt first, then make a new angle."); // no hidden default (COREPRODUC-638)
      return;
    }
    setBusy(true);
    const text = `${subject}, 3D turntable plate`;
    try {
      const body = await startRun({
        skill: "@tryvinci/image-generate",
        inputs: shotInputs({ prompt: text }),
        preference: pref,
        max_cost: 0,
      });
      setRunIds((ids) => [...ids, body.id]);
      await loadMedia();
      setLog(body.state === "completed" ? "Your new angle is ready." : plainError(typeof body.error === "string" ? body.error : ""));
    } catch (err) {
      setLog(plainError(err));
    } finally {
      setBusy(false);
    }
  }

  async function loadSessions() {
    try {
      const body = await api<{ sessions: { id: string; name: string }[] }>("/collab/sessions");
      setSessions(body.sessions || []);
    } catch (err) {
      setLog(plainError(err));
    }
  }

  async function createCollab() {
    try {
      const body = await api<{ id: string; name: string }>("/collab/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: collabName || "Session" }),
      });
      setCollabId(body.id);
      await pushCollab(body.id);
      await loadSessions();
    } catch (err) {
      setLog(plainError(err));
    }
  }

  async function joinCollab(sid: string) {
    try {
      const body = await api<{
        id: string;
        name?: string;
        snapshot?: {
          prompt?: string;
          graph?: { nodes: GraphNode[]; edges: GraphEdge[] };
          cast?: CastRow[];
          page?: PageId;
          project?: ProjectFile;
        };
      }>(`/collab/sessions/${encodeURIComponent(sid)}`);
      setCollabId(body.id);
      if (body.name) setCollabName(body.name);
      const snap = body.snapshot || {};
      if (snap.prompt) setPrompt(snap.prompt);
      const opened = snap.project ? readProjectFile(JSON.stringify(snap.project)) : null;
      if (opened) applyProject(opened);
      else if (snap.graph) resetGraph(snap.graph);
      if (snap.cast) setCast(snap.cast);
      if (snap.page) setPage(String(snap.page) === "history" ? "assets" : snap.page);
      setLog("Session opened.");
    } catch (err) {
      setLog(plainError(err));
    }
  }

  async function pushCollab(sid: string) {
    try {
      await api(`/collab/sessions/${encodeURIComponent(sid)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: collabName || "Session",
          snapshot: { prompt, graph, cast, page, project: writeActive(project, graph, comments, viewport) },
        }),
      });
      setCollabId(sid);
      setLog("Session updated.");
      await loadSessions();
    } catch (err) {
      setLog(plainError(err));
    }
  }

  const titles: Record<PageId, string> = {
    home: "Home",
    explore: "Templates",
    image: "Image",
    adapts: "Adapts",
    video: "Video",
    speak: "Speak",
    upscale: "Upscale still",
    edit: "Edit",
    canvas: "Canvas",
    shows: "Shows",
    library: "Library",
    assets: "Assets",
    agent: "Supercomputer",
    space: "3D",
    collab: "Collab",
    keys: "Connect",
    settings: "General",
    agents: "Agents",
    appearance: "Appearance",
    skills: "Skills",
    find: "Find",
    cost: "Cost report",
    account: "Account",
  };

  const live = Object.entries(doctor.providers || {}).filter(([id, row]) => id !== "mock" && row && row.available);
  // A host (Vinci Platform) serves only the pages it lists; the local daemon serves them all.
  // Bug fixed (first occurrence 2026-11-19, user report, hosted Studio, COREPRODUC-726): before /doctor answered, every
  // page counted as served, so Explore, Library, Skills, Find and Cost report flashed in the rail.
  const hostPages = doctor.host?.pages;
  // Credits ("account") is a host page only: the local daemon has no ledger (COREPRODUC-747).
  // Agents and Appearance need no server page: every Studio draws them (CLIENT_PAGES). On a host, Settings >
  // Account always shows (who is signed in, the host links such as sign-out); Credits only when the host serves it.
  const served = (id: PageId) =>
    booted &&
    (CLIENT_PAGES.includes(id) ||
      (id === "account" && !!doctor.host) ||
      (hostPages?.length ? hostPages.includes(id) : id !== "account"));
  /** The Settings page: the open section (undefined on other pages) and the sections this Studio serves. */
  const section = settingsSection(page);
  const sections = SETTINGS_SECTIONS.filter((row) => served(row.id));
  // Empty before /doctor: "Local" flashed on a host too.
  const accountName = !booted ? "" : doctor.host?.user?.name || doctor.host?.name || (live.length ? live.map(([id, row]) => row.display_name || id).join(" · ") : "Local");
  const spent = projectRuns.reduce((sum, r) => sum + Number(r.estimate?.total || 0), 0);
  // Own-key runs cost 0 credits on a host; their dollars are counted apart. Bug fixed (first occurrence,
  // 2026-11-13 production crawl, COREPRODUC-642): two own-key runs ($0.052) left "≈ 0 credits used".
  const spentOwn = projectRuns.reduce((sum, r) => sum + Number(r.estimate?.usd || 0), 0);
  const spentText = money(spent) + (spentOwn ? ` + ${money(spentOwn, "USD")} on your keys` : "");
  const popoverTools = filterTools(toolsQuery, toolsCategory).filter((tool) => served(tool.page));
  // Only tabs with tools this Studio serves. Bug fixed (first occurrence 2026-11-12, live UI check): on a
  // host four tabs were empty and said "No tools match" with nothing typed.
  const popoverTabs = visibleCategories(
    toolsQuery,
    TOOLS.filter((tool) => served(tool.page)),
  );

  const saveOutputDestination = useCallback(async () => {
    await api("/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        output_destination_kind: outputDestKind,
        output_local_dir: outputLocalDir,
        output_photos_album: outputPhotosAlbum,
        output_r2_prefix: outputR2Prefix,
      }),
    });
    setLog("Save location updated.");
  }, [outputDestKind, outputLocalDir, outputPhotosAlbum, outputR2Prefix]);
  const liveSpend = !!doctor.live_spend;
  /** Models in an Image or Video flyout. Membership and order come from modelsFor. */
  function flyoutModels(kind: FlyoutKind) {
    const groups: Model[][] =
      kind === "image"
        ? [
            rankSurface("image", modelsFor("image", connected, models), connected, doctor),
            rankSurface("image_edit", modelsFor("image_edit", connected, models), connected, doctor),
            rankSurface("upscale", modelsFor("upscale", connected, models), connected, doctor),
          ]
        : [
            rankSurface("video", modelsFor("video", connected, models), connected, doctor),
            rankSurface("audio", modelsFor("audio", connected, models), connected, doctor),
            rankSurface(
              "canvas",
              modelsFor("canvas", connected, models, { capability: "lipsync" }),
              connected,
              doctor,
            ),
          ];
    const seen = new Set<string>();
    const rows: Model[] = [];
    for (const group of groups) {
      for (const row of group) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        rows.push(row);
      }
    }
    return rows.slice(0, 8);
  }

  /** Per-node pill list. Capability membership is modelsFor, not a raw includes check. */
  function nodeModels(capability: string): Model[] {
    const cap = capability || "t2i";
    return rankSurface("canvas", modelsFor("canvas", connected, models, { capability: cap }), connected, doctor);
  }
  /**
   * The name people see for a provider id. Bug fixed (first occurrence 2026-11-14, production Canvas
   * crawl): the add menu and node pickers showed raw ids such as "MCP_HIGGSFIELD" and "mcp_magnific".
   */
  function providerName(id: string): string {
    // A provider not in `doctor` yet (a key saved this moment) gets its known name (COREPRODUC-789).
    return id === "mock" ? "Local" : doctor.providers?.[id]?.display_name || knownName(id);
  }
  /** On a host, a node is offered only when a model can run it (Media, Text, List and Note need none). */
  const canAdd = doctor.host
    ? (cap: string) => (nodeTypeOf(cap) !== "generate" && cap !== "assistant") || nodeModels(cap).length > 0
    : undefined;
  function modelFlyoutPage(row: Model, kind: FlyoutKind): PageId {
    const caps = row.capabilities || [];
    if (kind === "image") return caps.includes("t2i") ? "image" : "upscale";
    const talk = (caps.includes("lipsync") || caps.includes("tts")) && !caps.includes("t2v") && !caps.includes("i2v");
    return talk ? "speak" : "video";
  }
  const shellModels: CommandModel[] = (["image", "video"] as const).flatMap((kind) =>
    flyoutModels(kind)
      .filter((row) => served(modelFlyoutPage(row, kind)))
      .map((row) => ({
        id: row.id,
        title: row.display_name || row.id,
        blurb: providerName(row.provider) || "Model",
        page: modelFlyoutPage(row, kind),
        flyout: kind,
      })),
  );
  const modelQuery = toolsQuery.trim().toLowerCase();
  const popoverModels = shellModels.filter((row) => {
    if (toolsCategory === "image" && row.flyout !== "image") return false;
    if (toolsCategory === "video" && row.flyout !== "video") return false;
    if (toolsCategory !== "all" && toolsCategory !== "image" && toolsCategory !== "video") return false;
    if (!modelQuery) return true;
    return (row.title + " " + row.blurb + " " + row.id).toLowerCase().includes(modelQuery);
  });
  const commandHits = commandSearch(commandQuery, {
    assets,
    models: shellModels,
    projects: [
      ...templates.map((row) => ({ id: row.id, title: row.title, blurb: row.blurb, page: (row.page || "canvas") as PageId })),
      ...sessions.map((row) => ({ id: row.id, title: row.name, blurb: "Collab session", page: "collab" as const })),
    ],
  }).filter((hit) => !hit.page || served(hit.page));
  /** Close All tools, Ctrl+K, and the mobile drawer. */
  function closeShellOverlays() {
    setToolsOpen(false);
    setCommandOpen(false);
    setNavOpen(false);
    if (typeof document !== "undefined") {
      (document.activeElement as HTMLElement | null)?.blur();
    }
  }
  /** Open a Studio page and drop every shell overlay. A page the host does not serve stays closed. */
  function openPage(next: PageId) {
    if (!served(next)) return;
    // Keep each page's own settings. Bug fixed (first occurrence 2026-11-12, live UI check): a visit to
    // Video put its presets in the shared aspect, so Image lost 9:16.
    pageSettings.current[page] = { aspect: aspectRatio, duration, resolution };
    // The page also reopens on the model it had (its own pick, or its default), so its settings stay.
    if (modelId) pagePicks.current[page] = modelId;
    const saved = pageSettings.current[next];
    if (saved) {
      setAspectRatio(saved.aspect);
      setDuration(saved.duration);
      setResolution(saved.resolution);
    }
    const kept = pagePicks.current[next];
    if (kept) setModelId(kept);
    // The log line is about the page it was set on ("You are on Video" stayed on Canvas).
    setLog("");
    setSettingsList(false);
    setPage(next);
    setModelsOpen(false);
    closeShellOverlays();
  }
  /**
   * The rail gear: open Settings at its first served section (or keep the open one). On a phone it
   * shows the section list first, as T3 Code settings do.
   */
  function openSettings() {
    const next = section && served(section.id) ? section.id : sections[0]?.id;
    console.info("[studio] settings open", { section: next, sections: sections.map((row) => row.id) });
    if (next) openPage(next);
    setSettingsList(true); // after openPage, which shows the section
  }
  function persistPins(next: string[]) {
    setPinnedIds(next);
    try {
      localStorage.setItem(PIN_STORAGE_KEY, serializePinned(next));
    } catch {
      /* ignore */
    }
  }
  /** A person picked a model (a page picker, the rail flyout, All tools, Ctrl+K): pages keep it. */
  function pickModel(id: string, target: PageId = page) {
    modelTouched.current = true;
    pagePicks.current[target] = id;
    setModelId(id);
  }
  /** Same page a flyout model pick opens. */
  function pickFlyoutModel(row: Model, kind: FlyoutKind) {
    const target = modelFlyoutPage(row, kind);
    pickModel(row.id, target);
    openPage(target);
  }
  /** Enter on a Ctrl+K row: tool page, flyout model, asset, template, or collab session. */
  function openCommandHit(hit: CommandHit) {
    if (hit.kind === "model" && hit.flyout) {
      const row = models.find((model) => model.id === hit.id);
      if (row) {
        pickFlyoutModel(row, hit.flyout);
        return;
      }
    }
    if (hit.kind === "asset") {
      setFocusAssetId(hit.id);
      openPage("assets");
      return;
    }
    if (hit.kind === "project") {
      const template = templates.find((row) => row.id === hit.id);
      if (template) {
        closeShellOverlays();
        openTemplate(template);
        return;
      }
      if (hit.page === "collab") {
        closeShellOverlays();
        void joinCollab(hit.id);
        return;
      }
    }
    if (hit.page) openPage(hit.page);
  }

  // Everything the lazy Canvas workspace reads; built each render, used only on the Canvas page.
  const canvasCtx: CanvasCtx = {
    view, showGrid, setShowGrid, setDockMenu, dockMenu, models, templates, assets, doctor, setGraphHistory,
    graphHistory, graph, setGraph, setSelectedEdge, selectedEdge, viewport, setViewport, canvasTool,
    setCanvasTool, runScope, setRunScope, project, setProject, setComments, comments, setEditingComment,
    editingComment, historyOpen, setHistoryOpen, setMenuEpoch, menuEpoch, panning, setPanning, sheetOpen,
    setSheetOpen, addMenu, addChip, setAddChip, addQuery, setAddQuery, addIndex, setAddIndex, promptBaseRef,
    settleOnUnmount, boardRef, spaceRef, panRef, gesturePointerRef, setSelection, selection, selectedNode,
    setSelectedNode, marquee, marqueeRef, setCtxMenu, ctxMenu, renamingGroup, setRenamingGroup, nodeRuns,
    inspectorOpen, setInspectorOpen, nodeRefInput, nodeRefRole, nodeRefTarget, graphEpochRef, setLog, busy, tlStatus,
    tlMedia, mentionItems, linkFrom, setLinkFrom, linkFromRef, connected, statusSuffix, nodeClock,
    projectRuns, nodeState, applyLibraryMention, stepHistory, boardSize, zoomBy, runShortcut,
    groupSelection, ungroupSelection, showPage, createPage, deletePage, scopeCost, scopeBlocker, runScoped,
    applyEdgeStyle, instanceSelection, selectionAnchor, gestureTaken, startDrag, openCtxMenu,
    deleteSelection, ingest, fillMedia, nodeDigest, framePills, nodeModelId, runCost, runLabel, runNodes, buildNode,
    pageInputFlags, runBlocker, applyAddPick, addNode, openAddMenu, closeAddMenu, playTimeline, nodeModels,
    providerName, canAdd, settlePrompt, rankSurface,
  };

  let main: ReactNode = null;
  if (page === "home" || page === "explore") {
    const items = templates.filter((t) => category === "all" || t.category === category);
    main = (
      <div className="explore">
        <h2>{page === "home" ? "Home" : "Templates"}</h2>
        <p className="muted">Templates on this computer. Talking scenes open Video. Everything else opens the canvas.</p>
        <div className="cats">
          {CATS.map((c) => (
            <button key={c} type="button" className={category === c ? "on" : ""} onClick={() => setCategory(c)}>
              {tabLabel(c)}
            </button>
          ))}
        </div>
        <div className="grid">
          {items.map((t) => (
            <button key={t.id} className="card" type="button" onClick={() => openTemplate(t)}>
              <img alt="" loading="lazy" src={templateTile(t.id, `${API}/templates/${t.id}/preview.svg`)} />
              <div>
                <strong>{t.title}</strong>
                <div className="muted">{t.blurb}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    );
  } else if (page === "image") {
    main = (
      <ImagePage
        models={models}
        connected={connected}
        availability={modelRank}
        selected={selected}
        modelId={selected?.id || modelId}
        onModelId={setModelId}
        modelPicks={pagePicks}
        onPickModel={pickModel}
        hosted={Boolean(doctor.host)}
        prompt={prompt}
        onPrompt={setPrompt}
        aspect={aspectRatio || ratios[0] || ""}
        onAspect={(v) => {
          setAspectRatio(v);
          stampSelected({ aspect_ratio: v });
        }}
        resolution={shownResolution()}
        onResolution={setResolution}
        quality={shownQuality()}
        onQuality={setQuality}
        batch={batchCount}
        onBatch={setBatchCount}
        refs={uploadId ? [uploadId] : []}
        pendingRef={refUpload}
        onAddRef={addImageRef}
        onRemoveRef={() => (setUploadId(null), setLog("Reference removed."))}
        cast={mentionItems.map(asCastRow)}
        busy={busy}
        locked={runBusy}
        clock={runClock}
        clocks={cardClocks ? cardsOn("image") : undefined}
        problem={problem}
        problems={failedOn("image")}
        onProblemAction={onProblemAction}
        pendingCount={cardClocks ? cardsOn("image").length : runBusy ? (batchCount === 4 ? 4 : 1) : 0}
        runs={runs}
        mediaReady={mediaReady}
        assets={assets}
        ready={(row) => usable({ ...row, capabilities: row.capabilities || [] })}
        onGenerate={() => void generate()}
        onReference={(id) => {
          setUploadId(id);
          setLog("Using this still as the reference.");
        }}
        onAnimate={(id) => {
          setUploadId(id);
          setFirstFrameId(id);
          setVideoRefMode((m) => (m === "refs" ? "start" : m)); // a start frame needs a frame mode
          setExtendMode(false);
          setExtendClipId(null);
          openPage("video"); // keeps Image's settings for the way back
          setLog("Start frame set. You are on Video.");
        }}
        onLog={setLog}
      />
    );
  } else if (page === "video") {
    main = (
      <VideoPage
        models={models}
        connected={connected}
        availability={modelRank}
        selected={selected}
        modelId={selected?.id || modelId}
        onModelId={setModelId}
        modelPicks={pagePicks}
        onPickModel={pickModel}
        hosted={Boolean(doctor.host)}
        prompt={prompt}
        onPrompt={setPrompt}
        aspect={aspectRatio || ratios[0] || ""}
        onAspect={(v) => {
          setAspectRatio(v);
          stampSelected({ aspect_ratio: v });
        }}
        resolution={shownResolution()}
        onResolution={setResolution}
        quality={shownQuality()}
        onQuality={setQuality}
        duration={duration || (durs.includes(5) ? "5" : String(durs[0] || ""))}
        onDuration={(v) => {
          setDuration(v);
          stampSelected({ duration: Number(v) });
        }}
        seed={seed}
        onSeed={setSeed}
        steps={steps}
        onSteps={setSteps}
        extendMode={extendMode}
        refMode={videoRefMode}
        onRefMode={setVideoRefMode}
        onExtendMode={setExtendMode}
        startId={firstFrameId}
        endId={lastFrameId}
        clipId={extendClipId}
        audioId={audioId}
        extraIds={videoExtraIds}
        onStart={setFirstFrameId}
        onEnd={setLastFrameId}
        onClip={setExtendClipId}
        onAudio={setAudioId}
        onExtra={(id) => setVideoExtraIds((rows) => (rows.includes(id) ? rows : [...rows, id]))}
        // Each remove says so: the "… added." line stayed after it (COREPRODUC-650 video-8).
        onRemoveStart={() => (setFirstFrameId(null), setLog("Start frame removed."))}
        onRemoveEnd={() => (setLastFrameId(null), setLog("End frame removed."))}
        onRemoveClip={() => (setExtendClipId(null), setLog("Clip removed."))}
        onRemoveAudio={() => (setAudioId(null), setLog("Audio removed."))}
        onRemoveExtra={(id) => (setVideoExtraIds((rows) => rows.filter((row) => row !== id)), setLog("Reference removed."))}
        audioOn={audioOn}
        onAudioOn={setAudioOn}
        motion={motion}
        onMotion={(v) => {
          setMotion(v);
          stampSelected({ motion: v });
        }}
        motions={MOTIONS}
        cast={mentionItems.map(asCastRow)}
        busy={busy}
        locked={runBusy}
        clock={runClock}
        clocks={cardClocks ? cardsOn("video") : undefined}
        pendingCount={cardClocks ? cardsOn("video").length : runBusy ? 1 : 0}
        problem={problem}
        problems={failedOn("video")}
        onProblemAction={onProblemAction}
        runs={runs}
        mediaReady={mediaReady}
        assets={assets}
        ready={(row) => usable({ ...row, capabilities: row.capabilities || [] })}
        onGenerate={() => void generate()}
        onIngest={ingest}
        onLog={setLog}
      />
    );
  } else if (page === "speak" || page === "upscale" || page === "adapts") {
    const panelProps = {
      apiBase: API,
      liveSpend: Boolean(doctor?.live_spend),
      busy,
      adaptSourceId,
      lastStill,
      adaptPartnerOnly,
      adaptLayout,
      adaptFit,
      adaptTargets,
      adaptPresetChoices,
      adaptNote,
      adaptEstimateUsd,
      batch: adaptBatch,
      showSafe,
      presetFormOpen,
      presetDraft,
      money,
      onPartnerOnlyChange: setAdaptPartnerOnly,
      onLayoutChange: setAdaptLayout,
      onFitChange: setAdaptFit,
      onTargetsChange: setAdaptTargets,
      onUseLastStill: () => lastStill && (adaptPick.current++, setAdaptSourceId(lastStill)),
      onEstimate: () => void estimateAdapt(),
      onRun: () => void runAdapt(),
      onOpenFlow: () => setAdaptView("flow"),
      onToggleSafe: () => setShowSafe((on) => !on),
      onTogglePresetForm: () => setPresetFormOpen((open) => !open),
      onDraftChange: setPresetDraft,
      onCreatePreset: () => void createPreset(),
      onDeletePreset: (id: string) => void deletePreset(id),
      fileInputRef: adaptFileRef,
    };
    const adaptsPanel =
      page === "adapts" ? (
        <>
          <input
            ref={adaptFileRef}
            className="hidden"
            type="file"
            accept="image/*"
            onChange={(ev) => {
              const file = ev.target.files?.[0];
              if (file) void uploadAdaptSource(file);
            }}
          />
          <AdaptsPanel {...panelProps} />
        </>
      ) : null;
    main =
      page === "adapts" && adaptView === "flow" ? (
        <>
          <input
            ref={adaptFileRef}
            className="hidden"
            type="file"
            accept="image/*"
            onChange={(ev) => {
              const file = ev.target.files?.[0];
              if (file) void uploadAdaptSource(file);
            }}
          />
          <AdaptFlowCanvas
            apiBase={API}
            liveSpend={Boolean(doctor?.live_spend)}
            busy={busy}
            sourceId={adaptSourceId}
            targets={adaptTargets}
            presets={adaptPresetChoices}
            layout={adaptLayout}
            fit={adaptFit}
            batch={adaptBatch}
            showSafe={showSafe}
            onToggleSafe={() => setShowSafe((on) => !on)}
            onBack={() => setAdaptView("form")}
            onRun={() => void runAdapt()}
            onPickSource={() => adaptFileRef.current?.click()}
          />
        </>
      ) : (
        <EffectShell
          page={page}
          appId={effectAppId}
          onAppIdChange={setEffectAppId}
          models={models}
          connected={connected}
          liveSpend={liveSpend}
          runs={projectRuns}
          assets={assets}
          money={money}
          onOpenConnect={() => setPage("keys")}
          onRunComplete={() => void loadMedia()}
          adaptOutputIds={adaptOutputs}
          adaptsPanel={adaptsPanel}
          library={mentionItems}
        />
      );
  } else if (page === "canvas") {
    main = <CanvasWorkspace c={canvasCtx} />;
  } else if (page === "edit") {
    main = (
      <div className="explore">
        <h2>Edit</h2>
        <p className="muted">These tools start from a file you upload. Sharpen and resize live under Image.</p>
        <div className="grid">
          {editTools().map((tool) => (
            <button key={tool.id} className="card" type="button" onClick={() => openPage(tool.page)}>
              <div>
                <strong>{tool.title}</strong>
                <div className="muted">{tool.blurb}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    );
  } else if (page === "library") {
    main = (
      <LibraryPage
        items={libraryItems}
        tab={libTab}
        onTab={setLibTab}
        templates={templates}
        onCreate={(item) => {
          setCast((rows) => upsertLibraryItem(rows.map(asLibraryItem), item).map(asCastRow));
          setLog("Library @" + item.name);
        }}
        onOpenTemplate={(id) => {
          const template = templates.find((row) => row.id === id);
          if (template) openTemplate(template);
        }}
        onIngest={ingest}
      />
    );
  } else if (page === "shows") {
    const switcher = activeProject ? <ProjectSwitcher projects={projects} active={activeProject} onError={setLog} /> : null;
    main = <ShowsPage topSlot={showsTop} hosted={Boolean(doctor.host)} switcher={switcher} />;
  } else if (page === "assets") {
    main = (
      <AssetsPage
        elements={cast}
        focusId={focusAssetId}
        onOpenConnect={() => setPage("keys")}
        onRerun={(item) => void rerunFromLibrary(item)}
      />
    );
  } else if (page === "agent") {
    main = (
      <div className="lib-page">
        <h2>Supercomputer</h2>
        <p className="muted">Describe the job. Vinci turns it into steps you can run.</p>
        <label htmlFor="agent-brief">Brief</label>
        <textarea
          id="agent-brief"
          className="prompt"
          value={brief}
          onChange={(ev) => setBrief(ev.target.value)}
          placeholder="A watch on marble at dusk, then a slow turn."
        />
        <div className="file-row" style={{ marginTop: 12 }}>
          <button className="run" type="button" onClick={() => void planBrief()}>
            Plan
          </button>
          <button className="ghost" type="button" onClick={() => void runPlan()} disabled={!plan.length || busy}>
            Run plan
          </button>
        </div>
        {plan.length ? (
          <div className="agent-log">
            {plan.map((step, i) => (
              <p key={`${step.skill}-${i}`}>
                {i + 1}. {step.title} — {step.skill}
                {step.note ? ` · ${step.note}` : ""}
              </p>
            ))}
          </div>
        ) : (
          <p className="muted">Describe the job, then press Plan.</p>
        )}
        {log ? <p className="log">{log}</p> : null}
      </div>
    );
  } else if (page === "space") {
    main = (
      <div className="lib-page">
        <h2>3D</h2>
        <p className="muted">Turn the last still. Press the button when you want a new angle.</p>
        <div className="stage-3d">
          <div className="card3d" style={{ transform: `rotateY(${yaw}deg)` }}>
            {lastStill ? (
              <img src={assetMediaSrc(lastStill, API)} alt="Last still" />
            ) : (
              <span className="muted">Make a still first. Open Image, then come back.</span>
            )}
          </div>
        </div>
        <div className="file-row">
          <button className="ghost" type="button" onClick={() => setYaw((y) => y - 25)}>
            Turn left
          </button>
          <button className="ghost" type="button" onClick={() => setYaw((y) => y + 25)}>
            Turn right
          </button>
          <button className="run" type="button" onClick={() => void generate3d()} disabled={busy}>
            Make a new angle
          </button>
        </div>
        {log ? <p className="log">{log}</p> : null}
      </div>
    );
  } else if (page === "collab") {
    main = (
      <div className="lib-page">
        <h2>Collab</h2>
        <p className="muted">Share a session on this computer. It keeps the board, the prompt, and the cast.</p>
        <div className="file-row">
          <input
            value={collabName}
            onChange={(ev) => setCollabName(ev.target.value)}
            placeholder="Session name"
            style={{ flex: 1, minWidth: 160 }}
          />
          <button className="run" type="button" onClick={() => void createCollab()}>
            New session
          </button>
        </div>
        {collabId ? <p className="muted">This session is open.</p> : null}
        <div className="lib" style={{ marginTop: 16 }}>
          {sessions.map((s) => (
            <article key={s.id} className="collab-card">
              <strong>{s.name}</strong>
              <div className="file-row">
                <button className="ghost" type="button" onClick={() => void joinCollab(s.id)}>
                  Open
                </button>
                <button className="ghost" type="button" onClick={() => void pushCollab(s.id)}>
                  Update
                </button>
              </div>
            </article>
          ))}
        </div>
        {!sessions.length ? <p className="muted">No sessions yet. Name one and press New session.</p> : null}
        {log ? <p className="log">{log}</p> : null}
      </div>
    );
  } else if (page === "account" && doctor.host) {
    // Account: who is signed in and the host links (Credits, sign-out) that the avatar menu held, then Credits.
    main = (
      <>
        <div className="keys connect settings-account" data-testid="settings-account">
          <p className="eyebrow">{doctor.host.name}</p>
          <h2>Account</h2>
          <div className="account-who">
            <span className="avatar-face" aria-hidden="true">
              {doctor.host.user?.image ? (
                <img src={doctor.host.user.image} alt="" referrerPolicy="no-referrer" />
              ) : (
                accountName.slice(0, 1).toUpperCase()
              )}
            </span>
            <div>
              <strong>{accountName}</strong>
              {doctor.host.user?.email ? <p className="muted">{doctor.host.user.email}</p> : null}
            </div>
          </div>
          <div className="file-row">
            {(doctor.host.links || []).map((link) =>
              link.href.startsWith("#") ? (
                // A "#page" link is a Studio page the host serves (Credits, COREPRODUC-747).
                <button key={link.href} className="ghost" type="button" onClick={() => openHostLink(link.href)}>
                  {link.title}
                </button>
              ) : (
                // Other host pages (sign-out) open in the host window, outside this Studio frame.
                <a
                  key={link.href}
                  className="ghost"
                  href={link.href}
                  target="_top"
                  onClick={() => {
                    if (link.href.includes("sign-out")) clearBootCache();
                  }}
                >
                  {link.title}
                </a>
              ),
            )}
          </div>
        </div>
        {hostPages?.includes("account") ? (
          <HostAccount hostName={doctor.host.name} contact={doctor.host.credits_contact} />
        ) : null}
      </>
    );
  } else if (page === "keys" && doctor.host) {
    // A host takes own keys only for the providers it lists; the local Connect page is not served there.
    const hostKeys = doctor.host.keys || [];
    main = (
      <HostKeys
        hostName={doctor.host.name}
        keys={hostKeys}
        providers={doctor.providers || {}}
        draft={keyDraft}
        setDraft={setKeyDraft}
        notes={notes}
        pending={pending}
        onSave={(id) => {
          setConnectId(id);
          void saveProvider(id);
        }}
        onRemove={(id) => void removeProvider(id)}
        onSignIn={(id) => {
          setConnectId(id);
          void oauthStart(id);
        }}
      />
    );
  } else if (page === "keys") {
    const rows = doctor.providers || {};
    const mcpExtra = Object.keys(rows).filter((id) => id.startsWith("mcp_"));
    const connected = CONNECTOR_ORDER.concat(mcpExtra).filter(
      (id, i, arr) => arr.indexOf(id) === i && (id === "mock" || rows[id]?.available || rows[id]?.configured),
    );
    const disconnected = KEY_ORDER.concat(mcpExtra).filter((id) => rows[id] && !connected.includes(id));
    const picked = connectId && rows[connectId] ? rows[connectId] : null;
    const mcpPicked = connectId === "mcp" || connectId.startsWith("mcp_");
    const pickedStatus = !picked
      ? ""
      : picked.available
        ? "Ready"
        : picked.configured
          ? "Key saved, paid runs off"
          : "Needs a key";
    const mark = (id: string, on: boolean) => {
      const row = rows[id];
      const label = id === "mock" ? "Local" : row?.display_name || id;
      return (
        <button
          key={id}
          type="button"
          className={"connector-mark " + (on ? "on" : "off") + (connectId === id ? " pick" : "")}
          data-connector={id}
          onClick={() => {
            setConnectId(id);
            setLog("");
          }}
        >
          <span className="face">
            <ConnectorGlyph id={id} />
          </span>
          <small>{label}</small>
        </button>
      );
    };
    const httpIds = KEY_ORDER.filter((id) => id !== "mcp" && rows[id]);
    main = (
      <div className="keys connect">
        <p className="eyebrow">Vinci</p>
        <h2>Connect</h2>
        <p className="muted lede">
          Paste a provider key. Higgsfield, Magnific, and Freepik are built in. Keys stay on this computer in <code>~/.vinci/keys</code>.
        </p>
        <p className="eyebrow">Connected</p>
        <div className="connect-grid" id="connected-grid">
          {connected.map((id) => mark(id, true))}
          <button
            type="button"
            className="connector-mark add"
            id="new-connector"
            onClick={() => {
              setConnectId("");
              requestAnimationFrame(() => openConnectorPicker());
            }}
          >
            <span className="face">+</span>
            <small>New connector</small>
          </button>
        </div>
        {disconnected.length ? (
          <>
            <p className="eyebrow">Not connected</p>
            <div className="connect-grid" id="disconnected-grid">
              {disconnected.map((id) => mark(id, false))}
            </div>
          </>
        ) : null}
        <div className="connect-add">
          <label htmlFor="connect-select">New connector</label>
          <select
            id="connect-select"
            value={connectId}
            onChange={(ev) => setConnectId(ev.target.value)}
          >
            <option value="">New connector</option>
            <optgroup label="Providers">
              {httpIds.map((id) => (
                <option key={id} value={id}>
                  {rows[id]?.display_name || id}
                </option>
              ))}
            </optgroup>
            <optgroup label="Other servers">
              {mcpExtra.map((id) => (
                <option key={id} value={id}>
                  {rows[id]?.display_name || id}
                </option>
              ))}
              {rows.mcp ? <option value="mcp">Custom server</option> : null}
              <option value="mcp_new">Another server</option>
            </optgroup>
          </select>
        </div>
        {connectId === "mock" ? (
          <div className="connect-sheet" id="connect-sheet">
            <span className="kind">Local</span>
            <strong>Local</strong>
            <p className="muted">On this computer. No key.</p>
            <button
              className="ghost"
              type="button"
              onClick={async () => {
                localOnlyRef.current = true;
                await boot();
                setLog("Local models are on.");
              }}
            >
              Use local models
            </button>
          </div>
        ) : connectId === "mcp_new" ? (
          <div className="connect-sheet" id="connect-sheet">
            <span className="kind">Custom server</span>
            <strong>Another server</strong>
            <p className="muted">
              Add another server next to Custom server. It needs a short name, an address, and an optional sign-in address.
            </p>
            <label>Label</label>
            <input
              id="label-mcp_new"
              value={keyDraft["label-mcp_new"] || ""}
              onChange={(ev) => setKeyDraft((d) => ({ ...d, "label-mcp_new": ev.target.value }))}
              placeholder="ComfyUI"
            />
            <label>Short name</label>
            <input
              id="slug-mcp_new"
              value={keyDraft["slug-mcp_new"] || ""}
              onChange={(ev) =>
                setKeyDraft((d) => ({ ...d, "slug-mcp_new": ev.target.value.replace(/[^a-z0-9_]/gi, "").toLowerCase() }))
              }
              placeholder="comfy"
            />
            <label>Server address</label>
            <input
              id="url-mcp_new"
              value={keyDraft["url-mcp_new"] || ""}
              onChange={(ev) => setKeyDraft((d) => ({ ...d, "url-mcp_new": ev.target.value }))}
              placeholder="http://127.0.0.1:8765/mcp"
            />
            <label>Sign-in address (optional)</label>
            <input
              id="authurl-mcp_new"
              value={keyDraft["authurl-mcp_new"] || ""}
              onChange={(ev) => setKeyDraft((d) => ({ ...d, "authurl-mcp_new": ev.target.value }))}
              placeholder="https://…/sign-in"
            />
            <label>Access token (optional)</label>
            <input
              id="key-mcp_new"
              type="password"
              autoComplete="new-password"
              value={keyDraft["key-mcp_new"] || ""}
              onChange={(ev) => setKeyDraft((d) => ({ ...d, "key-mcp_new": ev.target.value }))}
            />
            <button className="run" type="button" onClick={() => void addNamedMcp()}>
              Add server
            </button>
            {log ? <p className="log" role="status">{log}</p> : null}
          </div>
        ) : picked ? (
          <div className="connect-sheet" id="connect-sheet">
            <span className="kind">{picked.kind === "mcp" ? "Custom server" : "Provider"}</span>
            <strong>{picked.display_name || connectId}</strong>
            <div className="muted">
              {pickedStatus}
            </div>
            {picked.docs ? (
              <p className="muted">
                <a href={picked.docs} target="_blank" rel="noreferrer">Provider docs</a>
              </p>
            ) : null}
            {mcpPicked ? (
              <>
                <label>Server address</label>
                <input
                  value={keyDraft[`url-${connectId}`] ?? picked.url ?? ""}
                  onChange={(ev) => setKeyDraft((d) => ({ ...d, [`url-${connectId}`]: ev.target.value }))}
                  placeholder="http://127.0.0.1:8765/mcp"
                  id={`url-${connectId}`}
                />
                <label>Sign-in address (optional)</label>
                <input
                  value={keyDraft[`authurl-${connectId}`] ?? picked.authorize_url ?? ""}
                  onChange={(ev) => setKeyDraft((d) => ({ ...d, [`authurl-${connectId}`]: ev.target.value }))}
                  placeholder="https://…/sign-in"
                  id={`authurl-${connectId}`}
                />
              </>
            ) : null}
            <label>{mcpPicked ? "Optional key" : "Paste key"}</label>
            <input
              id={`key-${connectId}`}
              type="password"
              autoComplete="new-password"
              value={keyDraft[`key-${connectId}`] || ""}
              onChange={(ev) => setKeyDraft((d) => ({ ...d, [`key-${connectId}`]: ev.target.value }))}
              placeholder={picked.secret_name}
            />
            <label>Or the name of an environment variable</label>
            <input
              id={`env-${connectId}`}
              value={keyDraft[`env-${connectId}`] || ""}
              onChange={(ev) => setKeyDraft((d) => ({ ...d, [`env-${connectId}`]: ev.target.value }))}
              placeholder={picked.secret_name}
            />
            {connectId === "cloudflare" ? (
              <>
                <label>Account id</label>
                <input
                  id={`acct-${connectId}`}
                  value={keyDraft[`acct-${connectId}`] || ""}
                  onChange={(ev) => setKeyDraft((d) => ({ ...d, [`acct-${connectId}`]: ev.target.value }))}
                  placeholder="Account id"
                />
              </>
            ) : null}
            {(picked.extra_secret_names || []).map((name) => (
              <div key={name}>
                <label>Paste the extra key</label>
                <input
                  id={`extra-${connectId}`}
                  type="password"
                  autoComplete="new-password"
                  value={keyDraft[`extra-${connectId}`] || ""}
                  onChange={(ev) => setKeyDraft((d) => ({ ...d, [`extra-${connectId}`]: ev.target.value }))}
                  placeholder={name}
                />
              </div>
            ))}
            <div className="file-row">
              {/* Only an MCP server signs in; a key provider answered "uses a pasted API key" here. */}
              {mcpPicked ? (
                <button className="ghost" type="button" onClick={() => void oauthStart(connectId)}>
                  Sign in
                </button>
              ) : null}
              {picked.auth_state === "connected" || picked.auth_state === "needs_reconnect" ? (
                <button
                  className="ghost"
                  type="button"
                  onClick={() => {
                    void api(`/providers/${encodeURIComponent(connectId)}/disconnect`, {
                      method: "POST",
                    })
                      .then(() => boot())
                      .catch((err) => setLog(plainError(err)));
                  }}
                >
                  Disconnect
                </button>
              ) : null}
              <button className="run" type="button" onClick={() => void saveProvider(connectId)}>
                Save {picked.display_name || connectId}
              </button>
            </div>
            {/* The save result: before, it went to a line that the Connect page did not show. */}
            {log ? (
              <p className={notes[connectId]?.error ? "log error" : "log"} role={notes[connectId]?.error ? "alert" : "status"}>
                {log}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="connect-sheet idle" id="connect-sheet">
            <strong>New connector</strong>
            <p className="muted">Pick a mark, or choose from the list. Providers take a key. A custom server takes an address.</p>
          </div>
        )}
        <div className="connect-routing">
          <p className="eyebrow">Model choice</p>
          <label>Prefer</label>
          <select value={pref} onChange={(ev) => setPref(ev.target.value)}>
            <option value="cheapest">Lowest price</option>
            <option value="fastest">Fastest</option>
            <option value="quality">Best quality</option>
          </select>
          <label>Max price per run (USD)</label>
          <input id="max-cost" value={maxCost} onChange={(ev) => setMaxCost(ev.target.value)} placeholder="No limit" />
          <label>Monthly limit (USD)</label>
          <input id="monthly-cap" value={monthlyCap} onChange={(ev) => setMonthlyCap(ev.target.value)} placeholder="none" />
          <button
            className="ghost"
            type="button"
            onClick={async () => {
              const body: Record<string, unknown> = { preference: pref };
              if (monthlyCap.trim() !== "") body.monthly_cap_usd = Number(monthlyCap);
              try {
                await api("/settings", {
                  method: "PATCH",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
                });
                setDoctor(await api<Doctor>("/doctor"));
                setLog("Model choice saved.");
              } catch (err) {
                setLog(plainError(err));
              }
            }}
          >
            Save model choice
          </button>
        </div>
      </div>
    );
  } else if (page === "settings") {
    main = (
      <div className="keys connect">
        <p className="eyebrow">Vinci</p>
        <h2>General</h2>
        <p className="muted lede">Preferences on this computer. Provider keys stay in Connect.</p>
        <OutputSettingsPanel
          outputDestKind={outputDestKind}
          setOutputDestKind={setOutputDestKind}
          outputLocalDir={outputLocalDir}
          setOutputLocalDir={setOutputLocalDir}
          outputPhotosAlbum={outputPhotosAlbum}
          setOutputPhotosAlbum={setOutputPhotosAlbum}
          outputR2Prefix={outputR2Prefix}
          setOutputR2Prefix={setOutputR2Prefix}
          outputR2Configured={outputR2Configured}
          onSave={async () => {
            try {
              await saveOutputDestination();
            } catch (err) {
              setLog(plainError(err));
            }
          }}
        />
        <button className="ghost" type="button" onClick={() => setPage("assets")}>
          View Assets
        </button>
        <AppVersion />
      </div>
    );
  } else if (page === "agents") {
    // Connect an agent (COREPRODUC-777): the local daemon's /mcp, or the host origin's /mcp.
    main = (
      <div className="keys connect">
        <h2>Agents</h2>
        <AgentConnect hosted={Boolean(doctor.host)} />
        {doctor.host ? null : <NextNoteSetting />}
      </div>
    );
  } else if (page === "appearance") {
    main = (
      <div className="keys connect">
        <h2>Appearance</h2>
        <p className="muted lede">
          The theme of the Studio in this browser.{directOn() ? " Until you choose one, Shows opens dark and the other pages open light." : ""}
        </p>
        <ThemeChoice />
      </div>
    );
  } else if (page === "skills") {
    main = (
      <div className="explore">
        <h2>Skills</h2>
        {skills.map((s) => (
          <div className="hit" key={s.id} data-skill={s.id} onClick={() => {
            setSkillRef(s.id);
            resetGraph(graphFromSkill(s, camera, lens, look, motion, aperture, genre, lighting, palette));
            setSelectedNode(null);
            setView("canvas");
            setPage("canvas");
          }} style={{ cursor: "pointer" }}>
            <strong>{s.id}</strong>
            <div className="muted">{(s.tags || []).join(" · ")}</div>
          </div>
        ))}
      </div>
    );
  } else if (page === "find") {
    main = (
      <div className="keys">
        <h2>Find</h2>
        <label>Search</label>
        <input value={findQ} onChange={(ev) => setFindQ(ev.target.value)} />
        <button
          className="run"
          type="button"
          onClick={async () => {
            const body = await api<{ hits: { uri?: string; transcript?: string }[] }>("/find?q=" + encodeURIComponent(findQ));
            setFindHits(body.hits || []);
          }}
        >
          Search
        </button>
        {findHits.map((h, i) => (
          <div className="hit" key={i}>
            <div>{findHitUri(h.uri)}</div>
            <div className="muted">{(h.transcript || "").slice(0, 160)}</div>
          </div>
        ))}
      </div>
    );
  } else if (page === "cost") {
    main = (
      <div className="keys">
        <h2>Cost report</h2>
        <ApprovalList api={api} focus={approvalRun} onChange={() => void loadMedia().catch(() => undefined)} />
        <p className="muted">What you have spent, by provider.</p>
        {costs === null || typeof costs === "string" ? (
          <p className={costs ? "log error" : "muted"}>{costs || "Loading…"}</p>
        ) : Object.keys(costs).length ? (
          <table className="cost-table" data-testid="cost-table">
            <tbody>
              {Object.entries(costs)
                .sort((a, b) => b[1] - a[1])
                .map(([id, amount]) => (
                  <tr key={id}>
                    <th scope="row">{providerName(id)}</th>
                    <td>{money(amount)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        ) : (
          <p className="muted" data-testid="cost-empty">No spend yet.</p>
        )}
      </div>
    );
  }
  // Settings (2026-12-21): the section list at the left, the open section at the right. On a phone the
  // list shows first; a section opens full width with a back control.
  if (section && booted) {
    main = (
      <div className={"settings-page" + (settingsList ? " list" : "")} data-testid="settings-page">
        <nav className="settings-nav" aria-label="Settings sections">
          <p className="eyebrow">Settings</p>
          {sections.map((row) => (
            <button
              key={row.id}
              type="button"
              className={row.id === page ? "on" : ""}
              aria-current={row.id === page ? "page" : undefined}
              onClick={() => openPage(row.id)}
            >
              {row.title}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <button type="button" className="ghost settings-back" onClick={() => setSettingsList(true)}>
            ‹ Settings
          </button>
          {main}
        </div>
      </div>
    );
  }

  /**
   * End a node-prompt edit as one undo step. Reads a ref and a stable setter, so a stale closure is safe.
   */
  function settlePrompt() {
    const base = promptBaseRef.current;
    if (!base) return;
    promptBaseRef.current = null;
    setGraphHistory((h) => settle(h, base));
  }

  /** Canvas keys; reassigned each render so it sees current selection. */
  const canvasKeyRef = useRef<(ev: KeyboardEvent) => void>(() => {});
  canvasKeyRef.current = (ev) => {
    const el = ev.target as HTMLElement | null;
    if (commandOpen || toolsOpen) return;
    if (el?.closest("input, textarea, select, [contenteditable='true'], .node-pill")) return;
    if (ev.key === " ") {
      if (el?.closest("button")) return; // let a focused toolbar button activate
      ev.preventDefault();
      spaceRef.current = true;
      return;
    }
    const id = shortcutFor(ev);
    if (!id) return;
    ev.preventDefault();
    runShortcut(id);
  };
  // ⌘V of a copied photo (COREPRODUC-809): a Media node on the canvas, the reference on Image. Video takes its own.
  const pasteTo =
    page === "canvas" && view === "canvas" ? pasteToCanvas
      : page === "image" ? addImageRef
        : page === "adapts" ? (file: File) => void uploadAdaptSource(file) // COREPRODUC-811
          : null;
  usePasteFile(pasteTo, page === "canvas" ? "" : "image/");
  useEffect(() => {
    if (page !== "canvas" || view !== "canvas") return;
    const onKey = (ev: KeyboardEvent) => canvasKeyRef.current(ev);
    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.key === " ") spaceRef.current = false;
    };
    // A held Space loses its keyup when the window blurs or this effect unmounts.
    const releaseSpace = () => {
      spaceRef.current = false;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseSpace);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releaseSpace);
      releaseSpace();
    };
  }, [page, view]);

  useEffect(() => {
    if (!selectedNode) setInspectorOpen(false);
  }, [selectedNode]);

  // The page goes in the visible URL (#video), so reload, links and Back keep it (COREPRODUC-642).
  useEffect(() => {
    // Bug fixed (first occurrence 2026-12-21, found by the Shows director e2e): a cached boot set the
    // ref in the same commit as setPage(urlPage()), so this effect saw the old "home" and pushed `#home`
    // over the link; a reload then lost its place. `booted` is this render's value, so wait for it.
    if (!urlReady.current || !booted || typeof window === "undefined") return;
    const w = topWindow();
    const named = pageFromUrl(w.location.search, w.location.hash);
    if (named === page) return;
    if (named) w.history.pushState(w.history.state, "", "#" + page);
    else w.history.replaceState(w.history.state, "", "#" + page); // a first visit adds no Back step
    console.info("[studio] page in url", { page });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `booted` is only read: the URL follows page changes
  }, [page]);

  const openPageRef = useRef(openPage);
  openPageRef.current = openPage;
  const pageRef = useRef(page);
  useEffect(() => {
    pageRef.current = page;
  }, [page]);
  // Library tabs and the Canvas timeline are in the URL too: `#library/elements`, `#canvas/timeline`.
  useUrlPart("library", page === "library", libTab === LIBRARY_TABS[0] ? "" : libTab, (part) =>
    setLibTab((LIBRARY_TABS as string[]).includes(part) ? (part as LibraryTab) : LIBRARY_TABS[0]),
  );
  // A run to approve is in the URL too: `#cost/<run_id>`, the link an agent gives (COREPRODUC-786).
  useUrlPart("cost", page === "cost", approvalRun, setApprovalRun);
  useEffect(() => {
    const onAwaiting = (ev: Event) => {
      setApprovalRun(String((ev as CustomEvent<string>).detail));
      openPageRef.current("cost");
    };
    window.addEventListener(AWAITING_EVENT, onAwaiting);
    return () => window.removeEventListener(AWAITING_EVENT, onAwaiting);
  }, []);
  useUrlPart("canvas", page === "canvas", view === "timeline" ? "timeline" : "", (part) => setView(part === "timeline" ? "timeline" : "canvas"));
  useEffect(() => {
    const w = topWindow();
    const onPop = () => {
      const next = pageFromUrl(w.location.search, w.location.hash);
      // Back within a page (`#video/motion-control` → `#video`) is the page's own: it does not open it again.
      if (next && next !== pageRef.current) openPageRef.current(next);
    };
    w.addEventListener("popstate", onPop);
    return () => w.removeEventListener("popstate", onPop);
  }, []);

  // The Image and Video form survives a reload in this tab: prompt, model picks, reference and frames.
  useEffect(() => {
    try {
      const d = JSON.parse(sessionStorage.getItem(DRAFT_STORAGE_KEY) || "null") as {
        prompt?: string;
        model?: string;
        picks?: Partial<Record<PageId, string>>;
        ref?: string | null;
        first?: string | null;
        last?: string | null;
      } | null;
      if (d) {
        if (d.prompt) setPrompt(d.prompt);
        if (d.picks) pagePicks.current = d.picks;
        if (d.model) {
          modelTouched.current = true;
          setModelId(d.model);
        }
        if (d.ref) setUploadId(d.ref);
        if (d.first) setFirstFrameId(d.first);
        if (d.last) setLastFrameId(d.last);
        console.info("[studio] draft restored", { model: d.model, prompt: Boolean(d.prompt) });
      }
    } catch {
      /* a blocked or corrupt draft: start empty */
    }
    setDraftReady(true);
  }, []);

  useEffect(() => {
    if (!draftReady) return;
    try {
      const draft = { prompt, model: modelId, picks: pagePicks.current, ref: uploadId, first: firstFrameId, last: lastFrameId };
      sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
    } catch {
      /* storage full or blocked: the draft is a convenience */
    }
  }, [draftReady, prompt, modelId, uploadId, firstFrameId, lastFrameId]);

  useEffect(() => {
    try {
      setPinnedIds(parsePinned(localStorage.getItem(PIN_STORAGE_KEY)));
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (activeProject === undefined) return; // boot has not picked the project yet
    const local = () => {
      try {
        const raw = localStorage.getItem(PROJECT_STORAGE_KEY);
        return raw ? readProjectFile(raw) : null;
      } catch {
        return null; // a blocked or corrupt project file
      }
    };
    // The project's board, fetched by openProject (COREPRODUC-702). With no board saved yet, the default
    // project starts from the board this browser kept before projects, so nobody loses a canvas.
    const file = activeProject
      ? boardLoaded.current ?? (activeProject.default && !boardStale.current ? local() : null)
      : local();
    if (file) applyProject(file);
    boardFresh.current = Boolean(activeProject) && !file;
    setProjectReady(true);
  }, [activeProject, applyProject]);

  // Bug fixed (first occurrence 2026-11-16, demo walkthrough, COREPRODUC-665): run ids lived only in
  // memory, so after a reload (leave app.tryvinci.com/studio and come back) a node looked for its result
  // in the newest 3 runs only; a later Image or Video run hid it. Keep them with the board.
  useEffect(() => {
    try {
      const kept = JSON.parse(localStorage.getItem(RUN_IDS_KEY) || "[]") as unknown;
      if (Array.isArray(kept)) setRunIds((ids) => [...new Set([...kept.filter((id) => typeof id === "string"), ...ids])]);
    } catch {
      /* ignore a blocked or corrupt list */
    }
  }, []);
  useEffect(() => {
    if (!projectReady) return;
    try {
      localStorage.setItem(RUN_IDS_KEY, JSON.stringify(runIds.slice(-200)));
    } catch {
      /* ignore */
    }
  }, [projectReady, runIds]);

  useEffect(() => {
    if (!projectReady) return;
    const text = JSON.stringify(writeActive(project, graph, comments, viewport));
    if (!activeProject) {
      try {
        localStorage.setItem(PROJECT_STORAGE_KEY, text);
      } catch {
        /* ignore */
      }
      return;
    }
    // On the server, 0.8 s after the last change and one save at a time, so a pan is not a request per frame.
    boardLatest.current = text;
    if (boardFresh.current) {
      // The empty board a new project opens with is not saved until an edit. Bug fixed (first
      // occurrence 2026-12-15, projects.spec after the faster boot): its save 0.8 s after open moved the
      // revision under a second window opened in that time, so that window's first edit was refused.
      boardFresh.current = false;
      boardSaved.current = text;
      console.info("[projects] empty board: no save until an edit", { id: activeProject.id });
      return;
    }
    if (text === boardSaved.current || boardStale.current) return;
    const timer = window.setTimeout(() => queueBoardSave(activeProject.id), 800);
    return () => window.clearTimeout(timer);
  }, [activeProject, comments, graph, project, projectReady, viewport]);
  /**
   * Queue one save of the board on screen. Each save sends the latest board, not the one that scheduled
   * it, and queues one more when the board changed during the request (an edit or an undo while a save
   * was in flight: CodeRabbit on #688).
   */
  const queueBoardSave = useCallback((id: string) => {
    boardSaving.current = boardSaving.current.then(async () => {
      const text = boardLatest.current;
      if (text === boardSaved.current || boardStale.current) return;
      try {
        const rev = await saveBoard(API, id, JSON.parse(text), boardRev.current);
        if (rev === null) {
          boardStale.current = true;
          setBoardConflict(true);
          return;
        }
        boardRev.current = rev;
        boardSaved.current = text;
      } catch (err) {
        setLog(plainError(err)); // the next change tries again
        return;
      }
      if (boardLatest.current !== boardSaved.current) queueBoardSave(id);
    });
  }, []);
  // A reload or a closed tab within 0.8 s of an edit: send the last change as the page goes.
  useEffect(() => {
    if (!activeProject) return;
    const flush = () => {
      const text = boardLatest.current;
      if (!text || text === boardSaved.current || boardStale.current) return;
      const body = JSON.stringify({ board: JSON.parse(text), board_rev: boardRev.current });
      // Browsers refuse a keepalive body over about 64 KiB: such a board keeps its last timed save.
      if (body.length > 60_000) {
        console.warn("[projects] board not sent at close: too large for keepalive", { bytes: body.length });
        return;
      }
      fetch(`${API}/projects/${encodeURIComponent(activeProject.id)}/board`, {
        method: "PUT", headers: { "content-type": "application/json" }, body, keepalive: true,
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`); // 409: a save still in flight took the revision
          // The page can come back (back/forward cache): keep the revision the server gave.
          boardRev.current = ((await res.json()) as { board_rev: number }).board_rev;
          boardSaved.current = text;
        })
        .catch((err) => console.warn("[projects] board save at close failed", { error: String(err) }));
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [activeProject]);

  useEffect(() => {
    if (!navOpen) return;
    function onKey(ev: KeyboardEvent) {
      if (ev.key === "Escape") setNavOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navOpen]);

  useEffect(() => {
    function onKey(ev: KeyboardEvent) {
      if (isCommandHotkey(ev)) {
        ev.preventDefault();
        setCommandOpen((open) => !open);
        setCommandQuery("");
        setCommandIndex(0);
        setToolsOpen(false);
        return;
      }
      if (ev.key === "Escape") {
        // Focus goes back to the All tools button, not to the page (COREPRODUC-642).
        if (toolsOpenRef.current) requestAnimationFrame(() => toolsBtnRef.current?.focus());
        setCommandOpen(false);
        setToolsOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (sessionEnded) {
    // The session ended (a host answered 401 at start). Reload the host page: it signs the person in again.
    return (
      <div className="session-ended" role="alert" data-testid="session-ended">
        <VinciLogo variant="mark" />
        <p>{sessionEnded}</p>
        <button type="button" className="run" onClick={() => (window.top || window).location.reload()}>
          Sign in again
        </button>
      </div>
    );
  }

  return (
    <div
      className={"shell" + (wantsInsp ? " with-insp" : "")}
      data-testid="vinci-studio-root"
    >
      {navOpen || toolsOpen || commandOpen ? (
        <button
          type="button"
          className="rail-scrim"
          aria-label="Close menu"
          onClick={() => {
            setNavOpen(false);
            closeShellOverlays();
          }}
        />
      ) : null}
      <nav
        id="studio-rail"
        className={"rail" + (navOpen ? " open" : "")}
        aria-label="Studio"
        data-testid="studio-sidebar"
      >
        <VinciLogo home={doctor.host?.home} />
        {RAIL_GROUPS.flatMap((group) => {
          const items = group.items.filter((item) => served(item.id)).map((item) => {
            const on = railItemOn(item, page);
            const button = (
              <button
                key={item.id}
                type="button"
                className={on ? "on" : ""}
                aria-label={item.title}
                onClick={() => {
                  openPage(item.id);
                  if (item.flyout) setFlyoutOff(item.id);
                }}
              >
                <RailIcon d={item.icon} />
                <span className="rail-label">{item.title}</span>
              </button>
            );
            if (!item.flyout) return button;
            const kind = item.flyout;
            return (
              <div
                className={"rail-entry" + (flyoutOff === item.id ? " flyout-off" : "")}
                key={item.id}
                onMouseLeave={() => setFlyoutOff("")}
              >
                {button}
                <div className="rail-flyout">
                  <div>
                    <p className="rail-flyout-h">Features</p>
                    {FLYOUT_FEATURES[kind].filter((row) => served(row.id)).map((row) => (
                      <button
                        key={row.id}
                        // same-page: the row opens the format's own page; the phone drawer hides it.
                        className={"flyout-row" + (row.id === item.id ? " same-page" : "")}
                        type="button"
                        onClick={() => openPage(row.id)}
                      >
                        <strong>{row.title}</strong>
                        <span>{row.blurb}</span>
                      </button>
                    ))}
                  </div>
                  <div>
                    <p className="rail-flyout-h">Models</p>
                    {flyoutModels(kind).length ? (
                      flyoutModels(kind).map((row) => (
                        <button
                          key={row.id}
                          className="flyout-row"
                          type="button"
                          onClick={() => pickFlyoutModel(row, kind)}
                        >
                          <strong>{row.display_name || row.id}</strong>
                          <span>{providerName(row.provider) || "Model"}</span>
                        </button>
                      ))
                    ) : (
                      <p className="rail-flyout-empty">No models yet. Open Connect to add a key.</p>
                    )}
                  </div>
                </div>
              </div>
            );
          });
          return group.label && items.length
            ? [<span key={group.label} className="rail-section">{group.label}</span>, ...items]
            : items;
        })}
        <span className="spacer" />
        <RailUpdate />
        {/* One Settings button (2026-12-21): Connect, Agents, Skills, Cost report, Appearance and Account
            are sections of the Settings page, as in T3 Code. They were a footer, a theme switch and an avatar menu. */}
        {sections.length ? (
          <button
            type="button"
            className={section ? "on" : ""}
            aria-label="Settings"
            data-testid="rail-settings"
            onClick={openSettings}
          >
            <RailIcon d={SETTINGS_ICON} />
            <span className="rail-label">Settings</span>
          </button>
        ) : null}
      </nav>
      {toolsOpen ? (
        <div className="all-tools" role="dialog" aria-label="All tools" data-testid="all-tools-popover">
          <input
            autoFocus
            value={toolsQuery}
            onChange={(ev) => setToolsQuery(ev.target.value)}
            placeholder="Search tools"
            aria-label="Search tools"
          />
          <div className="all-tools-tabs">
            {popoverTabs.map((tab) => (
              <button
                key={tab}
                type="button"
                className={toolsCategory === tab ? "on" : ""}
                onClick={() => setToolsCategory(tab)}
              >
                {tabLabel(tab)}
              </button>
            ))}
          </div>
          <div className="all-tools-list">
            {popoverTools.map((tool) => (
              <div key={tool.id} className="all-tools-row">
                <button type="button" className="all-tools-open" onClick={() => openPage(tool.page)}>
                  <strong>{tool.title}</strong>
                  <span>{tool.blurb}</span>
                </button>
                {tool.pinable ? (
                  <button
                    type="button"
                    className={pinnedIds.includes(tool.id) ? "pin on" : "pin"}
                    aria-label={pinnedIds.includes(tool.id) ? `Unpin ${tool.title}` : `Pin ${tool.title}`}
                    onClick={() => persistPins(togglePin(pinnedIds, tool.id))}
                  >
                    {pinnedIds.includes(tool.id) ? "Unpin" : "Pin"}
                  </button>
                ) : null}
              </div>
            ))}
            {popoverModels.length ? <p className="rail-flyout-h">Models</p> : null}
            {popoverModels.map((row) => (
              <div key={row.flyout + row.id} className="all-tools-row">
                <button
                  type="button"
                  className="all-tools-open"
                  onClick={() => {
                    const model = models.find((item) => item.id === row.id);
                    if (model) pickFlyoutModel(model, row.flyout);
                  }}
                >
                  <strong>{row.title}</strong>
                  <span>{row.blurb}</span>
                </button>
              </div>
            ))}
            {popoverTools.length === 0 && popoverModels.length === 0 ? <p className="muted">No tools match. Try another word.</p> : null}
          </div>
        </div>
      ) : null}
      {commandOpen ? (
        <div
          className="command-box"
          role="dialog"
          aria-label="Search"
          data-testid="command-box"
        >
          <input
            autoFocus
            value={commandQuery}
            placeholder="Search tools, assets, projects"
            aria-label="Search tools, assets, projects"
            onChange={(ev) => {
              setCommandQuery(ev.target.value);
              setCommandIndex(0);
            }}
            onKeyDown={(ev) => {
              if (ev.key === "ArrowDown") {
                ev.preventDefault();
                setCommandIndex((i) => moveCommandIndex(i, 1, commandHits.length));
              } else if (ev.key === "ArrowUp") {
                ev.preventDefault();
                setCommandIndex((i) => moveCommandIndex(i, -1, commandHits.length));
              } else if (ev.key === "Enter") {
                ev.preventDefault();
                const hit = pickCommandHit(commandHits, commandIndex);
                if (hit) openCommandHit(hit);
              }
            }}
          />
          <div className="command-list">
            {commandHits.map((hit, i) => (
              <button
                key={hit.kind + (hit.flyout || "") + hit.id}
                type="button"
                className={i === commandIndex ? "on" : ""}
                onMouseEnter={() => setCommandIndex(i)}
                onClick={() => openCommandHit(hit)}
              >
                <strong>{hit.title}</strong>
                <span>
                  {kindWord(hit.kind)} · {hit.blurb}
                </span>
              </button>
            ))}
            {commandHits.length === 0 ? <p className="muted">No matches. Try another word.</p> : null}
          </div>
        </div>
      ) : null}
      <section className="main">
        <div className="top">
          <div className="top-lead">
            <span className="top-logo">
              <VinciLogo variant="mark" home={doctor.host?.home} />
            </span>
            <button
              type="button"
              className="rail-menu"
              aria-label={navOpen ? "Close studio menu" : "Open studio menu"}
              aria-expanded={navOpen}
              aria-controls="studio-rail"
              onClick={() => setNavOpen((open) => !open)}
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M3 5h12M3 9h12M3 13h12" stroke="currentColor" />
              </svg>
            </button>
            {/* The tab's project (COREPRODUC-702). Shows puts it in its own header, on the open screen only. */}
            {activeProject && page !== "shows" ? <ProjectSwitcher projects={projects} active={activeProject} onError={setLog} /> : null}
            {/* No title before /doctor: the first page ("Home") is not one a host serves. */}
            <h1 className={page === "canvas" || page === "shows" || !booted ? "sr-only" : ""}>
              {!booted
                ? ""
                : section
                  ? (
                    // The crumb: Settings, then the section.
                    <>
                      Settings<span className="crumb-sep" aria-hidden="true">/</span>
                      {section.title}
                    </>
                  )
                  : page === "speak" || page === "upscale" || page === "adapts"
                  ? getApp(effectAppId)?.name || titles[page]
                  : titles[page]}
            </h1>
            {page === "canvas" ? (
              <div className="space-switch" role="group" aria-label="Canvas view">
                <button type="button" className={view === "canvas" ? "on" : ""} onClick={() => setView("canvas")}>
                  Canvas
                </button>
                <button type="button" className={view === "timeline" ? "on" : ""} onClick={() => setView("timeline")}>
                  Timeline
                </button>
              </div>
            ) : null}
            {page === "shows" ? <div className="top-shows" ref={setShowsTop} /> : null}
          </div>
          {/* Video has no New: it only cleared the form, so on a clean form it did nothing (removed 2026-11-16,
              COREPRODUC-659; it was COREPRODUC-642's fix). Remove × on each ref and the prompt box clear it. */}
          {page === "speak" || page === "upscale" || page === "adapts" ? (
            <button
              className="icon-btn"
              type="button"
              aria-label="New"
              title="New"
              onClick={() => setEffectAppId(defaultAppIdForPage(page))}
            >
              <DockIcon d={DOCK_ICON.add} />
            </button>
          ) : page === "canvas" ? (
            <span />
          ) : (
            <span />
          )}
          <div className="top-meta">
            {/* These pages have no log line of their own. Bug fixed (first occurrence 2026-11-11, hosted
                Studio check, COREPRODUC-585): a refused or failed run on them showed no reason. Adapts too
                (2026-11-19, review of #690, COREPRODUC-710): a refused upload or estimate said nothing. Shows too
                (2026-11-19, review of #691): a failed project create, rename or archive said nothing. */}
            {boardConflict && page === "canvas" ? (
              <span className="top-log" role="alert" data-testid="board-conflict">
                This board changed in another window. Reload to see it; edits here are not saved.
              </span>
            ) : null}
            {log && !(boardConflict && page === "canvas") && (page === "image" || page === "video" || page === "canvas" || page === "adapts" || page === "shows") ? (
              <span className="top-log" role="status" aria-live="polite" title={log}>
                {log}
              </span>
            ) : null}
            {page === "canvas" ? (
              <>
                <button
                  type="button"
                  className="access-pill"
                  aria-label={`${doctor.host?.name || "Local"} access`}
                  onClick={() => {
                    // Open "Your accounts" (Connect). Bug fixed (first occurrence 2026-11-12, live UI check):
                    // it opened the account menu, which sits in the rail at the bottom left, far from this pill.
                    if (served("keys")) openPage("keys");
                    else openSettings();
                  }}
                >
                  {/* The accounts the canvas can run on. Bug fixed (first occurrence 2026-11-14, production
                      Canvas crawl): it always said "Vinci Platform" with a grey dot, so Higgsfield and
                      Magnific sign-ins looked unusable here. */}
                  <span className={"access-dot" + (live.length ? " on" : "")} aria-hidden="true" />
                  {[doctor.host?.name || "Local", ...live.filter(([, row]) => row.kind !== "hosted").map(([id]) => providerName(id))].join(" · ")}
                </button>
                <button
                  className="run canvas-generate"
                  type="button"
                  disabled={graph.nodes.length === 0 || !!runBlocker(graph.nodes.map((node) => node.id))}
                  title={runBlocker(graph.nodes.map((node) => node.id)) || "Runs this step and the steps that feed it."}
                  onClick={() => void generate({ graph: true })}
                >
                  Run
                </button>
              </>
            ) : (
              // "≈ 0 credits" alone read like the balance; it is this project's estimated spend.
              <span className="muted" title="Estimated cost of this project's runs" data-testid="spent">
                {/* Hidden until /doctor names the unit: before, it read "$0" on a host that bills credits. */}
                {/* Not on Shows with the director view: it counts Image and Video runs only. Bug fixed (first occurrence,
                    2026-12-24 usage test, 0 reports, COREPRODUC-953): it read "≈ $0 used" just after a paid render of a shot. */}
                {doctor.providers && !(page === "shows" && directOn()) ? `≈ ${spentText} used` : ""}
              </span>
            )}
            {/* Find is a search, not a setting: it left the rail for the top bar (2026-12-21). */}
            {served("find") ? (
              <button
                className="icon-btn"
                type="button"
                aria-label="Find"
                title="Find files on this computer. Ctrl+K searches tools, models and assets."
                onClick={() => openPage("find")}
              >
                <RailIcon d={FIND_ICON} />
              </button>
            ) : null}
            <button
              ref={toolsBtnRef}
              className="ghost"
              type="button"
              title="All tools"
              onClick={() => {
                setToolsOpen(true);
                setToolsQuery("");
                setToolsCategory("all");
                setCommandOpen(false);
              }}
            >
              All tools
            </button>
          </div>
        </div>
        {/* No page until boot has picked the tab's project, so no feed loads unscoped (CodeRabbit on #688). */}
        <div className="page">{activeProject === undefined ? null : main}</div>
      </section>
      {wantsInsp && page === "canvas" && canvasSelected ? <CanvasInspectorPanel c={canvasCtx} node={canvasSelected} /> : null}
      {onboardOpen ? (
        <div id="onboard" data-onboard data-step={String(onboardStep)}>
          <div className="onboard-scrim" />
          <div className="onboard-card">
            <p className="eyebrow">Vinci</p>
            <p className="muted">{ONBOARD_STEPS[onboardStep].kicker}</p>
            <h2>{ONBOARD_STEPS[onboardStep].title}</h2>
            <p className="onboard-copy">{ONBOARD_STEPS[onboardStep].copy}</p>
            <div className="onboard-actions">
              <button
                className="run"
                type="button"
                id="onboard-next"
                onClick={() => {
                  if (onboardStep === 1) {
                    setOnboardStep(2);
                    return;
                  }
                  if (onboardStep >= ONBOARD_STEPS.length - 1) {
                    try {
                      localStorage.setItem(ONBOARD_KEY, "done");
                    } catch {
                      /* ignore */
                    }
                    setOnboardOpen(false);
                    setPage("image");
                    return;
                  }
                  setOnboardStep(onboardStep + 1);
                }}
              >
                {ONBOARD_STEPS[onboardStep].next}
              </button>
              {ONBOARD_STEPS[onboardStep].alt ? (
                <button
                  className="ghost"
                  type="button"
                  id="onboard-alt"
                  onClick={() => {
                    try {
                      localStorage.setItem(ONBOARD_KEY, "done");
                    } catch {
                      /* ignore */
                    }
                    setOnboardOpen(false);
                    setPage("keys");
                  }}
                >
                  {ONBOARD_STEPS[onboardStep].alt}
                </button>
              ) : null}
              <button
                className="ghost"
                type="button"
                id="onboard-skip"
                onClick={() => {
                  try {
                    localStorage.setItem(ONBOARD_KEY, "done");
                  } catch {
                    /* ignore */
                  }
                  setOnboardOpen(false);
                }}
              >
                Skip for now
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
