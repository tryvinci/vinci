"use client";

import { useEffect, useState } from "react";
import {
  type OlfCut,
  type OlfExport,
  type OlfGrade,
  type OlfPlan,
  type OlfPrevis,
  type OlfShow,
  clipAt,
  clipLabel,
  clipStart,
  clockText,
  episodeShots,
  fileUrl,
  hasApprovedTakes,
  price,
  silentClips,
  spendText,
  takeName,
} from "../lib/shows";
import { thing } from "../lib/shows-words";
import { gradeText } from "../lib/shows-grade";
import { message, olf, send } from "./shows-api";
import { GradeLine, GradePanel, useGrading } from "./shows-grade";
import { Confirm, CutPending, Field, OlfOnly, StalePill, usePick } from "./shows-parts";
import { Player, useClock } from "./shows-player";
import { useCutSounds } from "./shows-sounds";

type ClipFields = Record<string, string | number | null>;
export type PrevisKind = "sheet" | "animatic" | "mock";
/** The last preview files, the kind that is made now, and why the last one stopped. */
export type Previs = { result: OlfPrevis | null; busy: string; error: string };

/**
 * Cut and export of a website (Claude Design, screen 4); on a computer an agent changes the film (COREPRODUC-1023): the 16:9 preview and its 9:16 crop, the timeline,
 * the selected clip and the export. The picture and timeline are the one viewer of Shows
 * (`shows-player.tsx`), so nothing renders until Export. Full width: the top bar holds the tabs.
 * "Add music cue" renders a music or SFX cue (price first) and places it at the playhead; the cues
 * play over the preview at their volume.
 */
/** The steps a host's export job reports (`stage`), as the Cut button says them. */
const EXPORT_STEPS: Record<string, string> = {
  starting: "Starting the export",
  loading: "Getting your takes",
  rendering: "Rendering",
  saving: "Saving",
};

/** The Cut button while an export runs: its step and the time since it started ("Rendering… 2:41"). */
export function exportLabel(job: { stage: string; since: number }, now: number): string {
  const secs = Math.max(0, Math.floor((now - job.since) / 1000));
  return `${EXPORT_STEPS[job.stage] || "Exporting"}… ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

/** The words of an export that runs, new each second (`exportLabel`), or "" while none runs. */
export function useExportLabel(job: { stage: string; since: number } | null | undefined): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!job) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [job]);
  return job ? exportLabel(job, now) : "";
}

export function CutView({
  show,
  cut,
  error,
  busy,
  job,
  result,
  onRetry,
  onUseApproved,
  onClip,
  onGrade,
  copying,
  onCopy,
  onExport,
  previs,
  onPrevis,
  onCueAdded,
}: {
  show: OlfShow;
  cut: OlfCut | null;
  /** Why the cut did not load, else "". */
  error: string;
  busy: string;
  /** The running export: its step and start (ms). */
  job?: { stage: string; since: number } | null;
  result: OlfExport | null;
  onRetry: () => void;
  onUseApproved: () => void;
  onClip: (index: number, fields: ClipFields) => Promise<unknown>;
  /** Save one clip's color; "" or why it failed (`useGrading`). */
  onGrade: (index: number, grade: OlfGrade | null) => Promise<string>;
  /** Make a copy of a host's read-only sample, and whether it runs. */
  copying: boolean;
  onCopy?: () => void;
  onExport: (aspects: string[], subtitles: boolean, c2pa: boolean, otio: boolean, sound: boolean) => void;
  /** The last preview files of this episode, and the kind that is made now. */
  previs: Previs;
  onPrevis: (kind: PrevisKind) => void;
  /** A cue was rendered and placed: reload the cut. */
  onCueAdded: (text: string) => void;
}) {
  const [selected, setSelected] = useState(0);
  const [aspects, setAspects] = useState<string[]>(["16:9", "9:16"]);
  const [subtitles, setSubtitles] = useState(true);
  const [adding, setAdding] = useState(false); // the Add music cue form is open
  const [signed, setSigned] = useState(true); // C2PA provenance, when the daemon can sign
  const [otio, setOtio] = useState(false); // also OpenTimelineIO and stems
  const [sound, setSound] = useState(true); // off: no audio stream, the lines are only subtitles
  const running = useExportLabel(job);
  const duration = cut?.duration || 0;
  const clock = useClock(duration);
  const { captions } = useCutSounds(show, cut); // the subtitles at the times that the export gives them
  const time = clock.time;

  // The Audio menu shows a pick while it saves (a hook, so before the returns below).
  const clip = cut?.clips[selected] || cut?.clips[0];
  const audio = usePick(
    clip?.audio,
    (v) => clip && onClip(clip.index, { audio: v === "own" ? null : "separate" }),
    `${show.path} ${cut?.episode} ${clip?.index}`, // a pick shows only on its own clip
  );
  const grading = useGrading(cut, onGrade, (row) => clipLabel(row).shot);
  // After a refused save the clip can have another place: the selection stays on the clip that the panel colors.
  const moved = grading.clip?.index;
  useEffect(() => {
    if (moved !== undefined) setSelected(moved);
  }, [moved]);
  if (!cut) return <CutPending error={error} onRetry={onRetry} />;
  const approvedOff = hasApprovedTakes(show, show.episodes.find((row) => row.id === cut.episode))
    ? ""
    : "Approve a keyframe or a video first.";
  if (!cut.clips.length) {
    return (
      <section className="olf-cut-empty" data-testid="cut-empty">
        <h1>No cut yet</h1>
        <p className="muted">
          The cut lists takes in play order. Start from the approved video of each shot, or its approved keyframe as a
          still.
        </p>
        <button type="button" className="run" disabled={Boolean(busy || approvedOff)} title={approvedOff || undefined} onClick={onUseApproved} data-testid="cut-use-approved">
          {busy === "approved" ? "Building the cut…" : "Use approved takes"}
        </button>
        {approvedOff ? (
          // The reason in words, as the shot page's render hint (COREPRODUC-650 shows-11).
          <p className="muted olf-small-text" data-testid="cut-approved-hint">
            {approvedOff}
          </p>
        ) : null}
        <PrevisFiles show={show} episode={cut.episode} previs={previs} onPrevis={onPrevis} />
      </section>
    );
  }
  const sel = cut.clips[selected] || cut.clips[0];
  const [width, height] = cut.format.resolution.split("x");
  const speech = sel.dialogue_take;
  const away = clipAt(cut, Math.min(time, Math.max(duration - 0.001, 0)))?.clip.index !== sel.index;
  const showClip = () => clock.setTime(clipStart(sel));
  const silent = sound ? silentClips(cut) : []; // with no sound, a missing dialogue take stops nothing
  const commit = (key: "in" | "out", text: string) => {
    const value = Number.parseFloat(text);
    if (Number.isFinite(value) && value >= 0 && value !== sel[key]) onClip(sel.index, { [key]: value });
  };

  return (
    <section className="olf-cut" data-testid="cut-page">
      <div className="olf-cut-main">
        <Player
          show={show}
          cut={grading.cut || cut}
          clock={clock}
          subtitles={subtitles}
          captions={captions}
          selected={sel.index}
          onSelect={(index) => {
            if (index !== sel.index) grading.close(false); // an unsaved color stays with no clip
            setSelected(index);
          }}
          tall
          between={<GradeLine grading={grading} />}
          actions={
            <>
              <button type="button" className="ghost" disabled={Boolean(busy || approvedOff)} title={approvedOff || undefined} onClick={onUseApproved} data-testid="cut-use-approved">
                {busy === "approved" ? "Building the cut…" : "Use approved takes"}
              </button>
              <OlfOnly path="/olf/cue">
                <button type="button" className="ghost" aria-pressed={adding} onClick={() => setAdding(!adding)} data-testid="cut-add-cue">
                  Add music cue
                </button>
              </OlfOnly>
            </>
          }
        />
        {adding ? (
          <AddCue
            path={show.path}
            episode={cut.episode}
            start={time}
            onDone={(text) => {
              setAdding(false);
              onCueAdded(text);
            }}
          />
        ) : null}
      </div>

      <aside className="olf-cut-side">
        <section className="olf-cut-block" data-testid="cut-clip-panel">
          <header>
            <h3>Selected clip</h3>
            {sel.stale ? <StalePill /> : null}
          </header>
          <code className="olf-cut-take">{sel.take}</code>
          <div className="olf-grid2">
            <Field label="In">
              <input
                key={`in-${sel.take}-${sel.in}`}
                className="olf-input"
                type="number"
                min={0}
                step={0.1}
                defaultValue={sel.in}
                onBlur={(event) => commit("in", event.currentTarget.value)}
                onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
                aria-label="In (seconds)"
                data-testid="cut-in"
              />
            </Field>
            <Field label="Out">
              <input
                key={`out-${sel.take}-${sel.out}`}
                className="olf-input"
                type="number"
                min={0}
                step={0.1}
                defaultValue={sel.out}
                onBlur={(event) => commit("out", event.currentTarget.value)}
                onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
                aria-label="Out (seconds)"
                data-testid="cut-out"
              />
            </Field>
          </div>
          <Field label="Transition in">
            <div className="olf-choice">
              {(["cut", "fade"] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={sel.transition === kind}
                  disabled={Boolean(busy) || (kind === "fade" && sel.index === 0)}
                  onClick={() => onClip(sel.index, { transition: kind === "cut" ? null : "fade" })}
                  data-testid={`cut-transition-${kind}`}
                >
                  {kind === "cut" ? "Cut" : "Fade"}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Audio">
            <select className="olf-input" disabled={Boolean(busy)} aria-label="Audio" data-testid="cut-audio" {...audio}>
              <option value="own">The take's own sound</option>
              <option value="separate" disabled={!speech && sel.audio !== "separate"}>
                Separate dialogue take{speech ? ` (${takeName(speech.take)})` : " (none chosen)"}
              </option>
            </select>
          </Field>
          {grading.on ? (
            <Field label="Color and light">
              <button
                type="button"
                className="ghost olf-grade-open"
                aria-expanded={grading.opened}
                aria-disabled={sel.missing}
                aria-label={`Color and light: ${gradeText(sel.grade) || "none"}`}
                title={sel.missing ? "This clip has no file" : undefined}
                onClick={() => {
                  if (sel.missing) return;
                  if (away) showClip();
                  grading.open(sel);
                }}
                data-testid="cut-grade"
              >
                {gradeText(sel.grade) || "None"}
              </button>
            </Field>
          ) : null}
          {grading.opened ? (
            <GradePanel grading={grading} name={`${clipLabel(sel).shot} · clip ${sel.index + 1} of ${cut.clips.length}`} away={away} onShow={showClip} readOnly={show.read_only} copying={copying} onCopy={onCopy} />
          ) : null}
        </section>

        <section className="olf-cut-block" data-testid="cut-export">
          <header>
            <h3>Export</h3>
          </header>
          <label className="olf-check">
            <input
              type="checkbox"
              checked={aspects.includes("16:9")}
              onChange={() => setAspects((rows) => (rows.includes("16:9") ? rows.filter((a) => a !== "16:9") : ["16:9", ...rows]))}
            />
            16:9 · {width}×{height}
          </label>
          <label className="olf-check">
            <input
              type="checkbox"
              checked={aspects.includes("9:16")}
              onChange={() => setAspects((rows) => (rows.includes("9:16") ? rows.filter((a) => a !== "9:16") : [...rows, "9:16"]))}
            />
            9:16 · 1080×1920 for X
          </label>
          <label className="olf-check">
            <input type="checkbox" checked={subtitles} onChange={() => setSubtitles(!subtitles)} />
            Burn-in subtitles
          </label>
          <label className="olf-check" title="Off: the files have no audio stream. The lines are only subtitles, and each names its speaker.">
            <input type="checkbox" checked={sound} onChange={() => setSound(!sound)} data-testid="cut-sound" />
            Sound
          </label>
          <label
            className={`olf-check${cut.c2pa ? "" : " is-off"}`}
            title={cut.c2pa ? "Sign each file with a C2PA manifest of its takes (a local signing key)" : "Install c2pa-python (vinci-olf[c2pa]) to sign exports"}
          >
            <input type="checkbox" checked={!!cut.c2pa && signed} disabled={!cut.c2pa} onChange={() => setSigned(!signed)} data-testid="cut-c2pa" />
            C2PA provenance
          </label>
          <label className="olf-check" title="An OpenTimelineIO file of the cut, and WAV stems: dialogue, music and SFX">
            <input type="checkbox" checked={otio} onChange={() => setOtio(!otio)} data-testid="cut-otio" />
            Also export OTIO and stems
          </label>
          {cut.stale ? (
            <p className="olf-impact is-stale" data-testid="cut-stale">
              {cut.stale === 1 ? "1 clip in this cut is stale" : `${cut.stale} clips in this cut are stale`}. Re-render
              {cut.stale === 1 ? " it" : " them"}, or export as {cut.stale === 1 ? "it is" : "they are"}.
            </p>
          ) : null}
          {cut.missing ? <p className="olf-error">A take in the cut has no file. Re-render it, or take it out of the cut.</p> : null}
          {silent.length ? (
            <p className="olf-error" data-testid="cut-silent">
              {silent.map((clip) => clipLabel(clip).shot).join(", ")}: the audio is separate, but the shot has no chosen
              dialogue take. Render and approve dialogue on the shot page, or use the take's own sound.
            </p>
          ) : null}
          <button
            type="button"
            className="run olf-cut-export"
            disabled={Boolean(busy) || !aspects.length || cut.missing > 0 || silent.length > 0}
            onClick={() => onExport(aspects, subtitles, !!cut.c2pa && signed, otio, sound)}
            data-testid="cut-export-button"
          >
            {busy === "export" ? running || "Exporting…" : `Export ${thing(show)}`}
          </button>
          {busy === "export" ? (
            <p className="muted olf-export-hint" role="status" data-testid="cut-export-hint">
              An export takes a few minutes. You can leave this page; it goes on, and Cut shows the files when it is done.
            </p>
          ) : null}
          {result ? (
            <ul className="olf-export-files" data-testid="cut-export-files">
              {result.files.map((file) => (
                <li key={file}>
                  {/\.(mp4|wav)$/.test(file) ? (
                    <a href={fileUrl(show.path, file)} target="_blank" rel="noreferrer">
                      {file}
                    </a>
                  ) : (
                    <code>{file}</code>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        <PrevisFiles show={show} episode={cut.episode} previs={previs} onPrevis={onPrevis} />
      </aside>
    </section>
  );
}

const PREVIS: { kind: PrevisKind; label: string; busy: string; title: string }[] = [
  { kind: "sheet", label: "E-conte sheet", busy: "Drawing…", title: "A PDF with 5 cuts a page: picture, action, dialogue and time." },
  { kind: "animatic", label: "Animatic", busy: "Making…", title: "One MP4 from the best picture of each shot: video, keyframe, else a drawing of who stands where." },
  { kind: "mock", label: "Mock render", busy: "Rendering…", title: "One MP4 with one look: a drawing of who stands where in each shot, no sound, the lines as subtitles." },
];

/**
 * Files to look at an episode before its shots are rendered, at $0: they come from the shots, not from the
 * cut, so an episode with no cut has them too. A host does not serve them, and shows nothing here.
 */
function PrevisFiles({ show, episode, previs, onPrevis }: { show: OlfShow; episode: string; previs: Previs; onPrevis: (kind: PrevisKind) => void }) {
  const shots = episodeShots(show.episodes.find((row) => row.id === episode)).length;
  return (
    <OlfOnly path="/olf/previs">
      <section className="olf-cut-block olf-previs" data-testid="cut-previs">
        <header>
          <h3>Preview files</h3>
        </header>
        <p className="muted olf-small-text">To see the {thing(show)} before you render it. No model runs: $0.</p>
        <div className="olf-previs-kinds">
          {PREVIS.map((one) => (
            <button key={one.kind} type="button" className="ghost olf-small" disabled={Boolean(previs.busy) || !shots} title={shots ? one.title : `This ${thing(show)} has no shots yet.`} onClick={() => onPrevis(one.kind)} data-testid={`previs-${one.kind}`}>
              {previs.busy === one.kind ? one.busy : one.label}
            </button>
          ))}
        </div>
        {previs.result ? (
          <ul className="olf-export-files" data-testid="previs-files">
            {previs.result.files.map((file) => (
              <li key={file}>
                <a href={fileUrl(show.path, file)} target="_blank" rel="noreferrer">
                  {file}
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </OlfOnly>
  );
}

/**
 * "Add music cue": a music or SFX cue from a description and a length, rendered with the price
 * first (`POST /olf/cue`) and placed at the playhead with a volume and ducking under dialogue.
 */
function AddCue({ path, episode, start, onDone }: { path: string; episode: string; start: number; onDone: (text: string) => void }) {
  const [kind, setKind] = useState<"music" | "sfx">("music");
  const [description, setDescription] = useState("");
  const [seconds, setSeconds] = useState("10");
  const [volume, setVolume] = useState("0.6");
  const [duck, setDuck] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [ask, setAsk] = useState<OlfPlan | null>(null); // a paid cue waits here for Confirm
  const body = { path, episode, kind, description, duration: Number(seconds), start, volume: Number(volume), duck };

  async function go(confirmed?: OlfPlan) {
    setError("");
    try {
      if (!confirmed) {
        setBusy("Checking the price…");
        const plan = await olf<OlfPlan>("/cue", send("POST", { ...body, dry_run: true }));
        if (plan.total || plan.unpriced?.length) {
          setAsk(plan);
          return;
        }
        confirmed = plan;
      }
      setBusy(kind === "music" ? "Composing the music…" : "Making the sound…");
      const out = await olf<OlfPlan & { cue: string }>("/cue", send("POST", { ...body, yes: true, max_total: confirmed.total || 0 }));
      console.info("[shows] cue", { cue: out.cue, takes: out.takes, total: out.total });
      onDone(`Added ${out.cue} at ${clockText(start)} · ${out.plan?.[0]?.model} · ${price(out.total)}`);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy("");
    }
  }

  const top = kind === "music" ? 60 : 30; // the engine's limits (vinci_olf.cues.MAX_SECONDS)
  return (
    <form
      className="olf-cut-block olf-add-cue"
      onSubmit={(event) => {
        event.preventDefault();
        void go();
      }}
      data-testid="cut-cue-form"
    >
      <div className="olf-tabs" role="radiogroup" aria-label="Cue kind">
        {(["music", "sfx"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={kind === k}
            aria-selected={kind === k}
            onClick={() => {
              setKind(k);
              setSeconds(k === "music" ? "10" : "2");
              setVolume(k === "music" ? "0.6" : "1");
              setDuck(k === "music");
            }}
          >
            {k === "music" ? "Music" : "SFX"}
          </button>
        ))}
      </div>
      <input className="olf-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={kind === "music" ? "Slow piano, distant waves" : "An old door creaks open"} aria-label="Cue description" autoFocus />
      <div className="olf-row">
        <label className="olf-field">
          <span className="olf-label">Length (s, up to {top})</span>
          <input className="olf-input" type="number" min={0.5} max={top} step={0.5} value={seconds} onChange={(e) => setSeconds(e.target.value)} aria-label="Cue length" />
        </label>
        <label className="olf-field">
          <span className="olf-label">Volume</span>
          <input className="olf-input" type="number" min={0} max={2} step={0.1} value={volume} onChange={(e) => setVolume(e.target.value)} aria-label="Cue volume" />
        </label>
        <label className="olf-check">
          <input type="checkbox" checked={duck} onChange={(e) => setDuck(e.target.checked)} /> Duck under dialogue
        </label>
      </div>
      {ask ? (
        <Confirm
          text={spendText(ask.total, ask.unpriced, `a ${kind} cue from ${ask.plan?.[0]?.model || "a model"}`)}
          onYes={() => {
            const plan = ask;
            setAsk(null);
            void go(plan);
          }}
          onNo={() => setAsk(null)}
        />
      ) : (
        <button type="submit" className="run" disabled={!description.trim() || !!busy || !(Number(seconds) >= 0.5 && Number(seconds) <= top)} data-testid="cut-cue-add">
          {busy || `Add at ${clockText(start)}`}
        </button>
      )}
      {error ? <p className="olf-error olf-small-text">{error}</p> : null}
    </form>
  );
}
