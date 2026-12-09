""" Meshy API v2 endpoints, request bodies and task reads (https://docs.meshy.ai/api/v2). """

import base64
import mimetypes
import os

import requests

MESHY_API_BASE = "https://api.meshy.ai"
MESHY_TASK_PATHS = {
    "text-to-3d": "/openapi/v2/text-to-3d",
    "image-to-3d": "/openapi/v2/image-to-3d",
    "multi-image-to-3d": "/openapi/v2/multi-image-to-3d",
}
# v2 reads every task type on one route.
MESHY_TASKS_PATH = "/openapi/v2/tasks"
MESHY_TERMINAL_STATUSES = ("SUCCEEDED", "FAILED", "CANCELED")
MESHY_MAX_IMAGES = 4
# Texture models; Meshy 6 Lite geometry pairs with the Meshy 6 Lite texture, every
# other geometry model with Meshy 7 (PBR maps, up to 8K).
MESHY_DEFAULT_TEXTURE_MODEL = "meshy-7"
MESHY_LITE_TEXTURE_MODEL = "meshy-6-lite"
# task_error.type values that a new attempt can fix without changing the input.
MESHY_TRANSIENT_TASK_ERRORS = ("timeout", "service_unavailable", "server_error")


class MeshyError(Exception):
    """A Meshy request or task failed; the message is safe to show the user.

    `code` is Meshy's v2 error code (or ""), `retryable` says whether the same
    request can succeed later (429, 5xx, network), `retry_after` is the
    `Retry-After` header in seconds when Meshy sent one.
    """

    def __init__(self, message, code="", status=None, retryable=False, retry_after=None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.retryable = retryable
        self.retry_after = retry_after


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


def default_texture_model(ai_model):
    """The texture model that matches a geometry model."""
    return MESHY_LITE_TEXTURE_MODEL if ai_model == "meshy-6-lite" else MESHY_DEFAULT_TEXTURE_MODEL


def build_meshy_request(text_prompt=None, images=None, ai_model=None, texture_model=None,
                        options=None):
    """Pick the Meshy task kind from the inputs and build its request body.

    Every kind makes a textured model in one task (`should_texture` with
    `texture_model`): text_prompt -> Text to 3D; 1 image -> Image to 3D;
    2-4 images -> Multi-Image to 3D. `options` adds or overrides API fields,
    for example `{"should_texture": False}` for the mesh only.
    """
    images = list(images or [])
    if len(images) == 1:
        kind, body = "image-to-3d", {"image_url": meshy_image_ref(images[0])}
    elif images:
        if len(images) > MESHY_MAX_IMAGES:
            raise MeshyError("Meshy accepts at most %d images" % MESHY_MAX_IMAGES)
        kind, body = "multi-image-to-3d", {"image_urls": [meshy_image_ref(i) for i in images]}
    elif text_prompt:
        kind, body = "text-to-3d", {"prompt": text_prompt}
    else:
        raise MeshyError("Give text_prompt or images")
    if ai_model:
        body["ai_model"] = ai_model
    body.update({
        "should_texture": True,
        "texture_model": texture_model or default_texture_model(ai_model),
        "enable_pbr": True,
    })
    body.update(options or {})
    return kind, body


def _auth_headers(api_key):
    return {"Authorization": "Bearer %s" % api_key}


def _retry_after(response):
    headers = getattr(response, "headers", None) or {}
    try:
        value = float(headers.get("Retry-After"))
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


def _describe_error(status, code, message, retry_after):
    """A user-facing sentence for a v2 request error, by HTTP status and code."""
    what = "HTTP %d%s%s" % (status, " " + code if code else "", ": " + message if message else "")
    if status == 401:
        return "Meshy rejected the API key (%s)" % what
    if status == 402:
        why = {
            "insufficient_credits": "the account does not have enough credits",
            "credit_limit_reached": "a member, workspace or API key credit limit was reached",
            "plan_upgrade_required": "the account's plan does not allow this request",
        }.get(code, "the account is out of credits, reached a credit limit, or its plan "
                    "does not allow API tasks")
        return "Meshy refused the task (%s): %s" % (what, why)
    if code.startswith("moderation_blocked") and code != "moderation_blocked_ip_filtering":
        return ("Meshy's content moderation blocked the prompt or image (%s); "
                "change the input and try again" % what)
    if status == 403:
        why = {
            "ip_not_authorized": "the request came from an address outside the API key's IP allowlist",
            "moderation_blocked_ip_filtering": "your organization's IP filtering blocked the input",
            "plan_upgrade_required": "the account's plan does not allow this request",
        }.get(code, "the account is not allowed to make this request")
        return "Meshy refused the request (%s): %s" % (what, why)
    if status == 429:
        if code == "pending_task_limit_reached":
            return ("Too many of your Meshy tasks are queued or running (%s); "
                    "wait for one to finish, then retry" % what)
        if code == "concurrent_task_limit_reached":
            return ("Meshy's limit for tasks running without credits was reached (%s); "
                    "wait for a task to finish, or add credits" % what)
        wait = ("wait %ds and retry" % round(retry_after) if retry_after is not None
                else "wait a moment and retry")
        return "Meshy rate limit reached (%s); %s" % (what, wait)
    return "Meshy request failed (%s)" % what


def _json_or_error(response):
    try:
        data = response.json()
    except ValueError:
        data = None
    if not response.ok:
        error = data if isinstance(data, dict) else {}
        code = error.get("code") if isinstance(error.get("code"), str) else ""
        message = error.get("message") if isinstance(error.get("message"), str) else ""
        retry_after = _retry_after(response)
        status = response.status_code
        raise MeshyError(
            _describe_error(status, code, message[:300] or (response.reason or ""), retry_after),
            code=code,
            status=status,
            # Only rate limits and server errors are worth another try.
            retryable=status == 429 or status >= 500,
            retry_after=retry_after,
        )
    if not isinstance(data, dict):
        raise MeshyError("Meshy returned a response that is not a JSON object")
    return data


def submit_meshy_task(api_key, kind, body):
    """POST one Meshy task; return (task id, seconds to wait before the first read or None)."""
    try:
        response = requests.post(
            MESHY_API_BASE + MESHY_TASK_PATHS[kind],
            headers=_auth_headers(api_key),
            json=body,
            timeout=60,
        )
    except Exception as exc:  # transport failure: DNS, TLS, timeout, reset
        raise MeshyError("Could not reach Meshy (%s)" % exc, retryable=True) from exc
    data = _json_or_error(response)
    # v2 returns the task object; Text to 3D also repeats the id in `result`.
    task_id = data.get("id") or data.get("result")
    if not task_id:
        raise MeshyError("Meshy submit returned no task id")
    return task_id, _retry_after(response)


def summarize_meshy_task(task, retry_after=None):
    """Reduce a v2 task object to the fields a caller needs to poll and import."""
    status = str(task.get("status") or "").upper()
    summary = {
        "task_id": task.get("id"),
        "kind": task.get("type"),
        "status": status,
        "progress": task.get("progress"),
        "done": status in MESHY_TERMINAL_STATUSES,
    }
    if not summary["done"]:
        # Meshy's suggested wait before the next read (5 s when it sends none).
        summary["retry_after"] = retry_after if retry_after is not None else 5
    if status == "SUCCEEDED":
        output = task.get("output") or {}
        summary["glb_url"] = (output.get("model_urls") or {}).get("glb")
        summary["thumbnail_url"] = output.get("thumbnail_url")
        summary["consumed_credits"] = task.get("consumed_credits")
    elif status in ("FAILED", "CANCELED"):
        task_error = task.get("task_error") or {}
        summary["error"] = task_error.get("message") or status.lower()
        summary["error_type"] = task_error.get("type")
        summary["retryable"] = task_error.get("type") in MESHY_TRANSIENT_TASK_ERRORS
    return summary


def get_meshy_task(api_key, task_id):
    """GET one Meshy task on the v2 Tasks route and return its summary."""
    try:
        response = requests.get(
            "%s%s/%s" % (MESHY_API_BASE, MESHY_TASKS_PATH, task_id),
            headers=_auth_headers(api_key),
            timeout=30,
        )
    except Exception as exc:  # transport failure: DNS, TLS, timeout, reset
        raise MeshyError("Could not reach Meshy (%s)" % exc, retryable=True) from exc
    return summarize_meshy_task(_json_or_error(response), _retry_after(response))


def download_meshy_asset(url, filepath):
    """Download a result file. Asset URLs are pre-signed: no API key is sent."""
    response = requests.get(url, stream=True, timeout=120)
    response.raise_for_status()
    with open(filepath, "wb") as handle:
        for chunk in response.iter_content(chunk_size=8192):
            handle.write(chunk)
    return filepath
