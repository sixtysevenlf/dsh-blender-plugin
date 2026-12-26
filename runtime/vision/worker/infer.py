# -*- coding: utf-8 -*-
"""Generic task-inference pipeline for the private vision worker.

Flow: resolve model manifest -> validate adapter + parameters -> preprocess ->
named runner forward -> raw output budget/metadata checks -> adapter decode ->
bounded JSON envelope with execution/verification/receipt. Task math lives only
in registered adapters; this module never decodes task-specific results and
never returns raw tensors.
"""
from __future__ import annotations

import json
import os
import time
from typing import Any, Mapping

from inference.base import (
    MAX_OUTPUT_BYTES,
    MAX_OUTPUT_ELEMENTS,
    check_output_budget,
    validate_named_inputs,
    validate_named_outputs,
)
import common
import models as model_catalog
from inference.cache import (
    cache_for_context,
    runtime_identity_for_context,
)
from model_adapters import base as adapter_base
from model_adapters import registry as adapter_registry
from protocol import VisionError

_ALLOWED_ARGS = frozenset({"model", "path", "options"})


def _failed(message: str, details: dict[str, Any] | None = None) -> VisionError:
    return VisionError(
        "vision_worker_failed",
        "vision",
        message,
        retryable=False,
        details=details,
    )


def _revision(value: Any) -> int:
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return 0


def _load_catalog(ctx: Mapping[str, Any]):
    injected = ctx.get("catalog")
    if injected is not None:
        return injected
    models_dir = str(ctx.get("models_dir") or "")
    return model_catalog.load_catalog(models_dir)


def _select_runner(ctx: Mapping[str, Any]):
    injected = ctx.get("runner")
    if injected is not None:
        return injected
    inference = ctx.get("inference")
    ensure = getattr(inference, "ensure", None)
    if callable(ensure):
        try:
            runner = ensure()
        except VisionError:
            raise
        except Exception as exc:  # noqa: BLE001 - backend selection failures are structured
            raise _failed(
                "vision inference backend failed to initialize",
                {"reason": "runner_unavailable", "exceptionType": exc.__class__.__name__},
            ) from exc
        if runner is not None:
            return runner
    raise VisionError(
        "vision_unavailable",
        "vision",
        "worker inference runner is not available",
        retryable=False,
        details={"reason": "runner_unavailable"},
    )


def _request_image(args: Mapping[str, Any]) -> dict[str, Any]:
    raw_path = args.get("path") if "path" in args else None
    if raw_path is None:
        return {
            "path": None,
            "image": None,
            "alpha": None,
            "width": None,
            "height": None,
            "bitDepth": None,
        }
    normalized = common.require_file(raw_path, "path")
    image = common.read_image(normalized)
    bgr, alpha, bit_depth = common.split_bgra(image)
    height, width = int(bgr.shape[0]), int(bgr.shape[1])
    return {
        "path": normalized,
        "image": bgr,
        "alpha": alpha,
        "width": width,
        "height": height,
        "bitDepth": bit_depth,
    }


def _call_adapter(label: str, call, *, adapter_id: str, task: str):
    try:
        return call()
    except VisionError:
        raise
    except Exception as exc:  # noqa: BLE001 - adapter bugs become structured failures
        raise _failed(
            "adapter " + label + " failed: " + (str(exc) or exc.__class__.__name__)[:220],
            {
                "reason": "adapter_" + label + "_failed",
                "adapter": adapter_id,
                "task": task,
                "exceptionType": exc.__class__.__name__,
            },
        ) from exc


def _validate_artifacts(value: Any, *, home: str, task: str, adapter_id: str) -> None:
    if isinstance(value, Mapping):
        if "path" in value and (
            "sha256" in value or "mediaType" in value or "truncated" in value
        ):
            path = value.get("path")
            if not isinstance(path, str) or not path.strip():
                raise _failed(
                    "decoded artifact path is not a valid path string",
                    {
                        "reason": "artifact_path_escape",
                        "task": task,
                        "adapter": adapter_id,
                    },
                )
            value_home = str(home or "").strip()
            if not value_home:
                raise _failed(
                    "decoded artifact requires a vision home",
                    {
                        "reason": "artifact_path_escape",
                        "task": task,
                        "adapter": adapter_id,
                    },
                )
            root = os.path.realpath(os.path.join(value_home, "vision", "artifacts"))
            resolved = os.path.realpath(path)
            if resolved != root and not resolved.startswith(root + os.sep):
                raise _failed(
                    "decoded artifact path escapes the allowed directory",
                    {
                        "reason": "artifact_path_escape",
                        "task": task,
                        "adapter": adapter_id,
                        "path": path,
                    },
                )
        for item in value.values():
            _validate_artifacts(item, home=home, task=task, adapter_id=adapter_id)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _validate_artifacts(item, home=home, task=task, adapter_id=adapter_id)


def _validate_receipt(receipt: Any, *, task: str, adapter_id: str) -> dict[str, Any]:
    if isinstance(receipt, Mapping):
        raw = dict(receipt)
    else:
        as_dict = getattr(receipt, "as_dict", None)
        raw = dict(as_dict()) if callable(as_dict) else None
    if raw is None or set(raw) != set(adapter_base.EXECUTION_KEYS):
        raise _failed(
            "runner returned an invalid execution receipt",
            {
                "reason": "invalid_execution_receipt",
                "task": task,
                "adapter": adapter_id,
            },
        )
    try:
        return adapter_base.execution_block(
            backend=raw["backend"],
            engine=raw["engine"],
            target=raw["target"],
            device=raw["device"],
            provider=raw["provider"],
            dtype=raw["dtype"],
        )
    except VisionError as exc:
        raise _failed(
            "runner execution receipt failed validation: " + exc.message,
            {
                "reason": "invalid_execution_receipt",
                "task": task,
                "adapter": adapter_id,
                "cause": exc.code,
            },
        ) from exc


def run(args: Any, ctx: Mapping[str, Any]) -> dict[str, Any]:
    """Worker op entry point for ``infer``."""
    started = time.perf_counter()
    if not isinstance(args, Mapping):
        raise VisionError("vision_input_invalid", "input", "args must be a JSON object")
    unknown = sorted(str(key) for key in args if key not in _ALLOWED_ARGS)
    if unknown:
        raise adapter_base.input_invalid(
            "args has unknown field(s): " + ", ".join(unknown),
            {"field": "args", "unknown": unknown},
        )
    context = ctx if isinstance(ctx, Mapping) else {}
    config = context.get("config") if isinstance(context.get("config"), Mapping) else {}
    revision = _revision(config.get("revision"))

    raw_model = args.get("model")
    if raw_model is None:
        model_value = config.get("model")
    elif isinstance(raw_model, str):
        model_value = raw_model
    else:
        raise adapter_base.input_invalid(
            "model must be a string id", {"field": "model", "value": raw_model}
        )
    if not isinstance(model_value, str) or not model_value.strip():
        raise adapter_base.input_invalid("model is required", {"field": "model"})
    model_id = model_value.strip()

    catalog = _load_catalog(context)
    try:
        descriptor = catalog.get_descriptor(model_id)
    except VisionError:
        raise
    except Exception as exc:  # noqa: BLE001 - catalog adapters must stay structured
        raise _failed(
            "cannot resolve model descriptor",
            {"reason": "model_resolution_failed", "exceptionType": exc.__class__.__name__},
        ) from exc

    registry = context.get("registry") or adapter_registry.default_registry()
    spec, manifest_params = registry.resolve_manifest(descriptor)
    raw_options = args.get("options")
    request_options = registry.resolve_request(spec, raw_options)
    options = dict(manifest_params)
    options.update(request_options)

    request = _request_image(args)
    request["options"] = dict(options)
    prepared = _call_adapter(
        "preprocess",
        lambda: spec.preprocess(descriptor, request),
        adapter_id=spec.id,
        task=descriptor.task,
    )
    if not isinstance(prepared, (tuple, list)) or len(prepared) != 2:
        raise _failed(
            "adapter preprocess must return (inputs, context)",
            {"reason": "invalid_preprocess_result", "adapter": spec.id, "task": descriptor.task},
        )
    inputs, preprocess_context = prepared
    if not isinstance(inputs, Mapping):
        raise _failed(
            "adapter preprocess inputs must be a mapping",
            {"reason": "invalid_preprocess_result", "adapter": spec.id, "task": descriptor.task},
        )
    inputs = dict(inputs)
    if preprocess_context is None:
        preprocess_context = {}
    if not isinstance(preprocess_context, Mapping):
        raise _failed(
            "adapter preprocess context must be a mapping",
            {"reason": "invalid_preprocess_result", "adapter": spec.id, "task": descriptor.task},
        )

    runner = _select_runner(context)
    requested_outputs = [contract.name for contract in descriptor.outputs]
    cache = cache_for_context(context)
    identity = runtime_identity_for_context(context, runner)
    try:
        cache_key = cache.fingerprint_descriptor(descriptor, identity)
    except OSError as exc:
        raise _failed(
            "manifest or referenced model file became unreadable while refreshing the cache key",
            {"reason": "cache_fingerprint_failed", "adapter": spec.id, "task": descriptor.task, "exceptionType": exc.__class__.__name__},
        ) from exc
    try:
        lease = cache.acquire(
            cache_key,
            lambda: runner.load(descriptor),
            close_fn=runner.close,
            group="infer:" + descriptor.id,
        )
    except VisionError:
        raise
    except Exception as exc:  # noqa: BLE001 - runner contract failures are structured
        raise _failed(
            "runner failed to load the model: " + (str(exc) or exc.__class__.__name__)[:220],
            {"reason": "runner_load_failed", "adapter": spec.id, "task": descriptor.task, "exceptionType": exc.__class__.__name__},
        ) from exc
    loaded = lease.loaded
    if loaded is None or not hasattr(loaded, "inputs") or not hasattr(loaded, "outputs"):
        lease.release()
        raise _failed(
            "runner load returned an invalid model handle",
            {"reason": "invalid_loaded_model", "adapter": spec.id, "task": descriptor.task},
        )
    try:
        validate_named_inputs(loaded, inputs, requested_outputs)
        try:
            inferred = runner.infer(loaded, inputs, requested_outputs)
        except VisionError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise _failed(
                "runner inference failed: " + (str(exc) or exc.__class__.__name__)[:220],
                {"reason": "runner_infer_failed", "adapter": spec.id, "task": descriptor.task, "exceptionType": exc.__class__.__name__},
            ) from exc
        if not isinstance(inferred, (tuple, list)) or len(inferred) != 2:
            raise _failed(
                "runner infer must return (outputs, receipt)",
                {"reason": "invalid_runner_result", "adapter": spec.id, "task": descriptor.task},
            )
        raw_outputs, receipt = inferred
        if not isinstance(raw_outputs, Mapping):
            raise _failed(
                "runner outputs must be a mapping",
                {"reason": "invalid_runner_result", "adapter": spec.id, "task": descriptor.task},
            )
        raw_outputs = dict(raw_outputs)
        budget = check_output_budget(raw_outputs, task=descriptor.task)
        validate_named_outputs(loaded, raw_outputs, requested_outputs)
        execution = _validate_receipt(receipt, task=descriptor.task, adapter_id=spec.id)
    finally:
        lease.release()

    role_outputs: dict[str, Any] = {}
    for contract in descriptor.outputs:
        if contract.name not in raw_outputs:
            continue
        if contract.role in role_outputs:
            raise adapter_base.unconfigured(
                "manifest declares duplicate output role " + repr(contract.role),
                {
                    "field": "io.outputs",
                    "role": contract.role,
                    "adapter": {"id": spec.id, "version": spec.version},
                },
            )
        role_outputs[contract.role] = raw_outputs[contract.name]

    decode_context = dict(preprocess_context)
    decode_context["home"] = str(context.get("home") or "")
    decoded = _call_adapter(
        "decode",
        lambda: spec.decode(descriptor, role_outputs, decode_context, options),
        adapter_id=spec.id,
        task=descriptor.task,
    )
    if not isinstance(decoded, Mapping):
        raise _failed(
            "adapter decode must return a JSON object",
            {"reason": "invalid_decoded_result", "adapter": spec.id, "task": descriptor.task},
        )
    decoded = dict(decoded)
    try:
        json.dumps(decoded, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise _failed(
            "adapter decode result is not finite JSON",
            {
                "reason": "decoded_result_not_json",
                "adapter": spec.id,
                "task": descriptor.task,
                "exceptionType": exc.__class__.__name__,
            },
        ) from exc
    _validate_artifacts(
        decoded,
        home=str(context.get("home") or ""),
        task=descriptor.task,
        adapter_id=spec.id,
    )

    elapsed_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
    scope = (
        "execution only: backend="
        + str(execution["backend"])
        + "; engine="
        + str(execution["engine"])
        + "; target="
        + str(execution["target"])
        + "; device="
        + str(execution["device"])
        + "; provider="
        + str(execution["provider"])
        + "; dtype="
        + str(execution["dtype"])
        + "; no verified evidence binding for model "
        + descriptor.id
        + " in this environment"
    )
    envelope = {
        "task": descriptor.task,
        "model": {
            "id": descriptor.id,
            "version": descriptor.version,
            "format": descriptor.format,
            "adapter": {"id": spec.id, "version": spec.version},
        },
        "result": decoded,
        "execution": execution,
        "verification": {"level": "unverified", "scope": scope},
        "warnings": [],
        "receipt": {
            "revision": revision,
            "elapsedMs": elapsed_ms,
            "rawOutput": budget,
            "limits": {
                "rawElements": MAX_OUTPUT_ELEMENTS,
                "rawBytes": MAX_OUTPUT_BYTES,
            },
        },
    }
    try:
        json.dumps(envelope, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise _failed(
            "inference envelope is not finite JSON",
            {"reason": "envelope_not_json", "adapter": spec.id, "task": descriptor.task, "exceptionType": exc.__class__.__name__},
        ) from exc
    return envelope
