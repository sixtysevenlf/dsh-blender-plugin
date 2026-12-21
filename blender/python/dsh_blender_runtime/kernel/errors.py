# -*- coding: utf-8 -*-
"""Stable Python failure codes and their stage/fix/retry mapping.

Source of truth: ``contracts/source/errors.json``.  The table is copied here
as literals so kernel imports never read a repository file or import bpy.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Dict


@dataclass(frozen=True)
class ErrorSpec:
    code: str
    stage: str
    http: int
    retryable: bool
    fix: str


UNKNOWN_CODE = "internal_error"

ERRORS: Dict[str, ErrorSpec] = {
    'ack_timeout': ErrorSpec('ack_timeout', 'handshake', 503, True, 'check the addon main thread and raise settings.ackTimeoutMs only if the machine is slow'),
    'addon_error': ErrorSpec('addon_error', 'addon', 500, False, 'read evidence.error and fix the addon-side failure'),
    'addon_handshake_timeout': ErrorSpec('addon_handshake_timeout', 'handshake', 503, True, 'check that Blender started, the addon is enabled and the Gateway port matches'),
    'addon_timeout': ErrorSpec('addon_timeout', 'addon', 503, True, 'check the Blender main thread; the addon may still be executing the request'),
    'addon_unreachable': ErrorSpec('addon_unreachable', 'transport', 503, True, 'open Blender with the bundled addon enabled, then retry'),
    'addon_write_failed': ErrorSpec('addon_write_failed', 'transport', 500, True, 'check the addon connection and retry'),
    'ambiguous_instance': ErrorSpec('ambiguous_instance', 'addon', 400, True, 'pass an explicit instanceId; more than one instance is connected'),
    'backend_error': ErrorSpec('backend_error', 'addon', 500, False, 'read evidence.error and fix the backend failure'),
    'backend_unreachable': ErrorSpec('backend_unreachable', 'transport', 503, True, 'start the Gateway and retry'),
    'blender_exe_missing': ErrorSpec('blender_exe_missing', 'config', 500, False, 'set BLENDER_EXE or install Blender, then restart the Gateway'),
    'body_too_large': ErrorSpec('body_too_large', 'internal', 413, False, 'send a body smaller than 4 MiB'),
    'caller_identity_required': ErrorSpec('caller_identity_required', 'session', 400, False, 'send X-DSH-Host-Id, X-DSH-Session-Id and X-DSH-Agent-Id headers'),
    'capacity': ErrorSpec('capacity', 'session', 503, True, 'stop an existing virtual-gui session or raise features.virtualGuiMax'),
    'connection_closed': ErrorSpec('connection_closed', 'transport', 503, True, 'reconnect the addon and retry'),
    'feature_disabled': ErrorSpec('feature_disabled', 'session', 503, False, 'enable the feature in the Gateway configuration and restart it'),
    'gateway_closed': ErrorSpec('gateway_closed', 'transport', 503, True, 'restart the Gateway and reconnect the addon'),
    'gateway_listen_failed': ErrorSpec('gateway_listen_failed', 'config', 500, False, 'inspect the listen error, free the port and restart the Gateway'),
    'gateway_not_configured': ErrorSpec('gateway_not_configured', 'config', 400, False, 'configure the Gateway host/port in the DSH plugin settings'),
    'gateway_unreachable': ErrorSpec('gateway_unreachable', 'transport', 503, True, 'start the Gateway or check DSH_BLENDER_GATEWAY_HOST/PORT'),
    'handshake_error': ErrorSpec('handshake_error', 'handshake', 400, False, 'fix the handshake fields named in evidence'),
    'home_unwritable': ErrorSpec('home_unwritable', 'config', 500, False, 'fix the permissions of the DSH home directory and restart the Gateway'),
    'human_action_required': ErrorSpec('human_action_required', 'session', 409, False, 'resolve the pending human edit or mark it read, then retry'),
    'human_modified': ErrorSpec('human_modified', 'session', 409, True, 'review the human edit, call mark_read, then retry'),
    'human_paused': ErrorSpec('human_paused', 'session', 409, True, 'ask the user to resume the session, then retry'),
    'instance_in_use': ErrorSpec('instance_in_use', 'addon', 409, True, 'attach the existing instance instead of reusing its id'),
    'instance_not_found': ErrorSpec('instance_not_found', 'addon', 404, False, 'call blender_session action=list and use a connected instanceId'),
    'internal_error': ErrorSpec('internal_error', 'internal', 500, False, 'retry once; if it persists, collect the Gateway log and the evidence block'),
    'invalid_field': ErrorSpec('invalid_field', 'config', 400, False, 'replace the invalid field value named in root_cause'),
    'invalid_params': ErrorSpec('invalid_params', 'config', 400, False, 'fix the request parameters named in root_cause and retry'),
    'job_execution_failed': ErrorSpec('job_execution_failed', 'queue', 500, False, 'read the job log and fix the failing job'),
    'job_exit_nonzero': ErrorSpec('job_exit_nonzero', 'queue', 500, False, 'read the job log and fix the failing command'),
    'job_spawn_failed': ErrorSpec('job_spawn_failed', 'queue', 500, False, 'check the Blender executable and the job command line'),
    'job_timeout': ErrorSpec('job_timeout', 'queue', 500, True, 'raise the job timeout or reduce the workload, then resubmit'),
    'leased': ErrorSpec('leased', 'session', 409, True, 'wait for the current lease to expire, or pass force:true to take it over'),
    'manifest_mismatch': ErrorSpec('manifest_mismatch', 'handshake', 500, False, 'reinstall the bundled addon zip so the runtime manifest matches'),
    'method_not_allowed': ErrorSpec('method_not_allowed', 'internal', 405, False, 'use the method declared for this route'),
    'missing_field': ErrorSpec('missing_field', 'config', 400, False, 'add the missing field named in root_cause'),
    'no_addon': ErrorSpec('no_addon', 'transport', 503, True, 'connect a Blender instance with the bundled addon enabled'),
    'not_found': ErrorSpec('not_found', 'internal', 404, False, 'check the request path against GET /commands and the documented routes'),
    'owner_required': ErrorSpec('owner_required', 'session', 409, False, 'claim the session with blender_session action=claim before writing'),
    'port_conflict': ErrorSpec('port_conflict', 'config', 409, False, 'stop the process holding the port or set the Gateway port explicitly'),
    'protocol_error': ErrorSpec('protocol_error', 'handshake', 400, False, 'align the host and addon protocol versions'),
    'provider_start_failed': ErrorSpec('provider_start_failed', 'spawn', 500, True, 'inspect the Gateway log and the display prerequisites, then retry'),
    'provider_unavailable': ErrorSpec('provider_unavailable', 'spawn', 503, True, 'inspect the display prerequisites and retry'),
    'py_busy': ErrorSpec('py_busy', 'session', 409, True, 'wait for the running script to finish, or pass waitMs to queue the next one'),
    'py_still_running': ErrorSpec('py_still_running', 'session', 409, True, 'wait for the previous script to finish; the lock is held until it does'),
    'queue_handler_error': ErrorSpec('queue_handler_error', 'queue', 500, False, 'read evidence.error and fix the queue handler failure'),
    'queue_unknown_job': ErrorSpec('queue_unknown_job', 'queue', 404, False, 'call blender_run action=list and use an existing job id'),
    'queue_unknown_op': ErrorSpec('queue_unknown_op', 'queue', 400, False, 'use a queue op declared by the job surface'),
    'rpc_failed': ErrorSpec('rpc_failed', 'transport', 500, False, 'read evidence.error and fix the worker-side failure'),
    'rpc_unavailable': ErrorSpec('rpc_unavailable', 'transport', 503, True, 'start the vision worker and retry'),
    'scope_conflict': ErrorSpec('scope_conflict', 'session', 409, True, 'wait for the overlapping grant to expire or ask the owner to release it'),
    'scope_forbidden': ErrorSpec('scope_forbidden', 'session', 403, False, 'request a scope the session allows; exclusive writes cannot be delegated'),
    'scope_required': ErrorSpec('scope_required', 'session', 409, False, 'request a grant that covers the write with blender_session action=grant'),
    'session_already_available': ErrorSpec('session_already_available', 'session', 409, True, 'reuse the existing session instead of starting a second one'),
    'session_ambiguity': ErrorSpec('session_ambiguity', 'session', 409, True, 'pass an explicit instanceId to select one GUI session'),
    'session_in_use': ErrorSpec('session_in_use', 'session', 409, True, 'ask the owner to detach or release this session, then retry'),
    'session_not_found': ErrorSpec('session_not_found', 'session', 404, False, 'call blender_session action=list, then action=attach with an instanceId'),
    'session_unavailable': ErrorSpec('session_unavailable', 'session', 503, True, 'call blender_session action=list, then action=attach with an instanceId'),
    'settings_failed': ErrorSpec('settings_failed', 'handshake', 500, False, 'fix the settings payload against protocol.json#settings.schema'),
    'unknown_kind': ErrorSpec('unknown_kind', 'config', 400, False, 'use one of the instance kinds declared in protocol.json'),
    'unsupported_protocol': ErrorSpec('unsupported_protocol', 'handshake', 409, False, 'install the bundled addon version that matches protocol 13'),
    'vision_busy': ErrorSpec('vision_busy', 'vision', 503, True, 'wait for in-flight vision requests to finish, then retry'),
}


def spec(code: str) -> ErrorSpec:
    """Return the spec for *code*, normalizing unknown codes to internal_error."""
    return ERRORS.get(str(code or "").strip(), ERRORS[UNKNOWN_CODE])


def stage(code: str) -> str:
    return spec(code).stage


def fix(code: str) -> str:
    return spec(code).fix


def retryable(code: str) -> bool:
    return spec(code).retryable


def http_status(code: str) -> int:
    return spec(code).http


def is_known(code: str) -> bool:
    return str(code or "").strip() in ERRORS
