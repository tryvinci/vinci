"use client";

import { type ReactNode, useEffect, useState } from "react";
import { type OlfCut, canPlan, type OlfNote, type OlfShow, type OlfTake, type OlfThread, type ShowRoute, cutTake, episodeOf, episodeShots, openNotes, reviewTakes, shotLabel, shotTitle, takeCut, takeName, threadFamily, threadShot } from "../lib/shows";
import { homeOf, isMovie, movieScenes, placed, sceneCall } from "../lib/shows-words";
import { type ThreadAsset, shotNumber, stillOf, threadAssets, threadPlace } from "../lib/shows-assets";
import { isCue, soundSpan } from "../lib/shows-sounds";
import { Marked, StateText, arrowFocus, useTake } from "./shows-direct";
import { PlanPane, planLine } from "./shows-plan";
import { Player } from "./shows-player";
import { BackButton, PanelHead, ReviewPage, StageBar, StagePane, playNext, useStage } from "./shows-review";
import type { Heard } from "./shows-sounds";
import { ThreadMenu, ThreadTitle, type Threads, byTouch, threadStand, useKeptFocus } from "./shows-threads";
import { DOCK_ICON, DockIcon } from "./ui/icons";

/**
 * A review thread on its own page (COREPRODUC-872): its conversation with room to read, and beside it a
 * panel of the videos that it touched and that wait for approval (COREPRODUC-874). The panel is where the
 * director watches and cites them; a shot is approved on its shot page. On a narrow page the panel is a
 * drawer at the top, closed at the start.
 *
 * The page of the thread that started the show has the plan of the show in the place of the videos
 * (COREPRODUC-1013, `shows-plan.tsx`).
 */

const OPEN_KEY = "vinci-shows-takes-open-v1"; // "0" once the person closed the viewer beside the words

const shotOf = (take: string) => take.slice(0, take.lastIndexOf("/"));

/** The words of the way back: the page that the person came from. A draft goes back to the list. */
function backWords(show: OlfShow, id: string, from?: ShowRoute): string {
  if (show.start === id) return "Your shows";
  if (from && from.view !== "direct") return "Back";
  if (!from?.at) return from?.scene ? sceneCall(show, from.scene) : movieScenes(show).length ? "All scenes" : "All shots";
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
export function ThreadPage({ agent, film, show, id, episode, cut, busy, from, copying, onCopy, onRoute, onPlace, onBack }: { agent: Threads; film: Heard; show: OlfShow; id: string; episode: string; cut: OlfCut | null; busy: Record<string, string>; from?: ShowRoute; copying: boolean; onCopy?: () => void; onRoute: (route: ShowRoute, replace?: boolean) => void; onPlace: (thread: string, episode: string) => void; onBack: () => void }) {
  const thread = agent.threads.find((row) => row.id === id);
  const planned = Boolean(thread?.start);
  const { rows, why } = thread && !planned ? threadAssets(show, agent.tree, thread, busy) : { rows: [], why: "" };
  // A thread about the whole show (COREPRODUC-1021): until it touches a shot, no word about takes is on its page.
  const whole = Boolean(thread && !planned && !rows.length && canPlan(show, agent.tree, thread));
  // The video on screen stays when the list changes; one that was approved gives its place to the first one.
  const [pick, setPick] = useState({ shot: "", take: "" });
  const row = rows.find((one) => one.shot === pick.shot) || rows[0];
  const choose = (one: ThreadAsset, take = one.take.id) => setPick({ shot: one.shot, take });
  if (row && row.shot !== pick.shot) choose(row);
  const take = row && (reviewTakes(show, row.shot).find((one) => one.id === pick.take) || row.take);
  const own = row?.episode || (thread && episodeOf(show, threadShot(show, agent.tree, thread) || "")?.id);
  const about = planned ? "" : own || thread?.episode || ""; // for the path in the top bar; the talk of a new show is about all of it
  useEffect(() => onPlace(id, about), [id, about]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each place
  const home = own || episode || show.episodes[0]?.id || ""; // a new show gets its first episode while this page is open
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
  const stage = useStage(OPEN_KEY);
  const shown = planned ? !stage.narrow || stage.open : Boolean(take) && stage.open;
  const ctx = { busy, notes: (shot: string) => openNotes(agent, shot) };
  const [renaming, setRenaming] = useState(false);
  const find = (selector: string) => stage.root.current?.querySelector<HTMLElement>(selector);
  /** The page's heading, ready for the focus: "Loading the note…" had it. */
  const heading = () => {
    const head = find("h1");
    if (head) head.tabIndex = -1;
    return head;
  };
  // A poll can take away what has the focus: a video that was approved, a message, the whole thread. Bug fixed (since this page,
  // each answer to a question on a phone, found in a review, 0 reports, COREPRODUC-1059): the field got the focus, and the keyboard came up.
  useKeptFocus(stage.root, (was) => (was.matches("h1") && heading()) || (was.closest('.olf-stage, [data-testid="takes-row"]') && (find("[data-viewer]") || find('[data-testid="takes-toggle"]'))) || (byTouch() ? heading() : find('[data-testid="composer-text"]')) || find('[data-testid="direct-back"]'));
  const episodes = show.episodes.length > 1 || isMovie(show);
  /** `Shot 03`, with its episode when the show has more than one; in a movie with its scene. */
  const place = (shot: string) => {
    const own = episodeOf(show, shot);
    return own ? placed(episodes ? homeOf(show, own.id, shot) : "", shotNumber(episodeShots(own), shot)) : shotLabel(shot);
  };
  const openShot = (shot: string) => onRoute({ view: "direct", episode: episodeOf(show, shot)?.id || episode, at: shot, thread: id });
  const family = new Set(threadFamily(agent.threads, agent.tree, thread ? [id] : []).map((one) => one.id));
  const count = `${rows.length} unapproved ${rows.length === 1 ? "take" : "takes"}`;
  const said = !thread || planned || whole ? "" : rows.length ? count : `No unapproved takes. ${why}`;
  const list = (
    <div className="olf-direct-takes" role="listbox" aria-label="Unapproved takes of this thread" aria-orientation="horizontal" onKeyDown={(event) => arrowFocus(event, '[role="option"]')} data-testid="takes-list">
      {rows.map((asset) => (
        <AssetRow key={asset.shot} show={show} asset={asset} place={place(asset.shot)} on={asset === row} onPick={() => choose(asset)} />
      ))}
    </div>
  );
  const back = <BackButton label={backWords(show, id, from)} onBack={onBack} />;
  const stand = thread && threadStand(thread, agent);
  const bar = planned ? (
    <StageBar back={back} still={firstPicture(show)} title={show.title} line={planLine(show, ctx)} label={`Plan: ${show.title}`} open={shown} onToggle={() => stage.set(!shown)} />
  ) : thread && !whole ? (
    <StageBar
      back={back}
      still={stillOf(show, row?.shot, row?.take.id)}
      title={row ? `${place(row.shot)} · ${shotTitle(show, row.shot)}` : "No unapproved takes"}
      line={row ? `${count}${row.words ? ` · ${row.words}` : ""}` : why}
      count={rows.length}
      open={shown}
      off={!rows.length}
      onToggle={() => stage.set(!shown)}
    />
  ) : null;
  return (
    <ReviewPage
      stage={stage}
      className="olf-thread-page"
      still={planned ? firstPicture(show) : stillOf(show, row?.shot || (thread && threadShot(show, agent.tree, thread)), row?.take.id)}
      shown={shown}
      bar={bar}
      data-thread={thread && id}
      data-settled={thread?.settled_at ? "1" : undefined}
      data-testid="thread-page"
    >
      <p className="sr-only" role="status" data-testid="takes-said">
        {said}
      </p>
      {thread && agent.read ? null : (
        <PanelHead back={back} title={agent.on && !agent.read ? "Loading the note…" : "Note"} place="" />
      )}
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
          stage={stage}
          viewing={shown}
          about={thread ? threadPlace(show, agent.tree, thread, true) : ""}
          list={thread ? [thread] : []}
          notes={agent.notes.filter((note) => family.has(note.thread))}
          cut={playing}
          sounds={sounds}
          view={one}
          clock={clock}
          place={`thread:${id}`}
          heading={place}
          head={
            thread && stand ? (
              <PanelHead
                back={shown || (stage.narrow && !whole) ? null : back}
                title={<ThreadTitle thread={thread} threads={agent} renaming={renaming} onDone={() => setRenaming(false)} />}
                state={<span className="olf-stand" data-tone={stand.tone} data-testid="thread-state">{stand.words}</span>}
                place={whole && !thread.entry ? "The whole show" : threadPlace(show, agent.tree, thread)}
              >
                {stage.narrow || planned || whole ? null : rows.length ? (
                  <button type="button" className="ghost olf-small olf-takes-btn" aria-label={count} title={count} aria-expanded={shown} onClick={() => stage.set(!shown)} data-testid="takes-toggle">
                    <DockIcon d={DOCK_ICON.film} />
                    <span className="olf-activity-count">{rows.length}</span>
                  </button>
                ) : (
                  <span className="muted olf-small-text olf-takes-why" data-testid="takes-why">{why}</span>
                )}
                <ThreadMenu thread={thread} threads={agent} readOnly={Boolean(show.read_only)} onRename={() => setRenaming(true)} />
              </PanelHead>
            ) : null
          }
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
            // Approved, or a voice that the viewer cannot play now (its cut is not open): its own page has it.
            if (!asset || (note.sound && show.takes[note.take]?.kind === "audio")) return openShot(shot);
            stage.set(true);
            goTo(note.take, at);
            choose(asset, note.take);
          }}
        >
          {({ player, write }) =>
            planned ? (
              <PlanPane show={show} stage={stage} back={back} ctx={ctx} onShot={(shot) => onRoute({ view: "direct", episode: episodeOf(show, shot)?.id || episode, at: shot })} onPlay={(film) => (playNext(), onRoute({ view: "direct", episode: film, at: "cut" }))} />
            ) : shown && row && take ? (
              <StagePane
                stage={stage}
                back={back}
                eyebrow={`${place(row.shot)} · ${takeName(take.id)}`}
                title={shotTitle(show, row.shot)}
                label="Unapproved takes"
                closes
                more={
                  <>
                    <StateText state={take.id === row.take.id ? row.state : take.status === "approved" ? "approved" : "unapproved"}>{take.id === row.take.id ? row.words : "Older take"}{take.stale ? " · Stale" : ""}</StateText>
                    <button type="button" className="ghost olf-small" onClick={() => openShot(row.shot)} data-testid="takes-open-shot">
                      Open shot page
                    </button>
                  </>
                }
              >
                <Player show={show} cut={one} clock={clock} captions={captions} label={`${place(row.shot)} · ${takeName(take.id)}`} names={(clip) => ({ n: shotNumber(episodeShots(episodeOf(show, clip.shot)), clip.shot).slice(5), words: `${place(clip.shot)} · ${shotTitle(show, clip.shot)}` })} {...player} between={<>{write}{list}</>} />
              </StagePane>
            ) : null
          }
        </Marked>
      ) : null}
    </ReviewPage>
  );
}

/** The picture that stands for a plan: the first shot that has one, else "". */
const firstPicture = (show: OlfShow): string => show.episodes.flatMap(episodeShots).map((id) => stillOf(show, id)).find(Boolean) || "";

/** One video of the list: its still, its shot and its state. Only the chosen one loads its video, in the viewer. */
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
