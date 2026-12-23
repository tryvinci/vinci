"use client";

import { type KeyboardEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { projectKey, withProject } from "../lib/projects";
import { type OlfShow, updatedText } from "../lib/shows";
import { ACTIVITY_GROUPS, type ActivityGroup, type ActivityRow, type ActivityScope, activityNews, activityPlace, activityScopes, activityTitle, activityWords, agoText, matchActivity } from "../lib/shows-activity";
import { message, olf, send } from "./shows-api";
import { Armed, More, TitleInput } from "./shows-threads";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import "./shows-activity.css";

/**
 * Activity (COREPRODUC-864): the review threads of every show in one list beside the pages of the
 * director view, as the sidebar of T3 Code. It is open until the person closes it, and covers a phone.
 * A shot and the full cut have their own notes at the right, so there it opens over the page.
 */

const POLL_MS = 3000; // as the notes of one show
const QUIET_MS = 15_000; // the number on the button, while the panel is closed
const OPEN_KEY = "vinci-shows-activity-open-v1"; // "0" once the person closed it
const PHONE = "(max-width: 559.98px)";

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
};

/**
 * An open menu holds the list still. A row that went to another group closed its menu under the
 * pointer, for example when its agent answered, so a press on Settle did nothing (COREPRODUC-918).
 */
const menuOpen = () => !!document.querySelector('.olf-activity [role="menu"]');

/** True on a narrow phone: the panel covers the screen. */
export function usePhone(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(PHONE);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    () => window.matchMedia(PHONE).matches,
    () => false, // the server's first draft has no screen
  );
}

/**
 * Read the threads of all shows while the Studio is on screen.
 *
 * Args:
 *   on: The director view is on and the daemon has `GET /olf/activity` (a host has not, COREPRODUC-887).
 *   path: The open show, which can be in a folder that the show list does not have ("" none).
 *   docked: This page has room for the panel as a column.
 *   place: Where the page is: a panel that opened over a page closes when the person leaves it.
 */
export function useActivity(on: boolean, path: string, docked: boolean, place: string): Activity {
  const [rows, setRows] = useState<ActivityRow[] | null>(null);
  const [loading, setLoading] = useState(0);
  const [error, setError] = useState("");
  const [news, setNews] = useState("");
  const [, setMinute] = useState(0); // the ages go on without a change in the list
  const [open, setOpen] = useState(() => {
    try {
      const choice = window.localStorage.getItem(projectKey(OPEN_KEY));
      return choice === null ? null : choice !== "0";
    } catch {
      return null; // no storage: as on the first visit
    }
  });
  const [over, setOver] = useState("");
  const [scope, setScope] = useState<ActivityScope>({ show: "", episodes: [], label: "All shows" });
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<ReadonlySet<ActivityGroup>>(new Set(["settled"]));
  const scroll = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  const run = useRef(0);
  const known = useRef<ActivityRow[] | null>(null);
  const failed = useRef(0); // when the last change failed: its words stay long enough to read
  // Open until the person closes it. On a phone it covers the page, so with no notes it waits to be opened.
  const phone = usePhone();
  const shown = on && (docked ? open ?? (!phone || Boolean(rows?.length)) : over === place);
  const load = useCallback(async () => {
    const mine = ++run.current;
    try {
      const body = await olf<{ threads: ActivityRow[]; loading: number }>(withProject(`/activity${path ? `?path=${encodeURIComponent(path)}` : ""}`));
      if (mine !== run.current || menuOpen()) return; // a newer read owns the list; the next one comes in 3 s
      const words = known.current ? activityNews(known.current, body.threads) : "";
      known.current = body.threads;
      if (words) setNews(words);
      setRows((old) => (JSON.stringify(old) === JSON.stringify(body.threads) ? old : body.threads));
      setLoading(body.loading);
      setMinute(Math.floor(Date.now() / 60_000));
      if (Date.now() - failed.current > 10_000) setError("");
    } catch (err) {
      if (mine !== run.current) return;
      console.warn("[activity] could not read the threads", { error: message(err) });
      setError(known.current ? "This list is not up to date. Trying again…" : `Could not load the notes: ${message(err)}`);
    }
  }, [path]);
  useEffect(() => {
    if (!on) return;
    const tick = () => void (document.hidden || load());
    tick();
    const timer = window.setInterval(tick, shown ? POLL_MS : QUIET_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      run.current += 1; // drop the read that still runs
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [on, shown, load]);
  const show = (next: boolean) => {
    console.info("[activity]", next ? "opened" : "closed", { docked });
    if (!docked) return setOver(next ? place : "");
    setOpen(next);
    try {
      window.localStorage.setItem(projectKey(OPEN_KEY), next ? "1" : "0");
    } catch {
      // no storage: the choice lives while the page does
    }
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
  };
}

/** The button in the Studio's top bar, on every page of Shows: how many notes wait for the director. */
export function ActivityButton({ activity }: { activity: Activity }) {
  const waits = activity.rows?.filter((row) => row.state === "needs_you" || row.state === "done").length || 0;
  return (
    <button
      ref={activity.button}
      type="button"
      className="ghost olf-small olf-activity-btn"
      aria-expanded={activity.shown}
      aria-label={waits ? `Activity, ${waits} for you` : "Activity"}
      title="The notes of all shows"
      onClick={activity.toggle}
      data-testid="activity-button"
    >
      <DockIcon d={DOCK_ICON.side} />
      <span className="olf-activity-word">Activity</span>
      {waits ? <span className="olf-activity-count">{waits}</span> : null}
    </button>
  );
}

/**
 * The panel: a scope, a search, and the threads by state. A row opens its thread.
 *
 * Args:
 *   show: The open show: its seasons and episodes are in the scope menu.
 *   onOpen: Go to the thread, also in another show.
 */
export function ActivityPanel({ activity, show, onOpen }: { activity: Activity; show: OlfShow | null; onOpen: (row: ActivityRow) => void }) {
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

function Panel({ activity, show, onOpen }: { activity: Activity; show: OlfShow | null; onOpen: (row: ActivityRow) => void }) {
  const { rows, scope, query, folded, scroll } = activity;
  const [renaming, setRenaming] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [said, setSaid] = useState(""); // a delete: its row is gone, so no state says it
  const ready = rows !== null;
  useLayoutEffect(() => {
    if (ready && list.current) list.current.scrollTop = scroll.current; // the way back from a shot
  }, [ready, scroll]);
  const scopes = useMemo(() => activityScopes(rows || [], show, scope.show), [rows, show, scope.show]);
  const found = useMemo(() => matchActivity(rows || [], scope, query), [rows, scope, query]);
  // Bug fixed before release (1 of 3 test runs, 2026-12-23): a poll during a change left the row where it was for one more
  // render, so it took the focus and lost it when it moved. Now the focus waits until the change shows (`waits` is
  // false), not for any other group: an agent that answered during a Settle moved the row too (COREPRODUC-918).
  const goal = useRef<{ row: ActivityRow; group: ActivityGroup; waits: (now: ActivityRow) => boolean; until: number } | null>(null);
  /** Focus a row's button; a folded or deleted row gives the focus to its group, else to the scope. */
  const focusRow = (id: string, group: ActivityGroup) => {
    const find = (selector: string) => root.current?.querySelector<HTMLElement>(selector);
    (find(`[data-row="${id}"] .olf-activity-open`) || find(`[data-group="${group}"] > button`) || find("button"))?.focus();
  };
  useEffect(() => {
    const now = goal.current;
    if (!now || rows?.some((row) => row.show === now.row.show && row.id === now.row.id && now.waits(row))) return;
    goal.current = null;
    const at = document.activeElement;
    // Too late, or the person went on to something else: leave the focus there.
    if (Date.now() < now.until && (!at || at === document.body || at.closest(`[data-row="${now.row.id}"]`))) focusRow(now.row.id, now.group);
  }, [rows]);
  const follow = (row: ActivityRow, group: ActivityGroup, waits: (now: ActivityRow) => boolean) => void (goal.current = { row, group, waits, until: Date.now() + 10_000 });
  const settle = async (row: ActivityRow) => {
    follow(row, "settled", (now) => (now.state === "settled") === (row.state === "settled"));
    if (!(await activity.change(row, "PATCH", { settled: row.state !== "settled" }))) goal.current = null;
  };
  const remove = async (row: ActivityRow) => {
    follow(row, row.state, () => true); // until it is gone
    if (await activity.change(row, "DELETE", { message: "", last: row.last })) setSaid(`Deleted ${activityTitle(row)}.`);
    else goal.current = null;
  };
  const rename = async (row: ActivityRow, title: string | null) => {
    setRenaming("");
    if (title !== null) await activity.change(row, "PATCH", { title });
    window.requestAnimationFrame(() => focusRow(row.id, row.state));
  };
  const item = (row: ActivityRow) => {
    const [title, place, words] = [activityTitle(row), activityPlace(row), activityWords(row)];
    const where = [row.show_title, place].filter(Boolean).join(" · ");
    return (
      <div
        key={row.show + row.id}
        role="listitem"
        className="olf-activity-row"
        data-row={row.id}
        data-state={row.state}
        onContextMenu={(event) => {
          if (renaming === row.id) return; // the field keeps the browser's own menu
          event.preventDefault();
          event.currentTarget.querySelector<HTMLElement>('[aria-expanded="false"]')?.click();
        }}
        data-testid="activity-row"
      >
        {renaming === row.id ? (
          <TitleInput title={title} onDone={(next) => void rename(row, next)} />
        ) : (
          <button
            type="button"
            className="olf-activity-open"
            aria-label={[title, where, words, updatedText(row.updated)].filter(Boolean).join(", ")}
            title={row.words || undefined}
            aria-description={query ? row.words : undefined}
            onClick={() => onOpen(row)}
          >
            <b>{title}</b>
            <time dateTime={row.updated}>{agoText(row.updated)}</time>
            <span className="olf-activity-place">{where}</span>
            {words ? (
              <span className="olf-activity-state" data-why={row.why || undefined}>
                {row.state === "working" ? <i className="olf-turn-dot" data-state={row.turn?.state} /> : null}
                {words}
              </span>
            ) : null}
            {query && row.words ? <span className="olf-activity-said">{row.words}</span> : null}
          </button>
        )}
        <More label={`More for ${title}`} testId="activity-more">
          {(close) => (
            <>
              <button type="button" role="menuitem" onClick={() => (close(), void settle(row))} data-testid="activity-settle">
                {row.state === "settled" ? "Reopen" : "Settle"}
              </button>
              <button type="button" role="menuitem" onClick={() => (close(), setRenaming(row.id))} data-testid="activity-rename">
                Rename
              </button>
              <Armed label="Delete note" sure={row.count > 1 ? "Delete note and answers" : "Delete for good"} testId="activity-delete" onRun={() => (close(), void remove(row))} />
            </>
          )}
        </More>
      </div>
    );
  };
  const groups = ACTIVITY_GROUPS.map((group) => ({ ...group, rows: found.filter((row) => row.state === group.id) })).filter((group) => group.rows.length);
  return (
    <div className="olf-activity-in" ref={root}>
      <h2 className="sr-only">Activity</h2>
      <p className="sr-only" role="status" data-testid="activity-news">
        {[activity.news, said].filter(Boolean).join(" ")}
      </p>
      <header>
        <More label={`Show notes of: ${scope.label}`} menu="Show notes of" testId="activity-scope" className="olf-activity-scope" pop="olf-activity-scopes" trigger={<b>{scope.label}</b>}>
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
        <button type="button" className="olf-x" aria-label="Close Activity" onClick={activity.close} data-testid="activity-close">
          <span aria-hidden>×</span>
        </button>
      </header>
      <input type="search" className="olf-input" value={query} onChange={(event) => activity.setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !query) return;
          event.preventDefault(); // the first Escape clears the search, the next one closes the panel
          activity.setQuery("");
        }}
        placeholder="Search notes" aria-label="Search notes" data-testid="activity-search" />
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
      {groups.length ? (
        <ul className="olf-activity-list" ref={list} onScroll={(event) => void (scroll.current = event.currentTarget.scrollTop)}>
          {groups.map((group) => (
            <li key={group.id} data-group={group.id} data-testid={`activity-${group.id}`}>
              <button type="button" className="olf-activity-head" aria-expanded={!folded.has(group.id)} onClick={() => activity.fold(group.id)}>
                <span>{group.label}</span>
                <span className="muted">{group.rows.length}</span>
                <span className="olf-helper-turn" aria-hidden>
                  ›
                </span>
              </button>
              {folded.has(group.id) ? null : (
                <div role="list" aria-label={group.label}>
                  {group.rows.map(item)}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : rows ? (
        <p className="muted olf-activity-none" data-testid="activity-empty">
          {rows.length ? "No note matches." : "No notes yet. Open a shot in Direct and write what you want to change."}
        </p>
      ) : activity.error ? null : (
        <p className="muted olf-activity-none">Loading the notes…</p>
      )}
      {activity.loading ? <p className="muted olf-small-text olf-activity-late">{`Reading ${activity.loading} more…`}</p> : null}
    </div>
  );
}
