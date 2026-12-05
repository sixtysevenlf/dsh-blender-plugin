# -*- coding: utf-8 -*-
"""The native E2E helpers boot the package root without a handshake.

Native scripts run under `blender -b --python native_runner.py`; the runner
loads `blender/python/dsh_blender_runtime/core/offline_bootstrap.py` and `support_api.ensure_kernel`
covers the case where a script is executed on its own.  Both paths must produce
a kernel whose `K.api("<domain>.<module>")` works — the 3.1 contract has no
`K.dsh_*_api` fallback.
"""

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BLENDER = ROOT / "tests" / "e2e" / "blender"
NATIVE = BLENDER / "native"


def _run(code: str) -> str:
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join([str(ROOT / "blender" / "python"), str(ROOT / "tests" / "helpers"), str(NATIVE), str(BLENDER)])
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        cwd=str(ROOT),
        check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    return proc.stdout


def test_ensure_kernel_boots_an_address_from_a_cold_process():
    out = _run(
        "\n".join(
            [
                "import bpy_stub; bpy_stub.install()",
                "import support_api",
                'kernel = support_api.ensure_kernel(["workflow.contract"])',
                'api = kernel.api("workflow.contract")',
                "assert callable(api), type(api)",
                'assert support_api.api_of(kernel, "core.nope") is None',
                'print("BOOT_OK")',
            ]
        )
    )
    assert "BOOT_OK" in out


def test_native_context_maps_short_names_to_manifest_addresses():
    out = _run(
        "\n".join(
            [
                "import bpy_stub; bpy_stub.install()",
                "import json, pathlib",
                f"root = pathlib.Path({str(ROOT)!r})",
                "import native_support",
                "modules = json.loads((root / 'blender' / 'python' / 'dsh_blender_runtime' / 'modules.json').read_text(encoding='utf-8'))['modules']",
                "expected = {'%s.%s' % (domain, name) for name, domain in modules.items()}",
                "assert set(native_support._ADDRESSES.values()) == expected",
                'assert native_support._ADDRESSES["audit"] == "workflow.audit"',
                'assert native_support._ADDRESSES["qc_render"] == "render.qc_render"',
                'print("ADDR_OK", len(native_support._ADDRESSES))',
            ]
        )
    )
    assert "ADDR_OK" in out
