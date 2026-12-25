# -*- coding: utf-8 -*-
"""OpenCV DNN format loader table.

Formats are declared in model manifests and loaded only through the loader
registered for the fixed OpenCV build in use. A format whose loader function is
absent from ``cv2.dnn`` is reported unsupported; nothing guesses a loader from
the file extension and no format is marked verified without real model evidence.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from protocol import VisionError


@dataclass(frozen=True)
class FormatLoader:
    format: str
    function_name: str
    required_roles: tuple[str, ...]
    optional_roles: tuple[str, ...] = ()
    requires_target_backend: str | None = None

    def available(self, cv2: Any) -> bool:
        dnn = getattr(cv2, "dnn", None)
        function: Callable[..., Any] | None = getattr(dnn, self.function_name, None)
        if not callable(function):
            return False
        if self.requires_target_backend is not None:
            backend = getattr(dnn, self.requires_target_backend, None)
            if backend is None:
                return False
            # Querying getAvailableTargets(IE) crashes CPU-only OpenCV wheels
            # (both 4.x and pinned 5.0), so use the build configuration string
            # instead; the official pip wheel has no IE/OpenVINO backend.
            build_info = getattr(cv2, "getBuildInformation", None)
            if not callable(build_info):
                return False
            try:
                text = str(build_info()).lower()
            except Exception:
                return False
            return "openvino" in text or "inference engine" in text
        return True

    def read_net(self, cv2: Any, descriptor: Any, *, engine_id: int | None = None) -> Any:
        files = dict(getattr(descriptor, "files", {}) or {})
        for role in self.required_roles:
            if role not in files:
                raise VisionError(
                    "vision_model_unconfigured",
                    "config",
                    "format "
                    + self.format
                    + " requires the "
                    + repr(role)
                    + " file role",
                    fix="Declare files." + role + " in the model manifest.",
                    retryable=False,
                    details={
                        "model": getattr(descriptor, "id", None),
                        "format": self.format,
                        "field": "files." + role,
                        "requiredRoles": list(self.required_roles),
                    },
                )
        function = getattr(getattr(cv2, "dnn", None), self.function_name, None)
        if not callable(function):
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "OpenCV DNN in this build has no loader for format " + repr(self.format),
                retryable=False,
                details={
                    "model": getattr(descriptor, "id", None),
                    "format": self.format,
                    "backend": "opencv",
                    "availableFormats": list(available_loaders(cv2)),
                },
            )
        if self.format == "opencv-ir":
            args = [files["model"], files["weights"]]
        elif self.format == "tensorflow":
            if engine_id is not None:
                args = [files["model"], files.get("config", ""), engine_id]
            else:
                args = [files["model"]]
                if "config" in files:
                    args.append(files["config"])
        else:
            args = [files["model"]]
            if engine_id is not None:
                args.append(engine_id)
        backend_name = getattr(getattr(cv2, "dnn", None), "DNN_BACKEND_OPENCV", None)
        try:
            return function(*args)
        except VisionError:
            raise
        except BaseException as exc:
            message = str(exc).splitlines()[0][:300] if str(exc) else exc.__class__.__name__
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "OpenCV cannot load this "
                + self.format
                + " model: "
                + message,
                fix="Re-export the model for the pinned OpenCV 5.0 DNN loaders or pick a verified format.",
                retryable=False,
                details={
                    "model": getattr(descriptor, "id", None),
                    "format": self.format,
                    "backend": "opencv",
                    "backendId": backend_name,
                    "loader": self.function_name,
                    "message": message,
                    "exceptionType": exc.__class__.__name__,
                },
            ) from exc


LOADERS: dict[str, FormatLoader] = {
    "onnx": FormatLoader("onnx", "readNetFromONNX", ("model",)),
    "tflite": FormatLoader("tflite", "readNetFromTFLite", ("model",)),
    "tensorflow": FormatLoader(
        "tensorflow",
        "readNetFromTensorflow",
        ("model",),
        optional_roles=("config",),
    ),
    "opencv-ir": FormatLoader(
        "opencv-ir",
        "readNetFromModelOptimizer",
        ("model", "weights"),
        requires_target_backend="DNN_BACKEND_INFERENCE_ENGINE",
    ),
}


def available_loaders(cv2: Any) -> tuple[str, ...]:
    return tuple(name for name, loader in LOADERS.items() if loader.available(cv2))


def loader_for(cv2: Any, fmt: Any, model_id: str | None = None) -> FormatLoader:
    if isinstance(fmt, str) and fmt in LOADERS:
        loader = LOADERS[fmt]
        if loader.available(cv2):
            return loader
    raise VisionError(
        "vision_model_unsupported",
        "config",
        "OpenCV DNN in this build cannot load format " + repr(fmt),
        fix="Use a declared format supported by the pinned OpenCV DNN build (see availableFormats).",
        retryable=False,
        details={
            "model": model_id,
            "format": fmt,
            "backend": "opencv",
            "availableFormats": list(available_loaders(cv2)),
        },
    )
