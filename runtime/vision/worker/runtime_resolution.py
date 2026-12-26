# -*- coding: utf-8 -*-
"""Single source of truth for execution source resolution (tasks 4.5/4.6).

Priority: custom vision.venv -> default OpenCV CPU (backend=opencv) ->
managed runtime target (backend=onnxruntime, verified ready pointer only).
Execution profiles are structural data only: ort-builtin/ort-plugin require a
custom venv, opencv profile requires a custom venv + opencv backend. Managed
runtimes never use a custom profile override.
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Any, Mapping

from inference.opencv_profiles import parse_opencv_profile
from inference.ort_plugins import parse_ort_plugin_profile
from inference.providers import CPU_PROVIDER, validate_provider_options
from protocol import VisionError

MANAGED_RUNTIMES = ("cpu", "cuda", "directml")
MANAGED_STATE_FILENAME = "runtime-install-state.json"
PROVIDER_DOCS = "https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md"
PROFILE_CONTROL = set(chr(i) for i in range(0, 32)) | {"\x7f"}


@dataclass(frozen=True)
class RuntimeResolution:
    source: str
    backend: str
    engine: str
    target: str | None
    device_requested: str
    device_used: str | None
    provider: str | None
    requested_providers: tuple[str, ...] = ()
    available_providers: tuple[str, ...] = ()
    shared_root: str | None = None
    managed_target: str = ""
    installation_id: str | None = None
    python: str | None = None
    directory: str | None = None
    ready: bool = True
    reason: str | None = None
    profile_kind: str | None = None
    execution_profile: Mapping[str, Any] | None = None
    verified: bool = False
    evidence_stage: str = "configured"


def _config_invalid(message: str, field: str = "executionProfile", **details: Any) -> VisionError:
    return VisionError(
        "dnn_config_invalid",
        "config",
        message,
        fix="Fix vision.dnn/backend/executionProfile before use; no fallback runtime is selected.",
        retryable=False,
        details={"field": field, **details},
    )


def _valid_text(value: Any, max_len: int) -> bool:
    return (
        isinstance(value, str)
        and bool(value.strip())
        and len(value) <= max_len
        and value == value.strip()
        and not any(ch in PROFILE_CONTROL for ch in value)
    )


def _parse_ort_builtin(profile: Mapping[str, Any]) -> dict[str, Any]:
    allowed = {"schemaVersion", "kind", "provider", "options"}
    unknown = sorted(str(key) for key in profile if key not in allowed)
    if unknown:
        raise _config_invalid(
            "executionProfile has unknown field: " + unknown[0],
            f"executionProfile.{unknown[0]}",
            reason="unknown_field",
        )
    if isinstance(profile.get("schemaVersion"), bool) or profile.get("schemaVersion") != 1:
        raise _config_invalid(
            "executionProfile.schemaVersion must be the integer 1",
            "executionProfile.schemaVersion",
            reason="schema_version",
        )
    if profile.get("kind") != "ort-builtin":
        raise _config_invalid("executionProfile.kind must be ort-builtin", "executionProfile.kind", reason="kind")
    if not _valid_text(profile.get("provider"), 128):
        raise _config_invalid(
            "ort-builtin.provider must be a non-empty string of at most 128 characters",
            "executionProfile.provider",
            reason="value",
        )
    options = validate_provider_options(profile.get("options"))
    out: dict[str, Any] = {
        "schemaVersion": 1,
        "kind": "ort-builtin",
        "provider": str(profile["provider"]),
    }
    if profile.get("options") is not None:
        out["options"] = options or {}
    return out


def _parse_profile(raw: Any, *, backend: str, venv: str, legacy_proxy: bool) -> tuple[dict[str, Any] | None, str | None]:
    if raw is None or raw == "":
        return None, None
    if not isinstance(raw, Mapping):
        raise _config_invalid("executionProfile must be a JSON object or null", reason="type")
    kind = raw.get("kind")
    if kind == "opencv":
        parsed = parse_opencv_profile(raw)
        assert parsed is not None
        if backend != "opencv":
            raise _config_invalid(
                "opencv executionProfile requires backend=opencv",
                "executionProfile.kind",
                reason="backend_mismatch",
            )
        if not venv and not legacy_proxy:
            raise _config_invalid(
                "opencv executionProfile requires a non-empty vision.venv",
                "executionProfile.kind",
                reason="requires_custom_venv",
            )
        return {
            "schemaVersion": 1,
            "kind": "opencv",
            "engine": parsed.engine,
            "backend": parsed.backend,
            "target": parsed.target,
        }, "opencv"
    if kind == "ort-plugin":
        parsed_plugin = parse_ort_plugin_profile(raw)
        if backend != "onnxruntime":
            raise _config_invalid(
                "ort-plugin executionProfile requires backend=onnxruntime",
                "executionProfile.kind",
                reason="backend_mismatch",
            )
        if not venv and not legacy_proxy:
            raise _config_invalid(
                "ort-plugin executionProfile requires a non-empty vision.venv",
                "executionProfile.kind",
                reason="requires_custom_venv",
            )
        return dict(raw), "ort-plugin"
    if kind == "ort-builtin":
        parsed_builtin = _parse_ort_builtin(raw)
        if backend != "onnxruntime":
            raise _config_invalid(
                "ort-builtin executionProfile requires backend=onnxruntime",
                "executionProfile.kind",
                reason="backend_mismatch",
            )
        if not venv and not legacy_proxy:
            raise _config_invalid(
                "ort-builtin executionProfile requires a non-empty vision.venv",
                "executionProfile.kind",
                reason="requires_custom_venv",
            )
        return parsed_builtin, "ort-builtin"
    raise _config_invalid(
        "executionProfile.kind must be ort-builtin | ort-plugin | opencv",
        "executionProfile.kind",
        reason="kind",
    )


def _shared_root_of(config: Mapping[str, Any], shared_root: str | None) -> str | None:
    if shared_root:
        return os.path.abspath(shared_root)
    raw = config.get("sharedRoot") or config.get("shared_root")
    if isinstance(raw, str) and raw.strip():
        return os.path.abspath(raw)
    models_dir = config.get("models_dir") or config.get("modelsDir")
    if isinstance(models_dir, str) and models_dir:
        parent = os.path.dirname(os.path.abspath(models_dir))
        if os.path.basename(parent) == "vision":
            return os.path.dirname(parent)
    return None


def read_managed_state(shared_root: str | None) -> tuple[dict[str, Any] | None, str | None]:
    if not shared_root:
        return None, None
    path = os.path.join(shared_root, "vision", MANAGED_STATE_FILENAME)
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None, path
    return (data if isinstance(data, dict) else None), path


def _managed_ready(config: Mapping[str, Any], shared_root: str | None, target: str) -> RuntimeResolution:
    state = config.get("managedState") if isinstance(config.get("managedState"), Mapping) else None
    state_path: str | None = None
    if state is None:
        state, state_path = read_managed_state(shared_root)
    targets = state.get("targets") if isinstance(state, Mapping) else None
    target_entry = targets.get(target) if isinstance(targets, Mapping) else None
    ready = target_entry.get("ready") if isinstance(target_entry, Mapping) else None
    if not isinstance(ready, Mapping):
        raise VisionError(
            "vision_runtime_not_ready",
            "config",
            "managed runtime target " + repr(target) + " is not verified/ready",
            fix="Install and verify the managed runtime target, or point vision.venv at a custom environment.",
            retryable=False,
            details={
                "target": target,
                "managedTarget": target,
                "statePath": state_path,
                "reason": "managed_runtime_not_ready",
                "docs": PROVIDER_DOCS,
            },
        )
    installation_id = ready.get("installationId")
    provider = ready.get("provider")
    python = ready.get("python")
    directory = ready.get("directory")
    if not _valid_text(provider, 128) or not _valid_text(installation_id, 256):
        raise VisionError(
            "vision_runtime_not_ready",
            "config",
            "managed runtime ready pointer is incomplete",
            retryable=False,
            details={
                "target": target,
                "managedTarget": target,
                "statePath": state_path,
                "reason": "managed_runtime_state_invalid",
                "docs": PROVIDER_DOCS,
            },
        )
    device = str(config.get("device") or "cpu")
    provider_name = str(provider)
    return RuntimeResolution(
        source="managed-runtime",
        backend="onnxruntime",
        engine="onnxruntime",
        target=None,
        device_requested=device,
        device_used=None,
        provider=provider_name,
        requested_providers=(provider_name,),
        shared_root=shared_root,
        managed_target=target,
        installation_id=str(installation_id),
        python=str(python) if isinstance(python, str) and python else None,
        directory=str(directory) if isinstance(directory, str) and directory else None,
        ready=True,
        profile_kind=None,
        verified=True,
        evidence_stage="configured",
    )


def validate_execution_profile_structure(
    profile: Any,
    *,
    backend: str,
    venv: str = "",
) -> tuple[dict[str, Any] | None, str | None]:
    """Validate profile shape/fields without constructing backends or importing ORT/cv2."""
    return _parse_profile(profile, backend=backend, venv=venv, legacy_proxy=True)


def probe_runtime_snapshot(
    config: Mapping[str, Any] | None,
    *,
    shared_root: str | None = None,
) -> dict[str, Any]:
    resolution = resolve_runtime(config, shared_root=shared_root)
    return runtime_projection(resolution)


def resolve_runtime(
    config: Mapping[str, Any] | None,
    *,
    shared_root: str | None = None,
    backend_probe: Any = None,
) -> RuntimeResolution:
    values = dict(config or {})
    del backend_probe
    backend = str(values.get("backend") or "opencv")
    if backend not in ("opencv", "onnxruntime"):
        raise _config_invalid("unknown vision.dnn.backend: " + backend, "backend", reason="backend")
    device = str(values.get("device") or "cpu")
    if device not in ("cpu", "auto", "gpu"):
        raise _config_invalid("unknown vision.dnn.device: " + device, "device", reason="device")
    venv = str(values.get("venv") or "")
    runtime_target = str(values.get("runtime") or "")
    if runtime_target not in ("",) + MANAGED_RUNTIMES:
        raise _config_invalid(
            "vision.dnn.runtime must be empty, cpu, cuda or directml",
            "runtime",
            reason="runtime",
        )
    legacy_proxy = (
        "venv" not in values
        and "runtime" not in values
        and "executionProfile" not in values
    )
    profile, profile_kind = _parse_profile(
        values.get("executionProfile"),
        backend=backend,
        venv=venv,
        legacy_proxy=legacy_proxy,
    )
    shared = _shared_root_of(values, shared_root)

    if venv or legacy_proxy:
        if backend == "opencv":
            if profile_kind == "opencv" and profile is not None:
                target_name = str(profile["target"])
                return RuntimeResolution(
                    source="custom",
                    backend="opencv",
                    engine="opencv.dnn",
                    target=target_name,
                    device_requested=device,
                    device_used=target_name,
                    provider=None,
                    shared_root=shared,
                    managed_target=runtime_target,
                    profile_kind="opencv",
                    execution_profile=profile,
                    ready=True,
                    evidence_stage="configured",
                )
            if device != "cpu":
                raise VisionError(
                    "dnn_device_unavailable",
                    "config",
                    "the OpenCV DNN backend is CPU-only; device=" + device + " is not available",
                    fix="Set vision.dnn.device=cpu, or install a custom venv and use an explicit opencv executionProfile / backend=onnxruntime for GPU.",
                    retryable=False,
                    details={"backend": "opencv", "device": device, "availableDevices": ["cpu"]},
                )
            return RuntimeResolution(
                source="custom",
                backend="opencv",
                engine="opencv.dnn",
                target="cpu",
                device_requested=device,
                device_used="cpu",
                provider=None,
                shared_root=shared,
                managed_target=runtime_target,
                ready=True,
                evidence_stage="configured",
            )
        provider: str | None = None
        requested: tuple[str, ...] = ()
        if profile_kind == "ort-builtin" and profile is not None:
            provider = str(profile["provider"])
            requested = (provider,)
        elif profile_kind == "ort-plugin" and profile is not None:
            provider = str(profile.get("epName") or "")
            requested = (provider,) if provider else ()
        elif device == "cpu":
            provider = CPU_PROVIDER
            requested = (CPU_PROVIDER,)
        return RuntimeResolution(
            source="custom",
            backend="onnxruntime",
            engine="onnxruntime",
            target=None,
            device_requested=device,
            device_used=None,
            provider=provider,
            requested_providers=requested,
            shared_root=shared,
            managed_target=runtime_target,
            profile_kind=profile_kind,
            execution_profile=profile,
            ready=True,
            evidence_stage="configured",
        )

    if backend == "opencv":
        if profile is not None:
            raise _config_invalid(
                "opencv executionProfile requires a non-empty vision.venv",
                "executionProfile.kind",
                reason="requires_custom_venv",
            )
        if device != "cpu":
            raise VisionError(
                "dnn_device_unavailable",
                "config",
                "the default OpenCV DNN backend is CPU-only; device=" + device + " is not available",
                fix="Set vision.dnn.device=cpu, or use a custom venv with an explicit opencv executionProfile.",
                retryable=False,
                details={"backend": "opencv", "device": device, "availableDevices": ["cpu"]},
            )
        return RuntimeResolution(
            source="default-opencv",
            backend="opencv",
            engine="opencv.dnn",
            target="cpu",
            device_requested=device,
            device_used="cpu",
            provider=None,
            shared_root=shared,
            managed_target=runtime_target,
            ready=True,
            evidence_stage="configured",
        )

    if profile is not None:
        raise _config_invalid(
            "managed runtime cannot be overridden by a custom executionProfile",
            "executionProfile.kind",
            reason="managed_profile_override",
        )
    if not runtime_target:
        raise VisionError(
            "dnn_backend_unavailable",
            "config",
            "backend=onnxruntime without vision.venv requires a verified managed runtime target",
            fix="Select vision.dnn.runtime (cpu/cuda/directml) and install/verify it, or point vision.venv at a custom venv with onnxruntime.",
            retryable=False,
            details={"backend": "onnxruntime", "device": device, "reason": "managed_runtime_not_selected", "docs": PROVIDER_DOCS},
        )
    return _managed_ready(values, shared, runtime_target)


def runtime_projection(resolution: RuntimeResolution, *, available_providers: tuple[str, ...] | list[str] = ()) -> dict[str, Any]:
    available = [str(item) for item in available_providers]
    requested = list(resolution.requested_providers)
    return {
        "source": resolution.source,
        "backend": resolution.backend,
        "engine": resolution.engine,
        "target": resolution.target,
        "device": {"requested": resolution.device_requested, "used": resolution.device_used},
        "provider": None,
        "requestedProviders": requested,
        "availableProviders": available,
        "evidenceStage": "advertised" if available else "configured",
        "verified": False,
        "ready": resolution.ready,
        "reason": resolution.reason,
        "managedTarget": resolution.managed_target or None,
        "profileKind": resolution.profile_kind,
        "installationId": resolution.installation_id,
        "managed": (
            {
                "target": resolution.managed_target,
                "installationId": resolution.installation_id,
                "python": resolution.python,
                "directory": resolution.directory,
                "provider": resolution.provider,
            }
            if resolution.source == "managed-runtime"
            else None
        ),
    }


def ensure_execution_receipt_shape(receipt: Mapping[str, Any]) -> dict[str, Any]:
    keys = ("backend", "engine", "target", "device", "provider", "dtype")
    if set(receipt) != set(keys):
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "execution receipt must contain exactly six keys",
            retryable=False,
            details={"reason": "invalid_execution_receipt"},
        )
    return {key: receipt[key] for key in keys}
