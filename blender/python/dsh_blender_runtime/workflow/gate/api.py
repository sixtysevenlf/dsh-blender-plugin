# ruff: noqa: F821
# -*- coding: utf-8 -*-
"""Split from gate.py; behavior preserved by the facade."""
from . import common as _common_mod
globals().update({_k: _v for _k, _v in vars(_common_mod).items() if not _k.startswith('__')})
from .plan import gate_plan
from .run import gate_run
from .selftest import gate_help, gate_selftest

def gate_preflight():
    """开工前体检卡：场景/单位/可用模块/建议先跑的门（只读，不碰对象）。"""
    import bpy
    try:
        sc = bpy.context.scene
        objs = list(bpy.data.objects)
        meshes = [o for o in objs if o.type == "MESH"]
        tris = 0
        for o in meshes:
            try:
                tris += len(o.data.polygons)
            except Exception:
                pass
        K = _kernel()
        available = []
        if K is not None:
            for addr in ("workflow.audit", "assembly.assembly", "render.qc", "workflow.gate",
                         "workflow.txn", "export.deliver", "geometry.blockout", "render.imgtools"):
                try:
                    K.api(addr)
                except Exception:
                    continue
                available.append(addr.rsplit(".", 1)[-1])
        return _dump({
            "ok": True, "op": "preflight", "version": GATE_VERSION,
            "scene": str(getattr(sc, "name", "")), "file": str(bpy.data.filepath or ""),
            "units": {"system": str(getattr(sc.unit_settings, "system", "")),
                      "scale_length": float(getattr(sc.unit_settings, "scale_length", 1.0) or 1.0)},
            "objects": len(objs), "meshes": len(meshes), "triangles": tris,
            "available_modules": available,
            "recommended": [
                {"op": "audit_scene", "args": {"summary_only": True, "self_intersect": True}, "why": "网格基线（是否干净）"},
                {"op": "gate_run", "args": {"preset": "assembly"}, "why": "装配/出厂门（三态）"},
                {"op": "asm_scan", "args": {"scope": None}, "why": "多件穿模/悬空（需 assembly 模块）"},
            ],
            "notes": ["写 op 过写租约；只读 op 豁免", "拓扑改动前先 gate_checkpoint / txn.snapshot",
                      "deliver_export(require_gate=true) 可把出厂门接到导出前"],
            "next": "gate_checkpoint → 建模/修复 → gate_run 或 gate_deliver",
        })
    except Exception as e:
        return _dump({"ok": False, "op": "preflight", "error": "%s: %s" % (type(e).__name__, str(e)[:240])})


def gate_checkpoint(label=None, note=""):
    """拓扑改动前的文件级回退点（包装 txn.snapshot；对象级 mark 不防布尔/合并）。"""
    K = _kernel()
    try:
        api = K.api("workflow.txn")
    except Exception as e:
        return _dump({"ok": False, "op": "checkpoint",
                   "error": "K.api(\"workflow.txn\") 不可用：%s" % str(e)[:160],
                   "hint": "headless 预热：preload=\"workflow.txn\"（或先跑 blender_session）"})
    try:
        r = api("snapshot", {"label": label, "note": note})
        if isinstance(r, str):
            r = json.loads(r)
        if not isinstance(r, dict):
            return _dump({"ok": False, "op": "checkpoint", "error": "txn.snapshot 返回类型异常"})
        r["op"] = "checkpoint"
        r["hint"] = "拓扑类改动前拿到这个 snapshot；失败时可 blender_session(action='txn', op='restore', label=…)"
        return _dump(r)
    except Exception as e:
        return _dump({"ok": False, "op": "checkpoint", "error": "%s: %s" % (type(e).__name__, str(e)[:240])})


def gate_deliver(dir=None, objects=None, scope=None, name="model", fmt="obj",
                 spec=None, spec_path=None, preset=None, overrides=None,
                 allow_degraded=False, force=False, reason="", verify=True,
                 scope_lock=None, lock=None, **kw):
    """Check the original acceptance scope before export and verify this export's manifest."""
    from .delivery_scope import delivery_receipt, export_selection, receipt_matches

    out = {"ok": False, "op": "deliver", "blocked": True, "export_allowed": False,
           "forced": bool(force), "allow_degraded": bool(allow_degraded)}
    if force and not str(reason or "").strip():
        return _dump({**out, "error": "force=true 必须给 reason（写进回执，供审计）"})
    if force:
        out["reason"] = str(reason)
    try:
        gr = gate_run(spec=spec, spec_path=spec_path, preset=preset, overrides=overrides,
                      scope_lock=scope_lock, lock=lock)
        if isinstance(gr, str):
            gr = json.loads(gr)
        verdict = gr.get("verdict")
        out.update(gate=gr, verdict=verdict)
        requested = export_selection(gr, objects, scope)
        if not (verdict == "pass" or (allow_degraded and verdict == "degraded") or force):
            return _dump({**out, "error": "门未通过（verdict=%s）：不导出" % verdict,
                          "hint": "检查 gate.failed、degraded、skipped 与 scope_audit"})
        api = _kernel().api("export.deliver")
    except Exception as exc:
        return _dump({**out, "error": "%s: %s" % (type(exc).__name__, str(exc)[:240])})
    dr = delivery_receipt(api, "export", {"dir": dir, "objects": requested, "scope": scope,
                                           "name": name, "fmt": fmt, "require_gate": False})
    out.update(blocked=False, delivery=dr)
    if not receipt_matches(dr, requested):
        return _dump({**out, "error": dr.get("error") or "导出失败或实际导出对象与验收集不一致"})
    if verify:
        manifest = dr.get("manifest")
        path = manifest.get("path") if isinstance(manifest, dict) else None
        if not isinstance(path, str) or not path:
            return _dump({**out, "error": "导出回执缺少本次清单，不能验证"})
        vr = delivery_receipt(api, "verify", {"path_or_dir": dir or dr.get("dir"), "manifest": path})
        out["verification"] = vr
        if vr.get("ok") is not True:
            return _dump({**out, "error": vr.get("error") or "最终文件核对未通过"})
    return _dump({**out, "ok": True, "export_allowed": True})


def gate_dispatch(op, args_json):
    args = {}
    if isinstance(args_json, str) and args_json.strip():
        try:
            args = json.loads(args_json)
        except Exception as e:
            return _dump({"ok": False, "error": "args 不是合法 JSON: %s" % str(e)[:120]})
    kw = {}
    for k, v in (args or {}).items():
        if k == "args" and isinstance(v, dict):
            kw.update(v)
        else:
            kw[k] = v
    try:
        kw = _KIT.resolve_refs(kw)   # 单步调用也支持 "@工件"
    except KeyError as e:
        return _dump({"ok": False, "error": "引用解析失败: %s" % str(e)[:160]})
    ops = {"plan": gate_plan, "run": gate_run, "selftest": gate_selftest, "help": gate_help,
           "preflight": gate_preflight, "checkpoint": gate_checkpoint, "deliver": gate_deliver}
    fn = ops.get(str(op))
    if fn is None:
        return _dump({"ok": False, "error": "unknown gate op", "op": op, "ops": sorted(ops)})
    import inspect
    try:
        allowed = set(inspect.signature(fn).parameters)
        unknown = sorted(set(kw) - allowed)
        if unknown:
            return _dump({"ok": False, "error": "不认识的参数 %s" % unknown, "op": op, "allowed": sorted(allowed)})
    except (TypeError, ValueError):
        pass
    try:
        return fn(**kw)
    except Exception as e:
        return _dump({"ok": False, "error": "%s: %s" % (type(e).__name__, str(e)[:220]), "op": op,
                   "help": gate_help() if op not in ("help",) else None})


api = _KIT.api  # 2.6 declaration factory
API = api({"version": GATE_VERSION, "dispatch": gate_dispatch, "plan": gate_plan,
                "run": gate_run, "selftest": gate_selftest, "help": gate_help,
                "preflight": gate_preflight, "checkpoint": gate_checkpoint, "deliver": gate_deliver})

from dsh_blender_runtime.kernel.result import dumps as _dump  # 3.4: one serializer
