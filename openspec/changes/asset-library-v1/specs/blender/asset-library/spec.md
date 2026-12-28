# Spec Delta

## Purpose

定义 DSH 与 Blender 之间的本地资产库能力：把当前文件中的对象、材质、集合及其他可资产化 ID 保存为可复用文件；通过统一 `AssetRef` 查询/导入 DSH 托管库、用户 Asset Library、内置 Essentials 和当前文件资产；在 Asset Browser 侧栏把所见资产发送到 DSH 草稿，并对跨 Blender 版本的读取与缩略图给出明确边界。

## ADDED Requirements

### Requirement: 统一资产引用与所见即所得

系统 SHALL 用 `AssetRef`（`source`、`library`、`id_type`、`name`）表示资产；`source` 为 `dsh` / `user` / `essentials` / `current_file`，分别指托管库根下文件、已注册的其他本地库、Blender 内置本地捆绑库与当前文件资产。`.blend` 内多个资产 MUST 各自独立引用，MUST NOT 以文件路径作为唯一键。

Asset Browser 可见的本地资产 MUST 可查询、可导入，MUST NOT 忽略 user / Essentials / current_file。内置 Essentials 是本地捆绑资产，MUST 与 dsh / user 一样可查询、可导入，MUST NOT 被当作在线或 `asset_not_local`。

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

### Requirement: 跨平台资产文件名清理

系统 SHALL 对保存资产的文件名做跨平台一致的确定性清理：把 `< > : " / \ | ? *` 与 ASCII 控制字符（U+0000–001F、U+007F）替换为 `_`，去掉首尾空白与结尾点，清理后空 stem MUST 用 `asset`。清理后的 stem 取第一个 `.` 之前的基础名，若为大小写不敏感的 Windows 保留设备名（`CON`、`PRN`、`AUX`、`NUL`、`COM1`–`COM9`、`LPT1`–`LPT9` 及 `¹`/`²`/`³` 上标变体），MUST 在整个 stem 前加固定前缀 `_`；最后始终追加 `.blend`，再按 `-2`、`-3` 规则处理同名冲突。

#### Scenario: Windows 保留设备名被安全改写

- **WHEN** 保存名为 `CON`、`nul.txt` 或 `com1` 的对象资产
- **THEN** stem 分别变为 `_CON`、`_nul.txt`、`_com1`，生成普通资产文件（如 `_CON.blend`），不会创建或写入 Windows 设备命名空间

#### Scenario: 跨平台非法字符与空 stem

- **WHEN** 保存名为 `Mat: Red|A?` 的材质或只由点与空格组成的 ID 名
- **THEN** 前者按同一规则清理为 `Mat_ Red_A_` stem，后者回落为 `asset` stem，最终都追加 `.blend`；不同平台结果一致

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

### Requirement: 保存临时文件生命周期与清理失败回执

保存成功后 MUST 立即删除本轮临时文件（hard-link 后 unlink `temp`，或 `os.replace` 已把它移走），正常成功回执 MUST NOT 伴随残留 `.tmp-*`。唯一窄例外是底层 unlink 临时文件失败：已落位目标保持成功，MUST NOT 回滚或重新落位；回执 MUST 为 `ok:true` 且顶层 `warnings` 包含 `{code:"temp_cleanup_failed", message:<诊断>}`，后续查询 MUST 忽略 `.tmp-*` 内部名且不出现重复资产。

可捕获的失败 MUST 清理本轮临时文件与零字节预留并保持已有库状态；若进程在独占预留后被强杀而留下零字节目标，后续查询 MUST 把它标为 `readable:false` 与原因，MUST NOT 当作有效资产，后续保存 MUST NOT 覆盖它。

#### Scenario: 保存成功不留下临时文件

- **WHEN** 对象 `Chair` 的保存通过 hard-link 落位成功且临时文件 unlink 成功
- **THEN** 库目录只新增 `chair.blend`，不存在本轮 `.tmp-*.blend` 或零字节预留，随后扫描不出现重复资产

#### Scenario: 清理临时文件失败仍报告已保存

- **WHEN** hard-link 已创建目标资产，但随后 unlink 临时文件失败
- **THEN** 回执为 `ok:true`、目标有效且不回滚，顶层 `warnings` 含 `{code:"temp_cleanup_failed", message:<诊断>}`；后续扫描忽略该 `.tmp-*` 内部名，不产生重复资产

#### Scenario: 强杀留下的零字节预留

- **WHEN** 进程在 `O_EXCL` 预留目标后、replace 前被强杀，留下零字节目标文件
- **THEN** 后续查询把它标为 `readable:false` 与原因，后续保存不覆盖它而使用下一后缀

### Requirement: 资产库位置与私有 home

DSH 托管资产库根 SHALL 是当前插件私有 home 下的 `assets` 目录。私有 home MUST 沿用现有解析优先级：显式 home 覆盖 → host 注入的当前 profile 私有 home → 当前 profile 的私有目录 → legacy 共享 home；`DSH_BLENDER_SHARED_HOME` 只影响共享 runtime/vision root，MUST NOT 移动 profile 私有 home 或资产库根。Host MUST 把解析得到的资产库根映射为 Blender 可访问的绝对路径，并通过既有设置握手交给 addon、通过无头查询环境交给查询进程；两条路径收到的根 MUST 是同一个根。系统 MUST NOT 新增独立资产库路径配置源，addon 与查询实现 MUST NOT 自行读取 host home 环境变量重写解析。

#### Scenario: Profile 根与共享根独立

- **WHEN** host 为 profile `web` 解析私有 home，同时把共享根设置到另一路径
- **THEN** 下发给 addon 的资产根位于该 profile 私有 home 的 `assets/` 下，只有共享 runtime/vision root 改用新路径；插件启动时预创建的既有布局目录列表不变

#### Scenario: 显式 home 决定资产库位置

- **WHEN** host 设置 `DSH_BLENDER_HOME=D:/data/dsh-blender` 并启动 Gateway
- **THEN** 下发的资产根指向 `D:/data/dsh-blender/assets`（按其 Blender 边路径形态），headless 查询收到的资产根是同一个值

### Requirement: 资产保存目标与默认库注册

保存目标 SHALL 由用户可配置的 addon 资产库名与子目录决定（默认库名 `DSH Assets`、默认 subfolder 为空；只读解析 MUST NOT 创建目录）。同名库已注册时 addon SHALL 使用该库目录且不重新注册；已注册可写库下尚不存在的非空 subfolder SHALL 仅在 `ensure=True` 的真实保存时按需创建。首次保存时，若同名库尚未注册且目标是默认 DSH 库，addon SHALL 用 host 下发的当前 profile 资产根创建并注册该库；addon MUST NOT 重新推导默认库路径。保存只允许写到 addon 配置的可写库；Essentials、当前文件、只读库或不可写的目标目录 MUST 返回 `asset_library_readonly`；所需库根或子目录不可创建或没有可用可写库 MUST 返回 `asset_library_unavailable` 与可执行提示。用户明确选择并已注册的外部可写库是用户管理的资产目的地，保存到该库的资产以 `user` 来源返回，不复制到插件私有 home。

#### Scenario: 默认库首次保存

- **WHEN** 用户在 profile `web` 下没有手动配置资产库，执行第一次 `asset_save`
- **THEN** 系统在该 profile 私有 home 的 `assets/` 下创建并注册默认库，保存成功后可在 Asset Browser 看到；路径不落到共享 home、包目录或 addon 自行推导的目录

#### Scenario: 已注册可写库的子目录只读解析不创建

- **WHEN** addon 配置一个已注册的可写库，`asset_subfolder` 指向该库尚不存在但合法的非空相对子目录，且仅进行只读解析（`ensure=False` 或显示 `resolved_library_path`）
- **THEN** 系统返回 `libraryRoot` 为该注册库根、`libraryDir=join(libraryRoot,subfolder)` 的预览目标且 `source` 按库位置为 `dsh` 或 `user`，不创建该子目录、不调用 `asset_library_add`、不写文件或偏好

#### Scenario: 已注册可写库首次保存创建缺失子目录

- **WHEN** addon 配置一个已注册的可写库且 `asset_subfolder` 是该库下尚不存在但合法的非空相对子目录，用户对该目标执行真实保存（`ensure=True`）
- **THEN** 系统只在该已注册库根下按需创建 `libraryRoot/subfolder`（含其中尚不存在的相对父目录），不创建库根、不调用 `asset_library_add`，随后保存到 `libraryDir`，返回的 `source` 按库位置为 `dsh` 或 `user`

#### Scenario: 已注册库的子目录不可用

- **WHEN** 同名库已注册但其库根只读/不可写，或所需子目录已存在但不可写，或 `ensure=True` 无法创建所需子目录
- **THEN** 只读/不可写返回 `asset_library_readonly`，无法创建返回 `asset_library_unavailable`；均不写资产文件、不注册库、不修改偏好，并清理本次失败创建的空子目录

#### Scenario: 只读库

- **WHEN** addon 配置的目标库是 Essentials 或只读库
- **THEN** 系统返回 `asset_library_readonly`，不尝试写入

### Requirement: 资产查询与只读保证

系统 SHALL 提供 `asset_list` 和 `asset_get`，支持按来源、库、类型、名称/描述和 tags 筛选。查询 MUST 只读：MUST NOT 打开文件替换当前场景，MUST NOT 改变当前选择，MUST NOT 返回原始像素数组，MUST NOT 让 GUI 场景加载或移除外部库的数据块。`asset_list` 的 `limit` 默认 50、范围 1–200，`offset` 默认 0 且不小于 0；非法或越界参数 MUST 返回 `invalid_params`，不静默截断。

#### Scenario: 查询不改变当前场景

- **WHEN** 用户在有未保存修改的 GUI 场景中执行 `asset_list` 或 `asset_get` 查询文件库（或通过已连接会话查询当前文件）
- **THEN** 当前场景的对象、选择状态、已加载库和文件路径保持不变；文件库扫描发生在独立 headless 子进程

#### Scenario: tags 筛选

- **WHEN** 用户执行 `asset_list` 并传入多个 tags
- **THEN** 系统只返回同时具有这些 tags 的资产；tags 只用于筛选/展示，不参与资产身份判断

### Requirement: 文件库查询通过 Gateway 同步 headless 完成

`asset_list` / `asset_get` 对 `dsh` / `user` / `essentials` / `all` 的文件库查询 MUST 由 Gateway 本地 asset 处理器编排，在一个短生命周期 headless Blender 子进程内调用同一资产实现，退出即清理。查询 MUST NOT 要求已连接 GUI 会话，MUST NOT 占用 `blender_run` 的 render/headless 作业队列；凡读取 `user` 注册库或请求 `all`（其结果包含用户库）时，MUST 加载用户 Blender 配置以发现用户 Asset Library，默认 factory 设置 MUST NOT 清空用户库列表。

#### Scenario: 文件库查询不需要 GUI 会话

- **WHEN** 没有连接任何 GUI Blender 时调用 `asset_list(source="dsh")` 或 `source="all"`
- **THEN** Gateway 本地处理器启动同步 headless 子进程并返回列表/空列表与库路径，不返回 session 错误，addon 收不到请求

#### Scenario: 用户注册库被发现

- **WHEN** 用户的 Blender 配置注册了包含资产的 Asset Library，且无 GUI 会话时查询 `source="user"`
- **THEN** headless 子进程加载用户配置并返回该库资产，不因 `--factory-startup` 返回空列表

#### Scenario: all 查询包含已注册用户库

- **WHEN** 用户配置注册了包含唯一资产的 Asset Library，且没有 GUI 会话时查询 `source="all"`
- **THEN** 返回结果包含该用户库的资产（与 DSH、Essentials 合并），不因默认设置看不到用户库

### Requirement: current_file 与 all 的边界

`current_file` MUST 显式选择并只读当前打开的 Blender 文件中的实时数据；它是 session-read 操作，需要合法 GUI 会话但不需要写授权，无会话时 MUST 由 host/Gateway 会话门返回 `session_required`，MUST NOT 偷偷打开文件或返回空列表冒充成功。`dry_run=true` MUST NOT 绕过 `current_file` / `ref.source="current_file"` 的合法 GUI 会话只读门。`all` MUST 只包含 `dsh` / `user` / `essentials`，MUST NOT 自动包含未保存的当前文件。

#### Scenario: 当前文件查询无会话

- **WHEN** 没有可用的 GUI 会话，用户查询 `source="current_file"` 或对 `current_file` 引用调用 `asset_get`
- **THEN** host/Gateway 的会话门返回结构化 `session_required`，不启动 headless 冒充当前文件、不打开文件、不返回空列表

#### Scenario: dry_run 不绕过当前文件会话门

- **WHEN** 没有可用 GUI 会话，调用 `asset_list(source="current_file", dry_run=true)` 或 `asset_get(ref.source="current_file", dry_run=true)`
- **THEN** 仍然在会话门返回 `session_required`，不启动 headless、不返回空列表

### Requirement: 用户库约束、损坏文件与分页

`user` 的 `library` MUST 在 Blender 已注册库中，系统 MUST 拒绝任意路径扫描。`asset_get`／`asset_import` 解析显式文件引用 MUST fail closed：`dsh` 根为空、`user` 注册表为空或路径不在注册库内、`essentials` 根不可用时 MUST NOT 跳过包含检查接受任意绝对路径，非法来源路径返回 `asset_path_invalid`；realpath 检查 MUST 拒绝 `..`／symlink 逃逸且失败时不得调用加载。列表扫描 MUST 跳过非 `.blend`、符号链接、当前打开文件；损坏文件 MUST NOT 使整次列表失败，行内返回 `readable:false` 与原因。结果 MUST 按 `source, library, id_type, name` 稳定排序再按 `offset`／`limit` 分页；缩略图与临时 PNG 约束不变。

#### Scenario: 空根或空注册表也必须拒绝任意路径

- **WHEN** 调用方以 `asset_get` 或 `asset_import` 提交存在的任意绝对 `.blend` 路径：`source="user"` 而 Blender 注册库列表为空，或 `source="dsh"` 而当前 facts 的 `assets_root` 为空，或显式 `source="essentials"` 而捆绑根不可用
- **THEN** 两者均 fail closed 返回 `asset_path_invalid`（保留各自 `stage`），不把空根／空注册表当成通配授权，不调用 `bpy.data.libraries.load`，不返回元数据或图片、不向场景导入任何数据；混合 refs 中首项合法后遇非法路径仍须全有或全无回滚

#### Scenario: 根外路径与符号链接逃逸被拒绝

- **WHEN** `user` 注册库非空但显式路径位于所有注册根之外，或路径字符串看似在已注册根内但其符号链接／`..` realpath 指向根外，调用方要求 `asset_get` 或 `asset_import`
- **THEN** 两者均返回 `asset_path_invalid`，不读取该文件内容或导入，合法注册根内普通路径仍可正常访问

#### Scenario: 损坏文件不拖垮整次列表

- **WHEN** 扫描到一个损坏或不可读的 `.blend`
- **THEN** 该行标记 `readable=false` 和原因，其他资产仍正常返回

#### Scenario: 稳定排序后分页

- **WHEN** 一次查询命中多个库或类型的资产并传入 `offset` / `limit`
- **THEN** 返回顺序按 `source, library, id_type, name` 排序，分页基于排序后的完整结果而非单个文件内顺序

### Requirement: 资产缩略图

保存资产时系统 SHALL 尽力生成 128×128 预览并随 `.blend` 持久化；不可用时 MUST 明确告知，MUST NOT 用占位图伪装。

`asset_list` 行内 `thumbnail` MUST 是字符串三态 `embedded` / `missing` / `unreadable`；`asset_save` 与 `asset_get` 回执的 `thumbnail` MUST 是对象 `{available:boolean, ms?:number, reason?:string}`，不可用时 `available:false` 并带原因。`asset_list` MUST NOT 返回像素；`asset_get` 最多返回一个临时 PNG 路径 `images:[path]`。

Host plan 回执 MUST 默认给 `asset_get` 最多附 1 张图；只要回执带临时 PNG 路径，无论附图成功、失败、无需附或调用方显式 `attach_images=false`，MUST 在尝试后 best-effort 清理；删除失败不把成功变失败。

#### Scenario: 对象资产缩略图持久化

- **WHEN** 用户保存对象资产，随后重新查询
- **THEN** 保存回执的 `thumbnail.available` 为 true 且带实际 `ms`；重新查询时 `asset_list` 该行 `thumbnail` 为 `embedded`，`asset_get` 返回 `thumbnail.available:true` 与 128×128 预览

#### Scenario: 空集合没有缩略图

- **WHEN** 用户保存没有可见内容的空集合
- **THEN** 保存回执的 `thumbnail` 为 `{available:false, reason:"empty_collection"}`，`asset_list` 该行 `thumbnail` 为 `missing`，`asset_get` 不返回图片，不生成占位图

#### Scenario: 详情只附图一张

- **WHEN** 用户执行 `asset_get` 且回执带有效临时 PNG
- **THEN** host 最多附 1 张图片，并在附图尝试后清理临时文件，不把像素数组放进 JSON

#### Scenario: 关闭自动附图仍清理临时 PNG

- **WHEN** `asset_get` 回执带有效临时 PNG，但调用方显式传 `attach_images=false`
- **THEN** host 不附图片、也不把成功回执改成失败，但仍在收尾时 best-effort 删除该临时 PNG；文件已不存在时不报错

### Requirement: 资产导入

系统 SHALL 默认 append 导入外部文件资产，允许 `link=true`；返回实际创建的数据块名。名称冲突 MUST 返回源名到实际名映射；集合 MUST 连同子对象导入；失败 MUST 回滚新建数据块（含新建 Library）。

`asset_import` MUST 接受 1–20 个本地 `AssetRef`；多资产 MUST 全有或全无：任一失败回滚全部并返回 `asset_import_failed`。本地 ref/文件不存在 MUST 返回 `asset_not_found`，不访问网络。内置 Essentials 的本地 `.blend` MUST 按本地文件路径解析并导入，不得仅因 `library:null`/`full_path` 为空误报 `asset_not_found` 或 `asset_not_local`；确实不存在返回 `asset_not_found`，歧义返回 `invalid_params`。`asset_import` MUST NOT 接收在线项；`asset_not_local` 只由 addon 发送边界在 POST 前返回。

#### Scenario: 对象名称冲突

- **WHEN** 导入名为 `Chair` 的对象资产，当前场景已有同名对象
- **THEN** 系统创建带 Blender 后缀的实际对象，并返回 `Chair` 到实际名称的映射

#### Scenario: 导入集合资产

- **WHEN** 导入包含子对象的集合资产
- **THEN** 系统导入集合及子对象，并返回全部实际名称

#### Scenario: 内置 Essentials 资产可导入

- **WHEN** 在 Blender 4.2.23 中导入一个内置 Essentials 的本地资产（例如 Geometry Nodes 的 `Smooth by Angle`）
- **THEN** 系统以默认 append 成功导入并返回实际创建的名称，不返回 `asset_not_local`，不访问网络

#### Scenario: Essentials 本地资产确实缺失

- **WHEN** Essentials 引用的 `library` 为 `null` 或空，且捆绑根中不存在该 `id_type + name`
- **THEN** 系统返回 `asset_not_found`，不返回 `asset_not_local`，不访问网络，不创建数据块

#### Scenario: Essentials 同名资产解析歧义

- **WHEN** Essentials 引用的 `library` 为 `null`，多个捆绑 `.blend` 中存在多个相同 `id_type + name` 的候选资产
- **THEN** 系统返回 `invalid_params`，不任意挑选、不 append、不留下部分导入

#### Scenario: 本地资产文件缺失

- **WHEN** 用户导入 `source="user"` 的 `AssetRef`，其已登记本地库中的目标文件已被外部删除
- **THEN** 系统返回 `asset_not_found`，不返回 `asset_not_local`，不访问网络，也不留下部分导入

#### Scenario: 导入失败不产生部分场景

- **WHEN** 资产文件损坏、版本不兼容或导入过程中出错；或一批混合 refs／单次 `link=true` 导入已经创建新的 linked IDs 与 Library 后才失败
- **THEN** 系统返回结构化错误，删除本次新建的全部 IDs（objects、meshes 等）及本次新加入 `bpy.data.libraries` 的 Library 条目；即使移除新 IDs 后 Blender 仍保留该库，MUST 显式清理它。回滚后 `bpy.data.libraries` 只含调用前已有条目，当前场景不残留部分资产或本次导入的孤儿 Library

#### Scenario: link=true 导入成功保留其新建 Library

- **WHEN** 导入一个可读本地资产且调用方请求 `link=true`，加载成功
- **THEN** 回执 `ok:true` 且条目 `linked:true`，新建的 linked IDs 与其 Library 保留，`bpy.data.libraries` 含本次新增库且原有库未被移除；回滚清理不得误作用于成功导入或追加模式

#### Scenario: 当前文件资产直接使用

- **WHEN** 用户导入 `source="current_file"` 的资产
- **THEN** 系统返回 `ok:true`、`status:"asset_already_in_scene"` 和现有 ID 名，不创建 `.001` 副本

### Requirement: 跨 Blender 版本兼容

系统 SHALL 从真实 `.blend` 文件头记录 `sourceVersion`，同时兼容旧 12 字节格式与 Blender 5.2.4 的 17 字节新格式并拒绝非法头。兼容性 MUST 由实际 `bpy.data.libraries.load` 结果决定，MUST NOT 仅凭版本号预判；实际失败且数值来源版本更高时，`asset_list`／`asset_get`／`asset_import` MUST 统一返回结构化 `asset_version_unsupported`，含路径、来源版本、当前版本与可执行提示，不暴露底层“not a blend file”。v1 不自动降级或重存，其他错误语义不变。

#### Scenario: 旧版 Blender 实际读取新版资产失败

- **WHEN** Blender 4.2.23 对由 Blender 5.2.4 写出的真实资产（17 字节新头）分别调用文件库 `asset_list`、`asset_get` 与 `asset_import`，实际加载抛泛化 `OSError: ... Failed to read blend file ..., not a blend file`
- **THEN** `asset_list` 仍返回 `ok:true` 但该文件为 `readable:false`、`reason:"asset_version_unsupported"`，含绝对 `path`、`sourceVersion:"5.2"`、`currentVersion:"4.2"`、`hint`，不拖垮其他行；`asset_get` 返回 top-level `ok:false,error:"asset_version_unsupported",stage:"get",path,sourceVersion,currentVersion,hint`，不产生图片或成功元数据；`asset_import` 返回同名 top-level 字段并保留其 `stage`，不导入任何数据块也不保留部分场景。三者 `hint` 可执行（如用较新 Blender 打开或重存），不回显底层 `not a blend file` 或原始 OSError，不返回成功

#### Scenario: 兼容版本读取并保留更高来源版本

- **WHEN** 读取方 Blender 实际成功读取合法资产，如 Blender 4.2.23 读 4.5.16 文件或 Blender 4.5.16 读 5.2.4 文件
- **THEN** 系统实际尝试加载而不预先拒绝，正常返回元数据并可导入，`sourceVersion` 保留真实文件头来源（如 `"4.5"`／`"5.2"`）；来源版本较高本身不构成失败

#### Scenario: 新版 Blender 的 17 字节文件头

- **WHEN** 保存或查询 Blender 5.2.4 写出的文件，其前 17 字节为 `BLENDER17-01v0502`，读取器也需处理旧 12 字节 `BLENDER-v<3 digits>`（如 `BLENDER-v402`→`"4.2"`、`BLENDER-v405`→`"4.5"`，既有 `BLENDER-v502`／`BLENDER-v313` 合成兼容输入继续接受）
- **THEN** 解析器从真实头而非文件名取得版本，把新版四位数按前两位 major、后两位 minor 归一化为无多余前导零的 `major.minor`（0502→`"5.2"`），并实际读取至少 17 字节；保存／列表／详情保留该来源。截断的新格式（如只有 12 字节前缀 `BLENDER17-01`）、少／多一字节、错误长度或格式标记、非 ASCII 数字字段、旧格式尾部多余字节、错误魔数 MUST 为 `asset_invalid_file`，不得仅凭 `BLENDER` 前缀接受

#### Scenario: 同版本或较旧来源的一般损坏不冒充版本不兼容

- **WHEN** 文件头合法但来源版本不高于当前版本，实际加载只抛泛化 `not a blend file` 或结构损坏
- **THEN** 系统返回 `asset_invalid_file`，不返回 `asset_version_unsupported`、不伪造版本失败字段、不泄露原始异常。比较 MUST 用数值 major/minor（例如当前 5.10 高于来源 5.2，不得按字符串字典序误判）；仅当异常本身明确报告版本不兼容（如 `newer version`／`version mismatch`）时，可在规范化版本不能区分（如同 major.minor 的 patch 差异）的情况下归类版本不兼容

### Requirement: Asset Browser 侧边栏

系统 SHALL 在 Blender Asset Browser 的 `DSH Assets` 侧栏读取当前选中的资产（不按来源过滤），显示选中的 1–20 个资产并提供发送操作；无选中时 MUST 显示空态并禁用发送，MUST NOT 抛异常；超过 20 个时 MUST 禁用发送并提示最多 20 个，MUST NOT 静默丢弃。侧栏 MUST 只读，MUST NOT 写场景、改变选择、生成缩略图或解析版本。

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

保存/导入 MUST 走 `blender_op` 的 `asset` family。Asset Browser 的资产发送操作 MUST 复用 addon 现有向 host `/host/selection` 发送选择载荷的通路，MUST NOT 新增 addon wire command，MUST NOT 新增 HTTP route，MUST NOT 在面板或 addon 复制资产保存/导入逻辑。发送前 MUST 拒绝在线、未下载或确无本地副本的选中项：`build_asset_payload`/`send_asset_to_dsh` 返回结构化 `asset_not_local`，MUST NOT POST、MUST NOT 发送部分载荷或把它改写为本地来源。

#### Scenario: 发送资产到 DSH 草稿

- **WHEN** 用户点击发送
- **THEN** 系统通过现有 `/host/selection` 发送 `kind="asset"` 与 1–20 个 `AssetRef`，DSH 草稿出现对应引用，不新增 HTTP route

#### Scenario: 在线或未下载资产在发送前被拒绝

- **WHEN** 选中项包含一个在线、未下载或确无本地副本的 AssetRepresentation
- **THEN** addon 在发起 POST 前返回 `{ok:false,error:"asset_not_local",stage:"selection",hint}`，不发送部分载荷、不写入选择存储；包含其他本地资产的同一批也不会被部分发送

### Requirement: 选择载荷 kind=asset 的结构

系统 SHALL 扩展现有 `/host/selection` 支持 `kind="asset"`：`selection.assets` 含 1–20 个 `AssetRef` 与可选 `tags` 展示信息；MUST NOT 包含 `sourceVersion`、`thumbnail`、原始像素或与资产无关的字段。asset 选择 MUST 保留通用 envelope（`v`/`source`/`sent_at`/`scene`/`activity`）与 `kind="asset"`、`count=assets.length`、`names` 与 `assets`。

#### Scenario: 合法多选

- **WHEN** 用户发送 2 个资产
- **THEN** 选择载荷 `kind="asset"`，`count=2`，`names` 对应两个资产，草稿文本包含其来源和导入提示，Web 与 TUI 文本一致

### Requirement: asset 载荷严格拒绝且不影响旧类型

asset 载荷的非法 `source` / `id_type` / `library` / `name` 长度、空数组或超过 20 个 MUST 整条拒绝并返回 HTTP 400，MUST NOT 猜测、截断或部分接收；既有 `objects` / `collection` 的消毒与接收语义不得回归。TUI 与 Web MUST 显示由同一共享实现生成的资产草稿文本，包含来源与导入提示，不得在两个 surface 各写不同文案；TUI chip title MUST 显示资产数量与名称；该 chip 是 TUI 表示，不等同于 Web/desktop 草稿。DSH 公开的 InputActions.insertText 只插入纯文本、不创建原生 reference chip，Web/desktop MUST 向真实输入框呈现共享草稿文本，不得以伪造 chip 替代。

#### Scenario: 超限或非法载荷

- **WHEN** 客户端发送 21 个资产、空数组、未知 source 或非法 id_type
- **THEN** host 返回 HTTP 400 与结构化错误，不写入选择存储，旧的 objects/collection 选择仍可正常存储

### Requirement: 操作目录与声明源

系统 SHALL 在 `blender_op` 的 `asset` family 暴露 `asset_save`、`asset_list`、`asset_get`、`asset_import`、`asset_selftest`、`asset_help` 六个操作，不新增模型工具。操作与 family 的存在性 MUST 来自生成的 catalog 投影；资产读写与会话策略 MUST 来自生成的 op-policy 投影；`asset_help` MUST 可在本地返回六项操作的帮助且清单与生成投影一致，不依赖 GUI 会话。

资产参数契约（名称、范围与错误码）以 `workflow.asset` 实现为单一真源；Gateway 本地 handler 只做调用 headless 所需的 shape 检查并与其对齐，不要求为每个参数生成 catalog schema。系统 MUST NOT 为解决资产策略迁移全部 catalog op 元数据或新增 host-local 家族，既有 host-local 分类仍只包含 `vision_*`。

#### Scenario: 六个资产操作可被发现

- **WHEN** 调用 `asset_help` 或查询生成的 catalog 投影
- **THEN** 可发现 `asset_save`、`asset_list`、`asset_get`、`asset_import`、`asset_selftest`、`asset_help` 六个操作，family 为 `asset`，`asset_help` 清单与生成投影一致且没有未投影操作，不新增模型工具

#### Scenario: 未知资产操作

- **WHEN** 用户调用不存在的资产操作名
- **THEN** 系统返回结构化未知操作错误，并在可用时给出最接近的操作名

### Requirement: asset_selftest 的隔离验证

`asset_selftest` SHALL 只在一个隔离的临时目录中验证保存 → 查询 → 导入的闭环，不写入真实资产库、不修改用户场景数据、不改变当前文件；完成后 MUST 清理自己创建的临时文件，并返回结构化摘要（`ok`、已检查步骤与结果，或失败时的 `error` / `stage` / `hint`）。任一检查失败 MUST 返回 `ok:false`，MUST NOT 以成功掩盖失败。`asset_selftest` MUST 在全新运行时的首次公开调用即可执行，不依赖调用方预先导入任何内部子模块；此前是否使用过其他公开 asset op、采用何种导入顺序 MUST NOT 改变自检结果，接线或绑定错误 MUST NOT 以裸 `AttributeError` 等未处理异常逃逸。

#### Scenario: 自检不污染真实场景与库

- **WHEN** 当前 GUI 场景已有未保存修改，且真实资产库存在用户文件时调用 `asset_selftest`
- **THEN** 检查仅在临时目录完成保存、查询、导入闭环，场景对象、选择与真实库文件保持不变，返回结构化通过摘要，临时产物被清理

#### Scenario: 自检失败可定位且不冒充成功

- **WHEN** 自检中的保存或导入步骤失败（例如临时目录不可写或注入导入错误）
- **THEN** 返回 `ok:false` 与 `error` / `stage` / `hint`，真实场景与真实库仍未被修改，临时产物被清理

#### Scenario: 全新运行时首次调用自检

- **WHEN** 新启动的运行时仅加载公开 `workflow.asset` 入口（`K.api("workflow.asset")`），此前没有导入 `save` 等内部子模块，用户第一次调用 `asset_selftest`
- **THEN** 公开入口实际执行隔离的保存 → 查询 → 导入闭环并返回 `ok:true` 的结构化步骤摘要，自建临时产物被清理；不得因同名公开函数遮蔽实现模块而抛出裸 `AttributeError`

### Requirement: asset 的会话门与写门

`asset_list` / `asset_get` / `asset_help` MUST 在生成的 op-policy 中列为只读且 session-free；其余来源的 `asset_list` / `asset_get` 与 `asset_help` 不要求 GUI 会话，由 Gateway 本地 asset 处理器响应。`asset_list` 的 `source="current_file"` 或 `asset_get` 的 `ref.source="current_file"` MUST 按请求参数判为 session-read（要求合法 GUI 会话、不需写授权），`dry_run=true` MUST NOT 绕过该门；`asset_save` / `asset_import` / `asset_selftest` MUST 仍是有写作用域、需 GUI 会话的写操作。Host 与 Gateway MUST 消费同一生成判定并接受请求参数，MUST NOT 各自硬编码 asset 清单。

#### Scenario: 只读文件查询不要求会话

- **WHEN** 别处持有写租约且没有 ready GUI 会话，用户调用 `asset_list(source="dsh")` 或 `asset_help`
- **THEN** 查询不被租约拒绝，由 Gateway 本地 asset 处理器响应，不需要 ready GUI 会话

#### Scenario: 当前文件查询需要会话只读门

- **WHEN** 用户调用 `asset_list(source="current_file")` 或 `asset_get(ref={source:"current_file",...})`
- **THEN** 无合法 GUI 会话时在会话门返回 `session_required`；有合法会话时无需写 grant 即可经 GUI 路由只读当前场景中的资产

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

### Requirement: 原生压缩 .blend 资产按 Blender 实际可读性处理

由受支持的 Blender 写出的合法压缩 `.blend`（例如 Zstandard frame 魔数 `28 b5 2f fd`，且 Blender `libraries.load(..., assets_only=True)` 可列出资产）MUST NOT 仅因原始文件头不是明文 `BLENDER` 而被分类为 `asset_invalid_file`。文件库扫描、list/get/同版本 import MUST 能识别并正常读取；版本相关失败在真正读取失败后归类，真正损坏或无法解析的文件仍返回可定位的领域错误，不伪造成功。

#### Scenario: 压缩的原生 Essentials 可列出并获取

- **GIVEN** 当前运行的 headless Blender 的 Essentials 根包含原生 Zstandard 压缩的 brush 库，`bpy.data.libraries.load(..., assets_only=True)` 能列出其中资产
- **WHEN** 经真实 host-local `asset_list(source="essentials")` 与对其中一个 `BRUSH` 的 `asset_get` 查询
- **THEN** 该合法库不被标为 `asset_invalid_file`，列表能反映可读资产，get 成功或只返回真实版本兼容性领域错误

### Requirement: 托管资产库自动注册幂等

托管库注册 MUST 幂等。已有可写注册项的规范化根等于当前 host 下发的托管资产根时，addon MUST 复用实际条目且 MUST NOT 再调用 `asset_library_add`。Blender 按目录 basename 命名新条目时，显示名不同 MUST NOT 触发重复注册；首次真实保存只注册一次，后续保存、重开或重启 MUST 保持该库根仅一个注册项。

#### Scenario: 已注册托管根但显示名不同

- **GIVEN** Blender 已注册可写的托管根 `assets`，其规范化路径等于当前 `assets_root`，而 addon 偏好名为 `DSH Assets`
- **WHEN** 真实保存以 `ensure=True` 解析目标并执行 `asset_save`
- **THEN** 复用现有托管根，不调用 `asset_library_add`，Blender 的资产库列表不新增 `assets.001` 等重复条目

#### Scenario: 首次注册后的连续保存与重启

- **WHEN** 默认托管根尚未注册，真实保存首次创建该注册项，随后再次保存，并在退出重启后继续保存
- **THEN** 首次只注册一次；后续通过实际注册根识别并复用，进程内和重启后均不新增同根重复项

