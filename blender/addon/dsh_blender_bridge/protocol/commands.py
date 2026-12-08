""" Single command registry for the Blender add-on.

One table owns every wire command: name, accepted parameter names, the
server attribute that handles it, the feature gate that must be enabled, and
whether the command stays available while AI operations are paused.

Counts are deliberately explicit and stable:

* 25 registered commands - 21 read-only commands the model-facing surface
  can inspect plus 4 internal transport commands.
* 26 wire commands - the same 25 plus the transport-level "ping" liveness
  probe, which is not part of the catalog.

The registry is pure data (no bpy import) so tests and tooling can read it
without Blender. Runtime composition helpers at the bottom import the command
mixins / recorders lazily to keep this module free of import cycles.
"""

from typing import NamedTuple, Optional

# Registered commands = 25. Wire commands = these 25 + ping (26).
REGISTERED_COMMAND_COUNT = 25
WIRE_COMMAND_COUNT = 26

GROUP_ORDER = ("base", "polyhaven", "hyper3d", "sketchfab", "polypizza", "hunyuan")

# Feature gate -> scene property that must be enabled for the command to exist.
GATE_PROPERTIES = {
    "polyhaven": "dshbb_use_polyhaven",
    "hyper3d": "dshbb_use_hyper3d",
    "sketchfab": "dshbb_use_sketchfab",
    "polypizza": "dshbb_use_polypizza",
    "hunyuan": "dshbb_use_hunyuan3d",
}

# Commands that stay available while the user has paused AI operations. Every
# other command starting with "get_" is pause-safe through the prefix rule in
# protocol.is_pause_safe_command(); write commands are never pause-safe.
PAUSE_SAFE_EXTRA = frozenset({
    "ping",
    "describe_node_type",
    "bpy_api_lookup",
    "get_activity_state",
    "get_selection",
    "get_collections",
})


# Every command that declares parameters has one rule per parameter:
# {type, required} plus minimum/maximum/enum where the value is bounded.
# Dispatch validates this generated schema only; it never inspects the handler
# signature, so a declaration change is the single place a parameter changes.
PARAM_SCHEMA = {
    "get_object_info": {
        "name": {"type": "str", "required": True},
    },
    "get_viewport_screenshot": {
        "max_size": {"type": "int", "required": False, "minimum": 1, "maximum": 8192},
        "filepath": {"type": "str", "required": False},
        "format": {"type": "str", "required": False, "enum": ["png", "jpg", "jpeg"]},
        "spec": {"type": ["str", "object"], "required": False},
        "presence": {"type": "any", "required": False},
        "area": {"type": ["int", "str"], "required": False},
    },
    "execute_code": {
        "code": {"type": "str", "required": True},
    },
    "describe_node_type": {
        "bl_idname": {"type": "str", "required": True},
        "property_overrides": {"type": "object", "required": False},
    },
    "bpy_api_lookup": {
        "query": {"type": "str", "required": True},
    },
    "send_selection_to_dsh": {
        "timeout": {"type": "float", "required": False, "minimum": 0.1, "maximum": 600},
    },
    "get_collections": {
        "limit": {"type": "int", "required": False, "minimum": 1, "maximum": 10000},
    },
    "send_collection_to_dsh": {
        "collection": {"type": "str", "required": False},
        "timeout": {"type": "float", "required": False, "minimum": 0.1, "maximum": 600},
    },
    "get_polyhaven_categories": {
        "asset_type": {"type": "str", "required": True,
                       "enum": ["hdris", "textures", "models", "all"]},
    },
    "search_polyhaven_assets": {
        "asset_type": {"type": "str", "required": False,
                       "enum": ["hdris", "textures", "models", "all"]},
        "category": {"type": "str", "required": False},
        "attributes": {"type": "object", "required": False},
        "query": {"type": "str", "required": False},
        "limit": {"type": "int", "required": False, "minimum": 1, "maximum": 50},
        "min_size_m": {"type": "float", "required": False, "minimum": 0},
    },
    "search_sketchfab_models": {
        "query": {"type": "str", "required": True},
        "categories": {"type": "str", "required": False},
        "count": {"type": "int", "required": False, "minimum": 1, "maximum": 100},
        "downloadable": {"type": "bool", "required": False},
    },
    "get_sketchfab_model_preview": {
        "uid": {"type": "str", "required": True},
    },
    "poll_rodin_job_status": {
        "subscription_key": {"type": "str", "required": False},
        "request_id": {"type": "str", "required": False},
    },
    "poll_hunyuan_job_status": {
        "job_id": {"type": "str", "required": True},
    },
    "search_polypizza_models": {
        "query": {"type": "str", "required": False},
        "category": {"type": ["int", "str"], "required": False,
                     "minimum": 0, "maximum": 11},
        "licence": {"type": ["int", "str"], "required": False, "enum": [0, 1]},
        "animated": {"type": "bool", "required": False},
        "limit": {"type": "int", "required": False, "minimum": 1, "maximum": 32},
        "page": {"type": "int", "required": False, "minimum": 0},
    },
}

class CommandSpec(NamedTuple):
    """One wire command. handler is the handler function name invoked as handler(ctx, **params)."""

    name: str
    params: tuple
    handler: str
    gate: Optional[str]  # None for base commands, else a key of GATE_PROPERTIES
    pause_safe: bool
    network: bool = False  # requires Blender's online access / an external API
    d: str = ""
    access: str = "read"
    schema: dict = {}


def _command(name, params=(), gate=None, pause_safe=None, handler=None, network=False,
             d="", access="read"):
    return CommandSpec(
        name=name,
        params=tuple(params),
        handler=handler or name,
        gate=gate,
        pause_safe=(name in PAUSE_SAFE_EXTRA) if pause_safe is None else bool(pause_safe),
        network=network,
        d=d,
        access=access,
        schema=dict(PARAM_SCHEMA.get(name) or {}),
    )


# The 25 registered commands, in protocol order (18 base + 7 gated).
REGISTERED_COMMANDS = (
    # -- base: always registered -------------------------------------------
    _command("get_scene_info"),
    _command("get_world_state_snapshot"),
    _command("get_addon_info"),
    _command("get_object_info", ("name",)),
    _command("get_viewport_screenshot",
             ("max_size", "filepath", "format", "spec", "presence", "area")),
    _command("execute_code", ("code",)),
    _command("describe_node_type", ("bl_idname", "property_overrides")),
    _command("bpy_api_lookup", ("query",)),
    _command("get_activity_state"),
    _command("get_selection"),
    _command("send_selection_to_dsh", ("timeout",)),
    _command("get_collections", ("limit",)),
    _command("send_collection_to_dsh", ("collection", "timeout")),
    _command("get_polyhaven_status"),
    _command("get_hyper3d_status"),
    _command("get_sketchfab_status"),
    _command("get_polypizza_status"),
    _command("get_hunyuan3d_status"),
    # -- polyhaven gate ----------------------------------------------------
    _command("get_polyhaven_categories", ("asset_type",), gate="polyhaven",
             network=True),
    _command("search_polyhaven_assets",
             ("asset_type", "category", "attributes", "query", "limit", "min_size_m"),
             gate="polyhaven", network=True),
    # -- hyper3d gate ------------------------------------------------------
    _command("poll_rodin_job_status", ("subscription_key", "request_id"),
             gate="hyper3d", network=True),
    # -- sketchfab gate ----------------------------------------------------
    _command("search_sketchfab_models", ("query", "categories", "count", "downloadable"),
             gate="sketchfab", network=True),
    _command("get_sketchfab_model_preview", ("uid",), gate="sketchfab", network=True),
    # -- polypizza gate ----------------------------------------------------
    _command("search_polypizza_models",
             ("query", "category", "licence", "animated", "limit", "page"), gate="polypizza",
             network=True),
    # -- hunyuan gate ------------------------------------------------------
    _command("poll_hunyuan_job_status", ("job_id",), gate="hunyuan", network=True),
)

# Model-facing metadata. Kept next to the single command table so the generated
# TypeScript catalog is a projection of this declaration, not a second table.
COMMAND_CATALOG_METADATA = {
    "get_scene_info": ("场景概览（无参）", "read"),
    "get_world_state_snapshot": ("世界状态快照：对象/选中/帧", "read"),
    "get_addon_info": ("addon 版本与协议号", "read"),
    "get_object_info": ("单对象详情（参数 name）", "read"),
    "get_viewport_screenshot": ("视口离屏截图（blender_see 的内部传输）", "internal"),
    "execute_code": ("执行任意 Python（blender_py 的内部传输，预置 K/bpy/math/mathutils）", "internal"),
    "describe_node_type": ("查节点类型的全部 socket/属性（bl_idname, property_overrides）—— 建着色器/几何节点前先查，别猜 socket 顺序", "read"),
    "bpy_api_lookup": ("查 bpy API 参考（query，如 \"bpy.ops.mesh.primitive_cube_add\"）", "read"),
    "get_activity_state": ("统一活动状态 human/agent/idle/both + 原生选中摘要（无参；查询自身不算 agent）", "read"),
    "get_selection": ("当前 Blender 原生选中（名字/类型/活动对象/模式/场景；无参）", "read"),
    "send_selection_to_dsh": ("把当前选中 POST 给 DSH 后端（N 面板按钮的同一实现；host 内部动作）", "internal"),
    "get_collections": ("列场景集合：名字 / 对象数 / 其中选中数（limit 可选；大装配体先选集合）", "read"),
    "send_collection_to_dsh": ("把整个集合 POST 给 DSH（host 内部动作；collection 可选，缺省用 N 面板下拉的 dshbb_collection_target）", "internal"),
    "get_polyhaven_status": ("PolyHaven 集成状态", "read"),
    "get_hyper3d_status": ("Hyper3D Rodin 集成状态", "read"),
    "get_sketchfab_status": ("Sketchfab 集成状态", "read"),
    "get_polypizza_status": ("Poly Pizza 集成状态", "read"),
    "get_hunyuan3d_status": ("Hunyuan3D 集成状态", "read"),
    "get_polyhaven_categories": ("PolyHaven 分类（参数 asset_type: hdris/textures/models）", "read"),
    "search_polyhaven_assets": ("PolyHaven 搜索（asset_type, categories）", "read"),
    "poll_rodin_job_status": ("Rodin 任务轮询", "read"),
    "search_sketchfab_models": ("Sketchfab 搜索（query, categories, count）", "read"),
    "get_sketchfab_model_preview": ("Sketchfab 模型预览图", "read"),
    "search_polypizza_models": ("Poly Pizza 搜索（query）", "read"),
    "poll_hunyuan_job_status": ("Hunyuan3D 任务轮询", "read"),
}

# Transport liveness probe, not a catalog command, but part of the wire surface.
PING_COMMAND = _command("ping", (), pause_safe=True, handler="ping_response", d="liveness probe", access="internal")

WIRE_COMMANDS = REGISTERED_COMMANDS + (PING_COMMAND,)

COMMAND_SPECS = {spec.name: spec for spec in REGISTERED_COMMANDS}
WIRE_SPECS = {spec.name: spec for spec in WIRE_COMMANDS}

COMMAND_NAMES = tuple(spec.name for spec in REGISTERED_COMMANDS)
COMMAND_GROUPS = tuple(
    (
        group,
        tuple(spec.name for spec in REGISTERED_COMMANDS
              if (spec.gate is None if group == "base" else spec.gate == group)),
    )
    for group in GROUP_ORDER
)
GATED_COMMAND_GROUPS = frozenset(GROUP_ORDER[1:])
PAUSE_SAFE_COMMANDS = frozenset(
    spec.name for spec in WIRE_COMMANDS if spec.pause_safe
)

if len(REGISTERED_COMMANDS) != REGISTERED_COMMAND_COUNT:
    raise RuntimeError(
        "command_registry: expected %d registered commands, got %d"
        % (REGISTERED_COMMAND_COUNT, len(REGISTERED_COMMANDS))
    )
if len(WIRE_COMMANDS) != WIRE_COMMAND_COUNT:
    raise RuntimeError(
        "command_registry: expected %d wire commands, got %d"
        % (WIRE_COMMAND_COUNT, len(WIRE_COMMANDS))
    )


def wire_spec_rows():
    """Wire-level spec rows for the model-facing inspect help surface.

    Pure data, no bpy: the Gateway merges these with the host catalog so
    blender_inspect can list name / args / gate / pause_safe per command
    without a second hardcoded table.
    """
    return [
        {
            "name": spec.name,
            "params": list(spec.params),
            "gate": spec.gate,
            "pause_safe": spec.pause_safe,
            "network": spec.network,
        }
        for spec in WIRE_COMMANDS
    ]


def command_spec(name):
    """Return the CommandSpec for a wire command, or None."""
    return WIRE_SPECS.get(name)


def gate_property(spec):
    """Scene property that gates a command (None for base commands)."""
    return GATE_PROPERTIES.get(spec.gate) if spec and spec.gate else None


def command_requires_network(name):
    """True when a wire command calls an external API and needs online access."""
    spec = WIRE_SPECS.get(name)
    return bool(spec and spec.network)


# ---------------------------------------------------------------------------
# Runtime composition (delayed imports: keep this module import-cycle free)
# ---------------------------------------------------------------------------

def start_runtime_handlers():
    """Install the local activity handlers (main thread)."""
    from ..recorders.activity import register_activity_handlers

    register_activity_handlers()


def stop_runtime_handlers():
    """Remove the runtime handlers installed by start_runtime_handlers()."""
    from ..recorders.activity import unregister_activity_handlers

    unregister_activity_handlers()


def tick_activity():
    """Advance the activity tracker from the main-thread timer."""
    from ..recorders.activity import get_activity_tracker

    get_activity_tracker().tick()


def drain_human_edits():
    """Return the human edit records collected since the last drain."""
    from ..recorders.activity import get_activity_tracker

    return get_activity_tracker().drain_human_edits()


def restore_human_edits(edits):
    """Re-queue drained human edit records whose Gateway send failed."""
    from ..recorders.activity import get_activity_tracker

    get_activity_tracker().restore_human_edits(edits)


def begin_agent_command():
    """Context manager marking the current dispatch as agent-originated."""
    from ..recorders.user_edit import get_edit_recorder

    return get_edit_recorder().agent_command()


def end_agent_command():
    """Record that the agent just acted and resync the human baseline."""
    from ..recorders.activity import get_activity_tracker

    tracker = get_activity_tracker()
    tracker.note_agent_end()
    tracker._resync()
