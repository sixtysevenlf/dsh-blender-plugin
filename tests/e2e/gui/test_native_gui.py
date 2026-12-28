"""Host-side launcher for GUI native E2E modules.

The modules under tests/e2e/gui/native/ run inside a real (non-background)
Blender window because OpenGL capture and evidence rendering need a window.
This launcher starts that process and asserts the JSON report; it never imports
bpy itself.  Marked gui: excluded from the default pytest run.

Run: npm run test:e2e:gui
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import socket
import subprocess
import sys
import time
import http.client
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import gui_harness as harness  # noqa: E402

_BLENDER_E2E = HERE.parent / "blender"
if str(_BLENDER_E2E) not in sys.path:
    sys.path.insert(0, str(_BLENDER_E2E))
import native_manifest  # noqa: E402

pytestmark = pytest.mark.gui


def _ids(modules):
    return [m["id"] for m in modules]


@pytest.fixture(scope="session", params=native_manifest.GUI_MODULES, ids=_ids(native_manifest.GUI_MODULES))
def native_gui_run(request, tmp_path_factory):
    executable = harness.require_blender()
    harness.require_desktop()
    module = request.param
    base = tmp_path_factory.mktemp("t11b-gui-" + module["id"])
    run = harness.run_native_module(base, executable, module)
    run["module"] = module
    return run


def _dump(run):
    return json.dumps({
        "returncode": run["returncode"],
        "command": run["command"],
        "report": run["report"],
        "stderr_tail": (run["stderr"] or "")[-4000:],
        "stdout_tail": (run["stdout"] or "")[-4000:],
    }, ensure_ascii=False, indent=2)


def test_native_gui_module_passes(native_gui_run):
    assert native_gui_run["returncode"] == 0, _dump(native_gui_run)
    report = native_gui_run["report"]
    assert report is not None, _dump(native_gui_run)
    assert report["ok"] is True, _dump(native_gui_run)
    assert report["failed"] == 0, _dump(native_gui_run)
    assert report["passed"] >= 1, _dump(native_gui_run)
    assert report["stage"] == "done", _dump(native_gui_run)
    failures = [t for t in report["tests"] if not t["ok"]]
    assert failures == [], _dump(native_gui_run)


def test_native_gui_report_is_explicit(native_gui_run):
    report = native_gui_run["report"]
    module = native_gui_run["module"]
    assert report is not None, _dump(native_gui_run)
    assert report["module"] == module["id"], _dump(native_gui_run)
    assert report["module_path"].replace("\\", "/").endswith(module["path"]), _dump(native_gui_run)
    assert report["preloads"] == list(module.get("preloads") or ()), _dump(native_gui_run)
    assert report["blender_version"].startswith("4.2."), _dump(native_gui_run)
    out_dir = Path(report["out_dir"]).resolve()
    assert out_dir.is_dir(), _dump(native_gui_run)
    assert out_dir == Path(native_gui_run["work_dir"]).resolve() / "out", _dump(native_gui_run)

def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _start_gateway(tmp_path):
    node = shutil.which("node")
    gateway = Path(__file__).resolve().parents[3] / "lib" / "runtime" / "gateway.js"
    if not node or not gateway.is_file():
        pytest.fail("asset_browser GUI E2E needs node and built lib/runtime/gateway.js")
    port = _free_port()
    home = tmp_path / "gateway-home"
    work = tmp_path / "gateway-work"
    home.mkdir(parents=True, exist_ok=True)
    work.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env.update({
        "DSH_HOST_ID": "gui-asset-browser-e2e",
        "DSH_BLENDER_HOME": str(home),
        "DSH_BLENDER_WORKDIR": str(work),
        "DSH_BLENDER_GATEWAY_PORT": str(port),
        "DSH_BLENDER_HTTP_PORT": str(port),
    })
    argv = [node, str(gateway), "--port", str(port)]
    command = shlex.join(argv) if os.name != "nt" else subprocess.list2cmdline(argv)
    log_path = tmp_path / "gateway.log"
    with open(log_path, "w", encoding="utf-8") as log:
        proc = subprocess.Popen(
            command,
            shell=True,
            cwd=str(gateway.parents[2]),
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
    deadline = time.time() + 15
    while time.time() < deadline:
        if proc.poll() is not None:
            detail = log_path.read_text(encoding="utf-8", errors="replace")[-1000:]
            pytest.fail("asset_browser GUI E2E gateway exited: %s" % detail)
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
            conn.request("GET", "/health")
            resp = conn.getresponse()
            body = json.loads(resp.read().decode("utf-8"))
            conn.close()
            if body.get("ok") is True:
                return proc, port
        except Exception:
            time.sleep(0.1)
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    else:
        proc.kill()
    detail = log_path.read_text(encoding="utf-8", errors="replace")[-1000:]
    pytest.fail("asset_browser GUI E2E gateway did not become healthy: %s" % detail)


def test_asset_browser_gui(tmp_path_factory):
    """Run the asset-browser scenario inside a real GUI Blender window against a real Gateway."""
    executable = harness.require_blender()
    harness.require_desktop()
    module = {
        "id": "asset_browser",
        "path": "tests/e2e/gui/native/asset_browser.py",
        "preloads": (),
        "timeout": 600,
    }
    base = tmp_path_factory.mktemp("t11b-gui-asset_browser")
    proc, port = _start_gateway(base)
    old_port = os.environ.get("DSHBB_GATEWAY_PORT")
    os.environ["DSHBB_GATEWAY_PORT"] = str(port)
    try:
        run = harness.run_native_module(base, executable, module)
    finally:
        if old_port is None:
            os.environ.pop("DSHBB_GATEWAY_PORT", None)
        else:
            os.environ["DSHBB_GATEWAY_PORT"] = old_port
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
            )
        else:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
    run["module"] = module
    assert run["returncode"] == 0, _dump(run)
    report = run["report"]
    assert report is not None, _dump(run)
    assert report["ok"] is True, _dump(run)
    assert report["failed"] == 0, _dump(run)
    assert report["passed"] >= 1, _dump(run)
    assert report["stage"] == "done", _dump(run)
    failures = [t for t in report["tests"] if not t["ok"]]
    assert failures == [], _dump(run)
    assert report["module"] == module["id"], _dump(run)
    assert report["module_path"].replace("\\", "/").endswith(module["path"]), _dump(run)
    assert report["preloads"] == [], _dump(run)
    assert report["blender_version"].startswith("4.2."), _dump(run)
    out_dir = Path(report["out_dir"]).resolve()
    assert out_dir.is_dir(), _dump(run)
    assert out_dir == Path(run["work_dir"]).resolve() / "out", _dump(run)
