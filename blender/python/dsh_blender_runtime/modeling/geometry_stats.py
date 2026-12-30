# -*- coding: utf-8 -*-
"""Pure geometry facts statistics and canonical geometry digest.

The digest covers world-space vertex positions, edges, face vertex indices and face
material indices only: it is stable across repeated reads and renames, changes on
position or topology edits, and never mixes resource ids or UIDs into geometry
equality. Importing this module does not import bpy.
"""

import hashlib
import json

DEFAULT_PRECISION = 6


def normalize_number(value, precision=DEFAULT_PRECISION):
    number = float(value)
    if number == 0.0:
        return 0.0
    rounded = round(number, precision)
    return 0.0 if rounded == 0.0 else rounded


def triangle_count(faces):
    return sum(max(len(face) - 2, 0) for face in faces)


def _face_edge_counts(faces):
    counts = {}
    for face in faces:
        length = len(face)
        if length < 2:
            continue
        if length == 2:
            a, b = int(face[0]), int(face[1])
            key = (a, b) if a <= b else (b, a)
            counts[key] = counts.get(key, 0) + 1
            continue
        for index in range(length):
            a = int(face[index])
            b = int(face[(index + 1) % length])
            key = (a, b) if a <= b else (b, a)
            counts[key] = counts.get(key, 0) + 1
    return counts


def boundary_edge_count(faces, edges=None):
    counts = _face_edge_counts(faces)
    return sum(1 for count in counts.values() if count == 1)


def loose_edge_count(faces, edges):
    used = set()
    for face in faces:
        length = len(face)
        if length < 2:
            continue
        for index in range(length):
            a = int(face[index])
            b = int(face[(index + 1) % length])
            used.add((a, b) if a <= b else (b, a))
    loose = 0
    for edge in edges:
        a, b = int(edge[0]), int(edge[1])
        key = (a, b) if a <= b else (b, a)
        if key not in used:
            loose += 1
    return loose


def bounds(vertices):
    if not vertices:
        return None
    minimum = [float("inf"), float("inf"), float("inf")]
    maximum = [float("-inf"), float("-inf"), float("-inf")]
    for vertex in vertices:
        for axis in range(3):
            value = float(vertex[axis])
            if value < minimum[axis]:
                minimum[axis] = value
            if value > maximum[axis]:
                maximum[axis] = value
    return {
        "min": minimum,
        "max": maximum,
        "size": [maximum[axis] - minimum[axis] for axis in range(3)],
    }


def _as_int(value, default):
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return value


def summarize_geometry(facts):
    vertices = facts.get("vertices") or []
    edges = facts.get("edges") or []
    faces = facts.get("faces") or []
    counts = {
        "vertices": len(vertices),
        "edges": len(edges),
        "faces": len(faces),
        "triangles": triangle_count(faces),
        "boundary_edges": boundary_edge_count(faces, edges),
        "loose_edges": loose_edge_count(faces, edges),
        "objects": _as_int(facts.get("objects"), 1),
        "instances": _as_int(facts.get("instances"), 0),
    }
    return {
        "counts": counts,
        "bounds": bounds(vertices),
        "empty": not vertices and not edges and not faces,
    }


def _normalize_material_indices(facts, faces):
    material_indices = facts.get("material_indices")
    if not isinstance(material_indices, list) or len(material_indices) != len(faces):
        return [0] * len(faces)
    return [int(index) for index in material_indices]


def canonical_geometry(facts, precision=DEFAULT_PRECISION):
    vertices = facts.get("vertices") or []
    edges = facts.get("edges") or []
    faces = facts.get("faces") or []
    normalized_edges = sorted(
        sorted((int(edge[0]), int(edge[1]))) for edge in edges
    )
    return {
        "vertices": [[normalize_number(value, precision) for value in vertex] for vertex in vertices],
        "edges": normalized_edges,
        "faces": [[int(index) for index in face] for face in faces],
        "material_indices": _normalize_material_indices(facts, faces),
    }


def geometry_digest(facts, precision=DEFAULT_PRECISION):
    payload = json.dumps(
        canonical_geometry(facts, precision),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def summarize_instances(entries):
    """Aggregate unrealized instance entries by source with separate totals and bounds."""
    entries = list(entries or [])
    sources = {}
    all_vertices = []
    total_edges = 0
    total_faces = 0
    for entry in entries:
        source = str(entry.get("source") or "instance")
        vertices = [list(vertex) for vertex in (entry.get("vertices") or [])]
        face_count = _as_int(entry.get("faces"), 0)
        edge_count = _as_int(entry.get("edges"), 0)
        record = sources.setdefault(
            source,
            {"source": source, "count": 0, "vertices": 0, "faces": 0, "edges": 0},
        )
        record["count"] += 1
        record["vertices"] += len(vertices)
        record["faces"] += face_count
        record["edges"] += edge_count
        total_edges += edge_count
        total_faces += face_count
        all_vertices.extend(vertices)
    return {
        "count": len(entries),
        "sources": [sources[key] for key in sorted(sources)],
        "vertices": len(all_vertices),
        "edges": total_edges,
        "faces": total_faces,
        "bounds": bounds(all_vertices),
        "empty": len(entries) == 0,
    }


def merge_facts(parts, *, objects=None, instances=0, space="world"):
    vertices = []
    edges = []
    faces = []
    material_indices = []
    vertex_normals = []
    face_normals = []
    all_have_normals = bool(parts)
    offset = 0
    for part in parts:
        part_vertices = part.get("vertices") or []
        part_edges = part.get("edges") or []
        part_faces = part.get("faces") or []
        part_materials = _normalize_material_indices(part, part_faces)
        vertices.extend([list(vertex) for vertex in part_vertices])
        for edge in part_edges:
            edges.append([int(edge[0]) + offset, int(edge[1]) + offset])
        for face in part_faces:
            faces.append([int(index) + offset for index in face])
        material_indices.extend(part_materials)
        normals = part.get("normals")
        if normals is None:
            all_have_normals = False
        elif all_have_normals:
            vertex_normals.extend([list(vector) for vector in normals.get("vertex") or []])
            face_normals.extend([list(vector) for vector in normals.get("face") or []])
        offset += len(part_vertices)
    return {
        "space": space,
        "vertices": vertices,
        "edges": edges,
        "faces": faces,
        "material_indices": material_indices,
        "normals": {"vertex": vertex_normals, "face": face_normals} if all_have_normals else None,
        "objects": int(objects) if objects is not None else len(parts),
        "instances": int(instances),
    }
