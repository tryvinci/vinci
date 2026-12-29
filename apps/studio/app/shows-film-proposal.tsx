"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type OlfCut, type OlfEpisode, type OlfFilmProposal, type OlfPlan, type OlfShow, clockText, episodeShots, markMissing } from "../lib/shows";
import { plainShots } from "../lib/shows-assets";
import type { OlfCaption, OlfSound } from "../lib/shows-sounds";
import { homeOf, placed } from "../lib/shows-words";
import { AWAITING_EVENT } from "./approvals";
import { olf, send } from "./shows-api";
import { ProposalFrame } from "./shows-proposal";
import { PriceBox, SpendButtons, press, useSpend } from "./shows-spend";
import { useKeptFocus } from "./shows-threads";
import { plainError, runProblem } from "./ui/plain-text";

/** A film that an agent proposes (COREPRODUC-1023): its card in the thread, and its preview on the page Full cut. */

/** The proposed film as the engine plays it (`GET /olf/film`). */
export type FilmPreview = OlfCut & { sounds: OlfSound[]; captions: OlfCaption[]; /** The seconds of the changes. */ marks: number[]; /** Where it starts: just before the first change. */ from: number };
/** The proposal that the person plays: the thread and the message that has it. */
export type FilmAsk = { episode: string; thread: string; message: string };

const time = (seconds: number) => clockText(seconds).replace(/\.0$/, "");

/** `0:45 → 0:43`, or `0:45` when the length stays. */
export function lengthText([before, after]: readonly [number, number]): string {
  return time(before) === time(after) ? time(after) : `${time(before)} → ${time(after)}`;
}

/**
 * The proposed film that plays on the page Full cut, or null. It saves nothing.
 *
 * Args:
 *   ask: Which one; null for none. onEnd: It cannot play (the film changed, no connection): why.
 */
export function useFilmPreview(show: OlfShow, ask: FilmAsk | null, onEnd: (why: string) => void): FilmPreview | null {
  const [got, setGot] = useState<{ ask: FilmAsk; film: FilmPreview } | null>(null);
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    if (!ask) return;
    let live = true;
    olf<FilmPreview>(`/film?path=${encodeURIComponent(show.path)}&thread=${ask.thread}&message=${ask.message}`).then(
      (film) => live && setGot({ ask, film: { ...film, ...markMissing(show, film) } }),
      (err) => {
        console.warn("[shows] the proposed film did not load", { ...ask, error: String(err) });
        if (live) end.current(plainError(err));
      },
    );
    return () => void (live = false);
  }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each preview
  return ask && got?.ask === ask ? got.film : null;
}

/**
 * The card of a film that an agent proposes, below its words in a thread: the changes in words and the length before and
 * after. **Preview** plays it on the page Full cut and saves nothing; **Use it** saves it with one press; **Undo** brings
 * back the film from before. With a new sound the button has its price, and one press makes the sound and saves the film.
 *
 * Args:
 *   thread, id: The thread, and the message with the proposal.
 *   playing: Its preview is on screen: the button ends it.
 *   refused: Why its preview did not start, else "".
 *   onPreview: Play it, or stop (`playing`).
 *   onReload: Read the threads now: the page then loads the film that is saved.
 *   onCopy: The show is a read-only sample: Make a copy takes the place of Use it.
 */
export function FilmCard({ proposal, thread, id, show, episode, playing, refused, copying, onCopy, onPreview, onReload }: { proposal: OlfFilmProposal; thread: string; id: string; show: OlfShow; episode?: OlfEpisode; playing: boolean; refused: string; copying: boolean; onCopy?: () => void; onPreview: () => void; onReload: () => Promise<void> }) {
  const { state, current, why, changes, to_make: toMake } = proposal;
  const root = useRef<HTMLDivElement>(null);
  const base = { path: show.path, thread, message: id };
  const spend = useSpend<OlfPlan>({
    show,
    id,
    state,
    shot: "",
    kind: "sound",
    read: async () => {
      const { sounds, total, unpriced } = await olf<{ sounds?: { sound: number; description: string; model: string; label?: string; price: number }[]; total?: number; unpriced?: string[] }>("/film", send("POST", { ...base, dry_run: true }));
      return sounds ? { total, unpriced, plan: sounds.map((row) => ({ node: proposal.audio[row.sound]?.kind === "sfx" ? "Sound effect" : "Music", capability: "", model: row.model, label: row.label, amount: row.price })) } : {};
    },
    confirm: (_, total) => olf("/film", send("POST", { ...base, revision: proposal.at.revision, max_total: total })),
    onReload,
  });
  const { busy, offer, priced } = spend;
  useKeptFocus(root, () => root.current?.querySelector<HTMLElement>("button") || root.current);
  const back = state === "in_film";
  const asks = current && (state === "open" || state === "failed");
  const pays = asks && toMake > 0 && !show.read_only;
  const ask = useRef(spend.ask);
  ask.current = spend.ask;
  useEffect(() => {
    if (pays) void ask.current(); // free, so the card has its price at once
  }, [pays, state, toMake]);
  const use = async () => {
    const refused = await spend.save(async () => {
      console.info("[shows] proposed film", back ? "undo" : "use", { message: id, episode: proposal.episode, changes: changes.length });
      const failed = await olf("/film", send("POST", { ...base, revision: proposal.at.revision, undo: back })).then(() => "", (err) => `Not saved: ${plainError(err)}`);
      await onReload();
      return failed;
    });
    if (refused) spend.say(refused);
  };
  const trouble = state === "failed" ? runProblem(why) : null;
  const connect = pays && Boolean(offer ? offer.connect : trouble?.action === "connect");
  const ids = episode ? episodeShots(episode) : [];
  const words = {
    open: pays && priced ? "Not in the film yet. Nothing is spent yet." : "Not in the film yet",
    rendering: why || `Making ${toMake === 1 ? "the sound" : "the sounds"}… Then the new film is saved. You can leave this page.`,
    failed: `The sound was not made: ${trouble?.text || "the render failed."} The film is as it was.`,
    in_film: "✓ In the film",
    stale: "The film changed since then",
  }[state];
  const off = Boolean(busy);
  const only = changes.length === toMake; // nothing but new sounds
  return (
    <ProposalFrame
      root={root}
      what="Film"
      title={placed(homeOf(show, proposal.episode), lengthText(proposal.length))}
      proposal={proposal}
      busy={off}
      live={state === "rendering" && !why}
      words={current || back ? words : ""}
      error={plainShots(ids, spend.error || (pays && offer?.error) || refused)}
      actions={
        !current && !back ? null : state === "rendering" ? (
          proposal.run ? (
            <button type="button" className="run olf-small" onClick={() => window.dispatchEvent(new CustomEvent(AWAITING_EVENT, { detail: proposal.run }))} data-testid="proposal-cost">
              Open Cost report
            </button>
          ) : null
        ) : state === "stale" ? null : (
          <>
            {show.read_only ? (
              asks && onCopy ? (
                <button type="button" className="run olf-small" aria-disabled={copying} title="This sample is read-only" onClick={() => copying || onCopy()} data-testid="proposal-copy">
                  {copying ? "Copying…" : "Make a copy to use it"}
                </button>
              ) : null
            ) : pays ? (
              <SpendButtons spend={spend} verb={only ? "Add" : "Use it"} connect={connect} />
            ) : (
              /* One button for Use it and Undo, so the focus stays on it. */
              <button key="use" type="button" className={`${back ? "ghost" : "run"} olf-small`} aria-disabled={off} onClick={() => void use()} {...press} data-testid="proposal-use">
                {busy === "cut" ? "Saving…" : back ? "Undo" : "Use it"}
              </button>
            )}
            {asks ? (
              <button type="button" className="ghost olf-small" aria-pressed={playing} onClick={() => (spend.say(""), onPreview())} data-testid="proposal-preview">
                {playing ? "Stop preview" : "Preview"}
              </button>
            ) : null}
          </>
        )
      }
    >
      <ul className="olf-take-changes" data-testid="proposal-change">
        {changes.map(({ text }, n) => (
          <li key={n}>{plainShots(ids, text).replace(/(\d) s\b/g, "$1\u00a0s")}</li>
        ))}
      </ul>
      {pays ? <PriceBox spend={spend} /> : null}
    </ProposalFrame>
  );
}

/** The line under the viewer while a proposed film plays: what it is, and the way back to the film as it is. `used`: Use it saved it, and the page loads it now. */
export function PreviewLine({ length, used, onBack }: { length: readonly [number, number]; used: boolean; onBack: () => void }) {
  return (
    <p className="olf-stale-line olf-film-preview" role="status" data-testid="film-preview">
      <span>
        <b>Preview of the new film</b> · {lengthText(length)}. {used ? "It is saved." : "Nothing is saved."}
      </span>
      <button type="button" className="ghost olf-small" onClick={onBack} data-testid="film-back">
        Back to the film
      </button>
    </p>
  );
}

/** A proposal that waits for the page Full cut: that page can be a new one (`DirectView`). */
let arriving: FilmAsk | null = null;

/**
 * Which proposed film the director view plays. A preview ends when the person leaves the page Full cut, when the proposal
 * is not open any more, and when the saved film is the proposed one (then the page plays that).
 *
 * Args:
 *   on: The page Full cut of `episode` is on screen. cut: The saved film.
 *   find: The proposal of a message as it is now.
 *   go: Opens the page Full cut of an episode, with a thread.
 *
 * Returns:
 *   `film` (null: none plays), `ask`, `used` (it is in the film now), `refused` (why the last one did not start, by message), and `toggle` and `stop`.
 */
export function useFilmTrial({ show, episode, on, cut, find, go }: { show: OlfShow; episode: string; on: boolean; cut: OlfCut | null; find: (ask: FilmAsk) => OlfFilmProposal | undefined; go: (ask: FilmAsk) => void }) {
  const [ask, setAsk] = useState(() => arriving);
  useEffect(() => void (arriving = null), []);
  const [refused, setRefused] = useState({ message: "", why: "" });
  const mine = on && ask?.episode === episode ? ask : null;
  const film = useFilmPreview(show, mine, (why) => {
    setRefused({ message: ask?.message || "", why });
    setAsk(null);
  });
  const proposal = ask ? find(ask) : undefined;
  const used = proposal?.state === "in_film";
  const saved = used && cut?.film === proposal.at.revision;
  const over = Boolean(film && (!proposal || !proposal.current || proposal.state === "stale" || saved));
  useEffect(() => {
    if (over) setAsk(null);
  }, [over]);
  useEffect(() => {
    if (on) return () => setAsk(null); // the person leaves the page
  }, [on]);
  const stop = useCallback(() => setAsk(null), []);
  const toggle = (next: FilmAsk) => {
    setRefused({ message: "", why: "" });
    if (ask?.message === next.message) return stop();
    console.info("[shows] preview of a proposed film", next);
    if (on && next.episode === episode) return setAsk(next);
    arriving = next;
    setAsk(next); // this view can stay for the next page
    go(next);
  };
  return { film: mine && !over ? film : null, ask, used, refused, toggle, stop, length: proposal?.length };
}
