# -*- coding: utf-8 -*-
"""Dependency-derived WritePlan for modeling intents.

Plans are derived from the real declared/internal intent and current committed
dependencies, never from a model-supplied scope string. They enumerate resource
reads, writes, consumes, deletes, affected references, global state and the exact
scope required for authorization/coordination. Unclassifiable intents are marked
exclusive. Importing this module does not import bpy.
"""

import copy

from . import dependencies, intents, resources

PLAN_VERSION = 1
_RESOURCE_FIELDS = ("reads", "writes", "consumes", "deletes", "affected")
_GLOBAL_FIELDS = ("global_reads", "global_writes")
_GLOBAL_MARKERS = ("scene.active_object", "scene.selection")
_SHARED_KINDS = {"mesh_data_write": "mesh", "material_write": "material", "gn_graph_write": "node_tree"}


def _nonblank(value):
    return isinstance(value, str) and value.strip() != ""


def _unique(items):
    out = []
    for item in items:
        if item not in out:
            out.append(item)
    return out


def _resource_list(value, label):
    if not isinstance(value, list):
        raise resources.ModelingError("invalid_params", label + " must be a list of resource ids")
    for item in value:
        if not resources.is_uuid4_lowercase(item):
            raise resources.ModelingError("invalid_params", label + " contains an invalid resource id", {"id": item})
    if len(set(value)) != len(value):
        raise resources.ModelingError("invalid_params", label + " contains duplicate resource ids")
    return list(value)


def _global_list(value, label):
    if not isinstance(value, list):
        raise resources.ModelingError("invalid_params", label + " must be a list")
    for item in value:
        if not _nonblank(item):
            raise resources.ModelingError("invalid_params", label + " contains a blank global marker")
    if len(set(value)) != len(value):
        raise resources.ModelingError("invalid_params", label + " contains duplicate global markers")
    return list(value)


def _validate_intent_shape(intent):
    if not isinstance(intent, dict):
        raise resources.ModelingError("invalid_params", "intent must be an object")
    verb = intent.get("verb")
    if not _nonblank(verb):
        raise resources.ModelingError("invalid_params", "intent verb must be non-empty")
    targets = intent.get("targets", [])
    if not isinstance(targets, list):
        raise resources.ModelingError("invalid_params", "intent targets must be a list")
    normalized_targets = [resources.validate_ref(ref) for ref in targets]
    parameters = intent.get("parameters", {})
    if not isinstance(parameters, dict):
        raise resources.ModelingError("invalid_params", "intent parameters must be an object")
    effects = intent.get("effects", [])
    if not isinstance(effects, list) or not all(_nonblank(effect) for effect in effects):
        raise resources.ModelingError("invalid_params", "intent effects must be non-empty strings")
    if "custom" in effects:
        if effects != ["custom"] or intent.get("unbounded") is not True:
            raise resources.ModelingError("invalid_params", "custom intents must be unbounded")
    elif verb in _SHARED_KINDS:
        if len(normalized_targets) != 1 or normalized_targets[0]["kind"] != _SHARED_KINDS[verb] or intent.get("unbounded"):
            raise resources.ModelingError("invalid_params", "shared write requires one bounded target of the declared kind")
    persistence = intent.get("persistence")
    if persistence is not None and persistence not in intents.PERSISTENCE_VALUES:
        raise resources.ModelingError("invalid_params", "invalid intent persistence")
    result = {
        "verb": verb,
        "targets": normalized_targets,
        "parameters": dict(parameters),
        "effects": list(effects),
        "persistence": persistence,
    }
    if "unbounded" in intent:
        if not isinstance(intent["unbounded"], bool):
            raise resources.ModelingError("invalid_params", "intent unbounded flag must be boolean")
        result["unbounded"] = intent["unbounded"]
    return result


def _validate_intent_coverage(plan, intent):
    verb = intent["verb"]
    if verb != plan["verb"]:
        raise resources.ModelingError("invalid_params", "write plan verb does not match intent")
    if verb in intents.WRITE_ACTIONS:
        targets = intent["targets"]
        if not targets or targets[0]["kind"] != "object":
            raise resources.ModelingError("invalid_params", "declared action requires a target object")
        target_id = targets[0]["id"]
        if target_id not in plan["writes"] or target_id not in plan["affected"]:
            raise resources.ModelingError("invalid_params", "write plan omits the target object")
        reads = {ref["id"] for ref in targets} | set(plan["dependencies"])
        if not reads.issubset(plan["reads"]):
            raise resources.ModelingError("invalid_params", "write plan omits dependency reads")
    if verb == "global_state_write":
        effect = intent["parameters"].get("key")
        if effect not in intents.GLOBAL_STATE_EFFECTS or plan["global_writes"] != [effect]:
            raise resources.ModelingError("invalid_params", "global write does not match intent")
        if not set(_GLOBAL_MARKERS).issubset(plan["global_reads"]):
            raise resources.ModelingError("invalid_params", "global state plan omits implicit reads")


def _validate_plan_intent(plan):
    intent = _validate_intent_shape(plan.get("intent"))
    if intent.get("unbounded"):
        reads = {ref["id"] for ref in intent["targets"]}
        if not plan["unbounded"] or plan["verb"] != intent["verb"] or set(plan["reads"]) != reads:
            raise resources.ModelingError("invalid_params", "unbounded plan does not match its intent")
        return
    _validate_intent_coverage(plan, intent)
    verb = intent["verb"]
    params = intent["parameters"]
    targets = intent["targets"]
    exclusive = plan["exclusive_scope"]
    scope_res = set(plan["scope"].get("resources", [])) if plan["scope"]["kind"] == "resources" else None
    if verb == intents.BOOLEAN_ADD:
        if len(targets) != 2:
            raise resources.ModelingError("invalid_params", "boolean intent requires target and cutter refs")
        cutter_id = targets[1]["id"]
        if intents.is_consuming(verb, params):
            for field in ("consumes", "deletes", "affected"):
                if cutter_id not in plan[field]:
                    raise resources.ModelingError("invalid_params", "consuming boolean plan omits cutter from " + field)
            if not exclusive and cutter_id not in scope_res:
                raise resources.ModelingError("invalid_params", "consuming boolean plan scope omits cutter")
        else:
            for field in ("writes", "consumes", "deletes", "affected"):
                if cutter_id in plan[field]:
                    raise resources.ModelingError("invalid_params", "non-consuming boolean plan treats cutter as written")
    if verb in (intents.BEVEL_SET, intents.MODIFIER_MOVE, intents.MODIFIER_ENABLE, intents.MODIFIER_REMOVE, intents.MODIFIER_BAKE):
        if len(targets) < 2:
            raise resources.ModelingError("invalid_params", "modifier intent requires target and modifier refs")
        modifier_id = targets[1]["id"]
        if modifier_id not in plan["writes"]:
            raise resources.ModelingError("invalid_params", "modifier plan omits modifier from writes")
        if not exclusive and modifier_id not in scope_res:
            raise resources.ModelingError("invalid_params", "modifier plan scope omits modifier")
        if verb in (intents.MODIFIER_REMOVE, intents.MODIFIER_BAKE) and modifier_id not in plan["deletes"]:
            raise resources.ModelingError("invalid_params", "removal/bake plan omits modifier from deletes")
        if verb not in (intents.MODIFIER_REMOVE, intents.MODIFIER_BAKE) and modifier_id in plan["deletes"]:
            raise resources.ModelingError("invalid_params", "plan deletes modifier without removal/bake")
    if verb in _SHARED_KINDS:
        if targets[0]["id"] not in plan["writes"]:
            raise resources.ModelingError("invalid_params", "resource write plan omits its target")
        if not exclusive and targets[0]["id"] not in scope_res:
            raise resources.ModelingError("invalid_params", "resource write plan scope omits its target")
        reads = set(plan["dependencies"]) | set(plan["affected"]) | {targets[0]["id"]}
        if not reads.issubset(plan["reads"]):
            raise resources.ModelingError("invalid_params", "shared write plan omits dependency reads")
        declared_affected = _resource_list(params.get("affected_ids"), "affected_ids")
        if set(declared_affected) != set(plan["affected"]):
            raise resources.ModelingError("invalid_params", "shared write plan affected set does not match intent")
    if verb == "gn_instance_write":
        if len(targets) != 2 or any(ref["id"] not in plan["writes"] for ref in targets):
            raise resources.ModelingError("invalid_params", "instance plan omits its instance resources")
        if not exclusive and any(ref["id"] not in scope_res for ref in targets):
            raise resources.ModelingError("invalid_params", "instance plan scope omits instance resources")
    if verb == "gn_create":
        if len(targets) != 1 or targets[0]["kind"] != "object":
            raise resources.ModelingError("invalid_params", "gn_create intent requires one object target")
        target_id = targets[0]["id"]
        if plan["writes"] != [target_id] or plan["affected"] != [target_id]:
            raise resources.ModelingError("invalid_params", "gn_create plan must write and affect its target")
        if not exclusive and target_id not in scope_res:
            raise resources.ModelingError("invalid_params", "gn_create plan scope omits its target")
    if verb == "gn_attach":
        if len(targets) != 2 or targets[0]["kind"] != "object" or targets[1]["kind"] != "node_tree":
            raise resources.ModelingError("invalid_params", "gn_attach intent requires object and node_tree refs")
        object_id, tree_id = targets[0]["id"], targets[1]["id"]
        if plan["writes"] != [object_id]:
            raise resources.ModelingError("invalid_params", "gn_attach plan must write the target object")
        if set(plan["affected"]) != {object_id, tree_id}:
            raise resources.ModelingError("invalid_params", "gn_attach plan must affect the object and tree")
        if object_id not in plan["reads"] or tree_id not in plan["reads"]:
            raise resources.ModelingError("invalid_params", "gn_attach plan omits dependency reads")
        if not exclusive and (object_id not in scope_res or tree_id not in scope_res):
            raise resources.ModelingError("invalid_params", "gn_attach plan scope omits object or tree")
    if verb == "global_state_write":
        if not exclusive or plan["scope"]["kind"] != "exclusive" or not plan["global_writes"]:
            raise resources.ModelingError("invalid_params", "global state plan must be exclusive")


def validate_write_plan(plan):
    """Validate and copy a WritePlan; reject malformed, unvalidated or tampered plans."""
    if not isinstance(plan, dict):
        raise resources.ModelingError("invalid_params", "write plan must be an object")
    if plan.get("version") != PLAN_VERSION or plan.get("validated") is not True:
        raise resources.ModelingError("invalid_params", "write plan must be version 1 and validated")
    if not _nonblank(plan.get("verb")):
        raise resources.ModelingError("invalid_params", "write plan verb must be non-empty")
    for field in _RESOURCE_FIELDS:
        _resource_list(plan.get(field), field)
    for field in _GLOBAL_FIELDS:
        _global_list(plan.get(field), field)
    scope = plan.get("scope")
    if not isinstance(scope, dict) or scope.get("kind") not in ("exclusive", "resources"):
        raise resources.ModelingError("invalid_params", "write plan scope is invalid")
    exclusive = plan.get("exclusive_scope")
    if not isinstance(exclusive, bool):
        raise resources.ModelingError("invalid_params", "exclusive_scope must be boolean")
    if scope["kind"] == "exclusive":
        if exclusive is not True:
            raise resources.ModelingError("invalid_params", "exclusive scope requires exclusive_scope=true")
    else:
        if exclusive is not False:
            raise resources.ModelingError("invalid_params", "resource scope requires exclusive_scope=false")
        scope_resources = _resource_list(scope.get("resources"), "scope.resources")
        required = set(plan["writes"]) | set(plan["consumes"]) | set(plan["deletes"]) | set(plan["affected"])
        if not required.issubset(set(scope_resources)):
            raise resources.ModelingError("invalid_params", "resource scope does not cover plan sets")
    if plan["global_writes"] and exclusive is not True:
        raise resources.ModelingError("invalid_params", "global writes require exclusive scope")
    if not isinstance(plan.get("dependencies"), dict):
        raise resources.ModelingError("invalid_params", "dependencies must be an object")
    if not isinstance(plan.get("reasons"), list) or not all(_nonblank(item) for item in plan["reasons"]):
        raise resources.ModelingError("invalid_params", "reasons must be strings")
    if not isinstance(plan.get("unbounded"), bool):
        raise resources.ModelingError("invalid_params", "unbounded must be boolean")
    if plan["unbounded"]:
        if not exclusive or scope["kind"] != "exclusive":
            raise resources.ModelingError("invalid_params", "unbounded plan must be exclusive")
        if any(plan[key] for key in ("writes", "consumes", "deletes", "affected", "global_writes")):
            raise resources.ModelingError("invalid_params", "unbounded plan must not guess writes")
    _validate_plan_intent(plan)
    return copy.deepcopy(plan)


def _make_plan(
    verb, *, reads, writes, consumes, deletes, affected, scope, exclusive_scope,
    global_reads=None, global_writes=None, dependencies=None, reasons=None,
    unbounded=False, intent,
):
    return {
        "version": PLAN_VERSION,
        "validated": True,
        "verb": verb,
        "reads": list(reads),
        "writes": list(writes),
        "consumes": list(consumes),
        "deletes": list(deletes),
        "affected": list(affected),
        "scope": dict(scope),
        "exclusive_scope": bool(exclusive_scope),
        "global_reads": list(global_reads or []),
        "global_writes": list(global_writes or []),
        "dependencies": dict(dependencies or {}),
        "reasons": list(reasons or []),
        "unbounded": bool(unbounded),
        "intent": intent,
    }


def _dependency_part(ref, scene):
    if scene is None:
        return {}
    resolved = resources.resolve(ref, scene=scene, check_revision=False)
    return dependencies.dependency_vector(resolved.ref, scene=scene)


def _declared_plan(op, params, intent, scene):
    target = params["target"]
    modifier = params.get("modifier")
    cutter = params.get("cutter")
    consuming = intents.is_consuming(op, params)
    writes = [target["id"]]
    if modifier is not None:
        writes.append(modifier["id"])
    consumes = [cutter["id"]] if consuming and cutter is not None else []
    deletes = list(consumes)
    if op in (intents.MODIFIER_REMOVE, intents.MODIFIER_BAKE) and modifier is not None:
        deletes.append(modifier["id"])
    affected = [target["id"]]
    if modifier is not None:
        affected.append(modifier["id"])
    if consuming and cutter is not None:
        affected.append(cutter["id"])
    reads = [target["id"]]
    vector = {}
    for ref in (modifier, cutter):
        if ref is not None:
            reads.append(ref["id"])
    for ref in (target, modifier, cutter):
        if ref is None:
            continue
        part = _dependency_part(ref, scene)
        vector.update(part)
        reads.extend(part.keys())
    scope_resources = sorted(_unique(writes + consumes + deletes + affected))
    plan = _make_plan(
        op,
        reads=sorted(_unique(reads)),
        writes=_unique(writes),
        consumes=_unique(consumes),
        deletes=_unique(deletes),
        affected=_unique(affected),
        scope={"kind": "resources", "resources": scope_resources},
        exclusive_scope=False,
        dependencies=vector,
        intent=intent,
    )
    return validate_write_plan(plan)


def _with_affected_ids(intent, affected):
    updated = dict(intent)
    parameters = dict(intent.get("parameters") or {})
    parameters["affected_ids"] = list(affected)
    updated["parameters"] = parameters
    return updated


def implicit_global_reads(active_id, selected_ids):
    """Implicit resource reads for global active/selection/render state changes."""
    ids = []
    for value in [active_id] + list(selected_ids or []):
        if isinstance(value, str) and value and value not in ids:
            ids.append(value)
    return sorted(ids)


def _check_user_count(block, covered):
    # Blender counts direct references, including a fake user, not distinct objects.
    users = getattr(block, "users", None)
    if users is not None and users != covered + int(getattr(block, "use_fake_user", False)):
        raise resources.ModelingError("modeling_resource_missing", "not all data-block users are accounted for")


def _material_users(material, scene):
    by_data = {}
    by_tree = {}
    users = set()
    references = 0
    for ob in scene.objects:
        if ob.data is not None:
            by_data.setdefault(ob.data, []).append(ob)
        for modifier in ob.modifiers:
            if modifier.type == "NODES" and modifier.node_group is not None:
                by_tree.setdefault(modifier.node_group, []).append((ob, modifier))
        for slot in ob.material_slots:
            if slot.link == "OBJECT" and slot.material == material:
                users.add(ob)
                references += 1
    # A single data slot can affect many objects, even though the material has one user.
    for data, objects in by_data.items():
        matches = sum(item == material for item in getattr(data, "materials", ()))
        if matches:
            _check_user_count(data, len(objects))
            users.update(objects)
            references += matches
    # Count each material socket once per tree and cover every instance of that tree.
    graph_ids = set()
    for tree, instances in by_tree.items():
        matches = sum(
            socket.type == "MATERIAL" and getattr(socket, "default_value", None) == material
            for node in tree.nodes for socket in node.inputs
        )
        if not matches:
            continue
        _check_user_count(tree, len(instances))
        tree_ref = resources.current_ref(tree, "node_tree", scene=scene)
        graph_ids.add(_live_user_id(tree_ref, "node_tree", tree, scene))
        for ob, modifier in instances:
            if len(ob.users_scene) != 1 or ob.library or tree.library or material.library:
                raise resources.ModelingError("modeling_resource_missing", "material instance is not local to this scene")
            users.add(ob)
            modifier_ref = resources.current_ref(modifier, "modifier", scene=scene, owner=ob)
            graph_ids.add(_live_user_id(modifier_ref, "modifier", modifier, scene))
        references += matches
    _check_user_count(material, references)
    return users, graph_ids


def _live_user_id(ref, kind, block, scene):
    resolved = resources.resolve(ref, scene=scene)
    if resolved.ref["kind"] != kind or (block is not None and resolved.block != block):
        raise resources.ModelingError("modeling_resource_missing", "shared user identity does not match its live owner")
    return resolved.ref["id"]


def _shared_user_ids(target, block, scene):
    try:
        if target["kind"] == "node_tree":
            from .gn import graph as gn_graph

            instances = gn_graph.users_of_tree(block, scene)
            _check_user_count(block, len(instances))
            return {
                _live_user_id(user.get(kind + "_ref"), kind, user.get(kind), scene)
                for user in instances for kind in ("object", "modifier")
            }
        graph_ids = set()
        if target["kind"] == "mesh":
            users = [ob for ob in scene.objects if ob.data == block]
            _check_user_count(block, len(users))
        else:
            users, graph_ids = _material_users(block, scene)
        return graph_ids | {
            _live_user_id(resources.current_ref(ob, "object", scene=scene), "object", ob, scene)
            for ob in users
        }
    except resources.ModelingError as error:
        # A partial set cannot be authorized or checkpointed. Planning must not adopt users.
        raise resources.ModelingError(
            "scope_forbidden", "cannot verify every shared resource user",
            {"reason": "incomplete_shared_users", "resource_id": target["id"], "kind": target["kind"]},
        ) from error


def _shared_plan(intent, scene):
    target = intent["targets"][0]
    vector = _dependency_part(target, scene)
    affected = set()
    if scene is not None:
        block = resources.resolve(target, scene=scene, check_revision=False).block
        affected = _shared_user_ids(target, block, scene)
        if target["kind"] != "node_tree":
            affected.update(
                entry["id"] for entry in dependencies.dependents_of(target, scene=scene) if entry["kind"] == "object"
            )
    required = affected | {target["id"]}
    affected_list = sorted(affected)
    plan = _make_plan(
        intent["verb"],
        reads=sorted(required | set(vector)),
        writes=[target["id"]],
        consumes=[],
        deletes=[],
        affected=affected_list,
        scope={"kind": "resources", "resources": sorted(required)},
        exclusive_scope=False,
        dependencies=vector,
        intent=_with_affected_ids(intent, affected_list),
    )
    return validate_write_plan(plan)


def _gn_instance_plan(intent, scene):
    object_ref, modifier_ref = intent["targets"]
    vector = _dependency_part(object_ref, scene)
    writes = [object_ref["id"], modifier_ref["id"]]
    reads = sorted(set(writes + list(vector)))
    plan = _make_plan(
        "gn_instance_write",
        reads=reads,
        writes=writes,
        consumes=[],
        deletes=[],
        affected=list(writes),
        scope={"kind": "resources", "resources": sorted(set(writes))},
        exclusive_scope=False,
        dependencies=vector,
        intent=intent,
    )
    return validate_write_plan(plan)


def gn_instance_modifier(ob_block, tree_block):
    """Return the live NODES modifier of an object that references the given node tree."""
    target_pointer = getattr(tree_block, "as_pointer", lambda: None)()
    for modifier in getattr(ob_block, "modifiers", []) or []:
        if getattr(modifier, "type", None) != "NODES":
            continue
        node_group = getattr(modifier, "node_group", None)
        if node_group is None:
            continue
        if node_group is tree_block:
            return modifier
        pointer = getattr(node_group, "as_pointer", lambda: None)()
        if pointer is not None and pointer == target_pointer:
            return modifier
    return None


def _gn_graph_action_plan(op, params, scene):
    from .gn import graph as gn_graph

    tree_ref = params["target"]
    shared = bool(params.get("shared"))
    if scene is not None:
        resolved = resources.resolve(tree_ref, scene=scene, check_revision=False)
        tree_ref = resolved.ref
        users = gn_graph.users_of_tree(resolved.block, scene)
        if len(users) > 1 and not shared:
            raise resources.ModelingError(
                "scope_forbidden",
                "shared node tree write requires an explicit shared scope",
                {
                    "reason": "shared_scope_required",
                    "tree_id": tree_ref["id"],
                    "operation": op,
                    "users": [user.get("object_name") for user in users],
                },
            )
    parameters = {"operation": op, "shared": shared, "affected_ids": []}
    if op == intents.GN_PROPERTY:
        parameters.update({key: params[key] for key in ("node", "property", "choice")})
    intent = intents.build_internal_intent("gn_graph_write", [tree_ref], parameters=parameters)
    return _shared_plan(_validate_intent_shape(intent), scene)


def _gn_value_action_plan(params, scene):
    if scene is None:
        raise resources.ModelingError("unsupported", "gn instance write plan requires a live scene")
    target_resolved = resources.resolve(params["target"], scene=scene, check_revision=False)
    tree_resolved = resources.resolve(params["tree"], scene=scene, check_revision=False)
    modifier = gn_instance_modifier(target_resolved.block, tree_resolved.block)
    if modifier is None:
        raise resources.ModelingError(
            "modeling_resource_missing",
            "object has no modifier instance of this graph",
            {
                "reason": "missing_instance",
                "object_name": getattr(target_resolved.block, "name", ""),
                "tree_id": tree_resolved.ref["id"],
            },
        )
    modifier_ref = resources.current_ref(modifier, "modifier", scene=scene, owner=target_resolved.block)
    intent = intents.build_internal_intent(
        "gn_instance_write",
        [target_resolved.ref, modifier_ref],
        parameters={"identifier": params["identifier"], "tree_id": tree_resolved.ref["id"]},
    )
    return _gn_instance_plan(_validate_intent_shape(intent), scene)


def _gn_create_plan(intent, scene):
    object_ref = intent["targets"][0]
    vector = _dependency_part(object_ref, scene)
    plan = _make_plan(
        "gn_create",
        reads=sorted(set([object_ref["id"]] + list(vector))),
        writes=[object_ref["id"]],
        consumes=[],
        deletes=[],
        affected=[object_ref["id"]],
        scope={"kind": "resources", "resources": [object_ref["id"]]},
        exclusive_scope=False,
        dependencies=vector,
        intent=intent,
    )
    return validate_write_plan(plan)


def _gn_attach_plan(intent, scene):
    object_ref, tree_ref = intent["targets"]
    vector = {}
    for ref in (object_ref, tree_ref):
        vector.update(_dependency_part(ref, scene))
    affected = sorted({object_ref["id"], tree_ref["id"]})
    reads = sorted(set([object_ref["id"], tree_ref["id"]] + list(vector)))
    plan = _make_plan(
        "gn_attach",
        reads=reads,
        writes=[object_ref["id"]],
        consumes=[],
        deletes=[],
        affected=affected,
        scope={"kind": "resources", "resources": list(affected)},
        exclusive_scope=False,
        dependencies=vector,
        intent=intent,
    )
    return validate_write_plan(plan)


def _scene_object_id(block, scene):
    if block is None:
        return None
    try:
        return resources.current_ref(block, "object", scene=scene)["id"]
    except resources.ModelingError:
        return None


def _scene_view_layer(scene):
    context = resources._bpy().context
    if context.scene == scene and context.view_layer is not None:
        return context.view_layer
    if len(scene.view_layers) == 1:
        return scene.view_layers[0]
    raise resources.ModelingError("scope_forbidden", "cannot identify the active view layer for this scene")


def _global_plan(intent, scene):
    effect = intent["parameters"].get("key")
    if effect not in intents.GLOBAL_STATE_EFFECTS:
        raise resources.ModelingError("invalid_params", "unknown global state effect", {"effect": effect})
    writes = []
    active_id = None
    selected_ids = []
    if scene is not None:
        view_layer = _scene_view_layer(scene)
        active_id = _scene_object_id(view_layer.objects.active, scene)
        selected_ids = [
            _scene_object_id(ob, scene) for ob in view_layer.objects if ob.select_get(view_layer=view_layer)
        ]
        if effect == "scene.render_settings":
            try:
                writes.append(resources.current_ref(scene, "scene_setting", scene=scene)["id"])
            except resources.ModelingError:
                pass
    reads = implicit_global_reads(active_id, selected_ids)
    if writes and writes[0] not in reads:
        reads = sorted(set(reads + writes))
    plan = _make_plan(
        "global_state_write",
        reads=reads,
        writes=writes,
        consumes=[],
        deletes=[],
        affected=[],
        scope={"kind": "exclusive"},
        exclusive_scope=True,
        global_reads=list(_GLOBAL_MARKERS),
        global_writes=[effect],
        intent=intent,
    )
    return validate_write_plan(plan)


def _custom_plan(intent, scene):
    reads = sorted({ref["id"] for ref in intent["targets"]})
    plan = _make_plan(
        intent["verb"],
        reads=reads,
        writes=[],
        consumes=[],
        deletes=[],
        affected=[],
        scope={"kind": "exclusive"},
        exclusive_scope=True,
        reasons=["unclassified_intent"],
        unbounded=True,
        intent=intent,
    )
    return validate_write_plan(plan)


def derive_write_plan(intent_or_op, args=None, *, scene=None):
    """Derive a validated WritePlan from a declared action or an EditIntent."""
    if isinstance(intent_or_op, str):
        op = intent_or_op
        if op in intents.GN_WRITE_ACTIONS:
            params = intents.validate_gn_action_args(op, args)
            if op in intents.GN_GRAPH_ACTIONS:
                return _gn_graph_action_plan(op, params, scene)
            if op == intents.GN_VALUE:
                return _gn_value_action_plan(params, scene)
            if op == intents.GN_CREATE:
                intent = intents.build_internal_intent("gn_create", [params["target"]], parameters={"name": params.get("name")})
                return _gn_create_plan(_validate_intent_shape(intent), scene)
            intent = intents.build_internal_intent("gn_attach", [params["target"], params["tree"]])
            return _gn_attach_plan(_validate_intent_shape(intent), scene)
        if op not in intents.WRITE_ACTIONS:
            raise resources.ModelingError("invalid_params", "write plan requires a write action", {"op": op})
        if not isinstance(args, dict):
            raise resources.ModelingError("invalid_params", "action arguments must be an object")
        params = intents.validate_action_args(op, args)
        intent = intents.build_edit_intent(op, args)
        return _declared_plan(op, params, intent, scene)
    if not isinstance(intent_or_op, dict):
        raise resources.ModelingError("invalid_params", "intent must be an action name or EditIntent object")
    intent = _validate_intent_shape(intent_or_op)
    if intent.get("unbounded"):
        return _custom_plan(intent, scene)
    verb = intent["verb"]
    if verb in intents.WRITE_ACTIONS:
        raise resources.ModelingError("invalid_params", "declared actions must be planned by op name and args")
    if verb in _SHARED_KINDS:
        return _shared_plan(intent, scene)
    if verb == "gn_instance_write":
        return _gn_instance_plan(intent, scene)
    if verb == "global_state_write":
        return _global_plan(intent, scene)
    return _custom_plan(intent, scene)
