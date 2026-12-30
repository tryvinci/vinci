import { type OlfMessage, type OlfShow, type OlfThread, type OlfTurn, type ShowRoute, episodeGroups, seasonLabel, shotLabel, threadRoute } from "./shows";
import { titleOf } from "./shows-markdown";
import { episodeCall, placed } from "./shows-words";
import { worldRoute } from "./shows-world";

/** The Activity panel's rows and words (COREPRODUC-864); the panel itself is `app/shows-activity.tsx`. */

/** The state of a thread as the daemon gives it. */
export type ActivityState = "needs_you" | "working" | "done" | "settled";

/** The groups of the panel: what waits for the director ("Needs you" and "Done" rows) stays open at the top. */
export type ActivityGroup = "you" | "working" | "snoozed" | "settled";

/**
 * The groups in the order of the panel. Working, Snoozed and Settled are folded at its bottom, as in the
 * sidebar of T3 Code. A thread is "Settled", never "Approved" (that is a take).
 */
export const ACTIVITY_GROUPS: readonly { id: ActivityGroup; label: string }[] = [
  { id: "you", label: "For you" },
  { id: "working", label: "Working" },
  { id: "snoozed", label: "Snoozed" },
  { id: "settled", label: "Settled" },
];

/** How long a snooze holds (COREPRODUC-913): one hour, until tomorrow morning, or until a new answer. */
export type SnoozeChoice = "hour" | "tomorrow" | "answer";
export const SNOOZE_CHOICES: readonly { id: SnoozeChoice; label: string }[] = [
  { id: "hour", label: "For one hour" },
  { id: "tomorrow", label: "Until tomorrow" },
  { id: "answer", label: "Until a new answer" },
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
  /** The number of that shot in its episode, as the cards count it. Unset: an older daemon, or no such shot. */
  number?: number | null;
  /** What the director calls that place (`First rain`, `Scene 4`, "" for none); null, or an older daemon: the code of its episode. */
  home?: string | null;
  /** How many shots the thread and its helpers name; unset: an older daemon. */
  shots?: number;
  state: ActivityState;
  /** What it is about in the show's world: an entry, or `world`; "" for a note on the film. Unset: an older daemon. */
  entry?: string;
  /** The name of that entry. `views`: its `picture` shows four views, side by side. */
  entry_name?: string;
  views?: boolean;
  /** The thread that started the show: it has a page of its own, with the plan. */
  start?: boolean;
  /** The parts of the show that it brings to their end (`OlfThread.of`). Unset: an older daemon. */
  of?: string[];
  /** Why it needs the director, else "". `question`: an agent asks (`vinci.olf_ask`). `approval`: it offers the next step of the show. */
  why: "" | "question" | "approval" | "failed" | "stopped" | "proposal" | "no_answer";
  turn: OlfTurn | null;
  /** `[ended, total]` while an agent works with helpers. */
  agents: [number, number] | null;
  /** While the director snoozed it: until a time, or (null) until a new message. Unset: an older daemon. */
  snoozed?: { at: string; until: string | null } | null;
  /** A picture of its first citation, as a path in its show ("" none). Unset: an older daemon. */
  picture?: string;
};

/** What the panel lists: every show (`show` ""), one show (`episodes` empty), or some episodes of one. */
export type ActivityScope = { show: string; episodes: string[]; label: string };

const WHY = { "": "", question: "Question", approval: "Approval", failed: "Failed", stopped: "Stopped", proposal: "Proposal", no_answer: "No answer" };

/** The group of a row: Settle wins, then a snooze, then the daemon's state. */
export function activityGroup(row: Pick<ActivityRow, "state" | "snoozed">): ActivityGroup {
  if (row.state === "settled") return "settled";
  if (row.snoozed) return "snoozed";
  return row.state === "working" ? "working" : "you";
}

/** When a snooze ends, as `PATCH /olf/threads` takes it: an ISO time, or null until a new answer. Tomorrow is 9:00 in this browser's zone. */
export function snoozeUntil(choice: SnoozeChoice, now = new Date()): string | null {
  if (choice === "answer") return null;
  if (choice === "hour") return new Date(now.getTime() + 3_600_000).toISOString();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9);
  return next.toISOString();
}

/** The words of a snooze: `Until 14:05`, `Until tomorrow`, `Until Dec 30`, or `Until a new answer`. */
export function snoozeText(until: string | null, now = new Date()): string {
  if (!until) return "Until a new answer";
  const at = new Date(until);
  if (Number.isNaN(at.getTime())) return "Snoozed";
  const day = (one: Date) => new Date(one.getFullYear(), one.getMonth(), one.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days <= 0) return `Until ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  return days === 1 ? "Until tomorrow" : `Until ${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}

/** A row's title as the notes beside the viewer show it (`titleOf`). */
export function activityTitle(row: Pick<ActivityRow, "title" | "agent_title">): string {
  const head = { id: "", by: { role: row.agent_title ? "agent" : "director", name: "" }, text: row.title } as OlfMessage;
  return titleOf({ title: row.title, messages: [head] });
}

/** The place of a row in its show: `E02 · Shot 07`, as the cards count it, `First rain · Full cut`, `4 shots`, or "". */
export function activityPlace(row: Pick<ActivityRow, "episode" | "shot" | "cut" | "shots" | "number" | "home" | "entry" | "entry_name" | "of">): string {
  if (row.entry) return row.entry_name || "World";
  if (row.of?.length) return ""; // its title says it
  if ((row.shots ?? 1) > 1) return `${row.shots} shots`;
  const shot = row.number ? `Shot ${String(row.number).padStart(2, "0")}` : shotLabel(row.shot);
  return row.episode ? placed(row.home ?? row.episode.toUpperCase(), row.cut ? "Full cut" : shot) : "";
}

/** Where a row opens: a thread that names one shot at that shot (or its place in the cut), each other one on its own page (COREPRODUC-872). */
export function activityRoute(row: Pick<ActivityRow, "id" | "episode" | "shot" | "cut" | "shots" | "start" | "entry" | "of">): Extract<ShowRoute, { view: "direct" }> {
  if (row.entry) return { ...worldRoute(row.entry, row.id), talk: true }; // a phone shows its words, not the pictures
  if (row.of?.length) return threadRoute(row.id, row.of);
  const own = row.start || (row.shots ?? 1) !== 1;
  return { view: "direct", episode: own ? "" : row.episode, at: own ? "thread" : row.cut ? "cut" : row.shot, thread: row.id };
}

/**
 * How a row stands: a clear word for each state in the top group (`Question`, `Failed`, `No answer`, `Needs you`
 * or `Done`), `1/3 agents` while helpers work, the end of a snooze, or "" when the group says it all.
 */
export function activityWords(row: Pick<ActivityRow, "agents" | "why" | "state" | "snoozed">, now = new Date()): string {
  if (row.state === "settled") return "";
  if (row.snoozed) return snoozeText(row.snoozed.until, now);
  if (row.agents) return `${row.agents[0]}/${row.agents[1]} agents`;
  if (row.state === "needs_you") return WHY[row.why] || "Needs you";
  return row.state === "done" ? "Done" : "";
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
      const its = rows.filter((row) => row.show === show && row.episode);
      const episode = (id: string, level: number) => {
        const name = show === open?.path ? episodeCall(open, id) : its.find((row) => row.episode === id)?.home || id.toUpperCase();
        return { show, episodes: [id], label: `${title} · ${name}`, name, level };
      };
      if (show === open?.path) {
        if (open.episodes.length < 2) return [own];
        return [
          own,
          ...episodeGroups(open).flatMap(({ season, episodes }) => [
            ...(season ? [{ show, episodes: episodes.map((ep) => ep.id), label: `${title} · ${seasonLabel(season, open)}`, name: seasonLabel(season, open), level: 1 }] : []),
            // A season of one episode is that episode.
            ...(season && episodes.length < 2 ? [] : episodes.map((ep) => episode(ep.id, season ? 2 : 1))),
          ]),
        ];
      }
      const ids = show === chosen ? [...new Set(its.map((row) => row.episode))].sort() : [];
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

const CALLS: Partial<Record<ActivityRow["why"], string>> = { question: "has a question", approval: "needs your approval", proposal: "has a proposal", failed: "could not go on" };

/**
 * What a notification says about a thread whose work just ended: the agent and what it needs, then the show and
 * the thread. Null when it needs nobody: it works, the director stopped, settled or snoozed it, or no agent answered.
 */
export function agentCall(row: ActivityRow): { title: string; body: string } | null {
  const what = row.state === "done" ? "is done" : CALLS[row.why];
  if (activityGroup(row) !== "you" || !what) return null;
  return { title: `${row.agent || "Your agent"} ${what}`, body: `${row.show_title} · ${activityTitle(row)}` };
}

/** A question of an agent (`vinci.olf_ask`): 2 to 4 options, each a label and one line of detail (a price is text). */
export type OlfQuestion = { question: string; options: { label: string; detail: string }[] };

/**
 * The question that waits in these threads: the newest message of an agent that asks, with no message of the
 * director after it, in a thread that is not settled. A newer question takes the place of an older one.
 */
export function openQuestion(threads: readonly OlfThread[]): { thread: OlfThread; row: OlfMessage & { questions: OlfQuestion[] } } | null {
  let found: { thread: OlfThread; row: OlfMessage & { questions: OlfQuestion[] } } | null = null;
  for (const thread of threads) {
    if (thread.settled_at) continue;
    const live = thread.messages.filter((row) => !row.replaced_by);
    const at = live.findLastIndex((row) => (row as { questions?: unknown }).questions);
    if (at < 0 || live.slice(at + 1).some((row) => row.by.role === "director")) continue;
    const row = live[at] as OlfMessage & { questions: OlfQuestion[] };
    if (!found || row.created > found.row.created) found = { thread, row };
  }
  return found;
}

/** The director's answer as one message: each question, then the chosen label or the typed words; null until all have one. */
export function answerText(questions: readonly OlfQuestion[], answers: readonly string[]): string | null {
  const said = questions.map((_, n) => (answers[n] || "").trim());
  return said.every(Boolean) ? questions.map((one, n) => `${one.question}\n${said[n]}`).join("\n\n") : null;
}
