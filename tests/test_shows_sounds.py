"""The sounds of a cut in the Studio's viewer (apps/studio/lib/shows-sounds.ts, COREPRODUC-867)."""

from __future__ import annotations

from ts_module import run_ts

NAMES = (
    "soundName soundLabel soundRef citedSound soundSpan soundAt inCut captionAt plainSounds "
    "takeSounds takeCaptions soundRows touchScale wavePath"
)
HELPERS = """
const { timelineTicks, threadNotes, noteCovers } = await import("./apps/studio/lib/shows.ts");
const eq = (got, want, what) => {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a !== b) throw new Error(`${what}: got ${a}, want ${b}`);
};
const row = (more) => ({ kind: "voice", clip: 1, take: "e01/s01/sh020/a1", output: "asset/a", line: 1, speaker: "char/tomas", name: "Tomas", words: "What if it goes out?", from: 23.1, to: 24.08, time: 0.1, end: 1.08, peaks: [], stale: false, ...more });
const second = row({ line: 2, from: 24.72, to: 27.5, time: 1.72, end: 4.5, words: "Then you light it again." });
const own = row({ kind: "clip", clip: 2, take: "e01/s01/sh030/v1", line: null, speaker: null, name: "", words: "", from: 29, to: 37, time: 2, end: 10 });
const missing = row({ kind: "missing", clip: 3, take: "e01/s01/sh040/kf1", from: 37, to: 45, time: 0, end: 8, words: "It is lit." });
const music = row({ kind: "music", clip: null, take: "e01/cue/strings/a1", line: null, speaker: null, name: "", words: "Slow strings", from: 2, to: 30, time: 0, end: 28 });
const all = [music, row({}), second, own, missing];
"""


def _run(body: str) -> None:
    proc = run_ts("apps/studio/lib/shows-sounds.ts", NAMES.split(), HELPERS + body)
    assert proc.returncode == 0, proc.stderr


def test_names_for_the_eye_and_a_screen_reader() -> None:
    _run(
        """
eq(all.map(soundLabel), ["Music, Slow strings, 0:02 to 0:30", "Tomas, What if it goes out?, 0:23 to 0:24", "Tomas, Then you light it again., 0:25 to 0:28", "Clip sound, 0:29 to 0:37", "Tomas, It is lit., no voice yet, 0:37 to 0:45"], "labels");
eq(soundLabel(row({ from: 61.02, to: 61.3 })), "Tomas, What if it goes out?, 1:01.0 to 1:01.3", "a short sound: tenths");
eq(soundLabel(row({ from: 59.7, to: 62 })), "Tomas, What if it goes out?, 1:00 to 1:02", "no 0:60");
eq([soundName({ kind: "sfx" }), soundName({ kind: "voice" })], ["Effect", "Dialogue"], "names");
eq(soundRef(second), { kind: "voice", line: 2, speaker: "char/tomas", name: "Tomas", words: "Then you light it again." }, "a citation");
eq(soundRef(own), { kind: "clip" }, "the sound of a clip");
"""
    )


def test_a_citation_finds_its_sound() -> None:
    _run(
        """
const cite = (sound, time, more) => ({ take: sound.take, time, sound: soundRef(sound), ...more });
eq(soundSpan(all, cite(second, 2.3)), { at: 25.3, from: 24.72, to: 27.5, line: true }, "the line at its second");
eq(soundSpan(all, cite(missing, 0)), { at: 37, from: 37, to: 45, line: true }, "no voice, on a still");
eq(soundSpan(all, cite(music, 5)).line, false, "music is no line");
// A take that plays two times: the cited clip wins, else the first one.
const again = { ...second, clip: 5, from: 60, to: 62.78 };
eq(soundSpan([...all, again], cite(second, 2.3, { cut: { clip: 5 } })).at, 60.58, "the second play");
eq(citedSound([...all, again], cite(second, 2.3)).clip, 1, "the first play");
// Nobody knows the lines any more: the take is one sound, found by its second.
const whole = row({ line: null, from: 23, to: 28, time: 0, end: 5 });
eq(citedSound([whole], cite(second, 2.3)), whole, "the whole take");
eq([soundSpan(all, cite({ ...second, take: "x/a2" }, 2)), soundSpan(all, { take: second.take, time: 2 })], [null, null], "another take, and a frame");
eq([soundAt(all, 23.5).line, soundAt(all, 24.4).kind, soundAt(all, 30).kind, soundAt(all, 46)], [1, "music", "clip", undefined], "at the playhead");
const cut = { clips: [{ take: "e01/s01/sh020/v1", shot: "e01/s01/sh020" }] };
eq([inCut(cut, { ...cite(second, 0), shot: "e01/s01/sh020" }), inCut(cut, { take: "e01/s01/sh020/v9", shot: "e01/s01/sh020" }), inCut(null, second)], [true, false, false], "in the cut");
"""
    )


def test_one_shot_has_the_sounds_of_its_clip() -> None:
    _run(
        """
const saved = { index: 1, take: "e01/s01/sh020/v1", start: 23, length: 6, in: 1, out: 7, audio: "separate" };
const viewer = { ...saved, index: 0, start: 0 };
eq(takeSounds(viewer, saved, all, []).map((one) => [one.line, one.clip, +one.from.toFixed(2)]), [[1, 0, 0.1], [2, 0, 1.72]], "the lines from second 0");
eq(takeCaptions(saved, [[13, 14, "a"], [23, 24, "b"], [24.5, 27.5, "c"], [29, 30, "d"]]), [[0, 1, "b"], [1.5, 4.5, "c"]], "its subtitles");
eq([takeSounds(viewer, undefined, all, [own]).length, takeCaptions(undefined, [[0, 1, "a"]])], [1, []], "a take that no cut plays");
// Another take in the place of the clip: the same trims, its own sound.
const clip = { index: 2, take: own.take, start: 29, length: 8, in: 2, out: 10, audio: "own" };
const other = row({ kind: "clip", take: "e01/s01/sh030/v2", line: null, from: 0, to: 12, time: 0, end: 12, peaks: Array(144).fill(0.5) });
const [heard, ...rest] = takeSounds({ ...clip, take: other.take, index: 0, start: 0 }, clip, all, [other]);
eq([rest.length, heard.time, heard.end, heard.from, heard.to, heard.peaks.length], [0, 2, 10, 0, 8, 96], "the other take in the trims");
eq(takeSounds({ take: "e01/s01/sh040/v2" }, { index: 3, take: "e01/s01/sh040/kf1", start: 37 }, all, [])[0].take, "e01/s01/sh040/v2", "a missing line is on the picture on screen");
"""
    )


def test_before_the_engine_answers() -> None:
    _run(
        """
const show = { bible: { character: [{ id: "char/mira", data: { name: "Mira Sol" }, files: {} }] } };
const base = { index: 0, take: "e01/s01/sh010/v1", shot: "e01/s01/sh010", start: 4, length: 5, audio: "separate", dialogue: [{ speaker: "char/mira", line: "Hello." }, { speaker: "char/mira", line: "Go." }] };
const cut = { duration: 20, audio: [{ kind: "music", take: "c/a1", start: 18, length: 9, label: "Strings" }], clips: [
  { ...base, dialogue_take: { take: "e01/s01/sh010/a1", file: "a.wav", length: 9 } }, { ...base, index: 1, dialogue_take: null }, { ...base, index: 2, audio: "own", dialogue_take: { take: "x", file: "x.wav", length: 1 } } ] };
eq(plainSounds(show, cut).map(({ kind, name, words, from, to, line }) => [kind, name, words, from, to, line]), [["voice", "Mira", "Hello. Go.", 4, 9, null], ["music", "", "Strings", 18, 20, null]], "one block for a take, inside its clip");
eq([captionAt([[1, 2, "a"], [2, 3, "b"]], 2), captionAt([[1, 2, "a"]], 0.5)], ["b", ""], "the subtitle now");
"""
    )


def test_the_timeline() -> None:
    _run(
        """
eq(soundRows([row({ from: 0, to: 2 }), row({ from: 1, to: 3 }), row({ from: 2, to: 4 })]).map((one) => one.length), [2, 1], "two at once: two rows");
const clips = (...lengths) => ({ clips: lengths.map((length) => ({ length })) });
eq([touchScale(clips(5), []), touchScale(clips(1), []), touchScale(clips(0.5), []), touchScale(clips(5), [row({ from: 0, to: 0.5 })])], [32, 44, 88, 56], "a finger can pick each one");
eq(timelineTicks(45, 1440).length, 10, "a longer ruler has more labels");
eq(timelineTicks(45, 800).length, 6, "and a short one as before");
eq(wavePath([0, 1]), "M0 0.960L1 0.000L1 2.000L0 1.040Z", "loudness, the same up and down");
eq(wavePath([0.5]), "", "nothing to draw");
"""
    )


def test_a_note_on_a_sound_has_no_mark_on_the_picture() -> None:
    _run(
        """
const cite = (n, more) => ({ n, take: own.take, shot: "e01/s01/sh030", kind: "video", time: 2, end: null, until: 2.04, duration: 10, output: "asset/a", ...more });
const notes = threadNotes([{ id: "t1", settled_at: null, messages: [{ id: "m1", by: { role: "director" }, text: "", created: "1", cites: [cite(1), cite(2, { sound: { kind: "clip" }, cut: { episode: "e01", clip: 2, time: 29 } })] }] }]);
eq(notes.map(({ n, sound, cut }) => [n, sound?.kind, cut?.clip]), [[undefined, undefined, undefined], [2, "clip", 2]], "the frame and its sound are two notes");
eq(notes.map((note) => noteCovers(note, own.take, 2.01)), [true, false], "on the picture");
"""
    )
