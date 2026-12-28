"use client";

import { useRef, useState } from "react";
import { type OlfShow, findEntry } from "../lib/shows";
import { type WorldRow, plural, voiceLines } from "../lib/shows-world";
import { olf, send } from "./shows-api";
import { VoicePick, fileData } from "./shows-parts";
import { plainError } from "./ui/plain-text";
import { topWindow } from "./url-part";

const WHOSE = ["It is my own voice", "Someone who agreed to a copy, and I have the right to use it", "Nobody agreed yet, or I am not sure"];

/**
 * The one question about a recording on the page of a character (COREPRODUC-1024): whose voice is it? Nothing is sent
 * before the answer. Without a clear yes there is no copy: a voice belongs to its person.
 *
 * Args:
 *   file: The recording.
 *   onClose: The recording is away, or its voice is in the show.
 */
export function VoiceQuestion({ show, row, file, onClose, onChanged }: { show: OlfShow; row: WorldRow; file: File; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const [pick, setPick] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [done, setDone] = useState(false);
  const held = useRef(false);
  const no = pick === 2;
  const copy = async () => {
    if (pick === null || no || held.current) return;
    held.current = true; // one copy takes one voice of the person's plan
    setBusy(true);
    setFailed("");
    console.info("[shows] copy a voice", { entry: row.id, bytes: file.size, whose: pick });
    try {
      await olf("/voice/clone", send("POST", { path: show.path, character: row.id, name: `${row.name}'s voice`, sample: await fileData(file), consent: true }));
      setDone(true);
      await onChanged();
    } catch (err) {
      held.current = false;
      setFailed(plainError(err));
    }
    setBusy(false);
  };
  const lines = voiceLines(show, row.id);
  return (
    <section className="olf-question" aria-label="A question about the recording" data-testid="voice-question">
      <header>
        <b>{done ? "New voice" : "1 question"}</b>
        <span className="muted">{file.name}</span>
        <button type="button" className="olf-x" aria-label={done ? "Close" : "Take the recording away"} onClick={() => busy || onClose()} data-testid="voice-away">
          <span aria-hidden>×</span>
        </button>
      </header>
      {done ? (
        <p role="status" data-testid="voice-done">
          {row.name} has this voice now. {lines ? `${plural(lines, "line")} still ${lines === 1 ? "has" : "have"} the old one: speak ${lines === 1 ? "it" : "them"} again on the page of the shot.` : "New lines use it."}
        </p>
      ) : (
        <>
          <fieldset disabled={busy}>
            <legend>Whose voice is this?</legend>
            {WHOSE.map((words, i) => (
              <label key={words} className="olf-question-option" data-testid="voice-whose">
                <input type="radio" name="whose" checked={pick === i} onChange={() => setPick(i)} />
                <b>{words}</b>
              </label>
            ))}
          </fieldset>
          {failed ? (
            <p className="olf-error" role="alert" data-testid="voice-error">
              {failed}
            </p>
          ) : null}
          <footer>
            <span className="muted olf-small-text">{no ? "Vinci does not copy this voice." : "The copy takes one voice of your ElevenLabs plan."}</span>
            {no ? (
              <button type="button" className="ghost olf-small" onClick={onClose} data-testid="voice-take-away">
                Take it away
              </button>
            ) : /connect ElevenLabs/i.test(failed) ? (
              <button type="button" className="run olf-small" onClick={() => void (topWindow().location.hash = "#keys")} data-testid="voice-connect">
                Open Connect
              </button>
            ) : (
              <button type="button" className="run olf-small" aria-disabled={pick === null || busy} onClick={() => void copy()} data-testid="voice-copy">
                {busy ? "Making the voice…" : "Copy the voice"}
              </button>
            )}
          </footer>
        </>
      )}
    </section>
  );
}

/**
 * A voice from the ElevenLabs account of the person, for a character that has none yet or that needs another one
 * (COREPRODUC-1024). A menu, because nobody can hear a voice before it speaks a line of this show.
 *
 * Args:
 *   onDone: The voice is in the show, or the person closed the menu.
 */
export function VoiceChoice({ show, row, onDone, onChanged }: { show: OlfShow; row: WorldRow; onDone?: () => void; onChanged: () => Promise<unknown> }) {
  const [said, setSaid] = useState({ text: "", failed: false });
  const voice = findEntry(show, String(findEntry(show, row.id)?.data.voice || ""));
  const extensions = voice?.data.extensions as { elevenlabs?: { voice_id?: string } } | undefined;
  const pick = async (voiceId: string, name: string) => {
    console.info("[shows] choose a voice", { entry: row.id });
    try {
      await olf("/voice", send("POST", { path: show.path, character: row.id, voice_id: voiceId, name }));
      const lines = voiceLines(show, row.id);
      setSaid({ text: lines ? `${plural(lines, "line")} still ${lines === 1 ? "has" : "have"} the old voice: speak ${lines === 1 ? "it" : "them"} again on the page of the shot.` : `${row.name} speaks as ${name} now.`, failed: false });
      await onChanged();
    } catch (err) {
      setSaid({ text: plainError(err), failed: true });
    }
  };
  return (
    <div className="w-voice-pick" data-testid="world-voice-pick">
      <VoicePick value={extensions?.elevenlabs?.voice_id || ""} onPick={(id, name) => void pick(id, name)} testId="voice-pick" />
      {onDone ? (
        <button type="button" className="olf-x" aria-label="Close" onClick={onDone}>
          <span aria-hidden>×</span>
        </button>
      ) : null}
      <span className={said.failed ? "olf-error" : "muted olf-small-text"} role="status">
        {said.text}
      </span>
    </div>
  );
}
