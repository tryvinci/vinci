"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";
import { NEW_THREAD, type OlfScene, type OlfShow, type ShowRoute, cardFrame, episodeGroups, episodeShots, fileUrl, openNotes } from "../lib/shows";
import { type GridContext, type Step, type Tone, approvedOf, directTop, episodeSteps, episodeStill, firstWords, groupOf, groupTone, lengthText, sceneWords, seasonCode, seasonShort, seasonTitle, shotSteps, shotStill, stateOf, tally } from "../lib/shows-grids";
import { coded, counted, episodeLine, episodeName, isMovie, level, movieScenes, small } from "../lib/shows-words";
import { worldEntry, worldRoute, worldRows } from "../lib/shows-world";
import { AddCard } from "./shows-add";
import { arrowFocus } from "./shows-direct";
import { focusHeading } from "./shows-parts";
import { More, useThreads } from "./shows-threads";
import { WorldDoor } from "./shows-world";
import "./shows-grids.css";

/**
 * One grid at every level (docs/VINCI_SHOWS_DIRECTOR_PLAN.md): the card of a show, a season, an
 * episode and a shot, the season grid, the episode grid, and the breadcrumb `Show / S1 / E01`. A show with a
 * template has its own words, no codes, and in a movie a grid of scenes (COREPRODUC-1013).
 */

/** The thin line under a card's facts: one step for each item below it. `mark`: the card's own step (a shot's place in its episode). */
export function StepLine({ steps, mark }: { steps: readonly Step[]; mark?: string }) {
  if (!steps.length) return <span className="olf-gsteps is-empty" aria-hidden />;
  return (
    <span className="olf-gsteps" aria-hidden data-testid="grid-steps">
      {steps.map((step) => (
        <i key={step.id} className={`olf-gstep is-${step.tone}${mark ? (step.id === mark ? " is-mark" : " is-dim") : ""}`} style={{ flexGrow: step.weight }} data-tone={step.tone} />
      ))}
    </span>
  );
}

/**
 * The one card: a still (or a calm placeholder), a name, one line of facts, and the step line. It is
 * one button; what it is about in full (a shot's description) is its accessible description.
 */
export function GridCard({
  name,
  facts,
  still,
  over = null,
  placeholder,
  steps,
  mark,
  label,
  describe,
  dot,
  className = "",
  disabled = false,
  title,
  onOpen,
  testId,
  data = {},
}: {
  name: string;
  facts: ReactNode;
  /** The picture, with an optional color filter (a graded clip) and its SVG defs. */
  still?: { src: string; filter?: string; defs?: ReactNode } | null;
  /** What lies on the picture (the colors of a look). */
  over?: ReactNode;
  /** The words of the placeholder when there is no still. */
  placeholder: ReactNode;
  steps: readonly Step[];
  mark?: string;
  label: string;
  describe?: string;
  /** The one mark on the still, as in the prototype: a render that runs, or an open note. The words are in `facts`. */
  dot?: Tone | "wrong" | "";
  className?: string;
  disabled?: boolean;
  /** The tooltip (a long name that the card cuts). */
  title?: string;
  onOpen: () => void;
  testId: string;
  data?: Record<string, string>;
}) {
  const desc = useId();
  const attrs = Object.fromEntries(Object.entries(data).map(([key, value]) => [`data-${key}`, value]));
  return (
    <button type="button" className={`olf-gcard ${className}`} disabled={disabled} title={title} onClick={onOpen} aria-label={label} aria-describedby={describe ? desc : undefined} data-testid={testId} {...attrs}>
      <span className="olf-gcard-still">
        {still ? (
          <>
            {still.defs}
            <img src={still.src} alt="" loading="lazy" decoding="async" style={{ filter: still.filter }} />
          </>
        ) : (
          <span className="olf-gcard-ph">{placeholder}</span>
        )}
        {over}
        {dot ? <span className={`olf-gcard-dot is-${dot}`} aria-hidden data-testid="card-dot" data-tone={dot} /> : null}
      </span>
      <span className="olf-gcard-words">
        <b className="olf-gcard-name">{name}</b>
        <span className="olf-gcard-facts">{facts}</span>
        <StepLine steps={steps} mark={mark} />
      </span>
      {describe ? (
        <span id={desc} hidden>
          {describe}
        </span>
      ) : null}
    </button>
  );
}

/** The mark on a card with no code: something waits, renders or has an open note. */
const dotOf = (tone: Tone): Tone | "" => (tone === "approved" || tone === "quiet" ? "" : tone);

/** The first page of a movie: a card for each scene, with the state of its shots, as an episode card has it (COREPRODUC-1013). */
export function SceneCards({ show, scenes, ctx, onOpen }: { show: OlfShow; scenes: readonly OlfScene[]; ctx: GridContext; onOpen: (scene: string) => void }) {
  return scenes.map((scene) => {
    const { name, facts } = sceneWords(show, scene);
    const steps = shotSteps(show, scene.shots, ctx);
    const tones = steps.map((step) => step.tone);
    const [still, line] = [shotStill(show, scene.shots)?.file, `${facts} · ${stateOf(tones)}`];
    return <GridCard key={scene.id} name={name} facts={line} still={still ? { src: fileUrl(show.path, still) } : null} placeholder={firstWords(show, scene.shots) || "No still yet"} steps={steps} dot={dotOf(groupTone(tones))} label={`${name} · ${line}`} onOpen={() => onOpen(scene.id)} testId="scene-card" data={{ scene: scene.id }} />;
  });
}

/**
 * The season grid (`seasons`: a card for each season) and the episode grid of one season (`season`).
 * A card opens the level below; Back, the arrow keys, Enter and a reload work as on the shot grid, and
 * the card you came from has the focus again. The last card of an episode grid adds an episode; a show with
 * no episodes has only that one.
 *
 * Args:
 *   came: The place on screen before this one: its card takes the focus.
 *   busy: Renders that run now, by shot.
 *   onAdd: Asks for a new episode of this season; unset on a read-only show.
 */
export function ShowGrids({ show, route, came, busy, onRoute, onRefresh, onAdd }: { show: OlfShow; route: Extract<ShowRoute, { view: "seasons" | "season" }>; came: ShowRoute | null; busy: Record<string, string>; onRoute: (route: ShowRoute) => void; onRefresh: () => Promise<boolean>; onAdd?: () => void }) {
  // The open notes of each shot: a step of a shot with one asks a change (lavender), as on the shot grid.
  const threads = useThreads(show, onRefresh, () => undefined);
  const ctx: GridContext = { busy, notes: (shot) => openNotes(threads, shot) };
  const groups = episodeGroups(show);
  const root = useRef<HTMLElement>(null);
  const codes = coded(show);
  const still = (take: ReturnType<typeof episodeStill>) => (take?.file ? { src: fileUrl(show.path, take.file) } : null);
  const cards =
    route.view === "seasons"
      ? groups.map(({ season, episodes }) => {
          const tones = episodes.map((ep) => episodeSteps(show, ep, ctx).map((step) => step.tone));
          const key = season?.id || "";
          return {
            key,
            name: seasonTitle(season, show),
            facts: [codes ? seasonCode(season, show) : counted(show, "episode", episodes.length), tally(tones.flat())].filter(Boolean).join(" · "), // its line has one step for each episode
            steps: episodes.map((ep, i) => ({ id: ep.id, tone: groupTone(tones[i]), weight: 1 })),
            still: still(episodes.map((ep) => episodeStill(show, ep)).find(Boolean)),
            go: { view: "season", season: key } as const,
            tone: groupTone(tones.flat()),
            placeholder: "",
          };
        })
      : (groupOf(show, { season: route.season })?.episodes || []).map((ep) => {
          const [ids, steps] = [episodeShots(ep), episodeSteps(show, ep, ctx)];
          const tones = steps.map((step) => step.tone);
          return {
            key: ep.id,
            name: episodeName(show, ep),
            facts: [codes ? ep.id.toUpperCase() : lengthText(ids, show), codes ? tally(tones) : stateOf(tones)].filter(Boolean).join(" · "),
            steps,
            still: still(episodeStill(show, ep)),
            go: { view: "direct", episode: ep.id, at: "" } as const,
            tone: groupTone(tones),
            placeholder: codes ? "" : firstWords(show, ids),
          };
        });
  const at = groups.findIndex(({ season }) => route.view === "season" && (season?.id || "") === route.season);
  const group = groups[at];
  const alone = !codes && groups.length === 1; // its films are the first page: a season with no code is not named
  const [one, many] = [level(show, "season"), level(show, "episode").many];
  const approved = codes || route.view === "seasons" ? "" : approvedOf(cards.map((card) => card.tone), small(many)); // `2 of 5 films approved`
  const films = () => groups.flatMap(({ episodes }) => episodes.map((ep) => groupTone(episodeSteps(show, ep, ctx).map((step) => step.tone))));
  // The card of the place you came from: an episode on its season's grid, a season on the season grid ("": no season).
  const cameKey = !came ? null : came.view === "season" ? came.season : "episode" in came && came.episode ? (route.view === "season" ? came.episode : groupOf(show, { episode: came.episode })?.season?.id || "") : null;
  const place = route.view === "season" ? route.season : "seasons";
  const door = <WorldDoor show={show} onOpen={() => onRoute(worldRoute())} />;
  useEffect(() => {
    const now = document.activeElement;
    if (now && now !== document.body && !root.current?.contains(now)) return; // the person put the focus somewhere else
    const card = cameKey !== null ? root.current?.querySelector<HTMLElement>(`[data-testid="grid-card"][data-key="${CSS.escape(cameKey)}"]`) : null;
    if (card) card.focus({ preventScroll: false });
    else focusHeading(root.current);
    console.info("[shows] grid", { level: route.view, place, cards: cards.length, from: cameKey });
  }, [place]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each grid
  return (
    <section className="olf-direct olf-grids" ref={root} data-testid="grid-page" data-level={route.view}>
      <header className="olf-head">
        <div>
          <h1>{route.view === "seasons" || !groups.length || alone ? show.title : seasonTitle(group?.season || null, show)}</h1>
          <p className="muted" data-testid="grid-summary">
            {!groups.length
              ? `No ${small(many)} yet`
              : route.view === "seasons"
                ? `${counted(show, "season", groups.length)} · ${codes ? counted(show, "episode", show.episodes.length) : approvedOf(films(), small(many))}`
                : approved || `${group?.season ? seasonTitle({ ...group.season, title: "" }, show) : `No ${small(one.one)}`} · ${counted(show, "episode", cards.length)}`}
          </p>
        </div>
        {route.view === "season" && groups.length > 1 ? (
          <div className="olf-head-actions">
            <button type="button" className="olf-x" aria-label={`Previous ${small(one.one)}`} disabled={at <= 0} onClick={() => onRoute({ view: "season", season: groups[at - 1]?.season?.id || "" })} data-testid="grid-prev">
              ‹
            </button>
            <button type="button" className="olf-x" aria-label={`Next ${small(one.one)}`} disabled={at >= groups.length - 1} onClick={() => onRoute({ view: "season", season: groups[at + 1]?.season?.id || "" })} data-testid="grid-next">
              ›
            </button>
            {door}
          </div>
        ) : (
          <div className="olf-head-actions">{door}</div>
        )}
      </header>
      <div className="olf-ggrid" data-frame={cardFrame(show)} role="group" aria-label={route.view === "seasons" ? one.many : many} onKeyDown={(event) => arrowFocus(event, ".olf-gcard")} data-testid="grid-cards">
        {cards.map((card) => (
          <GridCard
            key={card.key}
            name={card.name}
            facts={card.facts}
            still={card.still}
            placeholder={card.placeholder || "No still yet"}
            steps={card.steps}
            dot={codes ? "" : dotOf(card.tone)}
            label={`${card.name} · ${card.facts}`}
            onOpen={() => onRoute(card.go)}
            testId="grid-card"
            data={{ key: card.key }}
          />
        ))}
        {onAdd && route.view === "season" ? <AddCard label={`New ${small(level(show, "episode").one)}`} off="" onAdd={onAdd} testId="new-episode" /> : null}
      </div>
    </section>
  );
}

/**
 * The breadcrumb of the director grids in the top bar: `Show / S1 / E01`. Each part goes up to its
 * level; the last one has a small menu that switches to another season or episode at the same level.
 * On a thread's own page it has the episode that the thread is about (`place`), so a thread about the
 * whole show has only the name of the show. Where the episodes have no codes the path has their names, and their
 * season only when there is more than one: `Pellow / First rain`; a movie has its scene: `The last train / Scene 4`.
 * Bug fixed (since those pages, each time, 0 reports,
 * COREPRODUC-1021): it named the first episode, whose cut is loaded there.
 */
export function Crumbs({ show, route, place, onRoute }: { show: OlfShow; route: ShowRoute; place: string; onRoute: (route: ShowRoute) => void }) {
  const groups = episodeGroups(show);
  const episode = route.view !== "direct" || route.at === "world" || (route.at === "thread" && place !== route.episode) ? "" : route.episode;
  const group = route.view === "season" ? groupOf(show, { season: route.season }) : episode ? groupOf(show, { episode }) : undefined;
  const top = directTop(show);
  const movie = isMovie(show);
  const ep = movie ? undefined : group?.episodes.find((row) => row.id === episode);
  const seasoned = coded(show) || groups.length > 1;
  const scenes = movieScenes(show);
  const scene = route.view === "direct" ? scenes.find((one) => one.id === route.scene || one.shots.includes(route.at)) : undefined;
  const first = route.view === "seasons" || (!seasoned && route.view === "season") || (movie && route.view === "direct" && !route.at && !scene); // the first page of the show
  // The menu of the last part: the other episodes of the season, or the other seasons.
  const menu = (label: string, rows: { key: string; text: string; on: boolean; go: ShowRoute }[]) =>
    rows.length > 1 ? (
      <More label={label} menu={label} testId="crumb-menu" className="olf-crumb-more" trigger={<svg aria-hidden width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4.5 6 7.5 9 4.5" /></svg>}>
        {(close) =>
          rows.map((row) => (
            <button key={row.key} type="button" role="menuitemradio" aria-checked={row.on} className={row.on ? "on" : undefined} onClick={() => (close(), onRoute(row.go))} data-testid="crumb-option">
              {row.text}
            </button>
          ))
        }
      </More>
    ) : null;
  const part = (text: string, go: ShowRoute | null, here: boolean, testId: string) =>
    here || !go ? (
      <span className="top-context" title={text} aria-current={here ? "page" : undefined} data-testid={testId}>
        {text}
      </span>
    ) : (
      <button type="button" className="olf-crumb" title={text} onClick={() => onRoute(go)} data-testid={testId}>
        {text}
      </button>
    );
  return (
    <nav className="top-crumb olf-crumbs" aria-label="Breadcrumb" title={show.path}>
      {part(show.title, top, first || (!groups.length && !(route.view === "direct" && (route.thread || route.at === "world"))), "crumb-show")}
      {route.view === "direct" && route.at === "world" ? (
        <>
          <span className="muted" aria-hidden>/</span>
          {part("World", worldRoute(), !worldEntry(show, route.entry || ""), "crumb-world")}
          {route.entry && worldEntry(show, route.entry) ? (
            <>
              <span className="muted" aria-hidden>/</span>
              {part(worldRows(show).find((row) => row.id === route.entry)?.name || "", null, true, "crumb-entry")}
            </>
          ) : null}
        </>
      ) : null}
      {route.view === "direct" && route.thread === NEW_THREAD ? (
        <>
          <span className="muted" aria-hidden>/</span>
          {part("New thread", null, true, "crumb-new-thread")}
        </>
      ) : null}
      {scene && route.view === "direct" ? (
        <>
          <span className="muted" aria-hidden>/</span>
          {part(sceneWords(show, scene).call, { view: "direct", episode: route.episode, at: "", scene: scene.id }, !route.at, "crumb-scene")}
          {menu("Switch scene", scenes.map((row) => ({ key: row.id, text: [...new Set([sceneWords(show, row).call, sceneWords(show, row).name])].join(" · "), on: row === scene, go: { view: "direct", episode: route.episode, at: "", scene: row.id } })))}
        </>
      ) : null}
      {group && seasoned && !movie ? (
        <>
          <span className="muted" aria-hidden>/</span>
          {part(seasonShort(group.season, show), { view: "season", season: group.season?.id || "" }, route.view === "season", "crumb-season")}
          {route.view === "season" ? menu(`Switch ${small(level(show, "season").one)}`, groups.map(({ season }) => ({ key: season?.id || "", text: seasonTitle(season, show), on: season === group.season, go: { view: "season", season: season?.id || "" } }))) : null}
        </>
      ) : null}
      {ep && group ? (
        <>
          <span className="muted" aria-hidden>/</span>
          {part(coded(show) ? ep.id.toUpperCase() : episodeName(show, ep), { view: "direct", episode: ep.id, at: "" }, route.view === "direct" && !route.at, "crumb-episode")}
          {menu(`Switch ${small(level(show, "episode").one)}`, group.episodes.map((row) => ({ key: row.id, text: episodeLine(show, row), on: row.id === ep.id, go: { view: "direct", episode: row.id, at: "" } })))}
        </>
      ) : null}
    </nav>
  );
}
