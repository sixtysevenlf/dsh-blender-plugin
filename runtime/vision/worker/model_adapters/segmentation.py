# -*- coding: utf-8 -*-
"""Semantic segmentation adapter: upsample logits then argmax into a bounded mask artifact."""
from __future__ import annotations

from typing import Any, Mapping

import numpy as np

from protocol import VisionError

from . import common
from .base import AdapterSpec, ParamSpec, unconfigured, unsupported

ADAPTER_ID = "semantic_segmentation.argmax"
VERSION = 1
TASK = "semantic_segmentation"
MIN_CLASSES = 2
MAX_CLASSES = 256

DEFAULT_PALETTE = None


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


def _check_logits_contract(descriptor: Any) -> Any:
    contract = _contract_for_role(descriptor, "logits")
    if contract is None:
        raise unconfigured(
            "semantic_segmentation.argmax requires output role logits",
            {
                "field": "io.outputs",
                "roles": [item.role for item in getattr(descriptor, "outputs", ()) or ()],
                "missing": ["logits"],
            },
        )
    layout = str(contract.layout)
    if layout not in ("NCHW", "NHWC"):
        raise unsupported(
            "semantic_segmentation.argmax requires logits layout NCHW or NHWC",
            {
                "field": "io.outputs.logits.layout",
                "layout": layout,
                "expected": ["NCHW", "NHWC"],
            },
        )
    return contract


def _parse_palette_text(text: str, channels: int, *, path: str | None = None) -> list[list[int]]:
    if text.endswith("\n"):
        text = text[:-1]
    lines = text.split("\n") if text else []
    if not lines:
        raise unconfigured(
            "palette asset is empty",
            {"field": "assets.palette", "palettePath": path},
        )
    colors: list[list[int]] = []
    for index, raw_line in enumerate(lines, start=1):
        line = raw_line[:-1] if raw_line.endswith("\r") else raw_line
        value = line.strip()
        if not value:
            raise unconfigured(
                "palette asset has an empty line at line " + str(index),
                {"field": "assets.palette", "palettePath": path, "line": index},
            )
        rgb: list[int] | None = None
        if value.startswith("#") and len(value) == 7:
            try:
                rgb = [int(value[1:3], 16), int(value[3:5], 16), int(value[5:7], 16)]
            except ValueError:
                rgb = None
        else:
            parts = value.replace(",", " ").split()
            if len(parts) == 3:
                try:
                    numbers = [int(part, 10) for part in parts]
                except ValueError:
                    numbers = []
                if len(numbers) == 3 and all(0 <= number <= 255 for number in numbers):
                    rgb = numbers
        if rgb is None:
            raise unconfigured(
                "palette line " + str(index) + " is not a #rrggbb or r,g,b color",
                {"field": "assets.palette", "palettePath": path, "line": index, "value": value},
            )
        colors.append(rgb)
    if len(colors) != channels:
        raise unconfigured(
            "palette colors count must match logits channels",
            {
                "field": "assets.palette",
                "palettePath": path,
                "colors": len(colors),
                "channels": channels,
            },
        )
    return colors


def _load_palette(descriptor: Any, channels: int) -> list[list[int]]:
    assets = getattr(descriptor, "assets", None)
    path = assets.get("palette") if isinstance(assets, Mapping) else None
    if path:
        try:
            with open(str(path), "r", encoding="utf-8-sig") as handle:
                text = handle.read()
        except OSError as exc:
            raise unconfigured(
                "palette file cannot be read",
                {
                    "field": "assets.palette",
                    "palettePath": str(path),
                    "exceptionType": exc.__class__.__name__,
                },
            ) from exc
        return _parse_palette_text(text, channels, path=str(path))
    # Deterministic fallback palette for tiny class sets; never depends on request input.
    return [
        [((index * 37) % 256), ((index * 73) % 256), ((index * 109) % 256)]
        for index in range(channels)
    ]


def _resolve_manifest(descriptor: Any) -> tuple[int, list[str] | None, list[list[int]]]:
    params = getattr(descriptor, "params", None)
    background = params.get("backgroundClass", 0) if isinstance(params, Mapping) else 0
    if isinstance(background, bool) or not isinstance(background, int) or not 0 <= background <= 255:
        raise unconfigured(
            "params.backgroundClass must be an integer in 0..255",
            {"field": "params.backgroundClass", "value": background},
        )
    contract = _check_logits_contract(descriptor)
    shape = tuple(contract.shape)
    channels = 0
    if str(contract.layout) == "NCHW" and len(shape) == 4:
        channels = int(shape[1].min)
    elif str(contract.layout) == "NHWC" and len(shape) == 4:
        channels = int(shape[3].min)
    labels = common.load_labels_asset(getattr(descriptor, "assets", None))
    if labels is not None and channels and len(labels) != channels:
        raise unconfigured(
            "labels count must match logits channels",
            {
                "field": "assets.labels",
                "labels": len(labels),
                "channels": channels,
            },
        )
    palette = _load_palette(descriptor, channels) if channels else []
    return background, labels, palette


def preprocess(descriptor: Any, request: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "semantic_segmentation.argmax@1 requires task semantic_segmentation",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    background, _labels, _palette = _resolve_manifest(descriptor)
    contract = _check_logits_contract(descriptor)
    shape = tuple(contract.shape)
    channels = int(shape[1].min) if str(contract.layout) == "NCHW" else int(shape[3].min)
    if channels < MIN_CLASSES or channels > MAX_CLASSES:
        raise unsupported(
            "semantic segmentation logits channels must be in 2..256",
            {
                "field": "io.outputs.logits.shape",
                "channels": channels,
                "min": MIN_CLASSES,
                "max": MAX_CLASSES,
            },
        )
    if background >= channels:
        raise unconfigured(
            "params.backgroundClass is outside the logits channel range",
            {
                "field": "params.backgroundClass",
                "backgroundClass": background,
                "channels": channels,
            },
        )
    return common.prepare_image_input(descriptor, request)


def decode(
    descriptor: Any,
    outputs: Any,
    context: Any,
    options: Any,
) -> dict[str, Any]:
    del options
    if getattr(descriptor, "task", None) != TASK:
        raise unsupported(
            "semantic_segmentation.argmax@1 requires task semantic_segmentation",
            {"field": "task", "task": getattr(descriptor, "task", None), "adapter": ADAPTER_ID},
        )
    contract = _check_logits_contract(descriptor)
    roles = outputs if isinstance(outputs, Mapping) else {}
    if "logits" not in roles:
        raise unconfigured(
            "model is missing required semantic segmentation output role logits",
            {"field": "io.outputs", "missing": ["logits"], "roles": sorted(str(k) for k in roles)},
        )
    background, labels, palette_colors = _resolve_manifest(descriptor)
    try:
        logits = np.asarray(roles["logits"])
    except (TypeError, ValueError) as exc:
        raise _failed(
            "segmentation logits are not a numeric array",
            {"reason": "invalid_output_array", "exceptionType": exc.__class__.__name__},
        ) from exc
    try:
        logits = logits.astype(np.float32, copy=False)
    except (TypeError, ValueError) as exc:
        raise _failed(
            "segmentation logits must be numeric",
            {"reason": "invalid_output_dtype", "exceptionType": exc.__class__.__name__},
        ) from exc
    if not np.all(np.isfinite(logits)):
        raise _failed(
            "segmentation logits contain non-finite values",
            {"reason": "non_finite"},
        )
    layout = str(contract.layout)
    if logits.ndim != 4 or logits.shape[0] != 1:
        raise unsupported(
            "segmentation logits must have shape (1,C,H,W) or (1,H,W,C)",
            {
                "field": "io.outputs.logits",
                "reason": "malformed_shape",
                "shape": list(logits.shape),
                "layout": layout,
            },
        )
    if layout == "NCHW":
        channels, model_h, model_w = int(logits.shape[1]), int(logits.shape[2]), int(logits.shape[3])
        hwc = np.transpose(logits[0], (1, 2, 0))
    else:
        model_h, model_w, channels = int(logits.shape[1]), int(logits.shape[2]), int(logits.shape[3])
        hwc = logits[0]
    if model_h <= 0 or model_w <= 0 or channels < MIN_CLASSES or channels > MAX_CLASSES:
        raise unsupported(
            "segmentation logits shape is outside the supported bounds",
            {
                "field": "io.outputs.logits.shape",
                "reason": "malformed_shape",
                "shape": list(logits.shape),
                "channels": channels,
                "minClasses": MIN_CLASSES,
                "maxClasses": MAX_CLASSES,
            },
        )
    if background >= channels:
        raise unconfigured(
            "params.backgroundClass is outside the logits channel range",
            {"field": "params.backgroundClass", "backgroundClass": background, "channels": channels},
        )
    if labels is not None and len(labels) != channels:
        raise unconfigured(
            "labels count must match logits channels",
            {"field": "assets.labels", "labels": len(labels), "channels": channels},
        )
    cv2 = common._cv2()
    width = int((context or {}).get("width") or 0)
    height = int((context or {}).get("height") or 0)
    if width <= 0 or height <= 0:
        raise _failed(
            "segmentation decode requires image dimensions",
            {"reason": "missing_context", "model": getattr(descriptor, "id", None)},
        )
    if (model_h, model_w) == (height, width):
        resized = hwc
    else:
        resized = np.empty((height, width, channels), dtype=np.float32)
        for channel_index in range(channels):
            resized[:, :, channel_index] = cv2.resize(
                hwc[:, :, channel_index],
                (width, height),
                interpolation=cv2.INTER_LINEAR,
            )
    mask = np.argmax(resized, axis=2).astype(np.uint8)
    total = int(width * height)
    classes: list[dict[str, Any]] = []
    for class_index in range(channels):
        positions = np.argwhere(mask == class_index)
        area = int(positions.shape[0])
        bbox: list[int] | None = None
        if area > 0:
            ys = positions[:, 0]
            xs = positions[:, 1]
            bbox = [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]
        classes.append(
            {
                "class": class_index,
                "label": labels[class_index] if labels is not None and class_index < len(labels) else None,
                "isBackground": class_index == background,
                "area": area,
                "ratio": area / float(total),
                "bbox": bbox,
            }
        )
    palette = []
    for class_index in range(channels):
        r, g, b = palette_colors[class_index]
        palette.append(
            {
                "class": class_index,
                "label": labels[class_index] if labels is not None and class_index < len(labels) else None,
                "rgb": [int(r), int(g), int(b)],
                "hex": "#{:02x}{:02x}{:02x}".format(int(r), int(g), int(b)),
            }
        )
    artifact = common.write_artifact(
        str((context or {}).get("home") or ""),
        descriptor,
        mask,
        suffix="u8",
        media_type="application/octet-stream",
    )
    return {
        "width": width,
        "height": height,
        "channels": channels,
        "backgroundClass": background,
        "labelsAvailable": labels is not None,
        "palette": palette,
        "classes": classes,
        "mask": artifact,
        "maskEncoding": "u8-class-index",
        "truncated": False,
    }


ADAPTER = AdapterSpec(
    id=ADAPTER_ID,
    version=VERSION,
    task=TASK,
    input_roles=("image",),
    output_roles=("logits", "aux"),
    manifest_params={
        "backgroundClass": ParamSpec("int", default=0, minimum=0, maximum=255),
    },
    request_options={},
    preprocess=preprocess,
    decode=decode,
)
