# -*- coding: utf-8 -*-
"""RED tests for the stable detect.boxes_postprocessed@1 contract."""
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


def default_outputs(n: int, *, classes_dtype: str = "float32", include_count: bool = True):
    outputs = [
        {
            "name": "boxes",
            "dtype": "float32",
            "layout": "3D",
            "shape": [1, n, 4],
            "role": "boxes",
        },
        {
            "name": "scores",
            "dtype": "float32",
            "layout": "NC",
            "shape": [1, n],
            "role": "scores",
        },
        {
            "name": "classes",
            "dtype": classes_dtype,
            "layout": "NC",
            "shape": [1, n],
            "role": "classes",
        },
    ]
    if include_count:
        outputs.append(
            {
                "name": "numDetections",
                "dtype": "float32",
                "layout": "1D",
                "shape": [1],
                "role": "num_detections",
            }
        )
    return outputs


def write_model(
    tmp_path: Path,
    *,
    raw: dict[str, np.ndarray],
    outputs: list[dict] | None = None,
    input_shape: tuple[int, int, int, int] = (1, 3, 80, 100),
    preprocess: dict | None = None,
    params: dict | None = None,
    labels: str | None = "cat\ndog\n",
    task: str = "object_detection",
) -> tuple[Path, Path]:
    models = tmp_path / "models"
    directory = models / "non-yolo"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "model.onnx").write_bytes(b"fake-onnx")
    assets = {}
    if labels is not None:
        (directory / "labels.txt").write_text(labels, encoding="utf-8")
        assets["labels"] = "labels.txt"
    n = int(raw["boxes"].shape[1]) if "boxes" in raw else 1
    manifest = {
        "schemaVersion": 1,
        "id": "non-yolo",
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "model.onnx"},
        "task": task,
        "adapter": {"id": "detect.boxes_postprocessed", "version": 1},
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
            "outputs": outputs if outputs is not None else default_outputs(n),
        },
        "preprocess": preprocess
        or {
            "resize": {
                "width": input_shape[3],
                "height": input_shape[2],
                "mode": "stretch",
            },
            "color": "rgb",
            "mean": [0.0, 0.0, 0.0],
            "std": [1.0, 1.0, 1.0],
            "layout": "NCHW",
            "dtype": "float32",
        },
        "params": params,
    }
    if assets:
        manifest["assets"] = assets
    (directory / "model.json").write_text(json.dumps(manifest), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home


def run_postprocessed(
    tmp_path: Path,
    raw: dict[str, np.ndarray],
    *,
    params: dict | None = None,
    options: dict | None = None,
    image_shape: tuple[int, int] = (80, 100),
    preprocess: dict | None = None,
    input_shape: tuple[int, int, int, int] | None = None,
    outputs: list[dict] | None = None,
    labels: str | None = "cat\ndog\n",
    task: str = "object_detection",
) -> dict:
    if preprocess is None:
        input_shape = input_shape or (1, 3, image_shape[0], image_shape[1])
    elif input_shape is None:
        resize = preprocess.get("resize", {})
        input_shape = (1, 3, int(resize["height"]), int(resize["width"]))
    models, home = write_model(
        tmp_path,
        raw=raw,
        outputs=outputs,
        input_shape=input_shape,
        preprocess=preprocess,
        params=params,
        labels=labels,
        task=task,
    )
    image_path = tmp_path / "image.png"
    assert cv2.imwrite(
        str(image_path), np.zeros((image_shape[0], image_shape[1], 3), dtype=np.uint8)
    )
    runner = StaticRunner(raw)
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {
            "revision": 7,
            "model": "non-yolo",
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
    return infer.run(args, ctx)


def raw_boxes(
    boxes: list[list[float]],
    scores: list[float],
    classes: list[float],
    *,
    count: float | None = None,
    classes_dtype=np.float32,
) -> dict[str, np.ndarray]:
    raw = {
        "boxes": np.asarray(boxes, dtype=np.float32)[None, :, :],
        "scores": np.asarray(scores, dtype=np.float32)[None, :],
        "classes": np.asarray(classes, dtype=classes_dtype)[None, :],
    }
    if count is not None:
        raw["numDetections"] = np.asarray([count], dtype=np.float32)
    return raw


BASE_PARAMS = {
    "nmsPreApplied": True,
    "boxFormat": "yxyx_normalized",
    "classOffset": 1,
}


def test_nms_preapplied_sorts_filters_without_repeating_suppression(tmp_path: Path) -> None:
    raw = raw_boxes(
        [
            [0.10, 0.20, 0.50, 0.60],
            [0.12, 0.22, 0.52, 0.62],
            [0.20, 0.10, 0.80, 0.90],
            [0.30, 0.30, 0.40, 0.40],
        ],
        [0.80, 0.70, 0.90, 0.10],
        [2.0, 2.0, 1.0, 1.0],
        count=4,
    )
    result = run_postprocessed(
        tmp_path,
        raw,
        params=BASE_PARAMS,
        options={"conf": 0.5, "maxDetections": 10},
    )["result"]
    assert result["nmsApplied"] is False
    assert result["nmsSource"] == "model"
    assert result["count"] == 3
    assert result["counters"] == {
        "raw_candidates": 4,
        "above_conf": 3,
        "after_nms": 3,
    }
    assert [item["class"] for item in result["detections"]] == [0, 1, 1]
    assert [item["label"] for item in result["detections"]] == ["cat", "dog", "dog"]
    assert [item["confidence"] for item in result["detections"]] == pytest.approx(
        [0.90, 0.80, 0.70], abs=1e-6
    )
    assert result["detections"][0]["xyxy"] == pytest.approx([10.0, 16.0, 90.0, 64.0], abs=1e-2)
    assert result["detections"][1]["xyxy"] == pytest.approx([20.0, 8.0, 60.0, 40.0], abs=1e-2)
    assert result["detections"][2]["xyxy"] == pytest.approx([22.0, 9.6, 62.0, 41.6], abs=1e-2)


def test_nms_not_preapplied_runs_class_aware_nms_iou_and_max_cap(tmp_path: Path) -> None:
    raw = raw_boxes(
        [
            [0.10, 0.20, 0.50, 0.60],
            [0.12, 0.22, 0.52, 0.62],
            [0.20, 0.10, 0.80, 0.90],
            [0.30, 0.30, 0.40, 0.40],
        ],
        [0.80, 0.70, 0.90, 0.10],
        [2.0, 2.0, 1.0, 1.0],
        count=4,
    )
    params = {**BASE_PARAMS, "nmsPreApplied": False}
    result = run_postprocessed(
        tmp_path / "nms",
        raw,
        params=params,
        options={"conf": 0.5, "iou": 0.45, "maxDetections": 10},
    )["result"]
    assert result["nmsApplied"] is True
    assert result["nmsSource"] == "adapter"
    assert result["count"] == 2
    assert result["counters"] == {
        "raw_candidates": 4,
        "above_conf": 3,
        "after_nms": 2,
    }
    assert [item["class"] for item in result["detections"]] == [0, 1]
    assert [item["confidence"] for item in result["detections"]] == pytest.approx(
        [0.90, 0.80], abs=1e-6
    )

    loose = run_postprocessed(
        tmp_path / "loose",
        raw,
        params=params,
        options={"conf": 0.5, "iou": 0.99, "maxDetections": 10},
    )["result"]
    assert loose["count"] == 3
    assert loose["counters"]["after_nms"] == 3

    capped = run_postprocessed(
        tmp_path / "capped",
        raw,
        params=params,
        options={"conf": 0.5, "iou": 0.45, "maxDetections": 1},
    )["result"]
    assert capped["count"] == 1
    assert capped["counters"]["after_nms"] == 1
    assert capped["detections"][0]["class"] == 0


def test_out_of_bounds_coordinates_formats_and_zero_results(tmp_path: Path) -> None:
    yxyx = raw_boxes([[-0.2, -0.1, 1.2, 1.1]], [0.90], [1.0], count=1)
    clamped = run_postprocessed(
        tmp_path / "clamped",
        yxyx,
        params={"nmsPreApplied": True, "boxFormat": "yxyx_normalized", "classOffset": 0},
        options={"conf": 0.5, "maxDetections": 10},
    )["result"]
    assert clamped["detections"][0]["xyxy"] == pytest.approx([0.0, 0.0, 100.0, 80.0])

    normalized = raw_boxes([[0.1, 0.2, 0.9, 0.8]], [0.90], [0.0], count=1)
    mapped = run_postprocessed(
        tmp_path / "normalized",
        normalized,
        params={"nmsPreApplied": True, "boxFormat": "xyxy_normalized", "classOffset": 0},
        options={"conf": 0.5, "maxDetections": 10},
    )["result"]
    assert mapped["detections"][0]["xyxy"] == pytest.approx([10.0, 16.0, 90.0, 64.0])

    preprocess = {
        "resize": {"width": 320, "height": 240, "mode": "letterbox", "padValue": 114},
        "color": "rgb",
        "mean": [0.0, 0.0, 0.0],
        "std": [1.0, 1.0, 1.0],
        "layout": "NCHW",
        "dtype": "float32",
    }
    inp = raw_boxes([[145, 105, 175, 135]], [0.90], [0.0], count=1)
    mapped_input = run_postprocessed(
        tmp_path / "input",
        inp,
        params={"nmsPreApplied": True, "boxFormat": "xyxy_input", "classOffset": 0},
        options={"conf": 0.5, "maxDetections": 10},
        preprocess=preprocess,
    )["result"]
    assert mapped_input["detections"][0]["xyxy"] == pytest.approx([45.0, 35.0, 55.0, 45.0])

    zero_count = raw_boxes([[0.1, 0.1, 0.3, 0.3], [0.4, 0.4, 0.6, 0.6]], [0.9, 0.8], [1.0, 1.0], count=0)
    empty = run_postprocessed(
        tmp_path / "zero-count",
        zero_count,
        params=BASE_PARAMS,
        options={"conf": 0.5, "maxDetections": 10},
    )["result"]
    assert empty["detections"] == []
    assert empty["count"] == 0
    assert empty["counters"] == {
        "raw_candidates": 0,
        "above_conf": 0,
        "after_nms": 0,
    }

    low = raw_boxes([[0.1, 0.1, 0.3, 0.3], [0.4, 0.4, 0.6, 0.6]], [0.1, 0.2], [2.0, 2.0], count=2)
    empty_low = run_postprocessed(
        tmp_path / "zero-low",
        low,
        params=BASE_PARAMS,
        options={"conf": 0.5, "maxDetections": 10},
    )["result"]
    assert empty_low["detections"] == []
    assert empty_low["counters"] == {
        "raw_candidates": 2,
        "above_conf": 0,
        "after_nms": 0,
    }


def test_score_boundaries_classes_and_malformed_outputs_are_rejected(tmp_path: Path) -> None:
    boundary = raw_boxes(
        [[0.1, 0.1, 0.4, 0.4], [0.2, 0.2, 0.5, 0.5]],
        [0.30, 0.2999],
        [1.0, 1.0],
        count=2,
    )
    result = run_postprocessed(
        tmp_path / "boundary",
        boundary,
        params={**BASE_PARAMS, "classOffset": 0},
        options={"conf": 0.30, "maxDetections": 10},
    )["result"]
    assert result["count"] == 1
    assert result["counters"] == {"raw_candidates": 2, "above_conf": 1, "after_nms": 1}

    cases = [
        (
            "invalid-class",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [2.0], count=1),
            {"nmsApplied": "invalid_class"},
        ),
        (
            "fractional-class",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.5], count=1),
            {"nmsApplied": "invalid_class"},
        ),
        (
            "negative-class",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [-1.0], count=1),
            {"nmsApplied": "invalid_class"},
        ),
        (
            "malformed-box",
            raw_boxes([[0.5, 0.1, 0.2, 0.4]], [0.9], [1.0], count=1),
            {"nmsApplied": "malformed_box"},
        ),
        (
            "malformed-score",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [1.2], [1.0], count=1),
            {"nmsApplied": "malformed_score"},
        ),
        (
            "malformed-count",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=5),
            {"nmsApplied": "malformed_count"},
        ),
        (
            "fractional-count",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=1.5),
            {"nmsApplied": "malformed_count"},
        ),
    ]
    for name, raw, _expected in cases:
        with pytest.raises(wire.VisionError) as raised:
            run_postprocessed(
                tmp_path / name,
                raw,
                params={**BASE_PARAMS, "classOffset": 0},
                options={"conf": 0.5, "maxDetections": 10},
            )
        assert raised.value.code in ("vision_model_unsupported", "vision_model_unconfigured")
        assert raised.value.stage == "config"

    malformed_boxes_shape = default_outputs(1)
    malformed_boxes_shape[0]["shape"] = [1, 1, 3]
    raw_bad_shape = raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=1)
    raw_bad_shape["boxes"] = np.asarray([[[0.1, 0.1, 0.4]]], dtype=np.float32)
    with pytest.raises(wire.VisionError) as shape_error:
        run_postprocessed(
            tmp_path / "shape",
            raw_bad_shape,
            params=BASE_PARAMS,
            options={"conf": 0.5, "maxDetections": 10},
            outputs=malformed_boxes_shape,
        )
    assert shape_error.value.code == "vision_model_unsupported"
    assert shape_error.value.stage == "config"

    wrong_layout = default_outputs(1)
    wrong_layout[0] = {
        "name": "boxes",
        "dtype": "float32",
        "layout": "NC",
        "shape": [1, 4],
        "role": "boxes",
    }
    raw_layout = raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=1)
    raw_layout["boxes"] = np.asarray([[0.1, 0.1, 0.4, 0.4]], dtype=np.float32)
    with pytest.raises(wire.VisionError) as layout_error:
        run_postprocessed(
            tmp_path / "layout",
            raw_layout,
            params=BASE_PARAMS,
            options={"conf": 0.5, "maxDetections": 10},
            outputs=wrong_layout,
        )
    assert layout_error.value.code == "vision_model_unsupported"
    assert layout_error.value.stage == "config"

    with pytest.raises(wire.VisionError) as wrong_task:
        run_postprocessed(
            tmp_path / "task",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=1),
            params=BASE_PARAMS,
            options={"conf": 0.5, "maxDetections": 10},
            task="classification",
        )
    assert wrong_task.value.code == "vision_model_unsupported"
    assert wrong_task.value.stage == "config"

    wrong_role = default_outputs(1)
    wrong_role[2]["role"] = "logits"
    with pytest.raises(wire.VisionError) as role_error:
        run_postprocessed(
            tmp_path / "role",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=1),
            params=BASE_PARAMS,
            options={"conf": 0.5, "maxDetections": 10},
            outputs=wrong_role,
        )
    assert role_error.value.code == "vision_model_unsupported"
    assert role_error.value.stage == "config"

    missing_classes = default_outputs(1)[:2]
    with pytest.raises(wire.VisionError) as missing_error:
        run_postprocessed(
            tmp_path / "missing",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=1),
            params=BASE_PARAMS,
            options={"conf": 0.5, "maxDetections": 10},
            outputs=missing_classes,
        )
    assert missing_error.value.code in ("vision_model_unsupported", "vision_model_unconfigured")
    assert missing_error.value.stage == "config"

    raw_nan = raw_boxes([[0.1, 0.1, 0.4, 0.4]], [np.nan], [1.0], count=1)
    with pytest.raises(wire.VisionError) as nan_error:
        run_postprocessed(
            tmp_path / "nan",
            raw_nan,
            params=BASE_PARAMS,
            options={"conf": 0.5, "maxDetections": 10},
        )
    assert nan_error.value.code in ("vision_worker_failed", "vision_model_unsupported")
    assert nan_error.value.stage in wire.STAGES

    letterbox = {
        "resize": {"width": 100, "height": 80, "mode": "letterbox", "padValue": 114},
        "color": "rgb",
        "mean": [0.0, 0.0, 0.0],
        "std": [1.0, 1.0, 1.0],
        "layout": "NCHW",
        "dtype": "float32",
    }
    with pytest.raises(wire.VisionError) as preprocess_error:
        run_postprocessed(
            tmp_path / "letterbox",
            raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=1),
            params=BASE_PARAMS,
            options={"conf": 0.5, "maxDetections": 10},
            preprocess=letterbox,
        )
    assert preprocess_error.value.code == "vision_model_unconfigured"
    assert preprocess_error.value.stage == "config"

    for missing_param in ("nmsPreApplied", "boxFormat"):
        params = dict(BASE_PARAMS)
        params.pop(missing_param)
        with pytest.raises(wire.VisionError) as missing_param_error:
            run_postprocessed(
                tmp_path / ("missing-" + missing_param),
                raw_boxes([[0.1, 0.1, 0.4, 0.4]], [0.9], [1.0], count=1),
                params=params,
                options={"conf": 0.5, "maxDetections": 10},
            )
        assert missing_param_error.value.code == "vision_model_unconfigured"
        assert missing_param_error.value.stage == "config"


def test_int64_classes_and_optional_num_detections(tmp_path: Path) -> None:
    raw = raw_boxes(
        [
            [0.1, 0.1, 0.5, 0.5],
            [0.3, 0.3, 0.7, 0.7],
            [0.2, 0.2, 0.8, 0.8],
        ],
        [0.80, 0.70, 0.60],
        [1, 0, 1],
        classes_dtype=np.int64,
    )
    outputs = default_outputs(3, classes_dtype="int64", include_count=False)
    result = run_postprocessed(
        tmp_path / "int64",
        raw,
        params={
            "nmsPreApplied": True,
            "boxFormat": "xyxy_normalized",
            "classOffset": 0,
        },
        options={"conf": 0.5, "maxDetections": 2},
        outputs=outputs,
    )["result"]
    assert result["detections"][0]["class"] == 1
    assert result["detections"][0]["label"] == "dog"
    assert result["count"] == 2
    assert result["counters"] == {
        "raw_candidates": 3,
        "above_conf": 3,
        "after_nms": 2,
    }
