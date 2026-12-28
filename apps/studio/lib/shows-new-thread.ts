/** New thread asks in which show, as T3 Code asks in which project (COREPRODUC-1021): its keys and the rows of the picker. */
import { type OlfShowRow, folderName, showFacts } from "./shows";

/** A row of the picker. `path` "": the row New show. */
export type PickRow = { path: string; title: string; facts: string; still: string; current: boolean };

/** What a shortcut does: `pick` as the button, `here` as Shift and a press, `start` the start page of a new show. */
export type ThreadKey = "pick" | "here" | "start";

type Key = Pick<KeyboardEvent, "code" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey" | "isComposing" | "getModifierState">;

/** True on a Mac, where the shortcuts have Command in place of Ctrl. */
export const onMac = (platform = navigator.platform): boolean => /^(Mac|iP)/.test(platform);

/** The shortcut that a key press is, with Command (Mac) or Ctrl. AltGr types letters on Windows, where it is Ctrl and Alt, so it is none. */
const mod = (event: Key, mac: boolean) =>
  (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.isComposing && !event.getModifierState("AltGraph");

/** The New thread shortcut of a key press, or null. It reads `code`: Option changes `key` on a Mac. */
export function threadKey(event: Key, mac: boolean): ThreadKey | null {
  if (!mod(event, mac)) return null;
  if (event.code === "KeyO" && event.shiftKey && !event.altKey) return "pick";
  if (event.code !== "KeyN" || event.shiftKey === event.altKey) return null;
  return event.shiftKey ? "here" : "start";
}

/** The show that Ctrl or Command and 1 to 9 names in the picker, from 0; else -1. */
export function showKeyNumber(event: Key, mac: boolean): number {
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
  return digit && mod(event, mac) && !event.shiftKey && !event.altKey ? Number(digit[1]) - 1 : -1;
}

/** The words of a shortcut: `⇧⌘O` on a Mac, else `Ctrl+Shift+O`. `gap` is what stands between them there. */
export function keyWords(key: ThreadKey | number, mac: boolean, gap = "+"): string {
  if (typeof key === "number") return mac ? `⌘${key}` : `Ctrl${gap}${key}`;
  const [shift, letter] = { pick: [true, "O"] as const, here: [true, "N"] as const, start: [false, "N"] as const }[key];
  return mac ? `${shift ? "⇧" : "⌥"}⌘${letter}` : ["Ctrl", shift ? "Shift" : "Alt", letter].join(gap);
}

/** The tip of New thread, two lines. */
export const newThreadTip = (mac: boolean): string => `New thread (${keyWords("pick", mac)})\nNew thread in this show: Shift+click (${keyWords("here", mac)})`;

/**
 * The shows of the picker: the open one, then the others, the last changed first. Shows in other folders have no
 * date, so they come last, the last opened first.
 *
 * Args:
 *   listed: `GET /olf/shows`.
 *   here: The open show.
 *   recent: The paths that were open in this browser.
 */
export function pickRows(listed: readonly OlfShowRow[], here: OlfShowRow | null, recent: readonly string[]): PickRow[] {
  const known = new Set(listed.map((row) => row.path));
  const others = [...listed].sort((a, b) => (Date.parse(b.updated_at || "") || 0) - (Date.parse(a.updated_at || "") || 0));
  const away = recent.filter((path) => !known.has(path)).map((path): OlfShowRow => ({ path, title: folderName(path) }));
  const row = (one: OlfShowRow, current = false): PickRow => ({
    path: one.path,
    title: one.title,
    facts: [current && "Current", one.start ? "Plan · nothing is made yet" : showFacts(one) || one.path].filter(Boolean).join(" · "),
    still: one.still || "",
    current,
  });
  const open = here && (listed.find((one) => one.path === here.path) || here);
  return [...(open ? [row(open, true)] : []), ...[...others, ...away].filter((one) => one.path !== here?.path).map((one) => row(one))];
}

const NEW_SHOW: PickRow = { path: "", title: "New show", facts: "Tell an agent what you want to make", still: "", current: false };

/**
 * The rows for a search: the shows with each word of it in the title, in any order and with no accents (`cafe` finds
 * Ana's café). New show comes after the open show; during a search it is the last row, so there is always a way on.
 */
export function findShows(rows: readonly PickRow[], query: string): PickRow[] {
  const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length) return [...rows.filter((row) => words.every((word) => plain(row.title).includes(word))), NEW_SHOW];
  const open = rows.filter((row) => row.current);
  return [...open, NEW_SHOW, ...rows.filter((row) => !row.current)];
}
