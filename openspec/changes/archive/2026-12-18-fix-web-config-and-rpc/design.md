# Design

## Context

见 `proposal.md` 的 Why。当前浏览器入口 `src/surfaces/web/index.ts` 的 `wireSettings` 向 DSH slot `plugins.item` 注册 Blender 配置卡，`wireConnection` 在 `ctx.inject(['connection'], ...)` 回调里先绑定 `presenceRpc`，再把清理函数直接传给 `scopedEffect`。DSH 0.3.0-rc.3 的插件管理器约定是：`plugins.item` 保留给官方内置插件（显示在「内置插件配置」分组）；第三方已安装组合包的配置应通过 `plugins.row.config`（key 为 `<包名>#<行 id>`）或 `plugins.bundle.config` 提供，设置页通过 `settings.section` 提供。Cordis 的 `effect(execute)` 立即执行 `execute`，并从它的返回值收集 disposer；返回 `undefined` 合法，因此误用不会抛错或触发类型错误。

端口问题有两个层面。默认值层面：`contracts/source/protocol.json` 的 `gateway.defaultPort`、`src/host/backend/index.ts` 的 fallback、`src/surfaces/web/data/constants.ts` 的 `DEFAULT_BACKEND`，以及 addon 的生成 `GATEWAY_DEFAULT_PORT` 与 `DEFAULT_DSH_BACKEND` 都指向 39877；本机 `.wslconfig` 使用 `[wsl2] networkingMode=mirrored`，WSL `/proc/sys/net/ipv4/ip_local_port_range` 为 `36430 40525`，Windows 侧 bind `127.0.0.1:39877`（以及同段 40000/41000）实测 `EADDRINUSE` 但无可见监听者，29877 实测可 bind，并避开当前 WSL 预留段、Windows 动态端口段 49152–65535、常见 Linux ephemeral 端口段 32768–60999 以及 Blender MCP 98xx 段。结构层面：host `resolveHttpPort()` 的候选文件列表与 runtime `loadConfig` 的层列表不完全一致（缺少 home config）；`spawnGatewayChild(port)` 只传了 `--port`，没有显式覆盖继承的 `DSH_BLENDER_GATEWAY_PORT`；Gateway 入口虽以 CLI `--port` 监听，但 `runtime.config.gatewayPort` 仍来自 env/配置文件；两个 virtual-gui provider（`runtime/display/win-hidden-desktop.ts`、`runtime/display/linux-xvfb-virtualgl.ts`）把 `this.options.config.gatewayPort` 注入子 Blender；浏览器 Presence/选区桥/@ 提及直接 fetch `DEFAULT_BACKEND`，并允许 localStorage/全局变量/ctx.config 覆盖；addon 的 `dshbb_backend_url()` 使用独立的 `DEFAULT_DSH_BACKEND` 与场景属性，而不是它拨号 WS 的 Gateway 端口；`hostIdentity()` 在 `DSH_HOST_ID` 未注入时回退为 hostname+username 哈希，同机多 DSH 实例可能共享 hostId。当前机器上 `~/.dsh/profiles/{desktop,web,dsh-tui}` 是 profile 配置目录，但插件 home 解析为 `DSH_BLENDER_HOME` → `$DSH_HOME/dsh-blender` → `~/.dsh/dsh-blender`，默认只有一个共享 home。

共享 home 在多 profile 同时运行时存在真实冲突：`runtime/services/jobs/store.ts` 的 JobStore 以单一 writer 设计，`queue/queue.json` 与 `queue/events.jsonl` 在多个 Gateway 进程间会互相覆盖；host state、profile 配置与 DNN `vision/runtime.json` 也会互相覆盖。当前 `vision/models/` 与 `vision/cache/` 在同一 home 下可共享，但模型选择与 manifest 没有跨 profile 的隔离/并发规则。`runtime/gateway/owner.ts` 的 owner 状态在 home 的 `state/gateway-<port>.json`，改为 profile 私有 home 后，跨 profile 的端口占用信息必须迁到共享 runtime，否则另一个 profile 的 Gateway 看不到占用者。

已采纳的方向：Gateway 不提供独立 Web UI，也不支持脱离 DSH 独立运行；DSH host 是唯一边界，拥有 effectivePort 与 Gateway 生命周期；所有 Gateway 侧消费者从 effectivePort 派生；浏览器通过 owner-only DSH host RPC 读取/更新 Gateway host 数据；addon 的 WS 与 selection HTTP 共用同一 Gateway 端点；端口变更由 host 控制（配置页保存或插件重载），旧 Gateway 停止并释放旧端口；host 身份按 DSH 实例唯一；插件 home 按 profile 隔离，用户级共享目录承载端点登记、跨 profile owner 与共享视觉资产。

本机 DSH Desktop 0.3.0-rc.3 的插件上下文可取得 `profileContext`（提供 `name` 与 `dir`），但全量搜索没有 `DSH_HOST_ID`；因此 hostId 不能只依赖宿主注入。`/lease` 路由同时承担 Gateway session action dispatcher，公开路由稳定为 29 条；现有 `stop` action 只停止 virtual-gui，user-gui 通过 `release` 释放，`DisplayProvider.health()` 已存在但尚无调用点；virtual-gui 的 starting 只存在于私有 `pending` 集合，尚未形成带 provider/display 的会话记录。本设计在这些现有结构上做最小改动。

## Goals / Non-Goals

**Goals:**

- Blender 配置只从已安装插件行配置与 Settings → Blender 进入，不在内置插件配置分组出现。
- 只要 DSH 的 `connection` 服务 scope 存活，authenticated RPC 就保持绑定；仅在该 scope 被 dispose 且仍是同一绑定时清空。
- 测试能直接捕获 `effect` 语义误用：至少包含一个使用真实 `@deepseek-ai/cordis` `Context` 的回归测试，以及明确的绑定/解绑状态断言。
- Gateway、DSH host/runtime 与 Blender addon 的默认端口统一迁移到 29877；旧默认 39877 与 9877 只保留在历史记录、测试或明确历史说明中。
- DSH host 拥有唯一 effectivePort：Gateway 实际监听端口、Gateway runtime config、host 工具、virtual-gui 子进程、诊断、配置页端口操作与 Web host RPC 代理全部使用同一端口；不引入 Gateway Web UI 或 standalone Gateway 模式。
- 配置页可以查看和修改当前 profile 的 Gateway 端口；保存后由 host 做实时会话占用检测并按确认流程内部热重启；显式覆盖来源在配置页只读显示。
- 浏览器不再需要知道或配置 Gateway 端口：Presence、选区桥、@ 提及与端口操作全部经 authenticated host RPC；非 owner 或不在白名单的请求被拒绝。
- 端口切换不丢失会话：默认拒绝；用户确认后安全停止会话；user-gui 仅释放会话不关闭 Blender；virtual-gui 校验 provider 清理；starting、activePy 等不可安全确认停止的状态直接阻塞切换；失败保留或恢复旧 Gateway；切换中拒绝新附着；新 Gateway 在提交/激活前保持 boot guard；失败响应报告已停止会话；host 退出/崩溃时 Gateway 子进程必须随之终止，不留下孤儿或持久 guard。
- addon 的 WebSocket 与 selection HTTP 使用同一解析端口，删除独立的默认 backend 地址。
- user-gui addon 可以从用户级共享端点登记发现多个 host，选择目标并绑定 hostId；端口变化时默认提示确认，自动跟随默认关闭；virtual-gui 由 host 固定注入；一个 addon 一次只连一个 host。
- 每个 DSH 实例拥有独立且跨插件重载稳定的 host 身份；同一 profile 同一时间只允许一个活跃 host/Gateway（profile 锁，第二个 fail closed）；不同 host 不共享、不误接管 Gateway。
- 插件 host 私有数据按 profile 隔离；用户级共享 runtime 与共享视觉资产独立；每个 profile 首次启动将旧用户/旧共享配置一次性迁移到 profile home（过滤端口/监听键），迁移后不再读取旧配置层；旧共享 home 的旧 queue/jobs/config/state/logs 与旧 vision runtime 等遗留数据保留为只读遗留来源，不把 queue/jobs 或旧 vision runtime 复制到多个 profile；默认 shared root 与旧共享根重合时 `<shared root>/vision/` 共享视觉资产按共享视觉规则管理（允许复用与原子新增/更新、已有同名 key 不覆盖），doctor 报告迁移与 legacy 状态。
- 共享视觉资产可被多个 profile 复用，但 `vision.model`/DNN runtime 活动选择按 profile 保存；默认 `yolov5n` 不被其他 profile 隐式改变；插件不自动下载模型；manifest/下载有跨进程并发保护。
- 所有活跃文档、用户可见文案、CHANGELOG 与行为矩阵同步说明端口所有权、配置页端口/热重启、共享登记、profile home、共享视觉资产、Web RPC 代理、addon 端点与默认端口 29877。

**Non-Goals:**

- 不修改 WSL `.wslconfig` 或网络模式，不改变端口冲突 fail closed 语义。
- 不提供 Gateway Web UI，不做 standalone Gateway，不新增 named pipe/UDS 控制通道；不新增 Gateway 端口自动探测协议。
- 不新增 Gateway HTTP 路由或全局 stop API；占用/guard/清理复用 `/lease` action dispatcher，新增 host-scoped `switch_release`/`switch_stop` 复用内部 release/stop 语义但不增加路由，29 条路由契约不变。
- 不实现同一用户恶意进程防护，不新增认证层；端点登记是发现提示而非认证；不新增强制握手字段、不修改 protocol 13 或 addon 版本。
- 不实现跨 OS/WSL 文件系统的路径自动翻译或自动发现：host 与 addon 必须指向同一可访问共享目录，否则使用手工端口。
- 不把 virtual-gui starting 扩成带 provider/display/helper 的完整状态记录，也不新增 `alive()` 或重做 provider 接口；starting 只计数并阻塞切换，ready 会话复用现有 `health()` 与 `stop()`。
- 不新增跨进程/持久化 hostId 注册表、通用迁移框架、导入 UI/API 或独立迁移报告文件；只写最小的 profile home 迁移完成标记；hostId 采用进程周期算法；旧 queue/jobs 与旧 vision runtime 不迁移；legacy 状态由 doctor 报告。
- 不实现通用 YAML AST/注释保留器或通用锁框架；共享视觉资产只加最小锁与原子写。
- 不跨 host 共享同一个 Gateway；不实现跨 host 会话接管；同一 profile 同时只允许一个活跃 host/Gateway。
- 不新增 headless jobs/vision worker 的占用跟踪或取消 API；切换确认信息说明旧 Gateway 关闭会中止这些后台工作。
- 不修改 host 侧 `/dsh-blender` RPC 的认证模型（仍为 owner-only），不扩展任意 URL 透传的代理面。
- 不注册 `plugins.bundle.config`、`plugins.detail.section`、`plugins.item.control` 等额外入口；本次只提供「已安装插件行配置」和「Settings 配置」。
- 不改动 `wireMentions`、`wireCommands`、`wirePresence` 的注册生命周期；它们不是本次报告的问题，只替换其内部数据访问方式。
- 不保留「内置插件配置」旧入口的兼容开关；不改工具目录计数。
- 不新增 YOLO26/YOLOv8 等模型后处理支持；当前仍只支持 `postprocessing: yolov5`。不自动下载模型，不隐式跨 profile 共享 `vision.model` 选择，不把模型目录里的文件自动设为默认。
- 不将共享视觉资产目录与 profile home 混在一起；不删除旧共享 home 数据。

## Decisions

### D1：用 `plugins.row.config` + `settings.section` 替换 `plugins.item`

- `src/surfaces/web/index.ts` 的 `wireSettings` 删除 `plugins.item` 注册，改为注册两个 slot：
  1. `plugins.row.config`：key 为 `dsh-blender-plugin#dsh-blender-plugin`。包名来自 `package.json` 的 `dsh-blender-plugin`，行 id 来自 `cordis.patch.yml` 的 `- id: dsh-blender-plugin`；该 key 在 `src/surfaces/web/data/constants.ts` 定义为 `PLUGIN_ROW_CONFIG_KEY`，并加注释指向 `cordis.patch.yml`。
  2. `settings.section`：`id` 复用 `PLUGIN_CONFIG_ID`（`blender`）、`order: 60`、`label: () => 'Blender'`。
- 两个 slot 都直接注册 `w.settings.BlenderPluginConfigPanel`；组件在 `view === 'summary'` 时仍返回摘要，其余情况渲染完整 `BlenderPluginConfigPage`（virtual-gui 许可/依赖安装、DNN 配置与端口配置）。不新写第二套配置组件。
- 选择 `plugins.row.config` 而不是只依赖 `settings.section` 的自动认领：AnySearch 等第三方插件显式按行 key 注册配置控件；显式 key 不依赖 DSH 按模块名/包名推断的规则。选择行配置而不是 `plugins.bundle.config`：Blender 只有一个 patch 行 `dsh-blender-plugin`，行配置让已安装插件页出现「配置」入口，与 AnySearch 的已安装插件体验一致。

### D2：RPC effect body 返回清理函数

- `wireConnection` 改为把清理函数作为 `effect` 的返回值：

  ```ts
  scopedEffect(
    w.ctx,
    scope,
    () => () => {
      if (w.data.getPresenceRpc() === bound) w.data.setPresenceRpc(null)
    },
    'dsh-blender-plugin: virtual-gui permission RPC',
  )
  ```

- `scopedEffect` 的签名与调用方式保持不变：它仍把 `fn` 传给 `scope.effect`（没有 `scope.effect` 时回退到 `ctx.effect`）。只有 `wireConnection` 需要返回 disposer；其它调用点继续返回 `undefined`，Cordis 允许这种 effect 形状。
- 清理逻辑保留「仅当当前值仍是 `bound` 才清空」的防护，避免旧 scope 的 disposer 清掉新绑定的 RPC。
- 不采用改 `scopedEffect` 自动包一层 `() => fn`，避免掩盖 effect body 必须返回 disposer 的契约；不新增独立 `ctx.on('dispose')` 清理。

### D3：测试与验证策略

- 在 `__selftest` 增加 `getPresenceRpc: data.getPresenceRpc`（以及类型声明），供测试读取 wiring 状态。
- 更新 `tests/unit/js/web-index.test.ts`：期望 slot 列表为 `conversation.input.dock`、`sidebar.right.pane.tab`、`plugins.row.config`、`settings.section`；断言 `plugins.row.config` 的 key 为 `dsh-blender-plugin#dsh-blender-plugin`，`settings.section` 的 id `blender`、order `60`、label 函数返回 `Blender`，且不存在 `plugins.item` 注册；连接测试使用遵守 Cordis 语义的 fake scope：`effect(fn, label)` 立即调用 `fn()` 并保存其返回值作为 disposer，断言 wiring 后 `getPresenceRpc()` 等于绑定的 `rpc.call`，调用 disposer 后为 `null`。
- 新增 `tests/integration/js/web-cordis-rpc.test.ts`：用真实 `@deepseek-ai/cordis` 的 `new Context()`，提供最小 `connection`（含 `rpc.call`）、`slots`、`sidebarRight`、`sidebarRightTabs` 服务，然后启动 `createWebPlugin(fakeReact())`；断言插件加载后 `getPresenceRpc()` 是函数且可调用，`await fiber.dispose()` 后变为 `null`。
- 更新 `tests/unit/js/contract/sidebar-injection.test.ts`：允许的 slot 列表加入 `plugins.row.config` 与 `settings.section`，删除 `plugins.item`；断言加载重建后的 `lib/client.js` 注册了这两个 slot 且不再有 `plugins.item`；断言按 slot/key 查找而非依赖旧的 3/6 计数（若保留计数则为 4/8）。
- 为端口、占用/切换、身份/profile、endpoint registry、vision 共享资产、addon 发现与 RPC 失败信封增加行为测试；覆盖新 Gateway 的 boot guard、host 崩溃时 Gateway/guard 生命周期、失败后的已停止会话报告、Web 代理的 `switch_in_progress` 归因，以及非默认 shared root 下 profile home 不变；Verify 中用 `rg` 的符号检查只能作为辅助，不能代替可失败的行为断言。
- 真实 DSH 的 RPC 响应解析（包括 failure `details`）验收放在 10.2；4.3 不引入 `@deepseek-ai/dsh-client-connection` 依赖，也不启动真实 DSH。

### D4：文档与用户可见文案的统一位置写法

- 中文活跃文档统一使用：`DSH 设置 → Blender` 或 `DSH Plugins → 已安装 → dsh-blender-plugin → 配置`；英文按现有文档语境写 `Settings → Blender` / `Plugins → Installed → dsh-blender-plugin → Configure`。
- 配置入口更新范围：`docs/操作教程.md`、`docs/配置参考.md`、`src/surfaces/web/presence.ts` 中的缺依赖提示、`src/tools/session/execute.ts` 与 `src/tools/session/schema.ts` 中的引导文案、`src/plugin.ts` 注释，以及 `CHANGELOG.md` 的 Unreleased 条目。历史 CHANGELOG/MIGRATIONS 记录不追溯修改；`MIGRATIONS.md` 中当前生效的说明按 D6 更新。
- 端口、home、共享登记与视觉资产更新范围：`docs/architecture.md`、`docs/配置参考.md`、`docs/操作教程.md`、`docs/vision-custom-backend.md`、`docs/宿主集成-接口契约-v2.3增补.md`、README/SECURITY 及 addon README 双语版本；说明配置页端口、确认/热重启、profile home 路径、共享 runtime/视觉资产路径、每个 profile 首次启动的旧配置一次性迁移与迁移后旧配置不再读取、旧共享 home 数据保留、默认 29877、显式覆盖锁定规则、共享模型复用与默认选择按 profile、addon 发现/选择/重连、不要将同一 profile 同时挂到多个 host。
- 活跃文档中旧的 `DSH_BLENDER_BACKEND_URL`/`dshbb_backend_url` 用户指引改为共享登记选择、手工端口偏好和配置页端口；e2e/stub 中的旧场景属性同步移除。
- 只更新 `blender/agent-presence-ui`、`blender/plugin-home`、`blender/sessions`、`blender/gateway`、`blender/addon-bridge`、`blender/vision` 六个 delta（见 `specs/`）。

### D5：兼容性与失败行为

- 旧版 DSH 若没有声明 `plugins.row.config` / `settings.section`，现有可选的 `ctx.slots.inject` 调用不会抛错，只是配置入口不出现；host 工具、Gateway 与 RPC 注册不受影响。本次不添加版本探测或回退到 `plugins.item`。
- 浏览器不再读取 localStorage key `dsh-blender-plugin:backend`、`window.__DSH_BLENDER_BACKEND__` 或 ctx.config backend 覆盖；配置页端口操作使用 owner-only host RPC。Protocol 13、25 个 registered commands、26 个 wire commands、addon 版本 2.1.1 保持不变；绑定 hostId 保存在 addon 本地偏好，不新增握手必填字段。
- 显式 `DSH_BLENDER_HOME` 仍完全优先于 profile home；Profile 标识由 host 注入，无法提供时回退 legacy 并在 doctor 报告。共享 root 独立解析，不随 profile home 改变；显式 home 等于旧共享根时旧视觉资产自然复用，其它显式 home 不改变共享根，doctor 报告差异。
- 端点登记只是发现提示：非 loopback、超出端口范围、损坏、过期或不属于已知 host 的记录必须忽略；user-gui 连接/跟随必须用户确认（自动跟随默认关闭）；登记不参与 host 端口配置优先级，也不是认证来源。
- 配置页端口修改：显式高优先级来源（环境变量、显式 DSH 插件 `port`、显式 `DSH_BLENDER_CONFIG`）存在时只读显示来源并拒绝覆盖；profile host 配置可编辑；包内默认配置仅作为非锁定低优先级 fallback；旧用户/旧共享配置不参与端口解析，其端口/监听键也不迁移。保存/切换失败时保留或恢复旧端口状态并返回结构化错误；不提供 Gateway Web UI。
- 旧共享 home 不自动分发 queue/jobs 或 vision runtime：旧 queue/jobs/config/state/logs 与旧 vision runtime 等遗留数据保留为只读遗留来源；默认 shared root 与旧共享根重合时 `<shared root>/vision/` 共享视觉资产按 D14 规则管理（唯一 `install.lock`、原子 rename、已有同名 key 不覆盖，允许复用与原子新增/更新）；旧共享配置只在 profile 首次启动时作为一次性迁移输入（与旧用户配置合并，过滤端口/监听键），迁移后不再读取；显式 `DSH_BLENDER_HOME` 与无 profile 的 legacy 回退只读取当前 home 配置；迁移状态由 doctor 报告。

### D6：默认 Gateway 端口迁移到 29877

- 单一来源：把 `contracts/source/protocol.json` 的 `gateway.defaultPort` 改为 `29877`，运行 `node scripts/gen.mjs` 重新生成 `runtime/transport/gateway-schema.generated.ts` 与 `blender/addon/dsh_blender_bridge/gateway_schema.py`；`src/host/backend/index.ts` 的 fallback 同步改为 29877（host 不得 import runtime，保持现有架构边界）；addon `config.py` 删除独立 `DEFAULT_DSH_BACKEND`，其默认由生成 `GATEWAY_DEFAULT_PORT` 派生，`commands/selection.py` 的失败提示改用当前解析的 Gateway 端点；`registration.py`、`shared/platform/win-proc.ts` 示例注释、`dsh-blender.config.example.json`、`scripts/engine-probe.sh`、`scripts/install-smoke.mjs`、`tests/e2e/gui/test_qc_backend.py` 同步更新。
- 生成物重建：协议源变更后必须重新生成，并运行 `npm run build:extension` 重建提交的 `blender/addon/dsh_blender_bridge.zip`；`node scripts/check-gateway-schema.mjs` 与 `node scripts/build-extension.mjs --check` 必须通过。addon 后续改动（任务 8.2）完成后必须再次重建 zip 并检查，不能只在 5.3 重建一次。
- 端口 gate：`scripts/check-ports.mjs` 把旧默认端口列表扩为 `9877`、`39877`，继续跳过测试、存档、CHANGELOG 与 openspec，拒绝活跃文档与配置中的旧默认并提示替换为 29877。`MIGRATIONS.md` 不整文件跳过：当前版本/升级步骤中仍对用户生效的行改成 29877，明确标为历史说明的行才保留 39877；`HISTORY_LINE` 的历史标记规则和该文件的处理必须有自测覆盖。
- 只改真正代表默认值的测试断言：`tests/unit/js/contract/lifecycle-config.test.ts`、`tests/unit/python/test_addon_config.py`；显式测试端口不是默认值，不批量改写（`scripts/install-smoke.mjs` 是活跃脚本，不属于测试显式端口例外）。
- 显式覆盖保持原优先级；端口/监听键不参与旧配置迁移，因此旧显式端口不会自动带入新 profile；`CHANGELOG.md` Unreleased 与配置文档说明：旧配置若显式写了 39877、环境变量或 Blender 偏好仍为旧值，需要 host 与 addon 两侧同时改为 29877 或同一自定义端口，然后让新 host 重载/重启并使 Blender 重新 Connect。
- 采用 29877：已实测 Windows 可 bind，并避开当前 WSL 预留 36430–40525、Windows 动态 49152–65535、常见 Linux ephemeral 起点 32768 及 Blender MCP 9876/9877/9879。

### D7：DSH host 拥有 effectivePort、配置页端口与内部热重启

- host 先解析当前 profile（D10/D11），并在初始启动时解析一次 effectivePort 后缓存；只有插件重载或成功的配置页端口切换会重新解析并替换缓存，失败/取消保持旧缓存。统一优先级（高 → 低）：
  1. 环境变量 `DSH_BLENDER_GATEWAY_PORT`（显式，锁定）；
  2. 环境变量 `DSH_BLENDER_HTTP_PORT`（兼容旧名的显式别名，仅在上一项缺失时生效，锁定）；
  3. 显式 DSH 插件配置 `port`（只有显式提供且合法时才视为来源；锁定）；
  4. 显式 `DSH_BLENDER_CONFIG` 文件中的 `gatewayPort`，缺失时兼容读取 `httpPort`（显式文件，锁定）；
  5. 当前 profile home 的 `dsh-blender.config.json` 中 `gatewayPort`，缺失时兼容读取 `httpPort`（配置页写入这一层；可编辑）；
  6. 包内默认配置的 `gatewayPort`/`httpPort`（非锁定低优先级 fallback；旧用户配置与旧共享配置不参与，迁移输入中的端口/监听键也不复制）；
  7. 默认 29877。
  `resolveHttpPort()`（或等价的 host 端口 resolver）必须使用同一张表和同一组 profile 配置层；插件 schema 只允许 `port?: number`，不再有 `default(resolveHttpPort())` 或启动时固定端口，`apply()` 仅把显式提供且为 1–65535 整数的 `port` 记为显式来源。配置页保存只写当前 profile 的 `gatewayPort`，不写 `httpPort`、旧配置或其他 profile。
- `spawnGatewayChild(port)` 调用 Gateway 时同时传 `--port <port>` 与显式 `DSH_BLENDER_GATEWAY_PORT=<port>`（覆盖继承的旧环境值）；Gateway 以实际监听端口作为 runtime 有效 `gatewayPort`/`httpPort`，保证 `runtime.config.gatewayPort`、host 工具、`/doctor`、两个 virtual-gui provider 注入的 `DSHBB_GATEWAY_PORT` 及诊断路径一致。`runtime/gateway.ts`、`runtime/config/load.ts`、`runtime/config/types.ts` 与 `runtime/gateway/build.ts` 在需要时同步更新；不新增第二套端口解析器。
- 配置页通过 owner-only host RPC 读取 effectivePort、来源、锁定状态、Gateway 状态与占用摘要；提交新端口（整数 1–65535，拒绝与当前相同的值）先校验显式覆盖锁定；请求携带确认标志与占用快照 revision（见 D13/D16）。host 在新 Gateway ready 后按 D13 事务提交当前 profile 的 host 配置层；任一步失败回滚配置并报告，不写共享配置文件或其他 profile。
- 热重启流程：先按 D13 查询最新占用，无活跃会话直接进入切换；有可确认会话则返回结构化结果，用户确认后进入切换 guard、停止会话/重启；starting/activePy 等不可安全确认的状态直接阻塞；拒绝或超时保持原端口不变。新 Gateway 以 boot guard 启动；ready 后先原子写 profile 配置，再更新共享端点/owner 登记；两者提交成功后，host 必须通过新目标 raw client 调用 `switch_end` 激活新 Gateway，只有激活成功才替换 binding 目标、更新 effectivePort 缓存并清除 switching。停止/清理/配置/登记/激活失败按 D13 回滚并保留或恢复旧 Gateway，激活失败返回 `switch_failed`（`failedStage=activate_new_gateway`）并按 D16 的 `recovery` 报告恢复状态与已停止会话；任何失败不得留下 half-started 或孤儿进程。
- 端口变更不再强制要求 DSH 插件重载；但插件重载 disposer 仍必须停止旧 Gateway、停止 watchdog/等待 in-flight、释放旧端口；同端口重载通过 `pendingStops` 串行化。配置页切换成功或回滚恢复目标时，必须同步更新 `supervisor-wiring` 的按端口 supervisor/binding/client 注册表，并让替换后的 target supervisor 进入同一受管停止生命周期（清理注册表与 pendingStops），保证切换后同端口插件重载真正重新拉起 Gateway 而不是复用已停止的 supervisor，hostId 保持稳定。Gateway 进程 `shutdown` 关闭 HTTP/WS server 与连接。不提供 Gateway Web UI 或 standalone 模式；DSH host 是唯一控制面。
- user-gui addon 在端口变化后通过 D12（共享端点登记）发现变化并提示/按 opt-in 跟随；virtual-gui 由 host 注入新端口，在切换前停止旧会话，新启动使用新端口。

### D8：GatewayBinding 当前目标 holder 与 Web RPC 代理

- `GatewayBinding` 的公开接口形状保持不变（`supervisor`/`client`/`endpoint()`/`ensureReady()`），但由 `src/host/gateway-binding.ts` 持有一个“当前目标” holder；这些成员通过 getter/委托读取当前目标。端口切换只替换 holder 中的 supervisor/client/endpoint，不重建工具、TUI、virtual-gui permission 或其他消费者。`binding.client.requestJson` 本身不会自动换端口，不能把 D8 旧说法作为实现依据。
- 切换期间 binding holder 标记为 switching 且只允许一个 switch 在途；所有 fail-fast 都使用注册 failure code `switch_in_progress`（stage=config、http=409、retryable=true），不抛裸异常、不构造未注册 code：
  - `ensureReady()` 在 switching 期间不调用旧 supervisor，返回扩展后的失败联合类型 `GatewayEnsureFailure`（`BackendOwnerFailure | SwitchInProgressFailure`）；`SwitchInProgressFailure` 复用 `BackendOwnerFailure` 的 `ok/stage/code/root_cause/fix/fallback/evidence` 形状并包含 `retryable: true`，`code='switch_in_progress'`，evidence 至少含 `{phase, startedAt, targetPort?}`（phase 用 D16 的固定枚举）。`src/supervisor.ts` 的 `EnsureResult.failure` 类型放宽为 `GatewayEnsureFailure`，`src/tools/shared/gateway.ts` 既有映射逻辑据此把该失败交给 `toolError`。
  - `binding.client` 的 `requestJson`/`requestNdjson`/`requestBytes` 在 switching 期间返回 `GatewayResult` failure（由 `failure('switch_in_progress', …)` 构造），不抛异常；`health()` 是 supervisor 专用探针，不参与业务 fail-fast，也不会被 UI/TUI/tools 用作行动结果。
  - 在 `contracts/source/errors.json` 注册 `switch_in_progress` 与 D13/D16 的 `forbidden`、`confirmation_required`、`confirmation_stale`、`switch_blocked`、`switch_failed`，运行 `node scripts/gen.mjs` 更新生成物；不得用 `gateway_unreachable`/`internal_error` 掩盖切换中拒绝。
  - 已发出的 in-flight 请求归属旧目标，允许其完成或随旧 Gateway 停止而失败，不得静默改投新端口。切换成功后先替换 holder 目标再清除 switching；失败/中止恢复旧目标后清除；旧目标不可恢复时按 D13/D16 返回 `switch_failed` 降级状态，不在 switching 标志上掩盖不可用。`src/plugin-lifecycle.ts` 的 disposer 必须读取当前 `binding.supervisor`（不能捕获 apply 时的旧 supervisor），确保旧 disposer 释放当前目标；切换/恢复目标时由 `supervisor-wiring` 同步按端口注册表并把替换后的 target supervisor 包装为受管 supervisor，避免下次同端口插件重载命中已停止缓存。
- host 端口切换编排模块必须使用内部当前目标的 raw supervisor/client（由 `gateway-binding`/`supervisor-wiring` 仅供 port-switch 模块使用，不加入 `GatewayBinding` 公开形状），在 switching 期间仍能向旧目标发送 `switch_*` host-scoped 请求；普通工具、TUI、Web RPC、virtual-gui permission 等消费者仍通过 `binding.client` 的 switching proxy 一律 fail-fast。该内部通道必须限制为 port-switch 调用，不能暴露为任意 host 请求旁路。
- 复用现有 owner-only `/dsh-blender` RPC 通道；新增受限的 `web` endpoint（或等价的固定 operation dispatcher），只接受登录 owner peer，只允许 D16 表中的操作并逐项校验 payload：`host-state`、`scene-items`、`selection-latest`、`selection-consume`、`gateway-port-get`、`gateway-port-set`。
- host 代理通过 binding holder 当前目标的 `client.requestJson` 请求当前 `supervisor.endpoint()`；禁止任意 URL、任意 method 或 URL 拼接透传；非 owner peer 返回 forbidden，未知操作或非法 payload 返回 invalid_params，不接触 Gateway。Gateway 不可达时按现有结构化 failure 返回，不能伪装成 DSH connection 不可用。
- 浏览器 `TransportApi`/`DataApi` 删除 `DEFAULT_BACKEND`、`LS_BACKEND_KEY`、`__DSH_BLENDER_BACKEND__`、`ctx.config.backend/host/blenderBackend` 覆盖与这些 host 端点的直接 fetch；Presence（`/host/state` 轮询）、选区桥（latest/consume）、@ 提及（scene-items）及配置页端口操作改走绑定 RPC。
- 测试：真实 Cordis 集成测试验证 RPC 绑定；unit 测试使用 fake RPC 验证操作、错误归因、owner-only/白名单/非法 payload 拒绝；移除浏览器直接 backend fetch 与 `DEFAULT_BACKEND` 自测断言；client bundle 不包含端口硬编码；holder 测试覆盖切换后 tools/TUI/Web RPC 自动使用新目标、切换中拒绝新请求且 `ensureReady`/`client.request*` 均返回 `switch_in_progress`、旧 disposer 释放当前目标，并更新 `tests/integration/js/gateway-binding.test.ts`、`tests/unit/js/lifecycle-source.test.ts` 的源码字符串断言及 `tests/e2e/linux_preview_see.mjs` 对 `gatewayBindingFor` 的使用。

### D9：addon 统一端点、共享登记与 host 选择

- addon 只保留一套 Gateway 端点解析：显式 `DSHBB_GATEWAY_PORT` 环境变量（最高并锁定）→ 手工 Gateway Port 偏好（仅 `gateway_port > 0` 时有效并锁定）→ 从共享端点登记选择的绑定 host 端点（`bound_host_id` 与 `bound_port`）→ 生成 `GATEWAY_DEFAULT_PORT`。WebSocket 连接使用解析后的端点，selection HTTP 使用由同一 host/port 派生的 `http://127.0.0.1:<port>`；删除独立的 `DEFAULT_DSH_BACKEND` 与场景覆盖，失败提示使用解析后的端点。
- 偏好模型固定为：`gateway_port` 默认 `0` 表示未设置；`bound_host_id: str = ''`；`bound_port: int = 0`；`auto_follow: bool = false`；`shared_home: str = ''`（可选共享根覆盖）。手工端口（`gateway_port > 0`）与绑定 host 互斥：选择发现 host 时清空 `gateway_port` 并保存 hostId/port；手工输入端口时清除绑定；`auto_follow` 只在存在绑定且未被显式端口/环境锁定时生效。旧用户已保存的非零 `gateway_port` 视为显式手工端口，不自动改写。
- addon 只读读取用户级共享端点登记目录，列出活跃 host（hostId、profile 标签、端口、时间）；N 面板提供目标选择和手工端口输入，目标确认与端口变化确认通过 Blender operator/面板交互完成。偏好写入只在 Blender 主线程进行，连接线程只读取不可变快照；确认/拒绝后的更新与重连结果通过明确状态机回写面板。没有绑定 host 的手工端口连接不触发跟随提示；绑定 host 的连接断开后，若登记显示该 host 的新端口且未被显式覆盖锁定，则在 Blender 内提示用户确认后更新端口并重连；自动跟随默认关闭。一个 addon 同时只连接一个 host；连接前校验 loopback、端口范围、TTL 和记录字段，忽略损坏/过期条目。
- virtual-gui 不依赖 addon 登记：host 在启动时注入端口；切换前停止旧会话，新启动使用新端口。Gateway 同一端口被其他 host 占用时继续 fail closed，返回 `GATEWAY_IN_USE` 并带占用者信息，不共享/不接管。
- 端点绑定只存在 addon 本地偏好与共享登记，不改变 protocol 13、握手必填字段与 addon 版本；若未来需要握手携带 hostId，必须作为独立协议变更重新确认。

### D10：DSH host 身份按实例唯一与多 host 隔离

- 当前 DSH Desktop 0.3.0-rc.3 没有 `DSH_HOST_ID`；`HostContext` 增加可选 `profileContext`，host 优先读取宿主注入的 `profileContext`（`name` 与可选 `dir`）。profile 标识只能来自宿主上下文/插件自有显式配置，不能扫描 `profiles/` 猜测。
- host 身份优先使用 DSH 注入的 `DSH_HOST_ID`；若未注入，使用进程周期内稳定的确定性 ID：按 `(profile 标识或 legacy, 当前进程 pid, 进程启动时间)` 哈希生成 `host-<hex>`，不落盘、不读取 hostname+username、不使用 `host-pid-<pid>` 兜底。启动时间取下方 `readProcessStartedAt` helper 的进程级缓存，不使用 `performance.timeOrigin`/`process.uptime` 作为跨进程校验依据。同一 DSH 进程内跨插件重载保持不变；不同进程（即使 pid 复用）由启动时间区分；DSH 重启即新实例。`runtime/gateway/owner.ts` 不得再用临时 pid 造身份，host 将该 hostId 传给 Gateway/owner/caller headers。
- 一个 host 进程拥有一个 Gateway 和一个 effectivePort；Web 标签/TUI 半边共享该 host 的插件实例、RPC、端口与 Gateway；不同 host 进程各有自己的端口配置与 Gateway。
- 同一 profile 通过 profile 锁保证同一时间最多一个活跃 host/Gateway：锁文件位于该 profile home（`.dsh-blender-profile.lock`），JSON 至少含 `{version:1, hostId, pid, processStartedAt}`；在 `apply()` 最前面、任何 `ensureHostHomeLayout`/`ensureGpuDiyAsset`/Gateway spawn 之前以原子创建方式获取。锁只适用于 profile home 解析（未设置 `DSH_BLENDER_HOME` 且 host 提供 profile）；显式 `DSH_BLENDER_HOME` 与无 profile 的 legacy 回退不获取 profile 锁，继续按单 host 假设运行并在文档中声明不支持并发多 host。已有锁的 pid 已死、pid 存在但启动时间不匹配（pid 复用）时视为 stale 并可回收；启动时间无法读取或查询失败时按 held 处理并 fail closed `profile_in_use`，不得猜测回收。同 hostId/同 pid 的插件重载在有限时间内等待旧 disposer 释放，否则 fail closed `profile_in_use`。`autoStart=false` 仍获取锁；释放只删除自己持有的锁。
- 进程启动时间使用 host 侧单一 `readProcessStartedAt(pid)` helper 并在进程内缓存 self 值：Linux 读取 `/proc/<pid>/stat` 与 `/proc/stat` 的 btime，macOS/其他 POSIX 读取 `ps -p <pid> -o lstart=`，Windows 通过系统进程 API（`Get-Process`/CIM 等价）读取 StartTime；统一归一化为 epoch ms 并向下取整到秒。写 hostId、锁记录和校验另一个 pid 都使用该 helper 与同一归一化；self 读取失败不得写入猜测时间，按现有插件失败路径报告并停止获取锁。锁协议、并发/崩溃/重载测试必须覆盖 stale、pid 复用、查询失败与重启。
- 共享端点登记与 owner 记录允许 host 发现其他 host 的端口占用并在配置页/doctor 展示占用者；用户只能在配置页修改当前 host/profile 的端口。默认端口 29877 冲突时 fail closed，不跨 host 共享 Gateway。

### D11：profile 私有 home、共享目录与路径解析

- 私有 home 解析优先级：`DSH_BLENDER_HOME` 显式指定最高；否则 host 注入的 `DSH_BLENDER_PROFILE_HOME`（由 `profileContext` 派生）优先；否则旧共享 `$DSH_HOME/dsh-blender`（`DSH_HOME` 未设置时 `~/.dsh/dsh-blender`）并报告 legacy。profile 私有 home 的默认基根固定为 `$DSH_HOME/dsh-blender`，不受 `DSH_BLENDER_SHARED_HOME` 影响。host 向 Gateway 子进程显式传入 `DSH_HOST_ID`、profile 标识、私有 home（`DSH_BLENDER_PROFILE_HOME`）与共享 root（`DSH_BLENDER_SHARED_HOME`）；不要用 `DSH_BLENDER_HOME` 承载 profile 私有 home。Gateway/owner 不扫描 `profiles/`，共享 runtime 与视觉资产的路径直接由注入的 `DSH_BLENDER_SHARED_HOME` 派生。`runtime/home.ts` 与 `src/features/dnn/home.ts` 的 `HomeSource` 扩展为 `env|profile|dsh_home|default`，解析顺序仍是 `DSH_BLENDER_HOME` → `DSH_BLENDER_PROFILE_HOME` → `DSH_HOME` 旧布局 → 默认旧布局，`doctor` 报告 `profile` 来源与 profile 标签。旧配置迁移只在 profile home 执行（见 D15）；显式 `DSH_BLENDER_HOME` 与无 profile 的 legacy 回退只读取当前 home 配置，不读取旧用户/旧共享配置回退层。
- profile 目录段采用确定性安全编码：对 profile 标识做 NFKC、trim、ASCII 安全 slug（最多 40 字符，白名单 `[a-z0-9._-]`，空值用 `p`），再追加 `-<sha256(原 profile 标识) 前 8 个 hex>`；`profiles/<slug>-<hash>` 保证 `web`/`Web`、保留设备名、尾随点/空格、路径分隔符、超长与 Unicode 归一化冲突都不会碰撞。两处实现共享测试向量。
- 用户级共享 root 独立于私有 home：默认 `$DSH_HOME/dsh-blender`（未设置时 `~/.dsh/dsh-blender`），可由 `DSH_BLENDER_SHARED_HOME` 显式覆盖；host 与 addon 使用同一共享 root 规则，`DSH_BLENDER_SHARED_HOME` 只影响共享根，不改变 profile 私有 home 的解析。共享 runtime 位于 `<shared root>/runtime/`；共享视觉资产位于 `<shared root>/vision/`。显式 `DSH_BLENDER_HOME` 不改变共享 root；若显式 home 恰好等于旧共享根，二者重合，旧视觉资产自然复用；其它显式 home 下旧的 `<home>/vision` 不在自动搜索路径内，由 doctor 报告并可在文档中配置共享根。
- 私有 home 存放 host 私有数据：插件配置、queue/jobs（JobStore 单写者）、state（supervisor/backend 诊断等）、sessions、logs、cache、DNN `vision/runtime.json` 与 `runtime-state.json`、当前 `vision.model` 选择等；不同 profile 的写者不共享这些文件。
- 共享视觉资产目录为 `<shared root>/vision/`：`models/`（其中包含 `models.yml`、labels/模型文件、`GPU-DIY.md`）、`venv/`、`cache/`、`install.lock`、`install-state.json`、`install.log` 与 `THIRD_PARTY_NOTICES` 等安装/下载状态；profile home 的 vision 目录只保存活动选择、`runtime.json`、`runtime-state.json` 与预览/私有缓存。共享资产写入必须有跨进程锁/原子更新；模型文件不因 profile 切换而改变默认选择。
- 旧共享 home（`$DSH_HOME/dsh-blender` 根下的 queue/jobs/config/state/logs/trajectory 等）不自动复制到多个 profile；旧 queue/jobs 的记录保持原目录只读。旧共享 `$DSH_HOME/dsh-blender/dsh-blender.config.json` 只在 profile 首次启动时作为一次性迁移输入，与旧用户配置合并且过滤端口/监听键（`gatewayPort`、`httpPort`、`workerPort`、`addonHost`、`addonPort` 等）后写入当前 profile home；旧文件不改写，迁移后不再读取旧配置层（见 D15）。旧共享 `vision/runtime.json` 不自动分发。默认 shared root 与旧共享根重合时，`<shared root>/vision/` 下的共享视觉资产按 D14 规则管理（旧模型/venv/cache 可复用，新资产原子新增/更新，唯一 `install.lock`、已有同名 key 不覆盖）。`doctor` 报告 legacy 路径与迁移状态。
- `legacyWorkDirs()` 的 queue/jobs 自动复制只允许在非 profile 的显式/legacy home 旧行为中保留；profile home（`DSH_BLENDER_PROFILE_HOME`/profile 解析）不得触发 `migrateLegacyQueueState` 或 `migrateLegacyLedger` 自动复制。对应 store/ledger/probe 路径与测试必须覆盖两个 profile 都不自动获得副本。
- 路径决策表：

  | 私有 home 来源 | 私有 home | 共享 root | 说明 |
  | --- | --- | --- | --- |
  | 显式 `DSH_BLENDER_HOME` | 该路径 | 默认或 `DSH_BLENDER_SHARED_HOME` | 私有数据显式隔离；共享 root 独立，二者重合时旧资产复用 |
  | host profile | `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>`（或 host 注入的 `DSH_BLENDER_PROFILE_HOME`） | 默认或 `DSH_BLENDER_SHARED_HOME`（仅共享根） | 默认生产模式；shared root override 不移动私有 home |
  | 无 profile 的 legacy | `<shared root>` | 同一目录 | 旧行为兼容，doctor 标记 legacy |

- 显式 home 用户不具备 profile 隔离；文档需说明。`DSH_BLENDER_SHARED_HOME` 必须由 host 和 addon 两端配置为同一可访问路径，未配置时各自按本地用户目录解析；不实现跨 OS 自动翻译。

### D12：共享端点登记与跨 profile owner

- 共享 runtime 目录中每个活跃 host 只写一份记录，文件名为 `host-<sha256(hostId UTF-8) 前 16 个 hex>.json`（固定长度、跨平台安全、避免大小写/保留名/路径分隔符冲突）；hostId 本身写入内容并在 hostId 被外部注入时校验/规范化为安全 token。文件内容 schema 固定：`{schemaVersion:1, hostId:string, profile:{label:string}, pid:integer, port:integer(1..65535), address:"127.0.0.1", startedAt:integer(epoch ms), heartbeatAt:integer(epoch ms), gatewayId?:string}`；不接受额外未知字段或非普通文件，文件大小上限 4 KiB，权限为当前用户可读写。
- host 用临时文件+原子 rename 写入，心跳每 5s 更新，TTL 为 20s；正常停止或切换端口时更新/删除自身条目；读文件时只接受普通文件、合法 schema、loopback 地址、合法端口与未过期时间，损坏/过期/非法文件忽略并尽力清理。host 只操作自己的条目；addon 只读，不修改其他 host 记录。
- 这份记录同时是跨 profile owner/端口占用信息的唯一共享来源：host 写入，Gateway/owner 从注入的 `DSH_BLENDER_SHARED_HOME` 派生同一 `<shared root>/runtime/` 路径并读取该记录，配置页/doctor 也读取同一份数据；不新增 RPC 传参通道，不再同时维护 profile 私有 `state/gateway-<port>.json` 作为第二真相；旧 profile owner 文件只做兼容读取/清理，不双写。Gateway 的 owner hostId 来自 host 注入的 `DSH_HOST_ID`，不自行猜测；`runtime/gateway/owner.ts` 与生命周期读取该记录，Gateway 在端口 bind 失败时仍 fail closed。
- 端点登记是发现提示，不是 host 端口解析来源或认证来源；不含密钥/token。配置页/doctor 展示当前 host 与其他 host 的 profile 标签、端口、状态、占用信息，不展示敏感信息；不提供从其他 host 停止/删除 Gateway 的操作。
- 共享 runtime 与视觉资产默认 path 规则见 D11；addon 可通过环境变量或在本地偏好设置 `shared_home` 指向同一路径；显式配置键由 host（`DSH_BLENDER_SHARED_HOME`）与 addon（env 或 `shared_home`）读取。非默认 `DSH_HOME`/WSL 场景必须由用户显式指向同一可访问目录，否则 addon 使用手工端口；文档说明该限制。

### D13：会话占用检测与安全端口切换

- 端口切换前 host 必须向 Gateway 查询最新占用，不能使用浏览器缓存或 host 内存旧计数。占用查询、guard 与切换清理使用现有 `/lease` action dispatcher 的固定 host-scoped action 集合：`switch_occupancy`、`switch_begin`、`switch_end`、`switch_release`、`switch_stop`（不新增 HTTP 路由、不改变 29 路由集合，也不加入 `blender_session` 工具的 action enum）。Host 通过 `GatewayRequest` 新增的受限 `hostScope?: {hostId:string}` 选项发送切换请求：该选项只注入 `X-DSH-Host-Id: hostId`，不合并 `callerHeaders()` 的 session/agent headers，也不接受任意 header map；Gateway 只接受携带 `X-DSH-Host-Id`、且没有 `X-DSH-Session-Id`/`X-DSH-Agent-Id`/`X-DSH-Agent-Role` 的 host-scoped 请求，hostId 必须等于启动时注入的 owner hostId。`/lease` 在现有 `callerFromRequest`/`dispatchSessionAction` gate **之前**按固定 action 名分流；缺失/错误 hostId 或携带 caller headers 返回 `forbidden`，不泄露 session 详情、不改变 guard；普通 `/lease` action 仍走现有 caller gate。owner hostId 来自 D10/D12 的注入值；同用户恶意进程防护仍为 Non-Goal。
- Host-scoped `/lease` 协议表（POST `/lease`，JSON body；成功为 HTTP 200 `{ok:true,...}`；失败沿用 session action 的 availability failure 形状 `{ok:false, code, stage, root_cause, fix, fallback, evidence}`；host 把 `evidence` 映射为 D16 的 `details`。`forbidden`、`confirmation_required`、`confirmation_stale`、`switch_blocked`、`switch_in_progress`、`switch_failed` 均注册到 `contracts/source/errors.json` 并由生成器产码，不能返回未注册错误）：
  | action | 请求 payload | 成功响应 | 失败 code / evidence |
  | --- | --- | --- | --- |
  | `switch_occupancy` | `{}` | `{ok:true, occupancy:OccupancySnapshot}` | `forbidden`、`invalid_params`（`{field, reason}`）、`internal_error` |
  | `switch_begin` | `{revision:string, confirm?:boolean}` | `{ok:true, guardId:string, startedAt:number, occupancy:OccupancySnapshot}` | 见下方复核顺序；`forbidden`、`invalid_params`、`confirmation_stale`（`{occupancy}`）、`confirmation_required`（`{occupancy}`）、`switch_blocked`（`{occupancy, blocking}`）、`switch_in_progress`（`{phase:'guarding', startedAt}`） |
  | `switch_end` | `{guardId:string}` | `{ok:true, cleared:boolean}` | `forbidden`、`invalid_params`、`switch_blocked`（`{reason:'guard_mismatch', guardStartedAt}`） |
  | `switch_release` | `{guardId:string, sessionId:string}` | `{ok:true, sessionId:string, released:boolean}` | `forbidden`、`invalid_params`、`switch_blocked`（`{reason:'guard_required'|'guard_mismatch'}`）、`session_not_found`、`switch_failed`（`{sessionId, failedStage:'stop_sessions', reason}`） |
  | `switch_stop` | `{guardId:string, sessionId:string}` | `{ok:true, sessionId:string, stopped:true}` | 同 `switch_release`，provider/display/helper 清理失败为 `switch_failed`（`{sessionId, failedStage:'stop_sessions', reason:'provider_stop_failed'|...}`） |
- `switch_begin` 复核顺序固定为：payload/非空 revision → guard 已存在 → revision 精确不等（含占用/liveness/guard 代次变化）→ starting/activePy → 可停止会话的 confirm 校验；所有复核与设置 guard 在同一临界区完成。`confirm` 缺省/false 只允许无活跃会话时 begin；有可停止会话必须 `confirm:true` 且带同一 revision；starting/activePy 即使 confirm 也 `switch_blocked`；revision 不匹配返回 `confirmation_stale` 和新快照。成功生成的 `guardId` 是该次 guard 的不透明标识；`switch_end` 只匹配 guardId 时清除，active guard 不匹配返回 `switch_blocked` 且不清除，无 active guard 时 `cleared:false` 幂等成功。boot guard 的 guardId 由 host 启动 env 指定，也可被匹配的 `switch_end` 清除。
- revision 与 guard 生命周期：`revision` 是 Gateway 进程内存中的 opaque string，只在占用相关状态变化时递增（session 创建/状态/owner/agents/grants、activePy 开始/结束、starting 预留、liveness 探测结果变化、guard 开始/结束），读取未变化时不递增；host/UI 只做字符串相等比较、不解析；Gateway 重启后为新 revision，不持久化、不使用 TTL/confirm token。Gateway 每个进程同时只存在一个 switch guard：普通切换从成功 begin 持续到 end，boot guard 从进程启动持续到 host-scoped end 或 Gateway 停止；不因时间自动过期（长清理不能证明取消），失败/取消必须显式 end，Gateway 停止或 host 中止时 guard 自然消失；guard 的 `switch_in_progress` 在 host binding fail-fast 和 Gateway 入口同时生效。
- 新 Gateway boot guard：host 启动目标端口 Gateway 时通过内部子进程 env `DSH_BLENDER_SWITCH_GUARD_ID=<opaque id>` 预装 guard；Gateway 在开始监听前建立该 guard，并使用与 D13 相同的写入口拒绝规则拒绝 attach/claim/start、authorizeWrite、beginPy 与 `/act` Python 启动（`switch_in_progress`，phase=`committing`，startedAt=当前切换开始时间），只允许 health/owner 检查和 host-scoped `switch_occupancy`/`switch_end`。host 在提交成功后用该 guardId 调用 `switch_end` 激活新 Gateway；boot guard 未清除前不得接受任何新会话。boot guard 只存在新 Gateway 进程内，不写入共享登记。
- 占用快照 `OccupancySnapshot`（host-only）：`{revision, generatedAt, sessions, categories, counts, starting:{count}, canConfirm, blocking}`。`sessions[]` 至少含 `sessionId`、`kind`、`status`、`instanceId`、`activePy`、`liveness`（`alive`/`dead`/`unknown`）；virtual-gui 另含 `ownerlessGrace`，需清理时含 owner caller 摘要；过滤 stopped/终态记录。`categories` 为非空类别数组（`user-gui`/`virtual-gui`/`active-py`），`counts` 为 `{userGui:number, virtualGui:number, activePy:number}`，`starting.count` 为 starting 的 virtual-gui 预留数，`blocking` 列出非空 `{sessionId?, kind, reason:'starting'|'active_py'}`，`canConfirm` 仅在无 blocker 且存在可停止会话时为 true；blocking 非空时 `canConfirm:false`。
- 占用与 liveness 判定：user-gui 有 owner、agents、grants、activePy 或 ready/attached 连接时占用；virtual-gui ready 且 provider/display/helper `alive`（包括 ownerless grace 窗口）时占用；`dead` 的 provider 记录不计入，`unknown` 按保守占用处理；starting 只计预留数并直接阻塞，不声称已校验 provider/display/helper 存活。liveness 调用现有 `DisplayProvider.health(instance)`（不新增 alive API），每次探测有 500ms 上限：resolved `{ok:true}`→`alive`，resolved `{ok:false}`→`dead`，抛错/超时或无法判定→`unknown`；user-gui 以最近 ready/attached 连接为 alive、明确关闭为 dead、缺失或过期连接记录为 unknown。activePy 始终硬拒绝切换，即使确认也不停止；starting 期间不提供确认停止路径；headless jobs/vision worker 不作为会话占用项，确认消息说明停止旧 Gateway 会中止这些后台工作，不新增跟踪/取消接口。
- 切换 guard 的写入口：guard 期间拒绝 `attach`/`claim`/`start` 等建立或接管会话的入口，以及 `authorizeWrite`（所有写 scope）、`beginPy` 和 `/act` 的 Python 启动，统一返回 `switch_in_progress`（evidence 含 phase/startedAt），不得开始新 activePy；`beginPy` 在等待 py lock 后、设置 `activePy` 前必须在同一临界区再次检查 guard，避免已等待者越过 guard。`release`/`stop`/`status`/只读查询仍允许；`switch_release`/`switch_stop` 是 host-scoped 清理入口。host 对每个会话调用清理前必须重新读取最新 activePy；Gateway 在同一 `switch_release`/`switch_stop` 临界区再次复核 activePy，若出现则中止并返回 `switch_blocked`（`reason:'active_py'`），host 必须 end guard、保留旧 Gateway，不得静默释放/杀进程。
- 清理语义：`switch_release` 仅用于 user-gui，由 Gateway 内部复用 release 语义标记停止并释放 owner/grants/activePy，不发送关闭 Blender 的操作；`switch_stop` 仅用于 virtual-gui，由 Gateway 内部调用经收紧的 provider `stop()` 并确认 display/helper/Blender 退出后才删除会话；清理失败返回 `switch_failed` 并中止开关，host 不合成 caller、不绕过授权。这两个 host-scoped 动作覆盖 ownerless user-gui、ownerless virtual-gui、无 main/无 agents 与 grace 期；`VirtualGuiLifecycle` 只增加 starting 计数只读访问器，不扩展 pending 数据形状，不新增 `alive()` API。
- 切换事务与回滚：host 在开始前保存旧目标（supervisor/client/effectivePort）、旧 profile 配置字节、旧 D12 共享记录快照；步骤为：
  1. host 用 `switch_occupancy` 读取最新快照；若存在 starting 或 activePy 返回 `switch_blocked`（不可确认）；若无活跃会话可用该 revision 直接 `switch_begin`；若有可停止会话且未确认返回 `confirmation_required`（含占用快照），不改状态。
  2. 用户确认后 host 用同一 revision 与 `confirm:true` 调用 `switch_begin`；Gateway 原子复核并设置 guard；revision 变化/新占用返回 `confirmation_stale`+新快照；出现 starting/activePy 返回 `switch_blocked`；guard 已存在返回 `switch_in_progress`；成功返回 guardId。
  3. 按占用结果通过 `switch_release`/`switch_stop` 停止会话并校验；每次停止前 host 与 Gateway 复核 activePy；失败则 `switch_end` 并保留旧 Gateway，不开始重启；已停止会话不可自动恢复，后续失败按 D16 报告 `stoppedSessionIds` 等字段，不得声称会话恢复。
  4. 停止旧 Gateway：SIGTERM/Windows tree-kill 有界等待（graceful 2s）→ 必要时 SIGKILL → 等待进程树退出（2s）→ 轮询旧端口可 bind（最多 5s，100ms 间隔）；阶段超时视作停止失败，保留/恢复旧 Gateway。
  5. 启动目标端口 Gateway（通过 `DSH_BLENDER_SWITCH_GUARD_ID` 预装 boot guard）并确认 health/owner 就绪；此时不先改配置/共享记录，boot guard 仍拒绝任何新会话；失败立即停止 partial 新 Gateway、恢复旧 Gateway 与旧共享记录/旧 effectivePort，返回 `switch_failed`（failedStage=`start_new_gateway`）。
  6. 新 Gateway ready 后提交持久态，顺序固定为：先原子写 profile 配置 `gatewayPort`（临时文件+fsync+rename，保留旧字节），再原子更新本节自己的 D12 共享端点/owner 记录（hostId/port/gatewayId/心跳，保留旧条目快照）。任一步失败立即停止新 Gateway、恢复旧 Gateway、把已写成功的配置和共享条目回滚到旧值，并返回带 `failedStage` 与恢复状态的 `switch_failed`；不得返回成功或留新 Gateway 运行。
  7. 只有配置与共享记录都提交成功，才通过新目标 raw client 用 boot guardId 调用 `switch_end` 激活新 Gateway；激活成功后才替换 binding 目标、更新 effectivePort 缓存并清除 switching，返回 `gateway-port-set` 成功值。激活失败时按提交失败回滚（停止新 Gateway、恢复旧 Gateway、回滚配置和共享记录），返回 `switch_failed` 且 failedStage=`activate_new_gateway`；若回滚/恢复旧 Gateway 也失败，停止新 Gateway 以免留下孤儿进程，返回 `switch_failed` 且 `recovery` 如实报告配置/登记/端口状态与已停止会话；UI 不显示成功，doctor 报告降级态。
- 任何受控失败不得留下 half-started 或孤儿进程；取消/超时显式清除 guard，旧 Gateway 不可恢复时不伪造可用状态。host 崩溃时 Gateway 子进程必须随 host 退出（parent-death 生命周期硬前提：Windows job object 或等价机制、POSIX parent-death/watchdog，按平台实现并测试），因此 guard 与监听不跨 host 进程存活；profile 配置是唯一持久结果，重启后按已原子提交的配置重建共享 runtime，不持久化 switch intent，也不承诺报告崩溃前已停止会话列表。host binding 的 switching 状态在事务开始即生效，只有成功/最终失败清理后清除（D8）。
- `runtime/gateway.ts` 的 shutdown 必须有界等待 `app.stop()`/HTTP/WS 关闭，不能依赖 200ms 强退；`src/supervisor.ts`/`src/host/backend/spawn.ts` 的 kill/stop 需等待退出与端口释放（对满足新测试的最小修改）。循环/重试上限固定，不无限等待。
- 成功/失败后恢复切换状态；是否重新注册所有消费者不再讨论（由 D8 holder 解决）。user-gui addon 在端口变化后通过共享登记提示/opt-in 跟随；virtual-gui 由 host 停止旧会话后按新端口重新启动。

### D14：共享视觉资产与按 profile 的模型选择

- 视觉路径由两个 root 组成：profile 私有 root（`<profile home>/vision/`）保存 `runtime.json`、`runtime-state.json`、活动模型选择与预览/私有缓存；共享视觉 root（`<shared root>/vision/`）保存 `models/`（其中 `models.yml`、labels、模型文件与 `GPU-DIY.md`，路径固定为 `<shared root>/vision/models/models.yml`）、`venv/`、`cache/`、`install.lock`、`install-state.json`、`install.log`、`THIRD_PARTY_NOTICES` 与安装状态。`VisionPaths`（或等价只读路径对象）同时暴露两个 root；`createVisionService` 与 `VisionInstallerOptions` 明确接收 profile home 与共享视觉 root，installer 不再从单一 `homeDir` 派生全部路径。
- worker 继续接收 `DSH_BLENDER_VISION_HOME`（profile home，供预览/日志）与 `DSH_BLENDER_VISION_MODELS`（共享 `models` 目录）；manager 同时传入两个路径，不改变 worker 协议。
- 每个 profile 的默认 `vision.model` 是 `yolov5n`（DNN 默认关闭），并由 runtime 默认值统一物化：`runtime/vision/runtime-config.ts` 的默认 model 改为 `yolov5n`，避免插件 schema 默认与 Gateway 实际空字符串分叉；共享模型目录里存在其他模型不会自动改变默认值，也不会自动下载；只有用户显式选择模型 id 或下载预设时才会使用/下载。其他 profile 使用相同模型 id 且共享模型文件与 `models.yml` 条目已存在时直接复用，不重新下载或复制；不同 id 仍需显式选择/下载。
- 所有共享视觉资产写入必须跨进程串行化，统一使用唯一锁文件 `<shared root>/vision/install.lock`（模型下载、`models.yml`/labels 追加、共享 venv 安装/升级均使用这一把锁，不设第二把锁）。锁文件为 JSON，含 `{version:1, pid, processStartedAt, hostId, acquiredAt}`；获取有超时、退避与忙错误，pid 存活与启动时间按 D10 的同一 helper/归一化判定，过期或确认进程已死可回收，查询启动时间失败时 fail closed 不猜测。所有 manifest/label 更新用临时文件+原子 rename，read-modify-write 在锁内完成，已有同名 key 不覆盖，新 key 追加；labels 文件同样原子写。只要求合并语义，不实现通用 YAML 注释保留或任意格式重写。下载仍只能在人类确认后由宿主执行，worker 不联网。
- 当前仍只支持 `postprocessing: yolov5` 与 YOLOv5 预设；不新增 YOLO26/YOLOv8 后处理/下载支持，不把仅存在于共享目录的任意 ONNX 自动视为可用模型。`vision/cache` 是安装/下载缓存，不等于模型目录；共享它不会自动让其他 profile 获得 DNN 模型，模型可复用依赖共享 `models/` 与 manifest。
- worker 仍只读允许的图片路径和插件数据根下的模型/缓存/共享资产目录，不因共享目录扩大任意文件读取；模型路径/标签仍必须在模型目录内并拒绝逃逸/symlink。host 侧 JS 测试负责证明共享锁与 manifest 合并；Python 测试只验证 worker 消费传入的共享 models 路径/格式，不让 Python 测试证明 TS 锁。

### D15：兼容、迁移与回滚

- 在 profile 模式下，旧共享 home 中的旧 `queue`/`jobs`/`config`/`state`/`logs` 与旧 `vision/runtime.json` 等遗留数据保留为只读遗留数据来源，不删除或覆盖；默认 shared root 与旧共享根重合时，`<shared root>/vision/` 下的共享视觉资产按 D14 规则管理（唯一 `install.lock`、原子 rename、已有同名 key 不覆盖），允许新增或原子更新共享资产；旧配置不再作为运行期回退层。配置迁移只针对通过 profile 解析得到的 profile home：host 在 `apply()` 取得 profile 锁并确保 profile home 布局之后、解析 effectivePort 与启动 Gateway 之前执行；每个 profile 首次启动（尚无完成标记时）迁移一次，不扫描 `profiles/`。迁移完成状态记录在 profile home，已有标记的 profile 重启不重复迁移；未迁移的新 profile 首次启动时按同一规则从旧文件获得一次种子。显式 `DSH_BLENDER_HOME` 与无 profile 的 legacy 回退不执行该迁移，也不读取旧用户/旧共享配置回退层，只读取当前 home 配置。
- 迁移输入为旧用户配置 `~/.dsh/dsh-blender.config.json` 与旧共享 home 配置 `$DSH_HOME/dsh-blender/dsh-blender.config.json`（`DSH_HOME` 未设置时为 `~/.dsh/dsh-blender/dsh-blender.config.json`）。旧用户先合并、旧共享覆盖同键，但不得覆盖当前 profile 配置已有键；只写入当前版本已识别且合法的非端口/监听配置，`gatewayPort`、`httpPort`、`workerPort`、`addonHost`、`addonPort` 等以及未知/已移除/非法键跳过并记录。目标为当前 profile home 的 `dsh-blender.config.json`，旧文件只读不改写。
- 迁移成功需要原子写当前 profile 配置与迁移标记 `<profile home>/.dsh-blender-config-migration.json`（至少包含 `version`、`completedAt`、`sources`、`ignoredPortKeys`、`ignoredKeys`）；配置写成功后最后写标记。无旧文件时也写空 `sources` 的完成标记，确保之后出现的旧文件不再成为运行期回退层。读取、解析、写入或标记失败不得恢复旧配置层参与解析，不得报告迁移完成，应记录可重试状态由 `doctor` 报告；下次启动重试时只补缺失键与标记，旧配置仍保留原位。
- `doctor` 报告 legacy 路径、迁移完成/可重试状态、当前 profile home、被忽略的端口与监听键；旧共享 queue/jobs 记录不复制、旧 `vision/runtime.json` 不自动分发；显式/legacy home 下 `legacyWorkDirs()` 的旧 queue/jobs 自动复制行为保留（profile home 禁用）。本次不提供导入 UI/API，不新增通用迁移框架。
- 旧配置中的非端口设置（如 `features.dnn`、`vision.*`、`cache.render.*`）在 profile 首次启动时一次性迁入 profile 配置，之后按 profile 配置生效；迁移完成后对旧文件的修改或删除不影响该 profile。端口不迁移到 profile，升级后通过配置页按 profile 设置端口；旧显式 39877 覆盖需要 host 与 addon 同时修改；旧自定义 home 的 vision 资产若不在共享 root，文档说明设置 `DSH_BLENDER_SHARED_HOME` 或移动资产，doctor 报告路径差异。
- 回滚：回退本 change 的代码与默认值后，旧共享目录/显式 home 与旧配置文件保持原位（迁移不删除），旧版本恢复读取旧布局；新 profile home 与迁移标记可保留或手工清理；共享 runtime 可丢弃重建；doctor 可报告 legacy 路径。

### D16：Host RPC 失败信封、端口操作与确认协议

- 所有 `/dsh-blender` RPC 失败统一为 `{ok:false, error:{code:string, message:string, details: Record<string, unknown>}}`；`details` 必须是 plain object（默认 `{}`），不得为 `undefined`/null/数组。`src/host/virtual-gui-permission.ts`、`src/host/virtual-gui-panel.ts`、`src/features/dnn/config.ts` 的 failure helper 和类型统一改为必填 object `details`，保留现有业务字段（例如 DNN 的 `savedForNextStart`/`applied`/`revision`），不得用通用 `stage/code/evidence` 替换业务 details。Web 代理失败也使用同一信封。真实 DSH 浏览器解析器要求 object 的验收放在 10.2；4.3 用 fake RPC/wire-shape 测试覆盖三个模块所有失败分支和既有字段保留。
- `/dsh-blender` 新增受限 `web` endpoint（操作名固定，均可只在 owner peer 下调用；未知 endpoint/op 返回 not_found/invalid_params）：

  | op | 请求 payload | 成功 value | 失败 code（均带 object details） |
  | --- | --- | --- | --- |
  | `host-state` | 无 | 现有 `/host/state` 响应 | `forbidden`、`invalid_params`、`gateway_unreachable`、`switch_in_progress` |
  | `scene-items` | `{q:string}`（只读查询，编码后请求） | 现有 `/host/scene-items` 响应 | 同上 |
  | `selection-latest` | 无 | 现有 `/host/selection/latest` 响应 | 同上 |
  | `selection-consume` | 仅 `{seq?, ok?, how?, reason?}` | 现有 `/host/selection/consume` 响应 | 同上 |
  | `gateway-port-get` | 无 | `{effectivePort, source, locked, gateway, occupancy?}` | `forbidden`、`invalid_params`、`gateway_unreachable` |
  | `gateway-port-set` | `{port:1..65535, confirm?:boolean, revision?:string}` | `{effectivePort, source, locked, gateway, switched:true, previousPort, occupancy?}` | `forbidden`、`port_locked`、`invalid_params`、`confirmation_required`、`confirmation_stale`、`switch_blocked`、`switch_in_progress`、`switch_failed`、`gateway_unreachable` |

- 上述四个 proxy op 的 `switch_in_progress` 是 host binding switching fail-fast 的直接结果，不访问 Gateway，`details` 使用下方 `switch_in_progress` schema；不得重标为 `gateway_unreachable`。
- Gateway 代理包装（`host-state`/`scene-items`/`selection-latest`/`selection-consume`）：成功时 host 返回 `{ok:true, value:<Gateway 响应体>}`；Gateway 返回失败时映射为 host failure，`details` 中带 `{stage:'gateway', status, reason?...}` 并保留上游错误码/业务 details（不得泄露任意 URL）；Gateway 不可达为 `gateway_unreachable`，DSH connection 不可用不是 host failure，由浏览器检查 RPC 绑定状态显示连接不可用。`gateway-port-get`/`gateway-port-set` 不使用这一通用包装，按下方端口 schema 与失败 details 映射。
- 端口状态 schema：`PortSource = 'env'|'env_alias'|'plugin'|'config_file'|'profile_config'|'package_default'|'default'`；`locked` 仅在 env/env_alias/plugin/config_file 为 true。`GatewayInfo = {status:'ready'|'starting'|'switching', port:number, hostId:string}`。`gateway-port-get` 成功 `value` 为 `{effectivePort:number, source:PortSource, locked:boolean, gateway:GatewayInfo, occupancy?:OccupancySnapshot}`，`status='ready'` 时 `occupancy` 必填，其余可省略；Gateway 不可达时不用旧缓存伪装成功，返回 `gateway_unreachable`。`gateway-port-set` 成功 `value` 是同一 `PortState` 加 `{switched:true, previousPort:number}`，`occupancy` 可省略；只有 D13 的配置与共享记录都提交、新 Gateway 已激活且 binding 已切换新目标后才返回该成功值。
- 端口操作确认协议：`gateway-port-set` 无活跃会话直接切换，有可停止活跃会话且未确认返回 `confirmation_required`（`error.details` 为 D13 占用快照字段 `{revision, generatedAt, sessions, categories, counts, starting, canConfirm, blocking}` 且 `canConfirm:true`，message 说明停止旧 Gateway 会中断 headless jobs/vision worker；确认请求必须带同一 `revision` 与 `confirm:true`，host/Gateway 原子复核，revision 不匹配返回 `confirmation_stale`（details 带新占用快照），重复/并发请求返回 `switch_in_progress`，取消无需额外请求/状态。starting 或 activePy 返回 `switch_blocked`（details 带占用快照且 `canConfirm:false`、`blocking` 非空）；不使用 confirm token 或 TTL。`gateway-port-get` 的 occupancy 仅用于展示；真正切换必须重新查询最新占用（D7/D13）。
- Gateway 的 `confirmation_required`/`confirmation_stale`/`switch_blocked` 失败把占用快照放在 `evidence.occupancy`；host RPC 必须展开该快照为上述扁平 `details` 字段，不能把整个 object 塞进额外层级或遗漏 `revision`/`sessions`。
- 端口失败 `error.details` 字段固定（除 `?` 外均必填且类型固定）：
  - `forbidden`：`{required:'owner'}`。
  - `port_locked`：`{effectivePort, source, locked:true}`。
  - `invalid_params`：`{field:'port'|'confirm'|'revision', reason:string}`。
  - `confirmation_required`：D13 占用快照字段，`canConfirm:true`。
  - `confirmation_stale`：D13 新占用快照字段（`revision` 为新值，`canConfirm` 按新状态）。
  - `switch_blocked`：D13 占用快照字段，`canConfirm:false`、`blocking` 非空。
  - `switch_in_progress`：`{phase:'guarding'|'stopping_sessions'|'stopping_old_gateway'|'starting_new_gateway'|'committing', startedAt:number, targetPort?:number}`。
  - `switch_failed`：`{failedStage:'query_occupancy'|'guard_begin'|'stop_sessions'|'stop_old_gateway'|'start_new_gateway'|'write_profile_config'|'publish_shared_entry'|'activate_new_gateway'|'restore_old_gateway', retryable:boolean, recovery:{oldGatewayRestored:boolean, newGatewayStopped:boolean, configRestored:boolean, sharedEntryRestored:boolean, gatewayAvailable:boolean, activePort:number|null, effectivePort:number, stoppedSessionIds:string[], sessionsRestored:boolean, sessionsRestorable:boolean, sessionFollowUp:'none'|'reattach_user_gui'|'restart_virtual_gui'|'mixed'}, causeCode?:string}`；`retryable` 仅在 `newGatewayStopped && configRestored && sharedEntryRestored` 时为 true。`sessionsRestored` 与 `sessionsRestorable` 仅在 `stoppedSessionIds` 为空时为 true；只要停止过会话，两者为 false（会话不自动重建），`sessionFollowUp` 按已停止的 user-gui/virtual-gui 类别派生。
  - `gateway_unreachable`：`{operation:'gateway-port-get'|'gateway-port-set', targetPort:number|null, cause?:string}`。
- 失败优先级固定为：owner peer/参数校验（`forbidden`/`invalid_params`，`port` 与当前相同也在此拒绝）→ 显式覆盖锁定（`port_locked`）→ host 单飞已有切换（`switch_in_progress`）→ Gateway 占用查询（不可达为 `gateway_unreachable`）→ D13 的 guard/revision/starting-activePy/确认复核。`gateway-port-set` 的成功响应不得早于配置与共享记录提交以及新 Gateway 激活；成功/失败后的实际 Gateway、配置与 owner 状态按 D13 的 `recovery` 报告，UI 只在成功 value 后显示新端口生效；`gateway-port-set` 失败时 UI 刷新 `gateway-port-get`，不得用旧成功状态掩盖降级。

## Risks / Trade-offs

- [风险] 行配置 key 依赖 `cordis.patch.yml` 的行 id 与包名；将来改名会让配置入口失效。→ 缓解：`PLUGIN_ROW_CONFIG_KEY` 固定并带注释；两个渲染测试断言完整 key。
- [风险] 旧版 DSH 没有新 slot 类型时配置 UI 不可见。→ 缓解：新 slot 是可选注入；不崩溃；以 DSH 0.3.0-rc.3 为验收基线。
- [风险] 真实 Cordis 测试依赖新集成测试环境；`__selftest` 暴露只读访问器。→ 缓解：只读访问器；真实 `Context` 加最小服务；不引入生产 API。
- [风险] Profile home 切换造成旧数据“消失”或重复迁移。→ 缓解：旧共享目录只读保留、旧配置仅在 profile 首次启动一次性迁移并记录 marker、迁移后不读旧层、queue/jobs 不向 profile 复制；doctor 报告 legacy/共享路径与迁移状态；实现前写路径、迁移与复制测试。
- [风险] 新建 profile 首次启动仍从残留旧文件继承一次旧配置，或用户误以为修改旧文件仍影响已迁移 profile。→ 缓解：迁移只在 profile 首次启动执行并写完成标记，迁移后旧文件修改/删除不影响已迁移 profile；doctor 与文档说明旧文件仅是首次种子；测试覆盖。
- [风险] DSH 宿主不提供 profile 标识或 `DSH_HOST_ID`。→ 缓解：已验证 Desktop 0.3.0-rc.3 有 `profileContext`、无 `DSH_HOST_ID`；缺少 profile 时回退 legacy 并警告；hostId 用 profile+pid+进程启动时间确定性生成，不用临时 pid 或 hostname 哈希；双进程/重载测试锁定。
- [风险] 同一 profile 被多个 host 进程同时加载仍会共享 profile home 的单写者数据。→ 缓解：profile 级锁原子获取，冲突 fail closed；覆盖崩溃残留、重载等待与 autoStart=false；不将其误认为支持同 profile 多 host。
- [风险] 端口优先级若仍有多个实现会被插件 schema 默认值/旧环境值覆盖。→ 缓解：D7 单表；schema 端口可选无默认；host/runtime 共用层顺序；显式源锁定并测试。
- [风险] 端口切换时用户误丢会话/脚本，或停不干净留下孤儿进程。→ 缓解：默认拒绝 + 明确确认；starting/activePy 直接阻塞；user-gui 用 release 不关闭 Blender；virtual-gui 复现 stop 校验清理；provider stop 在有界等待后仍存活则抛错；停止失败保留旧 Gateway；失败时报告已停止会话及后续处理，不声称会话恢复；测试覆盖所有分支。
- [风险] 宿主在切换过程中仍可能被直接 `/lease` 绕过；启动新会话与清理并发。→ 缓解：旧 Gateway switch guard + 新 Gateway boot guard + host binding fail-fast；guard 原子设置并复核 revision；测试直接 `/lease` 路径与新端口激活前窗口。
- [风险] host 崩溃会中断已确认的切换并丢失已停止会话；Gateway 子进程若不被回收还会留下孤儿或 guard。→ 缓解：Gateway 子进程必须绑定 host 生命周期并在 host 退出/崩溃时终止；profile 配置是唯一持久结果，重启后重新生成共享 runtime；受控失败报告已停止会话，崩溃后的会话需重新 attach/start。
- [风险] 共享端点登记被本机其他进程篡改或 addon 自动连接错误 host。→ 缓解：同用户恶意进程不纳入本次；登记只读校验、loopback/端口/TTL/schema、原子写/权限；user-gui 默认提示确认、自动跟随默认关闭；不把登记当认证；绑定 hostId 仅本地偏好，不修改握手协议。
- [风险] 共享 `models.yml`/下载/venv 安装并发损坏。→ 缓解：最小独占锁 + 临时文件/原子 rename + 已有 key 不覆盖；测试两 host 并发；不实现通用 YAML 重写器。
- [风险] 其他 profile 误以为共享 yolo 模型会改变默认或自动下载。→ 缓解：runtime 默认 `yolov5n` 按 profile 保持；共享复用只在同 id 且文件/条目存在时发生；缺失时明确报未配置/缺失；不自动下载；文档与测试固定。
- [风险] 非默认 `DSH_HOME`/WSL 宿主与 Windows Blender 的共享目录不可见。→ 缓解：共享根/显式 `DSH_BLENDER_SHARED_HOME`/addon `shared_home` 文档化；不支持跨文件系统自动翻译；无法共享时用手工端口；测试与 Non-Goals 固定。
- [风险] 旧显式配置仍含 39877，或旧配置端口值被误迁入新 profile 导致启动失败。→ 缓解：显式端口校验、`check-ports.mjs` 扩展、迁移跳过端口/监听键、旧配置层不再读取、迁移文档说明两端同步修改；失败仍 fail closed。
- [风险] 删除 localStorage/全局 backend 覆盖和 addon 场景覆盖影响高级用户。→ 缓解：迁移文档写明配置页端口、共享登记选择与 addon 手工端口；env 覆盖仍支持并锁定。
- [风险] 旧共享 home 的 vision 共享目录沿用路径可能让用户误以为 DNN 选择也共享。→ 缓解：文档、doctor/vision_status 明确区分共享模型资产路径与 per-profile runtime/selection 路径；测试验证配置隔离。
- [风险] 迁移失败或旧自定义 home 用户可能找不到旧配置/旧模型。→ 缓解：迁移失败不回退旧层且 doctor 报告可重试状态；doctor 报告实际路径和差异，文档给出 `DSH_BLENDER_SHARED_HOME`；不删除旧数据。
- [风险] RPC 失败 details 缺失导致 DSH 浏览器解析失败，或统一信封覆盖业务 details。→ 缓解：三个 failure helper 强制 object 默认 `{}`，保留业务字段；wire-shape 测试覆盖全分支；10.2 用真实 DSH 浏览器解析复验。

## Migration Plan

无需再假设“无数据迁移”。升级后的顺序：

1. host 解析当前 profile 标识/私有 home 与共享 root；旧共享 `$DSH_HOME/dsh-blender` 中的旧 queue/jobs/config/state/logs 与旧 vision runtime 等遗留数据保持原位、作为只读遗留来源；默认 shared root 与旧共享根重合时 `<shared root>/vision/` 共享视觉资产按 D14 规则管理；`doctor` 报告新旧路径、共享 root 与 legacy 状态，不删除旧数据。
2. 共享视觉资产（`vision/models/`、其中 `models.yml`、labels、venv、cache、安装状态/锁）沿用共享 root；旧共享 `vision/runtime.json`/`runtime-state.json` 不自动复制到每个 profile，用户在每个 profile 重新选择并保存 DNN 配置后生效。
3. host 在 profile 锁内、解析 effectivePort 前完成旧配置一次性迁移：旧用户与旧共享配置的已识别非端口/监听键合并到 profile home 配置（旧共享优先、已有 profile 键不覆盖），写迁移标记；迁移后旧配置层不再读取；旧共享 queue/jobs 不复制到 profile；端口/监听键不迁移，升级后通过配置页按 profile 设置端口；显式 `DSH_BLENDER_HOME` / 无 profile legacy 模式不执行旧配置迁移，也不读取旧回退层。
4. 共享 `runtime/` 的端点登记/owner 是运行态数据，启动时重新生成；owner 使用 hostId/共享记录，不再依赖 profile 私有 owner 文件作为跨 profile 真相。已有显式 `DSH_BLENDER_HOME` 继续生效（文档说明无 profile 隔离；旧 queue/jobs 复制行为保留；不读取旧配置回退层）；默认端口由 39877 改 29877，显式旧的 host/addon 端口需要同步修改。
5. 配置入口与 RPC 修复随新客户端生效；用户从 `DSH 设置 → Blender` 或 `DSH Plugins → 已安装 → dsh-blender-plugin → 配置` 打开配置页；旧浏览器 localStorage backend 覆盖和 addon 场景 backend 覆盖不再读取；绑定 host 的选择保存在 addon 本地偏好。
6. 回滚即回退本 change 的代码、默认端口与文档；旧共享目录/显式 home 与旧配置文件保留（迁移不删除），不删用户数据；profile home、迁移标记与共享 runtime 可在回退后保留或手工清理；旧版本恢复读取旧布局，doctor 可继续报告 legacy 路径。
