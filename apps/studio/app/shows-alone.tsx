"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { price } from "../lib/shows";
import { budgetAmount, budgetChoices } from "../lib/shows-step";
import { message, olf, send } from "./shows-api";
import { Popup } from "./shows-question";
import { press } from "./shows-spend";
import { More, NOTE_EVENT } from "./shows-threads";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { plainError } from "./ui/plain-text";
import "./shows-step.css";

/**
 * What the agents of a show may do with no question (COREPRODUC-1090), as the access of a thread in T3 Code: a chip in the
 * footer of the message field says it, and its menu changes it. It is for all threads of the show, because the money is.
 *
 * With **Go on without me** the director goes away: the agents pay from the budget, approve the takes that they find good,
 * and bring the work to its end. The press itself is a message of the director in the talk, so the work goes on at once.
 */

/** In dollars. `alone`: the agents go on without the director. */
export type Budget = { limit: number; used: number; alone?: boolean };

type Form = "budget" | "alone";

/** The budget of a show, the form that changes it, and how a choice is kept. */
export type Allowed = {
  budget: Budget | null;
  /** The open form: one for each choice that needs an amount. */
  form: "" | Form;
  open: (form: "" | Form) => void;
  /** The talks that wait for the director, while the form is open. */
  waits: readonly string[];
  /**
   * Keep a choice; throws the engine's words. A `limit` of null ends the budget. With `alone` the work goes on in `thread` (by
   * `agent`), and in each talk that waits for the director. `sends`: the director's own message comes next in that talk.
   */
  set: (limit: number | null, alone?: boolean, thread?: string, agent?: string, sends?: boolean) => Promise<void>;
};

/** `waits`: finds the talks that wait for the director. */
export function useAllowed(budget: Budget | null, set: Allowed["set"], waits: () => readonly string[] = () => []): Allowed {
  const [form, open] = useState<Allowed["form"]>("");
  return { budget, form, open, waits: form ? waits() : [], set };
}

/** Keep a choice for a show (`PUT /olf/budget`). */
export async function allow(path: string, ...[limit, alone = false, thread = "", agent = "", sends = false]: Parameters<Allowed["set"]>): Promise<void> {
  await olf("/budget", send("PUT", { path, limit, alone, thread, agent, sends }));
  console.info("[shows] what the agents may do", { limit, alone, thread: thread || null, sends });
  window.dispatchEvent(new Event(NOTE_EVENT)); // Activity reads its list now
}

/** The choices, with the icons of T3 Code: closed, checked, off. */
const CHOICES = [
  { id: "ask", icon: DOCK_ICON.lock, name: "Ask me", why: "You confirm each price and approve each take" },
  { id: "budget", icon: DOCK_ICON.shield, name: "Set a budget", why: "What fits in it starts by itself. You approve each take" },
  { id: "alone", icon: DOCK_ICON.shieldOff, name: "Go on without me", why: "Your agent decides in your place until the work is done" },
] as const;

/** `$3.20 of $10`, or that nothing may be spent. */
const spent = ({ used, limit }: Budget): string => (limit ? `${price(used)} of ${price(limit).replace(/\.00$/, "")}` : "free steps only");

/** The chip and its menu: `Ask me`, `$3.20 of $10`, `Without me · $3.20 of $10`. */
export function ModeMenu({ allowed: { budget, open, set } }: { allowed: Allowed }) {
  const mode = !budget ? "ask" : budget.alone ? "alone" : "budget";
  const now = CHOICES.find((one) => one.id === mode) || CHOICES[0];
  const end = () => set(null).catch((err) => console.warn("[shows] the budget did not end", { error: message(err) })); // the chip stays
  return (
    <More
      label={`${mode === "budget" ? "Budget" : now.name}${budget ? `: ${spent(budget)}` : ""}`}
      menu="What the agents may do with no question"
      testId="mode-menu"
      className="olf-quiet olf-agent-btn"
      pop="olf-agent-pick olf-mode-pick"
      trigger={
        <>
          <DockIcon d={now.icon} />
          {mode === "budget" ? null : <span>{mode === "alone" ? "Without me" : now.name}</span>}
          {budget ? <span className="olf-mode-money">{spent(budget)}</span> : null}
          <DockIcon d={DOCK_ICON.down} />
        </>
      }
    >
      {(close) =>
        CHOICES.map(({ id, icon, name, why }) => (
          <button key={id} type="button" role="menuitemradio" aria-checked={id === mode} className={id === mode ? "on" : undefined} onClick={() => (close(), id === "ask" ? void (budget && end()) : open(id))} data-testid="mode-option" data-mode={id}>
            <DockIcon d={icon} />
            <span>
              {id === "budget" && mode === id ? "Change the budget" : name}
              <span className="olf-menu-why">{why}</span>
            </span>
          </button>
        ))
      }
    </More>
  );
}

/**
 * The amounts to choose from, a field for another one, and **Go on without me**.
 *
 * Args:
 *   least: What the money has to pay for.
 *   children: What it does.
 */
export function BudgetFields({ id, least, limit, onLimit, alone, onAlone, children }: { id: string; least: number; limit: string; onLimit: (limit: string) => void; alone: boolean; onAlone: (alone: boolean) => void; children: ReactNode }) {
  const choices = [...budgetChoices(least), ...(alone ? [0] : [])];
  return (
    <fieldset data-testid="budget-form">
      <legend>How much may the agents spend on this project?</legend>
      <div className="olf-amounts">
        {choices.map((one) => (
          <label key={one} className="olf-question-option" data-testid="budget-option">
            <input type="radio" name={`budget-${id}`} checked={limit === String(one)} onChange={() => onLimit(String(one))} />
            <b>{one ? price(one) : "Nothing"}</b>
          </label>
        ))}
      </div>
      <input className="olf-input" inputMode="decimal" value={limit && choices.includes(Number(limit)) ? "" : limit} onChange={(event) => onLimit(event.target.value)} onKeyDown={(event) => event.key === "Enter" && event.preventDefault()} placeholder="Or another amount" aria-label="Another amount in dollars" data-testid="budget-other" />
      <label className="olf-question-option olf-alone" data-testid="budget-alone">
        <input type="checkbox" checked={alone} onChange={(event) => onAlone(event.target.checked)} />
        <b>Go on without me</b>
        <span>Your agent looks at each take, approves the good ones and makes the others again.</span>
      </label>
      <span className="muted olf-small-text">{!alone ? children : `${limit === "0" ? "Only steps that cost nothing start. The work goes on until it is done." : "The work goes on until it is done or the money is used up."} You can change everything later. Keep Vinci open.`}</span>
    </fieldset>
  );
}

/**
 * The form of the chip, above the message field.
 *
 * Args:
 *   thread: The talk of this page, "" for none: there **Go on without me** is the next message of the director.
 *   typed: Words that were not sent: they are that message.
 *   agent: Who answers.
 */
export function AllowPopup({ allowed, thread, typed, agent, onSend }: { allowed: Allowed; thread: string; typed: boolean; agent: string; onSend: () => void }) {
  const { budget, form, open, waits, set } = allowed;
  const [alone, setAlone] = useState(form === "alone");
  const [limit, setLimit] = useState(budget ? String(budget.limit) : "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const root = useRef<HTMLElement>(null);
  useEffect(() => root.current?.querySelector<HTMLElement>("input:checked, input")?.focus(), []);
  const amount = budgetAmount(limit, alone);
  const others = waits.filter((one) => one !== thread).length;
  const keep = async () => {
    if (busy || amount === null) return;
    setBusy(true);
    setFailed("");
    try {
      await set(amount, alone, thread, agent, typed);
      open("");
      if (alone && typed) onSend();
    } catch (err) {
      setFailed(plainError(message(err)));
      console.warn("[shows] the agents did not get this", { error: message(err) });
      setBusy(false);
    }
  };
  const goes = typed ? "Send and go on without me" : thread ? "Go on without me" : "Set";
  return (
    <Popup>
      <section ref={root} className="olf-question" data-kind="allow" aria-label="What the agents may do with no question" data-testid="allow-card">
        <BudgetFields id="chip" least={0} limit={limit} onLimit={setLimit} alone={alone} onAlone={setAlone}>
          They then make things without a question, until it is used up.
        </BudgetFields>
        {alone && others ? <p className="muted olf-small-text olf-alone-others">{others === 1 ? "One other thread that waits for you goes on too." : `${others} other threads that wait for you go on too.`}</p> : null}
        {failed ? (
          <p className="olf-error" role="alert" data-testid="allow-error">
            {failed}
          </p>
        ) : null}
        <footer>
          <button type="button" className="ghost olf-small" onClick={() => open("")} data-testid="allow-cancel">
            Cancel
          </button>
          <button type="button" className="run olf-small" aria-disabled={amount === null || busy} onClick={() => void keep()} {...press} data-testid="allow-set">
            {busy ? "Starting…" : alone ? goes : amount === null ? "Set the budget" : `Set ${price(amount)}`}
          </button>
        </footer>
      </section>
    </Popup>
  );
}
