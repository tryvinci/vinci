"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { type OlfShow, type ShowRoute, guideStep } from "../lib/shows";

const GUIDE_KEY = "vinci-shows-guide-v1";
/** A window event that opens the guide again (the Guide button on the Shows screen or top bar): the bible lesson and Finish are cleared. */
export const GUIDE_EVENT = "vinci-shows-guide";
const CARD_W = 300;

/** The target's place on screen, and the card's own height (it grows with a tip): room to place it. */
type Box = { top: number; left: number; width: number; height: number; card: number };

/**
 * Read or (with `value`) write the guide's saved state: "done" (closed for good), else its marks
 * ("show": it led an open show; "bible": the bible lesson). Blocked storage shows the guide and forgets.
 */
function guideSaved(value?: string): string {
  try {
    if (value !== undefined) localStorage.setItem(GUIDE_KEY, value);
    return localStorage.getItem(GUIDE_KEY) || "";
  } catch (err) {
    console.warn("[shows-guide] storage blocked", err);
    return value || "";
  }
}

/** The first visible element of the step's targets, in order (the fallbacks come after): a test ID or a `data-guide` hook. */
function findTarget(ids: string[]): HTMLElement | null {
  for (const id of ids) {
    const el = document.querySelector<HTMLElement>(`[data-testid="${id}"], [data-guide="${id}"]`);
    if (el && el.getBoundingClientRect().width > 0) return el;
  }
  return null;
}

/**
 * The Shows guide: a small card beside the control to use next, with a ring around it, from the open
 * screen through the bible, one shot (stage, keyframe, video) and the Cut. A step with `dim` darkens
 * the page around the ring (the ring's own shadow): the card and its target stay in focus, and clicks
 * still reach the page. Reaching the done card saves it as done; Skip closes it for good
 * (`vinci-shows-guide-v1`). The Guide button on the Shows screen or in an open show's top bar opens
 * it again (`GUIDE_EVENT`): step 1 on the Shows screen, the bible lesson again, then the step an
 * open show is at. A host's read-only sample neither shows the guide nor changes what it saved.
 *
 * Args:
 *   show: The open show, or null.
 *   route: Where the Shows page is.
 *   creating: The New show wizard is open.
 *   loading: A show is opening.
 *   stage: The engine has the 3D scene lab: the guide stages the shot before its keyframe.
 */
export function ShowsGuide({ show, route, creating, loading, stage }: { show: OlfShow | null; route: ShowRoute; creating: boolean; loading: boolean; stage: boolean }) {
  const [saved, setSaved] = useState("done"); // read after mount: localStorage is browser-only
  const [finished, setFinished] = useState(false); // the done card stays until Finish, wherever the person goes
  const [box, setBox] = useState<Box | null>(null);
  const card = useRef<HTMLElement>(null);
  const closed = saved === "done";
  const off = closed || !!show?.read_only; // a host's read-only sample: no card, and nothing saved
  const marks = saved.split(" ");
  const save = (value: string) => setSaved(guideSaved(value));
  useEffect(() => {
    setSaved(guideSaved());
    const reopen = () => {
      console.info("[shows-guide] opened again");
      setFinished(false);
      save("show"); // asked for: no quiet close on a show that already has videos
    };
    window.addEventListener(GUIDE_EVENT, reopen);
    return () => window.removeEventListener(GUIDE_EVENT, reopen);
  }, []);
  const step = finished ? "done" : guideStep(show, route, creating, stage, marks);
  const done = step === "done";
  const targets = done ? "cut-export-button cut-use-approved" : step.targets.join(" ");
  const title = done ? "Your first shot is done" : step.title;
  const hasVideo = !!show && Object.values(show.takes).some((take) => take.kind === "video");

  useEffect(() => {
    if (off) return;
    console.info("[shows-guide] step", done ? { done } : { n: step.n, chapter: step.chapter, title, targets });
    if (done && !finished) {
      setFinished(true);
      guideSaved("done"); // a reload after the done card does not show the guide again
    }
  }, [off, title]);

  // The first open show this browser sees: one that already has videos (made before the guide) closes it quietly.
  useEffect(() => {
    if (off || !show || marks.includes("show")) return;
    console.info("[shows-guide] first open show", { videos: hasVideo });
    save(hasVideo ? "done" : [...marks, "show"].join(" ").trim());
  }, [off, show?.path, hasVideo]);

  // Follow the target each frame: it can appear late, move on scroll, or give way to a fallback.
  useEffect(() => {
    setBox(null);
    if (off || !targets) return;
    let frame = 0;
    let last = "";
    let scrolled: HTMLElement | null = null;
    let at = 0; // the last scroll to the target
    let moved = false; // the person scrolls or types: the guide stops bringing the target back
    const stop = () => {
      moved = true;
    };
    const events = ["wheel", "touchmove", "keydown"] as const;
    events.forEach((name) => window.addEventListener(name, stop, { passive: true }));
    const tick = () => {
      const el = findTarget(targets.split(" "));
      const r = el?.getBoundingClientRect();
      const next = r ? { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height), card: card.current?.offsetHeight || 200 } : null;
      const key = JSON.stringify(next);
      if (key !== last) {
        last = key;
        setBox(next);
      }
      // A new target, or one a reload pushed out of view (a dim page with its cutout off screen): scroll to it.
      const out = !!r && (r.bottom < 0 || r.top > window.innerHeight);
      if (el && (el !== scrolled || (out && !moved && performance.now() - at > 1000))) {
        scrolled = el;
        at = performance.now();
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      events.forEach((name) => window.removeEventListener(name, stop));
    };
  }, [off, targets]);

  if (off || (loading && !show)) return null; // no "Start a show" flash while a show opens
  // A target on the right: the card goes to its left when there is room, so it never covers the column
  // under the target (the render panel, the stage form). Else under the target, or above it; a target too
  // tall for both (the empty stage's build card) gets the card on its right. No target: bottom right.
  let place: CSSProperties = { right: 24, bottom: 24 };
  if (box) {
    const width = Math.min(CARD_W, window.innerWidth - 32); // as the CSS width: min(300px, 100vw - 32px)
    const right = box.left + box.width / 2 > window.innerWidth / 2;
    const below = box.top + box.height + 12;
    if (right && box.left - 12 - width >= 16) {
      place = { left: box.left - 12 - width, top: Math.max(16, Math.min(box.top, window.innerHeight - box.card - 16)) };
    } else {
      const left = Math.max(16, Math.min(right ? box.left + box.width - width : box.left, window.innerWidth - width - 16));
      const fitsBelow = below + box.card + 16 < window.innerHeight;
      const beside = !fitsBelow && box.top - 12 - box.card < 16 && box.left + box.width + 12 + width <= window.innerWidth - 16;
      place = beside
        ? { left: box.left + box.width + 12, top: Math.max(16, Math.min(box.top, window.innerHeight - box.card - 16)) }
        : { left, top: fitsBelow ? below : Math.max(16, box.top - 12 - box.card) }; // above, kept on screen
    }
  }
  const close = () => {
    console.info("[shows-guide] closed", { at: done ? "done" : step.n });
    save("done");
  };
  return (
    <>
      {box ? (
        <div
          className={`shows-guide-ring${!done && step.dim ? " is-dim" : ""}`}
          style={{ top: box.top - 4, left: box.left - 4, width: box.width + 8, height: box.height + 8 }}
          data-testid="shows-guide-ring"
        />
      ) : null}
      <aside className="shows-guide" aria-live="polite" aria-label="Shows guide" data-testid="shows-guide" data-step={done ? "done" : step.n} style={place} ref={card}>
        <p className="eyebrow">{done ? "Cut · done" : `${step.chapter} · ${step.n} of ${step.total}`}</p>
        <span className="shows-guide-bar" aria-hidden="true">
          <i style={{ width: done ? "100%" : `${(step.n / step.total) * 100}%` }} />
        </span>
        <h3>{title}</h3>
        <p className="muted">
          {done ? "The Cut plays your approved takes in order. Click Use approved takes, then Export episode for the MP4." : step.copy}
        </p>
        {done || step.tip ? (
          <p className="shows-guide-tip">
            {done ? "Next: approve a keyframe on each storyboard card, then Animate approved renders all the videos in one batch. Click Guide in the top bar anytime to revisit." : step.tip}
          </p>
        ) : null}
        <div className="shows-guide-actions">
          {!done && step.mark ? (
            <button
              type="button"
              className="run olf-small"
              onClick={() => {
                console.info("[shows-guide] got it", { mark: step.mark });
                save([...marks, step.mark].join(" ").trim());
              }}
              data-testid="shows-guide-next"
            >
              Got it
            </button>
          ) : null}
          <button
            type="button"
            className={done ? "run olf-small" : "ghost olf-small"}
            onClick={close}
            title="Click Guide in the top bar or Shows screen to open this again."
            data-testid="shows-guide-close"
          >
            {done ? "Finish" : "Skip guide"}
          </button>
        </div>
      </aside>
    </>
  );
}
