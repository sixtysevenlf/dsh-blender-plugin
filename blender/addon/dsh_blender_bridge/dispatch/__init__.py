"""6.4: one dispatch path for every add-on command (no bpy at import time)."""

from __future__ import annotations

import inspect

from ..session.queue import failure
from ..generated.commands import WIRE_SPECS, command_requires_network
from ..commands.registry import resolve_handler
from ..protocol.commands import begin_agent_command, end_agent_command
from ..config import online_access_enabled, online_access_error
from ..protocol import ai_paused, is_pause_safe_command


def _expected_type(handler, name):
    try:
        parameter = inspect.signature(handler).parameters[name]
    except (KeyError, TypeError, ValueError):
        return None
    annotation = parameter.annotation
    if annotation in (bool, int, float, str):
        return annotation
    if parameter.default is inspect.Parameter.empty:
        return object  # required, but no type constraint
    default = parameter.default
    if isinstance(default, bool):
        return bool
    if isinstance(default, int):
        return int
    if isinstance(default, float):
        return float
    if isinstance(default, str):
        return str
    return None


def validate(command, spec, handler):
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
    for name in spec.params:
        if name not in params:
            try:
                parameter = inspect.signature(handler).parameters[name]
            except (KeyError, TypeError, ValueError):
                continue
            if parameter.default is inspect.Parameter.empty:
                return failure("invalid_params", "missing required parameter: %s" % name,
                               stage="bpy", fix="add %s to params and retry" % name)
            continue
        expected = _expected_type(handler, name)
        value = params[name]
        if expected is not None and expected is not object and not isinstance(value, expected):
            return failure("invalid_params", "%s must be %s" % (name, expected.__name__),
                           stage="bpy", fix="send %s as %s" % (name, expected.__name__))
    return None


def execute(server, command):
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
    legacy = getattr(server, "_resolve_handler", None)
    handler = (legacy(command_type) if legacy is not None else resolve_handler(server, command_type)) if spec is not None else None
    if spec is None or handler is None:
        return failure("unknown_command", "Unknown command type: %s" % command_type,
                       stage="dispatch", fix="use a command from the generated catalog")
    invalid = validate(command, spec, handler)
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
    try:
        with begin_agent_command():
            result = handler(server, **(command.get("params") or {}))
        return {"status": "success", "result": result}
    except Exception as exc:
        return failure(
            "internal_error", str(exc),
            stage="bpy",
            fix="retry the command; if it persists, check the Blender console",
            retryable=False,
        )
    finally:
        try:
            end_agent_command()
        except Exception:
            pass


__all__ = ["execute", "failure", "validate"]
