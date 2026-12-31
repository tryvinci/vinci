"use client";

import { type ReactNode, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

/**
 * On a phone the head of a talk is in the top bar, beside the name of the show, as in T3 Code (COREPRODUC-1117): a bar less
 * above the words. The entries of its menu are then in the ⋯ of the bar: two ⋯ side by side look the same.
 */

const PLACE = "olf-talk-bar";
type Entries = (close: () => void) => ReactNode;
let entries: Entries | null = null;
let filled = false;
const readers = new Set<() => void>();
function give(next: Entries | null) {
  entries = next;
  for (const read of readers) read();
}
const subscribe = (read: () => void) => (readers.add(read), () => void readers.delete(read));

/** The entries that the talk on screen has in the ⋯ of the top bar; null: none. */
export const useBarEntries = (): Entries | null => useSyncExternalStore(subscribe, () => entries, () => null);

/** True while the head of a talk is in the top bar. */
export const useTalkInBar = (): boolean => useSyncExternalStore(subscribe, () => filled, () => false);

/** The place in the top bar for the head of a talk. */
export const TalkPlace = () => <span id={PLACE} className="olf-talk-bar" />;

/** Puts entries in the ⋯ of the top bar while it is on the page. */
export function BarEntries({ children }: { children: Entries }) {
  useLayoutEffect(() => give(children));
  useLayoutEffect(() => () => give(null), []);
  return null;
}

/** Shows `children` in the top bar when `on`, else in their own place. */
export function InBar({ on, children }: { on: boolean; children: ReactNode }) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPlace(on ? document.getElementById(PLACE) : null)); // the bar can come later, and with another show it is a new one
  useLayoutEffect(() => {
    if (!place) return;
    const say = (now: boolean) => {
      filled = now;
      for (const read of readers) read();
    };
    say(true);
    return () => say(false);
  }, [place]);
  return place ? createPortal(children, place) : children;
}
