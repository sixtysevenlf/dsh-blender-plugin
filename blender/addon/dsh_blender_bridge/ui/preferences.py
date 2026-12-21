""" Add-on preferences. """

import bpy
from bpy.props import BoolProperty, FloatVectorProperty, IntProperty

from ..compat import ADDON_MODULE
from ..gateway_schema import GATEWAY_DEFAULT_PORT


def _on_gateway_port_update(preferences, _context=None):
    from .. import config

    config.on_gateway_port_property_update(preferences)


def _on_bound_host_update(preferences, _context=None):
    from .. import config

    config.on_bound_host_property_update(preferences)


class DSHBB_AddonPreferences(bpy.types.AddonPreferences):
    bl_idname = ADDON_MODULE  # pyright: ignore[reportAssignmentType]

    presence_color: FloatVectorProperty(
        name="Presence Color",
        description="Default color for agent presence frusta when per-agent colors are off",
        subtype="COLOR_GAMMA",
        size=4,
        min=0.0,
        max=1.0,
        default=(0.30, 0.55, 1.0, 1.0),
    )
    presence_color_by_agent: BoolProperty(
        name="Color Each Agent Differently",
        description="Use the Gateway-assigned per-agent colors instead of one presence color",
        default=False,
    )
    presence_show_ids: BoolProperty(
        name="Show Agent Short IDs",
        description="Prefix each frustum label with its session short ID",
        default=True,
    )
    gateway_port: IntProperty(
        name="Manual Gateway Port",
        description="Manual port of the local DSH Gateway WebSocket endpoint; 0 means "
                    "unset (use the selected host or default "
                    f"{GATEWAY_DEFAULT_PORT}). A non-zero value locks the port and "
                    "clears any bound host. DSHBB_GATEWAY_PORT overrides this)",
        default=0,
        min=0,
        max=65535,
        update=_on_gateway_port_update,
    )
    bound_host_id: bpy.props.StringProperty(
        name="Bound Host ID",
        description="Discovered DSH host this Blender instance follows; mutually exclusive "
                    "with a manual Gateway Port",
        default="",
        update=_on_bound_host_update,
    )
    bound_port: IntProperty(
        name="Bound Host Port",
        description="Gateway port saved for the bound DSH host",
        default=0,
        min=0,
        max=65535,
    )
    auto_follow: BoolProperty(
        name="Auto Follow Bound Host Port",
        description="When enabled, follow a bound host's new port from the shared registry "
                    "automatically instead of asking first; default is off",
        default=False,
    )
    shared_home: bpy.props.StringProperty(
        name="Shared Home",
        description="Optional shared root holding runtime/host-*.json; DSH_BLENDER_SHARED_HOME "
                    "overrides this value",
        default="",
        subtype="DIR_PATH",
    )
    hyper3d_api_key: bpy.props.StringProperty(
        name="Hyper3D API Key",
        subtype="PASSWORD",
        description="Persistent Hyper3D API Key",
        default=""
    )
    meshy_api_key: bpy.props.StringProperty(
        name="Meshy API Key",
        subtype="PASSWORD",
        description="Persistent Meshy API Key",
        default=""
    )
    sketchfab_api_key: bpy.props.StringProperty(
        name="Sketchfab API Key",
        subtype="PASSWORD",
        description="Persistent Sketchfab API Key",
        default=""
    )
    polypizza_api_key: bpy.props.StringProperty(
        name="Poly Pizza API Key",
        subtype="PASSWORD",
        description="Persistent Poly Pizza API Key",
        default=""
    )
    hunyuan3d_secret_id: bpy.props.StringProperty(
        name="Hunyuan3D SecretId",
        description="Persistent Hunyuan3D SecretId",
        default=""
    )
    hunyuan3d_secret_key: bpy.props.StringProperty(
        name="Hunyuan3D SecretKey",
        subtype="PASSWORD",
        description="Persistent Hunyuan3D SecretKey",
        default=""
    )
    hunyuan3d_api_url: bpy.props.StringProperty(
        name="Hunyuan3D API URL",
        description="Persistent Hunyuan3D API URL",
        default=""
    )

    def draw(self, context):
        layout = self.layout

        # Connection section
        layout.label(text="DSH Gateway:", icon='URL')
        connection_box = layout.box()
        connection_box.prop(self, "gateway_port", text="Manual Gateway Port (0 = unset)")
        if getattr(self, "bound_host_id", ""):
            connection_box.label(
                text="Bound host: %s : %d"
                % (str(self.bound_host_id), int(getattr(self, "bound_port", 0) or 0)),
                icon='LINKED',
            )
        else:
            connection_box.label(text="No bound host (manual port / default)", icon='UNLINKED')
        connection_box.prop(self, "auto_follow", text="Auto follow bound host port")
        connection_box.prop(self, "shared_home", text="Shared Home (optional)")

        layout.separator()
        layout.label(text="Agent Presence:", icon='CAMERA_DATA')
        presence_box = layout.box()
        presence_box.prop(self, "presence_color", text="Presence Color")
        presence_box.prop(self, "presence_color_by_agent", text="Color Each Agent Differently")
        presence_box.prop(self, "presence_show_ids", text="Show Agent Short IDs")

        layout.separator()
        layout.label(text="Virtual Display (virtual-gui):", icon='DISPLAY')
        display_box = layout.box()
        display_box.operator(
            "dshbb.install_virtual_display_deps",
            text="Install missing prerequisites",
        )
        display_box.label(
            text="同一份计划也由终端 /blender doctor --fix 使用；一键只执行 Gateway 给出的 pkexec 命令",
            icon='INFO',
        )

        layout.separator()
        layout.label(text="3D Generation:", icon='SHADERFX')
        gen_box = layout.box()
        col = gen_box.column()
        col.prop(self, "hyper3d_api_key", text="Hyper3D API Key")
        row = col.row(align=True)
        row.operator("wm.url_open", text="hyper3d.ai keys", icon='URL').url = "https://hyper3d.ai/"
        row.operator("wm.url_open", text="fal.ai keys", icon='URL').url = "https://fal.ai/dashboard/keys"
        col.separator()
        col.prop(self, "hunyuan3d_secret_id", text="Hunyuan3D SecretId")
        col.prop(self, "hunyuan3d_secret_key", text="Hunyuan3D SecretKey")
        col.operator("wm.url_open", text="Tencent Cloud keys", icon='URL').url = \
            "https://console.cloud.tencent.com/cam/capi"
        col.prop(self, "hunyuan3d_api_url", text="Hunyuan3D API URL")
        col.separator()
        col.prop(self, "meshy_api_key", text="Meshy API Key")
        col.operator("wm.url_open", text="Meshy API keys", icon='URL').url = \
            "https://www.meshy.ai/developers/keys"

        layout.separator()
        layout.label(text="Persistent API Credentials:", icon='LOCKED')
        cred_box = layout.box()
        cred_box.prop(self, "sketchfab_api_key", text="Sketchfab API Key")
        cred_box.prop(self, "polypizza_api_key", text="Poly Pizza API Key")