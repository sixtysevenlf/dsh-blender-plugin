# repo-architecture Specification

## Purpose
The required repository layout: process-based directories, one build graph, no old roots, and the migration rules that keep them that way.

## Requirements

### Requirement: Blender code is grouped by process under blender/

All Blender-side Python SHALL live under blender/. The runtime package MUST be blender/python/dsh_blender_runtime, imported as dsh_blender_runtime, and MUST NOT remain at py/dsh_runtime or be imported as dsh_runtime. The addon MUST be blender/addon/dsh_blender_bridge, with its zip, LICENSE, NOTICE, README.md, and README.zh.md as siblings. extension/ MUST NOT remain.

#### Scenario: New package imports from the new root

- **WHEN** a Python test imports dsh_blender_runtime after 2.5
- **THEN** it resolves blender/python/dsh_blender_runtime and does not resolve py/dsh_runtime or dsh_runtime

#### Scenario: Extension root is gone

- **WHEN** the move is complete
- **THEN** extension/ does not exist and the addon files are under blender/addon/

### Requirement: Root docs link to the new addon path

README.md, CONTRIBUTING.md, docs/zh/README.md, and docs/zh/CONTRIBUTING.md SHALL link the addon license under blender/addon/ after the move. They MUST NOT contain extension/, extension/LICENSE, or extension/NOTICE links. check-doc-paths --enforce and the four-file link scan MUST fail otherwise.

#### Scenario: Root license links are rewritten

- **WHEN** the four root docs are scanned after 2.5
- **THEN** the old extension/ license links are absent and the new blender/addon/ links resolve

### Requirement: The addon zip has one root

blender/addon/dsh_blender_bridge.zip SHALL contain exactly one root directory named dsh_blender_bridge/ and MUST be rebuilt from the new source path. The zip MUST be tracked despite the global *.zip ignore rule.

#### Scenario: Zip root is unique

- **WHEN** the rebuilt zip is listed
- **THEN** every entry starts with dsh_blender_bridge/ and no second root exists

### Requirement: The layout move is atomic

The layout move, package rename, addon 2.1.1 identity, generated artifacts, tests, docs, zip, and fixture SHALL land in one commit. Before moving, the 2.1.0 zip MUST be stored at tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip. Moving MUST create blender/python and blender/addon first, then move the children individually, then remove extension/. The implementation MUST NOT move extension/ wholesale into blender/addon.

#### Scenario: git mv parents exist

- **WHEN** the move commands run
- **THEN** blender/python and blender/addon already exist and no path nests as blender/addon/extension

#### Scenario: Legacy zip is stored first

- **WHEN** the move begins
- **THEN** tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip exists and is tracked

### Requirement: Legacy addon fixture is negative

tests/fixtures/public-contract.json MUST set addon 2.1.1 after the move, add legacyAddon 2.1.0 and legacyAddonSha256, and remove addonTarget. The hash MUST equal the tracked 2.1.0 zip. The fixture MUST be treated as a legacy negative sample, not the current addon.

#### Scenario: Legacy hash is checked

- **WHEN** the addon fixture test runs after 2.5
- **THEN** the zip sha256 equals legacyAddonSha256 and addonTarget no longer exists

### Requirement: settings_apply cleans both old and new stale roots

settings_apply.py MUST treat a sys.path entry as stale when it is not the current root and contains either dsh_runtime or dsh_blender_runtime. The old basename == "py" condition MUST NOT be retained because it is unreachable after the move. A regression test MUST cover an old py/ entry and a non-current blender/python entry.

#### Scenario: Both stale roots are removed

- **WHEN** sys.path contains an old py/ entry with dsh_runtime and a non-current blender/python entry with dsh_blender_runtime
- **THEN** settings_apply removes both and keeps only the current root

### Requirement: Cross-process primitives live in shared/platform

shared/platform SHALL own http-probe, win-proc, file-guard, and ports. runtime MUST import them through #shared/platform/*.js and MUST NOT keep backend_probe.ts, win_proc.ts, file_guard.ts, or ports.ts. The exports and behavior MUST be preserved.

#### Scenario: No duplicate platform module

- **WHEN** the move is complete
- **THEN** the four old runtime files do not exist and their consumers import #shared

### Requirement: shared does not depend on src or runtime

shared/protocol SHALL own availability and the small JSON helpers. No file under shared/ MUST import src/ or runtime/. src/host/runtime-bridge.ts MUST be deleted, and src/host/backend/index.ts, process-scan.ts, and spawn.ts MUST import the shared modules directly; they MUST NOT import runtime or lib entries.

#### Scenario: Reverse dependency fails

- **WHEN** lint or typecheck runs
- **THEN** no shared file imports src/ or runtime/ and no bridge file exists

### Requirement: Source never imports build output

Source and test files SHALL NOT import lib/ paths. src/ and runtime/ MUST consume shared code through #shared/*.js mapped to lib/types/shared/*.d.ts and lib/shared/*.js, or through relative source imports inside the same project. The ESLint #shared alias and shared element MUST be configured in 2.1, and the bridge file exception MUST be removed in 2.1. 2.4 MUST only broaden the ban to lib/** and MUST NOT re-handle the bridge exception.

#### Scenario: lib import is rejected

- **WHEN** a src or runtime file imports ../../lib/runtime/x.js
- **THEN** ESLint fails with the lib ban

#### Scenario: shared alias resolves

- **WHEN** tsc -b and ESLint run after 2.1
- **THEN** #shared/platform/http-probe.js resolves to shared source for types and lib/shared at runtime

### Requirement: Project references form one build graph

The repository SHALL provide tsconfig.build.json with files: [] and references to shared, runtime, and the host root tsconfig. shared/tsconfig.json, runtime/tsconfig.json, and the root tsconfig.json MUST be composite.

#### Scenario: Solution file is complete

- **WHEN** tsconfig.build.json is read
- **THEN** it has files: [] and all three references

### Requirement: tests tsconfig is explicitly non-composite

tests/tsconfig.json MUST set composite:false, noEmit:true, rootDir .., and include **/*.ts. It MUST NOT inherit composite behavior that forces declaration output.

#### Scenario: Tests do not emit

- **WHEN** node scripts/typecheck.mjs -p tests/tsconfig.json runs
- **THEN** it typechecks without emitting or requiring a tsbuildinfo

### Requirement: build.mjs all is tsc -b plus client only

scripts/build.mjs all MUST run exactly one tsc -b tsconfig.build.json followed by build-client. It MUST NOT build the extension and MUST NOT use the old runtime-to-host compile order. extension build remains a separate gate row.

#### Scenario: Clean build succeeds

- **WHEN** lib/ is removed and npm run build runs
- **THEN** one tsc -b produces shared, runtime, and host output, build-client runs, and no extension build occurs

### Requirement: typecheck uses -b without noEmit

npm run typecheck MUST run node scripts/typecheck.mjs -b tsconfig.build.json and then node scripts/typecheck.mjs -p tests/tsconfig.json. scripts/typecheck.mjs MUST NOT append --noEmit in -b mode and MUST NOT build runtime implicitly.

#### Scenario: Typecheck commands are exact

- **WHEN** npm run typecheck runs
- **THEN** the first command is tsc -b without --noEmit and the second is tsc -p tests

### Requirement: Bypass build scripts are deleted

build:runtime, build:host, typecheck:src, and typecheck:runtime MUST be deleted from package.json. scripts/tsconfig.json MUST include the new scripts. check-tsconfig-layout.mjs MUST permit tsconfig.build.json only with files: [] and the full references list.

#### Scenario: Bypass scripts are gone

- **WHEN** package.json is inspected
- **THEN** the four bypass scripts are absent and tsconfig.build.json is the only build entry

### Requirement: Availability generators produce exactly two files

config/availability.json SHALL remain the only source. scripts/gen-availability.mjs MUST generate exactly shared/protocol/availability.generated.ts and extension/dsh_blender_bridge/availability_schema.py in 2.2, with contents [renderTs, renderPy] and sameOrder validation. After 2.5 the Python target MUST be blender/addon/dsh_blender_bridge/availability_schema.py and the list MUST remain two. The old src and runtime generated availability files MUST be deleted.

#### Scenario: Two generated targets

- **WHEN** gen-availability --check runs after 2.2
- **THEN** exactly the shared TS and addon Python targets exist in that order and config matches

### Requirement: Gateway generated paths move together

config/gateway.json#generated and scripts/gen-gateway-schema.mjs GENERATED_FILES MUST both have two entries and agree in order. After 2.5 the Python target MUST be blender/addon/dsh_blender_bridge/gateway_schema.py.

#### Scenario: Gateway paths are current

- **WHEN** check:gateway-schema runs after 2.5
- **THEN** config and generator both point at the new path and the generated file is current

### Requirement: py-versions follows the moved package

scripts/gen-py-versions.mjs PACKAGE_DIR MUST point at blender/python/dsh_blender_runtime and its generated config/py-versions.json MUST be refreshed by rerunning the generator; config/py-versions.json has no PACKAGE_DIR field. gen-py-versions --check MUST pass after the move. config/py-versions.json MUST keep its nine module __version__ values at 2.1.0.

#### Scenario: py-versions survives the move

- **WHEN** the tree is at the new layout and gen-py-versions --check runs
- **THEN** it resolves blender/python/dsh_blender_runtime and exits 0

#### Scenario: Module versions survive the move

- **WHEN** the tree is at the new layout
- **THEN** the nine source module files under blender/python/dsh_blender_runtime (assembly/clearance.py, core/evalharness.py, core/perf.py, core/pipeline.py, core/planner.py, core/presets.py, core/txn.py, render/calib.py, render/montage.py) keep their __version__ values at 2.1.0; these are module versions, not addon versions

### Requirement: Availability has one canonical implementation

shared/protocol/availability.ts SHALL provide the single constructor, validator, stage mapping, and normalizeAvailability. The validator MUST report exactly one message per missing required field, including stage. The host and runtime MUST both consume it and MUST NOT keep a second validator.

#### Scenario: Stage missing yields one message

- **WHEN** a payload has no stage and no other missing field
- **THEN** the shared validator returns one message and the host adds no second stage message

### Requirement: Legacy availability normalization is preserved

execute_code and execute-code MUST keep normalizing to the configured stage. The behavior corpus MUST cover both aliases and all configured stages.

#### Scenario: Legacy alias passes

- **WHEN** a legacy payload carries execute_code
- **THEN** normalizeAvailability maps it to the configured stage and the corpus case passes

### Requirement: All maintained consumers move in the same change

The move SHALL update runtime modules, generators/checks, config JSON, pyproject/pyright/package files, .gitignore, workflows, tests, READMEs, architecture/operations/install docs, AGENTS.md, llms.txt, SECURITY.md, skills, eslint, check-doc-paths, the seven e2e .mjs path files plus four tests/e2e/blender/*.py files, and release-consistency's path table. .gitignore MUST allow blender/addon/dsh_blender_bridge.zip and tests/fixtures/addon/*.zip.

#### Scenario: Zip paths are tracked

- **WHEN** git check-ignore runs on the new addon zip and the legacy fixture
- **THEN** both exit 1 and git ls-files lists both

### Requirement: Structure scan fails on an empty path

check-structure.mjs MUST walk blender/python and blender/addon and MUST assert a non-zero scanned Python file count. A wrong path MUST NOT silently skip line budgets.

#### Scenario: Empty scan fails

- **WHEN** check-structure points at a path with no Python files
- **THEN** it fails instead of reporting success

### Requirement: Old-path checker is blocking after the move

scripts/checks/old-paths.mjs MUST be a report row in 1.12 and blocking in 2.5. It MUST detect slash paths, bare py/, dotted imports, the dsh_runtime identifier, segmented path.join/path.resolve/Path/pathlib `/`/execFileSync/git show/legacyZip string forms (quote-insensitive), and 2.1.0 in the explicit addon identity/doc array.

#### Scenario: Remaining old path fails the move

- **WHEN** a maintained source or doc still contains extension.dsh_blender_bridge after 2.5
- **THEN** old-paths --blocking exits 1 and names file:line

### Requirement: Old-path exemptions are fixed and narrow

The allowlist MUST be limited to CHANGELOG.md, MIGRATIONS.md, openspec/future/**, openspec/changes/**, openspec/specs/repo-gates/**, openspec/specs/repo-architecture/**, docs/planning/**, docs/adr/**, tests/fixtures/addon/**, the two historical tag lines in tests/e2e/addon_extension_install.mjs, scripts/checks/old-paths.mjs and the two test-layer sources for their own patterns, and architecture lines marked “Superseded by ADR-”.

#### Scenario: A maintained file is not exempt

- **WHEN** a maintained source file contains an old path outside the fixed allowlist
- **THEN** old-paths --blocking reports it and exits 1

### Requirement: Architecture decisions are recorded as ADRs

docs/adr/README.md and exactly 15 ADRs SHALL exist. ADR numbering and slugs MUST match the fifteen entries fixed in design.md A8, from 0001-ownership-directories through 0015-blender-layout-package-name.

#### Scenario: ADR index is complete

- **WHEN** docs/adr is listed
- **THEN** the index and all fifteen numbered ADR files exist, and every slug matches design.md A8

### Requirement: Every ADR has the six sections

Each ADR MUST contain the six literal headings `## Status`, `## Context`, `## Decision`, `## Consequences`, `## Alternatives`, and `## Implementation`. ADR-0013 MUST name alpha-2a-foundation for the addon 2.1.1 identity and fixture and alpha-2e-host-release for plugin 3.1.0-alpha.2 and the strict >=2.1.1 gate.

#### Scenario: D13 has two owners

- **WHEN** ADR-0013 and the roadmap are read
- **THEN** A owns the addon identity and fixture, E owns the plugin alpha.2 and strict gate, and no document assigns the strict gate to D

### Requirement: docs/architecture directory stays absent

docs/architecture/ MUST NOT be created. docs/architecture.md SHALL remain the architecture guide and MUST mark decisions superseded by D1-D15 as Superseded by ADR-xxxx. docs/planning/refactor-roadmap.md MUST assign the strict host gate to alpha-2e and MUST leave alpha-2d with settings/manifest only.

#### Scenario: No parallel architecture tree

- **WHEN** the repository is checked
- **THEN** docs/architecture/ does not exist and the roadmap assigns the strict gate to E

### Requirement: Public compatibility counts stay frozen

The public surface SHALL remain 6 tools, 36 families, 239 ops, 25 registered and 26 wire commands, 29 contract routes, 23 RouteDefs, and protocol 13. public-contract.json SHALL declare the surface and capability.lock.json SHALL remain catalog detail.

#### Scenario: Public counts are frozen

- **WHEN** characterization suites run
- **THEN** they report the declared counts from public exports and fixtures

### Requirement: Count cross-checks use the catalog fixture

Tests MUST cross-check tools and names between public-contract.json and capability.lock.json, plus family count and op sum. Per-family op counts MUST be checked against capability.lock.json, because public-contract.json carries only totals. Command counts MUST be checked against protocol/commands.py and its generated/commands.py projection.

#### Scenario: Family detail comes from the catalog fixture

- **WHEN** the contract suites cross-check counts
- **THEN** public-contract.json supplies totals only and capability.lock.json supplies per-family op counts

### Requirement: Counts are not asserted from source text

No A_REPAIRED_FILES test or gate MUST assert a public count from source text; generated files in the contract whitelist are not source text.

#### Scenario: Generated routes are not source text

- **WHEN** a contract test reads a generated file from the whitelist
- **THEN** it is not reported as contract/no-source-text

### Requirement: 进程入口与组合根分离

Gateway MUST 有一个进程入口 `runtime/gateway.ts` 和一个纯组合根 `runtime/app.ts` 的 `createApp(deps)`。入口 MUST 是唯一读取 `process.argv`、`process.env`、探测文件系统/Blender/工作目录、创建持久 store 并注册进程信号的位置；`createApp` MUST 不做文件系统、网络、子进程或时钟读取，只装配已注入的依赖并返回 `{ start, stop, context }`。

#### Scenario: 入口保持可被 host 启动
- **WHEN** host 按 `lib/runtime/gateway.js` 启动 Gateway
- **THEN** 入口文件仍存在并成功启动，host 的 `src/constants.ts` 无需改变

#### Scenario: 组合根可被测试构造
- **WHEN** 测试用假的 config、paths、clock、store 和 engine 调用 `createApp`
- **THEN** 构造过程不产生文件、网络、子进程或定时器 I/O

### Requirement: import 期没有环境探测和全局配置

`runtime/config/`、`runtime/paths/`、`runtime/app.ts`、`runtime/http/` 和 `runtime/services/` 下的模块 MUST NOT 在 import 期读取 `process.env`、`process.argv`、文件系统或启动子进程；配置 MUST 由 `loadConfig`/`probeRuntime` 显式调用产生，路径 MUST 由 `createPaths` 显式调用产生，并作为参数继续向下传递。`runtime/config.ts` 和 `runtime/paths.ts` MUST 不再导出模块级 `CFG`/`PATHS`/`CONFIG_WARNINGS`。

#### Scenario: 导入模块不触碰磁盘
- **WHEN** 测试清空模块缓存、spy `fs` 和 `child_process` 后动态 import `runtime/app.ts`、`runtime/config/load.ts`、`runtime/paths/create.ts`
- **THEN** 没有任何文件系统或子进程调用

#### Scenario: 配置按参数传递
- **WHEN** 一个 runtime 模块需要端口、workDir、Python 路径或 lease TTL
- **THEN** 它从注入的 `RuntimeEnv`（`config`/`paths`）读取，而不是 import 一个全局常量

### Requirement: 运行时状态由 App 实例拥有

lease、HTTP 统计、RTT、请求计数、session registry、presence publisher 和 selection store MUST 由每个 App 实例拥有；MUST NOT 存在可变的模块级单例，MUST NOT 存在 `setSessionRegistry`、`setPresencePublisher` 之类的全局 setter。同一进程中的两个 App MUST 互不共享这些状态。

#### Scenario: 两个 App 的租约隔离
- **WHEN** App A 获取写租约，App B 检查自己的租约
- **THEN** B 看不到 A 的 holder，也不被 A 的租约阻断

#### Scenario: 两个 App 的统计隔离
- **WHEN** 请求分别打到 A 和 B
- **THEN** 各自的请求计数、RTT 和 startedAt 只反映自己的请求

### Requirement: HTTP 请求使用显式上下文

每个 HTTP 请求 MUST 由中间件构造 `RequestContext`，其中包含 caller、请求 id、匹配路由、已解析的 body/query、`AbortSignal` 和 deadline。路由 handler MUST 只接收 context（或从 context 派生的显式参数），MUST NOT 通过 `AsyncLocalStorage` 或模块全局读取 caller；响应 MUST 通过 context 的 `json`、`stream`、`raw` 方法发出。

#### Scenario: caller 不再依赖隐式存储
- **WHEN** 两个并发请求带不同的 caller 头
- **THEN** 每个 handler 只看到自己的 caller，不存在跨请求串值

#### Scenario: handler 不读全局 caller
- **WHEN** 检查改造后的 `runtime/http/routes/`
- **THEN** 没有 `currentCaller()`、`AsyncLocalStorage` 或直接读请求头的 caller 解析

### Requirement: 中间件顺序固定且 gate 只执行一次

HTTP 中间件 MUST 按 context → body → gate → metrics → handler → envelope 的顺序执行；gate MUST 由声明层决定并在中间件中执行，handler MUST NOT 自行调用 `leaseGate`/`sessionWriteGate`。未声明 gate 或 gate 未知的路由 MUST 使生成失败或在启动时失败，而不是默认放行。

#### Scenario: 新路由忘记声明 gate
- **WHEN** 路由声明缺少 gate
- **THEN** 生成器或启动检查失败，服务不启动

#### Scenario: gate 失败短路
- **WHEN** 写请求被 session gate 拒绝
- **THEN** 中间件返回 409 失败体，handler 不执行，metrics 仍记录该请求

### Requirement: Gateway 子系统的依赖显式注入

`createApp` MUST 通过 `AppDeps` 接收 addon gateway/client、engine、job queue、config、paths、home layout、clock、logger 和端口；`runtime/gateway/app.ts` MUST 被删除，`createGatewayApp` 的所有调用点 MUST 改为 `createApp`。作业/vision/engine 的内部实现不在本 change 重写，但其构造 MUST 发生在入口而不是 `createApp` 内。

#### Scenario: 旧工厂没有残留
- **WHEN** 搜索 `createGatewayApp`
- **THEN** 生产源码、测试和 e2e 中都没有调用，文件 `runtime/gateway/app.ts` 不存在

#### Scenario: 测试可以注入假 engine
- **WHEN** 集成测试用假 engine 构造 App
- **THEN** App 不要求真实 Blender、不读取 home、不创建作业目录

### Requirement: ProcessSupervisor is the only long-running spawn boundary

`runtime/capabilities/process-supervisor.ts` SHALL own only Gateway-internal long-running child processes; modules outside it MUST NOT spawn those. Synchronous probes are exempt only when listed in the boundary check. The Gateway parent is the single host-side exception: `src/supervisor.ts` SHALL own its spawn/restart/stop and MUST NOT construct the runtime ProcessSupervisor; no other host module SHALL spawn it.

#### Scenario: New spawn site fails the boundary check

- **WHEN** a runtime module outside the supervisor imports and calls `spawn`
- **THEN** the boundary check fails and names the module

#### Scenario: Synchronous probes are exempt but listed

- **WHEN** a module uses `execFileSync` or `spawnSync` for a bounded probe
- **THEN** the boundary check accepts it only if the file and call are listed in the exemption table

#### Scenario: Host Gateway parent has one owner

- **WHEN** the host starts, restarts, or stops the Gateway parent
- **THEN** only `src/supervisor.ts` calls `spawn` for that parent, and neither the runtime ProcessSupervisor nor another host module creates a second Gateway parent

### Requirement: ProcessSupervisor owns child process lifecycle

The supervisor SHALL own executable preflight, timeout, log ring, process-tree termination, `ENOENT`/`EACCES` classification, and orphan cleanup. A canceled process MUST be terminated as a tree on Windows and POSIX, and the supervisor MUST resolve only after the child exits or the timeout expires.

#### Scenario: Missing executable is classified
- **WHEN** the executable does not exist
- **THEN** the supervisor returns a structured spawn failure with evidence and leaves no child or timer behind

#### Scenario: Process tree is terminated
- **WHEN** a supervised process is canceled on Windows or POSIX
- **THEN** the supervisor terminates the whole tree and resolves only after the child exits

#### Scenario: Orphan is reaped on startup
- **WHEN** a previous Gateway left a supervised child running
- **THEN** startup cleanup terminates it before new work is admitted

### Requirement: Engine assembly uses an explicit typed context

`runtime/core/engine/assemble.ts` SHALL expose an explicit engine context whose fields are typed at the construction site. The `E: Record<string, unknown>` bag, the `Object.assign` patching, and `as unknown as` factory casts MUST NOT remain. Factories MUST receive named dependencies, and the assembled surface MUST behave exactly as before.

#### Scenario: Unregistered field fails typecheck
- **WHEN** a factory is given a context without a required field, or `EngineOptions` is given an unregistered dependency
- **THEN** TypeScript fails at the construction site instead of at runtime

#### Scenario: Dependencies are injected before assembly
- **WHEN** the engine is constructed
- **THEN** `jobQueue`/`jobStart` and the other dependencies are supplied before assembly; no code patches them onto the constructed engine, and `/status.jobs` reads the injected store

#### Scenario: Behavior is unchanged
- **WHEN** the characterization suite runs before and after the replacement
- **THEN** status, doctor, plan dispatch, and vision dispatch return the same shapes

### Requirement: ProcessSupervisor lifetime is per App

The Gateway SHALL construct exactly one `ProcessSupervisor` per App and pass that instance to launch, worker, headless, job executors, vision, display, and installer consumers. Production modules outside the supervisor MUST NOT construct another instance; test doubles may. Startup orphan cleanup MUST complete before the App accepts work.

#### Scenario: Job executor uses the App supervisor
- **WHEN** a render job is submitted
- **THEN** its child process is started by the same supervisor instance the App disposes on stop, and no second pid table is created

#### Scenario: Vision uses the App supervisor
- **WHEN** the vision worker or installer starts
- **THEN** it uses the injected App supervisor, not a locally constructed one

#### Scenario: Startup cleanup is awaited
- **WHEN** the Gateway starts on a home with orphan pid entries
- **THEN** `reapOrphans()` completes before the listener accepts work

### Requirement: New runtime directories declare owner and edges

`runtime/services` and `runtime/capabilities` SHALL be registered in the ESLint runtime element matrix with an explicit owner and an explicit allowed-edge list. Imports MUST follow the declared edges; a wildcard or an unregistered directory MUST fail the boundary check.

#### Scenario: Unregistered directory fails
- **WHEN** a new runtime directory is added without an element entry
- **THEN** the boundary check fails

#### Scenario: Illegal edge fails
- **WHEN** `runtime/services/jobs` imports a module outside its declared edges
- **THEN** the boundary check fails and names the edge

### Requirement: Host Gateway lifecycle keeps one owner

Host MUST 由 `src/supervisor.ts` 独占 Gateway 进程的启动、健康检查、端口归属、watchdog、重启和退出清理。supervisor MUST 固定端口并通过 `endpoint()` 暴露 `{ port, baseUrl }`；生产 composition root MUST 创建唯一绑定，工具、lifecycle、TUI、DNN、virtual-gui MUST 通过该 owner/binding 获取地址，MUST NOT 自行 ensure/spawn/restart 或逐调用传 port、拼 base URL。`stop()`/disposer MUST 等待 in-flight 状态机；reload 不得与旧 stop 并行；registry/binding MUST 在重叠 reload/dispose 时保持一致。restart budget 记账 MUST 保持 alpha.1 的可观察行为。

#### Scenario: 并发调用只启动一个 Gateway

- **WHEN** 两个工具在同一 host 中同时请求可用 Gateway
- **THEN** supervisor 只 spawn 一个子进程，两个请求共享同一个已就绪实例

#### Scenario: 端口被其他 host 占用时失败关闭

- **WHEN** 配置端口已被另一个 DSH host 的 Gateway 占用
- **THEN** supervisor 返回 `GATEWAY_IN_USE`（stage=config），不启动第二个 Gateway，也不复用现有实例

#### Scenario: 卸载清理子进程

- **WHEN** 插件被卸载或 host 退出
- **THEN** supervisor 停止并等待其拥有的 Gateway 子进程结束，不留下 orphan

#### Scenario: endpoint 是唯一地址来源

- **WHEN** 任一工具、lifecycle 或 TUI 需要 Gateway 地址
- **THEN** 它读取 supervisor 的 `endpoint()` 或 composition root 基于该 endpoint 构造的绑定，不调用带 port 的 ensure/client，也不自行拼 base URL

#### Scenario: 生产调用点不再传 port

- **WHEN** 检查工具、lifecycle、TUI、DNN、virtual-gui 和 headless receipts 的生产入口
- **THEN** 没有 `ensureGateway(port)`、`clientFor(port)`、`gatewayJson(port, ...)`、`gatewayPost(port, ...)` 或等价的逐调用 port 参数；它们使用 composition root 注入的绑定

#### Scenario: stop 与进行中的 ensure 竞态

- **WHEN** `ensureReady` 正在探测或等待 health 时 `stop()` 被调用
- **THEN** stop 等待/取消该 in-flight 状态机；stop resolve 后没有新 spawn、没有存活的 own child；in-flight ensure 不得返回成功

#### Scenario: 卸载 disposer 等待 stop

- **WHEN** 插件卸载或 reload 触发 lifecycle disposer
- **THEN** disposer 返回 `supervisor.stop()` 的 Promise 并可被宿主 await；registry 不在旧 stop settle 前释放，新实例不会提前 spawn

#### Scenario: 重叠 reload 后新 binding 先 stop

- **WHEN** 旧 supervisor 的 `stop()` 尚未 settle 时创建新 binding，且新 binding 在旧 stop 前先 `stop()`，随后再次请求 `gatewayBindingFor(port)` 或 `plugin.apply`
- **THEN** registry 不留下已停止 supervisor，binding 不是 `undefined`，后续 reload 得到可用实例，且不与旧 stop 并行 spawn

#### Scenario: 初始 autoStart 成功清空 restart budget

- **WHEN** restart budget 已有失败记录，插件初始 `autoStart` 的 `ensureReady` 成功
- **THEN** budget 的 failures 和 nextAt 归零；`autoStart=false` 不执行首次 ensure；普通工具 `ensureReady` 成功仍不重置 budget；watchdog 健康/重启仍按 alpha.1 记录 success/failure

#### Scenario: 初始 autoStart 失败记录一次 failure

- **WHEN** 插件初始 `autoStart` 的 `ensureReady` 失败
- **THEN** restart budget 记录一次 failure 并设置 nextAt；普通工具 `ensureReady` 成功不重置该 budget

#### Scenario: autoStart=false 不关闭 watchdog

- **WHEN** `autoStart=false` 且插件已加载
- **THEN** 15s watchdog 仍按 alpha.1 的规则保持 armed；`autoStart` 只控制启动时的首次 ensure，不改变 watchdog 的健康维护和 spawn 语义

#### Scenario: spawn 后健康探测重试一次

- **WHEN** Gateway 子进程已 spawn，但端口释放竞争导致前几次 health probe 失败
- **THEN** supervisor 在 alpha.1 的同一点重试一次 spawn，再按正常失败路径返回；不无限重启，也不静默留下半启动进程

#### Scenario: restart budget 耗尽仍清理

- **WHEN** restart budget 已耗尽
- **THEN** supervisor 先 SIGTERM/SIGKILL 并清理 owned Gateway 子进程，再返回失败；不留下卡死或 orphan 进程

### Requirement: Ownerless legacy Gateway is replaced only after verified retirement

On Windows, a Supervisor MAY retire a verified v3.0.6 legacy orphan and start an owned replacement. The legacy `/health` PID is only a lead: listener, executable, script, port, start identity and absent-or-reused creator MUST corroborate it. The Supervisor MUST confirm process exit and port release within bounds before spawning. Unproven occupants MUST fail closed with `GATEWAY_IN_USE`; health alone MUST NOT authorize termination.

#### Scenario: Verified orphan is retired then replaced

- **WHEN** the OS listener PID equals the legacy `backend.pid`, the process command line points to this plugin's legacy `lib/runtime/server.js` with the exact port, its executable basename matches the host, and its creator is absent or its PID was reused after the backend started
- **THEN** the supervisor terminates only that PID tree, waits until it is gone and the port is free, then spawns and owns a current Gateway with `adopted=false`

#### Scenario: Reused creator PID is not a live owner

- **WHEN** the original parent PID now names a process whose start time is strictly later than the backend's
- **THEN** the backend is treated as an orphan and may be retired after all other identity checks pass

#### Scenario: Live owner is preserved

- **WHEN** the parent PID names a process that started no later than the backend
- **THEN** the supervisor returns `GATEWAY_IN_USE`, does not terminate the backend, and does not spawn a second Gateway

#### Scenario: Unverified or unsupported occupant is preserved

- **WHEN** identity is incomplete, mismatch, the probe errors, or the platform has no verifier
- **THEN** the supervisor returns `GATEWAY_IN_USE`, performs no termination, and includes only bounded evidence

#### Scenario: Failure or timeout stays closed

- **WHEN** termination is denied or the process still exists after the bounded wait
- **THEN** the supervisor returns `GATEWAY_IN_USE`, spawns no replacement, and reports no adoption or readiness

### Requirement: Host 的 Gateway HTTP 只有一个客户端

Host MUST 通过 `src/gateway-client/` 发起所有 Gateway HTTP 请求，包括 JSON、NDJSON、frame/view 的二进制响应、caller/lease headers、holder、Result/Failure 解码、timeout 和 abort。`GatewayRequest` 只暴露 method/path/body/timeoutMs；header 和 holder 由 client 内部构造。工具、TUI、DNN、headless receipts、virtual-gui panel 和 lifecycle MUST NOT 直接 fetch Gateway。外部模型下载不是 Gateway HTTP，明确例外；健康探针只由 `gateway-client.health` 实现，supervisor 通过 composition root 注入的 `healthProbe` 使用它，不另写 fetch。

#### Scenario: 工具通过客户端访问 Gateway

- **WHEN** 任一工具或 TUI 需要读取/提交 Gateway 数据
- **THEN** 它调用 gateway-client 的公开方法，不直接调用 `fetch` 或复制 URL/header 逻辑

#### Scenario: frame/view 通过二进制客户端

- **WHEN** `blender_see` 读取 `/frame.png` 或 `blender_py` 提交 `POST /view`
- **THEN** 调用 gateway-client 的 `requestBytes` 取得 `BinaryResponse`，由 frame helper 读取 `x-dsh-view` 并计算 hash；工具不直接调用 `fetch` 或 `arrayBuffer`

#### Scenario: 非 2xx 与坏 NDJSON 归一到 Failure

- **WHEN** Gateway 返回非 2xx、空 body 或不可解析的 NDJSON
- **THEN** `requestNdjson` 返回统一 Failure，包含 code、stage、hint 和 retryable，不把原始解析异常抛给调用方；caller abort 仍按 abort 处理，不误报为 Failure

#### Scenario: transport Failure 保留旧错误码

- **WHEN** session 或 virtual-gui panel 收到 transport Failure
- **THEN** 调用方映射回 alpha.1 的 `gateway_unreachable`/`doctor_failed` 等 code，不把所有连接失败都变成通用 `backend_error`/`virtual_gui_unavailable`

#### Scenario: /view 是 read gate

- **WHEN** `blender_py` 提交 `POST /view`
- **THEN** 请求体保持 alpha.1 的 read-gate 形状，不额外注入 holder；holder 只用于需要 lease 的写路径

#### Scenario: abort 释放请求

- **WHEN** 调用方在请求完成前 abort
- **THEN** 底层连接被取消，后续结果被丢弃，且不会误报为 Gateway 失败

### Requirement: Web UI 浏览器传输是显式例外

Web UI（`src/surfaces/web`）的浏览器 `fetchJSON` MAY 直接请求 Gateway 的 `/host/*` UI 端点；它 MUST NOT 被 Host/TUI/tools/headless 复用，MUST NOT 替代 gateway-client。E 的 “one HTTP client” 只约束 Host 侧。

#### Scenario: Web UI 浏览器传输是显式例外

- **WHEN** 检查 `src/surfaces/web` 的请求路径
- **THEN** 它可以使用浏览器 `window.fetch` 请求 `/host/*` UI 状态，但 Host/tools/headless/TUI 不 import 它，Host Gateway HTTP 仍然只经 gateway-client

### Requirement: Host 依赖边保持单向

`src/supervisor.ts` MUST NOT import `src/gateway-client` 的实现模块，`src/gateway-client` MUST NOT import host 的高层模块。生产 wiring MUST 在 composition root 注入 health probe；caller headers/exec signal MUST 放在中性的 `constants`/`contracts`/`utils`，或通过 deps 注入。ESLint 的 element 表和文件级 import 检查 MUST 在同一个变更中收口，MUST NOT 用 per-file waiver。

#### Scenario: supervisor 不依赖 client 实现

- **WHEN** 检查 `src/supervisor.ts` 的 import
- **THEN** 不出现 `src/gateway-client`；health probe 由 composition root 注入

#### Scenario: gateway-client 不依赖 host 高层

- **WHEN** 检查 `src/gateway-client` 的 import
- **THEN** 不出现 `src/host` 的高层模块；caller/exec context 来自中性模块或 deps
