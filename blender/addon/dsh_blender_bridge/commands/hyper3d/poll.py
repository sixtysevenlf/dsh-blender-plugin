""" Hyper3D Rodin generation job polling. """

import bpy
import requests

from ...integrations.hyper3d_client import (
    HYPER3D_FAL_STATUS_URL,
    HYPER3D_MAIN_SITE_STATUS_URL,
)


def poll_rodin_job_status(ctx, subscription_key=None, request_id=None):
    mode = getattr(bpy.context.scene, "dshbb_hyper3d_mode", "")
    if mode == "MAIN_SITE":
        if not subscription_key:
            return {"error": "subscription_key is required for MAIN_SITE"}
        return poll_rodin_job_status_main_site(ctx, subscription_key)
    if mode == "FAL_AI":
        if not request_id:
            return {"error": "request_id is required for FAL_AI"}
        return poll_rodin_job_status_fal_ai(ctx, request_id)
    return "Error: Unknown Hyper3D Rodin mode!"

def poll_rodin_job_status_main_site(ctx, subscription_key: str):
    """Call the job status API to get the job status"""
    api_key = ctx.hyper3d_api_key()
    if not api_key:
        return {"error": "Hyper3D API key is not given"}
    response = requests.post(
        HYPER3D_MAIN_SITE_STATUS_URL,
        headers={
            "Authorization": f"Bearer {api_key}",
        },
        json={
            "subscription_key": subscription_key,
        },
        timeout=30,
    )
    data = response.json()
    return {
        "status_list": [i["status"] for i in data["jobs"]]
    }

def poll_rodin_job_status_fal_ai(ctx, request_id: str):
    """Call the job status API to get the job status"""
    api_key = ctx.hyper3d_api_key()
    if not api_key:
        return {"error": "Hyper3D API key is not given"}
    response = requests.get(
        HYPER3D_FAL_STATUS_URL.format(request_id=request_id),
        headers={
            "Authorization": f"KEY {api_key}",
        },
        timeout=30,
    )
    data = response.json()
    return data
