"""离屏探针：判断 GPU 读回的帧是否真的画出了东西。"""

from .png import _kernel, _texture_rgba
from dsh_blender_runtime.kernel import kit as _KIT  # noqa: F401

_PROBE_CACHE = {}   # 没有内核时（单测直接加载本文件）的兜底缓存


_PROBE_COLOR = (25, 153, 51, 255)   # 三个分量互不相同：灰度化、通道错位都会露馅
_PROBE_SIZE, _PROBE_TOLERANCE = (8, 8), 3


def _judge_rgba(rgba, color=_PROBE_COLOR):
    """读回字节流 vs 清屏色：容差 ±3（GPU 往返的定点误差），四通道都比。"""
    expected = [int(c) for c in color]
    first = [int(v) for v in rgba[:4]] if rgba is not None and len(rgba) >= 4 else None
    ok = bool(first) and all(abs(first[i] - expected[i]) <= _PROBE_TOLERANCE for i in range(4))
    reason = None if ok else ("GPU 读回与清屏色不符：期望 %s，得到 %s（驱动/后端可能把颜色压成灰度，"
                              "或读回布局错位）" % (expected, first))
    return {"ok": ok, "expected": expected, "first_px": first, "reason": reason}


def _gpu_init(gpu):
    """后台/未初始化时先 init；GUI 下已初始化，抛错忽略。"""
    try:
        gpu.init()
    except Exception:
        pass


def _probe_texture_readback(size=_PROBE_SIZE, color=_PROBE_COLOR):
    """真做一次 GPUOffScreen 清屏 + 读回；没有 GPU/窗口时抛异常（由调用方归类）。"""
    import gpu
    _gpu_init(gpu)
    w, h = int(size[0]), int(size[1])
    off = gpu.types.GPUOffScreen(w, h)
    try:
        with off.bind():
            fb = gpu.state.active_framebuffer_get()
            fb.clear(color=(color[0] / 255.0, color[1] / 255.0, color[2] / 255.0, 1.0), depth=1.0)
            return _texture_rgba(off.texture_color.read(), w, h)
    finally:
        off.free()


def _probe_cadence():
    """``settings.diagnostics.readback_probe``：``once`` 复用本次进程的结论，``always`` 每次重探。"""
    from dsh_blender_runtime.kernel import facts as _facts

    return "always" if _facts.current().diagnostics.get("readback_probe", "once") == "always" else "once"


def _readback_probe(force=False):
    """本进程读回是否可信；``once`` 时结论挂在 K 上，注入重建后不必重探。"""
    k = _kernel()
    cache = _KIT.state(k, "view_readback", lambda: _PROBE_CACHE) if k is not None else _PROBE_CACHE
    force = bool(force) or _probe_cadence() == "always"
    if not force and isinstance(cache.get("result"), dict):
        return cache["result"]
    try:
        rgba = _probe_texture_readback(_PROBE_SIZE, _PROBE_COLOR)
        result = _judge_rgba(rgba, _PROBE_COLOR)
    except Exception as e:
        result = {"ok": False, "expected": [int(c) for c in _PROBE_COLOR], "first_px": None,
                  "reason": "GPU 读回探针失败：%s: %s" % (type(e).__name__, e)}
    cache["result"] = result
    return result


def _fallback_note(s, readback=None):
    """说清是哪条路降级的（读回判据 vs 视口异常），以及 render 路不复现哪些设置。"""
    flags = (("overlays", s.get("overlays")), ("background=false", s.get("background") is False),
             ("color_management", s.get("color_management")))
    lost = " / ".join([name for name, on in flags if on]) or "视口叠加与背景透明"
    head = ("视口捕获失败 → 已改用同会话 render.opengl 出图（原因见 fallback_from）"
            if readback is None else
            "GPU 离屏读回不可信（期望 %s，得到 %s）→ 已改用同会话 render.opengl 出图"
            % (readback.get("expected"), readback.get("first_px")))
    return head + "；它不复现 " + lost


def _merge_warning(fallback, diagnostic):
    if not fallback:
        return diagnostic or None
    if isinstance(diagnostic, dict):
        diagnostic = diagnostic.get("why")
    return "；".join([p for p in (fallback, diagnostic) if p])
