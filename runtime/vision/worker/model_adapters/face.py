# -*- coding: utf-8 -*-
"""Fixed YuNet face + 5-landmark adapter (multi-stride 8/16/32 heads)."""
from __future__ import annotations

import math
from typing import Any, Mapping

import numpy as np

from protocol import VisionError

from . import common
from .base import AdapterSpec, ParamSpec, input_invalid, unconfigured, unsupported

ADAPTER_ID = "face.yunet_landmarks"
VERSION = 1
TASK = "face_detection"
STRIDES = (8, 16, 32)
LANDMARK_ORDER = (
    "right_eye",
    "left_eye",
    "nose_tip",
    "right_mouth_corner",
    "left_mouth_corner",
)
DEFAULT_CONF = 0.6
DEFAULT_NMS = 0.3
DEFAULT_TOP_K = 5000
MAX_TOP_K = 100000

ROLES = tuple(
    [f"cls_{stride}" for stride in STRIDES]
    + [f"obj_{stride}" for stride in STRIDES]
    + [f"bbox_{stride}" for stride in STRIDES]
    + [f"kps_{stride}" for stride in STRIDES]
)
COORDINATE_SYSTEM = (
    "original image pixel coordinates, origin top-left, x right, y down; "
    "box=[x,y,width,height]; landmarks=[[x,y]] in landmarkOrder"
)


def _failed(message: str, details: dict[str, Any] | None = None) -> VisionError:
    return VisionError(
        "vision_worker_failed",
        "vision",
        message,
        retryable=False,
        details=details,
    )


def _contract_for_role(descriptor: Any, role: str) -> Any:
    for contract in getattr(descriptor, "outputs", ()) or ():
        if contract.role == role:
            return contract
    return None


def _resolve_options(options: Any) -> tuple[float, float, int]:
    raw = options if isinstance(options, Mapping) else {}
    conf = raw.get("conf", DEFAULT_CONF)
    nms = raw.get("nms", DEFAULT_NMS)
    top_k = raw.get("topK", DEFAULT_TOP_K)
    for name, value in (("conf", conf), ("nms", nms)):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise input_invalid(name + " must be a number in 0..1", {"field": name, "value": value})
        number = float(value)
        if not math.isfinite(number) or number < 0.0 or number > 1.0:
            raise input_invalid(name + " must be a number in 0..1", {"field": name, "value": value})
    if (
        isinstance(top_k, bool)
        or not isinstance(top_k, int)
        or top_k < 1
        or top_k > MAX_TOP_K
    ):
        raise input_invalid(
            "topK must be an integer in 1.." + str(MAX_TOP_K),
            {"field": "topK", "value": top_k},
        )
    return float(conf), float(nms), int(top_k)


def _validate_heads(descriptor: Any) -> None:
    missing = [role for role in ROLES if _contract_for_role(descriptor, role) is None]
    if missing:
        raise unconfigured(
            "face.yunet_landmarks@1 requires all 12 YuNet head roles",
            {
                "field": "io.outputs",
                "missing": missing,
                "roles": [item.role for item in getattr(descriptor, "outputs", ()) or ()],
            },
        )
    for role in ROLES:
        contract = _contract_for_role(descriptor, role)
        if str(contract.layout) != "3D":
            raise unsupported(
                "YuNet head " + role + " must declare layout 3D",
                {
                    "field": "io.outputs." + role + ".layout",
                    "reason": "malformed_head",
                    "role": role,
                    "layout": str(contract.layout),
                    "expected": "3D",
                },
            )


def _preprocess_config(descriptor: Any) -> tuple[str, str]:
    inputs = tuple(getattr(descriptor, "inputs", ()) or ())
    images = [item for item in inputs if item.role == "image"]
    if len(images) != 1:
        raise unsupported(
            "face.yunet_landmarks@1 requires exactly one image input",
            {
                "field": "io.inputs",
                "imageInputs": len(images),
                "roles": [item.role for item in inputs],
            },
        )
    contract = images[0]
    if str(contract.layout) != "NCHW" or str(contract.dtype) != "float32":
        raise unsupported(
            "face.yunet_landmarks@1 requires an NCHW float32 image input",
            {
                "field": "io.inputs",
                "input": contract.name,
                "layout": str(contract.layout),
                "dtype": str(contract.dtype),
            },
        )
    cfg = getattr(descriptor, "preprocess", None) or {}
    if "resize" in cfg:
        raise unconfigured(
            "YuNet adapter uses fixed pad-to-32 preprocessing without resize",
            {"field": "preprocess.resize"},
        )
    if "color" in cfg and str(cfg.get("color")) != "bgr":
        raise unconfigured(
            "YuNet adapter requires BGR preprocessing",
            {"field": "preprocess.color", "value": cfg.get("color"), "expected": "bgr"},
        )
    if "mean" in cfg:
        mean = cfg.get("mean")
        if not isinstance(mean, (list, tuple)) or len(mean) != 3 or any(float(v) != 0.0 for v in mean):
            raise unconfigured(
                "YuNet adapter requires zero mean",
                {"field": "preprocess.mean", "value": mean, "expected": [0, 0, 0]},
            )
    if "std" in cfg:
        std = cfg.get("std")
        if not isinstance(std, (list, tuple)) or len(std) != 3 or any(float(v) != 1.0 for v in std):
            raise unconfigured(
                "YuNet adapter requires unit std",
                {"field": "preprocess.std", "value": std, "expected": [1, 1, 1]},
            )
    if "scale" in cfg:
        scale = cfg.get("scale")
        if isinstance(scale, bool) or not isinstance(scale, (int, float)) or float(scale) != 1.0:
            raise unconfigured(
                "YuNet adapter requires preprocess.scale=1.0",
                {"field": "preprocess.scale", "value": scale, "expected": 1.0},
            )
    if "layout" in cfg and str(cfg.get("layout")) != "NCHW":
        raise unconfigured(
            "YuNet adapter requires NCHW preprocess layout",
            {"field": "preprocess.layout", "value": cfg.get("layout"), "expected": "NCHW"},
        )
    if "dtype" in cfg and str(cfg.get("dtype")) != "float32":
        raise unconfigured(
            "YuNet adapter requires float32 preprocess dtype",
            {"field": "preprocess.dtype", "value": cfg.get("dtype"), "expected": "float32"},
        )
    if "input" in cfg and cfg.get("input") not in (None, contract.name):
        raise unconfigured(
            "preprocess.input must name the manifest image input",
            {"field": "preprocess.input", "value": cfg.get("input"), "expected": contract.name},
        )
    return str(contract.name), str(contract.layout)


def preprocess(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "face.yunet_landmarks@1 requires task face_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    _validate_heads(descriptor)
    input_name, _layout = _preprocess_config(descriptor)
    image = request.get("image") if isinstance(request, Mapping) else None
    if not isinstance(image, np.ndarray) or image.ndim != 3 or image.shape[2] != 3:
        raise input_invalid("image path is required for face detection models", {"field": "path"})
    height, width = int(image.shape[0]), int(image.shape[1])
    if height <= 0 or width <= 0:
        raise input_invalid("image dimensions must be positive", {"field": "path"})
    pad_h = ((height + 31) // 32) * 32
    pad_w = ((width + 31) // 32) * 32
    padded = np.zeros((pad_h, pad_w, 3), dtype=np.uint8)
    padded[:height, :width] = image
    tensor = np.ascontiguousarray(
        np.transpose(padded.astype(np.float32), (2, 0, 1))[None, ...], dtype=np.float32
    )
    context = {
        "width": width,
        "height": height,
        "inputWidth": pad_w,
        "inputHeight": pad_h,
        "padWidth": pad_w,
        "padHeight": pad_h,
        "layout": "NCHW",
        "color": "bgr",
        "inputName": input_name,
        "letterbox": False,
        "scale": 1.0,
        "pad": [0, 0],
    }
    return {input_name: tensor}, context


def decode(
    descriptor: Any,
    outputs: Any,
    context: Any,
    options: Any,
) -> dict[str, Any]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "face.yunet_landmarks@1 requires task face_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    _validate_heads(descriptor)
    conf, nms, top_k = _resolve_options(options)
    roles = outputs if isinstance(outputs, Mapping) else {}
    missing = [role for role in ROLES if role not in roles]
    if missing:
        raise unconfigured(
            "model is missing YuNet head role(s): " + ", ".join(missing),
            {"field": "io.outputs", "missing": missing, "role": missing[0]},
        )
    ctx = context if isinstance(context, Mapping) else {}
    width = int(ctx.get("width") or 0)
    height = int(ctx.get("height") or 0)
    if width <= 0 or height <= 0:
        raise _failed(
            "face decode requires image dimensions",
            {"reason": "missing_context", "model": getattr(descriptor, "id", None)},
        )
    pad_w = int(ctx.get("padWidth") or ((width + 31) // 32) * 32)
    pad_h = int(ctx.get("padHeight") or ((height + 31) // 32) * 32)
    if pad_w % 32 != 0 or pad_h % 32 != 0:
        raise unsupported(
            "YuNet input padding must be a multiple of 32",
            {"reason": "malformed_head", "padWidth": pad_w, "padHeight": pad_h},
        )
    scale = float(ctx.get("scale", 1.0))
    pad = ctx.get("pad") or [0.0, 0.0]
    if not math.isfinite(scale) or scale <= 0.0:
        raise _failed(
            "face decode requires a positive scale",
            {"reason": "missing_context", "model": getattr(descriptor, "id", None)},
        )
    try:
        pad_x, pad_y = float(pad[0]), float(pad[1])
    except (TypeError, ValueError, IndexError) as exc:
        raise _failed(
            "face decode requires valid pad context",
            {"reason": "missing_context", "model": getattr(descriptor, "id", None)},
        ) from exc

    arrays: dict[str, np.ndarray] = {}
    for role in ROLES:
        try:
            array = np.asarray(roles[role])
            array = array.astype(np.float64, copy=False)
        except (TypeError, ValueError) as exc:
            raise _failed(
                "YuNet head output is not numeric",
                {"reason": "invalid_output_dtype", "role": role, "exceptionType": exc.__class__.__name__},
            ) from exc
        if not np.all(np.isfinite(array)):
            raise _failed(
                "YuNet head output contains non-finite values",
                {"reason": "non_finite", "role": role},
            )
        arrays[role] = array

    candidates: list[dict[str, Any]] = []
    raw_candidates = 0
    above_conf = 0
    for stride in STRIDES:
        rows = pad_h // stride
        cols = pad_w // stride
        count = rows * cols
        raw_candidates += count
        expected = {
            f"cls_{stride}": (1, count, 1),
            f"obj_{stride}": (1, count, 1),
            f"bbox_{stride}": (1, count, 4),
            f"kps_{stride}": (1, count, 10),
        }
        for role, shape in expected.items():
            if tuple(arrays[role].shape) != shape:
                raise unsupported(
                    "YuNet head shape does not match the stride grid",
                    {
                        "field": "io.outputs." + role,
                        "reason": "malformed_head",
                        "role": role,
                        "stride": stride,
                        "shape": list(arrays[role].shape),
                        "expected": list(shape),
                    },
                )
        cls = arrays[f"cls_{stride}"].reshape(rows, cols)
        obj = arrays[f"obj_{stride}"].reshape(rows, cols)
        bbox = arrays[f"bbox_{stride}"].reshape(rows, cols, 4)
        kps = arrays[f"kps_{stride}"].reshape(rows, cols, 10)
        scores = np.sqrt(np.clip(cls, 0.0, 1.0) * np.clip(obj, 0.0, 1.0))
        for r in range(rows):
            for c in range(cols):
                score = float(scores[r, c])
                if score < conf:
                    continue
                above_conf += 1
                try:
                    cx = (c + float(bbox[r, c, 0])) * stride
                    cy = (r + float(bbox[r, c, 1])) * stride
                    bw = math.exp(float(bbox[r, c, 2])) * stride
                    bh = math.exp(float(bbox[r, c, 3])) * stride
                except OverflowError as exc:
                    raise unsupported(
                        "YuNet head box exponent overflowed",
                        {"reason": "malformed_head", "stride": stride, "row": r, "col": c},
                    ) from exc
                if not all(math.isfinite(v) for v in (cx, cy, bw, bh)):
                    raise unsupported(
                        "YuNet decoded box is not finite",
                        {"reason": "malformed_head", "stride": stride, "row": r, "col": c},
                    )
                x = (cx - bw / 2.0 - pad_x) / scale
                y = (cy - bh / 2.0 - pad_y) / scale
                mapped_w = bw / scale
                mapped_h = bh / scale
                landmarks = []
                for point in range(5):
                    lx = (float(kps[r, c, 2 * point]) + c) * stride
                    ly = (float(kps[r, c, 2 * point + 1]) + r) * stride
                    landmarks.append(
                        [
                            (lx - pad_x) / scale,
                            (ly - pad_y) / scale,
                        ]
                    )
                if not all(math.isfinite(v) for pair in landmarks for v in pair):
                    raise unsupported(
                        "YuNet decoded landmark is not finite",
                        {"reason": "malformed_head", "stride": stride, "row": r, "col": c},
                    )
                candidates.append(
                    {
                        "score": score,
                        "box": [x, y, mapped_w, mapped_h],
                        "landmarks": landmarks,
                        "order": len(candidates),
                    }
                )

    selected: list[dict[str, Any]] = []
    if candidates:
        rects = [
            [int(item["box"][0]), int(item["box"][1]), int(item["box"][2]), int(item["box"][3])]
            for item in candidates
        ]
        scores_list = [item["score"] for item in candidates]
        cv2 = common._cv2()
        try:
            keep = cv2.dnn.NMSBoxes(
                rects, scores_list, 0.0, float(nms), 1.0, int(top_k)
            )
        except Exception as exc:  # noqa: BLE001 - OpenCV NMS failures become structured
            raise _failed(
                "YuNet NMS failed",
                {"reason": "nms_failed", "exceptionType": exc.__class__.__name__},
            ) from exc
        if isinstance(keep, np.ndarray):
            indices = [int(value) for value in keep.reshape(-1)]
        else:
            indices = [int(value) for value in (keep or [])]
        selected = [candidates[index] for index in indices if 0 <= index < len(candidates)]

    detections = [
        {
            "box": [round(float(value), 2) for value in item["box"]],
            "confidence": round(float(item["score"]), 4),
            "landmarks": [
                [round(float(x), 2), round(float(y), 2)] for x, y in item["landmarks"]
            ],
        }
        for item in selected
    ]
    return {
        "detections": detections,
        "count": len(detections),
        "threshold": conf,
        "nmsThreshold": nms,
        "topK": top_k,
        "coordinateSystem": COORDINATE_SYSTEM,
        "landmarkOrder": list(LANDMARK_ORDER),
        "counters": {
            "raw_candidates": raw_candidates,
            "above_conf": above_conf,
            "after_nms": len(detections),
        },
    }


ADAPTER = AdapterSpec(
    id=ADAPTER_ID,
    version=VERSION,
    task=TASK,
    input_roles=("image",),
    output_roles=ROLES,
    manifest_params={},
    request_options={
        "conf": ParamSpec("float", default=DEFAULT_CONF, minimum=0.0, maximum=1.0),
        "nms": ParamSpec("float", default=DEFAULT_NMS, minimum=0.0, maximum=1.0),
        "topK": ParamSpec("int", default=DEFAULT_TOP_K, minimum=1, maximum=MAX_TOP_K),
    },
    preprocess=preprocess,
    decode=decode,
)
