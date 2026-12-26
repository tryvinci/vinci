"use client";

import { useRef, useState } from "react";
import { firstFrameSrc } from "../lib/asset-urls";
import { type OlfEntryProposal, type OlfShow, andList, costText, fileUrl, price as money, takeName } from "../lib/shows";
import { REFERENCE, type RecastPlan, type RecastPrice, type RecastRow, count, entryChanges, entryTitle, hasVideo, longPlace, recastRows, shotsText, tally } from "../lib/shows-recast";
import { AWAITING_EVENT } from "./approvals";
import { olf, send } from "./shows-api";
import { ProposalFrame } from "./shows-proposal";
import { ChangeList, PriceBox, SpendButtons, press, useSpend } from "./shows-spend";
import { useKeptFocus } from "./shows-threads";
import { plainError, runProblem } from "./ui/plain-text";

/** The answer of `POST /olf/recast/use`: the shots that changed, and the ones that stay with the reason. */
type Used = { changed: string[]; left: { shot: string; why: string }[] };

/**
 * The card of a changed bible entry that an agent proposes, below its words in a thread (COREPRODUC-912):
 * what changes in the entry, each shot that uses it in all episodes, the exact price, the renders, and the
 * new takes in the film. The money rules are the ones of a new take (`shows-spend.tsx`).
 *
 * Nothing is written before **Render**, and the film keeps its takes until **Use in film**.
 *
 * Args:
 *   thread, id: The thread, and the message with the proposal.
 *   onCompare: Show the new take of a shot in the viewer, in the place of the old one.
 *   onEditor: Open the Cut editor of an episode.
 *   onReload: Read the threads now.
 *   onCopy: The show is a read-only sample: Make a copy takes the place of the price.
 */
export function RecastCard({ proposal, thread, id, show, copying, onCopy, onCompare, onEditor, onReload }: { proposal: OlfEntryProposal; thread: string; id: string; show: OlfShow; copying: boolean; onCopy?: () => void; onCompare: (row: RecastRow) => void; onEditor: (episode: string) => void; onReload: () => Promise<void> }) {
  const { state, current, why, renders } = proposal;
  const [picked, setPicked] = useState<Record<string, boolean>>({}); // the check boxes that the director changed, for this attempt only
  const root = useRef<HTMLDivElement>(null);
  const failures = renders.filter((row) => row.state === "failed");
  const asked = new Set(renders.map((row) => row.shot));
  // A first price has every shot; Try again has the ones that failed, and the ones left out before stay out.
  const chosen = ({ attempt }: RecastPrice) => (shot: string) => picked[`${attempt} ${shot}`] ?? (!failures.length || failures.some((row) => row.shot === shot));
  const episodes = new Set(proposal.shots.map((shot) => shot.split("/")[0])).size;
  const place = (shot: string) => longPlace(show, shot, episodes);
  const base = { path: show.path, thread, message: id };
  const models = (picks: Record<string, string>) => ({ model: picks.video || undefined, keyframe_model: picks.keyframe || undefined });
  const spend = useSpend<RecastPlan>({
    show,
    id,
    state,
    shot: proposal.shots[0],
    kind: proposal.shots.some((shot) => hasVideo(show, shot)) ? "video" : "keyframe",
    read: async (picks) => {
      const price = await olf<Partial<RecastPrice>>("/recast", send("POST", { ...base, ...models(picks), dry_run: true }));
      if (!price.shots) return {}; // it renders already
      const full = price as RecastPrice;
      const error = full.shots.find((row) => row.error)?.error;
      if (!full.chosen.length && error) throw new Error(error);
      const plan = tally(full, () => true);
      // A reference picture is drawn with the model for pictures: its menu is the one of a keyframe.
      return { ...plan, plan: plan.plan?.map((row) => (row.node === REFERENCE ? { ...row, node: "keyframe" } : row)), price: full };
    },
    shown: ({ price }) => (price ? tally(price, chosen(price), place) : {}),
    confirm: (picks, total, { price }) => olf("/recast", send("POST", { ...base, ...models(picks), shots: price?.chosen.filter(chosen(price)), attempt: price?.attempt, max_total: total })),
    onReload,
  });
  const { busy, offer, plan, total, priced, say } = spend;
  useKeptFocus(root, () => spend.cost.current || root.current);
  const price = offer?.plan?.price;
  const groups = recastRows(show, proposal, price);
  const rows = groups.flatMap((group) => group.rows);
  const pays = price ? price.chosen.filter(chosen(price)) : [];
  const left = price ? rows.filter((row) => !row.made && !pays.includes(row.shot)) : [];
  const later = price?.shots.filter((row) => !row.kind).length || 0; // no take yet
  const open = (row: RecastRow) => row.state === "ready" && row.clips > 0;
  const used = (row: RecastRow) => row.state === "in_film" && row.clips > 0;
  const [ready, inFilm] = [rows.filter(open), rows.filter(used)];
  const undone = rows.filter((row) => !row.made); // failed, or left out
  const rendering = state === "rendering";
  const asks = current && !rendering && state !== "stale" && undone.length > 0;
  const swaps = current && !rendering && !show.read_only;
  const back = !ready.length && inFilm.length > 0;
  const half = rows.filter((row) => row.made && row.half); // the film still plays their old video
  const trouble = failures[0] ? runProblem(failures[0].why) : null;
  const connect = asks && Boolean(offer ? offer.connect : trouble?.action === "connect");
  const name = entryTitle(show, proposal.entry);

  /** Use in film, or Undo: for one shot, or for all that can change. The cuts come in again with the threads. */
  const use = async (undo: boolean, shot?: string) => {
    const refused = await spend.save(async () => {
      console.info("[shows] proposed look", undo ? "undo" : "use in film", { message: id, shot: shot || "all" });
      try {
        const { left: kept } = await olf<Used>("/recast/use", send("POST", { ...base, revisions: proposal.revisions, shots: shot ? [shot] : undefined, undo }));
        await onReload();
        return kept.map((one) => `${place(one.shot)} keeps its take: ${one.why}.`).join(" ");
      } catch (err) {
        await onReload(); // the cut of now, for the next press
        return `Not saved: ${plainError(err)}`;
      }
    });
    if (refused) say(refused, /keeps its take/.test(refused));
  };

  const made = renders.filter((row) => row.new_take).length;
  const idle = made - ready.length - inFilm.length; // their shots are in no cut
  const status = {
    open: "Not rendered yet",
    rendering: why || `Rendering… ${made} of ${renders.length} ready. The film still plays the old takes. You can leave this page.`,
    stale: `${name.split(" · ")[0]} changed after this proposal${made ? ". The new takes stay as drafts." : ""}`,
  }[state as string] || [
    failures.length ? `${failures.length} of ${renders.length} failed: ${trouble?.text || "the render failed."}` : "",
    ready.length ? `${made} of ${renders.length} ready${inFilm.length ? `, ${inFilm.length} in the film` : ""}. The film still plays the old ${ready.length === 1 ? "take of 1 shot" : "takes"}.` : inFilm.length ? (failures.length || half.length ? `${inFilm.length} in the film.` : "✓ In the film") : "",
    inFilm.length && !ready.length && half.length ? `${andList(half.map((row) => place(row.shot)))} ${half.length === 1 ? "has" : "have"} only a new first picture: approve it, then render the video.` : "",
    idle && !ready.length && !inFilm.length ? `${idle === 1 ? "The new take is" : "The new takes are"} ready. No cut shows ${idle === 1 ? "this shot" : "these shots"}.` : "",
  ].filter(Boolean).join(" ");
  const said = asks && priced ? (pays.length ? `The price is ${costText(total, plan?.own)}. Nothing is spent yet.` : "Choose at least one shot.") : status;
  return (
    <ProposalFrame
      root={root}
      what="New look"
      title={name}
      proposal={proposal}
      busy={Boolean(busy)}
      live={rendering && !why}
      words={current || inFilm.length ? said : ""}
      error={spend.error || (asks && offer?.error) || ""}
      actions={
        !current ? null : show.read_only ? (
          asks && onCopy ? (
            <button type="button" className="run olf-small" aria-disabled={copying} title="This sample is read-only" onClick={() => copying || onCopy()} data-testid="proposal-copy">
              {copying ? "Copying…" : "Make a copy to render it"}
            </button>
          ) : null
        ) : rendering ? (
          proposal.run ? (
            <button type="button" className="run olf-small" onClick={() => window.dispatchEvent(new CustomEvent(AWAITING_EVENT, { detail: proposal.run }))} data-testid="proposal-cost">
              Open Cost report
            </button>
          ) : null
        ) : (
          <>
            {/* One button for Use in film and Undo, so the focus stays on it. */}
            {ready.length || back ? (
              <button key="use" type="button" className={`${back || priced ? "ghost" : "run"} olf-small`} aria-disabled={Boolean(busy)} onClick={() => void use(back)} {...press} data-testid="proposal-use">
                {busy === "cut" ? "Saving…" : `${back ? "Undo" : "Use"}${(back ? inFilm : ready).length > 1 ? " all" : ""}${back ? "" : " in film"}`}
              </button>
            ) : null}
            {asks ? <SpendButtons spend={spend} what={count(pays.length)} off={!pays.length} connect={connect} quiet={ready.length > 0} start={failures.length ? `Try ${failures.length} again` : asked.size ? undone.length === 1 ? "Price the shot left out" : `Price the ${undone.length} left out` : undefined} /> : null}
            {spend.trim ? (
              <button type="button" className="ghost olf-small" onClick={() => onEditor(groups[0].episode)} data-testid="proposal-trim">
                Open the Cut editor
              </button>
            ) : null}
          </>
        )
      }
    >
      <ChangeList changes={entryChanges(proposal)}>
        {proposal.pictures?.length ? <li data-testid="proposal-pictures">It also draws {proposal.pictures.length === 1 ? "its reference picture" : `its ${proposal.pictures.length} reference pictures`} again. The old {proposal.pictures.length === 1 ? "one stays" : "ones stay"} in the show.</li> : null}
      </ChangeList>
      <details className="olf-details olf-recast" data-testid="recast-shots">
        <summary>{shotsText(groups)}</summary>
        {groups.map(({ episode, rows: list }) => (
          <div key={episode} role="group" aria-label={episode.toUpperCase()}>
            <p className="muted">
              {episode.toUpperCase()}
              {show.episodes.find((one) => one.id === episode)?.title ? ` · ${show.episodes.find((one) => one.id === episode)!.title}` : ""}
            </p>
            {list.map((row) => (
              <ShotRow key={row.shot} row={row} show={show} on={asks && price && row.can ? chosen(price)(row.shot) : undefined} busy={Boolean(busy)} swaps={swaps} onPick={(on) => setPicked({ ...picked, [`${price?.attempt} ${row.shot}`]: on })} onUse={() => void use(used(row), row.shot)} onCompare={() => onCompare(row)} />
            ))}
          </div>
        ))}
      </details>
      {asks ? (
        <PriceBox spend={spend}>
          {left.length ? (
            <p className="muted" data-testid="recast-left">
              {andList(left.map((row) => place(row.shot)))} {left.length === 1 ? "keeps" : "keep"} the old look, and {left.length === 1 ? "shows" : "show"} as stale after this.
            </p>
          ) : null}
          {later ? (
            <p className="muted">
              {count(later)} {later === 1 ? "has" : "have"} no take yet, and {later === 1 ? "gets" : "get"} the new look when {later === 1 ? "it renders" : "they render"}.
            </p>
          ) : null}
        </PriceBox>
      ) : null}
      {made && current && !rendering ? (
        <p className="muted olf-small-text" data-testid="take-approval">
          The new takes are drafts: approve each one on its shot page.
        </p>
      ) : null}
    </ProposalFrame>
  );
}

/** One affected shot: its picture, if the film shows it, its price and check box, and what its render made. `on`: chosen; undefined with nothing to choose. */
function ShotRow({ row, show, on, busy, swaps, onPick, onUse, onCompare }: { row: RecastRow; show: OlfShow; on?: boolean; busy: boolean; swaps: boolean; onPick: (on: boolean) => void; onUse: () => void; onCompare: () => void }) {
  const inFilm = row.clips ? (row.clips > 1 ? `In the film ${row.clips} times` : "In the film") : "Not in the film";
  const now = row.made ? `${takeName(row.made)} ${row.state === "ready" ? "ready" : row.half ? "ready · approve it, then render its video" : row.clips ? "in the film" : "ready · not in the film"}` : { rendering: "Rendering…", waiting: "Waits", failed: "Failed" }[row.state as string] || inFilm;
  const words = (
    <>
      <span className="olf-recast-media">
        {row.still ? <img src={fileUrl(show.path, row.still)} alt="" loading="lazy" decoding="async" /> : row.video ? <video src={firstFrameSrc(fileUrl(show.path, row.video))} muted playsInline preload="metadata" /> : null}
      </span>
      <span className="olf-recast-words">
        <b>{row.place}</b> <span className="muted">{now}</span>
        {row.state === "failed" || row.error ? <span className="olf-turn-error">{runProblem(row.error || row.why).text}</span> : null}
      </span>
      {row.price !== undefined && !row.error ? <span>{money(row.price)}</span> : null}
    </>
  );
  return (
    <div className="olf-recast-row" data-shot={row.shot} data-state={row.state || undefined} data-testid="recast-row">
      {on === undefined ? (
        <span className="olf-recast-shot">{words}</span>
      ) : (
        <label className="olf-recast-shot">
          <input type="checkbox" checked={on} disabled={busy} onChange={(event) => onPick(event.target.checked)} data-testid="recast-pick" />
          {words}
        </label>
      )}
      {row.made && row.state !== "rendering" ? (
        <span className="olf-recast-acts">
          {row.old ? (
            <button type="button" className="ghost olf-small" aria-label={`Compare ${takeName(row.old)} and ${takeName(row.made)} of ${row.place}`} onClick={onCompare} data-testid="recast-compare">
              Compare
            </button>
          ) : null}
          {swaps && row.clips ? (
            <button type="button" className="ghost olf-small" aria-disabled={busy} aria-label={`${row.state === "in_film" ? "Undo" : "Use in film"}, ${row.place}`} onClick={onUse} {...press} data-testid="recast-use">
              {row.state === "in_film" ? "Undo" : "Use in film"}
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
