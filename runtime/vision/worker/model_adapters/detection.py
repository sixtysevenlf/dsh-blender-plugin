# -*- coding: utf-8 -*-
"""Detection adapters. v1 starts with the legacy detect.yolov5_raw@1 contract."""
from __future__ import annotations

from typing import Any, Mapping

import numpy as np

from protocol import VisionError

from . import common
from .base import AdapterSpec, ParamSpec, input_invalid, unconfigured, unsupported

DEFAULT_CONF = 0.25
DEFAULT_IOU = 0.45
DEFAULT_MAX_DETECTIONS = 100
MAX_DETECTIONS = 100
PAD_VALUE = 114

ADAPTER_ID = "detect.yolov5_raw"
VERSION = 1
TASK = "object_detection"


def _unsupported(message: str, details: dict[str, Any] | None = None) -> VisionError:
    return VisionError(
        "vision_model_unsupported",
        "config",
        message,
        fix="Use a YOLOv5 ONNX export whose output is (1,N,5+classes); check models.yml postprocessing/labels.",
        retryable=False,
        details=details,
    )


def _failed(message: str, details: dict[str, Any] | None = None) -> VisionError:
    return VisionError(
        "vision_worker_failed",
        "vision",
        message,
        retryable=False,
        details=details,
    )


def _unwrap(outputs: Any) -> np.ndarray:
    value = outputs
    if isinstance(value, (list, tuple)):
        if not value:
            raise _unsupported("模型没有返回任何 output")
        value = value[0]
    array = np.asarray(value, dtype=np.float32)
    if array.ndim == 3 and array.shape[0] == 1:
        array = array[0]
    if array.ndim != 2:
        raise _unsupported(
            "无法识别的模型输出形状：" + str(np.asarray(value).shape),
            {"shape": list(np.asarray(value).shape)},
        )
    # (attributes, anchors) -> (anchors, attributes); YOLO exports sometimes transpose.
    # A YOLO attribute row is 4 box + objectness + at least one class (>= 5), so only a
    # first dimension that could plausibly be the attribute count is transposed.
    if 5 <= array.shape[0] < array.shape[1] and array.shape[0] <= 200:
        array = array.T
    return array


def _has_objectness(attributes: int, labels: tuple[str, ...] | None, model: str | None) -> bool:
    """Validate the attribute count against labels; never guess a YOLOv8 head."""
    if attributes < 5:
        raise _unsupported(
            "模型输出属性数过少：" + str(attributes) + "（YOLOv5 至少需要 5 列）",
            {"attributes": attributes, "model": model},
        )
    if labels is None:
        # Without labels the class count is unverifiable; accept the documented layouts.
        return attributes >= 6
    expected = 5 + len(labels)
    if attributes == expected:
        return True
    if attributes == 4 + len(labels):
        raise _unsupported(
            "模型输出 "
            + str(attributes)
            + " 列、labels "
            + str(len(labels))
            + " 行：缺少 objectness（YOLOv8 风格 head），postprocessing=yolov5 不支持",
            {"attributes": attributes, "classes": attributes - 4, "labels": len(labels), "model": model},
        )
    raise VisionError(
        "vision_model_unconfigured",
        "config",
        "模型输出 classes="
        + str(attributes - 5)
        + " 与 models.yml labels="
        + str(len(labels))
        + " 行不一致（输出 "
        + str(attributes)
        + " 列）",
        fix="让 labels 行数等于模型的类别数（或删掉 labels 只返回 class 索引）。",
        retryable=False,
        details={"attributes": attributes, "classes": attributes - 5, "labels": len(labels), "model": model},
    )


def decode_yolo(
    outputs: Any,
    *,
    conf: float,
    iou: float,
    max_detections: int,
    labels: tuple[str, ...] | None = None,
    model: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Turn raw ONNX output into bounded detections (letterbox coordinates)."""
    predictions = _unwrap(outputs)
    attributes = int(predictions.shape[1])
    has_objectness = _has_objectness(attributes, labels, model)
    classes = attributes - 5 if has_objectness else attributes - 4

    boxes_xywh = predictions[:, 0:4]
    if has_objectness:
        objectness = predictions[:, 4]
        class_scores = predictions[:, 5 : 5 + classes]
        class_index = np.argmax(class_scores, axis=1)
        scores = objectness * class_scores[np.arange(class_scores.shape[0]), class_index]
    else:
        class_scores = predictions[:, 4 : 4 + classes]
        class_index = np.argmax(class_scores, axis=1)
        scores = class_scores[np.arange(class_scores.shape[0]), class_index]

    keep = scores >= conf
    raw_count = int(scores.size)
    filtered = int(np.count_nonzero(keep))
    if filtered == 0:
        return [], {"raw_candidates": raw_count, "above_conf": 0, "after_nms": 0}
    boxes_xywh = boxes_xywh[keep]
    scores = scores[keep]
    class_index = class_index[keep]

    cx, cy, width, height = boxes_xywh[:, 0], boxes_xywh[:, 1], boxes_xywh[:, 2], boxes_xywh[:, 3]
    boxes = np.stack(
        [cx - width / 2.0, cy - height / 2.0, cx + width / 2.0, cy + height / 2.0],
        axis=1,
    )
    order = np.argsort(-scores)
    boxes = boxes[order]
    scores = scores[order]
    class_index = class_index[order]

    selected_boxes: list[np.ndarray] = []
    selected_scores: list[float] = []
    selected_classes: list[int] = []
    while boxes.shape[0] > 0 and len(selected_boxes) < max_detections:
        best = int(np.argmax(scores))
        best_box = boxes[best]
        best_class = int(class_index[best])
        selected_boxes.append(best_box)
        selected_scores.append(float(scores[best]))
        selected_classes.append(best_class)
        rest = np.delete(boxes, best, axis=0)
        rest_classes = np.delete(class_index, best)
        inter = np.maximum(
            0.0,
            np.minimum(rest[:, 2], best_box[2]) - np.maximum(rest[:, 0], best_box[0]),
        ) * np.maximum(
            0.0,
            np.minimum(rest[:, 3], best_box[3]) - np.maximum(rest[:, 1], best_box[1]),
        )
        area_best = max(0.0, best_box[2] - best_box[0]) * max(0.0, best_box[3] - best_box[1])
        areas = np.maximum(0.0, rest[:, 2] - rest[:, 0]) * np.maximum(0.0, rest[:, 3] - rest[:, 1])
        union = area_best + areas - inter
        overlap = np.divide(inter, union, out=np.zeros_like(inter), where=union > 0)
        # Class-aware suppression: boxes of another class never suppress each other.
        keep_mask = (overlap <= iou) | (rest_classes != best_class)
        boxes = rest[keep_mask]
        scores = np.delete(scores, best)[keep_mask]
        class_index = rest_classes[keep_mask]

    detections = []
    for box, score, cls in zip(selected_boxes, selected_scores, selected_classes):
        label = labels[cls] if labels is not None else None
        detections.append(
            {
                "class": cls,
                "label": label,
                "confidence": round(float(score), 4),
                "xyxy": [round(float(v), 2) for v in box.tolist()],
            }
        )
    return detections, {
        "raw_candidates": raw_count,
        "above_conf": filtered,
        "after_nms": len(detections),
    }


def letterbox(
    image: np.ndarray,
    size: tuple[int, int],
    pad_value: float = PAD_VALUE,
) -> tuple[np.ndarray, float, tuple[float, float]]:
    """Resize with unchanged aspect ratio and pad to size; returns (image, scale, (pad_x, pad_y))."""
    cv2 = common._cv2()
    target_w, target_h = int(size[0]), int(size[1])
    height, width = image.shape[:2]
    scale = min(target_w / float(width), target_h / float(height))
    new_w = max(1, int(round(width * scale)))
    new_h = max(1, int(round(height * scale)))
    resized = cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    canvas = np.full((target_h, target_w, 3), float(pad_value), dtype=np.uint8)
    pad_x = (target_w - new_w) // 2
    pad_y = (target_h - new_h) // 2
    canvas[pad_y : pad_y + new_h, pad_x : pad_x + new_w] = resized
    return canvas, scale, (float(pad_x), float(pad_y))


def map_back(
    detections: list[dict[str, Any]],
    scale: float,
    pad: tuple[float, float],
    width: int,
    height: int,
) -> list[dict[str, Any]]:
    pad_x, pad_y = pad
    out = []
    for item in detections:
        x0, y0, x1, y1 = item["xyxy"]
        box = [
            max(0.0, min(float(width), (x0 - pad_x) / scale)),
            max(0.0, min(float(height), (y0 - pad_y) / scale)),
            max(0.0, min(float(width), (x1 - pad_x) / scale)),
            max(0.0, min(float(height), (y1 - pad_y) / scale)),
        ]
        out.append({**item, "xyxy": [round(v, 2) for v in box]})
    return out


def prepare_blob(
    image: np.ndarray,
    *,
    width: int,
    height: int,
    mode: str = "letterbox",
    pad_value: float = PAD_VALUE,
    mean: Any = (0.0, 0.0, 0.0),
    scale: float = 1.0,
    rgb: bool = False,
) -> tuple[np.ndarray, float, tuple[float, float]]:
    """Build the exact legacy cv2.dnn.blobFromImage NCHW FP32 input and map-back info."""
    cv2 = common._cv2()
    target = (int(width), int(height))
    if mode == "stretch":
        resized = cv2.resize(image, target, interpolation=cv2.INTER_LINEAR)
        map_scale = min(target[0] / float(image.shape[1]), target[1] / float(image.shape[0]))
        pad = (0.0, 0.0)
    else:
        resized, map_scale, pad = letterbox(image, target, pad_value)
    mean_values = tuple(float(v) for v in (mean or (0.0, 0.0, 0.0)))
    blob = cv2.dnn.blobFromImage(
        resized,
        scalefactor=float(scale),
        size=target,
        mean=mean_values,
        swapRB=bool(rgb),
        crop=False,
    )
    blob = np.ascontiguousarray(blob, dtype=np.float32)
    return blob, map_scale, pad


def _image_contract(descriptor: Any):
    for contract in getattr(descriptor, "inputs", ()) or ():
        if contract.role == "image":
            return contract
    raise _unsupported(
        "manifest has no image input role for detection preprocess",
        {"field": "io.inputs"},
    )


def _resolve_options(options: Any) -> tuple[float, float, int]:
    raw = options if isinstance(options, Mapping) else {}
    conf = raw.get("conf", DEFAULT_CONF)
    iou = raw.get("iou", DEFAULT_IOU)
    max_detections = raw.get("maxDetections", DEFAULT_MAX_DETECTIONS)
    for name, value in (("conf", conf), ("iou", iou)):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise input_invalid(name + " must be a number in 0..1", {"field": name, "value": value})
        number = float(value)
        if not np.isfinite(number) or number < 0.0 or number > 1.0:
            raise input_invalid(name + " must be a number in 0..1", {"field": name, "value": value})
    if (
        isinstance(max_detections, bool)
        or not isinstance(max_detections, int)
        or max_detections < 1
        or max_detections > MAX_DETECTIONS
    ):
        raise input_invalid(
            "maxDetections must be an integer in 1..100",
            {"field": "maxDetections", "value": max_detections},
        )
    return float(conf), float(iou), int(max_detections)


def preprocess(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "detect.yolov5_raw@1 requires task object_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    image = request.get("image") if isinstance(request, Mapping) else None
    if not isinstance(image, np.ndarray) or image.ndim != 3 or image.shape[2] != 3:
        raise input_invalid("image path is required for detection models", {"field": "path"})
    cfg = dict(getattr(descriptor, "preprocess", None) or {})
    resize = cfg.get("resize")
    if not isinstance(resize, Mapping):
        raise VisionError(
            "vision_model_unconfigured",
            "config",
            "detection manifest requires preprocess.resize",
            retryable=False,
            details={"field": "preprocess.resize"},
        )
    width = int(resize["width"])
    height = int(resize["height"])
    mode = str(resize.get("mode", "letterbox"))
    pad_value = resize.get("padValue", PAD_VALUE)
    color = str(cfg.get("color", "bgr"))
    if color not in ("rgb", "bgr", "none"):
        raise VisionError(
            "vision_model_unsupported",
            "config",
            "unsupported detection preprocess color: " + color,
            retryable=False,
            details={"field": "preprocess.color", "color": color},
        )
    rgb = color == "rgb"
    mean = cfg.get("mean", [0.0, 0.0, 0.0])
    scale = cfg.get("scale", 1.0)
    layout = cfg.get("layout") or _image_contract(descriptor).layout
    dtype_name = cfg.get("dtype") or _image_contract(descriptor).dtype
    if layout != "NCHW" or dtype_name != "float32":
        raise VisionError(
            "vision_model_unsupported",
            "config",
            "detect.yolov5_raw@1 requires NCHW float32 image input",
            retryable=False,
            details={"field": "preprocess.layout", "layout": layout, "dtype": dtype_name},
        )
    blob, map_scale, pad = prepare_blob(
        image,
        width=width,
        height=height,
        mode=mode,
        pad_value=pad_value,
        mean=mean,
        scale=scale,
        rgb=rgb,
    )
    placeholder = _image_contract(descriptor)
    input_name = cfg.get("input") if isinstance(cfg.get("input"), str) and cfg.get("input") else placeholder.name
    if input_name != placeholder.name:
        # Validate that preprocess.input names a real declared input.
        if not any(item.name == input_name for item in getattr(descriptor, "inputs", ()) or ()):
            raise VisionError(
                "vision_model_unconfigured",
                "config",
                "preprocess.input names an unknown input: " + input_name,
                retryable=False,
                details={"field": "preprocess.input", "input": input_name},
            )
    context = {
        "width": int(image.shape[1]),
        "height": int(image.shape[0]),
        "inputWidth": width,
        "inputHeight": height,
        "layout": layout,
        "color": color,
        "inputName": input_name,
        "letterbox": mode != "stretch",
        "scale": map_scale,
        "pad": [int(pad[0]), int(pad[1])],
    }
    return {input_name: blob}, context


def decode(
    descriptor: Any,
    outputs: Any,
    context: Any,
    options: Any,
) -> dict[str, Any]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "detect.yolov5_raw@1 requires task object_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    if not isinstance(outputs, Mapping) or "detections" not in outputs:
        raise _failed(
            "detection adapter requires the detections output role",
            {"role": "detections", "adapter": ADAPTER_ID},
        )
    conf, iou, max_detections = _resolve_options(options)
    labels = common.load_labels_asset(getattr(descriptor, "assets", None))
    detections, counters = decode_yolo(
        outputs["detections"],
        conf=conf,
        iou=iou,
        max_detections=max_detections,
        labels=labels,
        model=getattr(descriptor, "id", None),
    )
    ctx = context if isinstance(context, Mapping) else {}
    try:
        width = int(ctx["width"])
        height = int(ctx["height"])
        map_scale = float(ctx["scale"])
        pad_raw = ctx.get("pad") or [0, 0]
        pad = (float(pad_raw[0]), float(pad_raw[1]))
    except (KeyError, TypeError, ValueError, IndexError) as exc:
        raise _failed(
            "detection decode requires preprocess map-back context",
            {"reason": "missing_context", "adapter": ADAPTER_ID},
        ) from exc
    mapped = map_back(detections, map_scale, pad, width, height)
    return {"detections": mapped, "count": len(mapped), "counters": counters}


ADAPTER = AdapterSpec(
    id=ADAPTER_ID,
    version=VERSION,
    task=TASK,
    input_roles=("image",),
    output_roles=("detections",),
    manifest_params={
        "scale": ParamSpec("float", default=1.0, minimum=1e-06, maximum=1e06),
        "background_label_id": ParamSpec("int", default=None),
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

SPEC = ADAPTER



ANCHOR_FREE_ID = "detect.yolo_anchor_free"
ANCHOR_FREE_VERSION = 1


def _anchor_free_params(descriptor: Any) -> bool:
    raw = getattr(descriptor, "params", None)
    transpose = raw.get("transpose", False) if isinstance(raw, Mapping) else False
    if not isinstance(transpose, bool):
        raise unconfigured(
            "manifest params.transpose must be a boolean",
            {
                "field": "params.transpose",
                "value": transpose,
                "model": getattr(descriptor, "id", None),
            },
        )
    return transpose


def _detection_contract(descriptor: Any):
    for contract in getattr(descriptor, "outputs", ()) or ():
        if contract.role == "detections":
            return contract
    raise unsupported(
        "detection adapter requires an output contract with role detections",
        {"field": "io.outputs", "role": "detections"},
    )


def _check_contract_shape(array_shape: tuple[int, ...], contract: Any) -> None:
    declared = tuple(contract.shape)
    if len(array_shape) != len(declared):
        raise unsupported(
            "detection output rank does not match the manifest contract",
            {
                "field": "io.outputs",
                "role": "detections",
                "shape": list(array_shape),
                "declaredShape": [[int(item.min), int(item.max)] for item in declared],
            },
        )
    for index, (actual, bounds) in enumerate(zip(array_shape, declared)):
        if actual < int(bounds.min) or actual > int(bounds.max):
            raise unsupported(
                "detection output shape does not match the manifest contract",
                {
                    "field": "io.outputs",
                    "role": "detections",
                    "dimension": index,
                    "shape": list(array_shape),
                    "declaredShape": [[int(item.min), int(item.max)] for item in declared],
                },
            )


def decode_anchor_free(
    outputs: Any,
    *,
    conf: float,
    iou: float,
    max_detections: int,
    labels: tuple[str, ...] | None = None,
    model: str | None = None,
    transpose: bool = False,
    contract: Any = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Decode anchor-free YOLO raw output (no objectness, 4+C attributes)."""
    value = outputs
    if isinstance(value, (list, tuple)):
        if not value:
            raise _unsupported("模型没有返回任何 output", {"model": model})
        value = value[0]
    array = np.asarray(value, dtype=np.float32)
    if contract is not None:
        _check_contract_shape(tuple(int(dim) for dim in array.shape), contract)
    if array.ndim != 3 or array.shape[0] != 1:
        raise _unsupported(
            "anchor-free raw output must have shape (1, anchors, attributes) or explicit transpose",
            {"shape": list(array.shape), "model": model},
        )
    first, second = int(array.shape[1]), int(array.shape[2])
    if transpose:
        if first == second:
            raise _unsupported(
                "anchor-free raw output with transpose=true has equal non-batch dimensions and is ambiguous",
                {"shape": list(array.shape), "model": model, "reason": "ambiguous_shape"},
            )
        predictions = np.asarray(array[0].T, dtype=np.float32)
        attributes = first
    else:
        predictions = np.asarray(array[0], dtype=np.float32)
        attributes = second
    if attributes < 5:
        raise _unsupported(
            "模型输出属性数过少：" + str(attributes) + "（anchor-free 至少需要 4+1 列）",
            {"attributes": attributes, "model": model},
        )
    if labels is not None:
        expected = 4 + len(labels)
        if attributes != expected:
            raise unconfigured(
                "模型输出 attributes="
                + str(attributes)
                + " 与 labels="
                + str(len(labels))
                + " 行不一致（需要 "
                + str(expected)
                + " 列）",
                {
                    "attributes": attributes,
                    "classes": attributes - 4,
                    "labels": len(labels),
                    "model": model,
                },
            )
    classes = attributes - 4
    boxes_xywh = predictions[:, 0:4]
    class_scores = predictions[:, 4 : 4 + classes]
    class_index = np.argmax(class_scores, axis=1)
    scores = class_scores[np.arange(class_scores.shape[0]), class_index]
    raw_count = int(scores.size)
    keep = scores >= conf
    filtered = int(np.count_nonzero(keep))
    if filtered == 0:
        return [], {"raw_candidates": raw_count, "above_conf": 0, "after_nms": 0}
    boxes_xywh = boxes_xywh[keep]
    scores = scores[keep]
    class_index = class_index[keep]
    cx, cy, width, height = boxes_xywh[:, 0], boxes_xywh[:, 1], boxes_xywh[:, 2], boxes_xywh[:, 3]
    boxes = np.stack(
        [cx - width / 2.0, cy - height / 2.0, cx + width / 2.0, cy + height / 2.0],
        axis=1,
    )
    order = sorted(
        range(int(scores.size)),
        key=lambda index: (-float(scores[index]), int(class_index[index]), index),
    )
    boxes = boxes[order]
    scores = scores[order]
    class_index = class_index[order]

    selected_boxes: list[np.ndarray] = []
    selected_scores: list[float] = []
    selected_classes: list[int] = []
    while boxes.shape[0] > 0 and len(selected_boxes) < max_detections:
        best = int(np.argmax(scores))
        best_box = boxes[best]
        best_class = int(class_index[best])
        selected_boxes.append(best_box)
        selected_scores.append(float(scores[best]))
        selected_classes.append(best_class)
        rest = np.delete(boxes, best, axis=0)
        rest_classes = np.delete(class_index, best)
        inter = np.maximum(
            0.0,
            np.minimum(rest[:, 2], best_box[2]) - np.maximum(rest[:, 0], best_box[0]),
        ) * np.maximum(
            0.0,
            np.minimum(rest[:, 3], best_box[3]) - np.maximum(rest[:, 1], best_box[1]),
        )
        area_best = max(0.0, best_box[2] - best_box[0]) * max(0.0, best_box[3] - best_box[1])
        areas = np.maximum(0.0, rest[:, 2] - rest[:, 0]) * np.maximum(0.0, rest[:, 3] - rest[:, 1])
        union = area_best + areas - inter
        overlap = np.divide(inter, union, out=np.zeros_like(inter), where=union > 0)
        keep_mask = (overlap <= iou) | (rest_classes != best_class)
        boxes = rest[keep_mask]
        scores = np.delete(scores, best)[keep_mask]
        class_index = rest_classes[keep_mask]

    detections = []
    for box, score, cls in zip(selected_boxes, selected_scores, selected_classes):
        label = labels[cls] if labels is not None else None
        detections.append(
            {
                "class": cls,
                "label": label,
                "confidence": round(float(score), 4),
                "xyxy": [round(float(v), 2) for v in box.tolist()],
            }
        )
    return detections, {
        "raw_candidates": raw_count,
        "above_conf": filtered,
        "after_nms": len(detections),
    }


def preprocess_anchor_free(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "detect.yolo_anchor_free@1 requires task object_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ANCHOR_FREE_ID},
        )
    _anchor_free_params(descriptor)
    return common.prepare_image_input(descriptor, request)


def decode_anchor_free_adapter(
    descriptor: Any,
    outputs: Any,
    context: Any,
    options: Any,
) -> dict[str, Any]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "detect.yolo_anchor_free@1 requires task object_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ANCHOR_FREE_ID},
        )
    contract = _detection_contract(descriptor)
    if contract.layout != "3D":
        raise unsupported(
            "detect.yolo_anchor_free@1 requires an output contract with layout 3D",
            {
                "field": "io.outputs",
                "role": "detections",
                "layout": contract.layout,
                "expectedLayout": "3D",
            },
        )
    transpose = _anchor_free_params(descriptor)
    if not isinstance(outputs, Mapping) or "detections" not in outputs:
        raise _failed(
            "anchor-free detection adapter requires the detections output role",
            {"role": "detections", "adapter": ANCHOR_FREE_ID},
        )
    conf, iou, max_detections = _resolve_options(options)
    labels = common.load_labels_asset(getattr(descriptor, "assets", None))
    detections, counters = decode_anchor_free(
        outputs["detections"],
        conf=conf,
        iou=iou,
        max_detections=max_detections,
        labels=labels,
        model=getattr(descriptor, "id", None),
        transpose=transpose,
        contract=contract,
    )
    ctx = context if isinstance(context, Mapping) else {}
    try:
        width = int(ctx["width"])
        height = int(ctx["height"])
        map_scale = float(ctx["scale"])
        pad_raw = ctx.get("pad") or [0, 0]
        pad = (float(pad_raw[0]), float(pad_raw[1]))
    except (KeyError, TypeError, ValueError, IndexError) as exc:
        raise _failed(
            "anchor-free decode requires preprocess map-back context",
            {"reason": "missing_context", "adapter": ANCHOR_FREE_ID},
        ) from exc
    mapped = map_back(detections, map_scale, pad, width, height)
    return {"detections": mapped, "count": len(mapped), "counters": counters}


ANCHOR_FREE_ADAPTER = AdapterSpec(
    id=ANCHOR_FREE_ID,
    version=ANCHOR_FREE_VERSION,
    task=TASK,
    input_roles=("image",),
    output_roles=("detections",),
    manifest_params={"transpose": ParamSpec("bool", default=False)},
    request_options={
        "conf": ParamSpec("float", default=DEFAULT_CONF, minimum=0.0, maximum=1.0),
        "iou": ParamSpec("float", default=DEFAULT_IOU, minimum=0.0, maximum=1.0),
        "maxDetections": ParamSpec(
            "int", default=DEFAULT_MAX_DETECTIONS, minimum=1, maximum=MAX_DETECTIONS
        ),
    },
    preprocess=preprocess_anchor_free,
    decode=decode_anchor_free_adapter,
)



END2END_ID = "detect.yolo_end2end"
END2END_VERSION = 1


def _resolve_end2end_options(options: Any) -> tuple[float, int]:
    raw = options if isinstance(options, Mapping) else {}
    conf = raw.get("conf", DEFAULT_CONF)
    max_detections = raw.get("maxDetections", DEFAULT_MAX_DETECTIONS)
    if isinstance(conf, bool) or not isinstance(conf, (int, float)):
        raise input_invalid("conf must be a number in 0..1", {"field": "conf", "value": conf})
    number = float(conf)
    if not np.isfinite(number) or number < 0.0 or number > 1.0:
        raise input_invalid("conf must be a number in 0..1", {"field": "conf", "value": conf})
    if (
        isinstance(max_detections, bool)
        or not isinstance(max_detections, int)
        or max_detections < 1
        or max_detections > MAX_DETECTIONS
    ):
        raise input_invalid(
            "maxDetections must be an integer in 1..100",
            {"field": "maxDetections", "value": max_detections},
        )
    return number, int(max_detections)


def decode_end2end(
    outputs: Any,
    *,
    conf: float,
    max_detections: int,
    labels: tuple[str, ...] | None = None,
    model: str | None = None,
    contract: Any = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Decode already-NMS'd end-to-end rows [x1,y1,x2,y2,score,class]."""
    value = outputs
    if isinstance(value, (list, tuple)):
        if not value:
            raise _unsupported("模型没有返回任何 output", {"model": model})
        value = value[0]
    array = np.asarray(value, dtype=np.float32)
    if contract is not None:
        _check_contract_shape(tuple(int(dim) for dim in array.shape), contract)
    if array.ndim != 3 or array.shape[0] != 1 or array.shape[2] != 6:
        raise _unsupported(
            "end-to-end output must have shape (1, candidates, 6) for x1y1x2y2/score/class",
            {"shape": list(array.shape), "model": model, "reason": "malformed_shape"},
        )
    rows = np.asarray(array[0], dtype=np.float32)
    raw_count = int(rows.shape[0])
    if rows.size and not bool(np.all(np.isfinite(rows))):
        raise _failed(
            "end-to-end output contains non-finite values",
            {"reason": "non_finite", "role": "detections", "model": model},
        )
    if raw_count == 0:
        return [], {"raw_candidates": 0, "above_conf": 0, "after_nms": 0}
    above_conf = 0
    candidates: list[tuple[float, int, dict[str, Any]]] = []
    for index in range(raw_count):
        row = rows[index]
        score = float(row[4])
        if score < conf:
            continue
        above_conf += 1
        x1, y1, x2, y2 = (float(row[0]), float(row[1]), float(row[2]), float(row[3]))
        class_value = float(row[5])
        if score < 0.0 or score > 1.0:
            raise _unsupported(
                "end-to-end score is outside 0..1",
                {"row": index, "score": score, "reason": "malformed_score", "model": model},
            )
        if x2 < x1 or y2 < y1:
            raise _unsupported(
                "end-to-end box has x2 < x1 or y2 < y1",
                {
                    "row": index,
                    "box": [x1, y1, x2, y2],
                    "reason": "malformed_box",
                    "model": model,
                },
            )
        if (
            not np.isfinite(class_value)
            or not float(class_value).is_integer()
            or class_value < 0.0
        ):
            raise _unsupported(
                "end-to-end row has a non-integer or negative class id",
                {
                    "row": index,
                    "class": class_value,
                    "reason": "invalid_class",
                    "model": model,
                },
            )
        class_id = int(class_value)
        if labels is not None and class_id >= len(labels):
            raise _unsupported(
                "end-to-end class id is outside the labels list",
                {
                    "row": index,
                    "class": class_id,
                    "numClasses": len(labels),
                    "reason": "invalid_class",
                    "model": model,
                },
            )
        label = labels[class_id] if labels is not None else None
        candidates.append(
            (
                score,
                index,
                {
                    "class": class_id,
                    "label": label,
                    "confidence": round(score, 4),
                    "xyxy": [
                        round(x1, 2),
                        round(y1, 2),
                        round(x2, 2),
                        round(y2, 2),
                    ],
                },
            )
        )
    if not candidates:
        return [], {
            "raw_candidates": raw_count,
            "above_conf": 0,
            "after_nms": 0,
        }
    candidates.sort(key=lambda item: (-item[0], item[1]))
    selected = [item[2] for item in candidates[: max(0, int(max_detections))]]
    return selected, {
        "raw_candidates": raw_count,
        "above_conf": above_conf,
        "after_nms": len(selected),
    }


def preprocess_end2end(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "detect.yolo_end2end@1 requires task object_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": END2END_ID},
        )
    return common.prepare_image_input(descriptor, request)


def decode_end2end_adapter(
    descriptor: Any,
    outputs: Any,
    context: Any,
    options: Any,
) -> dict[str, Any]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "detect.yolo_end2end@1 requires task object_detection",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": END2END_ID},
        )
    contract = _detection_contract(descriptor)
    if contract.layout != "3D":
        raise unsupported(
            "detect.yolo_end2end@1 requires an output contract with layout 3D",
            {
                "field": "io.outputs",
                "role": "detections",
                "layout": contract.layout,
                "expectedLayout": "3D",
            },
        )
    if not isinstance(outputs, Mapping) or "detections" not in outputs:
        raise _failed(
            "end-to-end detection adapter requires the detections output role",
            {"role": "detections", "adapter": END2END_ID},
        )
    conf, max_detections = _resolve_end2end_options(options)
    labels = common.load_labels_asset(getattr(descriptor, "assets", None))
    detections, counters = decode_end2end(
        outputs["detections"],
        conf=conf,
        max_detections=max_detections,
        labels=labels,
        model=getattr(descriptor, "id", None),
        contract=contract,
    )
    ctx = context if isinstance(context, Mapping) else {}
    try:
        width = int(ctx["width"])
        height = int(ctx["height"])
        map_scale = float(ctx["scale"])
        pad_raw = ctx.get("pad") or [0, 0]
        pad = (float(pad_raw[0]), float(pad_raw[1]))
    except (KeyError, TypeError, ValueError, IndexError) as exc:
        raise _failed(
            "end-to-end decode requires preprocess map-back context",
            {"reason": "missing_context", "adapter": END2END_ID},
        ) from exc
    mapped: list[dict[str, Any]] = []
    for item in detections:
        x1, y1, x2, y2 = item["xyxy"]
        box = [
            max(0.0, min(float(width), (x1 - pad[0]) / map_scale)),
            max(0.0, min(float(height), (y1 - pad[1]) / map_scale)),
            max(0.0, min(float(width), (x2 - pad[0]) / map_scale)),
            max(0.0, min(float(height), (y2 - pad[1]) / map_scale)),
        ]
        mapped.append({**item, "xyxy": [round(value, 2) for value in box]})
    return {
        "detections": mapped,
        "count": len(mapped),
        "counters": counters,
        "nmsApplied": False,
    }


END2END_ADAPTER = AdapterSpec(
    id=END2END_ID,
    version=END2END_VERSION,
    task=TASK,
    input_roles=("image",),
    output_roles=("detections",),
    manifest_params={},
    request_options={
        "conf": ParamSpec("float", default=DEFAULT_CONF, minimum=0.0, maximum=1.0),
        "maxDetections": ParamSpec(
            "int", default=DEFAULT_MAX_DETECTIONS, minimum=1, maximum=MAX_DETECTIONS
        ),
    },
    preprocess=preprocess_end2end,
    decode=decode_end2end_adapter,
)
