"use client";

import { type ReactNode, useEffect, useState } from "react";
import { type OlfPlan, type OlfShow, type OlfTake, type RenderKind, andList, cardFrame, costText, durationSeconds, entryName, episodeOf, fileUrl, framingShort, mediaMissing, openErrors, takeName, undrawn } from "../lib/shows";
import { olf, send } from "./shows-api";
import { PillFrame } from "./shows-parts";
import { VoiceButton } from "./shows-sounds";
import type { ShotTools } from "./shows-shot";
import { PriceBox, SpendButtons, useSpend } from "./shows-spend";
import { topWindow } from "./url-part";

/**
 * What the director's page of a shot adds to its viewer (COREPRODUC-1012): the plan of a shot with no picture, the one
 * next render with its price, and a new voice to hear and to decide about. Every other change goes through a note: an
 * agent proposes the take.
 */

/** The URL of a shot's 3D layout, or "" without one; a new layout has another hash in its URL. */
export function layoutUrl(show: OlfShow, id: string): string {
  const { storyboard, control } = show.shots[id];
  // A film in another format starts from a finished picture of the first one: that is no layout, and no picture of this film.
  return storyboard && !storyboard.startsWith("takes/") ? `${fileUrl(show.path, storyboard)}&v=${String(control?.storyboard || "").slice(6, 18)}` : "";
}

/** The plan of a shot in the place of its picture: its 3D layout, else who stands where, else its framing in words. */
export function ShotPlan({ show, id, label, line, actions, between }: { show: OlfShow; id: string; label: string; line: string; actions: ReactNode; between?: ReactNode }) {
  const shot = show.shots[id];
  return (
    <div className="olf-player" data-testid="shot-plan">
      <div className="olf-still-pic" data-frame={cardFrame(show, episodeOf(show, id))} tabIndex={0} role="group" aria-label={label} data-viewer="1">
        <div className="olf-cut-wide olf-plan">
          {layoutUrl(show, id) ? (
            <img src={layoutUrl(show, id)} alt="3D layout of this shot" data-testid="shot-preview-layout" />
          ) : shot.pills?.start.length ? (
            <PillFrame pills={shot.pills} />
          ) : (
            <span className="olf-preview-ph">
              <b>{framingShort(shot.camera)}</b>
            </span>
          )}
          <span className="olf-plan-tag">Plan of the shot · no picture yet</span>
        </div>
      </div>
      <div className="olf-cut-transport">
        <span className="olf-sound-line">
          <p>{line}</p>
        </span>
        {actions}
      </div>
      {between}
    </div>
  );
}

/**
 * The next render of the shot: `button` for the control row, with the price or with why it cannot start, and `box` below
 * it with the steps, the models and the question about money. A render that costs nothing starts with the first press.
 *
 * **Render for $0.04** comes in the place of the button that opens the question, so it takes no press for a moment: a
 * double click spends nothing. Bug fixed before a release (first occurrence, review of COREPRODUC-1012, each time in 2 of 2
 * browsers): the second click of a double click paid. A render that did not happen (`tools.refused`: a higher price, a
 * provider that failed) opens the question again, with the reason and the new price.
 *
 * Args:
 *   step: What to render (`nextRender`), or null; `again`: in place of a stale take.
 */
export function useNextStep({ show, id, step, tools, onIssues, onStage, onPlan }: { show: OlfShow; id: string; step: { kind: RenderKind; again: boolean } | null; tools: ShotTools; onIssues: () => void; onStage: () => void; /** To the talk of a plan; unset: it is beside the shot. */ onPlan?: () => void }): { button: ReactNode; box: ReactNode; open: boolean; close: () => void } {
  const kind = step?.kind || "keyframe";
  const [open, setOpen] = useState(false);
  const busy = Boolean(tools.busy);
  const refused = step && !busy && tools.refused?.kind === kind ? tools.refused : undefined;
  const close = () => {
    setOpen(false);
    if (refused) tools.onRefused?.(); // the reason is read
  };
  // Another step, or the start or end of a render, closes the question.
  const state = [step && kind, busy, tools.locked].join(" ");
  const spend = useSpend<OlfPlan>({
    show,
    id: `${id} ${kind}`,
    state,
    shot: id,
    kind,
    read: (models) => olf<OlfPlan>("/render", send("POST", { path: show.path, shot: id, kind, model: models[kind], dry_run: true })),
    confirm: async (models, total) => tools.onRender(kind, true, 1, models[kind], total),
    onReload: async () => undefined, // the page loads the show after a render
  });
  const { offer, plan, total, priced, picks, cost } = spend;
  useEffect(() => setOpen(Boolean(refused)), [state]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each state
  // The files of the show changed: a new price. The question stays open. Bug fixed before a release (found in a review):
  // it closed each time an agent changed another shot.
  useEffect(() => {
    if (step && !busy && !tools.locked) void spend.ask(spend.picked, refused);
  }, [state, show.stamp]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each state and stamp
  useEffect(() => {
    if (open) cost.current?.focus({ preventScroll: true }); // never the button that spends
  }, [open, cost]);
  if (!step) return { button: null, box: null, open: false, close };
  const words = kind === "keyframe" ? "Draw keyframe" : kind === "audio" ? "Render voice" : step.again ? "Render again" : "Render video";
  const faceless = openErrors(show) ? [] : undrawn(show); // they are drawn before the shots
  const follows = /needs a reference video/.test(offer?.error || ""); // the recording of its camera move, which only the stage makes
  const why = busy ? "" : faceless.length ? `${andList(faceless.map((row) => entryName(row)))} ${faceless.length === 1 ? "has" : "have"} no picture yet.` : tools.locked ? "This show has errors." : picks || !offer?.error ? "" : follows ? "Record the camera move of this shot first." : offer.error;
  const way = faceless.length && show.start && onPlan
    ? { words: "Open the talk", run: onPlan }
    : tools.locked
    ? { words: "Open World", run: onIssues }
    : offer?.connect
      ? { words: "Open Connect", run: () => void (topWindow().location.hash = "#keys") }
      : follows
        ? { words: "Stage in 3D", run: onStage }
        : null;
  const waits = busy || !offer || spend.busy === "price";
  const press = () => {
    if (waits) return;
    console.info("[shows] next step", { shot: id, kind, total });
    if (priced && !total && !plan?.own?.length) return tools.onRender(kind, false, 1, spend.picked[kind], 0);
    spend.arm();
    setOpen(true);
  };
  const button = (
    <span className="olf-next" data-wide={why ? "1" : undefined} data-testid="next-step">
      {why ? (
        <>
          <span className="olf-next-why" role="status" data-testid="plan-error">
            {why}
          </span>
          {way ? (
            <button type="button" className="run" onClick={way.run} data-testid="next-way">
              {way.words}
            </button>
          ) : null}
        </>
      ) : open ? (
        <>
          <button type="button" className="ghost olf-small" onClick={close} data-testid="next-cancel">
            Cancel
          </button>
          <SpendButtons spend={spend} connect={false} />
        </>
      ) : (
        <>
          {plan && priced && !busy ? (
            <span className="olf-next-price" data-testid="next-price">
              {costText(total, plan.own)}
            </span>
          ) : null}
          {/* `aria-disabled`: the button keeps the focus while the render runs. */}
          <button type="button" className="run" aria-disabled={waits} onClick={press} data-testid={`render-${kind}`}>
            {busy ? "Rendering…" : words}
          </button>
        </>
      )}
    </span>
  );
  const box = open ? (
    <div className="olf-next-box" data-testid="next-box">
      <PriceBox spend={spend} />
      {offer?.error || spend.error ? (
        <p className="olf-warn" role="alert">
          {spend.error || offer?.error}
        </p>
      ) : null}
    </div>
  ) : null;
  return { button, box, open, close };
}

/** The newest voice of a shot while it waits for a decision: hear it, then approve or reject it. */
export function VoiceLine({ show, take, off, onApprove, onReject }: { show: OlfShow; take: OlfTake; off: boolean } & Pick<ShotTools, "onApprove" | "onReject">) {
  const file = take.file && !mediaMissing(show, take);
  const name = takeName(take.id);
  const said = String(take.provenance?.prompt || "").split("\n").filter(Boolean).join(" ");
  const length = durationSeconds(take.duration);
  return (
    <div className="olf-voice-line" role="group" aria-label={`New voice ${name}`} data-testid="voice-line" data-take={take.id}>
      <VoiceButton key={take.id} show={show} take={take} />
      <span className="olf-voice-said" title={said || undefined}>
        <b>New voice {name}</b>
        {length ? ` · ${+length.toFixed(1)} s` : ""}
        {file ? (said ? ` · “${said}”` : "") : " · its file is missing"}
      </span>
      <button type="button" className="ghost olf-small" disabled={off} onClick={() => onReject(take)} data-testid="voice-reject">
        Reject
      </button>
      <button type="button" className="run olf-small" disabled={off || !file} onClick={() => onApprove(take)} data-testid="voice-approve">
        Approve
      </button>
    </div>
  );
}
