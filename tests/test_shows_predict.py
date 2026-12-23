"""The text field's rules for a predicted next note (apps/studio/lib/shows-predict.ts)."""

from __future__ import annotations

from ts_module import run_ts


def test_when_a_prediction_shows_and_what_a_key_does() -> None:
    done = run_ts(
        "apps/studio/lib/shows-predict.ts",
        ["offeredNote", "nextNoteKey", "dismissKey"],
        """
const same = (a, b) => { if (a !== b) throw new Error(`${JSON.stringify(a)} is not ${b}`); };
const next = { after: "m-1", text: "Warmer" };
const empty = { text: "", cites: [] };
same(offeredNote(next, empty, false), next);
same(offeredNote(undefined, empty, false), null);
same(offeredNote(next, empty, true), null); // dismissed, or a note is on its way
same(offeredNote(next, { text: " ", cites: [] }, false), null);
same(offeredNote(next, { text: "", cites: [{}] }, false), null); // a citation is the person's too
same(dismissKey(next) === dismissKey({ ...next, after: "m-2" }), false); // only for its own answer
const key = (name, more = {}) => nextNoteKey({ key: name, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...more });
same(key("Tab"), "take");
same(key("ArrowRight"), "take");
same(key("Escape"), "dismiss");
same(key("a"), null);
same(key("Tab", { shiftKey: true }), null); // the way back is always open
same(key("Tab", { ctrlKey: true }), null);
same(key("Tab", { isComposing: true }), null);
""",
    )
    assert done.returncode == 0, done.stderr
