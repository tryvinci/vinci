"""Settings for every test in the repo (packages and tests)."""

import pytest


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
