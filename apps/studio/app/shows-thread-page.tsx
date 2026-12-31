"use client";

import { type ReactNode, useEffect, useState } from "react";
import { InBar } from "./shows-bar";
import { type OlfCut, type OlfDraftCite, type OlfNote, type OlfShow, type OlfTake, type OlfThread, type ShowRoute, cutTake, episodeOf, episodeShots, openNotes, reviewTakes, shotLabel, shotTitle, takeCut, takeName, threadFamily, threadRoute, threadShot } from "../lib/shows";
import { homeOf, isMovie, placed } from "../lib/shows-words";
import { type ThreadAsset, shotNumber, stillOf, threadAssets, threadPlace } from "../lib/shows-assets";
import { isCue, soundSpan } from "../lib/shows-sounds";
import { Marked, StateText, arrowFocus, draftChip, useTake } from "./shows-direct";
import { ProjectPane, firstPicture, projectLine } from "./shows-project";
import { Player } from "./shows-player";
import { BackButton, PanelHead, ReviewPage, Split, type Stage, StageBar, StagePane, playNext, useStage } from "./shows-review";
import type { Heard } from "./shows-sounds";
import { ThreadMenu, ThreadTitle, type Threads, byTouch, threadStand, useKeptFocus, wish } from "./shows-threads";
import type { Place } from "./shows-view";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { useKept } from "./ui/kept";

/**
 * The talk of a show, as in T3 Code (COREPRODUC-872, 1060): a thread is in the middle of the page, and the panel at its right
 * has what the talk is about. The panel goes from place to place (the project, a film, a shot, the full cut, World), and the
 * talk stays. The page of a thread has the project there; one press shows the takes that the thread touched and that wait for
 * approval (COREPRODUC-874), to watch and cite them. On a narrow page the panel is a drawer with those takes only.
 */

const shotOf = (take: string) => take.slice(0, take.lastIndexOf("/"));

/** The talk in the middle of a page, whatever its panel shows (`useMainTalk`). */
export type MainTalk = {
  id: string;
  /** Unset while it is not read yet, and when it was deleted. */
  thread?: OlfThread;
  /** What the thread and its helpers cite. */
  notes: OlfNote[];
  /** What it is about (`Shot 07`). */
  about: string;
  /** The first words of a citation: the place of its shot. */
  heading: (shot: string) => string;
  /** What plays a citation: its own take. */
  cut: (note: OlfNote) => OlfCut | null;
  /** The words of a citation that is not sent yet, where no viewer has it. */
  chip: (cite: OlfDraftCite) => string;
  /** Show a citation that is not in the panel now: the panel goes to its place. */
  go: (note: OlfNote) => void;
  /** Why it has no messages: it was deleted. */
  said: ReactNode;
  /** In the place of the composer, when the person cannot write here. */
  foot: ReactNode;
};

/**
 * The talk of the route: the same on each page that has one.
 *
 * Args:
 *   id: The thread; "" for a page with no talk.
 *   cut: The saved cut of the open episode.
 *   onGo: Move the panel to a place of the show.
 */
export function useMainTalk({ agent, show, id, cut, copying, onCopy, onGo }: { agent: Threads; show: OlfShow; id: string; cut: OlfCut | null; copying: boolean; onCopy?: () => void; onGo: (place: Place) => void }): MainTalk | null {
  if (!id) return null;
  const thread = agent.threads.find((row) => row.id === id);
  const family = new Set(threadFamily(agent.threads, agent.tree, thread ? [id] : []).map((one) => one.id));
  const real = (take: string) => agent.notes.find((note) => note.take === take)?.duration; // so its last frame can show
  const episodes = show.episodes.length > 1 || isMovie(show);
  /** `Shot 03`, with its episode when the show has more than one; in a movie with its scene. */
  const heading = (shot: string) => {
    const own = episodeOf(show, shot);
    return own ? placed(episodes ? homeOf(show, own.id, shot) : "", shotNumber(episodeShots(own), shot)) : shotLabel(shot);
  };
  const plays = (note: Pick<OlfNote, "take" | "sound">) => {
    const take = show.takes[note.take];
    return note.sound && isCue(note.sound) ? cut : take ? takeCut(show, take, cut, real(note.take)) : null;
  };
  return {
    id,
    thread,
    notes: agent.notes.filter((note) => family.has(note.thread)),
    about: thread ? threadPlace(show, agent.tree, thread, true) : "",
    heading,
    cut: plays,
    chip: (one) => draftChip(one, plays(one), heading),
    go: (note) => {
      const shot = shotOf(note.take);
      if (isCue(note.sound)) return onGo({ episode: note.cut?.episode || episodeOf(show, shot)?.id || "", at: "cut", time: note.cut?.time });
      onGo({ episode: episodeOf(show, shot)?.id || "", at: shot, ...(show.takes[note.take]?.kind === "audio" ? {} : { take: note.take, time: note.time }) }); // a voice is on no picture
    },
    said:
      thread || (agent.on && !agent.read) ? null : (
        <p className="muted" role="status" data-testid="thread-gone">
          {agent.on ? "This note was deleted." : "This Studio has no notes yet."}
        </p>
      ),
    foot:
      thread && show.read_only && onCopy ? (
        // A host's sample is read-only (COREPRODUC-818): a reply needs the person's own copy.
        <button type="button" className="run olf-thread-copy" disabled={copying} onClick={onCopy} data-testid="thread-copy">
          {copying ? "Copying…" : "Make a copy to reply"}
        </button>
      ) : null,
  };
}

/**
 * The head of the talk: its title, how it stands and what it is about, and its menu.
 *
 * Args:
 *   shown: The panel is on screen; else a button opens it.
 *   takes: How many takes the thread touched that wait for approval, and the button that shows them in the panel.
 */
export function TalkHead({ agent, show, talk, stage, shown, takes }: { agent: Threads; show: OlfShow; talk: MainTalk; stage: Stage; shown: boolean; takes?: { count: number; on: boolean; toggle: () => void } }) {
  const [renaming, setRenaming] = useState(false);
  const { thread } = talk;
  const opens =
    shown || stage.narrow ? null : (
      <button type="button" className="olf-x" aria-label="Show the project" title="Show the project" onClick={() => stage.set(true)} data-testid="panel-open">
        <DockIcon d={DOCK_ICON.openRight} />
      </button>
    );
  if (!agent.read || !thread)
    return (
      <InBar on={stage.narrow}>
        <PanelHead title={agent.on && !agent.read ? "Loading the note…" : "Note"} place="">{opens}</PanelHead>
      </InBar>
    );
  const stand = threadStand(thread, agent);
  const words = takes ? `${takes.count} unapproved ${takes.count === 1 ? "take" : "takes"}` : "";
  const place = threadPlace(show, agent.tree, thread);
  return (
    <InBar on={stage.narrow}>
      <PanelHead title={<ThreadTitle thread={thread} threads={agent} renaming={renaming} onDone={() => setRenaming(false)} />} state={<span className="olf-stand" data-tone={stand.tone} data-testid="thread-state">{stand.words}</span>} place={thread.title.includes(place) ? "" : place}>
        {takes?.count ? (
          <button type="button" className="ghost olf-small olf-takes-btn" aria-label={words} title={words} aria-expanded={takes.on} onClick={takes.toggle} data-testid="takes-count">
            <DockIcon d={DOCK_ICON.film} />
            <span className="olf-activity-count">{takes.count}</span>
          </button>
        ) : null}
        <ThreadMenu thread={thread} threads={agent} readOnly={Boolean(show.read_only)} onRename={() => setRenaming(true)} inBar={stage.narrow} />
        {opens}
      </PanelHead>
    </InBar>
  );
}

/**
 * The page of a talk with the project in its panel.
 *
 * Args:
 *   talk: The thread; null: a new one, which the person writes in `start`.
 *   start: The field of a new talk about this show.
 *   heard: The sounds of `cut`.
 *   film: The panel is at the shots of this episode; "": at the first page of the project. scene: at this scene of it.
 *   episode, cut: The open episode and its saved cut. The page opens the episode of the take on screen.
 *   busy: The renders that run now, by shot.
 *   onPlace: Tells the page above which episode the talk is about, for the path in the top bar.
 *   onHome: The list of shows. onGrow: The project on a page of its own.
 */
export function ThreadPage({ agent, heard, show, talk, start, film, scene, episode, cut, busy, onRoute, onPlace, onHome, onGrow }: { agent: Threads; heard: Heard; show: OlfShow; talk: MainTalk | null; start?: ReactNode; film: string; scene?: string; episode: string; cut: OlfCut | null; busy: Record<string, string>; onRoute: (route: ShowRoute, replace?: boolean) => void; onPlace: (thread: string, episode: string) => void; onHome: () => void; onGrow: () => void }) {
  const { id = "", thread } = talk || {};
  const { rows } = thread ? threadAssets(show, agent.tree, thread, busy) : { rows: [] };
  const [view, setView] = useKept(`panel:${id}`, ""); // "takes": the ones of this talk are in the panel, not the project
  const taking = view === "takes" && rows.length > 0;
  // The take on screen stays when the list changes; one that was approved gives its place to the first one.
  const [pick, setPick] = useState({ shot: "", take: "" });
  const row = rows.find((one) => one.shot === pick.shot) || rows[0];
  const choose = (one: ThreadAsset, take = one.take.id) => setPick({ shot: one.shot, take });
  if (row && row.shot !== pick.shot) choose(row);
  const take = taking && row ? reviewTakes(show, row.shot).find((one) => one.id === pick.take) || row.take : undefined;
  const own = (taking && row?.episode) || (thread && episodeOf(show, threadShot(show, agent.tree, thread) || "")?.id);
  const about = film || (thread?.start ? "" : own || thread?.episode || ""); // for the path in the top bar; the talk of a new show is about all of it
  useEffect(() => void (id && onPlace(id, about)), [id, about]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each place
  const home = film || own || episode || show.episodes[0]?.id || ""; // a new show gets its first episode while this page is open
  useEffect(() => {
    if (id && !film && home !== episode) onRoute({ view: "direct", episode: home, at: "thread", thread: id }, true); // so its cut loads
  }, [home, episode]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the take is in another episode
  const { one, clock, real, goTo, sounds, captions } = useTake(agent, show, heard, take, cut, (next) => row && choose(row, next));
  /** What plays a citation: its take. A voice: the take on screen or the one in the cut, when it is heard there. */
  const playing = (note: OlfNote): OlfCut | null => {
    const alone = (own?: OlfTake) => (own ? takeCut(show, own, cut, real(own.id)) : null);
    const found = note.sound && !isCue(note.sound) && [alone(take), alone(show.takes[cutTake(cut, shotOf(note.take)) || ""])].find((shown) => shown && soundSpan(sounds(shown), note));
    return found || talk?.cut(note) || null;
  };
  const stage = useStage(true);
  // On a phone the panel has only what this talk made: the project is the same in each talk, and a press on its name in the top
  // bar opens it. A new show is different: its plan is what the talk is about.
  const bare = stage.narrow && !show.start;
  const shown = stage.open && (!bare || taking);
  const ctx = { busy, notes: (shot: string) => openNotes(agent, shot) };
  const find = (selector: string) => stage.root.current?.querySelector<HTMLElement>(selector);
  /** The page's heading, ready for the focus: "Loading the note…" had it. */
  const heading = () => {
    const head = document.querySelector<HTMLElement>(".olf-panel-head h1"); // on a phone it is in the top bar
    if (head) head.tabIndex = -1;
    return head;
  };
  // A poll can take away what has the focus: a take that was approved, a message, the whole thread. Bug fixed (since this page,
  // each answer to a question on a phone, found in a review, 0 reports, COREPRODUC-1059): the field got the focus, and the keyboard came up.
  useKeptFocus(stage.root, (was) => (was.matches("h1") && heading()) || (was.closest('.olf-stage, [data-testid="takes-row"]') && (find("[data-viewer]") || find('.olf-stage button') || find('[data-testid="takes-toggle"]'))) || (byTouch() ? heading() : find('[data-testid="composer-text"]')) || heading());
  const openShot = (shot: string) => (stage.keep(), onRoute({ view: "direct", episode: episodeOf(show, shot)?.id || episode, at: shot, ...(id ? { thread: id } : {}) }));
  const count = `${rows.length} unapproved ${rows.length === 1 ? "take" : "takes"}`;
  const list = (
    <div className="olf-direct-takes" role="listbox" aria-label="Unapproved takes of this thread" aria-orientation="horizontal" onKeyDown={(event) => arrowFocus(event, '[role="option"]')} data-testid="takes-list">
      {rows.map((asset) => (
        <AssetRow key={asset.shot} show={show} asset={asset} place={talk?.heading(asset.shot) || ""} on={asset === row} onPick={() => choose(asset)} />
      ))}
    </div>
  );
  const place = taking && row ? `${talk?.heading(row.shot)} · ${shotTitle(show, row.shot)}` : show.title;
  const bar = (
    <StageBar
      back={<BackButton label="Your shows" onBack={onHome} />}
      still={taking ? stillOf(show, row?.shot, row?.take.id) : firstPicture(show)}
      title={place}
      line={taking ? `${count}${row?.words ? ` · ${row.words}` : ""}` : projectLine(show, ctx)}
      label={taking ? undefined : `Project: ${show.title}`}
      open={shown}
      onToggle={() => stage.set(!shown)}
    />
  );
  /** Show the takes of this talk, or the project again. */
  const toTakes = (on: boolean) => {
    setView(on ? "takes" : "");
    if (on) stage.set(true);
    window.setTimeout(() => on && find("[data-viewer]")?.focus({ preventScroll: true }), 0);
  };
  const project = (
    <ProjectPane
      show={show}
      stage={stage}
      film={film}
      ctx={ctx}
      at={scene || (thread && threadShot(show, agent.tree, thread))}
      onShot={openShot}
      onRoute={(route) => (stage.keep(), onRoute(route))}
      onFirst={() => (stage.keep(), onRoute(threadRoute(id || "new")))}
      onPlay={(of) => (playNext(), onRoute({ view: "direct", episode: of, at: "cut", ...(id ? { thread: id } : {}) }))}
      onGrow={onGrow}
      onAsk={show.read_only ? undefined : (words) => (stage.narrow && stage.set(false), wish(show.path, id, words))}
    />
  );
  return (
    <ReviewPage
      stage={stage}
      className="olf-thread-page"
      still={taking ? stillOf(show, row?.shot, row?.take.id) : firstPicture(show)}
      shown={shown}
      bar={bare ? null : bar}
      data-testid="thread-page"
    >
      <p className="sr-only" role="status" data-testid="takes-said">
        {rows.length ? count : ""}
      </p>
      {!talk ? (
        <Split stage={stage} talk={start}>
          {shown ? project : null}
        </Split>
      ) : (
        <Marked
          agent={agent}
          show={show}
          home={id}
          stage={stage}
          viewing={shown}
          about={talk.about}
          list={thread ? [thread] : []}
          notes={talk.notes}
          cut={playing}
          sounds={sounds}
          view={one}
          clock={clock}
          place={`thread:${id}`}
          heading={talk.heading}
          intro={talk.said}
          head={<TalkHead agent={agent} show={show} talk={talk} stage={stage} shown={shown} takes={{ count: rows.length, on: taking && shown, toggle: () => toTakes(!(taking && shown)) }} />}
          foot={talk.foot}
          onGo={(note, at) => {
            const asset = taking && rows.find((other) => other.shot === shotOf(note.take));
            // Approved, a voice, or not in the panel now: its own place has it.
            if (!asset || (note.sound && show.takes[note.take]?.kind === "audio")) return stage.bring(), talk.go(note);
            stage.set(true);
            goTo(note.take, at);
            choose(asset, note.take);
          }}
        >
          {({ player, write }) =>
            taking && row && take ? (
              <StagePane
                stage={stage}
                back={bare ? null : <BackButton label="The project" onBack={() => toTakes(false)} />}
                named={bare}
                eyebrow={`${talk.heading(row.shot)} · ${takeName(take.id)}`}
                title={shotTitle(show, row.shot)}
                label="Unapproved takes"
                closes
                line={<StateText state={take.id === row.take.id ? row.state : take.status === "approved" ? "approved" : "unapproved"}>{take.id === row.take.id ? row.words : "Older take"}{take.stale ? " · Stale" : ""}</StateText>}
                more={
                  <button type="button" className="ghost olf-small" onClick={() => openShot(row.shot)} data-testid="takes-open-shot">
                    Open shot
                  </button>
                }
              >
                <Player show={show} cut={one} clock={clock} captions={captions} label={`${talk.heading(row.shot)} · ${takeName(take.id)}`} names={(clip) => ({ n: shotNumber(episodeShots(episodeOf(show, clip.shot)), clip.shot).slice(5), words: `${talk.heading(clip.shot)} · ${shotTitle(show, clip.shot)}` })} {...player} between={<>{write}{list}</>} />
              </StagePane>
            ) : (
              project
            )
          }
        </Marked>
      )}
    </ReviewPage>
  );
}

/** One take of the list: its still, its shot and its state. Only the chosen one loads its video, in the viewer. */
function AssetRow({ show, asset, place, on, onPick }: { show: OlfShow; asset: ThreadAsset; place: string; on: boolean; onPick: () => void }): ReactNode {
  const still = stillOf(show, asset.shot, asset.take.id);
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
        {still ? <img src={still} alt="" loading="lazy" decoding="async" /> : <span className="olf-card-ph">No still</span>}
        <code>{takeName(asset.take.id)}</code>
      </span>
      <span className="olf-strip-meta">
        <b>{place}</b>
        <StateText state={asset.state}>{asset.words}</StateText>
      </span>
    </button>
  );
}
