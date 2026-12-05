"""Every registered module must import without the host's kernel (3.1, task 6.1).

The old loader executed module sources into a namespace that already held `K`
and `K.dsh_kit`, so a plain `import` raised in every module that touched the kit
at module scope. The 3.1 rule is the opposite: a cold process may import any
address and get its `API` table; only *calling* a runtime helper without the kit
fails (``dsh_blender_runtime._kit.KitMissing``).

This test runs the sweep in a subprocess: the test process itself already has
``dsh_rt_kernel`` (conftest builds one), and the point is precisely that a fresh
process has none.
"""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
NL = chr(10)

SWEEP = NL.join(
    [
        "import importlib, json, pathlib, sys",
        "root = pathlib.Path(sys.argv[1])",
        'sys.path.insert(0, str(root / "blender" / "python"))',
        'sys.path.insert(0, str(root / "tests" / "helpers"))',
        "import bpy_stub",
        "bpy_stub.install()",
        'manifest = json.loads((root / "blender" / "python" / "dsh_blender_runtime" / "modules.json").read_text(encoding="utf-8"))',
        'assert "dsh_rt_kernel" not in sys.modules, "the sweep needs a kernel-free process"',
        "failures = []",
        "for name, dom in sorted(manifest['modules'].items()):",
        "    if name == 'kit':",
        "        continue",
        "    try:",
        "        importlib.import_module('dsh_blender_runtime.%s.%s' % (dom, name))",
        "    except Exception as exc:",
        "        failures.append('%s.%s: %s: %s' % (dom, name, type(exc).__name__, exc))",
        "        continue",
        "    if 'dsh_rt_kernel' in sys.modules:",
        "        failures.append('%s.%s created dsh_rt_kernel at import' % (dom, name))",
        "        break",
        "importlib.import_module('dsh_blender_runtime.kernel.kit')",
        "assert 'dsh_rt_kernel' in sys.modules, 'importing the kit must provide the kernel'",
        "kit = sys.modules['dsh_rt_kernel'].dsh_kit",
        "for attr in ('Api', 'register', 'j', 'wrap_dispatch', 'units'):",
        "    assert hasattr(kit, attr), attr",
        "print(json.dumps({'failures': failures}, ensure_ascii=False))",
    ]
)


def test_every_registered_module_imports_without_a_kernel():
    result = subprocess.run(
        [sys.executable, "-c", SWEEP, str(ROOT)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout.strip().splitlines()[-1])
    assert payload["failures"] == []
