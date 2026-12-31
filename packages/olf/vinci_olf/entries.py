"""What an agent and the director do with one entry of a show's world, a character, a place, a thing
or the look, that costs nothing (COREPRODUC-1024).

``work`` is the agent's half (``vinci.olf_world``): something new in words, other words that make no
take old, a picture of a note as the picture of an entry, a lost picture or a broken file, and an
entry that nobody uses. A change of a look that takes show is ``vinci_olf.recast``.

``offer_picture`` and ``use_picture`` are for a picture that the director gave: it takes the place
of the old one only when the director says so (``POST /olf/world/picture``), and the old one stays
in the show, so ``undo`` gives it back.

``restore`` puts a lost picture back when this computer has the same bytes.
"""

from __future__ import annotations

import codecs
import filecmp
import hashlib
import json
import logging
import re
from collections import Counter
from collections.abc import Collection, Iterator
from dataclasses import replace
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from vinci_olf.author import add_character, add_entry, decode_image, set_entry
from vinci_olf.cast import has_given, main_picture, point_at, set_sheet, wants
from vinci_olf.marks import MAX_NAME, MAX_TEXT, _words
from vinci_olf.plan import STAYS, attached, drop_entry
from vinci_olf.project import ASSET_REF, OlfError, Project, load, read, swapped
from vinci_olf.proposal import entry_says, picture_state
from vinci_olf.recast import (
    _affected,
    _checked,
    _conflict,
    _fields,
    _no_new_error,
    _unresolved,
    _views,
    _with,
    write_words,
)
from vinci_olf.render import _RECORDING
from vinci_olf.retake import offer_of
from vinci_olf.threads import post, threads
from vinci_olf.validate import NO_PICTURE, validate
from vinci_olf.world import KINDS, broken, entry_name, media_of, only_heard, uses

log = logging.getLogger(__name__)
DO = ("add", "words", "picture", "find", "forget", "file", "remove")
STILLS = ("image/png", "image/jpeg", "image/webp")
WORD = re.compile(r"[^\s\"'\[\]{}:,#|>&*!%@`\\-]+")  # in a file of an entry
_LOOKED: dict[Path, frozenset[str]] = {}  # the lost pictures of a show that ``restore`` looked for


def work(
    p: Project,
    *,
    engine: Any,
    do: Any = "",
    entry: Any = "",
    kind: Any = "",
    name: Any = "",
    changes: Any = None,
    file: Any = "",
    source: Any = None,
    text: Any = "",
    thread: Any = "",
    agent: Any = "",
    reopen: bool = True,
) -> dict[str, Any]:
    """See the world of a show, or do one thing with an entry of it. Nothing here costs money.

    Args:
        p: The show.
        engine: The runtime: a lost picture can be in its store.
        do: One of ``DO``; "" only looks.
        entry: The entry (``char/mira``, ``style``); not for ``add``.
        kind: With ``add``: character, location or prop.
        name: With ``add`` its name; with ``words`` a new one.
        changes: The words by field, as for ``recast.try_entry``. ``add`` needs ``description``.
        file: With ``picture``: the ID of a picture that the director attached to a note.
        source: With ``file``: the whole new text of the entry's file; None reads it.
        text: What ``add`` and ``picture`` say to the director in ``thread``. Also ``file``, which
            needs it when the new text has other words (``_file``).
        thread: The thread of the director's note.
        agent: The agent's name, as the Studio shows it.
        reopen: See ``threads.post``.

    Returns:
        ``entries`` (``_rows``) with nothing to do. Else ``entry`` and what happened.

    Raises:
        OlfError: Wrong words, or something that this cannot do, with the way that can. Nothing is
            written then.
    """
    do = _words(do, 20, "do")
    if not do:
        return {"entries": _rows(p)}
    if do not in DO:
        raise OlfError(f"do must be one of {', '.join(DO)}; leave it out to see the entries")
    says: dict[str, Any] = {"text": str(text or "").strip(), "reopen": reopen}
    says["agent"] = _words(agent, MAX_NAME, "agent") or "Agent"
    says["thread"] = _words(thread, MAX_TEXT, "thread")
    if do == "add":
        return _add(p, _words(kind, 20, "kind"), name, changes, says)
    entry = _words(entry, MAX_TEXT, "entry")
    if do == "file":
        return _file(p, entry, source, says)
    if entry not in p.docs or p.kind(entry) not in (*KINDS, "style"):
        every = ", ".join(sorted(key for key in p.docs if p.kind(key) in KINDS))
        raise OlfError(f"give entry, one of: {every}")
    if do == "words":
        return _say(p, entry, name, changes)
    if do == "picture":
        return offer_picture(p, entry, file, **says)
    if do in ("find", "forget"):
        return _find(p, entry, engine, forget=do == "forget")
    from vinci_olf.steps import erase, part_of  # it imports this module

    if not says["text"] or not says["thread"]:
        raise OlfError("give thread, and text for the director: only the director's press deletes")
    said = {key: says[key] for key in ("text", "thread", "reopen")}
    sent = erase(p, what=[part_of(p, entry)], by={"role": "agent", "name": says["agent"]}, **said)
    now = "The director sees what goes, and one button that deletes it. End your turn now."
    return {"entry": entry, "message": sent["message"]["id"], "next": now}


def _rows(p: Project) -> list[dict[str, Any]]:
    """Each entry for an agent: its words, its picture, how many shots name it and what is wrong."""
    used: dict[str, int] = {}
    for shot in p.of_kind("shot"):
        for one in uses(p, shot):
            used[one] = used.get(one, 0) + 1
    rows, voices = [], only_heard(p)
    for key in sorted(key for key in p.docs if p.kind(key) in KINDS):
        data = p.docs[key].data
        lost = [row["file"] for row in media_of(p, key) if row["lost"]]
        picture = "lost" if lost else "none" if wants(p, key) == "new" else "yes"
        row: dict[str, Any] = {"entry": key, "kind": p.kind(key), "name": entry_name(p, key)}
        row |= {
            "picture": picture,
            "description": data.get("description"),
            "shots": used.get(key, 0),
        }
        row |= {"only_heard": True} if key in voices else {}  # it needs no picture
        rows.append(row | ({"lost": lost} if lost else {}))
    return rows + [{"entry": one["entry"], "broken": one["why"]} for one in broken(p, validate(p))]


def _add(p: Project, kind: str, name: Any, changes: Any, says: dict[str, Any]) -> dict[str, Any]:
    """Something new, in words only: it is in no shot, and the director draws it for a price."""
    if kind not in KINDS:
        raise OlfError(f"kind must be one of {', '.join(KINDS)}")
    words = changes.get("description") if isinstance(changes, dict) else None
    if not isinstance(changes, dict) or set(changes) != {"description"}:
        raise OlfError("something new needs name, and changes with only its description")
    words = _words(words, MAX_TEXT, "description")
    name = _words(name, 80, "name")
    if not words or not name:
        raise OlfError("something new needs a name and a description that a person can draw")
    if not says["thread"] or not says["text"]:
        raise OlfError("give thread, and text that says who or what it is")
    if says["thread"] not in {row["id"] for row in threads(p.root)}:
        raise OlfError(f"no thread {says['thread']} in this show")
    same = [key for key in p.of_kind(kind) if entry_name(p, key).casefold() == name.casefold()]
    if same:
        raise OlfError(f"the show has {same[0]} with this name: change its words")
    with _RECORDING:
        make = add_character if kind == "character" else None
        key = make(p, name, words) if make else add_entry(p, kind, name, words)
    done = _post(p, {"kind": "new", "entry": key}, says)
    log.info("world of %s: new %s %s", p.root.name, kind, key)
    return {"entry": key} | done


def _say(p: Project, entry: str, name: Any, changes: Any) -> dict[str, Any]:
    """Other words of an entry, when no take would be old after them."""
    name = _words(name, 80, "name")
    if not name and not changes:
        raise OlfError("give changes: the new words of the entry by field, or a new name")
    doc = p.docs[entry]
    after = _checked(entry, _fields(doc.data), changes) if changes else {}
    was = entry_says(doc.data, after)
    after = {key: value for key, value in after.items() if value != was[key]}
    if name and name != doc.data.get("name") and entry != "style":
        after["name"] = name
    if not after:
        raise OlfError(f"these changes change nothing: {entry} has these words now")
    new = _with(p, entry, {k: v for k, v in after.items() if k != "name"})
    new.docs[entry].data.update({"name": name} if "name" in after else {})
    _no_new_error(p, new)
    views = _views(p)
    old = set(_affected(views, _views(new)))
    old |= _unresolved(p, entry, views) if set(after) - {"name"} else set()
    made = [shot for shot in old if any(t.startswith(f"{shot}/") for t in p.of_kind("take"))]
    if made:
        raise OlfError(
            f"takes show {entry} ({len(made)} of its shots) and would be old: propose the change "
            "with vinci.olf_recast"
        )
    with _RECORDING:
        now = load(p.root, hashes=p.known)
        plain = {k: after[k] for k in ("name", "description") if k in after}
        rest = {k: v for k, v in after.items() if k not in plain}
        if entry not in now.docs or entry_says(now.docs[entry].data, was) != was:
            raise _conflict(f"{entry} changed now: look at it again")
        if rest:
            now.docs[entry].data = write_words(now.docs[entry], rest)
        if plain:
            set_entry(now, entry, **plain)
    log.info("world of %s: other words of %s: %s", p.root.name, entry, sorted(after))
    out = {"entry": entry, "changed": sorted(after)}
    if entry != "style" and wants(now, entry) == "again":
        out["picture"] = "its drawn picture has the old words: the director can draw it again"
    elif entry != "style" and set(after) - {"name"} and has_given(now, entry):
        out["picture"] = STAYS
    return out


def offer_picture(
    p: Project,
    entry: str,
    file: Any,
    *,
    text: str = "",
    thread: str = "",
    agent: str = "Vinci",
    reopen: bool = True,
) -> dict[str, Any]:
    """Propose a picture that is on a note as the picture of an entry. Nothing changes yet.

    Without an agent, Vinci itself asks this below the director's note.

    Raises:
        OlfError: No such file, it is not a still picture, or the entry has this picture now.
    """
    if entry not in p.docs or p.kind(entry) not in KINDS:
        raise OlfError("a picture is for a character, a place or a thing: give its entry")
    row, path = attached(p.root, str(file or ""))
    if row["type"] not in STILLS:
        raise OlfError(f"{row['name']} is not a still picture (PNG, JPEG or WebP)")
    decode_image(_base64(path.read_bytes()))  # the same checks as an upload
    offer = {"kind": "picture", "entry": entry, "file": row["id"], "was": main_picture(p, entry)}
    if picture_state(p.root, offer) == "used":
        raise OlfError(f"{entry_name(p, entry)} has this picture now")
    words = text or f"Is this {entry_name(p, entry)} from now on?"
    says = {"text": words, "thread": thread, "agent": agent, "reopen": reopen}
    done = _post(p, offer, says)
    log.info("world of %s: a picture for %s", p.root.name, entry)
    return {"entry": entry} | done


def use_picture(
    p: Project, thread: str, message: str, *, engine: Any, undo: bool = False
) -> dict[str, Any]:
    """The director's word: the proposed picture is the entry's picture, or the old one again.

    No take changes, and no picture file goes. A picture that is in the folder of the entry already
    (the director took it back before) gets no second file.

    Returns:
        ``proposal`` with its state now.

    Raises:
        OlfError: No such proposal, or the entry has another picture now (409).
    """
    with _RECORDING:
        now = load(p.root, hashes=p.known)
        offer = offer_of(now, thread, message, engine, "picture")
        entry = offer["entry"]
        if offer["state"] == ("open" if undo else "used"):
            return {"proposal": offer}  # a second press, or another window
        if offer["state"] == "stale" or entry not in now.docs:
            raise _conflict("This picture changed after the note. Look at it again")
        if undo:
            point_at(now, entry, offer["was"])
        else:
            given = attached(now.root, offer["file"])[1]
            gone = [
                one for one in media_of(now, entry) if one["lost"] and one["ref"] == offer["was"]
            ]
            home = now.inside(now.docs[entry].path.parent)
            files = (one for one in sorted(home.iterdir()) if ASSET_REF.match(one.name))
            same = (one for one in files if one.is_file() and filecmp.cmp(one, given, False))
            if have := next(same, None):
                point_at(now, entry, have.name)
            else:
                set_sheet(now, entry, given.read_bytes(), "uploaded")
            for one in gone:  # the new picture has its place: its lock entry would be an error
                now.drop_from_lock(one["file"])
    log.info("world of %s: %s of %s", p.root.name, "undo" if undo else "new picture", entry)
    again = load(p.root, hashes=p.known)
    return {"proposal": offer_of(again, thread, message, engine, "picture")}


def restore(p: Project, engine: Any = None, wide: bool = False) -> list[str]:
    """Put lost pictures back from the same bytes: in this show, or in the store of the runtime.

    The lock file knows the hash of a lost file, so the picture that comes back is the same one. A
    show is searched again only when another picture is lost (``_LOOKED``): an open page asks often.
    Only a picture that an entry names is lost: the director can delete one that is not used.

    Args:
        p: The show. It must be loaded again after a change.
        engine: The runtime, for its store.
        wide: Look also in the other shows beside this one, and look again.

    Returns:
        The files that are back.
    """
    if p.known:
        return []  # a hosted show: its files are not in the folder
    named = {
        row["file"]
        for key in p.docs
        if p.kind(key) in (*KINDS, "style")
        for row in media_of(p, key)
        if row["lost"]
    }
    lost = {
        str(asset).removeprefix("asset/"): str(entry["uri"])
        for asset, entry in p.lock.items()
        if isinstance(entry, dict)
        and str(entry.get("type")).startswith("image/")
        and entry.get("uri") in named
    }
    if not lost or (not wide and _LOOKED.get(p.root) == frozenset(lost)):
        return []
    _LOOKED[p.root] = frozenset(lost)
    back = []
    for digest, blob in _same(p, set(lost), engine, wide):
        target = p.inside(p.root / lost[digest])
        with swapped(target) as draft:
            draft.write_bytes(blob)
        p.forget(target)
        back.append(lost[digest])
        log.info("world of %s: %s was lost, and is back", p.root.name, lost[digest])
    return back


def _same(p: Project, digests: set[str], engine: Any, wide: bool) -> Iterator[tuple[str, bytes]]:
    """The bytes of each hash that this computer has. A file that the lock knows is not read."""
    left = set(digests)
    for digest in sorted(left) if engine is not None else ():
        # Bug fixed before release (first occurrence, found in a review): a damaged copy came back.
        blob = engine.cas.get(digest) if engine.cas.exists(digest) else b""
        if hashlib.sha256(blob).hexdigest() == digest:
            left.discard(digest)
            yield digest, blob
    known = {str(row.get("uri")) for row in p.lock.values() if isinstance(row, dict)}
    roots = [p.root]
    if wide:
        roots += sorted(one for one in p.root.parent.iterdir() if (one / "bible").is_dir())
    for root in dict.fromkeys(roots):
        for path in sorted(root.rglob("*")) if left else ():
            still = path.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")
            if not still or not path.is_file() or path.is_symlink():
                continue
            if root == p.root and p.rel(path) in known:
                continue
            blob = path.read_bytes()
            if (digest := hashlib.sha256(blob).hexdigest()) in left:
                left.discard(digest)
                yield digest, blob


def _find(p: Project, entry: str, engine: Any, forget: bool) -> dict[str, Any]:
    """Get the lost pictures of an entry back, or take their names out of it."""
    lost = [row for row in media_of(p, entry) if row["lost"]]
    if not lost:
        raise OlfError(f"{entry} has all its pictures")
    if forget:
        first = main_picture(p, entry)
        if [row["ref"] for row in lost] != [first]:
            raise OlfError(f"{entry} lost more than its first picture: the director gives new ones")
        with _RECORDING:
            point_at(p, entry, "")
            p.drop_from_lock(lost[0]["file"])
        log.info("world of %s: %s forgets %s", p.root.name, entry, first)
        step = "the director can draw it on its page, or give one"
        return {"entry": entry, "picture": f"none: {step}"}
    back = restore(p, engine, wide=True)
    left = [row["file"] for row in lost if row["file"] not in back]
    if not left:
        return {"entry": entry, "back": [row["file"] for row in lost]}
    return {
        "entry": entry,
        "lost": left,
        "looked": "in this show, in the shows beside it and in what Vinci made on this computer",
        "next": "say that no copy is here. The director can give a picture; or use do forget, and "
        "the page offers to draw it for a price",
    }


def _file(p: Project, entry: str, source: Any, says: dict[str, Any]) -> dict[str, Any]:
    """The file of an entry that Vinci cannot read: its text, or a new text that it can read.

    A repair keeps each word and field of the file at its place. When one goes, comes or moves, it
    needs ``text`` for the director, and Vinci adds these words to it: nobody else sees the file,
    and another look makes takes old.

    Bugs fixed before release (first occurrence each, found in two reviews, COREPRODUC-1024): a
    repair could lose the picture of a character, or change its look, and nobody saw it, also with
    a ``#`` before the line, with two words exchanged, or with a quote at a wrong place. A refused
    one changed the file: its line ends, and each letter that is not UTF-8. And it wrote over what
    a person saved at that moment.
    """
    rows = {row["entry"]: row for row in broken(p, validate(p))}
    row = rows.get(entry)
    if row is None:
        raise OlfError(
            f"Vinci can read {entry}: change its words with do words, or with vinci.olf_recast"
            if entry in p.docs
            else f"these files cannot be read: {', '.join(rows) or 'none'}"
        )
    path = p.inside(p.root / row["file"])
    blob = path.read_bytes()
    old = _text(blob)
    if source is None:
        return {"entry": entry, "file": row["file"], "why": row["why"], "source": old}
    if not isinstance(source, str) or len(source) > 40_000:
        raise OlfError("source is the whole text of the file, at most 40,000 characters")
    source = source.replace("\r\n", "\n")
    with _RECORDING, swapped(path) as draft:  # an error in here leaves the file as it is
        draft.write_text(source, encoding="utf-8", newline="\r\n" if b"\r\n" in blob else "\n")
        if why := _not_right(p, entry, path, draft):
            raise OlfError(f"{row['file']} is not right yet, so nothing changed: {why}")
        other = _other_words(old, source, read(draft))
        if other and not says["text"]:
            raise OlfError(
                f"a repair keeps each word and field at its place, so nothing changed. {other} "
                "When it must be so, say why in text: it goes to the director, and Vinci adds "
                "these words to it"
            )
        if path.read_bytes() != blob:
            raise OlfError(f"{row['file']} changed meanwhile, so nothing is written: read it again")
        if says["text"]:
            _post(p, None, says | {"text": f"{says['text']}\n\n{other}".strip()})
    log.info("world of %s: %s can be read again. %s", p.root.name, row["file"], other)
    return {"entry": entry, "file": row["file"], "back": True} | ({"words": other} if other else {})


def _not_right(p: Project, entry: str, path: Path, draft: Path) -> str:
    """Why Vinci cannot use ``draft`` as the file of an entry, or ""."""
    try:
        data = read(draft)
    except Exception as exc:  # noqa: BLE001 - any parse error is for the agent
        return str(exc)
    docs = {key: doc for key, doc in p.docs.items() if key != entry}
    new = replace(p, docs=docs, problems=[])
    new.add("style" if entry == "style" else None, path, data or [])  # an empty file: no mapping
    if new.problems or entry not in new.docs:
        return next(iter(new.problems), f"it must keep id: {entry}")
    before = {(i.where, i.message) for i in validate(p)}
    file = p.rel(path)
    # A file that loads again can show faults that were there before: only its own ones count.
    worse = [
        i.message
        for i in validate(new)
        if i.level == "error"
        and i.message != NO_PICTURE
        and (i.where, i.message) not in before
        and (i.where.startswith(file) or file in i.message)
    ]
    return next(iter(worse), "")


def _text(blob: bytes) -> str:
    """The text of a file for an agent, also of one that is not UTF-8: it must see each letter."""
    codec = "utf-16" if blob[:2] in (codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE) else "utf-8-sig"
    try:
        text = blob.decode(codec)
    except UnicodeDecodeError:
        text = blob.decode("cp1252", errors="replace")
    return text.replace("\r\n", "\n")


def _in_order(text: str) -> list[str]:
    """The words of an entry's file in their order, with ``#`` before each one of a comment. The
    signs of YAML are no words: a repair changes them."""
    out = []
    for line in text.split("\n"):
        # A # in quotes is no comment, also when the quote at the end is missing.
        plain = re.sub(r"(?<!\w)(\"[^\"]*(\"|$)|'[^']*('|$))", lambda one: "x" * len(one[0]), line)
        note = re.search(r"(^|\s)#", plain)
        said, rest = (line[: note.start()], line[note.start() :]) if note else (line, "")
        out += WORD.findall(said) + [f"#{word}" for word in WORD.findall(rest)]
    return out


def _other_words(old: str, new: str, fields: Collection[str]) -> str:
    """What a new text of a file changes, for people; "" when each word and field is at its place.

    Args:
        old: The text that Vinci cannot read.
        new: The new one.
        fields: What Vinci reads in it: a quote at a wrong place, or another indent, makes a field
            a part of another one.
    """
    was, now = _in_order(old), _in_order(new)
    went, came = Counter[str](), Counter[str]()
    for same, a, b, c, d in SequenceMatcher(None, was, now, autojunk=False).get_opcodes():
        if same != "equal":
            went.update(word.lstrip("#") for word in was[a:b])
            came.update(word for word in now[c:d] if not word.startswith("#"))
    top = re.findall(r"^[\"']?([\w.-]+)[\"']?\s*:(?=\s|$)", old, re.M)  # none in JSON
    rows = {
        "Words that go": (went - came).elements(),
        "New words": (came - went).elements(),
        "Words at another place": (went & came).elements(),
        "Fields that go": (one for one in top if one not in fields and one not in went),
        "New fields": (one for one in fields if top and one not in top and one not in came),
    }
    out = []
    for what, words in rows.items():
        short = [word[:40] for word in words]
        more = f" and {len(short) - 20} more" if len(short) > 20 else ""
        out += [f"{what}: {', '.join(short[:20])}{more}."] if short else []
    return " ".join(out)


def unused(p: Project, entry: str) -> None:
    """Check that nothing uses an entry, so it can go.

    Raises:
        OlfError: With what uses it.
    """
    if entry == "style":
        raise OlfError("the look belongs to every shot: change it with vinci.olf_recast")
    named = re.compile(rf"(^|\W){re.escape(entry)}($|\W)")
    users = [
        key
        for key, doc in p.docs.items()
        if key != entry and named.search(json.dumps(doc.data, ensure_ascii=False, default=str))
    ]
    if users:
        raise OlfError(
            f"{entry} is in {', '.join(sorted(users)[:5])}: take it out of each shot first, with "
            "vinci.olf_plan (script or shots), or vinci.olf_retake when the shot has takes"
        )


def remove(p: Project, entry: str) -> dict[str, Any]:
    """Take an entry out of the show after the director's press. Each picture stays in its folder.

    Bug fixed before release (first occurrence, found in a review, COREPRODUC-1024): it deleted the
    whole folder, also a picture and notes that a person had put there.
    """
    unused(p, entry)
    with _RECORDING:
        left = drop_entry(p, entry)
    log.info("world of %s: %s is out, %d files stay", p.root.name, entry, len(left))
    return {"entry": entry, "removed": True} | ({"files_that_stay": left} if left else {})


def _post(p: Project, offer: dict[str, Any] | None, says: dict[str, Any]) -> dict[str, Any]:
    """Put an agent's words in the director's thread, with a proposal or without one."""
    if not says["text"] or not says["thread"]:
        raise OlfError("give thread, and text for the director")
    by = {"role": "agent", "name": says["agent"]}
    opts = {"thread": says["thread"], "text": says["text"], "reopen": says["reopen"]}
    done = post(p, by=by, proposal=offer, **opts)
    message = done["message"]
    return {"thread": done["thread"], "id": message["id"], "proposal": message.get("proposal")}


def _base64(blob: bytes) -> str:
    import base64

    return base64.b64encode(blob).decode()
