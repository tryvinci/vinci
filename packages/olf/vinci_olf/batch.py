"""Batch renders for an episode: re-render what went stale, animate approved keyframes, or
draw first keyframes (design: New show, "Create show and draw keyframes").

A batch plans every render first and checks the price once, for the whole batch. Then it runs
the renders in play order, one shot after another (``vinci_olf.render.render`` for each).
The engine never writes ``select``: a new keyframe waits for a person to choose it.
"""

from __future__ import annotations

import logging
from typing import Any

from vinci_olf.cut import play_order, rejected, takes
from vinci_olf.project import OlfError, Project, load
from vinci_olf.render import at_work, render, renders_now
from vinci_olf.resolve import from_keyframe, resolve, stale, take_inputs

log = logging.getLogger(__name__)
MODES = ("stale", "animate", "keyframes")
KINDS = ("keyframe", "video", "audio")  # of the takes, in the order of their renders
KEYFRAME_OPTIONS = 2  # keyframes a "keyframes" batch draws per shot (design: 2 options per shot)


def jobs(p: Project, episode_id: str, mode: str) -> list[dict[str, Any]]:
    """Return the renders a batch runs, in play order: ``[{"shot", "kind", "why"}]``.

    ``stale``: each kind (keyframe, video, audio) that has a stale take, and no fresh one that is
    chosen or waits for a choice (a rejected one does neither). The stale video of a shot that
    animates a keyframe goes on when the chosen keyframe is fresh, and approved or in use. Else it
    waits for the approval of a new one, and with no new one the shot gets a keyframe first.
    ``animate``: a video for each shot whose chosen keyframe is approved and fresh, when no fresh
    video was made from it (a rejected one counts only while the shot has another good one).
    ``keyframes``: two keyframes for each shot that has none yet.

    A shot that does not resolve gets ``{"shot", "kind": None, "error"}`` and is not rendered.

    Raises:
        OlfError: The mode is unknown, or the episode does not exist.
    """
    if mode not in MODES:
        raise OlfError(f"mode must be one of {', '.join(MODES)}, not {mode!r}")
    cache: dict[str, dict[str, Any]] = {}
    out: list[dict[str, Any]] = []
    for shot_id in play_order(p, episode_id):
        try:
            view = cache.setdefault(shot_id, resolve(p, shot_id))
        except OlfError as exc:
            out.append({"shot": shot_id, "kind": None, "error": str(exc)})
            continue
        if mode == "keyframes":
            if not takes(p, shot_id, "keyframe"):
                out.append(
                    {
                        "shot": shot_id,
                        "kind": "keyframe",
                        "count": KEYFRAME_OPTIONS,
                        "why": "no keyframe yet",
                    }
                )
            continue
        select = view.get("select") or {}
        every = {kind: takes(p, shot_id, kind) for kind in KINDS}
        old = {kind: [t for t in every[kind] if stale(p, t, cache)] for kind in KINDS}
        # A fresh take is the chosen one, or waits for a person to choose it: not a rejected one.
        good = {kind: [t for t in every[kind] if not rejected(p, t)] for kind in KINDS}
        fresh = {kind: [t for t in good[kind] if t not in old[kind]] for kind in KINDS}
        chosen = [k for k in fresh["keyframe"] if k == f"{shot_id}/{select.get('keyframe')}"]
        approved = [k for k in chosen if p.docs[k].data.get("status") == "approved"]
        first = {v: take_inputs(p.docs[v].data).get("first_frame") for v in every["video"]}
        animates = from_keyframe(view)
        if mode == "animate":
            # With another good video, a rejected one counts too: the person keeps the good one.
            tried = [v for v in every["video"] if fresh["video"] and v not in old["video"]]
            if animates and approved and not any(first[v] in approved for v in tried):
                out.append(
                    {"shot": shot_id, "kind": "video", "why": f"animate {select['keyframe']}"}
                )
            continue
        todo = {kind: bool(old[kind]) and not fresh[kind] for kind in KINDS}
        if todo["video"] and animates and not approved:
            # The next video waits for a keyframe that no video has yet: the page of the shot asks
            # about it (marks._shown). With none, the chosen one is in use and good, or a new one
            # comes first.
            used = [first[v] for v in good["video"]]
            new = [k for k in chosen or fresh["keyframe"] if k not in used]
            todo["video"], todo["keyframe"] = bool(chosen) and not new, not chosen and not new
        elif fresh["video"] and old["keyframe"] != every["keyframe"]:
            todo["keyframe"] = False  # a person rejected the keyframe of a good video
        if not view.get("dialogue"):
            todo["audio"] = False  # the dialogue is gone: nothing to speak
        for kind in KINDS:
            if todo[kind]:
                names, picked = old[kind] or old["video"], f"{shot_id}/{select.get(kind)}"
                name = (picked if picked in names else names[-1]).rsplit("/", 1)[1]
                out.append({"shot": shot_id, "kind": kind, "why": f"{name} is stale"})
    return out


def render_job(
    p: Project, shot_id: str, mode: str, *, kind: str, engine: Any, **options: Any
) -> dict[str, Any]:
    """Render one job of a batch: ``render`` with ``options``, for a page that runs them one by one.

    Bug fixed (since the first batch, found in two reviews, 0 reports, COREPRODUC-1044): a page asks
    for the plan, then for the render, which makes a plan of its own before it starts. Two windows
    that began one batch within 2 seconds both drew, and paid, the same shot.

    Raises:
        OlfError: ``status`` 412: another window renders this now, or did since the page asked for
            its plan, so there is nothing to do. Else as ``render``.
    """
    with at_work(p.root, [(shot_id, kind)], alone=True) as mine:
        now = load(p.root, hashes=p.known)  # after the claim: with the take of another window
        todo = {(job["shot"], job["kind"]) for job in jobs(now, shot_id.split("/")[0], mode)}
        if not mine or (shot_id, kind) not in todo:
            log.info("batch %s: %s %s is done elsewhere", mode, shot_id, kind)
            gone = OlfError(f"the {kind} of {shot_id} is made in another window")
            gone.status = 412
            raise gone
        return render(now, shot_id, kind=kind, engine=engine, **options)


def render_batch(
    p: Project,
    episode_id: str,
    *,
    mode: str,
    yes: bool = False,
    max_total: float | None = None,
    dry_run: bool = False,
    engine: Any = None,
) -> dict[str, Any]:
    """Plan a batch, check its price once, then (unless ``dry_run``) run it in play order.

    A render that fails is reported on its job; the other renders still run. Each job loads the
    project again, so it sees the takes the jobs before it wrote, and it may not cost more than
    its planned price.

    Args:
        p: The loaded project.
        episode_id: The episode, for example ``e02``.
        mode: ``stale``, ``animate`` or ``keyframes`` (see ``jobs``).
        yes: Allow a batch that costs money. Without it, a paid batch stops before it runs.
        max_total: The total a person confirmed (Studio). A plan above it stops.
        dry_run: Return the jobs and prices only. Nothing runs or is written.
        engine: A ``vinci_runtime.engine.Engine``. Default: the one for ``$VINCI_HOME``.

    Returns:
        ``{"mode", "jobs": [{"shot", "kind", "why", "plan", "total", "takes", "error"}],
        "total": USD, "unpriced": [model IDs], "takes": [new take IDs]}``.

    Raises:
        OlfError: The mode or episode is wrong, or the batch costs money and ``yes`` is False.
    """
    if engine is None:
        from vinci_runtime.engine import Engine

        engine = Engine()
    # What renders now is in no plan. Bug fixed (since the first batch, found in a review,
    # 0 reports, COREPRODUC-1042): two windows that drew one film at once paid twice for a picture.
    busy = renders_now(p.root)
    todo = [job for job in jobs(p, episode_id, mode) if (job["shot"], job["kind"]) not in busy]
    for job in (job for job in todo if not job.get("error")):
        try:
            count = job.get("count", 1)
            plan = render(
                p, job["shot"], kind=job["kind"], count=count, dry_run=True, engine=engine
            )
            job |= {"plan": plan["plan"], "total": plan["total"], "unpriced": plan["unpriced"]}
        except OlfError as exc:
            job["error"] = str(exc)
    # Nor what another window started while this plan was made: that can take seconds.
    busy = renders_now(p.root)
    todo = [job for job in todo if (job["shot"], job["kind"]) not in busy]
    ready = [job for job in todo if not job.get("error")]
    total = sum(job["total"] for job in ready)
    unpriced = sorted({model for job in ready for model in job["unpriced"]})
    result: dict[str, Any] = {
        "mode": mode,
        "jobs": todo,
        "total": total,
        "unpriced": unpriced,
        "takes": [],
    }
    log.info(
        "batch %s %s: %d renders, $%.2f (%d not possible)",
        episode_id,
        mode,
        len(ready),
        total,
        len(todo) - len(ready),
    )
    if dry_run or not ready:
        return result
    if max_total is not None and total > max_total + 1e-9:
        raise OlfError(
            f"the price changed: this batch costs ${total:.2f}, more than the ${max_total:.2f} "
            "you confirmed. Check the price again"
        )
    if (total > 0 or unpriced) and not yes:
        extra = f", plus {', '.join(unpriced)} with no flat price" if unpriced else ""
        renders = f"{len(ready)} render" + ("s" if len(ready) > 1 else "")
        raise OlfError(
            f"this batch costs ${total:.2f}{extra} for {renders}. Run again with --yes to spend it"
        )
    with at_work(p.root, [(job["shot"], job["kind"]) for job in ready]):
        for job in ready:  # synchronous: one shot after another, in play order
            try:
                fresh = load(p.root, hashes=p.known)  # sees the takes and lock entries before it
                done = render(
                    fresh,
                    job["shot"],
                    kind=job["kind"],
                    count=job.get("count", 1),
                    yes=True,
                    max_total=job["total"],
                    engine=engine,
                )
                job["takes"] = done["takes"]
            except OlfError as exc:
                job["error"] = str(exc)
                log.warning("batch %s: %s %s failed: %s", episode_id, job["shot"], job["kind"], exc)
    result["takes"] = [take for job in ready for take in job.get("takes") or []]
    return result
