"use client";

import { useEffect, useState } from "react";

const KEPT = new Map<string, unknown>();

/**
 * A state that the next page goes on with. The talk stays in the middle while the panel beside it goes from place to
 * place, and each place is a page of its own: with this, an open fold or a half written answer is there on the next one
 * (COREPRODUC-1060). It lives as long as the window.
 *
 * Args:
 *   key: Whose state it is: a thread or a message. "": of this page only.
 *   first: The value of the first visit.
 */
export function useKept<T>(key: string, first: T): [T, (next: T | ((old: T) => T)) => void] {
  const [value, set] = useState<T>(() => (KEPT.has(key) ? (KEPT.get(key) as T) : first));
  useEffect(() => void (key && KEPT.set(key, value)), [key, value]);
  return [value, set];
}

/** The same with no render: where a list is scrolled to. */
export const keep = <T,>(key: string, value: T): void => void KEPT.set(key, value);
export const kept = <T,>(key: string): T | undefined => KEPT.get(key) as T | undefined;
