# Spec Delta

## ADDED Requirements

### Requirement: 本地子会话身份由原生宿主逐次证明

插件 MUST 仅承认当前 Host 上经原生注册表和直属 spawn 活跃事件共同确认的子项。调用者的真实会话、Agent、Host 与角色 MUST 保留。单次请求的委派证明 MUST 经插件与自管 Gateway 的专用进程通道核对。外部请求字段、父会话名和历史记录均不能独立建立成员资格。

#### Scenario: 已发布的直属成员
- **WHEN** 原生事件、活跃对象、直接创建者及根一致，且成员显式请求附着到拥有者的 user-gui
- **THEN** 允许建立仅属于本次运行的成员关系，保持原始两份会话身份，写入仍须另行授权

#### Scenario: 证明不成立
- **WHEN** 证明缺失、失效、已用、属于其他进程、请求不匹配或关系不再活跃
- **THEN** 不提供委派权限，不把子项提升为主控，也不复用旧成员的授权

#### Scenario: 关系终止
- **WHEN** 运行结束、父子注销、插件卸载、通道断开或 owner 任期改变
- **THEN** 终止委派及后续写入，保持既有在途 Python 互斥，冷恢复需要新附着和新授权

## MODIFIED Requirements

### Requirement: A user-gui session is owned by one DSH session

每个 user-gui MUST 只归一个 `(hostId, dshSessionId)` 所有。原会话成员可以同时附着和读取。当前宿主逐次证明的本地直属 spawn 仅作为该 owner 的受托成员，持有独立会话标识，不得取得所有权。其他 DSH 会话 MUST NOT 附着或操作，并返回 `session_in_use`、当前 owner 与剩余时间。主项脱离、结束、宿主退出或 TTL 到期后释放所有权。

#### Scenario: Owner agents attach to one session
- **WHEN** a DSH session owns a user-gui and its main agent and a subagent both attach
- **THEN** both can read, see, and query presence without creating a second session

#### Scenario: Second DSH session is rejected
- **WHEN** another DSH session attempts to attach to the same user-gui
- **THEN** it receives `session_in_use` naming the owner and expiry and executes nothing

#### Scenario: Released session can be claimed
- **WHEN** the owner detaches or its DSH session ends
- **THEN** ownership is released and another DSH session can claim the same user-gui

### Requirement: Writes are coordinated by intra-session scope grants

拥有者域内的修改 MUST 声明作用域，支持 `exclusive`、`collection:<name>`、`prefix:<name>` 和 `object:<session_uid>`。无重叠可并行，重叠 MUST 以 409 `scope_conflict` 拒绝并说明持有者、范围及到期时间。只有主 Agent 可授予和撤销。子项不得继承授权。直属独立会话必须另有逐次宿主证明、当前附着和针对自身的授权。读取、观察与在场状态不要求写权限。

#### Scenario: Non-overlapping writes run concurrently
- **WHEN** two agents hold grants for disjoint collections or objects
- **THEN** both mutations execute without a session-wide writer lock

#### Scenario: Object scope falls back without a session UID
- **WHEN** an object scope has no session UID
- **THEN** `instanceId:scene:name:type` is used as the stable identifier and the receipt includes the readable object name

#### Scenario: Overlapping writes conflict
- **WHEN** an agent requests a scope that overlaps a live grant
- **THEN** it receives scope_conflict naming the holder, scope, and expiry and executes nothing

#### Scenario: Subagent does not inherit
- **WHEN** the main agent delegates work to a subagent
- **THEN** the subagent must obtain its own scope grant and does not inherit the parent's grants

#### Scenario: Reads do not require a grant
- **WHEN** an agent reads, captures see, or queries presence while another agent holds a grant
- **THEN** the read succeeds without acquiring a grant

#### Scenario: A detached agent cannot write
- **WHEN** an agent detaches and then calls a mutating operation on the same session
- **THEN** it receives `session_in_use` telling it to attach first, and the grants it held are released immediately rather than at their TTL

#### Scenario: A session without an owner stays readable
- **WHEN** the owner's heartbeat expires or the user-gui instance disconnects
- **THEN** the agents that were attached can still read the session and its presence, while a caller that never attached receives `session_in_use`

### Requirement: Attached owner agents keep write access after lease expiry

已附着的原主调用者在 owner 租期失效时重新写入 SHALL 依照既有规则恢复所有权。脱离者、子项及受托成员 MUST NOT 借过期重认或获得主控。

#### Scenario: Attached caller reclaims writes after TTL
- **WHEN** the owner lease has expired but the caller is still in the session's agent set
- **THEN** its write acquires ownership and proceeds without `session_in_use`

#### Scenario: Unattached caller is still rejected
- **WHEN** the owner lease has expired and the caller is not in the session's agent set
- **THEN** the write fails with `session_in_use`
