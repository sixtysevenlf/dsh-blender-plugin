# -*- coding: utf-8 -*-
"""Pure Geometry Nodes graph model with stable node and socket handles.

No bpy dependency. Nodes, sockets, links, interface items and per-instance
controls are plain Python data. Handles are derived from persistent node and
socket identifiers, so renaming display names never changes a handle and a
snapshot rebind reuses the same identifiers. Snapshot validation/serialization
and shared pure rules live in validation.py.
"""

from __future__ import annotations

import copy
import hashlib
import json
from dataclasses import dataclass, field
from typing import Any, Mapping, Sequence

from .validation import (
    DIRECTIONS,
    IN_OUT_VALUES,
    INPUT,
    INTERFACE_TYPES,
    OUTPUT,
    SNAPSHOT_VERSION,
    SOCKET_TYPES,
    FieldSpec,
    ValidationError,
    jsonable,
    merge_specs,
    reject,
    require_text,
    snapshot_interface,
    snapshot_node,
    spec_for_interface_type,
    spec_for_socket_type,
    types_compatible,
    validate_interface_range,
    validate_scalar,
    validate_snapshot,
    validate_value,
)

_UNSET = object()


def _check_direction(direction: Any) -> str:
    if direction not in DIRECTIONS:
        raise reject("invalid_enum", "direction", f"direction={direction!r} is not allowed; expected one of {list(DIRECTIONS)!r}", value=direction, expected="input or output", domain=list(DIRECTIONS))
    return direction


def socket_handle(node_handle: str, direction: str, socket_id: str) -> str:
    """Canonical stable socket handle: <node_handle>:<direction>:<socket_id>."""
    _check_direction(direction)
    if not isinstance(node_handle, str) or not node_handle or ":" in node_handle:
        raise reject("invalid_type", "node", "node handle must be a non-empty string without ':'", value=node_handle, expected="non-empty node handle")
    if not isinstance(socket_id, str) or not socket_id or ":" in socket_id:
        raise reject("invalid_type", "socket_id", "socket id must be a non-empty string without ':'", value=socket_id, expected="non-empty socket id")
    return f"{node_handle}:{direction}:{socket_id}"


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
        raise reject("unknown_socket", "socket_id", f"node {self.handle!r} has no {direction} socket {socket_id!r}", value=socket_id, expected=f"existing {direction} socket id", domain=[sock.id for sock in self.sockets(direction)])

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


class Graph:
    """Canonical Geometry Nodes graph: nodes, sockets, links, interface and controls."""

    def __init__(self, *, graph_id: str = "graph") -> None:
        if not isinstance(graph_id, str) or not graph_id:
            raise reject("invalid_type", "graph_id", "graph_id must be a non-empty string", value=graph_id, expected="non-empty string")
        self.graph_id = graph_id
        self._nodes: dict[str, Node] = {}
        self._links: dict[str, Link] = {}
        self._interface: dict[str, InterfaceItem] = {}
        self._controls: dict[str, dict[str, Any]] = {}
        self._node_seq = self._socket_seq = self._interface_seq = 0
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
            raise reject("unknown_link", "link", f"unknown link {handle!r}", value=handle, expected="existing link handle", domain=list(self._links))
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
            raise reject("invalid_type", "socket", "socket handle must look like <node>:<direction>:<id>", value=handle, expected="socket handle")
        if handle in self._retired_sockets:
            raise reject("stale_handle", "socket", f"socket handle {handle!r} is retired", value=handle, expected="active socket handle")
        node_handle, direction, socket_id = handle.split(":", 2)
        node = self._require_node(node_handle)
        for sock in node.inputs if direction == INPUT else node.outputs:
            if sock.id == socket_id:
                return copy.deepcopy(sock)
        raise reject("unknown_socket", "socket", f"node {node_handle!r} has no {direction} socket {socket_id!r}", value=handle, expected="existing socket handle", domain=[sock.handle for sock in (*node.inputs, *node.outputs)])

    def _require_node(self, handle: str) -> Node:
        if not isinstance(handle, str) or not handle:
            raise reject("invalid_type", "handle", "node handle must be a non-empty string", value=handle, expected="non-empty node handle string")
        if handle in self._retired_nodes:
            raise reject("stale_handle", "handle", f"node handle {handle!r} is retired", value=handle, expected="active node handle")
        node = self._nodes.get(handle)
        if node is None:
            raise reject("unknown_handle", "handle", f"node handle {handle!r} not found; display names are not handles", value=handle, expected="existing node handle", domain=list(self._nodes))
        return node

    def _require_node_field(self, handle: Any, field_name: str) -> Node:
        try:
            return self._require_node(handle)
        except ValidationError as err:
            raise reject(err.code, field_name, err.message, value=err.value, expected=err.expected, domain=err.domain) from None

    def _require_interface(self, identifier: Any) -> InterfaceItem:
        if not isinstance(identifier, str) or not identifier:
            raise reject("invalid_type", "identifier", "interface identifier must be a non-empty string", value=identifier, expected="non-empty interface identifier")
        if identifier in self._retired_interface:
            raise reject("stale_handle", "identifier", f"interface identifier {identifier!r} is retired", value=identifier, expected="active interface identifier")
        item = self._interface.get(identifier)
        if item is None:
            raise reject("unknown_interface_item", "identifier", f"unknown interface item {identifier!r}", value=identifier, expected="existing interface identifier", domain=list(self._interface))
        return item

    def _interface_error_name(self, item: InterfaceItem) -> str:
        matches = sum(1 for other in self._interface.values() if other.name == item.name)
        return item.name if item.name and matches == 1 else item.identifier

    def _socket_error_name(self, node: Node, sock: Socket) -> str:
        peers = node.inputs if sock.direction == INPUT else node.outputs
        matches = sum(1 for other in peers if other.name == sock.name)
        return sock.name if sock.name and matches == 1 else sock.id

    def _require_socket(self, node: Node, direction: str, socket_id: Any) -> Socket:
        _check_direction(direction)
        if not isinstance(socket_id, str) or not socket_id:
            raise reject("invalid_type", "socket_id", "socket_id must be a non-empty string", value=socket_id, expected="non-empty socket id")
        socks = node.inputs if direction == INPUT else node.outputs
        for sock in socks:
            if sock.id == socket_id:
                return sock
        if socket_handle(node.handle, direction, socket_id) in self._retired_sockets:
            raise reject("stale_handle", "socket_id", f"socket {node.handle}:{direction}:{socket_id} is retired", value=socket_id, expected="active socket id")
        raise reject("unknown_socket", "socket_id", f"node {node.handle!r} has no {direction} socket {socket_id!r}", value=socket_id, expected=f"existing {direction} socket id", domain=[sock.id for sock in socks])

    # ── handle / identifier generation ───────────────────────────────────────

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

    # ── node mutation ────────────────────────────────────────────────────────

    def add_node(self, node_type: Any, *, handle: Any = None, name: Any = None, label: Any = "", inputs: Any = None, outputs: Any = None, props: Any = None) -> str:
        if not isinstance(node_type, str) or not node_type:
            raise reject("invalid_type", "type", "node type must be a non-empty string", value=node_type, expected="non-empty node type string")
        if handle is None:
            resolved_handle = self._next_node_handle()
        else:
            if not isinstance(handle, str) or not handle or ":" in handle:
                raise reject("invalid_type", "handle", "node handle must be a non-empty string without ':'", value=handle, expected="non-empty node handle")
            if handle in self._nodes:
                raise reject("duplicate_handle", "handle", f"node handle {handle!r} already exists", value=handle, expected="unique node handle")
            if handle in self._retired_nodes:
                raise reject("stale_handle", "handle", f"node handle {handle!r} is retired and cannot be reused", value=handle, expected="fresh node handle")
            resolved_handle = handle
        resolved_name = require_text(node_type if name is None else name, "name")
        resolved_label = require_text(label, "label", allow_empty=True)
        normalized_props: dict[str, Any] = {}
        if props is not None:
            if not isinstance(props, Mapping):
                raise reject("invalid_type", "props", "props must be a mapping", value=props, expected="mapping of property names to finite scalars")
            for key, value in props.items():
                if not isinstance(key, str) or not key:
                    raise reject("invalid_type", "props", "property names must be non-empty strings", value=key, expected="non-empty property name")
                try:
                    normalized_props[key] = validate_scalar(key, value)
                except ValidationError as err:
                    raise err.with_prefix("props.") from None
        built_inputs = self._build_socket_list(resolved_handle, INPUT, [] if inputs is None else inputs)
        built_outputs = self._build_socket_list(resolved_handle, OUTPUT, [] if outputs is None else outputs)
        self._nodes[resolved_handle] = Node(handle=resolved_handle, type=node_type, name=resolved_name, label=resolved_label, props=normalized_props, inputs=built_inputs, outputs=built_outputs)
        return resolved_handle

    def _build_socket_list(self, node_handle_value: str, direction: str, descriptors: Any) -> list[Socket]:
        base = "inputs" if direction == INPUT else "outputs"
        if isinstance(descriptors, (str, bytes, Mapping)) or not isinstance(descriptors, Sequence):
            raise reject("invalid_type", base, "sockets must be a sequence of descriptors", value=descriptors, expected="sequence of socket descriptors")
        allowed = {"id", "name", "type", "enabled", "multi_input", "default"}
        seen: set[str] = set()
        built: list[Socket] = []
        for index, descriptor in enumerate(descriptors):
            prefix = f"{base}[{index}]"
            if isinstance(descriptor, Socket):
                sock_id, sock_name, socket_type = descriptor.id, descriptor.name, descriptor.socket_type
                enabled, multi_input = descriptor.enabled, descriptor.multi_input
                default = descriptor.default_value if descriptor.has_default else _UNSET
            elif isinstance(descriptor, Mapping):
                for key in descriptor:
                    if key not in allowed:
                        raise reject("unknown_field", f"{prefix}.{key}", f"unknown socket field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed)))
                sock_id = descriptor.get("id")
                sock_name = descriptor.get("name", sock_id)
                socket_type = descriptor.get("type")
                enabled = descriptor.get("enabled", True)
                multi_input = descriptor.get("multi_input", False)
                default = descriptor.get("default", _UNSET)
            else:
                raise reject("invalid_type", prefix, "socket descriptor must be a mapping", value=descriptor, expected="socket descriptor mapping")
            try:
                if not isinstance(sock_id, str) or not sock_id or ":" in sock_id:
                    raise reject("invalid_type", "id", "socket id must be a non-empty string without ':'", value=sock_id, expected="non-empty socket id")
                if sock_id in seen:
                    raise reject("duplicate_socket", "id", f"duplicate socket id {sock_id!r} in {direction} sockets", value=sock_id, expected="unique socket id per direction")
                seen.add(sock_id)
                sock_handle = socket_handle(node_handle_value, direction, sock_id)
                if sock_handle in self._retired_sockets:
                    raise reject("stale_handle", "id", f"socket handle {sock_handle!r} is retired and cannot be reused", value=sock_id, expected="fresh socket id")
                sock_name = require_text(sock_id if sock_name is None else sock_name, "name")
                if not isinstance(socket_type, str) or socket_type not in SOCKET_TYPES:
                    raise reject("invalid_type", "type", f"socket type {socket_type!r} is not supported; expected one of {list(SOCKET_TYPES)!r}", value=socket_type, expected="supported socket type", domain=list(SOCKET_TYPES))
                if not isinstance(enabled, bool):
                    raise reject("invalid_type", "enabled", "enabled must be a boolean", value=enabled, expected="boolean")
                if not isinstance(multi_input, bool):
                    raise reject("invalid_type", "multi_input", "multi_input must be a boolean", value=multi_input, expected="boolean")
                if direction == OUTPUT and multi_input:
                    raise reject("invalid_enum", "multi_input", "multi_input is only valid for input sockets", value=multi_input, expected="false for outputs", domain=[False])
                has_default = default is not _UNSET and default is not None
                default_value = None
                if has_default:
                    spec = spec_for_socket_type(socket_type)
                    if spec is None:
                        raise reject("invalid_type", "default", f"socket type {socket_type} does not accept a default value", value=default, expected=f"no default for {socket_type}")
                    default_value = validate_value("default", default, spec)
            except ValidationError as err:
                raise err.with_prefix(prefix + ".") from None
            built.append(Socket(node=node_handle_value, id=sock_id, name=sock_name, direction=direction, socket_type=socket_type, index=index, enabled=enabled, multi_input=multi_input, default_value=default_value, has_default=has_default))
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
        self._require_node(handle).name = require_text(name, "name")

    def set_node_label(self, handle: str, label: Any) -> None:
        self._require_node(handle).label = require_text(label, "label", allow_empty=True)

    def set_node_prop(self, handle: str, prop: Any, value: Any, *, spec: FieldSpec | None = None) -> Any:
        node = self._require_node(handle)
        prop_name = require_text(prop, "prop")
        normalized = validate_value(prop_name, value, spec) if spec is not None else validate_scalar(prop_name, value)
        node.props[prop_name] = normalized
        return normalized

    def add_socket(self, handle: str, direction: str, socket_id: Any = None, *, name: Any, socket_type: Any, index: int | None = None, enabled: bool = True, multi_input: bool = False, default_value: Any = _UNSET) -> str:
        node = self._require_node(handle)
        _check_direction(direction)
        if socket_id is None:
            socket_id = self._next_socket_id(node, direction)
        socks = node.inputs if direction == INPUT else node.outputs
        if any(sock.id == socket_id for sock in socks):
            raise reject("duplicate_socket", "id", f"duplicate socket id {socket_id!r} in {direction} sockets", value=socket_id, expected="unique socket id per direction")
        descriptor: dict[str, Any] = {"id": socket_id, "name": name, "type": socket_type, "enabled": enabled, "multi_input": multi_input}
        if default_value is not _UNSET:
            descriptor["default"] = default_value
        built = self._build_socket_list(handle, direction, [descriptor])[0]
        if index is None:
            position = len(socks)
        else:
            if isinstance(index, bool) or not isinstance(index, int) or index < 0 or index > len(socks):
                raise reject("out_of_range", "index", f"index={index!r} is out of range; legal domain: integer in [0, {len(socks)}]", value=index, expected=f"integer in [0, {len(socks)}]", domain={"minimum": 0, "maximum": len(socks)})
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
        sock = self._require_socket(self._require_node(handle), direction, socket_id)
        sock.name = require_text(new_name, "name")
        return sock.handle

    def set_socket_default(self, handle: str, direction: str, socket_id: str, value: Any, *, spec: FieldSpec | None = None) -> Any:
        node = self._require_node(handle)
        _check_direction(direction)
        if direction != INPUT:
            raise reject("invalid_direction", "direction", f"default values only exist on input sockets; got {direction}", value=direction, expected=INPUT, domain=[INPUT])
        sock = self._require_socket(node, direction, socket_id)
        error_name = self._socket_error_name(node, sock)
        if any(link.to_node == handle and link.to_socket == socket_id for link in self._links.values()):
            raise reject("input_is_linked", error_name, f"input socket {sock.name!r} ({sock.id}) is linked; change the upstream value or unlink it first", value=value, expected="unlinked input socket")
        effective = spec if spec is not None else spec_for_socket_type(sock.socket_type)
        if effective is None:
            raise reject("invalid_type", error_name, f"socket type {sock.socket_type} does not accept a default value", value=value, expected=f"no default for {sock.socket_type}")
        normalized = validate_value(error_name, value, effective)
        sock.default_value = normalized
        sock.has_default = True
        return normalized

    # ── links ────────────────────────────────────────────────────────────────

    def _socket_for_link(self, node: Node, socket_id: Any, expected_direction: str, field_name: str) -> Socket:
        if not isinstance(socket_id, str) or not socket_id:
            raise reject("invalid_type", field_name, f"{field_name} must be a non-empty socket id", value=socket_id, expected="non-empty socket id")
        wanted = node.outputs if expected_direction == OUTPUT else node.inputs
        for sock in wanted:
            if sock.id == socket_id:
                return sock
        other = node.inputs if expected_direction == OUTPUT else node.outputs
        other_direction = INPUT if expected_direction == OUTPUT else OUTPUT
        if any(sock.id == socket_id for sock in other):
            raise reject("invalid_direction", field_name, f"socket {socket_id!r} on node {node.handle!r} is an {other_direction} socket; expected an {expected_direction} socket", value=socket_id, expected=f"{expected_direction} socket id", domain=[sock.id for sock in wanted])
        raise reject("unknown_socket", field_name, f"node {node.handle!r} has no {expected_direction} socket {socket_id!r}", value=socket_id, expected=f"existing {expected_direction} socket id", domain=[sock.id for sock in wanted])

    def add_link(self, from_node: str, from_socket: str, to_node: str, to_socket: str) -> Link:
        source_node = self._require_node_field(from_node, "from_node")
        target_node = self._require_node_field(to_node, "to_node")
        source = self._socket_for_link(source_node, from_socket, OUTPUT, "from_socket")
        target = self._socket_for_link(target_node, to_socket, INPUT, "to_socket")
        if not types_compatible(source.socket_type, target.socket_type):
            raise reject("incompatible_socket_type", "to_socket", f"cannot link {source.socket_type} output to {target.socket_type} input {target.id!r}; expected {source.socket_type}", value=target.socket_type, expected=source.socket_type, domain=[source.socket_type])
        link = Link(source_node.handle, source.id, target_node.handle, target.id)
        if link.handle in self._links:
            raise reject("duplicate_link", "to_socket", f"link {link.handle!r} already exists", value=link.handle, expected="a new link")
        for existing in self._links.values():
            if existing.to_node == target_node.handle and existing.to_socket == target.id:
                raise reject("input_occupied", "to_socket", f"input socket {target_node.handle}:{target.id} is already linked from {existing.from_node}:{existing.from_socket}", value=target.id, expected="unlinked input socket")
        self._links[link.handle] = link
        return link

    def remove_link(self, from_node: str, from_socket: str, to_node: str, to_socket: str) -> None:
        handle = f"{from_node}:{from_socket}->{to_node}:{to_socket}"
        if handle not in self._links:
            raise reject("unknown_link", "link", f"unknown link {handle!r}", value=handle, expected="existing link handle", domain=list(self._links))
        del self._links[handle]

    # ── interface items and instance controls ────────────────────────────────

    def add_interface_item(self, item_type: Any, name: Any, *, in_out: str = "INPUT", identifier: Any = None, default_value: Any = _UNSET, min_value: Any = None, max_value: Any = None, description: Any = "") -> str:
        if not isinstance(item_type, str) or item_type not in INTERFACE_TYPES:
            raise reject("invalid_type", "item_type", f"interface item type {item_type!r} is not supported; expected one of {list(INTERFACE_TYPES)!r}", value=item_type, expected="supported interface item type", domain=list(INTERFACE_TYPES))
        resolved_name = require_text(name, "name")
        if in_out not in IN_OUT_VALUES:
            raise reject("invalid_enum", "in_out", f"in_out={in_out!r} is not allowed; expected one of {list(IN_OUT_VALUES)!r}", value=in_out, expected="INPUT or OUTPUT", domain=list(IN_OUT_VALUES))
        resolved_description = require_text(description, "description", allow_empty=True)
        if identifier is None:
            resolved_identifier = self._next_interface_identifier()
        else:
            if not isinstance(identifier, str) or not identifier:
                raise reject("invalid_type", "identifier", "interface identifier must be a non-empty string", value=identifier, expected="non-empty interface identifier")
            if identifier in self._interface:
                raise reject("duplicate_interface_item", "identifier", f"interface identifier {identifier!r} already exists", value=identifier, expected="unique interface identifier")
            if identifier in self._retired_interface:
                raise reject("stale_handle", "identifier", f"interface identifier {identifier!r} is retired and cannot be reused", value=identifier, expected="fresh interface identifier")
            resolved_identifier = identifier
        low, high = validate_interface_range(item_type, min_value, max_value)
        has_default = default_value is not _UNSET and default_value is not None
        normalized_default = None
        if has_default:
            spec = spec_for_interface_type(item_type, minimum=low, maximum=high)
            if spec is None:
                raise reject("invalid_type", "default_value", f"interface item type {item_type} does not accept a default value", value=default_value, expected=f"no default for {item_type}")
            normalized_default = validate_value("default_value", default_value, spec)
        self._interface[resolved_identifier] = InterfaceItem(identifier=resolved_identifier, name=resolved_name, item_type=item_type, in_out=in_out, default_value=normalized_default, has_default=has_default, min_value=low, max_value=high, description=resolved_description)
        return resolved_identifier

    def rename_interface_item(self, identifier: str, new_name: Any) -> None:
        self._require_interface(identifier).name = require_text(new_name, "name")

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
            raise reject("invalid_type", "default_value", f"interface item type {item.item_type} does not accept a default value", value=value, expected=f"no default for {item.item_type}")
        normalized = validate_value("default_value", value, spec)
        item.default_value = normalized
        item.has_default = True
        return normalized

    def set_interface_item_range(self, identifier: str, *, min_value: Any = _UNSET, max_value: Any = _UNSET) -> None:
        item = self._require_interface(identifier)
        low, high = validate_interface_range(item.item_type, item.min_value if min_value is _UNSET else min_value, item.max_value if max_value is _UNSET else max_value)
        spec = spec_for_interface_type(item.item_type, minimum=low, maximum=high)
        error_name = self._interface_error_name(item)
        if item.has_default:
            try:
                validate_value("default_value", item.default_value, spec)
            except ValidationError as err:
                raise reject(err.code, "default_value", err.message, value=err.value, expected=err.expected, domain=err.domain) from None
        for instance_id, values in self._controls.items():
            if identifier in values:
                try:
                    validate_value(error_name, values[identifier], spec)
                except ValidationError as err:
                    raise reject(err.code, error_name, f"existing control on instance {instance_id!r}: {err.message}", value=err.value, expected=err.expected, domain=err.domain) from None
        item.min_value = low
        item.max_value = high

    def set_control(self, instance_id: Any, identifier: str, value: Any, *, spec: FieldSpec | None = None) -> Any:
        if not isinstance(instance_id, str) or not instance_id:
            raise reject("invalid_type", "instance_id", "instance_id must be a non-empty string", value=instance_id, expected="non-empty instance identifier")
        item = self._require_interface(identifier)
        effective = spec_for_interface_type(item.item_type, minimum=item.min_value, maximum=item.max_value)
        if effective is None:
            raise reject("invalid_type", "value", f"interface item type {item.item_type} does not accept a control value", value=value, expected=f"no control value for {item.item_type}")
        if spec is not None:
            if spec.kind != effective.kind:
                raise reject("invalid_type", "spec", f"constraint kind {spec.kind!r} does not match interface item type {item.item_type}", value=spec.kind, expected=effective.kind)
            effective = merge_specs(effective, spec)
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
        raise reject("control_missing", self._interface_error_name(item), f"no control value set for instance {instance_id!r} and item {identifier!r}", value=None, expected="a control value set for this instance")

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
        clone._node_seq, clone._socket_seq, clone._interface_seq = self._node_seq, self._socket_seq, self._interface_seq
        clone._retired_nodes, clone._retired_sockets, clone._retired_interface = set(self._retired_nodes), set(self._retired_sockets), set(self._retired_interface)
        return clone

    def clone(self) -> "Graph":
        return self._clone()

    def _adopt(self, other: "Graph") -> None:
        self._nodes, self._links, self._interface, self._controls = other._nodes, other._links, other._interface, other._controls
        self._node_seq, self._socket_seq, self._interface_seq = other._node_seq, other._socket_seq, other._interface_seq
        self._retired_nodes, self._retired_sockets, self._retired_interface = other._retired_nodes, other._retired_sockets, other._retired_interface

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
        raise reject("invalid_write", "write", f"unsupported write operation {type(write).__name__}", value=type(write).__name__, expected="SetControlWrite, SetNodePropWrite, SetSocketDefaultWrite or RenameNodeWrite")

    def apply_writes(self, writes: Sequence[Any]) -> list[Any]:
        """Validate every write on a working clone, then commit all or nothing."""
        if isinstance(writes, (str, bytes)) or not isinstance(writes, Sequence):
            raise reject("invalid_type", "writes", "writes must be a sequence of write operations", value=writes, expected="sequence of write operations")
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
            "nodes": [snapshot_node(node) for node in self._nodes.values()],
            "links": [{"from_node": link.from_node, "from_socket": link.from_socket, "to_node": link.to_node, "to_socket": link.to_socket} for link in self._links.values()],
            "interface": [snapshot_interface(item) for item in self._interface.values()],
            "controls": {instance_id: {identifier: jsonable(value) for identifier, value in values.items()} for instance_id, values in self._controls.items()},
        }

    def fingerprint(self) -> str:
        canonical = json.dumps(self.to_snapshot(), sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    @classmethod
    def from_snapshot(cls, snapshot: Any) -> "Graph":
        """Rebuild a graph from a persisted snapshot, rejecting any corruption."""
        normalized = validate_snapshot(snapshot)
        graph = cls(graph_id=normalized["graph_id"])
        for record in normalized["nodes"]:
            inputs = [Socket(node=record["handle"], **item) for item in record["inputs"]]
            outputs = [Socket(node=record["handle"], **item) for item in record["outputs"]]
            node = Node(handle=record["handle"], type=record["type"], name=record["name"], label=record["label"], props=record["props"], inputs=inputs, outputs=outputs)
            graph._nodes[node.handle] = node
        for item in normalized["links"]:
            link = Link(**item)
            graph._links[link.handle] = link
        for item in normalized["interface"]:
            graph._interface[item["identifier"]] = InterfaceItem(**item)
        graph._controls = normalized["controls"]
        return graph
