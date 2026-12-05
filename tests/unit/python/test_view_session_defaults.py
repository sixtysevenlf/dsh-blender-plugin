"""The view reads its defaults from the session, never from a second copy.

`settings.capture` / `settings.engine` / `settings.diagnostics` arrive through
the add-on and land in ``settings_apply.LAST_*``; these tests drive the readers
that bridge those records into the capture path (decision 9: one fact, one
reader — the dispatcher passes explicit arguments and the pause path falls back
to the same record).
"""

from __future__ import annotations

import pathlib
import sys
import types

import bpy_stub
import pytest

bpy_stub.install()

ROOT = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))

probe = __import__("dsh_blender_runtime.render.view.probe", fromlist=["probe"])
diagnostics = __import__("dsh_blender_runtime.render.view.diagnostics", fromlist=["diagnostics"])
matrices = __import__("dsh_blender_runtime.render.view.matrices", fromlist=["matrices"])


_RECORDS = ("LAST_CAPTURE", "LAST_ENGINE", "LAST_DIAGNOSTICS", "LAST_FEATURES", "LAST_ENV")


@pytest.fixture()
def session(monkeypatch):
    """Install a fake add-on settings record and isolate every other copy.

    A previous test may have imported the real ``extension…settings_apply``; its
    process-global LAST_* records would otherwise leak into "no preference" cases.
    """
    saved = []
    for name, module in list(sys.modules.items()):
        if name == "dsh_blender_bridge.session.settings" or name.endswith(".settings_apply"):
            saved.append((module, {attr: getattr(module, attr, None) for attr in _RECORDS}))
            for attr in _RECORDS:
                setattr(module, attr, [] if attr == "LAST_FEATURES" else {})
    module = types.ModuleType("dsh_blender_bridge.session.settings")
    module.LAST_CAPTURE = {}
    module.LAST_ENGINE = {}
    module.LAST_DIAGNOSTICS = {}
    module.LAST_FEATURES = []
    monkeypatch.setitem(sys.modules, "dsh_blender_bridge.session.settings", module)
    yield module
    for owner, values in saved:
        for attr, value in values.items():
            setattr(owner, attr, value)


def test_probe_cadence_defaults_to_once(session):
    assert probe._probe_cadence() == "once"


def test_probe_cadence_reads_always_from_the_session(session):
    session.LAST_DIAGNOSTICS = {"readback_probe": "always"}
    assert probe._probe_cadence() == "always"


def test_receipt_adds_timings_only_when_the_session_asks(session):
    spec = {"engine": "BLENDER_WORKBENCH", "width": 4, "height": 4}
    plain = diagnostics._receipt_extras(spec, started=0.0)
    assert "timings_ms" not in plain
    assert plain["capture_settings"]["engine"] == "BLENDER_WORKBENCH"

    session.LAST_DIAGNOSTICS = {"timings": True}
    timed = diagnostics._receipt_extras(spec, started=0.0)
    assert isinstance(timed["timings_ms"], int)


def test_capture_spec_uses_the_session_capture_defaults(session):
    session.LAST_CAPTURE = {
        "overlays": False,
        "background": False,
        "color_management": False,
        "shading": "SOLID",
    }
    spec = matrices._spec({})
    assert spec["shading"] == "SOLID"
    assert spec["overlays"] is False
    assert spec["background"] is False
    assert spec["color_management"] is False


def test_capture_spec_lets_explicit_arguments_win(session):
    session.LAST_CAPTURE = {"shading": "SOLID", "overlays": False}
    spec = matrices._spec({"shading": "RENDERED", "overlays": True})
    assert spec["shading"] == "RENDERED"
    assert spec["overlays"] is True


def test_engine_ident_follows_the_session_preference(session):
    session.LAST_ENGINE = {"default": "cycles"}
    assert matrices._engine_ident() == "CYCLES"
    session.LAST_ENGINE = {"default": "workbench"}
    assert matrices._engine_ident() == "BLENDER_WORKBENCH"
    session.LAST_ENGINE = {"default": "eevee"}
    assert matrices._engine_ident() in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT")
    session.LAST_ENGINE = {}
    assert matrices._engine_ident() is None
