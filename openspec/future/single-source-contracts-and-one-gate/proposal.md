# Proposal

> Superseded future work (2026-11-15). This is not an active OpenSpec change and must not be implemented from `openspec/future/`.
> The alpha 2 architecture change absorbs its P0 `kit.api` fix and its contract/gate direction, but replaces the
> narrower `contracts/` + one-gate scope with the full host/runtime/Python/addon layering plan.

## Why

同一件事实在太多地方各写一份，而门禁没有一条能覆盖它们。

实测（`feat/gateway-topology-3-1`，HEAD `17e2d9a`，`py-native-module-system` 已应用 34/37）：

- **失败信封有两份逐字节相同的表**：`src/contracts/availability.ts:121-131` 与 `runtime/core/availability.ts:111-121`；只有 runtime 那份有测试（`tests/unit/js/contract/availability-stage.test.ts`），而 host 的错误走的是没测试的那份（`src/tools/errors.ts:79`）。改一处，agent 看到的 `stage` 就变。
- **settings 校验器有两份手写实现**：`runtime/transport/settings.ts:285`（`checkNode`，~90 行）与 `extension/dsh_blender_bridge/settings_apply.py:98`（`_check_node`，~55 行）。`check:gateway-schema` 只对 schema 做哈希，两个解释器对同一 keyword 的分歧要到真实握手才暴露。
- **29 条 HTTP 路由是手写数组**（`runtime/http/routes/index.ts:23-53`），`command_registry.py` 的 25 条命令被手抄进 `runtime/catalog/commands.ts`，而"只读子集"只存在于这份抄本里；op 的三张名单（98 read-only / 8 host-local / 2 session-read）在 `data.ts`、`src/tools/op/read-only.ts`、`session-read.ts`、`lease.ts` 里各有一份。
- **counts 只自动同步 5 个文件**，`sync_counts.mjs` 没有 `--check` 退出码；`llms.txt:5`、`README.md:152`、`docs/zh/README.md:149` 等约 13 处没有任何测试盯着。
- **门禁是两套伞**：`lint`（eslint + check-any + exceptions + plan-ids + doc-paths + ports + tsconfig-layout）与 `check:finalization`（structure/routes/function-budget/no-shims/runtime-layout/doc-paths/gateway-schema/availability/py-versions/py-source-strings/typecheck:scripts）。没有一条命令等于"全部通过"；`check:parity`（唯一同时比对 families/ops/commands 的门禁）不在任何 CI workflow；`check:build` 内部又跑 `check:structure`，CI 里一次 PR 跑三遍。
- **"0 环"是局部事实**：`check-structure` 的环检测根是 `src/`，`runtime/` 有 18 个环，只是被 eslint 边界矩阵放行。
- **预算在最重要的地方失效**：10 条 file-budget 豁免覆盖 9,878 行（均值 988，`runtime/vision/pass.ts` 1,966 = 3.3× 预算），且 `check-structure` 不检查豁免是否已失效；21 条豁免 + 121 条 function 条目 + baseline 的 `reviewBy` 全是同一天。
- **已提交的静默 bug**：`runtime/core/kernel/bootstrap.ts:21-22` 安装 `_migration.install(K)` 后，`dsh_*_api` 一律抛 `AttributeError` 子类；`py/dsh_runtime/core/kit.py:133` 仍用 `getattr(..., None)` 读它 → `kit.api("vehicle")` 恒 `None`，`geometry/shapegen.py:165` 等 13 处短名调用会报"需要 vehicle 模块"，而模块其实已加载。这是 #99 假 `blender_exe_missing` 的同类缺陷：错误信息指向了错误的原因。

为什么现在做：`py-native-module-system` 已经把 Python 装载面收敛完（43 模块 / 38 addressable / 100% 有 `API`），`boundary-governance` 已经把边界声明收敛到 eslint 矩阵 + import-linter。剩下的是同一件"收敛"工作的最后一块：**事实与门禁**。再拖一轮，每新增一个 op 就再复制 3 份名单。

## What Changes

**P0 — 修静默 bug（不改变任何能力语义）**

- 新增 `py/dsh_runtime/core/addresses.py`：把 `offline_bootstrap.py:165` 的 `_resolve_address()`（短名/地址 → 地址）抬成模块级函数；`core/kit.py` 的 `api(name)` 改为 `K.api(_resolve_address(name))`，并对未登记名字抛 `KeyError` 而非返回 `None`。
- 把 13 处短名 `_api("...")`/`_KIT.api("...")` 改成地址（`geometry/shapegen.py:165,175,185,196,206`、`assembly_impl/common.py:107-110`、`blockout_impl/geometry.py:310,447`、`visualreport_impl/api.py:83,84`、`human.py:346`、`calib.py:364`、`pipeline.py:145,205`）。
- 回归测试：内核存在时 `kit.api("vehicle")` 返回表；内核缺失时抛 `KitMissing`；未登记名抛 `KeyError`。

**P1 — `contracts/` 作为唯一事实目录（不是 npm 包）**

- 新增顶层 `contracts/`，六个 JSON 源 + 生成器 + `--check`：
  | 源 | 生成到 |
  |---|---|
  | `protocol.json` | `runtime/transport/gateway-schema.generated.ts`、`extension/…/gateway_schema.py`（沿用现有） |
  | `envelope.json` | `CODE_STAGES` + `code` 闭集 → TS + Py 各一份（**取代两份手写表**） |
  | `settings.json` | schema（沿用）+ **一个**校验实现 + 其测试 |
  | `routes-http.json` | `runtime/http/routes/index.ts` 的 29 条（生成而非手写） |
  | `commands.json` | `command_registry.py` + `runtime/catalog/commands.ts`（`access` 进源） |
  | `ops-policy.json` | `data.ts` 三张名单 + `src/tools/op/read-only.ts` + `session-read.ts` + `lease.ts` 的 7 组（全部生成） |
  | `counts.json` | `capability.lock.json` + 文档占位符 `<!-- gen:counts -->` + `sync_counts --check` |
- 删除 `src/tools/op/read-only.ts`、`src/tools/op/session-read.ts`、`runtime/http/lease.ts:158-171` 的手写名单与 `runtime/catalog/commands.ts` 的手抄表；host 侧改为 import 生成物。
- `sync_counts.mjs` 扩到全部引用点并支持 `--check`（非零退出），`llms.txt`、`README.md`、`docs/zh/README.md` 纳入。

**P2 — 一份架构声明，两处生成**

- 新增 `config/architecture.json`：层（`host`/`gateway`/`runtime-py`/`addon`/`tooling`/`contracts`）与允许边、`allowCycles`（把 `runtime/` 现有 18 个环逐条登记）、跨语言禁止边。
- 生成：`eslint.config.mjs` 的 elements 矩阵（TS）、`pyproject.toml` 的 import-linter 契约（Py），并保留 `check-structure` 的 `TARGET_FILES` 由树推导而非手写 66 条。
- 新增 `scripts/check-cross-language.mjs`（~20 行）：读同一份声明，断言 `runtime/**/*.ts` 不 import `py/**`、`py/**` 不 import `runtime/**`（Grimp 与 dependency-cruiser 都看不见另一种语言）。

**P3 — 一个门禁**

- 新增 `npm run gate`：`lint` → `typecheck`(×3) → `check:python-static` → `check:python-imports` → 结构类（structure/routes/function-budget/no-shims/runtime-layout/gateway-schema/availability/py-versions/py-source-strings）→ `doc-paths --enforce` → `plan-ids --enforce` → `ports` → `tsconfig-layout` → `build` + `git diff --exit-code` → 全部 `test:*`（含 `test:parity`）→ `check:coverage`。
- 删除 `check:finalization`（它的组成并入 `gate`）；`check:build` 不再内部重跑 `check:structure`。
- CI：`pr.yml` 改为调用 `npm run gate`（分 job 时可拆，但命令集合必须与 `gate` 相同）；`test:parity` 进 CI；`pr.yml:223`/`release.yml` 的 `tools/win-hidden-desktop/out` 改成 `native/win-hidden-desktop/out`。

**P4 — 预算与豁免**

- 拆 `runtime/vision/pass.ts`（1,966 → `pass/{index,load,analyze,report}.ts`）、`runtime/config.ts`（854 → `config/{schema,load,normalize}.ts`）、`runtime/core/queue/manager.ts`（847 → `queue/{submit,status,recovery}.ts`），删对应 3 条豁免。
- `check-structure` 增加"豁免文件已低于预算则红"；`PY_LINE_BUDGET` 增加与 TS 同形的豁免机制；`reviewBy` 按季度摊开。

**P5 — Python 共享词表回收（行为不变）**

- `core/kit.py` 增加 `kernel()`、`num()`、`vec3()`、`objects(scope=...)`、`err(hint=...)`，合并 19/5/6/6/4 份同名实现（15 组逐字节重复，~246 行）。
- `_win` 统一走 `K.win_path`（删除 2 份手写 `/mnt/c` 改写）；`assembly_impl/export/` 改名（与 `export/` 域同名）。

**不做什么（明确）**

- **不引入 npm workspaces、不拆多包**：本项目形态与 `vscode-python` / `blender_vscode` 一致（单包 + 编译产物 + Python payload），且 npm 的 `pack -w` + `bundleDependencies` 有已知缺陷（npm/cli#3466）。拆包只在出现第二个消费者时再做。
- **不按域拆 Python 包**：跨域只有 5 条静态边 + 12 个运行期地址调用，38/38 addressable 模块都有 `API`。
- **不改** counts（6 tools / 36 families / 239 ops / 25 commands / 29 routes / protocol 13），不改协议、不改 addon 版本。

## Capabilities

### New Capabilities

- `repo-single-source`: 仓库里每个跨语言事实只有一个声明点，派生文件由生成器产出并被 `--check` 守住；文档中的计数是生成物；边界声明由一份 `architecture.json` 生成两种语言的配置；预算豁免不得长期覆盖超预算文件；Python 共享 helper 只有一份实现。
- `repo-gates`: 一条命令跑完全部门禁；存在的门禁必须在 CI 里运行；门禁声明的扫描范围必须与真实扫描一致（不得静默排除某棵树）。

### Modified Capabilities

（无。P0 修的是 `blender/python-modules` 已要求、但实现有缺陷的行为——"模块只能按地址访问"；该能力尚未 archive 进 `openspec/specs/`，因此本次不新增 delta，回归测试落在 P0 任务里。）

## Impact

- 新增：`contracts/`（6 个 JSON + 生成器）、`config/architecture.json`、`scripts/check-cross-language.mjs`、`py/dsh_runtime/core/addresses.py`、`npm run gate`。
- 修改：`runtime/core/availability.ts`、`src/contracts/availability.ts`、`src/tools/errors.ts`、`runtime/transport/settings.ts`、`extension/dsh_blender_bridge/settings_apply.py`、`runtime/http/routes/index.ts`、`runtime/http/lease.ts`、`runtime/catalog/{data,commands}.ts`、`runtime/core/dispatcher/routes.generated.ts`（生成器改源）、`src/tools/op/*.ts`、`extension/dsh_blender_bridge/command_registry.py`、`py/dsh_runtime/core/{kit,addresses}.py` + 13 处调用点、`pyproject.toml`、`eslint.config.mjs`、`scripts/check-structure.mjs`、`scripts/check-doc-paths.mjs`、`scripts/sync_counts.mjs`、`package.json`、`.github/workflows/{pr,release}.yml`。
- 拆分：`runtime/vision/pass.ts`、`runtime/config.ts`、`runtime/core/queue/manager.ts`（只搬代码，不改行为）。
- 依赖：新增 `ts-json-schema-generator` + `datamodel-code-generator` 仅作发布期工具（不进运行时）；若引入成本过高，退化为手写 `envelope.json` + 生成两份常量（见 design D2）。
- 文档：`AGENTS.md` §1/§3/§5、`docs/architecture.md` §2/§3/§8、`CONTRIBUTING.md`（中英）、`docs/操作教程.md`、`skills/blender-modeling/SKILL.md`、`llms.txt`、`README.md`、`docs/zh/README.md` 的 counts 改为占位符。
- 兼容性：用户可见行为不变；`npm pack` 文件集合不变（仍在单 tarball 内）。
