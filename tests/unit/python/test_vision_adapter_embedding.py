# -*- coding: utf-8 -*-
"""RED tests for embedding.pooled_vector@1 (inline/artifact/failure bounds)."""
from __future__ import annotations

import hashlib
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
    MAX_OUTPUT_BYTES,
    MAX_OUTPUT_ELEMENTS,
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
    def __init__(self, features: np.ndarray):
        self.features = features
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
        del loaded, inputs
        self.calls += 1
        name = requested_outputs[0] if requested_outputs else "features"
        return {name: self.features}, DEFAULT_RECEIPT

    def close(self, loaded=None):
        del loaded


def make_descriptor(
    *,
    dimension: int = 5,
    max_dimension: int | None = None,
    layout: str = "NC",
    dtype: str = "float32",
    task: str = "embedding",
    output_role: str = "embedding",
    normalize: bool = False,
) -> model_manifest.ModelDescriptor:
    high = max_dimension if max_dimension is not None else dimension
    if layout == "NC":
        shape = (
            model_manifest.ShapeDim(1, 1),
            model_manifest.ShapeDim(dimension, high),
        )
    elif layout in ("N", "1D"):
        shape = (model_manifest.ShapeDim(dimension, high),)
    elif layout == "2D":
        shape = (
            model_manifest.ShapeDim(1, 1),
            model_manifest.ShapeDim(dimension, high),
        )
    else:
        shape = (
            model_manifest.ShapeDim(1, 1),
            model_manifest.ShapeDim(dimension, high),
        )
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id="embedding-model",
        version="1.0.0",
        format="onnx",
        task=task,
        adapter_id="embedding.pooled_vector",
        adapter_version=1,
        manifest_path=None,
        directory=".",
        files={"model": "embedding.onnx"},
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
                name="features",
                dtype=dtype,
                layout=layout,
                shape=shape,
                role=output_role,
            ),
        ),
        preprocess={},
        params={"normalizeL2": normalize},
        requires={},
        source="manifest",
    )


def write_model(
    tmp_path: Path,
    *,
    dimension: int,
    normalize: bool = False,
) -> tuple[Path, Path]:
    models = tmp_path / "models"
    directory = models / "embedding-model"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "embedding.onnx").write_bytes(b"fake-onnx")
    manifest = {
        "schemaVersion": 1,
        "id": "embedding-model",
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "embedding.onnx"},
        "task": "embedding",
        "adapter": {"id": "embedding.pooled_vector", "version": 1},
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
                    "name": "features",
                    "dtype": "float32",
                    "layout": "NC",
                    "shape": [1, dimension],
                    "role": "embedding",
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
        "params": {"normalizeL2": normalize},
    }
    (directory / "model.json").write_text(json.dumps(manifest), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home


def run_pipeline(
    tmp_path: Path,
    values: np.ndarray,
    *,
    manifest_normalize: bool = False,
    options: dict | None = None,
) -> tuple[dict, StaticRunner]:
    array = np.asarray(values, dtype=np.float32)
    if array.ndim == 1:
        array = array[None, :]
    models, home = write_model(
        tmp_path,
        dimension=int(array.shape[1]),
        normalize=manifest_normalize,
    )
    image = tmp_path / "image.png"
    assert cv2.imwrite(str(image), np.zeros((8, 8, 3), dtype=np.uint8))
    runner = StaticRunner(array)
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {
            "revision": 4,
            "model": "embedding-model",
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


def structured_error(call, expected_code: str | None = None) -> wire.VisionError:
    with pytest.raises(wire.VisionError) as raised:
        call()
    error = raised.value
    assert isinstance(error.code, str) and error.code
    assert error.stage in wire.STAGES
    assert isinstance(error.details, dict)
    if expected_code is not None:
        assert error.code == expected_code
    return error


def test_inline_default_returns_complete_values_and_no_artifact(tmp_path: Path) -> None:
    result, runner = run_pipeline(tmp_path, np.array([3.0, 4.0, 0.0, 0.0, 0.0]))
    assert result["task"] == "embedding"
    assert result["model"]["adapter"] == {
        "id": "embedding.pooled_vector",
        "version": 1,
    }
    payload = result["result"]
    assert payload["dimension"] == 5
    assert payload["normalized"] is False
    assert payload["mode"] == "inline"
    assert payload["truncated"] is False
    assert payload["values"] == [3.0, 4.0, 0.0, 0.0, 0.0]
    assert "artifact" not in payload
    assert "detections" not in payload
    assert "logits" not in payload
    assert runner.calls == 1
    assert not (tmp_path / "home" / "vision" / "artifacts").exists()
    json.dumps(result, allow_nan=False)


def test_l2_normalization_from_manifest_and_request_override(tmp_path: Path) -> None:
    manifest_result, _ = run_pipeline(
        tmp_path / "manifest",
        np.array([3.0, 4.0, 0.0]),
        manifest_normalize=True,
    )
    payload = manifest_result["result"]
    assert payload["normalized"] is True
    assert payload["values"] == pytest.approx([0.6, 0.8, 0.0], abs=1e-6)
    assert sum(v * v for v in payload["values"]) == pytest.approx(1.0, abs=1e-5)

    request_result, _ = run_pipeline(
        tmp_path / "request",
        np.array([0.0, 0.0, 5.0]),
        manifest_normalize=False,
        options={"normalizeL2": True},
    )
    assert request_result["result"]["normalized"] is True
    assert request_result["result"]["values"] == pytest.approx([0.0, 0.0, 1.0], abs=1e-6)

    disabled_result, _ = run_pipeline(
        tmp_path / "disabled",
        np.array([3.0, 4.0, 0.0]),
        manifest_normalize=True,
        options={"normalizeL2": False},
    )
    assert disabled_result["result"]["normalized"] is False
    assert disabled_result["result"]["values"] == pytest.approx([3.0, 4.0, 0.0], abs=1e-6)


def test_zero_norm_is_a_structured_failure(tmp_path: Path) -> None:
    with pytest.raises(wire.VisionError) as raised:
        run_pipeline(
            tmp_path,
            np.zeros(4, dtype=np.float32),
            manifest_normalize=True,
        )
    error = raised.value
    assert error.code == "vision_worker_failed"
    assert error.stage in wire.STAGES
    assert error.details["reason"] == "zero_norm"


def test_nan_missing_role_and_dimension_mismatch_are_structured_failures(tmp_path: Path) -> None:
    from model_adapters import embedding  # noqa: PLC0415

    descriptor = make_descriptor(dimension=5)
    with pytest.raises(wire.VisionError) as raised:
        embedding.decode(
            descriptor,
            {"embedding": np.array([[np.nan, 1.0, 2.0, 3.0, 4.0]], dtype=np.float32)},
            {"home": str(tmp_path)},
            {"normalizeL2": False},
        )
    assert isinstance(raised.value.code, str) and raised.value.code
    assert raised.value.stage in wire.STAGES

    missing = structured_error(
        lambda: embedding.decode(
            descriptor,
            {"other": np.zeros((1, 5), dtype=np.float32)},
            {"home": str(tmp_path)},
            {"normalizeL2": False},
        )
    )
    assert missing.code == "vision_worker_failed"

    mismatch = structured_error(
        lambda: embedding.decode(
            descriptor,
            {"embedding": np.zeros((1, 4), dtype=np.float32)},
            {"home": str(tmp_path)},
            {"normalizeL2": False},
        )
    )
    assert mismatch.code == "vision_model_unsupported"
    assert mismatch.stage == "config"

    with pytest.raises(wire.VisionError) as wrong_task:
        embedding.decode(
            make_descriptor(dimension=5, task="classification"),
            {"embedding": np.zeros((1, 5), dtype=np.float32)},
            {"home": str(tmp_path)},
            {"normalizeL2": False},
        )
    assert wrong_task.value.code == "vision_model_unsupported"
    assert wrong_task.value.stage == "config"

    with pytest.raises(wire.VisionError) as bad_role:
        embedding.decode(
            make_descriptor(dimension=5, output_role="logits"),
            {"embedding": np.zeros((1, 5), dtype=np.float32)},
            {"home": str(tmp_path)},
            {"normalizeL2": False},
        )
    assert bad_role.value.code == "vision_model_unsupported"
    assert bad_role.value.stage == "config"


def test_inline_threshold_boundary_4096_inline_and_4097_artifact(tmp_path: Path) -> None:
    values_4096 = np.zeros(4096, dtype=np.float32)
    values_4096[0] = 1.0
    inline, _ = run_pipeline(tmp_path / "inline", values_4096)
    assert inline["result"]["mode"] == "inline"
    assert inline["result"]["dimension"] == 4096
    assert inline["result"]["truncated"] is False
    assert len(inline["result"]["values"]) == 4096
    assert "artifact" not in inline["result"]

    values_4097 = np.arange(4097, dtype=np.float32)
    artifact_result, _ = run_pipeline(tmp_path / "artifact", values_4097)
    payload = artifact_result["result"]
    assert payload["mode"] == "artifact"
    assert payload["dimension"] == 4097
    assert payload["normalized"] is False
    assert payload["truncated"] is False
    assert "values" not in payload
    artifact = payload["artifact"]
    expected_bytes = np.asarray(values_4097, dtype="<f4").tobytes()
    assert artifact["bytes"] == len(expected_bytes) == 4097 * 4
    assert artifact["elements"] == 4097
    assert artifact["dtype"] == "float32"
    assert artifact["shape"] == [4097]
    assert artifact["truncated"] is False
    assert artifact["mediaType"] == "application/octet-stream"
    assert artifact["sha256"] == hashlib.sha256(expected_bytes).hexdigest()
    written = Path(artifact["path"]).resolve()
    home = (tmp_path / "artifact" / "home").resolve()
    assert written.is_relative_to((home / "vision" / "artifacts").resolve())
    assert written.read_bytes() == expected_bytes


def test_nchw_singleton_layout_is_accepted_as_one_vector(tmp_path: Path) -> None:
    from model_adapters import embedding  # noqa: PLC0415

    descriptor = make_descriptor(dimension=4, layout="NCHW")
    array = np.arange(4, dtype=np.float32).reshape(1, 4, 1, 1)
    result = embedding.decode(
        descriptor,
        {"embedding": array},
        {"home": str(tmp_path)},
        {"normalizeL2": False},
    )
    assert result["dimension"] == 4
    assert result["mode"] == "inline"
    assert result["values"] == [0.0, 1.0, 2.0, 3.0]

    bad = np.zeros((1, 4, 2, 1), dtype=np.float32)
    with pytest.raises(wire.VisionError) as raised:
        embedding.decode(
            descriptor,
            {"embedding": bad},
            {"home": str(tmp_path)},
            {"normalizeL2": False},
        )
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.stage == "config"


def test_raw_output_budget_boundaries_exact_and_over_with_no_partial_artifact(
    tmp_path: Path,
) -> None:
    from model_adapters import embedding  # noqa: PLC0415

    descriptor = make_descriptor(
        dimension=1,
        max_dimension=MAX_OUTPUT_ELEMENTS + 1,
    )
    exact = np.zeros(MAX_OUTPUT_ELEMENTS, dtype=np.float32)
    exact_home = tmp_path / "exact-home"
    exact_home.mkdir(parents=True)
    exact_result = embedding.decode(
        descriptor,
        {"embedding": exact[None, :]},
        {"home": str(exact_home)},
        {"normalizeL2": False},
    )
    assert exact_result["mode"] == "artifact"
    assert exact_result["dimension"] == MAX_OUTPUT_ELEMENTS
    artifact = exact_result["artifact"]
    assert artifact["elements"] == MAX_OUTPUT_ELEMENTS
    assert artifact["bytes"] == MAX_OUTPUT_BYTES == MAX_OUTPUT_ELEMENTS * 4
    assert Path(artifact["path"]).is_file()
    exact_path = Path(artifact["path"])
    del exact

    over = np.zeros(MAX_OUTPUT_ELEMENTS + 1, dtype=np.float32)
    over_home = tmp_path / "over-home"
    over_home.mkdir(parents=True)
    error = structured_error(
        lambda: embedding.decode(
            descriptor,
            {"embedding": over[None, :]},
            {"home": str(over_home)},
            {"normalizeL2": False},
        ),
        "vision_output_too_large",
    )
    assert error.stage == "vision"
    assert error.details["elements"] == MAX_OUTPUT_ELEMENTS + 1
    assert error.details["bytes"] == (MAX_OUTPUT_ELEMENTS + 1) * 4
    assert error.details["maxElements"] == MAX_OUTPUT_ELEMENTS
    assert error.details["maxBytes"] == MAX_OUTPUT_BYTES
    assert error.details["limit"] == MAX_OUTPUT_BYTES
    artifacts_root = over_home / "vision" / "artifacts"
    assert not artifacts_root.exists() or not list(artifacts_root.rglob("*"))
    assert exact_path.is_file()
