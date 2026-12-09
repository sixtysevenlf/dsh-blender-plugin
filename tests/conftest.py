"""Shared pytest path setup and fixtures for the whole test tree."""

import importlib.util
import shutil
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
HELPERS = Path(__file__).resolve().parent / "helpers"
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"
ARTIFACTS = ROOT / "temp" / "test-artifacts"
ARTIFACTS.mkdir(parents=True, exist_ok=True)
# pytest 的 basetemp 由 pyproject 指到 temp/test-artifacts；产品代码的 os.tmpdir 行为不由测试改写。

for path in (str(HELPERS), str(ROOT)):
    if path not in sys.path:
        sys.path.insert(0, path)


def pytest_configure(config):
    if not getattr(config.option, "basetemp", None):
        config.option.basetemp = str(ARTIFACTS / "pytest")


def pytest_sessionfinish(session, exitstatus):
    shutil.rmtree(ARTIFACTS, ignore_errors=True)


@pytest.fixture(scope="session")
def booted_runtime():
    """Install the bpy stub, a stub kernel module and the real kernel kit once."""
    sys.path.insert(0, str(ROOT))
    sys.path.insert(0, str(PACKAGE_ROOT))
    sys.path.insert(0, str(ROOT / "tests" / "helpers"))
    import bpy_stub

    bpy_stub.install()
    # setdefault 返回已登记的那个实例：别的测试可能先建了内核，属性要挂在真正在用的对象上。
    kernel = sys.modules.setdefault("dsh_rt_kernel", types.ModuleType("dsh_rt_kernel"))
    kit_path = RUNTIME / "kernel" / "kit.py"
    exec(compile(kit_path.read_text(encoding="utf-8"), str(kit_path), "exec"), {})
    # 3.1：宿主入口是 K.api(addr)；测试内核用离线引导里同一份实现（generated/registry.py 校验 +
    # import dsh_blender_runtime.<domain>.<module> → module.API），避免测试自己造一套语义。
    spec = importlib.util.spec_from_file_location(
        "offline_bootstrap_for_tests", RUNTIME / "kernel" / "offline_bootstrap.py"
    )
    bootstrap = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bootstrap)
    kernel.runtime_dir = str(PACKAGE_ROOT)
    bootstrap._install_api(kernel)
    yield
