# -*- coding: utf-8 -*-
"""Read-only native library preparation and fd-level diagnostics isolation for ORT.

ONNX Runtime's CUDA/cuDNN dependencies installed by pip are not on the
process DLL search path on Windows and ORT 1.30 can write native ``EP Error``
and fallback diagnostics directly to fd 1/2.  The worker protocol owns fd 1,
so every ORT native operation that can emit diagnostics runs with fd 1/2
redirected into bounded temporary buffers; sanitized text is only emitted to
stderr or structured error details, never to the protocol stream.
"""
from __future__ import annotations

import codecs
import ctypes
import inspect
import os
import platform
import re
import sys
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterator, TypeVar

MAX_NATIVE_CAPTURE_BYTES = 8192
MAX_NATIVE_TEXT_CHARS = 1200
MAX_DETAIL_TEXT_CHARS = 600

T = TypeVar("T")


@dataclass
class NativeOutput:
    """Bounded capture of native stdout/stderr emitted during one operation."""

    stdout: str = ""
    stderr: str = ""
    bytes: int = 0
    truncated: bool = False

    def has_output(self) -> bool:
        return bool(self.stdout or self.stderr)

    def sanitized(self, limit: int = MAX_NATIVE_TEXT_CHARS) -> str:
        pieces: list[str] = []
        if self.stdout:
            pieces.append("stdout: " + sanitize_native_text(self.stdout, limit))
        if self.stderr:
            pieces.append("stderr: " + sanitize_native_text(self.stderr, limit))
        return sanitize_native_text(" | ".join(pieces), limit)

    def as_details(self, limit: int = MAX_DETAIL_TEXT_CHARS) -> dict[str, Any]:
        return {
            "stdout": sanitize_native_text(self.stdout, limit),
            "stderr": sanitize_native_text(self.stderr, limit),
            "bytes": self.bytes,
            "truncated": self.truncated,
        }


_SECRET_URL_RE = re.compile(r"(https?://)[^\s/@:]+:[^\s/@]+@", re.IGNORECASE)
_BEARER_RE = re.compile(r"(\bbearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_SECRET_KEY_RE = re.compile(
    r"((?:authorization|token|password|passwd|secret|api[_-]?key)\s*[:=]\s*)[^\s;,]+",
    re.IGNORECASE,
)
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_ANSI_RE = re.compile(
    r"\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])"
)


def _strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text)


def sanitize_native_text(text: Any, limit: int = MAX_NATIVE_TEXT_CHARS) -> str:
    """Redact credentials and bound native diagnostic text to one short line.

    ANSI/CSI/SGR terminal noise is removed before credential regexes run so
    interrupted or wrapped secrets cannot hide behind control sequences; the
    complete readable text is redacted before whitespace folding and truncation.
    """
    raw = "" if text is None else str(text)
    raw = raw.replace("\r\n", "\n").replace("\r", "\n")
    raw = _strip_ansi(raw)
    raw = _SECRET_URL_RE.sub(r"\1[redacted]@", raw)
    raw = _BEARER_RE.sub(r"\1[redacted]", raw)
    raw = _SECRET_KEY_RE.sub(r"\1[redacted]", raw)
    raw = _CONTROL_RE.sub(" ", raw)
    raw = re.sub(r"\s+", " ", raw).strip()
    if limit > 0 and len(raw) > limit:
        raw = raw[: max(0, limit - 3)] + "..."
    return raw


def _looks_like_utf16le(raw: bytes) -> bool:
    if len(raw) < 4:
        return False
    sample = raw[:256]
    pairs = min(len(sample) // 2, 128)
    if pairs < 2:
        return False
    odd_nuls = sum(1 for index in range(1, pairs * 2, 2) if sample[index] == 0)
    even_nuls = sum(1 for index in range(0, pairs * 2, 2) if sample[index] == 0)
    return odd_nuls >= max(2, pairs // 3) and odd_nuls > even_nuls * 2


def _decode_utf16(raw: bytes, byteorder: str) -> str:
    body = raw[: len(raw) - (len(raw) % 2)]
    if byteorder == "utf-16-le":
        while len(body) >= 2:
            unit = int.from_bytes(body[-2:], "little")
            if 0xD800 <= unit <= 0xDBFF:
                body = body[:-2]
            else:
                break
    else:
        while len(body) >= 2:
            unit = int.from_bytes(body[-2:], "big")
            if 0xD800 <= unit <= 0xDBFF:
                body = body[:-2]
            else:
                break
    if not body:
        return ""
    try:
        return body.decode(byteorder)
    except UnicodeDecodeError:
        return body.decode(byteorder, errors="replace")


def _decode_utf8_prefix(raw: bytes) -> str:
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    try:
        return decoder.decode(raw, final=False)
    except Exception:
        return raw.decode("utf-8", errors="replace")


def decode_native_bytes(raw: bytes) -> str:
    """Decode captured fd bytes using BOM / UTF-16LE wide-NUL shape or UTF-8."""
    if not raw:
        return ""
    if raw.startswith(b"\xff\xfe"):
        return _decode_utf16(raw[2:], "utf-16-le")
    if raw.startswith(b"\xfe\xff"):
        return _decode_utf16(raw[2:], "utf-16-be")
    if _looks_like_utf16le(raw):
        return _decode_utf16(raw, "utf-16-le")
    return _decode_utf8_prefix(raw)


def combine_native_outputs(*outputs: NativeOutput | None) -> NativeOutput:
    stdout_parts: list[str] = []
    stderr_parts: list[str] = []
    total_bytes = 0
    truncated = False
    for item in outputs:
        if item is None:
            continue
        if item.stdout:
            stdout_parts.append(item.stdout)
        if item.stderr:
            stderr_parts.append(item.stderr)
        total_bytes += max(0, int(item.bytes))
        truncated = truncated or bool(item.truncated)
    return NativeOutput(
        stdout=" ".join(stdout_parts),
        stderr=" ".join(stderr_parts),
        bytes=total_bytes,
        truncated=truncated,
    )


def raw_reason(native: NativeOutput | None, error_or_message: Any, limit: int = MAX_NATIVE_TEXT_CHARS) -> str:
    """Return a bounded sanitized summary preferring captured native diagnostics."""
    base = ""
    if isinstance(error_or_message, BaseException):
        base = str(error_or_message).splitlines()[0] if str(error_or_message) else error_or_message.__class__.__name__
    elif error_or_message is not None:
        base = str(error_or_message).splitlines()[0] if str(error_or_message) else ""
    base = sanitize_native_text(base, limit)
    if native is not None and native.has_output():
        captured = native.sanitized(limit)
        if base and base not in captured:
            return sanitize_native_text(captured + " | " + base, limit)
        return captured
    return base


@contextmanager
def isolate_native_output(limit_bytes: int = MAX_NATIVE_CAPTURE_BYTES) -> Iterator[NativeOutput]:
    """Redirect fd 1/2 (and Python prints) to bounded temp files for one call."""
    native = NativeOutput()
    out_file = None
    err_file = None
    saved1 = None
    saved2 = None
    redirected = False
    try:
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.flush()
            except Exception:
                pass
        out_file = tempfile.TemporaryFile()
        err_file = tempfile.TemporaryFile()
        saved1 = os.dup(1)
        saved2 = os.dup(2)
        os.dup2(out_file.fileno(), 1)
        os.dup2(err_file.fileno(), 2)
        redirected = True
    except BaseException:
        if saved1 is not None:
            try:
                os.close(saved1)
            except OSError:
                pass
        if saved2 is not None:
            try:
                os.close(saved2)
            except OSError:
                pass
        for item in (out_file, err_file):
            if item is not None:
                try:
                    item.close()
                except Exception:
                    pass
        out_file = err_file = None
        saved1 = saved2 = None
        redirected = False
    try:
        yield native
    finally:
        if redirected:
            for stream in (sys.stdout, sys.stderr):
                try:
                    stream.flush()
                except Exception:
                    pass
            try:
                os.dup2(saved1, 1)
            except OSError:
                pass
            try:
                os.dup2(saved2, 2)
            except OSError:
                pass
            for name, item in (("stdout", out_file), ("stderr", err_file)):
                if item is None:
                    continue
                try:
                    item.flush()
                    size = os.fstat(item.fileno()).st_size
                    item.seek(0)
                    data = item.read(limit_bytes + 1)
                    text = sanitize_native_text(
                        decode_native_bytes(data[:limit_bytes]),
                        MAX_NATIVE_TEXT_CHARS,
                    )
                    setattr(native, name, text)
                    native.bytes += max(0, int(size))
                    if size > limit_bytes:
                        native.truncated = True
                except Exception:
                    pass
                try:
                    item.close()
                except Exception:
                    pass
            for saved in (saved1, saved2):
                if saved is not None:
                    try:
                        os.close(saved)
                    except OSError:
                        pass


def run_native(fn: Callable[[], T]) -> tuple[T | None, BaseException | None, NativeOutput]:
    """Run fn with fd-level capture; return result, error and bounded native text."""
    result: T | None = None
    error: BaseException | None = None
    with isolate_native_output() as native:
        try:
            result = fn()
        except BaseException as exc:  # noqa: BLE001 - ORT/native raises various types
            error = exc
    return result, error, native


def emit_native_log(native: NativeOutput | None, *, context: str = "onnxruntime") -> None:
    """Write bounded sanitized native diagnostics to stderr, never to stdout."""
    if native is None or not native.has_output():
        return
    text = native.sanitized(MAX_NATIVE_TEXT_CHARS)
    if not text:
        return
    try:
        sys.stderr.write("[vision-worker] ort native " + str(context) + ": " + text + "\n")
        sys.stderr.flush()
    except Exception:
        pass


def _preload_kwargs(fn: Callable[..., Any]) -> dict[str, Any]:
    try:
        signature = inspect.signature(fn)
    except (TypeError, ValueError):
        return {"cuda": True, "cudnn": True}
    params = signature.parameters
    if any(item.kind == inspect.Parameter.VAR_KEYWORD for item in params.values()):
        return {"cuda": True, "cudnn": True}
    kwargs: dict[str, Any] = {}
    if "cuda" in params:
        kwargs["cuda"] = True
    if "cudnn" in params:
        kwargs["cudnn"] = True
    return kwargs


def _site_packages_from_ort(ort: Any) -> Path | None:
    raw = getattr(ort, "__file__", None)
    if not isinstance(raw, str) or not raw:
        return None
    try:
        path = Path(raw).resolve()
    except OSError:
        return None
    if path.parent.name.lower() == "onnxruntime":
        return path.parent.parent
    return None


def _fallback_preload(ort: Any) -> list[Any]:
    """Read-only fallback for older ORT builds without public preload_dlls()."""
    site = _site_packages_from_ort(ort)
    if site is None:
        return []
    nvidia = site / "nvidia"
    if not nvidia.is_dir():
        return []
    handles: list[Any] = []
    errors: list[str] = []
    lib_dirs: list[Path] = []
    if os.name == "nt":
        machine = platform.machine().lower()
        arch = "arm64" if machine in ("arm64", "aarch64") else "x86_64"
        for cu in sorted(nvidia.glob("cu*")):
            if not cu.is_dir():
                continue
            for sub in (cu / "bin" / arch, cu / "bin"):
                if sub.is_dir() and sub not in lib_dirs:
                    lib_dirs.append(sub)
        cudnn_bin = nvidia / "cudnn" / "bin"
        if cudnn_bin.is_dir():
            lib_dirs.append(cudnn_bin)
        add_dll = getattr(os, "add_dll_directory", None)
        if callable(add_dll):
            for directory in lib_dirs:
                try:
                    handles.append(add_dll(str(directory)))
                except OSError as exc:
                    errors.append(directory.name + ": " + str(exc))
        else:
            for directory in lib_dirs:
                for item in sorted(directory.glob("*.dll")):
                    if not item.is_file():
                        continue
                    try:
                        handles.append(ctypes.CDLL(str(item)))
                    except OSError as exc:
                        errors.append(item.name + ": " + str(exc))
    else:
        for cu in sorted(nvidia.glob("cu*")):
            lib = cu / "lib"
            if lib.is_dir():
                lib_dirs.append(lib)
        cudnn_lib = nvidia / "cudnn" / "lib"
        if cudnn_lib.is_dir():
            lib_dirs.append(cudnn_lib)
        patterns = (
            "libcudart.so*",
            "libcublasLt.so*",
            "libcublas.so*",
            "libcufft.so*",
            "libcurand.so*",
            "libnvrtc.so*",
            "libcudnn.so*",
        )
        for directory in lib_dirs:
            for pattern in patterns:
                for item in sorted(directory.glob(pattern)):
                    if not item.is_file():
                        continue
                    try:
                        handles.append(ctypes.CDLL(str(item)))
                    except OSError as exc:
                        errors.append(item.name + ": " + str(exc))
    if errors:
        raise RuntimeError("; ".join(errors[:4]))
    return handles


def preload_ort_libraries(ort: Any) -> Any:
    """Make already-installed CUDA/cuDNN libraries visible, read-only only.

    When ORT exposes public ``preload_dlls`` it is called without a directory so
    ORT resolves its own site-packages layout (Windows ``nvidia/cu13/bin/x86_64``
    and ``nvidia/cudnn/bin``; Linux ``nvidia/cu13/lib`` and ``nvidia/cudnn/lib``).
    No PATH/venv/system changes and no installs are performed.
    """
    fn = getattr(ort, "preload_dlls", None)
    if callable(fn):
        return fn(**_preload_kwargs(fn))
    return _fallback_preload(ort)
