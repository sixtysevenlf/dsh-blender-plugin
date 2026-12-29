# Spec Delta

## ADDED Requirements

### Requirement: 可观测性模块归属与依赖方向

插件的日志、指标、健康与诊断 CLI 必须（SHALL）有明确归属：`shared/observability` 只依赖 Node 内建与明确批准并锁定的日志库，拥有事件/上下文/脱敏/有界适配；Host 与 Gateway 只通过窄接口调用它；Gateway 的指标、健康采集与监测位于自有可观测模块，指标库只出现在该适配层；`runtime/diagnostics` 只做离线读取、汇总与打包，不成为业务写入方；Python addon 的日志配置只使用标准库。任何观测模块 MUST NOT 依赖 `src/` 或反向依赖宿主内部，MUST NOT 引入遥测 SDK；新增目录与跨元素导入必须在同次变更更新 ESLint/布局边界声明。

#### Scenario: 非法依赖被边界拒绝
- **WHEN** 共享观测模块尝试导入 Host、Gateway 业务模块或遥测 SDK
- **THEN** ESLint/结构门禁失败并指出越界导入；允许的依赖仅为 Node 内建、日志库与 shared 内层契约

#### Scenario: 领域代码不直接绑定库
- **WHEN** HTTP、engine、jobs、workers 等领域模块记录日志或指标
- **THEN** 它们依赖注入的窄接口或默认 no-op，而不是直接导入日志/指标库或拼装全局单例

### Requirement: 观测依赖可注入且导入无副作用

日志、metrics、health 与时钟等观测依赖 MUST 以可选参数/显式 deps 注入，缺省为 no-op 或内存实现且不打开文件、不启动计时器、不读取环境变量；生产组合根负责创建并注入真实实现。App 停止时 MUST 停止健康监测并关闭/刷新日志 writer；模块导入 MUST NOT 产生磁盘写入、定时器或后台 transport。

#### Scenario: 既有单测不产生外部副作用
- **WHEN** 单元测试用既有最小参数构造 app、router、engine、job queue 或 workers
- **THEN** 构造与调用不创建日志文件、不启动后台 transport 或健康定时器，测试仍通过

#### Scenario: 生产停止时释放资源
- **WHEN** 生产 App 收到停止信号
- **THEN** 健康监测定时器被清除，日志 writer 刷新并结束，重复 stop 不抛异常
