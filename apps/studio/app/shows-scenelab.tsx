"use client";

import { type MutableRefObject, type ReactNode, useEffect, useRef, useState } from "react";
import { PIN_SHAPES, type PinShape, aspectOf } from "../lib/pillframe";
import { ANIMATED_MOVES, type OlfRoom, type OlfShotTry, type ShotMove } from "../lib/scenelab";
import type { DragPin, FrameInfo, SceneOptions, SceneViewer } from "../lib/scenelab-gl";
import { type Drawn, type OlfPlan, type OlfShow, durationSeconds, framingShort, price, takesOf } from "../lib/shows";
import { message, olf, send } from "./shows-api";
import { MovePreview } from "./shows-camera-preview";
import { CastLegend, Confirm, PinStale } from "./shows-parts";
import { CompareTries, SceneRoom, TryEditor } from "./shows-scenelab-screens";
import "./shows-scenelab-ux.css";
import { copyText } from "../lib/copy";

/** `GET /olf/scene` (`vinci_olf.scene_lab.overview`). For a shot: its tries and the rooms they
 * stand in. For a scene: every room version, the room tries, and the room each shot stands in. */
export type Lab = {
  scene: string;
  versions: number[];
  room: OlfRoom | null;
  rooms: Record<string, OlfRoom>;
  tries: OlfShotTry[];
  room_tries?: (OlfRoom & { try: number })[];
  shots?: Record<string, { tries: number; try: number | null; room: number | null }>;
  /** The camera and length fields changed since Use recorded the pin video. */
  pin_stale?: string[];
  used?: { try: number; framing?: string; angle?: string } | null;
};
/** The lab's screens: A on the shot page; the others open full screen (prototype boards). */
export type Mode = "lab" | "compare" | "people" | "motion" | "background" | "props" | "room";
type Move = ShotMove & { lens?: string };
const TITLES: Record<Mode, string> = {
  lab: "Scene lab",
  compare: "Compare tries",
  people: "Edit positions",
  motion: "Motion: start, end and the camera move",
  background: "Background people",
  props: "Props and camera",
  room: "Scene room",
};

/** A file as a `data:` URL (base64), to send in a JSON body. */
function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** One 3D view of a try (`SceneViewer`); three.js loads only here. `viewer` lets a screen play or
 * scrub the move. A new `staged` or `room` (an edit, a reload) builds the view again. With
 * `onDragPin`, a named pin drags on the floor (the main stage of an editable show). `onFrameInfo`
 * hears how many named pins the shot camera sees, when that changes (a stable callback). */
export function SceneView({
  room,
  staged,
  move,
  aspect,
  opts,
  free,
  viewer: shared,
  label,
  onDragPin,
  onFrameInfo,
}: {
  room: OlfRoom;
  staged: OlfShotTry;
  move: Move;
  aspect: number;
  opts: SceneOptions;
  free: boolean;
  viewer?: MutableRefObject<SceneViewer | null>;
  label: string;
  onDragPin?: DragPin;
  onFrameInfo?: (info: FrameInfo) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef(onDragPin); // the newest callback, without building the view again
  dragRef.current = onDragPin;
  const own = useRef<SceneViewer | null>(null);
  const viewer = shared || own;
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    import("../lib/scenelab-gl")
      .then(({ SceneViewer }) => {
        if (!live || !canvas.current) return;
        const first = !viewer.current;
        viewer.current ||= new SceneViewer(canvas.current);
        viewer.current.onFrameInfo = onFrameInfo ?? null; // before show(): its first draw counts
        viewer.current.show(room, staged, move, aspect, opts);
        viewer.current.onDragPin = onDragPin ? (...args) => dragRef.current?.(...args) : null;
        if (first && free) viewer.current.freeView(true);
      })
      .catch((err) => {
        console.error("[shows] scene lab view", err); // e.g. no WebGL, or three.js did not load
        setError(`Could not draw the scene: ${message(err)}`);
      });
    return () => {
      live = false;
    };
    // A camera field edited in the stage's side panel redraws the view at once.
  }, [room, staged, opts.standin, opts.pin, JSON.stringify(opts.names), aspect, move.lens, move.move, move.direction, move.amount, move.ease, !!onDragPin]);
  useEffect(() => viewer.current?.freeView(free), [free]);
  useEffect(
    () => () => {
      viewer.current?.dispose();
      viewer.current = null;
    },
    [],
  );
  return (
    <>
      <canvas ref={canvas} aria-label={label} data-testid="scene-lab-canvas" />
      {error ? <span className="olf-preview-ph olf-error">{error}</span> : null}
    </>
  );
}

/**
 * The scene lab on the shot page (prototype screen A, COREPRODUC-722, -829). The empty stage leads
 * with **Auto-stage this shot**: `POST /olf/scene/build` runs the text model in Vinci, price first
 * (`dry_run`; $0 asks nothing, a price asks with Confirm). Folded below it (**Or use your own agent**,
 * open on a copy, a failure or a dragged file), the person's own agent: **Copy prompt** (notes are
 * optional) and **drop the HTML file** it makes (or paste it anywhere, even folded, or choose it).
 * The file shows the scene to the person; Vinci reads only the scene description inside it (JSON,
 * `vinci_olf.scene_lab.parse`) and `scenelab-gl.ts` builds it in 3D under the shot's camera.
 * Each answer is a try. With a try, the right column has one job, **Use as keyframe layout** (`POST
 * /olf/scene/use`), and the build steps wait behind **+ New try**; a try's warnings have **Auto-fix
 * issues** and **Copy fix prompt**. A named pin drags on the floor of the main view; the moves save
 * together as one new try (**Save as try N**) or **Reset**. When the shot camera sees no named pin,
 * the view says **No pins in frame** with **Switch to Free view**. The tools (Compare, the hand
 * edits, the scene room: `shows-scenelab-screens.tsx`, COREPRODUC-723) and the camera fields show
 * from the first try. A host's read-only sample shows the scene and a Make a copy card, and no
 * controls that cannot save.
 *
 * @param onUse Renders the frame (`draw`) and saves try `n` with it and its pin shape; the page
 *   reloads the show.
 * @param camera The shot camera's fields (lens, move): the lab plays and records the move
 *   (COREPRODUC-739). Before the first try they wait behind **Edit camera**.
 * @param onCopy Make a copy of a host's read-only sample (the top bar's button).
 */
export function SceneLab({
  show,
  id,
  locked,
  onUse,
  camera,
  onCopy,
}: {
  show: OlfShow;
  id: string;
  locked: boolean;
  onUse: (n: number, draw: () => Promise<Drawn>, pin: PinShape) => Promise<unknown>;
  camera?: ReactNode;
  onCopy?: () => void;
}) {
  const shot = show.shots[id];
  const scene = id.slice(0, id.lastIndexOf("/"));
  const [lab, setLab] = useState<Lab | null>(null);
  const [roomLab, setRoomLab] = useState<Lab | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>("lab");
  const [request, setRequest] = useState("");
  const [error, setError] = useState("");
  // What the copied prompt builds from (its base try and room): the answer saves into that room, even when
  // another try is picked before the drop (CodeRabbit on #858). null: not copied.
  const [copied, setCopied] = useState<Record<string, unknown> | null>(null);
  const [building, setBuilding] = useState(false); // + New try: the build steps under a try
  const [camOpen, setCamOpen] = useState(false); // Edit camera, before the first try
  const [over, setOver] = useState(false); // a file is dragged over the drop zone
  const [saving, setSaving] = useState(false); // a dropped answer is being saved
  // The own-agent steps (Copy prompt, drop the HTML file) fold away behind Auto-stage; they open on a
  // copy, a failed Auto-stage or answer, or a file dragged over the build card.
  const [agentOpen, setAgentOpen] = useState(false);
  const [frameInfo, setFrameInfo] = useState<FrameInfo | null>(null); // named pins in the shot camera's frame
  const pasteRoom = useRef<unknown>(undefined); // the room a paste anywhere saves into (the open build steps')
  const fileRef = useRef<HTMLInputElement>(null); // the drop zone's file input, for the keyboard button
  const [standin, setStandin] = useState<"pin" | "figure">("pin");
  const [free, setFree] = useState(false);
  const [pin, setPin] = useState<PinShape>("pin"); // the pin shape comparison (COREPRODUC-718)
  const [using, setUsing] = useState<"ask" | "drawing" | null>(null);
  const [fromCurrent, setFromCurrent] = useState(true); // a new try on screen A starts from the picked try
  const [staging, setStaging] = useState(""); // Auto-stage at work: what it does now
  // A priced Auto-stage waits for Confirm: what it builds from, the notes, the plan, and where it was asked.
  const [ask, setAsk] = useState<{ extra: Record<string, unknown>; words: string; plan: OlfPlan; from: "box" | "fix" } | null>(null);
  const askGen = useRef(0); // invalidates an in-flight dry-run quote if the mode changes before it returns
  // Pins dragged in the main view, not saved yet: the try with the new places, and who moved.
  const [moved, setMoved] = useState<{ base: number; data: OlfShotTry; who: string[] } | null>(null);
  const viewer = useRef<SceneViewer | null>(null);
  const staged = lab?.tries.find((row) => row.try === pick) || null;
  const room = staged ? lab?.rooms[String(staged.room)] : undefined;
  const cam = shot.camera || {};
  const move = { lens: cam.lens, move: cam.move, direction: cam.direction, amount: cam.amount, ease: cam.ease };
  const aspect = aspectOf(shot.pills?.aspect);
  const pills = shot.pills?.start || [];
  // Each slot's pin stripes: the shot's pills keep each character's show color (vinci_olf.layout).
  const stripes = Object.fromEntries(pills.map((pill) => [pill.slot, pill.stripe || ""]));
  const names = Object.fromEntries(pills.map((pill) => [pill.slot, pill.name || pill.id || pill.slot]));
  const seconds = durationSeconds(shot.duration) || 4;
  // `names`: the lab view's name tags over the pins (never in the frame or pin video Use sends).
  const view = { move, aspect, opts: { stripes, standin, pin, names }, free, names };
  const target = mode === "room" ? scene : id;
  const next = (lab?.tries.reduce((n, t) => Math.max(n, t.try || 0), 0) || 0) + 1;
  const readOnly = !!show.read_only; // a host's sample: look, and Make a copy to change it
  const tried = !!lab?.tries.length;
  // The build steps are on screen: the empty stage, + New try, or a full screen that builds (compare, room);
  // the hand-edit screens have none, so ⌘V there saves nothing (PR-Agent on #858).
  const buildOpen = !readOnly && !locked && (mode === "lab" ? building || (!!lab && !tried) : mode === "compare" || mode === "room"); // locked: the show has errors

  /** Read the lab again and show try `select` (else the newest); ignore superseded reloads (CodeRabbit on #741). */
  const loadGen = useRef(0);
  // Keep an in-flight explicit try selection separate from rendered `pick` so a camera/length
  // re-render cannot overwrite it before the superseding reload effect runs.
  const pendingPick = useRef<number | null>(null);
  async function load(select?: number) {
    if (select !== undefined) pendingPick.current = select;
    const gen = ++loadGen.current;
    try {
      const body = await olf<Lab>(`/scene?path=${encodeURIComponent(show.path)}&target=${encodeURIComponent(id)}`);
      if (gen !== loadGen.current) return;
      const chosen = select ?? pendingPick.current ?? body.tries[body.tries.length - 1]?.try ?? null;
      pendingPick.current = null;
      setLab(body);
      setPick(chosen);
    } catch (err) {
      if (gen === loadGen.current) throw err;
    }
  }
  const loadRoom = async () => setRoomLab(await olf<Lab>(`/scene?path=${encodeURIComponent(show.path)}&target=${encodeURIComponent(scene)}`));

  // A camera or length edit (the side panel, the Video step) reads the lab again, so the try's
  // checks and `pin_stale` follow at once; it keeps the picked try, and a new shot shows its newest.
  const loaded = useRef("");
  useEffect(() => {
    const keep = loaded.current === id;
    loaded.current = id;
    if (!keep) pendingPick.current = null;
    load(keep ? (pendingPick.current ?? pick ?? undefined) : undefined).catch((err) => setError(message(err)));
    return () => {
      loadGen.current += 1;
    };
  }, [show.path, id, cam.lens, cam.move, cam.direction, cam.amount, cam.ease, cam.render, shot.duration]);
  useEffect(() => {
    askGen.current += 1;
    if (mode === "room") loadRoom().catch((err) => setError(message(err)));
    setError("");
    setCopied(null);
    setAgentOpen(false);
    setAsk(null);
  }, [mode]);
  useEffect(() => setMoved(null), [pick, lab]); // another try, or a reload: the drags are gone

  // ⌘V anywhere while the build steps show saves the agent's answer, unless a text field has the
  // focus. Only text with a brace can be an answer (JSON, or the HTML file with its JSON).
  const takeRef = useRef<(text: string) => void>(() => undefined);
  takeRef.current = (text) => void take(text, pasteRoom.current, "paste");
  useEffect(() => {
    if (!buildOpen) return;
    const onPaste = (event: ClipboardEvent) => {
      const field = (event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true']");
      const text = event.clipboardData?.getData("text/plain") || "";
      if (field || event.defaultPrevented || !text.includes("{")) return;
      event.preventDefault();
      takeRef.current(text);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [buildOpen]);

  /** After a new try or room try: show it. */
  async function saved(out: { try?: number; room_try?: number }) {
    if (mode === "room") return Promise.all([loadRoom(), load(pick ?? undefined)]);
    await load(out.try);
  }

  /** Copy the prompt for the person's own agent ($0). `extra` is what it builds from: `base` (a try
   * to start from) and its `room`. `words` are the notes; with none, the engine stages the shot from
   * its own words (`scene_lab.prompt_for`). */
  async function copyPrompt(extra: Record<string, unknown> = {}, words = request.trim()) {
    setError("");
    // `copied` changes only when the new prompt is on the clipboard: after a failed copy the old prompt is
    // still there, and its answer saves into its own room (CodeRabbit on #858).
    try {
      const out = await olf<{ prompt?: string }>("/scene/build", send("POST", { path: show.path, target, request: words, ...extra, copy: true }));
      await copyText(out.prompt || "");
      console.info("[shows] scene lab prompt copied", { target, chars: out.prompt?.length, notes: words.length, extra });
      setCopied(extra);
      setAgentOpen(true); // the drop zone for the agent's file
    } catch (err) {
      console.warn("[shows] scene lab copy failed", { target, err });
      setError(message(err));
    }
  }

  /** Copy fix prompt: the picked try's warnings as the notes, starting from that try. */
  async function copyFix() {
    if (!staged?.issues?.length) return;
    const words = fixWords(staged);
    setRequest(words);
    setFromCurrent(true);
    setBuilding(true); // the drop zone waits for the fixed file
    setAgentOpen(true);
    await copyPrompt({ base: staged.try, room: staged.room }, words);
  }

  /** Auto-stage (or Auto-build the room): the text model in Vinci stages it, price first. A $0 price
   * (a host, demo mode) runs at once; a price waits for Confirm (`ask`). `confirmed`: the plan the
   * person confirmed. A refused or cut-off answer saves nothing and says why; the agent steps stay below. */
  async function autoStage(extra: Record<string, unknown>, words: string, from: "box" | "fix", confirmed?: OlfPlan) {
    if (staging || saving || locked) return;
    const gen = ++askGen.current;
    setError("");
    setAsk(null);
    const body = { path: show.path, target, request: words, ...extra };
    try {
      if (!confirmed) {
        setStaging("Checking the price…");
        const plan = await olf<OlfPlan>("/scene/build", send("POST", { ...body, dry_run: true }));
        if (gen !== askGen.current) return; // mode changed while checking the price: drop stale quote
        console.info("[shows] scene lab auto-stage price", { target, total: plan.total, unpriced: plan.unpriced });
        if (plan.total || plan.unpriced?.length) return setAsk({ extra, words, plan, from });
        confirmed = plan;
      }
      setStaging(mode === "room" ? "Building the room in 3D…" : "Staging in 3D…");
      const out = await olf<{ try?: number; room_try?: number; error?: string }>("/scene/build", send("POST", { ...body, yes: true, max_total: confirmed.total || 0 }));
      if (out.error) throw new Error(`The answer could not be used: ${out.error}`);
      console.info("[shows] scene lab auto-staged", { target, from, try: out.try, room_try: out.room_try });
      setCopied(null);
      setAgentOpen(false);
      setBuilding(false);
      setRequest("");
      await saved(out);
    } catch (err) {
      console.warn("[shows] scene lab auto-stage failed", { target, from, err });
      setError(`${message(err)} You can also copy the prompt to your own agent.`);
      setAgentOpen(true); // the own-agent fallback, ready
      if (from === "fix") setBuilding(true); // the agent steps, to fix it by hand
    } finally {
      setStaging("");
    }
  }

  /** Auto-fix issues: the picked try's warnings as the notes, staged again from that try in Vinci. */
  const fixWords = (one: OlfShotTry) => `Fix these problems of try ${one.try}, and change nothing else: ${(one.issues || []).join("; ")}`.slice(0, 1900);

  /** A pin dropped in the main view: its new start place; a walk moves with it. */
  const dragPin: DragPin = (slot, pos, done) => {
    const from = moved?.data ?? staged;
    if (!done || !from || staged?.try === undefined) return;
    const data = {
      ...from,
      cast: from.cast.map((one) => {
        if (one.slot !== slot) return one;
        const d = [pos[0] - one.at[0], 0, pos[2] - one.at[2]];
        const at = [pos[0], one.at[1], pos[2]] as typeof one.at;
        return { ...one, at, ...(one.end ? { end: { ...one.end, at: one.end.at.map((v, k) => v + d[k]) as typeof one.at } } : {}) };
      }),
    };
    const who = names[slot] || slot;
    setMoved({ base: staged.try, data, who: [...new Set([...(moved?.who || []), who])] });
  };

  /** Save the agent's answer (its HTML file, or the JSON) at once as a try in `room` (the room of the
   * try it started from; the newest when left out), or as a room try. `from` is for the log. */
  async function take(text: string, room: unknown, from: string) {
    if (!text.trim() || saving || locked) return;
    setError("");
    setSaving(true);
    try {
      const out = await olf<{ try?: number; room_try?: number }>("/scene/paste", send("POST", { path: show.path, target, request: request.trim(), room, text }));
      console.info("[shows] scene lab answer saved", { target, from, try: out.try, room_try: out.room_try, chars: text.length });
      setCopied(null);
      setAgentOpen(false);
      setBuilding(false);
      setRequest("");
      await saved(out);
    } catch (err) {
      console.warn("[shows] scene lab answer refused", { target, from, err });
      setError(message(err));
      setAgentOpen(true); // the steps to try again
    } finally {
      setSaving(false);
    }
  }

  /** Describe a dry-run plan's cost without labeling unpriced per-token models as free. */
  const chargeText = (plan: OlfPlan) => {
    const unknown = plan.unpriced?.length ? plan.unpriced.join(", ") : "";
    if (unknown && plan.total) return `for ${price(plan.total)} plus unpriced (${unknown})`;
    if (unknown) return `at an unknown price (unpriced: ${unknown})`;
    return `for ${price(plan.total)}`;
  };

  /** Save a hand edit as a new try in its room; the screen then shows the new try. */
  async function saveEdit(data: OlfShotTry, words: string) {
    if (saving) return;
    setError("");
    setSaving(true);
    try {
      const out = await olf<{ try?: number }>("/scene/paste", send("POST", { path: show.path, target: id, request: words, room: data.room, text: JSON.stringify(data) }));
      console.info("[shows] scene lab hand edit", { shot: id, try: out.try });
      await load(out.try);
    } catch (err) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }

  /** Render try `n`'s start frame (no lab overlays) and save it with its pills. */
  async function use(n = staged?.try) {
    const one = lab?.tries.find((t) => t.try === n);
    const where = one && lab?.rooms[String(one.room)];
    if (!one || !n || !where) return;
    setUsing("drawing");
    try {
      await onUse(
        n,
        async () => {
          const gl = await import("../lib/scenelab-gl");
          const frame = gl.renderSceneFrame(where, one, move, aspect, { stripes, pin });
          if (cam.render !== "reference") return frame;
          // A reference render follows the pin video: record the try's move (COREPRODUC-732).
          const { blob, raw } = await gl.recordMove(where, one, move, aspect, { stripes, pin }, seconds);
          return { frame, video: await dataUrl(blob), raw };
        },
        pin,
      );
    } finally {
      setUsing(null);
    }
  }

  /** The build steps: Auto-stage (notes optional) leads; the own agent's 1 · Copy prompt and 2 · drop,
   * paste or choose the HTML file it makes fold behind "Or use your own agent" (⌘V still saves while
   * they are closed). The answer saves at once. `extra`: what it builds from (a try and its room); once
   * copied, what the copied prompt builds from. */
  const runBox = (extra: Record<string, unknown> = {}) => {
    const room = (copied ?? extra).room; // the room the answer saves into
    pasteRoom.current = room; // ⌘V anywhere saves into it too
    return (
      <div
        className="scene-lab-steps"
        onDragEnter={(event) => {
          if (event.dataTransfer.types.includes("Files")) setAgentOpen(true); // show the drop zone
        }}
      >
        <div className="olf-field scene-lab-auto">
          <details className="scene-lab-notes" open={mode !== "lab" || !!request || undefined}>
            <summary className="olf-small-text">{mode === "room" ? "What should the room be?" : mode === "compare" ? "What should change?" : "Add notes"} · optional</summary>
            <textarea
              className="olf-input olf-textarea"
              rows={2}
              value={request}
              onChange={(event) => setRequest(event.target.value)}
              placeholder={mode === "room" ? "A cramped lamp room: a big lamp on a round base, a desk, a ledge." : "Mira kneels by the lamp; the fox watches her from the ledge."}
              aria-label="Notes for your agent"
              data-testid="scene-lab-request"
            />
          </details>
          {mode === "lab" && staged ? (
            <label className="olf-check olf-small-text">
              <input type="checkbox" checked={fromCurrent} onChange={(e) => setFromCurrent(e.target.checked)} data-testid="scene-lab-from-current" />
              Start from try {(copied?.base as number | undefined) ?? staged.try}
            </label>
          ) : null}
          {ask?.from === "box" ? (
            <Confirm text={`${mode === "room" ? "Build the room" : "Stage this shot"} with ${ask.plan.plan?.[0]?.model || "the text model"} ${chargeText(ask.plan)}?`} onYes={() => void autoStage(ask.extra, ask.words, "box", ask.plan)} onNo={() => setAsk(null)} />
          ) : (
            <button type="button" className="run scene-lab-auto-btn" disabled={locked || !!staging || saving} onClick={() => void autoStage(extra, request.trim(), "box")} data-testid="scene-lab-auto-build">
              {staging || (mode === "room" ? "Auto-build this room" : "Auto-stage this shot")}
            </button>
          )}
          <span className="muted olf-small-text">Vinci stages it in 3D from the shot and your notes. It checks the price first.</span>
        </div>
        <details className="olf-details scene-lab-agent" open={agentOpen} onToggle={(event) => setAgentOpen(event.currentTarget.open)} data-testid="scene-lab-agent">
          <summary>Or use your own agent (Copy prompt / Drop HTML)</summary>
          <div className="olf-field">
            <span className="olf-label">1 · Copy the prompt</span>
            <button type="button" className="ghost" disabled={locked} onClick={() => void copyPrompt(extra)} data-testid="scene-lab-build">
              {copied ? "Copied · copy again" : "Copy prompt for your agent"}
            </button>
            <span className="muted olf-small-text" data-testid={copied ? "scene-lab-copied" : undefined}>
              {copied ? "Now paste it in your agent. " : "Paste it in Claude Code, ChatGPT or any chat. "}
              It makes one HTML file: open it to see the scene in 3D.
            </span>
          </div>
          <div className="olf-field">
            <span className="olf-label">2 · Drop the HTML file it makes</span>
            <label
              className={`scene-lab-drop${over ? " is-over" : ""}`}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setOver(false);
                const file = event.dataTransfer.files[0];
                if (file) void file.text().then((text) => take(text, room, `drop ${file.name}`));
                else void take(event.dataTransfer.getData("text/plain"), room, "drop text");
              }}
              data-testid="scene-lab-drop"
            >
              <b>{saving ? "Reading the file…" : "Drop the HTML file here"}</b>
              <span className="muted olf-small-text">
                or paste it anywhere (⌘V), or{" "}
                <button type="button" className="olf-link" onClick={() => fileRef.current?.click()} data-testid="scene-lab-choose">
                  choose the file
                </button>
              </span>
              <input
                ref={fileRef}
                type="file"
                accept=".html,.htm,.json,text/html,application/json"
                hidden
                onChange={async (event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = ""; // the same file can be chosen again
                  if (file) await take(await file.text(), room, `file ${file.name}`);
                }}
                data-testid="scene-lab-file"
              />
            </label>
          </div>
        </details>
        {error ? (
          <p className="olf-error olf-small-text" data-testid="scene-lab-error">
            {error}
          </p>
        ) : null}
      </div>
    );
  };

  const toggles = (
    <div className="scene-lab-tools">
      {(["shot", "free"] as const).map((one) => (
        <button key={one} type="button" className="olf-chip-btn" aria-pressed={free === (one === "free")} onClick={() => setFree(one === "free")} data-testid={`scene-lab-${one}`}>
          {one === "shot" ? `Shot camera · ${cam.lens || "35mm"}` : "Free view"}
        </button>
      ))}
      {(["figure", "pin"] as const).map((one) => (
        <button key={one} type="button" className="olf-chip-btn" aria-pressed={standin === one} onClick={() => setStandin(one)} data-testid={`scene-lab-${one}`}>
          {one === "pin" ? "Pins" : "Figures"}
        </button>
      ))}
      <select
        className="olf-chip-btn"
        value={pin}
        onChange={(e) => setPin(e.target.value as PinShape)}
        title="Pin shape in 3D. Use saves the frame with this shape, and the keyframe prompt describes it."
        aria-label="Pin shape"
        data-testid="scene-lab-pin-shape"
      >
        {PIN_SHAPES.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );

  const keyframes = takesOf(show, id, "keyframe").length;
  const warning = [
    shot.pills?.stated ? "It replaces this shot's own pills." : "",
    keyframes ? `${keyframes === 1 ? "Its keyframe goes" : `Its ${keyframes} keyframes go`} stale.` : "",
  ]
    .join(" ")
    .trim();

  if (mode !== "lab") {
    return (
      <section className="olf-panel scene-lab is-full" role="dialog" aria-label={TITLES[mode]} data-testid={`scene-lab-${mode}`}>
        <header>
          <span className="olf-row">
            <button type="button" className="ghost olf-small" onClick={() => setMode("lab")} data-testid="scene-lab-back">
              ‹ Scene lab
            </button>
            <h3>
              {TITLES[mode]} · {mode === "room" ? scene : id.split("/").pop()}
              {staged && mode !== "room" && mode !== "compare" ? ` · try ${staged.try}` : ""}
            </h3>
          </span>
          {mode === "room" ? null : <div className="scene-lab-head-tools">{toggles}</div>}
        </header>
        {mode === "compare" && lab ? (
          <CompareTries lab={lab} view={view} onUse={(n) => {
              // Back on the lab with try n picked; the same warning as Use there.
              setPick(n);
              setMode("lab");
              if (warning) setUsing("ask");
              else void use(n);
            }} runBox={(base) => runBox({ base: base.try, room: base.room })} />
        ) : mode === "room" ? (
          roomLab ? (
            <SceneRoom path={show.path} lab={roomLab} view={{ ...view, free: true }} current={id} onChanged={() => Promise.all([loadRoom(), load(pick ?? undefined)])} runBox={runBox()} />
          ) : (
            <span className="muted">Loading the room…</span>
          )
        ) : staged && room ? (
          <TryEditor key={staged.try} path={show.path} shot={id} staged={staged} room={room} view={view} seconds={seconds} tab={mode} onTab={setMode} onSave={saveEdit} next={next} />
        ) : null}
        {error && mode !== "compare" && mode !== "room" ? <p className="olf-error olf-small-text">{error}</p> : null}
      </section>
    );
  }

  const roomText = lab?.versions.length ? `scene room v${lab.versions[lab.versions.length - 1]}` : "none yet: the first try builds it";
  const links: [Mode, string][] = [
    ["compare", "Compare tries"],
    ["people", "Edit positions"],
    ["motion", "Motion"],
    ["background", "Background people"],
    ["room", "Scene room"],
  ];
  // Every named pin is outside the shot camera's frame: say so, with Free view one click away.
  const offFrame = !free && !!staged?.cast.length && frameInfo?.inFrame === 0;
  const canPlay = !!staged && ((ANIMATED_MOVES as readonly string[]).includes(move.move || "") || typeof staged.camera.looks_at === "string" || staged.cast.some((person) => person.end));
  return (
    <section className="olf-panel scene-lab" data-testid="scene-lab">
      <div className="scene-lab-grid">
        <div className="olf-col">
          {staged && room ? (
            <div className="scene-lab-view" style={{ aspectRatio: String(aspect) }}>
              <SceneView
                room={room}
                staged={moved?.data ?? staged}
                move={move}
                aspect={aspect}
                opts={view.opts}
                free={free}
                viewer={viewer}
                label={`Try ${staged.try} in 3D`}
                onDragPin={readOnly || locked ? undefined : dragPin}
                onFrameInfo={setFrameInfo}
              />
              {toggles}
              {moved && !readOnly && !locked ? (
                <div className="scene-lab-drag-bar" role="status" data-testid="scene-lab-drag-bar">
                  <span>Moved {moved.who.join(", ")}</span>
                  <button
                    type="button"
                    className="run olf-small"
                    disabled={saving}
                    onClick={() => void saveEdit(moved.data, `Moved ${moved.who.join(", ")} by hand from try ${moved.base}`)}
                    data-testid="scene-lab-drag-save"
                  >
                    {saving ? "Saving…" : `Save as try ${next}`}
                  </button>
                  <button type="button" className="ghost olf-small" disabled={saving} onClick={() => setMoved(null)} data-testid="scene-lab-drag-reset">
                    Reset
                  </button>
                </div>
              ) : offFrame ? (
                <div className="scene-lab-drag-bar scene-lab-off-frame" role="status" data-testid="scene-lab-off-frame">
                  <span>No pins in frame</span>
                  <button type="button" className="run olf-small" onClick={() => setFree(true)} data-testid="scene-lab-off-frame-free">
                    Switch to Free view
                  </button>
                </div>
              ) : staged.cast.length && !readOnly && !locked ? (
                <span className="scene-lab-drag-hint olf-small-text" data-testid="scene-lab-drag-hint">
                  Drag any pin to reposition
                </span>
              ) : null}
              {canPlay ? (
                <button type="button" className="olf-chip-btn scene-lab-play" onClick={() => viewer.current?.play(seconds)}>
                  Play
                </button>
              ) : null}
            </div>
          ) : readOnly || !lab ? (
            <div className="scene-lab-view" style={{ aspectRatio: String(aspect) }}>
              <span className="olf-preview-ph">{lab ? <b>No scene yet</b> : "Loading the stage…"}</span>
            </div>
          ) : (
            // The empty stage is the build steps: copy the prompt, drop the file (COREPRODUC-829).
            <div className="olf-box scene-lab-start" data-testid="scene-lab-empty">
              <h3>Stage this shot in 3D</h3>
              <p className="muted olf-small-text">
                Vinci builds the scene and shows it here under this shot&apos;s {cam.lens || "35mm"} lens, each person as a pin in their character&apos;s stripes. Or your own agent builds it as an HTML file you can open.
              </p>
              {runBox()}
            </div>
          )}
          {tried && lab ? (
            <>
              <div className="olf-strip-head">
                <h3>Tries</h3>
                <span className="muted">Each answer is a try. A keyframe gets a try&apos;s frame only when you use it.</span>
              </div>
              <div className="olf-row scene-lab-tries" data-testid="scene-lab-tries">
                {lab.tries.map((row) => (
                  <button
                    key={row.try}
                    type="button"
                    className="olf-chip-btn"
                    aria-pressed={row.try === pick}
                    title={row.request || ""}
                    onClick={() => {
                      setPick(row.try ?? null);
                      setError("");
                    }}
                    data-testid="scene-lab-try"
                  >
                    Try {row.try} · {row.model ? row.model.split("/").pop() : "by you"}
                    {row.issues?.length ? ` · ${row.issues.length} ${row.issues.length === 1 ? "check" : "checks"}` : ""}
                  </button>
                ))}
              </div>
              {staged?.issues?.length ? (
                <ul className="olf-box scene-lab-issues" data-testid="scene-lab-issues">
                  {staged.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                  {readOnly || locked ? null : (
                    <li className="scene-lab-fix">
                      {ask?.from === "fix" ? (
                        <Confirm text={`Fix with ${ask.plan.plan?.[0]?.model || "the text model"} ${chargeText(ask.plan)}?`} onYes={() => void autoStage(ask.extra, ask.words, "fix", ask.plan)} onNo={() => setAsk(null)} />
                      ) : (
                        <button
                          type="button"
                          className="run olf-small"
                          disabled={!!staging || saving}
                          onClick={() => void autoStage({ base: staged.try, room: staged.room }, fixWords(staged), "fix")}
                          data-testid="scene-lab-auto-fix"
                        >
                          {staging || "Auto-fix issues"}
                        </button>
                      )}
                      <button type="button" className="ghost olf-small" onClick={() => void copyFix()} data-testid="scene-lab-fix">
                        Copy fix prompt
                      </button>
                      <span className="muted olf-small-text">Auto-fix saves a new try; or paste the prompt in your agent, then drop its new file.</span>
                    </li>
                  )}
                </ul>
              ) : null}
              {readOnly ? null : (
                <div className="olf-row scene-lab-links">
                  {links.map(([m, label]) => (
                    <button key={m} type="button" className="ghost olf-small" disabled={locked} onClick={() => setMode(m)} data-testid={`scene-lab-open-${m}`}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </div>
        <div className="olf-col">
          <div className="scene-lab-from olf-small-text" data-testid="scene-lab-from">
            <span className="olf-label">From the shot</span>
            <span>
              <b>Camera</b> · {framingShort(cam)}
              {cam.angle ? ` · ${cam.angle.replace("_", " ")}` : ""}
              {!tried && camera && !readOnly ? (
                <>
                  {" · "}
                  <button type="button" className="olf-link" onClick={() => setCamOpen(!camOpen)} data-testid="scene-lab-edit-camera">
                    {camOpen ? "Hide camera" : "Edit camera"}
                  </button>
                </>
              ) : null}
            </span>
            {/* Before the camera fields open, the move's live preview shows what the shot camera does. */}
            {!readOnly && (tried || camOpen) ? null : <MovePreview move={{ ...move, lens: undefined }} testId="scene-lab-move-preview" />}
            <span>
              <b>Cast</b> · {pills.length ? `${pills.length} ${pills.length === 1 ? "pin" : "pins"}` : "no one"}
            </span>
            <CastLegend show={show} pills={pills} />
            <span>
              <b>Room</b> · {roomText}
            </span>
            <span>
              <b>Look</b> · colors come from the pictures of the people and places, not from this frame
            </span>
          </div>
          {readOnly ? (
            <div className="scene-lab-use" data-testid="scene-lab-sample">
              <b className="olf-small-text">Sample shot · read-only</b>
              <span className="muted olf-small-text">Look around the 3D scene: Play, Free view, Pins or Figures. To stage your own tries, make a copy of the show.</span>
              {onCopy ? (
                <button type="button" className="run" onClick={onCopy} data-testid="scene-lab-copy-sample">
                  Make a copy
                </button>
              ) : null}
            </div>
          ) : staged ? (
            <>
              <div className="scene-lab-use" data-testid="scene-lab-use">
                <span className="olf-small-text">
                  <b>Try {staged.try}</b>
                  {staged.request ? ` · ${staged.request}` : ""}
                </span>
                {lab?.pin_stale?.length ? <PinStale fields={lab.pin_stale} /> : null}
                {using === "ask" ? (
                  <Confirm text={`Use try ${staged.try} as the keyframe layout? ${warning}`} onYes={() => void use()} onNo={() => setUsing(null)} />
                ) : (
                  <button
                    type="button"
                    className="run"
                    disabled={locked || !!using || !room}
                    onClick={() => (warning ? setUsing("ask") : void use())}
                    data-testid="scene-lab-use-try"
                  >
                    {using === "drawing"
                      ? cam.render === "reference"
                        ? "Recording the pin video…"
                        : "Saving…"
                      : cam.render === "reference"
                        ? "Use as keyframe layout and pin video"
                        : "Use as keyframe layout"}
                  </button>
                )}
                <span className="muted olf-small-text">
                  The next keyframe follows this framing{cam.render === "reference" ? ", and the video follows its pin video" : ""}.
                </span>
              </div>
              <button type="button" className="ghost olf-small" disabled={locked} onClick={() => setBuilding(!building)} data-testid="scene-lab-new-try">
                {building ? "Close new try" : "+ New try"}
              </button>
              {building ? runBox(fromCurrent ? { base: staged.try, room: staged.room } : {}) : null}
            </>
          ) : null}
          {error && !buildOpen ? (
            <p className="olf-error olf-small-text" data-testid="scene-lab-error">
              {error}
            </p>
          ) : null}
          {!readOnly && (tried || camOpen) ? camera : null}
        </div>
      </div>
    </section>
  );
}
