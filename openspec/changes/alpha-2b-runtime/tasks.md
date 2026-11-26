# Tasks

> S1 → S2/S3（2.1-2.6，一条 import 期环境链；2.3 分 a-d 四个提交）→ S4 → S5。每个检查点一个边界、行为中性、同片删旧、`npm run gate` 绿、可 LIFO revert（ADR-0012）。S2 与 S3 的事实边界不变，但交付合并：见 `design.md` D3/D12。切片范围与验收见 `design.md` 的 Slices 与 Acceptance；需求见 `specs/`。

## 1. S1 契约声明与代码生成

> **S1 执行方式（本片所有任务）**
>
> S1 按五个检查点逐段执行，每个检查点单独完成、验证；每个编号任务单独提交，不一次跑完整个 S1：
>
> - **S1-a**：1.1
> - **S1-b**：1.2 + 1.3
> - **S1-c**：1.4a
> - **S1-d**：1.4b + 1.4c
> - **S1-e**：1.5 + 1.6a + 1.6b + 1.6c + 1.7
>
> 每个编号任务执行后先跑该任务的验证命令，再跑 `git diff --name-only` 与 Scope 比对；只要有路径不在 Scope 内，立即停止：`git restore --staged --worktree .`，写出「越界文件 + 越界原因」，不再继续后续任务。通过后才提交，提交信息引用任务号；一个任务一个提交，不把后续任务的改动混入当前提交。1.4 拆成 1.4a（生成）/1.4b（切消费者）/1.4c（删旧源）三步，分别验证、分别提交。勾选 `tasks.md` 自身复选框不算越界；其余提交路径必须在 Scope 内。`Scope` 是外层上限；当前任务的提交只能碰该任务正文点名的文件，不能因为落在 checkpoint 的并集里就放行。

> **S1 结构目标（1.7 后必须全部满足；中间任务按 Out 允许过渡）**
>
> 测试通过只证明行为没坏，不证明重构完成。S1 结束时还必须满足：
>
> - **一事实一源**：routes/errors/op-policy/catalog/tools/availability/protocol/dispatch 的事实只在 `contracts/source/*`；运行时只 import 生成投影，不再保留同名手写字面量。
> - **一入口**：生成只经 `scripts/gen.mjs`；`package.json`/`scripts/gate.mjs` 不再直接调旧 gen 脚本；旧 `generate*` 别名和 CLI 入口在 1.6b 删除。
> - **同片删旧**：被替代的源文件在替代物落地的同一片删除；不留 alias/shim。
>
> 每个任务还必须满足：
>
> - **不加逃生口**：S1 不新增 `as unknown as`、`any`、`@ts-ignore`、`eslint-disable`、空 `catch`、新 exception、新 expected-fail；不新增读源码/镜像 gate 的测试。
> - **不扩大结构债**：不新增手写计数、手写路由表、手写策略列表；不给生成物再包一层手写适配器。
> - **提交边界**：一个编号任务一个提交；checkpoint 是验证门。`Scope` 是外层上限，当前任务的提交只能碰该任务正文点名的文件；越界即停。

> **S1-a Scope**：`config/gateway.json`、`config/availability.json`、`config/routing.json`、`contracts/source/protocol.json`、`contracts/source/availability.json`、`contracts/source/dispatch.json`、`scripts/gen-gateway-schema.mjs`、`scripts/gen-availability.mjs`、`scripts/gen-routes.mjs`、`scripts/build-extension.mjs`、`scripts/check-routes.mjs`、`scripts/checks/release-consistency.mjs`、`scripts/checks/old-paths.mjs`、`runtime/transport/gateway-schema.generated.ts`、`blender/addon/dsh_blender_bridge/gateway_schema.py`、`shared/protocol/availability.generated.ts`、`blender/addon/dsh_blender_bridge/availability_schema.py`、`runtime/core/dispatcher/routes.generated.ts`。
> **S1-a Out**：不创建 `scripts/gen.mjs`、不改 `scripts/gate.mjs`、不生成 1.4/1.5 的投影、不切消费者、不删 `runtime/catalog/data.ts`、不动 `package.json`/coverage/plan-ids/exceptions。

- [x] 1.1 建立 `contracts/source/` 并迁移三个旧源：`config/gateway.json` → `protocol.json`、`config/availability.json` → `availability.json`（`stages` 末尾与 `budgetsMs` 增加 `internal`，其余字段逐项不变）、`config/routing.json` → `dispatch.json`，删除这三个旧文件；把 `scripts/gen-gateway-schema.mjs`、`scripts/gen-availability.mjs`、`scripts/gen-routes.mjs` 的输入改为新路径。验证：迁移前先备份五个产物（`runtime/transport/gateway-schema.generated.ts`、`blender/addon/dsh_blender_bridge/gateway_schema.py`、`shared/protocol/availability.generated.ts`、`blender/addon/dsh_blender_bridge/availability_schema.py`、`runtime/core/dispatcher/routes.generated.ts`）；校验必须剥离 provenance 头（源路径、生成入口、`source-sha256`）后比较 payload：`protocol.json` 与 `dispatch.json` 两组迁移后重新生成的 payload 必须与备份逐字节一致，源 JSON 解析后逐字段相等（源文件格式化导致的 `source-sha256` 变化允许）；`availability` 的 payload diff 只允许 `stages` 与 `budgetsMs` 中的 `internal` 一项，源 JSON 也只允许这两个字段增加 `internal`；可用一次性脚本剥离 provenance 后复核（脚本放 `local-workspace/`，不提交）；最终 `git diff --name-only` 只能包含本任务 Scope 内路径，生成物只允许 `internal` 与 provenance 头变化；同步修改 `scripts/gen-availability.mjs` 的 `EXPECTED_STAGES` 与 `EXPECTED_BUDGET_CEILINGS`（否则 `sameOrder`/预算校验失败）；生成器与 build/check 脚本里作为输入的旧路径零命中（`rg "config/(gateway|routing|availability)\\.json" scripts/gen-*.mjs scripts/check-routes.mjs scripts/checks/release-consistency.mjs scripts/checks/old-paths.mjs`），生产代码中的说明文字、用户可见错误消息、测试与文档留到 1.6；`npm run typecheck` 绿。
> 1.1 补充（`budgetsMs.internal` 与 addon 输入）：`config/availability.json` 迁移为 `contracts/source/availability.json` 时，`budgetsMs.internal` 固定为 `3000`（与 `transport`/`handshake`/`addon`/`bpy`/`queue`/`render` 一致；1.1 不做实测、不调整）。`gen-availability.mjs` 的 `EXPECTED_BUDGET_CEILINGS` 同步加 `internal: 3000`；`scripts/build-extension.mjs` 里读旧 `config/gateway.json` 的代码改为读 `contracts/source/protocol.json`，并把它加入本任务的 `rg` 输入路径字符串。

> **S1-b Scope**：`contracts/source/**`、`scripts/gen.mjs`、`scripts/gen-gateway-schema.mjs`、`scripts/gen-availability.mjs`、`scripts/gen-routes.mjs`、`scripts/gate.mjs`、`package.json`。
> **S1-b Out**：不切消费者、不改生成物路径、不删 `runtime/catalog/data.ts`、不生成 1.4/1.5 的投影、不动 coverage/plan-ids/exceptions/addon zip。

- [x] 1.2 新增五份声明源：`contracts/source/routes.json`（有序 `contractPaths` 29 条；`routes` 23 条，每条 `{id,handler,gate,opPolicy?,method,exact?,prefix?,paths[]}`，`gate` 取 `none|read|write|policy`，`policy` 必须在 op-policy 中有同名条目）、`errors.json`（`{code,stage,http,retryable,fix}`）、`op-policy.json`（98 条 readOnly、8 条 hostLocal、2 条 sessionRead，以及 `/job`、`/loop`、`/perf`、`/opt`、`/preset`、`/txn`、`/worker`、`/cmd` 的 routePolicies 与 `/plan` 的 dry-run 规则）、`catalog.json`（36 family / 239 op 的 family/name/description/order）、`tools.json`（6 工具名与 action 集合）。验证：用一次性脚本读出 29/23/98/8/2/36/239/6，并与 `runtime/http/routes/index.ts` 的 `CONTRACT_ROUTES`、`runtime/catalog/data.ts`、`src/tools/op/*`、`runtime/http/lease.ts` 的现有字面量逐项相等；JSON 通过 `npm run format:check`。
- [x] 1.3 写唯一生成入口 `scripts/gen.mjs`（导出 `generate(root,{check})` 与 `GENERATED`；本步先按 protocol → availability → dispatch 注册已有生成器，1.4/1.5 在同一入口追加 catalog → routes → op-policy → tools → errors → counts → fixture，不新开入口；统一写文件并加 `source-sha256` 头），把三个旧 gen 脚本改为只导出 `render()`（旧 `generate*` 名保留为别名，测试在 1.6 迁移）；`scripts/gate.mjs` 的 build 行只调 `node scripts/gen.mjs`，`package.json` 的 `build` 脚本里的生成段同步改为 `node scripts/gen.mjs`（保留 `node scripts/build.mjs all`），随后对全部生成物做 `git diff`。验证：`node scripts/gen.mjs --check` exit 0；手改任一 `*.generated.ts` 后 `--check` 非零并列出文件；`npm run gate --only build` 绿；`npm run gate -- --list` 仍为 32 行。

> **S1-c Scope**：`runtime/http/routes.generated.ts`、`runtime/catalog/data.generated.ts`、`runtime/core/dispatcher/routes.generated.ts`、`shared/protocol/{op-policy,tool-surface,failure-codes}.generated.ts`、`scripts/gen.mjs`、`scripts/gen/{catalog,http-routes,op-policy,tools,errors}.mjs`。
> **S1-c Out**：不切消费者（`runtime/http/lease.ts`、`src/tools/op/*`、`runtime/vision/dispatch.ts` 不动）、不删 `runtime/catalog/data.ts`、不动 `package.json`/coverage/plan-ids/exceptions/addon zip。

- [x] 1.4a 生成新投影（不切消费者、不删旧源）：`runtime/http/routes.generated.ts`（`CONTRACT_PATHS`/`ROUTE_SPECS`，S1 只生成，接线留给 S4）、`runtime/catalog/data.generated.ts`（由 `contracts/source/catalog.json` 生成，保留 `PlanFamily`、顺序与 `catalogHash`；此步不删除 `runtime/catalog/data.ts`）、`runtime/core/dispatcher/routes.generated.ts`（它们已是生成物；此步只把源换成 `contracts/source/dispatch.json` 并并入 `gen.mjs`）、`shared/protocol/{op-policy,tool-surface,failure-codes}.generated.ts`；生成器实现放 `scripts/gen/{catalog,http-routes,op-policy,tools,errors}.mjs`，`scripts/gen.mjs` 只做注册和写文件，不要把五个生成器全塞进 `gen.mjs`；在 `gen.mjs` 里注册 catalog → routes → op-policy → tools → errors。验证：42 条 GUI 路由与 7/11/24 分族计数逐项一致；`catalogHash` 不变；`npm run typecheck` 绿。

> **S1-d Scope**：`runtime/http/lease.ts`、`src/tools/op/read-only.ts`、`src/tools/op/session-read.ts`、`src/tools/action-sets.ts`、`runtime/vision/dispatch.ts`、`runtime/catalog/data.ts`、`config/exceptions.json`、`tests/unit/js/contract/gateway-schema.test.ts`、`tests/unit/js/contract/op-contract.test.ts`、`tests/unit/js/contract/routes-generated.test.ts`、`tests/unit/js/contract/single-source.test.ts`、`tests/unit/js/contract/catalog-dispatch-parity.test.ts`。
> **S1-d Out**：不改生成器、不改生成物内容、不动 `package.json`/coverage/plan-ids/addon zip、不接线 `ROUTE_SPECS`。

- [x] 1.4b 切换消费者（保留旧源供回滚）：`runtime/http/lease.ts:158-173`、`src/tools/op/read-only.ts`、`src/tools/op/session-read.ts`、`src/tools/action-sets.ts`、`runtime/vision/dispatch.ts` 改为 import 生成投影并删除字面量（`VISION_OPS` 指向 `HOST_LOCAL_OPS`，沿用 `as const` 以保留 `VisionOp` 联合类型）；`gateway-schema`、`op-contract`、`routes-generated`、`single-source`、`catalog-dispatch-parity` 对应测试改为 import 生成投影；`runtime/catalog/data.ts` 暂时保留（1.4c 再删）。验证：`rg "PLAN_READ_ONLY_OPS|MAIN_ROUTES|MODULE_ROUTES|EXT_ROUTES"` 只命中生成物（`scripts/checks/contracts.mjs` 在 1.7 才创建）；`rg "vision_(status|analyze|compare|detect|track|pass|selftest|help)" runtime/vision/dispatch.ts` 无命中；`npm run gate --only unit,contract` 绿。

- [x] 1.4c 删除旧源：删除 `runtime/catalog/data.ts`，删除 `config/exceptions.json` 的 `EXC-FILE-BUDGET-CATALOG-DATA` 例外（若该例外存在）；清理仍 import `runtime/catalog/data.ts` 的测试。验证：`rg "runtime/catalog/data\.ts"` 在 `runtime/`、`src/`、`tests/` 无命中；`npm run typecheck` 绿；`npm run gate --only unit,contract,structure` 绿。

> **S1-e Scope**：`contracts/derived/counts.json`、`tests/fixtures/public-contract.json`、`scripts/gen-counts.mjs`、`scripts/sync_counts.mjs`、`scripts/gen.mjs`、`scripts/gen-gateway-schema.mjs`、`scripts/gen-availability.mjs`、`scripts/gen-routes.mjs`、`scripts/check-gateway-schema.mjs`、`scripts/check-availability-schema.mjs`、`scripts/check-routes.mjs`、`scripts/checks/contracts.mjs`、`scripts/gate.mjs`、`package.json`、`tests/unit/js/contracts-generated.test.ts`、`tests/contract/route-gate.test.ts`、`tests/unit/js/contract/gateway-schema.test.ts`、`tests/unit/js/contract/op-contract.test.ts`、`tests/unit/js/contract/routes-generated.test.ts`、`tests/unit/js/contract/single-source.test.ts`、`tests/unit/js/contract/route-contract.test.ts`、`tests/unit/js/contract/availability-schema.test.ts`、`tests/unit/js/contract/catalog-dispatch-parity.test.ts`、`tests/unit/js/contract/diagnosis-budget.test.ts`、`tests/expected-fail.json`、`docs/architecture.md`、`scripts/README.md`、`scripts/check-structure.mjs`、`scripts/check-function-budget.mjs`、`scripts/catalog_dispatch_keys.py`、`runtime/transport/settings.ts`、`runtime/transport/addon-handshake-host.ts`、`runtime/core/dispatcher/plan-call.ts`、`runtime/core/dispatcher/ext-routing.ts`、`shared/protocol/availability.ts`、`blender/addon/dsh_blender_bridge/availability.py`、`tests/fixtures/availability-corpus.json`、`tests/integration/js/doctor-bounded.test.ts`、`tests/unit/python/test_availability_contract.py`、`runtime/transport/gateway-schema.generated.ts`、`blender/addon/dsh_blender_bridge/gateway_schema.py`、`shared/protocol/availability.generated.ts`、`blender/addon/dsh_blender_bridge/availability_schema.py`、`runtime/core/dispatcher/routes.generated.ts`、`blender/addon/dsh_blender_bridge.zip`。
> **S1-e Out**：不改 `contracts/source/*`、不改 1.4 生成物的 payload（1.6b 只允许 provenance 头变化）、不动 coverage/plan-ids/exceptions、不接线 routes。

- [x] 1.5 派生计数：`scripts/gen-counts.mjs` 从 `contracts/source/*`、`command_registry.py` 的 `REGISTERED_COMMAND_COUNT`/`WIRE_COMMAND_COUNT`、`tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip` 的 sha256 生成 `contracts/derived/counts.json`，并由它生成 `tests/fixtures/public-contract.json`；`scripts/sync_counts.mjs` 改为读 `counts.json`，不再自己数 `lib/runtime/engine.js`。验证：连续两次生成字节一致；计数为 6 tools / 36 families / 239 ops / 29 contractPaths / 23 RouteDef / 25 commands / 26 wireCommands / protocol 13 / addon 2.1.1 / legacy 2.1.0；`npm run gate --only contract` 绿。
- [x] 1.6a S1 的测试与文档：新增 `tests/unit/js/contracts-generated.test.ts`（生成物 sha、contractPaths 被 routes 覆盖、未知 policy 报错）与 `tests/contract/route-gate.test.ts` 的声明部分（每条 route 有 gate、未声明 gate 生成失败）；把 `gateway-schema`/`op-contract`/`routes-generated`/`single-source` 四个契约测试改为消费生成投影、去掉源码文本读取与手抄计数；`handler` 名存在性依赖 S4 的 `route-handlers.ts`（验收见 4.2），「手写名单缺失」由 1.7 的 `scripts/checks/contracts.mjs` 扫描源码负责。同片按 `design.md:353` 的 Expected-Fail Disposition 处理 30 条：只移除已有替代物的条目，其余用 `node scripts/checks/test-layers.mjs --write` 显式重派 C/D/E；不删除、不新增、不放宽。更新 `docs/architecture.md` 的契约与生成器小节。验证：`node scripts/checks/test-layers.mjs --check` 无新增；`npm run gate --only unit,contract,structure` 绿。
- [x] 1.6b 删除 1.3 保留的 `generateGatewaySchema`/`generateAvailabilitySchema`/`generateRoutes` 别名和旧 CLI 入口，三个旧 gen 脚本只导出 `render()`，由 `gen.mjs` 调用；把 provenance 头的 `generated by`/`Regenerate` 改为 `scripts/gen.mjs` 并重新生成（两个 Python 投影在 `blender/addon/dsh_blender_bridge.zip` 内，同片重建 zip）；`scripts/check-gateway-schema.mjs`、`scripts/check-availability-schema.mjs`、`scripts/check-routes.mjs` 改为 import `render`；删除 `package.json` 的 `gen:gateway-schema`、`gen:availability`。验证：`rg "generate(GatewaySchema|AvailabilitySchema|Routes)" scripts tests` 无命中；`node scripts/gen.mjs --check` 与三个 `check-*.mjs` 均 exit 0；生成物与 zip 的 `git diff` 只允许 provenance 行变化；`npm run gate --only lint,unit,contract,structure` 与 `npm run gate --only extension-build` 绿。
- [x] 1.6c 收尾旧路径文本：把 `scripts/README.md`、`scripts/check-*.mjs` 的注释、`scripts/catalog_dispatch_keys.py` 的 docstring、`runtime/{transport,core/dispatcher}` 的注释与 `settings.ts` 的升级提示、`tests/**` 的标题与期望消息，以及 `shared/protocol/availability.ts` 的校验消息与注释、`blender/addon/dsh_blender_bridge/availability.py` 的校验消息，按 config/gateway.json→contracts/source/protocol.json、config/routing.json→contracts/source/dispatch.json、config/availability.json→contracts/source/availability.json 逐一替换；只改文案，不改校验逻辑；availability 的 TS/Python 消息与 `tests/fixtures/availability-corpus.json` 必须同步。addon Python 投影在 zip 内，同片重建 `blender/addon/dsh_blender_bridge.zip`。`blender/addon` 的其余 README/注释与 `blender/python` 不在本任务。验证：`rg "config/(gateway|routing|availability)\.json" scripts runtime src tests` 无命中；`node scripts/gen.mjs --check` exit 0；`npm run gate --only unit,contract,python,extension-build` 绿。

- [x] 1.7 新建 `scripts/checks/contracts.mjs` 并接入 lint 行：检查生成物 `source-sha256` 新鲜度、源 JSON 结构、“不得手写生成事实”的**定义**（只匹配 `export const <名字>`/`const <名字> = [`，不匹配 import 与引用，生成物除外）：`MAIN_ROUTES`/`MODULE_ROUTES`/`EXT_ROUTES`、`PLAN_READ_ONLY_OPS`/`PLAN_HOST_LOCAL_OPS`/`PLAN_SESSION_READ_OPS`、`runtime/vision/dispatch.ts` 里的 `vision_*` 字面量名单；`CONTRACT_ROUTES` 与 `REQUIRED` 路由列表在 S4 4.4 删除/改写后才加入扫描，本任务不检查。counts fixture 与 `contracts/derived/counts.json` 一致；跨语言投影一致性由 `node scripts/gen.mjs --check` 负责，本任务不重复检查；`scripts/gate.mjs` 的 lint 行改为调用它，`ROWS` 仍为 32。验证：手改任一 `*.generated.ts` 后 `npm run gate --only lint` 失败并指出文件；在 `runtime/vision/dispatch.ts` 里临时加一条 `vision_*` 字面量后 lint 失败；在 `runtime/core/dispatcher/plan-call.ts` 临时加 `export const MODULE_ROUTES = []` 后 lint 失败并指出文件；`npm run gate -- --list` 仍为 32 行。

> **S1 退出检查（1.7 后执行）**
>
> - `rg "config/(gateway|routing|availability)\.json" scripts runtime src tests` 无命中
> - `rg "runtime/catalog/data\.ts" runtime src tests` 无命中
> - `rg "node scripts/gen-(gateway-schema|availability|routes)\.mjs" package.json scripts/gate.mjs tests` 无命中（只禁 CLI 入口；测试可以 import `render`）
> - `rg "generate(GatewaySchema|AvailabilitySchema|Routes)" scripts tests` 无命中
> - `rg "export const (MAIN_ROUTES|MODULE_ROUTES|EXT_ROUTES|PLAN_READ_ONLY_OPS|PLAN_HOST_LOCAL_OPS|PLAN_SESSION_READ_OPS)\b" runtime shared src tests` 只命中生成物（`runtime/core/dispatcher/routes.generated.ts`、`shared/protocol/op-policy.generated.ts`）
> - `rg "EXC-FILE-BUDGET-CATALOG-DATA" config` 无命中
> - `node scripts/checks/test-layers.mjs --check` 无新增；`tests/expected-fail.json` 中 `owner=alpha-2b-runtime` 保持 9 条（2.x lifecycle-config 2、2.x/2.6 runtime-layout 2、4.x route-contract 2 + security 1、5.x settings-payload 2），S5 结束时清零（design.md:362）
> - counts 6/36/239/29/23/25/26/13/2.1.1 不变；`npm run gate` 32 行绿

## 2. S2/S3 配置与路径（六个检查点，2.3 分 a-d）

> 2.1 → 2.2 → 2.3a → 2.3b → 2.3c → 2.3d → 2.4 → 2.5 → 2.6 串行；每个提交 `npm run gate` 绿、可 LIFO revert。2.1/2.2 只新增纯模块并让旧文件变门面，2.3 四个提交首次切消费者（契约见 `design.md` D3），2.4/2.6 删旧文件。

**2.1 Scope**：`runtime/config/{types,defaults,platform,load,probe}.ts`、`runtime/config.ts`、`runtime/paths.ts`（只迁入 PATHS 的 4 个 png 值）、`tests/unit/js/import-purity.test.ts`、`tests/unit/js/config-characterization.test.ts`。
**2.1 Out**：不改任何 importer、不改 paths.ts 的导出名与消费者（只把 config.ts 的 PATHS 迁入 paths.ts 内部计算）、不动 exceptions/facades/budget、不动 package.json、不删 config.ts。

- [x] 2.1 建 config 纯模块并让 config.ts 变薄门面：按 design D3 的职责表落五个文件（load 含 loadConfig/loadConfigLayers/mergeConfigLayers/pluginSettingsFromEnv/configSource/describeConfig；probe 含 detectBlenderExe/probeWritable/resolveWorkDir/homeLayout/wslPathShared/legacyWorkDirs；platform 含 IS_WIN/IS_MAC/detectWsl/winToWsl/wslToWin/blenderPath/blenderUsesWindowsPaths；defaults 含 resolvePkgRoot 与默认值；types 含 Config/ConfigLayer/MergedConfig/ConfigWarning/PathShare/DnnEnvLock）。config.ts 改为：`const config = loadConfig({env: process.env, home: getHome(), pkgRoot: resolvePkgRoot(HERE), readFile: fs.readFileSync})`；导出名与值不变；其 PATHS 导出（:792-799，只被 paths.ts 消费）同片迁入 paths.ts，用 blenderPath 直接算 4 个 png 值，config.ts 不再含路径派生。验证：新增 characterization 用同一 env 逐字段比对 loadConfig 与迁移前 CFG（先抓旧值写入 fixture）；import-purity 动态 import `config/load.ts` 与 `config/platform.ts` 时 spy fs/child_process 零调用；`npm run gate --only unit,structure` 绿。

**2.2 Scope**：`runtime/paths/manifest.ts`、`runtime/paths/create.ts`、`runtime/paths.ts`（内部改为门面，导出名与值不变）、`runtime/kernel/python-source.ts`、`runtime/core/kernel/bootstrap.ts`、`tests/unit/js/paths-characterization.test.ts`、`tests/unit/js/kernel-source-characterization.test.ts`。
**2.2 Out**：不改 paths.ts 的导出名与消费者（只改其内部实现为调用新模块）、不改 24 处 KERNEL_BOOTSTRAP 调用点、不动 check-runtime-layout.mjs、不删 paths.ts。

- [x] 2.2 建 paths 纯模块与 python-source 工厂：`paths/manifest.ts` 只做 loadPyManifest(json) 纯解析与 PY_* 派生；`paths/create.ts` 只做 createPaths({pkgRoot,pyRoot,config,env,platform,isWsl,distro,manifest}) -> RuntimePaths；`kernel/python-source.ts` 提供 kernelBootstrap({winTmp,pyRoot,envSettings})、GPU_PRELUDE、ACT_WRAPPER。core/kernel/bootstrap.ts 改为 `export const KERNEL_BOOTSTRAP = kernelBootstrap({winTmp: WIN_TMP, pyRoot: PY_ROOT, envSettings: ENV_SETTINGS})`（仍从 paths 取，零调用点改动）；paths.ts 改为薄门面：内部调用 createPaths/loadPyManifest 计算，再按原导出名 re-export，导出名与值不变。验证：改前用 node 打印 KERNEL_BOOTSTRAP 的 sha256 写入 characterization，改后相等；createPaths 与 paths.ts 现有导出逐字段相等；import-purity 对 `paths/create.ts`、`paths/manifest.ts` 零 I/O；`gate --only unit,structure` 绿。

**2.3a Scope**：`runtime/paths/create.ts`（新增 `toBlenderPath`）、`runtime/kernel/{api,python-source}.ts`、`runtime/core/engine/assemble.ts`、`runtime/core/queue/{job-args,spawn-executor,render-output}.ts`、`runtime/execution/{jobs,headless,workers}` 中传入表达式/映射函数的调用点、`runtime/gateway/app.ts`（构造 `SpawnJobExecutor` 时传 `runtime.paths.toBlenderPath`）、`tests/unit/js/paths-characterization.test.ts`。
**2.3a Out**：不改 settings/display/http；不删 config.ts/paths.ts 的导出。

- [x] 2.3a Python 源码与路径映射：`createPySource({pyRoot,blenderExe,isWsl})` 返回 `pyImportExpr`/`pyPreloadExpr`，由 `assemble` 绑定进 `E`；`RuntimePaths.toBlenderPath` 由 `createPaths` 提供；`headlessArgs` 的 preload 表达式改为显式参数；`spawn-executor` 的 `mapPath` 默认 identity；`render-output` 接收映射函数。验证：`rg "blenderPath\(" runtime --glob '!runtime/config/**'` 无单参调用；`rg "pyPreloadExpr\(\[" runtime` 只命中绑定处；paths-characterization 键集更新后相等；`npm run typecheck`、`npm run gate --only unit` 绿。

**2.3b Scope**：`runtime/settings-values.ts`、`runtime/transport/{settings,addon-ws,addon-handshake-host}.ts`、`runtime/display/{provider,prerequisites,win-hidden-desktop,linux-xvfb-virtualgl}.ts`、`runtime/core/sessions/registry.ts`、`runtime/gateway/app.ts`、`tests/unit/js/contract/settings-payload.test.ts`、display 相关单测。
**2.3b Out**：不改 http、不改路由、不改租约；不删 config.ts/paths.ts。

- [x] 2.3b settings 与 display 去默认：`settings-values.ts` 四个函数改 `(config: Config)`；`buildSettings(runtime)` 与 `AddonWs`/`AddonHandshakeHost` 的 runtime 由 app 传入；三个 display provider 的 options 增加必填 `config`（features/blenderExe/gatewayPort/source）并删除 `CFG` fallback；`selectDisplayProvider({config})`，`SessionRegistry` 由 app 构造时绑定 provider。验证：`rg "\bFILE_CONFIG\b" runtime` 为 0；`rg "\bCFG\b" runtime/display runtime/transport runtime/settings-values.ts` 为 0；settings-payload 与 display 单测绿。

**2.3c Scope**：`runtime/http/config.ts`、`runtime/http/lease.ts`、`runtime/gateway/app.ts`、`tests/integration/js/route-matrix.test.ts`、lease 相关单测。
**2.3c Out**：不新建 S4 的 context/middleware/route-handlers；不改 29 条路由、不改租约判定；不删 config.ts/paths.ts。

- [x] 2.3c http 配置来源：`http/config.ts` 改为 `resolveHttpConfig({argv,env,httpPort})`（app 用 `runtime.config.httpPort`）；`LEASE.ttlMs` 初始用 `DEFAULT_LEASE_TTL_MS`，app 启动前调用一次 `configureLease(runtime.config.leaseTtlMs)`（过渡机制，owner S4）。验证：`rg "\bCFG\b" runtime/http` 为 0；route-matrix 29×5 与 lease TTL characterization（默认值 + 显式 TTL）绿。

**2.3d Scope**：`runtime/paths.ts`、附录 C 的 13 个 KERNEL_BOOTSTRAP 文件、`runtime/core/engine/assemble.ts`、对应测试。
**2.3d Out**：不改 2.3a-c 已定的签名；不动 S4。

- [x] 2.3d bootstrap 与别名收尾：24 处 `KERNEL_BOOTSTRAP` 改用 `E.kernelBootstrap` 或各模块 opts；`paths.ts` 删除 10 个 config 派生导出与 `PKG_ROOT` re-export（此时已无消费者）。验证：`rg "KERNEL_BOOTSTRAP" runtime` 只剩 `kernel/bootstrap.ts` 定义与 assemble/app-context 绑定；`rg "\b(CFG|FILE_CONFIG|WIN_TMP|WSL_TMP|BLENDER_EXE|USER_CONFIG_WIN|USER_SCRIPTS_WIN|LIVE_PNG_|VIEW_PNG_|ADDRESS)\b" runtime` 只剩被删文件；`npm run gate` 全绿。

**2.4 Scope**：`runtime/config.ts`（删除）、`config/exceptions.json`、`tests/unit/js/{config-layers,plugin-settings,render-output,render-pass-executor,workdir}.test.ts`、`tests/integration/js/smoke.test.ts`、`tests/unit/js/contract/lifecycle-config.test.ts`、`tests/expected-fail.json`、`docs/architecture.md`。
**2.4 Out**：不删 paths.ts、不动 paths 消费者、不动 S4。

- [x] 2.4 删除 runtime/config.ts：删除文件与 EXC-FILE-BUDGET-RUNTIME-CONFIG（`config/exceptions.json:95`）；7 个测试文件改 import（config-layers、smoke、plugin-settings、render-output、render-pass-executor、workdir、lifecycle-config）；lifecycle-config 改为 `loadConfig(env)` 断言并移除 2 条 alpha-2b expected-fail；确认 `config/function-budget-allowlist.json` 无 `runtime/config.ts` 条目（实测无，只登记不改）；更新 `docs/architecture.md` 配置小节。验证：解析器确认 runtime/src 指向 config.ts 的 import 为 0；`rg "export const (CFG|FILE_CONFIG|CONFIG_WARNINGS)"` 无命中；`npm run gate --only structure,unit,contract` 绿。

**2.5 Scope**：`runtime/core/plan/ext-check.ts`、`runtime/execution/headless/options/gpu.ts`、`tests/unit/js/contract/{settings-payload,runtime-layout,runtime-fingerprint}.test.ts`。
**2.5 Out**：不删 paths.ts、不删 expected-fail、不动 S4。

- [x] 2.5 迁移最后两个 paths 消费者并补双形态测试：ext-check 改消费 pyModuleEntry；gpu 改 import python-source 的 GPU_PRELUDE；三个测试改为构造 createPaths（Windows 与 WSL 各一套 fixture），断言 livePng/viewPng/blenderPath/py 模块路径逐字段。验证：`npm run typecheck`；`npm run gate --only unit,contract` 绿。

**2.6 Scope**：`runtime/paths.ts`（删除）、`scripts/check-runtime-layout.mjs`、`tests/expected-fail.json`、`docs/architecture.md`。
**2.6 Out**：不动 S4/S5；不改公开计数。

- [x] 2.6 删除 runtime/paths.ts 并收尾路径侧：`check-runtime-layout.mjs:41-43` 的 runtime/paths.ts 硬编码改为 `paths/manifest.ts`；移除 runtime-layout 的 2 条 expected-fail；更新 `docs/architecture.md` 路径小节。验证：解析器确认指向 paths.ts 的 import 为 0；`rg "export const (PATHS|WIN_TMP|BLENDER_EXE)"` 无命中；`npm run gate` 绿；`node scripts/checks/test-layers.mjs --check` 无新增。

## 3. S3 路径边界（已并入 §2 的 2.2/2.5/2.6）

本切片不再有独立任务：路径事实由 2.2（纯模块）、2.5（最后两个消费者）、2.6（删旧 + 收尾）交付。保留本节是为了让 `design.md`、`tests/expected-fail.json` 的 S3 引用与 runtime-layout 归口仍有着落。

## 4. S4 组合根与请求授权

**4.1 Scope**：`runtime/app.ts`、`runtime/app-context.ts`、`tests/integration/js/two-app-isolation.test.ts`。Out：不改路由表、不改 gate。
**4.2 Scope**：`runtime/http/{context,middleware,route-handlers,state,lease-store,router}.ts`、`runtime/http/routes.generated.ts`、`tests/contract/route-gate.test.ts`。Out：不改 handler 内部业务、不改 response.ts（S5）。
**4.3 Scope**：`runtime/http/session-gate.ts`、`runtime/http/routes/*.ts`、`runtime/http/routes/job.ts`。Out：不改路由声明（routes.json）、不改生成器。
**4.4 Scope**：`runtime/gateway.ts`、`runtime/gateway/app.ts`（删除）、`runtime/gateway/assembly.ts`（删除）、`runtime/gateway/build.ts`（新增图构建器）、`runtime/gateway/lifecycle.ts`、`runtime/http/routes/index.ts`（删除）、`runtime/http/router.ts`（合并 spec-router）、`runtime/http/spec-router.ts`（删除）、`runtime/app.ts`、8 个文件 19 处 `buildGateway` 调用点、`tests/e2e/{windows_ga_v0,virtual_gui_session,linux_preview_see}.mjs`、`tests/integration/js/{route-matrix,gateway-addon-channel,gateway-lifecycle,settings-channel}.test.ts`、`tests/unit/js/queue-lifecycle-fixes.test.ts`、`tests/contract/routes.test.ts`、`tests/unit/js/contract/route-contract.test.ts`、`scripts/check-behavior-matrix.mjs`、`scripts/check-parity.mjs`、`scripts/checks/contracts.mjs`、`docs/architecture.md`。Out：不改计数、不改路由/租约语义、不删 `lease.ts`/`legacy-auth.ts`（归 4.5）。
**4.5 Scope**：`tests/contract/route-gate.test.ts`、`tests/integration/js/*gate*`（新增用例）、`runtime/http/legacy-auth.ts`（删除）、`runtime/http/lease.ts`（删除）、`tests/unit/js/{http-lease,session-read-gate,animation-session-read,vision-plan-lease}.test.ts`（改写）。Out：不改路由/gate 语义；legacy 只做等价改写与删除。

- [x] 4.1 新增 `runtime/app.ts` 的 `createApp(deps) -> { start, stop, context }` 与 `runtime/app-context.ts`（`AppContext extends RuntimeEnv`；`RuntimeEnv` 已在 2.3 定义）：构造期只 new `SessionRegistry`、`LeaseStore`、`HttpState`、`SelectionStore`、router/handler map，不 listen、不 attach、不 mkdir、不写 owner、不建 interval；`start()` 才 listen/attach/写 owner/发布 presence 并在失败时逆序回滚；`stop()` 幂等。验证：新增 `tests/integration/js/two-app-isolation.test.ts` 断言两个 App 的 lease/stats/registry/presence 互不可见且 `port:0` 可用；构造期 spy fs/net/child_process 零调用。
- [x] 4.2 新增 `runtime/http/{context,middleware,route-handlers,state,lease-store}.ts`，router 按 `ROUTE_SPECS` 匹配：固定顺序 resolve route → read body once（4 MiB 上限，超限 413）→ `RequestContext`（id/caller/route/body/query/signal/deadline）→ gate 执行一次 → metrics → handler(ctx) → envelope；未命中 404、方法不允许 405、gate 拒绝 409。验证：`tests/contract/route-gate.test.ts` 覆盖 23 条 route 的 gate 声明与拒绝体（含 `ok:false`、`error`、`hint`、`code`）；被拒绝的请求仍计入 `HttpState` 统计。
- [x] 4.3 handler 去全局授权：`runtime/http/session-gate.ts` 改为接收 ctx，删除全局 `REGISTRY`/`currentCaller()` 与七个 setter；14 个 handler 不再 import `leaseGate`/`currentCaller`、不再自行解析 body；修复 `/job` 的 `surface=queue` 在 `runtime/http/routes/job.ts` 早返回绕过 gate 的问题（未授权 409，成功响应形状不变）。验证：`rg "leaseGate|currentCaller|setSessionRegistry|setPresencePublisher" runtime/http/routes runtime/http/session-gate.ts` 无命中；`/job` queue 未授权 409 由 characterization 测试固定。
- [ ] 4.4 删除旧装配并收口启动：`App.start()` 负责 attach/presence/listen/写 owner（EADDRINUSE 映射 `GATEWAY_IN_USE`），`App.stop()` 负责 removeOwner 与幂等关闭；删除 `runtime/gateway/assembly.ts`、`runtime/gateway/app.ts`、`lifecycle.startGateway`/`stopGateway`，`lifecycle.ts` 只留 `portConflict`/`ownerOf`/`writeOwner`/`removeOwner`（导出 `conflictError`）；`runtime/gateway.ts` 只做 parsePortArg → createRuntimeEnv → ensureHomeLayout → portConflict → `buildGatewayApp({port,runtime})` → `app.start()` → 失败退出，并在最后注册一次 SIGINT/SIGTERM；新增 `runtime/gateway/build.ts` 只构图（AddonGateway → GatewayAddonClient → createEngine → SessionRegistry → createGatewayJobQueue → createApp），不建 server/HttpState/路由/owner；`CreateAppDeps` 增加 `sessions?`，`App` 增加 engine/sessionRegistry/jobQueue/addonGateway/addonClient 只读 getter，`routeDeps.gatewayOwner` 改为 `() => app.owner`；`spec-router.ts` 并入 `router.ts`（导出 `createRouter`，删旧 `RouterDeps` 签名），`app.ts` 改 import；迁移 8 个文件 / 19 处 `buildGateway` 调用：4 个集成测试与 3 个 e2e 改用 `buildGatewayApp` + `app.start()/app.stop()`（e2e 不再手写 `server.listen`），`route-matrix` 改为 `createApp({... port:0})` 并 `app.start()`；同片改写 `tests/contract/routes.test.ts` 与 `tests/unit/js/contract/route-contract.test.ts`，`check-behavior-matrix`/`check-parity` 改消费 `ROUTE_SPECS`/`CONTRACT_PATHS`，`contracts.mjs` 扫描加入 `CONTRACT_ROUTES`/`REQUIRED`。验证：`rg "buildGateway\(|createGatewayApp|createSpecRouter|startGateway|stopGateway" runtime src tests` 无命中；`rg "gateway/assembly" runtime tests` 无命中；`rg "createRouter" tests` 无命中；`route-matrix` 29×5 绿且用 `createApp`；三个 e2e 不再 import assembly、不再手写 `server.listen`；gateway-lifecycle 改用 `app.start/stop` 后绿；`app.ts` 是唯一调用 `writeGatewayOwner`/`removeGatewayOwner` 的模块（owner.ts/lifecycle.ts 只定义）；更新 `docs/architecture.md` 的入口、组合根与路由小节；`rg "export const CONTRACT_ROUTES|const REQUIRED = \[" runtime tests` 无命中；`npm run gate` 绿。
- [ ] 4.5 补 request context 的兼容与隔离测试：`session gate` 的 legacy 无 caller 分支、两个并发请求的 caller 不串值、`/txn` 强制 exclusive、`/worker` `isolated:true` 旁路全局写租约但仍做 session 归属、`/plan` `dry_run` 走只读、`/frame.png` 只做 session read gate。验证：上述每个场景各有一条 contract 测试并通过；把 legacy 无 caller / 并发 caller 场景改写为 ctx gate 用例后删除 `legacy-auth.ts`/`lease.ts`（`configureLease` 的 TTL 用例并入 LeaseStore 测试）；S4 结束 `rg "setSessionRegistry|LEASE\b" runtime` 为零。

## 5. S5 失败契约与 settings 对拍

**5.1 Scope**：`contracts/source/errors.json`、`shared/protocol/failure.ts`、`shared/protocol/failure-codes.generated.ts`（生成）、`tests/contract/errors.test.ts`、`scripts/gen/errors.mjs`。Out：不改路由/网关成功响应。
**5.2 Scope**：`runtime/http/response.ts`、`runtime/http/legacy-envelope.ts`、`shared/protocol/legacy.ts`、`runtime/http/router.ts`、`runtime/http/middleware.ts`、`contracts/derived/corpus` 或 `tests/fixtures/*failure*`、`tests/contract/errors.test.ts`。Out：不改 op 级结果。
**5.3 Scope**：`tests/fixtures/settings-corpus.json`、`tests/contract/settings-corpus.test.ts`、`tests/unit/python/test_settings_corpus.py`、`blender/addon/dsh_blender_bridge/settings_apply.py`、`blender/addon/dsh_blender_bridge.zip`、`tests/fixtures/addon/*`（如需）。Out：不改 schema/协议版本。
**5.4 Scope**：`docs/architecture.md`、`docs/planning/refactor-roadmap.md`、`tests/expected-fail.json`。Out：不改代码。

- [x] 5.1 补全 `contracts/source/errors.json` 与失败构造器：`shared/protocol/failure.ts` 提供 `Failure` 类型、`failure(code, details, opts?)`、`failureFromUnknown()`，由 code 决定 `stage/http/retryable/fix` 默认值；`failureFromUnknown` 一律 `internal_error`/`stage=internal`，不按文案正则猜 stage；未登记的 code 返回契约错误。验证：`tests/contract/errors.test.ts` 逐 code 断言 `stage/http/retryable/fix`；未知 code 与无 code 异常两个负向用例通过。
- [ ] 5.2 收敛序列化与 legacy 边界：`runtime/http/response.ts` 的 `json`/`stream` 原样序列化 `Failure`，不再对所有 `ok:false` 跑 `normalizeAvailability`；`normalizeAvailability` 移入 `shared/protocol/legacy.ts`，只由 `runtime/http/legacy-envelope.ts` 调用并带 corpus；gate/session 拒绝用 `failure(..., {legacyAliases:true})` 同时输出 `error`/`hint`/`code`；`hostJson` 保持 host 专用。验证：现有 7 个失败生产点的响应 corpus 逐字节不变；`/plan` 的 op 级 `ok:false` 不被包装；`rg "normalizeAvailability|stageForFailureCode"` 只命中 legacy 边界与测试。
- [ ] 5.3 settings 对拍：新增 `tests/fixtures/settings-corpus.json` 与 `tests/contract/settings-corpus.test.ts` 及对应 Python 测试，覆盖 null/boolean/number/string/object/array、`minimum`/`maximum`/`minItems`、enum、required、unknown key（`maxItems` 不在当前解释器子集，不纳入 corpus）；修 `blender/addon/dsh_blender_bridge/settings_apply.py:98` 的 `_check_node` 缺失的 array/`minItems` 分支，使 Python 解释器与 TS 一致；重建 `blender/addon/dsh_blender_bridge.zip` 并同步受影响的 fixture/sha。验证：TS 与 Python 在同一 corpus 上字段级一致；addon 2.1.1 / protocol 13 / 25 registered（26 wire）不变；`npm run check:extension` 与 `npm run gate --only python,extension-unit` 绿。
- [ ] 5.4 收尾：更新 `docs/architecture.md` 的失败语义小节与 `docs/planning/refactor-roadmap.md` 的 B 状态/切片/expected-fail 计数；把 ledger 中 `owner=alpha-2b-runtime` 的 30 条按 `design.md` 的 Expected-Fail Disposition 处理（有替代物才移除，其余显式重派 C/D/E，不删除、不新增豁免）；`rg "export const (CFG|PATHS)" runtime` 与 import 期 `mkdirSync|writeFileSync|existsSync` 检查为空。验证：`node scripts/checks/test-layers.mjs --check` 无 alpha-2b-runtime 条目；`npm run gate` 全绿且 `-- --list` 仍 32 行；公开计数保持 6/36/239/25/26/29/23/13/2.1.1；每个被重派条目 `reason` 必须写出它仍然命中的 `file` + `rule`，不得用与条目无关的切片说明。

## Workflow follow-up

- 每片完成后单独提交（提交信息带 `AI-Assisted: DeepSeek Harness (deepseek-flash)` trailer），并在 PR 模板的披露小节写明由哪个模型完成了哪些部分。
- 全部切片绿后运行 `openspec verify` 与 `npm run gate`，再执行 `openspec archive alpha-2b-runtime`；归档后确认 `openspec list` 为空并更新 `openspec/future/README.md`。

## Appendix: 2.3a-d 的 66 个 runtime 文件

三个列表按“谁 import 了谁”原样抓取，未去重；2.3a-d 的 Scope 合起来是三者并集（去重后 66 个消费者）。`runtime/config.ts` 与 `runtime/paths.ts` 自身的改动分别归 2.1/2.2/2.4/2.6，不在 2.3 的 66 个消费者里。

**A. 54 个 config importer**（36 个纯函数消费者只改 import 到 `config/platform.ts`；17 个状态消费者改为从 `RuntimeEnv` 或参数读取，第 18 个是 `paths.ts` 自身）：`runtime/core/output/index.ts`、`runtime/core/render-state.ts`、`runtime/core/scripts.ts`、`runtime/execution/headless/index.ts`、`runtime/execution/headless/run-stages.ts`、`runtime/execution/headless/script.ts`、`runtime/execution/trajectory/index.ts`、`runtime/launch/spawn.ts`、`runtime/proc_env.ts`、`runtime/core/errors.ts`、`runtime/execution/headless/execute.ts`、`runtime/execution/jobs/api.ts`、`runtime/execution/jobs/start/spawn.ts`、`runtime/execution/ledger/recover.ts`、`runtime/display/helper-path.ts`、`runtime/execution/ledger/state.ts`、`runtime/execution/jobs/snapshot.ts`、`runtime/gateway/app.ts`、`runtime/core/output/parse.ts`、`runtime/core/queue/store.ts`、`runtime/staging.ts`、`runtime/core/queue/render-output.ts`、`runtime/core/engine-api/view.ts`、`runtime/core/plan/render-guard.ts`、`runtime/core/queue/spawn-executor.ts`、`runtime/execution/headless/logs.ts`、`runtime/execution/headless/process.ts`、`runtime/execution/headless/result.ts`、`runtime/execution/headless/options/paths.ts`、`runtime/execution/jobs/script/args.ts`、`runtime/execution/jobs/start/args.ts`、`runtime/core/evidence.ts`、`runtime/core/kernel/api.ts`、`runtime/core/kernel/bootstrap.ts`、`runtime/execution/workers/worker-start.ts`、`runtime/transport/settings.ts`、`runtime/_probe_tools.ts`、`runtime/display/prerequisites.ts`、`runtime/display/win-hidden-desktop.ts`、`runtime/execution/exe-guard.ts`、`runtime/launch/index.ts`、`runtime/display/linux-xvfb-virtualgl.ts`、`runtime/core/engine/assemble.ts`、`runtime/core/queue/render-cache.ts`、`runtime/gateway/owner.ts`、`runtime/execution/workers/index.ts`、`runtime/settings-values.ts`、`runtime/gateway.ts`、`runtime/http/config.ts`、`runtime/core/engine-api/doctor.ts`、`runtime/core/sessions/registry.ts`、`runtime/launch/resolve.ts`、`runtime/paths.ts`、`runtime/http/lease.ts`

**B. 21 个 paths 别名消费者**（改从 `RuntimeEnv` 取；2.3 同时删除 `paths.ts` 的 10 个派生导出与 `PKG_ROOT` re-export）：`runtime/execution/headless/child-env.ts`、`runtime/core/render-state.ts`、`runtime/execution/headless/run-stages.ts`、`runtime/execution/trajectory/index.ts`、`runtime/launch/spawn.ts`、`runtime/core/errors.ts`、`runtime/execution/headless/execute.ts`、`runtime/execution/jobs/start/spawn.ts`、`runtime/execution/ledger/recover.ts`、`runtime/launch/index.ts`、`runtime/execution/jobs/snapshot.ts`、`runtime/core/engine/assemble.ts`、`runtime/staging.ts`、`runtime/core/engine-api/frame.ts`、`runtime/core/engine-api/view.ts`、`runtime/core/queue/spawn-executor.ts`、`runtime/execution/headless/process.ts`、`runtime/execution/headless/options/paths.ts`、`runtime/execution/jobs/script/args.ts`、`runtime/core/kernel/bootstrap.ts`、`runtime/execution/workers/worker-start.ts`、`runtime/paths.ts`、`runtime/core/dispatcher/plan-call.ts`

**C. 13 个 KERNEL_BOOTSTRAP 文件**（24 处；改用 `E.kernelBootstrap` 或各模块 opts）：`runtime/execution/headless/script.ts`、`runtime/core/plan/shape-search/rank.ts`、`runtime/core/engine-api/act.ts`、`runtime/execution/preset.ts`、`runtime/execution/txn.ts`、`runtime/core/engine-api/host.ts`、`runtime/core/plan/render-guard.ts`、`runtime/core/plan-dispatch.ts`、`runtime/core/engine-api/loop.ts`、`runtime/core/kernel/api.ts`、`runtime/execution/jobs/script/preload.ts`、`runtime/execution/workers/worker-start.ts`、`runtime/paths.ts`、`runtime/core/dispatcher/plan-call.ts`

