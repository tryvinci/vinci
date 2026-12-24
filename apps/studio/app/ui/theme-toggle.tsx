"use client";

import { useEffect, useState } from "react";

/** Theme key in localStorage. layout.tsx reads it before paint, so the page does not flash. */
export const THEME_KEY = "vinci-theme";

/**
 * The theme of a page when the person has not chosen one: the director view of Shows opens dark, so the
 * pictures stand out; every other page is light. A saved choice always wins (layout.tsx has the same rule
 * for the first paint).
 *
 * Args:
 *   dark: The page is Shows with the director view on.
 */
export function showsTheme(dark: boolean) {
  const root = document.documentElement;
  try {
    if (localStorage.getItem(THEME_KEY)) return;
  } catch {
    if (picked) return; // no storage: the choice of this visit
  }
  const next = dark ? "graphite" : "paper";
  if ((root.dataset.theme || "paper") === next) return;
  root.dataset.theme = next;
  console.info("[vinci] theme", { theme: next, from: "page" });
}

let picked = false; // a choice in this visit, for a frame with no storage

const THEMES = [
  { id: "paper", title: "Light" },
  { id: "graphite", title: "Dark" },
] as const;

/**
 * Settings > Appearance: Paper (light, default) or Graphite (dark). It was the rail's theme switch
 * until the rail got one Settings button (2026-12-21).
 *
 * Sets `html[data-theme]` (theme.css) and saves the choice. Storage can throw in a sandboxed
 * frame: then the choice still works for this visit.
 */
export function ThemeChoice() {
  const [theme, setTheme] = useState("paper");
  useEffect(() => setTheme(document.documentElement.dataset.theme === "graphite" ? "graphite" : "paper"), []);
  const pick = (next: string) => {
    document.documentElement.dataset.theme = next;
    picked = true;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      console.warn("[vinci] theme: localStorage unavailable; theme kept for this visit only");
    }
    console.info("[vinci] theme", { theme: next });
    setTheme(next);
  };
  return (
    <div className="space-switch theme-choice" role="group" aria-label="Theme" data-testid="theme-toggle">
      {THEMES.map((row) => (
        <button
          key={row.id}
          type="button"
          className={theme === row.id ? "on" : ""}
          aria-pressed={theme === row.id}
          onClick={() => pick(row.id)}
        >
          {row.title}
        </button>
      ))}
    </div>
  );
}
