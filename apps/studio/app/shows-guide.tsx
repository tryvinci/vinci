"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { type OlfShow, type ShowRoute, guideStep } from "../lib/shows";

const GUIDE_KEY = "vinci-shows-guide-v1";
/** A window event that opens the guide again (the Guide button on the Shows screen or top bar): the bible lesson and Finish are cleared. */
export const GUIDE_EVENT = "vinci-shows-guide";
const CARD_W = 300;

/** A part of the window, in whole pixels. */
type Area = { top: number; left: number; width: number; height: number };
/**
 * The target's place on screen, what the card keeps free (the whole menu, for a target in an open one), the card's own
 * height (it grows with a tip), and what the target sits in: an open menu, the top bar, or "" for the page.
 * `away`: another menu is open. The guide waits until it closes: its card and its dark page covered that menu (COREPRODUC-1012).
 */
type Box = Area & { clear: Area; card: number; inside: "menu" | "bar" | ""; away: boolean };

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

const areaOf = (el: HTMLElement): Area => {
  const r = el.getBoundingClientRect();
  return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) };
};

/**
 * Where the card goes, and the room that it has with its target.
 *
 * A target on the right has the card at its left, so the card never covers the column under it (the render panel, the
 * stage form). Else the card is under the target, or above it, or beside it when it is too tall for both (the empty
 * stage's build card). A card that does not fit goes to the bottom of the window. The card stays on the screen when
 * its target is out of view: a dark page with no card on it says nothing.
 *
 * Returns:
 *   place: The card's position. It starts under the top bar: on a phone the bar is above it and hid its first lines
 *     (2026-12-25, COREPRODUC-971).
 *   room: "middle" when the card fits with the target in the middle of the page, "top" when it fits with the target at
 *     the top (a phone), "none" when the two do not fit together (a low window).
 */
function placeCard({ clear, card, inside, away }: Box): { place: CSSProperties; room: "middle" | "top" | "none" } {
  const width = Math.min(CARD_W, window.innerWidth - 32); // as the CSS width: min(300px, 100vw - 32px)
  const bar = document.querySelector(".top")?.getBoundingClientRect().bottom || 0;
  const first = bar + 8;
  const last = Math.max(first, window.innerHeight - card - 16);
  const end = clear.top + clear.height;
  const under = inside === "bar" ? first : end + 12;
  const over = clear.top - 12 - card;
  const right = clear.left + clear.width / 2 > window.innerWidth / 2;
  const side = right ? clear.left - 12 - width : clear.left + clear.width + 12;
  const beside = inside !== "bar" && side >= 16 && side + width <= window.innerWidth - 16;
  const room = inside || beside || (window.innerHeight - bar - clear.height) / 2 >= card + 28 ? "middle" : first + clear.height + 12 <= last ? "top" : "none";
  if (away) return { room, place: { visibility: "hidden" } };
  if (beside && (right || (under > last && over < first))) return { room, place: { left: side, top: Math.max(first, Math.min(clear.top, last)) } };
  const left = Math.max(16, Math.min(right ? clear.left + clear.width - width : clear.left, window.innerWidth - width - 16));
  if (under <= last) return { room, place: { left, top: Math.max(first, under) } };
  if (over >= first) return { room, place: { left, top: Math.min(over, last) } };
  if (inside === "menu") return { room, place: { visibility: "hidden" } }; // a menu is above the card: it comes back when the menu closes
  return { room, place: { left, top: last } };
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
 *   creating: The New show page is open.
 *   loading: A show is opening.
 *   stage: The engine has the 3D scene lab: the guide stages the shot before its keyframe.
 */
export function ShowsGuide({ show, route, creating, loading, stage }: { show: OlfShow | null; route: ShowRoute; creating: boolean; loading: boolean; stage: boolean }) {
  const [saved, setSaved] = useState("done"); // read after mount: localStorage is browser-only
  const [finished, setFinished] = useState(false); // the done card stays until Finish, wherever the person goes
  const [box, setBox] = useState<Box | null>(null);
  const card = useRef<HTMLElement>(null);
  const closed = saved === "done";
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
  const off = closed || !step || !!show?.read_only; // a host's read-only sample: no card, and nothing saved
  const film = route.view === "direct"; // the director's page of the full cut, not the Cut of a website
  const targets = done ? "direct-export cut-export-button cut-use-approved" : step?.targets.join(" ") || "";
  const title = done ? "Your first shot is done" : step?.title;
  const hasVideo = !!show && Object.values(show.takes).some((take) => take.kind === "video");

  useEffect(() => {
    if (off) return;
    console.info("[shows-guide] step", done ? { done } : { n: step?.n, chapter: step?.chapter, title, targets });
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
      const menu = el?.closest<HTMLElement>('[role="menu"]');
      const next: Box | null = el ? { ...areaOf(el), clear: areaOf(menu || el), card: card.current?.offsetHeight || 200, inside: menu ? "menu" : el.closest(".top") ? "bar" : "", away: !menu && Boolean(document.querySelector('[role="menu"]')) } : null;
      const key = JSON.stringify(next);
      if (key !== last) {
        last = key;
        setBox(next);
      }
      // A new target, or one a reload pushed out of view (a dim page with its cutout off screen): scroll to it.
      const out = !!next && (next.top + next.height < 0 || next.top > window.innerHeight);
      if (el && next && (el !== scrolled || (out && !moved && performance.now() - at > 1000))) {
        scrolled = el;
        at = performance.now();
        const { room } = placeCard(next);
        const to = (room === "none" && el.querySelector<HTMLElement>(".run")) || el; // at least its main button stays free
        to.scrollIntoView({ block: room === "middle" ? "center" : "start", behavior: "smooth" });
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
  const place = box ? placeCard(box).place : { right: 24, bottom: 24 };
  const ring = box ? { top: box.top - 4, left: box.left - 4, width: box.width + 8, height: box.height + 8 } : undefined;
  const close = () => {
    console.info("[shows-guide] closed", { at: done ? "done" : step.n });
    save("done");
  };
  return (
    <>
      {box && !box.away ? <div className={`shows-guide-ring${!done && step.dim ? " is-dim" : ""}`} style={ring} data-testid="shows-guide-ring" /> : null}
      {/* An open menu and a phone's top bar are above the ring: a target in them gets one of its own. */}
      {box?.inside && !box.away ? <div className="shows-guide-ring is-over" style={ring} /> : null}
      <aside className="shows-guide" aria-live="polite" aria-label="Shows guide" data-testid="shows-guide" data-step={done ? "done" : step.n} style={place} ref={card}>
        <p className="eyebrow">{done ? `${film ? "Film" : "Cut"} · done` : `${step.chapter} · ${step.n} of ${step.total}`}</p>
        <span className="shows-guide-bar" aria-hidden="true">
          <i style={{ width: done ? "100%" : `${(step.n / step.total) * 100}%` }} />
        </span>
        <h3>{title}</h3>
        <p className="muted">
          {!done ? step.copy : film ? "The film plays your approved shots in order. Click Export film for the MP4." : "The Cut plays your approved takes in order. Click Use approved takes, then Export episode for the MP4."}
        </p>
        {done || step.tip ? (
          <p className="shows-guide-tip">
            {!done ? step.tip : film ? "Next: approve the pictures of the other shots. Then one button on the page of the film renders all their videos. Guide, in the ⋯ menu, opens this again." : "Next: approve a keyframe for each shot, then Animate approved renders all the videos in one batch. Click Guide in the top bar anytime to revisit."}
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
            title="Guide, in the top bar or in ⋯, opens this again."
            data-testid="shows-guide-close"
          >
            {done ? "Finish" : "Skip guide"}
          </button>
        </div>
      </aside>
    </>
  );
}
