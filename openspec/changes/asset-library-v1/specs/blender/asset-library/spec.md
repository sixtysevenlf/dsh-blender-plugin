# Spec Delta

## Purpose

定义 DSH 与 Blender 之间的本地资产库能力：把当前文件中的对象、材质、集合及其他可资产化 ID 保存为可复用文件；通过统一 `AssetRef` 查询/导入 DSH 托管库、用户 Asset Library、内置 Essentials 和当前文件资产；在 Asset Browser 侧栏把所见资产发送到 DSH 草稿，并对跨 Blender 版本的读取与缩略图给出明确边界。

## ADDED Requirements

### Requirement: 统一资产引用与所见即所得

系统 SHALL 用 `AssetRef` 表示资产，包含 `source`（`dsh` / `user` / `essentials` / `current_file`）、`library`（本地 `.blend` 的绝对路径或空）、`id_type` 和 `name`。`source="dsh"` MUST 指 DSH 托管库根 `<private home>/assets` 下的文件；`user` MUST 指 Blender 偏好里注册的其他非 DSH Asset Library；`essentials` 指 Blender 内置 Essentials；`current_file` 指当前打开文件里的资产。一个 `.blend` 中的多个资产 MUST 各自成为独立引用；系统 MUST NOT 用文件路径作为资产唯一键。

Asset Browser 中可见的本地资产 MUST 能通过查询/导入链路使用；系统 MUST NOT 只支持 DSH 库而静默忽略用户库、Essentials 或当前文件资产。

#### Scenario: 一个文件包含多个资产

- **WHEN** 一个 `.blend` 同时包含对象资产 `Chair` 和材质资产 `Wood`
- **THEN** `asset_list` 返回两行不同 `AssetRef`，二者的 `library` 相同但 `id_type` / `name` 不同

#### Scenario: 用户库资产可查询

- **WHEN** 用户在 Blender 偏好中注册了包含资产的 Asset Library，并查询 `source="user"`
- **THEN** 该库中的资产以 `AssetRef` 返回，可交给 `asset_import`

#### Scenario: 当前文件资产不要求复制

- **WHEN** 用户选择当前文件中已存在的资产并调用 `asset_import`
- **THEN** 系统返回 `ok:true`、`status:"asset_already_in_scene"` 和实际 ID 名，不创建副本，也不从同一文件再次 append

### Requirement: 本地资产保存语义

系统 SHALL 把当前文件中的对象、材质、集合或其他可资产化 ID 保存到 addon 配置的可写资产库，每个资产对应一个独立 `.blend` 文件。保存 MUST 只新建文件，MUST NOT 覆盖已有资产；同名时使用确定性的 `-2`、`-3` 后缀，并在回执中返回实际路径、`AssetRef` 与缩略图状态。

系统 SHALL 支持按 `id_type + name` 保存任意可资产化 ID 类型，并保留 object / material / collection 的便捷参数；不可资产化或不支持的类型 MUST 返回 `unsupported_asset_type`，MUST NOT 伪造成功。保存回执的 `AssetRef.source` MUST 按实际落点分类：位于 DSH 托管库根之下为 `dsh`，位于其他已注册可写库为 `user`。

#### Scenario: 保存新对象资产

- **WHEN** 用户对当前文件中的对象 `Chair` 执行 `asset_save`，目标名在库中不存在
- **THEN** 系统创建对应 `.blend`，保留资产元数据，并返回 `AssetRef`、实际路径和缩略图状态

#### Scenario: 同名资产不覆盖

- **WHEN** 库中已有 `chair.blend`，用户再次保存名为 `chair` 的对象资产
- **THEN** 系统创建 `chair-2.blend`，原 `chair.blend` 保持不变，回执返回新路径

#### Scenario: 保存非对象资产

- **WHEN** 用户用 `id_type="WORLD"` 和名称保存一个可资产化的 World
- **THEN** 系统保存该 ID 并返回对应 `AssetRef`；若该类型不可资产化，则返回 `unsupported_asset_type`

### Requirement: 原子写入与当前文件保护

系统 SHALL 以同目录临时文件加不覆盖落位的方式写入资产文件；保存失败时 MUST NOT 留下半成品，也 MUST NOT 破坏库中已有文件。系统 MUST 只使用不会覆盖已有目标的落位方式（`os.link` 失败后用 `O_CREAT|O_EXCL` 预留再替换自己预留的文件），MUST NOT 用无条件覆盖的 `os.replace` 实现“只新建”。

当目标路径 realpath 等于当前 Blender 已打开文件时，系统 MUST 在写入前拒绝，并返回可执行错误；MUST NOT 调用已知会崩溃的覆盖写入。

#### Scenario: 保存中途失败

- **WHEN** 写入资产文件过程中发生磁盘或权限错误
- **THEN** 系统返回结构化保存错误，库目录不出现不完整资产文件，已有同名资产不受影响

#### Scenario: 拒绝写入当前打开的文件

- **WHEN** 目标资产路径与当前 Blender 已打开的 `.blend` 相同
- **THEN** 系统拒绝保存并返回 `asset_path_invalid`，不调用会崩溃的写入

#### Scenario: 并发创建同名文件

- **WHEN** 两个保存请求同时尝试创建同一个目标文件名
- **THEN** 只有一个成功，另一个使用下一个后缀或返回 `asset_exists_race`，不覆盖先成功的文件

### Requirement: 资产库位置与私有 home

DSH 托管资产库根 SHALL 是当前插件私有 home 下的 `assets` 目录，由 `runtime/home.ts` 单一解析（`DSH_BLENDER_HOME` → `DSH_BLENDER_PROFILE_HOME` → 当前 profile 的 `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>` → legacy）。Host MUST 把解析结果经 `toBlenderPath` 映射为 Blender 可见绝对路径，通过现有 settings 的 `assets.root` 交给 addon，并通过 headless 环境 `DSH_ASSET_ROOT` 传给查询进程。系统 MUST NOT 在 addon 或 `workflow.asset` 重写 home 解析，也 MUST NOT 新增 host `assetLibraryDir` / `DSH_BLENDER_ASSET_LIBRARY` 等第二来源。

#### Scenario: Profile 根与共享根独立

- **WHEN** host 为 profile `web` 解析私有 home，同时设置 `DSH_BLENDER_SHARED_HOME`
- **THEN** `settings.assets.root` 位于该 profile 私有 home 的 `assets/` 下，只有共享 runtime/vision root 改用新路径；`HOME_LAYOUT_DIRS` 不变

#### Scenario: 显式 home 决定资产库位置

- **WHEN** host 设置 `DSH_BLENDER_HOME=D:/data/dsh-blender` 并启动 Gateway
- **THEN** `assets.root` 指向该目录下的 `assets`（按其 Blender 边路径形态），headless 查询收到 `DSH_ASSET_ROOT` 为同一个值

### Requirement: 资产保存目标与默认库注册

保存目标 SHALL 由 addon 偏好的 Asset Library 名 + Subfolder 决定（默认库名 `DSH Assets`、默认 subfolder 为空；解析结果只读显示）。DSH 默认库目录 MUST 在首次保存时用 `K.facts.assets_root` 创建并调用 `bpy.ops.preferences.asset_library_add` 注册；addon MUST NOT 重新推导默认库路径。保存只允许写到 addon 配置的可写库；Essentials、当前文件与只读库 MUST 返回 `asset_library_readonly`；目录不可创建或没有可用可写库 MUST 返回 `asset_library_unavailable` 与可执行提示。

#### Scenario: 默认库首次保存

- **WHEN** 用户在 profile `web` 下没有手动配置资产库，执行第一次 `asset_save`
- **THEN** 系统在该 profile 私有 home 的 `assets/` 下创建并注册默认库，保存成功后可在 Asset Browser 看到；路径不落到共享 home、包目录或 addon 自行推导的目录

#### Scenario: 只读库

- **WHEN** addon 配置的目标库是 Essentials 或只读库
- **THEN** 系统返回 `asset_library_readonly`，不尝试写入

### Requirement: 资产查询与只读保证

系统 SHALL 提供 `asset_list` 和 `asset_get`，支持按来源、库、类型、名称/描述和 tags 筛选。查询 MUST 只读：MUST NOT 打开文件替换当前场景，MUST NOT 改变当前选择，MUST NOT 返回原始像素数组，MUST NOT 让 GUI 的 `bpy.data` 加载或移除外部库。

#### Scenario: 查询不改变当前场景

- **WHEN** 用户在有未保存修改的 GUI 场景中执行 `asset_list` 或 `asset_get` 查询文件库（或通过已连接会话查询当前文件）
- **THEN** 当前场景的对象、选择状态、已加载库和文件路径保持不变；文件库扫描发生在独立 headless 子进程

#### Scenario: tags 筛选

- **WHEN** 用户执行 `asset_list` 并传入多个 tags
- **THEN** 系统只返回同时具有这些 tags 的资产；tags 只用于筛选/展示，不参与资产身份判断

### Requirement: 文件库查询通过 Gateway 同步 headless 完成

`asset_list` / `asset_get` 对 `dsh` / `user` / `essentials` / `all` 的文件库查询 MUST 由 Gateway 本地 asset 处理器编排，在一个短生命周期 headless Blender 子进程内调用同一 `workflow.asset` 实现，退出即清理。查询 MUST NOT 要求已连接 GUI 会话，MUST NOT 占用 `blender_run` 的 render/headless 作业队列；读取 `user` 注册库时 MUST 传 `useUserConfig` 加载用户 Blender 配置，`--factory-startup` 不得清空用户 Asset Library 列表。

#### Scenario: 文件库查询不需要 GUI 会话

- **WHEN** 没有连接任何 GUI Blender 时调用 `asset_list(source="dsh")` 或 `source="all"`
- **THEN** Gateway 本地处理器启动同步 headless 子进程并返回列表/空列表与库路径，不返回 session 错误，addon 收不到请求

#### Scenario: 用户注册库被发现

- **WHEN** 用户的 Blender 配置注册了包含资产的 Asset Library，且无 GUI 会话时查询 `source="user"`
- **THEN** headless 子进程加载用户配置并返回该库资产，不因 `--factory-startup` 返回空列表

### Requirement: current_file 与 all 的边界

`current_file` MUST 显式选择并只读 live `bpy.data`；它是 session-read 操作，需要合法 GUI 会话但不需要写授权，无会话时 MUST 由 host/Gateway 会话门返回 `session_required`，MUST NOT 偷偷打开文件或返回空列表冒充成功。`all` MUST 只包含 `dsh` / `user` / `essentials`，MUST NOT 自动包含未保存的当前文件。

#### Scenario: 当前文件查询无会话

- **WHEN** 没有可用的 GUI 会话，用户查询 `source="current_file"` 或对 `current_file` 引用调用 `asset_get`
- **THEN** host/Gateway 的会话门返回结构化 `session_required`，不启动 headless 冒充当前文件、不打开文件、不返回空列表

### Requirement: 用户库约束、损坏文件与分页

`user` 的 `library` MUST 在 Blender 已注册库中，系统 MUST 拒绝任意路径扫描。扫描 MUST 跳过非 `.blend`、符号链接、当前打开文件；损坏文件 MUST NOT 使整次列表失败，返回行内 `readable:false` 与原因。结果 MUST 按 `source, library, id_type, name` 稳定排序后再按 `offset` / `limit` 分页。`asset_list` 只返回缩略图三态；`asset_get` 文件引用在 headless 内读预览并写最多一张临时 PNG，不把像素数组放进 JSON。

#### Scenario: 损坏文件不拖垮整次列表

- **WHEN** 扫描到一个损坏或不可读的 `.blend`
- **THEN** 该行标记 `readable=false` 和原因，其他资产仍正常返回

#### Scenario: 稳定排序后分页

- **WHEN** 一次查询命中多个库或类型的资产并传入 `offset` / `limit`
- **THEN** 返回顺序按 `source, library, id_type, name` 排序，分页基于排序后的完整结果而非单个文件内顺序

### Requirement: 资产缩略图

系统 SHALL 在保存资产时尽力生成 128×128 预览并随资产文件持久化；缩略图不可用时 MUST 返回 `embedded`、`missing` 或 `unreadable` 的明确状态，MUST NOT 用占位图伪装成真实预览。`asset_list` MUST NOT 返回像素；`asset_get` 最多返回一张临时 PNG 的路径，不把像素数组放进 JSON。

Host 的 `blender_op(action="plan")` 回执收尾 MUST 默认给 `asset_get` 附图，最多 1 张；无论附图成功、失败还是被跳过，host MUST 在尝试后 best-effort 清理该临时 PNG，清理失败不把成功结果伪装成失败。

#### Scenario: 对象资产缩略图持久化

- **WHEN** 用户保存对象资产，随后重新查询
- **THEN** 缩略图状态为 `embedded`，`asset_get` 可读取 128×128 预览

#### Scenario: 空集合没有缩略图

- **WHEN** 用户保存没有可见内容的空集合
- **THEN** 回执和查询结果标记 `missing` / `empty_collection`，不生成伪造图片

#### Scenario: 详情只附图一张

- **WHEN** 用户执行 `asset_get` 且回执带有效临时 PNG
- **THEN** host 最多附 1 张图片，并在附图尝试后清理临时文件，不把像素数组放进 JSON

### Requirement: 资产导入

系统 SHALL 默认以 append 方式把外部文件资产导入当前场景，并返回实际创建的 Blender 数据块名称。名称冲突时 MUST 返回源名到实际名的映射；集合导入 MUST 连同子对象一起导入。导入失败时 MUST 回滚本次新建的数据块，MUST NOT 留下部分导入。

`asset_import` MUST 接受 1–20 个 `AssetRef`。`current_file` 引用 MUST 返回 `{ok:true, status:"asset_already_in_scene", name, id_type}`，直接使用现有数据块，不默认复制。在线/未下载或无本地可导入路径的资产 MUST 返回 `asset_not_local`，不访问网络。

#### Scenario: 对象名称冲突

- **WHEN** 导入名为 `Chair` 的对象资产，当前场景已有同名对象
- **THEN** 系统创建带 Blender 后缀的实际对象，并返回 `Chair` 到实际名称的映射

#### Scenario: 导入集合资产

- **WHEN** 导入包含子对象的集合资产
- **THEN** 系统导入集合及子对象，并返回全部实际名称

#### Scenario: 导入失败不产生部分场景

- **WHEN** 资产文件损坏、版本不兼容或导入过程中出错
- **THEN** 系统返回结构化错误，删除本次新建的数据块，当前场景不残留部分资产

#### Scenario: 当前文件资产直接使用

- **WHEN** 用户导入 `source="current_file"` 的资产
- **THEN** 系统返回 `ok:true`、`status:"asset_already_in_scene"` 和现有 ID 名，不创建 `.001` 副本

### Requirement: 跨 Blender 版本兼容

系统 SHALL 在资产元数据/回执中记录来源 Blender 版本。实际读取因版本不兼容失败时，系统 MUST 返回结构化 `asset_version_unsupported`，包含路径、来源版本、当前版本和可执行提示；MUST NOT 声称成功，MUST NOT 把底层“不是 blend 文件”直接暴露。系统 MUST NOT 仅凭版本号预判不可读。

#### Scenario: 旧版 Blender 读取新版资产

- **WHEN** Blender 4.2 实际读取由 Blender 5.2 创建的资产并失败
- **THEN** 系统返回 `asset_version_unsupported`，不尝试导入，也不暴露底层错误

#### Scenario: 兼容版本读取

- **WHEN** 读取方 Blender 能成功读取资产文件
- **THEN** 系统正常返回元数据，并保留来源版本

### Requirement: Asset Browser 侧边栏

系统 SHALL 在 `blender/addon/dsh_blender_bridge/ui/panels/asset_browser.py` 注册 `FILE_BROWSER` / `TOOL_PROPS` 的 `DSH Assets` 侧栏，读取 `context.selected_assets`（不按来源过滤）显示当前选中的 1–20 个资产并提供发送操作；无选中时 MUST 显示空态并禁用发送，MUST NOT 抛异常；超过 20 个时 MUST 禁用发送并提示，MUST NOT 静默丢弃。侧栏 MUST 只读，MUST NOT 写场景、改变选择、生成缩略图或解析版本。

#### Scenario: 显示全部选中资产

- **WHEN** 用户在 Asset Browser 中选中 DSH 库、用户库、Essentials 或当前文件的资产
- **THEN** 面板显示名称/类型/来源/文件，发送按钮可用（数量 1–20）

#### Scenario: 无选中资产

- **WHEN** Asset Browser 没有选中资产
- **THEN** 面板显示空态，发送操作禁用，不产生错误

#### Scenario: 超过 20 个

- **WHEN** 用户选中 21 个资产
- **THEN** 面板禁用发送并提示最多 20 个，不截断后发送

### Requirement: Asset Browser 发送走现有选择通路

保存/导入 MUST 走 `blender_op` 的 `asset` family。`ui/operators.py` 的 `DSHBB_OT_SendAssetToDSH` 与 `commands/selection.py` 的 payload builder / sender MUST 复用现有 `requests.post(gateway_http_url() + "/host/selection")` 通路，MUST NOT 新增 addon wire command，MUST NOT 在面板或 addon 复制资产保存/导入逻辑。

#### Scenario: 发送资产到 DSH 草稿

- **WHEN** 用户点击发送
- **THEN** 系统通过现有 `/host/selection` 发送 `kind="asset"` 与 1–20 个 `AssetRef`，DSH 草稿出现对应引用，不新增 HTTP route

### Requirement: 选择载荷 kind=asset 的结构

系统 SHALL 扩展现有 `/host/selection` 支持 `kind="asset"`：`selection.assets` 含 1–20 个 `AssetRef` 与可选 `tags` 展示信息；MUST NOT 包含 `sourceVersion`、`thumbnail`、原始像素或与资产无关的字段。asset 选择 MUST 保留通用 envelope（`v`/`source`/`sent_at`/`scene`/`activity`）与 `kind="asset"`、`count=assets.length`、`names` 与 `assets`。

#### Scenario: 合法多选

- **WHEN** 用户发送 2 个资产
- **THEN** 选择载荷 `kind="asset"`，`count=2`，`names` 对应两个资产，草稿文本包含其来源和导入提示，Web 与 TUI 文本一致

### Requirement: asset 载荷严格拒绝且不影响旧类型

asset 载荷的非法 `source` / `id_type` / `library` / `name` 长度、空数组或超过 20 个 MUST 整条拒绝并返回 HTTP 400，MUST NOT 猜测、截断或部分接收；既有 `objects` / `collection` 的消毒与接收语义不得回归。TUI 与 Web MUST 共用 `src/surfaces/core/selection.ts` 的草稿文本，包含来源与导入提示；TUI chip title 另在 `src/tui/selection.ts` 展示数量/名称。

#### Scenario: 超限或非法载荷

- **WHEN** 客户端发送 21 个资产、空数组、未知 source 或非法 id_type
- **THEN** host 返回 HTTP 400 与结构化错误，不写入选择存储，旧的 objects/collection 选择仍可正常存储

### Requirement: 操作目录与声明源

系统 SHALL 在 `blender_op` 的 `asset` family 暴露 `asset_save`、`asset_list`、`asset_get`、`asset_import`、`asset_selftest`、`asset_help`，不新增模型工具。family/op 存在性 MUST 来自 `contracts/source/catalog.json` 的生成投影，策略 MUST 来自 `contracts/source/op-policy.json` 的生成投影；系统 MUST NOT 为解决资产策略迁移全部 catalog op 元数据或新增 host-local 家族，`PLAN_HOST_LOCAL_OPS` 仍只含 `vision_*`。

#### Scenario: 未知资产操作

- **WHEN** 用户调用不存在的资产操作名
- **THEN** 系统返回结构化未知操作错误，并在可用时给出最接近的操作名

### Requirement: asset 的会话门与写门

`asset_list` / `asset_get` / `asset_help` MUST 列入只读与 session-free；文件库 `asset_list` / `asset_get` 与 `asset_help` 不要求 GUI 会话。`source="current_file"` 或 `ref.source="current_file"` 时 MUST 按 session-read 判定（要求合法会话、不需写授权）；`asset_save` / `asset_import` / `asset_selftest` MUST 仍是有写作用域、需 GUI 会话的 op。Host 与 Gateway MUST 消费同一生成判定，MUST NOT 各自硬编码 asset 清单。

#### Scenario: 只读文件查询不要求会话

- **WHEN** 别处持有写租约且没有 ready GUI 会话，用户调用 `asset_list(source="dsh")` 或 `asset_help`
- **THEN** 查询不被租约拒绝，由 Gateway 本地 asset 处理器响应，不需要 ready GUI 会话

#### Scenario: 当前文件查询需要会话只读门

- **WHEN** 用户调用 `asset_list(source="current_file")` 或 `asset_get(ref={source:"current_file",...})`
- **THEN** 无合法 GUI 会话时在会话门返回 `session_required`；有合法会话时无需写 grant 即可经 GUI 路由到 `workflow.asset` 只读 live `bpy.data`

#### Scenario: 写 op 需要会话与写授权

- **WHEN** 用户在没有会话或没有对应写授权时调用 `asset_save` / `asset_import` / `asset_selftest`
- **THEN** 系统按现有会话/租约门返回结构化错误，不创建或导入文件，不把写 op 当作 session-free

### Requirement: 空库、外部变更与错误契约

系统 SHALL 在资产库为空或 DSH 库目录尚不存在时返回空列表和库路径，而不是错误；不因查询而创建目录。刷新后 MUST 反映外部新增、删除或重命名。所有保存/导入失败 MUST 返回 `{ok:false, error, stage, hint, next?}`，MUST NOT 以 `ok:true` 掩盖失败；`asset_already_in_scene` 是 `ok:true` 的状态而非错误码。当前文件查询缺会话的 `session_required` 由既有平台会话门产出。

#### Scenario: 空资产库

- **WHEN** 用户对刚创建或尚不存在的 DSH 库执行 `asset_list`
- **THEN** 系统返回空列表、库路径和下一步提示，不创建目录

#### Scenario: 外部新增后刷新

- **WHEN** 用户在 DSH 之外向库新增合法资产文件，然后再次查询
- **THEN** 新资产出现在列表中

#### Scenario: 保存失败可执行

- **WHEN** 资产库不可写
- **THEN** 系统返回 `asset_library_unavailable` 和检查权限/切换库的提示，不留下文件
