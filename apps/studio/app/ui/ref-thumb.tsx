"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "./focus";

/**
 * An added reference picture (Image prompt bar, Library Create, canvas inspector). A click opens it
 * large; its corner × removes it. While `share` is set, it is a file still uploading: its local
 * preview, dimmed, with the percent on it (the top-right status line showed this before, far from
 * the picture; user report 2026-12-02, COREPRODUC-815).
 *
 * Args:
 *   src: The picture's URL (a blob URL while uploading).
 *   className: The place's thumbnail class (size and border).
 *   video: The file is a video: the large view plays it.
 *   removeLabel: The × button's label; no × while uploading.
 *   onRemove: Removes the picture.
 *   share: Upload progress, 0..1; undefined once stored.
 */
export function RefThumb({
  src,
  className,
  video = false,
  removeLabel = "Remove reference",
  onRemove,
  share,
}: {
  src: string;
  className: string;
  video?: boolean;
  removeLabel?: string;
  onRemove?: () => void;
  share?: number;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  // On close, focus goes back to the thumbnail (a mouse click on macOS does not focus a button).
  const close = () => (setOpen(false), opener.current?.focus());
  const media = video ? <video src={src} muted /> : <img src={src} alt="Reference" />;
  if (share !== undefined) {
    const pct = Math.round(share * 100);
    return (
      <div className={className + " pending"} role="status" aria-label={`Uploading, ${pct}%`} title={`Uploading… ${pct}%`}>
        {media}
        <span className="ref-progress">{pct}%</span>
      </div>
    );
  }
  return (
    <div className={className}>
      <button ref={opener} type="button" className="ref-open" aria-label="Open reference" title="Open" onClick={() => setOpen(true)}>
        {media}
      </button>
      {onRemove ? (
        <button type="button" className="ref-remove" onClick={onRemove} title={removeLabel} aria-label={removeLabel}>
          ×
        </button>
      ) : null}
      {open ? <RefView src={src} kind={video ? "video" : "image"} onClose={close} /> : null}
    </div>
  );
}

/** The words of a text file, as they are; never as HTML. */
function TextView({ src, label }: { src: string; label: string }) {
  const [text, setText] = useState("Loading…");
  useEffect(() => {
    let live = true;
    fetch(src)
      .then(async (res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((words) => live && setText(words))
      .catch((err) => {
        console.warn("[ref-view] a text file did not load", { error: String(err) });
        if (live) setText("This file did not load.");
      });
    return () => {
      live = false;
    };
  }, [src]);
  return (
    <pre className="ref-view-text" tabIndex={0} aria-label={label}>
      {text}
    </pre>
  );
}

/**
 * The picture (or a video, a text, or a sound with its controls) large, over the page (a portal: the prompt bar's backdrop-filter would hold a fixed
 * overlay inside it). Focus goes in, Tab stays in, and focus goes back to the thumbnail on close.
 * Keys stop here: Escape closes only this view, and Delete cannot reach the canvas behind it.
 * `onStep`: it is one of several: ← and →, and a button at each side, go to the one before and after, and its name shows.
 */
export function RefView({ src, kind, label = "Reference", onStep, onClose }: { src: string; kind: string; label?: string; onStep?: (by: 1 | -1) => void; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  useDialogFocus(root);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Tab") return; // useDialogFocus keeps it inside
      ev.stopImmediatePropagation();
      if (ev.key === "Escape") onClose();
      if (!onStep || (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight")) return;
      ev.preventDefault(); // else a video seeks too
      onStep(ev.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onStep, onClose]);
  return createPortal(
    // Only a press on the backdrop closes it, not one on the picture or the video controls.
    <div ref={root} className="ref-view" role="dialog" aria-modal="true" aria-label={label} onMouseDown={(ev) => ev.target === ev.currentTarget && onClose()}>
      {kind === "video" ? <video src={src} controls autoPlay muted tabIndex={0} /> : kind === "audio" ? <audio src={src} controls autoPlay tabIndex={0} /> : kind === "text" ? <TextView src={src} label={label} /> : <img src={src} alt={`${label}, large`} />}
      <button type="button" className="ref-view-close" aria-label="Close" onClick={onClose}>
        ×
      </button>
      {onStep ? (
        <>
          <button type="button" className="ref-view-close is-back" aria-label="The one before" onClick={() => onStep(-1)}>
            ‹
          </button>
          <button type="button" className="ref-view-close is-next" aria-label="The next one" onClick={() => onStep(1)}>
            ›
          </button>
          <p className="ref-view-name">{label}</p>
        </>
      ) : null}
    </div>,
    document.body,
  );
}
