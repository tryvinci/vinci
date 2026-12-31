"use client";

import { Fragment, type MouseEvent, type ReactNode, useState } from "react";
import { type Md, parseMessage } from "../lib/shows-markdown";
import type { OlfMessage } from "../lib/shows";
import { message } from "./shows-api";
import { bringPanel } from "./shows-review";
import { copyText } from "../lib/copy";
import { leaveTalk } from "./url-part";

/** A code block with its language and Copy. A long line scrolls in the block, not in the thread. */
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [said, setSaid] = useState("");
  const copy = () =>
    copyText(code).then(
      () => (setSaid("Copied."), console.info("[shows] copied a code block", { chars: code.length })),
      (err) => (setSaid(`Could not copy: ${message(err)}`), console.warn("[shows] could not copy a code block", { error: message(err) })),
    );
  return (
    <div className="olf-code" data-testid="message-code">
      <div className="olf-code-head olf-small-text">
        <span className="muted">{lang}</span>
        <span className="muted" role="status">
          {said}
        </span>
        <button type="button" className="ghost olf-small" aria-label="Copy code" onClick={() => void copy()} data-testid="code-copy">
          Copy
        </button>
      </div>
      <pre tabIndex={0} aria-label="Code">
        {code}
      </pre>
    </div>
  );
}

/**
 * An agent's message, formatted (COREPRODUC-901). It draws React elements from `parseMessage`: no HTML
 * of the agent runs, and nothing remote loads. A link only goes to a place in this Studio: in the show, or to another page, which has the way back.
 *
 * Args (props):
 *   parts: The message's text and citations.
 *   id: The message: its words can be quoted (`shows-quote.tsx`).
 *   chip: What stands for citation `n` in the words.
 *   show: The title of the show, for the name of a saved film.
 *   link: The address for a link to a place in this Studio: beside the talk (`linkWithTalk`).
 */
export function Markdown({ id, show, parts, chip, link }: { id: string; show: string; parts: OlfMessage["parts"]; chip: (n: number) => ReactNode; link: (to: string) => string }) {
  const draw = (nodes: readonly Md[]): ReactNode =>
    nodes.map((node, i) => {
      if (typeof node === "string") return <Fragment key={i}>{node}</Fragment>;
      if ("cite" in node) return <Fragment key={i}>{chip(node.cite)}</Fragment>;
      if (node.tag === "pre") return <CodeBlock key={i} lang={node.lang} code={node.code} />;
      if (node.tag === "a") {
        const to = link(node.to);
        const file = node.to === "#show/share" ? ".volf" : /^#show\/exports\/.*?([^/]+)$/.exec(node.to)?.[1]; // the page stays, and the browser saves it
        const go = (event: MouseEvent) => {
          if (file) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey) return; // a tab of its own
          if (to.startsWith("#shows/")) return bringPanel();
          event.preventDefault();
          console.info("[shows] a link of the agent leaves the talk", { to });
          leaveTalk(to);
        };
        return (
          <a key={i} className="olf-link" href={to} download={file && `${show}${file === ".volf" ? "" : " "}${file}`.replace(/[\\/:*?"<>|]/g, "-")} onClick={go} data-testid="message-link">
            {draw(node.kids)}
          </a>
        );
      }
      const Tag = node.tag;
      return (
        <Tag key={i} {...(node.start === undefined ? {} : { start: node.start })}>
          {draw(node.kids)}
        </Tag>
      );
    });
  return <div className="olf-message-text olf-md" tabIndex={-1} data-words={id}>{draw(parseMessage(parts))}</div>;
}
