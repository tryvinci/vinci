"""The words, the list and the price of a proposed bible entry in the Studio (apps/studio/lib/shows-recast.ts, COREPRODUC-912)."""

from __future__ import annotations

from ts_module import run_ts

NAMES = "entryChanges entryTitle recastRows shotsText tally toldCut"
HELPERS = """
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
const scene = (id, ...shots) => ({ id, shots });
const show = {
  path: "/s",
  bible: { character: [{ id: "char/mira", data: { name: "Mira" }, files: {} }] },
  episodes: [{ id: "e02", scenes: [scene("e02/s01", "e02/s01/sh010", "e02/s01/sh020")] }, { id: "e01", scenes: [scene("e01/s01", "e01/s01/sh010")] }],
  shots: {},
  takes: { "e02/s01/sh020/v1": { id: "e02/s01/sh020/v1", kind: "video", file: "v1.mp4", inputs: { first_frame: "e02/s01/sh020/kf1" } }, "e02/s01/sh020/kf1": { id: "e02/s01/sh020/kf1", kind: "keyframe", file: "kf1.png" } },
};
const step = (node, amount) => ({ node, model: `m:${node}`, amount });
const row = (shot, fields = {}) => ({ shot, take: null, clips: 0, new_take: null, file: null, kind: "video", plan: [step("keyframe", 0.04), step("video", 0.3)], total: 0.34, unpriced: [], notes: [], error: "", ...fields });
"""


def _run(body: str) -> None:
    proc = run_ts("apps/studio/lib/shows-recast.ts", NAMES.split(), HELPERS + body)
    assert proc.returncode == 0, proc.stderr


def test_the_entry_in_words() -> None:
    _run(
        """
const say = (changes, before) => entryChanges({ changes, before }).map(({ field, label, before, after }) => `${field} ${label}: ${before} > ${after}`);
eq(say({ description: "A yellow coat.\\n", "outfits.default.description": "boots", "forms.ember.description": "fire", "look.palette": ["red", "gold"], negative: "rain" },
  { description: "A navy coat.", "outfits.default.description": "shoes", "forms.ember.description": "ash", "look.palette": ["blue"], negative: "" }), [
  "description Description: A navy coat. > A yellow coat.",
  "outfits.default.description Outfit default: shoes > boots",
  "forms.ember.description Form ember: ash > fire",
  "look.palette Palette: blue > red, gold",
  "negative Not in the picture:  > rain",
], "fields");
eq(say({ "look.contrast": "high" }, { "look.contrast": null }), ["look.contrast Contrast:  > high"], "a field that the entry did not have");
eq([entryTitle(show, "char/mira"), entryTitle(show, "style"), entryTitle(show, "prop/oil-can")], ["Mira · character", "The style of the show", "Oil can · prop"], "titles, also of an entry that is gone");
"""
    )


def test_the_shots_by_episode() -> None:
    _run(
        """
const proposal = { shots: ["e01/s01/sh010", "e02/s01/sh020", "e02/s01/sh010"], clips: { "e02/s01/sh020": 2 }, renders: [{ shot: "e02/s01/sh020", state: "ready", new_take: "e02/s01/sh020/v2", clips: 2, clip: 3, old: "e02/s01/sh020/v1", why: "" }] };
const groups = recastRows(show, proposal);
eq(groups.map(({ episode, rows }) => [episode, ...rows.map((one) => `${one.place} ${one.clips} ${one.state}`)]), [["e02", "Shot 01 0 null", "Shot 02 2 ready"], ["e01", "Shot 01 0 null"]], "the order of the show");
eq(shotsText(groups), "3 shots in 2 episodes", "count");
eq(shotsText([{ rows: [1] }]), "1 shot", "one");
const price = { chosen: ["e01/s01/sh010"], shots: [row("e01/s01/sh010", { clips: 1 }), row("e01/s01/sh090", { kind: null })] };
const [, first] = recastRows(show, proposal, price);
eq(first.rows.map((one) => [one.shot, one.price, one.can, one.clips]), [["e01/s01/sh010", 0.34, true, 1]], "a shot with no take is not in the list");
const [seen] = recastRows(show, { ...proposal, renders: [] }, { chosen: [], shots: [row("e02/s01/sh020", { take: "e02/s01/sh020/v1" })] });
eq(seen.rows[1].still, "kf1.png", "the picture of the take");
"""
    )


def test_a_new_picture_is_in_the_film_as_the_video_that_starts_from_it() -> None:
    """The bug that a review found (COREPRODUC-1044): beside that film the card said "not in the film yet"."""
    _run(
        """
const shot = "e01/s01/sh010";
const said = (video, renders = [{ shot, state: "in_film", new_take: `${shot}/kf2`, clips: 0, clip: null, old: null, why: "" }], status = "draft") => {
  const takes = [{ id: `${shot}/kf2`, kind: "keyframe", file: "kf2.png", status }, { id: `${shot}/v1`, kind: "video", file: "v1.mp4", status: "approved", inputs: { first_frame: `${shot}/kf2` }, ...video }];
  const own = { ...show, shots: { [shot]: { takes: takes.map((take) => take.id), select: {} } }, takes: Object.fromEntries(takes.map((take) => [take.id, take])) };
  const [{ rows: [one] }] = recastRows(own, { shots: [shot], clips: {}, renders });
  return [one.filmed, one.half];
};
eq(said({}), [true, ""], "its video is approved");
eq(said({ status: "draft" }), [false, "picture"], "the picture waits first");
eq(said({ inputs: { first_frame: `${shot}/kf1` } }), [false, "picture"], "the video of the old picture");
eq(said({ inputs: { first_frame: `${shot}/kf1` } }, undefined, "approved"), [false, "render"], "the picture is approved");
eq(said({ status: "draft" }, undefined, "approved"), [false, "approve"], "its video waits");
eq(said({ status: "rejected" }, undefined, "approved"), [false, "render"], "nobody wants that video");
eq(said({ status: "draft", stale: true }, undefined, "approved"), [false, "render"], "the shot has other words now");
eq(said({ inputs: {} }, []), [false, ""], "nobody rendered this shot");
"""
    )


def test_the_price_of_the_chosen_shots() -> None:
    _run(
        """
const price = { attempt: 1, total: 0, unpriced: [], chosen: ["a/s/sh010", "a/s/sh020"], pictures: [{ path: "p", model: "m:keyframe", amount: 0.04, unpriced: false }], shots: [
  row("a/s/sh010", { notes: ["the end has no hold"] }), row("a/s/sh020", { plan: [{ ...step("keyframe", 0), made: true }, step("video", 0.3)], total: 0.3 }), row("a/s/sh030", { error: "no model" })] };
const all = tally(price, () => true);
eq(all.plan.map((one) => `${one.node} ${one.count} ${one.amount.toFixed(2)}`), ["reference_picture 1 0.04", "keyframe 2 0.04", "video 2 0.60"], "steps");
eq(all.total.toFixed(2), "0.68", "total");
eq(all.notes.length, 2, "one note names its shot, one says what is not paid again");
const one = tally(price, (shot) => shot === "a/s/sh010");
eq([one.total.toFixed(2), one.notes], ["0.38", ["the end has no hold"]], "one shot left out");
eq(tally(price, () => false).total, 0, "no shot draws no reference picture");
"""
    )


def test_the_cut_that_a_proposal_saw() -> None:
    _run(
        """
eq(toldCut({ kind: "entry", revisions: { e01: "r1" } }, "e01"), "r1", "entry");
eq(toldCut({ kind: "entry", revisions: { e01: "r1" } }, "e02"), undefined, "another episode");
eq(toldCut({ kind: "film", episode: "e01", at: { revision: "r9" } }, "e01"), undefined, "a film names its clips and its sounds, not the cut");
const clip = {};
eq(toldCut({ kind: "take", episode: "e01", clip, at: { revision: "r2" } }, "e01"), "r2", "take");
eq(toldCut({ kind: "take", episode: "e01", shot: "e01/s01/sh010" }, "e01"), undefined, "the next take of a shot");
eq(toldCut({ episode: "e01", clip, at: null }, "e01"), "", "its clip is gone");
eq(toldCut({ episode: "e02", clip, at: { revision: "r" } }, "e01"), undefined, "a color of another episode");
"""
    )
