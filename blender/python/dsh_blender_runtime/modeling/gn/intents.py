# -*- coding: utf-8 -*-
"""Intent checks and external-change invalidation for Geometry Nodes graph writes.

Every formal graph write passes an intent check: shared trees require an explicit
shared scope (otherwise the write is rejected before touching bpy), and any state
change made directly through bpy is detected by comparing the persisted graph
fingerprint with the live tree. A detected external change advances the node_tree
revision so all dependent observations become stale. Importing this module does not
import bpy.
"""

from __future__ import annotations

from .. import resources, revisions
from . import graph

SHARED_SCOPE = "shared"


def affected_instances(graph_or_tree, *, scene=None) -> list[dict]:
    tree, _ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    return [graph._public_user(user) for user in graph.users_of_tree(tree, scene)]


def sync_external_change(graph_or_tree, *, scene=None) -> dict | None:
    """Detect direct bpy edits on the tree and advance its revision when found."""
    tree, tree_ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    reg = graph.read_registry(tree)
    current = graph.tree_fingerprint(tree)
    stored = reg.get("fingerprint")
    if stored == current:
        return None
    reg["fingerprint"] = current
    graph.write_registry(tree, reg)
    receipt = revisions.commit_change(tree_ref, ["external_change"], scene=scene)
    receipt["external_change_detected"] = True
    return receipt


def check_write_intent(graph_or_tree, operation, *, allow_shared=False, scope=None, scene=None) -> dict:
    """Authorize a graph write; shared trees need an explicit shared scope."""
    if not isinstance(operation, str) or not operation:
        raise graph._fail("invalid_params", "operation must be a non-empty string", reason="invalid_operation")
    tree, tree_ref, scene = graph.resolve_graph(graph_or_tree, scene=scene)
    users = graph.users_of_tree(tree, scene)
    shared = len(users) > 1
    explicit_shared = bool(allow_shared) or scope == SHARED_SCOPE
    if shared and not explicit_shared:
        raise resources.ModelingError(
            "scope_forbidden",
            "shared node tree write requires an explicit shared scope",
            {
                "reason": "shared_scope_required",
                "tree_id": tree_ref["id"],
                "operation": operation,
                "users": [user["object_name"] for user in users],
            },
        )
    receipt = sync_external_change(graph_or_tree, scene=scene)
    if receipt is not None:
        tree_ref = receipt["target"]
    return {
        "operation": operation,
        "tree_ref": tree_ref,
        "shared": shared,
        "scope": SHARED_SCOPE if explicit_shared and shared else None,
        "instances": [graph._public_user(user) for user in users],
        "affected_object_ids": [user["object_id"] for user in users if user["object_id"] is not None],
        "external_change": receipt,
    }
