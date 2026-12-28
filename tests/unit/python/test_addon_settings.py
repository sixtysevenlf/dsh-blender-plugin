"""6.3: one settings store, epoch/revision acks and mid-session diffs."""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path

import bpy_stub

bpy_stub.install()

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))


def _channel():
    module = importlib.import_module("blender.addon.dsh_blender_bridge.session.settings")
    return module.SettingsChannel()


def test_unknown_keys_are_not_queued_and_values_are_tracked():
    channel = _channel()
    channel.applied_values = {"engine": {"default": "eevee"}}
    channel.epoch = 1
    channel.revision = 1
    accepted, changed = channel.note_update(1, 2, {"unknown": 1, "engine": {"default": "cycles"}})
    assert accepted is True
    assert changed == ["engine"]
    assert channel.pending == {"engine": {"default": "cycles"}}
    assert "unknown" not in channel.pending


def test_one_ack_per_revision_and_duplicate_is_ignored():
    channel = _channel()
    channel.epoch = 1
    channel.revision = 1
    channel.ack = {"applied": [], "pending": [], "failed": [], "loaded_versions": {}}
    sent = []
    accepted, changed = channel.note_update(1, 2, {"engine": {"default": "cycles"}})
    assert accepted is True and changed == ["engine"]
    channel.flush_pending(sent.append)
    assert len(sent) == 1
    body = json.loads(sent[0])
    assert body["type"] == "settings_update_ack"
    assert body["settings_rev"] == 2 and body["epoch"] == 1
    accepted, changed = channel.note_update(1, 2, {"engine": {"default": "workbench"}})
    assert accepted is False and changed == []
    channel.flush_pending(sent.append)
    assert len(sent) == 1


def test_new_epoch_restarts_the_revision_series():
    channel = _channel()
    channel.epoch = 1
    channel.revision = 5
    accepted, changed = channel.note_update(2, 1, {"engine": {"default": "cycles"}})
    assert accepted is True and changed == ["engine"]
    assert channel.epoch == 2 and channel.revision == 1


def test_snapshot_is_immutable():
    channel = _channel()
    channel.engine = {"default": "eevee"}
    snap = channel.snapshot()
    snap["engine"]["default"] = "cycles"
    assert channel.engine == {"default": "eevee"}

def test_unknown_only_update_is_acked_with_ignored_keys():
    channel = _channel()
    channel.ack = {"applied": [], "pending": [], "failed": [], "ignored": [],
                   "blocked": [], "loaded_versions": {}}
    channel.epoch = 1
    channel.revision = 1
    accepted, changed = channel.note_update(1, 2, {"unknown": 1})
    assert accepted is True
    assert changed == []
    sent = []
    channel.flush_pending(sent.append)
    assert len(sent) == 1
    body = json.loads(sent[0])
    assert body["type"] == "settings_update_ack"
    assert body["epoch"] == 1 and body["settings_rev"] == 2
    assert body["ignored"] == [
        {"key": "unknown", "reason": "该构建没有 unknown 的消费者"}
    ]
    assert {"applied", "pending", "ignored", "failed", "blocked"} <= set(body)


def test_assets_update_is_recognized_applied_and_acked():
    channel = _channel()
    channel.epoch = 1
    channel.revision = 1
    channel.ack = {
        "applied": ["runtime"],
        "pending": [],
        "failed": [],
        "ignored": [],
        "blocked": [],
        "loaded_versions": {},
    }
    channel.applied_values = {"runtime": {"root": "/r"}}
    accepted, changed = channel.note_update(1, 2, {"assets": {"root": "/new/assets"}})
    assert accepted is True
    assert changed == ["assets"]
    assert channel.pending == {"assets": {"root": "/new/assets"}}
    sent = []
    channel.flush_pending(sent.append)
    assert len(sent) == 1
    body = json.loads(sent[0])
    assert body["type"] == "settings_update_ack"
    assert body["applied"] == ["assets"]
    assert body["failed"] == []
    assert body["pending"] == []
    assert channel.ack["applied"] == ["runtime", "assets"]
