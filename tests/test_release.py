"""The release version, and the rules of .github/workflows/release.yml (COREPRODUC-933)."""

import re
import shutil
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from release_version import PLACES, stale_files  # noqa: E402

RELEASE = (ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")


def _version() -> str:
    match = re.search(r'^version = "([^"]+)', (ROOT / "pyproject.toml").read_text(), re.M)
    assert match
    return match[1]


def test_every_package_has_the_same_version() -> None:
    assert stale_files(_version()) == []


def test_write_bumps_every_place(tmp_path: Path) -> None:
    for glob in PLACES:
        for path in ROOT.glob(glob):
            dest = tmp_path / path.relative_to(ROOT)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(path, dest)
    stale = stale_files("9.8.7", tmp_path, write=True)
    assert "apps/daemon/pyproject.toml" in stale
    assert stale_files("9.8.7", tmp_path) == []
    assert '"vinci-runtime==9.8.7"' in (tmp_path / "apps/daemon/pyproject.toml").read_text()
    # A place that lost its version is reported, not skipped.
    (tmp_path / "apps/daemon/vinci_daemon/app.py").write_text("")
    assert stale_files("9.8.7", tmp_path) == ["apps/daemon/vinci_daemon/app.py"]


def test_release_workflow_is_safe_in_a_public_repo() -> None:
    flow = yaml.safe_load(RELEASE)
    assert flow["permissions"] == {"contents": "read"}
    writers = [
        name for name, job in flow["jobs"].items() if "write" in job.get("permissions", {}).values()
    ]
    assert writers == ["draft"] and flow["jobs"]["draft"]["permissions"] == {"contents": "write"}
    assert set(re.findall(r"secrets\.\w+", RELEASE)) == set()
    for job in flow["jobs"].values():
        for step in job["steps"]:
            # Expressions go through env, never into the shell; actions are pinned to a commit.
            assert "${{" not in step.get("run", "")
            assert "uses" not in step or re.search(r"@[0-9a-f]{40}$", step["uses"])
    assert "gh release create" in RELEASE and "--draft" in RELEASE
    # The apps build at the same time as the checks, so the draft must wait for every other job.
    assert set(flow["jobs"]["draft"]["needs"]) == set(flow["jobs"]) - {"draft"}
    # Nothing hides a failure, and only these conditions skip something: a cached FFmpeg, the logs of a
    # cancelled run, and the draft in a dry run.
    assert "continue-on-error" not in RELEASE
    assert set(re.findall(r"\bif: (.+)", RELEASE)) == {
        "steps.ffmpeg.outputs.cache-hit != 'true'",
        "${{ !cancelled() }}",
        "${{ github.event_name != 'schedule' && !inputs.dry_run }}",
    }
    assert 'test -z "${VINCI_ALLOW_LIVE_SPEND:-}"' in RELEASE


def test_the_builds_wait_for_their_checks() -> None:
    """These checks run in the background or in another job. Without its line, a build stays green."""
    windows, mac = (
        (ROOT / "scripts" / name / "build-app.sh").read_text(encoding="utf-8")
        for name in ("windows", "mac")
    )
    assert 'python scripts/mac/scan_bundle.py "$APP" & scan=$!\n' in windows
    assert '\nwait "$modules"\nwait "$scan"\n' in windows
    assert '\nbash "$ROOT/scripts/mac/scan-bundle.sh" "$APP"\n' in mac
    # The Windows job has no `needs`: only `success` of both jobs ends its loop.
    loop = next(
        step["run"]
        for step in yaml.safe_load(RELEASE)["jobs"]["windows"]["steps"]
        if step.get("name") == "Wait for the release files and FFmpeg"
    )
    assert 'select(.name == "build" or .name == "windows-ffmpeg")' in loop
    cases = re.findall(r"^ +(\S+)\) (.+) ;;$", loop, re.M)
    assert [(state, act.split(";")[-1].strip()) for state, act in cases] == [
        ("success", "break"),
        ("*running*", "sleep 2"),
        ("*", "exit 1"),
    ]
