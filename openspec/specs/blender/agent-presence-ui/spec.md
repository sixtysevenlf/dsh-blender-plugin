# blender/agent-presence-ui Specification

## Purpose

定义 user-gui 会话中 agent 观察姿态与选择在用户视口里的只读可视化：每个成功观察绘制独立 frustum，多个 agent 可区分，且不移动用户视图或修改场景。

## Requirements

### Requirement: Every successful observation is visible as a frustum

For a user-gui session, the addon SHALL draw an independent frustum for each attached agent after any successful `see` observation: viewport, camera, or custom. A viewport observation SHALL freeze the pose at capture time; moving the user viewport afterwards MUST NOT move that agent's frustum. A full-window screenshot SHALL NOT create or replace a frustum pose.

#### Scenario: Viewport observation leaves a frozen frustum

- **WHEN** an agent runs `see` with the current viewport and then the user orbits the viewport
- **THEN** the agent's frustum remains at the captured camera position and orientation

#### Scenario: Camera and custom observations are drawn

- **WHEN** an agent runs `see` with `viewpoint=camera` or with `from`/`look_at`
- **THEN** a frustum matching that observation is drawn in the user's viewport

#### Scenario: Full-window screenshot does not move the frustum

- **WHEN** an agent runs `see` with `full=true`
- **THEN** the previously recorded pose is unchanged and a transient status-bar notice reports the full-window capture

### Requirement: Frustum geometry matches the captured image

The drawn frustum SHALL use the observation's projection and pixel dimensions, so its horizontal and vertical fields of view and aspect ratio match the captured image. A 1:1 capture SHALL produce a frustum whose cross-section is square; a 16:9 capture SHALL produce a 16:9 cross-section. Orthographic captures SHALL be drawn with parallel edges rather than a perspective apex.

#### Scenario: Aspect ratio is preserved

- **WHEN** an agent captures a 1:1 viewport and a 16:9 camera view
- **THEN** the two frusta show square and 16:9 cross-sections respectively

#### Scenario: Projection-less pose still uses its aspect

- **WHEN** a pose has lens information but no projection matrix
- **THEN** the addon uses the pose's pixel dimensions for aspect and labels the frustum as approximate rather than assuming a square

### Requirement: Agents are identifiable and distinguishable

Each presence entry SHALL have a stable opaque identifier and a human-facing short identifier. The addon SHALL label each frustum with its short identifier and display name by default. The default presence color SHALL be blue. Coloring each agent differently SHALL be available but disabled by default; when disabled all frusta use the configured presence color.

#### Scenario: Default labels

- **WHEN** two agents are attached
- **THEN** their frusta are labeled with distinct short identifiers such as A1 and A2, and both use the configured blue color

#### Scenario: Stable identity across activity

- **WHEN** an agent observes, changes selection, and observes again
- **THEN** its opaque identifier and short identifier do not change

#### Scenario: Optional per-agent colors

- **WHEN** per-agent coloring is enabled
- **THEN** attached agents receive visually distinct colors from the presence palette and keep them for the session

### Requirement: Presence entries can be hidden individually

The Blender sidebar SHALL list every attached agent with its short identifier, display name, last activity, and a per-row visibility control. Toggling the control SHALL hide or show only that agent's frustum, label, and selection outline. Hiding MUST NOT delete the agent's presence data or stop it observing. Hidden state SHALL survive redraws and SHALL reset when the presence entry disappears.

#### Scenario: Hide and restore one frustum

- **WHEN** the user hides agent A1 in the sidebar and then shows it again
- **THEN** only A1's drawing disappears and returns, while A2's drawing is unaffected

#### Scenario: Hidden agent remains listed

- **WHEN** A1 is hidden
- **THEN** A1 still appears in the sidebar with its last activity

### Requirement: Presence appearance is configurable in Blender preferences

Blender preferences SHALL expose the default presence color, per-agent coloring, and short-ID labels. Changes SHALL apply to subsequent redraws without restarting Blender. Invalid colors MUST fall back to the default blue rather than raising an error.

#### Scenario: Preference changes take effect

- **WHEN** the user changes the presence color in preferences
- **THEN** visible frusta use the new color on the next redraw

#### Scenario: Invalid color is rejected safely

- **WHEN** a stored or supplied color is not a valid hex color
- **THEN** the addon uses the default blue and continues drawing

### Requirement: DSH web sidebar exposes the presence list

The DSH web client SHALL provide a right-sidebar tab listing connected Blender sessions and their agents. Each row SHALL include the agent's short identifier, display name, last activity, and whether its observation is current. The `/blender-presence` action SHALL open that tab. The list MUST be fetched on demand or by polling.

#### Scenario: Command opens the panel

- **WHEN** the user runs `/blender-presence`
- **THEN** the DSH sidebar selects the Blender presence panel without sending a chat message

#### Scenario: No agents in the web panel

- **WHEN** the panel is opened with no attached agents
- **THEN** it shows an empty state rather than stale entries

### Requirement: DSH web sidebar controls virtual-gui permission

The Blender Presence tab and the Blender configuration page (opened from the installed plugin row and Settings → Blender) SHALL expose a `virtual-gui` permission switch, initialized from plugin config `allowVirtualGui` (default `false`). Only an authenticated human owner MAY change it through the DSH connection RPC; when the RPC is unavailable the switch MUST be disabled. Turning it off MUST deny the next `virtual-gui` start before any Gateway probe or Blender process.

#### Scenario: Default is denied

- **WHEN** the plugin starts with the default configuration
- **THEN** the switch is off and an agent virtual-gui start returns `virtual_gui_not_allowed` without spawning Blender

#### Scenario: Human enables and disables the switch

- **WHEN** the human toggles the switch on and then off in the panel
- **THEN** the first subsequent start may create a session, and the next start after turning it off is refused again

### Requirement: DSH Plugins page gates virtual-gui on its prerequisites

The DSH web client SHALL expose the Blender configuration page from the installed `dsh-blender-plugin` plugin row (`plugins.row.config`) and Settings (`settings.section`), with the `virtual-gui` switch and prerequisite state; it MUST NOT register under `plugins.item`. Turning the switch on SHALL first read `/doctor` `virtualGui` through an authenticated host RPC; when a prerequisite is missing, the configuration page SHALL ask whether to install it and keep the switch off if declined.

#### Scenario: Missing dependency prompts before enabling

- **WHEN** the human turns the switch on while a required prerequisite is missing
- **THEN** the configuration page asks whether to install it, and declining leaves the switch off and starts no install command

### Requirement: DSH Plugins page installs and reports missing prerequisites

The Blender configuration page SHALL keep a supported one-click install open with progress, then re-check `/doctor` and enable only when every required prerequisite is ready. Manual prerequisites SHALL show their command and steps. If an enabled `virtual-gui` later loses a required dependency, the configuration page and the Blender Presence tab SHALL show it with install or disable actions; the state MUST NOT be silently ignored.

#### Scenario: Install stays visible and re-checks

- **WHEN** the human accepts a supported one-click install
- **THEN** the configuration page remains open with the running install output, then re-checks `/doctor` and only enables the switch when every required prerequisite is ready

#### Scenario: Dependency disappears while enabled

- **WHEN** an enabled `virtual-gui` loses a required prerequisite
- **THEN** the configuration page and the Blender Presence tab show the missing dependency and offer install or disable actions

### Requirement: DSH web sidebar reports connected GUI Blenders

The Blender Presence tab SHALL show every ready GUI Blender connected to the Gateway, split into `user-gui` and `virtual-gui` counts, and MUST NOT count headless workers. Rows for `virtual-gui` agents SHALL use a distinct purple marker with a `virtual-gui` label; `user-gui` rows keep their agent color.

#### Scenario: Panel shows connected GUI Blenders

- **WHEN** one user-started Blender window and one virtual-gui window are connected to the Gateway
- **THEN** the panel reports two GUI Blender connections as `user-gui 1 · virtual-gui 1` and the virtual-gui agent row is marked purple

### Requirement: DSH TUI exposes presence through an explicit command

The DSH TUI SHALL provide `/blender presence` and render the presence rows as a text table only when the user explicitly runs that command. The table SHALL include each agent's short identifier, display name, last observation kind, last activity, and session instance. Presence data MUST NOT be auto-injected into the TUI conversation.

#### Scenario: TUI command renders a table

- **WHEN** the user runs `/blender presence` in the DSH TUI
- **THEN** it prints the current agents as a text table without opening a sidebar or sending a chat message

#### Scenario: No agents in the TUI command

- **WHEN** the user runs `/blender presence` with no attached agents
- **THEN** it prints a zero-agent empty state rather than stale entries

### Requirement: DSH web client keeps the authenticated RPC bound

While the DSH client provides the `connection` service with `rpc.call`, the Blender web client SHALL keep the authenticated RPC bound for as long as that injected scope is alive. Disposing that scope SHALL clear the binding only if it still refers to the same RPC. While bound, the Blender Presence tab and configuration pages MUST use it and MUST NOT report the DSH connection service as unavailable.

#### Scenario: Connection service remains usable after wiring

- **WHEN** DSH provides a `connection` service with `rpc.call` and the injected scope is active
- **THEN** the Presence tab and configuration pages obtain the bound RPC and show actual permission and prerequisite state instead of reporting the DSH connection service as unavailable

#### Scenario: Scope disposal clears the binding

- **WHEN** the injected connection scope is disposed
- **THEN** the stored RPC becomes `null` and the permission switch is disabled; disposing an older scope MUST NOT clear a newer binding

### Requirement: Web UI reads Gateway host data through host RPC

The Blender web client SHALL read and update Gateway host data (Presence state, @-mention scene items, selection latest/consume) through the authenticated DSH host RPC bound to the connection scope. It MUST NOT require or hardcode a Gateway port, localStorage backend override, or direct browser fetch to the Gateway; only an owner peer MAY call the proxy and only allowlisted host operations and validated payloads are accepted.

#### Scenario: Browser works without Gateway port configuration

- **WHEN** the host effective Gateway port is custom and the browser has no backend override configured
- **THEN** Presence, @ mentions, and the selection bridge still load and update through the host RPC

#### Scenario: Gateway and DSH errors stay attributed

- **WHEN** the Gateway is unreachable
- **THEN** the host RPC returns a structured Gateway failure and the UI reports a Gateway problem; when the DSH connection RPC is unavailable, the UI reports the DSH connection service as unavailable

#### Scenario: Switching is not reported as Gateway unavailable

- **WHEN** the host binding rejects a Web RPC proxy operation because a port switch is in progress
- **THEN** the host returns `switch_in_progress` with object details carrying `phase`, `startedAt` and optional `targetPort`, does not contact the Gateway, and the UI shows switching instead of `gateway_unreachable`

#### Scenario: Proxy rejects non-owner and arbitrary routes

- **WHEN** a non-owner peer calls the proxy or requests an unlisted route, method, or payload
- **THEN** the host RPC returns forbidden or invalid_params and does not contact the Gateway

### Requirement: Host RPC failures use a stable object-details envelope

All `/dsh-blender` host RPC failures SHALL return `{ok:false, error:{code, message, details}}` where `details` is a plain object and never `undefined`, `null`, or an array. A failure with no extra information MUST use `{}`; existing operation-specific fields (such as DNN `savedForNextStart`, `applied`, or `revision`) MUST be preserved. Web proxy failures MUST use this same envelope.

#### Scenario: Permission and panel failures always carry object details

- **WHEN** the virtual-gui permission switch or panel operation fails without additional fields
- **THEN** the returned failure has `details` equal to a plain object and no existing business field is replaced by a generic error shape

#### Scenario: DNN failure fields are preserved

- **WHEN** a DNN apply failure reports save-for-next-start, applied status, or revision information
- **THEN** those fields remain in `details` as an object and the configuration page can render the failure without replacing them

#### Scenario: Proxied Gateway failure keeps its attribution

- **WHEN** a proxied Gateway call fails or is unreachable
- **THEN** the host RPC returns the same failure envelope with an object `details` that identifies the Gateway stage, preserves the upstream error code/business fields where present, exposes no arbitrary URL, and reports unreachable as `gateway_unreachable`

### Requirement: Blender 配置页可以查看和修改 Gateway 端口

Blender 配置页（已安装插件行配置与 Settings → Blender 共用）必须（SHALL）显示当前 profile 的 Gateway effectivePort、端口来源、锁定状态、Gateway 状态与会话摘要，并允许在未被显式覆盖锁定时提交新端口。提交端口时若存在可停止的活跃会话，配置页 MUST 显示会话类别/摘要并携带当前占用 revision，只有确认同一 revision 后才停止会话并重启；starting virtual-gui 或 activePy 必须直接阻塞且不提供确认。取消、revision 过期或切换进行中时不得改变状态；只有配置与共享登记提交且新 Gateway 激活后才显示成功；失败按 `switch_failed.error.details.recovery` 保持、恢复或显示降级状态，不得声称原端口可用或新端口生效；已停止会话须通过 `recovery` 如实报告且不得声称恢复。端口操作通过 owner-only DSH host RPC 完成，不得让浏览器直接访问 Gateway，也不使用 confirm token 或 TTL。

#### Scenario: 无活跃会话时直接保存端口

- **WHEN** 用户在配置页提交一个合法的新端口且当前没有活跃会话
- **THEN** 配置页显示切换中状态，host 停止旧 Gateway、启动新端口 Gateway，提交当前 profile 配置与 shared registry，并通过匹配的 boot guard 激活新 Gateway 后显示成功及新的 effectivePort/来源/锁定状态

#### Scenario: starting 或 activePy 直接阻塞且无确认入口

- **WHEN** 提交端口切换时存在 starting virtual-gui 或任何 activePy 操作
- **THEN** host 返回 `switch_blocked` 的 object-details failure，`canConfirm` 为 false，配置页不显示确认按钮且不停止会话或 Gateway

#### Scenario: 有活跃会话时需要确认

- **WHEN** 用户在存在 user-gui 或 virtual-gui 活跃会话时提交新端口
- **THEN** host 返回需要确认的会话摘要，配置页不停止会话也不重启 Gateway；用户确认后才停止会话并切换，用户取消则保持原端口和会话

#### Scenario: Stale or concurrent confirmation is rejected

- **WHEN** 用户确认时携带的占用 revision 已过期，或同一端口切换已有请求在进行中
- **THEN** host returns `confirmation_stale` with the new occupancy summary or `switch_in_progress`, does not stop any session, and the configuration page refreshes to the current state

#### Scenario: Confirmation discloses interrupted background work

- **WHEN** active headless jobs or vision worker calls exist while the switch requires session confirmation
- **THEN** the confirmation summary states that stopping the old Gateway will interrupt those background jobs/workers, while they are not counted as session occupancy

#### Scenario: 显式覆盖锁定端口

- **WHEN** 当前 profile 通过显式 DSH 插件配置、环境变量或显式配置文件覆盖了端口
- **THEN** 配置页只读显示 effectivePort 与来源，禁用端口输入，提交请求返回锁定错误且不修改配置

#### Scenario: Invalid port value is rejected

- **WHEN** 用户在配置页提交 `0`、`65536`、非整数或缺失端口值
- **THEN** host returns `invalid_params` with an object `details` `{field:'port', reason}`; the configuration page does not write profile config, stop sessions, or restart the Gateway

#### Scenario: Same port is rejected without switching

- **WHEN** 用户在配置页提交与当前 effectivePort 相同的端口（即使同时带有确认和 revision）
- **THEN** host returns `invalid_params` with an object `details` `{field:'port', reason}`; no config write, guard, session stop, or Gateway restart occurs

#### Scenario: 切换失败保留或恢复旧端口

- **WHEN** 端口切换因停止失败、会话清理失败、新端口启动失败、新 Gateway ready 后的配置/共享登记提交失败或激活失败而失败
- **THEN** 配置页显示带失败阶段/恢复状态的 `switch_failed` 结构化错误，按恢复结果保持、恢复或显示降级状态，不显示新端口已生效；若已停止会话，`recovery.stoppedSessionIds` 等字段如实报告且 UI 不显示会话已恢复；即使重启旧 Gateway 失败也不显示成功

#### Scenario: DSH 连接服务不可用时端口区禁用

- **WHEN** DSH connection RPC 未绑定或不可用
- **THEN** 端口输入与保存操作禁用，配置页显示 DSH 连接服务不可用，而不是误显示端口已保存或 Gateway 可用
