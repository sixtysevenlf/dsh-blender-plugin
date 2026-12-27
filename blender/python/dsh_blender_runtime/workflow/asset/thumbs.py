"""Asset thumbnail receipt generation (pure/bpy seam)."""
from __future__ import annotations

import math
import os
import struct
import tempfile
import time
import uuid
import zlib
from typing import Any


def _elapsed_ms(start: float) -> float:
    return round(max(0.0, (time.perf_counter() - start) * 1000.0), 3)


def generate_thumbnail(datablock: Any, enabled: bool = True) -> dict[str, Any]:
    """Generate an embedded asset preview when enabled.

    Failures never roll back the asset file; they return a structured
    ``{available: false, ms, reason}`` object instead. ``enabled=False`` is the
    explicit fast-save path and never invokes Blender's preview generator.
    """
    start = time.perf_counter()
    if enabled is False:
        return {"available": False, "ms": _elapsed_ms(start), "reason": "disabled"}
    if getattr(datablock, "id_type", None) == "COLLECTION":
        try:
            objects = getattr(datablock, "objects", None)
            if objects is not None and len(objects) == 0:
                return {
                    "available": False,
                    "ms": _elapsed_ms(start),
                    "reason": "empty_collection",
                }
        except Exception:
            pass
    generator = getattr(datablock, "asset_generate_preview", None)
    if not callable(generator):
        return {
            "available": False,
            "ms": _elapsed_ms(start),
            "reason": "preview_unavailable",
        }
    try:
        generator()
    except Exception as exc:
        reason = str(exc).strip() or exc.__class__.__name__
        return {"available": False, "ms": _elapsed_ms(start), "reason": reason}
    return {"available": True, "ms": _elapsed_ms(start)}


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + kind
        + payload
        + struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    )


def _encode_rgba_png(pixels: Any, width: int, height: int) -> bytes:
    expected = width * height * 4
    if len(pixels) != expected:
        raise ValueError("preview pixel length does not match dimensions")
    rgba = bytearray(expected)
    for index in range(expected):
        value = float(pixels[index])
        if not math.isfinite(value):
            raise ValueError("preview contains a non-finite pixel")
        if value <= 0.0:
            channel = 0
        elif value >= 1.0:
            channel = 255
        else:
            channel = int(round(value * 255.0))
        rgba[index] = channel
    row_bytes = width * 4
    raw = bytearray()
    for y in range(height - 1, -1, -1):
        raw.append(0)
        start = y * row_bytes
        raw.extend(rgba[start : start + row_bytes])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + _png_chunk(b"IEND", b"")
    )


def export_preview_png(preview: Any) -> dict[str, Any]:
    """Write one asset preview to a unique PNG under Python's temp directory.

    Returns ``{"available": True, "path": ...}`` or
    ``{"available": False, "reason": "missing" | "unreadable"}``. Partial
    output is always removed.
    """
    if preview is None:
        return {"available": False, "reason": "missing"}
    try:
        size = getattr(preview, "image_size", None)
        if size is None:
            size = getattr(preview, "size", None)
        if size is None or len(size) < 2:
            return {"available": False, "reason": "unreadable"}
        width = int(size[0])
        height = int(size[1])
        if width <= 0 or height <= 0 or width > 4096 or height > 4096:
            return {"available": False, "reason": "unreadable"}
        pixels = preview.image_pixels_float
        if pixels is None:
            return {"available": False, "reason": "unreadable"}
        png_bytes = _encode_rgba_png(pixels, width, height)
    except Exception:
        return {"available": False, "reason": "unreadable"}
    temp_dir = tempfile.gettempdir()
    final_path = os.path.join(temp_dir, "dsh-asset-%s.png" % uuid.uuid4().hex)
    temp_path = None
    try:
        if not os.path.isdir(temp_dir):
            os.makedirs(temp_dir, exist_ok=True)
        fd, temp_path = tempfile.mkstemp(prefix=".dsh-asset-", suffix=".tmp", dir=temp_dir)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(png_bytes)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_path, final_path)
            temp_path = None
        except Exception:
            try:
                os.close(fd)
            except OSError:
                pass
            raise
        return {"available": True, "path": final_path}
    except Exception:
        if temp_path:
            try:
                os.unlink(temp_path)
            except OSError:
                pass
        try:
            if os.path.exists(final_path):
                os.unlink(final_path)
        except OSError:
            pass
        return {"available": False, "reason": "unreadable"}
