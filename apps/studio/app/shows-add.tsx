"use client";

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  FRAMINGS,
  type OlfBatch,
  type OlfEpisode,
  type OlfScriptPreview,
  type OlfShow,
  costText,
  entryName,
  readyJobs,
  seasonLabel,
  spendText,
} from "../lib/shows";
import { inWords, level, thing } from "../lib/shows-words";
import { message } from "./shows-api";
import { Confirm, Field, Pick, focusHeading } from "./shows-parts";
import { ScriptStep } from "./shows-setup";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import "./shows-add.css";

/**
 * What adds to a show and renders many shots at once (COREPRODUC-971): the last card of a grid, the
 * dialogs that it and the ⋯ menu open (a shot with its scene, the shot list of a script, an episode), and
 * the batch buttons. The director's grids use all of it, the Storyboard of a website the last two.
 */

// A show with errors is locked: say why, on the page and on each locked control. Bug fixed (first
// occurrence, 2026-11-13 production crawl, COREPRODUC-642): Add shot and Add scene were off with no reason.
export const LOCKED = "This show has errors. Fix them on the Issues page to add or render shots.";

export type ShotFields = { description: string; duration: string; framing: string };
/** The dry runs of an episode's two batches: their jobs and price. */
export type Batches = { stale: OlfBatch; animate: OlfBatch; /** The show changed since, and the plans of now are not here yet. */ old?: boolean };
/** Runs the jobs of a dry run; `yes`: the person confirmed its price. */
export type RunBatch = (batch: OlfBatch, yes: boolean) => unknown;
/** The dialog that is open on a director's grid, or "". */
export type Adding = "" | "shot" | "script" | "episode";

/** The last card of a grid: a dashed still and what a click adds. */
export function AddCard({ label, off, onAdd, testId }: { label: string; /** Why it is off, or "". */ off: string; onAdd: () => void; testId: string }) {
  return (
    <button type="button" className="olf-gcard olf-gcard-new" disabled={Boolean(off)} title={off || undefined} onClick={onAdd} data-testid={testId}>
      <span className="olf-gcard-still">
        <DockIcon d={DOCK_ICON.add} />
      </span>
      <span className="olf-gcard-words">
        <b className="olf-gcard-name">{label}</b>
      </span>
    </button>
  );
}

/** `kf1 is stale (e02/s03/sh014 keyframe)`, one line per job: the button's tooltip. */
function jobList(batch: OlfBatch | undefined): string {
  return readyJobs(batch)
    .map((job) => `${job.shot} ${job.kind}: ${job.why}`)
    .join("\n");
}

/**
 * The two batches of an episode: render stale takes again, and animate the approved keyframes, each after one
 * price check for the whole batch. While it asks, the question takes the place of the buttons and of `children`.
 *
 * Args:
 *   batches: The dry runs of both, or null while they load.
 *   off: Nothing can render now (the show has errors, or a render runs).
 *   quiet: Only the buttons that have something to do, with their number (the director's grid, with `gridBatches`).
 *   second: Another button of the page is the main one (`usePlanStep`).
 */
export function BatchButtons({ batches, off, quiet = false, second = false, onBatch, children }: { batches: Batches | null; off: boolean; quiet?: boolean; second?: boolean; onBatch: RunBatch; children?: ReactNode }) {
  // The batch as it was at the press. Bug fixed (first occurrence, since 2026-11-09, found in the review of
  // COREPRODUC-971, 0 reports): the question read the newest plan, so its price grew under the pointer when
  // another keyframe was approved, and Confirm paid for both.
  const [ask, setAsk] = useState<OlfBatch | null>(null);
  const buttons = useRef<Partial<Record<OlfBatch["mode"], HTMLButtonElement | null>>>({});
  const stale = readyJobs(batches?.stale).length;
  const animate = readyJobs(batches?.animate).length;
  // A paid batch, or one with a model that has no flat price, asks once for the whole batch. So does one on
  // the person's own accounts (own, COREPRODUC-615): the account pays.
  const waits = Boolean(batches?.old) && !off;
  // `aria-disabled`: the pressed button keeps the focus while the batch runs. Bug fixed (since the first version, each press,
  // found in a review, 0 reports, COREPRODUC-1044): the focus was nowhere after Render, and Escape did nothing.
  const run = (batch: OlfBatch) => (waits || off ? undefined : batch.total || batch.unpriced.length || batch.own?.length ? setAsk(batch) : onBatch(batch, false));
  const focus = (mode: OlfBatch["mode"]) => window.setTimeout(() => buttons.current[mode]?.focus(), 0); // the button is back on the page
  if (ask) {
    const count = readyJobs(ask).length;
    return (
      <Confirm
        text={spendText(ask.total, ask.unpriced, `${count} ${count === 1 ? "render" : "renders"}`, ask.own)}
        onYes={() => {
          onBatch(ask, true);
          setAsk(null);
          focus(ask.mode);
        }}
        onNo={() => {
          setAsk(null);
          focus(ask.mode);
        }}
      />
    );
  }
  return (
    <>
      {children}
      {stale || !quiet ? (
        <button ref={(node) => void (buttons.current.stale = node)} type="button" className="ghost olf-batch olf-stale-btn" disabled={!stale} aria-disabled={off || waits} title={jobList(batches?.stale) || "Nothing is stale with a fresh input to render from."} onClick={() => batches && run(batches.stale)} data-testid="batch-stale">
          Re-render {stale} stale
        </button>
      ) : null}
      {animate || !quiet ? (
        <button ref={(node) => void (buttons.current.animate = node)} type="button" className={second ? "ghost olf-batch" : "run"} disabled={!animate} aria-disabled={off || waits} title={jobList(batches?.animate) || "Approve a keyframe first: the batch animates approved keyframes."} onClick={() => batches && run(batches.animate)} data-testid="batch-animate">
          {waits ? "Checking…" : `${quiet ? `Render ${animate} ${animate === 1 ? "video" : "videos"} ·` : "Animate approved · est."} ${costText(batches?.animate.total, batches?.animate.own)}`}
        </button>
      ) : null}
    </>
  );
}

/**
 * A script and the shot list that comes from it, with the button that adds its scenes and shots to the
 * episode (rules first; a text model on request).
 *
 * Args:
 *   onAdd: Writes them; the button is off while it runs.
 */
export function ScriptForm({ show, episode, script, onScript, onAdd, onCancel }: { show: OlfShow; episode: OlfEpisode; script: string; onScript: (text: string) => void; onAdd: () => Promise<unknown>; onCancel: () => void }) {
  const [view, setView] = useState<OlfScriptPreview | null>(null);
  const [adding, setAdding] = useState(false); // a second click while the first one writes would add the scenes twice (COREPRODUC-642)
  return (
    <>
      <ScriptStep script={script} onScript={onScript} path={show.path} onView={setView} />
      <footer className="setup-foot">
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="run"
          disabled={!view?.shots || adding}
          onClick={() => {
            setAdding(true);
            void onAdd().finally(() => setAdding(false));
          }}
          data-testid="script-add"
        >
          Add {view?.scenes.length || 0} {view?.scenes.length === 1 ? "scene" : "scenes"} · {view?.shots || 0} {view?.shots === 1 ? "shot" : "shots"} to {inWords(show, episode.id)}
        </button>
      </footer>
    </>
  );
}

/**
 * A dialog that adds something, or exports the film. Escape, × and a press outside close it, and the browser gives the focus back to
 * the control that opened it. What the person typed stays until it is added: the forms keep it.
 */
export function AddDialog({ open, title, wide = false, onClose, testId, children }: { open: boolean; title: string; wide?: boolean; onClose: () => void; testId: string; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = box.current;
    if (!dialog || dialog.open === open) return;
    if (!open) {
      dialog.close();
      // The control that opened it can be gone: the script button of an episode that has shots now. The focus is
      // then nowhere, or still on the closed dialog.
      const now = document.activeElement;
      if (now === document.body || dialog.contains(now)) focusHeading(dialog.closest<HTMLElement>("main"));
      return;
    }
    dialog.showModal();
    dialog.querySelector<HTMLElement>("textarea, input:not([hidden])")?.focus(); // showModal() starts at ×, the first control
    console.info("[shows] add dialog", testId);
  }, [open, testId]);
  return (
    <dialog
      ref={box}
      className={`olf-dialog olf-adder${wide ? " is-wide" : ""}`}
      aria-label={title}
      // Escape goes the way of ×. The browser tells of a close some ms later: a dialog that is open again then stays
      // open (bug fixed before release, review of COREPRODUC-971: Enter right after Escape did nothing in Chrome).
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return; // the file picker of the script box, closed with no file
        event.preventDefault();
        onClose();
      }}
      onClose={() => !box.current?.open && onClose()}
      // A press, not a click: a selection dragged out of a field ends outside, and must not close it.
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
      data-testid={testId}
    >
      <div className="olf-adder-in">
        <header>
          <h2>{title}</h2>
          <button type="button" className="olf-x" aria-label="Close" onClick={onClose}>
            <DockIcon d={DOCK_ICON.close} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

/** Run a form's write once at a time: whether it runs, and the engine's words when it was refused. */
function useWrite(): [boolean, string, (write: () => Promise<unknown>) => Promise<void>] {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (write: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await write();
    } catch (err) {
      console.warn("[shows] add refused", message(err));
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };
  return [busy, error, run];
}

/** The foot of a dialog's form: why it was refused, Cancel, and the button that adds. */
function AddFoot({ error, busy, off, label, onClose, testId }: { error: string; busy: boolean; off: boolean; label: string; onClose: () => void; testId: string }) {
  return (
    <footer>
      <p className="olf-error" role="alert">
        {error}
      </p>
      <button type="button" className="ghost" onClick={onClose}>
        Cancel
      </button>
      <button type="submit" className="run" disabled={off || busy} data-testid={testId}>
        {busy ? "Adding…" : label}
      </button>
    </footer>
  );
}

type ShotWrites = {
  onScene: (heading: string) => Promise<string>;
  onCast: (scene: string, characters: string[]) => Promise<unknown>;
  onShot: (scene: string, fields: ShotFields) => Promise<unknown>;
};

/** The last row of the scene menu. */
export const NEW_SCENE = "new";

/**
 * The dialogs of the director's grids: a shot in one of the episode's scenes or in a new one, the shot list of a
 * script, and a new episode. Each stays open with the engine's words when a write is refused.
 *
 * Args:
 *   episode: The episode of the grid; unset on the grids above it, which add only an episode.
 *   season: The season that a new episode joins; null: none.
 *   scene: The scene that a new shot starts in, or `NEW_SCENE`; unset: the last one.
 *   onScene, onCast: Add a scene, which gives its ID, and say who is in it.
 *   onShot, onScript, onEpisode: Add it and show it. Each write throws the engine's words.
 */
export function AddDialogs({
  open,
  show,
  episode,
  season,
  scene,
  onClose,
  onScript,
  onEpisode,
  ...shot
}: {
  open: Adding;
  show: OlfShow;
  episode?: OlfEpisode;
  season: string | null;
  scene?: string;
  onClose: () => void;
  onScript: (script: string) => Promise<unknown>;
  onEpisode: (title: string, season: string | null) => Promise<unknown>;
} & ShotWrites) {
  const [script, setScript] = useState("");
  const [refused, setRefused] = useState("");
  const [title, setTitle] = useState("");
  const [busy, error, write] = useWrite();
  const joins = show.seasons?.find((row) => row.id === season);
  return (
    <>
      {episode ? (
        <>
          <AddDialog open={open === "shot"} title={scene === NEW_SCENE ? "Add a scene" : "Add a shot"} onClose={onClose} testId="add-shot-dialog">
            <ShotForm show={show} at={scene} episode={episode} onClose={onClose} {...shot} />
          </AddDialog>
          <AddDialog open={open === "script"} title="Shot list from script" wide onClose={onClose} testId="script-import">
            {/* Mounted while it is open: it asks for the text models. */}
            {open === "script" ? (
              <ScriptForm
                show={show}
                episode={episode}
                script={script}
                onScript={setScript}
                onAdd={() => {
                  setRefused("");
                  return onScript(script).then(
                    () => setScript(""),
                    (err) => setRefused(message(err)),
                  );
                }}
                onCancel={onClose}
              />
            ) : null}
            <p className="olf-error" role="alert">
              {refused}
            </p>
          </AddDialog>
        </>
      ) : null}
      <AddDialog open={open === "episode"} title={`Add ${thing(show, true)}`} onClose={onClose} testId="new-episode-dialog">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void write(async () => {
              await onEpisode(title.trim(), season);
              setTitle("");
            });
          }}
        >
          <Field label="Title">
            <input className="olf-input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="The Second Light" aria-label={`${level(show, "episode").one} title`} data-testid="new-episode-title" />
          </Field>
          {joins ? <p className="muted olf-small-text">It joins {seasonLabel(joins, show)}.</p> : null}
          <AddFoot error={error} busy={busy} off={!title.trim()} label={`Add ${thing(show)}`} onClose={onClose} testId="new-episode-add" />
        </form>
      </AddDialog>
    </>
  );
}

/** The form of a new shot: what happens, its length and framing, and its scene, with a heading and a cast when that is new. */
function ShotForm({ show, episode, at = "", onClose, onScene, onCast, onShot }: { show: OlfShow; episode: OlfEpisode; at?: string; onClose: () => void } & ShotWrites) {
  const [description, setDescription] = useState("");
  const [seconds, setSeconds] = useState("3");
  const [framing, setFraming] = useState("medium");
  const [picked, setPicked] = useState(at); // "": the last scene of the episode
  const [heading, setHeading] = useState("");
  const [cast, setCast] = useState<string[]>([]);
  const [busy, error, write] = useWrite();
  const { scenes } = episode;
  const scene = scenes.some((row) => row.id === picked) || picked === NEW_SCENE ? picked : scenes[scenes.length - 1]?.id || NEW_SCENE;
  const people = show.bible.character || [];
  function submit(event: FormEvent) {
    event.preventDefault();
    void write(async () => {
      let id = scene;
      if (id === NEW_SCENE) {
        id = await onScene(heading.trim());
        setPicked(id); // a refused cast or shot does not add the scene twice
        if (cast.length) await onCast(id, cast);
      }
      await onShot(id, { description: description.trim(), duration: `${seconds}s`, framing });
      setDescription("");
      setHeading("");
      setCast([]);
    });
  }
  return (
    <form onSubmit={submit} data-testid="add-shot-form">
      <Field label="What happens">
        <textarea className="olf-input olf-textarea" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Mira climbs toward the lighthouse." aria-label="Shot description" />
      </Field>
      <div className="olf-grid2">
        <Field label="Length in seconds">
          <input className="olf-input" type="number" min={0.5} step={0.5} value={seconds} onChange={(event) => setSeconds(event.target.value)} aria-label="Length in seconds" />
        </Field>
        <Field label="Framing">
          <Pick value={framing} options={FRAMINGS} onPick={(value) => value && setFraming(value)} label="Framing" />
        </Field>
      </div>
      {scenes.length ? (
        <Field label="Scene">
          <select className="olf-input" value={scene} onChange={(event) => setPicked(event.target.value)} aria-label="Scene" data-testid="add-shot-scene">
            {scenes.map((row, i) => (
              <option key={row.id} value={row.id}>
                {i + 1} · {row.heading || row.id}
              </option>
            ))}
            <option value={NEW_SCENE}>New scene…</option>
          </select>
        </Field>
      ) : null}
      {scene === NEW_SCENE ? (
        <>
          <Field label={scenes.length ? "Where and when" : "Scene: where and when"}>
            <input className="olf-input" value={heading} onChange={(event) => setHeading(event.target.value)} placeholder="INT. LAMP ROOM - NIGHT" aria-label="Scene heading" data-testid="add-scene-heading" />
          </Field>
          {people.length ? (
            // Its shots take this cast: the 3D stage gets a pin for each one (COREPRODUC-770).
            <Field label="Who is in the scene">
              <span className="olf-chips" role="group" aria-label="Cast of the new scene" data-testid="scene-cast">
                {people.map((entry) => (
                  <button key={entry.id} type="button" className="olf-chip-btn" aria-pressed={cast.includes(entry.id)} onClick={() => setCast(cast.includes(entry.id) ? cast.filter((id) => id !== entry.id) : [...cast, entry.id])} data-testid="scene-cast-toggle">
                    {entryName(entry, entry.id)}
                  </button>
                ))}
              </span>
            </Field>
          ) : null}
        </>
      ) : null}
      <AddFoot error={error} busy={busy} off={!description.trim() || !(Number(seconds) > 0) || (scene === NEW_SCENE && !heading.trim())} label={scene === NEW_SCENE ? "Add scene" : "Add shot"} onClose={onClose} testId="add-shot-submit" />
    </form>
  );
}
