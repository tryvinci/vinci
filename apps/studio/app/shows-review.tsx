"use client";

import { type HTMLAttributes, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { projectKey } from "../lib/projects";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import "./shows-review.css";

/**
 * The frame of the three pages with a viewer (a shot, the full cut, a thread; COREPRODUC-947), as in the
 * prototype: the picture at the left and one tall conversation panel at the right, as high as the window. On a
 * narrow page the picture is in a drawer: one bar at the top, closed at the start.
 */

const NARROW = 784; // px of the window beside the rail below which the picture and the words do not fit side by side

/** The viewer of a page: beside the conversation, or (`narrow`) in the drawer above it. */
export type Stage = { root: RefObject<HTMLDivElement | null>; /** The ref of the page: it can come later than the hook (a cut that loads). */ attach: (node: HTMLDivElement | null) => void; narrow: boolean; open: boolean; set: (open: boolean) => void; /** Close it and give the focus to its button. */ close: () => void; /** The next page opens its drawer too: a step to another shot. */ keep: () => void; /** A press on Play opened this page (`playNext`): its film starts. */ plays: boolean };

let carried: "" | "open" | "play" = ""; // what the page before leaves: a step from a shot with its drawer open, or a press on Play

/**
 * Call it for a press on **Play**, just before the page of the film opens: the film is on the screen there (a narrow page
 * opens its drawer), and it starts, as in the prototype.
 *
 * Bug fixed (since the first version of the page, each press, found in two reviews, 0 reports, COREPRODUC-1044): the film
 * waited for a second press, and on a phone **Play** showed a page with no film.
 */
export const playNext = () => void (carried = "play");

/**
 * The open state of a page's viewer.
 *
 * Args:
 *   key: Where the person's choice is kept, on a page that can close its viewer beside the words (a thread's); "" on
 *     a page that always shows it.
 */
export function useStage(key = ""): Stage {
  const [open, setOpen] = useState(() => {
    try {
      return !key || window.localStorage.getItem(projectKey(key)) !== "0";
    } catch {
      return true; // no storage: open, as on the first visit
    }
  });
  const [plays] = useState(() => carried === "play");
  const [drawer, setDrawer] = useState(() => Boolean(carried));
  const [narrow, setNarrow] = useState(false);
  const [node, attach] = useState<HTMLDivElement | null>(null);
  const root = useRef(node);
  root.current = node;
  useLayoutEffect(() => {
    carried = ""; // this page has it
  }, []);
  useLayoutEffect(() => {
    if (!node) return;
    // The width around the page, not of the page: a narrow page has less padding, so at 784-811 px its own width
    // changed the layout, and the layout changed its width, without end (COREPRODUC-953).
    const room = node.closest<HTMLElement>(".shows-main") ?? node;
    const measure = () => setNarrow(room.offsetWidth < NARROW);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(room);
    return () => watch.disconnect();
  }, [node]);
  const set = (next: boolean) => {
    if (next === (narrow ? drawer : open)) return;
    console.info("[shows] viewer panel", { open: next, drawer: narrow });
    if (narrow) return setDrawer(next);
    setOpen(next);
    try {
      if (key) window.localStorage.setItem(projectKey(key), next ? "1" : "0");
    } catch {
      // no storage: the choice lives while the page does
    }
  };
  const close = () => {
    set(false);
    root.current?.querySelector<HTMLElement>('[data-testid="takes-toggle"]')?.focus();
  };
  return { root, attach, narrow, open: narrow ? drawer : open, set, close, plays, keep: () => void (carried = narrow && drawer ? "open" : "") };
}

/**
 * The page: the blurred still behind it, the drawer's bar on a narrow page, then the viewer and the panel
 * (`Marked`). Escape closes the drawer first; a press in the composer closes it too, because the keyboard needs the room.
 *
 * Args:
 *   still: The picture behind the page; "" for none.
 *   shown: The viewer is on screen.
 *   bar: The drawer's bar (`StageBar`).
 */
export function ReviewPage({ stage, still, shown, bar, children, onKeyDown, className = "", ...rest }: { stage: Stage; still: string; shown: boolean; bar: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      ref={stage.attach}
      className={`olf-review ${className}`}
      data-narrow={stage.narrow || undefined}
      data-shown={shown || undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && stage.narrow && shown && !(event.target as HTMLElement).closest("input, textarea, [role=menu]")) {
          event.preventDefault(); // the drawer first, then the page
          return stage.close();
        }
        onKeyDown?.(event);
      }}
      onFocus={(event) => void (stage.narrow && shown && event.target.closest(".olf-composer") && stage.set(false))}
    >
      <div className="olf-review-glow" aria-hidden>{still ? <img src={still} alt="" /> : null}</div>
      {stage.narrow ? bar : null}
      {children}
    </div>
  );
}

/** The bar of the drawer on a narrow page: a small picture, what it shows, and how many takes wait (`count`). */
export function StageBar({ back, still, views = false, title, line, label, count = 0, open, off = false, onToggle }: { back: ReactNode; still: string; /** Four views side by side: the face of the first one. */ views?: boolean; title: string; line: string; label?: string; count?: number; open: boolean; /** Nothing to show: the bar stays and says why. */ off?: boolean; onToggle: () => void }) {
  return (
    <div className="olf-stage-row">
      {back}
      <button type="button" className="olf-stage-bar" aria-label={label} aria-expanded={open} aria-disabled={off} onClick={() => off || onToggle()} data-testid="takes-toggle">
        {off ? null : <span className={`olf-stage-thumb${views ? " w-four" : ""}`}>{still ? <img src={still} alt="" /> : null}</span>}
        <span className="olf-stage-words">
          <b>{title}</b>
          <span>{line}</span>
        </span>
        {count > 1 ? <span className="olf-activity-count">{count}</span> : null}
        {off ? null : <span className="olf-stage-turn" aria-hidden><DockIcon d={DOCK_ICON.down} /></span>}
      </button>
    </div>
  );
}

/** The viewer's side of the page: where we are, the name of the picture, then the player (`children`). `line`: in place of the place, words below the name. `closes`: also beside the words. */
export function StagePane({ stage, back, eyebrow, title, line, more, label, closes = stage.narrow, children }: { stage: Stage; back: ReactNode; eyebrow?: ReactNode; title: string; line?: string; more?: ReactNode; label: string; closes?: boolean; children: ReactNode }) {
  return (
    <>
      {stage.narrow ? <div className="olf-takes-dim" onClick={stage.close} data-testid="takes-dim" /> : null}
      <section className="olf-stage" aria-label={label} data-testid="takes">
        <header>
          {line === undefined || stage.narrow ? null : back}
          <div>
            {line === undefined ? (
              <p className="olf-eyebrow">
                {stage.narrow ? null : back}
                <span>{eyebrow}</span>
              </p>
            ) : null}
            <h2 title={title}>{title}</h2>
            {line === undefined ? null : (
              <p className="olf-stage-line" data-testid="stage-line">
                {line}
              </p>
            )}
          </div>
          {more}
          {closes ? (
            <button type="button" className="olf-x" aria-label="Close the viewer" onClick={stage.close} data-testid="takes-close">
              <span aria-hidden>×</span>
            </button>
          ) : null}
        </header>
        {children}
      </section>
    </>
  );
}

/** The way back, a quiet arrow: `label` says where it goes. */
export function BackButton({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <button type="button" className="olf-back olf-back-arrow" aria-label={`Back: ${label}`} title={label} onClick={onBack} data-testid="direct-back">
      <DockIcon d={DOCK_ICON.back} />
    </button>
  );
}

/** The head of the conversation panel: the page's heading, one line with its state and place, and its controls. */
export function PanelHead({ back, title, state, place, children }: { back?: ReactNode; title: ReactNode; state?: ReactNode; place: string; children?: ReactNode }) {
  return (
    <header className="olf-panel-head">
      {back}
      <div>
        <h1>{title}</h1>
        <p>
          {state}
          {place ? <span>{place}</span> : null}
        </p>
      </div>
      {children}
    </header>
  );
}
