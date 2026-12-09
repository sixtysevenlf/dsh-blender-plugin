"""Dispatch-level integration tests for the split add-on package.

Uses a bpy stub and calls the server's command executor directly. This checks
the 25-name dispatch table, pause gate, validation and failure envelopes
without a Gateway connection.
"""

from __future__ import annotations

import importlib
import json
from types import SimpleNamespace

import bpy_stub

bpy = bpy_stub.install()

server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")
protocol = importlib.import_module("blender.addon.dsh_blender_bridge.protocol")
commands = importlib.import_module("blender.addon.dsh_blender_bridge.generated.commands")
command_table = importlib.import_module("blender.addon.dsh_blender_bridge.commands.registry").command_table
context_module = importlib.import_module("blender.addon.dsh_blender_bridge.commands.context")
dispatch_module = importlib.import_module("blender.addon.dsh_blender_bridge.dispatch")

BASE_COMMANDS = [
    "get_scene_info", "get_world_state_snapshot", "get_addon_info", "get_object_info",
    "get_viewport_screenshot", "execute_code", "describe_node_type", "bpy_api_lookup",
    "get_activity_state", "get_selection", "send_selection_to_dsh",
    "get_collections", "send_collection_to_dsh",
    "get_polyhaven_status", "get_hyper3d_status", "get_sketchfab_status", "get_polypizza_status",
    "get_hunyuan3d_status",
]
GATED_COMMANDS = [
    "get_polyhaven_categories", "search_polyhaven_assets",
    "poll_rodin_job_status",
    "search_sketchfab_models", "get_sketchfab_model_preview",
    "search_polypizza_models",
    "poll_hunyuan_job_status",
]
ALL_COMMANDS = BASE_COMMANDS + GATED_COMMANDS
GATES = ("dshbb_use_polyhaven", "dshbb_use_hyper3d", "dshbb_use_sketchfab",
         "dshbb_use_polypizza", "dshbb_use_hunyuan3d")


SAMPLE_PARAMS = {
    "get_object_info": {"name": "Cube"},
    "execute_code": {"code": "1 + 1"},
    "describe_node_type": {"bl_idname": "ShaderNodeTexSky"},
    "bpy_api_lookup": {"query": "bpy.types.Object"},
    "get_polyhaven_categories": {"asset_type": "models"},
    "search_polyhaven_assets": {"asset_type": "models"},
    "search_sketchfab_models": {"query": "chair"},
    "get_sketchfab_model_preview": {"uid": "uid-1"},
    "search_polypizza_models": {"query": "chair"},
    "poll_rodin_job_status": {"subscription_key": "sub-1"},
    "poll_hunyuan_job_status": {"job_id": "job-1"},
}


def _params_for(name):
    return dict(SAMPLE_PARAMS.get(name, {}))


def _server(monkeypatch):
    server = server_module.DSHBlenderBridgeServer()

    def handler(name):
        def call(_ctx, **kwargs):
            return {"handled": name, "kwargs": kwargs}

        return call

    def resolve(_ctx, name):
        spec = commands.WIRE_SPECS.get(name)
        gate = commands.gate_property(spec)
        if gate and not getattr(bpy.context.scene, gate, False):
            return None
        if name == "ping":
            return lambda _ctx, **_kwargs: {"pong": True}
        return handler(name)

    monkeypatch.setattr(dispatch_module, "resolve_handler", resolve)
    return server


def test_real_get_addon_info_contract():
    server = server_module.DSHBlenderBridgeServer()
    info = command_table()["get_addon_info"](context_module.CommandContext())
    assert info["name"] == "DSH Blender Bridge"
    assert info["addon_version"] == [2, 1, 1]
    assert info["protocol_version"] == 13
    assert info["blender_version"] == "4.2.10"
    assert info["capabilities"] == sorted(commands.COMMAND_NAMES)
    assert len(info["capabilities"]) == 25


def test_real_get_addon_info_dispatches_without_replacing_resolve_handler():
    server = server_module.DSHBlenderBridgeServer()
    response = server.execute_command({"type": "get_addon_info", "params": {}})
    assert response["status"] == "success", response
    assert response["result"]["protocol_version"] == 13
    assert len(response["result"]["capabilities"]) == 25


def test_all_25_contract_commands_dispatch(monkeypatch):
    server = _server(monkeypatch)
    for name in GATES:
        setattr(bpy.context.scene, name, True)
    for name in ALL_COMMANDS:
        response = server.execute_command({"type": name, "params": _params_for(name)})
        assert response["status"] == "success", (name, response)
        assert response["result"]["handled"] == name
    assert len(ALL_COMMANDS) == len(commands.COMMAND_NAMES) == 25


def test_unknown_command_and_handler_exception_shapes(monkeypatch):
    server = _server(monkeypatch)
    unknown = server.execute_command({"type": "definitely_not_a_command", "params": {}})
    assert unknown["status"] == "error"
    assert unknown["ok"] is False
    assert unknown["code"] == "unknown_command"
    assert unknown["message"].startswith("Unknown command type:")

    def boom(_ctx, **_kwargs):
        raise RuntimeError("handler boom")

    monkeypatch.setattr(dispatch_module, "resolve_handler", lambda _ctx, _name: boom)
    failed = server.execute_command({"type": "execute_code", "params": {"code": "1"}})
    assert failed["status"] == "error"
    assert failed["code"] == "internal_error"
    assert failed["message"] == "handler boom"


def test_pause_gate_blocks_writes_but_allows_reads_and_ping(monkeypatch):
    server = _server(monkeypatch)
    bpy.context.scene.dshbb_ai_paused = True
    try:
        blocked = server.execute_command({"type": "execute_code", "params": {"code": "1"}})
        assert blocked["status"] == "error"
        assert blocked["code"] == "human_paused"
        assert "继续 AI 操作" in blocked["message"]
        assert server.execute_command({"type": "ping", "params": {}})["status"] == "success"
        assert server.execute_command({"type": "get_scene_info", "params": {}})["status"] == "success"
        assert server.execute_command({"type": "send_selection_to_dsh", "params": {}})["code"] == "human_paused"
    finally:
        bpy.context.scene.dshbb_ai_paused = False


def test_gateway_message_framing_and_dispatch(monkeypatch):
    server = _server(monkeypatch)
    server.running = True
    sent = []
    try:
        server.dispatcher.accept(json.dumps({"type": "ping"}), sent.append)
        assert server.dispatcher.qsize() == 1
        assert server.dispatcher.tick() == 0.05
        assert [json.loads(raw) for raw in sent] == [
            {"status": "success", "result": {"pong": True}},
        ]
    finally:
        server.running = False


def test_gateway_request_id_is_echoed_on_the_response(monkeypatch):
    server = _server(monkeypatch)
    server.running = True
    sent = []
    try:
        server.dispatcher.accept(
            json.dumps({"type": "ping", "requestId": "req-42"}), sent.append)
        server.dispatcher.tick()
        assert json.loads(sent[0])["requestId"] == "req-42"
    finally:
        server.running = False


def test_malformed_gateway_messages_are_ignored(monkeypatch):
    server = _server(monkeypatch)
    sent = []
    server.dispatcher.accept("not json", sent.append)
    server.dispatcher.accept("[]", sent.append)
    assert server.dispatcher.qsize() == 0
    assert sent == []


def test_gated_commands_are_unknown_while_their_toggle_is_off(monkeypatch):
    server = _server(monkeypatch)
    for name in GATES:
        setattr(bpy.context.scene, name, False)
    for name in GATED_COMMANDS:
        response = server.execute_command({"type": name, "params": {}})
        assert response["code"] == "unknown_command"
        assert response["message"] == "Unknown command type: " + name


def test_params_are_forwarded_as_handler_keyword_arguments(monkeypatch):
    server = _server(monkeypatch)
    response = server.execute_command({
        "type": "get_object_info",
        "params": {"name": "Cube"},
    })
    assert response["status"] == "success"
    assert response["result"]["kwargs"] == {"name": "Cube"}
    invalid = server.execute_command({
        "type": "get_object_info",
        "params": {"name": "Cube", "unused": 1},
    })
    assert invalid["code"] == "invalid_params"
    assert "unknown parameter" in invalid["message"]


def test_missing_and_non_mapping_params_are_tolerated(monkeypatch):
    server = _server(monkeypatch)
    assert server.execute_command({"type": "get_scene_info"})["status"] == "success"
    assert server.execute_command({"type": "get_scene_info", "params": {}})["status"] == "success"
    non_mapping = server.execute_command({"type": "get_scene_info", "params": None})
    assert non_mapping["status"] == "success"
    assert server.execute_command({})["code"] == "unknown_command"


def test_success_and_error_envelopes_are_json_serialisable(monkeypatch):
    server = _server(monkeypatch)
    success = server.execute_command({"type": "get_addon_info"})
    error = server.execute_command({"type": "nope"})
    assert set(success) == {"status", "result"}
    assert {"status", "ok", "code", "stage", "fix", "retryable", "message"} <= set(error)
    assert error["ok"] is False
    assert json.loads(json.dumps(success)) == success
    assert json.loads(json.dumps(error)) == error


def test_pause_gate_does_not_run_the_agent_recorder(monkeypatch):
    server = _server(monkeypatch)
    events = []

    class Recorder:
        def agent_command(self):
            events.append("enter")

            class _Ctx:
                def __enter__(self_inner):
                    return None

                def __exit__(self_inner, *exc):
                    events.append("exit")
                    return False

            return _Ctx()

    monkeypatch.setattr(dispatch_module, "begin_agent_command", lambda: Recorder().agent_command())
    bpy.context.scene.dshbb_ai_paused = True
    try:
        blocked = server.execute_command({"type": "execute_code", "params": {"code": "1"}})
        assert blocked["code"] == "human_paused"
        assert events == []
        allowed = server.execute_command({"type": "get_scene_info"})
        assert allowed["status"] == "success"
        assert events == ["enter", "exit"]
    finally:
        bpy.context.scene.dshbb_ai_paused = False


def test_every_read_safe_command_survives_the_pause_gate(monkeypatch):
    server = _server(monkeypatch)
    for name in GATES:
        setattr(bpy.context.scene, name, True)
    bpy.context.scene.dshbb_ai_paused = True
    try:
        for name in sorted(protocol.PAUSE_SAFE_COMMANDS):
            if name == "ping":
                continue
            response = server.execute_command({"type": name, "params": _params_for(name)})
            assert response["status"] == "success", (name, response)
        for name in commands.COMMAND_NAMES:
            if name.startswith("get_"):
                assert server.execute_command(
                    {"type": name, "params": _params_for(name)})["status"] == "success", name
    finally:
        bpy.context.scene.dshbb_ai_paused = False


def _polling_ctx(monkeypatch, kind):
    if kind == "hunyuan":
        return SimpleNamespace(
            hunyuan3d_secret_id=lambda: "secret-id",
            hunyuan3d_secret_key=lambda: "secret-key",
            tencent_sign_headers=lambda *_args, **_kwargs: ({}, "https://example.invalid"),
        )
    return SimpleNamespace(hyper3d_api_key=lambda: "rodin-key")


def test_real_hunyuan_poll_receives_the_declared_job_id(monkeypatch):
    hunyuan_poll = importlib.import_module(
        "blender.addon.dsh_blender_bridge.commands.hunyuan.poll")
    posted = []

    class Response:
        status_code = 200

        @staticmethod
        def json():
            return {"JobId": "job_abc", "Status": "DONE"}

    def post(_url, **_kwargs):
        posted.append(json.loads(_kwargs["data"]))
        return Response()

    monkeypatch.setattr(hunyuan_poll.requests, "post", post)
    monkeypatch.setattr(dispatch_module, "online_access_enabled", lambda: True)
    bpy.context.scene.dshbb_use_hunyuan3d = True
    ctx = _polling_ctx(monkeypatch, "hunyuan")
    out = dispatch_module.execute(ctx, {
        "type": "poll_hunyuan_job_status",
        "params": {"job_id": "job_abc"},
    })
    assert out["status"] == "success", out
    assert posted == [{"JobId": "abc"}]

    empty = dispatch_module.execute(ctx, {"type": "poll_hunyuan_job_status", "params": {}})
    assert empty["code"] == "invalid_params"
    assert "job_id" in empty["message"]


def test_real_rodin_poll_receives_the_mode_specific_key(monkeypatch):
    hyper3d_poll = importlib.import_module(
        "blender.addon.dsh_blender_bridge.commands.hyper3d.poll")
    posted = []

    class Response:
        @staticmethod
        def json():
            return {"jobs": [{"status": "DONE"}]}

    def post(_url, **kwargs):
        posted.append(kwargs["json"])
        return Response()

    monkeypatch.setattr(hyper3d_poll.requests, "post", post)
    monkeypatch.setattr(dispatch_module, "online_access_enabled", lambda: True)
    bpy.context.scene.dshbb_use_hyper3d = True
    bpy.context.scene.dshbb_hyper3d_mode = "MAIN_SITE"
    ctx = _polling_ctx(monkeypatch, "rodin")
    out = dispatch_module.execute(ctx, {
        "type": "poll_rodin_job_status",
        "params": {"subscription_key": "sub-1"},
    })
    assert out["status"] == "success", out
    assert out["result"] == {"status_list": ["DONE"]}
    assert posted == [{"subscription_key": "sub-1"}]
