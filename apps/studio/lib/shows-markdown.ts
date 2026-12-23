import { type OlfMessage, type OlfThread, latest } from "./shows";

/**
 * The Markdown of an agent's message in a review thread (COREPRODUC-901): bold, italic, lists, inline
 * code, code blocks, and a heading as a bold line. The result is plain data that the page draws as
 * elements, so HTML, images and links in a message stay text. A mark that is not finished stays text too.
 */
export type Md =
  | string
  | { cite: number }
  | { tag: "p" | "strong" | "em" | "code" | "ul" | "ol" | "li"; kids: Md[]; start?: number }
  | { tag: "pre"; lang: string; code: string };

const DEEP = 8; // levels of lists or marks in each other; deeper ones stay text
const MAX_TITLE = 60; // as vinci_olf.threads.MAX_TITLE
const FENCE = /^\s*(`{3,})([^`]*)$/;
const ITEM = /^\s*([-*]|\d{1,9}[.)])\s+(?=\S)/;
// Code first, then an address (its * and _ are no marks), **bold**, *italic* and _italic_. A mark touches
// its words and is not inside one: 2 * 3 * 4, snake_case and src/**/x stay. Bold and italic never end in code.
const INLINE =
  /(?<!`)(`+)(?!`)([^]+?)(?<!`)\1(?!`)|https?:\/\/[^\s*`<>\0]+|(?<![\w*/\\])\*\*(?=\*?[^\s*])((?:`[^`]*`|[^`])+?)(?<!\s)\*\*(?!\*)|(?<![\w*/\\])\*(?![\s*])((?:`[^`]*`|\*\*[^*]+\*\*|[^*`])+?)(?<!\s)\*(?![\w*])|(?<![\p{L}\p{N}_/\\])_(?![\s_])((?:`[^`]*`|[^`])+?)(?<![\s_])_(?![\p{L}\p{N}_/])/gu;

// A citation is \0n\0 while the text is parsed: the engine lets no such character into a message.
const uncite = (text: string) => text.replace(/\0(\d+)\0/g, "[$1]");
const indent = (line: string) => line.length - line.trimStart().length;

function inline(text: string, depth: number): Md[] {
  const out: Md[] = [];
  let at = 0;
  const literal = (end?: number) => text.slice(at, end).split(/\0(\d+)\0/).forEach((piece, i) => void (piece && out.push(i % 2 ? { cite: Number(piece) } : piece)));
  for (const match of depth < DEEP ? text.matchAll(INLINE) : []) {
    const [whole, ticks, code, bold, star, line] = match;
    const words = bold ?? star ?? line;
    if (!ticks && !words) continue; // an address: text
    literal(match.index);
    at = match.index + whole.length;
    if (ticks) out.push({ tag: "code", kids: [uncite(code).replace(/^ ([^]+) $/, "$1")] });
    else out.push({ tag: bold ? "strong" : "em", kids: inline(words, depth + 1) });
  }
  literal();
  return out;
}

function blocks(text: string, depth = 0): Md[] {
  const lines = text.split("\n");
  const out: Md[] = [];
  let words: string[] = []; // the lines of the paragraph so far
  const flush = () => {
    if (words.length) out.push({ tag: "p", kids: inline(words.join("\n"), depth) });
    words = [];
  };
  /** The next line with words, from `i` on. */
  const filled = (i: number) => {
    while (i < lines.length && !lines[i].trim()) i += 1;
    return i;
  };
  /** The mark of the list item in a line ("-", "2."), when it is of the same kind as `like`. */
  const itemAt = (i: number, like = "") => {
    const found = depth < DEEP ? ITEM.exec(lines[i] ?? "") : null;
    return found && (!like || found[1].length > 1 === like.length > 1) ? found : null;
  };
  for (let i = 0; i < lines.length; ) {
    const fence = FENCE.exec(lines[i]);
    const first = itemAt(i);
    const heading = /^#{1,6}\s+(.+)/.exec(lines[i]);
    if (fence || first || heading || !lines[i].trim()) flush();
    if (fence && filled(i + 1) < lines.length) {
      const pad = indent(lines[i]);
      const ends = (line: string) => /^`+$/.test(line) && line.length >= fence[1].length;
      const code: string[] = [];
      // With no end (the answer was cut), the rest is the code.
      for (i += 1; i < lines.length && !ends(lines[i].trim()); i += 1) code.push(lines[i].slice(Math.min(indent(lines[i]), pad)));
      i += 1;
      out.push({ tag: "pre", lang: uncite(fence[2].trim()), code: uncite(code.join("\n")) });
    } else if (first) {
      const kids: Md[] = [];
      for (let item: RegExpExecArray | null = first; item; item = itemAt(filled(i), first[1])) {
        i = filled(i);
        const [pad, width] = [indent(lines[i]), item[0].length];
        const inside = [lines[i].slice(width)];
        // What is further right than the item's mark belongs to the item, also after an empty line.
        for (i += 1; indent(lines[filled(i)] ?? "") > pad; i += 1) inside.push(lines[i].slice(Math.min(indent(lines[i]), width)));
        kids.push({ tag: "li", kids: blocks(inside.join("\n"), depth + 1) });
      }
      out.push(first[1].length > 1 ? { tag: "ol", kids, start: parseInt(first[1], 10) } : { tag: "ul", kids });
    } else {
      if (heading) out.push({ tag: "p", kids: [{ tag: "strong", kids: inline(heading[1], depth) }] });
      else if (lines[i].trim()) words.push(lines[i]);
      i += 1;
    }
  }
  flush();
  return out;
}

/** The Markdown of an agent's message, from its parts (text, and the citations between it). */
export const parseMessage = (parts: OlfMessage["parts"]): Md[] => blocks(parts.map((part) => (typeof part === "string" ? part : `\0${part.cite}\0`)).join(""));

/** The citations that are chips in an agent's words: one in code is text there, so its chip goes below. */
export const citesShown = (nodes: readonly Md[]): number[] =>
  nodes.flatMap((node) => (typeof node === "string" ? [] : "cite" in node ? [node.cite] : "kids" in node ? citesShown(node.kids) : []));

const flat = (node: Md): string =>
  typeof node === "string" ? node : "cite" in node ? `[${node.cite}]` : node.tag === "pre" ? node.code : node.kids.map(flat).join(["ul", "ol", "li"].includes(node.tag) ? " " : "");

const oneLine = (text: string) => text.split(/\s+/).join(" ").trim();

/**
 * A thread's title without its citation numbers ("Warmer [1]" reads "Warmer"). The engine makes it from
 * the first words of the first message; when an agent wrote that one, its Markdown marks go too. A title
 * by the director stays as typed.
 */
export function titleOf(thread: Pick<OlfThread, "title" | "messages">): string {
  const head = latest(thread, thread.messages[0]);
  const words = oneLine(head.text);
  const own = head.by.role === "agent" && (thread.title === words || (thread.title.endsWith("…") && words.startsWith(thread.title.slice(0, -1))));
  const title = (own ? oneLine(blocks(head.text).map(flat).join(" ")) : thread.title).replace(/\s*\[\d+\]/g, "").trim();
  return (own && title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1).trimEnd()}…` : title) || "Note";
}
