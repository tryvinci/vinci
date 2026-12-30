"use client";

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type OlfShow, type OlfStep, price } from "../lib/shows";
import { titleOf } from "../lib/shows-markdown";
import { type OpenStep, budgetAmount, stepTitle } from "../lib/shows-step";
import { BudgetFields } from "./shows-alone";
import { message, olf, send } from "./shows-api";
import { ARM_MS } from "./shows-proposal";
import { PopupFrame } from "./shows-question";
import { press } from "./shows-spend";
import { NOTE_EVENT, type Threads, threadStand } from "./shows-threads";
import { justMoved, pressedAt } from "./shows-view";
import { useKept } from "./ui/kept";
import { plainError } from "./ui/plain-text";
import "./shows-step.css";

/**
 * The threads that an agent proposes (`vinci.olf_propose`, COREPRODUC-1060): work that can go on at the same time, a scene
 * or a film for each. The agent proposes and the director starts, as with a plan in T3 Code. Nothing is paid here: each
 * thread offers its own steps, or the budget pays for them.
 */

type Proposed = Extract<OlfStep, { kind: "start" }>;

/** The words of a row: the first two lines, and **More** when there are more of them. `whole`: what More shows in their place; `more`: it says more than they do. */
export function Folded({ title, text, whole, more = false, open, onFold }: { title: string; text: string; whole?: ReactNode; more?: boolean; open: boolean; onFold: () => void }) {
  const root = useRef<HTMLParagraphElement>(null);
  const [long, setLong] = useState(open);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || open) return;
    const watch = new ResizeObserver(() => setLong(el.scrollHeight > el.clientHeight + 1));
    watch.observe(el);
    return () => watch.disconnect();
  }, [open, text]);
  return (
    <>
      {open && whole ? (
        whole
      ) : (
        <p ref={root} className={open ? undefined : "is-short"}>
          {text}
        </p>
      )}
      {long || more ? (
        <button type="button" className="olf-link olf-small-text" aria-expanded={open} aria-label={`${open ? "Less" : "More"} of ${title}`} onClick={onFold} data-testid="propose-more">
          {open ? "Less" : "More"}
        </button>
      ) : null}
    </>
  );
}

/**
 * The popup of the proposed threads: each one with its task and about what it costs, and a box to leave it out.
 *
 * Args:
 *   from: Who proposes them.
 */
export function ProposeCard({ show, threads, one: { thread, row }, step, from }: { show: OlfShow; threads: Threads; one: OpenStep; step: Proposed; from: ReactNode }) {
  const [off, setOff] = useKept<readonly number[]>(`off:${row.id}`, []); // the ones that the director leaves out
  const [open, setOpen] = useKept<readonly number[]>(`open:${row.id}`, []); // the tasks that show all their words
  const [about, setAbout] = useKept<readonly (number | null)[] | null>(`about:${row.id}`, null);
  const [budgeting, setBudgeting] = useKept(`budgeting:${row.id}`, false);
  const [alone, setAlone] = useKept(`alone:${row.id}`, false);
  const [limit, setLimit] = useKept(`limit:${row.id}`, "");
  const [busy, setBusy] = useState<"" | "yes" | "no">("");
  const [failed, setFailed] = useState("");
  const armed = useRef(0);
  const ask = <Answer,>(body: object) => olf<Answer>("/step", send("POST", { path: show.path, thread: thread.id, message: row.id, ...body }));
  useEffect(() => {
    armed.current = performance.now() + ARM_MS; // it can come below a pointer that presses
    if (!about) void ask<{ about: (number | null)[] }>({ dry_run: true }).then((answer) => setAbout(answer.about), (err) => console.warn("[shows] no estimate for the proposed threads", { message: row.id, error: message(err) }));
  }, [row.id]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each proposal
  const wanted = step.threads.flatMap((_, n) => (off.includes(n) ? [] : [n]));
  const total = wanted.reduce((sum, n) => sum + (about?.[n] || 0), 0);
  const amount = budgetAmount(limit, alone);
  const { budget } = threads.allowed;
  const left = budget && Math.max(0, budget.limit - budget.used);
  const flip = (list: readonly number[], n: number) => (list.includes(n) ? list.filter((other) => other !== n) : [...list, n]);
  /** Start the chosen ones, or Not now. */
  const answer = async (which: "yes" | "no") => {
    if (busy || pressedAt() < armed.current || justMoved()) return;
    setBusy(which);
    setFailed("");
    try {
      const away = which === "yes" && budgeting && alone; // then the press starts all of them, or the ones that work already go on
      if (which === "yes" && budgeting && !away) await threads.allowed.set(amount); // first: it pays from their first step
      if (!away || off.length) await ask(which === "yes" ? { threads: wanted } : { decline: true });
      if (away) await threads.allowed.set(amount, true, thread.id);
      console.info("[shows] proposed threads answered", { message: row.id, started: which === "yes" ? wanted.length : 0, budget: budgeting ? amount : null, alone });
      window.dispatchEvent(new Event(NOTE_EVENT)); // Activity reads its list now
    } catch (err) {
      setFailed(plainError(message(err)));
      console.warn("[shows] the proposed threads were not answered", { message: row.id, error: message(err) });
    }
    await threads.reload(); // it goes, also when another window answered it
    setBusy("");
  };
  const starts = `Start ${wanted.length}`;
  return (
    <PopupFrame
      id={row.id}
      kind="step"
      title={stepTitle(show, step)}
      from={from}
      label={`${row.by.name} proposes: ${stepTitle(show, step)}`}
      foot={
        budgeting ? (
          <>
            <button type="button" className="ghost olf-small" onClick={() => setBudgeting(false)} data-testid="budget-back">
              Back
            </button>
            <button type="button" className="run olf-small" aria-disabled={amount === null || Boolean(busy)} onClick={() => void (amount !== null && answer("yes"))} {...press} data-testid="budget-set">
              {busy ? "Starting…" : alone ? "Go on without me" : amount ? `Set ${price(amount)} and ${starts.toLowerCase()}` : "Set the budget"}
            </button>
          </>
        ) : (
          <>
            {total && wanted.length ? (
              <button type="button" className="olf-link olf-offer-budget" onClick={() => setBudgeting(true)} data-testid="step-budget">
                {budget ? "Change the budget" : "Set a budget"}
              </button>
            ) : null}
            <button type="button" className="ghost olf-small" aria-disabled={Boolean(busy)} onClick={() => void answer("no")} {...press} data-testid="step-no">
              {busy === "no" ? "Closing…" : "Not now"}
            </button>
            <button type="button" className="run olf-small" aria-disabled={!wanted.length || Boolean(busy)} onClick={() => void (wanted.length && answer("yes"))} {...press} data-testid="step-start">
              {busy === "yes" ? "Starting…" : starts}
            </button>
          </>
        )
      }
    >
      {budgeting ? (
        <BudgetFields id={row.id} least={total} limit={limit} onLimit={setLimit} alone={alone} onAlone={setAlone}>
          {`They then make things without a question, until it is used up. These threads need about ${price(total)}.`}
        </BudgetFields>
      ) : (
        <div className="olf-offer-box">
          <ul className="olf-propose">
            {step.threads.map(({ title, text }, n) => {
              const cost = about?.[n];
              return (
                <li key={n} data-off={off.includes(n) || undefined} data-testid="propose-row">
                  <label>
                    <input type="checkbox" checked={!off.includes(n)} onChange={() => busy || setOff(flip(off, n))} />
                    <b>{title}</b>
                    {cost ? <span className="muted">about {price(cost)}</span> : null}
                  </label>
                  <Folded title={title} text={text} open={open.includes(n)} onFold={() => setOpen(flip(open, n))} />
                </li>
              );
            })}
          </ul>
          <p className="muted olf-small-text" data-testid="propose-money">{left === null ? "Each thread asks you before it spends." : `Your budget pays for them: ${price(left)} left of ${price(budget?.limit)}.`}</p>
        </div>
      )}
      {failed ? (
        <p className="olf-error" role="alert" data-testid="step-error">
          {failed}
        </p>
      ) : null}
    </PopupFrame>
  );
}

/** The threads of an answered proposal, in the talk: how each one stands now, and a press opens it. */
export function Started({ threads, step }: { threads: Threads; step: Proposed }) {
  return (
    <ul className="olf-begun" data-testid="step-threads">
      {step.threads.map(({ title }, n) => {
        const id = step.made[n];
        const thread = threads.threads.find((one) => one.id === id);
        const stand = thread && threadStand(thread, threads);
        return (
          <li key={n}>
            {thread && stand ? (
              <button type="button" onClick={() => threads.goTo(thread.id, "thread")} data-testid="step-thread-open" data-thread={thread.id}>
                <b>{titleOf(thread)}</b>
                <span className="olf-stand" data-tone={stand.tone}>
                  {stand.words}
                </span>
              </button>
            ) : (
              <p>
                <span>{title}</span> <span className="muted">{id ? "Deleted" : "Not started"}</span>
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
