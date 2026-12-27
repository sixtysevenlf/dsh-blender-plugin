# -*- coding: utf-8 -*-
"""RED tests for manifest/asset cache hot invalidation and in-flight isolation."""
from __future__ import annotations

import json
import sys
import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
WORKER = ROOT / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import detect  # noqa: E402
import infer  # noqa: E402
import protocol as wire  # noqa: E402
from inference.base import LoadedModel, TensorInfo, execution_receipt  # noqa: E402

RECEIPT = execution_receipt(
    backend="opencv",
    engine="opencv.dnn",
    target="cpu",
    device="cpu",
    provider=None,
    dtype="float32",
)


def make_image(path: Path) -> Path:
    image = np.zeros((8, 8, 3), dtype=np.uint8)
    image[:, :, 1] = 128
    assert cv2.imwrite(str(path), image)
    return path


def manifest_document(*, model_id: str = "cache-model", version: str = "1.0.0") -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "id": model_id,
        "version": version,
        "format": "onnx",
        "files": {"model": "model.onnx"},
        "task": "classification",
        "adapter": {"id": "classification.topk", "version": 1},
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
        "params": {"topK": 1},
        "assets": {"labels": "labels.txt"},
    }


def write_manifest_model(tmp_path: Path) -> tuple[Path, Path, Path]:
    models = tmp_path / "models"
    directory = models / "cache-model"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "model.onnx").write_bytes(b"fake-onnx-v1")
    (directory / "labels.txt").write_text("cat\ndog\n", encoding="utf-8")
    manifest_path = directory / "model.json"
    manifest_path.write_text(json.dumps(manifest_document(), indent=2), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir(parents=True, exist_ok=True)
    return models, home, manifest_path


class CachingRunner:
    """Descriptor-aware fake runner tracking load/close and in-flight handles."""

    def __init__(self, pause_version: str | None = None):
        self.load_count = 0
        self.close_count = 0
        self.loaded: list[LoadedModel] = []
        self.closed_handles: list[dict[str, Any]] = []
        self.pause_version = pause_version
        self.entered = threading.Event()
        self.release = threading.Event()
        self._lock = threading.Lock()

    def load(self, descriptor) -> LoadedModel:
        with self._lock:
            self.load_count += 1
            serial = self.load_count
        handle = {"serial": serial, "version": descriptor.version, "id": descriptor.id}
        loaded = LoadedModel(
            handle=handle,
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
        with self._lock:
            self.loaded.append(loaded)
        return loaded

    def infer(self, loaded: LoadedModel, inputs, requested_outputs=None):
        del inputs, requested_outputs
        if self.pause_version is not None and loaded.handle.get("version") == self.pause_version:
            self.entered.set()
            assert self.release.wait(timeout=10), "test did not release paused inference"
        output = np.array([[0.9, 0.1]], dtype=np.float32)
        return {"logits": output}, RECEIPT

    def close(self, loaded=None):
        if loaded is None:
            return
        with self._lock:
            self.close_count += 1
            self.closed_handles.append(dict(loaded.handle))
        loaded.closed = True


def run_infer(runner: CachingRunner, ctx: dict[str, Any], image: Path) -> dict[str, Any]:
    return infer.run({"path": str(image)}, ctx)


def test_manifest_asset_rewrite_hot_invalidation_without_restart(tmp_path: Path) -> None:
    models, home, manifest_path = write_manifest_model(tmp_path)
    directory = manifest_path.parent
    image = make_image(tmp_path / "shot.png")
    runner = CachingRunner()
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {"model": "cache-model", "revision": 1},
        "runner": runner,
    }

    first = run_infer(runner, ctx, image)
    assert first["model"]["version"] == "1.0.0"
    assert first["result"]["predictions"][0]["label"] == "cat"
    assert runner.load_count == 1
    assert runner.close_count == 0

    # Same content: cache hit, no reload.
    second = run_infer(runner, ctx, image)
    assert second["result"]["predictions"][0]["label"] == "cat"
    assert runner.load_count == 1
    assert runner.close_count == 0

    # Rewriting manifest with identical content (new mtime) must not invalidate.
    same_manifest = manifest_document()
    manifest_path.write_text(json.dumps(same_manifest, indent=2), encoding="utf-8")
    assert run_infer(runner, ctx, image)["model"]["version"] == "1.0.0"
    assert runner.load_count == 1

    # Changing the manifest content selects the new descriptor and reloads.
    manifest_path.write_text(
        json.dumps(manifest_document(version="1.0.1"), indent=2), encoding="utf-8"
    )
    changed = run_infer(runner, ctx, image)
    assert changed["model"]["version"] == "1.0.1"
    assert runner.load_count == 2
    assert runner.close_count == 1  # previous key had zero refs, so it was recycled

    # Rewriting labels with identical content does not invalidate.
    labels = directory / "labels.txt"
    labels.write_text("cat\ndog\n", encoding="utf-8")
    assert run_infer(runner, ctx, image)["result"]["predictions"][0]["label"] == "cat"
    assert runner.load_count == 2

    # Changing labels content invalidates the cache key and uses the new description.
    labels.write_text("fox\ndog\n", encoding="utf-8")
    relabeled = run_infer(runner, ctx, image)
    assert relabeled["result"]["predictions"][0]["label"] == "fox"
    assert runner.load_count == 3
    assert runner.close_count == 2

    # Changing the weight content also invalidates.
    (directory / "model.onnx").write_bytes(b"fake-onnx-v2")
    assert run_infer(runner, ctx, image)["result"]["predictions"][0]["label"] == "fox"
    assert runner.load_count == 4
    assert runner.close_count == 3


def test_manifest_delete_or_corrupt_never_returns_stale_cached_success(tmp_path: Path) -> None:
    models, home, manifest_path = write_manifest_model(tmp_path)
    image = make_image(tmp_path / "shot.png")
    runner = CachingRunner()
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {"model": "cache-model", "revision": 1},
        "runner": runner,
    }
    assert run_infer(runner, ctx, image)["result"]["predictions"][0]["label"] == "cat"
    assert runner.load_count == 1

    original = manifest_path.read_text(encoding="utf-8")
    manifest_path.unlink()
    with pytest.raises(wire.VisionError) as missing:
        run_infer(runner, ctx, image)
    assert missing.value.code in ("vision_model_missing", "vision_model_unconfigured")
    assert runner.load_count == 1

    manifest_path.write_text("{not-json", encoding="utf-8")
    with pytest.raises(wire.VisionError) as corrupt:
        run_infer(runner, ctx, image)
    assert corrupt.value.code in ("vision_model_unconfigured", "vision_model_missing")
    assert runner.load_count == 1

    # Only a valid manifest can execute again; cache never masks the failure above.
    manifest_path.write_text(original, encoding="utf-8")
    assert run_infer(runner, ctx, image)["result"]["predictions"][0]["label"] == "cat"
    assert runner.load_count == 1


def test_inflight_request_holds_old_handle_until_zero_refs(tmp_path: Path) -> None:
    models, home, manifest_path = write_manifest_model(tmp_path)
    image = make_image(tmp_path / "shot.png")
    runner = CachingRunner(pause_version="1.0.0")
    ctx = {
        "home": str(home),
        "models_dir": str(models),
        "config": {"model": "cache-model", "revision": 1},
        "runner": runner,
    }
    result_box: dict[str, Any] = {}
    error_box: dict[str, Any] = {}

    def first_request() -> None:
        try:
            result_box["value"] = run_infer(runner, ctx, image)
        except BaseException as exc:  # noqa: BLE001
            error_box["error"] = exc

    worker = threading.Thread(target=first_request, daemon=True)
    worker.start()
    try:
        assert runner.entered.wait(timeout=10)
        old_loaded = runner.loaded[0]
        assert old_loaded.closed is False

        # Manifest changes while the first request is still in flight.
        manifest_path.write_text(
            json.dumps(manifest_document(version="1.1.0"), indent=2), encoding="utf-8"
        )
        new_result = run_infer(runner, ctx, image)
        assert new_result["model"]["version"] == "1.1.0"
        assert runner.load_count == 2
        # The old handle is still referenced by the in-flight request and must stay open.
        assert old_loaded.closed is False
        assert runner.close_count == 0
        new_loaded = runner.loaded[1]
        assert new_loaded.closed is False

        # A request using the new manifest hits the new cache entry without reloading.
        third = run_infer(runner, ctx, image)
        assert third["model"]["version"] == "1.1.0"
        assert runner.load_count == 2
        assert runner.close_count == 0
    finally:
        runner.release.set()
        worker.join(timeout=10)
    assert not worker.is_alive()
    assert "error" not in error_box
    assert result_box["value"]["model"]["version"] == "1.0.0"
    assert result_box["value"]["result"]["predictions"][0]["label"] == "cat"
    # Once the old request completes and refs hit zero, the retired handle is closed.
    assert old_loaded.closed is True
    assert runner.close_count == 1
    assert new_loaded.closed is False
    assert run_infer(runner, ctx, image)["model"]["version"] == "1.1.0"
    assert runner.load_count == 2


class LegacyEntry:
    def __init__(self, model_path: Path, labels_path: Path, labels: tuple[str, ...]):
        self.id = "legacy-yolo"
        self.path = str(model_path)
        self.width = 64
        self.height = 64
        self.mean = (0.0, 0.0, 0.0)
        self.scale = 1.0 / 255.0
        self.rgb = True
        self.labels = labels
        self.labels_path = str(labels_path)


class LegacyCatalog:
    def __init__(self, models_yml: Path, entry_factory):
        self.models_yml = str(models_yml)
        self._entry_factory = entry_factory

    def get(self, model_id: str):
        assert model_id == "legacy-yolo"
        return self._entry_factory()


class LegacyInference:
    name = "opencv"
    device = "cpu"

    def __init__(self):
        self.load_count = 0
        self.close_count = 0
        self.handles: list[dict[str, Any]] = []

    def available(self) -> bool:
        return True

    def providers(self):
        return []

    def describe(self):
        return {"backend": "opencv", "device": "cpu", "deviceUsed": "cpu", "provider": "cpu"}

    def ensure(self):
        return self

    def load(self, model_path: str, input_size=None):
        self.load_count += 1
        handle = {"serial": self.load_count, "closed": False, "path": model_path, "size": input_size}
        self.handles.append(handle)
        return handle

    def infer(self, handle, blob):
        assert not handle["closed"]
        assert blob.dtype == np.float32 and blob.shape == (1, 3, 64, 64)
        row = np.array([[32, 32, 10, 10, 0.9, 0.9, 0.1]], dtype=np.float32)
        return [row[None, :, :]]

    def close(self, handle):
        handle["closed"] = True
        self.close_count += 1


def test_legacy_detect_manifest_and_labels_hot_invalidation(tmp_path: Path) -> None:
    models, home, _manifest_path = write_manifest_model(tmp_path)
    directory = models / "legacy"
    directory.mkdir(parents=True, exist_ok=True)
    model_path = directory / "legacy.onnx"
    model_path.write_bytes(b"legacy-model-v1")
    labels_path = directory / "labels.txt"
    labels_path.write_text("person\ncar\n", encoding="utf-8")
    models_yml = models / "models.yml"
    models_yml.write_text("%YAML:1.0\n---\nlegacy-yolo:\n  width: 64\n", encoding="utf-8")
    image = make_image(tmp_path / "detect.png")
    inference = LegacyInference()

    def entry_factory() -> LegacyEntry:
        labels = tuple(labels_path.read_text(encoding="utf-8").splitlines())
        return LegacyEntry(model_path, labels_path, labels)

    catalog = LegacyCatalog(models_yml, entry_factory)
    ctx = {
        "home": str(home),
        "config": {"model": "legacy-yolo", "backend": "opencv", "device": "cpu"},
        "catalog": catalog,
        "inference": inference,
    }

    first = detect.run({"path": str(image), "model": "legacy-yolo"}, ctx)
    assert first["detections"][0]["label"] == "person"
    assert inference.load_count == 1
    assert inference.close_count == 0

    second = detect.run({"path": str(image), "model": "legacy-yolo"}, ctx)
    assert second["detections"][0]["label"] == "person"
    assert inference.load_count == 1  # cache hit, no worker restart

    # Same content rewrite of models.yml does not invalidate.
    models_yml.write_text("%YAML:1.0\n---\nlegacy-yolo:\n  width: 64\n", encoding="utf-8")
    assert detect.run({"path": str(image), "model": "legacy-yolo"}, ctx)["detections"][0]["label"] == "person"
    assert inference.load_count == 1

    # labels content change invalidates and next detect uses new labels.
    labels_path.write_text("bike\ncar\n", encoding="utf-8")
    relabeled = detect.run({"path": str(image), "model": "legacy-yolo"}, ctx)
    assert relabeled["detections"][0]["label"] == "bike"
    assert inference.load_count == 2
    assert inference.close_count == 1
    assert inference.handles[0]["closed"] is True

    # models.yml content change also invalidates.
    models_yml.write_text(
        "%YAML:1.0\n---\nlegacy-yolo:\n  width: 64\n  # changed\n", encoding="utf-8"
    )
    assert detect.run({"path": str(image), "model": "legacy-yolo"}, ctx)["detections"][0]["label"] == "bike"
    assert inference.load_count == 3
    assert inference.close_count == 2

    # weight content change invalidates too.
    model_path.write_bytes(b"legacy-model-v2")
    assert detect.run({"path": str(image), "model": "legacy-yolo"}, ctx)["detections"][0]["label"] == "bike"
    assert inference.load_count == 4
    assert inference.close_count == 3
