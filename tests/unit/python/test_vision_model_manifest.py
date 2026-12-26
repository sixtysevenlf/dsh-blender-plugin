# -*- coding: utf-8 -*-
"""Contract tests for the pure-JSON model.json v1 manifest and legacy bridge."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import model_manifest  # noqa: E402
from protocol import VisionError  # noqa: E402


def base_manifest(model_id: str = "mobilenet-v2") -> dict:
    return {
        "schemaVersion": 1,
        "id": model_id,
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "mobilenetv2.onnx"},
        "task": "classification",
        "adapter": {"id": "classification.topk", "version": 1},
        "io": {
            "inputs": [
                {
                    "name": "input",
                    "dtype": "float32",
                    "layout": "NCHW",
                    "shape": [1, 3, 224, 224],
                    "role": "image",
                }
            ],
            "outputs": [
                {
                    "name": "logits",
                    "dtype": "float32",
                    "layout": "NC",
                    "shape": [1, 1000],
                    "role": "logits",
                }
            ],
        },
        "preprocess": {
            "resize": {"width": 224, "height": 224, "mode": "stretch"},
            "color": "rgb",
            "mean": [0.485, 0.456, 0.406],
            "std": [0.229, 0.224, 0.225],
            "layout": "NCHW",
            "dtype": "float32",
        },
        "params": {"topK": 5},
        "assets": {"labels": "labels.txt"},
        "requires": {
            "engine": ["opencv.dnn"],
            "backend": ["opencv"],
            "target": ["cpu"],
            "platforms": ["win32-x64", "linux-x64"],
            "dtype": "float32",
        },
    }


def write_files(directory: Path, manifest: dict | None = None, *, labels: bool = True) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "mobilenetv2.onnx").write_bytes(b"fake-onnx")
    if labels:
        (directory / "labels.txt").write_text("cat\ndog\n", encoding="utf-8")
    path = directory / "model.json"
    path.write_text(
        json.dumps(manifest if manifest is not None else base_manifest(), ensure_ascii=False),
        encoding="utf-8",
    )
    return path


def manifest_error(tmp_path: Path, manifest: dict, *, labels: bool = True) -> VisionError:
    path = write_files(tmp_path / "model", manifest, labels=labels)
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path))
    return raised.value


def test_v1_hard_limit_constants_are_exact():
    assert model_manifest.MANIFEST_FILENAME == "model.json"
    assert model_manifest.MAX_MANIFEST_BYTES == 262_144
    assert model_manifest.MAX_REFERENCED_FILES == 32
    assert model_manifest.MAX_REFERENCED_FILE_BYTES == 4_294_967_296
    assert model_manifest.MAX_TOTAL_REFERENCED_BYTES == 8_589_934_592
    assert model_manifest.MAX_MODEL_CANDIDATES == 256


def test_valid_classification_manifest_is_normalized(tmp_path):
    path = write_files(tmp_path / "models" / "mobilenet-v2")
    descriptor = model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert descriptor.id == "mobilenet-v2"
    assert descriptor.version == "1.0.0"
    assert descriptor.format == "onnx"
    assert descriptor.task == "classification"
    assert descriptor.adapter_id == "classification.topk"
    assert descriptor.adapter_version == 1
    assert descriptor.source == "manifest"
    assert descriptor.schema_version == 1
    assert descriptor.manifest_path == str(path.resolve())
    assert descriptor.directory == str((tmp_path / "models" / "mobilenet-v2").resolve())
    assert descriptor.files["model"] == str((path.parent / "mobilenetv2.onnx").resolve())
    assert descriptor.assets["labels"] == str((path.parent / "labels.txt").resolve())
    assert descriptor.params == {"topK": 5}
    assert len(descriptor.inputs) == 1
    image = descriptor.inputs[0]
    assert (image.name, image.dtype, image.layout, image.role) == (
        "input",
        "float32",
        "NCHW",
        "image",
    )
    assert image.shape == ((1, 1), (3, 3), (224, 224), (224, 224))
    assert descriptor.outputs[0].role == "logits"
    assert descriptor.outputs[0].shape == ((1, 1), (1000, 1000))
    assert descriptor.preprocess["resize"]["width"] == 224
    assert descriptor.requires["target"] == ["cpu"]


def test_unknown_adapter_is_left_to_the_registry(tmp_path):
    manifest = base_manifest()
    manifest["adapter"] = {"id": "optical.flow", "version": 7}
    path = write_files(tmp_path / "models" / "custom", manifest)
    descriptor = model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert descriptor.adapter_id == "optical.flow"
    assert descriptor.adapter_version == 7


@pytest.mark.parametrize(
    "mutate",
    [
        lambda m: m.update(schemaVersion=2),
        lambda m: m.update(schemaVersion=True),
        lambda m: m.update(unknownField=1),
        lambda m: m.pop("files"),
        lambda m: m.pop("adapter"),
        lambda m: m.update(id="../escape"),
        lambda m: m.update(version=""),
        lambda m: m.update(format=""),
        lambda m: m.update(task="Bad Task"),
        lambda m: m["adapter"].update(version=0),
        lambda m: m["adapter"].update(extra=True),
        lambda m: m["io"]["inputs"][0].update(dtype="complex64"),
        lambda m: m["io"]["inputs"][0].update(layout="BOGUS"),
        lambda m: m["io"]["inputs"][0].update(shape=[1, 3, 0, 224]),
        lambda m: m["io"]["inputs"][0].update(shape=[1, 3, {"min": 5, "max": 2}]),
        lambda m: m["io"]["inputs"][0].update(extra="x"),
        lambda m: m["io"]["inputs"].clear(),
        lambda m: m["preprocess"]["resize"].update(width=0),
        lambda m: m["preprocess"].update(unknown=1),
        lambda m: m["preprocess"].update(mean=[0.0, 0.0]),
        lambda m: m["preprocess"].update(std=[0.0, 1.0, 1.0]),
        lambda m: m["params"].update(topK=1e300),
        lambda m: m["params"].update(nested=[1, 2]),
        lambda m: m["params"].update(big="x" * 257),
        lambda m: m["requires"].update(unknown="x"),
    ],
)
def test_malformed_or_unknown_manifest_fields_are_unconfigured(tmp_path, mutate):
    manifest = base_manifest()
    mutate(manifest)
    error = manifest_error(tmp_path, manifest)
    assert error.code == "vision_model_unconfigured"
    assert error.stage == "config"


@pytest.mark.parametrize(
    "mutate",
    [
        lambda m: m.update(script="adapter.py"),
        lambda m: m.update(module="my_adapter"),
        lambda m: m["params"].update(module="my_adapter"),
        lambda m: m["params"].update(url="https://example.com/model.onnx"),
        lambda m: m["requires"].update(engine=["https://example.com/model.onnx"]),
    ],
)
def test_script_module_and_url_are_rejected_everywhere(tmp_path, mutate):
    manifest = base_manifest()
    mutate(manifest)
    error = manifest_error(tmp_path, manifest)
    assert error.code == "vision_model_unconfigured"


def test_duplicate_json_key_is_unconfigured(tmp_path):
    manifest = base_manifest()
    text = json.dumps(manifest, ensure_ascii=False).replace(
        '"task": "classification"', '"task": "classification", "task": "object_detection"'
    )
    directory = tmp_path / "model"
    directory.mkdir()
    (directory / "mobilenetv2.onnx").write_bytes(b"fake-onnx")
    (directory / "labels.txt").write_text("cat\n", encoding="utf-8")
    path = directory / "model.json"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path))
    assert raised.value.code == "vision_model_unconfigured"


@pytest.mark.parametrize(
    "bad_path",
    [
        "../outside.onnx",
        "sub/../../outside.onnx",
        "/absolute.onnx",
        "C:\\windows\\absolute.onnx",
        "https://example.com/model.onnx",
        "",
        "nul\x00byte.onnx",
        "./sub//deep.onnx",
        "sub/./model.onnx",
        "sub\\model.onnx",
    ],
)
def test_referenced_path_must_be_contained_relative_path(tmp_path, bad_path):
    manifest = base_manifest()
    manifest["files"] = {"model": bad_path}
    error = manifest_error(tmp_path, manifest, labels=False)
    assert error.code == "vision_model_unconfigured"
    assert error.details.get("field", "").startswith("files")


def test_symlink_referenced_file_is_rejected(tmp_path, monkeypatch):
    path = write_files(tmp_path / "models" / "model")
    target = str((path.parent / "mobilenetv2.onnx").resolve())

    def fake_is_symlink(candidate: str) -> bool:
        return os.path.abspath(candidate) == target

    monkeypatch.setattr(model_manifest, "_is_symlink", fake_is_symlink)
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details.get("field", "").startswith("files")


def test_missing_referenced_file_is_unconfigured(tmp_path):
    path = write_files(tmp_path / "models" / "model")
    (path.parent / "mobilenetv2.onnx").unlink()
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["field"] == "files.model"


def test_missing_and_malformed_labels_are_unconfigured(tmp_path):
    path = write_files(tmp_path / "models" / "model")
    (path.parent / "labels.txt").unlink()
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["field"] == "assets.labels"

    (path.parent / "labels.txt").write_text("cat\n\n", encoding="utf-8")
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["field"] == "assets.labels"


def test_manifest_file_size_boundary_is_exact(tmp_path):
    directory = tmp_path / "models" / "model"
    directory.mkdir(parents=True)
    (directory / "mobilenetv2.onnx").write_bytes(b"fake-onnx")
    (directory / "labels.txt").write_text("cat\n", encoding="utf-8")
    raw = json.dumps(base_manifest(), ensure_ascii=False).encode("utf-8")
    limit = model_manifest.MAX_MANIFEST_BYTES
    assert len(raw) < limit

    exact = raw + b" " * (limit - len(raw))
    assert len(exact) == limit
    path = directory / "model.json"
    path.write_bytes(exact)
    descriptor = model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert descriptor.id == "mobilenet-v2"

    path.write_bytes(exact + b" ")
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["actual"] == limit + 1
    assert raised.value.details["limit"] == limit


def test_referenced_file_count_boundary_is_exact(tmp_path):
    manifest = base_manifest()
    manifest["assets"] = {}
    roles = ["part%02d" % index for index in range(31)]
    manifest["files"] = {"model": "mobilenetv2.onnx"}
    for role in roles:
        manifest["files"][role] = role + ".bin"
    directory = tmp_path / "models" / "model"
    directory.mkdir(parents=True)
    for name in ["mobilenetv2.onnx"] + [role + ".bin" for role in roles]:
        (directory / name).write_bytes(b"x")
    path = directory / "model.json"

    path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    descriptor = model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert len(descriptor.files) == 32

    manifest["files"]["part31"] = "part31.bin"
    (directory / "part31.bin").write_bytes(b"x")
    path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["actual"] == 33
    assert raised.value.details["limit"] == 32


def test_referenced_file_and_total_size_boundaries_are_exact(tmp_path, monkeypatch):
    manifest = base_manifest()
    manifest["assets"] = {}
    manifest["files"] = {
        "model": "mobilenetv2.onnx",
        "weights": "weights.bin",
        "config": "config.json",
    }
    directory = tmp_path / "models" / "model"
    directory.mkdir(parents=True)
    for name in manifest["files"].values():
        (directory / name).write_bytes(b"x")
    path = directory / "model.json"
    path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")

    real_size = model_manifest._regular_file_size
    sizes = {
        "mobilenetv2.onnx": model_manifest.MAX_REFERENCED_FILE_BYTES,
        "weights.bin": model_manifest.MAX_REFERENCED_FILE_BYTES - 1,
        "config.json": 1,
    }

    def fake_size(candidate: str) -> int:
        name = Path(candidate).name
        if name in sizes:
            return sizes[name]
        return real_size(candidate)

    monkeypatch.setattr(model_manifest, "_regular_file_size", fake_size)

    # 4 GiB + (4 GiB - 1) + 1 == 8 GiB total: exactly at both hard limits is valid.
    descriptor = model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert descriptor.files["model"].endswith("mobilenetv2.onnx")

    sizes["mobilenetv2.onnx"] = model_manifest.MAX_REFERENCED_FILE_BYTES + 1
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["actual"] == model_manifest.MAX_REFERENCED_FILE_BYTES + 1
    assert raised.value.details["limit"] == model_manifest.MAX_REFERENCED_FILE_BYTES

    sizes["mobilenetv2.onnx"] = model_manifest.MAX_REFERENCED_FILE_BYTES
    sizes["config.json"] = 2
    # Each individual file is under its own limit, but the total is over by 1.
    with pytest.raises(VisionError) as raised:
        model_manifest.load_manifest(str(path), str(tmp_path / "models"))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["actual"] == model_manifest.MAX_TOTAL_REFERENCED_BYTES + 1
    assert raised.value.details["limit"] == model_manifest.MAX_TOTAL_REFERENCED_BYTES


def test_manifest_candidate_count_boundary_and_duplicate_id(tmp_path):
    root = tmp_path / "models"
    for index in range(256):
        sub = root / ("m%03d" % index)
        sub.mkdir(parents=True)
        (sub / "model.json").write_text("{}", encoding="utf-8")
    # 256 candidates are parsed (all invalid here) and never silently truncated.
    catalog = model_manifest.load_catalog_manifests(str(root))
    assert len(catalog.issues) == 256

    extra = root / "m256"
    extra.mkdir()
    (extra / "model.json").write_text("{}", encoding="utf-8")
    with pytest.raises(VisionError) as raised:
        model_manifest.load_catalog_manifests(str(root))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["actual"] == 257
    assert raised.value.details["limit"] == 256

    dup_root = tmp_path / "dup"
    write_files(dup_root / "a")
    write_files(dup_root / "b")
    with pytest.raises(VisionError) as raised:
        model_manifest.load_catalog_manifests(str(dup_root))
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["field"] == "id"


EXAMPLES_DIR = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "vision-models" / "manifest-examples"


def test_manifest_examples_directory_contains_only_pure_json():
    examples = sorted(EXAMPLES_DIR.iterdir())
    assert examples
    assert all(item.is_file() and item.suffix == ".json" for item in examples)


@pytest.mark.parametrize(
    "example",
    sorted(EXAMPLES_DIR.glob("*.json")),
    ids=lambda path: path.name,
)
def test_documented_manifest_examples_validate(tmp_path, example):
    data = json.loads(example.read_text(encoding="utf-8"))
    directory = tmp_path / "models" / data["id"]
    directory.mkdir(parents=True)
    for _role, relative in (data.get("files") or {}).items():
        target = directory / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"example-placeholder")
    for role, relative in (data.get("assets") or {}).items():
        target = directory / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("cat\ndog\n" if role == "labels" else "placeholder\n", encoding="utf-8")
    manifest_path = directory / "model.json"
    manifest_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    descriptor = model_manifest.load_manifest(str(manifest_path), str(tmp_path / "models"))
    assert descriptor.id == data["id"]
    assert descriptor.task == data["task"]
    assert descriptor.adapter_id == data["adapter"]["id"]
    assert descriptor.adapter_version == data["adapter"]["version"]


def test_legacy_bridge_normalizes_to_model_descriptor(tmp_path):
    import models  # noqa: PLC0415

    (tmp_path / "yolov5n.onnx").write_bytes(b"fake-onnx")
    (tmp_path / "coco80.txt").write_text("person\ncar\n", encoding="utf-8")
    (tmp_path / "models.yml").write_text(
        "%YAML:1.0\n---\nyolov5n:\n  model: yolov5n.onnx\n  width: 640\n  height: 640\n"
        "  postprocessing: yolov5\n  mean: 0.0\n  scale: 0.00392\n  rgb: true\n  labels: coco80.txt\n",
        encoding="utf-8",
    )
    catalog = models.load_catalog(str(tmp_path))
    descriptor = catalog.get_descriptor("yolov5n")
    assert descriptor.source == "legacy"
    assert descriptor.task == "object_detection"
    assert descriptor.adapter_id == "detect.yolov5_raw"
    assert descriptor.adapter_version == 1
    assert descriptor.format == "onnx"
    assert descriptor.files["model"] == str((tmp_path / "yolov5n.onnx").resolve())
    assert descriptor.assets["labels"] == str((tmp_path / "coco80.txt").resolve())
    assert descriptor.inputs[0].shape == ((1, 1), (3, 3), (640, 640), (640, 640))
    assert descriptor.preprocess["resize"]["width"] == 640
    assert descriptor.preprocess["resize"]["mode"] == "letterbox"
    assert descriptor.preprocess["color"] == "rgb"
    assert descriptor.params["scale"] == pytest.approx(0.00392)


def test_catalog_can_load_manifest_only_directory_without_models_yml(tmp_path):
    import models  # noqa: PLC0415

    root = tmp_path / "models"
    path = write_files(root / "mobilenet-v2")
    catalog = models.load_catalog(str(root))
    assert catalog.ids() == ["mobilenet-v2"]
    entry = catalog.get("mobilenet-v2")
    assert entry.id == "mobilenet-v2"
    descriptor = catalog.get_descriptor("mobilenet-v2")
    assert descriptor.manifest_path == str(path.resolve())


def test_duplicate_manifest_id_conflicts_with_legacy_entry(tmp_path):
    import models  # noqa: PLC0415

    root = tmp_path / "models"
    write_files(root / "mobilenet-v2")
    (root / "mobilenet-v2.onnx").write_bytes(b"legacy")
    (root / "models.yml").write_text(
        "%YAML:1.0\n---\nmobilenet-v2:\n  model: mobilenet-v2.onnx\n  width: 640\n  height: 640\n"
        "  postprocessing: yolov5\n",
        encoding="utf-8",
    )
    catalog = models.load_catalog(str(root))
    assert "mobilenet-v2" not in catalog.entries
    assert "mobilenet-v2" not in catalog.manifests
    with pytest.raises(VisionError) as raised:
        catalog.get("mobilenet-v2")
    assert raised.value.code == "vision_model_unconfigured"
    assert raised.value.details["field"] == "id"
