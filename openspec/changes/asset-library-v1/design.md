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
- host→addon 运行时事实通道：`runtime/transport/settings.ts buildSettings(runtime)` 构造 `runtime` / `env` / `engine` / `capture` / `diagnostics` / `features`，`handshake_ok.settings` 下发；addon `session/settings.py` 先用生成的 `generated/settings_schema.py` 整包校验，再连接线程应用 `env/diagnostics/features/runtime`、主线程应用 `engine/capture`，`_sync_facts()` 写入 `blender/python/dsh_blender_runtime/kernel/facts.py` 的 `SessionFacts`（`K.facts`）。现有 `env.home` 是 host OS home（`paths.ENV_SETTINGS.home = HOME/USERPROFILE`），不是插件私有 home。
- 无头执行：`runtime/execution/headless/index.ts createHeadlessRun(E)` 提供同步 `headless(opts)` 与队列版 `headlessJob(job)`；`assemble.ts` 在 `planDispatch` 之后创建它并只挂到 `EngineSurface.headless`。`headless(opts)` 支持 `script`/`script_file`/`file`、`preload`、`args`、`timeoutMs`、`out_json`、`env`、`useUserConfig`、`factoryStartup`，默认以 `-b --factory-startup` 启动并经 `KERNEL_BOOTSTRAP` 预置 `K`；脚本 `print("HEADLESS " + json)` 会被解析成回执 `result`。`useUserConfig:true` 会设置 `BLENDER_USER_CONFIG` / `BLENDER_USER_SCRIPTS`。作业队列另有 pending 64 / cpu 2 / gpu 1 / priority 等容量与调度策略。
- 图片回执：`src/tools/op/plan-response.ts finishPlanResponse` 对默认 `attachWanted` 列表（`img_digest`、`qc_compare`、`visualreport_report`、`qc_visual_report`、`shapesolve_solve`）或其他显式 `attach_images` 调 `attachPaths(ctx, planImagePaths(res), ..., 2)`；`src/utils/image.ts planImagePaths` 已会读取 `res.images` 里的路径或 `{path|crop|out|file}`；`attachPaths` 读取源 PNG 后不删除它。
- 质量门禁：`npm run gate -- --list` 共 36 行，包含 `typecheck`、`lint`、`format`、`build`、`structure`、`finalization`、`unit`、`integration`、`contract`、`python`、`matrix`、`extension-unit`、`extension-typecheck`、`python-static`、`extension-check`、`extension-build`、`package`、`smoke-install` 等；旧的 `npm run lint` / `check:structure` / `check:finalization` / `check:build` 不是独立 script。`npm run test:matrix` 跑 `node scripts/check-behavior-matrix.mjs --release`。
- 当前真实 Blender E2E 自动化基线是 4.2.23 LTS（`tests/README.md:62`）；`DSH_BLENDER_EXE` 指向哪套 Blender 就跑哪套。4.5 / 5.2 的实测来自停放前的本机记录，本次修订未重新运行；实现期按需复验并记录，不写入 CI 承诺。

### Codebase Design：模块、interface 与 seam

这次修订按 deep module 视角划边界：大行为藏在小 interface 后面，只在实际会变化的地方留 seam。

| Module | Interface（调用方必须知道的最小事实） | 藏在 implementation 里的复杂度 | Leverage / Locality |
| --- | --- | --- | --- |
| `workflow.asset`（Python，`blender/python/dsh_blender_runtime/workflow/asset/`） | 模块尾 `API = api({version, dispatch, save, list, get, import_asset, selftest})`；统一结果 `{ok, ...}` / `{ok:false,error,stage,hint,next?,details?}` | 39 种 `id_type` → `bpy.data` 集合映射、`AssetRef` 校验、路径 realpath 包含检查、版本读头、命名与冲突后缀、原子落位、缩略图生成/读取、导入快照回滚、当前文件保护 | 保存/查询/导入/自检与 Gateway headless 探针都调同一份实现；纯逻辑可只靠 pytest + 临时目录测试。删掉它，这些知识会散回 UI、Gateway、测试夹具 |
| `runtime/core/plan/asset/`（Gateway 本地编排） | `localAssetOp(op, payload, deps)` → 命中则返回结果 / 未命中交回 GUI 路由；`deps` 只需 `{runHeadless, dshRoot, paths}`（或等价窄 port） | 输入 shape 检查、session-free 分支、headless 内联脚本拼装、`user` 源加载用户偏好、结果/失败映射、超时 | 一个 adapter 让 `plan-dispatch.ts` 不背资产细节；测试注入假 `runHeadless` 即可覆盖策略与失败，不需要真 Blender。删掉它，进程编排与脚本拼装会复制进 plan-dispatch 或 Python |
| `runtime/execution/headless`（既有） | `createHeadlessRun(E).headless(opts)` | staging、bootstrap、进程监督、超时/取消、stdout 解析、回执与日志 | 资产查询通过 port 复用它，不另起 spawn；`runtime/capabilities/process-supervisor.ts` 仍是唯一子进程边界 |
| `runtime/transport/settings.ts` + `kernel.facts.SessionFacts`（既有 seam） | host 侧 `settings.assets.root`；Python 侧 `K.facts` 的只读 `assets_root` | settings schema 校验、连接线程/主线程分流、handshake/update ack、headless 环境注入 | Host 是私有 home 唯一解析者；addon 与 headless 只消费事实，零 home 重复实现。删掉这个事实字段，addon 就会被迫读 env 猜路径 |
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
  library: string | null // Blender 可见的绝对 .blend 路径；essentials / 未保存当前文件可为 null
  id_type: AssetIdType   // Blender AssetRepresentation 的 39 种 ID 类型之一
  name: string           // ID 名；同一 .blend + id_type 内唯一
}
```

- `dsh`：`<private home>/assets` 之下的文件；`user`：Blender 偏好 `filepaths.asset_libraries` 里已注册的非 DSH 库；`essentials`：Blender 内置 Essentials；`current_file`：当前打开文件 live `bpy.data` 中 `asset_data` 非空的 ID。
- 身份键是 `(source, library, id_type, name)`（规范化后）；同一个 `.blend` 多资产每个一行；tags 只做筛选/展示，不参与身份与导入。`asset_import` 只吃 `ref`，忽略 tags。
- 39 种 `id_type` 到 `bpy.data` 集合的映射与“可资产化”校验只在 `workflow/asset/ref.py` 的字面表 `ID_TYPE_COLLECTIONS` 里；`runtime/core/plan/asset/id-types.ts` 只保留同一清单供 selection 严格校验使用，`tests/unit/js/contract/asset-id-types.test.ts` 从两侧读取并断言集合与长度同为 39，防止漂移。实现期须在真实 Blender 4.2 上重新核对实际可用类型，不以猜测补表。
- `asset_list` 返回 `ref` 加展示元数据（tags、sourceVersion、thumbnail 状态、readable 等）；`asset_get` / `asset_import` 直接吃 `ref`。`library` 路径字符串原样来自 Blender / host，不在传输层改写；realpath 校验和路径包含检查在 `workflow.asset` 内完成。

### D2 — 保存位置：host 解析 home，addon 决定库与子目录

- 当前代码没有 `assetLibraryDir` / `DSH_BLENDER_ASSET_LIBRARY`，也**不新增**它们；`runtime/home.ts` 是私有 home 唯一解析器，现有 `DSH_BLENDER_SHARED_HOME` 只影响共享 root。
- Host 在 `runtime/transport/settings.ts buildSettings(runtime)` 里计算 `root = runtime.paths.toBlenderPath(path.join(getHome(), 'assets'))`，以顶层 `assets: { root: string }` 加进 `contracts/source/protocol.json` 的 `settings.schema.properties`（`additionalProperties:false`、`root` 非空字符串）。生成后的 `gateway_schema.py` / `gateway-schema.generated.ts` / `generated/settings_schema.py` 同时更新。
- Addon `session/settings.py` 的 `apply_payload` 接受 `assets`（连接线程即可应用，无 bpy），校验为正常绝对路径后存入 `self.assets = {"root": ...}`，并随 `_sync_facts()` 写入 `kernel.facts.SessionFacts.assets_root`。`SessionFacts` 新增 `assets_root: str`，来源是 handshake 的 `assets` block 或环境 `DSH_ASSET_ROOT`（headless 查询用）。`workflow.asset` 只读 `K.facts.assets_root`，不回读 `DSH_BLENDER_HOME` / `DSH_HOME`，不自行 join 私有 home。
- Addon 偏好（`ui/preferences.py`）新增：`asset_library_name`（默认 `DSH Assets`）、`asset_subfolder`（默认空，必须是无 `..`、无绝对路径的相对子目录）、只读显示 `resolved_library_path`。解析规则：若已注册同名库（`context.preferences.filepaths.asset_libraries`）存在则用它的目录；否则在首次保存时用 `K.facts.assets_root` 建目录、`bpy.ops.preferences.asset_library_add(directory=...)` 注册为 `asset_library_name`。用户删除事实根、目录不可创建/不可写、或没有可用可写库 → `asset_library_unavailable` / `asset_library_readonly`，附路径、原因、修复提示。
- 默认 DSH 库根不加入 `HOME_LAYOUT_DIRS`（不预热目录）；`asset_list` 对不存在的 DSH 根返回空列表 + 库路径，不 mkdir；首次保存由 addon 创建。`asset_save` 回执的 `ref.source` 按实际库目录判定：等于/位于 `assets_root` 之下 → `dsh`；其他已注册可写库 → `user`。

### D3 — 保存：只新建、原子落位、当前文件保护

`workflow.asset` 的 `asset_save` 顺序：

1. 解析 `id_type + name` 或 object/material/collection 便捷参数，确定唯一 ID；多选/空选/未知对象 → 结构化拒绝。校验 `id_type` 在 `ID_TYPE_COLLECTIONS` 且可资产化，否则 `unsupported_asset_type`。
2. 读 addon 配置解析出的可写库根 + 合法 subfolder；拒绝 Essentials、当前文件、只读库与不可写路径。
3. `asset_mark()`（若未标记）、写入 description/tags；记录来源版本（`bpy.app.version_string` / 文件头来源）；按需同步生成缩略图。
4. 文件名由 ID 名清理（去路径分隔符/控制字符/首尾空格与点；始终补 `.blend`；Windows 保留名因后缀可继续使用但要测试），目标为 `<library>/<subfolder>/<clean>.blend`。
5. 目标 realpath 等于 `bpy.data.filepath` → `asset_path_invalid`，不调用会崩溃的写入。
6. 写同目录临时文件 `<target dir>/.tmp-<uuid>.blend`，用 `bpy.data.libraries.write(..., fake_user=False, path_remap=...)` 一类只写单资产的方式；具体参数在实现任务里由真实 Blender 测试钉住。
7. **不覆盖落位**：优先 `os.link(temp, target)`（已存在 → `FileExistsError`）；`os.link` 不可用/不支持时用 `os.open(target, O_CREAT|O_EXCL, 0o644)` 独占预留空文件，再用 `os.replace(temp, target)` 只替换自己预留的文件。两条路都不覆盖他人已存在文件。
8. 目标已存在时按 `-2`、`-3`… 最多 100 次尝试；仍冲突 → `asset_exists_race`。失败清理临时文件与预留文件，已存在目标不变。
9. 成功返回 `{ok:true, ref, path, id_type, name, sourceVersion, thumbnail, elapsedMs}`；缩略图失败不回滚资产文件，回执标 `thumbnail.available=false` 与原因。`thumbnail=false` 是显式快速路径；材质同步预览慢（停放前实测 1–22 秒）如实报告耗时，不伪装成快。

### D4 — 查询：Gateway 本地编排、同步 headless、current_file 走条件会话只读

`asset_list` 参数：

```ts
{
  source?: 'dsh' | 'user' | 'essentials' | 'current_file' | 'all' // 默认 dsh
  library?: string       // user 库名或绝对路径；all 时可选
  id_type?: AssetIdType  // 单个类型
  query?: string         // 名称/描述子串
  tags?: string[]        // AND
  limit?: number         // 默认 50，最大 200
  offset?: number
  refresh?: boolean      // v1 无持久缓存：每次实时扫描，refresh 只是可接受的布尔参数
}
```

- `workflow.asset` 的 `list` / `get` 是唯一扫描实现：对文件库用 `bpy.data.libraries.load(path, link=True, assets_only=True)` 读元数据、资产是否带预览/版本头；对 `current_file` 只读 live `bpy.data` 中 `asset_data` 非空的 ID。每行 `ref` + 展示元数据，列表只报 `thumbnail: "embedded"|"missing"|"unreadable"`，不返回像素；`sourceVersion` 从 `.blend` 头解析，当前文件用 `bpy.app.version_string`。
- Gateway 新增 `runtime/core/plan/asset/` 本地处理器（`index.ts` 等），由 `plan-dispatch.ts` 在 `planCallInner` 之前按 op 名分派，类似 `extCheckOp` / `renderGuardOp` / `shapeSearchOp` 的既有模式。它处理 `asset_help` 与文件库的 `asset_list` / `asset_get`：`asset_help` 返回本地静态帮助（所以 `catalog.json` 把 `help` 声明为 `hostOps`，Python dispatch 不需要 help 键）；文件库查询把参数 JSON 与 `dshRoot` 传入内联 headless 脚本。
- 同步 headless：`assemble.ts` 把 `createHeadlessRun(...).headless` 以窄 port 注入 plan dispatch（可在 `assembleEngine` 内调整创建顺序或用延迟闭包，plan-dispatch 不直接 import 执行实现）。查询脚本形如 `print("HEADLESS " + K.api("workflow.asset")["dispatch"]("list", json.dumps(args)))`，走现有 `headless({script, timeoutMs, env:{DSH_ASSET_ROOT: mappedRoot}, ...})`；从回执 `result` 取结构化结果，把 `blender_exe_missing` / 超时 / 脚本错误映射成 `{ok:false, error, stage, hint}`。不调用 `headlessJob` / `jobStart`，不占 64 个 pending job 槽，也不排在 render 作业后面；每个请求一个短生命周期进程，退出即清理。
- `user` 源必须读到用户的 Blender Asset Library 注册表：headless 查询传 `useUserConfig:true` 且 `factoryStartup:false`（默认 `--factory-startup` 不加载用户偏好，会漏掉全部用户库）；`essentials` / `dsh` 可用默认 factory 设置。`user` 的 `library` 参数必须是已注册库名或库根内绝对路径，拒绝任意路径扫描；扫描跳过非 `.blend`、符号链接、当前打开文件；损坏/版本不兼容文件不使整次失败，行内 `readable:false` 与原因（`asset_invalid_file` / `asset_version_unsupported`）。
- 排序固定 `source, library, id_type, name`，排序后再 `offset/limit` 分页。`all` = `dsh + user + essentials`，不自动包含 `current_file`。
- `current_file`：`asset_list(source:"current_file")` 与 `asset_get(ref.source:"current_file")` 命中 op-policy 的按参数规则，被判为 session-read；host 解析合法会话并把请求经生成的 `asset_` GUI 路由送进 addon，`workflow.asset` 在 GUI 内只读 live `bpy.data`。没有会话 → 平台既有 `session_required`。Gateway 本地处理器对这两类载荷返回“未命中”，交回 `planCallInner`。`asset_get` 文件引用则在 headless 中读预览：`image_pixels_float` 128×128 → 写一张临时 PNG 到 `paths.WIN_TMP` 下的专用临时文件，结果 `images:[path]`，不把像素数组放进 JSON。
- 批量扫描性能 v1 不做基准；每次查询一个进程是已知成本，`limit` 默认 50 最大 200，单次 timeout 建议默认 60s（实现可调但必须可观察地失败为结构化超时）。

### D5 — 版本：读头，实际失败再结构化拒绝

- 读 `.blend` 头 12 字节的 `BLENDER` + 版本数字得到 `sourceVersion`（如 `4.2`）；当前文件用 `bpy.app.version_string`。解析函数放纯逻辑 `naming.py`，不依赖 bpy，可直接用构造字节测试。
- 文件头不合法 → `asset_invalid_file`；头合法但 `libraries.load` 因版本不兼容失败 → `asset_version_unsupported`（含 `path`、`sourceVersion`、`currentVersion`、`hint`），列表行 `readable:false`，不整次失败。
- 不按版本号预判；保留停放前实测 4.5 可读 5.2 的路径。v1 不降级、不自动重存、不修改原文件。

### D6 — 缩略图三态与 host 附图清理

- 保存时同步 `asset_generate_preview()` 并随同一 `.blend` 持久化；回执带实际耗时 `ms` 与可用状态。
- 空集合预览尺寸 0 → `available:false, reason:"empty_collection"` / 列表 `missing`，不生成占位图。
- `asset_list` 只报三态；`asset_get` 读 `image_pixels_float`（128×128 = 65536 floats）写 128×128 临时 PNG 返回 `images:[path]`；文件读取失败/预览缺失返回 `thumbnail.unreadable` / `missing` 且不写垃圾 PNG。
- Host：`src/tools/op/plan-response.ts finishPlanResponse` 的默认 `attachWanted` 加 `asset_get`；对 `asset_get` 调 `attachPaths(..., max=1)`（其他 op 仍 max 2），并记录用到/失败的临时路径。`attachPaths` 尝试后（成功、读不到或 saveImage 失败）对本次 `asset_get` 返回的临时 PNG 做 best-effort `unlink`（复用 `toWslPath` 处理 WSL/Windows 形式），删除失败只在诊断里提示，不改变已成功的回执。`planImagePaths` 已有通用 `images` 读取，无需新增白名单分支；`asset_get` 只放一个路径到 `images`。

### D7 — 导入：外部 append，当前文件直接使用，失败回滚

- `asset_import` 接受 `ref` 或 1–20 个 `refs`；逐个处理。`current_file` → `{ok:true, status:"asset_already_in_scene", name, id_type}`，不复制、不 append，agent 直接用 `bpy.data`。
- `dsh` / `user` / `essentials`：默认 `link=false` append；`link=true` 可选。集合连同子对象一起导入。
- 导入前快照 `bpy.data.objects/materials/collections/meshes/images/node_groups/armatures/actions/...` 本次可能新增的集合；失败时删除本次新建的所有数据块（不能只看名字，要按快照差集 / 本次实际创建列表），返回 `asset_import_failed`，不留部分导入。部分成功多资产请求的语义：要么全成功返回每个实际名称，要么按上面的回滚恢复并报失败；实现任务需用真实 Blender 测试钉住。
- 成功返回每个资产的 `requestedName`、`actualNames`、`renamed`、`linked`；名称冲突映射来自实际新增名称，不假设源名等于实际名。
- `essentials` 无本地可导入路径 / Blender 不提供 `full_path` → `asset_not_local`；在线/未下载资产 → `asset_not_local`；v1 不访问网络。

### D8 — Asset Browser 侧栏：薄 adapter，只发送

- 新模块 `blender/addon/dsh_blender_bridge/ui/panels/asset_browser.py`：`bl_space_type = "FILE_BROWSER"`、`bl_region_type = "TOOL_PROPS"`、`bl_label = "DSH Assets"`。`draw` 用 `context.selected_assets` 读取全部选中资产（不按来源过滤），不依赖单独的 `context.asset`，不访问可能不存在的 `space.params`；`draw` 用 `log_panel_error` / try-except 包装，绘制异常只显示错误标签。
- 显示 name / id_type / 来源库 / 文件；多选显示数量与前几个名称；无资产显示空态；发送按钮仅在 1–20 个选中时启用；超过 20 个禁用并显示“最多 20 个”。只读：不写场景、不改选择、不生成缩略图、不解析版本。
- `ui/operators.py` 新增 `DSHBB_OT_SendAssetToDSH`（`bl_idname="dshbb.send_asset_to_dsh"`），`poll` 检查 `context.selected_assets` 数量 1–20；`execute` 调 `commands.selection.send_asset_to_dsh(selected)` / `record_selection_send`，成功/失败用 `self.report`。在 `ui/panels/__init__.py` 导出新面板，在 `registration.py` 的 `_register_classes` / 注销路径同时注册面板与 operator。
- `commands/selection.py` 新增 `build_asset_payload(selected_assets, include_current_command=True)` 与 `send_asset_to_dsh(selected_assets, timeout=3.0)`：从 `AssetRepresentation` 提取 name/id_type/来源库/绝对 library 路径，归一化为 `AssetRef`；按选中顺序去重、活动资产排第一（若可取到）；校验 1–20；不读取/发送 sourceVersion、thumbnail、原始像素。发送复用 `_post_selection_payload(gateway_http_url() + "/host/selection")`，不新增 wire command。来源分类顺序固定：与 `K.facts.assets_root` 做 realpath 包含判断 → `dsh`；属于当前打开文件 → `current_file`；Blender 内置 Essentials → `essentials`；其余已注册本地库 → `user`。在线/未下载资产不伪装成本地来源，携带 `asset_not_local` 的下一步由导入端拒绝。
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

- `sanitizeSelectionPayload` 增加 asset 分支：`kind === "asset"` 时 ONLY 接受合法 `selection.assets` 1..20；每项必须是 plain object、`source` 在四值白名单、`id_type` 在 host 的 39 种白名单、`name` 非空且 ≤200 字符、`library` 为 null 或 ≤500 字符且当 source 为 `dsh`/`user` 时为非空绝对路径形态；可选 `tags` 必须字符串数组（每项 ≤100 字符、最多 20 个，去重）。空数组/超 20/未知 source/非法 id_type/字段非法 → 整条拒绝。为传播拒绝，`sanitizeSelectionPayload` 可返回 `{ok:true,payload}|{ok:false,error}` 或新增 validate helper；`put` 返回 `{ok:false,error:"invalid_asset_selection", detail?}`，HTTP 层已把 `put` 拒绝映射为 400。既有 objects/collection 分支保持原截断行为与测试全绿。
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
- `contracts/source/python.json`：`modules.asset = {"targetDomain":"workflow","legacyDomain":null,"legacyModule":null}` 一类**新模块无旧地址**声明；同步 `scripts/gen/python-registry.mjs`：`TARGET_DOMAINS` 不变（不加第八 domain），模块数 43→44，允许新模块没有 legacy 映射并从 `compat.moduleMap` / `retiredAddresses` 中省略（旧模块仍严格校验）。`target.packages` 增加 `asset`，`target.packageRoot.path = blender/python/dsh_blender_runtime`。`pyproject.toml` layers 不需新增 domain（workflow 已在层中）。`config/py-versions.json` 由 `node scripts/gen-py-versions.mjs` 添加新模块版本。
- 模块地址是 `workflow.asset`，包路径 `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`；`__init__.py` 末尾必须写 literal `API = api({...})`（生成器靠它识别 address）。建议包内：`ref.py`（AssetRef、39 类型表、路径包含）、`naming.py`（清理、冲突名、版本头）、`save.py`（mark/metadata/write/原子落位）、`scan.py`（libraries.load / live bpy 枚举 / 缩略图）、`importer.py`（append/link、快照回滚）、`api.py` 或 `__init__.py`（dispatch、参数校验、selftest）。每个 implementation 文件控制在 runtime Python <=1000 行预算内。
- `contracts/source/op-policy.json`：
  - `readOnlyOps` 增加 `asset_list`、`asset_get`、`asset_help`；`sessionFreeOps` 增加同三项（新增后为 19 项；`hostLocalOps` 不变仍 9 项 vision、`sessionReadOps` 不变）；冻结基线 `tests/fixtures/plan_readonly.baseline.json` 同步加三项。
  - 新增顶层数据规则，例如 `"argSessionRules": {"asset_list": {"arg":"source","equals":"current_file"}, "asset_get": {"arg":"ref.source","equals":"current_file"}}`。生成器校验：每个 key 必须在 `sessionFreeOps` / catalog op 中存在；`arg` 是非空点路径；`equals` 是字符串/布尔；`asset_list` 的规则只匹配显式 `source=current_file`（默认 dsh 不匹配）；缺省 `ref` / 非对象 ref 不触发规则，由后续参数校验回 `invalid_params`。
  - 生成投影新增/调整纯函数：`isSessionFreePlanOp(op, args?)`（命中 `argSessionRules` 时返回 false）；`planGateMode(op, dryRun, args?)` 命中规则时返回 `{readOnly:true, sessionRead:true, needsSession:true}`；其他 op 逻辑保持原样。`src/tools/op/execute.ts` 把已解析的 plan payload 传给 `opGateMode(op, dryRun, payload)`；`src/tools/op/session-read.ts` / `plan.ts` 同步签名；`runtime/http/middleware.ts` 在 `spec.opPolicy === "plan"` 分支把 `args` 传给生成 evaluator（不要再用无参 `isSessionFreePlanOp(op)` 提前 `return null`）。`src/tools/op/read-only.ts` 的 `READ_ONLY_OPS` 仍由生成投影派生，不新增手写 asset 列表；`PLAN_HOST_LOCAL_OPS` 仍只给 vision 用。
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

多个测试/脚本硬编码了 240/36/2.1.1：`scripts/check-parity.mjs`、`scripts/gen/catalog.mjs` 注释、`src/tools/op/execute.ts` opHelp、`src/tools/op/schema.ts`、`src/index.ts` 注释、`tests/contract/ops.test.ts`、`tests/contract/public-surface.test.ts`、`tests/unit/js/contract/{catalog,route-contract,tools-generated,agents-doc,docs-generated}.test.ts`、`tests/integration/js/{engine-surface,server-routes}.test.ts`、`tests/unit/js/engine-surface.test.ts`、`tests/integration/js/contract/catalog-op-parity.test.ts`、`tests/integration/python/test_surface_fit_contract.py` 等；`tests/fixtures/{capability.lock.json,docs-generated.golden.json,public-contract.json}`、`tests/BEHAVIOR_MATRIX.md`/`.json` 与 README/AGENTS/llms 的生成标记同步更新。以 `grep -rn "\b240\b\|36 famil"` 复查，不以旧数字为准。

### D11 — 错误契约

统一返回 `{ok:false, error:<code>, stage, hint, next?, details?}`；保存/导入失败必须 `ok:false`，成功但只是现有动作的状态用 `ok:true,status`。

| code / status | 触发 | 可执行提示 |
| --------------------------- | ------------------------- | ------------------------------------ |
| `asset_library_unavailable` | 目录不能创建/不可写/无可用库 | 检查 Blender 偏好资产库或插件 home 写入权限；WSL/Windows 路径映射 |
| `asset_library_readonly`    | 目标为 Essentials/当前文件/只读库 | 换 DSH 托管库或其他已注册可写库 |
| `asset_path_invalid`        | 目标等于当前文件/路径非法 | 换目录或文件名 |
| `asset_exists_race`         | 并发创建导致后缀耗尽 | 重试或换名 |
| `asset_not_found`           | ref 不存在 | 先 `asset_list` / 检查名称与库 |
| `asset_invalid_file`        | 文件头不是 `.blend` | 检查文件是否被截断 |
| `asset_version_unsupported` | 实际读取因版本失败 | 用创建该资产的 Blender 版本，或另存为可读版本 |
| `asset_import_failed`       | 导入异常/回滚 | 检查数据块名、类型与场景 |
| `ok:true, status:"asset_already_in_scene"` | 当前文件资产直接使用 | 用 `bpy.data`；要复制需未来显式 copy |
| `asset_not_local`           | 在线/未下载/无本地路径 | 先下载到本地库或换本地来源 |
| `session_required`          | `current_file` 查询无合法 GUI 会话（既有平台会话门） | 连接 GUI 会话或改用文件库来源；不自动打开文件 |
| `unsupported_asset_type`    | ID 类型不可资产化/导入或未知 | 换受支持类型或用 Asset Browser |
| `asset_too_many`            | 资产列表超过 20 | 分批发送/导入 |
| `invalid_asset_selection`   | host 收到非法 `kind=asset` 载荷 | 检查 source/id_type/长度/数量；整条重发 |

旧计划表中的 `asset_session_required` 不再单独制造：按现有会话门统一返回 `session_required`。

## Risks / Trade-offs

- **headless 查询成本 / 超时** → 每个文件库查询启一个短生命周期 Blender；默认只扫 `dsh`，`all` 显式才扫用户库/Essentials；`limit` 默认 50 最大 200；超时/Blender 缺失结构化失败，不返回假空列表；不做大库性能基准但记录实测耗时。
- **用户偏好加载** → `user` 源依赖 `useUserConfig:true` + `factoryStartup:false`；若用户偏好损坏或 Blender 启动失败，返回结构化查询失败/降级行，不暗改 DSH 源。测试覆盖“注册库在用户配置里”的 headless 读取。
- **材质缩略图慢**（停放前实测 1–22 秒）→ 同步生成、回执如实报告 `elapsedMs`、`thumbnail=false` 快速路径；v1 不做异步补写。
- **AssetRef 路径安全** → user/library 必须来自已注册库；realpath 包含检查；拒绝任意路径、`..`、symlink 逃逸；WSL 与 Windows 两种路径形式在 host 侧用既有 `toWslPath` / `toBlenderPath`。
- **当前文件崩溃 / 覆盖** → realpath 相等保护 + 不覆盖的原子落位 + `os.link`/`O_EXCL` 回归测试；并发同名不覆盖。
- **跨版本读取** → 只在实际失败时结构化拒绝；停放前的 4.2/4.5/5.2 实测在本修订未重跑，实现任务必须在可用版本上复验并记录矩阵，不承诺未测组合。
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

（无未决设计问题。需要实现期用真实 Blender 复验的只有停放前既有实测值——39 种 ID 类型、预览尺寸/耗时、跨版本读取矩阵——它们已作为验证任务写入 tasks，不在规划里冒充本次新测。）
