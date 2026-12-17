# Spec Delta

## ADDED Requirements

### Requirement: Addon discovers Gateway endpoints from a shared registry

Blender add-on 必须（SHALL）读取用户级共享端点登记目录，不需要 DSH 环境变量即可发现本机活跃 host，并在 N 面板列出 hostId、可读 profile 标签、端口与时间；用户可以选择目标 host 或继续手工输入端口。共享根按 `DSH_BLENDER_SHARED_HOME` → 本地 `shared_home` 偏好 → 默认用户级目录解析，登记文件按 hostId 哈希命名。addon MUST 校验固定 schema、loopback 地址、端口范围与时间单位、执行 TTL 检查、忽略损坏/过期记录，并 MUST NOT 把登记当作认证来源或在未经用户选择时自动连接未知 host。

#### Scenario: N 面板列出多个发现目标

- **WHEN** profile web 与 profile desktop 的 host 同时运行并在共享 runtime 写出登记
- **THEN** user-gui addon 的 N 面板列出两个 host 条目与端口，用户可以选择其中一个作为目标

#### Scenario: 无效或过期登记被忽略

- **WHEN** 共享目录中存在损坏 JSON、非 loopback 地址、越界端口、过期 TTL 或已死亡 pid 的记录
- **THEN** addon 不显示/不连接这些条目，也不因它们修改当前已选端口

#### Scenario: 手工端口入口保留

- **WHEN** 用户没有选择任何发现的目标
- **THEN** addon 仍允许输入手工 Gateway 端口并按既有显式优先级连接

#### Scenario: Shared home can be pointed at the host directory

- **WHEN** host 与 addon 使用非默认共享目录，并通过 `DSH_BLENDER_SHARED_HOME` 或 addon 本地 `shared_home` 指向同一路径
- **THEN** addon 从该目录读取登记并列出 host，而不是只扫描本机默认路径；未配置时不猜测其他 OS 的路径

#### Scenario: Malformed registry schema is ignored

- **WHEN** 登记文件缺少必填字段、时间单位错误、JSON 不是普通对象或超过大小上限
- **THEN** addon 忽略该条目并保留当前已选端口，不将其显示为可连接目标

### Requirement: Addon binds a chosen host and prompts before following a port change

用户从发现端点选择目标后，addon SHALL 在本地偏好保存 hostId 与端口绑定；手工端口或未绑定连接不触发跟随提示。偏好中的 `gateway_port=0` 表示未设置，手工端口与 host 绑定互斥，旧的非零端口值保留为手工端口；`auto_follow` 默认 false，`shared_home` 默认为空。当绑定 host 的登记端口变化且未被显式覆盖锁定时，addon MUST 在 Blender 内提示用户确认是否跟随；自动跟随必须（SHALL）是默认关闭的首选项，只有用户显式开启后才自动更新端口并重连。显式 `DSHBB_GATEWAY_PORT` 或锁定的手工偏好 MUST 优先并抑制跟随提示。偏好由主线程写入，连接线程只读取不可变快照。

#### Scenario: 绑定 host 端口变化时提示确认

- **WHEN** addon 已绑定 host A，host A 切换端口后 addon 连接断开，且没有显式锁定
- **THEN** Blender 内出现确认提示；用户确认后 addon 更新该绑定的端口并重连，用户拒绝则保持断开且不擅自改配置

#### Scenario: 登记端口回到绑定端口时清除待确认提示

- **WHEN** addon 已绑定 host A 并出现端口变化确认提示，随后共享登记显示 host A 的端口回到当前绑定端口
- **THEN** addon 清除待确认提示，不再显示等待确认，不修改 `bound_port`，也不重连到其他端口

#### Scenario: 自动跟随默认关闭

- **WHEN** 用户从未开启自动跟随，绑定 host 的端口发生变化
- **THEN** addon 只提示、不自动重连；只有用户在偏好中显式开启自动跟随后，下一次已校验的端口变化才会自动更新并重连

#### Scenario: 显式覆盖抑制跟随

- **WHEN** addon 设置了 `DSHBB_GATEWAY_PORT` 或手工端口锁定，同时发现了一个不同端口
- **THEN** addon 保持显式端口，不显示跟随提示，也不自动切换

#### Scenario: 未绑定手工连接不提示

- **WHEN** 用户仅手工输入端口连接，没有选择过 hostId
- **THEN** 即使共享登记中出现其他 host 或端口变化，addon 也不弹出绑定跟随提示

#### Scenario: Choosing a host and entering manual port stay mutually exclusive

- **WHEN** 用户先选择 host A 绑定，再输入手工端口，或先输入手工端口再选择 host B
- **THEN** 选择 host 会保存 `bound_host_id`/`bound_port` 并清空手工端口，输入手工端口会清空绑定；两者不会同时作为有效连接目标

#### Scenario: Legacy non-zero port preference becomes a manual port

- **WHEN** 升级前 addon 偏好里存在非零的 Gateway 端口且没有 host 绑定
- **THEN** 该值作为手工端口保留，`gateway_port=0` 表示新安装未设置，不自动尝试发现或绑定 host

### Requirement: Addon uses one resolved endpoint and preserves protocol 13

addon 的 WebSocket 与 selection HTTP 必须（SHALL）使用同一解析端点，优先级为显式 `DSHBB_GATEWAY_PORT` → 非零手工 Gateway Port 偏好 → 选中的绑定 host 端点 → 生成默认端口；MUST NOT 保留独立的默认 backend URL 或可独立覆盖的场景属性。绑定 hostId 只保存在 addon 本地偏好；握手字段、protocol 13、命令集合与 addon 版本必须保持不变，一个 addon 同时只连接一个 host。

#### Scenario: 绑定目标同时用于 WS 与 selection

- **WHEN** 用户选择发现的目标 host B（端口 P）作为绑定
- **THEN** addon 的 WebSocket 目标与 selection POST URL 都使用 127.0.0.1:P，且本地绑定记录 hostId 与 P

#### Scenario: Selection 失败提示使用解析后的端点

- **WHEN** selection POST 失败
- **THEN** 提示包含当前解析的 Gateway 端点/端口，而不是硬编码旧默认或独立场景属性值

#### Scenario: 握手契约不变

- **WHEN** 2.1.1 addon 连接 3.1 host
- **THEN** handshake 仍为 protocol 13 且没有新增必填字段；绑定信息只影响 addon 侧选择与提示，不改变 wire 消息形状
