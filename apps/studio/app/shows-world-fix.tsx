"use client";

import { useRef, useState } from "react";
import { type OlfShow, turnLive } from "../lib/shows";
import type { WorldRow } from "../lib/shows-world";
import { uploadFile } from "../lib/upload";
import { message, olf, send } from "./shows-api";
import { CopyPrompt } from "./shows-no-agent";
import { type Composer, type Threads, messageId } from "./shows-threads";

/** The ways to put right what is wrong with an entry (`useFix`). */
export type Fix = {
  /** The agent that the ask goes to, by name; "" with none on this computer. */
  agent: string;
  /** It works on this entry now. */
  live: boolean;
  busy: "" | "ask" | "give";
  error: string;
  ask: () => void;
  give: (file: File) => void;
};

/**
 * What the page of an entry does when its picture or its file is lost (COREPRODUC-1024): one press asks the agent, and a
 * picture of the person's own goes in without one. Both are notes in a thread, so the talk shows what happened.
 *
 * Args:
 *   row: The entry with a fault.
 *   composer: Whose agent answers: the one that the note would go to, else the first ready one. The button names it.
 */
export function useFix(show: OlfShow, agent: Threads, composer: Composer, row: WorldRow | undefined): Fix {
  const [busy, setBusy] = useState<Fix["busy"]>("");
  const [error, setError] = useState("");
  const held = useRef(false);
  const ready = agent.agents.filter((one) => one.ready);
  const pick = ready.find((one) => one.id === composer.agentOf(agent)) || ready[0];
  const about = row ? agent.threads.filter((thread) => thread.entry === row.id && !thread.settled_at) : [];
  const live = about.some((thread) => turnLive(agent.turns[thread.id]));
  const run = async (what: "ask" | "give", work: () => Promise<unknown>) => {
    if (held.current || !row) return;
    held.current = true;
    setBusy(what);
    setError("");
    console.info("[shows] repair an entry of the world", { entry: row.id, fault: row.fault?.kind, what });
    await work().catch((err) => setError(message(err)));
    held.current = false;
    setBusy("");
  };
  const post = (words: string, files: { id: string; name: string }[]) => agent.post({ thread: "", parts: words ? [words] : [], cites: [], files, episode: "", entry: row?.id, id: messageId() });
  return {
    agent: pick?.name || "",
    live,
    busy,
    error,
    ask: () =>
      void run("ask", async () => {
        if (!pick || !row || live) return;
        const { thread } = await post(row.fault?.kind === "file" ? `Vinci cannot read ${row.name}. Repair it` : `The picture of ${row.name} is gone. Get it back`, []);
        void agent.start(thread, pick);
      }),
    give: (file) =>
      void run("give", async () => {
        const asset = await uploadFile<{ id: string }>("/vinci-api", file);
        const { thread } = await post("", [{ id: `asset/${asset.id}`, name: file.name }]);
        await offerPicture(show, thread, row?.id || "", `asset/${asset.id}`);
        await agent.reload();
      }),
  };
}

/** Ask "Use it as Mira" below a note with a picture, with no agent. */
export const offerPicture = (show: OlfShow, thread: string, entry: string, file: string): Promise<unknown> => olf("/world/picture", send("POST", { path: show.path, thread, entry, file }));

/** Copy what the person's own agent needs to repair files of the show, for a computer with no agent that Vinci can start. */
export function CopyRepair({ show, errors }: { show: OlfShow; errors: readonly { where: string; message: string }[] }) {
  return <CopyPrompt testId="world-copy-repair" words={`The Vinci show at ${show.path} has errors. Repair its files, then check with vinci.olf_validate:\n${errors.map((one) => `- ${one.where}: ${one.message}`).join("\n")}`} />;
}

/** The presses for a fault: ask the agent, or give a picture. With no agent: the picture, or the text for the person's own agent. */
export function FixButtons({ show, row, fix, onPick }: { show: OlfShow; row: WorldRow; fix: Fix; onPick: () => void }) {
  const file = row.fault?.kind === "file";
  const busy = Boolean(fix.busy) || fix.live;
  return (
    <>
      {fix.agent ? (
        <button type="button" className="run olf-small" aria-disabled={busy} onClick={() => busy || fix.ask()} data-testid="world-repair">
          {fix.live ? `${fix.agent} is working` : file ? `Ask ${fix.agent} to repair it` : `Ask ${fix.agent} to get it back`}
        </button>
      ) : file && row.fault ? (
        <CopyRepair show={show} errors={[{ where: row.fault.file, message: row.fault.why.replace(`${row.fault.file}: `, "") }]} />
      ) : null}
      {file ? null : (
        <button type="button" className={fix.agent ? "w-or" : "run olf-small"} aria-disabled={busy} onClick={() => busy || onPick()} data-testid="world-give">
          {fix.busy === "give" ? "Adding the picture" : fix.agent ? "Or give a picture" : "Choose a picture"}
        </button>
      )}
      {fix.error ? (
        <p className="olf-error" role="alert" data-testid="world-fix-error">
          {fix.error}
        </p>
      ) : null}
    </>
  );
}

/** The still pictures that a character, a place or a thing can have. */
export const PICTURES = "image/png,image/jpeg,image/webp";
export const isPicture = (type: string): boolean => PICTURES.split(",").includes(type);
