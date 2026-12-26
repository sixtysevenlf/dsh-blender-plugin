# -*- coding: utf-8 -*-
"""RED tests for read-only generic model/runtime/profile probe diagnostics (4.9/4.10)."""
from __future__ import annotations

import hashlib
import io
import json
import sys
import types
from pathlib import Path

import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import probe  # noqa: E402


def manifest_payload(model_id: str = "m1", *, adapter_id: str = "classification.topk", labels: bool = True) -> dict:
    data = {
        "schemaVersion": 1,
        "id": model_id,
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "model.onnx"},
        "task": "classification",
        "adapter": {"id": adapter_id, "version": 1},
        "io": {
            "inputs": [
                {"name": "input", "dtype": "float32", "layout": "NCHW", "shape": [1, 3, 4, 4], "role": "image"}
            ],
            "outputs": [
                {"name": "logits", "dtype": "float32", "layout": "NC", "shape": [1, 2], "role": "logits"}
            ],
        },
        "preprocess": {
            "resize": {"width": 4, "height": 4, "mode": "stretch"},
            "color": "rgb",
            "mean": [0, 0, 0],
            "std": [1, 1, 1],
            "layout": "NCHW",
            "dtype": "float32",
        },
    }
    if labels:
        data["assets"] = {"labels": "labels.txt"}
    return data


def write_manifest(models_dir: Path, directory_name: str, data: dict | str, files: dict[str, bytes] | None = None) -> Path:
    model_dir = models_dir / directory_name
    model_dir.mkdir(parents=True, exist_ok=True)
    text = data if isinstance(data, str) else json.dumps(data)
    manifest = model_dir / "model.json"
    manifest.write_text(text, encoding="utf-8")
    for name, content in (files or {}).items():
        target = model_dir / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    return manifest


def candidate(**dnn_overrides) -> dict:
    dnn = {"backend": "opencv", "device": "cpu", "runtime": ""}
    dnn.update(dnn_overrides)
    return {
        "features": {"dnn": True},
        "vision": {"python": "", "venv": "", "model": "m1"},
        "dnn": dnn,
    }


def check_by_id(checks: list[dict], check_id: str) -> dict:
    matches = [item for item in checks if item.get("id") == check_id]
    assert len(matches) == 1, (check_id, [item.get("id") for item in checks])
    return matches[0]


def snapshot_tree(root: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not root.exists():
        return out
    for item in sorted(root.rglob("*")):
        rel = item.relative_to(root).as_posix()
        if item.is_dir():
            out[rel] = "DIR"
        else:
            out[rel] = hashlib.sha256(item.read_bytes()).hexdigest()
    return out


def install_fake_cv2(monkeypatch) -> types.ModuleType:
    module = types.ModuleType("cv2")
    module.__version__ = "5.0.0-probe"
    module.getBuildInformation = lambda: "OpenCV 5.0.0\n"
    module.dnn = types.SimpleNamespace(
        readNetFromONNX=lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not load model")),
        readNetFromTFLite=lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not load model")),
        readNetFromTensorflow=lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not load model")),
        readNetFromModelOptimizer=lambda *a, **k: (_ for _ in ()).throw(AssertionError("must not load model")),
        DNN_BACKEND_INFERENCE_ENGINE=2,
    )
    monkeypatch.setitem(sys.modules, "cv2", module)
    return module


def simulate_supported_python(monkeypatch) -> None:
    """Run the probe checks as a supported 3.11 interpreter.

    The worker/probe support contract is Python 3.11-3.13; CI may run these
    tests on a newer host interpreter, so normal-path assertions must not
    depend on the host version. The version guard itself is tested separately.
    """
    monkeypatch.setattr(sys, "version_info", (3, 11, 0))
    monkeypatch.setattr(sys, "version", "3.11.0 (supported)")


def test_probe_python_version_guard_and_supported_range(tmp_path: Path, monkeypatch) -> None:
    models = tmp_path / "models"
    models.mkdir()
    install_fake_cv2(monkeypatch)
    for version_info, expected in (((3, 10, 9), "fail"), ((3, 11, 0), "pass"), ((3, 13, 9), "pass"), ((3, 14, 0), "fail")):
        monkeypatch.setattr(sys, "version_info", version_info)
        monkeypatch.setattr(sys, "version", ".".join(str(part) for part in version_info))
        checks, _ = probe.probe(candidate(), str(tmp_path), str(models), str(WORKER), shared_root=str(tmp_path))
        assert check_by_id(checks, "python")["status"] == expected


def test_empty_models_are_warn_not_fail_and_model_manifest_check_exists(tmp_path: Path, monkeypatch) -> None:
    simulate_supported_python(monkeypatch)
    models = tmp_path / "models"
    models.mkdir()
    checks, _ = probe.probe(candidate(), str(tmp_path), str(models), str(WORKER), shared_root=str(tmp_path))
    assert probe.summarize(checks)["fail"] == 0
    assert check_by_id(checks, "onnx_count")["status"] == "warn"
    manifest = check_by_id(checks, "model_manifest")
    assert manifest["status"] == "warn"
    assert manifest["details"]["discovered"] == 0
    assert manifest["details"]["issues"] == []
    profile = check_by_id(checks, "runtime_profile")
    assert profile["status"] == "pass"
    assert profile["details"]["kind"] is None
    runtime = check_by_id(checks, "runtime_resolution")
    assert runtime["status"] == "pass"
    assert runtime["details"]["source"] == "default-opencv"
    assert runtime["details"]["target"] == "cpu"
    assert runtime["details"]["provider"] is None
    assert runtime["details"]["verified"] is False


def test_valid_manifest_and_legacy_models_are_recognized(tmp_path: Path, monkeypatch) -> None:
    import cv2 as real_cv2

    install_fake_cv2(monkeypatch)
    models = tmp_path / "models"
    write_manifest(models, "m1", manifest_payload("m1"), {"model.onnx": b"x", "labels.txt": b"a\nb\n"})
    checks, _ = probe.probe(candidate(), str(tmp_path), str(models), str(WORKER), shared_root=str(tmp_path))
    manifest = check_by_id(checks, "model_manifest")
    assert manifest["status"] == "pass", manifest
    assert manifest["details"]["discovered"] == 1
    assert [item["id"] for item in manifest["details"]["valid"]] == ["m1"]
    assert manifest["details"]["issues"] == []
    assert "onnx" in manifest["details"]["availableFormats"]
    assert manifest["details"]["legacyModels"] == []
    runtime = check_by_id(checks, "runtime_resolution")
    assert runtime["status"] == "pass"

    monkeypatch.setitem(sys.modules, "cv2", real_cv2)
    legacy = tmp_path / "legacy-models"
    legacy.mkdir()
    (legacy / "models.yml").write_text(
        "%YAML:1.0\n---\nyolo:\n  model: yolo.onnx\n  width: 64\n  height: 64\n  postprocessing: yolov5\n",
        encoding="utf-8",
    )
    (legacy / "yolo.onnx").write_bytes(b"legacy")
    checks, _ = probe.probe(candidate(), str(tmp_path), str(legacy), str(WORKER), shared_root=str(tmp_path))
    manifest = check_by_id(checks, "model_manifest")
    assert manifest["status"] == "warn"
    assert manifest["details"]["legacyModels"] == ["yolo"]
    assert check_by_id(checks, "models_yml")["status"] == "pass"


def test_malformed_manifest_unknown_adapter_missing_file_and_labels_details(tmp_path: Path, monkeypatch) -> None:
    install_fake_cv2(monkeypatch)
    models = tmp_path / "models"
    bad_json = write_manifest(models, "bad-json", "{not valid json")
    unknown = write_manifest(
        models,
        "unknown-adapter",
        manifest_payload("unknown-adapter", adapter_id="unknown.adapter", labels=False),
        {"model.onnx": b"x"},
    )
    missing = write_manifest(
        models,
        "missing-file",
        manifest_payload("missing-file", labels=False),
        {},
    )
    empty_labels = write_manifest(
        models,
        "empty-labels",
        manifest_payload("empty-labels", labels=True),
        {"model.onnx": b"x", "labels.txt": b""},
    )
    checks, _ = probe.probe(candidate(), str(tmp_path), str(models), str(WORKER), shared_root=str(tmp_path))
    manifest = check_by_id(checks, "model_manifest")
    assert manifest["status"] == "fail"
    issues = manifest["details"]["issues"]
    by_manifest = {Path(item["manifest"]).parent.name: item for item in issues}
    assert set(by_manifest) == {"bad-json", "unknown-adapter", "missing-file", "empty-labels"}

    bad = by_manifest["bad-json"]
    assert bad["code"] == "vision_model_unconfigured"
    assert bad["field"] == "manifest"
    assert bad["details"]["field"] == "manifest"
    assert Path(bad["details"]["manifest"]).resolve() == bad_json.resolve()

    unknown_issue = by_manifest["unknown-adapter"]
    assert unknown_issue["model"] == "unknown-adapter"
    assert unknown_issue["code"] == "vision_model_unsupported"
    assert unknown_issue["field"] == "adapter"
    assert unknown_issue["details"]["adapter"] == {"id": "unknown.adapter", "version": 1}
    assert any(item["id"] == "classification.topk" for item in unknown_issue["details"]["registered"])
    assert Path(unknown_issue["manifest"]).resolve() == unknown.resolve()

    miss = by_manifest["missing-file"]
    assert miss["model"] == "missing-file"
    assert miss["code"] == "vision_model_unconfigured"
    assert miss["field"] == "files.model"
    assert "model.onnx" in miss["message"]
    assert Path(miss["manifest"]).resolve() == missing.resolve()

    labels = by_manifest["empty-labels"]
    assert labels["model"] == "empty-labels"
    assert labels["code"] == "vision_model_unconfigured"
    assert labels["field"] == "assets.labels"
    assert "empty" in labels["message"].lower()
    assert Path(labels["manifest"]).resolve() == empty_labels.resolve()


def test_profile_validation_is_structural_only_and_never_registers_or_instantiates(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(probe, "import_version", probe.import_version)
    calls = {"register": 0, "session": 0, "add_provider": 0}

    def forbidden_register(*_args, **_kwargs):
        calls["register"] += 1
        raise AssertionError("probe must not register plugin EP")

    def forbidden_session(*_args, **_kwargs):
        calls["session"] += 1
        raise AssertionError("probe must not create an ORT session")

    fake_ort = types.ModuleType("onnxruntime")
    fake_ort.__version__ = "1.30.0-probe"
    fake_ort.get_available_providers = lambda: ["CPUExecutionProvider"]
    fake_ort.register_execution_provider_library = forbidden_register
    fake_ort.InferenceSession = forbidden_session
    monkeypatch.setitem(sys.modules, "onnxruntime", fake_ort)
    lib = tmp_path / "vendor.dll"
    lib.write_bytes(b"not-a-real-library")
    venv = tmp_path / "custom-venv"
    venv.mkdir()
    models = tmp_path / "models"
    models.mkdir()
    cand = candidate(
        backend="onnxruntime",
        device="gpu",
        executionProfile={
            "schemaVersion": 1,
            "kind": "ort-plugin",
            "libraryPath": str(lib),
            "registrationName": "reg",
            "epName": "VendorExecutionProvider",
            "options": {"secret": "SECRET_OPTION_VALUE"},
        },
    )
    cand["vision"]["venv"] = str(venv)
    checks, _ = probe.probe(cand, str(tmp_path), str(models), str(WORKER), shared_root=str(tmp_path))
    profile = check_by_id(checks, "runtime_profile")
    assert profile["status"] == "pass", profile
    assert profile["details"]["kind"] == "ort-plugin"
    assert profile["details"]["optionKeys"] == ["secret"]
    assert "SECRET_OPTION_VALUE" not in json.dumps(checks)
    runtime = check_by_id(checks, "runtime_resolution")
    assert runtime["status"] == "pass"
    assert runtime["details"]["source"] == "custom"
    assert runtime["details"]["requestedProviders"] == ["VendorExecutionProvider"]
    assert runtime["details"]["provider"] is None
    assert runtime["details"]["verified"] is False
    assert calls == {"register": 0, "session": 0, "add_provider": 0}

    bad = candidate(
        backend="onnxruntime",
        device="cpu",
        executionProfile={"schemaVersion": 1, "kind": "ort-builtin", "provider": "CPUExecutionProvider", "module": "evil"},
    )
    bad["vision"]["venv"] = str(venv)
    checks, _ = probe.probe(bad, str(tmp_path), str(models), str(WORKER), shared_root=str(tmp_path))
    profile = check_by_id(checks, "runtime_profile")
    assert profile["status"] == "fail"
    assert profile["code"] == "dnn_config_invalid"
    assert profile["details"]["field"] == "executionProfile.module"
    assert profile["details"]["reason"] == "unknown_field"


@pytest.mark.parametrize(
    "cand_updates, expected_check, expected_code",
    [
        ({"backend": "onnxruntime", "venv": "C:/custom", "executionProfile": {"schemaVersion": 1, "kind": "ort-builtin", "provider": "CPUExecutionProvider"}}, "import_onnxruntime", None),
        ({"backend": "onnxruntime", "runtime": "cpu"}, "runtime_resolution", "vision_runtime_not_ready"),
    ],
)
def test_missing_ort_and_unready_managed_runtime_fail(
    tmp_path: Path, monkeypatch, cand_updates: dict, expected_check: str, expected_code: str | None
) -> None:
    models = tmp_path / "models"
    models.mkdir()
    cand = candidate(**{k: v for k, v in cand_updates.items() if k != "venv"})
    if "venv" in cand_updates:
        cand["vision"]["venv"] = cand_updates["venv"]
    if expected_check == "import_onnxruntime":
        monkeypatch.setitem(sys.modules, "onnxruntime", None)
    else:
        fake_ort = types.ModuleType("onnxruntime")
        fake_ort.__version__ = "1.30.0-probe"
        fake_ort.get_available_providers = lambda: ["CPUExecutionProvider"]
        monkeypatch.setitem(sys.modules, "onnxruntime", fake_ort)
    checks, _ = probe.probe(cand, str(tmp_path), str(models), str(WORKER), shared_root=str(tmp_path / "shared"))
    summary = probe.summarize(checks)
    assert summary["fail"] >= 1
    item = check_by_id(checks, expected_check)
    assert item["status"] == "fail"
    if expected_code is not None:
        assert item["code"] == expected_code
        assert item["details"]["target"] == "cpu"
        assert item["details"]["reason"] == "managed_runtime_not_ready"


def test_probe_and_main_leave_runtime_revision_worker_pid_and_model_files_unchanged(tmp_path: Path, monkeypatch) -> None:
    simulate_supported_python(monkeypatch)
    home = tmp_path / "home"
    shared = tmp_path / "shared"
    vision = home / "vision"
    vision.mkdir(parents=True)
    models = shared / "vision" / "models"
    write_manifest(models, "m1", manifest_payload("m1"), {"model.onnx": b"model-bytes", "labels.txt": b"a\nb\n"})
    runtime_json = vision / "runtime.json"
    runtime_json.write_text(json.dumps({"version": 1, "revision": 7, "vision": {"dnn": {"revision": 7}}}), encoding="utf-8")
    runtime_state = vision / "runtime-state.json"
    runtime_state.write_text(json.dumps({"worker": {"pid": 4321}, "revision": 7}), encoding="utf-8")
    before = snapshot_tree(tmp_path)
    cand = candidate()
    checks, _ = probe.probe(cand, str(home), str(models), str(WORKER), shared_root=str(shared))
    assert probe.summarize(checks)["fail"] == 0
    payload = {"candidate": cand, "home": str(home), "modelsDir": str(models), "sharedRoot": str(shared)}
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(payload)))
    out = io.StringIO()
    monkeypatch.setattr(sys, "stdout", out)
    assert probe.main() == 0
    body = json.loads(out.getvalue())
    assert body["ok"] is True
    assert body["candidate"] == cand
    assert any(item["id"] == "model_manifest" for item in body["checks"])
    assert snapshot_tree(tmp_path) == before
