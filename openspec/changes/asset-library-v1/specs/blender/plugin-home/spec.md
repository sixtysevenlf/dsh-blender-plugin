# Spec Delta

## ADDED Requirements

### Requirement: DSH 资产库根从当前 profile 的私有 home 派生

DSH 托管资产库根 SHALL 是当前插件私有 home 下的 `assets` 子目录，沿用现有 profile 私有 home 的解析优先级（显式 home 覆盖 → host 注入的当前 profile 私有 home → 当前 profile 的私有目录 → legacy 共享 home），并由 host 映射为 Blender 可访问的绝对路径。Host MUST 通过现有设置握手把该根交给 addon，并通过无头查询环境交给查询进程；addon 与查询进程 MUST 收到同一个根。Addon 与资产查询实现 MUST NOT 自行读取 host home 环境变量或重写解析，MUST NOT 新增独立资产库配置来源。

#### Scenario: 显式 home 决定资产库位置

- **WHEN** host 设置 `DSH_BLENDER_HOME=D:/data/dsh-blender` 并启动 Gateway
- **THEN** 下发给 addon 的资产根指向 `D:/data/dsh-blender/assets`（按其 Blender 边路径形态），headless 查询收到同一个根；`doctor` 报告的 home 来源仍为 `env`

#### Scenario: Profile 私有 home 不被共享根移动

- **WHEN** host 为 profile `web` 注入 profile 私有 home，并把共享根设置到另一路径
- **THEN** 下发给 addon 的资产根位于该 profile 私有 home 的 `assets/` 下，不落到共享 home、包目录或 OS home；共享根覆盖只影响共享 runtime/vision root

### Requirement: 资产库根不新增配置来源且懒创建

系统 MUST NOT 新增 host `assetLibraryDir`、`DSH_BLENDER_ASSET_LIBRARY` 或等价配置键作为资产库的第二真源；`DSH_BLENDER_SHARED_HOME` 只影响共享 runtime/vision root，不得移动资产库根。`assets/` MUST NOT 加入启动时预创建的既有布局目录列表：查询不存在的库 MUST 返回空列表与库路径而不创建，首次保存时才由 addon 懒创建；目录无法创建或不可写时，保存 MUST 返回 `asset_library_unavailable`。

#### Scenario: 查询不创建目录

- **WHEN** 全新 profile 的 `assets/` 尚不存在时调用 `asset_list(source="dsh")`
- **THEN** 返回空列表与库路径，目录仍不存在，启动时既有布局目录列表不变

#### Scenario: 只读或不可写时不假装可用

- **WHEN** 解析出的 `assets` 目录无法创建或不可写
- **THEN** 保存返回结构化 `asset_library_unavailable`（含路径、原因与修复提示），不把数据写到包目录、系统临时区或共享根；只读列表仍可工作

## MODIFIED Requirements

### Requirement: Persistent data lives under home

所有插件自有持久数据必须（SHALL）位于 DSH Blender 数据根下：host 私有的配置、状态、作业记录、会话记录、队列、缓存、DNN 活动选择与 DSH 托管的默认资产库位于当前 profile home；跨 profile 协调的端点/owner 位于共享 runtime 目录；模型、`models.yml`、labels、venv 与安装/下载缓存位于共享视觉资产目录。用户通过 addon 的资产库偏好明确选择并已在 Blender 注册的外部 Asset Library 是用户管理的资产目的地：插件按该选择保存的用户资产位于此外部库，不属于插件自有持久数据，不得被复制到插件私有 home，也不因该例外移动任何插件配置、缓存或作业状态。插件不得把插件自有数据写入 npm 包目录、Blender 安装目录或系统 Python；系统临时目录只允许存放可丢弃的单次进程文件（包括按调用清理的 `asset_get` 临时 PNG）。

#### Scenario: Job artifacts use home

- **WHEN** 一个 render 或 headless 作业完成
- **THEN** 作业记录、日志和缓存引用指向当前 profile home 下的路径，`npm pack` 内容不增加用户数据

#### Scenario: Legacy workDir is not the new default

- **WHEN** 机器上存在旧版 `dsh-blender-rt` 工作目录
- **THEN** 新数据仍写入 profile home/共享目录，旧目录只作为低优先级兼容来源被读取，且不会在未确认时删除

#### Scenario: Shared roots stay outside profile home

- **WHEN** profile web 与 profile desktop 同时运行
- **THEN** 各自的 queue/jobs/state/配置位于各自 profile home，端点登记与 owner 位于共享 runtime，模型/venv/cache 位于共享视觉资产目录，且没有任何插件自有用户数据写入包目录或系统临时目录

#### Scenario: User-selected external asset library is not plugin-private state

- **WHEN** 用户在 addon 偏好中选择一个已注册且可写的外部 Asset Library 作为保存目标并执行 `asset_save`
- **THEN** 保存的资产文件位于该外部库且回执 `AssetRef.source="user"`，插件不把它复制到当前 profile home；插件自有配置、缓存与作业状态仍全部位于原私有 home 或既有共享根
