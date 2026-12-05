"""Packaging checks: zip manifest, package-root import and register/unregister."""

from __future__ import annotations

import importlib
import sys
import zipfile
from pathlib import Path

import bpy_stub

bpy = bpy_stub.install()

REPO_ROOT = Path(__file__).resolve().parents[3]
ADDON_DIR = REPO_ROOT / "blender" / "addon" / "dsh_blender_bridge"
ZIP_PATH = REPO_ROOT / "blender" / "addon" / "dsh_blender_bridge.zip"
PACKAGE_ROOT = "dsh_blender_bridge"


EXPECTED_PACKAGE_FILES = [
    "__init__.py", "assets/__init__.py", "assets/geometry.py",
    "assets/io.py", "availability.py", "availability_schema.py", "command_registry.py", "commands/__init__.py",
    "session/__init__.py", "session/queue.py", "session/settings.py", "settings_manifest.py",
    "commands/activity.py", "commands/assets_polyhaven.py", "commands/core/__init__.py",
    "commands/core/bpy_lookup.py", "commands/core/describe.py", "commands/core/screenshot.py",
    "commands/hunyuan/__init__.py", "commands/hunyuan/client.py", "commands/hunyuan/importing.py",
    "commands/hunyuan/poll.py", "commands/hunyuan/submit.py", "commands/hyper3d/__init__.py",
    "commands/hyper3d/client.py", "commands/hyper3d/importing.py", "commands/hyper3d/poll.py",
    "commands/hyper3d/submit.py", "commands/material.py", "commands/polyhaven/__init__.py",
    "commands/polyhaven/download.py", "commands/polyhaven/hdri.py", "commands/polyhaven/material.py",
    "commands/polyhaven/model.py", "commands/polypizza/__init__.py", "commands/polypizza/client.py",
    "commands/polypizza/download.py", "commands/polypizza/importer.py", "commands/scene/__init__.py",
    "commands/scene/export.py", "commands/scene/world.py", "commands/selection.py",
    "commands/sketchfab/__init__.py", "commands/sketchfab/client.py", "commands/sketchfab/download.py",
    "commands/sketchfab/importer.py", "compat.py",
    "config.py", "gateway_schema.py", "integrations/__init__.py", "integrations/hunyuan_client.py",
    "integrations/hyper3d_client.py", "integrations/polyhaven_client.py", "integrations/polyhaven_spec.py",
    "integrations/polypizza_client.py", "integrations/sketchfab_client.py", "protocol/__init__.py", "protocol/commands.py", "commands/registry.py", "dispatch/__init__.py", "generated/commands.py", "generated/settings_schema.py",
    "presence_draw.py", "presence_frustum.py", "recorders/__init__.py", "recorders/activity.py",
    "recorders/user_edit.py", "registration.py", "selection/__init__.py",
    "selection/caps.py", "selection/payload.py", "server.py",
    "connection/__init__.py", "connection/reconnect.py", "ui/__init__.py", "ui/install.py", "ui/lists.py", "ui/operators.py",
    "ui/panels/__init__.py", "ui/panels/api.py", "ui/panels/env.py",
    "ui/panels/index.py", "ui/panels/model.py", "ui/preferences.py",
]


def test_package_layout_is_exactly_the_two_level_split():
    actual = sorted(path.relative_to(ADDON_DIR).as_posix() for path in ADDON_DIR.rglob("*.py"))
    assert actual == sorted(EXPECTED_PACKAGE_FILES)
    assert len(actual) == 84
    assert not (ADDON_DIR.parent / "dsh_blender_bridge.py").exists()


def test_every_module_stays_below_the_line_budget():
    for path in ADDON_DIR.rglob("*.py"):
        lines = len(path.read_text(encoding="utf-8").splitlines())
        assert lines <= 1000, f"{path.relative_to(ADDON_DIR)} has {lines} lines"


def _package_python_files():
    return sorted(
        path.relative_to(ADDON_DIR).as_posix()
        for path in ADDON_DIR.rglob("*.py")
        if "__pycache__" not in path.parts
    )


def _package_entries():
    """Every file the deterministic builder ships, including metadata and licenses."""
    return sorted(
        [PACKAGE_ROOT + "/" + relative for relative in _package_python_files()]
        + [
            PACKAGE_ROOT + "/blender_manifest.toml",
            PACKAGE_ROOT + "/LICENSE",
            PACKAGE_ROOT + "/NOTICE",
        ]
    )


def test_zip_manifest_has_package_root_and_all_python_files():
    assert ZIP_PATH.is_file(), "run scripts/build-extension.mjs first"
    with zipfile.ZipFile(ZIP_PATH) as archive:
        names = archive.namelist()
        assert len(names) == len(set(names))
        assert PACKAGE_ROOT + "/__init__.py" in names
        assert all(name.startswith(PACKAGE_ROOT + "/") for name in names)
        assert not any("__pycache__" in name or name.endswith(".pyc") for name in names)
        assert not any(name.lower() == PACKAGE_ROOT + ".py" for name in names)
        assert names == sorted(names)
        assert names == _package_entries()
        init_source = archive.read(PACKAGE_ROOT + "/__init__.py").decode("utf-8")
        assert "bl_info" not in init_source
        assert archive.read(PACKAGE_ROOT + "/gateway_schema.py").decode("utf-8").find("ADDON_PROTOCOL_VERSION = 13") != -1
        manifest = archive.read(PACKAGE_ROOT + "/blender_manifest.toml").decode("utf-8")
        assert 'schema_version = "1.0.0"' in manifest
        assert 'id = "dsh_blender_bridge"' in manifest
        assert 'version = "2.1.1"' in manifest
        assert 'license = ["SPDX:GPL-3.0-or-later"]' in manifest
        assert "GNU GENERAL PUBLIC LICENSE" in archive.read(PACKAGE_ROOT + "/LICENSE").decode("utf-8")
        notice = archive.read(PACKAGE_ROOT + "/NOTICE").decode("utf-8")
        assert "github.com/ahujasid/blender-mcp" in notice
        assert "MIT License" in notice


def test_zip_bytes_match_the_source_tree():
    assert ZIP_PATH.is_file(), "run scripts/build-extension.mjs first"
    with zipfile.ZipFile(ZIP_PATH) as archive:
        for name in _package_entries():
            relative = name[len(PACKAGE_ROOT) + 1:]
            source = (ADDON_DIR.parent if relative in ("LICENSE", "NOTICE") else ADDON_DIR) / relative
            assert archive.read(name) == source.read_bytes().replace(b"\r\n", b"\n"), name


def test_zip_has_no_second_command_table_or_legacy_shim():
    with zipfile.ZipFile(ZIP_PATH) as archive:
        registry = archive.read(PACKAGE_ROOT + "/command_registry.py").decode("utf-8")
        assert "REGISTERED_COMMANDS = (" not in registry
        assert "_command(" not in registry
        assert "generated.commands" in registry
        assert "dsh_blender_bridge.py" not in archive.namelist()


def test_zip_installs_as_package_and_registers_from_any_cwd(tmp_path, monkeypatch):
    with zipfile.ZipFile(ZIP_PATH) as archive:
        archive.extractall(tmp_path)
    package_init = tmp_path / PACKAGE_ROOT / "__init__.py"
    assert package_init.is_file()

    monkeypatch.chdir(tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    for name in list(sys.modules):
        if name == PACKAGE_ROOT or name.startswith(PACKAGE_ROOT + "."):
            del sys.modules[name]

    package = importlib.import_module(PACKAGE_ROOT)
    try:
        assert Path(package.__file__).resolve() == package_init.resolve()
        assert package.ADDON_VERSION == (2, 1, 1)
        assert not hasattr(package, "bl_info")
        assert package.ADDON_PROTOCOL_VERSION == 13

        package.register()
        assert bpy.utils.registered, "register() did not register any classes"
        assert bpy.types.Scene.dshbb_ai_paused is not None
        assert bpy.types.Scene.dshbb_use_polyhaven is not None
        assert bpy.types.Scene.dshbb_use_hunyuan3d is not None
        assert any(
            getattr(cls, "bl_idname", "") == PACKAGE_ROOT
            for cls in bpy.utils.registered
        ), "add-on preferences bl_idname must be the package module name"

        package.unregister()
        assert bpy.utils.registered == []
        assert not hasattr(bpy.types.Scene, "dshbb_port")
        assert not hasattr(bpy.types.Scene, "dshbb_ai_paused")
        assert not hasattr(bpy.types.Scene, "dshbb_use_polyhaven")
        assert not hasattr(bpy.types.Scene, "dshbb_use_hunyuan3d")
        assert not bpy.app.timers._registered
    finally:
        try:
            package.unregister()
        except Exception:
            pass
        for name in list(sys.modules):
            if name == PACKAGE_ROOT or name.startswith(PACKAGE_ROOT + "."):
                del sys.modules[name]


def test_zip_contains_the_whole_module_package_without_the_old_single_file():
    with zipfile.ZipFile(ZIP_PATH) as archive:
        names = archive.namelist()
    expected = _package_entries()
    assert len(expected) == 87
    assert names == expected
    assert PACKAGE_ROOT + ".py" not in names
    assert PACKAGE_ROOT + "/blender_manifest.toml" in names
    assert not any(name.endswith(".pyc") for name in names)


def test_register_unregister_leaves_no_residue_and_can_run_twice(tmp_path, monkeypatch):
    with zipfile.ZipFile(ZIP_PATH) as archive:
        archive.extractall(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    for name in list(sys.modules):
        if name == PACKAGE_ROOT or name.startswith(PACKAGE_ROOT + "."):
            del sys.modules[name]
    for handler_list in (bpy.app.handlers.load_post, bpy.app.handlers.undo_post,
                         bpy.app.handlers.redo_post, bpy.app.handlers.depsgraph_update_post):
        handler_list[:] = []
    bpy.app.timers._registered.clear()
    bpy.utils.registered.clear()

    package = importlib.import_module(PACKAGE_ROOT)
    try:
        for _round_index in (1, 2):
            package.register()
            assert bpy.utils.registered, "register() did not register any classes"
            assert bpy.types.Scene.dshbb_ai_paused is not None
            config = importlib.import_module(PACKAGE_ROOT + ".config")
            assert config._dshbb_load_post in bpy.app.handlers.load_post
            assert bpy.app.timers.is_registered(config._dshbb_ensure_server_running)

            package.unregister()
            assert bpy.utils.registered == []
            assert bpy.app.timers._registered == {}
            assert bpy.app.handlers.load_post == []
            for attribute in ("dshbb_port", "dshbb_server_running", "dshbb_auto_start_server",
                              "dshbb_backend_url", "dshbb_ai_paused", "dshbb_selection_mode",
                              "dshbb_selection_items", "dshbb_use_polyhaven", "dshbb_use_hunyuan3d"):
                assert not hasattr(bpy.types.Scene, attribute), attribute
    finally:
        try:
            package.unregister()
        except Exception:
            pass
        for name in list(sys.modules):
            if name == PACKAGE_ROOT or name.startswith(PACKAGE_ROOT + "."):
                del sys.modules[name]

