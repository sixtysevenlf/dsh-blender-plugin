# blender/plugin-home Specification

## Purpose
定义插件唯一、可预测的持久数据根与配置入口，让用户级配置、缓存、作业状态和视觉运行时不再散落在包目录、系统临时区或 Blender 安装目录，并让 DSH 插件设置成为缓存的正式编辑入口。

## Requirements

### Requirement: Home is resolved deterministically

系统必须（SHALL）按固定优先级解析 profile 私有数据根：`DSH_BLENDER_HOME` 显式指定值最高；否则使用 host 注入的 `DSH_BLENDER_PROFILE_HOME`；否则当 DSH host 提供当前 profile 标识时使用 `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>`（`DSH_HOME` 未设置时使用 `~/.dsh/dsh-blender/profiles/<encoded>-<hash8>`）；无法取得 profile 标识时回退旧共享 `$DSH_HOME/dsh-blender` 并报告 legacy 来源。profile 私有 home 的基根独立于 `DSH_BLENDER_SHARED_HOME`，该变量只影响共享 runtime/vision root。目录段必须安全编码并带 hash 防止碰撞；解析结果必须在 `doctor` 与 `vision_status` 中报告来源，且同一进程内保持不变。

#### Scenario: Explicit home wins

- **WHEN** 用户设置 `DSH_BLENDER_HOME=D:/data/dsh-blender`
- **THEN** 当前 host 的私有持久数据写入该目录，`doctor` 报告 `home.source=env`

#### Scenario: Host injects profile and shared roots into Gateway

- **WHEN** host 为 profile `web` 启动 Gateway，并注入 `DSH_BLENDER_PROFILE_HOME` 与 `DSH_BLENDER_SHARED_HOME`
- **THEN** `doctor` 报告 `home.source=profile`、该 profile 私有 home 与共享 root；Gateway/owner 读取注入的共享 root，不扫描 `profiles/`，也不用 `DSH_BLENDER_HOME` 承载 profile

#### Scenario: Shared root override does not move profile home

- **WHEN** `DSH_BLENDER_SHARED_HOME` 指向另一个路径且没有 `DSH_BLENDER_HOME`
- **THEN** profile home、profile 锁与 queue/jobs 仍位于由 `DSH_HOME`/profile 标识决定的原路径，只有共享 runtime 与 vision 资产改用新 shared root

#### Scenario: Default home follows DSH_HOME

- **WHEN** 未设置 `DSH_BLENDER_HOME`、`DSH_HOME=C:/Users/me/.dsh`，且 DSH host 提供 profile `web`
- **THEN** 数据根位于 `C:/Users/me/.dsh/dsh-blender/profiles/` 下，目录名为 profile 的安全编码加 hash 后缀，`doctor` 报告 profile 来源与当前 profile

#### Scenario: Profile identifier cannot escape the profiles directory

- **WHEN** DSH profile 标识包含大小写、空白、Unicode、保留名、路径分隔符或 `..`
- **THEN** profile home 仍位于 profiles 目录内的单个安全目录段，非法段不会创建到父目录，且不同标识不会映射到同一目录

#### Scenario: No profile identity falls back to legacy

- **WHEN** 宿主没有提供 profile 标识，即使磁盘上存在多个 profile 目录
- **THEN** 插件不扫描目录猜测 profile，而是回退到 `$DSH_HOME/dsh-blender` 并在 `doctor` 中标注 legacy 来源

### Requirement: Home is created idempotently

插件激活或首次启动 Gateway 时，系统必须（SHALL）幂等创建 home 及其子目录 `logs/`、`state/`、`jobs/`、`sessions/`、`queue/`、`cache/`、`vision/`；已存在目录不得被清空或覆盖。创建发生在插件 `apply()` 与 Gateway 启动时，导入配置本身不得创建目录。创建失败必须返回结构化错误（`doctor.config.home.layout = {code:"home_unwritable", path, reason, fix}`），不能静默降级到包目录或系统临时区；只读 op 继续可用，各写入方跳过自己的目录。

#### Scenario: Fresh install creates the layout
- **WHEN** 插件第一次在干净机器上激活
- **THEN** home 及规定子目录存在，已有用户文件保持不变

#### Scenario: Unwritable home is explicit
- **WHEN** home 所在磁盘只读或权限不足
- **THEN** 插件返回 `home_unwritable`，包含路径、原因与修复建议，不把数据写到包目录；`doctor` 原样转出该结构，`vision_status` 等只读 op 仍可调用

### Requirement: Persistent data lives under home

所有插件持久数据必须（SHALL）位于 DSH Blender 数据根下：host 私有的配置、状态、作业记录、会话记录、队列、缓存与 DNN 活动选择位于当前 profile home；跨 profile 协调的端点/owner 位于共享 runtime 目录；模型、`models.yml`、labels、venv 与安装/下载缓存位于共享视觉资产目录。插件不得把用户数据写入 npm 包目录、Blender 安装目录或系统 Python；系统临时目录只允许存放可丢弃的单次进程文件。

#### Scenario: Job artifacts use home

- **WHEN** 一个 render 或 headless 作业完成
- **THEN** 作业记录、日志和缓存引用指向当前 profile home 下的路径，`npm pack` 内容不增加用户数据

#### Scenario: Legacy workDir is not the new default

- **WHEN** 机器上存在旧版 `dsh-blender-rt` 工作目录
- **THEN** 新数据仍写入 profile home/共享目录，旧目录只作为低优先级兼容来源被读取，且不会在未确认时删除

#### Scenario: Shared roots stay outside profile home

- **WHEN** profile web 与 profile desktop 同时运行
- **THEN** 各自的 queue/jobs/state/配置位于各自 profile home，端点登记与 owner 位于共享 runtime，模型/venv/cache 位于共享视觉资产目录，且没有任何用户数据写入包目录或系统临时目录

### Requirement: Settings are edited through the DSH config schema

插件必须（SHALL）在 DSH 插件配置 schema 中暴露 `features.dnn`、`cache.render.maxEntries`、`cache.render.maxBytes`、`cache.render.ttlDays`、`vision.python`、`vision.venv`、`vision.model`、`vision.dnn.backend` 与 `vision.dnn.device`，使 DSH 插件设置 UI 可以编辑并校验它们；未设置时使用文档默认值。`features.dnn` 默认 `false`，是 DNN 检测的唯一开关；DNN 字段保存后必须经当前 profile home 的 `vision/runtime.json`（位于 `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>/`）热应用，不要求重启 Gateway；`cache.render.*` 仍在下一次 Gateway 启动生效。`doctor` 与 `vision_status` 必须报告生效值和来源。

#### Scenario: Cache limit is editable

- **WHEN** 用户在 DSH 插件设置中把 `cache.render.maxEntries` 改为 4 并保存
- **THEN** 下一次 Gateway 启动使用 4 作为缓存条数上限，`doctor` 报告该值和配置来源

#### Scenario: Invalid cache limit is reported, not clamped

- **WHEN** 用户把 `cache.render.maxEntries` 设为 0 或 99
- **THEN** 生效值回落到文档默认值，`doctor` 的 `cache.render.issues` 报出字段、原值与允许范围；宿主不把非法值悄悄改成默认值后当合法值传递

#### Scenario: Invalid env value is ignored

- **WHEN** 进程环境设置 `DSH_BLENDER_DNN=maybe`
- **THEN** 该值被忽略，生效值来自配置/默认，`doctor` 报 `dnn_env_invalid` 并带原值

#### Scenario: DNN is off by default

- **WHEN** 插件全新安装且用户未修改设置
- **THEN** `doctor` 报告 `features.dnn=false` 且来源为默认值，`vision_detect` 返回 `dnn_disabled`，不自动下载模型

#### Scenario: DNN switch checks models immediately

- **WHEN** 用户在 DSH 插件设置中打开 `features.dnn` 并保存，shared models 目录没有 `.onnx`
- **THEN** 配置卡立即显示下载列表，不等 Gateway 重启；确认前不下载任何模型

#### Scenario: DNN switch applies without restart

- **WHEN** 用户保存 `features.dnn=true`，Gateway 在线且没有视觉请求在途
- **THEN** 宿主写当前 profile 的运行时快照并触发 reconcile；`doctor` 与 `vision_status` 报告 `features.dnn=true`、来源为插件设置，全程未重启 Gateway；打开开关本身不触发模型下载

#### Scenario: Busy worker defers a DNN config change

- **WHEN** 一个 `vision_detect` 在途，用户修改 `vision.dnn.backend` 并保存
- **THEN** 配置卡显示“等待当前检测结束”与 pending revision，不显示已生效；在途请求用旧配置完成，空闲后自动切换

#### Scenario: Unreachable Gateway is not shown as applied

- **WHEN** Gateway 不可达时用户点“保存并应用”
- **THEN** 配置卡显示 `gateway_unreachable`，不显示已生效，也不声称已热应用

### Requirement: DNN apply and probe are exposed in settings

DNN 分组必须（SHALL）提供“保存并应用”“检测可用性”“取消等待”“回滚上一版”入口，并显示 phase、activeRevision、pendingRevision、waitingFor 与 lastSwitchError。保存并应用必须写入候选 DNN 配置并调用 owner-only `/dsh-blender` RPC 的 `dnn.apply`；无在途请求时立即生效，有在途请求时登记 pending，配置卡不得把 pending 显示为已生效。检测可用性必须调用 `dnn.probe` 使用候选配置，逐项显示 pass/warn/fail 与 fix，不写快照、不改变运行中的 Gateway；保存并应用后必须自动再跑一次。

#### Scenario: Probe explains a missing dependency
- **WHEN** 候选配置为 `backend=onnxruntime`，自备 venv 缺少 `onnxruntime`
- **THEN** 检测结果显示该项 fail 与安装到该 venv 的 fix；不保存、不启动 worker、不改变当前生效配置

#### Scenario: Pending switch can be cancelled
- **WHEN** 配置卡显示 pending revision，用户点“取消等待”
- **THEN** 宿主用当前 active 配置写新 revision，取消 pending，配置卡恢复显示 active 已生效；在途请求不受影响

#### Scenario: Downloaded model is usable without restart
- **WHEN** 用户确认下载 `yolov5n`，宿主完成校验、写 labels 与 models.yml 条目
- **THEN** 配置卡提示可使用，下一次 `vision_detect` 直接用该模型，不要求重启 Gateway

### Requirement: DNN experimental status and DIY docs are discoverable

DSH 插件设置必须（SHALL）把 `features.dnn` 标为“实验性”，显示影响说明（YOLOv5/GPL-3.0、默认 CPU、结果可能不稳定、GPU 需自备环境），并提供指向 `https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md` 的链接。共享视觉资产目录初始化时必须（SHALL）在 `vision/models/GPU-DIY.md` 缺失时创建中英双语快捷说明，已存在时不得覆盖；`vision_status.dnn.docs` 必须返回该文件路径与同一 URL。

#### Scenario: Experimental badge and link are visible
- **WHEN** 用户打开 Blender 配置页的 DNN 分组
- **THEN** 开关旁显示“实验性”badge 与影响说明，并提供可点击的 GitHub 文档链接；不自动安装 ONNX Runtime 或 GPU 驱动

#### Scenario: Model directory has a bilingual quickstart
- **WHEN** 插件首次初始化共享视觉资产目录，且 `vision/models/GPU-DIY.md` 不存在
- **THEN** 创建包含中英文小节、默认 CPU、自备 venv/ONNX Runtime 步骤与完整文档链接的快捷说明；再次激活或文件已存在时不覆盖用户内容

### Requirement: Custom DNN backend settings are validated safely

`vision.venv` 默认空（使用托管环境），非空时必须是用户自备 venv 的绝对路径；`vision.dnn.backend` 默认 `opencv`，`vision.dnn.device` 默认 `cpu`。`backend=opencv` 与 `device=auto|gpu` 的组合必须（SHALL）被设置校验拒绝；`backend=onnxruntime` 必须配合非空 `vision.venv`，缺失时 `doctor`/`vision_status` 返回 `dnn_backend_unavailable`；插件不得安装 ONNX Runtime 或驱动。这些字段保存后必须热应用；需要换 worker 时按两阶段切换，配置卡显示 pending，不得中断在途请求。

#### Scenario: Custom backend requires a custom venv
- **WHEN** 用户设置 `vision.dnn.backend=onnxruntime` 但 `vision.venv` 为空
- **THEN** `doctor` 与 `vision_status` 报告 `dnn_backend_unavailable`，提示设置自备 venv 并安装 ORT，不自动安装

#### Scenario: Default inference remains CPU
- **WHEN** 用户启用 `features.dnn` 但未修改 backend/device/venv
- **THEN** `doctor` 与 `vision_status` 报告 `backend=opencv`、`device=cpu`，插件不 import onnxruntime

### Requirement: Effective config has one documented precedence

系统必须（SHALL）按“内置默认 → 包内默认 → 当前 home 配置 → `DSH_BLENDER_CONFIG` 显式文件 → DSH 插件设置 → 单项环境变量”的顺序合并配置；DSH 插件设置优先于文件值，只序列化非默认键，未改动字段不遮蔽 home 配置。旧用户与旧共享 home 配置不得再作为运行期回退层；端口/监听键按 Gateway 端口优先级解析，迁移输入中的端口/监听键不得进入 profile 配置。DNN 字段保存后，当前 profile home 的运行时快照优先于启动时插件配置，但 `DSH_BLENDER_DNN` 始终最高并锁定 `features.dnn`。`doctor` 必须报告最终生效值及其来源，且不得回显密钥。

#### Scenario: Untouched plugin setting does not shadow home

- **WHEN** 当前 profile 的 home 配置写 `features.dnn=true`、`vision.model=mymodel`，用户从未改过插件设置
- **THEN** 生效值来自该 profile 的 home，`doctor` 的来源为 `home`（或未写时为 `default`），不是 `plugin`

#### Scenario: Settings override file

- **WHEN** 当前 profile 的 home 配置文件写 `cache.render.maxEntries=8`，DSH 设置写 4
- **THEN** 生效值为 4，`doctor` 报告来源为插件设置

#### Scenario: Runtime snapshot wins for DNN fields

- **WHEN** 启动时 `DSH_BLENDER_PLUGIN_CONFIG` 写 `vision.dnn.backend=opencv`，用户随后在当前 profile 保存并应用 `onnxruntime`
- **THEN** 生效值为 `onnxruntime`，`doctor` 报告来源为运行时快照，直到再次应用或下次启动

#### Scenario: Env lock overrides the runtime snapshot

- **WHEN** 进程环境设置 `DSH_BLENDER_DNN=off`，而运行时快照写 `features.dnn=true`
- **THEN** 生效值为 `false`，配置卡显示 env 锁定，`dnn.apply` 返回 `dnn_env_locked`，不覆盖 `features.dnn`

#### Scenario: No config file still works

- **WHEN** 所有配置文件都不存在
- **THEN** 使用内置默认值启动，不创建项目级配置文件

#### Scenario: Port keys follow the dedicated Gateway order

- **WHEN** DSH 插件设置提供其他设置、显式 `DSH_BLENDER_CONFIG`、profile 配置文件与旧用户/旧共享配置中的端口值同时存在
- **THEN** 生效端口按 Gateway 端口优先级解析，配置页显示的来源与 `doctor` 一致；旧配置迁移忽略其中的端口/监听键，旧文件值不进入 profile 配置且不改变结果

#### Scenario: Profile runtime is not shared

- **WHEN** profile web 保存 DNN 选择而 profile desktop 未保存
- **THEN** 两个 profile 各自读取自己的 `vision/runtime.json`，desktop 不受 web 选择影响

### Requirement: Blender 配置只在已安装插件行与设置中提供

DSH Web 客户端必须（SHALL）从已安装的 `dsh-blender-plugin` 插件行（`plugins.row.config`，key 为 `dsh-blender-plugin#dsh-blender-plugin`）与 Settings 的 `settings.section`（id `blender`，order 60，label `Blender`）打开 Blender 配置页；MUST NOT 再向 `plugins.item` 注册 Blender 配置。两个入口必须渲染同一份完整配置页（virtual-gui 许可/依赖安装、DNN 配置与 Gateway 端口配置）。

#### Scenario: 内置插件配置不再出现 Blender

- **WHEN** 用户在 DSH Web 打开 Plugins 的内置插件配置分组
- **THEN** 列表中不再出现 Blender 配置卡，客户端注册记录没有 `plugins.item` 的 Blender 条目

#### Scenario: 已安装插件行提供配置入口

- **WHEN** 用户打开 Plugins → 已安装 → dsh-blender-plugin 并打开该插件行的配置
- **THEN** 显示完整 Blender 配置页，且注册 key 为 `dsh-blender-plugin#dsh-blender-plugin`

#### Scenario: 设置界面提供同一配置页

- **WHEN** 用户打开 Settings → Blender
- **THEN** 显示与已安装插件行配置相同的完整配置页，且 `settings.section` 条目 id 为 `blender`、order 为 60、label 为 `Blender`

### Requirement: Profile private and shared data roots are separated

每个 profile 的 queue、jobs、state、配置与 DNN 活动选择必须（SHALL）分别位于各自的 profile home，不得共享单写者文件；共享 runtime（端点登记/owner）与共享视觉资产目录由 `DSH_BLENDER_SHARED_HOME` 或默认 `$DSH_HOME/dsh-blender` 独立解析，所有 profile 共用。共享视觉资产包含模型、`models.yml`、labels、`GPU-DIY.md`、`venv/`、`cache/`、`install.lock`、`install-state.json`、`install.log` 与第三方通知，不包含任何 profile 的活动模型选择或 DNN runtime 快照。

#### Scenario: Two profiles isolate single-writer files

- **WHEN** profile web 与 profile desktop 同时提交 render/headless 作业
- **THEN** 每个 profile 的 JobStore 只读写自己的 `queue`/`jobs`，任一 profile 不会覆盖另一个 profile 的快照或事件日志

#### Scenario: Shared runtime is visible across profiles

- **WHEN** 两个 profile 的 host 同时运行
- **THEN** 二者在共享 runtime 目录各写自己的 host 登记，且都能读取同一共享记录来发现端点/占用信息；这些信息不在任一 profile home 内，也不存在另一份 profile 私有的跨 profile owner 真相

#### Scenario: Shared vision assets exclude active selection

- **WHEN** profile web 的 `vision.models.yml` 或模型文件放在共享视觉资产目录
- **THEN** 该目录不存放 profile 的 `vision/runtime.json`，profile desktop 的活动模型选择仍独立保存在自己的 home 中，且共享模型/`models.yml` 的安装锁与状态位于共享根而不是任一 profile

### Requirement: Legacy shared home is preserved as a read-only legacy source

在 profile 模式下，升级后旧共享 home 中的旧 `queue`/`jobs`/`config`/`state`/`logs` 与旧 `vision/runtime.json` 等遗留数据必须（SHALL）保留为只读遗留数据来源，不得删除或覆盖；host 不得把旧 `queue`/`jobs` 复制到多个 profile；旧共享 `vision/runtime.json` 不自动复制；默认 shared root 与旧共享根重合时，`<shared root>/vision/` 下的共享视觉模型、venv、缓存与 `models.yml`/labels/`install.lock` 按共享视觉资产规则管理，可复用已有资产并原子新增/更新，但已有同名 key 不覆盖；`doctor` 必须报告 legacy 路径与迁移状态。

#### Scenario: Legacy queue is not fanned out

- **WHEN** 升级前旧共享 home 中存在 queue/jobs 记录，升级后多个 profile 首次启动
- **THEN** 旧目录保持原位且只读，各 profile 的 queue/jobs 各自为空或独立创建，不把旧记录复制到多个 profile

#### Scenario: Legacy shared vision assets are reused

- **WHEN** 旧共享视觉资产目录已有模型、venv 或 cache
- **THEN** 新 profile home 布局继续把共享视觉资产指向该目录，不复制一份到每个 profile；默认 shared root 与旧共享根重合时，该目录按共享视觉规则管理（唯一 `install.lock`、原子 rename、已有同名 key 不覆盖），允许复用旧资产并原子新增/更新共享资产

#### Scenario: Legacy queue and jobs are not copied

- **WHEN** profile home 首次启动且旧共享 home 中已有 queue/jobs 与旧 `vision/runtime.json`
- **THEN** 不复制旧 queue/jobs 或旧 vision runtime 到该 profile，profile 从独立状态启动，旧内容保留并经 `doctor` 报告为 legacy

### Requirement: Legacy config migrates once into the profile home

每个 profile 首次启动时，host 必须（SHALL）在 profile 锁内、解析 effectivePort 之前，将旧用户配置与旧共享 home 配置中已识别的非端口/监听设置一次性合并到当前 profile home 的 `dsh-blender.config.json`（旧共享覆盖同键，已有 profile 键不覆盖），成功后记录迁移完成状态；迁移后不得再读取旧用户或旧共享配置层，端口/监听键不得迁移。迁移失败不得回退旧配置层，必须在 `doctor` 报告并可重试；显式 `DSH_BLENDER_HOME` 与无 profile 的 legacy 回退不执行该迁移，也不读取旧配置回退层。

#### Scenario: Legacy config is migrated once into the profile home

- **WHEN** profile web 首次启动，旧共享 home 中存在 `dsh-blender.config.json`（例如 `$DSH_HOME/dsh-blender/dsh-blender.config.json`），旧用户配置 `~/.dsh/dsh-blender.config.json` 也存在，且其中包含端口、监听字段、已识别普通设置、未知设置和非法值
- **THEN** 已识别的非端口/监听设置被合并写入 profile web 的 `dsh-blender.config.json`，同键以旧共享为准，已有 profile 配置键保留；端口/监听键、未知/已移除/非法值不写入；旧文件不被改写；迁移完成状态被记录

#### Scenario: Explicit and legacy homes do not read old config layers

- **WHEN** 使用显式 `DSH_BLENDER_HOME`，或无法取得 profile 标识而回退 legacy home
- **THEN** 不执行旧配置迁移，也不读取旧用户或旧共享配置回退层；只读取当前 home 配置

#### Scenario: New profile gets one legacy seed on first start

- **WHEN** 一个尚未迁移的新 profile 首次启动，且旧用户或旧共享配置文件仍存在
- **THEN** 按同一规则迁移一次并记录该 profile 的迁移完成状态；该 profile 重启时不再迁移

#### Scenario: Migrated profile stops reading old config

- **WHEN** profile web 已完成迁移，随后用户修改或删除旧用户配置/旧共享配置，或重启同一 profile
- **THEN** profile web 的生效配置和 `doctor` 来源不变，旧层不再被读取，重启也不重新迁移

#### Scenario: Failed migration does not fall back

- **WHEN** 旧配置解析或迁移写入/标记失败
- **THEN** 迁移不标记完成，旧配置层不恢复参与解析，`doctor` 报告失败状态；下次同一 profile 启动可重试，且不会覆盖已有 profile 配置键

#### Scenario: Legacy state is reported

- **WHEN** 当前 profile 首次启动并尝试旧配置迁移，或检测到旧共享 home
- **THEN** `doctor` 报告 legacy 路径、迁移完成/可重试状态、当前 profile home 与被忽略的端口/监听键，不把旧目录误报为当前 profile 私有 home
