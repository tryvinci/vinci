"use client";

import { Fragment, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type OlfCut, type OlfShow, type OlfTake, fileUrl, mediaMissing, takeName } from "../lib/shows";
import { type OlfCaption, type OlfSound, plainSounds, soundAt, soundLabel, soundName, soundRows, touchScale, wavePath } from "../lib/shows-sounds";
import { olf, useOlfRoute } from "./shows-api";
import type { Clock } from "./shows-player";

/**
 * The sounds of a cut in the viewer of the director view (COREPRODUC-867): a track below the picture
 * track with one block for each spoken line, clip sound, music cue and effect at its real time and
 * loudness, and the line at the playhead. The director points at a sound as at a spot on the picture:
 * a press cites it at that moment; right-click, a hold or ⋯ also plays only that sound.
 */

const SOUND_EVENT = "vinci-shows-sound";

/**
 * One thing sounds at a time: a viewer, one sound of its track, a voice in a card or below the picture. A dictation counts
 * too: the microphone would hear the others. What starts stops the rest.
 *
 * Args:
 *   on: It sounds now. stop: Ends it.
 */
export function useOneSound(on: boolean, stop: () => void): void {
  const me = useId();
  const end = useRef(stop);
  end.current = stop;
  useEffect(() => {
    const hear = (event: Event) => void ((event as CustomEvent<string>).detail === me || end.current());
    window.addEventListener(SOUND_EVENT, hear);
    return () => window.removeEventListener(SOUND_EVENT, hear);
  }, [me]);
  useEffect(() => {
    if (on) window.dispatchEvent(new CustomEvent(SOUND_EVENT, { detail: me }));
  }, [on, me]);
}

/** Play and Pause of a voice take. `named`: the button also says which one (`Play a1`). Key it by the take. */
export function VoiceButton({ show, take, named = false }: { show: OlfShow; take: OlfTake; named?: boolean }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  useOneSound(playing, () => audio.current?.pause());
  const file = take.file && !mediaMissing(show, take) ? fileUrl(show.path, take.file) : "";
  const verb = playing ? "Pause" : "Play";
  const press = () => {
    const player = audio.current;
    if (!player) return;
    if (!player.paused) return player.pause();
    player.play().catch((err) => console.warn("[shows] the voice did not play", { take: take.id, error: String(err) }));
  };
  return (
    <>
      <audio ref={audio} src={file || undefined} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} data-testid="take-audio" />
      <button type="button" className="ghost olf-small" disabled={!file} aria-label={`${verb} ${takeName(take.id)}`} onClick={press} data-testid="voice-play">
        {named ? `${verb} ${takeName(take.id)}` : verb}
      </button>
    </>
  );
}

/** The sounds of a viewer; `captions` unset: the engine did not say when the subtitles show (`cueAt` shares the clip). */
export type Heard = { sounds: OlfSound[]; captions?: OlfCaption[] };

/**
 * `GET /olf/sounds` for a cut or a take. Null while it loads, after an error, and on a host that does
 * not serve it. A show that opens does not ask: only an open viewer does.
 *
 * Args:
 *   show: The open show.
 *   query: `episode=<id>` or `take=<id>`; "" asks for nothing.
 *   state: What the answer depends on: a change asks again, and the old answer stays until the new one comes.
 *   places: Where the clips are: the answer of other places is no answer.
 */
export function useSounds(show: OlfShow, query: string, state = "", places = ""): Heard | null {
  const served = useOlfRoute("/olf/sounds");
  const url = served && query ? `/sounds?path=${encodeURIComponent(show.path)}&${query}` : "";
  const [got, setGot] = useState<{ url: string; places: string; heard: Heard } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    olf<{ sounds: OlfSound[]; captions: OlfCaption[] }>(url).then(
      ({ sounds, captions }) => live && setGot({ url, places, heard: { sounds, captions } }),
      (err) => console.warn("[shows] the sounds did not load", { query, error: String(err) }),
    );
    return () => void (live = false);
  }, [url, state, places]); // eslint-disable-line react-hooks/exhaustive-deps -- the query is in the url
  return got?.url === url && got.places === places ? got.heard : null;
}

/** The sounds of an episode's cut; until the engine answers, the ones that the cut itself tells. */
export function useCutSounds(show: OlfShow, cut: OlfCut | null): Heard {
  // The color is not in it, and the voice of a clip is: that is no change of the cut's revision.
  const state = cut ? JSON.stringify([cut.revision, cut.audio, cut.clips.map((clip) => [clip.dialogue_take, clip.dialogue])]) : "";
  // Bug fixed before release (COREPRODUC-1022, seen in its video): an approved shot goes in the middle of the film, and for a
  // moment its page had the voices and the subtitle of the next clip.
  const places = cut ? cut.clips.map((clip) => `${clip.shot} ${clip.start} ${clip.length}`).join() : "";
  const heard = useSounds(show, cut?.clips.length ? `episode=${cut.episode}` : "", state, places);
  return useMemo(() => heard || { sounds: cut ? plainSounds(show, cut) : [] }, [heard, show, state]); // eslint-disable-line react-hooks/exhaustive-deps -- `state` is what the cut gives
}

/** What `Player` draws in place of its Dialogue and Music lanes. */
export type Track = { /** Pixels for each second with touch. */ px: number; lanes: ReactNode; /** The words beside play: the sound at the playhead, else `idle`. */ line: (idle: string) => ReactNode };
/** The number of a citation on the sound track, at its second. */
export type SoundNumber = { n: number; at: number; sound: OlfSound };
type Menu = { sound: OlfSound; at: number; x: number; y: number; back: HTMLElement | null };

const keyOf = (sound: OlfSound) => `${sound.kind} ${sound.clip} ${sound.take} ${sound.line} ${sound.time}`;
const HOLD_MS = 500;

/**
 * The sound track of a viewer.
 *
 * Args:
 *   cut, sounds: What the viewer plays.
 *   numbers: The citations of sounds that show now.
 *   onCite: Cites a sound at a second of the cut (`focus`: not a touch); unset when nobody can write here.
 *
 * Returns:
 *   `track` for the player, and `stop`: stops the sound that plays alone (null when none does).
 */
export function useSoundTrack({ show, cut, sounds, clock, numbers, onCite }: { show: OlfShow; cut: OlfCut; sounds: readonly OlfSound[]; clock: Clock; numbers: readonly SoundNumber[]; onCite?: (sound: OlfSound, at: number, focus: boolean) => void }): { track: Track; stop: (() => void) | null } {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [solo, setSolo] = useState<OlfSound | null>(null); // it plays alone now
  const [tab, setTab] = useState(""); // the block with the one Tab stop: the arrows move it
  const audio = useRef<HTMLAudioElement>(null);
  const hold = useRef<{ timer: number; x: number; y: number; held: boolean; touch: boolean }>({ timer: 0, x: 0, y: 0, held: false, touch: false });
  const pct = (seconds: number) => `${(seconds / (cut.duration || 1)) * 100}%`;
  const file = (sound: OlfSound) => (sound.kind === "missing" ? "" : show.takes[sound.take]?.file || "");
  useEffect(() => {
    const player = audio.current;
    if (!solo || !player) return;
    player.currentTime = solo.time; // before the file loads this is where it starts
    player.play().catch((err) => (console.warn("[shows] the sound did not play", { take: solo.take, error: String(err) }), setSolo(null)));
    const timer = window.setInterval(() => (player.currentTime >= solo.end || player.ended) && setSolo(null), 25);
    return () => {
      window.clearInterval(timer);
      player.pause();
    };
  }, [solo]);
  useOneSound(Boolean(solo), () => setSolo(null));
  useEffect(() => () => window.clearTimeout(hold.current.timer), []);
  /** The second of the cut under the pointer, inside the sound; a key press has no place: its start. */
  const moment = (event: MouseEvent<HTMLElement>, sound: OlfSound) => {
    const lane = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!lane?.width || (!event.detail && event.type === "click")) return sound.from;
    return Math.min(Math.max(((event.clientX - lane.left) / lane.width) * cut.duration, sound.from), sound.to);
  };
  /** Go to a second of a sound (paused), and cite it there. */
  const pick = (sound: OlfSound, at: number, focus: boolean) => {
    setSolo(null);
    clock.setPlaying(false);
    clock.setTime(Math.min(at, Math.max(cut.duration - 0.001, 0)));
    if (sound.take) onCite?.(sound, at, focus); // a proposed sound has no file to point at yet
  };
  /** Play only this sound, from its start to its end. */
  const alone = (sound: OlfSound) => {
    clock.setPlaying(false);
    setSolo({ ...sound }); // a copy: the same sound again starts again
    console.info("[shows] one sound plays", { kind: sound.kind, take: sound.take, from: sound.time, to: sound.end });
  };
  const open = (sound: OlfSound, at: number, x: number, y: number, back: HTMLElement | null) => {
    window.clearTimeout(hold.current.timer);
    setMenu({ sound, at, x, y, back });
  };
  const close = useCallback(
    (focus: boolean) => {
      if (focus) menu?.back?.focus({ preventScroll: true });
      setMenu(null);
    },
    [menu],
  );
  const lanes: { name: string; rows: OlfSound[] }[] = [
    { name: "Sounds", rows: sounds.filter((row) => row.kind !== "music" && row.kind !== "sfx") },
    { name: "Music", rows: sounds.filter((row) => row.kind === "music") },
    { name: "Effects", rows: sounds.filter((row) => row.kind === "sfx") },
  ].filter((lane, i) => !i || lane.rows.length);
  const order = lanes.flatMap((lane) => soundRows(lane.rows).flat()); // as the blocks are on the page
  const stop = order.some((row) => keyOf(row) === tab) ? tab : order[0] ? keyOf(order[0]) : "";
  const now = solo || soundAt(sounds, clock.time);
  const block = (sound: OlfSound) => {
    const key = keyOf(sound);
    const on = numbers.filter((one) => keyOf(one.sound) === key);
    const wave = wavePath(sound.peaks);
    const start = (event: PointerEvent<HTMLButtonElement>) => {
      const back = event.currentTarget;
      const { clientX: x, clientY: y } = event;
      const at = moment(event, sound);
      window.clearTimeout(hold.current.timer);
      hold.current = { x, y, held: false, touch: event.pointerType === "touch", timer: 0 };
      // iOS has no `contextmenu` for a hold; where there is one, it comes first and clears this.
      if (event.pointerType === "touch") hold.current.timer = window.setTimeout(() => ((hold.current.held = true), open(sound, at, x, y, back)), HOLD_MS);
    };
    const end = () => window.clearTimeout(hold.current.timer);
    return (
      <Fragment key={key}>
        <button
          type="button"
          className={`olf-sound is-${sound.kind}${sound.stale ? " is-stale" : ""}${solo && keyOf(solo) === key ? " is-alone" : ""}`}
          style={{ left: pct(sound.from), width: pct(sound.to - sound.from) }}
          tabIndex={key === stop ? 0 : -1}
          aria-label={[soundLabel(sound), ...on.map((one) => `citation ${one.n}`)].join(", ")}
          title={`${soundName(sound)}${sound.words ? `: ${sound.words}` : ""}${sound.kind === "missing" ? " (no voice yet)" : sound.take ? "" : " (not made yet)"}`}
          onFocus={() => setTab(key)}
          onPointerDown={start}
          onPointerMove={(event) => Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > 8 && end()}
          onPointerUp={end}
          onPointerCancel={end}
          onContextMenu={(event) => {
            event.preventDefault();
            if (hold.current.held) return; // the hold opened it
            hold.current.held = hold.current.touch;
            const box = event.currentTarget.getBoundingClientRect();
            const typed = !event.clientX && !event.clientY; // the menu key
            open(sound, typed ? sound.from : moment(event, sound), typed ? box.left : event.clientX, typed ? box.bottom : event.clientY, event.currentTarget);
          }}
          onClick={(event) => {
            event.stopPropagation(); // the lane under it seeks
            if (hold.current.held) return void (hold.current.held = false); // the end of a hold
            pick(sound, moment(event, sound), !hold.current.touch || !event.detail);
          }}
          data-testid="sound"
          data-kind={sound.kind}
        >
          {wave ? (
            <svg viewBox={`0 0 ${sound.peaks.length - 1} 2`} preserveAspectRatio="none" aria-hidden>
              <path d={wave} />
            </svg>
          ) : null}
          <span>{sound.clip === null && sound.words ? `${soundName(sound)} · ${sound.words}` : soundName(sound)}</span>
        </button>
        {on.map((one) => (
          <i key={one.n} className="olf-sound-n" style={{ left: `clamp(9px, ${pct(one.at)}, 100% - 9px)` }} aria-hidden data-testid="sound-n">
            {one.n}
          </i>
        ))}
      </Fragment>
    );
  };
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    const at = order.findIndex((row) => keyOf(row) === stop);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: order.length - 1 }[event.key];
    if (next === undefined || !(event.target as HTMLElement).closest(".olf-sound")) return;
    event.preventDefault();
    event.stopPropagation(); // the viewer's arrows move the playhead
    const root = event.currentTarget.closest(".olf-timeline");
    root?.querySelectorAll<HTMLElement>(".olf-sound")[Math.min(Math.max(next, 0), order.length - 1)]?.focus();
  };
  const items = menu ? [
    ...(onCite && menu.sound.take ? [{ words: "Cite this sound", testId: "sound-cite", run: () => pick(menu.sound, menu.at, !hold.current.touch) }] : []),
    solo && keyOf(solo) === keyOf(menu.sound)
      ? { words: "Stop this sound", testId: "sound-stop", run: () => setSolo(null) }
      : { words: "Play this sound", testId: "sound-play", run: () => alone(menu.sound), off: file(menu.sound) ? "" : menu.sound.kind === "missing" ? "No voice yet" : menu.sound.take ? "No file" : "Not made yet" },
  ] : [];
  return {
    stop: solo ? () => setSolo(null) : null,
    track: {
      px: touchScale(cut, sounds),
      lanes: lanes.map((lane) => {
        const rows = soundRows(lane.rows);
        return (rows.length ? rows : [[]]).map((row, i) => (
          <div key={`${lane.name}${i}`} className="olf-lane olf-lane-sound" role="group" aria-label={lane.name} onKeyDown={onKey} data-testid="sound-lane">
            {row.map(block)}
            {rows.length ? null : <span className="olf-lane-note">{cut.clips.length > 1 ? "No sound in this cut" : "No sound in this shot"}</span>}
          </div>
        ));
      }),
      line: (idle) => (
        <div className="olf-sound-line" data-testid="sound-line">
          <p>
            {now ? (
              <>
                <b>{soundName(now)}</b> {now.words}
                {now.kind === "missing" ? <span className="muted"> · no voice yet</span> : now.take ? null : <span className="muted"> · not made yet</span>}
                {solo ? <span className="muted"> · only this sound</span> : null}
              </>
            ) : (
              idle
            )}
          </p>
          <button
            type="button"
            className="olf-x"
            aria-label={now ? `Actions for ${soundName(now)}` : "Actions for the sound at the playhead"}
            aria-haspopup="menu"
            aria-expanded={menu?.back?.dataset.testid === "sound-more"}
            aria-disabled={!now} // not disabled: in a pause that drops the focus to the page
            onClick={(event) => {
              if (!now) return;
              hold.current.touch = (event.nativeEvent as globalThis.PointerEvent).pointerType === "touch";
              const box = event.currentTarget.getBoundingClientRect();
              open(now, Math.min(Math.max(clock.time, now.from), now.to), box.right, box.bottom + 4, event.currentTarget);
            }}
            data-testid="sound-more"
          >
            <span aria-hidden>⋯</span>
          </button>
          {solo ? <audio ref={audio} src={fileUrl(show.path, file(solo))} preload="auto" data-testid="sound-alone" /> : null}
          {menu ? <SoundMenu label={soundLabel(menu.sound)} x={menu.x} y={menu.y} items={items} onClose={close} /> : null}
        </div>
      ),
    },
  };
}

/** The menu of a sound or of the picture, at the press; on the page itself, because the timeline scrolls and cuts off what it holds. */
export function SoundMenu({ label, testId = "sound-menu", x, y, items, onClose }: { label: string; testId?: string; x: number; y: number; items: { words: string; testId: string; run: () => void; off?: string; /** Its key. */ hint?: string }[]; onClose: (focus: boolean) => void }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const [wide, high] = [el.offsetWidth, el.offsetHeight];
    el.style.left = `${Math.max(Math.min(x, window.innerWidth - wide - 8), 8)}px`;
    el.style.top = `${y + high + 8 > window.innerHeight ? Math.max(y - high - 8, 8) : y}px`;
    el.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [x, y]);
  useEffect(() => {
    const away = (event: Event) => void (root.current?.contains(event.target as Node) || onClose(false));
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", away);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", away);
    };
  }, [onClose]);
  return createPortal(
    <div
      className="float-menu olf-sound-menu"
      role="menu"
      aria-label={label}
      ref={root}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation(); // the viewer and the page keep their keys to themselves
        const all = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (event.key === "Escape" || event.key === "Tab") onClose(true);
        else if (step) all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
        else return;
        event.preventDefault();
      }}
      data-testid={testId}
    >
      {items.map(({ words, testId, run, off, hint }) => (
        <button key={testId} type="button" role="menuitem" aria-disabled={Boolean(off)} onClick={() => off || (onClose(true), run())} data-testid={testId}>
          {words}
          {off ? <span className="muted">{off}</span> : hint ? <kbd>{hint}</kbd> : null}
        </button>
      ))}
    </div>,
    document.body,
  );
}

/**
 * Keep the playhead on screen in a timeline that is longer than its box. In playback the timeline
 * follows it, but not while the person moves the timeline (and 1.5 s after); a seek outside the box
 * scrolls just as far as it must. With reduced motion it turns a page at a time.
 *
 * Args:
 *   clock: The viewer's clock.
 *   duration: The length of the cut in seconds.
 */
export function useFollow(clock: Clock, duration: number) {
  const box = useRef<HTMLDivElement>(null);
  const hand = useRef({ set: 0, until: 0, down: false });
  const { time, playing } = clock;
  useEffect(() => {
    const el = box.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    const ruler = el.querySelector<HTMLElement>(".olf-ruler");
    if (!ruler) return;
    const head = ruler.offsetLeft + (time / (duration || 1)) * ruler.offsetWidth;
    const [left, wide] = [el.scrollLeft, el.clientWidth];
    const out = head < left + 8 ? head - 24 : head > left + wide - 8 ? head - wide + 24 : null;
    let to = out;
    if (playing) {
      if (hand.current.down || performance.now() < hand.current.until) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) to = out === null ? null : head - 24;
      else to = left + (head - wide * 0.4 - left) * 0.15; // it glides there, also from far away
    }
    if (to === null) return;
    el.scrollLeft = to;
    hand.current.set = el.scrollLeft;
  }, [time, playing, duration]);
  return {
    ref: box,
    onScroll: () => {
      // A scroll that this hook did not make is the person's.
      if (box.current && Math.abs(box.current.scrollLeft - hand.current.set) > 2) hand.current.until = performance.now() + 1500;
    },
    onTouchStart: () => void (hand.current.down = true),
    onTouchEnd: () => void Object.assign(hand.current, { down: false, until: performance.now() + 1500 }),
    onTouchCancel: () => void Object.assign(hand.current, { down: false, until: performance.now() + 1500 }),
  };
}
