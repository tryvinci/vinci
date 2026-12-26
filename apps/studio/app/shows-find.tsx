"use client";

import { useEffect, useRef, useState } from "react";
import { type OlfShow, type ShowRoute, episodeGroups } from "../lib/shows";
import { findEpisodes, seasonShort, seasonTitle } from "../lib/shows-grids";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import "./shows-find.css";

const FIELD = "input, textarea, select, [contenteditable], [role=dialog], [role=menu], dialog";

/**
 * Find episode in the top bar of the director pages, as in the prototype: a list of all episodes by
 * season, and a search by title or code (`S7E04`, `E04`). `/` opens it, but not while the person types.
 * A show with one episode has nothing to find, so it gets no button.
 */
export function FindEpisode({ show, here, onRoute }: { show: OlfShow; /** The open episode, or "". */ here: string; onRoute: (route: ShowRoute) => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const many = show.episodes.length > 1;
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
  return (
    <>
      <button type="button" className="ghost olf-small olf-find-btn" aria-label="Find episode" aria-keyshortcuts="/" title="Find episode (/)" onClick={open} data-testid="find-episode">
        <DockIcon d={DOCK_ICON.zoom} />
        <span className="olf-find-word">Find episode</span>
        <kbd aria-hidden>/</kbd>
      </button>
      <dialog ref={box} className="olf-dialog olf-find" aria-label="Find an episode" onClick={(event) => event.target === event.currentTarget && box.current?.close()} data-testid="find-dialog">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (first) go(first.id); // Enter opens the first match
          }}
        >
          <header>
            <h2>Find an episode</h2>
            <button type="button" className="olf-x" aria-label="Close" onClick={() => box.current?.close()} data-testid="find-close">
              <DockIcon d={DOCK_ICON.close} />
            </button>
          </header>
          <label className="olf-find-field">
            <DockIcon d={DOCK_ICON.zoom} />
            <input ref={field} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={groups.length > 1 || query ? "Title or S1 E02" : "Title or E02"} aria-label="Title or code" data-testid="find-query" />
          </label>
          <p className="muted" role="status" data-testid="find-empty">
            {groups.length ? "" : "No episode matches. Try a title or a code such as E02."}
          </p>
          <div className="olf-find-list">
            {groups.map(({ season, episodes }) => (
              <section key={season?.id || "none"} aria-label={seasonTitle(season)}>
                <h3>{season?.title ? `${seasonShort(season)} · ${season.title}` : seasonTitle(season)}</h3>
                {episodes.map((ep) => (
                  <button key={ep.id} type="button" aria-current={ep.id === here ? "page" : undefined} onClick={() => go(ep.id)} data-testid="find-result" data-episode={ep.id}>
                    <code>{ep.id.toUpperCase()}</code>
                    <span>{ep.title || "Episode"}</span>
                    {ep.id === here ? <small>Here</small> : null}
                  </button>
                ))}
              </section>
            ))}
          </div>
        </form>
      </dialog>
    </>
  );
}
