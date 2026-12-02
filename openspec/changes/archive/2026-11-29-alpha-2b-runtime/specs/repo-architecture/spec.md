# Spec Delta

## ADDED Requirements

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
