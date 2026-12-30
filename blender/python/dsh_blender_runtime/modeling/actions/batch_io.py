# -*- coding: utf-8 -*-
"""Headless environment checks and exclusively owned batch output persistence.

Output files are written only into a directory created by this call. Cleanup
removes only regular files whose file identity proves this call created them:
model.blend is linked exclusively (never overwriting a raced path), receipts.json
is created with exclusive mode, and the temporary model name is random and
verified before removal. Foreign or raced files are preserved.
"""

import json
import os
import stat
import uuid

from .. import resources

MODEL_NAME = "model.blend"
RECEIPTS_NAME = "receipts.json"


def environment_problem(app, data, scene):
    if app is None or getattr(app, "background", None) is not True:
        return ("scope_forbidden", "batch requires a background Blender process")
    if getattr(app, "factory_startup", None) is not True:
        return ("scope_forbidden", "batch requires factory startup")
    if data is None or getattr(data, "filepath", None):
        return ("scope_forbidden", "batch must not load or touch an existing project")
    if scene is None:
        return ("unsupported", "Blender scene is unavailable")
    try:
        count = len(scene.objects)
    except Exception:
        return ("unsupported", "Blender scene objects are unavailable")
    if count != 0:
        return ("scope_forbidden", "batch requires an empty factory scene")
    return None


def environment_error():
    try:
        import bpy
    except Exception:
        return ("unsupported", "Blender Python is unavailable")
    problem = environment_problem(
        getattr(bpy, "app", None),
        getattr(bpy, "data", None),
        getattr(getattr(bpy, "context", None), "scene", None),
    )
    if problem is None:
        resources.reset_session_cache()
    return problem


def save_mainfile(path):
    import bpy

    result = bpy.ops.wm.save_as_mainfile(
        filepath=path, check_existing=False, copy=True
    )
    if isinstance(result, (set, frozenset)) and "FINISHED" not in result:
        raise RuntimeError("Blender did not finish saving model.blend")


def _stat_identity(info):
    if info is None or not stat.S_ISREG(info.st_mode):
        return None
    return (info.st_dev, info.st_ino)


def _path_identity(path):
    try:
        return _stat_identity(os.lstat(path))
    except OSError:
        return None


def _fd_identity(handle):
    try:
        return _stat_identity(os.fstat(handle.fileno()))
    except OSError:
        return None


def _track(tracked, key, path):
    identity = _path_identity(path)
    if identity is not None:
        tracked[key] = (path, identity)
    return identity


def _remove_owned(tracked, key):
    entry = tracked.pop(key, None)
    if entry is None:
        return
    path, identity = entry
    if _path_identity(path) != identity:
        return
    try:
        os.remove(path)
    except OSError:
        pass


def _cleanup_owned(output_dir, tracked):
    for key in ("partial", "model", "receipts"):
        _remove_owned(tracked, key)
    try:
        os.rmdir(output_dir)
    except OSError:
        pass


def _partial_path(output_dir):
    path = os.path.join(output_dir, ".model-" + uuid.uuid4().hex + ".blend")
    if os.path.lexists(path):
        raise RuntimeError("refusing to overwrite existing temporary model path")
    return path


def _write_partial(partial_path, save_func, tracked):
    try:
        save_func(partial_path)
    except Exception:
        _track(tracked, "partial", partial_path)
        raise
    identity = _track(tracked, "partial", partial_path)
    if identity is None or os.path.getsize(partial_path) <= 0:
        raise RuntimeError("model.blend was not written")


def _copy_exclusive(source, target):
    try:
        handle = open(target, "xb")
    except FileExistsError as error:
        raise RuntimeError("refusing to overwrite existing model.blend") from error
    identity = _fd_identity(handle)
    try:
        with handle, open(source, "rb") as original:
            while True:
                chunk = original.read(1024 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
    except Exception:
        if identity is not None and _path_identity(target) == identity:
            try:
                os.remove(target)
            except OSError:
                pass
        raise
    return identity


def _link_exclusive(source, target):
    if os.path.lexists(target):
        raise RuntimeError("refusing to overwrite existing model.blend")
    try:
        os.link(source, target)
    except FileExistsError as error:
        raise RuntimeError("refusing to overwrite existing model.blend") from error
    except OSError:
        return _copy_exclusive(source, target)
    identity = _path_identity(target)
    if identity is None:
        raise RuntimeError("model.blend was not written")
    return identity


def _remove_partial(partial_path, tracked):
    entry = tracked.get("partial")
    if entry is None or entry[0] != partial_path:
        raise RuntimeError("temporary model file ownership changed")
    if _path_identity(partial_path) != entry[1]:
        raise RuntimeError("temporary model file changed unexpectedly")
    os.remove(partial_path)
    tracked.pop("partial", None)


def _write_receipts(receipts_path, text, tracked):
    try:
        handle = open(receipts_path, "x", encoding="utf-8", newline="\n")
    except FileExistsError as error:
        raise RuntimeError("refusing to overwrite existing receipts.json") from error
    identity = _fd_identity(handle)
    if identity is None:
        identity = _path_identity(receipts_path)
    if identity is not None:
        tracked["receipts"] = (receipts_path, identity)
    with handle:
        handle.write(text)
    if _path_identity(receipts_path) != identity or os.path.getsize(receipts_path) <= 0:
        raise RuntimeError("receipts.json was not written")


def persist_outputs(output_dir, receipts_payload, *, save_func=None):
    try:
        os.mkdir(output_dir)
    except FileExistsError:
        return ("invalid_params", "output_dir must be a new directory")
    except OSError as error:
        return ("batch_save_failed", "cannot create output directory: " + str(error))
    save = save_func if save_func is not None else save_mainfile
    tracked = {}
    try:
        partial_path = _partial_path(output_dir)
        _write_partial(partial_path, save, tracked)
        model_path = os.path.join(output_dir, MODEL_NAME)
        tracked["model"] = (model_path, _link_exclusive(partial_path, model_path))
        _remove_partial(partial_path, tracked)
        text = json.dumps(
            receipts_payload,
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        )
        _write_receipts(os.path.join(output_dir, RECEIPTS_NAME), text, tracked)
        if not os.path.isfile(model_path) or os.path.getsize(model_path) <= 0:
            raise RuntimeError("model.blend was not written")
    except Exception as error:
        _cleanup_owned(output_dir, tracked)
        return ("batch_save_failed", "cannot write batch output: " + str(error))
    return None
