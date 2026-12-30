""" Add-on preferences. """

import bpy
import ntpath
import os
import posixpath
import re
from bpy.props import BoolProperty, FloatVectorProperty, IntProperty

from ..compat import ADDON_MODULE
from ..gateway_schema import GATEWAY_DEFAULT_PORT


DEFAULT_ASSET_LIBRARY_NAME = "DSH Assets"


def _failure(error, hint, stage="preferences", **extra):
    out = {"ok": False, "error": error, "stage": stage, "hint": hint}
    out.update(extra)
    return out


def _is_absolute_path(path):
    text = str(path or "")
    if not text:
        return False
    return bool(
        os.path.isabs(text)
        or ntpath.isabs(text)
        or posixpath.isabs(text)
        or re.match(r"^[A-Za-z]:", text)
    )


def _validate_subfolder(raw):
    text = "" if raw is None else str(raw)
    if text == "":
        return True, [], ""
    if "\x00" in text:
        return False, [], "nul byte"
    if (
        text.startswith(("/", "\\"))
        or os.path.isabs(text)
        or ntpath.isabs(text)
        or posixpath.isabs(text)
        or re.match(r"^[A-Za-z]:", text)
    ):
        return False, [], "absolute path"
    parts = re.split(r"[\\/]", text)
    if any(part in ("", ".", "..") for part in parts):
        return False, [], "directory traversal or empty segment"
    return True, parts, ""


def _is_writable_dir(path):
    try:
        return os.path.isdir(path) and os.access(path, os.W_OK)
    except Exception:
        return False


def _canonical_root(path):
    try:
        return os.path.normcase(os.path.realpath(os.path.abspath(str(path)))).rstrip("\\/")
    except Exception:
        return os.path.normcase(os.path.abspath(str(path))).rstrip("\\/")


def _same_root(left, right):
    if not left or not right:
        return False
    return _canonical_root(left) == _canonical_root(right)


def _is_within_root(root, path):
    try:
        root_norm = os.path.normcase(os.path.realpath(str(root))).rstrip(os.sep)
        path_norm = os.path.normcase(os.path.realpath(str(path))).rstrip(os.sep)
        return path_norm == root_norm or path_norm.startswith(root_norm + os.sep)
    except Exception:
        return False


def _current_assets_root():
    try:
        from dsh_blender_runtime.kernel import facts
        current = facts.current()
        return str(getattr(current, "assets_root", "") or "")
    except Exception:
        return ""


def _get_preferences(context, preferences=None):
    if preferences is not None:
        return preferences
    if context is None:
        context = bpy.context
    try:
        addon = context.preferences.addons.get(ADDON_MODULE)
        if addon is not None and getattr(addon, "preferences", None) is not None:
            return addon.preferences
    except Exception:
        pass
    try:
        from .. import config
        return config.get_dshbb_addon_preferences(context)
    except Exception:
        return None


def _get_asset_libraries(context):
    if context is None:
        context = bpy.context
    try:
        return list(context.preferences.filepaths.asset_libraries or [])
    except Exception:
        return []


def _check_path_conflicts(root, parts):
    """Reject an existing non-directory along the relative subfolder path."""
    current = root
    for part in parts:
        current = os.path.join(current, part)
        if os.path.exists(current) and not os.path.isdir(current):
            return current
    return None


def _ensure_directory(path, created):
    """Create path and missing parents with os.mkdir, recording every new dir."""
    target = os.path.abspath(path)
    missing = []
    current = target
    while current and not os.path.exists(current):
        missing.append(current)
        parent = os.path.dirname(current)
        if parent == current:
            break
        current = parent
    if os.path.exists(target) and not os.path.isdir(target):
        raise NotADirectoryError(target)
    for directory in reversed(missing):
        os.mkdir(directory)
        created.append(directory)


def _cleanup_created(created):
    for directory in reversed(list(created)):
        try:
            os.rmdir(directory)
        except Exception:
            pass


def _on_gateway_port_update(preferences, _context=None):
    from .. import config

    config.on_gateway_port_property_update(preferences)


def _on_bound_host_update(preferences, _context=None):
    from .. import config

    config.on_bound_host_property_update(preferences)


def _get_resolved_library_path(preferences):
    try:
        target = resolve_asset_save_target(
            bpy.context, ensure=False, preferences=preferences
        )
        if isinstance(target, dict) and target.get("ok") is not False and "libraryDir" in target:
            return str(target["libraryDir"])
    except Exception:
        pass
    return ""


def _resolve_registered_asset_target(name, root_raw, parts, subfolder, ensure):
    if not root_raw or not _is_absolute_path(root_raw):
        return _failure(
            "asset_library_readonly",
            "Registered asset library '%s' has no usable directory; repair it in Blender "
            "Preferences > File Paths > Asset Libraries or register a writable library" % name,
            library=name,
            path=root_raw,
        )
    root = os.path.abspath(root_raw)
    target_dir = os.path.join(root, *parts) if parts else root
    source = "user"
    assets_root = _current_assets_root()
    if assets_root and _is_within_root(assets_root, root):
        source = "dsh"
    if not os.path.isdir(root) or not _is_writable_dir(root):
        return _failure(
            "asset_library_readonly",
            "Registered asset library '%s' is read-only or unavailable at %s; choose a writable "
            "library or fix its permissions" % (name, root),
            library=name,
            path=root,
        )
    if parts:
        conflict = _check_path_conflicts(root, parts)
        if conflict is not None:
            return _failure(
                "asset_library_unavailable",
                "Asset subfolder path is blocked by a file at %s; choose another subfolder" % conflict,
                library=name,
                path=target_dir,
            )
        if os.path.exists(target_dir):
            if not os.path.isdir(target_dir) or not _is_writable_dir(target_dir):
                return _failure(
                    "asset_library_readonly",
                    "Asset target directory %s is not a writable directory" % target_dir,
                    library=name,
                    path=target_dir,
                )
        elif ensure:
            created = []
            try:
                _ensure_directory(target_dir, created)
            except Exception as exc:
                _cleanup_created(created)
                return _failure(
                    "asset_library_unavailable",
                    "Cannot create asset subfolder %s: %s" % (target_dir, exc),
                    library=name,
                    path=target_dir,
                )
            if not _is_writable_dir(target_dir):
                _cleanup_created(created)
                return _failure(
                    "asset_library_readonly",
                    "Created asset subfolder %s is not writable" % target_dir,
                    library=name,
                    path=target_dir,
                )
    return {
        "libraryName": name,
        "libraryRoot": root,
        "subfolder": subfolder,
        "libraryDir": target_dir,
        "source": source,
    }


def _prepare_default_target(name, root, target_dir, parts, ensure, created):
    root_exists = os.path.exists(root)
    if root_exists:
        if not os.path.isdir(root):
            return _failure(
                "asset_library_unavailable",
                "Default asset library root %s is not a directory; fix the profile home or "
                "assets.root" % root,
                library=name,
                path=root,
            )
        if not _is_writable_dir(root):
            return _failure(
                "asset_library_readonly",
                "Default asset library root %s is not writable; fix its permissions" % root,
                library=name,
                path=root,
            )
    try:
        if ensure and not root_exists:
            _ensure_directory(root, created)
            if not _is_writable_dir(root):
                _cleanup_created(created)
                return _failure(
                    "asset_library_readonly",
                    "Created default asset library root %s is not writable" % root,
                    library=name,
                    path=root,
                )
        if parts:
            conflict = _check_path_conflicts(root, parts)
            if conflict is not None:
                _cleanup_created(created)
                return _failure(
                    "asset_library_unavailable",
                    "Asset subfolder path is blocked by a file at %s; choose another subfolder" % conflict,
                    library=name,
                    path=target_dir,
                )
            if os.path.exists(target_dir):
                if not os.path.isdir(target_dir) or not _is_writable_dir(target_dir):
                    return _failure(
                        "asset_library_readonly",
                        "Asset target directory %s is not a writable directory" % target_dir,
                        library=name,
                        path=target_dir,
                    )
            elif ensure:
                try:
                    _ensure_directory(target_dir, created)
                except Exception as exc:
                    _cleanup_created(created)
                    return _failure(
                        "asset_library_unavailable",
                        "Cannot create asset subfolder %s: %s" % (target_dir, exc),
                        library=name,
                        path=target_dir,
                    )
                if not _is_writable_dir(target_dir):
                    _cleanup_created(created)
                    return _failure(
                        "asset_library_readonly",
                        "Created asset subfolder %s is not writable" % target_dir,
                        library=name,
                        path=target_dir,
                    )
    except Exception as exc:
        _cleanup_created(created)
        return _failure(
            "asset_library_unavailable",
            "Cannot prepare default asset library %s: %s" % (root, exc),
            library=name,
            path=root,
        )
    return None


def _resolve_default_asset_target(name, parts, subfolder, ensure):
    assets_root = _current_assets_root()
    if not assets_root:
        return _failure(
            "asset_library_unavailable",
            "Host did not provide assets.root (current profile private home); reconnect DSH so "
            "settings.assets.root is applied before saving",
            library=name,
        )
    if not _is_absolute_path(assets_root):
        return _failure(
            "asset_library_unavailable",
            "Host assets.root must be an absolute path: %s" % assets_root,
            library=name,
            path=assets_root,
        )
    root = os.path.abspath(assets_root)
    target_dir = os.path.join(root, *parts) if parts else root
    created = []
    failed = _prepare_default_target(name, root, target_dir, parts, ensure, created)
    if failed is not None:
        return failed
    if ensure:
        try:
            bpy.ops.preferences.asset_library_add(directory=root)
        except Exception as exc:
            _cleanup_created(created)
            return _failure(
                "asset_library_unavailable",
                "Cannot register default asset library '%s' at %s: %s" % (name, root, exc),
                library=name,
                path=root,
            )
    return {
        "libraryName": name,
        "libraryRoot": root,
        "subfolder": subfolder,
        "libraryDir": target_dir,
        "source": "dsh",
    }


def resolve_asset_save_target(context, ensure=False, preferences=None):
    """Single resolver for the addon asset save target."""
    if context is None:
        context = bpy.context
    prefs = _get_preferences(context, preferences)
    name = str(getattr(prefs, "asset_library_name", DEFAULT_ASSET_LIBRARY_NAME) or DEFAULT_ASSET_LIBRARY_NAME)
    raw_subfolder = getattr(prefs, "asset_subfolder", "")
    subfolder = "" if raw_subfolder is None else str(raw_subfolder)
    valid, parts, reason = _validate_subfolder(subfolder)
    if not valid:
        return _failure(
            "asset_library_unavailable",
            "asset_subfolder must be a relative path without '..' or absolute components (%s); "
            "fix Preferences > Add-ons > DSH > Asset Library" % reason,
            path=subfolder,
        )
    libraries = _get_asset_libraries(context)
    registered = None
    for library in libraries:
        if str(getattr(library, "name", "")) == name:
            registered = library
            break
    assets_root = _current_assets_root()
    if (
        registered is None
        and name == DEFAULT_ASSET_LIBRARY_NAME
        and assets_root
        and _is_absolute_path(assets_root)
    ):
        for library in libraries:
            library_path = str(getattr(library, "path", "") or "")
            if _is_absolute_path(library_path) and _same_root(library_path, assets_root):
                registered = library
                break
    if registered is not None:
        registered_name = str(getattr(registered, "name", "") or "") or name
        return _resolve_registered_asset_target(
            registered_name, str(getattr(registered, "path", "") or ""), parts, subfolder, ensure
        )
    if name != DEFAULT_ASSET_LIBRARY_NAME:
        return _failure(
            "asset_library_unavailable",
            "Asset library '%s' is not registered in Blender; register it in Preferences > File "
            "Paths > Asset Libraries or use the default '%s'" % (name, DEFAULT_ASSET_LIBRARY_NAME),
            library=name,
        )
    return _resolve_default_asset_target(name, parts, subfolder, ensure)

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
    asset_library_name: bpy.props.StringProperty(
        name="Asset Library Name",
        description="Name of the Blender asset library used by DSH; defaults to DSH Assets",
        default=DEFAULT_ASSET_LIBRARY_NAME,
    )
    asset_subfolder: bpy.props.StringProperty(
        name="Asset Subfolder",
        description="Optional relative subfolder inside the asset library (no absolute path or ..)",
        default="",
    )
    resolved_library_path: bpy.props.StringProperty(
        name="Resolved Asset Library Path",
        description="Read-only preview of the resolved save directory (does not create directories)",
        default="",
        get=lambda self: _get_resolved_library_path(self),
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
        layout.label(text="Asset Library:")
        asset_box = layout.box()
        asset_box.prop(self, "asset_library_name", text="Asset Library Name")
        asset_box.prop(self, "asset_subfolder", text="Subfolder")
        asset_box.label(text="Resolved: " + str(getattr(self, "resolved_library_path", "")))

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

        layout.separator()
        layout.label(text="Persistent API Credentials:", icon='LOCKED')
        cred_box = layout.box()
        cred_box.prop(self, "sketchfab_api_key", text="Sketchfab API Key")
        cred_box.prop(self, "polypizza_api_key", text="Poly Pizza API Key")