# -*- coding: utf-8 -*-
"""Controlled, code-constant registry for versioned task adapters."""
from __future__ import annotations

from typing import Any

from model_manifest import ModelDescriptor
from protocol import VisionError

from .base import AdapterSpec, resolve_params, unsupported


class AdapterRegistry:
    """In-memory registry keyed by (adapter id, version); never dynamic imports."""

    def __init__(self) -> None:
        self._adapters: dict[tuple[str, int], AdapterSpec] = {}

    def register(self, spec: AdapterSpec) -> AdapterSpec:
        if not isinstance(spec, AdapterSpec):
            raise TypeError("register() expects an AdapterSpec")
        spec.validate_definition()
        key = (spec.id, spec.version)
        if key in self._adapters:
            raise ValueError(
                "duplicate adapter registration: " + spec.id + "@" + str(spec.version)
            )
        self._adapters[key] = spec
        return spec

    def list_registered(self) -> list[dict[str, Any]]:
        return [
            {"id": spec.id, "version": spec.version, "task": spec.task}
            for _key, spec in sorted(self._adapters.items())
        ]

    def get(self, adapter_id: Any, version: Any) -> AdapterSpec:
        if (
            isinstance(adapter_id, str)
            and isinstance(version, int)
            and not isinstance(version, bool)
        ):
            spec = self._adapters.get((adapter_id, version))
            if spec is not None:
                return spec
        raise unsupported(
            "adapter " + repr(adapter_id) + "@" + repr(version) + " is not registered",
            details={
                "adapter": {"id": adapter_id, "version": version},
                "registered": self.list_registered(),
            },
            fix="Use a registered adapter id/version from the model manifest; unknown adapters never fall back to detection.",
        )

    def resolve_manifest(self, descriptor: ModelDescriptor) -> tuple[AdapterSpec, dict[str, Any]]:
        spec = self.get(descriptor.adapter_id, descriptor.adapter_version)
        if descriptor.task != spec.task:
            raise unsupported(
                "manifest task " + repr(descriptor.task) + " does not match adapter task " + repr(spec.task),
                details={
                    "field": "task",
                    "task": descriptor.task,
                    "adapterTask": spec.task,
                    "adapter": {"id": spec.id, "version": spec.version},
                },
            )
        for index, contract in enumerate(descriptor.inputs):
            if contract.role not in spec.input_roles:
                raise unsupported(
                    "manifest input role " + repr(contract.role) + " is not accepted by adapter " + spec.id,
                    details={
                        "field": "io.inputs[" + str(index) + "].role",
                        "role": contract.role,
                        "accepted": list(spec.input_roles),
                        "adapter": {"id": spec.id, "version": spec.version},
                    },
                )
        for index, contract in enumerate(descriptor.outputs):
            if contract.role not in spec.output_roles:
                raise unsupported(
                    "manifest output role " + repr(contract.role) + " is not accepted by adapter " + spec.id,
                    details={
                        "field": "io.outputs[" + str(index) + "].role",
                        "role": contract.role,
                        "accepted": list(spec.output_roles),
                        "adapter": {"id": spec.id, "version": spec.version},
                    },
                )
        params = resolve_params(
            spec.manifest_params,
            descriptor.params,
            source="manifest",
            field_prefix="params.",
        )
        return spec, params

    def resolve_request(self, spec: AdapterSpec, options: Any) -> dict[str, Any]:
        return resolve_params(
            spec.request_options,
            options,
            source="request",
            field_prefix="options.",
        )


_DEFAULT = AdapterRegistry()


def default_registry() -> AdapterRegistry:
    return _DEFAULT


def register_adapter(spec: AdapterSpec) -> AdapterSpec:
    return _DEFAULT.register(spec)


def get_adapter(adapter_id: Any, version: Any) -> AdapterSpec:
    return _DEFAULT.get(adapter_id, version)


def resolve_manifest(descriptor: ModelDescriptor) -> tuple[AdapterSpec, dict[str, Any]]:
    return _DEFAULT.resolve_manifest(descriptor)


def resolve_request(spec: AdapterSpec, options: Any) -> dict[str, Any]:
    return _DEFAULT.resolve_request(spec, options)


def register_builtin_adapters(registry: AdapterRegistry | None = None) -> AdapterRegistry:
    """Register code-constant built-in adapters once (idempotent per registry)."""
    target = registry if registry is not None else _DEFAULT
    from .classification import ADAPTER as classification_adapter
    from .detection import ADAPTER as detection_adapter
    from .detection import ANCHOR_FREE_ADAPTER as anchor_free_adapter
    from .detection import END2END_ADAPTER as end2end_adapter
    from .embedding import ADAPTER as embedding_adapter
    from .non_yolo_detection import ADAPTER as non_yolo_adapter
    from .segmentation import ADAPTER as segmentation_adapter
    from .face import ADAPTER as face_adapter

    for adapter in (
        classification_adapter,
        embedding_adapter,
        detection_adapter,
        anchor_free_adapter,
        end2end_adapter,
        non_yolo_adapter,
        segmentation_adapter,
        face_adapter,
    ):
        try:
            target.get(adapter.id, adapter.version)
        except VisionError:
            target.register(adapter)
    return target


__all__ = (
    "AdapterRegistry",
    "default_registry",
    "get_adapter",
    "register_adapter",
    "register_builtin_adapters",
    "resolve_manifest",
    "resolve_request",
)
