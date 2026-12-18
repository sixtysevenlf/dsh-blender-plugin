# -*- coding: utf-8 -*-
"""Worker-side contract for shared vision assets (shared vision).

The TS side owns the shared lock and manifest merge. This test only proves the
worker consumes the passed profile home + shared models directory (via hello
fields or the two env vars) and understands the downloaded models.yml format.
"""
from __future__ import annotations

import sys
from pathlib import Path

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import main as worker_main  # noqa: E402
import models as worker_models  # noqa: E402

MODELS_YML = """%YAML:1.0
---
yolov5n:
  model: yolov5n.onnx
  mean: 0.0
  scale: 0.00392
  width: 640
  height: 640
  rgb: true
  labels: coco80.txt
  postprocessing: yolov5
"""


def prepare_shared_models(tmp_path: Path) -> tuple[Path, Path]:
    profile = tmp_path / "profile"
    shared = tmp_path / "shared"
    models = shared / "vision" / "models"
    profile.mkdir(parents=True)
    models.mkdir(parents=True)
    (models / "yolov5n.onnx").write_bytes(b"fake-onnx")
    (models / "coco80.txt").write_text("person\nbicycle\n", encoding="utf-8")
    (models / "models.yml").write_text(MODELS_YML, encoding="utf-8")
    return profile, models


def test_worker_consumes_passed_profile_home_and_shared_models_path(tmp_path):
    profile, models_dir = prepare_shared_models(tmp_path)
    ctx = worker_main.build_context(
        {
            "protocolVersion": 1,
            "home": str(profile),
            "modelsDir": str(models_dir),
            "config": {
                "revision": 1,
                "model": "yolov5n",
                "backend": "opencv",
                "device": "cpu",
            },
        },
        {},
    )
    assert ctx["home"] == str(profile)
    assert ctx["models_dir"] == str(models_dir)
    status = worker_main._status_result(ctx)
    assert status["home"] == str(profile)
    assert status["modelsDir"] == str(models_dir)
    assert status["modelsYml"] is True
    assert status["onnxCount"] == 1
    assert not (profile / "vision" / "models").exists()


def test_worker_consumes_shared_models_from_env_without_wire_changes(tmp_path):
    profile, models_dir = prepare_shared_models(tmp_path)
    ctx = worker_main.build_context(
        {"protocolVersion": 1, "config": {"revision": 1, "model": "yolov5n"}},
        {
            "DSH_BLENDER_VISION_HOME": str(profile),
            "DSH_BLENDER_VISION_MODELS": str(models_dir),
        },
    )
    assert ctx["home"] == str(profile)
    assert ctx["models_dir"] == str(models_dir)
    status = worker_main._status_result(ctx)
    assert status["modelsDir"] == str(models_dir)
    assert status["modelsYml"] is True
    assert status["onnxCount"] == 1


def test_worker_parses_shared_models_yml_format_and_resolves_inside_models_dir(tmp_path):
    _, models_dir = prepare_shared_models(tmp_path)
    catalog = worker_models.load_catalog(str(models_dir))
    entry = catalog.get("yolov5n")
    assert entry.path == str((models_dir / "yolov5n.onnx").resolve())
    assert entry.labels_path == str((models_dir / "coco80.txt").resolve())
    assert entry.labels == ("person", "bicycle")
    assert (entry.width, entry.height) == (640, 640)
    assert entry.rgb is True
    assert entry.postprocessing == "yolov5"
    assert catalog.ids() == ["yolov5n"]
    assert catalog.issues == {}
