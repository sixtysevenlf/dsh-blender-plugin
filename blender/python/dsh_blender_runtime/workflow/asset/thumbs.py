"""Asset thumbnail receipt generation (pure/bpy seam)."""
from __future__ import annotations

import time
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
