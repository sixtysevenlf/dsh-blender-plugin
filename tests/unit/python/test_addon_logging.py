"""Task 7.1: addon stdlib JSONL logging, rotation, locks and degraded fallback."""

from __future__ import annotations

import ast
import importlib
import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import bpy_stub
import pytest

bpy_stub.install()

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
log_setup = importlib.import_module("blender.addon.dsh_blender_bridge.log_setup")


@pytest.fixture(autouse=True)
def _clean_logging(monkeypatch):
    for key in (
        "DSH_BLENDER_ADDON_LOG_DIR",
        "DSH_BLENDER_SHARED_HOME",
        "DSH_HOME",
        "DSH_BLENDER_LOG_LEVEL",
        "DSH_BLENDER_LOG_MAX_BYTES",
        "DSH_BLENDER_LOG_KEEP",
    ):
        monkeypatch.delenv(key, raising=False)
    log_setup.close_logs()
    yield
    log_setup.close_logs()


def _configure(tmp_path, instance="inst-1", **env):
    base = tmp_path / "logs"
    if "DSH_BLENDER_ADDON_LOG_DIR" not in env:
        env["DSH_BLENDER_ADDON_LOG_DIR"] = str(base)
    for key, value in env.items():
        os.environ[key] = str(value)
    state = log_setup.configure_addon_logging(instance)
    return state, (Path(env["DSH_BLENDER_ADDON_LOG_DIR"]) if "DSH_BLENDER_ADDON_LOG_DIR" in env else None)


def _read_lines(path):
    text = Path(path).read_text(encoding="utf-8")
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def test_jsonl_event_has_node_aligned_fields_and_writes_instance_file(tmp_path, monkeypatch):
    for key in (
        "DSH_BLENDER_ADDON_LOG_DIR",
        "DSH_BLENDER_SHARED_HOME",
        "DSH_HOME",
    ):
        monkeypatch.delenv(key, raising=False)
    base = tmp_path / "logs"
    monkeypatch.setenv("DSH_BLENDER_ADDON_LOG_DIR", str(base))
    state = log_setup.configure_addon_logging("inst-1")
    assert set(state) == {
        "logDir", "logPath", "pid", "level", "maxBytes", "keep",
        "degraded", "lastError", "instanceId",
    }
    assert state["logDir"] == os.path.abspath(str(base))
    assert state["instanceId"] == "inst-1"
    assert state["pid"] == os.getpid()
    assert state["level"] == "info"
    assert state["maxBytes"] == 5000000
    assert state["keep"] == 3
    assert state["degraded"] is False
    assert state["lastError"] is None
    log_path = Path(state["logPath"])
    assert log_path.parent == base / "inst-1"
    assert log_path.name == "addon-%d.log" % os.getpid()
    assert (base / "inst-1" / ("addon-%d.lock" % os.getpid())).is_file()

    log_setup.log_event("info", "gateway_connected", requestId="req-1", detail="ok")
    log_setup.flush_logs()
    lines = _read_lines(log_path)
    assert len(lines) == 1
    event = lines[0]
    assert re.match(r"^\d{4}-\d{2}-\d{2}T.*Z$", event["ts"])
    assert event["level"] == "info"
    assert event["event"] == "gateway_connected"
    assert event["service"] == "addon"
    assert event["pid"] == os.getpid()
    assert event["instanceId"] == "inst-1"
    assert event["requestId"] == "req-1"
    assert event["detail"] == "ok"


def test_addon_log_dir_override_and_default_shared_root_resolution(tmp_path):
    override = tmp_path / "override"
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(override)
    state = log_setup.configure_addon_logging("inst-a")
    assert state["logDir"] == os.path.abspath(str(override))
    log_setup.close_logs()

    os.environ.pop("DSH_BLENDER_ADDON_LOG_DIR", None)
    shared = tmp_path / "shared"
    os.environ["DSH_BLENDER_SHARED_HOME"] = str(shared)
    state = log_setup.configure_addon_logging("inst-b")
    assert state["logDir"] == os.path.abspath(str(shared / "runtime" / "logs" / "addon"))
    log_setup.close_logs()

    os.environ.pop("DSH_BLENDER_SHARED_HOME", None)
    dsh_home = tmp_path / "dsh"
    os.environ["DSH_HOME"] = str(dsh_home)
    state = log_setup.configure_addon_logging("inst-c")
    assert state["logDir"] == os.path.abspath(str(dsh_home / "dsh-blender" / "runtime" / "logs" / "addon"))


def test_instance_id_is_sanitized_into_one_directory_segment(tmp_path):
    base = tmp_path / "logs"
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(base)
    state = log_setup.configure_addon_logging("../bad id!/..")
    log_path = Path(state["logPath"])
    assert log_path.parent.parent == base
    assert "/" not in log_path.parent.name
    assert "\\" not in log_path.parent.name
    assert log_path.parent.name not in (".", "..")


def test_invalid_env_values_fall_back_to_defaults(tmp_path):
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(tmp_path / "logs")
    os.environ["DSH_BLENDER_LOG_LEVEL"] = "verbose"
    os.environ["DSH_BLENDER_LOG_MAX_BYTES"] = "1"
    os.environ["DSH_BLENDER_LOG_KEEP"] = "999"
    state = log_setup.configure_addon_logging("inst-invalid")
    assert state["level"] == "info"
    assert state["maxBytes"] == 5000000
    assert state["keep"] == 3
    log_setup.log_event("info", "fallback_checked")
    log_setup.flush_logs()
    events = _read_lines(state["logPath"])
    assert any(event["event"] == "fallback_checked" for event in events)


def test_level_filter_skips_lower_events(tmp_path):
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(tmp_path / "logs")
    os.environ["DSH_BLENDER_LOG_LEVEL"] = "warn"
    state = log_setup.configure_addon_logging("inst-level")
    log_setup.log_event("info", "dropped_event")
    log_setup.log_event("warn", "kept_event")
    log_setup.flush_logs()
    names = [event["event"] for event in _read_lines(state["logPath"])]
    assert names == ["kept_event"]
    assert _read_lines(state["logPath"])[0]["level"] == "warn"


CHILD_SCRIPT = r"""
import importlib.util, json, os, sys
path, instance = sys.argv[1], sys.argv[2]
spec = importlib.util.spec_from_file_location("dsh_log_setup_child", path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
state = mod.configure_addon_logging(instance)
mod.log_event("info", "child_started", tag=os.environ.get("CHILD_TAG", ""))
mod.flush_logs()
print(json.dumps({"pid": os.getpid(), "logPath": state["logPath"], "logDir": state["logDir"]}), flush=True)
sys.stdin.readline()
mod.log_event("info", "child_stopping")
mod.close_logs()
"""


def _start_child(base, instance, tag):
    env = os.environ.copy()
    for key in (
        "DSH_BLENDER_SHARED_HOME",
        "DSH_HOME",
        "DSH_BLENDER_LOG_LEVEL",
        "DSH_BLENDER_LOG_MAX_BYTES",
        "DSH_BLENDER_LOG_KEEP",
    ):
        env.pop(key, None)
    env["DSH_BLENDER_ADDON_LOG_DIR"] = str(base)
    env["CHILD_TAG"] = tag
    env["PYTHONIOENCODING"] = "utf-8"
    process = subprocess.Popen(
        [sys.executable, "-c", CHILD_SCRIPT, log_setup.__file__, instance],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    ready = json.loads(process.stdout.readline())
    return process, ready


def _stop_child(process):
    try:
        process.stdin.write("\n")
        process.stdin.flush()
    except (OSError, ValueError):
        pass
    try:
        stdout, stderr = process.communicate(timeout=15)
    except subprocess.TimeoutExpired:
        process.kill()
        stdout, stderr = process.communicate(timeout=5)
    assert process.returncode == 0, (stdout, stderr)


def test_two_processes_same_instance_use_pid_unique_files_and_keep_active_locks(tmp_path, monkeypatch):
    base = tmp_path / "logs"
    monkeypatch.setenv("DSH_BLENDER_ADDON_LOG_DIR", str(base))
    first, first_ready = _start_child(base, "same-inst", "one")
    second, second_ready = _start_child(base, "same-inst", "two")
    try:
        assert first_ready["pid"] != second_ready["pid"]
        assert first_ready["logPath"] != second_ready["logPath"]
        first_log = Path(first_ready["logPath"])
        second_log = Path(second_ready["logPath"])
        assert first_log.name == "addon-%d.log" % first_ready["pid"]
        assert second_log.name == "addon-%d.log" % second_ready["pid"]
        assert first_log.is_file() and second_log.is_file()
        first_events = _read_lines(first_log)
        second_events = _read_lines(second_log)
        assert first_events[0]["pid"] == first_ready["pid"]
        assert first_events[0]["tag"] == "one"
        assert second_events[0]["pid"] == second_ready["pid"]
        assert second_events[0]["tag"] == "two"

        # The first process exits; its lock becomes stale while the second stays active.
        _stop_child(first)
        parent_state = log_setup.configure_addon_logging("same-inst")
        assert Path(parent_state["logPath"]).is_file()
        assert not first_log.exists()
        assert not first_log.with_name("addon-%d.lock" % first_ready["pid"]).exists()
        assert second_log.is_file()
        assert second_log.with_name("addon-%d.lock" % second_ready["pid"]).is_file()
        log_setup.close_logs()
    finally:
        for process in (first, second):
            if process.poll() is None:
                _stop_child(process)


def test_cleanup_removes_stale_pid_logs_and_locks_only(tmp_path):
    base = tmp_path / "logs"
    instance_dir = base / "inst-clean"
    instance_dir.mkdir(parents=True)
    stale_pid = 987654
    (instance_dir / ("addon-%d.log" % stale_pid)).write_text("{}\n", encoding="utf-8")
    (instance_dir / ("addon-%d.log.1" % stale_pid)).write_text("{}\n", encoding="utf-8")
    (instance_dir / ("addon-%d.lock" % stale_pid)).write_bytes(b"\0")
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(base)
    state = log_setup.configure_addon_logging("inst-clean")
    assert not (instance_dir / ("addon-%d.log" % stale_pid)).exists()
    assert not (instance_dir / ("addon-%d.log.1" % stale_pid)).exists()
    assert not (instance_dir / ("addon-%d.lock" % stale_pid)).exists()
    assert Path(state["logPath"]).is_file()


def test_rotation_keeps_current_file_plus_keep_backups(tmp_path):
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(tmp_path / "logs")
    os.environ["DSH_BLENDER_LOG_MAX_BYTES"] = "1024"
    os.environ["DSH_BLENDER_LOG_KEEP"] = "2"
    state = log_setup.configure_addon_logging("inst-rotate")
    for index in range(60):
        log_setup.log_event("info", "rotate_event", index=index, payload="x" * 100)
    log_setup.flush_logs()
    log_path = Path(state["logPath"])
    files = sorted(log_path.parent.glob("addon-%d.log*" % os.getpid()))
    assert log_path.is_file()
    backups = [path for path in files if path != log_path]
    assert 1 <= len(backups) <= 2
    for path in files:
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                assert json.loads(line)["event"] == "rotate_event"


def test_unwritable_directory_degrades_to_stderr_without_raising(tmp_path, capsys):
    blocked = tmp_path / "blocked"
    blocked.write_text("not a directory", encoding="utf-8")
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(blocked)
    state = log_setup.configure_addon_logging("inst-unwritable")
    assert state["degraded"] is True
    assert state["lastError"]
    log_setup.log_event("info", "degraded_event", value="kept")
    err = capsys.readouterr().err
    assert "degraded" in err.lower() or state["lastError"] in err
    assert "degraded_event" in err


def test_emit_failure_degrades_and_falls_back_to_stderr(tmp_path, capsys):
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(tmp_path / "logs")
    state = log_setup.configure_addon_logging("inst-emit-fail")
    log_setup.log_event("info", "before_failure")
    log_setup.flush_logs()
    handler = log_setup.get_logger().handlers[0]

    def _boom(_record):
        raise OSError("disk full")

    handler._emit_inner = _boom
    log_setup.log_event("info", "during_failure", token="secret-value")
    after_state = log_setup.get_log_state()
    assert after_state["degraded"] is True
    assert "disk full" in (after_state["lastError"] or "")
    err = capsys.readouterr().err
    assert "disk full" in err or "degraded" in err.lower()
    assert "secret-value" not in err
    # Subsequent events keep trying/falling back and still never raise.
    log_setup.log_event("error", "second_failure")
    log_setup.flush_logs()
    assert log_setup.get_log_state()["degraded"] is True
    assert Path(state["logPath"]).is_file()


def test_redacts_secrets_and_bounds_fields_before_persisting(tmp_path):
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(tmp_path / "logs")
    state = log_setup.configure_addon_logging("inst-redact")
    nested = {
        "authorization": "Bearer top-secret",
        "apiKey": "sk-secret-value",
        "password": "hunter2",
        "token": "tokval",
        "nested": {"clientSecret": "client-secret", "safe": "ok"},
    }
    traceback_text = (
        "Traceback (most recent call last):\n"
        '  File "C:/work/script.py", line 12, in run\n'
        '    raise RuntimeError("Bearer leak-token-123")\n'
        "RuntimeError: Bearer leak-token-123\n"
    ) + "\n".join('  File "frame_%03d.py", line %d' % (i, i) for i in range(400))
    circular = {"name": "loop"}
    circular["self"] = circular
    log_setup.log_event(
        "error",
        "redaction_probe",
        requestId="req-keep",
        authorization="Bearer top-secret",
        nested=nested,
        text="Bearer sk-live-123456 password=hunter2 token=abc123 https://user:pass@example.com/x?apiKey=querysecret",
        big="A" * 9000,
        traceback=traceback_text,
        stack=traceback_text[:3900] + " Bearer stack-secret",
        raw="R" * 2000 + " secret=rawsecret",
        circular=circular,
    )
    log_setup.flush_logs()
    raw_text = Path(state["logPath"]).read_text(encoding="utf-8")
    for secret in (
        "top-secret", "sk-secret-value", "hunter2", "tokval", "client-secret",
        "leak-token-123", "sk-live-123456", "abc123", "user:pass", "querysecret",
        "stack-secret", "rawsecret",
    ):
        assert secret not in raw_text, secret
    assert "[REDACTED]" in raw_text
    line = raw_text.splitlines()[0]
    assert len(line.encode("utf-8")) <= 32768
    event = json.loads(line)
    assert event["requestId"] == "req-keep"
    assert event["authorization"] == "[REDACTED]"
    assert event["nested"]["authorization"] == "[REDACTED]"
    assert event["nested"]["apiKey"] == "[REDACTED]"
    assert event["nested"]["password"] == "[REDACTED]"
    assert event["nested"]["token"] == "[REDACTED]"
    assert event["nested"]["nested"]["clientSecret"] == "[REDACTED]"
    assert event["nested"]["nested"]["safe"] == "ok"
    assert "…[truncated" in event["big"]
    assert len(event["traceback"]) <= 4000
    assert "Traceback (most recent call last)" in event["traceback"]
    assert 'File "' in event["traceback"]
    assert "RuntimeError" in event["traceback"]
    assert len(event["stack"]) <= 4000
    assert len(event["raw"]) <= 512
    assert event["circular"]["self"] == "[Circular]"
    assert event["truncatedFields"] == sorted(set(event["truncatedFields"]))
    assert event["log_payload_truncated"] is True
    for field in ("ts", "level", "event", "service", "pid", "instanceId"):
        assert field in event


def test_event_payload_stays_within_budget_with_required_fields(tmp_path):
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(tmp_path / "logs")
    state = log_setup.configure_addon_logging("inst-budget")
    log_setup.log_event(
        "info",
        "budget_probe",
        requestId="req-budget",
        instanceId="inst-budget",
        huge_a="a" * 20000,
        huge_b="b" * 20000,
        huge_c="c" * 20000,
        items=[{"index": i, "data": "z" * 400} for i in range(200)],
    )
    log_setup.flush_logs()
    line = Path(state["logPath"]).read_text(encoding="utf-8").splitlines()[0]
    assert len(line.encode("utf-8")) <= 32768
    event = json.loads(line)
    assert event["event"] == "budget_probe"
    assert event["service"] == "addon"
    assert event["pid"] == os.getpid()
    assert event["requestId"] == "req-budget"
    assert event["instanceId"] == "inst-budget"
    assert event["log_payload_truncated"] is True
    assert event["truncatedFields"] == sorted(set(event["truncatedFields"]))


def test_format_traceback_redacts_bounds_and_keeps_frames():
    def inner():
        raise RuntimeError("boom Bearer secret-token-xyz")

    try:
        inner()
    except RuntimeError as exc:
        text = log_setup.format_traceback(exc)
    assert len(text) <= 4000
    assert "Traceback (most recent call last)" in text
    assert 'File "' in text
    assert "RuntimeError" in text
    assert "secret-token-xyz" not in text
    assert "[REDACTED]" in text


def test_lock_backend_branches_for_msvcrt_and_fcntl(tmp_path, monkeypatch):
    assert log_setup._detect_lock_backend() in ("msvcrt", "fcntl")
    lock_file = tmp_path / "lock.bin"
    handle = open(lock_file, "a+b")
    try:
        handle.write(b"\0")
        handle.flush()
        calls = []

        class FakeFcntl:
            LOCK_EX = 2
            LOCK_NB = 4
            LOCK_UN = 8

            @staticmethod
            def flock(fd, flags):
                calls.append(("flock", fd, flags))
                if flags & FakeFcntl.LOCK_NB and getattr(FakeFcntl, "contended", False):
                    raise OSError("busy")

        fake_fcntl = FakeFcntl()
        monkeypatch.setitem(sys.modules, "fcntl", fake_fcntl)
        assert log_setup._acquire_os_lock(handle, blocking=False, backend="fcntl") is True
        assert calls[-1][2] == fake_fcntl.LOCK_EX | fake_fcntl.LOCK_NB
        log_setup._release_os_lock(handle, backend="fcntl")
        assert calls[-1][2] == fake_fcntl.LOCK_UN
        FakeFcntl.contended = True
        assert log_setup._acquire_os_lock(handle, blocking=False, backend="fcntl") is False
        FakeFcntl.contended = False

        msvcrt_calls = []

        class FakeMsvcrt:
            LK_NBLCK = 2
            LK_LOCK = 1
            LK_UNLCK = 0

            @staticmethod
            def locking(fd, mode, count):
                msvcrt_calls.append((fd, mode, count))

        monkeypatch.setitem(sys.modules, "msvcrt", FakeMsvcrt)
        assert log_setup._acquire_os_lock(handle, blocking=False, backend="msvcrt") is True
        assert msvcrt_calls[-1][1:] == (FakeMsvcrt.LK_NBLCK, 1)
        log_setup._release_os_lock(handle, backend="msvcrt")
        assert msvcrt_calls[-1][1:] == (FakeMsvcrt.LK_UNLCK, 1)
    finally:
        handle.close()


def test_configure_is_idempotent_and_close_resets(tmp_path):
    os.environ["DSH_BLENDER_ADDON_LOG_DIR"] = str(tmp_path / "logs")
    first = log_setup.configure_addon_logging("inst-idem")
    second = log_setup.configure_addon_logging("inst-idem")
    assert first["logPath"] == second["logPath"]
    assert len(log_setup.get_logger().handlers) == 1
    log_setup.log_event("info", "once")
    log_setup.flush_logs()
    log_setup.close_logs()
    assert log_setup.get_logger().handlers == []
    again = log_setup.configure_addon_logging("inst-idem")
    assert again["logPath"] == first["logPath"]
    log_setup.log_event("info", "twice")
    log_setup.flush_logs()
    events = _read_lines(first["logPath"])
    assert [event["event"] for event in events] == ["once", "twice"]


def test_log_setup_imports_only_stdlib_and_loads_standalone(tmp_path):
    source = Path(log_setup.__file__).read_text(encoding="utf-8")
    tree = ast.parse(source)
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            imported.add(node.module.split(".")[0])
    allowed = set(sys.stdlib_module_names) | {"__future__"}
    assert imported <= allowed, imported - allowed

    standalone = tmp_path / "standalone_log_setup.py"
    standalone.write_text(source, encoding="utf-8")
    saved_bpy = sys.modules.pop("bpy", None)
    try:
        spec = importlib.util.spec_from_file_location("standalone_log_setup", standalone)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        assert module.SERVICE == "addon"
        assert "bpy" not in sys.modules
    finally:
        if saved_bpy is not None:
            sys.modules["bpy"] = saved_bpy
