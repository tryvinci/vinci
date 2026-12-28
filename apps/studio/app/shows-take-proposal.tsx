"use client";

import { useRef } from "react";
import { type OlfClip, type OlfPlan, type OlfShow, type OlfTakeProposal, andList, costText, mediaMissing, takeName, words } from "../lib/shows";
import { type TakePair, proposalShot, takeChanges } from "../lib/shows-take";
import { AWAITING_EVENT } from "./approvals";
import { olf, send } from "./shows-api";
import { ProposalFrame } from "./shows-proposal";
import { ChangeList, PriceBox, SpendButtons, press, useSpend } from "./shows-spend";
import { VoiceButton } from "./shows-sounds";
import { useKeptFocus } from "./shows-threads";
import { plainError, runProblem } from "./ui/plain-text";

/** The dry run of a proposed take: no `plan` when the take renders already, or is made. */
type Priced = OlfPlan & { stale?: string[] };

/**
 * The card of a new take that an agent proposes, below its words in a thread (COREPRODUC-911): what
 * changes in the shot, its exact price, the render, and the new take in the film.
 *
 * Money: `shows-spend.tsx`. The state comes with each read of the threads: the page can be left during a render,
 * and two tabs agree.
 *
 * Args:
 *   thread, id: The thread, and the message with the proposal.
 *   place: The clip's shot in words (`Shot 03`).
 *   away: The clip is in the cut of another episode: the card only goes there (`onGo`).
 *   here: The page is the one of the shot, where the director decides about a new voice.
 *   clip: The clip in the cut on the page; undefined while that is another version of the cut.
 *   onUse: Put a take in the film for this clip only: "" or why not.
 *   onCompare: Show the new take in the viewer, in the place of the old one.
 *   onShow: The next picture of a shot (it has no clip): show it on the shot's page, where the director approves it. A voice
 *     plays in the card.
 *   onReload: Read the threads now.
 *   onCopy: The show is a read-only sample: Make a copy takes the place of the price.
 */
export function TakeCard({ proposal, thread, id, place, away, here, show, clip, copying, onCopy, onUse, onCompare, onShow, onGo, onReload }: { proposal: OlfTakeProposal; thread: string; id: string; place: string; away: boolean; here: boolean; show: OlfShow; clip?: OlfClip; copying: boolean; onCopy?: () => void; onUse: (clip: number, take: string) => Promise<string>; onCompare: () => void; onShow: () => void; onGo: () => void; onReload: () => Promise<void> }) {
  const { state, current, why, new_take: made } = proposal;
  const old = proposal.clip?.take || proposal.last || "";
  const kind = proposal.makes || show.takes[old]?.kind || "video";
  const body = (models: Record<string, string>) => ({ path: show.path, thread, message: id, model: models[kind] || undefined, keyframe_model: (kind !== "keyframe" && models.keyframe) || undefined });
  const spend = useSpend<Priced>({
    show,
    id,
    state,
    shot: proposalShot(proposal),
    kind,
    read: (models) => olf<Priced>("/retake", send("POST", { ...body(models), dry_run: true })),
    confirm: (models, max) => olf("/retake", send("POST", { ...body(models), max_total: max })),
    onReload,
  });
  const { busy, offer, plan, total, priced } = spend;
  const root = useRef<HTMLDivElement>(null);
  // The price takes the focus from See the price, never the button that spends.
  useKeptFocus(root, () => spend.cost.current || root.current);
  const [now, next] = [takeName(old), made ? takeName(made) : ""];
  const take = made ? show.takes[made] : undefined;
  const back = state === "in_film";
  const title = proposal.clip ? `${place} · clip ${(proposal.at?.clip ?? proposal.clip.index) + 1}` : place;
  const plays = proposal.clip ? ` The film still plays ${now}.` : ""; // else the film has nothing to do with it
  const asks = current && (state === "open" || state === "failed");
  const trouble = state === "failed" ? runProblem(why) : null;
  const swaps = current && Boolean(proposal.clip) && Boolean(take && !mediaMissing(show, take)) && (state === "ready" || back);
  const use = async () => {
    if (!clip || !made) return;
    console.info("[shows] proposed take", back ? "undo" : "use in film", { clip: clip.index, take: back ? old : made });
    const refused = await spend.save(() => onUse(clip.index, back ? old : made));
    // The engine's words are for its file: the director asks for another trim here (COREPRODUC-1023).
    const trim = /\bkeeps \S+: (.+)\. Change the trim/.exec(refused)?.[1];
    if (trim) spend.say(`${words(trim)}. Ask here for a trim that fits.`);
    else if (refused) spend.say(`Not saved: ${plainError(refused)}`);
  };

  const later = "You can leave this page.";
  const status = {
    open: "Not rendered yet",
    rendering: why || `Rendering…${plays} ${later}`,
    ready: `${next} is ready${take?.stale ? ", but the shot changed after it, so they do not match" : ""}.${plays || (kind === "audio" ? " Approve or reject it below the picture of the shot." : " Approve it in ⋯ of the shot.")}`,
    approved: `✓ ${next} is approved`,
    rejected: `${next} is rejected`,
    in_film: "✓ In the film",
    failed: `No new take: ${trouble?.text || "the render failed."}`,
    stale: `The ${proposal.clip ? "clip" : "shot"} or its directions changed after this proposal`,
  }[state];
  const connect = asks && (offer ? offer.connect : trouble?.action === "connect");
  return (
    <ProposalFrame
      root={root}
      what={proposal.clip ? "New take" : `New ${kind === "audio" ? "voice" : kind}`}
      title={title}
      proposal={proposal}
      busy={Boolean(busy)}
      live={state === "rendering" && !why}
      words={!current && !back && state !== "approved" ? "" : asks && priced ? `The price is ${costText(total, plan?.own)}. Nothing is spent yet.` : status}
      error={spend.error || (asks && offer?.error) || ""}
      actions={
        !current ? null : made && !proposal.clip && !away && kind === "audio" ? (
          <>
            {take ? <VoiceButton key={made} show={show} take={take} named /> : null}
            {here || state !== "ready" ? null : (
              <button type="button" className="run olf-small" onClick={onGo} data-testid="proposal-go">
                Go to {place}
              </button>
            )}
          </>
        ) : made && !proposal.clip && !away ? (
          <button type="button" className={`${state === "ready" ? "run" : "ghost"} olf-small`} onClick={onShow} data-testid="proposal-show">
            Show {next}
          </button>
        ) : away ? (
          state === "stale" ? null : (
            <button type="button" className="ghost olf-small" onClick={onGo} data-testid="proposal-go">
              Go to {place}
            </button>
          )
        ) : asks ? (
          show.read_only ? (
            onCopy ? (
              <button type="button" className="run olf-small" aria-disabled={copying} title="This sample is read-only" onClick={() => copying || onCopy()} data-testid="proposal-copy">
                {copying ? "Copying…" : "Make a copy to render it"}
              </button>
            ) : null
          ) : (
            <SpendButtons spend={spend} connect={Boolean(connect)} />
          )
        ) : state === "rendering" && proposal.run ? (
          <button type="button" className="run olf-small" onClick={() => window.dispatchEvent(new CustomEvent(AWAITING_EVENT, { detail: proposal.run }))} data-testid="proposal-cost">
            Open Cost report
          </button>
        ) : swaps ? (
          <>
            {/* One button for Use in film and Undo, so the focus stays on it. */}
            {show.read_only ? null : (
              <button type="button" className={`${back ? "ghost" : "run"} olf-small`} aria-disabled={Boolean(busy) || !clip} onClick={() => void use()} {...press} data-testid="proposal-use">
                {busy === "cut" ? "Saving…" : back ? "Undo" : "Use in film"}
              </button>
            )}
            <button type="button" className="ghost olf-small" onClick={onCompare} data-testid="proposal-compare">
              Compare {now} and {next}
            </button>
          </>
        ) : null
      }
    >
      <ChangeList changes={takeChanges(show, proposal)}>
        {Object.keys(proposal.changes).length ? null : <li>The shot as it is written.</li>}
        {proposal.new_keyframe ? <li data-testid="proposal-keyframe">It draws a new first picture too.</li> : null}
        {"duration" in proposal.changes && proposal.clip?.out ? <li data-testid="proposal-trim-stays">This clip has a trim, so it keeps its length in the film. Ask here to change the trim.</li> : null}
      </ChangeList>
      {asks && !away ? (
        <PriceBox spend={spend}>
          {offer?.plan?.stale?.length ? (
            <p className="muted" data-testid="take-stale">
              After it, {andList(offer.plan.stale.map(takeName))} {offer.plan.stale.length === 1 ? "shows" : "show"} as stale: the shot has new directions then.
            </p>
          ) : null}
        </PriceBox>
      ) : null}
      {swaps && take?.status !== "approved" ? (
        <p className="muted olf-small-text" data-testid="take-approval">
          {back ? `${next} is not approved yet.` : "Use in film changes only this clip and approves nothing."} Approve {next} on its shot page, as every take.
        </p>
      ) : null}
    </ProposalFrame>
  );
}

/** Below the picture while the director compares two takes of a clip: which one is on screen, and the other one at the same second. */
export function CompareLine({ pair, shown, inFilm, onShow, onClose }: { pair: TakePair; shown: string; /** The take that the cut plays. */ inFilm?: string; onShow: (take: string) => void; onClose: () => void }) {
  const other = shown === pair.made ? pair.old : pair.made;
  return (
    <div className="olf-grade-line" data-on="" role="group" aria-label="Compare two takes" data-testid="compare">
      <span role="status">
        <b>{takeName(shown)}</b> {shown === pair.made ? "new" : "old"}
        {inFilm === shown ? " · in the film" : ""}
      </span>
      <button type="button" className="ghost olf-small" title="The same second of the clip" onClick={() => onShow(other)} data-testid="compare-other">
        Show {takeName(other)}
      </button>
      <button type="button" className="olf-x" aria-label="Stop comparing" onClick={onClose} data-testid="compare-close">
        <span aria-hidden>×</span>
      </button>
    </div>
  );
}
