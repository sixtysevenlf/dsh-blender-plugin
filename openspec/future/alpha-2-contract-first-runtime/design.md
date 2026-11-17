# Design

## Context

本设计承接 proposal 的动机，只记录塑造方案的事实与约束。当前状态可概括为四个部署单元、两条语言边界、三个前端：

| 单元 | 规模（源码） | 当前形态 |
|---|---|---|
| `src/`（DSH host） | 84 个 TS 文件 / 11,300 行 + `src/client/index.js` 3,578 行 | 工具面、TUI、浏览器 bundle、DSH 接缝、DNN 四类代码叠在一起；11 处 `ensureBackend`、3 套 HTTP 原语、6 套错误解析 |
| `runtime/`（Gateway） | 207 文件 / 36,410 TS | `assemble.ts` 的可变 `E` 装配 12 个子系统；`config.ts`（855 行）import 时探测并在 `:435-446` 创建目录写探针；`paths.ts` import 时 `existsSync` 约 40 个常量；作业有 4 个所有者、2 套 id、第 4 份 ledger；vision 6.9k 行自带 installer/监督器/协议 |
| `py/dsh_runtime/` | 188 文件 / 48,841 行 | `core` 是堆放区（sweep/perf/evalharness/runner）；25 个手写 `*_dispatch`；`_j` 739 次、357 种成功形状、12 处裸 `{"error"}`；15 个 facade + 98 处 `import *`；`_impl` 32,837 行不被 manifest digest 覆盖；`core/kit.py:133-135` 的 `api()` 恒 `None` |
| `extension/` | 77 文件 / 10,113 行 | `server.py` 566 行同时管 socket、队列、settings、命令、主线程调度；3 线程共享 `self` 零锁；settings 三份真源；命令参数 4 份；presence 是 screenshot 的参数 |

约束：

- 公开契约必须冻结：6 工具 / 36 family / 239 op / 25 registered（26 wire）命令 / 29 契约路由 / protocol 13。插件 alpha 线允许内部 breaking。alpha.2 是 coordinated release：Python 包从 `dsh_runtime` 改名 `dsh_blender_runtime`，旧 addon 2.1.0 无法 import 新包，因此 Host 只接受 2.1.1 并要求重装 extension；不提供 dual-stack/shim。
- Windows 与 WSL 都是现实部署形态（约 250 处平台分支），路径映射与进程树终止必须继续工作。
- npm 依赖只允许 `dsh host` 与 `blender` 两个外部前提；本机 npm registry 可达但默认 cache 目录在沙箱外（实现时把 `npm_config_cache` 指到 workspace），CI 可 `npm ci`。
- 现有约 2,015 个测试是唯一安全网；其中约 150 条读源码/镜像门禁的测试必须在生成物到位后删除，不能先删。
- 仓库规则：一次只移动一个边界、同一切片删旧文件、公开行为中性、`docs/` 与两种语言同步。

## Goals / Non-Goals

**Goals**

1. 目录即所有权：新增一个 op/命令/路由，只改“一个 handler + 一个声明”，其余由生成器与门禁传播。
2. 每个进程一个组合根；任何模块 import 不产生 I/O；状态由实例拥有，可由测试构造两个互不影响的 App。
3. 跨语言边界只传类型化消息：host↔gateway 用生成 client，gateway↔addon 用 protocol 13 的消息，gateway↔python 用一个 invoke + 一个 `Result`。
4. 同一事实只有一个所有者：代码拥有“存在与分派”，声明拥有“分类与文案”，其余是生成物。
5. 失败是一等公民：一个 `Failure`，code 闭集，stage/fix/fallback 派生，四层都能构造与透传。
6. 状态有容量、超时、取消与终态：作业、vision、addon、transport 都有边界。
7. 门禁是唯一“绿”：`npm run gate` 本地可跑，CI 只调它；测试测行为，不读源码文本。
8. 公开契约不变：6/36/239/25(26)/29/protocol 13；addon 升级到 2.1.1；Python 包改名为 `dsh_blender_runtime`，旧 addon 2.1.0 不再兼容，必须重装（见 D13/D15）。

**Non-Goals**

- 不做 4.0，不新增用户能力，不改六工具语义、Gateway 单端点/反向连接、session/queue/vision 的产品语义。
- 不重写 WebSocket transport、vision 算法、Blender 侧命令语义。
- 不引入 npm workspaces、不拆多个 npm 包、不按域拆 Python 发行包、不引入 DI 容器。
- 不做 i18n 错误码、不追求“消除跨语言必须存在的生成物副本”。
- 不做纯 cosmetics 的 `runtime/` → `gateway/` 目录改名；`main.ts`/`app.ts` 已让角色自明，改名只会扩大 diff。

## Target Architecture

四个部署单元 + 四条契约缝。依赖方向单向：

```
+----------------------------- host process (DSH plugin) -----------------------------+
| src/  index.ts -> plugin.ts -> supervisor.ts -> gateway-client/ -> tools/ -> surfaces/ |
|       features/dnn/      host/ (settings, skill, rpc, exec-context)                    |
+----------------------------------------+-----------------------------------------------+
                                         | S2: HTTP / JSON Result envelope
                                         |     routed by contracts/source/routes.json
+----------------------------------------v-----------------------------------------------+
| runtime/ (Gateway)  main.ts -> app.ts (createApp)                                      |
|   http/ (server, router, middleware: context -> gate -> envelope -> metrics, routes/)  |
|   services/ (sessions, jobs, plans, editor, presence, settings)                        |
|   capabilities/ (python invoker, addon gateway, vision, display)                       |
|   kernel/ (context, result, failure, logger, clock)   generated/ (routes, policy, catalog) |
|   platform/ (win-helper, xvfb, ports)                                                  |
+------------------+-------------------------------------+-------------------------------+
                   | S3: WS protocol 13                  | S4: one invoke, one Result
                   v                                     v
+----------------------------------+   +-------------------------------------------------+
| Blender addon                    |   | blender/python/dsh_blender_runtime/             |
| blender/addon/dsh_blender_bridge/|   |   kernel/   (kit, dispatch, result, facts, paths) |
|   connection/ -> session/ ->     |   |   workflow/ (txn, gate, audit, contract, plan,    |
|   dispatch/ -> commands/         |   |              presets, pipeline, evalharness)      |
|   state/ + ui/                   |   |   geometry/ assembly/ render/ export/ animation/  |
+----------------------------------+   +-------------------------------------------------+
```

- **S1 模型 ↔ host**：`contracts/derived/ops.json` / `commands.json` + 工具 schema（`src/tools/*/schema.ts`）。模型看到的 action/op 枚举、参数约束、输出 schema、错误渲染都在这里。
- **S2 host ↔ gateway**：`contracts/source/routes.json` + `protocol.json` → `shared/protocol/generated/` 与 host client 方法。每条路由声明 `gate: none|read|session-read|write|host-local`，由 Gateway 中间件统一执行。
- **S3 gateway ↔ addon**：`protocol.json` + `settings.json` + addon 命令声明 → 生成 TS 类型、Python 常量与校验器。消息带 `id`，请求/响应同构，错误用 `Failure`。
- **S4 gateway ↔ python**：Python 模块暴露 `API`；一个 AST/注册器生成 `contracts/derived/ops.json` 与 `addresses.json`；runtime 只有一个 `PythonInvoker`，发送固定前缀 + JSON 调用，解析一行业务 JSON，不再有第二份 op 名单。

### Target file tree

```
contracts/
  source/                  # 人工声明（数据，不含逻辑）
    protocol.json          # 版本 13、消息目录、handshake/settings 字段与上限
    routes.json            # 29 条 HTTP 路由：method/path/handler/gate
    dispatch.json          # op 前缀 -> capability/address（替换 config/routing.json）
    catalog.json           # 36 family 与 op 的说明/示例（只放文案，不放存在性）
    op-policy.json         # read_only / session_read / write_scope / host_side（安全分类）
    errors.json            # stage/code 闭集、HTTP 状态映射、retryable、fix 模板
    settings.json          # session settings 键、类型、默认值、校验表
    python.json            # 7 个 domain、nonAddresses、包根规则
    budget.json            # 队列/待处理/超时/保留上限（唯一数字源）
    architecture.json      # 层与允许边（eslint 与 Python 边界检查共同读取）
  derived/                 # 从代码导出并提交
    ops.json               # ops + 参数 + 地址 + handler（Python AST 导出）
    commands.json          # 25+ping 命令、参数、gate、pause_safe、network（addon 声明导出）
    addresses.json         # 地址表（目录遍历 + python.json）
    counts.json            # 6/36/239/25/29/13/2.1.1（计算得出）
scripts/
  gen.mjs                  # 唯一生成入口（--check 逐字节对拍）
  gen/{python-registry,commands,routes,errors,settings,docs}.mjs
  gate.mjs                 # 唯一门禁入口（表驱动）
  checks/{contracts,architecture,boundaries,test-layers,coverage,package}.mjs
shared/
  protocol/                # 生成 wire 类型/常量 + 手写 NDJSON 分帧、Failure 构造
  platform/                # 手写：HTTP 探测、进程树、端口、Win/WSL 路径、文件锁、home
src/
  index.ts  plugin.ts  supervisor.ts
  generated/               # 工具 action 枚举、协议类型 re-export
  gateway-client/          # 唯一 HTTP 客户端（请求、流、解码、lease 头）
  tools/                   # 6 个工具：schema.ts / execute.ts / present.ts
  surfaces/                # cards.ts、tui/、web/（TS 源，esbuild 出单文件 bundle）
  features/dnn/            # DNN 状态/探测/下载/设置卡
  host/                    # DSH 接缝：settings、skill、rpc、exec-context
runtime/
  main.ts                  # 只读 argv/env，调用 createApp().start()
  app.ts                   # createApp(deps) 纯构造；返回 { start, stop, context }
  config/                  # load.ts（纯解析）、schema.ts、probe.ts（仅 main 调用）
  generated/               # routes、policy、catalog、settings、errors
  http/
    server.ts  router.ts
    middleware/{context,gate,envelope,metrics}.ts
    routes/                # 按 surface 分文件，route 元数据来自 generated
  services/
    sessions/{store,policy,presence}.ts
    jobs/{model,store,queue,cache,executors/{render,headless}.ts}
    plans/{dispatch,handlers/*}.ts
    editor/{py,act,frame,view,commands}.ts
    presence/store.ts  settings/store.ts
  capabilities/
    python/{invoker,stdout,registry}.ts
    addon/{gateway,handshake,client,settings}.ts
    vision/{service,worker,pass/*,dnn/*}.ts
    display/{provider,win,xvfb}.ts
  kernel/{context,result,failure,logger,clock}.ts
  platform/{win-helper,xvfb,ports}.ts
blender/
  python/
    dsh_blender_runtime/
      kernel/              # kit.py dispatch.py result.py errors.py paths.py env.py
                           # facts.py engine.py runner.py worker.py offline_bootstrap.py
      workflow/            # txn.py gate/ audit/ contract/ plan.py presets.py pipeline.py
                           # evalharness.py
      geometry/ assembly/ render/ export/ animation/   # 公开包拥有实现（无 _impl / facade / import *）
      generated/           # 协议常量、错误码、settings 校验器、命令表
  addon/
    dsh_blender_bridge/
      __init__.py          # 只做注册与组装
      connection/          # socket/framing/backoff；无 bpy
      session/             # 有界队列、settings store、主线程 dispatcher
      dispatch/            # 命令查找、参数校验、信封
      commands/            # 每族一个模块，显式 ctx
      state/               # scene/pause/presence 状态
      ui/                  # panels/operators
      protocol/            # 手写协议常量 + 纯 Python 命令声明（commands.py）
      generated/           # 从 contracts 生成的 protocol/settings 校验器
tests/
  unit/{js,py}/            # 只 import 模块，禁源码文本、禁 build 产物
  contract/                # 只消费 generated/public exports
  integration/{js,py}/     # in-process App 或显式 spawn
  e2e/{js,py,blender}/     # 真实 Blender；退出码 0/1/3
  fixtures/
docs/
  architecture.md  adr/  guides/  reference/（生成）
```

### Ownership table

| 事实 / 状态 | 所有者 | 消费者 | 形态 |
|---|---|---|---|
| protocol 版本、消息目录、上限 | `contracts/source/protocol.json` | shared、runtime addon client、extension、docs | 生成 TS/Py |
| 29 条 HTTP 路由与 gate | `contracts/source/routes.json` | runtime router、host client、契约测试 | 生成 TS + 测试 |
| op 存在性、地址、参数名 | Python 模块的 `API`（代码） | `contracts/derived/ops.json`、catalog、parity | AST 导出 |
| op 安全分类 | `contracts/source/op-policy.json` | 生成 policy、gate、lease | 生成 TS |
| op 文案/示例/工具文档 | `contracts/source/catalog.json` | 生成的 catalog 与 reference | 生成 TS/MD |
| addon 命令与参数 | `blender/addon/.../protocol/commands.py` | `derived/commands.json`、catalog、host | 生成 TS |
| 失败 stage/code/HTTP 映射 | `contracts/source/errors.json` | TS/Py 构造器、addon、docs | 生成 TS/Py |
| session settings 键与校验 | `contracts/source/settings.json` | 生成 Py 校验器、TS 常量 | 生成 TS/Py |
| 队列/超时/保留上限 | `contracts/source/budget.json` | runtime、addon、tests | 生成常量 |
| 计数 | 上面各表的函数 | 文档、fixture、release notes | 计算生成 |
| session/job/presence/settings/selection 状态 | `runtime/services/*/store.ts` | services、http、tests | 实例 |
| 请求身份（caller/session/lease/deadline/signal） | `RequestContext` | 所有 handler | 实例 |
| Gateway 子进程与健康 | `src/supervisor.ts` | tools、lifecycle | 实例 |
| addon 连接、命令队列、settings | `blender/addon/.../session/` | dispatch、commands、ui | 实例 |
| bpy 场景 | Blender 主线程 | addon commands、Python 模块 | 线程约束 |

## Decisions

### D1 按所有权切分，而不是按技术层

目录回答“谁拥有什么”：host 拥有 DSH 接缝与会话入口，Gateway 拥有调度与状态，Python 拥有几何/渲染算法，addon 拥有 bpy 主线程。任何跨目录调用都必须经过一条缝（S1–S4），并在 `architecture.json` 声明。

替代方案：继续按 `core/domain/adapters` 分层（alpha.2 原稿）。否决原因：它仍让 `core` 同时拥有调度、配置、错误与 transport，和 3.0 的 `runtime/core/*` 是同一形状，只是换了名字。

### D2 `contracts/` 三分：source 声明、derived 导出、generated 投影

- `source/` 是人工维护的**数据**：分类、文案、路由、错误码、上限、允许边。它不描述“op 是否存在”。`dispatch.json` 只声明前缀/路由到 capability 地址的分类；生成器要求每个派生 op 恰好命中一条路由，且每条路由指向的地址存在。
- `derived/` 是代码拥有的事实的**导出**：Python 的 op/地址、addon 的命令、计数。由生成器重写，不允许手改。
- 生成物写入每个消费单元自己的 `generated/`（如 `runtime/generated/`、`blender/python/dsh_blender_runtime/generated/`、`blender/addon/.../generated/`），这样发布包不需要带 `contracts/`；`docs/reference/` 是文档投影。

两个方向的规则：JSON 声明 → TS/Py 常量与校验器；代码事实 → JSON → 文档/测试夹具。禁止反向手抄，也禁止“声明里再写一遍存在性”。

替代方案 A：alpha.2 原稿把所有东西写进 `contracts/ops.json`（239 行手写）。否决：这把手抄从 6 处搬到 1 处，新增 op 仍然要改两处（handler + ops.json），且存在性会漂移。方案 B：直接从 `runtime/catalog/data.ts` 生成。否决：真源在错误语言里，Python 新增 op 仍要改 TS。

### D3 一个组合根，构造与运行分离

`runtime/app.ts` 导出 `createApp(deps: AppDeps): App`，纯构造：只建对象、不启动定时器、不探测、不写文件。`runtime/main.ts` 是唯一读 `process.argv/env`、执行探测、调用 `app.start()` 的地方。`AppDeps` 显式列出 clock、logger、config、stores、capabilities；测试传入 fake。

`runtime/config/` 分为纯解析（`load.ts`）、schema（`schema.ts`）、探测（`probe.ts`）；`probe.ts` 只允许被 `main.ts` 调用。任何模块都不得 import 时读 env、建目录、probe 端口或启动子进程。

替代方案：保留 `assemble.ts` 的 `E` 并补类型。否决：`E` 的问题是“谁都可以在装配后打补丁”，类型化只是把错误推迟到运行时；需要的是禁止第二阶段装配。

### D4 RequestContext + 声明式 gate + 一个 Failure

HTTP 中间件固定顺序：`context`（解析 caller/session/lease/deadline/signal）→ `envelope`（统一 Result）→ `gate`（按路由声明的 `none|read|session-read|write|host-local` 执行）→ `handler` → `metrics`。handler 只接收 `ctx`，不读全局。gate 不写在 handler 里，因此漏写不会 fail-open：生成器要求每条路由恰好一个 gate。`host-local` 只用于浏览器/宿主表面（`/host/*`），校验 loopback 与允许的 Origin，不使用 agent 身份；其余可变更路由使用 read/session-read/write。

`Failure = { code, stage, message, root_cause, fix, fallback, retryable, evidence }`。`code` 是 `errors.json` 的闭集；`stage`、HTTP 状态、`fix` 模板、`retryable` 从 code 派生；`message`、`root_cause`、`evidence` 由调用点给出（没有可附证据时 `evidence={}`，不得省略）；`fallback` 由 capability 从声明的降级种类中选择（`unavailable` 表示无安全降级），因此同一 code 的派生字段跨层一致，fallback 只在同一 capability 内一致。Python、addon、runtime、host 共用同一份 code 表；host 不再用中文正则识别暂停或传输错误。

替代方案：保留每路由手写 `leaseGate` 与 `normalizeAvailability` 的 15 级 `||` 兼容链。否决：新增一条路由就会漏门，失败分类靠文案。

### D5 作业只有一个所有者

`services/jobs`：`JobModel`（状态机：`queued → assigned → running → completed|failed|canceled`，转移表 exhaustive）、`JobStore`（单写者、原子快照 + 事件日志、有界保留）、`JobQueue`（容量、优先级、owner quota、FIFO）、`executors`（render/headless 共用 `ProcessSupervisor`）。`cancel()` 返回可等待的终态；一旦进入 `canceled`，promote/finish 的后续写入必须被拒绝。job id 全链路唯一，不再有 “Blender 侧 ledger id”。

`ProcessSupervisor` 是唯一 spawn 入口：预检 exe、超时、日志环、进程树终止（Windows `taskkill /T /F`，POSIX 负 pid）、`ENOENT/EACCES` 分类。launch、worker、vision、queue、headless 都复用它。

替代方案：把 queue 与 headless 合成一个 Map 但不做状态机。否决：cancel/promote 竞态和重启恢复都需要显式转移表。

### D6 Python：kernel / workflow / domains，一种调用形态

`blender/python/dsh_blender_runtime/kernel/` 不 import bpy（或只做延迟 import），拥有：`K`、地址解析、唯一 `dispatch(addr, op, args)`、`Result`/`Failure`、路径/环境/facts、引擎与 runner。`workflow/` 拥有跨域工作流（txn/gate/audit/contract/plan/presets/pipeline/evalharness）。五个业务域（geometry/assembly/render/export/animation）只依赖 kernel + workflow 的显式接口。

- 地址：`K.api("<domain>.<module>")` 是唯一解析器；未知地址抛出带地址与候选的结构化错误，绝不返回 `None`。`python.json` 只声明 7 个 domain（kernel、workflow 与五个业务域）、nonAddresses 与包根规则；`addresses.json` 由目录遍历生成。
- 注册：每个可寻址模块只有一种形态 `API = api({...})`（字面 dict，值必须是本模块函数）；生成器用 AST 读取 op 名与函数签名，不 import bpy。`_impl` 并入公开包，删除 facade 与 `import *`。
- 结果：所有 op 返回 `{ok:true, ...}` 或 `{ok:false, error:{code,stage,message,fix,retryable,evidence,fallback}}`；`_j` 和模块自带的序列化器删除；参数类型错误统一为 `invalid_params`。
- 会话事实：addon 在应用 settings 后调用 `kernel.facts.apply(...)`，kernel 与路径模块读同一个 fact 对象；删除 `_session.py` 的 `sys.modules` 扫描与 `_paths_live.py` 的反向注入。
- 版本：manifest digest 覆盖模块包内所有 `.py`（不含 `__pycache__`），实现文件变化即可被发现。

地址迁移（一次性，op 名不变）：`core.txn|gate|audit|contract|plan|presets|pipeline|evalharness → workflow.*`；`core.motion → animation.motion`；`core.sweep → geometry.sweep`；`core.perf → render.perf`；`core.kit|worker|offline_bootstrap|engine|runner → kernel.*`；`core` domain 删除。路由、catalog、preload、文档由生成器统一改写。

替代方案：保留 `core` 与 `_impl`，只修 dispatch。否决：`core` 是所有权的反面；`_impl` 让“公开面”与“实现面”分叉，是 32,837 行不进入 digest 的根因。

### D7 Addon：connection → session → dispatch → commands

- `connection/`：WebSocket 客户端、分帧、退避、发送互斥；不 import bpy；连接状态机 `disconnected/connecting/handshaking/ready/stopped`。
- `session/`：有界命令队列（`maxsize` 来自 budget）、settings store（单锁、快照、epoch/revision）、主线程 dispatcher（`bpy.app.timers` 唯一入口）。所有 bpy 访问只发生在主线程。
- `dispatch/`：命令查找、参数校验（从命令声明生成）、`Failure` 信封、pause/gate 判定。
- `commands/`：每族一个模块，签名为 `handler(ctx, **params)`，不互相调用私有方法；共享逻辑进 `state/` 或 kernel API。
- `state/`：scene/pause/presence 状态；`ui/` 只读 session 模型。
- 协议：保持 13。请求/响应新增可选 `error: Failure` 字段；2.1.0 addon 因 Python 包改名在握手阶段被拒绝，legacy `{status:'error', message}` 映射仅作防御性保留，不作为兼容承诺。presence 变成独立消息 `presence_update`，不再复用 `get_viewport_screenshot` 的参数；gateway 只在 addon 的 `capabilities.presence_update` 为真时发送 `presence_update`。

替代方案：保留 mixin + server 大类，只抽 settings。否决：三个线程共享 `self`、单例四所有者、命令跨 mixin 私有调用是结构问题，不是文件大小问题。

### D8 Host：supervisor + gateway-client + typed tools + surfaces

- `src/supervisor.ts`：Gateway 子进程的唯一起停者（spawn、health、ownership/GATEWAY_IN_USE、重连、退出清理）。删除 11 处 `ensureBackend` 与模块级 `paused/lastBackendFailure`。
- `src/gateway-client/`：唯一 HTTP 客户端，负责单请求、NDJSON 流、lease holder 头、`Result` 解码、超时/中止。删除 3 套 HTTP 原语与 6 套错误解析；`src/host/http.ts`、`src/host/backend/*` 删除。
- `src/tools/<name>/{schema,execute,present}.ts`：`schema` 是显式参数/输出 schema（从 `ops.json`/`commands.json` 生成枚举与描述）；`execute` 只做校验、client 调用、失败映射；`present` 只做模型可见渲染（成功 shape 与 `Failure` 卡片）。
- `src/surfaces/web/`：`src/client/index.js` 的 TS 化，按 panel/endpoint 拆模块，esbuild 产出单文件 loader bundle（平台约束）；`tui/` 与 `web/` 共享 `surfaces/core` 的文本与状态选择，不再各写一套。
- `features/dnn/`：DNN 的配置、探测、下载、UI 状态一处拥有；删除 `client`、`host`、`runtime/vision` 三处同值状态与 3 份下载/探测实现。

替代方案：保留 `src/host/http.ts` 作为薄封装。否决：它已经是 3 套原语之一，继续保留会让“唯一客户端”名不副实。

### D9 构建：shared → runtime / src，lib 只是产物

新增 `shared/protocol` 与 `shared/platform` 两个内部库（不发布为独立 npm 包）。`probeHttp/waitHttp/decideStart/winKillPids/winSamePortHolders/detectFileAlias/serverPidsFromProcRows` 从 `runtime/backend_probe.ts`、`runtime/win_proc.ts`、`runtime/file_guard.ts`、`runtime/ports.ts` 移入 `shared/platform`，`src/host/runtime-bridge.ts` 删除。

TypeScript 用 project references：`shared`、`runtime`、`src` 三个 composite 项目；`tsc -b` 决定顺序；`lib/` 只由 build 写入；测试通过 vitest 的 TS 解析直接 import 源码；**禁止源码 import `lib/`**。`scripts/build.mjs` 不再手写 “runtime→host→client” 顺序说明。

替代方案：保留 `runtime-bridge.ts` 与构建顺序注释。否决：源码依赖构建产物会让 typecheck、测试、发布三者互相污染，是当前最硬的架构缺陷。

### D10 测试四层与唯一 gate

| 层 | 位置 | 规则 | 允许 |
|---|---|---|---|
| unit | `tests/unit/{js,py}` | 只 import 模块；禁直接文件系统/`lib/`/spawn 门禁脚本，fixture 由 harness 提供 | fake、fixtures |
| contract | `tests/contract` | 只消费 `generated/` 或公开导出；禁止复制声明 | 生成物、公开 API |
| integration | `tests/integration` | in-process `createApp` + fake adatpers，或显式 spawn 构建产物 | 真实 HTTP/WS |
| e2e | `tests/e2e` | 真实 Blender/addon；退出码 0 pass / 1 fail / 3 blocked；blocked 不算 pass | Blender |

`scripts/gate.mjs` 用一张表声明步骤（名称、命令、层、是否 CI、`runsOn`、`network`、超时），`npm run gate` 跑离线子集，`npm run gate -- --only=contract` 跑子集；CI 的 PR 只调用 `npm run gate`，平台或需要 Blender 的步骤用同一张表的行与 `--only` 在对应 job 运行。删除 `check:finalization`、lint 中夹带的 7 条 check、重复的 `check:structure`、测试里 spawn `check-*` 的镜像。

替代方案：继续用 `pr.yml` 作为事实上的 gate。否决：本地无法复现、步骤顺序靠 YAML、测试反过来复制 YAML。

### D11 声明不参与运行时，文档是投影

任何 `runtime/`、`src/`、`blender/` 代码不得 import 或读取 `contracts/`；发布包只含 `generated/` 产物。`docs/reference/` 与计数片段由生成器写入；README/AGENTS/llms 用生成片段或占位符。生成的 eslint 边界数据是一个 `.js/.json` 数据文件，eslint 配置 import 它；Python 边界用 `checks/boundaries.mjs` 的 AST 扫描读取同一文件。**不生成 eslint 配置本身，也不生成 pyproject**，避免工具升级时生成器与真实配置打架。

替代方案：生成 `eslint.config.mjs` 与 `pyproject.toml`。否决：生成完整配置文件会把工具版本锁定进生成器，升级成本更高。

### D12 迁移一次一个边界，先冻结合同再删镜像

切片顺序 M0–M8（下节）。每个切片：只动一个边界、行为中性、同片删旧文件、`gate` 绿、可单独 revert。绝不先删测试再改代码：M3 的生成物与 M0 的 characterization 到位后，才删除约 150 条镜像测试。

替代方案：alpha.2 原稿的 S1/S2 一次删 6 处手抄并同时迁组合根。否决：违反仓库自己的“一次一边界”规则，失败无法定位。

### D13 版本与兼容

插件 `3.1.0-alpha.1 → 3.1.0-alpha.2`；protocol 13 不变；addon `2.1.0 → 2.1.1`（内部重构 + Python 包改名，命令 25/26 与协议不变）。理由：交付不同的 addon 代码却沿用同一版本号，会让“已安装 addon 是否匹配”不可验证。由于 alpha.2 的 Python 包名为 `dsh_blender_runtime`，旧 addon 2.1.0 的 `import dsh_runtime` 必然失败；Host 只接受 2.1.1，并在 2.1.0 连接时返回“重装 extension”的结构化升级错误。alpha.2 是 coordinated release，不提供 dual-stack 或 `dsh_runtime` shim。公开计数不变。

替代方案 A：addon 仍 2.1.0。否决：版本失去身份，且旧代码无法 import 新包。方案 B：addon 2.2.0。否决：没有协议或命令变化，patch 足够；改名不额外抬版本。方案 C：保留 `dsh_runtime` 兼容 shim。否决：两套包名与 manifest 身份，违反“无 shim”，且无法保证两套实现不漂移。

### D14 语言边界只传消息

gateway↔python 只有一个 `PythonInvoker`：固定前缀（安装包根、import kernel、调用 `kernel.invoke`）+ JSON payload，返回单行 JSON `Result`；所有 stdout marker 解析集中在该模块。bootstrap Python 源码放进 `blender/python/dsh_blender_runtime/kernel/boot.py`，TypeScript 只引用路径/哈希，不再保存 137 行 Python 字符串。gateway↔addon 用 protocol 消息，不使用“按 stdout 行首 grep”的调用协议。

替代方案：新增一个 addon `kernel_invoke` wire 命令。否决：会改 26 wire 命令计数与 tool-surface 契约；固定前缀 + JSON 已满足“不发送模块源码”的要求。

### D15 Blender 侧目录与 Python 包名

Blender 进程的代码按 `blender/` 归组，Gateway 仍是 `runtime/`：

```
blender/
  python/dsh_blender_runtime/   # PY_ROOT；import 名
  addon/dsh_blender_bridge/     # Blender extension package root
```

`runtime/vision/worker/` 是 Gateway spawn 的 Python worker，仍留在 `runtime/`，不搬到 `blender/python`。`dsh_runtime` → `dsh_blender_runtime` 是包目录与 import 名的同步改名；`modules.json` 的 key、`K.api` 地址、239 op/36 family 不变。`extension/` 迁到 `blender/addon/`，外层目录名保留 `addon`（不改叫 `extension`），内部包名 `dsh_blender_bridge` 与 extension id 不变。迁移必须同时更新 `PY_ROOT`、`settings_manifest.PACKAGE_DIR_NAME`、`settings_apply.py` 的 import、`pyproject.toml` 的 import-linter、`pyrightconfig.python.json`、check scripts、测试与文档；`settings_apply.py` 里按 basename `"py"` 清理旧 `sys.path` 的判断要改成基于包目录的判断。

替代方案：保留 `py/` 与 `extension/` 只改包名。否决：目录仍按语言而非进程分组，`py` 与 `runtime/vision/worker` 的归属继续模糊；既然 alpha.2 已经移动文件，一次完成。

## Relationship to the previous alpha-2 draft

保留：顶层 `contracts/`、`@generated` + `--check` 机制（`config/gateway.json` 的 `source-sha256` 是现成模板）、`RequestContext`、store 接口、唯一组合根、测试分层、版本策略、ADR 形式。

替换：

1. `ops.json` 不再手写。`ops` 的存在性/地址/参数从 Python 代码导出（`derived/ops.json`），策略分类在 `source/op-policy.json`，生成器校验全覆盖。上一版把 239 行手抄搬进 contracts，等于换个地方漂移。
2. `config/` 不再整体退役。唯一在跑的生成器（`config/gateway.json → gateway-schema.generated.ts + gateway_schema.py + stale test`）升级为 `contracts/source/protocol.json` + 生成器，其余 `config/*.json` 按 source/derived 归类；`function-budget-allowlist` 等 gate 数据保留但归属 `scripts/checks`。
3. 失败信封保留 `fallback`。上一版的 D5 只有 `retryable`，去掉 `fallback` 会让 `src/contracts/availability.ts:36-44` 与现有 availability 规范第三次迁移；本设计保留五个必有字段并新增 `code`。
4. 切片按边界重排。上一版 S1 一次删 6 处手抄、S2 同时迁组合根 + 3 个全局 + 2 个文件拆分 + 信封、S5 拆层 + 生成表 + 队列 + 状态机 + fake-bpy；本设计 M1–M7 每个只动一条缝。
5. `src/client` 的定位纠正。上一版把它当作 typed client；它实际是 3,578 行浏览器 UI bundle。本设计的 host HTTP 客户端是新的 `gateway-client`，浏览器 bundle 进 `surfaces/web`。
6. 执行面补齐。上一版只给 job store 接口、只拆 `vision/pass.ts`；本设计合并 4 个作业所有者/2 套 id，收口 9 个进程启动点，明确 vision 单所有者与有界队列。
7. source→lib 依赖有归属。上一版只生成 contracts，不能解决 `runtime-bridge` 的 7 个行为函数；本设计新增 `shared/platform`。
8. 镜像测试的删除顺序纠正。上一版 8.4 先删 94/106 条；本设计在 M0 冻结合同、M3 生成物落地之后才删。
9. `counts.json` 改为计算结果。上一版手写计数再生成 20 处文档，仍是双源；本设计从 ops/commands/routes/protocol/package 计算。
10. 架构边界数据只生成数据文件，不生成 eslint/import-linter 配置。

## Migration Plan

每个切片独立可绿、可 revert；切片内不改公开行为。顺序依赖：`M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7 → M8`。M5/M6/M7 在 M3 后可部分并行，但写作用域并非完全互斥：M5 动 `blender/python/`、`runtime/capabilities/python` 与 generated；M6 动 `blender/addon/`、`contracts/derived/commands.json` 与 gateway 的 legacy 映射；M7 动 `src/` 与 `shared`。三者各自只改自己的文件，跨域改动用独立小提交并在 PR 描述中标注。

### M0 冻结合同与可重复门禁

- `scripts/gate.mjs` 把现有 npm scripts 与 6 个 PR job 逐条映射为一张表（含 `runsOn` 与 `network` 声明）；CI 的 PR/release 改为只调 `npm run gate`（平台 job 用 `--only <id>`）；修 `pr.yml:175` / `release.yml:169` 的 `tools/win-hidden-desktop/out` 路径（实际产物在 `native/win-hidden-desktop/out`）。
- 为六个工具、29 路由、25 命令、失败信封补 characterization（只用公开入口）；把已知偏差登记为带 owner/expiry 的 expected-fail 列表，不写成永久豁免。
- 冻结公开契约 fixture：6/36/239/25/26/29/13，以及 addon 2.1.1；2.1.0 zip 只作为负向 fixture（必须被 Host 拒绝），不构成兼容区间。
- 验收：本地 `npm run gate` 与 CI 同结果；characterization 绿；只有一条“全部通过”命令。
- 回滚：纯新增脚本与 CI 调用，删除即回滚。

### M1 shared 库与构建 DAG

- 目录与命名：`py/dsh_runtime` → `blender/python/dsh_blender_runtime`，`extension` → `blender/addon`；同步 `PY_ROOT`、`settings_manifest.PACKAGE_DIR_NAME`、`settings_apply.py` 的 import、`pyproject.toml` 的 import-linter、`pyrightconfig.python.json`、check scripts、`package.json#files` 与文档；`modules.json` 的 key、`K.api` 地址、6/36/239/25/26/29/13 计数不变。
- 建 `shared/protocol`、`shared/platform`；迁 `runtime-bridge.ts` 导出的 7 个行为函数；availability 只保留一份实现（`shared/protocol/failure.ts`），host 与 runtime 都 import 它；删除 `src/contracts/availability.ts` 与 `runtime/core/availability.ts` 的双份。
- tsconfig project references（`shared → runtime / src`）；`scripts/build.mjs` 顺序 hack 删除；测试 import 源码。
- 验收：import 形式引用 `lib/runtime` 的源码为 0；两份 availability 在同一输入语料上的输出一致（行为 parity，不比较文件文本）；`tsc -b` 从干净树可重复；`grep` 找不到 `import dsh_runtime` 或 `py/dsh_runtime` 路径，扩展 zip 仍是单一 `dsh_blender_bridge/` 包根；`npm run gate` 绿。
- 回滚：目录改名单独提交，可整体 revert；shared 只是新目录，删除并恢复桥文件即可。

### M2 组合根与实例状态

- 新增 `runtime/main.ts`、`runtime/app.ts`、`runtime/config/{load,schema,probe}.ts`、`runtime/kernel/{context,result,failure}.ts`；`gateway/app.ts` 缩为 `main` 调用。
- 建 stores（sessions/jobs/presence/settings/selection/lease）；删除 `assemble.ts` 的 `E`、import-time `CFG`/`PATHS` 探测、`LEASE`、`http/config.ts` 的 `stats`、`session-gate.ts` 的 `REGISTRY`、7 个全局 setter；`gateway.ts` 的端口冲突检查移到 `main` 的探测之后、构造之前。
- 验收：同进程可 `createApp` 两次、配置不同、状态互不影响；import 任意 runtime 模块不产生 FS/网络（fs spy 测试）；`node lib/runtime/main.js` 起停各一次无泄漏；gate 绿。
- 回滚：保留旧 `gateway.ts` 一个版本作为 fallback 入口，M2 绿后删除。

### M3 声明化与统一 gate/信封

- 建 `contracts/source/{protocol,routes,errors,settings,budget,architecture,python,dispatch,catalog,op-policy}.json` 与 `scripts/gen`；生成 routes/errors/settings/policy 到 runtime/src/py。
- 实现 `http/middleware/{context,gate,envelope}`；删 6 份只读/写名单、3 份路由表、5 套错误信封、`normalizeAvailability` 的兼容链；host client 从生成路由表取路径。
- 验收：改 `routes.json` 一条即同步生成物与 client；缺 `gate` 的路由让生成失败；未知路由/失败/流式错误返回同一 `Failure`；租约与 session gate 的判定可单测；gate 绿。
- 回滚：生成器与旧表并存一个 PR，按路由文件逐个切换。

### M4 作业与进程收口

- 建 `services/jobs/{model,store,queue,cache,executors}`；合并 queue/headless/jobs/ledger；`cancel()` 可等待且终态不可覆写；保留上限与事件日志；`/job` 删除 `surface`，统一 status/collect/cancel/list；queue 分支不再绕过 gate。
- 建 `ProcessSupervisor`，收口 9 个进程启动点（launch、worker、jobs/start、headless、vision detect、vision manager、display win helper、display xvfb、queue executor）。
- 验收：cancel 与 promote 竞态的回归测试（先写 characterization 固定旧行为）；重启恢复 queued/terminal；running 标 `gateway_restart`；无孤儿进程；日志/保留有界；gate 绿。
- 回滚：新旧 JobStore 双读一个版本，切换后删除旧路径；这是风险最高切片，单独 PR、单独 review。

### M5 Python 收缩

- 在 `blender/python/dsh_blender_runtime/` 下，5a：`kernel/`（kit/dispatch/result/errors/paths/env/facts/engine/runner/worker/offline_bootstrap）与 `workflow/` 建立；`K.api` 唯一解析器；单一 dispatch；`Result` 替换 `_j` 与 12 处裸 `{"error"}`；`facts.apply` 取代 `_session.py`/`_paths_live.py`；AST 生成 `derived/ops.json`、`addresses.json`。
- 5b：按 domain 合并 `_impl` 到公开包，删 15 facade/98 `import *`；执行地址迁移表（D6）；manifest digest 覆盖实现；更新 routing/catalog/preload/文档生成。
- 验收：全仓只有 1 个 dispatch 入口；`_j` 为 0；`import *` 为 0；无效地址有结构化错误且无 `None`；改一个实现文件会让 manifest mismatch；catalog↔python parity 绿；5 个 domain 逐个绿。
- 回滚：每个 domain 一个提交；地址迁移与 `_impl` 合并分开提交；保留旧地址 1 个版本会违反“无 shim”，因此只允许在同一 PR 内回滚。

### M6 Addon 分层

- 在 `blender/addon/dsh_blender_bridge/` 下建 `connection/`、`session/`、`dispatch/`、`commands/`、`state/`、`ui/`、`protocol/`；`server.py` 只组装。
- 有界队列（budget）、settings store（单锁 + 快照）、主线程 dispatcher、命令声明（纯 Python 数据）→ `derived/commands.json` → 生成 TS catalog；参数校验器；`Failure` 信封；presence 独立消息；pause/gate 用 code 判定。
- 验收：fake-bpy 单测覆盖 connection/session/dispatch；队列满返回结构化 busy；settings 更新与 stop 并发无 `RuntimeError`；未知参数在 handler 前被拒；25/26 计数不变；旧 2.1.0 addon 被 Host 拒绝并返回“重装 extension”的结构化错误，2.1.1 正常连接；gate 绿。
- 回滚：`blender/addon` 单独提交；zip 重新打包；协议保持 13，但包改名后不允许旧/新 addon 并存。

### M7 Host 边界与前端

- `src/supervisor.ts` + `src/gateway-client/`；tools 改 `schema/execute/present`；action/op 枚举与输出 schema 从 generated 取；失败渲染统一卡片；DNN 收进 `features/dnn`；`src/client/index.js` 迁 `surfaces/web/*.ts` 并 esbuild 出单文件；TUI 共享 `surfaces/core`。
- 验收：删/改一个工具字段导致编译失败；`grep ensureBackend src/tools` 为 0；全仓只有 1 个 HTTP 请求原语；web bundle 在 DSH Web 中加载并通过 e2e；client 类型检查；gate 绿。
- 回滚：旧 `src/host/http.ts` 最后删除；bundle 可由旧文件重新生成。

### M8 收尾与发布

- `package.json` `files` 白名单（`lib`、`blender/python`、`blender/addon/dsh_blender_bridge.zip`、`vendor/win-hidden-desktop`、`skills`、根 README/LICENSE/CHANGELOG）；`config/` 删除；`docs/architecture.md` 重写 + ADR 索引 + `docs/reference/` 生成；计数/版本/迁移文档更新；删除遗留文件与空目录。
- 验收：`npm pack --dry-run` 只含白名单；干净目录安装后入口/客户端/生成物可加载；`npm run gate` 全绿；e2e（真实 Blender）至少一条 headless + 一条 GUI；doctor 正常；计数无漂移。
- 回滚：发布前打 tag；包内容可回退到上一版 `files`。

## Risks / Trade-offs

- **Codegen 成为新的单点。** 生成器 bug 会让所有消费者同时错 → 每个生成器有 golden 测试、`--check` 字节对拍、声明保持小 schema，不写 DSL；生成失败必须 fail closed。
- **Python AST 注册表脆弱。** 只允许一种 `API = api({...})` 字面形态，生成器遇到未知形态报文件名与行号；characterization 覆盖 239 op；不允许“跳过并降级”。
- **地址重命名波及 178 处 `K.api` 调用。** 先做 5a（解析器与生成器），再按 domain 迁移；每个 domain 一个提交；parity 与 preload 生成器同步；不接受 shim。
- **M4 作业竞态。** cancel 与 promote 的顺序问题按代码推断、未在真机复现 → 先写 characterization 固定现状，再改状态机；每步跑竞态测试。
- **addon 线程与 zip 交付。** fake-bpy 只能证明纯逻辑；真实 bpy 行为在 e2e。命令声明与 handler 签名的校验在 addon 启动时做一次，失败即拒绝启动。
- **esbuild 依赖。** 本机 npm registry 可达但默认 cache 在沙箱外 → `npm_config_cache` 指向 workspace；CI 已有网络；若安装失败，gate 失败而不是提交未验证 bundle。
- **生成物双份（Python 与 addon）。** 同一生成器写出，`--check` 对拍；两份内容必须字节一致（除目标语言差异）。
- **覆盖率基准。** merge-base 在浅克隆不可用 → CI `fetch-depth: 0` 或显式 fetch base；无 base 时只报告不阻塞，禁止回退到过期基准。
- **删除镜像测试的窗口。** 生成物与 characterization 不到位就删 = 裸奔 → M0/M3 验收必须包含“新断言替代旧断言”的清单。
- **公开契约冻结的误伤。** 工具输出 schema 与 action 枚举由生成器产出，契约测试锁 6/36/239/25/26/29/13；任何计数变化必须先改声明与文档。
- **文档双语漂移。** `docs/reference/` 生成，`docs/architecture.md` 与 ADR 手写；PR 模板要求两语言同步，gate 检查链接与计数，不检查措辞。

## Open Questions

无。所有会改变 spec、方案或任务拆分的不确定性已在 D1–D15 决定；剩余细节（生成器内部实现、文件命名）在任务内解决，不改变契约。

## Versioning

- 插件：`3.1.0-alpha.1 → 3.1.0-alpha.2`。
- addon：`2.1.0 → 2.1.1`（内部重构 + Python 包改名，protocol 13、25/26 命令不变）；旧 2.1.0 不再兼容，必须重装。
- 公开计数：6 tools / 36 families / 239 ops / 25 registered（26 wire）commands / 29 HTTP routes / protocol 13。
- 内部 breaking：TypeScript 模块路径与返回形状、Python 包名 `dsh_runtime` → `dsh_blender_runtime`、Python 地址命名空间（`core.*` → `kernel.*` / `workflow.*`）、generated 路径；`MIGRATIONS.md` 记录，旧 addon 2.1.0 必须重装 2.1.1。
