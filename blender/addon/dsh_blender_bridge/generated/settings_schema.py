"""Generated settings-schema validator from contracts/source/protocol.json.

Do not edit; run node scripts/gen.mjs.

Source: contracts/source/protocol.json
source-sha256: 3678c38bfe2f349ee657815500be97991c01d98ad0bdf2c4a796cfd7c1ab4da7
"""

from __future__ import annotations

import re

from ..gateway_schema import SETTINGS_SCHEMA


def _type_ok(expected, value):
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "boolean":
        return isinstance(value, bool)
    return True


def _check_node(schema, value, at):
    """Return an error string for the schema subset used by config/gateway.json."""
    if not isinstance(schema, dict):
        return None
    expected = schema.get("type")
    if isinstance(expected, str) and not _type_ok(expected, value):
        return "%s must be %s" % (at, expected)
    enum = schema.get("enum")
    if isinstance(enum, list) and value not in enum:
        return "%s must be one of %s" % (at, "/".join(str(item) for item in enum))
    if isinstance(value, str):
        minimum = schema.get("minLength")
        if isinstance(minimum, int) and len(value) < minimum:
            return "%s must be at least %d characters" % (at, minimum)
        pattern = schema.get("pattern")
        if isinstance(pattern, str) and re.search(pattern, value) is None:
            return "%s does not match %s" % (at, pattern)
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        minimum = schema.get("minimum")
        if isinstance(minimum, (int, float)) and value < minimum:
            return "%s must be >= %s" % (at, minimum)
        maximum = schema.get("maximum")
        if isinstance(maximum, (int, float)) and value > maximum:
            return "%s must be <= %s" % (at, maximum)
        return None
    if isinstance(value, list):
        min_items = schema.get("minItems")
        if isinstance(min_items, int) and len(value) < min_items:
            return "%s must have at least %d items" % (at, min_items)
        items = schema.get("items")
        if isinstance(items, dict):
            for index, item in enumerate(value):
                error = _check_node(items, item, "%s[%d]" % (at, index))
                if error:
                    return error
        return None
    if isinstance(value, dict):
        for key in schema.get("required") or []:
            if key not in value:
                return "%s.%s missing field %s" % (at, key, key)
        properties = schema.get("properties") or {}
        patterns = schema.get("patternProperties") or {}
        additional = schema.get("additionalProperties")
        for key, item in value.items():
            if key in properties:
                error = _check_node(properties[key], item, at + "." + key)
                if error:
                    return error
                continue
            matching = [node for pattern, node in patterns.items() if re.search(pattern, key)]
            if matching:
                for node in matching:
                    error = _check_node(node, item, at + "." + key)
                    if error:
                        return error
                continue
            if additional is False:
                return "%s.%s does not allow field %s" % (at, key, key)
            if isinstance(additional, dict):
                error = _check_node(additional, item, at + "." + key)
                if error:
                    return error
    return None


def validate_payload(payload):
    return _check_node(SETTINGS_SCHEMA, payload, "settings")
