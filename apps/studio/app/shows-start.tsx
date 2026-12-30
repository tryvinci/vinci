"use client";

import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { projectKey, runBody } from "../lib/projects";
import { NEW_THREAD, type OlfShow } from "../lib/shows";
import { isMovie, thing } from "../lib/shows-words";
import { type Budget, allow, useAllowed } from "./shows-alone";
import { olf, send } from "./shows-api";
import { useFileDrop } from "./shows-files";
import { NoAgent } from "./shows-no-agent";
import { ComposerBox, NOTE_EVENT, choseNoAgent, startFirst, useAgents, useDraft } from "./shows-threads";
import { TEMPLATES, TemplateCards } from "./shows-templates";
import { useVoice } from "./shows-voice";
import { focusLate } from "./ui/focus";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { useKept } from "./ui/kept";

/** Whose draft the start page has: a show's, or the one of a new show. Its thread is not there yet: Send makes it. */
export const draftOf = (show: Pick<OlfShow, "path"> | null) => show?.path || projectKey("new-show");

const NO_SHOW = { path: "", takes: {} };

/**
 * The start page: one message field. For a new show (COREPRODUC-1013) Send makes a draft show, puts the message in its
 * start thread and starts the agent there, all in one request (`POST /olf/start`). In a show (COREPRODUC-1021) Send
 * makes a thread about the whole show, with no shot, and starts the agent; with No agent it is a note to oneself.
 * Then the page of that thread opens. When the message is refused, the words and the files stay. It keeps its ID, so a
 * second Send after a lost answer finds what the first one made. A new show has the cards of the templates: a choice
 * goes with the message, and can go alone.
 *
 * Args:
 *   show: The show of the new thread; unset for a new show.
 *   sending: True while Send runs.
 *   opening: The show that the person picked opens now, and the words go there: Send waits for it.
 *   onPick: Choose another show for these words.
 *   onCopy, copying: Make a copy of a read-only sample, in the place of the field.
 *   error: Why the new show did not open, else "".
 *   onOpen: Open the new show on its thread.
 *   onByHand: Open the form of today: only offered on a computer with no agent.
 *   children: Quiet links below the field.
 */
export function StartPage({ show, sending, opening, error = "", onOpen, onByHand, onPick, onCopy, copying = false, children }: { show?: OlfShow; sending: RefObject<boolean>; opening: boolean; error?: string; onOpen: (path: string, thread: string) => void; onByHand?: () => void; onPick?: () => void; onCopy?: () => void; copying?: boolean; children?: ReactNode }) {
  const list = useAgents(true);
  const ready = list.agents.filter((one) => one.ready);
  // The agent that this computer chose last, else the first ready one. In a show No agent is a choice too.
  const chosen = show && choseNoAgent() ? undefined : ready.find((one) => one.id === list.remembered) || ready[0];
  // What the agents of the show may do with no question. A new show has no file yet: the choice goes with the first message.
  const [budget, setBudget] = useKept<Budget | null>(`budget:${show?.path || "new"}`, null);
  const may = useRef(budget); // Send can come in the same moment
  may.current = budget;
  const allowed = useAllowed(budget, async (limit, alone = false, ...where) => {
    if (show) await allow(show.path, limit, alone, ...where);
    may.current = limit === null ? null : { limit, used: 0, ...(alone && { alone }) };
    setBudget(may.current);
  });
  useEffect(() => {
    if (!show || show.read_only) return;
    olf<{ budget?: Budget | null }>(`/threads?path=${encodeURIComponent(show.path)}&open=true`).then((read) => setBudget(read.budget || null), (err) => console.warn("[shows] the budget did not load", { error: String(err) }));
  }, [show?.path]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each show
  const threads = { ...list, remembered: chosen?.id || "", threads: [], turns: {}, allowed };
  const composer = useDraft(draftOf(show || null), NEW_THREAD, threads.threads, NEW_THREAD);
  const voice = useVoice(composer, () => ({ cites: [], used: () => undefined }));
  const drop = useFileDrop((files) => void composer.attach(files));
  const [looking, setLooking] = useState(false);
  const made = useRef<{ path: string; thread: string } | null>(null);
  const started = useRef<Promise<void> | null>(null);
  const template = show ? undefined : TEMPLATES.find((one) => one.id === composer.draft.template);
  const none = !show && list.known && !list.agents.length;
  // A press while the page waits for the list of agents: the person is somewhere else then, for example in a menu.
  const pressed = useRef(false);
  useEffect(() => {
    if (list.known) return;
    const note = () => void (pressed.current = true);
    document.addEventListener("pointerdown", note, true);
    return () => document.removeEventListener("pointerdown", note, true);
  }, [list.known]);
  useEffect(() => {
    const el = composer.box.current;
    if (!list.known) return;
    const away = pressed.current;
    pressed.current = false;
    if (away || none || !el || el === document.activeElement || !window.matchMedia("(pointer: fine)").matches) return;
    focusLate(el, { preventScroll: true });
    if (el === document.activeElement) el.setSelectionRange(el.value.length, el.value.length); // a browser starts before the words of a draft
  }, [list.known, none]); // eslint-disable-line react-hooks/exhaustive-deps -- when the field comes

  const submit = async () => {
    if (sending.current || opening) return;
    if (voice.on) return voice.stop(); // the words of a dictation are read before they go
    const agent = ready.find((one) => one.id === composer.agentOf(threads));
    if (!agent && (!show || composer.agentOf(threads))) {
      console.info("[shows] no agent is ready: asking first", { agents: list.agents.length });
      return list.ask(list.agents[0]);
    }
    const post = async ({ parts, files, id }: { parts: unknown[]; files: unknown[]; id: string }) => {
      if (show) {
        const { thread } = await olf<{ thread: string }>("/threads", send("POST", { path: show.path, thread: "", parts, cites: [], files, episode: "", id }));
        made.current = { path: show.path, thread };
      } else made.current = await olf<{ path: string; thread: string }>("/start", send("POST", runBody({ agent: agent?.id, text: parts.join("").trim() || (!files.length && template && `I want to make ${template.thing}.`) || "", template: template?.id, files, id, limit: may.current?.limit, alone: Boolean(may.current?.alone) })));
      console.info("[shows] a talk started", { in: show ? "a show" : "a new show", template: template?.id || "none", agent: agent?.id || "none", files: files.length, thread: made.current.thread });
      return { thread: made.current.thread, message: { id, cites: [] } };
    };
    sending.current = true;
    await composer.submit({ ...threads, post, start: async (thread, one) => void (show && (started.current = startFirst(show.path, thread, one))) }, "", () => null);
    await started.current; // so its page shows why, when the agent did not start
    sending.current = false;
    started.current = null;
    if (!made.current) return;
    // Bug fixed before release (COREPRODUC-1021): a person who never opened the menu of agents had "No agent" on the next page.
    if (agent && !list.remembered && !choseNoAgent()) list.remember(agent.id);
    window.dispatchEvent(new CustomEvent(NOTE_EVENT, { detail: Boolean(show) }));
    if (!show) setBudget(null); // the next new show asks again
    onOpen(made.current.path, made.current.thread);
    made.current = null;
  };
  const look = async () => {
    if (looking) return;
    setLooking(true);
    await list.look();
    setLooking(false);
  };
  return (
    <section className="olf-start olf-notes" aria-labelledby="shows-start-title" {...drop} data-testid="shows-start">
      {show ? (
        <h1 id="shows-start-title">
          What do you want to do in{" "}
          <button type="button" className="olf-start-show" title="Choose another show" aria-haspopup="dialog" onClick={onPick} data-testid="start-show">
            {show.title}
            <DockIcon d={DOCK_ICON.down} />
          </button>
          ?
        </h1>
      ) : (
        <h1 id="shows-start-title">What do you want to make?</h1>
      )}
      {show?.read_only && onCopy ? (
        <button type="button" className="run" aria-disabled={copying} onClick={() => copying || onCopy()} data-testid="start-copy">
          {copying ? "Copying…" : "Make a copy to write in it"}
        </button>
      ) : none ? (
        <NoAgent testId="start-no-agent">
          <button type="button" className="run" aria-disabled={looking} onClick={() => void look()} data-testid="start-look">
            {looking ? "Looking…" : "Look again"}
          </button>
        </NoAgent>
      ) : list.known ? (
        <ComposerBox show={show || NO_SHOW} composer={composer} threads={threads} about="" first={show ? `Ask for a change, a new ${isMovie(show) ? "scene" : thing(show)}, or a look at the whole film` : template?.hint || "Say it in your words, or attach a script or pictures"} needed={!show} waits={opening} chip={() => ""} voice={voice} onSend={() => void submit()} />
      ) : null}
      {!show && !none && list.known ? (
        <TemplateCards
          chosen={template?.id || ""}
          onChoose={(id) => {
            console.info("[shows] template", id || "none");
            composer.change({ template: id || undefined });
            if (id) composer.box.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
      {list.failed || error ? (
        <p className="shows-error" role="alert" data-testid="shows-error">
          {error || `The agents of this computer did not load: ${list.failed}`}
        </p>
      ) : null}
      {!list.known && list.failed ? (
        <button type="button" className="run" aria-disabled={looking} onClick={() => void look()} data-testid="start-look">
          {looking ? "Looking…" : "Look again"}
        </button>
      ) : null}
      {none || children ? (
        <div className="olf-start-links">
          {none ? (
            <button type="button" className="olf-link" onClick={onByHand} data-testid="start-by-hand">
              Set up by hand
            </button>
          ) : null}
          {children}
        </div>
      ) : null}
    </section>
  );
}
