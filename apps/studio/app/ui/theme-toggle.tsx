"use client";

import { useEffect, useState } from "react";

/** Theme key in localStorage. layout.tsx reads it before paint, so the page does not flash. */
export const THEME_KEY = "vinci-theme";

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
