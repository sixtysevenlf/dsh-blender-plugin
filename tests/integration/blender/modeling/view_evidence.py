"""Offline Blender fixture. Exercise real capture and managed data with a synthetic GPU only."""

import hashlib
import importlib
import json
import runpy
import sys
import uuid
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import bpy

ROOT = Path(__file__).resolve().parents[4]
PYTHON = ROOT / "blender/python"
sys.path.insert(0, str(PYTHON))

from dsh_blender_runtime.modeling import resources, revisions
from dsh_blender_runtime.modeling.actions import dispatch

capture = importlib.import_module("dsh_blender_runtime.render.view.capture")
command = runpy.run_path(str(ROOT / "blender/addon/dsh_blender_bridge/commands/core/screenshot.py"))[
    "get_viewport_screenshot"
]
context = SimpleNamespace(installed_root=lambda: str(PYTHON))
call = {
    "caller": {"id": "fixture", "role": "main"},
    "session": {"id": "fixture", "active": True, "authorized": True},
    "scope": {"id": "fixture", "kind": "exclusive"},
}


class OffScreen:
    def __init__(self, width, height):
        self.texture_color = SimpleNamespace(read=lambda: bytes(range(256)) * (width * height // 64))

    def bind(self):
        return nullcontext()

    def draw_view3d(self, *args, **kwargs):
        pass

    def free(self):
        pass


gpu = SimpleNamespace(
    types=SimpleNamespace(GPUOffScreen=OffScreen),
    state=SimpleNamespace(active_framebuffer_get=lambda: SimpleNamespace(clear=lambda **kwargs: None)),
)


def shot(mode="viewport", *, enabled=True, probe=True, **extra):
    token = str(uuid.uuid4())
    path = Path.cwd() / "view.png"
    spec = {"mode": mode, "path": str(path), "width": 96, "height": 96, "max_size": 544,
            "from": [5, -5, 3], "look_at": [0, 0, 0], **extra}
    if enabled:
        spec["capture_id"] = token
    with patch.object(capture, "_readback_probe", return_value={"ok": probe}):
        value = command(context, spec=spec)
    out = json.loads(value) if isinstance(value, str) else value
    if out.get("ok") and enabled:
        proof = out.get("view_evidence")
        assert proof and proof["capture_id"] == token, "missing capture binding"
        assert proof["content_sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        assert set(proof) == {"capture_id", "content_sha256", "target"}
        assert out["frame"] == bpy.context.scene.frame_current
        if mode == "camera":
            assert out["camera"] == extra["camera"] != bpy.context.scene.camera.name
            assert out["spec"]["from"] == list(bpy.data.objects[extra["camera"]].matrix_world.translation)
    if not enabled:
        assert "view_evidence" not in out
    return out


def target(**kwargs):
    out = shot(**kwargs)
    assert out["ok"], out
    return out["view_evidence"]["target"]


def check_camera():
    scene = bpy.context.scene
    original = scene.camera
    other = original.copy()
    other.location *= 1.1
    scene.collection.objects.link(other)
    bpy.context.view_layer.update()
    before = (scene.frame_current, bpy.context.active_object, list(bpy.context.selected_objects), len(bpy.data.objects))
    with patch.object(bpy, "ops") as ops:
        render = ops.render.opengl
        render.side_effect = AssertionError("temporary camera render")
        with patch.object(OffScreen, "draw_view3d", side_effect=RuntimeError("draw failed")):
            failed = shot("camera", enabled=False, camera=other.name)
        broken = shot("camera", camera=other.name, probe=False)
        assert not failed["ok"] and not broken["ok"]
        assert render.call_count == 0, "read-only capture attempted a temporary scene camera"
    assert scene.camera == original
    assert before == (scene.frame_current, bpy.context.active_object, list(bpy.context.selected_objects), len(bpy.data.objects))
    return other


def check_binding(camera):
    scene = bpy.context.scene
    layer = bpy.context.view_layer
    base = shot(enabled=False)
    assert base["ok"], base
    assert target(view_evidence={"target": {"id": "fake"}}) is None
    assert resources.INDEX_NAMESPACE not in scene
    with dispatch.bound_call(call):
        created = dispatch.execute("modeling_box_create", {
            "length_mm": 2200, "width_mm": 2100, "height_mm": 2000, "x_mm": 0, "y_mm": 0, "z_mm": 0,
            "name": "Body", "persistence": "bake",
        })
    assert created["ok"] and created["committed"], created
    ref = created["created"]["object"]
    obj = resources.resolve(ref).block
    old = layer.objects.active
    layer.objects.active = obj
    assert target() is None, "two visible meshes cannot be disambiguated by active object"
    old.hide_set(True)
    layer.objects.active = camera
    obj.name = "Renamed"
    layer.update()
    for mode in ("current", "camera", "viewport"):
        before = (scene.camera, scene.frame_current, layer.objects.active, scene[resources.INDEX_NAMESPACE])
        assert target(mode=mode, camera=camera.name) == ref, mode
        assert before == (scene.camera, scene.frame_current, layer.objects.active, scene[resources.INDEX_NAMESPACE])
    empty = shot(look_at=[12, -12, 5], diagnostics=True)
    assert empty["ok"] and empty["warning"]["code"] == "frame_looks_empty"
    assert empty["view_evidence"]["target"] is None
    obj.hide_set(True)
    assert target() is None
    obj.hide_set(False)
    layer.update()
    with dispatch.bound_call(call):
        result = dispatch.execute("modeling_bevel_add", {
            "target": ref, "width_mm": 50, "segments": 2, "angle_deg": 30, "persistence": "keep_live",
        })
    assert result["ok"] and result["committed"], result
    revised = resources.current_ref(obj, "object")
    assert revised["revision"] > ref["revision"] and target() == revised
    with patch.object(OffScreen, "draw_view3d", side_effect=lambda *a, **k: setattr(obj.location, "x", 0.1)):
        assert target() is None, "an edit during draw invalidates the frame"
    assert resources.current_ref(obj) == revised
    obj.location.x = 0
    layer.update()
    assert target() == revised
    vertex = obj.data.vertices[0]
    coordinate = vertex.co.copy()
    vertex.co.x += 0.1
    before = revisions.external_fence_state()
    assert target() is None and revisions.external_fence_state() == before
    # Evaluating the graph can invalidate RNA references into a mesh. Reacquire the vertex.
    obj.data.vertices[0].co = coordinate
    layer.update()
    assert obj.data.vertices[0].co == coordinate
    assert target() == revised
    obj[resources.NAMESPACE] = resources.encode_record({**revised, "revision": 900})
    assert target() is None
    obj[resources.NAMESPACE] = resources.encode_record(revised)
    clone = obj.copy()
    scene.collection.objects.link(clone)
    obj.hide_set(True)
    layer.update()
    assert target() is None, "a copied namespace cannot carry the session owner's identity"


assert bpy.app.version == (4, 2, 23) and bpy.app.background and bpy.app.factory_startup
with patch.dict(sys.modules, {"gpu": gpu}):
    check_binding(check_camera())
print("view evidence: native managed data, synthetic GPU, camera fallback checked")
