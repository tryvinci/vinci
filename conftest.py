"""Settings for every test in the repo (packages and tests)."""

import os

import pytest


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Keep one part of the suite when CI splits it over its runners.

    ``VINCI_TEST_PART=2/10`` keeps each tenth test, from the second. So the slow tests of one file
    go to different parts, and the split needs no list of test times. It counts the sorted names:
    each runner collects for itself, and in another order it would drop tests without a word.
    """
    part, parts = map(int, os.environ.get("VINCI_TEST_PART", "1/1").split("/"))
    if not 1 <= part <= parts:
        raise pytest.UsageError(f"VINCI_TEST_PART: there is no part {part} of {parts}")
    mine = set(sorted(item.nodeid for item in items)[part - 1 :: parts])
    items[:] = [item for item in items if item.nodeid in mine]


@pytest.fixture(autouse=True)
def _no_agent_clis(
    monkeypatch: pytest.MonkeyPatch, tmp_path_factory: pytest.TempPathFactory
) -> None:
    """Agent CLIs installed on this machine stay out of tests, so no test runs a real Claude Code.

    A test that wants one points ``VINCI_AGENT_CLI_PATH`` at its fake CLIs.
    """
    none = tmp_path_factory.getbasetemp() / "no-agent-clis"
    monkeypatch.setenv("VINCI_AGENT_CLI_PATH", str(none))
    # No test writes in the person's own ~/.vinci (the sound cache did).
    monkeypatch.setenv("VINCI_HOME", str(tmp_path_factory.getbasetemp() / "home"))
    # No test reads a provider's live model list over the network (COREPRODUC-827); a test of
    # live rows sets it to 1 and fakes the list.
    monkeypatch.setenv("VINCI_LIVE_MODELS", "0")
