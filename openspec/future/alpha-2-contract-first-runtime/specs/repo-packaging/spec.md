# Spec Delta

## Purpose

Make the published artifact an explicit, minimal, self-contained package, and make the browser client a built artifact rather than a hand-maintained bundle copy.

## ADDED Requirements

### Requirement: Package contents are an allowlist

`package.json#files` SHALL be an allowlist of shipped paths: `lib/`, `blender/python/`, `blender/addon/dsh_blender_bridge.zip`, `vendor/`, `skills/`, root documents and the DSH bundle files (`cordis.patch.yml`, the config example, `MIGRATIONS.md`). Tests, documentation sources, TypeScript sources and `contracts/` MUST be excluded. Every path present in the tarball MUST be covered by the allowlist.

#### Scenario: A test file is included

- **WHEN** the packed tarball contains a test file or documentation source
- **THEN** the package check fails and names the path

#### Scenario: A generated runtime artifact is missing

- **WHEN** a generated file required by the installed runtime is absent from the tarball
- **THEN** the install smoke fails and names the missing artifact

### Requirement: An installed package is self-contained

The installed tarball SHALL load without the repository: the plugin entry resolves, `./client` resolves, generated runtime artifacts exist, and the extension zip and vendor helper are present. A missing optional helper MUST be reported by `doctor` as a structured diagnosis rather than an import failure.

#### Scenario: Clean installation loads

- **WHEN** the tarball is installed into an empty directory and the plugin is loaded with no repository paths
- **THEN** the entry and client exports resolve and the plugin reaches its ready state

#### Scenario: The vendor helper is absent

- **WHEN** a platform-specific helper was not staged in the package
- **THEN** `doctor` returns a structured diagnosis naming the missing helper and the fix, and unrelated features keep working

### Requirement: The client export is a built artifact

`exports["./client"]` SHALL point at a single-file browser bundle built from TypeScript source during `npm run build`/`prepack`; `lib/` MUST remain gitignored build output. The source MUST type-check, the bundle MUST obey the platform loader contract (no Node built-ins, no import-time side effects in the browser entry), and the gate MUST rebuild it from a clean tree and compare it with the bundle in the packed tarball.

#### Scenario: Source changes without a rebuild

- **WHEN** the client source changes and no build runs before packing
- **THEN** `prepack` rebuilds the bundle, the gate's clean-tree build matches the tarball bundle, and a missing or mismatched bundle fails the check

#### Scenario: The bundle loads in the web harness

- **WHEN** the built client is loaded by the host web loader
- **THEN** it registers its surfaces without a module-system error
