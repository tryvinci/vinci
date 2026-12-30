/**
 * Studio shell navigation. One format-grouped rail, plus the search (the icon in the top bar, or Ctrl+K).
 *
 * The rail is the format groups (Explore, Image, Video, Canvas, Shows, Library) with
 * Features|Models flyouts and one Settings button at the bottom (SETTINGS_SECTIONS).
 * The search indexes those same entries. It is not a second menu.
 * Home, Assets, Edit, Find, Supercomputer, 3D, and Collab have no rail slot; they
 * stay in that same index so the pages remain reachable.
 *
 * Pure functions. No React, DOM, or imports: tests load this file on its own
 * (tests/test_studio_shell.py). Page renderers stay in studio-client.tsx.
 */

export type PageId =
  | "home"
  | "explore"
  | "image"
  | "adapts"
  | "video"
  | "speak"
  | "upscale"
  | "edit"
  | "canvas"
  | "shows"
  | "library"
  | "assets"
  | "agent"
  | "space"
  | "collab"
  | "skills"
  | "find"
  | "cost"
  | "keys"
  | "settings"
  | "agents"
  | "appearance"
  | "phone"
  | "account";

export type ToolCategory = "image" | "video" | "audio" | "edit" | "canvas" | "library" | "templates" | "utilities";

export type Tool = {
  id: string;
  title: string;
  blurb: string;
  page: PageId;
  category: ToolCategory;
};

export type FlyoutKind = "image" | "video";

export type CommandHit = {
  kind: "tool" | "asset" | "project" | "model";
  id: string;
  title: string;
  blurb: string;
  page?: PageId;
  /** Set on model hits so a pick opens the same page as the format flyout. */
  flyout?: FlyoutKind;
};

export type CommandAsset = { id: string; kind?: string; uri?: string; mime?: string };
export type CommandProject = { id: string; title: string; blurb?: string; page?: PageId };
/** A model row from the Image or Video flyout. Ctrl+K lists these same rows. */
export type CommandModel = { id: string; title: string; blurb?: string; page: PageId; flyout: FlyoutKind };

export type RailItem = {
  id: PageId;
  title: string;
  icon: string;
  flyout?: FlyoutKind;
};

export type RailGroup = { label?: string; items: RailItem[] };

export type FlyoutFeature = { id: PageId; title: string; blurb: string };

/** Pages that existed on the 15-item rail. Each must stay reachable. */
export const LEGACY_PAGES: PageId[] = [
  "explore",
  "image",
  "adapts",
  "video",
  "speak",
  "upscale",
  "canvas",
  "library",
  "agent",
  "space",
  "collab",
  "skills",
  "find",
  "cost",
  "keys",
];

export const COLLAPSE_STORAGE_KEY = "vinci-sidebar-collapsed-v1";

export const TAB_LABEL: Record<string, string> = {
  all: "All",
  image: "Image",
  video: "Video",
  audio: "Audio",
  edit: "Edit",
  canvas: "Canvas",
  library: "Library",
  templates: "Templates",
  utilities: "Utilities",
  motion: "Motion",
  upscale: "Upscale",
  cinema: "Cinema",
  ads: "Ads",
  clips: "Clips",
  elements: "Elements",
  shots: "Shots",
};

export function tabLabel(id: string): string {
  return TAB_LABEL[id] || id.slice(0, 1).toUpperCase() + id.slice(1);
}

/**
 * The only Studio rail. Image and Video open Features|Models flyouts.
 * Labels show on hover; below 960px the same list is the menu drawer.
 */
export const RAIL_GROUPS: RailGroup[] = [
  {
    items: [{ id: "explore", title: "Explore", icon: "M9 2a7 7 0 1 1 0 14A7 7 0 0 1 9 2zm0 2v5l3 2" }],
  },
  {
    label: "Formats",
    items: [
      { id: "image", title: "Image", icon: "M3 4h12v10H3zM3 12l3-3 2 2 2-2 4 4", flyout: "image" },
      { id: "video", title: "Video", icon: "M2.5 5h9v8h-9zM11.5 8l4-2v6l-4-2z", flyout: "video" },
    ],
  },
  {
    label: "Workflows",
    items: [
      { id: "canvas", title: "Canvas", icon: "M3 4h5v4H3zM10 10h5v4h-5zM8 6h3v4" },
      { id: "shows", title: "Shows", icon: "M3 3h12v12H3zM6 3v12M12 3v12M3 7h3M3 11h3M12 7h3M12 11h3" },
      { id: "library", title: "Library", icon: "M3 4h4v11H3zM8 4h3v11H8zM12.5 4.5L15 15" },
    ],
  },
];

/** Gear of the one Settings button at the bottom of the rail: the Lucide "settings" cog (ISC) on the 18x18 rail grid. */
export const SETTINGS_ICON =
  "M9.165 1.5h-0.33a1.5 1.5 0 0 0 -1.5 1.5v0.135a1.5 1.5 0 0 1 -0.75 1.297l-0.323 0.188a1.5 1.5 0 0 1 -1.5 0l-0.112 -0.06a1.5 1.5 0 0 0 -2.047 0.547l-0.165 0.285a1.5 1.5 0 0 0 0.547 2.047l0.112 0.075a1.5 1.5 0 0 1 0.75 1.29v0.383a1.5 1.5 0 0 1 -0.75 1.305l-0.112 0.068a1.5 1.5 0 0 0 -0.547 2.047l0.165 0.285a1.5 1.5 0 0 0 2.047 0.547l0.112 -0.06a1.5 1.5 0 0 1 1.5 0l0.323 0.188a1.5 1.5 0 0 1 0.75 1.297V15a1.5 1.5 0 0 0 1.5 1.5h0.33a1.5 1.5 0 0 0 1.5 -1.5v-0.135a1.5 1.5 0 0 1 0.75 -1.297l0.323 -0.188a1.5 1.5 0 0 1 1.5 0l0.112 0.06a1.5 1.5 0 0 0 2.047 -0.547l0.165 -0.292a1.5 1.5 0 0 0 -0.547 -2.047l-0.112 -0.06a1.5 1.5 0 0 1 -0.75 -1.305v-0.375a1.5 1.5 0 0 1 0.75 -1.305l0.112 -0.068a1.5 1.5 0 0 0 0.547 -2.047l-0.165 -0.285a1.5 1.5 0 0 0 -2.047 -0.547l-0.112 0.06a1.5 1.5 0 0 1 -1.5 0l-0.323 -0.188a1.5 1.5 0 0 1 -0.75 -1.297V3a1.5 1.5 0 0 0 -1.5 -1.5zM9 6.75a2.25 2.25 0 1 1 0 4.5 2.25 2.25 0 0 1 0-4.5z";
/** Find in the top bar (a search, not a setting). */
export const FIND_ICON = "M8 3a5 5 0 1 1 0 10A5 5 0 0 1 8 3zM11.5 11.5L15 15";

/**
 * Sections of the Settings page, in list order. Each is a page id, so an old link (#keys, #cost) opens
 * Settings at that section. They replace the rail footer, the theme switch, and the avatar menu
 * (2026-12-21, COREPRODUC-875; Product owner: "a gear icon in the left rail instead of the group of icons").
 */
export const SETTINGS_SECTIONS: { id: PageId; title: string }[] = [
  { id: "settings", title: "General" },
  { id: "keys", title: "Connect" },
  { id: "agents", title: "Agents" },
  { id: "skills", title: "Skills" },
  { id: "cost", title: "Cost report" },
  { id: "phone", title: "Phone" },
  { id: "appearance", title: "Appearance" },
  { id: "account", title: "Account" },
];

/** Settings sections the browser draws by itself: every Studio serves them, a host lists them or not. */
export const CLIENT_PAGES: readonly PageId[] = ["agents", "appearance"];

/** The Settings section of this page, or undefined when the page is not in Settings. */
export function settingsSection(page: PageId): { id: PageId; title: string } | undefined {
  return SETTINGS_SECTIONS.find((row) => row.id === page);
}

/** Feature column of the Image and Video flyouts. */
export const FLYOUT_FEATURES: Record<FlyoutKind, FlyoutFeature[]> = {
  image: [
    { id: "image", title: "Create Image", blurb: "Make a still from a prompt or a reference" },
    { id: "upscale", title: "Upscale Still", blurb: "Make a still sharper" },
    { id: "adapts", title: "Adapts", blurb: "Resize one still into ad sizes" },
  ],
  video: [
    { id: "video", title: "Create Video", blurb: "Make a clip from a prompt or a still" },
    { id: "speak", title: "Talking Head", blurb: "A still that speaks a line" },
  ],
};

/** True when this rail row is the current page, including its flyout features. */
export function railItemOn(item: RailItem, page: PageId): boolean {
  if (item.flyout === "image") return page === "image" || page === "upscale" || page === "adapts";
  if (item.flyout === "video") return page === "video" || page === "speak";
  return page === item.id;
}

/**
 * Index rows for the format rail and its flyouts: the search lists them.
 */
const RAIL_INDEX: Tool[] = [
  { id: "explore", title: "Explore", blurb: "Starter templates on this computer", page: "explore", category: "templates" },
  { id: "image", title: "Create Image", blurb: "Make a still from a prompt or a reference", page: "image", category: "image" },
  { id: "upscale", title: "Upscale Still", blurb: "Make a still sharper", page: "upscale", category: "edit" },
  { id: "adapts", title: "Adapts", blurb: "Resize one still into ad sizes", page: "adapts", category: "edit" },
  { id: "video", title: "Create Video", blurb: "Make a clip from a prompt or a still", page: "video", category: "video" },
  { id: "speak", title: "Talking Head", blurb: "A still that speaks a line", page: "speak", category: "audio" },
  { id: "canvas", title: "Canvas", blurb: "Chain steps on the board", page: "canvas", category: "canvas" },
  { id: "shows", title: "Shows", blurb: "Episodes from a show bible: render shots, review takes", page: "shows", category: "video" },
  { id: "library", title: "Library", blurb: "People, places, props, and styles to @mention", page: "library", category: "library" },
  { id: "skills", title: "Skills", blurb: "Workflows installed on this computer", page: "skills", category: "templates" },
  { id: "cost", title: "Cost report", blurb: "What you have spent, by provider", page: "cost", category: "utilities" },
  { id: "keys", title: "Connect", blurb: "Add a provider key", page: "keys", category: "utilities" },
];

/**
 * Pages with no format-rail slot. They share the index of the search
 * and are not drawn as a second rail.
 */
export const OFF_RAIL_TOOLS: Tool[] = [
  { id: "home", title: "Home", blurb: "Templates on this computer", page: "home", category: "templates" },
  { id: "edit", title: "Edit", blurb: "Tools that start from a file you upload", page: "edit", category: "edit" },
  { id: "assets", title: "Assets", blurb: "Everything you have made", page: "assets", category: "library" },
  { id: "find", title: "Find", blurb: "Search files on this computer", page: "find", category: "utilities" },
  { id: "agent", title: "Supercomputer", blurb: "Describe a job. Get steps you can run.", page: "agent", category: "utilities" },
  { id: "space", title: "3D", blurb: "Turn the last still and make a new angle", page: "space", category: "utilities" },
  { id: "collab", title: "Collab", blurb: "Share a session on this computer", page: "collab", category: "utilities" },
];

/** The rows of the search. Rail entries first, then pages that have no rail slot. */
export const TOOLS: Tool[] = [...RAIL_INDEX, ...OFF_RAIL_TOOLS];

/** Score a haystack. Prefix beats a word prefix beats a substring. Miss is -1. */
function hitScore(haystack: string, query: string): number {
  const h = haystack.toLowerCase();
  if (h.startsWith(query)) return 0;
  if (h.split(/[^a-z0-9]+/).some((word) => word.startsWith(query))) return 1;
  return h.includes(query) ? 2 : -1;
}

/**
 * Tool rows for `query`, the best match first: a hit in the name comes before each hit in the other words, so `edit`
 * finds Edit before the tools of its category. Empty query keeps catalog order.
 */
export function filterTools(query: string, tools: readonly Tool[] = TOOLS): Tool[] {
  const rows = tools.slice();
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  const best = (parts: string[]) => Math.min(...parts.map((part) => hitScore(part, q)).filter((n) => n >= 0), 99);
  return rows
    .map((tool, index) => ({ tool, index, score: Math.min(best([tool.title]), 3 + best([tool.blurb, tool.category, tool.page])) }))
    .filter((row) => row.score < 99)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((row) => row.tool);
}

const PAGE_IDS: readonly PageId[] = [
  "home", "explore", "image", "adapts", "video", "speak", "upscale", "edit", "canvas", "shows",
  "library", "assets", "agent", "space", "collab", "skills", "find", "cost", "keys", "settings",
  "agents", "appearance", "phone",
  "account", // Credits, a host page (COREPRODUC-747)
];

/**
 * The page a URL names: `#video` first, then `?page=video`; "" when it names none. Bug fixed (first
 * occurrence, 2026-11-13 production crawl, COREPRODUC-642): the page lived only in React state, so a
 * reload, a link and Back all opened Image.
 */
export function pageFromUrl(search: string, hash: string): PageId | "" {
  let named = hash.replace(/^#/, "");
  try {
    named = decodeURIComponent(named);
  } catch {
    named = ""; // a malformed hash (`#%`) names no page
  }
  // `#shows/lamp-oil-b1b8cc8b/cut/e01`: the first part names the page, the rest a place in it (COREPRODUC-698).
  const want = named.split("/")[0] || new URLSearchParams(search).get("page") || "";
  return (PAGE_IDS as readonly string[]).includes(want) ? (want as PageId) : "";
}

/** Session key of the Image and Video form draft (prompt, model picks, frames). */
export const DRAFT_STORAGE_KEY = "vinci-draft-v1";

export function parseCollapsed(raw: string | null | undefined): boolean {
  return raw === "1" || raw === "true";
}

/** Pages the rail opens (groups, flyout features, and the Settings sections behind the gear). */
export function railPageIds(): PageId[] {
  const ids: PageId[] = [];
  const push = (id: PageId) => {
    if (!ids.includes(id)) ids.push(id);
  };
  for (const group of RAIL_GROUPS) for (const item of group.items) push(item.id);
  for (const kind of ["image", "video"] as const) for (const row of FLYOUT_FEATURES[kind]) push(row.id);
  for (const row of SETTINGS_SECTIONS) push(row.id);
  return ids;
}

/** Visible label for a command asset row. The id and uri stay searchable, not shown. */
function assetLabel(asset: CommandAsset): string {
  const kind = (asset.kind || asset.mime?.split("/")[0] || "file").toLowerCase();
  if (kind === "image") return "Image";
  if (kind === "video") return "Video";
  if (kind === "audio") return "Audio";
  return "File";
}

/**
 * Ctrl+K rows. Empty query lists tools and, when passed, the flyout models.
 * A typed query also matches assets and projects (templates / collab sessions).
 */
export function commandSearch(
  query: string,
  extras: {
    assets?: readonly CommandAsset[];
    projects?: readonly CommandProject[];
    /** Same model rows the Image and Video flyouts show. */
    models?: readonly CommandModel[];
  } = {},
  tools: readonly Tool[] = TOOLS,
): CommandHit[] {
  const q = query.trim().toLowerCase();
  const toolHits: CommandHit[] = filterTools(query, tools).map((tool) => ({
    kind: "tool" as const,
    id: tool.id,
    title: tool.title,
    blurb: tool.blurb,
    page: tool.page,
  }));
  const modelHits: CommandHit[] = (extras.models || [])
    .map((model, index) => {
      const blurb = model.blurb || "model";
      const score = q
        ? Math.min(...[model.id, model.title, blurb, model.flyout].map((part) => hitScore(part, q)).filter((n) => n >= 0), 99)
        : 0;
      return { model, index, score, blurb };
    })
    .filter((row) => row.score < 99)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((row) => ({
      kind: "model" as const,
      id: row.model.id,
      title: row.model.title,
      blurb: row.blurb,
      page: row.model.page,
      flyout: row.model.flyout,
    }));
  if (!q) return [...toolHits, ...modelHits];
  const assetHits: CommandHit[] = (extras.assets || [])
    .map((asset, index) => {
      const score = Math.min(
        ...[asset.id, asset.uri, asset.kind, asset.mime]
          .filter((part): part is string => typeof part === "string")
          .map((part) => hitScore(part, q))
          .filter((n) => n >= 0),
        99,
      );
      return { asset, index, score };
    })
    .filter((row) => row.score < 99)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((row) => ({
      kind: "asset" as const,
      id: row.asset.id,
      title: assetLabel(row.asset),
      blurb: "In your library",
      page: "assets" as PageId,
    }));
  const projectHits: CommandHit[] = (extras.projects || [])
    .map((project, index) => {
      const blurb = project.blurb || "project";
      const score = Math.min(
        ...[project.title, blurb, project.id].map((part) => hitScore(part, q)).filter((n) => n >= 0),
        99,
      );
      return { project, index, score, blurb };
    })
    .filter((row) => row.score < 99)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((row) => ({
      kind: "project" as const,
      id: row.project.id,
      title: row.project.title,
      blurb: row.blurb,
      page: row.project.page,
    }));
  return [...toolHits, ...modelHits, ...assetHits, ...projectHits];
}

/** Wrap the highlighted command row. */
export function moveCommandIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

export function pickCommandHit(hits: readonly CommandHit[], index: number): CommandHit | null {
  if (!hits.length) return null;
  return hits[moveCommandIndex(index, 0, hits.length)] || null;
}

/** True when this key opens the Magnific command box. */
export function isCommandHotkey(ev: { key: string; metaKey?: boolean; ctrlKey?: boolean }): boolean {
  return (Boolean(ev.metaKey) || Boolean(ev.ctrlKey)) && ev.key.toLowerCase() === "k";
}

/** Union of the index of the search and the Settings sections. Used to prove no page is lost. */
export function reachablePages(tools: readonly Tool[] = TOOLS): PageId[] {
  return [...new Set<PageId>([...tools.map((tool) => tool.page), ...SETTINGS_SECTIONS.map((row) => row.id)])];
}

/** Higgsfield Edit index: upload-first tools only. */
export function editTools(tools: readonly Tool[] = TOOLS): Tool[] {
  return tools.filter((tool) => tool.category === "edit" && tool.id !== "edit");
}
