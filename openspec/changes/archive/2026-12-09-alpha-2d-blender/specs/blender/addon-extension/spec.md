# Spec Delta

## MODIFIED Requirements

### Requirement: The extension manifest is valid

The manifest SHALL declare quoted TOML values for `schema_version = "1.0.0"`, `id = "dsh_blender_bridge"`, `version = "2.1.1"`, `name`, `tagline`, `maintainer`, `type = "add-on"`, `blender_version_min = "4.2.0"`, and `license = ["SPDX:GPL-3.0-or-later"]`. The `[permissions]` `network` and `files` values MUST be non-empty reason strings. The package MUST NOT define `bl_info` and MUST pass the Blender 4.2 extension validator.

#### Scenario: Validator passes on the built artifact

- **WHEN** the built extension zip is validated with the Blender 4.2 CLI
- **THEN** the validator reports no missing or invalid manifest field

#### Scenario: bl_info is absent

- **WHEN** the addon package is inspected
- **THEN** it contains no bl_info registration and the extension manifest is the only install metadata

### Requirement: Protocol compatibility is enforced at the extension boundary

The 3.1 addon SHALL report addon version 2.1.1, extension manifest version 2.1.1, and protocol 13. The 2.1.0 fixture SHALL remain as a negative artifact. The strict `>=2.1.1` host gate and the 2.1.0 rejection message are owned by `alpha-2e-host-release`; this change only makes the 2.1.1 artifact those checks accept. No dual-stack compatibility mode is allowed.

#### Scenario: New addon is accepted

- **WHEN** the 2.1.1 extension handshakes with protocol 13
- **THEN** Gateway records addon version 2.1.1 and routes the instance normally

#### Scenario: Old addon is rejected

- **WHEN** the 2.1.0 fixture is used against the strict host gate
- **THEN** it receives the upgrade-required failure owned by `alpha-2e-host-release`, and no request is routed

## ADDED Requirements

### Requirement: The 2.1.1 artifact ships the generated settings schema

The addon SHALL validate session settings with the schema generated from the same declaration the host uses. The generated Python projection MUST cover the keys, types, defaults and bounds of the `settings` block; an unknown key MUST be ignored and reported, not rejected. The zip MUST be rebuilt from the refactored package and the committed artifact MUST match the source tree.

#### Scenario: Generated schema accepts a valid session

- **WHEN** the host sends a `settings` block valid under the declaration
- **THEN** the addon accepts it and applies keys on the documented thread

#### Scenario: Schema rejects a wrong type

- **WHEN** a known key arrives with a value of the wrong type
- **THEN** the addon reports that key as failed with a stable code and fix, and the session continues

#### Scenario: Rebuilt artifact matches the source

- **WHEN** the extension zip is rebuilt from a clean tree
- **THEN** its digest matches the committed artifact and the addon version is 2.1.1

### Requirement: The manifest digest covers the shipped package

The 2.1.1 manifest SHALL hash every shipped `.py` file under the package root, including nested kernel, workflow and domain implementation files, using the digest defined by `blender/python-modules`. The addon MUST refuse a tree whose digest does not match the announced manifest and MUST report a structured mismatch.

#### Scenario: Nested implementation file changes

- **WHEN** a nested file changes but the public entry file does not
- **THEN** the manifest mismatch is detected and no op or capture runs against that tree

#### Scenario: Generated schema and registry are covered

- **WHEN** a generated Python projection changes
- **THEN** the digest changes and the rebuilt artifact is required
