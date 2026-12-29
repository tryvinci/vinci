"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type OlfPlan, type OlfShow, costText } from "../lib/shows";
import { agedShots, agedWords } from "../lib/shows-world";
import { message, olf, send } from "./shows-api";
import { ARM_MS } from "./shows-proposal";
import { justMoved, pressedAt } from "./shows-view";
import { plainError } from "./ui/plain-text";
import { topWindow } from "./url-part";

/** `POST /olf/cast`: the characters and things to draw, each with its price or why it cannot. */
export type OlfCast = OlfPlan & { characters: { character: string; name: string; model: string; amount: number; made: boolean; error: string }[]; running: boolean; /** The entries that are drawn now, also by another window. */ drawing?: string[] };
/** The pictures that this page draws now (`words`), or why a part of them failed (`error`). */
export type DrawState = { words: string; error: string; entries: string[] };
/** What the page needs to draw: the work of now, and the press that starts one at the price on the button. */
export type Drawing = { show: OlfShow; work?: DrawState; onDraw: (entries: string[], total: number) => void };

/** The pictures that wait to be drawn, their price, and the press that pays it (`useDraw`). */
export type Draw = {
  /** The entries that are drawn now, also by another window. */
  now: ReadonlySet<string>;
  /** How many the press draws; their price when it is known. */
  count: number;
  total?: number;
  /** What the press does to shots that show the entries already (`agedWords`), else "". */
  aged: string;
  /** Why there is no price, or why the last try drew nothing. */
  why: string;
  /** A provider is missing. */
  connect: boolean;
  ready: boolean;
  press: () => void;
};

/**
 * The first pictures of entries, with one price and one press (COREPRODUC-1024). The price is a dry run of
 * `POST /olf/cast` for exactly these entries, for each state of the show. The press pays that total once: it waits
 * `ARM_MS` after the price comes, a price is used one time, and the engine draws one piece of work at a time, also
 * after a reload and in another window.
 *
 * Args:
 *   ids: The entries; none: nothing to ask.
 */
export function useDraw({ show, work, onDraw }: Drawing, ids: readonly string[]): Draw {
  const [price, setPrice] = useState<{ key: string; cast?: OlfCast; error: string } | null>(null);
  const armed = useRef(0);
  const asked = useRef(0);
  const used = useRef("");
  const mine = work?.words ? work.entries : [];
  const drawing = Boolean(work?.words);
  const key = [show.path, show.stamp, drawing, ...ids].join(" ");
  const ask = async () => {
    const turn = ++asked.current;
    const next = await olf<OlfCast>("/cast", send("POST", { path: show.path, entries: ids, dry_run: true })).then(
      (cast) => ({ key, cast, error: cast.characters.every((row) => row.error) ? cast.characters[0]?.error || "" : "" }),
      (err) => ({ key, cast: undefined, error: message(err) }),
    );
    if (turn !== asked.current) return;
    if (!price || price.key !== key || price.cast?.total !== next.cast?.total) armed.current = performance.now() + ARM_MS;
    setPrice(next);
  };
  const again = useRef(ask);
  again.current = ask;
  useEffect(() => {
    if (ids.length && !drawing && !show.read_only) void again.current();
    return () => void (asked.current += 1);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each state of the show
  const cast = price?.key === key ? price.cast : undefined;
  const running = Boolean(cast?.running); // another window, or this one before a reload
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void again.current(), 3000);
    return () => window.clearInterval(timer);
  }, [running]);
  const now = useMemo(() => new Set([...mine, ...(running ? cast?.drawing || [] : [])]), [mine.join(), running, cast]); // eslint-disable-line react-hooks/exhaustive-deps -- the list by its IDs
  const ready = cast?.characters.filter((row) => !row.error) || [];
  const error = price?.key === key ? price.error : "";
  const connect = /connected model|routed model|providers are connected/i.test(error) || Boolean(cast?.unpriced?.length);
  const before = !drawing && work?.error && work.entries.some((id) => ids.includes(id)) ? work.error : "";
  const why = connect ? (cast?.unpriced?.length ? "The model for pictures has no flat price." : "No connected model can draw a picture.") : error ? plainError(error) : before;
  const can = ready.length > 0 && !connect && !running && !drawing;
  const aged = useMemo(() => agedWords(agedShots(show, ids), ids.length > 1), [show, ids.join()]); // eslint-disable-line react-hooks/exhaustive-deps -- the list by its IDs
  const press = () => {
    if (!can || !cast || pressedAt() < armed.current || justMoved() || used.current === key) return;
    used.current = key;
    console.info("[shows] draw entries of the world", { entries: ready.length, total: cast.total });
    onDraw(ready.map((row) => row.character), cast.total || 0);
  };
  return { now, count: ready.length || ids.length, total: cast?.total, aged, why, connect, ready: can, press };
}

/**
 * The button of `useDraw`, with its price: `Draw Soot for $0.04`, or in a head `Draw 2 pictures $0.08`. While its picture
 * is drawn it says so in its place, and without a provider it opens Connect.
 */
export function DrawButton({ draw, busy, words, head = false, quiet = false }: { draw: Draw; /** Its own picture is drawn now. */ busy: boolean; words: string; head?: boolean; quiet?: boolean }): ReactNode {
  if (busy)
    return (
      <span className="w-live w-busy" role="status" data-testid="world-drawing">
        <span className="olf-turn-dot" data-state="working" aria-hidden />
        Drawing
      </span>
    );
  const look = head ? "ghost olf-play-cut w-next" : `${quiet ? "ghost" : "run"} olf-small`;
  return (
    <>
      {draw.why ? (
        <span className="w-draw-why" role="alert" data-testid="world-draw-error">
          {draw.why}
        </span>
      ) : null}
      {draw.aged && !draw.connect ? (
        <span className="w-aged" data-testid="world-aged">
          {draw.aged}
        </span>
      ) : null}
      {draw.connect ? (
        <button type="button" className={look} onClick={() => void (topWindow().location.hash = "#keys")} data-testid="world-connect">
          Open Connect
        </button>
      ) : (
        <button type="button" className={look} aria-disabled={!draw.ready} onClick={draw.press} data-testid="world-draw">
          {words}
          {!draw.total ? null : head ? <span className="w-price">{costText(draw.total)}</span> : ` for ${costText(draw.total)}`}
        </button>
      )}
    </>
  );
}
