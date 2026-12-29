"""The director's likely next note, predicted by the agent that just answered (COREPRODUC-899).

As T3 Code does: the empty text field of a review thread shows the prediction in grey, and the
person takes it or not. It is never sent by itself.

The agent predicts by itself, after its answer: ACP's ``prompt_suggestions_update``, for a client
that offers ``session.promptSuggestions``. No prompt goes into the thread's session for it, so the
agent's history stays as it is. Each one is one more request on the person's plan, so with the
setting off the daemon does not offer it, and the agent does not predict.

The words stay in the daemon's memory and never go into ``threads/*.yaml``: they are not part of
the conversation, and a show can go to other people.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from vinci_daemon.acp import AcpClient, AcpError

log = logging.getLogger("vinci.olf.predict")

CAPABILITY: dict[str, Any] = {"session": {"promptSuggestions": {}}}
WAIT = 15.0  # seconds for a prediction after the answer, then the agent's process ends


@dataclass
class Prediction:
    """A predicted note: the answer that it follows, and its words (empty until they come)."""

    after: str
    text: str = ""


_NEXT: dict[tuple[str, str], Prediction] = {}  # (show, thread): after its newest turn
_LOCK = threading.Lock()


def enabled(home: Path) -> bool:
    """The setting "Suggest the next note": on until the person turns it off."""
    try:
        kept = json.loads((home / "agents" / "settings.json").read_text(encoding="utf-8"))
        return bool(kept["suggest"])
    except FileNotFoundError:
        return True
    except (OSError, ValueError, KeyError, TypeError) as exc:
        log.warning("agent settings: the file does not read, so suggestions are off: %s", exc)
        return False  # it exists, so the person used the setting: do not spend on a guess


def set_enabled(home: Path, on: bool) -> None:
    """Keep the setting. Off also drops every prediction that waits or shows."""
    path = home / "agents" / "settings.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps({"suggest": on}), encoding="utf-8")
    temp.replace(path)
    log.info("next note suggestions: %s", "on" if on else "off")
    if not on:
        with _LOCK:
            _NEXT.clear()


def drop(root: str, thread: str) -> None:
    """Forget a thread's prediction: a new turn starts. A ``wait`` for it ends at once."""
    with _LOCK:
        _NEXT.pop((root, thread), None)


def expect(root: str, thread: str, name: str) -> Prediction | None:
    """Make room for a prediction after the answer of agent ``name``.

    Returns:
        None when no person waits for one: an agent started the thread, the note before the answer
        is not the director's, the answer offers a step, or the thread has a newer message.
    """
    from vinci_olf.proposal import STEPS
    from vinci_olf.threads import threads

    found = (t["messages"] for t in threads(root) if t["id"] == thread)
    said: list[dict[str, Any]] = next(found, [])
    mine = {"role": "agent", "name": name}
    # The end of a helper's work ("event") is no note: the director's is still the last one.
    others = [m["by"]["role"] for m in said if m["by"] != mine and not m.get("event")]
    if not others or said[0]["by"]["role"] != "director" or others[-1] != "director":
        return None
    # A step is answered with a press: a guess such as "Yes, draw them" would be in its way.
    if said[-1]["by"] != mine or said[-1].get("proposal", {}).get("kind") in STEPS:
        return None
    with _LOCK:
        row = _NEXT[(root, thread)] = Prediction(after=said[-1]["id"])
    return row


def wait(client: AcpClient, root: str, thread: str, row: Prediction) -> None:
    """Listen for the prediction: at most ``WAIT`` seconds, and only while nothing replaced it.

    The answer is in the thread already and the turn has ended, so nobody waits for this. A
    prediction that does not come is not an error.
    """
    started = time.monotonic()
    try:
        client.listen(WAIT, lambda: not row.text and _NEXT.get((root, thread)) is row)
    except AcpError as exc:
        log.info("next note: the agent stopped before it predicted one: %s", exc)
    took = time.monotonic() - started
    log.info("next note: %d characters for %s after %.1fs", len(row.text), thread, took)


def words(update: dict[str, Any]) -> str:
    """The first prediction of a ``prompt_suggestions_update`` that is only text, or ""."""
    rows = update.get("suggestions")
    for row in rows if isinstance(rows, list) else []:
        blocks = row.get("prompt") if isinstance(row, dict) else None
        texts = [b.get("text") if isinstance(b, dict) else None for b in blocks or []]
        if texts and all(isinstance(t, str) for t in texts):
            text = "".join(map(str, texts)).strip()
            # A model that has no idea sometimes sends a dash or dots (seen by T3 Code).
            return text if any(c.isalnum() for c in text) else ""
    return ""


def add(path: str, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Put ``next`` (``after``, ``text``) on each thread that has nothing newer than the answer."""
    root = str(Path(path).expanduser().resolve())
    with _LOCK:
        for row in rows:
            next_note = _NEXT.get((root, row["id"]))
            if next_note and next_note.text and row["messages"][-1]["id"] == next_note.after:
                row["next"] = {"after": next_note.after, "text": next_note.text}
    return rows
