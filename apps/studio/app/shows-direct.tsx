"use client";

import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { firstFrameSrc } from "../lib/asset-urls";
import {
  REVIEW_LABELS,
  cardFrame,
  NEW_THREAD,
  NUDGE,
  type OlfClip,
  type OlfCut,
  type OlfDraftCite,
  type OlfEntryProposal,
  type OlfEpisode,
  type OlfFilmProposal,
  type OlfGrade,
  type OlfGradeProposal,
  type OlfNote,
  type OlfTakeProposal,
  type OlfShow,
  type OlfThread,
  type OlfTake,
  type ReviewState,
  type ShowRoute,
  andList,
  busyText,
  clipAt,
  clipStart,
  clockText,
  cutTake,
  durationSeconds,
  threadFamily,
  threadRoute,
  draftStart,
  episodeOf,
  episodeShots,
  fileUrl,
  filmKeyframe,
  filmTake,
  framingShort,
  gridBatches,
  isStep,
  isWorldProposal,
  mediaMissing,
  neighbors,
  nextRender,
  noteCovers,
  noteSpan,
  noteStart,
  openNotes,
  rangeAt,
  rangeParts,
  readyJobs,
  reviewState,
  reviewTakes,
  shotLabel,
  shotTitle,
  shownIn,
  spokenLines,
  staleTakes,
  takeCut,
  takeName,
  takesOf,
  talkOf,
  turnLive,
  withTalk,
  undecidedTake,
} from "../lib/shows";
import { shotDecision, shotNumber, stillOf } from "../lib/shows-assets";
import { proposedClip } from "../lib/shows-grade";
import { titleOf } from "../lib/shows-markdown";
import { approvedOf, directTop, groupOf, groupTone, sceneWords, seasonShort, shotSteps } from "../lib/shows-grids";
import { codeOf, coded, episodeName, homeOf, isMovie, movieScenes, placed, sceneCall } from "../lib/shows-words";
import { WORLD, pointWords, threadEntry, trailBack, worldEntry, worldRoute, worldThreads } from "../lib/shows-world";
import { AddCard, type Adding, BatchButtons, type Batches, LOCKED, type RunBatch } from "./shows-add";
import { GridCard } from "./shows-grids";
import { Formats, Story } from "./shows-project";
import { type OlfSound, citedSound, inCut, soundName, soundAt, soundPlace, soundRef, soundSpan, takeCaptions, takeSounds } from "../lib/shows-sounds";
import { toldCut } from "../lib/shows-recast";
import { type TakePair, inPlace, pageThreads, proposalShot, takeClip, takeOffer } from "../lib/shows-take";
import { GradeLine, GradePanel, type Grading, useGradeFilter, useGrading } from "./shows-grade";
import { type Area, BoxEdit, MarkLayer, type Picked, shownNote } from "./shows-marks";
import { useExportLabel } from "./shows-cut";
import { CutPending, StalePill, focusHeading } from "./shows-parts";
import { ShotPlan, VoiceLine, layoutUrl, useNextStep } from "./shows-next-step";
import { type ShotTools, ShotView, StaleNote } from "./shows-shot";
import { ProposalCard } from "./shows-proposal";
import { FilmCard, type FilmPreview, PreviewLine, useFilmTrial } from "./shows-film-proposal";
import { RecastCard } from "./shows-recast-proposal";
import { StepCard } from "./shows-step";
import { CompareLine, TakeCard } from "./shows-take-proposal";
import { type Clock, type PictureMenu, Player, ownKeys, pictureOf, stopOnLeave, useClock } from "./shows-player";
import { BackButton, PanelHead, ReviewPage, Split, type Stage, StageBar, StagePane, TalkButton, playNext, useStage } from "./shows-review";
import { type MainTalk, TalkHead, ThreadPage, useMainTalk } from "./shows-thread-page";
import { type Heard, SoundMenu, type SoundNumber, useCutSounds, useOneSound, useSoundTrack, useSounds } from "./shows-sounds";
import { ComposerBox, More, ThreadPanel, type Threads, hasDraft, toMessage, useDraft, useThreads } from "./shows-threads";
import { useVoice } from "./shows-voice";
import { ShotNames, WorldDoor, WorldPage } from "./shows-world";
import { WorldProposal } from "./shows-world-cards";
import type { Drawing } from "./shows-world-draw";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { type Place, ViewDesk, justMoved, pressedAt, useAgentView, useOnScreen } from "./shows-view";

/**
 * The director view (COREPRODUC-850, switch `directOn`), the one view of an episode since the Storyboard and
 * Shots are gone (COREPRODUC-971): its shots at a glance, one shot with its takes, and the full cut, all in the
 * one viewer. The page of a shot also has the next render with its price, and the 3D stage at its own address; an agent
 * proposes every other change of a shot (COREPRODUC-1012). The trims, the order and the
 * sounds of the film are for an agent too (COREPRODUC-1023): the old Cut editor is on a website only.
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
/** Two takes to compare on the page of a shot in another episode: they wait here as `arriving` does. */
let arrivingPair: TakePair | null = null;

export function DirectView({
  show,
  episode,
  at,
  going,
  start,
  cut,
  cutError,
  busy,
  pending,
  failed,
  copying,
  onRoute: onMove,
  onPlace,
  onLost,
  onApprove,
  onWithdraw,
  joining,
  onUse,
  exporting,
  onExport,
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
  tools,
  work,
  onDraw,
  onHome,
  onTalk,
  trail,
}: {
  show: OlfShow;
  episode: OlfEpisode;
  /** What the page of the shot on screen makes and changes; null while no shot is on screen. */
  tools: ShotTools | null;
  /** "" for the grid, "cut" for the full cut, "thread" for a thread's own page, "world" for World, or a shot ID. */
  at: string;
  /** The places on the way here, this one last (`stepTrail`): a shot goes back to the entry that opened it. */
  trail: readonly ShowRoute[];
  /** The route itself. Its `thread` is the talk in the middle, whatever the panel shows (`at`). */
  going: Extract<ShowRoute, { view: "direct" }>;
  /** The field of a new talk about this show, for the route of a new one. */
  start?: ReactNode;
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
  /** The episode that the thread on its own page is about; "": the whole show. */
  onPlace: (thread: string, episode: string) => void;
  onLost: (text: string) => void;
  /** Approve the take, choose it for its shot and put it in the film; never sets a take back to draft. */
  onApprove: (take: OlfTake) => void;
  /** Set the approved take back to draft, as the editor's toggle does. */
  onWithdraw: (take: OlfTake) => void;
  /** Put approved takes in the film, each at the place of its shot; `joining` while that runs. */
  onUse: (takes: OlfTake[]) => void;
  joining: boolean;
  /** The export of this episode that runs, or null, and the dialog that starts one. */
  exporting: { stage: string; since: number } | null;
  onExport: () => void;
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
  /** The pictures that the page draws now for World, and how to start one (`useDraw`). */
  work: Drawing["work"];
  onDraw: Drawing["onDraw"];
  /** Back to the list of shows. */
  onHome: () => void;
  /** From a page with no talk to the talk that was open last. */
  onTalk: () => void;
}) {
  const ids = episodeShots(episode);
  // A movie: its first page is the grid of its scenes, and a scene has the page of its shots (COREPRODUC-1013).
  const scenes = movieScenes(show, episode.id);
  const scene = at ? undefined : scenes.find((one) => one.id === going.scene);
  const home = at ? scenes.find((one) => one.shots.includes(at)) : undefined; // of the shot on the screen
  const cards = !at && !scene ? scenes : [];
  const talking = talkOf(going);
  /** Go on in this show: the panel moves, and the talk stays. */
  const onRoute = (route: ShowRoute, replace?: boolean) => onMove(withTalk(route, going), replace);
  const threads = useThreads(show, onRefresh, (to, thread) => {
    const { entry = "", of = [] } = (to === "thread" && threads.threads.find((row) => row.id === thread)) || {}; // it has its place in World, or at its part of the film
    onMove(entry ? { ...worldRoute(entry, thread), talk: true } : of.length ? threadRoute(thread, of) : { view: "direct", episode: episodeOf(show, to)?.id || episode.id, at: to, thread });
  });
  // A shot with no talk that was opened beside the field of a new one goes back to that field.
  const grid = trailBack(trail, "grid");
  const beside = talking || (grid?.view === "direct" && grid.thread) || "";
  // The shots of a film are the first page of a project with one film; else they have a page of their own.
  const film: ShowRoute = !beside ? { view: "direct", episode: episode.id, at: "" } : show.episodes.length > 1 ? { view: "direct", episode: episode.id, at: "", thread: beside } : threadRoute(beside);
  // While nothing is made the talk leads (COREPRODUC-1013): its page is the way back from a shot, and from it the list of shows.
  const draft = show.start || "";
  const up = () => (beside ? onMove(film) : draft ? onMove(threadRoute(draft)) : go("", at ? home?.id : ""));
  // Bug fixed (since the Activity panel of 2026-12-23, found by a test, 0 reports): Activity can have a new note up to 3 s
  // before this page, and a press on its row said "That note was deleted.". So the page reads its list again first.
  const [looked, setLooked] = useState(""); // the thread of the route that this page had, or read its list again for
  const listed = threads.threads.some((row) => row.id === going.thread);
  const early = Boolean(going.thread && threads.read && looked !== going.thread && !listed);
  useEffect(() => {
    const id = going.thread || "";
    let left = false;
    if (id && threads.read) void (listed ? Promise.resolve() : threads.reload()).then(() => left || setLooked(id));
    return () => void (left = true);
  }, [going.thread, threads.read, listed]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each thread
  // The talk was deleted: as in T3 Code the newest other one takes its place, or the field of a new one, and the panel stays.
  // With words that were not sent the page stays, and says it (`useMainTalk`).
  const gone = Boolean(talking) && threads.read && !early && !listed && looked === talking;
  useEffect(() => {
    if (!gone || hasDraft(show.path, talking)) return;
    const next = threads.threads.find((row) => !row.settled_at && !threads.tree.above.has(row.id))?.id;
    console.info("[shows] the talk was deleted", { thread: talking, next: next || "a new one" });
    onLost("That note was deleted.");
    onMove(next ? { ...going, thread: next } : at === "thread" ? threadRoute(NEW_THREAD) : { ...going, thread: undefined }, true);
  }, [gone]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each thread
  const toEntry = (id: string) => onRoute({ ...worldRoute(worldEntry(show, id)), into: true });
  const opener = trailBack(trail, "entry"); // the entry whose page opened this shot
  const shotUp = () => (opener ? onRoute(opener) : up());
  // The entry that was on screen before this one: its card has the focus.
  const entries = useRef({ now: "", was: "" });
  const entry = at === "world" ? going.entry || "" : "";
  if (entries.current.now !== entry) entries.current = { now: entry, was: entries.current.now };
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
  const heard = useCutSounds(show, at ? cut : null); // the grid has no viewer, so it asks for no sound
  const grading = useGrading(cut, onColor, (clip) => shotNumber(ids, clip.shot));
  /** A place in words: `Shot 03 · v2 at 0:01.5`, with its episode when that is another one. */
  const nameOf = ({ episode: home, at: page, scene, take, time, thread }: Place) => {
    const row = threads.threads.find((one) => one.id === thread);
    if (thread) return row ? `the note “${titleOf(row)}”` : "a note";
    const own = show.episodes.find((one) => one.id === home);
    const all = own ? episodeShots(own) : [];
    const words = !page ? (scene ? sceneCall(show, scene) : scenes.length ? "all scenes" : "all shots") : page === "world" ? "World" : page === "cut" ? "the full cut" : all.includes(page) ? shotNumber(all, page) : shotLabel(page);
    return `${placed(home === episode.id ? "" : homeOf(show, home, page), words)}${take ? ` · ${takeName(take)}` : ""}${time === undefined ? "" : ` at ${clockText(time)}`}`;
  };
  /** Another episode opens a new page, but not beside a talk: that page goes on. */
  const stays = (other: string) => Boolean(talking) || (!going.thread && other === episode.id);
  const { open, desk, line } = useAgentView({
    show,
    stays,
    here: { episode: episode.id, at, talk: going.thread || "", scene: scene?.id, ...(entry ? { entry } : {}), ...(going.stage ? { stage: true } : {}), ...(at === "thread" ? { thread: going.thread } : {}) },
    route: ({ episode, at, scene, entry, talk }) => {
      const to: ShowRoute = { view: "direct", episode, at, ...(scene ? { scene } : {}), ...(entry ? { entry } : {}) };
      if (talk === undefined) onRoute(to);
      else onMove(talk ? { ...to, thread: talk } : to);
    },
    toThread: (thread, to) => agent.goTo(thread, to),
    busy: grading.dirty || grading.saving ? "changes a color" : going.stage ? "stages the shot in 3D" : "",
    name: nameOf,
    onRefresh,
  });
  const go = (next: string, scene = "") => open({ episode: episode.id, at: next, scene: scene || undefined });
  const toShot = () => onRoute({ view: "direct", episode: episode.id, at }); // from the stage of the shot
  const main = useMainTalk({ agent: threads, show, id: talking, cut, copying, onCopy, onGo: open });
  // Another tab or an agent changed the cut: the state of a proposal says so, and the picture follows it.
  const seen = threads.threads.flatMap((thread) => thread.messages.flatMap(({ proposal }) => {
    const film = proposal?.kind === "film" && proposal.episode === episode.id;
    const revision = film ? proposal.at.revision : proposal && toldCut(proposal, episode.id);
    return revision === undefined ? [] : [{ state: proposal?.state, revision, film }];
  }));
  const told = seen.map((one) => `${one.state} ${one.revision}`).join(", ");
  useEffect(() => {
    const [clips, all] = [seen.find((one) => one.revision && !one.film), seen.find((one) => one.film)];
    if (cut && ((clips && clips.revision !== cut.revision) || (all && all.revision !== cut.film))) onRetryCut();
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
    const here = (at === "cut" && proposal.episode === episode.id) || (clip?.shot === at && cut?.clips.find((row) => row.take === clip.take) === clip);
    const next: Want = { proposal, at: here ? at : "cut" };
    console.info("[shows] proposed color preview", { episode: proposal.episode, clip: proposal.clip, at: next.at });
    if (stays(proposal.episode)) setWant(next);
    else arriving = next;
    if (proposal.episode !== episode.id || !here) open({ episode: proposal.episode, at: "cut" });
  };
  const trial = useFilmTrial({
    show,
    episode: episode.id,
    on: at === "cut",
    cut,
    find: ({ thread, message }) => {
      const proposal = threads.threads.find((row) => row.id === thread)?.messages.find((row) => row.id === message)?.proposal;
      return proposal?.kind === "film" ? proposal : undefined;
    },
    go: ({ episode: home, thread }) => onMove({ view: "direct", episode: home, at: "cut", thread: talking || thread }),
  });
  const [look, setLook] = useState<{ take: string } | null>(null); // the new take of a proposal, on the page of its shot
  // For the page of its shot, until the person leaves it: else each shot that they open next shows this take.
  useEffect(() => setLook((old) => (old?.take.startsWith(`${at}/`) && !going.stage ? old : null)), [at, going.stage]);
  const [pair, setPair] = useState(() => arrivingPair); // the two takes that the director compares, on the page of their shot
  useEffect(() => void (arrivingPair = null), []);
  useEffect(() => setPair((old) => (old?.shot === at ? old : null)), [at]);
  /** The card of a proposed take, in its thread. */
  const takeCard = (proposal: OlfTakeProposal, id: string, thread: string) => {
    const shot = proposalShot(proposal);
    return (
      <TakeCard
        proposal={proposal}
        thread={thread}
        id={id}
        place={placeOf(proposal)}
        away={proposal.episode !== episode.id}
        here={at === shot}
        show={show}
        clip={takeClip(cut, proposal)}
        copying={copying}
        onCopy={onCopy}
        onUse={async (index, next) => {
          const why = await onTake(index, next);
          await threads.reload(); // the card says at once that it is in the film
          return why;
        }}
        onShow={() => {
          const next = { take: proposal.new_take || "" };
          console.info("[shows] a proposed take on screen", next);
          setLook(next);
          if (at !== shot) go(shot);
        }}
        onCompare={() => {
          if (!proposal.clip) return;
          const { take, index } = proposal.clip;
          const made = proposal.new_take || take;
          console.info("[shows] comparing two takes", { old: take, made });
          const next = { shot, index: proposal.at?.clip ?? index, old: take, made, shown: made };
          setPair(next);
          if (at !== shot) go(shot);
        }}
        onGo={() => threads.goTo(thread, shot)}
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
        if (stays(episodeOf(show, shot)?.id || "")) setPair(next);
        else arrivingPair = next;
        if (at !== shot) onMove({ view: "direct", episode: episodeOf(show, shot)?.id || episode.id, at: shot, thread: talking || thread });
      }}
      onReload={threads.reload}
    />
  );
  /** The card of a proposed film, in its thread. */
  const filmCard = (proposal: OlfFilmProposal, id: string, thread: string) => (
    <FilmCard
      proposal={proposal}
      thread={thread}
      id={id}
      show={show}
      episode={show.episodes.find((one) => one.id === proposal.episode)}
      playing={trial.film !== null && trial.ask?.message === id}
      refused={trial.refused.message === id ? trial.refused.why : ""}
      copying={copying}
      onCopy={onCopy}
      onPreview={() => {
        if (grading.opened) grading.close(false); // one preview at a time
        trial.toggle({ episode: proposal.episode, thread, message: id });
      }}
      onReload={threads.reload}
    />
  );
  const placeOf = (proposal: OlfGradeProposal | OlfTakeProposal) => nameOf({ episode: proposal.episode, at: proposalShot(proposal) });
  const agent: Threads = {
    ...threads,
    read: threads.read && !early,
    // Beside a talk a thread that belongs to it opens in it. Another one is another talk: the panel stays, or goes to its place.
    goTo: (id, to) => {
      const own = Boolean(talking) && threadFamily(threads.threads, threads.tree, [talking]).some((row) => row.id === id);
      if (!talking || !id || to === "thread" || (own && !to)) return threads.goTo(id, to);
      if (own) threads.goTo(id); // its row opens in the talk
      onMove({ ...(to ? { view: "direct", episode: episodeOf(show, to)?.id || episode.id, at: to } : going), thread: own ? talking : id });
    },
    below: ({ id, proposal }, thread) =>
      proposal?.kind === "take" ? takeCard(proposal, id, thread) : proposal?.kind === "entry" ? recastCard(proposal, id, thread) : proposal?.kind === "film" ? filmCard(proposal, id, thread) : isStep(proposal) ? <StepCard show={show} threads={agent} step={proposal} thread={thread} id={id} /> : isWorldProposal(proposal) ? <WorldProposal proposal={proposal} thread={thread} id={id} show={show} work={work} onDraw={onDraw} onReload={threads.reload} /> : proposal ? <ProposalCard proposal={proposal} place={placeOf(proposal)} away={proposal.episode !== episode.id} show={show} cut={cut} grading={grading} copying={copying} onCopy={onCopy} onPreview={() => preview(proposal)} /> : null,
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
  const spot = at === "thread" ? "" : at || scene?.id || "";
  const last = useRef(spot);
  const stepped = useRef(""); // "prev" or "next": that button keeps the focus on the next shot (not the viewer)
  // Back on the grid, the shot (or the first one of its scene) you came from has the focus (Play cut after the cut); a shot or the cut
  // gives it to the viewer (the cut's viewer when the cut arrives), else the page heading, unless the
  // person has put the focus somewhere else.
  const viewerUp = at !== "cut" || Boolean(cut);
  useEffect(() => {
    const from = last.current;
    last.current = spot;
    if (at === "world" || start) return; // the page does it: it knows the card, or the field
    const now = document.activeElement;
    if (now && now !== document.body && !root.current?.contains(now)) return;
    const find = (selector: string) => root.current?.querySelector<HTMLElement>(selector);
    // At an episode end the button that stepped is off: the other step button keeps the focus, never the
    // viewer, so a second Enter does not approve the last shot (review round 3 of #894).
    const other = stepped.current === "next" ? "prev" : "next";
    const step = stepped.current && (find(`[data-testid="direct-${stepped.current}"]:not(:disabled)`) || find(`[data-testid="direct-${other}"]:not(:disabled)`));
    stepped.current = "";
    const target = step ? step : at && at !== "thread" ? find("[data-viewer]") || find('[data-testid="takes-toggle"]') : from === "cut" ? find('[data-testid="direct-play-cut"], [data-testid="plan-play"]') : from ? find(`button[data-shot="${from}"], [data-scene="${from}"] button`) || find('[data-testid="takes-toggle"]') : null;
    if (target) target.focus({ preventScroll: false });
    else focusHeading(root.current);
  }, [spot, viewerUp, going.stage]);
  const rows = ids.map((id) => ({ id, ...shotDecision(show, id, cut, Boolean(busy[id])), working: busy[id] || "", inCut: cutTake(cut, id) }));
  const season = groupOf(show, { episode: episode.id })?.season || null;
  const noted = (id: string) => openNotes(agent, id);
  // The line of the episode: one step for each shot, as long as the shot; each card marks its own.
  const ctx = { busy, notes: noted };
  const steps = shotSteps(show, scene?.shots || ids, ctx);
  const waiting = steps.filter((step) => step.tone === "decide").length; // as the card of the episode counts them (`tally`)
  const offers = batches && !locked ? gridBatches(show, batches) : null; // locked: nothing renders, and the banner of the page says why
  const jobs = [offers?.stale, offers?.animate].some((batch) => readyJobs(batch).length > 0);
  // The button of the videos can go with its press (the last render). The focus was then nowhere, and Escape did nothing.
  useEffect(() => {
    if (!jobs && document.activeElement === document.body) focusHeading(root.current);
  }, [jobs]);
  return (
    <ViewDesk.Provider value={desk}>
    <section
      className="olf-direct"
      ref={root}
      data-testid="direct-page"
      data-at={at || "grid"}
      onKeyDown={(event) => {
        // Escape leaves a shot, the cut or a scene for the grid above it, as in the prototype; fields, menus and dialogs keep it.
        if (event.key !== "Escape" || !spot || event.defaultPrevented) return;
        if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu]")) return;
        event.preventDefault();
        if (going.stage) toShot();
        else if (at !== "world") at === "cut" ? up() : shotUp();
        else root.current?.querySelector<HTMLElement>('[data-testid="direct-back"]')?.click(); // Back of World, of an entry, or of the talk on a phone
      }}
    >
      {line}
      {at === "thread" || (!at && going.thread) ? (
        <ThreadPage agent={agent} heard={heard} show={show} talk={main} start={start} film={at ? "" : episode.id} scene={scene?.id} episode={episode.id} cut={cut} busy={busy} onRoute={onRoute} onPlace={onPlace} onHome={onHome} onGrow={() => onMove(at ? directTop(show) : { view: "direct", episode: episode.id, at: "" })} />
      ) : at === "world" ? (
        <WorldPage key={entry || WORLD} show={show} agent={agent} main={main} entry={entry} talk={Boolean(going.talk)} trail={trail} last={entries.current.was} busy={busy} work={work} onDraw={onDraw} copying={copying} onCopy={onCopy} onRoute={onRoute} onUp={() => (talking ? onMove(threadRoute(talking)) : onRoute(trailBack(trail, "grid") || directTop(show)))} />
      ) : at === "cut" ? (
        <DirectCut agent={agent} main={main} film={heard} trial={trial.film} length={trial.length} used={trial.used} onEndTrial={trial.stop} aim={aim} show={show} episode={episode} ids={ids} cut={grading.cut} grading={grading} copying={copying} onCopy={onCopy} error={cutError} onRetry={onRetryCut} onShot={go} joining={joining} onUse={onUse} exporting={exporting} onExport={onExport} onBack={up} />
      ) : at && show.shots[at] && tools && going.stage ? (
        <ShotStage show={show} id={at} label={shotNumber(ids, at)} tools={tools} onBack={toShot} />
      ) : at && show.shots[at] && tools ? (
        <DirectShot
          tools={tools}
          onStage={() => onRoute({ view: "direct", episode: episode.id, at, stage: true })}
          onIssues={() => onRoute(worldRoute())}
          onEntry={toEntry}
          look={look?.take.startsWith(`${at}/`) ? look : null}
          key={at}
          agent={agent}
          main={main}
          film={heard}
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
          onBack={shotUp}
          backTo={opener && "entry" in opener ? pointWords(show, { entry: opener.entry || "", part: "" }) : beside ? (show.episodes.length > 1 ? episodeName(show, episode) : show.title) : draft ? "Plan" : home ? sceneCall(show, home.id) : "All shots"}
          onApprove={onApprove}
          onWithdraw={onWithdraw}
          joining={joining}
          onUse={onUse}
          onDismiss={onDismiss}
          onReload={onReload}
          onCopy={onCopy}
        />
      ) : (
        <>
          <header className="olf-head">
            <div>
              <h1>{scene ? sceneWords(show, scene).name : episodeName(show, episode)}</h1>
              <p className="muted">
                {/* The place, as the prototype's title row: `S1 E01 · 12 shots …`. A film has its name above. */}
                {coded(show) && !isMovie(show) ? `${season ? `${seasonShort(season)} ` : ""}${codeOf(episode)} · ` : ""}
                <span data-testid="direct-summary">
                  {cards.length ? (
                    approvedOf(cards.map((one) => groupTone(shotSteps(show, one.shots, ctx).map((step) => step.tone))), "scenes")
                  ) : steps.length ? (
                    <>
                      {scene ? sceneWords(show, scene).facts : `${steps.length} ${steps.length === 1 ? "shot" : "shots"}`}
                      {cut ? ` · ${scene ? cut.clips.filter((clip) => scene.shots.includes(clip.shot)).length : cut.clips.length} in the cut` : cutError ? " · the cut did not load" : ""} ·{" "}
                      {waiting ? `${waiting} to decide` : "Nothing to decide"}
                    </>
                  ) : (
                    "No shots yet"
                  )}
                </span>
              </p>
            </div>
            <div className="olf-head-actions">
              {ids.length && jobs && onAdd && !scene ? (
                // Only while there is something to render: approved keyframes with no video, or stale takes.
                <div className="olf-direct-todo" data-testid="batch-actions">
                  <BatchButtons batches={offers} off={locked || Object.keys(busy).length > 0} quiet onBatch={onBatch} />
                </div>
              ) : null}
              <WorldDoor show={show} onOpen={() => onRoute(worldRoute())} />
              {ids.length ? (
                // A fixed width, so the button does not grow when the cut's length arrives.
                <button type="button" className="ghost olf-play-cut" onClick={() => (cut && !cut.clips.length ? null : playNext(), go("cut"))} data-testid="direct-play-cut">
                  <DockIcon d={DOCK_ICON.start} />
                  {cut && !cut.clips.length ? "Full cut" : "Play cut"}
                  {cut?.clips.length ? <span className="muted">{clockText(cut.duration)}</span> : null}
                </button>
              ) : null}
              <TalkButton onTalk={onTalk} />
            </div>
          </header>
          {!ids.length && onAdd ? (
            <div className="olf-direct-todo" data-testid="direct-no-shots">
              <p className="muted">Paste a script to make its shots, or add one by hand.</p>
              <button type="button" className="run" disabled={locked} title={locked ? LOCKED : undefined} onClick={() => onAdd("script")} data-testid="script-open">
                Shot list from script
              </button>
            </div>
          ) : null}
          <Formats show={show} episode={episode} ctx={ctx} onOpen={(one) => onRoute({ view: "direct", episode: one, at: "" })} />
          {cards.length ? (
            <div className="olf-story-page">
              <Story show={show} episode={episode} ctx={ctx} onShot={(id) => go(id)} />
            </div>
          ) : null}
          <div className="olf-ggrid olf-direct-grid" data-frame={cardFrame(show, episode)} role="group" aria-label={cards.length ? "New scene" : "Shots"} onKeyDown={(event) => arrowFocus(event, ".olf-gcard")} data-testid="direct-grid">
            {rows.filter((row) => !cards.length && (!scene || scene.shots.includes(row.id))).map((row) => (
              <ShotCard key={row.id} show={show} id={row.id} label={shotNumber(ids, row.id)} state={row.state} words={row.words} take={row.take} working={row.working} cut={cut} inCut={row.inCut} notes={noted(row.id)} steps={steps} onOpen={() => go(row.id)} />
            ))}
            {onAdd ? <AddCard label={cards.length ? "New scene" : "Add shot"} off={locked ? LOCKED : ""} onAdd={() => onAdd("shot")} testId="add-shot" /> : null}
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
export function ShotCard({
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
  planned = false,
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
  /** On the plan of the show: with no picture the card has the action in words, and nothing to decide. */
  planned?: boolean;
  onOpen: () => void;
}) {
  const shot = show.shots[id];
  const still = filmKeyframe(show, id, undecidedTake(show, id)?.id); // one press approves this take: it is on the card
  const { filter, defs } = useGradeFilter(cut?.clips.find((clip) => clip.shot === id)?.matrix);
  const outside = Boolean(cut?.clips.length) && !inCut && Boolean(filmTake(show, id)); // a shot with no approved take is never in the film, and an empty cut leaves no shot out
  const noted = notes ? `${notes} ${notes === 1 ? "note" : "notes"}` : "";
  const missing = Boolean(still?.file && mediaMissing(show, still)) || Boolean(still && !still.file);
  // A shot staged in 3D shows its layout until it has a keyframe; a new layout has another hash in its URL.
  const layout = still ? "" : layoutUrl(show, id);
  const plain = words === REVIEW_LABELS.approved;
  const idea = planned && !still && !layout; // only words yet; they stay while its first picture is drawn
  const name = idea && !shot.title ? label : shotTitle(show, id); // the card has the words
  // What is said in place of "Mira speaks."; a voice from outside comes after the action that it is heard over.
  const seen = shownIn(show, id);
  const over = shot.dialogue?.length && !seen.includes(shot.dialogue[0].speaker) ? [shot.description] : [];
  const lines = idea ? [...over, ...spokenLines(show, shot.dialogue, seen)].join(" ") : "";
  const rest = [outside ? "Not in the cut" : "", noted, take?.stale ? "Stale" : "", missing ? "Missing still" : ""].filter(Boolean);
  return (
    <GridCard
      className={`olf-direct-card is-${working ? "working" : state}${idea ? " is-planned" : ""}`}
      name={name}
      facts={
        <>
          {idea ? [name === label ? "" : label, framingShort(shot.camera), shot.duration && `${+durationSeconds(shot.duration).toFixed(1)} s`].filter(Boolean).join(" · ") : label}
          {plain || idea ? null : (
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
      placeholder={(idea && (lines || shot.description)) || framingShort(shot.camera) || "No still yet"}
      steps={steps}
      mark={id}
      label={[label, ...(name === label ? [] : [name]), idea && !working ? "No picture yet" : words, ...rest].join(" · ")}
      describe={[shot.error || shot.description, coded(show) ? shotLabel(id) : "", take ? takeName(take.id) : ""].filter(Boolean).join(" · ")}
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
 * One shot: the viewer plays the take on screen (or shows the plan of a shot with none), the strip under its controls
 * picks another take of the shot, and Approve in the ⋯ menu (or `Enter` on the stage) approves and chooses it. On a narrow page
 * the drawer covers ⋯, so it has its own Approve. A press while a write of
 * this shot runs does nothing; only **Withdraw approval** in the ⋯ menu sets an approved take back to
 * draft. A read-only sample offers Make a copy in place of Approve. The description of the shot and its
 * characters are behind **About this shot** in the same menu, as the prototype's page has none.
 *
 * The control row also has the one render that the shot asks for (`nextRender`), with its price (COREPRODUC-1012). While an
 * agent's card offers that kind of take, it has the way to that card (`takeOffer`): the thread can be folded, or below the
 * drawer of a narrow page. A take that the director rejects here stays in the strip until the page closes, so the
 * rejection can be taken back; ⋯ takes back the one of a voice.
 */
function DirectShot({
  agent,
  main,
  film,
  aim,
  look,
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
  tools,
  onShot,
  onBack,
  backTo,
  onStage,
  onIssues,
  onEntry,
  onApprove,
  onWithdraw,
  joining,
  onUse,
  onDismiss,
  onReload,
  onCopy,
}: {
  agent: Threads;
  /** The talk in the middle; null: the threads of this shot are there, and the field of a new one. */
  main: MainTalk | null;
  /** The sounds of the saved cut. */
  film: Heard;
  /** The clip of a proposed color that the viewer goes to now. */
  aim?: OlfClip;
  /** The take of a proposal that goes on screen now. */
  look: { take: string } | null;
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
  /** Where Back goes, in words. */
  backTo: string;
  tools: ShotTools;
  /** Open the 3D stage of the shot. */
  onStage: () => void;
  onIssues: () => void;
  /** Open the page of a character, the place or a thing of the shot. */
  onEntry: (entry: string) => void;
  onApprove: (take: OlfTake) => void;
  /** Set the approved take back to draft, as the editor's toggle does. */
  onWithdraw: (take: OlfTake) => void;
  /** Put an approved take in the film, at the place of its shot; `joining` while that runs. */
  onUse: (takes: OlfTake[]) => void;
  joining: boolean;
  onDismiss: () => void;
  onReload?: () => void;
  onCopy?: () => void;
}) {
  const review = reviewTakes(show, id);
  const compared = pair ? [pair.made, pair.old].flatMap((take) => show.takes[take] || []) : []; // also a still of a shot with videos
  const asked = useRef<string[] | null>(null); // the takes from before the render that this page started
  const every = (show.shots[id]?.takes || []).join(" ");
  const [kept, setKept] = useState<string[]>(look ? [look.take] : []); // rejected here, or shown from a proposal
  const extra = [...compared, ...kept.flatMap((take) => show.takes[take] || [])].filter((take, n, all) => take.kind !== "audio" && !review.includes(take) && all.indexOf(take) === n);
  const takes = [...extra, ...review];
  // The take the shot's state is about: the chosen one when a passed-over draft is only a note.
  const [shownId, setShownId] = useState(() => shotDecision(show, id, cut, working).take?.id || "");
  const shown = takes.find((take) => take.id === shownId) || takes[0];
  const { prev, next } = neighbors(episode, id);
  const scene = episode.scenes.find((row) => row.shots.includes(id));
  const label = shotNumber(ids, id);
  const choice = (take: OlfTake) => show.shots[id]?.select?.[take.kind] === takeName(take.id);
  const state = shotDecision(show, id, cut, working);
  // A newer draft reopened the shot (not a take in work): its chosen take is not done, the director can keep it (Keep v1).
  const done = shown ? shown.status === "approved" && choice(shown) && (working || state.state !== "unapproved" || state.take?.kind !== shown.kind) : false;
  const readOnly = Boolean(show.read_only);
  // A color belongs to a clip: the first one in the cut that plays the take on screen (`takeCut` plays the same one).
  const plays = cut?.clips.filter((clip) => clip.take === shown?.id) || [];
  const used = cutTake(cut, id);
  const noColor = !used ? "This shot is not in the cut" : !plays.length ? `The cut plays ${takeName(used)} of this shot` : plays[0].missing ? "This clip has no file" : "";
  const [telling, setTelling] = useState(false); // About this shot
  const { error: broken, description, dialogue } = show.shots[id] || {};
  const info = [description, ...spokenLines(show, dialogue, shownIn(show, id))].filter(Boolean);
  const stage = useStage(Boolean(main));
  const viewing = stage.open;
  const shell = stage.root;
  // A color to see, two takes to compare, a new take: the drawer of a narrow page opens for them, at each press. Bug
  // fixed (COREPRODUC-1012, found in a review): the second Show v1 or Compare of a visit did nothing on a phone.
  const wanted = Boolean(aim || look || pair || grading.opened);
  useEffect(() => {
    if (wanted) stage.set(true);
  }, [wanted, aim, look, pair, stage.narrow]); // eslint-disable-line react-hooks/exhaustive-deps -- when it is asked for, not at each change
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
  // The render that this page started is ready: its first new take goes on screen, or Approve is about the one before
  // (COREPRODUC-558). A take that an agent or another window made waits in the strip.
  useEffect(() => {
    const fresh = every.split(" ").find((take) => take && asked.current && !asked.current.includes(take));
    if (!fresh) return;
    asked.current = null;
    if (show.takes[fresh]?.kind !== "audio") pickTake(fresh);
  }, [every]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each new take
  useEffect(() => {
    if (!tools.busy) asked.current = null; // it ended, also with no take
  }, [tools.busy]);
  useEffect(() => {
    if (!look) return;
    setKept((old) => [...old, look.take]);
    pickTake(look.take);
    opened.current = performance.now(); // a second press of Show decides nothing
    shell.current?.querySelector<HTMLElement>("[data-viewer]")?.focus({ preventScroll: true }); // Enter approves it
  }, [look]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each press
  const wants = readOnly ? null : nextRender(show, id);
  const offered = wants && takeOffer(show, agent.threads, agent.tree, id, wants.kind);
  const step = offered ? null : wants; // one price on the page: the agent's card has it
  const render = useNextStep({ show, id, step, tools: { ...tools, onRender: (...args) => ((asked.current = every.split(" ")), tools.onRender(...args)) }, onIssues, onStage, onPlan: main ? undefined : onBack });
  const makes = wants?.kind === "audio" ? "voice" : wants?.kind;
  const nextUp = offered ? (
    <span className="olf-next" data-wide="1" data-testid="next-offer">
      <span className="olf-next-why" role="status">
        {offered.rendering ? `The ${makes} that an agent proposed renders now.` : `An agent proposes the next ${makes}.`}
      </span>
      <button type="button" className="ghost olf-small" onClick={() => (stage.narrow && stage.set(false), offered.thread === main?.id ? toMessage(offered.message) : agent.goTo(offered.thread))} data-testid="next-card">
        See the proposal
      </button>
    </span>
  ) : (
    render.button
  );
  // The newest voice waits for a decision: no picture shows it.
  const voices = takesOf(show, id, "audio");
  const waits = voices.length > 0 && !readOnly && !["approved", "rejected"].includes(voices[0].status || "");
  const spoken = waits ? <VoiceLine show={show} take={voices[0]} off={pending || tools.locked} onApprove={onApprove} onReject={tools.onReject} /> : null;
  // Escape takes back the question about money before the page takes it (back to the grid).
  const asks = render.open;
  const escape = useRef(render.close);
  escape.current = render.close;
  useEffect(() => {
    if (!asks) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if ((event.target as HTMLElement).closest?.("[role=dialog], [role=menu], .olf-composer")) return;
      event.preventDefault();
      event.stopPropagation();
      escape.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [asks]);
  // The pressed button went away (the question, or its end): the focus goes to the one that came, never to the page body.
  const turn = [asks, tools.busy, step?.kind, step?.again].join(" ");
  const turned = useRef(turn);
  useEffect(() => {
    if (turned.current === turn) return;
    turned.current = turn;
    if (asks || (document.activeElement && document.activeElement !== document.body)) return;
    (shell.current?.querySelector<HTMLElement>('.olf-next .run') || shell.current?.querySelector<HTMLElement>("[data-viewer]"))?.focus({ preventScroll: true });
  }, [turn]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each change
  const lost = Boolean(shown && mediaMissing(show, shown)); // nobody can see it, so nobody approves it
  const approver = state.words === "Approved" ? state.take?.extensions?.["x-vinci"]?.approved_by : ""; // the director was away
  const off = !shown ? "This shot has no take yet." : working ? "A take of this shot is in work." : lost ? "This take has no file. Ask for a new one in a note." : readOnly ? "This sample is read-only." : "";
  const opened = useRef(0);
  useEffect(() => {
    opened.current = performance.now();
  }, []);
  // A reload failed after an approval: the page is old, so Try again takes the place of Approve.
  const stale = Boolean(failed && onReload);
  // The approved take's button goes away (or Try again takes its place): the focus moves on, never to the page body.
  useEffect(() => {
    if ((done || stale) && (document.activeElement === document.body || !document.activeElement)) {
      (shell.current?.querySelector<HTMLElement>('[data-testid="direct-reload"]') || shell.current?.querySelector<HTMLElement>("[data-viewer]"))?.focus({ preventScroll: true }); // a low window: the picture stays where it is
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
  const approves = Boolean(shown) && stage.narrow && !readOnly && !done && !lost && !stale; // Approve is in the slot
  const decide = shown || wants ? (
    <span className="olf-direct-decide" data-testid="direct-decide">
      {/* The words first and the button last: the slot is right-aligned, so Approve never moves (review round 4). */}
      {off && !wants && !(readOnly && onCopy) ? (
        <span className="muted olf-small-text olf-direct-said" title={off}>
          {off}
        </span>
      ) : null}
      {/* Live regions that stay while the shot is open, so a change in them is read out. */}
      <span className="sr-only" role="status" data-testid="direct-done">
        {shown && done && !lost ? `✓ Approved ${takeName(shown.id)}` : ""}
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
      ) : !shown || done || lost || stale ? null : !stage.narrow ? (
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
      {approves || pending || stale ? null : nextUp}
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
          const words = take.status === "approved" ? "Approved" : take.status === "rejected" ? "Rejected" : "Unapproved";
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
                <StateText state={take.status === "approved" ? "approved" : take.status === "rejected" ? "missing" : "unapproved"}>{words}</StateText>
                {take.stale ? <StalePill /> : null}
              </span>
            </button>
          );
        })}
      </div>
    ) : null;
  const asking = staleTakes(show, id);
  const old = shown?.stale ? shown : asking[0]; // what the quiet line is about
  const place = placed(homeOf(show, episode.id, id), label);
  const title = shotTitle(show, id) || label;
  const names = (clip: OlfClip) => ({ n: shotNumber(ids, clip.shot).slice(5), words: `${shotNumber(ids, clip.shot)} · ${shotTitle(show, clip.shot)}` });
  const back = <BackButton label={backTo} onBack={onBack} />;
  const stepTo = (to: string, via: string) => {
    stage.keep();
    onShot(to, via);
  };
  const standing = (
    <span title={state.words.endsWith("cut unchanged") ? `The film still plays ${takeName(cutTake(cut, id) || "")}. Use in film, in ⋯, changes that.` : undefined}>
      <StateText state={state.state} testId="direct-shot-state">
        {state.words}
        {approver ? ` by ${approver}` : ""}
      </StateText>
    </span>
  );
  const menu = (
    <PageMenu
      label="Shot actions"
      actions={[
        shown && !readOnly && !done && { words: verb, testId: "direct-approve-menu", hint: "Enter", off: off || (viewing ? "" : "Open the picture above first") || (pending ? "An approval of this shot is being saved" : ""), run: approve },
        // Approved, and the film plays another take or none: approved before COREPRODUC-1022, or changed since.
        shown && !readOnly && Boolean(cut) && !plays.length && filmTake(show, id) === shown && { words: "Use in film", testId: "direct-use", off: pending || joining ? "This shot is being saved" : "", run: () => onUse([shown]) },
        gradeAction(grading, plays[0], noColor),
        shown && !readOnly && shown.status === "approved" && { words: "Withdraw approval", testId: "direct-withdraw", off: pending ? "An approval of this shot is being saved" : "", run: () => onWithdraw(shown) },
        shown && !readOnly && shown.status !== "approved" && { words: shown.status === "rejected" ? "Take back the rejection" : "Reject", testId: "direct-reject", off: pending ? "An approval of this shot is being saved" : "", run: () => (setKept((old) => [...old, shown.id]), tools.onReject(shown)) },
        !readOnly && voices[0]?.status === "rejected" && { words: `Take back the rejection of ${takeName(voices[0].id)}`, testId: "direct-voice-back", off: pending ? "An approval of this shot is being saved" : "", run: () => tools.onReject(voices[0]) },
        info.length > 0 && { words: telling ? "Hide the description" : "About this shot", testId: "direct-about", run: () => setTelling(!telling) },
        { words: "Stage in 3D", testId: "direct-stage", run: onStage },
      ]}
    />
  );
  const told = (
    <>
      {broken ? <p className="olf-error" data-testid="direct-shot-error">{broken}</p> : null}
      {telling ? info.map((line, i) => <p key={i} className="olf-direct-desc" data-testid={i || !description ? "direct-line" : "direct-desc"}>{line}</p>) : null}
    </>
  );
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
        if (event.repeat || pressedAt() - opened.current < ARM_MS) return console.info("[shows] direct Enter ignored", { repeat: event.repeat });
        approve();
      }}
    >
      <TakeViewer
        agent={agent}
        main={main}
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
        line={`${label} · ${title}`}
        pane={(player) => (
          <StagePane
            stage={stage}
            back={back}
            eyebrow={<ShotNames show={show} shot={id} onEntry={onEntry} />}
            title={title}
            label="Viewer"
            closes={Boolean(main) || stage.narrow}
            line={main ? <>{stage.narrow ? null : `${label} · `}{standing}</> : undefined} // the drawer's bar has the shot
            more={
              <>
                <span className="olf-direct-steps">
                  <button type="button" className="olf-x" disabled={!prev} onClick={() => prev && stepTo(prev, "prev")} aria-label="Previous shot" data-testid="direct-prev">
                    ‹
                  </button>
                  <button type="button" className="olf-x" disabled={!next} onClick={() => next && stepTo(next, "next")} aria-label="Next shot" data-testid="direct-next">
                    ›
                  </button>
                </span>
                {main ? menu : null}
              </>
            }
          >
            {main ? told : null}
            {player}
          </StagePane>
        )}
        head={
          main ? (
            <TalkHead agent={agent} show={show} talk={main} stage={stage} shown={viewing} />
          ) : (
            <PanelHead title={title} state={standing} place={place}>
              {menu}
            </PanelHead>
          )
        }
        intro={
          <>
            {told}
            {/* A narrow page with its drawer closed: the render is here, or nobody sees it. */}
            {(wants || spoken) && stage.narrow && !stage.open ? (
              <div className="olf-next-bar">
                {nextUp}
                {render.box}
                {spoken}
              </div>
            ) : null}
          </>
        }
        actions={decide}
        between={
          <>
            {render.box}
            {spoken}
            {old && !readOnly ? <StaleNote show={show} take={old} others={asking.filter((take) => take.id !== old.id)} locked={tools.locked} className="olf-stale-line" keep={`Keep ${takeName(old.id)}`} onExplain={tools.onExplain} onKeep={tools.onKeep} /> : null}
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

/**
 * The 3D stage of a shot (the scene lab), in the place of its page and at an address of its own (COREPRODUC-1012).
 * **Use** of a try goes back to the shot: its next keyframe follows that layout.
 */
function ShotStage({ show, id, label, tools, onBack }: { show: OlfShow; id: string; label: string; tools: ShotTools; onBack: () => void }) {
  return (
    <div className="olf-shot-stage" data-testid="shot-stage" data-shot={id}>
      <header>
        <p className="olf-eyebrow">
          <BackButton label={label} onBack={onBack} />
          <span>{`${label} · ${shotTitle(show, id)}`}</span>
        </p>
        <h1>Stage in 3D</h1>
      </header>
      <ShotView show={show} id={id} {...tools} onStaged={onBack} />
    </div>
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
  main,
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
  line,
  pane,
  head,
  intro,
  actions,
  between,
  side,
}: {
  agent: Threads;
  main: MainTalk | null;
  film: Heard;
  show: OlfShow;
  shot: string;
  /** Unset: the shot has no take. */
  take?: OlfTake;
  /** The words below the plan of a shot with no take. */
  line: string;
  /** The takes this page can show; a mark on another one opens it (`onTake`). */
  takes: OlfTake[];
  onTake: (id: string) => void;
  /** Two takes to compare: each plays in the place of their clip, and a change keeps the second. */
  pair: TakePair | null;
  cut: OlfCut | null;
  label: string;
  names: Parameters<typeof Player>[0]["names"];
  stage: Stage;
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
  const list = main ? [main.thread || []].flat() : pageThreads(agent.threads, agent.tree, (cite) => cite.shot === shot, (one) => (one.kind === "entry" ? shot in one.clips : one.kind !== "film" && proposalShot(one) === shot), shot);
  // A voice is on no take of the picture: it plays with the one on screen, else with the one in the cut.
  const viewed = (note: OlfNote) => takes.find((other) => other.id === note.take) || (note.sound && (soundSpan(sounds(one), note) ? take : takes.find((other) => other.id === cutTake(cut, note.shot))));
  return (
    <Marked
      agent={agent}
      show={show}
      stage={stage}
      home={main?.id}
      viewing={stage.open}
      head={head}
      intro={main ? main.said :
        <>
          {intro}
          {!take && !list.length && agent.on && !show.read_only ? (
            <p className="olf-hint" data-testid="shot-first">
              Say what you want to see, or draw the first keyframe.
            </p>
          ) : null}
        </>
      }
      where="this shot"
      about={main ? main.about : label.split(" · ")[0]}
      heading={main?.heading}
      foot={main?.foot}
      quiet={!take}
      list={list}
      notes={main ? main.notes : agent.notes.filter((note) => note.shot === shot)}
      cut={(note) => {
        const other = viewed(note);
        return other ? takeCut(show, other, inPlace(show, cut, pair, other), real(note.take)) : main?.cut(note) || null;
      }}
      sounds={sounds}
      view={one}
      clock={clock}
      place={main ? `thread:${main.id}` : shot}
      at={shot}
      side={side}
      onGo={(note, at) => {
        if (main && !viewed(note)) return stage.bring(), main.go(note); // of another shot
        if (main) stage.set(true);
        goTo(note.take, at);
      }}
    >
      {({ player, write }) =>
        pane(
          !take ? (
            <ShotPlan show={show} id={shot} label={label} line={line} actions={actions} between={<>{write}{between}</>} />
          ) : (
            // A stale take has its own line below the picture.
            <Player show={show} cut={one} clock={clock} captions={captions} label={label} names={names} {...player} actions={<>{player.actions}{actions}</>} between={<>{write}{between}</>} />
          ),
        )
      }
    </Marked>
  );
}

/**
 * The words on the chip of a citation that is not sent yet: its place, its take and its second.
 *
 * Args:
 *   shown: What a viewer plays for it, or null.
 *   heading: The words of a shot's place; unset: the page says them.
 *   at: Where a sound starts in `shown`.
 */
export function draftChip(one: OlfDraftCite, shown: OlfCut | null, heading?: (shot: string) => string, at = one.time): string {
  if (one.sound) return `${heading ? soundPlace(one, heading) : ""}${soundName(one.sound)} · ${clockText(at)}`;
  const start = (shown && draftStart(shown, one)) ?? one.time;
  const time = one.kind === "video" ? ` · ${clockText(start)}${one.end != null ? `–${clockText(start + one.end - one.time)}` : ""}` : "";
  return `${heading ? `${heading(one.take.slice(0, one.take.lastIndexOf("/")))} · ` : ""}${takeName(one.take)}${time}${one.mark ? ` · ${one.mark.kind}` : ""}`;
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
  at = place,
  full = false,
  trial = false,
  heading,
  side,
  home,
  stage,
  viewing,
  head,
  intro,
  where,
  about,
  quiet = false,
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
  /** No words about notes: how to cite, and that there are none yet. */
  quiet?: boolean;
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
  /** The draft's page: the shot, `cut:<episode>`, or `thread:<id>`. */
  place: string;
  /** What the panel shows, for an agent that moves the view: the shot. */
  at?: string;
  /** The full cut: a citation also keeps its place in the cut. */
  full?: boolean;
  /** It plays a proposed film: a citation has no place in the film that is saved. */
  trial?: boolean;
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
  /** Put citations in the note. The talk comes back for them when the panel has the whole page, and then its field can have the focus. */
  const add: typeof composer.add = (cite, focus, words) => {
    if (!stage.wide) return composer.add(cite, focus, words);
    stage.grow(false);
    if (focus) window.setTimeout(() => composer.box.current?.focus({ preventScroll: true }), 0);
    return composer.add(cite, false, words);
  };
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
      ...(full && !trial ? { cut: { episode: view.episode, clip: at.clip.index, time } } : {}),
      ...(mark ? { mark } : {}),
    };
  };
  const cite = (focus: boolean, mark?: OlfDraftCite["mark"]) => {
    const one = frame(mark);
    if (one) add([one], focus);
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
      ...(full && !trial ? { cut: { episode: view.episode, clip: clip.index, time: at } } : {}),
      ...(range.mark ? { mark: range.mark } : {}),
    }));
  };
  /** Cite the open range; nothing when the composer refuses it. */
  const citeRange = (focus: boolean) => {
    if (!range) return;
    const cites = rangeCites();
    if (!cites.length) return console.warn("[shows] no picture to cite in this range", { from: range.from / fps, to: range.to / fps });
    if (add(cites, focus)) closeRange(false);
  };
  // A dictation is about what is on screen when it starts, as `C` would cite it: the open range, else the frame.
  const voice = useVoice(composer, () => (!viewing ? { cites: [], used: () => undefined } : range ? { cites: rangeCites(), used: () => closeRange(false) } : { cites: [frame()].filter((one) => one !== null), used: () => undefined }));
  useOneSound(voice.on, voice.stop);
  useEffect(() => {
    if (voice.on) stage.grow(false); // the words come in the note
  }, [voice.on]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each dictation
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
    add({ take: take.id, output: take.output, kind: still ? "keyframe" : "video", time, until: still ? 0.001 : time + 1 / fps, ...(full && !trial ? { cut: { episode: view.episode, clip, time: at } } : {}), sound: soundRef(sound) }, focus);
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
  const { track, stop: stopSound } = useSoundTrack({ show, cut: view, sounds: onView, clock, numbers, onCite: writable ? citeSound : undefined });
  // An agent reads this screen and shows a moment on it (shows-view.tsx).
  const work = voice.on ? "dictates a note" : trial ? "looks at a proposed film" : clock.playing ? "plays the film" : range ? "marks a range" : uploads.length ? "adds a file" : draft.text.trim() || draft.cites.length || draft.files.length ? "writes a note" : "";
  useOnScreen(
    full ? "cut" : at,
    () => {
      const on = clipAt(view, Math.min(clock.time, Math.max(view.duration - 0.001, 0)));
      const thread = draft.thread || home || document.activeElement?.closest<HTMLElement>("[data-thread]")?.dataset.thread;
      if (!on || !viewing) return { thread, work };
      const second = on.clip.kind === "video" ? on.offset : 0;
      return { take: on.clip.take, time: full ? clock.time : second, ...(full ? { take_time: second, clip: on.clip.index } : {}), playing: clock.playing, thread, work };
    },
    ({ take = "", time, play }) => {
      const note = { take } as OlfNote;
      const shown = full ? view : cut(note); // a second of the film names no take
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
    <>
    <Split
      stage={stage}
      root={root}
      onFocus={(event) => void (held.current = event.target.closest(".olf-marks, .olf-notes") && event.target)}
      onBlur={() => void (held.current = null)}
      onKeyDown={(event) => {
        // Escape stops a sound or closes the range before the page takes it (back to the grid); fields keep their own.
        if (event.key !== "Escape" || !(range || stopSound) || (event.target as HTMLElement).closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu]")) return;
        event.preventDefault();
        event.stopPropagation();
        stopSound ? stopSound() : closeRange(true);
      }}
      talk={
        <>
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
          quiet={quiet}
          intro={
            home ? intro : (
              <>
                {intro}
                {writable && !quiet ? <CiteHint space={Boolean(voice.onSpace)} /> : null}
              </>
            )
          }
          composer={
            writable && !gone ? (
              <ComposerBox
                show={show}
                composer={composer}
                threads={agent}
                about={about}
                chip={(one) => {
                  const shown = cut({ ...one, id: "draft" } as unknown as OlfNote);
                  const heard = one.sound && shown ? spanOf(one as unknown as OlfNote, shown)?.[0] : undefined;
                  return draftChip(one, shown, home || (one.cut && !one.sound) ? heading : undefined, heard);
                }}
                voice={voice}
                onSend={() => (voice.on ? voice.stop() : void composer.submit(agent, view.episode, () => frame(), full || home ? "" : place))} // the words of a dictation are read before they go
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
        </>
      }
    >
      {viewing ? children({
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
      }) : null}
    </Split>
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
    </>
  );
}

/**
 * The full cut in the one viewer: each saved clip occurrence in order, and the way to its file (**Export film**). Approve
 * on the page of a shot puts its take in the film. A shot that was approved before that did so (COREPRODUC-1022) can join
 * it here. An empty cut shows the shots in episode order, and each opens its shot. A cut that did not load says so and
 * offers Try again.
 */
function DirectCut({
  agent,
  main,
  film: heard,
  trial,
  length = [0, 0],
  used,
  onEndTrial,
  aim,
  show,
  episode,
  ids,
  cut: saved,
  grading,
  copying,
  onCopy,
  error,
  onRetry,
  onShot,
  joining,
  onUse,
  exporting,
  onExport,
  onBack,
}: {
  agent: Threads;
  /** The talk in the middle; null: the threads of this film are there, and the field of a new one. */
  main: MainTalk | null;
  /** The sounds of the saved cut. */
  film: Heard;
  /** The proposed film that plays in place of the saved one, or null; its length before and after, if Use it saved it, and the way back. */
  trial: FilmPreview | null;
  length?: [number, number];
  used: boolean;
  onEndTrial: () => void;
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
  /** Put approved takes in the film; `joining` while that runs. */
  onUse: (takes: OlfTake[]) => void;
  joining: boolean;
  /** The export that runs, or null, and the dialog that starts one. */
  exporting: { stage: string; since: number } | null;
  onExport: () => void;
  onBack: () => void;
}) {
  const cut = trial || saved;
  const film = trial || heard;
  const clock = useClock(cut?.duration || 0);
  useEffect(() => {
    if (!trial) return;
    clock.setTime(trial.from);
    clock.setPlaying(true);
    return () => clock.setPlaying(false); // the film as it is waits at the same second
  }, [trial]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each preview
  const running = useExportLabel(exporting);
  const stage = useStage(Boolean(main));
  const playable = Boolean(cut?.clips.length);
  useEffect(() => {
    if (stage.plays && playable) clock.setPlaying(true); // a press on Play opened this page
  }, [playable]); // eslint-disable-line react-hooks/exhaustive-deps -- once, when the cut is there
  const viewing = stage.open;
  const here = cut ? clipAt(cut, Math.min(clock.time, Math.max(cut.duration - 0.001, 0)))?.clip : undefined;
  useEffect(() => {
    if (!aim) return;
    clock.setPlaying(false);
    if (here?.index !== aim.index) clock.setTime(clipStart(aim));
  }, [aim]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each preview
  const wanted = Boolean(aim || grading.opened || trial); // a color or a film to see: the drawer of a narrow page opens for it, at each press
  useEffect(() => {
    if (wanted) stage.set(true);
  }, [wanted, aim, trial, stage.narrow]); // eslint-disable-line react-hooks/exhaustive-deps -- when it is asked for, not at each change
  // The panel goes with the playhead while nothing is changed in it; an unsaved color stays on its clip.
  const follows = grading.clip && !grading.dirty && !grading.saving && here && !here.missing && here.index !== grading.clip.index;
  useEffect(() => {
    if (follows) grading.open(here, undefined, false);
  });
  const place = placed(homeOf(show, episode.id), "Full cut");
  const names = (clip: OlfClip) => ({ n: shotNumber(ids, clip.shot).slice(5), words: `${shotNumber(ids, clip.shot)} · ${shotTitle(show, clip.shot)}` });
  const back = <BackButton label={movieScenes(show, episode.id).length ? "All scenes" : "All shots"} onBack={onBack} />;
  const counts = cut?.clips.length ? `${cut.clips.length} ${cut.clips.length === 1 ? "clip" : "clips"} · ${clockText(cut.duration)}` : "";
  const menu = <PageMenu label="Cut actions" actions={trial ? [] : [here && gradeAction(grading, here, here.missing ? "This clip has no file" : "")]} />;
  const own = (note: OlfNote) => Boolean(cut) && (noteStart(cut!, note) !== null || (Boolean(note.sound) && inCut(cut, note))); // it is about this film
  /** This film plays it. The other notes of a talk go to a place of their own. */
  const plays = (note: OlfNote) => !main || !note.take || (Boolean(cut) && (note.sound ? soundSpan(film.sounds, note) : noteStart(cut!, note)) !== null);
  /** The page: the talk, and the film (or why there is none) in the panel. */
  const page = (film: { view: OlfCut; sounds: readonly OlfSound[] }, pane: (view: MarkedView) => ReactNode) => {
    const first = stillOf(show, film.view.clips[0]?.shot);
    return (
      <ReviewPage stage={stage} still={stillOf(show, here?.shot) || first} shown={viewing} bar={<StageBar back={back} still={first} title={trial ? "Preview" : "Full cut"} line={placed(homeOf(show, episode.id), counts)} open={viewing} onToggle={() => stage.set(!viewing)} />}>
        <Marked
          agent={agent}
          show={show}
          home={main?.id}
          list={main ? [main.thread || []].flat() : pageThreads(agent.threads, agent.tree, (cite) => inCut(cut, cite), (one) => (one.kind === "entry" ? Object.keys(one.clips).some((shot) => one.clips[shot] && shot.startsWith(`${episode.id}/`)) : one.kind === "film" ? one.episode === episode.id : one.episode === episode.id && Boolean(one.at)))}
          intro={main?.said}
          notes={main ? main.notes : agent.notes.filter(own)}
          cut={(note) => (plays(note) ? film.view : main?.cut(note) || null)}
          sounds={(shown) => (shown === film.view ? film.sounds : [])}
          view={film.view}
          clock={clock}
          place={main ? `thread:${main.id}` : `cut:${episode.id}`}
          full
          trial={Boolean(trial)}
          stage={stage}
          viewing={viewing}
          where="this cut"
          about={main ? main.about : "the full cut"}
          foot={main?.foot}
          head={
            main ? (
              <TalkHead agent={agent} show={show} talk={main} stage={stage} shown={viewing} />
            ) : (
              <PanelHead title="Full cut" state={<span className="olf-direct-state">{counts}</span>} place={place}>
                {menu}
              </PanelHead>
            )
          }
          heading={main ? main.heading : (shot) => shotNumber(ids, shot)}
          side={
            grading.opened && cut ? (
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
          onGo={(note, at) => {
            if (!plays(note)) return stage.bring(), main?.go(note);
            if (main) stage.set(true);
            clock.setPlaying(false);
            clock.setTime(at);
          }}
        >
          {pane}
        </Marked>
      </ReviewPage>
    );
  };
  const where = coded(show) && !isMovie(show) ? `${episodeName(show, episode)} · ${codeOf(episode)}` : episodeName(show, episode);
  // No cut to play: the panel says why, or with no talk the one column of the page.
  const bare = (content: ReactNode) =>
    main ? (
      page({ view: NO_CUT, sounds: [] }, () => (
        <StagePane stage={stage} back={back} eyebrow={where} title="Full cut" label="Viewer" closes>
          {content}
        </StagePane>
      ))
    ) : (
      <>
        <PanelHead back={back} title={place} place="" />
        {content}
      </>
    );
  if (!cut) return bare(<CutPending error={error} onRetry={onRetry} />);
  // Approved, and not in the film. Not a shot that a proposed film took out: the director wanted that (COREPRODUC-1023).
  const out = new Set(agent.threads.flatMap((thread) => thread.messages.flatMap(({ proposal }) => (proposal?.kind === "film" ? proposal.changes.map((one) => one.out) : []))));
  const missed = show.read_only || trial ? [] : ids.flatMap((id) => (cutTake(cut, id) || out.has(id) ? [] : filmTake(show, id) || []));
  const left = missed.length > 4 ? `${missed.length} shots` : andList(missed.map((take) => shotNumber(ids, take.id.slice(0, take.id.lastIndexOf("/")))));
  const join = missed.length ? (
    <button type="button" className={cut.clips.length ? "ghost olf-small" : "run"} aria-disabled={joining} onClick={() => joining || onUse(missed)} data-testid="direct-use-approved">
      {joining ? "Saving…" : `Put ${missed.length === 1 ? "it" : "them"} in the film`}
    </button>
  ) : null;
  if (cut.clips.length)
    return page({ view: cut, sounds: film.sounds }, ({ player, write }) => (
            <StagePane
              stage={stage}
              back={back}
              eyebrow={where}
              title={trial ? "Preview" : "Full cut"}
              label="Viewer"
              closes={Boolean(main) || stage.narrow}
              more={trial ? null :
                <>
                  <button type="button" className="run olf-small" onClick={onExport} data-testid="direct-export">
                    {running || "Export film"}
                  </button>
                  {main ? menu : null}
                </>
              }
            >
              <Player show={show} cut={cut} clock={clock} captions={film.captions} label={place} names={names} recover={{ label: "Open shot", run: (clip) => onShot(clip.shot) }} changed={trial?.marks} {...player} between={
                  <>
                    {trial ? <PreviewLine length={length} used={used} onBack={onEndTrial} /> : null}
                    {write}
                    {join ? (
                      <p className="olf-stale-line" data-testid="direct-left-out">
                        <span>
                          {left} {missed.length === 1 ? "is" : "are"} approved, but not in the film.
                        </span>
                        {join}
                      </p>
                    ) : null}
                    <GradeLine grading={grading} />
                  </>
                } />
            </StagePane>
    ));
  return bare(
        <div className="olf-direct-empty" data-testid="direct-cut-empty">
          <p>{missed.length ? `No film yet. ${left} ${missed.length === 1 ? "is" : "are"} approved.` : "No film yet. Approve a shot, and it goes in the film at its place in the story."}</p>
          {join}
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
                  {coded(show) ? <code>{shotLabel(id)}</code> : <span className="muted">{shotTitle(show, id)}</span>}
                  <button type="button" className="ghost olf-small" onClick={() => onShot(id)} aria-label={`Open ${shotNumber(ids, id)}`} data-testid="direct-open-shot">
                    Open shot
                  </button>
                </li>
              );
            })}
          </ol>
        </div>,
  );
}
