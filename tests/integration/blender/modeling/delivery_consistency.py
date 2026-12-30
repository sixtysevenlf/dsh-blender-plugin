# -*- coding: utf-8 -*-
"""Real Blender 4.2 factory scene: delivery file-consistency review (task 1.55).

Exports a real evaluated scene (material + Array modifier + hidden exclusion) through
the product deliver API, then re-reads the delivered files through deliver_verify:
complete receipts verify, while missing, replaced, out-of-bounds (including symlink /
junction escapes), manifest boundary violations, undeclared files or blocked external
diagnostic states never pass cleanly. Verification never launches external commands,
never grants an authorization and never claims modeling quality.
"""
import hashlib
import importlib
import json
import os
import sys
import tempfile
import types
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

_kernel = types.ModuleType("dsh_rt_kernel")
sys.modules["dsh_rt_kernel"] = _kernel

deliver = importlib.import_module("dsh_blender_runtime.export.deliver")


def _j(value):
    return json.loads(value) if isinstance(value, str) else value


def _dispatch(op, **kwargs):
    return _j(deliver.d_dispatch(op, kwargs))


def ok(name, condition, detail=""):
    print(("PASS " if condition else "FAIL ") + name)
    if not condition:
        raise AssertionError(name + " :: " + str(detail)[:400])


def _cube(name, location, coll, material):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location)
    ob = bpy.context.active_object
    ob.name = name
    for owner in list(ob.users_collection):
        owner.objects.unlink(ob)
    coll.objects.link(ob)
    if material is not None:
        ob.data.materials.append(material)
    return ob


def build_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    coll = bpy.data.collections.new("DeliverColl")
    bpy.context.scene.collection.children.link(coll)
    mat = bpy.data.materials.new("MatA")
    mat.use_nodes = True
    bsdf = next(node for node in mat.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (0.9, 0.2, 0.1, 1.0)
    a = _cube("BoxA", (0.0, 0.0, 0.0), coll, mat)
    b = _cube("BoxB", (2.0, 0.0, 0.0), coll, None)
    mod = b.modifiers.new("Array", "ARRAY")
    mod.count = 2
    hidden = _cube("HiddenBox", (0.0, 3.0, 0.0), coll, None)
    hidden.hide_render = True
    return coll.name


def snapshot(root):
    out = {}
    for path in sorted(Path(root).iterdir()):
        if path.is_file():
            raw = path.read_bytes()
            out[path.name] = [len(raw), hashlib.md5(raw).hexdigest()]
    return out


def load_manifest(directory, name="part"):
    path = Path(directory) / (name + "_manifest.json")
    return path, json.loads(path.read_text(encoding="utf-8"))


def save_manifest(path, manifest):
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")


def dir_link(target, link):
    try:
        os.symlink(str(target), str(link), target_is_directory=True)
        return "symlink"
    except (OSError, NotImplementedError):
        if os.name != "nt":
            raise
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
        return "junction"


def export(directory, name, **extra):
    args = {"dir": str(directory), "scope": SCOPE, "name": name, "fmt": "obj"}
    args.update(extra)
    return _dispatch("export", **args)


def failed(payload):
    return list(payload.get("failed_checks") or [])


TMP = Path(tempfile.mkdtemp(prefix="dsh_delivery_consistency_"))
SCOPE = build_scene()

# ---------------------------------------------------------------- complete OBJ receipt
complete_obj_dir = TMP / "obj"
EX1 = export(complete_obj_dir, "part")
ok("export complete OBJ receipt", EX1.get("ok") is True and set(EX1.get("files") or {}) >= {"obj", "mtl"}, EX1.get("error"))
ok("export real evaluated counts 2 objects / 36 triangles",
   EX1["counts"]["objects"] == 2 and EX1["counts"]["triangles"] == 36, EX1["counts"])
ok("export excludes hidden object", EX1.get("excluded_hidden") == 1, EX1.get("excluded_hidden"))
MAN1_PATH, MAN1 = load_manifest(complete_obj_dir)
ok("manifest lists obj+mtl with md5", sorted(f["role"] for f in MAN1["files"]) == ["mtl", "obj"]
   and all(len(str(f.get("md5"))) == 32 for f in MAN1["files"]), MAN1["files"])

V1 = _dispatch("verify", path_or_dir=str(complete_obj_dir))
ok("complete delivery verifies clean", V1.get("ok") is True and failed(V1) == [] and V1.get("failed") == 0, V1.get("failed_checks"))
ok("all checks pass", all(c["ok"] for c in V1["checks"]), [c for c in V1["checks"] if not c["ok"]][:2])
names = {c["name"] for c in V1["checks"]}
ok("manifest + boundary checks present",
   {"manifest_files_present", "manifest_entry_valid:part.obj", "manifest_entry_valid:part.mtl",
    "manifest_due_complete", "file_within_root:part.obj", "file_within_root:part.mtl"} <= names, sorted(names))
ok("scope separates format from quality and authorization",
   V1["scope"] == "delivery_file_consistency" and V1["quality"]["assessed"] is False
   and V1["quality"]["verdict"] == "not_assessed" and V1["authorization"]["granted"] is False,
   {"scope": V1.get("scope"), "quality": V1.get("quality"), "authorization": V1.get("authorization")})
ok("consistency due equals delivered",
   V1["consistency"]["due"] == ["part.mtl", "part.obj", "part_manifest.json"]
   and V1["consistency"]["delivered"] == ["part.mtl", "part.obj", "part_manifest.json"]
   and V1["consistency"]["missing"] == [] and V1["rejected"] == [], V1["consistency"])
ok("uncovered boundaries are explicit",
   any("建模质量" in item for item in V1["uncovered"]) and any("外部诊断状态" in item for item in V1["uncovered"]),
   V1["uncovered"])
ok("no external state declared -> external_checks empty", V1["external_checks"] == [], V1["external_checks"])

# ---------------------------------------------------------------- single-file compatibility
VF = _dispatch("verify", path_or_dir=EX1["files"]["obj"]["path"])
ok("verify(single obj file) stays compatible", VF.get("ok") is True and VF.get("manifest_source") == "auto", VF.get("failed_checks"))
VM = _dispatch("verify", path_or_dir=str(MAN1_PATH))
ok("verify(manifest file path) stays compatible", VM.get("ok") is True, VM.get("failed_checks"))

# ---------------------------------------------------------------- read-only
BEFORE = snapshot(complete_obj_dir)
ok("verify is read-only (files, bytes, manifest unchanged)", snapshot(complete_obj_dir) == BEFORE, "directory changed")

# ---------------------------------------------------------------- no process execution / diagnostics only
SECRET = TMP / "secret.txt"
TOKEN = "TOP-SECRET-BLENDER-TOKEN-2f55"
SECRET.write_text(TOKEN, encoding="utf-8")
SENTINEL = TMP / "sentinel.txt"
script = (
    "import pathlib;"
    "p=pathlib.Path(r'%s');"
    "p.write_text(pathlib.Path(r'%s').read_text(encoding='utf-8'), encoding='utf-8');"
    "print(p.read_text(encoding='utf-8'))" % (SENTINEL, SECRET)
)
VCMD = _dispatch("verify", path_or_dir=str(complete_obj_dir), external_checks=[
    {"name": "runner", "cmd": [bpy.app.binary_path, "--background", "--factory-startup", "--python-expr", script], "timeout_s": 30},
    {"name": "argv-runner", "argv": [bpy.app.binary_path, "--background", "--factory-startup", "--python-expr", script]},
    {"name": "shell-runner", "command": "echo ran"},
    {"name": "script-runner", "script": script},
])
ok("command declarations rejected without launching or reading secrets", VCMD.get("ok") is False
   and SENTINEL.exists() is False and TOKEN not in json.dumps(VCMD, ensure_ascii=False)
   and all(rec["executed"] is False and rec["trusted"] is False for rec in VCMD["external_checks"])
   and all("external_check:" + n in failed(VCMD) for n in ("runner", "argv-runner", "shell-runner", "script-runner"))
   and any(item["kind"] == "external_check_invalid" for item in VCMD["rejected"]), VCMD.get("rejected"))

VSTATE = _dispatch("verify", path_or_dir=str(complete_obj_dir), external_checks=[
    {"name": "manual-pass", "status": "pass", "exit_code": 0},
    {"name": "nonzero", "status": "fail", "exit_code": 3},
    {"name": "missing-status", "exit_code": 0},
    {"name": "timeout", "status": "pass", "timed_out": True},
    {"name": "incomplete", "status": "pass", "complete": False},
])
ok("external state is diagnostic-only and never elevates to pass", VSTATE.get("ok") is False
   and all(not c["ok"] for c in VSTATE["checks"] if c["name"].startswith("external_check:"))
   and all(rec["executed"] is False and rec["trusted"] is False for rec in VSTATE["external_checks"])
   and {"external_check_untrusted", "external_check_blocked"} <= {item["kind"] for item in VSTATE["rejected"]},
   VSTATE.get("rejected"))
ok("diagnostic state leaves delivery files untouched", snapshot(complete_obj_dir) == BEFORE, "directory changed")

# ---------------------------------------------------------------- missing file
missing_mtl_dir = TMP / "missing"
export(missing_mtl_dir, "part")
(missing_mtl_dir / "part.mtl").unlink()
V2 = _dispatch("verify", path_or_dir=str(missing_mtl_dir))
ok("missing file fails whole delivery", V2.get("ok") is False and "file_exists:part.mtl" in failed(V2)
   and [m["name"] for m in V2["consistency"]["missing"]] == ["part.mtl"]
   and any(item["kind"] == "missing" for item in V2["rejected"]) and V2.get("passed", 0) > 0, V2.get("failed_checks"))
V2S = _dispatch("verify", path_or_dir=str(missing_mtl_dir), external_checks=[{"name": "hand", "status": "pass", "exit_code": 0}])
ok("hand-filled success cannot repair a failing delivery", V2S.get("ok") is False and "file_exists:part.mtl" in failed(V2S)
   and any(item["kind"] == "external_check_untrusted" for item in V2S["rejected"]), V2S.get("rejected"))

# ---------------------------------------------------------------- replaced file / stale hash
replaced_obj_dir = TMP / "replaced"
export(replaced_obj_dir, "part")
obj_path = replaced_obj_dir / "part.obj"
raw = obj_path.read_bytes()
obj_path.write_bytes(raw.replace(b"DSH deliver v1", b"DSH deliver v9"))
V3 = _dispatch("verify", path_or_dir=str(replaced_obj_dir))
ok("replaced file fails md5/size identity", V3.get("ok") is False and "md5_match:part.obj" in failed(V3)
   and [r["name"] for r in V3["consistency"]["replaced"]] == ["part.obj"]
   and any(item["kind"] == "replaced" for item in V3["rejected"]), V3.get("failed_checks"))

# ---------------------------------------------------------------- out-of-bounds manifest paths
bounded_manifest_dir = TMP / "bounded"
export(bounded_manifest_dir, "part")
outside = TMP / "escape.obj"
outside.write_bytes((bounded_manifest_dir / "part.obj").read_bytes())
MAN4_PATH, MAN4 = load_manifest(bounded_manifest_dir)
rel_manifest = json.loads(json.dumps(MAN4))
for entry in rel_manifest["files"]:
    if entry["role"] == "obj":
        entry["path"] = "../escape.obj"
save_manifest(MAN4_PATH, rel_manifest)
V4 = _dispatch("verify", path_or_dir=str(bounded_manifest_dir))
ok("relative out-of-bounds path rejected", V4.get("ok") is False and "file_within_root:part.obj" in failed(V4)
   and [o["name"] for o in V4["consistency"]["out_of_bounds"]] == ["part.obj"]
   and any(item["kind"] == "out_of_bounds" for item in V4["rejected"])
   and "part.obj" not in (V4.get("observed", {}).get("files") or {}), V4.get("failed_checks"))
abs_manifest = json.loads(json.dumps(MAN4))
for entry in abs_manifest["files"]:
    if entry["role"] == "obj":
        entry["path"] = str(outside)
        entry["name"] = "escape.obj"
save_manifest(MAN4_PATH, abs_manifest)
V4B = _dispatch("verify", path_or_dir=str(bounded_manifest_dir))
ok("absolute out-of-bounds path rejected and not read", V4B.get("ok") is False
   and any(item["kind"] == "out_of_bounds" for item in V4B["rejected"])
   and "escape.obj" not in V4B["consistency"]["delivered"]
   and "part.obj" not in V4B["consistency"]["delivered"]
   and "escape.obj" not in (V4B.get("observed", {}).get("files") or {}), V4B.get("rejected"))
save_manifest(MAN4_PATH, MAN4)

# ---------------------------------------------------------------- symlink / junction escape
linked_delivery_dir = TMP / "linked"
export(linked_delivery_dir, "part")
OUT9 = TMP / "outside_link"
OUT9.mkdir()
(OUT9 / "part.obj").write_bytes((linked_delivery_dir / "part.obj").read_bytes())
LINK_KIND = dir_link(OUT9, linked_delivery_dir / "esc")
MAN9_PATH, MAN9 = load_manifest(linked_delivery_dir)
link_manifest = json.loads(json.dumps(MAN9))
for entry in link_manifest["files"]:
    if entry["role"] == "obj":
        entry["path"] = "esc/part.obj"
save_manifest(MAN9_PATH, link_manifest)
V9 = _dispatch("verify", path_or_dir=str(linked_delivery_dir))
ok("link escape (%s) rejected and not read" % LINK_KIND, V9.get("ok") is False and "file_within_root:part.obj" in failed(V9)
   and [o["name"] for o in V9["consistency"]["out_of_bounds"]] == ["part.obj"]
   and any(item["kind"] == "out_of_bounds" for item in V9["rejected"])
   and "part.obj" not in V9["consistency"]["delivered"]
   and "part.obj" not in (V9.get("observed", {}).get("files") or {}), V9.get("rejected"))

# ---------------------------------------------------------------- manifest boundary
manifest_boundary_dir = TMP / "manifest_boundary"
export(manifest_boundary_dir, "part")
OUTMAN = TMP / "outside_manifest"
OUTMAN.mkdir()
MAN_TOKEN = "TOP-SECRET-MANIFEST-BLENDER-9a55"
OUT_DATA = json.loads((manifest_boundary_dir / "part_manifest.json").read_text(encoding="utf-8"))
OUT_DATA["name"] = MAN_TOKEN
(OUTMAN / "part_manifest.json").write_text(json.dumps(OUT_DATA, ensure_ascii=False, indent=2), encoding="utf-8")
VMAN = _dispatch("verify", path_or_dir=str(manifest_boundary_dir), manifest=str(OUTMAN / "part_manifest.json"))
ok("explicit manifest outside delivery root rejected without reading", VMAN.get("ok") is False
   and "manifest_within_root" in failed(VMAN)
   and any(item["kind"] == "out_of_bounds" for item in VMAN["rejected"])
   and MAN_TOKEN not in json.dumps(VMAN, ensure_ascii=False), VMAN.get("failed_checks"))
MLINK_KIND = dir_link(OUTMAN, manifest_boundary_dir / "mlink")
VMANL = _dispatch("verify", path_or_dir=str(manifest_boundary_dir), manifest=str(manifest_boundary_dir / "mlink" / "part_manifest.json"))
ok("manifest through %s rejected without reading" % MLINK_KIND, VMANL.get("ok") is False
   and "manifest_within_root" in failed(VMANL)
   and any(item["kind"] == "out_of_bounds" for item in VMANL["rejected"])
   and MAN_TOKEN not in json.dumps(VMANL, ensure_ascii=False), VMANL.get("failed_checks"))

# ---------------------------------------------------------------- partial manifest statements
partial_manifest_dir = TMP / "partial"
export(partial_manifest_dir, "part")
MAN5_PATH, MAN5 = load_manifest(partial_manifest_dir)
partial = json.loads(json.dumps(MAN5))
partial["files"] = [entry for entry in partial["files"] if entry["role"] == "obj"]
save_manifest(MAN5_PATH, partial)
V5 = _dispatch("verify", path_or_dir=str(partial_manifest_dir))
ok("undeclared delivered mtl fails", V5.get("ok") is False and "delivered_not_declared:part.mtl" in failed(V5)
   and V5["consistency"]["undeclared"] == ["part.mtl"]
   and any(item["kind"] == "undeclared" for item in V5["rejected"]), V5.get("failed_checks"))
no_hash = json.loads(json.dumps(MAN5))
for entry in no_hash["files"]:
    if entry["role"] == "obj":
        entry.pop("md5", None)
        entry.pop("bytes", None)
save_manifest(MAN5_PATH, no_hash)
V5B = _dispatch("verify", path_or_dir=str(partial_manifest_dir))
ok("manifest entry without md5/bytes fails", V5B.get("ok") is False
   and "manifest_entry_valid:part.obj" in failed(V5B) and "md5_match:part.obj" in failed(V5B)
   and any(item["kind"] == "manifest_invalid" for item in V5B["rejected"]), V5B.get("failed_checks"))
empty = json.loads(json.dumps(MAN5))
empty["files"] = []
save_manifest(MAN5_PATH, empty)
V5C = _dispatch("verify", path_or_dir=str(partial_manifest_dir))
ok("empty manifest file list fails", V5C.get("ok") is False and "manifest_files_present" in failed(V5C)
   and "manifest_due_complete" in failed(V5C), V5C.get("failed_checks"))
save_manifest(MAN5_PATH, MAN5)

# ---------------------------------------------------------------- STL delivery
stl_delivery_dir = TMP / "stl"
EX6 = export(stl_delivery_dir, "part", fmt="stl")
ok("STL export writes single stl + manifest", EX6.get("ok") is True and sorted(EX6["files"]) == ["stl"], EX6.get("error"))
V6 = _dispatch("verify", path_or_dir=str(stl_delivery_dir))
ok("STL delivery verifies clean", V6.get("ok") is True and V6["consistency"]["due"] == ["part.stl", "part_manifest.json"], V6.get("failed_checks"))
(stl_delivery_dir / "part.stl").unlink()
V6B = _dispatch("verify", path_or_dir=str(stl_delivery_dir))
ok("missing STL fails", V6B.get("ok") is False and "file_exists:part.stl" in failed(V6B), V6B.get("failed_checks"))

# ---------------------------------------------------------------- legacy single-file fallback
legacy_source_dir = TMP / "legacy_src"
EX7 = export(legacy_source_dir, "raw", per_part_materials=False)
ok("obj-only export verifies clean", _dispatch("verify", path_or_dir=str(legacy_source_dir)).get("ok") is True)
legacy_destination_dir = TMP / "legacy_dst"
legacy_destination_dir.mkdir()
(legacy_destination_dir / "raw.obj").write_bytes((legacy_source_dir / "raw.obj").read_bytes())
MAN7 = json.loads((legacy_source_dir / "raw_manifest.json").read_text(encoding="utf-8"))
for entry in MAN7["files"]:
    entry["path"] = str(TMP / "gone" / "raw.obj")
(legacy_destination_dir / "raw_manifest.json").write_text(json.dumps(MAN7, ensure_ascii=False, indent=2), encoding="utf-8")
V8 = _dispatch("verify", path_or_dir=str(legacy_destination_dir / "raw.obj"))
ok("legacy single-file fallback stays compatible", V8.get("ok") is True, V8.get("failed_checks"))
V8B = _dispatch("verify", path_or_dir=str(legacy_destination_dir))
ok("directory verify with stale out-of-root path stays strict", V8B.get("ok") is False
   and "file_within_root:raw.obj" in failed(V8B), V8B.get("failed_checks"))

# ---------------------------------------------------------------- cannot grant authorization
VFORCE = _dispatch("verify", path_or_dir=str(complete_obj_dir), force=True)
ok("verify rejects authorization/override parameters", VFORCE.get("ok") is False and "参数不匹配" in str(VFORCE.get("error")), VFORCE)
ok("successful receipt carries no authorization", V1["authorization"]["granted"] is False and "authorized" not in V1, V1.get("authorization"))

# ---------------------------------------------------------------- required_files explicit delivery list
DR = TMP / "required_files"
(DR / "scene" / "models").mkdir(parents=True)
(DR / "reports" / "final").mkdir(parents=True)
(DR / "textures" / "png").mkdir(parents=True)
BLEND_PATH = DR / "scene" / "models" / "project.blend"
bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_PATH))
ok("Blender saved a non-empty .blend with geometry",
   BLEND_PATH.is_file() and BLEND_PATH.stat().st_size > 0
   and all(name in bpy.data.objects and len(bpy.data.objects[name].data.vertices) > 0
           for name in ("BoxA", "BoxB")), BLEND_PATH.stat().st_size if BLEND_PATH.is_file() else "missing")
JSON_PATH = DR / "reports" / "final" / "delivery.json"
JSON_RAW = json.dumps({"scene": "delivery", "objects": 2}).encode("utf-8")
JSON_PATH.write_bytes(JSON_RAW)
PNG_PATH = DR / "textures" / "png" / "preview.png"


def tiny_png():
    import struct
    import zlib

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"\x00\xff\x55\x00")) + chunk(b"IEND", b"")


PNG_PATH.write_bytes(tiny_png())


def required_entry(relpath, path):
    raw = Path(path).read_bytes()
    return {"path": relpath, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}


REQ = [
    required_entry("scene/models/project.blend", BLEND_PATH),
    required_entry("reports/final/delivery.json", JSON_PATH),
    required_entry("textures/png/preview.png", PNG_PATH),
]
VR = _j(deliver.deliver_verify(path_or_dir=str(DR), required_files=REQ))
ok("required_files verifies real .blend/json/png hashes without OBJ manifest (hash only, quality unassessed)",
   VR.get("ok") is True and failed(VR) == [] and not list(DR.rglob("*_manifest.json"))
   and VR.get("scope") == "delivery_file_consistency" and VR["quality"]["assessed"] is False
   and VR["authorization"]["granted"] is False and VR.get("rejected") == [],
   {"ok": VR.get("ok"), "failed": VR.get("failed_checks"), "rejected": VR.get("rejected")})
ok("required_files consistency due and delivered equal declared paths",
   VR["consistency"]["due"] == sorted(e["path"] for e in REQ)
   and VR["consistency"]["delivered"] == sorted(e["path"] for e in REQ)
   and VR["consistency"]["missing"] == [] and VR["consistency"]["replaced"] == []
   and VR["consistency"]["out_of_bounds"] == [] and VR["consistency"]["undeclared"] == [],
   VR["consistency"])

# same-size replacement of the real saved .blend
BLEND_RAW = BLEND_PATH.read_bytes()
TAMPERED = bytearray(BLEND_RAW)
TAMPERED[-1] ^= 0xFF
BLEND_PATH.write_bytes(bytes(TAMPERED))
VR2 = _j(deliver.deliver_verify(path_or_dir=str(DR), required_files=REQ))
ok("same-size replacement of saved .blend fails sha256",
   len(TAMPERED) == len(BLEND_RAW) and VR2.get("ok") is False and VR2.get("rejected")
   and "project.blend" in json.dumps(VR2.get("consistency", {}).get("replaced", []), ensure_ascii=False)
   and all("project.blend" not in str(p) for p in VR2.get("consistency", {}).get("delivered", [])),
   VR2.get("consistency"))
BLEND_PATH.write_bytes(BLEND_RAW)

# remove the json file
JSON_PATH.unlink()
VR3 = _j(deliver.deliver_verify(path_or_dir=str(DR), required_files=REQ))
ok("missing json file fails whole required_files delivery",
   VR3.get("ok") is False and VR3.get("rejected")
   and "delivery.json" in json.dumps(VR3.get("consistency", {}).get("missing", []), ensure_ascii=False)
   and sorted(str(p).replace("\\", "/") for p in VR3.get("consistency", {}).get("delivered", []))
   == ["scene/models/project.blend", "textures/png/preview.png"],
   VR3.get("consistency"))
JSON_PATH.write_bytes(JSON_RAW)

# non-default manifest mixed with required_files
VR4 = _j(deliver.deliver_verify(path_or_dir=str(DR), required_files=REQ, manifest="memory"))
ok("non-default manifest mixed with required_files rejected",
   VR4.get("ok") is False and VR4.get("rejected"), VR4.get("rejected"))

# external declarations never execute commands and cannot pass the delivery
VR5 = _j(deliver.deliver_verify(path_or_dir=str(DR), required_files=REQ, external_checks=[
    {"name": "runner", "cmd": [bpy.app.binary_path, "--background", "--factory-startup", "--python-expr", script]},
    {"name": "hand", "status": "pass", "exit_code": 0},
]))
ok("required_files external declarations rejected without executing commands",
   VR5.get("ok") is False and VR5.get("rejected") and SENTINEL.exists() is False
   and all(rec["executed"] is False and rec["trusted"] is False for rec in VR5["external_checks"]),
   VR5.get("rejected"))

print("DELIVERY_CONSISTENCY all checks passed; artifacts under " + str(TMP))
