"use client";

import { type ClipboardEvent, type DragEvent, useRef, useState } from "react";
import { assetMediaSrc } from "../lib/asset-urls";
import { type OlfFile, fileUrl } from "../lib/shows";
import { sizeText, tooLarge } from "../lib/upload";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { RefView } from "./ui/ref-thumb";

/** The files that a note takes (as `vinci_olf.attachments`, which reads the type from the bytes). */
export const NOTE_ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.webm,.mp3,.wav,.m4a,.txt,.md,.fountain";
export const MAX_FILES = 6; // per note, as in vinci_olf.attachments

/** Why a note does not take this file, or "": its ending, and the upload limit that the server states. */
export function fileRefused(file: File): string {
  const type = /\.\w+$/.exec(file.name)?.[0].toLowerCase() || "none";
  if (!NOTE_ACCEPT.split(",").includes(type)) return `${file.name} is not a file that a note takes: use PNG, JPEG, WebP, GIF, MP4, MOV, WebM, MP3, WAV, M4A, TXT, MD or Fountain.`;
  return tooLarge(file.name, file.size, "upload");
}

/** The files in a paste, or none: then the browser pastes the text. Text wins (a Word copy also has a picture of it), except when it is only the names of the files (a copy in Finder). */
export function filesIn(data: DataTransfer): File[] {
  const files = [...data.files];
  const lines = data.getData("text/plain").split(/[\r\n]+/).filter((line) => line.trim());
  return lines.every((line) => files.some((file) => file.name === line.trim())) ? files : [];
}

/** The handlers of a place that takes files: dropped or pasted anywhere on it. `onFiles` unset: it takes none. */
export function useFileDrop(onFiles?: (files: File[]) => void) {
  const [dragged, setDragged] = useState(false); // files are over the place
  return {
    "data-dragged": dragged || undefined,
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!onFiles || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault(); // take the drop: the browser would open the file in place of the page
      setDragged(true);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => void (event.currentTarget.contains(event.relatedTarget as Node | null) || setDragged(false)),
    onDrop: (event: DragEvent<HTMLElement>) => {
      setDragged(false);
      if (!onFiles || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      onFiles([...event.dataTransfer.files]);
    },
    onPaste: (event: ClipboardEvent<HTMLElement>) => {
      const files = onFiles ? filesIn(event.clipboardData) : [];
      if (!files.length) return;
      event.preventDefault();
      onFiles?.(files);
    },
  };
}

/**
 * The files of a note as chips, in the composer and in its message: a small picture (or a sign for a
 * video and a sound), the name and the size. A press opens the file over the page.
 *
 * Args:
 *   path: The show folder.
 *   files: The files; one that the show lost (`file` is "") says so and does not open.
 *   uploads: Files still on their way (the composer).
 *   onRemove: Takes a file or an upload off the note (the composer).
 */
export function FileChips({ path, files, uploads = [], onRemove }: { path: string; files: readonly OlfFile[]; uploads?: readonly { id: string; name: string }[]; onRemove?: (id: string) => void }) {
  const [open, setOpen] = useState<OlfFile | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  if (!files.length && !uploads.length) return null;
  const src = (one: OlfFile) => (one.file ? fileUrl(path, one.file) : assetMediaSrc(one.id.replace("asset/", "")));
  const remove = (one: { id: string; name: string }) =>
    onRemove ? (
      <button type="button" className="olf-x" aria-label={`Remove ${one.name}`} onClick={() => onRemove(one.id)} data-testid="file-remove">
        <span aria-hidden>×</span>
      </button>
    ) : null;
  return (
    <>
      <ul className="olf-files" aria-label="Files">
        {files.map((one) => {
          const gone = one.file === "";
          const kind = one.type.split("/")[0];
          return (
            <li key={one.id} className="olf-file" data-kind={kind} data-testid="note-file">
              <button
                type="button"
                className="olf-file-open"
                aria-label={`${gone ? "Gone from the show" : "Open"}: ${one.name}`}
                aria-disabled={gone}
                title={one.name}
                onClick={(event) => {
                  if (gone) return;
                  opener.current = event.currentTarget;
                  setOpen(one);
                }}
                data-testid="file-open"
              >
                <span className="olf-file-pic">{kind === "image" && !gone ? <img src={src(one)} alt="" /> : <DockIcon d={kind === "audio" ? DOCK_ICON.sound : kind === "video" ? DOCK_ICON.play : kind === "text" ? DOCK_ICON.text : DOCK_ICON.reference} />}</span>
                <span className="olf-file-name">{one.name}</span>
                <span className="olf-file-size">{gone ? "Gone" : sizeText(one.size)}</span>
              </button>
              {remove(one)}
            </li>
          );
        })}
        {uploads.map((one) => (
          <li key={one.id} className="olf-file" data-testid="file-upload">
            <span className="olf-file-open" role="status">
              <span className="olf-turn-dot" aria-hidden />
              <span className="olf-file-name">{one.name}</span>
              <span className="olf-file-size">Uploading…</span>
            </span>
            {remove(one)}
          </li>
        ))}
      </ul>
      {open ? <RefView src={src(open)} kind={open.type.split("/")[0]} label={open.name} onClose={() => (setOpen(null), opener.current?.focus())} /> : null}
    </>
  );
}
