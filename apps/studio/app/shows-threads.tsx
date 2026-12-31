"use client";

import { Fragment, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { NEW_THREAD, AGENT_LABELS, type AgentState, type OlfAgent, type OlfCite, type OlfCut, type OlfDraftCite, type OlfFile, type OlfMessage, type OlfNote, type OlfQuote, type OlfShow, type OlfThread, type OlfTurn, type ThreadTree, agentAnswer, agentCount, agentName, agentState, agentTeam, chipCaret, chipKey, citeSpans, citeTokens, clockText, draftParts, editDraft, isWorldProposal, latest, linkWithTalk, nextCite, noteLive, offeredAgent, packageParts, takeName, threadFamily, threadNotes, threadShot, threadTree, threadsAbove, turnLive, turnNews, unread, updatedText, workFolds } from "../lib/shows";
import { openQuestion } from "../lib/shows-activity";
import { stillOf, threadPlace } from "../lib/shows-assets";
import { soundName, soundPlace } from "../lib/shows-sounds";
import { colorWaits } from "../lib/shows-grade";
import { openSteps, stepWorks } from "../lib/shows-step";
import { takeWaits } from "../lib/shows-take";
import { citesShown, parseMessage, titleOf } from "../lib/shows-markdown";
import { uploadFile } from "../lib/upload";
import { type Allowed, AllowPopup, type Budget, ModeMenu, allow, useAllowed } from "./shows-alone";
import { message, olf, send, useOlfRoute } from "./shows-api";
import { BarEntries } from "./shows-bar";
import { AgentLine, choiceKept, ModelRows, useModel } from "./shows-model";
import { FileChips, MAX_FILES, NOTE_ACCEPT, fileRefused, filesIn, useFileDrop } from "./shows-files";
import { CopyPrompt, NoAgent, showPrompt } from "./shows-no-agent";
import { Markdown } from "./shows-markdown";
import type { Picked } from "./shows-marks";
import { useNextNote } from "./shows-predict";
import { QuoteBox, QuoteButton, QuoteRows, Quoted, showWords } from "./shows-quote";
import { QuestionCard } from "./shows-question";
import { StepPopup } from "./shows-step";
import type { Voice } from "./shows-voice";
import { type WorldPoint, pointWords, threadFace } from "../lib/shows-world";
import { focusLate, useMenuEscape } from "./ui/focus";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { keep, kept, useKept } from "./ui/kept";
import "./shows-direction.css";

/**
 * Review threads in the director view (COREPRODUC-851): the director writes a note beside the viewer
 * and cites frames of the take on screen; an agent answers in the same thread (`vinci.olf_reply`,
 * `vinci.olf_annotate`). A thread is a file in the show (`vinci_olf.threads`), so a note never
 * changes a take, its state or the cut. "Settled" is the director's word for a thread that is done;
 * takes and shots are "Approved".
 */

const POLL_MS = 3000;
const [MAX_CITES, MAX_TEXT] = [20, 4000]; // as in vinci_olf.threads
const AGENT_KEY = "vinci-shows-agent"; // the agent this computer chose last ("" is No agent)
/** On the window after a note of the open show changed (sent, deleted, settled) or its agent started: Activity reads its list (COREPRODUC-999). `detail`: a note was sent, and it starts a thread (true) or not. */
export const NOTE_EVENT = "vinci-shows-note";

/** The threads of the open show, and what the page does with them. */
export type Threads = {
  /** False on a host: it has no review threads yet (COREPRODUC-887), so no list and no composer. */
  on: boolean;
  /** The first read is done: before it, no threads means "not known yet". */
  known: boolean;
  threads: OlfThread[];
  /** One for each picture that a message cites, the newest first; only pictures that their take still has. */
  notes: OlfNote[];
  error: string;
  /** What to say when the last reads of the notes failed: the turns can be old (COREPRODUC-927). Else "". */
  lost: string;
  hide: (thread: string, messages: string[], hidden: boolean) => Promise<void>;
  settle: (thread: string, settled: boolean) => Promise<void>;
  /** A title of the director's; "" gives the thread its first words again. */
  rename: (thread: string, title: string) => Promise<void>;
  /** Delete one of the director's messages for good (with its older versions), or with no message the whole thread. Refused when a message came after `last`. */
  remove: (thread: string, message: string, last: string) => Promise<void>;
  /** Post a message (`POST /olf/threads`), or a correction of one (`replaces`); throws the engine's words when it is refused. */
  post: (body: { thread: string; parts: OlfMessage["parts"]; cites: OlfDraftCite[]; files: Pick<OlfFile, "id" | "name">[]; episode: string; /** The shot of a new thread that cites no picture. */ shot?: string; /** The entry of the world that a new thread is about, or `world`. */ entry?: string; about?: WorldPoint[]; quotes?: OlfQuote[]; id: string; replaces?: string }) => Promise<{ thread: string; message: Pick<OlfMessage, "id" | "cites"> }>;
  /** The person's agent CLIs on this computer (COREPRODUC-861); none on a host or an older daemon, which have no `/olf/agents`. */
  agents: OlfAgent[];
  /** The agent's turn of each thread that has one: it works, or it ended badly. */
  turns: Record<string, OlfTurn>;
  /** What the agents of this show may do with no question, and what they used of its budget (`shows-alone.tsx`). */
  allowed: Allowed;
  /** A start that the daemon refused (another agent works there, 8 work now), by thread: a failed line of its own. */
  refused: Record<string, OlfTurn>;
  /** The last start or end of a turn, for a screen reader (never a step). */
  news: string;
  /** The list of agents was read, and none of them can answer. */
  none: boolean;
  /** `agents`, also while their list is still on its way; none when it does not load. */
  listed: () => Promise<OlfAgent[]>;
  /** The agent this computer chose last ("" is No agent), and a new choice. */
  remembered: string;
  remember: (agent: string) => void;
  /** Start the agent in a thread (the note is saved already); a refusal shows in the thread. */
  start: (thread: string, agent: OlfAgent) => Promise<void>;
  /** Stop the turn that works, or `close` the line of one that stopped or failed (it never stops a turn); false when the daemon did not answer. */
  stop: (thread: string, close?: boolean) => Promise<boolean>;
  /** Close the line of a refused start. */
  dismiss: (thread: string) => void;
  /** The agent whose adapter the person was asked about, and the install's state. */
  setup: { agent: OlfAgent; installing: boolean; error: string } | null;
  ask: (agent: OlfAgent | null) => void;
  /** Install the adapter (the person pressed Install): the agent when it is ready, else null. */
  install: () => Promise<OlfAgent | null>;
  /** Which thread started which (COREPRODUC-898). */
  tree: ThreadTree;
  /** The thread to open and focus in the list ("" none), and how to go to one: `at` is the page that has it, when this page does not (a shot, or `thread`: its own page). */
  goal: string;
  /** The first read is done. */
  read: boolean;
  goTo: (thread: string, at?: string) => void;
  /** Read the threads now, not at the next poll. */
  reload: () => Promise<void>;
  /** What the page shows below a message's words: the card of a proposed color, take or look (`shows-proposal.tsx`, `shows-take-proposal.tsx`, `shows-recast-proposal.tsx`), or of a step (`shows-step.tsx`). */
  below?: (row: OlfMessage, thread: string) => ReactNode;
};

/** The person chose No agent on this computer; before any choice it is false. */
export const choseNoAgent = (): boolean => {
  try {
    return window.localStorage.getItem(AGENT_KEY) === "";
  } catch {
    return false; // no storage: no choice
  }
};

/** The agent CLIs of this computer, and the one that it chose last (`useAgents`). */
export type AgentList = Pick<Threads, "agents" | "none" | "listed" | "remembered" | "remember" | "setup" | "ask" | "install">;
/** What the composer reads of the threads. The start page of a show has no thread yet, only the agents. */
type Talk = AgentList & Pick<Threads, "threads" | "turns" | "allowed">;

/**
 * The person's agent CLIs on this computer (`GET /olf/agents`), the last choice, and the install of an adapter.
 *
 * Args:
 *   on: Ask for them.
 *   say: Words for a screen reader.
 *
 * Returns:
 *   `known`: the list was read; `failed`: why it was not, else ""; `look`: read it again.
 */
export function useAgents(on: boolean, say: (words: string) => void = () => undefined): AgentList & { known: boolean; failed: string; look: () => Promise<void> } {
  const [agents, setAgents] = useState<OlfAgent[]>([]);
  const [known, setKnown] = useState(false);
  const [failed, setFailed] = useState("");
  const [remembered, setRemembered] = useState(() => {
    try {
      return window.localStorage.getItem(AGENT_KEY) || "";
    } catch {
      return ""; // no storage: No agent
    }
  });
  const [setup, setSetup] = useState<Threads["setup"]>(null);
  const reading = useRef<Promise<OlfAgent[]>>(Promise.resolve([])); // the last read of the list
  const read = useCallback(async () => {
    try {
      const { agents: rows } = await olf<{ agents: OlfAgent[] }>("/agents");
      setAgents(rows);
      setKnown(true);
      setFailed("");
      console.info("[shows] agents on this computer", rows.map((one) => `${one.id}${one.ready ? "" : " (needs setup)"}`));
      return rows;
    } catch (err) {
      setFailed(message(err));
      console.warn("[shows] could not list the agents", { error: message(err) });
      return [];
    }
  }, []);
  const look = useCallback(async () => void (await (reading.current = read())), [read]);
  useEffect(() => {
    if (on) void look();
  }, [on, look]);
  const install = async () => {
    if (!setup || setup.installing) return null;
    const { agent } = setup;
    setSetup({ agent, installing: true, error: "" });
    console.info("[shows] installing an agent adapter", { agent: agent.id, package: agent.package });
    try {
      const { agents: rows } = await olf<{ agents: OlfAgent[] }>("/agents/install", send("POST", { agent: agent.id }));
      reading.current = Promise.resolve(rows);
      setAgents(rows);
      const ready = rows.find((row) => row.id === agent.id && row.ready) || null;
      if (!ready) throw new Error(`${agent.name} is still not ready. Try again.`);
      setSetup(null);
      say(`${agent.name} is ready.`);
      console.info("[shows] agent adapter installed", { agent: agent.id });
      return ready;
    } catch (err) {
      setSetup({ agent, installing: false, error: message(err) });
      console.warn("[shows] the agent adapter did not install", { agent: agent.id, error: message(err) });
      return null;
    }
  };
  return {
    agents: on ? agents : [],
    none: on && known && !agents.some((one) => one.ready),
    listed: async () => (on ? reading.current : []),
    known,
    failed,
    look,
    remembered,
    remember: (agent) => {
      setRemembered(agent);
      try {
        window.localStorage.setItem(AGENT_KEY, agent);
      } catch {
        // no storage: the choice lives while the page does
      }
      console.info("[shows] agent chosen", { agent: agent || "none" });
    },
    setup,
    ask: (agent) => setSetup((old) => (old?.installing ? old : agent && { agent, installing: false, error: "" })), // an install in flight is not cancelled
    install,
  };
}

/** Start an agent in a thread (`POST /olf/threads/agent`): its turn, or a failed one with the daemon's reason. */
async function askTurn(path: string, thread: string, one: OlfAgent): Promise<{ turn: OlfTurn; refused: boolean }> {
  await choiceKept(); // Send right after a choice of the model
  try {
    const { turn } = await olf<{ turn: OlfTurn }>("/threads/agent", send("POST", { path, thread, agent: one.id }));
    console.info("[shows] agent turn started", { thread, agent: one.id, state: turn.state });
    return { turn, refused: false };
  } catch (err) {
    console.warn("[shows] the agent did not start", { thread, agent: one.id, error: message(err) });
    return { turn: { agent: one.id, name: one.name, state: "failed", step: "", error: message(err) }, refused: true };
  }
}

/** Starts that the daemon refused before the page of their thread was there: that page shows them (`startFirst`). */
let turnedDown: Record<string, OlfTurn> = {};

/** Start the agent of a thread whose page opens next. */
export async function startFirst(path: string, thread: string, one: OlfAgent): Promise<void> {
  const { turn, refused } = await askTurn(path, thread, one);
  if (refused) turnedDown = { [thread]: turn };
}

/** The thread that the person goes to on another page: a page of another episode mounts again and starts with it. */
let going = "";

/**
 * Read a show's threads every few seconds while the page is on screen. A read that brings nothing
 * new changes nothing on the page, so it never moves the focus, the cursor or an open menu.
 *
 * Args:
 *   show: The open show.
 *   onRefresh: Load the show again (a message names a take that this page does not have yet): false when it did not load.
 *   onPage: Open the page where the thread that the person goes to is: a shot, or `thread` for its own page.
 */
export function useThreads(show: OlfShow, onRefresh: () => Promise<boolean>, onPage: (at: string, thread: string) => void): Threads {
  const on = useOlfRoute("/olf/threads");
  const agentsOn = useOlfRoute("/olf/agents") && on && !show.read_only;
  // Another talk of this show is another page: it starts with what the last page knew, so its words are there at once.
  const [rows, setRows] = useKept<OlfThread[]>(`threads:${show.path}`, []);
  const [served, setServed] = useKept<Record<string, OlfTurn>>(`turns:${show.path}`, {}); // the daemon's turns
  const [budget, setBudget] = useKept<Budget | null>(`budget:${show.path}`, null);
  const [refused, setRefused] = useState(turnedDown); // starts the daemon refused: they show as a failed turn
  useEffect(() => void (turnedDown = {}), []);
  const [news, setNews] = useState("");
  const { agents, none, listed, remembered, remember, setup, ask, install } = useAgents(agentsOn, setNews);
  const [read, setRead] = useKept(`read:${show.path}`, false); // the first read is done: the turns it brings are no news
  const [error, setError] = useState("");
  const [misses, setMisses] = useState(0); // reads that failed one after another
  const [why, setWhy] = useState(""); // what the engine answered to the last one: the folder of the show is gone
  const asked = useRef(new Set<string>()); // takes, and stamps of the show, that this page already loaded the show for
  const loading = useRef(false); // a load of the show that this hook asked for still runs
  const run = useRef(0);
  const failed = useRef(0); // when the last change failed
  const now = useRef({ show, onRefresh });
  now.current = { show, onRefresh };
  const { path } = show;
  /** Read the threads, for the page and for the caller (none when the read fails). */
  const load = useCallback(async (): Promise<OlfThread[]> => {
    const mine = ++run.current;
    try {
      const { threads, turns = {}, budget = null, stamp, renders } = await olf<{ threads: OlfThread[]; turns?: Record<string, OlfTurn>; budget?: Budget | null } & Pick<OlfShow, "stamp" | "renders">>(`/threads?path=${encodeURIComponent(path)}`);
      if (mine !== run.current) return threads; // a newer read owns the list
      setRows((old) => (JSON.stringify(old) === JSON.stringify(threads) ? old : threads));
      setServed((old) => (JSON.stringify(old) === JSON.stringify(turns) ? old : turns));
      setBudget((old) => (JSON.stringify(old) === JSON.stringify(budget) ? old : budget));
      setRead(true);
      setMisses(0);
      if (Date.now() - failed.current > 10_000) setError(""); // the connection is back, and the person had time to read it
      // Also the take of a proposal, and a proposal whose paid render only comes in when the show loads.
      const made = ({ id, proposal: one }: OlfMessage) =>
        (!one || !("renders" in one || one.kind === "take") ? [] : one.kind === "take" ? [{ ...one, shot: "" }] : one.renders).flatMap((row) => (row.new_take ? [row.new_take] : row.state === "rendering" && row.why && !row.run ? [`${id} ${row.shot}`] : []));
      const takes = threads.flatMap((thread) => thread.messages.flatMap((row) => [...row.cites.map((cite) => cite.take), ...made(row)]));
      const { show } = now.current;
      const news = [...new Set(takes)].filter((take) => !show.takes[take]);
      // Another stamp: another window approved a take, or a take came that no thread cites (COREPRODUC-874).
      const fresh = [...news, ...(stamp && show.stamp && stamp !== show.stamp ? [stamp] : [])].filter((one) => !asked.current.has(one));
      const turned = renders && JSON.stringify(renders) !== JSON.stringify(show.renders); // a render started or ended, here or in another window
      // One load at a time; the read after it sees what is still new. Bug fixed before a release (found in a review): when a
      // show took longer to load than POLL_MS, each read started a load that dropped the one before, so none came to its end.
      if ((!fresh.length && !turned) || loading.current) return threads;
      for (const one of fresh) asked.current.add(one); // one load for each: a take can be gone for good
      console.info("[shows] the takes of the show changed: loading it again", { news: fresh, renders });
      loading.current = true;
      const loaded = now.current
        .onRefresh()
        .then((ok) => {
          if (!ok) for (const one of fresh) asked.current.delete(one); // the next read tries again
        })
        .finally(() => (loading.current = false));
      // A card waits for its new take. It does not wait for a file that changed: Use it and Undo change the film, and their
      // button stayed off until the whole show was here, so a quick press did nothing (found by a test of COREPRODUC-1022).
      if (news.length || turned) await loaded;
      return threads;
    } catch (err) {
      if (mine === run.current) {
        setMisses((n) => Math.min(n + 1, 2));
        setWhy(Number((err as Error).cause) < 500 ? message(err) : "");
      }
      console.warn("[shows] could not read the threads", { path, error: message(err) });
      return [];
    }
  }, [path]);
  useEffect(() => {
    if (!on) return;
    const tick = () => void (document.hidden || load());
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      run.current += 1; // drop the read that still runs
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [on, load]);
  // The show changed on this page (an approval, a render): each card says so now, not at the next read.
  const seen = useRef(show.stamp);
  useEffect(() => {
    if (!on || seen.current === show.stamp) return;
    seen.current = show.stamp;
    // Bug fixed (since COREPRODUC-874, found by a test of COREPRODUC-1024, 0 reports): when a file came back as it was
    // before, the page kept the error of its loss, as this stamp had its one load already.
    asked.current.delete(show.stamp || "");
    void load();
  }, [on, load, show.stamp]);
  const tree = useMemo(() => threadTree(rows), [rows]);
  const [goal, setGoal] = useState(() => going); // the page of another episode is a new one: it goes on to the thread
  useEffect(() => void (going = ""), []);
  /** The thread that a helper works for; "" for the director's threads, also a helper's that the director wrote in. */
  const boss = (thread: string) => {
    const row = rows.find((one) => one.id === thread);
    return row?.messages.some((one) => one.by.role === "director") ? "" : row?.started_by?.thread || ""; // also one that was deleted
  };
  const titled = (thread: string) => {
    const row = rows.find((one) => one.id === thread);
    return row ? titleOf(row) : ""; // "": it was deleted
  };
  const turnsKey = JSON.stringify(served);
  const before = useRef<Record<string, OlfTurn> | null>(null); // null: the first read, which is no news
  useEffect(() => {
    if (!read) return;
    const now = JSON.parse(turnsKey) as Record<string, OlfTurn>;
    const words = before.current ? turnNews(before.current, now, titled, boss) : "";
    before.current = now;
    if (words) setNews(words);
  }, [turnsKey, read]); // eslint-disable-line react-hooks/exhaustive-deps -- the titles of this moment are enough
  const start: Threads["start"] = async (thread, one) => {
    setRefused(({ [thread]: _, ...rest }) => rest);
    const { turn, refused } = await askTurn(path, thread, one);
    if (refused) {
      setRefused((old) => ({ ...old, [thread]: turn }));
      setNews(`${one.name} did not start in ${titled(thread) || "a note"}: ${turn.error}`);
    } else {
      run.current += 1; // a read that left before the start must not take the turn away again
      setServed((old) => ({ ...old, [thread]: turn }));
    }
    window.dispatchEvent(new Event(NOTE_EVENT));
    void load();
  };
  const stop: Threads["stop"] = async (thread, close = false) => {
    let done = true;
    try {
      await olf("/threads/agent", send("POST", { path, thread, [close ? "close" : "stop"]: true }));
      console.info("[shows] agent turn stopped or closed", { thread, close });
    } catch (err) {
      failed.current = Date.now();
      setError(message(err));
      console.warn("[shows] could not stop the agent", { thread, error: message(err) });
      done = false;
    }
    await load();
    return done;
  };
  /** One PATCH or DELETE /olf/threads (or several); a failure shows above the list until the next good read. */
  const patch = async (bodies: Record<string, unknown>[], method = "PATCH") => {
    setError("");
    try {
      for (const body of bodies) await olf("/threads", send(method, { path, ...body }));
      console.info("[shows] thread changed", method, bodies);
      window.dispatchEvent(new Event(NOTE_EVENT));
    } catch (err) {
      failed.current = Date.now();
      setError(message(err));
      console.warn("[shows] could not change the thread", { error: message(err) });
    }
    await load();
  };
  const post: Threads["post"] = async (body) => {
    const done = await olf<Awaited<ReturnType<Threads["post"]>>>("/threads", send("POST", { path, ...body })).catch(async (err) => {
      if (err.cause && err.cause !== 503) throw err; // the engine said no; 503 is the Studio's: the engine did not answer
      // Only the answer can be lost: then the list has the note, and the send is a good one.
      const rows = (await load()).flatMap((thread) => thread.messages.map((message) => ({ thread: thread.id, message })));
      const found = rows.find((row) => row.message.id === body.id);
      if (!found) throw err;
      return found;
    });
    console.info("[shows] note sent", { thread: done.thread, message: done.message.id, cites: body.cites.length, files: body.files.length, replaces: body.replaces || null });
    window.dispatchEvent(new CustomEvent(NOTE_EVENT, { detail: !body.thread }));
    await load();
    return done;
  };
  const live = on ? rows : [];
  const keepAllowed: Allowed["set"] = async (...given) => {
    await allow(path, ...given);
    await load();
  };
  const allowed = useAllowed(on ? budget : null, keepAllowed, () => live.filter((one) => !one.settled_at && waitsForYou(one, { threads: live, tree, turns: served })).map((one) => one.id));
  return {
    on,
    known: read,
    threads: live,
    notes: threadNotes(live).filter((note) => noteLive(show, note)).reverse(), // the newest first: its marks win on a shared frame
    error,
    // One miss is no news: the next read comes in 3 s.
    lost: misses > 1 ? why || "Vinci does not answer, so these notes can be old. They continue when it is back." : "",
    hide: (thread, messages, hidden) => patch(messages.map((row) => ({ thread, message: row, hidden }))),
    settle: (thread, settled) => patch([{ thread, settled }]),
    rename: (thread, title) => patch([{ thread, title }]),
    remove: (thread, message, last) => patch([{ thread, message, last }], "DELETE"),
    post,
    agents,
    none,
    listed,
    turns: on ? served : {},
    refused: on ? refused : {},
    allowed,
    news,
    remembered,
    remember,
    start,
    stop,
    dismiss: (thread) => setRefused(({ [thread]: _, ...rest }) => rest),
    setup,
    ask,
    install,
    tree,
    goal,
    read,
    goTo: (thread, at) => {
      if (thread) console.info("[shows] going to a thread", { thread, at: at || "this page" });
      if (thread && at === "thread") return onPage(at, thread);
      going = at ? thread : "";
      setGoal(thread);
      if (thread && at) onPage(at, thread);
    },
    reload: async () => void (on && (await load())),
  };
}

/**
 * What the composer holds: the thread it answers ("" starts one), the words, the citations and the files
 * (each is uploaded already, so they are there after a reload). `id` is
 * the message's ID once it was sent, until the draft changes: a second Send of the same draft (its answer
 * was lost, or the page was left) writes no second message. `replaces` is the director's message that
 * the draft corrects; the page's own draft then waits in `held`, and comes back after Send or ×. `agent` is
 * the person's choice in the agent menu for this draft ("" No agent); unset, the composer offers its default.
 * `ahead`: what the person typed after Send, before the answer: words of the next note.
 */
type Draft = { thread: string; text: string; cites: OlfDraftCite[]; /** Entries of the world that the note points at. */ about: WorldPoint[]; /** Words of agents that the note answers. */ quotes: OlfQuote[]; files: OlfFile[]; first: number; id: string; replaces?: string; held?: Draft; agent?: string; ahead?: string; /** The template of a new show (its start page): a choice says enough to send. */ template?: string };
const EMPTY: Draft = { thread: "", text: "", cites: [], about: [], quotes: [], files: [], first: 1, id: "" };

/** A draft and more words below its own. That is another message, so the ID goes. */
const plus = (draft: Draft, words = ""): Draft => (words ? { ...draft, text: [draft.text, words].filter(Boolean).join("\n"), id: "" } : draft);
/** A draft that did not go, as one text again: with what the person typed after Send. */
const whole = ({ ahead, ...draft }: Draft): Draft => plus(draft, ahead);

/** The draft after `old` was sent: the one that waited, with the numbers from `next` when it answers the same thread, and what the person typed after Send. */
function afterSend(old: Draft, next: number): Draft {
  const { held, ahead } = old;
  if (!held) return plus({ ...EMPTY, thread: old.thread, agent: old.agent }, ahead); // "No agent" in a thread stays for the next reply there
  if (held.thread !== old.thread || !held.cites.length) return plus(held, ahead);
  return plus({ ...held, first: next, text: citeTokens(held.text, held.first, held.cites.length, (place) => next + place - 1) }, ahead);
}

/** The composer of one page, from `useDraft`. */
export type Composer = ReturnType<typeof useDraft>;

/** Where the draft of a page is kept while the tab lives. */
const draftKey = (path: string, place: string) => `vinci-shows-draft:${path}:${place}`;

/** True while a talk has words or files that were not sent. */
export function hasDraft(path: string, thread: string): boolean {
  try {
    return Boolean(window.sessionStorage.getItem(draftKey(path, `thread:${thread}`)));
  } catch {
    return false; // no storage: they are gone with the page
  }
}

/** A file on its way to the daemon, and the draft that gets it. */
type Upload = { id: string; name: string; key: string };
// Bug fixed (first occurrence, found by a test on a busy computer, since COREPRODUC-865): a file was lost, with no word,
// when the person left the page while it uploaded. So the uploads are not in the page: they go on, and go along with the draft.
let uploading: Upload[] = [];
/** The composers on the screen, by the key of their draft. */
const COMPOSERS = new Map<string, { draft: (change: (old: Draft) => Draft) => void; uploads: (rows: Upload[]) => void; failed: (change: (old: string) => string) => void }>();
/** Why files did not come, by the key of a draft that was not on the screen then: said when the person is back. */
const MISSED = new Map<string, string>();
/** Say on a draft why a file did not come, after what it says already: each file has a word of its own. */
const notAdded = (key: string, why: string) => {
  const more = (old = "") => [old, why].filter(Boolean).join(" ");
  const composer = COMPOSERS.get(key);
  if (composer) composer.failed(more);
  else MISSED.set(key, more(MISSED.get(key)));
};
/** Send came before the files: true, and on the screen, only while one still uploads. */
const STILL = "Your files still upload. Send the note when they are there.";
const uploadsOf = (key: string) => uploading.filter((one) => one.key === key);
const setUploading = (rows: Upload[]) => {
  uploading = rows;
  for (const [key, composer] of COMPOSERS) composer.uploads(uploadsOf(key));
};

/**
 * Take the draft of a start page to the one of another show (COREPRODUC-1021): its words, its files and its agent.
 * Words that wait there stay, below them.
 */
export function moveDraft(from: string, to: string, place: string): void {
  if (from !== to) setUploading(uploading.map((one) => (one.key === draftKey(from, place) ? { ...one, key: draftKey(to, place) } : one)));
  try {
    const [one, two] = [from, to].map((path) => JSON.parse(window.sessionStorage.getItem(draftKey(path, place)) || "null") as Draft | null);
    if (!one || from === to) return;
    const files = [...one.files, ...(two?.files || []).filter((file) => !one.files.some((other) => other.id === file.id))].slice(0, MAX_FILES);
    window.sessionStorage.setItem(draftKey(to, place), JSON.stringify({ ...plus(whole(one), two ? whole(two).text : ""), files, id: "", agent: one.agent || undefined, template: undefined }));
    window.sessionStorage.removeItem(draftKey(from, place));
    console.info("[shows] the draft goes along to another show", { files: files.length });
  } catch (err) {
    console.warn("[shows] the draft did not go along", { error: message(err) }); // no storage, or a damaged draft: it stays
  }
}

/**
 * Put a wish in the message field of a talk, below what is there: the person reads it, changes it and sends it. A field that
 * is not on the screen has it when it comes.
 *
 * Args:
 *   thread: The talk; "": the new one of this show.
 */
export function wish(path: string, thread: string, words: string): void {
  const key = draftKey(path, thread ? `thread:${thread}` : NEW_THREAD);
  const add = (old: Draft): Draft => (whole(old).text.includes(words) ? old : plus(whole(old), words));
  const composer = COMPOSERS.get(key);
  console.info("[shows] a wish in the message field", { thread: thread || "new", here: Boolean(composer) });
  if (composer) {
    composer.draft(add);
    const box = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-text"]');
    // A touch does not open the keyboard: the words are there to read first.
    if (!byTouch()) window.requestAnimationFrame(() => (box?.focus(), box?.setSelectionRange(box.value.length, box.value.length)));
    return;
  }
  try {
    window.sessionStorage.setItem(key, JSON.stringify(add({ ...EMPTY, thread: thread || NEW_THREAD, ...(JSON.parse(window.sessionStorage.getItem(key) || "{}") as Partial<Draft>) })));
  } catch {
    // no storage: the person writes it
  }
}

/**
 * The composer's draft of one page (a shot, or an episode's cut). It stays in the session's storage,
 * so it is there again after a visit to another shot or a reload.
 *
 * Args:
 *   path: The show folder.
 *   place: The page: a shot ID, or `cut:<episode>`.
 *   threads: The show's threads, for the numbers that a reply's citations get.
 *   home: On a thread's own page, that thread: a draft answers it and never starts a new one.
 */
export function useDraft(path: string, place: string, threads: readonly OlfThread[], home = "") {
  const key = draftKey(path, place);
  const blank: Draft = { ...EMPTY, thread: home };
  const stored = (at: string): Draft => {
    try {
      const kept = JSON.parse(window.sessionStorage.getItem(at) || "{}") as Partial<Draft>;
      return { ...blank, ...kept, ...(kept.held && { held: { ...blank, ...kept.held } }) };
    } catch {
      return blank; // no storage, or a damaged draft
    }
  };
  const [kept, setDraft] = useState<Draft>(() => stored(key));
  const draft = whole(kept);
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState(() => uploadsOf(key));
  useLayoutEffect(() => {
    COMPOSERS.set(key, { draft: setDraft, uploads: setUploads, failed: setFailed });
    if (MISSED.has(key)) setFailed(MISSED.get(key)!);
    MISSED.delete(key);
    return () => void COMPOSERS.delete(key);
  }, [key]);
  const sending = useRef(false); // Send never fires twice
  const box = useRef<HTMLTextAreaElement>(null);
  const cursor = useRef<[number, number] | null>(null); // where the cursor was when the text field lost the focus
  const caret = useRef<number | null>(null);
  const undo = useRef<{ before: Draft; after: string; at: number } | null>(null); // the last chip that Backspace or Delete took
  const store = (next: Draft, at = key) => {
    try {
      if (next.text || next.cites.length || next.about.length || next.quotes.length || next.files.length || next.template || next.thread !== home) window.sessionStorage.setItem(at, JSON.stringify(next));
      else window.sessionStorage.removeItem(at);
    } catch {
      // no storage: the draft lives while the page does
    }
  };
  useEffect(() => store(kept), [key, kept, home]); // eslint-disable-line react-hooks/exhaustive-deps -- store only reads the key
  const gone = useRef(false); // the page is left: a dictation that it cut off still puts its words in the stored draft
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  useLayoutEffect(() => {
    if (caret.current === null || !box.current) return;
    box.current.setSelectionRange(caret.current, caret.current);
    cursor.current = [caret.current, caret.current];
    caret.current = null;
  });
  const sent = Boolean(kept.id) && threads.some((thread) => thread.messages.some((row) => row.id === kept.id));
  // A layout effect: a key that comes before it would keep the old words.
  useLayoutEffect(() => {
    if (!sent || busy) return; // the show has this draft: its answer was lost, or it came on another page
    setDraft((old) => afterSend(old, nextCite(threads.find((thread) => thread.id === old.thread))));
    setFailed("");
  }, [sent, busy]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the show gets this draft
  /** Change the draft. During a send only typed words count: they are for the next note (COREPRODUC-1002). */
  const change = (next: Partial<Draft>) => {
    undo.current = null;
    if (!sending.current) setDraft((old) => ({ ...whole(old), ...next, id: "" })); // `old`: an upload can end at any time
    else if (next.text !== undefined) setDraft((old) => ({ ...old, ahead: next.text }));
    if (gone.current) store({ ...draft, ...next, id: "" });
  };
  const target = threads.find((thread) => thread.id === draft.thread);
  // The note was corrected or deleted in another window: there is nothing to correct, and the words stay.
  const orphan = Boolean(draft.replaces && target) && !sent && !busy && !target?.messages.some((row) => row.id === draft.replaces && !row.replaced_by);
  useEffect(() => {
    if (!orphan) return;
    setDraft((old) => ({ ...whole(old), replaces: undefined, id: "" }));
    setFailed("This note was changed or deleted in another window. Your words are now a reply.");
    console.warn("[shows] the edited note is gone: the draft is a reply now");
  }, [orphan]);
  /**
   * Add files to the note. Each goes to the daemon now, as every upload of the Studio (`POST /assets`),
   * and is in the draft when it is there. A file that the note does not take says why; the words stay.
   */
  const attach = async (files: readonly File[]) => {
    if (sending.current || !files.length) return;
    const { replaces } = draft;
    const room = files.slice(0, Math.max(0, MAX_FILES - draft.files.length - uploads.length));
    const refused = [...room.map(fileRefused).filter(Boolean), ...(files.length > room.length ? [`A note has at most ${MAX_FILES} files.`] : [])];
    const list = room.filter((file) => !fileRefused(file)).map((file) => ({ id: `u-${messageId()}`, name: file.name, file }));
    setFailed(refused.join(" "));
    console.info("[shows] adding files to the note", { files: list.length, refused: refused.length }); // no names in the log
    setUploading([...uploading, ...list.map(({ id, name }) => ({ id, name, key }))]);
    const draftNow = (id: string) => uploading.find((one) => one.id === id)?.key; // none after ×
    for (const { id, name, file } of list) {
      if (!draftNow(id)) continue; // × while it waited
      try {
        const asset = await uploadFile<{ id: string }>("/vinci-api", file);
        const at = draftNow(id);
        if (!at) continue;
        const row = { id: `asset/${asset.id}`, name, type: file.type || typeOf(name), size: file.size };
        const put = (old: Draft): Draft => ({ ...whole(old), id: "", files: [...old.files.filter((one) => one.id !== row.id), row] });
        // To the draft it was added to: the page's own can wait behind an edit, and an edit can be over.
        const add = (old: Draft): Draft => (old.replaces === replaces ? put(old) : !replaces && old.held ? { ...old, held: put(old.held) } : old);
        const page = COMPOSERS.get(at);
        if (page) page.draft(add);
        else store(add(stored(at)), at);
      } catch (err) {
        const at = draftNow(id);
        if (at) notAdded(at, `${name} was not added: ${message(err).replace(/\.$/, "")}.`);
        console.warn("[shows] a file of the note did not upload", { type: file.type, bytes: file.size });
      } finally {
        setUploading(uploading.filter((one) => one.id !== id));
      }
    }
  };
  /** Take a file, or one that still uploads, off the note. */
  const detach = (id: string) => {
    setUploading(uploading.filter((one) => one.id !== id));
    setFailed("");
    change({ files: draft.files.filter((one) => one.id !== id) });
  };
  /** True, and says so, when a correction has words that were not sent: it must not get lost for another note. */
  const unsent = () => {
    const row = draft.replaces ? target?.messages.find((one) => one.id === draft.replaces) : undefined;
    const old = row && editDraft(row, draft.first);
    if (!old || (old.text === draft.text && JSON.stringify(old.cites) === JSON.stringify(draft.cites) && JSON.stringify(row.about || []) === JSON.stringify(draft.about) && JSON.stringify(row.quotes || []) === JSON.stringify(draft.quotes) && filesKey(row.files) === filesKey(draft.files))) return false;
    setFailed("Send your correction first, or press × to stop it.");
    window.setTimeout(() => box.current?.focus(), 0);
    return true;
  };
  // A reply's citations get the thread's next numbers. They are fixed when the first one is added: an
  // agent's marks that arrive while the director writes then do not renumber the text under the cursor.
  const first = draft.cites.length ? draft.first : nextCite(target);
  /**
   * Cite a frame, or each clip of a range in one step: the chips, and `[n]` at the cursor (or at the end,
   * when the field never had the focus). All of them or none: false when the note has no room for them.
   * `words` (a dictation) go after them, and are never lost to that: citations that do not fit stay out,
   * and words over the limit are cut. The caret is after the words, and the browser's Undo takes them back.
   */
  const add = (cite: OlfDraftCite | OlfDraftCite[], focus: boolean, words = ""): boolean => {
    const list = Array.isArray(cite) ? cite : [cite];
    if (sending.current || !(list.length || words)) return false;
    const fail = (words: string) => (setFailed(words), console.warn("[shows] citation refused", { words, cites: list.length }), false);
    if (draft.cites.length + list.length > MAX_CITES) return words && add([], focus, words), fail(`A note has at most ${MAX_CITES} citations${list.length > 1 ? `: this range needs ${list.length}` : ""}.`);
    const el = box.current;
    const [start, end] = el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : cursor.current || [draft.text.length, draft.text.length];
    const [before, after] = [draft.text.slice(0, start), draft.text.slice(end)];
    const tokens = list.map((_, i) => `[${first + draft.cites.length + i}]`).join(" ");
    const gap = words ? /^$|^[\s.,;:!?)]/ : /^\s/; // no space after the words at the end, or before a full stop
    let token = `${before && !/\s$/.test(before) ? " " : ""}${[tokens, words].filter(Boolean).join(" ")}${gap.test(after) ? "" : " "}`;
    const room = MAX_TEXT - before.length - after.length;
    const cut = token.length > room;
    if (cut && !words) return fail(`A note has at most ${MAX_TEXT} characters.`);
    if (cut && list.length) return add([], focus, words), false;
    if (cut) token = token.slice(0, room);
    caret.current = before.length + token.length;
    setFailed("");
    if (words && focus && el) {
      // As typed text, so Undo works: the field's own `onChange` then has the same text.
      el.focus({ preventScroll: true });
      el.setSelectionRange(start, end);
      document.execCommand("insertText", false, token);
    }
    change({ first, text: before + token + after, cites: [...draft.cites, ...list] });
    if (cut) fail(`A note has at most ${MAX_TEXT} characters: the end of your words is not in it.`);
    if (list.length) console.info("[shows] cited", list.map((one) => ({ take: one.take, time: one.time, end: one.end ?? null, mark: one.mark?.kind || "" })));
    if (focus) el?.focus({ preventScroll: true });
    return true;
  };
  /**
   * A key at a chip in the text (`chipKey`): the caret steps over it, or Backspace and Delete take its
   * `[n]` (and its citation, when no other `[n]` of it is left) in one step that Undo gives back.
   * True when the key did that, so the browser must not.
   */
  const chip = (key: string): boolean => {
    const el = box.current;
    if (!el || sending.current || el.selectionStart !== el.selectionEnd) return false;
    const at = el.selectionStart;
    const step = chipKey(draft.text, first, draft.cites.length, at, key);
    if (!step) return false;
    if (step.text === draft.text) {
      el.setSelectionRange(step.caret, step.caret);
      return true;
    }
    caret.current = step.caret;
    const before = draft;
    change({ first, text: step.text, cites: step.place ? draft.cites.filter((_, i) => i + 1 !== step.place) : draft.cites });
    undo.current = { before, after: step.text, at };
    console.info("[shows] removed a citation chip", { place: step.place, key });
    return true;
  };
  /** Undo right after a chip went: the chip and its citation come back. False: the browser's own undo. */
  const undoChip = (): boolean => {
    const last = undo.current;
    if (!last || last.after !== draft.text || sending.current) return false;
    undo.current = null;
    caret.current = last.at;
    setDraft((old) => ({ ...last.before, files: old.files, id: "" }));
    return true;
  };
  /** Remove one citation: its `[n]` goes, and the later numbers move down by one. */
  const remove = (place: number) => {
    const to = (other: number) => (other === place ? null : first + other - (other > place ? 2 : 1));
    change({ text: citeTokens(draft.text, first, draft.cites.length, to).trimStart(), cites: draft.cites.filter((_, i) => i + 1 !== place) });
  };
  /** Point at an entry of the world, or at a side or some words of it: a chip above the text. */
  const point = (one: WorldPoint) => {
    if (sending.current || draft.about.some((row) => row.entry === one.entry && row.part === one.part)) return;
    if (draft.about.length >= MAX_CITES) return setFailed(`A note points at ${MAX_CITES} things at most.`);
    change({ about: [...draft.about, one] });
    console.info("[shows] the note points at", one);
  };
  const unpoint = (place: number) => change({ about: draft.about.filter((_, i) => i !== place) });
  /**
   * Quote words of an agent, with the comment on them. On a page with several threads, the note then answers `thread`, the
   * one that shows the words, as Reply does. False when the note cannot take it now.
   */
  const quote = (one: OlfQuote, thread: string): boolean => {
    if (sending.current) return false;
    if (draft.quotes.length >= MAX_CITES) return setFailed(`A note has at most ${MAX_CITES} quotes.`), false;
    if (!home && !draft.replaces && thread && thread !== draft.thread) answer(thread);
    change({ quotes: [...draft.quotes, one] });
    console.info("[shows] quoted words of an agent", { message: one.message, letters: one.text.length, comment: Boolean(one.comment) });
    return true;
  };
  /** Change the comment on a quote of the draft, or take the quote away (null). */
  const requote = (place: number, comment: string | null): boolean => {
    if (sending.current) return false;
    change({ quotes: draft.quotes.flatMap((one, i) => (i !== place ? [one] : comment === null ? [] : [{ ...one, comment }])) });
    return true;
  };
  /** Answer another thread ("": a new thread); the numbers in the text follow. An edit stops: the page's draft answers. */
  const answer = (thread: string) => {
    if (sending.current || unsent()) return;
    const base = draft.replaces ? draft.held || blank : draft;
    const from = base.cites.length ? base.first : nextCite(threads.find((row) => row.id === base.thread));
    const next = nextCite(threads.find((row) => row.id === thread));
    undo.current = null;
    setDraft({ ...base, thread, first: next, text: citeTokens(base.text, from, base.cites.length, (place) => next + place - 1), id: "", agent: undefined }); // the thread's own agent is offered
    window.setTimeout(() => box.current?.focus(), 0);
  };
  /**
   * Correct one of the director's messages: its words and citations go in the composer, with the
   * thread's next numbers (a number is never used again). The page's draft waits in `held`.
   * Null stops the edit, and the page's draft comes back.
   */
  const edit = (thread: OlfThread | null, row?: OlfMessage) => {
    if (sending.current || (row && row.id !== draft.replaces && unsent())) return;
    const held = draft.replaces ? draft.held : draft;
    undo.current = null;
    setFailed("");
    if (!thread || !row) {
      setDraft(held || blank);
      console.info("[shows] stopped editing a note");
    } else {
      const next = nextCite(thread);
      const { text, cites } = editDraft(row, next);
      caret.current = text.length;
      setDraft({ ...EMPTY, thread: thread.id, replaces: row.id, text, cites, about: row.about || [], quotes: row.quotes || [], files: row.files || [], first: next, held });
      console.info("[shows] editing a note", { thread: thread.id, message: row.id, cites: cites.length });
    }
    window.setTimeout(() => box.current?.focus(), 0);
  };
  /** The agent that Send starts ("" none): the person's choice for this draft, else the thread's last one, else the remembered one. */
  const agentOf = (threads: Talk, agents = threads.agents) => draft.agent ?? offeredAgent(agents, target, threads.turns[draft.thread], threads.remembered);
  /** Choose the agent of this draft; it changes no words, so a send again is still the same message. */
  const choose = (agent: string) => setDraft((old) => ({ ...old, agent }));
  /**
   * Send the draft. A new thread with no citation cites the frame on screen (`here`), so the note is
   * on this page; on the page of a shot with no picture it names the `shot` (COREPRODUC-1012), and on World the
   * `entry` that it is about, or `world`. A refused send keeps
   * the words and the chips, and says why; so does a new note on a full cut with no picture, because no page
   * would list a thread that cites nothing. With an agent chosen,
   * the saved note then starts its turn (COREPRODUC-861): once for each message, and never on a
   * reload; a refused start leaves the note saved and shows in the thread.
   */
  const submit = async (threads: Talk & Pick<Threads, "post" | "start">, episode: string, here: () => OlfDraftCite | null, shot = "", entry = "") => {
    if (sending.current || (!draft.text.trim() && !draft.cites.length && !draft.quotes.length && !draft.files.length && !uploads.length && !draft.template)) return;
    if (uploads.length) return setFailed(STILL);
    // A correction that cites nothing in a thread where nothing else cites keeps the thread on this page (its own page needs no citation).
    const bare = !home && !entry && (!draft.thread || (draft.replaces && !target?.started_by && !target?.shot && !target?.entry && !target?.messages.some((row) => row.id !== draft.replaces && !row.replaced_by && row.cites.length)));
    const own = draft.cites.length || !bare ? null : here();
    const about = own || draft.cites.length || draft.thread ? "" : shot;
    if (!own && !draft.cites.length && bare && !about) return setFailed("There is no picture here to point at. Open a take that has its file.");
    const cites = own ? [own] : draft.cites;
    const id = draft.id || messageId();
    setDraft({ ...draft, id });
    sending.current = true;
    setBusy(true);
    setFailed("");
    const end = (error: string, next = 0) => {
      const el = box.current;
      const [size, from, to] = el ? [el.value.length, el.selectionStart, el.selectionEnd] : [0, 0, 0];
      sending.current = false;
      cursor.current = null;
      // At once: a key that comes before the next drawing is for the text on the screen.
      flushSync(() => {
        if (next) setDraft((old) => afterSend(old, next));
        setFailed(error);
        setBusy(false);
      });
      // Older words came back above the new ones: the caret stays at its place in these.
      const more = (el?.value.length || 0) - size;
      if (more > 0 && document.activeElement === el) el?.setSelectionRange(from + more, to + more);
    };
    try {
      const done = await threads.post({ thread: draft.thread, parts: draftParts(draft.text, first, draft.cites.length), cites, files: draft.files.map(({ id, name }) => ({ id, name })), episode, id, ...(about ? { shot: about } : {}), ...(entry && !draft.thread ? { entry } : {}), ...(draft.about.length ? { about: draft.about } : {}), ...(draft.quotes.length ? { quotes: draft.quotes } : {}), ...(draft.replaces ? { replaces: draft.replaces } : {}) });
      end("", Math.max(nextCite(target) - 1, ...done.message.cites.map((one) => one.n)) + 1);
      // Bug fixed (first report, found by a test under load, since COREPRODUC-861): a note that was sent before the list
      // of agents was there started nobody, with no word.
      const agents = await threads.listed();
      const pick = agents.find((one) => one.ready && one.id === agentOf(threads, agents));
      if (pick) void threads.start(done.thread, pick);
      return { thread: done.thread, files: draft.files, agent: pick?.id || "" };
    } catch (err) {
      end(message(err));
      const words = draft.files.reduce((text, one) => text.replaceAll(one.name, "a file"), message(err)); // no names in the log
      console.warn("[shows] the note was not sent", { error: words });
    }
  };
  // Send clears the composer at once. The page still has the whole draft: its marks stay on the picture until the note has them.
  const shown: Draft = busy ? { ...EMPTY, thread: (kept.held || kept).thread, text: kept.ahead || "" } : draft;
  return { home, draft, shown, change, target, first, failed: uploads.length ? failed : failed.replace(STILL, "").trim(), busy, uploads, attach, detach, box, cursor, add, remove, point, unpoint, quote, requote, chip, undoChip, answer, edit, submit, agentOf, choose };
}

/** A new ID for a message: the same one again is the same message. */
export const messageId = (): string => `m-${[...crypto.getRandomValues(new Uint8Array(6))].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;

/** What tells two lists of files apart: their IDs in order. */
const filesKey = (files: readonly OlfFile[] = []) => files.map((one) => one.id).join(" ");

/** The type of a file that the browser does not know, from its ending: its chip shows by it. */
const typeOf = (name: string) => (/\.(txt|md|fountain)$/i.test(name) ? "text/plain" : /\.(mp4|mov|webm)$/i.test(name) ? "video/" : /\.(mp3|wav|m4a)$/i.test(name) ? "audio/" : "image/");

/** The newest message of a thread that the page shows: a delete takes no newer one with it. */
const newest = (thread: OlfThread) => thread.messages[thread.messages.length - 1].id;

/** The words of a citation's chip: its take and time, or why it does not go to its frame. */
function citeWords(show: Pick<OlfShow, "takes">, cite: Pick<OlfCite, "take" | "output">, place: string): string {
  const take = show.takes[cite.take];
  if (!take) return `${takeName(cite.take)} is gone`;
  if (take.output !== cite.output) return `${takeName(cite.take)} changed`;
  return place;
}

/** The styles that place text in the text field: the chip layer copies them, so each `[n]` sits on its characters. */
const PLACE = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-feature-settings", "font-variant-ligatures", "line-height", "letter-spacing", "word-spacing", "tab-size", "text-indent", "text-transform", "text-rendering", "white-space", "overflow-wrap", "word-break", "padding-top", "padding-left", "padding-bottom", "border-top-width", "border-right-width", "border-bottom-width", "border-left-width"];

/**
 * The composer, one box with its controls inside: a row of chips (one for each citation: a press shows its frame, × removes it), the files,
 * the text field, the paper clip and Send. The field stays a native `<textarea>` (undo, spelling, input methods and screen readers
 * work in it): its own text is clear, and a layer behind it draws the same text with a chip on each `[n]`
 * of a citation. A chip acts as one character (`chipKey`, `chipCaret`). ⌘ Enter or Ctrl Enter sends.
 * `about`: what the page shows (`Shot 07`, `the full cut`), "" for nothing. `first`: the words of the field on a
 * start page and on World. `pointed`: the words of a chip for an entry of the world. `needed`: an agent always answers here, so its menu has no "No agent".
 * `waits`: Send is off, because what it needs is not there yet.
 */
export function ComposerBox({ show, composer, threads, chip, about, first: start, pointed = (one) => one.part || one.entry, needed = false, waits = false, voice, onSend, onCite, onFiles }: { show: Pick<OlfShow, "path" | "takes">; composer: Composer; threads: Talk; first?: string; pointed?: (one: WorldPoint) => string; needed?: boolean; waits?: boolean; chip: (cite: OlfDraftCite) => string; about: string; voice: Voice; onSend: () => void; onCite?: (cite: OlfDraftCite) => void; /** Default: the files go on the note. */ onFiles?: (files: File[]) => void }) {
  const { shown: draft, change, first, failed, busy, box, cursor } = composer;
  const target = threads.threads.find((thread) => thread.id === draft.thread);
  const empty = !draft.text.trim() && !draft.cites.length && !draft.quotes.length && !draft.files.length && !draft.template;
  /** The comment that the person writes now: on words that they just selected, or on the quote at `place` of the draft. */
  const [remark, setRemark] = useState<{ quote: OlfQuote; anchor: Range | HTMLElement; thread: string; place?: number } | null>(null);
  const sendNow = useRef(onSend);
  sendNow.current = onSend; // of the newest draft: Send in the box of a quote adds the quote first
  const lost = (quote: OlfQuote) => !threads.threads.some((thread) => thread.messages.some((row) => row.id === quote.message));
  const picker = useRef<HTMLInputElement>(null);
  const clip = useRef<HTMLButtonElement>(null);
  const spans = citeSpans(draft.text, first, draft.cites.length);
  const layer = useRef<HTMLDivElement>(null);
  const now = useRef(composer);
  now.current = composer;
  const next = useNextNote(draft.replaces ? undefined : target?.next, draft, busy, box, (text) => change({ text }));
  // The layer follows the field's styles and size (a resize, a scrollbar), and its scroll on every change.
  const scroll = () => void (layer.current && box.current && ((layer.current.scrollTop = box.current.scrollTop), (layer.current.scrollLeft = box.current.scrollLeft)));
  const place = () => {
    const [el, back] = [box.current, layer.current];
    if (!el || !back) return;
    const css = getComputedStyle(el);
    for (const key of PLACE) back.style.setProperty(key, css.getPropertyValue(key));
    const bar = el.offsetWidth - el.clientWidth - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth);
    back.style.paddingRight = `${parseFloat(css.paddingRight) + bar}px`; // a scrollbar takes width from the text
    scroll();
  };
  useLayoutEffect(scroll);
  useLayoutEffect(place, [next.text]); // eslint-disable-line react-hooks/exhaustive-deps -- before the first paint: a prediction in the layer holds the room of the field
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Backspace and Delete come as `beforeinput` from every keyboard (a phone's sends no key name); so does Undo from a menu.
    const input = (event: InputEvent) => {
      if (!event.cancelable) return; // the browser does its own edit: one of us, not both
      const key = { deleteContentBackward: "Backspace", deleteContentForward: "Delete" }[event.inputType];
      if (key ? now.current.chip(key) : event.inputType === "historyUndo" && now.current.undoChip()) event.preventDefault();
    };
    const watch = new ResizeObserver(place);
    watch.observe(el);
    el.addEventListener("scroll", scroll);
    el.addEventListener("beforeinput", input);
    return () => {
      watch.disconnect();
      el.removeEventListener("scroll", scroll);
      el.removeEventListener("beforeinput", input);
    };
  }, [box]); // eslint-disable-line react-hooks/exhaustive-deps -- scroll reads the refs
  const pieces: ReactNode[] = [];
  let at = 0;
  for (const span of spans) {
    pieces.push(
      draft.text.slice(at, span.start),
      <span key={span.start} className="olf-chip-token">
        <span>[</span>
        {draft.text.slice(span.start + 1, span.end - 1)}
        <span>]</span>
      </span>,
    );
    at = span.end;
  }
  pieces.push(`${draft.text.slice(at)}\u200b`); // a last empty line has a height too
  // On a phone an empty field that nobody writes in is one row (shows-review.css), as in T3 Code: the talk needs the room.
  const [writes, setWrites] = useState(false);
  const rests = empty && !writes && !start && !busy && !failed && !draft.replaces && !composer.uploads.length && !threads.setup && !threads.none && !voice.on && !voice.ask;
  const label = start ? "Your message" : draft.replaces ? "Edit your note" : target ? `Reply to ${titleOf(target)}` : draft.thread ? "Reply" : "New note";
  return (
    <>
    {remark ? null : <QuoteButton onPick={(pick) => setRemark({ quote: pick.quote, anchor: pick.range, thread: pick.thread })} />}
    {remark ? (
      <QuoteBox
        quote={remark.quote}
        anchor={remark.anchor}
        added={remark.place !== undefined}
        most={MAX_TEXT}
        onSave={(words, how) => {
          const comment = words.trim();
          let done = false;
          // At once: Send takes the draft that has the quote.
          flushSync(() => {
            done = remark.place === undefined ? composer.quote({ ...remark.quote, comment }, remark.thread) : composer.requote(remark.place, comment);
            if (done) setRemark(null);
          });
          if (!done) return false;
          if (how !== "leave" && !byTouch()) box.current?.focus({ preventScroll: true });
          if (how === "send") sendNow.current();
          return true;
        }}
        onClose={() => {
          setRemark(null);
          if (!byTouch()) box.current?.focus({ preventScroll: true });
        }}
      />
    ) : null}
    {threads.allowed.form ? <AllowPopup allowed={threads.allowed} thread={target?.id || ""} typed={!empty} agent={composer.agentOf(threads)} onSend={onSend} /> : null}
    <form
      className="olf-composer"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
      data-testid="composer"
      data-editing={draft.replaces || undefined}
      data-rests={rests || undefined}
      onBlur={({ currentTarget: form }) => window.setTimeout(() => form.contains(document.activeElement) || setWrites(false), 150)} // after the click that took the focus
    >
      {draft.replaces ? (
        <p className="olf-composer-to olf-small-text" data-testid="composer-editing">
          <span>
            <b>Edit your note</b>
            {target ? ` in ${titleOf(target)}` : ""}
          </span>
          <button type="button" className="olf-x" aria-label="Stop editing" onClick={() => composer.edit(null)} data-testid="composer-stop">
            <span aria-hidden>×</span>
          </button>
        </p>
      ) : draft.thread !== composer.home ? ( // also when the thread is gone: × is the way back to a new note
        <p className="olf-composer-to olf-small-text">
          <span>
            Reply to <b>{target ? titleOf(target) : "a note"}</b>
          </span>
          <button type="button" className="olf-x" aria-label={composer.home ? "Reply in this thread" : "Write a new note in place of the reply"} onClick={() => composer.answer(composer.home)} data-testid="composer-new">
            <span aria-hidden>×</span>
          </button>
        </p>
      ) : null}
      {draft.cites.length || draft.about.length ? (
        <ul className="olf-cite-row" aria-label="Citations">
          {draft.about.map((one, i) => (
            <li key={`${one.entry} ${one.part}`} className="olf-cite is-draft w-chip" data-testid="composer-point">
              <span>{pointed(one)}</span>
              <button type="button" className="olf-x" aria-label={`Take ${pointed(one)} away`} onClick={() => (composer.unpoint(i), box.current?.focus())} data-testid="composer-unpoint">
                <span aria-hidden>×</span>
              </button>
            </li>
          ))}
          {draft.cites.map((cite, i) => (
            <li key={`${i}-${cite.take}-${cite.time}`} className="olf-cite is-draft" data-testid="composer-cite">
              <button type="button" className="olf-cite-go" aria-label={`Show citation ${first + i}: ${citeWords(show, cite, chip(cite))}`} onClick={() => onCite?.(cite)} data-testid="composer-cite-go">
                <i>{first + i}</i>
                <span>{citeWords(show, cite, chip(cite))}</span>
              </button>
              <button type="button" className="olf-x" aria-label={`Remove citation ${first + i}`} onClick={() => composer.remove(i + 1)} data-testid="composer-remove">
                <span aria-hidden>×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <QuoteRows
        quotes={draft.quotes}
        gone={lost}
        onShow={(quote) => QUOTES.show?.(quote)}
        onChange={(place, anchor) => setRemark({ quote: draft.quotes[place], anchor, thread: "", place })}
        onRemove={(place) => (composer.requote(place, null), box.current?.focus())}
      />
      <FileChips path={show.path} files={draft.files} uploads={composer.uploads} onRemove={(id) => (composer.detach(id), clip.current?.focus())} />
      <div className="olf-composer-field">
        <div ref={layer} className={`olf-composer-chips${next.text ? " is-next" : ""}`} aria-hidden data-testid="composer-chips">
          {next.text || pieces}
        </div>
        <textarea
          ref={box}
          className={`olf-input olf-composer-text${next.text ? " is-next" : target?.next ? " has-next" : ""}`}
          rows={2}
          maxLength={MAX_TEXT}
          value={draft.text}
          aria-label={label}
          placeholder={start || next.text || (draft.replaces ? "Correct your note" : `${draft.thread ? "Reply" : "Start a new thread"}${about && ` about ${about}`}…`)}
          onChange={(event) => (change({ text: event.target.value }), voice.hush())}
          onPaste={(event) => {
            const text = event.clipboardData.getData("text/plain");
            const { value, selectionStart, selectionEnd } = event.currentTarget;
            if (filesIn(event.clipboardData).length || value.length - (selectionEnd - selectionStart) + text.length <= MAX_TEXT) return;
            event.preventDefault(); // the field would cut it: a long script goes in as a file
            console.info("[shows] a long paste is a file of the note", { characters: text.length });
            void composer.attach([new File([text], "Pasted text.txt", { type: "text/plain" })]);
          }}
          onFocus={() => setWrites(true)} // only the field: with a press on the model the row must not move under the finger
          onBlur={(event) => void (cursor.current = [event.target.selectionStart, event.target.selectionEnd])}
          onSelect={(event) => {
            // A press or a tap in a chip puts the caret beside it; a selection takes the whole chip.
            const el = event.currentTarget;
            const [start, end] = [el.selectionStart, el.selectionEnd];
            const next = start === end ? [chipCaret(spans, start), chipCaret(spans, start)] : [chipCaret(spans, start, "start"), chipCaret(spans, end, "end")];
            if (next[0] !== start || next[1] !== end) el.setSelectionRange(next[0], next[1], el.selectionDirection);
          }}
          onKeyDown={(event) => {
            if (next.onKey(event)) return;
            const plain = !(event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing);
            if (plain && (event.key === "ArrowLeft" || event.key === "ArrowRight") && composer.chip(event.key)) return event.preventDefault();
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            onSend();
          }}
          data-testid="composer-text"
        />
        {next.hint}
      </div>
      <AgentSetup threads={threads} composer={composer} />
      {threads.none && !threads.setup && !needed ? (
        <NoAgent waits={threads.agents[0]?.name} testId="composer-no-agent">
          <CopyPrompt words={showPrompt(show.path, about, draft.text)} testId="composer-copy-prompt" />
        </NoAgent>
      ) : null}
      {voice.ask}
      <p className="olf-error" role="alert" data-testid="composer-error">
        {failed}
      </p>
      <div className="olf-composer-foot">
        <button ref={clip} type="button" className="olf-quiet olf-attach" aria-label="Add files" title="Add pictures, videos, sounds or text files" onClick={() => picker.current?.click()} data-testid="composer-clip">
          <DockIcon d={DOCK_ICON.clip} />
        </button>
        {threads.agents.length ? <AgentMenu path={show.path} threads={threads} composer={composer} needed={needed} /> : null}
        {composer.agentOf(threads) ? <ModeMenu allowed={threads.allowed} /> : null}
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept={NOTE_ACCEPT}
          onChange={(event) => {
            const files = [...(event.target.files || [])];
            if (onFiles) onFiles(files);
            else void composer.attach(files);
            event.target.value = ""; // the same file can be chosen again
          }}
          data-testid="composer-files"
        />
        {/* Above the controls: the composer grows upward, so they stay under the finger. */}
        {voice.line((cite) => citeWords(show, cite, chip(cite)))}
        {voice.button}
        <button type="submit" className="run olf-send" aria-label={busy ? "Sending…" : "Send"} title="Send (⌘ Enter)" onClick={() => byTouch() || box.current?.focus()} aria-busy={busy} aria-disabled={busy || empty || waits || composer.uploads.length > 0} data-testid="composer-send">
          {busy ? <span className="spinner" aria-hidden /> : <DockIcon d={DOCK_ICON.up} />}
        </button>
      </div>
      {voice.status}
    </form>
    </>
  );
}

/** Wait until the list shows a change, then focus the thread's ⋯ (when the thread is gone: the first thread's, else the text field). */
async function refocus(thread: string, gone: boolean) {
  for (let tries = 0; tries < 60; tries += 1) {
    await new Promise((done) => window.setTimeout(done, 16)); // first: a press outside of the title field moves the focus after the blur that ends the rename
    const more = document.querySelector<HTMLElement>(`[data-thread="${thread}"] [data-testid="thread-more"]`);
    if (gone !== Boolean(more)) return focusLate(more || document.querySelector<HTMLElement>('[data-testid="thread-more"]') || document.querySelector<HTMLElement>('[data-testid="composer-text"]'));
  }
  focusLate(document.querySelector<HTMLElement>(`[data-thread="${thread}"] [data-testid="thread-more"]`)); // the engine refused the change
}

/**
 * A ⋯ button and its menu: the arrows, Home and End move in it; Escape, Tab and a press outside close it. `close` closes
 * it and gives the focus back to ⋯.
 */
export function More({ label, testId, children, trigger, className = "olf-x", menu = label, pop = "" }: { label: string; testId: string; children: (close: () => void) => ReactNode; trigger?: ReactNode; className?: string; menu?: string; pop?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const shut = useCallback(() => setOpen(false), []);
  useMenuEscape(root, shut);
  useEffect(() => {
    const [button, menu] = [root.current?.querySelector("button"), root.current?.querySelector<HTMLElement>(".float-menu")];
    if (!open || !button || !menu) return;
    /** The room for a menu, top and bottom: below the page's top bar, which lies over it, and in the window. */
    const room = () => [Math.max(0, document.querySelector(".top")?.getBoundingClientRect().bottom || 0) + 4, window.innerHeight - 8];
    const [from, [high, low]] = [button.getBoundingClientRect(), room()];
    const up = menu.getBoundingClientRect().bottom > low && from.top - high > low - from.bottom;
    if (up) menu.dataset.up = "1"; // no room below, and more above
    menu.style.setProperty("--room", `${Math.floor(up ? from.top - high : low - from.bottom) - 6}px`);
    // A list cuts off what goes past its edge. There the menu takes its place from the window, and looks for its button in
    // each frame: it moves with a list that scrolls, a new window size and a row that moves (COREPRODUC-1011).
    let frame = 0;
    const { width } = menu.getBoundingClientRect();
    const follow = () => {
      const [now, [first, last]] = [button.getBoundingClientRect(), room()];
      menu.style.maxHeight = `${last - first}px`;
      const tall = menu.offsetHeight;
      const top = Math.max(first, Math.min(up ? now.top - 4 - tall : now.bottom + 4, last - tall));
      const over = top < now.bottom && top + tall > now.top; // no room for all of it: beside its button, so a double click hits no entry
      Object.assign(menu.style, { left: `${(over ? now.left - 4 : now.right) - width}px`, top: `${top}px` });
      frame = requestAnimationFrame(follow);
    };
    // Its button scrolled out of sight: it closes. A right-click can open it from a row that shows no button: then it stays as long as its row.
    const seen = new Set<Element>();
    const sight = new IntersectionObserver((all) => {
      for (const { target, isIntersecting } of all) {
        if (isIntersecting) seen.add(target);
        else if (seen.has(target)) {
          setOpen(false);
          button.focus({ preventScroll: true });
        }
      }
    });
    const past = menu.getBoundingClientRect().right + 8 - window.innerWidth;
    if (button.closest(".olf-talk, ul:not(.olf-helpers)")) {
      Object.assign(menu.style, { position: "fixed", inset: "auto", width: `${width}px`, overflowY: "auto" });
      follow();
      for (const one of [button, button.closest("li")]) if (one) sight.observe(one);
    } else if (past > 0) menu.style.translate = `${-past}px`; // a narrow window: all of it is on the screen
    (menu.querySelector<HTMLElement>('[aria-checked="true"]') || menu.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus(); // a choice opens on the chosen one
    const away = (event: PointerEvent) => void (root.current?.contains(event.target as Node) || setOpen(false));
    document.addEventListener("pointerdown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      cancelAnimationFrame(frame);
      sight.disconnect();
    };
  }, [open]);
  const close = () => {
    setOpen(false);
    root.current?.querySelector<HTMLElement>("button")?.focus();
  };
  return (
    <span
      className={`float-pop olf-thread-more ${pop}`}
      ref={root}
      // Tab left it. Safari and the Mac app do not focus a pressed button: they focus a parent of the menu (the thread's row), and the click must still come.
      onBlur={(event) => event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && !event.relatedTarget.contains(event.currentTarget) && setOpen(false)}
    >
      <button type="button" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} data-testid={testId}>
        {trigger || <span aria-hidden>⋯</span>}
      </button>
      {open ? (
        <div
          className="float-menu"
          role="menu"
          aria-label={menu}
          onKeyDown={(event) => {
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
            const at = items.indexOf(document.activeElement as HTMLElement);
            const [after, before] = [(at + 1) % items.length, (at - 1 + items.length) % items.length];
            const field = event.target instanceof HTMLInputElement; // there these keys move the caret
            const to = { ArrowDown: after, ArrowUp: before, ...(!field && { ArrowRight: after, ArrowLeft: before, Home: 0, End: items.length - 1 }) }[event.key];
            if (to === undefined) return;
            event.preventDefault();
            items[to]?.focus();
          }}
        >
          {children(close)}
        </div>
      ) : null}
    </span>
  );
}

/**
 * The agent menu in the composer's footer (COREPRODUC-861): No agent first, then the agent CLIs of this
 * computer, then the models and the efforts that the chosen one has (`shows-model.tsx`). A choice is
 * remembered on this computer. An agent that needs its adapter is not chosen: it asks first, in the
 * composer (`AgentSetup`), and nothing installs before Install. `needed`: No agent is no choice here.
 */
function AgentMenu({ path, threads, composer, needed }: { path: string; threads: Talk; composer: Composer; needed: boolean }) {
  const chosen = composer.agentOf(threads);
  const agent = threads.agents.find((one) => one.id === chosen);
  const name = agent?.name || (needed ? "Choose an agent" : "No agent");
  const model = useModel(agent?.ready ? agent.id : "", path, composer.shown.thread === NEW_THREAD ? "" : composer.shown.thread);
  const pick = (one: OlfAgent | null) => {
    if (one && !one.ready) {
      threads.ask(one);
      console.info("[shows] agent needs its adapter: asking first", { agent: one.id, package: one.package });
      return window.setTimeout(() => document.querySelector<HTMLElement>('[data-testid="agent-install"]')?.focus(), 0);
    }
    threads.ask(null);
    composer.choose(one?.id || "");
    threads.remember(one?.id || "");
  };
  return (
    <More
      label={[`Agent: ${name}`, model.name, model.effort && `${model.effort} effort`].filter(Boolean).join(", ")}
      menu="Agent that answers"
      testId="agent-menu"
      className="olf-quiet olf-agent-btn"
      pop="olf-agent-pick"
      trigger={
        <>
          <DockIcon d={DOCK_ICON.agent} />
          <span className="olf-agent-name" data-testid="agent-chosen">{name}</span>
          {model.name ? <span className="olf-model-name" data-testid="model-chosen">{model.name}</span> : null}
          {model.effort ? <span className="olf-model-effort" data-testid="effort-chosen">{model.effort}</span> : null}
          <DockIcon d={DOCK_ICON.down} />
        </>
      }
    >
      {(close) => (
        <>
          <AgentLine>
            {[...(needed ? [] : [null]), ...threads.agents].map((one) => (
              <button
                key={one?.id || "none"}
                type="button"
                role="menuitemradio"
                aria-checked={(one?.id || "") === chosen}
                className={(one?.id || "") === chosen ? "on" : undefined}
                onClick={() => (close(), pick(one))}
                data-testid="agent-option"
                data-agent={one?.id || ""}
              >
                <span>{one?.name || "No agent"}</span>
                {one && !one.ready ? <span className="muted">Set up</span> : null}
              </button>
            ))}
          </AgentLine>
          <ModelRows model={model} close={close} />
        </>
      )}
    </More>
  );
}

/**
 * The question before an agent's adapter installs, in the composer: which npm package at which version,
 * and that it runs the person's own agent with their sign-in and plan. Install shows its progress, then
 * the error (Try again), or chooses the agent. Cancel and the end give the focus back to the menu.
 */
function AgentSetup({ threads, composer }: { threads: AgentList; composer: Composer }) {
  if (!threads.setup) return null;
  const { agent, installing, error } = threads.setup;
  const [pkg, version] = packageParts(agent.package);
  const back = () => window.setTimeout(() => focusLate(document.querySelector<HTMLElement>('[data-testid="agent-menu"]')), 0);
  const install = async () => {
    const ready = await threads.install();
    if (!ready) return;
    composer.choose(ready.id);
    threads.remember(ready.id);
    back();
  };
  return (
    <div className="olf-agent-setup" role="group" aria-label={`Set up ${agent.name}`} aria-busy={installing} data-testid="agent-setup">
      <p>
        <b>{agent.name}</b> needs its adapter to answer here.
      </p>
      <p className="muted olf-small-text">
        Install the npm package <code>{pkg}</code>, version <code>{version || "?"}</code>, on this computer. It runs your own {agent.name}, with your own sign-in and plan.
      </p>
      {installing ? (
        <p className="olf-agent-progress olf-small-text" role="status" data-testid="agent-installing">
          <span className="olf-turn-dot" aria-hidden />
          Installing. This can take a few minutes.
        </p>
      ) : null}
      {error ? (
        <p className="olf-error" role="alert" data-testid="agent-setup-error">
          {error}
        </p>
      ) : null}
      <div className="olf-agent-setup-actions">
        {/* One button through the install: the focus stays on it. */}
        <button type="button" className="run olf-small" aria-disabled={installing} onClick={() => void (installing || install())} data-testid="agent-install">
          {installing ? "Installing…" : error ? "Try again" : "Install"}
        </button>
        {installing ? null : (
          <button type="button" className="ghost olf-small" onClick={() => (threads.ask(null), back())} data-testid="agent-cancel">
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

/** A finger and no mouse: the focus in a field brings the keyboard up. */
export const byTouch = (): boolean => window.matchMedia("(pointer: coarse)").matches;

/**
 * Keep the focus when an update takes away the control that has it: `find` gives the one that takes it
 * (from the control that went), so the focus never falls to the page.
 */
export function useKeptFocus(root: RefObject<HTMLElement | null>, find: (was: Element) => HTMLElement | null | undefined) {
  const held = useRef<Element | null>(null);
  held.current = root.current?.contains(document.activeElement) ? document.activeElement : null; // before this change lands
  useLayoutEffect(() => {
    if (held.current && (!document.activeElement || document.activeElement === document.body)) find(held.current)?.focus();
  });
}

/** What a Stop button says. With helpers it stops them too, so it says how many ("Stop all 3") and a screen reader hears who. */
function stopWords(turn: OlfTurn, where = ""): { words: string; label?: string } {
  const more = turn.helpers?.length || 0;
  const label = `Stop ${turn.name}${where && ` in ${where}`}`;
  if (more) return { words: `Stop all ${more + 1}`, label: `${label} and the ${agentCount(more)} that work${more === 1 ? "s" : ""} for it` };
  return { words: "Stop", label: where ? label : undefined };
}

/** Stop beside an agent's row: it says "Stopping…" until the agent ends and the button goes. */
function StopButton({ words, label, onStop, role, testId }: { words: string; label?: string; onStop: () => Promise<boolean>; role?: string; testId: string }) {
  const [stopping, setStopping] = useState(false);
  return (
    <button type="button" role={role} className="ghost olf-small" aria-label={stopping ? undefined : label} aria-disabled={stopping} onClick={() => void (stopping || (setStopping(true), onStop().then(setStopping)))} data-testid={testId}>
      {stopping ? "Stopping…" : words}
    </button>
  );
}

/** An agent in one row: its name and its thread, then its state with the step (or what it waits for). */
function AgentWords({ name, title, state, turn, settled, waits }: { name: string; title: string; state: AgentState; turn?: OlfTurn; settled?: boolean; /** What it proposes and waits for the director ("Color proposed"), else "". */ waits?: string }) {
  const more = state === "waiting" ? ` for ${turn?.helpers ? agentCount(turn.helpers.length) : "other agents"}` : state === "working" ? ` · ${turn?.step || "Starting"}` : "";
  return (
    <>
      <span className="olf-turn-dot" data-state={state} aria-hidden />
      <span className="olf-helper-words">
        <span>
          <b>{name}</b> {title}
        </span>
        <span className="olf-helper-state">
          <span className={state === "failed" ? "olf-turn-error" : undefined}>{AGENT_LABELS[state]}</span>
          {more}
          {waits ? ` · ${waits}` : ""}
          {settled ? " · Settled" : ""}
        </span>
      </span>
    </>
  );
}

/**
 * A thread that an agent started, in the thread of that agent (COREPRODUC-898): one row with the agent,
 * the title, the state and Stop while it works. A press opens the whole thread below it (`children`).
 */
function HelperRow({ thread, threads, open, onToggle, children }: { thread: OlfThread; threads: Threads; open: boolean; onToggle: () => void; children: ReactNode }) {
  const root = useRef<HTMLLIElement>(null);
  useKeptFocus(root, () => root.current?.querySelector<HTMLElement>("button"));
  const turn = threads.turns[thread.id];
  const up = threads.tree.above.get(thread.id);
  const state = agentState(thread, turn, up);
  return (
    <li ref={root} className="olf-helper" data-thread={thread.id} data-state={state} data-settled={thread.settled_at ? "1" : undefined} data-testid="helper">
      <div className="olf-helper-row olf-small-text">
        <button type="button" className="olf-helper-open" aria-expanded={open} onClick={onToggle} data-testid="helper-open">
          <AgentWords name={agentName(thread, turn, up)} title={titleOf(thread)} state={state} turn={turn} settled={Boolean(thread.settled_at)} waits={[colorWaits(thread) && "Color proposed", takeWaits(thread)].filter(Boolean).join(" · ")} />
          <span className="olf-helper-turn" aria-hidden>
            ›
          </span>
        </button>
        {turn && turnLive(turn) ? <StopButton {...stopWords(turn, titleOf(thread))} onStop={() => threads.stop(thread.id)} testId="helper-stop" /> : null}
      </div>
      {open ? <div className="olf-helper-body">{children}</div> : null}
    </li>
  );
}

/**
 * The agents at work in this show, above the composer (COREPRODUC-898): "2/3" says that 2 of the 3
 * agents of this work have ended. The menu lists each one with its thread, its state and Stop; a press
 * goes to the thread, also on another page (`placeOf`: "" for this one).
 */
function AgentsPill({ threads, placeOf }: { threads: Threads; placeOf: (thread: OlfThread) => string }) {
  const root = useRef<HTMLDivElement>(null);
  useKeptFocus(root, (was) => {
    const row = was.closest<HTMLElement>("[data-agent-row]")?.dataset.agentRow;
    const next = (row && root.current?.querySelector<HTMLElement>(`[data-agent-row="${row}"] button`)) || root.current?.querySelector<HTMLElement>("button");
    return next || document.querySelector<HTMLElement>('[data-testid="agent-menu"]') || document.querySelector<HTMLElement>('[data-testid="composer-text"]');
  });
  const { tree, turns } = threads;
  const rows = agentTeam(threads.threads, tree, turns);
  if (!rows.length) return null;
  const live = rows.filter((row) => turnLive(row.turn));
  const ended = rows.length - live.length;
  const tops = live.filter((row) => !live.some((other) => other.turn?.helpers?.includes(row.id))); // Stop on these stops all
  return (
    <div ref={root}>
      <More
        label={`Agents: ${ended} of ${rows.length} ended`}
        menu="Agents at work"
        testId="agents-pill"
        className="ghost olf-small olf-agents-btn"
        pop="olf-agents-pick"
        trigger={
          <>
            <span className="olf-turn-dot" aria-hidden />
            <span className="muted">Agents</span>
            <span data-testid="agents-count">
              {ended}/{rows.length}
            </span>
          </>
        }
      >
        {(close) => (
          <>
            {rows.map(({ id, thread, turn, level }) => {
              const title = thread ? titleOf(thread) : "a deleted note";
              return (
                <div key={id} role="none" className="olf-helper-row olf-small-text" style={{ paddingLeft: level * 14 }} data-agent-row={id} data-testid="agents-row">
                  <button type="button" role="menuitem" className="olf-helper-open" aria-disabled={!thread} title={thread ? undefined : "This note was deleted."} onClick={() => void (thread && (close(), threads.goTo(id, placeOf(thread))))} data-testid="agents-go">
                    <AgentWords name={agentName(thread, turn, tree.above.get(id))} title={title} state={agentState(thread, turn, tree.above.get(id))} turn={turn} />
                  </button>
                  {turn && turnLive(turn) ? <StopButton {...stopWords(turn, title)} role="menuitem" onStop={() => threads.stop(id)} testId="agents-stop" /> : null}
                </div>
              );
            })}
            {tops.length > 1 ? <StopButton words="Stop all" label={`Stop all: ${agentCount(live.length)}`} role="menuitem" onStop={async () => (await Promise.all(tops.map((row) => threads.stop(row.id)))).every(Boolean)} testId="agents-stop-all" /> : null}
          </>
        )}
      </More>
    </div>
  );
}

const EVENT_WORDS = { done: "Finished", failed: "Did not finish", stopped: "Stopped" };

/**
 * A message from another thread (COREPRODUC-898): a task, a word between agents, or how the work there
 * ended. One quiet line, so it never looks like the director's note; a press opens the words. The end of
 * a thread opens what its agent said (the message itself has only "Finished."), and is no button when
 * it said nothing.
 */
function Handoff({ row, task, threads, words }: { row: OlfMessage; task: boolean; threads: Threads; words: (row: OlfMessage) => ReactNode }) {
  const from = threads.threads.find((one) => one.id === row.by.thread);
  const said = row.event ? agentAnswer(from, row.created) : row;
  const what = row.event ? EVENT_WORDS[row.event] : task ? "Task" : "Message";
  const line = (
    <>
      <b>{row.by.name || "Agent"}</b>
      <span className={row.event === "failed" ? "olf-turn-error" : undefined}>{what}</span>
      <span className="olf-handoff-from">{task ? "" : from ? titleOf(from) : ""}</span>
      <span>{updatedText(row.created)}</span>
    </>
  );
  const props = { className: "olf-handoff olf-small-text", "data-message": row.id, "data-event": row.event || (task ? "task" : "message"), "data-testid": "thread-handoff" };
  if (!said) return <div {...props}><div className="olf-handoff-line">{line}</div></div>;
  return (
    <details {...props}>
      <summary className="olf-handoff-line">{line}</summary>
      {words(said)}
    </details>
  );
}

/** How a step of the show ended (`olf_steps.py`), in one quiet line: `3 pictures are ready, for $0.12.` */
const StepEnd = ({ row, path }: { row: OlfMessage; /** The show. */ path: string }) => {
  const [, words = row.text, label = "", place = ""] = /^(.*?)\[([^\]]+)\]\([^)]*(#shows\/[\w/.%-]+)\)$/.exec(row.text) || []; // the show that came in
  return (
    <>
    <p className="olf-offer-end olf-small-text" data-message={row.id} data-event={row.event} data-testid="step-end">
      <span>{words}</span>{" "}
      {place ? (
        <a className="olf-link" href={place}>
          {label}
        </a>
      ) : null}{" "}
      {updatedText(row.created)}
    </p>
    {row.files?.length ? (
      <div className="olf-made">
        <FileChips path={path} files={row.files} />
      </div>
    ) : null}
    </>
  );
};

/**
 * The agent's line in a thread (COREPRODUC-861), as T3 Code shows work in progress: a quiet row with its
 * step and Stop while it works, or the number of agents that it waits for (Stop then stops them too, and
 * says so); its error with Try again and × when it failed (or did not start: `refused`); a short line
 * with × when it was stopped. A screen reader hears the start and the end from the panel's status line,
 * never each step. When the line held the focus and its button goes (the turn ended, or ×), the focus
 * goes to × or to Reply, not to the page.
 */
function TurnLine({ thread, turn, refused, threads }: { thread: string; turn?: OlfTurn; refused?: boolean; threads: Threads }) {
  const root = useRef<HTMLDivElement>(null);
  const [stopping, setStopping] = useState(false);
  const live = turnLive(turn);
  if (stopping && !live) setStopping(false);
  useKeptFocus(root, () => {
    const home = document.querySelector(`[data-thread="${thread}"]`);
    // Not a button of a helper's thread that is open inside this one.
    return [...(home?.querySelectorAll<HTMLElement>('[data-testid="agent-close"], [data-testid="thread-reply"]') || [])].find((one) => one.closest("[data-thread]") === home);
  });
  if (!turn) return null;
  const again = threads.agents.find((one) => one.id === turn.agent && one.ready);
  const helpers = turn.helpers?.length || 0;
  const stop = stopWords(turn);
  return (
    <div ref={root} className="olf-turn olf-small-text" data-state={refused ? "refused" : turn.state} data-testid={refused ? "agent-refused" : "agent-turn"}>
      {live ? <span className="olf-turn-dot" data-state={turn.state} aria-hidden /> : null}
      <span className="olf-turn-text">
        {turn.state === "waiting" ? (
          <>
            <b>{turn.name}</b> waits for {helpers ? agentCount(helpers) : "other agents"}
          </>
        ) : live ? (
          <>
            <b>{turn.name}</b> is working<span className="muted" data-testid="agent-step"> · {threads.lost ? "Connection lost" : turn.step || "Starting"}</span>
          </>
        ) : turn.state === "stopped" ? (
          turn.error ? ( // not the person: the agent that started it, or a limit
            <>
              <b>{turn.name}</b> stopped: {turn.error}
            </>
          ) : (
            <>
              You stopped <b>{turn.name}</b>.
            </>
          )
        ) : (
          <>
            <b>{turn.name}</b> {refused ? "did not start" : "could not answer"}: <span className="olf-turn-error">{turn.error || "it ended with no reason"}</span>
          </>
        )}
      </span>
      {/* Stop and Try again are one button in one place, so the focus stays on it from one to the other. */}
      {live ? (
        <button type="button" className="ghost olf-small" aria-label={stopping ? undefined : stop.label} aria-disabled={stopping} onClick={() => void (stopping || (setStopping(true), threads.stop(thread).then(setStopping)))} data-testid="agent-stop">
          {stopping ? "Stopping…" : stop.words}
        </button>
      ) : turn.state === "failed" && again ? (
        <button type="button" className="ghost olf-small" onClick={() => void threads.start(thread, again)} data-testid="agent-retry">
          Try again
        </button>
      ) : null}
      {live ? null : (
        <button type="button" className="olf-x" aria-label={`Close the line of ${turn.name}`} onClick={() => (refused ? threads.dismiss(thread) : void threads.stop(thread, true))} data-testid="agent-close">
          <span aria-hidden>×</span>
        </button>
      )}
    </div>
  );
}

/** A menu item that asks once more in place, as Delete on a show card: the first press arms it, the second runs it. */
export function Armed({ label, sure, testId, onRun }: { label: string; sure: string; testId: string; onRun: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <button type="button" role="menuitem" className={armed ? "olf-danger" : undefined} onClick={() => (armed ? onRun() : setArmed(true))} onBlur={() => setArmed(false)} data-armed={armed || undefined} data-testid={testId}>
      {armed ? sure : label}
    </button>
  );
}

/** The ⋯ menu of a thread: Settle or Reopen, Hide marks or Show marks, Rename, Open on its own page (`onOpen`), and Delete note. */
export function ThreadMenu({ thread, threads, readOnly, onRename, onOpen, onGone, inBar = false }: { thread: OlfThread; threads: Threads; readOnly: boolean; onRename: () => void; /** Its entries are in the ⋯ of the top bar (`shows-bar.tsx`). */ inBar?: boolean; onOpen?: () => void; onGone?: () => void }) {
  const marked = thread.messages.filter((row) => !row.replaced_by && row.cites.some((cite) => cite.mark));
  const hidden = marked.length > 0 && marked.every((row) => row.hidden);
  if (readOnly) return null;
  /**
   * Run a change with the focus on this thread's ⋯. Settle and Reopen move the thread (into Settled,
   * which can be closed: then its summary), so the focus waits until the list shows the move.
   */
  const run = async (change: Promise<void>, settled?: boolean) => {
    await change;
    for (let tries = 0; settled !== undefined && tries < 60; tries += 1) {
      const row = document.querySelector<HTMLElement>(`[data-thread="${thread.id}"]`);
      if (row && Boolean(row.dataset.settled) === settled) {
        const more = row.querySelector<HTMLElement>('[data-testid="thread-more"]');
        return focusLate(more?.checkVisibility() ? more : document.querySelector<HTMLElement>('[data-testid="threads-settled"] > summary'));
      }
      await new Promise((done) => window.setTimeout(done, 16));
    }
  };
  const entries = (close: () => void) => (
    <>
      <button type="button" role="menuitem" onClick={() => (close(), void run(threads.settle(thread.id, !thread.settled_at), !thread.settled_at))} data-testid="thread-settle">
        {thread.settled_at ? "Reopen" : "Settle"}
      </button>
      {marked.length ? (
        <button type="button" role="menuitem" onClick={() => (close(), void run(threads.hide(thread.id, marked.filter((row) => row.hidden !== !hidden).map((row) => row.id), !hidden)))} data-testid="thread-hide">
          {hidden ? "Show marks" : "Hide marks"}
        </button>
      ) : null}
      <button type="button" role="menuitem" onClick={() => (close(), onRename())} data-testid="thread-rename">
        Rename
      </button>
      {onOpen ? (
        <button type="button" role="menuitem" onClick={() => (close(), onOpen())} data-testid="thread-open">
          Open on its own page
        </button>
      ) : null}
      <Armed
        label="Delete note"
        sure={thread.messages.filter((row) => !row.replaced_by).length > 1 ? "Delete note and answers" : "Delete for good"}
        testId="thread-delete"
        onRun={() => {
          close();
          onGone?.();
          void threads.remove(thread.id, "", newest(thread)).then(() => refocus(thread.id, true));
        }}
      />
    </>
  );
  if (inBar) return <BarEntries>{entries}</BarEntries>;
  return (
    <More label={`More for ${titleOf(thread)}`} testId="thread-more">
      {entries}
    </More>
  );
}

/**
 * The ⋯ menu of one of the director's own messages: Edit (in the composer) and Delete. A thread whose
 * other messages cite nothing would be on no page of a shot after the delete, so Delete then takes the whole
 * thread; not one that an agent started, or that is about a shot: that one shows without a citation. On its own
 * page (`home`) a thread goes only with its last message.
 */
/** The questions of an agent in the talk: one line that unfolds their text. The card asks them (`QuestionCard`), and the answer repeats them. */
function Asked({ count, children }: { count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const line = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) line.current?.scrollIntoView({ block: "start" }); // the card stands over the end of the talk, where the text unfolds
  }, [open]);
  return (
    <>
      <button ref={line} type="button" className="olf-worked olf-asked olf-small-text" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="asked">
        {`Asked ${count} question${count === 1 ? "" : "s"}`}
        <span className="olf-helper-turn" aria-hidden>
          ›
        </span>
      </button>
      {open ? children : null}
    </>
  );
}

function MessageMenu({ thread, row, home, threads, onEdit }: { thread: OlfThread; row: OlfMessage; home: boolean; threads: Threads; onEdit: (thread: OlfThread | null, row?: OlfMessage) => void }) {
  const rest = thread.messages.filter((one) => one.id !== row.id && !one.replaced_by);
  const whole = home || thread.shot || thread.entry ? !rest.length : !thread.started_by && !rest.some((one) => one.cites.length); // its thread goes with it
  return (
    <More label={`More for your note, ${updatedText(row.created)}`} testId="message-more">
      {(close) => (
        <>
          <button type="button" role="menuitem" onClick={() => (close(), onEdit(thread, row))} data-testid="message-edit">
            Edit
          </button>
          <Armed
            label="Delete"
            sure={whole && rest.length ? "Delete with the answers" : "Delete for good"}
            testId="message-delete"
            onRun={() => {
              close();
              onEdit(null); // an edit of this message has nothing left to correct
              void threads.remove(thread.id, whole ? "" : row.id, whole ? newest(thread) : "").then(() => refocus(thread.id, whole));
            }}
          />
        </>
      )}
    </More>
  );
}

/** A thread's title, or the field that renames it: Enter or leaving the field saves, Escape stops. */
export function ThreadTitle({ thread, threads, renaming, onDone }: { thread: OlfThread; threads: Threads; renaming: boolean; onDone: () => void }) {
  if (!renaming) return <b className="olf-thread-title">{titleOf(thread)}</b>;
  return (
    <TitleInput
      title={titleOf(thread)}
      onDone={(title) => {
        onDone();
        void (title === null ? Promise.resolve() : threads.rename(thread.id, title)).then(() => refocus(thread.id, false));
      }}
    />
  );
}

/** The field that renames a thread. `onDone` runs once: the new title ("": its first words again), or null for no change. */
export function TitleInput({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const done = useRef(false); // Enter and the blur after it save once
  const finish = (save: boolean, value: string) => {
    if (done.current) return;
    done.current = true;
    onDone(save && value.trim() !== title ? value.trim() : null);
  };
  return (
    <input
      className="olf-input olf-thread-rename"
      defaultValue={title}
      maxLength={60} // as vinci_olf.threads.MAX_TITLE
      aria-label="Note title"
      enterKeyHint="done"
      autoFocus
      onFocus={(event) => {
        done.current = false;
        event.currentTarget.select();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation(); // Escape here closes no menu and leaves no page
        finish(event.key === "Enter", event.currentTarget.value);
      }}
      onBlur={(event) => finish(true, event.currentTarget.value)}
      data-testid="thread-title-input"
    />
  );
}

/** "Started by Cursor Agent", with a way to the thread of that agent (`up`) when it is not around this one. */
function StartedBy({ thread, up, onUp }: { thread: OlfThread; up?: OlfThread; onUp?: () => void }) {
  return (
    <span className="olf-started olf-small-text" data-testid="thread-started-by">
      Started by {thread.started_by?.agent || "an agent"}
      {up ? (
        <>
          {" in "}
          <button type="button" className="olf-link" onClick={onUp} data-testid="thread-up">
            {titleOf(up)}
          </button>
        </>
      ) : null}
    </span>
  );
}

/** True when an agent of the thread, or of a thread below it, waits for the director: a question, or the next step of the show. */
function asks(thread: OlfThread, { threads, tree, turns }: Pick<Threads, "threads" | "tree" | "turns">): boolean {
  const mine = threadFamily(threads, tree, [thread.id]);
  return Boolean(openQuestion(mine)) || openSteps(mine, tree, turns).length > 0;
}

/** The same, or a proposal of the thread waits: a color, a take or a look. */
const waitsForYou = (thread: OlfThread, all: Pick<Threads, "threads" | "tree" | "turns">): boolean => asks(thread, all) || Boolean(colorWaits(thread) || takeWaits(thread));

/** How a thread stands, in one word: what it waits for the director with, else what its agent does. */
export function threadStand(thread: OlfThread, threads: Threads): { words: string; tone: "" | "wait" | "live" | "bad" | "off" } {
  if (thread.settled_at) return { words: "Settled", tone: "" };
  if (asks(thread, threads)) return { words: "Needs you", tone: "wait" }; // also while its helpers work, as in Activity
  const turn = threads.turns[thread.id];
  const state = agentState(thread, turn, threads.tree.above.get(thread.id));
  if (turnLive(turn)) return { words: AGENT_LABELS[state], tone: "live" };
  if (stepWorks(thread)) return { words: AGENT_LABELS.working, tone: "live" };
  if (colorWaits(thread) || takeWaits(thread)) return { words: "Needs you", tone: "wait" };
  return { words: AGENT_LABELS[state], tone: state === "failed" ? "bad" : state === "none" ? "off" : "wait" };
}

/** A thread as one row: its picture, its place and title, and its state. A press opens it. */
function ThreadRow({ show, thread, threads, onOpen }: { show: OlfShow; thread: OlfThread; threads: Threads; onOpen: () => void }) {
  const face = threadFace(show, thread);
  const still = face?.src || stillOf(show, threadShot(show, threads.tree, thread));
  const { words, tone } = threadStand(thread, threads);
  return (
    <button type="button" className="olf-thread-row" aria-expanded={false} onClick={onOpen} data-testid="thread-row">
      <span className={`olf-stage-thumb${face?.views ? " w-four" : ""}`}>{still ? <img src={still} alt="" loading="lazy" decoding="async" /> : null}</span>
      <span className="olf-stage-words">
        <span>{threadPlace(show, threads.tree, thread)}</span>
        <b className="olf-thread-title">{titleOf(thread)}</b>
      </span>
      <span className="olf-stand" data-tone={tone}>{words}</span>
    </button>
  );
}

/**
 * The messages of the talk (`id`): it opens at the newest words, and goes on to a new message while the person reads there. It
 * stays where it is when the panel beside it goes to another place.
 */
function Talk({ id, count, children }: { id: string; count: number; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const was = kept<{ end: boolean; top: number }>(`talk:${id}`);
  const end = useRef(was?.end ?? true); // the last words are on screen
  const top = useRef(was?.top ?? 0);
  useLayoutEffect(() => {
    if (!end.current && root.current) root.current.scrollTop = top.current;
  }, []);
  const follow = () => {
    if (!root.current || !end.current || root.current.dataset.stays) return;
    root.current.scrollTop = root.current.scrollHeight;
    top.current = root.current.scrollTop;
  };
  /** Only a scroll up leaves the end: the event comes a frame late, and the talk can be longer by then (the line of a working agent). */
  const moved = (el: HTMLDivElement) => {
    if (el.dataset.stays) end.current = false; // to the words of a quote (`showWords`)
    else if (el.scrollHeight - el.scrollTop - el.clientHeight < 48) end.current = true;
    else if (el.scrollTop < top.current) end.current = false;
    top.current = el.scrollTop;
    keep(`talk:${id}`, { end: end.current, top: top.current }); // now, not at the end: the next page is drawn before this one goes
  };
  const folded = useRef(-1000); // when the person last unfolded something here
  useLayoutEffect(follow, [count]);
  useEffect(() => {
    if (!root.current) return;
    // The composer below it grows with a chip, and a card grows when its price or its pictures come. Bug fixed (seen in 0.7.0,
    // 1 of 3 cards in a test, 0 reports, COREPRODUC-1073): the buttons of such a card were below the edge.
    const watch = new ResizeObserver(() => {
      const el = root.current;
      if (!el || performance.now() - folded.current > 400) return follow();
      if (el.scrollHeight - el.scrollTop - el.clientHeight >= 48) end.current = false; // what the person unfolds stays where it is
    });
    for (const one of [root.current, ...root.current.children]) watch.observe(one);
    return () => watch.disconnect();
  }, [count]);
  const unfolds = (at: EventTarget) => void (at instanceof Element && at.closest("summary, [aria-expanded]") && (folded.current = performance.now()));
  return (
    <div className="olf-talk" ref={root} onClickCapture={(event) => unfolds(event.target)} onScroll={(event) => moved(event.currentTarget)} data-testid="talk">
      {children}
    </div>
  );
}

/** Goes to the words of a quote: the conversation on the screen has it (`ThreadPanel`). */
const QUOTES: { show: ((quote: OlfQuote) => void) | null } = { show: null };

/** Show a message of the open talk, and give the focus to the first button of its card. */
export function toMessage(id: string): void {
  const row = document.querySelector<HTMLElement>(`.olf-talk [data-message="${id}"]`);
  row?.scrollIntoView({ block: "nearest" });
  focusLate(row?.querySelector<HTMLElement>(".olf-proposal button") || null, { preventScroll: true });
}

/**
 * The conversation panel of a page: its head, the threads of this page (the newest first) and the composer at
 * the bottom. A thread is one row (its picture, place, title and state) until a press opens it; the only thread
 * of a page and one that comes while the page is on screen are open. A chip of a message goes to its frame;
 * settled threads wait folded at the end.
 * A thread that an agent started is a row in that agent's thread, on each page that shows it. It stands
 * alone where only the thread itself is on the page. One that would be on no page (its parent is
 * deleted, or an agent outside the show started it, and it cites nothing) is in a fold on every page.
 * Files that are dropped or pasted anywhere on the panel go in the composer.
 * On a thread's own page (`home`, shows-thread-page.tsx) it is that conversation alone; the head has the title and the menu.
 */
export function ThreadPanel({
  show,
  threads,
  list,
  notes,
  cut,
  span: spanOf,
  picked,
  heading,
  composer,
  onReply,
  onFiles,
  editing,
  onEdit,
  onMark,
  away,
  home = "",
  head,
  intro,
  where = "",
  quiet = false,
}: {
  show: OlfShow;
  threads: Threads;
  home?: string;
  /** The panel's head (`PanelHead`). */
  head: ReactNode;
  /** Words above the threads: the shot's description, how to cite. */
  intro?: ReactNode;
  /** What the threads are on: `this shot`. */
  where?: string;
  /** Say nothing when there are none: `intro` has words of its own. */
  quiet?: boolean;
  /** The threads of this page: they cite this shot, or a take of this cut. */
  list: readonly OlfThread[];
  /** The notes of this page, for the frames that the chips go to. */
  notes: readonly OlfNote[];
  /** What the viewer can play for a note, so its time reads as the viewer's own clock; null: not in this viewer. */
  cut: (note: OlfNote) => OlfCut | null;
  /** Where a note is in that cut: its frames, or its sound. */
  span: (note: OlfNote, cut: OlfCut) => [number, number] | null;
  picked: Picked;
  /** The first words of a shot's place (the cut page names the shot). */
  heading?: (shot: string) => string;
  /** The composer and Reply, unless the page cannot write (a read-only sample). */
  composer: ReactNode;
  onReply?: (thread: string) => void;
  onFiles?: (files: File[]) => void;
  /** The director's message that the composer corrects now, and how to start or stop (null) an edit. */
  editing?: string;
  onEdit?: (thread: OlfThread | null, row?: OlfMessage) => void;
  onMark: (note: OlfNote, n: number, at: number) => void;
  /** Opens a thread of the list on another page (World: a thread about one entry); undefined: it opens in place. */
  away?: (thread: OlfThread) => (() => void) | undefined;
}) {
  const [renaming, setRenaming] = useState(""); // the thread whose title is a field now
  const [unfolded, setUnfolded] = useKept<ReadonlySet<string>>(home && `unfolded:${home}`, new Set()); // the helpers' threads and the folds of work that are open
  const toggle = (id: string) => setUnfolded((old) => new Set(old.has(id) ? [...old].filter((one) => one !== id) : [...old, id]));
  /** Open or fold a thread of the list. Its row and its head are two buttons: the focus goes from one to the other. */
  const flip = (id: string) => {
    toggle(id);
    window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-thread="${id}"] [data-testid="thread-row"]`)?.focus({ preventScroll: true }));
  };
  // A press on a mark of the picture opens the thread that says what it is.
  const pickedIn = notes.find((note) => note.id === picked?.note)?.thread;
  useEffect(() => {
    if (pickedIn) setUnfolded((old) => new Set([...old, ...way(pickedIn)]));
  }, [picked]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each press
  const drop = useFileDrop(onFiles);
  const { tree, goal, goTo } = threads;
  const listed = new Set(list.map((thread) => thread.id));
  const tops = list.filter((thread) => !threadsAbove(tree, thread.id).some((up) => listed.has(up.id)));
  const strays = home ? [] : threads.threads.filter((thread) => thread.started_by && !tree.above.has(thread.id) && !thread.messages.some((row) => row.cites.length));
  const alone = new Set([...tops, ...strays].map((thread) => thread.id)); // these are no row in another thread
  /** The threads from the one in the list down to `thread`; empty when this page does not have it. */
  const way = (thread: string) => {
    const path = [thread, ...threadsAbove(tree, thread).map((up) => up.id)];
    const top = path.findIndex((id) => alone.has(id));
    return top < 0 ? [] : path.slice(0, top + 1);
  };
  /** The page to go to for a thread: "" when it is on this one. From a thread's own page, each other thread opens on its own page. */
  const placeOf = (thread: OlfThread) => (way(thread.id).length ? "" : (!home && threadShot(show, tree, thread)) || "thread");
  const path = goal ? way(goal).join(" ") : "";
  useEffect(() => {
    if (!path) return;
    const [id] = path.split(" ");
    setUnfolded((old) => new Set([...old, ...path.split(" ")]));
    goTo("");
    void (async () => {
      // After this change is on the page, and after the page of a new shot gave the focus to its viewer.
      for (let tries = 0; tries < 60; tries += 1) {
        await new Promise((done) => window.setTimeout(done, 16));
        const home = document.querySelector<HTMLElement>(`[data-thread="${id}"]`);
        if (!home) continue;
        for (let fold = home.closest("details"); fold; fold = fold.parentElement?.closest("details") || null) fold.open = true;
        focusLate(home.querySelector<HTMLElement>(":scope > .olf-helper-row > button") || home, { preventScroll: true }); // the threads can load after their page
        // One that is longer than the list opens at its newest words, as on its own page: the buttons of a proposal are there.
        const room = home.closest(".olf-talk")?.clientHeight || 0;
        return home.scrollIntoView({ block: home.offsetHeight > room ? "end" : "nearest" });
      }
    })();
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each goal
  /** Go to the words that a note quotes. They can be in a fold, in the thread of a helper, or on the page of another thread. */
  const toQuote = async (quote: OlfQuote) => {
    const thread = threads.threads.find((one) => one.messages.some((row) => row.id === quote.message));
    if (!thread) return;
    const id = latest(thread, thread.messages.find((row) => row.id === quote.message)!).id; // the agent can have corrected them
    const firsts = thread.messages.filter((one) => !thread.messages.some((other) => other.replaced_by === one.id));
    const fold = workFolds(firsts).find((one) => firsts.some((row) => one.hidden.has(row.id) && latest(thread, row).id === id));
    if (fold) setUnfolded((old) => new Set([...old, fold.id]));
    for (let tries = 0; tries < 90; tries += 1) {
      const words = document.querySelector<HTMLElement>(`.olf-talk [data-words="${id}"]`);
      if (words) return showWords(words, quote);
      document.querySelector<HTMLElement>(`.olf-talk [data-message="${id}"] .olf-asked[aria-expanded="false"]`)?.click();
      if (tries === 5) goTo(thread.id, placeOf(thread)); // not in what is open here
      await new Promise((done) => window.setTimeout(done, 16));
    }
  };
  useEffect(() => {
    QUOTES.show = (quote) => void toQuote(quote);
    return () => void (QUOTES.show = null);
  });
  const open = tops.filter((thread) => !thread.settled_at);
  // Open by itself: the only thread of the page, and one that comes while the page is on screen (the person's new one).
  const known = useRef<Set<string> | null>(null);
  const openIds = open.filter((thread) => !away?.(thread)).map((thread) => thread.id).join(" ");
  useEffect(() => {
    if (home || !threads.read) return;
    const ids = openIds.split(" ").filter(Boolean);
    const fresh = known.current ? ids.filter((id) => !known.current?.has(id)) : ids.length === 1 ? ids : [];
    known.current = new Set([...(known.current || []), ...list.map((thread) => thread.id)]);
    if (fresh.length) setUnfolded((old) => new Set([...old, ...fresh]));
  }, [openIds, threads.read, home]); // eslint-disable-line react-hooks/exhaustive-deps -- only a change of the list
  const readOnly = !onReply;
  const asked = home ? list.map((thread) => thread.id) : [...unfolded]; // the open threads: what they ask is above the composer
  /** One citation: its number, and where it goes (or why it cannot go there). */
  const chip = (row: OlfMessage, cite: OlfCite) => {
    const note = notes.find((one) => one.message === row.id && one.take === cite.take && one.time === cite.time && one.end === cite.end && one.n === (cite.sound && cite.n));
    const view = note ? cut(note) : null;
    const span = note && view ? spanOf(note, view) : null;
    const at = span && span[0];
    const last = span && cite.end !== null && !cite.sound ? span[1] - (cite.until - cite.end) : 0; // the start of its last frame
    const time = (cite.kind === "keyframe" && !cite.sound) || at === null ? "" : ` · ${clockText(at)}${last > at ? `–${clockText(last)}` : ""}`;
    const place = `${cite.sound ? `${home && heading ? soundPlace(cite, heading) : ""}${soundName(cite.sound)}` : `${heading ? `${heading(cite.shot)} · ` : ""}${takeName(cite.take)}`}${time}`;
    const words = citeWords(show, cite, at === null && note ? `${place} · not in this viewer` : place);
    const why = !note ? "" : !view ? "This take is not in this viewer." : at === null ? (cite.sound ? "This sound is not in this viewer." : "The cut trims this part of the take off.") : "";
    return (
      <button
        key={cite.n}
        type="button"
        className="olf-cite"
        aria-label={`Citation ${cite.n}: ${words}${cite.mark?.label ? `, ${cite.mark.label}` : ""}`}
        aria-pressed={Boolean(note) && picked?.note === note?.id && picked?.n === (cite.mark ? cite.n : 0)}
        aria-disabled={at === null} // not disabled: that drops the focus to the page
        title={why || undefined}
        onClick={() => {
          if (!note || at === null) return;
          if (row.hidden && cite.mark) void threads.hide(note.thread, [row.id], false); // a mark the person asks for is on the picture
          onMark(note, cite.mark ? cite.n : 0, at);
        }}
        data-testid="cite"
        data-n={cite.n}
      >
        <i>{cite.n}</i>
        {words}
        {cite.mark?.label ? <span className="olf-cite-label">{cite.mark.label}</span> : null}
      </button>
    );
  };
  /**
   * The words of a message with its chips, then the chips of its loose citations (an agent's marks and
   * a citation in code are no chips in its words). An agent's Markdown is formatted; the director's note
   * stays as typed. Never HTML. A link in the words of an agent goes to its place beside this talk.
   */
  const words = (row: OlfMessage, thread: string) => {
    const link = (to: string) => linkWithTalk(to, show, home || way(thread).at(-1) || thread);
    const agent = row.by.role === "agent";
    const cited = new Set(agent ? citesShown(parseMessage(row.parts)) : row.parts.flatMap((part) => (typeof part === "string" ? [] : [part.cite])));
    const loose = row.cites.filter((cite) => !cited.has(cite.n));
    const place = (n: number) => {
      const cite = row.cites.find((one) => one.n === n);
      return cite ? chip(row, cite) : `[${n}]`;
    };
    return (
      <>
        {row.quotes?.map((quote, i) => (
          <Quoted key={i} quote={quote} gone={!threads.threads.some((one) => one.messages.some((said) => said.id === quote.message))} onShow={() => void toQuote(quote)} />
        ))}
        {!row.parts.length ? null : agent ? (
          <Markdown id={row.id} show={show.title} parts={row.parts} chip={place} link={link} />
        ) : (
          <p className="olf-message-text">
            {row.parts.map((part, i) => (
              <span key={i}>{typeof part === "string" ? part : place(part.cite)}</span>
            ))}
          </p>
        )}
        {loose.length ? <span className="olf-cite-list">{loose.map((cite) => chip(row, cite))}</span> : null}
        {row.about?.length ? (
          <span className="olf-cite-list">
            {row.about.map((one) => (
              <span key={`${one.entry} ${one.part}`} className="olf-cite w-chip" data-testid="point">
                {pointWords(show, one)}
              </span>
            ))}
          </span>
        ) : null}
      </>
    );
  };
  /** The threads that a thread's agents started, as rows; a press opens one below its row. */
  const helpers = (rows: readonly OlfThread[]) =>
    rows.length ? (
      <ul className="olf-helpers" aria-label="Threads that this agent started">
        {rows.map((kid) => (
          <HelperRow
            key={kid.id}
            thread={kid}
            threads={threads}
            open={unfolded.has(kid.id)}
            onToggle={() => toggle(kid.id)}
          >
            {body(kid, true)}
          </HelperRow>
        ))}
      </ul>
    ) : null;
  /** A thread: its head, its messages with the threads that started between them, the agent's line and Reply. `row`: below its row, which has the title and Stop. */
  const body = (thread: OlfThread, row = false): ReactNode => {
    const firsts = thread.messages.filter((one) => !thread.messages.some((other) => other.replaced_by === one.id)); // first versions, in order
    const folds = workFolds(firsts);
    const kids = (tree.kids.get(thread.id) || []).filter((kid) => !alone.has(kid.id));
    // The message that a row follows. In the same second (`created` has whole seconds), an agent's words come after the helper that it started: a helper that fails at once is above its result.
    const after = (kid: OlfThread) => Math.max(firsts.filter((one) => one.created < kid.created || (one.created === kid.created && one.by.role === "director")).length - 1, 0);
    const up = tree.above.get(thread.id);
    const turn = threads.turns[thread.id];
    const page = thread.id === home; // the page around it has its title and menu, and the composer answers it
    return (
      <>
        {page ? null : (
          <div className="olf-note-head">
            {renaming === thread.id ? (
              <ThreadTitle thread={thread} threads={threads} renaming onDone={() => setRenaming("")} />
            ) : row ? null : (
              <button type="button" className="olf-thread-fold" aria-expanded onClick={() => flip(thread.id)} data-testid="thread-row">
                <span className="olf-helper-turn" aria-hidden>
                  ›
                </span>
                <ThreadTitle thread={thread} threads={threads} renaming={false} onDone={() => undefined} />
              </button>
            )}
            {thread.settled_at && !row ? <span className="olf-pill">Settled</span> : null}
            {row && renaming !== thread.id ? <StartedBy thread={thread} /> : null}
            <span className="olf-grow" />
            <ThreadMenu thread={thread} threads={threads} readOnly={readOnly} onRename={() => setRenaming(thread.id)} onOpen={() => goTo(thread.id, "thread")} onGone={() => void (thread.messages.some((one) => one.id === editing) && onEdit?.(null))} />
          </div>
        )}
        {!row && thread.started_by ? <StartedBy thread={thread} up={up} onUp={() => up && goTo(up.id, placeOf(up))} /> : null}
        {firsts.map((first, i) => {
          const one = latest(thread, first);
          const fold = folds.find((row) => row.hidden.has(first.id));
          const open = !fold || unfolded.has(fold.id);
          return (
            <Fragment key={one.id}>
              {fold?.id === first.id ? (
                <button type="button" className="olf-worked olf-small-text" aria-expanded={open} onClick={() => toggle(fold.id)} data-testid="work-fold">
                  {fold.label}
                  <span className="olf-helper-turn" aria-hidden>
                    ›
                  </span>
                </button>
              ) : null}
              {!open ? null : one.by.thread === undefined ? message(thread, one) : one.answers ? <StepEnd row={one} path={show.path} /> : <Handoff row={one} task={i === 0 && Boolean(thread.started_by)} threads={threads} words={(said) => words(said, thread.id)} />}
              {helpers(kids.filter((kid) => after(kid) === i))}
            </Fragment>
          );
        })}
        {row && turnLive(turn) ? null : <TurnLine thread={thread.id} turn={turn} threads={threads} />}
        <TurnLine thread={thread.id} turn={threads.refused[thread.id]} refused threads={threads} />
        {readOnly || page ? null : (
          <button type="button" className="ghost olf-small olf-thread-reply" onClick={() => onReply?.(thread.id)} data-testid="thread-reply">
            Reply
          </button>
        )}
      </>
    );
  };
  /** A message of the director, or of the thread's own agent. */
  const message = (thread: OlfThread, row: OlfMessage) => (
    <div className="olf-message" data-by={row.by.role} data-message={row.id} data-editing={editing === row.id || undefined} data-testid="thread-message">
      <div className="olf-message-by olf-small-text">
        <b>{row.by.name || (row.by.role === "director" ? "Director" : "Agent")}</b>
        {row.by.name ? <span className="muted">{row.by.role === "director" ? "Director" : "Agent"}</span> : null}
        <span className="muted">{updatedText(row.created)}</span>
        {row.hidden ? <span className="muted">· marks hidden</span> : null}
        {thread.messages.some((one) => one.replaced_by === row.id) ? <span className="muted">· edited</span> : null}
        {row.interim ? <span className="muted">· not final</span> : null}
        {unread(thread, threads.turns[thread.id], row) ? (
          <span className="muted" title={`${threads.turns[thread.id].name} reads it after the step that it does now`} data-testid="unread">
            · not read yet
          </span>
        ) : null}
        {editing === row.id ? <span className="olf-pill">Editing</span> : null}
        {onEdit && row.by.role === "director" ? (
          <>
            <span className="olf-grow" />
            <MessageMenu
              thread={thread}
              row={row}
              home={thread.id === home}
              threads={threads}
              onEdit={(one, message) => {
                if (!one && editing !== row.id) return; // Delete stops only the edit of this message
                onEdit(one, message);
              }}
            />
          </>
        ) : null}
      </div>
      {row.questions ? <Asked count={row.questions.length}>{words(row, thread.id)}</Asked> : words(row, thread.id)}
      <FileChips path={show.path} files={row.files || []} />
      {threads.below?.(row, thread.id)}
    </div>
  );
  const item = (thread: OlfThread) => (
    <li key={thread.id} className="olf-thread" tabIndex={-1} data-thread={thread.id} data-settled={thread.settled_at ? "1" : undefined} data-open={unfolded.has(thread.id) || undefined} data-testid="thread">
      {unfolded.has(thread.id) ? body(thread) : <ThreadRow show={show} thread={thread} threads={threads} onOpen={away?.(thread) || (() => flip(thread.id))} />}
    </li>
  );
  const settled = home ? [] : tops.filter((thread) => thread.settled_at);
  return (
    <section
      className="olf-notes olf-threads"
      aria-label="Conversation"
      {...drop}
      data-thread={home && tops[0] ? home : undefined}
      data-settled={home && tops[0]?.settled_at ? "1" : undefined}
      data-testid="threads"
    >
      {head}
      {home ? (
        <Talk id={home} count={tops[0]?.messages.length || 0}>
          {intro}
          {tops[0] ? body(tops[0]) : null}
        </Talk>
      ) : (
        <div className="olf-talk">
          {intro}
          {open.length ? (
            <>
              <p className="olf-threads-count">
                {open.length} {open.length === 1 ? "thread" : "threads"}
                {where ? ` on ${where}` : ""}
              </p>
              <ul>{open.map(item)}</ul>
            </>
          ) : !quiet && !settled.length && threads.on && threads.known ? (
            <p className="muted olf-small-text" data-testid="threads-empty">
              No threads on {where} yet.
            </p>
          ) : null}
          {settled.length ? (
            <details className="olf-settled" data-testid="threads-settled">
              <summary>Settled · {settled.length}</summary>
              <ul>{settled.map(item)}</ul>
            </details>
          ) : null}
          {strays.length ? (
            <details className="olf-settled" data-testid="threads-strays">
              <summary>Started by agents · {strays.length}</summary>
              <ul>{strays.map(item)}</ul>
            </details>
          ) : null}
        </div>
      )}
      <p className="sr-only" role="status" data-testid="agent-news">
        {threads.news}
      </p>
      {threads.error || threads.lost ? (
        <p className="olf-error" role="alert" data-testid="threads-error">
          {threads.error || threads.lost}
        </p>
      ) : null}
      {readOnly ? null : (
        <>
          <div className="olf-agents">
            <AgentsPill threads={threads} placeOf={placeOf} />
          </div>
          {threads.allowed.form ? null : ( // one popup at a time: the form of the chip is above the message field
            <>
              <QuestionCard threads={threads} ids={asked} />
              <StepPopup show={show} threads={threads} ids={asked} placeOf={placeOf} />
            </>
          )}
        </>
      )}
      {composer}
    </section>
  );
}
