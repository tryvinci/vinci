"use client";

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { projectKey } from "../lib/projects";
import { type OlfCut, type OlfNote, type OlfShow, type OlfTake, type OlfThread, type ShowRoute, cutTake, episodeOf, episodeShots, fileUrl, mediaMissing, reviewTakes, shotLabel, shownKeyframe, takeCut, takeName, threadShot } from "../lib/shows";
import { type ThreadAsset, shotNumber, threadAssets } from "../lib/shows-assets";
import { isCue, soundSpan } from "../lib/shows-sounds";
import { Marked, StateText, arrowFocus, useTake } from "./shows-direct";
import { Player } from "./shows-player";
import type { Heard } from "./shows-sounds";
import { ThreadMenu, ThreadTitle, type Threads, useKeptFocus } from "./shows-threads";
import "./shows-thread-page.css";

/**
 * A review thread on its own page (COREPRODUC-872): its conversation with room to read, and beside it a
 * panel of the videos that it touched and that wait for approval (COREPRODUC-874). The panel is where the
 * director watches and cites them; a shot is approved on its shot page. On a narrow page the panel is a
 * drawer at the top, closed at the start.
 */

const OPEN_KEY = "vinci-shows-takes-open-v1"; // "0" once the person closed the side panel
const NARROW = 760; // px of this page below which the viewer and the words do not fit side by side

const shotOf = (take: string) => take.slice(0, take.lastIndexOf("/"));

/** The side panel, open until the person closes it (kept as Activity keeps its state), and the drawer of a narrow page. */
function usePanel() {
  const [open, setOpen] = useState(() => {
    try {
      return window.localStorage.getItem(projectKey(OPEN_KEY)) !== "0";
    } catch {
      return true; // no storage: open, as on the first visit
    }
  });
  const [drawer, setDrawer] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const measure = () => setNarrow(node.clientWidth < NARROW);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  const set = (next: boolean) => {
    console.info("[shows] takes panel", { open: next, drawer: narrow });
    if (narrow) return setDrawer(next);
    setOpen(next);
    try {
      window.localStorage.setItem(projectKey(OPEN_KEY), next ? "1" : "0");
    } catch {
      // no storage: the choice lives while the page does
    }
  };
  return { root, narrow, open: narrow ? drawer : open, set };
}

/** The words of the way back: the page that the person came from. */
function backWords(show: OlfShow, from?: ShowRoute): string {
  if (from && from.view !== "direct") return "Back";
  if (!from?.at) return "All shots";
  return from.at === "cut" ? "Full cut" : shotNumber(episodeShots(episodeOf(show, from.at)), from.at);
}

/**
 * The page of one thread.
 *
 * Args:
 *   id: The thread.
 *   film: The sounds of `cut`.
 *   episode, cut: The open episode and its saved cut. The page opens the episode of the video on screen.
 *   busy: The renders that run now, by shot.
 *   from: The page that Back goes to; unset: the grid.
 */
export function ThreadPage({ agent, film, show, id, episode, cut, busy, from, copying, onCopy, onRoute, onBack }: { agent: Threads; film: Heard; show: OlfShow; id: string; episode: string; cut: OlfCut | null; busy: Record<string, string>; from?: ShowRoute; copying: boolean; onCopy?: () => void; onRoute: (route: ShowRoute, replace?: boolean) => void; onBack: () => void }) {
  const thread = agent.threads.find((row) => row.id === id);
  const { rows, why } = thread ? threadAssets(show, agent.tree, thread, busy) : { rows: [], why: "" };
  // The video on screen stays when the list changes; one that was approved gives its place to the first one.
  const [pick, setPick] = useState({ shot: "", take: "" });
  const row = rows.find((one) => one.shot === pick.shot) || rows[0];
  const choose = (one: ThreadAsset, take = one.take.id) => setPick({ shot: one.shot, take });
  if (row && row.shot !== pick.shot) choose(row);
  const take = row && (reviewTakes(show, row.shot).find((one) => one.id === pick.take) || row.take);
  const home = row?.episode || (thread && episodeOf(show, threadShot(show, agent.tree, thread) || "")?.id) || episode;
  useEffect(() => {
    if (home !== episode) onRoute({ view: "direct", episode: home, at: "thread", thread: id }, true); // so its cut loads
  }, [home, episode]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the video is in another episode
  const { one, clock, real, goTo, sounds, captions } = useTake(agent, show, film, take, cut, (next) => row && choose(row, next));
  /** What plays a citation: its take. A voice: the take on screen or the one in the cut, when it is heard there; music or an effect: the cut. */
  const playing = (note: OlfNote): OlfCut | null => {
    const alone = (own?: OlfTake) => (own ? takeCut(show, own, cut, real(own.id)) : null);
    const heard = note.sound && [isCue(note.sound) ? cut : null, alone(take), alone(show.takes[cutTake(cut, shotOf(note.take)) || ""])].find((shown) => shown && soundSpan(sounds(shown), note));
    return heard || alone(show.takes[note.take]);
  };
  const panel = usePanel();
  const shown = Boolean(take) && panel.open;
  const toggle = (next: boolean) => {
    if (!next) clock.setPlaying(false);
    panel.set(next);
  };
  const [renaming, setRenaming] = useState(false);
  const find = (selector: string) => panel.root.current?.querySelector<HTMLElement>(selector);
  // A poll can take away what has the focus: a video that was approved, a message, the whole thread.
  useKeptFocus(panel.root, (was) => (was.closest('.olf-takes, [data-testid="takes-row"]') && (find("[data-viewer]") || find('[data-testid="takes-toggle"]'))) || find('[data-testid="composer-text"]') || find('[data-testid="direct-back"]'));
  const close = () => {
    toggle(false);
    find('[data-testid="takes-toggle"]')?.focus();
  };
  const episodes = show.episodes.length > 1;
  /** `Shot 03`, with its episode when the show has more than one. */
  const place = (shot: string) => {
    const own = episodeOf(show, shot);
    return own ? `${episodes ? `${own.id.toUpperCase()} · ` : ""}${shotNumber(episodeShots(own), shot)}` : shotLabel(shot);
  };
  const openShot = (shot: string) => onRoute({ view: "direct", episode: episodeOf(show, shot)?.id || episode, at: shot, thread: id });
  const family = new Set<string>();
  const add = (one: OlfThread) => void (family.add(one.id), agent.tree.kids.get(one.id)?.forEach(add));
  if (thread) add(thread);
  const count = `${rows.length} unapproved ${rows.length === 1 ? "take" : "takes"}`;
  const said = !thread ? "" : rows.length ? count : `No unapproved takes. ${why}`;
  const list = (
    <div className="olf-direct-takes" role="listbox" aria-label="Unapproved takes of this thread" aria-orientation="horizontal" onKeyDown={(event) => arrowFocus(event, '[role="option"]')} data-testid="takes-list">
      {rows.map((asset) => (
        <AssetRow key={asset.shot} show={show} asset={asset} place={place(asset.shot)} on={asset === row} onPick={() => choose(asset)} />
      ))}
    </div>
  );
  /** The composer is under the drawer: this says that the citation is in it. */
  const writeButton = (cited: number, write: () => void) => (
    <button type="button" className="ghost olf-takes-write" onClick={write} data-testid="takes-write">
      Write your note · {cited} {cited === 1 ? "citation" : "citations"}
    </button>
  );
  return (
    <div
      ref={panel.root}
      className="olf-thread-page"
      data-thread={thread && id}
      data-settled={thread?.settled_at ? "1" : undefined}
      data-narrow={panel.narrow || undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !panel.narrow || !shown || (event.target as HTMLElement).closest("input, textarea, [role=menu]")) return;
        event.preventDefault(); // the drawer first, then the page
        close();
      }}
      onFocus={(event) => panel.narrow && shown && event.target.closest(".olf-composer") && toggle(false)} // the keyboard needs the room
      data-testid="thread-page"
    >
      <header className="olf-direct-bar olf-thread-bar">
        <button type="button" className="olf-back" onClick={onBack} data-testid="direct-back">
          ‹ {backWords(show, from)}
        </button>
        <h1>{thread ? <ThreadTitle thread={thread} threads={agent} renaming={renaming} onDone={() => setRenaming(false)} /> : agent.on && !agent.read ? "Loading the note…" : "Note"}</h1>
        {thread?.settled_at ? <span className="olf-pill">Settled</span> : null}
        {thread ? <ThreadMenu thread={thread} threads={agent} readOnly={Boolean(show.read_only)} onRename={() => setRenaming(true)} /> : null}
        <span className="olf-grow" />
        {thread && !rows.length && !panel.narrow ? <span className="muted olf-small-text" data-testid="takes-why">{why}</span> : null}
        {thread ? (
          <button type="button" className="ghost olf-small olf-takes-btn" aria-label={rows.length ? count : `No unapproved takes. ${why}`} aria-expanded={shown} aria-disabled={!rows.length} onClick={() => rows.length && toggle(!shown)} data-testid="takes-toggle">
            <b>{rows.length ? "Unapproved takes" : "No unapproved takes"}</b>
            {rows.length ? <span className="olf-activity-count">{rows.length}</span> : null}
            {panel.narrow ? <span className="muted olf-takes-line">{rows.length ? rows.map((asset) => place(asset.shot)).join(", ") : why}</span> : null}
          </button>
        ) : null}
      </header>
      <p className="sr-only" role="status" data-testid="takes-said">
        {said}
      </p>
      {thread || (agent.on && !agent.read) ? null : (
        <p className="muted" role="status" data-testid="thread-gone">
          {agent.on ? "This note was deleted." : "This Studio has no notes yet."}
        </p>
      )}
      {agent.read ? (
        <Marked
          agent={agent}
          show={show}
          home={id}
          viewing={shown}
          list={thread ? [thread] : []}
          notes={agent.notes.filter((note) => family.has(note.thread))}
          cut={playing}
          sounds={sounds}
          view={one}
          clock={clock}
          place={`thread:${id}`}
          heading={place}
          foot={
            thread && show.read_only && onCopy ? (
              // A host's sample is read-only (COREPRODUC-818): a reply needs the person's own copy.
              <button type="button" className="run olf-thread-copy" disabled={copying} onClick={onCopy} data-testid="thread-copy">
                {copying ? "Copying…" : "Make a copy to reply"}
              </button>
            ) : null
          }
          onGo={(note, at) => {
            const shot = shotOf(note.take);
            if (isCue(note.sound)) return onRoute({ view: "direct", episode: note.cut?.episode || episode, at: "cut", thread: id });
            const asset = rows.find((other) => other.shot === shot);
            // Approved, or a voice that the panel cannot play now (its cut is not open): its own page has it.
            if (!asset || (note.sound && show.takes[note.take]?.kind === "audio")) return openShot(shot);
            if (!shown) toggle(true);
            goTo(note.take, at);
            choose(asset, note.take);
          }}
        >
          {({ over, onPin, onSpace, range, track, cite, cited, write }) =>
            shown && row && take ? (
              <>
                {panel.narrow ? <div className="olf-takes-dim" onClick={close} data-testid="takes-dim" /> : null}
                <section className="olf-takes" aria-label="Unapproved takes" data-testid="takes">
                  <header>
                    <div>
                      <h2>
                        {place(row.shot)} · <code>{takeName(take.id)}</code>
                      </h2>
                      <StateText state={take.id === row.take.id ? row.state : take.status === "approved" ? "approved" : "unapproved"}>{take.id === row.take.id ? row.words : "Older take"}</StateText>
                    </div>
                    <button type="button" className="ghost olf-small" onClick={() => openShot(row.shot)} data-testid="takes-open-shot">
                      Open shot page
                    </button>
                    <button type="button" className="olf-x" aria-label="Close the unapproved takes" onClick={close} data-testid="takes-close">
                      <span aria-hidden>×</span>
                    </button>
                  </header>
                  <Player show={show} cut={one} clock={clock} captions={captions} sounds={track} label={`${place(row.shot)} · ${takeName(take.id)}`} recover={{ label: "Open shot page", run: () => openShot(row.shot) }} over={over} onPin={onPin} onSpace={onSpace} range={range} actions={cite} between={<>{panel.narrow && cited ? writeButton(cited, write) : null}{list}</>} />
                </section>
              </>
            ) : null
          }
        </Marked>
      ) : null}
    </div>
  );
}

/** One video of the list: its still, its shot and its state. Only the chosen one loads its video, in the viewer. */
function AssetRow({ show, asset, place, on, onPick }: { show: OlfShow; asset: ThreadAsset; place: string; on: boolean; onPick: () => void }): ReactNode {
  const still = asset.take.kind === "keyframe" ? asset.take : shownKeyframe(show, asset.shot);
  return (
    <button
      type="button"
      role="option"
      aria-selected={on}
      tabIndex={on ? 0 : -1} // one Tab stop: the arrows move inside
      className={`olf-strip-item${on ? " on" : ""}`}
      onClick={onPick}
      onFocus={() => on || onPick()} // the selection follows the focus
      data-testid="takes-row"
      data-shot={asset.shot}
      data-take={asset.take.id}
    >
      <span className="olf-strip-media">
        {still?.file && !mediaMissing(show, still) ? <img src={fileUrl(show.path, still.file)} alt="" loading="lazy" decoding="async" /> : <span className="olf-card-ph">No still</span>}
        <code>{takeName(asset.take.id)}</code>
      </span>
      <span className="olf-strip-meta">
        <b>{place}</b>
        <StateText state={asset.state}>{asset.words}</StateText>
      </span>
    </button>
  );
}
