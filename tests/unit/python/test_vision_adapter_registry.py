# -*- coding: utf-8 -*-
"""Contract tests for the versioned task-adapter registry and base types."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import model_manifest  # noqa: E402
from model_adapters import (  # noqa: E402
    AdapterRegistry,
    AdapterSpec,
    ParamSpec,
    execution_block,
    input_invalid,
    output_too_large,
    unconfigured,
    unsupported,
)
from protocol import VisionError  # noqa: E402


def descriptor(
    *,
    adapter_id: str = "classification.topk",
    adapter_version: int = 1,
    task: str = "classification",
    input_role: str = "image",
    output_role: str = "logits",
    params: dict | None = None,
) -> model_manifest.ModelDescriptor:
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id="mobilenet-v2",
        version="1.0.0",
        format="onnx",
        task=task,
        adapter_id=adapter_id,
        adapter_version=adapter_version,
        manifest_path=None,
        directory=".",
        files={"model": "mobilenetv2.onnx"},
        assets={},
        inputs=(
            model_manifest.TensorContract(
                name="input",
                dtype="float32",
                layout="NCHW",
                shape=(
                    model_manifest.ShapeDim(1, 1),
                    model_manifest.ShapeDim(3, 3),
                    model_manifest.ShapeDim(224, 224),
                    model_manifest.ShapeDim(224, 224),
                ),
                role=input_role,
            ),
        ),
        outputs=(
            model_manifest.TensorContract(
                name="logits",
                dtype="float32",
                layout="NC",
                shape=(
                    model_manifest.ShapeDim(1, 1),
                    model_manifest.ShapeDim(1000, 1000),
                ),
                role=output_role,
            ),
        ),
        preprocess={},
        params=params if params is not None else {},
        requires={},
        source="manifest",
    )


def make_spec(adapter_id: str = "classification.topk", version: int = 1) -> AdapterSpec:
    return AdapterSpec(
        id=adapter_id,
        version=version,
        task="classification",
        input_roles=("image",),
        output_roles=("logits",),
        manifest_params={
            "topK": ParamSpec("int", default=5, minimum=1, maximum=50),
            "normalize": ParamSpec("bool", default=False),
        },
        request_options={"topK": ParamSpec("int", default=5, minimum=1, maximum=50)},
        preprocess=lambda _descriptor, _request: ({}, {}),
        decode=lambda _descriptor, _outputs, _context, _options: {},
    )


def test_registry_lookup_by_id_and_version():
    registry = AdapterRegistry()
    spec = make_spec()
    registry.register(spec)
    assert registry.get("classification.topk", 1) is spec
    assert registry.list_registered() == [
        {"id": "classification.topk", "version": 1, "task": "classification"}
    ]


def test_duplicate_registration_conflicts():
    registry = AdapterRegistry()
    registry.register(make_spec())
    with pytest.raises(ValueError):
        registry.register(make_spec())


@pytest.mark.parametrize(
    ("adapter_id", "version"),
    [
        ("optical.flow", 1),
        ("classification.topk", 2),
        ("classification.topk", 0),
    ],
)
def test_unknown_adapter_or_version_is_unsupported_with_registry_listing(adapter_id, version):
    registry = AdapterRegistry()
    registry.register(make_spec())
    with pytest.raises(VisionError) as raised:
        registry.get(adapter_id, version)
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.stage == "config"
    details = raised.value.details
    assert details["adapter"] == {"id": adapter_id, "version": version}
    assert {"id": "classification.topk", "version": 1, "task": "classification"} in details[
        "registered"
    ]


def test_resolve_manifest_checks_task_roles_and_manifest_params():
    registry = AdapterRegistry()
    spec = make_spec()
    registry.register(spec)
    resolved, params = registry.resolve_manifest(
        descriptor(params={"topK": 3, "normalize": True})
    )
    assert resolved is spec
    assert params == {"topK": 3, "normalize": True}

    with pytest.raises(VisionError) as raised:
        registry.resolve_manifest(descriptor(task="object_detection"))
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["field"] == "task"

    with pytest.raises(VisionError) as raised:
        registry.resolve_manifest(descriptor(input_role="mask"))
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["field"] == "io.inputs[0].role"

    with pytest.raises(VisionError) as raised:
        registry.resolve_manifest(descriptor(params={"topK": 51}))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["field"] == "params.topK"

    with pytest.raises(VisionError) as raised:
        registry.resolve_manifest(descriptor(params={"unknown": 1}))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["field"] == "params.unknown"

    with pytest.raises(VisionError) as raised:
        registry.resolve_manifest(descriptor(params={"topK": True}))
    assert raised.value.code == "vision_model_unconfigured"


def test_resolve_request_rejects_unknown_or_out_of_range_options():
    registry = AdapterRegistry()
    spec = make_spec()
    registry.register(spec)
    assert registry.resolve_request(spec, {}) == {"topK": 5}
    assert registry.resolve_request(spec, {"topK": 10}) == {"topK": 10}
    for bad in ({"topK": 0}, {"topK": 51}, {"topK": 1.5}, {"topK": True}, {"extra": 1}):
        with pytest.raises(VisionError) as raised:
            registry.resolve_request(spec, bad)
        assert raised.value.code == "vision_input_invalid"
        assert raised.value.stage == "input"


def test_validation_never_calls_preprocess_or_decode():
    calls: list[str] = []

    def preprocess(_descriptor, _request):
        calls.append("preprocess")
        return ({}, {})

    def decode(_descriptor, _outputs, _context, _options):
        calls.append("decode")
        return {}

    registry = AdapterRegistry()
    spec = AdapterSpec(
        id="classification.topk",
        version=1,
        task="classification",
        input_roles=("image",),
        output_roles=("logits",),
        manifest_params={"topK": ParamSpec("int", default=5, minimum=1, maximum=50)},
        request_options={},
        preprocess=preprocess,
        decode=decode,
    )
    registry.register(spec)
    registry.resolve_manifest(descriptor(params={"topK": 5}))
    registry.resolve_request(spec, {})
    with pytest.raises(VisionError):
        registry.resolve_manifest(descriptor(params={"topK": 99}))
    with pytest.raises(VisionError):
        registry.resolve_request(spec, {"unknown": 1})
    assert calls == []


def test_execution_block_and_error_helpers_match_design_codes():
    opencv = execution_block(
        backend="opencv",
        engine="opencv.dnn",
        target="cpu",
        device="cpu",
        provider=None,
        dtype="float32",
    )
    assert list(opencv) == ["backend", "engine", "target", "device", "provider", "dtype"]
    assert opencv["provider"] is None

    ort = execution_block(
        backend="onnxruntime",
        engine="onnxruntime",
        target=None,
        device="gpu:0",
        provider="CUDAExecutionProvider",
        dtype="float32",
    )
    assert ort["target"] is None
    assert ort["provider"] == "CUDAExecutionProvider"

    with pytest.raises(VisionError) as raised:
        execution_block(
            backend="opencv",
            engine="opencv.dnn",
            target="cpu",
            device="cpu",
            provider="",
            dtype="float32",
        )
    assert raised.value.code == "vision_input_invalid"

    for helper, code, stage in [
        (unsupported, "vision_model_unsupported", "config"),
        (unconfigured, "vision_model_unconfigured", "config"),
        (input_invalid, "vision_input_invalid", "input"),
    ]:
        error = helper("bad")
        assert isinstance(error, VisionError)
        assert error.code == code
        assert error.stage == stage

    too_large = output_too_large("too big", {"task": "embedding", "elements": 16_777_217})
    assert isinstance(too_large, VisionError)
    assert too_large.code == "vision_output_too_large"
    assert too_large.details["elements"] == 16_777_217
