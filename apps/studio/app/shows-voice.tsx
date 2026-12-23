"use client";

import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { OlfDraftCite } from "../lib/shows";
import { HOLD_MS, VOICE_KEY, endWords, listen, speechOf } from "../lib/shows-voice";
import type { Composer } from "./shows-threads";
import { DOCK_ICON, DockIcon } from "./ui/icons";

/** What the director looks at when a dictation starts: its citations, and what to do once they are in the note. */
export type Seen = { cites: OlfDraftCite[]; used: () => void };

/** The controls of a dictation in the composer, from `useVoice`. */
export type Voice = {
  /** The microphone is on, starts, or waits for the last words. */
  on: boolean;
  /** Space on the viewer: a tap plays or pauses, a hold dictates. Unset: Space keeps its own work. */
  onSpace?: (playing: boolean, toggle: () => void) => void;
  /** End the dictation; its words go in the text field. */
  stop: () => void;
  /** The person types: the last message goes. */
  hush: () => void;
  button: ReactNode;
  /** The question before the first use. */
  ask: ReactNode;
  /** The live line; null when there is none. `name`: a citation in words. */
  line: (name: (cite: OlfDraftCite) => string) => ReactNode;
  status: ReactNode;
};

const choiceOf = () => {
  try {
    return window.localStorage.getItem(VOICE_KEY);
  } catch {
    return null; // no storage: it asks once for each page
  }
};

/**
 * Dictate a note (COREPRODUC-851): hold Space on the viewer or the microphone button, or press the button
 * to start and stop. The words go in the text field at the cursor, and nothing is sent. The frame on screen
 * at the start is cited with the words, not before: a chip that comes in at the start moves the button away
 * from the finger, and Escape then has nothing to take back.
 *
 * Args:
 *   composer: The draft that gets the words.
 *   see: Pause the viewer, and give what is on screen.
 */
export function useVoice(composer: Composer, see: () => Seen): Voice {
  const [state, setState] = useState<"" | "starts" | "listens" | "ends">("");
  const [hold, setHold] = useState(false); // it ends with the release
  const [words, setWords] = useState("");
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState(false);
  const [choice, setChoice] = useState(choiceOf);
  const run = useRef<{ ear: ReturnType<typeof listen>; hold: boolean; touch: boolean; asked: boolean; seen: Seen; at: number; words: string } | null>(null);
  const drop = useRef<() => void>(() => undefined); // forget the Space that is down
  const pointer = useRef<{ at: number; mine: boolean } | null>(null); // the press on the button that is down; `mine`: it started the dictation
  const lifted = useRef(-Infinity); // the last pointer up: the click after it is the same press
  const yes = useRef<HTMLButtonElement>(null);
  const from = useRef<HTMLElement | null>(null); // what had the focus before the question
  const mic = useRef<HTMLButtonElement>(null);
  const can = Boolean(speechOf());

  /** Put the words in the draft; a note that has no citation yet also gets the frame from the start (an edit keeps its own). */
  const put = (heard: string, focus: boolean, seen: Seen) => {
    const { draft, add } = composer;
    const cites = draft.cites.length || draft.replaces ? [] : seen.cites;
    if (add(cites, focus, heard) && cites.length) seen.used();
  };
  const over = (result: string, error = "") => {
    console.info("[shows] dictation ended", { result, error, seconds: Math.round((performance.now() - (run.current?.at || 0)) / 100) / 10 });
    run.current = null;
    setState("");
    setWords("");
  };
  const stop = () => {
    if (!run.current || run.current.asked) return;
    run.current.asked = true;
    setState("ends");
    run.current.ear.stop();
  };
  const cancel = () => {
    if (!run.current) return;
    run.current.ear.cancel();
    over("cancelled");
  };
  const start = (how: { hold: boolean; touch?: boolean; sure?: boolean }) => {
    if (run.current || composer.busy) return;
    if (choice !== "1" && !how.sure) {
      if (!asking) from.current = document.activeElement as HTMLElement | null;
      setAsking(true);
      return yes.current?.focus(); // it asks already
    }
    setSaid("");
    setHold(how.hold);
    setState("starts");
    const seen = see();
    console.info("[shows] dictation started", { hold: how.hold });
    const ear = listen({
      onLive: () => setState((old) => (old === "starts" ? "listens" : old)),
      onWords: (next) => {
        if (run.current) run.current.words = next;
        setWords(next);
      },
      onEnd: (heard) => {
        const { asked = false, touch = false } = run.current || {};
        over(heard.words ? "words" : "nothing", heard.error);
        // Not on a touch screen: the focus opens its keyboard over the picture. Not in a window that the person left.
        if (heard.words) now.current.put(heard.words, !touch && document.hasFocus(), seen);
        setSaid(endWords(heard, asked));
      },
    });
    run.current = { ear, hold: how.hold, touch: Boolean(how.touch), asked: false, seen, at: performance.now(), words: "" };
  };
  const now = useRef({ put, start, stop, cancel });
  now.current = { put, start, stop, cancel };

  useEffect(() => {
    if (asking) yes.current?.focus();
  }, [asking]);

  const on = state !== "";
  useEffect(() => {
    if (!on) return;
    const key = (event: KeyboardEvent) => {
      // Before the page (Escape goes back to the grid), but an open menu or dialog closes first.
      if (event.key !== "Escape" || event.isComposing || document.querySelector("[role=dialog], [role=menu]")) return;
      event.preventDefault();
      event.stopPropagation();
      now.current.cancel();
    };
    const blur = () => run.current?.hold && now.current.stop(); // the release never comes here
    const hidden = () => document.hidden && now.current.stop();
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [on]);
  // Another page ends it: the words up to now wait in the draft of the page that the person left.
  useEffect(
    () => () => {
      drop.current();
      const last = run.current;
      if (!last) return;
      last.ear.cancel();
      run.current = null;
      if (last.words) now.current.put(last.words, false, last.seen);
      console.info("[shows] dictation ended", { result: "left the page" });
    },
    [],
  );

  /**
   * Space went down on the viewer. A film that plays pauses at once; one that stands still plays when the
   * key comes up, so a hold never plays it. Until then the key's repeats go nowhere: the focus can move to
   * the text field (or to a button) while it is still down.
   */
  const onSpace = (playing: boolean, toggle: () => void) => {
    drop.current();
    let held = false;
    const ends = Boolean(run.current); // it listens hands-free: this press ends it
    if (ends) stop();
    else if (playing) toggle();
    const timer = ends ? 0 : window.setTimeout(() => ((held = true), now.current.start({ hold: true })), HOLD_MS);
    const key = (event: KeyboardEvent) => {
      if (event.key !== " ") return;
      if (event.type === "keydown" && !event.repeat) return drop.current(); // a new press: the last release was lost
      event.preventDefault();
      event.stopPropagation();
      if (event.type !== "keyup") return;
      drop.current();
      if (held) now.current.stop();
      else if (!ends && !playing) toggle();
    };
    const lost = () => drop.current();
    drop.current = () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("blur", lost);
      drop.current = () => undefined;
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("blur", lost);
  };

  const down = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button) return;
    event.currentTarget.setPointerCapture(event.pointerId); // a release outside the button counts too
    pointer.current = { at: performance.now(), mine: !run.current && choice === "1" };
    if (run.current) stop();
    else if (choice === "1") start({ hold: true, touch: event.pointerType === "touch" }); // at once: the first word counts
  };
  const up = (event: PointerEvent<HTMLButtonElement>) => {
    const press = pointer.current;
    pointer.current = null;
    if (!press) return;
    lifted.current = performance.now();
    if (!press.mine) return void (choice !== "1" && event.type === "pointerup" && start({ hold: false })); // the question
    if (event.type !== "pointerup" || lifted.current - press.at >= HOLD_MS) return stop();
    if (run.current) run.current.hold = false; // a short press: hands-free
    setHold(false);
  };
  const answer = (next: "1" | "0") => {
    try {
      window.localStorage.setItem(VOICE_KEY, next);
    } catch {
      // no storage: the answer is for this page
    }
    setChoice(next);
    setAsking(false);
    console.info("[shows] dictation choice", { on: next === "1" });
    (from.current?.isConnected && from.current !== document.body ? from.current : mic.current)?.focus({ preventScroll: true });
    if (next === "1") start({ hold: false, sure: true }); // hands-free: the browser now asks for the microphone
  };

  const button = can ? (
    <button
      ref={mic}
      type="button"
      className="ghost olf-small olf-attach olf-mic"
      aria-label="Dictate"
      aria-pressed={on}
      aria-disabled={composer.busy}
      title="Dictate: hold and speak, or press to start and stop"
      onPointerDown={down}
      onPointerUp={up}
      onPointerCancel={up}
      onTouchEnd={(event) => event.cancelable && event.preventDefault()} // the pointer did it: the mouse events after a tap moved the focus away from the question
      onContextMenu={(event) => event.preventDefault()} // a long press on a touch screen
      onKeyDown={(event) => event.repeat && event.key === "Enter" && event.preventDefault()} // a held Enter presses again and again
      onClick={(event) => {
        if (performance.now() - lifted.current < 500) return; // the pointer did it already
        if (run.current) stop();
        else start({ hold: false });
        event.currentTarget.focus({ preventScroll: true });
      }}
      data-testid="composer-mic"
    >
      <DockIcon d={DOCK_ICON.mic} />
    </button>
  ) : null;
  const ask = asking ? (
    <div className="olf-agent-setup" role="group" aria-label="Dictation" data-testid="voice-ask">
      <p>Your browser turns your speech into text. Chrome and Safari can send the sound to their maker for this. Vinci stores and sends no sound.</p>
      <div className="olf-agent-setup-actions">
        <button ref={yes} type="button" className="run olf-small" onClick={() => answer("1")} data-testid="voice-yes">
          Use dictation
        </button>
        <button type="button" className="ghost olf-small" onClick={() => answer("0")} data-testid="voice-no">
          No thanks
        </button>
      </div>
    </div>
  ) : null;
  const title = state === "starts" ? "Starting the microphone" : state === "listens" ? "Listening" : "Writing your words";
  const line: Voice["line"] = (name) => {
    if (!on) return null;
    const cites = composer.draft.cites.length || composer.draft.replaces ? [] : run.current?.seen.cites || [];
    return (
      <div className="olf-voice olf-small-text" data-state={state} data-testid="voice-line">
        <p>
          <span className="olf-turn-dot" aria-hidden />
          <b>{title}</b>
          {cites.length ? <span className="muted" data-testid="voice-cite">{`${name(cites[0])}${cites.length > 1 ? ` and ${cites.length - 1} more` : ""}`}</span> : null}
          <span className="olf-grow" />
          {state === "ends" ? null : (
            <span className="muted">
              {hold ? "Release to stop" : "Press again to stop"}
              <span className="olf-key-hint"> · Esc cancels</span>
            </span>
          )}
          {hold || state === "ends" ? null : (
            <button type="button" className="olf-x" aria-label="Cancel the dictation" onClick={() => (cancel(), mic.current?.focus({ preventScroll: true }))} data-testid="voice-cancel">
              <span aria-hidden>×</span>
            </button>
          )}
        </p>
        {words ? (
          <p className="olf-voice-words" data-testid="voice-words">
            <span>{words}</span>
          </p>
        ) : null}
      </div>
    );
  };
  // The words are not in a live region: a screen reader would speak them into the microphone.
  const status = can ? (
    <>
      <span className="sr-only" role="status" data-testid="voice-status">
        {on ? title : ""}
      </span>
      <p className="olf-error" role="alert" data-testid="voice-said">
        {said}
      </p>
    </>
  ) : null;
  return { on, onSpace: can && choice !== "0" && !composer.busy ? onSpace : undefined, stop, hush: () => said && setSaid(""), button, ask, line, status };
}
