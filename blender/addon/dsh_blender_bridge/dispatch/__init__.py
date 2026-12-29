"""6.4/7.1: one dispatch path for every add-on command (no bpy at import time).

Validation consumes the generated declaration's schema only. Nothing here
inspects a handler signature: the declaration already says what is required,
which type a parameter has and which bounds/enums apply.
"""

from __future__ import annotations

import time

from .. import log_setup
from ..failure import failure
from ..generated.commands import WIRE_SPECS, command_requires_network
from ..commands.registry import resolve_handler
from ..protocol.commands import begin_agent_command, end_agent_command
from ..config import online_access_enabled, online_access_error
from ..protocol import ai_paused, is_pause_safe_command


def _type_names(kind):
    if isinstance(kind, (list, tuple)):
        return "/".join(str(item) for item in kind)
    return str(kind)


def _matches(value, kind):
    if kind in (None, "any"):
        return True
    if isinstance(kind, (list, tuple)):
        return any(_matches(value, item) for item in kind)
    if kind == "bool":
        return isinstance(value, bool)
    if kind == "int":
        return isinstance(value, int) and not isinstance(value, bool)
    if kind == "float":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if kind == "str":
        return isinstance(value, str)
    if kind == "object":
        return isinstance(value, dict)
    # An unknown declaration type must not invent a constraint.
    return True


def validate(command, spec):
    """Validate params against the generated schema; return a Failure or None."""
    params = command.get("params", {})
    if params is None:
        params = {}
    if not isinstance(params, dict):
        return failure("invalid_params", "params must be an object", stage="bpy",
                       fix="send params as a JSON object")
    unknown = sorted(set(params) - set(spec.params))
    if unknown:
        return failure("invalid_params", "unknown parameter(s): %s" % ", ".join(unknown),
                       stage="bpy", fix="remove the unknown parameter(s) and retry")
    schema = getattr(spec, "schema", {}) or {}
    for name in spec.params:
        rule = schema.get(name)
        if not isinstance(rule, dict):
            # The declaration owns the parameter list; a missing rule is a stale
            # declaration caught by the generator, never guessed here.
            continue
        if name not in params:
            if rule.get("required"):
                return failure("invalid_params", "missing required parameter: %s" % name,
                               stage="bpy", fix="add %s to params and retry" % name)
            continue
        value = params[name]
        kind = rule.get("type")
        if not _matches(value, kind):
            expected = _type_names(kind)
            return failure("invalid_params", "%s must be %s" % (name, expected),
                           stage="bpy", fix="send %s as %s" % (name, expected))
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if "minimum" in rule and value < rule["minimum"]:
                return failure("invalid_params", "%s must be >= %s" % (name, rule["minimum"]),
                               stage="bpy",
                               fix="raise %s to at least %s" % (name, rule["minimum"]))
            if "maximum" in rule and value > rule["maximum"]:
                return failure("invalid_params", "%s must be <= %s" % (name, rule["maximum"]),
                               stage="bpy",
                               fix="lower %s to at most %s" % (name, rule["maximum"]))
        if rule.get("enum") and value not in rule["enum"]:
            return failure(
                "invalid_params",
                "%s must be one of %s" % (name, ", ".join(map(str, rule["enum"]))),
                stage="bpy",
                fix="send a supported %s value" % name,
            )
    return None


def _traceback_for_exception(exc):
    attached = getattr(exc, "dsh_traceback", None)
    if attached:
        return log_setup.format_traceback(str(attached))
    return log_setup.format_traceback(exc)


def _log_command_failed(command, exc, traceback_text, duration_ms):
    fields = {
        "command": command.get("type"),
        "stage": "bpy",
        "errorCode": "internal_error",
        "durationMs": duration_ms,
        "errorType": type(exc).__name__,
        "message": str(exc),
        "traceback": traceback_text,
    }
    request_id = command.get("requestId")
    if request_id is not None:
        fields["requestId"] = request_id
    instance_id = log_setup.get_log_state().get("instanceId")
    if instance_id:
        fields["instanceId"] = instance_id
    log_setup.log_event("error", "command_failed", **fields)


def execute(ctx, command):
    """Run one command through pause, lookup, validation, gate and handler."""
    command_type = command.get("type")
    if ai_paused() and not is_pause_safe_command(command_type):
        return failure(
            "human_paused",
            "AI 操作已暂停：请在 Blender N 面板「活动状态」里点「继续 AI 操作」",
            stage="session",
            fix="resume AI operations in the Blender N panel",
            retryable=True,
        )
    spec = WIRE_SPECS.get(command_type)
    handler = resolve_handler(ctx, command_type) if spec is not None else None
    if spec is None or handler is None:
        return failure("unknown_command", "Unknown command type: %s" % command_type,
                       stage="dispatch", fix="use a command from the generated catalog")
    invalid = validate(command, spec)
    if invalid is not None:
        return invalid
    if command_requires_network(command_type) and not online_access_enabled():
        error = online_access_error()
        return failure(
            error.get("code", "network_policy"),
            error.get("message", "network access is disabled"),
            stage="config",
            fix=error.get("fix", ""),
            retryable=True,
        )
    started = time.monotonic()
    try:
        with begin_agent_command():
            result = handler(ctx, **(command.get("params") or {}))
        return {"status": "success", "result": result}
    except Exception as exc:
        duration_ms = int(round((time.monotonic() - started) * 1000))
        traceback_text = _traceback_for_exception(exc)
        _log_command_failed(command, exc, traceback_text, duration_ms)
        return failure(
            "internal_error", str(exc),
            stage="bpy",
            fix="retry the command; if it persists, check the Blender console",
            retryable=False,
            evidence={"traceback": traceback_text},
        )
    finally:
        try:
            end_agent_command()
        except Exception as exc:
            log_setup.log_event(
                "warn", "agent_command_end_failed",
                message=str(exc),
                traceback=log_setup.format_traceback(exc),
            )


__all__ = ["execute", "failure", "validate"]
