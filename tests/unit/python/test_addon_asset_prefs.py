"""Addon asset library preferences, SaveTarget resolver and provider seam (Red/Green)."""

from __future__ import annotations

import importlib
import os
import sys
import types
from types import SimpleNamespace

import bpy_stub
import pytest

bpy = bpy_stub.install()
prefs_mod = importlib.import_module("blender.addon.dsh_blender_bridge.ui.preferences")
core_mod = importlib.import_module("blender.addon.dsh_blender_bridge.commands.core")


def _deny_write(monkeypatch, *paths):
    real_access = os.access
    denied = {os.path.normcase(os.path.abspath(str(path))) for path in paths}

    def fake_access(path, mode):
        if mode == os.W_OK and os.path.normcase(os.path.abspath(str(path))) in denied:
            return False
        return real_access(path, mode)

    monkeypatch.setattr(os, "access", fake_access)


def _make_context(prefs, libraries=()):
    return SimpleNamespace(
        preferences=SimpleNamespace(
            addons={prefs_mod.ADDON_MODULE: SimpleNamespace(preferences=prefs)},
            filepaths=SimpleNamespace(asset_libraries=libraries if isinstance(libraries, list) else list(libraries)),
        )
    )


def _prefs(name="DSH Assets", subfolder=""):
    return SimpleNamespace(asset_library_name=name, asset_subfolder=subfolder)


def _library(name, path):
    return SimpleNamespace(name=name, path=str(path))


def _resolve(context, ensure=False):
    fn = getattr(prefs_mod, "resolve_asset_save_target", None)
    assert callable(fn), "resolve_asset_save_target is not implemented"
    return fn(context, ensure=ensure)


def _assert_failure(result, code="asset_library_unavailable"):
    assert isinstance(result, dict)
    assert result.get("ok") is False
    assert result.get("error") == code
    assert result.get("stage")
    assert result.get("hint")


@pytest.fixture
def asset_facts(monkeypatch):
    facts_mod = types.ModuleType("dsh_blender_runtime.kernel.facts")
    state = SimpleNamespace(assets_root="")
    facts_mod.current = lambda: state
    kernel_mod = types.ModuleType("dsh_blender_runtime.kernel")
    kernel_mod.__path__ = []
    kernel_mod.facts = facts_mod
    root_mod = types.ModuleType("dsh_blender_runtime")
    root_mod.__path__ = []
    root_mod.kernel = kernel_mod
    for name, module in (
        ("dsh_blender_runtime", root_mod),
        ("dsh_blender_runtime.kernel", kernel_mod),
        ("dsh_blender_runtime.kernel.facts", facts_mod),
    ):
        monkeypatch.setitem(sys.modules, name, module)
    return state


@pytest.fixture
def library_adds(monkeypatch):
    calls = []

    def asset_library_add(directory):
        calls.append(str(directory))
        return {"FINISHED"}

    monkeypatch.setattr(
        bpy.ops,
        "preferences",
        SimpleNamespace(asset_library_add=asset_library_add),
        raising=False,
    )
    return calls


def _blender_auto_library_name(directory, libraries):
    """Faithful Blender naming: basename, then .001/.002 on collisions."""
    base = os.path.basename(os.path.normpath(str(directory).rstrip("/\\")))
    if not base:
        base = "assets"
    used = {str(getattr(library, "name", "")) for library in libraries}
    name = base
    suffix = 1
    while name in used:
        name = "%s.%03d" % (base, suffix)
        suffix += 1
    return name


def _faithful_register_root(libraries, library_adds):
    def register_root(directory):
        library_adds.append(str(directory))
        name = _blender_auto_library_name(directory, libraries)
        libraries.append(_library(name, directory))
        return {"FINISHED"}

    return register_root


def test_preferences_model_defaults_and_readonly_property(asset_facts, tmp_path, monkeypatch):
    annotations = prefs_mod.DSHBB_AddonPreferences.__annotations__
    assert annotations["asset_library_name"].kind == "StringProperty"
    assert annotations["asset_library_name"].kwargs["default"] == "DSH Assets"
    assert annotations["asset_subfolder"].kind == "StringProperty"
    assert annotations["asset_subfolder"].kwargs["default"] == ""
    assert annotations["resolved_library_path"].kind == "StringProperty"
    assert annotations["resolved_library_path"].kwargs["default"] == ""
    getter = annotations["resolved_library_path"].kwargs.get("get")
    assert callable(getter)

    root = tmp_path / "home" / "assets"
    asset_facts.assets_root = str(root)
    prefs = _prefs(subfolder="preview")
    ctx = _make_context(prefs)
    monkeypatch.setattr(bpy, "context", ctx)
    assert getter(prefs) == str(root / "preview")
    assert not root.exists()
    assert prefs.asset_library_name == "DSH Assets"
    assert prefs.asset_subfolder == "preview"


def test_subfolder_validation_rejects_absolute_and_traversal(asset_facts, tmp_path, library_adds):
    root = tmp_path / "assets"
    asset_facts.assets_root = str(root)
    invalid = [
        "/absolute",
        "\\absolute",
        "C:\\absolute",
        "C:/absolute",
        "../escape",
        "a/../../b",
        "a/../b",
        "a\\..\\b",
        "..",
        ".",
        "a//b",
    ]
    for subfolder in invalid:
        prefs = _prefs(subfolder=subfolder)
        ctx = _make_context(prefs)
        _assert_failure(_resolve(ctx, ensure=False))
        _assert_failure(_resolve(ctx, ensure=True))
        assert not root.exists()
        assert library_adds == []
        assert prefs.asset_subfolder == subfolder

    for subfolder in ("", "nested/sub", "nested\\sub"):
        prefs = _prefs(subfolder=subfolder)
        out = _resolve(_make_context(prefs), ensure=False)
        assert out["libraryRoot"] == str(root)
        parts = [p for p in subfolder.replace("\\", "/").split("/") if p]
        assert out["libraryDir"] == (os.path.join(str(root), *parts) if parts else str(root))
        assert not root.exists()


def test_registered_library_writable_preview_ensure_and_source(asset_facts, tmp_path, library_adds):
    assets_root = tmp_path / "assets"
    registered_root = assets_root / "registered"
    registered_root.mkdir(parents=True)
    asset_facts.assets_root = str(assets_root)
    libraries = [_library("DSH Assets", registered_root)]
    prefs = _prefs(subfolder="nested/sub")
    ctx = _make_context(prefs, libraries)

    preview = _resolve(ctx, ensure=False)
    assert preview == {
        "libraryName": "DSH Assets",
        "libraryRoot": str(registered_root),
        "subfolder": "nested/sub",
        "libraryDir": os.path.join(str(registered_root), "nested", "sub"),
        "source": "dsh",
    }
    assert not (registered_root / "nested").exists()
    assert library_adds == []

    created = _resolve(ctx, ensure=True)
    assert created == preview
    assert (registered_root / "nested" / "sub").is_dir()
    assert library_adds == []
    # libraryRoot stays the registered root; libraryDir is never doubled.
    again = _resolve(ctx, ensure=True)
    assert again == preview
    assert again["libraryRoot"] == str(registered_root)
    assert again["libraryDir"] == os.path.join(str(registered_root), "nested", "sub")
    assert library_adds == []
    assert prefs.asset_subfolder == "nested/sub"

    external_root = tmp_path / "user-library"
    external_root.mkdir()
    user_prefs = _prefs(name="My User Library", subfolder="sub")
    user_ctx = _make_context(user_prefs, [_library("My User Library", external_root)])
    user_target = _resolve(user_ctx, ensure=True)
    assert user_target == {
        "libraryName": "My User Library",
        "libraryRoot": str(external_root),
        "subfolder": "sub",
        "libraryDir": os.path.join(str(external_root), "sub"),
        "source": "user",
    }
    assert (external_root / "sub").is_dir()
    assert library_adds == []


def test_registered_library_readonly_or_unwritable_is_readonly(
    asset_facts, tmp_path, monkeypatch, library_adds
):
    assets_root = tmp_path / "assets"
    root = assets_root / "readonly"
    root.mkdir(parents=True)
    asset_facts.assets_root = str(assets_root)
    prefs = _prefs(subfolder="sub")
    ctx = _make_context(prefs, [_library("DSH Assets", root)])
    _deny_write(monkeypatch, root)
    for ensure in (False, True):
        _assert_failure(_resolve(ctx, ensure=ensure), "asset_library_readonly")
    assert not (root / "sub").exists()
    assert library_adds == []

    # Existing target directory that is read-only.
    target_root = tmp_path / "writable-root"
    target_root.mkdir()
    target = target_root / "sub"
    target.mkdir()
    _deny_write(monkeypatch, target)
    target_prefs = _prefs(name="User Lib", subfolder="sub")
    target_ctx = _make_context(target_prefs, [_library("User Lib", target_root)])
    _assert_failure(_resolve(target_ctx, ensure=False), "asset_library_readonly")
    _assert_failure(_resolve(target_ctx, ensure=True), "asset_library_readonly")
    assert library_adds == []

    # Registered library path that is not an existing directory is not writable.
    missing_prefs = _prefs(name="Missing Lib")
    missing_ctx = _make_context(
        missing_prefs, [_library("Missing Lib", tmp_path / "does-not-exist")]
    )
    _assert_failure(_resolve(missing_ctx, ensure=True), "asset_library_readonly")
    assert not (tmp_path / "does-not-exist").exists()
    assert library_adds == []


def test_default_library_preview_then_ensure_registers_root_once(
    asset_facts, tmp_path, library_adds
):
    assets_root = tmp_path / "private-home" / "assets"
    asset_facts.assets_root = str(assets_root)
    libraries = []
    prefs = _prefs(subfolder="saved/models")
    ctx = _make_context(prefs, libraries)

    preview = _resolve(ctx, ensure=False)
    assert preview == {
        "libraryName": "DSH Assets",
        "libraryRoot": str(assets_root),
        "subfolder": "saved/models",
        "libraryDir": os.path.join(str(assets_root), "saved", "models"),
        "source": "dsh",
    }
    assert not assets_root.exists()
    assert library_adds == []

    bpy.ops.preferences.asset_library_add = _faithful_register_root(libraries, library_adds)
    created = _resolve(ctx, ensure=True)
    assert created == preview
    assert (assets_root / "saved" / "models").is_dir()
    assert library_adds == [str(assets_root)]
    assert library_adds != [str(assets_root / "saved" / "models")]
    assert [library.name for library in libraries] == ["assets"]

    again = _resolve(ctx, ensure=True)
    assert library_adds == [str(assets_root)]
    assert [library.name for library in libraries] == ["assets"]
    # Blender registers the directory basename ("assets"); after the first
    # registration the resolver must reuse that actual entry by root.
    assert again == {**preview, "libraryName": "assets"}
    assert prefs.asset_library_name == "DSH Assets"
    assert prefs.asset_subfolder == "saved/models"


def test_existing_basename_library_at_managed_root_is_reused_without_reregister(
    asset_facts, tmp_path, monkeypatch, library_adds
):
    assets_root = tmp_path / "private-home" / "assets"
    assets_root.mkdir(parents=True)
    asset_facts.assets_root = str(assets_root)
    user_root = tmp_path / "user-lib"
    user_root.mkdir()
    # Blender auto-names a newly added library after the directory basename;
    # trailing separators in a registered path must normalize to the same root.
    libraries = [
        _library("User Library", user_root),
        _library("assets", str(assets_root) + os.sep),
    ]
    prefs = _prefs(name="DSH Assets", subfolder="")
    ctx = _make_context(prefs, libraries)
    monkeypatch.setattr(
        bpy.ops,
        "preferences",
        SimpleNamespace(asset_library_add=_faithful_register_root(libraries, library_adds)),
        raising=False,
    )

    expected = {
        "libraryName": "assets",
        "libraryRoot": str(assets_root),
        "subfolder": "",
        "libraryDir": str(assets_root),
        "source": "dsh",
    }
    first = _resolve(ctx, ensure=True)
    assert library_adds == []
    assert [library.name for library in libraries] == ["User Library", "assets"]
    assert "assets.001" not in [library.name for library in libraries]
    assert first == expected
    assert _resolve(ctx, ensure=False) == expected
    assert _resolve(ctx, ensure=True) == expected
    assert library_adds == []


def test_fresh_default_registration_uses_basename_and_reuses_after_restart(
    asset_facts, tmp_path, monkeypatch, library_adds
):
    assets_root = tmp_path / "fresh-profile" / "assets"
    asset_facts.assets_root = str(assets_root)
    libraries = []
    prefs = _prefs(name="DSH Assets", subfolder="saved/models")
    ctx = _make_context(prefs, libraries)
    monkeypatch.setattr(
        bpy.ops,
        "preferences",
        SimpleNamespace(asset_library_add=_faithful_register_root(libraries, library_adds)),
        raising=False,
    )

    preview = _resolve(ctx, ensure=False)
    assert preview == {
        "libraryName": "DSH Assets",
        "libraryRoot": str(assets_root),
        "subfolder": "saved/models",
        "libraryDir": os.path.join(str(assets_root), "saved", "models"),
        "source": "dsh",
    }
    assert not assets_root.exists()
    assert library_adds == []

    created = _resolve(ctx, ensure=True)
    assert created == preview
    assert (assets_root / "saved" / "models").is_dir()
    assert library_adds == [str(assets_root)]
    assert [library.name for library in libraries] == ["assets"]

    reused = _resolve(ctx, ensure=True)
    assert library_adds == [str(assets_root)]
    assert [library.name for library in libraries] == ["assets"]
    assert reused == {**preview, "libraryName": "assets"}

    # Simulated Blender restart: a fresh registry/preferences contain the
    # actual basename-named entry created above and must be recognized by root.
    restarted_libraries = [
        _library("User Library", tmp_path / "user-lib"),
        _library("assets", str(assets_root)),
    ]
    restarted_ctx = _make_context(_prefs(name="DSH Assets", subfolder="saved/models"), restarted_libraries)
    restarted = _resolve(restarted_ctx, ensure=True)
    assert library_adds == [str(assets_root)]
    assert [library.name for library in restarted_libraries] == ["User Library", "assets"]
    assert restarted == {**preview, "libraryName": "assets"}


def test_existing_basename_managed_root_readonly_does_not_reregister(
    asset_facts, tmp_path, monkeypatch, library_adds
):
    assets_root = tmp_path / "private-home" / "assets"
    assets_root.mkdir(parents=True)
    asset_facts.assets_root = str(assets_root)
    libraries = [_library("assets", str(assets_root))]
    ctx = _make_context(_prefs(name="DSH Assets", subfolder="saved"), libraries)
    monkeypatch.setattr(
        bpy.ops,
        "preferences",
        SimpleNamespace(asset_library_add=_faithful_register_root(libraries, library_adds)),
        raising=False,
    )
    _deny_write(monkeypatch, assets_root)
    for ensure in (False, True):
        _assert_failure(_resolve(ctx, ensure=ensure), "asset_library_readonly")
    assert library_adds == []
    assert [library.name for library in libraries] == ["assets"]
    assert not (assets_root / "saved").exists()


def test_unregistered_non_default_empty_or_uncreatable_roots_fail_cleanly(
    asset_facts, tmp_path, monkeypatch, library_adds
):
    assets_root = tmp_path / "assets"
    asset_facts.assets_root = str(assets_root)
    for ensure in (False, True):
        custom = _prefs(name="My Custom Library")
        _assert_failure(_resolve(_make_context(custom), ensure=ensure))
    assert not assets_root.exists()
    assert library_adds == []

    asset_facts.assets_root = ""
    default_prefs = _prefs()
    for ensure in (False, True):
        _assert_failure(_resolve(_make_context(default_prefs), ensure=ensure))
    assert library_adds == []

    # Existing read-only default root -> asset_library_readonly.
    readonly_root = tmp_path / "readonly-default"
    readonly_root.mkdir()
    asset_facts.assets_root = str(readonly_root)
    _deny_write(monkeypatch, readonly_root)
    for ensure in (False, True):
        _assert_failure(
            _resolve(_make_context(default_prefs), ensure=ensure), "asset_library_readonly"
        )
    assert library_adds == []

    # Parent path blocked by a file: ensure=True cannot create root, no registration.
    blocker = tmp_path / "blocker"
    blocker.write_text("x", encoding="utf-8")
    blocked_root = tmp_path / "blocker" / "assets"
    asset_facts.assets_root = str(blocked_root)
    _assert_failure(_resolve(_make_context(default_prefs), ensure=True))
    assert blocker.is_file()
    assert not blocked_root.exists()
    assert library_adds == []

    # assets_root is a plain file -> structured failure.
    file_root = tmp_path / "asset-root-file"
    file_root.write_text("x", encoding="utf-8")
    asset_facts.assets_root = str(file_root)
    for ensure in (False, True):
        res = _resolve(_make_context(default_prefs), ensure=ensure)
        assert res.get("ok") is False
        assert res.get("error") in ("asset_library_unavailable", "asset_library_readonly")
        assert res.get("stage") and res.get("hint")
    assert library_adds == []


def test_failed_subfolder_creation_cleans_partial_empty_dirs(
    asset_facts, tmp_path, monkeypatch, library_adds
):
    root = tmp_path / "assets"
    root.mkdir()
    asset_facts.assets_root = str(root)
    prefs = _prefs(subfolder="first/second")
    ctx = _make_context(prefs)
    real_mkdir = os.mkdir

    def failing_mkdir(path, *args, **kwargs):
        if os.path.basename(str(path)) == "second":
            raise PermissionError("denied")
        return real_mkdir(path, *args, **kwargs)

    monkeypatch.setattr(os, "mkdir", failing_mkdir)
    _assert_failure(_resolve(ctx, ensure=True))
    assert not (root / "first").exists()
    assert root.is_dir()
    assert library_adds == []

    monkeypatch.setattr(os, "mkdir", real_mkdir)
    blocked = root / "blocked"
    blocked.write_text("x", encoding="utf-8")
    blocked_ctx = _make_context(_prefs(subfolder="blocked"))
    _assert_failure(_resolve(blocked_ctx, ensure=True))
    assert blocked.is_file()
    assert library_adds == []


def _install_fake_runtime_save(monkeypatch):
    save_mod = types.ModuleType("dsh_blender_runtime.workflow.asset.save")
    save_mod.registrations = []
    save_mod._provider = None

    def register_provider(provider):
        save_mod.registrations.append(provider)
        save_mod._provider = provider
        return provider

    save_mod.register_target_provider = register_provider
    save_mod.get_registered_provider = lambda: save_mod._provider
    asset_mod = types.ModuleType("dsh_blender_runtime.workflow.asset")
    asset_mod.__path__ = []
    # Faithful public package surface: workflow.asset.save is the public
    # callable, while the same-named implementation module lives in sys.modules.
    asset_mod.save = lambda *args, **kwargs: {}
    workflow_mod = types.ModuleType("dsh_blender_runtime.workflow")
    workflow_mod.__path__ = []
    workflow_mod.asset = asset_mod
    root_mod = types.ModuleType("dsh_blender_runtime")
    root_mod.__path__ = []
    root_mod.workflow = workflow_mod
    for name, module in (
        ("dsh_blender_runtime", root_mod),
        ("dsh_blender_runtime.workflow", workflow_mod),
        ("dsh_blender_runtime.workflow.asset", asset_mod),
        ("dsh_blender_runtime.workflow.asset.save", save_mod),
    ):
        monkeypatch.setitem(sys.modules, name, module)
    return save_mod


def test_execute_code_registers_idempotent_provider_using_latest_preferences(
    asset_facts, tmp_path, monkeypatch, library_adds
):
    save_mod = _install_fake_runtime_save(monkeypatch)
    root = tmp_path / "user-lib"
    root.mkdir()
    asset_facts.assets_root = str(tmp_path / "assets")
    prefs = _prefs(name="User Lib", subfolder="one")
    ctx = _make_context(prefs, [_library("User Lib", root)])
    monkeypatch.setattr(bpy, "context", ctx)

    code = (
        "import importlib\n"
        "save = importlib.import_module('dsh_blender_runtime.workflow.asset.save')\n"
        "print('registered=' + str(save.get_registered_provider() is not None))\n"
    )
    out = core_mod.execute_code(None, code)
    assert out["executed"] is True
    assert "registered=True" in out["result"]
    assert len(save_mod.registrations) == 1
    provider = save_mod.get_registered_provider()
    assert callable(provider)

    first = provider()
    assert first == {
        "libraryName": "User Lib",
        "libraryRoot": str(root),
        "subfolder": "one",
        "libraryDir": os.path.join(str(root), "one"),
        "source": "user",
    }
    assert (root / "one").is_dir()

    prefs.asset_subfolder = "two"
    second = provider()
    assert second == {
        "libraryName": "User Lib",
        "libraryRoot": str(root),
        "subfolder": "two",
        "libraryDir": os.path.join(str(root), "two"),
        "source": "user",
    }
    assert (root / "two").is_dir()
    assert prefs.asset_library_name == "User Lib"
    assert prefs.asset_subfolder == "two"

    core_mod.execute_code(None, "print('again')")
    assert len(save_mod.registrations) == 1
    assert save_mod.get_registered_provider() is provider
    assert library_adds == []


def test_execute_code_skips_provider_registration_when_runtime_missing(monkeypatch):
    for name in [
        name
        for name in list(sys.modules)
        if name == "dsh_blender_runtime" or name.startswith("dsh_blender_runtime.")
    ]:
        monkeypatch.delitem(sys.modules, name, raising=False)
    monkeypatch.setitem(sys.modules, "dsh_blender_runtime", None)
    out = core_mod.execute_code(None, "print('still-works')")
    assert out["executed"] is True
    assert "still-works" in out["result"]
    assert core_mod._ensure_asset_target_provider() is None
    unavailable = core_mod._asset_target_provider()
    assert isinstance(unavailable, dict)
    assert unavailable.get("ok") is False
    assert unavailable.get("error") == "asset_library_unavailable"
    assert unavailable.get("stage")
    assert unavailable.get("hint")


def test_execute_code_real_fresh_runtime_package_registers_real_module_provider(monkeypatch, tmp_path):
    """Real fresh runtime package: public save callable must not hide save.py."""
    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    python_root = os.path.join(repo_root, "blender", "python")
    saved = {
        name: sys.modules.pop(name)
        for name in list(sys.modules)
        if name == "dsh_blender_runtime" or name.startswith("dsh_blender_runtime.")
    }
    try:
        monkeypatch.syspath_prepend(python_root)
        asset_mod = importlib.import_module("dsh_blender_runtime.workflow.asset")
        assert callable(asset_mod.save)
        assert callable(asset_mod.selftest)
        assert "dsh_blender_runtime.workflow.asset.save" not in sys.modules

        code = (
            "import importlib\n"
            "save = importlib.import_module('dsh_blender_runtime.workflow.asset.save')\n"
            "print('registered=' + str(save.get_registered_provider() is not None))\n"
        )
        out = core_mod.execute_code(None, code)
        assert out["executed"] is True
        assert "registered=True" in out["result"]

        save_mod = importlib.import_module("dsh_blender_runtime.workflow.asset.save")
        assert isinstance(save_mod, types.ModuleType)
        assert save_mod.__name__ == "dsh_blender_runtime.workflow.asset.save"
        assert save_mod.get_registered_provider() is core_mod._asset_target_provider
        assert core_mod._ensure_asset_target_provider() is save_mod
        core_mod.execute_code(None, "print('again')")
        assert save_mod.get_registered_provider() is core_mod._asset_target_provider
        assert callable(asset_mod.save)
        assert callable(asset_mod.selftest)
    finally:
        for name in list(sys.modules):
            if name == "dsh_blender_runtime" or name.startswith("dsh_blender_runtime."):
                sys.modules.pop(name, None)
        sys.modules.update(saved)
