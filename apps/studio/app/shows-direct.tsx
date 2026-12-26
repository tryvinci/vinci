"use client";

import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { firstFrameSrc } from "../lib/asset-urls";
import {
  REVIEW_LABELS,
  NUDGE,
  type OlfClip,
  type OlfCut,
  type OlfDraftCite,
  type OlfEntryProposal,
  type OlfEpisode,
  type OlfGrade,
  type OlfGradeProposal,
  type OlfNote,
  type OlfTakeProposal,
  type OlfShow,
  type OlfThread,
  type OlfTake,
  type ReviewState,
  type ShowRoute,
  busyText,
  clipAt,
  clipStart,
  clockText,
  cutTake,
  durationSeconds,
  draftStart,
  entryName,
  episodeOf,
  episodeShots,
  fileUrl,
  filmKeyframe,
  findEntry,
  framingShort,
  gridBatches,
  mediaMissing,
  neighbors,
  noteCovers,
  noteSpan,
  noteStart,
  rangeAt,
  rangeParts,
  readyJobs,
  reviewState,
  reviewTakes,
  sheetsOf,
  shotLabel,
  shotTitle,
  takeCut,
  takeName,
  threadShot,
  threadsAbove,
} from "../lib/shows";
import { shotDecision, shotNumber, shotSetting, stillOf } from "../lib/shows-assets";
import { proposedClip } from "../lib/shows-grade";
import { titleOf } from "../lib/shows-markdown";
import { groupOf, seasonShort, shotTone } from "../lib/shows-grids";
import { AddCard, type Adding, BatchButtons, type Batches, LOCKED, type RunBatch } from "./shows-add";
import { GridCard } from "./shows-grids";
import { type OlfSound, citedSound, inCut, soundName, soundAt, soundPlace, soundRef, soundSpan, takeCaptions, takeSounds } from "../lib/shows-sounds";
import { toldCut } from "../lib/shows-recast";
import { type TakePair, inPlace, pageThreads, takeClip } from "../lib/shows-take";
import { GradeLine, GradePanel, type Grading, useGradeFilter, useGrading } from "./shows-grade";
import { type Area, BoxEdit, MarkLayer, type Picked, shownNote } from "./shows-marks";
import { CutPending, StalePill, focusHeading } from "./shows-parts";
import { ProposalCard } from "./shows-proposal";
import { RecastCard } from "./shows-recast-proposal";
import { CompareLine, TakeCard } from "./shows-take-proposal";
import { type Clock, type PictureMenu, Player, ownKeys, pictureOf, stopOnLeave, useClock } from "./shows-player";
import { BackButton, PanelHead, ReviewPage, type Stage, StageBar, StagePane, useStage } from "./shows-review";
import { ThreadPage } from "./shows-thread-page";
import { type Heard, SoundMenu, type SoundNumber, useCutSounds, useSoundTrack, useSounds } from "./shows-sounds";
import { ComposerBox, More, ThreadPanel, type Threads, useDraft, useThreads } from "./shows-threads";
import { useVoice } from "./shows-voice";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { type Place, ViewDesk, justMoved, useAgentView, useOnScreen } from "./shows-view";

/**
 * The director view (COREPRODUC-850, switch `directOn`), the one view of an episode since the Storyboard and
 * Shots are gone (COREPRODUC-971): its shots at a glance, one shot with its takes, and the full cut, all in the
 * one viewer. It reads, approves, changes the color of a clip, adds shots and runs the two batches. One render,
 * the trims and the 3D stage stay in the editor: **Open editor** in the ⋯ of a shot or the cut opens it at the
 * same place.
 */

/**
 * Arrow keys move the focus over a list or grid of buttons: ← → one item, ↑ ↓ one row (the items
 * on the first item's line make a row), Home and End the ends. Other keys pass.
 */
export function arrowFocus(event: KeyboardEvent<HTMLElement>, selector: string) {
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
export function StateText({ state, children, testId }: { state: ReviewState; children: ReactNode; testId?: string }) {
  return (
    <span className={`olf-direct-state ${STATE_PILL[state]}`} data-testid={testId}>
      {children}
    </span>
  );
}

/** Ms after a shot opens in which Enter approves nothing: a second Enter from the grid is not a decision. */
const ARM_MS = 400;

/** A proposed color to show in the viewer of a page (`at`). One in another episode's cut waits here: that page is a new one. */
type Want = { proposal: OlfGradeProposal; at: string };
let arriving: Want | null = null;
/** Two takes to compare on the page of a shot in another episode, or from a thread's own page: they wait here as `arriving` does. */
let arrivingPair: TakePair | null = null;

export function DirectView({
  show,
  episode,
  at,
  going,
  from,
  cut,
  cutError,
  busy,
  pending,
  failed,
  copying,
  onRoute,
  onLost,
  onApprove,
  onWithdraw,
  onDismiss,
  onReload,
  onRetryCut,
  onRefresh,
  onGrade,
  onTake,
  onCopy,
  batches,
  locked,
  onBatch,
  onAdd,
}: {
  show: OlfShow;
  episode: OlfEpisode;
  /** "" for the grid, "cut" for the full cut, "thread" for a thread's own page, or a shot ID. */
  at: string;
  /** The route itself: a new one with a `thread` opens that thread, on this page or on the one that has it. */
  going: Extract<ShowRoute, { view: "direct" }>;
  /** The page of this show that the person came from to a thread's own page. */
  from?: ShowRoute;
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
  /** `replace`: in place of this page in the history. */
  onRoute: (route: ShowRoute, replace?: boolean) => void;
  /** The thread that the route names is on no page: why. */
  onLost: (text: string) => void;
  /** Approve the take and choose it for its shot; never sets a take back to draft. */
  onApprove: (take: OlfTake) => void;
  /** Set the approved take back to draft, as the editor's toggle does. */
  onWithdraw: (take: OlfTake) => void;
  /** Close the decision slot's alert. */
  onDismiss: () => void;
  /** Load the show again after an approval whose reload failed; unset when no reload failed. */
  onReload?: () => void;
  onRetryCut: () => void;
  /** Load the show again in place: an agent marked a take that this page does not have. */
  onRefresh: () => Promise<boolean>;
  /** Save one clip's color; "" or why it failed (`useGrading`). */
  onGrade: (index: number, grade: OlfGrade | null) => Promise<string>;
  /** Put another take of its shot in one clip; "" or why not. */
  onTake: (index: number, take: string) => Promise<string>;
  /** Make a copy of a host's read-only sample (approval needs a copy). */
  onCopy?: () => void;
  /** The dry runs of the episode's two batches; null while they load, and on a shot or the cut. */
  batches: Batches | null;
  /** The show has errors: nothing is added or rendered. */
  locked: boolean;
  onBatch: RunBatch;
  /** Ask for a new shot, or for a script's shot list; unset on a read-only show. */
  onAdd?: (what: Adding) => void;
}) {
  const ids = episodeShots(episode);
  const threads = useThreads(show, onRefresh, (to, thread) => {
    const home = episodeOf(show, to)?.id || episode.id;
    if (to === "thread") onRoute({ view: "direct", episode: home, at: to, thread });
    else open({ episode: home, at: to });
  });
  const back = () => onRoute(from || { view: "direct", episode: episode.id, at: "" }); // from a thread's own page
  const [wanted, setWanted] = useState(""); // the thread of the route, until its page is known
  useEffect(() => setWanted(going.thread || ""), [going]);
  useEffect(() => {
    if (!wanted || at === "thread" || !agent.read || (at === "cut" && !cut && !cutError)) return;
    setWanted("");
    const thread = agent.threads.find((row) => row.id === wanted);
    if (!thread) return onLost("That note was deleted.");
    const cites = [thread, ...threadsAbove(agent.tree, wanted)].flatMap((row) => row.messages.flatMap((one) => one.cites));
    const here = at === "cut" ? cites.some((cite) => inCut(cut, cite)) : cites.some((cite) => cite.shot === at);
    const shot = threadShot(show, agent.tree, thread);
    if (here || shot === at) return agent.goTo(wanted);
    // One that names no shot of the show has a page of its own (COREPRODUC-872).
    onRoute({ view: "direct", episode: (shot && episodeOf(show, shot)?.id) || episode.id, at: shot || "thread", thread: wanted }, true);
  });
  // To the editor: its page has no focus target of its own, so its heading takes the focus.
  const leave = (route: ShowRoute) => {
    onRoute(route);
    window.setTimeout(() => (document.activeElement === document.body || !document.activeElement) && focusHeading(document.querySelector<HTMLElement>(".shows-main")), 0);
  };
  // Each color that is saved here reads the threads again, so a proposal's card says at once if it is in the film.
  const onColor = async (index: number, grade: OlfGrade | null) => {
    const failed = await onGrade(index, grade);
    await threads.reload();
    return failed;
  };
  const film = useCutSounds(show, at ? cut : null); // the grid has no viewer, so it asks for no sound
  const grading = useGrading(cut, onColor, (clip) => shotNumber(ids, clip.shot));
  /** A place in words: `Shot 03 · v2 at 0:01.5`, with its episode when that is another one. */
  const nameOf = ({ episode: home, at: page, take, time, thread }: Place) => {
    const row = threads.threads.find((one) => one.id === thread);
    if (thread) return row ? `the note “${titleOf(row)}”` : "a note";
    const own = show.episodes.find((one) => one.id === home);
    const all = own ? episodeShots(own) : [];
    const words = !page ? "all shots" : page === "cut" ? "the full cut" : all.includes(page) ? shotNumber(all, page) : shotLabel(page);
    return `${home === episode.id ? "" : `${home.toUpperCase()} · `}${words}${take ? ` · ${takeName(take)}` : ""}${time === undefined ? "" : ` at ${clockText(time)}`}`;
  };
  const { open, desk, line } = useAgentView({
    show,
    here: { episode: episode.id, at, ...(at === "thread" ? { thread: going.thread } : {}) },
    route: (place) => onRoute({ view: "direct", episode: place.episode, at: place.at }),
    toThread: threads.goTo,
    busy: grading.dirty || grading.saving ? "changes a color" : "",
    name: nameOf,
    onRefresh,
  });
  const go = (next: string) => open({ episode: episode.id, at: next });
  // Another tab or an agent changed the cut: the state of a proposal says so, and the picture follows it.
  const seen = threads.threads.flatMap((thread) => thread.messages.flatMap(({ proposal }) => {
    const revision = proposal && toldCut(proposal, episode.id);
    return revision === undefined ? [] : [{ state: proposal?.state, revision }];
  }));
  const told = seen.map((one) => `${one.state} ${one.revision}`).join(", ");
  useEffect(() => {
    if (cut && told && seen.find((one) => one.revision)?.revision !== cut.revision) onRetryCut();
  }, [told]); // eslint-disable-line react-hooks/exhaustive-deps -- only news from the threads loads the cut
  const [want, setWant] = useState(() => arriving);
  useEffect(() => void (arriving = null), []);
  const aim = want?.at === at ? proposedClip(show, cut, want.proposal) : undefined; // the page goes to this clip
  useEffect(() => {
    if (!want || want.at !== at || !cut) return;
    if (aim) grading.open(aim, want.proposal.grade);
    else console.warn("[shows] the clip of a proposed color is not in the cut any more", want.proposal.clip);
    setWant(null);
  }, [want, at, cut]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each preview
  /** Show a proposed color: on this page when it plays that clip (a shot plays the first clip of a take), else in the full cut. */
  const preview = (proposal: OlfGradeProposal) => {
    const clip = proposedClip(show, cut, proposal);
    const here = at === "cut" || (clip?.shot === at && cut?.clips.find((row) => row.take === clip.take) === clip);
    const next: Want = { proposal, at: here ? at : "cut" };
    console.info("[shows] proposed color preview", { episode: proposal.episode, clip: proposal.clip, at: next.at });
    const stays = proposal.episode === episode.id && at !== "thread"; // else that page is a new one
    if (stays) setWant(next);
    else arriving = next;
    if (!stays || !here) open({ episode: proposal.episode, at: "cut" });
  };
  const [pair, setPair] = useState(() => arrivingPair); // the two takes that the director compares, on the page of their shot
  useEffect(() => void (arrivingPair = null), []);
  useEffect(() => setPair((old) => (old?.shot === at ? old : null)), [at]);
  /** The card of a proposed take, in its thread. */
  const takeCard = (proposal: OlfTakeProposal, id: string, thread: string) => {
    const { take } = proposal.clip;
    const shot = take.slice(0, take.lastIndexOf("/"));
    return (
      <TakeCard
        proposal={proposal}
        thread={thread}
        id={id}
        place={placeOf(proposal)}
        away={proposal.episode !== episode.id}
        show={show}
        clip={takeClip(cut, proposal)}
        copying={copying}
        onCopy={onCopy}
        onUse={async (index, next) => {
          const why = await onTake(index, next);
          await threads.reload(); // the card says at once that it is in the film
          return why;
        }}
        onCompare={() => {
          const made = proposal.new_take || take;
          console.info("[shows] comparing two takes", { old: take, made });
          const next = { shot, index: proposal.at?.clip ?? proposal.clip.index, old: take, made, shown: made };
          if (at === "thread") arrivingPair = next;
          else setPair(next);
          if (at !== shot) go(shot);
        }}
        onGo={() => threads.goTo(thread, shot)}
        onEditor={() => leave({ view: "cut", episode: episode.id })}
        onReload={threads.reload}
      />
    );
  };
  /** The card of a changed bible entry, in its thread. */
  const recastCard = (proposal: OlfEntryProposal, id: string, thread: string) => (
    <RecastCard
      proposal={proposal}
      thread={thread}
      id={id}
      show={show}
      copying={copying}
      onCopy={onCopy}
      onCompare={({ shot, clip, old, made }) => {
        if (!old || !made) return;
        console.info("[shows] comparing two takes", { old, made });
        const next = { shot, index: clip, old, made, shown: made };
        if (at !== "thread" && episodeOf(show, shot)?.id === episode.id) setPair(next);
        else arrivingPair = next;
        if (at !== shot) threads.goTo(thread, shot);
      }}
      onEditor={(home) => leave({ view: "cut", episode: home })}
      onReload={threads.reload}
    />
  );
  const placeOf = ({ episode: home, clip }: OlfGradeProposal | OlfTakeProposal) => nameOf({ episode: home, at: clip.take.slice(0, clip.take.lastIndexOf("/")) });
  const agent: Threads = {
    ...threads,
    below: ({ id, proposal }, thread) =>
      proposal?.kind === "take" ? takeCard(proposal, id, thread) : proposal?.kind === "entry" ? recastCard(proposal, id, thread) : proposal ? <ProposalCard proposal={proposal} place={placeOf(proposal)} away={proposal.episode !== episode.id} show={show} cut={cut} grading={grading} copying={copying} onCopy={onCopy} onPreview={() => preview(proposal)} /> : null,
  };
  // An unsaved color ends with its page, unless the next one plays that clip too: the full cut, or the clip's shot
  // (which plays the first clip of a take).
  const first = cut?.clips.find((clip) => clip.take === grading.clip?.take);
  const lost = grading.opened && (!at || (at !== "cut" && (grading.shot !== at || first?.index !== grading.clip?.index)));
  const drop = grading.close;
  useEffect(() => {
    if (lost) drop(false);
  }, [lost, drop]);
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
    const target = step ? step : at === "thread" ? null : at ? find("[data-viewer]") || find('[data-testid="takes-toggle"]') : from === "cut" ? find('[data-testid="direct-play-cut"]') : from ? find(`[data-testid="direct-card"][data-shot="${from}"]`) : null;
    if (target) target.focus({ preventScroll: false });
    else focusHeading(root.current);
  }, [at, viewerUp]);
  const rows = ids.map((id) => ({ id, ...shotDecision(show, id, cut, Boolean(busy[id])), working: busy[id] || "", inCut: cutTake(cut, id) }));
  const season = groupOf(show, { episode: episode.id })?.season || null;
  const noted = (id: string) => agent.notes.filter((note) => note.shot === id && !note.hidden && !note.settled).length;
  // The line of the episode: one step for each shot, as long as the shot; each card marks its own.
  const steps = rows.map((row) => ({ id: row.id, tone: shotTone(show, row.id, { busy, notes: noted }), weight: durationSeconds(show.shots[row.id]?.duration) || 1 }));
  const waiting = steps.filter((step) => step.tone === "decide").length; // as the card of the episode counts them (`tally`)
  const offers = batches && gridBatches(show, batches);
  const jobs = [offers?.stale, offers?.animate].some((batch) => readyJobs(batch).length > 0);
  return (
    <ViewDesk.Provider value={desk}>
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
        if (at === "thread") back();
        else go("");
      }}
    >
      {line}
      {at === "thread" ? (
        <ThreadPage agent={agent} film={film} show={show} id={going.thread || ""} episode={episode.id} cut={cut} busy={busy} from={from} copying={copying} onCopy={onCopy} onRoute={onRoute} onBack={back} />
      ) : at === "cut" ? (
        <DirectCut agent={agent} film={film} aim={aim} show={show} episode={episode} ids={ids} cut={grading.cut} grading={grading} copying={copying} onCopy={onCopy} error={cutError} onRetry={onRetryCut} onShot={go} onBack={() => go("")} onEditor={() => leave({ view: "cut", episode: episode.id })} />
      ) : at && show.shots[at] ? (
        <DirectShot
          key={at}
          agent={agent}
          film={film}
          aim={aim}
          pair={pair?.shot === at ? pair : null}
          onPair={setPair}
          show={show}
          episode={episode}
          id={at}
          ids={ids}
          cut={grading.cut}
          grading={grading}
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
          onEntry={(entry) => leave({ view: "bible", entry })}
          onApprove={onApprove}
          onWithdraw={onWithdraw}
          onDismiss={onDismiss}
          onReload={onReload}
          onCopy={onCopy}
        />
      ) : (
        <>
          <header className="olf-head">
            <div>
              <h1>{episode.title || "Episode"}</h1>
              <p className="muted">
                {/* The place, as the prototype's title row: `S1 E01 · 12 shots …`. */}
                {`${season ? `${seasonShort(season)} ` : ""}${episode.id.toUpperCase()} · `}
                <span data-testid="direct-summary">
                  {ids.length ? (
                    <>
                      {ids.length} {ids.length === 1 ? "shot" : "shots"}
                      {cut ? ` · ${cut.clips.length} in the cut` : cutError ? " · the cut did not load" : ""} ·{" "}
                      {waiting ? `${waiting} to decide` : "Nothing to decide"}
                    </>
                  ) : (
                    "No shots yet"
                  )}
                </span>
              </p>
            </div>
            {ids.length ? (
              <div className="olf-head-actions">
                {jobs && onAdd ? (
                  // Only while there is something to render: approved keyframes with no video, or stale takes.
                  <div className="olf-direct-todo" data-testid="batch-actions">
                    <BatchButtons batches={offers} off={locked || Object.keys(busy).length > 0} quiet onBatch={onBatch} />
                  </div>
                ) : null}
                {/* A fixed width, so the button does not grow when the cut's length arrives. */}
                <button type="button" className="ghost olf-play-cut" onClick={() => (cut && !cut.clips.length ? leave({ view: "cut", episode: episode.id }) : go("cut"))} data-testid="direct-play-cut">
                  <DockIcon d={DOCK_ICON.start} />
                  {cut && !cut.clips.length ? "Build the cut" : "Play cut"}
                  {cut?.clips.length ? <span className="muted">{clockText(cut.duration)}</span> : null}
                </button>
              </div>
            ) : null}
          </header>
          {!ids.length && onAdd ? (
            <div className="olf-direct-todo" data-testid="direct-no-shots">
              <p className="muted">Paste a script to make its shots, or add one by hand.</p>
              <button type="button" className="run" disabled={locked} title={locked ? LOCKED : undefined} onClick={() => onAdd("script")} data-testid="script-open">
                Shot list from script
              </button>
            </div>
          ) : null}
          <div className="olf-ggrid olf-direct-grid" role="group" aria-label="Shots" onKeyDown={(event) => arrowFocus(event, ".olf-gcard")} data-testid="direct-grid">
            {rows.map((row) => (
              <ShotCard key={row.id} show={show} id={row.id} label={shotNumber(ids, row.id)} state={row.state} words={row.words} take={row.take} working={row.working} cut={cut} inCut={row.inCut} notes={noted(row.id)} steps={steps} onOpen={() => go(row.id)} />
            ))}
            {onAdd ? <AddCard label="Add shot" off={locked ? LOCKED : ""} onAdd={() => onAdd("shot")} testId="add-shot" /> : null}
          </div>
        </>
      )}
    </section>
    </ViewDesk.Provider>
  );
}

/**
 * One shot of the grid, on the one card of every level: its still (or a placeholder), its name
 * (`shotTitle`), one line of facts, and its place in the line of the episode. As in the prototype the
 * picture stays clean: a dot for a take in work or an open note, and the words are in the facts. An
 * approved shot asks for nothing, so its line is only `Shot 01`. The description and the file ID are in its
 * accessible description and on the shot page.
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
  steps,
  onOpen,
}: {
  show: OlfShow;
  id: string;
  label: string;
  state: ReviewState;
  /** The state's words, from `shotDecision` (the shot's page says the same). */
  words: string;
  take?: OlfTake;
  /** The kind of a render that runs for the shot, else "". */
  working: string;
  cut: OlfCut | null;
  inCut?: string;
  /** Notes on the take that the card's state is about. */
  notes: number;
  /** The line of the episode; the card marks its own step. */
  steps: Parameters<typeof GridCard>[0]["steps"];
  onOpen: () => void;
}) {
  const shot = show.shots[id];
  const still = filmKeyframe(show, id);
  const { filter, defs } = useGradeFilter(cut?.clips.find((clip) => clip.shot === id)?.matrix);
  const outside = Boolean(cut?.clips.length) && !inCut; // an empty cut leaves no shot out
  const noted = notes ? `${notes} ${notes === 1 ? "note" : "notes"}` : "";
  const missing = Boolean(still?.file && mediaMissing(show, still)) || Boolean(still && !still.file);
  // A shot staged in 3D shows its layout until it has a keyframe; a new layout has another hash in its URL.
  const layout = !still && shot.storyboard ? `${fileUrl(show.path, shot.storyboard)}&v=${String(shot.control?.storyboard || "").slice(6, 18)}` : "";
  const name = shotTitle(show, id);
  const plain = words === REVIEW_LABELS.approved;
  const rest = [outside ? "Not in the cut" : "", noted, take?.stale ? "Stale" : "", missing ? "Missing still" : ""].filter(Boolean);
  return (
    <GridCard
      className={`olf-direct-card is-${working ? "working" : state}`}
      name={name}
      facts={
        <>
          {label}
          {plain ? null : (
            <>
              {" · "}
              <StateText state={state} testId="direct-state">
                {words}
              </StateText>
            </>
          )}
          {rest.length ? <span data-testid="direct-facts">{rest.map((one) => <span key={one} className={one === "Stale" ? undefined : "olf-gcard-rest"}>{` · ${one.replaceAll(" ", "\u00a0")}`}</span>)}</span> : null}
        </>
      }
      still={still?.file && !missing ? { src: fileUrl(show.path, still.file), filter, defs } : layout ? { src: layout } : null}
      placeholder={framingShort(shot.camera) || "No still yet"}
      steps={steps}
      mark={id}
      label={[label, name, words, ...rest].join(" · ")}
      describe={`${shot.error || shot.description || ""} ${shotLabel(id)}${take ? ` · ${takeName(take.id)}` : ""}`.trim()}
      dot={working ? "work" : notes ? "change" : ""}
      onOpen={onOpen}
      testId="direct-card"
      data={{ shot: id, state: working ? "working" : state }}
    />
  );
}

/** One action of a viewer page's ⋯ menu; `off` says why it does nothing now. */
type PageAction = { words: string; testId: string; run: () => void; off?: string; hint?: string };

/** The ⋯ menu in the head of a shot and of the full cut. An action that is off says why. */
function PageMenu({ label, actions }: { label: string; actions: (PageAction | false | undefined)[] }) {
  return (
    <More label={label} testId="viewer-more">
      {(close) =>
        actions.map((one) =>
          one ? (
            <button key={one.testId} type="button" role="menuitem" aria-disabled={Boolean(one.off)} onClick={() => one.off || (close(), one.run())} data-testid={one.testId}>
              <span>
                {one.words}
                {one.off ? <span className="olf-menu-why">{one.off}</span> : null}
              </span>
              {one.hint && !one.off ? <kbd>{one.hint}</kbd> : null}
            </button>
          ) : null,
        )
      }
    </More>
  );
}

/** Color and light of the clip on screen (COREPRODUC-905); nothing on a host that cannot grade clips. */
const gradeAction = (grading: Grading, clip: OlfClip | undefined, off: string): PageAction | false => Boolean(grading.cut && grading.on) && { words: "Color and light", testId: "grade-open", off, run: () => clip && grading.open(clip) };

/** How to cite on a viewer page, above its threads. */
const CiteHint = ({ space }: { space: boolean }) => (
  <p className="olf-hint" data-testid="cite-hint">
    <span className="olf-key-hint">Click the picture to pin a point. Right-click it to cite a frame or a range. Click a sound to cite it.{space ? " Hold Space on the picture to dictate." : ""}</span>
    <span className="olf-touch-only">Tap the picture to pin a point. Hold it to cite a frame or a range. Tap a sound to cite it.</span>
  </p>
);

/**
 * One shot: the viewer plays the take on screen, the strip under its controls picks another take of
 * the shot, and Approve in the ⋯ menu (or `Enter` on the stage) approves and chooses it. On a narrow page
 * the drawer covers ⋯, so it has its own Approve. A press while a write of
 * this shot runs does nothing; only **Withdraw approval** in the ⋯ menu sets an approved take back to
 * draft. A read-only sample offers Make a copy in place of Approve. The description of the shot and its
 * characters are behind **About this shot** in the same menu, as the prototype's page has none.
 */
function DirectShot({
  agent,
  film,
  aim,
  pair,
  onPair,
  show,
  episode,
  id,
  ids,
  cut,
  grading,
  working,
  pending,
  failed,
  copying,
  onShot,
  onBack,
  onEditor,
  onEntry,
  onApprove,
  onWithdraw,
  onDismiss,
  onReload,
  onCopy,
}: {
  agent: Threads;
  /** The sounds of the saved cut. */
  film: Heard;
  /** The clip of a proposed color that the viewer goes to now. */
  aim?: OlfClip;
  /** The two takes of a clip that the director compares (COREPRODUC-911), or null; a third take ends that. */
  pair: TakePair | null;
  onPair: (pair: TakePair | null) => void;
  show: OlfShow;
  episode: OlfEpisode;
  id: string;
  ids: string[];
  /** The saved cut, with the color preview. */
  cut: OlfCut | null;
  grading: Grading;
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
  /** Open the Bible page of a character or a location of the scene. */
  onEntry: (entry: string) => void;
  onApprove: (take: OlfTake) => void;
  /** Set the approved take back to draft, as the editor's toggle does. */
  onWithdraw: (take: OlfTake) => void;
  onDismiss: () => void;
  onReload?: () => void;
  onCopy?: () => void;
}) {
  const review = reviewTakes(show, id);
  const compared = pair ? [pair.made, pair.old].flatMap((take) => show.takes[take] || []) : []; // also a still of a shot with videos
  const takes = [...compared.filter((take) => !review.includes(take)), ...review];
  // The take the shot's state is about: the chosen one when a passed-over draft is only a note.
  const [shownId, setShownId] = useState(() => shotDecision(show, id, cut, working).take?.id || "");
  const shown = takes.find((take) => take.id === shownId) || takes[0];
  const { prev, next } = neighbors(episode, id);
  const scene = episode.scenes.find((row) => row.shots.includes(id));
  const inScene = [...(scene?.characters || []), scene?.location || ""].flatMap((entry) => findEntry(show, entry) || []);
  const label = shotNumber(ids, id);
  const choice = (take: OlfTake) => show.shots[id]?.select?.[take.kind] === takeName(take.id);
  const state = shotDecision(show, id, cut, working);
  // A newer draft reopened the shot (not a take in work): its chosen take is not done, the director can keep it (Keep v1).
  const done = shown ? shown.status === "approved" && choice(shown) && (working || state.state !== "unapproved") : false;
  const readOnly = Boolean(show.read_only);
  // A color belongs to a clip: the first one in the cut that plays the take on screen (`takeCut` plays the same one).
  const plays = cut?.clips.filter((clip) => clip.take === shown?.id) || [];
  const used = cutTake(cut, id);
  const noColor = !used ? "This shot is not in the cut" : !plays.length ? `The cut plays ${takeName(used)} of this shot` : plays[0].missing ? "This clip has no file" : "";
  const [told, setTold] = useState(false); // About this shot
  const { error: broken, description: info } = show.shots[id] || {};
  const stage = useStage();
  const viewing = !stage.narrow || stage.open;
  const shell = stage.root;
  // A color to see, two takes to compare: the drawer of a narrow page opens for them.
  const wanted = Boolean(aim || pair || grading.opened);
  useEffect(() => {
    if (wanted && stage.narrow) stage.set(true);
  }, [wanted, stage.narrow]); // eslint-disable-line react-hooks/exhaustive-deps -- when it is asked for, not at each change
  const pickTake = (take: string) => {
    if (take !== shown?.id) grading.close(false); // an unsaved color stays with no other take
    if (pair && take !== pair.old && take !== pair.made) onPair(null);
    setShownId(take);
  };
  useEffect(() => {
    if (!pair) return;
    pickTake(pair.shown);
  }, [pair]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each press
  // The clip gets another take: the viewer goes on to show what the film plays, if it did so before.
  const played = useRef(used);
  useEffect(() => {
    if (!used || used === played.current) return;
    if (shown?.id === played.current) pickTake(used);
    played.current = used;
  }, [used]); // eslint-disable-line react-hooks/exhaustive-deps -- only a change of the cut
  useEffect(() => {
    if (aim) setShownId(aim.take);
  }, [aim]);
  const lost = Boolean(shown && mediaMissing(show, shown)); // nobody can see it, so nobody approves it
  const off = !shown ? "This shot has no take yet." : working ? "A take of this shot is in work." : lost ? "This take has no file. Re-render it in the editor." : readOnly ? "This sample is read-only." : "";
  const opened = useRef(0);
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
    if (!shown || !viewing || done || pending || off || justMoved()) return; // one write per shot at a time; an approved take stays approved
    console.info("[shows] direct approve", { take: shown.id });
    onApprove(shown);
  };
  const verb = !shown || shown.status !== "approved" ? "Approve" : `${choice(shown) ? "Keep" : "Use"} ${takeName(shown.id)}`;
  // What an approval says is in the viewer's control row, so it is on screen without a scroll. `aria-disabled`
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
      <span className="sr-only" role="status" data-testid="direct-done">
        {done && !lost ? `✓ Approved ${takeName(shown.id)}` : ""}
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
      ) : done || lost || stale ? null : !stage.narrow ? (
        pending ? <span className="muted olf-small-text">Approving…</span> : null
      ) : (
        <button
          type="button"
          className="run"
          aria-disabled={Boolean(pending || off)}
          title={off || "Approve this take and use it for the shot (Enter)"}
          onClick={approve}
          data-testid="direct-approve"
        >
          {pending ? "Approving…" : verb === "Approve" ? `Approve ${label}` : verb}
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
              onClick={() => pickTake(take.id)}
              onFocus={() => pickTake(take.id)} // the selection follows the focus
              data-testid="direct-take"
              data-take={take.id}
            >
              <span className="olf-strip-media">
                {/* Each take shows its own frame, so v1 and v2 look different. */}
                {file && take.kind === "video" ? (
                  <video ref={stopOnLeave} src={firstFrameSrc(file)} muted playsInline preload="metadata" />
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
  const place = `${episode.id.toUpperCase()} · ${label}`;
  const title = shotTitle(show, id) || label;
  const names = (clip: OlfClip) => ({ n: shotNumber(ids, clip.shot).slice(5), words: `${shotNumber(ids, clip.shot)} · ${shotTitle(show, clip.shot)}` });
  const back = <BackButton label="All shots" onBack={onBack} />;
  const step = (to: string, via: string) => {
    stage.keep();
    onShot(to, via);
  };
  return (
    <ReviewPage
      stage={stage}
      className="olf-direct-shot"
      still={stillOf(show, id, shown?.id)}
      shown={viewing}
      bar={<StageBar back={back} still={stillOf(show, id, shown?.id)} title={`${label} · ${title}`} line={`${shown ? `${takeName(shown.id)} · ` : ""}${place}`} open={viewing} onToggle={() => stage.set(!viewing)} />}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !ownKeys(event)) return;
        event.preventDefault();
        // A held key, or an Enter right after the shot opened (a second press from the grid), decides nothing.
        if (event.repeat || performance.now() - opened.current < ARM_MS) return console.info("[shows] direct Enter ignored", { repeat: event.repeat });
        approve();
      }}
    >
      <TakeViewer
        agent={agent}
        film={film}
        show={show}
        shot={id}
        take={shown}
        takes={takes}
        onTake={pickTake}
        pair={pair}
        cut={cut}
        label={shown ? `${label} · ${takeName(shown.id)}` : label}
        names={names}
        stage={stage}
        onEditor={onEditor}
        pane={(player) => (
          <StagePane
            stage={stage}
            back={back}
            eyebrow={shotSetting(show, id)}
            title={title}
            label="Viewer"
            more={
              <span className="olf-direct-steps">
                <button type="button" className="olf-x" disabled={!prev} onClick={() => prev && step(prev, "prev")} aria-label="Previous shot" data-testid="direct-prev">
                  ‹
                </button>
                <button type="button" className="olf-x" disabled={!next} onClick={() => next && step(next, "next")} aria-label="Next shot" data-testid="direct-next">
                  ›
                </button>
              </span>
            }
          >
            {player}
          </StagePane>
        )}
        head={
          <PanelHead
            title={title}
            state={
              <span title={state.words.endsWith("cut unchanged") ? `The cut still plays ${takeName(cutTake(cut, id) || "")}. Change it in the Cut editor.` : undefined}>
                <StateText state={state.state} testId="direct-shot-state">
                  {state.words}
                </StateText>
              </span>
            }
            place={place}
          >
            <PageMenu
              label="Shot actions"
              actions={[
                shown && !readOnly && { words: verb, testId: "direct-approve-menu", hint: "Enter", off: off || (viewing ? "" : "Open the picture above first") || (pending ? "An approval of this shot is being saved" : done ? `${takeName(shown.id)} is approved` : ""), run: approve },
                gradeAction(grading, plays[0], noColor),
                shown && !readOnly && { words: "Withdraw approval", testId: "direct-withdraw", off: pending ? "An approval of this shot is being saved" : shown.status === "approved" ? "" : `${takeName(shown.id)} is not approved`, run: () => onWithdraw(shown) },
                Boolean(info || inScene.length) && { words: told ? "Hide the description" : "About this shot", testId: "direct-about", run: () => setTold(!told) },
                { words: "Open editor", testId: "direct-editor", run: onEditor },
              ]}
            />
          </PanelHead>
        }
        intro={
          <>
            {broken ? <p className="olf-error" data-testid="direct-shot-error">{broken}</p> : null}
            {told && info ? <p className="olf-direct-desc" data-testid="direct-desc">{info}</p> : null}
            {told && inScene.length ? (
              // The characters and the location of the shot's scene, in the Bible; the browser's Back returns here (COREPRODUC-878).
              <nav className="olf-direct-scene" aria-label="In this scene" data-testid="direct-scene">
                {inScene.map((entry) => (
                  <button key={entry.id} type="button" className="olf-link" onClick={() => onEntry(entry.id)} title={sheetsOf(entry).length ? "Open the character sheet" : "Open in the Bible"}>
                    {entryName(entry)}
                  </button>
                ))}
              </nav>
            ) : null}
          </>
        }
        actions={decide}
        between={
          <>
            <GradeLine grading={grading} shot={id} />
            {pair && shown ? <CompareLine pair={pair} shown={shown.id} inFilm={used} onShow={pickTake} onClose={() => (onPair(null), shell.current?.querySelector<HTMLElement>("[data-viewer]")?.focus({ preventScroll: true }))} /> : null}
            {strip}
          </>
        }
        side={
          grading.opened ? (
            <GradePanel
              grading={grading}
              name={`${label}${grading.clip ? ` · clip ${grading.clip.index + 1} of ${cut?.clips.length}` : ""}`}
              note={plays.length > 1 ? `This take plays ${plays.length} times in the cut. This changes the first one.` : undefined}
              away={Boolean(grading.clip && grading.clip.take !== shown?.id)}
              onShow={() => grading.clip && setShownId(grading.clip.take)}
              readOnly={readOnly}
              copying={copying}
              onCopy={onCopy}
            />
          ) : null
        }
      />
    </ReviewPage>
  );
}

/** No take: what a thread's page plays when none waits. */
const NO_CUT: OlfCut = { episode: "", file: "", format: { resolution: "1920x1080", fps: 24 }, clips: [], duration: 0, stale: 0, missing: 0, audio: [] };

/**
 * The take on screen as a cut of one clip, with its clock. A new take starts at its first frame, paused;
 * the other one of a `pair` keeps the second.
 *
 * Returns:
 *   one: The cut; clock: its clock; real: the real length of a take's file, when a note says it; goTo: show a
 *   second of this take, or of another one (`onTake` puts it on screen); sounds: the sounds of a cut of one take,
 *   or of the saved cut (`film` has them); captions: the subtitles of the take on screen.
 */
export function useTake(agent: Threads, show: OlfShow, film: Heard, take: OlfTake | undefined, cut: OlfCut | null, onTake: (id: string) => void, pair: TakePair | null = null) {
  const real = (id?: string) => agent.notes.find((note) => note.take === id)?.duration; // so its last frame can show
  const length = real(take?.id);
  const one = useMemo(() => (take ? takeCut(show, take, inPlace(show, cut, pair, take), length) : NO_CUT), [show, take, cut, pair, length]);
  const clock = useClock(one.duration);
  const [goal, setGoal] = useState<{ take: string; at: number } | null>(null); // the frame of a mark on another take
  // Reset in the render that shows the new take, so its video never starts before the pause (review round 3).
  const [seen, setSeen] = useState(take?.id);
  if (seen !== take?.id) {
    setSeen(take?.id);
    setGoal(null);
    clock.setPlaying(false);
    const both = pair && [seen, take?.id].every((id) => id === pair.old || id === pair.made);
    clock.setTime(goal && goal.take === take?.id ? goal.at : both ? clock.time : 0);
  }
  const goTo = (id: string, at: number) => {
    clock.setPlaying(false);
    if (id === take?.id) return clock.setTime(at);
    setGoal({ take: id, at });
    onTake(id);
  };
  /** The clip of the cut that a take stands for: in a pair, the clip that both takes play in. */
  const savedOf = (id?: string) => cut?.clips.find((clip) => pair && clip.index === pair.index && (id === pair.old || id === pair.made)) || cut?.clips.find((clip) => clip.take === id);
  const saved = savedOf(take?.id);
  const own = useSounds(show, take?.kind === "video" && saved?.take !== take.id ? `take=${take.id}` : ""); // the cut does not play its sound
  const sounds = (shown: OlfCut) => {
    const clip = shown.clips[0];
    return shown === cut ? film.sounds : clip ? takeSounds(clip, savedOf(clip.take), film.sounds, clip.take === take?.id ? own?.sounds || [] : []) : [];
  };
  return { one, clock, real, goTo, sounds, captions: film.captions && takeCaptions(saved, film.captions) };
}

/**
 * The take on screen as a cut of one clip, in the one viewer; a new take starts at its first frame,
 * paused. The viewer stays mounted, so the take strip in it keeps the focus (review round 2 of #894:
 * a remount per take dropped the focus to the page, and the arrows then stepped frames).
 */
function TakeViewer({
  agent,
  film,
  show,
  shot,
  take,
  takes,
  onTake,
  pair,
  cut,
  label,
  names,
  stage,
  onEditor,
  pane,
  head,
  intro,
  actions,
  between,
  side,
}: {
  agent: Threads;
  film: Heard;
  show: OlfShow;
  shot: string;
  /** Unset: the shot has no take, and the page says so in place of the picture. */
  take?: OlfTake;
  /** The takes this page can show; a mark on another one opens it (`onTake`). */
  takes: OlfTake[];
  onTake: (id: string) => void;
  /** Two takes to compare: each plays in the place of their clip, and a change keeps the second. */
  pair: TakePair | null;
  cut: OlfCut | null;
  label: string;
  names: Parameters<typeof Player>[0]["names"];
  stage: Stage;
  onEditor: () => void;
  /** The viewer's side of the page around the player. */
  pane: (player: ReactNode) => ReactNode;
  head: ReactNode;
  intro: ReactNode;
  actions: ReactNode;
  between: ReactNode;
  /** The color panel, above the notes. */
  side: ReactNode;
}) {
  const { one, clock, real, goTo, sounds, captions } = useTake(agent, show, film, take, cut, onTake, pair);
  // A voice is on no take of the picture: it plays with the one on screen, else with the one in the cut.
  const viewed = (note: OlfNote) => takes.find((other) => other.id === note.take) || (note.sound && (soundSpan(sounds(one), note) ? take : takes.find((other) => other.id === cutTake(cut, note.shot))));
  return (
    <Marked
      agent={agent}
      show={show}
      stage={stage}
      viewing={!stage.narrow || stage.open}
      head={head}
      intro={intro}
      where="this shot"
      about={label.split(" · ")[0]}
      foot={
        take ? null : (
          <div className="olf-direct-first">
            <p className="muted olf-small-text">A note points at a picture. This shot has none yet.</p>
            {/* The viewer says it too: here only while a narrow page keeps that one closed. */}
            {stage.narrow && !stage.open ? (
              <button type="button" className="run" onClick={onEditor} data-testid="direct-open-editor">
                Open editor
              </button>
            ) : null}
          </div>
        )
      }
      writes={Boolean(take)}
      list={pageThreads(agent.threads, agent.tree, (cite) => cite.shot === shot, (one) => (one.kind === "entry" ? shot in one.clips : one.clip.take.startsWith(`${shot}/`)))}
      notes={agent.notes.filter((note) => note.shot === shot)}
      cut={(note) => {
        const other = viewed(note);
        return other ? takeCut(show, other, inPlace(show, cut, pair, other), real(note.take)) : null;
      }}
      sounds={sounds}
      view={one}
      clock={clock}
      place={shot}
      side={side}
      onGo={(note, at) => goTo(note.take, at)}
    >
      {({ player, write }) =>
        pane(
          take ? (
            <Player show={show} cut={one} clock={clock} captions={captions} label={label} names={names} recover={{ label: "Open editor", run: onEditor }} {...player} actions={<>{player.actions}{actions}</>} between={<>{write}{between}</>} />
          ) : (
            <div className="olf-direct-empty" data-testid="direct-shot-empty">
              <p>No take yet. Draw a keyframe for this shot in the editor.</p>
              <button type="button" className="run" onClick={onEditor} data-testid="direct-open-editor">
                Open editor
              </button>
            </div>
          ),
        )
      }
    </Marked>
  );
}

/** What a viewer page gives to its player: the marks, a pin or a box on the picture, its menu, the range on the timeline and its buttons, the sound track. `write`: in the drawer, the way back to the draft. */
export type MarkedView = { player: Pick<Parameters<typeof Player>[0], "over" | "onPin" | "onMenu" | "onSpace" | "range" | "sounds" | "actions">; write: ReactNode };

/** A mark of the director (a point or a box). */
type DraftMark = NonNullable<OlfDraftCite["mark"]>;

/**
 * A viewer with its threads and the composer beside it: it keeps the mark that the person picked, and
 * cites from the picture: a press while it is paused for a point, a drag for a box, and its menu (a
 * right-click, a hold, the menu key) for the frame (`C`), the sound at the playhead or a range (`R`: a band on the timeline, then Cite range). A range of the full
 * cut is one citation for each clip in it. A press on a sound of the sound track cites that sound. A host (no thread routes) and a read-only sample write
 * nothing, so they get no composer and none of these controls.
 * A thread's own page (`home`) has that one thread, and a viewer that can be closed (`viewing` false).
 */
export function Marked({
  agent,
  show,
  list,
  notes,
  cut,
  sounds,
  view,
  clock,
  place,
  full = false,
  heading,
  side,
  home,
  stage,
  viewing,
  head,
  intro,
  where,
  about,
  writes = true,
  foot,
  onGo,
  children,
}: {
  agent: Threads;
  show: OlfShow;
  home?: string;
  /** The viewer's place on the page; a note opens its drawer. */
  stage: Stage;
  /** The viewer is on screen. */
  viewing: boolean;
  /** The conversation panel: its head, the words above the threads, what they are on (`this shot`) and what a note is about (`Shot 07`). */
  head: ReactNode;
  intro?: ReactNode;
  where?: string;
  about: string;
  /** False: a new note has nothing to point at. */
  writes?: boolean;
  /** What takes the place of the composer when the person cannot write here. */
  foot?: ReactNode;
  /** The threads of this page. */
  list: OlfThread[];
  notes: OlfNote[];
  cut: (note: OlfNote) => OlfCut | null;
  /** The sounds of a cut that `cut` or `view` gives. */
  sounds: (shown: OlfCut) => readonly OlfSound[];
  /** What the viewer plays now, and its clock: a citation is the frame on screen. */
  view: OlfCut;
  clock: Clock;
  /** The draft's page: the shot, or `cut:<episode>`. */
  place: string;
  /** The full cut: a citation also keeps its place in the cut. */
  full?: boolean;
  heading?: (shot: string) => string;
  /** The color panel, above the notes. */
  side?: ReactNode;
  /** Pause the viewer at the note's frame. */
  onGo: (note: OlfNote, at: number) => void;
  children: (view: MarkedView) => ReactNode;
}) {
  const [picked, setPicked] = useState<Picked>(null);
  const root = useRef<HTMLDivElement>(null);
  const viewer = () => root.current?.querySelector<HTMLElement>("[data-viewer]");
  const [menu, setMenu] = useState<PictureMenu | null>(null); // the picture's menu
  const writable = agent.on && !show.read_only;
  useEffect(() => {
    if (!viewing) clock.setPlaying(false);
  }, [viewing]); // eslint-disable-line react-hooks/exhaustive-deps -- the film stops with its viewer
  /** Go to a frame; the drawer opens for it. */
  const go = (note: OlfNote, at: number) => {
    if (stage.narrow && !home) stage.set(true); // a thread's page opens it itself: not every note has its video there
    onGo(note, at);
  };
  const composer = useDraft(show.path, place, agent.threads, home);
  const { draft, uploads } = composer;
  // A deleted thread takes no reply: the composer stays only for words that were not sent.
  const gone = Boolean(home) && agent.read && !composer.target && !draft.text && !draft.cites.length && !draft.files.length;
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
  /** Close the range; `back`: the frame from before it is on screen again. The picture then has the focus, unless the composer took it. */
  const closeRange = (back: boolean) => {
    if (!range) return;
    setRange(null);
    if (back) {
      clock.setPlaying(false);
      clock.setTime(range.back);
    }
    window.setTimeout(() => {
      const now = document.activeElement;
      if (!now || now === document.body || !now.isConnected) viewer()?.focus({ preventScroll: true });
    }, 0);
  };
  /** The open range as citations (paused): one for each clip in it, with the range's mark. */
  const rangeCites = (): OlfDraftCite[] => {
    if (!range) return [];
    clock.setPlaying(false);
    const parts = rangeParts(view, range.from / fps, range.to / fps).filter((part) => show.takes[part.clip.take]?.output && !part.clip.missing);
    const size = range.size || pictureOf(root.current).size;
    return parts.map(({ clip, at, time, end, until }): OlfDraftCite => ({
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
  };
  /** Cite the open range; nothing when the composer refuses it. */
  const citeRange = (focus: boolean) => {
    if (!range) return;
    const cites = rangeCites();
    if (!cites.length) return console.warn("[shows] no picture to cite in this range", { from: range.from / fps, to: range.to / fps });
    if (composer.add(cites, focus)) closeRange(false);
  };
  // A dictation is about what is on screen when it starts, as `C` would cite it: the open range, else the frame.
  const voice = useVoice(composer, () => (!viewing ? { cites: [], used: () => undefined } : range ? { cites: rangeCites(), used: () => closeRange(false) } : { cites: [frame()].filter((one) => one !== null), used: () => undefined }));
  const endVoice = voice.stop;
  useEffect(() => {
    if (clock.playing) endVoice(); // the microphone would hear the film
  }, [clock.playing]); // eslint-disable-line react-hooks/exhaustive-deps -- when the film starts
  /** Where a citation is in a viewer: its frames (`noteSpan`), or its sound from the cited second. Null: not in this viewer. */
  const spanOf = (one: Pick<OlfNote, "take" | "kind" | "time" | "until" | "sound" | "cut">, shown: OlfCut): [number, number] | null => {
    const heard = one.sound ? soundSpan(sounds(shown), one) : null;
    return heard ? [heard.at, heard.to] : noteSpan(shown, one);
  };
  /** Go to a cited sound and play it with the picture: a line from its start, a longer sound for 5 s from the cited second. */
  const goSound = (note: OlfNote, shown: OlfCut) => {
    const heard = soundSpan(sounds(shown), note);
    const from = heard?.line ? heard.from : (heard?.at ?? spanOf(note, shown)?.[0]);
    if (from === undefined) return;
    const take = clipAt(shown, from)?.clip.take || note.take;
    go({ ...note, take }, from); // the viewer shows takes of the picture
    if (heard) setReplay({ take, from, to: heard.line ? heard.to : Math.min(heard.to, from + 5) });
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
    if (shown && one.sound) return setPicked(null), goSound(note, shown);
    const start = shown && draftStart(shown, one);
    if (!shown || start === null) return console.info("[shows] this citation is not in this viewer", { take: one.take });
    setPicked(null);
    go(note, start);
    replayRange(note, shown, start);
  };
  /** Cite a sound at a second of the viewer: its take and the second in that take's file. */
  const citeSound = (sound: OlfSound, at: number, focus: boolean) => {
    const take = show.takes[sound.take];
    if (!take?.output) return console.warn("[shows] this sound has no file to cite", { take: sound.take });
    const still = take.kind === "keyframe"; // a line with no voice yet, on a still
    const time = still ? 0 : Math.max(sound.time + at - sound.from, 0);
    const clip = sound.clip ?? clipAt(view, at)?.clip.index ?? 0;
    composer.add({ take: take.id, output: take.output, kind: still ? "keyframe" : "video", time, until: still ? 0.001 : time + 1 / fps, ...(full ? { cut: { episode: view.episode, clip, time: at } } : {}), sound: soundRef(sound) }, focus);
  };
  // The number of each cited sound: the draft's, else the picked note's, else the newest one's (as `shownNote` for the picture).
  const onView = sounds(view);
  const numbers: SoundNumber[] = [];
  const heard = notes.filter((note) => note.sound && !note.hidden && (!note.settled || note.id === picked?.note)).sort((a, b) => Number(b.id === picked?.note) - Number(a.id === picked?.note));
  const cited: [OlfNote | OlfDraftCite, number][] = [...composer.draft.cites.map((one, i): [OlfDraftCite, number] => [one, composer.first + i]), ...heard.map((note): [OlfNote, number] => [note, note.n || 0])];
  for (const [one, n] of cited) {
    const sound = one.sound && citedSound(onView, one);
    const isDraft = !("id" in one);
    if (!sound || (!isDraft && numbers.some((row) => row.sound === sound))) continue;
    numbers.push({ n, sound, at: soundSpan(onView, one)?.at ?? sound.from });
  }
  const { track, stop: stopSound } = useSoundTrack({ show, cut: view, sounds: onView, clock, numbers, onCite: writable ? citeSound : undefined, onSolo: endVoice });
  useEffect(() => {
    if (voice.on) stopSound?.(); // the microphone would hear it
  }, [voice.on]); // eslint-disable-line react-hooks/exhaustive-deps -- when a dictation starts
  // An agent reads this screen and shows a moment on it (shows-view.tsx).
  const work = voice.on ? "dictates a note" : clock.playing ? "plays the film" : range ? "marks a range" : uploads.length ? "adds a file" : draft.text.trim() || draft.cites.length || draft.files.length ? "writes a note" : "";
  useOnScreen(
    full ? "cut" : place,
    () => {
      const on = clipAt(view, Math.min(clock.time, Math.max(view.duration - 0.001, 0)));
      const thread = draft.thread || home || document.activeElement?.closest<HTMLElement>("[data-thread]")?.dataset.thread;
      if (!on || !viewing) return { thread, work };
      const second = on.clip.kind === "video" ? on.offset : 0;
      return { take: on.clip.take, time: full ? clock.time : second, ...(full ? { take_time: second, clip: on.clip.index } : {}), playing: clock.playing, thread, work };
    },
    ({ take = "", time, play }) => {
      const note = { take } as OlfNote;
      const shown = cut(note);
      if (!shown || (time === undefined && view.clips[0]?.take === take)) return; // it is on screen
      const from = Math.min(Math.max((time || 0) - (full ? 0 : shown.clips[0].in), 0), shown.duration);
      setPicked(null);
      go(note, from);
      if (play) setReplay({ take: clipAt(shown, from)?.clip.take || take, from, to: shown.duration });
    },
  );
  const latest = useRef({ cite, citeRange, openRange, range });
  latest.current = { cite, citeRange, openRange, range };
  // C cites the frame (or the open range) and R opens a range, from anywhere on the page, but never while the person types in a field.
  useEffect(() => {
    if (!writable || !viewing) return;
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
  }, [writable, viewing]);
  const inRange = Boolean(range) && clock.time + NUDGE >= (range?.from ?? 0) / fps && clock.time + NUDGE < (range?.to ?? 0) / fps;
  /** The handles of a drawn box: it can move and change its size until the note is sent (COREPRODUC-900). */
  const boxEdit = (mark: DraftMark | undefined, n: number, onChange: (mark: DraftMark) => void) =>
    writable && !clock.playing && mark?.kind === "box" ? <BoxEdit key={n} area={mark} n={n} onChange={(area: Area) => onChange({ kind: "box", ...area })} /> : null;
  const over = (take: string, offset: number) => {
    // The mark of the open range shows on each of its frames; a new drag or press beside it replaces it.
    const first = composer.first;
    if (range?.mark && inRange) {
      const mark = { ...range.mark, label: "", n: first + composer.draft.cites.length };
      return <MarkLayer note={{ id: "draft", marks: [mark], size: range.size || [16, 9] } as unknown as OlfNote} picked={null} onPick={() => undefined}>{boxEdit(range.mark, mark.n, (next) => setRange({ ...range, mark: next }))}</MarkLayer>;
    }
    // The marks of the draft show on their frames until it is sent.
    const pins = composer.draft.cites.flatMap((one, i) => (one.mark && noteCovers(one, take, offset) ? [{ ...one.mark, label: "", n: first + i }] : []));
    const size = composer.draft.cites.find((one) => one.take === take)?.size || [16, 9];
    if (pins.length)
      return (
        <MarkLayer note={{ id: "draft", marks: pins, size } as unknown as OlfNote} picked={null} onPick={() => undefined}>
          {pins.map(({ n }) => boxEdit(composer.draft.cites[n - first].mark, n, (mark) => composer.change({ cites: composer.draft.cites.map((one, i) => (i === n - first ? { ...one, mark } : one)) })))}
        </MarkLayer>
      );
    const note = shownNote(notes, picked, take, offset);
    return note ? <MarkLayer note={note} picked={picked} onPick={setPicked} /> : null;
  };
  const keyed = (event: { nativeEvent: Event }) => (event.nativeEvent as globalThis.PointerEvent).pointerType !== "touch"; // a touch opens no keyboard
  // A take without its file shows no picture, so there is nothing to cite.
  const blank = clipAt(view, Math.min(clock.time, Math.max(view.duration - 0.001, 0)))?.clip.missing;
  const rangeButtons = range ? (
    <span className="olf-range-row">
      <button type="button" className="ghost olf-small" title="Play the range, then stop at its end" onClick={() => (clock.setTime(range.from / fps), clock.playTo((range.to - 1) / fps))} data-testid="range-play">
        Play range
      </button>
      <code className="muted olf-small-text" data-testid="range-length">
        {((range.to - range.from) / fps).toFixed(1)} s
      </code>
      <button type="button" className="run olf-small" aria-keyshortcuts="C" title="Cite this range in your note (C)" onClick={(event) => citeRange(keyed(event))} data-testid="range-cite">
        Cite range
      </button>
      <button type="button" className="olf-x" aria-label="Close the range" aria-keyshortcuts="Escape" title="Close the range (Escape)" onClick={() => closeRange(true)} data-testid="range-cancel">
        <span aria-hidden>×</span>
      </button>
    </span>
  ) : null;
  /** A point or a box on the picture: on a frame of the open range it is the range's mark, else a citation of the frame on screen. */
  const onPin = (mark: DraftMark, focus: boolean) => {
    if (!range || !inRange) return cite(focus, mark);
    setRange({ ...range, mark, size: pictureOf(root.current).size });
    console.info("[shows] range mark", { kind: mark.kind });
  };
  /** The items of the picture's menu, at the frame on screen. */
  const menuItems = ({ mark, touch }: PictureMenu) => {
    const gone = blank ? "This take has no file" : "";
    const sound = soundAt(onView, clock.time);
    const pin = { words: "Pin this point", testId: "cite-point", off: gone || (mark ? "" : "The press was beside the picture"), run: () => mark && onPin(mark, !touch) };
    if (range) return [pin, { words: "Cite this range", testId: "cite-range", hint: "C", run: () => citeRange(!touch) }];
    return [
      pin,
      { words: "Cite this frame", testId: "cite-frame", hint: "C", off: gone, run: () => cite(!touch) },
      ...(sound ? [{ words: `Cite this sound: ${soundName(sound)}`, testId: "cite-sound", run: () => citeSound(sound, clock.time, !touch) }] : []),
      { words: "Cite a range", testId: "cite-range-open", hint: "R", off: gone || (ranged ? "" : "A still has no range"), run: () => openRange(!touch) },
    ];
  };
  return (
    <div
      className="olf-marked"
      ref={root}
      onFocus={(event) => void (held.current = event.target.closest(".olf-marks, .olf-notes") && event.target)}
      onBlur={() => void (held.current = null)}
      onKeyDown={(event) => {
        // Escape stops a sound or closes the range before the page takes it (back to the grid); fields keep their own.
        if (event.key !== "Escape" || !(range || stopSound) || (event.target as HTMLElement).closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu]")) return;
        event.preventDefault();
        event.stopPropagation();
        stopSound ? stopSound() : closeRange(true);
      }}
    >
      {viewing && children({
        player: {
          over,
          onPin: writable ? onPin : undefined,
          onMenu: writable ? (at) => (clock.setPlaying(false), setMenu(at)) : undefined,
          onSpace: writable ? voice.onSpace : undefined,
          range: range ? { from: range.from, to: range.to, onChange: (from, to) => setRange({ ...range, from, to }) } : undefined,
          sounds: track,
          actions: rangeButtons,
        },
        // The composer is under the drawer: this says that the citation is in it. Its focus closes the drawer.
        write:
          stage.narrow && draft.cites.length ? (
            <button type="button" className="ghost olf-takes-write" onClick={() => composer.box.current?.focus()} data-testid="takes-write">
              Write your note · {draft.cites.length} {draft.cites.length === 1 ? "citation" : "citations"}
            </button>
          ) : null,
      })}
      {menu ? (
        <SoundMenu
          label="Cite from the picture"
          testId="picture-menu"
          x={menu.x}
          y={menu.y}
          items={menuItems(menu)}
          onClose={(focus) => {
            setMenu(null);
            if (focus) menu.back?.focus({ preventScroll: true });
          }}
        />
      ) : null}
      <div className="olf-marked-side">
        {side}
        <ThreadPanel
          show={show}
          threads={agent}
          list={list}
          notes={notes}
          cut={cut}
          span={spanOf}
          picked={picked}
          heading={heading}
          home={home}
          head={head}
          where={where}
          intro={
            home ? null : (
              <>
                {intro}
                {writable && writes ? <CiteHint space={Boolean(voice.onSpace)} /> : null}
              </>
            )
          }
          composer={
            writable && !gone && (writes || draft.thread) ? (
              <ComposerBox
                show={show}
                composer={composer}
                threads={agent}
                about={about}
                chip={(one) => {
                  const shown = cut({ ...one, id: "draft" } as unknown as OlfNote);
                  if (one.sound) return `${home && heading ? soundPlace(one, heading) : ""}${soundName(one.sound)} · ${clockText((shown && spanOf(one as unknown as OlfNote, shown)?.[0]) ?? one.time)}`;
                  const start = (shown && draftStart(shown, one)) ?? one.time;
                  const time = one.kind === "video" ? ` · ${clockText(start)}${one.end != null ? `–${clockText(start + one.end - one.time)}` : ""}` : "";
                  return `${(one.cut || home) && heading ? `${heading(one.take.slice(0, one.take.lastIndexOf("/")))} · ` : ""}${takeName(one.take)}${time}${one.mark ? ` · ${one.mark.kind}` : ""}`;
                }}
                voice={voice}
                onSend={() => (voice.on ? voice.stop() : void composer.submit(agent, view.episode, () => frame()))} // the words of a dictation are read before they go
                onCite={goCite}
              />
            ) : (
              foot
            )
          }
          onReply={writable ? composer.answer : undefined}
          onFiles={writable ? (files) => void composer.attach(files) : undefined}
          editing={composer.draft.replaces}
          onEdit={writable ? composer.edit : undefined}
          onMark={(note, n, at) => {
            setPicked({ note: note.id, n });
            if (note.sound) goSound(note, cut(note) || view);
            else {
              go(note, at);
              replayRange(note, cut(note) || view, at);
            }
                }}
        />
      </div>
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
  film,
  aim,
  show,
  episode,
  ids,
  cut,
  grading,
  copying,
  onCopy,
  error,
  onRetry,
  onShot,
  onBack,
  onEditor,
}: {
  agent: Threads;
  /** The sounds of the saved cut. */
  film: Heard;
  /** The clip of a proposed color that the viewer goes to now. */
  aim?: OlfClip;
  show: OlfShow;
  episode: OlfEpisode;
  ids: string[];
  /** The saved cut, with the color preview. */
  cut: OlfCut | null;
  grading: Grading;
  copying: boolean;
  onCopy?: () => void;
  error: string;
  onRetry: () => void;
  onShot: (id: string) => void;
  onBack: () => void;
  onEditor: () => void;
}) {
  const clock = useClock(cut?.duration || 0);
  const stage = useStage();
  const viewing = !stage.narrow || stage.open;
  const here = cut ? clipAt(cut, Math.min(clock.time, Math.max(cut.duration - 0.001, 0)))?.clip : undefined;
  useEffect(() => {
    if (!aim) return;
    clock.setPlaying(false);
    if (here?.index !== aim.index) clock.setTime(clipStart(aim));
  }, [aim]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each preview
  const wanted = Boolean(aim || grading.opened); // a color to see: the drawer of a narrow page opens for it
  useEffect(() => {
    if (wanted && stage.narrow) stage.set(true);
  }, [wanted, stage.narrow]); // eslint-disable-line react-hooks/exhaustive-deps -- when it is asked for, not at each change
  // The panel goes with the playhead while nothing is changed in it; an unsaved color stays on its clip.
  const follows = grading.clip && !grading.dirty && !grading.saving && here && !here.missing && here.index !== grading.clip.index;
  useEffect(() => {
    if (follows) grading.open(here, undefined, false);
  });
  const place = `${episode.id.toUpperCase()} · Full cut`;
  const names = (clip: OlfClip) => ({ n: shotNumber(ids, clip.shot).slice(5), words: `${shotNumber(ids, clip.shot)} · ${shotTitle(show, clip.shot)}` });
  const back = <BackButton label="All shots" onBack={onBack} />;
  const counts = cut?.clips.length ? `${cut.clips.length} ${cut.clips.length === 1 ? "clip" : "clips"} · ${clockText(cut.duration)}` : "";
  const menu = <PageMenu label="Cut actions" actions={[here && gradeAction(grading, here, here.missing ? "This clip has no file" : ""), { words: "Open editor", testId: "direct-editor", run: onEditor }]} />;
  // No cut to play: one column that says why.
  const bare = (content: ReactNode) => (
    <>
      <PanelHead back={back} title={place} place="">
        {menu}
      </PanelHead>
      {content}
    </>
  );
  if (!cut) return bare(<CutPending error={error} onRetry={onRetry} />);
  const first = stillOf(show, cut.clips[0]?.shot);
  return (
    <>
      {cut.clips.length ? (
        <ReviewPage stage={stage} still={stillOf(show, here?.shot) || first} shown={viewing} bar={<StageBar back={back} still={first} title="Full cut" line={`${episode.id.toUpperCase()} · ${counts}`} open={viewing} onToggle={() => stage.set(!viewing)} />}>
        <Marked
          agent={agent}
          show={show}
          list={pageThreads(agent.threads, agent.tree, (cite) => inCut(cut, cite), (one) => (one.kind === "entry" ? Object.keys(one.clips).some((shot) => one.clips[shot] && shot.startsWith(`${cut.episode}/`)) : one.episode === cut.episode && Boolean(one.at)))}
          notes={agent.notes.filter((note) => noteStart(cut, note) !== null || (note.sound && inCut(cut, note)))}
          cut={() => cut}
          sounds={() => film.sounds}
          view={cut}
          clock={clock}
          place={`cut:${episode.id}`}
          full
          stage={stage}
          viewing={viewing}
          where="this cut"
          about="the full cut"
          head={
            <PanelHead title="Full cut" state={<span className="olf-direct-state">{counts}</span>} place={place}>
              {menu}
            </PanelHead>
          }
          heading={(shot) => shotNumber(ids, shot)}
          side={
            grading.opened ? (
              <GradePanel
                grading={grading}
                name={grading.clip ? `${shotNumber(ids, grading.clip.shot)} · clip ${grading.clip.index + 1} of ${cut.clips.length}` : ""}
                away={Boolean(grading.clip && grading.clip.index !== here?.index)}
                onShow={() => {
                  clock.setPlaying(false);
                  if (grading.clip) clock.setTime(clipStart(grading.clip));
                }}
                readOnly={show.read_only}
                copying={copying}
                onCopy={onCopy}
              />
            ) : null
          }
          onGo={(_, at) => {
            clock.setPlaying(false);
            clock.setTime(at);
          }}
        >
          {({ player, write }) => (
            <StagePane stage={stage} back={back} eyebrow={`${episode.title || "Episode"} · ${episode.id.toUpperCase()}`} title="Full cut" label="Viewer">
              <Player show={show} cut={cut} clock={clock} captions={film.captions} label={place} names={names} recover={{ label: "Open shot", run: (clip) => onShot(clip.shot) }} {...player} between={<>{write}<GradeLine grading={grading} /></>} />
            </StagePane>
          )}
        </Marked>
        </ReviewPage>
      ) : bare(
        <div className="olf-direct-empty" data-testid="direct-cut-empty">
          <p>
            No cut yet. These are the shots in episode order. Build the cut in the editor from the approved takes.
          </p>
          <ol className="olf-direct-order">
            {ids.map((id) => {
              const still = filmKeyframe(show, id);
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
        </div>,
      )}
    </>
  );
}
