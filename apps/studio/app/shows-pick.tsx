"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fileUrl } from "../lib/shows";
import { type PickRow, findShows, keyWords, onMac, showKeyNumber, threadKey } from "../lib/shows-new-thread";
import { FindDialog } from "./shows-find";
import { usePhone } from "./shows-activity";
import { DOCK_ICON, DockIcon } from "./ui/icons";

/**
 * In which show a new thread starts (COREPRODUC-1021), as the project picker of T3 Code: a search, the open show, New
 * show, and the other shows. One row is always marked: ↑ and ↓ move the mark, Enter takes it. The focus stays in the
 * search field, so the list is a listbox of a combobox. The dialog is there while the page wants it; when it closes,
 * the browser gives the focus back.
 *
 * Args:
 *   rows: The shows (`pickRows`).
 *   onPick: Start in this show, "" for a new show.
 *   onClose: The dialog closed.
 */
export function ShowPicker({ rows, onPick, onClose }: { rows: readonly PickRow[]; onPick: (row: PickRow) => void; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [mark, setMark] = useState(0);
  const pointer = useRef<[number, number] | null>(null); // where the mouse was: a list that moves under it marks nothing
  const phone = usePhone();
  const mac = useMemo(() => onMac(), []);
  const found = useMemo(() => findShows(rows, query), [rows, query]);
  const shows = found.filter((row) => row.path);
  useLayoutEffect(() => {
    const from = document.activeElement as HTMLTextAreaElement | null; // the keys open the picker also while the person types
    const [start, end] = [from?.selectionStart ?? null, from?.selectionEnd ?? null];
    box.current?.showModal();
    field.current?.focus();
    // Bug fixed before release (first occurrence, found by a test): closed with the mouse, Chromium gave this field its focus
    // back without its caret, and no letter came in it.
    return () => {
      if (start !== null && document.activeElement === from) from?.setSelectionRange(start, end);
    };
  }, []);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); // it returns a Promise in new Chromium, which an effect may not
  }, [mark, found]);
  const pick = (row: PickRow | undefined) => {
    if (!row) return;
    console.info("[shows] picked a show for a new thread", { show: row.path || "new", place: found.indexOf(row), searched: Boolean(query) });
    box.current?.close();
    onPick(row);
  };
  // The keys of the rows: Ctrl or Command and 1 to 9, and the shortcut of a new show.
  const press = useRef<(at: number) => void>(() => undefined);
  press.current = (at) => pick(at < 0 ? found.find((row) => !row.path) : shows[at]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const at = showKeyNumber(event, mac);
      const key = threadKey(event, mac);
      if (at < 0 && !key) return;
      event.preventDefault(); // the browser changes its tab with Ctrl and a number
      if (!event.repeat && (at >= 0 || key === "start")) press.current(at);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac]);
  const id = (at: number) => `olf-pick-${at}`;
  return (
    <FindDialog
      box={box}
      field={field}
      title="New thread in"
      label="Pick a show for the new thread"
      className="olf-pick"
      input={{
        value: query,
        onChange: (event) => (setQuery(event.target.value), setMark(0)),
        placeholder: "Search shows",
        "aria-label": "Search shows",
        role: "combobox",
        "aria-expanded": true,
        "aria-controls": "olf-pick-list",
        "aria-autocomplete": "list",
        "aria-activedescendant": id(mark),
        autoComplete: "off",
        spellCheck: false,
        onKeyDown: (event) => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (!step || event.nativeEvent.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
          event.preventDefault(); // the caret stays
          setMark((mark + step + found.length) % found.length);
        },
      }}
      empty={shows.length ? "" : "No show matches."}
      onEnter={() => pick(found[mark])}
      onClose={onClose}
      testId="pick"
    >
      <div
        ref={list}
        id="olf-pick-list"
        className="olf-find-list"
        role="listbox"
        aria-label="Shows"
        onMouseMove={(event) => {
          const [was, now] = [pointer.current, [event.clientX, event.clientY] as [number, number]];
          pointer.current = now;
          const row = (event.target as Element).closest<HTMLElement>("[data-at]");
          if (row && was && (was[0] !== now[0] || was[1] !== now[1])) setMark(Number(row.dataset.at));
        }}
        onMouseDown={(event) => event.preventDefault()} // the focus stays in the search field
      >
        {found.map((row, at) => {
          const key = row.path ? (shows.indexOf(row) < 9 ? keyWords(shows.indexOf(row) + 1, mac, " ") : "") : keyWords("start", mac, " ");
          return (
            <div key={row.path || "new"} id={id(at)} role="option" aria-selected={at === mark} aria-label={[row.title, ...row.facts.split(" · ")].filter(Boolean).join(", ")} data-at={at} onClick={() => pick(row)} data-testid="pick-row" data-show={row.path || "new"}>
              <span className="olf-activity-pic" data-new={row.path ? undefined : "1"} aria-hidden>
                {row.path ? row.still ? <img src={fileUrl(row.path, row.still)} alt="" loading="lazy" decoding="async" onError={(event) => event.currentTarget.remove()} /> : null : <DockIcon d={DOCK_ICON.add} />}
              </span>
              <span className="olf-pick-words">
                <b>{row.title}</b>
                <small>{row.facts}</small>
              </span>
              {key && !phone ? <kbd aria-hidden>{key}</kbd> : null}
            </div>
          );
        })}
      </div>
      {phone ? null : (
        <p className="olf-pick-keys" aria-hidden>
          <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
          <span><kbd>Enter</kbd> Select</span>
          <span><kbd>Esc</kbd> Close</span>
        </p>
      )}
    </FindDialog>
  );
}
