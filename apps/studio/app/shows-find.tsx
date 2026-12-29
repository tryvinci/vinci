"use client";

import { type FormEvent, type InputHTMLAttributes, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type OlfShow, type ShowRoute, episodeGroups } from "../lib/shows";
import { findEpisodes, seasonCode, seasonTitle } from "../lib/shows-grids";
import { filmsOf } from "../lib/shows-films";
import { codeOf, coded, episodeName, level, small, thing } from "../lib/shows-words";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import "./shows-find.css";

const FIELD = "input, textarea, select, [contenteditable], [role=dialog], [role=menu], dialog";

/**
 * The dialog of a search over a list: Find episode, and the picker of New thread (shows-pick.tsx). A press outside
 * and Escape close it, and the browser gives the focus back.
 *
 * Args:
 *   box, field: The dialog and its search field.
 *   input: More attributes of the field.
 *   empty: Said when nothing matches, else "".
 *   onEnter: Enter in the field.
 */
export function FindDialog({ box, field, title, label = title, input, empty, onEnter, onClose, className = "", children, testId }: { box: RefObject<HTMLDialogElement | null>; field: RefObject<HTMLInputElement | null>; title: string; label?: string; input: InputHTMLAttributes<HTMLInputElement>; empty: string; onEnter: () => void; onClose?: () => void; className?: string; children: ReactNode; testId: string }) {
  return (
    <dialog ref={box} className={`olf-dialog olf-find ${className}`} aria-label={label} onClose={onClose} onClick={(event) => event.target === event.currentTarget && box.current?.close()} data-testid={`${testId}-dialog`}>
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onEnter();
        }}
      >
        <header>
          <h2>{title}</h2>
          <button type="button" className="olf-x" aria-label="Close" onClick={() => box.current?.close()} data-testid={`${testId}-close`}>
            <DockIcon d={DOCK_ICON.close} />
          </button>
        </header>
        <label className="olf-find-field">
          <DockIcon d={DOCK_ICON.zoom} />
          <input ref={field} {...input} data-testid={`${testId}-query`} />
        </label>
        <p className="muted" role="status" data-testid={`${testId}-empty`}>
          {empty}
        </p>
        {children}
      </form>
    </dialog>
  );
}

/**
 * Find episode in the top bar of the director pages, as in the prototype: a list of all episodes by
 * season, and a search by title or code (`S7E04`, `E04`). A show with no codes finds by title only. `/` opens it, but not while the person types.
 * A show with one episode has nothing to find, so it gets no button.
 */
export function FindEpisode({ show, here, onRoute }: { show: OlfShow; /** The open episode, or "". */ here: string; onRoute: (route: ShowRoute) => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const many = filmsOf(show).length > 1;
  const open = () => {
    if (box.current?.open) return;
    console.info("[shows] find episode");
    setQuery("");
    box.current?.showModal();
    field.current?.focus(); // showModal() starts at Close, the first control: React sets no autofocus attribute
  };
  useEffect(() => {
    if (!many) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || (event.target as HTMLElement).closest?.(FIELD) || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [many]);
  if (!many) return null;
  const groups = findEpisodes(show, query);
  const go = (episode: string) => {
    box.current?.close();
    onRoute({ view: "direct", episode, at: "" });
  };
  const first = groups[0]?.episodes[0];
  const [codes, one, find] = [coded(show), thing(show), `Find ${small(level(show, "episode").one)}`];
  return (
    <>
      <button type="button" className="ghost olf-small olf-find-btn" aria-label={find} aria-keyshortcuts="/" title={`${find} (/)`} onClick={open} data-testid="find-episode">
        <DockIcon d={DOCK_ICON.zoom} />
        <span className="olf-find-word">{find}</span>
        <kbd aria-hidden>/</kbd>
      </button>
      <FindDialog
        box={box}
        field={field}
        title={`Find ${thing(show, true)}`}
        input={{ value: query, onChange: (event) => setQuery(event.target.value), placeholder: !codes ? "Title" : groups.length > 1 || query ? "Title or S1 E02" : "Title or E02", "aria-label": codes ? "Title or code" : "Title" }}
        empty={groups.length ? "" : `No ${one} matches. Try a title${codes ? " or a code such as E02" : ""}.`}
        onEnter={() => first && go(first.id)} // Enter opens the first match
        testId="find"
      >
        <div className="olf-find-list">
          {groups.map(({ season, episodes }) => (
            <section key={season?.id || "none"} aria-label={seasonTitle(season, show)}>
              {codes || episodeGroups(show).length > 1 ? <h3>{[seasonCode(season, show), seasonTitle(season, show)].filter(Boolean).join(" · ")}</h3> : null}
              {episodes.map((ep) => (
                <button key={ep.id} type="button" aria-current={ep.id === here ? "page" : undefined} onClick={() => go(ep.id)} data-testid="find-result" data-episode={ep.id}>
                  {codes ? <code>{codeOf(ep)}</code> : null}
                  <span>{episodeName(show, ep)}</span>
                  {ep.id === here ? <small>Here</small> : null}
                </button>
              ))}
            </section>
          ))}
        </div>
      </FindDialog>
    </>
  );
}
