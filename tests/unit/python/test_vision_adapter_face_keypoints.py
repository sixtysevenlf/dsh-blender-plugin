# -*- coding: utf-8 -*-
"""RED tests for face.yunet_landmarks@1 multi-stride face/5-landmark decoding."""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
WORKER = ROOT / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import infer  # noqa: E402
import protocol as wire  # noqa: E402
from inference.base import LoadedModel, TensorInfo, execution_receipt  # noqa: E402

STRIDES = (8, 16, 32)
OUTPUT_ROLES = tuple(
    f"{prefix}_{stride}"
    for prefix in ("cls", "obj", "bbox", "kps")
    for stride in STRIDES
)
OUTPUT_ROLES = tuple(
    [f"cls_{stride}" for stride in STRIDES]
    + [f"obj_{stride}" for stride in STRIDES]
    + [f"bbox_{stride}" for stride in STRIDES]
    + [f"kps_{stride}" for stride in STRIDES]
)
DEFAULT_RECEIPT = execution_receipt(
    backend="opencv",
    engine="opencv.dnn",
    target="cpu",
    device="cpu",
    provider=None,
    dtype="float32",
)


class StaticRunner:
    def __init__(self, raw: dict[str, np.ndarray]):
        self.raw = raw

    def load(self, descriptor) -> LoadedModel:
        return LoadedModel(
            handle={"descriptor": descriptor},
            inputs=tuple(
                TensorInfo(
                    name=item.name,
                    dtype=item.dtype,
                    shape=tuple((int(dim.min), int(dim.max)) for dim in item.shape),
                )
                for item in descriptor.inputs
            ),
            outputs=tuple(
                TensorInfo(
                    name=item.name,
                    dtype=item.dtype,
                    shape=tuple((int(dim.min), int(dim.max)) for dim in item.shape),
                )
                for item in descriptor.outputs
            ),
            metadata={"format": descriptor.format, "id": descriptor.id},
        )

    def infer(self, loaded: LoadedModel, inputs, requested_outputs=None):
        del loaded, inputs
        names = list(requested_outputs or self.raw.keys())
        return {name: self.raw[name] for name in names}, DEFAULT_RECEIPT

    def close(self, loaded=None):
        del loaded


def pad_size(image_shape: tuple[int, int]) -> tuple[int, int]:
    height, width = image_shape
    return ((height + 31) // 32) * 32, ((width + 31) // 32) * 32


def make_raw(
    image_shape: tuple[int, int],
    candidates: list[tuple[int, int, int, float, float, list[float], list[float]]] | None = None,
) -> dict[str, np.ndarray]:
    pad_h, pad_w = pad_size(image_shape)
    raw: dict[str, np.ndarray] = {}
    for stride in STRIDES:
        n = (pad_h // stride) * (pad_w // stride)
        raw[f"cls_{stride}"] = np.zeros((1, n, 1), dtype=np.float32)
        raw[f"obj_{stride}"] = np.zeros((1, n, 1), dtype=np.float32)
        raw[f"bbox_{stride}"] = np.zeros((1, n, 4), dtype=np.float32)
        raw[f"kps_{stride}"] = np.zeros((1, n, 10), dtype=np.float32)
    for stride, row, col, cls, obj, bbox, kps in candidates or []:
        cols = pad_w // stride
        idx = row * cols + col
        raw[f"cls_{stride}"][0, idx, 0] = cls
        raw[f"obj_{stride}"][0, idx, 0] = obj
        raw[f"bbox_{stride}"][0, idx, :] = bbox
        raw[f"kps_{stride}"][0, idx, :] = kps
    return raw


def write_model(
    tmp_path: Path,
    raw: dict[str, np.ndarray],
    *,
    image_shape: tuple[int, int],
    outputs_override: list[dict] | None = None,
    task: str = "face_detection",
) -> tuple[Path, Path]:
    pad_h, pad_w = pad_size(image_shape)
    models = tmp_path / "models"
    directory = models / "yunet"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "model.onnx").write_bytes(b"fake-onnx")
    if outputs_override is not None:
        outputs = outputs_override
    else:
        outputs = [
            {
                "name": name,
                "dtype": "float32",
                "layout": "3D",
                "shape": list(raw[name].shape),
                "role": name,
            }
            for name in OUTPUT_ROLES
        ]
    manifest = {
        "schemaVersion": 1,
        "id": "yunet",
        "version": "fake",
        "format": "onnx",
        "files": {"model": "model.onnx"},
        "task": task,
        "adapter": {"id": "face.yunet_landmarks", "version": 1},
        "io": {
            "inputs": [
                {
                    "name": "input",
                    "dtype": "float32",
                    "layout": "NCHW",
                    "shape": [1, 3, pad_h, pad_w],
                    "role": "image",
                }
            ],
            "outputs": outputs,
        },
        "preprocess": {
            "color": "bgr",
            "mean": [0.0, 0.0, 0.0],
            "std": [1.0, 1.0, 1.0],
            "scale": 1.0,
            "layout": "NCHW",
            "dtype": "float32",
        },
        "params": {},
    }
    (directory / "model.json").write_text(json.dumps(manifest), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home


def run_face(
    tmp_path: Path,
    raw: dict[str, np.ndarray],
    *,
    image_shape: tuple[int, int] = (24, 40),
    options: dict | None = None,
    outputs_override: list[dict] | None = None,
    task: str = "face_detection",
) -> dict:
    models, home = write_model(
        tmp_path,
        raw,
        image_shape=image_shape,
        outputs_override=outputs_override,
        task=task,
    )
    image_path = tmp_path / "image.png"
    assert cv2.imwrite(
        str(image_path), np.zeros((image_shape[0], image_shape[1], 3), dtype=np.uint8)
    )
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {
            "revision": 9,
            "model": "yunet",
            "backend": "opencv",
            "device": "cpu",
            "python": "",
            "venv": "",
        },
        "runner": StaticRunner(raw),
        "log": lambda _message: None,
    }
    args: dict = {"path": str(image_path)}
    if options is not None:
        args["options"] = options
    return infer.run(args, ctx)


def test_multistride_decode_threshold_nms_and_coordinates(tmp_path: Path) -> None:
    image_shape = (24, 40)  # pad height 32, width 64
    candidates = [
        (
            8,
            1,
            2,
            0.8,
            0.9,
            [0.5, 0.5, math.log(2.0), math.log(3.0)],
            [
                0.25, 0.25,
                0.5, 0.5,
                0.75, 0.75,
                0.1, 0.9,
                0.9, 0.1,
            ],
        ),
        (
            16,
            0,
            1,
            0.7,
            0.8,
            [0.5, 0.5, math.log(1.5), math.log(0.75)],
            [0.5, 0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9],
        ),
        (
            32,
            0,
            0,
            0.6,
            0.9,
            [0.5, 0.5, math.log(1.0), math.log(1.0)],
            [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
        ),
    ]
    raw = make_raw(image_shape, candidates)
    result = run_face(
        tmp_path,
        raw,
        image_shape=image_shape,
        options={"conf": 0.6, "nms": 0.99, "topK": 5000},
    )["result"]
    assert result["count"] == 3
    assert result["threshold"] == 0.6
    assert result["nmsThreshold"] == 0.99
    assert result["topK"] == 5000
    assert result["landmarkOrder"] == [
        "right_eye",
        "left_eye",
        "nose_tip",
        "right_mouth_corner",
        "left_mouth_corner",
    ]
    assert "original image" in result["coordinateSystem"]
    assert "top-left" in result["coordinateSystem"]
    assert "box=[x,y,width,height]" in result["coordinateSystem"]
    assert result["counters"] == {
        "raw_candidates": 42,
        "above_conf": 3,
        "after_nms": 3,
    }
    by_confidence = {round(item["confidence"], 4): item for item in result["detections"]}
    first = by_confidence[0.8485]
    assert first["box"] == pytest.approx([12.0, 0.0, 16.0, 24.0], abs=0.02)
    assert np.allclose(
        first["landmarks"],
        [[18.0, 10.0], [20.0, 12.0], [22.0, 14.0], [16.8, 15.2], [23.2, 8.8]],
        atol=0.02,
    )
    second = by_confidence[0.7483]
    assert second["box"] == pytest.approx([12.0, 2.0, 24.0, 12.0], abs=0.02)
    assert np.allclose(
        second["landmarks"],
        [
            [24.0, 8.0],
            [22.4, 9.6],
            [20.8, 11.2],
            [19.2, 12.8],
            [17.6, 14.4],
        ],
        atol=0.02,
    )
    third = by_confidence[0.7348]
    assert third["box"] == pytest.approx([0.0, 0.0, 32.0, 32.0], abs=0.02)
    assert np.allclose(third["landmarks"], [[16.0, 16.0]] * 5, atol=0.02)


def test_threshold_boundary_nms_suppression_and_empty_result(tmp_path: Path) -> None:
    image_shape = (24, 40)
    candidates = [
        (8, 1, 2, 0.8, 0.9, [0.5, 0.5, math.log(2.0), math.log(3.0)], [0.0] * 10),
        (16, 1, 1, 0.8, 0.7, [0.25, -0.25, 0.0, math.log(1.5)], [0.0] * 10),
        (8, 0, 0, 0.2, 0.2, [0.5, 0.5, 0.0, 0.0], [0.0] * 10),
        (32, 0, 1, 0.25, 1.0, [0.5, 0.5, 0.0, 0.0], [0.0] * 10),
    ]
    raw = make_raw(image_shape, candidates)
    result = run_face(
        tmp_path / "nms",
        raw,
        image_shape=image_shape,
        options={"conf": 0.5, "nms": 0.3, "topK": 5000},
    )["result"]
    # First two candidates share the same box [12,0,16,24]; the lower score is suppressed.
    # Third is below threshold, fourth has score exactly 0.5 and survives threshold.
    assert result["count"] == 2
    assert result["counters"]["raw_candidates"] == 42
    assert result["counters"]["above_conf"] == 3
    assert result["counters"]["after_nms"] == 2
    confidences = sorted((item["confidence"] for item in result["detections"]), reverse=True)
    assert confidences == pytest.approx([0.8485, 0.5], abs=1e-4)
    assert result["detections"][0]["box"] == pytest.approx([12.0, 0.0, 16.0, 24.0], abs=0.02)

    empty_raw = make_raw(image_shape, candidates[:1])
    empty = run_face(
        tmp_path / "empty",
        empty_raw,
        image_shape=image_shape,
        options={"conf": 0.99, "nms": 0.3, "topK": 5000},
    )["result"]
    assert empty["detections"] == []
    assert empty["count"] == 0
    assert empty["counters"] == {
        "raw_candidates": 42,
        "above_conf": 0,
        "after_nms": 0,
    }


def test_invalid_shape_nan_and_malformed_heads_are_rejected(tmp_path: Path) -> None:
    image_shape = (24, 40)
    raw = make_raw(image_shape)

    missing = [
        {
            "name": name,
            "dtype": "float32",
            "layout": "3D",
            "shape": list(raw[name].shape),
            "role": name,
        }
        for name in OUTPUT_ROLES
        if name != "kps_32"
    ]
    with pytest.raises(wire.VisionError) as missing_error:
        run_face(tmp_path / "missing", raw, outputs_override=missing)
    assert missing_error.value.code in ("vision_model_unconfigured", "vision_model_unsupported")
    assert missing_error.value.stage == "config"

    bad_raw = make_raw(image_shape)
    bad_raw["cls_8"] = np.zeros((1, 16, 1), dtype=np.float32)
    bad_outputs = [
        {
            "name": name,
            "dtype": "float32",
            "layout": "3D",
            "shape": list(bad_raw[name].shape),
            "role": name,
        }
        for name in OUTPUT_ROLES
    ]
    with pytest.raises(wire.VisionError) as shape_error:
        run_face(tmp_path / "shape", bad_raw, outputs_override=bad_outputs)
    assert shape_error.value.code in ("vision_model_unsupported", "vision_model_unconfigured")
    assert shape_error.value.stage == "config"

    nan_raw = make_raw(image_shape)
    nan_raw["cls_8"][0, 0, 0] = np.nan
    with pytest.raises(wire.VisionError) as nan_error:
        run_face(tmp_path / "nan", nan_raw)
    assert nan_error.value.code in ("vision_worker_failed", "vision_model_unsupported")
    assert nan_error.value.stage in wire.STAGES

    wrong_layout = [
        {
            "name": name,
            "dtype": "float32",
            "layout": "NC" if name == "cls_8" else "3D",
            "shape": [1, 32] if name == "cls_8" else list(raw[name].shape),
            "role": name,
        }
        for name in OUTPUT_ROLES
    ]
    layout_raw = make_raw(image_shape)
    layout_raw["cls_8"] = np.zeros((1, 32), dtype=np.float32)
    with pytest.raises(wire.VisionError) as layout_error:
        run_face(
            tmp_path / "layout",
            layout_raw,
            outputs_override=wrong_layout,
        )
    assert layout_error.value.code == "vision_model_unsupported"
    assert layout_error.value.stage == "config"

    with pytest.raises(wire.VisionError) as task_error:
        run_face(tmp_path / "task", raw, task="classification")
    assert task_error.value.code == "vision_model_unsupported"
    assert task_error.value.stage == "config"

    wrong_role = [
        {
            "name": name,
            "dtype": "float32",
            "layout": "3D",
            "shape": list(raw[name].shape),
            "role": "logits" if name == "cls_8" else name,
        }
        for name in OUTPUT_ROLES
    ]
    with pytest.raises(wire.VisionError) as role_error:
        run_face(tmp_path / "role", raw, outputs_override=wrong_role)
    assert role_error.value.code == "vision_model_unsupported"
    assert role_error.value.stage == "config"
