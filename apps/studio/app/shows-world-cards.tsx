"use client";

import { useRef, useState } from "react";
import { type OlfShow, type OlfWorldProposal, entryName, fileUrl } from "../lib/shows";
import { WORLD_KIND, agedShots, agedWords, plural, worldFacts, worldRows } from "../lib/shows-world";
import { olf, send } from "./shows-api";
import { ARM_MS, ProposalFrame } from "./shows-proposal";
import { press as onePress } from "./shows-spend";
import { useKeptFocus } from "./shows-threads";
import { justMoved, pressedAt } from "./shows-view";
import { DrawButton, type Drawing, useDraw } from "./shows-world-draw";
import { plainError } from "./ui/plain-text";

/**
 * The cards of World below an agent's words (COREPRODUC-1024): something new, and a picture that the director gave. A
 * changed look has the card of a proposed look (`shows-recast-proposal.tsx`).
 */

/** Something new: its name and its words. It is in the show, it costs nothing and it is in no shot; the one press draws it. */
function NewCard({ proposal, ...drawing }: Drawing & { proposal: OlfWorldProposal }) {
  const root = useRef<HTMLDivElement>(null);
  const { show } = drawing;
  const row = worldRows(show).find((one) => one.id === proposal.entry);
  const bare = Boolean(row && !row.pictures.length && !row.gone && row.draw && proposal.current && !show.read_only);
  const draw = useDraw(drawing, bare && row ? [row.id] : []);
  const kind = row?.kind || WORLD_KIND[proposal.entry.split("/")[0]] || "Thing";
  const name = row?.name || entryName(undefined, proposal.entry);
  const picture = row?.pictures[0];
  return (
    <ProposalFrame
      root={root}
      what={`New ${kind.toLowerCase()}`}
      title={name}
      proposal={proposal}
      busy={false}
      words={!row ? "Not in the show any more." : row.shots.length ? `In ${plural(row.shots.length, "shot")}.` : row.heard.length ? `${worldFacts(row)}.` : "In no shot yet."}
      error=""
      actions={bare && row ? <DrawButton draw={draw} busy={draw.now.has(row.id)} words={`Draw ${row.name}`} /> : null}
    >
      {picture ? <img className="w-new" src={picture.src} alt={name} /> : null}
      {row?.words ? <p className="w-card-words">{row.words}</p> : null}
    </ProposalFrame>
  );
}

/** A picture that the director gave: nothing changes before the press, and Undo gives the old one back. No cost. */
function PictureCard({ show, proposal, thread, id, onReload }: { show: OlfShow; proposal: OlfWorldProposal; thread: string; id: string; onReload: () => Promise<void> }) {
  const root = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState({ state: proposal.state, text: "" }); // a refusal is over when the state changes
  const armed = useRef(0);
  const held = useRef(false);
  useKeptFocus(root, () => root.current?.querySelector<HTMLElement>("button") || root.current);
  const row = worldRows(show).find((one) => one.id === proposal.entry);
  const name = row?.name || entryName(undefined, proposal.entry);
  const used = proposal.state === "used";
  const press = async () => {
    if (held.current || pressedAt() < armed.current || justMoved()) return;
    held.current = true;
    setBusy(true);
    let text = "";
    console.info("[shows] a given picture", used ? "undo" : "use", { entry: proposal.entry, message: id });
    try {
      await olf("/world/picture", send("POST", { path: show.path, thread, message: id, undo: used }));
    } catch (err) {
      text = plainError(err);
    }
    await onReload();
    armed.current = performance.now() + ARM_MS; // the second press of a double click is no Undo
    held.current = false;
    setBusy(false);
    setFailed({ state: proposal.state, text });
  };
  const shots = row?.shots.length || 0;
  const aged = used ? 0 : agedShots(show, [proposal.entry]);
  return (
    <ProposalFrame
      root={root}
      what="New picture"
      title={name}
      proposal={proposal}
      busy={busy}
      words={used ? `This is ${name} now. New takes follow it.` : proposal.state === "stale" ? `${name} has another picture now.` : aged ? agedWords(aged) : shots ? `Your ${plural(shots, "shot")} with ${name} stay as they are.` : ""}
      error={failed.state === proposal.state ? failed.text : ""}
      actions={
        !row || proposal.state === "stale" || !proposal.current || show.read_only ? null : (
          <button type="button" className={`${used ? "ghost" : "run"} olf-small`} aria-disabled={busy} onClick={() => void press()} {...onePress} data-testid="world-use-picture">
            {used ? "Undo" : `Use it as ${name}`}
          </button>
        )
      }
    >
      {proposal.src ? <img className="w-new" src={fileUrl(show.path, proposal.src)} alt="The picture of the note" /> : null}
    </ProposalFrame>
  );
}

/** The card below an agent's words about an entry of the world, by its kind. */
export function WorldProposal({ proposal, thread, id, onReload, ...drawing }: Drawing & { proposal: OlfWorldProposal; thread: string; id: string; onReload: () => Promise<void> }) {
  return proposal.kind === "new" ? <NewCard proposal={proposal} {...drawing} /> : <PictureCard show={drawing.show} proposal={proposal} thread={thread} id={id} onReload={onReload} />;
}
