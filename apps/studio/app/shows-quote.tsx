"use client";

import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { OlfQuote } from "../lib/shows";
import { DOCK_ICON, DockIcon } from "./ui/icons";

/**
 * Quotes of an agent's words in a note (COREPRODUC-1089), as Cite in T3 Code: the person selects words, presses Quote,
 * and writes a comment on them or not. The quote waits above the text field. In the sent note, a press on it goes back
 * to the words. Their place is a letter of the message's text as the page shows it (`read`).
 */

const WORDS = "[data-words]"; // an agent's message (shows-markdown.tsx)
const MARK = "olf-quote"; // the CSS highlight of quoted words (shows-direction.css)
const GAP = 6;
const HANDLE = 30; // px below selected words that the round handle of a phone covers. It lay on the button (each time, seen by the owner)
const SHOWN = 2500; // ms that the words of a pressed quote are marked

type Chunk = { node: Text | HTMLElement; start: number; end: number };

/** The text of a message: each block on a line of its own, `[n]` for the chip of a citation, and no words of a control. */
function read(root: Element): { text: string; chunks: Chunk[] } {
  const chunks: Chunk[] = [];
  let text = "";
  let line = false; // the next words start a block
  const add = (node: Chunk["node"], words: string) => {
    if (!words) return;
    if (line && text) text += "\n";
    line = false;
    chunks.push({ node, start: text.length, end: text.length + words.length });
    text += words;
  };
  const visit = (node: Node) => {
    if (node instanceof Text) return add(node, node.data);
    if (!(node instanceof HTMLElement) || node.matches(".olf-code-head")) return;
    if (node.matches("button.olf-cite")) return add(node, `[${node.dataset.n}]`);
    const block = !node.matches("strong, em, code, a");
    line ||= block;
    node.childNodes.forEach(visit);
    line ||= block;
  };
  visit(root);
  return { text, chunks };
}

/** The letters `from` to `to` of a message's text, as a range of the page. */
function rangeOf(chunks: readonly Chunk[], from: number, to: number): Range | null {
  const inside = chunks.filter((one) => one.end > from && one.start < to);
  if (!inside.length) return null;
  const [first, last] = [inside[0], inside[inside.length - 1]];
  const range = document.createRange();
  if (first.node instanceof Text) range.setStart(first.node, Math.max(0, from - first.start));
  else range.setStartBefore(first.node);
  if (last.node instanceof Text) range.setEnd(last.node, Math.min(last.node.length, to - last.start));
  else range.setEndAfter(last.node);
  return range;
}

type Pick = { quote: OlfQuote; range: Range; /** The thread on the page that shows the words: the note answers it. */ thread: string };

/** The selected words, when all of them are of one message of an agent; else null. */
function picked(): Pick | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const all = selection.getRangeAt(0);
  const around = all.commonAncestorContainer instanceof Element ? all.commonAncestorContainer : all.commonAncestorContainer.parentElement;
  const own = around?.closest<HTMLElement>(WORDS);
  const found = (own ? [own] : [...(around?.querySelectorAll<HTMLElement>(WORDS) || [])].filter((one) => all.intersectsNode(one))).flatMap((root) => {
    const { text, chunks } = read(root);
    // A chunk that the selection only touches with its edge has no letter in it.
    const parts = chunks.flatMap(({ node, start, end }) => {
      if (!all.intersectsNode(node)) return [];
      const from = node === all.startContainer ? start + all.startOffset : start;
      const to = node === all.endContainer ? start + all.endOffset : end;
      return from < to ? [[from, to]] : [];
    });
    if (!parts.length) return [];
    const [from, to] = [parts[0][0], parts[parts.length - 1][1]];
    const words = text.slice(from, to);
    const at = from + words.length - words.trimStart().length;
    const range = words.trim() ? rangeOf(chunks, at, at + words.trim().length) : null;
    return range ? [{ root, range, quote: { message: root.dataset.words!, text: words.trim(), at, comment: "" } }] : [];
  });
  const bare = (range: Range) => range.toString().replace(/\s/g, "").length;
  // A triple click ends at the start of the next message: that is no word of it. Words of another message are.
  if (found.length !== 1 || bare(found[0].range) !== bare(all)) return null;
  const { root, range, quote } = found[0];
  return { quote, range, thread: root.closest<HTMLElement>("[data-thread]")?.dataset.thread || "" };
}

let [fades, stays] = [0, 0]; // timers
/** Mark words on the page; null takes the mark away. `ms`: for that time only. A browser without highlights shows no mark. */
function mark(range: Range | null, ms = 0) {
  window.clearTimeout(fades);
  if (!window.CSS?.highlights) return;
  if (range) CSS.highlights.set(MARK, new Highlight(range));
  else CSS.highlights.delete(MARK);
  if (range && ms) fades = window.setTimeout(() => CSS.highlights.delete(MARK), ms);
}

/**
 * Scroll to the quoted words in their message and mark them for a moment. When the message changed and has them no more, it
 * shows the message.
 */
export function showWords(root: HTMLElement, quote: OlfQuote) {
  for (let fold = root.closest("details"); fold; fold = fold.parentElement?.closest("details") || null) fold.open = true;
  const { text, chunks } = read(root);
  let at = -1; // the place nearest to where they were
  for (let next = text.indexOf(quote.text); next >= 0; next = text.indexOf(quote.text, next + 1)) if (at < 0 || Math.abs(next - quote.at) < Math.abs(at - quote.at)) at = next;
  const range = at < 0 ? null : rangeOf(chunks, at, at + quote.text.length);
  const talk = root.closest<HTMLElement>(".olf-talk");
  const [here, box] = [(range || root).getBoundingClientRect(), talk?.getBoundingClientRect()];
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (talk && box) {
    // While the words are marked, the talk does not follow new messages to its end (`Talk`).
    talk.dataset.stays = "1";
    window.clearTimeout(stays);
    stays = window.setTimeout(() => (delete talk.dataset.stays, talk.dispatchEvent(new Event("scroll"))), SHOWN);
    talk.scrollTo({ top: talk.scrollTop + here.top - box.top - Math.min(120, box.height / 3), behavior: calm ? "auto" : "smooth" });
  }
  root.focus({ preventScroll: true }); // a screen reader reads from the focus, not from the scroll
  mark(range, SHOWN);
  console.info("[shows] shows quoted words", { message: quote.message, found: Boolean(range) });
}

/**
 * Keep a box beside words, or a button, in each frame: below them, else above them, and always on the screen, also above the
 * keyboard of a phone. `away`: hide it while its words are scrolled out of the talk.
 */
function useBeside(box: RefObject<HTMLElement | null>, anchor: Range | HTMLElement | null, away = false) {
  useLayoutEffect(() => {
    if (!anchor) return;
    let frame = 0;
    const node = anchor instanceof Range ? anchor.startContainer.parentElement : anchor;
    const follow = () => {
      frame = requestAnimationFrame(follow);
      const el = box.current;
      const rects = [...anchor.getClientRects()].filter((one) => one.width);
      if (!el || !rects.length) return;
      const talk = node?.closest(".olf-talk")?.getBoundingClientRect();
      const [from, to] = [Math.min(...rects.map((one) => one.top)), Math.max(...rects.map((one) => one.bottom))];
      const [top, bottom] = talk ? [Math.max(from, talk.top), Math.min(to, talk.bottom)] : [from, to];
      const view = window.visualViewport;
      const [low, high] = [(view?.offsetTop || 0) + GAP, (view ? view.offsetTop + view.height : window.innerHeight) - GAP];
      const [width, height] = [el.offsetWidth, el.offsetHeight];
      const under = bottom + (away && window.matchMedia("(pointer: coarse)").matches ? HANDLE : GAP);
      const y = under + height <= high ? under : top - GAP - height;
      const x = Math.max(Math.min(...rects.map((one) => one.left)), rects[rects.length - 1].right - width); // where the mouse came to rest, and not left of the words
      el.style.visibility = away && bottom <= top ? "hidden" : "visible";
      el.style.translate = `${Math.max(GAP, Math.min(x, window.innerWidth - width - GAP))}px ${Math.max(low, Math.min(y, high - height))}px`;
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [box, anchor, away]);
}

/** The button below selected words of an agent. Tab goes to it. */
export function QuoteButton({ onPick }: { onPick: (pick: Pick) => void }) {
  const [pick, setPick] = useState<Pick | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useBeside(button, pick?.range || null, true);
  useEffect(() => {
    let held = false; // the mouse still selects
    let timer = 0;
    const look = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => held || setPick(picked()), ms);
    };
    const change = () => look(150); // a finger or a key that selects comes to rest
    const down = (event: PointerEvent) => {
      if (button.current?.contains(event.target as Node)) return;
      held = event.pointerType === "mouse";
      setPick(null);
    };
    const up = () => {
      held = false;
      look(0);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.shiftKey || !button.current || document.activeElement === button.current) return;
      event.preventDefault();
      button.current.focus();
    };
    const on: [string, (event: never) => void][] = [["selectionchange", change], ["pointerdown", down], ["pointerup", up], ["pointercancel", up], ["keydown", key]];
    for (const [name, run] of on) document.addEventListener(name, run as EventListener, true);
    return () => {
      window.clearTimeout(timer);
      for (const [name, run] of on) document.removeEventListener(name, run as EventListener, true);
    };
  }, []);
  if (!pick) return null;
  return createPortal(
    <button
      ref={button}
      type="button"
      className="olf-quote-btn float-glass"
      onMouseDown={(event) => event.preventDefault()} // the words stay selected. Not onPointerDown: in WebKit a finger then gives no click
      onKeyDown={(event) => event.key === "Escape" && (event.stopPropagation(), window.getSelection()?.removeAllRanges())}
      onClick={() => {
        setPick(null);
        window.getSelection()?.removeAllRanges();
        onPick(pick);
      }}
      data-testid="quote"
    >
      <DockIcon d={DOCK_ICON.quote} />
      Quote
    </button>,
    document.body,
  );
}

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * The box for the comment on quoted words. Enter adds the quote to the note, ⌘ Enter or Ctrl Enter also sends the note, and
 * a press beside the box keeps what is there. Escape or Cancel gives it up, and asks first when there are words.
 *
 * Args (props):
 *   quote: The quote, with the comment that it has now.
 *   anchor: The words, or the button of the quote above the text field.
 *   added: The quote is in the note already.
 *   onSave: Takes the comment; false when the note cannot take it now, so the box stays. `send`: send the note too.
 *   onClose: The box goes, with no change.
 */
export function QuoteBox({ quote, anchor, added, most, onSave, onClose }: { quote: OlfQuote; anchor: Range | HTMLElement; added: boolean; most: number; onSave: (comment: string, how: "add" | "send" | "leave") => boolean; onClose: () => void }) {
  const [comment, setComment] = useState(quote.comment);
  const [asks, setAsks] = useState(false); // give up the words?
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const now = useRef(() => {});
  now.current = () => void onSave(comment, "leave");
  useBeside(box, anchor);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
    if (anchor instanceof Range) mark(anchor);
    const beside = (event: PointerEvent) => void (box.current?.contains(event.target as Node) || now.current());
    document.addEventListener("pointerdown", beside, true);
    return () => {
      mark(null);
      document.removeEventListener("pointerdown", beside, true);
    };
  }, [anchor]);
  useEffect(() => void (asks && stay.current?.focus()), [asks]);
  const write = () => {
    setAsks(false);
    field.current?.focus();
  };
  const leave = () => (comment.trim() === quote.comment ? onClose() : setAsks(true));
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label="Your comment on the quoted words"
      className="olf-quote-box float-glass"
      onKeyDown={(event) => {
        event.stopPropagation(); // no key of the page behind it
        if (event.nativeEvent.isComposing || event.key !== "Escape") return;
        event.preventDefault();
        if (asks) write();
        else leave();
      }}
      data-testid="quote-box"
    >
      <p className="olf-quote-words">{quote.text}</p>
      <textarea
        ref={field}
        className="olf-input"
        rows={2}
        maxLength={most}
        value={comment}
        placeholder="Add a comment, or leave it empty"
        aria-label="Comment on the quoted words"
        onChange={(event) => (setAsks(false), setComment(event.target.value))}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.altKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) onSave(comment, event.metaKey || event.ctrlKey ? "send" : "add");
        }}
        data-testid="quote-comment"
      />
      <div className="olf-quote-foot">
        {asks ? (
          <>
            <span className="olf-small-text muted" role="status">
              Discard your comment?
            </span>
            <button type="button" className="ghost olf-small" onClick={onClose} data-testid="quote-discard">
              Discard
            </button>
            <button ref={stay} type="button" className="run olf-small" onClick={write} data-testid="quote-stay">
              Keep writing
            </button>
          </>
        ) : (
          <>
            <button type="button" className="ghost olf-small" onClick={leave} data-testid="quote-cancel">
              Cancel
            </button>
            <button type="button" className="ghost olf-small" title={`Send the message with this quote (${MAC ? "⌘" : "Ctrl"} Enter)`} onClick={() => onSave(comment, "send")} data-testid="quote-send">
              Send <kbd aria-hidden>{MAC ? "⌘↵" : "Ctrl ↵"}</kbd>
            </button>
            <button type="button" className="run olf-small" title={added ? "Save your comment (Enter)" : "Add it to your message (Enter)"} onClick={() => onSave(comment, "add")} data-testid="quote-add">
              {added ? "Save" : "Add"} <kbd aria-hidden>↵</kbd>
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** The quoted words of a sent note, two lines at most, with the comment on them below. A press goes to them; `gone`: they are no longer in the show. */
export function Quoted({ quote, gone, onShow }: { quote: OlfQuote; gone: boolean; onShow: () => void }) {
  return (
    <>
      <button type="button" className="olf-quoted" aria-disabled={gone} aria-label={`Quoted: ${quote.text}`} title={gone ? "This message is no longer in the show." : "Go to these words"} onClick={() => gone || onShow()} data-testid="quoted">
        <span className="olf-quote-words">{quote.text}</span>
      </button>
      {quote.comment ? <p className="olf-message-text">{quote.comment}</p> : null}
    </>
  );
}

/** The quotes of a draft, above the text field: a press goes to the words, the pen changes the comment, × takes the quote away. */
export function QuoteRows({ quotes, gone, onShow, onChange, onRemove }: { quotes: readonly OlfQuote[]; gone: (quote: OlfQuote) => boolean; onShow: (quote: OlfQuote) => void; onChange: (place: number, pen: HTMLElement) => void; onRemove: (place: number) => void }) {
  if (!quotes.length) return null;
  return (
    <ul className="olf-quote-rows" aria-label="Quotes">
      {quotes.map((quote, i) => (
        <li key={`${quote.message} ${quote.at} ${i}`} data-testid="composer-quote">
          <button type="button" className="olf-quote-go" aria-disabled={gone(quote)} title={quote.text} onClick={() => gone(quote) || onShow(quote)} data-testid="composer-quote-go">
            <DockIcon d={DOCK_ICON.quote} />
            <span className="olf-quote-line">{quote.text}</span>
            {quote.comment ? <b>{quote.comment}</b> : null}
          </button>
          <button type="button" className="olf-x" aria-label={quote.comment ? "Change your comment" : "Add a comment"} title={quote.comment ? "Change your comment" : "Add a comment"} onClick={(event) => onChange(i, event.currentTarget)} data-testid="composer-quote-edit">
            <DockIcon d={DOCK_ICON.pen} />
          </button>
          <button type="button" className="olf-x" aria-label={`Take this quote away: ${quote.text.slice(0, 60)}`} onClick={() => onRemove(i)} data-testid="composer-quote-remove">
            <span aria-hidden>×</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
