"""Review threads of a show: the director's notes and the agents' replies (COREPRODUC-888, 889).

A thread is one file, ``threads/<id>.yaml`` in the show folder, so it moves with the folder and goes
into a ``.volf``. ``load`` never reads the folder, so a thread never changes a hash, a stale flag, a
take, an approval or the cut. A message cites frames of takes: each citation has a number in its
thread (``[1]`` in the text) and at most one mark (a box, an arrow or a point) on its picture. A
citation keeps the take's asset ID, so it never moves to another picture. A number is never used
again in its thread, also after a delete: ``last_cite`` keeps the highest one (old files lack it).
A message can also have ``files`` (``vinci_olf.attachments``), which old files and readers lack.
A thread can name the ``shot`` that it is about, for a note on a shot with no picture to cite yet
(COREPRODUC-1012); an older reader sees a thread with no place.
A thread with ``start`` is the talk that started the show: its agent writes the plan
(``vinci_olf.plan``, COREPRODUC-1013). An older reader sees a normal thread.
A thread with ``entry`` is about one entry of the show's world (a character, a place, a thing, the
look ``style``) or about all of it (``world``), and a message can point at entries: ``about``
(COREPRODUC-1024). An older reader skips both fields and shows the words.
A director's message can have ``quotes``: words of an agent's message, each with the director's
comment on them (COREPRODUC-1089). An older reader skips them and shows the words.
A citation can point at a sound: ``sound`` says which one (``vinci_olf.sounds.cited``), and its
``take`` can be an audio take. Old readers see it as a moment of that take.
An agent's message can ask the director short ``questions`` with options (``ask``); its text says
the same, so old readers show it as words. A thread can be ``snoozed`` in the Studio's Activity
panel until a time or a new message (``snooze``). Both are optional; neither changes a take.
A message with ``answers`` ends the step that an earlier message of its thread offers
(``vinci_olf.steps``): the director's answer, or how its work ended. Old readers show its words.
When that step proposed threads, ``started`` has the ID of each one that the director started, in
their order, and "" for one that stayed out. A thread with ``of`` brings these parts of the show to
their end (scenes, an episode, shots; COREPRODUC-1060). Older readers skip both fields.

The daemon routes and the MCP tools run in one process, so one lock covers every writer. A file that
is hand-edited into a wrong shape is skipped with a warning: it never stops the list.
"""

from __future__ import annotations

import json
import logging
import re
import threading
import uuid
from collections.abc import Collection, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from ruamel.yaml.error import YAMLError

from vinci_olf import attachments
from vinci_olf import proposal as proposals
from vinci_olf.marks import _mark, _seconds, _words
from vinci_olf.project import EXTS, OlfError, Project, no_show, read, seconds, swap, write
from vinci_olf.sounds import cited, heard, whole_sound

log = logging.getLogger(__name__)
THREAD, MESSAGE = re.compile(r"th-[0-9a-f]{12}"), re.compile(r"m-[0-9a-f]{12}")
EPISODE = re.compile(r"(e\d{2,4})(?:/s\d|$)")  # e03, e03/s01/sh010/v1
ROLES = ("director", "agent")
STARTER = ("thread", "agent")  # the fields of started_by
EVENTS = ("done", "failed", "stopped")  # how the work of a thread ended
MAX_THREADS, MAX_MESSAGES, MAX_CITES, MAX_PARTS = 500, 200, 20, 100  # per show, thread, message
MAX_TEXT, MAX_TITLE, MAX_NAME, MAX_ID = 4000, 60, 40, 200  # characters
MAX_BYTES = 2_000_000  # a larger thread file is not written, and not read
WORLD = "world"  # the ``entry`` of a thread about all of the show's world
MAX_ABOUT = 20  # entries that one message points at
MAX_QUESTIONS, MAX_OPTIONS, MAX_QUESTION, MAX_LABEL, MAX_DETAIL = 3, 4, 300, 60, 120
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")  # never in stored words
MAX_SNOOZE = timedelta(days=30)
_LOCK = threading.Lock()


def folder(root: Path | str) -> Path:
    """The ``threads`` folder of a show. It can be missing.

    Raises:
        OlfError: ``root`` is not a show folder, or ``threads`` is a link (it could lead out of it).
    """
    try:
        top = Path(root).expanduser().resolve()
    except (OSError, RuntimeError, ValueError) as exc:  # an unknown ~user, a NUL character
        raise OlfError("not a folder: check path") from exc
    if not any((top / f"project{ext}").is_file() for ext in EXTS):
        raise no_show(top)
    here = top / "threads"
    if here.is_symlink():
        raise OlfError("threads/ in this show is a link: make it a plain folder")
    return here


def threads(
    root: Path | str, *, open_only: bool = False, p: Project | None = None, engine: Any = None
) -> list[dict[str, Any]]:
    """The threads of a show, the last one with a new message first. Reads only ``threads/``, and
    for a proposal the files that say how it stands (``proposal.add_state``).

    Args:
        root: The show folder.
        open_only: Leave out the settled threads.
        p: The loaded show: each citation then says ``gone`` (no such take now) or ``changed``
            (the take has another file than the one cited).
        engine: The runtime, whose runs say how the render of a proposed take goes.

    Returns:
        Each thread with ``waiting`` (its last message is the director's) and ``next_cite`` (the
        number that its next citation gets), and each message with ``text`` (its parts, with
        ``[n]`` for a citation). A ``proposal`` says how it stands (``proposal.add_state``). Each of
        its ``files`` has its path in the show as ``file`` ("": the show does not have it).
    """
    here = folder(root)
    files = sorted(here.glob("th-*.yaml")) if here.is_dir() else []
    if len(files) > MAX_THREADS:
        log.warning("%s: %d thread files, reading the newest %d", here, len(files), MAX_THREADS)
        files = sorted(files, key=lambda f: f.stat().st_mtime)[-MAX_THREADS:]
    rows = [row for row in map(_read, files) if row and not (open_only and row["settled_at"])]
    rows.sort(key=lambda row: row["messages"][-1]["created"], reverse=True)
    takes = p.of_kind("take") if p else None
    for row in rows:
        row["waiting"] = row["messages"][-1]["by"]["role"] == "director"
        row["next_cite"] = _top(row) + 1
        proposals.add_state(here.parent, row["messages"], engine)
        for message in row["messages"]:
            message["text"] = _text(message["parts"])
            for file in message.get("files", ()):
                at = attachments.place(here, file)
                file["file"] = f"threads/files/{at.name}" if at else ""
            for cite in message["cites"] if takes is not None else ():
                doc = takes.get(cite["take"])  # type: ignore[union-attr]
                cite["gone"] = doc is None
                cite["changed"] = doc is not None and doc.data.get("output") != cite["output"]
    return rows


def named_episodes(root: Path | str) -> set[str]:
    """The episodes that a note names, also ones that are gone: the note's own episode or shot, and
    the shots of its citations and proposals. A new episode gets no ID of these
    (``author.next_episode``)."""

    def ids(value: Any) -> Iterator[str]:
        if isinstance(value, dict):
            for key, one in value.items():
                yield from ids(one) if key not in ("parts", "title", "text") else ()
        elif isinstance(value, list | tuple):
            for one in value:
                yield from ids(one)
        elif isinstance(value, str) and (found := EPISODE.match(value)):
            yield found[1]

    here = folder(root)
    files = sorted(here.glob("th-*.yaml")) if here.is_dir() else []
    return {one for row in map(_read, files) if row for one in ids(row)}


def post(
    p: Project,
    *,
    by: dict[str, str],
    thread: str = "",
    text: Any = "",
    parts: Any = None,
    cites: list[dict[str, Any]] | tuple[()] = (),
    episode: Any = "",
    shot: Any = "",
    entry: Any = "",
    about: Any = (),
    quotes: Any = (),
    start: bool = False,
    replaces: Any = "",
    key: str = "",
    started_by: dict[str, str] | None = None,
    event: str = "",
    interim: bool = False,
    reopen: bool = True,
    proposal: dict[str, Any] | None = None,
    files: list[attachments.Checked] | tuple[()] = (),
    questions: list[dict[str, Any]] | None = None,
    answers: Any = "",
    started: list[str] | tuple[()] = (),
    title: Any = "",
    of: list[str] | tuple[()] = (),
) -> dict[str, Any]:
    """Add a message: to ``thread``, else in a new thread. A settled thread opens again, and a
    snoozed one wakes (``snooze``).

    Args:
        p: The show.
        by: ``{"role": "director" | "agent", "name": ...}``. An agent that writes from another
            thread adds ``thread``, that thread's ID ("" for an agent outside the show's threads).
        thread: A thread ID; empty starts a new thread.
        text: The words, when ``parts`` is not given.
        parts: Text and ``{"cite": k}`` (the k-th of ``cites``), in order.
        cites: Checked citations (``check_cite``, or an agent's frame); they get the thread's
            next numbers.
        episode: Where a new thread starts (for the Studio's lists; not a tie).
        shot: The shot that a new thread is about, when no citation says it: the shot has no
            picture yet.
        entry: The entry of the show's world that a new thread is about (``char/mira``, ``style``),
            or ``world``.
        about: The entries that the message points at (``check_about``).
        quotes: The words of agents that the director's message answers (``check_quotes``).
        start: A new thread is the talk that starts the show.
        replaces: A message of the same role in this thread that this one corrects (an agent
            never corrects the director's words, nor the director an agent's): it stays in the
            file with ``replaced_by`` and its numbers (a number is never used again). When the
            thread's title is still its first words, it follows the correction.
        key: The new message's ID, made by the sender. When the show already has it, nothing is
            written and the answer is that message: a send whose answer was lost can come again.
        started_by: The thread (``thread``, or "") and the agent (``agent``) that start this new
            thread. Without it, the director or an agent of an older version started it.
        event: How the work in ``by``'s thread ended: done, failed or stopped. Such a message never
            opens a settled thread again.
        interim: Agents still work for the writer, so this is not its last answer. Old files and
            readers do not know the field: the message is then a normal one.
        reopen: False for the answer of an agent's turn: when the director settled the thread while
            it worked, it stays settled (COREPRODUC-918).
        proposal: A color grade or a new take for one clip (``proposal.make``), which the director
            can accept. Optional in the file, as ``interim``.
        files: Checked files (``check_files``): they are copied into the show with the message.
        questions: Checked questions of an agent (``check_questions``); only ``ask`` gives them.
        answers: The message of this thread whose offered step (``proposal.STEPS``), or another
            proposal, this one ends.
        started: With ``answers`` of a step that proposed threads: the ID of each one, "" for one
            that the director left out.
        title: The title of a new thread; empty: its first words.
        of: The parts of the show that a new thread brings to their end (``proposal.PARTS``).

    Returns:
        ``{"thread": ..., "message": ...}``; the message has its numbered citations.

    Raises:
        OlfError: A wrong ID or field, a limit, or a thread file that does not open.
    """
    role, name = by.get("role"), _words(by.get("name"), MAX_NAME, "agent")
    sender = {"thread": by["thread"]} if role == "agent" and "thread" in by else {}
    if role not in ROLES:
        raise OlfError("by.role must be director or agent")
    if len(cites) > MAX_CITES:
        raise OlfError(f"{len(cites)} citations on one message: at most {MAX_CITES}")
    if role == "agent" and name.casefold() == "director":
        raise OlfError("agent is your own name, for example Claude: the director is the person")
    if questions and role != "agent":
        raise OlfError("only an agent asks questions in a thread")
    if quotes and role != "director":
        raise OlfError("only the director quotes: say in your own words what you answer")
    clean = _parts(parts if parts is not None else [text or ""], range(1, len(cites) + 1))
    if not _text(clean).strip():
        clean = []
        if not cites and not files and not quotes:
            raise OlfError("a message needs text, a citation or a file")
    episode, shot = _words(episode, MAX_ID, "episode"), _words(shot, MAX_ID, "shot")
    if shot and not thread and shot not in p.of_kind("shot"):
        raise OlfError(f"no shot {shot} in this show: load the show again")
    entry = _words(entry, MAX_ID, "entry")
    if entry and not thread and entry != WORLD and not has_entry(p, entry):
        raise OlfError(f"no entry {entry} in this show: load the show again")
    about, quotes = check_about(p, about), check_quotes(p.root, quotes, thread)
    replaces, answers = _words(replaces, MAX_ID, "replaces"), _words(answers, MAX_ID, "answers")
    if key and not MESSAGE.fullmatch(key):
        raise OlfError("id must be m- and 12 hex characters")
    with _LOCK:
        for row in threads(p.root) if key else ():
            if sent := _find(row, key):
                log.info("thread %s: message %s is here already", row["id"], key)
                return {"thread": row["id"], "message": sent}
        if replaces and not thread:
            thread = next((t["id"] for t in threads(p.root) if _find(t, replaces)), "")
            if not thread:
                raise OlfError(f"no message {replaces} in this show: leave out replaces")
        if thread:
            path = _path(p.root, thread)
            data = _read(path)
            if data is None:
                raise OlfError(
                    f"no thread {thread} in this show (or threads/{thread}.yaml is damaged)"
                )
        else:
            here = folder(p.root)
            if here.is_dir() and len(list(here.glob("th-*.yaml"))) >= MAX_THREADS:
                raise OlfError(f"this show has {MAX_THREADS} threads: answer in one of them")
            thread = _new("th-", lambda key: (here / f"{key}.yaml").exists())
            path, data = here / f"{thread}.yaml", {"id": thread, "title": "", "created": _now()}
            data |= {"settled_at": None, "episode": episode, "messages": []}
            data |= {"shot": shot} if shot else {}
            data |= {"entry": entry} if entry else {}
            data |= {"title": _words(title, MAX_TITLE, "title")} if title else {}
            data |= {"of": list(of)} if of else {}
            data |= {"start": True} if start else {}
            data |= {"started_by": started_by} if started_by else {}
        if event and data["settled_at"]:
            raise OlfError(f"{thread} is settled")
        old = _find(data, replaces) if replaces else None
        if replaces and (old is None or old["by"]["role"] != role or old.get("replaced_by")):
            raise OlfError(
                f"no {role} message {replaces} in {thread} to correct: leave out replaces"
            )
        if answers and not (_find(data, answers) or {}).get("proposal"):
            raise OlfError(f"{thread} has no step {answers}: load the show again")
        if len(data["messages"]) >= MAX_MESSAGES:
            raise OlfError(f"{thread} has {MAX_MESSAGES} messages: start a new thread")
        first = _top(data) + 1
        numbered = [{"n": n} | cite for n, cite in enumerate(cites, first)]
        key = key or _new("m-", lambda new: _find(data, new) is not None)
        message: dict[str, Any] = {"id": key}
        message |= {"by": {"role": role, "name": name} | sender, "created": _now(), "hidden": False}
        message |= {"event": event} if event else {}
        message |= {"interim": True} if interim else {}
        message |= {"proposal": proposal} if proposal else {}
        rows = sorted((row for row, _ in files), key=lambda row: row["type"] == attachments.TEXT)
        message |= {"files": rows} if rows else {}  # texts last, as ``_loaded`` gives them
        message |= {"questions": questions} if questions else {}
        message |= {"answers": answers} if answers else {}
        message |= {"started": list(started)} if started else {}
        message |= {"about": about} if about else {}
        message |= {"quotes": quotes} if quotes else {}
        message |= {"parts": [_renumber(part, first) for part in clean], "cites": numbered}
        data["messages"].append(message)
        data["last_cite"] = first - 1 + len(numbered)
        if reopen:
            data["settled_at"] = None  # a new message opens a settled thread again
        if data.pop("snoozed", None):  # news: the row comes back in Activity
            log.info("thread %s: woke from its snooze for a new message", thread)
        data["title"] = data["title"] or _title(message)
        if old is not None:
            old["replaced_by"] = message["id"]
            _retitle(data, old)
        try:
            attachments.save(path.parent, list(files))
            _save(path, data)
        except OlfError:
            attachments.sweep(path.parent, message.get("files", ()))  # the note is not there
            raise
    log.info(
        "thread %s: message %s by %s %s, %d citations, %d files%s%s",
        thread,
        message["id"],
        role,
        name or "-",
        len(numbered),
        len(files),
        f", replaces {replaces}" if replaces else "",
        ", interim" if interim else "",
    )
    return {"thread": thread, "message": message | {"text": _text(message["parts"])}}


def is_start(root: Path | str, thread: str) -> bool:
    """True when this thread is the talk that started the show."""
    data = _read(_path(root, thread)) if THREAD.fullmatch(thread) else None
    return bool(data and data.get("start"))


def about_show(row: dict[str, Any]) -> bool:
    """True when the director started this thread about the whole show (COREPRODUC-1021): it has no
    shot, no episode, no entry and no parts, and its first note cites nothing. Older versions always
    gave a thread of the director an episode."""
    if any(row.get(key) for key in ("start", "started_by", "shot", "episode", "entry", "of")):
        return False
    first = row["messages"][0]
    return first["by"]["role"] == "director" and not first["cites"]


def brings(row: dict[str, Any]) -> list[str] | None:
    """The parts of the show that a thread brings to their end, step by step: ``[]`` is the whole
    show. None: it is about something else (a frame, an entry, the task of an agent)."""
    if row.get("start") or about_show(row):
        return []
    return row.get("of") or ([row["shot"]] if row.get("shot") else None)


def settle(root: Path | str, thread: str, settled: bool) -> dict[str, Any]:
    """Settle a thread (the director is done with it), or open it again. Changes no take.

    Raises:
        OlfError: No such thread.
    """
    return _change(root, thread, lambda data: data.update(settled_at=_now() if settled else None))


def ask(
    p: Project, *, by: dict[str, str], thread: str, questions: Any, reopen: bool = True
) -> dict[str, Any]:
    """Ask the director one to three short questions in a thread, each with two to four options
    (``vinci.olf_ask``). The director picks an option, types words, or both; the answer is a
    director's message, so it starts the agent's next turn. A question never approves a take,
    confirms a price or starts a render.

    Args:
        p: The show.
        by: The agent, as ``post`` takes it.
        thread: The thread to ask in.
        questions: ``[{"question": ..., "options": [{"label": ..., "detail": ...}]}]``.
        reopen: As ``post``.

    Returns:
        ``post``'s answer.

    Raises:
        OlfError: No thread, or a question or option that is empty, too long or too many.
    """
    if not thread:
        raise OlfError("give thread: a question goes in a thread (vinci.olf_threads lists them)")
    asked = check_questions(questions)
    text = "\n\n".join(
        one["question"]
        + "".join(
            f"\n- {o['label']}" + (f": {o['detail']}" if o["detail"] else "")
            for o in one["options"]
        )
        for one in asked
    )
    log.info("thread %s: %s asks %d questions", thread, by.get("name") or "-", len(asked))
    return post(p, by=by, thread=thread, text=text, reopen=reopen, questions=asked)


def check_questions(questions: Any) -> list[dict[str, Any]]:
    """The questions of ``ask`` in the shape of the file: words trimmed, ``detail`` always there.

    Raises:
        OlfError: What is wrong, with what to change.
    """
    if not isinstance(questions, list) or not 1 <= len(questions) <= MAX_QUESTIONS:
        raise OlfError(f"questions: give 1 to {MAX_QUESTIONS} questions")

    def words_of(value: Any, most: int, name: str) -> str:
        return _words(CONTROL.sub("", str(value or "")), most, name)

    out = []
    for n, one in enumerate(questions, 1):
        options = one.get("options") if isinstance(one, dict) else None
        if not isinstance(options, list) or not 2 <= len(options) <= MAX_OPTIONS:
            raise OlfError(f"question {n}: give 2 to {MAX_OPTIONS} options")
        words = words_of(one.get("question"), MAX_QUESTION, f"question {n}")
        if not words:
            raise OlfError(f"question {n}: the question is empty")
        rows = []
        for k, option in enumerate(options, 1):
            got = option if isinstance(option, dict) else {}
            label = words_of(got.get("label"), MAX_LABEL, f"question {n}, option {k}: label")
            if not label:
                raise OlfError(f"question {n}, option {k}: the label is empty")
            detail = words_of(got.get("detail"), MAX_DETAIL, f"question {n}, option {k}: detail")
            rows.append({"label": label, "detail": detail})
        if len({row["label"].casefold() for row in rows}) < len(rows):
            raise OlfError(f"question {n}: two options have the same label")
        out.append({"question": words, "options": rows})
    return out


def snooze(root: Path | str, thread: str, snoozed: bool, until: Any = None) -> dict[str, Any]:
    """Snooze a thread in the Studio's Activity panel, or wake it (COREPRODUC-913). Changes no take.

    A new message wakes it (``post``), and so does the end of ``until``.

    Args:
        root: The show folder.
        thread: The thread.
        snoozed: True snoozes, False wakes.
        until: An ISO time with its zone, at most 30 days away; None: until a new message.

    Raises:
        OlfError: No such thread, or ``until`` is not a time in the next 30 days.
    """
    end = None
    if snoozed and until is not None:
        try:
            at = datetime.fromisoformat(str(until))
        except ValueError as exc:
            raise OlfError("until must be an ISO time, for example 2026-12-24T09:00:00Z") from exc
        if at.tzinfo is None:
            raise OlfError("until needs its time zone, for example Z")
        if not timedelta(0) < at - datetime.now(UTC) <= MAX_SNOOZE:
            raise OlfError("until must be in the next 30 days")
        end = at.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")

    def apply(data: dict[str, Any]) -> None:
        if snoozed:
            data["snoozed"] = {"at": _now(), "until": end}
        else:
            data.pop("snoozed", None)

    data = _change(root, thread, apply)
    log.info(
        "thread %s: %s", thread, f"snoozed until {end or 'a new message'}" if snoozed else "woke"
    )
    return data


def hide(root: Path | str, thread: str, message: str, hidden: bool) -> dict[str, Any]:
    """Hide or show the marks of one message. The words stay.

    Raises:
        OlfError: No such thread or message.
    """

    def apply(data: dict[str, Any]) -> None:
        row = _find(data, message) if isinstance(message, str) else None
        if row is None:
            raise OlfError(f"no message {_words(message, MAX_ID, 'message')} in {thread}")
        row["hidden"] = bool(hidden)

    return _change(root, thread, apply)


def rename(root: Path | str, thread: str, title: Any) -> dict[str, Any]:
    """Give a thread the director's title (one line, at most 60 characters); empty: its first words.

    Raises:
        OlfError: No such thread, or a title that is too long.
    """
    words = _words(title, MAX_TITLE, "title")
    data = _change(root, thread, lambda data: data.update(title=words or _title(_head(data))))
    log.info("thread %s: renamed (%d characters)", thread, len(data["title"]))
    return data


def delete(
    root: Path | str, thread: str, message: Any = "", last: Any = ""
) -> dict[str, Any] | None:
    """Delete a director's message for good, with the older versions that it replaced; with no
    ``message``, the whole thread with every answer. A thread with no message left goes too, and
    so does each attached file that no other message has.

    Args:
        root: The show folder.
        thread: The thread.
        message: The message, or "" for the whole thread.
        last: The newest message that the person saw: a newer one is not deleted unseen.

    Returns:
        The thread, or None when its file is gone.

    Raises:
        OlfError: No such thread, no director message ``message`` in it (an agent's answer goes
            only with its thread), or a message came after ``last``.
    """
    with _LOCK:
        path = _path(root, thread)
        data = _read(path)
        if data is None:
            raise OlfError(f"no thread {thread} in this show (or threads/{thread}.yaml is damaged)")
        row = _find(data, message) if message and isinstance(message, str) else None
        if message and (row is None or row["by"]["role"] != "director"):
            raise OlfError(f"no director message {_words(message, MAX_ID, 'message')} in {thread}")
        if last and data["messages"][-1]["id"] != last:
            raise OlfError("A new message came in this note. Read it, then delete again.")
        gone = {message}
        while more := {r["id"] for r in data["messages"] if r.get("replaced_by") in gone} - gone:
            gone |= more  # the older versions, each replaced by the next
        data["last_cite"] = _top(data)  # its numbers are never used again
        old = [r for r in data["messages"] if not row or r["id"] in gone]
        files = [file for r in old for file in r.get("files", ())]
        data["messages"] = [r for r in data["messages"] if row and r["id"] not in gone]
        if data["messages"]:
            _retitle(data, row)
            _save(path, data)
        else:
            path.unlink(missing_ok=True)
        attachments.sweep(path.parent, files)
    left = bool(data["messages"])
    log.info(
        "thread %s: deleted %s", thread, f"{len(gone)} versions of {message}" if left else "it"
    )
    return data if left else None


def has_entry(p: Project, entry: str) -> bool:
    """True for a character, a place, a thing or the look of this show, also for one whose file
    Vinci cannot read: a note can ask for its repair."""
    if entry == "style":
        return any((p.root / "bible").glob("style.*"))
    if p.kind(entry) not in ("character", "location", "prop"):
        return False
    prefix, _, slug = entry.rpartition(":")[2].partition("/")
    return entry in p.docs or (p.root / "bible" / proposals.FOLDERS[prefix] / slug).is_dir()


def check_about(p: Project, about: Any) -> list[dict[str, str]]:
    """Check the entries that a message points at: ``{"entry": "char/mira", "part": "from the
    side"}`` each. ``part`` says which side, words or voice of it, in the director's words, or "".

    Raises:
        OlfError: Not such a list, too many, or no such entry in the show.
    """
    if not isinstance(about, list | tuple) or len(about) > MAX_ABOUT:
        raise OlfError(f"about must be a list of at most {MAX_ABOUT} entries")
    out = []
    for one in about:
        row = one if isinstance(one, dict) else {}
        entry = _words(row.get("entry"), MAX_ID, "about.entry")
        if not has_entry(p, entry):
            raise OlfError(f"no entry {entry or '-'} in this show: load the show again")
        out.append({"entry": entry, "part": _words(row.get("part", ""), MAX_ID, "about.part")})
    return out


def check_quotes(root: Path | str, quotes: Any, thread: str = "") -> list[dict[str, Any]]:
    """Check the words that a note of the director quotes: ``{"message": "m-...", "text": "the
    words", "at": 120, "comment": "Yes"}`` each. ``at`` is where they start in the message as the
    Studio shows it, for words that it has more than once. ``comment`` can be "".

    Returns:
        Each quote with ``by``, the name of the agent that wrote the words ("" when that message is
        gone: the quote keeps its words), and ``thread`` when they are from another one.

    Raises:
        OlfError: Not such a list, too many, too long, or words of the director.
    """
    if not isinstance(quotes, list | tuple) or len(quotes) > MAX_CITES:
        raise OlfError(f"quotes must be a list of at most {MAX_CITES} quotes")
    rows = threads(root) if quotes else []
    said = {row["id"]: (one["id"], row["by"]) for one in rows for row in one["messages"]}
    out = []
    for one in quotes:
        row = one if isinstance(one, dict) else {}
        message, at = row.get("message"), row.get("at", 0)
        if not isinstance(message, str) or not MESSAGE.fullmatch(message):
            raise OlfError("quotes.message must be the ID of the message with these words")
        if type(at) is not int or at < 0:
            raise OlfError("quotes.at must be a place in the message: 0 or more")
        words, comment = (_lines(row.get(key, ""), f"quotes.{key}") for key in ("text", "comment"))
        if not words:
            raise OlfError("quotes.text must have the quoted words")
        where, by = said.get(message, (thread, {"role": "agent", "name": ""}))
        if by["role"] != "agent":
            raise OlfError("a note quotes the words of an agent, not of the director")
        quote = {"message": message, "by": by["name"], "text": words, "at": at, "comment": comment}
        out.append(quote | ({"thread": where} if where != thread else {}))
    return out


def _lines(value: Any, name: str) -> str:
    """Words that can have line breaks, without the spaces around them."""
    words = _text(_parts([value], ())).strip() if isinstance(value, str) else None
    if words is None or len(words) > MAX_TEXT:
        raise OlfError(f"{name} must be text of at most {MAX_TEXT} characters")
    return words


def check_cite(p: Project, cite: Any, n: int) -> dict[str, Any]:
    """Check a citation that the Studio sends, without opening the media.

    A hosted show holds empty files in place of its media, so only the take file counts: the take
    has a picture, the cited file is still its file, and the time is inside its length.

    Args:
        p: The show.
        cite: ``take`` (an ID), ``time`` and ``until`` (seconds in the take's file: the frame on
            screen and the start of the next one), and optional ``output``, ``end``, ``size``
            (the picture's pixels), ``cut`` (``episode``, ``clip``, ``time``), ``mark``, and
            ``sound`` (``kind`` and ``line``) for a sound in place of the picture.
        n: The citation's place in its message, for the error text.

    Returns:
        The citation as the thread file keeps it (without its number).

    Raises:
        OlfError: What is wrong, with what to change.
    """
    if not isinstance(cite, dict):
        raise OlfError(f"citation {n}: give take and time")
    take = _words(cite.get("take"), MAX_ID, "take")
    doc = p.of_kind("take").get(take)
    if doc is None:
        raise OlfError(f"citation {n}: no such take: {take or '(empty)'} (give e01/s01/sh010/v2)")
    kind, output = doc.data.get("kind"), str(doc.data.get("output") or "")
    sound = cite.get("sound") is not None
    if (kind not in ("keyframe", "video") and not sound) or not output:
        raise OlfError(f"citation {n}: {take} has no picture to cite")
    if cite.get("output") not in (None, "", output):
        raise OlfError(f"citation {n}: {take} has another file now: load the show again")
    out: dict[str, Any] = {"shot": take.rsplit("/", 1)[0], "take": take, "output": output}
    if kind == "keyframe":  # one picture for the whole clip
        out |= {"kind": kind, "time": 0.0, "end": None, "until": 0.001, "duration": None}
    else:
        length = seconds(doc.data.get("duration")) or None
        top = (length or float("inf")) + 0.05
        time = _seconds(cite.get("time", 0), "time")
        end = None if cite.get("end") is None else _seconds(cite["end"], "end")
        until = _seconds(cite.get("until", time + 1 / 24), "until")
        if time > top or (end is not None and not time < end <= top):
            raise OlfError(f"citation {n}: the time is not inside {take} ({length or 0:.2f} s)")
        if not time < until <= top + 1:
            raise OlfError(f"citation {n}: until must be after time (the start of the next frame)")
        # A sound is kept as a moment of a video, so a reader that is older than sounds can read it.
        out |= {"kind": "video", "time": time, "end": end, "until": until, "duration": length}
    size = cite.get("size")
    if size is not None:
        pixels = [round(_seconds(v, "size")) for v in size] if isinstance(size, list) else []
        if len(pixels) != 2 or min(pixels) < 1:
            raise OlfError(f"citation {n}: size is the picture's [width, height] in pixels")
        out["size"] = pixels
    if cite.get("cut") is not None:
        out["cut"] = _cut(cite["cut"], n)
    if sound:
        if cite.get("mark") is not None:
            raise OlfError(f"citation {n}: a sound has no mark on the picture")
        try:
            out |= cited(p, take, cite["sound"], out)
        except OlfError as exc:
            raise OlfError(f"citation {n}: {exc}") from exc
    if cite.get("mark") is not None:
        out["mark"] = _mark(cite["mark"], n, label=False)
    return out


def check_cites(p: Project, cites: list[Any], replaces: str = "") -> list[dict[str, Any]]:
    """Check the citations of a message (``check_cite``). A correction keeps a citation of the
    message that it ``replaces`` as it is, also when its take has another file now or is gone."""

    def given(cite: dict[str, Any]) -> dict[str, Any]:
        skip = ("n", "shot", "duration", "gone", "changed")  # what the engine adds itself
        return {k: v for k, v in cite.items() if k not in skip and v is not None}

    rows = threads(p.root) if replaces else []
    old = [cite for row in rows for cite in (_find(row, replaces) or {"cites": []})["cites"]]
    done = []
    for n, cite in enumerate(cites, 1):
        kept = next((c for c in old if isinstance(cite, dict) and given(c) == given(cite)), None)
        done.append({k: v for k, v in kept.items() if k != "n"} if kept else check_cite(p, cite, n))
    return done


def check_files(
    p: Project, files: list[Any], find: attachments.Find, replaces: str = ""
) -> list[attachments.Checked]:
    """Check the files of a message (``attachments.check``). A correction keeps a file of the
    message that it ``replaces`` as it is, also when its upload is gone."""
    rows = threads(p.root) if files and replaces else []
    old = [file for row in rows for file in (_find(row, replaces) or {}).get("files", ())]
    kept = {file["id"]: {k: v for k, v in file.items() if k != "file"} for file in old}
    return attachments.check(files, kept, find)


def _cut(value: Any, n: int) -> dict[str, Any]:
    """Where in a cut the director saw the frame: for display only, the anchor is the take."""
    clip = value.get("clip") if isinstance(value, dict) else None
    if not isinstance(clip, int) or isinstance(clip, bool) or clip < 0:
        raise OlfError(f"citation {n}: cut needs episode, clip (its index from 0) and time")
    episode = _words(value.get("episode"), MAX_ID, "cut.episode")
    return {"episode": episode, "clip": clip, "time": _seconds(value.get("time"), "cut.time")}


def _change(root: Path | str, thread: str, apply: Any) -> dict[str, Any]:
    """Read one thread, change it with ``apply`` and write it, under the lock."""
    with _LOCK:
        path = _path(root, thread)
        data = _read(path)
        if data is None:
            raise OlfError(f"no thread {thread} in this show (or threads/{thread}.yaml is damaged)")
        apply(data)
        _save(path, data)
    log.info("thread %s: changed, settled_at=%s", thread, data["settled_at"])
    return data


def _path(root: Path | str, thread: Any) -> Path:
    """The file of a thread. The ID is checked before it is part of a path (no ``..``)."""
    if not isinstance(thread, str) or not THREAD.fullmatch(thread):
        raise OlfError(
            "not a thread ID: IDs look like th-3f9a1c2b7d10 (vinci.olf_threads lists them)"
        )
    return folder(root) / f"{thread}.yaml"


def _read(path: Path) -> dict[str, Any] | None:
    """One thread file, or None (with a warning) when it is missing, a link, too big or damaged."""
    try:
        if path.is_symlink():
            log.warning("skipped %s: a link (it could lead out of the show)", path)
            return None
        if not path.is_file():
            return None
        if path.stat().st_size > MAX_BYTES:
            log.warning("skipped %s: larger than %d bytes", path, MAX_BYTES)
            return None
        data = _loaded(_renamed(read(path), "offer", "proposal"))
    except Exception as exc:  # noqa: BLE001 - a hand-edited file must not stop the list
        log.warning("skipped %s: it does not read (%s)", path, type(exc).__name__)
        return None
    if not _whole(data, path.stem):
        log.warning("skipped %s: a field is missing or of the wrong type", path)
        return None
    return data


def _whole(data: Any, stem: str) -> bool:
    """True when a thread has every field that the tools and the Studio read, in its type."""
    try:
        json.dumps(data, ensure_ascii=False, allow_nan=False).encode()  # no NaN, no half an emoji
        messages = data["messages"]
        return bool(
            data["id"] == stem
            and THREAD.fullmatch(stem)
            and all(isinstance(data[key], str) for key in ("title", "created"))
            and isinstance(data["settled_at"], str | None)
            and all(isinstance(data.get(key, ""), str) for key in ("episode", "shot", "entry"))
            and isinstance(data.get("start", False), bool)
            and all(proposals.part(one) for one in data.get("of", []))
            and type(data.get("last_cite", 0)) is int  # not True, which Python counts as 1
            and all(isinstance(data.get("started_by", {}).get(k, ""), str) for k in STARTER)
            and _whole_snooze(data.get("snoozed", {"at": "", "until": None}))
            and isinstance(messages, list)
            and 0 < len(messages) <= MAX_MESSAGES
            and all(_whole_message(row) for row in messages)
            # A correction comes after its note, so following replaced_by always ends.
            and not any(
                row.get("replaced_by") == other["id"]
                for n, row in enumerate(messages)
                for other in messages[: n + 1]
            )
        )
    except (KeyError, TypeError, ValueError, AttributeError, RecursionError, OlfError):
        return False


def _whole_message(row: dict[str, Any]) -> bool:
    cites, files = row["cites"], row.get("files", [])
    return bool(
        MESSAGE.fullmatch(row["id"])
        and row["by"]["role"] in ROLES
        and isinstance(row["by"]["name"], str)
        and re.fullmatch(rf"({THREAD.pattern})?", row["by"].get("thread", ""))  # it is in prompts
        and row.get("event", "done") in EVENTS
        and isinstance(row.get("interim", False), bool)
        and ("proposal" not in row or proposals.whole(row["proposal"]))
        and ("proposal" not in row or row["by"]["role"] == "agent")
        and ("questions" not in row or row["by"]["role"] == "agent")
        and ("questions" not in row or check_questions(row["questions"]) == row["questions"])
        and isinstance(row["created"], str)
        and isinstance(row["hidden"], bool)
        and isinstance(row.get("replaced_by", ""), str)
        and isinstance(row.get("answers", ""), str)
        and all(one == "" or THREAD.fullmatch(one) for one in row.get("started", []))
        and _parts(row["parts"], [cite["n"] for cite in cites]) == row["parts"]
        and isinstance(cites, list)
        and len(cites) <= MAX_CITES
        and all(_whole_cite(cite) for cite in cites)
        and all(
            isinstance(one[key], str) for one in row.get("about", []) for key in ("entry", "part")
        )
        and ("quotes" not in row or row["by"]["role"] == "director")
        and all(_whole_quote(one) for one in row.get("quotes", []))
        and isinstance(files, list)
        and len(files) <= attachments.MAX_FILES
        and all(attachments.whole(file) for file in files)
    )


def _whole_quote(quote: dict[str, Any]) -> bool:
    return bool(
        MESSAGE.fullmatch(quote["message"])
        and re.fullmatch(rf"({THREAD.pattern})?", quote.get("thread", ""))  # it is in prompts
        and all(isinstance(quote[key], str) for key in ("by", "text", "comment"))
        and type(quote["at"]) is int
    )


def _whole_snooze(value: Any) -> bool:
    return value is None or (
        isinstance(value, dict)
        and isinstance(value.get("at"), str)
        and isinstance(value.get("until"), str | None)
    )


def _whole_cite(cite: dict[str, Any]) -> bool:
    n, size = cite["n"], cite.get("size", [1, 1])
    return bool(
        isinstance(n, int)
        and n > 0
        and all(isinstance(cite[key], str) for key in ("shot", "take", "output"))
        and cite["kind"] in ("keyframe", "video")
        and _seconds(cite["time"], "time") < _seconds(cite["until"], "until")
        and (cite["end"] is None or _seconds(cite["end"], "end") >= 0)
        and (cite["duration"] is None or _seconds(cite["duration"], "duration") > 0)
        and len(size) == 2
        and min(size) + 0.0 > 0
        and (cite.get("mark") is None or _mark(cite["mark"], n, label=False))
        and ("sound" not in cite or whole_sound(cite["sound"]))
    )


def _parts(parts: Any, places: Collection[int]) -> list[Any]:
    """Check a message's parts: text, and ``{"cite": k}`` with k one of ``places``."""
    if not isinstance(parts, list) or len(parts) > MAX_PARTS:
        raise OlfError(f"parts must be a list of at most {MAX_PARTS} items")
    out: list[Any] = []
    for part in parts:
        if isinstance(part, str):
            # Line breaks stay; other control characters and half an emoji do not.
            words = CONTROL.sub("", part.replace("\r\n", "\n"))
            words = words.encode("utf-8", "replace").decode()
            if words:  # a space between two citations stays
                out.append(words)
        elif (
            isinstance(part, dict)
            and list(part) == ["cite"]
            and type(part["cite"]) is int  # not True, which Python counts as 1
            and part["cite"] in places
        ):
            out.append({"cite": part["cite"]})
        else:
            raise OlfError(
                "each part is text or {cite: k}, k the place of a citation of this message"
            )
    if len(_text(out)) > MAX_TEXT:
        raise OlfError(f"the message is {len(_text(out))} characters long: at most {MAX_TEXT}")
    return out


def _renumber(part: Any, first: int) -> Any:
    """A part with the thread's number in place of the citation's place in its message."""
    return part if isinstance(part, str) else {"cite": part["cite"] + first - 1}


def _text(parts: list[Any]) -> str:
    return "".join(part if isinstance(part, str) else f"[{part['cite']}]" for part in parts)


def _title(message: dict[str, Any]) -> str:
    """A thread's title: its first words, else the first mark's label, else its shot."""
    words = " ".join(_text(message["parts"]).split())
    label = next((c["mark"]["label"] for c in message["cites"] if c.get("mark")), "")
    label = label or next((heard(c) for c in message["cites"] if "sound" in c), "")
    shot = message["cites"][0]["shot"] if message["cites"] else ""
    title = words or label or (f"Note on {shot}" if shot else "Note")
    return title if len(title) <= MAX_TITLE else title[: MAX_TITLE - 1].rstrip() + "…"


def _top(data: dict[str, Any]) -> int:
    """The highest citation number that the thread ever gave (``last_cite``, or its messages)."""
    numbers: list[int] = [c["n"] for m in data["messages"] for c in m["cites"]]
    return max([int(data.get("last_cite", 0)), *numbers])


def _head(data: dict[str, Any]) -> dict[str, Any]:
    """The first message of a thread as it reads now: its last correction."""
    row: dict[str, Any] = data["messages"][0]
    while row.get("replaced_by") and (newer := _find(data, row["replaced_by"])):
        row = newer
    return row


def _retitle(data: dict[str, Any], old: dict[str, Any] | None) -> None:
    """A title that is still the first words of ``old`` (corrected, deleted) follows the thread."""
    if old is not None and data["title"] == _title(old):
        data["title"] = _title(_head(data))


def _renamed(data: dict[str, Any], old: str, new: str) -> dict[str, Any]:
    """A thread with the field ``old`` of its messages as ``new``, for each proposal that version
    0.5.1 does not know (``proposal.newer``). Its file has them in ``offer``: that version skips a
    field with another name, but it skips the whole thread for a ``proposal`` of another shape."""
    rows = [
        {new if key == old else key: value for key, value in row.items()}
        if old in row and proposals.newer(row[old])
        else row
        for row in data["messages"]
    ]
    return data | {"messages": rows}


def _stored(data: dict[str, Any]) -> dict[str, Any]:
    """A thread as its file has it: the text files of a message are in ``texts``. An app older than
    them skips a field that it does not know, but it skips the whole thread for a file of another
    type."""

    def split(row: dict[str, Any]) -> dict[str, Any]:
        files = row.get("files", [])
        texts = [file for file in files if file["type"] == attachments.TEXT]
        if not texts:
            return row
        rest = [file for file in files if file["type"] != attachments.TEXT]
        kept = {k: v for k, v in row.items() if k != "files"}
        return kept | ({"files": rest} if rest else {}) | {"texts": texts}

    return data | {"messages": [split(row) for row in data["messages"]]}


def _loaded(data: dict[str, Any]) -> dict[str, Any]:
    """A thread as the tools read it: the other way of ``_stored``."""
    rows = [
        {k: v for k, v in row.items() if k != "texts"}
        | {"files": [*row.get("files", []), *row["texts"]]}
        if "texts" in row
        else row
        for row in data["messages"]
    ]
    return data | {"messages": rows}


def _find(data: dict[str, Any], message: str) -> dict[str, Any] | None:
    return next((row for row in data["messages"] if row["id"] == message), None)


def _new(prefix: str, used: Any) -> str:
    """A new ID that ``used`` does not know (12 hex characters)."""
    while used(key := prefix + uuid.uuid4().hex[:12]):
        pass
    return key


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _save(path: Path, data: dict[str, Any]) -> None:
    """Write a thread beside its file, read it back, and only then swap it in.

    A file that ``_read`` would skip takes the whole thread out of the list, so it never gets here.

    Raises:
        OlfError: The file is a link, too large, not writable, or does not read back the same.
    """
    if path.is_symlink():
        raise OlfError(f"threads/{path.name} is a link: make it a plain file")
    draft = path.with_name(f".{path.name}.draft")
    try:
        kept = _stored(_renamed(data, "proposal", "offer"))
        write(kept, draft, compact=True)
        if draft.stat().st_size > MAX_BYTES:
            raise OlfError(f"{path.stem} is full ({MAX_BYTES // 1_000_000} MB): start a new thread")
        if not _whole(data, path.stem) or read(draft) != kept:
            raise ValueError("it does not read back the same")
        swap(draft, path)
    except OlfError:
        raise
    except (OSError, ValueError, YAMLError) as exc:  # the log has no words of a message
        log.warning("cannot write %s: %s", path, type(exc).__name__)
        raise OlfError("cannot save the thread: check the show folder") from exc
    finally:
        draft.unlink(missing_ok=True)
