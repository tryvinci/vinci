"use client";

import { type RefObject, createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type OlfShow, episodeShots, reviewTakes } from "../lib/shows";
import { message, olf, send, useOlfRoute } from "./shows-api";
import { openPanel } from "./shows-review";

/**
 * An agent shows the director a place in the open director view, and reads what is on the screen
 * (`vinci.olf_view`, COREPRODUC-861). While the page is visible it tells the daemon once a second what it
 * shows (`POST /olf/view`), and the answer has the move that an agent asked for. While the director works
 * here, a move is only a line with **Go**.
 */

/** A place of the director view: where a key, a click and an agent go (`open` in shows-direct.tsx). */
export type Place = {
  episode: string;
  /** "" for the grid, "cut" for the full cut, "thread" for a thread's own page, "world" for World, or a shot ID. */
  at: string;
  /** The entry of World on screen; none: all of it. */
  entry?: string;
  /** The scene of a movie whose shots are on the screen, on its grid. */
  scene?: string;
  take?: string;
  /** Seconds in the take's file, or in the full cut. */
  time?: number;
  play?: boolean;
  thread?: string;
  /** The talk beside it ("": none), for the way back; unset: the talk on screen stays. */
  talk?: string;
};

/** What a viewer page shows (`Screen` in olf_view.py); `work`: what the director does in it, else "". */
export type Screen = { take?: string; time?: number; take_time?: number; clip?: number; playing?: boolean; thread?: string; work?: string };

type Desk = { read: RefObject<(() => Screen) | null>; seek: Place | null; landed: () => void };
/** Between the page and its viewer: how to read the screen, and the take and second that the viewer goes to next. */
export const ViewDesk = createContext<Desk>({ read: { current: null }, seek: null, landed: () => undefined });

type Move = { id: string; by: string; place: Place };
/** The quiet line: who moved the view, or wants to. `back` is the place from before. */
type Line = { path: string; by: string; place: Place; name: string; offer: boolean; back?: Place; at: number };

const EVERY = 1000; // ms between two reports
const QUIET = 2000; // ms after a key or a press in which a move is only an offer
const SETTLE = 1000; // ms after a move in which nothing is approved

// They outlive the page of one episode: another episode, or a thread's own page, mounts a new one.
const TAB = Math.random().toString(36).slice(2);
let count = 0;
let used = Date.now(); // the last input of any kind
let acted = 0; // the last key or press
let pressed = false;
let movedAt = -SETTLE;
let answered: { done?: string; result?: "moved" | "offered" | "failed" } = {}; // sent with each report, so a lost answer moves nothing twice
let landing: Place | null = null;
let kept: Line | null = null;

/**
 * When the key or the mouse was pressed (ms), for the guards against a second press. A slow page gets to the second
 * press of a double click late, when it would count as a new one: it approved a take that nobody had seen yet.
 */
export function pressedAt(): number {
  return window.event?.timeStamp ?? performance.now();
}

/** True just after an agent moved the view: a key or a click that was meant for the page before approves nothing. */
export function justMoved(): boolean {
  return pressedAt() - movedAt < SETTLE;
}

/** What the director does outside the viewer that a move would break, else "". */
function working(): string {
  const field = document.activeElement?.closest<HTMLInputElement>("textarea, select, input:not([type=range], [type=checkbox])");
  if (field?.value) return "types";
  if (document.querySelector("[role=dialog], [role=menu]")) return "has a menu open";
  return pressed || Date.now() - acted < QUIET ? "uses the page" : "";
}

/** True when the page can show a place: a new take or shot can be missing until the show loads again. */
function has(show: OlfShow, { episode, at, take }: Place): boolean {
  if (at === "thread" || at === "world") return true; // the page says it when the thread is gone
  const own = show.episodes.find((one) => one.id === episode);
  return Boolean(own) && (!at || at === "cut" || episodeShots(own).includes(at)) && (!take || reviewTakes(show, at).some((one) => one.id === take));
}

/** The viewer's side: it tells what it shows, and goes to the take and second of a move. `show` runs once for each. */
export function useOnScreen(at: string, read: () => Screen, show: (place: Place) => void) {
  const desk = useContext(ViewDesk);
  useEffect(() => {
    desk.read.current = read;
    return () => void (desk.read.current = null);
  });
  useEffect(() => {
    if (desk.seek?.at !== at) return;
    show(desk.seek);
    desk.landed();
  }, [desk, at]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each move
}

/**
 * The page's side: one `open` for every way to go to a place, the reports to the daemon, and the line.
 *
 * Args:
 *   stays: This page goes on with a place in that episode; else a new page opens for it.
 *   here: The episode and the place that this page shows; on a thread's own page also the thread.
 *   route: Go to another page of the show.
 *   toThread: Open a thread, on the page of a shot ("": on this page).
 *   busy: What the director does on the page itself (an unsaved color), else "".
 *   name: A place in words.
 *   onRefresh: Load the show again: an agent can show a take that is new.
 */
export function useAgentView({
  show,
  stays,
  here,
  route,
  toThread,
  busy,
  name,
  onRefresh,
}: {
  show: OlfShow;
  stays: (episode: string) => boolean;
  here: { episode: string; at: string; talk: string; entry?: string; thread?: string; scene?: string; /** The 3D stage of the shot is in the place of its page. */ stage?: true };
  route: (place: Place) => void;
  toThread: (thread: string, at: string) => void;
  busy: string;
  name: (place: Place) => string;
  onRefresh: () => Promise<boolean>;
}) {
  const { path } = show;
  const on = useOlfRoute("/olf/view");
  const read = useRef<(() => Screen) | null>(null);
  const [seek, setSeek] = useState(() => landing);
  const [line, setShown] = useState<Line | null>(null);
  const setLine = (next: Line | null) => setShown((kept = next));
  const same = (place: Place) => (place.talk ?? here.talk) === here.talk && place.at === here.at && place.scene === here.scene && !here.stage && (here.at === "thread" ? place.thread === here.thread : here.at === "world" ? place.entry === here.entry : place.episode === here.episode);
  useEffect(() => {
    landing = null;
    // After the first paint, so that a screen reader reads the words of a line that came with the page.
    const timer = window.setTimeout(() => setShown(kept?.path === path && (kept.offer || Date.now() - kept.at < 5000) ? kept : null), 100);
    return () => window.clearTimeout(timer);
  }, [path]);
  // The line of a move ends when the director goes somewhere else.
  const gone = Boolean(line && !line.offer && !same(line.place));
  useEffect(() => {
    if (gone) setLine(null);
  }, [gone]);

  /** Go to a place: the one way for a key, a click and an agent (COREPRODUC-860). */
  const open = (place: Place) => {
    if (place.thread) return toThread(place.thread, same(place) ? "" : place.at);
    const next = place.take || place.time !== undefined ? place : null;
    if (stays(place.episode) && (place.talk ?? here.talk) === here.talk) setSeek(next);
    else landing = next;
    if (!same(place)) route(place);
  };
  const screen = () => {
    const seen = read.current?.() || {};
    const { stage: _stage, scene: _scene, talk: _talk, ...at } = here; // the daemon knows the shot and the grid; `work` says that a shot is staged
    return { ...at, ...seen, work: seen.work || busy || working() };
  };
  /** Move the view for an agent, and keep the way back; moves one after the other keep the director's own place. */
  const move = ({ by, place }: Pick<Move, "by" | "place">, own = false) => {
    const { take, time } = screen();
    const back = !own && kept && !kept.offer && kept.back && acted < kept.at ? kept.back : { ...here, take: here.at === "cut" ? undefined : take, time };
    movedAt = performance.now();
    setLine({ path, by, place, name: name(place), offer: false, back, at: Date.now() });
    openPanel();
    open(place);
  };
  const take = async (asked: Move) => {
    if (!has(now.current.show, asked.place)) {
      console.info("[shows] an agent shows a place that this page does not have: loading the show again", asked.place);
      await now.current.onRefresh();
      await new Promise((done) => window.setTimeout(done, 50)); // the new show is on the page
    }
    const { show, screen, name, move, setLine } = now.current;
    const { work } = screen();
    const result = !has(show, asked.place) ? "failed" : work ? "offered" : "moved";
    console.info("[shows] an agent shows a place", { by: asked.by, place: asked.place, result, work });
    answered = { done: asked.id, result };
    if (result === "offered") setLine({ path, by: asked.by, place: asked.place, name: name(asked.place), offer: true, at: Date.now() });
    if (result === "moved") move(asked);
  };
  const now = useRef({ show, onRefresh, screen, name, move, setLine, take });
  now.current = { show, onRefresh, screen, name, move, setLine, take };

  useEffect(() => {
    if (!on) return;
    const touch = (event: Event) => {
      used = Date.now();
      if (event.type === "pointermove" || event.type === "wheel") return;
      if (event.type !== "keydown") pressed = event.type === "pointerdown";
      acted = used;
    };
    const inputs = ["pointerdown", "pointerup", "pointercancel", "pointermove", "keydown", "wheel"];
    for (const type of inputs) window.addEventListener(type, touch, { capture: true, passive: true });
    let timer = 0;
    let ended = false;
    let warned = false;
    let left = false; // a page that closes is also hidden after that: it says nothing more
    let taking = "";
    const report = async (closed = false) => {
      window.clearTimeout(timer);
      if (left) return;
      left = closed;
      const body = { path, tab: TAB, n: (count += 1), idle: (Date.now() - used) / 1000, hidden: document.hidden, closed, screen: now.current.screen(), ...answered };
      let wait = EVERY;
      try {
        const { move } = await olf<{ move: Move | null }>("/view", { ...send("POST", body), keepalive: closed });
        warned = false;
        if (move && !ended && !document.hidden && move.id !== taking && move.id !== answered.done) {
          taking = move.id;
          await now.current.take(move);
          wait = 0; // the agent waits for the answer
        }
      } catch (err) {
        if (!warned) console.warn("[shows] could not tell the daemon what this page shows", { error: message(err) });
        warned = true;
      }
      window.clearTimeout(timer); // another report can have ended while this one ran
      if (!ended && !document.hidden) timer = window.setTimeout(report, wait);
    };
    const visible = () => void report(); // hidden: one last report, then none until the page is back
    const leave = () => void report(true);
    const back = () => void ((left = false), report()); // the browser kept the page (Back)
    void report();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", back);
    return () => {
      ended = true;
      leave();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", back);
      for (const type of inputs) window.removeEventListener(type, touch, { capture: true });
    };
  }, [on, path]);

  const desk = useMemo<Desk>(() => ({ read, seek, landed: () => setSeek(null) }), [seek]);
  const root = useRef<HTMLDivElement>(null);
  /** The button of the line goes away with its press: the viewer, else the page heading, takes the focus. */
  const press = (run: () => void) => () => {
    const page = root.current?.parentElement;
    run();
    window.setTimeout(() => {
      const at = document.activeElement;
      if (at && at !== document.body && !root.current?.contains(at)) return;
      const next = page?.querySelector<HTMLElement>("[data-viewer]") || page?.querySelector<HTMLElement>("h1");
      if (next?.matches("h1")) next.tabIndex = -1;
      next?.focus({ preventScroll: true });
    }, 0);
  };
  const { by, offer, back } = line || {};
  const node = on ? (
    <div className="olf-view-line" ref={root} data-moved={line && !offer ? "1" : undefined} data-testid="view-line">
      <div className={line ? "float-glass" : undefined}>
        <span role="status" data-testid="view-said">
          {line ? `${by} ${offer ? "wants to show" : "opened"} ${line.name}` : ""}
        </span>
        {line && offer ? (
          <button type="button" className="run olf-small" aria-label={`Go to ${line.name}`} onClick={press(() => move({ by: line.by, place: line.place }, true))} data-testid="view-go">
            Go
          </button>
        ) : null}
        {line && back ? (
          <button type="button" className="ghost olf-small" aria-label={`Back to ${name(back)}`} onClick={press(() => (setLine(null), open(back)))} data-testid="view-back">
            Back
          </button>
        ) : null}
        {line ? (
          <button type="button" className="olf-x" aria-label="Dismiss" onClick={press(() => setLine(null))} data-testid="view-dismiss">
            <span aria-hidden>×</span>
          </button>
        ) : null}
      </div>
    </div>
  ) : null;
  return { open, desk, line: node };
}
