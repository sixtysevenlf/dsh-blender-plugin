# Design

## Context

`feat/gateway-topology-3-1`（HEAD `17e2d9a`，46 个提交未推送）上已经完成两件"收敛"：

- `py-native-module-system` 34/37 应用：Python 43 个模块全部是真实包，38 个可寻址、100% 有 `API`，`runtime/py` 已无引用，静态装载面收敛到 `py/dsh_runtime`。
- `boundary-governance` 20/20：TS 侧 `eslint-plugin-boundaries` 7.4.2 矩阵、Py 侧 import-linter 3 条契约、pyright include 断言，旧的 `check-import-boundaries.mjs` 已删除。

剩下的不一致集中在"同一事实多份手写"与"门禁两套伞"上。本次审计（5 个并行 subagent + 我逐条复核）给出的量化事实：

| 事实 | 唯一源 | 是否生成 | 重复处 |
|---|---|---|---|
| 协议版本 13 | `config/gateway.json:8` | 是（`gen-gateway-schema.mjs:205`） | 4 处脚本字面量、21 处测试、16 处文档 |
| 25 条 addon 命令 | `command_registry.py:72-121` | **否** | `runtime/catalog/commands.ts:12`（只读子集只存在于这份抄本） |
| 36/239 + 只读名单 | `runtime/catalog/data.ts:26,574,682,697` | **否** | `src/tools/op/read-only.ts:12-138`、`session-read.ts:9`、`lease.ts:158-171`、`vision/dispatch.ts` |
| 29 条 HTTP 路由 | `runtime/http/routes/index.ts:23-53` | **否** | 6 处文档/测试/门禁字面量 |
| 失败信封 stage | `config/availability.json:8-21` | 是（3 个文件） | **`CODE_STAGES` 逐字节重复两份**，host 那份无测试 |
| 模块登记 43 | `py/dsh_runtime/modules.json` | 部分（`py-versions.json`） | domains 另写 3 次（`pyproject.toml:41-52`、`check-python-static.mjs:31-35`） |
| 能力计数 | 4 个源 | 部分（5 个文件），**无 `--check` 退出码** | ~13 处无测试 |
| settings 结构 | `config/gateway.json` | 是（schema） | **两个手写解释器**（TS ~90 行 / Py ~55 行） |

门禁一侧：`lint` 与 `check:finalization` 互不包含，`check:parity` 只在 release 跑，`check:build` 内部重跑 `check:structure`（每 PR 三次），`check-structure` 的环检测只扫 `src/`（`runtime/` 有 18 个真实环），10 条预算豁免覆盖 9,878 行且 `check-structure` 不检查豁免是否已失效。

## Goals

1. 每个跨语言事实只有一个声明点；派生文件由生成器产出，`--check` 守住。
2. 一条 `npm run gate` 等于全部门禁；CI 跑的就是它。
3. 边界、预算、豁免的声明可执行且不可静默失效。
4. 修掉已提交的静默 bug（`kit.api` 恒 `None`）。
5. 保持仓库形态：单 npm 包、单 tarball、协议 13、25 命令、29 路由、239 op 不变。

## Non-Goals

- 不引入 npm workspaces、不拆多 npm 包（见 D1）。
- 不按域拆 Python 包（见 D2 与 Risks）。
- 不重写 gateway/quota/pause 语义，不动 addon 命令协议。
- 不追求"消除所有重复"：跨语言被迫存在的两份**生成物**是允许的（见 D3）。

## Decisions

### D1 单包，不引入 workspaces

证据：同类项目 `microsoft/vscode-python`（`src/`→`out/` + `python_files/`）与 `JacquesLucke/blender_vscode`（`src/` + `pythonFiles/`）都是单包 + 载荷目录；npm 侧 `pack -w` + `bundleDependencies` 至今有缺陷（npm/cli#3466：hoisted bundle 不随 workspace 打包）。本项目发行为单 tarball，拆包只会增加发布面。`contracts/` 因此是**目录**而非包。

### D2 `contracts/` 作为顶层目录，不参与运行时 import

`runtime/`（含 `py/dsh_runtime`）、`src/`、`extension/` 是三个部署单元，任何一方 import 另一方都会被边界门禁拒绝（`src/tools` ↛ `runtime/*` 是现有规则）。把契约放进任一单元都会制造新的越界。顶层 `contracts/` 只被生成器和检查器读取，运行时零依赖。

### D3 声明一份，生成多份

生成物允许出现多份（语言与边界所迫），但**声明**只有一份，且每份生成物带 `@generated` 头与源路径：

| 源（`contracts/`） | 生成物 |
|---|---|
| `protocol.json` | 现有两个（沿用 `gen-gateway-schema`） |
| `envelope.json` | `runtime/core/availability-codes.generated.ts` + `src/contracts/availability-codes.generated.ts` + `extension/.../availability_codes.py` |
| `settings.json` | schema（沿用）+ `src/transport/settings-validate.generated.ts` 与 `extension/.../settings_validate.generated.py`（同一份算法源码生成的两种实现，或 Py 侧从 JSON 生成 `check` 表） |
| `routes-http.json` | `runtime/http/routes/table.generated.ts` |
| `commands.json` | `runtime/catalog/commands.generated.ts` + `src/contracts/commands.generated.ts` + `extension/.../command_registry.generated.py` |
| `ops-policy.json` | `runtime/catalog/policy.generated.ts` + `src/contracts/policy.generated.ts`（含 7 组 route→policy） |
| `counts.json` | `tests/fixtures/capability.lock.json` + 文档占位符 |

`envelope`/`settings` 走 codegen 链：TS 结构 → `ts-json-schema-generator` → `datamodel-code-generator --output-model-type dataclasses.dataclass`。若工具链成本过高，退化为手写 JSON Schema + 极小的生成器（两份常量 + 一张校验表），行为等价（Open Question 1）。

### D4 信封：一张表 + 闭集 code

`CODE_STAGES` 与 `LEGACY_STAGE_ALIASES` 移入 `envelope.json`，生成到两侧；`code` 改为联合类型（TS）与 `Literal`（Py），未知 code 在构造时抛错。`src/tools/errors.ts` 与 `runtime/core/availability.ts` 都只消费生成物。

### D5 操作策略：一份，七处生成

`ops-policy.json` 收录：239 op 的默认策略（由 family 默认 + 覆盖得出）、98 只读、8 宿主本地、2 会话只读、以及 `lease.ts` 的 7 组 route→策略。`data.ts` 的三张名单改为从生成物 re-export（保持现有导出名，测试不用改），`src/tools/op/*` 与 `lease.ts` 改为 import 生成物。这样 `src/tools/op/session-read.ts:34` 的 `opGateMode()` 仍返回三态，但数据不再手抄。

### D6 命令：以 `command_registry.py` 为准，生成 TS

`commands.json` 是 `command_registry.py` 的镜像，由脚本解析 Python AST 产出（`scripts/py_source/` 已有"不可 import bpy 的源码读取"先例），再把 `access: read|internal` 一并写入，然后生成 `commands.generated.ts`（host）与 `command_registry.generated.py`（addon 侧常量表，供 `command-contract.test.ts` 与 `check-behavior-matrix` 比对）。读的是一次 AST，不是两份手写。

### D7 路由表：29 条变生成

`routes-http.json` 描述 `{method, path, kind, handlerKey, policy}`；生成 `table.generated.ts`，`index.ts` 只保留 handler 注册（按 `handlerKey` 绑定函数）。`check:routes` 从"只查 42 条 GUI 路由"扩到全表。

### D8 门禁：一条命令，CI 只跑它

`npm run gate` = `lint` → `typecheck`(×3) → `check:python-static` → `check:python-imports` → 结构类（structure/routes/function-budget/no-shims/runtime-layout/gateway-schema/availability/py-versions/py-source-strings）→ `doc-paths --enforce` → `plan-ids --enforce` → `ports` → `tsconfig-layout` → `build` + `git diff --exit-code` → `test:unit` + `test:python` + `test:contract` + `test:parity` → `check:coverage`。

删除 `check:finalization`；`check:build` 不再内部重跑 `check:structure`；`doc-paths` 只在一处出现；`test:parity` 与 `smoke:install` 进 PR；`pr.yml:223`/`release.yml:322` 的 `tools/vis-hidden-desktop` 改为 `native/win-hidden-desktop`。

### D9 一份 `architecture.json`，三种消费者

`config/architecture.json` 声明层、允许边、`allowCycles`（把 `runtime/` 现有 18 个环逐条登记并注明理由）、跨语言禁止边。生成：`eslint.config.mjs` 的 elements 矩阵、`pyproject.toml` 的 import-linter 契约；新增 `scripts/check-cross-language.mjs`（~20 行，读同一份声明）覆盖 TS↔Py 边——这是 Grimp / dependency-cruiser 都看不见的方向（Delegate E 调研确认没有现成工具）。`check-structure` 的 `TARGET_FILES` 改为从树推导，环检测根扩到 `src/` + `runtime/`，用 `allowCycles` 判定。

### D10 预算与豁免

- 拆 `runtime/vision/pass.ts`（1,966 → `pass/{index,load,analyze,report}.ts`）、`runtime/config.ts`（854 → `config/{schema,load,normalize}.ts`）、`runtime/core/queue/manager.ts`（847 → `queue/{submit,status,recovery}.ts`），删 3 条豁免。
- `check-structure` 增加：豁免文件已低于预算 → 红；`reviewBy` 已过 → 红。
- `PY_LINE_BUDGET` 增加与 TS 同形的豁免机制（当前只对 `py/` 生效且无豁免）。
- 覆盖率：`ratchetPerPr: 2` 要么真正生效，要么删除；`coverage-baseline.json` 的 `behaviorMatrixRows` 改为生成。

### D11 Python 共享词表

`core/kit.py` 增加 `kernel()`、`num()`、`vec3()`、`objects(scope=…)`、`err(hint=…)`，合并 19/5/6/6/4 份同名实现（15 组逐字节重复，约 246 行）。`_win` 统一走 `K.win_path`（删除 2 份手写 `/mnt/c` 改写）。`assembly_impl/export/` 改名（与 `export/` 域同名）。删除 `py/dsh_runtime/render/view_host_impl/`（只剩 `__pycache__`）。

### D12 P0：`kit.api` 走地址

`addresses.resolve()` 从 `offline_bootstrap.py:165` 抬成模块级函数；`kit.api(name)` = `K.api(resolve(name))`；内核缺失抛 `KitMissing`，名字未登记抛 `KeyError`（不再是 `None`）。13 处短名调用点改成地址。

### D13 切片与 PR

P0 → P1（envelope + ops-policy）→ P2（commands + routes）→ P3（architecture.json）→ P4（gate）→ P5（预算拆分）→ P6（Python 词表）。每片独立可绿、可回滚；**不在同一片里同时移动 `py/` 与 `src/`**（Delegate A 证实两条移动的失败面完全不同）。

## Risks / Trade-offs

- **生成器成为新的单点**：生成器本身出错会让两侧同时错。缓解：生成器有契约测试（输入 → 期望输出的固定样例），且 `--check` 在 CI 里跑两次（生成后 diff 为空）。
- **删除 host 手抄表触碰 eslint 边界**：`src/tools` 不能 import `runtime/*`，所以生成物必须落到 `src/contracts/`。这会让 `src/contracts/` 从 2 个文件增长到约 5 个，但都是 `@generated`。
- **settings 双解释器合一**：TS 的 `checkNode` 支持 `patternProperties`，Py 侧需等价实现；先写一致性表驱动测试（同一组非法值 → 同一组错误路径），再合并。
- **18 个环登记**：登记不等于允许恶化；`architecture.json` 逐条列边，新增边仍红。
- **P0 的语义变化**：`kit.api` 从"返回 None"变"抛 KeyError"，13 处调用点必须同片改完，否则会在运行时报错——这正是要让错误显形的目的。

## Migration

1. P0 先合（不依赖其它片，修 bug）。
2. P1/P2 只改变"事实从哪来"，导出名保持不变，现有测试不改（`data.ts` 的 `PLAN_READ_ONLY_OPS` 等仍可 import）；`--check` 上线后才删除手写副本。
3. P3 生成 eslint/import-linter 配置后，先跑一次全量对比：生成的矩阵必须与现有矩阵逐条相等，否则视为生成器缺陷。
4. P4 删 `check:finalization` 时，CI 同步切换；保留它一个版本作为别名（指向 `gate`）会掩盖遗漏，所以直接删。
5. P5/P6 纯重构，行为不变；用现有 1,390+ 单测与 637 个 Python 测试兜底。

## Open Questions

1. `envelope`/`settings` 是否值得引入 `ts-json-schema-generator` + `datamodel-code-generator` 两个 devDependency？若不值得，用手写 JSON Schema + 30 行生成器（本设计默认后者，前者作为升级路径）。
2. `runtime/vision/pipeline.ts`（875 行，未在豁免里但已接近）是否同批拆？建议留下次，避免本变更触碰 vision 逻辑。
3. `contracts/` 是否也接管端口与超时（`config/ports.json`、`gateway.json` 的 `pingMs`/`deadMs`）？建议接管端口（已在 `check:ports` 里单源），超时留给 settings。
