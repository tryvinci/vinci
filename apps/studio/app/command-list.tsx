"use client";

import { useEffect, useRef } from "react";
import type { CommandHit } from "../lib/studio-shell";

/** Visible label for a command row kind. The raw `hit.kind` stays for routing and scoring. */
function kindWord(kind: CommandHit["kind"]): string {
  if (kind === "tool") return "Tool";
  if (kind === "asset") return "File";
  if (kind === "project") return "Project";
  return "Model";
}

/**
 * The rows of the search. The marked row stays in sight when the arrow keys move the mark. A list that then moves under
 * a still mouse marks nothing: only a mouse that moves does.
 *
 * Args:
 *   hits: The rows.
 *   at: The marked one.
 *   onMark: Mark another one.
 *   onOpen: Open one.
 */
export function CommandList({ hits, at, onMark, onOpen }: { hits: readonly CommandHit[]; at: number; onMark: (at: number) => void; onOpen: (hit: CommandHit) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const mouse = useRef(""); // where it was
  useEffect(() => {
    list.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" }); // new Chromium returns a Promise, an effect may not
  }, [at]);
  return (
    <div ref={list} className="command-list">
      {hits.map((hit, i) => (
        <button
          key={hit.kind + (hit.flyout || "") + hit.id}
          type="button"
          className={i === at ? "on" : ""}
          onMouseMove={({ clientX, clientY }) => {
            const [was, now] = [mouse.current, `${clientX} ${clientY}`];
            mouse.current = now;
            if (was && was !== now) onMark(i);
          }}
          onClick={() => onOpen(hit)}
        >
          <strong>{hit.title}</strong>
          <span>
            {kindWord(hit.kind)} · {hit.blurb}
          </span>
        </button>
      ))}
      {hits.length === 0 ? <p className="muted">No matches. Try another word.</p> : null}
    </div>
  );
}
