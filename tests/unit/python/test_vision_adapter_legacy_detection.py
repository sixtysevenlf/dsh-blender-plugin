# -*- coding: utf-8 -*-
"""Characterization golden for legacy YOLOv5 detection before adapter extraction."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
WORKER = ROOT / "runtime" / "vision" / "worker"
FIXTURE = ROOT / "tests" / "fixtures" / "vision-models" / "legacy-yolov5-golden.json"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import detect  # noqa: E402


class Entry:
    id = "yolov5n"
    path = "C:/models/yolov5n.onnx"
    width = 64
    height = 64
    mean = (0.0, 0.0, 0.0)
    scale = 1.0 / 255.0
    rgb = True
    labels = ("person", "car", "bike")


class Catalog:
    def get(self, model_id: str):
        assert model_id == "yolov5n"
        return Entry()


class Inference:
    name = "opencv"
    device = "cpu"

    def __init__(self, outputs: list):
        self.outputs = outputs
        self.load_calls: list[tuple[str, tuple[int, int] | None]] = []
        self.infer_calls = 0

    def available(self) -> bool:
        return True

    def providers(self):
        return []

    def describe(self):
        return {
            "backend": "opencv",
            "device": "cpu",
            "deviceUsed": "cpu",
            "provider": "cpu",
        }

    def load(self, model_path: str, input_size=None):
        self.load_calls.append((model_path, input_size))
        return "handle"

    def infer(self, handle, blob):
        assert handle == "handle"
        assert blob.dtype == np.float32
        assert blob.shape == (1, 3, 64, 64)
        self.infer_calls += 1
        return self.outputs


def golden_image(spec: dict) -> np.ndarray:
    height, width = int(spec["height"]), int(spec["width"])
    yy, xx = np.mgrid[0:height, 0:width]
    return np.stack(
        [(xx * 2 + yy) % 256, (xx + yy * 3) % 256, (xx * 3 + yy) % 256],
        axis=2,
    ).astype(np.uint8)


def assert_detections_match(actual: list[dict], expected: list[dict]) -> None:
    assert len(actual) == len(expected)
    assert [item["class"] for item in actual] == [item["class"] for item in expected]
    assert [item["label"] for item in actual] == [item["label"] for item in expected]
    for item, wanted in zip(actual, expected):
        assert item["confidence"] == pytest.approx(wanted["confidence"], abs=1e-9)
        assert item["xyxy"] == pytest.approx(wanted["xyxy"], abs=1e-9)


def test_legacy_detect_run_matches_golden_scores_boxes_count_order_and_counters(
    tmp_path: Path,
) -> None:
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    raw = np.asarray(fixture["rawPredictions"], dtype=np.float32)
    image = golden_image(fixture["image"])
    path = tmp_path / "golden.png"
    assert cv2.imwrite(str(path), image)
    for case in fixture["cases"]:
        inference = Inference([raw])
        out = detect.run(
            {
                "path": str(path),
                "model": "yolov5n",
                "conf": case["conf"],
                "iou": case["iou"],
                "maxDetections": case["maxDetections"],
            },
            {
                "home": str(tmp_path),
                "config": {"model": "yolov5n", "backend": "opencv", "device": "cpu"},
                "catalog": Catalog(),
                "inference": inference,
            },
        )
        assert_detections_match(out["detections"], case["detections"])
        assert out["count"] == case["count"]
        assert out["counters"] == case["counters"]
        assert out["parameters"] == {
            "conf": case["conf"],
            "iou": case["iou"],
            "maxDetections": case["maxDetections"],
        }
        assert out["width"] == fixture["image"]["width"]
        assert out["height"] == fixture["image"]["height"]
        assert out["model"] == {
            "id": "yolov5n",
            "path": "C:/models/yolov5n.onnx",
            "input_size": [64, 64],
            "classes": 3,
        }
        assert out["backend"] == "opencv"
        assert out["device"] == {"requested": "cpu", "used": "cpu"}
        assert out["provider"] == "cpu"
        assert out["availableProviders"] == []
        assert inference.load_calls == [("C:/models/yolov5n.onnx", (64, 64))]
        assert inference.infer_calls == 1


def test_legacy_decode_yolo_preserves_golden_raw_order_and_tie_determinism() -> None:
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    raw = np.asarray(fixture["rawPredictions"], dtype=np.float32)
    labels = tuple(fixture["model"]["labels"])
    for case in fixture["cases"]:
        detections, counters = detect.decode_yolo(
            raw,
            conf=case["conf"],
            iou=case["iou"],
            max_detections=case["maxDetections"],
            labels=labels,
            model="yolov5n",
        )
        assert counters == case["counters"]
        assert [item["class"] for item in detections] == [
            item["class"] for item in case["detections"]
        ]
        assert [item["confidence"] for item in detections] == pytest.approx(
            [
                item["confidence"]
                for item in case["detections"]
            ],
            abs=1e-9,
        )
        assert len(detections) == case["count"]
