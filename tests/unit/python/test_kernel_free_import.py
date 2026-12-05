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
        'from dsh_blender_runtime.generated import registry',
        'assert "dsh_rt_kernel" not in sys.modules, "the sweep needs a kernel-free process"',
        "failures = []",
        "for entry in sorted(registry.MODULES.values(), key=lambda item: item['module']):",
        "    name, dom = entry['module'], entry['domain']",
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


def test_boot_and_act_import_without_bpy_or_kernel():
    script = NL.join(
        [
            "import sys, pathlib",
            "root = pathlib.Path(sys.argv[1])",
            'sys.path.insert(0, str(root / "blender" / "python"))',
            "import dsh_blender_runtime.kernel.boot",
            "import dsh_blender_runtime.kernel.act",
            'assert "bpy" not in sys.modules, "boot/act must not import bpy at module scope"',
            'assert "dsh_rt_kernel" not in sys.modules, "boot/act must not create the kernel at import"',
            "print('ok')",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", script, str(ROOT)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip().endswith("ok")


def test_dispatch_imports_without_bpy_or_kernel():
    script = NL.join(
        [
            "import sys, pathlib",
            "root = pathlib.Path(sys.argv[1])",
            'sys.path.insert(0, str(root / "blender" / "python"))',
            "import dsh_blender_runtime.kernel.dispatch",
            'assert "bpy" not in sys.modules, "dispatch must not import bpy"',
            'assert "dsh_rt_kernel" not in sys.modules, "dispatch must not create the kernel"',
            "print('ok')",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", script, str(ROOT)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip().endswith("ok")


def test_result_and_errors_import_without_bpy_or_kernel():
    script = NL.join(
        [
            "import sys, pathlib",
            "root = pathlib.Path(sys.argv[1])",
            'sys.path.insert(0, str(root / "blender" / "python"))',
            "import dsh_blender_runtime.kernel.errors",
            "import dsh_blender_runtime.kernel.result",
            'assert "bpy" not in sys.modules, "result/errors must not import bpy"',
            'assert "dsh_rt_kernel" not in sys.modules, "result/errors must not create the kernel"',
            "print('ok')",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", script, str(ROOT)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip().endswith("ok")


def test_act_starts_from_boot_py_and_returns_one_json_result():
    script = NL.join(
        [
            "import json, pathlib, sys",
            "root = pathlib.Path(sys.argv[1])",
            'sys.path.insert(0, str(root / "blender" / "python"))',
            'sys.path.insert(0, str(root / "tests" / "helpers"))',
            "import bpy_stub",
            "bpy_stub.install()",
            "from dsh_blender_runtime.kernel import act",
            "out = root / 'local-workspace' / 'alpha-2d-tmp'",
            "out.mkdir(parents=True, exist_ok=True)",
            "payload = {",
            "    'code': 'print(\"hello\")',",
            "    'boot': {",
            "        'runtime_dir': str(root / 'blender' / 'python'),",
            "        'win_tmp': str(out),",
            "        'env': {'os': 'windows', 'distro': '', 'home': str(pathlib.Path.home())},",
            "    },",
            "}",
            "act.main(payload)",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", script, str(ROOT)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    lines = [line for line in result.stdout.splitlines() if line.startswith("DSH_ACT_OK ")]
    assert lines, result.stdout
    payload = json.loads(lines[-1].split(" ", 1)[1])
    assert payload["stdout"] == "hello\n"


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
