# -*- coding: utf-8 -*-
"""Host-side manifest for native E2E modules (T11b).

This file is imported by the host pytest launcher only; it must never import
bpy.  Each entry provides the module path, the kernel preloads, and a timeout.

The module filenames deliberately do not start with test_/ and live outside the
default pytest testpaths: they are loaded inside Blender, not by pytest.
"""

from __future__ import annotations

HEADLESS_MODULES = (
    {
        "id": "asset",
        "path": "tests/e2e/blender/native/asset.py",
        "preloads": (),
        "timeout": 600,
    },
    {
        "id": "geo",
        "path": "tests/e2e/blender/native/geo.py",
        "preloads": ("geometry.geo",),
        "timeout": 600,
    },
    {
        "id": "plan",
        "path": "tests/e2e/blender/native/plan.py",
        "preloads": ("render.view", "workflow.plan", "workflow.contract"),
        "timeout": 600,
    },
    {
        "id": "contract",
        "path": "tests/e2e/blender/native/contract.py",
        "preloads": ("workflow.contract",),
        "timeout": 600,
    },
    {
        "id": "view_diag",
        "path": "tests/e2e/blender/native/view_diag.py",
        "preloads": ("render.view",),
        "timeout": 600,
    },
    {
        "id": "audit_review",
        "path": "tests/e2e/blender/native/audit_review.py",
        "preloads": ("workflow.audit", "render.calib", "workflow.gate", "export.printcheck"),
        "timeout": 600,
    },
    {
        "id": "gate_review",
        "path": "tests/e2e/blender/native/gate_review.py",
        "preloads": ("workflow.audit", "workflow.gate", "export.printcheck", "geometry.uv_tools", "render.material"),
        "timeout": 600,
    },
    {
        "id": "assembly",
        "path": "tests/e2e/blender/native/assembly.py",
        "preloads": ("assembly.assembly", "workflow.audit", "workflow.contract", "assembly.clearance", "workflow.gate"),
        "timeout": 600,
    },
    {
        "id": "assembly_export",
        "path": "tests/e2e/blender/native/assembly_export.py",
        "preloads": ("assembly.assembly", "workflow.audit", "workflow.contract", "assembly.clearance", "workflow.gate", "geometry.mesh_fix", "geometry.geo", "workflow.txn", "export.deliver"),
        "timeout": 600,
    },
    {
        "id": "assembly_repair",
        "path": "tests/e2e/blender/native/assembly_repair.py",
        "preloads": ("assembly.assembly", "workflow.audit", "workflow.contract", "assembly.clearance", "workflow.gate", "geometry.mesh_fix", "geometry.geo", "workflow.txn"),
        "timeout": 600,
    },
    {
        "id": "mate",
        "path": "tests/e2e/blender/native/mate.py",
        "preloads": ("render.view", "workflow.contract"),
        "timeout": 600,
    },
    {
        "id": "audit_file",
        "path": "tests/e2e/blender/native/audit_file.py",
        "preloads": ("workflow.audit",),
        "timeout": 600,
    },
    {
        "id": "shapesolve",
        "path": "tests/e2e/blender/native/shapesolve.py",
        "preloads": ("geometry.shapesolve",),
        "timeout": 600,
    },
    {
        "id": "surface",
        "path": "tests/e2e/blender/native/surface.py",
        "preloads": ("geometry.surface", "workflow.audit"),
        "timeout": 600,
    },
    {
        "id": "blockout",
        "path": "tests/e2e/blender/native/blockout.py",
        "preloads": ("geometry.blockout", "render.qc", "render.qc_render"),
        "timeout": 600,
    },
    {
        "id": "blockout_refsheet",
        "path": "tests/e2e/blender/native/blockout_refsheet.py",
        "preloads": ("geometry.blockout", "render.qc", "render.qc_render", "render.montage"),
        "timeout": 600,
    },
    {
        "id": "imgtools",
        "path": "tests/e2e/blender/native/imgtools.py",
        "preloads": ("render.imgtools",),
        "timeout": 600,
    },
    {
        "id": "visualreport",
        "path": "tests/e2e/blender/native/visualreport.py",
        "preloads": ("render.visualreport", "render.qc", "render.imgtools"),
        "timeout": 600,
    },
    {
        "id": "p0_real_modeling",
        "path": "tests/e2e/blender/native/p0_real_modeling.py",
        "preloads": ("render.imgtools", "geometry.blockout", "assembly.assembly"),
        "timeout": 600,
    },
    {
        "id": "deliver",
        "path": "tests/e2e/blender/native/deliver.py",
        "preloads": ("export.deliver",),
        "timeout": 600,
    },
    {
        "id": "deliver_shared_material",
        "path": "tests/e2e/blender/native/deliver_shared_material.py",
        "preloads": ("export.deliver",),
        "timeout": 300,
    },
    {
        "id": "evalharness",
        "path": "tests/e2e/blender/native/evalharness.py",
        "preloads": ("workflow.evalharness", "assembly.assembly", "workflow.audit", "workflow.contract", "assembly.clearance", "workflow.gate", "render.imgtools", "render.calib", "geometry.mesh_fix"),
        "timeout": 600,
    },
    {
        "id": "txn",
        "path": "tests/e2e/blender/native/txn.py",
        "preloads": ("workflow.txn",),
        "timeout": 600,
    },
    {
        "id": "txn_restore",
        "path": "tests/e2e/blender/native/txn_restore.py",
        "preloads": ("workflow.txn",),
        "timeout": 600,
    },
    {
        "id": "motion",
        "path": "tests/e2e/blender/native/motion.py",
        "preloads": ("animation.motion",),
        "timeout": 600,
    },
    {
        "id": "animation",
        "path": "tests/e2e/blender/native/animation.py",
        "preloads": ("animation.animation",),
        "timeout": 600,
    },
    {
        "id": "qc_render_api",
        "path": "tests/e2e/blender/native/qc_render_api.py",
        "preloads": ("render.qc", "render.qc_render"),
        "timeout": 300,
    },
    {
        "id": "qc_dispatch",
        "path": "tests/e2e/blender/native/qc_dispatch.py",
        "preloads": ("render.qc", "render.imgtools"),
        "timeout": 300,
    },
    {
        "id": "upstream_sculpt",
        "path": "tests/e2e/blender/native/upstream/upstream_sculpt.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_mesh_fix",
        "path": "tests/e2e/blender/native/upstream/upstream_mesh_fix.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_uv",
        "path": "tests/e2e/blender/native/upstream/upstream_uv.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_print",
        "path": "tests/e2e/blender/native/upstream/upstream_print.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_sweep",
        "path": "tests/e2e/blender/native/upstream/upstream_sweep.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_audit_smoke",
        "path": "tests/e2e/blender/native/upstream/upstream_audit_smoke.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_material_render",
        "path": "tests/e2e/blender/native/upstream/upstream_material_render.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_gate",
        "path": "tests/e2e/blender/native/upstream/upstream_gate.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_assembly_vehicle",
        "path": "tests/e2e/blender/native/upstream/upstream_assembly_vehicle.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_shape",
        "path": "tests/e2e/blender/native/upstream/upstream_shape.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
    {
        "id": "upstream_pipeline",
        "path": "tests/e2e/blender/native/upstream/upstream_pipeline.py",
        "preloads": ("workflow.audit", "geometry.sculpt", "geometry.mesh_fix", "geometry.uv_tools", "export.printcheck", "geometry.sweep", "render.material", "render.render_guard", "workflow.gate", "assembly.human", "assembly.vehicle", "assembly.clearance", "geometry.shapegen", "geometry.faceeval", "render.imgtools", "workflow.pipeline"),
        "timeout": 600,
    },
)

GUI_MODULES = (
    {
        "id": "contract_evidence",
        "path": "tests/e2e/gui/native/contract_evidence.py",
        "preloads": ("render.view", "workflow.contract"),
        "timeout": 600,
    },
    {
        "id": "view_capture",
        "path": "tests/e2e/gui/native/view_capture.py",
        "preloads": ("render.view",),
        "timeout": 600,
    },
)