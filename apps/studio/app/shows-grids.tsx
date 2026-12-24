"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";
import { type OlfShow, type ShowRoute, episodeGroups, fileUrl } from "../lib/shows";
import { type GridContext, type Step, directTop, episodeSteps, episodeStill, groupOf, groupTone, seasonShort, seasonTitle, tally } from "../lib/shows-grids";
import { arrowFocus, focusHeading } from "./shows-direct";
import { More, useThreads } from "./shows-threads";
import "./shows-grids.css";

/**
 * One grid at every level (docs/VINCI_SHOWS_DIRECTOR_PLAN.md): the card of a show, a season, an
 * episode and a shot, the season grid, the episode grid, and the breadcrumb `Show / S1 / E01`.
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
  placeholder,
  steps,
  mark,
  label,
  describe,
  tags,
  over,
  quiet,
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
  /** The words of the placeholder when there is no still. */
  placeholder: string;
  steps: readonly Step[];
  mark?: string;
  label: string;
  describe?: string;
  /** Quiet marks on the still: the approved check, a note count, Not in the cut. */
  tags?: ReactNode;
  /** A layer over the still: a render that runs, a stale pill. */
  over?: ReactNode;
  /** A quiet line under the facts (a missing still). */
  quiet?: ReactNode;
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
        {tags ? <span className="olf-gcard-tags">{tags}</span> : null}
        {over}
      </span>
      <span className="olf-gcard-words">
        <b className="olf-gcard-name">{name}</b>
        <span className="olf-gcard-facts">{facts}</span>
        {quiet ? <span className="olf-gcard-quiet">{quiet}</span> : null}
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

/** `n episode(s)`. */
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * The season grid (`seasons`: a card for each season) and the episode grid of one season (`season`).
 * A card opens the level below; Back, the arrow keys, Enter and a reload work as on the shot grid, and
 * the card you came from has the focus again.
 *
 * Args:
 *   came: The place on screen before this one: its card takes the focus.
 *   busy: Renders that run now, by shot.
 */
export function ShowGrids({ show, route, came, busy, onRoute, onRefresh }: { show: OlfShow; route: Extract<ShowRoute, { view: "seasons" | "season" }>; came: ShowRoute | null; busy: Record<string, string>; onRoute: (route: ShowRoute) => void; onRefresh: () => Promise<boolean> }) {
  // The open notes of each shot: a step of a shot with one asks a change (lavender), as on the shot grid.
  const threads = useThreads(show, onRefresh, () => undefined);
  const ctx: GridContext = { busy, notes: (shot) => threads.notes.filter((note) => note.shot === shot && !note.hidden && !note.settled).length };
  const groups = episodeGroups(show);
  const root = useRef<HTMLElement>(null);
  const still = (take: ReturnType<typeof episodeStill>) => (take?.file ? { src: fileUrl(show.path, take.file) } : null);
  const cards =
    route.view === "seasons"
      ? groups.map(({ season, episodes }) => {
          const tones = episodes.map((ep) => episodeSteps(show, ep, ctx).map((step) => step.tone));
          const key = season?.id || "";
          return {
            key,
            name: seasonTitle(season),
            facts: [season?.title ? seasonShort(season).replace("S", "Season ") : "", count(episodes.length, "episode"), tally(tones.flat())].filter(Boolean).join(" · "),
            steps: episodes.map((ep, i) => ({ id: ep.id, tone: groupTone(tones[i]), weight: 1 })),
            still: still(episodes.map((ep) => episodeStill(show, ep)).find(Boolean)),
            go: { view: "season", season: key } as const,
          };
        })
      : (groupOf(show, { season: route.season })?.episodes || []).map((ep) => {
          const steps = episodeSteps(show, ep, ctx);
          return { key: ep.id, name: ep.title || "Episode", facts: `${ep.id.toUpperCase()} · ${tally(steps.map((step) => step.tone))}`, steps, still: still(episodeStill(show, ep)), go: { view: "direct", episode: ep.id, at: "" } as const };
        });
  const at = groups.findIndex(({ season }) => route.view === "season" && (season?.id || "") === route.season);
  const group = groups[at];
  // The card of the place you came from: an episode on its season's grid, a season on the season grid ("": no season).
  const cameKey = !came ? null : came.view === "season" ? came.season : "episode" in came && came.episode ? (route.view === "season" ? came.episode : groupOf(show, { episode: came.episode })?.season?.id || "") : null;
  const place = route.view === "season" ? route.season : "seasons";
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
          <h1>{route.view === "seasons" ? show.title : seasonTitle(group?.season || null)}</h1>
          <p className="muted" data-testid="grid-summary">
            {route.view === "seasons"
              ? `${count(groups.length, "season")} · ${count(show.episodes.length, "episode")}`
              : `${group?.season ? seasonShort(group.season).replace("S", "Season ") : "No season"} · ${count(cards.length, "episode")}`}
          </p>
        </div>
        {route.view === "season" && groups.length > 1 ? (
          <div className="olf-head-actions">
            <button type="button" className="olf-x" aria-label="Previous season" disabled={at <= 0} onClick={() => onRoute({ view: "season", season: groups[at - 1]?.season?.id || "" })} data-testid="grid-prev">
              ‹
            </button>
            <button type="button" className="olf-x" aria-label="Next season" disabled={at >= groups.length - 1} onClick={() => onRoute({ view: "season", season: groups[at + 1]?.season?.id || "" })} data-testid="grid-next">
              ›
            </button>
          </div>
        ) : null}
      </header>
      {cards.length ? (
        <div className="olf-ggrid" role="group" aria-label={route.view === "seasons" ? "Seasons" : "Episodes"} onKeyDown={(event) => arrowFocus(event, '[data-testid="grid-card"]')} data-testid="grid-cards">
          {cards.map((card) => (
            <GridCard
              key={card.key}
              name={card.name}
              facts={card.facts}
              still={card.still}
              placeholder="No still yet"
              steps={card.steps}
              label={`${card.name} · ${card.facts}`}
              onOpen={() => onRoute(card.go)}
              testId="grid-card"
              data={{ key: card.key }}
            />
          ))}
        </div>
      ) : (
        <p className="muted" data-testid="grid-empty">
          This season has no episodes yet. Open the editor to add one.
        </p>
      )}
    </section>
  );
}

/**
 * The breadcrumb of the director grids in the top bar: `Show / S1 / E01`. Each part goes up to its
 * level; the last one has a small menu that switches to another season or episode at the same level.
 */
export function Crumbs({ show, route, onRoute }: { show: OlfShow; route: ShowRoute; onRoute: (route: ShowRoute) => void }) {
  const groups = episodeGroups(show);
  const episode = route.view === "direct" ? route.episode : "";
  const group = route.view === "season" ? groupOf(show, { season: route.season }) : episode ? groupOf(show, { episode }) : undefined;
  const top = directTop(show);
  const ep = group?.episodes.find((row) => row.id === episode);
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
      <span className="top-context" aria-current={here ? "page" : undefined} data-testid={testId}>
        {text}
      </span>
    ) : (
      <button type="button" className="olf-crumb" onClick={() => onRoute(go)} data-testid={testId}>
        {text}
      </button>
    );
  return (
    <nav className="top-crumb olf-crumbs" aria-label="Breadcrumb" title={show.path}>
      {part(show.title, top, route.view === "seasons", "crumb-show")}
      {group ? (
        <>
          <span className="muted" aria-hidden>/</span>
          {part(seasonShort(group.season), { view: "season", season: group.season?.id || "" }, route.view === "season", "crumb-season")}
          {route.view === "season" ? menu("Switch season", groups.map(({ season }) => ({ key: season?.id || "", text: seasonTitle(season), on: season === group.season, go: { view: "season", season: season?.id || "" } }))) : null}
        </>
      ) : null}
      {ep && group ? (
        <>
          <span className="muted" aria-hidden>/</span>
          {part(ep.id.toUpperCase(), { view: "direct", episode: ep.id, at: "" }, route.view === "direct" && !route.at, "crumb-episode")}
          {menu("Switch episode", group.episodes.map((row) => ({ key: row.id, text: `${row.id.toUpperCase()} · ${row.title || "Episode"}`, on: row.id === ep.id, go: { view: "direct", episode: row.id, at: "" } })))}
        </>
      ) : null}
    </nav>
  );
}
