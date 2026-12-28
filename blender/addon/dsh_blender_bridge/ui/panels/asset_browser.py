"""Asset Browser tool sidebar: read-only DSH Assets selection sender (thin adapter)."""

import traceback

import bpy

from ...commands import selection as selection_commands
from ...ui.lists import log_panel_error

_MAX_SEND = 20
_MAX_DETAIL_ROWS = 5


def _safe_get(asset, name, default=None):
    try:
        return getattr(asset, name, default)
    except Exception:
        return default


def _display_path(asset):
    try:
        path = selection_commands._rep_path(asset)
    except Exception:
        path = ""
    if path:
        return str(path)
    for attr in ("full_path", "full_library_path"):
        value = _safe_get(asset, attr, "")
        if isinstance(value, str) and value.strip():
            return value
    return ""


def _source_label(asset, path):
    try:
        assets_root = selection_commands._current_assets_root()
        if assets_root and path and selection_commands._is_within_root(assets_root, path):
            return "DSH 托管库"
        if _safe_get(asset, "local_id", None) is not None:
            return "当前文件"
        if selection_commands._is_essentials_rep(asset, path):
            return "Essentials 内置库"
        if path:
            return "用户库"
    except Exception:
        pass
    return "未下载/在线"


class DSHBB_PT_AssetBrowser(bpy.types.Panel):
    bl_label = "DSH Assets"
    bl_idname = "DSHBB_PT_AssetBrowser"
    bl_space_type = "FILE_BROWSER"
    bl_region_type = "TOOL_PROPS"
    bl_category = "DSH"

    def draw(self, context):
        try:
            self._draw_impl(context)
        except Exception as exc:
            try:
                log_panel_error(traceback.format_exc())
            except Exception:
                pass
            try:
                self.layout.label(text="面板绘制异常：" + str(exc)[:120], icon="ERROR")
            except Exception:
                pass

    def _draw_impl(self, context):
        layout = self.layout
        selected = list(context.selected_assets or [])
        count = len(selected)
        if count == 0:
            layout.label(text="未选中资产（0 个）", icon="INFO")
        else:
            layout.label(text="已选 %d 个资产" % count)
        if count > _MAX_SEND:
            layout.label(
                text="最多 20 个资产（当前选中 %d 个），请减少选择后再发送；不会截断发送"
                % count,
                icon="ERROR",
            )
        if count > 1:
            names = [
                str(_safe_get(asset, "name", "") or "")
                for asset in selected[:5]
                if str(_safe_get(asset, "name", "") or "")
            ]
            if names:
                layout.label(text="前几个：" + "、".join(names))

        for asset in selected[:_MAX_DETAIL_ROWS]:
            name = str(_safe_get(asset, "name", "") or "")
            id_type = str(_safe_get(asset, "id_type", "") or "")
            path = _display_path(asset)
            label = _source_label(asset, path)
            shown_path = path if path else "(当前文件)"
            layout.label(text="%s · %s · %s · %s" % (name, id_type, label, shown_path))
        if count > _MAX_DETAIL_ROWS:
            layout.label(text="… 以及其余 %d 个资产" % (count - _MAX_DETAIL_ROWS))

        row = layout.row()
        row.enabled = 1 <= count <= _MAX_SEND
        row.operator("dshbb.send_asset_to_dsh", text="发送资产到 DSH")
