# -*- coding: utf-8 -*-
"""vision_detect: legacy YOLOv5 ONNX detection on one local image.

This op is now a compatibility wrapper over the registered
``detect.yolov5_raw@1`` adapter (``model_adapters/detection.py``): the legacy
models.yml path, legacy inference.load(str, input_size) bridge and legacy
response shape stay unchanged, while detection math, letterbox and map-back
live in the shared adapter module.
"""
from __future__ import annotations

from typing import Any, Callable

import common
from inference.cache import cache_for_context, runtime_identity_for_context
from model_adapters import detection
from protocol import VisionError

DEFAULT_CONF = detection.DEFAULT_CONF
DEFAULT_IOU = detection.DEFAULT_IOU
DEFAULT_MAX_DETECTIONS = detection.DEFAULT_MAX_DETECTIONS
MAX_DETECTIONS = detection.MAX_DETECTIONS
PAD_VALUE = detection.PAD_VALUE


def decode_yolo(*args: Any, **kwargs: Any):
    return detection.decode_yolo(*args, **kwargs)


def letterbox(*args: Any, **kwargs: Any):
    return detection.letterbox(*args, **kwargs)


def _map_back(*args: Any, **kwargs: Any):
    return detection.map_back(*args, **kwargs)


def _legacy_entry(catalog: Any, model_id: str) -> Any:
    return catalog.get(model_id)


def _noop_close(_handle: Any) -> None:
    return None


def run(args: dict[str, Any], ctx: dict[str, Any]) -> dict[str, Any]:
    path = common.require_file(args.get("path"))
    raw = common.read_image(path)
    bgr, _, _ = common.split_bgra(raw)
    height, width = bgr.shape[:2]

    config = ctx.get("config") or {}
    model_id = args.get("model") or config.get("model") or None
    if not model_id:
        raise common.invalid(
            "没有选择模型：传 model（models.yml 的 id），或在 vision 配置里设置 vision.model。",
            {"model": model_id},
        )
    catalog = ctx.get("catalog")
    if catalog is None:
        import models  # noqa: PLC0415 - flat import inside the worker directory

        catalog = models.load_catalog(str(ctx.get("models_dir") or ""))
    entry: Any = _legacy_entry(catalog, str(model_id))

    inference = ctx.get("inference")
    if inference is None:
        raise common.invalid("worker 没有注入 inference 适配器", {"ctx": sorted(ctx.keys())})
    conf = common.as_float(args.get("conf"), DEFAULT_CONF, 0.0, 1.0, "conf")
    iou = common.as_float(args.get("iou"), DEFAULT_IOU, 0.0, 1.0, "iou")
    max_detections = common.as_int(
        args.get("maxDetections"), DEFAULT_MAX_DETECTIONS, 1, MAX_DETECTIONS, "maxDetections"
    )

    ensure = getattr(inference, "ensure", None)
    if callable(ensure):
        # Re-raise the stored dnn_backend_unavailable/dnn_device_unavailable/dnn_config_invalid.
        ensure()
    elif not inference.available():
        description = inference.describe() if hasattr(inference, "describe") else {}
        raise VisionError(
            "dnn_backend_unavailable",
            "config",
            "推理后端不可用：" + str(description.get("reason") or inference.name),
            fix=description.get("fix"),
            retryable=False,
            details={"inference": description},
        )

    input_size = (int(entry.width), int(entry.height))
    mean = tuple(float(v) for v in (entry.mean or (0.0, 0.0, 0.0)))
    blob, scale, pad = detection.prepare_blob(
        bgr,
        width=input_size[0],
        height=input_size[1],
        mode="letterbox",
        mean=mean,
        scale=float(entry.scale),
        rgb=bool(entry.rgb),
    )
    cache = cache_for_context(ctx)
    identity = runtime_identity_for_context(ctx, inference)
    try:
        cache_key = cache.fingerprint_legacy(
            entry,
            getattr(catalog, "models_yml", None),
            identity,
            input_size,
        )
    except OSError as exc:
        raise VisionError(
            "vision_model_unconfigured",
            "config",
            "legacy model file became unreadable while refreshing the cache key",
            retryable=False,
            details={
                "model": str(entry.id),
                "reason": "cache_fingerprint_failed",
                "exceptionType": exc.__class__.__name__,
            },
        ) from exc
    close_proxy = getattr(inference, "close", None)
    if callable(close_proxy):
        def _close_handle(handle: Any) -> None:
            close_proxy(handle)

        close_fn: Callable[[Any], None] = _close_handle
    else:
        close_fn = _noop_close
    lease = cache.acquire(
        cache_key,
        lambda: inference.load(entry.path, input_size),
        close_fn=close_fn,
        group="legacy:" + str(entry.id),
    )
    try:
        handle = lease.loaded
        outputs = inference.infer(handle, blob)
    finally:
        lease.release()
    detections, counters = detection.decode_yolo(
        outputs,
        conf=conf,
        iou=iou,
        max_detections=max_detections,
        labels=tuple(entry.labels) if entry.labels is not None else None,
        model=str(entry.id),
    )
    detections = detection.map_back(detections, scale, pad, width, height)

    description = inference.describe() if hasattr(inference, "describe") else {}
    providers = []
    if hasattr(inference, "providers"):
        try:
            providers = list(inference.providers())
        except Exception:
            providers = []
    return {
        "path": path,
        "width": int(width),
        "height": int(height),
        "model": {
            "id": str(entry.id),
            "path": str(entry.path),
            "input_size": [input_size[0], input_size[1]],
            "classes": len(entry.labels) if entry.labels is not None else None,
        },
        "backend": str(inference.name),
        "device": {
            "requested": str(description.get("device") or getattr(inference, "device", "cpu")),
            "used": str(description.get("deviceUsed") or "cpu"),
        },
        "provider": description.get("provider") or (providers[0] if providers else "cpu"),
        "availableProviders": providers,
        "parameters": {"conf": conf, "iou": iou, "maxDetections": max_detections},
        "detections": detections,
        "count": len(detections),
        "counters": counters,
        "notes": [
            "xyxy 使用原图像素坐标、0-based、[x0,y0,x1,y1)；类别索引来自模型 head，label 仅在 models.yml 提供 labels 时给出。",
            "最多返回 " + str(MAX_DETECTIONS) + " 条检测；原始输出数组不会离开 worker。",
        ],
    }
