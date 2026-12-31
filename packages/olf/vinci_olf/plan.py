"""The plan of a show that an agent writes with the director in a thread: in the talk that starts
the show (COREPRODUC-1013), and in each other one (a thread can do anything, COREPRODUC-1060).

``change`` is the agent's half (``vinci.olf_plan``): the template, the title, the look, the frame,
the characters, the places, the props, the episodes with their scripts, and who and what is in the
picture of each shot. It costs nothing and calls no model. A call writes all or nothing: the edits
run on a copy of the show's files first (``_copy``, with empty files in place of the media, as a
host has them), the copy is checked, and only then do the changed files go into the show.

What is made does not change here. The template and the title can always change, and new entries and
new episodes can always come. The look, the frame and the entries that exist change only while the
show has no take, and an episode with takes is not written again: each has a tool that asks the
director first.
"""

from __future__ import annotations

import base64
import contextlib
import json
import logging
import re
import secrets
import shutil
import tempfile
from pathlib import Path
from typing import Any

from vinci_olf import attachments, cast, films, templates
from vinci_olf.api import _files, _uses
from vinci_olf.author import (
    ASPECTS,
    MAX_UPLOAD,
    _block,
    _flow,
    _list_value,
    add_character,
    add_entry,
    add_episode,
    apply_template,
    decode_image,
    delete_item,
    next_episode,
    set_entry,
    set_reference,
    set_shot,
    set_shot_lists,
)
from vinci_olf.cut import play_order
from vinci_olf.edit import _put, _save
from vinci_olf.names import first_name, id_words, proper, same, whole_names, words
from vinci_olf.project import DRAFTS, EXTS, OlfError, Project, load, read, stamp, swap, write
from vinci_olf.recast import entry_text
from vinci_olf.render import _RECORDING, renders_now
from vinci_olf.resolve import resolve
from vinci_olf.script import (
    SPOKEN,
    _heading,
    _turkish,
    _written,
    bible_names,
    follow_cast,
    import_script,
    shot_tag,
    shot_text,
    usual_words,
)
from vinci_olf.steps import following
from vinci_olf.threads import brings, folder, threads
from vinci_olf.validate import NO_PICTURE, validate
from vinci_olf.world import cast_of, heard, only_heard, uses

log = logging.getLogger(__name__)
KINDS = ("character", "location", "prop")
USUAL = ("2D anime", "3D animation", "Live-action", "Stop-motion")  # looks most shows start with
COMMENT = re.compile(r"^[^\"'\n]*(^|\s)#", re.M)  # in a file of a show: Vinci writes none
FROM_SCRIPT = ", from the episode script."  # how a new entry of a script ended until v0.5.2
AWAY = ("threads", "exports", "previs")  # folders that a plan does not touch
MOST_SHOTS, MOST_SCRIPT = 60, 20_000  # of one episode in an answer: an agent's context has an end
MOST_LISTED = 20  # shots of one thing in an answer
DELETE = "vinci.olf_app, do delete: the director's press deletes it"
RECAST = "propose the change with vinci.olf_recast (each shot that uses it gets a new take)"
SHOW = "bible/show.yaml"
STAYS = (
    "its picture stays as it is, and is not drawn again: propose another one with vinci.olf_recast"
)
WORDS = ("script", "description")  # what a scene and a shot say
KEEP = "keep"  # in place of a picture: the drawn one fits the new words


def change(
    p: Project,
    *,
    thread: Any = "",
    template: Any = None,
    title: Any = None,
    look: Any = None,
    frame: Any = None,
    entries: Any = None,
    episode: Any = None,
    shots: Any = None,
    agent: Any = "",
) -> dict[str, Any]:
    """Read the plan of a show, or change it. See the module's text for what can change.

    Args:
        p: The show.
        thread: The thread that the agent answers in. ``next`` is about its part of the show.
        template: One of ``templates.TEMPLATES``: other words and another first page, also in a
            show with takes.
        title: The new title.
        look: Fields of ``style.look`` (``medium`` and own ones); null takes one out.
        frame: One of ``ASPECTS``.
        entries: ``{"kind", "name", "description", "picture", "remove", "id"}`` for each entry.
        episode: ``{"id", "title", "script"}``, ``{"id", "title", "script_file"}``,
            ``{"of", "frame", "title"}``: a film once more, in another format or as another version
            (``films.again``), or ``{"id", "remove"}``.
        shots: ``{shot: [names or IDs]}``: the characters and things in its picture, [] for none.
        agent: Who writes, for the log.

    Returns:
        The plan as it is now (``_view``), and with a change ``changed``: what it wrote.

    Raises:
        OlfError: No such thread, or a part of the call cannot be. Nothing is written then.
    """
    here = next((row for row in threads(p.root) if row["id"] == thread), None)
    if here is None:
        raise OlfError("vinci.olf_plan works only for an agent in a thread of this show")
    of = brings(here) or []
    given = {"template": template, "title": title, "look": look, "frame": frame}
    given |= {"entries": entries, "episode": episode, "shots": shots}
    asked = {key: value for key, value in given.items() if value is not None}
    if not asked:
        return _view(p, of, scripts=True)
    with _RECORDING, tempfile.TemporaryDirectory(prefix="olf-plan-") as tmp:
        seen = stamp(p.root)
        p = load(p.root, hashes=p.known)  # the show of now: another writer can have been faster
        work, before, hashes = _copy(p, Path(tmp, p.root.name))
        edit = _Edit(work, hashes, p, fixed=_fixed(p))
        for key in ("template", "title", "frame", "look", "entries", "episode", "shots"):
            if key in asked:
                getattr(edit, key)(asked[key])
        edit.link()
        edit.leave()
        _check(p, edit.show())
        _commit(p, work, before, seen)
    log.info("plan of %s: %s changed %s", p.root.name, agent or "an agent", edit.changed)
    view = _view(load(p.root), of, scripts=False)
    if "template" in asked:  # what it asks and plans, for an agent that had none or another one
        view["how"] = templates.TEMPLATES[view["template"]].plan
    return {"changed": edit.changed} | view


def _fixed(p: Project) -> str:
    """Why the look, the frame and the entries of a show do not change here, or ""."""
    if renders_now(p.root):
        return "the first pictures are drawn now, from this plan"
    return "the show has takes" if p.of_kind("take") else ""


class _Edit:
    """The edits of one call, on the copy of a show.

    Attributes:
        changed: What was written, in words, for the answer and the log.
    """

    def __init__(self, root: Path, hashes: dict[str, str], p: Project, fixed: str) -> None:
        self.root, self.hashes, self.real, self.fixed = root, hashes, p.root, fixed
        self.things = bible_names(p)["things"]  # as they were called before
        # The shots that do not change: one has a take, or its first picture is drawn now.
        self.made = {take.rsplit("/", 1)[0] for take in p.of_kind("take")}
        self.drawn = set(p.of_kind("shot")) if renders_now(p.root) else set()
        self.told: set[str] = set()  # the shots of ``shots``
        self.linked: dict[str, int] = {}  # things that Vinci put in shots, and in how many
        self.changed: list[str] = []
        self.gone: list[str] = []  # entries to take out, after the episode that used them
        self.before: set[str] = set()  # the entries of the script that a new one replaces

    def show(self) -> Project:
        """The copy as it is now. A picture that this call wrote has bytes, so it is read."""
        at = {rel: self.root / rel for rel in self.hashes}
        empty = {rel for rel, path in at.items() if path.is_file() and not path.stat().st_size}
        return load(self.root, hashes={rel: self.hashes[rel] for rel in empty})

    def template(self, value: Any) -> None:
        """The structure and the words of the show (``templates``), in ``bible/show.yaml``. An
        episode whose title is only its number gets the new word too: ``Film 1``."""
        key, p = templates.known(value), self.show()
        old, doc = templates.words(p), p.docs.get("show")
        new = templates.extensions(key, doc.data.get("extensions") if doc else None)
        if doc is None:
            write({"title": p.manifest.get("title"), "extensions": new}, self.root / SHOW)
        elif doc.data.get("extensions") != new:
            _set(doc.path, {"extensions": new})
        else:
            return
        self.changed.append(f"template: {key}")
        now = templates.words(self.show())
        for episode, row in p.of_kind("episode").items():
            if row.data.get("title") == templates.usual_title(old, episode):
                _set(row.path, {"title": templates.usual_title(now, episode)})

    def title(self, value: Any) -> None:
        """The name of the show: two lines. The folder, the slug and the links stay."""
        words = _line(value, "title", 200)
        for path in (self.root / "project.yaml", self.root / "bible" / "show.yaml"):
            path = next((path.with_suffix(e) for e in EXTS if path.with_suffix(e).is_file()), path)
            if path.is_file():
                _set(path, {"title": words})
        self.changed.append(f"title: {words}")

    def frame(self, value: Any) -> None:
        """The aspect of every picture and of the export, with its resolution."""
        if not isinstance(value, str) or value not in ASPECTS:
            raise OlfError(f"frame must be one of {', '.join(ASPECTS)}, not {str(value)[:40]!r}")
        p = self.show()
        now = p.manifest.get("defaults") or {}
        if now.get("aspect") == value:
            return
        if self.fixed:
            raise OlfError(f"the frame cannot change now: {self.fixed}")
        want = {"aspect": value, "resolution": ASPECTS[value]}
        if set(want) <= set(now):
            _set(p.docs["project"].path, {f"defaults.{key}": one for key, one in want.items()})
        else:
            _set(p.docs["project"].path, {"defaults": now | want})
        _set(p.docs["project"].path, {"exports": [value]})
        self.changed.append(f"frame: {value}")

    def look(self, value: Any) -> None:
        """Fields of the look. The camerawork that only anime has goes with the anime look."""
        if not isinstance(value, dict) or not value:
            raise OlfError('look must be an object, for example {"medium": "2D anime"}')
        p = self.show()
        if (style := p.docs.get("style")) is None:
            raise OlfError("the show has no bible/style.yaml")
        now = dict(style.data.get("look") or {})
        new = dict(now)
        for key, one in value.items():
            if not re.fullmatch(r"[A-Za-z][\w-]{0,39}", str(key)):
                raise OlfError(f"look: {str(key)[:40]!r} is no field name (use letters)")
            if one is None and key != "medium":
                new.pop(key, None)
            else:
                rows = one if isinstance(one, list) else [one]
                clean = [_line(row, f"look.{key}", 500) for row in rows]
                new[str(key)] = clean if isinstance(one, list) else clean[0]
        if new == now:
            return
        if self.fixed:
            raise OlfError(f"the look cannot change here, because {self.fixed}: {RECAST}")
        if set(new) == set(now):
            _set(style.path, {f"look.{key}": one for key, one in new.items() if one != now[key]})
        else:
            _set(style.path, {"look": new})
        self.changed.append("look: " + ", ".join(map(str, value)))
        spoken = f"cam/{SPOKEN.split('/')[1]}"
        if "anime" in str(now.get("medium")).lower() and "anime" not in str(new["medium"]).lower():
            for shot, doc in p.of_kind("shot").items():
                if (doc.data.get("camera") or {}).get("template") == spoken:
                    apply_template(self.show(), shot, None)

    def entries(self, rows: Any) -> None:
        """New entries, and changes of the ones that exist (``_entry``)."""
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise OlfError("entries must be a list of objects with kind and name")
        for n, row in enumerate(rows, 1):
            try:
                self._entry(row)
            except OlfError as exc:
                raise OlfError(f"entry {n} ({str(row.get('name') or '')[:60]}): {exc}") from exc

    def _entry(self, row: dict[str, Any]) -> None:
        if wrong := sorted(set(row) - {"kind", "name", "description", "picture", "remove", "id"}):
            raise OlfError(f"no field {wrong[0]!r}: use kind, name, description, picture, remove")
        kind, p = row.get("kind"), self.show()
        if kind not in KINDS:
            raise OlfError(f"kind must be one of {', '.join(KINDS)}")
        key = str(row.get("id") or "")
        if key and key not in p.of_kind(kind):
            raise OlfError(f"the show has no {kind} {key[:60]}: leave out id for a new one")
        name = _line(row.get("name"), "name", 80) if row.get("name") or not key else ""
        key = key or _named(p, kind, name)
        words = row.get("description")
        words = None if words is None else _line(words, "description", 4000)
        picture = str(row.get("picture") or "")
        data = p.docs[key].data if key else {}
        # Bug fixed (first occurrence, found in the first real test, 0 reports, COREPRODUC-1039):
        # an agent copied the name from the script, so a card said "AGNELO speaks". A thing is no
        # name of a script: BMW stays.
        if kind != "prop" and (not key or _only_named(data)):
            name = _written(name, _turkish(words or ""))
        # Without id the name only finds the entry: "Mara" finds "Mara Voss" and does not rename.
        fields = {"name": name if row.get("id") else "", "description": words or ""}
        fields = {k: v for k, v in fields.items() if v and v != " ".join(str(data.get(k)).split())}
        if key and self.fixed:
            if not fields and not picture and not row.get("remove"):
                return  # an entry that is sent again as it is
            raise OlfError(f"{key} cannot change here, because {self.fixed}: {RECAST}")
        if row.get("remove"):
            if not key:
                raise OlfError("no such entry to remove")
            self.gone.append(key)
            return
        if not key:
            if not words:
                raise OlfError("a new entry needs a description")
            key = (
                add_character(p, name, words)
                if kind == "character"
                else add_entry(p, kind, name, words)
            )
            self.changed.append(f"new {kind}: {key}")
        elif fields:
            set_entry(p, key, **fields)
            stays = "description" in fields and not picture and cast.has_given(self.show(), key)
            self.changed.append(f"{key}: {', '.join(fields)}" + (f"; {STAYS}" if stays else ""))
        if picture:
            self._picture(kind, key, picture)

    def _picture(self, kind: str, key: str, picture: str) -> None:
        """Give an entry the picture that the director attached, or keep the drawn one."""
        p = self.show()
        if picture == KEEP:
            if kind != "character":
                raise OlfError("only a drawn character has a picture to keep")
            cast.keep_sheet(p, key)
            self.changed.append(f"{key}: keeps its picture")
            return
        row, path = attached(self.real, picture)
        if not row["type"].startswith("image/"):
            raise OlfError(f"{row['name']} is not a picture")
        blob = path.read_bytes()
        if len(blob) > MAX_UPLOAD:
            raise OlfError(f"{row['name']} is larger than {MAX_UPLOAD >> 20} MB")
        data = base64.b64encode(blob).decode()
        if kind == "character":
            decode_image(data)  # the same checks as an upload on the character's page
            cast.set_sheet(p, key, blob, "uploaded")
        else:
            refs = p.docs[key].data.get("references") or {}
            old = next(iter(refs.values() if isinstance(refs, dict) else refs), None)
            set_reference(p, key, data=data, ref=old, label=None if old else "main")
        self.changed.append(f"{key}: picture {row['name']}")

    def episode(self, row: Any) -> None:
        """A new episode, a new title of one, its scenes again from a script, a film in another
        format or version, or one out."""
        keys = {"id", "title", "script", "script_file", "remove", "of", "frame"}
        if not isinstance(row, dict) or set(row) - keys:
            raise OlfError(f"episode must be an object with {', '.join(sorted(keys))}")
        p = self.show()
        have = sorted(p.of_kind("episode"))
        key = str(row.get("id") or "")
        new = next_episode(p, self.real)
        if row.get("of") is not None or row.get("frame") is not None:
            self._again(p, row, new)
            return
        if not key and have:
            raise OlfError(f"give id: {', '.join(have)} to write it again, or {new} for a new one")
        if key and key not in have and key != new:
            raise OlfError(f"no episode {key[:20]}: use {', '.join([*have, new])}")
        if row.get("remove"):
            self._without(p, key, have)
            return
        script, file = row.get("script"), row.get("script_file")
        if script is not None and file is not None:
            raise OlfError("give script or script_file, not both")
        if file is not None:
            found, path = attached(self.real, str(file))
            if found["type"] != attachments.TEXT:
                raise OlfError(f"{found['name']} is not a text file: give its words as script")
            script = attachments.words(path.read_bytes())
        title = _line(row["title"], "episode.title", 200) if row.get("title") else ""
        if script is not None and not str(script).strip():
            raise OlfError(f"the script is empty (to take the episode out, use {DELETE})")
        if key not in have:
            seasons = sorted(p.of_kind("season"))
            season = seasons[-1] if seasons else None
            title = title or templates.usual_title(templates.words(p), new)
            key = add_episode(p, title, season=season, notes=self.real)
            self.changed.append(f"new episode: {key}")
        elif title and title != p.docs[key].data.get("title"):
            _set(p.docs[key].path, {"title": title})
            self.changed.append(f"{key}: title")
        if script is None:
            return
        p = self.show()
        if any(take.startswith(f"{key}/") for take in p.of_kind("take")):
            raise OlfError(
                f"{key} has takes, so its script is not written again: propose the change of a "
                "shot with vinci.olf_retake"
            )
        if self.fixed and key in have and renders_now(self.real):
            raise OlfError(f"{key} cannot change now: {self.fixed}. Try again when they are ready")
        if scenes := [one for one in p.of_kind("scene") if one.startswith(f"{key}/")]:
            self._used_in(p, key)
            for scene in scenes:
                delete_item(p, scene)
        added = import_script(self.show(), key, str(script))
        shots = len([s for s in self.show().of_kind("shot") if s.startswith(f"{key}/")])
        self.changed.append(f"{key}: {len(added['scenes'])} scenes, {shots} shots")
        # Bug fixed before release (first occurrence, found in a review, 0 reports,
        # COREPRODUC-1047): an action on such a line was in no shot, and the answer did not say it.
        self.changed += [
            f"{key}: no shot shows {one[:120]!r}, a line for the edit (an action needs a line of "
            "its own)"
            for one in added.get("asides", [])[:MOST_LISTED]
        ]

    def _again(self, p: Project, row: dict[str, Any], new: str) -> None:
        """A film once more: in another format, or as another version of it (``films.again``)."""
        have, first = p.of_kind("episode"), str(row.get("of") or "")
        if first not in have:
            raise OlfError(
                f"of must be the film to make again, one of {', '.join(sorted(have)) or 'none'}. "
                "The format of a new project is frame, beside episode"
            )
        if set(row) - {"of", "frame", "title", "id"} or row.get("id") not in (None, "", new):
            raise OlfError(
                f"with of, give only frame and title: the new film is {new}, with the shots of "
                f"{first}. Change them after that (vinci.olf_make, changes)"
            )
        if not any(shot.startswith(f"{first}/") for shot in p.of_kind("shot")):
            raise OlfError(f"{first} has no shots yet: write its script first")
        aspect = str(row.get("frame") or films.aspect_of(p, first))
        if aspect not in ASPECTS:
            raise OlfError(f"frame must be one of {', '.join(ASPECTS)}, not {aspect[:40]!r}")
        title = _line(row["title"], "episode.title", 200) if row.get("title") else ""
        made = films.again(p, first, new, aspect=aspect, title=title)
        if season := p.season_of(first):
            listed = [str(one) for one in season.data["episodes"]]
            _set(season.path, {"episodes": [*listed, new]})
        films.link(p, {**films.table(p), new: films.table(p).get(first, first)})
        start = f", {made['starts']} of them start from an approved picture of {first}"
        self.changed.append(
            f"new film: {new}, {first} in {aspect}: {made['shots']} shots"
            + (start if made["starts"] else "")
            + (f", with {made['takes']} takes of {first}" if made["takes"] else "")
        )

    def _without(self, p: Project, key: str, have: list[str]) -> None:
        """Take out an episode of which nothing is made, with its scenes and its script.

        Missing until v0.5.2 (found in a real test, 0 reports, COREPRODUC-1042): the director said
        "forget the short version", and the film stayed in the plan, first in line to be drawn.
        """
        if key not in have:
            raise OlfError(f"no such episode to remove: the show has {', '.join(have) or 'none'}")
        if len(have) == 1:
            raise OlfError(f"{key} is the only one here: write its script again")
        if films.made(p, key):
            raise OlfError(
                f"{key} stays: it has takes or sketches, and an episode goes only while nothing of "
                "it is made"
            )
        if renders_now(self.real):
            raise OlfError("a shot of this show renders now: try again when it is ready")
        self._used_in(p, key)
        delete_item(p, key)
        self.changed.append(f"removed {key}")

    def _used_in(self, p: Project, key: str) -> None:
        """Remember who and what an episode has now. When its script goes, the ones that only a
        script had made go too (``leave``). A script makes no thing, so each thing stays."""
        self.before |= {
            one
            for one, users in _used(p).items()
            if any(user.startswith(f"{key}/") for user in users) and p.kind(one) != "prop"
        }

    def shots(self, value: Any) -> None:
        """Who and what is in the picture of a shot: its ``characters`` and ``props``.

        Bug fixed (first occurrence, found in the first real test, 0 reports, COREPRODUC-1039): the
        plan could not say it, so the photo of a product was in no shot of its ad.
        """
        rows = list(value.values()) if isinstance(value, dict) else []
        if not rows or not all(
            isinstance(row, list) and all(isinstance(one, str) for one in row) for row in rows
        ):
            raise OlfError(
                'shots must be an object with a list for each shot, for example {"e01/s01/sh010": '
                '["Mira", "Oil can"]}, and [] for nobody and nothing'
            )
        p, lists = self.show(), {}
        for shot, given in value.items():
            if shot not in p.docs or p.kind(shot) != "shot":
                known = ", ".join(sorted(p.of_kind("shot"))[:MOST_SHOTS]) or "none: write a script"
                raise OlfError(f"no shot {shot[:40]}: the show has {known}")
            if shot in self.made:
                raise OlfError(
                    f"{shot} has a take: propose another one with vinci.olf_retake (characters, "
                    "props)"
                )
            if shot in self.drawn:
                raise OlfError(
                    f"{shot} cannot change now: {self.fixed}. Try again when it is ready"
                )
            keys = list(dict.fromkeys(_shown(p, name) for name in given))
            lines = p.docs[shot].data.get("dialogue") or []
            speak = {str(line.get("speaker")) for line in lines if isinstance(line, dict)}
            people = [key for key in keys if p.kind(key) == "character"]
            # The camerawork of a line moves the mouth of the first person.
            people.sort(key=lambda key: key not in speak)
            things = [key for key in keys if p.kind(key) == "prop"]
            lists[shot] = {"characters": people, "props": things}
        was = {shot: usual_words(p, shot) for shot in lists}
        set_shot_lists(p, lists)
        self.told = set(lists)
        self.changed.append(f"shots: who and what is in {len(lists)}")
        p = self.show()
        for shot in lists:
            self._voices(p, shot, was[shot])

    def _voices(self, p: Project, shot: str, was: list[str]) -> None:
        """Say who is only heard in a shot now, and give it the words of its new picture
        (``follow_cast``; ``was``: its ``usual_words`` from before)."""
        if out := heard(p, shot):
            names = " and ".join(_name(p, one) for one in sorted(out))
            self.changed.append(
                f"{shot}: {names} only heard, a voice from outside the picture (name them in shots "
                "when the picture shows them)"
            )
        if words := follow_cast(p, shot, was):
            set_shot(p, shot, description=words)

    def link(self) -> None:
        """Put each thing in the shots whose words say its whole name, as ``import_script`` does:
        the thing can come after the script. A list that somebody wrote stays: ``shots`` writes
        ``characters`` too, and one of a person is not what Vinci would guess."""
        p, found = self.show(), {}
        things = {k: v for k, v in bible_names(p)["things"].items() if k not in self.gone}
        docs = [*p.of_kind("scene").values(), *p.of_kind("shot").values()] if things else []
        named = proper("\n".join(str(d.data.get(k) or "") for d in docs for k in WORDS), things)
        for shot, doc in p.of_kind("shot").items() if things else ():
            scene = p.docs.get(shot.rsplit("/", 1)[0])
            if shot in self.made | self.drawn | self.told or (scene and "props" in scene.data):
                continue
            text, have = str(doc.data.get("description") or ""), doc.data.get("props")
            # What Vinci put there, when it knew that a name needs its capital, or not yet.
            old = [set(whole_names(text, self.things, one)) for one in ((), named)]
            if have is not None and (
                "characters" in doc.data or not isinstance(have, list) or set(have) not in old
            ):
                continue
            have = have or []
            if new := [key for key in whole_names(text, things, named) if key not in have]:
                found[shot] = {"props": [*have, *new]}
                for key in new:
                    self.linked[key] = self.linked.get(key, 0) + 1
        set_shot_lists(p, found)
        self.changed += [
            f"{key}: in {n} {'shot that says' if n == 1 else 'shots that say'} its name"
            for key, n in self.linked.items()
        ]

    def leave(self) -> None:
        """Take out the entries to remove, and the ones that only an older script had made. A thing
        goes out of its shots too."""
        p, lists = self.show(), {}
        for key, doc in p.docs.items():
            props = doc.data.get("props") if p.kind(key) in ("scene", "shot") else None
            if isinstance(props, list) and set(map(str, props)) & set(self.gone):
                left = [one for one in props if one not in self.gone]
                # A list of ``shots`` stays a list: nothing is in that picture.
                lists[key] = {"props": left if left or "characters" in doc.data else None}
        if lists:
            set_shot_lists(p, lists)
            p = self.show()
        used = _used(p)
        for key in self.gone:
            if key in used:
                raise OlfError(f"{key} is still in {used[key][0]}: write that episode again")
        self.gone += [key for key in sorted(self.before - set(used)) if _script_only(p, key)]
        for key in dict.fromkeys(self.gone):
            left = drop_entry(p, key)
            self.changed.append(f"removed {key}" + (f"; {', '.join(left)} stay" if left else ""))


def drop_entry(p: Project, key: str) -> list[str]:
    """Take an entry out: its words go. Each picture stays in the folder, one that was paid for and
    one that a person gave, and the next entry of this name gets the folder again.

    Returns:
        The files that stay in the folder.

    Raises:
        OlfError: The entry is a link to a place out of the show, or a file of the show does not
            read, and it can use the entry. Nothing goes then.
    """
    path = p.docs[key].path
    p.inside(path)
    if p.problems:
        raise OlfError(
            f"a file of this show cannot be read, and it can use {key}: {p.problems[0]}. Put that "
            f"file right first; {key} stays until then"
        )
    path.unlink()  # a link: only the link
    left = [one for one in path.parent.rglob("*") if one.is_symlink() or not one.is_dir()]
    if not left:
        with contextlib.suppress(OSError):  # a folder in it that nobody can read
            shutil.rmtree(path.parent)
    return sorted(one.relative_to(p.root).as_posix() for one in left)


def _script_only(p: Project, key: str) -> bool:
    """True for an entry that a script made and nobody touched: it has its name, no file and no
    other field (a voice).

    Bug fixed before release (first occurrence, found in a review, COREPRODUC-1013): the next script
    took out a character that it does not name together with the picture that a person had given.
    """
    doc = p.docs.get(key)
    if doc is None or p.problems or set(doc.data) - {"id", "name", "description", "variants"}:
        return False
    if COMMENT.search(doc.path.read_text(encoding="utf-8")):
        return False
    alone = [file for file in doc.path.parent.rglob("*") if file.is_file()] == [doc.path]
    return alone and _only_named(doc.data)


def _copy(p: Project, to: Path) -> tuple[Path, dict[str, bytes], dict[str, str]]:
    """Copy a show's words into another folder, with an empty file for each media file.

    Returns:
        The folder, what each file of it holds now, and the hash of each media file, as
        ``load(hashes=...)`` takes them.
    """
    known = {
        str(entry.get("uri")): key.removeprefix("asset/")
        for key, entry in p.lock.items()
        if isinstance(entry, dict)
    }
    before: dict[str, bytes] = {}
    hashes: dict[str, str] = {}
    for path in p.root.rglob("*"):
        rel = path.relative_to(p.root)
        if rel.parts[0] in AWAY or not path.is_file():
            continue
        target = to / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        name, words = rel.as_posix(), path.suffix in (*EXTS, ".md")
        before[name] = path.read_bytes() if words else b""
        target.write_bytes(before[name])
        if not words:
            hashes[name] = known.get(name) or p.sha256(path)
    (to / "episodes").mkdir(parents=True, exist_ok=True)
    return to.resolve(), before, hashes


def _check(p: Project, new: Project) -> None:
    """Refuse a change that gives the show an error it did not have.

    A character without a picture is no reason: the director draws it after the plan.
    """
    known = {(issue.where, issue.message) for issue in validate(p)}
    for issue in validate(new):
        fresh = issue.level == "error" and (issue.where, issue.message) not in known
        if fresh and issue.message != NO_PICTURE:
            raise OlfError(f"{issue.where}: {issue.message}")


def _commit(p: Project, work: Path, before: dict[str, bytes], seen: str) -> None:
    """Put what the call changed in the show, and nothing else: another program can have written
    another file of it meanwhile. A failure puts the old files back. The words of a file that does
    not come back stay in a folder of the show, and the error names both.

    Args:
        p: The show.
        work: The copy with the edits.
        before: What the files of the copy held before the edits (``_copy``).
        seen: The ``stamp`` of the show before the copy.

    Raises:
        OlfError: The disk, or a person changed one of these files meanwhile: their words stay.
    """
    after = {
        path.relative_to(work).as_posix(): path.read_bytes()
        for path in work.rglob("*")
        if path.is_file()
    }
    names = [name for name in {*before, *after} if before.get(name) != after.get(name)]
    # What goes, goes last. Bug fixed before release (first occurrence, found in a review,
    # COREPRODUC-1013): on a full disk a file that went first did not come back.
    names.sort(key=lambda name: (name not in after, name))
    again = (
        "changed while you wrote, so nothing is written: read the plan again, then send your "
        "change once more"
    )
    # Bug fixed before release (first occurrence, found in a review, COREPRODUC-1013): a person put
    # a character in a scene while the plan took the character out.
    if any(name not in after for name in names) and stamp(p.root) != seen:
        raise OlfError(f"the show {again}")
    paths = {name: p.inside(p.root / name) for name in names}

    def now(name: str) -> bytes | None:
        return paths[name].read_bytes() if paths[name].is_file() else None

    def held(name: str) -> bytes | None:
        """What a file holds now, when nobody changed it.

        Bug fixed before release (first occurrence, found in a review, COREPRODUC-1013): the words
        that a person saved while the agent wrote were lost. A media file has no words here (b"").
        """
        blob = now(name)
        if before.get(name) != b"" and blob != before.get(name):
            raise OlfError(f"{name} {again}")
        return blob

    old = {name: held(name) for name in names}
    drafts = p.root / f"{DRAFTS}{secrets.token_hex(4)}"

    def put(name: str, copies: Path) -> None:
        """Give a file its words from ``copies``, or take it out when they hold none."""
        if (copies / name).is_file():
            paths[name].parent.mkdir(parents=True, exist_ok=True)
            swap(copies / name, paths[name])
        else:
            paths[name].unlink(missing_ok=True)
            with contextlib.suppress(OSError):  # the folder of a removed entry, when it is empty
                paths[name].parent.rmdir()

    done: list[str] = []
    away: list[str] = []  # the files that did not come back
    try:
        # Bug fixed before release (seen in two reviews, COREPRODUC-1013): on a full disk an old
        # file did not come back, because a new one had its room. So the new files and a copy of
        # each old one are on the disk first, in a folder that `load` does not read. After that,
        # files only change their places.
        for copies, blobs in ((drafts / "old", old), (drafts / "new", after)):
            for name in names:
                if (blob := blobs.get(name)) is not None:
                    (copies / name).parent.mkdir(parents=True, exist_ok=True)
                    (copies / name).write_bytes(blob)
        for name in names:
            held(name)  # again: a long plan needs a second for its files
            done.append(name)
            put(name, drafts / "new")
    except (OSError, OlfError) as exc:
        shutil.rmtree(drafts / "new", ignore_errors=True)  # room, if a folder needs some
        for name in reversed(done):
            with contextlib.suppress(OSError):
                put(name, drafts / "old")
        away += (name for name in done if old[name] not in (None, now(name)))
        why = str(exc)
        if isinstance(exc, OSError):
            why = "cannot write in the show: check the show folder and its disk"
        if away:
            why += f". The old words of {', '.join(away)} are in {drafts.name}/old of the show"
        log.warning("plan of %s: %s (%r)", p.root.name, why, exc)
        raise OlfError(why) from exc
    finally:
        if not away:
            shutil.rmtree(drafts, ignore_errors=True)


def _view(p: Project, of: list[str], *, scripts: bool) -> dict[str, Any]:
    """The plan of a show for an agent. ``of``: the parts that its thread brings to their end, for
    ``next``. ``scripts``: with the script of each episode."""
    look = (p.docs["style"].data.get("look") if "style" in p.docs else None) or {}
    used, draws, shown = _used(p), cast.next_ones(p), cast.things_in(p)
    voices = only_heard(p)
    rows: dict[str, list[dict[str, Any]]] = {kind: [] for kind in KINDS}
    for kind in KINDS:
        for key, doc in p.of_kind(kind).items():
            row = {"id": key} | {k: doc.data.get(k) for k in ("name", "description")}
            row["picture"] = _picture_of(p, key)
            row |= {"only_heard": "no picture needed"} if key in voices else {}
            if kind == "prop":
                at = shown.get(key, [])
                more = [f"{len(at) - MOST_LISTED} more"] if len(at) > MOST_LISTED else []
                row["shots"] = at[:MOST_LISTED] + more
            if key in draws:
                row["draw"] = draws[key]
            rows[kind].append(row)
    episodes = [_episode(p, key, scripts) for key in sorted(p.of_kind("episode"))]
    missing = [] if any(e["shots"] for e in episodes) else ["an episode with its script"]
    missing += [
        f"the words of {key}: it has only its name from the script"
        for key in p.docs
        if p.kind(key) in KINDS and key not in voices and _only_named(p.docs[key].data)
    ]
    # Before the first pictures: a thing that no picture shows is a photo that the model never sees.
    lost = [] if p.of_kind("take") or not any(e["shots"] for e in episodes) else rows["prop"]
    missing += [
        f"the shots of {row['id']}: it is in no shot, so say with shots where it is, or "
        f"take it out with {DELETE}"
        for row in lost
        if not row["shots"]
    ]
    issues = [i for i in validate(p) if i.level == "error" and i.message != NO_PICTURE]
    missing += [f"{i.where}: {i.message}" for i in issues[:10]]
    ended = bool(episodes) and all(e["made"] for e in episodes)
    watch = "nothing: the director can watch the film (vinci.olf_view: episode, time 0, play)"
    step = following(p, of) or (watch if ended else "")
    if missing and not ended:
        step = "write what is missing" + (f", then {step}" if step else "")
    return {
        "template": templates.words(p).get("template") or "",
        "title": p.manifest.get("title"),
        "look": look,
        "frame": (p.manifest.get("defaults") or {}).get("aspect"),
        "characters": rows["character"],
        "places": rows["location"],
        "props": rows["prop"],
        "episodes": episodes,
        "allowed": {
            "template": {key: one.fits for key, one in templates.TEMPLATES.items()},
            "frame": list(ASPECTS),
            "look": f"medium (usually {', '.join(USUAL)}), palette (a list such as [#1b2a3a]), "
            "grade, grain, and own fields: each one is text",
            "fixed": _fixed(p),  # why the look, the frame and these entries do not change here
        },
        "missing": missing,
        "unused": [r["id"] for kind in KINDS for r in rows[kind] if r["id"] not in used],
        "next": step,
    }


def _episode(p: Project, key: str, script: bool) -> dict[str, Any]:
    """One episode of the plan: its shots in play order, and its script in the form that
    ``change`` takes."""
    shots: list[dict[str, Any]] = []
    text, scene = [], ""
    for shot in play_order(p, key):
        data = p.docs[shot].data
        lines = [line for line in data.get("dialogue") or [] if isinstance(line, dict)]
        cast_now, out_of = cast_of(p, shot), heard(p, shot)
        said = [
            f"{_name(p, line.get('speaker'))}"
            f"{', off screen' if line.get('speaker') in out_of else ''}: {line.get('line')}"
            for line in lines
        ]
        name = f"Shot {len(shots) + 1:02d}"  # as the pages call it
        shots.append({"id": shot, "name": name, "tag": shot_tag(data)})
        shots[-1]["words"] = data.get("description")
        shots[-1] |= {"says": said} if said else {}
        if len(shots) <= MOST_SHOTS:  # who and what is in its picture
            seen = sorted(one for one in uses(p, shot) if p.kind(one) in ("character", "prop"))
            shots[-1]["in"] = [_name(p, one) for one in seen]
        if (above := shot.rsplit("/", 1)[0]) != scene:
            scene = above
            heading = str(p.docs[scene].data.get("heading") or "") if scene in p.docs else ""
            text.append(heading if not heading or _heading(heading) else f".{heading}")
        there = p.docs[scene].data.get("characters") if scene in p.docs else None
        names = {one: _name(p, one) for one in {*cast_now, *out_of}}
        text.append(shot_text(data, cast_now, names, there or [], _place_of(p, shot)))
    whole = "\n\n".join(filter(None, text))
    out = {"id": key, "title": p.docs[key].data.get("title")}
    aspect, first = films.aspect_of(p, key), films.table(p).get(key)
    out |= {"frame": aspect} if aspect != (p.manifest.get("defaults") or {}).get("aspect") else {}
    out |= {"of": first} if first else {}
    out["made"] = any(take.startswith(f"{key}/") for take in p.of_kind("take"))
    out["shots"] = shots[:MOST_SHOTS]
    out |= {"more_shots": len(shots) - MOST_SHOTS} if len(shots) > MOST_SHOTS else {}
    if script and whole:
        out["script"] = whole if len(whole) <= MOST_SCRIPT else f"({len(whole)} characters)"
    return out


def _place_of(p: Project, shot: str) -> str:
    """The name of the place of a shot's scene, or ""."""
    scene = p.docs.get(shot.rsplit("/", 1)[0])
    place = scene.data.get("location") if scene else None
    return _name(p, place) if place else ""


def _used(p: Project) -> dict[str, list[str]]:
    """The entries that a scene or a shot names, each with the places that do."""
    out: dict[str, list[str]] = {}
    for key, doc in p.of_kind("scene").items():
        named = [*(doc.data.get("characters") or []), doc.data.get("location")]
        for one in filter(None, named):
            out.setdefault(str(one), []).append(key)
    for key in p.of_kind("shot"):
        try:
            for one in _uses(resolve(p, key)):
                out.setdefault(one, []).append(key)
        except (OlfError, KeyError, TypeError, AttributeError):
            continue  # a broken shot: the errors name it
    return out


def _only_named(data: dict[str, Any]) -> bool:
    """True for an entry that a script made and nobody described: its words are its name."""
    words, name = str(data.get("description") or ""), data.get("name")
    bare = (f"{name}.", f"{name} (interior).", f"{name} (exterior).")
    return words in bare or words.endswith(FROM_SCRIPT)


def _picture_of(p: Project, key: str) -> str | None:
    """The file of an entry's first picture, or None."""
    doc = p.docs[key]
    main = doc.data.get("sheet") or doc.data.get("references")
    return next(iter(_files(p, main, doc.path.parent).values()), None)


def _named(p: Project, kind: str, name: str) -> str:
    """The entry with this name, else the one with this ID or, for a person, with this first name,
    or "".

    Bug fixed before release (first occurrence, found by a test, COREPRODUC-1035): a place had a
    first name too, so the words of the Kitchen went into the Kitchen garden.

    Raises:
        OlfError: More than one has it.
    """
    rows = {key: str(doc.data.get("name") or "") for key, doc in p.of_kind(kind).items()}
    found = [key for key, full in rows.items() if same(name, full)][:1] or [
        key
        for key, full in rows.items()
        if words(name) == words(id_words(key))
        or (kind == "character" and same(name, first_name(full)))
    ]
    if len(found) > 1:
        raise OlfError(f"{name} can be {' or '.join(found)}: give id")
    return found[0] if found else ""


def _shown(p: Project, name: str) -> str:
    """The character or the thing that can be in a picture, by its name or its ID.

    Raises:
        OlfError: No one has the name, or two have it.
    """
    kinds = ("character", "prop")
    if name in p.docs and p.kind(name) in kinds:
        return name
    found = [key for kind in kinds if (key := _named(p, kind, _line(name, "a name", 80)))]
    found = [key for key in found if same(name, _name(p, key))] or found
    if len(found) > 1:
        raise OlfError(f"{name} can be {' or '.join(found)}: give the ID")
    if not found:
        known = ", ".join(_name(p, key) for kind in kinds for key in p.of_kind(kind)) or "none yet"
        raise OlfError(
            f"no character or thing is called {name[:60]!r} (a place comes from the scene "
            f"heading): the show has {known}"
        )
    return found[0]


def _name(p: Project, key: Any) -> str:
    doc = p.docs.get(str(key))
    return str((doc.data if doc else {}).get("name") or key)


def attached(root: Path, given: str) -> tuple[dict[str, Any], Path]:
    """A file that the director attached to a note of the show, by its ID or the start of it.

    Raises:
        OlfError: No note has it, or its bytes are gone.
    """
    digest = given.strip().removeprefix("asset/")
    rows = [
        file
        for thread in threads(root)
        for message in thread["messages"]
        for file in message.get("files", ())
        if len(digest) >= 12 and file["id"].removeprefix("asset/").startswith(digest)
    ]
    path = attachments.place(folder(root), rows[0]) if rows else None
    if path is None:
        raise OlfError(f"no note has the file {given[:40]!r}: give the ID of its File line")
    return rows[0], path


def _line(value: Any, what: str, most: int) -> str:
    """Words on one line.

    Raises:
        OlfError: They are empty, too long, or no text.
    """
    words = " ".join(value.split()) if isinstance(value, str) else ""
    if not words or len(words) > most:
        raise OlfError(f"{what} must be text of 1 to {most} characters")
    return words


def _set(path: Path, values: dict[str, Any]) -> None:
    """Set fields of a YAML file. A field that is there changes in its place, so each comment and
    each other byte stays; a new top-level field gets a line of its own.
    """
    data = read(path)
    for key, value in values.items():
        node: Any = data
        for step in key.split("."):
            node = node.get(step) if isinstance(node, dict) else None
        lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
        if node is not None and not isinstance(node, dict):
            text = entry_text("".join(lines), {key: value})
            lines = text.splitlines(keepends=True)
        elif isinstance(value, dict):
            _put_map(lines, key, value)
        elif isinstance(value, list):
            _list_value(lines, key, [json.dumps(one, ensure_ascii=False) for one in value])
        else:
            _put(lines, 0, len(lines), "", key, json.dumps(value, ensure_ascii=False))

        def says(now: Any, key: str = key, value: Any = value) -> bool:
            for step in key.split("."):
                now = now.get(step) if isinstance(now, dict) else None
            return bool(now == value)

        _save(path, lines, says)


def _put_map(lines: list[str], key: str, value: dict[str, Any]) -> None:
    """Write a top-level map. In a block map only the lines of the changed fields change."""
    block = _block(lines, key)
    rows = [line for line in lines[block[0] + 1 : block[1]] if line.strip()] if block else []
    fields = {k: json.dumps(v, ensure_ascii=False) for k, v in value.items()}
    if not block or not rows:
        flow = ", ".join(f"{_flow(k)}: {v}" for k, v in fields.items())
        _put(lines, 0, len(lines), "", key, "{ " + flow + " }")
        return
    indent = " " * (len(rows[0]) - len(rows[0].lstrip()))
    head = re.compile(rf"^{indent}([\w-]+):")
    for old in [m[1] for row in rows if (m := head.match(row)) and m[1] not in fields]:
        at = _block(lines, key)
        assert at is not None
        _put(lines, at[0] + 1, at[1], indent, old, None)
    for name, text in fields.items():
        at = _block(lines, key)
        assert at is not None
        row = next((x for x in lines[at[0] + 1 : at[1]] if x.startswith(f"{indent}{name}:")), "")
        if not row or read_value(row) != value[name]:
            _put(lines, at[0] + 1, at[1], indent, name, text)


def read_value(line: str) -> Any:
    """The value of one ``key: value`` line, or None when it is a block."""
    from ruamel.yaml import YAML

    data = YAML(typ="safe", pure=True).load(line.strip())
    return next(iter(data.values())) if isinstance(data, dict) else None
