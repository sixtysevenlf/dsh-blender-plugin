# -*- coding: utf-8 -*-
"""GN graph refresh, evaluated observation and RippleStudy numeric verification.

No bpy import at module load: the pure RippleStudy numeric helpers run in unit tests;
refresh_graph/evaluate lazily import bpy, sync external graph changes, tag the node
tree and every instance object, update the view layer/depsgraph and read the real
evaluated observation so callers never need an undocumented manual refresh.
"""

from __future__ import annotations

import math
from typing import Any, Iterable

from .. import dependencies, resources
from . import graph, intents

RIPPLE_THRESHOLD = 1e-5


def ripple_z(x: float, y: float, amplitude: float, frequency: float) -> float:
    """z = A * sin(F * (x + y)) evaluated in double precision for comparison."""
    return float(amplitude) * math.sin(float(frequency) * (float(x) + float(y)))


def ripple_max_abs_error(vertices: Iterable[Any], amplitude: float, frequency: float) -> float:
    """Largest |z - A*sin(F*(x+y))| across world-space evaluated vertices."""
    worst = 0.0
    for vertex in vertices:
        x, y, z = float(vertex[0]), float(vertex[1]), float(vertex[2])
        error = abs(z - ripple_z(x, y, amplitude, frequency))
        if error > worst:
            worst = error
    return worst


def ripple_report(observation: dict, *, amplitude: float, frequency: float, threshold: float = RIPPLE_THRESHOLD) -> dict:
    """Check an evaluated observation against the RippleStudy formula and threshold."""
    data = observation.get("data") if isinstance(observation, dict) else None
    vertices = (data or {}).get("vertices") or []
    error = ripple_max_abs_error(vertices, amplitude, frequency)
    return {
        "max_abs_error": error,
        "threshold": float(threshold),
        "within_threshold": bool(vertices) and error <= float(threshold),
        "vertex_count": len(vertices),
    }


def refresh_graph(graph_or_tree, *, scene=None) -> dict:
    """Invalidate the tree/instances and update bpy so the next read is current."""
    bpy = graph._bpy()
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    receipt = intents.sync_external_change(graph_or_tree, scene=scene)
    tree_ref = receipt["target"] if receipt is not None else resources.current_ref(tree, "node_tree", scene=scene)
    try:
        tree.update_tag()
    except (AttributeError, ReferenceError, TypeError):
        pass
    for user in graph.users_of_tree(tree, scene):
        graph._tag_instance(user["object"], tree)
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    if hasattr(depsgraph, "update"):
        try:
            depsgraph.update()
        except (AttributeError, TypeError):
            pass
    reg = graph.read_registry(tree)
    return {
        "tree_ref": tree_ref,
        "graph_revision": tree_ref["revision"],
        "fingerprint": reg.get("fingerprint"),
        "external_change": receipt,
    }


def evaluate(graph_or_tree, ob, *, scene=None) -> dict:
    """Refresh graph dependencies, then return a fresh evaluated observation and provenance."""
    refresh = refresh_graph(graph_or_tree, scene=scene)
    observation = graph.observe_object(ob, "evaluated", scene=scene)
    return {
        "observation": observation,
        "tree_ref": refresh["tree_ref"],
        "graph_revision": refresh["graph_revision"],
        "fingerprint": refresh["fingerprint"],
        "external_change": refresh["external_change"],
        "dependencies": observation["revisions"],
        "fresh": True,
    }


def is_stale(old_observation: dict, current_observation: dict) -> dict:
    """Compare recorded dependency vectors to report whether an old observation is stale."""
    old = old_observation.get("revisions") if isinstance(old_observation, dict) else None
    current = current_observation.get("revisions") if isinstance(current_observation, dict) else None
    return dependencies.staleness(old, current)
