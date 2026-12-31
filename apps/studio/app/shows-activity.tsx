"use client";

import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { projectKey, withProject } from "../lib/projects";
import { type OlfShow, episodeShots, fileUrl, partRoute, updatedText } from "../lib/shows";
import { ACTIVITY_GROUPS, type ActivityGroup, type ActivityRow, type ActivityScope, SNOOZE_CHOICES, type SnoozeChoice, activityGroup, activityNews, activityPlace, activityScopes, activityTitle, activityWords, agoText, matchActivity, snoozeUntil } from "../lib/shows-activity";
import { stillOf } from "../lib/shows-assets";
import { newThreadTip, onMac } from "../lib/shows-new-thread";
import { message, olf, send } from "./shows-api";
import { Armed, More, NOTE_EVENT, TitleInput } from "./shows-threads";
import { focusLate } from "./ui/focus";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import "./shows-activity.css";

/**
 * Activity (COREPRODUC-864): the threads of every show in one list at the left of the pages of the
 * director view, as the sidebar of T3 Code (COREPRODUC-1060; it was at the right before the talk was in the middle). The first note opens it, and it stays open until the person
 * closes it (COREPRODUC-999); it covers a phone.
 * In a small window a shot and the full cut have no room for it, so there it opens over the page.
 */

const POLL_MS = 3000; // as the notes of one show
const QUIET_MS = 15_000; // the number on the button, while the panel is closed
const OPEN_KEY = "vinci-shows-activity-open-v2"; // the last visit with notes: "1" open, "0" closed (v1 kept the cross of an empty panel too)
const PHONE = "(max-width: 559.98px)";
const WIDE = "(min-width: 1280px)"; // the Studio rail, a picture with its conversation, and the panel
const UNDO_MS = 5000; // how long Undo stays after a row action
const HOLD_MS = 480; // a hold on a row opens its menu (Android sends its own `contextmenu` sooner)
const ICON = { clock: "M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM8 5v3.2l2.2 1.4", check: "M3.5 8.4l3 3 6-6.8", work: "M2.5 7v2M5.2 5v6M8 6.2v3.6M10.8 4v8M13.5 7v2" };
const GROUP_ICON: Record<string, string> = { working: ICON.work, snoozed: ICON.clock, settled: ICON.check };

type Change = (row: ActivityRow, method: "PATCH" | "DELETE", body: Record<string, unknown>) => Promise<boolean>;

/** The panel's state. The page keeps it, so groups, scope, search and scroll are there on the way back. */
export type Activity = {
  rows: ActivityRow[] | null;
  /** Threads that the daemon did not read yet (its first read of many shows). */
  loading: number;
  error: string;
  /** What changed since the last read, for a screen reader. */
  news: string;
  shown: boolean;
  /** The panel is a column of this page; else it opens over it. */
  docked: boolean;
  toggle: () => void;
  close: () => void;
  /** Closed for this visit, with the choice of the person kept: on a phone the panel would cover the page that they just asked for. */
  aside: () => void;
  retry: () => void;
  change: Change;
  scope: ActivityScope;
  setScope: (scope: ActivityScope) => void;
  query: string;
  setQuery: (query: string) => void;
  folded: ReadonlySet<ActivityGroup>;
  fold: (group: ActivityGroup) => void;
  scroll: RefObject<number>;
  button: RefObject<HTMLButtonElement | null>;
  /** Where the page is (`routePart`): the light behind the panel has the colours of an open shot. */
  place: string;
};

/**
 * An open menu holds the list still. A row that went to another group closed its menu under the
 * pointer, for example when its agent answered, so a press on Settle did nothing (COREPRODUC-918).
 */
const menuOpen = () => !!document.querySelector('.olf-activity [role="menu"]');

/** True while the window matches a media query. */
function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    () => window.matchMedia(query).matches,
    () => false, // the server's first draft has no screen
  );
}

/** True on a narrow phone: the panel covers the screen. */
export const usePhone = () => useMedia(PHONE);

/** True when the panel fits beside a picture and its conversation. */
export const useWide = () => useMedia(WIDE);

/** The choice of the person, which counts only with notes in the list: open, closed for good, or null before the first note. */
const kept = (): boolean | null => {
  try {
    const word = window.localStorage.getItem(projectKey(OPEN_KEY));
    return word ? word === "1" : null;
  } catch {
    return null; // no storage: as on the first visit
  }
};
/** Keep it for the next visit; null: there is no choice any more. */
const keep = (choice: boolean | null): void => {
  try {
    if (choice === null) window.localStorage.removeItem(projectKey(OPEN_KEY));
    else window.localStorage.setItem(projectKey(OPEN_KEY), choice ? "1" : "0");
  } catch {
    // no storage: the choice lives while the page does
  }
};

/**
 * Read the threads of all shows while the Studio is on screen.
 *
 * Args:
 *   on: The director view is on and the daemon has `GET /olf/activity` (a host has not, COREPRODUC-887).
 *   path: The open show, which can be in a folder that the show list does not have ("" none).
 *   docked: This page has room for the panel as a column.
 *   place: Where the page is: a panel that opened over a page closes when the person leaves it.
 *   opens: A show still opens: the list can miss its notes.
 */
export function useActivity(on: boolean, path: string, docked: boolean, place: string, opens: () => boolean): Activity {
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [loading, setLoading] = useState(0);
  const [error, setError] = useState("");
  const [news, setNews] = useState("");
  const [, setMinute] = useState(0); // the ages go on without a change in the list
  const [choice, setChoice] = useState(kept);
  const [look, setLook] = useState<boolean | null>(null); // what the person pressed while the list had no notes: for this visit only
  const pressed = useRef(look); // the same, between an answer and its render
  pressed.current = look;
  const [over, setOver] = useState("");
  useEffect(() => setOver(""), [place, docked]); // on the way back to that page, or to this width, it is closed
  const [scope, setScope] = useState<ActivityScope>({ show: "", episodes: [], label: "All shows" });
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<ReadonlySet<ActivityGroup>>(new Set(["working", "snoozed", "settled"]));
  const scroll = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  const run = useRef(0);
  const known = useRef<ActivityRow[] | null>(null);
  const failed = useRef(0); // when the last change failed: its words stay long enough to read
  const shown = on && (docked ? (look ?? Boolean(choice)) : over === place);
  const load = useCallback(async () => {
    const mine = ++run.current;
    try {
      const body = await olf<{ threads: ActivityRow[]; loading: number }>(withProject(`/activity${path ? `?path=${encodeURIComponent(path)}` : ""}`));
      if (mine !== run.current || menuOpen()) return; // a newer read owns the list; the next one comes in 3 s
      setLoading(body.loading);
      setMinute(Math.floor(Date.now() / 60_000));
      if (Date.now() - failed.current > 10_000) setError("");
      if (!body.threads.length && (body.loading || opens())) { // no note, and more can come: the next read knows
        if (known.current?.length) setRows((known.current = null)); // the last note in the list is gone
        return;
      }
      const before = known.current;
      const words = before ? activityNews(before, body.threads) : "";
      known.current = body.threads;
      if (words) setNews(words);
      setRows((old) => (JSON.stringify(old) === JSON.stringify(body.threads) ? old : body.threads));
      const last = kept(); // now: another window can have changed it
      const noted = (list: ActivityRow[] | null) => Boolean(list?.some((row) => !row.start)); // the talk that starts a show is on its own page
      if (!body.threads.length) {
        if (last) keep(null); // the last note is gone: the panel stays for this visit, and the next one starts without it
      } else if (!noted(before) && (last !== null || noted(body.threads))) {
        // The first note opens it: an empty panel only takes room. A press before the first read is a choice too, a press on an empty panel is none.
        const next = (before ? null : pressed.current) ?? last ?? true;
        keep(next);
        setChoice(next);
        setLook((old) => old || null);
        if (last === null) setFolded((old) => new Set([...old].filter((one) => one !== "working"))); // an agent takes that note next: its row stays in view
      }
    } catch (err) {
      if (mine !== run.current) return;
      console.warn("[activity] could not read the threads", { error: message(err) });
      setError(known.current ? "This list is not up to date. Trying again…" : `Could not load the notes: ${message(err)}`);
    }
  }, [path, opens]);
  useEffect(() => {
    if (!on) return;
    const tick = () => void (document.hidden || load());
    let wait = 0;
    const noted = (event: Event) => {
      const { detail } = event as CustomEvent<boolean | null>;
      // A new note, and the first read still runs: a cross before it was on an empty panel.
      if (detail && !known.current && kept() === null) setLook((old) => old || null);
      if (typeof detail !== "boolean") return tick();
      // The agent of a note starts a moment later and sends this event too. Bug fixed (at each message to an agent since
      // COREPRODUC-864, 0 reports, found in a recording): a read before that said "No answer" for about a second.
      window.clearTimeout(wait);
      wait = window.setTimeout(tick, 250);
    };
    tick();
    const timer = window.setInterval(tick, shown ? POLL_MS : QUIET_MS);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener(NOTE_EVENT, noted);
    return () => {
      run.current += 1; // drop the read that still runs
      window.clearInterval(timer);
      window.clearTimeout(wait);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener(NOTE_EVENT, noted);
    };
  }, [on, shown, load]);
  const show = (next: boolean) => {
    console.info("[activity]", next ? "opened" : "closed", { docked });
    if (!docked) return setOver(next ? place : "");
    if (!rows?.length) return setLook(next);
    keep(next);
    setChoice(next);
    setLook(null);
  };
  const change: Change = async (row, method, body) => {
    setError("");
    try {
      await olf("/threads", send(method, { path: row.show, thread: row.id, ...body }));
      console.info("[activity] thread changed", { method, thread: row.id, fields: Object.keys(body) });
      return true;
    } catch (err) {
      failed.current = Date.now();
      setError(message(err));
      console.warn("[activity] could not change the thread", { thread: row.id, error: message(err) });
      return false;
    } finally {
      await load();
    }
  };
  return {
    rows,
    loading,
    error,
    news,
    shown,
    docked,
    toggle: () => show(!shown),
    close: () => {
      flushSync(() => show(false)); // a phone's dialog keeps the page inert until it is gone: no focus before that
      button.current?.focus();
    },
    aside: () => setLook(false),
    retry: () => (setError(""), void load()),
    change,
    scope,
    setScope: (next) => (setScope(next), console.info("[activity] scope", { show: next.show || "all", episodes: next.episodes.length })),
    query,
    setQuery,
    folded,
    fold: (group) => setFolded((old) => new Set(old.has(group) ? [...old].filter((one) => one !== group) : [...old, group])),
    scroll,
    button,
    place,
  };
}

/** The button in the Studio's top bar, on every page of Shows: an icon, with the number of notes that wait for the director on its corner. */
export function ActivityButton({ activity }: { activity: Activity }) {
  const waits = activity.rows?.filter((row) => activityGroup(row) === "you").length || 0;
  return (
    <button
      ref={activity.button}
      type="button"
      className="olf-x olf-activity-btn"
      aria-expanded={activity.shown}
      aria-label={waits ? `Activity, ${waits} for you` : "Activity"}
      title="Activity: the notes of all shows"
      onClick={activity.toggle}
      data-testid="activity-button"
    >
      <DockIcon d={activity.shown ? DOCK_ICON.closeLeft : DOCK_ICON.openLeft} />
      {waits ? <span className="olf-activity-amber">{waits}</span> : null}
    </button>
  );
}

/**
 * The panel: a scope, New thread, a search, and the threads by group. A row opens its thread.
 *
 * Args:
 *   show: The open show: its seasons and episodes are in the scope menu.
 *   onOpen: Go to the thread, also in another show.
 *   onNew: New thread; `here`: in the open show, with no question (Shift and a press).
 */
export function ActivityPanel({ activity, show, onOpen, onNew }: { activity: Activity; show: OlfShow | null; onOpen: (row: ActivityRow) => void; onNew: (here: boolean) => void }) {
  const phone = usePhone();
  if (!activity.shown) return null;
  const body = (
    <Panel
      activity={activity}
      show={show}
      onOpen={(row) => {
        if (!activity.docked) activity.toggle(); // it lies over the notes that the row goes to
        onOpen(row);
      }}
      onNew={onNew}
    />
  );
  if (phone) return <Cover onClose={activity.close}>{body}</Cover>;
  return (
    <aside className="olf-activity" aria-label="Activity" data-over={activity.docked ? undefined : "1"} onKeyDown={(event) => onEscape(event, activity.close)} data-testid="activity">
      {body}
    </aside>
  );
}

/** Escape closes an open menu first (`More` does it), then the panel. */
function onEscape(event: KeyboardEvent<HTMLElement>, close: () => void): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  event.preventDefault(); // a phone's dialog must not close under an open menu
  if (!event.currentTarget.querySelector('[role="menu"]')) close();
}

/** The whole screen of a phone: a modal dialog, so the browser makes the page behind it inert. */
function Cover({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const root = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    root.current?.showModal();
    root.current?.focus(); // the screen reader says "Activity"; no control looks pressed
  }, []);
  return (
    <dialog
      ref={root}
      tabIndex={-1}
      className="olf-activity olf-activity-cover"
      aria-label="Activity"
      onKeyDown={(event) => onEscape(event, onClose)}
      onCancel={(event) => {
        event.preventDefault(); // the Back gesture of a phone: the page closes it, so the button knows
        onClose();
      }}
      data-testid="activity"
    >
      {children}
    </dialog>
  );
}

/**
 * Swipe and hold on a row with a finger (the prototype's "Keep controls off the screen"): the row follows
 * the finger, and a release after a third of its width settles it (to the right) or snoozes it for an
 * hour (to the left). A vertical move scrolls the list. A hold opens the row's menu.
 */
function useRowTouch(act: (row: ActivityRow, side: "right" | "left") => void) {
  const now = useRef<{ row: ActivityRow; el: HTMLElement; x: number; y: number; dx: number; side: "" | "x" | "y"; timer: number; held: boolean } | null>(null);
  const end = (run: boolean) => {
    const one = now.current;
    if (!one) return;
    window.clearTimeout(one.timer);
    now.current = null;
    const armed = Math.abs(one.dx) > one.el.offsetWidth / 3;
    one.el.style.transform = "";
    delete one.el.dataset.swipe;
    delete one.el.dataset.armed;
    if (one.held) one.el.dataset.held = "1"; // for the touchend that comes next
    if (run && one.side === "x" && armed) act(one.row, one.dx > 0 ? "right" : "left");
  };
  return (row: ActivityRow) => ({
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch" || (event.target as HTMLElement).closest('[role="menu"], input')) return;
      const el = event.currentTarget;
      delete el.dataset.held;
      const timer = window.setTimeout(() => {
        if (!now.current || now.current.side) return;
        now.current.held = true;
        openMenu(el);
      }, HOLD_MS);
      now.current = { row, el, x: event.clientX, y: event.clientY, dx: 0, side: "", timer, held: false };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      const one = now.current;
      if (!one || one.el !== event.currentTarget) return;
      if (one.el.querySelector('[aria-expanded="true"]')) return; // the hold opened its menu: the row stays, and the menu with it
      const [dx, dy] = [event.clientX - one.x, event.clientY - one.y];
      if (!one.side && Math.hypot(dx, dy) > 8) {
        one.side = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        window.clearTimeout(one.timer);
      }
      if (one.side !== "x") return;
      one.dx = dx;
      one.el.style.transform = `translateX(${dx}px)`;
      one.el.dataset.swipe = dx > 0 ? "right" : "left";
      if (Math.abs(dx) > one.el.offsetWidth / 3) one.el.dataset.armed = "1";
      else delete one.el.dataset.armed;
    },
    onPointerUp: () => end(true),
    onPointerCancel: () => end(false), // the browser took the move: a scroll
  });
}

/** Open a row's ⋯ menu, unless it is open (Android's own `contextmenu` can come before the hold's timer). */
function openMenu(el: HTMLElement): void {
  const more = el.querySelector<HTMLElement>('[data-testid="activity-more"]');
  if (more?.getAttribute("aria-expanded") === "false") more.click();
}

function Panel({ activity, show, onOpen, onNew }: { activity: Activity; show: OlfShow | null; onOpen: (row: ActivityRow) => void; onNew: (here: boolean) => void }) {
  const { rows, scope, query, folded, scroll } = activity;
  const [renaming, setRenaming] = useState("");
  // The search field, behind its icon as in the prototype. "asked": a press on the icon, which moves the focus to it;
  // "open": the panel came back with its search, and the focus stays on the card of the page.
  const [finding, setFinding] = useState(query ? "open" : "");
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [said, setSaid] = useState(""); // a delete: its row is gone, so no state says it
  const [undo, setUndo] = useState<{ words: string; run: () => void } | null>(null);
  const ready = rows !== null;
  useLayoutEffect(() => {
    if (ready && list.current) list.current.scrollTop = scroll.current; // the way back from a shot
  }, [ready, scroll]);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);
  const scopes = useMemo(() => activityScopes(rows || [], show, scope.show), [rows, show, scope.show]);
  // The colour of a show's name, one of four, so notes of two shows are easy to tell apart. The order is by path: it does not change with the news.
  const tones = useMemo(() => new Map([...new Set((rows || []).map((row) => row.show))].sort().map((path, i) => [path, i % 4])), [rows]);
  const found = useMemo(() => matchActivity(rows || [], scope, query), [rows, scope, query]);
  // Bug fixed before release (1 of 3 test runs, 2026-12-23): a poll during a change left the row where it was for one more
  // render, so it took the focus and lost it when it moved. Now the focus waits until the change shows (`waits` is
  // false), not for any other group: an agent that answered during a Settle moved the row too (COREPRODUC-918).
  const goal = useRef<{ row: ActivityRow; group: ActivityGroup; waits: (now: ActivityRow) => boolean; until: number } | null>(null);
  /** Focus a row's button; a folded or deleted row gives the focus to its group, else to the scope. */
  const focusRow = (id: string, group: ActivityGroup) => {
    const find = (selector: string) => root.current?.querySelector<HTMLElement>(selector);
    focusLate(find(`[data-row="${id}"] .olf-activity-open`) || find(`[data-group="${group}"] > button`) || find("button"));
  };
  useEffect(() => {
    const now = goal.current;
    if (!now || rows?.some((row) => row.show === now.row.show && row.id === now.row.id && now.waits(row))) return;
    goal.current = null;
    const at = document.activeElement;
    // Too late, or the person went on to something else: leave the focus there.
    if (Date.now() < now.until && (!at || at === document.body || at.closest(`[data-row="${now.row.id}"]`))) focusRow(now.row.id, now.group);
  }, [rows]);
  /** Each change starts here. The Undo of the change before goes at once: a press during the save undid the wrong change. */
  const follow = (row: ActivityRow, group: ActivityGroup, waits: (now: ActivityRow) => boolean) => {
    setUndo(null);
    goal.current = { row, group, waits, until: Date.now() + 10_000 };
  };
  /** Settle or reopen; `back` is an Undo, which offers no Undo again. */
  const settle = async (row: ActivityRow, back = false) => {
    const settled = row.state !== "settled";
    follow(row, settled ? "settled" : activityGroup({ ...row, state: "done" }), (now) => (now.state === "settled") === (row.state === "settled"));
    if (!(await activity.change(row, "PATCH", { settled }))) return void (goal.current = null);
    if (!back) setUndo({ words: `${settled ? "Settled" : "Reopened"} ${activityTitle(row)}.`, run: () => void settle({ ...row, state: settled ? "settled" : "done" }, true) });
  };
  /** Snooze (COREPRODUC-913), or wake with no choice. It is in the thread's file, so every browser agrees. An Undo of a wake gives the old `until`. */
  const snooze = async (row: ActivityRow, choice: SnoozeChoice | null, back = false, until = choice && snoozeUntil(choice)) => {
    follow(row, choice ? "snoozed" : activityGroup({ ...row, snoozed: null }), (now) => Boolean(now.snoozed) === Boolean(row.snoozed));
    const body = choice ? { snoozed: true, until } : { snoozed: false };
    if (!(await activity.change(row, "PATCH", body))) return void (goal.current = null);
    const label = choice ? SNOOZE_CHOICES.find((one) => one.id === choice)?.label.toLowerCase() : "";
    if (!back) setUndo({ words: choice ? `Snoozed ${activityTitle(row)} ${label}.` : `${activityTitle(row)} is back.`, run: () => void snooze({ ...row, snoozed: choice ? { at: "", until: null } : null }, row.snoozed ? "answer" : null, true, row.snoozed?.until) });
  };
  const remove = async (row: ActivityRow) => {
    follow(row, activityGroup(row), () => true); // until it is gone
    if (await activity.change(row, "DELETE", { message: "", last: row.last })) setSaid(`Deleted ${activityTitle(row)}.`);
    else goal.current = null;
  };
  const rename = async (row: ActivityRow, title: string | null) => {
    setRenaming("");
    if (title !== null) await activity.change(row, "PATCH", { title });
    window.requestAnimationFrame(() => focusRow(row.id, activityGroup(row)));
  };
  const touch = useRowTouch((row, side) => {
    console.info("[activity] swipe", { thread: row.id, side });
    if (side === "right") return void settle(row);
    if (row.state !== "settled") void snooze(row, row.snoozed ? null : "hour");
  });
  // The light behind the glass: the picture of the open shot, else of the first shot of the open episode, else of the first note.
  const at = partRoute(activity.place);
  const episode = show && (show.episodes.find((one) => at?.view === "direct" && one.id === at.episode) || show.episodes[0]);
  const shots = episodeShots(episode || undefined);
  const shot = at?.view === "direct" && shots.includes(at.at) ? at.at : shots[0] || "";
  const glow = (show && stillOf(show, shot)) || rows?.flatMap((row) => (row.picture ? [fileUrl(row.show, row.picture)] : []))[0];
  const item = (row: ActivityRow) => {
    const [title, place, words] = [activityTitle(row), activityPlace(row), activityWords(row)];
    const where = [row.show_title, place].filter(Boolean).join(" · ");
    const settled = row.state === "settled";
    const here = show?.path === row.show && at?.view === "direct" && at.thread === row.id && (at.at === "thread" ? "page" : "true"); // open on its own page, or beside its shot or the full cut
    return (
      <li
        key={row.show + row.id}
        className="olf-activity-row"
        data-row={row.id}
        data-state={row.state}
        onContextMenu={(event) => {
          if (renaming === row.id) return; // the field keeps the browser's own menu
          event.preventDefault();
          openMenu(event.currentTarget);
        }}
        onTouchEnd={(event) => {
          if (!event.currentTarget.dataset.held) return;
          delete event.currentTarget.dataset.held;
          if (event.cancelable) event.preventDefault(); // a hold opened the menu: its release is no press (a press would take the focus and close the menu); after a drift there is no press
        }}
        {...touch(row)}
        data-testid="activity-row"
      >
        {renaming === row.id ? (
          <TitleInput title={title} onDone={(next) => void rename(row, next)} />
        ) : (
          <button
            type="button"
            className="olf-activity-open"
            aria-current={here || undefined}
            aria-label={[title, where, words, updatedText(row.updated)].filter(Boolean).join(", ")}
            title={row.words || undefined}
            aria-description={query ? row.words : undefined}
            onClick={() => onOpen(row)}
          >
            <span className={`olf-activity-pic${row.views ? " w-four" : ""}`} data-none={row.picture ? undefined : "1"} aria-hidden>
              {row.picture ? <img src={fileUrl(row.show, row.picture)} alt="" loading="lazy" decoding="async" onError={(event) => event.currentTarget.remove()} /> : <DockIcon d={DOCK_ICON.film} />}
            </span>
            <span className="olf-activity-line">
              <b>{title}</b>
              <time dateTime={row.updated}>{agoText(row.updated)}</time>
            </span>
            <span className="olf-activity-line">
              <span className="olf-activity-place">
                <span className="olf-activity-show" data-tone={tones.get(row.show)}>{row.show_title}</span>
                {place ? ` · ${place}` : ""}
              </span>
              {words ? (
                <span className="olf-activity-state" data-state={row.state} data-why={row.why || undefined}>
                  {row.state === "working" ? <i className="olf-turn-dot" data-state={row.turn?.state} /> : null}
                  {words}
                </span>
              ) : null}
            </span>
            {query && row.words ? <span className="olf-activity-said">{row.words}</span> : null}
          </button>
        )}
        {/* As the sidebar row of T3 Code: Snooze and Settle take the place of the age on hover or focus. */}
        <span className="olf-activity-acts">
          {settled ? null : row.snoozed ? (
            <button type="button" className="olf-x" aria-label={`Wake ${title}`} title="Wake" onClick={() => void snooze(row, null)} data-testid="activity-wake">
              <DockIcon d={DOCK_ICON.undo} />
            </button>
          ) : (
            <More label={`Snooze ${title}`} menu="Snooze" testId="activity-snooze" trigger={<DockIcon d={ICON.clock} />}>
              {(close) =>
                SNOOZE_CHOICES.map((one) => (
                  <button key={one.id} type="button" role="menuitem" onClick={() => (close(), void snooze(row, one.id))} data-testid={`activity-snooze-${one.id}`}>
                    {one.label}
                  </button>
                ))
              }
            </More>
          )}
          <button type="button" className="olf-x" aria-label={`${settled ? "Reopen" : "Settle"} ${title}`} title={settled ? "Reopen" : "Settle"} onClick={() => void settle(row)} data-testid="activity-settle-now">
            <DockIcon d={settled ? DOCK_ICON.undo : ICON.check} />
          </button>
          <More label={`More for ${title}`} testId="activity-more">
            {(close) => (
              <>
                <button type="button" role="menuitem" onClick={() => (close(), void settle(row))} data-testid="activity-settle">
                  {settled ? "Reopen" : "Settle"}
                </button>
                {settled ? null : row.snoozed ? (
                  <button type="button" role="menuitem" onClick={() => (close(), void snooze(row, null))} data-testid="activity-wake-menu">
                    Wake
                  </button>
                ) : (
                  SNOOZE_CHOICES.map((one) => (
                    <button key={one.id} type="button" role="menuitem" onClick={() => (close(), void snooze(row, one.id))} data-testid={`activity-menu-snooze-${one.id}`}>
                      {`Snooze ${one.label.toLowerCase()}`}
                    </button>
                  ))
                )}
                <button type="button" role="menuitem" onClick={() => (close(), setRenaming(row.id))} data-testid="activity-rename">
                  Rename
                </button>
                <Armed label="Delete note" sure={row.count > 1 ? "Delete note and answers" : "Delete for good"} testId="activity-delete" onRun={() => (close(), void remove(row))} />
              </>
            )}
          </More>
        </span>
      </li>
    );
  };
  const groups = ACTIVITY_GROUPS.map((group) => ({ ...group, rows: found.filter((row) => activityGroup(row) === group.id) }));
  const [top, ...dock] = groups;
  return (
    <div className="olf-activity-in" ref={root}>
      <div className="olf-activity-glow" aria-hidden>{glow ? <img src={glow} alt="" /> : null}</div>
      <h2 className="sr-only">Activity</h2>
      <p className="sr-only" role="status" data-testid="activity-news">
        {[activity.news, said].filter(Boolean).join(" ")}
      </p>
      <header>
        <More label={`Show notes of: ${scope.label}`} menu="Show notes of" testId="activity-scope" className="olf-activity-scope" pop="olf-activity-scopes" trigger={<><DockIcon d={DOCK_ICON.film} /><b>{scope.label}</b></>}>
          {(close) =>
            scopes.map((one) => (
              <button
                key={`${one.show} ${one.label}`}
                type="button"
                role="menuitemradio"
                aria-checked={one.show === scope.show && one.episodes.join() === scope.episodes.join()}
                className={one.show === scope.show && one.episodes.join() === scope.episodes.join() ? "on" : undefined}
                data-level={one.level || undefined}
                onClick={() => (close(), activity.setScope(one))}
              >
                {one.name}
              </button>
            ))
          }
        </More>
        <span className="olf-grow" />
        <button
          type="button"
          className="olf-x"
          aria-label="Search notes"
          title="Search notes"
          aria-expanded={!!finding}
          onClick={() => {
            if (finding) activity.setQuery("");
            setFinding(finding ? "" : "asked");
          }}
          data-testid="activity-find"
        >
          <DockIcon d={DOCK_ICON.zoom} />
        </button>
        <button type="button" className="olf-x" aria-label="New thread" title={newThreadTip(onMac())} aria-haspopup="dialog" onClick={(event) => onNew(event.shiftKey)} data-testid="activity-new">
          <DockIcon d={DOCK_ICON.pen} />
        </button>
        <button type="button" className="olf-x" aria-label="Close Activity" onClick={activity.close} data-testid="activity-close">
          <DockIcon d={DOCK_ICON.close} />
        </button>
      </header>
      {finding ? (
        <input type="search" className="olf-input" autoFocus={finding === "asked"} value={query} onChange={(event) => activity.setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault(); // the first Escape clears the search, the next one closes the field, then the panel
            if (query) return activity.setQuery("");
            setFinding("");
            root.current?.querySelector<HTMLElement>('[data-testid="activity-find"]')?.focus();
          }}
          placeholder="Search notes" aria-label="Search notes" data-testid="activity-search" />
      ) : null}
      {activity.error ? (
        <p className="olf-error" role="alert" data-testid="activity-error">
          {activity.error}{" "}
          {rows ? null : (
            <button type="button" className="ghost olf-small" onClick={activity.retry}>
              Try again
            </button>
          )}
        </p>
      ) : null}
      {rows?.length ? (
        <>
          <section className="olf-activity-top" data-group="you" aria-labelledby="olf-activity-you" data-testid="activity-you">
            <h3 id="olf-activity-you">
              {top.label}
              {top.rows.length ? <span className="olf-activity-amber">{top.rows.length}</span> : null}
            </h3>
            {top.rows.length ? (
              <ul className="olf-activity-list" aria-label={top.label} ref={list} onScroll={(event) => void (scroll.current = event.currentTarget.scrollTop)}>
                {top.rows.map(item)}
              </ul>
            ) : (
              <p className="muted olf-activity-none" data-testid="activity-empty">
                {found.length ? "Nothing waits for you." : "No note matches."}
              </p>
            )}
          </section>
          {/* Working, Snoozed and Settled sit at the bottom, folded; each list scrolls by itself, so the heads stay in reach. */}
          <div className="olf-activity-dock">
            {dock.map((group) => (
              <div key={group.id} className="olf-activity-group" data-group={group.id} data-testid={`activity-${group.id}`}>
                <button type="button" className="olf-activity-head" aria-expanded={!folded.has(group.id)} onClick={() => activity.fold(group.id)}>
                  <DockIcon d={GROUP_ICON[group.id]} />
                  <span>{group.label}</span>
                  <span className="olf-activity-n">{group.rows.length}</span>
                  <span className="olf-helper-turn" aria-hidden>
                    <DockIcon d={DOCK_ICON.down} />
                  </span>
                </button>
                {folded.has(group.id) || !group.rows.length ? null : (
                  <ul className="olf-activity-list" aria-label={group.label}>
                    {group.rows.map(item)}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </>
      ) : rows ? (
        <p className="muted olf-activity-none" data-testid="activity-empty">
          No threads yet. Start one with the pen, or write a note on a shot.
        </p>
      ) : activity.error ? null : (
        <p className="muted olf-activity-none">Loading the notes…</p>
      )}
      {activity.loading ? <p className="muted olf-small-text olf-activity-late">{`Reading ${activity.loading} more…`}</p> : null}
      {undo ? (
        <p className="olf-activity-undo" data-testid="activity-undo">
          <span>{undo.words}</span>
          <button type="button" className="ghost olf-small" onClick={() => (undo.run(), setUndo(null))}>
            Undo
          </button>
        </p>
      ) : null}
    </div>
  );
}
