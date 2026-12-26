"use client";

import { type PointerEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { OlfClip, OlfCut, OlfGrade } from "../lib/shows";
import { GRADE_FIELDS, LOOKS, cleanGrade, colorValues, gradeText, sameClip, sameGrade, signed, withGrade } from "../lib/shows-grade";
import { focusLate } from "./ui/focus";

/**
 * Color and light of one clip of the cut (COREPRODUC-905): the filter that shows a grade in the viewer,
 * the panel with its live preview, and one line with Undo after a change. No agent and no cost: the
 * grade goes in the cut (`PATCH /olf/cut`) and the export applies the same matrix.
 */

/**
 * The SVG filter of a clip's matrix, for a picture (video or image) in the page.
 *
 * Returns:
 *   filter: The CSS `filter` of the picture; undefined with no grade, so an ungraded clip has no filter.
 *   defs: The filter itself; draw it beside the picture, always in the same place (the video stays mounted).
 */
export function useGradeFilter(matrix: number[] | null | undefined): { filter?: string; defs: ReactNode } {
  const id = useId().replace(/\W/g, "");
  if (!matrix) return { defs: null };
  // The name changes with the numbers, so a browser that keeps a filter by its name (WebKit) draws the new one.
  const name = `grade-${id}-${matrix.map((n) => Math.round(n * 1e6)).join("_")}`;
  return {
    filter: `url(#${name})`,
    defs: (
      <svg className="olf-grade-defs" width="0" height="0" aria-hidden>
        <filter id={name} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values={colorValues(matrix)} />
        </filter>
      </svg>
    ),
  };
}

/** The clip that a preview or a saved change is about: found again by its shot after the cut changed. */
type Place = Pick<OlfClip, "index" | "shot">;

/** What a page has from `useGrading`. An agent's proposal (`shows-proposal.tsx`) uses `open` and `apply`. */
export type Grading = {
  /** The cut to play: the saved one, with the preview on its clip. */
  cut: OlfCut | null;
  /** The host can grade clips (an older one sends no `grade`: the pages hide the action). */
  on: boolean;
  /** The clip that the panel is open for, as saved; undefined when it is closed or the shot left the cut. */
  clip?: OlfClip;
  opened: boolean;
  /** The shot of the open preview, also after it left the cut. */
  shot?: string;
  /** The grade in the panel (the preview). */
  grade: OlfGrade | null;
  /** The preview is not the saved color. */
  dirty: boolean;
  saving: boolean;
  comparing: boolean;
  /** Why the last save failed, else "". The preview stays. */
  error: string;
  /** The last change: its words, its shot, and if Undo can still bring back the grade from before. */
  said: { text: string; shot: string; undo: boolean } | null;
  /** Open the panel for a clip: with its saved color, or with `grade` as a preview. The same clip keeps its preview. */
  open: (clip: OlfClip, grade?: OlfGrade | null, focus?: boolean) => void;
  set: (grade: OlfGrade | null) => void;
  /** Hold: the clip as it is saved, with no preview. */
  compare: (on: boolean) => void;
  /** End the preview and write nothing. */
  close: (focus?: boolean) => void;
  /** Save the preview (Use it). True when it is in the cut. */
  accept: () => Promise<boolean>;
  /** Bring back the exact grade from before the last change. */
  undo: () => Promise<boolean>;
  /** Save a grade on a clip with no preview; `back` says that it is an undo. "" or why it failed; null when another save runs. */
  apply: (clip: OlfClip, grade: OlfGrade | null, back: boolean) => Promise<string | null>;
  dismiss: () => void;
};

/**
 * The color preview of a page, its save and its undo.
 *
 * Args:
 *   cut: The saved cut of the open episode, or null.
 *   save: Writes one clip's grade. Its answer is "" or why it failed (then the page loads the cut again).
 *   name: A clip's name in the line after a change (`Shot 03`).
 */
export function useGrading(cut: OlfCut | null, save: (index: number, grade: OlfGrade | null) => Promise<string>, name: (clip: OlfClip) => string): Grading {
  const [draft, setDraft] = useState<(Place & { grade: OlfGrade | null }) | null>(null);
  const [comparing, compare] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<(Place & { grade: OlfGrade | null; before: OlfGrade | null; text: string; undone: boolean }) | null>(null);
  const writing = useRef(false); // one write at a time, also for two presses in one render
  const opener = useRef<HTMLElement | null>(null);
  const clip = draft ? sameClip(cut, draft) : undefined;
  const dirty = Boolean(draft && !sameGrade(draft.grade, clip?.grade));
  const shown = useMemo(
    () => (cut && draft && clip && dirty && !comparing ? withGrade(cut, clip.index, draft.grade) : cut),
    [cut, draft, clip, dirty, comparing],
  );
  // The line is about the color that the clip has now: another change of that clip (an agent, another tab) ends it.
  const last = done ? sameClip(cut, done) : undefined;
  const current = done && last && sameGrade(last.grade, done.grade) ? done : null;

  const open: Grading["open"] = (next, grade, focus = true) => {
    if (writing.current) return;
    if (!draft && focus) opener.current = document.activeElement as HTMLElement | null;
    if (!clip || clip.index !== next.index || grade !== undefined) {
      setDraft({ index: next.index, shot: next.shot, grade: cleanGrade(grade === undefined ? next.grade : grade) });
      setError("");
      console.info("[shows] color preview opened", { clip: next.index, take: next.take, saved: next.grade, grade });
    }
    if (!focus) return;
    // The panel can come some frames later: a preview that opens with its page (a proposal in another episode).
    const enter = (tries: number) => {
      const slider = document.querySelector<HTMLElement>(".olf-grade input");
      if (!slider && tries) return void window.setTimeout(enter, 16, tries - 1);
      focusLate(slider, { preventScroll: true });
      // The panel is a sheet over the bottom of a narrow page: the picture goes above it.
      if (window.matchMedia("(max-width: 1180px)").matches) document.querySelector("[data-viewer]")?.scrollIntoView({ block: "start" });
    };
    window.setTimeout(enter, 0, 30);
  };
  const close = useCallback((focus = true) => {
    if (writing.current) return; // the save answers first
    setDraft(null);
    setError("");
    compare(false);
    if (!focus) return;
    window.setTimeout(() => {
      const now = document.activeElement;
      if (now && now !== document.body && now.isConnected) return;
      (opener.current?.isConnected ? opener.current : document.querySelector<HTMLElement>("[data-viewer]"))?.focus({ preventScroll: true });
    }, 0);
  }, []);

  // Another episode or show in the same page: nothing goes on from the last one.
  const episode = cut?.episode;
  useEffect(() => {
    close(false);
    setDone(null);
  }, [episode, close]);

  /** Write a grade on a clip: "" when it is saved, else why not; null when nothing was sent. */
  const write = async (target: OlfClip | undefined, value: OlfGrade | null, undone: boolean): Promise<string | null> => {
    if (!target || writing.current) return null;
    const [grade, before] = [cleanGrade(value), cleanGrade(target.grade)];
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      const failed = await save(target.index, grade);
      if (failed) {
        console.warn("[shows] color not saved", { clip: target.index, grade, error: failed });
        return failed;
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
    const words = gradeText(grade);
    const text = undone ? `${name(target)} is back to ${words || "its own color"}.` : `${name(target)} now has ${words || "its own color again"}.`;
    setDone({ index: target.index, shot: target.shot, grade, before, text, undone });
    console.info("[shows] color saved", { clip: target.index, take: target.take, before, grade, undone });
    return "";
  };
  const accept = async () => {
    const failed = draft && dirty ? await write(clip, draft.grade, false) : null;
    if (failed) setError(failed); // the panel says it
    if (failed === "") close();
    return failed === "";
  };
  const undo = async () => {
    const failed = current && !current.undone ? await write(last, current.before, true) : null;
    if (failed) setError(failed); // the line says it
    return failed === "";
  };
  const apply: Grading["apply"] = async (target, value, back) => {
    const failed = await write(target, value, back);
    if (failed === "" && clip?.index === target.index) close(); // its preview is over
    return failed;
  };

  // Escape closes the panel before the page takes it, and B (held) compares, from anywhere but a text field or a menu.
  const opened = Boolean(draft);
  useEffect(() => {
    if (!opened) return;
    const mine = (event: KeyboardEvent) => !(event.target as HTMLElement).closest?.("input:not([type=range]), textarea, select, [contenteditable], [role=menu]");
    const down = (event: KeyboardEvent) => {
      if (!mine(event) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape") close();
      else if (event.key.toLowerCase() === "b") compare(true);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const up = (event: KeyboardEvent) => event.key.toLowerCase() === "b" && compare(false);
    const off = () => compare(false); // the window lost the key: its keyup never comes
    document.addEventListener("keydown", down, true);
    document.addEventListener("keyup", up, true);
    window.addEventListener("blur", off);
    return () => {
      document.removeEventListener("keydown", down, true);
      document.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", off);
    };
  }, [opened, close]);

  return {
    cut: shown,
    on: Boolean(cut?.clips.every((row) => row.grade !== undefined)),
    clip,
    opened,
    shot: draft?.shot,
    grade: draft?.grade || null,
    dirty,
    saving,
    comparing,
    error,
    said: current && { text: current.text, shot: current.shot, undo: !current.undone },
    open,
    set: (grade) => void (draft && !writing.current && setDraft({ ...draft, grade: cleanGrade(grade) })),
    compare,
    close,
    accept,
    undo,
    apply,
    dismiss: () => setDone(null),
  };
}

/**
 * The panel "Color and light": the looks, four sliders, Compare, Cancel and Use it. It sits beside the
 * viewer, and on a narrow page it is a sheet at the bottom, so the picture stays in view.
 *
 * Args:
 *   name: The clip, in words.
 *   note: One more sentence about the clip (it plays more than once).
 *   away: The picture shows another clip; Show it goes to this one.
 *   onCopy: The show is a read-only sample: Make a copy takes the place of Use it.
 */
export function GradePanel({ grading, name, note, away, onShow, readOnly, copying, onCopy }: { grading: Grading; name: string; note?: string; away: boolean; onShow: () => void; readOnly?: boolean; copying?: boolean; onCopy?: () => void }) {
  const { clip, grade, dirty, saving, comparing, compare } = grading;
  const title = useId();
  const off = !clip || !dirty || saving;
  const hold = {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      event.currentTarget.setPointerCapture(event.pointerId);
      compare(true);
    },
    onPointerUp: () => compare(false),
    onPointerCancel: () => compare(false),
    onLostPointerCapture: () => compare(false),
    onBlur: () => compare(false),
  };
  return (
    // Not modal: the viewer behind it plays and scrubs.
    <section className="olf-panel olf-grade" role="dialog" aria-labelledby={title} aria-busy={saving} data-testid="grade-panel">
      <header>
        <h3 id={title}>Color and light</h3>
        <span className="olf-panel-aside" data-testid="grade-clip">{name}</span>
      </header>
      {note ? <p className="muted olf-small-text" data-testid="grade-note">{note}</p> : null}
      <div className="olf-choice olf-looks" role="group" aria-label="Looks">
        {LOOKS.map((look) => (
          <button key={look.name} type="button" aria-pressed={sameGrade(look.grade, grade)} aria-disabled={saving} onClick={() => grading.set(look.grade)} data-testid="grade-look">
            {look.name}
          </button>
        ))}
      </div>
      <div className="olf-grade-rows">
        {GRADE_FIELDS.map((key) => {
          const value = grade?.[key] || 0;
          const label = key[0].toUpperCase() + key.slice(1);
          return (
            <label key={key} className="olf-grade-row" title="Double-click the slider for 0">
              <span>{label}</span>
              <input
                type="range"
                min={-100}
                max={100}
                step={1}
                value={value}
                onChange={(event) => grading.set({ ...grade, [key]: Number(event.target.value) })}
                onDoubleClick={() => grading.set({ ...grade, [key]: 0 })}
                aria-label={label}
                aria-valuetext={signed(value)}
                data-testid={`grade-${key}`}
              />
              <output>{signed(value)}</output>
            </label>
          );
        })}
      </div>
      {!clip ? (
        <p className="olf-warn">This shot is not in the cut any more. Its color cannot be saved.</p>
      ) : away ? (
        <p className="olf-warn">
          The picture shows another clip.{" "}
          <button type="button" className="olf-link" onClick={onShow} data-testid="grade-show">
            Show this one
          </button>
        </p>
      ) : null}
      {/* It stays in the page, so a refusal is read out. The values stay too. */}
      <p className="olf-error" role="alert" data-testid="grade-error">
        {grading.error && `Not saved: ${grading.error.replace(/\.$/, "")}. Your values are still here.`}
      </p>
      <footer>
        <button
          type="button"
          className="ghost olf-hold"
          aria-pressed={comparing}
          aria-keyshortcuts="B"
          title="Hold to see the clip as it is saved (or hold B)"
          {...hold}
          onKeyDown={(event) => {
            if (event.key !== " " && event.key !== "Enter") return;
            event.preventDefault();
            compare(true);
          }}
          onKeyUp={() => compare(false)}
          onContextMenu={(event) => event.preventDefault()} // a long press on a phone opens no menu
          data-testid="grade-compare"
        >
          Compare
        </button>
        <button type="button" className="ghost" aria-disabled={!grade || saving} onClick={() => grading.set(null)} data-testid="grade-reset">
          Reset
        </button>
        <span className="olf-grade-end">
          <button type="button" className="ghost" aria-disabled={saving} onClick={() => grading.close()} data-testid="grade-cancel">
            Cancel
          </button>
          {readOnly ? (
            onCopy ? (
              <button type="button" className="run" disabled={copying} title="This sample is read-only" onClick={onCopy} data-testid="grade-copy">
                {copying ? "Copying…" : "Make a copy to use it"}
              </button>
            ) : null
          ) : (
            <button type="button" className="run" aria-disabled={off} onClick={() => void (off || grading.accept())} data-testid="grade-use">
              {saving ? "Saving…" : "Use it"}
            </button>
          )}
        </span>
      </footer>
    </section>
  );
}

/** The control with the focus goes away: the viewer takes the focus, never the page body. */
const toViewer = () => focusLate(document.querySelector<HTMLElement>("[data-viewer]"), { preventScroll: true });

/** One line under the viewer after a change: what the clip has now, Undo, and why an undo failed. */
export function GradeLine({ grading, shot }: { grading: Grading; /** Only a change of this shot (its own page). */ shot?: string }) {
  const said = !shot || grading.said?.shot === shot ? grading.said : null;
  const failed = said && !grading.opened ? grading.error : "";
  return (
    <div className="olf-grade-line" data-on={said ? "1" : undefined}>
      <span role="status" data-testid="grade-said">{said?.text}</span>
      <span role="alert">{failed}</span>
      {said?.undo ? (
        <button type="button" className="ghost olf-small" aria-disabled={grading.saving} onClick={() => void grading.undo().then((back) => back && toViewer())} data-testid="grade-undo">
          Undo
        </button>
      ) : null}
      {said ? (
        <button type="button" className="olf-x" aria-label="Dismiss" onClick={() => (grading.dismiss(), toViewer())} data-testid="grade-dismiss">
          <span aria-hidden>×</span>
        </button>
      ) : null}
    </div>
  );
}
