"""Add-on local JSONL logging using only the Python standard library.

Each add-on process writes one rotating file ``addon-<pid>.log`` inside its
per-instance directory ``<base>/<safe-instance>/`` and holds the matching
``addon-<pid>.lock`` OS file lock for its lifetime.  Logging failures never
raise to command handlers: they fall back to stderr, set ``degraded`` and
publish the state through listeners (used to send the canonical ``log_state``
event over the existing Gateway event frame).
"""

from __future__ import annotations

import atexit
import json
import logging
import logging.handlers
import os
import re
import sys
import time
import traceback
from datetime import datetime, timezone

REDACTED = "[REDACTED]"
SERVICE = "addon"
LOGGER_NAME = "dsh_blender_addon"

MAX_STRING = 8192
MAX_TRACEBACK = 4000
MAX_RAW = 512
MAX_DEPTH = 8
MAX_ARRAY = 50
MAX_OBJECT_KEYS = 100
EVENT_MAX_BYTES = 32768

DEFAULT_LEVEL = "info"
LEVELS = ("debug", "info", "warn", "error")
_LEVEL_NUMS = {"debug": 10, "info": 20, "warn": 30, "error": 40}
_LOGGING_NUMS = {"debug": logging.DEBUG, "info": logging.INFO,
                 "warn": logging.WARNING, "error": logging.ERROR}
_LEVEL_NAMES = {10: "debug", 20: "info", 30: "warn", 40: "error"}

DEFAULT_MAX_BYTES = 5000000
MIN_MAX_BYTES = 1024
MAX_MAX_BYTES = 1073741824
DEFAULT_KEEP = 3
MIN_KEEP = 1
MAX_KEEP = 100

_PROTECTED_KEYS = frozenset({
    "ts", "level", "event", "service", "pid", "instanceId",
    "requestId", "addonRequestId", "jobId",
})
_SENSITIVE_KEYS = frozenset({
    "authorization", "proxyauthorization", "cookie", "setcookie", "token",
    "accesstoken", "refreshtoken", "idtoken", "authtoken", "apikey", "secret",
    "clientsecret", "password", "passwd", "pwd", "privatekey", "credential",
    "credentials", "accesskey",
})
_TEXT_KEY_WORDS = (
    "authorization|proxyauthorization|cookie|set-cookie|token|access[_-]?token|"
    "refresh[_-]?token|id[_-]?token|api[_-]?key|secret|client[_-]?secret|"
    "password|passwd|private[_-]?key|credentials?|access[_-]?key"
)
_BEARER_RE = re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]+", re.I)
_SK_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{6,}\b")
_URL_CRED_RE = re.compile(r"(https?://)[^\s/@:]+:[^\s/@]*@", re.I)
_QUOTED_RE = re.compile(
    r"""(["'])(%s)\1(\s*:\s*)(["'])(.*?)\4""" % _TEXT_KEY_WORDS, re.I)
_PLAIN_RE = re.compile(
    r"""(^|[^A-Za-z0-9_])(%s)(\s*[=:]\s*)("?)([^"'\s,;&]+)""" % _TEXT_KEY_WORDS,
    re.I,
)
_LOCK_NAME_RE = re.compile(r"^addon-(\d+)\.lock$")
_ATEXIT_REGISTERED = False


def _new_state():
    return {
        "configured": False,
        "signature": None,
        "instance_id": "",
        "base_dir": None,
        "instance_dir": None,
        "log_path": None,
        "lock_path": None,
        "lock_handle": None,
        "lock_backend": None,
        "handler": None,
        "level": DEFAULT_LEVEL,
        "max_bytes": DEFAULT_MAX_BYTES,
        "keep": DEFAULT_KEEP,
        "degraded": False,
        "last_error": None,
        "last_stderr_at": None,
    }


_state = _new_state()
_listeners = []


def normalize_key(key):
    return re.sub(r"[^a-z0-9]", "", str(key).lower())


def is_sensitive_key(key):
    normalized = normalize_key(key)
    if not normalized:
        return False
    if normalized in _SENSITIVE_KEYS:
        return True
    return any(
        normalized.endswith(item) and len(normalized) > len(item)
        for item in _SENSITIVE_KEYS
    )


def _replace_quoted(match):
    quote, key, sep, quote2 = match.group(1), match.group(2), match.group(3), match.group(4)
    return "%s%s%s%s%s%s%s" % (quote, key, quote, sep, quote2, REDACTED, quote2)


def _replace_plain(match):
    prefix, key, sep, quote = match.group(1), match.group(2), match.group(3), match.group(4)
    return "%s%s%s%s%s" % (prefix, key, sep, quote, REDACTED)


def redact_text(value):
    text = value if isinstance(value, str) else str("" if value is None else value)
    text = _BEARER_RE.sub("Bearer " + REDACTED, text)
    text = _SK_RE.sub(REDACTED, text)
    text = _URL_CRED_RE.sub(r"\1" + REDACTED + "@", text)
    text = _QUOTED_RE.sub(_replace_quoted, text)
    text = _PLAIN_RE.sub(_replace_plain, text)
    return text


def _clip(value, max_len):
    length = len(value)
    if length <= max_len:
        return value, False
    if max_len <= 0:
        return "", True
    marker = "…[truncated %d chars]" % (length - max(0, max_len - 24))
    if len(marker) >= max_len:
        marker = ("…" + marker)[:max_len]
    keep = max(0, max_len - len(marker))
    return value[:keep] + marker, True


def sanitize_traceback(text, max_len=MAX_TRACEBACK):
    redacted = redact_text("" if text is None else str(text))
    if len(redacted) <= max_len:
        return redacted
    lines = re.split(r"\r?\n", redacted)
    last = next((line.strip() for line in reversed(lines) if line.strip()), "")
    exc_like = re.search(
        r"(?:^|[\s.])(?:[A-Za-z_][A-Za-z0-9_.]*)?(?:Error|Exception|Warning|Interrupt|Exit)(?::|\b)",
        last,
    )
    if last and exc_like and len(last) < max_len // 2:
        omitted = len(redacted) - len(last)
        marker = "\n…[truncated %d chars]" % omitted
        head_len = max(0, max_len - len(last) - len(marker) - 1)
        head = redacted[:head_len].rstrip()
        return _clip(head + marker + "\n" + last, max_len)[0]
    return _clip(redacted, max_len)[0]


def format_traceback(exc):
    if isinstance(exc, BaseException):
        raw = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)).rstrip("\n")
    elif isinstance(exc, str):
        raw = exc
    else:
        raw = str(exc)
    return sanitize_traceback(raw, MAX_TRACEBACK)


def _bound_string(value, path, leaf, state):
    lower = leaf.lower()
    if "stack" in lower or "traceback" in lower:
        sanitized = sanitize_traceback(value, MAX_TRACEBACK)
        if len(sanitized) < len(value) or redact_text(value) != value:
            state["paths"].append(path)
            state["truncated"] = True
        return sanitized
    redacted = redact_text(value)
    if lower == "raw":
        clipped, truncated = _clip(redacted, MAX_RAW)
        if truncated or redacted != value:
            state["paths"].append(path)
            state["truncated"] = True
        return clipped
    clipped, truncated = _clip(redacted, MAX_STRING)
    if truncated:
        state["paths"].append(path)
        state["truncated"] = True
    return clipped


def _bound_sequence(value, path, depth, seen, state):
    max_items = MAX_OBJECT_KEYS if isinstance(value, dict) else MAX_ARRAY
    if isinstance(value, dict):
        out = {}
        entries = list(value.items())[:max_items]
        for key, item in entries:
            child_path = path + "." + str(key) if path else str(key)
            if is_sensitive_key(key):
                out[key] = REDACTED if item is not None else None
                continue
            out[key] = _bound_value(item, child_path, depth + 1, seen, state)
        if len(value) > max_items:
            state["paths"].append(path)
            state["truncated"] = True
        return out
    out = [_bound_value(item, "%s.%d" % (path, index), depth + 1, seen, state)
           for index, item in enumerate(value[:MAX_ARRAY])]
    if len(value) > MAX_ARRAY:
        out.append("…[truncated %d items]" % (len(value) - MAX_ARRAY))
        state["paths"].append(path)
        state["truncated"] = True
    return out


def _bound_value(value, path, depth, seen, state):
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        leaf = path.split(".")[-1] if path else ""
        return _bound_string(value, path, leaf, state)
    if isinstance(value, (bytes, bytearray)):
        return _bound_string(value.decode("utf-8", "replace"), path,
                             path.split(".")[-1] if path else "", state)
    if isinstance(value, BaseException):
        value = {"name": type(value).__name__, "message": str(value), "stack": format_traceback(value)}
    if not isinstance(value, (dict, list, tuple)):
        return _bound_string(str(value), path, path.split(".")[-1] if path else "", state)
    if isinstance(value, tuple):
        value = list(value)
    marker = id(value)
    if marker in seen:
        state["paths"].append(path)
        state["truncated"] = True
        return "[Circular]"
    seen.add(marker)
    if depth >= MAX_DEPTH:
        state["paths"].append(path)
        state["truncated"] = True
        return "[MaxDepth]"
    return _bound_sequence(value, path, depth, seen, state)


def _bound_fields(fields):
    state = {"truncated": False, "paths": []}
    out = {}
    for key, value in fields.items():
        if value is None and key not in _PROTECTED_KEYS:
            out[key] = None
            continue
        if is_sensitive_key(key):
            out[key] = REDACTED if value is not None else None
            continue
        out[key] = _bound_value(value, str(key), 0, set(), state)
    paths = sorted(set(path for path in state["paths"] if path))
    return {
        "fields": out,
        "truncatedFields": paths,
        "logPayloadTruncated": state["truncated"] or bool(paths),
    }


def _json_bytes(value):
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str).encode("utf-8"))


def _merge_truncated(out, paths):
    existing = out.get("truncatedFields")
    merged = set(existing if isinstance(existing, list) else [])
    merged.update(paths)
    out["truncatedFields"] = sorted(str(item) for item in merged)
    out["log_payload_truncated"] = True


def _compress_large_fields(out):
    paths = []
    for key, value in list(out.items()):
        if key in _PROTECTED_KEYS or key in ("truncatedFields", "log_payload_truncated"):
            continue
        if isinstance(value, str) and len(value) > 256:
            out[key] = _clip(value, 256)[0]
            paths.append(key)
        elif isinstance(value, list) and len(value) > 8:
            out[key] = value[:8]
            paths.append(key)
        elif isinstance(value, dict) and _json_bytes(value) > 1024:
            out[key] = _clip(json.dumps(value, ensure_ascii=False, default=str), 512)[0]
            paths.append(key)
    return paths


def _drop_until_budget(out, max_bytes):
    dropped = []
    candidates = [key for key in list(out) if key not in _PROTECTED_KEYS
                  and key not in ("truncatedFields", "log_payload_truncated")]
    candidates.sort(key=lambda key: (-_json_bytes(out[key]), key))
    for key in candidates:
        if _json_bytes(out) <= max_bytes:
            break
        out.pop(key, None)
        dropped.append(key)
    return dropped


def _enforce_event_budget(event, max_bytes=EVENT_MAX_BYTES):
    bounded = _bound_fields(event)
    out = dict(bounded["fields"])
    if bounded["logPayloadTruncated"]:
        _merge_truncated(out, bounded["truncatedFields"])
    if _json_bytes(out) <= max_bytes:
        return out
    compressed = _compress_large_fields(out)
    if compressed:
        _merge_truncated(out, compressed)
    if _json_bytes(out) <= max_bytes:
        return out
    dropped = _drop_until_budget(out, max_bytes)
    if dropped:
        _merge_truncated(out, dropped)
    if _json_bytes(out) > max_bytes:
        minimal = {key: out[key] for key in _PROTECTED_KEYS if key in out}
        if isinstance(out.get("truncatedFields"), list):
            minimal["truncatedFields"] = out["truncatedFields"]
        minimal["log_payload_truncated"] = True
        return minimal
    return out


def _iso_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _build_event(level, event_name, fields, instance_id):
    base = {
        "ts": _iso_now(),
        "level": level,
        "event": str(event_name),
        "service": SERVICE,
        "pid": os.getpid(),
        "instanceId": instance_id if instance_id else str(fields.get("instanceId") or ""),
    }
    for key, value in fields.items():
        if key in ("ts", "level", "event", "service", "pid"):
            continue
        base[key] = value
    return _enforce_event_budget(base)


class _JsonFormatter(logging.Formatter):
    def format(self, record):
        fields = dict(getattr(record, "dsh_fields", None) or {})
        event_name = getattr(record, "event_name", "") or record.getMessage()
        level = _LEVEL_NAMES.get(record.levelno, "info")
        instance_id = getattr(record, "dsh_instance_id", None) or _state["instance_id"]
        try:
            built = _build_event(level, event_name, fields, instance_id)
            return json.dumps(built, ensure_ascii=False, separators=(",", ":"), default=str)
        except Exception as exc:  # never raise out of formatting
            fallback = {"ts": _iso_now(), "level": level, "event": str(event_name),
                        "service": SERVICE, "pid": os.getpid(),
                        "instanceId": instance_id, "format_error": str(exc)[:200]}
            return json.dumps(fallback, ensure_ascii=False, separators=(",", ":"))


def _stderr_write(text):
    try:
        sys.stderr.write(text)
        sys.stderr.flush()
    except Exception:
        pass


def _stderr_notice(message, force=False):
    now = time.monotonic()
    last = _state.get("last_stderr_at")
    if not force and last is not None and now - last < 5.0:
        return
    _state["last_stderr_at"] = now
    _stderr_write("[addon-log] %s\n" % message)


def _notify_listeners():
    if not _listeners:
        return
    snapshot = get_log_state()
    for callback in list(_listeners):
        try:
            callback(dict(snapshot))
        except Exception:
            pass


def _mark_degraded(message):
    previous = (_state["degraded"], _state["last_error"])
    _state["degraded"] = True
    _state["last_error"] = str(message)[:500]
    _stderr_notice("addon_log_degraded: " + str(message), force=not previous[0])
    if (_state["degraded"], _state["last_error"]) != previous:
        _notify_listeners()


def _handle_emit_failure(exc, record=None, formatter=None):
    message = "%s: %s" % (type(exc).__name__, exc)
    _mark_degraded(message)
    if record is None:
        return
    try:
        if formatter is not None:
            line = formatter(record)
        else:
            fields = dict(getattr(record, "dsh_fields", None) or {})
            level = _LEVEL_NAMES.get(record.levelno, "info")
            line = json.dumps(
                _build_event(level, getattr(record, "event_name", ""), fields, _state["instance_id"]),
                ensure_ascii=False, separators=(",", ":"), default=str,
            )
        _stderr_write(line + "\n")
    except Exception:
        pass


class _SafeRotatingFileHandler(logging.handlers.RotatingFileHandler):
    def __init__(self, filename, max_bytes, keep):
        super().__init__(filename, maxBytes=max_bytes, backupCount=keep,
                         encoding="utf-8", delay=True)

    def _emit_inner(self, record):
        super().emit(record)

    def emit(self, record):
        try:
            self._emit_inner(record)
        except Exception as exc:
            _handle_emit_failure(exc, record, self.format)


class _StderrJsonHandler(logging.Handler):
    def emit(self, record):
        try:
            _stderr_write(self.format(record) + "\n")
        except Exception as exc:
            _handle_emit_failure(exc, record, None)


def _detect_lock_backend():
    return "msvcrt" if os.name == "nt" else "fcntl"


def _ensure_lock_byte(handle):
    handle.seek(0, os.SEEK_END)
    if handle.tell() == 0:
        handle.write(b"\0")
        handle.flush()
    handle.seek(0)


def _acquire_os_lock(handle, blocking=False, backend=None):
    backend = backend or _detect_lock_backend()
    try:
        if backend == "msvcrt":
            import msvcrt
            handle.seek(0)
            mode = msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK
            msvcrt.locking(handle.fileno(), mode, 1)
            return True
        import fcntl
        flags = fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB)
        fcntl.flock(handle.fileno(), flags)
        return True
    except OSError:
        return False


def _release_os_lock(handle, backend=None):
    backend = backend or _detect_lock_backend()
    try:
        if backend == "msvcrt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            return
        import fcntl
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    except OSError:
        pass


def _open_and_lock_current(lock_path):
    handle = open(lock_path, "a+b")
    try:
        _ensure_lock_byte(handle)
        backend = _detect_lock_backend()
        if not _acquire_os_lock(handle, blocking=False, backend=backend):
            raise OSError("could not acquire addon log lock %s" % lock_path)
        _state["lock_backend"] = backend
        _state["lock_handle"] = handle
    except BaseException:
        try:
            handle.close()
        except OSError:
            pass
        raise


def _remove_stale_pid_logs(instance_dir, pid):
    prefix = "addon-%d.log" % pid
    for name in sorted(os.listdir(instance_dir)):
        if name == prefix or name.startswith(prefix + "."):
            os.remove(os.path.join(instance_dir, name))


def _cleanup_stale_pid_files(instance_dir, current_pid):
    errors = []
    try:
        names = sorted(os.listdir(instance_dir))
    except OSError as exc:
        return ["cannot list addon log directory: %s" % exc]
    for name in names:
        match = _LOCK_NAME_RE.match(name)
        if match is None or int(match.group(1)) == current_pid:
            continue
        pid = int(match.group(1))
        lock_path = os.path.join(instance_dir, name)
        handle = None
        try:
            handle = open(lock_path, "r+b")
            _ensure_lock_byte(handle)
            if not _acquire_os_lock(handle, blocking=False):
                continue
            _remove_stale_pid_logs(instance_dir, pid)
            _release_os_lock(handle)
            handle.close()
            handle = None
            os.remove(lock_path)
        except OSError as exc:
            errors.append("cannot clean addon log files for pid %d: %s" % (pid, exc))
        finally:
            if handle is not None:
                try:
                    _release_os_lock(handle)
                except Exception:
                    pass
                try:
                    handle.close()
                except OSError:
                    pass
    return errors


def _resolve_base_dir(env, homedir=None):
    override = (env.get("DSH_BLENDER_ADDON_LOG_DIR") or "").strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    shared = (env.get("DSH_BLENDER_SHARED_HOME") or "").strip()
    if shared:
        root = os.path.abspath(os.path.expanduser(shared))
    else:
        dsh_home = (env.get("DSH_HOME") or "").strip()
        if dsh_home:
            root = os.path.join(os.path.abspath(dsh_home), "dsh-blender")
        else:
            home = homedir if homedir is not None else os.path.expanduser("~")
            root = os.path.join(home, ".dsh", "dsh-blender")
    return os.path.join(root, "runtime", "logs", "addon")


def sanitize_instance(instance_id):
    safe = re.sub(r"[^A-Za-z0-9_.-]", "_", "" if instance_id is None else str(instance_id))[:64]
    if safe in ("", ".", ".."):
        return "unknown"
    return safe


def _parse_level(raw, warnings):
    if raw is None or str(raw).strip() == "":
        return DEFAULT_LEVEL
    value = str(raw).strip().lower()
    if value in LEVELS:
        return value
    warnings.append(("DSH_BLENDER_LOG_LEVEL", str(raw), DEFAULT_LEVEL))
    return DEFAULT_LEVEL


def _parse_int(raw, default, low, high, warnings, key):
    if raw is None or str(raw).strip() == "":
        return default
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        warnings.append((key, str(raw), default))
        return default
    if value < low or value > high:
        warnings.append((key, str(raw), default))
        return default
    return value


def _resolve_config(env, level, max_bytes, keep):
    warnings = []
    resolved_level = _parse_level(level if level is not None else env.get("DSH_BLENDER_LOG_LEVEL"), warnings)
    resolved_max = _parse_int(
        max_bytes if max_bytes is not None else env.get("DSH_BLENDER_LOG_MAX_BYTES"),
        DEFAULT_MAX_BYTES, MIN_MAX_BYTES, MAX_MAX_BYTES, warnings, "DSH_BLENDER_LOG_MAX_BYTES",
    )
    resolved_keep = _parse_int(
        keep if keep is not None else env.get("DSH_BLENDER_LOG_KEEP"),
        DEFAULT_KEEP, MIN_KEEP, MAX_KEEP, warnings, "DSH_BLENDER_LOG_KEEP",
    )
    return resolved_level, resolved_max, resolved_keep, warnings


def _normalize_event_level(level):
    if isinstance(level, int):
        for name in ("debug", "info", "warn", "error"):
            if level <= _LEVEL_NUMS[name]:
                return name, _LOGGING_NUMS[name]
        return "error", logging.ERROR
    text = str(level or DEFAULT_LEVEL).strip().lower()
    if text == "warning":
        text = "warn"
    if text not in _LEVEL_NUMS:
        text = DEFAULT_LEVEL
    return text, _LOGGING_NUMS[text]


def get_logger():
    logger = logging.getLogger(LOGGER_NAME)
    logger.propagate = False
    return logger


def get_log_state():
    return {
        "logDir": _state["base_dir"],
        "logPath": _state["log_path"],
        "pid": os.getpid(),
        "level": _state["level"],
        "maxBytes": _state["max_bytes"],
        "keep": _state["keep"],
        "degraded": bool(_state["degraded"]),
        "lastError": _state["last_error"],
        "instanceId": _state["instance_id"],
    }


def add_log_state_listener(callback):
    _listeners.append(callback)

    def _remove():
        try:
            _listeners.remove(callback)
        except ValueError:
            pass

    return _remove


def remove_log_state_listener(callback):
    try:
        _listeners.remove(callback)
    except ValueError:
        pass


def _init_resources(instance_dir, log_path, lock_path):
    errors = []
    try:
        os.makedirs(instance_dir, exist_ok=True)
    except OSError as exc:
        return ["addon log directory unavailable: %s" % exc], False
    try:
        _open_and_lock_current(lock_path)
    except OSError as exc:
        errors.append("addon log lock unavailable: %s" % exc)
    errors.extend(_cleanup_stale_pid_files(instance_dir, os.getpid()))
    try:
        with open(log_path, "a", encoding="utf-8"):
            pass
        return errors, True
    except OSError as exc:
        errors.append("addon log file unavailable: %s" % exc)
        return errors, False


def _install_handlers(level, max_bytes, keep, log_path, file_ok):
    logger = get_logger()
    logger.handlers.clear()
    logger.setLevel(_LOGGING_NUMS[level])
    formatter = _JsonFormatter()
    if file_ok:
        handler = _SafeRotatingFileHandler(log_path, max_bytes, keep)
    else:
        handler = _StderrJsonHandler()
    handler.setFormatter(formatter)
    logger.addHandler(handler)
    _state["handler"] = handler


def configure_addon_logging(instance_id, *, env=None, homedir=None, level=None,
                            max_bytes=None, keep=None, base_dir=None):
    env_map = os.environ if env is None else env
    resolved_level, resolved_max, resolved_keep, warnings = _resolve_config(
        env_map, level, max_bytes, keep)
    base = (os.path.abspath(os.path.expanduser(str(base_dir))) if base_dir is not None
            else _resolve_base_dir(env_map, homedir))
    instance_text = "" if instance_id is None else str(instance_id)
    safe_instance = sanitize_instance(instance_text)
    signature = (instance_text, base, resolved_level, resolved_max, resolved_keep)
    if _state["configured"] and _state.get("signature") == signature:
        return get_log_state()
    if _state["configured"]:
        close_logs()
    instance_dir = os.path.join(base, safe_instance)
    log_path = os.path.join(instance_dir, "addon-%d.log" % os.getpid())
    lock_path = os.path.join(instance_dir, "addon-%d.lock" % os.getpid())
    _state.update({
        "instance_id": instance_text, "base_dir": base, "instance_dir": instance_dir,
        "log_path": log_path, "lock_path": lock_path, "level": resolved_level,
        "max_bytes": resolved_max, "keep": resolved_keep, "signature": signature,
    })
    errors, file_ok = _init_resources(instance_dir, log_path, lock_path)
    for error in errors:
        _mark_degraded(error)
    _install_handlers(resolved_level, resolved_max, resolved_keep, log_path, file_ok)
    _state["configured"] = True
    global _ATEXIT_REGISTERED
    if not _ATEXIT_REGISTERED:
        atexit.register(close_logs)
        _ATEXIT_REGISTERED = True
    if _state["degraded"]:
        log_event("error", "addon_log_degraded", message=_state["last_error"], degraded=True)
    for key, value, fallback in warnings:
        log_event("warn", "log_config_invalid", key=key, value=str(value), fallback=fallback)
    return get_log_state()


def log_event(level, event, **fields):
    level_name, level_num = _normalize_event_level(level)
    if not _state["configured"]:
        env = os.environ
        if env.get("DSH_BLENDER_ADDON_LOG_DIR") or env.get("DSH_BLENDER_SHARED_HOME") or env.get("DSH_HOME"):
            configure_addon_logging(str(fields.get("instanceId") or ""))
        else:
            return
    if _LEVEL_NUMS[level_name] < _LEVEL_NUMS[_state["level"]]:
        return
    try:
        get_logger().log(
            level_num, str(event),
            extra={"event_name": str(event), "dsh_fields": fields,
                   "dsh_instance_id": _state["instance_id"]},
        )
    except Exception as exc:
        _handle_emit_failure(exc, None, None)


def flush_logs():
    ok = True
    for handler in list(get_logger().handlers):
        try:
            handler.flush()
        except Exception as exc:
            ok = False
            _handle_emit_failure(exc, None, None)
    return ok


def _release_current_lock():
    handle = _state.get("lock_handle")
    if handle is None:
        return
    _state["lock_handle"] = None
    try:
        _release_os_lock(handle, _state.get("lock_backend"))
    except Exception:
        pass
    try:
        handle.close()
    except Exception:
        pass


def close_logs():
    flush_logs()
    logger = get_logger()
    for handler in list(logger.handlers):
        try:
            handler.close()
        except Exception:
            pass
    logger.handlers.clear()
    _release_current_lock()
    _state.clear()
    _state.update(_new_state())
