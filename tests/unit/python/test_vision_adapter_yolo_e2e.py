# -*- coding: utf-8 -*-
"""RED tests for detect.yolo_end2end@1 already-boxed NMS-free detection decoding."""
from __future__ import annotations

import json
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

DEFAULT_RECEIPT = execution_receipt(
    backend="opencv",
    engine="opencv.dnn",
    target="cpu",
    device="cpu",
    provider=None,
    dtype="float32",
)


class StaticRunner:
    def __init__(self, raw: np.ndarray):
        self.raw = raw
        self.seen_inputs: dict | None = None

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
        del loaded
        self.seen_inputs = dict(inputs)
        name = (requested_outputs or ["output"])[0]
        return {name: self.raw}, DEFAULT_RECEIPT

    def close(self, loaded=None):
        del loaded


def write_model(
    tmp_path: Path,
    *,
    outputs: list[dict],
    input_shape: tuple[int, int, int, int] = (1, 3, 100, 100),
    preprocess: dict | None = None,
    labels: str | None = "cat\ndog\n",
    task: str = "object_detection",
    adapter_id: str = "detect.yolo_end2end",
) -> tuple[Path, Path]:
    models = tmp_path / "models"
    directory = models / "e2e"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "model.onnx").write_bytes(b"fake-onnx")
    assets = {}
    if labels is not None:
        (directory / "labels.txt").write_text(labels, encoding="utf-8")
        assets["labels"] = "labels.txt"
    manifest = {
        "schemaVersion": 1,
        "id": "e2e-model",
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "model.onnx"},
        "task": task,
        "adapter": {"id": adapter_id, "version": 1},
        "io": {
            "inputs": [
                {
                    "name": "input",
                    "dtype": "float32",
                    "layout": "NCHW",
                    "shape": list(input_shape),
                    "role": "image",
                }
            ],
            "outputs": outputs,
        },
        "preprocess": preprocess
        or {
            "resize": {
                "width": input_shape[3],
                "height": input_shape[2],
                "mode": "letterbox",
                "padValue": 114,
            },
            "color": "rgb",
            "mean": [0.0, 0.0, 0.0],
            "std": [1.0, 1.0, 1.0],
            "layout": "NCHW",
            "dtype": "float32",
        },
        "params": {},
    }
    if assets:
        manifest["assets"] = assets
    (directory / "model.json").write_text(json.dumps(manifest), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home


def run_e2e(
    tmp_path: Path,
    raw: np.ndarray,
    *,
    outputs: list[dict],
    image_shape: tuple[int, int] = (100, 100),
    preprocess: dict | None = None,
    labels: str | None = "cat\ndog\n",
    options: dict | None = None,
    task: str = "object_detection",
) -> tuple[dict, StaticRunner]:
    array = np.asarray(raw, dtype=np.float32)
    input_height, input_width = int(image_shape[0]), int(image_shape[1])
    if isinstance(preprocess, dict) and isinstance(preprocess.get("resize"), dict):
        input_width = int(preprocess["resize"]["width"])
        input_height = int(preprocess["resize"]["height"])
    models, home = write_model(
        tmp_path,
        outputs=outputs,
        input_shape=(1, 3, input_height, input_width),
        preprocess=preprocess,
        labels=labels,
        task=task,
    )
    image_path = tmp_path / "image.png"
    assert cv2.imwrite(
        str(image_path), np.zeros((image_shape[0], image_shape[1], 3), dtype=np.uint8)
    )
    runner = StaticRunner(array)
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {
            "revision": 6,
            "model": "e2e-model",
            "backend": "opencv",
            "device": "cpu",
            "python": "",
            "venv": "",
        },
        "runner": runner,
        "log": lambda _message: None,
    }
    args: dict = {"path": str(image_path)}
    if options is not None:
        args["options"] = options
    return infer.run(args, ctx), runner


OUTPUT_5 = [
    {
        "name": "output",
        "dtype": "float32",
        "layout": "3D",
        "shape": [1, {"min": 1, "max": 300}, 6],
        "role": "detections",
    }
]


def rows(values: list[list[float]]) -> np.ndarray:
    return np.asarray(values, dtype=np.float32)[None, :, :]


def test_sorted_thresholded_boxes_keep_overlapping_boxes_and_report_nms_not_applied(
    tmp_path: Path,
) -> None:
    raw = rows(
        [
            [10, 10, 30, 30, 0.80, 0.0],
            [11, 11, 31, 31, 0.75, 0.0],  # same-class overlap: must NOT be suppressed
            [40, 40, 60, 60, 0.90, 1.0],
            [5, 5, 15, 15, 0.10, 0.0],  # below threshold
            [20, 20, 40, 40, 0.60, 1.0],
        ]
    )
    result, _ = run_e2e(tmp_path, raw, outputs=OUTPUT_5)
    payload = result["result"]
    assert payload["nmsApplied"] is False
    assert payload["count"] == 4
    assert payload["counters"] == {
        "raw_candidates": 5,
        "above_conf": 4,
        "after_nms": 4,
    }
    detections = payload["detections"]
    assert [item["class"] for item in detections] == [1, 0, 0, 1]
    assert [item["label"] for item in detections] == ["dog", "cat", "cat", "dog"]
    assert [item["confidence"] for item in detections] == pytest.approx(
        [0.90, 0.80, 0.75, 0.60], abs=1e-6
    )
    assert detections[1]["xyxy"] == pytest.approx([10.0, 10.0, 30.0, 30.0], abs=1e-2)
    assert detections[2]["xyxy"] == pytest.approx([11.0, 11.0, 31.0, 31.0], abs=1e-2)
    assert detections[0]["xyxy"] == pytest.approx([40.0, 40.0, 60.0, 60.0], abs=1e-2)
    assert detections[3]["xyxy"] == pytest.approx([20.0, 20.0, 40.0, 40.0], abs=1e-2)
    assert result["model"]["adapter"] == {
        "id": "detect.yolo_end2end",
        "version": 1,
    }


def test_empty_rows_and_all_below_threshold(tmp_path: Path) -> None:
    from model_adapters import detection  # noqa: PLC0415

    empty = np.zeros((1, 0, 6), dtype=np.float32)
    detections, counters = detection.decode_end2end(
        empty,
        conf=0.25,
        max_detections=10,
        labels=("cat", "dog"),
        model="e2e-model",
        contract=None,
    )
    assert detections == []
    assert counters == {
        "raw_candidates": 0,
        "above_conf": 0,
        "after_nms": 0,
    }

    raw = rows([[10, 10, 20, 20, 0.20, 0.0], [30, 30, 40, 40, 0.10, 1.0]])
    result, _ = run_e2e(tmp_path, raw, outputs=OUTPUT_5)
    payload = result["result"]
    assert payload["nmsApplied"] is False
    assert payload["count"] == 0
    assert payload["detections"] == []
    assert payload["counters"] == {
        "raw_candidates": 2,
        "above_conf": 0,
        "after_nms": 0,
    }


def test_threshold_inclusive_and_max_detections_cap(tmp_path: Path) -> None:
    raw = rows(
        [
            [10, 10, 20, 20, 0.80, 0.0],
            [30, 30, 40, 40, 0.70, 1.0],
            [50, 50, 60, 60, 0.60, 0.0],
            [70, 70, 80, 80, 0.50, 1.0],
            [20, 20, 30, 30, 0.4999, 0.0],
        ]
    )
    uncapped, _ = run_e2e(
        tmp_path / "uncapped",
        raw,
        outputs=OUTPUT_5,
        options={"conf": 0.5, "maxDetections": 10},
    )
    assert uncapped["result"]["count"] == 4
    assert [item["confidence"] for item in uncapped["result"]["detections"]] == pytest.approx(
        [0.80, 0.70, 0.60, 0.50], abs=1e-6
    )
    assert uncapped["result"]["counters"] == {
        "raw_candidates": 5,
        "above_conf": 4,
        "after_nms": 4,
    }

    capped, _ = run_e2e(
        tmp_path / "capped",
        raw,
        outputs=OUTPUT_5,
        options={"conf": 0.5, "maxDetections": 2},
    )
    assert capped["result"]["nmsApplied"] is False
    assert capped["result"]["count"] == 2
    assert [item["confidence"] for item in capped["result"]["detections"]] == pytest.approx(
        [0.80, 0.70], abs=1e-6
    )
    assert capped["result"]["counters"] == {
        "raw_candidates": 5,
        "above_conf": 4,
        "after_nms": 2,
    }


def test_non_640_e2e_inverse_transform(tmp_path: Path) -> None:
    raw = rows([[145, 105, 175, 135, 0.90, 0.0]])
    outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, 1, 6],
            "role": "detections",
        }
    ]
    preprocess = {
        "resize": {"width": 320, "height": 240, "mode": "letterbox", "padValue": 114},
        "color": "rgb",
        "mean": [0.0, 0.0, 0.0],
        "std": [1.0, 1.0, 1.0],
        "layout": "NCHW",
        "dtype": "float32",
    }
    result, runner = run_e2e(
        tmp_path,
        raw,
        outputs=outputs,
        image_shape=(80, 100),
        preprocess=preprocess,
    )
    detection = result["result"]["detections"][0]
    assert detection["xyxy"] == pytest.approx([45.0, 35.0, 55.0, 45.0], abs=1e-2)
    assert result["result"]["nmsApplied"] is False
    assert runner.seen_inputs["input"].shape == (1, 3, 240, 320)


def test_illegal_class_and_malformed_outputs_are_structured_failures(
    tmp_path: Path,
) -> None:
    from model_adapters import detection  # noqa: PLC0415

    invalid_class = rows([[10, 10, 20, 20, 0.90, 2.0]])
    with pytest.raises(wire.VisionError) as raised:
        run_e2e(tmp_path / "class", invalid_class, outputs=OUTPUT_5)
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.stage == "config"
    assert raised.value.details["reason"] == "invalid_class"

    fractional_class = rows([[10, 10, 20, 20, 0.90, 1.5]])
    with pytest.raises(wire.VisionError) as fractional:
        run_e2e(tmp_path / "fraction", fractional_class, outputs=OUTPUT_5)
    assert fractional.value.code == "vision_model_unsupported"
    assert fractional.value.stage == "config"

    negative_class = rows([[10, 10, 20, 20, 0.90, -1.0]])
    with pytest.raises(wire.VisionError) as negative:
        run_e2e(tmp_path / "negative", negative_class, outputs=OUTPUT_5)
    assert negative.value.code == "vision_model_unsupported"
    assert negative.value.stage == "config"

    malformed_box = rows([[20, 10, 10, 30, 0.90, 0.0]])
    with pytest.raises(wire.VisionError) as box_error:
        run_e2e(tmp_path / "box", malformed_box, outputs=OUTPUT_5)
    assert box_error.value.code == "vision_model_unsupported"
    assert box_error.value.stage == "config"
    assert box_error.value.details["reason"] == "malformed_box"

    bad_width_outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, 2, 5],
            "role": "detections",
        }
    ]
    with pytest.raises(wire.VisionError) as width_error:
        run_e2e(
            tmp_path / "width",
            np.zeros((1, 2, 5), dtype=np.float32),
            outputs=bad_width_outputs,
        )
    assert width_error.value.code == "vision_model_unsupported"
    assert width_error.value.stage == "config"

    nan_raw = rows([[10, 10, 20, 20, np.nan, 0.0]])
    with pytest.raises(wire.VisionError) as nan_error:
        run_e2e(tmp_path / "nan", nan_raw, outputs=OUTPUT_5)
    assert nan_error.value.code in ("vision_worker_failed", "vision_model_unsupported")
    assert nan_error.value.stage in wire.STAGES

    with pytest.raises(wire.VisionError) as wrong_task:
        run_e2e(tmp_path / "task", rows([[10, 10, 20, 20, 0.9, 0.0]]), outputs=OUTPUT_5, task="classification")
    assert wrong_task.value.code == "vision_model_unsupported"
    assert wrong_task.value.stage == "config"

    wrong_role_outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, 1, 6],
            "role": "logits",
        }
    ]
    with pytest.raises(wire.VisionError) as wrong_role:
        run_e2e(
            tmp_path / "role",
            rows([[10, 10, 20, 20, 0.9, 0.0]]),
            outputs=wrong_role_outputs,
        )
    assert wrong_role.value.code == "vision_model_unsupported"
    assert wrong_role.value.stage == "config"

    wrong_layout_outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "NC",
            "shape": [1, 6],
            "role": "detections",
        }
    ]
    with pytest.raises(wire.VisionError) as wrong_layout:
        run_e2e(
            tmp_path / "layout",
            np.zeros((1, 6), dtype=np.float32),
            outputs=wrong_layout_outputs,
        )
    assert wrong_layout.value.code == "vision_model_unsupported"
    assert wrong_layout.value.stage == "config"

    # Direct helper rejects a rank/shape mismatch contract gate as well.
    with pytest.raises(wire.VisionError) as direct_shape:
        detection.decode_end2end(
            np.zeros((1, 2, 4), dtype=np.float32),
            conf=0.25,
            max_detections=10,
            labels=("cat", "dog"),
            model="e2e-model",
            contract=None,
        )
    assert direct_shape.value.code == "vision_model_unsupported"
    assert direct_shape.value.stage == "config"
