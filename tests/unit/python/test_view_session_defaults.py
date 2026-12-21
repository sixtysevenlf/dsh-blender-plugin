"""The view reads its defaults from the session, never from a second copy.

`settings.capture` / `settings.engine` / `settings.diagnostics` arrive through
the add-on and land in ``SessionFacts``; these tests drive the readers
that bridge those records into the capture path (decision 9: one fact, one
reader — the dispatcher passes explicit arguments and the pause path falls back
to the same record).
"""

from __future__ import annotations

import pathlib
import sys

import bpy_stub
import pytest

bpy_stub.install()

ROOT = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))

probe = __import__("dsh_blender_runtime.render.view.probe", fromlist=["probe"])
diagnostics = __import__("dsh_blender_runtime.render.view.diagnostics", fromlist=["diagnostics"])
matrices = __import__("dsh_blender_runtime.render.view.matrices", fromlist=["matrices"])


from dsh_blender_runtime.kernel import facts


@pytest.fixture(autouse=True)
def _reset_facts():
    import importlib
    live = importlib.import_module("dsh_blender_runtime.kernel.facts")
    live.reset()
    facts.reset()
    yield live
    live.reset()
    facts.reset()


@pytest.fixture()
def session():
    """Install the one SessionFacts store and isolate it between cases."""
    facts.reset()
    import importlib
    yield importlib.import_module("dsh_blender_runtime.kernel.facts")
    facts.reset()


def test_probe_cadence_defaults_to_once(session):
    assert probe._probe_cadence() == "once"


def test_probe_cadence_reads_always_from_the_session(session):
    session.apply_session(diagnostics={"readback_probe": "always"})
    assert probe._probe_cadence() == "always"


def test_receipt_adds_timings_only_when_the_session_asks(session):
    spec = {"engine": "BLENDER_WORKBENCH", "width": 4, "height": 4}
    plain = diagnostics._receipt_extras(spec, started=0.0)
    assert "timings_ms" not in plain
    assert plain["capture_settings"]["engine"] == "BLENDER_WORKBENCH"

    session.apply_session(diagnostics={"timings": True})
    timed = diagnostics._receipt_extras(spec, started=0.0)
    assert isinstance(timed["timings_ms"], int)


def test_capture_spec_uses_the_session_capture_defaults(session):
    session.apply_session(capture={
        "overlays": False,
        "background": False,
        "color_management": False,
        "shading": "SOLID",
    })
    spec = matrices._spec({})
    assert spec["shading"] == "SOLID"
    assert spec["overlays"] is False
    assert spec["background"] is False
    assert spec["color_management"] is False


def test_capture_spec_lets_explicit_arguments_win(session):
    session.apply_session(capture={"shading": "SOLID", "overlays": False})
    spec = matrices._spec({"shading": "RENDERED", "overlays": True})
    assert spec["shading"] == "RENDERED"
    assert spec["overlays"] is True


def test_engine_ident_follows_the_session_preference(session):
    session.apply_session(engine={"default": "cycles"})
    assert matrices._engine_ident() == "CYCLES"
    session.apply_session(engine={"default": "workbench"})
    assert matrices._engine_ident() == "BLENDER_WORKBENCH"
    session.apply_session(engine={"default": "eevee"})
    assert matrices._engine_ident() in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT")
    session.apply_session(engine={})
    assert matrices._engine_ident() is None
