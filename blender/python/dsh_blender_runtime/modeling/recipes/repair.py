# -*- coding: utf-8 -*-
"""Keep assembly planning and snapshot policy, protecting the actual geometry/transform writes."""

import contextvars
import functools
import json

from .. import recovery, resources, revisions
from ..immediate import common as immediate, compensation
from . import common, cuts
from .replacement import _identity

OP = "asm_repair"
_CURRENT = contextvars.ContextVar("modeling_repair", default=None)


class _Repair:
    def __init__(self, context):
        self.scene = common.require_scene()
        self.context = context
        self.originals = {}
        self.changed = {}
        self.moves = {}
        self.baked = set()
        self.failure = None
        self.index_before = immediate.index_raw(self.scene)
        self.had_recovery = recovery.RECOVERY_NAMESPACE in self.scene
        self.task_id = resources.new_resource_id()

    def scope(self, refs):
        return {"actor_id": self.context["caller"]["id"], "task_id": self.task_id,
                "resources": [ref["id"] for ref in refs]}

    def prepare(self, actions, objects):
        # A second cutter on the same target is deferred until the next rescan.
        # Validate identities across the input set before the first irreversible cut.
        cutting = any(act["method"] == "subtract" for act in actions)
        if cutting:
            for ob in objects.values():
                self.check_object(ob)
        for act in actions:
            if act["method"] == "subtract":
                target, cutter = objects.get(act["target"]), objects.get(act["cutter"])
                cuts.preflight(target, self.scene)
                if cutter is None or cutter == target:
                    raise resources.ModelingError("invalid_params", "invalid assembly cutter")
            else:
                for name in act.get("objects") or [act["target"]]:
                    ob = objects.get(name)
                    if not cutting:
                        self.check_object(ob)
                    if ob.library or any(scene != self.scene for scene in ob.users_scene):
                        raise resources.ModelingError("scope_conflict", "assembly move crosses scene scope")

    def check_object(self, ob):
        if ob is None or ob.type != "MESH" or self.scene.objects.get(ob.name) != ob or ob.mode != "OBJECT":
            raise resources.ModelingError("scope_conflict", "assembly requires a mesh in this scene")
        _identity(ob, "object", self.scene)
        _identity(ob.data, "mesh", self.scene)
        for ref in resources._read_modifier_map(ob).values():
            if resources.resolve(ref, scene=self.scene).owner != ob:
                raise resources.ModelingError("scope_conflict", "assembly modifier owner changed")
            recovery.assert_resource_observable(ref, scene=self.scene)

    def move(self, ob, delta):
        if ob not in self.moves:
            existing = _identity(ob, "object", self.scene)
            ref = existing or resources.adopt(ob, "object", scene=self.scene)
            self.originals.setdefault(ob, ref)
            self.moves[ob] = (None, ref, existing is None)
            refs = [ref, *resources._read_modifier_map(ob).values()]
            tx = recovery.begin_scoped_transaction(self.scope(refs), refs, scene=self.scene)
            self.moves[ob] = (tx, ref, existing is None)
        else:
            ref = self.changed[ob]
        ob.matrix_world.translation = ob.matrix_world.translation + delta
        self.changed[ob] = revisions.commit_change(ref, ["matrix_world"], scene=self.scene)["target"]

    def subtract(self, act, objects):
        target, cutter = objects[act["target"]], objects[act["cutter"]]
        result = cuts.cut(target, cutter=cutter)
        if not result["ok"]:
            self.failure = result
            if result["failure"]["recovery"] == "needs_recovery":
                self.baked.add(target)
            raise resources.ModelingError(result["failure"]["code"], result.get("detail", "assembly cut failed"))
        self.baked.add(target)
        self.originals.setdefault(target, result["targets"][0])
        self.changed[target] = result["affected"][0]
        return {"ok": True, "method": "subtract", "target": target.name, "cutter": cutter.name,
                "pair": act.get("pair"), "persistence": "bake", "surface": "base"}

    def finish(self, domain):
        domain.setdefault("method", OP)
        if not self.changed:
            if not domain.get("ok") or (not domain.get("dry_run") and domain.get("verdict") != "pass"):
                result = common.failure(OP, "unsupported", detail=domain.get("error") or domain.get("verdict_line"))
                result["domain"] = domain
                return result
            result = common.success(OP, domain=domain, persistence=None)
            result["committed"] = False
            return result
        if domain.get("stage") != "rechecked" or domain.get("ok") is not True or domain.get("verdict") != "pass":
            result = self.fail(RuntimeError(domain.get("verdict_line") or "repair rescan incomplete"))
            result["domain"] = domain
            return result
        observations, artifacts = [], []
        for ob, ref in self.changed.items():
            if resources.resolve(ref, scene=self.scene).block != ob:
                raise RuntimeError("assembly asset changed")
            obs, art = common.observe_ref(ref, self.scene)
            immediate.verify_observation(obs, ref)
            observations.append(obs)
            artifacts.append(art)
        immediate.verify_artifacts(artifacts, observations)
        for tx, ref, _ in self.moves.values():
            readonly = set(tx.scope["resources"]) - {ref["id"]}
            parsed = compensation.parse_post(tx.record_post_write(), writes=[ref["id"]], read_only=readonly)
            if not parsed or not tx.verify_commit(parsed[0], expected_digests=parsed[1]).get("ok"):
                raise RuntimeError("repair revision verification failed")
        result = common.success(OP, targets=self.originals.values(), affected=self.changed.values(),
                                observations=observations, artifacts=artifacts, persistence="bake", domain=domain)
        result["verdict"] = domain["verdict"]
        return result

    def rollback_moves(self):
        if not self.moves:
            return []
        pending = []
        initial_ids = resources.IdentityIndex.from_json(self.index_before).live_ids()
        adopted_ids = {ref["id"] for _, ref, adopted in self.moves.values() if adopted}
        # Checkpoint cleanup removes later creations. Never let it remove a replacement
        # mesh from a cut, or a resource registered outside this repair.
        unsafe = self.baked or set(resources._load_index(self.scene).live_ids()).difference(initial_ids, adopted_ids)
        for ob, (tx, ref, adopted) in reversed(self.moves.items()):
            try:
                if tx and (unsafe or pending):
                    pending.append(self.changed.get(ob, ref))
                    tx.release()
                    continue
                if tx:
                    state = compensation.compensate_tx(tx, OP, scene=self.scene, refs=[ref])
                    if state["failure"]["recovery"] != "compensated":
                        pending.append(self.changed.get(ob, ref))
                        continue
                if adopted:
                    cuts._undo_adoption(ob, ref, self.scene, self.index_before)
                    revisions._fence_state(self.scene)["fingerprints"].pop(ref["id"], None)
            except Exception:
                pending.append(self.changed.get(ob, ref))
        if not self.had_recovery and recovery._load_state(self.scene) == recovery._empty_state():
            resources._remove_prop(self.scene, recovery.RECOVERY_NAMESPACE)
        return pending

    def fail(self, error):
        if not self.moves and not self.baked:
            return self.failure or common.failure(OP, getattr(error, "code", "unsupported"), detail=error)
        pending = self.rollback_moves()
        if not pending and not self.baked:
            return common.failure(OP, "unsupported", detail=error, recovery="compensated")
        if self.failure and self.failure["failure"]["recovery"] == "needs_recovery":
            pending.extend(self.failure["targets"])
        for ob in self.baked:
            if ob in self.changed:
                pending.append(self.changed[ob])
            for block in (ob, ob.data):
                record = resources._read_namespace(block)
                if record:
                    pending.append(resources._ref_from_record(record))
        targets = {ref["id"]: ref for ref in pending}
        unmarked = [ref for ident, ref in targets.items() if not recovery.is_resource_tainted(ident, scene=self.scene)]
        if unmarked:
            recovery.mark_resource_needs_recovery(self.scope(unmarked), unmarked, reason=OP, scene=self.scene)
        return common.failure(OP, "modeling_recovery_required", detail=error, targets=targets.values(),
                              recovery="needs_recovery", scene_changed=True if self.baked & self.changed.keys() else "unknown")


def current():
    return _CURRENT.get()


def protected(fn):
    @functools.wraps(fn)
    def run(*args, **kwargs):
        context = common.active_context()
        if context is None:
            return fn(*args, **kwargs)
        repair = _Repair(context)
        token = _CURRENT.set(repair)
        try:
            return json.dumps(repair.finish(json.loads(fn(*args, **kwargs))), ensure_ascii=False, allow_nan=False)
        except Exception as error:
            return json.dumps(repair.fail(error))
        finally:
            _CURRENT.reset(token)
    return run
