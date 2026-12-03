# Proposal

## Why

3.1.0-alpha.1 已经证明六工具面、Gateway 拓扑和会话/作业/视觉能力可用，但内部结构仍是 3.0 的“按技术层切分 + 手抄事实 + 镜像门禁”。三条结构性习惯贯穿四个部署单元：

1. **同一事实没有单一所有者。** 只读/会话/写策略有 6 份手写名单（`runtime/catalog/data.ts:574-674` 的 98 条、`runtime/http/lease.ts:158-173`、`src/tools/op/read-only.ts` 等）；HTTP 表面 3 份；addon 命令参数 4 份；失败信封至少 5 个生产者；availability 在 host 与 runtime 各有一份 159 行差异的手抄实现；端口 `39877` 有 4 套解析算法和 3 处硬编码。
2. **没有组合根。** `runtime/config.ts` 在 import 时探测 Blender、创建目录并写探针文件（`:435-446`）；`runtime/paths.ts` 在 import 期 `existsSync` 约 40 个常量；`assemble.ts` 用一个可变 `E` 装配 12 个子系统；`LEASE`、`stats`、`REGISTRY`、`CALLER_CTX` 等模块级单例遍布 runtime 与 src；Gateway 内的作业有 4 个所有者、2 套 id。
3. **语言边界退化成字符串。** 137 行 Python 内核以字符串常量存在（`runtime/core/kernel/bootstrap.ts:12-137`），28 处 `addon.send('execute_code', ...)` 各自拼 Python 源码，结果靠 11 种 stdout 标记正则解析；`kernel/api.ts:95` 派发的 `_dsh_epoch_json` 只在 `paths.ts:444` 的另一段字符串里定义，实际为 NameError 后被吞成 `null`。模型工具面用 `ANY_SCHEMA` + `Record<string, unknown>` 丢掉出参契约，addon 的 `handler(**params)` 完全没有参数校验。

后果不是“代码丑”，而是**加一个能力平均要改 4–8 处，漏一处不报错只降级**。最刺眼的例子：`py/dsh_runtime/core/kit.py:133-135` 的 `K.api()` 因为 `dsh_*_api` 已全部退役而恒为 `None`，6 个消费点把“取不到共享内核”当成合法降级；`core/pipeline.py:145` 让 `pipe_run` 每一步都失败，`:205` 的自检却把它记成 `skip`，测试仍然全绿。计数测试反过来塑造设计：`runtime/catalog/data.ts:677-681` 的注释自认，为了不改动被契约测试钉死的 98 条名单，只好单独登记新策略。

3.0 和 alpha.1 的两次重构都按“技术层”移动文件，没有重新划清所有权；alpha.2 上一版（`alpha-2-contract-first-runtime` 原稿）方向正确，但把 ops 真源搬到一份手写 `ops.json`、整体退役唯一在跑的 `config/` 生成器、用 big-bang 切片同时改 5 个边界，落地会制造新的手抄层。本 change 因此重写为**按所有权切分、契约从代码导出、组合根唯一、门禁单入口**的重构，并保留原稿中正确的部分（顶层 `contracts/`、`@generated` + `--check`、RequestContext、store 接口、测试分层、版本策略）。

## What Changes

- **所有权目录结构。** 四个部署单元按“谁拥有状态/事实/调度/错误”重排：`src/`（host：supervisor → gateway-client → tools → surfaces）、`runtime/`（Gateway：`main.ts` + `app.ts` 组合根、http 中间件、services、capabilities、kernel、vision、platform）、`blender/python/dsh_blender_runtime/`（Blender 侧 Python：kernel / workflow / 五个业务域）、`blender/addon/dsh_blender_bridge/`（Blender addon：connection / session / dispatch / commands / state / ui / protocol）。`blender/` 按进程归组，`runtime/` 仍是 Gateway；`dsh_runtime` 包改名为 `dsh_blender_runtime`。`runtime/core/engine/assemble.ts` 的 `E`、import-time `CFG`、模块级 `LEASE/stats/REGISTRY` 被删除。
- **契约三分。** 新增顶层 `contracts/`（不参与运行时 import）：`source/` 是人工声明（protocol、routes、dispatch、catalog 描述、op 策略、errors、settings、python 域清单、budget、architecture），`derived/` 是从代码导出的清单（ops、commands、addresses、counts）；TS/Python 投影写入各消费单元的 `generated/`，文档投影写入 `docs/reference/`。生成物带 `@generated` 头，`npm run gen -- --check` 逐字节对拍；手抄名单被删除并由检查禁止复活。
- **ops 与 commands 的真源在代码里。** Python 每个可寻址模块只保留一种注册形态，生成器用 AST 导出 op 名、所在地址和参数名；addon 的命令声明是纯 Python 数据模块，生成 TS catalog 与 Py 校验器。`runtime/catalog/data.ts` 的 239 条、`config/contracts.json` 的 32 张 python 表、`config/routing.json`、`runtime/catalog/commands.ts` 都由派生数据取代；策略分类仍是一份显式声明，生成器负责“每个 op 恰好一条策略、每个策略指向真实 op”。
- **一个组合根、一个请求上下文、一个失败信封。** `runtime/app.ts` 的 `createApp(deps)` 显式构造 stores/adapters/services 并返回 `{start, stop, context}`；`main.ts` 只读 argv/env。配置是纯解析，探测只在启动时发生。session/job/presence/settings/selection/lease 各有唯一 store。所有 HTTP 路由声明 `gate: none|read|session-read|write|host-local`，由同一个中间件执行；失败只有一个 `Failure{code, stage, message, root_cause, fix, fallback, retryable, evidence}`，code 是闭集，stage/fix/retryable 从 code 派生，message/root_cause/evidence 由调用点给出，fallback 由 capability 从声明的降级种类中选择（无安全降级时明确 `unavailable`）。
- **作业与执行收口。** 4 个作业所有者、2 套 id、第 4 份 ledger 合并为 `services/jobs` 的单一 JobStore + 显式状态机 + 可等待 `cancel()` + 有界保留 + 事件日志；`/job` 的 `surface` 魔法字段删除，queue 与 headless 走同一套 status/collect/cancel；9 个进程启动点收口到 `ProcessSupervisor`（预检、超时、日志环、杀树、ENOENT/EACCES 分类）；vision 的 pending 队列有界，stdin 写遵守 drain。
- **Python 只有一个调用形态。** kernel 可正常 import（无 placeholder、无 `K.dsh_kit`、无扫描 `sys.modules` 的 _session 反向查找），`K.api` 是唯一地址解析器且绝不再返回 `None`；每模块导出 `API`，kernel 只有一个 dispatch；所有模块返回同一个 `Result`/error 形状；`_impl` 包并入公开包，删除 15 个 facade 与 98 处 `import *`；`core` 拆为 `kernel`（无 bpy 的基础设施）与 `workflow`（txn/gate/audit/contract/plan/presets/pipeline/evalharness），`motion`→`animation`、`sweep`→`geometry`、`perf`→`render`；manifest digest 覆盖实现文件而不是只覆盖入口文件。
- **Addon 分层与有界执行。** `server.py` 的 6 个职责拆为 `connection`（socket/framing/backoff，无 bpy）、`session`（有界队列、settings store、主线程 dispatcher）、`dispatch`（命令查找 + 生成式参数校验 + 信封）、`commands`（显式 ctx 的纯函数族）、`state`、`ui`；settings 只有一个带锁的 store；presence 成为独立消息而不是 screenshot 的参数；命令参数按声明校验；addon 失败使用与 Gateway 相同的 Failure 字段，host 不再用中文文案正则识别 `AI_PAUSED`。
- **Host 边界。** `src/host` 与 `runtime` 之间的 11 处 `ensureBackend`、3 套 HTTP 原语、6 套错误解析合并为唯一的 `supervisor` + 生成协议类型的 `gateway-client`；`src/tools` 只做 schema 校验、调用 client、映射输出/失败；六个工具的参数与输出是显式 schema，禁止 `ANY_SCHEMA` 与自由 `Record<string, unknown>`；`src/client/index.js`（3,578 行手写浏览器 bundle）迁到 `src/surfaces/web/` TypeScript，用 esbuild 产出平台要求的单文件 loader bundle；DNN 从前端/宿主/runtime 三层散落收进 `features/dnn`。
- **构建、包与门禁。** 新增 `shared/protocol` 与 `shared/platform` 两个内部库，消除 `src` 对 `lib/runtime` 源码级依赖；TypeScript 用 project references 建立 `shared → runtime / src` 的 DAG，`lib/` 只作产物，测试不再 import `lib/`；`package.json` 的 `files` 改为白名单（`lib`、`blender/python`、`blender/addon/dsh_blender_bridge.zip`、vendor、skills、根文档），tests/docs/TS 源码不进包；唯一门禁 `npm run gate`，CI 只调用它，测试四层（unit/contract/integration/e2e）由配置强制边界，e2e 统一退出码（0 pass / 1 fail / 3 blocked，blocked 不算 pass），覆盖率基准改为 merge-base。
- **版本与兼容。** 插件 `3.1.0-alpha.1 → 3.1.0-alpha.2`；addon `2.1.0 → 2.1.1`（内部重构 + Python 包改名），protocol 仍 `13`。公开契约冻结：6 工具 / 36 family / 239 op / 25 registered（26 wire）命令 / 29 契约路由 / protocol 13。**BREAKING（插件内部 + addon 安装面）**：Python 包名 `dsh_runtime` → `dsh_blender_runtime`，目录迁到 `blender/python`；旧 addon 2.1.0 因此无法 import 新包，alpha.2 只支持 2.1.1，必须重装 extension（不提供 dual-stack/shim）；TypeScript 模块路径与返回形状、Python 模块地址命名空间（`core.*` 拆为 `kernel.*` / `workflow.*`）、生成物路径、addon 内部模块布局也变化。`MIGRATIONS.md` 记录，alpha 线内接受。

## Capabilities

### New Capabilities

- `repo-contracts`: 跨语言事实的唯一声明点与三层契约（source/derived/generated）、代码导出、生成物漂移检查、计数与文档投影。
- `repo-architecture`: 每个进程一个组合根、import 无副作用、状态由实例拥有、源码不依赖构建产物、层边界只声明一次、语言边界传类型化消息。
- `repo-gates`: 唯一 `gate` 入口、CI 只调它、测试四层边界、e2e 退出码、覆盖率基准、包与安装冒烟。
- `repo-packaging`: npm 包内容白名单、安装后自足、生成物随包、typed `./client` 出口。
- `blender/addon-bridge`: addon 的 connection/session/dispatch/commands 分层、有界命令队列与背压、settings 单一 store、参数校验、统一失败信封、presence 独立消息。

### Modified Capabilities

- `blender/availability`: 失败信封新增闭集 `code`，`stage`/`fix`/`fallback` 由 code 派生，未知 code 不可构造，host/runtime/addon/Python 共用一份声明。
- `blender/tool-surface`: 六工具与命令计数不变，但工具参数/输出必须是显式 schema 并在边界校验，禁止 `ANY_SCHEMA` 与自由对象兜底。
- `blender/python-modules`: manifest digest 覆盖模块实现文件（不只入口文件）；`K.api` 成为唯一地址解析器且不返回 None；地址命名空间随 `kernel`/`workflow` 拆分更新。
- `blender/sessions`: 所有可变更请求经过同一个声明式 gate；不允许路由因漏写而 fail-open；queue 分支按 read/write 策略，`/host/*` 按 loopback/Origin 的 host-local 策略。
- `blender/animation-analysis`: animation 家族的 host-family 判定引用从 `config/contracts.json` 更新为 `contracts/source/op-policy.json`。
- `blender/addon-extension`: manifest 与 addon 版本更新到 2.1.1、protocol 保持 13；2.1.0 因 Python 包改名不再兼容，Host 拒绝并提示重装 2.1.1，不提供 dual-stack。
- `blender/vision`: 视觉请求的排队与 worker 输入有界，溢出返回可重试的结构化错误，关闭时排空/取消在途请求。

`blender/job-queue` 与 `blender/gateway` 不新增 delta：它们的现有 requirement 已覆盖目标行为（单一 job id、显式状态机、容量、失败信封；唯一 server、握手身份、协议拒绝），本 change 只把实现改为符合它们。
- `plan-op-dispatch`: catalog/op 解析、只读/会话/写策略、dispatch 路由与 parity 检查同源到 `contracts/`；修正 `dsh_qc_api` 与 protocol 12 等已失效引用。

## Impact

- **代码**：新增 `contracts/`、`scripts/{gen.mjs,gate.mjs,checks/}`、`shared/{protocol,platform}`、`runtime/{main.ts,app.ts,config/,http/,services/,capabilities/,kernel/,platform/}`、`src/{supervisor.ts,gateway-client/,surfaces/}`、`blender/python/dsh_blender_runtime/{kernel,workflow}`；将 `py/dsh_runtime` 迁到 `blender/python/dsh_blender_runtime`、将 `extension` 迁到 `blender/addon`；删除 `runtime/core/engine/assemble.ts`、`runtime/http/lease.ts` 单例、`runtime/config.ts` import-time 逻辑、`src/host/{http,backend}` 的重复实现、`src/client/index.js`、`blender/python/dsh_blender_runtime/_kit.py`、`_session.py`、`_paths_live.py`、`blender/addon/.../settings_channel.py` 等 6 个重复层；重写 catalog/dispatcher/routes/addon 命令表/工具 schema。
- **API/协议**：模型工具名与语义、36 family/239 op、25+26 addon 命令、29 路由、protocol 13 均不变；addon 仅 patch 到 2.1.1，但 Python 包名 `dsh_runtime` → `dsh_blender_runtime`，旧 2.1.0 addon 需换新 extension；内部 TypeScript/Python 接口与 Python 地址 **BREAKING**；`MIGRATIONS.md` 与 `docs/reference/`（生成）同步。
- **依赖/构建**：新增一个 devDependency `esbuild`（web bundle；本机 npm 网络可达，cache 需指向 workspace），不新增运行时依赖、不引入 npm workspaces、不拆多包。
- **测试/CI**：新增契约 golden、生成漂移检查、单个 `gate`、in-process App 夹具、fake-bpy addon 测试、包安装冒烟；删除约 150 条读源码/镜像门禁的测试；CI 的 PR 与 release 只调用 `npm run gate`，e2e 用同一张 gate 表单独 job。
- **文档**：`docs/architecture.md` 重写为所有权指南，新增 `docs/adr/`，`docs/reference/` 由生成器产出；README/中文 README/AGENTS/llms/MIGRATIONS/CHANGELOG 的路径与计数同步。
- **非目标**：不做 4.0；不新增用户能力；不改六工具语义、Gateway 单端点/反向连接、session/queue/vision 的产品语义；不重写 transport/vision 算法；不引入 DI 容器或微服务。
