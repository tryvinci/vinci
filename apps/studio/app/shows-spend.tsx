"use client";

import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type OlfChoice, type OlfPlan, type OlfShow, andList, autoLabel, choiceLabel, costText, price as money, words } from "../lib/shows";
import { type TakeChange, newWords } from "../lib/shows-take";
import { message, olf } from "./shows-api";
import { ARM_MS } from "./shows-proposal";
import { justMoved, pressedAt } from "./shows-view";
import { useKept } from "./ui/kept";
import { plainError } from "./ui/plain-text";
import { topWindow } from "./url-part";

/**
 * The money parts of a card for paid work that an agent proposes: a new take (`shows-take-proposal.tsx`), a new look
 * (`shows-recast-proposal.tsx`) and a new sound of the film (`shows-film-proposal.tsx`).
 *
 * **See the price** is free. **Render for $0.34** is another button, off for a moment after the price
 * arrives, and it never gets the focus by itself: a double click or a held key spends nothing. It sends the
 * price on the card, so a higher one renders nothing and shows here for a new press.
 */

/** More new words of a description are folded. */
const LONG = 240;

/** What the director sees of the price: the plan, or why there is none; `menus`: a model to pick, by step. */
type Offer<Plan> = { plan?: Plan; hint?: string; error?: string; connect?: boolean; menus: Record<string, OlfChoice[]> };

/** A held key is one press. */
export const press = { onKeyDown: (event: KeyboardEvent) => void (event.repeat && event.preventDefault()) };

/** The price of proposed work, and the one press that spends it (`useSpend`). */
export type Spend<Plan extends OlfPlan = OlfPlan> = ReturnType<typeof useSpend<Plan>>;

/**
 * Ask for the price of a proposal and confirm it.
 *
 * Args:
 *   id: The message with the proposal, for the log. state: Its state: a new one ends the old price.
 *   shot, kind: Where a menu of models comes from when the price needs a pick ("" for work on no shot: no menu).
 *   read: The dry run with the director's models; no `plan` when the work runs already, or is done.
 *   shown: What the card says of a dry run (the chosen shots only). Default: all of it.
 *   confirm: Render at `total`, the price on the card. It ends with the render.
 *   onReload: Read the threads now.
 */
export function useSpend<Plan extends OlfPlan>({ show, id, state, shot, kind, read, shown = (plan) => plan, confirm, onReload }: { show: OlfShow; id: string; state: string; shot: string; kind: string; read: (models: Record<string, string>) => Promise<Plan>; shown?: (plan: Plan) => OlfPlan; confirm: (models: Record<string, string>, total: number, plan: Plan) => Promise<unknown>; onReload: () => Promise<void> }) {
  const [busy, setBusy] = useState<"" | "price" | "render" | "cut">("");
  const [offer, setOffer] = useKept<Offer<Plan> | null>(`offer:${id}`, null);
  const [picked, setPicked] = useKept<Record<string, string>>(`models:${id}`, {}); // the director's models, by step
  const [failed, setFailed] = useState({ state, text: "" }); // a refusal is over when the state changes
  const armed = useRef(0);
  const asked = useRef(0);
  const held = useRef(false); // one render or one change of the cut at a time
  const cost = useRef<HTMLDivElement>(null);
  const [stated, setStated] = useKept(`state:${id}`, state);
  useEffect(() => {
    if (stated === state) return; // the first look, or the same card beside another place of the show
    setStated(state);
    setOffer(null);
    setFailed((old) => ({ ...old, text: "" })); // also when it comes back to a state: failed, rendering, failed
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each state
  const plan = offer?.plan && shown(offer.plan);
  const total = plan?.total;
  const picks = Object.values(offer?.menus || {}).some((rows) => rows.length); // a model to pick
  const priced = Boolean(plan && !plan.unpriced?.length);
  const say = (text: string) => setFailed({ state, text });
  const arm = () => void (armed.current = performance.now() + ARM_MS);

  /** Ask for the price: free, nothing runs. `was`: the price that the render was refused at, and why. */
  const ask = async (models = picked, was?: { total: number; why: string }) => {
    const mine = ++asked.current;
    setBusy("price");
    say("");
    const seen: Offer<Plan> = { menus: {} };
    // The models to pick from come with the shot's own plan, only when the price needs a pick.
    const menus = async () => (shot ? (await olf<{ plans: Record<string, OlfPlan> }>(`/shot?path=${encodeURIComponent(show.path)}&shot=${encodeURIComponent(shot)}`)).plans : ({} as Record<string, OlfPlan>));
    const fixed = (rows?: OlfChoice[]) => (rows || []).filter((row) => !row.unpriced); // a price to confirm needs a flat one
    try {
      const answer = await read(models);
      if (answer.plan) seen.plan = answer;
      const none = answer.unpriced || [];
      if (none.length) {
        const plans = await menus();
        for (const row of answer.plan || []) {
          const step = plans[row.node] ? row.node : kind; // a voice has a step for each line, and one menu
          if (none.includes(row.model)) seen.menus[step] = fixed(plans[step]?.choices);
        }
        const called = none.map((id) => answer.plan?.find((row) => row.model === id)?.label || id);
        seen.error = `${andList(called)} ${none.length === 1 ? "has" : "have"} no flat price, so there is no price to confirm.${Object.values(seen.menus).some((rows) => rows.length) ? " Pick another model." : ""}`;
      }
    } catch (err) {
      const text = message(err);
      const own = await menus().then((plans) => plans[kind], () => undefined);
      const rows = own?.pick ? fixed(own.choices) : [];
      if (rows.length) Object.assign(seen, { hint: `Pick a ${kind} model to see the price.`, menus: { [kind]: rows } });
      else if (/connected model|routed model/i.test(text)) Object.assign(seen, { error: own?.pick && own.error ? own.error : "No connected model can make this. Add a key or sign in on Connect.", connect: true });
      else seen.error = plainError(err);
      console.warn("[shows] no price for a proposal", { message: id, error: text });
    }
    if (mine !== asked.current) return; // a newer pick has the price
    // The menus stay for another pick. A menu that a pick filled is not in the new answer.
    setOffer((last) => ({ ...seen, menus: { ...last?.menus, ...seen.menus } }));
    const now = seen.plan && shown(seen.plan);
    if (was) say(now && (now.total || 0) > was.total ? `The price went up from ${money(was.total)} to ${costText(now.total, now.own)}. Nothing was rendered.` : was.why);
    arm();
    setBusy("");
    console.info("[shows] price of a proposal", { message: id, total: now?.total, models: now?.plan?.map((row) => row.model) });
    if (!seen.plan && !seen.error && !seen.hint) await onReload(); // another tab confirmed it
  };
  const render = async () => {
    if (busy || held.current || !priced || total === undefined || !offer?.plan || pressedAt() < armed.current || justMoved()) return;
    held.current = true;
    setBusy("render");
    say("");
    console.info("[shows] render of a proposal confirmed", { message: id, total, models: picked });
    // The answer comes when the render ends; the threads say "rendering" from its start.
    const early = window.setTimeout(() => void onReload(), ARM_MS);
    let sure = true; // a 4xx: nothing was rendered. With half an answer, or none, nobody knows
    const refused = await confirm(picked, total, offer.plan).then(() => "", (err) => ((sure = Number((err as Error).cause) < 500), plainError(message(err))));
    window.clearTimeout(early);
    if (refused) console.warn("[shows] the render of a proposal did not start", { message: id, error: refused });
    await onReload();
    held.current = false;
    setOffer((last) => refused && last ? { menus: last.menus } : null); // the old price goes, with the button that confirms it
    if (refused && sure) return ask(picked, { total, why: refused });
    setBusy("");
    say(refused); // Bug fixed (first occurrence, since 2026-12-23, found in a review, 0 reports): it came with a new price and "Nothing is spent yet"
  };
  /** Change the cut, one press at a time; `change` answers "" or why nothing was saved. */
  const save = async (change: () => Promise<string>) => {
    if (busy || held.current || pressedAt() < armed.current || justMoved()) return "";
    held.current = true;
    setBusy("cut");
    say("");
    const refused = await change();
    arm();
    held.current = false;
    setBusy("");
    return refused;
  };
  const pick = (step: string, model: string) => {
    const models = { ...picked, [step]: model };
    setPicked(models);
    void ask(models);
  };
  return { busy, offer, plan, total, picks, priced, picked, pick, cost, ask, render, save, say, arm, error: failed.state === state ? failed.text : "" };
}

/**
 * The buttons for the price: **See the price**, or **Render for $0.34** when it is there, and **Open Connect**.
 *
 * Args:
 *   start: The words of the first button when it is not See the price.
 *   verb, what: What the button that spends does, and what renders, in its words (`Render 9 shots`).
 *   connect: A provider is missing. off: Nothing is chosen. quiet: Another button of the card is the main one.
 */
export function SpendButtons<Plan extends OlfPlan>({ spend, start = "See the price", verb = "Render", what, connect, off = false, quiet = false }: { spend: Spend<Plan>; start?: string; verb?: string; what?: string; connect: boolean; off?: boolean; quiet?: boolean }) {
  const { busy, offer, plan, priced, picks, total } = spend;
  return (
    <>
      {priced || busy === "render" ? (
        <button key="render" type="button" className="run olf-small" aria-disabled={Boolean(busy) || off} onClick={() => void (off || spend.render())} {...press} data-testid="proposal-render">
          {busy === "render" ? "Starting…" : `${verb} ${what ? `${what} ` : ""}for ${costText(total, plan?.own)}`}
        </button>
      ) : picks ? null : (
        <button key="price" type="button" className={`${connect || quiet ? "ghost" : "run"} olf-small`} aria-disabled={Boolean(busy)} onClick={() => void (busy || spend.ask())} {...press} data-testid="proposal-price">
          {busy === "price" ? "Checking the price…" : offer ? "Check the price again" : start}
        </button>
      )}
      {connect ? (
        <button type="button" className="run olf-small" onClick={() => void (topWindow().location.hash = "#keys")} data-testid="proposal-connect">
          Open Connect
        </button>
      ) : null}
    </>
  );
}

/** The price: a model to pick, each step with its model and amount, and what to know before the render. `children`: more to know. */
export function PriceBox<Plan extends OlfPlan>({ spend, children }: { spend: Spend<Plan>; children?: ReactNode }) {
  const { offer, plan, picks, busy, picked } = spend;
  // It stays while a new price is asked for, so it keeps the focus after a refused render.
  if (!offer || !(plan || offer.hint || picks || busy === "price")) return null;
  return (
    <div ref={spend.cost as RefObject<HTMLDivElement>} className="olf-take-price" role="group" aria-label="Price" tabIndex={-1} data-testid="take-price">
      {offer.hint ? <p>{offer.hint}</p> : null}
      {Object.entries(offer.menus).map(([step, rows]) =>
        rows.length ? (
          <select key={step} className="olf-input" aria-label={`${words(step)} model`} value={picked[step] || ""} onChange={(event) => spend.pick(step, event.target.value)} data-testid={`take-model-${step}`}>
            <option value="" disabled>
              {plan ? autoLabel(plan.plan?.find((row) => row.node === step)?.model, rows) : "Pick a model"}
            </option>
            {rows.map((row) => (
              <option key={row.id} value={row.id}>
                {choiceLabel(row)}
              </option>
            ))}
          </select>
        ) : null,
      )}
      {(plan?.plan || []).map((row) => (
        <div key={`${row.node} ${row.model}`} className="plan-row" data-testid="take-step">
          <span>
            {words(row.node)}
            {(row.count || 1) > 1 ? ` × ${row.count}` : ""}
          </span>
          <span className="olf-plan-model" title={row.model}>
            {row.label || row.model}
          </span>
          <span>{plan?.unpriced?.includes(row.model) ? "No flat price" : money(row.amount)}</span>
        </div>
      ))}
      {(plan?.notes || []).map((note) => (
        <p key={note} className="olf-warn" data-testid="take-note">
          {note.slice(0, 1).toUpperCase() + note.slice(1)}.
        </p>
      ))}
      {children}
    </div>
  );
}

/** What changes, in words: old → new, and of a description only the new sentences, with the whole text folded. */
export function ChangeList({ changes, children }: { changes: readonly TakeChange[]; children?: ReactNode }) {
  return (
    <ul className="olf-take-changes" data-testid="proposal-change">
      {changes.map(({ field, label, before, after }) => {
        if (!before || !/\bdescription$/.test(field)) return (
          <li key={field}>
            <b>{label}</b>{" "}
            {before ? (
              <>
                <span className="muted">{before}</span> <span aria-label="to">→</span>{" "}
              </>
            ) : null}
            {after}
          </li>
        );
        const fresh = newWords(before, after);
        const short = fresh.length > LONG ? `${fresh.slice(0, LONG).replace(/\s+\S{0,24}$/, "")}…` : fresh; // cut at a word
        return (
          <li key={field}>
            <b>{label}</b> {short}
            <details className="olf-details">
              <summary>{short === after ? "Before" : "Whole text and the old one"}</summary>
              {short === after ? null : <p>{after}</p>}
              <p className="muted">{short === after ? "" : "Before: "}{before}</p>
            </details>
          </li>
        );
      })}
      {children}
    </ul>
  );
}
