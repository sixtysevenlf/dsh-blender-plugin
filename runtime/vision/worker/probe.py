"""One-shot, read-only DNN availability probe for the DSH host.

The host (src/host/dnn-probe.ts) resolves an interpreter and runs this file as
`python -B probe.py`, writes one JSON request on stdin and reads one JSON
response from stdout. It is NOT the resident vision worker: it must not start
the worker, load an ONNX file, create an inference session, allocate a GPU,
touch the network, install packages, or write anything (runtime files, model
directory, __pycache__).

Request:
  {"candidate": {"features":{"dnn":bool},
                 "vision":{"python":str,"venv":str,"model":str},
                 "dnn":{"backend":"opencv"|"onnxruntime","device":"cpu"|"auto"|"gpu"}},
   "home": str, "modelsDir": str, "workerDir": str}

Response:
  {"ok": bool, "checks":[{"id","label","status":"pass"|"warn"|"fail","detail","fix"}],
   "summary":{"pass":int,"warn":int,"fail":int}, "elapsedMs": int, "candidate": object}

`ok` means there is no fail. Missing models (or DNN disabled) are warnings and
must not block saving; a missing interpreter module, a required import or an
explicit GPU request without a provider are failures.
"""
from __future__ import annotations

import json
import os
import sys
import time
from collections.abc import Mapping
from typing import Iterable, cast

from protocol import VisionError

sys.dont_write_bytecode = True

PY_MIN = (3, 11)
PY_MAX = (3, 13)
DOC_URL = (
    "https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/"
    "docs/vision-custom-backend.md"
)


def check(checks, cid, label, status, detail, fix="", code=None, details=None):
    item = {"id": cid, "label": label, "status": status, "detail": detail, "fix": fix}
    if code is not None:
        item["code"] = code
    if details is not None:
        item["details"] = details
    checks.append(item)


def summarize(checks):
    out = {"pass": 0, "warn": 0, "fail": 0}
    for item in checks:
        out[item["status"]] = out.get(item["status"], 0) + 1
    return out


def version_tuple(version_info):
    return (version_info[0], version_info[1])


def import_version(module_name):
    try:
        module = __import__(module_name)
    except BaseException as exc:  # a broken install can raise more than ImportError
        return None, str(exc)
    return str(getattr(module, "__version__", "") or "unknown"), ""


def safe_relative_path(base, rel):
    """Return (absolute_real_path, error). A readable path must stay under base."""
    if not isinstance(rel, str) or not rel.strip():
        return None, "路径为空"
    if os.path.isabs(rel) or "://" in rel:
        return None, "必须是 models 目录内的相对路径，不能是绝对路径或 URL"
    norm = os.path.normpath(rel)
    if norm == ".." or norm.startswith(".." + os.sep) or norm.startswith("../"):
        return None, "路径不能包含 .."
    base_real = os.path.realpath(base)
    full = os.path.realpath(os.path.join(base_real, norm))
    try:
        inside = os.path.commonpath([base_real, full]) == base_real
    except ValueError:
        inside = False
    if not inside:
        return None, "解析后的路径逃出了 models 目录（symlink？）"
    return full, ""


def yaml_top_level_keys(path):
    keys = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                line = line.rstrip("\r\n")
                if not line or line[0] in " \t#%":
                    continue
                if line in ("---", "..."):
                    continue
                if ":" in line:
                    key = line.split(":", 1)[0].strip()
                    if key:
                        keys.append(key)
    except OSError:
        return keys
    return keys


def validate_models_yml(cv2, models_dir, model_id, checks, dnn_enabled=True):
    yml = os.path.join(models_dir, "models.yml")

    def record(status, detail, fix=""):
        """Degrade a model-entry failure to warn when DNN is disabled.

        A broken models.yml must never block saving unrelated settings when
        features.dnn is off; the failure is still reported, just as a warning.
        """
        if status == "fail" and not dnn_enabled:
            return "warn", detail + "（features.dnn=false：仅警告，不阻塞保存）", fix
        return status, detail, fix

    if not os.path.isfile(yml):
        check(
            checks,
            "models_yml",
            "models.yml",
            "warn",
            "未找到 models.yml；可参考文档添加条目",
            "在 models 目录创建 models.yml，字段见 " + DOC_URL,
        )
        return None
    try:
        storage = cv2.FileStorage(yml, cv2.FILE_STORAGE_READ)
        opened = storage.isOpened()
    except BaseException as exc:
        status, detail, fix = record("fail", "解析失败: " + str(exc), "修复 YAML 语法后重试")
        check(checks, "models_yml", "models.yml", status, detail, fix)
        return None
    if not opened:
        status, detail, fix = record("fail", "cv.FileStorage 无法打开", "修复 YAML 语法后重试")
        check(checks, "models_yml", "models.yml", status, detail, fix)
        try:
            storage.release()
        except BaseException:
            pass
        return None
    keys = []
    try:
        getter = getattr(storage, "getNodeNames", None)
        if callable(getter):
            raw_keys = cast(Iterable[object], getter())
            keys = [str(k) for k in raw_keys]
    except BaseException:
        keys = []
    if not keys:
        keys = yaml_top_level_keys(yml)
    check(
        checks,
        "models_yml",
        "models.yml",
        "pass",
        "OpenCV FileStorage 解析成功；模型 id: " + (", ".join(keys[:20]) if keys else "(空)"),
    )
    if not model_id:
        return storage
    if model_id not in keys:
        check(
            checks,
            "vision_model",
            "vision.model",
            "warn",
            "models.yml 中没有 " + repr(model_id) + " 条目",
            "添加 " + repr(model_id) + " 条目，或把 vision.model 改成已配置的 id",
        )
        storage.release()
        return None
    node = None
    details = []
    status = "pass"
    fix = ""
    try:
        # OpenCV 4.x has no FileStorage.get(); getNode works on 4.x and 5.x and returns
        # a FileNode view (the storage must stay alive until the node is released).
        node = storage.getNode(model_id)
        if node is None or node.empty() or node.isNone():
            status = "fail"
            details.append("条目为空或无法用 getNode 读取")
        else:
            for field in ("model", "width", "height", "postprocessing"):
                child = node.getNode(field)
                if child is None or child.empty() or child.isNone():
                    status = "fail"
                    details.append("缺字段 " + field)
            if status == "pass":
                model_rel = node.getNode("model").string()
                width = node.getNode("width").real()
                height = node.getNode("height").real()
                post = node.getNode("postprocessing").string()
                labels = ""
                labels_node = node.getNode("labels")
                if labels_node is not None and not labels_node.empty() and not labels_node.isNone():
                    labels = labels_node.string()
                if post != "yolov5":
                    status = "fail"
                    details.append("postprocessing=" + repr(post) + "，本期只支持 yolov5")
                if width <= 0 or height <= 0:
                    status = "fail"
                    details.append("width/height 必须为正数")
                full, error = safe_relative_path(models_dir, model_rel)
                if error:
                    status = "fail"
                    details.append("model: " + error)
                elif not full or not os.path.isfile(full):
                    status = "fail"
                    details.append("model 文件不存在: " + model_rel)
                else:
                    details.append("model=" + model_rel)
                if labels:
                    label_full, label_error = safe_relative_path(models_dir, labels)
                    if label_error:
                        status = "fail"
                        details.append("labels: " + label_error)
                    elif not label_full or not os.path.isfile(label_full):
                        status = "fail"
                        details.append("labels 文件不存在: " + labels)
                    else:
                        try:
                            with open(label_full, "r", encoding="utf-8") as handle:
                                count = len([ln for ln in handle.read().splitlines() if ln.strip()])
                            details.append("labels=" + labels + "(" + str(count) + " 行)")
                            if count == 0:
                                status = "warn"
                                details.append("labels 为空")
                        except OSError as exc:
                            status = "fail"
                            details.append("labels 读取失败: " + str(exc))
    except BaseException as exc:
        status = "fail"
        details.append("读取条目失败: " + exc.__class__.__name__ + ": " + str(exc)[:200])
    finally:
        try:
            storage.release()
        except BaseException:
            pass
    if status != "pass":
        fix = "按 " + DOC_URL + " 的 models.yml 示例修正条目"
    status, detail, fix = record(status, "；".join(details) or "结构有效", fix)
    check(checks, "vision_model", "vision.model 条目", status, detail, fix)
    return None


def _candidate_blocks(candidate):
    features = candidate.get("features") if isinstance(candidate, dict) else {}
    vision = candidate.get("vision") if isinstance(candidate, dict) else {}
    dnn = candidate.get("dnn") if isinstance(candidate, dict) else {}
    return (
        features if isinstance(features, dict) else {},
        vision if isinstance(vision, dict) else {},
        dnn if isinstance(dnn, dict) else {},
    )


def _validate_profile(candidate, checks):
    _features, vision, dnn = _candidate_blocks(candidate)
    backend = str(dnn.get("backend") or "opencv")
    venv = str(vision.get("venv") or dnn.get("venv") or "")
    profile = dnn.get("executionProfile") if "executionProfile" in dnn else vision.get("executionProfile")
    try:
        from runtime_resolution import validate_execution_profile_structure  # noqa: PLC0415

        normalized, kind = validate_execution_profile_structure(
            profile,
            backend=backend,
            venv=venv,
        )
    except VisionError as exc:
        details = dict(exc.details or {})
        check(
            checks,
            "runtime_profile",
            "executionProfile",
            "fail",
            str(exc),
            exc.fix or DOC_URL,
            code=exc.code,
            details=details,
        )
        return None, None
    except BaseException as exc:  # noqa: BLE001 - diagnostic must stay structured
        check(
            checks,
            "runtime_profile",
            "executionProfile",
            "fail",
            "executionProfile 校验失败: " + exc.__class__.__name__ + ": " + str(exc)[:160],
            DOC_URL,
        )
        return None, None
    if kind is None:
        check(
            checks,
            "runtime_profile",
            "executionProfile",
            "pass",
            "未配置 executionProfile（默认/按 backend/device 选择）",
            "",
            details={"configured": False, "kind": None, "optionKeys": []},
        )
        return None, None
    details: dict = {"configured": True, "kind": kind, "optionKeys": []}
    if isinstance(profile, Mapping):
        raw_options = profile.get("options")
        if isinstance(raw_options, Mapping):
            details["optionKeys"] = sorted(str(key) for key in raw_options)
        if kind == "ort-builtin":
            details["provider"] = profile.get("provider")
        elif kind == "ort-plugin":
            details["epName"] = profile.get("epName")
            details["registrationName"] = profile.get("registrationName")
    check(
        checks,
        "runtime_profile",
        "executionProfile",
        "pass",
        "executionProfile 字段有效（仅结构校验，不注册 plugin、不创建 session、不加载模型）",
        "",
        details=details,
    )
    return kind, normalized


def _probe_runtime(candidate, home, models_dir, shared_root, checks):
    _features, vision, dnn = _candidate_blocks(candidate)
    backend = str(dnn.get("backend") or "opencv")
    device = str(dnn.get("device") or "cpu")
    venv = str(vision.get("venv") or dnn.get("venv") or "")
    runtime = dnn.get("runtime") if "runtime" in dnn else vision.get("runtime", "")
    profile = dnn.get("executionProfile") if "executionProfile" in dnn else vision.get("executionProfile")
    config = {
        "backend": backend,
        "device": device,
        "venv": venv,
        "runtime": runtime if isinstance(runtime, str) else "",
        "executionProfile": profile,
        "sharedRoot": shared_root,
        "models_dir": models_dir,
    }
    try:
        from runtime_resolution import resolve_runtime, runtime_projection  # noqa: PLC0415

        resolution = resolve_runtime(config, shared_root=shared_root)
        projection = runtime_projection(resolution)
    except VisionError as exc:
        details = dict(exc.details or {})
        check(
            checks,
            "runtime_resolution",
            "runtime resolution",
            "fail",
            str(exc),
            exc.fix or DOC_URL,
            code=exc.code,
            details=details,
        )
        return
    details = {
        "source": projection.get("source"),
        "backend": projection.get("backend"),
        "engine": projection.get("engine"),
        "target": projection.get("target"),
        "device": projection.get("device"),
        "provider": projection.get("provider"),
        "requestedProviders": projection.get("requestedProviders", []),
        "availableProviders": projection.get("availableProviders", []),
        "evidenceStage": projection.get("evidenceStage"),
        "verified": False,
        "ready": projection.get("ready"),
        "managedTarget": projection.get("managedTarget"),
        "profileKind": projection.get("profileKind"),
        "managed": projection.get("managed"),
    }
    device_used = (projection.get("device") or {}).get("used")
    check(
        checks,
        "runtime_resolution",
        "runtime resolution",
        "pass",
        "执行来源="
        + str(details["source"])
        + "，backend="
        + str(backend)
        + "，target="
        + str(details["target"])
        + "，deviceUsed="
        + str(device_used)
        + "；未执行模型，provider/verified 不虚报。",
        "",
        details=details,
    )


def _probe_models(candidate, models_dir, dnn_enabled, cv2, checks):
    _features, vision, _dnn = _candidate_blocks(candidate)
    formats_available = None
    if cv2 is not None:
        try:
            from inference.format_loaders import available_loaders  # noqa: PLC0415

            formats_available = list(available_loaders(cv2))
        except BaseException:  # noqa: BLE001
            formats_available = None
    legacy_models = []
    if os.path.isdir(models_dir) and os.path.isfile(os.path.join(models_dir, "models.yml")):
        legacy_models = yaml_top_level_keys(os.path.join(models_dir, "models.yml"))
    details = {
        "discovered": 0,
        "valid": [],
        "issues": [],
        "availableFormats": formats_available,
        "legacyModels": legacy_models,
    }
    if not os.path.isdir(models_dir):
        check(
            checks,
            "model_manifest",
            "model manifest",
            "warn",
            "models 目录不存在，无法扫描 model.json manifest",
            "启用 DNN 并放入模型 manifest，或参考 " + DOC_URL,
            details=details,
        )
        return
    try:
        from inference.format_loaders import loader_for  # noqa: PLC0415
        from model_adapters.registry import default_registry  # noqa: PLC0415
        from model_manifest import discover_manifest_candidates, load_catalog_manifests  # noqa: PLC0415

        candidates = discover_manifest_candidates(models_dir)
        details["discovered"] = len(candidates)
        catalog = None
        try:
            catalog = load_catalog_manifests(models_dir)
        except VisionError as exc:
            raw = dict(exc.details or {})
            details["issues"].append(
                {
                    "manifest": raw.get("manifest") or models_dir,
                    "model": raw.get("model") or vision.get("model"),
                    "code": exc.code,
                    "message": exc.message,
                    "field": raw.get("field") or raw.get("field_name") or "manifest",
                    "details": raw,
                }
            )
        if catalog is not None:
            for key, issue in sorted(catalog.issues.items()):
                raw = dict(issue.details or {})
                details["issues"].append(
                    {
                        "manifest": raw.get("manifest") or key,
                        "model": issue.model_id or raw.get("model"),
                        "code": issue.code,
                        "message": issue.message,
                        "field": raw.get("field") or raw.get("field_name") or "manifest",
                        "details": raw,
                    }
                )
            registry = default_registry()
            for model_id in sorted(catalog.manifests):
                descriptor = catalog.manifests[model_id]
                usable = True
                try:
                    registry.resolve_manifest(descriptor)
                except VisionError as exc:
                    usable = False
                    raw = dict(exc.details or {})
                    details["issues"].append(
                        {
                            "manifest": descriptor.manifest_path,
                            "model": model_id,
                            "code": exc.code,
                            "message": exc.message,
                            "field": "adapter",
                            "details": raw,
                        }
                    )
                if cv2 is not None:
                    try:
                        loader_for(cv2, descriptor.format, model_id)
                    except VisionError as exc:
                        usable = False
                        raw = dict(exc.details or {})
                        details["issues"].append(
                            {
                                "manifest": descriptor.manifest_path,
                                "model": model_id,
                                "code": exc.code,
                                "message": exc.message,
                                "field": "format",
                                "details": raw,
                            }
                        )
                if usable:
                    details["valid"].append(
                        {
                            "id": model_id,
                            "format": descriptor.format,
                            "task": descriptor.task,
                            "adapter": {
                                "id": descriptor.adapter_id,
                                "version": descriptor.adapter_version,
                            },
                        }
                    )
        if details["issues"]:
            status = "fail" if dnn_enabled else "warn"
            detail = (
                "发现 "
                + str(details["discovered"])
                + " 个 model.json，"
                + str(len(details["valid"]))
                + " 个有效，"
                + str(len(details["issues"]))
                + " 个问题"
            )
            fix = "修正 model.json/引用文件/资产/adapter/格式问题；详见 details.issues"
        elif details["discovered"]:
            status = "pass"
            detail = (
                "发现 "
                + str(details["discovered"])
                + " 个有效 model.json manifest："
                + ", ".join(item["id"] for item in details["valid"])
            )
            fix = ""
        else:
            status = "warn"
            detail = "未发现 model.json manifest；legacy models.yml 单独校验"
            fix = "如需通用模型，添加 model.json manifest；见 " + DOC_URL
    except VisionError as exc:
        raw = dict(exc.details or {})
        details["issues"].append(
            {
                "manifest": raw.get("manifest") or models_dir,
                "model": raw.get("model"),
                "code": exc.code,
                "message": exc.message,
                "field": raw.get("field") or raw.get("field_name") or "manifest",
                "details": raw,
            }
        )
        status = "fail" if dnn_enabled else "warn"
        detail = "model manifest 诊断失败：" + str(exc)
        fix = exc.fix or DOC_URL
    except BaseException as exc:  # noqa: BLE001
        status = "fail" if dnn_enabled else "warn"
        detail = "model manifest 诊断异常: " + exc.__class__.__name__ + ": " + str(exc)[:160]
        fix = "检查 model.json 与引用文件；这是只读诊断，不加载模型"
    check(checks, "model_manifest", "model manifest", status, detail, fix, details=details)


def probe(candidate, home, models_dir, worker_dir, shared_root=None):
    checks = []
    started = time.time()
    features = candidate.get("features") if isinstance(candidate, dict) else {}
    vision = candidate.get("vision") if isinstance(candidate, dict) else {}
    dnn = candidate.get("dnn") if isinstance(candidate, dict) else {}
    features = features if isinstance(features, dict) else {}
    vision = vision if isinstance(vision, dict) else {}
    dnn = dnn if isinstance(dnn, dict) else {}

    # The host normally adds feature/env-lock checks; keep a safe fallback so a
    # stand-alone invocation still reports the flag.
    if not features:
        features = {"dnn": False}

    major_minor = version_tuple(sys.version_info)
    if PY_MIN <= major_minor <= PY_MAX:
        check(checks, "python", "解释器版本", "pass", sys.version.split()[0] + " (" + sys.executable + ")")
    else:
        check(
            checks,
            "python",
            "解释器版本",
            "fail",
            sys.version.split()[0],
            "使用 Python 3.11–3.13；当前解释器不在支持范围",
        )

    cv2 = None
    cv_version, cv_error = import_version("cv2")
    if cv_version is None:
        check(checks, "import_cv2", "import cv2", "fail", cv_error, "在该 venv 安装 opencv-python-headless；见 " + DOC_URL)
    else:
        import cv2 as cv2  # type: ignore[no-redef]
        check(checks, "import_cv2", "import cv2", "pass", cv_version)

    np_version, np_error = import_version("numpy")
    if np_version is None:
        check(checks, "import_numpy", "import numpy", "fail", np_error, "在该 venv 安装 numpy")
    else:
        check(checks, "import_numpy", "import numpy", "pass", np_version)

    backend = str(dnn.get("backend") or "opencv")
    device = str(dnn.get("device") or "cpu")
    resolved_shared = shared_root
    if not resolved_shared:
        parent = os.path.dirname(os.path.abspath(models_dir))
        resolved_shared = os.path.dirname(parent) if os.path.basename(parent) == "vision" else home
    profile_kind, normalized_profile = _validate_profile(candidate, checks)
    _probe_runtime(candidate, home, models_dir, resolved_shared, checks)
    if backend == "onnxruntime":
        ort_version, ort_error = import_version("onnxruntime")
        if ort_version is None:
            check(
                checks,
                "import_onnxruntime",
                "import onnxruntime",
                "fail",
                ort_error,
                "在自定义 venv 安装 onnxruntime（或对应平台的 onnxruntime-gpu/directml）；见 " + DOC_URL,
            )
        else:
            check(checks, "import_onnxruntime", "import onnxruntime", "pass", ort_version)
            discovery = None
            try:
                import onnxruntime as ort  # type: ignore[no-redef]

                from inference.providers import discover_providers

                discovery = discover_providers(ort)
            except BaseException as exc:
                check(
                    checks,
                    "ort_providers",
                    "ONNX Runtime providers",
                    "fail",
                    str(exc),
                    "重装 onnxruntime / 检查 CUDA/cuDNN 版本",
                )
            if discovery is not None:
                providers = list(discovery.names())
                accelerators = discovery.accelerator_names()
                if profile_kind == "ort-plugin":
                    check(
                        checks,
                        "ort_providers",
                        "providers × device",
                        "pass",
                        "ort-plugin profile 仅做结构与库存在校验；probe 不注册/不实例化 plugin，实际 provider 由 worker session 真实验证。",
                        "",
                        details={
                            "kind": "ort-plugin",
                            "registrationDeferred": True,
                            "availableProviders": providers,
                        },
                    )
                elif profile_kind == "ort-builtin" and isinstance(normalized_profile, dict):
                    provider = normalized_profile.get("provider")
                    requested = str(provider or "")
                    if requested not in providers:
                        check(
                            checks,
                            "ort_providers",
                            "providers × device",
                            "fail",
                            "显式 ort-builtin provider " + repr(requested) + " 不在实际 provider 列表: " + ", ".join(providers),
                            "安装对应 onnxruntime 构建，或改成实际列出的 provider",
                            code="dnn_device_unavailable",
                            details={
                                "requestedProvider": requested,
                                "availableProviders": providers,
                                "kind": "ort-builtin",
                            },
                        )
                    elif device == "gpu" and requested == "CPUExecutionProvider":
                        check(
                            checks,
                            "ort_providers",
                            "providers × device",
                            "fail",
                            "device=gpu 不能使用显式 CPUExecutionProvider；不会静默接受 CPU",
                            "选择实际加速 provider，或把 device 改为 cpu",
                            code="dnn_device_unavailable",
                            details={
                                "requestedProvider": requested,
                                "availableProviders": providers,
                                "device": device,
                                "kind": "ort-builtin",
                            },
                        )
                    else:
                        check(
                            checks,
                            "ort_providers",
                            "providers × device",
                            "pass",
                            "显式 ort-builtin provider=" + requested + "（available/advertised，未创建 session，verified=false）",
                            "",
                            details={
                                "requestedProvider": requested,
                                "availableProviders": providers,
                                "evidenceStage": "advertised",
                                "verified": False,
                                "kind": "ort-builtin",
                            },
                        )
                elif device == "cpu":
                    ok = "CPUExecutionProvider" in providers
                    check(
                        checks,
                        "ort_providers",
                        "providers × device",
                        "pass" if ok else "fail",
                        "可用 providers: " + (", ".join(providers) or "(none)"),
                        "" if ok else "该 onnxruntime 构建缺少 CPUExecutionProvider",
                    )
                elif device == "gpu":
                    check(
                        checks,
                        "ort_providers",
                        "providers × device",
                        "pass" if accelerators else "fail",
                        "加速 providers: "
                        + (", ".join(accelerators) or "(none)")
                        + "；全部: "
                        + ", ".join(providers),
                        ""
                        if accelerators
                        else "device=gpu 但没有已知加速 provider（未知名称不按 GPU 处理）；改装 onnxruntime-gpu/directml 或显式 profile，或改成 auto/cpu",
                    )
                else:  # auto
                    if accelerators:
                        check(
                            checks,
                            "ort_providers",
                            "providers × device",
                            "pass",
                            "auto 将使用 " + ", ".join(accelerators),
                        )
                    else:
                        check(
                            checks,
                            "ort_providers",
                            "providers × device",
                            "warn",
                            "auto 没有已知加速 provider，将回退 CPU：" + ", ".join(providers),
                            "如需 GPU，安装对应平台的 onnxruntime-gpu/directml；否则保持 auto 或 cpu",
                        )
    else:
        check(
            checks,
            "import_onnxruntime",
            "import onnxruntime",
            "pass",
            "backend=opencv，不需要也未导入 onnxruntime",
        )

    # Worker package / protocol importability. Importing protocol must stay
    # side-effect free; never import main.py (it can start the worker).
    protocol = None
    if os.path.isdir(worker_dir):
        sys.path.insert(0, worker_dir)
        try:
            import protocol as protocol  # type: ignore[no-redef]

            version = getattr(protocol, "PROTOCOL_VERSION", None)
            has_frame = getattr(protocol, "MAX_FRAME_BYTES", None)
            detail = "worker/protocol.py 可导入"
            if version is not None:
                detail += "；PROTOCOL_VERSION=" + str(version)
            if has_frame is not None:
                detail += "；MAX_FRAME_BYTES=" + str(has_frame)
            status = "pass" if (version is not None or has_frame is not None) else "warn"
            check(checks, "worker_protocol", "worker 模块/协议", status, detail, "" if status == "pass" else "worker/protocol.py 缺少版本/帧上限常量，请重新安装插件")
        except BaseException as exc:
            check(checks, "worker_protocol", "worker 模块/协议", "fail", str(exc), "插件安装不完整；重新安装/更新插件")
        finally:
            if sys.path and sys.path[0] == worker_dir:
                sys.path.pop(0)
    else:
        check(checks, "worker_protocol", "worker 模块/协议", "fail", "worker 目录不存在: " + worker_dir, "插件安装不完整")

    onnx_files = []
    if not os.path.isdir(models_dir):
        check(
            checks,
            "models_dir",
            "models 目录",
            "warn",
            "目录不存在: " + models_dir,
            "启用 DNN 并下载预设，或把模型与 models.yml 放进该目录",
        )
    else:
        check(checks, "models_dir", "models 目录", "pass", models_dir)
        for root, _dirs, files in os.walk(models_dir):
            for name in files:
                if name.lower().endswith(".onnx"):
                    onnx_files.append(os.path.join(root, name))
        if onnx_files:
            check(checks, "onnx_count", "ONNX 模型", "pass", str(len(onnx_files)) + " 个 .onnx")
        else:
            check(checks, "onnx_count", "ONNX 模型", "warn", "目录内没有任何 .onnx", "下载预设或放入自己的 ONNX（见 " + DOC_URL + "）")
        if cv2 is not None:
            validate_models_yml(
                cv2,
                models_dir,
                str(vision.get("model") or ""),
                checks,
                dnn_enabled=bool(features.get("dnn")),
            )
        else:
            check(checks, "models_yml", "models.yml", "fail", "缺少 cv2，无法用 cv.FileStorage 解析", "先修复 import cv2")
    _probe_models(candidate, models_dir, bool(features.get("dnn")), cv2, checks)
    return checks, started


def main():
    started = time.time()
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except BaseException as exc:
        print(json.dumps({"ok": False, "error": "invalid_request: " + str(exc)}))
        return 2
    candidate = payload.get("candidate") if isinstance(payload, dict) else {}
    home = str(payload.get("home") or "")
    models_dir = str(payload.get("modelsDir") or os.path.join(home, "vision", "models"))
    worker_dir = str(payload.get("workerDir") or os.path.dirname(os.path.abspath(__file__)))
    shared_root = payload.get("sharedRoot") if isinstance(payload, dict) else None
    try:
        checks, _ = probe(
            candidate if isinstance(candidate, dict) else {},
            home,
            models_dir,
            worker_dir,
            str(shared_root) if isinstance(shared_root, str) and shared_root else None,
        )
    except BaseException as exc:
        # The probe is a one-shot diagnostic: it must always emit parseable JSON,
        # even for an unexpected failure (or features.dnn=false).
        checks = [
            {
                "id": "probe",
                "label": "probe",
                "status": "fail",
                "detail": "probe failed: " + exc.__class__.__name__ + ": " + str(exc)[:300],
                "fix": "重新安装插件后重试；这是 probe 自身错误，不是配置错误。",
            }
        ]
    summary = summarize(checks)
    result = {
        "ok": summary["fail"] == 0,
        "checks": checks,
        "summary": summary,
        "elapsedMs": int((time.time() - started) * 1000),
        "candidate": candidate if isinstance(candidate, dict) else {},
    }
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    sys.stdout.write("\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
