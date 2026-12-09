# -*- coding: utf-8 -*-
"""Contract smoke: the Python domain package imports without Blender."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"


def test_dsh_blender_runtime_imports_from_the_package_root():
    sys.path.insert(0, str(PACKAGE_ROOT))
    try:
        import dsh_blender_runtime
    finally:
        sys.path.remove(str(PACKAGE_ROOT))

    module_path = Path(dsh_blender_runtime.__file__).resolve()
    assert module_path.is_relative_to(PACKAGE_ROOT.resolve()), module_path
