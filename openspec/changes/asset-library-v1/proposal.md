# Proposal

## Why

Blender 的 Asset Browser 能浏览、拖入资产，但当前插件没有一条稳定链路把资产保存成可复用文件，也没有让模型在 `blender_op` 里查询、导入这些资产。用户与 agent 只能重复建模或手工找文件。

这个 change 停放在 `openspec/future/asset-library-v1` 时是 2026-11-15 按 alpha 1 的 `runtime/py` + `dsh_*_api` + `ensure*` 写的；该 surface 已被替换。2026-12-26 激活时按当前 3.1.0-alpha.2 代码重新核对：跨进程事实在 `contracts/source/*.json`，由 `scripts/gen.mjs` 统一投影；Python 公共模块在 `blender/python/dsh_blender_runtime/<domain>/`，由 `K.api("<domain>.<module>")["dispatch"](op, json)` 调用；op 策略唯一源是 `contracts/source/op-policy.json`；插件私有 home 由 `runtime/home.ts` 按 profile 解析；host→addon 的运行时设置走 `handshake_ok.settings`；需要退出 GUI 进程的短查询可以复用 `runtime/execution/headless` 的同步 `headless()`。本提案据此重写，不保留已经不存在或已被其他机制替代的接线要求。

原计划记录的本机实测事实（Blender 4.2.23 LTS / 4.5.16 LTS / 5.2.4 LTS）仍作为设计输入：`ID.asset_data` / `asset_generate_preview()` 可用且预览随 `.blend` 持久化；`bpy.data.libraries.load(assets_only=True, link=True)` 可读取资产元数据与 128×128 预览；Asset Browser 的 `FILE_BROWSER` + `TOOL_PROPS` 面板能通过 `context.selected_assets` 拿到真实选中资产；旧计划曾记录三个版本 `AssetRepresentation.id_type` 为 39 种，实施后由 Blender 4.2.23 真实 `asset_mark()` 探针校正为 **36 种可资产化**（`KEY`／`LIBRARY`／`WINDOWMANAGER` 不可资产化，task 6.1a）；保存到当前打开文件会崩溃（4.2 实测 `EXCEPTION_ACCESS_VIOLATION`）；4.2 不能读 5.2 文件、4.5 可以。当前仓库的自动化真实 Blender E2E 只钉住 4.2.23（`tests/README.md:62`），其余版本仍按需用 `DSH_BLENDER_EXE` 指定并记录结果，不写成 CI 保证。

v1 还要解决一个边界：Asset Browser 里不只有 DSH 本地库，还有用户注册的 Blender Asset Library、内置 Essentials 和当前文件资产。用户要求所见即所得：面板里看得到的本地资产，选中后都要能查询或导入，不能只认 DSH 本地目录。

## What Changes

- 在 `blender_op` 的 catalog 新增 `asset` family（不新增模型工具）：`asset_save`、`asset_list`、`asset_get`、`asset_import`、`asset_selftest`、`asset_help`。family 声明加在 `contracts/source/catalog.json`，由 `scripts/gen.mjs` 生成 catalog 与工具 schema；GUI 路由加在 `contracts/source/dispatch.json`，指向 Python 公共模块 `workflow.asset`。
- 统一 **`AssetRef`**：`{source, library, id_type, name}`。`source` 为 `dsh` / `user` / `essentials` / `current_file`；`library` 是 `.blend` 的绝对路径（`essentials` 或未保存的当前文件可为空）。同一个 `.blend` 里的多个资产各占一行，不再用文件路径当唯一键。
- 支持 Blender 4.2.23 实测可资产化的 **36 种 ID 类型**：`asset_save` 以 `id_type + name` 泛化，保留 object/material/collection 便捷参数；`asset_import` 按 `AssetRef` 解析；不可资产化或不可导入的类型返回 `unsupported_asset_type`，在线/未下载资产返回 `asset_not_local`。
- 新增 **Asset Browser 侧边栏**：在现有 addon 的 `blender/addon/dsh_blender_bridge/ui/panels/asset_browser.py` 注册 `FILE_BROWSER` + `TOOL_PROPS` 的 `DSH Assets` 面板，显示 `context.selected_assets`（1–20 个），通过现有 `commands/selection.py` 的 POST `/host/selection` 把资产引用发到 DSH 草稿；超过 20 个禁用发送并提示，不静默丢弃。保存与导入仍只由 `blender_op` 完成。
- 扩展现有 `/host/selection`，允许 `selection.kind="asset"`：只带 `AssetRef[]` 与可选 `tags` 展示信息，不带 `sourceVersion` / `thumbnail` / 原始像素；非法 asset 载荷整条拒绝。不新增 HTTP route、不新增模型工具、不新增 addon wire command（`protocol/commands.py` 仍为 25 registered / 26 wire）。
- 保存位置继续只有一个真源，但修正了旧计划的路径来源：当前代码没有 `assetLibraryDir` 配置，也没有 `plugin-home` 能力；插件私有 home 只由 `runtime/home.ts` 解析（显式 `DSH_BLENDER_HOME` → host 注入的 `DSH_BLENDER_PROFILE_HOME` → `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>` → legacy）。Host 把 `<private home>/assets` 映射为 Blender 可见路径，随现有 `settings` 通道的 `assets.root` 下发，并写入 Python `SessionFacts`；headless 查询用 `DSH_ASSET_ROOT` 传入同一个值。Addon 偏好只保留 `asset_library_name` / `asset_subfolder` 与只读解析结果，不再自行推导 home。v1 不新增 host 配置键。
- 缩略图：保存时 best-effort 生成并持久化 128×128 预览；列表只返回 `embedded` / `missing` / `unreadable`；`asset_get` 最多一段临时 PNG，host 在 `src/tools/op/plan-response.ts` 里把 `asset_get` 纳入默认附图、上限 1 张，并在附图尝试后 best-effort 清理临时文件。
- 版本：资产记录来源 Blender 版本；只有实际读取失败才返回结构化 `asset_version_unsupported`，不按版本号预判，不把底层“不是 blend 文件”直接暴露。
- **会话策略按现有 op-policy 机制扩展，不迁移 240 个 op**：`asset_list` / `asset_get` / `asset_help` 加入 `contracts/source/op-policy.json` 的只读和 session-free 清单；`asset_list(source="current_file")` 与 `asset_get(ref.source="current_file")` 由同一份 source 中新增的按参数规则判为 session-read（需要合法 GUI 会话、不需要写授权），其余文件库查询在 Gateway 内用同步 headless 子进程执行。`PLAN_HOST_LOCAL_OPS` 仍只含 `vision_*`。不引入对全部 op 的 `PlanOpMeta` 迁移，也不新增 `ensureAsset` / facade 导出。
- 文件库查询在 Gateway 的 `runtime/core/plan/asset/` 本地编排：通过 `assemble.ts` 注入的窄端口调用现有 `createHeadlessRun().headless()`，脚本里仍用 `K.api("workflow.asset")["dispatch"]` 跑同一份 Python 实现；不新起进程管理、不读 GUI 场景、不占 render 作业队列。当前文件查询与保存/导入在 GUI addon 内执行同一 Python 模块。

## Capabilities

### New Capabilities

- `blender/asset-library`: 本地资产库的保存、查询、导入、缩略图、版本兼容、Asset Browser 侧边栏发送，以及跨库 `AssetRef` 的所见即所得行为。

### Modified Capabilities

- `blender/plugin-home`: 增加“DSH 托管资产库根从当前 profile 私有 home 派生”的要求；不改变既有 home 解析优先级、布局目录与创建时机。
- `plan-op-dispatch`: 增加 asset 文件查询的 session-free 规则与 `current_file` 的按参数会话只读门；既有只读 / host-local / session-read / session-free 判定模型的语义不变。

## Impact

- **Extension**：改动集中在 `blender/addon/dsh_blender_bridge/`。新增 `ui/panels/asset_browser.py`、一个 Blender operator、`commands/selection.py` 的 asset payload builder / sender、`ui/preferences.py` 的资产库偏好，以及 `registration.py` 的注册。`blender_manifest.toml` 与 `contracts/source/protocol.json` 的 addon 版本升到 **2.2.0**（`minimumVersion` 同步 2.2.0），协议保持 **13**，命令数仍 **25 registered / 26 wire**；重新生成 `blender/addon/dsh_blender_bridge.zip`。
- **Contracts / generators**：`contracts/source/catalog.json` 增加 `asset` family（`opOrder` 六项，`help` 声明为 `hostOps` 由 Gateway 本地应答）；`contracts/source/dispatch.json` 增加一条 `asset_` GUI 路由；`contracts/source/python.json` 增加 `workflow.asset`（targetDomain `workflow`、package 形态、无旧地址），`scripts/gen/python-registry.mjs` 的模块数与 compat 校验同步；`contracts/source/op-policy.json` 增加 asset 清单与按参数规则；`contracts/source/protocol.json` 的 settings schema 增加 `assets.root`，并更新 addon 版本。`node scripts/gen.mjs` 生成 catalog / routes / tool-surface / op-policy / protocol / registry / counts / docs 标记，不手改生成物。
- **Python**：在现有 `workflow` 域新增 `blender/python/dsh_blender_runtime/workflow/asset/` package（约 1 个新公共模块），不新开第八个 domain；业务全部在包内（ref / naming / save / scan / import / selftest），由 `__init__.py` 的 `API = api({...})` 暴露。`kernel/facts.py` 的 `SessionFacts` 增加资产根字段；`session/settings.py` 接收并校验 `assets.root`。
- **Host / Gateway**：`runtime/transport/settings.ts buildSettings` 下发映射后的 `assets.root`；`runtime/home.ts` 不改解析优先级与 `HOME_LAYOUT_DIRS`；新增 Gateway 本地 asset 处理器与 `plan-dispatch.ts` / `assemble.ts` 的窄端口接线；`runtime/selectionstore.ts` 支持 `kind=asset` 的严格校验；共享草稿文本 `src/surfaces/core/selection.ts` 与 TUI chip title 增加 asset 分支，Web 继续走共享实现；`src/tools/op/plan-response.ts` 增加 `asset_get` 的 1 张附图与清理。不新增 HTTP route（仍 29 contract paths / 23 routeDefs），不改 `runtime/engine.ts` 的 facade 清单。
- **计数**：6 工具不变；families **36 → 37**；catalog op 条目 **240 → 246**（唯一公开 plan op 名 **239 → 245**，仍只有 `contract` 与 `montage` 的裸 `help` 一处重复）；`dispatch.json` GUI 路由 **42 → 43**；HTTP contract paths 29、routeDefs 23 不变；commands 25 / wire 26 / protocol 13 不变；addonVersion 2.1.1 → 2.2.0。`contracts/derived/counts.json`、`tests/fixtures/public-contract.json`、`tests/fixtures/capability.lock.json`、`tests/fixtures/docs-generated.golden.json`、`scripts/check-parity.mjs` 与硬编码计数的测试/文案同步更新。
- **依赖**：不再依赖 `blender-vision-opencv` 的 `plugin-home`（该能力/`ensure*` 不存在）；使用已经落地的 `runtime/home.ts`、`runtime/transport/settings.ts`、`kernel.facts` 与 `runtime/execution/headless`。
- **兼容性**：保留原计划的版本策略。当前真实 Blender E2E 基线是 4.2.23；4.5 / 5.2 的跨版本结果是本地/按需矩阵，不是 CI 承诺。
- **测试 / 文档**：新增 Python asset 纯逻辑单测、addon 单测、Gateway/selection/settings 单测与集成、真实 Blender headless E2E（保存-查询-导入闭环、跨库、当前文件、缩略图）与 GUI 面板验收；更新 `docs/architecture.md`、`docs/配置参考.md`、`docs/操作教程.md`、中英 README、`CHANGELOG.md`、`tests/BEHAVIOR_MATRIX.md` / `.json`。
- **非目标（v1 不做）**：远端 / 同步 / 团队共享资产库、覆盖已有资产、资产删除 / 重命名、版本历史、批量迁移整库、5.3 专项适配、超大库性能基准、把 Asset Browser 全部功能搬进 DSH、默认复制当前文件资产、把在线资产当本地资产、把 `SelectionEvent` 抽象提前到本 change、为资产查询另起长期常驻索引进程或占用 render 作业队列。
