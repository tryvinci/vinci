"use client";

import { Fragment, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { projectKey } from "../lib/projects";
import { focusLate } from "./ui/focus";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import "./shows-review.css";

/**
 * The frame of each page of a show, as in T3 Code (COREPRODUC-947, 1060): the talk is in the middle, as high as the window,
 * and what it is about is in a panel at its right: the project, a shot, the full cut or World. The line between them moves,
 * and the panel can have the whole page. On a narrow page the panel is a drawer: one bar at the top, closed at the start.
 */

const NARROW = 784; // px of the window beside the rail below which the panel and the words do not fit side by side
const OPEN_KEY = "vinci-shows-panel-open-v1"; // "0" once the person closed the panel beside the talk
const OPENS = "vinci-shows-panel-opens"; // a window event: `openPanel`
const SHARE_KEY = "vinci-shows-panel-width-v1"; // the panel's part of the page, in percent
const [LEAST, USUAL, MOST] = [28, 46, 74];

/** The panel of a page: beside the talk, or (`narrow`) in the drawer above it. */
export type Stage = { root: RefObject<HTMLDivElement | null>; /** The ref of the page: it can come later than the hook (a cut that loads). */ attach: (node: HTMLDivElement | null) => void; narrow: boolean; open: boolean; set: (open: boolean) => void; /** Close it and give the focus to its button. */ close: () => void; /** The next page opens its drawer too: a step to another shot. */ keep: () => void; /** The next page needs its panel: it opens there, also when it is closed here. */ bring: () => void; /** A press on Play opened this page (`playNext`): its film starts. */ plays: boolean; /** The panel has the whole page, and the talk waits beside it. */ wide: boolean; grow: (wide: boolean) => void };

let carried: "" | "open" | "play" = ""; // what the page before leaves: a step from a shot with its drawer open, or a press on Play
let grown = false; // the panel has the whole page: the next page of this visit goes on so

/**
 * Call it for a press on **Play**, just before the page of the film opens: the film is on the screen there (a narrow page
 * opens its drawer), and it starts, as in the prototype.
 *
 * Bug fixed (since the first version of the page, each press, found in two reviews, 0 reports, COREPRODUC-1044): the film
 * waited for a second press, and on a phone **Play** showed a page with no film.
 */
export const playNext = () => void (carried = "play");

/** Keep if the panel beside the talk is open, for the next page and the next visit. */
function keepOpen(open: boolean) {
  try {
    window.localStorage.setItem(projectKey(OPEN_KEY), open ? "1" : "0");
  } catch {
    // no storage: the choice lives while the page does
  }
}

/** Open the panel beside the talk, on this page and on the one that opens next: an agent shows something in it. */
export function openPanel() {
  keepOpen(true);
  window.dispatchEvent(new Event(OPENS));
}

/** The same for a link that the person presses: on a narrow page the place opens with its drawer too. */
export function bringPanel() {
  carried = "open";
  openPanel();
}

/**
 * The open state of a page's viewer.
 *
 * Args:
 *   closes: The person can close it: a talk is beside it. Their choice is kept. Else the page always shows it.
 */
export function useStage(closes = false): Stage {
  const [open, setOpen] = useState(() => {
    try {
      return !closes || window.localStorage.getItem(projectKey(OPEN_KEY)) !== "0";
    } catch {
      return true; // no storage: open, as on the first visit
    }
  });
  const [plays] = useState(() => carried === "play");
  const [drawer, setDrawer] = useState(() => Boolean(carried));
  const [narrow, setNarrow] = useState(false);
  const [wide, setWide] = useState(grown);
  const [node, attach] = useState<HTMLDivElement | null>(null);
  const root = useRef(node);
  root.current = node;
  useLayoutEffect(() => {
    carried = ""; // this page has it
    const opens = () => setOpen(true);
    window.addEventListener(OPENS, opens);
    return () => window.removeEventListener(OPENS, opens);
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
    if (closes) keepOpen(next);
  };
  const grow = (next: boolean) => {
    if (next === wide) return;
    console.info("[shows] panel over the whole page", { wide: next });
    grown = next;
    setWide(next);
  };
  const close = () => {
    grow(false);
    set(false);
    window.requestAnimationFrame(() => {
      const opens = root.current?.querySelector<HTMLElement>('[data-testid="panel-open"], [data-testid="takes-toggle"]') || document.querySelector<HTMLElement>('[data-testid="takes-count"]'); // in the top bar of a phone
      if (narrow) focusLate(opens); // a person who writes already keeps the focus
      else opens?.focus(); // here the page gave it to the message field, with the panel gone
    });
  };
  return { root, attach, narrow, open: narrow ? drawer : open, set, close, plays, keep: () => void (carried = narrow && drawer ? "open" : ""), bring: () => (narrow ? void (carried = "open") : set(true)), wide: wide && !narrow, grow };
}

/** The panel's part of the page that the person chose with the line, in percent. */
function keptShare(): number {
  try {
    const share = Number(window.localStorage.getItem(SHARE_KEY));
    return share >= LEAST && share <= MOST ? share : USUAL;
  } catch {
    return USUAL; // no storage
  }
}

/**
 * The two sides of a page: the talk, and the panel at its right with the line that moves between them (`children`; none:
 * the panel is closed, and the talk has the room). A narrow page has the panel first, in its drawer.
 */
export function Split({ stage, talk, children, ...rest }: { stage: Stage; talk: ReactNode; root?: RefObject<HTMLDivElement | null> } & HTMLAttributes<HTMLDivElement>) {
  const [share, setShare] = useState(keptShare);
  const own = useRef<HTMLDivElement>(null);
  const { root = own, ...events } = rest;
  const beside = Boolean(children) && !stage.narrow;
  // For the panel, and for the words of an agent over the talk (`.olf-view-line`).
  useLayoutEffect(() => root.current?.closest<HTMLElement>(".olf-direct")?.style.setProperty("--olf-share", `${share}%`), [share]); // eslint-disable-line react-hooks/exhaustive-deps -- a ref
  const size = (next: number, save = true) => {
    const share = Math.round(Math.min(Math.max(next, LEAST), MOST) * 10) / 10;
    setShare(share);
    try {
      if (save) window.localStorage.setItem(SHARE_KEY, String(share));
    } catch {
      // no storage: the width lives while the page does
    }
  };
  const drag = (event: PointerEvent<HTMLElement>) => {
    const box = root.current?.getBoundingClientRect();
    if (box?.width && event.currentTarget.hasPointerCapture(event.pointerId)) size(((box.right - event.clientX) / box.width) * 100, false);
  };
  const step = (event: KeyboardEvent<HTMLElement>) => {
    const by = ({ ArrowLeft: 2, ArrowRight: -2 } as Record<string, number>)[event.key];
    if (!by) return;
    event.preventDefault();
    size(share + by);
  };
  const sides = [
    talk ? (
      <div key="talk" className="olf-marked-side" inert={beside && stage.wide}>
        {talk}
      </div>
    ) : null,
    beside && !stage.wide ? (
      <div
        key="line"
        role="separator"
        aria-orientation="vertical"
        aria-label="Width of the panel"
        aria-valuemin={LEAST}
        aria-valuemax={MOST}
        aria-valuenow={Math.round(share)}
        tabIndex={0}
        className="olf-split"
        title="Drag to change the width. Double-click to set it back."
        onPointerDown={(event) => (event.preventDefault(), event.currentTarget.setPointerCapture(event.pointerId))}
        onPointerMove={drag}
        onLostPointerCapture={() => size(share)}
        onDoubleClick={() => size(USUAL)}
        onKeyDown={step}
        data-testid="panel-line"
      />
    ) : null,
    <Fragment key="panel">{children}</Fragment>,
  ];
  return (
    <div {...events} ref={root} className="olf-marked" data-wide={(beside && stage.wide) || undefined}>
      {stage.narrow ? sides.reverse() : sides}
    </div>
  );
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

/**
 * The panel of a page: its content (`children`) below one row with the way back, where we are and the buttons, then the name
 * of what it shows.
 *
 * Args:
 *   back, eyebrow: The way back and where we are; none on the first page of the project.
 *   line: Words below the name. more: Buttons before ⤢ and ×.
 *   closes: It has ×, also beside the talk. onGrow: ⤢ opens another page (default: the panel has the whole page).
 *   named: The bar above the drawer is about something larger (the project, not this film): the head is whole there too.
 */
export function StagePane({ stage, back, eyebrow, title, line, more, label, closes = stage.narrow, named = false, onGrow, children }: { stage: Stage; back?: ReactNode; eyebrow?: ReactNode; title: string; line?: ReactNode; more?: ReactNode; label: string; closes?: boolean; named?: boolean; onGrow?: () => void; children: ReactNode }) {
  const bar = stage.narrow && !named; // it has the way back, the picture, the name and the size
  const name = <h2 title={title}>{title}</h2>;
  const where = (
    <p className="olf-eyebrow">
      {bar ? null : back}
      <span>{eyebrow}</span>
    </p>
  );
  const words = line ? (
    <p className="olf-stage-line" data-testid="stage-line">
      {line}
    </p>
  ) : null;
  const short = bar && Boolean(eyebrow);
  return (
    <>
      {stage.narrow ? <div className="olf-takes-dim" onClick={stage.close} data-testid="takes-dim" /> : null}
      <section className="olf-stage" aria-label={label} data-testid="takes">
        <header>
          <div className="olf-stage-top">
            {!eyebrow ? name : short && words ? words : short ? name : where}
            <span className="olf-stage-tools">
              {more}
              <PanelButtons stage={stage} closes={closes} onGrow={onGrow} />
            </span>
          </div>
          {short ? where : eyebrow ? name : null}
          {bar ? null : words}
        </header>
        {children}
      </section>
    </>
  );
}

/** The two buttons at the end of a panel's head: ⤢, and × when it can close. */
export function PanelButtons({ stage, closes, onGrow }: { stage: Stage; closes: boolean; onGrow?: () => void }) {
  const words = stage.wide ? "Show the talk" : "Use the whole page";
  return (
    <span className="olf-panel-buttons">
      {stage.narrow ? null : (
        <button type="button" className="olf-x" aria-label={words} title={words} onClick={() => (onGrow && !stage.wide ? onGrow() : stage.grow(!stage.wide))} data-testid="panel-grow">
          <DockIcon d={stage.wide ? DOCK_ICON.shrink : DOCK_ICON.expand} />
        </button>
      )}
      {closes ? (
        <button type="button" className="olf-x" aria-label="Close the panel" title={stage.narrow ? undefined : "Close the panel"} onClick={stage.close} data-testid="takes-close">
          <DockIcon d={DOCK_ICON.close} />
        </button>
      ) : null}
    </span>
  );
}

/** The way from a page of the project to its talk, where the panel has ⤢. */
export function TalkButton({ onTalk }: { onTalk: () => void }) {
  return (
    <button type="button" className="olf-x olf-talk-btn" aria-label="Show the talk" title="Show the talk" onClick={() => onTalk()} data-testid="show-talk">
      <DockIcon d={DOCK_ICON.shrink} />
    </button>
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
