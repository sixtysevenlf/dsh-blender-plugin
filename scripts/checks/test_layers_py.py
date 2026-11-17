#!/usr/bin/env python
"""AST rules for Python test files; called by test-layers.mjs.

Keep this script dependency-free: it only needs the standard library and runs
inside the selected project interpreter.
"""
from __future__ import annotations

import ast
import json
import os
import sys
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
LAYER = sys.argv[2]
FILES = json.loads(sys.argv[3])

SOURCE_ROOTS = ("src", "runtime", "blender", "extension", "config", ".github", "docs")
FORBIDDEN_EXT = {".ts", ".mts", ".cts", ".py", ".yml", ".yaml"}
SAFE_EXT = {".json", ".toml", ".md", ".txt", ".mjs", ".js", ".cjs", ".zip"}
GENERATED = (
    ".generated.ts",
    "blender/addon/dsh_blender_bridge/gateway_schema.py",
    "blender/addon/dsh_blender_bridge/availability_schema.py",
    "extension/dsh_blender_bridge/gateway_schema.py",
    "extension/dsh_blender_bridge/availability_schema.py",
    "config/py-versions.json",
)


def posix(value: Path | str) -> str:
    return str(value).replace(os.sep, "/")


def normalize(value: str | None) -> str | None:
    if not value:
        return None
    candidate = Path(value)
    if not candidate.is_absolute():
        candidate = ROOT / candidate
    try:
        relative = candidate.resolve().relative_to(ROOT)
    except ValueError:
        return None
    return posix(relative)


def is_generated(file: str) -> bool:
    return file.endswith(".generated.ts") or file in GENERATED


def is_source(file: str) -> bool:
    return any(file == root or file.startswith(root + "/") for root in SOURCE_ROOTS)


def evaluate(node: ast.AST | None, env: dict[str, str | None], file: Path, seen: set[str]) -> str | None:
    if node is None:
        return None
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name):
        if node.id in env:
            return env[node.id]
        if node.id == "__file__":
            return str(file)
        return None
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
        left = evaluate(node.left, env, file, seen)
        right = evaluate(node.right, env, file, seen)
        if left is None or right is None:
            return None
        return str(Path(left) / right)
    if isinstance(node, ast.Attribute):
        key = ast.unparse(node)
        if key in seen:
            return None
        seen.add(key)
        value = evaluate(node.value, env, file, seen)
        seen.discard(key)
        if value is None:
            return None
        if node.attr in {"parent", "dir"}:
            return str(Path(value).parent)
        if node.attr in {"resolve", "absolute", "read_text", "read_bytes"}:
            return value
        return None
    if isinstance(node, ast.Subscript):
        if isinstance(node.value, ast.Attribute) and node.value.attr == "parents":
            base = evaluate(node.value.value, env, file, seen)
            if base is not None and isinstance(node.slice, ast.Constant) and isinstance(node.slice.value, int):
                parts = Path(base).parents
                if node.slice.value < len(parts):
                    return str(parts[node.slice.value])
            return None
        value = evaluate(node.value, env, file, seen)
        if value is None:
            return None
        index = evaluate(node.slice, env, file, seen)
        if isinstance(node.slice, ast.Constant) and isinstance(node.slice.value, int):
            parts = Path(value).parents
            if node.slice.value < len(parts):
                return str(parts[node.slice.value])
        if index is not None and index.isdigit():
            parts = Path(value).parents
            if int(index) < len(parts):
                return str(parts[int(index)])
        return None
    if isinstance(node, ast.Call):
        name = ""
        if isinstance(node.func, ast.Name):
            name = node.func.id
        elif isinstance(node.func, ast.Attribute):
            name = node.func.attr
        if name == "Path" and node.args:
            return evaluate(node.args[0], env, file, seen)
        if name in {"resolve", "absolute"}:
            if node.args:
                return evaluate(node.args[0], env, file, seen)
            if isinstance(node.func, ast.Attribute):
                return evaluate(node.func.value, env, file, seen)
            return None
        if name == "dirname" and node.args:
            value = evaluate(node.args[0], env, file, seen)
            return str(Path(value).parent) if value else None
        if name == "join":
            parts = [evaluate(arg, env, file, seen) for arg in node.args]
            if any(part is None for part in parts):
                return None
            return str(Path(parts[0]).joinpath(*parts[1:]))
        if name in {"getcwd", "abspath"} and node.args:
            return evaluate(node.args[0], env, file, seen)
    return None


def function_read_helpers(tree: ast.Module) -> dict[str, tuple[list[str], ast.AST]]:
    helpers: dict[str, tuple[list[str], ast.AST]] = {}
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        params = {arg.arg for arg in node.args.args}
        if not params:
            continue
        for child in ast.walk(node):
            target = None
            if isinstance(child, ast.Call):
                name = child.func.attr if isinstance(child.func, ast.Attribute) else (
                    child.func.id if isinstance(child.func, ast.Name) else ""
                )
                if name in {"read_text", "read_bytes"} and isinstance(child.func, ast.Attribute):
                    target = child.func.value
                elif name == "open" and child.args:
                    target = child.args[0]
            if target is not None and any(
                isinstance(part, ast.Name) and part.id in params for part in ast.walk(target)
            ):
                helpers[node.name] = ([arg.arg for arg in node.args.args], target)
                break
    return helpers


def evaluate_constants(tree: ast.Module, file: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    for node in tree.body:
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        target = node.targets[0]
        if not isinstance(target, ast.Name):
            continue
        value = evaluate(node.value, env, file, set())
        if value is not None:
            env[target.id] = value
    return env


def read_calls(tree: ast.Module):
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        name = ""
        if isinstance(node.func, ast.Name):
            name = node.func.id
        elif isinstance(node.func, ast.Attribute):
            name = node.func.attr
        if name in {"read_text", "read_bytes"} and isinstance(node.func, ast.Attribute):
            yield node, node.func.value
        elif name == "open":
            mode = ""
            if len(node.args) > 1 and isinstance(node.args[1], ast.Constant):
                mode = str(node.args[1].value)
            if "w" in mode or "a" in mode or "+" in mode:
                continue
            if node.args:
                yield node, node.args[0]


def main() -> int:
    violations: list[dict] = []
    for relative in FILES:
        file = ROOT / relative
        text = file.read_text(encoding="utf-8")
        tree = ast.parse(text, filename=str(file))
        constants = evaluate_constants(tree, file)
        helpers = function_read_helpers(tree)
        helper_targets = {id(target) for _, target in helpers.values()}
        source_reads = 0
        literal_counts: list[tuple[int, str]] = []

        def add(rule: str, line: int, detail: str) -> None:
            violations.append(
                {
                    "kind": "layer",
                    "layer": LAYER,
                    "rule": f"{LAYER}/{rule}",
                    "file": relative,
                    "line": line,
                    "detail": detail,
                }
            )

        def handle(
            target: ast.AST, line: int, node: ast.Call, force: bool = False, env=None
        ) -> None:
            nonlocal source_reads
            if id(target) in helper_targets and not force:
                return
            resolved = evaluate(target, env if env is not None else constants, file, set())
            if LAYER == "unit":
                path = normalize(resolved)
                if path and is_source(path):
                    add("no-repo-source", line, f"reads {path}")
                return
            if LAYER != "contract":
                return
            path = normalize(resolved)
            source = (
                path is None
                or (Path(path).suffix.lower() in FORBIDDEN_EXT and not is_generated(path))
                or (Path(path).suffix.lower() not in SAFE_EXT and not is_generated(path))
            )
            if source:
                source_reads += 1
                add("no-source-text", line, f"reads source text {path}" if path else "unresolved source read")

        for node, target in read_calls(tree):
            handle(target, node.lineno, node)

        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                helper = helpers.get(node.func.id)
                if helper is None:
                    continue
                params, target = helper
                env = dict(constants)
                for index, argument in enumerate(node.args):
                    if index < len(params):
                        env[params[index]] = evaluate(argument, constants, file, set())
                handle(target, node.lineno, node, force=True, env=env)

        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                if node.func.attr in {"run", "Popen", "call", "check_output", "check_call"}:
                    text = " ".join(
                        str(arg.value)
                        for arg in ast.walk(node)
                        if isinstance(arg, ast.Constant) and isinstance(arg.value, str)
                    )
                    if any(marker in text for marker in ("scripts/check-", "scripts/gate", "npm run check")):
                        add("no-gate-spawn", node.lineno, "spawns " + text[:100])

        for node in ast.walk(tree):
            if not isinstance(node, ast.Assert) or source_reads == 0 or LAYER != "contract":
                continue
            test = node.test
            if not isinstance(test, ast.Compare) or len(test.ops) != 1 or not isinstance(test.ops[0], ast.Eq):
                continue
            left, right = test.left, test.comparators[0]
            if isinstance(right, ast.Constant) and isinstance(right.value, int) and _is_len(left):
                literal_counts.append((node.lineno, str(right.value)))
            if isinstance(left, ast.Constant) and isinstance(left.value, int) and _is_len(right):
                literal_counts.append((node.lineno, str(left.value)))
        for line, value in literal_counts:
            add("no-literal-count", line, "literal count " + value)

    print(json.dumps(violations))
    return 0


def _is_len(node: ast.AST) -> bool:
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "len"
    )


if __name__ == "__main__":
    raise SystemExit(main())
