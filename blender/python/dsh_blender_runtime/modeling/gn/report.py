# -*- coding: utf-8 -*-
"""GN evaluated coverage report: realized mesh, instances, unsupported domains and verdict.

No bpy import at module load: pure classification and report assembly helpers run in
unit tests; evaluated_report lazily imports bpy, refreshes the view layer and reads
the real evaluated object, depsgraph instances and mesh without changing scene state.
Realized mesh vertices are never mixed with unrealized instance contributions, and
unsupported output domains are reported as unsupported/degraded instead of zero/pass.
"""

from __future__ import annotations

from .. import geometry_stats
from . import graph

DOMAIN_NAMES = ("mesh", "instances", "curve", "volume", "pointcloud", "other")
TYPE_DOMAINS = {
    "MESH": "mesh",
    "CURVES": "curve",
    "CURVE": "curve",
    "VOLUME": "volume",
    "POINTCLOUD": "pointcloud",
}
UNSUPPORTED_REASONS = {
    "curve": "curve geometry is not extracted by the mesh coverage extractor",
    "volume": "volume geometry is not extracted by the mesh coverage extractor",
    "pointcloud": "point cloud geometry is not extracted by the mesh coverage extractor",
    "other": "evaluated output type is not covered by the mesh coverage extractor",
}
VISUAL_NOTE = "counts and bounds only for evaluation; this report does not assess visual quality"


def classify_evaluated_type(evaluated_type) -> str:
    """Map a Blender evaluated object type to a coverage domain."""
    if not isinstance(evaluated_type, str):
        return "other"
    return TYPE_DOMAINS.get(evaluated_type.upper(), "other")


def _not_present(reason: str | None = None) -> dict:
    item = {"status": "not_present", "supported": False}
    if reason is not None:
        item["reason"] = reason
    return item


def _unavailable_instances(reason: str) -> dict:
    return {
        "supported": False,
        "status": "not_present",
        "count": None,
        "sources": [],
        "vertices": None,
        "edges": None,
        "faces": None,
        "bounds": None,
        "empty": None,
        "reason": reason,
    }


def _mesh_sections(realized_facts, instance_entries) -> tuple[dict, dict, dict, dict, list[dict], bool]:
    if realized_facts is None:
        reason = "evaluated mesh facts are unavailable"
        realized = {"supported": False, "status": "degraded", "counts": None, "bounds": None, "empty": None, "reason": reason}
        instances = _unavailable_instances(reason)
        domains = {"mesh": {"status": "degraded", "supported": False, "reason": reason}, "instances": _not_present(reason)}
        gaps = [{"domain": "mesh", "status": "degraded", "reason": reason}]
        totals = {"realized_vertices": None, "realized_faces": None, "instance_count": None, "instance_vertices": None}
        return realized, instances, domains, totals, gaps, False
    summary = geometry_stats.summarize_geometry(realized_facts)
    instance_summary = geometry_stats.summarize_instances(instance_entries)
    realized = {
        "supported": True,
        "status": "supported",
        "counts": summary["counts"],
        "bounds": summary["bounds"],
        "empty": summary["empty"],
        "reason": None,
    }
    instances = {
        "supported": True,
        "status": "supported",
        "count": instance_summary["count"],
        "sources": instance_summary["sources"],
        "vertices": instance_summary["vertices"],
        "edges": instance_summary["edges"],
        "faces": instance_summary["faces"],
        "bounds": instance_summary["bounds"],
        "empty": instance_summary["empty"],
        "reason": None,
    }
    domains = {
        "mesh": {"status": "supported", "supported": True, "counts": summary["counts"], "bounds": summary["bounds"], "empty": summary["empty"]},
        "instances": {"status": "supported", "supported": True, "count": instance_summary["count"], "sources": instance_summary["sources"], "bounds": instance_summary["bounds"], "empty": instance_summary["empty"]},
    }
    totals = {
        "realized_vertices": summary["counts"]["vertices"],
        "realized_faces": summary["counts"]["faces"],
        "instance_count": instance_summary["count"],
        "instance_vertices": instance_summary["vertices"],
    }
    return realized, instances, domains, totals, [], True


def _unsupported_sections(domain: str, evaluated_type) -> tuple[dict, dict, dict, dict, list[dict], bool]:
    reason = UNSUPPORTED_REASONS[domain]
    realized = {"supported": False, "status": "unsupported", "counts": None, "bounds": None, "empty": None, "reason": reason}
    instances = _unavailable_instances(reason)
    domains = {
        domain: {"status": "unsupported", "supported": False, "reason": reason},
        "mesh": _not_present(f"evaluated output type {evaluated_type!r} has no mesh domain"),
    }
    gaps = [{"domain": domain, "status": "unsupported", "reason": reason}]
    totals = {"realized_vertices": None, "realized_faces": None, "instance_count": None, "instance_vertices": None}
    return realized, instances, domains, totals, gaps, False


def summarize_report(*, evaluated_type, base_vertex_count, realized_facts, instance_entries) -> dict:
    """Assemble the coverage report from measured realized facts and instance entries."""
    domain = classify_evaluated_type(evaluated_type)
    if domain == "mesh":
        realized, instances, sections, totals, gaps, complete = _mesh_sections(realized_facts, instance_entries)
    else:
        realized, instances, sections, totals, gaps, complete = _unsupported_sections(domain, evaluated_type)
    domains = {name: _not_present() for name in DOMAIN_NAMES}
    domains.update(sections)
    return {
        "evaluated_type": evaluated_type if isinstance(evaluated_type, str) else None,
        "domain": domain,
        "base": {"vertices": int(base_vertex_count or 0)},
        "realized": realized,
        "instances": instances,
        "totals": totals,
        "domains": domains,
        "coverage": {"complete": complete, "degraded": not complete, "gaps": gaps},
        "verdict": "pass" if complete else "degraded",
        "visual": {"assessed": False, "note": VISUAL_NOTE},
    }


def _belongs(instance, ob) -> bool:
    if not getattr(instance, "is_instance", False):
        return False
    parent = getattr(instance, "parent", None)
    if parent is None:
        return False
    return parent is ob or getattr(parent, "original", None) is ob


def _local_digest(mesh) -> str:
    facts = {
        "vertices": [[float(vertex.co.x), float(vertex.co.y), float(vertex.co.z)] for vertex in mesh.vertices],
        "edges": [[int(edge.vertices[0]), int(edge.vertices[1])] for edge in mesh.edges],
        "faces": [[int(index) for index in polygon.vertices] for polygon in mesh.polygons],
        "material_indices": [int(polygon.material_index) for polygon in mesh.polygons],
    }
    return geometry_stats.geometry_digest(facts)


def _instance_source(source_object, owner, mesh) -> str:
    original = getattr(source_object, "original", None)
    data = getattr(source_object, "data", None)
    base = None
    if original is not None and original is not owner:
        base = getattr(original, "name", None)
    base = base or getattr(data, "name", None) or getattr(source_object, "name", None) or "instance"
    return f"{base}:v{len(mesh.vertices)}f{len(mesh.polygons)}:{_local_digest(mesh)[:8]}"


def _mesh_facts(mesh, matrix) -> dict:
    return {
        "space": "world",
        "vertices": [list(matrix @ vertex.co) for vertex in mesh.vertices],
        "edges": [[int(edge.vertices[0]), int(edge.vertices[1])] for edge in mesh.edges],
        "faces": [[int(index) for index in polygon.vertices] for polygon in mesh.polygons],
        "material_indices": [int(polygon.material_index) for polygon in mesh.polygons],
        "objects": 1,
        "instances": 0,
    }


def _scan_instances(depsgraph, ob) -> tuple[list, list[dict]]:
    """Scan depsgraph instances once, reading each mesh while the instance is valid."""
    unsupported = []
    entries = []
    for instance in depsgraph.object_instances:
        if not _belongs(instance, ob):
            continue
        obj = instance.object
        instance_type = getattr(obj, "type", None)
        if instance_type != "MESH":
            unsupported.append(instance_type)
            continue
        mesh = None
        try:
            mesh = obj.to_mesh()
            if mesh is None:
                continue
            matrix = instance.matrix_world.copy()
            entries.append(
                {
                    "source": _instance_source(obj, ob, mesh),
                    "vertices": [list(matrix @ vertex.co) for vertex in mesh.vertices],
                    "edges": len(mesh.edges),
                    "faces": len(mesh.polygons),
                }
            )
        except (AttributeError, RuntimeError, TypeError):
            continue
        finally:
            if mesh is not None:
                obj.to_mesh_clear()
    return unsupported, entries


def _primary_unsupported(unsupported_types: list) -> tuple[object, str]:
    for preferred in ("curve", "volume", "pointcloud", "other"):
        for instance_type in unsupported_types:
            if classify_evaluated_type(instance_type) == preferred:
                return instance_type, preferred
    return unsupported_types[0], "other"


def evaluated_report(ob, *, scene=None) -> dict:
    """Read a live evaluated object and return its GN coverage report."""
    bpy = graph._bpy()
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    ob_eval = ob.evaluated_get(depsgraph)
    unsupported_types, instance_entries = _scan_instances(depsgraph, ob)
    if unsupported_types:
        evaluated_type, domain = _primary_unsupported(unsupported_types)
    else:
        evaluated_type = getattr(ob_eval, "type", None)
        domain = classify_evaluated_type(evaluated_type)
    realized_facts = None
    if domain == "mesh":
        mesh = None
        try:
            mesh = ob_eval.to_mesh()
            if mesh is not None:
                realized_facts = _mesh_facts(mesh, ob.matrix_world)
        except (AttributeError, RuntimeError, TypeError):
            realized_facts = None
        finally:
            if mesh is not None:
                ob_eval.to_mesh_clear()
    if domain != "mesh":
        instance_entries = []
    base_data = getattr(ob, "data", None)
    base_vertices = len(getattr(base_data, "vertices", []) or []) if base_data is not None else 0
    result = summarize_report(
        evaluated_type=evaluated_type,
        base_vertex_count=base_vertices,
        realized_facts=realized_facts,
        instance_entries=instance_entries,
    )
    result["object"] = getattr(ob, "name", "")
    return result
