# -*- coding: utf-8 -*-
"""RED tests for semantic_segmentation.argmax@1."""
from __future__ import annotations

import hashlib
import json
import os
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
    def __init__(self, raw: np.ndarray, output_name: str = "logits"):
        self.raw = raw
        self.output_name = output_name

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
        name = (requested_outputs or [self.output_name])[0]
        return {name: self.raw}, DEFAULT_RECEIPT

    def close(self, loaded=None):
        del loaded


def write_model(
    tmp_path: Path,
    *,
    raw_shape: tuple[int, ...],
    output_layout: str = "NCHW",
    image_shape: tuple[int, int] = (4, 4),
    params: dict | None = None,
    labels: str | None = "background\nperson\n",
    palette: str | None = "#000000\n#ff0000\n",
    task: str = "semantic_segmentation",
    output_role: str = "logits",
) -> tuple[Path, Path]:
    models = tmp_path / "models"
    directory = models / "segmentation"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "model.onnx").write_bytes(b"fake-onnx")
    assets = {}
    if labels is not None:
        (directory / "labels.txt").write_text(labels, encoding="utf-8")
        assets["labels"] = "labels.txt"
    if palette is not None:
        (directory / "palette.txt").write_text(palette, encoding="utf-8")
        assets["palette"] = "palette.txt"
    manifest = {
        "schemaVersion": 1,
        "id": "seg-model",
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "model.onnx"},
        "task": task,
        "adapter": {"id": "semantic_segmentation.argmax", "version": 1},
        "io": {
            "inputs": [
                {
                    "name": "input",
                    "dtype": "float32",
                    "layout": "NCHW",
                    "shape": [1, 3, image_shape[0], image_shape[1]],
                    "role": "image",
                }
            ],
            "outputs": [
                {
                    "name": "logits",
                    "dtype": "float32",
                    "layout": output_layout,
                    "shape": list(raw_shape),
                    "role": output_role,
                }
            ],
        },
        "preprocess": {
            "resize": {
                "width": image_shape[1],
                "height": image_shape[0],
                "mode": "stretch",
            },
            "color": "rgb",
            "mean": [0.0, 0.0, 0.0],
            "std": [1.0, 1.0, 1.0],
            "layout": "NCHW",
            "dtype": "float32",
        },
        "params": params if params is not None else {"backgroundClass": 0},
    }
    if assets:
        manifest["assets"] = assets
    (directory / "model.json").write_text(json.dumps(manifest), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home


def run_seg(
    tmp_path: Path,
    raw: np.ndarray,
    *,
    image_shape: tuple[int, int] = (4, 4),
    params: dict | None = None,
    labels: str | None = "background\nperson\n",
    palette: str | None = "#000000\n#ff0000\n",
    output_layout: str | None = None,
    task: str = "semantic_segmentation",
    output_role: str = "logits",
) -> tuple[dict, Path]:
    array = np.asarray(raw, dtype=np.float32)
    if output_layout is None:
        layout = "NCHW"
        if array.ndim == 4 and array.shape[3] <= 4 and array.shape[1] != 2:
            layout = "NHWC"
    else:
        layout = output_layout
    models, home = write_model(
        tmp_path,
        raw_shape=tuple(array.shape),
        output_layout=layout,
        image_shape=image_shape,
        params=params,
        labels=labels,
        palette=palette,
        task=task,
        output_role=output_role,
    )
    image_path = tmp_path / "image.png"
    assert cv2.imwrite(
        str(image_path), np.zeros((image_shape[0], image_shape[1], 3), dtype=np.uint8)
    )
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {
            "revision": 8,
            "model": "seg-model",
            "backend": "opencv",
            "device": "cpu",
            "python": "",
            "venv": "",
        },
        "runner": StaticRunner(array),
        "log": lambda _message: None,
    }
    return infer.run({"path": str(image_path)}, ctx), home


def test_argmax_bilinear_upsample_summary_palette_and_mask_artifact(tmp_path: Path) -> None:
    logits = np.zeros((1, 2, 2, 2), dtype=np.float32)
    logits[0, 1, 1, 1] = 10.0
    result, home = run_seg(tmp_path, logits, image_shape=(4, 4))
    payload = result["result"]
    assert payload["width"] == 4
    assert payload["height"] == 4
    assert payload["channels"] == 2
    assert payload["backgroundClass"] == 0
    assert payload["labelsAvailable"] is True
    expected_mask = np.asarray(
        [
            [0, 0, 0, 0],
            [0, 1, 1, 1],
            [0, 1, 1, 1],
            [0, 1, 1, 1],
        ],
        dtype=np.uint8,
    )
    assert payload["classes"] == [
        {
            "class": 0,
            "label": "background",
            "isBackground": True,
            "area": 7,
            "ratio": 7 / 16,
            "bbox": [0, 0, 4, 4],
        },
        {
            "class": 1,
            "label": "person",
            "isBackground": False,
            "area": 9,
            "ratio": 9 / 16,
            "bbox": [1, 1, 4, 4],
        },
    ]
    assert payload["palette"] == [
        {"class": 0, "label": "background", "rgb": [0, 0, 0], "hex": "#000000"},
        {"class": 1, "label": "person", "rgb": [255, 0, 0], "hex": "#ff0000"},
    ]
    mask = payload["mask"]
    assert mask["truncated"] is False
    assert mask["dtype"] == "uint8"
    assert mask["shape"] == [4, 4]
    assert mask["elements"] == 16
    assert mask["bytes"] == 16
    assert mask["sha256"] == hashlib.sha256(expected_mask.tobytes(order="C")).hexdigest()
    root = os.path.realpath(os.path.join(str(home), "vision", "artifacts"))
    resolved = os.path.realpath(mask["path"])
    assert resolved.startswith(root + os.sep)
    assert Path(resolved).read_bytes() == expected_mask.tobytes(order="C")
    assert "values" not in mask
    assert "data" not in mask
    assert "truncated" not in mask or mask["truncated"] is False


def test_generated_palette_nhwc_no_labels_and_background_class(tmp_path: Path) -> None:
    logits = np.zeros((1, 2, 2, 2), dtype=np.float32)
    logits[0, 0, 0] = [5.0, 0.0]
    logits[0, 0, 1] = [5.0, 0.0]
    logits[0, 1, 0] = [5.0, 0.0]
    logits[0, 1, 1] = [0.0, 5.0]
    result, _home = run_seg(
        tmp_path,
        logits,
        image_shape=(2, 2),
        params={"backgroundClass": 1},
        labels=None,
        palette=None,
        output_layout="NHWC",
    )
    payload = result["result"]
    assert payload["labelsAvailable"] is False
    assert payload["backgroundClass"] == 1
    assert payload["classes"] == [
        {
            "class": 0,
            "label": None,
            "isBackground": False,
            "area": 3,
            "ratio": 3 / 4,
            "bbox": [0, 0, 2, 2],
        },
        {
            "class": 1,
            "label": None,
            "isBackground": True,
            "area": 1,
            "ratio": 1 / 4,
            "bbox": [1, 1, 2, 2],
        },
    ]
    assert len(payload["palette"]) == 2
    assert payload["palette"][0]["hex"] != payload["palette"][1]["hex"]
    for index, entry in enumerate(payload["palette"]):
        assert entry["class"] == index
        assert entry["label"] is None
        assert len(entry["rgb"]) == 3
        assert entry["hex"].startswith("#") and len(entry["hex"]) == 7
    assert payload["mask"]["sha256"] == hashlib.sha256(
        np.asarray([[0, 0], [0, 1]], dtype=np.uint8).tobytes(order="C")
    ).hexdigest()


def test_invalid_shapes_nonfinite_and_metadata_are_rejected(tmp_path: Path) -> None:
    one_channel = np.zeros((1, 1, 2, 2), dtype=np.float32)
    with pytest.raises(wire.VisionError) as single:
        run_seg(
            tmp_path / "one-channel",
            one_channel,
            image_shape=(2, 2),
            output_layout="NCHW",
        )
    assert single.value.code in ("vision_model_unsupported", "vision_model_unconfigured")
    assert single.value.stage == "config"

    too_many = np.zeros((1, 257, 2, 2), dtype=np.float32)
    with pytest.raises(wire.VisionError) as many:
        run_seg(
            tmp_path / "many",
            too_many,
            image_shape=(2, 2),
            labels=None,
            palette=None,
            output_layout="NCHW",
        )
    assert many.value.code in ("vision_model_unsupported", "vision_model_unconfigured")
    assert many.value.stage == "config"

    wrong_layout = np.zeros((1, 4), dtype=np.float32)
    with pytest.raises(wire.VisionError) as layout:
        run_seg(
            tmp_path / "layout",
            wrong_layout,
            image_shape=(2, 2),
            output_layout="NC",
            labels=None,
            palette=None,
        )
    assert layout.value.code == "vision_model_unsupported"
    assert layout.value.stage == "config"

    nan_logits = np.zeros((1, 2, 2, 2), dtype=np.float32)
    nan_logits[0, 0, 0, 0] = np.nan
    with pytest.raises(wire.VisionError) as nan_error:
        run_seg(tmp_path / "nan", nan_logits, image_shape=(2, 2))
    assert nan_error.value.code in ("vision_worker_failed", "vision_model_unsupported")
    assert nan_error.value.stage in wire.STAGES

    with pytest.raises(wire.VisionError) as labels_error:
        run_seg(
            tmp_path / "labels",
            np.zeros((1, 2, 2, 2), dtype=np.float32),
            image_shape=(2, 2),
            labels="a\nb\nc\n",
        )
    assert labels_error.value.code == "vision_model_unconfigured"
    assert labels_error.value.stage == "config"

    with pytest.raises(wire.VisionError) as palette_error:
        run_seg(
            tmp_path / "palette",
            np.zeros((1, 2, 2, 2), dtype=np.float32),
            image_shape=(2, 2),
            palette="#000000\nnot-a-color\n",
        )
    assert palette_error.value.code == "vision_model_unconfigured"
    assert palette_error.value.stage == "config"

    with pytest.raises(wire.VisionError) as bg_error:
        run_seg(
            tmp_path / "bg",
            np.zeros((1, 2, 2, 2), dtype=np.float32),
            image_shape=(2, 2),
            params={"backgroundClass": 2},
        )
    assert bg_error.value.code == "vision_model_unconfigured"
    assert bg_error.value.stage == "config"

    with pytest.raises(wire.VisionError) as task_error:
        run_seg(
            tmp_path / "task",
            np.zeros((1, 2, 2, 2), dtype=np.float32),
            image_shape=(2, 2),
            task="classification",
        )
    assert task_error.value.code == "vision_model_unsupported"
    assert task_error.value.stage == "config"

    with pytest.raises(wire.VisionError) as role_error:
        run_seg(
            tmp_path / "role",
            np.zeros((1, 2, 2, 2), dtype=np.float32),
            image_shape=(2, 2),
            output_role="mask",
        )
    assert role_error.value.code == "vision_model_unsupported"
    assert role_error.value.stage == "config"
