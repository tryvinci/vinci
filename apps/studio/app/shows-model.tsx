"use client";

import { type FocusEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type OlfAgentModels, modelWords } from "../lib/shows";
import { message, olf, send } from "./shows-api";
import { keep, kept } from "./ui/kept";

/**
 * The model and the effort of a talk, below its agent (COREPRODUC-1089), as the model menu of T3 Code. The agent says
 * what it has; the choice belongs to the talk, and a new talk starts with the last one.
 */

const NONE: OlfAgentModels = { model: "", effort: "", models: [], efforts: [] };
const MANY = 12; // from here on the list has a field to look for a model
/** The choices on their way to the engine, one after the other. */
let saving: Promise<void> = Promise.resolve();
/** Wait until the engine has the last choice, so a turn does not start with the one before. */
export const choiceKept = (): Promise<void> => saving;

/**
 * What the agent of a talk can work with.
 *
 * Args:
 *   agent: Its ID; "" for none.
 *   path: The show; "" for a new one.
 *   thread: The talk; "" for a new one.
 *
 * Returns:
 *   What the agent has; `chosen`: the ID of the effort; `name` and `effort`: what the button shows, "" when there is no choice.
 */
export function useModel(agent: string, path: string, thread: string) {
  const key = agent && `model:${agent} ${path} ${thread}`;
  const [, draw] = useState(0);
  const [state, setState] = useState({ key: "", error: "", loading: false });
  const now = kept<OlfAgentModels>(key) || NONE;
  const put = (next: OlfAgentModels) => (keep(key, next), draw((n) => n + 1));
  /** `again`: also ask an agent that did not say its models before. */
  const read = async (again = false) => {
    if (!agent) return;
    setState({ key, error: "", loading: true });
    try {
      await saving;
      put(await olf<OlfAgentModels>(`/agents/model?${new URLSearchParams({ agent, path, thread, ...(again && { again: "true" }) })}`));
      setState({ key, error: kept<OlfAgentModels>(key)?.error || "", loading: false });
    } catch (err) {
      console.warn("[shows] the agent did not say its models", { agent, error: message(err) });
      setState({ key, error: message(err), loading: false });
    }
  };
  useEffect(() => void read(), [key]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each talk and agent
  const choose = (model: string, effort: string) => {
    put({ ...now, model, effort }); // the efforts of the model before stay until the answer, so the menu does not jump
    setState({ key, error: "", loading: model !== now.model });
    saving = saving.then(async () => {
      try {
        put(await olf<OlfAgentModels>("/agents/model", send("POST", { agent, path, thread, model, effort })));
        setState({ key, error: "", loading: false });
        console.info("[shows] model chosen", { agent, model, effort: effort || "its own" });
      } catch (err) {
        put(now); // the one before still counts
        setState({ key, error: message(err), loading: false });
        console.warn("[shows] the model was not chosen", { agent, model, error: message(err) });
      }
    });
  };
  const row = now.models.find((one) => one.id === now.model);
  const effort = now.efforts.find((one) => one.id === now.effort);
  return { ...now, chosen: now.effort, name: row ? modelWords(row).name : "", effort: effort && effort.id !== "default" ? effort.name : "", error: state.key === key ? state.error : "", loading: state.key === key && state.loading, ask: () => void read(true), choose };
}

/** The agents in one line that scrolls to the side; an edge fades while there is more behind it. A mouse wheel moves it too. */
export function AgentLine({ children }: { children: ReactNode }) {
  const line = useRef<HTMLDivElement>(null);
  const look = () => {
    const el = line.current;
    if (!el) return;
    el.toggleAttribute("data-before", el.scrollLeft > 1);
    el.toggleAttribute("data-after", el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  };
  useEffect(look, []);
  /** All of the agent with the focus, also the chosen one when the menu opens: a browser does not move to one that shows in part. */
  const show = ({ currentTarget: el, target }: FocusEvent<HTMLElement>) => {
    const [box, one] = [el.getBoundingClientRect(), target.getBoundingClientRect()];
    const [left, right] = [box.left + 32 - one.left, one.right - box.right + 32]; // beside the edge that fades
    if (right > 0) el.scrollLeft += right;
    else if (left > 0) el.scrollLeft -= left;
  };
  return (
    <div ref={line} className="olf-agent-line" role="group" aria-label="Agent" onScroll={look} onFocus={show} onWheel={(event) => void (Math.abs(event.deltaY) > Math.abs(event.deltaX) && (event.currentTarget.scrollLeft += event.deltaY))} data-testid="agent-line">
      {children}
    </div>
  );
}

/** The models of the agent, then its efforts. A model leaves the menu open for its effort, an effort closes it, as in T3 Code. */
export function ModelRows({ model, close }: { model: ReturnType<typeof useModel>; close: () => void }) {
  const [words, setWords] = useState("");
  const { models, efforts, error, loading, ask } = model;
  useEffect(() => {
    if (error) ask(); // the menu opens again: perhaps the agent is signed in now
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once for each time that the menu opens
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const [box, on] = [list.current, list.current?.querySelector<HTMLElement>('[aria-checked="true"]')];
    if (box && on) box.scrollTop += on.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom; // a long list opens on the chosen one
  }, [models.length]);
  const found = models.map((one) => ({ id: one.id, ...modelWords(one) })).filter((one) => words.toLowerCase().split(/\s+/).every((word) => `${one.name} ${one.about}`.toLowerCase().includes(word)));
  return (
    <>
      {models.length > MANY ? <input className="olf-input olf-model-find" type="search" value={words} placeholder="Find a model" aria-label="Find a model" onChange={(event) => setWords(event.target.value)} data-testid="model-find" /> : null}
      {models.length ? (
        <div ref={list} className="olf-model-rows" role="group" aria-label="Model">
          {found.map((one) => (
            <button key={one.id} type="button" role="menuitemradio" aria-checked={one.id === model.model} className={one.id === model.model ? "on" : undefined} onClick={() => one.id !== model.model && model.choose(one.id, model.chosen)} data-testid="model-option" data-model={one.id}>
              <span>{one.name}</span>
              {one.about ? <span className="muted">{one.about}</span> : null}
            </button>
          ))}
          {found.length ? null : <p className="muted olf-small-text">No model has this name.</p>}
        </div>
      ) : null}
      {efforts.length ? (
        <div className="olf-agent-chips" role="group" aria-label="Effort">
          <span className="muted" aria-hidden>Effort</span>
          {efforts.map((one) => (
            <button key={one.id} type="button" role="menuitemradio" aria-checked={one.id === model.chosen} className={one.id === model.chosen ? "on" : undefined} onClick={() => (close(), model.choose(model.model, one.id))} data-testid="effort-option" data-effort={one.id}>
              <span>{one.name}</span>
            </button>
          ))}
        </div>
      ) : null}
      {loading && !models.length ? <p className="muted olf-small-text" role="status">Reading its models…</p> : null}
      {error ? <p className="olf-error" role="alert" data-testid="model-error">{models.length ? error : `No models to choose: ${error}`}</p> : null}
    </>
  );
}
