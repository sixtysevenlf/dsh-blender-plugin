# -*- coding: utf-8 -*-
"""Pure Geometry Nodes graph model with stable node and socket handles.

No bpy dependency. Nodes, sockets, links, interface items and per-instance
controls are plain Python data. Handles are derived from persistent node and
socket identifiers, so renaming display names never changes a handle and a
snapshot rebind reuses the same identifiers.
"""

from __future__ import annotations

import copy
import hashlib
import json
from dataclasses import dataclass, field
from typing import Any, Mapping, Sequence

from .validation import (
    INTERFACE_TYPES,
    SOCKET_TYPES,
    FieldSpec,
    ValidationError,
    spec_for_interface_type,
    spec_for_socket_type,
    types_compatible,
    validate_scalar,
    validate_value,
)

SNAPSHOT_VERSION = 1
INPUT = "input"
OUTPUT = "output"
DIRECTIONS = (INPUT, OUTPUT)
IN_OUT_VALUES = ("INPUT", "OUTPUT")

_UNSET = object()


def socket_handle(node_handle: str, direction: str, socket_id: str) -> str:
    """Canonical stable socket handle: <node_handle>:<direction>:<socket_id>."""
    if direction not in DIRECTIONS:
        raise ValidationError(
            "invalid_enum",
            "direction",
            f"direction={direction!r} is not allowed; expected one of {list(DIRECTIONS)!r}",
            value=direction,
            expected="input or output",
            domain=list(DIRECTIONS),
        )
    if not isinstance(node_handle, str) or not node_handle or ":" in node_handle:
        raise ValidationError(
            "invalid_type",
            "node",
            "node handle must be a non-empty string without ':'",
            value=node_handle,
            expected="non-empty node handle",
        )
    if not isinstance(socket_id, str) or not socket_id or ":" in socket_id:
        raise ValidationError(
            "invalid_type",
            "socket_id",
            "socket id must be a non-empty string without ':'",
            value=socket_id,
            expected="non-empty socket id",
        )
    return f"{node_handle}:{direction}:{socket_id}"


def _require_text(value: Any, field_name: str, *, allow_empty: bool = False) -> str:
    if not isinstance(value, str):
        raise ValidationError(
            "invalid_type",
            field_name,
            f"{field_name} must be a string, got {type(value).__name__}",
            value=value,
            expected="string",
        )
    if not allow_empty and not value:
        raise ValidationError(
            "invalid_type",
            field_name,
            f"{field_name} must be a non-empty string",
            value=value,
            expected="non-empty string",
        )
    return value


@dataclass
class Socket:
    node: str
    id: str
    name: str
    direction: str
    socket_type: str
    index: int = 0
    enabled: bool = True
    multi_input: bool = False
    default_value: Any = None
    has_default: bool = False

    @property
    def handle(self) -> str:
        return socket_handle(self.node, self.direction, self.id)


@dataclass
class Node:
    handle: str
    type: str
    name: str
    label: str = ""
    props: dict[str, Any] = field(default_factory=dict)
    inputs: list[Socket] = field(default_factory=list)
    outputs: list[Socket] = field(default_factory=list)

    def sockets(self, direction: str) -> list[Socket]:
        return list(self.inputs if direction == INPUT else self.outputs)

    def socket(self, direction: str, socket_id: str) -> Socket:
        for sock in self.sockets(direction):
            if sock.id == socket_id:
                return sock
        raise ValidationError(
            "unknown_socket",
            "socket_id",
            f"node {self.handle!r} has no {direction} socket {socket_id!r}",
            value=socket_id,
            expected=f"existing {direction} socket id",
            domain=[sock.id for sock in self.sockets(direction)],
        )

    def input(self, socket_id: str) -> Socket:
        return self.socket(INPUT, socket_id)

    def output(self, socket_id: str) -> Socket:
        return self.socket(OUTPUT, socket_id)


@dataclass(frozen=True)
class Link:
    from_node: str
    from_socket: str
    to_node: str
    to_socket: str

    @property
    def handle(self) -> str:
        return f"{self.from_node}:{self.from_socket}->{self.to_node}:{self.to_socket}"


@dataclass
class InterfaceItem:
    identifier: str
    name: str
    item_type: str
    in_out: str = "INPUT"
    default_value: Any = None
    has_default: bool = False
    min_value: Any = None
    max_value: Any = None
    description: str = ""


@dataclass(frozen=True)
class SetControlWrite:
    instance_id: str
    identifier: str
    value: Any
    spec: FieldSpec | None = None


@dataclass(frozen=True)
class SetNodePropWrite:
    handle: str
    prop: str
    value: Any
    spec: FieldSpec | None = None


@dataclass(frozen=True)
class SetSocketDefaultWrite:
    handle: str
    direction: str
    socket_id: str
    value: Any
    spec: FieldSpec | None = None


@dataclass(frozen=True)
class RenameNodeWrite:
    handle: str
    name: str


def _merge_spec(base: FieldSpec, extra: FieldSpec) -> FieldSpec:
    minimum = base.minimum
    exclusive_minimum = base.exclusive_minimum
    if extra.minimum is not None and (
        minimum is None
        or extra.minimum > minimum
        or (extra.minimum == minimum and extra.exclusive_minimum and not exclusive_minimum)
    ):
        minimum = extra.minimum
        exclusive_minimum = extra.exclusive_minimum
    maximum = base.maximum
    exclusive_maximum = base.exclusive_maximum
    if extra.maximum is not None and (
        maximum is None
        or extra.maximum < maximum
        or (extra.maximum == maximum and extra.exclusive_maximum and not exclusive_maximum)
    ):
        maximum = extra.maximum
        exclusive_maximum = extra.exclusive_maximum
    return FieldSpec(
        base.kind,
        minimum=minimum,
        maximum=maximum,
        exclusive_minimum=exclusive_minimum,
        exclusive_maximum=exclusive_maximum,
        choices=base.choices or extra.choices,
        length=base.length,
        non_empty=base.non_empty or extra.non_empty,
        max_length=base.max_length,
    )


def _jsonable(value: Any) -> Any:
    if isinstance(value, (tuple, list)):
        return [_jsonable(item) for item in value]
    if isinstance(value, Mapping):
        return {key: _jsonable(item) for key, item in value.items()}
    return value


def _socket_snapshot(sock: Socket) -> dict[str, Any]:
    return {
        "id": sock.id,
        "name": sock.name,
        "type": sock.socket_type,
        "index": sock.index,
        "enabled": sock.enabled,
        "multi_input": sock.multi_input,
        "default": _jsonable(sock.default_value) if sock.has_default else None,
    }


def _node_snapshot(node: Node) -> dict[str, Any]:
    return {
        "handle": node.handle,
        "type": node.type,
        "name": node.name,
        "label": node.label,
        "props": {key: _jsonable(value) for key, value in node.props.items()},
        "inputs": [_socket_snapshot(sock) for sock in node.inputs],
        "outputs": [_socket_snapshot(sock) for sock in node.outputs],
    }


def _interface_snapshot(item: InterfaceItem) -> dict[str, Any]:
    return {
        "identifier": item.identifier,
        "name": item.name,
        "item_type": item.item_type,
        "in_out": item.in_out,
        "default": _jsonable(item.default_value) if item.has_default else None,
        "min": item.min_value,
        "max": item.max_value,
        "description": item.description,
    }


def _corrupt(path: str, message: str, *, value: Any = _UNSET, expected: str | None = None, domain: Any = None) -> ValidationError:
    return ValidationError("corrupted_graph", path, f"{path}: {message}", value=value, expected=expected, domain=domain)


def _wrap_corrupt(path: str, err: ValidationError) -> ValidationError:
    return ValidationError(
        "corrupted_graph",
        path,
        f"{path}: {err.message}",
        value=err.value,
        expected=err.expected,
        domain=err.domain,
    )


class Graph:
    """Canonical Geometry Nodes graph: nodes, sockets, links, interface and controls."""

    def __init__(self, *, graph_id: str = "graph") -> None:
        if not isinstance(graph_id, str) or not graph_id:
            raise ValidationError(
                "invalid_type", "graph_id", "graph_id must be a non-empty string", value=graph_id, expected="non-empty string"
            )
        self.graph_id = graph_id
        self._nodes: dict[str, Node] = {}
        self._links: dict[str, Link] = {}
        self._interface: dict[str, InterfaceItem] = {}
        self._controls: dict[str, dict[str, Any]] = {}
        self._node_seq = 0
        self._socket_seq = 0
        self._interface_seq = 0
        self._retired_nodes: set[str] = set()
        self._retired_sockets: set[str] = set()
        self._retired_interface: set[str] = set()

    # ── read access ──────────────────────────────────────────────────────────

    def node_handles(self) -> list[str]:
        return list(self._nodes)

    def nodes(self) -> list[Node]:
        return [copy.deepcopy(node) for node in self._nodes.values()]

    def node(self, handle: str) -> Node:
        return copy.deepcopy(self._require_node(handle))

    def links(self) -> list[Link]:
        return list(self._links.values())

    def link(self, handle: str) -> Link:
        link = self._links.get(handle)
        if link is None:
            raise ValidationError(
                "unknown_link", "link", f"unknown link {handle!r}", value=handle, expected="existing link handle", domain=list(self._links)
            )
        return link

    def interface_items(self) -> list[InterfaceItem]:
        return [copy.deepcopy(item) for item in self._interface.values()]

    def interface_item(self, identifier: str) -> InterfaceItem:
        return copy.deepcopy(self._require_interface(identifier))

    def interface_by_name(self, name: str) -> list[str]:
        return [identifier for identifier, item in self._interface.items() if item.name == name]

    def nodes_by_name(self, name: str) -> list[str]:
        return [handle for handle, node in self._nodes.items() if node.name == name]

    def controls(self) -> dict[str, dict[str, Any]]:
        return copy.deepcopy(self._controls)

    def controls_for(self, instance_id: str) -> dict[str, Any]:
        return copy.deepcopy(self._controls.get(instance_id, {}))

    def resolve_socket(self, handle: str) -> Socket:
        if not isinstance(handle, str) or handle.count(":") < 2:
            raise ValidationError(
                "invalid_type", "socket", "socket handle must look like <node>:<direction>:<id>", value=handle, expected="socket handle"
            )
        if handle in self._retired_sockets:
            raise ValidationError("stale_handle", "socket", f"socket handle {handle!r} is retired", value=handle, expected="active socket handle")
        node_handle, direction, socket_id = handle.split(":", 2)
        node = self._require_node(node_handle)
        for sock in node.inputs if direction == INPUT else node.outputs:
            if sock.id == socket_id:
                return copy.deepcopy(sock)
        raise ValidationError(
            "unknown_socket",
            "socket",
            f"node {node_handle!r} has no {direction} socket {socket_id!r}",
            value=handle,
            expected="existing socket handle",
            domain=[sock.handle for sock in (*node.inputs, *node.outputs)],
        )

    def _require_node(self, handle: str) -> Node:
        if not isinstance(handle, str) or not handle:
            raise ValidationError(
                "invalid_type", "handle", "node handle must be a non-empty string", value=handle, expected="non-empty node handle string"
            )
        if handle in self._retired_nodes:
            raise ValidationError("stale_handle", "handle", f"node handle {handle!r} is retired", value=handle, expected="active node handle")
        node = self._nodes.get(handle)
        if node is None:
            raise ValidationError(
                "unknown_handle",
                "handle",
                f"node handle {handle!r} not found; display names are not handles",
                value=handle,
                expected="existing node handle",
                domain=list(self._nodes),
            )
        return node

    def _require_node_field(self, handle: Any, field_name: str) -> Node:
        try:
            return self._require_node(handle)
        except ValidationError as err:
            raise ValidationError(
                err.code, field_name, err.message, value=err.value, expected=err.expected, domain=err.domain
            ) from None

    def _require_interface(self, identifier: Any) -> InterfaceItem:
        if not isinstance(identifier, str) or not identifier:
            raise ValidationError(
                "invalid_type",
                "identifier",
                "interface identifier must be a non-empty string",
                value=identifier,
                expected="non-empty interface identifier",
            )
        if identifier in self._retired_interface:
            raise ValidationError(
                "stale_handle", "identifier", f"interface identifier {identifier!r} is retired", value=identifier, expected="active interface identifier"
            )
        item = self._interface.get(identifier)
        if item is None:
            raise ValidationError(
                "unknown_interface_item",
                "identifier",
                f"unknown interface item {identifier!r}",
                value=identifier,
                expected="existing interface identifier",
                domain=list(self._interface),
            )
        return item

    def _interface_error_name(self, item: InterfaceItem) -> str:
        matches = sum(1 for other in self._interface.values() if other.name == item.name)
        if item.name and matches == 1:
            return item.name
        return item.identifier

    def _socket_error_name(self, node: Node, sock: Socket) -> str:
        peers = node.inputs if sock.direction == INPUT else node.outputs
        matches = sum(1 for other in peers if other.name == sock.name)
        if sock.name and matches == 1:
            return sock.name
        return sock.id

    def _require_socket(self, node: Node, direction: str, socket_id: Any) -> Socket:
        if direction not in DIRECTIONS:
            raise ValidationError(
                "invalid_enum",
                "direction",
                f"direction={direction!r} is not allowed; expected one of {list(DIRECTIONS)!r}",
                value=direction,
                expected="input or output",
                domain=list(DIRECTIONS),
            )
        if not isinstance(socket_id, str) or not socket_id:
            raise ValidationError("invalid_type", "socket_id", "socket_id must be a non-empty string", value=socket_id, expected="non-empty socket id")
        socks = node.inputs if direction == INPUT else node.outputs
        for sock in socks:
            if sock.id == socket_id:
                return sock
        if socket_handle(node.handle, direction, socket_id) in self._retired_sockets:
            raise ValidationError(
                "stale_handle", "socket_id", f"socket {node.handle}:{direction}:{socket_id} is retired", value=socket_id, expected="active socket id"
            )
        raise ValidationError(
            "unknown_socket",
            "socket_id",
            f"node {node.handle!r} has no {direction} socket {socket_id!r}",
            value=socket_id,
            expected=f"existing {direction} socket id",
            domain=[sock.id for sock in socks],
        )

    # ── node mutation ────────────────────────────────────────────────────────

    def _next_node_handle(self) -> str:
        while True:
            self._node_seq += 1
            candidate = f"n{self._node_seq}"
            if candidate not in self._nodes and candidate not in self._retired_nodes:
                return candidate

    def _next_socket_id(self, node: Node, direction: str) -> str:
        existing = {sock.id for sock in (node.inputs if direction == INPUT else node.outputs)}
        while True:
            candidate = f"Socket_{self._socket_seq}"
            self._socket_seq += 1
            if candidate not in existing and socket_handle(node.handle, direction, candidate) not in self._retired_sockets:
                return candidate

    def _next_interface_identifier(self) -> str:
        while True:
            candidate = f"Socket_{self._interface_seq}"
            self._interface_seq += 1
            if candidate not in self._interface and candidate not in self._retired_interface:
                return candidate

    def add_node(
        self,
        node_type: Any,
        *,
        handle: Any = None,
        name: Any = None,
        label: Any = "",
        inputs: Any = None,
        outputs: Any = None,
        props: Any = None,
    ) -> str:
        if not isinstance(node_type, str) or not node_type:
            raise ValidationError(
                "invalid_type", "type", "node type must be a non-empty string", value=node_type, expected="non-empty node type string"
            )
        if handle is None:
            resolved_handle = self._next_node_handle()
        else:
            if not isinstance(handle, str) or not handle or ":" in handle:
                raise ValidationError(
                    "invalid_type", "handle", "node handle must be a non-empty string without ':'", value=handle, expected="non-empty node handle"
                )
            if handle in self._nodes:
                raise ValidationError("duplicate_handle", "handle", f"node handle {handle!r} already exists", value=handle, expected="unique node handle")
            if handle in self._retired_nodes:
                raise ValidationError(
                    "stale_handle", "handle", f"node handle {handle!r} is retired and cannot be reused", value=handle, expected="fresh node handle"
                )
            resolved_handle = handle
        resolved_name = _require_text(node_type if name is None else name, "name")
        resolved_label = _require_text(label, "label", allow_empty=True)
        normalized_props: dict[str, Any] = {}
        if props is not None:
            if not isinstance(props, Mapping):
                raise ValidationError(
                    "invalid_type", "props", "props must be a mapping", value=props, expected="mapping of property names to finite scalars"
                )
            for key, value in props.items():
                if not isinstance(key, str) or not key:
                    raise ValidationError("invalid_type", "props", "property names must be non-empty strings", value=key, expected="non-empty property name")
                try:
                    normalized_props[key] = validate_scalar(key, value)
                except ValidationError as err:
                    raise err.with_prefix("props.") from None
        built_inputs = self._build_socket_list(resolved_handle, INPUT, [] if inputs is None else inputs)
        built_outputs = self._build_socket_list(resolved_handle, OUTPUT, [] if outputs is None else outputs)
        self._nodes[resolved_handle] = Node(
            handle=resolved_handle,
            type=node_type,
            name=resolved_name,
            label=resolved_label,
            props=normalized_props,
            inputs=built_inputs,
            outputs=built_outputs,
        )
        return resolved_handle

    def _build_socket_list(self, node_handle_value: str, direction: str, descriptors: Any) -> list[Socket]:
        if isinstance(descriptors, (str, bytes, Mapping)) or not isinstance(descriptors, Sequence):
            raise ValidationError(
                "invalid_type", "inputs" if direction == INPUT else "outputs", "sockets must be a sequence of descriptors", value=descriptors, expected="sequence of socket descriptors"
            )
        base = "inputs" if direction == INPUT else "outputs"
        seen: set[str] = set()
        built: list[Socket] = []
        for index, descriptor in enumerate(descriptors):
            prefix = f"{base}[{index}]"
            if isinstance(descriptor, Socket):
                sock_id = descriptor.id
                sock_name = descriptor.name
                socket_type = descriptor.socket_type
                enabled = descriptor.enabled
                multi_input = descriptor.multi_input
                default = descriptor.default_value if descriptor.has_default else _UNSET
            elif isinstance(descriptor, Mapping):
                allowed = {"id", "name", "type", "enabled", "multi_input", "default"}
                for key in descriptor:
                    if key not in allowed:
                        raise ValidationError(
                            "unknown_field", f"{prefix}.{key}", f"unknown socket field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed))
                        )
                sock_id = descriptor.get("id")
                sock_name = descriptor.get("name", sock_id)
                socket_type = descriptor.get("type")
                enabled = descriptor.get("enabled", True)
                multi_input = descriptor.get("multi_input", False)
                default = descriptor.get("default", _UNSET)
            else:
                raise ValidationError("invalid_type", prefix, "socket descriptor must be a mapping", value=descriptor, expected="socket descriptor mapping")
            try:
                if not isinstance(sock_id, str) or not sock_id or ":" in sock_id:
                    raise ValidationError("invalid_type", "id", "socket id must be a non-empty string without ':'", value=sock_id, expected="non-empty socket id")
                if sock_id in seen:
                    raise ValidationError("duplicate_socket", "id", f"duplicate socket id {sock_id!r} in {direction} sockets", value=sock_id, expected="unique socket id per direction")
                seen.add(sock_id)
                sock_handle = socket_handle(node_handle_value, direction, sock_id)
                if sock_handle in self._retired_sockets:
                    raise ValidationError("stale_handle", "id", f"socket handle {sock_handle!r} is retired and cannot be reused", value=sock_id, expected="fresh socket id")
                sock_name = _require_text(sock_id if sock_name is None else sock_name, "name")
                if not isinstance(socket_type, str) or socket_type not in SOCKET_TYPES:
                    raise ValidationError(
                        "invalid_type", "type", f"socket type {socket_type!r} is not supported; expected one of {list(SOCKET_TYPES)!r}", value=socket_type, expected="supported socket type", domain=list(SOCKET_TYPES)
                    )
                if not isinstance(enabled, bool):
                    raise ValidationError("invalid_type", "enabled", "enabled must be a boolean", value=enabled, expected="boolean")
                if not isinstance(multi_input, bool):
                    raise ValidationError("invalid_type", "multi_input", "multi_input must be a boolean", value=multi_input, expected="boolean")
                if direction == OUTPUT and multi_input:
                    raise ValidationError("invalid_enum", "multi_input", "multi_input is only valid for input sockets", value=multi_input, expected="false for outputs", domain=[False])
                has_default = default is not _UNSET and default is not None
                default_value = None
                if has_default:
                    spec = spec_for_socket_type(socket_type)
                    if spec is None:
                        raise ValidationError("invalid_type", "default", f"socket type {socket_type} does not accept a default value", value=default, expected=f"no default for {socket_type}")
                    default_value = validate_value("default", default, spec)
            except ValidationError as err:
                raise err.with_prefix(prefix + ".") from None
            built.append(
                Socket(
                    node=node_handle_value,
                    id=sock_id,
                    name=sock_name,
                    direction=direction,
                    socket_type=socket_type,
                    index=index,
                    enabled=enabled,
                    multi_input=multi_input,
                    default_value=default_value,
                    has_default=has_default,
                )
            )
        return built

    def remove_node(self, handle: str) -> list[str]:
        node = self._require_node(handle)
        removed = [key for key, link in self._links.items() if link.from_node == handle or link.to_node == handle]
        for key in removed:
            del self._links[key]
        for sock in (*node.inputs, *node.outputs):
            self._retired_sockets.add(sock.handle)
        del self._nodes[handle]
        self._retired_nodes.add(handle)
        return removed

    def rename_node(self, handle: str, name: Any) -> None:
        node = self._require_node(handle)
        node.name = _require_text(name, "name")

    def set_node_label(self, handle: str, label: Any) -> None:
        node = self._require_node(handle)
        node.label = _require_text(label, "label", allow_empty=True)

    def set_node_prop(self, handle: str, prop: Any, value: Any, *, spec: FieldSpec | None = None) -> Any:
        node = self._require_node(handle)
        prop_name = _require_text(prop, "prop")
        normalized = validate_value(prop_name, value, spec) if spec is not None else validate_scalar(prop_name, value)
        node.props[prop_name] = normalized
        return normalized

    def add_socket(
        self,
        handle: str,
        direction: str,
        socket_id: Any = None,
        *,
        name: Any,
        socket_type: Any,
        index: int | None = None,
        enabled: bool = True,
        multi_input: bool = False,
        default_value: Any = _UNSET,
    ) -> str:
        node = self._require_node(handle)
        if direction not in DIRECTIONS:
            raise ValidationError(
                "invalid_enum", "direction", f"direction={direction!r} is not allowed; expected one of {list(DIRECTIONS)!r}", value=direction, expected="input or output", domain=list(DIRECTIONS)
            )
        if socket_id is None:
            socket_id = self._next_socket_id(node, direction)
        socks = node.inputs if direction == INPUT else node.outputs
        if any(sock.id == socket_id for sock in socks):
            raise ValidationError(
                "duplicate_socket",
                "id",
                f"duplicate socket id {socket_id!r} in {direction} sockets",
                value=socket_id,
                expected="unique socket id per direction",
            )
        descriptor: dict[str, Any] = {
            "id": socket_id,
            "name": name,
            "type": socket_type,
            "enabled": enabled,
            "multi_input": multi_input,
        }
        if default_value is not _UNSET:
            descriptor["default"] = default_value
        built = self._build_socket_list(handle, direction, [descriptor])[0]
        if index is None:
            position = len(socks)
        else:
            if isinstance(index, bool) or not isinstance(index, int) or index < 0 or index > len(socks):
                raise ValidationError(
                    "out_of_range",
                    "index",
                    f"index={index!r} is out of range; legal domain: integer in [0, {len(socks)}]",
                    value=index,
                    expected=f"integer in [0, {len(socks)}]",
                    domain={"minimum": 0, "maximum": len(socks)},
                )
            position = index
        socks.insert(position, built)
        for pos, sock in enumerate(socks):
            sock.index = pos
        return built.handle

    def remove_socket(self, handle: str, direction: str, socket_id: str) -> list[str]:
        node = self._require_node(handle)
        sock = self._require_socket(node, direction, socket_id)
        socks = node.inputs if direction == INPUT else node.outputs
        if direction == OUTPUT:
            removed = [key for key, link in self._links.items() if link.from_node == handle and link.from_socket == socket_id]
        else:
            removed = [key for key, link in self._links.items() if link.to_node == handle and link.to_socket == socket_id]
        for key in removed:
            del self._links[key]
        socks.remove(sock)
        for pos, other in enumerate(socks):
            other.index = pos
        self._retired_sockets.add(sock.handle)
        return removed

    def rename_socket(self, handle: str, direction: str, socket_id: str, new_name: Any) -> str:
        node = self._require_node(handle)
        sock = self._require_socket(node, direction, socket_id)
        sock.name = _require_text(new_name, "name")
        return sock.handle

    def set_socket_default(
        self,
        handle: str,
        direction: str,
        socket_id: str,
        value: Any,
        *,
        spec: FieldSpec | None = None,
    ) -> Any:
        node = self._require_node(handle)
        if direction not in DIRECTIONS:
            raise ValidationError(
                "invalid_enum", "direction", f"direction={direction!r} is not allowed; expected one of {list(DIRECTIONS)!r}", value=direction, expected="input or output", domain=list(DIRECTIONS)
            )
        if direction != INPUT:
            raise ValidationError(
                "invalid_direction", "direction", f"default values only exist on input sockets; got {direction}", value=direction, expected=INPUT, domain=[INPUT]
            )
        sock = self._require_socket(node, direction, socket_id)
        error_name = self._socket_error_name(node, sock)
        if any(link.to_node == handle and link.to_socket == socket_id for link in self._links.values()):
            raise ValidationError(
                "input_is_linked",
                error_name,
                f"input socket {sock.name!r} ({sock.id}) is linked; change the upstream value or unlink it first",
                value=value,
                expected="unlinked input socket",
            )
        effective = spec if spec is not None else spec_for_socket_type(sock.socket_type)
        if effective is None:
            raise ValidationError(
                "invalid_type", error_name, f"socket type {sock.socket_type} does not accept a default value", value=value, expected=f"no default for {sock.socket_type}"
            )
        normalized = validate_value(error_name, value, effective)
        sock.default_value = normalized
        sock.has_default = True
        return normalized

    # ── links ────────────────────────────────────────────────────────────────

    def _socket_for_link(self, node: Node, socket_id: Any, expected_direction: str, field_name: str) -> Socket:
        if not isinstance(socket_id, str) or not socket_id:
            raise ValidationError("invalid_type", field_name, f"{field_name} must be a non-empty socket id", value=socket_id, expected="non-empty socket id")
        wanted = node.outputs if expected_direction == OUTPUT else node.inputs
        for sock in wanted:
            if sock.id == socket_id:
                return sock
        other = node.inputs if expected_direction == OUTPUT else node.outputs
        other_direction = INPUT if expected_direction == OUTPUT else OUTPUT
        if any(sock.id == socket_id for sock in other):
            raise ValidationError(
                "invalid_direction",
                field_name,
                f"socket {socket_id!r} on node {node.handle!r} is an {other_direction} socket; expected an {expected_direction} socket",
                value=socket_id,
                expected=f"{expected_direction} socket id",
                domain=[sock.id for sock in wanted],
            )
        raise ValidationError(
            "unknown_socket",
            field_name,
            f"node {node.handle!r} has no {expected_direction} socket {socket_id!r}",
            value=socket_id,
            expected=f"existing {expected_direction} socket id",
            domain=[sock.id for sock in wanted],
        )

    def add_link(self, from_node: str, from_socket: str, to_node: str, to_socket: str) -> Link:
        source_node = self._require_node_field(from_node, "from_node")
        target_node = self._require_node_field(to_node, "to_node")
        source = self._socket_for_link(source_node, from_socket, OUTPUT, "from_socket")
        target = self._socket_for_link(target_node, to_socket, INPUT, "to_socket")
        if not types_compatible(source.socket_type, target.socket_type):
            raise ValidationError(
                "incompatible_socket_type",
                "to_socket",
                f"cannot link {source.socket_type} output to {target.socket_type} input {target.id!r}; expected {source.socket_type}",
                value=target.socket_type,
                expected=source.socket_type,
                domain=[source.socket_type],
            )
        link = Link(source_node.handle, source.id, target_node.handle, target.id)
        if link.handle in self._links:
            raise ValidationError("duplicate_link", "to_socket", f"link {link.handle!r} already exists", value=link.handle, expected="a new link")
        for existing in self._links.values():
            if existing.to_node == target_node.handle and existing.to_socket == target.id:
                raise ValidationError(
                    "input_occupied",
                    "to_socket",
                    f"input socket {target_node.handle}:{target.id} is already linked from {existing.from_node}:{existing.from_socket}",
                    value=target.id,
                    expected="unlinked input socket",
                )
        self._links[link.handle] = link
        return link

    def remove_link(self, from_node: str, from_socket: str, to_node: str, to_socket: str) -> None:
        handle = f"{from_node}:{from_socket}->{to_node}:{to_socket}"
        if handle not in self._links:
            raise ValidationError("unknown_link", "link", f"unknown link {handle!r}", value=handle, expected="existing link handle", domain=list(self._links))
        del self._links[handle]

    # ── interface items and instance controls ────────────────────────────────

    def _validate_interface_range(self, item_type: str, min_value: Any, max_value: Any) -> tuple[Any, Any]:
        if item_type not in ("FLOAT", "INT"):
            if min_value is not None:
                raise ValidationError("invalid_type", "min_value", f"interface item type {item_type} does not accept a numeric range", value=min_value, expected=f"no range for {item_type}")
            if max_value is not None:
                raise ValidationError("invalid_type", "max_value", f"interface item type {item_type} does not accept a numeric range", value=max_value, expected=f"no range for {item_type}")
            return None, None
        spec = FieldSpec.float() if item_type == "FLOAT" else FieldSpec.integer()
        low = None if min_value is None else validate_value("min_value", min_value, spec)
        high = None if max_value is None else validate_value("max_value", max_value, spec)
        if low is not None and high is not None and low > high:
            raise ValidationError(
                "invalid_range",
                "max_value",
                f"max_value={high!r} must be >= min_value={low!r}",
                value=max_value,
                expected=f">= {low!r}",
                domain={"minimum": low},
            )
        return low, high

    def add_interface_item(
        self,
        item_type: Any,
        name: Any,
        *,
        in_out: str = "INPUT",
        identifier: Any = None,
        default_value: Any = _UNSET,
        min_value: Any = None,
        max_value: Any = None,
        description: Any = "",
    ) -> str:
        if not isinstance(item_type, str) or item_type not in INTERFACE_TYPES:
            raise ValidationError(
                "invalid_type",
                "item_type",
                f"interface item type {item_type!r} is not supported; expected one of {list(INTERFACE_TYPES)!r}",
                value=item_type,
                expected="supported interface item type",
                domain=list(INTERFACE_TYPES),
            )
        resolved_name = _require_text(name, "name")
        if in_out not in IN_OUT_VALUES:
            raise ValidationError(
                "invalid_enum", "in_out", f"in_out={in_out!r} is not allowed; expected one of {list(IN_OUT_VALUES)!r}", value=in_out, expected="INPUT or OUTPUT", domain=list(IN_OUT_VALUES)
            )
        resolved_description = _require_text(description, "description", allow_empty=True)
        if identifier is None:
            resolved_identifier = self._next_interface_identifier()
        else:
            if not isinstance(identifier, str) or not identifier:
                raise ValidationError("invalid_type", "identifier", "interface identifier must be a non-empty string", value=identifier, expected="non-empty interface identifier")
            if identifier in self._interface:
                raise ValidationError("duplicate_interface_item", "identifier", f"interface identifier {identifier!r} already exists", value=identifier, expected="unique interface identifier")
            if identifier in self._retired_interface:
                raise ValidationError("stale_handle", "identifier", f"interface identifier {identifier!r} is retired and cannot be reused", value=identifier, expected="fresh interface identifier")
            resolved_identifier = identifier
        low, high = self._validate_interface_range(item_type, min_value, max_value)
        has_default = default_value is not _UNSET and default_value is not None
        normalized_default = None
        if has_default:
            spec = spec_for_interface_type(item_type, minimum=low, maximum=high)
            if spec is None:
                raise ValidationError("invalid_type", "default_value", f"interface item type {item_type} does not accept a default value", value=default_value, expected=f"no default for {item_type}")
            normalized_default = validate_value("default_value", default_value, spec)
        self._interface[resolved_identifier] = InterfaceItem(
            identifier=resolved_identifier,
            name=resolved_name,
            item_type=item_type,
            in_out=in_out,
            default_value=normalized_default,
            has_default=has_default,
            min_value=low,
            max_value=high,
            description=resolved_description,
        )
        return resolved_identifier

    def rename_interface_item(self, identifier: str, new_name: Any) -> None:
        item = self._require_interface(identifier)
        item.name = _require_text(new_name, "name")

    def remove_interface_item(self, identifier: str) -> list[tuple[str, str]]:
        item = self._require_interface(identifier)
        removed: list[tuple[str, str]] = []
        for instance_id in list(self._controls):
            values = self._controls[instance_id]
            if identifier in values:
                del values[identifier]
                removed.append((instance_id, identifier))
            if not values:
                del self._controls[instance_id]
        del self._interface[item.identifier]
        self._retired_interface.add(item.identifier)
        return removed

    def set_interface_item_default(self, identifier: str, value: Any) -> Any:
        item = self._require_interface(identifier)
        spec = spec_for_interface_type(item.item_type, minimum=item.min_value, maximum=item.max_value)
        if spec is None:
            raise ValidationError("invalid_type", "default_value", f"interface item type {item.item_type} does not accept a default value", value=value, expected=f"no default for {item.item_type}")
        normalized = validate_value("default_value", value, spec)
        item.default_value = normalized
        item.has_default = True
        return normalized

    def set_interface_item_range(self, identifier: str, *, min_value: Any = _UNSET, max_value: Any = _UNSET) -> None:
        item = self._require_interface(identifier)
        new_low_raw = item.min_value if min_value is _UNSET else min_value
        new_high_raw = item.max_value if max_value is _UNSET else max_value
        low, high = self._validate_interface_range(item.item_type, new_low_raw, new_high_raw)
        spec = spec_for_interface_type(item.item_type, minimum=low, maximum=high)
        error_name = self._interface_error_name(item)
        if item.has_default:
            try:
                validate_value("default_value", item.default_value, spec)
            except ValidationError as err:
                raise ValidationError(err.code, "default_value", err.message, value=err.value, expected=err.expected, domain=err.domain) from None
        for instance_id, values in self._controls.items():
            if identifier in values:
                try:
                    validate_value(error_name, values[identifier], spec)
                except ValidationError as err:
                    raise ValidationError(
                        err.code, error_name, f"existing control on instance {instance_id!r}: {err.message}", value=err.value, expected=err.expected, domain=err.domain
                    ) from None
        item.min_value = low
        item.max_value = high

    def set_control(self, instance_id: Any, identifier: str, value: Any, *, spec: FieldSpec | None = None) -> Any:
        if not isinstance(instance_id, str) or not instance_id:
            raise ValidationError("invalid_type", "instance_id", "instance_id must be a non-empty string", value=instance_id, expected="non-empty instance identifier")
        item = self._require_interface(identifier)
        effective = spec_for_interface_type(item.item_type, minimum=item.min_value, maximum=item.max_value)
        if effective is None:
            raise ValidationError("invalid_type", "value", f"interface item type {item.item_type} does not accept a control value", value=value, expected=f"no control value for {item.item_type}")
        if spec is not None:
            if spec.kind != effective.kind:
                raise ValidationError("invalid_type", "spec", f"constraint kind {spec.kind!r} does not match interface item type {item.item_type}", value=spec.kind, expected=effective.kind)
            effective = _merge_spec(effective, spec)
        normalized = validate_value(self._interface_error_name(item), value, effective)
        self._controls.setdefault(instance_id, {})[identifier] = normalized
        return normalized

    def get_control(self, instance_id: str, identifier: str, default: Any = _UNSET) -> Any:
        item = self._require_interface(identifier)
        values = self._controls.get(instance_id)
        if values is not None and identifier in values:
            return copy.deepcopy(values[identifier])
        if default is not _UNSET:
            return copy.deepcopy(default)
        raise ValidationError(
            "control_missing",
            self._interface_error_name(item),
            f"no control value set for instance {instance_id!r} and item {identifier!r}",
            value=None,
            expected="a control value set for this instance",
        )

    def remove_control(self, instance_id: str, identifier: str) -> bool:
        values = self._controls.get(instance_id)
        if not values or identifier not in values:
            return False
        del values[identifier]
        if not values:
            del self._controls[instance_id]
        return True

    # ── atomic batch writes ──────────────────────────────────────────────────

    def _clone(self) -> "Graph":
        clone = Graph(graph_id=self.graph_id)
        clone._nodes = copy.deepcopy(self._nodes)
        clone._links = dict(self._links)
        clone._interface = copy.deepcopy(self._interface)
        clone._controls = copy.deepcopy(self._controls)
        clone._node_seq = self._node_seq
        clone._socket_seq = self._socket_seq
        clone._interface_seq = self._interface_seq
        clone._retired_nodes = set(self._retired_nodes)
        clone._retired_sockets = set(self._retired_sockets)
        clone._retired_interface = set(self._retired_interface)
        return clone

    def clone(self) -> "Graph":
        return self._clone()

    def _adopt(self, other: "Graph") -> None:
        self._nodes = other._nodes
        self._links = other._links
        self._interface = other._interface
        self._controls = other._controls
        self._node_seq = other._node_seq
        self._socket_seq = other._socket_seq
        self._interface_seq = other._interface_seq
        self._retired_nodes = other._retired_nodes
        self._retired_sockets = other._retired_sockets
        self._retired_interface = other._retired_interface

    def _apply_write(self, write: Any) -> Any:
        if isinstance(write, SetControlWrite):
            return self.set_control(write.instance_id, write.identifier, write.value, spec=write.spec)
        if isinstance(write, SetNodePropWrite):
            return self.set_node_prop(write.handle, write.prop, write.value, spec=write.spec)
        if isinstance(write, SetSocketDefaultWrite):
            return self.set_socket_default(write.handle, write.direction, write.socket_id, write.value, spec=write.spec)
        if isinstance(write, RenameNodeWrite):
            self.rename_node(write.handle, write.name)
            return write.name
        raise ValidationError(
            "invalid_write",
            "write",
            f"unsupported write operation {type(write).__name__}",
            value=type(write).__name__,
            expected="SetControlWrite, SetNodePropWrite, SetSocketDefaultWrite or RenameNodeWrite",
        )

    def apply_writes(self, writes: Sequence[Any]) -> list[Any]:
        """Validate every write on a working clone, then commit all or nothing."""
        if isinstance(writes, (str, bytes)) or not isinstance(writes, Sequence):
            raise ValidationError("invalid_type", "writes", "writes must be a sequence of write operations", value=writes, expected="sequence of write operations")
        working = self._clone()
        results: list[Any] = []
        for index, write in enumerate(writes):
            try:
                results.append(working._apply_write(write))
            except ValidationError as err:
                raise err.with_prefix(f"writes[{index}].") from None
        self._adopt(working)
        return results

    # ── snapshot / fingerprint / rebind ──────────────────────────────────────

    def to_snapshot(self) -> dict[str, Any]:
        return {
            "version": SNAPSHOT_VERSION,
            "graph_id": self.graph_id,
            "nodes": [_node_snapshot(node) for node in self._nodes.values()],
            "links": [
                {"from_node": link.from_node, "from_socket": link.from_socket, "to_node": link.to_node, "to_socket": link.to_socket}
                for link in self._links.values()
            ],
            "interface": [_interface_snapshot(item) for item in self._interface.values()],
            "controls": {
                instance_id: {identifier: _jsonable(value) for identifier, value in values.items()}
                for instance_id, values in self._controls.items()
            },
        }

    def fingerprint(self) -> str:
        canonical = json.dumps(self.to_snapshot(), sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    def _load_sockets(self, node: Node, direction: str, records: Any, base_path: str) -> list[Socket]:
        if not isinstance(records, list):
            raise _corrupt(base_path, "sockets must be a list", value=records, expected="list of socket records")
        seen: set[str] = set()
        result: list[Socket] = []
        for index, record in enumerate(records):
            path = f"{base_path}[{index}]"
            if not isinstance(record, Mapping):
                raise _corrupt(path, "socket record must be a mapping", value=record, expected="mapping")
            allowed = {"id", "name", "type", "index", "enabled", "multi_input", "default"}
            for key in record:
                if key not in allowed:
                    raise _corrupt(f"{path}.{key}", f"unknown socket field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed)))
            sock_id = record.get("id")
            if not isinstance(sock_id, str) or not sock_id or ":" in sock_id:
                raise _corrupt(f"{path}.id", "socket id must be a non-empty string without ':'", value=sock_id, expected="non-empty socket id")
            if sock_id in seen:
                raise _corrupt(f"{path}.id", f"duplicate socket id {sock_id!r} in {direction} sockets", value=sock_id, expected="unique socket id per direction")
            seen.add(sock_id)
            sock_name = record.get("name", sock_id)
            if not isinstance(sock_name, str) or not sock_name:
                raise _corrupt(f"{path}.name", "socket name must be a non-empty string", value=sock_name, expected="non-empty string")
            socket_type = record.get("type")
            if not isinstance(socket_type, str) or socket_type not in SOCKET_TYPES:
                raise _corrupt(f"{path}.type", f"socket type {socket_type!r} is not supported", value=socket_type, expected="supported socket type", domain=list(SOCKET_TYPES))
            enabled = record.get("enabled", True)
            if not isinstance(enabled, bool):
                raise _corrupt(f"{path}.enabled", "enabled must be a boolean", value=enabled, expected="boolean")
            multi_input = record.get("multi_input", False)
            if not isinstance(multi_input, bool) or (direction == OUTPUT and multi_input):
                raise _corrupt(f"{path}.multi_input", "multi_input must be boolean and false for outputs", value=multi_input, expected="boolean")
            default = record.get("default")
            has_default = default is not None
            default_value = None
            if has_default:
                spec = spec_for_socket_type(socket_type)
                if spec is None:
                    raise _corrupt(f"{path}.default", f"socket type {socket_type} does not accept a default value", value=default, expected=f"no default for {socket_type}")
                try:
                    default_value = validate_value("default", default, spec)
                except ValidationError as err:
                    raise _wrap_corrupt(f"{path}.default", err) from None
            result.append(
                Socket(
                    node=node.handle,
                    id=sock_id,
                    name=sock_name,
                    direction=direction,
                    socket_type=socket_type,
                    index=index,
                    enabled=enabled,
                    multi_input=multi_input,
                    default_value=default_value,
                    has_default=has_default,
                )
            )
        return result

    @classmethod
    def from_snapshot(cls, snapshot: Any) -> "Graph":
        """Rebuild a graph from a persisted snapshot, rejecting any corruption."""
        if not isinstance(snapshot, Mapping):
            raise _corrupt("snapshot", "snapshot must be a mapping", value=snapshot, expected="mapping")
        allowed_top = {"version", "graph_id", "nodes", "links", "interface", "controls"}
        for key in snapshot:
            if key not in allowed_top:
                raise _corrupt(f"snapshot.{key}", f"unknown snapshot field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed_top)))
        version = snapshot.get("version")
        if type(version) is not int or version != SNAPSHOT_VERSION:
            raise _corrupt("snapshot.version", f"unsupported snapshot version {version!r}; expected {SNAPSHOT_VERSION}", value=version, expected=str(SNAPSHOT_VERSION))
        graph_id = snapshot.get("graph_id", "graph")
        if not isinstance(graph_id, str) or not graph_id:
            raise _corrupt("snapshot.graph_id", "graph_id must be a non-empty string", value=graph_id, expected="non-empty string")
        nodes_raw = snapshot.get("nodes")
        if not isinstance(nodes_raw, list):
            raise _corrupt("snapshot.nodes", "nodes must be a list", value=nodes_raw, expected="list of node records")
        links_raw = snapshot.get("links")
        if not isinstance(links_raw, list):
            raise _corrupt("snapshot.links", "links must be a list", value=links_raw, expected="list of link records")
        interface_raw = snapshot.get("interface")
        if not isinstance(interface_raw, list):
            raise _corrupt("snapshot.interface", "interface must be a list", value=interface_raw, expected="list of interface records")
        controls_raw = snapshot.get("controls")
        if not isinstance(controls_raw, Mapping):
            raise _corrupt("snapshot.controls", "controls must be a mapping", value=controls_raw, expected="mapping of instance ids to control values")

        graph = cls(graph_id=graph_id)

        for index, record in enumerate(nodes_raw):
            path = f"snapshot.nodes[{index}]"
            if not isinstance(record, Mapping):
                raise _corrupt(path, "node record must be a mapping", value=record, expected="mapping")
            allowed_node = {"handle", "type", "name", "label", "props", "inputs", "outputs"}
            for key in record:
                if key not in allowed_node:
                    raise _corrupt(f"{path}.{key}", f"unknown node field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed_node)))
            handle = record.get("handle")
            if not isinstance(handle, str) or not handle or ":" in handle:
                raise _corrupt(f"{path}.handle", "node handle must be a non-empty string without ':'", value=handle, expected="non-empty node handle")
            if handle in graph._nodes:
                raise _corrupt(f"{path}.handle", f"duplicate node handle {handle!r}", value=handle, expected="unique node handle")
            node_type = record.get("type")
            if not isinstance(node_type, str) or not node_type:
                raise _corrupt(f"{path}.type", "node type must be a non-empty string", value=node_type, expected="non-empty node type string")
            name = record.get("name", node_type)
            if not isinstance(name, str) or not name:
                raise _corrupt(f"{path}.name", "node name must be a non-empty string", value=name, expected="non-empty string")
            label = record.get("label", "")
            if not isinstance(label, str):
                raise _corrupt(f"{path}.label", "node label must be a string", value=label, expected="string")
            props_raw = record.get("props", {})
            if not isinstance(props_raw, Mapping):
                raise _corrupt(f"{path}.props", "props must be a mapping", value=props_raw, expected="mapping of property names to finite scalars")
            props: dict[str, Any] = {}
            for prop, value in props_raw.items():
                if not isinstance(prop, str) or not prop:
                    raise _corrupt(f"{path}.props", "property names must be non-empty strings", value=prop, expected="non-empty property name")
                try:
                    props[prop] = validate_scalar(prop, value)
                except ValidationError as err:
                    raise _wrap_corrupt(f"{path}.props.{prop}", err) from None
            node = Node(handle=handle, type=node_type, name=name, label=label, props=props)
            node.inputs = graph._load_sockets(node, INPUT, record.get("inputs", []), f"{path}.inputs")
            node.outputs = graph._load_sockets(node, OUTPUT, record.get("outputs", []), f"{path}.outputs")
            graph._nodes[handle] = node

        for index, record in enumerate(links_raw):
            path = f"snapshot.links[{index}]"
            if not isinstance(record, Mapping):
                raise _corrupt(path, "link record must be a mapping", value=record, expected="mapping")
            allowed_link = {"from_node", "from_socket", "to_node", "to_socket"}
            for key in record:
                if key not in allowed_link:
                    raise _corrupt(f"{path}.{key}", f"unknown link field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed_link)))
            values: dict[str, str] = {}
            for field_name in ("from_node", "from_socket", "to_node", "to_socket"):
                value = record.get(field_name)
                if not isinstance(value, str) or not value:
                    raise _corrupt(f"{path}.{field_name}", f"{field_name} must be a non-empty string", value=value, expected="non-empty string")
                values[field_name] = value
            source_node = graph._nodes.get(values["from_node"])
            if source_node is None:
                raise _corrupt(f"{path}.from_node", f"link references unknown node {values['from_node']!r}", value=values["from_node"], expected="existing node handle", domain=list(graph._nodes))
            target_node = graph._nodes.get(values["to_node"])
            if target_node is None:
                raise _corrupt(f"{path}.to_node", f"link references unknown node {values['to_node']!r}", value=values["to_node"], expected="existing node handle", domain=list(graph._nodes))
            source = next((sock for sock in source_node.outputs if sock.id == values["from_socket"]), None)
            if source is None:
                raise _corrupt(
                    f"{path}.from_socket",
                    f"link source {values['from_node']}:{values['from_socket']} is not an output socket",
                    value=values["from_socket"],
                    expected="existing output socket id",
                    domain=[sock.id for sock in source_node.outputs],
                )
            target = next((sock for sock in target_node.inputs if sock.id == values["to_socket"]), None)
            if target is None:
                raise _corrupt(
                    f"{path}.to_socket",
                    f"link target {values['to_node']}:{values['to_socket']} is not an input socket",
                    value=values["to_socket"],
                    expected="existing input socket id",
                    domain=[sock.id for sock in target_node.inputs],
                )
            if not types_compatible(source.socket_type, target.socket_type):
                raise _corrupt(
                    f"{path}.to_socket",
                    f"incompatible socket types {source.socket_type} -> {target.socket_type}",
                    value=target.socket_type,
                    expected=source.socket_type,
                    domain=[source.socket_type],
                )
            link = Link(values["from_node"], source.id, values["to_node"], target.id)
            if link.handle in graph._links:
                raise _corrupt(path, f"duplicate link {link.handle!r}", value=link.handle, expected="unique link")
            if any(existing.to_node == target_node.handle and existing.to_socket == target.id for existing in graph._links.values()):
                raise _corrupt(f"{path}.to_socket", f"input socket {target_node.handle}:{target.id} is already linked", value=target.id, expected="unlinked input socket")
            graph._links[link.handle] = link

        for index, record in enumerate(interface_raw):
            path = f"snapshot.interface[{index}]"
            if not isinstance(record, Mapping):
                raise _corrupt(path, "interface record must be a mapping", value=record, expected="mapping")
            allowed_item = {"identifier", "name", "item_type", "in_out", "default", "min", "max", "description"}
            for key in record:
                if key not in allowed_item:
                    raise _corrupt(f"{path}.{key}", f"unknown interface field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed_item)))
            identifier = record.get("identifier")
            if not isinstance(identifier, str) or not identifier:
                raise _corrupt(f"{path}.identifier", "interface identifier must be a non-empty string", value=identifier, expected="non-empty interface identifier")
            if identifier in graph._interface:
                raise _corrupt(f"{path}.identifier", f"duplicate interface identifier {identifier!r}", value=identifier, expected="unique interface identifier")
            item_name = record.get("name")
            if not isinstance(item_name, str) or not item_name:
                raise _corrupt(f"{path}.name", "interface name must be a non-empty string", value=item_name, expected="non-empty string")
            item_type = record.get("item_type")
            if not isinstance(item_type, str) or item_type not in INTERFACE_TYPES:
                raise _corrupt(f"{path}.item_type", f"interface item type {item_type!r} is not supported", value=item_type, expected="supported interface item type", domain=list(INTERFACE_TYPES))
            in_out = record.get("in_out", "INPUT")
            if in_out not in IN_OUT_VALUES:
                raise _corrupt(f"{path}.in_out", f"in_out={in_out!r} is not allowed", value=in_out, expected="INPUT or OUTPUT", domain=list(IN_OUT_VALUES))
            description = record.get("description", "")
            if not isinstance(description, str):
                raise _corrupt(f"{path}.description", "description must be a string", value=description, expected="string")
            min_raw = record.get("min")
            max_raw = record.get("max")
            try:
                low, high = graph._validate_interface_range(item_type, min_raw, max_raw)
            except ValidationError as err:
                field_name = "min" if err.input == "min_value" else "max"
                raise _wrap_corrupt(f"{path}.{field_name}", err) from None
            default_raw = record.get("default")
            has_default = default_raw is not None
            default_value = None
            if has_default:
                spec = spec_for_interface_type(item_type, minimum=low, maximum=high)
                if spec is None:
                    raise _corrupt(f"{path}.default", f"interface item type {item_type} does not accept a default value", value=default_raw, expected=f"no default for {item_type}")
                try:
                    default_value = validate_value("default", default_raw, spec)
                except ValidationError as err:
                    raise _wrap_corrupt(f"{path}.default", err) from None
            graph._interface[identifier] = InterfaceItem(
                identifier=identifier,
                name=item_name,
                item_type=item_type,
                in_out=in_out,
                default_value=default_value,
                has_default=has_default,
                min_value=low,
                max_value=high,
                description=description,
            )

        for instance_id, values in controls_raw.items():
            if not isinstance(instance_id, str) or not instance_id:
                raise _corrupt("snapshot.controls", "instance ids must be non-empty strings", value=instance_id, expected="non-empty string")
            if not isinstance(values, Mapping):
                raise _corrupt(f"snapshot.controls.{instance_id}", "control values must be a mapping", value=values, expected="mapping of interface identifiers to values")
            for identifier, value in values.items():
                path = f"snapshot.controls.{instance_id}.{identifier}"
                if not isinstance(identifier, str) or identifier not in graph._interface:
                    raise _corrupt(path, f"control references unknown interface identifier {identifier!r}", value=identifier, expected="existing interface identifier", domain=list(graph._interface))
                item = graph._interface[identifier]
                spec = spec_for_interface_type(item.item_type, minimum=item.min_value, maximum=item.max_value)
                if spec is None:
                    raise _corrupt(path, f"interface item type {item.item_type} does not accept control values", value=value, expected=f"no control value for {item.item_type}")
                try:
                    normalized = validate_value(identifier, value, spec)
                except ValidationError as err:
                    raise _wrap_corrupt(path, err) from None
                graph._controls.setdefault(instance_id, {})[identifier] = normalized

        return graph
