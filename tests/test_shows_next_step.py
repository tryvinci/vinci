"""The one next render on the page of a shot (``nextRender`` in apps/studio/lib/shows.ts) is a render that the
engine's own batches would do (``vinci_olf.batch.jobs``): COREPRODUC-1012. And the videos that the next step of a whole
film counts (``unanimatedShots``) are the ones that the batch makes: COREPRODUC-1044."""

from __future__ import annotations

import copy
import json
from itertools import product
from pathlib import Path
from typing import Any

import pytest
from vinci_olf import batch, load

from test_olf_agents import Show, show  # noqa: F401
from ts_module import run_ts

SHOT = "e02/s03/sh014"
KF, V, A = (f"{SHOT}/{name}" for name in ("kf1", "v1", "a1"))
NONE = ("none", False)
SEEN = [(status, old) for status in ("draft", "approved", "rejected") for old in (False, True)]


def test_the_next_step_is_one_that_the_engine_does(
    show: Show,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each state of a keyframe, a video (made from that keyframe or from another one) and a voice."""
    client, path, _home = show
    body = {"path": path, "shot": SHOT}  # it has kf1
    assert client.patch("/olf/select", json=body | {"choices": {"keyframe": "kf1"}}).is_success
    for kind in ("video", "audio"):
        assert client.post("/olf/render", json=body | {"kind": kind}).is_success
    data, show_now = client.get("/olf/project", params={"path": path}).json(), load(path)
    assert sorted(data["shots"][SHOT]["takes"]) == [A, KF, V]
    old: set[str] = set()
    first = {"first_frame": ""}
    monkeypatch.setattr(batch, "stale", lambda p, take, cache: take in old)
    monkeypatch.setattr(batch, "take_inputs", lambda take: first)
    cases: list[dict[str, Any]] = []
    engine: list[set[str]] = []
    videos: list[bool] = []
    # Without the other shots of the scene: each state then takes a third of the time.
    others = [k for k in show_now.docs if k.startswith("e02/s03/sh") and not k.startswith(SHOT)]
    docs = {k: v for k, v in show_now.docs.items() if k not in others}
    line = docs[SHOT].data["dialogue"]
    for lines, chosen, own, *states in product(
        (line, None), (False, True), (False, True), *[[NONE, *SEEN]] * 3
    ):
        if (states[0] == NONE and chosen) or (states[1] == NONE and own):
            continue
        if not lines and not states[2][1]:
            continue  # only a stale voice asks for the next one
        p, rows = copy.copy(show_now), {"shots": {SHOT: copy.deepcopy(data["shots"][SHOT])}}
        p.docs = docs | {k: copy.deepcopy(docs[k]) for k in (SHOT, KF, V, A)}
        rows["takes"] = copy.deepcopy(data["takes"])
        shot, select = (
            rows["shots"][SHOT],
            {"audio": "a1"} | ({"keyframe": "kf1"} if chosen else {}),
        )
        old.clear()
        first["first_frame"] = rows["takes"][V]["inputs"]["first_frame"] = (
            KF if own else f"{SHOT}/kf9"
        )
        for take, (status, is_old) in zip((KF, V, A), states, strict=True):
            if status == "none":
                p.docs.pop(take)
                rows["takes"].pop(take)
                shot["takes"].remove(take)
                continue
            p.docs[take].data["status"] = rows["takes"][take]["status"] = status
            rows["takes"][take]["stale"] = is_old
            old.update([take] if is_old else [])
        p.docs[SHOT].data["select"] = shot["select"] = select
        p.docs[SHOT].data["dialogue"] = shot["dialogue"] = lines
        jobs = [job for mode in batch.MODES for job in batch.jobs(p, "e02", mode)]
        engine.append({job["kind"] for job in jobs if job["shot"] == SHOT})
        videos.append(any(job["shot"] == SHOT for job in batch.jobs(p, "e02", "animate")))
        cases.append(
            {
                "shots": {SHOT: shot},
                "takes": rows["takes"],
                "states": (chosen, own, *states, bool(lines)),
            }
        )
    file = Path(path).parent / "cases.json"
    file.write_text(json.dumps(cases))
    code = f"""
import {{ readFileSync }} from "node:fs";
const cases = JSON.parse(readFileSync({json.dumps(str(file))}, "utf8"));
const step = (show) => [nextRender(show, "{SHOT}")?.kind || "", unanimatedShots(show, ["{SHOT}"]).length > 0];
console.log(JSON.stringify(cases.map(step)));
"""
    proc = run_ts("apps/studio/lib/shows.ts", ["nextRender", "unanimatedShots"], code)
    assert proc.returncode == 0, proc.stderr
    steps = json.loads(proc.stdout)
    for case, (step, counted), does, video in zip(cases, steps, engine, videos, strict=True):
        states = case["states"]
        assert counted == video, states
        assert step != "audio" or states[5], states  # a voice with no line has nothing to speak
        if step:
            # A shot whose only picture is rejected has its plan again, and the way on is another one.
            again = step == "keyframe" and states[2][0] == "rejected" and not good(states[3])
            assert step in does or again, (states, step, does)
            continue
        # Nothing to press: the engine has nothing to do either, or a stale voice waits for the picture. A voice that the
        # director rejected is not asked for again.
        if good(states[3]):
            does = does - {
                "keyframe"
            }  # the first picture of a new show: beside a good video nobody sees it
        assert does <= {"audio"}, (states, does)
        assert not does or states[4][0] == "rejected" or not good(states[3]), states
    assert {"keyframe", "video", "audio", ""} == {step for step, _ in steps}


def good(state: tuple[str, bool]) -> bool:
    return state[0] in ("draft", "approved") and not state[1]


def test_one_press_approves_the_take_on_the_card_and_never_a_choice() -> None:
    """``undecidedTake``, and the picture of its card. Bugs fixed before release (found in two
    reviews, 0 reports, COREPRODUC-1044): after a new look the button did not come back, and after a
    withdrawn approval it approved another picture than the one on the card."""
    code = """
const id = "e01/s01/sh010", kinds = { k: "keyframe", v: "video" };
const waits = (text) => { // the takes of a shot, oldest first in each kind; "chosen" is `select`
  const rows = text.split(", ").map((row) => row.split(" ")).map(([name, ...words]) => ({ name, kind: kinds[name[0]], has: (word) => words.includes(word) }));
  const takes = Object.fromEntries(rows.map(({ name, kind, has }) => [`${id}/${name}`, { id: `${id}/${name}`, kind, file: `${name}.x`, stale: has("stale"), status: ["approved", "rejected"].find(has) || "draft", ...(kind === "video" ? { inputs: { first_frame: `${id}/kf${name.slice(1)}` } } : {}) }]));
  const select = Object.fromEntries(rows.filter(({ has }) => has("chosen")).map(({ name, kind }) => [kind, name]));
  const show = { path: "/s", issues: [], takes, shots: { [id]: { id, control: { first_frame: "keyframe" }, takes: Object.keys(takes), select } } };
  const [take, card] = [undecidedTake(show, id), filmKeyframe(show, id, undecidedTake(show, id)?.id)];
  return [take, card].map((one) => one?.id.slice(id.length + 1) || "").join(" on the card: ");
};
for (const [text, want] of [
  ["kf1, kf2", "kf2 on the card: kf2"], // the two options of a first picture
  ["kf1 approved chosen, kf2", " on the card: kf1"], // a newer draft of an approved shot
  ["kf1 chosen, kf2", " on the card: kf1"], // a withdrawn approval: kf2 was passed over
  ["kf1, kf2 chosen", "kf2 on the card: kf2"],
  ["kf1, kf2 rejected", "kf1 on the card: kf1"],
  ["kf1 rejected, kf2 rejected", " on the card: kf2"],
  ["kf1 approved chosen stale, kf2", "kf2 on the card: kf2"], // a new look, and its picture
  ["kf1 approved chosen stale, kf2 stale", " on the card: kf1"],
  ["kf1 approved chosen, v1", "v1 on the card: kf1"],
  ["kf1 approved chosen, kf2 approved, v1 approved chosen stale, v2", "v2 on the card: kf2"], // the same for a video
  ["kf1 approved chosen, kf2, kf3, v1 approved chosen stale, v2, v3 stale", "v2 on the card: kf2"], // the look of v2 is back
  ["kf1 approved chosen stale, kf2, v1 approved chosen stale", "kf2 on the card: kf2"], // the picture of the next video
]) if (waits(text) !== want) throw new Error(`${text}: ${waits(text)} is not ${want}`);
"""
    proc = run_ts("apps/studio/lib/shows.ts", ["undecidedTake", "filmKeyframe"], code)
    assert proc.returncode == 0, proc.stderr


def test_the_next_step_draws_nobody_again_beside_a_take_that_fits() -> None:
    """``entriesToDraw`` is the rule of ``next_ones`` in cast.py, which
    ``test_a_new_look_of_the_show_comes_before_new_pictures_of_the_people`` tests."""
    code = """
const shot = "e01/s01/sh010", entry = (id, draw, used_in = [shot]) => ({ id, draw, used_in });
const bible = {
  character: [entry("char/ines", ""), entry("char/mira", "again"), entry("char/tom", "new", []),
    ...["again", "new"].map((draw) => ({ ...entry("char/ira", draw, []), heard_in: [shot] }))], // only heard (COREPRODUC-1047)
  prop: [entry("prop/can", "new"), entry("prop/key", "again"), entry("prop/map", "new", [])],
};
const drawn = (...rows) => {
  const takes = Object.fromEntries(rows.map((row, n) => [`${shot}/${n}`, { id: `${shot}/${n}`, kind: row.split(" ")[0], stale: /stale/.test(row), status: /rejected/.test(row) ? "rejected" : "draft" }]));
  return entriesToDraw({ bible, takes, shots: { [shot]: { id: shot, takes: Object.keys(takes) } } }).map((row) => row.id).join(" ");
};
const [without, all] = ["char/tom prop/can", "char/tom char/mira prop/can"];
for (const [rows, want] of [
  [[], all],
  [["keyframe"], without], // after a new look of the whole show: the shot has it already
  [["keyframe stale"], all], // new words, and only old takes
  [["keyframe stale", "video"], without],
  [["keyframe rejected"], all],
  [["audio"], all], // a voice shows nobody
]) if (drawn(...rows) !== want) throw new Error(`${rows}: ${drawn(...rows)} is not ${want}`);
"""
    proc = run_ts("apps/studio/lib/shows.ts", ["entriesToDraw"], code)
    assert proc.returncode == 0, proc.stderr
