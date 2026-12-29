"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { type OlfClip, type OlfCut, type OlfEpisode, type OlfShow, andList, clockText, episodeShots, fileUrl, silentClips } from "../lib/shows";
import { episodeCall, homeOf, isMovie, placed } from "../lib/shows-words";
import { agoText } from "../lib/shows-activity";
import { plainShots, shotNumber } from "../lib/shows-assets";
import { AddDialog } from "./shows-add";
import { type Previs, type PrevisKind, useExportLabel } from "./shows-cut";
import { useSounds } from "./shows-sounds";
import "./shows-export.css";

/** What each file of an export is, by the end of its name (`exported` in vinci_olf/export.py); each other video is the film. */
const KINDS: [string, string][] = [
  [".srt", "Subtitles"],
  [".otio", "Timeline"],
  ["-dialogue.wav", "Dialogue"],
  ["-music.wav", "Music"],
  ["-sfx.wav", "Sound effects"],
];

/** The preview files, at $0: they come from the shots, not from the film, so an episode with no film has them too. */
const PREVIEWS: { kind: PrevisKind; label: string; what: string }[] = [
  { kind: "sheet", label: "E-conte sheet", what: "PDF: picture, action, dialogue and time" },
  { kind: "animatic", label: "Animatic", what: "MP4: the best picture of each shot" },
  { kind: "mock", label: "Mock render", what: "MP4: drawings of who stands where" },
];

/** When a file was made, in words: `just now`, `5m ago`, `Nov 2`. */
const made = (at: string) => agoText(at).replace(/^now$/, "just now").replace(/^\d.*/, "$& ago");

const shotsOf = (clips: OlfClip[]) => [...new Set(clips.map((clip) => clip.shot))];

/**
 * Export of the film (COREPRODUC-1022): what to make, how far it is, and the files, each with a way to save it. It opens
 * from the page of the full cut and from ⋯ of the show, and costs nothing. What stops an export is said before the
 * press, with the way to each shot.
 *
 * Args:
 *   cut: The saved cut of the episode; null while it loads.
 *   job: The export that runs, or null.
 *   files: The files of the export that this page followed, for a host, which does not name them in the cut.
 *   error: Why the last export stopped, else "".
 *   onShot: Opens the page of a shot.
 *   previs, onPrevis: The last preview file of this visit, and what makes one (COREPRODUC-1023: they were in the Cut editor).
 */
export function ExportDialog({
  open,
  show,
  episode,
  cut,
  job,
  files = [],
  error,
  onExport,
  onShot,
  previs,
  onPrevis,
  onClose,
}: {
  open: boolean;
  show: OlfShow;
  episode: OlfEpisode;
  cut: OlfCut | null;
  job: { stage: string; since: number } | null;
  files?: string[];
  error: string;
  onExport: (aspects: string[], subtitles: boolean, c2pa: boolean, otio: boolean, sound: boolean) => void;
  onShot: (id: string) => void;
  previs: Previs;
  onPrevis: (kind: PrevisKind) => void;
  onClose: () => void;
}) {
  const [film, setFilm] = useState(true);
  const [tall, setTall] = useState(false);
  const [subtitles, setSubtitles] = useState(true);
  const [sound, setSound] = useState(true);
  const [otio, setOtio] = useState(false);
  const [signed, setSigned] = useState(true);
  const label = useExportLabel(job);
  const [ready, setReady] = useState(false); // the export of this visit is done
  const ran = useRef(false);
  useEffect(() => {
    if (!job && !ran.current) return;
    ran.current = Boolean(job);
    setReady(!job && !error);
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps -- an error comes with the end of its job
  const heard = useSounds(show, open && cut?.clips.length ? `episode=${cut.episode}` : "", String(cut?.revision));
  const [previews, setPreviews] = useState<Record<string, string>>({}); // the files of this visit, by the end of their name
  useEffect(() => {
    for (const file of previs.result?.files || []) setPreviews((old) => ({ ...old, [file.replace(/^.*-(\w+)\.\w+$/, "$1")]: file }));
  }, [previs.result]);
  if (!cut) return null;
  const shots = episodeShots(episode).length;
  const early = (
    <div className="olf-export-previews" data-testid="export-previews">
      <ul className="olf-export-list" aria-label="Preview files">
        {PREVIEWS.map(({ kind, label, what }) => (
          <li key={kind}>
            <span>
              <b>{label}</b>
              <small>{what}</small>
            </span>
            {previews[kind] && previs.busy !== kind ? (
              <a className="ghost olf-small" href={fileUrl(show.path, previews[kind])} target="_blank" rel="noreferrer" aria-label={`Open: ${label}`} data-testid={`previs-open-${kind}`}>
                Open
              </a>
            ) : null}
            <button type="button" className="ghost olf-small" aria-disabled={Boolean(previs.busy) || !shots} onClick={() => previs.busy || !shots || onPrevis(kind)} aria-label={`${previews[kind] ? "Make again" : "Make"}: ${label}`} data-testid={`previs-${kind}`}>
              {previs.busy === kind ? "Making…" : previews[kind] ? "Make again" : "Make"}
            </button>
          </li>
        ))}
      </ul>
      <p className="olf-error" role="alert" data-testid="previs-error">
        {previs.error}
      </p>
    </div>
  );
  if (!cut.clips.length)
    return (
      <AddDialog open={open} title="Export film" onClose={onClose} testId="export-dialog">
        <div className="olf-export">
          <p data-testid="export-none">No film yet. {shots ? "Approve a shot, and it goes in the film." : "Add a shot first."}</p>
          {shots ? early : null}
        </div>
      </AddDialog>
    );
  const ids = episodeShots(episode);
  const [width, height] = cut.format.resolution.split("x").map(Number);
  const wide = width > height; // a tall film needs no tall copy
  const lost = shotsOf(cut.clips.filter((clip) => clip.missing));
  const mute = sound ? shotsOf(silentClips(cut)) : [];
  const cues = sound ? cut.audio.filter((row) => row.missing).map((row) => `“${row.label}”`) : [];
  // A line that nobody says: no voice take, and no sound in the video of its shot. It does not stop the export.
  const has = (clip: OlfClip, kind: string) => heard?.sounds.some((row) => row.kind === kind && row.clip === clip.index);
  const unsaid = sound ? shotsOf(cut.clips.filter((clip) => clip.audio === "own" && has(clip, "missing") && !has(clip, "clip"))) : [];
  const old = shotsOf(cut.clips.filter((clip) => clip.stale && !clip.missing));
  const off = Boolean(job || lost.length || mute.length || cues.length || !(film || (tall && wide)));
  const rows = cut.exports || files.map((file) => ({ file, at: "", old: false }));
  const fresh = !job && Boolean(rows.length) && !rows[0].old; // the film of now is here: the next step is to save it
  /** The name of a saved copy: `Lamp Oil E01.mp4`, `Lamp Oil E01 tall copy.mp4`. */
  const named = (file: string, kind: string) =>
    [show.title, show.episodes.length > 1 ? (isMovie(show) ? homeOf(show, episode.id) : episodeCall(show, episode.id)) : "", kind === "Film" ? "" : kind.toLowerCase()].filter(Boolean).join(" ").replace(/ · /g, " ").replace(/[\\/:*?"<>|]/g, "-") + file.slice(file.lastIndexOf("."));
  const names = (shots: string[]) =>
    shots.map((id, n) => (
      <Fragment key={id}>
        {n ? (n === shots.length - 1 ? " and " : ", ") : ""}
        <button type="button" className="olf-link" onClick={() => onShot(id)} data-testid="export-shot">
          {shotNumber(ids, id)}
        </button>
      </Fragment>
    ));
  const box = (words: string, on: boolean, set: (on: boolean) => void, testId: string, small = "") => (
    <label className="olf-check">
      <input type="checkbox" checked={on} onChange={() => set(!on)} data-testid={testId} />
      <span>
        {words}
        {small ? <small>{small}</small> : null}
      </span>
    </label>
  );
  return (
    <AddDialog open={open} title="Export film" onClose={onClose} testId="export-dialog">
      <form
        className="olf-export"
        onSubmit={(event) => {
          event.preventDefault();
          if (!off) onExport([...(film ? ["16:9"] : []), ...(tall && wide ? ["9:16"] : [])], subtitles, Boolean(cut.c2pa) && signed, otio, sound);
        }}
      >
        <p className="muted olf-small-text">
          {placed(homeOf(show, episode.id), `${cut.clips.length} ${cut.clips.length === 1 ? "clip" : "clips"} · ${clockText(cut.duration)}`)}
        </p>
        <fieldset disabled={Boolean(job)}>
          {box("Film", film, setFilm, "export-film", `${width} × ${height}`)}
          {wide ? box("Tall copy", tall, setTall, "export-tall", "1080 × 1920, the middle of the picture") : null}
          {box("Subtitles in the picture", subtitles, setSubtitles, "export-subtitles")}
          {box("Sound", sound, setSound, "export-sound")}
          <details className="olf-details">
            <summary>More</summary>
            {box("Timeline and sound files", otio, setOtio, "export-otio", "OTIO and WAV, for an editor")}
            {cut.c2pa ? box("Signed record of its takes", signed, setSigned, "export-c2pa", "C2PA") : null}
            {early}
          </details>
        </fieldset>
        {lost.length ? (
          <p className="olf-error" data-testid="export-lost">
            {names(lost)} {lost.length === 1 ? "has" : "have"} no file. Render {lost.length === 1 ? "it" : "them"} again first.
          </p>
        ) : null}
        {mute.length ? (
          <p className="olf-error" data-testid="export-mute">
            {names(mute)} {mute.length === 1 ? "has" : "have"} no voice to play. Render {mute.length === 1 ? "it" : "them"}, or turn Sound off.
          </p>
        ) : null}
        {cues.length ? (
          <p className="olf-error" data-testid="export-cues">
            {andList(cues)} {cues.length === 1 ? "has" : "have"} no file. Ask for {cues.length === 1 ? "it" : "them"} again in a note, or turn Sound off.
          </p>
        ) : null}
        {unsaid.length ? (
          <p className="olf-warn" data-testid="export-unsaid">
            {names(unsaid)} {unsaid.length === 1 ? "has a line" : "have lines"} with no voice yet. {subtitles ? "Only the subtitles have the words." : "Nobody says the words."}
          </p>
        ) : null}
        {old.length ? (
          <p className="olf-warn" data-testid="export-stale">
            {names(old)} {old.length === 1 ? "is" : "are"} out of date. The film plays {old.length === 1 ? "it as it is" : "them as they are"}.
          </p>
        ) : null}
        <footer>
          <p className="olf-error" role="alert">
            {job ? "" : plainShots(ids, error)}
          </p>
          <button type="submit" className={fresh ? "ghost" : "run"} aria-disabled={off} data-testid="export-run">
            {label || (fresh ? "Export again" : "Export film")}
          </button>
        </footer>
      </form>
      <p className="muted olf-small-text" role="status" data-testid="export-status">
        {job ? "You can close this window. The film goes on, and its file is here when it is done." : ready && fresh ? "The film is ready." : ""}
      </p>
      {rows.length ? (
        <ul className="olf-export-list" aria-label="Files of the last export" data-testid="export-files">
          {rows.map(({ file, at, old: before }, n) => {
            const kind = KINDS.find(([end]) => file.endsWith(end))?.[1] || (wide && file.endsWith("-9x16.mp4") ? "Tall copy" : file.endsWith(".mp4") ? "Film" : file);
            return (
              <li key={file}>
                <span>
                  <b>{kind}</b>
                  <small>{[at && made(at), before && "before the last change of the film"].filter(Boolean).join(" · ")}</small>
                </span>
                {/\.(mp4|wav)$/.test(file) ? (
                  <a className="ghost olf-small" href={fileUrl(show.path, file)} target="_blank" rel="noreferrer" aria-label={`Play: ${kind}`}>
                    Play
                  </a>
                ) : null}
                <a className={`${fresh && !n ? "run" : "ghost"} olf-small`} href={fileUrl(show.path, file)} download={named(file, kind)} aria-label={`Save: ${kind}`} data-testid="export-save">
                  Save
                </a>
              </li>
            );
          })}
        </ul>
      ) : null}
    </AddDialog>
  );
}
