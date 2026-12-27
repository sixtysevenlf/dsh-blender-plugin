"""Handshake settings: the add-on applies the host payload on two threads.

The immediate half (connection thread) installs the package root and verifies a
manifest; the pending half (main thread) answers `settings_update_ack`. These
tests run on a synthetic package so the real ``blender/python/dsh_blender_runtime`` tree is never
imported into a foreign sys.path.
"""

from __future__ import annotations

import importlib
import json
import os
import sys
import types

import bpy_stub
import pytest

bpy_stub.install()

settings_apply = importlib.import_module("blender.addon.dsh_blender_bridge.session.settings")
settings_manifest = importlib.import_module("blender.addon.dsh_blender_bridge.settings_manifest")
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
settings_channel = importlib.import_module("blender.addon.dsh_blender_bridge.session.settings")


@pytest.fixture(autouse=True)
def _isolate_import_state():
    """Restore sys.path and drop synthetic dsh_blender_runtime modules after each test."""
    saved_path = list(sys.path)
    saved_modules = {
        name: module
        for name, module in sys.modules.items()
        if name == "dsh_blender_runtime" or name.startswith("dsh_blender_runtime.")
    }
    yield
    sys.path[:] = saved_path
    for name in [
        n for n in sys.modules if n == "dsh_blender_runtime" or n.startswith("dsh_blender_runtime.")
    ]:
        sys.modules.pop(name, None)
    sys.modules.update(saved_modules)


def _write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _make_package(root, one_version="1.0.0", pkg_version="2.0.0"):
    """A minimal ``<root>/dsh_blender_runtime`` tree with both entry forms."""
    base = root / "dsh_blender_runtime"
    _write(base / "__init__.py", '"""synthetic dsh_blender_runtime."""\n__version__ = "0.0.0"\n')
    _write(base / "core" / "one.py", '"""one."""\n__version__ = "%s"\n' % one_version)
    _write(base / "core" / "pkg" / "__init__.py", '"""pkg."""\n__version__ = "%s"\n' % pkg_version)
    return root


def _payload(root, manifest=None, **extra):
    local, versions, manifest_ms = settings_manifest.build_manifest(str(root))
    runtime = {
        "root": str(root),
        "form": settings_manifest.form_of(str(root)),
        "manifest": local if manifest is None else manifest,
        "versions": versions,
        "manifest_ms": manifest_ms,
    }
    runtime.update(extra)
    return {"runtime": runtime}


class _CleanSysModules:
    """Drop ``dsh_blender_runtime*`` before and after a test; restore what was there."""

    def __enter__(self):
        self.saved = {
            name: module
            for name, module in sys.modules.items()
            if name == "dsh_blender_runtime" or name.startswith("dsh_blender_runtime.")
        }
        for name in list(self.saved):
            sys.modules.pop(name, None)
        return self

    def __exit__(self, *exc_info):
        for name in [n for n in sys.modules if n == "dsh_blender_runtime" or n.startswith("dsh_blender_runtime.")]:
            sys.modules.pop(name, None)
        sys.modules.update(self.saved)
        return False


def test_apply_installs_the_root_and_reports_the_manifest(tmp_path):
    root = _make_package(tmp_path)
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        ack, pending = session.apply_payload(_payload(root))
        imported = sys.modules["dsh_blender_runtime"]
        assert os.path.normcase(os.path.abspath(imported.__file__)).startswith(
            os.path.normcase(str(root)) + os.sep
        )
    assert ack["applied"] == ["runtime"]
    assert ack["failed"] == []
    assert ack["blocked"] == []
    assert pending == {}
    runtime = ack["runtime"]
    assert runtime["root"] == str(root)
    assert runtime["manifest_mismatch"] == []
    assert runtime["manifest_ms"] >= 0
    assert runtime["import_ms"] >= 0
    # The imported package really came from the declared root.
    assert settings_manifest.form_of(runtime["root"]) == runtime["form"]
    assert os.path.normcase(os.path.abspath(sys.path[0])) == os.path.normcase(str(root))


def test_imported_package_must_live_under_the_declared_root(tmp_path):
    """A stale ``dsh_blender_runtime`` from another install must fail loudly, not half-work."""
    root = _make_package(tmp_path / "real")
    other = _make_package(tmp_path / "other")
    fake = types.ModuleType("dsh_blender_runtime")
    fake.__file__ = str(other / "dsh_blender_runtime" / "__init__.py")
    fake.__path__ = [str(other / "dsh_blender_runtime")]
    saved = sys.modules.get("dsh_blender_runtime")
    sys.modules["dsh_blender_runtime"] = fake
    try:
        session = settings_apply.SettingsSession()
        ack, pending = session.apply_payload(_payload(root))
        assert ack["applied"] == []
        assert ack["failed"][0]["key"] == "runtime"
        assert "not from the declared root" in ack["failed"][0]["error"]
        assert pending == {}
    finally:
        if saved is None:
            sys.modules.pop("dsh_blender_runtime", None)
        else:
            sys.modules["dsh_blender_runtime"] = saved


def test_form_of_classifies_path_families():
    assert settings_manifest.form_of("C:\\x") == "drive"
    assert settings_manifest.form_of("C:/x") == "drive"
    assert settings_manifest.form_of("\\\\srv\\share") == "unc"
    assert settings_manifest.form_of("/x") == "posix"
    assert settings_manifest.form_of("\\tmp\\x") == "posix"


def test_manifest_keys_use_slashes_and_compare_cleanly(tmp_path):
    root = _make_package(tmp_path)
    local, _versions, _ms = settings_manifest.build_manifest(str(root))
    assert set(local) == {"__init__.py", "core/one.py", "core/pkg/__init__.py"}
    for key in local:
        assert "\\" not in key
        assert len(local[key]) == 64
    assert settings_manifest.manifest_mismatch(local, local) == []


@pytest.mark.skipif(
    not sys.platform.startswith("win"),
    reason=(
        "needs a real Windows filesystem (需要真实 Windows 文件系统); "
        "runs on the Windows local gate only"
    ),
)
def test_manifest_walks_nested_generated_files_and_ignores_bytecode(tmp_path):
    root = _make_package(tmp_path)
    base = root / "dsh_blender_runtime"
    _write(base / "kernel" / "runner.py", 'runner\n')
    _write(base / "generated" / "registry.py", 'registry\n')
    _write(base / "__pycache__" / "one.py", "cached\n")
    _write(base / "core" / "one.pyc", "bytecode\n")
    local, _versions, _ms = settings_manifest.build_manifest(str(root))
    assert "kernel/runner.py" in local
    assert "generated/registry.py" in local
    assert not any("__pycache__" in key for key in local)
    assert not any(key.endswith(".pyc") for key in local)


def test_manifest_reports_an_eol_only_change(tmp_path):
    root = _make_package(tmp_path)
    before, _versions, _ms = settings_manifest.build_manifest(str(root))
    _write(root / "dsh_blender_runtime" / "core" / "one.py", 'one\r\nversion\r\n')
    after, _versions, _ms = settings_manifest.build_manifest(str(root))
    assert after["core/one.py"] != before["core/one.py"]
    assert settings_manifest.manifest_mismatch(before, after) == ["core/one.py (changed)"]


def test_manifest_equivalence_from_a_windows_root(tmp_path):
    root = _make_package(tmp_path)
    local, _versions, _ms = settings_manifest.build_manifest(str(root))
    # A Windows-form root produces the same keys and digests (only the root text
    # differs, never the relative entry keys).
    assert settings_manifest.form_of("C:\\work\\root") == "drive"
    if os.name == "nt":
        uppercase = str(root).replace("/", "\\")
        local_again, _versions, _ms = settings_manifest.build_manifest(uppercase)
        assert local_again == local
        backward, _versions, _ms = settings_manifest.build_manifest(str(root).replace("/", "\\"))
        assert backward == local


def test_manifest_mismatch_names_changed_and_missing_entries(tmp_path):
    root = _make_package(tmp_path)
    local, versions, ms = settings_manifest.build_manifest(str(root))
    sent = dict(local)
    sent["core/one.py"] = "0" * 64
    sent["core/gone.py"] = "1" * 64
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        ack, _pending = session.apply_payload(
            {
                "runtime": {
                    "root": str(root),
                    "form": "posix",
                    "manifest": sent,
                    "versions": versions,
                    "manifest_ms": ms,
                }
            }
        )
    mismatch = ack["runtime"]["manifest_mismatch"]
    assert "core/one.py (changed)" in mismatch
    assert "core/gone.py (missing)" in mismatch
    # A mismatch is reported, not hidden: the runtime still counts as applied so
    # the host can decide (it refuses readiness on a non-empty list).
    assert ack["applied"] == ["runtime"]


def test_loaded_versions_come_from_sys_modules(tmp_path):
    root = _make_package(tmp_path)
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        session.apply_payload(_payload(root))
        importlib.import_module("dsh_blender_runtime.core.one")
        ack, _pending = session.apply_payload(_payload(root))
    assert ack["loaded_versions"] == {"one": "1.0.0"}
    # Disk still reports both modules; the ack keeps the two sides distinct.
    assert ack["runtime"]["manifest_mismatch"] == []


def test_sys_path_dedupe_is_normalised(tmp_path):
    root = _make_package(tmp_path)
    stale = tmp_path / "stale" / "py"
    _make_package(stale)
    with _CleanSysModules():
        sys.path.insert(0, str(stale))
        sys.path.insert(0, str(stale) + os.sep)
        session = settings_apply.SettingsSession()
        session.apply_payload(_payload(root))
        installed = [
            entry
            for entry in sys.path
            if os.path.normcase(os.path.normpath(entry)) == os.path.normcase(str(root))
        ]
        stale_entries = [
            entry
            for entry in sys.path
            if os.path.normcase(os.path.normpath(entry)) == os.path.normcase(str(stale))
        ]
        blocked_entries = [
            entry
            for entry in sys.path
            if os.path.normcase(os.path.normpath(entry)) == os.path.normcase(str(stale) + os.sep)
        ]
    assert len(installed) == 1
    assert stale_entries == []
    assert blocked_entries == []
    assert os.path.normcase(os.path.normpath(sys.path[0])) == os.path.normcase(os.path.normpath(str(root)))


def test_cleanup_removes_stale_package_roots(tmp_path):
    """Old and new package roots are both stale once *current* is installed."""
    current = _make_package(tmp_path / "current")
    old_root = _make_package(tmp_path / "old" / "py")
    new_root = _make_package(tmp_path / "new" / "python")
    unrelated = tmp_path / "unrelated"
    unrelated.mkdir()
    with _CleanSysModules():
        sys.path[:0] = [str(old_root), str(new_root), str(unrelated), str(current)]
        session = settings_apply.SettingsSession()
        session.apply_payload(_payload(current))
        normalized = [os.path.normcase(os.path.normpath(entry)) for entry in sys.path]
        for stale in (old_root, new_root):
            assert os.path.normcase(os.path.normpath(str(stale))) not in normalized
        assert os.path.normcase(os.path.normpath(str(current))) in normalized
        assert os.path.normcase(os.path.normpath(str(unrelated))) in normalized


def test_install_fails_when_the_root_has_no_package(tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir()
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        payload = _payload(_make_package(tmp_path / "real"))
        payload["runtime"]["root"] = str(empty)
        ack, _pending = session.apply_payload(payload)
    assert ack["applied"] == []
    failed = ack["failed"]
    assert [item["key"] for item in failed] == ["runtime"]
    assert "dsh_blender_runtime" in failed[0]["error"]


def test_bad_payload_is_rejected_wholesale(tmp_path):
    session = settings_apply.SettingsSession()
    try:
        session.apply_payload({"runtime": {"root": str(tmp_path)}})
    except settings_apply.SettingsApplyError as exc:
        assert "settings.runtime" in str(exc)
    else:  # pragma: no cover - the assertion above is the contract
        raise AssertionError("a malformed payload must not be applied")


def test_unwired_and_unknown_keys_are_reported_as_ignored(tmp_path):
    root = _make_package(tmp_path)
    payload = _payload(root)
    payload["env"] = {"os": "wsl", "distro": "Ubuntu-24.04", "home": "/home/u"}
    payload["mystery"] = {"x": 1}
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        ack, pending = session.apply_payload(payload)
    assert ack["applied"] == ["runtime", "env"]
    assert session.env == {"os": "wsl", "distro": "Ubuntu-24.04", "home": "/home/u"}
    ignored = {item["key"]: item["reason"] for item in ack["ignored"]}
    assert "切片 5" in ignored["mystery"] or "消费者" in ignored["mystery"]
    assert pending == {}


def _load_paths_live():
    """Load the real ``_paths_live`` file (the fake package above has no helpers)."""
    import importlib.util
    from pathlib import Path

    file = Path(__file__).resolve().parents[3] / "blender" / "python" / "dsh_blender_runtime" / "kernel" / "paths.py"
    spec = importlib.util.spec_from_file_location("paths_live_under_test", file)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_missing_env_is_reported_ignored_with_a_reason(tmp_path):
    root = _make_package(tmp_path)
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        ack, _pending = session.apply_payload(_payload(root))
    ignored = {item["key"]: item["reason"] for item in ack["ignored"]}
    assert "env" in ignored and "宿主未下发 env" in ignored["env"]
    assert session.env is None


def test_settings_env_reaches_the_paths_module(tmp_path):
    """`_paths_live` 读会话记录：装完之后 `K.paths.win_path("/mnt/d/x")` 用会话里的 distro。"""
    root = _make_package(tmp_path)
    payload = _payload(root)
    payload["env"] = {"os": "wsl", "distro": "Ubuntu-24.04"}
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        ack, _pending = session.apply_payload(payload)
        assert "env" in ack["applied"]
        assert session.env == {"os": "wsl", "distro": "Ubuntu-24.04"}
        paths_live = _load_paths_live()

        kernel = types.SimpleNamespace()
        paths_live.install(kernel, env={"os": "wsl", "distro": "Ubuntu-24.04"})
        assert kernel.paths.env == {"os": "wsl", "distro": "Ubuntu-24.04", "home": ""}
        assert kernel.paths.win_path("/mnt/d/x") == "D:" + chr(92) + "x"
        assert kernel.paths.win_path("/home/u/x").endswith(
            chr(92) * 2 + "wsl.localhost" + chr(92) + "Ubuntu-24.04" + chr(92) + "home" + chr(92) + "u" + chr(92) + "x"
        )


def test_runtime_failure_blocks_the_other_keys(tmp_path):
    session = settings_apply.SettingsSession()
    payload = _payload(_make_package(tmp_path / "real"))
    payload["runtime"]["root"] = str(tmp_path / "absent")
    payload["engine"] = {"default": "eevee"}
    with _CleanSysModules():
        ack, pending = session.apply_payload(payload)
    assert ack["failed"][0]["key"] == "runtime"
    assert ack["blocked"] == [{"key": "engine", "by": "runtime"}]
    assert pending == {}
    assert ack["applied"] == []


def test_main_thread_keys_are_deferred_and_applied_later(tmp_path, monkeypatch):
    root = _make_package(tmp_path)
    payload = _payload(root)
    payload["engine"] = {"default": "eevee"}
    payload["capture"] = {"shading": "SOLID", "overlays": False}
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        ack, pending = session.apply_payload(payload)
        assert ack["pending"] == ["engine", "capture"]
        assert pending == {
            "engine": {"default": "eevee"},
            "capture": {"shading": "SOLID", "overlays": False},
        }
        ok, error = session.apply_main("engine", pending["engine"])
        assert ok is True and error is None
        assert session.engine == {"default": "eevee"}
        ok, error = session.apply_main("capture", pending["capture"])
        assert ok is True and error is None
        assert session.capture["shading"] == "SOLID"
        assert session.capture["overlays"] is False
        ok, error = session.apply_main("nope", {})
        assert ok is False and "nope" in error


def test_server_sends_settings_ack_and_flushes_pending_updates(tmp_path):
    root = _make_package(tmp_path)
    payload = _payload(root)
    payload["engine"] = {"default": "eevee"}
    server = server_module.DSHBlenderBridgeServer()

    class _Connection:
        def __init__(self):
            self.messages = []

        def send_text(self, text):
            self.messages.append(json.loads(text))

    connection = _Connection()
    with _CleanSysModules():
        server.settings.apply_handshake(payload, connection.send_text)
        assert connection.messages[0]["type"] == "settings_ack"
        ack = connection.messages[0]["settings"]
        assert ack["applied"] == ["runtime"]
        assert ack["pending"] == ["engine"]
        assert ack["ignored"] == [] or all(
            item["key"] == "env" for item in ack["ignored"]
        )
        assert server.settings.ack["runtime"]["root"] == str(root)

        server.settings.flush_pending(connection.send_text)
        update = connection.messages[-1]
        assert update["type"] == "settings_update_ack"
        assert update["applied"] == ["engine"]
        assert update["failed"] == []
        assert server.settings.ack["applied"] == ["runtime", "engine"]
        assert server.settings.ack["pending"] == []


def test_server_reports_a_rejected_payload_as_settings_error(tmp_path):
    server = server_module.DSHBlenderBridgeServer()
    messages = []

    def send(text):
        messages.append(json.loads(text))

    with _CleanSysModules():
        server.settings.apply_handshake({"runtime": {"root": str(tmp_path)}}, send)
    assert messages[0]["type"] == "settings_ack"
    assert "settings.runtime" in messages[0]["error"]
    assert server.settings.ack is None


def test_await_handshake_returns_the_payload_without_applying_it(tmp_path):
    root = _make_package(tmp_path)
    payload = _payload(root)
    server = server_module.DSHBlenderBridgeServer()
    frame = json.dumps({"type": "handshake_ok", "settings": payload})

    class _Connection:
        def __init__(self):
            self.sent = []

        def recv_text(self, timeout=None):
            return frame

        def send_text(self, text):
            self.sent.append(json.loads(text))

        def close(self):
            pass

    connection = _Connection()
    with _CleanSysModules():
        assert server.connection._await_handshake(connection) == payload
        # The hashing must not run on the connection thread: a cold \wsl$ tree
        # would leave the Gateway's pings unanswered past deadMs.
        assert server.settings.ack is None
        assert connection.sent == []

        server.connection._apply_handshake_settings_async(payload, connection)

    assert connection.sent[0]["type"] == "settings_ack"
    assert connection.sent[0]["settings"]["applied"] == ["runtime"]
    assert server.settings.ack["runtime"]["root"] == str(root)


def test_apply_handshake_settings_async_closes_a_broken_connection(tmp_path):
    root = _make_package(tmp_path)
    payload = _payload(root)
    server = server_module.DSHBlenderBridgeServer()

    class _Connection:
        def __init__(self):
            self.closed = False

        def send_text(self, text):
            raise OSError("pipe closed")

        def close(self):
            self.closed = True

    connection = _Connection()
    with _CleanSysModules():
        server.connection._apply_handshake_settings_async(payload, connection)
    assert connection.closed is True


def test_form_of_classifies_posix_drive_and_unc():
    assert settings_manifest.form_of("/home/u/plugin/py") == "posix"
    assert settings_manifest.form_of("D:/work/plugin/py") == "drive"
    assert settings_manifest.form_of(r"D:\work\plugin\py") == "drive"
    assert settings_manifest.form_of("\\\\wsl$\\Ubuntu\\plugin\\py") == "unc"


def test_slash_and_backslash_roots_hash_the_same_tree(tmp_path):
    """A healthy session compares by key, never by the separator style of the root."""
    root = _make_package(tmp_path / "pkg")
    base, _, _ = settings_manifest.build_manifest(str(root))
    for variant in (str(root) + "/", str(root) + "//", os.path.join(str(root), ".")):
        other, _, _ = settings_manifest.build_manifest(variant)
        assert other == base
    assert all(isinstance(key, str) and not key.startswith("/") for key in base)
    assert not any("\\" in key for key in base)


def test_install_creates_no_files_besides_bytecode(tmp_path):
    """The handshake installs a code root; it must not write into the tree."""
    root = _make_package(tmp_path / "pkg")

    def snapshot():
        return {
            str(p.relative_to(root))
            for p in root.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"
        }

    before = snapshot()
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        ack, pending = session.apply_payload(_payload(root))
    assert ack["applied"] == ["runtime"], ack
    assert not pending
    assert snapshot() == before


def test_stale_tree_lists_modules_whose_disk_version_moved(tmp_path):
    """改盘上源码却不 reload 时，ack 要指出哪些模块的已加载版本落后。"""
    root = _make_package(tmp_path / "pkg")
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        first, _ = session.apply_payload(_payload(root))
        importlib.import_module("dsh_blender_runtime.core.one")
        assert first["runtime"]["stale_tree"] == []
        (root / "dsh_blender_runtime" / "core" / "one.py").write_text(
            '"""one.""""'"'"'\n__version__ = "1.1.0"\n'"'"'"', encoding="utf-8"
        )
        second, _ = session.apply_payload(_payload(root))
    assert second["runtime"]["stale_tree"] == [
        {"key": "core/one.py", "disk": "1.1.0", "loaded": "1.0.0"}
    ]


def test_note_update_reports_unchanged_keys_without_reapplying(tmp_path):
    """差量发送的落点：同值只回 `applied`，不再进主线程队列。"""
    root = _make_package(tmp_path / "pkg")
    channel = settings_channel.SettingsChannel()
    with _CleanSysModules():
        assert channel.apply_handshake(_payload(root), lambda text: None)
        accepted, changed = channel.note_update(7, 1, {"engine": {"default": "eevee"}})
        assert accepted is True
        assert changed == ["engine"]
        channel.flush_pending(send=lambda text: None)
        assert channel.ack["applied"].count("engine") == 1
        assert channel.epoch == 7
        assert channel.revision == 1

        accepted, changed = channel.note_update(7, 2, {"engine": {"default": "eevee"}})
        assert accepted is True
        assert changed == []
        channel.flush_pending(send=lambda text: None)
        assert channel.ack["applied"].count("engine") == 1
        assert channel.revision == 2


def test_note_update_restarts_the_revision_series_on_a_new_epoch(tmp_path):
    """host 重启后第一个更新是 rev 1 / 新 epoch，不能被单调守卫丢掉。"""
    root = _make_package(tmp_path / "pkg")
    channel = settings_channel.SettingsChannel()
    with _CleanSysModules():
        channel.apply_handshake(_payload(root), lambda text: None)
        assert channel.note_update(7, 5, {"capture": {"shading": "SOLID"}})[0] is True
        assert channel.revision == 5
        # Same revision on a new epoch is a fresh connection, not a duplicate.
        accepted, changed = channel.note_update(8, 1, {"capture": {"shading": "RENDERED"}})
        assert accepted is True
        assert changed == ["capture"]
        assert channel.epoch == 8
        assert channel.revision == 1


def test_unknown_only_update_gets_a_full_ack(tmp_path):
    channel = settings_channel.SettingsChannel()
    sent = []
    with _CleanSysModules():
        assert channel.apply_handshake(_payload(_make_package(tmp_path / "pkg")), lambda text: None)
    assert channel.note_update(7, 1, {"unknown.key": True}) == (True, [])
    channel.flush_pending(send=lambda text: sent.append(json.loads(text)))
    assert len(sent) == 1
    ack = sent[0]
    assert ack["type"] == "settings_update_ack"
    assert ack["applied"] == [] and ack["pending"] == [] and ack["failed"] == []
    assert [item["key"] for item in ack["ignored"]] == ["unknown.key"]
    assert ack["blocked"] == [] and ack["settings_rev"] == 1 and ack["epoch"] == 7


def test_unchanged_only_update_is_answered_once(tmp_path):
    channel = settings_channel.SettingsChannel()
    sent = []
    with _CleanSysModules():
        assert channel.apply_handshake(_payload(_make_package(tmp_path / "pkg")), lambda text: None)
    assert channel.note_update(7, 1, {"engine": {"default": "eevee"}})[0] is True
    channel.flush_pending(send=lambda text: sent.append(json.loads(text)))
    assert channel.note_update(7, 2, {"engine": {"default": "eevee"}})[0] is True
    channel.flush_pending(send=lambda text: sent.append(json.loads(text)))
    assert [item["settings_rev"] for item in sent] == [1, 2]
    assert sent[1]["applied"] == ["engine"]
    for key in ("applied", "pending", "ignored", "failed", "blocked"):
        assert key in sent[1]


def _add_synthetic_facts(root):
    base = root / "dsh_blender_runtime" / "kernel"
    _write(base / "__init__.py", '"""synthetic kernel."""\n')
    _write(
        base / "facts.py",
        '"""synthetic facts store for asset settings wiring."""\n'
        'from types import SimpleNamespace\n'
        '_STATE = {"assets_root": ""}\n'
        'def current():\n'
        '    return SimpleNamespace(assets_root=_STATE["assets_root"])\n'
        'def apply_session(**blocks):\n'
        '    assets = blocks.get("assets")\n'
        '    if isinstance(assets, dict):\n'
        '        _STATE["assets_root"] = str(assets.get("root") or "")\n'
        '    return current()\n',
    )


def test_assets_root_is_applied_acked_and_synced_on_hot_update(tmp_path):
    root = _make_package(tmp_path)
    _add_synthetic_facts(root)
    first = tmp_path / "assets-first"
    second = tmp_path / "assets-second"
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        payload = _payload(root)
        payload["assets"] = {"root": str(first)}
        ack, pending = session.apply_payload(payload)
        assert "assets" in ack["applied"], ack
        assert pending == {}
        runtime_facts = importlib.import_module("dsh_blender_runtime.kernel.facts")
        assert runtime_facts.current().assets_root == str(first)
        payload2 = _payload(root)
        payload2["assets"] = {"root": str(second)}
        ack2, pending2 = session.apply_payload(payload2)
        assert "assets" in ack2["applied"], ack2
        assert pending2 == {}
        assert runtime_facts.current().assets_root == str(second)


def test_invalid_assets_payload_is_rejected_wholesale_without_changing_ack(tmp_path):
    root = _make_package(tmp_path)
    session = settings_apply.SettingsSession()
    with _CleanSysModules():
        good = _payload(root)
        good["assets"] = {"root": str(tmp_path / "assets-ok")}
        ack, _ = session.apply_payload(good)
        assert "assets" in ack["applied"]
        before_last = session.last_ack
        before_payload = session.payload
        for bad_assets in (
            {"root": ""},
            {"root": 123},
            {},
            {"root": str(tmp_path / "x"), "extra": 1},
            "not-an-object",
        ):
            bad = _payload(root)
            bad["assets"] = bad_assets
            with pytest.raises(settings_apply.SettingsApplyError):
                session.apply_payload(bad)
            assert session.last_ack is before_last
            assert session.payload is before_payload
