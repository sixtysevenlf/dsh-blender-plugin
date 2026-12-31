"""A real TLS/mTLS WebSocket handshake for the remote add-on channel."""

from __future__ import annotations

import shutil
import ssl
import subprocess
import threading

import pytest

from tests.unit.python.test_addon_transport import _FakeGateway, transport


def _openssl(*args: str) -> None:
    result = subprocess.run(["openssl", *args], capture_output=True, text=True)
    if result.returncode != 0:
        raise AssertionError(result.stderr)


@pytest.fixture(scope="module")
def certificates(tmp_path_factory):
    if shutil.which("openssl") is None:
        pytest.skip("openssl is required for the TLS handshake test")
    root = tmp_path_factory.mktemp("dshbb-tls")
    ca_key = root / "ca.key"
    ca = root / "ca.crt"
    _openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(ca_key),
             "-out", str(ca), "-days", "1", "-subj", "/CN=DSHTestCA",
             "-addext", "basicConstraints=critical,CA:TRUE",
             "-addext", "keyUsage=critical,keyCertSign,cRLSign")
    server_ext = root / "server.ext"
    server_ext.write_text(
        "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n"
        "keyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n",
        encoding="utf-8",
    )
    client_ext = root / "client.ext"
    client_ext.write_text(
        "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=clientAuth\n",
        encoding="utf-8",
    )
    for role, ext in (("server", server_ext), ("client", client_ext)):
        key = root / f"{role}.key"
        csr = root / f"{role}.csr"
        cert = root / f"{role}.crt"
        _openssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key),
                 "-out", str(csr), "-subj", f"/CN=dshbb-{role}")
        _openssl("x509", "-req", "-in", str(csr), "-CA", str(ca), "-CAkey", str(ca_key),
                 "-CAcreateserial", "-out", str(cert), "-days", "1", "-extfile", str(ext))
    return root


def test_wss_requires_a_client_certificate(certificates):
    gateway = _FakeGateway()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(str(certificates / "server.crt"), str(certificates / "server.key"))
    context.load_verify_locations(cafile=str(certificates / "ca.crt"))
    context.verify_mode = ssl.CERT_REQUIRED
    gateway.listener = context.wrap_socket(gateway.listener, server_side=True)
    thread = threading.Thread(target=gateway.accept, daemon=True)
    thread.start()
    client = transport.WebSocketClient(
        "127.0.0.1",
        gateway.port,
        scheme="wss",
        cafile=str(certificates / "ca.crt"),
        certfile=str(certificates / "client.crt"),
        keyfile=str(certificates / "client.key"),
    )
    try:
        client.connect(timeout=5.0)
        thread.join(timeout=5.0)
        assert gateway.error is None, gateway.error
        assert client.connected is True
        client.send_text('{"type":"ping"}')
        assert gateway.read_json() == {"type": "ping"}
    finally:
        client.close()
        gateway.close()
