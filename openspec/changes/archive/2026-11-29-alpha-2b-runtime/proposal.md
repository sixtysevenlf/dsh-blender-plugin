# Proposal

> Status: active. 依赖 `alpha-2a-foundation` 已归档且 `npm run gate` 绿；见 `docs/planning/refactor-roadmap.md`。

## Why

alpha-2a 已经给仓库一个 gate、一个构建 DAG 和 Blender 侧的新布局。Gateway 仍然没有可构造的组合根，也没有统一的契约层：

- `runtime/config.ts` 在 import 期计算 `CFG`，其中包含文件系统探测和写入（`probeWritable` 会 mkdir + 写探针）；`runtime/paths.ts` 在 import 期用 `existsSync` 解析 Python 包根并加载 `modules.json`；`runtime/core/engine/assemble.ts` 构造可变的 `E: Record<string, unknown>`，各子系统用 `Object.assign` 往上打补丁；`LEASE`、`http/config.ts` 的 `stats` 和 `session-gate.ts` 的 `REGISTRY` 是模块级单例。结果是测试无法注入假环境，同一进程不能安全创建两个 Gateway，构造顺序本身也是隐式行为。
- 同一个事实被复制到多处：只读/写策略分散在 `runtime/catalog/data.ts`、`runtime/http/lease.ts`、`src/tools/op/read-only.ts`、`src/tools/op/session-read.ts` 和 `runtime/vision/dispatch.ts`；HTTP 表面同时有 29 条 `CONTRACT_ROUTES`、23 个实际 `RouteDef` 和测试里的 21 条 `REQUIRED`；路由各自在 handler 里决定是否调用 `leaseGate`，新路由忘记调用就静默 fail-open；失败信封至少有 7 个生产者/翻译点，`normalizeAvailability` 仍用多级 `||` 链猜 stage。
- 现有生成器是好的起点，但只覆盖常量：3 个源（`config/gateway.json`、`config/routing.json`、`config/availability.json`）生成 5 个产物；HTTP 路由、错误码、op policy、catalog 计数和 tool surface 仍是手写镜像。`config/gateway.json` 不是“唯一生成契约”，但它确实是当前唯一在运行的跨语言契约生成器。

如果 alpha-2c/d/e 从这个状态开始，每个 change 都会再长出一张策略表、一个错误信封或一条路由路径。

## What Changes

- **一个组合根。** 新增 `runtime/app.ts` 的 `createApp(deps) -> { start, stop, context }`；构造期不做文件系统、网络、进程或子进程 I/O。`runtime/gateway.ts` 保留为唯一进程入口（`GATEWAY_PATH` 契约），只做顺序编排。把 `runtime/config.ts` 拆成 `runtime/config/{types,defaults,platform,load,probe}.ts`、`runtime/paths.ts` 拆成 `runtime/paths/{manifest,create}.ts`；删除模块级 `CFG`、`PATHS`、`CONFIG_WARNINGS` 和 import 期探测。`createGatewayApp` 由 `createApp` 取代。
- **实例拥有的状态。** sessions、leases、presence、settings 和 selections 各有实例 store；删除 `LEASE`、`stats`、`REGISTRY`、presence publisher 的模块级持有，以及 `setSessionRegistry` / `setPresencePublisher`。同一进程可以创建两个 App，互不共享租约、统计和注册表。
- **显式请求上下文。** 引入 `RequestContext`（caller、request id、route、已解析 body/query、`AbortSignal`、deadline），handler 只接收 context；删除 `currentCaller()` 的环境式读取。HTTP 中间件固定为 context → body → gate → metrics → handler → envelope。
- **一个声明层。** 新建 `contracts/source/`，把现有 `config/gateway.json`、`config/routing.json`、`config/availability.json` 移入 `protocol.json`、`dispatch.json`、`availability.json`，并新增 `routes.json`、`errors.json`、`op-policy.json`、`catalog.json`、`tools.json`。`contracts/derived/` 只放 `counts.json` 这类由源计算出的语言中立数据；代码生成物仍留在消费者旁边（`runtime/**/*.generated.ts`、`shared/protocol/*.generated.ts`、`*.generated.py`），不新建 `contracts/generated/ts` 这样的第四套 TypeScript 层。`scripts/gen.mjs` 是唯一生成入口，按固定顺序生成并用 source-sha256 + `--check` 拒绝手改。
- **一个 HTTP 表面。** 路由表由 `contracts/source/routes.json` 生成，包含 `method`、`paths[]`、`prefix`、`handler`、`gate`、`opPolicy`、`surface`。中间件统一执行 gate；handler 不再调用 `leaseGate`。未声明 gate 时生成失败；handler 名必须与实现映射一致，由契约测试双向校验；29 条契约路径与 23 条 `RouteDef` 由生成表派生，测试不再复制。
- **一份 op policy。** `contracts/source/op-policy.json` 保存只读、host-local、session-read 以及 `/job`、`/loop`、`/perf`、`/opt`、`/preset`、`/txn`、`/worker`、`/cmd` 的 gate 判定所需列表；`runtime`、`src/tools/op` 和 `runtime/vision/dispatch.ts` 消费同一份生成投影。
- **一个 Failure。** 新增 `contracts/source/errors.json`（code、stage、http、retryable、fix）和生成的 TypeScript 码表；`Failure` 为 `{ ok:false, code, stage, root_cause, fix, fallback, retryable, evidence }`，`code` 决定 stage/http/retryable 默认值。HTTP 中间件、gate、router 和 handler 失败都走同一构造器与序列化器；`normalizeAvailability` 收敛为只在隔离的 legacy ingress adapter 里使用的小函数。Python 侧的统一 Failure 构造器与码表由 alpha-2d 接入，B 只保证 TS/Python 对拍同一份 JSON 源。
- **settings 仍是同一个 schema。** `protocol.json#settings.schema` 继续生成 TS 与 Python 常量；B 不重写 addon 的 settings 语义，只增加 TS/Python 共享 corpus 测试，暴露并修复当前两侧 interpreter 的差异，确保“同一张表”真的可验证。
- **计数派生。** 工具数、family/op、路由/RouteDef、命令、协议版本和 addon 版本从 `contracts/source/*` 与 `command_registry.py` 计算成 `contracts/derived/counts.json`；`tests/fixtures/public-contract.json`、文档和运行时展示消费派生值，不再手抄。
- **Job/vision 兼容。** 保留当前 `surface=queue` 分支和四个 job owner；B 只把它们接到新 gate 与生成路由表上，并修复 `/job` 在 `leaseGate` 之前 return 的绕过。作业合并、vision 所有权和 display 归一化留给 alpha-2c。

## Dependencies

依赖 `alpha-2a-foundation`（gate、`shared/`、project references、Blender 布局）。A 已归档且 gate 绿后才能开始。alpha-2c/d/e 依赖本 change；不要与 B 并行修改 `contracts/source/errors.json` 或生成路由/错误投影。

## Capabilities

### New Capabilities

- `repo-contracts`：一个声明层，负责路由、错误码、op policy、catalog/tool 声明、现有 protocol/dispatch/availability 源，以及带 `--check` 的生成投影；跨语言事实只有一个 JSON 源。

### Modified Capabilities

- `repo-architecture`：组合根、纯配置/路径、实例状态、RequestContext 和生成计数取代模块级全局与手抄计数。
- `repo-gates`：build/lint/format 行接入 `scripts/gen.mjs`、生成物 diff、contracts 格式检查；B 的 expected-fail 条目在归档前清零，非 B 条目显式重派给 C/D/E。
- `blender/sessions`：session、lease、presence 是 App 实例拥有的 store；写授权由路由声明 + 中间件决定，不由每个 handler 自行调用。
- `blender/availability`：一个 Failure 构造器、一张 code/stage/http/retryable 表；legacy 字段只在 ingress adapter 兼容。
- `plan-op-dispatch`：dispatch 路由、op policy 和 host-local/session-read 判定来自声明层；缺失/重复/无 gate 的 op 路由让生成或 gate 失败。

## Impact

- **Code:** `runtime/app.ts`、`runtime/app-context.ts`、`runtime/config/*`、`runtime/paths/*`、`runtime/http/{router,middleware,route-handlers,routes.generated.ts}`、`contracts/`、`scripts/gen.mjs`、`scripts/checks/contracts.mjs`、`shared/protocol/*`；`runtime/core/engine/assemble.ts` 改签名接收 `RuntimeEnv`（可变 `E` 保留给 C）；`src/tools/op` 与 `src/host/http.ts` 消费生成 policy/route 常量。
- **Behavior:** 公开工具/op/路由/命令/protocol 计数与语义不变；HTTP 状态和 body 形状先 characterization 固定，再由统一 envelope 适配。修复 `/job` 的 queue surface 绕过 gate（安全修复，不是新 API）。
- **Tests:** 新增 `createApp` 进程内集成、两实例隔离、import 无 I/O、route/gate/envelope/counts 契约测试；把 route-matrix 从模块全局适配到 `createApp`；B-owned expected-fail 条目必须真实消除，非 B 条目重派 owner，不得用新增豁免掩盖。
- **Compatibility:** 内部 change；插件版本可保持 3.1.0-alpha.1（发布由 E 负责），addon 2.1.1 / protocol 13 不变。
- **Out of scope:** 作业四所有者合并、vision 进程/协议重写、Python 域拆分与 addon 分层、host supervisor/gateway-client 重写、web client 迁移、package files 白名单（分别属于 C/D/E）。
