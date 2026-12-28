"""A changed bible entry that an agent proposes in a review thread, and the new takes of the shots
that use it (vinci.olf_recast, POST /olf/recast, vinci_olf.recast): COREPRODUC-912."""

from __future__ import annotations

import json
import shutil
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from vinci_core.catalog import Catalog
from vinci_daemon import olf_agents
from vinci_daemon.app import create_app
from vinci_olf import load, recast, stale
from vinci_olf import render as olf_render
from vinci_olf.activity import proposal as proposal_waits
from vinci_olf.activity import summaries
from vinci_olf.edit import set_select, set_take
from vinci_olf.proposal import CONFIRMING
from vinci_olf.threads import threads
from vinci_provider_sdk.mock import MockProvider
from vinci_runtime.engine import Engine

from test_olf_agents import Show, note, prompts, show, wait  # noqa: F401
from test_olf_retake import files, runs
from test_olf_threads import Call, call, client, director, listed  # noqa: F401
from ts_module import run_ts

A, B, C, D, E, F = (
    "e02/s03/sh014",  # in the film twice, with a trim, a grade and a fade
    "e02/s03/sh015",  # in the film
    "e03/s01/sh010",  # in the film of another episode
    "e03/s01/sh020",  # a first picture only, in no cut
    "e03/s01/sh030",  # no take yet
    "e03/s01/sh040",  # in the film, without her
)
USERS = [A, B, C, D]  # each shot that has something to render, in play order
NEW = "Lighthouse keeper and fox spirit. Fox ears, short black hair, a grey raincoat."
WAS = "Lighthouse keeper and fox spirit. Fox ears, long hair, large tail."
MIRA = "bible/characters/mira/mira.yaml"
SHEET = "bible/characters/mira/sheet-2.png"
PICTURE, VIDEO = 0.04, 0.3  # what the fake models cost here
EVERY = PICTURE + 3 * (PICTURE + VIDEO) + PICTURE  # the sheet, three videos, and D's picture

SCENE = """\
id: e03/s01
heading: EXT. CLIFF - DAY
location: loc/lighthouse
shots:
  - id: e03/s01/sh010
    duration: 2s
    description: Mira waits.
    camera: { framing: medium }
    characters: [char/mira]
    control: { first_frame: keyframe }
  - id: e03/s01/sh020
    duration: 2s
    description: Mira looks at the sea.
    camera: { framing: medium }
    characters: [char/mira]
    control: { first_frame: keyframe }
  - id: e03/s01/sh030
    duration: 2s
    description: Mira goes home.
    camera: { framing: medium }
    characters: [char/mira]
    control: { first_frame: keyframe }
  - id: e03/s01/sh040
    duration: 2s
    description: The empty cliff.
    camera: { framing: medium }
"""
E02_CUT = f"""\
cut:                          # the director's edit
  - {{ take: {A}/v1, in: 0.5s, out: 1.5s, grade: {{ warmth: 5 }} }}
  - {{ take: {B}/v1, transition: fade }}  # she turns
  - {{ take: {A}/v1, in: 2.0s, out: 3.0s }}
"""
E03_CUT = f"cut:\n  - {{ take: {C}/v1 }}\n  - {{ take: {F}/v1 }}\n"


@pytest.fixture(scope="session")
def rendered(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The files of ``path``: the first test renders them, and the others copy them."""
    return tmp_path_factory.mktemp("rendered") / "show"


@pytest.fixture
def path(client: TestClient, rendered: Path) -> str:  # noqa: F811
    """The sample show with a second episode, and takes of four shots with Mira and one without."""
    root = Path(client.post("/olf/sample").json()["path"])
    if rendered.exists():
        shutil.rmtree(root)
        shutil.copytree(rendered, root)
        return str(root)
    (root / "episodes/e03/scenes").mkdir(parents=True)
    (root / "episodes/e03/scenes/s01.yaml").write_text(SCENE)
    (root / "episodes/e03/episode.yaml").write_text(
        f"id: e03\ntitle: Day\nscenes: [e03/s01]\n{E03_CUT}"
    )
    episode = root / "episodes/e02/episode.yaml"
    episode.write_text(episode.read_text() + E02_CUT)
    for shot, kind in ((A, "video"), (B, "video"), (C, "video"), (D, "keyframe"), (F, "video")):
        body = {"path": str(root), "shot": shot, "kind": kind}
        assert client.post("/olf/render", json=body).status_code == 200
    set_take(load(root), f"{A}/v1", status="approved")
    set_select(load(root), A, keyframe="kf1", video="v1")
    shutil.copytree(root, rendered)
    return str(root)


@pytest.fixture
def spent(monkeypatch: pytest.MonkeyPatch, path: str) -> list[float]:
    """The fake models have a price from now on: what each request that ran cost."""
    real, submit, paid = Engine.catalog, MockProvider.submit, list[float]()

    def price(capability: str) -> float:
        return VIDEO if capability.endswith("2v") else PICTURE

    def priced(self: Any) -> Catalog:
        found = real(self)
        for model in found.models:
            model.pricing.amount = max(price(cap.value) for cap in model.capabilities)
        return found

    def counted(self: Any, req: Any) -> Any:
        done = submit(self, req)  # one that fails costs nothing
        paid.append(price(req.capability.value))
        return done

    monkeypatch.setattr(Engine, "catalog", priced)
    monkeypatch.setattr(MockProvider, "submit", counted)
    return paid


@pytest.fixture
def ask(client: TestClient, call: Call, path: str) -> Callable[..., dict[str, Any]]:  # noqa: F811
    """The agent proposes another look for Mira in a new thread: the tool's answer."""

    def run(changes: Any = None, **more: Any) -> dict[str, Any]:
        thread = more.pop("thread", "") or director(client, path, text="A raincoat")["thread"]
        fields = {"entry": "char/mira", "changes": changes or {"description": NEW}, "text": "Grey."}
        return call("recast", **fields | {"propose": True, "thread": thread} | more)

    return run


def post(client: TestClient, path: str, made: dict[str, Any], route: str = "", **more: Any) -> Any:  # noqa: F811
    """A request of the director: the answer's JSON, or the refusal as ``(status, reason)``."""
    body = {"path": path, "thread": made["thread"], "message": made["id"]} | more
    answer = client.post(f"/olf/recast{route}", json=body)
    done = answer.json()
    return done if answer.status_code == 200 else (answer.status_code, done["detail"])


def price(client: TestClient, path: str, made: dict[str, Any], **more: Any) -> Any:  # noqa: F811
    return post(client, path, made, dry_run=True, **more)


def confirm(client: TestClient, path: str, made: dict[str, Any], **more: Any) -> dict[str, Any]:  # noqa: F811
    """The director looks at the price and confirms it: the proposal after the renders."""
    plan = price(client, path, made, **more)
    body = {"shots": plan["chosen"], "attempt": plan["attempt"], "max_total": plan["total"]}
    return post(client, path, made, **more | body)["proposal"]  # type: ignore[no-any-return]


def use(client: TestClient, path: str, made: dict[str, Any], **more: Any) -> Any:  # noqa: F811
    now = shown(client, path, made)
    return post(client, path, made, "/use", **{"revisions": now["revisions"]} | more)


def shown(client: TestClient, path: str, made: dict[str, Any]) -> dict[str, Any]:  # noqa: F811
    """The proposal as the Studio reads it."""
    rows = [m for row in listed(client, path) for m in row["messages"] if m["id"] == made["id"]]
    return rows[0]["proposal"]  # type: ignore[no-any-return]


def activity(path: str) -> str:
    """How the thread of the proposal stands for the Activity panel."""
    done, _ = summaries([path])
    return max(proposal_waits(path, row) for row in done[path].values())


def states(proposal: dict[str, Any]) -> dict[str, str]:
    return {row["shot"]: row["state"] for row in proposal["renders"]}


def fresh(path: str, *shots: str) -> list[bool | None]:
    """Is the newest take of each shot fresh?"""
    p = load(path)
    newest = [sorted(t for t in p.of_kind("take") if t.startswith(f"{s}/"))[-1] for s in shots]
    return [stale(p, take) is False for take in newest]


def breaks(monkeypatch: pytest.MonkeyPatch, wrong: Callable[[Any], bool]) -> None:
    """The fake models refuse the requests that ``wrong`` picks."""
    real = MockProvider.submit

    def submit(self: Any, req: Any) -> Any:
        if wrong(req):
            raise RuntimeError("the model is busy")
        return real(self, req)

    monkeypatch.setattr(MockProvider, "submit", submit)


def of(shot: str, *kinds: str) -> Callable[[Any], bool]:
    """Requests for the takes of a shot."""
    names = kinds or ("kf", "v")
    return lambda req: str(req.inputs["olf_take"]).startswith(tuple(f"{shot}/{k}" for k in names))


def test_look_shows_the_entry_and_who_uses_it(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    path: str,
    spent: list[float],
) -> None:
    was, before = files(path), runs(client)
    seen = call("recast", entry="char/mira")
    assert (seen["kind"], seen["name"]) == ("character", "Mira Sol")
    assert seen["fields"]["description"] == WAS
    assert (
        "forms.ember.description" in seen["fields"]
        and "outfits.night.description" in seen["fields"]
    )
    assert {"path": "sheet", "file": "bible/characters/mira/sheet.png"} in seen["pictures"]
    # Every episode, in a cut or not, with a take or not.
    clips = {row["shot"]: row["clips"] for row in seen["used_by"]}
    assert clips == {A: 2, B: 1, C: 1, D: 0, E: 0}

    tried = call("recast", entry="char/mira", changes={"description": NEW})
    assert tried["changes"] == {"description": NEW} and tried["before"] == {"description": WAS}
    assert [row["path"] for row in tried["pictures"]] == ["sheet", "forms.ember.views.front"]
    assert [(row["shot"], row["kind"]) for row in tried["shots"]] == [
        *((shot, "video") for shot in (A, B, C)),
        (D, "keyframe"),
        (E, None),
    ]
    assert tried["price"]["total"] == pytest.approx(EVERY + PICTURE)
    # A look that only some shots have: its own picture, and not the sheet that all of them use.
    ember = call("recast", entry="char/mira", changes={"forms.ember.description": "Blue hair."})
    assert [row["shot"] for row in ember["shots"]] == [B]
    assert [row["path"] for row in ember["pictures"]] == ["forms.ember.views.front"]
    keeps = call("recast", entry="char/mira", changes={"description": NEW}, keep_pictures=True)
    assert keeps["pictures"] == []
    assert files(path) == was and runs(client) == before and listed(client, path) == [] == spent


@pytest.mark.parametrize(
    ("fields", "why"),
    [
        ({"entry": "char/nobody"}, "give entry, one of: char/mira"),
        ({"entry": "voice/mira"}, "give entry, one of"),
        ({"propose": True}, "needs changes"),
        ({"changes": {}}, "at least one field"),
        ({"changes": {"name": "Ada"}}, "name cannot change in char/mira"),
        ({"changes": {"voice": "voice/x"}}, "voice cannot change"),
        ({"changes": {"forms.summer.description": "x"}}, "cannot change"),
        ({"changes": {"description": " "}}, "must be text, not empty"),
        ({"changes": {"description": ["a"]}}, "must be text"),
        ({"changes": {"description": WAS}, "keep_pictures": True}, "change nothing"),
        ({"entry": "style", "changes": {"look.palette": "red"}}, "must be a list"),
        ({"entry": "style", "changes": {"look.palette": ["red"]}}, "palette"),
        ({"changes": {"description": NEW}, "propose": True}, "needs thread"),
    ],
)
def test_a_wrong_call_says_why_and_writes_nothing(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    path: str,
    fields: dict[str, Any],
    why: str,
) -> None:
    was = files(path)
    assert why in call("recast", **{"entry": "char/mira"} | fields)["error"]
    assert files(path) == was and listed(client, path) == []


def test_propose_confirm_use_all_and_undo(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
) -> None:
    root = Path(path)
    was, before = files(path), runs(client)
    # Without Mira's ember picture: the other test draws it.
    made = ask(agent="Claude")
    offer = {"kind": "entry", "entry": "char/mira", "changes": {"description": NEW}}
    offer |= {"before": {"description": WAS}, "shots": USERS}
    offer |= {"pictures": ["sheet", "forms.ember.views.front"]}
    assert made["proposal"] == offer
    now = shown(client, path, made)
    calculated = {"state": "open", "why": "", "renders": [], "drawn": [], "current": True}
    calculated |= {"worn": "old"}
    calculated |= {"clips": {A: 2, B: 1, C: 1, D: 0}}
    assert set(now.pop("revisions")) == {"e02", "e03"} and now == offer | calculated
    assert activity(path) == "waits"
    kept = next((root / "threads").glob("th-*.yaml")).read_text()
    assert "kind: entry" in kept and "state:" not in kept and "renders:" not in kept
    assert files(path) == was and runs(client) == before  # the agent wrote only its message

    plan = price(client, path, made)
    assert plan["total"] == pytest.approx(EVERY + PICTURE) and plan["attempt"] == 1
    assert plan["chosen"] == USERS and plan["left"] == [] and plan["unpriced"] == []
    rows = {row["shot"]: row for row in plan["shots"]}
    assert list(rows) == [*USERS, E]
    assert rows[A]["take"] == f"{A}/v1" and rows[A]["clips"] == 2 and rows[E]["take"] is None
    assert [step["node"] for step in rows[A]["plan"]] == ["keyframe", "video"]
    assert rows[A]["file"] == f"takes/{A}/kf1.png" and rows[D]["file"] == f"takes/{D}/kf1.png"
    assert [row["amount"] for row in plan["pictures"]] == [PICTURE] * 2
    assert files(path) == was and runs(client) == before and spent == []

    done = confirm(client, path, made)
    assert done["state"] == "ready" and states(done) == dict.fromkeys((A, B, C), "ready") | {
        D: "in_film"  # no clip shows it: there is nothing to put in the film
    }
    assert sum(spent) == pytest.approx(plan["total"]) and len(spent) == 2 + 7
    p = load(path)
    news = {row["shot"]: row["new_take"] for row in done["renders"]}
    assert [(row["clip"], row["old"]) for row in done["renders"]] == [
        (0, f"{A}/v1"),
        (1, f"{B}/v1"),
        (0, f"{C}/v1"),
        (None, None),
    ]
    assert news == {A: f"{A}/v2", B: f"{B}/v2", C: f"{C}/v2", D: f"{D}/kf2"}
    assert {p.docs[take].data["status"] for take in news.values()} == {"draft"}
    assert [stale(p, take) for take in news.values()] == [False] * 4
    assert stale(p, f"{A}/v1") is True and stale(p, f"{F}/v1") is False
    # The bible has the new words and pictures. Every other byte of the show stays.
    text = was[MIRA].decode().replace(WAS, f'"{NEW}"').replace("sheet.png", '"sheet-2.png"', 1)
    text = text.replace("forms/ember/front.png", '"forms/ember/front-2.png"')
    now_files = files(path)
    assert now_files[MIRA].decode() == text
    changed = {name for name in was if now_files[name] != was[name]}
    assert changed == {MIRA, "assets/lock.yaml"}
    assert SHEET in now_files and p.docs["char/mira"].data["voice"] == "voice/mira"
    sent = p.docs[f"{A}/kf2"].data["inputs"]["references"]
    assert p.lock[sent[0]]["uri"] == SHEET and p.lock[sent[0]]["source"] == "generated"
    assert client.get("/olf/project", params={"path": path}).json()["issues"] == []

    # Use all: one press, each clip of each shot. Only the take IDs change.
    cuts = {
        f"episodes/{e}/episode.yaml": files(path)[f"episodes/{e}/episode.yaml"]
        for e in ("e02", "e03")
    }
    used = use(client, path, made)
    assert used["changed"] == [A, B, C] and used["left"] == []
    assert used["proposal"]["state"] == "in_film" and activity(path) == ""
    assert used["proposal"]["renders"][0]["old"] == f"{A}/v1"  # to compare, also now
    for name, text_was in cuts.items():
        want = text_was.decode()
        for shot in (A, B, C):
            want = want.replace(f"{shot}/v1", f"{shot}/v2")
        assert files(path)[name].decode() == want
    assert load(path).docs[f"{A}/v2"].data["status"] == "draft"  # a cut approves nothing
    back = use(client, path, made, undo=True)
    assert back["changed"] == [A, B, C] and back["proposal"]["state"] == "ready"
    assert {name: files(path)[name] for name in cuts} == cuts
    # One shot, and exactly that one back.
    assert use(client, path, made, shots=[B])["changed"] == [B]
    assert states(shown(client, path, made))[A] == "ready"
    assert use(client, path, made, undo=True)["changed"] == [B]
    assert {name: files(path)[name] for name in cuts} == cuts


def test_the_picture_first_and_then_the_shots(
    client: TestClient,  # noqa: F811
    call: Call,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
) -> None:
    """The two steps of a new look (COREPRODUC-1024): a wrong idea costs one picture."""
    was, made = files(path), ask()
    plan = price(client, path, made, pictures=True)
    pictures = PICTURE * len(plan["pictures"])
    assert plan["chosen"] == [] and plan["total"] == pytest.approx(pictures) and pictures
    whole = price(client, path, made)
    body = {"pictures": True, "attempt": 1}
    refused = post(client, path, made, **body, max_total=0)
    assert refused[0] == 400 and "the price changed" in refused[1] and spent == []

    done = post(client, path, made, **body, max_total=plan["total"])["proposal"]
    assert (
        done["state"] == "drawn" and done["renders"] == [] and sum(spent) == pytest.approx(pictures)
    )
    paths = [row["path"] for row in done["drawn"]]
    assert paths == [row["path"] for row in plan["pictures"]] and "sheet" in paths
    asset = done["drawn"][0]["asset"]
    assert client.get(f"/assets/{asset}/file").status_code == 200  # the card shows it
    # The agent looks at it too, before the director decides, and at the one that the entry has.
    seen, now = call("frame", file=asset), call("frame", entry="char/mira")
    assert (seen["entry"], seen["file"]) == ("char/mira", f"asset/{asset}")
    assert seen["picture"] and now["picture"] and now["file"] != seen["file"]
    changed = {name for name, blob in files(path).items() if was.get(name) != blob}
    assert all(name.startswith("threads/") for name in changed)  # nothing in the show moved
    assert activity(path) == "waits"
    # The same press again, from another window, pays nothing.
    again = post(client, path, made, **body, max_total=plan["total"])["proposal"]
    assert again["state"] == "drawn" and sum(spent) == pytest.approx(pictures)

    rest = price(client, path, made)
    assert rest["attempt"] == 2 and all(row["made"] for row in rest["pictures"])
    assert rest["total"] == pytest.approx(whole["total"] - pictures)
    body = {"shots": rest["chosen"], "attempt": 2, "max_total": rest["total"]}
    done = post(client, path, made, **body)["proposal"]
    assert done["state"] == "ready" and sum(spent) == pytest.approx(whole["total"])
    p = load(path)
    sheet = str(p.asset_id(str(p.docs["char/mira"].data["sheet"]), Path(path) / MIRA / ".."))
    assert sheet == f"asset/{asset}"  # the picture that the director saw
    assert call("frame", entry="char/mira")["file"] == sheet
    for wrong, why in (
        ({"entry": "char/nobody"}, "vinci.olf_world lists them"),
        ({"entry": "e01"}, "no such entry"),
        ({"entry": "char/mira", "shot": A}, "give entry alone"),
    ):
        assert why in call("frame", **wrong)["error"]


def test_the_old_look_comes_back(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
) -> None:
    """Undo all changes only the film. One press gives the entry its old words and pictures again
    (COREPRODUC-1040)."""

    def back() -> tuple[int, Any]:
        body = {"path": path, "thread": made["thread"], "message": made["id"]}
        answer = client.post("/olf/recast/back", json=body)
        return answer.status_code, answer.json()

    was, made = files(path), ask()
    assert shown(client, path, made)["worn"] == "old" and back()[0] == 200  # it has it: no change
    assert files(path)[MIRA] == was[MIRA]
    done = confirm(client, path, made)
    assert done["worn"] == "new" and [row["old"] for row in done["drawn"]][0].endswith("sheet.png")
    assert [row["file"] for row in done["drawn"]][0] == SHEET
    use(client, path, made)
    use(client, path, made, undo=True)
    assert shown(client, path, made)["worn"] == "new"  # the film is as before, the entry is not
    paid = list(spent)
    for _ in range(2):  # a second press changes nothing
        code, now = back()
        assert (
            code == 200 and now["proposal"]["worn"] == "old" and now["proposal"]["state"] == "ready"
        )
    p = load(path)
    data = p.docs["char/mira"].data
    assert data["description"] == WAS and data["sheet"] == "sheet.png"
    assert data["forms"]["ember"]["views"]["front"] == "forms/ember/front.png"
    assert spent == paid and SHEET in files(path)  # no new picture, and none goes
    assert stale(p, f"{A}/v1") is False and stale(p, f"{A}/v2") is True
    assert client.get("/olf/project", params={"path": path}).json()["issues"] == []

    # The new takes go in the film with their look: they would be stale without it.
    used = use(client, path, made)["proposal"]
    assert used["worn"] == "new" and used["state"] == "in_film"
    p = load(path)
    assert stale(p, f"{A}/v2") is False and p.docs["char/mira"].data["sheet"] == "sheet-2.png"

    # Its old picture is gone, or the entry has other words now: nothing is written.
    sheet = Path(path) / "bible/characters/mira/sheet.png"
    blob = sheet.read_bytes()
    sheet.unlink()
    row = shown(client, path, made)
    assert row["drawn"][0]["old"] is None and back()[0] == 409
    sheet.write_bytes(blob)
    mira = Path(path) / MIRA
    mira.write_text(mira.read_text().replace(NEW, "Somebody else."))
    assert shown(client, path, made)["worn"] == "" and back()[0] == 409


def test_both_looks_come_back_with_no_clip_in_the_film(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
) -> None:
    """A new show has takes and no cut. **Use in film** needs a clip, so the new look had no way
    back, and the paid takes stayed stale (found in a review, 0 reports, COREPRODUC-1040)."""
    for episode in ("e02", "e03"):
        file = Path(path) / f"episodes/{episode}/episode.yaml"
        file.write_text(file.read_text().split("cut:")[0])
    made = ask()

    def back(look: str) -> tuple[int, Any]:
        body = {"path": path, "thread": made["thread"], "message": made["id"], "look": look}
        answer = client.post("/olf/recast/back", json=body)
        return answer.status_code, answer.json()

    was = files(path)
    code, why = back("new")
    assert code == 409 and "No take shows this look yet" in why["detail"] and files(path) == was
    done = confirm(client, path, made)
    assert done["worn"] == "new" and {row["clips"] for row in done["renders"]} == {0}
    paid, new = list(spent), files(path)
    takes = [row["new_take"] for row in done["renders"]]
    assert len(takes) == 4 and not any(stale(load(path), take) for take in takes)
    for look, old in (("old", True), ("old", True), ("new", False), ("new", False)):
        code, now = back(look)
        assert (code, now["proposal"]["worn"]) == (200, look)
        assert [stale(load(path), take) for take in takes] == [old] * 4
    now = files(path)
    assert spent == paid and {name for name in now if now[name] != new.get(name)} <= {MIRA}
    assert load(path).docs["char/mira"].data["sheet"] == "sheet-2.png"
    assert client.post("/olf/recast/back", json={"path": path, "look": "third"}).status_code == 422


def test_the_words_before_a_look_comes_back_count_what_the_engine_marks(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    """``swappedShots`` (apps/studio/lib/shows-world.ts) says before the press how many shots will
    be out of date, or are it only until then. It is compared with the show after the press, while
    the film plays the old takes, the new ones and none, with nothing approved and with new takes
    approved."""
    seen: list[dict[str, Any]] = []

    def project() -> dict[str, Any]:
        return dict(client.get("/olf/project", params={"path": path}).json())

    def turn(state: str) -> None:
        """Both looks back, one after the other."""
        for look in ("old", "new"):
            before, offer = project(), shown(client, path, made)
            assert offer["worn"] != look
            body = {"path": path, "thread": made["thread"], "message": made["id"], "look": look}
            assert client.post("/olf/recast/back", json=body).status_code == 200
            seen.append({"state": state, "before": before, "look": offer, "after": project()})

    made = ask()
    confirm(client, path, made)
    turn("the film plays the old takes")
    use(client, path, made)
    turn("the film plays the new takes")
    for row in shown(client, path, made)["renders"]:
        set_take(load(path), row["new_take"], status="approved")
        kind = "video" if row["new_take"].split("/")[-1].startswith("v") else "keyframe"
        set_select(load(path), row["shot"], **{kind: row["new_take"].split("/")[-1]})
    turn("the new takes are approved")
    for episode in ("e02", "e03"):
        file = Path(path) / f"episodes/{episode}/episode.yaml"
        file.write_text(file.read_text().split("cut:")[0])
    turn("no film")
    file = Path(path).parent / "seen.json"
    file.write_text(json.dumps(seen))
    code = f"""
import {{ readFileSync }} from "node:fs";
const {{ shotState }} = await import("./apps/studio/lib/shows.ts");
const old = (from, to, id) => shotState(from, id) === "fresh" && shotState(to, id) === "stale";
const turned = (from, to) => Object.keys(from.shots).filter((id) => old(from, to, id)).length;
const pair = ({{ before, look, after }}) =>
  [swappedShots(before, look), {{ aged: turned(before, after), fresh: turned(after, before) }}];
console.log(JSON.stringify(JSON.parse(readFileSync({json.dumps(str(file))}, "utf8")).map(pair)));
"""
    proc = run_ts("apps/studio/lib/shows-world.ts", ["swappedShots"], code)
    assert proc.returncode == 0, proc.stderr
    for row, (said, true) in zip(seen, json.loads(proc.stdout), strict=True):
        assert said == true, (row["state"], row["look"]["worn"])
    assert {said["aged"] for said, _ in json.loads(proc.stdout)} - {0}  # it is no empty comparison


def test_another_picture_from_the_words_of_now(
    client: TestClient,  # noqa: F811
    path: str,
    spent: list[float],
    ask: Callable[..., dict[str, Any]],
) -> None:
    """A person gave her picture and changed her words: the takes and the picture follow them."""
    made = ask({"description": WAS})
    assert made["changes"] == made["before"] == {"description": WAS}
    whole = EVERY + PICTURE  # she has two pictures: the sheet, and one of her form
    assert made["price"]["total"] == pytest.approx(whole) and made["proposal"]["shots"] == USERS
    old = (Path(path) / MIRA).read_text()
    plan = price(client, path, made, pictures=True)
    assert plan["total"] == pytest.approx(2 * PICTURE)
    post(client, path, made, pictures=True, attempt=plan["attempt"], max_total=plan["total"])
    now = shown(client, path, made)
    assert (now["state"], now["worn"], len(spent)) == ("drawn", "old", 2)
    assert (Path(path) / MIRA).read_text() == old
    confirm(client, path, made)
    now = shown(client, path, made)
    assert (now["state"], now["worn"], sum(spent)) == ("ready", "new", pytest.approx(whole))
    assert (Path(path) / SHEET).is_file() and fresh(path, A, B, C) == [True] * 3
    assert price(client, path, made)["total"] == 0  # nothing is left to pay
    back = post(client, path, made, "/back")["proposal"]
    assert back["worn"] == "old" and load(path).docs["char/mira"].data["sheet"] == "sheet.png"


def test_another_picture_after_a_new_look(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    """A third picture, with the words of the new look: it is neither look, and it stays."""
    made = ask()
    confirm(client, path, made)
    mira = Path(path) / MIRA
    (mira.parent / "own.png").write_bytes((mira.parent / "sheet.png").read_bytes() + b"0")
    mira.write_text(mira.read_text().replace('"sheet-2.png"', "own.png"))
    assert shown(client, path, made)["worn"] == ""


def test_a_picture_that_fails_says_why(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made = ask()
    with monkeypatch.context() as broken:
        breaks(broken, lambda req: "Redraw this reference picture" in str(req.inputs))
        plan = price(client, path, made, pictures=True)
        body = {"pictures": True, "attempt": plan["attempt"], "max_total": plan["total"]}
        done = post(client, path, made, **body)["proposal"]
    assert done["state"] == "failed" and "busy" in done["why"] and done["drawn"] == []
    plan = price(client, path, made, pictures=True)
    body = {"pictures": True, "attempt": plan["attempt"], "max_total": plan["total"]}
    assert post(client, path, made, **body)["proposal"]["state"] == "drawn"


def test_the_director_leaves_shots_out(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
) -> None:
    made = ask(keep_pictures=True)
    plan = price(client, path, made, shots=[A, D])
    assert plan["total"] == pytest.approx(PICTURE + VIDEO + PICTURE)
    assert (plan["chosen"], plan["left"]) == ([A, D], [B, C])
    assert len(plan["shots"]) == 5  # they stay in the list, with their price
    assert price(client, path, made, shots=[])["total"] == 0
    assert price(client, path, made, shots=[F]) == (
        409,
        f"{F} has nothing to render now. Check the price again",
    )
    done = confirm(client, path, made, shots=[A, D])
    assert states(done) == {A: "ready", D: "in_film"} and sum(spent) == pytest.approx(plan["total"])
    assert fresh(path, A, B, C, D) == [True, False, False, True]
    # The others can still get the new look, at their own price.
    more = price(client, path, made)
    assert more["chosen"] == [B, C] and more["total"] == pytest.approx(2 * (PICTURE + VIDEO))
    assert states(confirm(client, path, made))[C] == "ready"
    assert fresh(path, A, B, C, D) == [True] * 4


def test_a_price_that_goes_up_and_a_wrong_confirm(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, was, before = ask(), files(path), runs(client)
    seen = price(client, path, made)
    body = {"attempt": 1, "max_total": seen["total"]}
    with monkeypatch.context() as patch:
        real = Engine.catalog

        def dearer(self: Any) -> Any:
            found = real(self)
            for model in found.models:
                model.pricing.amount += 0.01
            return found

        patch.setattr(Engine, "catalog", dearer)
        status, why = post(client, path, made, **body)
        assert status == 400 and "the price changed: these renders cost" in why
    for wrong in ({"attempt": 1}, {"max_total": 9}):
        status, why = post(client, path, made, **wrong)
        assert status == 400 and "send max_total and attempt" in why
    status, why = post(client, path, made, shots=[], **body)
    assert status == 400 and "choose at least one shot" in why
    assert (
        client.post("/olf/recast", json={"path": path} | body | {"max_total": -1}).status_code
        == 422
    )
    assert files(path) == was and runs(client) == before and spent == []
    assert shown(client, path, made)["state"] == "open" and not CONFIRMING


def test_two_presses_start_one_job(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made, other = ask(), ask({"outfits.night.description": "A red robe."})
    plan = price(client, path, made)
    body = {"attempt": plan["attempt"], "max_total": plan["total"]}
    started, go, answers = threading.Event(), threading.Event(), list[Any]()

    def slow(req: Any) -> bool:
        started.set()
        assert go.wait(30)
        return of(C)(req)  # one shot fails: a late second press must not try it again

    breaks(monkeypatch, slow)
    first = threading.Thread(target=lambda: answers.append(post(client, path, made, **body)))
    first.start()
    assert started.wait(30)
    second = post(client, path, made, **body)["proposal"]  # at once: it does not wait
    assert second["state"] == "rendering" == shown(client, path, made)["state"]
    assert price(client, path, made)["proposal"]["state"] == "rendering"
    # The show names the shots that wait too, so no page offers one of them.
    renders = client.get("/olf/project", params={"path": path}).json()["renders"]
    assert {row["shot"] for row in renders} == set(plan["chosen"]) and len(renders) > 1
    # The renders of two entries would make each other stale: one at a time.
    status, why = post(client, path, other, attempt=1, max_total=9)
    assert status == 409 and "Another new look renders now" in why
    go.set()
    first.join(60)
    done = answers[0]["proposal"]
    assert states(done) == {A: "ready", B: "ready", C: "failed", D: "in_film"}
    paid, count = sum(spent), runs(client)
    late = post(client, path, made, **body)["proposal"]  # the same press, sent again
    assert late == done and sum(spent) == paid and runs(client) == count


def test_the_notes_load_at_the_moment_a_confirm_starts(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The runtime accepts a run a moment before the run has its record: the notes answered 500."""
    made = ask()
    engine = client.app.state.engine  # type: ignore[attr-defined]
    accept, seen = engine.accept_run, list[str]()

    def accepted(*args: Any, **kwargs: Any) -> Any:
        run = accept(*args, **kwargs)
        rows = [m for row in threads(path, engine=engine) for m in row["messages"]]
        seen.extend(m["proposal"]["state"] for m in rows if m["id"] == made["id"])
        return run

    monkeypatch.setattr(engine, "accept_run", accepted)
    confirm(client, path, made)
    assert seen and set(seen) == {"rendering"}


@pytest.mark.parametrize("broken", ["sheet", "shots"])
def test_a_job_that_makes_no_take_leaves_the_show_as_it_was(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
    monkeypatch: pytest.MonkeyPatch,
    broken: str,
) -> None:
    made, was = ask(), files(path)
    total = price(client, path, made)["total"]
    with monkeypatch.context() as patch:
        picture = f"{made['id']}/"
        breaks(
            patch,
            lambda req: str(req.inputs["olf_take"]).startswith(picture) == (broken == "sheet"),
        )
        done = confirm(client, path, made)
    assert done["state"] == "failed" and set(states(done).values()) == {"failed"}
    why = {row["why"] for row in done["renders"]}
    if broken == "sheet":  # no shot renders with a picture that shows the old look
        assert why == {"A reference picture was not drawn: the model is busy"} and spent == []
    else:
        assert why == {"the model is busy"} and spent == [PICTURE] * 2
    assert files(path) == was
    # Again: the two reference pictures that are drawn already cost nothing.
    again = price(client, path, made)
    assert again["attempt"] == 2 and again["total"] == pytest.approx(total - sum(spent))
    assert confirm(client, path, made)["state"] == "ready"
    assert sum(spent) == pytest.approx(total) and SHEET in files(path)


def test_a_part_failure_keeps_what_is_made_and_a_retry_pays_for_the_rest(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made = ask()
    total = price(client, path, made)["total"]
    with monkeypatch.context() as patch:
        # B gets its picture and no video, C gets nothing.
        breaks(patch, lambda req: of(B, "v")(req) or of(C)(req))
        done = confirm(client, path, made)
    assert done["state"] == "ready"
    assert states(done) == {A: "ready", B: "failed", C: "failed", D: "in_film"}
    assert fresh(path, A, D) == [True, True] and "the model is busy" in done["renders"][1]["why"]
    assert not (Path(path) / f"takes/{B}/kf2.yaml").exists()
    # What is made can go in the film now.
    assert use(client, path, made)["changed"] == [A]
    assert shown(client, path, made)["state"] == "failed"
    kept = {name: blob for name, blob in files(path).items() if name.startswith(f"takes/{A}/")}
    again = price(client, path, made)
    assert again["chosen"] == [B, C] and again["pictures"] == []
    rows = {row["shot"]: row for row in again["shots"]}
    assert rows[A]["new_take"] == f"{A}/v2" and rows[A]["total"] == 0
    # B's picture is paid. The answer says so, and the price does not have it.
    assert [(step["amount"], step.get("made")) for step in rows[B]["plan"]] == [
        (0, True),
        (VIDEO, None),
    ]
    assert again["total"] == pytest.approx(VIDEO + PICTURE + VIDEO) == total - sum(spent)
    text = files(path)[MIRA]
    done = confirm(client, path, made)
    assert states(done) == {A: "in_film", B: "ready", C: "ready", D: "in_film"}
    assert sum(spent) == pytest.approx(total) and fresh(path, A, B, C, D) == [True] * 4
    now = files(path)
    assert now[MIRA] == text and {name: now[name] for name in kept} == kept


def test_a_restart_in_the_middle_loses_nothing(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made = ask()
    engine = client.app.state.engine  # type: ignore[attr-defined]
    plan = price(client, path, made)
    body = {"attempt": 1, "max_total": plan["total"], "shots": plan["chosen"]}

    class Killed(BaseException):
        """The process ends: nothing after this point runs."""

    def dies(when: Callable[[str], bool]) -> None:
        real = olf_render.record_parked

        def record(eng: Any, run_id: str) -> Any:
            olf = eng.store.get_run(run_id)["olf"]
            if when(olf["job"]["shot"]):
                raise Killed
            return real(eng, run_id)

        crash.setattr(olf_render, "record_parked", record)

    with monkeypatch.context() as crash:
        dies(lambda shot: shot == B)
        with pytest.raises(Killed):
            recast.confirm(load(path), made["thread"], made["id"], engine=engine, **body)
    paid = sum(spent)
    again = TestClient(create_app(Engine(tmp_path / "home")))
    lost = shown(again, path, made)
    # A is there. B is paid and comes in with the next load. C and D did not start.
    assert states(lost) == {A: "ready", B: "rendering", C: "failed", D: "failed"}
    assert "Vinci stopped before this shot" in lost["renders"][2]["why"]
    assert post(again, path, made, **body)["proposal"]["state"] == "rendering"
    again.get("/olf/project", params={"path": path})
    lost = shown(again, path, made)
    assert states(lost) == {A: "ready", B: "ready", C: "failed", D: "failed"}
    assert fresh(path, A, B) == [True, True]
    late = post(again, path, made, **body)["proposal"]  # the browser sends the old press again
    assert late == lost and sum(spent) == paid
    rest = price(again, path, made)
    assert rest["chosen"] == [C, D] and rest["total"] == pytest.approx(plan["total"] - paid)
    assert confirm(again, path, made)["state"] == "ready"
    assert sum(spent) == pytest.approx(plan["total"]) and fresh(path, A, B, C, D) == [True] * 4


def test_a_restart_before_the_first_take_is_written(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The entry's file gets its words with the first take, also when the next start writes it."""
    made, was = ask(), files(path)
    engine = client.app.state.engine  # type: ignore[attr-defined]

    class Killed(BaseException):
        """The process ends."""

    def killed(*_: Any) -> Any:
        raise Killed

    body = {"attempt": 1, "max_total": 0, "shots": [A]}
    with monkeypatch.context() as crash:
        crash.setattr(olf_render, "record_parked", killed)
        with pytest.raises(Killed):
            recast.confirm(load(path), made["thread"], made["id"], engine=engine, **body)
    assert files(path) == was
    again = TestClient(create_app(Engine(tmp_path / "home")))
    again.get("/olf/project", params={"path": path})
    assert load(path).docs["char/mira"].data["description"] == NEW and SHEET in files(path)
    assert states(shown(again, path, made)) == {A: "ready"} and fresh(path, A) == [True]


def test_an_edit_during_the_job_stays_and_stops_it(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made = ask(keep_pictures=True)

    def edit(**fields: str) -> None:
        body = {"path": path, "entry": "char/mira", **fields}
        assert client.patch("/olf/entry", json=body).status_code == 200

    def meanwhile(req: Any) -> bool:
        if of(B, "v")(req):
            edit(description="My words.")
        if of(A, "v")(req):
            edit(name="Mira S.")  # other words of the entry: this proposal does not touch them
        return False

    breaks(monkeypatch, meanwhile)
    done = confirm(client, path, made)
    p = load(path)
    assert p.docs["char/mira"].data["description"] == "My words."
    assert p.docs["char/mira"].data["name"] == "Mira S."
    assert done["state"] == "stale" and states(done) == {
        A: "ready",
        B: "ready",
        C: "failed",
        D: "failed",
    }
    assert "changed during the render" in done["renders"][2]["why"]
    assert len(spent) == 4  # nothing more was started
    assert stale(p, f"{A}/v2") is True and p.docs[f"{B}/v2"].data["status"] == "draft"
    status, why = price(client, path, made)
    assert status == 409 and "char/mira changed after this proposal" in why


def test_an_edit_before_the_first_take_writes_nothing_in_the_entry(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    made = ask()
    sheet = Path(path) / "bible/characters/mira/sheet.png"
    front = sheet.with_name("forms") / "ember/front.png"

    def meanwhile(req: Any) -> bool:
        if of(A, "v")(req):
            sheet.write_bytes(front.read_bytes())  # the director puts another sheet there
        return False

    breaks(monkeypatch, meanwhile)
    was = files(path)[MIRA]
    done = confirm(client, path, made)
    assert files(path)[MIRA] == was and SHEET not in files(path)
    assert states(done) == {A: "ready", B: "failed", C: "failed", D: "failed"}
    assert fresh(path, A) == [False]


def test_the_state_follows_the_entry_and_the_newest_proposal(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    first = ask()
    place = ask({"description": "A dark tower."}, entry="loc/lighthouse", thread=first["thread"])
    assert shown(client, path, first)["current"] is True  # another entry
    second = ask({"description": "Mira in blue."}, thread=first["thread"])
    assert shown(client, path, first)["current"] is False
    status, why = price(client, path, first)
    assert status == 409 and "A newer change of this entry" in why
    body = {"path": path, "entry": "char/mira", "description": "My words."}
    assert client.patch("/olf/entry", json=body).status_code == 200
    assert shown(client, path, second)["state"] == "stale"
    assert shown(client, path, place)["state"] == "open"


def test_two_entries_of_one_shot(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
    spent: list[float],
) -> None:
    """The second change renders with the first one, and says that it makes those takes stale."""
    look = ask(keep_pictures=True)
    place = ask({"description": "A dark tower."}, entry="loc/lighthouse", keep_pictures=True)
    confirm(client, path, look, shots=[A, C])
    assert fresh(path, A, C) == [True, True]
    use(client, path, look)
    plan = price(client, path, place)
    assert plan["chosen"] == [*USERS, F] and plan["shots"][0]["take"] == f"{A}/v2"
    confirm(client, path, place, shots=[A])
    p = load(path)
    prompt = p.docs[f"{A}/kf3"].data["provenance"]["prompt"]
    assert "grey raincoat" in prompt and "A dark tower" in prompt
    assert fresh(path, A, C) == [True, False]
    assert use(client, path, place)["changed"] == [A]
    assert load(path).docs["e02"].data["cut"][0]["take"] == f"{A}/v3"
    assert states(shown(client, path, look))[A] == "ready"  # its take is not the one in the film
    use(client, path, place, undo=True)  # exactly that change: the take of the first proposal
    assert load(path).docs["e02"].data["cut"][0]["take"] == f"{A}/v2"


def test_use_in_film_checks_the_cut_and_leaves_out_what_does_not_fit(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    made = ask(keep_pictures=True)
    confirm(client, path, made)
    root, seen = Path(path), shown(client, path, made)["revisions"]
    assert set(seen) == {"e02", "e03"}
    late = {"path": path, "episode": "e03", "clip": 0, "fields": {"transition": "fade"}}
    assert client.patch("/olf/cut", json=late).status_code == 200
    was = files(path)
    status, why = use(client, path, made, revisions=seen)
    assert status == 409 and "The cut changed" in why and files(path) == was  # e02 too
    take = root / f"takes/{A}/v2.yaml"  # this one came out too short for the second clip
    text = take.read_text()
    length = str(load(path).docs[f"{A}/v2"].data["duration"])
    take.write_text(text.replace(f"duration: {length}", "duration: 1.5s", 1))
    done = use(client, path, made)
    assert done["changed"] == [B, C]
    (left,) = done["left"]
    assert left["shot"] == A and "does not fit v2 (1.5 s long)" in left["why"]
    assert states(done["proposal"])[A] == "ready"
    assert [row["take"] for row in load(path).docs["e02"].data["cut"]] == [
        f"{A}/v1",
        f"{B}/v2",
        f"{A}/v1",
    ]
    # A clip that the director set by hand after that: Undo does not touch it.
    cut = {"path": path, "episode": "e02", "clip": 1, "fields": {"take": f"{B}/v1"}}
    assert client.patch("/olf/cut", json=cut).status_code == 200
    assert use(client, path, made, undo=True)["changed"] == [C]
    status, why = use(client, path, made, undo=True)
    assert status == 400 and "no clip plays a new take" in why


def test_a_spend_limit_stops_the_job_for_the_cost_page(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    made, was = ask(keep_pictures=True), files(path)
    engine = client.app.state.engine  # type: ignore[attr-defined]
    engine.update_settings(require_approval_over=-1)
    waits = confirm(client, path, made)
    assert waits["state"] == "rendering" and "Cost page" in waits["why"] and files(path) == was
    assert states(waits) == {A: "rendering", B: "failed", C: "failed", D: "failed"}
    assert "spend limit" in waits["renders"][1]["why"]
    assert waits["renders"][0]["run"] == waits["run"]
    client.post(f"/runs/{waits['run']}/approve")
    done = shown(client, path, made)
    assert states(done)[A] == "ready" and done["state"] == "ready" and fresh(path, A) == [True]
    assert load(path).docs["char/mira"].data["description"] == NEW


def test_the_style_of_the_show(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    """Lists and folded texts change in their own place, and the comments stay."""
    made = ask({"look.palette": ["#101010", "#eeeeee"], "look.grade": "Cold."}, entry="style")
    assert made["proposal"]["shots"] == [*USERS, F] and made["proposal"]["pictures"] == [
        "references.0"
    ]
    was = files(path)["bible/style.yaml"].decode()
    confirm(client, path, made, shots=[F])
    old = load(path).docs["style"].data
    want = was.replace('["#1b2a3a", "#e8c07d", "#c44b3a"]', '["#101010", "#eeeeee"]')
    want = want.replace("teal shadows, warm highlights, low contrast", '"Cold."')
    asset = was.split("references: [")[1].split("]")[0]
    assert files(path)["bible/style.yaml"].decode() == want.replace(asset, '"style/mood-2.png"')
    assert old["references"] == ["style/mood-2.png"] and fresh(path, F, A) == [True, False]


def test_the_text_of_an_entry() -> None:
    text = "a: 1\nlook:\n  one: >\n    Two\n    lines\n\n  # why\n  two:\n    - x\n    - y\nrefs: [p.png]\n"
    want = 'a: 1\nlook:\n  one: "é"\n\n  # why\n  two: ["z"]\nrefs: ["q.png"]\n'
    assert recast.entry_text(text, {"look.one": "é", "look.two": ["z"], "refs.0": "q.png"}) == want
    with pytest.raises(recast.OlfError, match=r"no place for form\.three"):
        recast.entry_text(text, {"form.three": "x"})


NEW_FIELD = {
    "look:\n  a: x  # as it is\n# The list\nb: [c]\n": (
        'look:\n  a: x  # as it is\n  new: "y"\n# The list\nb: [c]\nall: ["z"]\n'
    ),
    "look: { a: x }\nb:\n  - c\n  - d  # last": (
        'look: { a: x, "new": "y" }\nb:\n  - c\n  - d  # last\nall: ["z"]'
    ),
    "b: 1\nlook:\n  a: >-\n    x\n    x\n\n  # why\n": (
        'b: 1\nlook:\n  a: >-\n    x\n    x\n  new: "y"\nall: ["z"]\n\n  # why\n'
    ),
    "look:\n  a: x\n  c:\nb: 1\n": 'look:\n  a: x\n  c:\n  new: "y"\nb: 1\nall: ["z"]\n',
    '{"b": 1, "look": {"a": "x"}}': '{"b": 1, "look": {"a": "x", "new": "y"}, "all": ["z"]}',
}


@pytest.mark.parametrize("text", NEW_FIELD)
def test_a_new_field_in_the_text_of_an_entry(text: str) -> None:
    """It comes after the last field of its group, and each other byte stays."""
    assert recast.entry_text(text, {"look.new": "y", "all": ["z"]}) == NEW_FIELD[text]
    # And out again (``put_back``): only the last line end can be another one.
    out = recast.entry_text(NEW_FIELD[text], {"look.new": None, "all": None})
    assert out.rstrip("\n") == text.rstrip("\n")
    assert recast.entry_text(text, {"look.none": None}) == text


def test_a_proposed_entry_in_a_thread_file(
    client: TestClient,  # noqa: F811
    path: str,
    ask: Callable[..., dict[str, Any]],
) -> None:
    """A thread from somebody else: a damaged proposal does not open, and names no other file."""
    made = ask()
    file = next((Path(path) / "threads").glob("th-*.yaml"))
    text = file.read_text()
    for old, new in (
        ("entry: char/mira", "entry: ../../etc"),
        ("entry: char/mira", "entry: voice/mira"),
        (A, "../../x"),
        ("description:", "voice:"),
    ):
        assert old in text
        file.write_text(text.replace(old, new))
        assert listed(client, path) == []
    file.write_text(text)
    assert shown(client, path, made)["state"] == "open"


def test_an_agent_in_a_thread_proposes_and_cannot_confirm(
    show: Show,  # noqa: F811
    note: Callable[..., str],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    agent, folder, _home = show
    key = (str(Path(folder).resolve()), note("A raincoat"))
    wait(show, key[1])
    turn = olf_agents.Turn(*key, "cursor_agent", state="working")
    monkeypatch.setitem(olf_agents._TURNS, key, turn)
    headers = {"authorization": f"Bearer {turn.token}"}
    params = {
        "entry": "char/mira",
        "changes": {"description": NEW},
        "text": "Grey.",
        "propose": True,
    }
    call_ = {"name": "vinci.olf_recast", "arguments": params}
    rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": call_}
    result = agent.post("/mcp/thread", json=rpc, headers=headers).json()["result"]
    made = json.loads(result["content"][0]["text"])
    assert made["thread"] == key[1] and turn.answered  # the thread of its own turn
    body = {"path": folder, "thread": made["thread"], "message": made["id"]}
    was = files(folder)
    asks = [("", {"dry_run": True}), ("", {"attempt": 1, "max_total": 9})]
    asks += [("/use", {"revisions": {}}), ("/use", {"revisions": {}, "undo": True})]
    for bridge, refused in (("bridge", 401), ("", 403)):  # with the daemon's own token, and none
        monkeypatch.setenv("VINCI_BRIDGE_TOKEN", bridge)
        for route, fields in asks:
            sent = agent.post(f"/olf/recast{route}", json=body | fields, headers=headers)
            assert sent.status_code == refused, (bridge, route)
    assert files(folder) == was
