"""The N panel shows the handshake detail, never the host's fix text.

Migration note (MIGRATIONS.md §0.4): an old host that refuses protocol 13 can
only display what the add-on reports in ``server.handshake_error``.  The panel
truncates it to 120 characters and has no ``fix`` field to render, so users see
the cause but not the remediation.  This test pins that behaviour so the note
stays true.
"""

from pathlib import Path

PANEL = Path(__file__).resolve().parents[3] / "blender" / "addon" / "dsh_blender_bridge" / "ui" / "panels" / "index.py"


def test_panel_renders_the_handshake_detail_but_not_the_fix():
    source = PANEL.read_text(encoding="utf-8")
    assert 'handshake_error = getattr(server, "handshake_error", "")' in source
    assert 'col.label(text=str(handshake_error)[:120], icon="ERROR")' in source
    assert '.get("fix")' not in source
    assert "['fix']" not in source
