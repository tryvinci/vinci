/**
 * The predicted next note in a review thread's text field (`vinci_daemon.olf_predict`), as in T3 Code:
 * an empty field shows it in grey, and the person takes it (Tab, or a tap on the hint) or not (Escape).
 */

/** A predicted note, and the message ID of the answer that it follows. */
export type NextNote = { after: string; text: string };

/** Where a dismissed prediction is kept: it stays away for that answer, also after a reload. */
export const dismissKey = (next: NextNote) => `vinci-shows-next-dismissed:${next.after}`;

/**
 * The prediction to show, or null. It never shows beside words, a citation or a quote of the person.
 *
 * Args:
 *   next: The prediction of the thread that the text field answers.
 *   draft: What the person has in the field.
 *   away: True when the person dismissed this prediction, or a note is on its way.
 */
export function offeredNote(next: NextNote | undefined, draft: { text: string; cites: readonly unknown[]; quotes?: readonly unknown[] }, away: boolean): NextNote | null {
  return next && !away && !draft.text && !draft.cites.length && !draft.quotes?.length ? next : null;
}

/** The keys that this file reads, of a keyboard event. */
type Key = { key: string; shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing?: boolean };

/**
 * What a key does while a prediction shows: Tab and → take it, Escape dismisses it. Shift+Tab, a key
 * with a modifier and a key of an input method keep their own work, so the focus is never held.
 */
export function nextNoteKey(event: Key): "take" | "dismiss" | null {
  if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return null;
  if (event.key === "Escape") return "dismiss";
  return event.key === "Tab" || event.key === "ArrowRight" ? "take" : null;
}
