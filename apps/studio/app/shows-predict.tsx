"use client";

import { type KeyboardEvent, type RefObject, useEffect, useState } from "react";
import { type NextNote, dismissKey, nextNoteKey, offeredNote } from "../lib/shows-predict";
import { message, olf, send } from "./shows-api";

/**
 * The predicted next note of one text field.
 *
 * Args:
 *   next: The prediction of the thread that the field answers, if there is one.
 *   draft: What the field holds.
 *   busy: A note is on its way.
 *   box: The text field.
 *   take: Put words in the field.
 *
 * Returns:
 *   `text` to show in place of the placeholder ("" for none), `onKey` for the field (true: it used the
 *   key), and `hint`, the control beside the field.
 */
export function useNextNote(
  next: NextNote | undefined,
  draft: { text: string; cites: readonly unknown[] },
  busy: boolean,
  box: RefObject<HTMLTextAreaElement | null>,
  take: (text: string) => void,
) {
  const [dismissed, setDismissed] = useState("");
  const offer = offeredNote(next, draft, busy || (next ? dismissed === next.after || stored(next) : false));
  const accept = () => {
    if (!offer) return;
    take(offer.text); // the browser puts the cursor at the end of a value that a script sets
    box.current?.focus({ preventScroll: true });
    console.info("[shows] used the predicted note", { after: offer.after });
  };
  const onKey = (event: KeyboardEvent): boolean => {
    const act = offer && nextNoteKey(event.nativeEvent);
    if (!act) return false;
    event.preventDefault(); // Escape stays here too: the page would go back to the grid
    if (act === "take") accept();
    else {
      dismissNote(offer);
      setDismissed(offer.after);
    }
    return true;
  };
  const hint = (
    <>
      {offer ? (
        // Not a Tab stop: Tab in the field does the same. A press does not take the focus from the field
        // (`mousedown`: in Safari a cancelled `pointerdown` also cancels the tap).
        <button type="button" className="olf-next-use" tabIndex={-1} aria-label="Use the suggested note" onMouseDown={(event) => event.preventDefault()} onClick={accept} data-testid="next-use">
          <kbd className="olf-key-hint">Tab</kbd>
          <span className="olf-touch-only" aria-hidden>
            Use
          </span>
        </button>
      ) : null}
      <span className="sr-only" role="status" data-testid="next-status">
        {offer ? `Suggested note: ${offer.text} Press Tab to use it, or Escape to dismiss it.` : ""}
      </span>
    </>
  );
  return { text: offer?.text || "", onKey, hint };
}

/** Put a prediction away for its answer: also when a button did what it says (`usePlanStep`). */
export function dismissNote(next: NextNote) {
  try {
    window.sessionStorage.setItem(dismissKey(next), "1");
  } catch {
    // no storage: it stays away while the page does
  }
}

function stored(next: NextNote): boolean {
  try {
    return window.sessionStorage.getItem(dismissKey(next)) !== null;
  } catch {
    return false;
  }
}

/** Settings > Agents: "Suggest the next note", a setting of the daemon on this computer. */
export function NextNoteSetting() {
  const [on, setOn] = useState<boolean | null>(null); // null: this daemon has no such setting
  const [error, setError] = useState("");
  useEffect(() => {
    olf<{ suggest?: boolean }>("/agents").then(
      (body) => setOn(body.suggest ?? null),
      (err) => console.info("[shows] no agent settings here", { error: message(err) }),
    );
  }, []);
  if (on === null) return null;
  const change = async (next: boolean) => {
    setOn(next);
    setError("");
    try {
      await olf("/agents", send("PATCH", { suggest: next }));
      console.info("[shows] suggest the next note", { on: next });
    } catch (err) {
      setOn(!next);
      setError(message(err));
    }
  };
  return (
    <div className="connect-sheet agent-connect" data-testid="next-note-setting">
      <span className="kind">Shows</span>
      <label className="next-note-switch">
        <input type="checkbox" checked={on} aria-describedby="next-note-about" onChange={(event) => void change(event.target.checked)} />
        Suggest the next note
      </label>
      <p className="muted" id="next-note-about">
        After your agent answers in a review thread, the empty text field shows the note that you can write next. Tab uses it and Escape dismisses it. Each suggestion is one more request on your plan. Only
        Claude Code gives suggestions now.
      </p>
      {error ? (
        <p className="log error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
