# -*- coding: utf-8 -*-
"""Shared, hot-invalidated model cache for worker inference and legacy detection.

The cache key is built from the resolved runtime identity plus the current
manifest / referenced-small-file content SHA-256 and weight file identity.
Small files (manifest, labels, palette, other assets) are hashed on every
request; weights are hashed on first use and re-hashed whenever their
(size, mtime_ns, fileId) stat identity changes. A content change always yields
a new key, while a same-content rewrite with a new mtime keeps the same key.

Cache entries are reference counted. When a new key arrives for the same model
stream the previous entry is retired, but an in-flight request keeps its old
loaded handle alive until its lease releases; only then is the old handle
closed and recycled. Missing or malformed manifests fail during catalog
resolution before the cache is consulted, so stale entries are never returned.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
from dataclasses import dataclass
from typing import Any, Callable, Mapping


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    try:
        handle = open(path, "rb")
    except OSError as exc:
        return "missing:" + exc.__class__.__name__ + ":" + path
    with handle:
        while True:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _stat_identity(path: str) -> tuple[int, int, int, int] | None:
    try:
        stat = os.stat(path)
    except OSError:
        return None
    return (
        int(stat.st_size),
        int(stat.st_mtime_ns),
        int(getattr(stat, "st_ino", 0) or 0),
        int(getattr(stat, "st_dev", 0) or 0),
    )


def _safe_json(value: Any) -> str:
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)
    except (TypeError, ValueError):
        return repr(value)


@dataclass
class CacheEntry:
    key: str
    loaded: Any
    refs: int
    close_fn: Callable[[Any], None]
    group: str | None
    retired: bool = False
    closed: bool = False


class CacheLease:
    """A single request's reference to a cached loaded handle."""

    def __init__(self, cache: "ModelCache", entry: CacheEntry):
        self._cache = cache
        self.entry = entry
        self._released = False

    @property
    def loaded(self) -> Any:
        return self.entry.loaded

    @property
    def key(self) -> str:
        return self.entry.key

    def release(self) -> None:
        if self._released:
            return
        self._released = True
        self._cache._release_entry(self.entry)


class ModelCache:
    """Thread-safe refcounted cache shared by all worker ops in one process."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._entries: dict[str, CacheEntry] = {}
        self._digest_cache: dict[str, tuple[tuple[int, int, int, int], str]] = {}

    def _weight_digest(self, path: str) -> str:
        absolute = os.path.abspath(path)
        identity = _stat_identity(absolute)
        if identity is None:
            return "missing:" + absolute
        with self._lock:
            cached = self._digest_cache.get(absolute)
            if cached is not None and cached[0] == identity:
                return cached[1]
        digest = _sha256_file(absolute)
        if digest.startswith("missing:"):
            return digest
        with self._lock:
            self._digest_cache[absolute] = (identity, digest)
        return digest

    def _small_digest(self, path: str) -> str:
        """Small files are re-hashed by content on every request."""
        return _sha256_file(os.path.abspath(path))

    def fingerprint_descriptor(self, descriptor: Any, runtime_identity: str) -> str:
        parts = [
            "kind=descriptor",
            "runtime=" + runtime_identity,
            "id=" + str(getattr(descriptor, "id", "")),
            "directory=" + os.path.abspath(str(getattr(descriptor, "directory", "") or "")),
        ]
        manifest_path = getattr(descriptor, "manifest_path", None)
        if manifest_path:
            parts.append("manifest=" + self._small_digest(str(manifest_path)))
        else:
            parts.append("manifest=None")
            legacy_view = {
                "version": getattr(descriptor, "version", None),
                "format": getattr(descriptor, "format", None),
                "task": getattr(descriptor, "task", None),
                "adapter_id": getattr(descriptor, "adapter_id", None),
                "adapter_version": getattr(descriptor, "adapter_version", None),
                "params": getattr(descriptor, "params", None),
                "preprocess": getattr(descriptor, "preprocess", None),
                "inputs": [
                    {
                        "name": getattr(item, "name", None),
                        "dtype": getattr(item, "dtype", None),
                        "layout": getattr(item, "layout", None),
                        "shape": [
                            [getattr(dim, "min", None), getattr(dim, "max", None)]
                            for dim in getattr(item, "shape", ())
                        ],
                        "role": getattr(item, "role", None),
                    }
                    for item in (getattr(descriptor, "inputs", ()) or ())
                ],
                "outputs": [
                    {
                        "name": getattr(item, "name", None),
                        "dtype": getattr(item, "dtype", None),
                        "layout": getattr(item, "layout", None),
                        "shape": [
                            [getattr(dim, "min", None), getattr(dim, "max", None)]
                            for dim in getattr(item, "shape", ())
                        ],
                        "role": getattr(item, "role", None),
                    }
                    for item in (getattr(descriptor, "outputs", ()) or ())
                ],
            }
            parts.append("legacy=" + _safe_json(legacy_view))
        for role, path in sorted((getattr(descriptor, "assets", {}) or {}).items()):
            parts.append("asset:" + str(role) + ":" + os.path.abspath(str(path)) + ":" + self._small_digest(str(path)))
        for role, path in sorted((getattr(descriptor, "files", {}) or {}).items()):
            parts.append("file:" + str(role) + ":" + os.path.abspath(str(path)) + ":" + self._weight_digest(str(path)))
        return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()

    def fingerprint_legacy(
        self,
        entry: Any,
        models_yml: str | None,
        runtime_identity: str,
        input_size: tuple[int, int],
    ) -> str:
        model_path = os.path.abspath(str(getattr(entry, "path", "")))
        parts = [
            "kind=legacy",
            "runtime=" + runtime_identity,
            "id=" + str(getattr(entry, "id", "")),
            "model_path=" + model_path,
            "weight=" + self._weight_digest(model_path),
            "input_size=" + _safe_json(list(input_size)),
            "width=" + str(getattr(entry, "width", None)),
            "height=" + str(getattr(entry, "height", None)),
            "mean=" + _safe_json(getattr(entry, "mean", None)),
            "scale=" + _safe_json(getattr(entry, "scale", None)),
            "rgb=" + str(bool(getattr(entry, "rgb", False))),
            "labels=" + _safe_json(list(getattr(entry, "labels", None) or ())),
            "background_label_id=" + _safe_json(getattr(entry, "background_label_id", None)),
        ]
        if models_yml:
            yml_abs = os.path.abspath(str(models_yml))
            parts.append("models_yml=" + yml_abs + ":" + self._small_digest(yml_abs))
        labels_path = getattr(entry, "labels_path", None)
        if labels_path:
            labels_abs = os.path.abspath(str(labels_path))
            parts.append("labels_path=" + labels_abs + ":" + self._small_digest(labels_abs))
        return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()

    def acquire(
        self,
        key: str,
        load_fn: Callable[[], Any],
        *,
        close_fn: Callable[[Any], None],
        group: str | None = None,
    ) -> CacheLease:
        to_close: list[CacheEntry] = []
        with self._lock:
            entry = self._entries.get(key)
            if entry is not None and not entry.closed:
                entry.refs += 1
                entry.retired = False
                if group is not None:
                    for other_key, other in list(self._entries.items()):
                        if other_key != key and other.group == group and not other.retired:
                            other.retired = True
                    to_close = self._collect_retired_locked()
            else:
                loaded = load_fn()
                entry = CacheEntry(
                    key=key,
                    loaded=loaded,
                    refs=1,
                    close_fn=close_fn,
                    group=group,
                )
                self._entries[key] = entry
                if group is not None:
                    for other_key, other in list(self._entries.items()):
                        if other_key != key and other.group == group and not other.retired:
                            other.retired = True
                    to_close = self._collect_retired_locked()
        for old in to_close:
            self._close_entry(old)
        return CacheLease(self, entry)

    def _collect_retired_locked(self) -> list[CacheEntry]:
        collected: list[CacheEntry] = []
        for key, entry in list(self._entries.items()):
            if entry.retired and entry.refs <= 0 and not entry.closed:
                self._entries.pop(key, None)
                collected.append(entry)
        return collected

    def _close_entry(self, entry: CacheEntry) -> None:
        if entry.closed:
            return
        entry.closed = True
        try:
            entry.close_fn(entry.loaded)
        except Exception:  # noqa: BLE001 - close failures must not corrupt cache refcounts
            pass
        try:
            if hasattr(entry.loaded, "closed"):
                setattr(entry.loaded, "closed", True)
        except Exception:
            pass

    def _release_entry(self, entry: CacheEntry) -> None:
        close_entry: CacheEntry | None = None
        with self._lock:
            if entry.refs > 0:
                entry.refs -= 1
            if entry.refs <= 0 and entry.retired and not entry.closed:
                if self._entries.get(entry.key) is entry:
                    self._entries.pop(entry.key, None)
                close_entry = entry
        if close_entry is not None:
            self._close_entry(close_entry)

    def clear(self) -> None:
        with self._lock:
            entries = list(self._entries.values())
            self._entries.clear()
            self._digest_cache.clear()
        for entry in entries:
            self._close_entry(entry)

    def live_keys(self) -> list[str]:
        with self._lock:
            return sorted(self._entries)


_DEFAULT_CACHE = ModelCache()


def default_cache() -> ModelCache:
    return _DEFAULT_CACHE


def cache_for_context(ctx: Mapping[str, Any] | None) -> ModelCache:
    if isinstance(ctx, Mapping):
        injected = ctx.get("cache")
        if isinstance(injected, ModelCache):
            return injected
    return _DEFAULT_CACHE


def runtime_identity_for_context(
    ctx: Mapping[str, Any] | None,
    runner: Any = None,
) -> str:
    context = ctx if isinstance(ctx, Mapping) else {}
    explicit = context.get("runtime_identity")
    if isinstance(explicit, str) and explicit.strip():
        base = explicit.strip()
    else:
        config = context.get("config") if isinstance(context.get("config"), Mapping) else {}
        relevant = {
            key: config.get(key)
            for key in ("backend", "device", "python", "venv", "executionProfile")
            if key in config
        }
        base = _safe_json(relevant)
    if runner is not None:
        base = base + "|runner=" + str(id(runner))
    return base
