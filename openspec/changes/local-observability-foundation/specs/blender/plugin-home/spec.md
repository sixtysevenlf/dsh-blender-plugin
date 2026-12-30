# Spec Delta

## ADDED Requirements

### Requirement: 本地诊断日志的受管目录

Host 与 Gateway 的日志 writer MUST 分别写入 profile home 下的 `logs/host/` 与 `logs/gateway/`，每个 writer 独占一个目录。Addon MUST 按实例目录与进程写独立文件到共享根的 `runtime/logs/addon/<safe-instance>/addon-<pid>.log`（同实例另有 `addon-<pid>.lock` 活性锁；每个 addon 进程唯一活跃文件，绝不跨进程共用），可用 `DSH_BLENDER_ADDON_LOG_DIR` 覆盖基础目录。目录按需创建，不修改旧共享根下的 legacy `logs/`，不写入包目录或系统临时目录；解析后的路径 MUST 在状态、doctor 或诊断 CLI 中可见。

#### Scenario: 默认路径隔离
- **WHEN** 写手以默认 profile home 与 shared root 启动
- **THEN** Host 日志位于 `<home>/logs/host/`，Gateway 日志位于 `<home>/logs/gateway/`，两个目录互不共用；addon 日志位于 `<shared>/runtime/logs/addon/`，旧 `<shared>/logs/` 下的 legacy 文件保持原样

#### Scenario: 覆盖 addon 日志目录
- **WHEN** 设置 DSH_BLENDER_ADDON_LOG_DIR 为可写目录并启动 addon
- **THEN** addon 只在该目录写实例日志，状态回报的实际 logPath 位于该目录

#### Scenario: Host 表面与 UI 错误落在 Host 日志目录
- **WHEN** `/dsh-blender` 或 `/dsh-blender-runtime` RPC 返回失败/抛异常/注册失败，或浏览器 UI 通过 `ui-event` 上报合法错误
- **THEN** 结构化 `host_rpc_completed`/`host_rpc_registration_failed`/`host_ui_error` 事件写入 `<profile home>/logs/host/` 的 Host writer 日志，而非包目录、系统临时目录或浏览器本地存储

#### Scenario: 受管目录不可写
- **WHEN** profile home 或 addon 日志目录不可写
- **THEN** 对应 writer 报告显式降级并只使用同步 stderr/应急通道，不静默改写到包目录或临时目录，也不把健康报为正常
