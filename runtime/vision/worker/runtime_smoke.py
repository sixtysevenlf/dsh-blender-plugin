# -*- coding: utf-8 -*-
"""Runtime-generated tiny ONNX strict smoke for managed runtimes (task 5.6).

This script runs inside an isolated managed runtime venv. It generates its own
minimal valid ONNX model in a temporary directory (no repository weight or
downloaded model), creates a strict ONNX Runtime session with the expected
provider for the target, runs one forward pass and requires finite outputs.
It never falls back to CPU or another provider when an explicit GPU target is
requested.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import struct
import sys
import tempfile
from pathlib import Path
from typing import Any

sys.dont_write_bytecode = True

TARGET_PROVIDERS = {
    "cpu": "CPUExecutionProvider",
    "cuda": "CUDAExecutionProvider",
    "directml": "DmlExecutionProvider",
}
EXPECTED_OPENCV_VERSION = "5.1.0.95"
EXPECTED_NUMPY_VERSION = "2.4.6"
EXPECTED_ORT_VERSIONS = {
    "cpu": "1.30.0",
    "cuda": "1.30.0",
    "directml": "1.24.4",
}


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _varint(value: int) -> bytes:
    out = bytearray()
    value = int(value)
    if value < 0:
        value &= (1 << 64) - 1
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def _field_varint(field: int, value: int) -> bytes:
    return _varint((field << 3) | 0) + _varint(value)


def _field_bytes(field: int, payload: bytes) -> bytes:
    return _varint((field << 3) | 2) + _varint(len(payload)) + payload


def _field_str(field: int, value: str) -> bytes:
    return _field_bytes(field, value.encode("utf-8"))


def _dim(value: int) -> bytes:
    return _field_varint(1, value)


def _value_info(name: str, dims: tuple[int, ...]) -> bytes:
    shape = b"".join(_field_bytes(1, _dim(dim)) for dim in dims)
    tensor_type = _field_varint(1, 1) + _field_bytes(2, shape)  # elem_type=FLOAT(1)
    type_proto = _field_bytes(1, tensor_type)
    return _field_str(1, name) + _field_bytes(2, type_proto)


def build_tiny_onnx_bytes() -> bytes:
    """Return a valid tiny ONNX Add(X, B) model with deterministic finite output."""
    # Node: Y = Add(X, B)
    node = (
        _field_str(1, "X")
        + _field_str(1, "B")
        + _field_str(2, "Y")
        + _field_str(4, "Add")
        + _field_str(3, "add0")
    )
    raw_b = struct.pack("<2f", 1.0, 2.0)
    initializer = (
        _field_varint(1, 1)
        + _field_varint(1, 2)
        + _field_varint(2, 1)  # FLOAT
        + _field_str(8, "B")
        + _field_bytes(9, raw_b)
    )
    graph = (
        _field_bytes(1, node)
        + _field_str(2, "dsh_runtime_smoke_graph")
        + _field_bytes(5, initializer)
        + _field_bytes(11, _value_info("X", (1, 2)))
        + _field_bytes(12, _value_info("Y", (1, 2)))
    )
    opset = _field_varint(2, 13)
    model = (
        _field_varint(1, 7)  # ir_version
        + _field_str(2, "dsh-blender-runtime-smoke")
        + _field_bytes(7, graph)
        + _field_bytes(8, opset)
    )
    return model


def write_tiny_onnx(directory: Path | str) -> Path:
    target = Path(directory) / "smoke.onnx"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(build_tiny_onnx_bytes())
    return target


def _sanitize(text: Any, limit: int = 300) -> str:
    value = str(text or "")
    for key, env_value in os.environ.items():
        if isinstance(env_value, str) and len(env_value) >= 4 and re.search(
            r"(TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL)", key, re.I
        ):
            value = value.replace(env_value, "<redacted>")
    value = re.sub(
        r"(?i)\b[A-Za-z0-9_]*(?:token|secret|password|key|credential)[A-Za-z0-9_]*\s*[=:]\s*\S+",
        "<redacted>",
        value,
    )
    value = value.replace("\r", " ").replace("\n", " ").strip()
    if len(value) > limit:
        value = value[:limit]
    return value


def _failure(target: str, expected: str, reason: str, message: str = "", **extra: Any) -> dict[str, Any]:
    details: dict[str, Any] = {"expectedProvider": expected, "reason": reason}
    for key, value in extra.items():
        details[key] = value
    if message:
        details["message"] = _sanitize(message)
    return {
        "ok": False,
        "code": "vision_runtime_verify_failed",
        "stage": "verify",
        "target": target,
        "message": "managed runtime smoke failed: " + reason,
        "details": details,
    }


def _load_numpy(import_numpy: Any = None) -> Any:
    if import_numpy is not None:
        return import_numpy()
    import numpy as np  # noqa: PLC0415

    return np


def _load_cv2(import_cv2: Any = None) -> Any:
    if import_cv2 is not None:
        return import_cv2()
    import cv2  # noqa: PLC0415

    return cv2


def _distribution_version(name: str) -> str:
    try:
        from importlib import metadata  # noqa: PLC0415

        return str(metadata.version(name) or "")
    except BaseException:  # noqa: BLE001
        return ""


def expected_versions_for_target(target: str) -> dict[str, str]:
    ort_version = EXPECTED_ORT_VERSIONS.get(target)
    if target not in TARGET_PROVIDERS or ort_version is None:
        raise ValueError("unsupported managed runtime target: " + target)
    return {
        "opencvVersion": EXPECTED_OPENCV_VERSION,
        "numpyVersion": EXPECTED_NUMPY_VERSION,
        "ortVersion": ort_version,
    }


def _resolve_expected_versions(
    target: str, overrides: dict[str, Any] | None
) -> tuple[dict[str, str], str | None, dict[str, str]]:
    expected = expected_versions_for_target(target)
    if overrides is None:
        return expected, None, {}
    for key in ("opencvVersion", "numpyVersion", "ortVersion"):
        if key not in overrides or overrides[key] is None:
            continue
        supplied = str(overrides[key])
        if supplied != expected[key]:
            return (
                expected,
                "expected_version_mismatch",
                {
                    "field": key,
                    "expectedVersion": expected[key],
                    "actualVersion": _sanitize(supplied),
                },
            )
    return expected, None, {}


def _resolve_versions(
    target: str,
    ort: Any,
    cv2: Any,
    versions: dict[str, Any] | None,
    expected_versions: dict[str, Any] | None = None,
) -> tuple[dict[str, str], str | None, dict[str, str]]:
    expected, expected_reason, expected_details = _resolve_expected_versions(
        target, expected_versions
    )
    if expected_reason is not None:
        return {}, expected_reason, expected_details
    if versions is not None:
        actual = {
            "opencvVersion": str(versions.get("opencvVersion") or ""),
            "cv2Version": str(versions.get("cv2Version") or getattr(cv2, "__version__", "") or ""),
            "numpyVersion": str(versions.get("numpyVersion") or ""),
            "ortVersion": str(versions.get("ortVersion") or ""),
        }
    else:
        actual = {
            "opencvVersion": _distribution_version("opencv-python-headless"),
            "cv2Version": str(getattr(cv2, "__version__", "") or ""),
            "numpyVersion": _distribution_version("numpy"),
            "ortVersion": str(getattr(ort, "__version__", "") or "")
            or _distribution_version("onnxruntime"),
        }
    checks = [
        ("opencvVersion", expected["opencvVersion"], "opencv"),
        ("numpyVersion", expected["numpyVersion"], "numpy"),
        ("ortVersion", expected["ortVersion"], "ort"),
    ]
    for key, expected_version, label in checks:
        if not actual[key]:
            return actual, label + "_version_missing", {"expectedVersion": expected_version, "field": key}
        if actual[key] != expected_version:
            return (
                actual,
                label + "_version_mismatch",
                {
                    "expectedVersion": expected_version,
                    "actualVersion": _sanitize(actual[key]),
                    "field": key,
                },
            )
    return actual, None, {}


def _run_basic_preprocess(np: Any, cv2: Any) -> None:
    image = np.zeros((8, 8, 3), dtype=np.uint8)
    image[2:6, 2:6, 1] = 255
    converted = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
    resized = cv2.resize(converted, (4, 4))
    if getattr(resized, "shape", None) != (4, 4, 3):
        raise ValueError("unexpected preprocess shape: " + repr(getattr(resized, "shape", None)))


def run_smoke(
    target: str,
    *,
    ort: Any = None,
    workdir: Path | str | None = None,
    model_path: Path | str | None = None,
    import_ort: Any = None,
    import_cv2: Any = None,
    import_numpy: Any = None,
    versions: dict[str, Any] | None = None,
    expected_versions: dict[str, Any] | None = None,
) -> dict[str, Any]:
    expected = TARGET_PROVIDERS.get(target)
    if expected is None:
        return {
            "ok": False,
            "code": "vision_runtime_unsupported",
            "stage": "verify",
            "target": target,
            "details": {"target": target, "reason": "unsupported_target"},
        }
    temp_ctx: tempfile.TemporaryDirectory | None = None
    try:
        if ort is None:
            try:
                if import_ort is not None:
                    ort = import_ort()
                else:
                    import onnxruntime as ort  # noqa: PLC0415
            except BaseException as exc:  # noqa: BLE001
                return _failure(target, expected, "import_failed", str(exc))
        try:
            np = _load_numpy(import_numpy)
        except BaseException as exc:  # noqa: BLE001
            return _failure(target, expected, "import_failed", "numpy: " + str(exc))
        try:
            cv2 = _load_cv2(import_cv2)
        except BaseException as exc:  # noqa: BLE001
            return _failure(target, expected, "cv2_import_failed", "cv2: " + str(exc))
        actual_versions, version_reason, version_details = _resolve_versions(
            target, ort, cv2, versions, expected_versions
        )
        if version_reason is not None:
            return _failure(target, expected, version_reason, **version_details)
        try:
            _run_basic_preprocess(np, cv2)
        except BaseException as exc:  # noqa: BLE001
            return _failure(target, expected, "preprocess_failed", str(exc))
        available: list[str] = []
        try:
            raw_available = getattr(ort, "get_available_providers", lambda: [])()
            available = [str(item) for item in raw_available]
        except BaseException as exc:  # noqa: BLE001
            return _failure(target, expected, "provider_discovery_failed", str(exc))
        if workdir is None and model_path is None:
            temp_ctx = tempfile.TemporaryDirectory(prefix="dsh-runtime-smoke-")
            directory = Path(temp_ctx.name)
        elif workdir is not None:
            directory = Path(workdir)
        else:
            directory = Path(model_path).parent  # type: ignore[union-attr]
        if model_path is not None:
            path = Path(model_path)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(build_tiny_onnx_bytes())
        else:
            path = write_tiny_onnx(directory)
        raw_model = path.read_bytes()
        limitations: list[str] = []
        if target == "cuda":
            preload = getattr(ort, "preload_dlls", None)
            if callable(preload):
                try:
                    preload()
                except TypeError:
                    try:
                        preload(cuda=True, cudnn=True)
                    except BaseException:  # noqa: BLE001
                        limitations.append("preload_dlls")
                except BaseException:  # noqa: BLE001
                    limitations.append("preload_dlls")
        try:
            options = ort.SessionOptions()
        except BaseException as exc:  # noqa: BLE001
            return _failure(target, expected, "session_options_failed", str(exc))
        strict = False
        try:
            setattr(options, "disable_fallback", True)
            strict = getattr(options, "disable_fallback", False) is True
            if not strict:
                limitations.append("disable_fallback")
        except BaseException:  # noqa: BLE001
            limitations.append("disable_fallback")
        try:
            options.intra_op_num_threads = 1
        except BaseException:  # noqa: BLE001
            pass
        providers = [expected]
        try:
            session = ort.InferenceSession(
                str(path), sess_options=options, providers=providers
            )
        except BaseException as exc:  # noqa: BLE001
            return _failure(
                target,
                expected,
                "session_failed",
                exc.__class__.__name__ + ": " + str(exc),
                availableProviders=available,
                actualProviders=[],
            )
        try:
            actual = [str(item) for item in session.get_providers()]
        except BaseException as exc:  # noqa: BLE001
            return _failure(target, expected, "provider_discovery_failed", str(exc), actualProviders=[])
        if not actual or actual[0] != expected or expected not in actual:
            return _failure(
                target,
                expected,
                "provider_mismatch",
                "",
                actualProviders=actual,
                availableProviders=available,
                requestedProviders=providers,
            )
        feed = {"X": np.array([[0.5, -1.0]], dtype=np.float32)}
        try:
            raw_outputs = session.run(None, feed)
        except BaseException as exc:  # noqa: BLE001
            return _failure(
                target,
                expected,
                "inference_failed",
                exc.__class__.__name__ + ": " + str(exc),
                actualProviders=actual,
                availableProviders=available,
            )
        try:
            first = raw_outputs[0] if isinstance(raw_outputs, (list, tuple)) else raw_outputs
            if hasattr(first, "tolist"):
                first = first.tolist()
            values = first[0] if isinstance(first, list) and len(first) == 1 and isinstance(first[0], list) else first
            if not isinstance(values, list):
                values = [values]
            outputs: list[float] = []
            for item in values:
                number = float(item)
                if not math.isfinite(number):
                    return _failure(
                        target,
                        expected,
                        "nonfinite_output",
                        "",
                        actualProviders=actual,
                        availableProviders=available,
                    )
                outputs.append(number)
            if not outputs:
                return _failure(target, expected, "nonfinite_output", "", actualProviders=actual)
        except BaseException as exc:  # noqa: BLE001
            return _failure(target, expected, "output_decode_failed", str(exc), actualProviders=actual)
        return {
            "ok": True,
            "target": target,
            "provider": actual[0],
            "actualProviders": actual,
            "availableProviders": available,
            "opencvVersion": actual_versions["opencvVersion"],
            "cv2Version": actual_versions["cv2Version"],
            "numpyVersion": actual_versions["numpyVersion"],
            "ortVersion": actual_versions["ortVersion"],
            "finite": True,
            "outputs": outputs,
            "modelSha256": sha256_bytes(raw_model),
            "modelBytes": len(raw_model),
            "strictFallbackDisabled": strict,
            "limitations": limitations,
            "verificationScope": "runtime-smoke",
        }
    finally:
        if temp_ctx is not None:
            temp_ctx.cleanup()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="managed runtime strict ONNX smoke")
    parser.add_argument("--target", required=True, choices=sorted(TARGET_PROVIDERS))
    parser.add_argument("--workdir", default=None)
    parser.add_argument("--expected-opencv-version", default=None)
    parser.add_argument("--expected-numpy-version", default=None)
    parser.add_argument("--expected-ort-version", default=None)
    args = parser.parse_args(argv)
    expected_versions: dict[str, Any] = {}
    if args.expected_opencv_version is not None:
        expected_versions["opencvVersion"] = args.expected_opencv_version
    if args.expected_numpy_version is not None:
        expected_versions["numpyVersion"] = args.expected_numpy_version
    if args.expected_ort_version is not None:
        expected_versions["ortVersion"] = args.expected_ort_version
    result = run_smoke(
        args.target,
        workdir=args.workdir,
        expected_versions=expected_versions or None,
    )
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0 if result.get("ok") is True else 1


if __name__ == "__main__":
    raise SystemExit(main())
