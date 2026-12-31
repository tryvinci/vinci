"use client";

import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { type OlfShow, price } from "../lib/shows";
import { type OpenStep, stepTitle } from "../lib/shows-step";
import { uploadForm } from "../lib/projects";
import { message, olf, send } from "./shows-api";
import { useConnect } from "./shows-connect";
import { PopupFrame } from "./shows-question";
import { ARM_MS } from "./shows-proposal";
import { press } from "./shows-spend";
import { NOTE_EVENT, type Threads } from "./shows-threads";
import { justMoved, pressedAt } from "./shows-view";
import { plainError } from "./ui/plain-text";

/**
 * What an agent asks for in the talk and only the person answers (COREPRODUC-1089): to delete something, to choose the file of a
 * show, and to pay for something that is no shot of the show. A provider has a card of its own (`shows-connect.tsx`).
 */

type Props = { show: OlfShow; threads: Threads; one: OpenStep; from: ReactNode; /** The words of the agent, when they are not on this page. */ said: ReactNode };

/** The popup of one such step: its words, Not now, and the button that does it. `run` gives what the engine needs to hear. */
function Asks({ show, threads, one: { thread, row, step }, from, said, verb, ready = true, danger = false, main, run, children }: Props & { /** A button in place of the one that says yes. */ main?: ReactNode; verb: (busy: boolean) => string; ready?: boolean; danger?: boolean; run: () => Promise<object>; children: ReactNode }) {
  const [busy, setBusy] = useState<"" | "yes" | "no">("");
  const [failed, setFailed] = useState("");
  const [armed] = useState(() => performance.now() + ARM_MS); // the card can come below a finger that presses
  const answer = async (which: "yes" | "no") => {
    if (busy || (which === "yes" && !ready) || pressedAt() < armed || justMoved()) return;
    setBusy(which);
    setFailed("");
    try {
      const body = which === "yes" ? await run() : { decline: true };
      await olf("/step", send("POST", { path: show.path, thread: thread.id, message: row.id, ...body }));
      console.info("[shows] a question of the agent is answered", { message: row.id, kind: step.kind, yes: which === "yes" });
      window.dispatchEvent(new Event(NOTE_EVENT)); // Activity reads its list now
    } catch (err) {
      setFailed(plainError(message(err)));
      console.warn("[shows] the question of the agent is still open", { message: row.id, error: message(err) });
    }
    await threads.reload(); // it goes, also when another window answered it
    setBusy("");
  };
  return (
    <PopupFrame
      id={row.id}
      kind="step"
      title={stepTitle(show, step) + (danger ? "?" : "")}
      from={from}
      label={`${row.by.name} asks: ${stepTitle(show, step)}`}
      foot={
        <>
          <button type="button" className="ghost olf-small" aria-disabled={Boolean(busy)} onClick={() => void answer("no")} {...press} data-testid="step-no">
            {danger ? "Keep it" : "Not now"}
          </button>
          {main || (
            <button type="button" className={`run olf-small${danger ? " is-danger" : ""}`} aria-disabled={Boolean(busy) || !ready} onClick={() => void answer("yes")} {...press} data-testid="step-yes">
              {verb(busy === "yes")}
            </button>
          )}
        </>
      }
    >
      {said}
      {children}
      {failed ? (
        <p className="olf-error" role="alert" data-testid="step-error">
          {failed}
        </p>
      ) : null}
    </PopupFrame>
  );
}

/** What must go, and the one button that deletes it. It asks in every mode, also after **Go on without me**. */
export function DeleteCard(props: Props) {
  const { step } = props.one;
  const what = step.kind === "delete" ? step.what : [];
  const back = what.every((one) => one.id.startsWith("library/"));
  return (
    <Asks {...props} danger verb={(busy) => (busy ? "Deleting…" : what.length > 1 ? `Delete ${what.length}` : "Delete")} run={async () => ({})}>
      <div className="olf-offer-box">
        <ul className="olf-gone" data-testid="step-gone">
          {what.map(({ id, name, about }) => (
            <li key={id}>
              <b>{name}</b>
              {about ? <span className="muted">{about}</span> : null}
            </li>
          ))}
        </ul>
        <p className="muted olf-small-text">{back ? "You can restore it from the trash." : "You cannot take this back."}</p>
      </div>
    </Asks>
  );
}

/** The file of a show that the person chooses: it opens as a new show. */
export function ImportCard(props: Props) {
  const [file, setFile] = useState<File | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  return (
    <Asks
      {...props}
      ready={Boolean(file)}
      verb={(busy) => (busy ? "Opening…" : "Open the show")}
      run={async () => ({ imported: (await olf<{ path: string }>("/import", { method: "POST", body: uploadForm(file!) })).path })}
    >
      <p>
        <label htmlFor={id} className="ghost olf-small olf-file-pick">
          {file ? "Choose another file" : "Choose a .volf file"}
        </label>{" "}
        <input ref={field} id={id} type="file" className="sr-only" accept=".volf,.zip" onChange={(event) => setFile(event.target.files?.[0] || null)} data-testid="step-file" />
        <span className="muted">{file?.name || "Somebody made it with Export show."}</span>
      </p>
    </Asks>
  );
}

/** Something that is no shot of the show, for example a poster: what it is, the model and its price (`olf_create.py`). */
export function MakeCard(props: Props) {
  const { show, one: { thread, row, step } } = props;
  const [offer, setOffer] = useState<{ total: number; models: string[] } | null>(null);
  const [failed, setFailed] = useState("");
  const ask = useCallback(
    () =>
      olf<{ total: number; models: string[] }>("/step", send("POST", { path: show.path, thread: thread.id, message: row.id, dry_run: true })).then(
        (answer) => (setOffer(answer), setFailed("")),
        (err) => (setOffer(null), setFailed(plainError(message(err)))),
      ),
    [show.path, thread.id, row.id],
  );
  useEffect(() => void ask(), [ask]);
  const connect = /connected model/i.test(failed);
  const provider = useConnect({ wanted: "", active: connect, onDone: ask });
  const words = step.kind === "run" ? String(step.inputs.prompt || "") : "";
  return (
    <Asks {...props} ready={Boolean(offer)} main={connect ? provider.button : undefined} verb={(busy) => (busy ? "Starting…" : !offer ? "Checking the price…" : offer.total ? `Make it for ${price(offer.total)}` : "Make it")} run={async () => ({ max_total: offer?.total || 0 })}>
      <div className="olf-offer-box">
        {words ? <p className="olf-make-words">{words}</p> : null}
        {offer ? <p className="muted olf-small-text">{[...new Set(offer.models)].join(", ")}</p> : null}
        {connect ? <p>No provider is connected that can make this.</p> : failed ? <p className="olf-error" role="alert">{failed}</p> : null}
      </div>
      {connect ? provider.body : null}
    </Asks>
  );
}
