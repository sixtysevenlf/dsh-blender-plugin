# Tasks

> 五个切片 S1→S5 严格串行，每片一个边界、行为中性、同片删旧文件、`npm run gate` 绿、可 revert（ADR-0012）。切片范围与验收见 `design.md` 的 Slices 与 Acceptance；需求见 `specs/`。

## 1. S1 契约声明与代码生成

> **S1 执行方式（本片所有任务）**
>
> S1 按五个检查点逐段执行，每个检查点单独完成、验证；每个编号任务单独提交，不一次跑完整个 S1：
>
> - **S1-a**：1.1
> - **S1-b**：1.2 + 1.3
> - **S1-c**：1.4a
> - **S1-d**：1.4b + 1.4c
> - **S1-e**：1.5 + 1.6a + 1.6b + 1.7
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

> **S1-e Scope**：`contracts/derived/counts.json`、`tests/fixtures/public-contract.json`、`scripts/gen-counts.mjs`、`scripts/sync_counts.mjs`、`scripts/gen.mjs`、`scripts/gen-gateway-schema.mjs`、`scripts/gen-availability.mjs`、`scripts/gen-routes.mjs`、`scripts/check-gateway-schema.mjs`、`scripts/check-availability-schema.mjs`、`scripts/check-routes.mjs`、`scripts/checks/contracts.mjs`、`scripts/gate.mjs`、`package.json`、`tests/unit/js/contracts-generated.test.ts`、`tests/contract/route-gate.test.ts`、`tests/unit/js/contract/gateway-schema.test.ts`、`tests/unit/js/contract/op-contract.test.ts`、`tests/unit/js/contract/routes-generated.test.ts`、`tests/unit/js/contract/single-source.test.ts`、`tests/expected-fail.json`、`docs/architecture.md`、`runtime/transport/gateway-schema.generated.ts`、`blender/addon/dsh_blender_bridge/gateway_schema.py`、`shared/protocol/availability.generated.ts`、`blender/addon/dsh_blender_bridge/availability_schema.py`、`runtime/core/dispatcher/routes.generated.ts`、`blender/addon/dsh_blender_bridge.zip`。
> **S1-e Out**：不改 `contracts/source/*`、不改 1.4 生成物的 payload（1.6b 只允许 provenance 头变化）、不动 coverage/plan-ids/exceptions、不接线 routes。

- [x] 1.5 派生计数：`scripts/gen-counts.mjs` 从 `contracts/source/*`、`command_registry.py` 的 `REGISTERED_COMMAND_COUNT`/`WIRE_COMMAND_COUNT`、`tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip` 的 sha256 生成 `contracts/derived/counts.json`，并由它生成 `tests/fixtures/public-contract.json`；`scripts/sync_counts.mjs` 改为读 `counts.json`，不再自己数 `lib/runtime/engine.js`。验证：连续两次生成字节一致；计数为 6 tools / 36 families / 239 ops / 29 contractPaths / 23 RouteDef / 25 commands / 26 wireCommands / protocol 13 / addon 2.1.1 / legacy 2.1.0；`npm run gate --only contract` 绿。
- [x] 1.6a S1 的测试与文档：新增 `tests/unit/js/contracts-generated.test.ts`（生成物 sha、contractPaths 被 routes 覆盖、未知 policy 报错）与 `tests/contract/route-gate.test.ts` 的声明部分（每条 route 有 gate、未声明 gate 生成失败）；把 `gateway-schema`/`op-contract`/`routes-generated`/`single-source` 四个契约测试改为消费生成投影、去掉源码文本读取与手抄计数；`handler` 名存在性依赖 S4 的 `route-handlers.ts`（验收见 4.2），「手写名单缺失」由 1.7 的 `scripts/checks/contracts.mjs` 扫描源码负责。同片按 `design.md:353` 的 Expected-Fail Disposition 处理 30 条：只移除已有替代物的条目，其余用 `node scripts/checks/test-layers.mjs --write` 显式重派 C/D/E；不删除、不新增、不放宽。更新 `docs/architecture.md` 的契约与生成器小节。验证：`node scripts/checks/test-layers.mjs --check` 无新增；`npm run gate --only unit,contract,structure` 绿。
- [x] 1.6b 删除 1.3 保留的 `generateGatewaySchema`/`generateAvailabilitySchema`/`generateRoutes` 别名和旧 CLI 入口，三个旧 gen 脚本只导出 `render()`，由 `gen.mjs` 调用；把 provenance 头的 `generated by`/`Regenerate` 改为 `scripts/gen.mjs` 并重新生成（两个 Python 投影在 `blender/addon/dsh_blender_bridge.zip` 内，同片重建 zip）；`scripts/check-gateway-schema.mjs`、`scripts/check-availability-schema.mjs`、`scripts/check-routes.mjs` 改为 import `render`；删除 `package.json` 的 `gen:gateway-schema`、`gen:availability`。验证：`rg "generate(GatewaySchema|AvailabilitySchema|Routes)" scripts tests` 无命中；`node scripts/gen.mjs --check` 与三个 `check-*.mjs` 均 exit 0；生成物与 zip 的 `git diff` 只允许 provenance 行变化；`npm run gate --only lint,unit,contract,structure` 与 `npm run gate --only extension-build` 绿。

- [ ] 1.7 新建 `scripts/checks/contracts.mjs` 并接入 lint 行：检查生成物 `source-sha256` 新鲜度、源 JSON 结构、“不得手写生成事实”的**定义**（只匹配 `export const <名字>`/`const <名字> = [`，不匹配 import 与引用，生成物除外）：`MAIN_ROUTES`/`MODULE_ROUTES`/`EXT_ROUTES`、`PLAN_READ_ONLY_OPS`/`PLAN_HOST_LOCAL_OPS`/`PLAN_SESSION_READ_OPS`、`runtime/vision/dispatch.ts` 里的 `vision_*` 字面量名单；`CONTRACT_ROUTES` 与 `REQUIRED` 路由列表在 S4 4.4 删除/改写后才加入扫描，本任务不检查。counts fixture 与 `contracts/derived/counts.json` 一致；跨语言投影一致性由 `node scripts/gen.mjs --check` 负责，本任务不重复检查；`scripts/gate.mjs` 的 lint 行改为调用它，`ROWS` 仍为 32。验证：手改任一 `*.generated.ts` 后 `npm run gate --only lint` 失败并指出文件；在 `runtime/vision/dispatch.ts` 里临时加一条 `vision_*` 字面量后 lint 失败；在 `runtime/core/dispatcher/plan-call.ts` 临时加 `export const MODULE_ROUTES = []` 后 lint 失败并指出文件；`npm run gate -- --list` 仍为 32 行。

> **S1 退出检查（1.7 后执行）**
>
> - `rg "config/(gateway|routing|availability)\.json" scripts runtime src tests` 无命中
> - `rg "runtime/catalog/data\.ts" runtime src tests` 无命中
> - `rg "scripts/gen-(gateway-schema|availability|routes)\.mjs" package.json scripts/gate.mjs tests` 无命中
> - `rg "generate(GatewaySchema|AvailabilitySchema|Routes)" scripts tests` 无命中
> - `rg "export const (MAIN_ROUTES|MODULE_ROUTES|EXT_ROUTES|PLAN_READ_ONLY_OPS|PLAN_HOST_LOCAL_OPS|PLAN_SESSION_READ_OPS)\b" runtime shared src tests` 只命中生成物（`runtime/core/dispatcher/routes.generated.ts`、`shared/protocol/op-policy.generated.ts`）
> - `rg "EXC-FILE-BUDGET-CATALOG-DATA" config` 无命中
> - `node scripts/checks/test-layers.mjs --check` 无 alpha-2b-runtime；`tests/expected-fail.json` 中 `owner=alpha-2b-runtime` 为 0
> - counts 6/36/239/29/23/25/26/13/2.1.1 不变；`npm run gate` 32 行绿

## 2. S2 配置边界

- [ ] 2.1 拆 `runtime/config/{types,defaults,platform,load,probe}.ts` 并删除 `runtime/config.ts`：`load.ts` 提供 `loadConfig({env,home,pkgRoot,readFile})`（含 `loadConfigLayers`/`mergeConfigLayers`/`pluginSettingsFromEnv`），`probe.ts` 只保留 `detectBlenderExe`/`probeWritable`/`resolveWorkDir`，`platform.ts` 只放 `IS_WIN`/`IS_MAC`/`detectWsl`/`winToWsl`/`wslToWin`/`blenderPath` 等纯函数；删除模块级 `CFG`/`FILE_CONFIG`/`CONFIG_WARNINGS` 导出与 import 期探测。验证：新增 `tests/unit/js/import-purity.test.ts` 动态 import `config/load.ts` 与 `config/platform.ts` 时 spy 的 fs/child_process 零调用；characterization 测试在同一 env 下逐字段比对 `loadConfig` 与迁移前的 `CFG`。
- [ ] 2.2 迁移 54 个 config importer：36 个只用平台纯函数的直接改 import `runtime/config/platform.ts`，18 个使用 `CFG`/`FILE_CONFIG` 的改为从注入的 `RuntimeEnv` 或函数参数读取；另有 10 个测试文件 import `config.ts`，同片改；`runtime/gateway.ts` 成为唯一调用 `loadConfig`/`ensureHomeLayout` 的位置。验证：`rg "runtime/config\.ts"` 在 `runtime/` 与 `src/` 无命中，`rg "\bCFG\b"` 在 `runtime/` 无命中（`runtime/config/platform.ts` 自身除外）；`npm run typecheck` 与 `npm run gate --only unit` 绿；两个不同 `home` 的 Config 可在同进程共存（characterization 测试）。
- [ ] 2.3 清理配置侧旧机制并补文档：删除 `config/exceptions.json` 的 `EXC-FILE-BUDGET-RUNTIME-CONFIG` 例外，更新 `config/facades.json` 与 `config/function-budget-allowlist.json` 里 `runtime/config.ts` 的条目，把 lifecycle-config 测试改为 `loadConfig(env)` 断言；更新 `docs/architecture.md` 的配置小节（值从哪来、优先级、入口唯一写盘点）。验证：`npm run gate --only structure,finalization` 绿；lifecycle-config 与 config 相关的 alpha-2b expected-fail 条目在本片移除且测试本身通过。

## 3. S3 路径边界

- [ ] 3.1 拆 `runtime/paths/{manifest,create}.ts` 并删除 `runtime/paths.ts`：`manifest.ts` 只解析 `blender/python/dsh_blender_runtime/modules.json` 并导出 `PY_DOMAINS`/`ADDRESSES`/`NON_ADDRESSES`/`MODULE_DOMAIN`/`PACKAGES`，`create.ts` 提供纯函数 `createPaths({pkgRoot,pyRoot,config,env,platform,isWsl,distro,manifest})`；`KERNEL_BOOTSTRAP`/`ACT_WRAPPER`/`GPU_PRELUDE` 移到 `runtime/kernel/python-source.ts`；把 `scripts/check-runtime-layout.mjs:41-43` 对 `runtime/paths.ts` 的硬编码改为检查 `runtime/paths/manifest.ts`。验证：import-purity 对 `paths/create.ts`、`paths/manifest.ts` 零 I/O；`RuntimePaths` 逐字段 characterization 相等；`npm run gate --only structure,unit,finalization` 绿。
- [ ] 3.2 迁移 29 个 runtime paths importer 与 4 个测试文件并补双形态测试：`livePngWin`/`livePngWsl`、`blenderPath`、py module 路径与 `ENV_SETTINGS`（`isWsl`/`distro` 由 `createPaths` 显式接收）逐字段断言；更新 `docs/architecture.md` 的路径小节。验证：`rg "\bPATHS\b|existsSync" runtime/paths` 无命中；Windows 与 WSL 两套路径 fixture 通过；`npm run typecheck` 绿。

## 4. S4 组合根与请求授权

- [ ] 4.1 新增 `runtime/app.ts` 的 `createApp(deps) -> { start, stop, context }` 与 `runtime/app-context.ts`（`AppContext`/`RuntimeEnv` 类型）：构造期只 new `SessionRegistry`、`LeaseStore`、`HttpState`、`SelectionStore`、router/handler map，不 listen、不 attach、不 mkdir、不写 owner、不建 interval；`start()` 才 listen/attach/写 owner/发布 presence 并在失败时逆序回滚；`stop()` 幂等。验证：新增 `tests/integration/js/two-app-isolation.test.ts` 断言两个 App 的 lease/stats/registry/presence 互不可见且 `port:0` 可用；构造期 spy fs/net/child_process 零调用。
- [ ] 4.2 新增 `runtime/http/{context,middleware,route-handlers,state,lease-store}.ts`，router 按 `ROUTE_SPECS` 匹配：固定顺序 resolve route → read body once（4 MiB 上限，超限 413）→ `RequestContext`（id/caller/route/body/query/signal/deadline）→ gate 执行一次 → metrics → handler(ctx) → envelope；未命中 404、方法不允许 405、gate 拒绝 409。验证：`tests/contract/route-gate.test.ts` 覆盖 23 条 route 的 gate 声明与拒绝体（含 `ok:false`、`error`、`hint`、`code`）；被拒绝的请求仍计入 `HttpState` 统计。
- [ ] 4.3 handler 去全局授权：`runtime/http/session-gate.ts` 改为接收 ctx，删除全局 `REGISTRY`/`currentCaller()` 与七个 setter；14 个 handler 不再 import `leaseGate`/`currentCaller`、不再自行解析 body；修复 `/job` 的 `surface=queue` 在 `runtime/http/routes/job.ts` 早返回绕过 gate 的问题（未授权 409，成功响应形状不变）。验证：`rg "leaseGate|currentCaller|setSessionRegistry|setPresencePublisher" runtime/http/routes runtime/http/session-gate.ts` 无命中；`/job` queue 未授权 409 由 characterization 测试固定。
- [ ] 4.4 删除旧装配并迁移调用点：删除 `runtime/gateway/app.ts`、`createGatewayApp`、`runtime/http/routes/index.ts`；`runtime/gateway.ts` 只做顺序编排（parsePortArg → loadConfig → ensureHomeLayout → probeWritable → createPaths → portConflict → createEngine → createGatewayJobQueue → createApp → startGateway）并在最后注册一次 SIGINT/SIGTERM；`runtime/gateway/lifecycle.ts` 只保留 `portConflict`/`ownerOf`/`writeOwner`/`removeOwner`；迁移 8 处 / 19 个 `createGatewayApp` 调用点（4 个测试文件 15 处：`gateway-addon-channel` 11、`gateway-lifecycle` 1、`settings-channel` 1、`queue-lifecycle-fixes` 2；3 个 e2e 脚本各 1 处；`runtime/gateway.ts:19` 1 处）；`tests/integration/js/route-matrix.test.ts` 改为 `createApp`（先保留旧断言；拆分归 `alpha-2c-execution`，见其 proposal）；同片改写 `tests/contract/routes.test.ts` 与 `tests/unit/js/contract/route-contract.test.ts`（`CONTRACT_ROUTES`/`REQUIRED` 的读者），把 `scripts/check-behavior-matrix.mjs`、`scripts/check-parity.mjs` 对 lib 版 `CONTRACT_ROUTES` 的消费改为 `ROUTE_SPECS`/`CONTRACT_PATHS`，并在 `scripts/checks/contracts.mjs` 的扫描名单加入 `CONTRACT_ROUTES`/`REQUIRED`。验证：`rg "createGatewayApp"` 全仓无生产/测试命中；`route-matrix` 29×5 绿；e2e 仍按 `src/constants.ts:40` 的 `GATEWAY_PATH=lib/runtime/gateway.js` 启动；更新 `docs/architecture.md` 的入口、组合根与路由小节；`rg "export const CONTRACT_ROUTES|const REQUIRED = \[" runtime tests` 无命中；`npm run gate --only lint` 绿。
- [ ] 4.5 补 request context 的兼容与隔离测试：`session gate` 的 legacy 无 caller 分支、两个并发请求的 caller 不串值、`/txn` 强制 exclusive、`/worker` `isolated:true` 旁路全局写租约但仍做 session 归属、`/plan` `dry_run` 走只读、`/frame.png` 只做 session read gate。验证：上述每个场景各有一条 contract 测试并通过；`rg "AsyncLocalStorage|currentCaller" runtime/http` 无命中。

## 5. S5 失败契约与 settings 对拍

- [ ] 5.1 补全 `contracts/source/errors.json` 与失败构造器：`shared/protocol/failure.ts` 提供 `Failure` 类型、`failure(code, details, opts?)`、`failureFromUnknown()`，由 code 决定 `stage/http/retryable/fix` 默认值；`failureFromUnknown` 一律 `internal_error`/`stage=internal`，不按文案正则猜 stage；未登记的 code 返回契约错误。验证：`tests/contract/errors.test.ts` 逐 code 断言 `stage/http/retryable/fix`；未知 code 与无 code 异常两个负向用例通过。
- [ ] 5.2 收敛序列化与 legacy 边界：`runtime/http/response.ts` 的 `json`/`stream` 原样序列化 `Failure`，不再对所有 `ok:false` 跑 `normalizeAvailability`；`normalizeAvailability` 移入 `shared/protocol/legacy.ts`，只由 `runtime/http/legacy-envelope.ts` 调用并带 corpus；gate/session 拒绝用 `failure(..., {legacyAliases:true})` 同时输出 `error`/`hint`/`code`；`hostJson` 保持 host 专用。验证：现有 7 个失败生产点的响应 corpus 逐字节不变；`/plan` 的 op 级 `ok:false` 不被包装；`rg "normalizeAvailability|stageForFailureCode"` 只命中 legacy 边界与测试。
- [ ] 5.3 settings 对拍：新增 `tests/fixtures/settings-corpus.json` 与 `tests/contract/settings-corpus.test.ts` 及对应 Python 测试，覆盖 null/boolean/number/string/object/array、`minimum`/`maximum`/`minItems`、enum、required、unknown key（`maxItems` 不在当前解释器子集，不纳入 corpus）；修 `blender/addon/dsh_blender_bridge/settings_apply.py:98` 的 `_check_node` 缺失的 array/`minItems` 分支，使 Python 解释器与 TS 一致；重建 `blender/addon/dsh_blender_bridge.zip` 并同步受影响的 fixture/sha。验证：TS 与 Python 在同一 corpus 上字段级一致；addon 2.1.1 / protocol 13 / 25 registered（26 wire）不变；`npm run check:extension` 与 `npm run gate --only python,extension-unit` 绿。
- [ ] 5.4 收尾：更新 `docs/architecture.md` 的失败语义小节与 `docs/planning/refactor-roadmap.md` 的 B 状态/切片/expected-fail 计数；把 ledger 中 `owner=alpha-2b-runtime` 的 30 条按 `design.md` 的 Expected-Fail Disposition 处理（有替代物才移除，其余显式重派 C/D/E，不删除、不新增豁免）；`rg "export const (CFG|PATHS)" runtime` 与 import 期 `mkdirSync|writeFileSync|existsSync` 检查为空。验证：`node scripts/checks/test-layers.mjs --check` 无 alpha-2b-runtime 条目；`npm run gate` 全绿且 `-- --list` 仍 32 行；公开计数保持 6/36/239/25/26/29/23/13/2.1.1。

## Workflow follow-up

- 每片完成后单独提交（提交信息带 `AI-Assisted: DeepSeek Harness (deepseek-flash)` trailer），并在 PR 模板的披露小节写明由哪个模型完成了哪些部分。
- 全部切片绿后运行 `openspec verify` 与 `npm run gate`，再执行 `openspec archive alpha-2b-runtime`；归档后确认 `openspec list` 为空并更新 `openspec/future/README.md`。
