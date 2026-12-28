"use client";

import { type ReactNode, useEffect, useState } from "react";
import { type OlfData, type OlfEntry, type OlfShotDetail, type OlfShow, entryName, findEntry, levelLabel } from "../lib/shows";
import { message, useOlfRoute } from "./shows-api";
import { Field } from "./shows-parts";
import "./shows-direction.css";

/** The fields `PATCH /olf/shot/direction` takes: `null` takes the scene's again, `[]` states none. */
export type DirectionFields = {
  characters?: string[] | null;
  props?: string[] | null;
  dialogue?: DialogueLine[];
};
/** One dialogue line of a shot, as the spec writes it. */
export type DialogueLine = { speaker: string; line: string; delivery?: string };

/**
 * A shot's own direction, edited in place (COREPRODUC-831): its cast, its props and its dialogue
 * lines. Each edit is one `PATCH /olf/shot/direction` that names only the field it changes, so the
 * rest stay as they are. The engine refuses a cast that drops a blocked person; its words show under the
 * field, and nothing is saved. A speaker who is not in the cast is a voice from outside the picture
 * (COREPRODUC-1047). Cast and props sit in a closed "Cast & props"
 * drawer whose summary names who is in, so Dialogue stays near the top; a refused edit opens it.
 *
 * Args:
 *   show: The loaded show (the bible's characters and props).
 *   id: The shot.
 *   detail: The shot's resolved view and origins (`GET /olf/shot`); null while it loads.
 *   locked: The show has errors: no edits.
 *   hideBlocking: A used scene lab try decides the staging, so the blocking words step aside.
 *   onOpenEntry: Open a bible entry.
 *   onDirection: Save fields, then reload the show; it throws with the engine's words.
 *   onSceneCast: Give this shot's cast to its scene, so its other shots take it too; saves and throws as onDirection.
 *   render: The dialogue model menu and Render dialogue, shown under saved lines.
 */
export function ShotDirection({
  show,
  id,
  detail,
  locked,
  hideBlocking,
  onOpenEntry,
  onDirection,
  onSceneCast,
  render,
}: {
  show: OlfShow;
  id: string;
  detail: OlfShotDetail | null;
  locked: boolean;
  hideBlocking?: boolean;
  onOpenEntry: (id: string) => void;
  onDirection: (fields: DirectionFields) => Promise<unknown>;
  onSceneCast: (characters: string[]) => Promise<unknown>;
  render?: ReactNode;
}) {
  const editable = useOlfRoute("/olf/shot/direction") && !locked && Boolean(detail); // an older host has no route
  const resolved = (detail?.resolved || {}) as OlfData;
  const origins = detail?.origins;
  const cast = (resolved.characters || []) as OlfData[];
  const props = ((resolved.props || []) as OlfData[]).map((prop) => String(prop.id));
  const lines = ((resolved.dialogue || []) as DialogueLine[]).map(({ speaker, line, delivery }) => ({ speaker, line, delivery: delivery || "" }));
  // One save at a time: a second edit before the reload would build on the old values.
  const [saving, setSaving] = useState<keyof DirectionFields | null>(null);
  const [error, setError] = useState<{ field: keyof DirectionFields; text: string } | null>(null);
  // Cast & props sit in a drawer so Dialogue stays near the top. Each shot opens with it closed; the state is
  // ours, so a chip toggle or the reload after a save never shuts it, and a refused cast or props edit opens it.
  const [castOpen, setCastOpen] = useState(false);
  useEffect(() => {
    setError(null);
    setCastOpen(false);
  }, [id]);
  const castError = error?.field === "characters" || error?.field === "props";
  useEffect(() => {
    if (castError) setCastOpen(true);
  }, [castError]);
  const castNames = [...cast.map((char) => String(char.id)), ...props].map((entry) => entryName(findEntry(show, entry), entry));
  const custom = origins?.characters === "shot" || origins?.props === "shot";
  const castSummary = `Cast & props · ${castNames.join(", ") || "None"}${custom ? " · custom" : ""}`;
  const hasCast = Boolean(show.bible.character?.length || cast.length || show.bible.prop?.length || props.length);

  async function save(fields: DirectionFields, write: () => Promise<unknown> = () => onDirection(fields)) {
    const field = Object.keys(fields)[0] as keyof DirectionFields;
    setSaving(field);
    setError(null);
    try {
      await write();
      console.info("[shows] shot direction saved", id, fields);
      return true;
    } catch (err) {
      console.warn("[shows] shot direction refused", id, fields, err);
      setError({ field, text: message(err) });
      return false;
    } finally {
      setSaving(null);
    }
  }
  const errorFor = (field: keyof DirectionFields) =>
    error?.field === field ? (
      <p className="olf-error" role="alert" data-testid="shot-direction-error">
        {error.text}
      </p>
    ) : null;

  return (
    <>
      {hasCast ? (
        <details className="olf-details olf-dir-details" open={castOpen} onToggle={(event) => setCastOpen(event.currentTarget.open)} data-testid="shot-cast-details">
          <summary title={castSummary} data-testid="shot-cast-summary">
            {castSummary}
          </summary>
          <ListToggle
            label="Characters"
            noun="cast"
            entries={show.bible.character || []}
            active={cast.map((char) => String(char.id))}
            custom={origins?.characters === "shot"}
            disabled={!editable || Boolean(saving)}
            busy={saving === "characters"}
            testId="shot-cast"
            onSet={(ids) => void save({ characters: ids })}
            onScene={(ids) => void save({ characters: null }, () => onSceneCast(ids))}
          >
            {/* Each character in the shot: its bible entry, the form and outfit it resolves to, its blocking. */}
            {cast.map((char) => (
              <div key={char.id} className="olf-box olf-cast" data-testid="shot-cast">
                <div className="olf-cast-line">
                  <button type="button" className="olf-link" onClick={() => onOpenEntry(char.id)}>
                    {char.name || char.id}
                  </button>
                  <code>{char.id}</code>
                </div>
                <div className="olf-chips">
                  {char.form ? (
                    <span className="chip">
                      form: <b>{char.form.name}</b> · {levelLabel(origins?.forms?.[char.id])}
                    </span>
                  ) : null}
                  {char.outfit ? (
                    <span className="chip">
                      outfit: <b>{char.outfit.name}</b> · {levelLabel(origins?.outfits?.[char.id])}
                    </span>
                  ) : null}
                </div>
                {!hideBlocking && resolved.blocking?.[char.id] ? <p className="olf-small-text">{resolved.blocking[char.id]}</p> : null}
              </div>
            ))}
            {errorFor("characters")}
          </ListToggle>
          <ListToggle
            label="Props"
            noun="props"
            entries={show.bible.prop || []}
            active={props}
            custom={origins?.props === "shot"}
            disabled={!editable || Boolean(saving)}
            busy={saving === "props"}
            testId="shot-props"
            onSet={(ids) => void save({ props: ids })}
          >
            {errorFor("props")}
          </ListToggle>
        </details>
      ) : null}
      <DialogueEditor
        show={show}
        cast={cast.map((char) => String(char.id))}
        lines={lines}
        disabled={!editable || Boolean(saving)}
        busy={saving === "dialogue"}
        onSave={(rows) => save({ dialogue: rows })}
      >
        {(dirty) => (
          <>
            {errorFor("dialogue")}
            {lines.length ? (
              dirty ? (
                <p className="muted olf-small-text" data-testid="shot-dialogue-unsaved">
                  Save the dialogue to render these lines.
                </p>
              ) : (
                render
              )
            ) : null}
          </>
        )}
      </DialogueEditor>
    </>
  );
}

/**
 * One toggle chip per bible entry for a shot's list (its cast or its props). The shot inherits the
 * scene's list until an edit writes its own; **Reset** removes the shot's list (`null`) again, and
 * **Use for the whole scene** (the cast) makes the shot's list the scene's (COREPRODUC-770, COREPRODUC-971).
 * Turning every chip off writes `[]`: a shot with no one in it (a BG-only shot).
 */
function ListToggle({
  label,
  noun,
  entries,
  active,
  custom,
  disabled,
  busy,
  testId,
  onSet,
  onScene,
  children,
}: {
  label: string;
  noun: string;
  entries: OlfEntry[];
  active: string[];
  custom: boolean;
  disabled: boolean;
  busy: boolean;
  testId: string;
  onSet: (ids: string[] | null) => void;
  onScene?: (ids: string[]) => void;
  children?: ReactNode;
}) {
  if (!entries.length && !active.length) return null;
  return (
    <Field label={label}>
      <div className="olf-dir-head">
        <span className="muted olf-small-text" data-testid={`${testId}-origin`}>
          {busy ? "Saving…" : custom ? (active.length ? "Custom for this shot" : `Custom: no ${noun} in this shot`) : `From the scene's ${noun}`}
        </span>
        {custom ? (
          <span className="olf-dir-links">
            {onScene ? (
              <button type="button" className="olf-link olf-small-text" disabled={disabled} title={`Every shot of the scene with no ${noun} of its own takes it`} onClick={() => onScene(active)} data-testid={`${testId}-scene`}>
                Use for the whole scene
              </button>
            ) : null}
            <button type="button" className="olf-link olf-small-text" disabled={disabled} onClick={() => onSet(null)} data-testid={`${testId}-reset`}>
              Reset to scene {noun}
            </button>
          </span>
        ) : null}
      </div>
      <div className="olf-chips" role="group" aria-label={`${label} in this shot`} aria-busy={busy}>
        {entries.map((entry) => {
          const on = active.includes(entry.id);
          return (
            <button
              key={entry.id}
              type="button"
              className="olf-chip-btn"
              aria-pressed={on}
              disabled={disabled}
              title={on ? "Remove from this shot" : "Add to this shot"}
              onClick={() => onSet(on ? active.filter((x) => x !== entry.id) : [...active, entry.id])}
              data-testid={`${testId}-toggle`}
              data-entry={entry.id}
            >
              {entryName(entry, entry.id)}
            </button>
          );
        })}
      </div>
      {children}
    </Field>
  );
}

/**
 * The shot's dialogue lines as a draft: speaker, delivery and line per row, **+ Add line**, Remove,
 * then **Save** writes them all (`dialogue: [...]`). The draft follows the show again after a save
 * or a reload. A line with no words cannot be saved.
 */
function DialogueEditor({
  show,
  cast,
  lines,
  disabled,
  busy,
  onSave,
  children,
}: {
  show: OlfShow;
  /** Who is in the picture. */
  cast: readonly string[];
  lines: DialogueLine[];
  disabled: boolean;
  busy: boolean;
  onSave: (rows: DialogueLine[]) => Promise<boolean>;
  children?: (dirty: boolean) => ReactNode;
}) {
  const people = show.bible.character || [];
  const saved = JSON.stringify(lines);
  const [draft, setDraft] = useState<DialogueLine[]>(lines);
  useEffect(() => setDraft(JSON.parse(saved)), [saved]);
  const dirty = JSON.stringify(draft) !== saved;
  const blank = draft.some((row) => !row.line.trim() || !row.speaker);
  const edit = (index: number, patch: Partial<DialogueLine>) => setDraft(draft.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  if (!people.length && !lines.length) return null;
  return (
    <Field label="Dialogue">
      <div className="olf-dir-lines" data-testid="shot-dialogue">
        {draft.map((row, index) => (
          <div key={index} className="olf-box olf-dir-line" data-testid="shot-dialogue-line">
            <div className="olf-dir-line-top">
              <select
                className="olf-input"
                value={row.speaker}
                disabled={disabled}
                onChange={(event) => edit(index, { speaker: event.target.value })}
                aria-label={`Speaker of line ${index + 1}`}
                data-testid="shot-dialogue-speaker"
              >
                {row.speaker && !people.some((entry) => entry.id === row.speaker) ? <option value={row.speaker}>{row.speaker}</option> : null}
                {people.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entryName(entry, entry.id)}
                    {cast.includes(entry.id) ? "" : ", off screen"}
                  </option>
                ))}
              </select>
              <input
                className="olf-input"
                value={row.delivery || ""}
                placeholder="Delivery (whisper)"
                disabled={disabled}
                onChange={(event) => edit(index, { delivery: event.target.value })}
                aria-label={`Delivery of line ${index + 1}`}
                data-testid="shot-dialogue-delivery"
              />
              <button
                type="button"
                className="ghost olf-small"
                disabled={disabled}
                onClick={() => setDraft(draft.filter((_, i) => i !== index))}
                aria-label={`Remove line ${index + 1}`}
                data-testid="shot-dialogue-remove"
              >
                Remove
              </button>
            </div>
            <textarea
              className="olf-input olf-dir-text"
              value={row.line}
              placeholder="What they say"
              disabled={disabled}
              onChange={(event) => edit(index, { line: event.target.value })}
              aria-label={`Line ${index + 1}`}
              data-testid="shot-dialogue-text"
            />
          </div>
        ))}
        {draft.length ? null : <p className="muted olf-small-text">No dialogue in this shot.</p>}
        <div className="olf-row olf-dir-actions">
          <button
            type="button"
            className="ghost olf-small"
            disabled={disabled || !people.length}
            onClick={() => setDraft([...draft, { speaker: people[0]?.id || "", line: "", delivery: "" }])}
            data-testid="shot-dialogue-add"
          >
            + Add line
          </button>
          {dirty ? (
            <>
              <button
                type="button"
                className="run olf-small"
                disabled={disabled || blank}
                title={blank ? "Each line needs a speaker and words" : undefined}
                // Empty delivery is left out: the engine writes only the fields a line has.
                onClick={() => void onSave(draft.map(({ speaker, line, delivery }) => ({ speaker, line, ...(delivery?.trim() ? { delivery } : {}) })))}
                data-testid="shot-dialogue-save"
              >
                {busy ? "Saving…" : "Save dialogue"}
              </button>
              <button type="button" className="ghost olf-small" disabled={disabled} onClick={() => setDraft(JSON.parse(saved))} data-testid="shot-dialogue-discard">
                Discard
              </button>
            </>
          ) : null}
        </div>
        {children?.(dirty)}
      </div>
    </Field>
  );
}

/**
 * Play a dialogue take over the shot's muted video in step (bug fixed: first seen 2026-12-09 in the
 * Phase 2 review; before, the audio played over a paused video). The audio leads: the play bar
 * drives it, and the video follows its play, pause and seek. A video shorter than the audio loops
 * under it; the video stops when the audio ends.
 *
 * Args:
 *   audio: The `<audio>` the play bar drives, or null when no dialogue take is on screen.
 *   video: The muted picture `<video>`, or null when the picture is a still.
 */
export function useSyncAudioVideo(audio: HTMLMediaElement | null, video: HTMLVideoElement | null): void {
  useEffect(() => {
    if (!audio || !video) return;
    const at = () => (Number.isFinite(video.duration) && video.duration > 0 ? audio.currentTime % video.duration : audio.currentTime);
    const seek = () => {
      if (Math.abs(video.currentTime - at()) > 0.25) video.currentTime = at(); // only on drift: a seek stutters
    };
    const play = () => {
      seek();
      void video.play().catch((err) => console.warn("[shows] picture did not play with the dialogue", err));
    };
    const pause = () => video.pause();
    const events: [string, () => void][] = [["play", play], ["pause", pause], ["ended", pause], ["seeked", seek], ["timeupdate", seek]];
    for (const [name, fn] of events) audio.addEventListener(name, fn);
    video.pause();
    seek();
    return () => {
      for (const [name, fn] of events) audio.removeEventListener(name, fn);
    };
  }, [audio, video]);
}
