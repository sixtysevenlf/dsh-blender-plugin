"""Check the legacy snapshot against test fixtures and exported APIs, without running Blender."""

import json
import re
from collections import Counter
from importlib import import_module
from pathlib import Path


FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"
INVENTORY = FIXTURES / "modeling" / "legacy-operator-inventory.json"
GOLDEN = FIXTURES / "modeling" / "legacy-geometry-golden.json"
CONTRACT_GENERATION = FIXTURES / "modeling" / "contract-generation.json"

# Baseline families and public prefixes. Module names alone are not plan op names.
PLAN = {
    "assembly": ("assembly.assembly", "asm_"),
    "audit": ("workflow.audit", "audit_"),
    "blockout": ("geometry.blockout", "blockout_"),
    "clearance": ("assembly.clearance", "clear_"),
    "contract": ("workflow.contract", ""),
    "face": ("geometry.faceeval", "face_"),
    "fix": ("geometry.mesh_fix", "fix_"),
    "gate": ("workflow.gate", "gate_"),
    "generator": ("geometry.generator", "generator_"),
    "human": ("assembly.human", "human_"),
    "material": ("render.material", "material_"),
    "pipe": ("workflow.pipeline", "pipe_"),
    "plan": ("workflow.plan", "plan_"),
    "print": ("export.printcheck", "print_"),
    "sculpt": ("geometry.sculpt", "sculpt_"),
    "shape": ("geometry.shapegen", "shape_"),
    "shapesolve": ("geometry.shapesolve", "shapesolve_"),
    "surface": ("geometry.surface", "surface_"),
    "sweep": ("geometry.sweep", "sweep_"),
    "uv": ("geometry.uv_tools", "uv_"),
    "vehicle": ("assembly.vehicle", "vehicle_"),
}
HOST = {"plan.shape_search": "host.shape_search", "opt.help": "host.opt"}
ROUTES = {
    "audit_clash_all": "plan.asm_scan",
    "fix_clash": "plan.asm_repair",
    "fix_interference": "assembly.assembly.fix_interference",
    "shape_solve": "plan.shapesolve_solve",
    "model_preflight": "plan.gate_preflight",
    "model_checkpoint": "plan.gate_checkpoint",
    "model_deliver": "plan.gate_deliver",
}


def inventory():
    assert INVENTORY.is_file(), "missing legacy-operator-inventory.json"
    return json.loads(INVENTORY.read_text(encoding="utf-8"))


def catalog_additions():
    assert CONTRACT_GENERATION.is_file(), "missing contract-generation.json"
    baseline = json.loads(CONTRACT_GENERATION.read_text(encoding="utf-8"))["baseline"]
    assert baseline["sourceCommit"] == "06ae144f9a1ae27522d90ff32699f1ede1f8fb99"
    assert baseline["catalogAdditions"] == [{"family": "vision", "op": "vision_infer"}]
    current = json.loads(CONTRACT_GENERATION.read_text(encoding="utf-8"))["assetBaseline"]
    assert current["sourceCommit"] == "58e9719355db3465d81fd572d8c8b84bea2771d5"
    additions = current["catalogAdditions"]
    assert additions == baseline["catalogAdditions"] + [
        {"family": "asset", "op": "asset_" + name}
        for name in ("save", "list", "get", "import", "selftest", "help")
    ]
    assert isinstance(additions, list) and additions
    pairs = []
    for entry in additions:
        assert set(entry) == {"family", "op"}, entry
        family, op = entry["family"], entry["op"]
        assert isinstance(family, str) and family.strip(), entry
        assert isinstance(op, str) and op.strip(), entry
        pairs.append((family, op))
    return pairs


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
    # Keep the 2f08157 snapshot fixed at 239 slots: 160 included and 79 excluded.
    assert len(included) == 160
    assert len(excluded) == 79
    assert len(slots) == len(set(slots)) == 239
    assert {family for family, _ in included} == set(PLAN)
    excluded_families = expected.keys() - PLAN.keys()
    assert "asset" in excluded_families and expected["asset"] == 6
    assert {family for family, _ in excluded} == excluded_families - {"asset"}
    assert ("vision", "vision_detect") in excluded
    assert all(name.startswith("vision_") for family, name in excluded if family == "vision")
    assert {op for _, op in included} & {op for _, op in excluded} == {"help"}

    # Both additions are external to PLAN and disjoint from the historical snapshot.
    additions = catalog_additions()
    assert len(additions) == len(set(additions)), "duplicate catalog additions"
    assert set(additions).isdisjoint(slots), "catalog additions overlap historical slots"
    for family, op in additions:
        assert family in expected and family in excluded_families and family not in PLAN, (family, op)
    added_by_family = Counter(family for family, _ in additions)
    historical_expected = expected.copy()
    for family, count in added_by_family.items():
        historical_expected[family] -= count
    assert all(count >= 0 for count in historical_expected.values()), additions
    assert historical_expected.pop("asset") == 0
    assert Counter(family for family, _ in slots) == historical_expected

    combined = slots + additions
    assert len(combined) == len(set(combined)) == lock["ops_count"]
    assert Counter(family for family, _ in combined) == expected
    assert {op for _, op in combined}.isdisjoint(ROUTES)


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
        assert re.fullmatch(r"_?[a-z][a-z0-9_]*" if row["binding"] == "module" else r"[a-z][a-z0-9_]*", op)
        assert channel in {"plan", "route", "opt", "python"}
        assert row["id"] == f"{owner if channel == 'python' else channel}.{op}"
        if row["id"] in HOST:
            assert owner == HOST[row["id"]] and row["binding"] == "host"
        else:
            assert owner in MODULES and row["binding"] != "host"
        if channel in {"plan", "route"}:
            assert row["policy"] == ("read" if op in readonly else "write"), op
        elif channel == "opt":
            assert row["policy"] == ("write" if op == "join" else "read")
        else:
            assert row["policy"] == "caller"
        assert row["mode"] in {
            "immediate", "live", "mixed", "pure", "observe", "io", "workflow", "unsupported", "unknown"
        }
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


def test_public_names_resolve_to_the_right_module_exports(booted_runtime):
    from dsh_blender_runtime.generated.registry import DISPATCH
    from dsh_blender_runtime.kernel.dispatch import api_for

    rows = inventory()["operators"]
    assert {row["id"] for row in rows if row["binding"] == "host"} == HOST.keys()
    assert {row["op"] for row in rows if row["channel"] == "opt"} == {"analyze", "join", "help"}
    for row in rows:
        owner, key, binding = row["owner"], row["key"], row["binding"]
        if row["channel"] == "plan":
            module, prefix = PLAN[row["family"]]
            assert owner == HOST.get(row["id"], module)
            assert row["op"] == prefix + key
            assert binding in {"api", "dispatch", "host"}
        elif row["channel"] == "opt" and binding != "host":
            assert (owner, key, binding) == ("render.perf", "opt_" + row["op"], "api")
        elif row["channel"] == "python":
            assert key == row["op"] and binding in {"api", "api_extra", "module"}
        if binding in {"route", "host"}:
            continue
        table = api_for(owner)
        if binding == "module":
            assert key not in table and callable(getattr(import_module("dsh_blender_runtime." + owner), key))
        elif binding == "dispatch":
            assert key in DISPATCH[owner] and key not in table and callable(table["dispatch"])
        else:
            assert callable(table[key]), row["id"]

    assert {r["id"] for r in rows if r["binding"] == "module"} == {
        "geometry.blockout._add_bevel",
        "geometry.blockout._mirror_object",
        "geometry.surface.surface_spec_normalize",
        "geometry.surface.surface_mesh_data",
    }
    # Enumerate API keys independently so a typo or a swap with an extra cannot preserve coverage.
    extras = {
        "assembly.assembly": {"asm_export", "audit_clash_all", "fix_clash", "fix_interference", "merge_gate"},
        "assembly.clearance": {"pairwise_clearance"},
        "workflow.contract": {"fingerprint", "selftest"},
        "workflow.plan": {"selftest"},
    }
    for family, (owner, _) in PLAN.items():
        api = {k for k, v in api_for(owner).items() if callable(v) and k != "dispatch"}
        if owner == "workflow.contract":
            api.discard("plan_diag")  # added dynamically when workflow.plan is imported
        expected = (api | DISPATCH.get(owner, {}).keys()) - extras.get(owner, set())
        actual = {r["key"] for r in rows if r["channel"] == "plan" and r["owner"] == owner}
        assert actual == expected, family
        helpers = {r["key"] for r in rows if r["owner"] == owner and r["binding"] == "api_extra"}
        assert helpers == extras.get(owner, set()), family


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
    assert {row["op"]: row["target"] for row in rows if row["channel"] == "route"} == ROUTES
    for op, target in ROUTES.items():
        route = by_id["route." + op]
        assert route["binding"] == "route"
        for field in ("owner", "key", "mode", "access", "consumes", "source"):
            assert route[field] == by_id[target][field], (op, field)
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
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
    assert set(cases.values()) == golden.keys()
    for key in cases:
        assert rows[key]["mode"] == "immediate" and rows[key]["access"] == "write"
    for name in ("bevel", "mirror", "array"):
        assert {"immediate", "live"} <= golden[name].keys()
    assert "cutter" in rows["geometry.geo.boolean"]["consumes"]
    assert rows["geometry.geo.join"]["classification"] == "correction"
    assert rows["geometry.geo.join"]["consumes"]
    for name in ("bevel", "mirror", "linear_array"):
        assert rows[f"geometry.geo.{name}"]["classification"] == "complementary"
    for name in ("blockout_base", "sculpt_setup"):
        assert rows[f"plan.{name}"]["mode"] == "mixed"
    assert rows["plan.blockout_base"]["variants"] == {"mirror": "immediate", "bevel_mm>0": "live"}
    assert rows["geometry.blockout._add_bevel"]["mode"] == "live"
    assert rows["geometry.blockout._mirror_object"]["mode"] == "immediate"
    assert rows["geometry.surface.surface_mesh_data"]["mode"] == "pure"
    assert rows["plan.sculpt_setup"]["variants"]["MULTIRES"] == "live"
    assert rows["plan.sculpt_setup"]["variants"]["VOXEL"] == "immediate"
    for name in ("fix_decimate", "sculpt_remesh", "surface_loft", "shape_revolve"):
        assert rows[f"plan.{name}"]["mode"] == "immediate"
        assert rows[f"plan.{name}"]["access"] == "write"
    assert rows["plan.shape_revolve"]["policy"] == "read"
    assert rows["plan.shape_plan"]["mode"] == "pure"
    for name in ("surface_blend", "surface_offset", "surface_fit"):
        assert rows[f"plan.{name}"]["mode"] == "unsupported"


def test_reviewed_branches_keep_their_actual_outcome_and_limits():
    data = inventory()
    rows = {row["id"]: row for row in data["operators"]}
    reviewed = {key: row["review"] for key, row in rows.items() if "review" in row}
    short = {f"plan.shape_{key}": "vehicle" for key in ("sections", "loft", "fit", "regions", "panels")}
    short.update({"plan.vehicle_sections": "img", "plan.human_spec": "img"})
    expected = {
        **dict.fromkeys(short, "address_error"),
        "plan.vehicle_fit": "stations_only",
        "plan.vehicle_regions": "partial_write",
        "plan.pipe_run": "stored_failure",
        "plan.shape_search": "sync_and_export",
        "plan.shapesolve_solve": "replay_mismatch",
        "route.shape_solve": "replay_mismatch",
        "plan.gate_plan": "spec_side_effect",
        "plan.gate_run": "three_verdicts",
        "plan.gate_deliver": "export_error",
        "route.model_deliver": "export_error",
        "plan.generator_run": "stale_expectation",
    }
    assert {key: item["outcome"] for key, item in reviewed.items()} == expected
    assert data["review_run"]["blender"] == "4.2.23 LTS (d0cbe84903e8)"
    assert data["review_run"]["runs"] == 2
    assert sum(item["cases"] for item in reviewed.values()) == 51
    for key, item in reviewed.items():
        assert item["cases"] > 0 and item["limit"].strip() and item["observed"].strip(), key
        assert rows[key]["classification"] == "pending"
        if key in short:
            assert item["address"] == short[key] and item["mesh_changed"] is False
        if key.startswith("route."):
            assert item == reviewed[rows[key]["target"]]
    assert reviewed["plan.vehicle_regions"]["partial_objects"] == ["Edge_rear"]
    assert reviewed["plan.shape_search"]["widths"] == {"last": 3, "best": 2, "replayed": 2}
    solved = reviewed["plan.shapesolve_solve"]
    assert solved["iou"] == [1.0, 1.0] and solved["reported_z"] != solved["failed_replay_z"]
    assert reviewed["plan.gate_run"]["verdicts"] == ["fail", "degraded", "pass"]
    assert reviewed["plan.gate_deliver"]["file_counts"] == [0, 0, 0]
    assert reviewed["plan.generator_run"]["changed_expect"] == {"cached": "supported", "fresh": "refuted"}
