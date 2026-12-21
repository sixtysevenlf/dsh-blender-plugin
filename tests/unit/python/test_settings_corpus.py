"""Shared settings corpus: the Python interpreter accepts/rejects the same payloads."""

from __future__ import annotations

import importlib
import json
import os

import bpy_stub

bpy_stub.install()

settings_apply = importlib.import_module("blender.addon.dsh_blender_bridge.session.settings")


def _corpus():
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(__file__))))
    with open(os.path.join(root, "tests", "fixtures", "settings-corpus.json"), encoding="utf-8") as fh:
        return json.load(fh)["cases"]


def test_settings_corpus_matches_python_interpreter():
    for case in _corpus():
        error = settings_apply.validate_payload(case["payload"])
        assert (error is None) is case["valid"], (case["id"], error)
        if error is not None and case.get("path"):
            assert case["path"] in error, (case["id"], error)
