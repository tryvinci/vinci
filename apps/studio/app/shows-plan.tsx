"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { type OlfBatch, type OlfEntry, type OlfEpisode, type OlfPlan, type OlfScene, type OlfShow, type OlfTake, type OlfThread, type ThreadTree, andList, cardFrame, costText, entriesToDraw, entryName, episodeShots, issueCounts, mediaUrl, onlyHeard, openErrors, readyJobs, sheetsOf, takesOf, unanimatedShots, undecidedTake, undrawn as undrawnPeople } from "../lib/shows";
import { type GridContext, episodeSteps, sceneWords, shotSteps, tally } from "../lib/shows-grids";
import { heldBy } from "../lib/shows-take";
import { coded, episodeLine, episodeName, movieScenes, sceneCall, thing } from "../lib/shows-words";
import { plainShots, shotDecision, shotNumber } from "../lib/shows-assets";
import { olf, planBatch, send } from "./shows-api";
import { ShotCard, arrowFocus } from "./shows-direct";
import { GridCard } from "./shows-grids";
import { type Stage, StagePane } from "./shows-review";
import { PriceBox, SpendButtons, press as once, useSpend } from "./shows-spend";
import { RefView } from "./ui/ref-thumb";
import { topWindow } from "./url-part";

/**
 * The plan of a show beside the talk that writes it (COREPRODUC-1013): the page of the start thread has it in the place
 * of the takes. Nothing here changes a value: the person says it in the talk. The one button is the next step that
 * makes something (`usePlanStep`).
 */

/** `POST /olf/cast`: the characters and things to draw, each with its price or why it cannot. */
export type OlfCast = OlfPlan & { characters: { character: string; name: string; model: string; amount: number; made: boolean; error: string }[]; running: boolean; /** The entries that are drawn now, also by another window. */ drawing?: string[] };
/** What the person confirmed: the characters of a dry run, the first pictures or the videos of an episode, or the takes to approve. */
export type PlanWork = { kind: "cast"; cast: OlfCast; /** Only these of the world (COREPRODUC-1024). */ entries?: string[] } | { kind: "pictures" | "videos"; episode: string; batch: OlfBatch } | { kind: "approve"; takes: OlfTake[] };
/** The work of a plan that this page runs (`words`), or why a part of it failed (`error`). */
export type PlanState = { words: string; error: string; /** The entries of the work. */ entries?: string[] };

type Offer = OlfPlan & { /** Unset: the step makes nothing, so the press says what it does. */ work?: PlanWork; running?: boolean };

/** The dry run of the characters and things as a price with one row for each. */
async function castPrice(path: string, entries?: string[]): Promise<Offer> {
  const cast = await olf<OlfCast>("/cast", send("POST", { path, entries, dry_run: true }));
  const ready = cast.characters.filter((row) => !row.error);
  if (!ready.length && cast.characters.length) throw new Error(cast.characters[0].error);
  return { work: { kind: "cast", cast, entries }, running: cast.running, total: cast.total, unpriced: cast.unpriced, plan: ready.map((row) => ({ node: row.name, model: row.model, amount: row.amount })), notes: cast.characters.filter((row) => row.error).map((row) => `${row.name}: ${row.error}`) };
}

/** The dry run of an episode's first pictures, or of its videos from the approved ones, as a price with one row for each model. */
async function batchPrice(show: OlfShow, episode: string, kind: "pictures" | "videos"): Promise<Offer> {
  const batch = await planBatch(show.path, episode, kind === "videos" ? "animate" : "keyframes");
  const said = (words: string) => plainShots(episodeShots(show.episodes.find((ep) => ep.id === episode)), words);
  const ready = readyJobs(batch);
  if (!ready.length && batch.jobs.length) throw new Error(said(batch.jobs[0].error || ""));
  const rows = new Map<string, { node: string; model: string; amount: number; count: number }>();
  for (const row of ready.flatMap((job) => job.plan || [])) {
    const old = rows.get(row.model);
    rows.set(row.model, { node: kind === "videos" ? "Videos" : "Pictures", model: row.model, amount: (old?.amount || 0) + row.amount, count: (old?.count || 0) + 1 });
  }
  return { work: { kind, episode, batch }, total: batch.total, unpriced: batch.unpriced, own: batch.own, plan: [...rows.values()], notes: batch.jobs.filter((job) => job.error).map((job) => said(`${job.shot}: ${job.error}`)) };
}

/** `Low Tide`: the name of the episode of a step, when the show has more than one. */
function stepEpisode(show: OlfShow, id: string): string {
  if (show.episodes.length < 2) return "";
  const episode = show.episodes.find((row) => row.id === id);
  return episode?.title || (coded(show) ? `Episode ${Number(id.slice(1))}` : episodeName(show, episode));
}

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** `8 pictures`, `8 pictures and 1 video`: takes that wait for a decision. */
function waitingWords(takes: OlfTake[]): string {
  const videos = takes.filter((take) => take.kind === "video").length;
  return andList([takes.length - videos && counted(takes.length - videos, "picture"), videos && counted(videos, "video")].filter(Boolean) as string[]);
}

/**
 * The one next step of a plan with its price: first the characters with no picture, or with a drawn one whose words
 * changed, and the things of the shots with no picture, then the first pictures of an episode, the approval of these
 * pictures, their videos, the approval of the videos, and at the end the film itself. It waits while the agent works and
 * while a step runs. One that costs nothing starts with the first press; a paid one asks once more in the same place.
 *
 * Bug fixed (found in a review before the release, 0 reports, COREPRODUC-1041): only the page of the start thread had
 * it, so the next films of a campaign, and the rest after a reload, had no way to be drawn.
 *
 * It ended with the first pictures (COREPRODUC-1044, found in a real test, 0 reports): a person who said "I like them
 * all, make the videos" had to open each of 8 shots, approve it, and render it.
 *
 * Args:
 *   film: Only this episode, with the characters and things of its shots that have no picture; null: the first one that
 *     has such shots. Unset: the whole plan, on the page of the start thread.
 *   short: Its page is the one of the film: it has its name, and a button of its own for the videos (`BatchButtons`).
 *   scene: Only the shots of this scene of a movie are on the screen: the page has only their approval.
 *   onLook: The takes to approve are not on the screen (a phone with the plan closed, the scenes of a movie, a scene whose
 *     takes are all approved): show them, from this one. Nobody approves unseen ones.
 *   onPlay: Open the full cut of an episode whose shots all have an approved video. Unset: the page has a button for it.
 *   threads: The threads of the show, with their `tree`. A shot whose note its take does not answer waits for its change (`heldBy`), so the
 *     approval is for the others. When only such shots are left, the step says so and opens the first one.
 *   onNote: Open the page of a shot at that note.
 *   talking: The agent that writes the plan works now.
 *   busy: The renders that run, by shot, also of another window.
 *   work: What this page draws now.
 *   onDraw: Draw it, at the price that the person saw.
 *
 * Returns:
 *   button: For the head of the plan (on a phone: of the talk). box: The price and the questions, below it.
 */
export function usePlanStep({ show, film, short = false, scene, talking, busy, work, onDraw, onLook, onPlay, onIssues, threads, tree, onNote }: { show: OlfShow; film?: OlfEpisode | null; short?: boolean; scene?: OlfScene; talking: boolean; busy: Record<string, string>; work?: PlanState; onDraw: (work: PlanWork, total: number) => void; onLook?: (first: OlfTake) => void; onPlay?: (episode: string) => void; onIssues: () => void; threads: readonly OlfThread[]; tree: ThreadTree; onNote: (shot: string, thread: string) => void }): { button: ReactNode; box: ReactNode } {
  const undrawn = (ep?: OlfEpisode) => episodeShots(ep).filter((id) => !takesOf(show, id, "keyframe").length);
  const waiting = (ep?: OlfEpisode) => episodeShots(ep).flatMap((id) => undecidedTake(show, id) || []);
  const shotOf = (take: OlfTake) => take.id.slice(0, take.id.lastIndexOf("/"));
  const holders = new Map<OlfTake, OlfThread | undefined>(); // each take is looked up once: 3 ms for a show with 80 threads
  const holder = (take: OlfTake) => {
    if (!holders.has(take)) holders.set(take, heldBy(threads, tree, take));
    return holders.get(take);
  };
  const undecided = (ep?: OlfEpisode) => waiting(ep).filter((take) => !holder(take));
  const noted = (ep?: OlfEpisode) => waiting(ep).filter(holder);
  const unanimated = (ep?: OlfEpisode) => unanimatedShots(show, episodeShots(ep));
  const first = (left: (ep?: OlfEpisode) => unknown[]) => film || show.episodes.find((ep) => left(ep).length);
  const all = film !== null; // a thread about the whole show has only what it can plan
  const next = first(undrawn);
  const shots = undrawn(next);
  const inFilm = (row: OlfEntry) => film === undefined || row.used_in.some((id) => shots.includes(id));
  const own = entriesToDraw(show).filter(inFilm);
  const judged = all ? first(undecided) : undefined;
  const onPage = (rows: OlfTake[]) => (scene ? rows.filter((take) => scene.shots.includes(shotOf(take))) : rows);
  const here = onPage(undecided(judged));
  const takes = here.length ? here : undecided(judged);
  const held = (here.length ? onPage(waiting(judged)) : waiting(judged)).length > takes.length; // a note keeps one back
  const look = scene && here.length ? undefined : onLook;
  const filmed = all ? first(unanimated) : undefined;
  const videos = unanimated(filmed);
  const asked = all ? first(noted) : undefined;
  const kept = noted(asked);
  const notes = onPage(kept).length ? onPage(kept) : kept;
  const inCut = (id: string) => takesOf(show, id, "video").some((take) => take.status === "approved" && !take.stale);
  const done = onPlay && show.episodes.find((ep) => episodeShots(ep).length && episodeShots(ep).every(inCut));
  const makes = scene ? "" : own.length ? "cast" : shots.length ? "pictures" : "";
  // On the page of a film the videos have a button of their own, and it does not come while the show has an error. The step
  // is then the way out: the picture of a person that a shot shows, also in another film, or World. Bug fixed (since the
  // batch buttons, each time; found with a show of v0.5.2, 0 reports, COREPRODUC-1044): the page had no button and no reason.
  const locked = short && !makes && !takes.length && videos.length > 0 && issueCounts(show.issues).errors > 0;
  const cast = locked ? undrawnPeople(show).filter((row) => row.used_in.length) : own;
  const entries = film === undefined ? undefined : cast.map((row) => row.id);
  const again = cast.length > 0 && cast.every((row) => row.draw === "again");
  const kind = show.read_only ? "" : makes || (takes.length ? "approve" : locked && cast.length ? "cast" : videos.length ? (short && !locked ? "" : "videos") : notes.length ? "notes" : done ? "play" : "");
  const episode = { cast: "", pictures: next?.id, approve: judged?.id, videos: filmed?.id, notes: asked?.id, play: done?.id, "": "" }[kind] || "";
  const free = kind === "approve" || kind === "play" || kind === "notes"; // it makes nothing, so it has no price
  const [open, setOpen] = useState(false);
  const faulty = openErrors(show) > (show.start ? 0 : show.bible.character.filter((row) => row.draw === "new" && row.used_in.length).length);
  const drawing = work?.words || (shots.some((id) => busy[id] === "keyframe") ? "Drawing…" : videos.some((id) => busy[id] === "video") ? "Rendering…" : "");
  const planning = talking && kind !== "play" && kind !== "notes"; // the film plays also while the agent works
  // With the takes: a note is not in the stamp, and it changes what the press approves.
  const state = [kind, episode, show.stamp, faulty, planning, Boolean(drawing), ...(kind === "approve" ? takes.map((take) => take.id) : [])].join(" ");
  const spend = useSpend<Offer>({
    show,
    id: `plan ${kind}`,
    state,
    shot: "",
    kind,
    read: async () => (kind === "cast" ? castPrice(show.path, entries) : free ? { plan: [], total: 0 } : batchPrice(show, episode, kind === "videos" ? kind : "pictures")),
    confirm: async (_models, total, offer) => offer.work && onDraw(offer.work, total), // the page follows the work
    onReload: async () => undefined,
  });
  const { offer, plan, total, priced, cost } = spend;
  const running = Boolean(offer?.plan?.running); // started before a reload of the page, or in another window
  const ask = useRef(spend.ask);
  ask.current = spend.ask;
  useEffect(() => {
    setOpen(false);
    if (kind && !faulty && !planning && !drawing) void ask.current();
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each state
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void ask.current(), 3000);
    return () => window.clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (open) cost.current?.focus({ preventScroll: true }); // never the button that spends
  }, [open, cost]);
  const failed = work?.error && !drawing && !running ? (
    <p className="olf-warn" role="alert" data-testid="plan-failed">
      {work.error}
    </p>
  ) : null;
  if (!kind) return { button: null, box: failed && <div className="olf-next-box">{failed}</div> };
  const count = plan?.plan?.reduce((sum, row) => sum + (row.count || 1), 0) || 0;
  const one = cast.length === 1 ? entryName(cast[0]) : "";
  const title = short ? "" : stepEpisode(show, episode);
  const which = title && ` of ${title}`;
  const words = kind === "play" ? `Play ${title || `the ${thing(show)}`}` : kind === "pictures" ? (short ? `Draw ${counted(shots.length, "shot")}` : which ? `Draw the pictures${which}` : "Draw the first pictures") : kind === "approve" ? `${look ? "Look at" : "Approve"} ${held ? `the other ${waitingWords(takes).replace(/^1 (?=\w+$)/, "")}` : waitingWords(takes)}${which}` : kind === "videos" ? `Render ${counted(videos.length, "video")}${which}` : one ? `Draw ${one}${again ? " again" : ""}` : again ? "Draw the characters again" : `Draw the ${["characters", "things"].filter((_, at) => cast.some((row) => row.id.startsWith("char/") === !at)).join(" and ")}`;
  const waits = planning || Boolean(drawing) || running || !offer || spend.busy === "price";
  const shot = notes[0] ? shotOf(notes[0]) : "";
  const named = shot && shotNumber(episodeShots(asked), shot);
  const why = drawing || running || planning ? "" : faulty ? "This show has errors." : kind === "notes" ? `${notes.length === 1 ? `${named}${which} has` : `${notes.length} shots${which} have`} an open note.` : offer?.connect ? `No connected model can ${kind === "videos" ? "make a video" : "draw a picture"}. Add a key or sign in on Connect.` : offer?.error || "";
  const way = faulty ? { words: "Open World", run: onIssues } : kind === "notes" ? { words: `Open ${named}`, run: () => onNote(shot, holder(notes[0])?.id || "") } : offer?.connect || plan?.unpriced?.length ? { words: "Open Connect", run: () => void (topWindow().location.hash = "#keys") } : null;
  const press = () => {
    if (waits || !offer?.plan) return;
    const { work: todo } = offer.plan;
    console.info("[shows] next step of a plan", { kind, total, count: kind === "approve" ? takes.length : count });
    // `save`: the second press of a double one shows, approves and plays nothing. Bug fixed before release (found in two
    // reviews, 0 reports, COREPRODUC-1044): the press approved the takes of an older list than the one that its words count,
    // so the shot with an open note was in the film, and a double tap on Look at approved what nobody saw.
    if (free) return void spend.save(async () => (kind === "play" ? onPlay?.(episode) : look ? look(takes[0]) : onDraw({ kind: "approve", takes }, 0), ""));
    if (!todo) return;
    if (priced && !total && !plan?.own?.length) onDraw(todo, 0);
    else {
      spend.arm(); // Bug fixed before release (COREPRODUC-1013): the second click of a double click paid
      setOpen(true);
    }
  };
  const button = (
    <span className="olf-next" data-wide={why ? "1" : undefined} data-testid="plan-step">
      {why ? (
        <>
          <span className="olf-next-why" role="status" data-testid="plan-error">
            {why}
          </span>
          {way ? (
            <button type="button" className="run" onClick={way.run} data-testid="next-way">
              {way.words}
            </button>
          ) : null}
        </>
      ) : open ? (
        <>
          <button type="button" className="ghost olf-small" onClick={() => setOpen(false)} data-testid="next-cancel">
            Cancel
          </button>
          <SpendButtons spend={spend} what={counted(count, kind === "videos" ? "video" : "picture")} connect={false} />
        </>
      ) : (
        <>
          {plan && priced && !waits && !free ? (
            <span className="olf-next-price" data-testid="next-price">
              {costText(total, plan.own)}
            </span>
          ) : null}
          {/* `aria-disabled`: the button keeps the focus while the work runs. */}
          <button type="button" className="run olf-next-draw" aria-disabled={waits} onClick={press} {...once} data-testid={`draw-${kind}`}>
            <span>{drawing || (running ? "Drawing…" : words)}</span>
          </button>
        </>
      )}
    </span>
  );
  const box =
    open || failed ? (
      <div className="olf-next-box" data-testid="next-box">
        {failed}
        {open ? <PriceBox spend={spend} /> : null}
        {open && spend.error ? (
          <p className="olf-warn" role="alert">
            {spend.error}
          </p>
        ) : null}
      </div>
    ) : null;
  return { button, box };
}

/** The step of a page that has nothing to draw: `usePlanStep` of no show. */
export const NO_PLAN = { path: "", issues: [], bible: { character: [], location: [], prop: [], voice: [], camerawork: [] }, episodes: [], shots: {}, takes: {}, read_only: true } as unknown as OlfShow;

/** The line below the title of a plan: what is made, then the look and the frame in words. */
export function planLine(show: OlfShow, ctx: GridContext): string {
  const shots = show.episodes.flatMap(episodeShots);
  const tones = show.episodes.flatMap((episode) => episodeSteps(show, episode, ctx).map((step) => step.tone));
  // Before the agent's first words the show has only the values of an empty one.
  const said = shots.length || show.bible.character.length || show.title !== "New show";
  const look = said ? [String(show.style?.data.look?.medium || ""), show.frame || ""] : [];
  const made = Object.keys(show.takes).length > 0;
  const drawn = [...show.bible.character, ...(show.bible.prop || [])].some((entry) => Object.keys(entry.files).length);
  return [...(made ? [`${shots.length} ${shots.length === 1 ? "shot" : "shots"}`, tally(tones)] : ["Plan", drawn ? "no shot is drawn yet" : "nothing is made yet"]), ...look].filter(Boolean).join(" · ");
}

/** A character or a thing as a small card: its picture, or that it has none; a press opens the picture. */
function CastCard({ show, entry, testId, onOpen }: { show: OlfShow; entry: OlfEntry; testId: string; onOpen: (src: string, name: string) => void }) {
  const file = sheetsOf(entry).find((sheet) => sheet.file)?.file || Object.values(entry.files)[0];
  const src = file ? mediaUrl(show, file) : "";
  const name = entryName(entry);
  const words = String(entry.data.description || "");
  const none = onlyHeard(entry) ? "Only heard" : "No picture yet";
  return <GridCard className={src ? "" : "is-planned"} name={name} facts={words} still={src ? { src } : null} placeholder={none} steps={[]} label={src ? `Open the picture of ${name}` : `${name} · ${none}`} describe={words} title={words} disabled={!src} onOpen={() => onOpen(src, name)} testId={testId} data={{ id: entry.id }} />;
}

/** The dimmed cards of a plan that is not written yet. */
const Blanks = ({ count }: { count: number }) =>
  Array.from({ length: count }, (_, n) => (
    <span key={`blank ${n}`} className="olf-gcard is-blank" aria-hidden data-testid="plan-blank">
      <span className="olf-gcard-still" />
    </span>
  ));

/**
 * The plan's side of the page: the title, what is made, the characters, the things that a shot shows or that have a picture, and the shots of each episode (of each scene in a movie) on the cards of
 * the grid.
 *
 * Args:
 *   step: The next step (`usePlanStep`); on a narrow page the head of the talk has it while this drawer is closed.
 *   ctx: The renders that run and the open notes, as for the grids.
 *   onShot: Open the page of a shot.
 */
export function PlanPane({ show, stage, back, step, ctx, onShot }: { show: OlfShow; stage: Stage; back: ReactNode; step: { button: ReactNode; box: ReactNode }; ctx: GridContext; onShot: (shot: string) => void }) {
  const [large, setLarge] = useState<{ src: string; name: string } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const cast = show.bible.character;
  const episodes = show.episodes.filter((episode) => episodeShots(episode).length);
  const early = !episodes.length;
  const rows = [
    { name: "Characters", entries: cast, blanks: early ? Math.max(0, 3 - cast.length) : 0, testId: "plan-character" },
    { name: "Things", entries: (show.bible.prop || []).filter((entry) => entry.used_in.length || Object.keys(entry.files).length), blanks: 0, testId: "plan-thing" },
  ].filter((row) => row.entries.length || row.blanks);
  // The shots by film or episode; those of a movie by scene, as its first page has them.
  const scenes = movieScenes(show).filter((scene) => scene.shots.length);
  const parts = scenes.length
    ? scenes.map((scene) => ({ id: scene.id, name: [...new Set([sceneCall(show, scene.id), sceneWords(show, scene).name])].join(" · "), episode: episodes[0], shown: scene.shots }))
    : episodes.map((episode) => ({ id: episode.id, name: episodes.length > 1 ? episodeLine(show, episode) : "Shots", episode, shown: episodeShots(episode) }));
  return (
    <StagePane stage={stage} back={back} title={show.title} line={planLine(show, ctx)} label="Plan" more={stage.narrow ? null : step.button}>
      {!stage.narrow ? (
        step.box
      ) : step.button || step.box ? (
        <div className="olf-next-bar">
          {step.button}
          {step.box}
        </div>
      ) : null}
      <div className="olf-plan-cards" data-testid="plan">
        {rows.map(({ name, entries, blanks, testId }) => (
          <section key={name}>
            <h3>{name}</h3>
            <div className="olf-ggrid olf-plan-cast" role="group" aria-label={name} onKeyDown={(event) => arrowFocus(event, "button:not(:disabled)")}>
              {entries.map((entry) => (
                <CastCard key={entry.id} show={show} entry={entry} testId={testId} onOpen={(src, name) => ((opener.current = document.activeElement as HTMLElement), setLarge({ src, name }))} />
              ))}
              <Blanks count={blanks} />
            </div>
          </section>
        ))}
        {early ? (
          <section>
            <h3>Shots</h3>
            <div className="olf-ggrid olf-direct-grid" data-frame={cardFrame(show)}>
              <Blanks count={6} />
            </div>
          </section>
        ) : null}
        {parts.map(({ id, name, episode, shown }) => {
          const ids = episodeShots(episode); // a shot keeps its number in the film
          const steps = shotSteps(show, shown, ctx);
          return (
            <section key={id} data-testid="plan-episode" data-episode={episode.id}>
              <h3>{name}</h3>
              <div className="olf-ggrid olf-direct-grid" data-frame={cardFrame(show)} role="group" aria-label={name} onKeyDown={(event) => arrowFocus(event, ".olf-gcard")}>
                {shown.map((id) => {
                  const { state, words, take } = shotDecision(show, id, null, Boolean(ctx.busy[id]));
                  return <ShotCard key={id} show={show} id={id} label={shotNumber(ids, id)} state={state} words={words} take={take} working={ctx.busy[id] || ""} cut={null} notes={ctx.notes(id)} steps={steps} planned onOpen={() => onShot(id)} />;
                })}
              </div>
            </section>
          );
        })}
      </div>
      {large ? <RefView src={large.src} kind="image" label={large.name} onClose={() => (setLarge(null), opener.current?.focus())} /> : null}
    </StagePane>
  );
}
