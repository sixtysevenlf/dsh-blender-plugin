# -*- coding: utf-8 -*-
"""Controlled artifact writes for model adapters.

Artifacts are full raw outputs written below ``<home>/vision/artifacts`` only.
The file name is derived from the manifest model id and the payload SHA-256 so
request arguments can never choose a path. The raw output budget is checked
before any directory or temporary file is created.
"""
from __future__ import annotations

import hashlib
import os
import re
from typing import Any, Mapping

import numpy as np

from inference.base import MAX_OUTPUT_BYTES, MAX_OUTPUT_ELEMENTS
from protocol import VisionError

_ARTIFACT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_ARTIFACT_SUFFIX_RE = re.compile(r"^[a-z0-9]{1,16}$")


def artifact_root(home: str) -> str:
    """Return the real path of ``<home>/vision/artifacts`` without creating it."""
    value = str(home or "").strip()
    if not value:
        raise VisionError(
            "vision_unavailable",
            "vision",
            "worker has no vision home; artifacts require <home>/vision/artifacts",
            retryable=False,
            details={"reason": "artifact_home_missing"},
        )
    root = os.path.realpath(os.path.join(value, "vision", "artifacts"))
    home_real = os.path.realpath(value)
    if root != home_real and not root.startswith(home_real + os.sep):
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "artifact root escapes the vision home",
            retryable=False,
            details={"reason": "artifact_path_escape"},
        )
    return root


def _artifact_model_id(descriptor_or_id: Any) -> str:
    value = getattr(descriptor_or_id, "id", descriptor_or_id)
    if not isinstance(value, str) or _ARTIFACT_ID_RE.fullmatch(value) is None:
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "artifact model id is not a safe path component",
            retryable=False,
            details={"reason": "artifact_path_escape", "field": "modelId"},
        )
    return value


def write_artifact(
    home: str,
    descriptor_or_id: Any,
    array: Any,
    *,
    suffix: str = "f32",
    media_type: str = "application/octet-stream",
) -> dict[str, Any]:
    """Write one complete raw artifact atomically and return auditable metadata."""
    model_id = _artifact_model_id(descriptor_or_id)
    clean_suffix = str(suffix or "").lstrip(".")
    if _ARTIFACT_SUFFIX_RE.fullmatch(clean_suffix) is None:
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "artifact suffix is not a safe path component",
            retryable=False,
            details={"reason": "artifact_path_escape", "field": "suffix"},
        )
    if (
        not isinstance(media_type, str)
        or not media_type.strip()
        or len(media_type) > 128
        or any(ord(ch) < 32 for ch in media_type)
    ):
        raise VisionError(
            "vision_input_invalid",
            "input",
            "artifact mediaType must be a short non-empty string",
            retryable=False,
            details={"field": "mediaType"},
        )
    try:
        dtype = np.dtype(array.dtype)
        shape = tuple(int(dim) for dim in array.shape)
        elements = int(array.size)
    except (AttributeError, TypeError, ValueError) as exc:
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "artifact payload is not a typed array",
            retryable=False,
            details={"exceptionType": exc.__class__.__name__},
        ) from exc
    if elements < 0:
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "artifact payload has a negative size",
            retryable=False,
        )
    bytes_used = elements * int(dtype.itemsize)
    if bytes_used > MAX_OUTPUT_BYTES:
        raise VisionError(
            "vision_output_too_large",
            "vision",
            "raw artifact payload exceeds the v1 byte budget",
            retryable=False,
            details={
                "modelId": model_id,
                "elements": elements,
                "bytes": bytes_used,
                "maxElements": MAX_OUTPUT_ELEMENTS,
                "maxBytes": MAX_OUTPUT_BYTES,
                "limit": MAX_OUTPUT_BYTES,
                "dtype": str(dtype),
                "shape": list(shape),
            },
        )
    if elements > MAX_OUTPUT_ELEMENTS:
        raise VisionError(
            "vision_output_too_large",
            "vision",
            "raw artifact payload exceeds the v1 element budget",
            retryable=False,
            details={
                "modelId": model_id,
                "elements": elements,
                "bytes": bytes_used,
                "maxElements": MAX_OUTPUT_ELEMENTS,
                "maxBytes": MAX_OUTPUT_BYTES,
                "limit": MAX_OUTPUT_ELEMENTS,
                "dtype": str(dtype),
                "shape": list(shape),
            },
        )
    payload = np.ascontiguousarray(array).tobytes(order="C")
    if len(payload) != bytes_used:
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "artifact payload byte length changed while serializing",
            retryable=False,
            details={"expectedBytes": bytes_used, "actualBytes": len(payload)},
        )
    digest = hashlib.sha256(payload).hexdigest()
    root = artifact_root(home)
    os.makedirs(root, exist_ok=True)
    filename = model_id + "-" + digest[:16] + "." + clean_suffix
    target = os.path.join(root, filename)
    resolved = os.path.realpath(target)
    if resolved != root and not resolved.startswith(root + os.sep):
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "artifact target escapes the allowed directory",
            retryable=False,
            details={"reason": "artifact_path_escape"},
        )
    temp_path = os.path.join(root, "." + filename + "." + str(os.getpid()) + ".tmp")
    try:
        with open(temp_path, "wb") as handle:
            handle.write(payload)
        os.replace(temp_path, target)
    except OSError as exc:
        try:
            if os.path.exists(temp_path):
                os.remove(temp_path)
        except OSError:
            pass
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "cannot write artifact file",
            retryable=False,
            details={"exceptionType": exc.__class__.__name__},
        ) from exc
    return {
        "path": resolved,
        "mediaType": media_type,
        "bytes": bytes_used,
        "sha256": digest,
        "elements": elements,
        "dtype": str(dtype),
        "shape": list(shape),
        "truncated": False,
    }


def _cv2():
    """Import OpenCV lazily so artifact/budget helpers stay numpy-only."""
    try:
        import cv2  # noqa: PLC0415 - optional/heavy dependency
    except Exception as exc:  # pragma: no cover - depends on the venv
        raise VisionError(
            "vision_unavailable",
            "vision",
            "OpenCV (cv2) is not available in the worker interpreter: " + str(exc),
            retryable=False,
            details={"exceptionType": exc.__class__.__name__},
        ) from exc
    return cv2


def _image_contract(descriptor: Any, input_name: str | None = None):
    inputs = tuple(getattr(descriptor, "inputs", ()) or ())
    if input_name is not None:
        for contract in inputs:
            if contract.name == input_name:
                if contract.role != "image":
                    raise VisionError(
                        "vision_model_unconfigured",
                        "config",
                        "preprocess.input must name an image-role input",
                        retryable=False,
                        details={"field": "preprocess.input", "input": input_name, "role": contract.role},
                    )
                return contract
        raise VisionError(
            "vision_model_unconfigured",
            "config",
            "preprocess.input names an unknown input: " + str(input_name),
            retryable=False,
            details={"field": "preprocess.input", "input": input_name},
        )
    for contract in inputs:
        if contract.role == "image":
            return contract
    raise VisionError(
        "vision_model_unsupported",
        "config",
        "manifest has no image-role input for image preprocessing",
        retryable=False,
        details={"field": "io.inputs", "roles": [contract.role for contract in inputs]},
    )


def _contract_channels(contract: Any, layout: str) -> int | None:
    shape = tuple(contract.shape)
    index = None
    if layout == "NCHW" and len(shape) == 4:
        index = 1
    elif layout == "NHWC" and len(shape) == 4:
        index = 3
    elif layout == "CHW" and len(shape) == 3:
        index = 0
    elif layout == "HWC" and len(shape) == 3:
        index = 2
    if index is None or index >= len(shape):
        return None
    low, high = int(shape[index].min), int(shape[index].max)
    if low == high and low > 0:
        return low
    return None


def prepare_image_input(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    """Apply the declarative manifest preprocess block to a decoded BGR image."""
    cfg = dict(getattr(descriptor, "preprocess", None) or {})
    image = request.get("image") if isinstance(request, Mapping) else None
    if image is None:
        raise VisionError(
            "vision_input_invalid",
            "input",
            "image path is required for this model",
            retryable=False,
            details={"field": "path"},
        )
    if not isinstance(image, np.ndarray) or image.ndim != 3 or image.shape[2] != 3:
        raise VisionError(
            "vision_input_invalid",
            "input",
            "decoded image must be a 3-channel BGR array",
            retryable=False,
            details={"field": "path"},
        )
    cv2 = _cv2()
    input_name = cfg.get("input")
    contract = _image_contract(descriptor, input_name if isinstance(input_name, str) and input_name else None)
    resolved_name = contract.name
    layout = cfg.get("layout") or contract.layout
    dtype_name = cfg.get("dtype") or contract.dtype
    if dtype_name != "float32":
        raise VisionError(
            "vision_model_unsupported",
            "config",
            "image preprocess only supports float32 tensors, got " + str(dtype_name),
            retryable=False,
            details={"field": "preprocess.dtype", "dtype": dtype_name},
        )
    height, width = int(image.shape[0]), int(image.shape[1])
    resized = image
    pad = (0.0, 0.0)
    scale = 1.0
    letterboxed = False
    resize = cfg.get("resize")
    if isinstance(resize, Mapping):
        target_w = int(resize["width"])
        target_h = int(resize["height"])
        mode = str(resize.get("mode", "stretch"))
        if mode == "letterbox":
            letterboxed = True
            scale = min(target_w / float(width), target_h / float(height))
            new_w = max(1, int(round(width * scale)))
            new_h = max(1, int(round(height * scale)))
            scaled = cv2.resize(resized, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
            pad_value = resize.get("padValue", 114)
            canvas = np.full((target_h, target_w, 3), float(pad_value), dtype=np.uint8)
            pad_x = (target_w - new_w) // 2
            pad_y = (target_h - new_h) // 2
            canvas[pad_y : pad_y + new_h, pad_x : pad_x + new_w] = scaled
            resized = canvas
            pad = (float(pad_x), float(pad_y))
        else:
            resized = cv2.resize(resized, (target_w, target_h), interpolation=cv2.INTER_LINEAR)
        target_w, target_h = int(resize["width"]), int(resize["height"])
    else:
        target_w, target_h = width, height

    color = str(cfg.get("color", "bgr"))
    channels = _contract_channels(contract, layout)
    if color == "rgb":
        resized = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
    elif color == "gray":
        gray = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY)
        if channels == 1:
            resized = gray[:, :, None]
        else:
            resized = np.repeat(gray[:, :, None], 3, axis=2)
    elif color in ("bgr", "none"):
        pass
    else:  # pragma: no cover - manifest validation rejects unknown colors
        raise VisionError(
            "vision_model_unconfigured",
            "config",
            "unsupported preprocess.color: " + color,
            retryable=False,
            details={"field": "preprocess.color", "color": color},
        )
    data = np.asarray(resized, dtype=np.float32)
    mean = cfg.get("mean", [0.0, 0.0, 0.0])
    std = cfg.get("std", [1.0, 1.0, 1.0])
    pixel_scale = float(cfg.get("scale", 1.0 / 255.0))
    data = data * pixel_scale
    if data.shape[2] == 1:
        data = (data - float(mean[0])) / float(std[0])
    else:
        data = (data - np.asarray(mean, dtype=np.float32)) / np.asarray(std, dtype=np.float32)
    if layout == "NCHW":
        if data.shape != (target_h, target_w, data.shape[2]):
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "preprocess produced unexpected image dimensions",
                details={"shape": list(data.shape), "expectedHeight": target_h, "expectedWidth": target_w},
            )
        tensor = np.ascontiguousarray(np.transpose(data, (2, 0, 1))[None, ...], dtype=np.float32)
    elif layout == "NHWC":
        tensor = np.ascontiguousarray(data[None, ...], dtype=np.float32)
    elif layout == "CHW":
        tensor = np.ascontiguousarray(np.transpose(data, (2, 0, 1)), dtype=np.float32)
    elif layout == "HWC":
        tensor = np.ascontiguousarray(data, dtype=np.float32)
    else:
        raise VisionError(
            "vision_model_unsupported",
            "config",
            "unsupported image input layout: " + str(layout),
            retryable=False,
            details={"field": "preprocess.layout", "layout": layout},
        )
    context = {
        "width": width,
        "height": height,
        "inputWidth": target_w,
        "inputHeight": target_h,
        "layout": layout,
        "color": color,
        "inputName": resolved_name,
        "letterbox": letterboxed,
        "scale": scale if letterboxed else 1.0,
        "pad": [int(pad[0]), int(pad[1])],
    }
    return {resolved_name: tensor}, context


def load_labels_asset(assets: Any) -> tuple[str, ...] | None:
    """Read an optional labels asset (UTF-8, one class per non-empty line)."""
    if not isinstance(assets, Mapping):
        return None
    path = assets.get("labels")
    if not path:
        return None
    try:
        with open(str(path), "r", encoding="utf-8-sig") as handle:
            text = handle.read()
    except OSError as exc:
        raise VisionError(
            "vision_model_unconfigured",
            "config",
            "labels file cannot be read",
            retryable=False,
            details={
                "field": "assets.labels",
                "labelsPath": str(path),
                "exceptionType": exc.__class__.__name__,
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
            raise VisionError(
                "vision_model_unconfigured",
                "config",
                "labels file has an empty line at line " + str(index),
                retryable=False,
                details={"field": "assets.labels", "labelsPath": str(path), "line": index},
            )
    if not lines:
        raise VisionError(
            "vision_model_unconfigured",
            "config",
            "labels file is empty",
            retryable=False,
            details={"field": "assets.labels", "labelsPath": str(path)},
        )
    return tuple(lines)
