# Architecture Decision Records

These records capture the durable decisions for the alpha-2 refactor. They are rationale, not a second rulebook: current rules live in AGENTS.md and docs/architecture.md. Later changes cite an ADR instead of re-litigating the decision.

| ADR | Decision | Implementation owner change |
|---|---|---|
| [0001-ownership-directories](0001-ownership-directories.md) | Ownership directories | alpha-2a-foundation (directory and build foundation); alpha-2b-runtime, alpha-2c-execution, alpha-2d-blender, alpha-2e-host-release (ownership migration) |
| [0002-contracts-source-derived-generated](0002-contracts-source-derived-generated.md) | Contracts: source, derived, generated | alpha-2b-runtime |
| [0003-composition-root](0003-composition-root.md) | Composition root | alpha-2b-runtime |
| [0004-request-context-gate-failure](0004-request-context-gate-failure.md) | RequestContext, declarative gate, one Failure | alpha-2b-runtime |
| [0005-jobs-single-owner](0005-jobs-single-owner.md) | Jobs have one owner | alpha-2c-execution |
| [0006-python-kernel-workflow-domains](0006-python-kernel-workflow-domains.md) | Python kernel, workflow, domains | alpha-2d-blender |
| [0007-addon-layers](0007-addon-layers.md) | Addon layers | alpha-2d-blender |
| [0008-host-supervisor-client](0008-host-supervisor-client.md) | Host supervisor and gateway client | alpha-2e-host-release |
| [0009-build-project-references](0009-build-project-references.md) | Build with project references | alpha-2a-foundation |
| [0010-test-layers-single-gate](0010-test-layers-single-gate.md) | Test layers and one gate | alpha-2a-foundation |
| [0011-declarations-not-runtime](0011-declarations-not-runtime.md) | Declarations do not enter runtime | alpha-2b-runtime |
| [0012-migration-one-boundary](0012-migration-one-boundary.md) | Migrate one boundary at a time | alpha-2a-foundation |
| [0013-version-and-compatibility](0013-version-and-compatibility.md) | Version and compatibility | alpha-2a-foundation (addon 2.1.1 identity and fixture); alpha-2e-host-release (plugin 3.1.0-alpha.2 and strict >=2.1.1 host gate) |
| [0014-language-boundary-messages](0014-language-boundary-messages.md) | Language boundary passes messages | alpha-2d-blender |
| [0015-blender-layout-package-name](0015-blender-layout-package-name.md) | Blender layout and package name | alpha-2a-foundation |
| [0016-local-observability](0016-local-observability.md) | Local observability foundation (pino/pino-roll/prom-client, no telemetry, trusted health, offline CLI) | local-observability-foundation |
