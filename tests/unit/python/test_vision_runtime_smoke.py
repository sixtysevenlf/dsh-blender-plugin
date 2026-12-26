# -*- coding: utf-8 -*-
"""Tests for runtime-generated tiny ONNX strict smoke (tasks 5.5/5.6)."""
from __future__ import annotations

import importlib.util
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import runtime_smoke  # noqa: E402


def test_write_tiny_onnx_generates_into_temp_and_real_ort_runs_cpu(tmp_path: Path) -> None:
    if importlib.util.find_spec("onnxruntime") is None:
        pytest.skip("requires isolated ONNX Runtime 1.30 verification interpreter")
    model = runtime_smoke.write_tiny_onnx(tmp_path)
    assert model.parent == tmp_path
    assert model.suffix == ".onnx"
    raw = model.read_bytes()
    assert len(raw) > 50
    result = runtime_smoke.run_smoke("cpu", workdir=tmp_path)
    assert result["ok"] is True, result
    assert result["target"] == "cpu"
    assert result["provider"] == "CPUExecutionProvider"
    assert result["actualProviders"][0] == "CPUExecutionProvider"
    assert "CPUExecutionProvider" in result["availableProviders"]
    assert result["opencvVersion"] == "5.1.0.95"
    assert result["cv2Version"]
    assert result["numpyVersion"] == "2.4.6"
    assert result["ortVersion"] == "1.30.0"
    assert result["finite"] is True
    assert result["modelSha256"] == runtime_smoke.sha256_bytes(raw)
    assert result["modelBytes"] == len(raw)
    assert result["strictFallbackDisabled"] in (True, False)
    assert isinstance(result["limitations"], list)
    outputs = result["outputs"]
    assert len(outputs) == 2
    assert all(math.isfinite(value) for value in outputs)
    assert outputs[0] == pytest.approx(1.5, abs=1e-6)
    assert outputs[1] == pytest.approx(1.0, abs=1e-6)
    assert model.exists()
    # No repository weight/model was needed: only the tiny generated file in tmp.
    assert not (Path(runtime_smoke.__file__).resolve().parents[3] / "runtime" / "vision" / "worker" / "smoke.onnx").exists()


def test_cli_generates_runtime_model_and_returns_structured_json(tmp_path: Path) -> None:
    if importlib.util.find_spec("onnxruntime") is None:
        pytest.skip("requires isolated ONNX Runtime 1.30 verification interpreter")
    proc = subprocess.run(
        [sys.executable, "-B", str(WORKER / "runtime_smoke.py"), "--target", "cpu"],
        capture_output=True,
        text=True,
        cwd=str(tmp_path),
        check=False,
    )
    assert proc.returncode == 0, (proc.stdout, proc.stderr)
    body = json.loads(proc.stdout.strip().splitlines()[-1])
    assert body["ok"] is True
    assert body["provider"] == "CPUExecutionProvider"
    assert all(math.isfinite(float(x)) for x in body["outputs"])
    assert list(tmp_path.iterdir()) == []


class FakeOptions:
    def __init__(self) -> None:
        self.disable_fallback = False
        self.intra_op_num_threads = 0


class FakeSession:
    created: list[dict] = []
    actual_providers = ["CPUExecutionProvider"]
    fail_message: str | None = None
    outputs: list = [np.array([[1.5, 1.0]], dtype=np.float32)]

    def __init__(self, model_path, sess_options=None, providers=None, **kwargs):
        if FakeSession.fail_message:
            raise RuntimeError(FakeSession.fail_message)
        self.providers = list(providers or [])
        self.sess_options = sess_options
        FakeSession.created.append({"path": model_path, "providers": self.providers, "strict": getattr(sess_options, "disable_fallback", None)})

    def get_providers(self):
        return list(FakeSession.actual_providers)

    def run(self, _outputs, feed, **_kwargs):
        return list(FakeSession.outputs)


VALID_VERSIONS = {
    "opencvVersion": "5.1.0.95",
    "cv2Version": "5.1.0",
    "numpyVersion": "2.4.6",
    "ortVersion": "1.30.0",
}
DML_VERSIONS = {
    "opencvVersion": "5.1.0.95",
    "cv2Version": "5.1.0",
    "numpyVersion": "2.4.6",
    "ortVersion": "1.24.4",
}


class FakeOrt:
    def __init__(self, available=None, version="1.30.0"):
        self.__version__ = version
        self.available = list(available or ["CPUExecutionProvider"])
        self.SessionOptions = FakeOptions
        self.InferenceSession = FakeSession

    def get_available_providers(self):
        return list(self.available)


def reset_fake() -> None:
    FakeSession.created = []
    FakeSession.actual_providers = ["CPUExecutionProvider"]
    FakeSession.fail_message = None
    FakeSession.outputs = [np.array([[1.5, 1.0]], dtype=np.float32)]


def test_strict_provider_mismatch_and_failures_never_fallback(tmp_path: Path) -> None:
    reset_fake()
    fake = FakeOrt(["CPUExecutionProvider", "CUDAExecutionProvider", "DmlExecutionProvider"])
    failed_cuda = runtime_smoke.run_smoke("cuda", ort=fake, workdir=tmp_path, versions=VALID_VERSIONS)
    assert failed_cuda["ok"] is False
    assert failed_cuda["code"] == "vision_runtime_verify_failed"
    assert failed_cuda["details"]["expectedProvider"] == "CUDAExecutionProvider"
    assert failed_cuda["details"]["actualProviders"] == ["CPUExecutionProvider"]
    assert failed_cuda["details"]["reason"] == "provider_mismatch"
    assert len(FakeSession.created) == 1
    assert FakeSession.created[0]["providers"] == ["CUDAExecutionProvider"]
    assert FakeSession.created[0]["strict"] is True

    reset_fake()
    FakeSession.actual_providers = ["CUDAExecutionProvider"]
    ok_cuda = runtime_smoke.run_smoke("cuda", ort=FakeOrt(["CUDAExecutionProvider"]), workdir=tmp_path, versions=VALID_VERSIONS)
    assert ok_cuda["ok"] is True
    assert ok_cuda["provider"] == "CUDAExecutionProvider"

    reset_fake()
    FakeSession.actual_providers = ["DmlExecutionProvider"]
    ok_dml = runtime_smoke.run_smoke(
        "directml",
        ort=FakeOrt(["DmlExecutionProvider"], version="1.24.4"),
        workdir=tmp_path,
        versions=DML_VERSIONS,
    )
    assert ok_dml["ok"] is True
    assert ok_dml["provider"] == "DmlExecutionProvider"

    reset_fake()
    FakeSession.outputs = [np.array([[float("nan"), 1.0]], dtype=np.float32)]
    bad_out = runtime_smoke.run_smoke("cpu", ort=fake, workdir=tmp_path, versions=VALID_VERSIONS)
    assert bad_out["ok"] is False
    assert bad_out["details"]["reason"] == "nonfinite_output"

    reset_fake()
    FakeSession.fail_message = "CUDA failure: libcudart.so missing SECRET_TOKEN=ghp_secret"
    bad_session = runtime_smoke.run_smoke("cuda", ort=fake, workdir=tmp_path, versions=VALID_VERSIONS)
    assert bad_session["ok"] is False
    assert bad_session["code"] == "vision_runtime_verify_failed"
    assert bad_session["details"]["reason"] == "session_failed"
    assert "SECRET_TOKEN" not in json.dumps(bad_session)
    assert "ghp_secret" not in json.dumps(bad_session)

    reset_fake()
    missing = runtime_smoke.run_smoke(
        "cpu",
        ort=None,
        workdir=tmp_path,
        import_ort=lambda: (_ for _ in ()).throw(ImportError("onnxruntime missing")),
        versions=VALID_VERSIONS,
    )
    assert missing["ok"] is False
    assert missing["details"]["reason"] == "import_failed"


def test_self_contained_versions_are_required_and_must_match_pins(tmp_path: Path) -> None:
    reset_fake()
    fake = FakeOrt(["CPUExecutionProvider"])
    ok = runtime_smoke.run_smoke("cpu", ort=fake, workdir=tmp_path, versions=VALID_VERSIONS)
    assert ok["ok"] is True
    assert ok["opencvVersion"] == "5.1.0.95"
    assert ok["numpyVersion"] == "2.4.6"
    assert ok["ortVersion"] == "1.30.0"

    for key, reason in [
        ("opencvVersion", "opencv_version_missing"),
        ("opencvVersion", "opencv_version_mismatch"),
        ("numpyVersion", "numpy_version_missing"),
        ("numpyVersion", "numpy_version_mismatch"),
        ("ortVersion", "ort_version_missing"),
        ("ortVersion", "ort_version_mismatch"),
    ]:
        versions = dict(VALID_VERSIONS)
        if reason.endswith("missing"):
            versions[key] = ""
        else:
            versions[key] = {"opencvVersion": "5.0.0.93", "numpyVersion": "2.3.0", "ortVersion": "1.29.0"}[key]
        result = runtime_smoke.run_smoke("cpu", ort=fake, workdir=tmp_path, versions=versions)
        assert result["ok"] is False, (key, reason, result)
        assert result["code"] == "vision_runtime_verify_failed"
        assert result["details"]["reason"] == reason


def test_real_cv2_basic_preprocess_and_cv2_failure(tmp_path: Path) -> None:
    reset_fake()
    fake = FakeOrt(["CPUExecutionProvider"])
    ok = runtime_smoke.run_smoke("cpu", ort=fake, workdir=tmp_path, versions=VALID_VERSIONS)
    assert ok["ok"] is True

    failed_import = runtime_smoke.run_smoke(
        "cpu",
        ort=fake,
        workdir=tmp_path,
        versions=VALID_VERSIONS,
        import_cv2=lambda: (_ for _ in ()).throw(ImportError("cv2 missing")),
    )
    assert failed_import["ok"] is False
    assert failed_import["code"] == "vision_runtime_verify_failed"
    assert failed_import["details"]["reason"] == "cv2_import_failed"
    assert "verified" not in json.dumps(failed_import)

    class BrokenCv2:
        __version__ = "5.1.0"
        COLOR_BGR2RGB = 4

        @staticmethod
        def cvtColor(*_args, **_kwargs):
            raise RuntimeError("preprocess boom")

    failed_preprocess = runtime_smoke.run_smoke(
        "cpu",
        ort=fake,
        workdir=tmp_path,
        versions=VALID_VERSIONS,
        import_cv2=lambda: BrokenCv2(),
    )
    assert failed_preprocess["ok"] is False
    assert failed_preprocess["code"] == "vision_runtime_verify_failed"
    assert failed_preprocess["details"]["reason"] == "preprocess_failed"


@pytest.mark.parametrize(
    "target,provider,versions,expected_ort",
    [
        ("cpu", "CPUExecutionProvider", VALID_VERSIONS, "1.30.0"),
        ("cuda", "CUDAExecutionProvider", VALID_VERSIONS, "1.30.0"),
        ("directml", "DmlExecutionProvider", DML_VERSIONS, "1.24.4"),
    ],
)
def test_target_specific_ort_version_accepts_with_versions_injection(
    tmp_path: Path, target, provider, versions, expected_ort
) -> None:
    reset_fake()
    FakeSession.actual_providers = [provider]
    fake = FakeOrt([provider], version=versions["ortVersion"])
    result = runtime_smoke.run_smoke(target, ort=fake, workdir=tmp_path, versions=versions)
    assert result["ok"] is True, result
    assert result["ortVersion"] == expected_ort
    assert result["provider"] == provider


@pytest.mark.parametrize(
    "target,provider,versions,expected_ort",
    [
        ("cpu", "CPUExecutionProvider", DML_VERSIONS, "1.30.0"),
        ("cuda", "CUDAExecutionProvider", DML_VERSIONS, "1.30.0"),
        ("directml", "DmlExecutionProvider", VALID_VERSIONS, "1.24.4"),
    ],
)
def test_target_specific_ort_version_rejects_other_target_version(
    tmp_path: Path, target, provider, versions, expected_ort
) -> None:
    reset_fake()
    FakeSession.actual_providers = [provider]
    fake = FakeOrt([provider], version=versions["ortVersion"])
    result = runtime_smoke.run_smoke(target, ort=fake, workdir=tmp_path, versions=versions)
    assert result["ok"] is False, result
    assert result["details"]["reason"] == "ort_version_mismatch"
    assert result["details"]["field"] == "ortVersion"
    assert result["details"]["expectedVersion"] == expected_ort
    assert result["details"]["actualVersion"] == versions["ortVersion"]


def test_target_specific_ort_version_reads_real_ort_version_attribute(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    reset_fake()
    FakeSession.actual_providers = ["DmlExecutionProvider"]
    fake = FakeOrt(["DmlExecutionProvider"], version="1.24.4")

    def fake_distribution_version(name: str) -> str:
        if name == "onnxruntime":
            return "9.9.9"
        if name == "opencv-python-headless":
            return "5.1.0.95"
        if name == "numpy":
            return "2.4.6"
        return ""

    monkeypatch.setattr(runtime_smoke, "_distribution_version", fake_distribution_version)
    result = runtime_smoke.run_smoke("directml", ort=fake, workdir=tmp_path, versions=None)
    assert result["ok"] is True, result
    assert result["ortVersion"] == "1.24.4"
    assert result["opencvVersion"] == "5.1.0.95"
    assert result["numpyVersion"] == "2.4.6"
    assert result["provider"] == "DmlExecutionProvider"


def test_python_default_target_ort_mapping_matches_managed_lock_versions() -> None:
    assert runtime_smoke.EXPECTED_ORT_VERSIONS == {
        "cpu": "1.30.0",
        "cuda": "1.30.0",
        "directml": "1.24.4",
    }
    assert runtime_smoke.expected_versions_for_target("directml") == {
        "opencvVersion": "5.1.0.95",
        "numpyVersion": "2.4.6",
        "ortVersion": "1.24.4",
    }
    assert runtime_smoke.expected_versions_for_target("cpu")["ortVersion"] == "1.30.0"
    assert runtime_smoke.expected_versions_for_target("cuda")["ortVersion"] == "1.30.0"


def test_cli_target_and_expected_version_flags_forward_to_run_smoke(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, dict]] = []

    def fake_run(target: str, **kwargs: object) -> dict:
        calls.append((target, kwargs))
        return {"ok": True, "target": target}

    monkeypatch.setattr(runtime_smoke, "run_smoke", fake_run)
    rc = runtime_smoke.main(["--target", "directml"])
    assert rc == 0
    assert calls[0][0] == "directml"
    assert calls[0][1]["expected_versions"] is None

    calls.clear()
    rc = runtime_smoke.main(
        [
            "--target",
            "directml",
            "--expected-opencv-version",
            "5.1.0.95",
            "--expected-numpy-version",
            "2.4.6",
            "--expected-ort-version",
            "1.24.4",
        ]
    )
    assert rc == 0
    assert calls[0][0] == "directml"
    assert calls[0][1]["expected_versions"] == {
        "opencvVersion": "5.1.0.95",
        "numpyVersion": "2.4.6",
        "ortVersion": "1.24.4",
    }
