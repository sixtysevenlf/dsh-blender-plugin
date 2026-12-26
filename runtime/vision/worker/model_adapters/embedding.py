# -*- coding: utf-8 -*-
"""Built-in embedding.pooled_vector@1 task adapter.

A single pooled vector is validated against the declared output layout and
dimension bounds, optionally L2-normalized, and returned inline up to 4096
dimensions. Higher dimensions within the raw output budget are written as one
complete little-endian float32 ``.f32`` artifact (never truncated); ``values``
is omitted in artifact mode.
"""
from __future__ import annotations

from typing import Any, Mapping

import numpy as np

from inference.base import check_output_budget
from protocol import VisionError

from . import common
from .base import AdapterSpec, ParamSpec, input_invalid, unconfigured, unsupported

ADAPTER_ID = "embedding.pooled_vector"
VERSION = 1
TASK = "embedding"
INLINE_MAX_DIMENSION = 4096


def _failed(message: str, details: dict[str, Any] | None = None) -> VisionError:
    return VisionError(
        "vision_worker_failed",
        "vision",
        message,
        retryable=False,
        details=details,
    )


def _normalize_value(descriptor: Any, options: Any) -> bool:
    raw_params = getattr(descriptor, "params", None)
    manifest_value = (
        raw_params.get("normalizeL2", False) if isinstance(raw_params, Mapping) else False
    )
    if not isinstance(manifest_value, bool):
        raise unconfigured(
            "manifest params.normalizeL2 must be a boolean",
            {
                "field": "params.normalizeL2",
                "value": manifest_value,
                "model": getattr(descriptor, "id", None),
            },
        )
    if isinstance(options, Mapping) and "normalizeL2" in options:
        value = options["normalizeL2"]
        if not isinstance(value, bool):
            raise input_invalid(
                "normalizeL2 must be a boolean",
                {"field": "options.normalizeL2", "value": value},
            )
        return value
    return manifest_value


def preprocess(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "embedding.pooled_vector@1 requires task embedding",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    options = request.get("options") if isinstance(request, Mapping) else {}
    normalize = _normalize_value(descriptor, options)
    inputs, context = common.prepare_image_input(descriptor, request)
    context = dict(context)
    context["normalizeL2"] = normalize
    return inputs, context


def _embedding_contract(descriptor: Any):
    for contract in getattr(descriptor, "outputs", ()) or ():
        if contract.role == "embedding":
            return contract
    raise unsupported(
        "manifest has no output contract with role embedding",
        {"field": "io.outputs", "role": "embedding"},
    )


def _vector_and_dimension(descriptor: Any, outputs: Any) -> np.ndarray:
    if not isinstance(outputs, Mapping) or "embedding" not in outputs:
        raise _failed(
            "embedding adapter requires the embedding output role",
            {"role": "embedding", "adapter": ADAPTER_ID},
        )
    array = np.asarray(outputs["embedding"])
    contract = _embedding_contract(descriptor)
    if str(array.dtype) != "float32":
        raise unsupported(
            "embedding output must be float32",
            {
                "field": "io.outputs",
                "role": "embedding",
                "dtype": str(array.dtype),
                "expectedDtype": "float32",
            },
        )
    layout = contract.layout
    shape = tuple(int(dim) for dim in array.shape)
    if layout == "NC":
        if len(shape) != 2 or shape[0] != 1:
            raise unsupported(
                "embedding output must have shape (1, dimension) for layout NC",
                {"field": "io.outputs", "layout": layout, "shape": list(shape), "role": "embedding"},
            )
        vector = array[0]
        bounds = contract.shape[1]
    elif layout in ("N", "1D"):
        if len(shape) != 1:
            raise unsupported(
                "embedding output must be a 1-D vector for layout " + layout,
                {"field": "io.outputs", "layout": layout, "shape": list(shape), "role": "embedding"},
            )
        vector = array
        bounds = contract.shape[0]
    elif layout == "2D":
        if len(shape) != 2 or shape[0] != 1:
            raise unsupported(
                "embedding output must have shape (1, dimension) for layout 2D",
                {"field": "io.outputs", "layout": layout, "shape": list(shape), "role": "embedding"},
            )
        vector = array[0]
        bounds = contract.shape[1]
    elif layout == "NCHW":
        if len(shape) != 4 or shape[0] != 1 or shape[2] != 1 or shape[3] != 1:
            raise unsupported(
                "embedding output must have shape (1, dimension, 1, 1) for layout NCHW",
                {"field": "io.outputs", "layout": layout, "shape": list(shape), "role": "embedding"},
            )
        vector = array[0, :, 0, 0]
        bounds = contract.shape[1]
    elif layout == "NHWC":
        if len(shape) != 4 or shape[0] != 1 or shape[1] != 1 or shape[2] != 1:
            raise unsupported(
                "embedding output must have shape (1, 1, 1, dimension) for layout NHWC",
                {"field": "io.outputs", "layout": layout, "shape": list(shape), "role": "embedding"},
            )
        vector = array[0, 0, 0, :]
        bounds = contract.shape[3]
    else:
        raise unsupported(
            "unsupported embedding output layout: " + str(layout),
            {"field": "io.outputs", "layout": layout, "role": "embedding"},
        )
    if vector.ndim != 1 or vector.size == 0:
        raise unsupported(
            "embedding output vector is empty",
            {"field": "io.outputs", "role": "embedding", "shape": list(shape)},
        )
    dimension = int(vector.size)
    low, high = int(bounds.min), int(bounds.max)
    if dimension < low or dimension > high:
        raise unsupported(
            "embedding dimension "
            + str(dimension)
            + " is outside the declared range "
            + str(low)
            + ".."
            + str(high),
            {
                "field": "io.outputs",
                "role": "embedding",
                "dimension": dimension,
                "min": low,
                "max": high,
                "shape": list(shape),
            },
        )
    if not bool(np.all(np.isfinite(vector))):
        raise _failed(
            "embedding output contains non-finite values",
            {"reason": "non_finite", "role": "embedding", "dimension": dimension},
        )
    return vector


def decode(
    descriptor: Any,
    outputs: Any,
    context: Any,
    options: Any,
) -> dict[str, Any]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "embedding.pooled_vector@1 requires task embedding",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    normalize = _normalize_value(descriptor, options)
    vector = _vector_and_dimension(descriptor, outputs)
    dimension = int(vector.size)
    # Raw output budget is checked before normalization/artifact writing using
    # the actual dtype of the raw output tensor.
    check_output_budget({"embedding": np.asarray(outputs["embedding"])}, task=TASK)
    values = vector.astype(np.float64)
    if normalize:
        norm = float(np.linalg.norm(values))
        if not np.isfinite(norm) or norm <= 0.0:
            raise _failed(
                "cannot L2-normalize a zero or non-finite embedding vector",
                {"reason": "zero_norm", "dimension": dimension},
            )
        values = values / norm
    vector_out = np.asarray(values, dtype="<f4")
    if dimension <= INLINE_MAX_DIMENSION:
        return {
            "dimension": dimension,
            "normalized": normalize,
            "mode": "inline",
            "truncated": False,
            "values": [float(item) for item in vector_out],
        }
    home = context.get("home") if isinstance(context, Mapping) else ""
    metadata = common.write_artifact(
        str(home or ""),
        descriptor,
        vector_out,
        suffix="f32",
        media_type="application/octet-stream",
    )
    return {
        "dimension": dimension,
        "normalized": normalize,
        "mode": "artifact",
        "truncated": False,
        "artifact": metadata,
    }


ADAPTER = AdapterSpec(
    id=ADAPTER_ID,
    version=VERSION,
    task=TASK,
    input_roles=("image",),
    output_roles=("embedding",),
    manifest_params={"normalizeL2": ParamSpec("bool", default=False)},
    request_options={"normalizeL2": ParamSpec("bool", default=None)},
    preprocess=preprocess,
    decode=decode,
)

SPEC = ADAPTER
