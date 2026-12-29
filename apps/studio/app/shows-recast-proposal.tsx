"use client";

import { useEffect, useRef, useState } from "react";
import { assetMediaSrc, firstFrameSrc } from "../lib/asset-urls";
import { type OlfEntryProposal, type OlfShow, andList, costText, fileUrl, price as money, takeName, undecidedTake } from "../lib/shows";
import { coded, episodeCall } from "../lib/shows-words";
import { REFERENCE, type RecastPlan, type RecastPrice, type RecastRow, count, entryChanges, entryTitle, hasVideo, longPlace, recastRows, shotsText, tally } from "../lib/shows-recast";
import { agedShots, agedWords, backWords, changedPhrases, otherLook, swappedShots } from "../lib/shows-world";
import { AWAITING_EVENT } from "./approvals";
import { olf, send } from "./shows-api";
import { ARM_MS, ProposalFrame } from "./shows-proposal";
import { ChangeList, PriceBox, SpendButtons, press, useSpend } from "./shows-spend";
import { useKeptFocus } from "./shows-threads";
import { justMoved, pressedAt } from "./shows-view";
import { plainError, runProblem } from "./ui/plain-text";

/** The answer of `POST /olf/recast/use`: the shots that changed, and the ones that stay with the reason. */
type Used = { changed: string[]; left: { shot: string; why: string }[] };

/**
 * The card of a changed bible entry that an agent proposes, below its words in a thread (COREPRODUC-912):
 * what changes in the entry, each shot that uses it in all episodes, the exact price, the renders, and the
 * new takes in the film. The money rules are the ones of a new take (`shows-spend.tsx`).
 *
 * A look that changes a picture has two steps (COREPRODUC-1024): **Draw the new picture for $0.04** first, so a wrong
 * idea costs one picture; then, with the new one on screen, **Render 8 shots for $2.72**. The card asks for both prices
 * by itself: they are free.
 *
 * Nothing is written before **Render**, and the film keeps its takes until **Use in film**.
 *
 * Args:
 *   thread, id: The thread, and the message with the proposal.
 *   onCompare: Show the new take of a shot in the viewer, in the place of the old one.
 *   onReload: Read the threads now.
 *   onCopy: The show is a read-only sample: Make a copy takes the place of the price.
 */
export function RecastCard({ onCompare, ...card }: Card & { onCompare: (row: RecastRow) => void }) {
  return card.proposal.shots.length ? <ShotsCard {...card} onCompare={onCompare} /> : <EntryCard {...card} />;
}

/**
 * The card of a look that no take shows (COREPRODUC-1040), for example at the start of a show: the director draws the new
 * picture, looks at it, and gives it to the entry for $0. With no picture to draw, the one press writes the words.
 *
 * A shot can get a take while the card waits. It stays, and the card says that it is marked as out of date.
 */
function EntryCard({ proposal, thread, id, show, copying, onCopy, onReload }: Card) {
  const { state, current, why, pictures = [], drawn } = proposal;
  const root = useRef<HTMLDivElement>(null);
  const base = { path: show.path, thread, message: id };
  const paints = drawn.length < pictures.length;
  const spend = useSpend<RecastPlan>({
    show,
    id,
    state,
    shot: "",
    kind: "keyframe",
    read: async (picks) => {
      const price = await olf<Partial<RecastPrice>>("/recast", send("POST", { ...base, keyframe_model: picks.keyframe || undefined, pictures: true, dry_run: true }));
      return price.pictures ? { ...picturePlan(price as RecastPrice), price: price as RecastPrice } : {}; // {}: it draws already
    },
    confirm: (picks, total, { price }) => olf("/recast", send("POST", { ...base, keyframe_model: picks.keyframe || undefined, pictures: true, attempt: price?.attempt, max_total: total })),
    onReload,
  });
  const { busy, offer } = spend;
  useKeptFocus(root, () => root.current?.querySelector<HTMLElement>("button") || root.current);
  const asks = paints && current && (state === "open" || state === "failed");
  const ask = useRef(spend.ask);
  ask.current = spend.ask;
  const next = asks && state === "open" && !show.read_only;
  useEffect(() => {
    if (next) void ask.current(); // free
  }, [next]);
  const title = entryTitle(show, proposal.entry);
  const name = proposal.entry === "style" ? "the look" : title.split(" · ")[0];
  const waits = !paints && (state === "open" || state === "drawn"); // for the free press
  const trouble = state === "failed" ? runProblem(why) : null;
  const use = async () => {
    const refused = await spend.save(async () => {
      console.info("[shows] a look for an entry", { entry: proposal.entry, message: id });
      const failed = await olf("/recast/use", send("POST", { ...base, revisions: {} })).then(() => "", plainError);
      await onReload();
      return failed;
    });
    if (refused) spend.say(refused);
  };
  const words = {
    rendering: why || "Drawing the new picture",
    failed: `The picture was not drawn: ${trouble?.text}`,
    stale: `${name[0].toUpperCase()}${name.slice(1)} changed after this proposal`,
    used: `This is ${name} now.`,
  }[state as string] || (waits && agedWords(agedShots(show, [proposal.entry]))) || "Nothing changes until you use it.";
  return (
    <ProposalFrame
      root={root}
      what="New look"
      title={title}
      proposal={proposal}
      busy={Boolean(busy)}
      live={state === "rendering" && !why}
      words={current || state === "used" ? words : ""}
      error={spend.error || (asks && offer?.error) || ""}
      actions={
        !current ? null : show.read_only ? (
          (asks || waits) && onCopy ? <CopyFirst copying={copying} onCopy={onCopy} /> : null
        ) : proposal.run ? (
          <OpenCost run={proposal.run} />
        ) : asks ? (
          <SpendButtons spend={spend} what={pictures.length > 1 ? "the new pictures" : "the new picture"} connect={Boolean(offer ? offer.connect : trouble?.action === "connect")} verb="Draw" start={state === "failed" ? "Try again" : undefined} />
        ) : waits ? (
          <button type="button" className="run olf-small" aria-disabled={Boolean(busy)} onClick={() => void use()} {...press} data-testid="proposal-use">
            {busy === "cut" ? "Saving…" : pictures.length ? `Use it as ${name}` : "Use these words"}
          </button>
        ) : state === "used" && otherLook(proposal) ? (
          <LookBack show={show} look={proposal} thread={thread} message={id} onChanged={onReload} />
        ) : null
      }
    >
      {drawn[0] ? <img className="w-new is-look" src={assetMediaSrc(drawn[0].asset)} alt={`${name}, the new picture`} data-testid="proposal-picture" /> : null}
      <LookChanges changes={entryChanges(proposal)} first />
      {asks && (spend.picks || offer?.hint) ? <PriceBox spend={spend} /> : null}
    </ProposalFrame>
  );
}

/** What both cards of a look get (`RecastCard`). */
type Card = { proposal: OlfEntryProposal; thread: string; id: string; show: OlfShow; copying: boolean; onCopy?: () => void; onReload: () => Promise<void> };

/** A sample that nobody can write in: a copy first. */
const CopyFirst = ({ copying, onCopy }: { copying: boolean; onCopy: () => void }) => (
  <button type="button" className="run olf-small" aria-disabled={copying} title="This sample is read-only" onClick={() => copying || onCopy()} data-testid="proposal-copy">
    {copying ? "Copying…" : "Make a copy to render it"}
  </button>
);

/** A render over a spend limit waits there. */
const OpenCost = ({ run }: { run: string }) => (
  <button type="button" className="run olf-small" onClick={() => window.dispatchEvent(new CustomEvent(AWAITING_EVENT, { detail: run }))} data-testid="proposal-cost">
    Open Cost report
  </button>
);

/** The card of a look with new takes of its shots (`RecastCard`). */
function ShotsCard({ proposal, thread, id, show, copying, onCopy, onCompare, onReload }: Card & { onCompare: (row: RecastRow) => void }) {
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
  const { pictures = [], drawn = [] } = proposal;
  const paints = drawn.length < pictures.length && !renders.length; // the first step: the pictures only
  const models = (picks: Record<string, string>) => ({ model: picks.video || undefined, keyframe_model: picks.keyframe || undefined });
  const spend = useSpend<RecastPlan>({
    show,
    id,
    state,
    shot: proposal.shots[0],
    kind: proposal.shots.some((shot) => hasVideo(show, shot)) ? "video" : "keyframe",
    read: async (picks) => {
      const ask = (first: boolean) => olf<Partial<RecastPrice>>("/recast", send("POST", { ...base, ...models(picks), pictures: first, dry_run: true }));
      const [price, first] = await Promise.all([ask(false), paints ? ask(true) : null]);
      if (!price.shots || (first && !first.shots)) return {}; // it renders already
      const full = price as RecastPrice;
      if (first?.pictures?.length) return { ...picturePlan(first as RecastPrice), price: full };
      const error = full.shots.find((row) => row.error)?.error;
      if (!full.chosen.length && error) throw new Error(error);
      const plan = tally(full, () => true);
      // A reference picture is drawn with the model for pictures: its menu is the one of a keyframe.
      return { ...plan, plan: plan.plan?.map((row) => (row.node === REFERENCE ? { ...row, node: "keyframe" } : row)), price: full };
    },
    shown: (all) => (paints ? all : all.price ? tally(all.price, chosen(all.price), place) : {}),
    confirm: (picks, total, { price }) => olf("/recast", send("POST", { ...base, ...models(picks), ...(paints ? { pictures: true } : { shots: price?.chosen.filter(chosen(price)) }), attempt: price?.attempt, max_total: total })),
    onReload,
  });
  const { busy, offer, plan, total, priced, say } = spend;
  // The price can be in the folded list: then the card takes the focus.
  useKeptFocus(root, () => (spend.cost.current?.checkVisibility() ? spend.cost.current : root.current));
  // The price comes by itself for the next step that nobody confirmed yet.
  const next = current && !show.read_only && !failures.length && (state === "open" || state === "drawn");
  const ask = useRef(spend.ask);
  ask.current = spend.ask;
  useEffect(() => {
    if (next) void ask.current();
  }, [next, state]);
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
  const half = rows.filter((row) => row.half); // the film still plays their old video
  const step = (["picture", "render", "approve"] as const).find((one) => half.some((row) => row.half === one)) || "picture"; // the first of these is next
  const due = half.filter((row) => row.half === step);
  // The entry can have either look, whatever the film plays. Undo and Use in film come first: Use in film brings the new look too.
  const other = show.read_only ? "" : otherLook(proposal);
  const turn = other === "old" ? !inFilm.length : other === "new" && !ready.length;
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
    if (refused) say(/ trim \(/.test(refused) ? `${refused} Ask here for a trim that fits.` : refused);
  };

  const made = renders.filter((row) => row.new_take).length;
  const inside = inFilm.length + rows.filter((row) => row.filmed).length;
  // Bug fixed before release (found in a review, 0 reports, COREPRODUC-1044): the card said "The new takes are drafts" also
  // after each of them was approved, and after the old look was back.
  const drafts = renders.filter((row) => row.new_take && undecidedTake(show, row.shot)?.id === row.new_take).length;
  const idle = made - ready.length - inside; // their shots are in no cut
  const second = paints && price ? tally(price, () => true) : null; // what the second step costs
  const status = {
    open: second && !second.unpriced?.length ? `Then ${price?.chosen.length === 1 ? "1 new take" : `${price?.chosen.length} new takes`} for ${costText((second.total || 0) - (price?.pictures || []).reduce((sum, row) => sum + row.amount, 0))}.` : "Nothing is in the film yet.",
    drawn: "Nothing is in the film yet.",
    rendering: why || (paints ? "Drawing the new picture" : `Rendering… ${renders.length ? `${made} of ${renders.length} ready. ` : ""}The film still plays the old takes. You can leave this page.`),
    stale: `${name.split(" · ")[0]} changed after this proposal${made ? ". The new takes stay as drafts." : ""}`,
  }[state as string] || [
    paints && state === "failed" ? `The picture was not drawn: ${runProblem(why).text}` : "",
    failures.length ? `${failures.length} of ${renders.length} failed: ${trouble?.text || "the render failed."}` : "",
    ready.length ? `${made} of ${renders.length} ready${inside ? `, ${inside} in the film` : ""}. The film still plays the old ${ready.length === 1 ? "take of 1 shot" : "takes"}.` : inside ? (failures.length || half.length ? `${inside} in the film.` : "✓ In the film") : "",
    // Bug fixed (since the card, found in a review, 0 reports, COREPRODUC-1044): it asked for the approval of an approved
    // picture, and for a video that was there.
    inFilm.length && !ready.length && due.length ? `${andList(due.map((row) => place(row.shot)))} ${due.length === 1 ? "has" : "have"} ${{ picture: "only a new first picture: approve it, then render the video", render: `only a new first picture: render ${due.length === 1 ? "its video" : "their videos"}`, approve: due.length === 1 ? "a new video: approve it" : "new videos: approve them" }[step]}.` : "",
    idle && !ready.length && !inside ? `${idle === 1 ? "The new take is ready. This shot is" : "The new takes are ready. These shots are"} not in the film yet.` : "",
  ].filter(Boolean).join(" ");
  const said = asks && priced && !paints && state !== "open" && (state !== "drawn" || !pays.length) ? (pays.length ? `The price is ${costText(total, plan?.own)}. Nothing is spent yet.` : "Choose at least one shot.") : status;
  // Each step with its model and amount: in the folded list of shots, unless the person has to pick a model.
  const box = asks ? (
    <PriceBox spend={spend}>
      {left.length && !paints ? (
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
  ) : null;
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
          asks && onCopy ? <CopyFirst copying={copying} onCopy={onCopy} /> : null
        ) : rendering ? (
          proposal.run ? <OpenCost run={proposal.run} /> : null
        ) : (
          <>
            {/* One button for Use in film and Undo, so the focus stays on it. */}
            {ready.length || back ? (
              <button key="use" type="button" className={`${back || priced ? "ghost" : "run"} olf-small`} aria-disabled={Boolean(busy)} onClick={() => void use(back)} {...press} data-testid="proposal-use">
                {busy === "cut" ? "Saving…" : `${back ? "Undo" : "Use"}${(back ? inFilm : ready).length > 1 ? " all" : ""}${back ? "" : " in film"}`}
              </button>
            ) : null}
            {asks ? <SpendButtons spend={spend} what={paints ? (pictures.length > 1 ? "the new pictures" : "the new picture") : count(pays.length)} off={!paints && !pays.length} connect={connect} quiet={ready.length > 0} verb={paints ? "Draw" : undefined} start={paints && state === "failed" ? "Try again" : failures.length ? `Try ${failures.length} again` : asked.size ? undone.length === 1 ? "Price the shot left out" : `Price the ${undone.length} left out` : undefined} /> : null}
            {made && turn ? <LookBack show={show} look={proposal} thread={thread} message={id} onChanged={onReload} /> : null}
          </>
        )
      }
    >
      {drawn[0] ? <img className="w-new is-look" src={assetMediaSrc(drawn[0].asset)} alt={`${name}, the new picture`} data-testid="proposal-picture" /> : null}
      <LookChanges changes={entryChanges(proposal)} />
      {box && (spend.picks || offer?.hint) ? box : null}
      <details className="olf-details olf-recast" data-testid="recast-shots">
        <summary>{shotsText(groups, show)}</summary>
        {groups.map(({ episode, rows: list }) => (
          <div key={episode} role="group" aria-label={episodeCall(show, episode)}>
            <p className="muted">
              {episodeCall(show, episode)}
              {coded(show) && show.episodes.find((one) => one.id === episode)?.title ? ` · ${show.episodes.find((one) => one.id === episode)!.title}` : ""}
            </p>
            {list.map((row) => (
              <ShotRow key={row.shot} row={row} show={show} on={asks && price && row.can ? chosen(price)(row.shot) : undefined} busy={Boolean(busy)} swaps={swaps} onPick={(on) => setPicked({ ...picked, [`${price?.attempt} ${row.shot}`]: on })} onUse={() => void use(used(row), row.shot)} onCompare={() => onCompare(row)} />
            ))}
          </div>
        ))}
        {box && !(spend.picks || offer?.hint) ? box : null}
      </details>
      {drafts && current && !rendering ? ( // not with the old look back: the shots wait with their earlier takes
        <p className="muted olf-small-text" data-testid="take-approval">
          {drafts === 1 ? `${made === 1 ? "The new take is" : "1 new take is"} a draft: approve it on its shot page.` : `${made === drafts ? "The" : drafts} new takes are drafts: ask here to approve them all, or approve each one on its shot page.`}
        </p>
      ) : null}
    </ProposalFrame>
  );
}

/**
 * An entry that has a new look which the film does not have to play, for example after **Undo all**: what new shots get,
 * and one press that gives the entry its old words and picture again, for $0 (COREPRODUC-1040). After it, the same press
 * brings the new look back. It is in the card of the look, and on the page of the entry beside the picture that it had.
 *
 * Bug fixed before release (first occurrence, found in a review, 0 reports): the second Enter on **Use it as Mira** was a
 * press on this button, because the focus moves here. So the old look was back at once.
 */
export function LookBack({ show, look, thread, message, onChanged }: { show: OlfShow; look: OlfEntryProposal; thread: string; message: string; onChanged: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const armed = useRef(performance.now() + ARM_MS);
  const to = otherLook(look);
  const { get, other, back } = backWords(look);
  const { aged, fresh } = swappedShots(show, look);
  const put = async () => {
    if (busy || !to || pressedAt() < armed.current || justMoved()) return;
    setBusy(true);
    setError("");
    console.info("[shows] the other look back", { entry: look.entry, message, look: to });
    await olf("/recast/back", send("POST", { path: show.path, thread, message, look: to })).catch((err) => setError(plainError(err)));
    await onChanged();
    armed.current = performance.now() + ARM_MS;
    setBusy(false);
  };
  return (
    <div className="w-back" data-testid="look-back">
      <p>
        {get}
        {to === "new" && fresh ? ` ${count(fresh)} ${fresh === 1 ? "shows" : "show"} the ${other}, so ${fresh === 1 ? "it is" : "they are"} marked as out of date.` : ""}
        {aged ? ` ${count(aged)} ${aged === 1 ? "shows it, and is" : "show it, and are"} marked as out of date after this.` : ""}
      </p>
      <button type="button" className="ghost olf-small" aria-disabled={busy} onClick={() => void put()} {...press} data-testid="look-back-put">
        {back}
      </button>
      {error ? (
        <p className="olf-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The first step as a price: only the pictures, drawn with the model for pictures. */
function picturePlan(price: RecastPrice): RecastPlan {
  const rows = price.pictures.map((row) => ({ node: "keyframe", model: row.model, label: row.label, amount: row.amount }));
  return { plan: rows, total: rows.reduce((sum, row) => sum + row.amount, 0), unpriced: price.unpriced };
}

/** Words longer than this are folded: a description that is new from its first word to its last. */
const LONG = 240;

/**
 * What changes: of a description only the pieces that differ, the old one struck out above the new one. The words of the
 * new picture when only the picture changes, and for a look that no take shows (`first`) also when nothing went: the
 * agent wrote them in the plan a moment before, so "No blazer" was all that a new uniform had.
 */
function LookChanges({ changes, first }: { changes: ReturnType<typeof entryChanges>; first?: boolean }) {
  const rows = changes.map((one) => ({ ...one, ...changedPhrases(one.before, one.after) }));
  if (first ? rows.every((one) => !one.out.length) : changes.every((one) => one.before === one.after)) {
    const text = changes.map((one) => one.after).join(" ");
    const words = <p className="w-card-words">{text}</p>;
    return text.length <= LONG ? words : (
      <details className="olf-details">
        <summary>The words for this picture</summary>
        {words}
      </details>
    );
  }
  const plain = rows.every((one) => one.field === "description" && one.came.length && [...one.out, ...one.came].join(", ").length <= LONG);
  if (!plain) return <ChangeList changes={changes} />;
  return (
    <ul className="olf-take-changes" data-testid="proposal-change">
      {rows.map(({ field, out, came }) => (
        <li key={field}>
          {out.length ? (
            <>
              <s>{out.join(", ")}</s>
              <br />
            </>
          ) : null}
          <b>{came.join(", ")}</b>
        </li>
      ))}
    </ul>
  );
}

/** One affected shot: its picture, if the film shows it, its price and check box, and what its render made. `on`: chosen; undefined with nothing to choose. */
function ShotRow({ row, show, on, busy, swaps, onPick, onUse, onCompare }: { row: RecastRow; show: OlfShow; on?: boolean; busy: boolean; swaps: boolean; onPick: (on: boolean) => void; onUse: () => void; onCompare: () => void }) {
  const inFilm = row.clips ? (row.clips > 1 ? `In the film ${row.clips} times` : "In the film") : "Not in the film";
  const now = row.made ? `${takeName(row.made)} ${row.state === "ready" ? "ready" : row.half ? { picture: "ready · approve it, then render its video", render: "approved · render its video", approve: "approved · approve its video" }[row.half] : row.clips || row.filmed ? "in the film" : "ready · not in the film"}` : { rendering: "Rendering…", waiting: "Waits", failed: "Failed" }[row.state as string] || inFilm;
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
