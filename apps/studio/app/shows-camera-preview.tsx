"use client";

import { useEffect, useId, useRef, useState } from "react";
import { type Sketch, SKETCH_CAMERA, SKETCH_PINS, moveWords, sketchFrame, sketchPath } from "../lib/camera-sketch";
import { type ShotMove, cameraPose } from "../lib/scenelab";
import type { OlfData, cameraworkMenu } from "../lib/shows";
import { useOlfRoute } from "./shows-api";

const [W, H] = [160, 90]; // the viewfinder in viewBox units (16:9)
const LOOP = 2.8; // seconds a loop takes: hold 0.4 s, move 1.8 s, hold 0.6 s
const PINS = ["#e3261f", "#ffe600"]; // the first two pin stripes (red, yellow)
const PLAN = { k: 1, x: -11, z: -3, size: 22 }; // the floor plan inset: px a metre, its corner, its side

/** True when the person asks for less motion (`prefers-reduced-motion`); follows changes. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const on = () => setReduced(query.matches);
    on();
    query.addEventListener("change", on);
    return () => query.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** One frame of the preview world: the grid and box as lines, and each person as a striped pin
 * with the white facing dot. A ghost (the start frame) is dashed and has no fill. */
function Frame({ sketch, id, ghost }: { sketch: Sketch; id: string; ghost?: boolean }) {
  return (
    <g className={ghost ? "move-preview-ghost" : undefined}>
      {sketch.lines.map(([x1, y1, x2, y2], i) => (
        <line key={i} x1={x1 * W} y1={y1 * H} x2={x2 * W} y2={y2 * H} />
      ))}
      {sketch.pins.map((pin, i) => {
        const [h, w] = [(pin.y - pin.top) * H, Math.max(pin.w * W, 1.5)];
        return (
          <g key={i} className="move-preview-pin">
            <rect x={pin.x * W - w / 2} y={pin.top * H} width={w} height={h} rx={w / 2} fill={ghost ? "none" : `url(#${id}-s${i})`} stroke={PINS[i]} />
            {ghost ? null : <circle cx={pin.x * W} cy={pin.top * H + h * 0.08} r={Math.max(w * 0.13, 0.6)} fill="#fff" />}
          </g>
        );
      })}
    </g>
  );
}

/**
 * A live mini-preview of a camera move (no video file): a 16:9 viewfinder over a small world of a
 * floor grid, a box and two pins, played by the same `cameraPose` and `ease` math as the scene lab,
 * plus a floor plan of the camera's way. It loops (hold, move, hold); `handheld` drifts and `shake`
 * jitters. At rest (`active` false) or under `prefers-reduced-motion` it holds the end frame over a
 * dashed start frame, with arrows from start to end.
 *
 * @param move The camera words: move, direction, amount, ease, lens.
 * @param active Play the loop (a preset card plays only on hover or focus).
 */
export function MovePreview({ move, active = true, testId = "move-preview" }: { move: ShotMove & { lens?: string }; active?: boolean; testId?: string }) {
  const reduced = useReducedMotion();
  const live = active && !reduced;
  const [u, setU] = useState(0); // loop time, 0..1
  useEffect(() => {
    if (!live) return;
    let frame = 0;
    const begin = performance.now();
    const step = (now: number) => {
      setU((((now - begin) / 1000) % LOOP) / LOOP);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [live]);
  const id = `mp${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const words = moveWords(move);
  const t = live ? Math.min(Math.max((u * LOOP - 0.4) / 1.8, 0), 1) : 1;
  const now = sketchFrame(move, t, W / H, live ? u : 0.3);
  const start = live ? null : sketchFrame(move, 0, W / H, 0);
  const path = sketchPath(move).map(([x, z]) => [(x - PLAN.x) * PLAN.k, (z - PLAN.z) * PLAN.k]);
  // The start → end arrows for the still frame: the first pin's travel, or its growth (push) or shrink (pull).
  const [a, b] = [start?.pins[0], now.pins[0]];
  const grow = a && b ? (b.y - b.top) / Math.max(a.y - a.top, 1e-6) : 1;
  const scaled = Math.abs(grow - 1) > 0.1; // a push or a pull: corner arrows say it better than a travel arrow
  const travel = !scaled && a && b && Math.hypot((b.x - a.x) * W, (b.top - a.top) * H) > 4;
  return (
    <span className="move-preview" data-testid={testId} data-move={move.move || "static"} data-live={live ? "1" : "0"}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Camera move preview: ${words}`}>
        <defs>
          {PINS.map((color, i) => (
            <pattern key={color} id={`${id}-s${i}`} patternUnits="userSpaceOnUse" width={3} height={3} patternTransform="rotate(45)">
              <rect width={1.5} height={3} fill={color} />
              <rect x={1.5} width={1.5} height={3} fill="#141414" />
            </pattern>
          ))}
          <marker id={`${id}-arrow`} viewBox="0 0 6 6" refX={5} refY={3} markerWidth={5} markerHeight={5} orient="auto-start-reverse">
            <path d="M0,0 L6,3 L0,6 z" className="move-preview-head" />
          </marker>
        </defs>
        <rect width={W} height={H} className="move-preview-bg" />
        {start ? <Frame sketch={start} id={id} ghost /> : null}
        <Frame sketch={now} id={id} />
        {a && b && travel ? (
          <line x1={a.x * W} y1={((a.y + a.top) / 2) * H} x2={b.x * W} y2={((b.y + b.top) / 2) * H} className="move-preview-arrow" markerEnd={`url(#${id}-arrow)`} data-testid="move-preview-arrow" />
        ) : null}
        {!live && scaled
          ? // Corner arrows: out for a push (the frame tightens), in for a pull.
            // Top-right sits left of the floor-plan inset (.move-preview-plan) so they never overlap.
            [
              [14, 10, -1, -1],
              [W - PLAN.size - 16, 10, 1, -1],
              [14, H - 10, -1, 1],
              [W - 14, H - 10, 1, 1],
            ].map(([x, y, dx, dy], i) => {
              const [k, out] = [7, grow > 1];
              const [x1, y1, x2, y2] = out ? [x, y, x + dx * k, y + dy * k] : [x + dx * k, y + dy * k, x, y];
              return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className="move-preview-arrow" markerEnd={`url(#${id}-arrow)`} data-testid="move-preview-arrow" />;
            })
          : null}
        {/* The floor plan from above: the pins, the camera's way (arrow) and where it aims now. */}
        <g className="move-preview-plan" transform={`translate(${W - PLAN.size - 4} 4)`}>
          <rect width={PLAN.size} height={PLAN.size} rx={2} />
          {SKETCH_PINS.map((pin, i) => (
            <circle key={i} cx={(pin.at[0] - PLAN.x) * PLAN.k} cy={(pin.at[2] - PLAN.z) * PLAN.k} r={1.1} fill={PINS[i]} />
          ))}
          {Math.hypot(path[path.length - 1][0] - path[0][0], path[path.length - 1][1] - path[0][1]) > 0.5 ? (
            <polyline points={path.map((p) => p.join(",")).join(" ")} className="move-preview-way" markerEnd={`url(#${id}-arrow)`} />
          ) : null}
          <PlanCamera move={move} t={t} />
        </g>
      </svg>
      <span className="move-preview-words">{words}</span>
    </span>
  );
}

/** The camera on the floor plan at time `t` (as `cameraPose` places it): a dot, and a short line toward its aim. */
function PlanCamera({ move, t }: { move: ShotMove & { lens?: string }; t: number }) {
  const { at, looks_at } = cameraPose(SKETCH_CAMERA, move, t, W / H);
  const [dx, dz] = [looks_at[0] - at[0], looks_at[2] - at[2]];
  const n = Math.hypot(dx, dz) || 1;
  const [x, y] = [(at[0] - PLAN.x) * PLAN.k, (at[2] - PLAN.z) * PLAN.k];
  return (
    <>
      <line x1={x} y1={y} x2={x + (dx / n) * 6} y2={y + (dz / n) * 6} className="move-preview-aim" />
      <circle cx={x} cy={y} r={1.5} className="move-preview-cam" />
    </>
  );
}

type Menu = ReturnType<typeof cameraworkMenu>;

/** A preset's card: its move playing on hover or focus, its name and notation, its intent, and
 * whether the engine moves it at $0 or a model renders it. A host (no `/olf/previs`) refuses engine
 * moves, so there the badge says "Local only" instead of "$0 engine" (COREPRODUC-834). */
function PresetCard({ value, data, selected, onPick }: { value: string; data: OlfData; selected: boolean; onPick: () => void }) {
  // Hover and focus apart: the move plays while either holds (CodeRabbit on #861).
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const cam = (data.camera || {}) as OlfData;
  const engine = cam.render === "engine";
  const local = useOlfRoute("/olf/previs"); // the local engine; a host serves no previs
  const localOnlyHint = engine && !local ? "An engine move renders at $0 in the local Studio. Here, set camera.render to model to render it." : undefined;
  return (
    <button
      type="button"
      className="preset-card"
      aria-pressed={selected}
      aria-description={localOnlyHint}
      onClick={onPick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      data-testid="camerawork-card"
      data-value={value}
    >
      <MovePreview move={{ move: cam.move, direction: cam.direction, amount: cam.amount, ease: cam.ease }} active={hover || focus} testId="camerawork-card-preview" />
      <span className="preset-name">
        <b>{String(data.name || value)}</b>
        {data.notation ? <span className="muted"> · {String(data.notation)}</span> : null}
      </span>
      <span className="muted olf-small-text">{String(data.intent || "")}</span>
      <span
        className={`chip preset-badge${engine && local ? " is-engine" : ""}`}
        data-testid="camerawork-card-badge"
        title={localOnlyHint}
      >
        {engine ? (local ? "$0 engine" : "Local only") : "Model"}
      </span>
      {localOnlyHint ? (
        <span className="muted olf-small-text preset-hint" role="note" data-testid="camerawork-card-hint">
          {localOnlyHint}
        </span>
      ) : null}
    </button>
  );
}

/**
 * The visual move preset picker: **Browse presets** opens a dialog of preset cards grouped as the
 * menu groups them (the show's own, then the library by family), each with its move's live preview.
 * **None** clears the preset. Keyboard: the picked card (else the first) takes the focus, Escape or
 * the backdrop closes it, and the focus goes back to the button.
 *
 * @param menu The groups of `cameraworkMenu`.
 * @param value The shot's preset (`camera.template.id`), "" for none.
 * @param onPick Called with the picked preset, "" for none.
 */
export function PresetPicker({ menu, value, disabled, onPick }: { menu: Menu; value: string; disabled?: boolean; onPick: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    (panel.current?.querySelector<HTMLElement>('[aria-pressed="true"]') || panel.current?.querySelector<HTMLElement>(".preset-card"))?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") return close();
      if (event.key !== "Tab" || !panel.current) return;
      // Keep Tab inside the dialog (it is modal): wrap from the last control to the first, and back.
      const all = [...panel.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
      const [first, last] = [all[0], all[all.length - 1]];
      const inside = panel.current.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const choose = (next: string) => {
    console.info("[shows] move preset picked", { from: value || null, to: next || null });
    close();
    if (next !== value) onPick(next);
  };
  return (
    <>
      <button ref={button} type="button" className="ghost olf-small" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} data-testid="shot-camerawork-browse">
        Browse presets
      </button>
      {open ? (
        <div className="preset-backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
          <div ref={panel} className="olf-panel preset-picker" role="dialog" aria-modal="true" aria-label="Move presets" data-testid="camerawork-picker">
            <header>
              <h3>Move presets</h3>
              <span className="muted olf-small-text">Hover or focus a card to play its move.</span>
              <button type="button" className="ghost olf-small" onClick={close} aria-label="Close move presets">
                ×
              </button>
            </header>
            <button type="button" className="preset-card preset-none" aria-pressed={!value} onClick={() => choose("")} data-testid="camerawork-none">
              <b>None</b>
              <span className="muted olf-small-text">No preset: the shot keeps its own move fields.</span>
            </button>
            {menu.map((group) => (
              <section key={group.label}>
                <h4 className="olf-label">{group.label}</h4>
                <div className="preset-grid">
                  {group.rows.map((row) => (
                    <PresetCard key={row.value} value={row.value} data={row.data} selected={row.value === value} onPick={() => choose(row.value)} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}
