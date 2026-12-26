# -*- coding: utf-8 -*-
"""Stable adapter for official detectors that already emit postprocessed boxes.

The manifest explicitly selects the box coordinate format and declares whether
the model postprocessing already ran NMS.  This is not a fallback decoder for
arbitrary detectors and does not reuse YuNet's face-specific head.
"""
from __future__ import annotations

import math
from typing import Any, Mapping

import numpy as np

from protocol import VisionError

from . import common
from .base import AdapterSpec, ParamSpec, input_invalid, unconfigured, unsupported

ADAPTER_ID = "detect.boxes_postprocessed"
VERSION = 1
TASK = "object_detection"

DEFAULT_CONF = 0.5
DEFAULT_IOU = 0.45
DEFAULT_MAX_DETECTIONS = 100
MAX_DETECTIONS = 1000

_BOX_FORMATS = ("xyxy_input", "xyxy_normalized", "yxyx_normalized")
_REQUIRED_ROLES = ("boxes", "scores", "classes")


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


def _resolve_options(options: Any) -> dict[str, Any]:
    raw = options if isinstance(options, Mapping) else {}
    nms_pre = raw.get("nmsPreApplied")
    if not isinstance(nms_pre, bool):
        raise unconfigured(
            "boxes_postprocessed requires manifest params.nmsPreApplied",
            {"field": "params.nmsPreApplied", "value": nms_pre},
        )
    box_format = raw.get("boxFormat")
    if box_format not in _BOX_FORMATS:
        raise unconfigured(
            "boxes_postprocessed requires manifest params.boxFormat",
            {"field": "params.boxFormat", "value": box_format, "allowed": list(_BOX_FORMATS)},
        )
    class_offset = raw.get("classOffset", 0)
    if isinstance(class_offset, bool) or not isinstance(class_offset, int) or not 0 <= class_offset <= 1000:
        raise unconfigured(
            "params.classOffset must be an integer in 0..1000",
            {"field": "params.classOffset", "value": class_offset},
        )
    conf = raw.get("conf", DEFAULT_CONF)
    iou = raw.get("iou", DEFAULT_IOU)
    max_detections = raw.get("maxDetections", DEFAULT_MAX_DETECTIONS)
    for name, value in (("conf", conf), ("iou", iou)):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise input_invalid(name + " must be a number in 0..1", {"field": name, "value": value})
        number = float(value)
        if not math.isfinite(number) or number < 0.0 or number > 1.0:
            raise input_invalid(name + " must be a number in 0..1", {"field": name, "value": value})
    if (
        isinstance(max_detections, bool)
        or not isinstance(max_detections, int)
        or max_detections < 1
        or max_detections > MAX_DETECTIONS
    ):
        raise input_invalid(
            "maxDetections must be an integer in 1.." + str(MAX_DETECTIONS),
            {"field": "maxDetections", "value": max_detections},
        )
    return {
        "nmsPreApplied": nms_pre,
        "boxFormat": box_format,
        "classOffset": class_offset,
        "conf": float(conf),
        "iou": float(iou),
        "maxDetections": int(max_detections),
    }


def _validate_role_contracts(descriptor: Any) -> None:
    for role in _REQUIRED_ROLES:
        if _contract_for_role(descriptor, role) is None:
            raise unconfigured(
                "boxes_postprocessed requires output role " + role,
                {
                    "field": "io.outputs",
                    "roles": [contract.role for contract in getattr(descriptor, "outputs", ()) or ()],
                    "missing": [r for r in _REQUIRED_ROLES if _contract_for_role(descriptor, r) is None],
                },
            )
    boxes_contract = _contract_for_role(descriptor, "boxes")
    if str(boxes_contract.layout) != "3D":
        raise unsupported(
            "boxes_postprocessed requires boxes output layout 3D",
            {"field": "io.outputs.boxes.layout", "layout": str(boxes_contract.layout), "expected": "3D"},
        )
    for role in ("scores", "classes"):
        contract = _contract_for_role(descriptor, role)
        if str(contract.layout) != "NC":
            raise unsupported(
                "boxes_postprocessed requires " + role + " output layout NC",
                {"field": "io.outputs." + role + ".layout", "layout": str(contract.layout), "expected": "NC"},
            )
    count_contract = _contract_for_role(descriptor, "num_detections")
    if count_contract is not None and str(count_contract.layout) not in ("1D", "N"):
        raise unsupported(
            "boxes_postprocessed requires numDetections output layout 1D or N",
            {
                "field": "io.outputs.numDetections.layout",
                "layout": str(count_contract.layout),
                "expected": ["1D", "N"],
            },
        )


def preprocess(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "detect.boxes_postprocessed@1 requires task object_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    _validate_role_contracts(descriptor)
    options = _resolve_options(request.get("options") if isinstance(request, Mapping) else {})
    inputs, context = common.prepare_image_input(descriptor, request)
    if options["boxFormat"] in ("xyxy_normalized", "yxyx_normalized") and bool(context.get("letterbox")):
        raise unconfigured(
            "normalized box coordinates require stretch preprocessing without letterbox padding",
            {
                "field": "preprocess.resize.mode",
                "boxFormat": options["boxFormat"],
                "mode": "letterbox",
                "expected": "stretch",
            },
        )
    return inputs, context


def _iou(box: np.ndarray, others: np.ndarray) -> np.ndarray:
    inter = np.maximum(
        0.0,
        np.minimum(others[:, 2], box[2]) - np.maximum(others[:, 0], box[0]),
    ) * np.maximum(
        0.0,
        np.minimum(others[:, 3], box[3]) - np.maximum(others[:, 1], box[1]),
    )
    area = max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])
    areas = np.maximum(0.0, others[:, 2] - others[:, 0]) * np.maximum(
        0.0, others[:, 3] - others[:, 1]
    )
    union = area + areas - inter
    return np.divide(inter, union, out=np.zeros_like(inter, dtype=np.float64), where=union > 0)


def decode(
    descriptor: Any,
    outputs: Any,
    context: Any,
    options: Any,
) -> dict[str, Any]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "detect.boxes_postprocessed@1 requires task object_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    _validate_role_contracts(descriptor)
    resolved = _resolve_options(options)
    roles = outputs if isinstance(outputs, Mapping) else {}
    missing = [role for role in _REQUIRED_ROLES if role not in roles]
    if missing:
        raise unconfigured(
            "model is missing required postprocessed detection output role(s): " + ", ".join(missing),
            {"field": "io.outputs", "missing": missing, "role": missing[0]},
        )
    try:
        boxes = np.asarray(roles["boxes"])
        scores = np.asarray(roles["scores"])
        classes = np.asarray(roles["classes"])
    except (TypeError, ValueError) as exc:
        raise _failed(
            "postprocessed detection outputs are not numeric arrays",
            {"reason": "invalid_output_array", "exceptionType": exc.__class__.__name__},
        ) from exc
    if boxes.ndim != 3 or boxes.shape[0] != 1 or boxes.shape[2] != 4:
        raise unsupported(
            "boxes output must have shape (1,N,4)",
            {
                "field": "io.outputs.boxes",
                "reason": "malformed_shape",
                "shape": list(boxes.shape),
                "expected": [1, "N", 4],
            },
        )
    n = int(boxes.shape[1])
    if scores.shape != (1, n):
        raise unsupported(
            "scores output must have shape (1,N) matching boxes",
            {
                "field": "io.outputs.scores",
                "reason": "malformed_shape",
                "shape": list(scores.shape),
                "expected": [1, n],
            },
        )
    if classes.shape != (1, n):
        raise unsupported(
            "classes output must have shape (1,N) matching boxes",
            {
                "field": "io.outputs.classes",
                "reason": "malformed_shape",
                "shape": list(classes.shape),
                "expected": [1, n],
            },
        )
    try:
        boxes = boxes.astype(np.float64, copy=False)
        scores = scores.astype(np.float64, copy=False)
        classes = classes.astype(np.float64, copy=False)
    except (TypeError, ValueError) as exc:
        raise _failed(
            "postprocessed detection outputs must be numeric",
            {"reason": "invalid_output_dtype", "exceptionType": exc.__class__.__name__},
        ) from exc
    if not (
        np.all(np.isfinite(boxes))
        and np.all(np.isfinite(scores))
        and np.all(np.isfinite(classes))
    ):
        raise _failed(
            "postprocessed detection outputs contain non-finite values",
            {"reason": "non_finite"},
        )

    count = n
    if "num_detections" in roles:
        try:
            count_array = np.asarray(roles["num_detections"])
        except (TypeError, ValueError) as exc:
            raise unsupported(
                "numDetections output is not a numeric array",
                {"field": "io.outputs.numDetections", "reason": "malformed_count"},
            ) from exc
        if count_array.shape != (1,):
            raise unsupported(
                "numDetections output must have shape (1,)",
                {
                    "field": "io.outputs.numDetections",
                    "reason": "malformed_shape",
                    "shape": list(count_array.shape),
                    "expected": [1],
                },
            )
        count_value = float(count_array.reshape(-1)[0])
        if (
            not math.isfinite(count_value)
            or count_value < 0.0
            or abs(count_value - round(count_value)) > 1e-6
            or int(round(count_value)) > n
        ):
            raise unsupported(
                "numDetections must be an integer in 0..N",
                {
                    "field": "io.outputs.numDetections",
                    "reason": "malformed_count",
                    "value": count_value,
                    "n": n,
                },
            )
        count = int(round(count_value))

    labels = common.load_labels_asset(getattr(descriptor, "assets", None))
    model_id = getattr(descriptor, "id", None)
    width = int((context or {}).get("width") or 0)
    height = int((context or {}).get("height") or 0)
    if width <= 0 or height <= 0:
        raise _failed(
            "postprocessed detection decode requires image dimensions",
            {"reason": "missing_context", "model": model_id},
        )
    scale = float((context or {}).get("scale", 1.0))
    pad = (context or {}).get("pad") or [0.0, 0.0]
    try:
        pad_x, pad_y = float(pad[0]), float(pad[1])
    except (TypeError, ValueError, IndexError) as exc:
        raise _failed(
            "postprocessed detection decode requires valid pad context",
            {"reason": "missing_context", "model": model_id},
        ) from exc
    if resolved["boxFormat"] == "xyxy_input" and (not math.isfinite(scale) or scale <= 0.0):
        raise _failed(
            "postprocessed detection decode requires a positive scale",
            {"reason": "missing_context", "model": model_id},
        )

    def map_box(raw_box: np.ndarray) -> np.ndarray:
        if resolved["boxFormat"] == "yxyx_normalized":
            y1, x1, y2, x2 = (float(v) for v in raw_box)
            if x2 < x1 or y2 < y1:
                raise unsupported(
                    "malformed normalized yxyx box",
                    {"reason": "malformed_box", "rowIndex": row_index, "box": [float(v) for v in raw_box]},
                )
            box = [x1 * width, y1 * height, x2 * width, y2 * height]
        elif resolved["boxFormat"] == "xyxy_normalized":
            x1, y1, x2, y2 = (float(v) for v in raw_box)
            if x2 < x1 or y2 < y1:
                raise unsupported(
                    "malformed normalized xyxy box",
                    {"reason": "malformed_box", "rowIndex": row_index, "box": [float(v) for v in raw_box]},
                )
            box = [x1 * width, y1 * height, x2 * width, y2 * height]
        else:
            x1, y1, x2, y2 = (float(v) for v in raw_box)
            if x2 < x1 or y2 < y1:
                raise unsupported(
                    "malformed input-coordinate box",
                    {"reason": "malformed_box", "rowIndex": row_index, "box": [float(v) for v in raw_box]},
                )
            box = [
                (x1 - pad_x) / scale,
                (y1 - pad_y) / scale,
                (x2 - pad_x) / scale,
                (y2 - pad_y) / scale,
            ]
        return np.asarray(
            [
                max(0.0, min(float(width), box[0])),
                max(0.0, min(float(height), box[1])),
                max(0.0, min(float(width), box[2])),
                max(0.0, min(float(height), box[3])),
            ],
            dtype=np.float64,
        )

    candidates: list[dict[str, Any]] = []
    above_conf = 0
    for row_index in range(count):
        score = float(scores[0, row_index])
        if not math.isfinite(score) or score < 0.0 or score > 1.0:
            raise unsupported(
                "detection score must be a finite number in 0..1",
                {"reason": "malformed_score", "rowIndex": row_index, "score": score},
            )
        raw_class = float(classes[0, row_index])
        if not math.isfinite(raw_class) or abs(raw_class - round(raw_class)) > 1e-6:
            raise unsupported(
                "detection class must be a finite integer value",
                {
                    "reason": "invalid_class",
                    "rowIndex": row_index,
                    "class": raw_class,
                    "classOffset": resolved["classOffset"],
                },
            )
        class_id = int(round(raw_class)) - int(resolved["classOffset"])
        if class_id < 0 or (labels is not None and class_id >= len(labels)):
            raise unsupported(
                "detection class id is outside the declared labels range",
                {
                    "reason": "invalid_class",
                    "rowIndex": row_index,
                    "class": raw_class,
                    "classId": class_id,
                    "classOffset": resolved["classOffset"],
                    "numClasses": len(labels) if labels is not None else None,
                },
            )
        raw_box = boxes[0, row_index]
        mapped = map_box(raw_box)
        if score < resolved["conf"]:
            continue
        above_conf += 1
        candidates.append(
            {
                "rowIndex": row_index,
                "score": score,
                "class": class_id,
                "label": labels[class_id] if labels is not None and class_id < len(labels) else None,
                "xyxy": mapped,
            }
        )

    candidates.sort(key=lambda item: (-item["score"], item["rowIndex"]))
    selected: list[dict[str, Any]] = []
    if resolved["nmsPreApplied"]:
        selected = candidates[: resolved["maxDetections"]]
        nms_applied = False
        nms_source = "model"
    else:
        remaining = list(candidates)
        while remaining and len(selected) < resolved["maxDetections"]:
            best = remaining.pop(0)
            selected.append(best)
            if not remaining:
                break
            other_boxes = np.asarray([item["xyxy"] for item in remaining], dtype=np.float64)
            overlaps = _iou(best["xyxy"], other_boxes)
            remaining = [
                item
                for item, overlap in zip(remaining, overlaps)
                if item["class"] != best["class"] or float(overlap) <= resolved["iou"]
            ]
        nms_applied = True
        nms_source = "adapter"

    detections = [
        {
            "class": item["class"],
            "label": item["label"],
            "confidence": round(item["score"], 4),
            "xyxy": [round(float(v), 2) for v in item["xyxy"]],
        }
        for item in selected
    ]
    return {
        "detections": detections,
        "count": len(detections),
        "counters": {
            "raw_candidates": count,
            "above_conf": above_conf,
            "after_nms": len(detections),
        },
        "nmsApplied": nms_applied,
        "nmsSource": nms_source,
    }


ADAPTER = AdapterSpec(
    id=ADAPTER_ID,
    version=VERSION,
    task=TASK,
    input_roles=("image",),
    output_roles=("boxes", "scores", "classes", "num_detections"),
    manifest_params={
        "nmsPreApplied": ParamSpec("bool", required=True),
        "boxFormat": ParamSpec("enum", choices=_BOX_FORMATS, required=True),
        "classOffset": ParamSpec("int", default=0, minimum=0, maximum=1000),
    },
    request_options={
        "conf": ParamSpec("float", default=DEFAULT_CONF, minimum=0.0, maximum=1.0),
        "iou": ParamSpec("float", default=DEFAULT_IOU, minimum=0.0, maximum=1.0),
        "maxDetections": ParamSpec(
            "int", default=DEFAULT_MAX_DETECTIONS, minimum=1, maximum=MAX_DETECTIONS
        ),
    },
    preprocess=preprocess,
    decode=decode,
)
