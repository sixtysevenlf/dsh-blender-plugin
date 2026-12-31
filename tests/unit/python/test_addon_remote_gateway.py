"""Remote Gateway endpoint configuration for container/orchestrated installs."""

from __future__ import annotations

import importlib
import json

import bpy_stub
import pytest

bpy_stub.install()

config = importlib.import_module("blender.addon.dsh_blender_bridge.config")
remote = importlib.import_module("blender.addon.dsh_blender_bridge.connection.remote")
server_module = importlib.import_module("blender.addon.dsh_blender_bridge.server")


def test_remote_url_parses_prefix_and_derives_http_base():
    endpoint = remote.parse_remote_gateway_url("wss://gateway.example/gateway/addon")
    assert endpoint.scheme == "wss"
    assert endpoint.host == "gateway.example"
    assert endpoint.port == 443
    assert endpoint.path == "/gateway/addon"
    assert endpoint.secure is True
    assert endpoint.websocket_url == "wss://gateway.example:443/gateway/addon"
    assert endpoint.http_base_url == "https://gateway.example/gateway"


def test_remote_url_defaults_to_the_addon_path_and_scheme_port():
    endpoint = remote.parse_remote_gateway_url("ws://gateway.internal")
    assert endpoint.path == "/addon"
    assert endpoint.port == 80
    assert endpoint.http_base_url == "http://gateway.internal"


@pytest.mark.parametrize(
    "url",
    [
        "http://gateway.example/addon",
        "wss://user:secret@gateway.example/addon",
        "wss://gateway.example/addon?token=secret",
        "wss://gateway.example/addon#fragment",
        "wss://gateway.example/not-the-contract",
    ],
)
def test_remote_url_rejects_unsupported_or_secret_bearing_forms(url):
    with pytest.raises(ValueError):
        remote.parse_remote_gateway_url(url)


def test_remote_env_wins_over_local_port_and_is_locked(monkeypatch):
    monkeypatch.setenv("DSHBB_GATEWAY_URL", "wss://gateway.example:7443/prefix/addon")
    monkeypatch.setenv("DSHBB_GATEWAY_PORT", "40000")
    monkeypatch.setenv("DSHBB_GATEWAY_CA", "/run/secrets/dsh-ca.pem")
    monkeypatch.setenv("DSHBB_GATEWAY_CERT", "/run/secrets/dsh-client.crt")
    monkeypatch.setenv("DSHBB_GATEWAY_KEY", "/run/secrets/dsh-client.key")
    assert config.get_gateway_host() == "gateway.example"
    assert config.get_gateway_port() == 7443
    assert config.get_gateway_cafile() == "/run/secrets/dsh-ca.pem"
    assert config.get_gateway_client_identity() == (
        "/run/secrets/dsh-client.crt",
        "/run/secrets/dsh-client.key",
    )
    assert config.gateway_url() == "wss://gateway.example:7443/prefix/addon"
    assert config.gateway_http_url() == "https://gateway.example:7443/prefix"
    endpoint = config.get_gateway_endpoint(
        env={"DSHBB_GATEWAY_URL": "wss://gateway.example:7443/prefix/addon"}
    )
    assert (endpoint.port, endpoint.source, endpoint.locked) == (7443, "remote", True)


def test_invalid_remote_url_fails_loudly(monkeypatch):
    monkeypatch.setenv("DSHBB_GATEWAY_URL", "https://gateway.example/addon")
    with pytest.raises(ValueError):
        config.remote_gateway_endpoint()


def test_server_connection_uses_the_remote_endpoint(monkeypatch):
    monkeypatch.setenv("DSHBB_GATEWAY_URL", "wss://gateway.example:7443/prefix/addon")
    monkeypatch.setenv("DSHBB_GATEWAY_CA", "/run/secrets/dsh-ca.pem")
    monkeypatch.setenv("DSHBB_GATEWAY_CERT", "/run/secrets/dsh-client.crt")
    monkeypatch.setenv("DSHBB_GATEWAY_KEY", "/run/secrets/dsh-client.key")
    server = server_module.DSHBlenderBridgeServer()
    assert server.connection.host == "gateway.example"
    assert server.connection.port == 7443
    assert server.connection.path == "/prefix/addon"
    assert server.connection.scheme == "wss"
    assert server.connection.cafile == "/run/secrets/dsh-ca.pem"
    assert server.connection.certfile == "/run/secrets/dsh-client.crt"
    assert server.connection.keyfile == "/run/secrets/dsh-client.key"
    assert server.connection.remote is True


def test_client_identity_requires_both_files(monkeypatch):
    monkeypatch.setenv("DSHBB_GATEWAY_CERT", "/run/secrets/dsh-client.crt")
    monkeypatch.delenv("DSHBB_GATEWAY_KEY", raising=False)
    with pytest.raises(ValueError):
        config.get_gateway_client_identity()


def test_target_id_is_reported_in_the_handshake(monkeypatch):
    monkeypatch.setenv("DSHBB_TARGET_ID", "target-01")
    server = server_module.DSHBlenderBridgeServer()
    assert server.connection.target_id == "target-01"

    class _Connection:
        def __init__(self):
            self.messages = []

        def send_text(self, message):
            self.messages.append(json.loads(message))

    connection = _Connection()
    server.connection._send_handshake(connection)
    assert connection.messages[0]["targetId"] == "target-01"


def test_invalid_target_id_is_not_reported(monkeypatch):
    monkeypatch.setenv("DSHBB_TARGET_ID", "bad target")
    server = server_module.DSHBlenderBridgeServer()
    assert server.connection.target_id == ""

