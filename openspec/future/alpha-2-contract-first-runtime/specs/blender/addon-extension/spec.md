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

The 3.1 addon SHALL report addon version 2.1.1, extension manifest version 2.1.1, and protocol 13. Gateway SHALL accept only 2.1.1 at protocol 13, reject a 2.1.0 addon whose Python package was renamed with a reinstall fix, reject a 3.0.x addon and a protocol mismatch, and MUST NOT enable a dual-stack compatibility mode.

#### Scenario: New addon is accepted
- **WHEN** the 3.1 extension handshakes with protocol 13
- **THEN** Gateway records addon version 2.1.1 and routes the instance normally

#### Scenario: Previous patch is rejected
- **WHEN** an addon at version 2.1.0 connects with protocol 13
- **THEN** the handshake fails with an upgrade-required failure that names the reinstall of 2.1.1 and the renamed `dsh_blender_runtime` package

#### Scenario: Old addon is rejected
- **WHEN** a 3.0.x addon sends protocol 11, or a 2.0.0 addon sends protocol 12
- **THEN** it receives an upgrade-required error and no request is routed
