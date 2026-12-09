"""Unit checks for the render view helpers (no GPU, no window).

Covers the two shapes that used to break cross-version:
- GPUTexture.read() Buffer unpacking (4.2/4.5 non-contiguous vs 5.2 contiguous);
- "x,y,z" coordinate strings for custom views (the old custom see 502).
"""

from __future__ import annotations

import importlib
import json
import pathlib
import sys
import types

import bpy_stub
import pytest

bpy_stub.install()

import bpy  # noqa: E402  （bpy_stub 装好之后才能导入）

ROOT = pathlib.Path(__file__).resolve().parents[3]
PY_ROOT = ROOT / "blender" / "python"


def _load_view():
    """Import the real package with a stub kernel so no bpy is needed."""
    kernel = types.ModuleType("dsh_rt_kernel")
    kernel.dsh_kit = types.SimpleNamespace(
        j=lambda value: value if isinstance(value, str) else str(value),
        Api=lambda spec: spec,
        api=lambda spec: spec,
    )
    previous = sys.modules.get("dsh_rt_kernel")
    sys.modules["dsh_rt_kernel"] = kernel
    for name in [n for n in sys.modules if n == "dsh_blender_runtime" or n.startswith("dsh_blender_runtime.")]:
        sys.modules.pop(name, None)
    sys.path.insert(0, str(PY_ROOT))
    try:
        module = importlib.import_module("dsh_blender_runtime.render.view")
        return module
    finally:
        sys.path.remove(str(PY_ROOT))
        if previous is None:
            sys.modules.pop("dsh_rt_kernel", None)
        else:
            sys.modules["dsh_rt_kernel"] = previous



def _view_modules(module):
    """The package itself plus every already-imported submodule."""
    names = [n for n in sys.modules if n.startswith("dsh_blender_runtime.render.view.")]
    return [module] + [sys.modules[n] for n in names]


def _patch(monkeypatch, module, name, value):
    """Patch every copy of `name` (imports bind per module, so patch them all)."""
    for target in _view_modules(module):
        monkeypatch.setattr(target, name, value, raising=False)


RED = bytes([255, 0, 0, 255])


def test_contiguous_buffer_is_copied_without_to_list():
    module = _load_view()
    raw = RED + bytes([0, 255, 0, 255]) + bytes([0, 0, 255, 255]) + bytes([9, 9, 9, 255])
    assert module._texture_rgba(memoryview(raw), 2, 2) == raw


def test_non_contiguous_buffer_falls_back_to_to_list():
    module = _load_view()

    class Buffer:
        def to_list(self):
            return [[[255, 0, 0, 255], [0, 255, 0, 255]], [[0, 0, 255, 255], [9, 9, 9, 255]]]

    expected = RED + bytes([0, 255, 0, 255]) + bytes([0, 0, 255, 255]) + bytes([9, 9, 9, 255])
    assert module._texture_rgba(Buffer(), 2, 2) == expected


def test_flat_to_list_is_flattened_depth_agnostically():
    module = _load_view()

    class Buffer:
        def to_list(self):
            return [255, 0, 0, 255, 0, 255, 0, 255]

    assert module._texture_rgba(Buffer(), 2, 1) == RED + bytes([0, 255, 0, 255])


def test_strided_memoryview_is_rejected_instead_of_copied_blindly():
    module = _load_view()
    base = bytearray(32)
    strided = memoryview(base)[::2]
    assert strided.c_contiguous is False
    try:
        module._texture_rgba(strided, 2, 2)
    except RuntimeError as exc:
        assert "contiguous" in str(exc)
    else:
        raise AssertionError("non-contiguous buffers must not be copied blindly")


def test_contiguous_but_wrongly_shaped_buffer_is_rejected():
    module = _load_view()
    raw = b"\x00" * 16
    wrongly_shaped = memoryview(raw).cast("B", shape=[4, 2, 2])
    assert wrongly_shaped.c_contiguous is True
    try:
        module._texture_rgba(wrongly_shaped, 2, 2)
    except RuntimeError as exc:
        assert "contiguous" in str(exc)
    else:
        raise AssertionError("a contiguous buffer with the wrong shape must not be copied blindly")


def test_wrong_readback_size_raises():
    module = _load_view()
    try:
        module._texture_rgba(memoryview(b"1234"), 2, 2)
    except RuntimeError as exc:
        assert "16" in str(exc)
    else:
        raise AssertionError("size mismatch must raise")


def test_spec_accepts_csv_coordinates_of_custom_views():
    module = _load_view()
    spec = module._spec({"from": "6,-6,4", "look_at": "0,0,0", "mode": "viewport"})
    assert spec["from"] == [6.0, -6.0, 4.0]
    assert spec["look_at"] == [0.0, 0.0, 0.0]


def test_current_view_pose_uses_the_frozen_view_matrix():
    module = _load_view()

    class Row:
        def __init__(self, values):
            self.values = values

        def __getitem__(self, index):
            return self.values[index]

    class Matrix:
        def __init__(self, rows, translation):
            self.rows = [Row(row) for row in rows]
            self.translation = types.SimpleNamespace(x=translation[0], y=translation[1], z=translation[2])

        def __getitem__(self, index):
            return self.rows[index]

        def inverted(self):
            return self

    world = Matrix(
        [[1, 0, 0, 4], [0, 1, 0, -4], [0, 0, 1, 3], [0, 0, 0, 1]],
        (4, -4, 3),
    )
    view = types.SimpleNamespace(inverted=lambda: world)
    assert module._pose_from_view_matrix(view) == ([4.0, -4.0, 3.0], [4.0, -4.0, 2.0])


def test_spec_rejects_incomplete_coordinates():
    module = _load_view()
    for bad in ("6,-6", "a,b,c", [1, 2]):
        try:
            module._spec({"from": bad})
        except ValueError:
            continue
        raise AssertionError("bad coordinate %r must raise" % (bad,))


def _camera_fixture(ctype="ORTHO"):
    class Vec:
        def __init__(self, x, y, z):
            self.x, self.y, self.z = x, y, z

    class Quaternion:
        def __matmul__(self, value):
            return Vec(0.0, 0.0, -1.0)

    class World:
        translation = Vec(1.0, 2.0, 3.0)

        def to_quaternion(self):
            return Quaternion()

        def inverted(self):
            return "view-matrix"

    camera_data = types.SimpleNamespace(
        type=ctype,
        lens=35.0,
        sensor_width=36.0,
        sensor_fit="AUTO",
        clip_start=0.1,
        clip_end=1000.0,
        ortho_scale=12.0,
        shift_x=0.0,
        shift_y=0.0,
        dof=types.SimpleNamespace(use_dof=False),
    )

    class Evaluated:
        matrix_world = World()
        data = camera_data

        def calc_matrix_camera(self, depsgraph, x=0, y=0):
            return {"x": x, "y": y}

    class Camera:
        name = "Cam"
        data = camera_data

        def evaluated_get(self, depsgraph):
            return Evaluated()

    return Camera()


def _camera_scene():
    return types.SimpleNamespace(
        frame_current=1,
        render=types.SimpleNamespace(
            resolution_x=1920,
            resolution_y=1080,
            pixel_aspect_x=1.0,
            pixel_aspect_y=1.0,
            use_motion_blur=False,
        )
    )


def test_camera_capture_publishes_evaluated_ortho_metadata(monkeypatch):
    module = _load_view()
    monkeypatch.setattr(bpy, "context", types.SimpleNamespace(
        evaluated_depsgraph_get=lambda: "depsgraph"))
    spec = {"max_size": 544}

    view, proj, width, height, extra = module._camera_matrices(
        spec, _camera_scene(), _camera_fixture())

    assert view == "view-matrix"
    assert proj == {"x": 544, "y": 306}
    assert (width, height) == (544, 306)
    # The /view header and the presence frustum read these from spec: an
    # orthographic camera must publish ortho + ortho_scale, never a perspective
    # cone with the defaults.
    assert spec["ortho"] is True
    assert spec["ortho_scale"] == 12.0
    assert spec["sensor"] == 36.0
    assert spec["sensor_fit"] == "AUTO"
    assert spec["clip_start"] == 0.1
    assert spec["clip_end"] == 1000.0
    assert spec["lens"] == 35.0
    assert spec["from"] == [1.0, 2.0, 3.0]
    assert spec["look_at"] == [1.0, 2.0, 2.0]
    assert extra["camera"] == "Cam"
    assert extra["preview_only"] is True


@pytest.mark.parametrize("bad", [600, 1000, "big"])
def test_camera_max_size_only_accepts_the_documented_tiers(monkeypatch, bad):
    module = _load_view()
    monkeypatch.setattr(bpy, "context", types.SimpleNamespace(
        evaluated_depsgraph_get=lambda: "depsgraph"))
    with pytest.raises(RuntimeError) as exc:
        module._camera_matrices({"max_size": bad}, _camera_scene(), _camera_fixture())
    assert "invalid_params" in str(exc.value)


def test_pano_camera_is_rejected_before_any_capture(monkeypatch):
    module = _load_view()
    monkeypatch.setattr(bpy, "context", types.SimpleNamespace(
        evaluated_depsgraph_get=lambda: "depsgraph"))
    with pytest.raises(RuntimeError) as exc:
        module._camera_matrices({}, _camera_scene(), _camera_fixture("PANO"))
    assert "PANO" in str(exc.value)


# issue #98: a Windows/RTX driver readback returned stripes and a greyscale
# palette while render.opengl and screen.screenshot were fine. The capture path
# has to notice that its own readback is broken (a clear + read-back probe), and
# then fall back to the same-session render path with the loss stated, instead of
# shipping a plausible-looking broken frame.

PROBE_GREEN = [25, 153, 51, 255]


def _probe_colour(module):
    return [int(c) for c in module._PROBE_COLOR]


def _fake_readback(size, color=None):
    px = bytes([25, 153, 51, 255])
    return px * int(size[0]) * int(size[1])


def test_readback_probe_accepts_the_clear_colour_and_reads_once(monkeypatch):
    module = _load_view()
    calls = []

    def read(size, color=None):
        calls.append(size)
        return _fake_readback(size, color)

    _patch(monkeypatch, module, "_probe_texture_readback", read)
    first = module._readback_probe()
    second = module._readback_probe()
    assert first["ok"] is True
    assert first["first_px"][:3] == _probe_colour(module)[:3]
    assert second["ok"] is True
    assert len(calls) == 1, "the probe must run once per process, not per capture"


def test_readback_probe_flags_a_greyscale_readback(monkeypatch):
    module = _load_view()

    def grey(size, color=None):
        return bytes([64, 64, 64, 255]) * int(size[0]) * int(size[1])

    _patch(monkeypatch, module, "_probe_texture_readback", grey)
    probe = module._readback_probe(force=True)
    assert probe["ok"] is False
    assert probe["first_px"][:3] == [64, 64, 64]
    assert "读回" in probe["reason"]


def test_readback_probe_reports_a_gpu_failure(monkeypatch):
    module = _load_view()

    def boom(size, color=None):
        raise RuntimeError("no GL context")

    _patch(monkeypatch, module, "_probe_texture_readback", boom)
    probe = module._readback_probe(force=True)
    assert probe["ok"] is False
    assert "no GL context" in probe["reason"]


def _good_probe():
    return {"ok": True, "expected": list(PROBE_GREEN), "first_px": list(PROBE_GREEN), "reason": None}


IDENTITY = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]


def _stub_matrices(monkeypatch, module):
    """The bpy stub's mathutils has no Vector.length; the receipt matrix is not under test."""
    _patch(monkeypatch, module, "make_view_matrix", lambda frm, look_at: [list(r) for r in IDENTITY])
    _patch(monkeypatch, module, "make_proj_matrix", lambda *a, **k: [list(r) for r in IDENTITY])


def _png(tmp_path, name="frame.png"):
    path = tmp_path / name
    path.write_bytes(b"x" * 20000)
    return path


@pytest.mark.parametrize("mode", ["camera", "current", "viewport"])
def test_capture_falls_back_to_render_with_a_warning(monkeypatch, tmp_path, mode):
    module = _load_view()
    _patch(monkeypatch, module, "_j", lambda value: value)
    _stub_matrices(monkeypatch, module)
    _patch(monkeypatch, module, "_readback_probe", lambda force=False: _good_probe())
    _patch(
            monkeypatch,
            module, "_capture_viewport", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no viewport"))
    )
    _patch(monkeypatch, module, "_capture_render", lambda s: (b"", {"method": "render.opengl"}))
    spec = {
        "mode": mode,
        "path": str(_png(tmp_path)),
        "width": 64,
        "height": 64,
        "overlays": True,
        "background": False,
        "color_management": True,
    }
    if mode == "camera":
        spec["camera"] = "Cam"
        cam = types.SimpleNamespace(type="CAMERA")
        monkeypatch.setattr(
            bpy, "data", types.SimpleNamespace(objects=types.SimpleNamespace(get=lambda name: cam))
        )
        _patch(monkeypatch, module, "_camera_matrices", lambda s, scene, cam: (None, None, 64, 64, {}))
    if mode == "current":
        _patch(monkeypatch, module, "_find_view3d", lambda area=None: (None, None, None, None))
        _patch(
            monkeypatch,
            module,
            "_current_matrices",
            lambda space, reg, w, h: (_ for _ in ()).throw(RuntimeError("no frozen matrix")),
        )
    out = json.loads(module.capture(spec))
    assert out["ok"] is True
    assert out["mode"] == "render"
    assert out["fallback_from"]
    assert "render.opengl" in out["warning"]
    assert "overlays" in out["warning"]


def test_capture_drops_a_viewport_frame_when_the_readback_is_broken(monkeypatch, tmp_path):
    module = _load_view()
    _patch(monkeypatch, module, "_j", lambda value: value)
    _stub_matrices(monkeypatch, module)
    _patch(
            monkeypatch,
            module,
        "_readback_probe",
        lambda force=False: {
            "ok": False,
            "expected": list(PROBE_GREEN),
            "first_px": [64, 64, 64, 255],
            "reason": "GPU 读回与清屏色不符：期望 [25, 153, 51, 255]，得到 [64, 64, 64, 255]",
        },
    )
    _patch(
            monkeypatch,
            module,
        "_capture_viewport",
        lambda *a, **k: (bytes([255, 0, 0, 255]) * 64 * 64, {"method": "gpu_offscreen"}),
    )
    _patch(monkeypatch, module, "_capture_render", lambda s: (b"", {"method": "render.opengl"}))
    out = json.loads(module.capture({"mode": "viewport", "path": str(_png(tmp_path)), "width": 64, "height": 64}))
    assert out["mode"] == "render"
    assert "读回" in out["fallback_from"]
    assert out["warning"]


def test_capture_keeps_the_viewport_frame_when_the_probe_passes(monkeypatch, tmp_path):
    module = _load_view()
    _patch(monkeypatch, module, "_j", lambda value: value)
    _stub_matrices(monkeypatch, module)
    _patch(monkeypatch, module, "_readback_probe", lambda force=False: _good_probe())
    _patch(
            monkeypatch,
            module,
        "_capture_viewport",
        lambda *a, **k: (bytes([255, 0, 0, 255]) * 64 * 64, {"method": "gpu_offscreen"}),
    )
    _patch(
            monkeypatch,
            module, "_capture_render", lambda s: (_ for _ in ()).throw(AssertionError("must not render"))
    )
    _patch(monkeypatch, module, "write_png", lambda p, w, h, rgba: 20000)
    out = json.loads(module.capture({"mode": "viewport", "path": str(_png(tmp_path)), "width": 64, "height": 64}))
    assert out["fallback_from"] is None
    assert out["warning"] is None
