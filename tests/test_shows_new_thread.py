"""New thread asks in which show (apps/studio/lib/shows-new-thread.ts, COREPRODUC-1021): its keys, its rows and its address."""

from __future__ import annotations

import json

import pytest

from ts_module import run_ts

LIB = "apps/studio/lib/shows-new-thread.ts"


def _value(module: str, expression: str, names: list[str]):
    """The value of a TypeScript expression with these exports of the module."""
    done = run_ts(module, names, f"console.log(JSON.stringify({expression}));")
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def _key(code: str, *held: str) -> str:
    """A key press as the browser gives it; `held` are the names of the held keys, `AltGraph` and `composing` too."""
    names = {
        "ctrl": "ctrlKey",
        "cmd": "metaKey",
        "shift": "shiftKey",
        "alt": "altKey",
        "composing": "isComposing",
    }
    flags = ", ".join(f"{field}: {str(name in held).lower()}" for name, field in names.items())
    return f"{{code: '{code}', {flags}, getModifierState: () => {str('AltGraph' in held).lower()}}}"


@pytest.mark.parametrize(
    ("code", "held", "does"),
    [
        ("KeyO", ("shift",), "pick"),
        ("KeyN", ("shift",), "here"),
        ("KeyN", ("alt",), "start"),
        ("KeyO", (), None),
        ("KeyN", (), None),
        ("KeyO", ("shift", "alt"), None),
        ("KeyN", ("shift", "alt"), None),
        ("KeyN", ("shift", "composing"), None),
        ("KeyN", ("alt", "AltGraph"), None),
    ],
)
def test_the_shortcuts_have_command_on_a_mac_and_ctrl_elsewhere(code, held, does):
    """Each system has its own key; both at once, or that of the other system, is no shortcut."""
    presses = [
        (mod, mac) for mod in (("cmd",), ("ctrl",), ("cmd", "ctrl"), ()) for mac in (True, False)
    ]
    calls = ", ".join(
        f"threadKey({_key(code, *held, *mod)}, {str(mac).lower()})" for mod, mac in presses
    )
    assert _value(LIB, f"[{calls}]", ["threadKey"]) == [
        does if (mod == ("cmd",)) == mac and len(mod) == 1 else None for mod, mac in presses
    ]


def test_the_numbers_of_the_shows_and_the_words_of_the_keys():
    """1 to 9, also on the number pad; 0 and a held Shift are none. The words are those of the system."""
    keys = [
        _key("Digit1", "ctrl"),
        _key("Numpad9", "ctrl"),
        _key("Digit0", "ctrl"),
        _key("Digit1", "ctrl", "shift"),
        _key("Digit1"),
    ]
    assert _value(
        LIB, f"[{', '.join(f'showKeyNumber({key}, false)' for key in keys)}]", ["showKeyNumber"]
    ) == [0, 8, -1, -1, -1]
    assert _value(
        LIB,
        "[newThreadTip(true), newThreadTip(false), keyWords('start', true), keyWords('start', false, ' '), keyWords(3, true), keyWords(3, false, ' ')]",
        ["newThreadTip", "keyWords"],
    ) == [
        "New thread (⇧⌘O)\nNew thread in this show: Shift+click (⇧⌘N)",
        "New thread (Ctrl+Shift+O)\nNew thread in this show: Shift+click (Ctrl+Shift+N)",
        "⌥⌘N",
        "Ctrl Alt N",
        "⌘3",
        "Ctrl 3",
    ]
    assert _value(
        LIB, "['MacIntel', 'iPhone', 'Win32', 'Linux x86_64'].map((name) => onMac(name))", ["onMac"]
    ) == [True, True, False, False]


def test_the_rows_of_the_picker():
    """The open show first, the others by their last change, those of other folders last; a draft says that it is one."""
    listed = """[
      {path: '/a', title: 'Old Oak', updated_at: '2026-01-01T00:00:00Z', episodes: 1, shots: 3},
      {path: '/b', title: 'Low Tide', updated_at: '2026-03-01T00:00:00Z', episodes: 1, shots: 1, start: {thread: 'th-1'}},
      {path: '/c', title: 'Réd Coat', updated_at: '2026-02-01T00:00:00Z', episodes: 2, seasons: 1, still: 'x.png'},
    ]"""
    rows = f"pickRows({listed}, {{path: '/a', title: 'Old Oak'}}, ['/a', '/away/lantern-road'])"
    got = _value(LIB, rows, ["pickRows"])
    assert [(row["path"], row["current"]) for row in got] == [
        ("/a", True),
        ("/b", False),
        ("/c", False),
        ("/away/lantern-road", False),
    ]
    assert got[0]["facts"].startswith("Current · 3 shots · ")
    assert got[1]["facts"] == "Plan · nothing is made yet"
    assert got[2]["facts"].startswith("2 episodes · ") and got[2]["still"] == "x.png"
    assert (got[3]["title"], got[3]["facts"]) == ("lantern-road", "/away/lantern-road")

    def found(query: str) -> list[str]:
        return _value(
            LIB, f"findShows({rows}, '{query}').map((row) => row.title)", ["pickRows", "findShows"]
        )

    assert found("  ") == ["Old Oak", "New show", "Low Tide", "Réd Coat", "lantern-road"]
    assert found("coat RED") == found("réd") == ["Réd Coat", "New show"]
    assert found("nothing like it") == ["New show"]


def test_the_address_of_an_empty_thread():
    """It is read and written back, so a reload and Back find it; a thread keeps its own address."""
    names = ["partRoute", "routePart", "threadRoute", "NEW_THREAD"]
    assert _value(
        "apps/studio/lib/shows.ts",
        "[routePart(threadRoute(NEW_THREAD)), routePart(partRoute('direct/thread/new')), routePart(partRoute('direct/thread/th-0123456789ab'))]",
        names,
    ) == [
        "direct/thread/new",
        "direct/thread/new",
        "direct/thread/th-0123456789ab",
    ]
