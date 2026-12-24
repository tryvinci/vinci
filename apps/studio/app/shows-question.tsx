"use client";

import { useRef, useState } from "react";
import { type OlfThread, offeredAgent } from "../lib/shows";
import { answerText, openQuestion } from "../lib/shows-activity";
import { message } from "./shows-api";
import { type Threads, useKeptFocus } from "./shows-threads";
import "./shows-activity.css";

/** A new message ID: the same answer sent twice (a retry) writes one message. */
const newId = () => `m-${[...crypto.getRandomValues(new Uint8Array(6))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/**
 * The question card of an agent (`vinci.olf_ask`, COREPRODUC-913), directly above the composer, as the
 * pending-input card of T3 Code: pick an option or write an answer (one clears the other), then Submit
 * answers. The answer is the director's message and starts the agent's next turn, as a reply does. It never
 * approves a take, confirms a price or starts a render. It folds to "1 question".
 *
 * Args:
 *   threads: the page's threads.
 *   ids: the open threads of this page; their helpers' questions count too. A folded one says "Needs you" on its row.
 */
export function QuestionCard({ threads, ids }: { threads: Threads; ids: readonly string[] }) {
  const mine = new Set<string>();
  const add = (id: string) => void (mine.has(id) || (mine.add(id), threads.tree.kids.get(id)?.forEach((kid) => add(kid.id))));
  ids.forEach(add);
  const open = openQuestion(threads.threads.filter((thread) => mine.has(thread.id)));
  const root = useRef<HTMLDivElement>(null);
  // The card goes with its answer: the focus goes to the composer, but a touch does not open the keyboard.
  useKeptFocus(root, () => (window.matchMedia("(pointer: coarse)").matches ? null : document.querySelector<HTMLElement>('[data-testid="composer-text"]')));
  return (
    <div style={{ display: "contents" }} ref={root}>
      {open ? <Card key={open.row.id} threads={threads} thread={open.thread} row={open.row} /> : null}
    </div>
  );
}

function Card({ threads, thread, row }: { threads: Threads; thread: OlfThread; row: NonNullable<ReturnType<typeof openQuestion>>["row"] }) {
  const questions = row.questions;
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState<string[]>([]);
  const [folded, setFolded] = useState(false);
  const turn = useRef<HTMLButtonElement>(null); // Fold, or the pill: one takes the place and the focus of the other
  const fold = (next: boolean) => {
    setFolded(next);
    window.requestAnimationFrame(() => turn.current?.focus());
  };
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [id] = useState(newId);
  const answers = questions.map((_, n) => typed[n]?.trim() || picked[n] || "");
  const text = answerText(questions, answers);
  const count = `${questions.length} question${questions.length === 1 ? "" : "s"}`;
  const set = (list: string[], n: number, value: string) => Object.assign([...list], { [n]: value });
  const submit = async () => {
    if (!text || busy) return;
    setBusy(true);
    setFailed("");
    try {
      await threads.post({ thread: thread.id, parts: [text], cites: [], files: [], episode: "", id });
      console.info("[question] answered", { thread: thread.id, question: row.id, typed: typed.filter(Boolean).length });
      const agent = threads.agents.find((one) => one.ready && one.id === offeredAgent(threads.agents, thread, threads.turns[thread.id], threads.remembered));
      if (agent) void threads.start(thread.id, agent);
    } catch (err) {
      setFailed(message(err)); // the answer stays, and a second press sends the same message
      console.warn("[question] the answer was not sent", { thread: thread.id, error: message(err) });
    } finally {
      setBusy(false);
    }
  };
  if (folded)
    return (
      <button type="button" className="olf-question-pill" ref={turn} aria-expanded={false} onClick={() => fold(false)} data-testid="question-pill">
        {count}
      </button>
    );
  return (
    <section className="olf-question" aria-label={`${row.by.name} asks`} data-testid="question-card">
      <header>
        <b>{count}</b>
        <span className="muted">{row.by.name}</span>
        <button type="button" className="olf-x" aria-label="Fold the question" ref={turn} aria-expanded onClick={() => fold(true)} data-testid="question-fold">
          <span aria-hidden>⌄</span>
        </button>
      </header>
      {questions.map((one, n) => (
        <fieldset key={n}>
          <legend>{one.question}</legend>
          {one.options.map((option) => (
            <label key={option.label} className="olf-question-option" data-testid="question-option">
              <input type="radio" name={`${row.id}-${n}`} checked={!typed[n]?.trim() && picked[n] === option.label} onChange={() => busy || (setPicked(set(picked, n, option.label)), setTyped(set(typed, n, "")))} />
              <b>{option.label}</b>
              {option.detail ? <span>{option.detail}</span> : null}
            </label>
          ))}
          <input
            className="olf-input"
            readOnly={busy} // not disabled: a disabled field loses the focus
            value={typed[n] || ""}
            onChange={(event) => (setTyped(set(typed, n, event.target.value)), setPicked(set(picked, n, "")))}
            onKeyDown={(event) => event.key === "Enter" && (event.preventDefault(), void submit())}
            placeholder="Or write your answer"
            aria-label={`Your answer: ${one.question}`}
            maxLength={2000}
            data-testid="question-text"
          />
        </fieldset>
      ))}
      {failed ? (
        <p className="olf-error" role="alert" data-testid="question-error">
          {failed}
        </p>
      ) : null}
      <footer>
        <span className="muted olf-small-text">It approves nothing and spends nothing.</span>
        <button type="button" className="run olf-small" disabled={!text} aria-disabled={busy} onClick={() => void submit()} data-testid="question-submit">
          {busy ? "Sending…" : "Submit answers"}
        </button>
      </footer>
    </section>
  );
}
