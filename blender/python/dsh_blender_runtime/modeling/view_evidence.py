"""Read-only attribution of a draw to one live, revision-checked modeling object."""

from . import dependencies, recovery, resources, revisions


def _visible_mesh(scene, layer, space, graph, projection):
    """Require a single possible mesh in the frustum and an actual evaluated surface hit."""
    from mathutils import Vector

    if not space.show_object_viewport_mesh or space.region_3d.use_clip_planes:
        return None
    if any(item.is_instance for item in graph.object_instances):
        return None
    candidate = None
    for obj in layer.objects:
        if obj.type in {"LIGHT", "CAMERA", "LIGHT_PROBE", "SPEAKER", "EMPTY"}:
            continue
        if not obj.visible_get(view_layer=layer, viewport=space):
            continue
        if obj.type != "MESH" or obj.mode != "OBJECT" or obj.display_type == "BOUNDS":
            return None
        evaluated = obj.evaluated_get(graph)
        transform = projection @ evaluated.matrix_world
        corners = [transform @ Vector((*point, 1.0)) for point in evaluated.bound_box]
        if any(all(side * p[axis] > p.w for p in corners) for axis in range(3) for side in (-1, 1)):
            continue
        if candidate is not None:
            return None
        candidate = obj
        center = sum(corners, Vector((0, 0, 0, 0))) / len(corners)
    if candidate is None:
        return None
    inverse = projection.inverted()
    samples = [(0, 0)]
    if center.w > 0 and abs(center.x) < center.w and abs(center.y) < center.w:
        samples.append((center.x / center.w, center.y / center.w))
    for x, y in samples:
        a, b = (inverse @ Vector((x, y, z, 1)) for z in (-1, 1))
        near, far = a.xyz / a.w, b.xyz / b.w
        ray = far - near
        hit, _, _, _, obj, _ = scene.ray_cast(graph, near, ray.normalized(), distance=ray.length)
        if hit and obj == candidate:
            return candidate
    return None


def _committed(scene, obj):
    ref = resources.current_ref(obj, "object", scene=scene)
    mesh = resources.current_ref(obj.data, "mesh", scene=scene)
    # Neither copied ID properties nor even a matching scene index prove live ownership.
    for block, key in ((obj, ref), (obj.data, mesh)):
        if resources._session_owner(scene, key["id"], block) is not True:
            return None
        if resources.resolve(key, scene=scene).block != block:
            return None
    snapshot = dependencies.dependency_snapshot(ref, scene=scene)
    vector = snapshot["vector"]
    if snapshot["unmanaged"] or mesh["id"] not in vector:
        return None
    if not set(vector).isdisjoint(recovery.tainted_resources(scene)):
        return None
    # Do not synchronize, observe, adopt or refresh a missing baseline on a read.
    baselines = revisions._FENCE_STATES.get(revisions._scene_key(scene), {}).get("fingerprints", {})
    verified = {}
    for key, stamp in vector.items():
        if stamp["status"] != "live":
            return None
        current = resources.make_ref(key, stamp["kind"], stamp["revision"], stamp["generation"])
        resolved = resources.resolve(current, scene=scene)
        fingerprint = revisions._resource_fingerprint(resolved, scene)
        verified[key] = revisions._fingerprint_entry(current, fingerprint)
        if baselines.get(key) != verified[key]:
            return None
    return ref, verified


def draw_state(scene, layer, space, view, projection):
    """Compare before and after draw. Unknown ownership or incomplete coverage is not a capture error."""
    import bpy

    try:
        if bpy.context.scene != scene or bpy.context.view_layer != layer:
            return None
        graph = bpy.context.evaluated_depsgraph_get()
        obj = _visible_mesh(scene, layer, space, graph, projection @ view)
        if obj is None:
            return None
        committed = _committed(scene, obj)
        if committed is None:
            return None
        return (*committed, scene.frame_current, scene.frame_subframe, obj.evaluated_get(graph).matrix_world.copy())
    except Exception:
        return None
