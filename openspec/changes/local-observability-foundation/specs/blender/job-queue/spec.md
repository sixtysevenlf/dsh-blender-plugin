# Spec Delta

## ADDED Requirements

### Requirement: Job 的 trace 与生命周期事件

每个 job 在提交时 MUST 捕获可用的 requestId 与 caller（sessionId、agentId、callId、turnId）到可选的持久化 `trace` 字段，旧记录没有该字段仍可读取。提交、状态变化、完成事件 MUST 带 jobId、kind、状态/outcome、耗时及可用 trace 标识；排队的等待时间与执行时间可区分，promote/cancel/清理失败的原因 MUST 保留在回执、记录或事件中。

#### Scenario: 带请求上下文提交 job
- **WHEN** 携带 requestId 与 caller 的请求提交一个 job 并运行到终态
- **THEN** JobRecord.trace 保存这些可用字段，job 的状态/完成事件与 trajectory 行均能按该 requestId 与 jobId 找到

#### Scenario: 完成后 promote 失败不被吞掉
- **WHEN** job 完成后的 promote/cache 操作抛错
- **THEN** 失败原因写入对应事件与记录/回执（如 promote_failed），不再只有无解释的 skipped 标记

### Requirement: Worker 生命周期与 RPC 失败可诊断

Worker 状态 MUST 暴露明确的生命周期、进程 pid、最近退出码/信号/时间、最近错误时间与有界 stdout/stderr 尾部。RPC 通信 MUST 跨 chunk 正确解码 UTF-8，对端关闭或 EOF 时立即失败，不必等到超时，并在结构化证据中给出内部原因码 `rpcReason=worker_closed|worker_eof`（这些是内部 RPC 原因，不是未登记的公开 Failure code；对外错误信封必须使用已登记公开 code 并把 rpcReason 放入 evidence）。非法响应行 MUST 计数并在失败时带出，不得静默 continue。

#### Scenario: 多字节 UTF-8 被分块
- **WHEN** worker 的一条响应中的中文/emoji 被 TCP 分到多个 chunk
- **THEN** 客户端拼接完整字符后解析 JSON 成功，不产生乱码或误报非法 JSON

#### Scenario: 对端提前关闭
- **WHEN** worker 在发送完整响应前关闭连接
- **THEN** RPC 立即失败，对外使用已登记 Failure code，evidence 给出 rpcReason=worker_closed 或 worker_eof、已读字节数与 stderr 尾部，不等待满超时

#### Scenario: 响应含非法行
- **WHEN** worker 输出中夹杂不可解析的 JSON 行
- **THEN** 客户端跳过该行并增加 malformed 计数，最终失败或健康快照可见该计数与样例摘要

### Requirement: 有界输出保留截断元数据

Job、worker 与 headless 的 stdout/stderr 及日志捕获 MUST 在保留既有容量上限的同时记录 `totalBytes`、`capturedBytes`、`omittedBytes`、`truncated` 与可用时的完整日志路径；截断 MUST NOT 静默丢弃且 MUST NOT 把截断本身当成作业失败。日志流/文件创建失败 MUST 记录原因并保留回退摘要。

#### Scenario: stdout 超过上限
- **WHEN** 一个 headless/worker 进程输出超过捕获容量
- **THEN** 返回的日志包含 truncated=true、omittedBytes>0 与完整日志路径（若可写），作业成功与否仍由退出码决定

#### Scenario: 日志文件无法创建
- **WHEN** 指定日志目录不可写导致日志文件创建失败
- **THEN** 回执与事件记录 log_capture_failed 及错误原因，保留内存尾部摘要，不静默丢失

### Requirement: JobStore 坏数据隔离与 spawn 错误分类

JobStore 加载时遇到损坏的事件行 MUST 跳过/隔离并计数、记录结构化事件，同时保留可启动的队列状态，不得静默忽略或覆盖坏数据。持久化/轮转失败 MUST 在状态或诊断中可见。Headless/worker 启动失败 MUST 按 errno/结构化原因区分可执行文件缺失（ENOENT）与其他失败（如 EACCES、preflight、超时），不得把所有 spawnErr 归类为 blender_exe_missing。

#### Scenario: 事件日志存在坏行
- **WHEN** events.jsonl 中夹有一行截断 JSON，其余行合法
- **THEN** Gateway 仍能恢复已有 job，诊断含 corrupt 行数量与样例，坏行不被当作有效状态且不阻塞后续追加

#### Scenario: 可执行文件存在但无权限
- **WHEN** 启动 Blender 时 spawn 返回 EACCES
- **THEN** 失败信封使用已登记 code=job_spawn_failed（stage=spawn，evidence.spawnError 含 EACCES），不使用 blender_exe_missing，fix 指向可执行权限或路径

### Requirement: Trajectory 行可关联且写失败可见

Trajectory JSONL 行 MUST 在可用时包含 requestId、caller 标识、jobId、instanceId，并沿用脱敏与有界规则处理参数摘要；追加或轮转失败 MUST 记录结构化事件、计数或降级状态，不得被空 catch 吞掉。Trajectory 仍是旁路：写入失败 MUST NOT 改变工具调用的成功/失败结果。

#### Scenario: 写入失败不影响调用但可发现
- **WHEN** trajectory 文件所在目录只读而工具调用成功
- **THEN** 工具仍返回成功，同时诊断计数/事件显示 trajectory_write_failed 与原因，不静默丢弃

#### Scenario: 行内容脱敏
- **WHEN** 工具参数包含 apiKey 或超长脚本
- **THEN** trajectory 行的 args 摘要中敏感值被替换且长度有界，同时含 requestId 与 jobId（若适用）
