# Tasks

## 0. P0 修复 `kit.api`（先合，独立）

- [ ] 0.1 把 `py/dsh_runtime/core/offline_bootstrap.py:165` 的地址解析抬成 `py/dsh_runtime/core/addresses.py::resolve(name)`，`offline_bootstrap` 改为 import 它；验证：`pytest tests/unit/python/test_offline_bootstrap.py` 全绿，且 `addresses.py` 不 import `bpy`。
- [ ] 0.2 `py/dsh_runtime/core/kit.py::api(name)` 改为 `K.api(addresses.resolve(name))`；内核缺失抛 `KitMissing`，未登记名抛 `KeyError`（消息含该名字与地址表前 5 项）；验证：新测试 `test_kit_api_resolves_short_names` 在内核存在时返回表、内核缺失抛 `KitMissing`、`resolve("nope")` 抛 `KeyError`。
- [ ] 0.3 13 处短名调用改地址：`geometry/shapegen.py:165,175,185,196,206`、`assembly/assembly_impl/common.py:107-110`、`geometry/blockout_impl/geometry.py:310,447`、`render/visualreport_impl/api.py:83,84`、`assembly/assembly_impl/human.py:346`、`assembly/assembly_impl/calib.py:364`、`core/pipeline.py:145,205`；验证：`grep -rn "_api(\"" py/dsh_runtime` 只剩地址形式。
- [ ] 0.4 在 Blender 里跑 `kit.api("vehicle")` 与 `kit.api("vehicle.surface")` 各一次，记录返回类型；验证：`blender_py` 输出含 `Api`，不再是 `None`。
- [ ] 0.5 提交 `fix(py): resolve module addresses in kit.api`（含 0.1–0.4），CI 全绿；验证：`npm run gate`（P4 落地前用现有 `lint` + `test:python`）。

## 1. P1 契约目录：信封与操作策略

- [ ] 1.1 新建 `contracts/envelope.json`（`stages`、`legacyAliases`、`code` 闭集、`buckets`）；验证：JSON Schema 校验通过，且与 `config/availability.json:8-21` 现有取值逐条相等。
- [ ] 1.2 新增 `scripts/gen-contract.mjs`（TS + Py 两个发向），生成 `runtime/core/availability-codes.generated.ts`、`src/contracts/availability-codes.generated.ts`、`extension/dsh_blender_bridge/availability_codes.py`；验证：`node scripts/gen-contract.mjs --check` 在未生成时非零退出。
- [ ] 1.3 删除两份手写 `CODE_STAGES`（`src/contracts/availability.ts:121-131`、`runtime/core/availability.ts:111-121`），改为 re-export 生成物；`code` 收窄为联合类型 / `Literal`；验证：`tsc` 通过，`test:contract` 与 `test:python` 全绿，新增"未知 code 抛错"测试。
- [ ] 1.4 新建 `contracts/ops-policy.json`，由 `runtime/catalog/data.ts:26,574,682,697` 的现状导出（脚本一次性生成初始内容）；验证：生成结果与现有三张名单逐条相等（用现有 `op-contract.test.ts` 的冻结值比对）。
- [ ] 1.5 生成 `runtime/catalog/policy.generated.ts` 与 `src/contracts/policy.generated.ts`；`data.ts` 的三个导出改为 re-export；`src/tools/op/read-only.ts`、`session-read.ts`、`runtime/http/lease.ts:158-171` 改为 import；验证：删除三处手写文件后 `test:unit` 全绿，`check:build` 无残留引用。
- [ ] 1.6 `--check` 接入：`scripts/gen-contract.mjs --check` 加进门禁；验证：改动 `contracts/*.json` 不重新生成 → 门禁红；重新生成 → 绿。
- [ ] 1.7 提交 `refactor(contracts): single-source the failure envelope and op policy`；验证：单测/契约/结构门禁全绿，diff 内无生成的二进制。

## 2. P2 契约目录：命令与路由

- [ ] 2.1 新增 `scripts/gen-commands.mjs`：用 `ast` 解析 `extension/dsh_blender_bridge/command_registry.py:72-121`，产出 `contracts/commands.json`（name/access/wireName）；验证：解析结果 25 条，`access` 分布 read×21 / internal×4，与 `command-contract.test.ts:40-70` 一致。
- [ ] 2.2 生成 `runtime/catalog/commands.generated.ts`、`src/contracts/commands.generated.ts`、`extension/dsh_blender_bridge/command_registry_generated.py`；`runtime/catalog/commands.ts` 改为 re-export；验证：`test:contract` 全绿，`check-behavior-matrix` 仍 25 条。
- [ ] 2.3 新建 `contracts/routes-http.json`（29 条：method/path/kind/handlerKey/policy），生成 `runtime/http/routes/table.generated.ts`；`index.ts` 只保留 handler 注册；验证：`test:contract` 的路由数断言 29，且 `route-contract.test.ts:36-58` 的 21 个必需名全部命中。
- [ ] 2.4 `check:routes` 扩到全表（当前只查 42 条 GUI 路由）；验证：删掉一条 HTTP 路由的生成条目 → 门禁红并指出缺哪条。
- [ ] 2.5 提交 `refactor(contracts): generate commands and http routes`；验证：`npm run gate` 全绿。

## 3. P3 架构声明：一处声明，三种消费者

- [ ] 3.1 新建 `config/architecture.json`：层（host / gateway / runtime-py / addon / tooling / contracts）、允许边、`allowCycles`（`runtime/` 现有 18 个环逐条登记）、`crossLanguage.forbidden`；验证：schema 校验 + 每条环都有 `reason` 与 `registered` 字段。
- [ ] 3.2 新增 `scripts/gen-boundaries.mjs`：生成 `eslint.config.mjs` 的 elements 矩阵与 `pyproject.toml` 的 import-linter 契约；**先比对**生成的矩阵与现有矩阵逐条相等，再替换；验证：生成后 `npm run lint` 与 `check:python-imports` 全绿，且删除生成物后门禁红。
- [ ] 3.3 新增 `scripts/check-cross-language.mjs`：读同一份声明，断言 `runtime/**/*.ts` 不 import `py/**`、`py/**` 不 import `runtime/**`；验证：故意加一条 `import "../../py/x.js"` → 门禁红并指出边。
- [ ] 3.4 `check-structure` 的 `TARGET_FILES` 改为树推导；环检测根扩到 `src/` + `runtime/`，用 `allowCycles` 判定；验证：新增一条未登记的 `runtime` 环 → 红；已登记环 → 绿且输出列出它。
- [ ] 3.5 提交 `refactor(boundaries): generate both language configs from architecture.json`；验证：`npm run gate` 全绿，且 CI 与本地一致。

## 4. P4 一个门禁

- [ ] 4.1 `package.json` 增加 `gate`：串起 D8 列出的全部步骤；删除 `check:finalization`；`check:build` 去掉内部 `check:structure`；验证：`npm run gate` 一次跑完，输出含每步结果与总耗时。
- [ ] 4.2 `doc-paths` 只在一处出现（当前 `lint` 与 `check:finalization` 各有一次）；验证：搜索 `check-doc-paths` 只剩 gate 中的一次调用。
- [ ] 4.3 `.github/workflows/pr.yml` 改为调用 `npm run gate`；`test:parity` 与 `smoke:install` 进 PR；验证：CI 日志出现 `gate` 的每一步；故意破坏一条门禁 → PR 红。
- [ ] 4.4 修 CI 路径：`pr.yml:223`、`release.yml:322` 的 `tools/win-hidden-desktop/out` → `native/win-hidden-desktop/out`；验证：`grep -rn "tools/win-hidden-desktop" .github` 为空。
- [ ] 4.5 提交 `ci: one gate command for local and CI`；验证：`npm run gate` 与 CI 结果一致。

## 5. P5 预算与豁免

- [ ] 5.1 拆 `runtime/vision/pass.ts`（1,966）为 `pass/{index,load,analyze,report}.ts`，只搬代码；验证：`test:unit` 全绿，`check:function-budget` 无新增条目。
- [ ] 5.2 拆 `runtime/config.ts`（854）为 `config/{schema,load,normalize}.ts` 与 `runtime/core/queue/manager.ts`（847）为 `queue/{submit,status,recovery}.ts`；验证：同上 + `check:structure` 报告这两文件消失。
- [ ] 5.3 删除 3 条 file-budget 豁免；`check-structure` 增加"豁免文件已低于预算 → 红"与"`reviewBy` 已过 → 红"；验证：人为把一条豁免的 `reviewBy` 设为昨天 → 门禁红并列出该条。
- [ ] 5.4 `PY_LINE_BUDGET` 增加与 TS 同形的豁免机制；`coverage-baseline.json` 的 `behaviorMatrixRows` 改为生成；`ratchetPerPr: 2` 要么生效要么删除；验证：`npm run gate` 全绿，且 `coverage` 输出的数字与 baseline 一致。
- [ ] 5.5 提交 `refactor: split the three largest hand-written files and expire exemptions`；验证：`npm run gate` 全绿。

## 6. P6 Python 共享词表（行为不变）

- [ ] 6.1 `core/kit.py` 增加 `kernel()`、`num()`、`vec3()`、`objects(scope=…)`、`err(hint=…)`，合并 15 组逐字节重复（约 246 行）；验证：`pytest tests/unit/python` 全绿，`grep -c "def _num"` 之类计数下降。
- [ ] 6.2 `_win` 统一走 `K.win_path`，删除 2 份手写 `/mnt/c` 改写；验证：`grep -rn "mnt/" py/dsh_runtime` 只剩 `K.win_path` 的实现处。
- [ ] 6.3 `py/dsh_runtime/assembly/assembly_impl/export/` 改名（与 `export/` 域同名），删除 `py/dsh_runtime/render/view_host_impl/` 残留；验证：`grep -rn "view_host_impl\|assembly_impl.export" py tests docs` 只剩历史文档。
- [ ] 6.4 提交 `refactor(py): one implementation for shared helpers`；验证：`npm run gate` 全绿。

## 7. 集成与收尾

- [ ] 7.1 文档：`AGENTS.md` §1/§3/§5、`docs/architecture.md` §2/§3/§8、`CONTRIBUTING.md`（中英）、`skills/blender-modeling/SKILL.md`、`llms.txt`、`README.md`、`docs/zh/README.md` 的计数改为占位符；验证：`node scripts/sync_counts.mjs --check` 绿。
- [ ] 7.2 记录证据：把 `npm run gate` 的完整输出、Blender 实测（0.4）、以及"生成前后矩阵逐条相等"的比对结果写入任务所在 PR 描述；验证：PR 模板的 disclosure 段填写完整。
- [ ] 7.3 计数不变声明：6 tools / 36 families / 239 ops / 25 commands / 29 routes / protocol 13；验证：`test:contract` 的四个冻结断言全绿。
- [ ] 7.4 可选后续记录：把"是否接管端口与超时进 `contracts/`"（design Open Question 3）与"`vision/pipeline.ts` 是否拆"（Open Question 2）写入 `openspec/future/`；验证：文件存在且被 `openspec future` 索引到。
