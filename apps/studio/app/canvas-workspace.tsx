"use client";

// The Canvas workspace: the board, its chrome and the node inspector. StudioClient owns the board state and
// loads this module only when the Canvas page opens (next/dynamic), so Home, Image and Video do not ship the
// canvas UI in their first chunk (COREPRODUC-846).

import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { Asset, Doctor, Model, Run, Template } from "./studio-client";
import { CanvasAddMenu } from "./canvas-add-menu";
import { CanvasEmpty } from "./canvas-empty";
import { CanvasInspector } from "./canvas-inspector";
import { CanvasNodeCard } from "./canvas-node-card";
import { EdgeTools, HistoryPanel, MinimapZoom, PageBar, SelectionBar } from "./canvas-chrome";
import type { ComboModel } from "./model-combo";
import { assetMediaSrc } from "../lib/asset-urls";
import { namesBrand } from "../lib/image-page";
import { DockIcon, DOCK_ICON } from "./ui/icons";
import { plainError } from "./ui/plain-text";
import { isUnpriced, modelsForNodeTypes, money, PRICE_VARIES } from "../lib/model-capabilities";
import type { RunClock } from "../lib/progress";
import type { LibraryItem } from "../lib/library";
import {
  addRef,
  countPatch,
  countValue,
  nextRefRole,
  promptValue,
  typedPrompt,
  REF_LIMIT,
  refsOf,
  removeRef,
  type RefRole,
} from "../lib/canvas-node";
import {
  NODE_W,
  SHORTCUTS,
  NODE_CATALOG,
  addNode as addGraphNode,
  blockedReason,
  connect,
  curve,
  defaultsFor,
  commonEdgeStyle,
  edgesForStyle,
  GROUP_COLORS,
  groupBounds,
  groupOf,
  freeSpot,
  portY,
  portsFor,
  preview,
  RUN_SCOPES,
  setParams,
  updateGroup,
  updateNode,
  wheelZoomFactor,
  wirePath,
  withKeys,
  zoomAt,
  type AddChipId,
  type AddPick,
  type EdgeStyle,
  type Graph,
  type GraphEdge,
  type GraphHistory,
  type GraphNode,
  type MediaKind,
  type RunScope,
  type ShortcutId,
  type Viewport,
} from "../lib/canvas-graph";
import {
  MINIMAP_H,
  MINIMAP_W,
  minimapWorld,
  renameBoardPage,
  viewportFromMinimap,
  type BoardComment,
  type ProjectFile,
} from "../lib/canvas-board";

const API = "/vinci-api";

/** A video's stored first frame on the hosted Studio (COREPRODUC-801); the local daemon has none. */
const posterUrl = (asset?: Asset) => (asset?.poster_id ? assetMediaSrc(asset.poster_id, API) : undefined);

/** Last run state of one canvas node, shown on its card. */
type NodeRun = { state: "running" | "done" | "cached" | "error"; error?: string; startedAt?: number };

/** Board state and actions StudioClient lends the Canvas workspace. Names match StudioClient's own. */
export type CanvasCtx = {
  view: "canvas" | "timeline";
  showGrid: boolean;
  setShowGrid: Dispatch<SetStateAction<boolean>>;
  setDockMenu: Dispatch<SetStateAction<"zoom" | "more" | null>>;
  dockMenu: "zoom" | "more" | null;
  models: Model[];
  templates: Template[];
  assets: Asset[];
  doctor: Doctor;
  setGraphHistory: Dispatch<SetStateAction<GraphHistory>>;
  graphHistory: GraphHistory;
  graph: Graph;
  setGraph: (next: Graph | ((g: Graph) => Graph)) => void;
  setSelectedEdge: Dispatch<SetStateAction<GraphEdge | null>>;
  selectedEdge: GraphEdge | null;
  viewport: Viewport;
  setViewport: Dispatch<SetStateAction<Viewport>>;
  canvasTool: "select" | "pan" | "note" | "comment";
  setCanvasTool: Dispatch<SetStateAction<"select" | "pan" | "note" | "comment">>;
  runScope: RunScope;
  setRunScope: Dispatch<SetStateAction<RunScope>>;
  project: ProjectFile;
  setProject: Dispatch<SetStateAction<ProjectFile>>;
  setComments: Dispatch<SetStateAction<BoardComment[]>>;
  comments: BoardComment[];
  setEditingComment: Dispatch<SetStateAction<string | null>>;
  editingComment: string | null;
  historyOpen: boolean;
  setHistoryOpen: Dispatch<SetStateAction<boolean>>;
  setMenuEpoch: Dispatch<SetStateAction<number>>;
  menuEpoch: number;
  panning: boolean;
  setPanning: Dispatch<SetStateAction<boolean>>;
  sheetOpen: boolean;
  setSheetOpen: Dispatch<SetStateAction<boolean>>;
  addMenu: { x: number; y: number; from?: string; kind?: MediaKind | null } | null;
  addChip: AddChipId | null;
  setAddChip: Dispatch<SetStateAction<AddChipId | null>>;
  addQuery: string;
  setAddQuery: Dispatch<SetStateAction<string>>;
  addIndex: number;
  setAddIndex: Dispatch<SetStateAction<number>>;
  promptBaseRef: RefObject<Graph | null>;
  settleOnUnmount: (el: HTMLTextAreaElement | null) => void;
  boardRef: RefObject<HTMLDivElement | null>;
  spaceRef: RefObject<boolean>;
  panRef: RefObject<{ x: number; y: number; vx: number; vy: number } | null>;
  gesturePointerRef: RefObject<number | null>;
  setSelection: Dispatch<SetStateAction<string[]>>;
  selection: string[];
  selectedNode: string | null;
  setSelectedNode: (id: string | null) => void;
  marquee: { x: number; y: number; w: number; h: number } | null;
  marqueeRef: RefObject<{ x: number; y: number; add: boolean } | null>;
  setCtxMenu: Dispatch<SetStateAction<{ x: number; y: number } | null>>;
  ctxMenu: { x: number; y: number } | null;
  renamingGroup: string | null;
  setRenamingGroup: Dispatch<SetStateAction<string | null>>;
  nodeRuns: Record<string, NodeRun>;
  inspectorOpen: boolean;
  setInspectorOpen: Dispatch<SetStateAction<boolean>>;
  nodeRefInput: RefObject<HTMLInputElement | null>;
  nodeRefRole: RefObject<RefRole>;
  nodeRefTarget: RefObject<string | null>;
  graphEpochRef: RefObject<number>;
  setLog: Dispatch<SetStateAction<string>>;
  busy: boolean;
  tlStatus: string;
  tlMedia: { src: string; video: boolean } | null;
  mentionItems: LibraryItem[];
  linkFrom: string | null;
  setLinkFrom: Dispatch<SetStateAction<string | null>>;
  linkFromRef: RefObject<string | null>;
  connected: string[];
  statusSuffix: (row: Model) => string;
  nodeClock: (n: GraphNode) => RunClock | null;
  projectRuns: Run[];
  nodeState: (id: string) => NodeRun;
  applyLibraryMention: (nodeId: string, item: LibraryItem) => void;
  stepHistory: (dir: "undo" | "redo") => void;
  boardSize: () => { w: number; h: number };
  zoomBy: (factor: number) => void;
  runShortcut: (id: ShortcutId) => void;
  groupSelection: () => void;
  ungroupSelection: () => void;
  showPage: (id: string) => void;
  createPage: () => void;
  deletePage: (id: string) => void;
  scopeCost: (scope: RunScope, ids: string[]) => { nodes: number; text: string };
  scopeBlocker: (scope: RunScope, ids: string[]) => string | null;
  runScoped: (scope: RunScope) => void;
  applyEdgeStyle: (style: EdgeStyle) => void;
  instanceSelection: () => void;
  selectionAnchor: () => { x: number; y: number; below: boolean } | null;
  gestureTaken: (pointerId: number) => boolean;
  startDrag: (ev: { clientX: number; clientY: number; pointerId: number }, ids: string[], click: string[]) => void;
  openCtxMenu: (ev: { clientX: number; clientY: number; preventDefault: () => void }) => void;
  deleteSelection: () => void;
  ingest: (file: File) => Promise<Asset>;
  /** Upload a file into Media node `id` (its asset, mime and kind). */
  fillMedia: (id: string, file: File, done?: string) => void;
  nodeDigest: (id: string) => string | null;
  framePills: (n: GraphNode) => {
    aspects: string[];
    resolutions: string[];
    durations: string[];
    aspect: string;
    resolution: string;
    duration: string;
  };
  nodeModelId: (n: GraphNode) => string;
  runCost: (ids: string[], pinned?: Set<string>, solo?: boolean) => { nodes: number; text: string };
  runLabel: (ids: string[], pinned?: Set<string>) => string;
  runNodes: (ids: string[], solo?: boolean) => void;
  buildNode: (capability: string, x: number, y: number, modelId?: string) => GraphNode;
  pageInputFlags: () => Record<string, boolean>;
  runBlocker: (ids: Iterable<string>, solo?: boolean) => string | null;
  applyAddPick: (pick: AddPick, from?: string) => void;
  addNode: (capability: string) => void;
  openAddMenu: (from?: string) => void;
  closeAddMenu: () => void;
  playTimeline: () => Promise<void>;
  nodeModels: (capability: string) => Model[];
  providerName: (id: string) => string;
  canAdd?: (cap: string) => boolean;
  settlePrompt: () => void;
  rankSurface: (surface: "canvas", rows: Model[], connected: string[], doctor: Doctor) => Model[];
};

/**
 * Build the rows of a model combobox. A row shows its provider's name and its price, or "price varies"
 * for an unpriced model.
 *
 * Args:
 *   rows: Catalog rows for the node's capability.
 *   suffix: Status text added at the end of each label.
 *   name: Provider id to the name people see ("mcp_higgsfield" to "Higgsfield").
 * Returns:
 *   One combobox row per model.
 */
function comboModels(rows: Model[], suffix: (row: Model) => string, name: (provider: string) => string): ComboModel[] {
  return rows.map((row) => {
    const price = ` · ${isUnpriced(row) ? PRICE_VARIES : money(row.pricing?.amount, row.pricing?.currency)}`;
    // A host row on the person's own key names that provider ("Wavespeed"), not the host; a name that
    // already says its source ("Vinci Video", "Higgsfield Soul") gets no second one (COREPRODUC-749).
    const source = name(row.own_key || row.provider);
    const label = `${row.display_name}${namesBrand(row.display_name, source) ? "" : ` · ${source}`}${price}${suffix(row)}`;
    return { id: row.id, display_name: row.display_name, provider: row.provider, label };
  });
}

/**
 * The Canvas page: board, wires, nodes, chrome (page bar, minimap, history) and the timeline view.
 *
 * Args:
 *   c: StudioClient's board state and actions.
 * Returns:
 *   The `.stage` element StudioClient shows as the Canvas page.
 */
export function CanvasWorkspace({ c }: { c: CanvasCtx }) {
  const {
    view, showGrid, setShowGrid, setDockMenu, dockMenu, models, templates, assets, doctor, setGraphHistory,
    graphHistory, graph, setGraph, setSelectedEdge, selectedEdge, viewport, setViewport, canvasTool,
    setCanvasTool, runScope, setRunScope, project, setProject, setComments, comments, setEditingComment,
    editingComment, historyOpen, setHistoryOpen, setMenuEpoch, menuEpoch, panning, setPanning, sheetOpen,
    setSheetOpen, addMenu, addChip, setAddChip, addQuery, setAddQuery, addIndex, setAddIndex, promptBaseRef,
    settleOnUnmount, boardRef, spaceRef, panRef, gesturePointerRef, setSelection, selection, selectedNode,
    setSelectedNode, marquee, marqueeRef, setCtxMenu, ctxMenu, renamingGroup, setRenamingGroup, nodeRuns,
    inspectorOpen, setInspectorOpen, nodeRefInput, nodeRefRole, nodeRefTarget, setLog, busy, tlStatus,
    tlMedia, mentionItems, linkFrom, setLinkFrom, linkFromRef, connected, statusSuffix, nodeClock,
    projectRuns, nodeState, applyLibraryMention, stepHistory, boardSize, zoomBy, runShortcut, groupSelection,
    ungroupSelection, showPage, createPage, deletePage, scopeCost, scopeBlocker, runScoped, applyEdgeStyle,
    instanceSelection, selectionAnchor, gestureTaken, startDrag, openCtxMenu, deleteSelection, ingest,
    fillMedia, nodeDigest, framePills, nodeModelId, runCost, runLabel, runNodes, buildNode, pageInputFlags, runBlocker,
    applyAddPick, addNode, openAddMenu, closeAddMenu, playTimeline, nodeModels, providerName, canAdd,
    settlePrompt, rankSurface,
  } = c;

  // Wheel pans; pinch or ⌘/Ctrl+wheel zooms around the cursor. Non-passive so the page does not scroll.
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    function onWheel(ev: WheelEvent) {
      const zoom = ev.ctrlKey || ev.metaKey;
      // A list or text box on the board that can scroll takes a plain wheel itself. Bug fixed (first
      // occurrence 2026-11-14, production Canvas crawl): the wheel panned the board under an open node
      // model picker, so its last models could not be reached, and a long prompt could not scroll.
      // Only a box that scrolls on the wheel's axis counts (PR-Agent review of #605); at its end it keeps
      // the wheel too, so neither the board nor the page moves under it.
      const vertical = Math.abs(ev.deltaY) >= Math.abs(ev.deltaX);
      for (let at = ev.target as HTMLElement | null; !zoom && at && at !== el; at = at.parentElement) {
        const room = vertical ? at.scrollHeight - at.clientHeight : at.scrollWidth - at.clientWidth;
        const style = getComputedStyle(at);
        if (room <= 0 || !/auto|scroll/.test(vertical ? style.overflowY : style.overflowX)) continue;
        const pos = vertical ? at.scrollTop : at.scrollLeft;
        const delta = vertical ? ev.deltaY : ev.deltaX;
        if ((delta > 0 && pos >= room - 1) || (delta < 0 && pos <= 0)) ev.preventDefault();
        return;
      }
      ev.preventDefault();
      const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
      if (zoom) {
        const factor = wheelZoomFactor(ev.deltaY, ev.deltaMode, ev.ctrlKey);
        setViewport((v) => zoomAt(v, v.zoom * factor, ev.clientX - r.left, ev.clientY - r.top));
      } else {
        // Some mice report notches in lines (deltaMode 1) or pages (2); pan in pixels.
        const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? r.height : 1;
        setViewport((v) => ({ ...v, x: v.x - ev.deltaX * unit, y: v.y - ev.deltaY * unit }));
      }
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // The board mounts with this component, after the project loads, so it is there now (CodeRabbit on #688).
  }, [view]);

  const pageHas = pageInputFlags();
  return (
      <div className="stage">
        <main
          className={"board" + (showGrid ? "" : " no-grid")}
          style={
            view === "canvas"
              ? {
                  backgroundPosition: `${viewport.x}px ${viewport.y}px`,
                  backgroundSize: `${20 * viewport.zoom}px ${20 * viewport.zoom}px`,
                }
              : undefined
          }
        >
          {graph.nodes.length === 0 && view === "canvas" ? (
            <CanvasEmpty
              onPick={(cap) => addNode(cap)}
              canAdd={canAdd}
            />
          ) : null}
          {view === "canvas" ? (
            <div
              ref={boardRef}
              className={"graph" + (canvasTool === "pan" ? " pan" : "") + (panning ? " panning" : "") + (canvasTool === "note" || canvasTool === "comment" ? " place" : "")}
              onPointerDown={(ev) => {
                if (canvasTool === "pan" || spaceRef.current || ev.button === 1) {
                  ev.preventDefault();
                  if (gestureTaken(ev.pointerId)) return;
                  gesturePointerRef.current = ev.pointerId;
                  panRef.current = { x: ev.clientX, y: ev.clientY, vx: viewport.x, vy: viewport.y };
                  setPanning(true);
                  return;
                }
                setCtxMenu(null);
                setDockMenu(null);
                setMenuEpoch((n) => n + 1);
                if ((canvasTool === "comment" || canvasTool === "note") && ev.target === ev.currentTarget && ev.button === 0) {
                  const rect = ev.currentTarget.getBoundingClientRect();
                  const gx = (ev.clientX - rect.left - viewport.x) / viewport.zoom;
                  const gy = (ev.clientY - rect.top - viewport.y) / viewport.zoom;
                  if (canvasTool === "comment") {
                    const id = "c-" + Math.random().toString(16).slice(2, 6);
                    setComments((list) => [...list, { id, x: gx, y: gy, text: "" }]);
                    setEditingComment(id);
                  } else {
                    const at = freeSpot(graph, gx, gy);
                    const note = buildNode("note", at.x, at.y);
                    setGraph((g) => addGraphNode(g, note));
                    setSelectedNode(note.id);
                  }
                  return;
                }
                if (ev.target !== ev.currentTarget || ev.button !== 0) return;
                if (gestureTaken(ev.pointerId)) return;
                const r = ev.currentTarget.getBoundingClientRect();
                gesturePointerRef.current = ev.pointerId;
                marqueeRef.current = { x: ev.clientX - r.left, y: ev.clientY - r.top, add: ev.shiftKey };
                if (!ev.shiftKey) setSelection([]);
                setSelectedEdge(null);
                if (addMenu) closeAddMenu();
              }}
              onContextMenu={(ev) => {
                if (ev.target === ev.currentTarget) openCtxMenu(ev);
              }}
            >
              <div
                className="graph-layer"
                style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})` }}
              >
                {(graph.groups || []).map((grp) => {
                  const b = groupBounds(graph, grp);
                  if (!b) return null;
                  const active = groupOf(graph, selection)?.id === grp.id;
                  return (
                    <div
                      key={grp.id}
                      className={"group-frame c-" + grp.color + (active ? " on" : "")}
                      data-group={grp.id}
                      style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
                      onPointerDown={(ev) => {
                        if (canvasTool === "pan" || spaceRef.current || ev.button !== 0) return;
                        if (gestureTaken(ev.pointerId)) return;
                        ev.stopPropagation();
                        setCtxMenu(null);
                        setSelection(grp.nodeIds);
                        setSelectedEdge(null);
                        startDrag(ev, grp.nodeIds, grp.nodeIds);
                      }}
                      onContextMenu={(ev) => {
                        setSelection(grp.nodeIds);
                        setSelectedEdge(null);
                        openCtxMenu(ev);
                      }}
                    >
                      <div className="group-head">
                        {renamingGroup === grp.id ? (
                          <input
                            autoFocus
                            aria-label="Group name"
                            defaultValue={grp.name}
                            onPointerDown={(ev) => ev.stopPropagation()}
                            onKeyDown={(ev) => {
                              if (ev.key === "Enter") (ev.target as HTMLInputElement).blur();
                              if (ev.key === "Escape") setRenamingGroup(null);
                            }}
                            onBlur={(ev) => {
                              const name = ev.target.value.trim();
                              if (renamingGroup === grp.id && name && name !== grp.name) {
                                setGraph((g) => updateGroup(g, grp.id, { name }));
                              }
                              setRenamingGroup(null);
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="group-name"
                            title="Double-click or press Enter to rename"
                            onFocus={() => {
                              // Tabbing to a frame selects it, which also shows its colour and Ungroup tools.
                              setSelection(grp.nodeIds);
                              setSelectedEdge(null);
                            }}
                            onDoubleClick={() => setRenamingGroup(grp.id)}
                            onKeyDown={(ev) => {
                              if (ev.key !== "Enter" && ev.key !== " ") return;
                              ev.preventDefault();
                              setRenamingGroup(grp.id);
                            }}
                          >
                            {grp.name}
                          </button>
                        )}
                        {active ? (
                          <span className="group-tools" onPointerDown={(ev) => ev.stopPropagation()}>
                            {GROUP_COLORS.map((c) => (
                              <button
                                key={c}
                                type="button"
                                className={"swatch c-" + c + (grp.color === c ? " on" : "")}
                                aria-label={`Colour ${c}`}
                                onClick={() => setGraph((g) => updateGroup(g, grp.id, { color: c }))}
                              />
                            ))}
                            <span className="group-cost">{runCost(grp.nodeIds).text}</span>
                            <button type="button" className="ghost" title={runLabel(grp.nodeIds)} onClick={() => runNodes(grp.nodeIds)}>
                              Run
                            </button>
                            <button type="button" className="ghost" title={withKeys("ungroup")} onClick={ungroupSelection}>
                              Ungroup
                            </button>
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                <svg className="wires" aria-hidden="true">
                  {graph.edges.map((e) => {
                    const a = graph.nodes.find((n) => n.id === e.src);
                    const b = graph.nodes.find((n) => n.id === e.dst);
                    if (!a || !b) return null;
                    const d = wirePath(a, b, e.input_key, e.style);
                    const on = selectedEdge?.src === e.src && selectedEdge?.dst === e.dst;
                    return (
                      <g key={e.src + "->" + e.dst}>
                        <path className={"wire" + (on ? " on" : "")} d={d} />
                        <path
                          className="wire-hit"
                          d={d}
                          data-edge={e.src + "->" + e.dst}
                          onPointerDown={(ev) => {
                            if (canvasTool === "pan" || spaceRef.current || ev.button === 1) return;
                            ev.stopPropagation();
                            setSelectedEdge(e);
                            setSelectedNode(null);
                          }}
                        />
                      </g>
                    );
                  })}
                  {addMenu?.from
                    ? (() => {
                        const src = graph.nodes.find((n) => n.id === addMenu.from);
                        if (!src) return null;
                        const x1 = (src.x || 0) + NODE_W;
                        const y1 = (src.y || 0) + portY(0);
                        const g = (sx: number, sy: number) => [(sx - viewport.x) / viewport.zoom, (sy - viewport.y) / viewport.zoom];
                        const [tx, ty] = g(addMenu.x, addMenu.y + 22);
                        if (tx > x1) return <path className="wire ghost" d={curve(x1, y1, tx, ty)} />;
                        // Menu opened under the node: leave the port rightwards, drop into the menu's top edge.
                        const [bx, by] = g(addMenu.x + 290, addMenu.y);
                        return <path className="wire ghost" d={curve(x1, y1, bx, by)} />;
                      })()
                    : null}
                </svg>
                {graph.nodes.map((n) => {
                  const digest = nodeDigest(n.id);
                  const cap = n.capability || n.type;
                  const asset = assets.find((a) => a.id === digest);
                  const named = String(n.params?.label || ""); // the name that an agent gave the card (olf_app.py)
                  const label = named || NODE_CATALOG.find((row) => row.capability === n.capability)?.label || cap;
                  const needs = n.type === "generate" ? blockedReason(n, pageHas) : null;
                  return (
                    <div
                      key={n.id}
                      data-id={n.id}
                      className={"node" + (selection.includes(n.id) ? " on" : "") + (nodeRuns[n.id] ? " run-" + nodeRuns[n.id].state : "") + (n.instanceOf ? " is-instance" : "")}
                      style={{ left: n.x ?? 0, top: n.y ?? 0 }}
                      onPointerDown={(ev) => {
                        if ((ev.target as HTMLElement).closest(".port, .node-ui")) return;
                        if (canvasTool === "pan" || spaceRef.current || ev.button !== 0) return;
                        ev.stopPropagation();
                        setCtxMenu(null);
                        if (ev.shiftKey) {
                          setSelection((sel) => (sel.includes(n.id) ? sel.filter((id) => id !== n.id) : [...sel, n.id]));
                          setSelectedEdge(null);
                          return;
                        }
                        if (gestureTaken(ev.pointerId)) return;
                        const ids = selection.includes(n.id) && selection.length > 1 ? selection : [n.id];
                        startDrag(ev, ids, [n.id]);
                      }}
                      onContextMenu={(ev) => {
                        ev.stopPropagation();
                        if (!selection.includes(n.id)) setSelectedNode(n.id);
                        setSelectedEdge(null);
                        openCtxMenu(ev);
                      }}
                    >
                      {n.instanceOf ? <span className="node-instance">Instance</span> : null}
                      {portsFor(n).inputs.map((port, i) => (
                        <button
                          type="button"
                          key={port.key}
                          className={"port in kind-" + port.kind}
                          data-port="in"
                          data-id={n.id}
                          data-key={port.key}
                          data-kind={port.kind}
                          style={{ top: portY(i) - 5 }}
                          title={`${port.kind} in`}
                          aria-label={`${port.kind} input`}
                          onPointerDown={(ev) => ev.stopPropagation()}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            const from = linkFromRef.current;
                            if (!from) return;
                            closeAddMenu();
                            const wired = connect(graph, from, n.id, port.key, project.edgeStyle);
                            if (!wired.ok) {
                              setLog(wired.error);
                              return;
                            }
                            setGraph(wired.graph);
                            setLog("Connected.");
                          }}
                        />
                      ))}
                      {portsFor(n).output ? (
                        <button
                          type="button"
                          className={"port out kind-" + portsFor(n).output + (linkFrom === n.id ? " on" : "")}
                          data-port="out"
                          data-id={n.id}
                          data-kind={portsFor(n).output || ""}
                          style={{ top: portY(0) - 5 }}
                          title={`${portsFor(n).output} out. Click to add the next step.`}
                          aria-label={`${portsFor(n).output} output`}
                          onPointerDown={(ev) => ev.stopPropagation()}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            linkFromRef.current = n.id;
                            setLinkFrom(n.id);
                            openAddMenu(n.id);
                            setLog(`Pick a step that takes ${portsFor(n).output}, or click an input.`);
                          }}
                        />
                      ) : null}
                      {(() => {
                        const modelRows = comboModels(nodeModels(n.capability || "t2i"), statusSuffix, providerName);
                        const runText = runCost([n.id]).text;
                        const runBlock = n.type === "generate" ? runBlocker([n.id]) : null;
                        return (
                          <CanvasNodeCard
                            node={n}
                            label={label}
                            subtitle={named ? String(n.params?.prompt || "") : NODE_CATALOG.find((row) => row.capability === n.capability)?.blurb}
                            placeholder={defaultsFor(n.capability).placeholder}
                            showPrompt={defaultsFor(n.capability).prompt !== "none"}
                            prompt={promptValue(n.params)}
                            digest={digest}
                            thumbSrc={digest ? assetMediaSrc(digest, API) : undefined}
                            video={Boolean(asset?.mime?.startsWith("video/"))}
                            poster={posterUrl(asset)}
                            runState={nodeState(n.id)}
                            clock={nodeClock(n)}
                            needs={needs}
                            models={modelRows}
                            modelId={nodeModelId(n)}
                            {...framePills(n)}
                            count={countValue(n.params)}
                            costText={runText}
                            runDisabled={Boolean(runBlock) || busy}
                            runTitle={runBlock || `Run · ${runText || "cost unknown"}`}
                            inspectorOpen={inspectorOpen && selectedNode === n.id}
                            refCount={refsOf(n.params).length}
                            promptRef={selectedNode === n.id ? settleOnUnmount : undefined}
                            onPromptFocus={() => {
                              promptBaseRef.current = graph;
                            }}
                            onPromptChange={(text) => {
                              setGraphHistory((h) => preview(h, setParams(h.present, n.id, { prompt: typedPrompt(n.params, text) })));
                            }}
                            onPromptBlur={settlePrompt}
                            onCount={(value) => setGraph((g) => setParams(g, n.id, countPatch(value)))}
                            onAspect={(v) => setGraph((g) => setParams(g, n.id, { aspect_ratio: v }))}
                            onResolution={(v) => setGraph((g) => setParams(g, n.id, { resolution: v }))}
                            onDuration={(v) => setGraph((g) => setParams(g, n.id, { duration: Number(v) }))}
                            onModel={(value) => setGraph((g) => updateNode(g, n.id, { model_id: value || undefined }))}
                            onGear={() => {
                              if (inspectorOpen && selectedNode === n.id) {
                                setInspectorOpen(false);
                                return;
                              }
                              setSelectedNode(n.id);
                              setSelectedEdge(null);
                              setInspectorOpen(true);
                            }}
                            onRun={() => runNodes([n.id])}
                            library={mentionItems}
                            onMention={(item) => applyLibraryMention(n.id, item)}
                            onAddReference={() => {
                              if (refsOf(n.params).length >= REF_LIMIT) return;
                              nodeRefTarget.current = n.id;
                              nodeRefRole.current = nextRefRole(refsOf(n.params));
                              nodeRefInput.current?.click();
                            }}
                            onUpload={n.capability === "media" ? (file) => fillMedia(n.id, file) : undefined}
                          />
                        );
                      })()}
                    </div>
                  );
                })}
                {comments.map((comment) => (
                  <div
                    key={comment.id}
                    className="board-comment node-ui"
                    data-testid="board-comment"
                    style={{ left: comment.x, top: comment.y }}
                    onPointerDown={(ev) => ev.stopPropagation()}
                  >
                    <button type="button" className="icon-round on" aria-label="Edit comment" onClick={() => setEditingComment(comment.id)}>
                      C
                    </button>
                    {editingComment === comment.id || !comment.text ? (
                      <textarea
                        autoFocus
                        aria-label="Comment text"
                        value={comment.text}
                        onChange={(ev) => setComments((list) => list.map((row) => (row.id === comment.id ? { ...row, text: ev.target.value } : row)))}
                        onBlur={() => {
                          if (comment.text.trim()) setEditingComment(null);
                        }}
                      />
                    ) : (
                      <p>{comment.text}</p>
                    )}
                    <button
                      type="button"
                      className="icon-round"
                      aria-label="Delete comment"
                      onClick={() => setComments((list) => list.filter((row) => row.id !== comment.id))}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <div className={"results" + (view === "canvas" ? "" : " hidden")} id="results">
                {graph.nodes.map((n) => {
                  const digest = nodeDigest(n.id);
                  if (!digest) return null;
                  const asset = assets.find((a) => a.id === digest);
                  return (
                    <button
                      key={n.id}
                      className="shot"
                      type="button"
                      onClick={() => {
                        setSelectedNode(n.id);
                        setSelectedEdge(null);
                      }}
                    >
                      <span className="muted">{n.id}</span>
                      <span className="frame">
                        {asset?.mime?.startsWith("video/") ? (
                          <video src={assetMediaSrc(digest, API)} poster={posterUrl(asset)} muted />
                        ) : (
                          <img alt="" src={assetMediaSrc(digest, API)} />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
              {(() => {
                const anchor = selectionAnchor();
                if (!anchor) return null;
                const rows = RUN_SCOPES.map((row) => ({ ...row, cost: scopeCost(row.id, selection).text }));
                const pairs = edgesForStyle(graph, selection, selectedEdge);
                const blocker = selection.length ? scopeBlocker(runScope, selection) : null;
                return (
                  <SelectionBar
                    epoch={menuEpoch}
                    x={anchor.x}
                    y={anchor.y}
                    below={anchor.below}
                    scope={runScope}
                    scopes={rows}
                    cost={rows.find((row) => row.id === runScope)?.cost || "$0"}
                    edgeStyle={commonEdgeStyle(graph, pairs) || project.edgeStyle}
                    runDisabled={Boolean(blocker) || busy || !selection.length}
                    runTitle={blocker || rows.find((row) => row.id === runScope)?.cost || "Run"}
                    showRun={selection.length > 0}
                    canDuplicate={selection.length > 0}
                    canInstance={selection.length > 0}
                    canDelete={selection.length > 0 || Boolean(selectedEdge)}
                    canGroup={selection.length > 1}
                    canUngroup={(graph.groups || []).some((grp) => grp.nodeIds.some((id) => selection.includes(id)))}
                    onRun={() => runScoped(runScope)}
                    onScope={setRunScope}
                    onEdgeStyle={applyEdgeStyle}
                    onDuplicate={() => runShortcut("duplicate")}
                    onInstance={instanceSelection}
                    onDelete={deleteSelection}
                    onGroup={groupSelection}
                    onUngroup={ungroupSelection}
                  />
                );
              })()}
              <EdgeTools
                tool={canvasTool}
                canUndo={graphHistory.past.length > 0}
                canRedo={graphHistory.future.length > 0}
                historyOpen={historyOpen}
                addTitle={withKeys("addNode")}
                selectTitle={withKeys("selectMode")}
                panTitle={withKeys("panMode")}
                commentTitle={withKeys("comment")}
                undoTitle={withKeys("undo")}
                redoTitle={withKeys("redo")}
                onAdd={() => openAddMenu()}
                onSelect={() => setCanvasTool("select")}
                onPan={() => setCanvasTool("pan")}
                onNote={() => setCanvasTool((tool) => (tool === "note" ? "select" : "note"))}
                onComment={() => runShortcut("comment")}
                onUndo={() => stepHistory("undo")}
                onRedo={() => stepHistory("redo")}
                onHistory={() => setHistoryOpen((open) => !open)}
              />
              <PageBar
                pages={project.pages}
                active={project.active}
                onOpen={showPage}
                onAdd={createPage}
                onRemove={deletePage}
                onRename={(id, name) => setProject((current) => renameBoardPage(current, id, name))}
              />
              <MinimapZoom
                epoch={menuEpoch}
                nodes={graph.nodes}
                view={viewport}
                boardW={boardSize().w}
                boardH={boardSize().h}
                onPan={(mx, my) => {
                  const { w, h } = boardSize();
                  const world = minimapWorld(graph.nodes, viewport, w, h);
                  setViewport(viewportFromMinimap(world, MINIMAP_W, MINIMAP_H, mx, my, w, h, viewport.zoom));
                }}
                onZoomIn={() => zoomBy(1.2)}
                onZoomOut={() => zoomBy(1 / 1.2)}
                onFit={() => runShortcut("fit")}
                onFitSelection={() => runShortcut("fitSelection")}
                onReset={() => runShortcut("resetView")}
              />
              <HistoryPanel open={historyOpen} runs={projectRuns} money={money} onClose={() => setHistoryOpen(false)} />
            </div>
          ) : (
            <>
              <div className="tl-bar">
                <span className="muted" id="tl-status">{tlStatus}</span>
                <button className="ghost" type="button" id="tl-play" onClick={() => void playTimeline()}>
                  Play timeline
                </button>
              </div>
              <div className="tl-stage" id="tl-stage">
                {tlMedia?.video ? <video src={tlMedia.src} autoPlay muted /> : tlMedia ? <img alt="" src={tlMedia.src} /> : <p className="muted">Nothing to play yet. Press Run, then play.</p>}
              </div>
            </>
          )}
          {view === "canvas" ? (
            <>
              <button
                type="button"
                className={"edge-btn edge-help help" + (sheetOpen ? " on" : "")}
                aria-label="Show shortcuts"
                title={withKeys("help")}
                aria-expanded={sheetOpen}
                onClick={() => setSheetOpen((open) => !open)}
              >
                <DockIcon d={DOCK_ICON.help} />
              </button>
            </>
          ) : null}
          <div className="canvas-bar">
            {view === "canvas" ? (
              <div className="canvas-view" role="toolbar" aria-label="Canvas view">
                <button type="button" className={"dock-btn" + (canvasTool === "select" ? " on" : "")} aria-label="Select" aria-pressed={canvasTool === "select"} title={withKeys("selectMode")} onClick={() => { setCanvasTool("select"); setDockMenu(null); }}>
                  <DockIcon d={DOCK_ICON.select} />
                  <span className="dock-tip">Select <kbd>V</kbd></span>
                </button>
                <button type="button" className={"dock-btn" + (canvasTool === "pan" ? " on" : "")} aria-label="Pan" aria-pressed={canvasTool === "pan"} title={withKeys("panMode")} onClick={() => { setCanvasTool("pan"); setDockMenu(null); }}>
                  <DockIcon d={DOCK_ICON.pan} />
                  <span className="dock-tip">Pan <kbd>H</kbd></span>
                </button>
                <button type="button" className="dock-btn" aria-label="Frame" title={withKeys("group")} disabled={selection.length < 2} onClick={() => { groupSelection(); setDockMenu(null); }}>
                  <DockIcon d={DOCK_ICON.frame} />
                  <span className="dock-tip">Frame <kbd>⌘G</kbd></span>
                </button>
                <button
                  type="button"
                  className="dock-btn"
                  aria-label="Text"
                  title="Edit the selected prompt"
                  onClick={() => {
                    setDockMenu(null);
                    const id = selection[0];
                    const el = id ? document.querySelector(`[data-node-prompt="${id}"]`) : null;
                    if (el instanceof HTMLTextAreaElement) el.focus();
                  }}
                >
                  <DockIcon d={DOCK_ICON.text} />
                  <span className="dock-tip">Text</span>
                </button>
                {/* Pen is a dock slot. It does not change the pointer; Select and Pan still do. */}
                <button type="button" className="dock-btn" aria-label="Pen" title="Pen" onClick={() => setDockMenu(null)}>
                  <DockIcon d={DOCK_ICON.pen} />
                  <span className="dock-tip">Pen</span>
                </button>
                <button type="button" className="dock-btn" aria-label="Grid" aria-pressed={showGrid} title="Dot grid" onClick={() => { setShowGrid((on) => !on); setDockMenu(null); }}>
                  <DockIcon d={DOCK_ICON.grid} />
                  <span className="dock-tip">Grid</span>
                </button>
                <button type="button" className="dock-btn" aria-label="Add node" data-testid="canvas-add" title={withKeys("addNode")} onClick={() => { setDockMenu(null); openAddMenu(); }}>
                  <DockIcon d={DOCK_ICON.add} />
                  <span className="dock-tip">Add <kbd>N</kbd></span>
                </button>
                <span className="dock-slot">
                  <button type="button" className={"dock-btn" + (dockMenu === "zoom" ? " on" : "")} aria-label="Zoom" aria-expanded={dockMenu === "zoom"} title={withKeys("zoomIn")} onClick={() => setDockMenu((m) => (m === "zoom" ? null : "zoom"))}>
                    <DockIcon d={DOCK_ICON.zoom} />
                    <span className="dock-tip">Zoom</span>
                  </button>
                  {dockMenu === "zoom" ? (
                    <div className="dock-pop" role="menu">
                      <button type="button" aria-label="Zoom out" title={withKeys("zoomOut")} onClick={() => zoomBy(1 / 1.2)}>−</button>
                      <button type="button" className="zoom-pct" title={withKeys("resetView")} onClick={() => runShortcut("resetView")}>{Math.round(viewport.zoom * 100)}%</button>
                      <button type="button" aria-label="Zoom in" title={withKeys("zoomIn")} onClick={() => zoomBy(1.2)}>+</button>
                      <button type="button" title={withKeys("fit")} onClick={() => runShortcut("fit")}>Fit</button>
                    </div>
                  ) : null}
                </span>
                <button type="button" className="dock-btn" aria-label="Undo" title={withKeys("undo")} disabled={!graphHistory.past.length} onClick={() => stepHistory("undo")}>
                  <DockIcon d={DOCK_ICON.undo} />
                  <span className="dock-tip">Undo <kbd>⌘Z</kbd></span>
                </button>
                <button type="button" className="dock-btn" aria-label="Redo" title={withKeys("redo")} disabled={!graphHistory.future.length} onClick={() => stepHistory("redo")}>
                  <DockIcon d={DOCK_ICON.redo} />
                  <span className="dock-tip">Redo <kbd>⌘⇧Z</kbd></span>
                </button>
                <span className="dock-slot">
                  <button type="button" className={"dock-btn" + (dockMenu === "more" ? " on" : "")} aria-label="More canvas actions" aria-expanded={dockMenu === "more"} onClick={() => setDockMenu((m) => (m === "more" ? null : "more"))}>
                    <DockIcon d={DOCK_ICON.more} />
                    <span className="dock-tip">More</span>
                  </button>
                  {dockMenu === "more" ? (
                    <div className="dock-pop" role="menu">
                      {selectedEdge || selection.length ? (
                        <button type="button" title={withKeys("delete")} onClick={() => { setDockMenu(null); deleteSelection(); }}>
                          {selectedEdge ? "Delete connection" : selection.length > 1 ? `Delete ${selection.length}` : "Delete"}
                        </button>
                      ) : null}
                      <button type="button" onClick={() => { setDockMenu(null); void playTimeline(); }}>Play timeline</button>
                    </div>
                  ) : null}
                </span>
              </div>
            ) : null}
          </div>
          {addMenu && view === "canvas" ? (
            <CanvasAddMenu
              x={addMenu.x}
              y={addMenu.y}
              query={addQuery}
              index={addIndex}
              chip={addChip}
              takes={addMenu.kind}
              models={rankSurface("canvas", modelsForNodeTypes(connected, models), connected, doctor).map((m) => ({ ...m, provider: providerName(m.provider) }))}
              templates={templates}
              canAdd={canAdd}
              onQuery={setAddQuery}
              onIndex={setAddIndex}
              onChip={setAddChip}
              onPick={(pick) => applyAddPick(pick, addMenu.from)}
              onClose={closeAddMenu}
            />
          ) : null}
          {marquee ? (
            <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />
          ) : null}
          {ctxMenu && view === "canvas"
            ? (() => {
                const inGroup = (graph.groups || []).some((grp) => grp.nodeIds.some((id) => selection.includes(id)));
                const item = (id: ShortcutId, label: string, enabled: boolean) => (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!enabled}
                    onClick={() => {
                      setCtxMenu(null);
                      runShortcut(id);
                    }}
                  >
                    <span>{label}</span>
                    <kbd>{SHORTCUTS.find((row) => row.id === id)?.keys}</kbd>
                  </button>
                );
                return (
                  <div
                    className="ctx-menu"
                    role="menu"
                    style={{ left: ctxMenu.x, top: ctxMenu.y }}
                    onPointerDown={(ev) => ev.stopPropagation()}
                  >
                    {item("addNode", "Add node", true)}
                    {(() => {
                      const soloNode =
                        selection.length === 1
                          ? graph.nodes.find((node) => node.id === selection[0] && node.type === "generate")
                          : undefined;
                      const soloOnlyCost = soloNode ? runCost([soloNode.id], new Set([soloNode.id]), true).text : "";
                      return (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!soloNode || busy}
                          onClick={() => {
                            setCtxMenu(null);
                            if (soloNode) runNodes([soloNode.id], true);
                          }}
                        >
                          <span>Run this node only</span>
                          <kbd>{soloOnlyCost}</kbd>
                        </button>
                      );
                    })()}
                    {item("group", "Group", selection.length > 1)}
                    {item("ungroup", "Ungroup", inGroup)}
                    {item("duplicate", "Duplicate", selection.length > 0)}
                    {item("selectAll", "Select all", graph.nodes.length > 0)}
                    {item("delete", "Delete", selection.length > 0 || Boolean(selectedEdge))}
                  </div>
                );
              })()
            : null}
          {sheetOpen && view === "canvas" ? (
            <div className="shortcut-sheet" role="dialog" aria-label="Keyboard shortcuts">
              {(["Edit", "View"] as const).map((group) => (
                <section key={group}>
                  <p className="eyebrow">{group}</p>
                  {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                    <div className="row" key={s.id}>
                      <span>{s.label}</span>
                      <kbd>{s.keys}</kbd>
                    </div>
                  ))}
                </section>
              ))}
              <p className="muted">Scroll to pan. Pinch or ⌘ + scroll to zoom.</p>
            </div>
          ) : null}
          <input
            ref={nodeRefInput}
            className="hidden"
            type="file"
            accept="image/*,video/*"
            data-testid="node-ref-file"
            onChange={(ev) => {
              const file = ev.target.files?.[0];
              ev.target.value = "";
              const id = nodeRefTarget.current;
              const role = nodeRefRole.current;
              const epoch = c.graphEpochRef.current;
              nodeRefTarget.current = null;
              if (!file || !id) return;
              void ingest(file)
                .then((asset) => {
                  if (c.graphEpochRef.current !== epoch) return; // graph was replaced while uploading
                  setGraph((g) => {
                    const row = g.nodes.find((n) => n.id === id);
                    if (!row || refsOf(row.params).length >= REF_LIMIT) return g;
                    return setParams(g, id, addRef(row.params, role, asset.id));
                  });
                })
                .catch((err) => setLog(plainError(err))); // a refused upload says why
            }}
          />
        </main>
      </div>
  );
}

/**
 * The inspector beside the board for the selected node (prompt, model, frame pills, refs).
 *
 * Args:
 *   c: StudioClient's board state and actions.
 *   node: The selected canvas node.
 * Returns:
 *   The CanvasInspector panel for `node`.
 */
export function CanvasInspectorPanel({ c, node: n }: { c: CanvasCtx; node: GraphNode }) {
  const {
    assets, setGraphHistory, graph, setGraph, promptBaseRef, settleOnUnmount, setInspectorOpen, nodeRefInput,
    nodeRefRole, nodeRefTarget, busy, mentionItems, statusSuffix, applyLibraryMention, framePills,
    nodeModelId, runCost, runNodes, runBlocker, nodeModels, providerName, settlePrompt,
  } = c;
  const modelRows = comboModels(nodeModels(n.capability || "t2i"), statusSuffix, providerName);
  const runText = runCost([n.id]).text;
  const runBlock = n.type === "generate" ? runBlocker([n.id]) : null;
  return (
    <CanvasInspector
      node={n}
      label={NODE_CATALOG.find((row) => row.capability === n.capability)?.label || n.capability || n.id}
      placeholder={defaultsFor(n.capability).placeholder}
      prompt={promptValue(n.params)}
      models={modelRows}
      modelId={nodeModelId(n)}
      {...framePills(n)}
      count={countValue(n.params)}
      costText={runText}
      runDisabled={Boolean(runBlock) || busy}
      runTitle={runBlock || `Run · ${runText || "cost unknown"}`}
      assets={assets}
      apiBase={API}
      promptRef={settleOnUnmount}
      onPromptFocus={() => {
        promptBaseRef.current = graph;
      }}
      onPromptChange={(text) => {
        setGraphHistory((h) => preview(h, setParams(h.present, n.id, { prompt: typedPrompt(n.params, text) })));
      }}
      onPromptBlur={settlePrompt}
      onCount={(value) => setGraph((g) => setParams(g, n.id, countPatch(value)))}
      onAspect={(v) => setGraph((g) => setParams(g, n.id, { aspect_ratio: v }))}
      onResolution={(v) => setGraph((g) => setParams(g, n.id, { resolution: v }))}
      onDuration={(v) => setGraph((g) => setParams(g, n.id, { duration: Number(v) }))}
      onModel={(value) => setGraph((g) => updateNode(g, n.id, { model_id: value || undefined }))}
      onSeed={(v) => {
        const seed = v.trim();
        setGraph((g) => setParams(g, n.id, { seed: seed === "" ? "" : Number(seed) || seed }));
      }}
      onShot={(patch) => setGraph((g) => setParams(g, n.id, patch))}
      onRun={() => runNodes([n.id])}
      onClose={() => setInspectorOpen(false)}
      library={mentionItems}
      onMention={(item) => applyLibraryMention(n.id, item)}
      onAddSlot={(role) => {
        if (refsOf(n.params).length >= REF_LIMIT) return;
        nodeRefTarget.current = n.id;
        nodeRefRole.current = role;
        nodeRefInput.current?.click();
      }}
      onRemoveRef={(assetId) => setGraph((g) => setParams(g, n.id, removeRef(g.nodes.find((row) => row.id === n.id)?.params, assetId)))}
    />
  );
}
