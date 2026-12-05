# -*- coding: utf-8 -*-
"""Manifest builder — the add-on half of the handshake layout contract.

The host walks ``blender/python/dsh_blender_runtime`` and sends the digests it computed; the add-on
walks the same tree at the root it was told to install and reports differences.
Both sides must resolve entries the same way, or every session would report a
spurious ``manifest_mismatch``:

* every shipped ``.py`` file under the package root is hashed;
* keys always use ``/`` separators and are relative to the ``dsh_blender_runtime``
  package directory — never to the plugin root or the sys.path entry;
* ``__pycache__`` and non-``.py`` files never enter the set.

The digest is sha256 over the raw bytes, lowercase hex. This is layout
integrity, not authentication: a process that can rewrite the tree can rewrite
the digests.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys

PACKAGE_DIR_NAME = "dsh_blender_runtime"
MANIFEST_ROOT_KEY = "modules.json"
VERSION_RE = re.compile(r'^__version__\s*=\s*["\']([^"\'\s]+)["\']\s*$', re.MULTILINE)
_DRIVE_RE = re.compile(r"^[A-Za-z]:[\\/]")


class ManifestError(RuntimeError):
    """The tree at ``root`` cannot produce a manifest (missing file/manifest)."""

    def __init__(self, message, key=""):
        super().__init__(message)
        self.key = key


def package_dir(root):
    """Absolute ``dsh_blender_runtime`` directory for a package root (``<plugin>/py``)."""
    return os.path.join(os.path.abspath(root), PACKAGE_DIR_NAME)


def form_of(root):
    """Path family of a Blender-side root string: posix / drive / unc."""
    text = str(root or "")
    if _DRIVE_RE.match(text):
        return "drive"
    if text.startswith("\\\\"):
        return "unc"
    return "posix"


def module_entries(root):
    """[(key, path)] — every shipped ``.py`` file under the package root.

    Keys are relative to ``dsh_blender_runtime`` with ``/`` separators. The
    walker deliberately has no modules.json root key: the manifest describes the
    shipped tree, not the retired registry file. Bytecode and cache directories
    never enter the set.
    """
    base = package_dir(root)
    entries = []
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(name for name in dirnames if name != "__pycache__")
        for filename in sorted(filenames):
            if not filename.endswith(".py"):
                continue
            path = os.path.join(dirpath, filename)
            key = os.path.relpath(path, base).replace(os.sep, "/")
            entries.append((key, path))
    entries.sort(key=lambda item: item[0])
    return entries


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_version(path):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            text = handle.read()
    except OSError:
        return ""
    match = VERSION_RE.search(text)
    return match.group(1) if match else ""


def build_manifest(root):
    """Return ``(manifest, versions, manifest_ms)`` for the tree at ``root``."""
    import time

    started = time.monotonic()
    manifest = {}
    versions = {}
    for key, path in module_entries(root):
        manifest[key] = sha256_file(path)
        version = read_version(path)
        if version:
            parts = key.split("/")
            name = parts[-2] if parts[-1] == "__init__.py" and len(parts) > 1 else parts[-1][:-3]
            versions[name] = version
    elapsed = int((time.monotonic() - started) * 1000)
    return manifest, versions, elapsed


def manifest_mismatch(sent, local):
    """Keys that differ between the host digest map and the local tree."""
    sent = sent if isinstance(sent, dict) else {}
    out = []
    for key in sorted(set(sent) | set(local)):
        if key not in local:
            out.append(key + " (missing)")
        elif key not in sent:
            out.append(key + " (unexpected)")
        elif sent[key] != local[key]:
            out.append(key + " (changed)")
    return out


def loaded_versions(names=None):
    """``module name -> __version__`` for ``dsh_blender_runtime.<domain>.<name>`` in sys.modules.

    "Reload Scripts" re-executes the add-on but keeps ``dsh_blender_runtime.*`` imported;
    reporting only disk hashes would claim a version the process never ran.
    """
    wanted = set(names) if names else None
    out = {}
    for module_name in list(sys.modules):
        parts = module_name.split(".")
        if len(parts) != 3 or parts[0] != PACKAGE_DIR_NAME:
            continue
        name = parts[2]
        if wanted is not None and name not in wanted:
            continue
        version = getattr(sys.modules.get(module_name), "__version__", None)
        if isinstance(version, str) and version:
            out[name] = version
    return out
