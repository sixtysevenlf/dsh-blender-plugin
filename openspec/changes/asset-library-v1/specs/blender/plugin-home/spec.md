# Spec Delta

## ADDED Requirements

### Requirement: DSH 资产库根从当前 profile 的私有 home 派生

DSH 托管资产库根 SHALL 是当前插件私有 home 下的 `assets` 子目录，由 `runtime/home.ts` 的同一解析器派生（显式 `DSH_BLENDER_HOME` → host 注入的 `DSH_BLENDER_PROFILE_HOME` → 当前 profile 的 `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>` → legacy），再经 `RuntimePaths.toBlenderPath` 映射为 Blender 可见绝对路径。Host MUST 通过现有 `handshake_ok.settings` 的 `assets.root` 交给 addon、通过 headless 环境 `DSH_ASSET_ROOT` 交给查询，两者进入同一个 Python `SessionFacts` 读口；addon 与 `workflow.asset` MUST NOT 自行读取 home 变量或重写解析。

#### Scenario: 显式 home 决定资产库位置

- **WHEN** host 设置 `DSH_BLENDER_HOME=D:/data/dsh-blender` 并启动 Gateway
- **THEN** 下发给 addon 的 `settings.assets.root` 指向 `D:/data/dsh-blender/assets`（按其 Blender 边路径形态），headless 查询收到同一个根；`doctor` 报告的 home 来源仍为 `env`

#### Scenario: Profile 私有 home 不被共享根移动

- **WHEN** host 为 profile `web` 注入 profile 私有 home，并把 `DSH_BLENDER_SHARED_HOME` 指向另一路径
- **THEN** `assets.root` 位于该 profile 私有 home 的 `assets/` 下，不落到共享 home、包目录或 OS home；共享根覆盖只影响共享 runtime/vision root

### Requirement: 资产库根不新增配置来源且懒创建

系统 MUST NOT 新增 host `assetLibraryDir`、`DSH_BLENDER_ASSET_LIBRARY` 或等价配置键作为第二真源；`DSH_BLENDER_SHARED_HOME` 只影响共享 runtime/vision root，不得移动资产库根。`assets/` MUST NOT 加入启动时 `HOME_LAYOUT_DIRS` 预创建列表：查询不存在的库 MUST 返回空列表与库路径而不创建，首次保存时才由 addon 懒创建；不可写时保存 MUST 返回 `asset_library_unavailable`。

#### Scenario: 查询不创建目录

- **WHEN** 全新 profile 的 `assets/` 尚不存在时调用 `asset_list(source="dsh")`
- **THEN** 返回空列表与库路径，目录仍不存在，启动布局目录列表不变

#### Scenario: 只读或不可写时不假装可用

- **WHEN** 解析出的 `assets` 目录无法创建或不可写
- **THEN** 保存返回结构化 `asset_library_unavailable`（含路径、原因与修复提示），不把数据写到包目录、系统临时区或共享根；只读列表仍可工作
