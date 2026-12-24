"""Puts the sample show in the wheel. The rest of the build is in pyproject.toml.

Bug fixed (first occurrence, 2026-12-24, every install from a wheel, 0 reports): "Open the sample
show" answered "ships only in a source checkout" in the Mac app and in a release install.
"""

import shutil
from pathlib import Path

from setuptools import setup
from setuptools.command.build_py import build_py

SAMPLE = Path(__file__).resolve().parent / "conformance" / "tidewatch"


class BuildWithSample(build_py):
    """Copies ``conformance/tidewatch`` to ``vinci_olf/tidewatch`` (package data cannot do that)."""

    def run(self) -> None:
        super().run()
        if not self.editable_mode:  # a source checkout reads the folder in place
            into = Path(self.build_lib) / "vinci_olf" / "tidewatch"
            shutil.copytree(SAMPLE, into, dirs_exist_ok=True)


setup(cmdclass={"build_py": BuildWithSample})
