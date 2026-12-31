import { type RefObject, useEffect, useRef } from "react";
import { pastedFile } from "../../lib/upload";

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
export const TEXT_FIELD = "input, textarea, select, [contenteditable='true']";
// An open dialog or menu (Search, presets) keeps the paste; the view behind it does not take it.
export const OPEN_LAYER = '[role="dialog"], [role="menu"]';

/**
 * Focus `el` after a wait (a save, notes that load), but not when the person went on to a field, an open menu
 * or a dialog in the meantime. Bug fixed (first seen 2026-12-26, no report from a person, COREPRODUC-973):
 * the ⋯ menu closed, and typed words went to the page.
 *
 * Args:
 *   el: What takes the focus.
 *   options: As for `HTMLElement.focus`.
 */
export function focusLate(el: HTMLElement | null | undefined, options?: FocusOptions) {
  if (!document.activeElement?.closest(`${TEXT_FIELD}, ${OPEN_LAYER}`)) el?.focus(options);
}

/**
 * Escape closes the open chip menu inside `root` and puts focus back on its chip (the element with
 * `aria-expanded="true"`). Bug fixed (first occurrence, 2026-11-13 production crawl, COREPRODUC-642):
 * Escape left the model list open on Image and Video.
 *
 * Args:
 *   root: The bar or panel that holds the chips and their menus.
 *   close: Closes the open menu.
 */
export function useMenuEscape(root: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      const chip = root.current?.querySelector<HTMLElement>('button[aria-expanded="true"]');
      if (!chip) return;
      close();
      chip.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [root, close]);
}

/**
 * Give a clicked button the focus in Safari and the Mac app, as Chrome does. WebKit leaves the focus
 * on the page, so Escape missed an open drawer, and code that moves the focus on from the pressed
 * button did nothing. Bug fixed (first occurrence, 2026-12-24, the v0.3.0 check in WebKit,
 * COREPRODUC-950). A press that keeps the focus elsewhere (`mousedown` cancelled) is left alone.
 */
export function useButtonFocus() {
  useEffect(() => {
    if (!("GestureEvent" in window)) return; // WebKit only
    let pressed: HTMLElement | null = null;
    const onDown = (ev: MouseEvent) => {
      pressed = ev.defaultPrevented ? null : (ev.target as Element).closest<HTMLElement>("button, summary");
      if (pressed && pressed === document.activeElement) ev.preventDefault(); // it keeps the focus: a second press on Delete must not disarm it
    };
    const onClick = () => {
      if (pressed && !pressed.contains(document.activeElement)) pressed.focus({ preventScroll: true });
      pressed = null;
    };
    document.addEventListener("mousedown", onDown); // after the page's own handlers
    document.addEventListener("click", onClick, true); // before them
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
}

/**
 * `html[data-keys]` while the person works with the keyboard: the viewer of a shot takes the focus when its
 * page opens (so ← → and Space work), and its frame must show only for a person who uses the keys.
 */
export function useKeyboardMark() {
  useEffect(() => {
    const root = document.documentElement;
    const onKey = (ev: KeyboardEvent) => {
      if (!(ev.metaKey || ev.ctrlKey || ev.altKey) && !(ev.target as Element).closest?.(TEXT_FIELD)) root.dataset.keys = "1";
    };
    const onPointer = () => void delete root.dataset.keys;
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
}

/**
 * Keep keyboard focus in a dialog while it is open: focus its first control, wrap Tab at both ends,
 * and on close give focus back to what had it when focus would fall to the page. Bug fixed (first
 * occurrence, 2026-11-13 production crawl, COREPRODUC-642): Tab left the Video presets panel for the
 * fields behind it.
 *
 * Args:
 *   root: The dialog element (mounted while the dialog is open).
 */
export function useDialogFocus(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const back = document.activeElement as HTMLElement | null;
    const items = () => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => !x.hasAttribute("disabled"));
    if (!el.contains(document.activeElement)) items()[0]?.focus();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Tab") return;
      const list = items();
      if (!list.length) return;
      const [first, last] = [list[0], list[list.length - 1]];
      const at = document.activeElement;
      if (!el.contains(at) || (ev.shiftKey && at === first) || (!ev.shiftKey && at === last)) {
        ev.preventDefault();
        (ev.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && back?.isConnected) back.focus();
    };
  }, [root]);
}

/**
 * ⌘V / Ctrl+V with a file on the clipboard gives the file to `onFile` (COREPRODUC-809: Saheel pastes
 * WhatsApp photos, 18 Nov 2026 demo). A text paste into a field stays a text paste (see `pastedFile`),
 * and an open dialog or menu keeps the paste.
 *
 * Args:
 *   onFile: Takes the pasted file; null while the view takes no paste.
 *   only: The MIME prefix the view takes ("image/"); "" takes an image, a video or an audio file.
 */
export function usePasteFile(onFile: ((file: File) => void) | null, only = "") {
  const take = useRef(onFile);
  take.current = onFile; // each render's handler, so it sees current state
  useEffect(() => {
    const onPaste = (ev: ClipboardEvent) => {
      const handler = ev.defaultPrevented || document.querySelector(OPEN_LAYER) ? null : take.current; // one taker per paste
      const el = ev.target instanceof Element ? ev.target : null;
      const file = handler ? pastedFile(ev.clipboardData, Boolean(el?.closest(TEXT_FIELD)), only) : null;
      if (!handler || !file) return;
      ev.preventDefault();
      console.info("[studio] paste", { name: file.name, type: file.type, bytes: file.size });
      handler(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [only]);
}
