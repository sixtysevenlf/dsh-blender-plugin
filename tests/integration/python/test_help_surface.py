# -*- coding: utf-8 -*-
"""3.4 permanent guard for the help surface.

The pre-refactor ``op-surface`` fixture is retired (9.3), so the kernel banner,
six pinned leaves and the assembly safety replacement are pinned here instead.
The banner must stay ``共享内核 kit v1`` (``KIT_VERSION``, not ``__version__``)
and must never fall back to ``?``.
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))
sys.path.insert(0, str(ROOT / "tests" / "helpers"))

import bpy_stub  # noqa: E402

bpy_stub.install()

from dsh_blender_runtime.kernel.dispatch import dispatch  # noqa: E402

KERNEL_BANNER = "共享内核 kit v1"

KERNEL_OPS = (
    "assembly.clearance",
    "geometry.blockout",
    "render.visualreport",
    "animation.animation",
)

MOTION_TYPICAL = (
    "K.api('animation.motion')['dispatch']('joint', {'jid':'hinge','parent':['Base'],"
    "'child':['Door','Pin'],'kind':'revolute','limits':[-90,90]}) → "
    "K.api('animation.motion')['dispatch']('measure', {'jid':'hinge','phases':8,'sweep_deg':60}) → "
    "K.api('animation.motion')['dispatch']('export_urdf', {'dir': K.paths.out_dir, 'name':'door'})"
)

# Six pinned leaves from the verification report plus the assembly safety
# replacement: the retired name is gone and the replacement is fixed.
SAFETY = (
    "dry_run 默认 true；布尔只在 allow_boolean=true 且两件闭合流形时规划；"
    "布尔执行必须有可用文件级快照（K.api('workflow.txn')），否则拒绝；"
    "目标件有父级/动画 ⇒ blocked（整件平移会被覆盖）；"
    "plan[].risk / blocked[].blocked_reason 逐条可读"
)

LEAVES = {
    ("assembly.assembly", ("deps", "required")): "kernel.kit",
    ("assembly.assembly", ("protocol", 1)): (
        "allow 唯一来源是 manifest/spec（跨进程可复现），不要指望 contract 的会话内 declared 状态"
    ),
    ("geometry.shapesolve", ("deps", "required")): "kernel.kit（_KIT.iou 也来自内核）",
    ("geometry.surface", ("deps", "required")): "kernel.kit",
    ("animation.motion", ("ops", "status")): (
        "motion_status() → 关节 + 判定 + 导出历史（motion 会话状态）"
    ),
    ("animation.motion", ("typical",)): MOTION_TYPICAL,
    ("assembly.assembly", ("ops", "repair", "safety")): SAFETY,
}


def _payload(address):
    out = dispatch(address, "help")
    assert isinstance(out, dict), (address, out)
    assert out.get("ok") is not False, (address, out)
    return out


@pytest.fixture(scope="module")
def help_payloads():
    addresses = sorted({address for address, _ in LEAVES} | set(KERNEL_OPS))
    return {address: _payload(address) for address in addresses}


def _text(payload):
    return json.dumps(payload, ensure_ascii=False, sort_keys=True)


def _leaf(payload, path):
    node = payload
    for key in path:
        node = node[key]
    return node


def _check_kernel_banners(payloads):
    for address in KERNEL_OPS:
        payload = payloads[address]
        assert payload["kernel"] == KERNEL_BANNER, (address, payload["kernel"])
        text = _text(payload)
        assert "?" not in payload["kernel"], address
        assert "core." not in text, address
        assert "K.dsh_" not in text, address


def _check_intentional_leaves(payloads):
    for (address, path), expected in LEAVES.items():
        got = _leaf(payloads[address], path)
        assert got == expected, (address, path, got)


def _check_no_retired_names(payloads):
    for address, payload in payloads.items():
        text = _text(payload)
        assert "K.dsh_" not in text, address
        assert "core." not in text, address


def test_kernel_banner_is_the_pre_refactor_version(help_payloads):
    _check_kernel_banners(help_payloads)


def test_intentional_retired_name_leaves_are_pinned(help_payloads):
    _check_intentional_leaves(help_payloads)


def test_help_payloads_do_not_mention_retired_names(help_payloads):
    _check_no_retired_names(help_payloads)


def test_pins_reject_mutated_payloads(help_payloads):
    """A ``?`` banner or a returned retired name must fail the same checks."""

    mutated = copy.deepcopy(help_payloads)
    mutated["assembly.clearance"]["kernel"] = "共享内核 kit v?"
    with pytest.raises(AssertionError):
        _check_kernel_banners(mutated)

    mutated = copy.deepcopy(help_payloads)
    mutated["geometry.blockout"]["protocol"].append("K.api('core.motion')")
    with pytest.raises(AssertionError):
        _check_kernel_banners(mutated)

    mutated = copy.deepcopy(help_payloads)
    mutated["assembly.assembly"]["deps"]["required"] = "K.dsh_kit"
    with pytest.raises(AssertionError):
        _check_intentional_leaves(mutated)

    mutated = copy.deepcopy(help_payloads)
    mutated["geometry.surface"]["deps"]["required"] = "K.dsh_kit"
    with pytest.raises(AssertionError):
        _check_no_retired_names(mutated)

    mutated = copy.deepcopy(help_payloads)
    mutated["assembly.assembly"]["ops"]["repair"]["safety"] = (
        "布尔执行必须有可用文件级快照（K.api('core.txn')），否则拒绝"
    )
    with pytest.raises(AssertionError):
        _check_no_retired_names(mutated)
