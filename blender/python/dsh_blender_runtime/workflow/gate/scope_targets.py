# -*- coding: utf-8 -*-
"""Target-domain resolution and receipt/acceptance helpers for workflow.gate (task 1.52)."""
from .scope_spec import (
    SCOPE_AUDIT_VERSION,
    _PAIR_OPS,
    _SCENE_DEFAULT_OPS,
    _SELECTION_ENUM,
    _SINGLE_DEFAULT_OPS,
    _scope_names,
    _scope_sha256,
)


def _scope_target(g, snapshot):
    """Resolve one gate's declared object domain (never from pass results)."""
    args = g.get("args") or {}
    op = g.get("op")
    snap = snapshot if isinstance(snapshot, dict) and snapshot.get("available") else None
    base = {"op": op, "kind": "opaque", "scope_expr": None, "requested": None,
            "comparable": False, "reason": "unknown_target"}
    if op in _PAIR_OPS:
        base.update(kind="paired", reason="pairwise",
                    scope_expr={"objects_a": _scope_names(args.get("objects_a") or args.get("a")),
                                "objects_b": _scope_names(args.get("objects_b") or args.get("b"))})
        return base
    file_args = {k: args.get(k) for k in ("file", "file_a", "file_b") if args.get(k)}
    if file_args:
        req = _scope_names(args.get("objects")) or None
        base.update(kind="external", reason="external_file", requested=req, scope_expr=file_args)
        return base
    objs = _scope_names(args.get("objects"))
    if objs:
        base.update(kind="objects", requested=objs, comparable=True, scope_expr={"objects": objs}, reason=None)
        return base
    scope_raw = args.get("scope")
    if scope_raw not in (None, ""):
        text = str(scope_raw)
        upper = text.upper()
        if snap is not None and text in (snap.get("collections") or {}):
            base.update(kind="collection", requested=list(snap["collections"][text]), comparable=True,
                        scope_expr={"scope": text}, reason=None)
            return base
        if upper in _SELECTION_ENUM:
            single = op in _SINGLE_DEFAULT_OPS and upper == "ACTIVE"
            if snap is None:
                base.update(kind="single" if upper == "ACTIVE" else "selection",
                            scope_expr={"scope": upper}, requested=None,
                            comparable=not single,
                            reason="single_by_design" if single else "unresolved_snapshot")
                return base
            if upper == "ACTIVE":
                active = snap.get("active_mesh")
                req = [active] if active else []
                base.update(kind="single", scope_expr={"scope": "ACTIVE"}, requested=req,
                            comparable=not single, reason="single_by_design" if single else None)
                return base
            key = {"SELECTED": "selected_meshes", "VISIBLE": "visible_meshes", "ALL": "data_meshes"}[upper]
            base.update(kind="selection", scope_expr={"scope": upper},
                        requested=list(snap.get(key) or []), comparable=True, reason=None)
            return base
        base.update(kind="collection", scope_expr={"scope": text}, requested=None, comparable=False,
                    reason="missing_collection" if snap is not None else "unresolved_snapshot")
        return base
    if op == "audit_scene":
        req = list(snap.get("scene_meshes") or []) if snap is not None else None
        base.update(kind="scene", scope_expr="scene", requested=req, comparable=snap is not None,
                    reason=None if snap is not None else "unresolved_snapshot")
        return base
    if op in _SCENE_DEFAULT_OPS:
        req = list(snap.get("scene_meshes") or []) if snap is not None else None
        base.update(kind="scene_default", scope_expr="scene_default", requested=req,
                    comparable=snap is not None,
                    reason=None if snap is not None else "unresolved_snapshot")
        return base
    if op in _SINGLE_DEFAULT_OPS:
        active = snap.get("active_mesh") if snap is not None else None
        req = [active] if active else ([] if snap is not None else None)
        base.update(kind="single", scope_expr="default:ACTIVE", requested=req,
                    comparable=False, reason="single_by_design")
        return base
    return base


def _scope_targets(sp, snapshot):
    """Match the default audit picker while preserving explicitly required objects."""
    targets = {}
    hidden = set((snapshot or {}).get("hidden_meshes") or [])
    for gate in sp.get("gates") or []:
        target = _scope_target(gate, snapshot)
        args = gate.get("args") or {}
        wrapper = args.get("objects") if isinstance(args.get("objects"), dict) else {}
        include_hidden = wrapper.get("include_hidden", args.get("include_hidden", False))
        if (hidden and not include_hidden and target["kind"] in ("scene_default", "collection")
                and target["requested"] is not None
                and gate.get("op") in ("audit_measure", "audit_connectivity", "audit_gate")):
            excluded = sorted(set(target["requested"]) & hidden)
            if excluded:
                target["requested"] = sorted(set(target["requested"]) - hidden)
                target["filtered_hidden"] = excluded
        targets[gate["id"]] = target
    return targets


def _scope_receipt_coverage(op, receipt):
    info = {"names": None, "count": None, "missing": []}
    if not isinstance(receipt, dict):
        return info
    raw_missing = receipt.get("missing")
    if isinstance(raw_missing, (list, tuple)):
        info["missing"] = _scope_names(raw_missing)
    names = None
    count = None
    if isinstance(receipt.get("object_names"), (list, tuple)):
        names = _scope_names(receipt.get("object_names"))
    elif isinstance(receipt.get("objects"), (list, tuple)):
        rows = list(receipt.get("objects"))
        if rows and all(isinstance(x, str) for x in rows):
            names = _scope_names(rows)
        else:
            vals = []
            for x in rows:
                if isinstance(x, dict):
                    val = x.get("name") or x.get("object")
                    if val:
                        vals.append(str(val))
            if vals:
                names = _scope_names(vals)
    elif isinstance(receipt.get("objects"), int) and not isinstance(receipt.get("objects"), bool):
        count = int(receipt.get("objects"))
    if names is None and isinstance(receipt.get("items"), (list, tuple)):
        vals = [str(x.get("name")) for x in receipt["items"]
                if isinstance(x, dict) and x.get("name")]
        if vals:
            names = _scope_names(vals)
    if names is None and op != "material_scan":
        c = receipt.get("count")
        if isinstance(c, int) and not isinstance(c, bool):
            count = c
    if names is not None:
        info["names"] = names
        if count is None:
            info["count"] = len(names)
    else:
        info["count"] = count
    return info


def _scope_resolve_acceptance(scope_decl, snapshot):
    result = {"objects": None, "resolved": False, "missing_in_scene": [],
              "non_mesh": [], "missing_collections": []}
    if not scope_decl:
        return None
    mode = scope_decl.get("mode")
    snap = snapshot if isinstance(snapshot, dict) and snapshot.get("available") else None
    if mode == "objects":
        objects = list(scope_decl.get("objects") or [])
        result["objects"] = objects
        result["resolved"] = True
        if snap is not None:
            known = set(snap.get("scene_object_names") or []) | set(snap.get("scene_meshes") or [])
            meshes = set(snap.get("scene_meshes") or []) | set(snap.get("data_meshes") or [])
            result["missing_in_scene"] = sorted(set(objects) - known)
            result["non_mesh"] = sorted((set(objects) & known) - meshes)
        return result
    if mode == "collection":
        if snap is None:
            return result
        names = set()
        missing_cols = []
        for col in scope_decl.get("collections") or []:
            if col in (snap.get("collections") or {}):
                names.update(snap["collections"][col])
            else:
                missing_cols.append(col)
        result["missing_collections"] = sorted(missing_cols)
        result["objects"] = sorted(names)
        result["resolved"] = not missing_cols
        return result
    if mode == "selection":
        if snap is None:
            return result
        sc = scope_decl.get("scope")
        if sc == "ACTIVE":
            active = snap.get("active_mesh")
            result["objects"] = [active] if active else []
            result["resolved"] = bool(active)
            return result
        mapping = {"SELECTED": "selected_meshes", "VISIBLE": "visible_meshes", "ALL": "scene_meshes"}
        result["objects"] = list(snap.get(mapping.get(sc, "scene_meshes")) or [])
        result["resolved"] = True
        return result
    return result


def _scope_build_acceptance(sp, targets, effective_map, snapshot):
    scope_decl = sp.get("acceptance_scope")
    resolution = _scope_resolve_acceptance(scope_decl, snapshot) if scope_decl else None
    declared = scope_decl is not None
    if declared:
        source = "spec"
        objects = resolution.get("objects") if resolution and resolution.get("resolved") else None
    else:
        source = "inferred"
        union = set()
        for gid, target in targets.items():
            if not target.get("comparable"):
                continue
            eff = effective_map.get(gid)
            if eff:
                union.update(eff)
        objects = sorted(union) if union else None
        if objects is None:
            source = "none"
    acceptance = {
        "version": SCOPE_AUDIT_VERSION,
        "declared": declared,
        "source": source,
        "scope": scope_decl,
        "objects": sorted(objects) if objects is not None else None,
        "count": len(objects) if objects is not None else None,
        "digest": (_scope_sha256({"scope": scope_decl, "objects": sorted(objects) if objects is not None else None})
                   if (scope_decl is not None or objects is not None) else None),
    }
    if resolution is not None:
        acceptance["resolved"] = bool(resolution.get("resolved"))
        acceptance["missing_in_scene"] = resolution.get("missing_in_scene") or []
        acceptance["non_mesh_in_scope"] = resolution.get("non_mesh") or []
        acceptance["missing_collections"] = resolution.get("missing_collections") or []
    return acceptance
