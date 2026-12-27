# Design

## Context

### 当前代码基线（2026-12-26 核查）

- 插件 `3.1.0-alpha.2`、addon `2.1.1` / protocol `13`。`contracts/derived/counts.json` 记录：6 tools、36 families、240 catalog ops、29 contract paths、23 routeDefs、25 registered commands、26 wire commands。
- 跨进程 / 跨语言事实只住在 `contracts/source/`：`catalog.json`（family/op 声明）、`dispatch.json`（GUI addon 路由）、`python.json`（Python 公共模块 / domain / package 声明）、`op-policy.json`（只读 / host-local / session-read / session-free / 路由策略）、`protocol.json`（addon 版本、握手与 settings schema）、`routes.json`、`tools.json` 等。`scripts/gen.mjs` 是唯一生成入口，把投影写到消费者旁边；生成物带 `AUTO-GENERATED` 头，不手改。
- 旧计划里的 `runtime/catalog/data.ts`、`config/contracts.json`、`config/routing.json`、`runtime/py/`、`dsh_*_api`、`ensure*` 接线已不在当前代码中；`kernel.kit` 内部仍有 `register` 工厂，但公共模块约定是尾部 literal `API = api({...})`，不再要求 `_KIT.register(name, version, ops)` 暴露 `K.dsh_<name>_api`。实际 catalog 是 `runtime/catalog/data.generated.ts`；路由是 `runtime/core/dispatcher/routes.generated.ts`；Python 是 `blender/python/dsh_blender_runtime/<domain>/<module>.py` 或 `<domain>/<module>/__init__.py`，调用方 `K.api("<domain>.<module>")["dispatch"](op, json)`。
- Python 声明 `contracts/source/python.json` 当前 43 个模块、7 个 domain（kernel、workflow、geometry、assembly、render、export、animation）。`scripts/gen/python-registry.mjs` 硬编码 43 个模块并与 `compat.moduleMap` 对拍，生成 `blender/python/dsh_blender_runtime/generated/registry.py`、`shared/protocol/addresses.generated.ts`、`contracts/derived/addresses.json`。`pyproject.toml` 的 import-linter 用 exhaustive layers 约束 `animation|assembly|export|geometry|render → workflow → kernel`。
- op 策略已有唯一源 `contracts/source/op-policy.json`：`readOnlyOps` 98 项、`hostLocalOps` 9 项（只有 `vision_*`）、`sessionReadOps`（`animation_report` / `animation_help`）、`sessionFreeOps` 16 项。生成器在 `shared/protocol/op-policy.generated.ts` 输出 `planGateMode(op, dryRun)` 与 `isSessionFreePlanOp(op)`，被 `runtime/http/middleware.ts`、`src/tools/op/execute.ts`、`plan.ts`、`read-only.ts`、`session-read.ts` 消费。注意：`readOnlyOps` 只表示“不拿写授权”，不等于免会话；`sessionFreeOps` 才是跳过 `/plan` 会话门的显式清单。`tests/fixtures/plan_readonly.baseline.json` 冻结只读清单。
- addon 单元在 `blender/addon/dsh_blender_bridge/`：`ui/panels/`（`index.py` 的 3D N 面板、`api.py`、`env.py`、`model.py`）、`ui/operators.py`、`ui/preferences.py`、`registration.py`（`_register_classes` 手工注册面板与 operator）、`commands/selection.py`（`build_selection_payload` / `build_collection_payload` / `_post_selection_payload`，直接 `requests.post(gateway_http_url() + "/host/selection")`）、`selection/payload.py`。`protocol/commands.py` 是 wire command 唯一声明：25 registered + transport-only `ping` = 26 wire。扩展 zip 是 `blender/addon/dsh_blender_bridge.zip`，由 `npm run build:extension` 生成。
- addon 版本从 `contracts/source/protocol.json` 的 `addon.version` 生成到 `gateway_schema.py` / `gateway-schema.generated.ts`；`blender_manifest.toml` 必须与生成值一致（`scripts/build-extension.mjs` 校验）。`minimumVersion` 在 `runtime/transport/addon-handshake.ts` 强制。当前没有资产库实现、资产相关配置或资产 family。
- 选择链路：`runtime/selectionstore.ts` 的 `SanitizedSelection.kind` 只有 `objects | collection`；当前 `sanitizeSelectionPayload` 对字符串/数组是截断式消毒，`put` 对空选中也接收。`runtime/http/host/routes.ts` 的 `POST /host/selection` 在 `put` 返回 `{ok:false}` 时回 HTTP 400。草稿文本已经统一到 `src/surfaces/core/selection.ts`：TUI 的 `src/tui/selection.ts` 直接 `selectionMessageText`，Web 的 `src/surfaces/web/data/selection.ts` 也 import 它；只有 TUI 有 `selectionChipTitle`。不存在 `src/client/index.js`。
- 持久 home：`runtime/home.ts` 的 `resolveHome` 优先级为 `DSH_BLENDER_HOME` → `DSH_BLENDER_PROFILE_HOME` → `$DSH_HOME/dsh-blender[/profiles/<encoded>-<hash8>]` → `~/.dsh/dsh-blender`；`getHome()` 进程内缓存；`HOME_LAYOUT_DIRS = logs,state,jobs,sessions,queue,cache,vision`（无 assets）。没有 `plugin-home` / `ensure*` 能力，没有 host `assetLibraryDir` 或 `DSH_BLENDER_ASSET_LIBRARY`（`git log -S assetLibraryDir` 只命中 2026-11-13 的 openspec 文档提交）。
- host→addon 运行时事实通道：`runtime/transport/settings.ts buildSettings(runtime)` 构造 `runtime` / `env` / `engine` / `capture` / `diagnostics` / `features`，`handshake_ok.settings` 下发；addon `session/settings.py` 先用生成的 `generated/settings_schema.py` 整包校验，再连接线程应用 `env/diagnostics/features/runtime`、主线程应用 `engine/capture`，`_sync_facts()` 通过 `apply_session` 更新 `blender/python/dsh_blender_runtime/kernel/facts.py` 的当前 `SessionFacts`（读取入口 `facts.current()`；`K.facts` 只是 `install` 时的启动快照，设置热更新后不作为读取点）。现有 `env.home` 是 host OS home（`paths.ENV_SETTINGS.home = HOME/USERPROFILE`），不是插件私有 home。
- 无头执行：`runtime/execution/headless/index.ts createHeadlessRun(E)` 提供同步 `headless(opts)` 与队列版 `headlessJob(job)`；`assemble.ts` 在 `planDispatch` 之后创建它并只挂到 `EngineSurface.headless`。`headless(opts)` 支持 `script`/`script_file`/`file`、`preload`、`args`、`timeoutMs`、`out_json`、`env`、`useUserConfig`、`factoryStartup`，默认以 `-b --factory-startup` 启动并经 `KERNEL_BOOTSTRAP` 预置 `K`；脚本 `print("HEADLESS " + json)` 会被解析成回执 `result`。`useUserConfig:true` 会设置 `BLENDER_USER_CONFIG` / `BLENDER_USER_SCRIPTS`。作业队列另有 pending 64 / cpu 2 / gpu 1 / priority 等容量与调度策略。
- 图片回执：`src/tools/op/plan-response.ts finishPlanResponse` 对默认 `attachWanted` 列表（`img_digest`、`qc_compare`、`visualreport_report`、`qc_visual_report`、`shapesolve_solve`）或其他显式 `attach_images` 调 `attachPaths(ctx, planImagePaths(res), ..., 2)`；`src/utils/image.ts planImagePaths` 已会读取 `res.images` 里的路径或 `{path|crop|out|file}`；`attachPaths` 读取源 PNG 后不删除它。
- 质量门禁：`npm run gate -- --list` 共 36 行，包含 `typecheck`、`lint`、`format`、`build`、`structure`、`finalization`、`unit`、`integration`、`contract`、`python`、`matrix`、`extension-unit`、`extension-typecheck`、`python-static`、`extension-check`、`extension-build`、`package`、`smoke-install` 等；旧的 `npm run lint` / `check:structure` / `check:finalization` / `check:build` 不是独立 script。`npm run test:matrix` 跑 `node scripts/check-behavior-matrix.mjs --release`。
- 当前真实 Blender E2E 自动化基线是 4.2.23 LTS（`tests/README.md:62`）；`DSH_BLENDER_EXE` 指向哪套 Blender 就跑哪套。4.5 / 5.2 的实测来自停放前的本机记录，本次修订未重新运行；实现期按需复验并记录，不写入 CI 承诺。
- **Essentials 实测（2026-12-27，Blender 4.2.23 LTS `--background --factory-startup`）**：`bpy.utils.system_resource("DATAFILES", path="assets")` 指向安装目录的 `...\4.2\datafiles\assets`，其中有 `geometry_nodes/procedural_hair_node_assets.blend` 与 `geometry_nodes/smooth_by_angle.blend`。用 `bpy.data.libraries.load(path, assets_only=True, link=True)` 读到 26 个 Hair Geometry Node 资产（加 1 个无 `asset_data` 的依赖 helper `shape_range`）与 `Smooth by Angle` 1 个资产，带 description/tags/catalog 与预览；`link=False` 在干净进程分别实际导入 27/1 个本地 node group（26+1 个资产均为本地、`library is None`）。证据在 `local-workspace/asset-revision/probe/`。后台上下文没有 GUI `context.selected_assets`，本次没有测量 Asset Browser 的 `AssetRepresentation.full_path` 文本；无论 UI 路径字段形态如何，内置 Essentials 的捆绑文件是本地可读、可 append 的，MUST NOT 被当作 `asset_not_local`。
- **跨版本实测（2026-12-27，本机实机复核）**：真实写出文件的前 17 字节显示两代头格式：4.2.23 的 `from-4.2.blend` 是旧 12 字节 `BLENDER-v402`，4.5.16 的 `from-4.5.blend` 是 `BLENDER-v405`；5.2.4 的 `from-5.2.blend` 是全新的 **`BLENDER17-01v0502`（17 字节）**，之后才是 `GLOB` 负载。直接 `bpy.data.libraries.load` 的九格实测：4.2.23 成功读 4.2／4.5、读 5.2.4 抛 `OSError: Error: Failed to read blend file ..., not a blend file`；4.5.16 与 5.2.4 均成功读 4.2／4.5／5.2。此前 plan 只记 4.2 不能读 5.2、4.5 可以，未钉住 5.2 的新头、4.2↔4.5、5.2 读旧文件及真实报错形状。`local-workspace/asset-revision/acceptance/cross-version-4.2-precheck.log` 记录 4.2 native 的旧实现红灯（`asset.version.cross_row=None`）：夹具把外部夹具目录塞进 `asset_list(source="dsh", library=...)`，但产品只扫进程的 DSH root，故未扫描目标文件；加上旧 12 字节解析假设、关键词分类、get 通用失败形状缺失，必须修正规范实现与夹具后重验，不能把这份失败记录当作兼容成功或放宽断言的理由。

### Codebase Design：模块、interface 与 seam

这次修订按 deep module 视角划边界：大行为藏在小 interface 后面，只在实际会变化的地方留 seam。

| Module | Interface（调用方必须知道的最小事实） | 藏在 implementation 里的复杂度 | Leverage / Locality |
| --- | --- | --- | --- |
| `workflow.asset`（Python，`blender/python/dsh_blender_runtime/workflow/asset/`） | 模块尾 `API = api({version, dispatch, save, list, get, "import": import_asset, selftest})`（literal API 的键必须与 catalog op 名一致，`import` 是 Python 关键字，所以用带引号的字符串键指向函数 `import_asset`）；统一结果 `{ok, ...}` / `{ok:false,error,stage,hint,next?,details?}` | 36 种可资产化 `id_type` → `bpy.data` 集合映射（4.2.23 实测，6.1a 校正）、`AssetRef` 校验、路径 realpath 包含检查、版本读头、命名与冲突后缀、原子落位、缩略图生成/读取、导入快照回滚、当前文件保护 | 保存/查询/导入/自检与 Gateway headless 探针都调同一份实现；纯逻辑可只靠 pytest + 临时目录测试。删掉它，这些知识会散回 UI、Gateway、测试夹具 |
| `runtime/core/plan/asset/`（Gateway 本地编排） | `localAssetOp(op, payload, deps)` → 命中则返回结果 / 未命中交回 GUI 路由；`deps` 只需 `{runHeadless, dshRoot}`（或等价窄 port） | 输入 shape 检查、session-free 分支、headless 内联脚本拼装、`user` 源加载用户偏好、结果/失败映射、超时 | 一个 adapter 让 `plan-dispatch.ts` 不背资产细节；测试注入假 `runHeadless` 即可覆盖策略与失败，不需要真 Blender。删掉它，进程编排与脚本拼装会复制进 plan-dispatch 或 Python |
| `runtime/execution/headless`（既有） | `createHeadlessRun(E).headless(opts)` | staging、bootstrap、进程监督、超时/取消、stdout 解析、回执与日志 | 资产查询通过 port 复用它，不另起 spawn；`runtime/capabilities/process-supervisor.ts` 仍是唯一子进程边界 |
| `runtime/transport/settings.ts` + `kernel.facts.SessionFacts`（既有 seam） | host 侧 `settings.assets.root`；Python 侧 `kernel.facts.current()` 的只读 `assets_root`；保存目标由 addon provider seam 提供（D2/D3） | settings schema 校验、连接线程/主线程分流、handshake/update ack、headless 环境注入 | Host 是私有 home 唯一解析者；addon 与 headless 只消费事实，零 home 重复实现。删掉这个事实字段，addon 就会被迫读 env 猜路径 |
| `runtime/selectionstore.ts`（既有） | `put(payload) -> {ok:true,seq,received_at} | {ok:false,error}`；`snapshot()` / `consume()` 语义不变 | 对 `kind=asset` 的整条严格校验、refs 去重/上限、可选 tags 清洗；对既有 objects/collection 保持原截断行为 | 一个纯内存模块同时服务 HTTP、TUI、Web 与测试；严格规则只在入口一处落 |
| `src/surfaces/core/selection.ts`（既有） | `selectionMessageText(payload)`（TUI/Web 共用）；TUI 另有 `selectionChipTitle` | asset 草稿文本（来源、名称、导入提示、多选数量）；来源标签映射 | 一份文本同时给 Web 与 TUI；不在两个 surface 各写一份 |
| Addon 面板 / operator / `commands/selection.py` 的 `build_asset_payload` | 读 `context.selected_assets` → `AssetRef[]`；`_post_selection_payload(payload, timeout)` | `AssetRepresentation` 字段提取、数量上限/空态、活动资产排序、错误上报 | 薄 adapter；不复制任何保存/导入/缩略图逻辑 |
| `contracts/source/*.json` + `scripts/gen.mjs`（既有 seam） | 只改声明源并跑 `node scripts/gen.mjs`；投影给 host、Gateway、addon、docs 与测试 | schema 校验、哈希、跨端字面量、计数派生 | 一个 op / policy / 事实只声明一次，多个消费者同时改变 |

按这套词汇，**Depth** 不看实现行数，而看调用方与测试跨过 interface 后能复用多少行为：`workflow.asset` 的调用方只需知道 `dispatch(op, args_json)` 与统一结果，不需要知道 bpy 集合映射、临时文件或回滚；Gateway 的 `localAssetOp` 让测试只需注入假 `runHeadless` 就能验证策略，不必启动 Blender。只有当第二处真实调用方出现时才新增 Adapter——这里真实存在 GUI dispatch 与 Gateway headless 两个调用路径，所以两个 adapter 共用同一 Python Module 是实打实的 leverage，而不是提前抽象。

边界选择的两条理由：① **不在 addon GUI 进程里扫描外部库**——`bpy.data.libraries.load(..., assets_only=True)` 读元数据/预览需要在当前进程加载 ID；放 GUI 会污染 `bpy.data`，放短生命周期 headless 才真正只读。② **不把资产逻辑写进 TypeScript 或面板**——`workflow.asset` 是唯一实现，Gateway 与 addon 只是两个 Adapter：一个用 headless 调它，一个用 GUI dispatch 调它；接口都是同一 `dispatch(op, args_json)` 结果契约。

## Goals / Non-Goals

**Goals:**

- 一个稳定 `AssetRef` 统一 DSH 托管库、用户 Asset Library、内置 Essentials 与当前文件资产；文件库查询不要求 GUI 会话且不污染 GUI 场景；当前文件查询显式要求合法会话只读。
- 保存只新建、不覆盖；路径、命名、冲突后缀、原子落位、当前文件保护确定；回执给实际路径与真实 `source`。
- 当前文件资产直接使用，不默认复制；外部文件默认 append，返回实际名称与重命名映射；失败回滚。
- 缩略图 best-effort；`asset_get` 最多附一张，host 清理临时 PNG；`asset_list` 不返回像素。
- 位置事实只有一个来源：host `runtime/home.ts` 解析私有 home 并下发 `<home>/assets`；addon 偏好只决定库名 + subfolder；无第二个 home / library 路径解析器。
- catalog / dispatch / python registry / op-policy / protocol 全部经生成器对拍；`workflow.asset` 小 interface，本地/无头两个 Adapter 共用。
- 用现有 op-policy 列表 + 最小按参数规则表达 asset 的只读/session-free/session-read/写门，不迁移 240 个 op。

**Non-Goals:**

- 不做远端 / 同步 / 团队共享资产库；不做覆盖、删除、重命名、版本历史、批量迁移、资产市场/下载/许可证管理。
- 不把 Asset Browser 全部功能搬进 DSH；不默认复制当前文件资产；不把在线资产当本地资产；不访问网络。
- 不新增第七个模型工具、HTTP route、addon wire command，不改 `runtime/engine.ts` facade 导出。
- 不在 v1 做 5.3 专项适配、超大库性能基准、复杂材质缩略图的异步补写或常驻索引服务。
- 不把 `SelectionEvent` 抽象提前到本 change（仍在 `openspec/future/selection-event`）。
- 不引入 `PlanOpMeta` 全量迁移、`ensureAsset`、新 Python domain 或新的进程管理系统。

## Decisions

### D1 — 统一 AssetRef 与唯一的 ID 类型表

```ts
type AssetSource = 'dsh' | 'user' | 'essentials' | 'current_file'

type AssetRef = {
  source: AssetSource
  library: string | null // Blender 可见的绝对 .blend 路径；essentials 可为捆绑文件真实路径或 null；未保存当前文件可为 null
  id_type: AssetIdType   // Blender AssetRepresentation 的 36 种可资产化 ID 类型之一（4.2.23 实测，6.1a 校正）
  name: string           // ID 名；同一 .blend + id_type 内唯一
}
```

- `dsh`：`<private home>/assets` 之下的文件；`user`：Blender 偏好 `filepaths.asset_libraries` 里已注册的非 DSH 库；`essentials`：Blender 内置 Essentials——随安装提供、位于 Blender `datafiles/assets` 的本地捆绑 `.blend`（4.2.23 实测为 2 个文件、27 个带 `asset_data` 的 GeometryNodeTree 资产）；`current_file`：当前打开文件 live `bpy.data` 中 `asset_data` 非空的 ID。
- 身份键是 `(source, library, id_type, name)`（规范化后）；同一个 `.blend` 多资产每个一行；tags 只做筛选/展示，不参与身份与导入。`asset_import` 只吃 `ref`，忽略 tags。
- **36 种可资产化 `id_type`**到 `bpy.data` 集合的映射与校验只在 `workflow/asset/ref.py` 的字面表 `ID_TYPE_COLLECTIONS` 里；`runtime/core/plan/asset/id-types.ts` 只保留同一清单供 selection 严格校验，`tests/unit/js/contract/asset-id-types.test.ts` 从两侧读取并断言集合同为 36，防止漂移。原提案暂列 39 种；task 6.1 在 Blender 4.2.23 逐项真实 `asset_mark()` 后确认 `KEY`／`LIBRARY`／`WINDOWMANAGER` 不可资产化，由 task 6.1a 统一将表、TS 镜像、测试与活跃文档校正为实测 36；task 2.2 的历史文本不改写此事实。
- `asset_list` 返回 `ref` 加展示元数据（tags、sourceVersion、thumbnail 状态、readable 等）；`asset_get` / `asset_import` 直接吃 `ref`。`library` 路径字符串原样来自 Blender / host，不在传输层改写；realpath 校验和路径包含检查在 `workflow.asset` 内完成。

### D2 — 保存位置：host 解析 home，addon 决定库与子目录

- 当前代码没有 `assetLibraryDir` / `DSH_BLENDER_ASSET_LIBRARY`，也**不新增**它们；`runtime/home.ts` 是私有 home 唯一解析器，现有 `DSH_BLENDER_SHARED_HOME` 只影响共享 root。
- Host 在 `runtime/transport/settings.ts buildSettings(runtime)` 里计算 `root = runtime.paths.toBlenderPath(path.join(getHome(), 'assets'))`，以顶层 `assets: { root: string }` 加进 `contracts/source/protocol.json` 的 `settings.schema.properties`（`additionalProperties:false`、`root` 非空字符串）。生成后的 `gateway_schema.py` / `gateway-schema.generated.ts` / `generated/settings_schema.py` 同时更新。
- Addon `session/settings.py` 的 `apply_payload` 接受 `assets`（连接线程即可应用，无 bpy），校验为正常绝对路径后存入 `self.assets = {"root": ...}`，并随 `_sync_facts()` 写入 `kernel.facts.SessionFacts.assets_root`。`SessionFacts` 新增 `assets_root: str`，来源是 handshake 的 `assets` block 或环境 `DSH_ASSET_ROOT`（headless 查询用）。`workflow.asset` 只通过 `kernel.facts.current().assets_root` 读取（`apply_session` 后即时可见，不读可能陈旧的 `K.facts` 快照），不回读 `DSH_BLENDER_HOME` / `DSH_HOME`，不自行 join 私有 home。
- Addon 偏好（`ui/preferences.py`）新增：`asset_library_name`（默认 `DSH Assets`）、`asset_subfolder`（默认空，必须是无 `..`、无绝对路径的相对子目录）、只读显示 `resolved_library_path`。`resolve_asset_save_target(context, ensure=False)` 是唯一 resolver，按固定判定表执行：① **同名已注册库存在且可写** → 直接使用 `context.preferences.filepaths.asset_libraries` 中该库的目录，不创建/不注册库根；`libraryRoot` 是该注册库根、`libraryDir=join(libraryRoot,subfolder)`，位于 `facts.current().assets_root` 下 `source="dsh"`，否则 `source="user"`。`ensure=False` 只读计算（不创建任何目录）；`ensure=True` 仅在真实保存时于该已注册可写库根下按需创建合法的非空 `subfolder`（不调用 `asset_library_add`），返回 `SaveTarget{libraryName:<注册库名>, libraryRoot:<注册库根>, subfolder, libraryDir:join(libraryRoot,subfolder), source}`，其中 `libraryRoot` 始终是注册库根、不是子目录，`libraryDir` 只拼一次。② **同名未注册且 `asset_library_name` 仍为默认 `DSH Assets`** → `ensure=False` 只读返回预览 `SaveTarget`（不 mkdir/不注册）；仅 `ensure=True` 的真实保存才在 `facts.current().assets_root` 按需创建库根与 `join(assets_root, subfolder)` 子目录，并用 `bpy.ops.preferences.asset_library_add(directory=assets_root)` 注册库根一次（绝不把 subfolder 当注册目录），返回 `SaveTarget{libraryName:"DSH Assets", libraryRoot:assets_root, subfolder, libraryDir:join(assets_root, subfolder), source:"dsh"}`。③ **错误结果**：同名库已注册但只读/不可写，或目标子目录已存在但不可写 → `asset_library_readonly`；非默认库名且未注册、没有可用可写库，或 `ensure=True` 无法创建所需库根/子目录 → `asset_library_unavailable`；附路径、原因与可执行提示（先在 Blender 注册该库或改选可写库）。③失败时均不写资产文件、不注册库、不修改偏好，并清理本次失败创建的空子目录；`ensure=False` 永远不创建目录。
- **保存目标 seam（修订）**：`workflow.asset` 定义只读 `SaveTarget` 值对象 `{libraryName, libraryRoot, subfolder, libraryDir, source}`；`libraryRoot` 是已解析的可写库根，`libraryDir = join(libraryRoot, subfolder)`，`source` 为 `dsh`（位于 `assets_root` 下）或 `user`。Addon `ui/preferences.py` 的 `resolve_asset_save_target(context, ensure=False)` 是唯一 resolver：`ensure=False` 只读计算显示/分类，不建目录；`ensure=True` 仅在真实保存调用时执行上述判定表第①条在已注册可写库根下按需创建配置 subfolder，或第②条的默认库懒创建/注册（注册库根 `assets_root`，subfolder 只加入 `libraryDir`），随后返回 `SaveTarget`；非默认未注册库名或只读/不可写按③返回 `{ok:false,error,stage,hint}`。Runtime 不 import addon，也不读 addon preferences。Addon GUI 执行入口 `commands/core/__init__.py` 的 `execute_code` 在 exec 前幂等地把 resolver 闭包注册到 `workflow.asset.save.register_target_provider(provider)`；`asset_save` 的公开参数不增加路径，内部由已注册 provider 取得 `SaveTarget`，再调用 `save_core(args, target)`。没有 provider（包括 headless）或 provider 返回失败 → 结构化 `asset_library_unavailable`/`asset_library_readonly`，不写文件。`asset_selftest` 不注册也不调用真实 provider，直接构造隔离临时 `SaveTarget` 调用同一 `save_core`。测试用 fake provider/fake context 覆盖注册幂等、每次保存读取最新偏好与错误分支。
- 默认 DSH 库根不加入 `HOME_LAYOUT_DIRS`（不预热目录）；`asset_list` 对不存在的 DSH 根返回空列表 + 库路径，不 mkdir；首次保存由 addon 创建。`asset_save` 回执的 `ref.source` 按实际库目录判定：等于/位于 `assets_root` 之下 → `dsh`；其他已注册可写库 → `user`。用户明确选择并注册的外部可写库是用户管理的资产目的地：写到那里的文件不复制到插件 home，也不属于插件自有持久数据；插件自有配置、缓存、作业与 DSH 默认库仍遵守 home 规则（见 plugin-home 的 MODIFIED `Persistent data lives under home`）。

### D3 — 保存：只新建、原子落位、当前文件保护

`workflow.asset` 的 `asset_save` 顺序：

1. 解析 `id_type + name` 或 object/material/collection 便捷参数，确定唯一 ID；多选/空选/未知对象 → 结构化拒绝。校验 `id_type` 在 `ID_TYPE_COLLECTIONS` 且可资产化，否则 `unsupported_asset_type`。
2. 通过已注册 `AssetSaveTargetProvider`（addon preferences resolver，`ensure=True`）取 `SaveTarget`；只接受其 `libraryDir`（已解析的可写库根 + 合法 subfolder）。provider 缺失/解析失败或目标是 Essentials、当前文件、只读库、不可写路径时返回对应结构化错误，不写文件；headless 不调用 save。
3. `asset_mark()`（若未标记）、写入 description/tags；记录来源版本（`bpy.app.version_string` / 文件头来源）；按需同步生成缩略图。
4. 文件名由 ID 名做跨平台一致的确定性清理：先把 `< > : " / \ | ? *`、路径分隔符与 ASCII 控制字符（U+0000–001F、U+007F）替换为 `_`；去首尾空白与结尾点；空 stem 用 `asset`。对清理后的 stem 取第一个 `.` 之前的基础名（无点则整个 stem）做大小写不敏感的 Windows 保留设备名检查（`CON`、`PRN`、`AUX`、`NUL`、`COM1`–`COM9`、`LPT1`–`LPT9` 及 `¹`/`²`/`³` 上标变体），命中则在整个 stem 前加固定前缀 `_`；因此 `CON`→`_CON`、`nul.txt`→`_nul.txt`，`CON.blend` 等仍是设备名，不能因后缀放行。最后始终补 `.blend`，目标为 `<libraryDir>/<clean>.blend`；同名冲突沿用 `-2`/`-3` 后缀。
5. 目标 realpath 等于 `bpy.data.filepath` → `asset_path_invalid`，不调用会崩溃的写入。
6. 写同目录临时文件 `<target dir>/.tmp-<uuid>.blend`。对外契约固定为：临时文件只包含目标 ID 及其资产元数据（描述/tags/预览等），不得改写或携带当前文件的其他用户数据；具体 `bpy.data.libraries.write(...)` 的参数组合（如 `fake_user`、`path_remap`、是否 `copy` 等）属于实现自由，由 task 2.3/6.1 的真实 Blender 测试验证只能产出该契约，不得改变外部结果。
7. **不覆盖落位**：优先 `os.link(temp, target)`（已存在 → `FileExistsError`）；`os.link` 不可用/不支持时用 `os.open(target, O_CREAT|O_EXCL, 0o644)` 独占预留空文件，再用 `os.replace(temp, target)` 只替换自己预留的文件。两条路都不覆盖他人已存在文件。
8. 目标已存在时按 `-2`、`-3`… 最多 100 次尝试；仍冲突 → `asset_exists_race`。可捕获失败必须清理本轮临时文件与已创建的零字节预留、恢复已有库状态，已存在目标不变。
9. **成功收尾**：hard-link 成功后必须立即 unlink `temp`（`os.replace` 分支 temp 已被移走，无需删除）。正常成功时返回前本轮临时目录项 MUST 为空；唯一窄例外是底层 unlink `temp` 失败：已落位目标保持成功、不回滚也不重新落位，回执 `ok:true` 且顶层 `warnings` MUST 含对象 `{code:"temp_cleanup_failed", message:<诊断>}`，后续扫描忽略 `.tmp-*` 内部名（不产生重复资产）。`O_EXCL` 预留到 replace 之间若进程被强杀，可能留下零字节目标：后续查询必须将其标为 `readable:false, reason:"asset_invalid_file"`（不当作有效资产），后续保存因目标已存在使用下一后缀、绝不覆盖；可捕获异常不得留下零字节预留。返回 `{ok:true, ref, path, id_type, name, sourceVersion, thumbnail, elapsedMs, warnings?:Array<{code:string,message:string}>}`（`warnings` 仅在如 `temp_cleanup_failed` 的异常收尾出现），其中 `thumbnail` 是 `{available: boolean, ms?: number, reason?: string}`：缩略图失败不回滚资产文件，标 `available:false` 与原因。`thumbnail=false` 是显式快速保存路径；材质同步预览慢（停放前实测 1–22 秒）如实报告耗时，不伪装成快。

### D4 — 查询：Gateway 本地编排、同步 headless、current_file 走条件会话只读

`asset_list` 参数：

```ts
{
  source?: 'dsh' | 'user' | 'essentials' | 'current_file' | 'all' // 默认 dsh
  library?: string       // user 库名或绝对路径；all 时可选
  id_type?: AssetIdType  // 单个类型
  query?: string         // 名称/描述子串
  tags?: string[]        // AND
  limit?: number         // 默认 50，范围 1..200 的整数；非法/越界返回 invalid_params
  offset?: number        // 默认 0，>= 0 的整数；非法返回 invalid_params
  refresh?: boolean      // 可选布尔；v1 无持久缓存，每次实时扫描，非法非布尔返回 invalid_params
}
```

- `workflow.asset` 的 `list` / `get` 是唯一扫描实现：对文件库用 `bpy.data.libraries.load(path, link=True, assets_only=True)` 读元数据、资产是否带预览/版本头；对 `current_file` 只读 live `bpy.data` 中 `asset_data` 非空的 ID。`list` 每行是 `ref` + 展示元数据，`thumbnail` 只报字符串三态 `embedded` / `missing` / `unreadable`，不返回像素；`get` 返回元数据及同形的 `thumbnail` 对象 `{available: boolean, ms?: number, reason?: string}`，仅在可用时附 `images:[path]`；`sourceVersion` 从 `.blend` 头解析，当前文件用 `bpy.app.version_string`。
- Gateway 新增 `runtime/core/plan/asset/` 本地处理器（`index.ts` 等），由 `plan-dispatch.ts` 在 `planCallInner` 之前按 op 名分派，类似 `extCheckOp` / `renderGuardOp` / `shapeSearchOp` 的既有模式。它处理 `asset_help` 与文件库的 `asset_list` / `asset_get`：`asset_help` 返回本地静态帮助，其六项操作清单 MUST 与生成投影一致、不得列出未投影 op（所以 `catalog.json` 把 `help` 声明为 `hostOps`，Python dispatch 不需要 help 键）；文件库查询把参数 JSON 与 `dshRoot` 传入内联 headless 脚本。
- 同步 headless：`assemble.ts` 把 `createHeadlessRun(...).headless` 以窄 port 注入 plan dispatch（可在 `assembleEngine` 内调整创建顺序或用延迟闭包，plan-dispatch 不直接 import 执行实现）。查询脚本形如 `print("HEADLESS " + K.api("workflow.asset")["dispatch"]("list", json.dumps(args)))`，走现有 `headless({script, timeoutMs: 60_000, env:{DSH_ASSET_ROOT: mappedRoot}, ...})`；v1 单次查询超时默认固定 `60_000 ms`，不暴露公共 timeout 参数，测试通过注入/常量覆盖。从回执 `result` 取结构化结果；缺 Blender 保留可定位的 `blender_exe_missing`，超时映射 `{ok:false, error:"asset_query_timeout", stage:"timeout", hint:...}`，脚本/结果解析/领域失败映射为 `{ok:false, error, stage, hint}`（不得返回假空列表）。不调用 `headlessJob` / `jobStart`，不占 64 个 pending job 槽，也不排在 render 作业后面；每个请求一个短生命周期进程，退出即清理。
- `user` 或 `all` 源必须读到用户的 Blender Asset Library 注册表：只要 `source === "user" || source === "all"`（`all` 的结果包含用户库），headless 查询 MUST 传 `useUserConfig:true` 且 `factoryStartup:false`（默认 `--factory-startup` 不加载用户偏好，会漏掉全部用户库）；`essentials` / `dsh` 可用默认 factory 设置。`essentials` 从 Blender `datafiles/assets` 的内置捆绑根发现（`bpy.utils.system_resource("DATAFILES", path="assets")`），不依赖用户配置或 GUI 会话。`user` 的 `library` 参数必须是已注册库名或库根内绝对路径，拒绝任意路径扫描；扫描跳过内部临时名（`.tmp-*`）、非 `.blend`、符号链接、当前打开文件；损坏/版本不兼容文件不使整次失败，行内 `readable:false` 与原因（`asset_invalid_file` / `asset_version_unsupported`）；零字节 `.blend` 一律 `readable:false` 与 `asset_invalid_file`，不当作有效资产。
- `dsh` 列表始终只扫当前查询进程的 DSH 资产根（`DSH_ASSET_ROOT`／`facts.current().assets_root`），`library` 不能把 `dsh` 重定向到根外或任意目录，也不因请求带根外 `library` 就扩权扫描。需要以隔离夹具验证 `dsh` 时，测试在自己的独立 Blender 进程内把该根切到夹具目录并在 `finally` 恢复（native fixture 可复用现有 facts／env seam）；手工探测可用只读 raw `bpy` 或已注册的 `user` 库，不改产品的 `dsh` 归属边界。
- **显式文件 AssetRef 必须 fail closed（2026-12-27 最终 verify 发现）**：`asset_get` 与 `asset_import` 的 `_resolve_file_path` 都要在读取前验证来源归属，空根／空注册表不得被当作通配授权。`source="dsh"` 必须取得非空当前 DSH root 且目标 realpath 在其内；`source="user"` 必须取得非空已注册库列表且目标 realpath 在至少一个注册根内；显式 `source="essentials"` 必须取得非空捆绑根且目标在其内。任一权威根缺失、列表为空或不含目标即拒绝为 `asset_path_invalid`，不得调用 `libraries.load`、不得返回元数据／图片或写入场景；旧实现用 `if root and not within`／`if libraries and not any` 导致空根时跳过包含检查，必须改为 fail-closed。`..`、符号链接／junction realpath 逃逸与非空注册表外任意绝对路径同等拒绝；此项属于已规定的路径安全契约缺口，不新增产品或放宽接口。
- 排序固定 `source, library, id_type, name`，排序后再 `offset/limit` 分页。`all` = `dsh + user + essentials`，不自动包含 `current_file`。
- `current_file`：`asset_list(source:"current_file")` 与 `asset_get(ref.source:"current_file")` 命中 op-policy 的按参数规则，被判为 session-read；host 解析合法会话并把请求经生成的 `asset_` GUI 路由送进 addon，`workflow.asset` 在 GUI 内只读 live `bpy.data`。没有会话 → 平台既有 `session_required`。Gateway 本地处理器对这两类载荷返回“未命中”，交回 `planCallInner`。`asset_get` 文件引用在 headless、当前文件引用在 GUI 内读预览；预览可用时由 Python 在自身 OS 临时目录（`tempfile.gettempdir()`，例如 `%TEMP%/dsh-asset-<uuid>.png`）写一张唯一命名的 128×128 临时 PNG，结果 `images:[path]` 返回 Blender 进程可见的绝对路径，不把像素数组放进 JSON；写文件失败/预览缺失时 `thumbnail` 为 `{available:false, reason:"missing"|"unreadable"}` 或无图状态且不留下半写 PNG。Python `K.paths` 没有 `WIN_TMP` 属性，不得引用 host 的 RuntimePaths 字段；host 端用 `toWslPath` 映射后做 best-effort 清理（见 D6）。
- 批量扫描性能 v1 不做基准；每次查询一个进程是已知成本。`limit` 默认 50、范围 1–200，`offset` 默认 0 且 >=0，非法/越界参数 MUST 返回 `invalid_params`（不静默截断）；单次查询 timeout 默认固定 60_000 ms，超时 MUST 返回结构化 `asset_query_timeout`。这些默认值与边界均由 task 2.3 / 3.1 的测试断言。

### D5 — 版本：双格式读头，实际失败后统一结构化归类

- `.blend` 来源版本必须从真实文件头解析，不信任文件名或扩展名。读取器 MUST 同时识别已经实测的两种合法形状：旧版 **12 字节** `BLENDER-v<3 digits>`（4.2.23 写出的 `BLENDER-v402`、4.5.16 写出的 `BLENDER-v405`；既有 `BLENDER-v502`／`BLENDER-v313` 合成兼容输入继续接受），按原三位语义映射（402→`4.2`、405→`4.5`）；新版 **17 字节** `BLENDER17-01v<4 digits>`（5.2.4 写出的 `BLENDER17-01v0502`，随后才是 `GLOB` 负载），前两位为 major、后两位为 minor 并规范化为无多余前导零的 `major.minor`（0502→`5.2`）。解析函数保持纯逻辑放 `naming.py`，不依赖 bpy；`blend_source_version(path)` MUST 读到足够字节（至少 17），不能只读 12 后把真实新版头判坏。当前文件仍用运行中的 `bpy.app.version_string` 取得当前版本；并非所有文件都有当前文件版本，所以跨文件比较以文件头解析出的 `sourceVersion` 与 `bpy.app.version` 的 major/minor 为准。
- 头校验保持严格：截断的 17 字节格式（例如只有 12 字节前缀）、错误长度／格式标记、非 ASCII 数字的版本字段、旧格式尾部多余字节、非 `BLENDER` 魔数等一律 `AssetNamingError("asset_invalid_file")`；不能只因前缀是 `BLENDER` 就视为合法。5.2.4 真实写出头必须由“纯逻辑构造字节”与“真实 Blender 输出文件”双重覆盖。`asset_save` 回执优先取共享解析出的真实来源版本；只有确实无法解析新写出文件时才保留现有 `bpy.app.version_string` 规范化回退，不用回退掩盖正常文件的解析缺陷。
- 兼容性只由实际 `bpy.data.libraries.load` 结果决定，不按版本号预判。对头合法文件始终实际尝试加载：即使 `sourceVersion` 数值上高于 `currentVersion` 也可能成功（2026-12-27 实测 4.2.23 读 4.5.16 资产成功、4.5.16 读 5.2.4 成功），此时必须返回正常元数据并保留 `sourceVersion`（例如 4.5 读 5.2 文件记 `"5.2"`）。
- 仅在真实调用抛错后统一分类：把 `sourceVersion`／`currentVersion` 按**数值** major/minor（不是字典序字符串）比较；实际加载失败且 `sourceVersion > currentVersion` 时归类 `asset_version_unsupported`，即使 Blender 4.2.23 读 5.2.4 新版头只抛泛化 `OSError: Error: Failed to read blend file '...', not a blend file`、完全不含版本关键词。也可保留“异常本身明确报告版本不兼容”的诊断回退（覆盖 major.minor 相同但 patch 导致实际失败等无法由规范化版本比较的情况）；但实际加载抛泛化的 `not a blend file`／结构损坏且来源不高于当前版本时必须为 `asset_invalid_file`。不得只靠旧关键词表，也不得只凭版本大小跳过真实加载。`asset_list`／`asset_get`／`asset_import` 共用同一判定：数值比较可放 `naming.py`，实际失败分类 helper 由 `scan.py` 与 `importer.py` 共用一处，不复制规则。
- `asset_list` 的版本失败行保持 `readable:false`、`reason:"asset_version_unsupported"`，并含 `path`（实际文件的绝对路径）、`sourceVersion`、`currentVersion`、`hint`；不整次失败。`asset_get` 同一版本失败必须返回 top-level `{ok:false,error:"asset_version_unsupported",stage:"get",path,sourceVersion,currentVersion,hint}`；`asset_import` 必须返回同名 top-level 字段（保留其 `stage` 与全有或全无回滚），不能只给通用错误／hint。三者 `hint` 必须是可用新版本打开或重存等可执行指引，不回显底层“not a blend file”或原始 OSError 文本。仅版本失败需要这组附加上下文，不改变其他错误的通常形状或读取成功回执。
- v1 不降级、不自动重存、不修改原文件。2026-12-27 本机实测矩阵与未测边界由 task 6.4 重跑后记录；这只是按需验收，不是 CI 对所有版本组合的承诺。

### D6 — 缩略图三态与 host 附图清理

- 保存时同步 `asset_generate_preview()` 并随同一 `.blend` 持久化；`asset_save` 回执的 `thumbnail` 为对象 `{available: boolean, ms: number, reason?: string}`，`available:true` 表示已嵌入预览，失败时 `available:false` 并带原因。
- 保存空集合时预览尺寸为 0 → 保存回执 `thumbnail: {available:false, reason:"empty_collection"}`，`asset_list` 对应行 `thumbnail:"missing"`，不生成占位图。
- `asset_list` 每行 `thumbnail` 只报字符串三态 `embedded | missing | unreadable`；`asset_get` 回执 `thumbnail` 为对象 `{available: boolean, ms?: number, reason?: string}`：预览缺失/不可读时为 `{available:false, reason:"missing"|"unreadable"}` 且不写垃圾 PNG；可读时读 `image_pixels_float`（128×128 = 65536 floats）按 D4 写一张 128×128 临时 PNG，`thumbnail.available:true` 且 `images:[path]`。
- Host：`src/tools/op/plan-response.ts finishPlanResponse` 的默认 `attachWanted` 加 `asset_get`；对 `asset_get` 调 `attachPaths(..., max=1)`（其他 op 仍 max 2）。**清理独立于是否附图**：对 `op === "asset_get"`，在决定调用 `attachPaths` 之前从 `planImagePaths(res)` 记录本次回执返回的临时路径，并在 `try/finally` 中统一 best-effort `unlink`（用 `toWslPath` 处理 WSL/Windows 形式）——覆盖附图成功、读不到、saveImage 失败、`attachWanted=false`（包括显式 `attach_images=false`）以及无图 no-op。删除失败只在诊断里提示，不改变已成功的回执或已附的图片；`planImagePaths` 已有通用 `images` 读取，无需新增白名单分支；`asset_get` 只放一个路径到 `images`，`env.images` 保留的临时路径在清理后视为已消费。

### D7 — 导入：外部 append，当前文件直接使用，失败回滚

- `asset_import` 接受 `ref` 或 1–20 个 `refs`；逐个处理。`current_file` → `{ok:true, status:"asset_already_in_scene", name, id_type}`，不复制、不 append，agent 直接用 `bpy.data`。
- `dsh` / `user` / `essentials`：默认 `link=false` append；`link=true` 可选。集合连同子对象一起导入。
- 导入前快照 `bpy.data.objects/materials/collections/meshes/images/node_groups/armatures/actions/...` 本次可能新增的集合；失败时删除本次新建的所有数据块（不能只看名字，要按快照差集 / 本次实际创建列表），返回 `asset_import_failed`，不留部分导入。多资产请求 MUST 全有或全无：只有全部成功才返回 `ok:true` 与每个实际名称；任一资产失败就回滚本次全部已创建数据块并返回失败，不得以 `ok:true` 报告部分成功。
- **回滚范围必须包含新建 Library（2026-12-27 最终 verify 发现）**：`link=true` 实际调用 `bpy.data.libraries.load` 会在 `bpy.data.libraries` 新加入一个 Library；4.2.23 实测即使已删除本次全部新 linked IDs（Object／Mesh），该 Library 仍留在 `bpy.data.libraries`。D7 的“所有新建数据块”因此明确包括 Library：导入前快照需包含 `libraries`，`_new_items`／`_rollback` 必须按快照差集识别并逐项 `bpy.data.libraries.remove(library)` 本次新加入的条目，同时清理关联新增 IDs；仅在回滚清理，成功 linked 导入的新库正常保留，原有同名／其它库绝不移除。现有 `_attribute_names` 只取 `ID_TYPE_COLLECTIONS.values()` 不含 `libraries`，所以 `new.pop("libraries", [])` 永远为空、清理死路；测试 fake 必须在 `link=True` 实际 materialize 新 Library 并断言失败后无新增库，不能只断言 IDs 回滚。此项是既有原子导入契约的实现缺口，不新增范围。
- 成功返回每个资产的 `requestedName`、`actualNames`、`renamed`、`linked`；名称冲突映射来自实际新增名称，不假设源名等于实际名。
- `essentials`：2026-12-27 在 Blender 4.2.23 实测内置捆绑资产位于 `bpy.utils.system_resource("DATAFILES", path="assets")` 下的本地 `.blend`，`libraries.load(..., assets_only=True)` 可读、默认 `link=False` append 在干净进程成功（`procedural_hair_node_assets.blend` 27 个本地 node group = 26 个 Hair 资产 + 无 `asset_data` 的依赖 helper `shape_range`；`smooth_by_angle.blend` 的 `Smooth by Angle` 1 个本地资产）。因此 `essentials` MUST 走与 `dsh` / `user` 相同的本地文件读取与默认 append（或显式 link）路径；`library` 为实际捆绑 `.blend` 绝对路径，若 GUI `AssetRepresentation.full_path` 为空则 selection 可给 `library:null`，导入端在捆绑资产根内按 `(id_type,name)` 唯一解析（找不到/歧义分别返回 `asset_not_found` / `invalid_params`），列表/查询始终返回实际捆绑路径。`asset_import` 只接受四类本地 `AssetRef`：本地路径缺失/ref 不存在 MUST 返回 `asset_not_found`，文件损坏 `asset_invalid_file`，版本不兼容 `asset_version_unsupported`，不得返回 `asset_not_local`。`asset_not_local` 只由 addon 发送边界 `build_asset_payload` / `send_asset_to_dsh` 对在线/未下载或确无本地副本的 `AssetRepresentation` 在 POST 前返回；这些项绝不归为 `user`、不发送部分载荷、不进入 selectionstore 或 importer。内置 Essentials 的本地捆绑文件不得返回 `asset_not_local`；v1 不访问网络。`asset_import` 的路径解析必须与 D4/D8 同一 fail-closed 边界：空 DSH／Essentials 根或空 user 注册表、未注册路径、`..`／symlink 逃逸均在加载前返回 `asset_path_invalid`；混合 refs 失败仍全有或全无回滚。

### D8 — Asset Browser 侧栏：薄 adapter，只发送

- 新模块 `blender/addon/dsh_blender_bridge/ui/panels/asset_browser.py`：`bl_space_type = "FILE_BROWSER"`、`bl_region_type = "TOOL_PROPS"`、`bl_label = "DSH Assets"`。`draw` 用 `context.selected_assets` 读取全部选中资产（不按来源过滤），不依赖单独的 `context.asset`，不访问可能不存在的 `space.params`；`draw` 用 `log_panel_error` / try-except 包装，绘制异常只显示错误标签。
- 显示 name / id_type / 来源库 / 文件；多选显示数量与前几个名称；无资产显示空态；发送按钮仅在 1–20 个选中时启用；超过 20 个禁用并显示“最多 20 个”。只读：不写场景、不改选择、不生成缩略图、不解析版本。
- `ui/operators.py` 新增 `DSHBB_OT_SendAssetToDSH`（`bl_idname="dshbb.send_asset_to_dsh"`），`poll` 检查 `context.selected_assets` 数量 1–20；`execute` 调 `commands.selection.send_asset_to_dsh(selected)` / `record_selection_send`，成功/失败用 `self.report`。在 `ui/panels/__init__.py` 导出新面板，在 `registration.py` 的 `_register_classes` / 注销路径同时注册面板与 operator。
- `commands/selection.py` 新增 `build_asset_payload(selected_assets, include_current_command=True)` 与 `send_asset_to_dsh(selected_assets, timeout=3.0)`：从 `AssetRepresentation` 提取 name/id_type/来源库/library 路径（可用时取本地绝对路径；Essentials 的 UI `full_path` 为空时可按 D7 用 null，由导入端在捆绑根解析），归一化为 `AssetRef`；按选中顺序去重、活动资产排第一（若可取到）；校验 1–20；不读取/发送 sourceVersion、thumbnail、原始像素。发送复用 `_post_selection_payload(gateway_http_url() + "/host/selection")`，不新增 wire command。首先判定本地可用性：若任一选中项是在线/未下载或确无本地副本，`build_asset_payload` MUST 在发送前返回 `{ok:false,error:"asset_not_local",stage:"selection",hint:...}`；`send_asset_to_dsh` 不 POST、不发送部分载荷，也不把该项归入四类本地来源。只有全部选中项都确认为本地可用时，才按固定顺序分类：与 `kernel.facts.current().assets_root` 做 realpath 包含判断 → `dsh`；属于当前打开文件 → `current_file`；Blender 内置 Essentials → `essentials`；其余已注册本地库 → `user`。`asset_import` 不接收在线项。
- 面板与 operator 是薄 Adapter；保存/导入/缩略图不在面板实现，统一走 `blender_op` 的 `workflow.asset`，避免 addon 与 runtime Python 两份资产逻辑。`ui.panels` 仍不得 import `integrations`（既有 import-linter 契约）；`commands.selection` 属 commands，允许被 panels 引用（现有 `panels/index.py` 已如此）。

### D9 — 选择协议：kind=asset，严格校验只影响 asset

`runtime/selectionstore.ts`：

```ts
type SelectionAsset = { source: 'dsh' | 'user' | 'essentials' | 'current_file'; library: string | null; id_type: string; name: string; tags?: string[] }
type SanitizedSelection = {
  kind: 'objects' | 'collection' | 'asset'
  // 既有字段保持不变
  assets?: SelectionAsset[] // kind=asset 时 1..20；refs 保持选中顺序并去重
}
```

- `sanitizeSelectionPayload` 增加 asset 分支：`kind === "asset"` 时 ONLY 接受合法 `selection.assets` 1..20；每项必须是 plain object、`source` 在四值白名单、`id_type` 在 host 的 36 种可资产化白名单、`name` 非空且 ≤200 字符、`library` 为 null 或 ≤500 字符且当 source 为 `dsh`/`user` 时为非空绝对路径形态；可选 `tags` 必须字符串数组（每项 ≤100 字符、最多 20 个，去重）。空数组/超 20/未知 source/非法 id_type/字段非法 → 整条拒绝。为传播拒绝，`sanitizeSelectionPayload` 可返回 `{ok:true,payload}|{ok:false,error}` 或新增 validate helper；`put` 返回 `{ok:false,error:"invalid_asset_selection", detail?}`，HTTP 层已把 `put` 拒绝映射为 400。既有 objects/collection 分支保持原截断行为与测试全绿。
- asset 载荷仍带通用 envelope：`v:1`、`source:"blender-addon"`、`sent_at`、`selection:{kind:"asset", count:assets.length, names:assets.map(a=>a.name), assets, objects:[], collections:[], ...既有可空字段}`、`scene`、`activity`；不含 sourceVersion / thumbnail / 像素。payload 只把 refs 与可选 tags 作为资产信息。
- `snapshot/consume` 语义不变；`count`/`names` 由清洗后的 assets 派生，不信任客户端重复字段。
- UI：`src/surfaces/core/selection.ts selectionMessageText` 在 kind 判定中增加 `asset` 分支（`selection.kind === "collection" ? "collection" : selection.kind === "asset" ? "asset" : "objects"`），生成含来源标签、名称、数量与 `asset_import` / `asset_get` 下一步提示的草稿文本；TUI `src/tui/selection.ts selectionChipTitle` 增加 asset 分支（如 `Blender 资产 · <name>（dsh）` 或 `Blender 资产 · N 件`）。Web 的 `src/surfaces/web/data/selection.ts` 继续 import 共享 `selectionMessageText`，不需要也不应该复制文本实现；其“空选中”失败文案可窄调为不谎称对象名。不新增 route，不改变 `/host/selection` `/latest` `/consume` 的既有字段语义。

### D10 — catalog / dispatch / op-policy / protocol：只加声明，不迁移全量元数据

- `contracts/source/catalog.json` 增加：

```json
{
  "f": "asset",
  "requires_session": true,
  "write_scope": "exclusive",
  "prefix": "asset_",
  "addr": "workflow.asset",
  "opOrder": ["save", "list", "get", "import", "selftest", "help"],
  "hostOps": { "help": "Gateway 本地 asset 处理器返回静态帮助；不进入 workflow.asset 的 Python dispatch 表。" },
  "pythonExtras": [],
  "when": "本地/用户/内置/当前文件资产：保存、查询、导入",
  "not": "不是 Asset Browser 完整替代；不做远端库、覆盖、删除、重命名",
  "sk": "...", "key": "..."
}
```

说明：当前 `scripts/gen/catalog.mjs` 只接受 `write_scope: exclusive|none`，且 `tests/unit/js/contract/op-contract.test.ts` 冻结“requires_session === (write_scope !== none)”与 host-local 家族为 `ext/render_guard/vision`。所以 family 级声明保持 GUI 家族 `true/exclusive`（写 op 与家族默认），**不要**写旧计划的 `write_scope:"library"` 或 `"scene"`；`key` 文案明确“asset_list/get 文件库与 asset_help 可免会话；current_file 查询按会话只读”。真实门禁以 op-policy 为准。catalog 是 op 存在与路由声明的唯一源；`hostOps.help` 让 `asset_help` 合法地不在 Python dispatch 表。

- `contracts/source/dispatch.json` 增加一条 GUI 路由（`routes` 42 → 43）：`{id:"asset", side:"gui", family:"asset", group:"module", kind:"dispatch", match:"prefix", prefix:"asset_", strip:6, addr:"workflow.asset", timeoutMs:600000, preload:"workflow.asset"}`。`hostSideFamilies` 仍只有 `ext` / `render_guard`；`asset` 的 save/import/selftest 与 current_file 的 list/get 走生成的 `asset_` 路由；文件库 list/get 与 help 在 `plan-call` 前被 Gateway 本地处理器截获。`runtime/core/dispatcher/plan-call.ts` 的 `handleRoute` 不需要新增 kind。
- `contracts/source/python.json`：`modules.asset = {"targetDomain":"workflow","legacyDomain":null,"legacyModule":null}` 一类**新模块无旧地址**声明；同步 `scripts/gen/python-registry.mjs`：`TARGET_DOMAINS` 不变（不加第八 domain），模块数 43→44，允许新模块没有 legacy 映射并从 `compat.moduleMap` / `retiredAddresses` 中省略（旧模块仍严格校验）。`target.packages` 增加 `asset`，`target.packageRoot.path = blender/python/dsh_blender_runtime`。`pyproject.toml` layers 不需新增 domain（workflow 已在层中）。`__init__.py` 必须声明模块级 `__version__ = "0.1.0"`，由 `node scripts/gen-py-versions.mjs` 写入 `config/py-versions.json`；该生成器对 `workflow.asset` package 的 digest 覆盖包内全部 `.py`，所以之后每个新增或修改包内文件的任务都必须在同一任务内 bump `__init__.py` 的 `__version__`（后续任务按序递增 patch）并重新运行生成器更新冻结，最终 `finalization` gate 再跑 `node scripts/gen-py-versions.mjs --check` 校验，不得把冻结更新留到收尾任务。
- 模块地址是 `workflow.asset`，包路径 `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`；`__init__.py` 末尾必须写 literal `API = api({...})`（生成器靠它识别 address）。建议包内：`ref.py`（AssetRef、36 类型表、路径包含）、`naming.py`（清理、冲突名、版本头）、`save.py`（mark/metadata/write/原子落位）、`scan.py`（libraries.load / live bpy 枚举 / 缩略图）、`importer.py`（append/link、快照回滚）、`api.py` 或 `__init__.py`（dispatch、参数校验、selftest）。每个 implementation 文件控制在 runtime Python <=1000 行预算内。`save.py` 暴露 `register_target_provider/get_registered_provider` 与 `save_core(args, target)`；`API.save` 只从已注册 provider 取 `SaveTarget` 后调 `save_core`，provider 缺失返回 `asset_library_unavailable`。catalog/ops 投影负责存在性、名称、派生签名与帮助元数据；参数名称/范围/错误码以 `workflow.asset` 实现为单一真源，Gateway 本地 handler 只做调用 headless 所需的 shape 检查并与其对齐，不要求为 asset 生成每参数 schema，也不迁全部 catalog op 元数据。literal API 的键必须与 catalog op 名一致：`API = api({version, dispatch, save, list, get, "import": import_asset, selftest})`——`import` 是 Python 关键字，用带引号的字符串键指向函数 `import_asset`，生成器会据此产出 `op=import, full_name=asset_import`；绝不能把键写成 `import_asset`（会变成非 catalog 的 `asset_import_asset`）。生成后的 `contracts/derived/ops.json` 必须出现且只出现正确的 `asset_import` 公开行。
- `contracts/source/op-policy.json`：
  - `readOnlyOps` 增加 `asset_list`、`asset_get`、`asset_help`；`sessionFreeOps` 增加同三项（新增后为 19 项；`hostLocalOps` 不变仍 9 项 vision、`sessionReadOps` 不变）；冻结基线 `tests/fixtures/plan_readonly.baseline.json` 同步加三项。
  - 新增顶层数据规则，例如 `"argSessionRules": {"asset_list": {"arg":"source","equals":"current_file"}, "asset_get": {"arg":"ref.source","equals":"current_file"}}`。生成器校验：每个 key 必须在 `sessionFreeOps` / catalog op 中存在；`arg` 是非空点路径；`equals` 是字符串/布尔；`asset_list` 的规则只匹配显式 `source=current_file`（默认 dsh 不匹配）；缺省 `ref` / 非对象 ref 不触发规则，由后续参数校验回 `invalid_params`。
  - 生成投影新增/调整纯函数：`isSessionFreePlanOp(op, args?)`（命中 `argSessionRules` 时返回 false）；`planGateMode(op, dryRun, args?)` 在函数开头先解析 `args` 并检查 `argSessionRules`：命中时无论 `dryRun` 是 true/false 都返回 `{readOnly:true, sessionRead:true, needsSession:true}`（readOnly 仅表示不需写授权，不等于免会话）；其他 op 的既有分类逻辑不变。host 的 `src/tools/op/execute.ts` 把已解析的参数对象传给 `opGateMode(op, dryRun, args)`；`session-read.ts` 的 `opGateMode(op, dryRun, args)` 直接把 args 交给生成 evaluator（不再用被忽略的 legacy 集合参数）；`src/tools/op/plan.ts` 的 `planRequestBody` 用 `planGateMode(op, payload.dry_run === true, payload)`，保证 `current_file` 查询不声明 `write_scope` 且仍判断为 sessionRead。
  - `runtime/http/middleware.ts` 在 `spec.opPolicy === "plan"` 分支一次算出 `args` 与 `mode = planGateMode(op, payload.dry_run === true, args)`：先用接受 args 的 `isSessionFreePlanOp(op, args)` 判定 session-free 才允许早退（`current_file` 因命中 arg 规则返回 false）；`dry_run` 的早退 MUST 仅在 `!mode.sessionRead` 时发生；只要 `mode.sessionRead` 为 true（静态 `sessionReadOps` 或 arg 规则命中），必须先走 `leases.gate(ctx.caller, deps.sessions, payload, { readOnly: true })`，即使 `dry_run=true` 也不能跳过；不得继续用静态 `sessionRead.has(op)` 或现有的无条件 `dry_run` 早退（当前在 `runtime/http/middleware.ts` 的 `/plan` 分支 `args.dry_run === true && !sessionReadOp` 处）。随后写 op 仍走原写 gate/租约。`src/tools/op/read-only.ts` 的 `READ_ONLY_OPS` 仍由生成投影派生，不新增手写 asset 列表；`PLAN_HOST_LOCAL_OPS` 仍只给 vision 用。
  - `getAddonInfo`/`isReadOnlyRouteOp` 等既有消费者随生成物更新；不把 `asset_save` 等写 op 放进只读或 sessionFree。
- `contracts/source/protocol.json`：
  - `settings.schema.properties.assets = {type:"object", required:["root"], additionalProperties:false, properties:{root:{type:"string", minLength:1}}}`（顶层既有 `additionalProperties:true`，addon validator 由生成器产出）。
  - addon 版本在最终 addon 任务里：`addon.version = "2.2.0"`、`addon.minimumVersion = "2.2.0"`；`protocol` 保持 `13`。`blender_manifest.toml` `version = "2.2.0"`；`gateway_schema.py` / `gateway-schema.generated.ts` / `settings_schema.py` / `blender/addon/dsh_blender_bridge.zip` 全部重新生成，不手改生成物。`protocol/commands.py` 保持 25/26。
- 计数对拍（当前 → 改后）：

| 项 | 当前 | 改后 | 说明 |
| --- | ---: | ---: | --- |
| tools | 6 | 6 | 不新增模型工具 |
| families | 36 | 37 | 新增 asset |
| catalog op 条目（counts.ops） | 240 | 246 | +6；唯一公开 plan op 名 239→245，唯一重复仍是 contract/montage 的裸 help |
| tools.json `blender_op.op` enum 值 | 255 | 261 | 245 唯一 + 3 meta + 13 子动作；由生成器派生 |
| HTTP contractPaths / routeDefs | 29 / 23 | 29 / 23 | 不加 HTTP route |
| GUI dispatch routes | 42 | 43 | 加 asset 行 |
| commands / wireCommands | 25 / 26 | 25 / 26 | 不新增 wire command |
| protocol | 13 | 13 | 仅扩展 settings schema，向后可解析旧 addon 也不会崩 |
| addonVersion / minimumVersion | 2.1.1 | 2.2.0 | 新面板与设置字段；老 addon 被 handshake 要求升级 |

多个测试/脚本硬编码了 240/36/2.1.1：`scripts/check-parity.mjs`、`scripts/gen/catalog.mjs` 注释、`src/tools/op/execute.ts` opHelp、`src/tools/op/schema.ts`、`src/index.ts` 注释、`tests/contract/ops.test.ts`、`tests/contract/public-surface.test.ts`、`tests/unit/js/contract/{catalog,route-contract,tools-generated,agents-doc,docs-generated}.test.ts`、`tests/integration/js/{engine-surface,server-routes}.test.ts`、`tests/unit/js/engine-surface.test.ts`、`tests/integration/js/contract/catalog-op-parity.test.ts`、`tests/integration/python/test_surface_fit_contract.py` 等；`tests/fixtures/{capability.lock.json,docs-generated.golden.json,public-contract.json}`、`tests/BEHAVIOR_MATRIX.md`/`.json` 与 README/AGENTS/llms 的生成标记同步更新。以 `grep -rn "\b240\b\|36 famil"` 复查，不以旧数字为准。 **addon `2.1.1` → `2.2.0` 的活跃引用也必须按 grep 盘点同步**：runtime 握手/诊断/错误目录（`contracts/source/errors.json` 投影的 `shared/protocol/failure-codes.generated.ts`）、代表当前 addon 的共享 fake/合同/集成测试、`release-consistency` 检查的活跃文档，以及其余自称“当前版本/安装提示/安全基线/接口口径”的活跃文档（如 `docs/AI-安装提示词.md`、`docs/zh/SECURITY.md`、`docs/宿主集成-接口契约-v2.3增补.md`、`tests/README.md`）；历史迁移记录和故意模拟旧 addon 被拒的 fixture 保留旧版本。task 4.7 负责测试/fake 的新期望，task 4.8 负责生产诊断、错误目录、`release-consistency` 活跃文档与重建后的全量相关验证，task 5.1 负责其余活跃安装/安全/接口文档与测试文档的当前口径；`node scripts/checks/release-consistency.mjs`、版本合同测试及活跃文档当前口径复核必须通过。

### D11 — 错误契约

统一返回 `{ok:false, error:<code>, stage, hint, next?, details?}`；保存/导入失败必须 `ok:false`，成功但只是现有动作的状态用 `ok:true,status`。

| code / status | 触发 | 可执行提示 |
| --------------------------- | ------------------------- | ------------------------------------ |
| `asset_library_unavailable` | 目录不能创建/不可写/无可用库 | 检查 Blender 偏好资产库或插件 home 写入权限；WSL/Windows 路径映射 |
| `asset_library_readonly`    | 目标为 Essentials/当前文件/只读库 | 换 DSH 托管库或其他已注册可写库 |
| `asset_path_invalid`        | 目标等于当前文件/路径非法 | 换目录或文件名 |
| `asset_exists_race`         | 并发创建导致后缀耗尽 | 重试或换名 |
| `asset_query_timeout`       | 本地同步 headless 查询超过 60_000 ms | 重试或减少来源；检查 Blender 进程与日志，不把超时当空列表 |
| `invalid_params`            | `asset_list` 的 `limit`/`offset`/`refresh` 非法，或 `asset_get` 的 ref 缺失/形状非法 | 按参数范围修正后重试；`limit` 1–200、`offset`>=0、ref 为完整 `AssetRef` |
| `asset_not_found`           | 本地 `AssetRef` 对应资产/文件不存在（含注册库中的本地文件缺失） | 先 `asset_list` / 检查名称、文件与库 |
| `asset_invalid_file`        | 文件头不是 `.blend` | 检查文件是否被截断 |
| `asset_version_unsupported` | 实际读取因版本失败 | 用创建该资产的 Blender 版本，或另存为可读版本 |
| `asset_import_failed`       | 导入异常/回滚 | 检查数据块名、类型与场景 |
| `ok:true, status:"asset_already_in_scene"` | 当前文件资产直接使用 | 用 `bpy.data`；要复制需未来显式 copy |
| `asset_not_local`           | addon 发送边界遇到在线/未下载或确无本地副本的资产；由 `build_asset_payload`/`send_asset_to_dsh` 在 POST 前返回，不是 `asset_import` 的结果；不含内置 Essentials 的本地捆绑文件 | 先下载到本地库或换本地来源；不发送部分载荷 |
| `session_required`          | `current_file` 查询无合法 GUI 会话（既有平台会话门） | 连接 GUI 会话或改用文件库来源；不自动打开文件 |
| `unsupported_asset_type`    | ID 类型不可资产化/导入或未知 | 换受支持类型或用 Asset Browser |
| `asset_too_many`            | 资产列表超过 20 | 分批发送/导入 |
| `invalid_asset_selection`   | host 收到非法 `kind=asset` 载荷 | 检查 source/id_type/长度/数量；整条重发 |

旧计划表中的 `asset_session_required` 不再单独制造：按现有会话门统一返回 `session_required`。

### D12 — asset_selftest：隔离临时目录的闭环自检

- `asset_selftest` 是需 GUI 会话与写授权的 `asset` 写 op（策略按写门处理），但实现 MUST 自成一套临时闭环：在系统临时区创建唯一目录作为隔离库根，使用与正式路径相同的 `save_core`/list/get/import/缩略图实现完成“保存 → 查询 → 导入”验证；保存时显式传入指向隔离临时目录的 `SaveTarget`，不调用、也不注册真实 preferences provider，不向用户真实资产库或配置文件写入、不保存当前文件、不改变当前场景对象/选择或当前文件路径。
- 导入验证只在内存中读取/append 临时数据块并核验名称与元数据，随后按快照差集移除本次新建数据块，不把它们链接到当前场景；finally 中删除本次创建的临时文件与目录，即使步骤失败也不残留。
- 成功返回 `{ok:true, steps:[{name, ok, ...}], elapsedMs}` 之类结构化摘要；任一步失败返回统一 `{ok:false, error, stage, hint}`，不得以成功掩盖失败。真实 4.2.23 的 `asset_selftest` 不污染场景与真实库由 task 6.1 的真实 E2E 断言。
- **公开 callable 与同名实现子模块的绑定（修订）**：`__init__.py` 对外的 `save` / `selftest` 是公开函数并进入 literal API 映射，不能为修 bug 删除导出、改名或破坏 API 键。包初始化后，`from . import save as save_mod` 会读取父包的公开 `save` 属性（函数），而不是 `save.py`；正确实现须显式从真实模块解析（例如沿用 `api.py` 的 `importlib.import_module(__package__ + ".save")`）或直接绑定所需类/函数，不依赖父包同名属性。回归测试 MUST 在全新解释器或真实运行时首次只经公开入口调用，不能预先导入 `save` 子模块，因为该导入会把父包 `save` 属性改成 module、掩盖生产失败；直接调用已污染的 `selftest_mod` 或仅测其它 op 也不能证明 fresh 自检可用。

### D13 — 实机验收补充：Gateway/addon/headless 的真实接缝（修订）

- **GUI 路由的返回值协议**：`handleRoute` 的通用 `dispatchViaKernelModule` MUST 将模块 `dispatch` 的返回值（包括 `workflow.asset` 的 `dict` 成功/失败回执）编码为 JSON 文本再写 `LOOP` 标记，由 Gateway 解析回对象；不能把 `dict` 直接与字符串拼接。本修订不改变 asset 方法的统一 `dict` 回执，也不以删去结构化字段绕过；真实 Gateway→addon 路径与 fake backend 均须验证序列化边界。
- **addon provider 必须绑定真实模块**：`_ensure_asset_target_provider` MUST 从真实 `workflow.asset.save` 模块取得注册函数，不能从包属性 `asset.save` 取（生产为公开 callable）。测试替身必须忠实该函数遮蔽；失败不能静默变成无 provider，真实 GUI `asset_save` 是最终验收。
- **压缩的合法 `.blend`**：原生 Blender 5.x 可分发的 Zstandard 压缩资产（实测 5.2.5 Essentials）与明文旧/新头一样是有效输入。读头/版本识别、list/get（及同版本 authority 下的 import）MUST 使用 Blender 可读事实或正确解压/探测，不得仅靠前 17 字节明文头判 `asset_invalid_file`；真实压缩夹具必须进入回归，损坏/真正不支持仍不得冒充可读。
- **headless facts 的根来源**：host 子进程环境 `DSH_ASSET_ROOT` 是 headless 的权威输入；`facts.install(K, env)` 的 `env` 是 boot payload 配置映射时，MUST 让 `facts.current().assets_root` 能从真实进程环境获得该值，同时保留 addon handshake `apply_session` 的既有优先级。仅单测直接传映射给 `from_environment` 不能证明 `K.api("workflow.asset")` 在真实 headless boot 后看到根；验收须从 GUI 保存到 host-local list/get 跨进程闭环。

- **Live DSH 资产草稿消费（2026-12-28 实机红灯）**：addon operator 返回 FINISHED 且 host /host/selection/latest 收到合法 kind="asset" 不够；真实 DSH desktop 必须在正常轮询中调用 selection-latest、经共享 selectionMessageText 生成共享资产纯文本并写入当前会话草稿，再以 selection-consume ok:true 确认。**2026-12-28 round5 实机口径校正**：真实宿主公开 InputActions.insertText 的契约（dsh-client-ui-conversation input facade/contract）明确只插入 plain text、不创建 reference chip；实测真实输入框选中的草稿为连续纯文本。因此 Web/desktop 验收按“草稿可见共享资产文本＋真实 actions 写入”判定，TUI chip title 单独回归数量与名称，不把 desktop 纯文本冒称原生 chip。若 live 宿主因 dock 未挂载、缺 sessionId/inputActions 或 bundle 未加载而零轮询，则用户收不到资产草稿，不得以单元 mock 或 HTTP200 判定任务完成。
- **真实 Asset Browser 表示的路径语义（2026-12-28 实机续查）**：Blender 4.2.23 的真实 `AssetRepresentation` 对文件库资产（DSH、user、Essentials）可同时提供 `full_path`（资产 URI，形如 `…lib.blend\Object\Cube`，不是可直接 `isfile` 的独立文件）与 `full_library_path`（实际存在的 `.blend` 文件路径）；current_file 资产则有 `local_id` 且 `full_library_path` 为空。addon 的本地性判定与 dsh/user/essentials/current_file 分类 MUST 以真实库文件路径/local_id 和实际根归属为准，不能把 `full_path` 资产 URI 优先当文件路径后误报 `asset_not_local`。单元/GUI fake representation 必须保留这一双路径语义，不能将 fake 的 `full_path` 直接填成真实文件路径自证。
- **旧 selection operator 的真实调用接线（同轮发现，非本轮新增回归）**：`dshbb.send_selection_to_dsh` 与 `dshbb.send_collection_to_dsh` 的按钮执行入口原先直接以无 ctx／不存在的关键字调用要求 `ctx` 的 command，真实 Blender 报 `TypeError: send_selection_to_dsh() missing 1 required positional argument: ctx`；只看底层 command 单测不能证明 UI 可用。已由实时 GUI 证实的旧 objects/collection 草稿消费与真实 operator 接线必须分开验证，并修正两个 wrapper 的参数后重建同版本 addon 包。
- **真实 Blender 托管库自动注册不得重复（2026-12-28 round6 独立复测红灯）**：`ui/preferences.py::resolve_asset_save_target(ensure=True)` 必须按规范化后的真实库根识别已注册的托管目录，而不能只按显示名。真实 Blender 4.2.23 初次已有注册项 `assets → <profile>/assets`，addon 偏好 `asset_library_name="DSH Assets"`；旧 resolver 只按该名称找不到，便在每次真实 `asset_save` 中再次调用 `bpy.ops.preferences.asset_library_add(directory=<profile>/assets)`，Blender 实际把新条目命名为 `assets.001`（同路径重复），用户可见重复库。首次注册若由插件发起，后续同进程保存与重启都必须识别 Blender 实际创建的条目并复用，不得再注册；测试 fake 必须忠实 Blender 的命名/路径去重，不得由 fake 把新条目直接命名为请求的显示名而假绿。

## Risks / Trade-offs

- **headless 查询成本 / 超时** → 每个文件库查询启一个短生命周期 Blender；默认只扫 `dsh`，`all` 显式才扫用户库/Essentials；`limit` 默认 50、范围 1–200（`offset` 默认 0），非法返回 `invalid_params`；单次 timeout 固定默认 60_000 ms，超时映射 `asset_query_timeout`，Blender 缺失/脚本错误结构化失败，不返回假空列表；不做大库性能基准但记录实测耗时。
- **用户偏好加载** → `user` 或 `all`（含用户库）依赖 `useUserConfig:true` + `factoryStartup:false`；若用户偏好损坏或 Blender 启动失败，返回结构化查询失败/降级行，不暗改 DSH 源。测试覆盖“注册库在用户配置里”的 headless 读取，以及 `all` 返回已注册用户库资产。
- **Essentials 本地导入** → 已由 2026-12-27 Blender 4.2.23 background 探针证实捆绑 `datafiles/assets` 文件可由 `libraries.load` 读取并 append（见 Context）；`asset_not_local` 只由 addon 发送边界对在线/未下载/确无本地副本的选中项返回，`asset_import` 不接收在线项、不返回该码；4.2.23 真实 E2E 必须断言 Essentials 资产导入成功，不得用 `full_path` 文本作为拒绝依据。
- **材质缩略图慢**（停放前实测 1–22 秒）→ 同步生成、回执如实报告 `elapsedMs`、`thumbnail=false` 快速路径；v1 不做异步补写。
- **AssetRef 路径安全** → user/library 必须来自已注册库；realpath 包含检查；拒绝任意路径、`..`、symlink 逃逸；WSL 与 Windows 两种路径形式在 host 侧用既有 `toWslPath` / `toBlenderPath`。
- **当前文件崩溃 / 覆盖** → realpath 相等保护 + 不覆盖的原子落位 + `os.link`/`O_EXCL` 回归测试；并发同名不覆盖。
- **跨版本读取** → 只在实际 `libraries.load` 失败后结构化拒绝，不预判版本号；必须同时解析真实旧 12 字节头与 5.2.4 的 17 字节新头。2026-12-27 已独立重跑原始 `bpy` 九格，确认不能把“来源版本更高”简化为必失败（4.2 读 4.5、4.5 读 5.2 成功，4.2 读 5.2 的泛化 OSError 才失败）。修复后仍需 task 6.4 通过真实产品逐格复验并记录，不承诺未测组合或 CI 全矩阵。
- **op-policy 按参数规则是新判定维度** → 仅 asset 两条规则，生成器校验 key/路径；host 与 Gateway 共用 evaluator，测试同时覆盖 host gate 与 `/plan` middleware 的 session-free / session-read / 写 op 三分支，防止只修一侧。
- **settings schema 扩展** → 老 addon 若未升级会忽略未知顶层 `assets`（addon 校验顶层允许附加属性并记录 ignored），但会被 `minimumVersion:2.2.0` 在握手时拒绝；升级说明与 E2E 要验证新 addon 安装后 `settings.ack.applied` 含 `assets`。
- **计数与冻结基线改动面大** → 由生成器派生 counts/tool enum；冻结 fixture 手改并跑 `node scripts/gen.mjs --check`、`tests/unit/js/contract`、`tests/contract`、`tests/integration` 全部相关测试；以 `npm run gate` 收尾。

## Migration Plan

1. 先立契约与骨架：`python.json` + registry 生成器 + `workflow.asset` package skeleton → catalog family + dispatch 行 → op-policy 清单与按参数规则 + 生成 evaluator 接线 → protocol settings schema。每一步跑 `node scripts/gen.mjs` 与针对性 contract 测试。
2. 实现 `workflow.asset` 纯逻辑（ref/naming）→ save/原子落位/预览 → scan/get/缩略图 → import/回滚/selftest；先用 pytest + 临时目录/假 bpy，再用真实 Blender 4.2.23 E2E 钉住 bpy 行为。
3. 接 `SessionFacts.assets_root`：host `buildSettings` 下发 `assets.root`、addon `settings.py` 接收并同步、headless 环境 `DSH_ASSET_ROOT`；加 `runtime/core/plan/asset/` 本地处理器与 `runtime/core/plan-dispatch.ts` / `assemble.ts` 的 headless 窄端口；host `plan-response.ts` 附图/清理。
4. 接选择链路：`runtime/selectionstore.ts` 严格 asset 校验 → `src/surfaces/core/selection.ts` / TUI chip title → addon `commands/selection.py` payload builder/sender → operator/panel + 注册 + 偏好。
5. 版本与产物：协议 `addon.version/minimumVersion=2.2.0`、manifest、`npm run build:extension` 重建 zip；同步计数/冻结基线/文档与行为矩阵。
6. 验收：按 tasks 6.x 跑真实 Blender E2E、GUI 面板验收、跨版本按需矩阵、`npm run gate`、`npm run smoke:install`、OpenSpec validate。
7. 本 change 只写规划产物；实现从 `/openspec-apply-change` 开始，由用户决定发布/合并/归档。回滚：移除 asset family/route/module/settings 字段/面板/选择分支并恢复 protocol/manifest 版本与生成物；既有 objects/collection 与其它 op 语义不变。

## Open Questions

**无产品/行为层面的未决问题。** 以下只保留为实现期必须用真实 Blender 钉住的技术验证项，已明确归属与外部契约，不是让实现者决定产品行为：

- `bpy.data.libraries.write` 的精确参数组合与单资产写入效果，由 task 2.3/6.1 的真实 Blender 测试验证（外部结果已在 D3/D6 固定：只写入目标 ID 的元数据/预览，不改其他用户数据）。
- 原始版本矩阵与头格式（2026-12-27 已用本机三个真实 Blender 重跑原始 `bpy.data.libraries.load`）：5.2.4 写出 17 字节 `BLENDER17-01v0502`，4.2.23／4.5.16 写旧 12 字节；九格中只有 4.2.23 读 5.2.4 抛泛化 OSError，其余八格成功。原始探针只证明 Blender 行为，不代替修复后的 `workflow.asset` 公开操作验收；由 task 6.4 重跑列表／详情／导入并记录，未运行项写“未测／环境不可用”。ID 类型已由 task 6.1／6.1a 在本机 4.2.23 钉正为实际 36 种（KEY／LIBRARY／WINDOWMANAGER 不可资产化），不是停放前的 39；预览耗时与未测版本的性能不作保证。
- Essentials：2026-12-27 的 4.2.23 background 探针已经证实本地捆绑资产可读、可 append（见 Context）；GUI `AssetRepresentation.full_path` 的文本形态未在后台测量，但按 D4/D7 的捆绑根解析与 E2E 导入断言实现，不构成待定产品选择。
- `asset_query_timeout` 默认 60_000 ms、`limit`/`offset` 边界、临时 PNG 用 Python `tempfile.gettempdir()` 输出并由 host `toWslPath` 清理，均已在 D4/D6 定死。
