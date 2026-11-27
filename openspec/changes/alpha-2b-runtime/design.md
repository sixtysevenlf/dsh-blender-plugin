# Design

## Context

本设计覆盖 alpha-2b-runtime。alpha-2a 已经交付单一 gate、shared 库、project references 和 Blender 侧新布局；B 处理 Gateway 的构造、配置、路径、HTTP 表面和失败契约，不处理作业/vision 内部、Python 域拆分和 host 发布。

B 开始时的事实（按代码，不按文档）：

- runtime/config.ts 854 行。模块加载即读配置层（:258-260）、探测 Blender exe（:635）、解析工作目录（:636），其中 resolveWorkDir 经 probeWritable 在 :438-441 真实 mkdir + writeFileSync + unlinkSync。CFG 在 :650-746，PATHS 在 :792-799，CONFIG_WARNINGS 在 :132。runtime 下 54 个文件 import config，其中 36 个只用 winToWsl/wslToWin/blenderPath 等纯函数，18 个使用 CFG/FILE_CONFIG 状态。另有 6 个 config 导出在五文件拆分里没有归属：homeLayout（:269）、configSource（:285）、describeConfig（:803）、wslPathShared（:371）、legacyWorkDirs（:500）、PKG_ROOT（:42）；PKG_ROOT 还被 paths.ts:394 re-export。
- runtime/paths.ts 453 行。PY_ROOT 在 :19-27 用 existsSync 探测源码/构建两种布局，:98 读 modules.json，:175-252 约 40 个路径常量都经 pyModuleFile 调用 existsSync，:419-423 读 /mnt/c 判断 WSL。29 个文件 import paths。paths.ts 另把 config 派生值再导出 10 个：ADDRESS（:29）、WIN_TMP（:30）、WSL_TMP（:31）、LIVE_PNG_WIN/WSL（:32-33）、USER_CONFIG_WIN（:257）、USER_SCRIPTS_WIN（:258）、VIEW_PNG_WIN/WSL（:390-391）、BLENDER_EXE（:393）；这 10 个被 21 个 runtime 文件和 3 个测试使用，其中 ADDRESS、VIEW_PNG_WSL 与 PKG_ROOT re-export 已无消费者。
- runtime/core/kernel/bootstrap.ts:12 的 KERNEL_BOOTSTRAP 是模块级常量，:80-89 把 blenderPath(PY_ROOT)、ENV_SETTINGS、WIN_TMP 拼进 Python 源码，被 13 个文件、24 处引用。它使 paths→kernel 也是 import 期边：删 config.ts 必须同时穿过它，否则只改 config/paths 两个文件无法收敛。
- HTTP 状态是模块级单例：http/config.ts:5-6 在模块加载时解析 argv/env，:38 stats、:63 RTT、:97 reqCounts；lease.ts:38-47 LEASE，:43 首次 import 时读 CFG；session-gate.ts:14-22 REGISTRY 与 setter。当前 Lease TTL 在 import 期被固定，测试无法构造两个不同 TTL 的实例。
- Gateway 已有 createGatewayApp（runtime/gateway/app.ts:109-205），但它不是组合根：:115 ensureHomeLayout、:119 installPresencePublisher、:120 createEngine、:131 setSessionRegistry、:139-167 手拼 25+ 字段的 HttpRouteDeps，:169-170 创建 server 并 attach，:183-202 定义 close。GatewayApp（:44-58）没有 start/stop/context。
- 构造期 I/O 不只在 app.ts:115：ledger state.ts:42-45 做迁移，JobQueue core/queue/manager.ts:189-210 做 restore/persist，store.ts:146,14-19 使用默认文件，render-cache.ts:573-578 创建默认缓存，assemble.ts:94-100 创建 vision store。B 的 createApp 要纯，必须把这些 I/O 留在入口。
- RequestContext 只覆盖 caller：router.ts:34 只调用 runWithCaller，currentCaller 有 6 个调用点（session-gate.ts:39,63、act.ts:62、session/api.ts:39、close.ts:80、list.ts:14）；没有 requestId、deadline、signal、body/query。
- 路由有 29 条 CONTRACT_ROUTES（routes/index.ts:23-53）和 23 条 createRoutes（:55-100）。RouteDef 只有 method/paths/exact/prefix/fn（router.ts:8-14），没有 gate。14 个 handler 自己调用 leaseGate，router 不做 gate；/job 的 queue surface 在 job.ts:14 先 return，早于 :38 的 leaseGate。
- 失败信封至少有 7 个生产/翻译点：shared/protocol/availability.ts:70、http/response.ts:6/:42、session-gate.ts:109、lease.ts:205-228、router.ts:37/:39、src/tools/errors.ts:67、src/tools/shared/session.ts:53；host 的 hostJson 包装（经 ctx.raw）完全绕过归一化；旧 response.ts:89 的 res 版本由 4.7 删除。normalizeAvailability 在 shared/protocol/availability.ts:161-217 用多级 || 链从 error/diagnosis/addon 十余个字段猜 stage/root_cause/fix；未知 code 在同文件 :121-143 一律归为 config。
- 只读/write 策略分散在 runtime/catalog/data.ts:574-674（98 条）、:682-691、:697-698、http/lease.ts:158-169、src/tools/op/read-only.ts、src/tools/op/session-read.ts、runtime/vision/dispatch.ts。data.ts:677-681 注释自认：不并入 PLAN_READ_ONLY_OPS 是因为后者长度被契约测试钉死（98）——测试反过来塑造了设计。
- 现有生成器可用但只覆盖常量：3 个源（config/gateway.json、config/routing.json、config/availability.json）生成 5 个产物（gateway-schema TS/Py、availability TS/Py、dispatcher routes.generated.ts）。HTTP 路由、错误码、op policy、catalog 和 tool surface 仍是手写镜像。
- 测试现状：约 1,975 个单测/集成用例；tests/expected-fail.json 57 条，其中 owner=alpha-2b-runtime 30 条、涉及 18 个文件；route-matrix.test.ts 1,350 行、29×5，是唯一 HTTP 基线，直接使用模块全局；33 个测试/helper 和 8 个 e2e 耦合 config/paths/lease/createGatewayApp。约 150 条 contract 测试读源码或镜像 gate。
- 入口契约：src/constants.ts:40 的 GATEWAY_PATH=lib/runtime/gateway.js，docs/architecture.md:92 和 tests/helpers/backend.ts:55 都按这个路径 spawn。因此不能把入口改成 runtime/main.ts 再留一个 shim；保留 runtime/gateway.ts 作为唯一入口。
- docs/architecture.md:158 明确说 home layout “never at import”，与 config.ts:636 的 import 期写入冲突；docs/planning/refactor-roadmap.md 已同步（:96 为 `active, planning complete, not applied`），proposal 的旧说法已过期。

约束：

- 公开契约冻结：6 tools / 36 families / 239 ops / 25 registered（26 wire）commands / 29 契约路由 / 23 RouteDef / protocol 13 / addon 2.1.1。B 不改工具语义、op 语义、路由形状、命令计数和 settings schema 形状。
- Windows 与 WSL 都是部署形态；端口探测、进程探活、路径映射、文件锁、home layout 必须继续工作。
- 现有约 1,975 个用例是唯一安全网；不能先删镜像测试，必须先生成物和替代测试，再移 ledger。
- 每个切片一个边界、行为中性、同片删旧文件、gate 绿、可 revert（ADR-0012，docs/adr/0012-migration-one-boundary.md:13）。
- B 不新增 npm 依赖，不引入 workspaces，不做 package files 白名单，不改插件版本（发布在 E）。

## Goals / Non-Goals

Goals:

1. Gateway 有一个纯组合根：runtime/gateway.ts 是唯一读 argv/env、探测、写盘的入口；runtime/app.ts 的 createApp(deps) 只构造，不读环境、不碰文件、不建 interval。
2. 配置和路径变成显式输入：删除模块级 CFG、PATHS、FILE_CONFIG、CONFIG_WARNINGS 和 import 期探测；loadConfig、createPaths 纯函数化，由入口调用并向下传。
3. HTTP 表面只有一份声明：contracts/source/routes.json 生成 29 条契约路径和 23 条 RouteDef；每条路由声明 gate，router 统一执行；handler 不再自己调用 leaseGate。
4. 失败只有一个构造器：errors.json 是失败码/stage/http/retryable/fix 的唯一来源；json/stream 不再对 ok:false 做字段猜测；normalizeAvailability 只作为 legacy 适配器保留。
5. op policy 只有一份：contracts/source/op-policy.json 同时供 Gateway gate、runtime catalog 和 src/tools/op 使用；删除 5 份手写只读/写名单（含 `runtime/vision/dispatch.ts` 的 `VISION_OPS`）。
6. 生成器有唯一入口：scripts/gen.mjs 按固定顺序生成全部合同产物，带 source-sha256 和 --check；build 行在编译前运行它，并对全部生成物做 git diff。
7. 计数从声明派生：contracts/derived/counts.json 生成 public-contract fixture；文档、运行时和测试不再手抄 6/36/239/29/23/25/26/13/2.1.1。
8. 同进程可以创建两个互不共享 lease、stats、registry、presence 的 App；这是新的可测试性契约。

Non-Goals:

- 不删除 runtime/core/engine/assemble.ts 的可变 E（51 处/19 文件，per-engine，不跨 App）；B 的 createApp 接收入口构造好的 engine。engine、job、vision 的内部重组属于 C。
- 不合并四个 job owner、不重写 queue/headless/workers/ledger、不改 /job 的语义；B 只把 /job 接到统一 gate 并修 queue 分支绕过。
- 不重写 vision 协议/installer/dispatch；B 只把 vision 的构造留在入口，把 config/paths 传入。例外：`runtime/vision/dispatch.ts` 的 `VISION_OPS` 改为消费生成投影（一处 import，无行为变化）。
- 不做 Python 侧统一 Result/Failure；B 只生成 TS 码表并把 errors.json 作为源；Python 投影和 Python 构造器由 D 接入。
- 不做 Python 域拆分、addon connection/session/dispatch 分层、host supervisor/gateway-client、web client 迁移、package files 白名单（分别属于 D/E）。
- 不新增 runtime/main.ts，不改 GATEWAY_PATH，不引入第二个进程入口。
- 不改 protocol 13、addon 2.1.1、命令数、工具参数、HTTP 的公开成功响应形状；安全修复只限 /job queue 绕过。

## Target Layout (B Slice)

只列 B 新建、移动、删除或实质改写的路径；其余目录不动。

    contracts/
      source/
        protocol.json          # 原 config/gateway.json；含 gateway handshake 与 settings.schema
        availability.json      # 原 config/availability.json；stages 增加 internal
        dispatch.json          # 原 config/routing.json；42 条 GUI 分派路由
        routes.json            # 新；29 contractPaths + 23 routes，每条含 handler/gate/opPolicy
        errors.json            # 新；transport/gate/router/handler 失败码表
        op-policy.json         # 新；只读/host-local/session-read/各特殊路由策略
        catalog.json           # 新；36 family / 239 op 元数据与顺序
        tools.json             # 新；6 工具名与 action 集合
      derived/
        counts.json            # 由上述源 + command_registry.py + 2.1.0 fixture 计算
    scripts/
      gen.mjs                  # 唯一生成入口；导出 generate(root,{check}) 与 GENERATED
      gen-counts.mjs           # 可被 gen.mjs 调用；只计算 counts
      checks/
        contracts.mjs          # 生成物 sha、手写名单、未声明 gate、计数一致性
    shared/protocol/
      op-policy.generated.ts
      tool-surface.generated.ts
      failure-codes.generated.ts
      failure.ts               # Failure 类型 + failure()/failureFromUnknown()；不依赖 runtime
      legacy.ts                # normalizeAvailability 的 legacy 适配器实现
    runtime/
      gateway.ts               # 唯一进程入口：parsePortArg、createRuntimeEnv、ensureHomeLayout、portConflict、buildGatewayApp、app.start、信号
      gateway/build.ts         # 图构建器（impure）：addon/engine/sessions/jobQueue → createApp；不建 server/路由/owner
      app.ts                   # createApp(deps) -> { start, stop, context }；start/stop 负责 listen/attach/presence/owner
      app-context.ts           # RuntimeEnv={config,paths}/RuntimePaths 类型 + createRuntimeEnv()；S4 补 AppContext
      gateway/app.ts           # 2.3-4.4 临时：缺省 RuntimeEnv；4.4 删除
      config/
        types.ts               # Config/ConfigLayer/MergedConfig/ConfigWarning
        defaults.ts            # 默认值、num/readString
        platform.ts            # IS_WIN/IS_MAC/detectWsl/wslToWin/winToWsl/blenderPath/blenderUsesWindowsPaths 等纯函数
        load.ts                # loadConfigLayers/mergeConfigLayers/pluginSettingsFromEnv/loadConfig({env,home,pkgRoot,readFile})
        probe.ts               # detectBlenderExe/probeWritable/resolveWorkDir/homeLayout/wslPathShared/legacyWorkDirs（只在入口调用）
      paths/
        manifest.ts            # loadPyManifest、PY_DOMAINS/ADDRESSES/NON_ADDRESSES/MODULE_DOMAIN/PACKAGES、pyModuleEntry/File
        create.ts              # createPaths({...}) 纯函数；返回 RuntimePaths
      kernel/
        python-source.ts       # kernelBootstrap({winTmp,pyRoot,envSettings}) 工厂 + ACT_WRAPPER/GPU_PRELUDE；不放 paths
      http/
        context.ts             # RequestContext 类型与 createContext
        middleware.ts          # context -> body -> gate -> metrics -> handler -> envelope
        route-handlers.ts      # handler 名到现有 handler 工厂的手写映射（导出静态可枚举的 ROUTE_HANDLERS）；S4 契约测试校验名字全覆盖
        routes.generated.ts    # CONTRACT_PATHS/ROUTE_SPECS；由 contracts/source/routes.json 生成
        state.ts               # HttpState：stats/RTT/reqCounts，每 App 一份
        lease-store.ts         # LeaseStore：每 App 一份；原 lease.ts 的纯逻辑
        legacy-envelope.ts     # 只在旧 addon/旧路由边界调用 normalizeAvailability
        router.ts              # 按 ROUTE_SPECS 匹配；未命中/异常返回 Failure
        response.ts            # json/stream 原样序列化 Failure；host JSON 在 host 路由内经 ctx.raw 包装，保持 host 专用
        session-gate.ts        # 接收 ctx 的 gate 函数；无全局 REGISTRY/currentCaller
        routes/index.ts        # 删除；被 routes.generated.ts + route-handlers.ts 取代
      gateway/
        lifecycle.ts           # 只保留 portConflict/ownerOf/writeOwner/removeOwner；不再注册信号
      core/engine/
        assemble.ts            # 2.3 起改签名接收 RuntimeEnv（含 kernelBootstrap）；不删除 E（C 接管）
      core/engine-api/
        index.ts               # 接收 RuntimeEnv；不 import config.ts
      vision/
        dispatch.ts            # VISION_OPS 改为 import shared/protocol/op-policy.generated.ts
      ...                      # 其余 CFG consumer / 29 个 PATHS consumer 改为参数注入
    src/tools/op/read-only.ts  # 改为 import shared/protocol/op-policy.generated
    src/tools/op/session-read.ts
    src/tools/action-sets.ts   # 改为 import shared/protocol/tool-surface.generated
    runtime/catalog/
      data.generated.ts        # 新；由 contracts/source/catalog.json 生成
      data.ts                  # 删除
    runtime/core/dispatcher/
      routes.generated.ts      # 改由 contracts/source/dispatch.json 生成；字段不变
    runtime/transport/
      gateway-schema.generated.ts   # 改由 contracts/source/protocol.json 生成
    blender/addon/dsh_blender_bridge/
      gateway_schema.py        # 改由 contracts/source/protocol.json 生成
      availability_schema.py   # 改由 contracts/source/availability.json 生成
    tests/fixtures/
      public-contract.json     # 改由 contracts/derived/counts.json 生成
      settings-corpus.json     # 新；TS/Python 共享的 settings 解释器用例
    tests/unit/js/import-purity.test.ts
    tests/unit/js/contracts-generated.test.ts
    tests/integration/js/two-app-isolation.test.ts
    tests/contract/route-gate.test.ts
    tests/contract/errors.test.ts
    tests/contract/settings-corpus.test.ts
    config/
      gateway.json             # 删除（内容迁入 contracts/source/protocol.json）
      availability.json        # 删除（内容迁入 contracts/source/availability.json）
      routing.json             # 删除（内容迁入 contracts/source/dispatch.json）
      exceptions.json          # 删除 EXC-FILE-BUDGET-RUNTIME-CONFIG
      facades.json             # 更新 engineProvenance/createEngine consumer 路径
      function-budget-allowlist.json  # 删除 runtime/config.ts 条目
    docs/
      architecture.md          # 更新入口/组合根/配置/路由说明
      planning/refactor-roadmap.md  # B 状态、切片、expected-fail 计数

生成物一律带 source-sha256 头；生成物留在消费者旁边，不新建 contracts/generated/ts 第四套层。contracts/ 只放 JSON 源和语言中立派生数据。

## Decisions

### D1: runtime/gateway.ts 保留为唯一入口，不新增 main.ts

理由：src/constants.ts:40、docs/architecture.md:92、tests/helpers/backend.ts:55 都把 lib/runtime/gateway.js 当进程入口；新增 main.ts 要么留 shim（第二入口），要么改 host spawn 契约（超出 B）。因此：

- runtime/gateway.ts 允许在模块求值/顶层 main() 中做 argv/env/fs/probe/signals；它是唯一的 import-time I/O 例外。
- runtime/app.ts、runtime/config/*、runtime/paths/* 必须 import-pure；import-purity 测试动态 import 它们并 spy fs/spawn/net，断言零调用。
- gateway.ts 只做顺序编排，不承载业务：parsePortArg -> createRuntimeEnv -> ensureHomeLayout -> portConflict -> buildGatewayApp -> app.start -> 注册一次 SIGINT/SIGTERM；engine/jobQueue/addon 的构图在 gateway/build.ts。

### D2: createApp 只构造，start 才产生副作用

createApp(deps) 接收 RuntimeEnv、engine、jobQueue、addonGateway/client、selectionStore、clock/logger、port/host，返回 { start, stop, context }。

- 构造期：new SessionRegistry、LeaseStore、HttpState、SelectionStore、router/handler map；不 listen、不 attach、不 mkdir、不写 owner、不建 interval、不读 argv/env。
- start()：server.listen（port 可为 0，测试用）、addonGateway.attach、写 owner 文件、启动 presence 发布；失败时逆序回滚。
- stop()：先停止新请求，再 jobQueue/engine（由入口传 stop 回调）-> addonGateway -> server；幂等。
- 入口注册信号并调用 app.stop；app.start 不注册全局信号。

### D3: config 和 paths 是两个事实边界、一条交付链

config 管“值从哪里来、优先级如何、默认值是什么”；paths 管“给定 config/platform/home 后，文件在哪”。两者仍是两个模块边界（runtime/config/*、runtime/paths/*），但交付顺序合并为一条链，因为 import 图把它们绑在一起：

    config.ts ──CFG/PATHS──► paths.ts ──WIN_TMP/ENV_SETTINGS/PY_ROOT──► kernel/bootstrap.ts

具体规则：
- 2.1/2.2 只新增纯模块，旧文件留作薄门面（config.ts 内部改为调用 loadConfig、paths.ts 内部改为调用 createPaths/loadPyManifest，导出名与值不变），消费者零改动、gate 绿。
- 2.3a-d 分批迁移全部 import 期消费者（契约见本节末）：54 个 config importer、21 个 paths 别名消费者、13 个 KERNEL_BOOTSTRAP 文件。注入点是入口构造的 RuntimeEnv = { config, paths }（类型放 runtime/app-context.ts，S4 在其上补 AppContext），由 runtime/gateway.ts 计算并传给入口构造；入口构造在 2.3-4.4 之间允许一个“缺省 RuntimeEnv”，由 app-context.ts 的 createRuntimeEnv() 统一提供（默认参数在调用时求值，不做 import 期 I/O；与 gateway.ts 同一实现），测试与 e2e 的 19 个调用点因此不动，4.4 收敛到 App 后一并消失。
- 2.4 删 config.ts；2.5 迁剩余 2 个 paths importer；2.6 删 paths.ts。
- 五文件拆分之外的 6 个导出按职责落位：PKG_ROOT 改为纯函数 resolvePkgRoot(here) 放 config/defaults.ts（入口调用）；homeLayout、wslPathShared、legacyWorkDirs 放 config/probe.ts（只在入口调用，接收 home/env）；configSource、describeConfig 放 config/load.ts，接收 config 参数，不再读模块级状态。
- RuntimeEnv 是 config+paths 的唯一组合形状：S4 的 AppDeps 必须 extends RuntimeEnv（追加 engine/jobQueue/stores），不得平行定义第二份；
- 删除 CFG/PATHS/FILE_CONFIG/CONFIG_WARNINGS 导出；54 个 config importer 里 36 个纯函数消费者直接改 import config/platform.ts；17 个状态消费者（另 paths.ts 自身）、21 个别名消费者、13 个 bootstrap 文件改为从 RuntimeEnv 或参数读取。
- 删除 config/exceptions.json 的 file-budget 例外；config/function-budget-allowlist.json 实测没有 runtime/config.ts 条目，2.4 只登记“确认无条目”，不做假修改；删除 check-runtime-layout.mjs:41-43 对 runtime/paths.ts 的硬编码，改查 paths/manifest.ts。

2.3 拆成四个提交，注入契约如下（每个提交单独编译、`npm run gate` 绿）：

- **2.3a Python 源码与路径映射**：`RuntimePaths` 增加 `toBlenderPath(p: string): string`（闭包持有 `config.blenderExe` 与 `isWsl`）；`kernel/python-source.ts` 提供 `createPySource({pyRoot,blenderExe,isWsl}) -> {pyImportExpr,pyPreloadExpr}`，由 `assemble` 绑定进 `E`；`kernel/api.ts` 不再在模块级拼 `PY_ROOT`（`pyModuleNameOf` 仍留模块级：它只用 modules.json 派生的 `PY_MODULE_DOMAIN`/`PY_NON_ADDRESSES`，与 config 无关）；`job-args.headlessArgs` 的 preload 表达式改为显式参数；`spawn-executor` 的 `mapPath`、`render-output` 的路径映射改为显式参数，默认不读 CFG；`SpawnJobExecutor` 在入口构图时（现 `gateway/build.ts`）传入 `runtime.paths.toBlenderPath`。
- **2.3b settings 与 display**：`settings-values.ts` 的默认值函数改为 `(config: Config)`；`buildSettings(runtime)`；`AddonWs`/`AddonHandshakeHost` 的 runtime 由入口构图传入；三个 display provider 的 options 增加必填 `config`（features/blenderExe/gatewayPort/source），删除 `CFG` fallback；`selectDisplayProvider({config, ...})`，`SessionRegistry` 由 app 构造时绑定 provider。
- **2.3c http 配置来源**：`http/config.ts` 的 `PORT/HOST` 改为 `resolveHttpConfig({argv,env,httpPort})`，入口构图用 `runtime.config.httpPort`；`lease.ts` 的 `LEASE.ttlMs` 初始用 `DEFAULT_LEASE_TTL_MS`，入口启动前调用一次 `configureLease(runtime.config.leaseTtlMs)`（过渡机制，owner 是 S4 的 LeaseStore）。本提交只改来源，不改 29 条路由、不改租约语义；2.3 的 Out“不动 app/http”修正为“不新建 S4 的 context/middleware/route-handlers”。
- **2.3d bootstrap 与别名收尾**：24 处 `KERNEL_BOOTSTRAP` 改用 `E.kernelBootstrap` 或各模块 opts；`paths.ts` 删除 10 个 config 派生导出与 `PKG_ROOT` re-export。

硬约束：2.3a-d 中任何调用链拿不到 `RuntimeEnv` 时，只能继续向上传参或加显式派生函数；不得保留模块级 env/CFG fallback，也不得把某个文件留到 2.4。

### D4: 路由声明 + 中间件 gate，而不是每个 handler 自己 gate

contracts/source/routes.json：

- contractPaths：有序 29 条，包含 7 条 /host/*；生成 CONTRACT_PATHS。
- routes：23 条，每条 { id, handler, gate, opPolicy?, method, exact?, prefix?, paths[] }。host 是 method:null + exact:/host + prefix:/host/；gone 是 method:null + paths 列表；其余是 GET/POST。
- gate 取值 none|read|write|policy；policy 必须在 op-policy.json 中有同名条目。生成器校验：contractPaths 被 routes 覆盖、gate 非空、policy 名存在（这三项在 S1 即可成立）；handler 名与实现的一致性改由 S4 的 `tests/contract/route-gate.test.ts` 双向比对 `ROUTE_HANDLERS` 键集与 `ROUTE_SPECS` 的 `handler` 集，生成器不读 TypeScript 源码。

router 固定顺序：resolve route -> read body once -> build RequestContext（id/caller/route/body/query/signal/deadline）-> run gate -> metrics -> handler(ctx) -> envelope。handler 不再 import leaseGate/currentCaller，也不再自己解析 body。

gate 语义：

- none：/health /status /doctor /launch /who /commands /lease /release /host/* gone。
- read：/frame /frame.png /view 与只读 /cmd。
- write：/act（waitMs>0 时允许 pyLock:false）、/headless、/txn（强制 exclusive）、/worker（isolated:true 跳过全局写租约，但仍做 session 归属）。
- policy：/cmd /loop /perf /opt /plan /worker /txn /preset /job；policy 求值器返回 readOnly/pyLock/writeScope/isolated，gate 只执行一次。
- /job 的 queue surface 在 handler 内部之前完成 gate；修复 job.ts:14 先 return 的绕过。该修复是安全修复，不改变成功响应。

### D5: 一个 Failure，errors.json 是唯一码表

Failure 只表示 transport/gate/router/handler 级失败，不表示 op 级业务失败（例如某个 plan op 返回 ok:false 并带自己的 error/diagnosis）。边界：

- errors.json 的每条 { code, stage, http, retryable, fix }；stage 取值沿用 availability.json 的 9 个，并新增 internal；http 取 400/403/404/405/409/413/500/503。
- failure(code, details, opts?) 返回 { ok:false, code, stage, root_cause, fix, fallback, retryable, evidence }；code 决定 stage/http/retryable/fix 默认值，details 覆盖 root_cause/fallback/evidence。
- failureFromUnknown(error) -> internal_error，stage=internal，不通过文案正则猜。
- gate/session 拒绝用 failure(..., { legacyAliases:true })，额外输出 error=code、hint=fix，保留现有客户端契约；其它 Failure 也带 error/hint 作为加法字段。
- json/stream 原样序列化 Failure；不再对所有 ok:false 跑 normalizeAvailability。
- legacy.ts 的 normalizeAvailability 只处理旧 addon/旧路由显式字段；http/legacy-envelope.ts 是唯一调用点，输入输出有 corpus；新 handler 不调用。
- host JSON 由 host 路由的本地 hostJson 包装经 ctx.raw 发出，保持 host 专用、不做归一化；HostRoutesDeps 不再暴露 res 型 hostJson；host 路由 gate=none，CORS 已限制来源。

HTTP 状态：gate 拒绝 409；body 超限 413；未知路由 404；方法不允许 405；未预期异常 500。op 级失败维持 200（现有 /plan /job 行为），由 characterization 固定。

### D6: op-policy 同时服务 Gateway 和 host

op-policy.json 保存：

- readOnlyOps：98 条（现 PLAN_READ_ONLY_OPS）。
- hostLocalOps：8 条。
- sessionReadOps：2 条。
- routePolicies：/job、/loop、/perf、/opt、/preset、/txn、/worker、/cmd 的判定列表；/plan 的 dry-run/session-read 规则。
- policy 的求值器只有一个，放在 shared/protocol/op-policy.generated.ts 的纯函数里；runtime 和 src/tools 都调用它。
- 删除 runtime/catalog/data.ts:574-698 的三份名单、http/lease.ts:158-173 的两份、src/tools/op/read-only.ts、src/tools/op/session-read.ts。生成器校验 readOnly/hostLocal/sessionRead 的 op 都在 catalog 中，且不重叠。

### D7: 生成器唯一入口，源与产物分离

- contracts/source 是手写声明；contracts/derived 是语言中立派生数据；生成物在消费者旁边。
- scripts/gen.mjs 按固定顺序：protocol -> availability -> dispatch -> catalog -> routes -> op-policy -> tools -> errors -> counts -> fixture。每一步是纯 render(root) -> {path, content}，写文件由 gen 统一做。
- 现有 gen-routes.mjs、gen-gateway-schema.mjs、gen-availability.mjs 改成导出 render/generate，不再各自作为 gate 入口；scripts/gate.mjs 的 build 行只调 node scripts/gen.mjs。
- 每个生成物带 source-sha256；--check 逐字节比较，失败列出文件。生成器拒绝重复 key、未覆盖的 contractPath、未声明的 gate、policy 指向未知 op；handler 名缺失由 S4 的映射表与生成表双向比对覆盖（见 D4）。
- scripts/checks/contracts.mjs 检查：生成物 sha、手写名单的**定义**（`export const <名字>`/`const <名字> = [`，不匹配 import 与引用，生成物除外）：MAIN_ROUTES/MODULE_ROUTES/EXT_ROUTES、PLAN_READ_ONLY_OPS/PLAN_HOST_LOCAL_OPS/PLAN_SESSION_READ_OPS、vision_* 字面量；CONTRACT_ROUTES 与 REQUIRED 在 S4 4.4 删除/改写后加入扫描。每个 route 有 gate、counts fixture 与 derived 一致。跨语言投影一致性由 scripts/gen.mjs --check 的重生成逐字节比对保证，contracts.mjs 不重复检查。

### D8: catalog 和 dispatch 是声明，不是第二份 Python 实现

- contracts/source/catalog.json 保存 36 family/239 op 的 family/name/description/order；data.generated.ts 保留 PlanFamily、顺序和 catalogHash 兼容。
- contracts/source/dispatch.json 保存现有 42 条 GUI 路由（main 7/module 11/ext 24），字段与 routes.generated.ts 现有 GuiRoute 一致；MAIN_ROUTES/MODULE_ROUTES/EXT_ROUTES 仍由同一生成器产出，只把源从 config/routing.json 换成 contracts/source/dispatch.json。
- 生成器校验每个 catalog op 恰好一条 dispatch 路由；与 catalog-dispatch parity 共用声明，不新增白名单。Python 侧的实际 handler 仍是权威，B 只把 TS 侧的镜像变成生成物；D 再把 Python registry 导出为同一来源。
- tools.json 保存 6 工具名与 action 集合；action-sets.ts 与测试消费生成物。

### D9: counts 是派生值，不是手写常量

scripts/gen-counts.mjs 从 contracts/source/{tools,catalog,routes,dispatch,protocol}.json、command_registry.py 的 REGISTERED_COMMAND_COUNT/WIRE_COMMAND_COUNT、tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip 的 sha256 计算 contracts/derived/counts.json：

- tools=6, families=36, ops=239, contractPaths=29, routeDefs=23, commands=25, wireCommands=26, protocol=13, addonVersion=2.1.1, legacyAddon=2.1.0, legacyAddonSha256。
- 生成 tests/fixtures/public-contract.json；更新 scripts/sync_counts.mjs 读 counts，而不是自己数 lib/runtime/engine.js。
- 本 change 不新增文档生成流水线；B 只更新它实际改到的文档计数，E 再做 docs/reference。

### D10: settings 仍是 protocol.json#settings.schema，不新建 settings.json

- config/gateway.json 的 settings.schema 随协议迁入 contracts/source/protocol.json；现有 TS/Py 生成物继续从同一源生成。
- 新增 tests/fixtures/settings-corpus.json 与 tests/contract/settings-corpus.test.ts / 对应 Python 测试，覆盖 null/boolean/number/string/object/array、min/max/minItems（maxItems 不在当前解释器子集，不纳入 corpus）、enum、required、unknown key。
- 修 addon settings_apply.py:98 的 _check_node 缺少 array/minItems 分支，使 Python 解释器与 TS 一致；只改解释器，不改 schema、协议版本或 addon 版本。重建 zip，更新受影响的 fixture。
- 如果 corpus 暴露语义冲突而不是实现差异，B 只记录并交给 D，不在 B 改 settings 语义。

### D11: 测试按层迁移，expected-fail 只减不藏

- unit：import-purity（app/config/paths 动态 import 零 I/O）、contracts-generated（生成物 sha/覆盖）、lease-store/http-state 纯逻辑。
- contract：route-gate（每条 route 的 gate 声明与拒绝体）、errors（码表、Failure 形状、legacy corpus）、settings-corpus、counts。
- integration：two-app-isolation（两个 createApp 不同 home/port，lease/stats/registry 不串）、route-matrix（从模块全局改到 createApp，先保留旧断言）。
- e2e：不改脚本，继续用 GATEWAY_PATH；B 只保证入口路径不变。
- 现有 30 条 B expected-fail：S1-S5 每片只移除已有替代物的条目；其余用 node scripts/checks/test-layers.mjs --write 显式重派 C/D/E。不得删测试、不得新增豁免、不得放宽断言。
- 被生成物替代的源读取测试改写为 import 生成投影；只有替代测试和 gate 行同时存在时才删除旧文件。

### D12: B 是 change 容器，五个边界切片、其中 S2/S3 合并交付

B 不拆成多个 change：用户已批准 A-E 串行，拆 B 会改 roadmap 字母和依赖。B 内部分五个边界切片，每个切片一个 gate 绿、可 revert、同片删旧文件：

S1 contracts/codegen（repo-contracts、plan-op-dispatch 的声明部分）
S2+S3 配置与路径（repo-architecture 的配置与路径边界；2.1-2.6，2.3 分 a-d 四个提交）
S4 app/RequestContext/route gate（repo-architecture、blender/sessions）
S5 Failure（blender/availability）与 settings corpus

S1 -> (2.1 → 2.2 → 2.3a → 2.3b → 2.3c → 2.3d → 2.4 → 2.5 → 2.6) -> S4 -> S5。S2/S3 合并的原因见 D3：config 的删除被 paths.ts 与 kernel/bootstrap.ts 的 import 期引用卡住，任何“先删 config 再迁 paths”或反向的顺序都会让中途某一提交不可编译；六个检查点每个都可单独绿、单独 revert。S1 的生成路由表可以先生成、由 S4 接线；S4 之前旧 createGatewayApp 仍可使用旧手写表，行为中性。S4 删除 gateway/app.ts、gateway/assembly.ts、createGatewayApp 与 startGateway/stopGateway，迁移 8 个文件 / 19 处调用（4 个测试文件 15 处（11+1+1+2）、3 个 e2e 各 1 处、入口 1 处），App.start/stop 收口 listen/attach/presence/owner。S5 最后切换响应归一化，避免 S4 的 gate 失败体在中间态被双重归一化。

## Runtime Flows

入口（唯一 I/O）：

    gateway.ts
      argv/env -> parsePortArg
      loadConfig({env, home, pkgRoot}) -> config/warnings/layers/fileConfig
      ensureHomeLayout(home) -> homeLayout
      probeWritable(workDir) -> workDir（只在这里写探针）
      createPaths({pkgRoot, pyRoot, config, env, platform, isWsl, distro, manifest})
      portConflict(port) -> ownerOf
      gateway/build.ts: engine → sessions → createGatewayJobQueue → createApp({runtimeEnv, engine, jobQueue, sessions?, addonGateway, addonClient, selectionStore, port, host, clock, logger})
      app.start() -> attach/presence/listen + 写 owner 文件；app.stop() -> removeOwner + 逆序关闭
      process.once(SIGINT/SIGTERM) -> app.stop() + removeOwner
      vision.ensureInstalled() 后台（保持现有行为，失败只记日志）

请求：

    router.resolve(req) -> RouteSpec | not_found
    readBody(req) once (4 MiB cap) -> body
    RequestContext { id, caller, route, body, query, signal, deadline }
    gate: none | read | write | policy(spec.opPolicy) -> Failure | null
    metrics.start/end
    handler(ctx)  // 通过 ctx.json/stream/raw 写响应
    envelope: gate 失败/异常 -> Failure json；成功响应由 handler 经 ctx 写出

AppContext（只读视图）：

    { runtimeEnv, engine, jobQueue, addonGateway, addonClient,
      sessions, leases, httpState, selectionStore, clock, logger, port, host }

App.start() 只 listen/attach/write owner；App.stop() 只逆序关闭。

## Slices

### S1: contracts + codegen（一个边界：声明与生成）

范围：contracts/source/{protocol,availability,dispatch,catalog,routes,op-policy,tools,errors}.json、contracts/derived/counts.json、scripts/gen.mjs、scripts/checks/contracts.mjs、生成物（含 routes.generated.ts、data.generated.ts、op-policy/tool-surface/failure-codes、gateway/availability 双语言）、tests/fixtures/public-contract.json、settings corpus、以及随 gateway/availability Python 投影重建的 `blender/addon/dsh_blender_bridge.zip`；旧路径（config/*.json）的说明文字、用户可见消息与测试文案在 1.6c 改为 contracts/source/*，addon 侧 availability.py 的校验消息同片修改并重建 zip。

行为中性：旧 createGatewayApp 和旧手写路由仍可运行；S1 只让生成物存在并被测试/部分消费者使用。data.ts 在 S1 删除并由 data.generated.ts 替代（catalog 是纯数据，行为中性）；dispatch 手写表同片替换（纯数据）。routes.generated.ts 生成但 createRoutes 仍用手写表，直到 S4；contractPaths 的 CONTRACT_ROUTES 可以切到生成物（纯常量）。

验收：gen --check 绿；build 行生成 + diff 绿；extension-build 行绿（zip 与两个 Python 投影逐字节一致）；所有生成物 sha 正确；counts 6/36/239/29/23/25/26/13/2.1.1 不变；catalogHash 不变；42 条 GUI 路由逐项一致；settings corpus 通过；B 的 gateway-schema/op-contract 类 expected-fail 条目有替代物后移除；旧路径文本零命中（`rg "config/(gateway|routing|availability)\.json" scripts runtime src tests`）。

### S2+S3: config 与 paths（两个事实边界，六个检查点 / 九个提交）

**2.1 config 纯模块（不删旧）**：新建 runtime/config/{types,defaults,platform,load,probe}.ts；loadConfig({env,home,pkgRoot,readFile}) 纯函数，loadConfigLayers / mergeConfigLayers / pluginSettingsFromEnv / configSource / describeConfig 归 load，detectBlenderExe / probeWritable / resolveWorkDir / homeLayout / wslPathShared / legacyWorkDirs 归 probe，IS_WIN / IS_MAC / detectWsl / winToWsl / wslToWin / blenderPath / blenderUsesWindowsPaths 归 platform，resolvePkgRoot 归 defaults。config.ts 改为薄门面，导出名与值不变；其 PATHS 导出（:792-799，只被 paths.ts 消费）同片迁入 paths.ts，config.ts 不再包含任何路径派生。行为中性。

**2.2 paths 纯模块 + python-source（不删旧）**：新建 runtime/paths/manifest.ts（loadPyManifest(json) 纯解析 + PY_DOMAINS/ADDRESSES/NON_ADDRESSES/MODULE_DOMAIN/PACKAGES）、runtime/paths/create.ts（createPaths({pkgRoot,pyRoot,config,env,platform,isWsl,distro,manifest}) 返回 RuntimePaths）、runtime/kernel/python-source.ts（kernelBootstrap({winTmp,pyRoot,envSettings}) 工厂 + GPU_PRELUDE/ACT_WRAPPER 字符串）。paths.ts 改为薄门面（内部调用 createPaths/loadPyManifest，导出名与值不变），避免出现第二份路径推导。行为中性：characterization 断言 createPaths 与迁移前 paths.ts 导出逐字段相等、kernelBootstrap 输出与 KERNEL_BOOTSTRAP 逐字节相等。

**2.3a Python 源码与路径映射**：`RuntimePaths` 增加 `toBlenderPath`；`createPySource` 工厂 + `E.pyImportExpr/pyPreloadExpr` 绑定（`pyModuleNameOf` 留在模块级，只用 manifest 派生数据）；`job-args/spawn-executor/render-output` 的 preload 与路径映射改为显式参数（默认 identity，不读 CFG）；`gateway/app.ts` 构造 `SpawnJobExecutor` 时传入 `runtime.paths.toBlenderPath`。验收：`rg "blenderPath\("` 无单参调用、`pyPreloadExpr` 无零参调用；更新 paths-characterization 的键集；typecheck + `gate --only unit` 绿。

**2.3b settings 与 display**：`settings-values` 改 `(config: Config)`；`buildSettings(runtime)`；`AddonWs/AddonHandshakeHost` 由 app 传 runtime；三个 display provider 的 options 必填 `config`，删 `CFG` fallback；`selectDisplayProvider({config})` 与 `SessionRegistry` 由 app 绑定。验收：`rg "FILE_CONFIG" runtime` 为 0；`rg "\bCFG\b" runtime/display runtime/transport runtime/settings-values.ts` 为 0；settings-payload 改传 runtime fixture 后绿。

**2.3c http 配置来源**：`resolveHttpConfig({argv,env,httpPort})`、`configureLease(runtime.config.leaseTtlMs)`；只改来源，不改 29 条路由与租约语义（Out 同步修正为“不新建 S4 的 context/middleware/route-handlers”）。验收：`rg "\bCFG\b" runtime/http` 为 0；route-matrix 29×5 绿；lease TTL characterization（默认值 + 显式 TTL）不变。

**2.3d bootstrap 与别名收尾**：24 处 `KERNEL_BOOTSTRAP` 改用 `E.kernelBootstrap` 或 opts；`paths.ts` 删除 10 个 config 派生导出与 `PKG_ROOT` re-export。验收：`rg "KERNEL_BOOTSTRAP" runtime` 只剩定义与绑定；除被删文件外 CFG/别名零命中；gate 全绿。

**2.4 删 config.ts**：删除文件与 EXC-FILE-BUDGET-RUNTIME-CONFIG；7 个测试文件改 import（config-layers、smoke、plugin-settings、lifecycle-config、render-output、render-pass-executor、workdir；platform-paths 已在 2.1/2.2 处理）；lifecycle-config 改写为 loadConfig(env) 断言并移除 2 条 expected-fail；更新 docs/architecture.md 配置小节。

**2.5 迁剩余 paths importer**：2 个 runtime 文件（core/plan/ext-check.ts、execution/headless/options/gpu.ts）与 3 个测试（settings-payload、runtime-layout、runtime-fingerprint）改为消费 createPaths / pyModuleEntry / kernelBootstrap；补 Windows/WSL 双形态 fixture。

**2.6 删 paths.ts + 收尾**：删除文件；check-runtime-layout.mjs:41-43 改查 paths/manifest.ts；runtime-layout 测试改写并移除 2 条 expected-fail；更新 docs/architecture.md 路径小节；确认 runtime-layout / lifecycle-config 之外无 B 条目。

验收：每个检查点单独 npm run gate 绿；import 解析器在 2.4 后对 config.ts 为 0、2.6 后对 paths.ts 为 0；rg CFG/PATHS 只剩被删文件；两套路径 fixture 通过；characterization 逐字段相等。

### S4: app + RequestContext + route gate（一个边界：请求入口与授权）

范围：runtime/app.ts、app-context.ts、gateway/build.ts（新增图构建器）、http/{context,middleware,route-handlers,router,routes.generated,state,lease-store}.ts；router 按 RouteSpec（spec-router 并入 router.ts）；session-gate 改 ctx；14 个 handler 去掉 leaseGate/currentCaller，并改为只接收 ctx、响应走 ctx.json/stream/raw；/job queue 修复；删 gateway/app.ts、gateway/assembly.ts、createGatewayApp、startGateway/stopGateway、http/routes/index.ts；App.start/stop 收口 listen/attach/presence/owner；gateway.ts 改顺序并注册信号；8 文件 19 处调用改 createApp；route-matrix 改 createApp；two-app-isolation；route-gate；迁移 routes.test/route-contract 与 check-behavior-matrix/check-parity 的 CONTRACT_ROUTES 消费；contracts.mjs 扫描加入 CONTRACT_ROUTES/REQUIRED；host/** 同步改 ctx（4.3）；4.7 清理 HostRoutesDeps.hostJson/response.ts 旧 hostJson；4.8 补真实 /job wait 心跳用例；4.1 重开以把 presence publisher 收归 App 实例并补齐 two-App 测试；4.9 把 host 统计收归 per-App HttpState，移除 config.ts 的模块级 stats/RTT/reqCounts；4.10 收窄 4.8 的 heartbeat spy（仅测试）。

行为中性（除安全修复）：29 条 contractPaths、23 条 RouteDef、请求/响应形状、租约语义、session 授权语义保持；/job queue 未授权从“绕过”变 409（安全修复，characterization 记录）。

验收：每条 route 有 gate；未声明 gate 生成失败；`ROUTE_HANDLERS` 覆盖 `ROUTE_SPECS` 的全部 handler 名且没有多余条目；两个 App 的 lease/stats/registry/presence 不共享；`buildGateway`/`createSpecRouter`/`startGateway`/`stopGateway` 零命中；入口与 3 个 e2e 不再 import `gateway/assembly` 或手写 `server.listen`；route-matrix 29×5 走 `createApp + app.start`；owner 写入/删除只在 app.ts 调用；handler 只接收 ctx；响应只经 ctx.json/stream/raw；presence publisher 由 App 持有且无 setPresencePublisher（4.1）；host 统计只走 E.stats（4.9）；host 无 HostRoutesDeps.hostJson/ServerResponse（4.7）；真实 /job wait 心跳用例绿（4.8）；routes 内无 legacyPayload/callerFromHeaders 直读；`lease.ts`/`legacy-auth.ts` 在 4.5 后删除，S4 结束无全局 LEASE/REGISTRY；contracts.mjs 覆盖 CONTRACT_ROUTES/REQUIRED（无手写定义）；gate 绿。

### S5: Failure + settings parity（一个边界：失败语义）

范围：contracts/source/errors.json（S1 已建，S5 补全码表）、shared/protocol/{failure,legacy}.ts、runtime/http/{response,legacy-envelope}.ts、router/middleware/handlers 的失败路径、gate/session 别名、errors corpus；settings_apply.py array/minItems 修复与 zip 重建。

行为中性：所有现有失败场景的 code/stage/fix/fallback 可由表复现；gate/session 旧 error/hint 仍在；op 级 ok:false 不被包装；legacy addon 响应仍可归一化。

验收：errors 测试覆盖每个 code 的 stage/http/retryable/fix；未知异常 -> internal_error；json 不再 normalize；op 级结果逐字节不变；settings corpus TS/Py 一致；addon 2.1.1/protocol 13 不变；gate 绿。

## Expected-Fail Disposition

B 的 30 条按以下规则处理，不按文件名猜：

1. 已有生成物替代：gateway-schema（protocol 源）、op-contract（catalog 源）、route-contract（routes 源，S4 接线后）、routes-generated（dispatch 源）、runtime-layout（paths 源）、lifecycle-config（config load）、settings-payload（settings corpus）、single-source（lease/policy 源）。
2. 属于 D：command-contract、gateway-addon-boundary、py-versions、python-static-scope、plan-ids-gates。
3. 属于 E：description-budget、surface-fit、runtime-fingerprint、boundary-governance 的工具面部分。
4. 无法归类的条目必须写明替代测试/gate 行/ADR；写不出就保留并重派，不删除。

执行：每片后运行 node scripts/checks/test-layers.mjs --check，确认没有新增；用 --write 只改 owner，不改规则；S5 结束时 ledger 中 alpha-2b-runtime 条目为 0；归档前再跑一次。

## Risks / Trade-offs

- S2/S3 的 importer 迁移面大（54+29 个 runtime 文件），且 21 个 paths 别名消费者与 24 处 KERNEL_BOOTSTRAP 交叉。缓解：2.1/2.2 先把新模块与 characterization 落下，2.3 一次性迁移；每改一个目录跑 typecheck；不对 engine/job/vision 做顺手重构。
- KERNEL_BOOTSTRAP 从常量改工厂可能改变发给 addon 的 Python 源码字节。缓解：2.2 先做字节对拍（同一 RuntimeEnv 下 sha256 相等），2.3 再切换调用点；现有 scene-hygiene 只做 toContain，不能替代。
- E 上新增 kernelBootstrap 字段是过渡机制，由 alpha-2c 的 explicit engine context 接管；B 不删除可变 E（roadmap:59）。
- 2.3a/b/c 改变了若干公共函数签名（py 源码表达式、路径映射、settings/display/http 的配置来源）。缓解：按 a→b→c→d 顺序提交，每个提交先 typecheck 再跑对应 gate 行；禁止“先删默认值、后补调用方”的两步拆分，拿不到 RuntimeEnv 就继续向上传参。
- `configureLease` 是 2.3c 引入的唯一可变配置入口，owner S4：`LeaseStore` 落地时删除；它只设置 TTL，不改租约判定逻辑。
- createApp 纯构造需要把 ledger/JobQueue/render-cache/vision 的 I/O 留在入口。若某个构造器仍偷偷写盘，two-app/import-purity 会暴露；修复方式是把 I/O 上移到 gateway.ts，不在 app.ts 加条件分支。
- /job queue 修复会改变未授权请求的结果（从成功到 409）。这是安全修复，必须 characterization 记录，不能当成行为回归。
- Failure 收敛可能改变错误体字段。缓解：先固定 characterization（现有 7 个生产点的响应 corpus），再让新构造器逐项匹配；op 级结果不进入 Failure。
- 生成物增多会让 build 行变慢。缓解：gen.mjs 只做 render/write，不编译；build 行先生成再 tsc；--check 在 CI 只读比较。
- routes.json 的 29/23 双表容易再次漂移。缓解：生成器强制 contractPaths 被 routes 覆盖，contracts 检查扫描手写数组；测试只读生成物。
- catalog 生成物改变 data.ts 的 import 路径，可能触发大量快照测试。缓解：保留 PlanFamily/顺序/catalogHash；先跑 contract/op 测试，再改 import。
- settings Python 解释器修复需要重建 addon zip，可能改变 zip sha；测试若 pin 当前 sha，同批更新；2.1.0 legacy fixture 不动。
- 文档计数仍可能手抄。B 只保证 counts fixture 和它改到的文档；E 负责 docs/reference，不把 B 变成文档生成项目。
- engine 的 E 仍在，createApp 的上下文不会覆盖 engine 内部状态；这是 B 的非目标，C 处理。design 不把“无全局状态”写成整个 Gateway 已达成，只写 App 级。

## Acceptance

1. npm run gate 绿；build 行调用 node scripts/gen.mjs，并对全部生成物 git diff；lint 行调用 scripts/checks/contracts.mjs；format 覆盖 contracts/**/*.json；ROWS 仍为 32。
2. 进程入口唯一性在 B 结束时验收：runtime 下没有 export const CFG/PATHS；没有 import-time 的 mkdirSync/writeFileSync/existsSync 在 app/config/paths；process.env/process.argv 只出现在 gateway.ts（以及 src 侧既有入口）；handlers 没有 leaseGate/currentCaller。2.4-4.4 之间允许 runtime/gateway/app.ts 用缺省 RuntimeEnv 临时读 env；4.4 删除该文件后必须为 0。
3. createApp 构造零 I/O（spy fs/net/spawn）；两个 App 的 lease/stats/registry/presence 不共享；port 0 可用。
4. 29 条 contractPaths 与 23 条 RouteDef 由 routes.json 生成；每条有 gate；/job queue 未授权返回 409；route-matrix 29×5 通过。
5. 一个 failure()；errors.json 覆盖所有 transport/gate code；未知异常 internal_error；json/stream 不再 normalize；op 级 ok:false 逐字节不变；legacy corpus 通过。
6. counts.json 派生 6/36/239/29/23/25/26/13/2.1.1；public-contract fixture 由它生成；catalogHash 不变；42 条 GUI 路由一致。
7. expected-fail ledger 无 alpha-2b-runtime；无新增豁免、无删除测试、无放宽断言；被替代的源读取测试改为消费生成物。
8. settings corpus TS/Py 一致；addon 2.1.1/protocol 13 不变；zip 重建且 fixture 更新。
9. 公开行为不变：6 工具、36 family、239 op、25/26 命令、29/23 路由、protocol 13；除 /job queue 安全修复外无响应形状变化。

## Alternatives Considered

- 新增 runtime/main.ts 并删 gateway.ts：会破坏 GATEWAY_PATH 和 host spawn；需要 shim 或改 host，超出 B。拒绝。
- 保留 createGatewayApp 加参数：无法解决 import-time CFG/PATHS 和模块级 LEASE/stats；只会在工厂里继续拼 E。拒绝。
- 把 config 和 paths 合成 RuntimeEnv 一次改完：两个边界混在一个切片，违反 ADR-0012，回归时无法定位；拒绝。
- 把 routes 表和 gate 留在 handler：新路由仍会忘记 gate；无法在生成期发现漏声明。拒绝。
- 在 response.ts 继续 normalizeAvailability：会把新 Failure 再猜一遍，字段被覆盖；只保留 legacy 边界。拒绝。
- 让 contracts/ 同时放 TypeScript 生成物：会形成第四套代码层，且 eslint/tsconfig 不允许；生成物留在消费者旁边。拒绝。
- 把 B 拆成 B1/B2 两个 change：用户已批准 A-E 五 change 串行，拆分会改 roadmap；五个切片已满足 ADR 的一个边界一片。拒绝拆 change。
- 先删 30 条 expected-fail 再补测试：会失去安全网，且违反 tests/README。拒绝。
