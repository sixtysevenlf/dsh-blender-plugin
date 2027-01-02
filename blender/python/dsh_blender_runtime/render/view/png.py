"""PNG 编码、像素缓冲解包与输出路径（无 GPU 依赖）。"""

import struct
import sys as _sys_kit
import zlib


def _kernel():
    return _sys_kit.modules.get("dsh_rt_kernel")

def write_png(path, w, h, rgba, flip=True, *, digest=None):
    """rgba: 顶层→底层顺序的 RGBA8 字节流（len = w*h*4）。

    直接写 PNG（不经过 bpy.data.images）的原因：GPU 帧缓冲读回来的是**已经 sRGB 编码**的 8bit 值，
    走 image.pixels（线性语义）再保存会被二次 gamma 编码。直写字节 = 所见即所得，且省掉一次色彩空间猜测。
    """
    raw = bytearray()
    stride = w * 4
    rng = range(h - 1, -1, -1) if flip else range(h)
    for y in rng:
        raw.append(0)  # filter type 0
        raw += rgba[y * stride:(y + 1) * stride]

    def _chunk(t, body):
        return struct.pack(">I", len(body)) + t + body + struct.pack(">I", zlib.crc32(t + body) & 0xFFFFFFFF)

    png = (b"\x89PNG\r\n\x1a\n"
           + _chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
           + _chunk(b"IDAT", zlib.compress(bytes(raw), 6))
           + _chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(png)
    if digest is not None:
        digest.update(png)
    return len(png)


def _flatten_ints(source):
    """Depth-agnostic flatten of Buffer.to_list() into a flat int list."""
    flat = []
    stack = [source]
    while stack:
        item = stack.pop()
        if isinstance(item, (list, tuple)):
            stack.extend(reversed(item))
        else:
            flat.append(int(item))
    return flat


def _texture_rgba(buf, width, height):
    """GPU 纹理读回 → 顶→底 RGBA8 字节流。

    Blender 4.2/4.5 的 GPUTexture.read() 返回多维 Buffer，底层内存是通道平面 /
    列主序（实测 shape (h, w, 4) 但 strides 反转）；bytes(memoryview(buf)) 直接
    拷底层内存会得到通道错位的灰点阵。5.2 的 Buffer 是 C 连续的，同一段代码反而
    是对的 —— 所以先走"连续内存直拷"快路径（5.2 不额外付 to_list 的时间），
    非连续时才用与布局无关的 to_list() 铺平。
    """
    expected = int(width) * int(height) * 4
    expected_shape = (int(height), int(width), 4)
    try:
        view = memoryview(buf)
    except TypeError:
        view = None
    shape = getattr(view, "shape", None)
    # C 连续还不够：布局若从 (h, w, 4) 变成别的形状，直拷同样会错位。
    shape_ok = shape is None or len(shape) == 1 or tuple(shape) == expected_shape
    if view is not None and view.c_contiguous and shape_ok:
        raw = bytes(view)
        if len(raw) == expected:
            return raw
    to_list = getattr(buf, "to_list", None)
    if callable(to_list):
        try:
            flat = _flatten_ints(to_list())
            if len(flat) == expected:
                return bytes(flat)
        except Exception:
            pass
    got = len(view) if view is not None else -1
    raise RuntimeError(
        "GPU 读回尺寸/布局不符：期望 %d 字节，得到 %d 字节（contiguous=%r）"
        % (expected, got, None if view is None else bool(view.c_contiguous))
    )


def _win_path(p):
    """把 WSL 路径换成 Blender（Windows）能用的形态：优先用内核里的 K.paths.win_path。"""
    K = _kernel()
    try:
        if K is not None:
            return K.paths.win_path(str(p))
    except Exception:
        pass
    return str(p)
