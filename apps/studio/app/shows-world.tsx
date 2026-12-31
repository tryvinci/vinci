"use client";

import { Fragment, type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type OlfNote, type OlfShow, type OlfThread, type ShowRoute, episodeOf, fileUrl, findEntry, looseErrors, noteSpan, shotTitle, takeCut } from "../lib/shows";
import { stillOf } from "../lib/shows-assets";
import { SIDES, VOICE, WORLD, type WorldPicture, type WorldPoint, type WorldRow, bare, changedPhrases, drawnLook, isMany, lookPictures, otherLook, phrases, plural, pointWords, shotCall, shotTag, shotWorld, threadEntry, trailBack, voiceTake, worldFacts, worldGroups, worldRoute, worldRows, worldTally, worldThreads } from "../lib/shows-world";
import { useFileDrop } from "./shows-files";
import { GridCard } from "./shows-grids";
import { copyPrompt } from "./shows-no-agent";
import { LookBack } from "./shows-recast-proposal";
import { BackButton, PanelHead, PanelButtons, ReviewPage, Split, type Stage, StageBar, useStage } from "./shows-review";
import { useOneSound, useSounds } from "./shows-sounds";
import { type MainTalk, TalkHead } from "./shows-thread-page";
import { ComposerBox, type Composer, More, ThreadPanel, type Threads, threadStand, useDraft } from "./shows-threads";
import { useOnScreen } from "./shows-view";
import { useVoice } from "./shows-voice";
import { type Draw, DrawButton, type Drawing, useDraw } from "./shows-world-draw";
import { CopyRepair, type Fix, FixButtons, PICTURES, isPicture, offerPicture, useFix } from "./shows-world-fix";
import { VoiceChoice, VoiceQuestion } from "./shows-world-voice";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import "./shows-world.css";

/**
 * World (COREPRODUC-1024): the people, places, things and the look of a show as one grid of equal cards, and a page for
 * each with its picture, its words, its voice and its shots. The talk is beside it: the person says what must be
 * different, and the agent changes it. Nothing here is a form.
 */

type DirectRoute = Extract<ShowRoute, { view: "direct" }>;

/** What World keeps while the person is on another page of the same show. */
const kept = { path: "", find: null as string | null, open: new Set<string>() };

/**
 * Change the page with a move: the picture of the card grows into the picture of the entry, and back.
 *
 * Args:
 *   run: Changes the route.
 *   from, to: The entry whose card has the picture before the change, or after it; "" for the page of the entry.
 */
function grow(run: () => void, from: string, to: string) {
  if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return run();
  const mark = (id: string) => {
    const el = document.querySelector<HTMLElement>(id ? `.w-card[data-id="${CSS.escape(id)}"] .olf-gcard-still` : ".w-frame");
    if (el) el.style.viewTransitionName = "w-pic";
    return el;
  };
  const old = mark(from);
  let next: HTMLElement | null = null;
  const move = document.startViewTransition(() => {
    flushSync(run);
    if (old) old.style.viewTransitionName = "";
    next = mark(to);
  });
  move.ready.catch(() => undefined); // a quick second change skips this one
  void move.finished.catch(() => undefined).then(() => next && (next.style.viewTransitionName = ""));
}

/** ← → go to the card before and after, ↑ ↓ to the nearest one above and below, also in the next group. */
function cardFocus(event: KeyboardEvent<HTMLElement>) {
  if (!/^Arrow/.test(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
  const cards = [...event.currentTarget.querySelectorAll<HTMLElement>(".olf-gcard")];
  const here = cards.indexOf(document.activeElement as HTMLElement);
  if (here < 0) return;
  let to: HTMLElement | undefined = event.key === "ArrowRight" ? cards[here + 1] : event.key === "ArrowLeft" ? cards[here - 1] : undefined;
  if (/Up|Down/.test(event.key)) {
    const [a, way] = [cards[here].getBoundingClientRect(), event.key === "ArrowDown" ? 1 : -1];
    const far = (box: DOMRect) => Math.abs(box.top - a.top) * 1e4 + Math.abs(box.left - a.left);
    to = cards.map((el) => ({ el, box: el.getBoundingClientRect() })).filter(({ box }) => (box.top - a.top) * way > 20).sort((p, q) => far(p.box) - far(q.box))[0]?.el;
  }
  event.preventDefault();
  to?.focus();
}

const HOLD_MS = 480;

/** What is wrong with an entry, in one short sentence; "" when all is well. */
const wrongWords = (row: WorldRow): string => (!row.fault ? "" : row.fault.kind === "file" ? `Vinci cannot read ${row.name}` : row.gone ? `The picture of ${row.name} is gone` : `One picture of ${row.name} is gone`);

/** One card: the picture, or the idea in words, and what it is. A right-click, a hold or its button puts it in the note. */
function WorldCard({ row, drawing, onOpen, onTalk }: { row: WorldRow; drawing: boolean; onOpen: () => void; onTalk?: () => void }) {
  const press = useRef({ timer: 0, x: 0, y: 0, held: false });
  const picture = row.gone ? undefined : row.pictures[0];
  const facts = drawing ? "Drawing" : worldFacts(row);
  const hold = () => {
    window.clearTimeout(press.current.timer);
    if (press.current.held) return;
    press.current.held = true; // the click at the end of the hold opens nothing
    onTalk?.();
  };
  return (
    <div
      className="w-card"
      data-id={row.id}
      onContextMenu={(event) => {
        if (!onTalk) return;
        event.preventDefault();
        if ((event.nativeEvent as globalThis.PointerEvent).pointerType === "touch") hold(); // Android says it so
        else onTalk();
      }}
      onPointerDown={(event: PointerEvent) => {
        window.clearTimeout(press.current.timer);
        press.current = { timer: event.pointerType === "touch" && onTalk ? window.setTimeout(hold, HOLD_MS) : 0, x: event.clientX, y: event.clientY, held: false };
      }}
      onPointerMove={(event) => void (Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 8 && window.clearTimeout(press.current.timer))}
      onPointerUp={() => window.clearTimeout(press.current.timer)}
      onPointerCancel={() => window.clearTimeout(press.current.timer)}
      onClickCapture={(event) => {
        if (!press.current.held) return;
        press.current.held = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <GridCard
        className={`${picture ? "" : "is-ph"}${picture?.views ? " w-four" : ""}`}
        name={row.name}
        facts={drawing || row.fault ? <span className={drawing ? "w-live" : "w-wrong"}>{facts}</span> : facts}
        still={picture ? { src: picture.src } : null}
        over={row.palette.length ? <span className="w-palette" aria-hidden>{row.palette.map((color, i) => <i key={i} style={{ background: color }} />)}</span> : null}
        placeholder={<span>{wrongWords(row) || row.words || row.name}</span>}
        steps={[]}
        dot={drawing ? "work" : row.fault ? "wrong" : ""}
        label={`${row.name}, ${facts}`}
        onOpen={onOpen}
        testId="world-card"
        data={{ entry: row.id }}
      />
      {onTalk ? (
        <button type="button" className="olf-x w-mention" aria-label={`Talk about ${row.name}`} title={`Talk about ${row.name}`} onClick={onTalk} data-testid="world-mention">
          <DockIcon d={DOCK_ICON.say} />
        </button>
      ) : null}
    </div>
  );
}

/** A real line of the character in the film: a press plays it, and a press on its words puts the voice in the note. */
function VoiceLine({ show, row, onTalk }: { show: OlfShow; row: WorldRow; onTalk?: (part: string) => void }) {
  const take = row.kind === "Character" ? voiceTake(show, row.id, [...row.shots, ...row.heard]) : undefined;
  const heard = useSounds(show, take ? `take=${take.id}` : "");
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [done, setDone] = useState(0); // the part of the line that was heard, 0 to 1
  const stop = () => audio.current?.pause();
  useOneSound(playing, stop);
  const sound = heard?.sounds.find((one) => one.kind === "voice" && one.speaker === row.id);
  const shot = take?.id.slice(0, take.id.lastIndexOf("/")) || "";
  const words = sound?.words || show.shots[shot]?.dialogue?.find((line) => line.speaker === row.id)?.line;
  const [from, to] = [sound?.time || 0, sound?.end || 0];
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const el = audio.current;
      if (!el) return;
      const end = to || el.duration || 0;
      if (end) setDone(Math.min(Math.max((el.currentTime - from) / (end - from), 0), 1));
      if (to && el.currentTime >= to) return el.pause();
      frame = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(frame);
  }, [playing, from, to]);
  if (!take?.file || !words) return null;
  const play = () => {
    const el = audio.current;
    if (!el) return;
    if (!el.paused) return stop();
    el.currentTime = from;
    el.play().catch((err) => console.warn("[shows] the voice did not play", { take: take.id, error: String(err) }));
  };
  const said = `“${words}”`;
  return (
    <div className="olf-voice-line w-voice" data-testid="world-voice">
      <audio ref={audio} src={fileUrl(show.path, take.file)} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => (setPlaying(false), setDone(0))} />
      <button type="button" className="olf-play" aria-label={`${playing ? "Stop" : "Hear"} ${row.name}`} onClick={play} data-testid="world-hear">
        <DockIcon d={playing ? DOCK_ICON.stop : DOCK_ICON.start} />
      </button>
      {onTalk ? <Word words={said} title="Talk about the voice" onPress={() => onTalk(VOICE)} /> : <span className="olf-voice-said">{said}</span>}
      <i className="w-bar" style={{ "--p": done } as React.CSSProperties} aria-hidden />
    </div>
  );
}

/** Words that a press puts in the note. A span and not a button: a button does not break over two lines. */
function Word({ words, title = "Talk about it", fresh = false, onPress }: { words: string; title?: string; /** A new look brought it. */ fresh?: boolean; onPress: () => void }) {
  return (
    <span
      role="button"
      tabIndex={0}
      className={`w-word${fresh ? " is-new" : ""}`}
      title={title}
      onClick={() => window.getSelection()?.isCollapsed !== false && onPress()} // a person who selects the words copies them
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onPress();
      }}
      data-testid="world-word"
    >
      {words}
    </span>
  );
}

/** The picture of an entry. A press on a side of it (a drawn sheet has four) puts that side in the note. */
function Frame({ row, picture, onTalk }: { row: WorldRow; picture: WorldPicture; onTalk?: (part: string) => void }) {
  const img = useRef<HTMLImageElement>(null);
  const [tall, setTall] = useState(false); // not as wide as the frame: all of it shows, over its own colors
  const measure = () => {
    const { naturalWidth: w = 0, naturalHeight: h = 0 } = img.current || {};
    if (h) setTall(w / h < 1.5 || w / h > 2.2);
  };
  useLayoutEffect(measure, [picture.src]);
  const sides = picture.views ? SIDES : [""];
  return (
    <div className={`w-frame${tall ? " is-tall" : ""}`} data-testid="world-frame">
      {tall ? <i className="w-fill" style={{ backgroundImage: `url("${picture.src}")` }} /> : null}
      <img ref={img} src={picture.src} alt={row.name} onLoad={measure} />
      {onTalk
        ? sides.map((side, i) => (
            <button key={side} type="button" className="w-side" style={{ left: `${(100 / sides.length) * i}%`, width: `${100 / sides.length}%` }} aria-label={`Talk about ${[row.name, side].filter(Boolean).join(", ")}`} onClick={() => onTalk(side)} data-testid="world-side">
              <span>
                <DockIcon d={DOCK_ICON.say} />
                {side ? `${side[0].toUpperCase()}${side.slice(1)}` : "Talk about it"}
              </span>
            </button>
          ))
        : null}
    </div>
  );
}

/**
 * World, or the page of one entry (`entry`). A narrow page shows one of the two: the pictures with a bar at the foot, or
 * the talk (`talk`), which has an address of its own, so Back works.
 *
 * Args:
 *   main: The talk in the middle; null: the threads about the world, or about the entry, are there, and the field of a new one.
 *   trail: The places on the way here (`stepTrail`): Back of an entry goes to the shot that opened it.
 *   last: The entry that was on screen before: its card has the focus.
 *   busy: The renders that run now, by shot.
 */
export function WorldPage({ show, agent, main, entry = "", talk = false, trail, last, busy, work, onDraw, copying, onCopy, onRoute, onUp }: Drawing & { agent: Threads; main: MainTalk | null; entry?: string; talk?: boolean; trail: readonly ShowRoute[]; last: string; busy: Record<string, string>; copying: boolean; onCopy?: () => void; onRoute: (route: ShowRoute, replace?: boolean) => void; onUp: () => void }) {
  const rows = useMemo(() => worldRows(show), [show]);
  const row = rows.find((one) => one.id === entry);
  const stage = useStage(Boolean(main));
  const composer = useDraft(show.path, main ? `thread:${main.id}` : `world:${entry || WORLD}`, agent.threads, main?.id);
  const { draft } = composer;
  const voice = useVoice(composer, () => ({ cites: [], used: () => undefined }));
  useOneSound(voice.on, voice.stop);
  const writable = agent.on && !show.read_only;
  const [said, setSaid] = useState("");
  const talking = stage.narrow && talk;
  const going = trail.at(-1) as DirectRoute | undefined;
  const here = worldRoute(entry);
  const toTalk = () => onRoute({ ...here, talk: true });
  const write = () => window.setTimeout(() => composer.box.current?.focus({ preventScroll: true }), 0);
  /** Put an entry, or a part of it, in the note. On a phone World stays: the bar at its foot counts them. */
  const point = (one: WorldPoint) => {
    stage.grow(false); // the talk comes back for it
    composer.point(one);
    setSaid(`${pointWords(show, one)} is in your note`);
    if (!stage.narrow) return write();
    if (entry) toTalk();
  };
  const talkOf = writable ? (id: string) => (part: string) => point({ entry: id, part }) : undefined;
  // The pictures that a press can draw: of this entry, or of all that a shot uses and that have none.
  const bareIds = (row ? (row.draw && !row.gone ? [row.id] : []) : entry ? [] : rows.filter((one) => one.draw === "new" && !one.gone && one.shots.length).map((one) => one.id));
  const draw = useDraw({ show, work, onDraw }, bareIds);
  const fix = useFix(show, agent, composer, row);
  const [sample, setSample] = useState<File | null>(null); // a recording that waits for its one question
  const [refused, setRefused] = useState("");
  const [voices, setVoices] = useState(false); // the menu of voices is open
  const attach = (files: File[]) => {
    const sound = files.find((file) => file.type.startsWith("audio/"));
    setRefused("");
    if (sound && row?.kind === "Character") setSample(sound);
    else if (sound) setRefused("Open a character first, then add the recording.");
    const rest = files.filter((file) => !file.type.startsWith("audio/"));
    if (rest.length) void composer.attach(rest);
    if (stage.narrow && !talk) toTalk();
  };
  const drop = useFileDrop(writable ? attach : undefined);
  // The page starts at its heading, or at the card of the entry that the person comes from. A phone's talk has no such place.
  // It looks in the document: the stage has its element (`stage.root`) one render later.
  useEffect(() => {
    const now = document.activeElement;
    if (now && now !== document.body && !now.closest(".olf-direct")) return;
    if (going?.talk) return; // the talk has the page of a phone
    const card = !entry && last ? document.querySelector<HTMLElement>(`.w-card[data-id="${CSS.escape(last)}"] .olf-gcard`) : null;
    (card || document.querySelector<HTMLElement>(".w-stage h2"))?.focus({ preventScroll: !card });
    console.info("[shows] world", { entry: entry || "all", entries: rows.length });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once for each page: it has the entry as its key
  useOnScreen(WORLD, () => ({ work: voice.on ? "dictates a note" : composer.uploads.length ? "adds a file" : draft.text.trim() || draft.about.length || draft.files.length ? "writes a note" : "" }), () => undefined);
  const list = worldThreads(agent.threads, entry);
  const drawn = row && drawnLook(list, row.id);
  // The picture on screen: the one that the person chose, else the new look. An old look that is back shows itself.
  const [on, setOn] = useState("");
  const pictures = row && !row.gone ? lookPictures(show, row, drawn?.look) : [];
  const asset = drawn?.look.drawn[0].asset;
  const had = useRef(asset);
  useEffect(() => {
    // Bug fixed (since the new looks of COREPRODUC-1024, 1 of 6 runs of a test, 0 reports): a read in the middle of a write
    // has no look for a moment, and the page then forgot the picture that the person chose.
    if (!asset || had.current === asset) return;
    had.current = asset;
    setOn(""); // a new picture shows at once
  }, [asset]);
  // The show has the file of the new picture, so the entry had it before. Bug fixed before release (first occurrence, found in a review, 0 reports): it asked if a take is ready.
  const isBack = drawn?.look.worn === "old" && Boolean(drawn.look.drawn[0].file);
  const picture = pictures.find((one) => one.file === on) || pictures[isBack ? 1 : 0];
  const asks = !entry && agent.threads.some((thread) => thread.entry === WORLD && !thread.settled_at && threadStand(thread, agent).tone === "wait");
  /** Send the note. With no agent, a picture on it gets the question that an agent would ask. */
  const submit = async () => {
    const sent = await composer.submit(agent, "", () => null, "", row?.id || WORLD);
    const picture = sent && !sent.agent && row && row.kind !== "Look" ? sent.files.find((one) => isPicture(one.type)) : undefined;
    if (!sent || !picture || !row) return;
    await offerPicture(show, sent.thread, row.id, picture.id).catch((err) => console.warn("[shows] the picture was not offered", { entry: row.id, error: String(err) }));
    await agent.reload();
  };
  const openEntry = (id: string, thread = "") => (thread ? onRoute({ ...worldRoute(id, thread), talk: true }) : grow(() => onRoute(worldRoute(id)), id, ""));
  const back = trailBack(trail, "shot");
  const up = () => (talking ? onRoute(here) : !entry ? onUp() : back ? onRoute(back) : grow(() => onRoute(worldRoute()), "", entry));
  const backTo = !entry ? show.title : back && "at" in back ? shotCall(show, back.at) : "World";
  const arrow = <BackButton label={backTo} onBack={up} />;
  const newest = list.find((thread) => !thread.settled_at);
  const stand = newest && threadStand(newest, agent);
  const points = draft.about.length + draft.files.length;
  return (
    <ReviewPage
      stage={stage}
      className="w-page"
      still={row?.kind === "Look" || row?.kind === "Place" ? row.pictures[0]?.src || "" : rows.find((one) => one.kind === "Place" && one.pictures.length)?.pictures[0].src || ""}
      shown={!talking}
      data-view={!stage.narrow ? undefined : talking ? "talk" : "page"}
      data-entry={entry || undefined}
      data-testid="world-page"
      bar={
        talking ? (
          <StageBar back={<BackButton label={row?.name || "World"} onBack={up} />} still={row?.pictures[0]?.src || ""} views={row?.pictures[0]?.views} title={row?.name || "World"} line={row ? worldFacts(row) : worldTally(rows)} label="Show the picture" open={false} onToggle={up} />
        ) : null
      }
      onKeyDown={(event) => {
        // On the page of an entry ← → go to the one before and after. A field, a menu and a choice keep their keys.
        const at = rows.indexOf(row as WorldRow);
        const to = !row || talking ? undefined : event.key === "ArrowRight" ? rows[at + 1] : event.key === "ArrowLeft" ? rows[at - 1] : undefined;
        if (!to || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest("input, textarea, select, audio, [role=menu], [role=dialog], [role=listbox]")) return;
        event.preventDefault();
        onRoute(worldRoute(to.id));
      }}
    >
      <p className="sr-only" role="status">
        {said}
      </p>
      <Split
        stage={stage}
        talk={
          stage.narrow && !talking ? (
            <div className="w-foot">
              <button type="button" className="w-say" onClick={() => (toTalk(), writable && write())} data-testid="world-say">
                <span>{points ? `${plural(points, "thing")} to talk about` : row ? `Talk about ${row.kind === "Look" ? "the look" : row.name}` : "Someone new, or a change"}</span>
                {stand && (stand.tone === "wait" || stand.tone === "live" || stand.tone === "bad") ? <span className="olf-stand" data-tone={stand.tone}>{stand.words}</span> : list.length ? <span className="olf-stand" data-tone="off">{plural(list.length, "thread")}</span> : null}
                <i>
                  <DockIcon d={DOCK_ICON.up} />
                </i>
              </button>
            </div>
          ) : (
            <WorldTalk show={show} agent={agent} main={main} stage={stage} rows={rows} row={row} picture={picture} list={main ? [main.thread || []].flat() : list} composer={composer} voice={voice} writable={writable} copying={copying} onCopy={onCopy} onFiles={attach} onVoices={() => (setVoices(true), talking && up())} onSend={() => void submit()} ask={refused ? <p className="olf-warn" role="alert" data-testid="world-refused">{refused}</p> : sample && row ? <VoiceQuestion key={`${sample.name} ${sample.lastModified}`} show={show} row={row} file={sample} onClose={() => setSample(null)} onChanged={agent.reload} /> : null} onEntry={openEntry} onShot={(shot, thread) => onRoute({ view: "direct", episode: episodeOf(show, shot)?.id || "", at: shot, thread })} />
          )
        }
      >
        {talking || !(stage.narrow || stage.open) ? null : row ? (
          <EntryStage stage={stage} closes={Boolean(main) && !stage.narrow} menu={main ? <EntryMenu show={show} row={row} picture={picture} words={draft.text} onVoices={() => setVoices(true)} /> : null} show={show} rows={rows} row={row} drawn={drawn} pictures={pictures} picture={picture} onPicture={setOn} draw={draw} fix={writable ? fix : undefined} back={arrow} backTo={backTo} busy={busy} narrow={stage.narrow} drop={drop} voices={voices} onVoices={setVoices} onChanged={agent.reload} onTalk={talkOf?.(row.id)} onEntry={(id) => onRoute(worldRoute(id))} onShot={(shot) => onRoute({ view: "direct", episode: episodeOf(show, shot)?.id || "", at: shot, into: true })} />
        ) : (
          <GridStage stage={stage} closes={Boolean(main) && !stage.narrow} show={show} rows={rows} draw={draw} next={bareIds.length > 0 && !asks && !rows.some((one) => one.gone)} back={arrow} drop={drop} onTalk={talkOf} onEntry={openEntry} />
        )}
      </Split>
    </ReviewPage>
  );
}

/** The grid of all entries: equal cards, or four groups with a search when there are many. */
function GridStage({ stage, closes, show, rows, draw, next, back, drop, onTalk, onEntry }: { stage: Stage; closes: boolean; show: OlfShow; rows: readonly WorldRow[]; draw: Draw; next: boolean; back: ReactNode; drop: ReturnType<typeof useFileDrop>; onTalk?: (id: string) => (part: string) => void; onEntry: (id: string) => void }) {
  if (kept.path !== show.path) Object.assign(kept, { path: show.path, find: null, open: new Set() });
  const [find, setFind] = useState(kept.find);
  const [open, setOpen] = useState<ReadonlySet<string>>(kept.open);
  Object.assign(kept, { find, open });
  const field = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const loose = looseErrors(show);
  const many = isMany(rows);
  const groups = worldGroups(rows, (many && find) || "", open);
  const cards = (group: (typeof groups)[number]) => (
    <div className={`olf-ggrid w-grid${many ? " is-many" : ""}`} role="group" aria-label={group.name || "Everything in the show"} data-testid="world-grid">
      {group.rows.map((row) => (
        <WorldCard key={row.id} row={row} drawing={draw.now.has(row.id)} onOpen={() => onEntry(row.id)} onTalk={onTalk && (() => onTalk(row.id)(""))} />
      ))}
    </div>
  );
  const close = () => {
    setFind(null);
    window.setTimeout(() => opener.current?.focus(), 0);
  };
  return (
    <section className="olf-stage w-stage" aria-label="World" onKeyDown={cardFocus} {...drop} data-testid="world-stage">
      <header>
        <div>
          <p className="olf-eyebrow">
            {back}
            <span>{show.title}</span>
          </p>
          <h2 tabIndex={-1}>World</h2>
        </div>
        {!many || find === null ? null : (
          <span className="w-finder">
            <DockIcon d={DOCK_ICON.zoom} />
            <input
              ref={field}
              value={find}
              aria-label="Find a person, a place or a thing"
              placeholder="Find"
              autoComplete="off"
              onChange={(event) => setFind(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                close();
              }}
              data-testid="world-find-field"
            />
            <button type="button" className="olf-x" aria-label="Close Find" onClick={close}>
              <span aria-hidden>×</span>
            </button>
          </span>
        )}
        {next && !show.read_only ? <DrawButton draw={draw} busy={draw.now.size > 0} words={`Draw ${plural(draw.count, "picture")}`} head /> : null}
        <span className="olf-stage-tools">
          {many && find === null ? (
            <button ref={opener} type="button" className="olf-x w-find" aria-label="Find" title="Find" onClick={() => (setFind(""), window.setTimeout(() => field.current?.focus(), 0))} data-testid="world-find">
              <DockIcon d={DOCK_ICON.zoom} />
            </button>
          ) : null}
          <PanelButtons stage={stage} closes={closes} />
        </span>
      </header>
      {loose.length ? (
        <div className="w-loose" role="status" data-testid="world-loose">
          <p>
            <b>No take can render: {plural(loose.length, "error")} in the files of the show.</b>
            <CopyRepair show={show} errors={loose} />
          </p>
          <details className="olf-details">
            <summary>What is wrong</summary>
            <ul>
              {loose.map((one, i) => (
                <li key={i}>
                  {one.where}: {one.message}
                </li>
              ))}
            </ul>
          </details>
        </div>
      ) : null}
      {!groups.length ? (
        <p className="w-none" role="status" data-testid="world-none">
          {rows.length ? "Nothing has this name." : "Nobody is here yet. Say who or what the film needs."}
        </p>
      ) : many ? (
        groups.map((group) => (
          <section key={group.name} className="w-group" aria-label={group.name} data-testid="world-group">
            <h3 className="w-h">
              {group.name}
              {group.all > 1 ? <span>{group.all}</span> : null}
              {!find && group.all > group.first ? (
                <button type="button" className="w-all" aria-expanded={open.has(group.name)} aria-label={`${open.has(group.name) ? "Fewer" : "All"} ${group.name.toLowerCase()}`} onClick={() => setOpen(new Set(open.has(group.name) ? [...open].filter((one) => one !== group.name) : [...open, group.name]))} data-testid="world-all">
                  {open.has(group.name) ? "Fewer" : `All ${group.all}`}
                </button>
              ) : null}
            </h3>
            {cards(group)}
          </section>
        ))
      ) : (
        cards(groups[0])
      )}
    </section>
  );
}

/** One entry: its picture, its words, its voice and its shots. */
function EntryStage({ stage, closes, menu, show, rows, row, drawn, pictures, picture, onPicture, draw, fix, back, backTo, busy, narrow, drop, voices, onVoices, onChanged, onTalk, onEntry, onShot }: { stage: Stage; closes: boolean; /** Its ⋯, beside a talk about something else. */ menu: ReactNode; show: OlfShow; rows: readonly WorldRow[]; row: WorldRow; /** Its new look, when the picture is drawn. */ drawn: ReturnType<typeof drawnLook>; pictures: readonly WorldPicture[]; /** The one on screen. */ picture?: WorldPicture; onPicture: (file: string) => void; draw: Draw; fix?: Fix; back: ReactNode; backTo: string; busy: Record<string, string>; narrow: boolean; drop: ReturnType<typeof useFileDrop>; /** The menu of voices is open. */ voices: boolean; onVoices: (open: boolean) => void; onChanged: () => Promise<unknown>; onTalk?: (part: string) => void; onEntry: (id: string) => void; onShot: (shot: string) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const look = drawn?.look;
  const other = look ? otherLook(look) : ""; // the button is beside the picture of that look
  const drawing = draw.now.has(row.id);
  const words = picture?.words || row.words; // the picture of another look has its own ones
  // The ones that the new look brought.
  const fresh = new Set(look && words === String(look.changes.description || "").trim().replace(/\s+/g, " ") ? changedPhrases(String(look.before.description || ""), words).came : []);
  // A character who has a line and no voice: nothing can speak it.
  const mute = row.kind === "Character" && !row.fault && !show.read_only && !findEntry(show, row.id)?.data.voice && [...row.shots, ...row.heard].some((shot) => show.shots[shot]?.dialogue?.some((line) => line.speaker === row.id));
  const again = row.draw === "again" && !look && !show.read_only;
  const at = rows.indexOf(row);
  const step = (to: WorldRow | undefined, sign: string, words: string) => (
    <button type="button" className="olf-x" disabled={!to} aria-label={to ? `${words}: ${to.name}` : words} title={to?.name} onClick={() => to && onEntry(to.id)} data-testid={words === "Next" ? "world-next" : "world-before"}>
      {sign}
    </button>
  );
  const looks =
    pictures.length > 1 && !row.gone ? (
      <div className="w-looks" role="group" aria-label={`Pictures of ${row.name}`} data-testid="world-looks">
        {pictures.map((one) => (
          <button key={one.file} type="button" className={`w-look${one === picture ? " on" : ""}`} aria-pressed={one === picture} onClick={() => onPicture(one.file)} data-testid="world-look">
            <span className={`w-look-pic${one.views ? " w-four" : ""}`}>
              <img src={one.src} alt="" />
            </span>
            <b>{one.name}</b>
            {one.why ? <span>{one.why}</span> : null}
          </button>
        ))}
      </div>
    ) : null;
  return (
    <section className="olf-stage w-stage w-entry" aria-label={row.name} {...drop} data-testid="world-entry">
      <header>
        <div>
          <p className="olf-eyebrow">
            {back}
            <span>{backTo}</span>
          </p>
          <h2 tabIndex={-1}>{row.name}</h2>
        </div>
        {narrow ? null : looks}
        <span className="olf-stage-tools">
          <span className="olf-direct-steps">
            {step(rows[at - 1], "‹", "Before")}
            {step(rows[at + 1], "›", "Next")}
          </span>
          {menu}
          <PanelButtons stage={stage} closes={closes} />
        </span>
      </header>
      {picture ? (
        <Frame row={row} picture={picture} onTalk={onTalk} />
      ) : (
        <div className={`w-frame ${row.fault ? "is-gone" : "is-empty"}`} data-testid="world-frame">
          <div>
            {row.fault ? (
              <>
                <b>{wrongWords(row)}</b>
                <p>
                  <span>The takes you have still play.</span> <span>{row.fault.kind === "picture" ? "A new take can look different." : "A new take has to wait for the repair."}</span>
                </p>
                {fix ? <FixButtons show={show} row={row} fix={fix} onPick={() => file.current?.click()} /> : null}
              </>
            ) : (
              <>
                <p className="w-idea">{row.words || row.name}</p>
                {(row.draw && !show.read_only) || drawing ? <DrawButton draw={draw} busy={drawing} words="Draw it" /> : null}
              </>
            )}
          </div>
        </div>
      )}
      {narrow ? looks : null}
      <input
        ref={file}
        type="file"
        hidden
        accept={PICTURES}
        onChange={(event) => {
          const [picked] = event.target.files || [];
          event.target.value = "";
          if (picked) fix?.give(picked);
        }}
        data-testid="world-file"
      />
      <div className="w-about">
        {picture && row.fault ? (
          <p className="w-fault" data-testid="world-fault">
            <span>{wrongWords(row)}.</span>
            {fix ? <FixButtons show={show} row={row} fix={fix} onPick={() => file.current?.click()} /> : null}
          </p>
        ) : null}
        {drawn && other && picture === pictures[other === "old" ? 1 : 0] && !show.read_only ? <LookBack key={other} show={show} {...drawn} onChanged={async () => (await onChanged(), document.querySelector<HTMLElement>(".w-stage h2")?.focus({ preventScroll: true }))} /> : null}
        {(picture || row.fault) && words ? <p className="w-words">{phrases(words).map((one, i) => <span key={i}>{i ? " " : ""}{onTalk ? <Word words={one} fresh={fresh.has(bare(one))} onPress={() => onTalk(bare(one))} /> : one}</span>)}</p> : null}
        {again && picture ? <p className="w-again"><DrawButton draw={draw} busy={drawing} words="Draw the new words" quiet /></p> : null}
        <VoiceLine key={row.id} show={show} row={row} onTalk={onTalk} />
        {voices || mute ? <VoiceChoice show={show} row={row} onDone={voices ? () => onVoices(false) : undefined} onChanged={onChanged} /> : null}
      </div>
      {([[row.shots, "", "world-shots"], [row.heard, "Only heard · ", "world-heard"]] as const).map(([shots, how, testId]) => shots.length ? (
        <Fragment key={testId}>
          <h3 className="w-h">{how}{plural(shots.length, "shot")}</h3>
          <div className="w-shots" data-testid={testId}>
            {shots.map((shot) => {
              const still = stillOf(show, shot);
              return (
                <button key={shot} type="button" className="w-shot" aria-label={`${shotCall(show, shot)}, ${shotTitle(show, shot)}`} title={`${shotCall(show, shot)}: ${shotTitle(show, shot)}`} onClick={() => onShot(shot)} data-testid="world-shot" data-shot={shot}>
                  {still ? <img src={still} alt="" loading="lazy" decoding="async" /> : null}
                  {busy[shot] ? <span className="olf-gcard-dot is-work" aria-hidden /> : null}
                  <span>{shotTag(show, shot)}</span>
                </button>
              );
            })}
          </div>
        </Fragment>
      ) : null)}
    </section>
  );
}

/** The ⋯ of an entry: its picture as a file, its voice, and the words for the person's own agent. `words`: of the note that are written already. */
function EntryMenu({ show, row, picture, words, onVoices }: { show: OlfShow; row: WorldRow; picture?: WorldPicture; words: string; onVoices: () => void }) {
  if (!picture) return null;
  const prompt = `Use the Vinci MCP tools on the show at ${show.path}. This is about ${row.id} (${row.name}). A new look is vinci.olf_recast; other words, a picture or something new is vinci.olf_world. Propose it only: I confirm each price in the Studio.\n\nWhat I want: ${words.trim()}`;
  return (
    <More label={`More for ${row.name}`} testId="world-more">
      {(close) => (
        <>
          <a role="menuitem" href={picture.src} download={`${row.name}.${picture.file.split(".").pop()}`} onClick={close} data-testid="world-save">
            Save the picture
          </a>
          {row.kind === "Character" && !show.read_only ? (
            <button type="button" role="menuitem" onClick={() => (close(), onVoices())} data-testid="world-voices">
              Choose a voice
            </button>
          ) : null}
          <button type="button" role="menuitem" onClick={() => (close(), void copyPrompt(prompt))} data-testid="world-prompt">
            Copy a prompt for your own agent
          </button>
        </>
      )}
    </More>
  );
}

/** The talk of the page: about the world, about one entry (`row`), or the one that was open before (`main`). */
function WorldTalk({ show, agent, main, stage, rows, row, picture, list, composer, voice, writable, copying, onCopy, onFiles, onVoices, onSend, ask, onEntry, onShot }: { show: OlfShow; agent: Threads; main: MainTalk | null; stage: Stage; rows: readonly WorldRow[]; row?: WorldRow; /** The one on screen. */ picture?: WorldPicture; list: OlfThread[]; composer: Composer; voice: ReturnType<typeof useVoice>; writable: boolean; copying: boolean; onCopy?: () => void; onFiles: (files: File[]) => void; onVoices: () => void; onSend: () => void; /** A question above the composer. */ ask: ReactNode; onEntry: (id: string, thread?: string) => void; onShot: (shot: string, thread: string) => void }) {
  const cut = (note: OlfNote) => (show.takes[note.take] ? takeCut(show, show.takes[note.take]) : null);
  const ids = new Set(list.map((thread) => thread.id));
  const { draft } = composer;
  return (
    <ThreadPanel
      show={show}
      threads={agent}
      list={list}
      home={main?.id}
      notes={main ? main.notes : agent.notes.filter((note) => ids.has(note.thread))}
      cut={main ? main.cut : cut}
      span={(note, shown) => noteSpan(shown, note)}
      picked={null}
      heading={main ? main.heading : (shot) => shotCall(show, shot)}
      intro={main?.said}
      quiet
      head={
        main ? (
          <TalkHead agent={agent} show={show} talk={main} stage={stage} shown={stage.narrow || stage.open} />
        ) : (
        <PanelHead title={row?.name || "World"} place={row ? worldFacts(row) : worldTally(rows)}>
          {row ? <EntryMenu show={show} row={row} picture={picture} words={draft.text} onVoices={onVoices} /> : null}
        </PanelHead>
        )
      }
      away={(thread) => {
        const id = threadEntry(show, thread);
        return id && id !== row?.id ? () => onEntry(id, thread.id) : undefined;
      }}
      composer={
        writable ? (
          <>
          {ask}
          <ComposerBox
            show={show}
            composer={composer}
            threads={agent}
            first={main || row || draft.thread || draft.replaces ? undefined : "Someone new, or a change…"}
            about={main ? main.about : draft.thread ? "" : row?.kind === "Look" ? "the look" : row?.name || ""}
            chip={main ? main.chip : (cite) => cite.take}
            onCite={main ? (cite) => main.go(cite as unknown as OlfNote) : undefined}
            pointed={(one) => pointWords(show, one)}
            voice={voice}
            onFiles={onFiles}
            onSend={() => (voice.on ? voice.stop() : onSend())}
          />
          </>
        ) : show.read_only && onCopy ? (
          main?.foot || (
            <button type="button" className="run olf-thread-copy" disabled={copying} onClick={onCopy} data-testid="world-copy">
              {copying ? "Copying…" : "Make a copy to change it"}
            </button>
          )
        ) : null
      }
      onReply={writable ? composer.answer : undefined}
      onFiles={writable ? onFiles : undefined}
      editing={draft.replaces}
      onEdit={writable ? composer.edit : undefined}
      onMark={(note) => (main ? main.go(note) : onShot(note.take.slice(0, note.take.lastIndexOf("/")), note.thread))}
    />
  );
}

/** The way into World from a grid of the show: three faces and its name. An amber dot when a picture is lost. */
export function WorldDoor({ show, onOpen }: { show: OlfShow; onOpen: () => void }) {
  const rows = useMemo(() => worldRows(show), [show]);
  const wrong = rows.some((row) => row.fault);
  return (
    <button type="button" className="ghost olf-play-cut w-door" aria-label={wrong ? "World, something is wrong" : undefined} onClick={onOpen} data-testid="world-door">
      <span className="w-faces" aria-hidden>
        {rows.filter((row) => row.gone || row.pictures.length).slice(0, 3).map((row) => (
          <span key={row.id} className={`w-face${row.gone ? " is-gone" : row.pictures[0].views ? " w-four" : ""}`}>
            {row.gone ? null : <img src={row.pictures[0].src} alt="" />}
          </span>
        ))}
      </span>
      World
      {wrong ? <i className="w-dot" /> : null}
    </button>
  );
}

/** Who, where and what is in a shot, each a way to its page: the line above the title of the shot. */
export function ShotNames({ show, shot, onEntry }: { show: OlfShow; shot: string; onEntry: (entry: string) => void }) {
  const rows = useMemo(() => shotWorld(show, worldRows(show), shot), [show, shot]);
  return (
    <>
      {rows.map((row, i) => (
        <span key={row.id}>
          {i ? <i aria-hidden> · </i> : null}
          <button type="button" className="w-name" aria-label={row.fault ? `${row.name}, something is wrong` : undefined} onClick={() => onEntry(row.id)} data-testid="shot-name" data-entry={row.id}>
            {row.name}
            {row.fault ? <i className="w-dot" /> : null}
          </button>
        </span>
      ))}
    </>
  );
}
