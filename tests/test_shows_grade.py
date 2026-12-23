"""The Studio's color grade (apps/studio/lib/shows-grade.ts) against the engine's (COREPRODUC-905)."""

from __future__ import annotations

import itertools
import json
import random

from vinci_olf.grade import FIELDS, clean_grade, matrix

from ts_module import run_ts

NAMES = "GRADE_FIELDS LOOKS cleanGrade sameGrade gradeMatrix colorValues gradeText withGrade sameClip proposedClip colorWaits"
HELPERS = """
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
"""


def _run(body: str) -> str:
    proc = run_ts("apps/studio/lib/shows-grade.ts", NAMES.split(), HELPERS + body)
    assert proc.returncode == 0, proc.stderr
    return proc.stdout


def test_the_preview_has_the_same_12_numbers_as_the_export() -> None:
    """Each extreme and middle of the four sliders (81 mixes), and 1000 random mixes."""
    rng = random.Random(905)
    mixes = list(itertools.product((-100, 0, 100), repeat=4))
    mixes += [tuple(rng.randint(-100, 100) for _ in FIELDS) for _ in range(1000)]
    grades = [dict(zip(FIELDS, mix, strict=True)) for mix in mixes]
    out = _run(f"console.log(JSON.stringify({json.dumps(grades)}.map(gradeMatrix)));")
    # No tolerance: the export must not get other numbers than the preview (0.0 == -0.0 here).
    assert json.loads(out) == [matrix(clean_grade(grade)) for grade in grades]


def test_the_looks_are_grades_that_the_engine_accepts() -> None:
    looks = json.loads(_run("console.log(JSON.stringify(LOOKS));"))
    assert len({look["name"] for look in looks}) == len(looks) >= 3
    for look in looks:
        assert clean_grade(look["grade"]) == look["grade"]


def test_filter_values_words_and_the_clip_after_a_change() -> None:
    _run(
        """
eq(colorValues([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), "1 2 3 0 4 5 6 7 0 8 9 10 11 0 12 0 0 0 1 0", "feColorMatrix");
eq(gradeMatrix({ warmth: 0 }), null, "all zeros: no filter");
eq(cleanGrade({ contrast: 10, warmth: 0 }), { contrast: 10 }, "no zeros");
eq(sameGrade(null, { warmth: 0 }), true, "none and zeros are one color");
eq(sameGrade({ warmth: 1 }, null), false, "not the same");
eq(gradeText({ contrast: -10, warmth: 40 }), "warmth +40, contrast -10", "words in slider order");
eq(gradeText(null), "", "no words");
const clip = (index, shot, grade = null) => ({ index, shot, take: shot + "/v1", grade, matrix: gradeMatrix(grade) });
const cut = { clips: [clip(0, "a"), clip(1, "b", { warmth: 5 }), clip(2, "a")] };
const shown = withGrade(cut, 2, { saturation: -100, warmth: 0 });
eq(shown.clips.map((row) => row.grade), [null, { warmth: 5 }, { saturation: -100 }], "one clip only");
eq(shown.clips[2].matrix.slice(0, 4), [0.2126, 0.7152, 0.0722, 0], "gray by luma");
eq(cut.clips[2].grade, null, "the saved cut stays");
eq(sameClip(cut, { index: 2, shot: "a" }).index, 2, "the same place");
eq(sameClip(cut, { index: 0, shot: "b" }).index, 1, "it moved");
eq(sameClip({ clips: [clip(0, "a"), clip(1, "x"), clip(2, "x"), clip(3, "a")] }, { index: 2, shot: "a" }).index, 3, "the nearest");
eq(sameClip(cut, { index: 0, shot: "gone" }), undefined, "it left the cut");
"""
    )


def test_the_clip_of_a_proposal() -> None:
    """COREPRODUC-906: the place from the engine for this cut, else the same play of the same file, as proposal._find."""
    _run(
        """
const row = (index, take, start = 0, end = 5) => ({ index, take, in: start, out: end });
const cut = { episode: "e01", revision: "new", clips: [row(0, "a/v1"), row(1, "b/v1"), row(2, "a/v1", 1, 3)] };
const show = { takes: { "a/v1": { output: "one" }, "b/v1": { output: "two" } } };
const ask = (clip, more = {}) => proposedClip(show, cut, { episode: "e01", at: null, clip: { nth: 1, of: 1, in: 0, out: 0, ...clip }, ...more })?.index;
eq(ask({ take: "b/v1", output: "two" }), 1, "the one play of its take");
eq(ask({ take: "b/v1", output: "two", in: 2 }), 1, "one play keeps its proposal after a new trim");
eq(ask({ take: "b/v1", output: "old" }), undefined, "the take has another file now");
eq(ask({ take: "a/v1", output: "one" }), undefined, "the take plays more often now");
eq(ask({ take: "a/v1", output: "one", nth: 2, of: 2, in: 1, out: 3 }), 2, "the second play");
eq(ask({ take: "a/v1", output: "one", nth: 2, of: 2, in: 0, out: 0 }), undefined, "two plays changed places");
eq(ask({ take: "a/v1", output: "one", nth: 1, of: 2 }), 0, "no trim");
eq(ask({ take: "b/v1", output: "old" }, { at: { clip: 1, revision: "new" } }), 1, "the engine's place, for this cut");
eq(ask({ take: "b/v1", output: "old" }, { at: { clip: 1, revision: "other" } }), undefined, "its place in another cut");
eq(ask({ take: "b/v1", output: "two" }, { episode: "e02" }), undefined, "another episode");
eq(proposedClip(show, null, {}), undefined, "no cut yet");
eq(ask({ take: "b/v1", output: "two" }, { kind: "take", at: { clip: 1, revision: "new" } }), undefined, "a proposed take has no grade to use");
eq(colorWaits({ messages: [{ proposal: { kind: "take", state: "open", current: true } }] }), false, "a proposed take is no color");
const waits = (state, current) => colorWaits({ messages: [{}, { proposal: { state, current } }] });
eq([waits("open", true), waits("open", false), waits("in_film", true)], [true, false, false], "waits for the director");
"""
    )
