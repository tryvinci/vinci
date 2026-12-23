import { type OlfMessage, type OlfShow, type OlfTurn, type ShowRoute, episodeGroups, seasonLabel, shotLabel } from "./shows";
import { titleOf } from "./shows-markdown";

/** The Activity panel's rows and words (COREPRODUC-864); the panel itself is `app/shows-activity.tsx`. */

export type ActivityGroup = "needs_you" | "working" | "done" | "settled";

/** The groups in the order of the panel. A thread is "Settled", never "Approved" (that is a take). */
export const ACTIVITY_GROUPS: readonly { id: ActivityGroup; label: string }[] = [
  { id: "needs_you", label: "Needs you" },
  { id: "working", label: "Working" },
  { id: "done", label: "Done" },
  { id: "settled", label: "Settled" },
];

/** A review thread as `GET /olf/activity` gives it, without its messages. */
export type ActivityRow = {
  show: string;
  show_title: string;
  id: string;
  title: string;
  /** The title is still the first words of an agent: its Markdown marks are no part of it. */
  agent_title: boolean;
  created: string;
  updated: string;
  count: number;
  /** The newest message: a delete names it, so a newer one is never deleted unseen. */
  last: string;
  by: "director" | "agent";
  agent: string;
  /** The last words, short. */
  words: string;
  /** The place of its first citation: a shot, or that shot in the full cut of `episode`. "": no place. */
  episode: string;
  shot: string;
  cut: boolean;
  /** How many shots the thread and its helpers name; unset: an older daemon. */
  shots?: number;
  state: ActivityGroup;
  /** Why it needs the director, else "". */
  why: "" | "failed" | "stopped" | "proposal" | "no_answer";
  turn: OlfTurn | null;
  /** `[ended, total]` while an agent works with helpers. */
  agents: [number, number] | null;
};

/** What the panel lists: every show (`show` ""), one show (`episodes` empty), or some episodes of one. */
export type ActivityScope = { show: string; episodes: string[]; label: string };

const WHY = { "": "", failed: "Failed", stopped: "Stopped", proposal: "Proposal", no_answer: "No answer" };

/** A row's title as the notes beside the viewer show it (`titleOf`). */
export function activityTitle(row: Pick<ActivityRow, "title" | "agent_title">): string {
  const head = { id: "", by: { role: row.agent_title ? "agent" : "director", name: "" }, text: row.title } as OlfMessage;
  return titleOf({ title: row.title, messages: [head] });
}

/** The place of a row in its show: `E02 · s03/sh014`, `E02 · Full cut`, `4 shots`, or "". */
export function activityPlace(row: Pick<ActivityRow, "episode" | "shot" | "cut" | "shots">): string {
  if ((row.shots ?? 1) > 1) return `${row.shots} shots`;
  return row.episode ? `${row.episode.toUpperCase()} · ${row.cut ? "Full cut" : shotLabel(row.shot)}` : "";
}

/** Where a row opens: a thread that names one shot at that shot (or its place in the cut), each other one on its own page (COREPRODUC-872). */
export function activityRoute(row: Pick<ActivityRow, "id" | "episode" | "shot" | "cut" | "shots">): Extract<ShowRoute, { view: "direct" }> {
  const own = (row.shots ?? 1) !== 1;
  return { view: "direct", episode: own ? "" : row.episode, at: own ? "thread" : row.cut ? "cut" : row.shot, thread: row.id };
}

/** How a row stands inside its group: `1/3 agents`, `Failed`, or "" when the group says it all. */
export function activityWords(row: Pick<ActivityRow, "agents" | "why">): string {
  return row.agents ? `${row.agents[0]}/${row.agents[1]} agents` : WHY[row.why];
}

/** The rows of a scope whose title or last words have every word of the search. */
export function matchActivity(rows: readonly ActivityRow[], scope: ActivityScope, query: string): ActivityRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (scope.show && row.show !== scope.show) return false;
    if (scope.episodes.length && !scope.episodes.includes(row.episode)) return false;
    const text = `${activityTitle(row)} ${row.words}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * The scope menu: all shows, then each show with a note. The open show and the chosen one also list
 * their episodes when they have more than one (the open show by season, the other one as its notes say).
 *
 * Returns:
 *   Each choice with its `name` in the menu and its depth (`level`: 0 show, 1 season or episode, 2 episode of a season).
 */
export function activityScopes(rows: readonly ActivityRow[], open: OlfShow | null, chosen: string): (ActivityScope & { name: string; level: number })[] {
  const titles = new Map(rows.map((row) => [row.show, row.show_title]));
  if (open) titles.set(open.path, open.title);
  const shows = [...titles].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
  return [
    { show: "", episodes: [], label: "All shows", name: "All shows", level: 0 },
    ...shows.flatMap(([show, title]) => {
      const own = { show, episodes: [] as string[], label: title, name: title, level: 0 };
      const episode = (id: string, level: number) => ({ show, episodes: [id], label: `${title} · ${id.toUpperCase()}`, name: id.toUpperCase(), level });
      if (show === open?.path) {
        if (open.episodes.length < 2) return [own];
        return [
          own,
          ...episodeGroups(open).flatMap(({ season, episodes }) => [
            ...(season ? [{ show, episodes: episodes.map((ep) => ep.id), label: `${title} · ${seasonLabel(season)}`, name: seasonLabel(season), level: 1 }] : []),
            // A season of one episode is that episode.
            ...(season && episodes.length < 2 ? [] : episodes.map((ep) => episode(ep.id, season ? 2 : 1))),
          ]),
        ];
      }
      const ids = show === chosen ? [...new Set(rows.filter((row) => row.show === show && row.episode).map((row) => row.episode))].sort() : [];
      return ids.length > 1 ? [own, ...ids.map((id) => episode(id, 1))] : [own];
    }),
  ];
}

/** The age of a row: `now`, `5m`, `2h`, `3d`, then `Nov 2`. */
export function agoText(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const min = Math.floor((now.getTime() - at.getTime()) / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h`;
  if (min < 7 * 24 * 60) return `${Math.floor(min / (24 * 60))}d`;
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** What a screen reader hears when threads go to another group between two reads (never a step or a new row). */
export function activityNews(before: readonly ActivityRow[], after: readonly ActivityRow[]): string {
  const old = new Map(before.map((row) => [row.show + row.id, row]));
  const lines = after.flatMap((row) => {
    const was = old.get(row.show + row.id);
    if (!was || (was.state === row.state && was.why === row.why)) return [];
    const now = { needs_you: `needs you${row.why ? `: ${WHY[row.why].toLowerCase()}` : ""}`, working: "is working", done: "is done", settled: "is settled" }[row.state];
    return [`${activityTitle(row)} ${now}.`];
  });
  return lines.slice(0, 3).join(" ") + (lines.length > 3 ? ` ${lines.length - 3} more changed.` : "");
}
