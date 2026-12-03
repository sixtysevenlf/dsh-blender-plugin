# ADR-0006: Python kernel, workflow, domains

## Status

Accepted.

## Context

Python modules mixed bpy access, dispatch, path facts, and domain algorithms. core owned everything, _impl packages hid implementation from the manifest digest, and there was no single Result or Failure contract.

## Decision

The package is split into kernel (K, address resolution, one dispatch, Result and Failure, paths, environment, facts, engine, runner), workflow (txn, gate, audit, contract, plan, presets, pipeline, evalharness), and five business domains (geometry, assembly, render, export, animation). Domains depend only on explicit kernel and workflow interfaces and never on each other. K.api resolves addresses; public modules declare one literal API = api({...}), and the generator reads signatures without importing bpy. The manifest digest covers every implementation .py file.

## Consequences

One call shape and one failure shape exist across Python. The digest changes whenever implementation changes, and facade/import-star layers disappear. The cost is a one-time address migration and a generator that understands the API declaration form.

## Alternatives

Keeping core and _impl and only repairing dispatch was rejected: core still owns unrelated concerns, and _impl keeps public and implementation surfaces divergent.

## Implementation

Implementation owner: alpha-2d-blender.
