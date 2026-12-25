# -*- coding: utf-8 -*-
"""RED tests for the classification.topk@1 adapter (softmax/labels/top-k)."""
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
import model_manifest  # noqa: E402
import protocol as wire  # noqa: E402
from inference.base import (  # noqa: E402
    LoadedModel,
    TensorInfo,
    execution_receipt,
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
    def __init__(self, logits: np.ndarray):
        self.logits = logits
        self.calls = 0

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
        del inputs
        self.calls += 1
        names = list(requested_outputs or [item.name for item in loaded.outputs])
        outputs = {"logits": self.logits}
        return {name: outputs[name] for name in names}, DEFAULT_RECEIPT

    def close(self, loaded=None):
        del loaded


def write_model(
    tmp_path: Path,
    *,
    classes: int,
    labels: str | None = None,
    params: dict | None = None,
    task: str = "classification",
    adapter_id: str = "classification.topk",
    adapter_version: int = 1,
) -> tuple[Path, Path, Path]:
    models = tmp_path / "models"
    directory = models / "classifier"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "classifier.onnx").write_bytes(b"fake-onnx")
    assets: dict[str, str] = {}
    if labels is not None:
        (directory / "labels.txt").write_text(labels, encoding="utf-8")
        assets["labels"] = "labels.txt"
    manifest = {
        "schemaVersion": 1,
        "id": "classifier",
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "classifier.onnx"},
        "task": task,
        "adapter": {"id": adapter_id, "version": adapter_version},
        "io": {
            "inputs": [
                {
                    "name": "input",
                    "dtype": "float32",
                    "layout": "NCHW",
                    "shape": [1, 3, 4, 4],
                    "role": "image",
                }
            ],
            "outputs": [
                {
                    "name": "logits",
                    "dtype": "float32",
                    "layout": "NC",
                    "shape": [1, classes],
                    "role": "logits",
                }
            ],
        },
        "preprocess": {
            "resize": {"width": 4, "height": 4, "mode": "stretch"},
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
    path = directory / "model.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home, path


def run_classification(
    tmp_path: Path,
    logits: np.ndarray,
    *,
    labels: str | None = None,
    params: dict | None = None,
    options: dict | None = None,
    task: str = "classification",
    adapter_id: str = "classification.topk",
    adapter_version: int = 1,
) -> tuple[dict, StaticRunner]:
    array = np.asarray(logits, dtype=np.float32)
    if array.ndim == 1:
        array = array[None, :]
    models, home, _path = write_model(
        tmp_path,
        classes=int(array.shape[1]),
        labels=labels,
        params=params,
        task=task,
        adapter_id=adapter_id,
        adapter_version=adapter_version,
    )
    image = tmp_path / "image.png"
    assert cv2.imwrite(str(image), np.zeros((8, 8, 3), dtype=np.uint8))
    runner = StaticRunner(array)
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {
            "revision": 3,
            "model": "classifier",
            "backend": "opencv",
            "device": "cpu",
            "python": "",
            "venv": "",
        },
        "runner": runner,
        "log": lambda _message: None,
    }
    args: dict = {"path": str(image)}
    if options is not None:
        args["options"] = options
    return infer.run(args, ctx), runner


def test_softmax_is_numerically_stable_and_sorted_with_class_tiebreak(tmp_path: Path) -> None:
    logits = np.array([[1000.0, 1000.0, -1000.0, 0.0, 500.0]], dtype=np.float32)
    result, runner = run_classification(tmp_path, logits)
    predictions = result["result"]["predictions"]
    values = logits[0].astype(np.float64)
    shifted = np.exp(values - np.max(values))
    expected = shifted / np.sum(shifted)
    assert result["result"]["topK"] == 5
    assert result["result"]["labelsAvailable"] is False
    assert [item["class"] for item in predictions] == [0, 1, 4, 2, 3]
    assert [item["label"] for item in predictions] == [None, None, None, None, None]
    for item in predictions:
        score = item["score"]
        assert isinstance(score, float)
        assert np.isfinite(score)
        assert 0.0 <= score <= 1.0
        assert score == pytest.approx(float(expected[item["class"]]), abs=1e-12)
    assert sum(item["score"] for item in predictions) == pytest.approx(1.0, abs=1e-9)
    assert runner.calls == 1


def test_normal_ordering_is_by_score_descending(tmp_path: Path) -> None:
    result, _ = run_classification(
        tmp_path, np.array([[1.0, 3.0, 2.0, 5.0, 0.0]], dtype=np.float32)
    )
    predictions = result["result"]["predictions"]
    assert [item["class"] for item in predictions] == [3, 1, 2, 0, 4]
    assert [item["score"] for item in predictions] == sorted(
        [item["score"] for item in predictions], reverse=True
    )
    assert predictions[0]["score"] > predictions[-1]["score"]


def test_labels_map_known_classes_and_unknown_class_is_null(tmp_path: Path) -> None:
    result, _ = run_classification(
        tmp_path,
        np.array([[0.0, 1.0, 2.0, 10.0]], dtype=np.float32),
        labels="cat\ndog\n",
    )
    predictions = result["result"]["predictions"]
    by_class = {item["class"]: item for item in predictions}
    assert result["result"]["labelsAvailable"] is True
    assert by_class[3]["label"] is None
    assert by_class[2]["label"] is None
    assert by_class[1]["label"] == "dog"
    assert by_class[0]["label"] == "cat"


def test_empty_logits_are_rejected_by_adapter_directly() -> None:
    from model_adapters import classification  # noqa: PLC0415

    descriptor = model_manifest.ModelDescriptor(
        schema_version=1,
        id="classifier",
        version="1.0.0",
        format="onnx",
        task="classification",
        adapter_id="classification.topk",
        adapter_version=1,
        manifest_path=None,
        directory=".",
        files={"model": "classifier.onnx"},
        assets={},
        inputs=(
            model_manifest.TensorContract(
                name="input",
                dtype="float32",
                layout="NCHW",
                shape=(
                    model_manifest.ShapeDim(1, 1),
                    model_manifest.ShapeDim(3, 3),
                    model_manifest.ShapeDim(4, 4),
                    model_manifest.ShapeDim(4, 4),
                ),
                role="image",
            ),
        ),
        outputs=(
            model_manifest.TensorContract(
                name="logits",
                dtype="float32",
                layout="NC",
                shape=(
                    model_manifest.ShapeDim(1, 1),
                    model_manifest.ShapeDim(5, 5),
                ),
                role="logits",
            ),
        ),
        preprocess={},
        params={},
        requires={},
        source="manifest",
    )
    with pytest.raises(wire.VisionError) as raised:
        classification.decode(
            descriptor,
            {"logits": np.zeros((1, 0), dtype=np.float32)},
            {},
            {"topK": 5, "topKMax": 50},
        )
    error = raised.value
    assert isinstance(error.code, str) and error.code
    assert error.stage in wire.STAGES


def test_topk_defaults_and_bounds_one_and_fifty_are_valid(tmp_path: Path) -> None:
    classes = 60
    logits = np.linspace(-1.0, 1.0, classes, dtype=np.float32)[None, :]
    default_result, _ = run_classification(tmp_path / "default", logits)
    default_predictions = default_result["result"]["predictions"]
    assert default_result["result"]["topK"] == 5
    assert len(default_predictions) == 5
    assert len({item["class"] for item in default_predictions}) == 5

    one, _ = run_classification(tmp_path / "one", logits, options={"topK": 1})
    assert one["result"]["topK"] == 1
    assert len(one["result"]["predictions"]) == 1
    assert one["result"]["predictions"][0]["class"] == classes - 1

    fifty, _ = run_classification(tmp_path / "fifty", logits, options={"topK": 50})
    assert fifty["result"]["topK"] == 50
    assert len(fifty["result"]["predictions"]) == 50
    assert len({item["class"] for item in fifty["result"]["predictions"]}) == 50


@pytest.mark.parametrize("bad", [0, 51, -1, 1.5, True, "5", None])
def test_invalid_request_topk_is_structured_input_error(tmp_path: Path, bad) -> None:
    logits = np.arange(10, dtype=np.float32)[None, :]
    with pytest.raises(wire.VisionError) as raised:
        run_classification(tmp_path, logits, options={"topK": bad})
    error = raised.value
    assert error.code == "vision_input_invalid"
    assert error.stage == "input"


def test_request_exceeding_tighter_manifest_limit_is_input_error_not_clamped(
    tmp_path: Path,
) -> None:
    logits = np.arange(12, dtype=np.float32)[None, :]
    result, _ = run_classification(
        tmp_path / "default",
        logits,
        params={"topK": 3, "topKMax": 10},
    )
    assert result["result"]["topK"] == 3
    assert len(result["result"]["predictions"]) == 3
    allowed, _ = run_classification(
        tmp_path / "allowed",
        logits,
        params={"topK": 3, "topKMax": 10},
        options={"topK": 10},
    )
    assert allowed["result"]["topK"] == 10
    with pytest.raises(wire.VisionError) as raised:
        run_classification(
            tmp_path / "over",
            logits,
            params={"topK": 3, "topKMax": 10},
            options={"topK": 11},
        )
    error = raised.value
    assert error.code == "vision_input_invalid"
    assert error.stage == "input"
    assert error.details["field"] == "options.topK"
    assert error.details["maximum"] == 10


@pytest.mark.parametrize(
    "params",
    [
        {"topK": 40, "topKMax": 10},
        {"topK": 5, "topKMax": 3},
        {"topK": 0},
        {"topK": 51},
        {"topKMax": 0},
        {"topKMax": 51},
        {"topK": 1, "topKMax": 2, "threshold": 0.5},
    ],
)
def test_invalid_manifest_topk_contract_is_unconfigured_not_clamped(
    tmp_path: Path, params: dict
) -> None:
    with pytest.raises(wire.VisionError) as raised:
        run_classification(
            tmp_path,
            np.arange(6, dtype=np.float32)[None, :],
            params=params,
        )
    error = raised.value
    assert error.code == "vision_model_unconfigured"
    assert error.stage == "config"


def test_manifest_default_above_limit_is_unconfigured(tmp_path: Path) -> None:
    with pytest.raises(wire.VisionError) as raised:
        run_classification(
            tmp_path,
            np.arange(8, dtype=np.float32)[None, :],
            params={"topKMax": 3},
        )
    error = raised.value
    assert error.code == "vision_model_unconfigured"
    assert error.stage == "config"


def test_classification_result_is_not_detection_and_wrong_task_is_unsupported(
    tmp_path: Path,
) -> None:
    result, _ = run_classification(
        tmp_path / "ok",
        np.array([[0.5, 2.5, 1.0]], dtype=np.float32),
    )
    assert result["task"] == "classification"
    assert result["model"]["adapter"] == {"id": "classification.topk", "version": 1}
    payload = result["result"]
    assert "detections" not in payload
    assert "logits" not in payload
    for item in payload["predictions"]:
        assert set(item) == {"class", "label", "score"}
        assert isinstance(item["class"], int)
        assert isinstance(item["score"], float)

    with pytest.raises(wire.VisionError) as raised:
        run_classification(
            tmp_path / "wrong-task",
            np.array([[0.5, 2.5, 1.0]], dtype=np.float32),
            task="embedding",
        )
    error = raised.value
    assert error.code == "vision_model_unsupported"
    assert error.stage == "config"
    assert error.details["field"] == "task"
