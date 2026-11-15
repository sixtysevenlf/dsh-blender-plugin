# Spec Delta

## ADDED Requirements

### Requirement: see probes GPU readback once per process

The see capability SHALL establish whether offscreen GPU readback is usable before relying on it, and SHALL reuse that verdict for the lifetime of the Blender process. The probe MUST be a self-contained clear-and-read with an expected pixel within tolerance, and it MUST NOT run the full selftest for every capture.

#### Scenario: A working readback keeps the viewport path

- **WHEN** the probe reads back the expected color and a capture is requested
- **THEN** the capture is produced by the viewport readback path and no fallback is reported

#### Scenario: A broken readback switches every viewpoint to the session render path

- **WHEN** the probe reads back a color that does not match the cleared color and a capture is requested for `viewport`, `custom`, `camera`, or the current view
- **THEN** the capture is produced by the same session's `render.opengl` path instead of the offscreen readback, for all four modes

#### Scenario: The verdict is not recomputed per capture

- **WHEN** two captures are requested in the same Blender process
- **THEN** the probe runs at most once and the second capture reuses the first verdict

### Requirement: A readback-driven fallback is reported, never silent

When a capture is served by the fallback path because readback is unusable, the response SHALL report the fallback source and a warning that names what the fallback does not preserve (viewport overlays, the background toggle, color management). The response MUST NOT present the fallback image as an unchanged viewport capture, and the fallback MUST NOT leave the GUI session: it MUST NOT spawn or delegate to a headless render.

#### Scenario: A degraded camera capture says so

- **WHEN** the probe has failed and `see viewpoint=camera` is served by the render path
- **THEN** the response carries the fallback source and a warning listing the lost viewport features

#### Scenario: A degraded viewport capture says so

- **WHEN** the probe has failed and `see viewpoint=viewport` or `viewpoint=custom` is served by the render path
- **THEN** the response carries the same fallback source and warning instead of silently returning the image

#### Scenario: No fallback field when nothing fell back

- **WHEN** a capture succeeds through the normal path
- **THEN** the response contains no fallback source
