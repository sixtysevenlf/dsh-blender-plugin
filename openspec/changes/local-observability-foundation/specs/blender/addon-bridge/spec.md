# Spec Delta

## ADDED Requirements

### Requirement: Addon 使用标准库能力写结构化实例日志

Addon MUST 使用 Python 标准库日志设施输出单行 JSONL，不引入第三方 Python 依赖；每个 addon 进程 MUST 写 pid 唯一的独立文件到受管实例目录（可由环境变量覆盖）并持有该 pid 的独占活性锁，握手被拒绝或同实例的并发进程不得共用/破坏活跃进程文件；字段至少含时间、级别、事件、service=addon、pid 与可用 instanceId/requestId。Addon 日志 MUST 在写入源脱敏：按键名隐藏 authorization/cookie/token/secret/password/apiKey 等值，并按文本规则隐藏 Bearer/sk-/key=value 凭证；嵌套深度、数组/对象项、字符串与 traceback/stack MUST 有上限并带截断标记，traceback 仍需保留异常帧与类型。日志故障 MUST 回退到 stderr/内存状态且不得使命令失败。

#### Scenario: 连接生命周期写入实例日志
- **WHEN** addon 连接 Gateway、断开、重连失败或拒绝握手
- **THEN** 对应事件写入该实例的 JSONL 日志，含时间、级别、事件名、instanceId 与原因（可用时）

#### Scenario: 目录不可写时降级
- **WHEN** addon 日志目录不可写或 handler 报错
- **THEN** 命令执行不因此失败，错误回退到 stderr/有界内存状态，且日志状态标记 degraded

#### Scenario: 日志字段与 traceback 在落盘前脱敏有界
- **WHEN** addon 以嵌套 authorization/apiKey/password 字段或含敏感值的超长异常/大 payload 调用日志
- **THEN** addon.log 中秘密值为 `[REDACTED]`、超长字段/traceback 有界并带 truncated 标记（traceback 保留 Traceback/File/异常类型帧），原始秘密不出现在磁盘日志

### Requirement: Addon 命令异常带 traceback 证据

addon 命令 handler 抛出异常时 MUST 返回 `internal_error` Failure，并在 `evidence.traceback` 放入不超过 4000 字符的 traceback；同时 MUST 写结构化 command_failed 事件，含 requestId、command、instanceId、stage 与耗时（可用时）。`execute_code` 既有返回结构 MUST 保持不变。

#### Scenario: handler 抛异常
- **WHEN** 已注册命令的 handler 抛出 KeyError
- **THEN** 回执为 ok=false、code=internal_error、stage=bpy，evidence.traceback 含 Traceback 与出错位置；日志含同 requestId 的 command_failed 事件

#### Scenario: 用户脚本失败仍保留旧结构
- **WHEN** execute_code 执行用户脚本失败
- **THEN** 仍返回既有 exception_type/message/traceback 结构，并产生可供 Gateway/Host 关联的失败日志

### Requirement: Addon 主线程与状态同步异常不静默

SessionDispatcher 的主线程 tick、pause/presence/human_edit 状态同步、入队拒绝与响应发送异常 MUST NOT 被空 `except` 或仅控制台 print 吞掉；首次错误 MUST 写结构化事件，连续重复错误 MUST 节流并在后续事件中带 suppressed 计数，且 tick 继续运行。丢弃保留的 human edit MUST NOT 因发送失败而丢失或未记录。

#### Scenario: human_edit 同步连续失败
- **WHEN** 主线程 tick 中状态同步连续多次抛错
- **THEN** 不崩溃，日志记录第一次失败事件与上下文，后续节流并带被抑制次数

#### Scenario: 队列拒绝发送失败被记录
- **WHEN** 向已断开的连接发送队列拒绝失败
- **THEN** 产生 error 日志事件含原因，不静默丢失

### Requirement: Addon 日志降级状态回报 Gateway

Addon MUST 在连接建立/重连、日志状态变化与降级时，通过既有 event 帧的 canonical 事件名 `log_state` 向 Gateway 报告日志状态，负载固定含 `logDir`（实际解析后的基础目录，含 `DSH_BLENDER_ADDON_LOG_DIR` 覆盖结果）、`logPath`（该目录内当前 `addon-<pid>.log`）、`pid`、`level`、`maxBytes`、`keep`、`degraded`（布尔）、`lastError`（可用时）与 `instanceId`；schema 不接受多余别名；不再另发名为 `log_degraded` 的事件。该回报 MUST NOT 增加命令数量或改变 wire 协议版本；Gateway MUST 只识别 `log_state`、记录并按实例暴露该状态，`degraded=true` 时产生 `addon_log_degraded`。

#### Scenario: 正常启动上报日志位置
- **WHEN** addon 完成握手并建立连接
- **THEN** Gateway 收到 `log_state` 事件并可在诊断状态中列出该实例的日志路径、级别与 degraded=false

#### Scenario: 降级被 Gateway 看见
- **WHEN** addon 日志写入失败并进入 degraded
- **THEN** addon 在连接可用时发送 `log_state`（degraded=true、lastError 含原因）；Gateway 诊断/健康显示 addon 日志不可用及最近错误并产生 `addon_log_degraded`
