import json
import random
import runpy
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
CI = ROOT / ".github" / "workflows" / "ci.yml"
ACTIONS = ROOT / ".github" / "actions"


def test_ci_runs_every_check_with_ffmpeg_and_no_live_spend() -> None:
    ci = CI.read_text(encoding="utf-8")
    setup, ffmpeg = (
        (ACTIONS / name / "action.yml").read_text(encoding="utf-8") for name in ("setup", "ffmpeg")
    )
    flow = yaml.safe_load(ci)
    jobs = flow["jobs"]
    assert flow["permissions"] == {"contents": "read"}
    # No job and no step is skipped, hides its failure or gets more rights.
    steps = {name: job["steps"] for name, job in jobs.items()}
    assert not [
        x
        for x in [*jobs.values(), *sum(steps.values(), [])]
        if {"if", "continue-on-error", "permissions"} & {*x}
    ]
    assert "continue-on-error" not in setup + ffmpeg
    # The parts count from 1 without a gap: a missing part is a set of tests that never run.
    parts = jobs["tests"]["strategy"]["matrix"]["part"]
    assert parts == list(range(1, len(parts) + 1))
    assert {name: [x["run"] for x in job if "run" in x] for name, job in steps.items()} == {
        "tests": ["make test-part PART=${{ matrix.part }}/${{ strategy.job-total }}"],
        "lint": ["make -j4 --output-sync=target lint selfhost-dry-run"],
        "studio": ["make test-studio"],
        "clone-smoke": ["make clone-smoke"],
    }
    # Many tests skip themselves without FFmpeg.
    use = {name: {x.get("uses") for x in job} for name, job in steps.items()}
    assert [name for name in use if "./.github/actions/ffmpeg" not in use[name]] == ["lint"]
    assert "\n        ffmpeg -hide_banner -version\n" in ffmpeg
    assert [name for name in use if "./.github/actions/setup" not in use[name]] == ["clone-smoke"]
    assert 'test -z "${VINCI_ALLOW_LIVE_SPEND:-}"' in setup
    assert "VINCI_ALLOW_LIVE_SPEND=1" not in ci + setup + ffmpeg
    # Each check of `make lint`. With CI=true `next build` does not check the types, so `typecheck` must.
    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    assert "\nlint: ruff mypy typecheck proprietary-scan secret-scan skills-validate\n" in makefile
    assert "\ntypecheck:\n\tnpm run typecheck\n" in makefile
    npm = {x: json.loads((ROOT / x / "package.json").read_text())["scripts"] for x in (".", "apps/studio")}
    assert npm["."]["typecheck"] == "npm run typecheck --workspaces --if-present"
    assert npm["apps/studio"]["typecheck"] == "tsc --noEmit"
    # Nothing else tests a change before it reaches `staging`: the monorepo pushes it to `next` and waits
    # for this run. (YAML reads the key `on` as True.)
    assert flow[True]["push"] == {"branches": ["next", "main"]}
    assert {"pull_request", "workflow_dispatch"} <= {*flow[True]}


def test_the_parts_run_each_test_one_time(monkeypatch: pytest.MonkeyPatch) -> None:
    """Also when each runner collects the tests in an order of its own."""
    keep_part = runpy.run_path(str(ROOT / "conftest.py"))["pytest_collection_modifyitems"]
    names = [f"tests/test_a.py::test_{number}" for number in range(25)]
    run: list[str] = []
    for part in range(1, 11):
        monkeypatch.setenv("VINCI_TEST_PART", f"{part}/10")
        items = [SimpleNamespace(nodeid=name) for name in random.sample(names, len(names))]
        keep_part(items)
        run += [item.nodeid for item in items]
    assert sorted(run) == sorted(names)
    # With `make test-studio` and `make selfhost-dry-run` the parts are the whole of `make test`.
    recipes = """
STUDIO_TESTS := tests/test_studio_bundle.py tests/test_studio_proxy_auth.py
DRY_RUN_TEST := tests/test_deploy_cloudflare_dry_run.py::test_deploy_script_dry_run
test-part:
\tVINCI_TEST_PART=$(PART) $(PYTEST) -n auto --dist worksteal --durations 10 $(addprefix --ignore=,$(STUDIO_TESTS)) --deselect $(DRY_RUN_TEST) packages tests

test-studio:
\t$(PYTEST) $(STUDIO_TESTS)
"""
    assert recipes in (ROOT / "Makefile").read_text(encoding="utf-8")
    for wrong in ("0/10", "11/10"):
        monkeypatch.setenv("VINCI_TEST_PART", wrong)
        with pytest.raises(pytest.UsageError):
            keep_part([])
