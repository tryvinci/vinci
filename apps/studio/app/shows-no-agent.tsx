"use client";

import { type ReactNode, useState } from "react";
import { copyText } from "../lib/copy";

export const copyPrompt = (words: string) => copyText(words).catch((err) => console.warn("[shows] the prompt was not copied", { error: String(err) }));

/** Copy what the person's own agent needs, for a computer with no agent that Vinci can start. */
export function CopyPrompt({ words, testId }: { words: string; testId: string }) {
  const [copied, setCopied] = useState("");
  return (
    <button type="button" className="ghost olf-small" onClick={() => void copyPrompt(words).then(() => setCopied(words))} data-testid={testId}>
      {copied === words ? "Copied" : "Copy a prompt for your own agent"}
    </button>
  );
}

/**
 * One line and one button where no agent of this computer can answer: the start page of a new show, and each message field
 * of a show (COREPRODUC-1040).
 *
 * Args:
 *   waits: The name of an agent that is on this computer and needs its set-up, else "".
 *   children: The button.
 */
export function NoAgent({ waits = "", testId, children }: { waits?: string; testId: string; children: ReactNode }) {
  return (
    <div className="olf-no-agent" data-testid={testId}>
      <p>{waits ? `${waits} is on this computer, but it is not set up. Choose it below to set it up.` : "An agent on this computer makes the show with you. Install Claude Code, Codex, Cursor Agent or OpenCode, and sign in to it."}</p>
      {children}
    </div>
  );
}

/**
 * What the person's own agent needs to answer the notes of a show: it reads them with the MCP tools of Vinci and answers
 * in their threads.
 *
 * Args:
 *   path: The folder of the show.
 *   about: What the page shows (`Shot 07`), "" for nothing.
 *   words: What is in the message field already.
 */
export const showPrompt = (path: string, about: string, words: string): string =>
  [`Use the Vinci MCP tools on the show at ${path}.${about ? ` I look at ${about}.` : ""} Read my open notes with vinci.olf_threads, and answer each one in its thread. Propose changes only: I confirm each price in the Studio.`, words.trim() && `What I want: ${words.trim()}`].filter(Boolean).join("\n\n");
