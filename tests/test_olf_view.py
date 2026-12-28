"""An agent shows the director a place in the open director view, and reads what is on the screen
(vinci_daemon.olf_view, ``vinci.olf_view``, COREPRODUC-861)."""

from __future__ import annotations

import json
import re
import subprocess
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Any

import httpx
import pytest
from vinci_daemon import olf_view
from vinci_mcp import olf_tools
from vinci_olf import OlfError, load
from vinci_olf.edit import set_cut, set_take
from vinci_olf.marks import place
from vinci_olf.threads import post

from test_olf_agents import SHOT, Show, note, show  # noqa: F401 - fixtures
from test_olf_team import Ask, ask, mcp, quiet, rows, said, until  # noqa: F401 - fixtures
from ts_module import run_ts

SCENE = "episodes/e02/scenes/s03.yaml"

Page = Callable[..., Any]


@pytest.fixture(autouse=True)
def fast(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(olf_view, "_TABS", {})
    monkeypatch.setattr(olf_view, "ANSWER", 30.0)  # the pages here answer: a slow computer has time


@pytest.fixture
def page(show: Show) -> Page:  # noqa: F811
    """One report of an open director view: the move that waits for it."""
    client, path, _home = show
    count = 0

    def report(tab: str = "a", at: str = "", **body: Any) -> Any:
        nonlocal count
        count += 1
        screen = {"episode": "e02", "at": at} | body.pop("screen", {})
        sent = {"path": path, "tab": tab, "n": count, "screen": screen} | body
        got = client.post("/olf/view", json=sent)
        assert got.status_code == 200, got.text
        return got.json()["move"]

    return report


def take_of(path: str) -> str:
    return next(k for k in load(path).of_kind("take") if k.startswith(SHOT))


def moving(client: httpx.Client, page: Page, tab: str = "a", **args: Any) -> tuple[Any, Any]:
    """Call the tool, and report as the page does until a move comes: the call and the move."""
    with ThreadPoolExecutor() as pool:
        call: Future[Any] = pool.submit(mcp, client, "view", **args)
        for _ in range(200):
            if move := page(tab):
                page(tab, done=move["id"], result="moved")
                return call.result(), move
            if call.done():
                return call.result(), None
        raise AssertionError("no move")


def test_a_move_goes_to_each_kind_of_place(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    take = take_of(path)
    set_cut(load(path), "e02", [{"take": take}])
    page()
    for asked, want in (
        ({"episode": "e02"}, {"episode": "e02", "at": ""}),
        ({"shot": SHOT}, {"episode": "e02", "at": SHOT}),
        ({"take": take}, {"episode": "e02", "at": SHOT, "take": take}),
        (
            {"shot": SHOT, "take": take.rsplit("/", 1)[1]},
            {"episode": "e02", "at": SHOT, "take": take},
        ),
        ({"episode": "e02", "time": 1.5}, {"episode": "e02", "at": "cut", "time": 1.5}),
        (
            {"episode": "e02", "play": True},
            {"episode": "e02", "at": "cut", "time": 0, "play": True},
        ),
    ):
        said_, move = moving(client, page, path=path, agent="Claude Code", **asked)
        assert said_["state"] == "moved" and said_["place"] == want == move["place"], asked
        assert move["by"] == "Claude Code"
        assert "work" not in said_


def test_a_thread_brings_the_shot_that_it_cites(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    p = load(path)
    take = take_of(path)
    cite = {"take": take, "output": p.docs[take].data["output"], "kind": "keyframe"}
    body = {"path": path, "parts": [{"cite": 1}], "cites": [cite | {"time": 0, "until": 0}]}
    thread = client.post("/olf/threads", json=body).json()["thread"]
    page()
    answer, _move = moving(client, page, path=path, thread=thread)
    assert answer["place"] == {"thread": thread, "episode": "e02", "at": SHOT}
    assert answer["url"].endswith(f"/direct/{SHOT}/{thread}")  # partRoute in lib/shows.ts
    # A helper's thread cites nothing: it is on the page of the thread that started it.
    by = {"role": "agent", "name": "Cursor Agent", "thread": thread}
    parent = {"thread": thread, "agent": "Cursor Agent"}
    helper = post(load(path), by=by, text="Check it", started_by=parent)
    assert place(load(path), thread=helper["thread"])["at"] == SHOT
    alone = client.post("/olf/threads", json={"path": path, "text": "Warmer"}).json()["thread"]
    # One that cites no shot has its own page (COREPRODUC-872), and the page says so.
    answer, _move = moving(client, page, path=path, thread=alone)
    assert answer["place"] == {"thread": alone, "episode": "", "at": "thread"}
    assert answer["url"].endswith(f"/direct/thread/{alone}")
    page(screen={"episode": "e01", "at": "thread", "thread": alone})
    seen = mcp(client, "view", path=path)
    assert (seen["page"], seen["thread"], seen.get("shot")) == ("thread", alone, None)


def test_a_place_that_the_show_does_not_have(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    page()
    for asked, words in (
        ({"shot": "e02/s99/sh999"}, "no such shot"),
        ({"shot": f"{SHOT}/../sh015"}, "no such shot"),
        ({"episode": "e99"}, "no such episode"),
        ({"episode": "e99", "time": 1}, "e99"),
        ({"episode": "e02", "time": 1}, "no cut yet"),
        ({"take": f"{SHOT}/v99"}, "v99"),
        ({"thread": "th-20260101-000000-00000000"}, "no thread"),
        ({"thread": "x", "shot": SHOT}, "alone"),
        ({"shot": SHOT, "episode": "e02"}, "not both"),
        ({"time": 2}, "no such shot"),
        ({"play": True}, "play goes with"),
        ({"play": False}, "play goes with"),
    ):
        assert words in mcp(client, "view", path=path, **asked)["error"], asked
    assert page() is None  # nothing went to the page
    assert "error" in mcp(client, "view", path=str(Path(path).parent), shot=SHOT)


def test_a_rejected_take_is_not_on_the_page(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    take = take_of(path)
    page()
    set_take(load(path), take, status="rejected")
    assert "rejected" in mcp(client, "view", path=path, take=take)["error"]


def test_the_new_keyframe_of_a_stale_shot_is_on_the_page(show: Show, page: Page) -> None:  # noqa: F811
    """While each video of a shot is stale, its page shows the keyframe of the next one, and an agent
    can go there: one rule in two places, ``reviewTakes`` in lib/shows.ts and ``_shown`` in marks.py
    (COREPRODUC-981)."""
    client, path, _home = show

    def send(verb: str, url: str, **body: Any) -> Any:
        got = client.request(verb, f"/olf/{url}", json={"path": path, "shot": SHOT} | body)
        assert got.status_code == 200, got.text
        return got.json()

    def new_words(text: str) -> list[str]:
        """Change the shot, and press **Re-render stale**: the new takes."""
        send("PATCH", "shot", fields={"description": text})
        return list(send("POST", "batch", episode="e02", mode="stale", max_total=0)["takes"])

    def choose(name: str) -> None:
        send("PATCH", "take", take=f"{SHOT}/{name}", status="approved")
        send("PATCH", "select", choices={"keyframe": name})

    def on_page() -> list[str]:
        """The names of the takes that the page shows: the engine must open the same ones."""
        data = client.get("/olf/project", params={"path": path}).json()
        small = json.dumps({"shots": {SHOT: data["shots"][SHOT]}, "takes": data["takes"]})
        code = f"console.log(JSON.stringify(reviewTakes({small}, '{SHOT}').map((t) => t.id)))"
        proc = run_ts("apps/studio/lib/shows.ts", ["reviewTakes"], code)
        assert proc.returncode == 0, proc.stderr
        seen, p, opened = json.loads(proc.stdout), load(path), []
        for take in data["shots"][SHOT]["takes"]:
            try:
                opened.append(place(p, take=take)["take"])
            except OlfError as exc:
                assert "does not show" in str(exc)
        assert sorted(opened) == sorted(seen)
        return [take.rsplit("/", 1)[1] for take in seen]

    send("POST", "render", kind="video")  # nobody chose a keyframe: it draws one first
    assert on_page() == ["v1"]
    assert new_words("Mira waits.") == [f"{SHOT}/kf3"]
    assert on_page() == ["kf3", "v1"]
    choose("kf3")
    assert on_page() == ["kf3", "v1"]
    assert send("POST", "batch", episode="e02", mode="stale", max_total=0)["takes"] == [
        f"{SHOT}/v2"
    ]
    assert on_page() == ["v2", "v1"]
    assert new_words("Mira runs.") == [f"{SHOT}/kf4"]  # now the chosen keyframe is stale too
    assert on_page() == ["kf4", "v2", "v1"]
    page()
    said_, move = moving(client, page, path=path, take=f"{SHOT}/kf4")
    assert (said_["state"], move["place"]["take"]) == ("moved", f"{SHOT}/kf4")
    # A call with a shot alone still gets its newest video, as the tool says.
    assert mcp(client, "frame", path=path, shot=SHOT)["take"] == f"{SHOT}/v2"
    send("PATCH", "take", take=f"{SHOT}/kf4", status="rejected")
    assert on_page() == ["v2", "v1"]


@pytest.mark.parametrize(
    ("file", "old", "new"),
    [
        (SCENE, "camera: ", "camera: x # "),
        (SCENE, "description: Mira looks up", "select: x\n    description: Mira looks up"),
        (SCENE, "location: ", "location: loc/gone # "),
        (f"takes/{SHOT}/v1.yaml", "inputs:\n  first_frame: ", "inputs: x # "),
    ],
)
def test_an_error_in_a_file_leaves_the_videos(
    show: Show,  # noqa: F811
    file: str,
    old: str,
    new: str,
) -> None:
    """Nobody knows what is stale then, so the page of the shot has its videos, as in the Studio."""
    client, path, _home = show
    body = {"path": path, "shot": SHOT, "kind": "video"}
    assert client.post("/olf/render", json=body).status_code == 200
    broken = Path(path, file)
    text = broken.read_text()
    assert old in text
    broken.write_text(text.replace(old, new, 1))
    assert mcp(client, "frame", path=path, shot=SHOT)["take"] == f"{SHOT}/v1"
    assert place(load(path), take=f"{SHOT}/v1")["take"] == f"{SHOT}/v1"


def test_it_only_shows(show: Show, page: Page) -> None:  # noqa: F811
    """No argument can approve, spend, settle or change the film, and a call writes no file."""
    client, path, _home = show
    page()
    for word in ("approve", "settle", "accept", "render", "max_cost", "status", "url"):
        error = mcp(client, "view", path=path, shot=SHOT, **{word: True})["error"]
        assert f"it has no {word}. The director" in error

    def files() -> dict[Path, int]:
        return {f: f.stat().st_mtime_ns for f in Path(path).rglob("*") if f.is_file()}

    before = files()
    moving(client, page, path=path, shot=SHOT)
    assert files() == before


def test_read_what_is_on_the_screen(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    take = take_of(path)
    page(at=SHOT, screen={"take": take, "time": 2.4, "playing": True, "thread": "th-1"}, idle=3)
    seen = mcp(client, "view", path=path)
    assert 0 <= seen.pop("age") < 3
    assert seen == {
        **{"open": True, "on_screen": True, "page": "shot", "episode": "e02", "shot": SHOT},
        **{"take": take, "time": 2.4, "playing": True, "thread": "th-1"},
    }
    page(at="cut", screen={"time": 7.0, "take_time": 1.0, "clip": 2, "take": take}, hidden=True)
    seen = mcp(client, "view", path=path, agent="Codex")  # a name is no target
    assert (seen["page"], seen["on_screen"], seen["clip"]) == ("cut", False, 2)
    assert "shot" not in seen
    page()
    assert mcp(client, "view", path=path)["page"] == "episode"


def test_no_view_is_open(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    answer = mcp(client, "view", path=path, shot=SHOT)
    assert answer["state"] == "closed" and "url" in answer["next"]
    assert re.fullmatch(
        rf"http://127\.0\.0\.1:4311/#shows/[0-9a-f]{{8}}/direct/{SHOT}", answer["url"]
    )
    set_cut(load(path), "e02", [{"take": take_of(path)}])
    cut = mcp(client, "view", path=path, episode="e02", time=1)["url"]
    assert cut.endswith("/direct/e02/cut")
    page()
    page(closed=True)
    seen = mcp(client, "view", path=path)
    assert seen["open"] is False and seen["url"].endswith("/direct")


def test_the_address_is_the_one_of_the_studio(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VINCI_STUDIO_PORT", "4999")
    lib = Path(__file__).parents[1] / "apps/studio/lib/shows.ts"
    source = lib.read_text()
    body = source[source.index("export function showKey") :].split("\n}\n")[0] + "\n}"
    js = body.replace("export ", "").replace("path: string): string", "path)")
    for path in ("/home/a/shows/lamp-oil", "/home/é/日本 🎬"):
        run = ["node", "-e", f"{js}; process.stdout.write(showKey({path!r}))"]
        key = subprocess.run(run, capture_output=True, text=True, check=True).stdout
        show_ = type("Show", (), {"root": path})()
        assert olf_view._url(show_, {}) == f"http://127.0.0.1:4999/#shows/{key}/direct"


def test_the_address_has_the_port_of_the_page(
    show: Show,  # noqa: F811
    page: Page,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Bug fixed (first occurrence, found in the first real test, 0 reports, COREPRODUC-1042): the
    Mac and Windows apps do not have the port of ``vinci studio``, so the link opened nothing."""
    client, path, _home = show
    monkeypatch.setattr(olf_view, "_STUDIO", "")
    body = {"path": path, "tab": "app", "n": 1, "closed": True}
    app = {"x-forwarded-host": "127.0.0.1:4312"}
    assert client.post("/olf/view", json=body, headers=app).status_code == 200
    page(closed=True)  # a report that names no host changes nothing
    assert mcp(client, "view", path=path, shot=SHOT)["url"].startswith("http://127.0.0.1:4312/#")


def test_a_view_of_another_show_does_not_move(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    other = client.post("/olf/new", json={"title": "Night Ferry"}).json()["path"]
    page(path=other)
    assert mcp(client, "view", path=path, shot=SHOT)["state"] == "closed"
    assert page(path=other) is None


def test_the_tab_that_the_director_used_last_moves(
    show: Show,  # noqa: F811
    page: Page,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, path, _home = show
    monkeypatch.setattr(olf_view, "ANSWER", 0.1)  # no page answers here

    def ready(**idle: float) -> None:
        for tab, seconds in idle.items():
            page(tab, idle=seconds)

    ready(a=1, b=60)
    answer = mcp(client, "view", path=path, shot=SHOT)
    assert answer["state"] == "waiting"  # neither page came back for it
    assert page("b", idle=60) is None and page("a", idle=60)["place"]["at"] == SHOT
    # A page on screen goes before a hidden one that was used later.
    page("a", idle=1, hidden=True)
    page("b", idle=60)
    mcp(client, "view", path=path, episode="e02")
    assert page("b", idle=60)["place"]["at"] == ""


def test_a_hidden_view_moves_when_it_comes_back(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    page(hidden=True)
    answer = mcp(client, "view", path=path, shot=SHOT)
    assert answer["state"] == "waiting" and "comes back" in answer["next"]
    move = page()
    assert move["place"]["at"] == SHOT
    assert page()["id"] == move["id"]  # a lost answer comes again
    assert page(done=move["id"], result="moved") is None


def test_an_offer_while_the_director_works(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    page(screen={"work": "writes a note"})
    with ThreadPoolExecutor() as pool:
        call = pool.submit(mcp, client, "view", path=path, shot=SHOT)
        while not (move := page(screen={"work": "writes a note"})):
            pass
        page(done=move["id"], result="offered", screen={"work": "writes a note"})
        answer = call.result()
    assert (answer["state"], answer["work"]) == ("offered", "writes a note")
    assert "Do not ask again" in answer["next"]


def test_a_second_move_replaces_the_first(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    page()
    with ThreadPoolExecutor() as pool:
        first = pool.submit(mcp, client, "view", path=path, shot=SHOT)
        while not any(tab.move for tab in list(olf_view._TABS.values())):
            pass
        second = pool.submit(mcp, client, "view", path=path, episode="e02")
        assert first.result()["state"] == "replaced"
        move = page()
        assert move["place"]["at"] == ""
        page(done=move["id"], result="moved")
        assert second.result()["state"] == "moved"


def test_a_page_that_closes_or_fails_says_so(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    for last, state in (({"closed": True}, "closed"), ({"result": "failed"}, "failed")):
        page()
        with ThreadPoolExecutor() as pool:
            call = pool.submit(mcp, client, "view", path=path, shot=SHOT)
            while not (move := page()):
                pass
            page(done=move["id"] if state == "failed" else "", **last)
            assert call.result()["state"] == state


def test_the_daemon_forgets(show: Show, page: Page, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    client, path, _home = show
    # A restart: the next report of the page is enough, also while a call already waits.
    with ThreadPoolExecutor() as pool:
        call = pool.submit(mcp, client, "view", path=path, shot=SHOT)
        while not (move := page()):
            if call.done():
                break
        assert move and page(done=move["id"], result="moved") is None
        assert call.result()["state"] == "moved"
    for n in range(olf_view.MOST + 5):
        page(f"tab{n}")
    assert len(olf_view._TABS) == olf_view.MOST
    monkeypatch.setattr(olf_view, "FRESH", 0.0)
    assert mcp(client, "view", path=path)["open"] is False
    monkeypatch.setattr(olf_view, "HIDDEN", 0.0)
    page("last")
    assert list(olf_view._TABS) == ["last"]


def test_an_old_report_does_not_win(show: Show, page: Page) -> None:  # noqa: F811
    client, path, _home = show
    page(at=SHOT, n=9)
    page(at="", n=8)
    assert mcp(client, "view", path=path)["page"] == "shot"
    page(closed=True, n=11)
    page(at=SHOT, n=10)  # it was on its way when the page closed
    assert mcp(client, "view", path=path)["open"] is False


def test_a_bad_path_is_a_400(show: Show) -> None:  # noqa: F811
    client, _path, _home = show
    for bad in ("a\0b", "~nobody-has-this-name/x"):
        assert client.post("/olf/view", json={"path": bad, "tab": "a", "n": 1}).status_code == 400
        assert client.get("/olf/activity", params={"path": bad}).status_code == 400


def test_only_a_page_on_this_computer_reports(
    show: Show,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, path, _home = show
    body = {"path": path, "tab": "a", "n": 1}
    evil = {"origin": "https://evil.example"}
    assert httpx.post(f"{str(client.base_url).rstrip('/')}/olf/view", json=body).status_code == 401
    monkeypatch.delenv("VINCI_BRIDGE_TOKEN")
    assert client.post("/olf/view", json=body, headers=evil).status_code == 403
    assert not olf_view._TABS
    ok = {"origin": "http://localhost:4311"}
    assert client.post("/olf/view", json=body, headers=ok).json() == {"move": None}


def test_the_agent_of_a_thread_has_only_its_show(
    show: Show,  # noqa: F811
    ask: Ask,  # noqa: F811
    page: Page,
) -> None:
    client, path, _home = show
    other = client.post("/olf/new", json={"title": "Night Ferry"}).json()["path"]
    page("other", path=other)
    page("mine", at=SHOT, hidden=True)
    parent = ask(
        {"tool": "view", "path": other},
        {"tool": "view", "path": other, "episode": "e02", "agent": "Director"},
    )
    found = until(show, quiet)
    seen, moved = said(found, parent)
    assert seen["shot"] == SHOT
    assert moved["state"] == "waiting" and moved["place"] == {"episode": "e02", "at": ""}
    assert page("other", path=other) is None
    assert page("mine")["by"] == "Cursor Agent"  # not the name that it gave
    assert len(rows(show)) == 1


def test_no_daemon_no_view(show: Show, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    monkeypatch.setattr(olf_tools, "HOST", None)
    with pytest.raises(OlfError, match="only in the Vinci daemon"):
        olf_tools.call(None, "vinci.olf_view", {"path": show[1]})
