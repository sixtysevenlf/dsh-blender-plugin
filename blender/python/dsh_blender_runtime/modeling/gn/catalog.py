# -*- coding: utf-8 -*-
"""Runtime-verified Geometry Nodes node catalog with semantic search and versioned cache.

Pure catalog logic (records, search, provenance, degradation, cache) uses only the
standard library. The bpy-dependent probe lives in probe_runtime_catalog: it creates
one temporary GeometryNodeTree, attempts every candidate node type one by one in that
real tree, records only the nodes that were actually created, and removes the
temporary tree before returning. Missing descriptions stay empty and are flagged.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping

SCHEMA_VERSION = 1

# Shader nodes whose math/utility semantics are usable inside a GeometryNodeTree.
SHADER_MATH_NODES = (
    "ShaderNodeMath",
    "ShaderNodeVectorMath",
    "ShaderNodeMapRange",
    "ShaderNodeClamp",
    "ShaderNodeMix",
    "ShaderNodeSeparateXYZ",
    "ShaderNodeCombineXYZ",
)

# Small curated alias table for natural-language/task words that RNA labels do not carry.
# The runtime catalog owns interface facts; this only supplements discovery.
NODE_ALIASES: dict[str, tuple[str, ...]] = {
    "GeometryNodeMeshGrid": ("grid", "lattice", "plane"),
    "GeometryNodeMeshLine": ("line", "row", "array"),
    "GeometryNodeInstanceOnPoints": ("instance", "instancing", "points", "array"),
    "GeometryNodeMeshToPoints": ("points", "vertices"),
    "GeometryNodeRealizeInstances": ("realize", "instances"),
    "GeometryNodeSetPosition": ("offset", "displace", "move"),
    "GeometryNodeInputPosition": ("position", "coordinates"),
    "GeometryNodeInputIndex": ("index",),
    "ShaderNodeMath": ("math", "arithmetic", "operation"),
    "ShaderNodeVectorMath": ("vector math", "vector", "operation"),
    "GeometryNodeSampleNearestSurface": ("surface", "nearest", "sample"),
    "GeometryNodeProximity": ("surface", "distance", "proximity"),
    "GeometryNodeRaycast": ("surface", "raycast", "hit"),
    "GeometryNodeSetShadeSmooth": ("surface", "shade", "smooth"),
}

EXCLUDED_ENUM_PROPERTIES = frozenset({"bl_icon", "icon", "warning_propagation"})
EXCLUDED_ENUM_ITEMS = frozenset({"", "NONE"})


@dataclass(frozen=True)
class NodeRecord:
    """One node type that was actually creatable in the runtime temporary tree."""

    id: str
    label: str
    description: str
    category: str
    keywords: tuple[str, ...] = ()
    properties: Mapping[str, tuple[str, ...]] = field(default_factory=dict)
    inputs: tuple[Mapping[str, Any], ...] = ()
    outputs: tuple[Mapping[str, Any], ...] = ()

    @property
    def description_missing(self) -> bool:
        return not self.description.strip()

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "description": self.description,
            "description_missing": self.description_missing,
            "category": self.category,
            "keywords": list(self.keywords),
            "properties": {key: list(value) for key, value in self.properties.items()},
            "inputs": [dict(item) for item in self.inputs],
            "outputs": [dict(item) for item in self.outputs],
        }


@dataclass(frozen=True)
class ExcludedRecord:
    """A candidate class that could not be created in the runtime temporary tree."""

    id: str
    category: str
    reason: str


@dataclass(frozen=True)
class SearchHit:
    id: str
    label: str
    description: str
    description_missing: bool
    category: str
    keywords: tuple[str, ...]
    properties: Mapping[str, tuple[str, ...]]
    score: int
    matched_fields: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "description": self.description,
            "description_missing": self.description_missing,
            "category": self.category,
            "keywords": list(self.keywords),
            "properties": {key: list(value) for key, value in self.properties.items()},
            "score": self.score,
            "matched_fields": list(self.matched_fields),
        }


@dataclass(frozen=True)
class SearchResult:
    query: str
    validated: Mapping[str, Any]
    total: int
    returned: int
    truncated: bool
    limit: int
    offset: int
    hits: tuple[SearchHit, ...]
    degraded: bool
    reason: str | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "query": self.query,
            "validated": dict(self.validated),
            "total": self.total,
            "returned": self.returned,
            "truncated": self.truncated,
            "limit": self.limit,
            "offset": self.offset,
            "hits": [hit.to_dict() for hit in self.hits],
            "degraded": self.degraded,
            "reason": self.reason,
        }


@dataclass(frozen=True)
class Catalog:
    runtime: Mapping[str, Any]
    records: tuple[NodeRecord, ...]
    excluded: tuple[ExcludedRecord, ...] = ()
    candidates: int = 0
    creatable: int = 0
    missing_descriptions: int = 0
    schema_version: int = SCHEMA_VERSION
    available: bool = True
    degraded: bool = False
    reason: str | None = None

    def _validated(self) -> dict[str, Any]:
        return {
            "available": self.available,
            "degraded": self.degraded,
            "schema_version": self.schema_version,
            "blender_version": self.runtime.get("blender_version"),
            "version_identity": self.runtime.get("version_identity"),
        }

    def ids(self) -> list[str]:
        return [record.id for record in self.records]

    def record(self, node_id: str) -> NodeRecord | None:
        for record in self.records:
            if record.id == node_id:
                return record
        return None

    def describe(self, node_id: str) -> dict[str, Any]:
        record = self.record(node_id)
        validated = self._validated()
        if record is None:
            return {
                "found": False,
                "id": node_id,
                "label": "",
                "description": "",
                "description_missing": True,
                "category": None,
                "keywords": [],
                "properties": {},
                "inputs": [],
                "outputs": [],
                "validated": validated,
                "degraded": self.degraded,
                "reason": self.reason,
            }
        return {
            "found": True,
            "id": record.id,
            "label": record.label,
            "description": record.description,
            "description_missing": record.description_missing,
            "category": record.category,
            "keywords": list(record.keywords),
            "properties": {key: list(value) for key, value in record.properties.items()},
            "inputs": [dict(item) for item in record.inputs],
            "outputs": [dict(item) for item in record.outputs],
            "validated": validated,
            "degraded": self.degraded,
            "reason": self.reason,
        }

    def summary(self) -> dict[str, Any]:
        return {
            "available": self.available,
            "degraded": self.degraded,
            "reason": self.reason,
            "schema_version": self.schema_version,
            "version_identity": self.runtime.get("version_identity"),
            "blender_version": self.runtime.get("blender_version"),
            "candidates": self.candidates,
            "creatable": self.creatable,
            "missing_descriptions": self.missing_descriptions,
            "excluded": len(self.excluded),
        }

    def search(self, query: str, *, limit: int = 20, offset: int = 0) -> SearchResult:
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
            raise ValueError("limit must be a positive integer")
        if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
            raise ValueError("offset must be a non-negative integer")
        validated = self._validated()
        query_text = query if isinstance(query, str) else ""
        if self.degraded:
            return SearchResult(
                query=query_text,
                validated=validated,
                total=0,
                returned=0,
                truncated=False,
                limit=limit,
                offset=offset,
                hits=(),
                degraded=True,
                reason=self.reason,
            )
        tokens = [token for token in query_text.casefold().split() if token]
        if not tokens:
            return SearchResult(
                query=query_text,
                validated=validated,
                total=0,
                returned=0,
                truncated=False,
                limit=limit,
                offset=offset,
                hits=(),
                degraded=False,
                reason=None,
            )
        matches: list[tuple[int, NodeRecord, tuple[str, ...]]] = []
        for record in self.records:
            scored = _score_record(record, tokens)
            if scored is None:
                continue
            score, matched_fields = scored
            matches.append((score, record, matched_fields))
        matches.sort(key=lambda item: (-item[0], item[1].id))
        total = len(matches)
        window = matches[offset : offset + limit]
        hits = tuple(
            SearchHit(
                id=record.id,
                label=record.label,
                description=record.description,
                description_missing=record.description_missing,
                category=record.category,
                keywords=record.keywords,
                properties=record.properties,
                score=score,
                matched_fields=matched_fields,
            )
            for score, record, matched_fields in window
        )
        return SearchResult(
            query=query_text,
            validated=validated,
            total=total,
            returned=len(hits),
            truncated=offset + len(hits) < total,
            limit=limit,
            offset=offset,
            hits=hits,
            degraded=False,
            reason=None,
        )


def _score_record(record: NodeRecord, tokens: list[str]) -> tuple[int, tuple[str, ...]] | None:
    fields = {
        "label": record.label.casefold(),
        "keywords": " | ".join(record.keywords).casefold(),
        "description": record.description.casefold(),
        "id": record.id.casefold(),
        "category": record.category.casefold(),
    }
    total_score = 0
    matched: set[str] = set()
    for token in tokens:
        token_score = 0
        token_fields: set[str] = set()
        for field_name, haystack in fields.items():
            if token in haystack:
                token_fields.add(field_name)
                if field_name == "label":
                    token_score = max(token_score, 6 if haystack == token else 4)
                elif field_name == "keywords":
                    token_score = max(token_score, 3)
                elif field_name == "id":
                    token_score = max(token_score, 2)
                else:
                    token_score = max(token_score, 1)
        if not token_fields:
            return None
        total_score += token_score
        matched |= token_fields
    return total_score, tuple(sorted(matched))


def build_catalog(
    runtime: Mapping[str, Any],
    records: Iterable[NodeRecord],
    excluded: Iterable[ExcludedRecord] = (),
    *,
    candidates: int | None = None,
) -> Catalog:
    """Build an available catalog from measured records and excluded candidates."""
    record_tuple = tuple(records)
    excluded_tuple = tuple(excluded)
    creatable = len(record_tuple)
    total_candidates = creatable + len(excluded_tuple) if candidates is None else candidates
    missing = sum(1 for record in record_tuple if record.description_missing)
    return Catalog(
        runtime=dict(runtime),
        records=record_tuple,
        excluded=excluded_tuple,
        candidates=total_candidates,
        creatable=creatable,
        missing_descriptions=missing,
        schema_version=SCHEMA_VERSION,
        available=True,
        degraded=False,
        reason=None,
    )


def degraded_catalog(reason: str, runtime: Mapping[str, Any] | None = None) -> Catalog:
    """Catalog placeholder when the runtime probe is unavailable; search stays honest."""
    return Catalog(
        runtime=dict(runtime or {}),
        records=(),
        excluded=(),
        candidates=0,
        creatable=0,
        missing_descriptions=0,
        schema_version=SCHEMA_VERSION,
        available=False,
        degraded=True,
        reason=reason,
    )


def _as_text(value: Any) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def runtime_identity(bpy_module: Any) -> dict[str, Any]:
    """Capture the runtime facts that can change which node classes are creatable."""
    app = bpy_module.app
    version = getattr(app, "version_string", None)
    if not version:
        version = ".".join(str(part) for part in getattr(app, "version", ())[:3])
    info = {
        "blender_version": _as_text(version),
        "version_cycle": _as_text(getattr(app, "version_cycle", "")),
        "build_hash": _as_text(getattr(app, "build_hash", "")),
        "build_commit_timestamp": _as_text(getattr(app, "build_commit_timestamp", "")),
    }
    info["version_identity"] = f"{info['blender_version']}|{info['version_cycle']}|{info['build_hash']}"
    return info


def classify_node_class(*, is_geometry: bool, is_function: bool, is_shader: bool, bl_idname: str) -> str | None:
    """Candidate inclusion rule: GeometryNode, FunctionNode, or usable shader math node."""
    if not isinstance(bl_idname, str) or not bl_idname:
        return None
    if is_geometry:
        return "geometry"
    if is_function:
        return "function"
    if is_shader and bl_idname in SHADER_MATH_NODES:
        return "shader_math"
    return None


def extract_semantics(node: Any) -> tuple[dict[str, tuple[str, ...]], tuple[str, ...]]:
    """Collect semantic enum properties from real node RNA, excluding icon-like enums."""
    properties: dict[str, tuple[str, ...]] = {}
    keywords: list[str] = []
    rna = getattr(node, "bl_rna", None)
    raw_props = getattr(rna, "properties", None) if rna is not None else None
    if raw_props is None:
        return properties, ()
    for prop in raw_props:
        identifier = getattr(prop, "identifier", "")
        if not isinstance(identifier, str) or not identifier:
            continue
        if identifier in EXCLUDED_ENUM_PROPERTIES or identifier.endswith("_icon"):
            continue
        if getattr(prop, "type", "") != "ENUM":
            continue
        items: list[str] = []
        for item in getattr(prop, "enum_items", ()) or ():
            item_id = getattr(item, "identifier", "")
            if not isinstance(item_id, str) or item_id in EXCLUDED_ENUM_ITEMS:
                continue
            items.append(item_id)
            keywords.append(item_id.casefold())
            item_name = getattr(item, "name", "")
            if isinstance(item_name, str) and item_name:
                folded = item_name.casefold()
                keywords.append(folded)
                keywords.extend(part for part in folded.split() if len(part) > 2)
        if items:
            properties[identifier] = tuple(items)
    return properties, tuple(dict.fromkeys(keywords))


def _socket_facts(sockets: Any) -> tuple[dict[str, Any], ...]:
    facts = []
    for sock in sockets:
        facts.append(
            {
                "id": getattr(sock, "identifier", ""),
                "name": getattr(sock, "name", ""),
                "type": getattr(sock, "bl_idname", type(sock).__name__),
                "enabled": bool(getattr(sock, "enabled", True)),
                "multi_input": bool(getattr(sock, "is_multi_input", False)),
            }
        )
    return tuple(facts)


def iter_candidates(bpy_module: Any) -> list[tuple[str, str]]:
    """Enumerate candidate node types from the connected Blender runtime."""
    types_module = bpy_module.types
    geometry_base = getattr(types_module, "GeometryNode", None)
    function_base = getattr(types_module, "FunctionNode", None)
    shader_base = getattr(types_module, "ShaderNode", None)
    found: dict[str, str] = {}
    for name in dir(types_module):
        cls = getattr(types_module, name, None)
        if not isinstance(cls, type):
            continue
        bl_idname = getattr(cls, "bl_idname", "")
        if not isinstance(bl_idname, str) or not bl_idname:
            rna = getattr(cls, "bl_rna", None)
            bl_idname = getattr(rna, "identifier", "") if rna is not None else ""
        if not isinstance(bl_idname, str) or not bl_idname:
            bl_idname = cls.__name__ if isinstance(cls.__name__, str) else ""
        if not bl_idname:
            continue
        category = classify_node_class(
            is_geometry=bool(isinstance(geometry_base, type) and issubclass(cls, geometry_base)),
            is_function=bool(isinstance(function_base, type) and issubclass(cls, function_base)),
            is_shader=bool(isinstance(shader_base, type) and issubclass(cls, shader_base)),
            bl_idname=bl_idname,
        )
        if category is not None:
            found.setdefault(bl_idname, category)
    return sorted(found.items())


def probe_runtime_catalog(bpy_module: Any, runtime_info: Mapping[str, Any]) -> Catalog:
    """Verify every candidate node type in one real temporary GeometryNodeTree."""
    data = bpy_module.data
    before_names = {group.name for group in data.node_groups}
    temp_name = "__dsh_gn_catalog_probe__"
    suffix = 0
    while temp_name in before_names:
        suffix += 1
        temp_name = f"__dsh_gn_catalog_probe_{suffix}__"
    tree = data.node_groups.new(temp_name, "GeometryNodeTree")
    candidates = iter_candidates(bpy_module)
    records: list[NodeRecord] = []
    excluded: list[ExcludedRecord] = []
    try:
        for bl_idname, category in candidates:
            try:
                node = tree.nodes.new(bl_idname)
            except Exception as exc:
                excluded.append(ExcludedRecord(id=bl_idname, category=category, reason=f"{type(exc).__name__}: {exc}"))
                continue
            try:
                rna = getattr(node, "bl_rna", None)
                label = getattr(node, "bl_label", "") or getattr(rna, "name", "") or bl_idname
                description = getattr(node, "bl_description", "") or ""
                if not isinstance(description, str):
                    description = ""
                properties, enum_keywords = extract_semantics(node)
                aliases = NODE_ALIASES.get(bl_idname, ())
                keywords = tuple(dict.fromkeys([*aliases, *enum_keywords]))
                records.append(
                    NodeRecord(
                        id=bl_idname,
                        label=str(label),
                        description=description,
                        category=category,
                        keywords=keywords,
                        properties=properties,
                        inputs=_socket_facts(node.inputs),
                        outputs=_socket_facts(node.outputs),
                    )
                )
            finally:
                tree.nodes.remove(node)
    finally:
        data.node_groups.remove(tree)
    after_names = {group.name for group in data.node_groups}
    if temp_name in after_names or after_names != before_names:
        raise RuntimeError(f"temporary GeometryNodeTree cleanup leaked: before={sorted(before_names)} after={sorted(after_names)}")
    records.sort(key=lambda record: record.id)
    excluded.sort(key=lambda entry: entry.id)
    runtime = dict(runtime_info)
    runtime["probe"] = {
        "candidates": len(candidates),
        "creatable": len(records),
        "excluded": len(excluded),
        "temp_tree_removed": True,
    }
    return build_catalog(runtime, records, excluded, candidates=len(candidates))


class CatalogCache:
    """Bounded cache keyed by runtime version identity; a new identity invalidates."""

    def __init__(self, max_entries: int = 4) -> None:
        if isinstance(max_entries, bool) or not isinstance(max_entries, int) or max_entries < 1:
            raise ValueError("max_entries must be a positive integer")
        self.max_entries = max_entries
        self.probe_calls = 0
        self._entries: dict[str, Catalog] = {}
        self._order: list[str] = []

    def get(self, identity: str, builder: Callable[[], Catalog]) -> Catalog:
        if identity in self._entries:
            self._order.remove(identity)
            self._order.append(identity)
            return self._entries[identity]
        catalog = builder()
        self.probe_calls += 1
        self._entries[identity] = catalog
        self._order.append(identity)
        while len(self._order) > self.max_entries:
            oldest = self._order.pop(0)
            self._entries.pop(oldest, None)
        return catalog

    def clear(self) -> None:
        self._entries.clear()
        self._order.clear()

    def identities(self) -> list[str]:
        return list(self._order)


_DEFAULT_CACHE = CatalogCache()


def get_catalog(
    cache: CatalogCache | None = None,
    *,
    bpy_module: Any = None,
    probe: Callable[[Any, Mapping[str, Any]], Catalog] | None = None,
    identity_fn: Callable[[Any], Mapping[str, Any]] | None = None,
) -> Catalog:
    """Return the catalog for the connected runtime, or an honest degraded catalog."""
    target_cache = _DEFAULT_CACHE if cache is None else cache
    if bpy_module is None:
        try:
            import bpy as bpy_module  # type: ignore[no-redef]
        except Exception as exc:
            return degraded_catalog(f"bpy unavailable: {type(exc).__name__}: {exc}")
    resolve_identity = runtime_identity if identity_fn is None else identity_fn
    try:
        info = dict(resolve_identity(bpy_module))
    except Exception as exc:
        return degraded_catalog(f"runtime identity unavailable: {type(exc).__name__}: {exc}")
    identity = info.get("version_identity")
    if not isinstance(identity, str) or not identity:
        return degraded_catalog("runtime identity missing version_identity", info)
    probe_fn = probe_runtime_catalog if probe is None else probe
    try:
        return target_cache.get(identity, lambda: probe_fn(bpy_module, info))
    except Exception as exc:
        return degraded_catalog(f"runtime probe failed: {type(exc).__name__}: {exc}", info)
