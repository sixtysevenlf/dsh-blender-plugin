# -*- coding: utf-8 -*-
"""Built-in classification.topk@1 task adapter.

Logits are treated as a single batch=1 vector according to the declared output
layout, converted with a numerically stable softmax and returned as a
deterministic score-descending top-k (ties by class id ascending). Optional
labels map by line number; unknown class ids keep ``label: null``.
"""
from __future__ import annotations

from typing import Any, Mapping

import numpy as np

from protocol import VisionError

from . import common
from .base import AdapterSpec, ParamSpec, input_invalid, unconfigured, unsupported

ADAPTER_ID = "classification.topk"
VERSION = 1
TASK = "classification"
TOP_K_MIN = 1
TOP_K_MAX = 50
DEFAULT_TOP_K = 5
DEFAULT_TOP_K_MAX = 50


def _worker_failed(message: str, details: dict[str, Any] | None = None) -> VisionError:
    return VisionError(
        "vision_worker_failed",
        "vision",
        message,
        retryable=False,
        details=details,
    )


def _manifest_limits(descriptor: Any) -> tuple[int, int]:
    raw = descriptor.params if isinstance(getattr(descriptor, "params", None), Mapping) else {}
    top_k = raw.get("topK", DEFAULT_TOP_K)
    top_k_max = raw.get("topKMax", DEFAULT_TOP_K_MAX)
    for name, value in (("topK", top_k), ("topKMax", top_k_max)):
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or value < TOP_K_MIN
            or value > TOP_K_MAX
        ):
            raise unconfigured(
                "manifest params." + name + " must be an integer in 1..50",
                {
                    "field": "params." + name,
                    "value": value,
                    "minimum": TOP_K_MIN,
                    "maximum": TOP_K_MAX,
                    "model": getattr(descriptor, "id", None),
                },
                fix="Set params.topK and params.topKMax within 1..50; values are never clamped.",
            )
    if top_k > top_k_max:
        raise unconfigured(
            "manifest params.topK must not exceed params.topKMax",
            {
                "field": "params.topK",
                "topK": top_k,
                "topKMax": top_k_max,
                "model": getattr(descriptor, "id", None),
            },
            fix="Lower params.topK or raise params.topKMax (both within 1..50).",
        )
    return int(top_k), int(top_k_max)


def _options_top_k(options: Any, *, manifest_top_k: int, manifest_max: int) -> int:
    raw = options.get("topK", manifest_top_k) if isinstance(options, Mapping) else manifest_top_k
    if isinstance(raw, bool) or not isinstance(raw, int) or raw < TOP_K_MIN or raw > TOP_K_MAX:
        raise input_invalid(
            "topK must be an integer in 1..50",
            {
                "field": "options.topK",
                "value": raw,
                "minimum": TOP_K_MIN,
                "maximum": TOP_K_MAX,
            },
        )
    if raw > manifest_max:
        raise input_invalid(
            "topK exceeds the manifest limit " + str(manifest_max),
            {
                "field": "options.topK",
                "value": raw,
                "maximum": manifest_max,
                "modelMaximum": manifest_max,
            },
        )
    return int(raw)


def preprocess(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "classification.topk@1 requires task classification",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    manifest_top_k, manifest_max = _manifest_limits(descriptor)
    options = request.get("options") if isinstance(request, Mapping) else {}
    top_k = _options_top_k(options, manifest_top_k=manifest_top_k, manifest_max=manifest_max)
    inputs, context = common.prepare_image_input(descriptor, request)
    context = dict(context)
    context["topK"] = top_k
    return inputs, context


def _load_labels(descriptor: Any) -> tuple[str, ...] | None:
    assets = getattr(descriptor, "assets", None)
    path = assets.get("labels") if isinstance(assets, Mapping) else None
    if not path:
        return None
    try:
        with open(str(path), "r", encoding="utf-8-sig") as handle:
            text = handle.read()
    except OSError as exc:
        raise unconfigured(
            "labels file cannot be read",
            {
                "field": "assets.labels",
                "labelsPath": str(path),
                "exceptionType": exc.__class__.__name__,
                "model": getattr(descriptor, "id", None),
            },
        ) from exc
    if text.endswith("\n"):
        text = text[:-1]
    lines = text.split("\n") if text else []
    for index, line in enumerate(lines, start=1):
        if line.endswith("\r"):
            line = line[:-1]
            lines[index - 1] = line
        if line == "":
            raise unconfigured(
                "labels file has an empty line at line " + str(index),
                {
                    "field": "assets.labels",
                    "labelsPath": str(path),
                    "line": index,
                    "model": getattr(descriptor, "id", None),
                },
            )
    if not lines:
        raise unconfigured(
            "labels file is empty",
            {
                "field": "assets.labels",
                "labelsPath": str(path),
                "model": getattr(descriptor, "id", None),
            },
        )
    return tuple(lines)


def _logits_vector(descriptor: Any, outputs: Any) -> np.ndarray:
    if not isinstance(outputs, Mapping) or "logits" not in outputs:
        raise _worker_failed(
            "classification adapter requires the logits output role",
            {"role": "logits", "adapter": ADAPTER_ID},
        )
    array = np.asarray(outputs["logits"])
    if not np.issubdtype(array.dtype, np.floating):
        raise unsupported(
            "classification logits must be floating point",
            {"field": "io.outputs", "dtype": str(array.dtype), "role": "logits"},
        )
    contract = None
    for item in getattr(descriptor, "outputs", ()) or ():
        if item.role == "logits":
            contract = item
            break
    if contract is None:
        raise unsupported(
            "manifest has no output contract with role logits",
            {"field": "io.outputs", "role": "logits"},
        )
    layout = contract.layout
    shape = tuple(int(dim) for dim in array.shape)
    if layout == "NC":
        if len(shape) != 2 or shape[0] != 1:
            raise unsupported(
                "classification logits must have shape (1, classes) for layout NC",
                {"field": "io.outputs", "layout": layout, "shape": list(shape), "role": "logits"},
            )
        values = array[0]
    elif layout in ("N", "1D"):
        if len(shape) != 1:
            raise unsupported(
                "classification logits must be a 1-D vector for layout " + layout,
                {"field": "io.outputs", "layout": layout, "shape": list(shape), "role": "logits"},
            )
        values = array
    elif layout == "2D":
        if len(shape) != 2 or shape[0] != 1:
            raise unsupported(
                "classification logits must have shape (1, classes) for layout 2D",
                {"field": "io.outputs", "layout": layout, "shape": list(shape), "role": "logits"},
            )
        values = array[0]
    else:
        raise unsupported(
            "unsupported classification logits layout: " + str(layout),
            {"field": "io.outputs", "layout": layout, "role": "logits"},
        )
    if values.ndim != 1 or values.size == 0:
        raise unsupported(
            "classification logits output is empty",
            {"field": "io.outputs", "role": "logits", "shape": list(shape)},
        )
    if not bool(np.all(np.isfinite(values))):
        raise _worker_failed(
            "classification logits contain non-finite values",
            {"reason": "non_finite", "role": "logits"},
        )
    return values


def _softmax(logits: np.ndarray) -> np.ndarray:
    values = np.asarray(logits, dtype=np.float64)
    maximum = float(np.max(values))
    shifted = np.exp(values - maximum)
    total = float(np.sum(shifted))
    if not np.isfinite(total) or total <= 0.0:
        raise _worker_failed(
            "classification softmax produced an invalid normalization",
            {"reason": "softmax_failed"},
        )
    result = shifted / total
    if not bool(np.all(np.isfinite(result))):
        raise _worker_failed(
            "classification softmax produced non-finite probabilities",
            {"reason": "softmax_non_finite"},
        )
    return result


def decode(
    descriptor: Any,
    outputs: Any,
    context: Any,
    options: Any,
) -> dict[str, Any]:
    del context
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "classification.topk@1 requires task classification",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    manifest_top_k, manifest_max = _manifest_limits(descriptor)
    top_k = _options_top_k(options, manifest_top_k=manifest_top_k, manifest_max=manifest_max)
    logits = _logits_vector(descriptor, outputs)
    probabilities = _softmax(logits)
    order = sorted(
        range(int(probabilities.size)),
        key=lambda index: (-float(probabilities[index]), index),
    )
    selected = order[: min(top_k, int(probabilities.size))]
    labels = _load_labels(descriptor)
    predictions = []
    for index in selected:
        label = labels[index] if labels is not None and index < len(labels) else None
        predictions.append(
            {
                "class": int(index),
                "label": label,
                "score": float(probabilities[index]),
            }
        )
    return {
        "topK": top_k,
        "count": len(predictions),
        "labelsAvailable": labels is not None,
        "predictions": predictions,
    }


ADAPTER = AdapterSpec(
    id=ADAPTER_ID,
    version=VERSION,
    task=TASK,
    input_roles=("image",),
    output_roles=("logits",),
    manifest_params={
        "topK": ParamSpec("int", default=DEFAULT_TOP_K, minimum=TOP_K_MIN, maximum=TOP_K_MAX),
        "topKMax": ParamSpec(
            "int", default=DEFAULT_TOP_K_MAX, minimum=TOP_K_MIN, maximum=TOP_K_MAX
        ),
    },
    request_options={
        "topK": ParamSpec("int", default=None, minimum=TOP_K_MIN, maximum=TOP_K_MAX),
    },
    preprocess=preprocess,
    decode=decode,
)

SPEC = ADAPTER
