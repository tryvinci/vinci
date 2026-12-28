"use client";

import { type ChangeEvent, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { firstFrameSrc } from "../lib/asset-urls";
import {
  ANGLES,
  CANVASES,
  EASES,
  FRAMINGS,
  MOVES,
  RENDERS,
  type Drawn,
  type OlfData,
  type OlfOwnStep,
  type OlfShotDetail,
  type OlfShow,
  type OlfStaleCause,
  type OlfTake,
  type RenderKind,
  autoLabel,
  cameraworkMenu,
  choiceLabel,
  chosenKeyframe,
  costText,
  durationSeconds,
  isOwnChoice,
  entryName,
  fileUrl,
  findEntry,
  framingShort,
  levelLabel,
  shortHash,
  mediaMissing,
  shownKeyframe,
  spendText,
  staleTakes,
  takeName,
  takesOf,
} from "../lib/shows";
import { plainNames } from "../lib/shows-assets";
import { olf, useOlfRoute } from "./shows-api";
import { MovePreview, PresetPicker } from "./shows-camera-preview";
import { CastLegend, Confirm, Field, PillFrame, Pick, PinStale, PlayBar, RefThumb, StalePill, StatusPill, usePick } from "./shows-parts";
import { type DirectionFields, ShotDirection, useSyncAudioVideo } from "./shows-shot-direction";

// The scene lab (and its screens) loads only when a shot page shows its Stage step.
const SceneLab = dynamic(() => import("./shows-scenelab").then((m) => m.SceneLab), { ssr: false });

const DRAWS = [1, 2, 3, 4]; // keyframe variations per draw (the engine's MAX_VARIATIONS)

/** The shot page's steps (COREPRODUC-739): stage it in 3D, draw the keyframe, render the video. */
type Step = "stage" | "keyframe" | "video";
/** The scene lab try the shot's keyframe layout came from, and the framing and angle it measured. */
type Used = { try: number; framing?: string; angle?: string };
/** The ways a move can go (`camera.direction`); a move not listed has no direction. */
const DIRECTIONS: Record<string, string[]> = { pan: ["left", "right"], truck: ["left", "right"], orbit: ["left", "right"], tilt: ["up", "down"], crane: ["up", "down"], dolly: ["in", "out"] };
const say = (word: string | undefined) => (word || "—").replace(/_/g, " ");
/** Plain-English names of the `camera.render` values; the file keeps the OLF value. */
const RENDER_LABELS: Record<string, string> = {
  "": "Auto (AI video)",
  model: "AI video (model)",
  reference: "Follow 3D Stage camera (reference)",
  engine: "2D pan/zoom ($0, local only)",
};
/** A shot length in plain seconds for the Length field: `4` and `4+00` -> `4.0s`, `3+12` -> `3.5s`. */
const secondsText = (value: number | string | undefined) => {
  if (value === undefined || value === null || value === "") return "";
  const s = durationSeconds(value);
  return `${Number.isInteger(s * 10) ? s.toFixed(1) : +s.toFixed(3)}s`;
};
/** The text fields that save on blur; Render flushes them first (no blur/click race). */
type Typed = "description" | "duration" | "amount";

/** The Render select with plain-English labels (`RENDER_LABELS`); the value written is the OLF one. */
function RenderPick({ value, disabled, label, onPick }: { value?: string; disabled: boolean; label: string; onPick: (v: string | null) => unknown }) {
  const list = value && !RENDERS.includes(value) ? [value, ...RENDERS] : RENDERS;
  return (
    <select className="olf-input" disabled={disabled} aria-label={label} data-testid="shot-render" {...usePick(value, onPick)}>
      <option value="">{RENDER_LABELS[""]}</option>
      {list.map((option) => (
        <option key={option} value={option}>
          {RENDER_LABELS[option] || option}
        </option>
      ))}
    </select>
  );
}

/** Takes in render order for the strip: keyframes, then videos, then dialogue, oldest first. */
function stripOrder(show: OlfShow, id: string): OlfTake[] {
  return (["keyframe", "video", "audio"] as const).flatMap((kind) => [...takesOf(show, id, kind)].reverse());
}

/**
 * Shot page (Claude Design, screen 3): full width, with no left panel; the top bar holds the crumb
 * and the previous and next shot. Three steps in one place (COREPRODUC-739, user decision
 * 2026-11-20): **Stage** (the scene lab, with the shot's lens and move), **Keyframe** (approve a
 * keyframe: approving also chooses it) and **Video** (render from the chosen keyframe; dialogue
 * renders as an audio take the Cut can play as separate sound). The page opens on the step the shot
 * needs next. Before, the scene lab sat under the render box, and the right column also held fields
 * the 3D stage decides (framing and angle, the 3D pill frame).
 */
export function ShotView({
  show,
  id,
  detail,
  library,
  busy,
  locked,
  onRender,
  onApprove,
  onReject,
  onOpenEntry,
  onEdit,
  onCamerawork,
  onExplain,
  onKeep,
  onStoryboard,
  onCopy,
  onNextShot,
  onOpenCut,
  onDirection,
  onSceneCast,
  onStaged,
}: {
  show: OlfShow;
  id: string;
  detail: OlfShotDetail | null;
  /** The camerawork library (`GET /olf/camerawork`): templates a shot can take. */
  library: readonly OlfData[];
  busy?: string;
  locked: boolean;
  /** Render: `model` is a person's pick (else routing); `total` is the price they saw. */
  onRender: (kind: RenderKind, yes: boolean, count: number, model: string | undefined, total: number) => void;
  onApprove: (take: OlfTake) => void;
  onReject: (take: OlfTake) => void;
  onOpenEntry: (id: string) => void;
  /** Change shot fields in its file (description, duration, camera); `null` removes an optional field. */
  onEdit: (fields: Record<string, string | null>) => Promise<unknown>;
  /** Put a camerawork template on the shot (a library ID or `cam/<slug>`), or take it off (`null`). */
  onCamerawork: (template: string | null) => Promise<unknown>;
  /** What changed since a take was rendered (`GET /olf/stale`). */
  onExplain: (take: string) => Promise<OlfStaleCause>;
  /** Keep a stale take on purpose (`POST /olf/keep`). */
  onKeep: (take: string) => void;
  /** Draw the shot's 3D pill frame (`draw` gives a PNG `data:` URL) and save it as its keyframe layout
   * (`POST /olf/storyboard`); with `n`, the frame of scene lab try `n`, saved with its pills (`POST /olf/scene/use`). */
  onStoryboard: (draw: () => Promise<Drawn>, n?: number, pin?: string) => Promise<unknown>;
  /** Make a copy of a host's read-only sample: the Stage's sample card offers it too. */
  onCopy?: () => void;
  /** Open the episode's next shot: the Video step offers it after an approved video. */
  onNextShot?: () => void;
  /** Open the episode's Cut: the Video step offers it after an approved video. */
  onOpenCut?: () => void;
  /** Set the shot's own cast, props or dialogue (`PATCH /olf/shot/direction`); throws the engine's words. */
  onDirection: (fields: DirectionFields) => Promise<unknown>;
  onSceneCast: (characters: string[]) => Promise<unknown>;
  /** Show the 3D stage only, for the director's page (COREPRODUC-1012); called when a try became the layout. */
  onStaged?: () => void;
}) {
  const shot = show.shots[id];
  const labRoute = useOlfRoute("/olf/scene"); // an older host has no scene lab: no Stage step
  const [picked, setStep] = useState<Step | null>(null); // null: the step the shot needs next
  useEffect(() => setStep(null), [id]);
  // The used try: framing and angle are measured from it, and the blocking words give way to it.
  const [used, setUsed] = useState<Used | null>(null);
  // The pin video's camera and length fields that changed since Use recorded it.
  const [pinStale, setPinStale] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    setUsed(null);
    setPinStale([]);
    if (labRoute) {
      olf<{ used?: Used | null; pin_stale?: string[] }>(`/scene?path=${encodeURIComponent(show.path)}&target=${encodeURIComponent(id)}`)
        .then((body) => {
          if (!live) return;
          setUsed(body.used || null);
          setPinStale(body.pin_stale || []);
        })
        .catch((err) => console.warn("[shows] used try", err));
    }
    return () => {
      live = false;
    };
  }, [labRoute, show, id]);
  const [current, setCurrent] = useState<string | null>(null);
  // After a render, show its first new take: else Approve acts on the take clicked before
  // (found in the live test of 2026-11-09, COREPRODUC-558). The first load shows the default.
  const ids = (shot.takes || []).join(" ");
  const seen = useRef<string[] | null>(null);
  useEffect(() => {
    const now = ids ? ids.split(" ") : [];
    const added = seen.current ? now.filter((take) => !seen.current?.includes(take)) : [];
    seen.current = now;
    if (added.length) {
      setCurrent(added[0]);
      setStep(show.takes[added[0]]?.kind === "keyframe" ? "keyframe" : "video");
    }
  }, [ids]);
  const [confirm, setConfirm] = useState<RenderKind | null>(null);
  const [draws, setDraws] = useState(1);
  const [videoModel, setVideoModel] = useState(""); // "" is Auto (routing)
  const [voiceModel, setVoiceModel] = useState(""); // the dialogue model; "" is Auto (COREPRODUC-789)
  const [media, setMedia] = useState<HTMLMediaElement | null>(null); // what the play bar drives
  const [compare, setCompare] = useState(false); // Compare: the keyframes side by side in the preview
  const [camPick, setCamOpen] = useState<boolean | null>(null); // the Camera & move section, once toggled
  const chosen = chosenKeyframe(show, id);
  const videos = takesOf(show, id, "video");
  const pickedVideo = videos.find((take) => takeName(take.id) === shot.select?.video);
  const cam = shot.camera || {};
  // A reference render follows a pin video, which only the stage records.
  const stageNext = labRoute && cam.render === "reference" && !shot.reference_video;
  const step: Step = picked || (stageNext ? "stage" : chosen ? "video" : "keyframe");
  const kinds = step === "video" ? ["video", "audio"] : ["keyframe"]; // the takes of this step
  const strip = stripOrder(show, id).filter((row) => kinds.includes(row.kind));
  const clicked = current ? show.takes[current] : undefined;
  const take =
    (clicked && kinds.includes(clicked.kind) ? clicked : undefined) ||
    (step === "video" ? pickedVideo || videos[0] || strip[0] : chosen || shownKeyframe(show, id));
  // An audio take plays over the shot's picture: the chosen video, else the keyframe it shows.
  const audioTake = take?.kind === "audio" ? take : null;
  const picture = audioTake ? pickedVideo || videos[0] || chosen || shownKeyframe(show, id) : take;
  /** The URL of a take's file; "" for one that the engine reports missing, which is never asked for (COREPRODUC-882). */
  const src = (row?: OlfTake) => (row?.file && !mediaMissing(show, row) ? fileUrl(show.path, row.file) : "");
  const comparing = compare && step === "keyframe" && strip.length > 1; // the Keyframe step's strip is its keyframes
  const approvedVideo = videos.some((row) => row.status === "approved"); // Next shot and Open Cut wait for one
  const layoutShown = !comparing && !picture?.file && Boolean(shot.storyboard); // the preview shows the 3D layout
  const camOpen = camPick ?? !labRoute; // open by default only on a host with no Stage
  const [pictureVideo, setPictureVideo] = useState<HTMLVideoElement | null>(null); // the muted video under a dialogue take
  useSyncAudioVideo(audioTake ? media : null, pictureVideo);
  const asking = staleTakes(show, id);
  // The banner explains the take on screen when it is stale, else the first one that asks for a new take.
  const banner = take?.stale ? take : asking[0];
  const resolved = (detail?.resolved || {}) as OlfData;
  const origins = detail?.origins;
  const location = resolved.location as OlfData | undefined;
  const lenses = ((show.style?.data.lenses as string[] | undefined) || []).map(String); // a shot may use only these
  // An engine move: the frame moves over the chosen keyframe, with no video model ($0).
  const engineMove = cam.render === "engine";
  const template = findEntry(show, cam.template?.id);
  const menu = cameraworkMenu(show, library);
  const camerawork = usePick(cam.template?.id, onCamerawork); // shows a pick while it saves
  /** A camera field that the template fills says so; a value typed here goes in the shot and wins. */
  const from = (field: string) => (origins?.camera_fields?.[field]?.startsWith("cam/") ? " · template" : "");
  // A shot animates from a keyframe when a control points at one (control.first_frame: keyframe),
  // and an engine move has only the keyframe to move.
  const needs = Object.values(shot.control || {}).includes("keyframe") || engineMove || cam.render === "reference";
  const canVideo = !needs || Boolean(chosen);
  const plans = detail?.plans;
  const next: RenderKind = step === "video" ? "video" : "keyframe"; // this step's render
  const videoModelRouted = plans?.video.plan?.find((row) => row.node === "video")?.model;
  const spoken = takesOf(show, id, "audio");
  const choice = plans?.video.choices?.find((row) => row.id === videoModel);
  const voiceChoice = plans?.audio?.choices?.find((row) => row.id === voiceModel);
  const voiceRouted = plans?.audio?.plan?.[0]?.model;
  // A reference video with no routed model (hosted): picking a model in the menu clears it.
  const planError = plans?.keyframe.error || (choice ? "" : plans?.video.error);
  // Only a pick to make (COREPRODUC-793): a hint, and no "0 credits" line, not a red error.
  const waiting = !plans?.keyframe.error && !choice && Boolean(plans?.video.pick);
  // A keyframe render draws `draws` variations, each at the keyframe price; a picked video model
  // replaces the routed one's price.
  // A step on the person's own account (COREPRODUC-615) costs 0 credits: `own` lists what the
  // account pays, in its unit, and `total` stays in the page's unit.
  const own = (kind: RenderKind): OlfOwnStep[] => {
    const steps = plans?.[kind]?.own || [];
    if (kind === "video" && choice) {
      const other = steps.filter((row) => row.node !== "video");
      return isOwnChoice(choice) ? [...other, { node: "video", model: choice.id, amount: choice.amount, currency: choice.currency || "" }] : other;
    }
    // A picked dialogue model speaks every line: its row is the price of all the lines (COREPRODUC-789).
    if (kind === "audio" && voiceChoice) {
      return isOwnChoice(voiceChoice) ? [{ node: "audio", model: voiceChoice.id, amount: voiceChoice.amount, currency: voiceChoice.currency || "" }] : [];
    }
    return kind === "keyframe" ? steps.map((row) => ({ ...row, amount: row.amount * draws })) : steps;
  };
  const total = (kind: RenderKind) => {
    if (kind === "video" && choice) {
      const other = (plans?.video.plan || []).filter((row) => row.node !== "video" && !(plans?.video.own || []).some((step) => step.node === row.node));
      return other.reduce((sum, row) => sum + row.amount, 0) + (isOwnChoice(choice) ? 0 : choice.amount);
    }
    if (kind === "audio" && voiceChoice) return isOwnChoice(voiceChoice) ? 0 : voiceChoice.amount;
    return (plans?.[kind]?.total || 0) * (kind === "keyframe" ? draws : 1);
  };
  const unpriced = (kind: RenderKind) =>
    kind === "audio" && voiceChoice
      ? voiceChoice.unpriced ? [voiceChoice.id] : []
      : kind === "video" && choice
      ? [...(plans?.video.unpriced || []).filter((id) => id !== videoModel && id !== videoModelRouted), ...(choice.unpriced ? [choice.id] : [])]
      : plans?.[kind]?.unpriced;
  const go = (kind: RenderKind, yes: boolean) =>
    onRender(kind, yes, kind === "keyframe" ? draws : 1, (kind === "video" ? choice : kind === "audio" ? voiceChoice : undefined)?.id, total(kind));

  // Blur-saved fields: explicit user drafts stay in `dirty` (separate from show reloads) so an in-flight
  // reload never overwrites a newer queued edit, while an explicit restore to the saved text still saves.
  const typed = useRef<Partial<Record<Typed, HTMLInputElement | HTMLTextAreaElement | null>>>({});
  const dirty = useRef<Partial<Record<Typed, string>>>({});
  const sent = useRef<Partial<Record<Typed, string>>>({}); // a save in flight: blur, then Render, writes once
  const saving = useRef<Promise<unknown>[]>([]);
  const savedTyped = (name: Typed) => (name === "description" ? shot.description || "" : name === "duration" ? secondsText(shot.duration) : String(cam.amount ?? ""));
  useEffect(() => {
    for (const name of ["description", "duration", "amount"] as Typed[]) {
      const el = typed.current[name];
      if (el && !(name in dirty.current) && !(name in sent.current)) el.value = savedTyped(name);
    }
  }, [shot.description, shot.duration, cam.amount]);
  /**
   * Save one typed field if the user changed it (the blur handler calls this).
   *
   * Args:
   *   name: The field: description, duration (Length) or amount (the camera's).
   *
   * Returns:
   *   The save, or undefined when there is nothing new to write.
   */
  function saveTyped(name: Typed): Promise<unknown> | undefined {
    if (!(name in dirty.current)) return undefined;
    const text = dirty.current[name]!;
    delete dirty.current[name];
    const was = savedTyped(name);
    const pending = name in sent.current;
    if ((!pending && text === was) || (pending && text === sent.current[name]) || (!text && name !== "amount")) return undefined;
    sent.current[name] = text;
    console.info("[shows] save typed field", { shot: id, field: name, text });
    const prev = saving.current.slice();
    const save = Promise.all(prev)
      .then(() => onEdit({ [name]: name === "amount" ? text || null : text }))
      .then((out) => {
        if (sent.current[name] === text) delete sent.current[name];
        if (out === null && typed.current[name] && !(name in dirty.current) && !(name in sent.current)) {
          typed.current[name]!.value = savedTyped(name);
        }
        return out;
      })
      .finally(() => {
        if (sent.current[name] === text) delete sent.current[name];
        saving.current = saving.current.filter((one) => one !== save);
      });
    saving.current.push(save);
    return save;
  }
  /** Claim any unsaved user drafts, wait for pending blur saves, then write remaining changes in one serialized edit. */
  async function flushTyped(): Promise<boolean> {
    const drafts: Partial<Record<Typed, string>> = {};
    for (const name of ["description", "duration", "amount"] as Typed[]) {
      if (!(name in dirty.current)) continue;
      const text = dirty.current[name]!;
      delete dirty.current[name];
      const was = savedTyped(name);
      const pending = name in sent.current;
      if ((!pending && text === was) || (pending && text === sent.current[name]) || (!text && name !== "amount")) continue;
      drafts[name] = text;
    }
    if (saving.current.length) {
      const outs = await Promise.all(saving.current.slice());
      if (!outs.every((out) => out !== null)) return false;
    }
    const names = Object.keys(drafts) as Typed[];
    if (!names.length) return true;
    const batch: Record<string, string | null> = {};
    for (const name of names) {
      const text = drafts[name]!;
      sent.current[name] = text;
      batch[name] = name === "amount" ? text || null : text;
    }
    console.info("[shows] flush typed fields before render", { shot: id, fields: names });
    const save = onEdit(batch).finally(() => {
      names.forEach((name) => {
        if (sent.current[name] === drafts[name]) delete sent.current[name];
      });
      saving.current = saving.current.filter((one) => one !== save);
    });
    saving.current.push(save);
    return (await save) !== null;
  }

  const directions = DIRECTIONS[cam.move || ""];
  /**
   * The shot camera's lens, move and presets. In the Stage's side column (the lab plays and records them)
   * with Render; in the Keyframe and Video side column as the collapsed "Camera & move" section, without
   * Render (the Video step's render box has it), so a person who skips the optional Stage can still set them.
   *
   * Args:
   *   stage: The Stage step's copy: it has the Render field (no Step 1 <-> 3 trap for a reference render).
   */
  const cameraFields = (stage: boolean) => (
    <div className="olf-camera" data-testid="shot-camera">
      <span className="olf-label">Shot camera</span>
      {/* The move's live preview: the same math as the 3D stage, so it shows the move before any try
          (a fixed 35mm medium-wide view, so every shot's preview reads the same). */}
      <MovePreview move={{ move: cam.move, direction: cam.direction, amount: cam.amount, ease: cam.ease }} testId="shot-move-preview" />
      <div className="olf-grid2">
        <Field label="Lens">
          <Pick value={cam.lens} options={lenses} blank disabled={locked} onPick={(v) => onEdit({ lens: v })} label="Lens" testId="shot-lens" />
        </Field>
        <Field label={`Move${from("move")}`}>
          <Pick value={cam.move} options={MOVES} blank disabled={locked} onPick={(v) => onEdit({ move: v })} label={`Move${from("move")}`} testId="shot-move" />
        </Field>
        <Field label={`Amount${from("amount")}`}>
          <input
            ref={(el) => void (typed.current.amount = el)}
            className="olf-input"
            type="number"
            min={0.01}
            max={5}
            step={0.05}
            defaultValue={cam.amount ?? ""}
            disabled={locked}
            onChange={(event) => void (dirty.current.amount = event.currentTarget.value.trim())}
            onBlur={() => void saveTyped("amount")}
            title="Push and pull: the part of the frame the move removes. Pan and tilt: travel in frame widths. Shake: its size."
            aria-label={`Amount${from("amount")}`}
            data-testid="shot-amount"
          />
        </Field>
        <Field label={`Ease${from("ease")}`}>
          <Pick value={cam.ease} options={EASES} blank disabled={locked} onPick={(v) => onEdit({ ease: v })} label={`Ease${from("ease")}`} testId="shot-ease" />
        </Field>
        {directions ? (
          <Field label={`Direction${from("direction")}`}>
            <Pick value={cam.direction} options={directions} blank disabled={locked} onPick={(v) => onEdit({ direction: v })} label={`Direction${from("direction")}`} testId="shot-direction" />
          </Field>
        ) : null}
        {/* Also in the Video step: a reference render needs the stage's pin video (no Step 1 <-> 3 trap). */}
        {stage ? (
          <Field label={`Render${from("render")}`}>
            <RenderPick value={cam.render} disabled={locked} onPick={(v) => onEdit({ render: v })} label={`Render${from("render")}`} />
          </Field>
        ) : null}
      </div>
      <Field label="Move preset">
        <select className="olf-input" disabled={locked} aria-label="Move preset" data-testid="shot-camerawork" {...camerawork}>
          <option value="">—</option>
          {menu.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.rows.map((row) => (
                <option key={row.value} value={row.value}>
                  {row.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {/* The visual picker sets the same preset as the menu (usePick's pending pulse included). */}
        <PresetPicker menu={menu} value={camerawork.value} disabled={locked} onPick={(next) => camerawork.onChange({ target: { value: next } } as ChangeEvent<HTMLSelectElement>)} />
        {template ? (
          <span className="olf-small-text" data-testid="camerawork-intent">
            {template.data.intent}{" "}
            <button type="button" className="olf-link" onClick={() => onOpenEntry(template.id)}>
              {template.id}
            </button>
          </span>
        ) : null}
      </Field>
    </div>
  );
  const shown_ = pickedVideo || videos[0];
  const steps: [Step, string, string][] = [
    ...(labRoute ? [["stage", "Stage", used ? `try ${used.try} used` : cam.render === "reference" ? "needed for a reference render" : "optional"] as [Step, string, string]] : []),
    ["keyframe", "Keyframe", chosen ? `${takeName(chosen.id)} chosen` : "none chosen yet"],
    ["video", "Video", shown_ ? `${takeName(shown_.id)} · ${shown_.status}` : "none yet"],
  ];

  function renderButton(kind: RenderKind, label: string, primary: boolean) {
    const plan = plans?.[kind];
    const picked = kind === "video" && Boolean(choice); // a picked model plans its own step
    const blocked = Boolean(busy) || locked || !plan || (Boolean(plan.error) && !picked) || (kind === "video" && !canVideo);
    return (
      <button
        type="button"
        className={primary ? "run olf-grow" : "ghost olf-grow"}
        disabled={blocked}
        onClick={async () => {
          if (!(await flushTyped())) return; // a typed edit did not save: render nothing on the old text
          if (total(kind) || unpriced(kind)?.length || own(kind).length) setConfirm(kind);
          else go(kind, false);
        }}
        data-testid={`render-${kind}`}
      >
        {busy === kind ? "Rendering…" : label}
      </button>
    );
  }

  /**
   * Use a scene lab try as the keyframe layout, then go on to the Keyframe step: a saved layout is
   * what the next keyframe follows. A reference render goes to the step the shot needs next instead
   * (it stays on the Stage until the pin video is saved).
   */
  function useLayout(n: number, draw: () => Promise<Drawn>, pin?: string) {
    return onStoryboard(draw, n, pin).then((out) => {
      if (!out) return out; // the save failed: its notice shows, and the person stays on the Stage
      const next = cam.render === "reference" ? null : "keyframe";
      console.info("[shows] used try as keyframe layout", { shot: id, try: n, step: next || "auto" });
      if (onStaged) onStaged();
      else setStep(next);
      return out;
    });
  }

  function ask(kind: RenderKind) {
    const what = kind === "audio" ? "the dialogue" : kind === "keyframe" && draws > 1 ? `${draws} keyframes` : `this ${kind}`;
    return (
      <Confirm
        text={spendText(total(kind), unpriced(kind), what, own(kind))}
        onYes={() => {
          go(kind, true);
          setConfirm(null);
        }}
        onNo={() => setConfirm(null)}
      />
    );
  }

  const lab = <SceneLab show={show} id={id} locked={locked} onUse={useLayout} camera={cameraFields(true)} onCopy={onCopy} />;
  if (onStaged) return lab;
  return (
    <section className="olf-shot" data-testid="shot-page" data-shot={id}>
      {banner ? <StaleNote show={show} take={banner} others={asking.filter((row) => row.id !== banner.id)} locked={locked} className="olf-stale-banner" keep={`Keep ${takeName(banner.id)} anyway`} onExplain={onExplain} onKeep={onKeep} /> : null}
      {steps.length ? (
        <nav className="olf-steps" aria-label="Steps of this shot" data-testid="shot-steps">
          {steps.map(([key, label, state], index) => (
            <button key={key} type="button" className="olf-step" aria-current={step === key ? "step" : undefined} onClick={() => setStep(key)} data-testid={`shot-step-${key}`}>
              <span className="olf-step-n">{index + 1}</span>
              <span>
                <b>{label}</b>
                <span className="muted olf-small-text">{state}</span>
              </span>
            </button>
          ))}
        </nav>
      ) : null}
      {step === "stage" ? (
        lab
      ) : (
        <div className="olf-shot-grid">
          <div className="olf-shot-main">
            {comparing ? (
              // Compare (2+ keyframes): every keyframe side by side, each with its own Approve.
              <div className="olf-compare" data-testid="keyframe-compare-grid">
                {strip.map((row) => (
                  <figure key={row.id} className={`olf-compare-item${take?.id === row.id ? " on" : ""}${shot.select?.keyframe === takeName(row.id) ? " chosen" : ""}`}>
                    <button type="button" className="olf-compare-media" onClick={() => setCurrent(row.id)} aria-label={`Show ${takeName(row.id)}`}>
                      {src(row) ? <img src={src(row)} alt="" /> : <span className="muted">No file for {takeName(row.id)}</span>}
                    </button>
                    <figcaption>
                      <code>{takeName(row.id)}</code>
                      <StatusPill status={row.status} />
                      {row.stale ? <StalePill /> : null}
                      <button type="button" className="olf-chip-btn" aria-pressed={row.status === "approved"} onClick={() => onApprove(row)} data-testid="compare-approve">
                        {row.status === "approved" ? "Approved" : "Approve"}
                      </button>
                    </figcaption>
                  </figure>
                ))}
              </div>
            ) : (
              <div className="olf-preview" data-testid="shot-preview">
              {picture?.file && !src(picture) ? (
                <span className="olf-preview-ph" data-testid="shot-missing">No file for {takeName(picture.id)}</span>
              ) : picture?.file && picture.kind === "video" ? (
                <video
                  key={picture.id}
                  ref={audioTake ? setPictureVideo : setMedia}
                  src={src(picture)}
                  muted={Boolean(audioTake)}
                  loop
                  playsInline
                />
              ) : picture?.file ? (
                <img src={src(picture)} alt="" />
              ) : shot.storyboard ? (
                // The 3D pin frame from the stage: the layout the next keyframe follows, not the flat pills.
                <>
                  <img src={`${fileUrl(show.path, shot.storyboard)}&v=${String(shot.control?.storyboard || "").slice(6, 18)}`} alt="3D layout of this shot" data-testid="shot-preview-layout" />
                  <span className="olf-pills-tag">3D layout: no keyframe yet</span>
                </>
              ) : shot.pills?.start.length ? (
                <>
                  <PillFrame pills={shot.pills} />
                  <span className="olf-pills-tag">{audioTake ? "Dialogue only: pills until a keyframe" : "Pills: no keyframe yet"}</span>
                </>
              ) : (
                <span className="olf-preview-ph">
                  <b>{framingShort(shot.camera)}</b>
                  <span>{audioTake ? "Dialogue only: no picture yet." : step === "video" ? "No video yet: render it from the chosen keyframe." : "No keyframe yet. Draw one: it gives the shot its look."}</span>
                </span>
              )}
              {audioTake && src(audioTake) ? (
                <audio key={audioTake.id} ref={setMedia} src={src(audioTake)} data-testid="take-audio" />
              ) : null}
              {media && (audioTake || picture?.kind === "video") ? <PlayBar media={media} /> : null}
              </div>
            )}
            {take ? (
              <TakeBar
                take={take}
                onApprove={() => onApprove(take)}
                onReject={() => onReject(take)}
                onNextVideo={step === "keyframe" && chosen ? () => setStep("video") : undefined}
                onNextShot={step === "video" && approvedVideo ? onNextShot : undefined}
                onOpenCut={step === "video" && approvedVideo ? onOpenCut : undefined}
              />
            ) : null}
            <div className="olf-strip-head">
              <h3>{step === "video" ? "Video takes" : "Keyframes"}</h3>
              <span className="muted">{step === "video" ? "Video from the chosen keyframe, and the dialogue" : "Approve a keyframe to choose it: it gives the video its look"}</span>
              {step === "keyframe" && strip.length > 1 ? (
                <button type="button" className="olf-chip-btn olf-compare-toggle" aria-pressed={compare} onClick={() => setCompare(!compare)} data-testid="keyframe-compare">
                  Compare
                </button>
              ) : null}
            </div>
            <div className="olf-strip" data-testid="take-strip">
              {strip.length ? (
                strip.map((row) => {
                  const isChosen = shot.select?.[row.kind] === takeName(row.id);
                  return (
                    <button
                      key={row.id}
                      type="button"
                      className={`olf-strip-item${take?.id === row.id ? " on" : ""}${isChosen ? " chosen" : ""}${row.stale ? " is-stale" : ""}`}
                      onClick={() => setCurrent(row.id)}
                      data-testid="strip-take"
                      data-guide={`strip-${row.kind}`}
                      data-take={row.id}
                    >
                      <span className="olf-strip-media">
                        {src(row) && row.kind === "keyframe" ? <img src={src(row)} alt="" /> : null}
                        {src(row) && row.kind === "video" ? (
                          <video src={firstFrameSrc(src(row))} muted playsInline preload="metadata" />
                        ) : null}
                        {row.kind === "audio" ? <span className="olf-strip-len">{row.duration || "audio"}</span> : null}
                        <code>{takeName(row.id)}</code>
                      </span>
                      <span className="olf-strip-meta">
                        <span>{row.kind === "audio" ? "dialogue" : row.kind}</span>
                        <span className={`status-text status-${row.status}`}>{row.stale ? "stale" : row.status}</span>
                      </span>
                    </button>
                  );
                })
              ) : (
                <p className="muted olf-small-text">No takes yet.</p>
              )}
            </div>
            {take ? <TakeDetails take={take} /> : null}
            {detail ? (
              <details className="olf-details" data-testid="engine-details">
                <summary>What the engine sends next</summary>
                <span className="olf-label">References, first is primary</span>
                <div className="ref-row">
                  {detail.references.map((ref) => (
                    <RefThumb key={ref.asset} show={show} file={ref.file} height={64} />
                  ))}
                </div>
                <span className="olf-label">Prompt for the {step === "video" ? "video" : "keyframe"}</span>
                <pre>{detail.prompts[step === "video" ? "video" : "keyframe"]}</pre>
                <dl className="hash-list">
                  {Object.entries(detail.hashes).map(([name, hash]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd title={hash || ""}>{hash ? shortHash(hash) : "needs a chosen keyframe"}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : null}
          </div>

          <aside className="olf-shot-side">
            {/* The step's render first, so New keyframe / Render video and the price stay above the fold. */}
            <section className="olf-panel olf-render" data-testid="render-box">
              {!detail ? (
                <p className={shot.error ? "olf-error" : "muted olf-small-text"}>{shot.error || "Checking the price…"}</p>
              ) : null}
              {step === "video" ? (
                <>
                  <Field label={`Render${from("render")}`}>
                    <RenderPick value={cam.render} disabled={locked} onPick={(v) => onEdit({ render: v })} label={`Render${from("render")}`} />
                  </Field>
                  {engineMove ? (
                    <Field label="Video">
                      <span className="olf-small-text" data-testid="engine-move">
                        <b>Engine move · $0.</b> The frame moves over the chosen keyframe. No video model runs.
                      </span>
                    </Field>
                  ) : (
                    <Field label="Video model">
                      <select
                        className="olf-input"
                        value={videoModel}
                        disabled={locked || !plans?.video.choices?.length}
                        onChange={(event) => setVideoModel(event.target.value)}
                        aria-label="Video model"
                        data-testid="video-model"
                      >
                        <option value="">{autoLabel(videoModelRouted, plans?.video.choices)}</option>
                        {(plans?.video.choices || []).map((row) => (
                          <option key={row.id} value={row.id}>
                            {choiceLabel(row)}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                </>
              ) : null}
              {step === "video" && waiting ? null : <div className="olf-cost">
                <span>Estimated cost{step === "video" ? "" : draws > 1 ? ` (${draws} keyframes)` : " (keyframe)"}</span>
                <b>
                  {costText(total(next), own(next))}
                  {unpriced(next)?.length ? " + no flat price" : ""}
                </b>
              </div>}
              {planError ? <p className={waiting ? "muted olf-small-text" : "olf-error"} data-testid="plan-error">{planError}</p> : null}
              {step === "video" && stageNext ? (
                <button type="button" className="ghost olf-small" onClick={() => setStep("stage")} data-testid="open-stage-pin">
                  Open Stage to record pin video
                </button>
              ) : null}
              {(step === "video" ? plans?.video.notes || [] : []).map((note) => (
                <p key={note} className="olf-warn" data-testid="render-note">
                  {note.slice(0, 1).toUpperCase() + note.slice(1)}.
                </p>
              ))}
              {step === "video" ? (
                <p className="muted olf-small-text" data-testid="render-hint">
                  {!needs
                    ? "This shot animates from text: no control points at a keyframe."
                    : chosen
                      ? cam.render === "reference"
                        ? `Video follows the pin video and takes the chosen keyframe ${takeName(chosen.id)} as its look.`
                        : `${engineMove ? "The engine moves" : "Video animates from"} the chosen keyframe ${takeName(chosen.id)}.`
                      : "Approve a keyframe first: video renders from the chosen keyframe."}
                </p>
              ) : null}
              {step === "video" && chosen?.stale ? (
                <p className="olf-warn">{takeName(chosen.id)} is stale. Draw a new keyframe first, or the video keeps the old look.</p>
              ) : null}
              {step === "keyframe" ? (
                <div className="olf-draws" role="group" aria-label="Keyframes per draw">
                  <span className="olf-label">Keyframes per draw</span>
                  {DRAWS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      className="olf-chip-btn"
                      aria-pressed={draws === n}
                      onClick={() => setDraws(n)}
                      data-testid={`draws-${n}`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              ) : null}
              {confirm && confirm !== "audio" ? (
                ask(confirm)
              ) : (
                <div className="olf-row">
                  {step === "keyframe"
                    ? renderButton("keyframe", draws > 1 ? `${draws} new keyframes` : "New keyframe", true)
                    : renderButton("video", videos.length ? "Re-render video" : "Render video", true)}
                </div>
              )}
            </section>
            {/* Edits write one line of the file that holds the shot (vinci_olf.author.set_shot). */}
            <Field label="Description">
              <textarea
                ref={(el) => void (typed.current.description = el)}
                className="olf-input olf-textarea"
                defaultValue={shot.description}
                disabled={locked}
                onChange={(event) => void (dirty.current.description = event.currentTarget.value.trim())}
                onBlur={() => void saveTyped("description")}
                aria-label="Description"
                data-testid="shot-description"
              />
            </Field>
            {used?.framing ? (
              // The stage decides these: Use writes what the try's camera shows (COREPRODUC-739).
              <Field label="Framing · angle">
                <span className="olf-small-text" data-testid="shot-measured">
                  <b>
                    {say(cam.framing)} · {say(cam.angle)}
                  </b>{" "}
                  · measured from try {used.try}.{" "}
                  <button type="button" className="olf-link" onClick={() => setStep("stage")}>
                    Change in the stage
                  </button>
                </span>
              </Field>
            ) : null}
            <div className="olf-grid2">
              {used?.framing ? null : (
                <>
                  <Field label="Framing">
                    <Pick value={cam.framing} options={FRAMINGS} disabled={locked} onPick={(v) => v && onEdit({ framing: v })} label="Framing" testId="shot-framing" />
                  </Field>
                  <Field label="Angle">
                    <Pick value={cam.angle} options={ANGLES} blank disabled={locked} onPick={(v) => onEdit({ angle: v })} label="Angle" testId="shot-angle" />
                  </Field>
                </>
              )}
              <Field label="Length">
                <input
                  ref={(el) => void (typed.current.duration = el)}
                  className="olf-input"
                  defaultValue={secondsText(shot.duration)}
                  disabled={locked}
                  onChange={(event) => void (dirty.current.duration = event.currentTarget.value.trim())}
                  onBlur={() => void saveTyped("duration")}
                  title="Seconds (3.5s), or seconds+frames at 24 frames a second (3+12 is 3.5 s)"
                  aria-label="Length"
                  data-testid="shot-length"
                />
              </Field>
            </div>
            {/* Lens, move, presets and canvas, also off the optional Stage; closed, so they never crowd the creative fields. */}
            <details className="olf-details olf-camera-details" open={camOpen} onToggle={(event) => event.currentTarget.open !== camOpen && setCamOpen(event.currentTarget.open)} data-testid="shot-camera-details">
              <summary>Camera &amp; move · {[cam.lens, cam.move ? say(cam.move) : null, cam.template ? "preset" : null].filter(Boolean).join(" · ") || "not set"}</summary>
              {camOpen ? cameraFields(false) : null}
              <Field label={`Canvas${from("canvas")}`}>
                <Pick value={cam.canvas} options={CANVASES} blank disabled={locked} onPick={(v) => onEdit({ canvas: v })} label={`Canvas${from("canvas")}`} testId="shot-canvas" />
              </Field>
            </details>
            {shot.pills?.crosses ? (
              <p className="olf-error" data-testid="shot-crosses">
                Crosses the 180° line: {shot.pills.crosses}
              </p>
            ) : null}
            {shot.storyboard || labRoute ? (
              <Field label="Keyframe layout">
                <div className="olf-box olf-storyboard" data-testid="shot-storyboard">
                  {shot.storyboard && !layoutShown ? (
                    <img src={`${fileUrl(show.path, shot.storyboard)}&v=${String(shot.control?.storyboard || "").slice(6, 18)}`} alt="Keyframe layout of this shot" />
                  ) : null}
                  {/* The preview already shows the layout (no keyframe yet): no second copy of it here. */}
                  {layoutShown ? <span className="muted olf-small-text">In the preview: the next keyframe follows it.</span> : null}
                  {/* Which pin is who in the layout the keyframe model follows. */}
                  {shot.storyboard ? <CastLegend show={show} pills={shot.pills?.start || []} /> : <span className="muted">No keyframe layout yet: the keyframe model gets the staging in words only.</span>}
                  {shot.reference_video ? (
                    // The pin video a `render: reference` video follows (COREPRODUC-732).
                    <video
                      src={`${fileUrl(show.path, shot.reference_video)}&v=${String(shot.control?.reference_video || "").slice(6, 18)}`}
                      muted
                      loop
                      autoPlay
                      playsInline
                      aria-label="Pin video of this shot"
                      title="The pin video: a reference render follows its camera path and timing"
                      data-testid="shot-reference-video"
                    />
                  ) : null}
                  {shot.reference_video ? <span className="muted olf-small-text">Pin video · a reference render follows its camera and timing</span> : null}
                  {pinStale.length ? <PinStale fields={pinStale} /> : null}
                  {labRoute ? (
                    <button type="button" className="ghost olf-small" onClick={() => setStep("stage")} data-testid="open-stage">
                      {shot.storyboard ? "Open in the stage" : "Stage the shot in 3D"}
                    </button>
                  ) : null}
                </div>
              </Field>
            ) : null}
            {/* The shot's own cast, props and dialogue, edited in place on both steps (COREPRODUC-831). */}
            <ShotDirection
              show={show}
              id={id}
              detail={detail}
              locked={locked}
              hideBlocking={Boolean(used)}
              onOpenEntry={onOpenEntry}
              onDirection={onDirection}
              onSceneCast={onSceneCast}
              render={
                <>
                  {/* Each line in its speaker's voice (extensions.<provider> of the voice), as one audio take. */}
                  {plans?.audio?.choices?.length ? (
                    <Field label="Dialogue model">
                      <select
                        className="olf-input"
                        value={voiceModel}
                        disabled={locked}
                        onChange={(event) => setVoiceModel(event.target.value)}
                        aria-label="Dialogue model"
                        data-testid="dialogue-model"
                      >
                        <option value="">{autoLabel(voiceRouted, plans.audio.choices)}</option>
                        {plans.audio.choices.map((row) => (
                          <option key={row.id} value={row.id}>
                            {choiceLabel(row)}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : null}
                  {confirm === "audio" ? (
                    ask("audio")
                  ) : (
                    <div className="olf-row">{renderButton("audio", spoken.length ? "Re-render dialogue" : "Render dialogue", false)}</div>
                  )}
                  {/* The model's name and its price on the person's key, not the raw id (COREPRODUC-789). */}
                  {plans?.audio?.plan?.length ? (
                    <span className="muted olf-small-text" data-testid="dialogue-plan">
                      {(voiceChoice || plans.audio.choices?.find((row) => row.id === voiceRouted))?.name || voiceRouted} · {costText(total("audio"), own("audio"))}
                    </span>
                  ) : null}
                  {/* Why Render dialogue is off, e.g. no ElevenLabs key (COREPRODUC-789). */}
                  {plans?.audio?.error ? (
                    <span className="muted olf-small-text" data-testid="dialogue-error">
                      {plans.audio.error}
                    </span>
                  ) : null}
                </>
              }
            />
            {detail ? (
              <Field label={`Inherited from scene ${shot.scene}`}>
                <span className="olf-small-text">
                  {[location ? location.name || location.id : null, location?.variant, resolved.mood ? `mood: ${resolved.mood}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </Field>
            ) : null}
          </aside>
        </div>
      )}
    </section>
  );
}

/** What the page of a shot does in the show: the director's page has the same (`shows-direct.tsx`). */
export type ShotTools = Omit<Parameters<typeof ShotView>[0], "show" | "id" | "onNextShot" | "onOpenCut" | "onStaged"> & {
  /** The last render of the shot when it did not happen: why, and the price it was asked at. */
  refused?: { kind: RenderKind; total: number; why: string };
  /** The director read it. */
  onRefused?: () => void;
};

/**
 * Why a take is stale, what changed since (**See change**), and **Keep**: one line, and the changes below it.
 *
 * Args:
 *   take: The stale take that the line is about. `others`: the other ones that ask for a new take.
 *   className: The look of the line: the editor's banner, or the quiet line of the director's page.
 *   keep: The words of Keep.
 */
export function StaleNote({ show, take, others, locked, className, keep, onExplain, onKeep }: { show: OlfShow; take: OlfTake; others: readonly OlfTake[]; locked: boolean; className: string; keep: string } & Pick<ShotTools, "onExplain" | "onKeep">) {
  const [cause, setCause] = useState<OlfStaleCause | null>(null);
  const [diff, setDiff] = useState(false);
  useEffect(() => {
    let live = true;
    setCause(null);
    setDiff(false);
    onExplain(take.id).then((body) => live && setCause(body)).catch(() => undefined);
    return () => {
      live = false;
    };
    // A reload (new `show`) can change the cause; onExplain is a new function on every render.
  }, [take.id, show]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className={className} role="status" data-testid="stale-banner">
        <span>
          Stale: {plainNames(show, cause?.summary || "an input changed")} after {takeName(take.id)} was rendered.
          {cause && !cause.known ? " The engine kept no inputs for this take, so it cannot say what changed." : ""}
          {others.length ? ` Also stale: ${others.map((row) => takeName(row.id)).join(", ")}.` : ""}
        </span>
        <span className="olf-row">
          {cause?.changes.length ? (
            <button type="button" className="ghost olf-small olf-stale-btn" aria-expanded={diff} onClick={() => setDiff(!diff)} data-testid="see-change">
              See change
            </button>
          ) : null}
          <button type="button" className="ghost olf-small olf-stale-btn" disabled={locked} onClick={() => onKeep(take.id)} data-testid="keep-take">
            {keep}
          </button>
        </span>
      </div>
      {diff && cause ? (
        <table className="olf-diff" data-testid="stale-diff">
          <thead>
            <tr>
              <th>Changed</th>
              <th>Before</th>
              <th>Now</th>
            </tr>
          </thead>
          <tbody>
            {cause.changes.map((row) => (
              <tr key={row.field} title={row.field}>
                <td>{plainNames(show, row.label)}</td>
                <td>{shown(row.before)}</td>
                <td>{shown(row.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  );
}

/** A changed value for people: text as it is, other values as JSON, "—" when absent. */
function shown(value: unknown): string {
  if (value === undefined || value === null) return "—";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * The take on screen and what to do with it, right under the preview: its name and status, Approve and
 * Reject (approving also chooses it), and the next step of the shot, so a decision never ends in a dead end.
 *
 * Args:
 *   take: The take on screen.
 *   onNextVideo: Go to the Video step (a keyframe is chosen).
 *   onNextShot: Open the episode's next shot (an approved video, and a next shot).
 *   onOpenCut: Open the episode's Cut (an approved video).
 */
function TakeBar({
  take,
  onApprove,
  onReject,
  onNextVideo,
  onNextShot,
  onOpenCut,
}: {
  take: OlfTake;
  onApprove: () => void;
  onReject: () => void;
  onNextVideo?: () => void;
  onNextShot?: () => void;
  onOpenCut?: () => void;
}) {
  const approved = take.status === "approved";
  const rejected = take.status === "rejected";
  return (
    <div className="olf-take-bar" data-testid="take-actions">
      <span className="olf-take-bar-name">
        <code>{takeName(take.id)}</code>
        <span className="muted olf-small-text">{take.kind === "audio" ? "dialogue" : take.kind}</span>
        <StatusPill status={take.status} />
        {take.stale ? <StalePill /> : null}
      </span>
      <span className="olf-take-bar-actions">
        <button type="button" className="olf-chip-btn" aria-pressed={approved} onClick={onApprove} data-testid="take-approve" data-guide={`approve-${take.kind}`}>
          {approved ? "Approved" : "Approve"}
        </button>
        <button type="button" className="olf-chip-btn" aria-pressed={rejected} onClick={onReject} data-testid="take-reject">
          {rejected ? "Rejected" : "Reject"}
        </button>
        {onNextVideo ? (
          <button type="button" className="run olf-small" onClick={onNextVideo} data-testid="shot-next-video">
            Continue to Video →
          </button>
        ) : null}
        {onNextShot ? (
          <button type="button" className="run olf-small" onClick={onNextShot} data-testid="shot-next-shot">
            Next shot →
          </button>
        ) : null}
        {onOpenCut ? (
          <button type="button" className={onNextShot ? "ghost olf-small" : "run olf-small"} onClick={onOpenCut} data-testid="shot-open-cut">
            Open Cut →
          </button>
        ) : null}
      </span>
    </div>
  );
}

/** A take's technical details (provider, model, seed, QA, the prompt sent), closed under the take strip. */
function TakeDetails({ take }: { take: OlfTake }) {
  const prov = take.provenance || {};
  const from = take.inputs?.first_frame ? takeName(String(take.inputs.first_frame)) : null;
  const rows: [string, unknown][] = [
    ["Provider", prov.provider],
    ["Model", prov.model],
    ["Seed", prov.seed],
    ["From keyframe", from],
    ["Audio source", take.audio_source],
    // Up to 4 decimals: a dialogue line on an ElevenLabs key costs a fraction of a cent (COREPRODUC-787).
    ["Cost", prov.cost ? `${+Number(prov.cost.amount).toFixed(4)} ${prov.cost.currency}` : null],
    ["Created", prov.created?.replace("T", " ")],
    ["Length", take.duration],
    // The palette check (vinci_olf.qa): does the render keep the forms' colors?
    ...(take.qa || []).map((row): [string, unknown] => [
      `QA ${row.check}`,
      [row.score?.toFixed(2), row.pass === undefined ? null : row.pass ? "pass" : "fail"].filter(Boolean).join(" "),
    ]),
  ];
  return (
    <details className="olf-details olf-take-details" data-testid="take-details">
      <summary>Technical details · {takeName(take.id)}</summary>
      <dl className="olf-prov">
        {rows
          .filter(([, value]) => value !== undefined && value !== null && value !== "")
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{String(value)}</dd>
            </div>
          ))}
      </dl>
      {prov.prompt ? (
        <details className="olf-details">
          <summary>{take.kind === "audio" ? "Lines sent to the voice model" : "Prompt sent to the model"}</summary>
          <pre>{prov.prompt}</pre>
        </details>
      ) : null}
    </details>
  );
}
