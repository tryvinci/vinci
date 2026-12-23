"use client";

import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  DIRECT_KEY,
  REVIEW_LABELS,
  NUDGE,
  type OlfCut,
  type OlfDraftCite,
  type OlfEpisode,
  type OlfNote,
  type OlfShow,
  type OlfThread,
  type OlfTake,
  type ReviewState,
  type ShowRoute,
  busyText,
  clipAt,
  clockText,
  cutTake,
  draftStart,
  episodeOf,
  episodeShots,
  fileUrl,
  framingShort,
  mediaMissing,
  neighbors,
  noteCovers,
  noteSpan,
  noteStart,
  rangeAt,
  rangeParts,
  reviewState,
  reviewTakes,
  shotLabel,
  shownKeyframe,
  takeCut,
  takeName,
} from "../lib/shows";
import { MarkLayer, type Picked, shownNote } from "./shows-marks";
import { CutPending, StalePill } from "./shows-parts";
import { type Clock, Player, ownKeys, pictureOf, useClock } from "./shows-player";
import { ComposerBox, ThreadPanel, type Threads, useDraft, useThreads } from "./shows-threads";

/**
 * The director review view (COREPRODUC-850, flag `DIRECT_KEY`): an episode at a glance, one shot
 * with its takes, and the full cut, all in the one viewer. It only reads and approves: renders,
 * trims and the 3D stage stay in the editor, which **Open editor** opens at the same place.
 */

/** True when this browser turned the director view on (`localStorage["vinci-shows-direct-v1"] = "1"`). */
export function directOn(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(DIRECT_KEY) === "1";
  } catch {
    return false; // no storage (a blocked frame): the flag is off
  }
}

/** `Shot 03`: a shot's place in its episode, as the director counts them. */
function shotNumber(ids: readonly string[], id: string): string {
  return `Shot ${String(ids.indexOf(id) + 1).padStart(2, "0")}`;
}

/**
 * The page heading takes the focus (never a Tab stop) when a place has no other target (WCAG 2.4.3).
 * A page with no heading (the editor's shot page: its back button is in the top bar) gives it to the page itself.
 */
function focusHeading(root: HTMLElement | null | undefined) {
  const head = root?.querySelector<HTMLElement>("h1, h2") || root;
  if (!head) return;
  if (!head.matches("button")) head.tabIndex = -1;
  head.focus({ preventScroll: true });
}

/**
 * Arrow keys move the focus over a list or grid of buttons: ← → one item, ↑ ↓ one row (the items
 * on the first item's line make a row), Home and End the ends. Other keys pass.
 */
function arrowFocus(event: KeyboardEvent<HTMLElement>, selector: string) {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const here = items.indexOf(document.activeElement as HTMLElement);
  if (here < 0) return;
  const cols = Math.max(1, items.filter((item) => item.offsetTop === items[0].offsetTop).length);
  const moves: Record<string, number> = { ArrowLeft: here - 1, ArrowRight: here + 1, ArrowUp: here - cols, ArrowDown: here + cols, Home: 0, End: items.length - 1 };
  if (!(event.key in moves)) return;
  event.preventDefault();
  items[Math.min(Math.max(moves[event.key], 0), items.length - 1)].focus();
}

const STATE_PILL: Record<ReviewState, string> = {
  approved: "status-approved",
  unapproved: "status-candidate",
  missing: "status-rejected",
  empty: "",
  error: "status-rejected",
};

/** A state in the one style of the director view: coloured words (the grid, the shot header, the strip). */
function StateText({ state, children, testId }: { state: ReviewState; children: ReactNode; testId?: string }) {
  return (
    <span className={`olf-direct-state ${STATE_PILL[state]}`} data-testid={testId}>
      {children}
    </span>
  );
}

/**
 * The words of a shot's state, the same on its card and on its page (review round 2 of #894: after a
 * half write the two disagreed).
 *
 * Returns:
 *   state: The colour; words: what the person reads; open: the shot waits for a decision.
 */
function shotState(show: OlfShow, id: string, cut: OlfCut | null, working: boolean): { state: ReviewState; words: string; take?: OlfTake; open: boolean } {
  const { state, take } = reviewState(show, id);
  if (working) return { state: "unapproved", words: "Take in work", take, open: true };
  const chosen = take ? show.shots[id]?.select?.[take.kind] : undefined;
  const inCut = cutTake(cut, id);
  // "Cut unchanged": the take the shot uses is not the one the saved cut plays.
  const unchanged = Boolean(inCut && chosen && takeName(inCut) !== chosen);
  // The time rule (plan: "reopen a decision when the underlying take changes"): the newest draft reopens the
  // shot when it was rendered after the chosen take's approval, or when either time is unknown. A draft the
  // director passed over (it was there at the approval) is only a note on the approved take.
  const kept = state === "unapproved" && take ? reviewTakes(show, id).find((other) => other.status === "approved" && takeName(other.id) === chosen && !mediaMissing(show, other)) : undefined;
  const at = Date.parse(kept?.approved_at || ""); // set_take writes it (COREPRODUC-884); none: the draft reopens
  const made = Date.parse(take?.provenance?.created || "");
  // `created` counts whole seconds: a draft from the approval's own second counts as newer (the safe side).
  if (kept && take && made < Math.floor(at / 1000) * 1000) {
    return { state: "approved", words: `Approved ${takeName(kept.id)} · ${takeName(take.id)} newer${unchanged ? " · cut unchanged" : ""}`, take: kept, open: false };
  }
  if (state === "approved" && unchanged) return { state, words: "Approved · cut unchanged", take, open: false };
  return { state, words: REVIEW_LABELS[state], take, open: state !== "approved" };
}

/** Ms after a shot opens in which Enter approves nothing: a second Enter from the grid is not a decision. */
const ARM_MS = 400;

export function DirectView({
  show,
  episode,
  at,
  cut,
  cutError,
  busy,
  pending,
  failed,
  copying,
  onRoute,
  onApprove,
  onDismiss,
  onReload,
  onRetryCut,
  onRefresh,
  onCopy,
}: {
  show: OlfShow;
  episode: OlfEpisode;
  /** "" for the grid, "cut" for the full cut, or a shot ID. */
  at: string;
  /** The episode's saved cut; null while it loads (or when it failed: `cutError`). */
  cut: OlfCut | null;
  /** Why the cut did not load, else "". */
  cutError: string;
  /** Renders that run now, by shot: their shot is a take in work. */
  busy: Record<string, string>;
  /** True while an approval in this shot is being written or reloaded. */
  pending: (shot: string) => boolean;
  /** Why the last approval of this shot failed, else "": the shot's decision slot shows it as an alert. */
  failed: (shot: string) => string;
  /** Make a copy of a read-only sample is running. */
  copying: boolean;
  onRoute: (route: ShowRoute) => void;
  /** Approve the take and choose it for its shot; never sets a take back to draft. */
  onApprove: (take: OlfTake) => void;
  /** Close the decision slot's alert. */
  onDismiss: () => void;
  /** Load the show again after an approval whose reload failed; unset when no reload failed. */
  onReload?: () => void;
  onRetryCut: () => void;
  /** Load the show again in place: an agent marked a take that this page does not have. */
  onRefresh: () => Promise<boolean>;
  /** Make a copy of a host's read-only sample (approval needs a copy). */
  onCopy?: () => void;
}) {
  const ids = episodeShots(episode);
  const agent = useThreads(show, onRefresh, (shot) => onRoute({ view: "direct", episode: episodeOf(show, shot)?.id || episode.id, at: shot }));
  const go = (next: string) => onRoute({ view: "direct", episode: episode.id, at: next });
  // To the editor: its page has no focus target of its own, so its heading takes the focus.
  const leave = (route: ShowRoute) => {
    onRoute(route);
    window.setTimeout(() => (document.activeElement === document.body || !document.activeElement) && focusHeading(document.querySelector<HTMLElement>(".shows-main")), 0);
  };
  const root = useRef<HTMLElement>(null);
  const last = useRef(at);
  const stepped = useRef(""); // "prev" or "next": that button keeps the focus on the next shot (not the viewer)
  // Back on the grid, the shot you came from has the focus (Play cut after the cut); a shot or the cut
  // gives it to the viewer (the cut's viewer when the cut arrives), else the page heading, unless the
  // person has put the focus somewhere else.
  const viewerUp = at !== "cut" || Boolean(cut);
  useEffect(() => {
    const from = last.current;
    last.current = at;
    const now = document.activeElement;
    if (now && now !== document.body && !root.current?.contains(now)) return;
    const find = (selector: string) => root.current?.querySelector<HTMLElement>(selector);
    // At an episode end the button that stepped is off: the other step button keeps the focus, never the
    // viewer, so a second Enter does not approve the last shot (review round 3 of #894).
    const other = stepped.current === "next" ? "prev" : "next";
    const step = stepped.current && (find(`[data-testid="direct-${stepped.current}"]:not(:disabled)`) || find(`[data-testid="direct-${other}"]:not(:disabled)`));
    stepped.current = "";
    const target = step ? step : at ? find("[data-viewer]") : from === "cut" ? find('[data-testid="direct-play-cut"]') : from ? find(`[data-testid="direct-card"][data-shot="${from}"]`) : null;
    if (target) target.focus({ preventScroll: false });
    else focusHeading(root.current);
  }, [at, viewerUp]);
  const rows = ids.map((id) => ({ id, ...shotState(show, id, cut, Boolean(busy[id])), working: busy[id] || "", inCut: cutTake(cut, id) }));
  const open = rows.filter((row) => row.open);
  return (
    <section
      className="olf-direct"
      ref={root}
      data-testid="direct-page"
      data-at={at || "grid"}
      onKeyDown={(event) => {
        // Escape leaves a shot or the cut for the grid, as in the prototype; fields, menus and dialogs keep it.
        if (event.key !== "Escape" || !at || event.defaultPrevented) return;
        if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu]")) return;
        event.preventDefault();
        go("");
      }}
    >
      {at === "cut" ? (
        <DirectCut agent={agent} show={show} episode={episode} ids={ids} cut={cut} error={cutError} onRetry={onRetryCut} onShot={go} onBack={() => go("")} onEditor={() => leave({ view: "cut", episode: episode.id })} />
      ) : at && show.shots[at] ? (
        <DirectShot
          key={at}
          agent={agent}
          show={show}
          episode={episode}
          id={at}
          ids={ids}
          cut={cut}
          working={Boolean(busy[at])}
          pending={pending(at)}
          failed={failed(at)}
          copying={copying}
          onShot={(next, via) => {
            stepped.current = via;
            go(next);
          }}
          onBack={() => go("")}
          onEditor={() => leave({ view: "shot", shot: at })}
          onApprove={onApprove}
          onDismiss={onDismiss}
          onReload={onReload}
          onCopy={onCopy}
        />
      ) : (
        <>
          <header className="olf-head">
            <div>
              <h1>
                {episode.id.toUpperCase()} · {episode.title || "Episode"}
              </h1>
              <p className="muted" data-testid="direct-summary">
                {ids.length} {ids.length === 1 ? "shot" : "shots"}
                {cut ? ` · ${cut.clips.length} in the cut` : cutError ? " · the cut did not load" : ""} ·{" "}
                {open.length ? `${open.length} to decide` : "Nothing to decide"}
              </p>
            </div>
            <div className="olf-head-actions">
              {/* A fixed width, so the button does not grow when the cut's length arrives. */}
              <button type="button" className="run olf-play-cut" onClick={() => go("cut")} data-testid="direct-play-cut">
                Play cut{cut?.clips.length ? ` · ${clockText(cut.duration)}` : ""}
              </button>
              <button type="button" className="ghost" onClick={() => leave({ view: "storyboard", episode: episode.id })} data-testid="direct-editor">
                Open editor
              </button>
            </div>
          </header>
          {ids.length ? (
            <div className="olf-board olf-direct-grid" role="group" aria-label="Shots" onKeyDown={(event) => arrowFocus(event, '[data-testid="direct-card"]')} data-testid="direct-grid">
              {rows.map((row) => (
                <ShotCard key={row.id} show={show} id={row.id} label={shotNumber(ids, row.id)} state={row.state} words={row.words} take={row.take} working={row.working} cut={cut} inCut={row.inCut} notes={agent.notes.filter((note) => note.shot === row.id && !note.hidden && !note.settled).length} onOpen={() => go(row.id)} />
              ))}
            </div>
          ) : (
            <p className="muted" data-testid="direct-no-shots">
              This episode has no shots yet. Open the editor to add a scene and a shot.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * One shot of the grid: its still (or a placeholder), its number and description, and its state.
 * Every state that waits for the director is on the card, so the grid lists all open decisions.
 */
function ShotCard({
  show,
  id,
  label,
  state,
  words,
  take,
  working,
  cut,
  inCut,
  notes,
  onOpen,
}: {
  show: OlfShow;
  id: string;
  label: string;
  state: ReviewState;
  /** The state's words, from `shotState` (the shot's page says the same). */
  words: string;
  take?: OlfTake;
  /** The kind of a render that runs for the shot, else "". */
  working: string;
  cut: OlfCut | null;
  inCut?: string;
  /** Notes on the take that the card's state is about. */
  notes: number;
  onOpen: () => void;
}) {
  const shot = show.shots[id];
  const still = shownKeyframe(show, id);
  const desc = useId();
  const outside = Boolean(cut?.clips.length) && !inCut; // an empty cut leaves no shot out
  const noted = notes ? `${notes} ${notes === 1 ? "note" : "notes"}` : "";
  return (
    <button
      type="button"
      className={`olf-card olf-direct-card is-${working ? "working" : state}`}
      onClick={onOpen}
      aria-label={`${label} · ${words}${outside ? " · Not in the cut" : ""}${noted ? ` · ${noted}` : ""}`}
      aria-describedby={desc}
      data-testid="direct-card"
      data-shot={id}
      data-state={working ? "working" : state}
    >
      <span className="olf-card-thumb">
        {still?.file && !mediaMissing(show, still) ? (
          <img src={fileUrl(show.path, still.file)} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="olf-card-ph">{still ? "Missing still" : framingShort(shot.camera) || "No still yet"}</span>
        )}
        <span className="olf-card-tags">
          {state === "approved" && !working ? <span className="olf-direct-check" aria-hidden>✓</span> : null}
          {outside ? <span className="olf-pill" data-testid="direct-not-in-cut">Not in the cut</span> : null}
          {noted ? <span className="olf-pill" data-testid="direct-notes">{noted}</span> : null}
        </span>
        {take?.stale ? (
          <span className="olf-card-stale">
            <StalePill />
          </span>
        ) : null}
        {working ? <span className="olf-busy">{busyText(working)}</span> : null}
      </span>
      <span className="olf-card-body">
        <span className="olf-card-line">
          <b>{label}</b>
          <StateText state={state} testId="direct-state">
            {words}
          </StateText>
        </span>
        <span className="olf-card-desc" id={desc}>
          {shot.error || shot.description}
        </span>
        <span className="olf-card-meta">
          {shotLabel(id)}
          {take ? ` · ${takeName(take.id)}` : ""}
        </span>
      </span>
    </button>
  );
}

/**
 * One shot: the viewer plays the take on screen, the strip under its controls picks another take of
 * the shot, and Approve (or `Enter` on the stage) approves and chooses it. A press while a write of
 * this shot runs does nothing; an approved take is never set back to draft here (the editor's toggle
 * does that). A read-only sample offers Make a copy in place of Approve.
 */
function DirectShot({
  agent,
  show,
  episode,
  id,
  ids,
  cut,
  working,
  pending,
  failed,
  copying,
  onShot,
  onBack,
  onEditor,
  onApprove,
  onDismiss,
  onReload,
  onCopy,
}: {
  agent: Threads;
  show: OlfShow;
  episode: OlfEpisode;
  id: string;
  ids: string[];
  cut: OlfCut | null;
  working: boolean;
  /** An approval of this shot is being written or reloaded. */
  pending: boolean;
  /** Why the last approval of this shot failed, else "". */
  failed: string;
  copying: boolean;
  /** Open another shot; `via` names the step button that opened it ("prev" or "next"). */
  onShot: (id: string, via: string) => void;
  onBack: () => void;
  onEditor: () => void;
  onApprove: (take: OlfTake) => void;
  onDismiss: () => void;
  onReload?: () => void;
  onCopy?: () => void;
}) {
  const takes = reviewTakes(show, id);
  // The take the shot's state is about: the chosen one when a passed-over draft is only a note.
  const [shownId, setShownId] = useState(() => shotState(show, id, cut, working).take?.id || "");
  const shown = takes.find((take) => take.id === shownId) || takes[0];
  const { prev, next } = neighbors(episode, id);
  const label = shotNumber(ids, id);
  const choice = (take: OlfTake) => show.shots[id]?.select?.[take.kind] === takeName(take.id);
  const state = shotState(show, id, cut, working);
  // A newer draft reopened the shot (not a take in work): its chosen take is not done, the director can keep it (Keep v1).
  const done = shown ? shown.status === "approved" && choice(shown) && (working || state.state !== "unapproved") : false;
  const readOnly = Boolean(show.read_only);
  const lost = Boolean(shown && mediaMissing(show, shown)); // nobody can see it, so nobody approves it
  const off = !shown ? "This shot has no take yet." : working ? "A take of this shot is in work." : lost ? "This take has no file. Re-render it in the editor." : readOnly ? "This sample is read-only." : "";
  const opened = useRef(0);
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    opened.current = performance.now();
  }, []);
  // A reload failed after an approval: the page is old, so Try again takes the place of Approve.
  const stale = Boolean(failed && onReload);
  // The approved take's button goes away (or Try again takes its place): the focus moves on, never to the page body.
  useEffect(() => {
    if ((done || stale) && (document.activeElement === document.body || !document.activeElement)) {
      (shell.current?.querySelector<HTMLElement>('[data-testid="direct-reload"]') || shell.current?.querySelector<HTMLElement>("[data-viewer]"))?.focus();
    }
  }, [done, stale]);
  const approve = () => {
    if (!shown || done || pending || off) return; // one write per shot at a time; an approved take stays approved
    console.info("[shows] direct approve", { take: shown.id });
    onApprove(shown);
  };
  // The decision sits in the viewer's control row, so it is on screen without a scroll. `aria-disabled`
  // keeps a pressed button (and its focus) in place while the write runs. The slot also says how the
  // approval went ("✓ Approved v2" in place of the button, or an alert until Dismiss) and keeps its height.
  const decide = shown ? (
    <span className="olf-direct-decide" data-testid="direct-decide">
      {/* The words first and the button last: the slot is right-aligned, so Approve never moves (review round 4). */}
      {off && !(readOnly && onCopy) ? (
        <span className="muted olf-small-text olf-direct-said" title={off}>
          {off}
        </span>
      ) : null}
      {/* Live regions that stay while the shot is open, so a change in them is read out. */}
      <span className="olf-direct-said" role="status" data-testid="direct-done">
        {done ? `✓ Approved ${takeName(shown.id)}` : ""}
      </span>
      {/* One line, so the slot never grows: the whole text is in the title and is read out. */}
      <span className="olf-direct-said" role="alert" title={failed || undefined} data-testid="direct-alert">
        {failed}
      </span>
      {failed ? (
        <button
          type="button"
          className="olf-x"
          aria-label="Dismiss"
          onClick={() => {
            onDismiss();
            const find = (selector: string) => shell.current?.querySelector<HTMLElement>(selector);
            (find('[data-testid="direct-approve"]') || find("[data-viewer]"))?.focus(); // back to Approve, never the page body
          }}
          data-testid="direct-alert-dismiss"
        >
          <span aria-hidden>×</span>
        </button>
      ) : null}
      {readOnly && onCopy ? (
        // A host's sample is read-only (COREPRODUC-818): approval needs the person's own copy.
        <button type="button" className="run" disabled={copying} onClick={onCopy} data-testid="direct-copy">
          {copying ? "Copying…" : "Make a copy to approve"}
        </button>
      ) : done || lost || stale ? null : (
        <button
          type="button"
          className="run"
          aria-disabled={Boolean(pending || off)}
          title={off || "Approve this take and use it for the shot (Enter)"}
          onClick={approve}
          data-testid="direct-approve"
        >
          {pending ? "Approving…" : shown.status === "approved" ? `${choice(shown) ? "Keep" : "Use"} ${takeName(shown.id)}` : `Approve ${label}`}
        </button>
      )}
      {stale ? (
        <button type="button" className="run" onClick={onReload} data-testid="direct-reload">
          Try again
        </button>
      ) : null}
    </span>
  ) : null;
  const strip =
    takes.length > 1 ? (
      <div
        className="olf-direct-takes"
        role="listbox"
        aria-label="Takes"
        aria-orientation="horizontal"
        onKeyDown={(event) => arrowFocus(event, '[role="option"]')}
        data-testid="direct-takes"
      >
        {takes.map((take) => {
          const file = take.file && !mediaMissing(show, take) ? fileUrl(show.path, take.file) : "";
          return (
            <button
              key={take.id}
              type="button"
              role="option"
              aria-selected={take.id === shown?.id}
              tabIndex={take.id === shown?.id ? 0 : -1} // one Tab stop: the arrows move inside
              className={`olf-strip-item${take.id === shown?.id ? " on" : ""}${choice(take) ? " chosen" : ""}${take.stale ? " is-stale" : ""}`}
              onClick={() => setShownId(take.id)}
              onFocus={() => setShownId(take.id)} // the selection follows the focus
              data-testid="direct-take"
              data-take={take.id}
            >
              <span className="olf-strip-media">
                {/* Each take shows its own frame, so v1 and v2 look different. */}
                {file && take.kind === "video" ? (
                  <video src={file} muted playsInline preload="metadata" />
                ) : file ? (
                  <img src={file} alt="" loading="lazy" decoding="async" />
                ) : (
                  <span className="olf-card-ph">Missing</span>
                )}
                <code>{take.kind === "video" ? "video" : "still"}</code>
              </span>
              <span className="olf-strip-meta">
                <code>{takeName(take.id)}</code>
                <StateText state={take.status === "approved" ? "approved" : "unapproved"}>{take.status === "approved" ? "Approved" : "Unapproved"}</StateText>
                {take.stale ? <StalePill /> : null}
              </span>
            </button>
          );
        })}
      </div>
    ) : null;
  return (
    <div
      className="olf-direct-shot"
      ref={shell}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !ownKeys(event)) return;
        event.preventDefault();
        // A held key, or an Enter right after the shot opened (a second press from the grid), decides nothing.
        if (event.repeat || performance.now() - opened.current < ARM_MS) return console.info("[shows] direct Enter ignored", { repeat: event.repeat });
        approve();
      }}
    >
      <header className="olf-direct-bar">
        <button type="button" className="olf-back" onClick={onBack} data-testid="direct-back">
          ‹ All shots
        </button>
        <h1>
          {label} <code>{shotLabel(id)}</code>
        </h1>
        <span title={state.words.endsWith("cut unchanged") ? `The cut still plays ${takeName(cutTake(cut, id) || "")}. Change it in the Cut editor.` : undefined}>
          <StateText state={state.state} testId="direct-shot-state">
            {state.words}
          </StateText>
        </span>
        <span className="olf-grow" />
        <span className="olf-direct-steps">
          <button type="button" className="olf-x" disabled={!prev} onClick={() => prev && onShot(prev, "prev")} aria-label="Previous shot" data-testid="direct-prev">
            ‹
          </button>
          <button type="button" className="olf-x" disabled={!next} onClick={() => next && onShot(next, "next")} aria-label="Next shot" data-testid="direct-next">
            ›
          </button>
        </span>
        <button type="button" className="ghost" onClick={onEditor} data-testid="direct-editor">
          Open editor
        </button>
      </header>
      <p className="muted olf-direct-desc">{show.shots[id]?.error || show.shots[id]?.description}</p>
      {shown ? (
        <TakeViewer agent={agent} show={show} take={shown} takes={takes} onTake={setShownId} cut={cut} label={`${label} · ${takeName(shown.id)}`} onEditor={onEditor} actions={decide} between={strip} />
      ) : (
        <div className="olf-direct-empty" data-testid="direct-shot-empty">
          <p>No take yet. Draw a keyframe for this shot in the editor (Open editor, above).</p>
        </div>
      )}
    </div>
  );
}

/**
 * The take on screen as a cut of one clip, in the one viewer; a new take starts at its first frame,
 * paused. The viewer stays mounted, so the take strip in it keeps the focus (review round 2 of #894:
 * a remount per take dropped the focus to the page, and the arrows then stepped frames).
 */
function TakeViewer({
  agent,
  show,
  take,
  takes,
  onTake,
  cut,
  label,
  onEditor,
  actions,
  between,
}: {
  agent: Threads;
  show: OlfShow;
  take: OlfTake;
  /** The takes this page can show; a mark on another one opens it (`onTake`). */
  takes: OlfTake[];
  onTake: (id: string) => void;
  cut: OlfCut | null;
  label: string;
  onEditor: () => void;
  actions: ReactNode;
  between: ReactNode;
}) {
  const real = (id: string) => agent.notes.find((note) => note.take === id)?.duration; // so its last frame can show
  const length = real(take.id);
  const one = useMemo(() => takeCut(show, take, cut, length), [show, take, cut, length]);
  const clock = useClock(one.duration);
  const [goal, setGoal] = useState<{ take: string; at: number } | null>(null); // the frame of a mark on another take
  // Reset in the render that shows the new take, so its video never starts before the pause (review round 3).
  const [seen, setSeen] = useState(take.id);
  if (seen !== take.id) {
    setSeen(take.id);
    setGoal(null);
    clock.setPlaying(false);
    clock.setTime(goal?.take === take.id ? goal.at : 0);
  }
  const viewed = (note: OlfNote) => takes.find((other) => other.id === note.take);
  const shot = one.clips[0].shot;
  return (
    <Marked
      agent={agent}
      show={show}
      list={agent.threads.filter((thread) => thread.messages.some((row) => row.cites.some((one) => one.shot === shot)))}
      notes={agent.notes.filter((note) => note.shot === shot)}
      cut={(note) => (viewed(note) ? takeCut(show, viewed(note) as OlfTake, cut, real(note.take)) : null)}
      view={one}
      clock={clock}
      place={shot}
      onGo={(note, at) => {
        clock.setPlaying(false);
        if (note.take === take.id) return clock.setTime(at);
        setGoal({ take: note.take, at });
        onTake(note.take);
      }}
    >
      {({ over, onPin, range, cite: citeButton }) => (
        <Player show={show} cut={one} clock={clock} label={label} recover={{ label: "Open editor", run: onEditor }} over={over} onPin={onPin} range={range} actions={<>{citeButton}{actions}</>} between={between} />
      )}
    </Marked>
  );
}

/** What a viewer page draws in its player: the marks, a pin or a box on the picture, the range on the timeline, and the cite buttons. */
type MarkedView = { over: (take: string, offset: number) => ReactNode; onPin?: Parameters<typeof Player>[0]["onPin"]; range?: Parameters<typeof Player>[0]["range"]; cite: ReactNode };

/** A mark of the director (a point or a box). */
type DraftMark = NonNullable<OlfDraftCite["mark"]>;

/**
 * A viewer with its threads and the composer beside it: it keeps the mark that the person picked, and
 * cites the frame on screen (Cite this frame, `C`, a press on the paused picture for a point, a drag
 * for a box) or a range (**Range**, `R`: a band on the timeline, then Cite range). A range of the full
 * cut is one citation for each clip in it. A host (no thread routes) and a read-only sample write
 * nothing, so they get no composer and none of these controls.
 */
function Marked({
  agent,
  show,
  list,
  notes,
  cut,
  view,
  clock,
  place,
  full = false,
  heading,
  onGo,
  children,
}: {
  agent: Threads;
  show: OlfShow;
  /** The threads of this page. */
  list: OlfThread[];
  notes: OlfNote[];
  cut: (note: OlfNote) => OlfCut | null;
  /** What the viewer plays now, and its clock: a citation is the frame on screen. */
  view: OlfCut;
  clock: Clock;
  /** The draft's page: the shot, or `cut:<episode>`. */
  place: string;
  /** The full cut: a citation also keeps its place in the cut. */
  full?: boolean;
  heading?: (shot: string) => string;
  /** Pause the viewer at the note's frame. */
  onGo: (note: OlfNote, at: number) => void;
  children: (view: MarkedView) => ReactNode;
}) {
  const [picked, setPicked] = useState<Picked>(null);
  const root = useRef<HTMLDivElement>(null);
  const viewer = () => root.current?.querySelector<HTMLElement>("[data-viewer]");
  const writable = agent.on && !show.read_only;
  const composer = useDraft(show.path, place, agent.threads);
  const fps = view.format.fps || 24;
  // The open range, in the viewer's frames, the frame before it (× goes back there) and its mark.
  const [range, setRange] = useState<{ from: number; to: number; back: number; mark?: DraftMark; size?: [number, number] } | null>(null);
  const [viewed, setViewed] = useState(""); // another take or cut on screen closes the range
  // Not the duration: the first agent note on a take gives its real length, and the range stays open.
  const here = view.clips.map((clip) => `${clip.take} ${clip.start} ${clip.in}`).join(" ");
  if (viewed !== here) {
    setViewed(here);
    if (range) setRange(null);
  }
  const ranged = writable && view.clips.some((clip) => clip.kind === "video"); // a keyframe has no range
  const [replay, setReplay] = useState<{ take: string; from: number; to: number } | null>(null); // a range chip: play it once it is on screen
  useEffect(() => {
    if (!replay || !view.clips.some((clip) => clip.take === replay.take) || Math.abs(clock.time - replay.from) > 1e-3) return;
    setReplay(null);
    clock.playTo(replay.to);
  });
  // A number or a note with the focus can go away (its range ends, the agent corrects it): the viewer takes the focus.
  // Only these: the shot page moves the focus of its own controls (Approve, then Try again).
  const held = useRef<Element | null>(null);
  useEffect(() => {
    if (!held.current || held.current.isConnected) return;
    held.current = null;
    if (document.activeElement === document.body) viewer()?.focus({ preventScroll: true });
  });
  /** The frame on screen as a citation (paused there), or null when the clip has no picture. */
  const frame = (mark?: OlfDraftCite["mark"]): OlfDraftCite | null => {
    clock.setPlaying(false);
    const time = Math.min(clock.time, Math.max(view.duration - 0.001, 0));
    const at = clipAt(view, time);
    const take = at && show.takes[at.clip.take];
    if (!at || !take?.output || at.clip.missing) return null;
    const fps = view.format.fps || 24;
    const still = at.clip.kind === "keyframe";
    const n = still ? 0 : Math.floor((at.offset + NUDGE) * fps); // the frame that the viewer shows
    const { size } = pictureOf(root.current);
    return {
      take: take.id,
      output: take.output,
      kind: still ? "keyframe" : "video",
      time: n / fps,
      until: still ? 0.001 : (n + 1) / fps,
      ...(size[0] && size[1] ? { size } : {}),
      ...(full ? { cut: { episode: view.episode, clip: at.clip.index, time } } : {}),
      ...(mark ? { mark } : {}),
    };
  };
  const cite = (focus: boolean, mark?: OlfDraftCite["mark"]) => {
    const one = frame(mark);
    if (one) composer.add([one], focus);
    else console.warn("[shows] no picture to cite here", { time: clock.time });
  };
  /** Open a range at the playhead (paused): one second, as `rangeAt`; its start handle takes the focus. */
  const openRange = (focus: boolean) => {
    if (!ranged || range) return;
    clock.setPlaying(false);
    const [from, to] = rangeAt(view, clock.time);
    setRange({ from, to, back: clock.time });
    clock.setTime(from / fps);
    console.info("[shows] range opened", { from: from / fps, to: to / fps });
    if (focus) window.setTimeout(() => root.current?.querySelector<HTMLElement>('[data-testid="range-start"]')?.focus({ preventScroll: true }), 0);
  };
  /** Close the range; `back`: the frame from before it is on screen again. Range then has the focus, unless the composer took it. */
  const closeRange = (back: boolean) => {
    if (!range) return;
    setRange(null);
    if (back) {
      clock.setPlaying(false);
      clock.setTime(range.back);
    }
    window.setTimeout(() => {
      const now = document.activeElement;
      if (!now || now === document.body || !now.isConnected) root.current?.querySelector<HTMLElement>('[data-testid="cite-range-open"]')?.focus({ preventScroll: true });
    }, 0);
  };
  /** Cite the open range: one citation for each clip in it, with the range's mark; nothing when the composer refuses them. */
  const citeRange = (focus: boolean) => {
    if (!range) return;
    clock.setPlaying(false);
    const parts = rangeParts(view, range.from / fps, range.to / fps).filter((part) => show.takes[part.clip.take]?.output && !part.clip.missing);
    if (!parts.length) return console.warn("[shows] no picture to cite in this range", { from: range.from / fps, to: range.to / fps });
    const size = range.size || pictureOf(root.current).size;
    const cites = parts.map(({ clip, at, time, end, until }): OlfDraftCite => ({
      take: clip.take,
      output: show.takes[clip.take].output as string,
      kind: clip.kind === "keyframe" ? "keyframe" : "video",
      time,
      end,
      until,
      ...(size[0] && size[1] ? { size } : {}),
      ...(full ? { cut: { episode: view.episode, clip: clip.index, time: at } } : {}),
      ...(range.mark ? { mark: range.mark } : {}),
    }));
    if (composer.add(cites, focus)) closeRange(false);
  };
  /** A citation of a range plays from `at` through its last frame, then stops there. */
  const replayRange = (note: OlfNote, shown: OlfCut, at: number) => {
    const span = note.end != null && note.kind === "video" ? noteSpan(shown, note) : null;
    if (span) setReplay({ take: note.take, from: at, to: Math.max(at, span[1] - 1 / fps) });
  };
  /** Show a draft citation's frame in the viewer: a press on its chip above the text field. A range plays. */
  const goCite = (one: OlfDraftCite) => {
    const note = { ...one, id: "draft" } as unknown as OlfNote;
    const shown = cut(note);
    const start = shown && draftStart(shown, one);
    if (!shown || start === null) return console.info("[shows] this citation is not in this viewer", { take: one.take });
    setPicked(null);
    onGo(note, start);
    replayRange(note, shown, start);
  };
  const latest = useRef({ cite, citeRange, openRange, range });
  latest.current = { cite, citeRange, openRange, range };
  // C cites the frame (or the open range) and R opens a range, from anywhere on the page, but never while the person types in a field.
  useEffect(() => {
    if (!writable) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if ((key !== "c" && key !== "r") || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.defaultPrevented) return;
      if ((event.target as HTMLElement).closest?.("input, textarea, select, [contenteditable], [role=dialog], [role=menu]")) return;
      event.preventDefault();
      const now = latest.current;
      if (key === "r") now.openRange(true);
      else if (now.range) now.citeRange(true);
      else now.cite(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [writable]);
  const inRange = Boolean(range) && clock.time + NUDGE >= (range?.from ?? 0) / fps && clock.time + NUDGE < (range?.to ?? 0) / fps;
  const over = (take: string, offset: number) => {
    // The mark of the open range shows on each of its frames; a new drag or press replaces it.
    const first = composer.first;
    if (range?.mark && inRange) {
      const mark = { ...range.mark, label: "", n: first + composer.draft.cites.length };
      return <MarkLayer note={{ id: "draft", marks: [mark], size: range.size || [16, 9] } as unknown as OlfNote} picked={null} onPick={() => undefined} />;
    }
    // The marks of the draft show on their frames until it is sent.
    const pins = composer.draft.cites.flatMap((one, i) => (one.mark && noteCovers(one, take, offset) ? [{ ...one.mark, label: "", n: first + i }] : []));
    const size = composer.draft.cites.find((one) => one.take === take)?.size || [16, 9];
    if (pins.length) return <MarkLayer note={{ id: "draft", marks: pins, size } as unknown as OlfNote} picked={null} onPick={() => undefined} />;
    const note = shownNote(notes, picked, take, offset);
    return note ? <MarkLayer note={note} picked={picked} onPick={setPicked} /> : null;
  };
  const keyed = (event: { nativeEvent: Event }) => (event.nativeEvent as globalThis.PointerEvent).pointerType !== "touch"; // a touch opens no keyboard
  const citeButton = !writable ? null : range ? (
    <>
      <button type="button" className="ghost" aria-label="Play range" title="Play the range, then stop at its end" onClick={() => (clock.setTime(range.from / fps), clock.playTo((range.to - 1) / fps))} data-testid="range-play">
        Play range
      </button>
      <code className="muted olf-small-text" data-testid="range-length">
        {((range.to - range.from) / fps).toFixed(1)} s
      </code>
      <button type="button" className="ghost olf-cite-frame" aria-label="Cite range" aria-keyshortcuts="C" title="Cite this range in your note (C)" onClick={(event) => citeRange(keyed(event))} data-testid="range-cite">
        Cite range
      </button>
      <button type="button" className="olf-x" aria-label="Close the range" aria-keyshortcuts="Escape" title="Close the range (Escape)" onClick={() => closeRange(true)} data-testid="range-cancel">
        <span aria-hidden>×</span>
      </button>
    </>
  ) : (
    <>
      <button type="button" className="ghost olf-cite-frame" aria-label="Cite this frame" aria-keyshortcuts="C" title="Cite this frame in your note (C)" onClick={(event) => cite(keyed(event))} data-testid="cite-frame">
        Cite<span className="olf-wide-only"> this frame</span>
      </button>
      {ranged ? (
        <button type="button" className="ghost" aria-label="Cite a range" aria-keyshortcuts="R" title="Choose a range of the video to cite (R)" onClick={(event) => openRange(keyed(event))} data-testid="cite-range-open">
          Range
        </button>
      ) : null}
    </>
  );
  /** A point or a box on the picture: on a frame of the open range it is the range's mark, else a citation of the frame on screen. */
  const onPin = (mark: DraftMark, focus: boolean) => {
    if (!range || !inRange) return cite(focus, mark);
    setRange({ ...range, mark, size: pictureOf(root.current).size });
    console.info("[shows] range mark", { kind: mark.kind });
  };
  return (
    <div
      className="olf-marked"
      ref={root}
      onFocus={(event) => void (held.current = event.target.closest(".olf-marks, .olf-notes") && event.target)}
      onBlur={() => void (held.current = null)}
      onKeyDown={(event) => {
        // Escape closes the range before the page takes it (back to the grid); fields keep their own.
        if (event.key !== "Escape" || !range || (event.target as HTMLElement).closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu]")) return;
        event.preventDefault();
        event.stopPropagation();
        closeRange(true);
      }}
    >
      {children({
        over,
        onPin: writable ? onPin : undefined,
        range: range ? { from: range.from, to: range.to, onChange: (from, to) => setRange({ ...range, from, to }) } : undefined,
        cite: citeButton,
      })}
      <ThreadPanel
        show={show}
        threads={agent}
        list={list}
        notes={notes}
        cut={cut}
        picked={picked}
        heading={heading}
        composer={
          writable ? (
            <ComposerBox
              show={show}
              composer={composer}
              threads={agent}
              chip={(one) => {
                const shown = cut({ ...one, id: "draft" } as unknown as OlfNote);
                const start = (shown && draftStart(shown, one)) ?? one.time;
                const time = one.kind === "video" ? ` · ${clockText(start)}${one.end != null ? `–${clockText(start + one.end - one.time)}` : ""}` : "";
                return `${one.cut && heading ? `${heading(one.take.slice(0, one.take.lastIndexOf("/")))} · ` : ""}${takeName(one.take)}${time}${one.mark ? ` · ${one.mark.kind}` : ""}`;
              }}
              onSend={() => void composer.submit(agent, view.episode, () => frame())}
              onCite={goCite}
            />
          ) : null
        }
        onReply={writable ? composer.answer : undefined}
        editing={composer.draft.replaces}
        onEdit={writable ? composer.edit : undefined}
        onMark={(note, n, at) => {
          setPicked({ note: note.id, n });
          onGo(note, at);
          replayRange(note, cut(note) || view, at);
          viewer()?.scrollIntoView({ block: "nearest" }); // on a phone the notes are below the picture
        }}
      />
    </div>
  );
}

/**
 * The full cut in the one viewer: each saved clip occurrence in order. An empty cut is never built
 * here: the shots show in episode order, and each opens its shot. A cut that did not load says so
 * and offers Try again.
 */
function DirectCut({
  agent,
  show,
  episode,
  ids,
  cut,
  error,
  onRetry,
  onShot,
  onBack,
  onEditor,
}: {
  agent: Threads;
  show: OlfShow;
  episode: OlfEpisode;
  ids: string[];
  cut: OlfCut | null;
  error: string;
  onRetry: () => void;
  onShot: (id: string) => void;
  onBack: () => void;
  onEditor: () => void;
}) {
  const clock = useClock(cut?.duration || 0);
  return (
    <>
      <header className="olf-direct-bar">
        <button type="button" className="olf-back" onClick={onBack} data-testid="direct-back">
          ‹ All shots
        </button>
        <h1>
          {episode.id.toUpperCase()} · Full cut
        </h1>
        {cut?.clips.length ? <span className="muted">{cut.clips.length} clips · {clockText(cut.duration)}</span> : null}
        <span className="olf-grow" />
        <button type="button" className="ghost" onClick={onEditor} data-testid="direct-editor">
          Open editor
        </button>
      </header>
      {!cut ? (
        <CutPending error={error} onRetry={onRetry} />
      ) : cut.clips.length ? (
        <Marked
          agent={agent}
          show={show}
          list={agent.threads.filter((thread) => thread.messages.some((row) => row.cites.some((one) => cut.clips.some((clip) => clip.take === one.take))))}
          notes={agent.notes.filter((note) => noteStart(cut, note) !== null)}
          cut={() => cut}
          view={cut}
          clock={clock}
          place={`cut:${episode.id}`}
          full
          heading={(shot) => shotNumber(ids, shot)}
          onGo={(_, at) => {
            clock.setPlaying(false);
            clock.setTime(at);
          }}
        >
          {({ over, onPin, range, cite }) => <Player show={show} cut={cut} clock={clock} label={`${episode.id.toUpperCase()} · Full cut`} recover={{ label: "Open shot", run: (clip) => onShot(clip.shot) }} over={over} onPin={onPin} range={range} actions={cite} />}
        </Marked>
      ) : (
        <div className="olf-direct-empty" data-testid="direct-cut-empty">
          <p>
            No cut yet. These are the shots in episode order. Build the cut in the editor from the approved takes.
          </p>
          <ol className="olf-direct-order">
            {ids.map((id) => {
              const still = shownKeyframe(show, id);
              return (
                <li key={id}>
                  <span className="olf-direct-thumb">
                    {still?.file && !mediaMissing(show, still) ? (
                      <img src={fileUrl(show.path, still.file)} alt="" loading="lazy" decoding="async" />
                    ) : (
                      <span className="olf-card-ph">{still ? "Missing" : framingShort(show.shots[id].camera) || "No still"}</span>
                    )}
                  </span>
                  <b>{shotNumber(ids, id)}</b>
                  <code>{shotLabel(id)}</code>
                  <button type="button" className="ghost olf-small" onClick={() => onShot(id)} aria-label={`Open ${shotNumber(ids, id)}`} data-testid="direct-open-shot">
                    Open shot
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </>
  );
}
