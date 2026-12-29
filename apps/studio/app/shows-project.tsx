"use client";

import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type OlfEntry, type OlfEpisode, type OlfShow, type ShowRoute, cardFrame, durationSeconds, entryName, episodeGroups, episodeShots, fileUrl, filmKeyframe, findEntry, framingShort, mediaMissing, mediaUrl, onlyHeard, sheetsOf, shotTitle, shownIn, takesOf, undecidedTake } from "../lib/shows";
import { FORMATS, filmsOf, formatOf, frameOf } from "../lib/shows-films";
import { type GridContext, boardState, dotOf, episodeSteps, groupOf, groupTone, headingPlace, lengthText, sceneWords, seasonTitle, shotSteps, shotTone, staleText, stateOf, tally } from "../lib/shows-grids";
import { codeOf, coded, counted, episodeLine, episodeName, episodeTitle, isMovie, level, movieScenes, sceneCall, small } from "../lib/shows-words";
import { shotDecision, shotNumber, stillOf } from "../lib/shows-assets";
import { worldRoute, worldRows } from "../lib/shows-world";
import { ShotCard, arrowFocus } from "./shows-direct";
import { GridCard, episodeCard } from "./shows-grids";
import { layoutUrl } from "./shows-next-step";
import { BackButton, type Stage, StagePane } from "./shows-review";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { useKept } from "./ui/kept";
import { RefView } from "./ui/ref-thumb";
import "./shows-project.css";

/**
 * The project beside its talk (COREPRODUC-1013, 1060). Its first page has the form of the template: the story of a movie
 * scene by scene, the seasons and the episodes of a series, the films of a campaign. While nothing is made it is the plan.
 * Nothing here changes a value or makes something: the person says it in the talk, and the agent offers each step there
 * (`shows-step.tsx`).
 */

/** The picture that stands for a project: the first shot that has one, else "". */
export const firstPicture = (show: OlfShow): string => show.episodes.flatMap(episodeShots).map((id) => stillOf(show, id)).find(Boolean) || "";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The line below the title of a project: how large it is and what waits, or, while nothing is made, the look and the frame. */
export function projectLine(show: OlfShow, ctx: GridContext): string {
  const films = filmsOf(show);
  const shots = films.flatMap(({ first }) => episodeShots(first));
  const tones = show.episodes.flatMap((episode) => episodeSteps(show, episode, ctx).map((step) => step.tone));
  if (!Object.keys(show.takes).length) {
    // Before the agent's first words the show has only the values of an empty one.
    const said = shots.length || show.bible.character.length || show.title !== "New show";
    const drawn = [...show.bible.character, ...(show.bible.prop || [])].some((entry) => Object.keys(entry.files).length);
    const look = said ? [String(show.style?.data.look?.medium || ""), show.frame || ""] : [];
    return ["Plan", drawn ? "no shot is drawn yet" : "nothing is made yet", ...look].filter(Boolean).join(" · ");
  }
  const seasons = episodeGroups(show).filter(({ season }) => season).length;
  const scenes = movieScenes(show).length;
  const size = films.length > 1 ? [seasons > 1 ? counted(show, "season", seasons) : "", counted(show, "episode", films.length)] : [scenes ? count(scenes, "scene") : "", count(shots.length, "shot"), lengthText(shots, show)];
  return [...size, tally(tones), staleText(show, show.episodes.flatMap(episodeShots), ctx)].filter(Boolean).join(" · ");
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

/** The people and the things of a plan, large: the person checks who they are before anything is drawn. */
function Cast({ show, early }: { show: OlfShow; /** The plan is not written yet. */ early: boolean }) {
  const [large, setLarge] = useState<{ src: string; name: string } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const cast = show.bible.character;
  const rows = [
    { name: "Characters", entries: cast, blanks: early ? Math.max(0, 3 - cast.length) : 0, testId: "plan-character" },
    { name: "Things", entries: (show.bible.prop || []).filter((entry) => entry.used_in.length || Object.keys(entry.files).length), blanks: 0, testId: "plan-thing" },
  ].filter((row) => row.entries.length || row.blanks);
  return (
    <>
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
      {large ? <RefView src={large.src} kind="image" label={large.name} onClose={() => (setLarge(null), opener.current?.focus())} /> : null}
    </>
  );
}

const [FACES, PLACES] = [4, 2]; // so many names have a place on the line; World has the rest

/** Who and where the show is, on one line: a face and a name for each person, the names of the places, and the way to World. */
function Faces({ show, onRoute }: { show: OlfShow; onRoute: (route: ShowRoute) => void }) {
  const rows = useMemo(() => worldRows(show), [show]);
  const people = rows.filter((row) => row.kind === "Character");
  const places = rows.filter((row) => row.kind === "Place");
  const shown = [...people.slice(0, FACES), ...places.slice(0, PLACES)];
  if (!rows.length) return null;
  return (
    <div className="olf-faces" role="group" aria-label="World" data-testid="project-faces">
      {shown.map((row) => {
        const picture = row.gone ? undefined : row.pictures[0];
        return (
          <button key={row.id} type="button" className="olf-face" onClick={() => onRoute(worldRoute(row.id))} data-testid="project-face" data-entry={row.id}>
            {row.kind === "Character" ? <span className={`w-face${picture?.views ? " w-four" : ""}`}>{picture ? <img src={picture.src} alt="" /> : null}</span> : null}
            <span>{row.name}</span>
            {row.fault ? <i className="w-dot" /> : null}
          </button>
        );
      })}
      <button type="button" className="olf-face is-all" onClick={() => onRoute(worldRoute())} data-testid="world-door">
        {rows.length > shown.length ? `All ${rows.length}` : "World"}
      </button>
    </div>
  );
}

/** One shot of a story: its picture, what happens or is said, and how it stands. */
function StoryShot({ show, id, n, ctx, onOpen }: { show: OlfShow; id: string; /** `Shot 03`. */ n: string; ctx: GridContext; onOpen: () => void }) {
  const shot = show.shots[id];
  const still = filmKeyframe(show, id, undecidedTake(show, id)?.id); // one press approves this take
  const layout = still ? "" : layoutUrl(show, id);
  const src = still?.file && !mediaMissing(show, still) ? fileUrl(show.path, still.file) : layout;
  const { state, words } = shotDecision(show, id, null, Boolean(ctx.busy[id]));
  const dot = dotOf(shotTone(show, id, ctx));
  const seen = shownIn(show, id);
  const said = shot.dialogue || [];
  // What is said takes the place of "Mira speaks."; a voice from outside comes after what the picture shows.
  const action = shot.error || (said.length && seen.includes(said[0].speaker) ? "" : shot.description);
  const facts = [n, shot.duration && `${+durationSeconds(shot.duration).toFixed(1)} s`, state === "empty" && !ctx.busy[id] ? "" : words].filter(Boolean).join(" · ");
  const name = (speaker: string) => entryName(findEntry(show, speaker), speaker);
  return (
    <button type="button" className="olf-story-shot" onClick={onOpen} data-testid="story-shot" data-shot={id} data-state={ctx.busy[id] ? "working" : state}>
      <span className="olf-gcard-still">
        {src ? <img src={src} alt="" loading="lazy" decoding="async" /> : <span className="olf-gcard-ph">{framingShort(shot.camera) || "No picture yet"}</span>}
        {dot ? <span className={`olf-gcard-dot is-${dot}`} aria-hidden data-testid="card-dot" data-tone={dot} /> : null}
      </span>
      <span className="olf-story-words">
        {action || !said.length ? <span>{action || shotTitle(show, id)}</span> : null}
        {said.map((row, i) => (
          <span key={i} className="olf-story-line">
            <b>
              {name(row.speaker)}
              {seen.includes(row.speaker) ? "" : ", off screen"}
            </b>
            <span>{row.line}</span>
          </span>
        ))}
        <span className="olf-story-facts">{facts}</span>
      </span>
    </button>
  );
}

/** The story of a film, scene by scene, as a script with its pictures: the main page of a movie. */
export function Story({ show, episode, ctx, onShot }: { show: OlfShow; episode: OlfEpisode; ctx: GridContext; onShot: (shot: string) => void }) {
  const ids = episodeShots(episode);
  const step = (event: KeyboardEvent<HTMLElement>) => arrowFocus(event, ".olf-story-shot");
  return (
    <div className="olf-story" data-frame={cardFrame(show, episode)} role="group" aria-label="Story" onKeyDown={step} data-testid="story">
      {episode.scenes.map((scene) => {
        const { name, call } = sceneWords(show, scene);
        const { time } = headingPlace(scene.heading);
        const facts = [[name === call ? "" : name, time.toLowerCase()].filter(Boolean).join(", "), lengthText(scene.shots, show)].filter(Boolean).join(" · ");
        return (
          <section key={scene.id} data-scene={scene.id} data-testid="story-scene">
            <h3>
              <b>{call}</b>
              {facts ? <span>{facts}</span> : null}
            </h3>
            {scene.shots.length ? (
              <div className="olf-story-shots">
                {scene.shots.map((id) => (
                  <StoryShot key={id} show={show} id={id} n={shotNumber(ids, id)} ctx={ctx} onOpen={() => onShot(id)} />
                ))}
              </div>
            ) : (
              <p className="muted olf-small-text">No shots yet.</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** The shots of a film on the cards of the grid. */
function ShotCards({ show, episode, name, ids, shown = ids, ctx, onShot }: { show: OlfShow; episode: OlfEpisode; name: string; /** All shots of the film: a shot keeps its number. */ ids: string[]; shown?: readonly string[]; ctx: GridContext; onShot: (shot: string) => void }) {
  const steps = shotSteps(show, shown, ctx);
  return (
    <div className="olf-ggrid olf-direct-grid" data-frame={cardFrame(show, episode)} role="group" aria-label={name} onKeyDown={(event) => arrowFocus(event, ".olf-gcard")}>
      {shown.map((id) => {
        const { state, words, take } = shotDecision(show, id, null, Boolean(ctx.busy[id]));
        return <ShotCard key={id} show={show} id={id} label={shotNumber(ids, id)} state={state} words={words} take={take} working={ctx.busy[id] || ""} cut={null} notes={ctx.notes(id)} steps={steps} planned onOpen={() => onShot(id)} />;
      })}
    </div>
  );
}

/** The state of a film in one format or version: `3 to decide`, `Approved · 1 stale`, and the tone of its dot. */
function filmState(show: OlfShow, episode: OlfEpisode, ctx: GridContext): { words: string; dot: ReturnType<typeof dotOf> } {
  const tones = episodeSteps(show, episode, ctx).map((step) => step.tone);
  return { words: [boardState(tones), staleText(show, episodeShots(episode), ctx)].filter(Boolean).join(" · "), dot: dotOf(groupTone(tones)) };
}

/** The formats and versions of the film on screen, as buttons, each with a dot while something in it waits or is made. None when it has only one. */
export function Formats({ show, episode, ctx, onOpen }: { show: OlfShow; episode: OlfEpisode; ctx: GridContext; onOpen: (episode: string) => void }) {
  const film = filmsOf(show).find(({ all }) => all.some((one) => one.id === episode.id));
  if (!film || film.all.length < 2) return null;
  return (
    <div className="olf-seasons" role="group" aria-label="Formats and versions" data-testid="film-formats">
      {film.all.map((one) => {
        const { words, dot } = filmState(show, one, ctx);
        return (
          <button key={one.id} type="button" aria-pressed={one.id === episode.id} aria-label={`${formatOf(show, one)} · ${words}`} title={one.title === film.first.title ? undefined : one.title} onClick={() => one.id === episode.id || onOpen(one.id)} data-testid="film-format" data-episode={one.id}>
            {formatOf(show, one)}
            {dot ? <span className={`olf-format-dot is-${dot}`} aria-hidden /> : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The films of a campaign, each in its formats and versions (COREPRODUC-1060): the main page of a campaign. A picture opens
 * its film. The newest version is on the board, and the others have their letters below it. A format that is not made asks for
 * it in the talk (`onAsk`): the agent writes it, and says what it costs.
 */
export function Board({ show, ctx, films, onOpen, onAsk }: { show: OlfShow; ctx: GridContext; films: ReturnType<typeof filmsOf>; onOpen: (episode: string) => void; onAsk?: (words: string) => void }) {
  return (
    <div className="olf-films" role="table" aria-label={level(show, "episode").many} onKeyDown={(event) => arrowFocus(event, ".olf-films-cell > button:first-child")} data-testid="board">
      <div role="row" className="olf-films-head">
        <span role="columnheader">{level(show, "episode").one}</span>
        {FORMATS.map(([aspect, name]) => (
          <span key={aspect} role="columnheader">
            {name} <span className="muted">{aspect}</span>
          </span>
        ))}
      </div>
      {films.map(({ first, all }) => {
        const [name, ids] = [episodeTitle(show, first), episodeShots(first)];
        return (
          <div key={first.id} role="row" data-testid="board-film" data-key={first.id}>
            <div role="rowheader" className="olf-films-film">
              <b>{name}</b>
              <span className="muted">{[lengthText(ids, show), count(ids.length, "shot")].filter(Boolean).join(" · ")}</span>
            </div>
            {FORMATS.map(([aspect, format]) => {
              const own = all.filter((one) => frameOf(show, one) === aspect).reverse(); // the newest version first
              const cell = own.length ? episodeCard(show, own[0], ctx) : null;
              const { words: state, dot } = own.length ? filmState(show, own[0], ctx) : { words: "", dot: "" };
              const wish = `Make ${name} ${format.toLowerCase()} too (${aspect}).`;
              return (
                <div key={aspect} role="cell" className="olf-films-cell" data-frame={aspect} data-testid="board-cell">
                  {cell ? (
                    <button type="button" className="olf-films-still" aria-label={`${name}, ${format.toLowerCase()} · ${state}`} onClick={() => onOpen(cell.key)} data-testid="grid-card" data-key={cell.key}>
                      {cell.still ? <img src={cell.still.src} alt="" loading="lazy" decoding="async" /> : <span className="olf-gcard-ph">{cell.placeholder}</span>}
                      {dot ? <span className={`olf-gcard-dot is-${dot}`} aria-hidden data-testid="card-dot" data-tone={dot} /> : null}
                    </button>
                  ) : (
                    <button type="button" className="olf-films-still is-none" disabled={!onAsk} aria-label={`${name}, ${format.toLowerCase()} · Not made`} title={onAsk ? "Ask for it in the talk" : undefined} onClick={() => onAsk?.(wish)} data-testid="board-none">
                      Not made
                    </button>
                  )}
                  {cell ? (
                    <span className="olf-films-facts">
                      {(own.length > 1 ? own : []).map((one, n) => {
                        const { words, dot } = filmState(show, one, ctx);
                        return (
                          <button key={one.id} type="button" className="olf-link" aria-label={`${name}, ${formatOf(show, one)} · ${words}`} title={one.title === first.title ? undefined : one.title} onClick={() => onOpen(one.id)} data-testid="board-version" data-key={one.id}>
                            {formatOf(show, one).slice(-1)}
                            {n && dot ? <span className={`olf-format-dot is-${dot}`} aria-hidden /> : null}{/* the picture has the dot of the newest */}
                          </button>
                        );
                      })}
                      <span>{state}</span>
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** The episodes of a series by season, or the films of a campaign: the main page of each. */
function Episodes({ show, ctx, onRoute, onAsk }: { show: OlfShow; ctx: GridContext; onRoute: (route: ShowRoute) => void; onAsk?: (words: string) => void }) {
  const groups = episodeGroups(show).filter(({ episodes }) => episodes.length);
  const [season, setSeason] = useKept(`season:${show.path}`, groups[0]?.season?.id || "");
  const group = groups.find((one) => (one.season?.id || "") === season) || groups[0];
  const many = level(show, "episode").many;
  return (
    <>
      {groups.length > 1 ? (
        <div className="olf-seasons" role="group" aria-label={level(show, "season").many} data-testid="project-seasons">
          {groups.map((one) => (
            <button key={one.season?.id || ""} type="button" aria-pressed={one === group} onClick={() => setSeason(one.season?.id || "")} data-testid="project-season">
              {seasonTitle(one.season, show)}
            </button>
          ))}
        </div>
      ) : null}
      {show.template === "ad" ? (
        <Board show={show} ctx={ctx} films={filmsOf(show, group?.episodes)} onOpen={(episode) => onRoute({ view: "direct", episode, at: "" })} onAsk={onAsk} />
      ) : (
        <div className="olf-ggrid" data-frame={cardFrame(show)} role="group" aria-label={many} onKeyDown={(event) => arrowFocus(event, ".olf-gcard")} data-testid="project-episodes">
          {filmsOf(show, group?.episodes).map(({ first: episode, all }) => {
            const card = episodeCard(show, episode, ctx, all);
            return <GridCard key={episode.id} name={card.name} facts={card.facts} still={card.still} placeholder={card.placeholder || "No still yet"} steps={card.steps} dot={coded(show) ? "" : dotOf(card.tone)} label={`${card.name} · ${card.facts}`} onOpen={() => onRoute({ view: "direct", episode: episode.id, at: "" })} testId="grid-card" data={{ key: episode.id }} />;
          })}
        </div>
      )}
    </>
  );
}

/**
 * The project in the panel: its first page, or the shots of one of its films.
 *
 * Args:
 *   film: The episode whose shots are on screen; "": the first page of the project.
 *   ctx: The renders that run and the open notes, as for the grids.
 *   at: The scene of the route, else the shot that the talk is about: the panel starts there.
 *   onShot: Open a shot in the panel. onRoute: another place of the show. onFirst: the first page again.
 *   onPlay: Open the full cut of an episode, from its first approved video on.
 *   onGrow: The project on a page of its own. onAsk: Put a wish in the message field of the talk.
 */
export function ProjectPane({ show, stage, film, ctx, at, onShot, onRoute, onFirst, onPlay, onGrow, onAsk }: { show: OlfShow; stage: Stage; film: string; ctx: GridContext; at?: string; onShot: (shot: string) => void; onRoute: (route: ShowRoute) => void; onFirst: () => void; onPlay: (episode: string) => void; onGrow: () => void; onAsk?: (words: string) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const every = filmsOf(show).map(({ first }) => first);
  const films = every.filter((episode) => episodeShots(episode).length);
  const board = show.template === "ad"; // the first page of a campaign, also with one film
  const alone = every.length === 1 ? every[0] : undefined; // a show of one film has its shots on the first page
  const formats = (episode: OlfEpisode) => <Formats show={show} episode={episode} ctx={ctx} onOpen={(one) => onRoute({ view: "direct", episode: one, at: "" })} />;
  const early = !films.length;
  const draft = Boolean(show.start);
  const open = early || (!board && film === alone?.id) ? undefined : show.episodes.find((one) => one.id === film);
  useEffect(() => {
    if (!at) return;
    root.current?.querySelector(`[data-scene="${CSS.escape(at)}"]`)?.scrollIntoView({ block: "start" });
    root.current?.querySelector(`[data-shot="${CSS.escape(at)}"]`)?.scrollIntoView({ block: "center" });
  }, [at, film]);
  const play = (episode?: OlfEpisode) =>
    episode && episodeShots(episode).some((id) => takesOf(show, id, "video").some((take) => take.status === "approved")) ? (
      <button type="button" className="ghost olf-play-cut" onClick={() => onPlay(episode.id)} data-testid="plan-play">
        <DockIcon d={DOCK_ICON.start} />
        Play cut
      </button>
    ) : null;
  const shots = (episode: OlfEpisode): ReactNode => (isMovie(show) ? <Story show={show} episode={episode} ctx={ctx} onShot={onShot} /> : <ShotCards show={show} episode={episode} name="Shots" ids={episodeShots(episode)} ctx={ctx} onShot={onShot} />);
  if (open) {
    const steps = episodeSteps(show, open, ctx);
    const ids = episodeShots(open);
    const season = groupOf(show, { episode: open.id })?.season || null;
    return (
      <StagePane
        stage={stage}
        back={<BackButton label={show.title} onBack={onFirst} />}
        eyebrow={show.title}
        title={episodeName(show, open)}
        line={[coded(show) ? codeOf(open) : "", season && episodeGroups(show).length > 1 ? seasonTitle(season, show) : "", count(ids.length, "shot"), lengthText(ids, show), stateOf(steps.map((step) => step.tone)), staleText(show, ids, ctx)].filter(Boolean).join(" · ")}
        label="Project"
        closes
        named
        more={play(open)}
        onGrow={onGrow}
      >
        <div className="olf-plan-cards" ref={root} data-testid="plan" data-film={open.id}>
          <section>
            {formats(open)}
            {ids.length ? shots(open) : <p className="muted">No shots yet.</p>}
          </section>
        </div>
      </StagePane>
    );
  }
  return (
    <StagePane stage={stage} title={show.title} line={projectLine(show, ctx)} label="Project" closes more={play(alone)} onGrow={early && draft ? undefined : onGrow}>
      <div className="olf-plan-cards" ref={root} data-testid="plan">
        {draft ? <Cast show={show} early={early} /> : <Faces show={show} onRoute={onRoute} />}
        {early ? (
          <section>
            <h3>Shots</h3>
            <div className="olf-ggrid olf-direct-grid" data-frame={cardFrame(show)}>
              <Blanks count={6} />
            </div>
          </section>
        ) : draft ? (
          // The plan of each film, all on one page: the person reads it before the first picture.
          films.map((episode) => (
            <section key={episode.id} data-testid="plan-episode" data-episode={episode.id}>
              {movieScenes(show).length ? null : <h3>{films.length > 1 ? episodeLine(show, episode) : "Shots"}</h3>}
              {formats(episode)}
              {shots(episode)}
            </section>
          ))
        ) : (
          <>
            {board || !alone ? (
              <section>
                <Episodes show={show} ctx={ctx} onRoute={onRoute} onAsk={onAsk} />
              </section>
            ) : null}
            {alone ? (
              <section data-testid="plan-episode" data-episode={alone.id}>
                {board ? <h3>Shots</h3> : formats(alone)}
                {shots(alone)}
              </section>
            ) : null}
          </>
        )}
      </div>
    </StagePane>
  );
}
