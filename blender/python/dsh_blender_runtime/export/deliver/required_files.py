"""Verify pinned, explicit delivery records without interpreting the file format."""
import hashlib
import os
import re
import stat
import ntpath

from .common import _dv_win
from .consistency import _dv_finalize_verify, _dv_within


def _relative_name(value):
    if not isinstance(value, str) or not value or value.strip() != value:
        return None
    parts = value.replace("\\", "/").split("/")
    if any(part in ("", ".", "..") or part.endswith((" ", ".")) for part in parts):
        return None
    if ":" in value or any(ord(char) < 32 for char in value):
        return None
    if hasattr(ntpath, "isreserved"):
        reserved = ntpath.isreserved(value)
    else:
        from pathlib import PureWindowsPath
        reserved = any(PureWindowsPath(part).is_reserved() for part in parts)
    if reserved:
        return None
    return "/".join(parts)


def _file_identity(record):
    return (record.st_dev, record.st_ino, record.st_size, record.st_mtime_ns)


def _measure_file(path):
    """Read once and reject changed or replaced files during the measurement."""
    recorded = os.stat(path)
    if not stat.S_ISREG(recorded.st_mode):
        raise ValueError("要求普通文件")
    digest = hashlib.sha256()
    size = 0
    with open(path, "rb") as handle:
        if _file_identity(os.fstat(handle.fileno())) != _file_identity(recorded):
            raise ValueError("文件在打开前已变化")
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
            size += len(chunk)
        if _file_identity(os.fstat(handle.fileno())) != _file_identity(recorded):
            raise ValueError("读取时文件发生变化")
    if _file_identity(os.stat(path)) != _file_identity(recorded):
        raise ValueError("读取后路径指向发生变化")
    return {"bytes": size, "sha256": digest.hexdigest()}


def _check_required(root, entry, seen):
    if not isinstance(entry, dict) or set(entry) != {"path", "sha256", "bytes"}:
        return "invalid", "每项仅接受 path、bytes 和 sha256", None
    name = _relative_name(entry["path"])
    if not name:
        return "out_of_bounds", "仅接受交付目录内的规范相对路径", None
    if (type(entry["bytes"]) is not int or entry["bytes"] <= 0
            or not isinstance(entry["sha256"], str) or not re.fullmatch(r"[0-9a-fA-F]{64}", entry["sha256"])):
        return "invalid", "需要正整数字节数和 64 位十六进制 SHA-256", None
    path = os.path.realpath(os.path.join(root, *name.split("/")))
    if not _dv_within(root, path):
        return "out_of_bounds", "路径或链接指向交付目录外", None
    key = os.path.normcase(path)
    if key in seen:
        return "duplicate", "重复文件路径", None
    seen.add(key)
    try:
        measured = _measure_file(path)
    except FileNotFoundError:
        return "missing", "应交文件不存在", None
    except (OSError, ValueError):
        return "unreadable", "无法稳定读回该文件", None
    if measured["bytes"] != entry["bytes"] or measured["sha256"] != entry["sha256"].lower():
        return "replaced", "字节数或 SHA-256 与定稿记录不符", measured
    return "ok", "字节数和 SHA-256 一致", measured


def verify_required_files(path_or_dir, required_files, manifest, external_checks):
    summary = {key: [] for key in ("due", "delivered", "missing", "replaced", "out_of_bounds", "undeclared", "notes")}
    rejected, checks, observed, seen = [], [], {}, set()
    root = os.path.realpath(_dv_win(path_or_dir)) if isinstance(path_or_dir, str) and path_or_dir.strip() else None
    if not root or not os.path.isdir(root) or manifest != "auto" or not isinstance(required_files, list) or not required_files:
        rejected.append({"kind": "invalid", "detail": "请提供交付目录及非空 required_files，不能混用显式 manifest"})
    else:
        for index, entry in enumerate(required_files):
            name = entry.get("path") if isinstance(entry, dict) else None
            name = name.replace("\\", "/") if isinstance(name, str) else "entry_%d" % index
            summary["due"].append(name)
            kind, detail, measured = _check_required(root, entry, seen)
            checks.append({"name": "required_file:" + name, "ok": kind == "ok", "detail": detail})
            if measured is not None:
                observed[name] = measured
            if kind == "ok":
                summary["delivered"].append(name)
            else:
                rejected.append({"name": name, "kind": kind, "detail": detail})
                if kind in ("missing", "replaced", "out_of_bounds"):
                    summary[kind].append(name)
    summary["due"].sort()
    summary["delivered"].sort()
    result = {"ok": not rejected, "manifest_source": "required_files", "observed": {"files": observed},
              "checks": checks, "target": path_or_dir}
    state = {"consistency_done": True, "consistency_summary": summary, "consistency_rejected": rejected,
             "external_checks": external_checks, "hash_only": True}
    return _dv_finalize_verify(result, state)
