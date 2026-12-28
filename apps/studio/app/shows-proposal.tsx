"use client";

import { type ReactNode, type RefObject, useRef, useState } from "react";
import type { OlfCut, OlfGradeProposal, OlfProposal, OlfShow } from "../lib/shows";
import { gradeText, proposedClip } from "../lib/shows-grade";
import type { Grading } from "./shows-grade";
import { useKeptFocus } from "./shows-threads";
import { justMoved, pressedAt } from "./shows-view";
import { plainError } from "./ui/plain-text";

/** Ms after a save (or after a price arrives) in which the button does nothing: the second press of a double click is no Undo, and it spends nothing. */
export const ARM_MS = 400;

const STATE_WORDS: Record<OlfGradeProposal["state"], string> = {
  open: "Not in the film yet",
  in_film: "✓ In the film",
  stale: "The clip changed after this proposal",
};

/**
 * The frame of a card for what an agent proposes, below its words in a thread: a color or a new take.
 *
 * Args:
 *   what: What it proposes (`Color and light`); title: on which clip.
 *   live: A render works for it: a quiet dot beside its state.
 *   words: Its state, read out when it changes; a newer proposal in the thread is added here.
 *   error: Why the last press did nothing, else "".
 *   actions: Its buttons, or null when there is nothing to do.
 */
export function ProposalFrame({ root, what, title, proposal, busy, live, words, error, actions, children }: { root: RefObject<HTMLDivElement | null>; what: string; title: string; proposal: OlfProposal; busy: boolean; live?: boolean; words: string; error: string; actions: ReactNode; children: ReactNode }) {
  const { state, current } = proposal;
  return (
    <div ref={root} className="olf-proposal" role="group" aria-label={`${what}, ${title}`} aria-busy={busy} tabIndex={-1} data-state={state} data-current={current ? "1" : undefined} data-testid="proposal">
      <p className="olf-proposal-title">
        <b>{what}</b> · {title}
      </p>
      {children}
      {/* It stays in the page, so a change of the state is read out. */}
      <p className={`olf-small-text ${state === "in_film" ? "olf-direct-state status-approved" : "muted"}`} role="status" data-testid="proposal-state">
        {live ? <span className="olf-turn-dot" data-state="working" aria-hidden /> : null}
        {[words, current ? "" : "A newer proposal is in this thread"].filter(Boolean).join(" · ")}
      </p>
      <p className="olf-error" role="alert" data-testid="proposal-error">
        {error}
      </p>
      {actions ? <div className="olf-agent-setup-actions">{actions}</div> : null}
    </div>
  );
}

/**
 * The card of a color that an agent proposes, below its words in a thread (COREPRODUC-906): what
 * changes, on which clip, and if it is in the film. **Preview** shows it in the viewer and saves nothing;
 * **Use it** saves it with one press; **Undo** brings back the color from before. No cost.
 * The state comes from the cut with each read of the threads, so another tab's change shows here too.
 *
 * Args:
 *   place: The clip's shot in words (`Shot 03`).
 *   away: The clip is in the cut of another episode: only Preview, which goes there.
 *   cut: The saved cut of the open episode, with no preview; null while it loads.
 *   onPreview: Go to the clip in the viewer and open the color panel with the proposed grade.
 *   onCopy: The show is a read-only sample: Make a copy takes the place of Use it.
 */
export function ProposalCard({ proposal, place, away, show, cut, grading, copying, onCopy, onPreview }: { proposal: OlfGradeProposal; place: string; away: boolean; show: OlfShow; cut: OlfCut | null; grading: Grading; copying: boolean; onCopy?: () => void; onPreview: () => void }) {
  const { state, current, grade, before } = proposal;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState({ state, text: "" }); // a refusal is over when the state changes
  const armed = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  // A button can go with a poll (another tab used it, or the clip changed).
  useKeptFocus(root, () => root.current?.querySelector<HTMLElement>("button") || root.current);
  const clip = proposedClip(show, cut, proposal);
  const lost = Boolean(cut && !away && (!clip || clip.missing)); // nothing to show and nothing to change
  const back = state === "in_film";
  const title = `${place} · clip ${(clip?.index ?? proposal.clip.index) + 1}`;
  const canSave = current && !show.read_only && !away && state !== "stale" && !lost;
  const canPreview = current && !back && !lost && (state === "open" || Boolean(clip));
  const off = busy || grading.saving || !clip;
  const save = async () => {
    if (off || !clip || pressedAt() < armed.current || justMoved()) return;
    setBusy(true);
    setFailed({ state, text: "" });
    console.info("[shows] proposed color", back ? "undo" : "use", { clip: clip.index, take: clip.take, grade, before });
    const why = await grading.apply(clip, back ? before : grade, back);
    armed.current = performance.now() + ARM_MS;
    setBusy(false);
    if (why) setFailed({ state, text: plainError(why) }); // no connection, in plain words
  };
  const inPanel = grading.opened && grading.clip?.index === clip?.index; // the panel has the primary button then
  return (
    <ProposalFrame
      root={root}
      what="Color and light"
      title={title}
      proposal={proposal}
      busy={busy}
      words={`${current || back ? STATE_WORDS[state] : ""}${current && clip?.missing ? " · This clip has no file" : ""}`}
      error={failed.text && failed.state === state ? `Not saved: ${failed.text}` : ""}
      actions={
        canSave || canPreview ? (
          <>
            {/* One button for Use it and Undo, so the focus stays on it. A held key is one press. */}
            {canSave ? (
              <button type="button" className={`${back || inPanel ? "ghost" : "run"} olf-small`} aria-disabled={off} onClick={() => void save()} onKeyDown={(event) => event.repeat && event.preventDefault()} data-testid="proposal-use">
                {busy ? "Saving…" : back ? "Undo" : "Use it"}
              </button>
            ) : show.read_only && onCopy && state === "open" ? (
              <button type="button" className={`${inPanel ? "ghost" : "run"} olf-small`} aria-disabled={copying} title="This sample is read-only" onClick={() => copying || onCopy()} data-testid="proposal-copy">
                {copying ? "Copying…" : "Make a copy to use it"}
              </button>
            ) : null}
            {canPreview ? (
              <button type="button" className="ghost olf-small" aria-disabled={grading.saving} onClick={() => grading.saving || onPreview()} data-testid="proposal-preview">
                Preview
              </button>
            ) : null}
          </>
        ) : null
      }
    >
      <p data-testid="proposal-change">
        {gradeText(grade) || "Its own color again"}
        {before ? <span className="muted"> · before: {gradeText(before)}</span> : null}
      </p>
    </ProposalFrame>
  );
}
