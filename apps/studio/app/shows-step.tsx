"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type OlfPlan, type OlfShow, type OlfStep, type OlfThread, andList, cardFrame, episodeOf, fileUrl, linkWithTalk, mediaMissing, price, threadFamily } from "../lib/shows";
import { openQuestion } from "../lib/shows-activity";
import { stillOf } from "../lib/shows-assets";
import { titleOf } from "../lib/shows-markdown";
import { type ChangedShot, type OpenStep, budgetAmount, changedFilm, changedShots, heldWords, openSteps, pictureWords, sameShots, stepName, stepNames, stepStand, stepTitle, stepVerb } from "../lib/shows-step";
import { heldBy } from "../lib/shows-take";
import { threadFace } from "../lib/shows-world";
import { BudgetFields } from "./shows-alone";
import { message, olf, send } from "./shows-api";
import { DeleteCard, ImportCard, MakeCard } from "./shows-asks";
import { ConnectCard, useConnect } from "./shows-connect";
import { Markdown } from "./shows-markdown";
import { Folded, ProposeCard, Started } from "./shows-propose";
import { Popup, PopupFrame } from "./shows-question";
import { ChangeList, PriceBox, SpendButtons, press, useSpend } from "./shows-spend";
import { type Threads, useKeptFocus } from "./shows-threads";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { keep, kept, useKept } from "./ui/kept";
import { plainError } from "./ui/plain-text";
import { RefView } from "./ui/ref-thumb";
import "./shows-step.css";

/**
 * The next step of a show, in the talk (`vinci.olf_make`, `vinci.olf_approve`; `vinci.olf_propose` in `shows-propose.tsx`):
 * the agent offers it, and the director answers. No page has a button for the whole film: the person talks with the agent.
 *
 * Money: `shows-spend.tsx`. The price comes by itself, for exactly what is left of the step. The button that pays waits a
 * moment after it, and never gets the focus by itself. The engine makes nothing at a higher price.
 */

/** One picture, video or voice of a step: `still` for its small picture, `src` for the large view. */
type Seen = { id: string; name: string; /** What the popup says below it. */ words: string; still: string; src: string; kind: "image" | "video" | "audio"; /** Its picture shows four views, side by side. */ views: boolean };

/** What a step made, or the takes that wait for approval, to look at. */
function seen(show: OlfShow, step: OlfStep): Seen[] {
  if (step.kind === "make" && step.makes === "picture")
    return Object.keys(step.made).flatMap((id) => {
      const face = threadFace(show, { entry: id });
      const name = stepName(show, id);
      return face ? [{ id, name, words: name, still: face.src, src: face.src, kind: "image" as const, views: face.views }] : [];
    });
  const takes = step.kind === "approve" ? step.left : Object.values(step.made).filter((id) => show.takes[id]); // the talk can be one read before the show
  return takes.map((id) => seenTake(show, id, takes));
}

/** One of these `takes` to look at. */
function seenTake(show: OlfShow, id: string, takes: readonly string[] = [id]): Seen {
  const take = show.takes[id];
  const src = take?.file && !mediaMissing(show, take) ? fileUrl(show.path, take.file) : "";
  const kind = take?.kind === "video" || take?.kind === "audio" ? take.kind : "image";
  return { id, name: stepName(show, id), words: pictureWords(show, id, takes), still: stillOf(show, id.slice(0, id.lastIndexOf("/")), id), src, kind, views: false };
}

/** Small pictures; a press opens one large, and ← and → go to the others. */
function Pictures({ show, rows, named = false }: { show: OlfShow; rows: Seen[]; /** The name is below each picture. */ named?: boolean }) {
  const [open, setOpen] = useState("");
  const opener = useRef<HTMLElement | null>(null);
  const large = rows.filter((row) => row.src);
  const at = large.findIndex((row) => row.id === open);
  const step = useCallback((by: 1 | -1) => setOpen((id) => large[(large.findIndex((row) => row.id === id) + by + large.length) % large.length]?.id || ""), [large.map((row) => row.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps -- the list by its IDs
  const close = useCallback(() => (setOpen(""), opener.current?.focus()), []);
  const frames = new Set(rows.map(({ id }) => cardFrame(show, episodeOf(show, id.slice(0, id.lastIndexOf("/")))))); // each film has its own
  return (
    <>
      <div className={`olf-seen${named ? " is-named" : ""}`} data-frame={frames.size === 1 ? [...frames][0] : undefined} data-testid="step-pictures">
        {rows.map((row) => (
          <button key={row.id} type="button" disabled={!row.src} aria-label={`Open ${row.name}`} title={row.name} onClick={(event) => ((opener.current = event.currentTarget), setOpen(row.id))} data-testid="step-picture" data-id={row.id}>
            <span className={`olf-seen-still${row.views ? " w-four" : ""}`}>
              {row.still ? <img src={row.still} alt="" loading="lazy" decoding="async" /> : null}
              {row.kind === "image" ? null : <DockIcon d={row.kind === "video" ? DOCK_ICON.start : DOCK_ICON.volume} />}
            </span>
            {named ? <span>{row.words}</span> : null}
          </button>
        ))}
      </div>
      {at < 0 ? null : <RefView src={large[at].src} kind={large[at].kind} label={large[at].name} onStep={large.length > 1 ? step : undefined} onClose={close} />}
    </>
  );
}

/**
 * The shots that get other directions with their new takes (COREPRODUC-1061): the take from before, and what changes in two
 * lines. **More** has each change, with the old words.
 *
 * Args:
 *   id: The message with the step. of: The take of each shot from then ("": none).
 */
function Changed({ show, id, of, rows }: { show: OlfShow; id: string; of: Record<string, string>; rows: readonly ChangedShot[] }) {
  const [open, setOpen] = useKept<readonly string[]>(`changes:${id}`, []);
  return (
    <ul className="olf-changed" data-testid="step-changes">
      {rows.map(({ shot, name, text, changes, picture, more }) => (
        <li key={shot} data-testid="step-change" data-id={shot}>
          {of[shot] ? <Pictures show={show} rows={[seenTake(show, of[shot])]} /> : null}
          <b>{name}</b>
          <Folded title={name} text={text} whole={<ChangeList changes={changes}>{picture ? <li>A new first picture</li> : null}</ChangeList>} more={more} open={open.includes(shot)} onFold={() => setOpen(open.includes(shot) ? open.filter((one) => one !== shot) : [...open, shot])} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The popup above the composer: the step that waits for the director in these threads, with its price or its pictures. A
 * question of an agent comes first, so there is one popup at a time.
 *
 * Args:
 *   ids: The open threads of this page. The steps of their helpers count too, as their questions do.
 *   placeOf: The page of a thread ("" for this one).
 */
export function StepPopup({ show, threads, ids, placeOf }: { show: OlfShow; threads: Threads; ids: readonly string[]; placeOf: (thread: OlfThread) => string }) {
  const mine = threadFamily(threads.threads, threads.tree, ids);
  const open = openQuestion(mine) ? [] : openSteps(mine, threads.tree, threads.turns);
  const [one] = open;
  if (!one) return <Popup>{null}</Popup>;
  const away = !ids.includes(one.thread.id);
  const from = (
    <>
      {one.row.by.name}
      {away ? (
        <>
          {" in "}
          <button type="button" className="olf-link" onClick={() => threads.goTo(one.thread.id, placeOf(one.thread))} data-testid="step-thread">
            {titleOf(one.thread)}
          </button>
        </>
      ) : null}
      {open.length > 1 ? ` · 1 of ${open.length}` : ""}
    </>
  );
  const { step } = one;
  const said = away ? (
    <div className="olf-offer-said">
      <Markdown id={one.row.id} show={show.title} parts={one.row.parts} chip={(n) => `[${n}]`} link={(to) => linkWithTalk(to, show, one.thread.id)} />
    </div>
  ) : null;
  return <Popup>{step.kind === "connect" ? <ConnectCard key={one.row.id} show={show} threads={threads} one={one} from={from} said={said} /> : step.kind === "delete" ? <DeleteCard key={one.row.id} show={show} threads={threads} one={one} from={from} said={said} /> : step.kind === "import" ? <ImportCard key={one.row.id} show={show} threads={threads} one={one} from={from} said={said} /> : step.kind === "run" ? <MakeCard key={one.row.id} show={show} threads={threads} one={one} from={from} said={said} /> : step.kind === "start" ? <ProposeCard key={one.row.id} show={show} threads={threads} one={one} step={step} from={from} /> : <Card key={one.row.id} show={show} threads={threads} one={one} said={said} from={from} />}</Popup>;
}

function Card({ show, threads, one: { thread, row, step: now }, said, from }: { show: OlfShow; threads: Threads; one: OpenStep; /** Its words, when they are not on this page. */ said: ReactNode; from: ReactNode }) {
  // The engine approves one take after the other, so the popup stays as it was at the press: a read in between counted down.
  const [pressed, setPressed] = useState<OlfStep | null>(null);
  const step = pressed || now;
  const makes = step.kind === "make";
  const [budgeting, setBudgeting] = useKept(`budgeting:${row.id}`, false);
  const [alone, setAlone] = useKept(`alone:${row.id}`, !makes); // an approval has no other reason for the form
  const [limit, setLimit] = useKept(`limit:${row.id}`, "");
  const [answering, setAnswering] = useState<"" | "no" | "yes">("");
  const amount = budgetAmount(limit, alone);
  const { budget } = threads.allowed;
  const answer = (body: object) => olf<OlfPlan>("/step", send("POST", { path: show.path, thread: thread.id, message: row.id, ...body }));
  const state = [row.id, ...step.left].join(" ");
  const spend = useSpend<OlfPlan>({
    show,
    id: row.id,
    state,
    shot: "",
    kind: "",
    read: () => answer({ dry_run: true }),
    confirm: async (_models, total) => {
      if (budgeting) await threads.allowed.set(amount); // first: this step is a part of it
      return answer({ max_total: total });
    },
    onReload: threads.reload,
  });
  const { offer, priced, total, busy } = spend;
  const offered = useRef(kept<string>(`asked:${row.id}`)); // what is left of the step at the price that is here
  useEffect(() => keep(`asked:${row.id}`, state), [row.id, state]);
  const root = useRef<HTMLElement>(null);
  // A button goes with its press, or with the price: never to the one that pays or approves.
  useKeptFocus(root, () => root.current?.querySelector<HTMLElement>('[data-testid="budget-form"] input, [data-testid="step-budget"]') || root.current?.querySelector<HTMLElement>('[data-testid="step-no"]'));
  useEffect(() => {
    if (makes && !(offer?.plan && offered.current === state)) void spend.ask();
    else spend.arm(); // the pictures come first, or the price is here from the page before
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each state
  /** Not now, the approval, or Go on without me: the press says yes to what is offered here, and the agent looks at takes itself. */
  const say = async (body: object | null, which: "no" | "yes") => {
    setAnswering(which);
    setPressed(now);
    const refused = await spend.save(() => (body ? answer(body) : threads.allowed.set(amount, true, thread.id)).then(() => "", (err) => plainError(message(err))));
    if (refused) console.warn("[shows] a step was not answered", { message: row.id, error: refused });
    await threads.reload(); // it goes, also when another window answered it
    setAnswering("");
    setPressed(null);
    if (refused) spend.say(refused);
  };
  const small = !alone && amount !== null && amount < (total || 0);
  const changed = changedShots(show, step, step.left);
  const names = changed.length ? sameShots(show, step, step.left) : stepNames(show, step, step.left);
  const film = changed.length ? changedFilm(show, step.left) : "";
  const left = budget && budget.limit - budget.used;
  const others = threads.threads.filter((one) => one.id !== thread.id); // the notes of this talk are answered with this step
  const held = makes ? "" : heldWords(show, step.left.filter((id) => show.takes[id] && heldBy(others, threads.tree, show.takes[id])));
  const connect = Boolean(offer?.connect);
  const provider = useConnect({ wanted: "", active: connect, onDone: () => spend.ask() }); // in this card: the step then has its price
  return (
    <PopupFrame
      root={root}
      id={row.id}
      kind="step"
      title={stepTitle(show, step, step.left)}
      from={from}
      label={`${row.by.name} offers: ${stepTitle(show, step, step.left)}`}
      foot={
        budgeting ? (
          <>
            <button type="button" className="ghost olf-small" onClick={() => setBudgeting(false)} data-testid="budget-back">
              Back
            </button>
            <button type="button" className="run olf-small" aria-disabled={amount === null || small || Boolean(busy)} onClick={() => void (busy || amount === null || small || (alone ? say(null, "yes") : spend.render()).then(() => setBudgeting(false)))} {...press} data-testid="budget-set">
              {busy ? "Starting…" : alone ? "Go on without me" : amount ? `Set ${price(amount)} and ${stepVerb(step).toLowerCase()}` : "Set the budget"}
            </button>
          </>
        ) : (
          <>
            {(priced && total) || !makes ? (
              <button type="button" className="olf-link olf-offer-budget" onClick={() => setBudgeting(true)} data-testid="step-budget">
                {!makes ? "Go on without me" : budget ? "Change the budget" : "Set a budget"}
              </button>
            ) : null}
            <button type="button" className="ghost olf-small" aria-disabled={Boolean(busy)} onClick={() => void (busy || say({ decline: true }, "no"))} {...press} data-testid="step-no">
              {answering === "no" ? "Closing…" : "Not now"}
            </button>
            {makes ? (
              connect ? provider.button : <SpendButtons spend={spend} verb={stepVerb(step)} connect={false} quiet />
            ) : (
              <button type="button" className="run olf-small" aria-disabled={Boolean(busy)} onClick={() => void (busy || say({}, "yes"))} {...press} data-testid="step-approve">
                {answering === "yes" ? "Approving…" : step.left.length > 1 ? `Approve ${step.left.length}` : "Approve"}
              </button>
            )}
          </>
        )
      }
    >
      {said}
      {budgeting ? (
        <BudgetFields id={row.id} least={total || 0} limit={limit} onLimit={setLimit} alone={alone} onAlone={setAlone}>
          {!makes ? "They then make things without a question, until it is used up. You approve each take." : small ? `This step costs ${price(total)} already.` : `They then make things without a question, until it is used up. This step is the first ${price(total)}.`}
        </BudgetFields>
      ) : (
        <div className="olf-offer-box">
          {film ? <p>{film}</p> : null}
          {makes && changed.length ? <Changed show={show} id={row.id} of={step.of} rows={changed} /> : null}
          {names ? <p>{names}</p> : null}
          {connect ? <p>No provider is connected that can make this.</p> : makes ? <PriceBox spend={spend} /> : <Pictures show={show} rows={seen(show, step)} named />}
          {held ? (
            <p className="olf-warn" data-testid="step-note">
              {held}
            </p>
          ) : null}
          {left !== null && priced && total ? <p className="muted olf-small-text">{`Your budget has ${price(Math.max(0, left))} left of ${price(budget?.limit)}.`}</p> : null}
        </div>
      )}
      {connect ? provider.body : null}
      {spend.error || (offer?.error && !connect) ? (
        <p className="olf-error" role="alert" data-testid="step-error">
          {spend.error || offer?.error}
        </p>
      ) : null}
    </PopupFrame>
  );
}

/**
 * A step in the talk, below the words that offer it: what it is, how far it is (with Stop), and what it made. While it waits
 * for the director the popup has it.
 */
export function StepCard({ show, threads, step, thread, id }: { show: OlfShow; threads: Threads; step: OlfStep; thread: string; id: string }) {
  const [failed, setFailed] = useState("");
  if (step.state === "open" && step.current) return null;
  const live = step.state === "rendering";
  const told = !live && threads.threads.some((row) => row.id === thread && row.messages.some((one) => one.answers === id)); // the line below says how it ended
  const names = step.kind === "start" && step.state === "over" ? andList(step.threads.map((one) => one.title)) : stepNames(show, step);
  const rows = step.kind === "make" ? seen(show, step) : [];
  const stop = async () => {
    setFailed("");
    await olf("/step", send("POST", { path: show.path, thread, message: id, stop: true })).catch((err) => setFailed(plainError(message(err))));
    console.info("[shows] a step is stopped after the one in work", { message: id });
    await threads.reload();
  };
  return (
    <div className="olf-offer" role="group" aria-label={stepTitle(show, step)} data-state={step.state} data-testid="step">
      <div className="olf-offer-line">
        {live ? <span className="olf-turn-dot" data-state="working" aria-hidden /> : null}
        <p>
          <b>{stepTitle(show, step)}</b>
          {names ? ` · ${names}` : ""}
        </p>
        {live && !step.work?.stop ? (
          <button type="button" className="ghost olf-small" onClick={() => void stop()} data-testid="step-stop">
            Stop
          </button>
        ) : null}
      </div>
      <p className={told ? "sr-only" : "muted"} role="status" data-testid="step-state">
        {stepStand(show, step)}
      </p>
      {rows.length ? <Pictures show={show} rows={rows} /> : null}
      {step.kind === "make" && step.changes ? (
        <details className="olf-details" data-testid="step-changed">
          <summary>What {live ? "changes" : "changed"}</summary>
          <Changed show={show} id={id} of={step.of} rows={changedShots(show, step)} />
        </details>
      ) : null}
      {step.kind === "start" && step.state === "done" ? <Started threads={threads} step={step} /> : null}
      {failed ? (
        <p className="olf-error" role="alert">
          {failed}
        </p>
      ) : null}
    </div>
  );
}
