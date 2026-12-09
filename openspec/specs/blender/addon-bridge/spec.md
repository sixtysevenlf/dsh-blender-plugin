# blender/addon-bridge Specification

## Purpose
定义 Gateway 与 Blender addon 之间的 wire 契约和会话运行时：用一份声明生成命令表与参数校验器，用有界队列、单一 Failure 信封、独立 presence 消息和基于 code 的 pause 判定，保证 2.1.1 addon 在 protocol 13 下与旧版行为一致。

## Requirements

### Requirement: The wire command surface has one declaration

addon 必须（SHALL）在一份纯 Python 声明中定义每个 wire command 的名称、参数 schema、gate、pause-safety、网络需求和 handler。该声明必须（MUST）生成 25 个 registered commands 加 transport-only 的 `ping`，即 26 个 wire commands。每个会被 dispatch 校验的 handler 参数都必须在该声明中出现；handler 需要未声明参数即构成声明错误。测试、文档、TypeScript 和 addon 内不得再维护第二份手写命令表。

#### Scenario: Counts and names match the declaration

- **WHEN** 读取生成的命令表
- **THEN** registered commands 为 25、wire commands 为 26，名称与 catalog 和 behavior matrix 完全一致

#### Scenario: Handler parameters are declared

- **WHEN** 一个已注册命令的 handler 需要参数
- **THEN** 声明和生成 schema 包含该参数，dispatch 可以带该参数到达 handler

#### Scenario: Unknown command is rejected

- **WHEN** host 发送声明中不存在的命令
- **THEN** addon 返回结构化 Failure（`ok=false`，含 code 与 fix），不调用任何 handler

#### Scenario: A declaration change propagates

- **WHEN** 在声明中新增或修改一个命令后未重新生成
- **THEN** gate 失败并指名未同步的生成物，而不是让运行时读到旧表

### Requirement: Parameters are validated before dispatch

除 `ping` 外，每个 wire command 必须（SHALL）在 handler 运行前按生成的 schema 校验参数。缺少必填项、未知参数、类型错误或越界必须（MUST）返回结构化 Failure，指名参数和期望形式，不得进入 handler，也不得暴露 Python traceback。

#### Scenario: Missing required parameter

- **WHEN** 一个需要 `path` 的命令收到空参数
- **THEN** 返回参数错误 Failure，handler 未被调用，场景无副作用

#### Scenario: Unknown parameter

- **WHEN** 命令收到声明中不存在的参数
- **THEN** 返回参数错误 Failure，并列出未知参数名

#### Scenario: Valid parameters reach the handler

- **WHEN** 参数满足 schema
- **THEN** handler 收到校验后的值并正常返回

#### Scenario: Polling job key is declared

- **WHEN** host 调用 `poll_hunyuan_job_status` 的 `job_id` 或 `poll_rodin_job_status` 的模式相关键
- **THEN** 该参数在声明和 schema 中，校验后到达真实 handler

#### Scenario: Every declared parameter has a schema

- **WHEN** 一个 wire command 声明了参数
- **THEN** 每个参数都有生成的 type/required 规则，数值和枚举参数在适用时声明 minimum/maximum/enum；类型错误的非截图参数在 handler 运行前返回 `invalid_params`

### Requirement: The session command queue is bounded

addon 必须（SHALL）使用一个有声明容量的命令队列。队列满时，新命令必须（MUST）被拒绝并返回可重试的 `busy` Failure，不得静默丢弃、阻塞连接线程或无限增长。停止 addon 时，队列中尚未执行的命令必须（MUST）收到结构化终止 Failure。

#### Scenario: Queue overflow returns busy

- **WHEN** 主线程尚未消费命令且队列已达到容量
- **THEN** 下一条命令返回 `busy` Failure，含 retryable 与当前容量

#### Scenario: Queued commands run on the main thread

- **WHEN** 连接线程把命令放入队列
- **THEN** 主线程按 FIFO 取出并执行，执行期间连接线程继续处理协议消息

#### Scenario: Stop rejects queued work

- **WHEN** addon 在队列非空时停止
- **THEN** 每条未执行命令收到终止 Failure，连接关闭，队列被清空

### Requirement: Addon failures use one envelope

addon 的所有命令失败必须（SHALL）使用同一个 Failure 信封：`ok=false`、`code`、`stage`、`fix` 和 `retryable`。暂停、终止、未知命令、参数错误、队列满和内部错误必须（MUST）映射到稳定 code；不得再用本地化消息正则判断失败类型。成功回执保持现有字段。Host 消费者必须（MUST）在 `ok=false` 时判失败，即使过渡期 `status` 缺失，也不得用本地化文本判断失败类型。

#### Scenario: Paused write fails with a code

- **WHEN** 会话处于 pause 且命令需要写场景
- **THEN** 回执为 Failure，code 表示暂停，未执行 bpy 写入

#### Scenario: Host consumes ok=false without status

- **WHEN** 失败回执带 `ok=false` 但没有过渡期 `status`
- **THEN** host 仍走失败路径并使用 code/stage

#### Scenario: Failure shape is stable

- **WHEN** 任意失败路径返回
- **THEN** 消费者只依赖 code/stage/fix/retryable，不解析人类可读文本

### Requirement: Presence is an independent additive message

Gateway 必须（SHALL）通过独立的 `presence_update` 消息把 presence 推送给 addon，且只在 addon 握手声明该 capability 时发送。presence 状态必须（MUST）只来自 `presence_update`。过渡期内旧 host 仍可能在 `get_viewport_screenshot` 中携带旧 `presence` 参数：addon 必须（MUST）接受但忽略该参数，不得用它推导 presence；该参数只保留到旧 host 支持结束，之后必须（MUST）删除。未声明该 capability 的旧 addon 不得收到该消息，旧 host 的截图路径保持不变。

#### Scenario: Capability negotiated

- **WHEN** addon 握手声明 presence capability
- **THEN** 状态变化时 Gateway 发送 `presence_update`，addon 更新状态，截图请求的参数形状不变

#### Scenario: Capability absent

- **WHEN** addon 未声明 presence capability
- **THEN** Gateway 不发送 `presence_update`，继续使用旧截图路径，旧 addon 兼容

#### Scenario: Legacy presence parameter is accepted and ignored

- **WHEN** 旧 host 在 `get_viewport_screenshot` 中携带 `presence` 参数
- **THEN** addon 接受该参数但不改变 presence 状态，presence 仍只由 Gateway 的 `presence_update` 发布；该参数在旧 host 支持结束后删除

#### Scenario: Presence state reaches the drawing layer

- **WHEN** addon 收到合法的 `presence_update`
- **THEN** addon state 和 `presence_draw` 的 viewport/sidebar 快照都反映新的 rows；不需要截图来应用 presence

#### Scenario: Legacy presence-only screenshot stays successful

- **WHEN** 旧 host 发送只带 legacy `presence` 参数、没有 filepath 的 `get_viewport_screenshot`
- **THEN** addon 接受并忽略该参数，保持旧的 success receipt，且不改变 presence state

#### Scenario: Presence update is fire-and-forget

- **WHEN** Gateway 发布 `presence_update`，rows 位于 `params.presence`
- **THEN** addon 应用它，不创建 pending requestId，也不触发 request/response 超时

### Requirement: Settings have one store and one acknowledgement

addon 必须（SHALL）用单一 settings store 保存会话设置，带 epoch、revision 和一把锁。连接线程可立即应用的键（runtime、env、diagnostics、features）直接应用；需要 bpy 的键（engine、capture）进入主线程队列。每个 `(epoch, revision)` 必须（MUST）恰好产生一个 acknowledgement，列出 applied、pending、ignored、failed 和 blocked-by。未知键必须被忽略并报告。

#### Scenario: Unknown key is ignored and reported

- **WHEN** host 发送 addon 不认识的键
- **THEN** 连接成功，键出现在 `ignored`，可见行为不变

#### Scenario: Unknown-only revision is acknowledged

- **WHEN** 一次 settings_update 只包含未知键
- **THEN** 恒返回一个 settings_update_ack，ignored 列出该键

#### Scenario: Main-thread key is pending then applied

- **WHEN** settings 包含 `engine.default` 或 `capture.shading`
- **THEN** 首个 ack 标记 pending，主线程应用后第二个 ack 标记 applied，且 bpy 只在主线程被访问

#### Scenario: Mid-session update applies a diff

- **WHEN** 会话进行中收到新 revision
- **THEN** 只重新应用变化的键，ack 报告结果，后续回执带 settings revision

### Requirement: All bpy access runs on the main thread

connection、session 和 dispatch 线程必须（SHALL NOT）直接调用 bpy。命令 handler、settings 应用和场景读写必须（MUST）经主线程 dispatcher 执行，并通过显式 context 获取会话状态。线程归属必须可被测试断言。

#### Scenario: Connection thread receives a command

- **WHEN** socket 线程解析到一条命令
- **THEN** 命令只被放入队列，bpy 调用发生在主线程

#### Scenario: Handler context is explicit

- **WHEN** handler 执行
- **THEN** 它接收显式的 `CommandContext`，不读取共享的 server 私有字段；pause、settings、presence 等 session state 通过 context/dispatcher 获取。主线程的 bpy scene 内容读取仍可使用 `bpy.context.scene`；`ctx.scene_snapshot()` 是会话状态快照，不替代完整 scene 数据。

#### Scenario: Main-thread tick refreshes context snapshots

- **WHEN** 主线程 timer tick 在命令执行前运行
- **THEN** context 的 scene/pause/presence 快照反映当前 bpy 状态；handler 不读取 server 私有字段，bpy scene 内容读取仍限定在主线程。

### Requirement: Pause is decided by Failure code

addon 必须（SHALL）在 handler 前执行 pause gate，并用 Failure code 判断暂停与终止，不得依赖本地化消息正则；host 消费者同样必须（MUST）按 code 判断 pause。需要写场景的命令在 pause 时必须返回暂停 Failure 且不产生 bpy 副作用；pause-safe 和只读命令按现有规则继续运行。

#### Scenario: Paused write is blocked

- **WHEN** 会话 pause 且命令会修改场景
- **THEN** 返回暂停 Failure，场景未改变

#### Scenario: Pause-safe command still runs

- **WHEN** 会话 pause 且命令被声明为 pause-safe
- **THEN** 命令正常执行并返回结果

#### Scenario: Localized text does not decide pause

- **WHEN** 失败文本不含既有中文/英文关键词但 code 表示暂停
- **THEN** gate 仍按 code 判定为暂停，行为与含关键词时一致

### Requirement: The wire contract stays compatible

本 change 必须（SHALL）保持 protocol 13、25 个 registered commands 和 26 个 wire commands 不变，wire 消息的现有字段和 handshake 形状保持兼容。addon 版本为 2.1.1；2.1.0 artifact 只作为负向 fixture，严格版本门和拒绝行为仍由 `alpha-2e-host-release` 拥有。

#### Scenario: Handshake remains protocol 13

- **WHEN** 2.1.1 addon 连接 3.1 host
- **THEN** handshake 成功，版本和 protocol 与改造前一致

#### Scenario: No dual stack

- **WHEN** 检查 addon 命令与消息路径
- **THEN** 不存在为 2.1.0 保留的第二套命令或兼容 shim
