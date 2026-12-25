"""Run assertions against a self-contained Studio TS module from pytest."""

from __future__ import annotations

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def run_ts(module: str, names: list[str], body: str) -> subprocess.CompletedProcess[str]:
    """Import `module` and run `body` with `names` in scope.

    Node 22.18 or newer reads a .ts file as it is, without the TypeScript compiler (0.1 s, not
    0.3 s). It only wants the ending in the name of a file, so the hook adds it.

    Args:
        module: Repo-relative path to a TS file.
        names: Exports to destructure into scope for `body`.
        body: JS statements; throw to fail.

    Returns:
        The finished node process; returncode 0 means every assertion held.
    """
    script = f"""
import {{ registerHooks }} from "node:module";
registerHooks({{
  resolve: (name, context, next) => next(/^\\..*\\/[^.]+$/.test(name) ? name + ".ts" : name, context),
}});
const {{ {", ".join(names)} }} = await import("./{module}");
{body}
"""
    return subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
