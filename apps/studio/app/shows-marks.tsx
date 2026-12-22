"use client";

import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { type OlfCut, type OlfMark, type OlfNote, type OlfShow, clockText, noteCovers, noteLive, noteStart, takeName, updatedText } from "../lib/shows";
import { message, olf, send, useOlfRoute } from "./shows-api";

/**
 * Agent marks in the director view (COREPRODUC-886). An agent puts numbered boxes and arrows on a
 * frame with `vinci.olf_annotate`; the picture shows the marks of one note at a time, and the list
 * beside the viewer has the words. A mark never changes a take, its state or the cut.
 */

const POLL_MS = 3000;

/** The notes of the open show, and what the list does with them. */
export type AgentNotes = { notes: OlfNote[]; error: string; hide: (note: OlfNote, hidden: boolean) => Promise<void> };

/**
 * Read a show's agent notes every few seconds while the page is on screen.
 *
 * Args:
 *   show: The open show. Notes on a picture that a take no longer has are left out.
 *   onRefresh: Load the show again (a note names a take that this page does not have yet): false when it did not load.
 */
export function useAgentNotes(show: OlfShow, onRefresh: () => Promise<boolean>): AgentNotes {
  const on = useOlfRoute("/olf/marks"); // a host on an older engine has no agent marks
  const [rows, setRows] = useState<OlfNote[]>([]);
  const [error, setError] = useState("");
  const asked = useRef(new Set<string>()); // takes this page already loaded the show for
  const run = useRef(0);
  const failed = useRef(0); // when the last Hide marks failed
  const now = useRef({ show, onRefresh });
  now.current = { show, onRefresh };
  const { path } = show;
  const load = useCallback(async () => {
    const mine = ++run.current;
    try {
      const { notes } = await olf<{ notes: OlfNote[] }>(`/marks?path=${encodeURIComponent(path)}`);
      if (mine !== run.current) return; // a newer read owns the list
      setRows((old) => (JSON.stringify(old) === JSON.stringify(notes) ? old : notes));
      if (Date.now() - failed.current > 10_000) setError(""); // the connection is back, and the person had time to read it
      const fresh = [...new Set(notes.map((note) => note.take))].filter((take) => !now.current.show.takes[take] && !asked.current.has(take));
      if (!fresh.length) return;
      for (const take of fresh) asked.current.add(take); // one load per take: it can be gone for good
      console.info("[shows] an agent marked a new take: loading the show again", { takes: fresh });
      if (!(await now.current.onRefresh())) for (const take of fresh) asked.current.delete(take); // the next read tries again
    } catch (err) {
      console.warn("[shows] could not read the agent notes", { path, error: message(err) });
    }
  }, [path]);
  useEffect(() => {
    if (!on) return;
    const tick = () => void (document.hidden || load());
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      run.current += 1; // drop the read that still runs
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [on, load]);
  const hide = async (note: OlfNote, hidden: boolean) => {
    setError("");
    try {
      await olf("/marks", send("PATCH", { path, note: note.id, hidden }));
      console.info("[shows] agent marks", { note: note.id, hidden });
    } catch (err) {
      failed.current = Date.now();
      setError(message(err));
    }
    await load();
  };
  return { notes: on ? rows.filter((note) => noteLive(show, note)).reverse() : [], error, hide };
}

/** The note the person picked in the list or on the picture, and its mark that shows its label (0: none). */
export type Picked = { note: string; n: number } | null;

/** The note whose marks are on the picture: the picked one, else the newest one that is not hidden. */
export function shownNote(notes: readonly OlfNote[], picked: Picked, take: string, offset: number): OlfNote | undefined {
  const here = notes.filter((note) => !note.hidden && noteCovers(note, take, offset));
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
            aria-label={`Mark ${mark.n}: ${mark.label}`}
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
        {active ? (
          <span className={`olf-mark-label${active.x > 0.5 ? " is-left" : ""}${up ? " is-up" : ""}`} style={place(active)} ref={inside} data-testid="agent-mark-label">
            {active.label}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The agent notes beside the viewer (below it on a narrow page), newest first. A press on a mark goes
 * to its frame and shows its label; Hide marks clears the picture and keeps the words.
 */
export function NoteList({
  agent,
  notes,
  cut,
  picked,
  heading,
  onMark,
}: {
  agent: AgentNotes;
  /** The notes of this page (one shot, or the cut). */
  notes: readonly OlfNote[];
  /** What the viewer can play for a note, so its time reads as the viewer's own clock; null: not in this viewer. */
  cut: (note: OlfNote) => OlfCut | null;
  picked: Picked;
  /** The first words of a note's place, for example its shot. */
  heading?: (note: OlfNote) => string;
  onMark: (note: OlfNote, n: number, at: number) => void;
}) {
  if (!notes.length) return null;
  return (
    <section className="olf-notes" aria-label="Agent notes" data-testid="agent-notes">
      <h2>Agent notes</h2>
      {agent.error ? (
        <p className="olf-error" role="alert">
          {agent.error}
        </p>
      ) : null}
      <ul>
        {notes.map((note) => {
          const view = cut(note);
          const at = view ? noteStart(view, note) : null;
          const length = note.end === null ? 0 : note.end - note.time;
          const time = note.kind === "keyframe" ? "" : at === null ? "" : ` · ${clockText(at)}${length ? `–${clockText(at + length)}` : ""}`;
          return (
            <li key={note.id} data-testid="agent-note" data-note={note.id}>
              <p className="olf-note-head">
                <b>{note.by}</b>
                <span className="muted olf-small-text">{updatedText(note.created)}</span>
                <span className="olf-grow" />
                <button type="button" className="ghost olf-small" aria-label={`${note.hidden ? "Show" : "Hide"} marks · ${takeName(note.take)}${time}`} onClick={() => void agent.hide(note, !note.hidden)} data-testid="agent-note-hide">
                  {note.hidden ? "Show marks" : "Hide marks"}
                </button>
              </p>
              <code className="olf-note-place">
                {heading ? `${heading(note)} · ` : ""}
                {takeName(note.take)}
                {time}
              </code>
              {note.text ? <p>{note.text}</p> : null}
              <span className="olf-note-marks">
                {note.marks.map((mark) => (
                  <button
                    key={mark.n}
                    type="button"
                    className="olf-note-mark"
                    aria-pressed={picked?.note === note.id && picked.n === mark.n}
                    aria-disabled={at === null} // not disabled: that drops the focus to the page
                    onClick={() => {
                      if (at === null) return;
                      if (note.hidden) void agent.hide(note, false); // a mark the person asks for is on the picture
                      onMark(note, mark.n, at);
                    }}
                    data-testid="agent-note-mark"
                  >
                    <i>{mark.n}</i>
                    {mark.label}
                  </button>
                ))}
              </span>
              {at === null ? <p className="muted olf-small-text">{view ? "The cut trims this part of the take off." : "This take is not in this viewer."}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
