"""The templates of a new show (COREPRODUC-1013): its words, and what its agent asks and plans.

A template gives a show its structure and nothing else: how people call a season and an episode, and
which page is first (the Studio reads the ID for that). It is stored in ``bible/show.yaml``::

    extensions:
      vinci:
        template: ad@1
        levels: { season: { one: Campaign, many: Campaigns }, episode: { one: Film, many: Films } }

No hash of a take reads that file, so another template makes no take stale. The IDs, the folders and
the arguments of each tool stay as they are (``e02``). A show without the field is a series with the
words of always. An older version of Vinci opens each show and shows its own words.

The names go with the show, so an app that does not know a template still shows them. A show can
come from another person: ``_word`` checks each name before a page or a prompt has it.
"""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from vinci_olf.project import OlfError, Project, find, read

log = logging.getLogger(__name__)
MOST = 24  # characters of the name of a level
Level = dict[str, str]  # {"one": "Film", "many": "Films"}


@dataclass(frozen=True)
class Template:
    """One template.

    Attributes:
        name: As the director says it.
        season, episode: The names of the levels, one and many.
        fits: When it is the right one, for an agent that has to choose.
        plan: What the agent finds out, and how it writes the plan.
    """

    name: str
    season: tuple[str, str]
    episode: tuple[str, str]
    fits: str
    plan: str


TEMPLATES = {
    "ad": Template(
        "Ad campaign",
        ("Campaign", "Campaigns"),
        ("Film", "Films"),
        "one film or more for a brand, a product or a cause: an ad, a commercial, a spot, a "
        "launch film",
        "Each film is an episode (e01, e02): its title is the name of the film, two or three words "
        "that a client remembers, and never a number. Give each film a script of its own. What you "
        "need: the brand and the product, who sees it, what they must feel or do, how many films, "
        "how long, and wide or tall. What is usual: one film of 30 seconds with 6 to 10 shots, "
        "wide. Add up the seconds of the shots: they are the length of the film. The product is a "
        "prop with exact words, the picture that the director attached is its picture, and it is "
        "in shots for each shot that shows it. The last shot shows the product or what it changed. "
        "Say nothing about the product that the director did not tell you. The first page is a "
        "board: a row for each film, a column for each format. The same film tall for phones or "
        "square for a feed, or with another end, is not a new script: write episode with of, and "
        "with frame for another format. First bring the pictures of the film to their approval, "
        "because each picture of the other format starts from the approved one. A tall cut out of "
        "the middle of a wide film costs nothing: the director makes it with Export film. Say so "
        "when that can be enough.",
    ),
    "movie": Template(
        "Movie",
        ("Volume", "Volumes"),
        ("Part", "Parts"),
        "one story from its start to its end: a short film, a feature, a music video",
        "The whole movie is one episode, e01, with all its scenes in one script. Give each scene "
        "a heading (INT. or EXT. PLACE - TIME OF DAY): the page has one card for each scene, with "
        "the place as its name. Never split the movie into more episodes. What you need: the "
        "story, the length and the look. What is usual: a short film of 4 to 8 scenes, each with "
        "3 to 8 shots.",
    ),
    "series": Template(
        "Series",
        ("Season", "Seasons"),
        ("Episode", "Episodes"),
        "seasons and episodes with the same people and places",
        "Plan the first episode, e01, and more only when the director asks for them. What you "
        "need: the story, the people and the look. What is usual: an episode of 6 to 12 shots.",
    ),
}
USUAL = TEMPLATES["series"]


def known(value: Any) -> str:
    """The ID of a template that a caller gives.

    Raises:
        OlfError: There is no such template.
    """
    if isinstance(value, str) and value in TEMPLATES:
        return value
    raise OlfError(f"template must be one of {', '.join(TEMPLATES)}, not {str(value)[:40]!r}")


def _word(value: Any) -> str:
    """The name of a level when it is at most 24 letters, digits, spaces and hyphens, else "".
    A vowel sign of a script such as Hindi is a mark of its letter."""
    words = " ".join(value.split(" ")).strip() if isinstance(value, str) else ""
    fine = len(words) <= MOST and all(
        char.isalnum() or char in " -" or unicodedata.category(char).startswith("M")
        for char in words
    )
    return words if fine and words[:1].isalnum() else ""


def _level(value: Any, usual: tuple[str, str]) -> Level:
    """The two names of a level, or the usual ones when one of them cannot be."""
    given = value if isinstance(value, dict) else {}
    one, many = _word(given.get("one")), _word(given.get("many"))
    return dict(zip(("one", "many"), (one, many) if one and many else usual, strict=True))


def read_words(data: Any) -> dict[str, Any]:
    """The template of a show, from the data of its ``bible/show.yaml``.

    Returns:
        ``template`` (its ID with no version, "" when the file names none) and ``levels``
        (``season`` and ``episode``, each with ``one`` and ``many``). Empty for a show that says
        nothing: it has the words of always.
    """
    ours = data.get("extensions") if isinstance(data, dict) else None
    ours = ours.get("vinci") if isinstance(ours, dict) else None
    if not isinstance(ours, dict) or not {"template", "levels"} & set(ours):
        return {}
    given = ours.get("levels")
    levels: dict[str, Any] = given if isinstance(given, dict) else {}
    named = re.match(r"[a-z][a-z-]{0,23}(?=@|$)", str(ours.get("template") or ""))
    return {
        "template": named[0] if named else "",
        "levels": {
            "season": _level(levels.get("season"), USUAL.season),
            "episode": _level(levels.get("episode"), USUAL.episode),
        },
    }


def words(p: Project) -> dict[str, Any]:
    """The template of a loaded show (``read_words``)."""
    doc = p.docs.get("show")
    return read_words(doc.data if doc else None)


def words_at(root: Path | str) -> dict[str, Any]:
    """The same for a folder, with no load of the show. A damaged file has no words."""
    file = find(Path(root) / "bible" / "show")
    try:
        return read_words(read(file)) if file else {}
    except Exception as exc:  # noqa: BLE001 - the show itself says what is wrong with it
        log.warning("no words from %s: %s", file, type(exc).__name__)
        return {}


def level(given: dict[str, Any], name: str) -> Level:
    """The names of one level (``season`` or ``episode``) of a show, from ``words``."""
    usual = USUAL.season if name == "season" else USUAL.episode
    levels = given.get("levels") or {}
    return levels.get(name) or dict(zip(("one", "many"), usual, strict=True))


def coded(given: dict[str, Any]) -> bool:
    """True when people know an episode by its code (``E02``), as in a series, and not by name."""
    return level(given, "episode")["one"] == USUAL.episode[0]


def usual_title(given: dict[str, Any], episode_id: str) -> str:
    """The title of an episode that has none yet: ``Episode 2``, ``Film 2``."""
    return f"{level(given, 'episode')['one']} {int(episode_id[1:])}"


def extensions(template: str, now: Any = None) -> dict[str, Any]:
    """What ``bible/show.yaml`` holds for a template: ``now`` with our part of it changed."""
    one = TEMPLATES[known(template)]
    names = {"season": one.season, "episode": one.episode}
    levels = {key: dict(zip(("one", "many"), pair, strict=True)) for key, pair in names.items()}
    kept: dict[str, Any] = dict(now) if isinstance(now, dict) else {}
    ours = kept.get("vinci")
    ours = ours if isinstance(ours, dict) else {}
    return kept | {"vinci": {**ours, "template": f"{template}@1", "levels": levels}}


def said(given: dict[str, Any]) -> str:
    """One line for a prompt: the names that the director reads, or "" for the usual ones."""
    if given.get("template") == "movie":
        return (
            "This project is a movie: the director counts its scenes, and its one episode has no "
            "name for them. Never say episode to the director. The tools keep their words and IDs."
        )
    names = {key: level(given, key)["one"] for key in ("season", "episode")}
    if coded(given) and names["season"] == USUAL.season[0]:
        return ""
    season, episode = (json.dumps(name, ensure_ascii=False) for name in names.values())
    how = "" if coded(given) else ", with its title and never with its ID"  # as the Studio shows it
    return (
        f"In this project a season is called {season} and an episode is called {episode}: say it "
        f"so to the director{how}. The tools keep their words and IDs (episode e02)."
    )


def brief(template: str = "") -> str:
    """For the agent of a new show: what its template asks and plans, or how to choose one."""
    if template in TEMPLATES:
        one = TEMPLATES[template]
        return f"The director chose the template {one.name}, and the show has it. {one.plan}"
    rows = "\n".join(
        f"- {key} ({one.name}): {one.fits}. {one.plan}" for key, one in TEMPLATES.items()
    )
    return (
        "The director chose no template. Choose it from their words and write it with your first "
        "change (template). Say it in one short sentence, for example: I set this up as an ad "
        "campaign. Do not ask when their words say it already. When it can be two of them, or the "
        "director is not sure or wants to know what you think, do not decide it alone: first say "
        "in two sentences what you understood and what you would take (vinci.olf_reply), then ask "
        "only that (vinci.olf_ask): one question, for example What do we make?, and the names of "
        "the templates as its options, yours first. The director sees them as pictures.\n"
        f"{rows}"
    )
