# -*- coding: utf-8 -*-
"""Real Blender 4.2.23 guarded geometry nodes writes: scoped recovery, shared scope and conflicts."""

import json
import os
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import (  # noqa: E402
    checkpoint,
    intents,
    recovery,
    resources,
    revisions,
    writesets,
)
from dsh_blender_runtime.modeling.actions import guarded_write  # noqa: E402
from dsh_blender_runtime.modeling.gn import (  # noqa: E402
    edit_controls,
    edit_links,
    edit_nodes,
    graph,
    guard,
    interface,
)

CALLER_SECRET = "gn-guard-agent-secret"
SESSION_SECRET = "gn-guard-session-secret"
EXCLUSIVE = {"id": SESSION_SECRET, "kind": "exclusive"}


class RealGnActions:
    """Test-local actions provider built on the existing real GN APIs (no production placeholder)."""

    def validate(self, op, value):
        intents.validate_gn_action_args(op, value)

    def apply_write(self, op, value, *, scene=None):
        params = intents.validate_gn_action_args(op, value)
        scene = resources._scene(scene)
        if op == intents.GN_CREATE:
            ob = resources.resolve(params["target"], scene=scene, check_revision=True).block
            handle = graph.create_private_graph(ob, scene=scene, name=params.get("name"))
            return {"tree_ref": handle.tree_ref, "modifier_ref": handle.modifier_ref, "object_id": handle.owner_id}
        if op == intents.GN_ATTACH:
            ob = resources.resolve(params["target"], scene=scene, check_revision=True).block
            return graph.attach_object(params["tree"], ob, scene=scene)
        if op == intents.GN_VALUE:
            ob = resources.resolve(params["target"], scene=scene, check_revision=True).block
            return interface.set_control(params["tree"], ob, params["identifier"], params["value"], scene=scene)
        shared_scope = "shared" if params.get("shared") else None
        if op == intents.GN_ADD:
            return edit_nodes.add_node(params["target"], params["node_type"], scene=scene, scope=shared_scope)
        if op == intents.GN_PROPERTY:
            return edit_controls.set_node_prop(
                params["target"], params["node"], params["property"], params["choice"], scene=scene, scope=shared_scope
            )
        if op == intents.GN_DEFAULT:
            sockets = edit_nodes.query_sockets(params["target"], params["node"], direction="input", scene=scene)
            selector = params["socket"]
            matches = [sock for sock in sockets if sock["id"] == selector]
            if len(matches) != 1:
                matches = [sock for sock in sockets if sock["name"] == selector]
            if len(matches) != 1:
                raise resources.ModelingError("invalid_params", "socket selector is missing or ambiguous", {"socket": selector})
            return edit_controls.set_socket_default(
                params["target"], params["node"], "input", matches[0]["id"], params["value"], scene=scene, scope=shared_scope
            )
        if op == intents.GN_CONNECT:
            return edit_links.connect(params["target"], params["source"], params["destination"], scene=scene, scope=shared_scope)
        if op == intents.GN_EXPOSE:
            return interface.expose_control(
                params["target"],
                name=params["name"],
                socket_type=params["socket_type"],
                in_out=params["direction"],
                default_value=params.get("default_value"),
                min_value=params.get("minimum"),
                max_value=params.get("maximum"),
                scene=scene,
                scope=shared_scope,
            )
        raise resources.ModelingError("unsupported", "unknown geometry nodes action", {"op": op})


class FailingActions(RealGnActions):
    def __init__(self, target_op, error=None):
        self.target_op = target_op
        self.error = error if error is not None else RuntimeError("injected partial write failure")

    def apply_write(self, op, value, *, scene=None):
        if op != self.target_op:
            return super().apply_write(op, value, scene=scene)
        super().apply_write(op, value, scene=scene)
        raise self.error


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def empty_object(name):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata([], [], [])
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    return ob, mesh, obj_ref, mesh_ref


def read_context(role="main"):
    return {
        "caller": {"id": CALLER_SECRET, "role": role},
        "session": {"id": SESSION_SECRET, "active": True, "authorized": True},
    }


def write_context(role="main", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": CALLER_SECRET, "role": role},
        "session": {"id": SESSION_SECRET, "active": active, "authorized": authorized},
        "scope": EXCLUSIVE if scope is None else scope,
    }


def use_actions(provider):
    guard._load_actions = lambda: provider


def restore_actions():
    guard._load_actions = _ORIGINAL_LOAD_ACTIONS


def expect_failure(result, op, code):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, (op, result)
    assert result["committed"] is False, (op, result)
    assert result["complete"] is False, (op, result)
    assert result["failure"]["code"] == code, (op, code, result["failure"])
    return result


def expect_success(result, op):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True, (op, result)
    assert result["committed"] is True, (op, result)
    assert result["complete"] is True, (op, result)
    assert result["failure"] is None, (op, result["failure"])
    assert result["persistence"] is None, (op, result["persistence"])
    assert result["targets"], (op, result)
    assert result["affected"], (op, result)
    return result


def normalize_value(value):
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    try:
        return [normalize_value(item) for item in value]
    except TypeError:
        return str(value)


def custom_props(block):
    out = {}
    try:
        for key, value in block.items():
            out[str(key)] = normalize_value(value)
    except AttributeError:
        pass
    return out


def semantic_owner_custom(ob, scene):
    props = custom_props(ob)
    raw = props.get("dsh_modeling_gn_controls")
    if isinstance(raw, str):
        data = json.loads(raw)
        mapping = {str(key): record["id"] for key, record in resources._read_modifier_map(ob).items()}
        props["dsh_modeling_gn_controls"] = {mapping.get(str(key), key): value for key, value in data.items()}
    return props


def object_snapshot(ob, mesh, scene):
    return {
        "name": ob.name,
        "mesh_name": mesh.name,
        "location": [round(float(item), 6) for item in ob.location],
        "custom": semantic_owner_custom(ob, scene),
        "mesh_custom": custom_props(mesh),
        "vertices": [tuple(round(float(c), 6) for c in vertex.co) for vertex in mesh.vertices],
        "polygons": [tuple(int(i) for i in polygon.vertices) for polygon in mesh.polygons],
        "modifiers": [
            (modifier.name, modifier.type, bool(getattr(modifier, "show_viewport", True)), custom_props(modifier))
            for modifier in ob.modifiers
        ],
    }


def tree_snapshot(tree, scene):
    ref_value = resources.current_ref(tree, "node_tree", scene=scene)
    interface_items = []
    for item in list(tree.interface.items_tree):
        interface_items.append(
            (
                getattr(item, "item_type", "SOCKET"),
                getattr(item, "identifier", None),
                item.name,
                getattr(item, "in_out", None),
                getattr(item, "socket_type", None),
                normalize_value(getattr(item, "default_value", None)),
                normalize_value(getattr(item, "min_value", None)),
                normalize_value(getattr(item, "max_value", None)),
            )
        )
    return {
        "ref": dict(ref_value),
        "digest": checkpoint.resource_digest(ref_value, scene=scene),
        "fingerprint": graph.tree_fingerprint(tree),
        "registry": tree.get(graph.GN_NAMESPACE),
        "state": json.dumps(graph.tree_state(tree), sort_keys=True, default=str),
        "interface": interface_items,
        "nodes": [(node.name, node.bl_idname, node.get("dsh_gn_handle")) for node in tree.nodes],
        "props": [(modifier.name, str(modifier.persistent_uid)) for modifier in []],
    }


def assert_tree_equal(tree, pre, scene):
    current = tree_snapshot(tree, scene)
    assert current["ref"] == pre["ref"], (current["ref"], pre["ref"])
    assert current["digest"] == pre["digest"], "tree digest changed"
    assert current["fingerprint"] == pre["fingerprint"], "tree fingerprint changed"
    assert current["registry"] == pre["registry"], "tree registry changed"
    assert current["state"] == pre["state"], "tree state changed"
    assert current["interface"] == pre["interface"], "tree interface changed"
    assert current["nodes"] == pre["nodes"], "tree nodes changed"


def backup_blocks():
    return [block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]


def assert_clean(scene):
    assert resources.list_checkpoints(scene=scene) == []
    assert backup_blocks() == []
    state = recovery.list_recovery_states(scene=scene)
    assert state["status"] == "clean", state
    assert state["checkpoints"] == [], state
    assert state["tainted"] == [], state


def socket_by_name(tree_ref, handle, direction, name, scene):
    matches = [sock for sock in edit_nodes.query_sockets(tree_ref, handle, direction=direction, scene=scene) if sock["name"] == name]
    assert len(matches) == 1, (name, matches)
    return matches[0]


def group_input_output(tree_ref, bpy_identifier, scene):
    sockets = graph.node_sockets(tree_ref, graph.GROUP_INPUT_HANDLE, scene=scene)["outputs"]
    matches = [sock for sock in sockets if sock["id"] == bpy_identifier]
    assert len(matches) == 1, (bpy_identifier, sockets)
    return matches[0]["handle"]


def current_modifier_ref(ob, scene):
    modifiers = [modifier for modifier in ob.modifiers if modifier.type == "NODES"]
    assert len(modifiers) == 1, modifiers
    return resources.current_ref(modifiers[0], "modifier", scene=scene, owner=ob)


def lifecycle_shared_and_rejections():
    reset()
    scene = bpy.context.scene
    use_actions(RealGnActions())
    try:
        ob_a, mesh_a, a_ref, _ = empty_object("GuardA")
        ob_b, mesh_b, b_ref, _ = empty_object("GuardB")
        before_a = object_snapshot(ob_a, mesh_a, scene)
        before_b = object_snapshot(ob_b, mesh_b, scene)
        before_recovery = scene.get(recovery.RECOVERY_NAMESPACE)
        assert_clean(scene)

        # Pre-write trusted and argument rejections leave the scene untouched.
        for code, trusted in (
            ("caller_identity_required", {**write_context(), "caller": {"id": " ", "role": "main"}}),
            ("session_required", {**write_context(), "session": {}}),
            ("session_not_ready", write_context(active=False)),
            ("scope_forbidden", write_context(authorized=False)),
            ("scope_forbidden", read_context()),
            ("scope_forbidden", write_context(scope={"id": "wrong", "kind": "exclusive"})),
            ("scope_forbidden", write_context(scope={"id": SESSION_SECRET, "kind": "resources", "resources": [a_ref["id"]]})),
            ("scope_forbidden", {**write_context(), "checkpoint": {"id": "cp", "verified": True, "identity": "i", "digest": "d"}}),
        ):
            denied = guard.execute_write(intents.GN_CREATE, {"target": a_ref}, trusted, scene=scene)
            expect_failure(denied, "modeling_gn_create", code)
            assert denied["failure"]["recovery"] == "rejected_before_write"
        for bad_value in (
            {"target": a_ref, "persistence": "keep_live"},
            {"target": a_ref, "caller": {"id": "x", "role": "main"}},
            {"target": a_ref, "scope": EXCLUSIVE},
            {"target": a_ref, "authorized": True},
            {"target": a_ref, "checkpoint": {"id": "cp"}},
            {"target": {**a_ref, "kind": "node_tree"}},
        ):
            denied = guard.execute_write(intents.GN_CREATE, bad_value, write_context(), scene=scene)
            expect_failure(denied, "modeling_gn_create", "invalid_params")
        assert object_snapshot(ob_a, mesh_a, scene) == before_a
        assert object_snapshot(ob_b, mesh_b, scene) == before_b
        assert scene.get(recovery.RECOVERY_NAMESPACE) == before_recovery
        assert_clean(scene)

        # Stale object reference is rejected before any write.
        ob_a.location.x = 0.25
        a_current = revisions.commit_change(a_ref, ["location"], scene=scene)["target"]
        stale_create = guard.execute_write(intents.GN_CREATE, {"target": a_ref}, write_context(), scene=scene)
        expect_failure(stale_create, "modeling_gn_create", "modeling_revision_conflict")
        assert_clean(scene)
        a_ref = a_current
        before_a = object_snapshot(ob_a, mesh_a, scene)

        # Create a private graph.
        created = guard.execute_write(intents.GN_CREATE, {"target": a_ref, "name": "GuardA"}, write_context(), scene=scene)
        expect_success(created, "modeling_gn_create")
        tree_ref = created["tree_ref"]
        modifier_ref = created["modifier_ref"]
        assert tree_ref["kind"] == "node_tree" and modifier_ref["kind"] == "modifier"
        tree = resources.resolve(tree_ref, scene=scene).block
        assert len(ob_a.modifiers) == 1 and ob_a.modifiers[0].type == "NODES" and ob_a.modifiers[0].node_group is tree
        assert graph.users_of_tree(tree, scene)[0]["object_ref"]["id"] == a_ref["id"]
        a_ref = resources.current_ref(ob_a, "object", scene=scene)
        assert created["affected"][0] == a_ref and tree_ref in created["affected"] and modifier_ref in created["affected"]
        assert_clean(scene)

        # Shared coordinator lock with existing guarded_write coordinator.
        add_args = {"target": tree_ref, "node_type": "GeometryNodeMeshGrid"}
        gn_plan = writesets.derive_write_plan(intents.GN_ADD, add_args, scene=scene)
        held = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, gn_plan)
        assert held["ok"] is True
        try:
            conflict = guard.execute_write(intents.GN_ADD, add_args, write_context(), scene=scene)
            expect_failure(conflict, "modeling_gn_add", "scope_conflict")
            assert conflict["failure"]["recovery"] == "rejected_before_write"
            bevel_blocked = guarded_write.execute_write(
                intents.BEVEL_ADD,
                {"target": a_ref, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
                write_context(),
                scene=scene,
            )
            expect_failure(bevel_blocked, "modeling_bevel_add", "scope_conflict")
        finally:
            guarded_write._COORDINATOR.release(held["token"])
        assert len(ob_a.modifiers) == 1 and len(tree.nodes) == 2
        assert_clean(scene)

        # Add Grid node (private graph, no shared flag).
        added = guard.execute_write(intents.GN_ADD, add_args, write_context(), scene=scene)
        expect_success(added, "modeling_gn_add")
        grid_handle = added["handle"]
        tree_ref = added["tree_ref"]
        assert resources.resolve(tree_ref, scene=scene).ref == tree_ref and tree_ref["revision"] > created["tree_ref"]["revision"]
        assert_clean(scene)

        # Add Math node and change its enum property.
        added_math = guard.execute_write(
            intents.GN_ADD, {"target": tree_ref, "node_type": "ShaderNodeMath"}, write_context(), scene=scene
        )
        expect_success(added_math, "modeling_gn_add")
        math_handle = added_math["handle"]
        tree_ref = added_math["tree_ref"]
        prop = guard.execute_write(
            intents.GN_PROPERTY,
            {"target": tree_ref, "node": math_handle, "property": "operation", "choice": "MULTIPLY"},
            write_context(),
            scene=scene,
        )
        expect_success(prop, "modeling_gn_property")
        tree_ref = prop["tree_ref"]
        assert edit_nodes.query_node(tree_ref, math_handle, scene=scene)["props"]["operation"] == "MULTIPLY"
        assert_clean(scene)

        # Default value on an unlinked socket.
        math_input = edit_nodes.query_sockets(tree_ref, math_handle, direction="input", scene=scene)[0]
        defaulted = guard.execute_write(
            intents.GN_DEFAULT,
            {"target": tree_ref, "node": math_handle, "socket": math_input["id"], "value": -0.5},
            write_context(),
            scene=scene,
        )
        expect_success(defaulted, "modeling_gn_default")
        tree_ref = defaulted["tree_ref"]
        updated_input = edit_nodes.query_sockets(tree_ref, math_handle, direction="input", scene=scene)[0]
        assert abs(float(updated_input["default"]) - (-0.5)) <= 1e-6
        assert_clean(scene)

        # Expose an output geometry item and wire Grid into the group output.
        output_item = guard.execute_write(
            intents.GN_EXPOSE,
            {
                "target": tree_ref,
                "name": "Geometry",
                "socket_type": "NodeSocketGeometry",
                "direction": "OUTPUT",
            },
            write_context(),
            scene=scene,
        )
        expect_success(output_item, "modeling_gn_expose")
        tree_ref = output_item["tree_ref"]
        out_sockets = graph.node_sockets(tree_ref, graph.GROUP_OUTPUT_HANDLE, scene=scene)["inputs"]
        out_socket = next(sock for sock in out_sockets if sock["id"] == output_item["bpy_identifier"])
        grid_mesh = socket_by_name(tree_ref, grid_handle, "output", "Mesh", scene)["handle"]
        connected = guard.execute_write(
            intents.GN_CONNECT,
            {"target": tree_ref, "source": grid_mesh, "destination": out_socket["handle"]},
            write_context(),
            scene=scene,
        )
        expect_success(connected, "modeling_gn_connect")
        tree_ref = connected["tree_ref"]
        assert len(edit_links.list_links(tree_ref, scene=scene)) == 1
        assert_clean(scene)

        # Expose a ranged float input control; existing instance is seeded explicitly.
        exposed = guard.execute_write(
            intents.GN_EXPOSE,
            {
                "target": tree_ref,
                "name": "Height",
                "socket_type": "NodeSocketFloat",
                "direction": "INPUT",
                "default_value": 1.0,
                "minimum": 0.0,
                "maximum": 2.0,
            },
            write_context(),
            scene=scene,
        )
        expect_success(exposed, "modeling_gn_expose")
        tree_ref = exposed["tree_ref"]
        height_id = exposed["identifier"]
        assert interface.get_controls(tree_ref, ob_a, scene=scene) == {height_id: 1.0}
        assert_clean(scene)

        # Connect the exposed control to Grid Size X so that input becomes linked.
        source_handle = group_input_output(tree_ref, exposed["bpy_identifier"], scene)
        size_x = socket_by_name(tree_ref, grid_handle, "input", "Size X", scene)["handle"]
        linked = guard.execute_write(
            intents.GN_CONNECT,
            {"target": tree_ref, "source": source_handle, "destination": size_x},
            write_context(),
            scene=scene,
        )
        expect_success(linked, "modeling_gn_connect")
        tree_ref = linked["tree_ref"]

        # input_is_linked and out_of_range are preserved with no scene change.
        tree_before_errors = tree_snapshot(tree, scene)
        linked_default = guard.execute_write(
            intents.GN_DEFAULT,
            {"target": tree_ref, "node": grid_handle, "socket": "Size X", "value": 2.0},
            write_context(),
            scene=scene,
        )
        expect_failure(linked_default, "modeling_gn_default", "input_is_linked")
        assert linked_default["failure"]["recovery"] == "rejected_before_write"
        assert linked_default["failure"]["scene_changed"] is False
        range_default = guard.execute_write(
            intents.GN_DEFAULT,
            {"target": tree_ref, "node": grid_handle, "socket": "Vertices X", "value": -3},
            write_context(),
            scene=scene,
        )
        expect_failure(range_default, "modeling_gn_default", "out_of_range")
        assert range_default["failure"]["recovery"] == "rejected_before_write"
        range_value = guard.execute_write(
            intents.GN_VALUE,
            {"target": a_ref, "tree": tree_ref, "identifier": height_id, "value": 5.0},
            write_context(),
            scene=scene,
        )
        expect_failure(range_value, "modeling_gn_value", "out_of_range")
        assert range_value["failure"]["recovery"] == "rejected_before_write"
        assert_tree_equal(tree, tree_before_errors, scene)
        assert interface.get_controls(tree_ref, ob_a, scene=scene) == {height_id: 1.0}
        assert_clean(scene)

        # Set an instance control value; only this instance modifier advances.
        b_modifier_before = current_modifier_ref(ob_a, scene)
        old_tree_ref = tree_ref
        valued = guard.execute_write(
            intents.GN_VALUE,
            {"target": a_ref, "tree": tree_ref, "identifier": height_id, "value": 1.5},
            write_context(),
            scene=scene,
        )
        expect_success(valued, "modeling_gn_value")
        assert interface.get_controls(tree_ref, ob_a, scene=scene) == {height_id: 1.5}
        a_modifier_now = current_modifier_ref(ob_a, scene)
        assert a_modifier_now["revision"] > b_modifier_before["revision"]
        assert resources.resolve(tree_ref, scene=scene).ref == tree_ref
        assert len(ob_b.modifiers) == 0
        assert_clean(scene)

        # Attach the existing tree to B; explicit sharing creates a second instance.
        attached = guard.execute_write(intents.GN_ATTACH, {"target": b_ref, "tree": tree_ref}, write_context(), scene=scene)
        expect_success(attached, "modeling_gn_attach")
        assert len(ob_b.modifiers) == 1 and ob_b.modifiers[0].node_group is tree
        assert interface.get_controls(tree_ref, ob_b, scene=scene) == {height_id: 1.0}
        b_ref = resources.current_ref(ob_b, "object", scene=scene)
        b_modifier_ref = current_modifier_ref(ob_b, scene)
        assert b_ref in attached["affected"] and b_modifier_ref in attached["affected"]
        assert resources.resolve(tree_ref, scene=scene).ref == tree_ref
        assert_clean(scene)

        # Implicit shared graph write is rejected; explicit shared write covers both users.
        tree_before_shared = tree_snapshot(tree, scene)
        implicit = guard.execute_write(
            intents.GN_ADD, {"target": tree_ref, "node_type": "GeometryNodeMeshLine"}, write_context(), scene=scene
        )
        expect_failure(implicit, "modeling_gn_add", "scope_forbidden")
        assert implicit["failure"]["recovery"] == "rejected_before_write"
        assert_tree_equal(tree, tree_before_shared, scene)
        assert_clean(scene)

        shared_plan = writesets.derive_write_plan(
            intents.GN_ADD,
            {"target": tree_ref, "node_type": "GeometryNodeMeshLine", "shared": True},
            scene=scene,
        )
        expected_users = {a_ref["id"], current_modifier_ref(ob_a, scene)["id"], b_ref["id"], b_modifier_ref["id"]}
        assert expected_users.issubset(set(shared_plan["affected"]))
        shared_added = guard.execute_write(
            intents.GN_ADD,
            {"target": tree_ref, "node_type": "GeometryNodeMeshLine", "shared": True},
            write_context(),
            scene=scene,
        )
        expect_success(shared_added, "modeling_gn_add")
        tree_ref = shared_added["tree_ref"]
        affected_ids = {item["id"] for item in shared_added["affected"]}
        assert a_ref["id"] in affected_ids and b_ref["id"] in affected_ids
        assert len(graph.users_of_tree(tree, scene)) == 2
        assert resources.resolve(tree_ref, scene=scene).ref == tree_ref
        assert_clean(scene)

        # Value modifies only its own instance and leaves the other instance and tree untouched.
        b_modifier_before = current_modifier_ref(ob_b, scene)
        b_controls_before = interface.get_controls(tree_ref, ob_b, scene=scene)
        tree_before_value = tree_snapshot(tree, scene)
        valued_a = guard.execute_write(
            intents.GN_VALUE,
            {"target": a_ref, "tree": tree_ref, "identifier": height_id, "value": 0.25},
            write_context(),
            scene=scene,
        )
        expect_success(valued_a, "modeling_gn_value")
        assert interface.get_controls(tree_ref, ob_a, scene=scene) == {height_id: 0.25}
        assert interface.get_controls(tree_ref, ob_b, scene=scene) == b_controls_before
        assert current_modifier_ref(ob_b, scene) == b_modifier_before
        assert_tree_equal(tree, tree_before_value, scene)
        assert_clean(scene)

        # Stale tree reference is rejected for instance control writes.
        stale_value = guard.execute_write(
            intents.GN_VALUE,
            {"target": a_ref, "tree": old_tree_ref, "identifier": height_id, "value": 0.75},
            write_context(),
            scene=scene,
        )
        expect_failure(stale_value, "modeling_gn_value", "modeling_revision_conflict")
        assert interface.get_controls(tree_ref, ob_a, scene=scene) == {height_id: 0.25}
        assert_clean(scene)

        # Unrelated writes remain clean and old references stay valid.
        assert len(ob_b.modifiers) == 1 and len(ob_a.modifiers) == 1
        assert_clean(scene)
        return {
            "created": True,
            "shared_users": 2,
            "implicit_shared_rejected": True,
            "value_isolated": True,
            "errors_preserved": True,
            "lock_shared": True,
        }
    finally:
        restore_actions()


def partial_writes_compensate():
    reset()
    scene = bpy.context.scene
    use_actions(RealGnActions())
    try:
        ob, mesh, obj_ref, mesh_ref = empty_object("CompA")
        created = guard.execute_write(intents.GN_CREATE, {"target": obj_ref}, write_context(), scene=scene)
        expect_success(created, "modeling_gn_create")
        obj_ref = resources.current_ref(ob, "object", scene=scene)
        tree_ref = created["tree_ref"]
        added = guard.execute_write(
            intents.GN_ADD, {"target": tree_ref, "node_type": "GeometryNodeMeshGrid"}, write_context(), scene=scene
        )
        expect_success(added, "modeling_gn_add")
        grid_handle = added["handle"]
        tree_ref = added["tree_ref"]
        exposed = guard.execute_write(
            intents.GN_EXPOSE,
            {
                "target": tree_ref,
                "name": "Size",
                "socket_type": "NodeSocketFloat",
                "direction": "INPUT",
                "default_value": 1.0,
                "minimum": 0.0,
                "maximum": 4.0,
            },
            write_context(),
            scene=scene,
        )
        expect_success(exposed, "modeling_gn_expose")
        tree_ref = exposed["tree_ref"]
        size_id = exposed["identifier"]
        tree = resources.resolve(tree_ref, scene=scene).block
        modifier_ref = current_modifier_ref(ob, scene)

        # Partial add failure compensates tree, handles, registry and instance state.
        pre_tree = tree_snapshot(tree, scene)
        pre_ob = object_snapshot(ob, mesh, scene)
        pre_mod_ref = modifier_ref
        use_actions(FailingActions(intents.GN_ADD))
        failed = guard.execute_write(
            intents.GN_ADD, {"target": tree_ref, "node_type": "ShaderNodeMath"}, write_context(), scene=scene
        )
        expect_failure(failed, "modeling_gn_add", "modeling_recovery_required")
        assert failed["failure"]["recovery"] == "compensated", failed["failure"]
        assert failed["failure"]["scene_changed"] is False, failed["failure"]
        assert_tree_equal(tree, pre_tree, scene)
        assert object_snapshot(ob, mesh, scene) == pre_ob
        assert resources.resolve(pre_mod_ref, scene=scene).ref == pre_mod_ref
        assert interface.get_controls(tree_ref, ob, scene=scene) == {size_id: 1.0}
        assert_clean(scene)

        # Partial expose failure (even raising a declared code) compensates interface/controls.
        use_actions(RealGnActions())
        pre_expose_tree = tree_snapshot(tree, scene)
        pre_expose_ob = object_snapshot(ob, mesh, scene)
        pre_expose_mod = current_modifier_ref(ob, scene)
        use_actions(FailingActions(intents.GN_EXPOSE, resources.ModelingError("out_of_range", "injected after partial expose")))
        failed_expose = guard.execute_write(
            intents.GN_EXPOSE,
            {
                "target": tree_ref,
                "name": "Extra",
                "socket_type": "NodeSocketFloat",
                "direction": "INPUT",
                "default_value": 2.0,
                "minimum": 0.0,
                "maximum": 5.0,
            },
            write_context(),
            scene=scene,
        )
        expect_failure(failed_expose, "modeling_gn_expose", "modeling_recovery_required")
        assert failed_expose["failure"]["recovery"] == "compensated", failed_expose["failure"]
        assert failed_expose["failure"]["scene_changed"] is False, failed_expose["failure"]
        assert_tree_equal(tree, pre_expose_tree, scene)
        assert object_snapshot(ob, mesh, scene) == pre_expose_ob
        assert resources.resolve(pre_expose_mod, scene=scene).ref == pre_expose_mod
        assert interface.get_controls(tree_ref, ob, scene=scene) == {size_id: 1.0}
        assert len(interface.describe_controls(tree_ref, scene=scene)) == 1
        assert_clean(scene)

        # Post-compensation edits still work and old references stay valid.
        use_actions(RealGnActions())
        recovered = guard.execute_write(
            intents.GN_ADD, {"target": tree_ref, "node_type": "ShaderNodeMath"}, write_context(), scene=scene
        )
        expect_success(recovered, "modeling_gn_add")
        tree_ref = recovered["tree_ref"]
        assert_clean(scene)

        # Partial create failure restores the object and cleans created resources.
        fresh_ob, fresh_mesh, fresh_ref, _ = empty_object("CompFresh")
        pre_fresh = object_snapshot(fresh_ob, fresh_mesh, scene)
        index_before = set(resources._load_index(scene).live_ids())
        groups_before = {block.as_pointer() for block in bpy.data.node_groups}
        use_actions(FailingActions(intents.GN_CREATE, RuntimeError("injected partial create")))
        failed_create = guard.execute_write(intents.GN_CREATE, {"target": fresh_ref}, write_context(), scene=scene)
        expect_failure(failed_create, "modeling_gn_create", "modeling_recovery_required")
        assert failed_create["failure"]["recovery"] == "compensated", failed_create["failure"]
        assert failed_create["failure"]["scene_changed"] is False, failed_create["failure"]
        assert object_snapshot(fresh_ob, fresh_mesh, scene) == pre_fresh
        assert len(fresh_ob.modifiers) == 0
        assert resources.resolve(fresh_ref, scene=scene).ref == fresh_ref
        assert {block.as_pointer() for block in bpy.data.node_groups} == groups_before
        assert set(resources._load_index(scene).live_ids()) == index_before
        assert_clean(scene)

        # Partial attach failure restores target object and the untouched tree snapshot.
        target_ob, target_mesh, target_ref, _ = empty_object("CompTarget")
        pre_target = object_snapshot(target_ob, target_mesh, scene)
        pre_attach_tree = tree_snapshot(tree, scene)
        index_before = set(resources._load_index(scene).live_ids())
        use_actions(FailingActions(intents.GN_ATTACH, resources.ModelingError("input_is_linked", "injected after partial attach")))
        failed_attach = guard.execute_write(
            intents.GN_ATTACH, {"target": target_ref, "tree": tree_ref}, write_context(), scene=scene
        )
        expect_failure(failed_attach, "modeling_gn_attach", "modeling_recovery_required")
        assert failed_attach["failure"]["recovery"] == "compensated", failed_attach["failure"]
        assert failed_attach["failure"]["scene_changed"] is False, failed_attach["failure"]
        assert object_snapshot(target_ob, target_mesh, scene) == pre_target
        assert len(target_ob.modifiers) == 0
        assert resources.resolve(target_ref, scene=scene).ref == target_ref
        assert set(resources._load_index(scene).live_ids()) == index_before
        # The untouched tree captured for attach authority is restored exactly.
        assert_tree_equal(tree, pre_attach_tree, scene)
        assert resources.resolve(tree_ref, scene=scene).ref == tree_ref
        assert_clean(scene)
        return {"add_compensated": True, "expose_compensated": True, "create_compensated": True, "attach_compensated": True}
    finally:
        restore_actions()


def incremental_edits_compensate():
    from dsh_blender_runtime.modeling.actions import dispatch
    from dsh_blender_runtime.modeling.gn import actions

    reset()
    scene = bpy.context.scene
    ob, mesh, _, _ = empty_object("PrivateEdits")
    graph_handle = graph.create_private_graph(ob)
    grid = edit_nodes.add_node(graph_handle, "GeometryNodeMeshGrid")["handle"]
    control = interface.expose_control(graph_handle, name="Rows", socket_type="NodeSocketInt", default_value=4)
    source = group_input_output(graph_handle, control["bpy_identifier"], scene)
    destination = socket_by_name(graph_handle, grid, "input", "Vertices Y", scene)["handle"]
    edit_links.connect(graph_handle, source, destination)
    tree = ob.modifiers[0].node_group
    op = intents.GN_PROPERTY
    selections = [
        {"node": grid, "property": destination, "choice": "DISCONNECTED"},
        {"node": grid, "property": "node_state", "choice": "REMOVED"},
    ]
    original = actions.apply_write
    attempted = []

    def fail_after_edit(name, args, *, scene):
        result = original(name, args, scene=scene)
        assert result["committed"], result
        attempted.append(result["gn"]["choice"])
        raise RuntimeError("injected after graph state change")

    before = tree_snapshot(tree, scene)
    before_ob = object_snapshot(ob, mesh, scene)
    with dispatch.bound_call(write_context()):
        try:
            actions.apply_write = fail_after_edit
            for selection in selections:
                failed = dispatch.execute(op, {"target": before["ref"], **selection})
                assert selection["choice"] in attempted, failed
                assert "gn" not in failed and failed["observations"] == []
                expect_failure(failed, op, "modeling_recovery_required")
                assert failed["failure"]["recovery"] == "compensated" and failed["failure"]["scene_changed"] is False, failed
                assert_tree_equal(tree, before, scene)
                assert object_snapshot(ob, mesh, scene) == before_ob
                assert_clean(scene)
        finally:
            actions.apply_write = original
        assert attempted == ["DISCONNECTED", "REMOVED"]
        for selection in selections:
            ref = resources.current_ref(tree, "node_tree")
            result = expect_success(dispatch.execute(op, {"target": ref, **selection}), op)
            assert result["gn"]["choice"] == selection["choice"]
            assert resources.current_ref(tree, "node_tree")["revision"] > ref["revision"]
            assert_clean(scene)
    assert len(tree.links) == 0 and grid in graph.read_registry(tree)["retired_handles"]
    # An imported multi-input connection cannot be selected by a destination alone.
    join = edit_nodes.add_node(graph_handle, "GeometryNodeJoinGeometry")["handle"]
    join_node = edit_nodes.resolve_node(graph_handle, join)
    for _ in range(2):
        handle = edit_nodes.add_node(graph_handle, "GeometryNodeMeshGrid")["handle"]
        tree.links.new(edit_nodes.resolve_node(graph_handle, handle).outputs["Mesh"], join_node.inputs["Geometry"])
    graph.commit_tree_write(tree, ["links"], scene=scene)
    ambiguous = tree_snapshot(tree, scene)
    socket = socket_by_name(graph_handle, join, "input", "Geometry", scene)["handle"]
    selection = {"node": join, "property": socket, "choice": "DISCONNECTED"}
    assert len(tree.links) == 2
    with dispatch.bound_call(read_context()):
        overview = dispatch.execute(intents.GN_INSPECT, {"target": ambiguous["ref"]})
        assert selection not in overview["gn"]["edits"]["properties"]
    with dispatch.bound_call(write_context()):
        denied = dispatch.execute(op, {"target": ambiguous["ref"], **selection})
        expect_failure(denied, op, "invalid_params")
        assert denied["failure"]["recovery"] == "rejected_before_write"
    assert_tree_equal(tree, ambiguous, scene)
    assert_clean(scene)
    return {"compensated": attempted, "private_replay": True, "ambiguous_rejected": True}


def guarded_reconnection():
    from dsh_blender_runtime.modeling.actions import dispatch

    reset()
    scene = bpy.context.scene
    owners = [empty_object(f"CountOwner{i}")[0] for i in range(3)]
    g = graph.create_shared_graph(owners)
    tree = owners[0].modifiers[0].node_group
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    out = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    edit_links.connect(g, grid + ":output:Mesh", "group_output:input:" + out["bpy_identifier"])
    ctrl = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=4)
    src = group_input_output(g, ctrl["bpy_identifier"], scene)
    dst = grid + ":input:Vertices X"

    def invoke(op, **args):
        with dispatch.bound_call(write_context()):
            return dispatch.execute(op, args)

    def set_value(ob, key, value):
        return invoke(intents.GN_VALUE, target=resources.current_ref(ob, "object"),
                      tree=resources.current_ref(tree, "node_tree"), identifier=key, value=value)

    def connect(source):
        return invoke(intents.GN_CONNECT, target=resources.current_ref(tree, "node_tree"),
                      source=source, destination=dst, shared=True)

    def reject(source):
        before = tree_snapshot(tree, scene)
        snapshots = [object_snapshot(ob, ob.data, scene) for ob in owners]
        denied = connect(source)
        expect_failure(denied, intents.GN_CONNECT, "invalid_params")
        hint = denied["gn"]["error"]
        args = {"target": before["ref"], "source": source, "destination": dst, "shared": True}
        print("GN_REJECTION " + json.dumps([intents.GN_CONNECT, args, denied], allow_nan=False), flush=True)
        assert hint["input"] in ("Columns", "Invalid") and hint["value"] in (-1, 2.5)
        assert hint["source"] == source and hint["handle"] == dst
        assert hint["expected"] == "integer" if hint["value"] == 2.5 else hint["domain"]["minimum"] == 1
        if hint["input"] == "Columns":
            observed, = denied["gn"]["rejection"]["observations"]
            assert observed["target"] == resources.current_ref(owners[-1], "object")
            assert observed["digest"] == graph.observe_object(owners[-1])["digest"]
        assert denied["failure"]["scene_changed"] is False and denied["failure"]["recovery"] == "rejected_before_write"
        assert denied["affected"] == denied["artifacts"] == denied["observations"] == []
        try:
            graph.connect(g, source, dst)
        except resources.ModelingError as exc:
            assert exc.code in ("out_of_range", "invalid_type") and exc.details["input"] in ("Columns", "Invalid")
        else:
            raise AssertionError("native graph connection accepted invalid input")
        assert_tree_equal(tree, before, scene)
        assert snapshots == [object_snapshot(ob, ob.data, scene) for ob in owners]
        assert [graph.observe_object(ob)["data"]["counts"]["vertices"] for ob in owners] == [9, 9, 9]
        assert_clean(scene)

    expect_success(connect(src), intents.GN_CONNECT)
    expect_failure(set_value(owners[-1], ctrl["identifier"], -1), intents.GN_VALUE, "out_of_range")
    result = invoke(intents.GN_PROPERTY, target=resources.current_ref(tree, "node_tree"),
                    node=grid, property=dst, choice="DISCONNECTED", shared=True)
    expect_success(result, intents.GN_PROPERTY)
    detached = graph.control_bindings(tree)[ctrl["identifier"]]
    expect_success(set_value(owners[-1], detached, -1), intents.GN_VALUE)
    reject(src)
    expect_success(set_value(owners[-1], detached, 6), intents.GN_VALUE)
    # A valid value on every current instance must not mask a bad default for the next instance.
    for kind, bad in (("NodeSocketInt", -1), ("NodeSocketFloat", 2.5)):
        invalid = interface.expose_control(g, name="Invalid", socket_type=kind, default_value=bad)
        for ob in owners:
            expect_success(set_value(ob, invalid["identifier"], 4), intents.GN_VALUE)
        reject(group_input_output(g, invalid["bpy_identifier"], scene))
    linked = expect_success(connect(src), intents.GN_CONNECT)
    counts = [obs["data"]["counts"]["vertices"] for obs in linked["observations"]]
    assert sorted(counts) == [12, 12, 18]
    return {"after_repair": counts, "invalid_instance_and_defaults_rejected": True}


def compensation_conflict_marks_needs_recovery():
    reset()
    scene = bpy.context.scene
    use_actions(RealGnActions())
    try:
        ob, mesh, obj_ref, _ = empty_object("TaintA")
        created = guard.execute_write(intents.GN_CREATE, {"target": obj_ref}, write_context(), scene=scene)
        expect_success(created, "modeling_gn_create")
        obj_ref = resources.current_ref(ob, "object", scene=scene)
        tree_ref = created["tree_ref"]
        added = guard.execute_write(
            intents.GN_ADD, {"target": tree_ref, "node_type": "GeometryNodeMeshGrid"}, write_context(), scene=scene
        )
        expect_success(added, "modeling_gn_add")
        tree_ref = added["tree_ref"]

        advance_ref = obj_ref
        real_begin = recovery.begin_scoped_transaction

        class AdvancingTransaction:
            def __init__(self, inner):
                self._inner = inner

            def record_post_write(self):
                return self._inner.record_post_write()

            def verify_commit(self, *args, **kwargs):
                return self._inner.verify_commit(*args, **kwargs)

            def compensate(self, *args, **kwargs):
                block = resources.resolve(advance_ref, scene=scene, check_revision=True).block
                block.location.x += 0.5
                revisions.commit_change(advance_ref, ["location"], scene=scene)
                return self._inner.compensate(*args, **kwargs)

            def release(self):
                return self._inner.release()

        def advancing_begin(scope, refs, *, scene=None, transaction_id=None):
            tx = real_begin(scope, refs, scene=scene, transaction_id=transaction_id)
            return AdvancingTransaction(tx)

        recovery.begin_scoped_transaction = advancing_begin
        use_actions(FailingActions(intents.GN_ADD))
        try:
            failed = guard.execute_write(
                intents.GN_ADD, {"target": tree_ref, "node_type": "ShaderNodeMath"}, write_context(), scene=scene
            )
        finally:
            recovery.begin_scoped_transaction = real_begin
        use_actions(RealGnActions())
        expect_failure(failed, "modeling_gn_add", "modeling_recovery_required")
        assert failed["failure"]["recovery"] == "needs_recovery", failed["failure"]
        assert failed["failure"]["scene_changed"] is True, failed["failure"]
        assert recovery.is_resource_tainted(obj_ref["id"], scene=scene) is True
        listed = recovery.list_recovery_states(scene=scene)
        assert listed["status"] == "needs_recovery", listed
        assert scene.get(recovery.RECOVERY_NAMESPACE) is not None

        # Blocked while tainted, including after save/reopen.
        current_tree = resources.resolve(tree_ref, scene=scene, check_revision=False).ref
        blocked = guard.execute_write(
            intents.GN_ADD, {"target": current_tree, "node_type": "ShaderNodeMath"}, write_context(), scene=scene
        )
        expect_failure(blocked, "modeling_gn_add", "modeling_recovery_required")
        assert blocked["failure"]["recovery"] == "rejected_before_write"
        assert "gn" not in blocked and not blocked["observations"] and not blocked["targets"]
        path = os.path.join(os.getcwd(), "gn_guard_taint.blend")
        bpy.ops.wm.save_as_mainfile(filepath=path)
        bpy.ops.wm.open_mainfile(filepath=path)
        resources.reset_session_cache()
        scene = bpy.context.scene
        reopened = recovery.list_recovery_states(scene=scene)
        assert reopened["status"] == "needs_recovery", reopened
        assert obj_ref["id"] in reopened["tainted"]
        reset()
        return {"needs_recovery": True, "tainted": True, "reopen_blocked": True}
    finally:
        restore_actions()


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "lifecycle_shared_and_rejections": lifecycle_shared_and_rejections,
        "partial_writes_compensate": partial_writes_compensate,
        "incremental_edits_compensate": incremental_edits_compensate,
        "guarded_reconnection": guarded_reconnection,
        "compensation_conflict_marks_needs_recovery": compensation_conflict_marks_needs_recovery,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("GN_GUARD_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("GN_GUARD " + json.dumps(snapshot, sort_keys=True), flush=True)


_ORIGINAL_LOAD_ACTIONS = guard._load_actions

if __name__ == "__main__":
    main()
