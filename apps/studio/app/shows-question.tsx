"use client";

import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type OlfThread, offeredAgent, threadFamily } from "../lib/shows";
import { answerText, openQuestion } from "../lib/shows-activity";
import { message } from "./shows-api";
import { TemplateCards, askedTemplates } from "./shows-templates";
import { type Threads, byTouch, useKeptFocus } from "./shows-threads";
import { useKept } from "./ui/kept";
import "./shows-activity.css";

/** A new message ID: the same answer sent twice (a retry) writes one message. */
const newId = () => `m-${[...crypto.getRandomValues(new Uint8Array(6))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/**
 * The question card of an agent (`vinci.olf_ask`, COREPRODUC-913), directly above the composer, as the
 * pending-input card of T3 Code: pick an option, write words, or both ("On the sign" and the name of the shop), then Submit
 * answers. The answer is the director's message and starts the agent's next turn, as a reply does. It never
 * approves a take, confirms a price or starts a render. It folds to "1 question". The question which template a new show
 * has (`askedTemplates`) shows their pictures, with the agent's own choice on (COREPRODUC-1060).
 *
 * Args:
 *   threads: the page's threads.
 *   ids: the open threads of this page; their helpers' questions count too. A folded one says "Needs you" on its row.
 */
export function QuestionCard({ threads, ids }: { threads: Threads; ids: readonly string[] }) {
  const open = openQuestion(threadFamily(threads.threads, threads.tree, ids));
  return <Popup>{open ? <Card key={open.row.id} threads={threads} thread={open.thread} row={open.row} /> : null}</Popup>;
}

/** The place of a popup above the composer. It goes with its answer: the focus goes to the composer, but a touch does not open the keyboard. */
export function Popup({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useKeptFocus(root, () => (byTouch() ? null : document.querySelector<HTMLElement>('[data-testid="composer-text"]')));
  return (
    <div style={{ display: "contents" }} ref={root}>
      {children}
    </div>
  );
}

/**
 * The frame of a popup: what it asks, who asks, and ⌄, which folds it to a pill with the same words, so the person can read
 * the talk. What was chosen in it stays.
 *
 * Args:
 *   id: The message that asks. label: Its name for a screen reader. kind: For the tests and the styles.
 *   foot: Its buttons.
 */
export function PopupFrame({ root, id, title, from, label, kind, foot, children }: { root?: RefObject<HTMLElement | null>; id: string; title: string; from: ReactNode; label: string; kind: "question" | "step" | "template"; foot: ReactNode; children: ReactNode }) {
  const [folded, setFolded] = useKept(`folded:${id}`, false);
  const turn = useRef<HTMLButtonElement>(null); // Fold, or the pill: one takes the place and the focus of the other
  const fold = (next: boolean) => {
    setFolded(next);
    window.requestAnimationFrame(() => turn.current?.focus());
  };
  if (folded)
    return (
      <button type="button" className="olf-question-pill" ref={turn} aria-expanded={false} onClick={() => fold(false)} data-testid={`${kind}-pill`}>
        {title}
      </button>
    );
  return (
    <section ref={root} className="olf-question" data-kind={kind} aria-label={label} data-testid={`${kind}-card`}>
      <header>
        <b>{title}</b>
        <span className="muted">{from}</span>
        <button type="button" className="olf-x" aria-label={`Fold the ${kind}`} ref={turn} aria-expanded onClick={() => fold(true)} data-testid={`${kind}-fold`}>
          <span aria-hidden>⌄</span>
        </button>
      </header>
      {children}
      <footer>{foot}</footer>
    </section>
  );
}

/** The answers so far are a draft, as the words of the composer: a reload or a look at another page does not lose them. */
type Answers = { picked: string[]; typed: string[] };
const answersKey = (question: string) => `vinci-shows-answers:${question}`;
function keptAnswers(question: string): Answers {
  const none: Answers = { picked: [], typed: [] };
  try {
    return { ...none, ...(JSON.parse(window.sessionStorage.getItem(answersKey(question)) || "{}") as Partial<Answers>) };
  } catch {
    return none; // no storage, or a damaged draft
  }
}

function Card({ threads, thread, row }: { threads: Threads; thread: OlfThread; row: NonNullable<ReturnType<typeof openQuestion>>["row"] }) {
  const questions = row.questions;
  const [{ picked, typed }, setAnswers] = useState(() => keptAnswers(row.id));
  useEffect(() => {
    try {
      window.sessionStorage.setItem(answersKey(row.id), JSON.stringify({ picked, typed }));
    } catch {
      // no storage: the answers live while the card does
    }
  }, [row.id, picked, typed]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [id] = useState(newId);
  // Both count. Bug fixed (since COREPRODUC-913, found in the first real test, 0 reports): words took the option away, and an
  // agent writes options that need words: "On the sign: write the name here".
  const answers = questions.map((_, n) => [picked[n], typed[n]?.trim()].filter(Boolean).join(": "));
  const templates = askedTemplates(questions);
  const template = templates.find((one) => one.name === picked[0]) || templates[0];
  const text = answerText(questions, template ? [template.name] : answers);
  const count = `${questions.length} question${questions.length === 1 ? "" : "s"}`;
  const set = (list: string[], n: number, value: string) => Object.assign([...list], { [n]: value });
  const submit = async () => {
    if (!text || busy) return;
    setBusy(true);
    setFailed("");
    try {
      await threads.post({ thread: thread.id, parts: [text], cites: [], files: [], episode: "", id });
      window.sessionStorage.removeItem(answersKey(row.id));
      console.info("[question] answered", { thread: thread.id, question: row.id, typed: typed.filter(Boolean).length });
      const agents = await threads.listed(); // the answer can be there before them
      const agent = agents.find((one) => one.ready && one.id === offeredAgent(agents, thread, threads.turns[thread.id], threads.remembered));
      if (agent) void threads.start(thread.id, agent);
    } catch (err) {
      setFailed(message(err)); // the answer stays, and a second press sends the same message
      console.warn("[question] the answer was not sent", { thread: thread.id, error: message(err) });
    } finally {
      setBusy(false);
    }
  };
  if (template)
    return (
      <PopupFrame
        id={row.id}
        kind="template"
        title={questions[0].question}
        from={row.by.name}
        label={`${row.by.name} asks`}
        foot={
          <>
            <span className="muted olf-small-text">Or write it in your words below.</span>
            <button type="button" className="run olf-small" aria-disabled={busy} onClick={() => void submit()} data-testid="template-submit">
              {busy ? "Sending…" : `Make ${template.thing}`}
            </button>
          </>
        }
      >
        <TemplateCards list={templates} chosen={template.id} onChoose={(id) => busy || setAnswers({ picked: [templates.find((one) => one.id === id)?.name || template.name], typed })} />
        {failed ? (
          <p className="olf-error" role="alert" data-testid="question-error">
            {failed}
          </p>
        ) : null}
      </PopupFrame>
    );
  return (
    <PopupFrame
      id={row.id}
      kind="question"
      title={count}
      from={row.by.name}
      label={`${row.by.name} asks`}
      foot={
        <>
          <span className="muted olf-small-text">It approves nothing and spends nothing.</span>
          <button type="button" className="run olf-small" disabled={!text} aria-disabled={busy} onClick={() => void submit()} data-testid="question-submit">
            {busy ? "Sending…" : "Submit answers"}
          </button>
        </>
      }
    >
      {questions.map((one, n) => (
        <fieldset key={n}>
          <legend>{one.question}</legend>
          {one.options.map((option) => (
            <label key={option.label} className="olf-question-option" data-testid="question-option">
              <input
                type="radio"
                name={`${row.id}-${n}`}
                checked={picked[n] === option.label}
                onChange={() => busy || setAnswers({ picked: set(picked, n, option.label), typed })}
                onClick={() => busy || picked[n] !== option.label || setAnswers({ picked: set(picked, n, ""), typed })} // a second press takes it back
                onKeyUp={(event) => {
                  // The space bar on a chosen radio is no click in a browser. Here it is the same second press.
                  if (event.key !== " " || busy || picked[n] !== option.label) return;
                  event.preventDefault();
                  setAnswers({ picked: set(picked, n, ""), typed });
                }}
              />
              <b>{option.label}</b>
              {option.detail ? <span>{option.detail}</span> : null}
            </label>
          ))}
          <input
            className="olf-input"
            readOnly={busy} // not disabled: a disabled field loses the focus
            value={typed[n] || ""}
            onChange={(event) => setAnswers({ picked, typed: set(typed, n, event.target.value) })}
            onKeyDown={(event) => event.key === "Enter" && (event.preventDefault(), void submit())}
            placeholder={picked[n] ? "Add your words" : "Or write your answer"}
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
    </PopupFrame>
  );
}
