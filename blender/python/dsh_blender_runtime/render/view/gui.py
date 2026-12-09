"""GUI 视口操作：帧全部/选中、着色方式、打开图像。"""

import bpy


from .matrices import VIEW_VERSION
from .png import _win_path


def _find_view3d(area_index=None):
    """返回 (window, area, region, space_view3d)；找不到 3D 视口时报错说明。"""
    wm = bpy.context.window_manager
    cands = []
    for win in wm.windows:
        scr = win.screen
        if scr is None:
            continue
        for a in scr.areas:
            if a.type == "VIEW_3D":
                cands.append((win, a))
    if not cands:
        raise RuntimeError("没有找到 VIEW_3D 区域：需要在 GUI 模式下打开一个 3D 视口（后台 -b 模式无法用它）")
    win, area = cands[0] if area_index is None else cands[min(max(0, int(area_index)), len(cands) - 1)]
    reg = next((r for r in area.regions if r.type == "WINDOW"), None)
    if reg is None:
        raise RuntimeError("VIEW_3D 区域没有 WINDOW 子区域")
    return win, area, reg, area.spaces.active

def gui_frame(object=None, area=None, all=False):
    """GUI 原语（93-D1）：在真 UI 上下文里框选对象/全场景（blender_py 里 bpy.context.screen 为 None，做不到这件事）。"""
    win, ar, reg, space = _find_view3d(area)
    prev_sel = [o.name for o in bpy.context.selected_objects][:20]
    got = None
    try:
        with bpy.context.temp_override(window=win, screen=win.screen, area=ar, region=reg):
            if object:
                ob = bpy.data.objects.get(str(object))
                if ob is None:
                    return _dump({"ok": False, "error": "对象不存在：%s" % object,
                               "hint": "先在 K 里看 bpy.data.objects 的名字"})
                ob.select_set(True)
                bpy.context.view_layer.objects.active = ob
                bpy.ops.view3d.view_selected(use_all_regions=False)
                got = ob.name
            else:
                bpy.ops.view3d.view_all(center=bool(all))
    except Exception as e:
        import traceback
        return _dump({"ok": False, "error": "%s: %s" % (type(e).__name__, str(e)[:200]),
                   "traceback": traceback.format_exc()[-500:],
                   "hint": "需要 GUI 的 3D 视口；无头 -b 模式没有 UI 上下文（用 view.py 的 capture 代替）"})
    return _dump({"ok": True, "framed": got, "mode": "all" if not object else "selected",
               "area": [ar.x, ar.y, ar.width, ar.height], "prev_selected": prev_sel,
               "note": "只动视口取景；场景数据未改"})


def gui_shading(mode="SOLID", color_type=None, area=None):
    """GUI 原语（93-D1）：切视口着色（WIREFRAME/SOLID/MATERIAL/RENDERED）+ 可选 color_type。"""
    win, ar, reg, space = _find_view3d(area)
    before = {"shading": space.shading.type, "color_type": getattr(space.shading, "color_type", None)}
    modes = ("WIREFRAME", "SOLID", "MATERIAL", "RENDERED")
    m = str(mode).upper()
    if m not in modes:
        return _dump({"ok": False, "error": "未知 shading：%s" % mode, "allowed": list(modes)})
    try:
        space.shading.type = m
        if color_type:
            space.shading.color_type = str(color_type).upper()
    except Exception as e:
        return _dump({"ok": False, "error": "%s: %s" % (type(e).__name__, str(e)[:200])})
    return _dump({"ok": True, "shading": space.shading.type, "color_type": getattr(space.shading, "color_type", None),
               "before": before, "note": "只改视口显示；渲染设置未动"})


def gui_open(path):
    """GUI 原语（93-D1）：在 GUI 里打开 .blend（⚠ 替换当前文件；打开后旧引用全部失效）。"""
    if not path:
        return _dump({"ok": False, "error": "path 必填"})
    wp = _win_path(path)
    try:
        bpy.ops.wm.open_mainfile(filepath=wp)
    except Exception as e:
        return _dump({"ok": False, "error": "%s: %s" % (type(e).__name__, str(e)[:200]), "path": wp})
    return _dump({"ok": True, "opened": wp, "file": bpy.data.filepath, "objects": len(bpy.data.objects),
               "warning": "open_mainfile 会重建 bpy.data：之前抓到的 Object/Collection/材质引用全部作废，重新取一次",
               "note": "这是本会话当前文件；要写盘请显式 bpy.ops.wm.save_as_mainfile(filepath=...)"})


def gui_help():
    return _dump({"version": VIEW_VERSION,
               "ops": {"gui_frame": "object=<名>|省略=全场景（真 UI 上下文 view_selected / view_all）",
                       "gui_shading": "mode=WIREFRAME|SOLID|MATERIAL|RENDERED，color_type 可选",
                       "gui_open": "path=<.blend>（⚠ 替换当前文件，旧引用失效）"},
               "why": "blender_py 的 execute_code 上下文没有 screen/area（实测 bpy.context.screen is None）→ 这三条由插件侧在真 UI 上下文执行",
               "read_only_note": "gui_frame / gui_shading 只动视口显示；gui_open 会换文件，属写操作"})

from dsh_blender_runtime.kernel.result import dumps as _dump  # 3.3: one serializer
