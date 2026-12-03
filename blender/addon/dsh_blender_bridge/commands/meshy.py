""" Meshy 3D generation: status, job submission, polling and GLB import. """

import os
import tempfile

import bpy

from ..assets.io import clean_imported_glb
from ..config import online_access_enabled, online_access_error
from ..integrations.meshy_client import (
    MeshyError,
    build_meshy_request,
    download_meshy_asset,
    get_meshy_task,
    submit_meshy_task,
)

_DISABLED_MESSAGE = """Meshy integration is currently disabled. To enable it:
                    1. In the 3D Viewport, find the DSH Blender Bridge panel in the sidebar (press N if hidden)
                    2. Check the 'Meshy' checkbox under the model-generation panel
                    3. Fill in the Meshy API key (add-on preferences or DSHBB_MESHY_API_KEY)"""


class MeshyCommands:
    def get_meshy_status(self):
        """Get the current status of the Meshy integration"""
        if not bpy.context.scene.dshbb_use_meshy:
            return {"enabled": False, "message": _DISABLED_MESSAGE}
        if not self._get_meshy_api_key():
            return {"enabled": False,
                    "message": "Meshy integration is enabled, but the API key is not given. "
                               "Set it in the add-on preferences or DSHBB_MESHY_API_KEY."}
        model = bpy.context.scene.dshbb_meshy_ai_model
        return {"enabled": True,
                "message": "Meshy integration is enabled and ready to use. Model: %s" % model}

    def _meshy_ready(self):
        """Return (api_key, None) or (None, error dict)."""
        if not bpy.context.scene.dshbb_use_meshy:
            return None, {"error": _DISABLED_MESSAGE}
        if not online_access_enabled():
            return None, online_access_error()
        api_key = self._get_meshy_api_key()
        if not api_key:
            return None, {"error": "Meshy API key is not given"}
        return api_key, None

    def create_meshy_job(self, text_prompt=None, images=None, preview_task_id=None,
                         ai_model=None, options=None):
        """Submit a Meshy task; returns {"task_id", "kind"} to pass to poll/import.

        text_prompt -> Text to 3D preview (mesh only); preview_task_id of a
        SUCCEEDED preview -> Text to 3D refine (textured); 1 image -> Image to 3D;
        2-4 images -> Multi-Image to 3D. Images are URLs, data URIs or local paths.
        """
        api_key, error = self._meshy_ready()
        if error:
            return error
        try:
            kind, body = build_meshy_request(
                text_prompt, images, preview_task_id,
                ai_model or bpy.context.scene.dshbb_meshy_ai_model, options,
            )
            return {"task_id": submit_meshy_task(api_key, kind, body), "kind": kind}
        except Exception as exc:
            return {"error": str(exc)}

    def poll_meshy_job_status(self, task_id, kind="text-to-3d"):
        """One status read: status, progress, done, and glb_url or error."""
        api_key, error = self._meshy_ready()
        if error:
            return error
        try:
            return get_meshy_task(api_key, kind, task_id)
        except Exception as exc:
            return {"error": str(exc)}

    def import_generated_asset_meshy(self, task_id, name, kind="text-to-3d"):
        """Download the GLB of a SUCCEEDED Meshy task and import it into the scene."""
        api_key, error = self._meshy_ready()
        if error:
            return {"succeed": False, **error}
        temp_path = None
        try:
            task = get_meshy_task(api_key, kind, task_id)
            if task["status"] != "SUCCEEDED":
                raise MeshyError("Meshy task is %s, not SUCCEEDED%s" % (
                    task["status"], ": " + task["error"] if task.get("error") else ""))
            if not task.get("glb_url"):
                raise MeshyError("Meshy task succeeded without a GLB URL")
            handle, temp_path = tempfile.mkstemp(prefix="meshy_", suffix=".glb")
            os.close(handle)
            download_meshy_asset(task["glb_url"], temp_path)

            before = set(bpy.data.objects)
            obj = clean_imported_glb(filepath=temp_path, mesh_name=name)
            if obj is None:
                # Not a single-mesh GLB: keep everything that was imported.
                return {"succeed": True,
                        "objects": sorted(o.name for o in set(bpy.data.objects) - before)}
            result = {
                "succeed": True,
                "name": obj.name,
                "type": obj.type,
                "location": [obj.location.x, obj.location.y, obj.location.z],
                "rotation": [obj.rotation_euler.x, obj.rotation_euler.y, obj.rotation_euler.z],
                "scale": [obj.scale.x, obj.scale.y, obj.scale.z],
            }
            if obj.type == "MESH":
                result["world_bounding_box"] = self._get_aabb(obj)
            return result
        except Exception as exc:
            return {"succeed": False, "error": str(exc)}
        finally:
            if temp_path and os.path.exists(temp_path):
                os.unlink(temp_path)
