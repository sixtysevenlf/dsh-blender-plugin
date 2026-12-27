# Tasks

> 本文件按 2026-12-27 审查报告与 Essentials 实测修订。所有行为任务采用 Red → Green 顺序：每个 Red 任务先写可失败的测试（新建模块只允许创建仅含导出名/signature/`NotImplementedError` 的空壳，不含业务逻辑），在对应实现任务之前运行并记录预期失败断言；Green 任务只让该 Red 测试转绿，不改断言、不跳过、不放宽。纯文档/生成同步任务无行为 TDD，明确标 N/A 并以可执行 Verify 验证；6.1a 是验收发现实测不符后的条件修正回路，失败的 6.1 真实探针即红测，只有触发时才执行。所有新增或修改 `workflow.asset` 包内 `.py` 的任务（含 Red 空壳/helper 与 6.1a，以及 1.4 初始骨架）必须在同一任务 bump `__init__.py` 的 `__version__` 并运行 `node scripts/gen-py-versions.mjs` 回写 `config/py-versions.json`；各 Verify 以 `node scripts/gen-py-versions.mjs --check` 退出0为准。
> 每个 task 一个提交意图，Scope 外文件不得夹带；若验证失败或 Scope 不足，按 project apply guidance 停下并报告 owning task。
- [ ] 1.1 【Red·验收】编写真实 Blender 4.2.23 asset headless E2E 与跨库集成验收测试（实现前）
  - Scope: 仅测试：`tests/e2e/blender/native/asset.py`, `tests/e2e/blender/native_manifest.py`, `tests/e2e/blender/test_native_e2e.py`, `tests/e2e/blender/native_runner.py`, `tests/integration/js/asset-library-flow.test.ts`。
  - Out: 不改生产代码、不放宽断言、不写 skip；新建资产能力的缺口只能记为预期失败。
  - Verify: 在 `DSH_BLENDER_EXE` 指到 4.2.23 LTS 时运行 `python -m pytest -o addopts= -m "blender and not gui" tests/e2e/blender/test_native_e2e.py -q -k asset`，测试收集成功且因缺少 asset op/实现而失败，失败原因不是语法/路径/夹具错误；JS 集成测试用 vitest 收集时按预期失败。场景覆盖对象/材质/集合/一个非对象 ID 的保存与重开查询、同名 `-2` 不覆盖、对象/集合名称映射、失败清理与回滚、空集合缩略图、成功保存与 unlink 失败 warning、Windows 保留名/非法字符文件名真实保存、真实 4.2.23 的 `ID_TYPE_COLLECTIONS` 全表逐项核对（集合存在、可标记资产并记录不支持项）、Essentials 本地资产导入、current_file 已存在不复制、selftest 不污染真实库/场景，以及版本头/跨版本入口。

- [ ] 1.2 【Red·验收】编写真实 Asset Browser GUI 场景（实现前）
  - Scope: 仅测试：`tests/e2e/gui/native/asset_browser.py`, `tests/e2e/gui/test_native_gui.py`, `tests/e2e/gui/gui_harness.py`。
  - Out: 不改生产代码；不做 5.3 专项适配或大库性能基准。
  - Verify: 在可用的 GUI Blender 4.2.23 上运行 `python -m pytest -o addopts= -m gui tests/e2e/gui/test_native_gui.py -q -k asset_browser`，场景覆盖选中 0/1/20/21 个真实资产时的面板空态/可发送/禁用/不抛异常、DSH/用户库/Essentials/当前文件均显示、发送后 `/host/selection/latest` 得到 `kind:"asset"` 1–20 个 refs 且草稿文本含来源与导入提示、面板只读；实现前因缺面板/发送功能而失败（非语法/环境错误）。若本机无可用 GUI，记录未运行原因，不标通过。

- [ ] 1.3 【Red】为 `workflow.asset` 公共模块声明、literal API 键与 Python registry 写失败测试
  - Scope: 仅测试：`tests/integration/python/test_generated_registry.py`, `tests/unit/python/test_api_declaration.py`, `tests/integration/python/test_python_layers.py`；可添加新测试文件 `tests/unit/python/test_asset_api_contract.py`。
  - Out: 不改 `contracts/source/python.json`、生成器或包代码；不测具体 save/list 行为（另有任务）。
  - Verify: 新增/调整断言：registry 模块数 44 且包含 `workflow.asset`（package 形态）、地址表出现 `workflow.asset`、literal `API=api({...})` 的键含带引号的 `"import": import_asset` 以及 save/list/get/selftest，`dispatch` 声明 save/list/get/import/selftest 五键；运行 `python -m pytest tests/integration/python/test_generated_registry.py tests/unit/python/test_api_declaration.py tests/integration/python/test_python_layers.py tests/unit/python/test_asset_api_contract.py -q`，实现前因模块/键不存在按预期失败，失败指向缺失声明而非测试自身错误。

- [ ] 1.4 【Green】声明 `workflow.asset` 并扩展 Python registry/版本生成器，建立最小包骨架
  - Scope: `contracts/source/python.json`, `scripts/gen/python-registry.mjs`, `config/py-versions.json`, `contracts/derived/addresses.json`, `contracts/derived/ops.json`, `shared/protocol/addresses.generated.ts`, `blender/python/dsh_blender_runtime/generated/registry.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`（Red 任务允许的包骨架一并归入）。
  - Out: 不在本任务实现 ref/naming/save/list/import/selftest 业务；不先写 catalog/dispatch/op-policy；不新增第八 domain。
  - Verify: `python.json` 加 `modules.asset`（targetDomain workflow、无 legacy 地址）、`target.packages` 加 asset；生成器模块数 43→44，允许新模块省略 legacy 映射但旧模块仍严格校验；模块尾声明模块级 `__version__ = "0.1.0"` 与 `API = api({version, dispatch, save, list, get, "import": import_asset, selftest})`，dispatch 骨架识别五键并返回统一 `not_implemented` 结构化结果；运行 `node scripts/gen.mjs && node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check && node scripts/gen.mjs --check` 退出 0；`grep -F "workflow.asset" contracts/derived/addresses.json` 命中；task 1.3 的 pytest 全部通过。

- [ ] 1.5 【Red】为 asset catalog family、dispatch 路由、计数投影与 `asset_import` 生成行写失败契约测试
  - Scope: 仅测试：`tests/contract/ops.test.ts`, `tests/contract/public-surface.test.ts`, `tests/unit/js/contract/catalog.test.ts`, `tests/unit/js/contract/route-contract.test.ts`, `tests/unit/js/contract/tools-generated.test.ts`, `tests/unit/js/contract/docs-generated.test.ts`, `tests/unit/js/contract/agents-doc.test.ts`, `tests/unit/js/contract/op-contract.test.ts`, `tests/integration/js/engine-surface.test.ts`, `tests/integration/js/server-routes.test.ts`, `tests/integration/js/contract/catalog-op-parity.test.ts`, `tests/unit/js/engine-surface.test.ts`, `tests/integration/python/test_surface_fit_contract.py`, 新测试 `tests/unit/js/contract/asset-family.test.ts`。
  - Out: 不改合同源、生成物、fixtures/golden 或生产注释；不在本任务改 op-policy（另见 1.7）。
  - Verify: 测试期望更新为 families 37、ops 246、dispatch routes 43、6 工具与 HTTP 29/23、commands25/wire26/protocol13；新增断言 catalog 有 family `asset`、opOrder 六项、`hostOps.help`、dispatch 一条 `asset_` GUI 路由，`contracts/derived/ops.json` 存在 `family=asset, op=import, full_name=asset_import, catalog=true` 且无公开 `asset_import_asset`。实现前运行 `node node_modules/vitest/vitest.mjs run <上述 JS 测试>` 与 `python -m pytest tests/integration/python/test_surface_fit_contract.py -q` 均因缺 family/计数不符按预期失败；记录失败断言列表。

- [ ] 1.6 【Green】添加 asset catalog/dispatch 声明并同步生成的计数、fixture 与文档标记
  - Scope: `contracts/source/catalog.json`, `contracts/source/dispatch.json`, `scripts/gen/catalog.mjs`, `scripts/check-parity.mjs`, `runtime/catalog/data.generated.ts`, `runtime/core/dispatcher/routes.generated.ts`, `shared/protocol/tool-surface.generated.ts`, `contracts/derived/counts.json`, `contracts/derived/ops.json`, `tests/fixtures/public-contract.json`, `tests/fixtures/capability.lock.json`, `tests/fixtures/docs-generated.golden.json`, `src/tools/op/execute.ts`, `src/tools/op/schema.ts`, `src/index.ts`, `README.md`, `docs/zh/README.md`, `docs/architecture.md`, `AGENTS.md`, `llms.txt`（测试期望由 1.5 修改；仅生成器驱动计数/版本块，不手改生成物）。
  - Out: 不把 asset 标为 host-local 家族；不改 op-policy（1.8）、HTTP routes、commands、protocol 或 addon 版本（4.8）；不新增业务实现。
  - Verify: catalog family 按 D10 声明（prefix asset_、requires_session true、write_scope exclusive、opOrder 六项、hostOps.help、pythonExtras 空）；dispatch 加一条 asset_ GUI 路由使 routes=43；`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`contracts/derived/ops.json` 的 asset 行恰为 save/list/get/import/selftest（import 的 full_name 为 asset_import，target 为实际函数）且无 asset_import_asset；`contracts/derived/counts.json` 为 6/37/246/29/23/25/26/13 且 addonVersion 仍 2.1.1；task 1.5 的 vitest 与 pytest 全部通过。

- [ ] 1.7 【Red】为 asset op-policy 清单、argSessionRules 与 host/Gateway 条件门（含 dry_run）写失败测试
  - Scope: 仅测试：`tests/unit/js/contract/asset-op-policy.test.ts`（新）, `tests/unit/js/contract/op-contract.test.ts`, `tests/unit/js/contract/op-read-only-parity.test.ts`, `tests/unit/js/contract/session-free-op-policy.test.ts`, `tests/unit/js/host-plan-session-free.test.ts`, `tests/contract/route-gate.test.ts`。
  - Out: 不改 op-policy 源/生成器/消费者、baseline fixture；不实现其他 op 迁移。
  - Verify: 断言 `readOnlyOps`/`sessionFreeOps` 各新增 asset_list/asset_get/asset_help（98→101、16→19），hostLocalOps 仍 9 项仅 vision；arg 规则只匹配 `asset_list.source="current_file"` 与 `asset_get.ref.source="current_file"`，命中时 `planGateMode(op,dryRun,args)` 即使 `dryRun=true` 也返回 sessionRead/needsSession（readOnly 仅无写授权）；host `opGateMode(op,dryRun,args)` 与 Gateway `/plan` middleware 对同一 args 判定一致；无会话 `dry_run=true` current_file 查询在两侧都返回 `session_required` 且不进 headless/addon；asset_save/import/selftest 仍需写门。实现前运行 `node node_modules/vitest/vitest.mjs run <上述测试>` 按预期失败并记录缺 asset 规则/门的断言。

- [ ] 1.8 【Green】实现 asset op-policy 声明、按参数生成 evaluator 并接入全部 host/Gateway 消费者
  - Scope: `contracts/source/op-policy.json`, `scripts/gen/op-policy.mjs`, `shared/protocol/op-policy.generated.ts`, `src/tools/op/plan.ts`, `src/tools/op/execute.ts`, `src/tools/op/session-read.ts`, `src/tools/op/read-only.ts`, `runtime/http/middleware.ts`, `tests/fixtures/plan_readonly.baseline.json`（测试期望由 1.7 修改）。
  - Out: 不迁移全部 op 元数据、不加 PlanOpMeta；不把 asset 写入 hostLocalOps；不在 host/middleware 各硬编码 asset 清单；不改其他 op 策略。
  - Verify: 按 D10 实现 `isSessionFreePlanOp(op,args?)`/`planGateMode(op,dryRun,args?)`；middleware 先算 args/mode，`isSessionFreePlanOp(op,args)` 才可免租约，dry_run 仅在 `!mode.sessionRead` 时早退，sessionRead 必须走 leases.gate readOnly:true；host planRequestBody/execute/opGateMode 使用同一 args-aware 结果；baseline 同步新增三项。`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；task 1.7 的全部 vitest 通过。

- [ ] 1.9 【Red】为 settings schema 的 `assets.root` 写失败 schema 测试
  - Scope: 仅测试：`tests/unit/python/test_addon_settings_schema.py`, `tests/unit/python/test_settings_corpus.py`, `tests/contract/settings-corpus.test.ts`。
  - Out: 不改 `contracts/source/protocol.json`、生成 schema、buildSettings 或 addon 消费（分属 1.10/3.4）。
  - Verify: 新增断言 settings schema 含顶层 `assets` 对象、`required:["root"]`、`root` 为非空字符串、`additionalProperties:false`；有效 `{assets:{root:"..."}}` 通过，缺 root/非字符串/额外字段被整包拒绝，旧 payload（无 assets）仍合法。实现前运行 `python -m pytest tests/unit/python/test_addon_settings_schema.py tests/unit/python/test_settings_corpus.py -q` 与 `node node_modules/vitest/vitest.mjs run tests/contract/settings-corpus.test.ts`，新断言按预期失败。

- [ ] 1.10 【Green】在 protocol settings schema 增加 `assets.root` 并重生成两端 schema
  - Scope: `contracts/source/protocol.json`, `runtime/transport/gateway-schema.generated.ts`, `blender/addon/dsh_blender_bridge/gateway_schema.py`, `blender/addon/dsh_blender_bridge/generated/settings_schema.py`。
  - Out: 不 bump addon 版本（4.8）；不实现 buildSettings/addon 消费（3.4）；不手改生成物。
  - Verify: 按 D10 给顶层 `assets` 添加 required root 非空字符串、对象 additionalProperties:false；`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；task 1.9 的 pytest 与 vitest 全部通过，旧 payload 合法。

- [ ] 2.1 【Red】为 `workflow.asset` 的 ref/naming 纯逻辑写失败单测与空壳
  - Scope: 仅测试与空壳：`tests/unit/python/test_asset_ref.py`, `tests/unit/python/test_asset_naming.py`, `blender/python/dsh_blender_runtime/workflow/asset/ref.py`, `blender/python/dsh_blender_runtime/workflow/asset/naming.py`（空壳仅签名/NotImplementedError）, `config/py-versions.json`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（仅 bump `__version__`）。
  - Out: 不在 Red 写真实业务逻辑；测试不依赖真实 bpy 或真实资产库文件；仅允许 bump `__version__` 并回写 `config/py-versions.json` 冻结。
  - Verify: 运行 `python -m pytest tests/unit/python/test_asset_ref.py tests/unit/python/test_asset_naming.py -q`，因空壳/断言按预期失败。测试覆盖 39 种 `ID_TYPE_COLLECTIONS`、source 白名单、realpath 包含、`..`/symlink 逃逸拒绝、文件名跨平台清理的明确表（保留名取首个点前基础名，`CON`/`nul.txt`/`com1` 在整个 stem 前加 `_`，`< > : " / \ | ? *` 与控制字符替换 `_`、首尾空白/结尾点去除、空 stem→`asset`）、`-2..-100` 后缀规划（含耗尽）、`.blend` 头 4.2/5.2 与非法头。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 2.2 【Green】实现 ref/naming 纯逻辑与 39 类型表
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/ref.py`, `blender/python/dsh_blender_runtime/workflow/asset/naming.py`, `config/py-versions.json`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（仅 bump `__version__`）。
  - Out: 不做保存/扫描/导入业务；不依赖 bpy；不创建 GPU/外部服务；不改 TS 镜像、docs 或行为矩阵（实测差异由 task 6.1a 跨 Scope 统一修正）；仅可 bump `__init__.py` 的 `__version__` 并回写 `config/py-versions.json`。
  - Verify: 实现 AssetRef 校验、39 类型映射、路径 realpath 包含与后缀规划/版本头解析；task 2.1 的 pytest 全部通过；`python -m pytest tests/unit/python/test_asset_ref.py tests/unit/python/test_asset_naming.py -q` 退出 0。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。真实 39 类型核对由 task 1.1 写测试、6.1 运行；若实测与表不符，6.1 只记录差异并交 task 6.1a 统一更正，本任务不跨 Scope 修改；6.1a 完成后再跑本任务测试确认。

- [ ] 2.3 【Red】为保存/原子落位/当前文件保护/缩略图回执与清理写失败单测与空壳
  - Scope: 仅测试与空壳：`tests/unit/python/test_asset_save.py`, `tests/unit/python/test_asset_thumbnail.py`, `blender/python/dsh_blender_runtime/workflow/asset/save.py`, `blender/python/dsh_blender_runtime/workflow/asset/thumbs.py`（空壳签名）, `config/py-versions.json`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（仅 bump `__version__`）。
  - Out: 不写实现；不要求真实 Blender 生成预览（真实 bpy 行为由 6.1/E2E）；不测 list/get/import。
  - Verify: 运行 `python -m pytest tests/unit/python/test_asset_save.py tests/unit/python/test_asset_thumbnail.py -q` 按预期失败。测试覆盖对象/材质/集合便捷参数与 `id_type+name`、拒绝空/多选/未知/不可资产化；`save_core(args,target)` 只写显式 `SaveTarget`、不读 addon preferences 或 provider；`API.save` 未注册 provider 返回 `asset_library_unavailable` 且不写文件、provider 注册幂等且每次保存重新调用；目标 realpath 等于当前文件返回 `asset_path_invalid` 且不写；`os.link` 成功后 temp 被 unlink、库中无 `.tmp-*`；`os.link` 成功但 unlink `temp` 注入失败时目标保留不回滚、回执 `ok:true` 且顶层 `warnings` 含 `{code:"temp_cleanup_failed",message:<诊断>}`、扫描忽略 `.tmp-*`；`O_EXCL` 回退只替换自己预留目标；冲突后缀、后缀耗尽 `asset_exists_race`、可捕获失败清理 temp/预留且旧文件不变；成功回执 `thumbnail` 为对象 `{available,ms,reason?}`、`warnings` 可缺省；缩略图失败不回滚资产、空集合 `{available:false,reason:"empty_collection"}`、`thumbnail=false` 快速路径且不生成预览。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 2.4 【Green】实现 asset_save、原子落位、当前文件保护与缩略图保存
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/save.py`, `blender/python/dsh_blender_runtime/workflow/asset/thumbs.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（以及 2.1/2.2 的 ref/naming 作为只读依赖）, `config/py-versions.json`。
  - Out: 不实现 list/get/import/selftest；除给被保存 ID 标记资产元数据外不修改用户场景数据；不修改 host/UI。
  - Verify: 实现 D3/D6：`save_core(args,target)` 只写注入的 `SaveTarget`；`save.py` 提供 `register_target_provider/get_registered_provider`，`API.save` 无 provider 时返回 `asset_library_unavailable` 且不写文件；provider 注册幂等且每次保存重新读取；成功 hard-link 后立即 unlink temp，正常返回无残留；仅底层 unlink 失败时目标保持成功、顶层 `warnings` 含 `{code:"temp_cleanup_failed",message:<诊断>}`且不回滚（不写 `details.warnings`）；`os.replace` 回退不覆盖他人；零字节预留按 `readable:false/asset_invalid_file` 处理且后续后缀不覆盖；保存回执 thumbnail 对象形状正确。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。task 2.3 的 pytest 全部通过。

- [ ] 2.5 【Red】为文件库扫描与 asset_list 写失败单测与空壳
  - Scope: 仅测试与空壳：`tests/unit/python/test_asset_scan.py`, `blender/python/dsh_blender_runtime/workflow/asset/scan.py`（空壳签名）, `config/py-versions.json`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（仅 bump `__version__`）。
  - Out: 不测 current_file 之外实时 GUI 行为，不在 Red 写实现；不改 API 其他 op。
  - Verify: 运行 `python -m pytest tests/unit/python/test_asset_scan.py -q` 按预期失败。测试覆盖 dsh/user/essentials/all 来源与 `all` 不含 current_file；essentials 从 `system_resource("DATAFILES", path="assets")` 捆绑根发现并返回真实绝对路径；user 只接受已注册库名或根内绝对路径；跳过 `.tmp-*`、非 `.blend`、symlink、当前打开文件；损坏/零字节行 `readable:false` 与原因不拖垮整次；tags 为 AND、query/library/id_type 筛选；排序按 source/library/id_type/name 后分页；limit 默认50、1..200 越界/非整数与 offset 负值/非整数返回 `invalid_params`；refresh 仅接受布尔；列表 `thumbnail` 为字符串三态；查询不创建不存在的 DSH 库；`get` 的缩略图对象与临时 PNG 形状另见 2.7。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 2.6 【Green】实现文件库扫描与 asset_list
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/scan.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `blender/python/dsh_blender_runtime/workflow/asset/ref.py`（仅必要时加资源根/包含 helper）, `config/py-versions.json`。
  - Out: 不实现 current_file/get/import/selftest；不访问网络；不改 host/UI。
  - Verify: 实现 D4/D6 的 dsh/user/essentials/all 列表：`useUserConfig` 选择由调用方传参；resources 根从 Blender system_resource 推出；行内 `thumbnail` 三态；默认/边界参数校验；不 mkdir DSH 根；不污染真实库。task 2.5 pytest 全部通过。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 2.7 【Red】为 current_file 只读枚举与 asset_get 的元数据/缩略图对象/临时 PNG 写失败单测
  - Scope: 仅测试：`tests/unit/python/test_asset_current.py`（新）, `tests/unit/python/test_asset_get.py`。可加仅签名的 get 空壳 helper（在 2.6 的 `scan.py` 或 `api.py` 内，不含逻辑）；若确添加 helper/改动包内文件，还可在 `config/py-versions.json`、`blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（仅 bump `__version__`）同步冻结，未改包内文件则不动这两项。
  - Out: 不在 Red 写实现；不要求真实 GUI，可注入 fake bpy live data 与 fake preview；不改其他 op。
  - Verify: 运行 `python -m pytest tests/unit/python/test_asset_current.py tests/unit/python/test_asset_get.py -q` 按预期失败。测试覆盖 current_file 仅返回有 `asset_data` 的 live ID 且不改变 `bpy.data`/选择；asset_get 成功回执 `thumbnail:{available:true,ms?}`、`images:[绝对路径]` 最多一张 128×128 有效 PNG、不向 JSON 塞像素；预览缺失/不可读返回 `{available:false,reason:"missing"|"unreadable"}` 且不留下半写 PNG；临时文件位于 Python `tempfile.gettempdir()` 下的唯一名，不引用 host `paths.WIN_TMP`/`K.paths.WIN_TMP`；无会话判断不在 Python（由策略层负责）。若本任务新增 helper/改动包内文件，须 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0；未改包内文件则无需重生成。

- [ ] 2.8 【Green】实现 current_file 只读枚举与 asset_get（三态对象、临时 PNG）
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/scan.py`, `blender/python/dsh_blender_runtime/workflow/asset/thumbs.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `config/py-versions.json`。
  - Out: 不实现 import/selftest；不在 Python 做 host 会话 gate；不把像素数组放进回执；不按版本号预判。
  - Verify: 按 D4/D6 实现 current_file list/get 与文件引用 get：live 只读；Preview 读取 65536 floats 写唯一临时 PNG 到 Python OS temp，返回 Blender 绝对路径 `images:[path]`；失败清理半成品；thumbnail 对象形状与 list 字符串三态分离。task 2.7 pytest 全部通过。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 2.9 【Red】为 asset_import（append/link、集合、回滚、全有或全无、Essentials、current_file）写失败单测与空壳
  - Scope: 仅测试与空壳：`tests/unit/python/test_asset_import.py`, `blender/python/dsh_blender_runtime/workflow/asset/importer.py`（空壳签名）, `config/py-versions.json`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（仅 bump `__version__`）。
  - Out: 不写实现；不访问网络；不把 Essentials 当 not_local；不默认复制 current_file。
  - Verify: 运行 `python -m pytest tests/unit/python/test_asset_import.py -q` 按预期失败。测试覆盖 1–20 refs；外部默认 append（`linked:false`）、显式 link=true；集合连同子对象；名称冲突返回 `requestedName/actualNames/renamed/linked`；导入中失败按快照差集回滚本次全部新建数据块并返回 `asset_import_failed`；多资产任一失败全有或全无；current_file 返回 `{ok:true,status:"asset_already_in_scene",name,id_type}` 不产生 `.001`；本地 ref/文件不存在返回 `asset_not_found`、损坏 `asset_invalid_file`、实际版本失败 `asset_version_unsupported`，不得返回 `asset_not_local`；内置 Essentials（含以捆绑根解析、`library` 为 null 时按 `(id_type,name)` 解析）成功本地导入，不得仅因 `library:null`/`full_path` 为空误报 `asset_not_found`/`asset_not_local`；确实不存在返回 `asset_not_found`，多个候选歧义返回 `invalid_params`；ref 缺字段/未知 source 或 id_type 给 `invalid_params`；1–20 外 `asset_too_many`/参数错误。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 2.10 【Green】实现 asset_import 与回滚
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/importer.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, 必要时 `ref.py`（Essentials 捆绑根解析/唯一名称 helper）, `config/py-versions.json`。
  - Out: 不实现 selftest；不访问网络；不覆盖已有对象；不默认复制 current_file；不改 host/UI。
  - Verify: 实现 D7：外部文件 append/link、集合子对象、快照差集回滚、多资产全有或全无、实际名称映射；Essentials 走本地捆绑文件导入（4.2.23 实测第一文件 26 个 Hair 资产 + 1 个无 `asset_data` helper，即 27 个本地 node group；第二文件 1 个本地资产），library=null 时在捆绑根按 `(id_type,name)` 唯一解析，存在则成功且不误报缺失，确实不存在返回 `asset_not_found`，多个候选歧义返回 `invalid_params`；`asset_import` 不接收在线项、不返回 `asset_not_local`，本地文件缺失返回 `asset_not_found`。task 2.9 pytest 全部通过。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 2.11 【Red】为 asset_selftest 隔离/清理/结构化结果写失败单测与空壳
  - Scope: 仅测试与空壳：`tests/unit/python/test_asset_selftest.py`, `blender/python/dsh_blender_runtime/workflow/asset/selftest.py`（空壳签名）, `config/py-versions.json`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（仅 bump `__version__`）。
  - Out: 不在 Red 写实现；不依赖真实 GUI（可 fake 当前场景/库状态）；不写真实库。
  - Verify: 运行 `python -m pytest tests/unit/python/test_asset_selftest.py -q` 按预期失败。测试覆盖：自检只在隔离临时目录完成保存→查询→导入，不写真实库、不改当前场景对象/选择/文件；保存时直接传隔离临时 `SaveTarget` 给 `save_core`，不注册/不调用 preferences provider；结束后临时目录与自建文件被清理；成功返回结构化摘要（ok 与各步骤结果）；保存/导入任一步失败返回 `{ok:false,error,stage,hint}` 且不冒充成功、真实状态未变、临时产物清理；临时目录不可写/注入导入错误可构造。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 2.12 【Green】实现 asset_selftest 隔离闭环与清理
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/selftest.py`, `blender/python/dsh_blender_runtime/workflow/asset/api.py`, `blender/python/dsh_blender_runtime/workflow/asset/__init__.py`, `config/py-versions.json`。
  - Out: 不做异步后台自检；不写真实库/用户场景；不改其他 op 行为。
  - Verify: 按 spec R “asset_selftest 的隔离验证”实现：构造隔离临时 `SaveTarget` 直接调用与正式路径相同的 `save_core`/list/get/import 核心（不注册/不调用真实 provider、不读 preferences），完成保存→查询→导入闭环、清理自建临时文件、不污染真实库/场景/当前文件、成功/失败结构化摘要；task 2.11 pytest 全部通过；真实 4.2.23 native `asset_selftest` 不污染断言在 6.1 通过。另按 D10 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0。

- [ ] 3.1 【Red】为 Gateway 本地 asset 处理器、同步 headless 窄 port 与 ID 类型两侧契约写失败测试
  - Scope: 仅测试：`tests/unit/js/asset-local.test.ts`（新）, `tests/unit/js/contract/asset-id-types.test.ts`（新）。
  - Out: 不改 `runtime/core/plan/asset/`、`plan-dispatch.ts`、`assemble.ts`、`engine-surface` 等生产代码；不调真实 Blender（用注入 fake `runHeadless`）。
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/asset-local.test.ts tests/unit/js/contract/asset-id-types.test.ts` 按预期失败。测试覆盖：`localAssetOp(op,payload,{runHeadless,dshRoot})` 处理 `asset_help`（静态六 op 帮助，清单与生成投影一致且无未投影操作）与文件库 `asset_list`/`asset_get`、不处理 current_file（返回未命中）；脚本经 `K.api("workflow.asset")["dispatch"]` 并 `print("HEADLESS "+json)`；env `DSH_ASSET_ROOT` 为映射 dshRoot；`source user` 与 `source all` 都传 `useUserConfig:true,factoryStartup:false`（dsh 不强制）；默认 `timeoutMs:60000`；fake `runHeadless` 返回超时/缺 Blender/脚本错误/非法结果分别映射 `asset_query_timeout`（stage timeout）/可定位失败，不返回空列表；不调用 jobStart/headlessJob；id-types.ts 字面清单与 Python `ID_TYPE_COLLECTIONS` 同为 39 项且逐项一致（当前 TS 文件不存在/为空即失败）。

- [ ] 3.2 【Green】实现 Gateway 本地 asset 处理器、ID 类型镜像并注入同步 headless 窄 port
  - Scope: `runtime/core/plan/asset/index.ts`, `runtime/core/plan/asset/id-types.ts`, `runtime/core/plan-dispatch.ts`, `runtime/core/engine/assemble.ts`。
  - Out: 不在 TypeScript 重写扫描/保存/导入逻辑；不调用 `jobStart`/`headlessJob` 占队列；不新增 engine facade 导出/HTTP route；不改 Python asset 业务。
  - Verify: 实现 D1/D4：`localAssetOp` 窄 port 只依赖 `{runHeadless,dshRoot}`，`assemble.ts` 用延迟闭包/调整顺序注入 `createHeadlessRun(...).headless` 且 plan-dispatch 不直接 import 执行实现；`asset_help` 本地静态帮助；当 source 为 user 或 all 时都传 `useUserConfig:true,factoryStartup:false`（dsh/essentials 不强制），env 映射根；当前文件/未知 op 返回未命中交回 `planCallInner`；超时/错误映射符合 D4/D11。task 3.1 全部 vitest 通过；`node node_modules/vitest/vitest.mjs run tests/unit/js/engine-surface.test.ts` 通过。

- [ ] 3.3 【Red】为 host 下发 assets.root、addon settings→SessionFacts 与 headless 环境写失败测试
  - Scope: 仅测试：`tests/integration/js/settings-channel.test.ts`, `tests/unit/python/test_session_facts.py`, `tests/unit/python/test_addon_session_settings.py`, `tests/unit/python/test_addon_settings.py`。
  - Out: 不改 `runtime/transport/settings.ts`、`runtime/home.ts`、addon `session/settings.py`、`kernel/facts.py`；不 bump addon 版本；不修改 prefs（4.1）。
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/integration/js/settings-channel.test.ts` 与 `python -m pytest tests/unit/python/test_session_facts.py tests/unit/python/test_addon_session_settings.py tests/unit/python/test_addon_settings.py -q`，新断言在实现前按预期失败。测试覆盖：`buildSettings(runtime).settings.assets.root === runtime.paths.toBlenderPath(path.join(getHome(),"assets"))`（显式 home 与 profile 私有 home 各一，`DSH_BLENDER_SHARED_HOME` 不改它）；addon `apply_payload` 接受合法 `assets`、`ack.applied` 含 assets、`_sync_facts` 经 `apply_session` 更新 `facts.current().assets_root`，热更新后通过 current 可见（不依赖 install 时 `K.facts` 快照）；`apply_payload` 对 `assets.root` 空/非法形状整包拒绝（不改旧 ack 语义）；`from_environment({DSH_ASSET_ROOT:root})`/`apply_session(assets=...)` 得出同一 `assets_root`；缺省为空字符串且不读 `DSH_BLENDER_HOME`/`DSH_HOME` 推导。

- [ ] 3.4 【Green】实现 buildSettings 下发 assets.root、addon 消费与 SessionFacts/headless 环境读取
  - Scope: `runtime/transport/settings.ts`, `runtime/home.ts`（仅在必要时导出既有 getHome，不改解析与 HOME_LAYOUT_DIRS）, `blender/addon/dsh_blender_bridge/session/settings.py`, `blender/python/dsh_blender_runtime/kernel/facts.py`。
  - Out: 不改 home 解析优先级、HOME_LAYOUT_DIRS 或 legacy 行为；不在 addon/Python 重读 host home 变量；不改 addon preferences（4.2）；不 bump 版本（4.8）。
  - Verify: 按 D2/D10：host 以 `toBlenderPath(join(getHome(),"assets"))` 生成 `settings.assets.root`；addon 连接线程校验绝对路径并接受、在 `_sync_facts` 经 `apply_session` 更新 `facts.current().assets_root`（workflow 只读 current，不读陈旧 K.facts 快照）；`from_environment` 从 env 记录/`DSH_ASSET_ROOT` 得 assets_root（缺省空）且不重新 join home。task 3.3 全部测试通过；`node scripts/gen.mjs --check` 退出 0。

- [ ] 3.5 【Red】为 host `asset_get` 默认附图 1 张与无条件清理临时 PNG 写失败测试
  - Scope: 仅测试：`tests/unit/js/plan-response-asset.test.ts`（新）。
  - Out: 不改 `src/tools/op/plan-response.ts` 或 `src/utils/image.ts`；不调真实 Blender；不改其他 op 默认 attachments。
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/plan-response-asset.test.ts` 按预期失败。测试用真实临时文件与 mock/真实 image helper 断言：`finishPlanResponse(ctx,"asset_get",res,args)` 默认 `attachWanted`（即使不传 `attach_images`）调用 `attachPaths` 时 max=1；成功/读文件失败/saveImage 失败/显式 `attach_images:false` 且 res.images 有有效临时 PNG/无 images 各情形，`asset_get` 返回的临时路径都被 best-effort unlink；删除失败只记诊断、回执仍成功/不改已附图；Windows 形态路径经 toWslPath 可删；其他 op 默认仍 max=2，不受影响。

- [ ] 3.6 【Green】实现 asset_get 默认附图、max=1 与 finally 清理
  - Scope: `src/tools/op/plan-response.ts`, `src/utils/image.ts`。
  - Out: 不把像素塞 JSON；不改其他 op 默认附图集合与 max=2；不改变 planImagePaths 对已有 `{path|crop|out|file}` 的读取语义；不依赖 Python/host 误引用 paths.WIN_TMP。
  - Verify: 按 D6：对 asset_get 在决定 attachWanted 前记录 `planImagePaths(res)` 的临时路径，try/finally 中无论是否附图、成功/失败/跳过均 best-effort unlink（toWslPath 映射）；清理失败只诊断；其他 op 保持 max=2。task 3.5 vitest 全部通过。

- [ ] 3.7 【Red】为 `runtime/selectionstore.ts` 的 kind=asset 严格校验写失败测试
  - Scope: 仅测试：`tests/unit/js/selection-asset.test.ts`（新），必要时仅追加回归用例到 `tests/integration/js/selection-store.test.ts`, `tests/integration/js/host-selection.test.ts`。
  - Out: 不改 `runtime/selectionstore.ts` 或 HTTP routes；不删除/放宽旧 objects/collection 测试；不校验/保存 sourceVersion/thumbnail/像素。
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/selection-asset.test.ts tests/integration/js/selection-store.test.ts tests/integration/js/host-selection.test.ts` 按预期失败。测试覆盖合法 asset refs 1–20、四 source、id_type 属于 host 39 类型清单、name 非空≤200、library null 或≤500 且 dsh/user 必须非空绝对路径形态（含 Windows 盘符与 POSIX 形态）、可选 tags 类型/每项≤100/最多20/去重；空数组/21 个/未知 source/非法 id_type/非法字段整条 `put` 返回 `{ok:false,error:"invalid_asset_selection"}` 且 seq 不前进；HTTP `POST /host/selection` 返回结构化 400；合法载荷 snapshot 的 kind=asset、count/names 由清洗后的 assets 派生且无像素/缩略图字段；旧 objects/collection 截断/空选中语义不回归。

- [ ] 3.8 【Green】实现 selectionstore 的 asset 严格校验分支
  - Scope: `runtime/selectionstore.ts`, `src/surfaces/core/selection.ts`（仅共享类型声明若需要）。
  - Out: 不改变 objects/collection 消毒/接收、count/names/truncated 语义；不新增 route；不保存 sourceVersion/thumbnail/原始像素；不改 Web/TUI 文案（3.10）。
  - Verify: 按 D9 增加 `SanitizedSelection.kind: "objects"|"collection"|"asset"` 与 assets 字段，合法 asset 整条清洗并派生 count/names，非法返回 `{ok:false,error:"invalid_asset_selection"}` 供 HTTP 映射 400；旧类型行为保持。task 3.7 vitest 全部通过。

- [ ] 3.9 【Red】为共享 asset 草稿文本与 TUI chip title 写失败测试
  - Scope: 仅测试：`tests/unit/js/asset-selection-text.test.ts`（新），必要时追加回归到 `tests/integration/js/tui-selection.test.ts`, `tests/integration/js/client-selection-notice.test.ts`。
  - Out: 不改 `src/surfaces/core/selection.ts`, `src/tui/selection.ts`, `src/surfaces/web/data/selection.ts`；不改 wire 结构；不触碰 SelectionEvent future。
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/asset-selection-text.test.ts tests/integration/js/tui-selection.test.ts tests/integration/js/client-selection-notice.test.ts` 按预期失败。测试覆盖 `selectionMessageText` 对 kind=asset 生成含来源标签、名称、数量与导入提示的文本；四个 source 可区分；两件以上显示数量；Web 与 TUI 文本一致且来自同一共享函数（不可各写一份不同文案）；TUI `selectionChipTitle` 对 asset 单件带名称/来源、多件带数量；旧 objects/collection/sub 文本保持不变。

- [ ] 3.10 【Green】实现共享 asset 草稿文本与 TUI chip title 分支
  - Scope: `src/surfaces/core/selection.ts`, `src/tui/selection.ts`, `src/surfaces/web/data/selection.ts`。
  - Out: 不在 Web/TUI 各写一份 asset 文案；不改 selection wire 结构或 selectionstore 校验；不新增 route。
  - Verify: 按 D9 添加 asset 分支与来源标签/导入提示，Web 继续调用共享 `selectionMessageText`，TUI chip title 加 asset 分支；旧文本完全不变。task 3.9 全部 vitest 通过。

- [ ] 4.1 【Red】为 addon 资产库偏好、默认库懒创建/注册与错误写失败单测
  - Scope: 仅测试：`tests/unit/python/test_addon_asset_prefs.py`（新）。
  - Out: 不改 `blender/addon/dsh_blender_bridge/ui/preferences.py`；不在 addon 读取 home 环境变量或重写 home 解析；不实现面板（4.5）。
  - Verify: 运行 `python -m pytest tests/unit/python/test_addon_asset_prefs.py -q` 按预期失败。测试用 fake bpy/preferences/facts 覆盖 D2 判定表：`asset_library_name` 默认 `DSH Assets`、`asset_subfolder` 默认空；subfolder 拒绝绝对路径、`..`、目录穿越；① 同名已注册且可写库存在（DSH 根下或外部）→直接使用它的目录、不创建/不注册库根，source 分别 `dsh`/`user`，`libraryRoot` 始终是注册库根、`libraryDir=join(libraryRoot,subfolder)` 只拼一次；`ensure=False`/只读 `resolved_library_path` 不创建任何目录；`ensure=True` 仅在真实保存时于已注册可写库根下按需创建合法的非空 subfolder（含尚不存在的相对父目录），不调用 `asset_library_add`、不把 subfolder 注册为库根；子目录已存在但不可写→`asset_library_readonly`，已存在同名文件等无法创建子目录→`asset_library_unavailable` 且清理本次失败创建的空子目录，均不写资产文件/不注册/不改偏好；② 同名未注册且库名仍为默认 `DSH Assets` → `ensure=False` 的 `resolved_library_path`/resolver 只读返回预览，不 mkdir/不注册；仅 `ensure=True` 才在 `facts.current().assets_root`（注入事实根）创建库根与 `join(assets_root,subfolder)` 子目录，调用 `bpy.ops.preferences.asset_library_add(directory=assets_root)` 注册库根恰好一次（不把 subfolder 当注册目录），返回 `SaveTarget{libraryName:"DSH Assets",libraryRoot:assets_root,subfolder,libraryDir:join(assets_root,subfolder),source:"dsh"}`，非空 subfolder 只拼一次；③ 非默认库名且未注册 → ensure=False/True 都不 mkdir/不注册/不写，返回 `asset_library_unavailable`；同名已注册库只读/不可写或默认库根/目标不可写→`asset_library_readonly`；`ensure=True` 无法创建默认库根或所需子目录→`asset_library_unavailable` 且不注册；`assets_root` 为空/不可写给结构化错误；fake runtime 验证 `execute_code` 在 exec 前幂等注册 provider 闭包，provider 每次调用读取当前 preferences 并经 resolver(ensure=True) 取目标；不修改真实偏好文件。

- [ ] 4.2 【Green】实现 addon 资产库偏好、SaveTarget resolver 与 GUI 执行入口 provider 注入
  - Scope: `blender/addon/dsh_blender_bridge/ui/preferences.py`, `blender/addon/dsh_blender_bridge/commands/core/__init__.py`。
  - Out: 不新增 host 配置键；不在 addon 读取 home 环境变量或重写解析；runtime 不 import addon；不实现面板/发送（4.3–4.6）；不改 addon 版本（4.8）；`ensure=False` 不创建目录；同名已注册库或只读/失败路径不调用 `asset_library_add`。
  - Verify: 按 D2 判定表①②③实现偏好字段、subfolder 校验、只读 `resolved_library_path` 与 `resolve_asset_save_target(context, ensure=False/True)`：同名已注册且可写库直接用目录不注册（DSH 根下 `dsh`、外部 `user`），`libraryRoot` 始终是注册库根；`ensure=False` 只读计算且不创建任何目录；`ensure=True` 仅在真实保存时于已注册可写库根下按需创建合法非空 subfolder（含相对父目录），不调用 `asset_library_add`、不把 subfolder 注册为库根、`libraryDir` 只拼一次；同名库已注册但只读/不可写或目标子目录已存在但不可写→`asset_library_readonly`；非默认库名且未注册→`asset_library_unavailable` 且不 mkdir/注册/写；`ensure=True` 无法创建所需库根/子目录→`asset_library_unavailable` 且不注册；失败均不写资产、不改偏好并清理本次失败创建的空子目录；仅同名未注册且库名仍为默认 `DSH Assets` 时，`ensure=True` 才创建 `assets_root` 与目标 `subfolder` 并用 `asset_library_add(directory=assets_root)` 注册库根一次；`commands/core/__init__.py execute_code` 在 exec 前幂等注册 provider 到 `workflow.asset.save.register_target_provider`，provider 闭包每次保存用最新 context/preferences 调 resolver(ensure=True)；未安装 runtime 时跳过注册且 asset_save 得到 `asset_library_unavailable`。task 4.1 pytest 全部通过；`python -m pytest tests/unit/python/test_addon_asset_prefs.py -q` 退出 0。

- [ ] 4.3 【Red】为 addon asset payload builder/sender 的 refs、来源分类、1–20 与既有 POST 复用写失败单测
  - Scope: 仅测试：`tests/unit/python/test_addon_asset_selection.py`（新）。
  - Out: 不改 `blender/addon/dsh_blender_bridge/commands/selection.py`；不新增 `protocol/commands.py` wire 命令/HTTP route；不复制扫描/导入逻辑；不发送 sourceVersion/thumbnail/像素。
  - Verify: 运行 `python -m pytest tests/unit/python/test_addon_asset_selection.py -q` 按预期失败。测试用 fake AssetRepresentation 与 mock `requests.post` 覆盖：从选中表示提取 name/id_type/library/source；来源分类顺序 dsh（对 `facts.current().assets_root` realpath 包含）→ current_file → Essentials → 其余 user；Essentials 为内置时 source=essentials（full_path 空时 library 可为 null）；按选中顺序去重、活动资产排第一（若可取到）；校验 1–20；在线/未下载或确无本地副本的 fake AssetRepresentation（单独或与本地项混合）使 builder/sender 返回 `{ok:false,error:"asset_not_local",stage:"selection"}`，不归为 user、不 POST、不发送部分载荷；返回含通用 envelope 与 `selection.kind="asset"`, `count`, `names`, `assets`（仅 refs+可选 tags）的 payload；`send_asset_to_dsh` 复用 `_post_selection_payload` 向 `gateway_http_url()+"/host/selection"` POST，返回映射成功/失败；0/21 个结构化拒绝且不发请求；不读取/发送 sourceVersion/thumbnail/像素。

- [ ] 4.4 【Green】实现 addon asset payload builder/sender 并复用现有选择 POST
  - Scope: `blender/addon/dsh_blender_bridge/commands/selection.py`。
  - Out: 不新增 wire command/HTTP route；不修改 panel/operator（4.5–4.6）；不在 commands 复制保存/导入/缩略图逻辑；不发送 sourceVersion/thumbnail/原始像素。
  - Verify: 按 D8/D9 实现 `build_asset_payload(selected_assets, include_current_command=True)` 与 `send_asset_to_dsh(selected_assets, timeout=3.0)`，保留现有 objects/collection builder 行为；来源分类与 D7 一致：四类本地来源中内置 Essentials 不被归为在线/not_local，AssetRepresentation 提供的本地路径若存在则保留，否则 null；`build_asset_payload` 在 POST 前对任一在线/未下载或确无本地副本的选中项返回 `ok:false,error:"asset_not_local",stage:"selection"`，`send_asset_to_dsh` 不 POST、不发送部分载荷、不改写为 user；POST 复用 `_post_selection_payload`。task 4.3 pytest 全部通过。

- [ ] 4.5 【Red】为 Asset Browser 面板、发送 operator 与注册/注销写失败测试
  - Scope: 仅测试：`tests/unit/python/test_addon_asset_panel.py`（新）, `tests/unit/python/test_addon_registration.py`。
  - Out: 不改 `ui/operators.py`, `ui/panels/__init__.py`, `registration.py` 或新增面板文件；不把面板做成保存/导入入口；不依赖真实 GUI（fake context/area）。
  - Verify: 运行 `python -m pytest tests/unit/python/test_addon_asset_panel.py tests/unit/python/test_addon_registration.py -q` 按预期失败。测试覆盖：新面板位于 Asset Browser 工具侧栏的 `DSH Assets`（FILE_BROWSER/TOOL_PROPS）；draw 使用 `context.selected_assets`（不按来源过滤，不依赖单独 context.asset）；显示 name/id_type/来源/文件与多选数量；0 空态且发送禁用不抛；1–20 启用发送；21+ 禁用并显示/提示最多 20 个，不截断不静默丢弃；draw 异常被捕获写错误标签；侧栏只读不写场景/不改选择/不生成缩略图/不解析版本；发送 operator poll 检查 1–20、execute 调 sender 并 report 成功/失败；注册与注销路径都包含新面板/operator；面板/包不 import `integrations`。

- [ ] 4.6 【Green】实现 Asset Browser 面板、发送 operator 与注册/注销挂载
  - Scope: `blender/addon/dsh_blender_bridge/ui/panels/asset_browser.py`, `blender/addon/dsh_blender_bridge/ui/panels/__init__.py`, `blender/addon/dsh_blender_bridge/ui/operators.py`, `blender/addon/dsh_blender_bridge/registration.py`。
  - Out: 不在面板执行保存/导入/缩略图/版本读取；不按来源过滤；不依赖 context.asset 作为唯一来源；不新增 wire command；不改 addon 版本（4.8）。不运行或修改依赖 committed zip 的 `tests/integration/python/test_addon_packaging.py`（4.7 预期、4.8 重建后验证）。
  - Verify: 按 D8 实现面板/operator/registration，复用 4.4 sender；不 import integrations；`python -m pytest tests/unit/python/test_addon_asset_panel.py tests/unit/python/test_addon_registration.py -q` 全部通过；`npm run check:python-imports` 退出 0。

- [ ] 4.7 【Red】为 addon 2.2.0 版本、minimumVersion、protocol 13、打包与存量活跃版本/提示期望写失败测试
  - Scope: 仅测试与共享 fake：`tests/unit/js/addon-version.test.ts`, `tests/contract/addon-fixture.test.ts`, `tests/e2e/addon_extension_install.mjs`, `tests/integration/python/test_addon_packaging.py`, `tests/helpers/fake-addon.mjs`, `tests/helpers/fake-ws-addon.mjs`, `tests/contract/python/test_addon_manifest.py`, `tests/e2e/blender/package_check.py`, `tests/integration/js/contract/gateway-addon-boundary.test.ts`, `tests/integration/js/contract/release-consistency.test.ts`, `tests/integration/js/gateway-addon-channel.test.ts`, `tests/integration/js/gateway-connection-errors.test.ts`, `tests/integration/js/host-scene-items.test.ts`, `tests/integration/js/tui-footer.test.ts`, `tests/integration/python/test_addon_protocol_frames.py`, `tests/unit/js/contract/addon-pack.test.ts`, `tests/unit/js/contract/doctor-handshake.test.ts`, `tests/unit/js/contract/extension-publish.test.ts`, `tests/unit/python/test_addon_discovery.py`。
  - Out: 不 bump `protocol.json`/manifest、不重建 zip、不改生产源码/`contracts/source/errors.json`/生成物或 docs/golden；不改 legacy 2.1.0 fixture。只把“代表当前 addon/当前错误提示”的测试与 fake 期望改为 2.2.0（或从生成常量/实际 manifest 派生）；故意模拟旧 addon 被拒、历史迁移与模块自身版本 fixture 的旧值保留并注明。
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/addon-version.test.ts tests/contract/addon-fixture.test.ts`，测试期望 `addon.version` 与 `minimumVersion` 均为 `2.2.0`、manifest 2.2.0、protocol 仍 13、legacy fixture 仍2.1.0；实现前因仍为2.1.1按预期失败并记录断言。同时更新 `tests/integration/python/test_addon_packaging.py` 的打包期望：`EXPECTED_PACKAGE_FILES` 加入新面板 `ui/panels/asset_browser.py`（91→92 个 `.py`，zip 条目94→95），manifest `version` 与 `ADDON_VERSION` 期望改2.2.0；运行 `python -m pytest -o addopts= tests/integration/python/test_addon_packaging.py -q` 按预期失败——源码布局断言通过，但 committed zip 仍是旧版本/缺新文件、`names == _package_entries()`、bytes 对拍与版本断言失败，证明确实依赖4.8重建。同时更新共享 fake 与存量版本测试：`fake-ws-addon.mjs` 默认握手版本、`fake-addon.mjs` 的 get_addon_info 当前版本改为2.2.0；`gateway-addon-channel.test.ts`、`gateway-addon-boundary.test.ts`、`host-scene-items.test.ts`、`tui-footer.test.ts` 中用于成功握手/当前 addon 的 2.1.1 改2.2.0（刻意测试低版本拒绝的输入保留旧值并写清意图）。把 `test_addon_manifest.py:18,30`、`package_check.py:58`、`addon-pack.test.ts:35`、`extension-publish.test.ts:23` 的当前 manifest/ADDON_VERSION 期望改2.2.0；把 `doctor-handshake.test.ts:50`、`gateway-connection-errors.test.ts:55` 的升级提示期望改2.2.0；`test_addon_protocol_frames.py:168` 的当前握手版本改2.2.0；`test_addon_discovery.py` 若 fixture 只代表当前连接则同步2.2.0。`release-consistency.test.ts:29-31` 的活跃文档行版本必须改为2.2.0（不再固定寻找2.1.1），负向漂移用例改2.1.0或明确旧值。运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/addon-version.test.ts tests/contract/addon-fixture.test.ts tests/integration/js/contract/release-consistency.test.ts tests/integration/js/contract/gateway-addon-boundary.test.ts tests/unit/js/contract/addon-pack.test.ts tests/unit/js/contract/extension-publish.test.ts tests/unit/js/contract/doctor-handshake.test.ts` 时，新增的2.2.0活跃文档/manifest/提示断言在4.8前按预期失败；运行 `python -m pytest -o addopts= tests/contract/python/test_addon_manifest.py tests/integration/python/test_addon_protocol_frames.py tests/integration/python/test_addon_packaging.py -q` 时当前版本/manifest/zip断言按预期失败。记录失败断言；并非每个更新的兼容性用例都必须在4.8前失败。

- [ ] 4.8 【Green】升 addon 到 2.2.0、重建确定性 zip，并同步运行时诊断、错误目录、活跃文档/版本化 docs golden
  - Scope: `contracts/source/protocol.json`, `blender/addon/dsh_blender_bridge/blender_manifest.toml`, `runtime/transport/gateway-schema.generated.ts`, `blender/addon/dsh_blender_bridge/gateway_schema.py`, `blender/addon/dsh_blender_bridge/generated/settings_schema.py`, `blender/addon/dsh_blender_bridge.zip`, `contracts/derived/counts.json`, `tests/fixtures/public-contract.json`, `tests/fixtures/docs-generated.golden.json`, `README.md`, `docs/zh/README.md`, `docs/architecture.md`, `AGENTS.md`, `llms.txt`。另把本轮版本提升实际影响的存量消费者纳入同一 Scope：`runtime/transport/addon-handshake.ts`, `runtime/transport/addon-handshake-host.ts`, `runtime/transport/settings.ts`, `runtime/core/engine/lifecycle.ts`, `runtime/core/engine-api/doctor-addon.ts`, `runtime/core/sessions/attach.ts`, `runtime/core/sessions/virtual-gui.ts`, `runtime/launch/resolve.ts`, `contracts/source/errors.json`, `shared/protocol/failure-codes.generated.ts`, `docs/操作教程.md`, `docs/配置参考.md`, `docs/DSH-更新适配.md`, `docs/部署SOP.md`, `docs/给第三方的安装清单.md`, `skills/blender-modeling/SKILL.md`。
  - Out: 不改 protocol 13、不改 `protocol/commands.py` 的 25/26 计数、不改 legacy 2.1.0 fixture、不手改生成 zip/schema/golden（由脚本/构建与生成结果更新）；不提前做 5.1 的非版本化文档叙述。只更新上述活跃文档的当前 addon 版本引用与错误提示，不改历史迁移记录，也不提前做5.1的资产库非版本化叙述。
  - Verify: `protocol.json` 的 addon.version/minimumVersion=2.2.0、protocol 仍13；manifest version=2.2.0；`node scripts/gen.mjs && node scripts/gen.mjs --check` 退出0且 `counts.json.addonVersion==="2.2.0"`；更新版本派生文档块后 `tests/fixtures/docs-generated.golden.json` 同步为 2.2.0（由生成结果更新）；`npm run build:extension` 退出0，记录 zip SHA-256 后再次 `npm run build:extension` 并断言两次哈希相同（确定性构建），`npm run check:extension` 退出0且 zip 含新面板/偏好/设置 schema；运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/addon-version.test.ts tests/contract/addon-fixture.test.ts tests/unit/js/contract/docs-generated.test.ts tests/unit/js/contract/agents-doc.test.ts` 全部通过。重建并生成后运行 `python -m pytest -o addopts= tests/integration/python/test_addon_packaging.py -q` 退出0（92个 `.py`、zip95条目、bytes等于源码、manifest/ADDON_VERSION为2.2.0且安装注册通过）。全量核对版本传播：上述 runtime 8 个源码文件与 `contracts/source/errors.json` 中面向用户/可执行的当前 addon 升级提示、最低安装版本全部为2.2.0（模块自身版本号、protocol13、历史说明不改），`node scripts/gen.mjs --check` 退出0且生成物 `shared/protocol/failure-codes.generated.ts` 与源一致；`node scripts/checks/release-consistency.mjs` 退出0，ACTIVE_DOCS 中所有当前 addon 引用为2.2.0且历史文件不被误改；运行 `node node_modules/vitest/vitest.mjs run tests/integration/js/contract/release-consistency.test.ts tests/integration/js/contract/gateway-addon-boundary.test.ts tests/integration/js/gateway-addon-channel.test.ts tests/integration/js/gateway-connection-errors.test.ts tests/integration/js/host-scene-items.test.ts tests/integration/js/tui-footer.test.ts tests/unit/js/contract/doctor-handshake.test.ts tests/unit/js/contract/addon-pack.test.ts tests/unit/js/contract/extension-publish.test.ts` 全部通过；运行 `python -m pytest -o addopts= tests/contract/python/test_addon_manifest.py tests/integration/python/test_addon_protocol_frames.py tests/integration/python/test_addon_packaging.py tests/unit/python/test_addon_discovery.py -q` 退出0。

- [ ] 5.1 【Sync】更新架构、配置、教程、README/CHANGELOG、行为矩阵，并复核硬编码计数/版本（TDD N/A）
  - Scope: `docs/architecture.md`, `docs/配置参考.md`, `docs/操作教程.md`, `README.md`, `docs/zh/README.md`, `AGENTS.md`, `llms.txt`, `CHANGELOG.md`, `tests/BEHAVIOR_MATRIX.md`, `tests/BEHAVIOR_MATRIX.json`, `tests/unit/js/contract/agents-doc.test.ts`, `tests/unit/js/contract/docs-generated.test.ts`, `tests/unit/js/contract/single-source.test.ts`, `scripts/sync_counts.mjs`。
  - Out: 非运行时行为任务，TDD N/A（以文档/矩阵校验替代）；不改生产代码；不伪造未运行的跨版本/GUI 结果；不删除既有行为矩阵行；不手改 `docs-generated.golden.json`（计数/版本块已由 1.6、4.8 负责并已有测试）。
  - Verify: 文档写明 asset 六 op、`AssetRef`/四来源、39 类型（真实核对口径见 1.1/6.1）、Essentials 是本地可导入（4.2.23 实测；`asset_not_local` 仅 addon 发送边界对在线/未下载项返回，不用于内置 Essentials/`asset_import`）、Windows 文件名清理规则、unlink 失败的 `warnings` 对象 `{code:"temp_cleanup_failed",message}` 成功态、选择 `kind=asset`、37 families/246 ops、addon 2.2.0/protocol 13、`assets.root` 下发与 profile 私有 home、用户选择的外部库保存归属、SaveTarget provider seam、无 host `assetLibraryDir`、op-policy session-free/current-file 规则+dry_run 不绕过、headless 查询与临时 PNG/清理、asset selftest 隔离；行为矩阵覆盖新 family/ops/选择/设置/清理并 `planned=0`；`npm run test:matrix` 退出0；`node scripts/check-doc-paths.mjs --enforce` 退出0；`node node_modules/vitest/vitest.mjs run tests/unit/js/contract/agents-doc.test.ts tests/unit/js/contract/docs-generated.test.ts tests/unit/js/contract/single-source.test.ts` 通过；grep `\b240\b`、`36 famil`、`assetLibraryDir` 等无过时生产文案（历史/迁移说明须注明）。文档同步后再运行 `node scripts/checks/release-consistency.mjs` 退出0，保持活跃教程/配置等 addon 当前版本为2.2.0、protocol 13，历史迁移说明不冒充当前版本。

- [ ] 6.1 【验收】在 Blender 4.2.23 LTS 运行 asset headless native E2E 并记录完整通过证据
  - Scope: 仅验证记录：`local-workspace/asset-revision/acceptance/headless-4.2.23.md`（不改生产/测试代码；若测试断言有缺陷回到 1.1 的 Red 任务修）。
  - Out: 不改生产代码来迁就测试；不把 GUI 场景算作 headless 通过；不声称 4.5/5.2 由此覆盖；不跳过/放宽失败断言。
  - Verify: `DSH_BLENDER_EXE` 指向已确认的 Blender 4.2.23 LTS，运行 `python -m pytest -o addopts= -m "blender and not gui" tests/e2e/blender/test_native_e2e.py -q -k asset` 退出0；报告含 asset 场景全部通过，至少覆盖 1.1 列出的保存/重开/同名 -2/名称映射/集合子对象/非对象 ID/失败清理与回滚/空集合缩略图/成功保存与 unlink 失败 warning/Windows 保留名（含带扩展的 `nul.txt`）与非法字符文件名真实保存重开/Essentials 本地导入/current_file 已存在不复制/selftest 不污染；必跑 `ID_TYPE_COLLECTIONS` 39 项真实 4.2.23 全表核对并记录每个声明集合存在、可标记资产与任何不支持项；若不符只记录差异清单并交回 task 6.1a 统一修正，不在本任务修改代码/测试或放宽断言；记录 Blender 版本、命令、日期、关键断言与日志路径。

- [ ] 6.1a 【修正】ID 类型表实测差异统一修正（仅当 6.1 记录不符时触发；失败的 6.1 真实探针即红测）
  - Scope: `blender/python/dsh_blender_runtime/workflow/asset/ref.py`, `runtime/core/plan/asset/id-types.ts`, `tests/unit/python/test_asset_ref.py`, `tests/unit/js/contract/asset-id-types.test.ts`, `docs/architecture.md`, `docs/操作教程.md`, `docs/配置参考.md`, `README.md`, `docs/zh/README.md`, `AGENTS.md`, `llms.txt`, `CHANGELOG.md`, `tests/BEHAVIOR_MATRIX.md`, `tests/BEHAVIOR_MATRIX.json`（仅其中实际描述 39 类型/映射的段落）；仅触发时还可在 `config/py-versions.json`、`blender/python/dsh_blender_runtime/workflow/asset/__init__.py`（仅 bump `__version__`）同步冻结。
  - Out: 不改变资产 API、保存/导入行为或其他 ID 类型；不放宽真实探针对拍或把不支持集合伪造为通过；6.1 未发现差异时不执行本任务、不改任何文件；不扩大修改到实现代码或生成器。
  - Verify: 按 6.1 的 Blender 4.2.23 实测差异清单，把 `ID_TYPE_COLLECTIONS`、TS 镜像、Python/TS 测试期望与受影响文档/矩阵统一更新为实测事实（实际数量不再假定为 39）；运行 `python -m pytest tests/unit/python/test_asset_ref.py tests/unit/python/test_asset_naming.py -q`、`node node_modules/vitest/vitest.mjs run tests/unit/js/contract/asset-id-types.test.ts` 退出0，重新在 4.2.23 运行 6.1 的 asset native 全表探针退出0；受影响 docs/矩阵校验通过；验收记录列出差异前后、更新文件与重跑日志。触发时还须 bump `workflow.asset.__version__` 并运行 `node scripts/gen-py-versions.mjs && node scripts/gen-py-versions.mjs --check` 退出0；若核对确认原表正确，只在 6.1 记录无差异，不触发本任务、也不改上述版本/冻结文件。

- [ ] 6.2 【验收】运行跨库、当前文件与会话门集成/真实 E2E，并记录结果
  - Scope: 仅验证记录：`local-workspace/asset-revision/acceptance/cross-source-gates.md`（不改生产/测试代码；测试缺陷回 1.1 或对应 Red task）。
  - Out: 不修改 op-policy 语义来迁就测试；不把 current_file 查询改成 headless 扫描；不访问网络；不用未运行项冒充通过。
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/integration/js/asset-library-flow.test.ts tests/unit/js/asset-local.test.ts` 全部通过；在 4.2.23 上 asset native 的跨库/current_file 场景通过；记录断言证据：dsh/user/essentials/current_file 四来源查询与导入（Essentials 本地导入成功；本地文件缺失 `asset_not_found`；在线/未下载项在 addon 发送边界返回 `asset_not_local` 且不 POST/不写选择存储，不进入 importer）；current_file 导入 `asset_already_in_scene` 无 `.001`；无会话 current_file list/get（含 dry_run=true）会话门 `session_required` 且不启 headless；无会话 dsh/all/help 成功且 all 包含注册用户库；持写租约时文件库只读不拒；asset_save/import/selftest 无会话/无授权被拒。

- [ ] 6.3 【验收】在可用 GUI Blender 上运行 Asset Browser 面板与选择草稿真实验收
  - Scope: 仅验证记录：`local-workspace/asset-revision/acceptance/gui-asset-browser.md`（不改生产代码；GUI 测试缺陷回 1.2 Red 任务）。
  - Out: 不做 5.3 专项适配、不做大库性能基准；不把面板变成保存/导入入口；无可用 GUI 时只记录未运行，不标通过。
  - Verify: 在可用 GUI Blender（基线 4.2.23）运行 `python -m pytest -o addopts= -m gui tests/e2e/gui/test_native_gui.py -q -k asset_browser` 退出0并记录版本与日志；证据覆盖 Asset Browser 选中 0/1/20/21 个真实资产的面板空态/可发送/禁用提示/不抛异常；DSH/用户库/Essentials/当前文件均显示并可发送；点击发送后 `/host/selection/latest` 得到 kind=asset、1–20 refs；DSH/TUI/Web 草稿文本出现对应引用与来源/导入提示；面板 draw/发送不修改场景、选择、资产缩略图或版本；记录每项观察结果与数量。

- [ ] 6.4 【矩阵】按可用 Blender 4.5.16 / 5.2.4 复验跨版本读取并写入实测矩阵
  - Scope: `docs/操作教程.md`（仅资产库限制/版本矩阵段；验证记录 `local-workspace/asset-revision/acceptance/cross-version.md`）。
  - Out: 不按版本号预判、不自动降级/重存、不改写原始测试资产、不把未测版本写成通过、不改生产代码。
  - Verify: 在 4.2.23 上 `python -m pytest tests/unit/python/test_asset_naming.py -q` 与 asset native 覆盖 4.2/5.2 头解析/非法头通过；若本机有 `/d/Program Files/Blender Foundation/Blender 4.5/blender.exe` 4.5.16 与 `Blender 5.2/blender.exe` 5.2.4，分别用 `DSH_BLENDER_EXE=<path>` 运行 asset native 跨版本场景：4.2 实读 5.2 资产失败返回 `asset_version_unsupported`（含 path/sourceVersion/currentVersion/hint，不暴露底层“不是 blend 文件”），4.5 实际读取成功并保留来源版本；将日期、Blender 版本、场景、实际输出、通过/失败/未测写入教程矩阵；当前已安装路径存在但真实读跨版本结果以本次输出为准。

- [ ] 6.5 【验证】运行完整构建、门禁与安装冒烟，失败回到 owning task
  - Scope: 无新增功能文件；仅验证运行与 `local-workspace/asset-revision/acceptance/gate.md` 记录；失败修改必须回到对应 owning task，不在本任务修复功能。
  - Out: 不跳过失败、不放宽断言、不手改生成物/zip 规避检查；不新增功能代码；不接受 exit 未检查的命令。
  - Verify: `node scripts/gen.mjs --check` 退出0；`npm run build` 退出0；`npm run gate` 所有本地适用行 exit0（逐行记录 typecheck/lint/format/build/build-check/structure/finalization/unit/integration/contract/python/matrix/extension-unit/extension-typecheck/python-static/extension-check/extension-build/package/smoke-install 等；仅环境专属/网络行按 gate 规则如实标注）；`npm run smoke:install` 退出0且 doctor/health/status 正常；`npm run check:extension` 退出0且 zip 与源码/版本一致；`npm pack --dry-run` 检查包内容不含 `openspec/`、`.review-tmp/`、`temp/`、源码外 `lib/` 生成物问题或未声明用户数据。

- [ ] 6.6 【收尾】OpenSpec strict 校验与实现完成度/验收证据交接
  - Scope: `openspec/changes/asset-library-v1/**`（仅修正与本任务验收相关、已获允许的 artifact 文案或勾选状态；不改实现代码/主 specs）。
  - Out: 不自动 archive、不合并/发布、不修改主 specs、不勾选未实施任务、不为通过校验删减 requirements。
  - Verify: `openspec validate asset-library-v1 --strict` 输出 `Change 'asset-library-v1' is valid` 且退出0；`openspec status --change asset-library-v1 --json` 的 proposal/specs/design/tasks 都 done 且 isPlanningComplete true；所有任务勾选状态与实施实际一致（未完成留空）；验收证据记录 Blender 版本、命令、exit、结果、未运行项汇总并交用户。
