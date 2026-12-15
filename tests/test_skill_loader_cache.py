"""SkillLoader reuses parsed skills until a skill file changes (GET /skills was ~850 ms)."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

from vinci_skills.loader import SkillLoader, default_bundled_skills_root


def _bump(path: Path) -> None:
    """Move ``path``'s mtime forward, so a same-second edit still shows."""
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))


def test_list_skills_cache_and_invalidation(tmp_path: Path) -> None:
    src = sorted(p for p in default_bundled_skills_root().iterdir() if (p / "vinci.yaml").is_file())
    for skill_dir in src[:2]:
        shutil.copytree(skill_dir, tmp_path / skill_dir.name)
    loader = SkillLoader([tmp_path])
    first = loader.list_skills()
    assert len(first) == 2
    # Unchanged files: the same parsed objects come back, no YAML parse.
    assert [id(s) for s in loader.list_skills()] == [id(s) for s in first]
    # inspect_skill is inspect without the lookup.
    assert [loader.inspect_skill(s) for s in first] == [loader.inspect(s.id) for s in first]

    # An edited SKILL.md re-parses.
    md = tmp_path / src[0].name / "SKILL.md"
    md.write_text(md.read_text(encoding="utf-8") + "\nedited\n", encoding="utf-8")
    _bump(md)
    edited = {s.id: s for s in loader.list_skills()}[first[0].id]
    assert edited.skill_md.endswith("edited\n")

    # A removed skill drops out; an added one shows up.
    shutil.rmtree(tmp_path / src[1].name)
    assert [s.id for s in loader.list_skills()] == [first[0].id]
    shutil.copytree(src[2], tmp_path / src[2].name)
    assert len(loader.list_skills()) == 2
