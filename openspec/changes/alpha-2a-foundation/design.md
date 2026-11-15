# Design

## Context

本设计只覆盖 alpha-2a-foundation。动机见 proposal.md，这里记录塑造方案的现状与约束；后续 change 的目标架构（组合根、contracts 生成、作业/vision、addon 分层、host supervisor）不在本设计内。

当前有四个部署单元，但基础层已经出现三个硬阻塞：

1. **没有单一 gate。** 合并阻断事实写在 .github/workflows/pr.yml（275 行、6 个 job）和 22 个 check:* script 里；release.yml 另有一套 verify；本地没有 npm run gate。测试又反过来复制这些声明（tests/unit/js/contract/route-contract.test.ts 读 runtime 源码文本，tests/unit/js/contract/addon-pack.test.ts 断言字面量计数），于是门禁与测试互为镜像，改一处要改多处。
2. **源码依赖自己的构建产物。** src/host/runtime-bridge.ts:8-11 从 lib/runtime/*.js 重导出 7 个函数，src/host/backend/index.ts:8、src/host/backend/process-scan.ts:5、src/host/backend/spawn.ts:8 再 import 这个桥。scripts/build.mjs:66-77 因此必须手写 runtime→host 的构建顺序，tsc -b 不能独立完成构建。这不是发布布局问题，是类型与模块边界被构建步骤替代。
3. **Blender 侧布局按语言而不是按进程分组。** py/dsh_runtime（188 个 .py）与 extension/dsh_blender_bridge（77 个 .py）都在仓库根；runtime/vision/worker 也是 Python，却属于 Gateway。路径事实散在 runtime/paths.ts:20-28（PY_ROOT）、runtime/transport/settings.ts:26-27（PY_PACKAGE_DIR）、extension/dsh_blender_bridge/settings_manifest.py:31（PACKAGE_DIR_NAME）、settings_apply.py:264-304（安装与 import）、pyproject.toml:32-46、pyright configs、测试与文档中。

约束：

- 公开契约冻结：6 工具 / 36 family / 239 op / 25 registered（26 wire）命令 / 29 契约路由 / protocol 13。alpha 线允许内部 breaking，但不改工具语义、op 语义、路由形状、命令计数。
- 现有约 2,015 个测试是唯一安全网。约 150 条测试读源码或镜像 gate，不能先删；本 change 只冻结现状、禁止新增，不负责迁移。
- Windows 与 WSL 都是现实部署形态；进程探活、端口、路径映射、文件锁必须继续工作。
- 本 change 不新增 npm 依赖，不引入 workspaces，不生成 contracts/；config/availability.json 仍是 availability 的唯一声明源。
- addon 2.1.0 的 import 名是 dsh_runtime。包改名后它与新包不兼容，这是已接受的 alpha 内部 breaking；但同一版本号不能同时代表两套代码，见 A6。

## Goals / Non-Goals

**Goals**

1. 一个 gate 表是合并阻断事实的唯一声明；本地 npm run gate 与 CI 跑同一批步骤。
2. 在移动任何边界前，用公开入口把六工具、29 路由、36/239 op、25/26 命令、availability 行为固定为 characterization；计数进入一个 fixture。
3. 测试四层有可执行的边界，但现有违规只登记为带 owner/expiry 的 expected-fail，不在本 change 清理。
4. shared/protocol 与 shared/platform 成为跨进程原语的唯一归属；host 与 Gateway 不再各持一份 availability，也不再通过桥 import lib。
5. TypeScript 用 project references 形成唯一构建 DAG；源码不 import lib 路径，tsc -b 是构建事实。
6. Blender 侧的 Python 包与 addon 迁到 blender/ 下，包名改为 dsh_blender_runtime；路径、import、manifest、测试、文档、zip 同批更新。
7. D1–D15 以 ADR 固化，后续 change 只引用，不重新论证。

**Non-Goals**

- 不建立 runtime/app.ts 组合根，不清除 import-time CFG/PATHS/LEASE/stats（alpha-2b）。
- 不建 contracts/、不生成 routes/ops/commands/settings（alpha-2b/2c/2d）。
- 不合并作业四所有者，不改 queue/headless/vision/display（alpha-2c）。
- 不重写 addon 的 connection/session/dispatch/commands，不改 settings schema 或 pause 语义（alpha-2d）。
- 不建 host supervisor/gateway-client，不迁移 src/client/index.js，不改 DNN（alpha-2e）。
- 不做 package files 白名单、发布流程、版本 alpha.2（alpha-2e）。
- 不改 protocol 13、命令数、工具参数、HTTP 状态码或错误文案。
- 不为了“干净”删掉现有镜像测试；删除必须等生成物或公共入口替代它。

## Target Layout (A Slice)

只列本 change 新建、移动或删除的路径；其余目录不动。

```text
shared/
  tsconfig.json                 # composite，输出 lib/shared + lib/types/shared
  protocol/
    availability.ts             # 唯一实现：构造、校验、stage 映射
    availability.generated.ts   # 由 config/availability.json 生成
    ndjson.ts                   # 流式帧常量 + 解码；host/Gateway 共用
    index.ts
  platform/
    http-probe.ts               # 原 runtime/backend_probe.ts
    win-proc.ts                 # 原 runtime/win_proc.ts
    file-guard.ts               # 原 runtime/file_guard.ts
    ports.ts                    # 原 runtime/ports.ts
    index.ts
scripts/
  gate.mjs                      # 唯一 gate 表与 runner
  checks/
    workflow-coverage.mjs       # CI 只许调用 gate
    test-layers.mjs             # 四层能力检查 + expected-fail
    public-contract.mjs         # fixture 与公开入口对拍
tests/
  contract/
    public-surface.test.ts      # 六工具、actions、输出契约
    routes.test.ts              # 29 路由与 gate 元数据
    ops.test.ts                 # 36 family / 239 op
    addon-commands.test.py      # 25 registered / 26 wire
    availability.test.ts        # corpus 行为冻结
  fixtures/
    public-contract.json
    availability-corpus.json
    addon/dsh_blender_bridge-2.1.0.zip
blender/
  python/dsh_blender_runtime/   # 原 py/dsh_runtime
  addon/dsh_blender_bridge/     # 原 extension/dsh_blender_bridge
  addon/dsh_blender_bridge.zip  # 由新路径重建
  addon/LICENSE
  addon/NOTICE
docs/
  adr/README.md
  adr/0001-...md ... 0015-...md
  planning/refactor-roadmap.md   # 从 docs/architecture/ 移入；计划记录，不是 ADR
```

构建关系：

```text
shared (composite) ──> runtime (composite) ──> lib/runtime
        └────────────> host (root tsconfig) ──> lib
tests/tsconfig.json 只做 noEmit 类型检查，直接 import shared/ 与 runtime/ 源码
tsconfig.build.json 是 solution file：files: []，references: [shared, runtime, host]
```

shared 通过 package import specifier 被消费，而不是相对路径跨 rootDir：

```json
"imports": {
  "#shared/*.js": {
    "types": "./lib/types/shared/*.d.ts",
    "default": "./lib/shared/*.js"
  }
}
```

src 与 runtime 的 import 写成 `#shared/platform/http-probe.js`。TypeScript 经 project references 读取 shared 的声明产物；运行时 Node 经 package imports 读取 lib/shared。源码中不出现任何 lib/ 路径，这就是“不依赖构建路径”的可执行含义。替代方案（相对 import shared 源码）会让 src 的 rootDir 必须上移到仓库根，输出从 lib/index.js 变成 lib/src/index.js，package exports 全部变化；本 change 不采用。

## Decisions

### A1 gate 表是数据，runner 只执行

`scripts/gate.mjs` 导出并消费一张有序表，每项至少包含：

```js
{
  id: 'typecheck',
  title: 'TypeScript typecheck',
  commands: [['node', 'scripts/typecheck.mjs', '-p', 'tsconfig.build.json']],
  layer: 'static',        // static | test | python | package | platform
  local: true,            // npm run gate 默认执行
  ci: ['ubuntu'],         // 允许出现的 runner；空表示只本地
  network: false,
  timeoutMs: 300_000,
  requires: [],           // 例如 ['blender', 'venv']
}
```

规则：

- commands 是 argv 数组，不经过 shell；同一行内顺序执行，失败即停，输出带 step id。
- npm run gate 只跑 local=true 的行；`--only <id>[,<id>]` 可以显式跑任意已声明行；`--list` 输出表（JSON）。
- 表是唯一声明：现有 package.json 的 check:* 与 lint 里夹带的 7 条 check 不再各自成为第二事实；它们要么成为表行，要么被表行的 commands 调用，不再被 CI 直接调用。
- CI 的静态 job 只跑 npm run gate；平台 job 只跑 npm run gate -- --only <platform-id>；release 在 gate 通过后只增加 publish 步骤。workflow-coverage.mjs 扫描所有 workflow 的 run: 块：除安装/环境准备（npm ci、pip install、apt-get、checkout、setup-*、下载并校验 Blender、上传 artifact）外，任何 npm run、node scripts/、vitest、pytest 都必须对应 gate 表里的 id，否则失败并打印 workflow:line。
- 已知的 stale 路径一并在表里修：pr.yml:175 与 release.yml 的 tools/win-hidden-desktop/out 改为 native/win-hidden-desktop/out；不把这条修复留到 release change。

替代方案：保留 pr.yml 为事实上的 gate，只在本地加一个串联脚本。否决：CI 与本地仍会漂移，workflow-coverage 也无法判定。

### A2 characterization 只走公开入口，计数进一个 fixture

测试放在 tests/contract（本 change 新建，A 不建 tests/unit 的新目录约定）：

- `public-surface.test.ts`：用 fake HostContext 调用 registerTools，捕获注册的 6 个工具名与每工具的 action 枚举；断言名字、数量、action 集合与 fixture 一致。它不 import 工具实现内部，只消费注册结果。
- `routes.test.ts`：import runtime/http/routes/index.ts 的 CONTRACT_ROUTES 与 createRoutes，断言 29 条声明路径、路径去重、createRoutes 返回 23 条 RouteDef，且每条契约路径都被某个 RouteDef 的 exact/prefix 覆盖；不要求每条字符串自带 handler，gate 元数据在 alpha-2b 引入。
- `ops.test.ts`：从 runtime/engine.ts 的公开 re-export 取 PLAN_CATALOG，断言 36 family / 239 op、family 名集合、op 名集合；不读 catalog/data.ts 源码文本。
- `addon-commands.test.py`：import command_registry 的 REGISTERED_COMMANDS / WIRE_COMMANDS，断言 25 / 26、命令名集合、handler 可解析；不 import bpy。
- `availability.test.ts`：读取 tests/fixtures/availability-corpus.json（覆盖 error/diagnosis/addon/嵌套 fallback/缺字段/字符串 fallback 等历史形态），对 shared 实现断言输出与 fixture 的 expected 完全一致；旧两份实现删除前，同一 corpus 先对旧实现生成 expected，提交后再切换断言对象。
- `tests/fixtures/public-contract.json` 是唯一计数 fixture：`{tools, routes, families, ops, commands, wireCommands, protocol, addon, legacyAddon}`，归档值分别为 6、29、36、239、25、26、13、2.1.1、2.1.0。迁移期 1.7 先记录当前 addon 2.1.0 与 `addonTarget: 2.1.1`，2.6 再把 `addon` 翻到 2.1.1、`legacyAddon` 固定 2.1.0；2.1.0 只作为负向 fixture，不表示兼容区间。
- Python 地址/API 的 characterization 放在 tests/contract/python_api.test.py：按 modules.json 的地址逐个 import（复用 tests/unit/python/conftest.py 的 fake bpy 安装），断言 API 存在、help/selftest 返回可解析 JSON、失败信封含 ok:false 与 error。已知不满足的地址登记在 expected-fail，不静默 skip。

fixture 是“公开计数”的声明，不是第二份实现；它不复制 op 参数 schema，只复制名字和计数。任何计数变化必须先改 fixture，再改实现，contract test 才会解释差异。

### A3 测试四层用能力规则，不用目录口号

`scripts/checks/test-layers.mjs` 对 tests/ 和 src/tools 做静态 import 扫描，规则按层声明：

| 层 | 允许 | 禁止 |
|---|---|---|
| unit | 纯模块、fixtures、fake | 直接 node:fs/node:child_process、import lib/、spawn check script、读仓库源码文本 |
| contract | 公共导出、fixtures、generated（alpha-2b 起） | 读 .ts/.py 源文本、断言字面量计数、spawn gate 脚本 |
| integration | in-process app 或显式 spawn、真实 HTTP/WS | 依赖真实 Blender（归 e2e） |
| e2e | 真实 Blender/addon | 无 |

已知违规写入 tests/expected-fail.json，每条含 `{id, layer, file, rule, owner, expires, reason}`。检查规则四条：新违规必须失败；条目文件不存在或规则已不命中视为 stale 并失败；expires 过期失败；owner 必须是负责删除它的后续 change（alpha-2b/alpha-2d/alpha-2e），不能是 `refactor-roadmap` 这类无删除动作的标签。expires 只是兜底，当前统一为 2027-06-30，不是删除触发器；真正的删除触发是 owner change 的替换物落地。A 只登记、不删除；owner change 在同一个 change 里删除对应测试与条目；alpha-2e 的最终 gate 要求列表为空，并删除 `tests/expected-fail.json` 与豁免代码。初始无法归属到 B/D/E 的条目在 A 验收前必须归类，否则 A 不通过；这样 A 既不扩大豁免，也不把 150 条迁移工作塞进 foundation，同时不留下无人回收的条目。

coverage 与 function budget 的基线改为“有主、会过期、从 merge-base 计算”：

- `scripts/check-coverage.mjs` 接受 `COVERAGE_BASE_REF`，默认解析 `git merge-base origin/main HEAD`；无 merge-base 时打印 report 并以 0 退出，不伪造基线。
- config/coverage-thresholds.json 与 config/coverage-baseline.json 增加 `owner`、`expires`；过期即失败。现有 2026-11-01 的基线保留数值，但 owner 改为 refactor-roadmap，expires 设为 2026-12-31，等 alpha-2c 重新测量后替换；禁止在本 change 降低 floor。
- config/function-budget-allowlist.json 同样加 owner/expires；check:function-budget 只报告新增超限，不再用 39KB allowlist 掩盖。

### A4 shared/platform 搬家，而不是复制

把四个平台模块整体迁入 shared/platform，而不是只搬 7 个导出：

| 新路径 | 来源 | 主要导出 |
|---|---|---|
| shared/platform/http-probe.ts | runtime/backend_probe.ts | probeTcp / probeHttp / waitHttp / decideStart |
| shared/platform/win-proc.ts | runtime/win_proc.ts | winKillPids / winSamePortHolders / winPortListenerPids 及解析器 |
| shared/platform/file-guard.ts | runtime/file_guard.ts | detectFileAlias / FILE_ALIAS_KEYS / 规范化守卫 |
| shared/platform/ports.ts | runtime/ports.ts | parsePortArg / serverPidsFromProcRows / ProcRow |

依赖保持单向：ports → win-proc；http-probe 只依赖 node:net；file-guard 只依赖 node:fs。runtime 与 src 都改为 `#shared/platform/*.js`，删除 runtime 的四个旧文件、src/host/runtime-bridge.ts 以及 eslint 对 lib/runtime 的例外。测试改为 import 源码路径（tests/tsconfig 的 rootDir 已是 ..，允许 shared/）。

替代方案：只把 bridge 的 7 个导出复制到 shared，旧模块留在 runtime。否决：同一函数会有两份实现，runtime 内部调用旧份、host 调用新份，正是本 change 要消除的双源。

### A5 availability 只留一份实现，generated 只留一份 TS

- 把 src/contracts/availability.ts 的实现（fallbackView 对未知 fallback kind 的容错、validateAvailabilityEnvelope 使用 AVAILABILITY_REQUIRED_FIELDS、stageForFailureCode）与 runtime/core/availability.ts 的实现（缺失字段逐项报告、normalizeAvailability 的 legacy 兼容链）合并到 shared/protocol/availability.ts。合并规则：构造函数采用 host 的宽松 fallback 归一化；校验器采用 runtime 的逐字段报告（host 版对 requiredFields 的循环是 runtime 版的子集）；normalizeAvailability 原样保留，因为它是 HTTP 边缘的兼容层，alpha-2b 才删除。
- `scripts/gen-availability.mjs` 的 TS 投影从两份（src/contracts/availability.generated.ts、runtime/core/availability-schema.generated.ts）改为一份 shared/protocol/availability.generated.ts；Python 投影随 addon 迁到 blender/addon/dsh_blender_bridge/availability_schema.py；config/availability.json 的 generated 数组同步为两个路径。src/contracts/availability.ts 与 runtime/core/availability.ts 删除，原 import 改 `#shared/protocol/availability.js`。
- 行为由 availability.test.ts 的 corpus 冻结；不是比较文件文本，而是比较同一输入下的 normalized 输出。旧实现删除前先跑 corpus 生成 expected，避免“删了才发现语义不同”。

替代方案：保留 runtime 的 normalizeAvailability 在本地，只共享构造函数。否决：host 仍无法获得 normalize，且两份校验器会继续漂移；本 change 的目的就是让该契约只有一个实现。

### A6 目录移动与包改名是一个原子提交

移动本身是机械的，但中间状态不可构建，因此必须一次提交完成：

1. `git mv py/dsh_runtime blender/python/dsh_blender_runtime`；`git mv extension blender/addon`。保留 addon 外层名 addon，内部包名 dsh_blender_bridge 不变，extension id 不变。
2. Python import 全面改名：`import dsh_runtime` → `import dsh_blender_runtime`；bootstrap.ts 的 Python 字符串、runtime/paths.ts 的 dsh_runtime、runtime/transport/settings.ts 的 PY_PACKAGE_DIR、core/kernel/api.ts 的 pyModuleNameOf、core/evidence.ts、ext-check.ts、worker 诊断文本、docs 全部同步。K.api 的地址（`core.kit` 等）不变，modules.json 的 key 不变；改的只是包名。
3. addon 侧：settings_manifest.PACKAGE_DIR_NAME 改为 dsh_blender_runtime；settings_apply.py:264-304 的 import 改为 dsh_blender_runtime；:277-280 的“basename == py”清理旧 sys.path 的条件改为“entry 下存在 dsh_blender_runtime 且不是当前 root”，否则新布局下不会清掉旧 py/ 条目。
4. 打包：scripts/build-extension.mjs 的 EXTENSION_DIR/PACKAGE_DIR/ZIP_PATH 改为 blender/addon/...；zip 根仍为 dsh_blender_bridge/，LICENSE/NOTICE 仍从 addon 目录根复制。先复制当前 2.1.0 zip 到 tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip，再重建 zip。
5. 版本身份：同一次提交把 addon 的 blender_manifest.toml 与 __init__.py 版本从 2.1.0 升到 2.1.1。理由：重建后的 zip 已改为 import dsh_blender_runtime，若仍叫 2.1.0，同一版本号将代表两套互不兼容的代码；2.1.1 是 alpha-2 已批准的版本，D13 不新增 2.2.0。严格 >=2.1.1 的 host 门、settings schema 与新 manifest 的兼容处理仍由 alpha-2d 的 6.9 完成；本 change 只建立 2.1.1 的身份和负向 2.1.0 fixture。
6. 路径消费者：pyproject.toml 的 root_packages/containers/layers、pyrightconfig.python.json/extension.json/pyrightconfig.json、scripts/check-python-static.mjs、check-python-imports.mjs、check-runtime-layout.mjs、check-structure.mjs、tests/unit/python/conftest.py、check-extension、package.json#files、docs 与 AGENTS.md 的命令/路径段落。任何 `py/dsh_runtime`、`extension/dsh_blender_bridge`、`import dsh_runtime` 的残留都由 grep gate 报错。
7. 验收：在 src/、runtime/、shared/、tests/、scripts/、blender/ 与当前 docs 页上跑 `grep -R "import dsh_runtime\\|py/dsh_runtime\\|extension/dsh_blender_bridge"` 为 0；CHANGELOG、MIGRATIONS 与 openspec/future/ 的历史引用由 gate 的路径 allowlist 明确列出，不能靠通配放过；addon zip 是单一 dsh_blender_bridge/ 根，manifest 2.1.1；pytest 的 conftest 从 blender/python 导入；gate 绿。

替代方案：先只改目录、保留 dsh_runtime 包名，下一次 change 再改名。否决：目录与 import 名会短暂不一致，所有 manifest、测试、文档要改两遍；alpha 内部 breaking 一次完成更可控。

### A7 project references 是唯一构建图

- shared/tsconfig.json：composite、rootDir .、outDir ../lib/shared、declaration、declarationDir ../lib/types/shared、include 全部 .ts。
- runtime/tsconfig.json：composite、references [../shared]、rootDir .、outDir ../lib/runtime；runtime 对 shared 的 import 走 #shared。
- 根 tsconfig.json（host）：composite、references [./shared]、rootDir src、outDir lib、declarationDir lib/types；src 对 shared 的 import 走 #shared。
- 新增 tsconfig.build.json：`{ "files": [], "references": [{"path":"./shared"},{"path":"./runtime"},{"path":"./tsconfig.json"}] }`。scripts/build.mjs 只调用一次 `tsc -b tsconfig.build.json`，随后执行 build-client 与 build-extension；删除 runtime→host→client 的顺序注释与分支。
- npm run typecheck 改为 `tsc -b tsconfig.build.json && tsc -p tests/tsconfig.json`；不再先 build runtime 再 typecheck src。
- 依赖方向写死：shared 不 import runtime/src；runtime 不 import src；src 不 import runtime 内部（只 import #shared）。eslint boundaries 与 Python import-linter 各自保持现有声明，但 shared 加入 ESLint 元素表并显式允许 src/runtime 依赖它。

风险：project references 的声明产物在冷启动时不存在，IDE 或单独 tsc -p src 可能报找不到 #shared。缓解：所有入口统一走 tsc -b；CI 与本地 gate 都从干净 lib/ 构建一次；文档写明先 build 再 IDE。这是标准 project-references 代价，优于源码 import lib 路径。

### A8 ADR 与文档的分工

- ADR 只记录决策，不记录现状。新建 `docs/adr/README.md` 与 15 个 ADR，编号 0001–0015 对应跨 change 决策 D1–D15；每篇含 Status、Context、Decision、Consequences、Alternatives、Implementation owner。15 篇的 Status 统一为 `Accepted`（决策已接受，不等于已经实现），用 `Implementation` 字段写明 owner change：A 实现 D9/D10/D12/D15；D1 由 A 完成目录与构建基础、由 B–E 完成所有权；D2/D3/D4/D11 归 alpha-2b，D5 归 alpha-2c，D6/D7/D14 归 alpha-2d，D8/D13 归 alpha-2e。不要把“A 实现”写进 Status，否则同一篇 ADR 会随实施进度反复改状态。
- `docs/architecture.md` 是现状说明，继续留在原位并更新四单元图、shared 层、构建图、gate 和 `blender/` 布局；不整篇迁入 ADR。第 9 节 `Key choices and consequences` 只做三件事：仍成立且未被 D1–D15 覆盖的决策抽成新 ADR 或并入已有 ADR；被 D1–D15 取代的条目删除或标 `Superseded by ADR-xxxx`；纯现状描述留在正文。第 11 节 `Narrative history` 只保留指向 archive 的短说明，不复制历史叙事。
- 不保留 `docs/architecture/` 目录：它当前只有 `refactor-roadmap.md`，和 `docs/architecture.md` 只差一个斜杠，容易被读成两份架构文档。本 change 把 roadmap 移到 `docs/planning/refactor-roadmap.md`，删除空目录，并同步 A/B–E 的 proposal、future README 与链接。roadmap 是计划记录，不是 ADR；A–E 完成后移到 `docs/archive/` 或删除，不转成 ADR。若以后确实需要多篇现状专题，再建 `docs/architecture/` 并加 README 指向 `../architecture.md` 与 `../adr/`；本 change 不预建空目录。
- `docs/zh` 对应段落、`AGENTS.md` 命令表、`tests/README.md` 四层与 expected-fail 规则同步。
- 不把生成文档做进本 change（contracts 生成在 alpha-2b 起）；本 change 只保证文档不再声称 `py/` 与 `extension/` 是根目录，并让 `docs/architecture.md` 第 9 节不再把将被 D1–D15 取代的实现快照写成永久选择。

## Risks / Trade-offs

- **移动目录与包改名是一次大 diff。** 188 个 py + 77 个 addon py 的 import 与大量路径字符串，容易漏。→ 机械 codemod + 三条 grep 验收 + pytest/vitest 全跑；移动与 import 改名同一提交，不拆分出不可构建的中间态；review 只看路径/import/zip 三类 diff。
- **2.1.1 身份提前到 A，而严格兼容门在 D。** 在 A 与 D 之间，旧 2.1.0 addon 仍可能连上并因 import 失败。→ 这是 alpha 内部窗口：插件版本仍是 alpha.1，未发布；D 的 6.9 在同一发布单元完成 >=2.1.1 门、settings schema 与 2.1.0 拒绝。A 的 fixture 只保证 2.1.0 不再作为正向兼容样本。
- **gate 表与 workflow 覆盖检查可能误伤。** YAML 的 run 块有安装、下载、上传等非 gate 命令。→ 覆盖检查只把“构建/测试/检查”类命令列为受控，安装与环境准备用固定前缀 allowlist；新增例外必须进表，不能写注释绕过；表行本身可 `--list` 审阅。
- **project references 冷启动/IDE 体验变差。** → 统一 tsc -b，tsconfig.build 作为唯一入口；文档与脚本不再提供 tsc -p src 的旁路；如果声明产物缺失，错误信息指向先跑 gate 的 typecheck 行。
- **shared/platform 搬家破坏 runtime 内部 import。** → 四个模块是纯平台原语，测试已有；先搬模块与更新 runtime import，再删 bridge；分两个 commit，但同一 PR 内 gate 必须绿。回滚按 commit revert。
- **coverage 从 merge-base 计算在浅 clone 失败。** → 无 merge-base 时只报告不阻塞；CI checkout fetch-depth: 0（release 已有，PR coverage job 也有）。
- **expected-fail 变成永久豁免。** → expires + stale 检查 + owner；过期即红；不允许通配；本 change 不新增条目，只登记现有。

## Migration Plan

每个阶段独立可 gate 绿、可 revert；顺序如下。

1. **A0 冻结合同（M0）**
   - 新增 scripts/gate.mjs 与 workflow-coverage.mjs；把现有 6 个 CI job 的命令映射为表行；CI 改为安装 + gate（平台 job 用 --only）；修 pr.yml/release.yml 的 native/ 路径；本地 npm run gate 与 CI 同结果。
   - 新增 tests/contract/public-surface、routes、ops、addon-commands、availability 与 fixture；contract 测试先对当前实现生成 expected，再提交。
   - 新增 test-layers.mjs 与 expected-fail.json（只登记现有违规）；coverage/budget 基线加 owner/expires 与 merge-base 解析。
   - 验收：npm run gate 绿；CI 只跑 gate；六工具/29 路由/36/239/25/26 的 characterization 绿；删掉一条 gate 行会让 workflow-coverage 失败。
   - 回滚：纯新增脚本/测试/CI 调用，删除即回滚。
2. **A1 shared 与构建图（M1）**
   - 建 shared/protocol、shared/platform、shared/tsconfig；搬四个平台模块；合并 availability；更新 runtime/src/tests 的 import；删除 runtime 四个旧文件、src/host/runtime-bridge.ts、src/contracts/availability.ts、runtime/core/availability.ts。
   - 加 project references、tsconfig.build.json、#shared imports；改 scripts/build.mjs 与 typecheck；更新 eslint 元素表（shared 作为允许依赖）。
   - 验收：grep src/runtime 中 lib/ 路径为 0；grep runtime-bridge 为 0；availability corpus 输出与 fixture 一致；rm -rf lib && npm run build 成功且不靠手写顺序；gate 绿。
   - 回滚：shared 是新增目录，恢复四个 runtime 文件与 bridge 即可；project references 可回退到旧 tsconfig，但 build 顺序 hack 会回来（仅回滚用）。
3. **A2 Blender 布局与包名（M1 后段）**
   - 按 A6 一次提交：git mv、import 改名、路径消费者更新、zip 重建、addon 2.1.1、2.1.0 fixture、package files 路径。
   - 验收：三条 grep 为 0；pytest 从 blender/python 导入；addon zip 根与 manifest 正确；gate 绿；npm pack --dry-run 的 blender 路径包含新包/zip、不再包含旧 py/extension 路径。
   - 回滚：目录移动与 import 改名同一提交整体 revert；fixture 与 zip 一并 revert。
4. **A3 ADR 与收尾**
   - 写 15 个 ADR、更新 architecture/tests/AGENTS/docs；删除空目录与 update 后的旧路径引用；确认无新规则文件（规则写入 ADR 与现有文档）。
   - 验收：docs/adr 索引完整；docs 中旧路径为 0；gate 绿；openspec validate alpha-2a-foundation --strict 通过。

A 不发布的中间状态：插件版本仍 3.1.0-alpha.1；addon 2.1.1 已存在但 host 严格门未启用。alpha-2b 从该状态开始，先建组合根与 contracts，再在 alpha-2d 完成 2.1.0→2.1.1 的拒绝行为。

## Open Questions

无。A6 的“addon 2.1.1 身份在 A、严格门在 D”已在本设计决定；若后续评审要求 A 也完成 host 拒绝逻辑，则把 alpha-2d 6.9 的版本门提前到 A2，不改变其他设计。