# Tasks

## 1. 契约源、生成物与 op 策略

- [ ] 1.1 声明 `workflow.asset` 公共模块并扩展 Python registry 生成器
  - Scope: `contracts/source/python.json`, `scripts/gen/python-registry.mjs`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `config/py-versions.json`, `contracts/derived/addresses.json`, `shared/protocol/addresses.generated.ts`, `blender/python/dsh_blender_runtime/generated/registry.py`, `tests/integration/python/test_generated_registry.py`, `tests/unit/python/test_api_declaration.py`, `tests/integration/python/test_python_layers.py`
  - Out: 不在本任务实现 ref/naming/save/list/import 业务；不改 catalog/dispatch/op-policy；不新开 domain。
  - Verify: 在 `python.json` 加 `asset`（`targetDomain:"workflow"`、package 形态、无 legacy 地址），生成器模块数改为 44 并允许新模块不写 `compat.moduleMap`；`workflow/asset/__init__.py` 写出 literal `API = api({...})`，其 `dispatch` 骨架至少识别 `save/list/get/import/selftest` 五个键（`help` 由 catalog `hostOps` 声明为 Gateway 本地，不进 Python dispatch）；`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0，`contracts/derived/addresses.json` 的 `addresses` 含 `workflow.asset`；`python -m pytest tests/integration/python/test_generated_registry.py tests/unit/python/test_api_declaration.py tests/integration/python/test_python_layers.py -q` 退出 0。

- [ ] 1.2 增加 `asset` catalog family 与 GUI 路由，并同步派生计数/冻结夹具
  - Scope: `contracts/source/catalog.json`, `contracts/source/dispatch.json`, `scripts/gen/catalog.mjs`, `scripts/check-parity.mjs`, `runtime/catalog/data.generated.ts`, `runtime/core/dispatcher/routes.generated.ts`, `shared/protocol/tool-surface.generated.ts`, `contracts/derived/counts.json`, `tests/fixtures/public-contract.json`, `tests/fixtures/capability.lock.json`, `tests/fixtures/docs-generated.golden.json`, `tests/contract/ops.test.ts`, `tests/contract/public-surface.test.ts`, `tests/unit/js/contract/catalog.test.ts`, `tests/unit/js/contract/route-contract.test.ts`, `tests/unit/js/contract/tools-generated.test.ts`, `tests/unit/js/contract/agents-doc.test.ts`, `tests/unit/js/contract/docs-generated.test.ts`, `tests/unit/js/engine-surface.test.ts`, `tests/integration/js/engine-surface.test.ts`, `tests/integration/js/server-routes.test.ts`, `tests/integration/js/contract/catalog-op-parity.test.ts`, `tests/integration/python/test_surface_fit_contract.py`, `tests/unit/js/contract/op-contract.test.ts`, `src/tools/op/execute.ts`, `src/tools/op/schema.ts`, `src/index.ts`, `README.md`, `docs/zh/README.md`, `docs/architecture.md`, `AGENTS.md`, `llms.txt`
  - Out: 不把 asset 标成 host-local 家族；不改 HTTP routes/commands/protocol；不手改生成物（统一跑 `node scripts/gen.mjs`）。
  - Verify: family 按 D10 声明 `prefix:"asset_"`、`requires_session:true`、`write_scope:"exclusive"`、`opOrder:["save","list","get","import","selftest","help"]`、`hostOps.help`；`dispatch.json` 加 `asset` 一行且 GUI 路由由 42 变 43；`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`public-contract.json` 为 families=37、ops=246；`node node_modules/vitest/vitest.mjs run tests/contract tests/unit/js/contract tests/unit/js/engine-surface.test.ts tests/integration/js/engine-surface.test.ts tests/integration/js/server-routes.test.ts tests/integration/js/contract/catalog-op-parity.test.ts` 全部通过；`python -m pytest tests/integration/python/test_surface_fit_contract.py -q` 通过。

- [ ] 1.3 在 `op-policy.json` 增加 asset 清单与按参数会话规则，接入唯一生成 evaluator
  - Scope: `contracts/source/op-policy.json`, `scripts/gen/op-policy.mjs`, `shared/protocol/op-policy.generated.ts`, `src/tools/op/plan.ts`, `src/tools/op/execute.ts`, `src/tools/op/session-read.ts`, `src/tools/op/read-only.ts`, `runtime/http/middleware.ts`, `tests/fixtures/plan_readonly.baseline.json`, `tests/unit/js/contract/op-contract.test.ts`, `tests/unit/js/contract/op-read-only-parity.test.ts`, `tests/unit/js/contract/session-free-op-policy.test.ts`, `tests/unit/js/host-plan-session-free.test.ts`, `tests/contract/route-gate.test.ts`, `tests/unit/js/contract/asset-op-policy.test.ts`
  - Out: 不迁移全部 op 的元数据，不加 `PlanOpMeta`；不把 asset 写入 `hostLocalOps`；不在 host/middleware 各自硬编码 asset 名单；不改写 op 的语义。
  - Verify: `readOnlyOps` 与 `sessionFreeOps` 各加入 `asset_list`/`asset_get`/`asset_help`（98→101、16→19），`hostLocalOps` 仍 9 项仅 vision；规则只匹配 `asset_list.source === "current_file"` 与 `asset_get["ref.source"] === "current_file"`；生成函数接受可选 args，`asset_list` 默认/`dsh` 时 session-free，显式 `current_file` 时 `readOnly:true,sessionRead:true,needsSession:true`，`asset_save` 仍非只读且需会话；`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/contract tests/unit/js/host-plan-session-free.test.ts tests/contract/route-gate.test.ts` 全部通过。

- [ ] 1.4 在 protocol settings schema 增加 `assets.root`，先只生成两端 schema
  - Scope: `contracts/source/protocol.json`, `runtime/transport/gateway-schema.generated.ts`, `blender/addon/dsh_blender_bridge/gateway_schema.py`, `blender/addon/dsh_blender_bridge/generated/settings_schema.py`, `tests/unit/python/test_addon_settings_schema.py`, `tests/unit/python/test_settings_corpus.py`, `tests/contract/settings-corpus.test.ts`, `tests/integration/js/settings-channel.test.ts`
  - Out: 不在本任务 bump addon 版本（见 4.4）；不在本任务实现 buildSettings 或 addon 消费逻辑（见 3.2）。
  - Verify: settings schema 的 `assets` 为对象、required `root` 为非空字符串、additionalProperties=false；`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`python -m pytest tests/unit/python/test_addon_settings_schema.py tests/unit/python/test_settings_corpus.py -q` 退出 0；`node node_modules/vitest/vitest.mjs run tests/contract/settings-corpus.test.ts tests/integration/js/settings-channel.test.ts` 通过（无效 `assets` 被整包拒绝，旧 payload 仍合法）。

## 2. `workflow.asset` Python 深模块

- [ ] 2.1 实现纯逻辑 `AssetRef`、39 种 `id_type` 映射、路径包含校验与命名/版本头解析
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/ref.py`, `blender/python/dsh_blender_runtime/workflow/asset/naming.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `tests/unit/python/test_asset_ref.py`, `tests/unit/python/test_asset_naming.py`
  - Out: 不依赖真实 `bpy` 做这些纯计算；不写文件、不导入；不改 kernel 层。
  - Verify: `ref.py` 含唯一的 `ID_TYPE_COLLECTIONS`（39 项）与 `dsh/user/essentials/current_file` source 白名单、realpath 包含检查；`naming.py` 含文件名清理、Windows 保留名、`-2..-100` 冲突规划、`.blend` 头版本解析；`python -m pytest tests/unit/python/test_asset_ref.py tests/unit/python/test_asset_naming.py -q` 退出 0 且覆盖合法/非法 source、`..`/symlink 逃逸、非法字符、保留名、后缀竞争、4.2/5.2 头、非法头。

- [ ] 2.2 实现 `asset_save`：标记/元数据、当前文件保护、同目录临时文件、不覆盖原子落位与同步缩略图
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/save.py`, `blender/python/dsh_blender_runtime/workflow/asset/thumbs.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `tests/unit/python/test_asset_save.py`, `tests/unit/python/test_asset_thumbnail.py`
  - Out: 不实现 list/get/import；不改变 GUI 当前场景数据（除给被保存 ID 设置资产元数据）；不写 host/UI。
  - Verify: 支持 `id_type+name` 与 object/material/collection 便捷参数，拒绝多选/空选/未知或不可资产化类型；目标 realpath 等于当前文件在写入前返回 `asset_path_invalid`；写同目录临时文件，`os.link` 优先、失败 `O_CREAT|O_EXCL` 预留再 `os.replace` 自己预留文件，冲突走后缀，失败清理临时/预留文件且已有文件不变；缩略图失败不回滚资产文件并如实返回 `thumbnail.available=false` 与原因，空集合为 `empty_collection`，`thumbnail=false` 走快速路径；`python -m pytest tests/unit/python/test_asset_save.py tests/unit/python/test_asset_thumbnail.py -q` 退出 0。

- [ ] 2.3 实现 `asset_list` / `asset_get` 的 Python 实现：跨库筛选、稳定排序分页、三态缩略图与临时 PNG
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/scan.py`, `blender/python/dsh_blender_runtime/workflow/asset/thumbs.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `tests/unit/python/test_asset_scan.py`, `tests/unit/python/test_asset_get.py`
  - Out: 不在 Python 侧判断会话策略或指定 DSH 根路径（读 `K.facts.assets_root`）；不发 HTTP、不起子进程。
  - Verify: `list` 支持 `dsh/user/essentials/current_file/all`、library/id_type/query/tags/limit/offset/refresh，`all` 不含 current_file；文件库用 `bpy.data.libraries.load(..., link=True, assets_only=True)`，当前文件只读 live `bpy.data.asset_data`；`user` 库须为已注册库并拒绝任意路径；跳过非 `.blend`/symlink，损坏或版本失败行 `readable:false` 不拖垮整次；按 `source,library,id_type,name` 排序后分页；列表只回三态缩略图；`get` 返回元数据及最多一张 128×128 临时 PNG（`images:[path]`，不返回像素数组）；`python -m pytest tests/unit/python/test_asset_scan.py tests/unit/python/test_asset_get.py -q` 退出 0。

- [ ] 2.4 实现 `asset_import`（append/link、集合子对象、失败回滚、当前文件直接使用）与 `asset_selftest`
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/importer.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`, `blender/python/dsh_blender_runtime/workflow/asset/selftest.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `tests/unit/python/test_asset_import.py`, `tests/unit/python/test_asset_selftest.py`
  - Out: 不网络下载、不复制当前文件资产、不做资产删除/重命名/版本历史；不改 dispatch/api 地址名。
  - Verify: 接受 1–20 个 ref；外部资产默认 `link=false` append、`link=true` 可选，集合连同子对象；名称冲突返回 `requestedName/actualNames/renamed/linked`；导入失败按快照差集回滚本次新建数据块，返回 `asset_import_failed` 无残留；`current_file` 返回 `{ok:true,status:"asset_already_in_scene",name,id_type}` 不产生 `.001`；在线/无本地路径 `asset_not_local`；未知/超 20 结构错误；`selftest` 用临时目录验证保存-查询-导入闭环且不污染场景/真实库；`python -m pytest tests/unit/python/test_asset_import.py tests/unit/python/test_asset_selftest.py -q` 退出 0。

## 3. Host / Gateway 运行时

- [ ] 3.1 新增 Gateway 本地 asset 处理器，并向 `plan-dispatch` 注入同步 headless 窄端口
  - Scope: `runtime/core/plan/asset/index.ts`, `runtime/core/plan/asset/id-types.ts`, `runtime/core/plan-dispatch.ts`, `runtime/core/engine/assemble.ts`, `tests/unit/js/asset-local.test.ts`, `tests/unit/js/contract/asset-id-types.test.ts`
  - Out: 不在 TypeScript 重写扫描/保存/导入逻辑；不调用 `jobStart`/`headlessJob` 占队列；不新增 engine facade 导出/http route；不改 Python asset 业务。
  - Verify: `localAssetOp(op,payload,deps)` 处理 `asset_help` 与文件库 `asset_list`/`asset_get`：用 `deps.runHeadless({script, timeoutMs, env:{DSH_ASSET_ROOT: <映射后的 root>}, ...})` 启动既有同步 headless，脚本通过 `K.api("workflow.asset")["dispatch"]` 调用 Python 并 `print("HEADLESS " + json)`，解析回执 `result`，映射缺 Blender/超时/脚本错误为结构化失败；`user` 源传 `useUserConfig:true` 与 `factoryStartup:false`；`current_file` 参数返回未命中交回 `planCallInner`；`assemble.ts` 创建 `createHeadlessRun(...).headless` 并以窄 port 传入，plan-dispatch 不直接 import 执行实现；`id-types.ts` 列表与 Python `ID_TYPE_COLLECTIONS` 的合约测试一致（39 项）；`node node_modules/vitest/vitest.mjs run tests/unit/js/asset-local.test.ts tests/unit/js/contract/asset-id-types.test.ts tests/unit/js/engine-surface.test.ts` 通过。

- [ ] 3.2 下发并消费 `assets.root`：`buildSettings` → addon settings → `SessionFacts` / headless 环境
  - Scope: `runtime/transport/settings.ts`, `blender/addon/dsh_blender_bridge/session/settings.py`, `blender/python/dsh_blender_runtime/kernel/facts.py`, `tests/integration/js/settings-channel.test.ts`, `tests/unit/python/test_session_facts.py`, `tests/unit/python/test_addon_session_settings.py`, `tests/unit/python/test_addon_settings.py`
  - Out: 不修改 `runtime/home.ts` 的解析优先级与 `HOME_LAYOUT_DIRS`；不在 addon/Python 再解析 `DSH_BLENDER_HOME`/`DSH_HOME`；不改 addon preferences（见 4.1）。
  - Verify: `buildSettings(runtime).settings.assets.root === runtime.paths.toBlenderPath(path.join(getHome(), "assets"))`（profile/显式 home 测试各一）；addon `apply_payload` 接受 `assets` 并 `ack.applied` 含 `assets`，`_sync_facts` 后 `K.facts.assets_root` 为该值；headless 环境 `DSH_ASSET_ROOT` 经 `from_environment` 得到同一个 `assets_root`；`node node_modules/vitest/vitest.mjs run tests/integration/js/settings-channel.test.ts` 通过；`python -m pytest tests/unit/python/test_session_facts.py tests/unit/python/test_addon_session_settings.py tests/unit/python/test_addon_settings.py -q` 退出 0。

- [ ] 3.3 host `plan` 回执：`asset_get` 默认附图 1 张并在尝试后清理临时 PNG
  - Scope: `src/tools/op/plan-response.ts`, `src/utils/image.ts`, `tests/unit/js/plan-response-asset.test.ts`
  - Out: 不把 asset 像素塞进 JSON、不改其他 op 的默认附图集合与 max=2、不改变 `planImagePaths` 已有通用 `images` 读取语义。
  - Verify: `finishPlanResponse(ctx, "asset_get", res, args)` 默认 `attachWanted`（即使未传 `attach_images`）调用 `attachPaths` 时 `max=1`；无论附图成功、读文件失败、saveImage 失败或无需附图（无 images），本次 `res.images` 指向的临时 PNG 在尝试后均被 best-effort unlink（读不到/删除失败不把成功回执改成失败，只记诊断）；其他 op 仍 max=2；`node node_modules/vitest/vitest.mjs run tests/unit/js/plan-response-asset.test.ts` 通过。

- [ ] 3.4 host `selectionstore` 支持 `kind="asset"` 的整条严格校验
  - Scope: `runtime/selectionstore.ts`, `tests/integration/js/selection-store.test.ts`, `tests/integration/js/host-selection.test.ts`, `tests/unit/js/selection-asset.test.ts`
  - Out: 不改变 objects/collection 的消毒、空选中接收、count/names/truncated 语义；不新增 route；不校验或保存 sourceVersion/thumbnail。
  - Verify: `kind="asset"` 时只接受 1–20 个合法 refs，逐项校验 source 白名单、`id_type` 属于 host 39 类型清单、`name` 非空 ≤200、`library` null 或 ≤500 且 dsh/user 时非空绝对路径形态，可选 tags 类型/长度/去重；空数组、21 个、未知 source/id_type、非法字段整条 `put` 返回 `{ok:false,error:"invalid_asset_selection"}`，HTTP `POST /host/selection` 返回 400 且 store seq 不前进；合法载荷 `snapshot().selection` 为 `kind:"asset"`、`count=assets.length`、`names` 由清洗后 refs 派生；旧 kinds 测试不回归；`node node_modules/vitest/vitest.mjs run tests/integration/js/selection-store.test.ts tests/integration/js/host-selection.test.ts tests/unit/js/selection-asset.test.ts` 通过。

- [ ] 3.5 在共享草稿文本与 TUI chip title 增加 asset 分支
  - Scope: `src/surfaces/core/selection.ts`, `src/tui/selection.ts`, `src/surfaces/web/data/selection.ts`, `tests/unit/js/asset-selection-text.test.ts`, `tests/integration/js/tui-selection.test.ts`, `tests/integration/js/client-selection-notice.test.ts`
  - Out: 不在 Web/TUI 各写一份 asset 文案；不改 selection wire 结构；不触碰 `SelectionEvent` future 设计。
  - Verify: `selectionMessageText` 对 `kind:"asset"` 生成含来源标签、名称、数量与导入提示的文本，两个以上 asset 显示数量，来源 `dsh/user/essentials/current_file` 可区分；TUI `selectionChipTitle` 对 asset 返回资产标题（单件带名称/来源、多件带数量）；objects/collection/sub 文本完全不变；Web 的 `src/surfaces/web/data/selection.ts` 仍调用共享函数；`node node_modules/vitest/vitest.mjs run tests/unit/js/asset-selection-text.test.ts tests/integration/js/tui-selection.test.ts tests/integration/js/client-selection-notice.test.ts` 通过。

## 4. Addon 偏好、发送链路、面板与版本

- [ ] 4.1 在 addon 偏好增加资产库名 / subfolder / 只读解析路径，并只从 `K.facts.assets_root` 推导默认 DSH 库
  - Scope: `blender/addon/dsh_blender_bridge/ui/preferences.py`, `tests/unit/python/test_addon_asset_prefs.py`
  - Out: 不新增 host 配置键；不在 addon 读取 home 环境变量或重写 home 解析；不在本任务实现面板（见 4.3）。
  - Verify: `DSHBB_AddonPreferences` 含 `asset_library_name`（默认 `DSH Assets`）、`asset_subfolder`（默认空）、只读解析路径显示（如 `resolved_library_path` 只读属性/计算）；同名已注册库存在时解析到其目录，否则首次保存用 `K.facts.assets_root` 创建并 `bpy.ops.preferences.asset_library_add(directory=...)` 注册；`assets_root` 为空/目录不可写/只读库分别产出 `asset_library_unavailable`/`asset_library_readonly` 的结构化结果；subfolder 拒绝绝对路径与 `..`；`python -m pytest tests/unit/python/test_addon_asset_prefs.py -q` 退出 0。

- [ ] 4.2 在 `commands/selection.py` 增加 `build_asset_payload` / `send_asset_to_dsh`
  - Scope: `blender/addon/dsh_blender_bridge/commands/selection.py`, `tests/unit/python/test_addon_asset_selection.py`
  - Out: 不新增 `protocol/commands.py` 命令；不复制资产扫描/导入逻辑；不发 sourceVersion/thumbnail/像素。
  - Verify: `build_asset_payload(selected_assets)` 从选中 representations 提取 name/id_type/absolute library path/source，按选中顺序去重、活动资产排第一（可取到时），校验 1–20，返回含通用 envelope 与 `selection:{kind:"asset",count,names,assets}` 的 payload，assets 项只含 refs 与可选 tags；`send_asset_to_dsh` 复用 `_post_selection_payload` POST `gateway_http_url()+"/host/selection"`，mock `requests.post` 断言 URL/body/返回映射；0/21 个返回结构化拒绝且不请求；`python -m pytest tests/unit/python/test_addon_asset_selection.py -q` 退出 0。

- [ ] 4.3 新建 Asset Browser 面板与发送 operator，并在 registration 中注册
  - Scope: `blender/addon/dsh_blender_bridge/ui/panels/asset_browser.py`, `blender/addon/dsh_blender_bridge/ui/panels/__init__.py`, `blender/addon/dsh_blender_bridge/ui/operators.py`, `blender/addon/dsh_blender_bridge/registration.py`, `tests/unit/python/test_addon_asset_panel.py`, `tests/unit/python/test_addon_registration.py`, `tests/integration/python/test_addon_packaging.py`
  - Out: 不在面板执行保存/导入/缩略图/版本读取；不按来源过滤；不依赖 `context.asset` 作为唯一来源；不新增 wire command。
  - Verify: `asset_browser.py` 定义 `FILE_BROWSER` + `TOOL_PROPS` 的 `DSH Assets` 面板，draw 用 `context.selected_assets`，显示 name/id_type/来源/文件与多选数量，空态安全，1–20 启用发送，21+ 禁用并显示“最多 20 个”，draw 异常被捕获；`DSHBB_OT_SendAssetToDSH` 在 `ui/operators.py` 实现（poll 检查 1–20 选中，execute 调 sender 并 report）；`ui/panels/__init__.py` 导出并在 `registration.py` 的注册与注销路径同时挂载；不 import `dsh_blender_bridge.integrations`；`python -m pytest tests/unit/python/test_addon_asset_panel.py tests/unit/python/test_addon_registration.py tests/integration/python/test_addon_packaging.py -q` 退出 0；`npm run check:python-imports` 退出 0。

- [ ] 4.4 升 addon 到 2.2.0（minimumVersion 2.2.0，protocol 13 不变），重建扩展 zip 与版本派生文档
  - Scope: `contracts/source/protocol.json`, `blender/addon/dsh_blender_bridge/blender_manifest.toml`, `runtime/transport/gateway-schema.generated.ts`, `blender/addon/dsh_blender_bridge/gateway_schema.py`, `blender/addon/dsh_blender_bridge/generated/settings_schema.py`, `blender/addon/dsh_blender_bridge.zip`, `contracts/derived/counts.json`, `tests/fixtures/public-contract.json`, `README.md`, `docs/zh/README.md`, `docs/architecture.md`, `AGENTS.md`, `llms.txt`, `tests/unit/js/addon-version.test.ts`, `tests/contract/addon-fixture.test.ts`, `tests/e2e/addon_extension_install.mjs`
  - Out: 不改 protocol 13、不改 `protocol/commands.py` 的 25/26 计数、不改 legacy 2.1.0 fixture、不手工编辑 zip 或生成 schema。
  - Verify: `protocol.json` 的 `addon.version` 与 `addon.minimumVersion` 均为 `2.2.0`、`addon.protocol` 仍 13；`blender_manifest.toml` `version="2.2.0"`；`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0 且 `counts.json.addonVersion==="2.2.0"`；`npm run build:extension` 后 `npm run check:extension` 退出 0 且 `git diff --exit-code -- blender/addon/dsh_blender_bridge.zip` 退出 0（zip 已含新面板/偏好/设置 schema）；`node node_modules/vitest/vitest.mjs run tests/unit/js/addon-version.test.ts tests/contract/addon-fixture.test.ts` 通过；协议 prose 中 2.1.1/old addon 叙述在 `docs/architecture.md` 同步为 2.2.0。

## 5. 文档、行为矩阵与计数收尾

- [ ] 5.1 更新架构/配置/教程/README/CHANGELOG 与行为矩阵，复核所有硬编码计数与版本
  - Scope: `docs/architecture.md`, `docs/配置参考.md`, `docs/操作教程.md`, `docs/zh/README.md`, `README.md`, `AGENTS.md`, `llms.txt`, `CHANGELOG.md`, `tests/BEHAVIOR_MATRIX.md`, `tests/BEHAVIOR_MATRIX.json`, `tests/fixtures/docs-generated.golden.json`, `tests/unit/js/contract/agents-doc.test.ts`, `tests/unit/js/contract/docs-generated.test.ts`, `tests/unit/js/contract/single-source.test.ts`, `scripts/sync_counts.mjs`
  - Out: 不改生产代码；不伪造未运行的跨版本结果；不删除既有行为矩阵行。
  - Verify: 文档写明 `asset` family 六 op、`AssetRef`/来源、39 类型、选择 `kind=asset`、37 families/246 ops、addon 2.2.0/protocol 13、`assets.root` 下发与 profile 私有 home、无 host `assetLibraryDir`、op-policy 的 session-free/current-file 规则、headless 查询路径；行为矩阵覆盖新 family/ops/选择载荷/设置字段且 `planned=0`；`npm run test:matrix` 退出 0；`node scripts/check-doc-paths.mjs --enforce` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/contract/agents-doc.test.ts tests/unit/js/contract/docs-generated.test.ts tests/unit/js/contract/single-source.test.ts` 通过；对 `\b240\b`、`36 famil`、`assetLibraryDir` 等 grep 复核无过时生产文案（仅历史/迁移说明可保留并注明）。

## 6. 集成与验收

- [ ] 6.1 真实 Blender 4.2.23 headless E2E：保存-重开查询-导入闭环与关键边界
  - Scope: `tests/e2e/blender/native/asset.py`, `tests/e2e/blender/native_manifest.py`, `tests/e2e/blender/test_native_e2e.py`, `tests/e2e/blender/native_runner.py`
  - Out: 不改生产代码；不把需 GUI 的面板场景塞进 headless E2E；不声称 4.5/5.2 由此自动化覆盖。
  - Verify: 在 `DSH_BLENDER_EXE` 指向 Blender 4.2.23 时运行 `python -m pytest -o addopts= -m "blender and not gui" tests/e2e/blender/test_native_e2e.py -q -k asset` 退出 0；新 native 场景至少覆盖对象/材质/集合/一个非对象 ID 的保存、重开查询、同名 `-2` 不覆盖、导入与名称映射、空集合缩略图 missing、失败清理/回滚、`asset_selftest` 不污染场景与真实库；报告含 asset 场景全部通过。

- [ ] 6.2 跨库查询、当前文件直接使用与条件会话门的集成/真实 E2E
  - Scope: `tests/integration/js/asset-library-flow.test.ts`, `tests/e2e/blender/native/asset.py`, `tests/e2e/blender/native_manifest.py`, `tests/unit/python/test_asset_scan.py`, `tests/unit/js/asset-local.test.ts`
  - Out: 不修改 op-policy 语义来迁就测试；不把 current_file 查询改成 Gateway headless 扫描；不访问网络。
  - Verify: DSH 托管库、已注册用户库、Essentials、当前文件四类 `AssetRef` 均可按来源查询/导入（无本地路径的 Essentials/在线资产返回 `asset_not_local`）；`current_file` 导入返回 `asset_already_in_scene` 且无 `.001` 副本；无 GUI 会话调用 `asset_list(source:"current_file")`/`asset_get(current_file ref)` 在会话门返回 `session_required` 且不启动 headless；无会话调用 `asset_list(source:"dsh")`/`source:"all"`/`asset_help` 成功；持有写租约时文件库只读查询不被拒绝；`asset_save`/`asset_import` 无会话/无授权被拒绝；`node node_modules/vitest/vitest.mjs run tests/integration/js/asset-library-flow.test.ts tests/unit/js/asset-local.test.ts` 通过，且 4.2.23 上 asset native 的跨库/当前文件场景通过。

- [ ] 6.3 GUI 面板与选择草稿验收（真实 Asset Browser）
  - Scope: `tests/e2e/gui/native/asset_browser.py`, `tests/e2e/gui/test_native_gui.py`, `tests/e2e/gui/gui_harness.py`, `tests/unit/python/test_addon_asset_panel.py`, `tests/unit/python/test_addon_asset_selection.py`
  - Out: 不做 5.3 专项适配、不做超大库性能基准、不把 GUI 面板变成资产保存/导入入口。
  - Verify: 在可用 GUI Blender（基线 4.2.23）运行新增 GUI 场景：Asset Browser 中选中 0/1/20/21 个真实资产 → 面板空态/可发送/禁用与提示/不抛异常；选中 DSH 库、用户库、Essentials、当前文件资产均显示并可发送；点击发送后 `/host/selection/latest` 得到 `kind:"asset"` 1–20 个 refs，DSH/TUI/Web 草稿文本出现对应引用与导入提示；面板 draw/发送不修改场景、选择、资产缩略图；`python -m pytest -o addopts= -m gui tests/e2e/gui/test_native_gui.py -q -k asset_browser` 退出 0 并记录 Blender 版本与日志；无可用 GUI 时记录未运行，不标通过。

- [ ] 6.4 跨版本读取矩阵按可用 Blender 复验并记录
  - Scope: `tests/e2e/blender/native/asset.py`, `tests/unit/python/test_asset_naming.py`, `docs/操作教程.md`
  - Out: 不按版本号预判、不自动降级/重存、不改写原始资产文件、不把未测版本写成通过。
  - Verify: 在 Blender 4.2.23 上 `asset_naming`/asset native 覆盖 4.2/5.2 头解析与非法头；若本机有 Blender 4.5.16 / 5.2.4 可执行文件，用 `DSH_BLENDER_EXE=<path>` 分别运行 asset native 或其跨版本场景：4.2 实际读 5.2 资产返回 `asset_version_unsupported`（含 path/sourceVersion/currentVersion/hint，不暴露底层“不是 blend 文件”）、4.5 读取成功并保留来源版本；将实测矩阵（Blender 版本、场景、结果、日期）写入 `docs/操作教程.md` 的资产库限制段；未运行的组合明确记“未测/环境不可用”。

- [ ] 6.5 完整门禁、构建与安装冒烟
  - Scope: 只读验证与按前序任务归属修复；不新增功能文件；必要时仅更新 `local-workspace/` 下的验证记录（如仓库约定允许）。
  - Out: 不跳过失败、不放宽断言、不手改生成物或 zip 规避检查；失败回到对应 owning task。
  - Verify: `node scripts/gen.mjs --check` 退出 0；`npm run build` 退出 0；`npm run gate` 所有本地适用行 exit 0（重点 typecheck、lint、format、build、build-check、structure、finalization、unit、integration、contract、python、matrix、extension-unit、extension-typecheck、python-static、extension-check、extension-build、package、smoke-install 等，记录每行结果；仅平台专属/网络行按 gate 规则如实标注）；`npm run smoke:install` 退出 0，doctor/health/status 正常；`npm run check:extension` 退出 0 且 zip 与源码/版本一致；`npm pack --dry-run` 包内容不含 `openspec/`、`.review-tmp/`、`temp/`、`lib/` 源码外的生成物问题或未声明的用户数据。

- [ ] 6.6 OpenSpec 收尾校验与交接
  - Scope: `openspec/changes/asset-library-v1/**`（仅修正与本任务验收相关且已被用户允许的 artifact 文案；不改代码）。
  - Out: 不自动 archive、不合并/发布、不修改主 specs（同步/归档由用户决定）。
  - Verify: `openspec validate asset-library-v1 --strict` 输出 `Change 'asset-library-v1' is valid` 且退出 0；`openspec status --change asset-library-v1 --json` 显示 proposal/specs/design/tasks 四个 artifact 均 done、`isPlanningComplete:true`；所有新增任务勾选状态与实施完成度一致；验收证据（Blender 版本、命令、结果、未运行项）汇总给用户。

## Workflow follow-up

- 本 change 只写规划产物；实现从 `/openspec-apply-change` 开始，按任务组逐个落地，不在 OpenSpec 修订阶段改源码。
- 不再依赖 `blender-vision-opencv` 的 `plugin-home`/`ensure*`；当前已有 `runtime/home.ts`、settings 通道、`kernel.facts` 与 `runtime/execution/headless`，按上述任务直接接线。
- 实现完成后按项目要求补 AI disclosure、跑 `npm run gate` 与真实 Blender 验收；PR/合并/发布/归档由用户 release 流程决定，不自动 archive。
