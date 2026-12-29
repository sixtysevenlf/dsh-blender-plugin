# -*- coding: utf-8 -*-
"""Real Blender 4.2 factory scene: delivery file-consistency review (task 1.55).

Exports a real evaluated scene (material + Array modifier + hidden exclusion) through
the product deliver API, then re-reads the delivered files through deliver_verify:
complete receipts verify, while missing, replaced, out-of-bounds, undeclared or
externally failed checks never pass cleanly. Format consistency is not modeling quality
and verification never grants an authorization.
"""
import hashlib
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

from dsh_blender_runtime.export import deliver  # noqa: E402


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


def exit_cmd(code):
    if os.name == "nt":
        return ["cmd", "/c", "exit", str(code)]
    return ["sh", "-c", "exit %d" % code]


def export(directory, name, **extra):
    args = {"dir": str(directory), "scope": SCOPE, "name": name, "fmt": "obj"}
    args.update(extra)
    return _dispatch("export", **args)


def failed(payload):
    return list(payload.get("failed_checks") or [])


TMP = Path(tempfile.mkdtemp(prefix="dsh_delivery_consistency_"))
SCOPE = build_scene()

# ---------------------------------------------------------------- complete OBJ receipt
D1 = TMP / "obj"
EX1 = export(D1, "part")
ok("export complete OBJ receipt", EX1.get("ok") is True and set(EX1.get("files") or {}) >= {"obj", "mtl"}, EX1.get("error"))
ok("export real evaluated counts 2 objects / 36 triangles",
   EX1["counts"]["objects"] == 2 and EX1["counts"]["triangles"] == 36, EX1["counts"])
ok("export excludes hidden object", EX1.get("excluded_hidden") == 1, EX1.get("excluded_hidden"))
MAN1_PATH, MAN1 = load_manifest(D1)
ok("manifest lists obj+mtl with md5", sorted(f["role"] for f in MAN1["files"]) == ["mtl", "obj"]
   and all(len(str(f.get("md5"))) == 32 for f in MAN1["files"]), MAN1["files"])

V1 = _dispatch("verify", path_or_dir=str(D1))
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
   any("建模质量" in item for item in V1["uncovered"]) and any("外部检查" in item for item in V1["uncovered"]),
   V1["uncovered"])
ok("no external checks declared -> external_checks empty", V1["external_checks"] == [], V1["external_checks"])

# ---------------------------------------------------------------- single-file compatibility
VF = _dispatch("verify", path_or_dir=EX1["files"]["obj"]["path"])
ok("verify(single obj file) stays compatible", VF.get("ok") is True and VF.get("manifest_source") == "auto", VF.get("failed_checks"))
VM = _dispatch("verify", path_or_dir=str(MAN1_PATH))
ok("verify(manifest file path) stays compatible", VM.get("ok") is True, VM.get("failed_checks"))

# ---------------------------------------------------------------- read-only + external checks
BEFORE = snapshot(D1)
VEXT = _dispatch("verify", path_or_dir=str(D1), external_checks=[{"name": "exit-ok", "cmd": exit_cmd(0)}])
ok("declared passing external check passes", VEXT.get("ok") is True and VEXT["external_checks"][0]["ok"] is True
   and VEXT["external_checks"][0]["exit_code"] == 0, VEXT.get("external_checks"))
ok("verify is read-only (files, bytes, manifest unchanged)", snapshot(D1) == BEFORE, "directory changed")
VBAD = _dispatch("verify", path_or_dir=str(D1), external_checks=[{"name": "exit-3", "cmd": exit_cmd(3)}])
ok("declared non-zero exit check fails", VBAD.get("ok") is False and "external_check:exit-3" in failed(VBAD)
   and VBAD["external_checks"][0]["exit_code"] == 3, VBAD.get("failed_checks"))
VMISS = _dispatch("verify", path_or_dir=str(D1), external_checks=[{"name": "ghost", "cmd": ["dsh-no-such-command-xyz"]}])
ok("missing external command fails", VMISS.get("ok") is False and "external_check:ghost" in failed(VMISS)
   and VMISS["external_checks"][0]["exit_code"] is None, VMISS.get("external_checks"))
VINV = _dispatch("verify", path_or_dir=str(D1), external_checks=[{"name": "opt", "cmd": exit_cmd(0), "optional": True}])
ok("invalid external declaration rejected", VINV.get("ok") is False
   and any(item["kind"] == "external_check_invalid" for item in VINV["rejected"]), VINV.get("rejected"))

# ---------------------------------------------------------------- missing file
D2 = TMP / "missing"
export(D2, "part")
(D2 / "part.mtl").unlink()
V2 = _dispatch("verify", path_or_dir=str(D2))
ok("missing file fails whole delivery", V2.get("ok") is False and "file_exists:part.mtl" in failed(V2)
   and [m["name"] for m in V2["consistency"]["missing"]] == ["part.mtl"]
   and any(item["kind"] == "missing" for item in V2["rejected"]) and V2.get("passed", 0) > 0, V2.get("failed_checks"))

# ---------------------------------------------------------------- replaced file / stale hash
D3 = TMP / "replaced"
export(D3, "part")
obj_path = D3 / "part.obj"
raw = obj_path.read_bytes()
obj_path.write_bytes(raw.replace(b"DSH deliver v1", b"DSH deliver v9"))
V3 = _dispatch("verify", path_or_dir=str(D3))
ok("replaced file fails md5/size identity", V3.get("ok") is False and "md5_match:part.obj" in failed(V3)
   and [r["name"] for r in V3["consistency"]["replaced"]] == ["part.obj"]
   and any(item["kind"] == "replaced" for item in V3["rejected"]), V3.get("failed_checks"))

# ---------------------------------------------------------------- out-of-bounds manifest paths
D4 = TMP / "bounded"
export(D4, "part")
outside = TMP / "escape.obj"
outside.write_bytes((D4 / "part.obj").read_bytes())
MAN4_PATH, MAN4 = load_manifest(D4)
rel_manifest = json.loads(json.dumps(MAN4))
for entry in rel_manifest["files"]:
    if entry["role"] == "obj":
        entry["path"] = "../escape.obj"
save_manifest(MAN4_PATH, rel_manifest)
V4 = _dispatch("verify", path_or_dir=str(D4))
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
V4B = _dispatch("verify", path_or_dir=str(D4))
ok("absolute out-of-bounds path rejected and not read", V4B.get("ok") is False
   and any(item["kind"] == "out_of_bounds" for item in V4B["rejected"])
   and "escape.obj" not in V4B["consistency"]["delivered"]
   and "part.obj" not in V4B["consistency"]["delivered"]
   and "escape.obj" not in (V4B.get("observed", {}).get("files") or {}), V4B.get("rejected"))
save_manifest(MAN4_PATH, MAN4)

# ---------------------------------------------------------------- partial manifest statements
D5 = TMP / "partial"
export(D5, "part")
MAN5_PATH, MAN5 = load_manifest(D5)
partial = json.loads(json.dumps(MAN5))
partial["files"] = [entry for entry in partial["files"] if entry["role"] == "obj"]
save_manifest(MAN5_PATH, partial)
V5 = _dispatch("verify", path_or_dir=str(D5))
ok("undeclared delivered mtl fails", V5.get("ok") is False and "delivered_not_declared:part.mtl" in failed(V5)
   and V5["consistency"]["undeclared"] == ["part.mtl"]
   and any(item["kind"] == "undeclared" for item in V5["rejected"]), V5.get("failed_checks"))
no_hash = json.loads(json.dumps(MAN5))
for entry in no_hash["files"]:
    if entry["role"] == "obj":
        entry.pop("md5", None)
        entry.pop("bytes", None)
save_manifest(MAN5_PATH, no_hash)
V5B = _dispatch("verify", path_or_dir=str(D5))
ok("manifest entry without md5/bytes fails", V5B.get("ok") is False
   and "manifest_entry_valid:part.obj" in failed(V5B) and "md5_match:part.obj" in failed(V5B)
   and any(item["kind"] == "manifest_invalid" for item in V5B["rejected"]), V5B.get("failed_checks"))
empty = json.loads(json.dumps(MAN5))
empty["files"] = []
save_manifest(MAN5_PATH, empty)
V5C = _dispatch("verify", path_or_dir=str(D5))
ok("empty manifest file list fails", V5C.get("ok") is False and "manifest_files_present" in failed(V5C)
   and "manifest_due_complete" in failed(V5C), V5C.get("failed_checks"))
save_manifest(MAN5_PATH, MAN5)

# ---------------------------------------------------------------- STL delivery
D6 = TMP / "stl"
EX6 = export(D6, "part", fmt="stl")
ok("STL export writes single stl + manifest", EX6.get("ok") is True and sorted(EX6["files"]) == ["stl"], EX6.get("error"))
V6 = _dispatch("verify", path_or_dir=str(D6))
ok("STL delivery verifies clean", V6.get("ok") is True and V6["consistency"]["due"] == ["part.stl", "part_manifest.json"], V6.get("failed_checks"))
(D6 / "part.stl").unlink()
V6B = _dispatch("verify", path_or_dir=str(D6))
ok("missing STL fails", V6B.get("ok") is False and "file_exists:part.stl" in failed(V6B), V6B.get("failed_checks"))

# ---------------------------------------------------------------- legacy single-file fallback
D7 = TMP / "legacy_src"
EX7 = export(D7, "raw", per_part_materials=False)
ok("obj-only export verifies clean", _dispatch("verify", path_or_dir=str(D7)).get("ok") is True)
D8 = TMP / "legacy_dst"
D8.mkdir()
(D8 / "raw.obj").write_bytes((D7 / "raw.obj").read_bytes())
MAN7 = json.loads((D7 / "raw_manifest.json").read_text(encoding="utf-8"))
for entry in MAN7["files"]:
    entry["path"] = str(TMP / "gone" / "raw.obj")
(D8 / "raw_manifest.json").write_text(json.dumps(MAN7, ensure_ascii=False, indent=2), encoding="utf-8")
V8 = _dispatch("verify", path_or_dir=str(D8 / "raw.obj"))
ok("legacy single-file fallback stays compatible", V8.get("ok") is True, V8.get("failed_checks"))
V8B = _dispatch("verify", path_or_dir=str(D8))
ok("directory verify with stale out-of-root path stays strict", V8B.get("ok") is False
   and "file_within_root:raw.obj" in failed(V8B), V8B.get("failed_checks"))

# ---------------------------------------------------------------- cannot grant authorization
VFORCE = _dispatch("verify", path_or_dir=str(D1), force=True)
ok("verify rejects authorization/override parameters", VFORCE.get("ok") is False and "参数不匹配" in str(VFORCE.get("error")), VFORCE)
ok("successful receipt carries no authorization", V1["authorization"]["granted"] is False and "authorized" not in V1, V1.get("authorization"))

print("DELIVERY_CONSISTENCY all checks passed; artifacts under " + str(TMP))
