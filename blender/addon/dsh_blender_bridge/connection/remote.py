"""Remote Gateway endpoint configuration for orchestrated/container installs.

The normal desktop installation resolves a local Gateway from a shared endpoint
registry and dials ``ws://127.0.0.1:<port>/addon``. A container install can
instead receive one explicit WebSocket endpoint from the orchestrator. This
module parses that endpoint and derives the matching HTTP base for the host
routes the add-on also calls.

It intentionally does not import bpy: the connection thread and pure Python
tests use it without Blender.
"""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit

from ..gateway_schema import ADDON_WS_PATH

GATEWAY_URL_ENV = "DSHBB_GATEWAY_URL"
GATEWAY_CA_ENV = "DSHBB_GATEWAY_CA"
GATEWAY_CERT_ENV = "DSHBB_GATEWAY_CERT"
GATEWAY_KEY_ENV = "DSHBB_GATEWAY_KEY"

_DEFAULT_PORTS = {"ws": 80, "wss": 443}


@dataclass(frozen=True)
class RemoteGatewayEndpoint:
    """One parsed remote Gateway endpoint."""

    scheme: str
    host: str
    port: int
    path: str

    @property
    def secure(self) -> bool:
        return self.scheme == "wss"

    @property
    def websocket_url(self) -> str:
        return "%s://%s:%d%s" % (self.scheme, self.host, self.port, self.path)

    @property
    def http_base_url(self) -> str:
        """HTTP base used for the host routes (selection, diagnostics)."""
        http_scheme = "https" if self.secure else "http"
        prefix = self.path[:-len(ADDON_WS_PATH)] if self.path.endswith(ADDON_WS_PATH) else ""
        default_port = 443 if self.secure else 80
        authority = self.host if self.port == default_port else "%s:%d" % (self.host, self.port)
        return "%s://%s%s" % (http_scheme, authority, prefix)


def parse_remote_gateway_url(raw, default_path=ADDON_WS_PATH):
    """Parse one explicit WebSocket endpoint.

    Accepts ``ws``/``wss`` URLs. The path must end in the contract path
    (``/addon``); a prefix is allowed so a reverse proxy can mount the Gateway
    under a subfolder. Credentials in URLs, query strings, and fragments are
    rejected so a secret is never serialized into a log or a proxy access log.
    """
    text = str(raw or "").strip()
    if not text:
        return None
    if any(character.isspace() for character in text):
        raise ValueError("DSHBB_GATEWAY_URL must not contain whitespace")
    parsed = urlsplit(text)
    if parsed.scheme not in ("ws", "wss"):
        raise ValueError("DSHBB_GATEWAY_URL must use ws:// or wss://")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("DSHBB_GATEWAY_URL must not contain credentials")
    if parsed.query or parsed.fragment:
        raise ValueError("DSHBB_GATEWAY_URL must not contain a query or fragment")
    if not parsed.hostname:
        raise ValueError("DSHBB_GATEWAY_URL must include a host")
    path = parsed.path or default_path
    if not path.startswith("/"):
        raise ValueError("DSHBB_GATEWAY_URL path must be absolute")
    if not path.endswith(default_path):
        raise ValueError("DSHBB_GATEWAY_URL path must end with %s" % default_path)
    port = parsed.port or _DEFAULT_PORTS[parsed.scheme]
    return RemoteGatewayEndpoint(
        scheme=parsed.scheme,
        host=parsed.hostname,
        port=port,
        path=path,
    )
