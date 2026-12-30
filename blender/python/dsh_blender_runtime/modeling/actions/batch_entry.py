"""Packaged background entry. It is invoked only in a fresh, isolated Blender process."""


def _run_modeling_batch():
    import json
    import os
    from pathlib import Path

    import bpy

    from dsh_blender_runtime.modeling.actions.batch import run_batch

    if not bpy.app.background or not bpy.app.factory_startup or bpy.data.filepath:
        raise RuntimeError("modeling_batch requires an isolated factory process")
    request = json.loads(os.environ.pop("DSH_MODELING_BATCH"))
    if set(request) != {"plan", "job_id", "caller_id", "allowed_ops"}:
        raise RuntimeError("invalid batch envelope")
    base = Path(os.environ["DSH_OUTDIR"])
    if not base.is_absolute() or base.name != "modeling-" + request["job_id"]:
        raise RuntimeError("invalid batch directory")
    if base.is_symlink() or not base.is_dir():
        raise RuntimeError("batch directory unavailable")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    receipt = run_batch(output_dir=str(base / "result"), **request)
    summary = {"ok": receipt.get("ok") is True, "batch": base.name, "steps": receipt.get("steps"),
               "completed": receipt.get("completed"), "failure": receipt.get("failure")}
    if not summary["ok"]:
        print("HEADLESS " + json.dumps(summary, ensure_ascii=True), flush=True)
        error = receipt.get("failure") or {}
        raise RuntimeError("modeling_batch failed: %s at %s" % (error.get("code"), error.get("stage")))
    if not all((base / "result" / name).is_file() for name in ("model.blend", "receipts.json")):
        raise RuntimeError("modeling_batch output incomplete")
    summary.update({"model": "result/model.blend", "receipts": "result/receipts.json",
                    "last_observation": receipt.get("last_observation")})
    print("HEADLESS " + json.dumps(summary, ensure_ascii=True, allow_nan=False), flush=True)


if __name__ == "__main__":
    _run_modeling_batch()
