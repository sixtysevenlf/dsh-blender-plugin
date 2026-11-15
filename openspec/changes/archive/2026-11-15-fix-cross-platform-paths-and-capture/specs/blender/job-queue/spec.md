# Spec Delta

## Purpose

定义渲染作业的输出路径契约、作业准备阶段的失败归因与渲染引擎标识的解析：`output` 只能是宿主可解析的绝对路径或 `.blend` 相对模板，宿主收集产物的目录与交给 Blender 的模板必须同源；准备阶段的问题按真实阶段上报，不用「Blender 起不来」兜住配置错误；EEVEE 标识按运行中的 Blender 解析，不写死单一名字。

## ADDED Requirements

### Requirement: Render output is an absolute path or a blend-relative template

A render job's `output` SHALL be interpreted as either an absolute path or a `//`-prefixed template relative to the opened `.blend` file. A `//` template SHALL require `file`, and a plain relative path that is neither absolute nor `//` MUST be rejected with `render_output_invalid` (stage `config`).

#### Scenario: A blend-relative template writes next to the scene file

- **WHEN** a render job is submitted with `file` pointing at a saved `.blend` and `output="//render/frame_####"`
- **THEN** the job succeeds, artifacts are collected from `<directory of the .blend>/render`, and no directory is created for the `//` string itself

#### Scenario: A blend-relative template without a scene file is rejected

- **WHEN** a render job is submitted with an `output` starting with `//` and no `file`
- **THEN** the job is rejected with `render_output_invalid` (stage `config`) before Blender starts, and the error names the missing scene file

#### Scenario: A plain relative output is rejected

- **WHEN** a render job is submitted with `output="render/frame_####"`
- **THEN** the job is rejected with `render_output_invalid` (stage `config`) and a fix that asks for an absolute path or a `//` template

### Requirement: One resolution serves both Blender and the collector

The directory the host collects artifacts from MUST be derived from the same value that is handed to Blender; there MUST NOT be a second, divergent interpretation of the same string. The value handed to the Blender process MUST be in that process's path form.

#### Scenario: An absolute directory template keeps its trailing separator

- **WHEN** a render job is submitted with an absolute `output` that ends with a separator or names a directory
- **THEN** Blender receives that directory with exactly one separator and artifacts are collected from it

#### Scenario: outdir and output cannot disagree

- **WHEN** a render job is submitted with both `outdir` and an `output` whose resolved directory differs from it
- **THEN** the job is rejected with `render_output_invalid` (stage `config`) naming both paths, instead of completing with no collected artifacts

### Requirement: Frame templates are passed to Blender unchanged

An `output` containing a frame placeholder (`#`) SHALL be handed to Blender verbatim. The runtime MUST NOT append a trailing separator to it, and it MUST NOT rewrite the placeholder.

#### Scenario: A numbered template renders numbered files

- **WHEN** a render job is submitted with `output="//shots/frame_####"`
- **THEN** the render entry receives exactly `//shots/frame_####` and the produced files are `frame_0001.png`, `frame_0002.png`, … in `shots/`

### Requirement: The submitted scene path is mapped for the Blender process

The `.blend` path submitted with a render or headless job SHALL be opened by the Blender process in that process's path form, while the host keeps the host form for cache identity and artifact collection. A host form that the Blender process cannot open MUST NOT be passed through unchanged.

#### Scenario: A WSL host opens a WSL scene with a Windows Blender

- **WHEN** a job is submitted on a WSL host with `file` under the distribution's own filesystem and a Windows Blender is configured
- **THEN** Blender receives the Windows-visible form of that path and the job opens the scene

#### Scenario: Same-OS submission is unchanged

- **WHEN** the host and Blender share an OS and path form
- **THEN** the submitted `file` is passed through unchanged

### Requirement: Job preparation failures are attributed to their own stage

A failure while resolving or creating the output directory SHALL be reported as a configuration-stage failure with an output-specific code and the resolved directory plus the underlying OS error. It MUST NOT be reported as a missing Blender executable; that code stays reserved for an actual spawn failure.

#### Scenario: An unwritable output directory is not blamed on the executable

- **WHEN** the resolved output directory cannot be created
- **THEN** the job fails with a configuration-stage output error naming the directory and the OS error, and the response does not suggest changing the Blender executable

### Requirement: A render engine request is resolved against the running Blender

A render job's `engine` SHALL accept `eevee`, `BLENDER_EEVEE`, `BLENDER_EEVEE_NEXT`, `CYCLES`, and `BLENDER_WORKBENCH`. The EEVEE aliases MUST all select the identifier the running Blender exposes, and any other value MUST be rejected as an invalid parameter before Blender starts.

#### Scenario: An alias selects the version’s EEVEE identifier

- **WHEN** a render job requests any EEVEE alias on Blender 4.2–4.9 or on 5.0+
- **THEN** the emitted setup selects `BLENDER_EEVEE_NEXT` on 4.2–4.9 and `BLENDER_EEVEE` on 5.0+, rather than writing one literal

#### Scenario: Other engines pass through unchanged

- **WHEN** a render job requests `CYCLES` or `BLENDER_WORKBENCH`
- **THEN** that identifier is written unchanged and no version branch is added

#### Scenario: An unknown engine is rejected before the job runs

- **WHEN** a render job requests an engine string outside the accepted set
- **THEN** the job is rejected as an invalid parameter naming the accepted set, and no Blender process is spawned

### Requirement: EEVEE preparation reports what it applied

Engine preparation (headless worker warmup, the GPU prelude, perf tuning, and QC render setup) SHALL select the EEVEE identifier the running build exposes. If the preferred identifier is rejected, it SHALL try the other supported identifier before reporting failure, and a failure MUST name the attempted identifiers instead of being dropped.

#### Scenario: The preferred identifier is rejected

- **WHEN** the version-derived identifier is not accepted by the running build
- **THEN** the other identifier is tried, the settings are applied, and the result records which identifier was used

#### Scenario: Both identifiers are rejected

- **WHEN** neither identifier is accepted
- **THEN** the result is a failure that names both attempted identifiers and the exception, and it is not reported as a successful preparation

#### Scenario: Settings apply on every supported era

- **WHEN** EEVEE preparation runs on 4.2–4.9 and on 5.0+
- **THEN** raytracing, shadows, and render samples are applied in both cases

### Requirement: Render passes own their output directory

When `passes` is present, the render-pass entry SHALL own the output directory. `output` MUST NOT silently redirect it, and the parameter description and user documentation SHALL state that `output` has no effect when `passes` is given.

#### Scenario: passes with output keeps pass artifacts under outdir

- **WHEN** a render job is submitted with both `passes` and `output`
- **THEN** the pass entry writes under `outdir` (or the default work directory), the returned artifact list comes from there, and the documented parameter description says `output` is ignored in this case
