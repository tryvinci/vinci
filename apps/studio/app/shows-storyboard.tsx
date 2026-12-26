"use client";

import { type FormEvent, useState } from "react";
import {
  FRAMINGS,
  type OlfEpisode,
  type OlfScene,
  type OlfShow,
  busyText,
  entryName,
  episodeStats,
  fileUrl,
  findEntry,
  framingShort,
  runtimeText,
  frames,
  shotState,
  shownKeyframe,
  shotLabel,
  takesSummary,
} from "../lib/shows";
import { BatchButtons, type Batches, LOCKED, type RunBatch, ScriptForm, type ShotFields } from "./shows-add";
import { Pick, PillFrame, StalePill, StatusPill } from "./shows-parts";

/**
 * The two old views of an episode, Storyboard and Shots. The local Studio has the director's grids in their
 * place (product owner, 2026-12-25, COREPRODUC-971); a website has no director view (`directOn`), so it keeps them.
 */

/** `loc/lighthouse · night · Mira Sol (winter, night outfit)`. */
function sceneLine(show: OlfShow, scene: OlfScene): string {
  const cast = (scene.characters || []).map((id) => {
    const look = scene.looks?.[id];
    const parts = [look?.form, look?.outfit && look.outfit !== "default" ? `${look.outfit} outfit` : null].filter(Boolean);
    return `${entryName(findEntry(show, id), id)}${parts.length ? ` (${parts.join(", ")})` : ""}`;
  });
  return [scene.location, scene.variant, ...cast].filter(Boolean).join(" · ");
}

/**
 * Storyboard (Claude Design, screen 1): every scene of an episode with its shots. The cards are for
 * review, as in the design: a card opens the shot page, which draws keyframes, approves takes and
 * renders video. The header runs batches for the episode, as in the design: re-render what is stale,
 * and animate the approved keyframes, each after one price check. "Shot list from script" turns a
 * pasted script into new scenes and shots (rules first; a text model on request).
 */
export function StoryboardView({
  show,
  episode,
  busy,
  batches,
  locked,
  onBatch,
  onOpenShot,
  onAddShot,
  onAddScene,
  onCast,
  onImportScript,
}: {
  show: OlfShow;
  episode: OlfEpisode;
  busy: Record<string, string>;
  batches: Batches | null;
  locked: boolean;
  onBatch: RunBatch;
  onOpenShot: (id: string) => void;
  /** Add a shot at the end of a scene; the page then opens the new shot (no dead end on the storyboard). */
  onAddShot: (scene: string, fields: ShotFields) => void;
  onAddScene: (heading: string) => void;
  /** Set who is in a scene (bible character IDs, slot order): its shots take this cast. */
  onCast: (scene: string, characters: string[]) => Promise<unknown>;
  /** Add a script's scenes and shots to the episode; true when they were written. */
  onImportScript: (script: string) => Promise<boolean>;
}) {
  const stats = episodeStats(show, episode);
  const [script, setScript] = useState<string | null>(null); // null: the script panel is closed
  return (
    <section data-testid="shows-storyboard">
      <header className="olf-head">
        <div>
          <h1>Storyboard</h1>
          <p className="muted">Approve a keyframe for each shot before you animate. Stills are cheap to redo.</p>
        </div>
        <div className="olf-head-actions" data-testid="batch-actions">
          <BatchButtons key={`${show.path}\n${episode.id}`} batches={batches} off={locked || !batches || Object.keys(busy).length > 0} onBatch={onBatch}>
            <button
              type="button"
              className="ghost"
              disabled={locked}
              title={locked ? LOCKED : undefined}
              aria-pressed={script !== null}
              onClick={() => setScript(script === null ? "" : null)}
              data-testid="script-open"
            >
              Shot list from script
            </button>
          </BatchButtons>
        </div>
      </header>
      {locked ? (
        <p className="olf-locked" role="status" data-testid="shows-locked">
          {LOCKED}
        </p>
      ) : null}
      {script !== null ? (
        <section className="script-import" data-testid="script-import">
          <ScriptForm show={show} episode={episode} script={script} onScript={setScript} onAdd={async () => (await onImportScript(script)) && setScript(null)} onCancel={() => setScript(null)} />
        </section>
      ) : null}
      <div className="olf-stats" data-testid="shows-stats">
        <div className="olf-stat">
          <span>Shots</span>
          <b>{stats.shots}</b>
        </div>
        <div className="olf-stat">
          <span>Keyframes approved</span>
          <b className="tone-ok">
            {stats.approved} / {stats.shots}
          </b>
        </div>
        <div className="olf-stat">
          <span>Stale takes</span>
          <b className={stats.stale ? "tone-stale" : ""}>{stats.stale}</b>
        </div>
        <div className="olf-stat">
          <span>Runtime</span>
          <b>{runtimeText(stats.runtime)}</b>
        </div>
      </div>
      {episode.scenes.map((scene) => (
        <section key={scene.id} className="olf-scene" data-testid="shows-scene" data-scene={scene.id}>
          <header>
            <h2>{scene.heading || scene.id}</h2>
            <code>{scene.id}</code>
            <span className="muted">{sceneLine(show, scene)}</span>
            <SceneCast show={show} cast={scene.characters || []} locked={locked} onCast={(ids) => onCast(scene.id, ids)} />
          </header>
          <div className="olf-board">
            {scene.shots.map((id) => (
              <ShotCard key={id} show={show} id={id} busy={busy[id]} onOpen={() => onOpenShot(id)} />
            ))}
            <AddShot locked={locked} onAdd={(fields) => onAddShot(scene.id, fields)} />
          </div>
        </section>
      ))}
      <AddScene locked={locked} first={!episode.scenes.length} onAdd={onAddScene} />
    </section>
  );
}

/**
 * Who is in a scene: one toggle per bible character. The scene's shots take this cast, so their
 * pills and scene lab pins come from it. Bug fixed (first report 2026-11-24, one user,
 * COREPRODUC-770): a scene made with Add scene had no cast and no way to set one.
 */
function SceneCast({ show, cast, locked, onCast }: { show: OlfShow; cast: string[]; locked: boolean; onCast: (ids: string[]) => Promise<unknown> }) {
  const people = show.bible.character || [];
  // One save at a time: a second click before the reload would send a cast built from the old one.
  const [saving, setSaving] = useState(false);
  if (!people.length) return null;
  return (
    <span className="olf-chips olf-scene-cast" role="group" aria-label="Cast of this scene" data-testid="scene-cast">
      {people.map((entry) => {
        const on = cast.includes(entry.id);
        return (
          <button
            key={entry.id}
            type="button"
            className="olf-chip-btn"
            aria-pressed={on}
            disabled={locked || saving}
            title={locked ? LOCKED : on ? "Remove from this scene" : "Add to this scene: its shots get a pin for this character"}
            onClick={() => {
              setSaving(true);
              void onCast(on ? cast.filter((id) => id !== entry.id) : [...cast, entry.id]).finally(() => setSaving(false));
            }}
            data-testid="scene-cast-toggle"
          >
            {entryName(entry, entry.id)}
          </button>
        );
      })}
    </span>
  );
}

/** Design "+ Add shot": a dashed card that opens a short form (what happens, length, framing). */
function AddShot({ locked, onAdd }: { locked: boolean; onAdd: (fields: ShotFields) => void }) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [seconds, setSeconds] = useState("3");
  const [framing, setFraming] = useState("medium");
  if (!open) {
    return (
      <button type="button" className="olf-card olf-add" disabled={locked} title={locked ? LOCKED : undefined} onClick={() => setOpen(true)} data-testid="add-shot">
        + Add shot
      </button>
    );
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    onAdd({ description: description.trim(), duration: `${seconds}s`, framing });
    setOpen(false);
    setDescription("");
  }
  return (
    <form className="olf-card olf-add-form" onSubmit={submit} data-testid="add-shot-form">
      <textarea className="olf-input olf-textarea" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What happens in the shot" aria-label="Shot description" autoFocus />
      <div className="olf-row">
        <input className="olf-input" type="number" min={0.5} step={0.5} value={seconds} onChange={(e) => setSeconds(e.target.value)} aria-label="Length in seconds" />
        <Pick value={framing} options={FRAMINGS} onPick={(v) => v && setFraming(v)} label="Framing" />
      </div>
      <div className="olf-row">
        <button type="submit" className="run olf-small olf-grow" disabled={!description.trim() || !(Number(seconds) > 0)}>
          Add shot
        </button>
        <button type="button" className="ghost olf-small" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** A new scene: its heading (INT. LAMP ROOM - NIGHT). An episode with no scenes asks for one. */
function AddScene({ locked, first, onAdd }: { locked: boolean; first: boolean; onAdd: (heading: string) => void }) {
  const [open, setOpen] = useState(false);
  const [heading, setHeading] = useState("");
  if (!open && !first) {
    return (
      <button type="button" className="ghost olf-small olf-add-scene" disabled={locked} title={locked ? LOCKED : undefined} onClick={() => setOpen(true)} data-testid="add-scene">
        + Add scene
      </button>
    );
  }
  return (
    <form
      className="olf-add-scene-form"
      onSubmit={(event) => {
        event.preventDefault();
        onAdd(heading.trim());
        setHeading("");
        setOpen(false);
      }}
      data-testid="add-scene-form"
    >
      {first ? <p className="muted">This episode has no scenes yet. Write its heading (where and when), then Add scene.</p> : null}
      <div className="olf-row">
        <input className="olf-input olf-grow" value={heading} onChange={(e) => setHeading(e.target.value)} placeholder="INT. LAMP ROOM - NIGHT" aria-label="Scene heading" autoFocus={!first} />
        <button
          type="submit"
          className="run olf-small"
          disabled={locked || !heading.trim()}
          title={locked ? LOCKED : heading.trim() ? undefined : "Write the scene heading first, for example INT. LAMP ROOM - NIGHT."}
          data-testid="add-scene-submit"
        >
          Add scene
        </button>
        {first ? null : (
          <button type="button" className="ghost olf-small" onClick={() => setOpen(false)}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/** One shot on the storyboard: its keyframe (else its framing), its state and its tags. A click opens it. */
function ShotCard({ show, id, busy, onOpen }: { show: OlfShow; id: string; busy?: string; onOpen: () => void }) {
  const shot = show.shots[id];
  const state = shotState(show, id);
  const keyframe = shownKeyframe(show, id);
  return (
    <button
      type="button"
      className={`olf-card${state === "stale" ? " is-stale" : ""}`}
      onClick={onOpen}
      aria-label={`Open shot ${id}`}
      data-testid="shot-card"
      data-shot={id}
      data-state={state}
    >
      <span className="olf-card-thumb">
        {keyframe?.file ? (
          <img src={fileUrl(show.path, keyframe.file)} alt="" />
        ) : shot.storyboard ? (
          // A staged shot shows its 3D pin frame until it has a keyframe.
          <>
            <img src={`${fileUrl(show.path, shot.storyboard)}&v=${String(shot.control?.storyboard || "").slice(6, 18)}`} alt="" />
            <span className="olf-pills-tag">3D · {framingShort(shot.camera)}</span>
          </>
        ) : shot.pills?.start.length ? (
          <>
            <PillFrame pills={shot.pills} />
            <span className="olf-pills-tag">{framingShort(shot.camera)}</span>
          </>
        ) : (
          <span className="olf-card-ph">{framingShort(shot.camera)}</span>
        )}
        <span className="olf-card-tags">
          {state === "error" ? (
            <span className="olf-pill status-rejected">error</span>
          ) : keyframe ? (
            <StatusPill status={keyframe.status} />
          ) : (
            <span className="olf-pill">no takes</span>
          )}
        </span>
        {state === "stale" ? (
          <span className="olf-card-stale">
            <StalePill />
          </span>
        ) : null}
        {busy ? <span className="olf-busy">{busyText(busy)}</span> : null}
      </span>
      <span className="olf-card-body">
        <span className="olf-card-line">
          <code>{shotLabel(id)}</code>
          <span>{frames(shot.duration)}</span>
        </span>
        <span className="olf-card-desc">{shot.error || shot.description}</span>
        <span className="olf-card-meta">{takesSummary(show, id)}</span>
      </span>
    </button>
  );
}

/** Shots: one table row per shot of the episode. */
export function ShotsTable({
  show,
  episode,
  onOpenShot,
}: {
  show: OlfShow;
  episode: OlfEpisode;
  onOpenShot: (id: string) => void;
}) {
  return (
    <section data-testid="shows-shots">
      <header className="olf-head">
        <div>
          <h1>Shots</h1>
          <p className="muted">Every shot of the episode, in play order.</p>
        </div>
      </header>
      <table className="olf-table">
        <thead>
          <tr>
            <th>Shot</th>
            <th>Scene</th>
            <th>Camera</th>
            <th>What happens</th>
            <th>Length</th>
            <th>Keyframe</th>
            <th>Takes</th>
          </tr>
        </thead>
        <tbody>
          {episode.scenes.flatMap((scene) =>
            scene.shots.map((id) => {
              const shot = show.shots[id];
              const keyframe = shownKeyframe(show, id);
              return (
                <tr key={id} onClick={() => onOpenShot(id)} data-testid="shots-row">
                  <td>
                    {/* A button for the keyboard; its click reaches the row's handler. */}
                    <button type="button" className="olf-link" aria-label={`Open shot ${id}`}>
                      <code>{shotLabel(id)}</code>
                    </button>
                  </td>
                  <td>{scene.heading || scene.id}</td>
                  <td>
                    <code>{framingShort(shot.camera)}</code>
                  </td>
                  <td className="olf-table-desc">{shot.error || shot.description}</td>
                  <td>{frames(shot.duration)}</td>
                  <td>{keyframe ? <StatusPill status={keyframe.status} /> : <span className="muted">none</span>}</td>
                  <td>
                    {takesSummary(show, id)} {shotState(show, id) === "stale" ? <StalePill /> : null}
                  </td>
                </tr>
              );
            }),
          )}
        </tbody>
      </table>
    </section>
  );
}
