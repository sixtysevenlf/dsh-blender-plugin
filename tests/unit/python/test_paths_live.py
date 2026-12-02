# -*- coding: utf-8 -*-
"""`_paths_live` — 路径事实（3.1）。

旧版把这段 Python 拼进 `KERNEL_BOOTSTRAP`（`runtime/paths.ts` 的 135 行字符串），
现在宿主只下发 `settings.env`；这里覆盖四类事实：`/mnt/<d>`、家目录、UNC、原生 POSIX。
"""

import importlib.util
import os
import pathlib
import sys
import types

import bpy_stub
import pytest

bpy_stub.install()

import bpy  # noqa: E402  （bpy_stub 装好之后才能导入）

ROOT = pathlib.Path(__file__).resolve().parents[3]
FILE = ROOT / "blender" / "python" / "dsh_blender_runtime" / "_paths_live.py"


@pytest.fixture(autouse=True)
def _clear_session_env():
    """Other tests install `settings_apply.LAST_ENV`;每次从这里开始都是干净进程。"""
    saved = {}
    for name, mod in list(sys.modules.items()):
        if name == "dsh_blender_bridge.settings_apply" or name.endswith(".settings_apply"):
            saved[name] = getattr(mod, "LAST_ENV", None)
            mod.LAST_ENV = None
    yield
    for name, value in saved.items():
        sys.modules[name].LAST_ENV = value


def _load():
    """Load the real file under a throwaway name so tests never share state."""
    spec = importlib.util.spec_from_file_location("paths_live_test", FILE)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def _kernel():
    return types.SimpleNamespace()


def test_install_defaults_to_windows_without_facts():
    live = _load()
    kernel = _kernel()
    live.install(kernel, env={"os": "windows", "distro": "Ubuntu"})
    assert kernel.dsh_env == {"os": "windows", "distro": "Ubuntu", "home": ""}
    assert kernel.win_path("/mnt/c/tmp/x.png") == "C:" + chr(92) + "tmp" + chr(92) + "x.png"
    assert kernel.wsl_path("D:/a/b.png") == "/mnt/d/a/b.png"


def test_session_record_wins_over_the_launcher_facts():
    live = _load()
    live_mod = types.ModuleType("dsh_blender_bridge.settings_apply")
    live_mod.LAST_ENV = {"os": "wsl", "distro": "Ubuntu-24.04"}
    sys.modules["dsh_blender_bridge.settings_apply"] = live_mod
    try:
        kernel = _kernel()
        live.install(kernel, env={"os": "windows", "distro": "Wrong"})
        assert kernel.dsh_env["os"] == "wsl"
        assert kernel.dsh_distro == "Ubuntu-24.04"
    finally:
        sys.modules.pop("dsh_blender_bridge.settings_apply", None)


def test_home_directory_maps_through_the_distro_name():
    live = _load()
    kernel = _kernel()
    live.install(kernel, env={"os": "wsl", "distro": "Debian"})
    unc = kernel.win_path("/home/u/scene.blend")
    assert unc == (
        chr(92) * 2
        + "wsl.localhost"
        + chr(92)
        + "Debian"
        + chr(92)
        + chr(92).join(["home", "u", "scene.blend"])
    )
    assert kernel.wsl_path(unc) == "/home/u/scene.blend"


def test_forward_slash_unc_is_normalized():
    live = _load()
    kernel = _kernel()
    live.install(kernel, env={"os": "windows", "distro": "Ubuntu"})
    assert kernel.win_path("//wsl.localhost/Ubuntu/tmp/a.png") == (
        chr(92) * 2 + "wsl.localhost" + chr(92) + "Ubuntu" + chr(92) + "tmp" + chr(92) + "a.png"
    )


def test_native_posix_leaves_paths_alone():
    live = _load()
    kernel = _kernel()
    live.install(kernel, env={"os": "macos", "distro": "x"})
    assert kernel.win_path("/tmp/a.png") == "/tmp/a.png"
    assert kernel.wsl_path("/tmp/a.png") == "/tmp/a.png"
    assert kernel.slashes("a/b") == "a/b"


def test_blend_path_resolves_relative_to_the_open_file():
    live = _load()
    kernel = _kernel()
    live.install(kernel, env={"os": "windows", "distro": "Ubuntu"})
    bpy.data.filepath = "D:/proj/scene.blend"
    try:
        assert kernel.blend_path("//out/a.png") == "D:" + chr(92) + "proj" + chr(92) + "out" + chr(92) + "a.png"
        assert kernel.blend_path("./b.png") == "D:" + chr(92) + "proj" + chr(92) + "b.png"
        assert kernel.blend_path(".") == "D:" + chr(92) + "proj"
        assert kernel.blend_path("E:/abs/c.png") == "E:" + chr(92) + "abs" + chr(92) + "c.png"
    finally:
        bpy.data.filepath = ""


def test_run_executes_in_the_kernel_namespace(tmp_path):
    live = _load()
    kernel = _kernel()
    live.install(kernel, env={"os": "windows", "distro": "Ubuntu"})
    script = tmp_path / "probe.py"
    script.write_text("K.answer = 41\nK.seen_file = __file__\n", encoding="utf-8")
    live.run(script, reload_modules=False)
    assert kernel.answer == 41
    assert os.path.basename(kernel.seen_file) == "probe.py"


def test_stage_keeps_a_local_file_in_place(tmp_path):
    live = _load()
    kernel = _kernel()
    host_os = "windows" if sys.platform.startswith("win") else "linux"
    live.install(kernel, env={"os": host_os, "distro": "Ubuntu"}, out_dir=str(tmp_path))
    src = tmp_path / "in.png"
    src.write_bytes(b"png")
    info = live.stage(src)
    assert info["ok"] is True
    assert info["staged"] == str(src)
    assert "was_unc" not in info


def test_stage_reports_a_missing_unc_source_without_raising(tmp_path):
    live = _load()
    kernel = _kernel()
    live.install(kernel, env={"os": "windows", "distro": "Ubuntu"}, out_dir=str(tmp_path))
    unc = chr(92) * 2 + "wsl.localhost" + chr(92) + "Ubuntu" + chr(92) + "tmp" + chr(92) + "gone.png"
    info = live.stage(unc)
    assert info["ok"] is False
    assert info["staged"] == unc
    assert info["reason"] == "源文件不存在"


def test_reload_modules_drops_user_modules_under_the_root(tmp_path):
    live = _load()
    kernel = _kernel()
    live.install(kernel, env={"os": "windows", "distro": "Ubuntu"})
    pkg = tmp_path / "user_pkg"
    pkg.mkdir()
    (pkg / "__init__.py").write_text("VALUE = 1\n", encoding="utf-8")
    sys.path.insert(0, str(tmp_path))
    try:
        import importlib

        mod = importlib.import_module("user_pkg")
        assert mod.VALUE == 1
        out = live.reload_modules(prefixes=["user_pkg"])
        assert out["count"] == 1
        assert "user_pkg" not in sys.modules
    finally:
        sys.path.remove(str(tmp_path))
        sys.modules.pop("user_pkg", None)


def test_reload_address_drops_the_entry_and_its_impl(tmp_path):
    """`K.reload("<domain>.<module>")` must drop the impl too — the package entry binds it."""
    live = _load()
    kernel = _kernel()
    root = tmp_path / "pkg"
    base = root / "dsh_blender_runtime"
    (base / "demo").mkdir(parents=True)
    (base / "__init__.py").write_text('"""demo package."""\n', encoding="utf-8")
    (base / "modules.json").write_text(
        '{"version": 1, "domains": ["demo"], "modules": {"thing": "demo"}}', encoding="utf-8"
    )
    (base / "demo" / "__init__.py").write_text('"""demo."""\n', encoding="utf-8")
    (base / "demo" / "thing").mkdir()
    (base / "demo" / "thing" / "__init__.py").write_text(
        '"""thing."""\n__version__ = "1.0.0"\nfrom .. import thing_impl\n', encoding="utf-8"
    )
    (base / "demo" / "thing_impl").mkdir()
    (base / "demo" / "thing_impl" / "__init__.py").write_text('"""impl."""\n', encoding="utf-8")
    sys.path.insert(0, str(root))
    # 其它测试可能已导入真实的 dsh_blender_runtime；包级缓存会让子模块解析到 repo 的 blender/python。
    saved = {n: m for n, m in sys.modules.items() if n == "dsh_blender_runtime" or n.startswith("dsh_blender_runtime.")}
    for name in saved:
        sys.modules.pop(name, None)
    try:
        live.install(kernel, env={"os": "windows", "distro": "Ubuntu"}, runtime_dir=str(root))
        assert importlib.import_module("dsh_blender_runtime.demo.thing") is not None
        (base / "demo" / "thing" / "__init__.py").write_text(
            '"""thing."""\n__version__ = "1.1.0"\nfrom .. import thing_impl\n', encoding="utf-8"
        )
        assert live.reload_address("demo.thing") == "1.1.0"
        assert "dsh_blender_runtime.demo.thing_impl" not in sys.modules
        assert importlib.import_module("dsh_blender_runtime.demo.thing").__version__ == "1.1.0"
    finally:
        sys.path.remove(str(root))
        for name in [n for n in sys.modules if n.startswith("dsh_blender_runtime.demo")]:
            sys.modules.pop(name, None)
        for name in [n for n in sys.modules if n == "dsh_blender_runtime" or n.startswith("dsh_blender_runtime.")]:
            sys.modules.pop(name, None)
        sys.modules.update(saved)


@pytest.mark.parametrize("addr", ["", "thing", "demo.thing.extra", "demo.thing_impl"])
def test_reload_address_rejects_bad_addresses(addr):
    live = _load()
    live.install(_kernel(), env={"os": "windows", "distro": "Ubuntu"})
    with pytest.raises(ValueError):
        live.reload_address(addr)


def test_progress_prints_one_line_json(capsys):
    live = _load()
    live.install(_kernel(), env={"os": "windows", "distro": "Ubuntu"})
    live.stage_emit("probe", step=2)
    out = capsys.readouterr().out
    assert out.startswith("DSH_STAGE ")
    assert '"step": 2' in out


def test_calling_helpers_before_install_is_explicit():
    live = _load()
    with pytest.raises(live.PathsNotInstalled):
        live.run("x.py")


def test_reload_keeps_untouched_packages_and_returns_the_new_object(tmp_path):
    """只有被点名的包前缀被弹出；`K.api()` 之后返回的是新导入的模块对象。"""
    live = _load()
    kernel = _kernel()
    root = tmp_path / "pkg"
    base = root / "dsh_blender_runtime"
    for name in ("one", "two"):
        (base / "demo" / name).mkdir(parents=True)
        (base / "demo" / name / "__init__.py").write_text(
            '"""%s."""' % name + chr(10) + '__version__ = "1.0.0"' + chr(10) + 'API = {"name": "%s"}' % name + chr(10),
            encoding="utf-8",
        )
    (base / "__init__.py").write_text('"""demo root."""' + chr(10), encoding="utf-8")
    (base / "modules.json").write_text(
        '{"version": 1, "domains": ["demo"], "modules": {"one": "demo", "two": "demo"}}',
        encoding="utf-8",
    )
    sys.path.insert(0, str(root))
    saved = {n: m for n, m in sys.modules.items() if n == "dsh_blender_runtime" or n.startswith("dsh_blender_runtime.")}
    for name in saved:
        sys.modules.pop(name, None)
    try:
        live.install(kernel, env={"os": "windows", "distro": "Ubuntu"}, runtime_dir=str(root))
        kernel.api = lambda addr: importlib.import_module("dsh_blender_runtime." + addr).API
        first_one = kernel.api("demo.one")
        first_two = kernel.api("demo.two")
        (base / "demo" / "one" / "__init__.py").write_text(
            '"""one."""' + chr(10) + '__version__ = "2.0.0"' + chr(10) + 'API = {"name": "one"}' + chr(10),
            encoding="utf-8",
        )
        assert live.reload_address("demo.one") == "2.0.0"
        assert kernel.api("demo.one") is not first_one
        assert kernel.api("demo.two") is first_two
        assert first_one["name"] == "one"
    finally:
        sys.path.remove(str(root))
        for name in [n for n in sys.modules if n == "dsh_blender_runtime" or n.startswith("dsh_blender_runtime.")]:
            sys.modules.pop(name, None)
        sys.modules.update(saved)
