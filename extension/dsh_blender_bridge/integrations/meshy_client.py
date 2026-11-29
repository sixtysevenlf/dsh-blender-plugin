""" Meshy endpoints, request bodies and task polling (https://docs.meshy.ai). """

import base64
import mimetypes
import os

import requests

MESHY_API_BASE = "https://api.meshy.ai"
MESHY_TASK_PATHS = {
    "text-to-3d": "/openapi/v2/text-to-3d",
    "image-to-3d": "/openapi/v1/image-to-3d",
    "multi-image-to-3d": "/openapi/v1/multi-image-to-3d",
}
MESHY_TERMINAL_STATUSES = ("SUCCEEDED", "FAILED", "CANCELED")
MESHY_MAX_IMAGES = 4


class MeshyError(Exception):
    """A Meshy request or task failed; the message is safe to show the user."""


def meshy_image_ref(image):
    """Return an image reference Meshy accepts: an http(s) URL or data URI as-is,
    a local file path encoded as a base64 data URI."""
    if image.startswith(("http://", "https://", "data:")):
        return image
    if not os.path.isfile(image):
        raise MeshyError("Image is neither a URL, a data URI nor a local file: %s" % image)
    mime = mimetypes.guess_type(image)[0] or "image/png"
    with open(image, "rb") as handle:
        encoded = base64.b64encode(handle.read()).decode("ascii")
    return "data:%s;base64,%s" % (mime, encoded)


def build_meshy_request(text_prompt=None, images=None, preview_task_id=None,
                        ai_model=None, options=None):
    """Pick the Meshy task kind from the inputs and build its request body.

    preview_task_id -> Text to 3D refine (texture a finished preview);
    1 image -> Image to 3D; 2-4 images -> Multi-Image to 3D;
    text_prompt only -> Text to 3D preview (untextured mesh).
    """
    images = list(images or [])
    if preview_task_id:
        kind, body = "text-to-3d", {"mode": "refine", "preview_task_id": preview_task_id}
    elif len(images) == 1:
        kind, body = "image-to-3d", {"image_url": meshy_image_ref(images[0])}
    elif images:
        if len(images) > MESHY_MAX_IMAGES:
            raise MeshyError("Meshy accepts at most %d images" % MESHY_MAX_IMAGES)
        kind, body = "multi-image-to-3d", {"image_urls": [meshy_image_ref(i) for i in images]}
    elif text_prompt:
        kind, body = "text-to-3d", {"mode": "preview", "prompt": text_prompt}
    else:
        raise MeshyError("Give text_prompt, images, or preview_task_id")
    if ai_model:
        body["ai_model"] = ai_model
    body.update(options or {})
    return kind, body


def _auth_headers(api_key):
    return {"Authorization": "Bearer %s" % api_key}


def _json_or_error(response, what):
    try:
        data = response.json()
    except ValueError:
        data = {}
    if not response.ok:
        message = data.get("message") if isinstance(data, dict) else None
        raise MeshyError("Meshy %s failed: HTTP %d %s"
                         % (what, response.status_code, message or response.reason or ""))
    return data


def submit_meshy_task(api_key, kind, body):
    """POST one Meshy task and return its id."""
    response = requests.post(
        MESHY_API_BASE + MESHY_TASK_PATHS[kind],
        headers=_auth_headers(api_key),
        json=body,
        timeout=60,
    )
    data = _json_or_error(response, "submit")
    task_id = data.get("result") if isinstance(data, dict) else None
    if not task_id:
        raise MeshyError("Meshy submit returned no task id")
    return task_id


def summarize_meshy_task(kind, task):
    """Reduce a Meshy task object to the fields a caller needs to poll and import."""
    status = str(task.get("status") or "").upper()
    summary = {
        "task_id": task.get("id"),
        "kind": kind,
        "status": status,
        "progress": task.get("progress"),
        "done": status in MESHY_TERMINAL_STATUSES,
    }
    if status == "SUCCEEDED":
        summary["glb_url"] = (task.get("model_urls") or {}).get("glb")
    elif status in ("FAILED", "CANCELED"):
        summary["error"] = (task.get("task_error") or {}).get("message") or status.lower()
    return summary


def get_meshy_task(api_key, kind, task_id):
    """GET one Meshy task and return its summary."""
    response = requests.get(
        "%s%s/%s" % (MESHY_API_BASE, MESHY_TASK_PATHS[kind], task_id),
        headers=_auth_headers(api_key),
        timeout=30,
    )
    return summarize_meshy_task(kind, _json_or_error(response, "status"))


def download_meshy_asset(url, filepath):
    """Download a result file. Asset URLs are pre-signed: no API key is sent."""
    response = requests.get(url, stream=True, timeout=120)
    response.raise_for_status()
    with open(filepath, "wb") as handle:
        for chunk in response.iter_content(chunk_size=8192):
            handle.write(chunk)
    return filepath
