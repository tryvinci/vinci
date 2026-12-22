"use client";

import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type OlfCite, type OlfCut, type OlfDraftCite, type OlfMessage, type OlfNote, type OlfShow, type OlfThread, citeTokens, clockText, draftParts, nextCite, noteLive, noteStart, takeName, threadNotes, updatedText } from "../lib/shows";
import { message, olf, send, useOlfRoute } from "./shows-api";
import type { Picked } from "./shows-marks";
import { useMenuEscape } from "./ui/focus";
import "./shows-direction.css";

/**
 * Review threads in the director view (COREPRODUC-851): the director writes a note beside the viewer
 * and cites frames of the take on screen; an agent answers in the same thread (`vinci.olf_reply`,
 * `vinci.olf_annotate`). A thread is a file in the show (`vinci_olf.threads`), so a note never
 * changes a take, its state or the cut. "Settled" is the director's word for a thread that is done;
 * takes and shots are "Approved".
 */

const POLL_MS = 3000;
const [MAX_CITES, MAX_TEXT] = [20, 4000]; // as in vinci_olf.threads

/** The threads of the open show, and what the page does with them. */
export type Threads = {
  /** False on a host: it has no review threads yet (COREPRODUC-887), so no list and no composer. */
  on: boolean;
  threads: OlfThread[];
  /** One for each picture that a message cites, the newest first; only pictures that their take still has. */
  notes: OlfNote[];
  error: string;
  hide: (thread: string, messages: string[], hidden: boolean) => Promise<void>;
  settle: (thread: string, settled: boolean) => Promise<void>;
  /** Post a message (`POST /olf/threads`); throws the engine's words when it is refused. */
  post: (body: { thread: string; parts: OlfMessage["parts"]; cites: OlfDraftCite[]; episode: string; id: string }) => Promise<{ thread: string }>;
};

/**
 * Read a show's threads every few seconds while the page is on screen. A read that brings nothing
 * new changes nothing on the page, so it never moves the focus, the cursor or an open menu.
 *
 * Args:
 *   show: The open show.
 *   onRefresh: Load the show again (a message names a take that this page does not have yet): false when it did not load.
 */
export function useThreads(show: OlfShow, onRefresh: () => Promise<boolean>): Threads {
  const on = useOlfRoute("/olf/threads");
  const [rows, setRows] = useState<OlfThread[]>([]);
  const [error, setError] = useState("");
  const asked = useRef(new Set<string>()); // takes this page already loaded the show for
  const run = useRef(0);
  const failed = useRef(0); // when the last change failed
  const now = useRef({ show, onRefresh });
  now.current = { show, onRefresh };
  const { path } = show;
  const load = useCallback(async () => {
    const mine = ++run.current;
    try {
      const { threads } = await olf<{ threads: OlfThread[] }>(`/threads?path=${encodeURIComponent(path)}`);
      if (mine !== run.current) return; // a newer read owns the list
      setRows((old) => (JSON.stringify(old) === JSON.stringify(threads) ? old : threads));
      if (Date.now() - failed.current > 10_000) setError(""); // the connection is back, and the person had time to read it
      const takes = threads.flatMap((thread) => thread.messages.flatMap((row) => row.cites.map((cite) => cite.take)));
      const fresh = [...new Set(takes)].filter((take) => !now.current.show.takes[take] && !asked.current.has(take));
      if (!fresh.length) return;
      for (const take of fresh) asked.current.add(take); // one load per take: it can be gone for good
      console.info("[shows] a thread cites a new take: loading the show again", { takes: fresh });
      if (!(await now.current.onRefresh())) for (const take of fresh) asked.current.delete(take); // the next read tries again
    } catch (err) {
      console.warn("[shows] could not read the threads", { path, error: message(err) });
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
  /** One PATCH /olf/threads (or several); a failure shows above the list until the next good read. */
  const patch = async (bodies: Record<string, unknown>[]) => {
    setError("");
    try {
      for (const body of bodies) await olf("/threads", send("PATCH", { path, ...body }));
      console.info("[shows] thread changed", bodies);
    } catch (err) {
      failed.current = Date.now();
      setError(message(err));
      console.warn("[shows] could not change the thread", { error: message(err) });
    }
    await load();
  };
  const post: Threads["post"] = async (body) => {
    const done = await olf<{ thread: string; message: { id: string } }>("/threads", send("POST", { path, ...body }));
    console.info("[shows] note sent", { thread: done.thread, message: done.message.id, cites: body.cites.length });
    await load();
    return done;
  };
  const live = on ? rows : [];
  return {
    on,
    threads: live,
    notes: threadNotes(live).filter((note) => noteLive(show, note)).reverse(), // the newest first: its marks win on a shared frame
    error,
    hide: (thread, messages, hidden) => patch(messages.map((row) => ({ thread, message: row, hidden }))),
    settle: (thread, settled) => patch([{ thread, settled }]),
    post,
  };
}

/**
 * What the composer holds: the thread it answers ("" starts one), the words, and the citations. `id` is
 * the message's ID once it was sent, until the draft changes: a second Send of the same draft (its answer
 * was lost, or the page was left) writes no second message.
 */
type Draft = { thread: string; text: string; cites: OlfDraftCite[]; first: number; id: string };
const EMPTY: Draft = { thread: "", text: "", cites: [], first: 1, id: "" };

/** The composer of one page, from `useDraft`. */
export type Composer = ReturnType<typeof useDraft>;

/**
 * The composer's draft of one page (a shot, or an episode's cut). It stays in the session's storage,
 * so it is there again after a visit to another shot or a reload.
 *
 * Args:
 *   path: The show folder.
 *   place: The page: a shot ID, or `cut:<episode>`.
 *   threads: The show's threads, for the numbers that a reply's citations get.
 */
export function useDraft(path: string, place: string, threads: readonly OlfThread[]) {
  const key = `vinci-shows-draft:${path}:${place}`;
  const [draft, setDraft] = useState<Draft>(() => {
    try {
      return { ...EMPTY, ...JSON.parse(window.sessionStorage.getItem(key) || "{}") };
    } catch {
      return EMPTY; // no storage, or a damaged draft
    }
  });
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // Send never fires twice
  const box = useRef<HTMLTextAreaElement>(null);
  const cursor = useRef<[number, number] | null>(null); // where the cursor was when the text field lost the focus
  const caret = useRef<number | null>(null);
  useEffect(() => {
    try {
      if (draft.text || draft.cites.length || draft.thread) window.sessionStorage.setItem(key, JSON.stringify(draft));
      else window.sessionStorage.removeItem(key);
    } catch {
      // no storage: the draft lives while the page does
    }
  }, [key, draft]);
  useLayoutEffect(() => {
    if (caret.current === null || !box.current) return;
    box.current.setSelectionRange(caret.current, caret.current);
    cursor.current = [caret.current, caret.current];
    caret.current = null;
  });
  const sent = Boolean(draft.id) && threads.some((thread) => thread.messages.some((row) => row.id === draft.id));
  useEffect(() => {
    if (!sent || busy) return; // the show has this draft: its answer was lost, or it came on another page
    setDraft((old) => ({ ...EMPTY, thread: old.thread }));
    setFailed("");
  }, [sent, busy]);
  /** Change the draft; not during a send, which clears it. */
  const change = (next: Partial<Draft>) => void (sending.current || setDraft({ ...draft, ...next, id: "" }));
  const target = threads.find((thread) => thread.id === draft.thread);
  // A reply's citations get the thread's next numbers. They are fixed when the first one is added: an
  // agent's marks that arrive while the director writes then do not renumber the text under the cursor.
  const first = draft.cites.length ? draft.first : nextCite(target);
  /** Cite a frame: the chip, and `[n]` at the cursor (or at the end, when the field never had the focus). */
  const add = (cite: OlfDraftCite, focus: boolean) => {
    if (sending.current) return;
    if (draft.cites.length >= MAX_CITES) return setFailed(`A note has at most ${MAX_CITES} citations.`);
    const el = box.current;
    const [start, end] = el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : cursor.current || [draft.text.length, draft.text.length];
    const [before, after] = [draft.text.slice(0, start), draft.text.slice(end)];
    const token = `${before && !/\s$/.test(before) ? " " : ""}[${first + draft.cites.length}]${/^\s/.test(after) ? "" : " "}`;
    if (before.length + token.length + after.length > MAX_TEXT) return setFailed(`A note has at most ${MAX_TEXT} characters.`);
    caret.current = before.length + token.length;
    setFailed("");
    change({ first, text: before + token + after, cites: [...draft.cites, cite] });
    console.info("[shows] cited a frame", { take: cite.take, time: cite.time, point: Boolean(cite.mark) });
    if (focus) el?.focus({ preventScroll: true });
  };
  /** Remove one citation: its `[n]` goes, and the later numbers move down by one. */
  const remove = (place: number) => {
    const to = (other: number) => (other === place ? null : first + other - (other > place ? 2 : 1));
    change({ text: citeTokens(draft.text, first, draft.cites.length, to).trimStart(), cites: draft.cites.filter((_, i) => i + 1 !== place) });
  };
  /** Answer another thread ("": a new thread); the numbers in the text follow. */
  const answer = (thread: string) => {
    const next = nextCite(threads.find((row) => row.id === thread));
    change({ thread, first: next, text: citeTokens(draft.text, first, draft.cites.length, (place) => next + place - 1) });
    window.setTimeout(() => box.current?.focus(), 0);
  };
  /**
   * Send the draft. A new thread with no citation cites the frame on screen (`here`), so the note is
   * on this page. A refused send keeps the words and the chips, and says why; so does a new note on a
   * take with no picture, because no page would list a thread that cites nothing.
   */
  const submit = async (post: Threads["post"], episode: string, here: () => OlfDraftCite | null) => {
    if (sending.current || (!draft.text.trim() && !draft.cites.length)) return;
    const own = draft.cites.length || draft.thread ? null : here();
    if (!own && !draft.cites.length && !draft.thread) return setFailed("There is no picture here to point at. Open a take that has its file.");
    const cites = own ? [own] : draft.cites;
    const id = draft.id || `m-${[...crypto.getRandomValues(new Uint8Array(6))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    setDraft({ ...draft, id });
    sending.current = true;
    setBusy(true);
    setFailed("");
    try {
      await post({ thread: draft.thread, parts: draftParts(draft.text, first, draft.cites.length), cites, episode, id });
      setDraft({ ...EMPTY, thread: draft.thread });
      cursor.current = null;
    } catch (err) {
      setFailed(message(err));
      console.warn("[shows] the note was not sent", { error: message(err) });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return { draft, change, target, first, failed, busy, box, cursor, add, remove, answer, submit };
}

/** A thread's title without its citation numbers ("Warmer [1]" reads "Warmer"). */
function titleOf(thread: OlfThread): string {
  return thread.title.replace(/\s*\[\d+\]/g, "").trim() || "Note";
}

/** The words of a citation's chip: its take and time, or why it does not go to its frame. */
function citeWords(show: OlfShow, cite: Pick<OlfCite, "take" | "output">, place: string): string {
  const take = show.takes[cite.take];
  if (!take) return `${takeName(cite.take)} is gone`;
  if (take.output !== cite.output) return `${takeName(cite.take)} changed`;
  return place;
}

/**
 * The composer: a row of chips (one for each citation, with ×), the text field and Send. `[n]` in
 * the text is a citation; ⌘ Enter or Ctrl Enter sends.
 */
export function ComposerBox({ show, composer, chip, onSend }: { show: OlfShow; composer: Composer; chip: (cite: OlfDraftCite) => string; onSend: () => void }) {
  const { draft, change, target, first, failed, busy, box, cursor } = composer;
  const empty = !draft.text.trim() && !draft.cites.length;
  return (
    <form
      className="olf-composer"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
      data-testid="composer"
    >
      {draft.thread ? ( // also when the thread is gone: × is the way back to a new note
        <p className="olf-composer-to olf-small-text">
          <span>
            Reply to <b>{target ? titleOf(target) : "a note"}</b>
          </span>
          <button type="button" className="olf-x" aria-label="Write a new note in place of the reply" onClick={() => composer.answer("")} data-testid="composer-new">
            <span aria-hidden>×</span>
          </button>
        </p>
      ) : null}
      {draft.cites.length ? (
        <ul className="olf-cite-row" aria-label="Citations">
          {draft.cites.map((cite, i) => (
            <li key={`${i}-${cite.take}-${cite.time}`} className="olf-cite is-draft" data-testid="composer-cite">
              <i>{first + i}</i>
              <span>{citeWords(show, cite, chip(cite))}</span>
              <button type="button" className="olf-x" aria-label={`Remove citation ${first + i}`} onClick={() => composer.remove(i + 1)} data-testid="composer-remove">
                <span aria-hidden>×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <textarea
        ref={box}
        className="olf-input olf-composer-text"
        rows={3}
        maxLength={MAX_TEXT}
        value={draft.text}
        readOnly={busy} // a send in flight clears the field: no words typed meanwhile are lost
        aria-label={target ? `Reply to ${titleOf(target)}` : draft.thread ? "Reply" : "New note"}
        placeholder={draft.thread ? "Write a reply" : "Write a note about this take"}
        onChange={(event) => change({ text: event.target.value })}
        onBlur={(event) => void (cursor.current = [event.target.selectionStart, event.target.selectionEnd])}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          onSend();
        }}
        data-testid="composer-text"
      />
      <div className="olf-composer-foot">
        <span className="muted olf-small-text">
          <span className="olf-key-hint">C cites the frame. </span>A press on the paused picture pins a point.
        </span>
        <button type="submit" className="run olf-small" aria-disabled={busy || empty} data-testid="composer-send">
          {busy ? "Sending…" : "Send"}
        </button>
      </div>
      <p className="olf-error" role="alert" data-testid="composer-error">
        {failed}
      </p>
    </form>
  );
}

/** The ⋯ menu of a thread: Settle or Reopen, and Hide marks or Show marks. */
function ThreadMenu({ thread, threads, readOnly }: { thread: OlfThread; threads: Threads; readOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useMenuEscape(root, close);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (event: PointerEvent) => void (root.current?.contains(event.target as Node) || setOpen(false));
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const marked = thread.messages.filter((row) => !row.replaced_by && row.cites.some((cite) => cite.mark));
  const hidden = marked.length > 0 && marked.every((row) => row.hidden);
  if (readOnly) return null;
  /**
   * Run a change, then give the focus back to this thread's ⋯. Settle and Reopen move the thread (into
   * Settled, which can be closed: then its summary), so the focus waits until the list shows the move.
   */
  const run = async (change: Promise<void>, settled?: boolean) => {
    setOpen(false);
    const mine = root.current?.querySelector<HTMLElement>("button");
    if (settled === undefined) mine?.focus();
    await change;
    for (let tries = 0; settled !== undefined && tries < 60; tries += 1) {
      const row = document.querySelector<HTMLElement>(`[data-thread="${thread.id}"]`);
      if (row && Boolean(row.dataset.settled) === settled) {
        const more = row.querySelector<HTMLElement>('[data-testid="thread-more"]');
        return (more?.checkVisibility() ? more : document.querySelector<HTMLElement>('[data-testid="threads-settled"] > summary'))?.focus();
      }
      await new Promise((done) => window.setTimeout(done, 16));
    }
  };
  return (
    <span className="float-pop olf-thread-more" ref={root}>
      <button type="button" className="olf-x" aria-label={`More for ${titleOf(thread)}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="thread-more">
        <span aria-hidden>⋯</span>
      </button>
      {open ? (
        <div
          className="float-menu"
          role="menu"
          aria-label={titleOf(thread)}
          onKeyDown={(event) => {
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
            const at = items.indexOf(document.activeElement as HTMLElement);
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            items[(at + step + items.length) % items.length]?.focus();
          }}
        >
          <button type="button" role="menuitem" onClick={() => void run(threads.settle(thread.id, !thread.settled_at), !thread.settled_at)} data-testid="thread-settle">
            {thread.settled_at ? "Reopen" : "Settle"}
          </button>
          {marked.length ? (
            <button type="button" role="menuitem" onClick={() => void run(threads.hide(thread.id, marked.filter((row) => row.hidden !== !hidden).map((row) => row.id), !hidden))} data-testid="thread-hide">
              {hidden ? "Show marks" : "Hide marks"}
            </button>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}

/**
 * The threads of this page beside the viewer (below it on a narrow page), the newest first, with the
 * composer above them. A chip of a message goes to its frame; settled threads wait folded at the end.
 */
export function ThreadPanel({
  show,
  threads,
  list,
  notes,
  cut,
  picked,
  heading,
  composer,
  onReply,
  onMark,
}: {
  show: OlfShow;
  threads: Threads;
  /** The threads of this page: they cite this shot, or a take of this cut. */
  list: readonly OlfThread[];
  /** The notes of this page, for the frames that the chips go to. */
  notes: readonly OlfNote[];
  /** What the viewer can play for a note, so its time reads as the viewer's own clock; null: not in this viewer. */
  cut: (note: OlfNote) => OlfCut | null;
  picked: Picked;
  /** The first words of a shot's place (the cut page names the shot). */
  heading?: (shot: string) => string;
  /** The composer and Reply, unless the page cannot write (a read-only sample). */
  composer: ReactNode;
  onReply?: (thread: string) => void;
  onMark: (note: OlfNote, n: number, at: number) => void;
}) {
  if (!threads.on || (!list.length && !onReply)) return null;
  const readOnly = !onReply;
  /** One citation: its number, and where it goes (or why it cannot go there). */
  const chip = (row: OlfMessage, cite: OlfCite) => {
    const note = notes.find((one) => one.message === row.id && one.take === cite.take && one.time === cite.time && one.end === cite.end);
    const view = note ? cut(note) : null;
    const at = note && view ? noteStart(view, note) : null;
    const length = cite.end === null ? 0 : cite.end - cite.time;
    const time = cite.kind === "keyframe" || at === null ? "" : ` · ${clockText(at)}${length ? `–${clockText(at + length)}` : ""}`;
    const place = `${heading ? `${heading(cite.shot)} · ` : ""}${takeName(cite.take)}${time}`;
    const words = citeWords(show, cite, at === null && note ? `${place} · not in this viewer` : place);
    const why = !note ? "" : !view ? "This take is not in this viewer." : at === null ? "The cut trims this part of the take off." : "";
    return (
      <button
        key={cite.n}
        type="button"
        className="olf-cite"
        aria-label={`Citation ${cite.n}: ${words}${cite.mark?.label ? `, ${cite.mark.label}` : ""}`}
        aria-pressed={Boolean(note) && picked?.note === note?.id && picked?.n === (cite.mark ? cite.n : 0)}
        aria-disabled={at === null} // not disabled: that drops the focus to the page
        title={why || undefined}
        onClick={() => {
          if (!note || at === null) return;
          if (row.hidden && cite.mark) void threads.hide(note.thread, [row.id], false); // a mark the person asks for is on the picture
          onMark(note, cite.mark ? cite.n : 0, at);
        }}
        data-testid="cite"
        data-n={cite.n}
      >
        <i>{cite.n}</i>
        {words}
        {cite.mark?.label ? <span className="olf-cite-label">{cite.mark.label}</span> : null}
      </button>
    );
  };
  const item = (thread: OlfThread) => (
    <li key={thread.id} className="olf-thread" data-thread={thread.id} data-settled={thread.settled_at ? "1" : undefined} data-testid="thread">
      <div className="olf-note-head">
        <b className="olf-thread-title">{titleOf(thread)}</b>
        {thread.settled_at ? <span className="olf-pill">Settled</span> : null}
        <span className="olf-grow" />
        <ThreadMenu thread={thread} threads={threads} readOnly={readOnly} />
      </div>
      {thread.messages
        .filter((row) => !row.replaced_by)
        .map((row) => {
          const cited = new Set(row.parts.flatMap((part) => (typeof part === "string" ? [] : [part.cite])));
          const loose = row.cites.filter((cite) => !cited.has(cite.n)); // an agent's marks are not in its words
          return (
            <div key={row.id} className="olf-message" data-message={row.id} data-testid="thread-message">
              <p className="olf-message-by olf-small-text">
                <b>{row.by.name || (row.by.role === "director" ? "Director" : "Agent")}</b>
                {row.by.name ? <span className="muted">{row.by.role === "director" ? "Director" : "Agent"}</span> : null}
                <span className="muted">{updatedText(row.created)}</span>
                {row.hidden ? <span className="muted">· marks hidden</span> : null}
              </p>
              {row.parts.length ? (
                <p className="olf-message-text">
                  {/* Text nodes, never HTML: a message is the person's or an agent's words. */}
                  {row.parts.map((part, i) => {
                    const cite = typeof part === "string" ? undefined : row.cites.find((one) => one.n === part.cite);
                    return <span key={i}>{typeof part === "string" ? part : cite ? chip(row, cite) : `[${part.cite}]`}</span>;
                  })}
                </p>
              ) : null}
              {loose.length ? <span className="olf-cite-list">{loose.map((cite) => chip(row, cite))}</span> : null}
            </div>
          );
        })}
      {readOnly ? null : (
        <button type="button" className="ghost olf-small olf-thread-reply" onClick={() => onReply?.(thread.id)} data-testid="thread-reply">
          Reply
        </button>
      )}
    </li>
  );
  const open = list.filter((thread) => !thread.settled_at);
  const settled = list.filter((thread) => thread.settled_at);
  return (
    <section className="olf-notes olf-threads" aria-label="Notes" data-testid="threads">
      <h2>Notes</h2>
      {threads.error ? (
        <p className="olf-error" role="alert">
          {threads.error}
        </p>
      ) : null}
      {composer}
      {open.length ? <ul>{open.map(item)}</ul> : !settled.length ? <p className="muted olf-small-text" data-testid="threads-empty">No notes on this take yet.</p> : null}
      {settled.length ? (
        <details className="olf-settled" data-testid="threads-settled">
          <summary>Settled · {settled.length}</summary>
          <ul>{settled.map(item)}</ul>
        </details>
      ) : null}
    </section>
  );
}
