"use client";

import type { MouseEvent } from "react";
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
export function MarkLayer({ note, picked, onPick }: { note: OlfNote; picked: Picked; onPick: (picked: Picked) => void }) {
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
      </div>
    </div>
  );
}
