"""Another look for an entry that no take shows yet: an agent proposes it at the start of a show,
the director draws and looks, and gives it to the entry for $0 (vinci_olf.recast, COREPRODUC-1040).
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from vinci_olf import OlfError, cast, load, recast, stale
from vinci_olf.proposal import newer
from vinci_olf.render import references, render
from vinci_olf.resolve import resolve
from vinci_olf.threads import threads
from vinci_runtime.engine import Engine

from test_olf_plan import SCRIPT, Change, change, engine, errors, files, note, png, root, thread
from test_olf_plan import paid as paid  # the price of the fake models, and each paid prompt

__all__ = ["change", "engine", "root", "thread"]
WAS = "A nurse of 30, black hair in a bun, a cream blazer."
NEW = "A nurse of 30, black hair in a bun, a light blue nurse's uniform."
MIRA = "bible/characters/mira/mira.yaml"
SHOT = "e01/s01/sh020"  # she climbs the last step
Propose = Callable[..., dict[str, Any]]


@pytest.fixture
def given(root: Path, thread: str, change: Change, paid: list[str]) -> str:
    """A plan whose Mira has the picture that the director attached: the picture's file."""
    row = note(root, "Her", ("her.png", png("#cba")), thread=thread)["message"]["files"][0]
    mira = {"kind": "character", "name": "Mira", "description": WAS, "picture": row["id"]}
    done = change(entries=[mira], episode={"title": "One", "script": SCRIPT})
    return str(root / done["characters"][0]["picture"])


@pytest.fixture
def propose(root: Path, thread: str, engine: Engine) -> Propose:
    def run(**more: Any) -> dict[str, Any]:
        fields = {"entry": "char/mira", "changes": {"description": NEW}, "text": "In uniform."}
        fields |= {"propose": True, "thread": thread}
        return recast.try_entry(load(root), engine=engine, **fields | more)

    return run


class Card:
    """What the director does with one proposal."""

    def __init__(self, root: Path, engine: Engine, made: dict[str, Any]) -> None:
        self.root, self.engine, self.made = root, engine, made

    def price(self, **more: Any) -> dict[str, Any]:
        return self._confirm(dry_run=True, **more)

    def draw(self) -> dict[str, Any]:
        seen = self.price(pictures=True)
        more = {"max_total": seen["total"], "attempt": seen["attempt"]}
        return self._confirm(pictures=True, **more)["proposal"]

    def _confirm(self, **more: Any) -> dict[str, Any]:
        at = (self.made["thread"], self.made["id"])
        return recast.confirm(load(self.root), *at, engine=self.engine, **more)

    def use(self, undo: bool = False) -> dict[str, Any]:
        at, more = (self.made["thread"], self.made["id"]), {"revisions": {}, "undo": undo}
        return recast.use(load(self.root), *at, engine=self.engine, **more)["proposal"]

    def back(self) -> dict[str, Any]:
        at = (self.made["thread"], self.made["id"])
        return recast.put_back(load(self.root), *at, engine=self.engine)["proposal"]

    @property
    def now(self) -> dict[str, Any]:
        rows = threads(self.root, p=load(self.root), engine=self.engine)
        found = (m for row in rows for m in row["messages"] if m["id"] == self.made["id"])
        return dict(next(found)["proposal"])


def picture(root: Path) -> bytes:
    p = load(root)
    return p.local_file(
        str(p.asset_id(p.docs["char/mira"].data["sheet"], root / Path(MIRA).parent))
    ).read_bytes()


def test_draw_look_use_and_the_old_look_back(
    root: Path, given: str, propose: Propose, engine: Engine, paid: list[str]
) -> None:
    before, old = files(root), Path(given).read_bytes()
    made = propose()
    assert made["price"]["total"] == 0.04 and made["pictures"][0]["path"] == "sheet"
    assert made["proposal"]["shots"] == [] and files(root) == before
    card = Card(root, engine, made)
    assert (card.now["state"], card.now["worn"], card.now["renders"]) == ("open", "old", [])
    seen = card.price(pictures=True)
    assert (seen["total"], seen["shots"], len(seen["pictures"])) == (0.04, [], 1)
    with pytest.raises(OlfError, match="Draw the new picture first"):
        card.use()
    now = card.draw()
    assert (now["state"], now["worn"], len(paid)) == ("drawn", "old", 1)
    assert "nurse's uniform" in paid[0] and "Redraw this reference picture of Mira" in paid[0]
    assert files(root) == before  # the director looks first

    now = card.use()
    assert (now["state"], now["worn"], now["renders"], len(paid)) == ("used", "new", [], 1)
    assert load(root).docs["char/mira"].data["description"] == NEW
    new = picture(root)
    assert new != old and Path(given).read_bytes() == old  # the old picture stays in the folder
    assert card.use()["state"] == "used"  # a second press, or another window
    assert cast.wants(load(root), "char/mira") == "" and not errors(root)

    now = card.back()
    assert (now["state"], now["worn"]) == ("drawn", "old")
    assert picture(root) == old and load(root).docs["char/mira"].data["description"] == WAS
    assert (card.use()["state"], picture(root), len(paid)) == ("used", new, 1)
    assert (card.use(undo=True)["state"], picture(root)) == ("drawn", old)


def test_the_first_pictures_follow_the_new_look(
    root: Path, given: str, propose: Propose, engine: Engine, paid: list[str]
) -> None:
    card = Card(root, engine, propose())
    card.draw()
    card.use()
    p = load(root)
    sheet = p.asset_id(p.docs["char/mira"].data["sheet"], root / Path(MIRA).parent)
    view = resolve(p, SHOT)
    assert references(view)[0] == sheet == f"asset/{card.now['drawn'][0]['asset']}"
    render(p, SHOT, kind="keyframe", yes=True, engine=engine)
    assert not stale(load(root), f"{SHOT}/kf1")
    # The old look back: the take shows the new one, so it is out of date, and it stays.
    card.back()
    assert stale(load(root), f"{SHOT}/kf1")
    card.use()
    assert not stale(load(root), f"{SHOT}/kf1")


def test_the_words_are_there_already(
    root: Path, given: str, propose: Propose, change: Change, engine: Engine, paid: list[str]
) -> None:
    """The agent wrote the new words in the plan first, as in the real test of 2026-12-28."""
    done = change(entries=[{"kind": "character", "name": "Mira", "description": NEW}])
    assert "vinci.olf_recast" in str(done["changed"]) and "stays as it is" in str(done["changed"])
    made = propose()
    assert made["changes"] == made["before"] == {"description": NEW}
    assert made["price"]["total"] == 0.04 and newer(made["proposal"])
    card, old = Card(root, engine, made), picture(root)
    assert (card.now["state"], card.now["worn"]) == ("open", "old")
    assert card.draw()["state"] == "drawn"
    assert card.use()["state"] == "used" and picture(root) != old
    assert (card.back()["state"], picture(root)) == ("drawn", old)
    # With keep_pictures there is nothing left to change.
    with pytest.raises(OlfError, match="change nothing"):
        propose(keep_pictures=True)


def test_the_words_come_between_the_proposal_and_the_press(
    root: Path, given: str, propose: Propose, change: Change, engine: Engine, paid: list[str]
) -> None:
    card, old = Card(root, engine, propose()), picture(root)
    change(entries=[{"kind": "character", "name": "Mira", "description": NEW}])
    assert (card.now["state"], card.now["worn"]) == ("open", "old")
    assert card.price(pictures=True)["total"] == 0.04
    card.draw()
    assert card.use()["worn"] == "new" and picture(root) != old
    # Other words than both: the proposal does not fit any more, and nothing is lost.
    change(entries=[{"kind": "character", "name": "Mira", "description": "Somebody else."}])
    assert card.now["state"] == "stale"
    for press in (card.use, card.back):
        with pytest.raises(OlfError, match="changed after"):
            press()


def test_a_picture_that_vinci_drew_from_these_words(
    root: Path, change: Change, propose: Propose, engine: Engine, paid: list[str]
) -> None:
    mira = {"kind": "character", "name": "Mira", "description": WAS}
    change(entries=[mira], episode={"title": "One", "script": SCRIPT})
    cast.draw(load(root), engine=engine, yes=True)
    with pytest.raises(OlfError, match="change nothing"):
        propose(changes={"description": WAS})
    done = change(entries=[mira | {"description": NEW}])  # the page offers its drawing
    assert "vinci.olf_recast" not in str(done["changed"]) and done["characters"][0]["draw"]
    assert propose()["price"]["total"] == 0.04


@pytest.mark.parametrize("keep", [True, False])
def test_only_the_words(
    root: Path, change: Change, propose: Propose, engine: Engine, paid: list[str], keep: bool
) -> None:
    mira = {"kind": "character", "name": "Mira", "description": WAS}
    change(entries=[mira], episode={"title": "One", "script": SCRIPT})
    if keep:
        cast.draw(load(root), engine=engine, yes=True)
    have = len(paid)
    made = propose(keep_pictures=keep)
    assert made["price"]["total"] == 0 and made["pictures"] == []
    card = Card(root, engine, made)
    assert card.now["state"] == "open"
    assert (card.use()["state"], card.now["worn"]) == ("used", "new")
    assert load(root).docs["char/mira"].data["description"] == NEW
    assert (card.back()["state"], len(paid)) == ("open", have)
    assert load(root).docs["char/mira"].data["description"] == WAS


def test_a_place_that_no_shot_names(
    root: Path, thread: str, change: Change, propose: Propose, engine: Engine, paid: list[str]
) -> None:
    row = note(root, "Here", ("pier.png", png("#abc")), thread=thread)["message"]["files"][0]
    pier = {"kind": "location", "name": "Pier", "description": "A pier.", "picture": row["id"]}
    change(entries=[pier])
    key = change()["places"][0]["id"]
    card = Card(root, engine, propose(entry=key, changes={"description": "A pier in snow."}))
    now = card.draw()
    assert now["state"] == "drawn"
    assert card.use()["state"] == "used"
    assert change()["places"][0]["picture"].endswith("main-2.png")
    assert card.back()["state"] == "drawn"  # the lock file does not know the picture of the plan
    assert change()["places"][0]["picture"].endswith("main.png")


def test_a_take_comes_before_the_press(
    root: Path, given: str, propose: Propose, engine: Engine, paid: list[str]
) -> None:
    """The director draws the first pictures while the card waits: they stay, and are stale."""
    card = Card(root, engine, propose())
    render(load(root), SHOT, kind="keyframe", yes=True, engine=engine)
    assert not stale(load(root), f"{SHOT}/kf1")
    assert (card.now["state"], card.price(pictures=True)["total"]) == ("open", 0.04)
    card.draw()
    assert (card.use()["state"], card.now["renders"]) == ("used", [])
    assert stale(load(root), f"{SHOT}/kf1")
    assert (card.back()["state"], stale(load(root), f"{SHOT}/kf1")) == ("drawn", False)


def test_an_agent_learns_the_way() -> None:
    from vinci_daemon.olf_agents import START
    from vinci_mcp.olf_tools import DESCRIPTIONS

    assert "retake are for what is made" in START and "that Vinci drew is drawn again" in START
    assert "the director gave stays as it is: for another look of it, propose" in START
    assert "also works before the first pictures" in DESCRIPTIONS["vinci.olf_recast"]
    assert "do not change a picture that the director gave" in DESCRIPTIONS["vinci.olf_plan"]


def test_another_picture_from_the_director_stays(
    root: Path, thread: str, given: str, propose: Propose, change: Change, engine: Engine, paid: Any
) -> None:
    card = Card(root, engine, propose())
    card.draw()
    row = note(root, "This one", ("b.png", png("#123")), thread=thread)["message"]["files"][0]
    change(entries=[{"kind": "character", "name": "Mira", "picture": row["id"]}])
    mine = picture(root)
    assert card.now["state"] == "stale"
    with pytest.raises(OlfError, match="changed after"):
        card.use()
    assert picture(root) == mine
