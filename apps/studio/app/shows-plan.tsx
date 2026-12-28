"use client";

import { type ReactNode, useRef, useState } from "react";
import { type OlfEntry, type OlfEpisode, type OlfShow, cardFrame, entryName, episodeShots, mediaUrl, onlyHeard, sheetsOf, takesOf } from "../lib/shows";
import { type GridContext, episodeSteps, sceneWords, shotSteps, tally } from "../lib/shows-grids";
import { episodeLine, movieScenes, sceneCall } from "../lib/shows-words";
import { shotDecision, shotNumber } from "../lib/shows-assets";
import { ShotCard, arrowFocus } from "./shows-direct";
import { GridCard } from "./shows-grids";
import { type Stage, StagePane } from "./shows-review";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { RefView } from "./ui/ref-thumb";

/**
 * The plan of a show beside the talk that writes it (COREPRODUC-1013): the page of the start thread has it in the place
 * of the takes. Nothing here changes a value or makes something: the person says it in the talk, and the agent offers each
 * step there (`shows-step.tsx`).
 */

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
 * The plan's side of the page: the title, what is made, the characters, the things that a shot shows or that have a picture,
 * and the shots of each episode (of each scene in a movie) on the cards of the grid.
 *
 * Args:
 *   ctx: The renders that run and the open notes, as for the grids.
 *   onShot: Open the page of a shot. onPlay: open the full cut of an episode, from its first approved video on.
 */
export function PlanPane({ show, stage, back, ctx, onShot, onPlay }: { show: OlfShow; stage: Stage; back: ReactNode; ctx: GridContext; onShot: (shot: string) => void; onPlay: (episode: string) => void }) {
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
  const play = (episode?: OlfEpisode) =>
    episode && episodeShots(episode).some((id) => takesOf(show, id, "video").some((take) => take.status === "approved")) ? (
      <button type="button" className="ghost olf-play-cut" onClick={() => onPlay(episode.id)} data-testid="plan-play">
        <DockIcon d={DOCK_ICON.start} />
        Play cut
      </button>
    ) : null;
  return (
    <StagePane stage={stage} back={back} title={show.title} line={planLine(show, ctx)} label="Plan" more={episodes.length === 1 ? play(episodes[0]) : null}>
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
              <div className="olf-plan-film">
                <h3>{name}</h3>
                {episodes.length > 1 ? play(episode) : null}
              </div>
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
