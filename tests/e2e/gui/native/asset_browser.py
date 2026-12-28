# -*- coding: utf-8 -*-
"""GUI native E2E: Asset Browser DSH Assets sidebar and send operator.

Runs inside a real Blender window through the GUI harness. The panel itself is
Blender UI, so draw() receives a lightweight layout recorder backed by a real
Blender context + real asset paths; operator poll/execute checks counts and
forwards only selected asset refs.
"""

from __future__ import annotations

import hashlib
import http.client
import importlib
import json
import os
import subprocess
import sys
from pathlib import Path

import bpy


def _repo_root():
    return Path(__file__).resolve().parents[4]


def _load_addon_modules():
    addon_root = str(_repo_root() / "blender" / "addon")
    if addon_root not in sys.path:
        sys.path.insert(0, addon_root)
    panel_mod = importlib.import_module("dsh_blender_bridge.ui.panels.asset_browser")
    operators = importlib.import_module("dsh_blender_bridge.ui.operators")
    selection = importlib.import_module("dsh_blender_bridge.commands.selection")
    return panel_mod, operators, selection


class _FakeLayout:
    def __init__(self):
        self.labels = []
        self.operators = []
        self.enabled = True
        self.scale_x = 1.0
        self.scale_y = 1.0

    def label(self, text="", icon="NONE", **_kw):
        self.labels.append(str(text))

    def operator(self, idname, text="", icon="NONE", **_kw):
        self.operators.append({"idname": str(idname), "text": str(text), "enabled": bool(self.enabled)})
        return self

    def row(self, **_kw):
        return self

    def box(self, **_kw):
        return self

    def column(self, **_kw):
        return self

    def split(self, **_kw):
        return self

    def separator(self, **_kw):
        pass

    def prop(self, *_a, **_kw):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_a):
        return False


class _Ctx:
    def __init__(self, selected_assets):
        self.selected_assets = list(selected_assets)
        self.scene = bpy.context.scene
        self.region = getattr(bpy.context, "region", None)
        self.area = getattr(bpy.context, "area", None)
        self.preferences = getattr(bpy.context, "preferences", None)
        self.window_manager = getattr(bpy.context, "window_manager", None)
        self.active_object = getattr(bpy.context, "active_object", None)

    def __getattr__(self, name):
        return getattr(bpy.context, name)


class _Rep:
    """AssetRepresentation-shaped adapter backed by real Blender files/IDs."""

    def __init__(self, name, id_type, library_path, full_path, local_id=None):
        self.name = name
        self.id_type = id_type
        self.full_library_path = library_path
        self.full_path = full_path
        self.local_id = local_id
        self.metadata = {"description": "", "tags": []}


_ID_URI_SEGMENTS = {"OBJECT": "Object", "NODETREE": "NodeTree", "MATERIAL": "Material"}


def _asset_uri(library_path, id_type, name):
    segment = _ID_URI_SEGMENTS.get(id_type, id_type.title())
    tail = segment + "\\" + name
    base = str(library_path).rstrip("/\\") if library_path else ""
    return base + "\\" + tail if base else tail


def _make_object(name, asset=True):
    me = bpy.data.meshes.new(name + "_mesh")
    me.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0)], [], [(0, 1, 2)])
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if asset:
        ob.asset_mark()
    bpy.context.view_layer.update()
    return ob


def _library_files(ctx, root):
    dsh_dir = Path(root) / "dsh"
    user_dir = Path(root) / "user"
    dsh_dir.mkdir(parents=True, exist_ok=True)
    user_dir.mkdir(parents=True, exist_ok=True)
    # Real asset files on disk so the panel display has real library paths.
    dsh_ob = _make_object("DSH_Chair")
    dsh_path = dsh_dir / "Chair.blend"
    bpy.data.libraries.write(str(dsh_path), {dsh_ob})
    bpy.data.objects.remove(dsh_ob, do_unlink=True)
    user_ob = _make_object("User_Lamp")
    user_path = user_dir / "Lamp.blend"
    bpy.data.libraries.write(str(user_path), {user_ob})
    bpy.data.objects.remove(user_ob, do_unlink=True)
    current = _make_object("Current_Chair")
    return str(dsh_path), str(user_path), current


def test_asset_browser_panel_and_send(ctx):
    panel_mod, operators, selection = _load_addon_modules()
    panel_cls = getattr(panel_mod, "DSHBB_PT_AssetBrowser", None)
    ctx.require("asset.gui.panel_class", panel_cls is not None, "missing DSHBB_PT_AssetBrowser")
    ctx.check(
        "asset.gui.panel_space",
        getattr(panel_cls, "bl_space_type", "") == "FILE_BROWSER",
        getattr(panel_cls, "bl_space_type", ""),
    )
    ctx.check(
        "asset.gui.panel_region",
        getattr(panel_cls, "bl_region_type", "") == "TOOL_PROPS",
        getattr(panel_cls, "bl_region_type", ""),
    )
    ctx.check(
        "asset.gui.panel_label", getattr(panel_cls, "bl_label", "") == "DSH Assets", getattr(panel_cls, "bl_label", "")
    )
    op_cls = getattr(operators, "DSHBB_OT_SendAssetToDSH", None)
    ctx.require("asset.gui.operator_class", op_cls is not None, "missing DSHBB_OT_SendAssetToDSH")
    ctx.check(
        "asset.gui.operator_idname",
        getattr(op_cls, "bl_idname", "") == "dshbb.send_asset_to_dsh",
        getattr(op_cls, "bl_idname", ""),
    )

    root = Path(ctx.test_dir) / "libraries"
    dsh_path, user_path, current = _library_files(ctx, root)
    facts = importlib.import_module("dsh_blender_runtime.kernel.facts")
    facts.apply_session(assets={"root": str(Path(root) / "dsh")}, env=dict(os.environ))
    essentials_root = Path(bpy.utils.system_resource("DATAFILES", path="assets"))
    essentials_files = sorted(str(p) for p in essentials_root.rglob("*.blend")) if essentials_root.is_dir() else []
    ctx.require("asset.gui.essentials_present", bool(essentials_files), str(essentials_root))
    essentials_file = essentials_files[0]

    reps = [
        _Rep("Chair", "OBJECT", dsh_path, _asset_uri(dsh_path, "OBJECT", "Chair")),
        _Rep("UserLamp", "OBJECT", user_path, _asset_uri(user_path, "OBJECT", "UserLamp")),
        _Rep(
            "Smooth by Angle",
            "NODETREE",
            essentials_file,
            _asset_uri(essentials_file, "NODETREE", "Smooth by Angle"),
        ),
        _Rep(
            "Current_Chair",
            "OBJECT",
            "",
            _asset_uri("", "OBJECT", "Current_Chair"),
            local_id=current,
        ),
    ]

    def draw_with(selected):
        layout = _FakeLayout()
        c = _Ctx(selected)
        view = type("PanelView", (), {})()
        view.layout = layout
        view._draw_impl = panel_cls._draw_impl.__get__(view, panel_cls)
        panel_cls.draw(view, c)
        return layout

    empty_layout = draw_with([])
    ctx.check("asset.gui.empty_draw_no_throw", isinstance(empty_layout.labels, list), empty_layout.labels)
    ctx.check(
        "asset.gui.empty_hint",
        any("0" in t or "未选" in t or "没有" in t for t in empty_layout.labels),
        empty_layout.labels,
    )
    ctx.check(
        "asset.gui.empty_operator_disabled",
        bool(empty_layout.operators)
        and all(op["enabled"] is False for op in empty_layout.operators)
        and op_cls.poll(_Ctx([])) is False,
        empty_layout.operators,
    )

    one_layout = draw_with(reps[:1])
    ctx.check(
        "asset.gui.one_enabled",
        op_cls.poll(_Ctx(reps[:1])) is True
        and any(op["idname"] == "dshbb.send_asset_to_dsh" and op["enabled"] is True for op in one_layout.operators),
        one_layout.operators,
    )
    ctx.check("asset.gui.one_shows_name", any("Chair" in t for t in one_layout.labels), one_layout.labels)

    twenty = [
        _Rep("Asset%02d" % i, "OBJECT", dsh_path, _asset_uri(dsh_path, "OBJECT", "Asset%02d" % i)) for i in range(20)
    ]
    twenty_layout = draw_with(twenty)
    ctx.check(
        "asset.gui.twenty_enabled",
        op_cls.poll(_Ctx(twenty)) is True and any(op["enabled"] is True for op in twenty_layout.operators),
        twenty_layout.operators,
    )
    twenty_one = twenty + [_Rep("Asset20", "OBJECT", dsh_path, _asset_uri(dsh_path, "OBJECT", "Asset20"))]
    many_layout = draw_with(twenty_one)
    ctx.check(
        "asset.gui.twentyone_disabled",
        op_cls.poll(_Ctx(twenty_one)) is False and any(op["enabled"] is False for op in many_layout.operators),
        many_layout.operators,
    )
    ctx.check("asset.gui.twentyone_hint", any("20" in t for t in many_layout.labels), many_layout.labels)

    four_layout = draw_with(reps)
    joined = "\n".join(four_layout.labels)
    ctx.check(
        "asset.gui.four_sources_names",
        all(name in joined for name in ("Chair", "UserLamp", "Smooth by Angle")),
        four_layout.labels,
    )
    ctx.check(
        "asset.gui.four_sources_paths",
        dsh_path in joined and user_path in joined and (essentials_file in joined or "Essentials" in joined),
        four_layout.labels,
    )
    ctx.check("asset.gui.shows_id_type", "OBJECT" in joined and "NODETREE" in joined, four_layout.labels)

    before_objects = sorted(o.name for o in bpy.data.objects)
    before_images = len(bpy.data.images)
    before_filepath = bpy.data.filepath
    before_library_hashes = {
        path: hashlib.sha256(Path(path).read_bytes()).hexdigest() for path in (dsh_path, user_path)
    }
    before_reps = [(rep.name, rep.id_type) for rep in reps]
    calls = []
    orig_send = getattr(selection, "send_asset_to_dsh")

    def capture_send(selected, *a, **k):
        calls.append(list(selected))
        return orig_send(selected, *a, **k)

    selection.send_asset_to_dsh = capture_send
    try:

        class _Self:
            reports = []

            def report(self, level, message):
                self.reports.append((set(level), str(message)))

        self_obj = _Self()
        poll_ok = op_cls.poll(_Ctx(reps))
        status = op_cls.execute(self_obj, _Ctx(reps))
    finally:
        selection.send_asset_to_dsh = orig_send

    ctx.check(
        "asset.gui.execute_forwards_selection",
        len(calls) == 1 and len(calls[0]) == 4 and status == {"FINISHED"},
        {"calls": len(calls), "status": status, "poll": poll_ok},
    )
    ctx.check(
        "asset.gui.execute_reports",
        any(level == {"INFO"} and "已发送 4 个资产" in message for level, message in self_obj.reports),
        self_obj.reports,
    )
    ctx.check(
        "asset.gui.read_only_scene",
        sorted(o.name for o in bpy.data.objects) == before_objects,
        sorted(o.name for o in bpy.data.objects),
    )
    ctx.check("asset.gui.read_only_thumbnails", len(bpy.data.images) == before_images, len(bpy.data.images))
    ctx.check("asset.gui.read_only_current_file", bpy.data.filepath == before_filepath, bpy.data.filepath)
    ctx.check(
        "asset.gui.read_only_selection",
        [(rep.name, rep.id_type) for rep in reps] == before_reps,
        [(rep.name, rep.id_type) for rep in reps],
    )
    ctx.check(
        "asset.gui.read_only_library_files",
        all(
            hashlib.sha256(Path(path).read_bytes()).hexdigest() == digest
            for path, digest in before_library_hashes.items()
        ),
        list(before_library_hashes),
    )

    base_url = selection.gateway_http_url()
    port = int(base_url.rsplit(":", 1)[1])
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    conn.request("GET", "/host/selection/latest")
    latest_response = conn.getresponse()
    latest_body = latest_response.read().decode("utf-8")
    conn.close()
    latest = json.loads(latest_body)
    sel_latest = latest.get("selection") or {}
    latest_assets = sel_latest.get("assets") or []
    ctx.check(
        "asset.gui.latest_kind_count_refs",
        latest_response.status == 200
        and latest.get("unconsumed") is True
        and sel_latest.get("kind") == "asset"
        and sel_latest.get("count") == 4
        and len(latest_assets) == 4
        and {item.get("source") for item in latest_assets} == {"dsh", "user", "essentials", "current_file"},
        latest,
    )
    ctx.check(
        "asset.gui.latest_names",
        set(sel_latest.get("names") or []) == {"Chair", "UserLamp", "Smooth by Angle", "Current_Chair"},
        sel_latest.get("names"),
    )
    latest_encoded = json.dumps(latest, ensure_ascii=False)
    ctx.check(
        "asset.gui.latest_no_pixels_or_version",
        "thumbnail" not in latest_encoded and "pixels" not in latest_encoded and "sourceVersion" not in latest_encoded,
        latest_encoded[:500],
    )

    draft_script = (
        "import { selectionMessageText } from './lib/surfaces/core/selection.js';"
        " import { selectionChipTitle } from './lib/tui/selection.js';"
        " const p = JSON.parse(process.argv[1]);"
        " console.log(JSON.stringify({ text: selectionMessageText(p), chip: selectionChipTitle(p.selection) }));"
    )
    draft_proc = subprocess.run(
        ["node", "--input-type=module", "-e", draft_script, json.dumps(latest, ensure_ascii=False)],
        cwd=str(_repo_root()),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=15,
    )
    draft = json.loads(draft_proc.stdout) if draft_proc.returncode == 0 and draft_proc.stdout.strip() else {}
    draft_text = str(draft.get("text") or "")
    chip_text = str(draft.get("chip") or "")
    ctx.check(
        "asset.gui.draft_text_shared",
        draft_proc.returncode == 0
        and all(name in draft_text for name in ("Chair", "UserLamp", "Smooth by Angle", "Current_Chair"))
        and all(label in draft_text for label in ("DSH 托管库", "用户库", "Essentials 内置库", "当前文件"))
        and "asset_import" in draft_text
        and "asset_get" in draft_text,
        {"rc": draft_proc.returncode, "stderr": draft_proc.stderr[-300:], "text": draft_text},
    )
    ctx.check("asset.gui.draft_chip_tui", "资产" in chip_text and "4" in chip_text, chip_text)

    payload = selection.build_asset_payload(reps, include_current_command=True)
    ctx.require("asset.gui.payload_built", isinstance(payload, dict) and payload.get("ok") is not False, payload)
    sel = payload.get("selection") or {}
    assets = sel.get("assets") or []
    ctx.check(
        "asset.gui.payload_kind_count",
        sel.get("kind") == "asset" and sel.get("count") == len(reps) and len(assets) == len(reps),
        sel,
    )
    srcs = {a.get("source") for a in assets if isinstance(a, dict)}
    ctx.check("asset.gui.payload_sources", srcs == {"dsh", "user", "essentials", "current_file"}, srcs)
    encoded = json.dumps(payload, ensure_ascii=False)
    ctx.check(
        "asset.gui.payload_no_pixels_or_version",
        "thumbnail" not in encoded and "pixels" not in encoded and "sourceVersion" not in encoded,
        encoded[:500],
    )
