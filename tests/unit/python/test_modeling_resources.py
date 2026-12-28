# -*- coding: utf-8 -*-
"""Pure-logic rules for modeling resource identity, copies, tombstones and checkpoints."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import resources  # noqa: E402


def _valid_ref(**overrides):
    ref = {
        "id": resources.new_resource_id(),
        "kind": "mesh",
        "revision": 1,
        "generation": 0,
    }
    ref.update(overrides)
    return ref


def test_new_resource_id_is_lowercase_uuid_v4():
    seen = set()
    for _ in range(16):
        value = resources.new_resource_id()
        assert resources.is_uuid4_lowercase(value), value
        assert value == value.lower()
        assert value not in seen
        seen.add(value)


def test_validate_ref_enforces_contract_shape_and_types():
    ref = _valid_ref()
    assert resources.validate_ref(ref) == ref
    assert resources.make_ref(ref["id"], "mesh") == ref
    for kind in resources.KINDS:
        assert resources.validate_ref(_valid_ref(kind=kind))["kind"] == kind

    bad = [
        {k: v for k, v in ref.items() if k != "id"},
        {**ref, "extra": True},
        {**ref, "id": ref["id"].upper()},
        {**ref, "id": "00000000-0000-1000-8000-000000000000"},
        {**ref, "id": "00000000-0000-4000-0000-000000000000"},
        {**ref, "id": "not-a-uuid"},
        {**ref, "kind": "collection"},
        {**ref, "revision": 0},
        {**ref, "revision": -1},
        {**ref, "revision": True},
        {**ref, "revision": "1"},
        {**ref, "generation": -1},
        {**ref, "generation": False},
        "not-a-dict",
    ]
    for candidate in bad:
        try:
            resources.validate_ref(candidate)
        except resources.ModelingError as error:
            assert error.code == "invalid_params", (candidate, error.code)
        else:
            raise AssertionError("invalid ref accepted: %r" % (candidate,))

    for kwargs in ({"revision": 0}, {"generation": -1}, {"kind": "bogus"}):
        try:
            resources.make_ref(ref["id"], kwargs.get("kind", "mesh"),
                               revision=kwargs.get("revision", 1),
                               generation=kwargs.get("generation", 0))
        except resources.ModelingError as error:
            assert error.code == "invalid_params"
        else:
            raise AssertionError("make_ref accepted %r" % (kwargs,))


def test_namespace_record_round_trip_and_malformed_rejection():
    record = {"id": resources.new_resource_id(), "kind": "object", "generation": 2, "revision": 7}
    encoded = resources.encode_record(record)
    assert isinstance(encoded, str)
    assert resources.decode_record(encoded) == record
    for raw in (None, "", "not-json", "[]", json.dumps({"id": "x"}), json.dumps({**record, "revision": 0})):
        assert resources.decode_record(raw) is None, raw


def test_identity_index_membership_tombstone_and_same_name_replacement():
    index = resources.IdentityIndex()
    first_id = resources.new_resource_id()
    index.register(first_id, "object", name="Widget")
    assert index.membership(first_id) == "ok"
    assert index.membership(first_id, kind="object", generation=0) == "ok"
    assert index.membership(first_id, kind="mesh") == "kind_mismatch"
    assert index.membership(first_id, kind="object", generation=1) == "stale_generation"
    assert index.membership(resources.new_resource_id()) == "missing"

    index.tombstone(first_id, reason="deleted")
    assert index.membership(first_id) == "missing"

    # A later same-name resource gets its own id and never revives the old membership.
    second_id = resources.new_resource_id()
    index.register(second_id, "object", name="Widget")
    assert second_id != first_id
    assert index.membership(first_id) == "missing"
    assert index.membership(second_id, kind="object", generation=0) == "ok"

    restored = resources.IdentityIndex.from_json(index.to_json())
    assert restored.membership(first_id) == "missing"
    assert restored.membership(second_id) == "ok"
    assert restored.entry(second_id)["name"] == "Widget"


def test_identity_index_checkpoint_records_and_corrupt_json_fallback():
    index = resources.IdentityIndex()
    source_id = resources.new_resource_id()
    index.register(source_id, "mesh", generation=0, name="Body")
    checkpoint_id = resources.new_resource_id()
    index.record_checkpoint(checkpoint_id, source_id, "mesh", generation=0, revision=3)
    assert index.checkpoint(checkpoint_id) == {
        "checkpoint_id": checkpoint_id,
        "source_id": source_id,
        "kind": "mesh",
        "generation": 0,
        "revision": 3,
    }
    assert index.pop_checkpoint(checkpoint_id) == {
        "checkpoint_id": checkpoint_id,
        "source_id": source_id,
        "kind": "mesh",
        "generation": 0,
        "revision": 3,
    }
    assert index.checkpoint(checkpoint_id) is None

    rebound = index.rebind(source_id, generation=1)
    assert rebound == 1
    assert index.membership(source_id, generation=0) == "stale_generation"
    assert index.membership(source_id, generation=1) == "ok"

    for raw in (None, "", "{", "[]", json.dumps({"version": 999})):
        fresh = resources.IdentityIndex.from_json(raw)
        assert fresh.live_ids() == []


def test_identity_key_ignores_display_metadata_and_revision():
    resource_id = resources.new_resource_id()
    base = {"id": resource_id, "kind": "mesh", "generation": 0, "revision": 1}
    renamed = {**base, "revision": 9, "name": "Renamed", "custom_properties": {"author": "x"}}
    assert resources.identity_key(base) == resources.identity_key(renamed) == (resource_id, "mesh", 0)


def test_importing_resources_does_not_load_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "import dsh_blender_runtime.modeling.resources as resources",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "print(json.dumps({'kinds': list(resources.KINDS), 'namespace': resources.NAMESPACE}))",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert payload["kinds"] == ["object", "mesh", "material", "modifier", "node_tree", "scene_setting"]
    assert payload["namespace"] == "dsh_modeling"
