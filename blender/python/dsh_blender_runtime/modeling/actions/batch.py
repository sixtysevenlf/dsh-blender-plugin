# -*- coding: utf-8 -*-
"""Controlled headless modeling batch execution on one empty factory scene.

run_batch(plan, *, caller_id, job_id, output_dir, allowed_ops) validates a closed
1..32 step plan through batch_validation, executes declared modeling actions via
the fixed kernel dispatch under host-derived trusted context, projects verified
public results through batch_results, and persists outputs through batch_io.
Importing this module does not import bpy; a real background factory startup
scene is required before any action runs.
"""

from .. import resources
from . import batch_io, batch_results, batch_validation, dispatch
from .batch_validation import SUPPORTED_OPS, BatchReject, ResolveError

__all__ = ("SUPPORTED_OPS", "run_batch")


def _environment_problem(app, data, scene):
    return batch_io.environment_problem(app, data, scene)


def _environment_error():
    return batch_io.environment_error()


def _save_mainfile(path):
    return batch_io.save_mainfile(path)


def _persist_outputs(output_dir, receipts_payload, save_func=None):
    return batch_io.persist_outputs(
        output_dir,
        receipts_payload,
        save_func=save_func if save_func is not None else _save_mainfile,
    )


def _trusted_context(op, caller_id, job_id):
    declared = dispatch.DECLARED_ACTIONS.get(op)
    if not isinstance(declared, dict):
        raise BatchReject(
            "unsupported", "modeling action is not declared", stage="plan", op=op
        )
    context = {
        "caller": {"id": caller_id, "role": "main"},
        "session": {"id": job_id, "active": True, "authorized": True},
    }
    if declared.get("effect") == "write":
        context["scope"] = {"id": job_id, "kind": "exclusive"}
    return context


def _execute_plan(steps, caller_id, job_id, state):
    receipts = []
    bindings_map = {}
    public_results = {}
    for step in steps:
        step_id = step["id"]
        op = step["op"]
        index = step["index"]
        try:
            args = batch_validation.resolve_value(step["input"], public_results)
        except ResolveError as error:
            raise BatchReject(
                "invalid_params",
                str(error),
                stage="resolve",
                step=step_id,
                step_index=index,
                op=op,
            ) from error
        batch_validation.validate_resolved_args(op, args, step_id, index)
        context = _trusted_context(op, caller_id, job_id)
        effect = (dispatch.DECLARED_ACTIONS.get(op) or {}).get("effect")
        try:
            with dispatch.bound_call(context):
                raw = dispatch.execute(op, args)
        except resources.ModelingError as error:
            code = error.code if isinstance(error.code, str) and error.code else "unsupported"
            raise BatchReject(
                code,
                error.message or "bound modeling call failed",
                stage="execute",
                step=step_id,
                step_index=index,
                op=op,
            ) from error
        except Exception as error:
            code = "modeling_recovery_required" if effect == "write" else "unsupported"
            raise BatchReject(
                code,
                str(error) or "modeling action failed",
                stage="execute",
                step=step_id,
                step_index=index,
                op=op,
            ) from error
        batch_results.verify_action_result(op, raw, step_id, index)
        step_bindings = batch_results.step_bindings(step_id, op, raw)
        observation = batch_results.last_observation(step_id, raw)
        receipts.append(
            {"id": step_id, "op": op, "bindings": step_bindings, "receipt": raw}
        )
        public_results[step_id] = batch_results.public_result(op, raw)
        if step_bindings:
            bindings_map[step_id] = step_bindings
        if observation is not None:
            state["last_observation"] = observation
        state["completed"] += 1
    return receipts, bindings_map


def run_batch(plan, *, caller_id, job_id, output_dir, allowed_ops):
    """Run one controlled batch on a dedicated empty background factory scene."""
    raw_steps = plan.get("steps") if isinstance(plan, dict) else None
    total = len(raw_steps) if isinstance(raw_steps, list) else 0
    state = {"completed": 0, "last_observation": None}
    phase = "input"
    try:
        caller, job, out_dir, allowed = batch_validation.validate_inputs(
            caller_id, job_id, output_dir, allowed_ops
        )
        phase = "plan"
        steps = batch_validation.validate_plan(plan, allowed)
        total = len(steps)
        phase = "environment"
        problem = _environment_error()
        if problem is not None:
            return batch_results.failure_receipt(
                "environment", problem[0], problem[1], total=total, completed=0
            )
        phase = "execute"
        receipts, bindings = _execute_plan(steps, caller, job, state)
        phase = "save"
        try:
            receipt = batch_results.success_receipt(
                total, state["completed"], state["last_observation"], bindings
            )
        except (TypeError, ValueError) as error:
            return batch_results.failure_receipt(
                "save",
                "batch_save_failed",
                "batch receipt is not JSON serializable: " + str(error),
                total=total,
                completed=state["completed"],
                last_observation=state["last_observation"],
            )
        save_error = _persist_outputs(out_dir, {"version": 1, "steps": receipts})
        if save_error is not None:
            return batch_results.failure_receipt(
                "save",
                save_error[0],
                save_error[1],
                total=total,
                completed=state["completed"],
                last_observation=state["last_observation"],
            )
        return receipt
    except BatchReject as reject:
        return batch_results.failure_receipt(
            reject.stage,
            reject.code,
            reject.detail,
            total=total,
            completed=state["completed"],
            last_observation=state["last_observation"],
            reject=reject,
        )
    except Exception as error:
        return batch_results.failure_receipt(
            phase,
            "unsupported",
            "batch rejected an unexpected error: " + str(error),
            total=total,
            completed=state["completed"],
            last_observation=state["last_observation"],
        )
