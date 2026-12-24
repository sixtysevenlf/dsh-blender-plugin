"""Check the legacy snapshot against test fixtures and exported APIs, without running Blender."""

import json
import re
from collections import Counter
from pathlib import Path


FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"
INVENTORY = FIXTURES / "modeling" / "legacy-operator-inventory.json"


def inventory():
    assert INVENTORY.is_file(), "missing legacy-operator-inventory.json"
    return json.loads(INVENTORY.read_text(encoding="utf-8"))


def test_catalog_is_partitioned_by_family_and_name():
    data = inventory()
    lock = json.loads((FIXTURES / "capability.lock.json").read_text(encoding="utf-8"))
    expected = {family["f"]: family["ops"] for family in lock["families"]}
    included = [(row["family"], row["op"]) for row in data["operators"] if row["channel"] == "plan"]
    excluded = []
    for group in data["excluded"]:
        assert group["reason"].strip() and group["ops"]
        excluded.extend((group["family"], name) for name in group["ops"])
    # The bare name 'help' occurs in both contract and montage.
    slots = included + excluded
    assert len(slots) == len(set(slots)) == lock["ops_count"]
    assert Counter(family for family, _ in slots) == expected
    assert {"sculpt", "fix", "shape", "shapesolve", "surface", "blockout", "uv", "sweep", "generator"} <= {
        family for family, _ in included
    } - {family for family, _ in excluded}
    assert ("vision", "vision_detect") in excluded


def test_inventory_metadata_and_policy_are_explicit(booted_runtime):
    from dsh_blender_runtime.generated.registry import MODULES

    data = inventory()
    assert data["version"] == 1
    readonly = set(json.loads((FIXTURES / "plan_readonly.baseline.json").read_text(encoding="utf-8")))
    rows = data["operators"]
    assert len({row["id"] for row in rows}) == len(rows)
    for row in rows:
        op, channel, owner = row["op"], row["channel"], row["owner"]
        assert row["family"] != "vision" and not op.startswith("vision_")
        assert re.fullmatch(r"[a-z][a-z0-9_]*", op)
        assert channel in {"plan", "route", "opt", "python"}
        assert row["id"] == f"{owner if channel == 'python' else channel}.{op}"
        assert owner in MODULES or owner == "host.shape_search"
        if channel in {"plan", "route"}:
            assert row["policy"] == ("read" if op in readonly else "write"), op
        elif channel == "opt":
            assert row["policy"] == ("write" if op == "join" else "read")
        else:
            assert row["policy"] == "caller"
        assert row["mode"] in {"immediate", "live", "mixed", "pure", "observe", "io", "workflow", "unsupported", "unknown"}
        assert row["access"] in {"read", "write", "conditional", "unknown"}
        assert row["classification"] in {"candidate", "correction", "complementary", "pending"}
        assert row["candidate"] in data["candidates"] and data["candidates"][row["candidate"]].strip()
        assert row["evidence"] in {"source", "needs_review"}
        assert re.fullmatch(r"[a-z0-9_/-]+\.(py|ts):[1-9][0-9]*", row["source"])
        assert row["effects"].strip() and isinstance(row["consumes"], list)
        assert all(resource.strip() for resource in row["consumes"])
        if row["mode"] in {"pure", "unsupported"}:
            assert row["access"] == "read" and not row["consumes"], op
        if "unknown" in (row["mode"], row["access"]):
            assert row["evidence"] == "needs_review" and row["classification"] == "pending"


def test_geo_helpers_and_non_catalog_routes_stay_separate(booted_runtime):
    from dsh_blender_runtime.kernel.dispatch import api_for

    rows = inventory()["operators"]
    geo = api_for("geometry.geo")
    keys = {name for name, fn in geo.items() if name != "dispatch" and callable(fn)}
    helpers = [row for row in rows if row["owner"] == "geometry.geo"]
    assert {row["op"] for row in helpers} == keys
    assert all(row["channel"] == "python" for row in helpers)
    assert {row["op"] for row in rows if row["channel"] == "plan"}.isdisjoint(keys - {"help"})
    by_id = {row["id"]: row for row in rows}
    assert by_id["opt.join"]["owner"] == "render.perf"
    assert by_id["route.shape_solve"]["owner"] == by_id["plan.shapesolve_solve"]["owner"] == "geometry.shapesolve"
    assert by_id["plan.shape_search"]["owner"] == "host.shape_search"


def test_geometry_references_and_persistence_boundaries():
    data = inventory()
    assert data["golden_fixture"] == "tests/fixtures/modeling/legacy-geometry-golden.json"
    rows = {row["id"]: row for row in data["operators"]}
    cases = {key: row["golden_case"] for key, row in rows.items() if row.get("golden_case")}
    assert cases == {
        "geometry.geo.bevel": "bevel",
        "geometry.geo.boolean": "boolean",
        "geometry.geo.mirror": "mirror",
        "geometry.geo.linear_array": "array",
        "geometry.geo.join": "join",
        "geometry.geo.shade_auto": "shade_auto",
    }
    for key in cases:
        assert rows[key]["mode"] == "immediate" and rows[key]["access"] == "write"
    assert "cutter" in rows["geometry.geo.boolean"]["consumes"]
    assert rows["geometry.geo.join"]["classification"] == "correction"
    assert rows["geometry.geo.join"]["consumes"]
    for name in ("bevel", "mirror", "linear_array"):
        assert rows[f"geometry.geo.{name}"]["classification"] == "complementary"
    for name in ("blockout_base", "sculpt_setup"):
        assert rows[f"plan.{name}"]["mode"] == "mixed"
    for name in ("fix_decimate", "sculpt_remesh", "surface_loft", "shape_revolve"):
        assert rows[f"plan.{name}"]["mode"] == "immediate"
        assert rows[f"plan.{name}"]["access"] == "write"
    assert rows["plan.shape_revolve"]["policy"] == "read"
    assert rows["plan.shape_plan"]["mode"] == "pure"
    for name in ("surface_blend", "surface_offset", "surface_fit"):
        assert rows[f"plan.{name}"]["mode"] == "unsupported"
