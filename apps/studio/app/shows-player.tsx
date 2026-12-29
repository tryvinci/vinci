"use client";

import { type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import {
  NUDGE,
  type OlfClip,
  type OlfCueRow,
  type OlfCut,
  type OlfDraftCite,
  type OlfShow,
  cardFrame,
  clipAt,
  clipLabel,
  clockText,
  cueAt,
  dialogueLabel,
  fadeAt,
  fileUrl,
  frameClock,
  takeName,
  timelineTicks,
  upcomingVideos,
} from "../lib/shows";
import { stillOf } from "../lib/shows-assets";
import { type OlfCaption, captionAt } from "../lib/shows-sounds";
import { useGradeFilter } from "./shows-grade";
import { type Track, useFollow, useOneSound } from "./shows-sounds";
import { DOCK_ICON, DockIcon } from "./ui/icons";

/**
 * The one viewer of Shows (COREPRODUC-850): the Cut editor and the director view play a cut, and a
 * shot plays as a cut of one clip (`takeCut`). Playback runs in the browser over the take files (a
 * clock that walks the clips), so nothing renders. Each clip keeps its trims and fade; a clip plays
 * its take's own sound, or (`audio: separate`) the shot's chosen dialogue take from the start of the
 * clip, as the export does. Music and SFX cues play at their volume, subtitles follow the voice (`captions`).
 */

/** The playhead: its time, play or pause, and whether a clip on screen still loads (the clock waits). */
export type Clock = {
  time: number;
  setTime: (at: number | ((at: number) => number)) => void;
  playing: boolean;
  setPlaying: (on: boolean) => void;
  loading: boolean;
  stage: RefObject<HTMLDivElement | null>;
  /** Play until this second, then pause there (Play range, a range chip); a pause or a seek clears it. */
  playTo: (stop: number) => void;
};

/**
 * The clock of a viewer: advance while playing; stop at the end of the cut. It waits while a clip on
 * screen loads or seeks, so the picture and the playhead stay together (COREPRODUC-680).
 *
 * Args:
 *   duration: The length of the cut in seconds.
 */
export function useClock(duration: number): Clock {
  const [time, setAt] = useState(0);
  const [playing, setOn] = useState(false);
  const [loading, setLoading] = useState(false);
  const [stop, setStop] = useState<number | null>(null);
  // A pause clears the stop in the same step, so a play that is asked for after it keeps its own stop.
  const setPlaying = (on: boolean) => {
    setOn(on);
    if (!on) setStop(null);
  };
  useOneSound(playing, () => setPlaying(false));
  // A seek clears it too: the play goes on from the new place, not back to the end of a range.
  const setTime: Clock["setTime"] = (at) => {
    setAt(at);
    setStop(null);
  };
  const end = Math.min(stop ?? duration, duration);
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!playing || !duration) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const step = (now - last) / 1000;
      last = now;
      const held = [...(stage.current?.querySelectorAll<HTMLVideoElement>("video.olf-cut-layer") || [])].some(stalled);
      setLoading(held);
      if (!held) setAt((at) => Math.min(at + step, end));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, duration, end]);
  useEffect(() => {
    if (playing && time >= end) {
      setOn(false);
      setStop(null);
    }
  }, [playing, time, end]);
  const playTo = (at: number) => {
    setStop(at);
    setOn(true);
  };
  return { time, setTime, playing, setPlaying, loading, stage, playTo };
}

/** Keys of the viewer stay off form fields, buttons, menus, dialogs and the notes: those keep their own keys. */
export function ownKeys(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement;
  return !target.closest("input, textarea, select, button, a, summary, [contenteditable], [role=dialog], [role=menu], .olf-notes");
}

/** The picture on screen in a viewer, and its size in its own pixels ([0, 0] while it loads). */
export function pictureOf(viewer: HTMLElement | null): { layer?: HTMLElement; size: [number, number] } {
  const layer = [...(viewer?.querySelectorAll<HTMLElement>(".olf-cut-wide .olf-cut-layer") || [])].pop();
  const size: [number, number] = layer instanceof HTMLVideoElement ? [layer.videoWidth, layer.videoHeight] : layer instanceof HTMLImageElement ? [layer.naturalWidth, layer.naturalHeight] : [0, 0];
  return { layer, size };
}

/** Play from the start again after the last frame, as a press of play does. */
function toggle(clock: Clock, duration: number) {
  if (!clock.playing && clock.time >= duration) clock.setTime(0);
  clock.setPlaying(!clock.playing);
}

/**
 * The viewer: the picture (and on the Cut editor its 9:16 crop), one transport row, then the time
 * ruler, the video track and the sound tracks. `Space` plays and pauses; `←` `→` move one frame
 * (`Shift`: one second) while the viewer has the focus, never in a field or on a button. A press on
 * the ruler, or a drag on the video track, scrubs (mouse, touch and pen).
 *
 * Args:
 *   clock: From `useClock(cut.duration)`, so the page around it can read the playhead.
 *   selected: The clip the Cut editor edits; a click on a clip selects it.
 *   tall: Also draw the 9:16 crop (the Cut editor).
 *   actions: More buttons at the end of the transport row.
 *   changed: Seconds to mark on the timeline: where a proposed film is different.
 *   between: A row between the transport and the timeline (the director view's take strip).
 *   recover: A way out for a stale, missing or failed clip (the director view opens the shot).
 *   over: Drawn over the picture, for the take and its second under the playhead (agent marks).
 *   onPin: A press on the paused picture pins a point there, and a drag draws a box (fractions of
 *     the picture from its top left; `focus`: not a touch, so the composer can take the focus without
 *     a phone's keyboard). A press on a picture that plays still only stops it. Unset: a press plays
 *     and pauses.
 *   onSpace: Takes a press of Space (a hold dictates a note). Unset: Space plays and pauses.
 *   captions: When each subtitle shows, as the export has them; unset: `cueAt` shares the clip's time.
 *   sounds: The sound track of the director view (`useSoundTrack`) in place of the Dialogue and Music
 *     lanes. The timeline then is a filmstrip with no labels and a flag with the time on the playhead,
 *     and with touch it is longer than the screen: it moves to the side, and the ruler scrubs.
 *   names: The number of a clip's shot (`07`, on the filmstrip) and its name (`Shot 07 · Mira looks up`, beside play).
 *   onMenu: A right-click, a hold or the menu key on the picture: where, and the point on the picture (null: on the bars).
 *   range: A range on the timeline (Cite a range), in the cut's frames: a band over the ruler and the
 *     video track with two handles. A handle shows its frame (the start, or the last frame).
 */
export function Player({
  show,
  cut,
  clock,
  subtitles = true,
  selected,
  onSelect,
  tall = false,
  actions,
  changed = [],
  between,
  recover,
  over,
  onPin,
  onSpace,
  captions,
  sounds,
  range,
  label,
  names,
  onMenu,
}: {
  show: OlfShow;
  cut: OlfCut;
  clock: Clock;
  subtitles?: boolean;
  selected?: number;
  onSelect?: (index: number) => void;
  tall?: boolean;
  actions?: ReactNode;
  changed?: readonly number[];
  between?: ReactNode;
  recover?: { label: string; run: (clip: OlfClip) => void };
  over?: (take: string, offset: number) => ReactNode;
  onPin?: (mark: Mark, focus: boolean) => void;
  onSpace?: (playing: boolean, toggle: () => void) => void;
  captions?: readonly OlfCaption[];
  sounds?: Track;
  range?: { from: number; to: number; onChange: (from: number, to: number) => void };
  /** The viewer's name for assistive technology (`Viewer · Shot 03`). */
  label?: string;
  names?: (clip: OlfClip) => { n: string; words: string };
  onMenu?: (menu: PictureMenu) => void;
}) {
  const { time, setTime, playing, loading } = clock;
  const duration = cut.duration;
  // At the end the picture stays on the last frame of the cut (the take's file can go on after its Out).
  const at = clipAt(cut, Math.min(time, Math.max(duration - 0.001, 0)));
  const fade = fadeAt(cut, time); // the previews draw it as the export does
  const cue = !subtitles ? "" : captions ? captionAt(captions, time) : cueAt(cut, time);
  const follow = useFollow(clock, duration);
  const rolling = playing && !loading; // while a clip loads, every layer waits with the clock
  const pct = (seconds: number) => `${(seconds / (duration || 1)) * 100}%`;
  const frame = 1 / (cut.format.fps || 24);
  /** Seek to the pointer's place on a track (`track`: the ruler or the video lane). */
  const seek = (event: MouseEvent, track = event.currentTarget as HTMLElement) => {
    const box = track.getBoundingClientRect();
    setTime(Math.min(Math.max(((event.clientX - box.left) / box.width) * duration, 0), duration));
  };
  // Scrub (COREPRODUC-850): the ruler seeks from the press; the video track only after a 4 px drag, so a
  // tap on a clip keeps the clip's own click. `from` is the press's x, or -1 once the drag owns the pointer.
  const scrub = useRef<number | null>(null);
  const pic = useRef<HTMLDivElement>(null);
  const press = (now: boolean) => (event: PointerEvent<HTMLDivElement>) => {
    if (!now && sounds && event.pointerType === "touch") return; // the finger moves the long timeline to the side
    scrub.current = now ? -1 : event.clientX;
    pic.current?.focus({ preventScroll: true }); // the keys (← → Space) go on working after a scrub
    if (!now) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    seek(event);
  };
  const release = () => {
    scrub.current = null;
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const from = scrub.current;
    // No button down: the press ended outside the track (review round 2 of #894: the playhead then followed the mouse).
    if (from !== null && !event.buttons) return release();
    if (from === null || (from >= 0 && Math.abs(event.clientX - from) < 4)) return;
    if (from >= 0) event.currentTarget.setPointerCapture(event.pointerId);
    scrub.current = -1;
    seek(event);
  };
  // The track handlers: a mouse press keeps the focus on the picture (a press on a track would blur it).
  const track = (now: boolean) => ({
    onPointerDown: press(now),
    onPointerMove: drag,
    onPointerUp: release,
    onPointerCancel: release,
    // Only the track's own capture: a clip's implicit touch capture ends on the first move (review round 3 of #894).
    onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => event.target === event.currentTarget && release(),
    onMouseDown: (event: MouseEvent) => event.preventDefault(),
  });
  // The ruler's width, so a tick that would touch the end label drops (`timelineTicks`).
  const ruler = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(Infinity);
  useEffect(() => {
    const node = ruler.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setRoom(node.clientWidth || Infinity));
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  // In the director view a label is beside its mark: the last mark drops when it would touch the end's label, or says the same second.
  const ticks = timelineTicks(duration, room).filter((mark, i, all) => !sounds || !i || i === all.length - 1 || (Math.floor(mark) < Math.floor(all[all.length - 1]) && ((duration - mark) / duration) * room > 90));
  const step = (seconds: number) => {
    clock.setPlaying(false);
    // The end shows the last frame, so one frame back from there starts at that frame, not after it.
    const last = (Math.round(duration / frame) - 1) * frame;
    setTime((now) => Math.min(Math.max((seconds === -frame ? Math.min(now, last) : now) + seconds, 0), duration));
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && drawing.current?.on) {
      stopDrawing(); // the page keeps its own Escape
      event.preventDefault();
      return event.stopPropagation();
    }
    if (!ownKeys(event)) return;
    if (event.key === " ") onSpace ? event.repeat || onSpace(playing, () => toggle(clock, duration)) : toggle(clock, duration);
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") step((event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1 : frame));
    else if (event.key === "Home") setTime(0);
    else if (event.key === "End") setTime(duration);
    else return;
    event.preventDefault();
    event.stopPropagation(); // the grid around the viewer must not move its focus too
  };
  /**
   * The pointer's place on the picture itself (fractions from its top left) and the picture's pixels.
   * Null on the bars around it (`object-fit: contain`), unless `clamp` keeps it on the picture's edge.
   */
  const spot = (event: { clientX: number; clientY: number }, clamp = false) => {
    const { layer, size } = pictureOf(pic.current);
    if (!layer) return null;
    const box = layer.getBoundingClientRect();
    const [wide, high] = size[0] && size[1] ? size : [box.width, box.height];
    const scale = Math.min(box.width / wide, box.height / high);
    const fit = (value: number) => (clamp ? Math.min(Math.max(value, 0), 1) : value);
    const x = fit((event.clientX - box.left - box.width / 2) / (wide * scale) + 0.5);
    const y = fit((event.clientY - box.top - box.height / 2) / (high * scale) + 0.5);
    return Math.min(x, y) >= 0 && Math.max(x, y) <= 1 ? { x, y, size: [wide, high] as [number, number] } : null;
  };
  /** A press on the picture pins a point there; a press on the bars around it pins nothing. */
  const pin = (event: MouseEvent<HTMLDivElement>) => {
    const at = spot(event);
    if (at && onPin) onPin({ kind: "point", x: at.x, y: at.y }, (event.nativeEvent as globalThis.PointerEvent).pointerType !== "touch");
  };
  // A drag of 6 px or more on the paused picture draws a box (live in `drawn`). On touch it must start
  // sideways: a swipe up or down scrolls the page (`touch-action: pan-y`). The click after a drag does nothing.
  const drawing = useRef<{ id: number; x: number; y: number; from: { x: number; y: number }; on: boolean; touch: boolean; box?: Box } | null>(null);
  const [drawn, setDrawn] = useState<Box | null>(null);
  const dragged = useRef(false);
  const hold = useRef({ timer: 0, x: 0, y: 0, held: false, touch: false }); // a hold with touch opens the menu
  useEffect(() => () => window.clearTimeout(hold.current.timer), []);
  const openMenu = (x: number, y: number) => {
    window.clearTimeout(hold.current.timer);
    stopDrawing();
    dragged.current = false;
    const at = spot({ clientX: x, clientY: y });
    onMenu?.({ x, y, mark: at && { kind: "point", x: at.x, y: at.y }, back: pic.current, touch: hold.current.touch });
  };
  const stopDrawing = () => {
    if (drawing.current?.on) {
      console.info("[shows] box drawing cancelled");
      dragged.current = true; // the click of its release pins nothing
    }
    drawing.current = null;
    setDrawn(null);
  };
  const draw = {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      dragged.current = false;
      window.clearTimeout(hold.current.timer);
      const { clientX: x, clientY: y } = event;
      hold.current = { x, y, held: false, touch: event.pointerType === "touch", timer: 0 };
      // iOS has no `contextmenu` for a hold; where there is one, it comes first and clears this (as a sound's block).
      if (onMenu && event.pointerType === "touch") hold.current.timer = window.setTimeout(() => ((hold.current.held = true), openMenu(x, y)), HOLD_MS);
      if (event.defaultPrevented || !onPin || playing || event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
      const from = spot(event);
      if (!from) return;
      drawing.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from, on: false, touch: event.pointerType !== "mouse" };
      if (event.pointerType !== "mouse") return;
      event.preventDefault(); // no text selection; the keys stay on the viewer
      pic.current?.focus({ preventScroll: true });
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      if (Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > 8) window.clearTimeout(hold.current.timer);
      const now = drawing.current;
      if (!now || now.id !== event.pointerId) return;
      const [dx, dy] = [event.clientX - now.x, event.clientY - now.y];
      if (!now.on) {
        if (Math.hypot(dx, dy) < 6) return;
        if (now.touch && Math.abs(dy) > Math.abs(dx)) return void (drawing.current = null); // the page scrolls
        now.on = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      const to = spot(event, true);
      if (!to) return stopDrawing();
      now.box = { x: Math.min(now.from.x, to.x), y: Math.min(now.from.y, to.y), w: Math.abs(to.x - now.from.x), h: Math.abs(to.y - now.from.y), size: to.size };
      setDrawn(now.box);
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
      window.clearTimeout(hold.current.timer);
      const now = drawing.current;
      if (!now || now.id !== event.pointerId) return;
      drawing.current = null;
      setDrawn(null);
      if (!now.on || !now.box || !onPin) return;
      dragged.current = true;
      const { x, y, w, h } = now.box;
      // A box under 1 % of the picture on a side is a point, at the press.
      onPin(w < 0.01 || h < 0.01 ? { kind: "point", ...now.from } : { kind: "box", x, y, w, h }, !now.touch);
    },
    onPointerCancel: () => (window.clearTimeout(hold.current.timer), stopDrawing()),
    onContextMenu: (event: MouseEvent<HTMLDivElement>) => {
      if (!onMenu) return;
      event.preventDefault();
      if (hold.current.held) return; // the hold opened it
      hold.current.held = hold.current.touch;
      const box = event.currentTarget.getBoundingClientRect();
      const typed = event.button !== 2 && !hold.current.touch; // the menu key: the middle of the picture
      openMenu(typed ? box.left + box.width / 2 : event.clientX, typed ? box.top + box.height / 2 : event.clientY);
    },
  };
  const here = at?.clip;
  const [muted, setMuted] = useState(quiet);
  const name = here && names ? names(here).words : "";
  const frameNo = Math.min(Math.floor(time / frame + 1e-6), Math.max(Math.round(duration / frame) - 1, 0)) + 1;
  return (
    <div className="olf-player" onKeyDown={onKey} data-testid="player">
      <div className={tall ? "olf-cut-previews" : "olf-cut-previews is-one"} data-frame={cardFrame(show, show.episodes.find((one) => one.id === cut.episode))} ref={clock.stage}>
        {/* Only the wide preview plays the take's own sound, so it is heard once. A click plays or pauses (or pins a point: `onPin`). */}
        <div className="olf-player-pic" ref={pic} tabIndex={0} role="group" aria-label={label || "Viewer"} data-viewer="1"
          {...draw}
          onClick={(event) => (hold.current.held ? void (hold.current.held = false) : dragged.current ? void (dragged.current = false) : onPin && !playing ? pin(event) : toggle(clock, duration))}
          data-testid="player-picture"
        >
          <Preview show={show} at={at} fade={fade} playing={rolling} still={!playing} cue={cue} sound={!muted} onRefused={time < 0.5 ? () => clock.setPlaying(false) : undefined} className="olf-cut-wide" testId="cut-preview" />
          {over && at && !(fade && playing) && !at.clip.missing ? over(at.clip.take, at.offset) : null}
          {drawn ? (
            <div className="olf-marks" data-testid="draw-box">
              <div style={{ aspectRatio: `${drawn.size[0]} / ${drawn.size[1]}`, width: `min(100cqw, 100cqh * ${drawn.size[0] / drawn.size[1]})` }}>
                <span className="olf-draw" style={{ left: `${drawn.x * 100}%`, top: `${drawn.y * 100}%`, width: `${drawn.w * 100}%`, height: `${drawn.h * 100}%` }} />
              </div>
            </div>
          ) : null}
          {recover && here && (here.stale || here.missing) ? (
            <span className="olf-player-flag" data-testid="player-flag">
              <span className={`olf-pill${here.missing ? " status-rejected" : " is-stale"}`}>{here.missing ? "missing media" : "stale"}</span>
              <button type="button" className="olf-chip-btn" onClick={(event) => (event.stopPropagation(), recover.run(here))} data-testid="player-recover">
                {recover.label}
              </button>
            </span>
          ) : null}
        </div>
        {tall ? <Preview show={show} at={at} fade={fade} playing={rolling} still={!playing} cue={cue} className="olf-cut-tall" testId="cut-preview-tall" /> : null}
        <DialogueSound show={show} at={at} playing={rolling} muted={muted} />
        {cut.audio.map((row) => (
          <CueSound key={row.index} show={show} row={row} time={time} playing={rolling} muted={muted} />
        ))}
        {/* The next clips load before the playhead reaches them; their clip then plays at once. */}
        {upcomingVideos(cut, time).map((file) => (
          <video key={file} ref={stopOnLeave} src={fileUrl(show.path, file)} preload="auto" muted hidden aria-hidden data-testid="cut-preload" />
        ))}
      </div>
      <div className="olf-cut-transport">
        <button type="button" className="olf-play" aria-label={playing ? "Pause" : "Play"} onClick={() => toggle(clock, duration)} data-testid="cut-play">
          {playing ? "❚❚" : "▶"}
        </button>
        {sounds?.line(name)}
        {/* Visible frame steps: the same as ← → for touch and pointer (COREPRODUC-850). */}
        <button type="button" className="olf-x olf-frame-step" aria-label="Previous frame (−1f)" onClick={() => step(-frame)} data-testid="player-back">
          −1f
        </button>
        <button type="button" className="olf-x olf-frame-step" aria-label="Next frame (+1f)" onClick={() => step(frame)} data-testid="player-forward">
          +1f
        </button>
        {/* The director view has the time on the playhead's flag. Paused, the frame number shows each frame step (the clock only counts tenths); the end is the last frame. */}
        {sounds ? null : (
          <code data-testid="cut-time" data-time={time.toFixed(3)}>
            {clockText(time)} / {clockText(duration)}
          </code>
        )}
        {playing || sounds ? null : (
          <code className="muted olf-small-text" data-testid="cut-frame">
            frame {frameNo}
          </code>
        )}
        {playing && loading ? (
          <span className="muted olf-small-text" data-testid="cut-loading">
            Loading the clip…
          </span>
        ) : null}
        <span className="olf-grow" />
        {actions}
        {sounds ? (
          <button type="button" className="olf-x olf-volume" aria-label={muted ? "Sound on" : "Sound off"} title={muted ? "Sound on" : "Sound off"} onClick={() => setMuted((quiet = !muted))} data-testid="player-mute">
            <DockIcon d={muted ? DOCK_ICON.muted : DOCK_ICON.volume} />
          </button>
        ) : null}
      </div>
      <div
        className={`olf-timeline${sounds ? " is-long" : ""}`}
        {...(sounds ? { ...follow, style: { "--olf-seconds": duration, "--olf-touch-px": sounds.px } as CSSProperties } : {})}
        data-testid="cut-timeline"
      >
        {sounds ? null : <span className="olf-track-label" />}
        {/* The empty click: Chrome moves a touch near the edge to an element that listens for one, here the clip below. */}
        <div className="olf-ruler" ref={ruler} onClick={() => undefined} {...track(true)} data-testid="cut-ruler">
          {ticks.map((mark) => (
            <span key={mark} style={{ left: pct(mark) }}>
              {sounds ? frameClock(mark, 1).slice(0, 5) : clockText(mark).replace(/\.0$/, "")}
            </span>
          ))}
        </div>
        {sounds ? null : <span className="olf-track-label">Video</span>}
        <div className="olf-lane olf-lane-video" onClick={seek} {...track(false)}>
          {cut.clips.map((clip) => {
            const words = clipLabel(clip);
            const on = selected === undefined ? clip === here : clip.index === selected;
            const named = names?.(clip);
            const still = named && !clip.missing ? stillOf(show, clip.shot, clip.take) : ""; // the filmstrip
            return (
              <button
                key={clip.index}
                type="button"
                className={`olf-clip${on ? " on" : ""}${clip.stale ? " is-stale" : ""}${clip.missing ? " is-missing" : ""}`}
                style={{ left: pct(clip.start), width: pct(clip.length), backgroundImage: still ? `url("${still}")` : undefined }}
                title={`${named?.words || words.shot} · ${words.take} · ${clip.length.toFixed(1)} s`}
                aria-label={`${named?.words || words.shot} · ${words.take}, at ${clockText(clip.start)}`}
                onClick={(event) => {
                  event.stopPropagation();
                  // The review viewer (no clip to select) goes to the pressed moment (a key press: the clip's start); the editor opens the clip at its start.
                  if (!onSelect && event.detail) return seek(event, event.currentTarget.parentElement || undefined);
                  onSelect?.(clip.index);
                  setTime(clip.start);
                }}
                data-testid="cut-clip"
                data-shot={clip.shot}
              >
                <code>{named?.n || words.shot}</code>
                {named && !clip.missing && !clip.stale ? null : <span>{words.take}</span>}
              </button>
            );
          })}
        </div>
        {sounds ? sounds.lanes : (
          <>
            <span className="olf-track-label">Dialogue</span>
            <div className="olf-lane">
              {/* A separate dialogue take starts with its clip; its block is as long as the speech. */}
              {cut.clips
                .filter((clip) => clip.audio === "separate")
                .map((clip) => (
                  <span
                    key={clip.index}
                    className={`olf-cue-block${clip.dialogue_take?.file ? "" : " is-missing"}${clip.dialogue_take?.stale ? " is-stale" : ""}`}
                    style={{ left: pct(clip.start), width: pct(Math.min(clip.dialogue_take?.length || clip.length, clip.length)) }}
                    title={clip.dialogue_take ? `${names?.(clip)?.words || clipLabel(clip).shot} · ${takeName(clip.dialogue_take.take)} · ${clip.dialogue_take.length.toFixed(1)} s` : ""}
                    data-testid="cut-dialogue"
                  >
                    {dialogueLabel(show, clip)}
                  </span>
                ))}
              {cut.clips.some((clip) => clip.audio === "separate") ? null : (
                // The Cut editor (it selects clips) says where to choose it; the review viewer cannot.
                <span className="olf-lane-note">{onSelect ? "No separate dialogue in this cut. Choose it for a clip under Audio." : "No separate dialogue"}</span>
              )}
            </div>
            <span className="olf-track-label">Music · SFX</span>
            <div className="olf-lane">
              {cut.audio.length ? (
                cut.audio.map((row) => (
                  <span
                    key={row.index}
                    className={`olf-cue-block is-music${row.missing ? " is-missing" : ""}${row.stale ? " is-stale" : ""}`}
                    style={{ left: pct(row.start), width: pct(Math.min(row.length || 1, Math.max(duration - row.start, 0.5))) }}
                    title={`${row.label} · ${takeName(row.take)} · ${row.length.toFixed(1)} s from ${clockText(row.start)} · volume ${row.volume}${row.duck ? " · ducked under dialogue" : ""}`}
                    data-testid="cut-cue"
                  >
                    {row.label} · {takeName(row.take)} · vol {row.volume}
                    {row.duck ? " · ducked" : ""}
                    {row.stale ? " · stale" : ""}
                  </span>
                ))
              ) : (
                <span className="olf-lane-note">No music cues yet</span>
              )}
            </div>
          </>
        )}
        {range ? <RangeBand range={range} duration={duration} fps={cut.format.fps || 24} clock={clock} /> : null}
        <div className="olf-playhead-lane" aria-hidden>
          {changed.map((at) => (
            <span key={at} className="olf-change" style={{ left: pct(at) }} data-testid="film-change" />
          ))}
          <span className="olf-playhead" style={{ left: pct(time) }} />
          {sounds ? (
            // It stays inside the timeline: at the start it is right of the line, at the end left of it.
            <span className="olf-flag" style={{ left: pct(time), transform: `translateX(-${(time / (duration || 1)) * 100}%)` }} data-testid="cut-time" data-time={time.toFixed(3)} data-frame={frameNo}>
              {frameClock(time, cut.format.fps || 24)}
            </span>
          ) : null}
        </div>
      </div>
      {between}
    </div>
  );
}

/** A director's mark from the picture: a point, or a box (fractions of the picture from its top left). */
type Mark = NonNullable<OlfDraftCite["mark"]>;
/** A press for the menu of the picture: its place on the page, the point on the picture, and where the focus goes back to. */
export type PictureMenu = { x: number; y: number; mark: Mark | null; back: HTMLElement | null; touch: boolean };
const HOLD_MS = 500;
let quiet = false; // the sound is off, also in the next viewer
/** A box while it is drawn, with the picture's pixels for its shape. */
type Box = { x: number; y: number; w: number; h: number; size: [number, number] };

/**
 * A range on the timeline: a band over the video track, and a handle at each end. A
 * handle is a slider (← → one frame, `Shift` one second, Home and End its limits) and takes a drag of
 * a mouse, a touch or a pen; the handles never cross, and values are whole frames. The picture shows
 * the frame of the handle that moves: the first frame, or the last one.
 */
function RangeBand({ range, duration, fps, clock }: { range: NonNullable<Parameters<typeof Player>[0]["range"]>; duration: number; fps: number; clock: Clock }) {
  const frames = Math.max(Math.round(duration * fps), 1);
  const band = useRef<HTMLDivElement>(null);
  useEffect(() => void band.current?.scrollIntoView({ block: "nearest" }), []); // on a phone the handles can open below the screen (void: it can return a promise)
  const pct = (frame: number) => `${(frame / frames) * 100}%`;
  /** Move one handle (0: the start, 1: the end) to a frame, inside its limits. */
  const move = (side: number, frame: number) => {
    const [from, to] = side ? [range.from, Math.min(Math.max(frame, range.from + 1), frames)] : [Math.min(Math.max(frame, 0), range.to - 1), range.to];
    clock.setPlaying(false);
    clock.setTime((side ? to - 1 : from) / fps);
    if (from !== range.from || to !== range.to) range.onChange(from, to);
  };
  return (
    <div className="olf-range" ref={band} data-testid="range-band">
      <span className="olf-range-fill" style={{ left: pct(range.from), width: pct(range.to - range.from) }} />
      {[0, 1].map((side) => {
        const value = side ? range.to : range.from;
        const [min, max] = side ? [range.from + 1, frames] : [0, range.to - 1];
        const second = Math.round(fps);
        return (
          <span
            key={side}
            role="slider"
            tabIndex={0}
            className="olf-range-handle"
            style={{ left: pct(value) }}
            aria-label={side ? "End of the range" : "Start of the range"}
            aria-orientation="horizontal"
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={value}
            aria-valuetext={clockText(value / fps)}
            onKeyDown={(event) => {
              const steps: Record<string, number> = { ArrowLeft: value - (event.shiftKey ? second : 1), ArrowRight: value + (event.shiftKey ? second : 1), Home: min, End: max };
              if (!(event.key in steps)) return;
              event.preventDefault();
              event.stopPropagation(); // the viewer's own arrows move the playhead
              move(side, steps[event.key]);
            }}
            onPointerDown={(event) => {
              event.preventDefault(); // no text selection, and no scroll on touch
              event.currentTarget.setPointerCapture(event.pointerId);
              event.currentTarget.focus({ preventScroll: true });
            }}
            onPointerMove={(event) => {
              const box = band.current?.getBoundingClientRect();
              if (!box || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
              move(side, Math.round(((event.clientX - box.left) / box.width) * frames));
            }}
            data-testid={side ? "range-end" : "range-start"}
          />
        );
      })}
    </div>
  );
}

/**
 * The separate dialogue of the clip under the playhead, on the clock: it starts with its clip
 * (as in the export) and stops at its end.
 */
function DialogueSound({ show, at, playing, muted }: { show: OlfShow; at: { clip: OlfClip; offset: number } | null; playing: boolean; muted: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  const take = at?.clip.audio === "separate" ? at.clip.dialogue_take : null;
  useEffect(() => {
    const audio = ref.current;
    if (!audio || !at || !take) return;
    const offset = at.offset - at.clip.in; // seconds since the clip started
    const live = playing && offset < take.length;
    if (Math.abs(audio.currentTime - offset) > 0.3 && offset < take.length) audio.currentTime = offset;
    if (live && audio.paused) void audio.play().catch(() => undefined);
    if (!live && !audio.paused) audio.pause();
  });
  return take?.file ? (
    <audio key={take.take} ref={ref} src={fileUrl(show.path, take.file)} preload="auto" muted={muted} data-testid="cut-dialogue-audio" />
  ) : null;
}

/** A music or SFX cue on the clock: it plays from its start for its length, at its volume. */
function CueSound({ show, row, time, playing, muted }: { show: OlfShow; row: OlfCueRow; time: number; playing: boolean; muted: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    const offset = time - row.start;
    const live = playing && offset >= 0 && offset < row.length;
    audio.volume = Math.min(Math.max(row.volume, 0), 1); // the browser caps volume at 1
    if (live && Math.abs(audio.currentTime - offset) > 0.3) audio.currentTime = offset;
    if (live && audio.paused) void audio.play().catch(() => undefined);
    if (!live && !audio.paused) audio.pause();
  });
  return row.file ? <audio ref={ref} src={fileUrl(show.path, row.file)} preload="auto" muted={muted} data-testid="cut-cue-audio" /> : null;
}

type At = { clip: OlfClip; offset: number };

/** A video on screen that cannot play on yet (loading or seeking). A failed or ended one does not hold the clock. */
function stalled(video: HTMLVideoElement): boolean {
  return !video.error && !video.ended && (video.seeking || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA);
}

/**
 * Seek a layer to its second in the take when it drifted, never past the end of its file: a clip's
 * Out can be longer than the file, and a seek past the end would repeat (CodeRabbit on #660).
 *
 * Bug fixed (first occurrence, 2026-12-22 build of the agent marks, 0 user reports, COREPRODUC-886): a
 * paused viewer also allowed 0.3 s of drift, so a frame step or a short scrub moved the playhead and
 * not the picture. Also, Chromium cuts a seek to whole microseconds, so a seek to the start of a frame
 * showed the frame before it (40 % of the paused positions): `NUDGE` goes just past that start.
 */
function follow(video: HTMLVideoElement, offset: number, still: boolean) {
  const target = Math.min(offset + NUDGE, video.duration || Infinity);
  if (Math.abs(video.currentTime - target) > (still ? NUDGE / 2 : 0.3)) video.currentTime = target;
}

/**
 * One preview: the clip under the playhead (video, or a keyframe still) with the subtitle line.
 * In a fade, the clip that fades in covers the clip before it, more each frame (as in export).
 */
function Preview({
  show,
  at,
  fade,
  playing,
  still,
  cue,
  sound = false,
  onRefused,
  className,
  testId,
}: {
  show: OlfShow;
  at: At | null;
  fade: { from: At; to: At; mix: number } | null;
  playing: boolean;
  /** Paused by the person (not a clip that loads): the picture is the exact frame. */
  still: boolean;
  cue: string;
  /** Play the take's own sound (only when the clip does not play separate dialogue). */
  sound?: boolean;
  /** The browser lets no film with sound start before a press on its page (Safari can): the viewer waits for one. */
  onRefused?: () => void;
  className: string;
  testId: string;
}) {
  return (
    <div className={className} data-testid={testId} data-fade={fade ? fade.mix.toFixed(2) : undefined}>
      {fade ? (
        <>
          <Layer show={show} at={fade.from} playing={playing} still={still} sound={false} />
          <Layer show={show} at={fade.to} playing={playing} still={still} sound={sound} opacity={fade.mix} />
        </>
      ) : (
        <Layer show={show} at={at} playing={playing} still={still} sound={sound} onRefused={onRefused} />
      )}
      {cue ? <span className="olf-cue">{cue}</span> : null}
    </div>
  );
}

/**
 * A ref for a `<video>`: its download stops when it leaves the page. The browser went on with it until
 * it cleaned its memory, and it opens at most six connections: after a fast scrub the clips it crossed
 * held them, and the picture waited (COREPRODUC-921).
 */
export function stopOnLeave(video: HTMLVideoElement | null) {
  if (!video) return;
  return () => {
    // Later, and only when it is gone: React's strict mode calls this once for a video that stays.
    setTimeout(() => {
      if (video.isConnected) return;
      video.removeAttribute("src");
      video.load();
    });
  };
}

/**
 * One clip in a preview, kept on the clock: seek when it drifts, play and pause with the transport.
 * A file that fails to load says so and offers Try again (it loads the file once more). A file the
 * engine reports missing is never asked for: the placeholder says so, and the flag offers the way out.
 * A clip with a color grade gets its filter (each clip of a fade its own); the black bars stay black.
 */
function Layer({ show, at, playing, still, sound, opacity, onRefused }: { show: OlfShow; at: At | null; playing: boolean; still: boolean; sound: boolean; opacity?: number; onRefused?: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(""); // the file that did not load
  const [tries, setTries] = useState(0);
  const source = `${at?.clip.take}:${tries}`;
  useEffect(() => stopOnLeave(ref.current), [source]);
  useEffect(() => {
    const video = ref.current;
    if (!video || !at) return;
    // Seek once the file's index is in (onLoadedMetadata seeks first), and not over a running seek.
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA && !video.seeking) follow(video, at.offset, still);
    // An ended file (shorter than its clip) keeps its last frame: play() started it again from its first one.
    if (playing && video.paused && !video.ended) void video.play().catch((error) => error?.name === "NotAllowedError" && onRefused?.());
    if (!playing && !video.paused) video.pause();
  });
  const clip = at?.clip;
  const { filter, defs } = useGradeFilter(clip?.matrix);
  const style = { opacity, filter };
  if (clip?.missing) return <span className="olf-cut-ph" data-testid="player-missing">No file for {takeName(clip.take)}</span>;
  if (clip?.file && failed === clip.file) {
    return (
      <span className="olf-cut-ph" data-testid="player-failed">
        <span>Could not load {takeName(clip.take)}</span>
        <button type="button" className="olf-chip-btn" onClick={(event) => (event.stopPropagation(), setFailed(""), setTries((n) => n + 1))} data-testid="player-retry">
          Try again
        </button>
      </span>
    );
  }
  const onError = () => {
    if (!clip?.file) return;
    console.warn("[shows] a clip did not load", { take: clip.take, file: clip.file });
    setFailed(clip.file);
  };
  if (clip?.file && clip.kind === "video") {
    return (
      <>
        {defs}
        <video
          key={source}
          ref={ref}
          className="olf-cut-layer"
          style={style}
          src={fileUrl(show.path, clip.file)}
          muted={!sound || clip.audio === "separate"}
          playsInline
          preload="auto"
          onError={onError}
          onLoadedMetadata={(event) => {
            event.currentTarget.currentTime = (at?.offset || 0) + NUDGE;
          }}
          onSeeked={(event) => {
            // The playhead moved while the seek ran (a click on the timeline): go there now.
            if (at) follow(event.currentTarget, at.offset, still);
          }}
        />
      </>
    );
  }
  if (clip?.file) {
    return (
      <>
        {defs}
        <img key={tries} className="olf-cut-layer" style={style} src={fileUrl(show.path, clip.file)} alt="" onError={onError} />
      </>
    );
  }
  return <span className="olf-cut-ph">{clip ? `No file for ${clip.take}` : "No clip"}</span>;
}
