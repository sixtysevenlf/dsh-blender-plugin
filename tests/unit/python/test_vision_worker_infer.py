# -*- coding: utf-8 -*-
"""RED tests for the generic worker infer pipeline, envelope and limits."""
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
    MAX_OUTPUT_BYTES,
    MAX_OUTPUT_ELEMENTS,
    ExecutionReceipt,
    LoadedModel,
    TensorInfo,
    execution_receipt,
)
from model_adapters import AdapterRegistry, AdapterSpec, ParamSpec  # noqa: E402
from model_adapters import common as adapter_common  # noqa: E402

EXECUTION_KEYS = ("backend", "engine", "target", "device", "provider", "dtype")
DEFAULT_RECEIPT = execution_receipt(
    backend="opencv",
    engine="opencv.dnn",
    target="cpu",
    device="cpu",
    provider=None,
    dtype="float32",
)


def structured_error(call, expected_code: str | None = None) -> wire.VisionError:
    with pytest.raises(wire.VisionError) as raised:
        call()
    error = raised.value
    payload = error.to_payload()
    assert isinstance(payload["code"], str) and payload["code"]
    assert error.stage in wire.STAGES
    assert isinstance(error.message, str) and error.message
    assert isinstance(error.details, dict)
    if expected_code is not None:
        assert error.code == expected_code
    return error


class StaticRunner:
    """Minimal descriptor-aware runner returning fixed outputs and receipt."""

    def __init__(self, outputs: dict, receipt: ExecutionReceipt | None = None):
        self.outputs = outputs
        self.receipt = receipt or DEFAULT_RECEIPT
        self.loaded_descriptor = None
        self.infer_calls: list[dict] = []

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
        self.infer_calls.append(
            {
                "loaded": loaded,
                "inputs": dict(inputs),
                "requested_outputs": list(requested_outputs) if requested_outputs is not None else None,
            }
        )
        selected = {
            name: self.outputs[name]
            for name in (requested_outputs or [item.name for item in loaded.outputs])
            if name in self.outputs
        }
        return selected, self.receipt

    def close(self, loaded=None):
        del loaded


def manifest_document(
    *,
    model_id: str = "fake-model",
    task: str = "fake_task",
    adapter_id: str = "fake.adapter",
    adapter_version: int = 1,
    outputs: list[dict] | None = None,
    params: dict | None = None,
) -> dict:
    return {
        "schemaVersion": 1,
        "id": model_id,
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "fake.onnx"},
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
            "outputs": outputs
            or [
                {
                    "name": "logits",
                    "dtype": "float32",
                    "layout": "NC",
                    "shape": [1, 2],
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
        "params": params or {},
        "assets": {"labels": "labels.txt"},
    }


def write_model(
    tmp_path: Path,
    *,
    model_id: str = "fake-model",
    manifest: dict | None = None,
) -> tuple[Path, Path, Path]:
    models = tmp_path / "models"
    directory = models / model_id
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "fake.onnx").write_bytes(b"fake-onnx")
    (directory / "labels.txt").write_text("cat\ndog\n", encoding="utf-8")
    path = directory / "model.json"
    path.write_text(
        json.dumps(manifest if manifest is not None else manifest_document(model_id=model_id)),
        encoding="utf-8",
    )
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home, path


def write_image(tmp_path: Path) -> Path:
    target = tmp_path / "image.png"
    assert cv2.imwrite(str(target), np.zeros((8, 8, 3), dtype=np.uint8))
    return target


def make_context(
    *,
    models: Path,
    home: Path,
    runner,
    registry: AdapterRegistry,
    model: str = "fake-model",
    revision: int = 7,
) -> dict:
    return {
        "home": str(home),
        "models_dir": str(models),
        "config": {
            "revision": revision,
            "model": model,
            "backend": "opencv",
            "device": "cpu",
            "python": "",
            "venv": "",
        },
        "runner": runner,
        "registry": registry,
        "log": lambda _message: None,
    }


def fake_adapter(
    *,
    calls: dict | None = None,
    artifact_path: str | None = None,
    preprocess_context: dict | None = None,
) -> AdapterSpec:
    record = calls if calls is not None else {}

    def preprocess(descriptor, request):
        record["preprocess"] = {
            "model": descriptor.id,
            "path": request.get("path"),
            "imageShape": None if request.get("image") is None else tuple(request["image"].shape),
        }
        return {"input": np.zeros((1, 3, 4, 4), dtype=np.float32)}, (
            preprocess_context if preprocess_context is not None else {"imageSize": [8, 8]}
        )

    def decode(descriptor, outputs, context, options):
        record["decode"] = {
            "roles": sorted(outputs),
            "options": dict(options),
            "context": dict(context),
        }
        if artifact_path is not None:
            return {
                "artifact": {
                    "path": artifact_path,
                    "mediaType": "application/octet-stream",
                    "bytes": 4,
                    "sha256": "0" * 64,
                    "elements": 1,
                    "dtype": "float32",
                    "shape": [1],
                    "truncated": False,
                }
            }
        return {
            "values": np.asarray(outputs["logits"]).tolist(),
            "topK": options.get("top_k"),
            "scale": options.get("scale"),
            "context": dict(context),
        }

    return AdapterSpec(
        id="fake.adapter",
        version=1,
        task="fake_task",
        input_roles=("image",),
        output_roles=("logits",),
        manifest_params={
            "scale": ParamSpec(kind="float", default=1.0, minimum=0.0, maximum=10.0)
        },
        request_options={
            "top_k": ParamSpec(kind="int", default=2, minimum=1, maximum=5)
        },
        preprocess=preprocess,
        decode=decode,
    )


def test_success_envelope_with_fake_adapter_and_runner(tmp_path: Path) -> None:
    calls: dict = {}
    registry = AdapterRegistry()
    registry.register(fake_adapter(calls=calls))
    models, home, _path = write_model(tmp_path, manifest=manifest_document(params={"scale": 1.5}))
    image_path = write_image(tmp_path)
    solver_output = np.array([[1.0, 2.0]], dtype=np.float32)
    runner = StaticRunner({"logits": solver_output})
    ctx = make_context(models=models, home=home, runner=runner, registry=registry)

    result = infer.run({"path": str(image_path), "options": {"top_k": 3}}, ctx)

    assert result["task"] == "fake_task"
    assert result["model"] == {
        "id": "fake-model",
        "version": "1.0.0",
        "format": "onnx",
        "adapter": {"id": "fake.adapter", "version": 1},
    }
    assert result["result"]["values"] == [[1.0, 2.0]]
    assert result["result"]["topK"] == 3
    assert result["result"]["scale"] == 1.5
    assert result["result"]["context"]["imageSize"] == [8, 8]
    assert result["result"]["context"]["home"] == str(home)
    assert tuple(result["execution"]) == EXECUTION_KEYS
    assert result["execution"] == {
        "backend": "opencv",
        "engine": "opencv.dnn",
        "target": "cpu",
        "device": "cpu",
        "provider": None,
        "dtype": "float32",
    }
    assert result["verification"]["level"] == "unverified"
    assert isinstance(result["verification"]["scope"], str) and result["verification"]["scope"]
    assert result["warnings"] == []
    assert result["receipt"]["revision"] == 7
    assert isinstance(result["receipt"]["elapsedMs"], (int, float))
    assert result["receipt"]["elapsedMs"] >= 0
    assert result["receipt"]["rawOutput"]["elements"] == 2
    assert result["receipt"]["rawOutput"]["bytes"] == 8
    assert result["receipt"]["limits"] == {
        "rawElements": MAX_OUTPUT_ELEMENTS,
        "rawBytes": MAX_OUTPUT_BYTES,
    }
    assert calls["preprocess"] == {
        "model": "fake-model",
        "path": str(image_path.resolve()),
        "imageShape": (8, 8, 3),
    }
    assert calls["decode"]["roles"] == ["logits"]
    assert calls["decode"]["options"] == {"scale": 1.5, "top_k": 3}
    assert calls["decode"]["context"]["imageSize"] == [8, 8]
    assert calls["decode"]["context"]["home"] == str(home)
    assert runner.loaded_descriptor is not None
    assert runner.loaded_descriptor.id == "fake-model"
    assert len(runner.infer_calls) == 1
    assert runner.infer_calls[0]["requested_outputs"] == ["logits"]
    sent = runner.infer_calls[0]["inputs"]
    assert set(sent) == {"input"}
    assert sent["input"].shape == (1, 3, 4, 4)
    assert sent["input"].dtype == np.float32
    json.dumps(result, ensure_ascii=False, allow_nan=False)


def test_unknown_adapter_is_a_structured_config_error(tmp_path: Path) -> None:
    models, home, _path = write_model(
        tmp_path,
        manifest=manifest_document(adapter_id="missing.adapter", adapter_version=2),
    )
    runner = StaticRunner({"logits": np.array([[1.0, 2.0]], dtype=np.float32)})
    ctx = make_context(models=models, home=home, runner=runner, registry=AdapterRegistry())
    error = structured_error(
        lambda: infer.run({"path": str(write_image(tmp_path))}, ctx),
        "vision_model_unsupported",
    )
    assert error.stage == "config"
    assert error.details["adapter"] == {"id": "missing.adapter", "version": 2}


def test_unknown_and_out_of_range_request_options_are_structured_input_errors(tmp_path: Path) -> None:
    registry = AdapterRegistry()
    registry.register(fake_adapter())
    models, home, _path = write_model(tmp_path)
    runner = StaticRunner({"logits": np.array([[1.0, 2.0]], dtype=np.float32)})
    ctx = make_context(models=models, home=home, runner=runner, registry=registry)
    image_path = str(write_image(tmp_path))

    unknown = structured_error(
        lambda: infer.run({"path": image_path, "options": {"bogus": 1}}, ctx),
        "vision_input_invalid",
    )
    assert unknown.stage == "input"
    assert unknown.details["field"] == "options.bogus"

    too_large = structured_error(
        lambda: infer.run({"path": image_path, "options": {"top_k": 99}}, ctx),
        "vision_input_invalid",
    )
    assert too_large.stage == "input"
    assert too_large.details["field"] == "options.top_k"

    not_integer = structured_error(
        lambda: infer.run({"path": image_path, "options": {"top_k": "3"}}, ctx),
        "vision_input_invalid",
    )
    assert not_integer.stage == "input"


def test_invalid_manifest_param_is_a_structured_config_error(tmp_path: Path) -> None:
    registry = AdapterRegistry()
    registry.register(fake_adapter())
    models, home, _path = write_model(
        tmp_path, manifest=manifest_document(params={"scale": 99.0})
    )
    runner = StaticRunner({"logits": np.array([[1.0, 2.0]], dtype=np.float32)})
    ctx = make_context(models=models, home=home, runner=runner, registry=registry)
    error = structured_error(
        lambda: infer.run({"path": str(write_image(tmp_path))}, ctx),
        "vision_model_unconfigured",
    )
    assert error.stage == "config"
    assert error.details["field"] == "params.scale"


def test_missing_runner_output_is_a_structured_failure(tmp_path: Path) -> None:
    registry = AdapterRegistry()
    registry.register(fake_adapter())
    models, home, _path = write_model(tmp_path)
    runner = StaticRunner({})
    ctx = make_context(models=models, home=home, runner=runner, registry=registry)
    error = structured_error(
        lambda: infer.run({"path": str(write_image(tmp_path))}, ctx),
        "vision_worker_failed",
    )
    assert error.stage == "vision"
    assert error.details["name"] == "logits"


def test_nan_runner_output_is_a_structured_failure(tmp_path: Path) -> None:
    registry = AdapterRegistry()
    registry.register(fake_adapter())
    models, home, _path = write_model(tmp_path)
    runner = StaticRunner(
        {"logits": np.array([[np.nan, 2.0]], dtype=np.float32)}
    )
    ctx = make_context(models=models, home=home, runner=runner, registry=registry)
    error = structured_error(
        lambda: infer.run({"path": str(write_image(tmp_path))}, ctx),
        "vision_worker_failed",
    )
    assert error.stage == "vision"
    assert error.details["reason"] == "non_finite"


def budget_manifest(dtype: str) -> dict:
    return manifest_document(
        model_id="budget-model",
        task="budget_task",
        adapter_id="budget.adapter",
        outputs=[
            {
                "name": "logits",
                "dtype": dtype,
                "layout": "NC",
                "shape": [1, {"min": 1, "max": 8_388_609}],
                "role": "logits",
            },
            {
                "name": "aux",
                "dtype": dtype,
                "layout": "NC",
                "shape": [1, {"min": 1, "max": 8_388_609}],
                "role": "aux",
            },
        ],
    )


def budget_adapter() -> AdapterSpec:
    def preprocess(_descriptor, _request):
        return {"input": np.zeros((1, 3, 4, 4), dtype=np.float32)}, {}

    def decode(_descriptor, _outputs, _context, _options):
        return {"ok": True}

    return AdapterSpec(
        id="budget.adapter",
        version=1,
        task="budget_task",
        input_roles=("image",),
        output_roles=("logits", "aux"),
        preprocess=preprocess,
        decode=decode,
    )


def run_budget_case(tmp_path: Path, dtype: str, sizes: tuple[int, int]) -> dict:
    registry = AdapterRegistry()
    registry.register(budget_adapter())
    models, home, _path = write_model(
        tmp_path, model_id="budget-model", manifest=budget_manifest(dtype)
    )
    np_dtype = np.dtype(dtype)
    runner = StaticRunner(
        {
            "logits": np.zeros((1, sizes[0]), dtype=np_dtype),
            "aux": np.zeros((1, sizes[1]), dtype=np_dtype),
        }
    )
    ctx = make_context(
        models=models, home=home, runner=runner, registry=registry, model="budget-model"
    )
    return infer.run({"path": str(write_image(tmp_path))}, ctx)


@pytest.mark.parametrize(
    ("dtype", "itemsize", "limits"),
    [
        ("float32", 4, (16_777_216, 67_108_864)),
        ("uint8", 1, (16_777_216, 67_108_864)),
    ],
)
def test_raw_output_aggregate_boundaries_accept_exact_and_reject_one_over(
    tmp_path: Path, dtype: str, itemsize: int, limits: tuple[int, int]
) -> None:
    max_elements, max_bytes = limits
    half = max_elements // 2
    result = run_budget_case(tmp_path, dtype, (half, half))
    assert result["result"] == {"ok": True}
    assert result["receipt"]["rawOutput"]["elements"] == max_elements
    assert result["receipt"]["rawOutput"]["bytes"] == max_elements * itemsize

    with pytest.raises(wire.VisionError) as raised:
        run_budget_case(tmp_path / "over", dtype, (half, half + 1))
    error = raised.value
    assert error.code == "vision_output_too_large"
    assert error.stage == "vision"
    assert error.details["task"] == "budget_task"
    assert error.details["elements"] == max_elements + 1
    assert error.details["bytes"] == (max_elements + 1) * itemsize
    assert error.details["maxElements"] == max_elements
    assert error.details["maxBytes"] == max_bytes
    if (max_elements + 1) * itemsize > max_bytes:
        assert error.details["limit"] == max_bytes
    else:
        assert error.details["limit"] == max_elements


def test_out_of_bounds_artifact_metadata_from_adapter_is_rejected(tmp_path: Path) -> None:
    outside = tmp_path / "outside.bin"
    registry = AdapterRegistry()
    registry.register(fake_adapter(artifact_path=str(outside)))
    models, home, _path = write_model(tmp_path)
    runner = StaticRunner({"logits": np.array([[1.0, 2.0]], dtype=np.float32)})
    ctx = make_context(models=models, home=home, runner=runner, registry=registry)
    error = structured_error(
        lambda: infer.run({"path": str(write_image(tmp_path))}, ctx),
        "vision_worker_failed",
    )
    assert error.stage == "vision"
    assert error.details["reason"] == "artifact_path_escape"
    assert not outside.exists()


def test_artifact_helper_writes_only_inside_allowed_directory(tmp_path: Path) -> None:
    models, home, path = write_model(tmp_path)
    descriptor = model_manifest.load_manifest(str(path), str(models))
    data = np.array([1.5, -2.0], dtype=np.float32)
    metadata = adapter_common.write_artifact(
        str(home),
        descriptor,
        data,
        suffix="f32",
        media_type="application/octet-stream",
    )
    artifacts_root = (home / "vision" / "artifacts").resolve()
    written = Path(metadata["path"]).resolve()
    assert written.is_relative_to(artifacts_root)
    assert metadata["mediaType"] == "application/octet-stream"
    assert metadata["bytes"] == data.nbytes
    assert metadata["elements"] == data.size
    assert metadata["dtype"] == "float32"
    assert metadata["shape"] == list(data.shape)
    assert metadata["truncated"] is False
    assert metadata["sha256"] == __import__("hashlib").sha256(data.tobytes()).hexdigest()
    assert written.read_bytes() == data.tobytes()

    with pytest.raises(wire.VisionError) as raised:
        adapter_common.write_artifact(
            str(home),
            "../escape",
            data,
            suffix="f32",
            media_type="application/octet-stream",
        )
    escaped = raised.value
    assert isinstance(escaped.code, str) and escaped.code
    assert escaped.stage in wire.STAGES
    assert not (tmp_path / "escape").exists()
    assert not (home / "vision" / "escape.f32").exists()


def test_artifact_helper_checks_budget_before_writing(tmp_path: Path) -> None:
    models, home, path = write_model(tmp_path)
    descriptor = model_manifest.load_manifest(str(path), str(models))
    exact = np.zeros(MAX_OUTPUT_ELEMENTS, dtype=np.uint8)
    metadata = adapter_common.write_artifact(
        str(home),
        descriptor,
        exact,
        suffix="bin",
        media_type="application/octet-stream",
    )
    assert metadata["elements"] == MAX_OUTPUT_ELEMENTS
    assert metadata["bytes"] == MAX_OUTPUT_ELEMENTS
    del exact

    over = np.zeros(MAX_OUTPUT_ELEMENTS + 1, dtype=np.uint8)
    with pytest.raises(wire.VisionError) as raised:
        adapter_common.write_artifact(
            str(home),
            descriptor,
            over,
            suffix="bin",
            media_type="application/octet-stream",
        )
    error = raised.value
    assert error.code == "vision_output_too_large"
    assert error.stage == "vision"
    assert error.details["maxElements"] == MAX_OUTPUT_ELEMENTS
    assert error.details["maxBytes"] == MAX_OUTPUT_BYTES
    del over

    over_bytes = np.zeros(MAX_OUTPUT_ELEMENTS + 1, dtype=np.float32)
    before = sorted((home / "vision" / "artifacts").rglob("*"))
    with pytest.raises(wire.VisionError) as raised_bytes:
        adapter_common.write_artifact(
            str(home),
            descriptor,
            over_bytes,
            suffix="f32",
            media_type="application/octet-stream",
        )
    assert raised_bytes.value.code == "vision_output_too_large"
    assert raised_bytes.value.details["limit"] == MAX_OUTPUT_BYTES
    assert sorted((home / "vision" / "artifacts").rglob("*")) == before
