# -*- coding: utf-8 -*-
"""RED tests for detect.yolo_anchor_free@1 raw anchor-free detection decoding."""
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
    def __init__(self, raw: np.ndarray, output_name: str = "output"):
        self.raw = raw
        self.output_name = output_name
        self.loaded_descriptor = None
        self.infer_calls = 0
        self.seen_inputs: dict | None = None

    def load(self, descriptor) -> LoadedModel:
        self.loaded_descriptor = descriptor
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
        self.infer_calls += 1
        self.seen_inputs = dict(inputs)
        names = list(requested_outputs or [self.output_name])
        return {names[0]: self.raw}, DEFAULT_RECEIPT

    def close(self, loaded=None):
        del loaded


def write_model(
    tmp_path: Path,
    *,
    outputs: list[dict],
    input_shape: tuple[int, int, int, int] = (1, 3, 100, 100),
    preprocess: dict | None = None,
    params: dict | None = None,
    labels: str | None = "cat\ndog\n",
    task: str = "object_detection",
    adapter_id: str = "detect.yolo_anchor_free",
    adapter_version: int = 1,
) -> tuple[Path, Path]:
    models = tmp_path / "models"
    directory = models / "anchor-free"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "model.onnx").write_bytes(b"fake-onnx")
    assets = {}
    if labels is not None:
        (directory / "labels.txt").write_text(labels, encoding="utf-8")
        assets["labels"] = "labels.txt"
    manifest = {
        "schemaVersion": 1,
        "id": "anchor-free",
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "model.onnx"},
        "task": task,
        "adapter": {"id": adapter_id, "version": adapter_version},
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
        "params": params if params is not None else {},
    }
    if assets:
        manifest["assets"] = assets
    (directory / "model.json").write_text(json.dumps(manifest), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home


def run_anchor(
    tmp_path: Path,
    raw: np.ndarray,
    *,
    outputs: list[dict],
    image_shape: tuple[int, int] = (100, 100),
    preprocess: dict | None = None,
    params: dict | None = None,
    labels: str | None = "cat\ndog\n",
    options: dict | None = None,
    task: str = "object_detection",
    adapter_id: str = "detect.yolo_anchor_free",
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
        params=params,
        labels=labels,
        task=task,
        adapter_id=adapter_id,
    )
    image = np.zeros((image_shape[0], image_shape[1], 3), dtype=np.uint8)
    image_path = tmp_path / "image.png"
    assert cv2.imwrite(str(image_path), image)
    runner = StaticRunner(array)
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {
            "revision": 5,
            "model": "anchor-free",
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


OUTPUT_3D_6 = [
    {
        "name": "output",
        "dtype": "float32",
        "layout": "3D",
        "shape": [1, 6, 6],
        "role": "detections",
    }
]


def raw_rows(rows: list[list[float]]) -> np.ndarray:
    return np.asarray(rows, dtype=np.float32)[None, :, :]


def test_no_objectness_decoding_threshold_nms_and_counters(tmp_path: Path) -> None:
    raw = raw_rows(
        [
            [50, 50, 20, 20, 0.90, 0.10],  # class 0, .90
            [51, 50, 20, 20, 0.80, 0.10],  # class 0, .80 suppressed by first
            [50, 50, 20, 20, 0.10, 0.85],  # class 1, .85 kept (class-aware)
            [10, 10, 5, 5, 0.60, 0.20],  # class 0, .60 separate
            [90, 90, 10, 10, 0.30, 0.20],  # class 0, .30 above default conf
            [10, 10, 5, 5, 0.10, 0.10],  # class 0, .10 below conf
        ]
    )
    result, runner = run_anchor(tmp_path, raw, outputs=OUTPUT_3D_6)
    payload = result["result"]
    detections = payload["detections"]
    assert payload["count"] == 4
    assert payload["counters"] == {
        "raw_candidates": 6,
        "above_conf": 5,
        "after_nms": 4,
    }
    assert [item["class"] for item in detections] == [0, 1, 0, 0]
    assert [item["label"] for item in detections] == ["cat", "dog", "cat", "cat"]
    assert [item["confidence"] for item in detections] == pytest.approx(
        [0.90, 0.85, 0.60, 0.30], abs=1e-6
    )
    assert detections[0]["xyxy"] == pytest.approx([40.0, 40.0, 60.0, 60.0], abs=1e-2)
    assert detections[1]["xyxy"] == pytest.approx([40.0, 40.0, 60.0, 60.0], abs=1e-2)
    assert detections[2]["xyxy"] == pytest.approx([7.5, 7.5, 12.5, 12.5], abs=1e-2)
    assert detections[3]["xyxy"] == pytest.approx([85.0, 85.0, 95.0, 95.0], abs=1e-2)
    assert result["task"] == "object_detection"
    assert result["model"]["adapter"] == {
        "id": "detect.yolo_anchor_free",
        "version": 1,
    }
    assert runner.infer_calls == 1
    assert "input" in (runner.seen_inputs or {})
    assert runner.seen_inputs["input"].shape == (1, 3, 100, 100)
    assert runner.seen_inputs["input"].dtype == np.float32


def test_explicit_transpose_and_rejection_without_auto_transpose(tmp_path: Path) -> None:
    rows = [
        [50, 50, 20, 20, 0.90, 0.10],
        [50, 50, 20, 20, 0.10, 0.85],
        [10, 10, 5, 5, 0.60, 0.20],
        [10, 10, 5, 5, 0.10, 0.10],
    ]
    raw_n_a = np.asarray(rows, dtype=np.float32)[None, :, :]  # (1, 4, 6)
    raw_a_n = np.transpose(raw_n_a, (0, 2, 1))  # (1, 6, 4)
    base_outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, 4, 6],
            "role": "detections",
        }
    ]
    transposed_outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, 6, 4],
            "role": "detections",
        }
    ]
    normal, _ = run_anchor(tmp_path / "normal", raw_n_a, outputs=base_outputs)
    transposed, _ = run_anchor(
        tmp_path / "transposed",
        raw_a_n,
        outputs=transposed_outputs,
        params={"transpose": True},
    )
    assert transposed["result"]["detections"] == pytest.approx(
        normal["result"]["detections"]
    )
    assert transposed["result"]["count"] == normal["result"]["count"]
    assert transposed["result"]["counters"] == normal["result"]["counters"]

    with pytest.raises(wire.VisionError) as raised:
        run_anchor(tmp_path / "no-flag", raw_a_n, outputs=transposed_outputs)
    error = raised.value
    assert error.code in ("vision_model_unsupported", "vision_model_unconfigured")
    assert error.stage == "config"


def test_non_640_letterbox_inverse_transform(tmp_path: Path) -> None:
    raw = raw_rows([[160, 120, 30, 30, 0.90, 0.10]])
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
    result, runner = run_anchor(
        tmp_path,
        raw,
        outputs=outputs,
        image_shape=(80, 100),
        preprocess=preprocess,
    )
    detection = result["result"]["detections"][0]
    # scale=min(320/100, 240/80)=3; new 300x240, pad_x=10 -> [145..175] maps to [45..55].
    assert detection["xyxy"] == pytest.approx([45.0, 35.0, 55.0, 45.0], abs=1e-2)
    assert runner.seen_inputs["input"].shape == (1, 3, 240, 320)


def test_thresholds_max_detections_and_counters(tmp_path: Path) -> None:
    raw = raw_rows(
        [
            [50, 50, 20, 20, 0.90, 0.10],
            [50, 50, 20, 20, 0.80, 0.10],
            [50, 50, 20, 20, 0.10, 0.85],
            [10, 10, 10, 10, 0.70, 0.10],
            [10, 10, 10, 10, 0.10, 0.20],
        ]
    )
    outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, 5, 6],
            "role": "detections",
        }
    ]
    high, _ = run_anchor(
        tmp_path / "high",
        raw,
        outputs=outputs,
        options={"conf": 0.75, "iou": 0.45, "maxDetections": 100},
    )
    payload = high["result"]
    assert payload["counters"] == {
        "raw_candidates": 5,
        "above_conf": 3,
        "after_nms": 2,
    }
    assert [item["class"] for item in payload["detections"]] == [0, 1]
    assert [item["confidence"] for item in payload["detections"]] == pytest.approx(
        [0.90, 0.85], abs=1e-6
    )

    capped, _ = run_anchor(
        tmp_path / "capped",
        raw,
        outputs=outputs,
        options={"conf": 0.75, "iou": 0.45, "maxDetections": 1},
    )
    assert capped["result"]["count"] == 1
    assert len(capped["result"]["detections"]) == 1
    assert capped["result"]["counters"]["after_nms"] == 1

    low, _ = run_anchor(
        tmp_path / "low",
        raw,
        outputs=outputs,
        options={"conf": 0.25, "iou": 0.45, "maxDetections": 100},
    )
    assert low["result"]["count"] == 3
    assert [item["class"] for item in low["result"]["detections"]] == [0, 1, 0]
    assert low["result"]["counters"] == {
        "raw_candidates": 5,
        "above_conf": 4,
        "after_nms": 3,
    }


def test_attributes_mismatch_ambiguity_and_non_detection_metadata_are_rejected(
    tmp_path: Path,
) -> None:
    dynamic_outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, 4, {"min": 5, "max": 20}],
            "role": "detections",
        }
    ]
    with pytest.raises(wire.VisionError) as mismatch:
        run_anchor(
            tmp_path / "mismatch",
            raw_rows(
                [
                    [50, 50, 20, 20, 0.9, 0.1, 0.1],
                    [10, 10, 5, 5, 0.2, 0.2, 0.2],
                    [90, 90, 5, 5, 0.2, 0.2, 0.2],
                    [80, 80, 5, 5, 0.2, 0.2, 0.2],
                ]
            ),
            outputs=dynamic_outputs,
        )
    assert mismatch.value.code in ("vision_model_unconfigured", "vision_model_unsupported")
    assert mismatch.value.stage == "config"

    square_outputs = [
        {
            "name": "output",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, 6, 6],
            "role": "detections",
        }
    ]
    with pytest.raises(wire.VisionError) as ambiguous:
        run_anchor(
            tmp_path / "ambiguous",
            np.zeros((1, 6, 6), dtype=np.float32),
            outputs=square_outputs,
            params={"transpose": True},
        )
    assert ambiguous.value.code == "vision_model_unsupported"
    assert ambiguous.value.stage == "config"

    with pytest.raises(wire.VisionError) as wrong_task:
        run_anchor(
            tmp_path / "wrong-task",
            raw_rows([[50, 50, 20, 20, 0.9, 0.1]]),
            outputs=[
                {
                    "name": "output",
                    "dtype": "float32",
                    "layout": "3D",
                    "shape": [1, 1, 6],
                    "role": "detections",
                }
            ],
            task="classification",
        )
    assert wrong_task.value.code == "vision_model_unsupported"
    assert wrong_task.value.stage == "config"
    assert wrong_task.value.details["field"] == "task"

    with pytest.raises(wire.VisionError) as wrong_role:
        run_anchor(
            tmp_path / "wrong-role",
            raw_rows([[50, 50, 20, 20, 0.9, 0.1]]),
            outputs=[
                {
                    "name": "output",
                    "dtype": "float32",
                    "layout": "3D",
                    "shape": [1, 1, 6],
                    "role": "logits",
                }
            ],
        )
    assert wrong_role.value.code == "vision_model_unsupported"
    assert wrong_role.value.stage == "config"

    with pytest.raises(wire.VisionError) as wrong_layout:
        run_anchor(
            tmp_path / "wrong-layout",
            np.zeros((1, 6), dtype=np.float32),
            outputs=[
                {
                    "name": "output",
                    "dtype": "float32",
                    "layout": "NC",
                    "shape": [1, 6],
                    "role": "detections",
                }
            ],
        )
    assert wrong_layout.value.code == "vision_model_unsupported"
    assert wrong_layout.value.stage == "config"
