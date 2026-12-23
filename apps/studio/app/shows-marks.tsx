"use client";

import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useRef } from "react";
import { type OlfMark, type OlfNote, noteCovers } from "../lib/shows";

/**
 * Agent marks in the director view (COREPRODUC-886, 888). An agent puts numbered boxes and arrows on a
 * frame with `vinci.olf_annotate`, as a message in a review thread (`GET /olf/threads`); the picture
 * shows the marks of one note at a time, and the thread list beside the viewer has the words
 * (shows-threads.tsx). A director's point is drawn the same way. A mark never changes a take, its
 * state or the cut.
 */

/** The note the person picked in the list or on the picture, and its mark that shows its label (0: none). */
export type Picked = { note: string; n: number } | null;

/** The note whose marks are on the picture: the picked one, else the newest one that is not hidden (or settled). */
export function shownNote(notes: readonly OlfNote[], picked: Picked, take: string, offset: number): OlfNote | undefined {
  const here = notes.filter((note) => !note.hidden && noteCovers(note, take, offset) && (!note.settled || note.id === picked?.note));
  return here.find((note) => note.id === picked?.note) || here[0];
}

/** The marks of one note over the picture. Only the number tags take a press; the rest still plays or pauses. */
export function MarkLayer({ note, picked, onPick, children }: { note: OlfNote; picked: Picked; onPick: (picked: Picked) => void; /** On the picture too: the boxes that can still change (`BoxEdit`). */ children?: ReactNode }) {
  const [wide, high] = note.size;
  const head = Math.max(wide, high) * 0.022;
  const active = picked?.note === note.id ? note.marks.find((mark) => mark.n === picked.n) : undefined;
  const line = (mark: OlfMark) => {
    const [x, y] = [mark.x * wide, mark.y * high];
    if (mark.kind === "box") return `M${x} ${y}h${mark.w * wide}v${mark.h * high}h${-mark.w * wide}z`;
    if (mark.kind === "point") return `M${x - head} ${y}a${head} ${head} 0 1 0 ${2 * head} 0a${head} ${head} 0 1 0 ${-2 * head} 0`; // a ring round the place
    const [tipX, tipY] = [mark.x2 * wide, mark.y2 * high];
    const turn = Math.atan2(tipY - y, tipX - x);
    const side = (by: number) => `M${tipX} ${tipY}L${tipX + head * Math.cos(turn + by)} ${tipY + head * Math.sin(turn + by)}`;
    return `M${x} ${y}L${tipX} ${tipY}${side(2.6)}${side(-2.6)}`;
  };
  /** The number nearest to the press: the 44 px targets of two close numbers overlap. A key press has no place. */
  const nearest = (event: MouseEvent<HTMLElement>, own: OlfMark) => {
    if (!event.detail) return own;
    const far = [...(event.currentTarget.parentElement?.querySelectorAll(".olf-mark-tag") || [])].map((tag) => {
      const box = tag.getBoundingClientRect();
      return Math.hypot(box.x + box.width / 2 - event.clientX, box.y + box.height / 2 - event.clientY);
    });
    return note.marks[far.indexOf(Math.min(...far))] || own;
  };
  /** Keep the label inside the viewer (a tall picture is too narrow for it), so it covers no control around it. */
  const inside = (label: HTMLSpanElement | null) => {
    const viewer = label?.closest(".olf-marks");
    if (!label || !viewer) return;
    label.style.translate = "";
    const [box, pic] = [label.getBoundingClientRect(), viewer.getBoundingClientRect()];
    const shift = (from: number, to: number, min: number, max: number) => (from < min ? min - from : Math.min(max - to, 0));
    label.style.translate = `${shift(box.left, box.right, pic.left, pic.right)}px ${shift(box.top, box.bottom, pic.top, pic.bottom)}px`;
  };
  // The label goes above the number when it has room there, so it does not cover what the mark is about.
  const up = active && (active.kind === "arrow" && active.y2 < active.y ? active.y > 0.8 : active.y > 0.15);
  // A number at an edge moves inside, as on the agent's own copy: a control below the picture keeps its presses.
  const edge = (at: number) => `clamp(15px, ${at * 100}%, 100% - 15px)`;
  const place = (mark: OlfMark) => ({ left: edge(mark.x), top: edge(mark.y) });
  return (
    <div className="olf-marks" data-testid="agent-marks" data-note={note.id}>
      {/* The same box as the picture (`object-fit: contain`), so a fraction lands on its place. */}
      <div style={{ aspectRatio: `${wide} / ${high}`, width: `min(100cqw, 100cqh * ${wide / high})` }}>
        <svg viewBox={`0 0 ${wide} ${high}`} aria-hidden>
          {note.marks.map((mark) => (
            <g key={mark.n} className={active && active !== mark ? "is-off" : ""}>
              <path className="is-edge" d={line(mark)} />
              <path d={line(mark)} />
            </g>
          ))}
        </svg>
        {note.marks.map((mark) => (
          <button
            key={mark.n}
            type="button"
            className="olf-mark-tag"
            style={place(mark)}
            aria-label={`Mark ${mark.n}${mark.label ? `: ${mark.label}` : ""}`}
            aria-pressed={active === mark}
            onClick={(event) => {
              event.stopPropagation(); // the picture under it plays and pauses
              const hit = nearest(event, mark);
              onPick({ note: note.id, n: active === hit ? 0 : hit.n }); // the same note stays on the picture
            }}
            data-testid="agent-mark"
          >
            {mark.n}
          </button>
        ))}
        {active?.label ? ( // a director's point can have no label
          <span className={`olf-mark-label${active.x > 0.5 ? " is-left" : ""}${up ? " is-up" : ""}`} style={place(active)} ref={inside} data-testid="agent-mark-label">
            {active.label}
          </span>
        ) : null}
        {children}
      </div>
    </div>
  );
}

/** A box in fractions of the picture. */
export type Area = { x: number; y: number; w: number; h: number };
const MIN = 0.01; // the smallest side: a smaller drag is a point
const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The box after a drag by (`dx`, `dy`): all of it moves, or only the sides at `corner` ([left 0 or right 1, top 0 or bottom 1]). It stays on the picture. */
export function changeArea(from: Area, dx: number, dy: number, corner?: readonly number[]): Area {
  if (!corner) return { ...from, x: within(from.x + dx, 0, 1 - from.w), y: within(from.y + dy, 0, 1 - from.h) };
  const side = (at: number, size: number, by: number, end: number) => {
    if (end) return [at, within(size + by, MIN, 1 - at)];
    const next = within(at + by, 0, at + size - MIN);
    return [next, at + size - next];
  };
  const [[x, w], [y, h]] = [side(from.x, from.w, dx, corner[0]), side(from.y, from.h, dy, corner[1])];
  return { x, y, w, h };
}

/**
 * A drawn box before its note is sent (COREPRODUC-900). A drag in it moves it and a drag on a corner
 * changes its size (mouse, touch or pen); with the focus on it, the arrows move it and Shift with an
 * arrow changes its size. A press with no drag goes on to the picture, where it pins a point.
 */
export function BoxEdit({ area, n, onChange }: { area: Area; n: number; onChange: (area: Area) => void }) {
  const drag = useRef<{ id: number; x: number; y: number; from: Area; corner?: number[]; on: boolean } | null>(null);
  const moved = useRef(false); // the click after a drag, or on a corner, pins nothing
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: [-MIN, 0], ArrowRight: [MIN, 0], ArrowUp: [0, -MIN], ArrowDown: [0, MIN] }[event.key];
    if (!step) return;
    event.preventDefault();
    event.stopPropagation(); // the viewer's own arrows step the frames
    onChange(changeArea(area, step[0], step[1], event.shiftKey ? [1, 1] : undefined));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const corner = (event.target as HTMLElement).dataset.corner?.split(" ").map(Number);
    moved.current = Boolean(corner);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: area, corner, on: false };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    event.preventDefault(); // no text selection, and the picture below draws no new box
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    const picture = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!now || now.id !== event.pointerId || !picture) return;
    const [dx, dy] = [event.clientX - now.x, event.clientY - now.y];
    if (!now.on && Math.hypot(dx, dy) < 6) return;
    now.on = moved.current = true;
    onChange(changeArea(now.from, dx / picture.width, dy / picture.height, now.corner));
  };
  const release = () => {
    if (drag.current?.on) console.info("[shows] box changed", { n, by: drag.current.corner ? "corner" : "move" });
    drag.current = null;
  };
  return (
    <div
      className="olf-box-edit"
      style={{ left: `${area.x * 100}%`, top: `${area.y * 100}%`, width: `${area.w * 100}%`, height: `${area.h * 100}%` }}
      role="group"
      tabIndex={0}
      aria-label={`Box ${n}. The arrow keys move it, Shift with an arrow key changes its size.`}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={release}
      onPointerCancel={release}
      onClick={(event) => moved.current && event.stopPropagation()}
      data-testid="box-edit"
    >
      {["0 0", "1 0", "0 1", "1 1"].map((corner) => (
        <i key={corner} data-corner={corner} style={{ left: `${Number(corner[0]) * 100}%`, top: `${Number(corner[2]) * 100}%` }} aria-hidden />
      ))}
    </div>
  );
}
