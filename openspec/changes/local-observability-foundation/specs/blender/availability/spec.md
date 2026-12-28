# Spec Delta

## ADDED Requirements

### Requirement: 健康与就绪使用同一可信证据

`/health` MUST 区分 liveness（HTTP 可应答，保留 `ok:true`）与 readiness（有真实 bpy 操作/探测产生的缓存证据表明 addon 与 bpy 可用；addon 握手或 HTTP 可达本身不是 bpy 证据）；证据缺失、实例不匹配、不 ok，或在没有在途真实 bpy 操作且超过策略时效时 MUST 为未就绪并给出 `bpy_not_ready`；合法的长时 bpy 操作在途时保留已有 ok 证据不被判 stale，悬挂由 engine 在途超时负责检测。`/status`、`/doctor` 与 `/health` MUST 使用同一 HealthService 就绪来源；`/status`、`/doctor` 可保留既有 legacy live 探测字段，但必须把结果写入证据缓存，且不能把探测成功直接当作 bpy 已就绪；健康采集器异常或超时 MUST 显式成为采集失败 issue，不得用默认值伪造成健康；HealthService 计算就绪与 `/health` MUST NOT 同步往返 Blender。

#### Scenario: 没有 Blender 时不假装就绪
- **WHEN** Gateway 能应答 /health 但没有 ready addon 或没有 bpy 就绪证据
- **THEN** 响应保留 ok:true 表示存活，同时 ready=false，issues 解释缺失的是 addon 还是 bpy 证据

#### Scenario: 采集失败不产生假绿
- **WHEN** 任一健康数据源读取抛错
- **THEN** /health 包含 health_collector_failed（或固定采集失败 issue）与错误来源，ready=false，且该结果与 /status、/doctor 一致

#### Scenario: 没有或过期的 bpy 证据不算就绪
- **WHEN** addon 已握手但尚无真实 bpy 操作证据，或缓存证据属于旧 instanceId/不 ok，或没有在途 bpy 操作且证据时间超过 bpyEvidenceMaxAgeMs
- **THEN** bpy issue 为 bpy_not_ready（evidence 标明 missing/stale/not_ready），ready=false；/health 不调用 addon.send；/status、/doctor 的 readiness 与该结果同源

#### Scenario: 长时 bpy 操作不被证据过期误报
- **WHEN** 已有 ok 的 bpy 证据，随后一个合法的 bpy 操作在途持续超过 bpyEvidenceMaxAgeMs（且未超过该操作的 timeout+grace）
- **THEN** 在途期间健康仍保持 ready（悬挂由 engine_inflight_overdue 检测）；操作完成回到空闲后若超过策略时效没有得到新证据，才产生 stale 的 bpy_not_ready

### Requirement: 探活失败保留可解释原因

Host 对 Gateway 的探活 MUST 区分超时、连接失败、非 2xx 响应、响应不可解析或格式错误、未知占用者等原因，并把原因、HTTP 状态（可用时）与耗时保留到 supervisor 日志、lastFailure 或诊断摘要中；失败 MUST NOT 只表现为一个无法解释的 null。

#### Scenario: 网关进程存活但响应不可解析
- **WHEN** 端口可连接但 /health 返回 HTML 或截断 JSON
- **THEN** 探活结果标明 malformed（含状态/有界摘要），supervisor 记录 probe_failed 原因；若达到重启条件，lastFailure 给出可读 root_cause

#### Scenario: 网关超时或拒绝连接
- **WHEN** 探活在超时时间内无响应，或连接被拒绝
- **THEN** 结果分别标明 timeout 或 connect 失败及耗时，日志事件可区分两者

### Requirement: 工具失败保留跨层关联与证据

Host MUST 将 Gateway/addon 失败中的 requestId、addonRequestId、jobId（可用时）、stage、root_cause、fix、retryable 与 evidence 保留到工具失败信封或可查询的文本中；解析失败的响应 MUST 保留真实 HTTP 状态、contentType 与有界 raw 摘要；`py_error` MUST 保留 traceback/异常类型摘要与 requestId，不得只归一成无上下文的普通字符串。

#### Scenario: addon 失败带证据返回 Host
- **WHEN** Gateway 返回的失败信封包含 evidence.traceback、requestId 与 addonRequestId
- **THEN** 工具回执文本或结构化字段可读到 requestId、addonRequestId 与有界 traceback 摘要，错误码与 stage 不被替换成泛化 backend_error

#### Scenario: 非 JSON 响应保留原始上下文
- **WHEN** Gateway 返回 HTTP 502 且 body 是 HTML
- **THEN** Host 失败信封保留 httpStatus=502、contentType、有界 raw 摘要与 requestId（若有），root_cause 指向响应不可解析而非笼统的 unreachable

#### Scenario: Python 脚本错误可定位
- **WHEN** blender_py 执行失败并返回 traceback 或 DSH_ACT_ERR
- **THEN** py_error 回执包含 requestId、阶段与 traceback 摘要，且 Gateway 侧记录对应失败事件
