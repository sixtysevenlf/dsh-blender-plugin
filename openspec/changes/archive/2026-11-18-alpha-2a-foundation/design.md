# Design

## Context

本设计只覆盖 alpha-2a-foundation。动机见 proposal.md；这里记录塑造方案的现状、约束和可执行决定。后续 change 的目标架构（组合根、contracts 生成、作业/vision、addon 分层、host supervisor）不在本设计内。

当前有四个部署单元，但基础层有三个硬阻塞：

1. 没有单一 gate。合并阻断事实写在 .github/workflows/pr.yml（274 行、6 个 job）、20 个独立 check:* script 和 check:finalization 链里；release.yml 另有一套 verify；本地没有 npm run gate。测试又反过来复制这些声明（tests/unit/js/contract/route-contract.test.ts 读 runtime 源码文本，tests/unit/js/contract/addon-pack.test.ts 断言字面量计数），门禁与测试互为镜像。
2. 源码依赖自己的构建产物。src/host/runtime-bridge.ts:8-11 从 lib/runtime/*.js 重导出 7 个函数；src/host/backend/index.ts:8、src/host/backend/process-scan.ts:5、src/host/backend/spawn.ts:8 再 import 这个桥。scripts/build.mjs:66-77 因此手写 runtime 到 host 的构建顺序，clean tsc -b 不能独立完成构建。
3. Blender 侧布局按语言而不是按进程分组。py/dsh_runtime（188 个 .py）与 extension/dsh_blender_bridge（77 个 .py）都在仓库根；runtime/vision/worker 也是 Python，却属于 Gateway。路径事实散在 runtime/paths.ts:20-28、runtime/transport/settings.ts:26-27、extension/dsh_blender_bridge/settings_manifest.py:31、settings_apply.py:264-304、pyproject.toml:32-46、pyright 配置、测试与文档中。

约束：

- 公开契约冻结：6 工具 / 36 family / 239 op / 25 registered（26 wire）命令 / 29 契约路由 / 23 RouteDefs / protocol 13。alpha 线允许内部 breaking，但不改工具语义、op 语义、路由形状、命令计数。
- 现有约 1,975 个单测/集成测试（不含 e2e 脚本）是唯一安全网。约 150 条测试读源码或镜像 gate，不能先删；本 change 冻结现状、禁止新增，并只处理 A 自己造成的路径/版本/计数机械更新和明确列出的 A-touched 文件。
- Windows 与 WSL 都是现实部署形态；进程探活、端口、路径映射、文件锁必须继续工作。
- 本 change 不新增 npm 依赖，不引入 workspaces，不生成 contracts/；config/availability.json 仍是 availability 的唯一声明源。
- addon 2.1.0 的 import 名是 dsh_runtime。包改名后它与新包不兼容，这是已接受的 alpha 内部 breaking；同一版本号不能同时代表两套代码。

## Goals / Non-Goals

Goals:

1. 一个 gate 表是合并阻断事实的唯一声明；本地 npm run gate 与 CI 跑同一批步骤，状态和退出码固定。
2. 在移动任何边界前，用公开入口把六工具、29 路由、23 RouteDefs、36/239 op、25/26 命令、availability 行为固定为 characterization；公开计数进入一个 fixture，catalog 明细继续由 capability.lock.json 承担。
3. 测试四层由 runner 判定并有可执行的 AST 边界；现有违规只登记为带 owner/expiry 的 expected-fail，A-touched 文件按逐文件处置修复、改写或删除，不在本 change 清理无关存量。
4. shared/protocol 与 shared/platform 成为跨进程原语的唯一归属；host 与 Gateway 不再各持一份 availability，也不再通过桥 import lib。
5. TypeScript 用 project references 形成唯一构建 DAG；源码不 import lib 路径，tsc -b 是构建事实；build.mjs 不构建 extension。
6. Blender 侧的 Python 包与 addon 迁到 blender/ 下，包名改为 dsh_blender_runtime；路径、import、manifest、生成物、测试、文档、zip 同批更新，2.1.0 只留负向 fixture。
7. D1-D15 以 ADR 固化，后续 change 只引用；D13 由 A 和 E 共同拥有。

Non-Goals:

- 不建立 runtime/app.ts 组合根，不清除 import-time CFG/PATHS/LEASE/stats（alpha-2b）。
- 不建 contracts/、不生成 routes/ops/commands/settings（alpha-2b/2c/2d）。
- 不合并作业四所有者，不改 queue/headless/vision/display（alpha-2c）。
- 不重写 addon 的 connection/session/dispatch/commands，不改 settings schema 或 pause 语义（alpha-2d）。
- 不建 host supervisor/gateway-client，不迁移 src/client/index.js，不改 DNN（alpha-2e）。
- 不做 package files 白名单、发布流程、插件 alpha.2（alpha-2e）。
- 不改 protocol 13、命令数、工具参数、HTTP 状态码或错误文案。
- 不为“干净”删掉无替代物的镜像测试；删除必须指名替代测试、gate 行或 ADR。

## Target Layout (A Slice)

只列本 change 新建、移动或删除的路径；其余目录不动。

    tsconfig.build.json             # solution file: files: [], references shared/runtime/host
    shared/
      tsconfig.json                 # composite, lib/shared + lib/types/shared
      protocol/
        availability.ts             # 唯一实现: 构造、校验、stage 映射、normalize
        availability.generated.ts   # 由 config/availability.json 生成
        json-util.ts                # isRecord/text 等无副作用 JSON 工具
      platform/
        http-probe.ts               # 原 runtime/backend_probe.ts
        win-proc.ts                 # 原 runtime/win_proc.ts
        file-guard.ts               # 原 runtime/file_guard.ts
        ports.ts                    # 原 runtime/ports.ts
    scripts/
      gate.mjs
      coverage-base.mjs             # 唯一 base 解析器
      coverage-diff.mjs             # 薄编排: base -> diff-cover -> check-coverage
      check-blender-extension.mjs   # 有效 zip 的 Blender validator 行为（无本地无效 zip 负例）
      stage-win-helper.mjs          # native/out -> vendor/win-hidden-desktop
      checks/
        workflow-coverage.mjs
        release-consistency.mjs
        test-layers.mjs
        test_layers_py.py
        old-paths.mjs
    tests/
      contract/
        public-surface.test.ts
        routes.test.ts
        ops.test.ts
        availability.test.ts
        addon-fixture.test.ts
        smoke.test.ts
        python/
          test_smoke.py
          test_addon_commands.py
          test_addon_manifest.py
          test_python_api.py
      fixtures/
        public-contract.json
        availability-corpus.json
        addon/dsh_blender_bridge-2.1.0.zip
      expected-fail.json
    blender/
      python/dsh_blender_runtime/   # 原 py/dsh_runtime
      addon/dsh_blender_bridge/     # 原 extension/dsh_blender_bridge
      addon/dsh_blender_bridge.zip  # 由新路径重建
      addon/LICENSE
      addon/NOTICE
      addon/README.md
      addon/README.zh.md
    src/
      tools/action-sets.ts
    docs/
      adr/README.md
      adr/0001-...md ... 0015-...md
      planning/refactor-roadmap.md   # 已存在; 计划记录; docs/architecture/ 保持不存在

构建关系：

    shared (composite) --> runtime (composite) --> lib/runtime
            +------------> host (root tsconfig) ---> lib
    tests/tsconfig.json 只做 noEmit 类型检查, 直接 import shared/ 与 runtime/ 源码
    tsconfig.build.json 是 solution file: files: [], references: [shared, runtime, host]

shared 通过 package import specifier 被消费，而不是相对路径跨 rootDir：

    "imports": {
      "#shared/*.js": {
        "types": "./lib/types/shared/*.d.ts",
        "default": "./lib/shared/*.js"
      }
    }

src 与 runtime 的 import 写成 #shared/platform/http-probe.js。TypeScript 经 project references 读取 shared 的声明产物；运行时 Node 经 package imports 读取 lib/shared。源码中不出现任何 lib/ 路径。替代方案（相对 import shared 源码）会让 src 的 rootDir 必须上移到仓库根，输出从 lib/index.js 变成 lib/src/index.js，package exports 全部变化；本 change 不采用。

## A1 Gate 表是数据，runner 只执行

**Mechanism.** scripts/gate.mjs 导出一张有序表并执行它。每一行必须包含且只包含以下字段：

| 字段 | 类型 | 规则 |
|---|---|---|
| id | string | 唯一、kebab-case；--only 使用它 |
| title | string | 人读标题，打印在行首 |
| commands | string[][] | 每项是 argv 数组；不经过 shell；同一行顺序执行，任一失败即该行 failed |
| layer | static / test / package / platform | 行分类 |
| local | boolean | npm run gate 默认是否包含 |
| runsOn | string[] | runner 或本机平台：ubuntu / windows；空数组合法但不推荐 |
| network | boolean | 是否需要外网；local:true 与 network:true 不能同时出现 |
| timeoutMs | positive integer | 单个命令的超时；超时 kill 进程树并 failed |
| requires | string[] | venv / blender / msvc；只允许这三个值。venv：PYTHON 指向可执行文件，否则 .venv/bin/python（Windows: .venv/Scripts/python.exe）；blender：BLENDER_BIN，否则 DSH_BLENDER_EXE，否则 .cache/blender-4.2.10/blender；msvc：cl 在 PATH，或用 vswhere 找到 Visual Studio Build Tools 的 cl；每个候选必须存在且可执行，缺失 => blocked 并打印解析到的候选。VERSION 由 release-consistency 自己校验，缺失为 failed |
| needs | string[] | 其他 row id；必须无环且存在 |
| writes | string[] | 仓库相对路径；目录以 / 结尾；必须在仓库内 |

命令第一个 token 的解析规则固定：python 解析为 requires:venv 解析出的解释器；blender 解析为 requires:blender 解析出的可执行文件；npm 在 win32 解析为 npm.cmd，并通过 process.env.ComSpec /d /s /c 执行（只此一个 token 例外，参数来自固定表并做 Windows 引用，不拼接用户输入）；其余 token 不经过 shell。requires 不满足时该行 blocked，命令不执行。requires:venv 解析出的解释器同时写入该行命令的 PYTHON 环境变量，供 node 脚本（coverage-diff、check-python-imports、check-python-static 等）调用；coverage-diff 优先用 process.env.PYTHON，缺失才回退 python。requires:blender 解析出的路径同时写入该行命令的 BLENDER_BIN 与 DSH_BLENDER_EXE，供 check-blender-extension.mjs 和 linux-preview e2e 读取。argv 中不允许 shell 控制符（&&、;、|、>、<、$() 等）；不经过 shell；允许 *、?、{} 等由目标工具解释的 glob。表校验失败（重复 id、未知 needs/requires、环、local+network、writes 越界、tracked write 未配对 git diff）以 exit 2 退出，不产生 row 状态。

**Statuses and exit codes.** 一行只有 passed / failed / blocked 三种状态，对应进程退出码 0 / 1 / 3。npm run gate 与 --only 的最终退出码：全部 selected 行 passed => 0；任一 failed => 1（并停止执行后续行）；无 failed 但至少一个 blocked => 3（blocked 行继续执行与其无依赖关系的行）。某行的 needs 含 failed 或 blocked 时，该行标记 blocked 且不执行。缺少 requires、--only 显式选中但 runsOn 不匹配、或依赖未满足，都是 blocked，不是 failed；默认选择时平台不匹配的行根本不入选。未执行的后续行不伪造状态。

**CLI.** npm run gate 只选择 local:true 且 runsOn 包含当前平台的行；local:true 但平台不匹配的行默认跳过，不产生 blocked。npm run gate -- --only id[,id] 和 --only=id[,id] 等价，可重复，取并集；按表顺序解析传递闭包 needs，并按“needs 先于依赖行”的拓扑顺序执行；同层按表顺序。--list 打印 JSON {version:1, rows:[...]}，包含全部字段，exit 0。--only 显式选中 local:false 或 runsOn 不匹配的行时，只有 runsOn 匹配且 requires 满足才执行，否则 blocked。默认运行在 Windows 缺少 MSVC 时 win-helper-build/e2e/check 三行 blocked，整体 exit 3；除此之外任何 blocked 都表示环境不满足，不得当作成功。--only 与默认运行都在运行第一行之前一次性删除 selected writes 中未被 git 跟踪的路径（含 ignored），行间不清除；需要消费前一行产物的 row 用 needs 表达。被跟踪的 write 必须由同一行内的 git diff --exit-code 覆盖，否则表校验失败。

**Working-tree convention.** Local gate 的 git diff 行是 index-vs-worktree 检查；实施 agent 在跑每个 task 的 gate 前必须 `git add -A` 暂存本 task 的改动（不 commit，最终提交由 lead 执行），否则未暂存的生成物/移动会被误判为不一致。CI 在已提交的树上运行同样的行，比较对象是 HEAD。该约定写入 1.1 的 gate 使用说明，后续 task 不再各自解释。

**Baseline rows.** 下表是 A 结束（2.5 完成）后的最终形态（32 行），不是 1.1 或 1.12 的字面来源。1.1 基线为 31 行：去掉 old-paths，lint 不含 workflow-coverage/test-layers，typecheck 用 1.1 现行命令，format 不含 shared，build 从 1.1 起就是完整四段：node scripts/gen-routes.mjs; node scripts/gen-gateway-schema.mjs; node scripts/ensure-build.mjs --force; git diff --exit-code -- runtime/core/dispatcher/routes.generated.ts runtime/transport/gateway-schema.generated.ts extension/dsh_blender_bridge/gateway_schema.py（ensure-build --force 写 lib/.build-ok，后续 ensureBuild 不重复全量构建；gen-gateway-schema 每次重写当前 extension 的 gateway_schema.py，必须在同一行 diff），git diff/writes 含两份 TS generated 与当前的 extension/dsh_blender_bridge/gateway_schema.py（gen-gateway-schema 每次都会重写它，必须纳入同一行的 git diff）；matrix 与 linux-preview 从 1.1 起 needs [build]；unit/integration/contract 的 needs 为空，coverage-js 尚未加 build（2.1 加），coverage-check 引用 1.10 才创建的 coverage-diff.mjs，作为 local:false 占位；1.3 的 coverage-gate 在 1.10 前只选 coverage-js,coverage-python，1.10 才把 coverage-check 加进 pr 的 coverage-gate 与 release verify；1.12 加 old-paths 但仍是 --report 且不含 2.1/2.5 的行值。所有阶段差异按 Row edits 替换单元格；2.5 之前的旧路径值见 A6 消费者清单。commands 单元格用分号分隔多个 argv 数组。实施 agent 必须按当前阶段的 Row edits 抄表，不得把最终表直接用于 1.1。

Static rows (layer=static):

| id | title | commands | local | runsOn | network | timeoutMs | requires | needs | writes |
|---|---|---|---|---|---|---|---|---|---|
| typecheck | TypeScript typecheck | node scripts/typecheck.mjs -b tsconfig.build.json; node scripts/typecheck.mjs -p tests/tsconfig.json | true | ubuntu,windows | false | 600000 | [] | [] | lib/ |
| typecheck-scripts | Script typecheck | node scripts/typecheck.mjs -p scripts/tsconfig.json | true | ubuntu,windows | false | 120000 | [] | [] | [] |
| lint | Lint | node node_modules/eslint/bin/eslint.js . --max-warnings=0; node scripts/check-any.mjs; node scripts/check-exceptions.mjs; node scripts/check-plan-ids.mjs --enforce; node scripts/check-doc-paths.mjs --enforce; node scripts/check-ports.mjs; node scripts/check-tsconfig-layout.mjs; node scripts/checks/workflow-coverage.mjs; node scripts/checks/test-layers.mjs --check | true | ubuntu,windows | false | 600000 | [] | [] | [] |
| python-imports | Python import boundaries | node scripts/check-python-imports.mjs | true | ubuntu,windows | false | 180000 | venv | [] | [] |
| format | Format check | node node_modules/prettier/bin/prettier.cjs --check {src,shared,tests,scripts,runtime}/**/*.{ts,mts,cts,js,mjs,cjs,json} *.{ts,json,yml,yaml} *.mjs .prettierrc.json .github/**/*.{yml,yaml} | true | ubuntu,windows | false | 180000 | [] | [] | [] |
| build | Generate and build | node scripts/gen-routes.mjs; node scripts/gen-gateway-schema.mjs; node scripts/ensure-build.mjs --force; git diff --exit-code -- runtime/core/dispatcher/routes.generated.ts runtime/transport/gateway-schema.generated.ts blender/addon/dsh_blender_bridge/gateway_schema.py | true | ubuntu,windows | false | 600000 | [] | [] | lib/; runtime/core/dispatcher/routes.generated.ts; runtime/transport/gateway-schema.generated.ts; blender/addon/dsh_blender_bridge/gateway_schema.py |
| structure | Structure and line budgets | node scripts/check-structure.mjs | true | ubuntu,windows | false | 180000 | [] | [] | [] |
| build-check | Build contract | node scripts/check-build.mjs | true | ubuntu,windows | false | 600000 | [] | build | lib/ |
| parity | Runtime parity | node scripts/check-parity.mjs | false | ubuntu | false | 600000 | [] | build | [] |
| git-hygiene | Git hygiene | node scripts/check-git-hygiene.mjs | true | ubuntu,windows | false | 60000 | [] | [] | [] |
| old-paths | Old path and package guard | node scripts/checks/old-paths.mjs --blocking | true | ubuntu,windows | false | 120000 | [] | [] | [] |
| finalization | Finalization checks | node scripts/check-routes.mjs; node scripts/check-function-budget.mjs; node scripts/check-no-shims.mjs; node scripts/check-runtime-layout.mjs; node scripts/check-gateway-schema.mjs; node scripts/check-availability-schema.mjs; node scripts/gen-py-versions.mjs --check; node scripts/check-py-source-strings.mjs | true | ubuntu,windows | false | 300000 | [] | build | [] |

Test rows (layer=test):

| id | title | commands | local | runsOn | network | timeoutMs | requires | needs | writes |
|---|---|---|---|---|---|---|---|---|---|
| unit | Unit tests | node scripts/test.mjs unit | true | ubuntu,windows | false | 600000 | [] | build | [] |
| integration | Integration tests | node scripts/test.mjs integration | true | ubuntu,windows | false | 600000 | [] | build | [] |
| contract | Contract tests | node scripts/test.mjs contract; node scripts/test.mjs python-contract | true | ubuntu,windows | false | 600000 | venv | build | [] |
| python | Python tests | node scripts/test.mjs python | true | ubuntu,windows | false | 900000 | venv | [] | [] |
| matrix | Behavior matrix | node scripts/check-behavior-matrix.mjs --release | true | ubuntu,windows | false | 300000 | [] | build | [] |
| extension-unit | Addon unit tests | node scripts/test.mjs extension-unit | true | ubuntu,windows | false | 300000 | venv | [] | [] |
| extension-typecheck | Addon typecheck | node node_modules/pyright/index.js -p pyrightconfig.extension.json | true | ubuntu,windows | false | 300000 | venv | [] | [] |
| python-static | Python static gate | node scripts/check-python-static.mjs | true | ubuntu,windows | false | 600000 | venv | [] | [] |

Package/platform rows (layer=package or platform):

| id | title | commands | local | runsOn | network | timeoutMs | requires | needs | writes |
|---|---|---|---|---|---|---|---|---|---|
| extension-check | Extension package matches sources | node scripts/build-extension.mjs --check | true | ubuntu,windows | false | 180000 | [] | [] | [] |
| extension-build | Rebuild extension zip | node scripts/build-extension.mjs; git diff --exit-code -- blender/addon/dsh_blender_bridge.zip | true | ubuntu,windows | false | 300000 | [] | [] | blender/addon/dsh_blender_bridge.zip |
| package | Package dry run | npm pack --dry-run | true | ubuntu,windows | false | 300000 | [] | build, extension-build | lib/ |
| blender-validate | Blender extension validation | node scripts/check-blender-extension.mjs | false | ubuntu | false | 300000 | blender | extension-build | [] |
| win-helper-build | Build Windows helper | node scripts/build-win-helper.mjs | true | windows | false | 600000 | msvc | [] | native/win-hidden-desktop/out/ |
| win-helper-e2e | Windows helper end-to-end | node tests/e2e/win_hidden_desktop.mjs --json local-workspace/audit/win-helper-e2e.json | true | windows | false | 600000 | [] | win-helper-build | local-workspace/audit/win-helper-e2e.json |
| win-helper-check | Windows helper package check | node scripts/stage-win-helper.mjs; node scripts/check-win-helper.mjs --packed | true | windows | false | 300000 | [] | win-helper-build | vendor/win-hidden-desktop/ |
| linux-preview | Linux preview virtual-gui and see | node tests/e2e/linux_preview_see.mjs --json local-workspace/audit/linux-preview-see.json | false | ubuntu | false | 900000 | blender | build | local-workspace/audit/linux-preview-see.json |
| coverage-js | JavaScript coverage | node node_modules/vitest/vitest.mjs run --coverage --no-file-parallelism --coverage.reporter=text-summary --coverage.reporter=json-summary --coverage.reporter=lcov --coverage.reporter=cobertura | false | ubuntu | false | 900000 | [] | build | coverage/ |
| coverage-python | Python coverage | python -m pytest tests/unit/python tests/integration/python --cov=blender/addon --cov-branch --cov-report=json:coverage/python-coverage.json --cov-report=term | false | ubuntu | false | 600000 | venv | [] | coverage/python-coverage.json |
| coverage-check | Coverage ratchet | node scripts/coverage-diff.mjs | false | ubuntu | false | 300000 | venv | coverage-js, coverage-python | coverage/diff-cover.json; coverage/check-coverage-result.json |
| release-consistency | Release version consistency | node scripts/checks/release-consistency.mjs | false | ubuntu,windows | false | 60000 | [] | [] | [] |

Row edits after 1.1: matrix and linux-preview already need build in 1.1 (they read lib/ through ensureBuild); the final table's unit/integration/contract and coverage-js rows gain needs build after 2.1 because #shared resolves to lib/*.js and coverage imports the same tree; 1.2 adds the python-contract command to contract and flips its requires from [] to venv; 1.3 adds workflow-coverage to lint and keeps coverage-check local:false but does not yet select it (coverage-gate runs coverage-js,coverage-python only; release verify runs release-consistency,parity,blender-validate,coverage-js,coverage-python); 1.9 adds test-layers --check to lint and changes scripts/test.mjs unit to pass --exclude tests/unit/js/contract/** (the unit row command remains node scripts/test.mjs unit; contract mode still runs both directories); 1.10 adds coverage-check to pr coverage-gate and release verify and updates config against values to merge-base; 1.12 adds old-paths with --report; 2.1 replaces typecheck with -b and adds shared to format; 2.5 changes extension-build to blender/addon/dsh_blender_bridge.zip, blender-validate's script path, release-consistency paths, coverage-python --cov=blender/addon, old-paths to --blocking, and flips build's python-schema path from extension to blender/addon; the 1.1 build row already has all four commands (gen-routes, gen-gateway-schema, ensure-build --force, git diff). No other row changes. package dry-run may rerun prepack build but must not change tracked generated files beyond the build row writes.

**Release consistency.** release-consistency.mjs reads the whole former release.yml:76-109 behavior, not only :88-108: it validates VERSION against the semver regex, package.json version equality, PLUGIN_VERSION in src/constants.ts, ADDON_PROTOCOL_VERSION in the gateway Python schema, the manifest version, and equality with config/gateway.json addon.protocol/addon.version; it prints VERSION OK. VERSION is a required input: missing or empty is exit 1 failed. It reads the paths from a small path constant table that 2.5 updates; it never reads release.yml itself.

**Workflow coverage.** scripts/checks/workflow-coverage.mjs is a line-oriented parser (no YAML dependency, no new package): it tracks step names and run: blocks by indentation, strips comments and blank lines, merges backslash line continuations, and splits shell lines first on unquoted && and ; and then each command on unquoted | into pipeline stages; every stage is allowlist-checked. A separator inside a quoted argument (for example python -c "import cv2; print(cv2.__version__)") stays part of that argv; parenthesized subshells recurse. It runs an in-memory self-test on every invocation and exposes --self-test to run only that test. Normal mode fails when a workflow --only id is absent from the gate table; --self-test covers the same rule with in-memory fixtures and never edits the real table. Control-flow bodies are not allowlist-checked for shell control commands: echo, printf, exit, set, true, false, and cd are allowed; they cannot hide a gate or build command because those still appear as their own argv. Rules:

- Every gate invocation must be npm run gate or npm run gate -- --only <ids>; the ids must exist in scripts/gate.mjs.
- Any other build/test/check command (npm run, node scripts/, node tests/, vitest, pytest, blender, python -c, npm pack) must match the fixed setup allowlist: npm ci, npm install, python -m pip install, node scripts/setup-dev.mjs, node scripts/stage-win-helper.mjs, python -c whose third argv begins with import cv2, sudo apt-get, mkdir -p .cache, git fetch --no-tags origin main:refs/remotes/origin/main, curl -fsSL, sha256sum -c, tar -xJf, .cache/blender-4.2.10/blender --version, BLENDER_BIN/DSH_BLENDER_EXE exports, New-Item, the shell control commands echo/printf/exit/set/true/false/cd, and the release post-gate package/publish/upload allowlist. 1.3 uses the current extension paths in pr/release and in this allowlist; 2.5 Step 7 flips them to blender/addon together with the move. The named post-gate checks are matched by argv prefix: npm run smoke:install and npm run check:win-helper (release verify uses the former; windows-helper and package use the latter). The release package allowlist is a fixed fragment set applied only to the step named "Pack npm tarball and checksums": mkdir, npm pack --json --pack-destination, cp (release-assets), cd release-assets, sha256sum, printf, tar -tzf, grep, and cat; the upload-artifact step is an action, not a run command. All other release commands are gate or publish/upload commands. A new command is a failure naming file:line.
Allowlist matching is argv-prefix: the first N argv tokens must equal the allowlist entry, and extra flags are allowed for documented allowlist entries (setup commands, documented post-gate checks, and release publish/upload; npm ci may carry --legacy-peer-deps; python -m pip install may carry -r files, etc.). The PR blender-gate setup MUST apt-get install xvfb libgl1 libegl1 libxkbcommon0 libxi6 libxxf86vm1 libxfixes3 libxrender1 libsm6 libice6 libxrandr2 libxinerama1 libxcursor1 libgomp1. Release verify keeps npm run smoke:install as an allowlisted post-gate check; release windows-helper and package keep npm run check:win-helper as an allowlisted post-gate check; publish-npm selects NPM_TAG alpha for prerelease versions (latest otherwise) and passes --tag "$NPM_TAG". workflow-coverage MUST assert that the publish-npm job has id-token: write and that the run command carries both --provenance and --tag "$NPM_TAG"; these assertions replace release-workflow.test.ts:40-49.
- PR jobs: pull_request is required; workflow_dispatch and push on main may be retained for manual re-runs and post-merge verification, and all triggers run the same gate-only jobs. Top-level contents: read, every action pinned to a full 40-character SHA, checkout persist-credentials: false, every job has timeout-minutes, and no job runs a build/test/check outside gate.
- Release: workflow_dispatch only; keep the typed required version input and the dry_run/publish_npm/publish_extension booleans (dry_run default true, publish flags false); verify exports VERSION: inputs.version and runs the full local gate (npm run gate) then the local:false rows it needs via npm run gate -- --only release-consistency,parity,blender-validate,coverage-js,coverage-python,coverage-check; package job runs gate then generates the release assets (npm pack tarball, exactly one extension zip, SHA256SUMS, notes) and uploads the artifact; draft release, extension upload, and npm publish are separate jobs whose needs include verify and package, each sets environment: release, and each is gated by !inputs.dry_run and the matching publish_* input; publish-npm keeps id-token: write and provenance; extension upload requires a real token. Preserve the existing Require main branch, Check tag and release do not exist, Refuse a prerelease marketplace upload, and Require the extension upload token gates; workflow-coverage does not replace them. The deleted step-name assertion “Reject an invalid extension package” has no replacement negative fixture; the blender-validate row validates the real zip.
- Package policy: package.json prepack is exactly npm run build; the gate table contains exactly one git-hygiene row and one build-check row. function-budget is run by test.mjs modes and by finalization; that duplication is allowed and is not a second gate chain. check-coverage MUST NOT spawn check-behavior-matrix; the matrix row is the only executor.
- Static policy: docs/architecture/ does not exist. ADR presence is asserted by agents-doc.test.ts in 2.6, not by workflow coverage.

**Coverage base and budget ratchet.** scripts/coverage-base.mjs 是唯一解析 base 的代码：COVERAGE_BASE_REF 非空时用它，否则执行 git merge-base origin/main HEAD，并用 git rev-parse --verify REF^{commit} 验证；无 base 时默认打印诊断 exit 0，带 --require 时 exit 1。scripts/coverage-diff.mjs 只做薄编排：向 coverage-base 取 ref，运行 python -m diff_cover.diff_cover_tool 生成 coverage/diff-cover.json，再调用 check-coverage.mjs。scripts/check-coverage.mjs 不解析 base、不跑 merge-base；它的合法输入是 coverage/coverage-summary.json、coverage/diff-cover.json、coverage/python-coverage.json 以及 config/coverage-thresholds.json、config/coverage-baseline.json（阈值与基线是策略输入，不是 base 解析）。config/coverage-thresholds.json 与 config/coverage-baseline.json 把嵌套 against 的值由 v2.6.2 改为 merge-base（保留键）；coverage-thresholds.json 的 policy 历史测量句保留 7724/2495，改为 “against the prior release tag”，不写 v2.6.2 也不写 merge-base；两者增加 owner alpha-2c-execution 与 expires 2026-12-31；function-budget allowlist 保留每项 owner/reviewBy，由 checker 判过期，不新增第二份顶层 baseline。config/coverage-move-manifest.json 的 generatedFrom 是历史来源字段，可以保留 v2.6.2；note 必须改成 “baseline re-measured against the prior release tag; generatedFrom is a historical provenance record, not the current gate base”，不得再声称 diff 覆盖 v2.6.2..HEAD；二者都不是策略输入，也不参与 gate 的 v2.6.2 扫描。

**Owner.** alpha-2a-foundation (A).

**Inputs.** Current package scripts and workflow commands; git tracked/ignored state; environment tokens; the table itself; coverage base refs, the three coverage JSON files, and the two coverage policy JSON files.

**Outputs.** scripts/gate.mjs, scripts/checks/workflow-coverage.mjs, scripts/checks/release-consistency.mjs, scripts/check-blender-extension.mjs, scripts/stage-win-helper.mjs, scripts/coverage-base.mjs, scripts/coverage-diff.mjs, rewritten pr.yml/release.yml, npm run gate script, --list JSON, row logs with id/status/exit code.

**Failure behavior.** Table/config error: exit 2. Row failed: stop, exit 1. Row blocked: continue independent rows, exit 3. Missing VERSION: release-consistency failed, exit 1. Workflow command outside table: workflow-coverage failed with file:line. Timeout: kill tree, failed. Missing coverage base: default report exit 0, --require exit 1. Missing diff-cover.json or empty changed lines: coverage-check failed, exit 1. Expired coverage/budget exception: checker failed, exit 1.

**Acceptance.** npm run gate -- --list returns 32 rows after 1.12 and 31 before, each id once; a baseline run is green (a Windows host without MSVC reports the three win-helper rows blocked and exits 3; every other row passes); deleting a row id or adding an unmapped workflow command fails workflow-coverage; --only contract runs its needs and prints both TS and Python suites; a row with local:true and network:true is rejected; a tracked write without git diff is rejected; release-consistency with no VERSION exits 1, with the wrong version exits 1, with matching values prints VERSION OK and exits 0; coverage-base without a base exits 0 and with --require exits 1; grep finds v2.6.2 only in historical files.

替代方案：保留 pr.yml 为事实上的 gate，只在本地加一个串联脚本。否决：CI 与本地仍会漂移，workflow-coverage 也无法判定。

## A2 Characterization 只走公开入口，公开计数进 fixture

**Mechanism.** 新建 tests/contract 与 tests/contract/python，先接线再写测试。

- 收集器：vitest.config.ts include 增加 tests/contract/**/*.test.ts；scripts/test.mjs 的 contract 模式同时跑 tests/contract 与 tests/unit/js/contract；新增 python-contract 模式，VALID 集合和 runPython 分支执行 pytest tests/contract/python；package.json 新增 test:python-contract。tests/contract/python 不加入 pyproject.toml testpaths，因此 npm run test:python 不会重复收集；gate 的 contract 行显式调用两个模式。
- Python fixture 作用域：把 booted_runtime 从 tests/unit/python/conftest.py 提升到 tests/conftest.py。移动后 ROOT 必须改为 parents[1]（tests/conftest.py 的上一级就是仓库根），PACKAGE_ROOT = ROOT / "py"（2.5 改为 ROOT / "blender/python"），RUNTIME = PACKAGE_ROOT / "dsh_runtime"（2.5 改为 dsh_blender_runtime）。ROOT 必须是 parents[1]；parents[2] 会指到仓库上一级，1.2 的 verify 断言 tests/conftest.py 的 ROOT 指向仓库根。tests/unit/python/conftest.py 删除；tests/conftest.py 只做 sys.path 设置并定义 booted_runtime 等 fixture。fake bpy 的安装必须发生在测试显式请求 booted_runtime 时，不得 autouse、不得在模块导入时安装，避免污染 tests/e2e 的真实 Blender。tests/contract/python 不加进 testpaths。
- src/tools/action-sets.ts 固定导出 TOOL_NAMES（六个名字，按字典序的 readonly tuple）和 TOOL_ACTION_SETS（Record<ToolName, readonly string[]>；py/see/inspect 为空数组）。ACTIONS 出现在 5 处：src/tools/{op,run,session}/index.ts 的 schema 描述，以及 src/tools/run/execute.ts、src/tools/session/execute.ts 的运行时校验副本；1.4 把这 5 处统一引用 TOOL_ACTION_SETS，并删除两个 execute.ts 的本地副本。py/see/inspect 没有 action 参数，不改。public-surface.test.ts 只 import 这两个导出和 fixture，不读源码文本，不 import 工具执行内部。
- routes.test.ts：import runtime/http/routes/index.ts 的 CONTRACT_ROUTES 与 createRoutes，从 fixture 读 routes=29、routeDefs=23；断言路径唯一、createRoutes 返回 23 个 RouteDef、每条 CONTRACT_ROUTES 路径被某个 RouteDef 的 paths 数组、exact 或 prefix 覆盖（paths 覆盖 22 条，exact/prefix 覆盖 /host 的 7 条）。不写裸字面量计数；RouteDef 的 handler/gate 元数据仍归 alpha-2b。
- ops.test.ts：从 runtime/engine.ts 的公开 re-export 取 PLAN_CATALOG，从 fixture 读 families=36、ops=239；断言 family 名集合、每个 family 的 op 名唯一性、总数 239。不读 catalog/data.ts 源码，也不要求 fixture 提供 family 明细。
- test_addon_commands.py：把 blender/addon/dsh_blender_bridge（2.5 前为 extension/dsh_blender_bridge）插入 sys.path，直接 import command_registry；该模块是纯数据且没有 bpy import，不 import 包 __init__，因此不拉起 bpy。断言 REGISTERED_COMMAND_COUNT=25、WIRE_COMMAND_COUNT=26、命令名集合、handler 是非空且唯一的属性名字符串（不解析 handler）；测试结束从 sys.modules 删除该模块。2.5 只改路径常量。
- test_python_api.py：按 modules.json 的地址逐个 import，断言 API 存在、help/selftest 返回可解析 JSON、失败信封含 ok:false 与 error。已知失败地址不得写入第二套豁免清单；仓库当前没有 KNOWN_FAILURES，它们写入 tests/expected-fail.json 的 kind:"behavior" 条目（含 address、owner=alpha-2d-blender（behavior 条目的 owner 固定为 D，不按地址拆给 B）、expires、reason），测试按条目断言实际失败形态，并断言没有未登记的失败。
- availability.test.ts：读取 tests/fixtures/availability-corpus.json，对 runtime 当前实现（1.7）断言 canonical expected 完全一致；host 在 stage 缺失时多报一条的现状是已知 bug，但 1.7 不测试 host，也不写 expected-fail，避免把 bug 固定成豁免。2.2 切换到 shared 后对 host 与 runtime 两个入口断言同一 corpus 每个缺失字段恰好一条消息。
- addon-fixture.test.ts：1.8 只断言 tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip 存在、非空、zip 内 manifest 2.1.0；zip 单根由 build-extension 构建期检查，不在 contract 重复；sha256 在 2.5 写入 public-contract.json 的 legacyAddonSha256 后才对拍（1.8 可计算并打印，但不写字段、不要求 fixture 有该字段）。不做“扫描测试源码看是否被当正向样本”的文本扫描，负向用途由 fixture 字段 legacyAddon 和版本断言表达。

**Fixture shape.** tests/fixtures/public-contract.json 是公开 surface 的 fixture；tests/fixtures/capability.lock.json 仍是 catalog 明细 fixture（6 工具名、36 family 明细、239 op 总数），两者不是互相替代关系。重叠字段必须对拍：

1.4 创建并交叉检查：fixture.tools === capability.lock.tools_count；fixture.toolNames 与 capability.lock.tools 数组逐项相等；fixture.toolActions 的键集合等于 capability.lock.tools；fixture.families === capability.lock.families_count；fixture.ops === capability.lock.ops_count === sum(capability.lock.families[].ops)；fixture 不承载 family 明细。1.6 再次交叉检查 family 名集合、每个 family 的 op 名唯一性与 per-family 计数，并检查 commands 常量；命令计数对照 command_registry 的 25/26，不对照 capability.lock。

临时形状（1.4 创建，1.8 验证）：

    {
      "tools": 6,
      "toolNames": ["blender_inspect","blender_op","blender_py","blender_run","blender_see","blender_session"],
      "toolActions": {
        "blender_inspect": [],
        "blender_op": ["plan","loop","opt","preset","help"],
        "blender_py": [],
        "blender_run": ["submit","status","wait","collect","cancel","list","perf","tune","help"],
        "blender_see": [],
        "blender_session": ["list","status","doctor","attach","claim","detach","release","grant","revoke","grants","pause","resume","mark_read","presence","heartbeat","start","stop","txn","help"]
      },
      "routes": 29,
      "routeDefs": 23,
      "families": 36,
      "ops": 239,
      "commands": 25,
      "wireCommands": 26,
      "protocol": 13,
      "addon": "2.1.0",
      "addonTarget": "2.1.1"
    }

2.5 后的形状：addon 改为 2.1.1，新增 legacyAddon: "2.1.0" 和 legacyAddonSha256: <64 hex>，删除 addonTarget；其余字段不变。fixture 不复制 op 参数 schema，只复制名字、action 集合和计数。B 以后只替换为生成方式，不移除 fixture 本身。

**Owner.** A.

**Inputs.** Public exports in src/tools/action-sets.ts, runtime/http/routes/index.ts, runtime/engine.ts, extension command_registry.py, modules.json, config/gateway.json, the 2.1.0 zip.

**Outputs.** tests/contract/** suites, tests/contract/python/** suites, tests/fixtures/public-contract.json, tests/fixtures/availability-corpus.json, tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip, runner wiring.

**Failure behavior.** A count change without fixture fails and names both sides; a test not collected fails 1.2/1.4-1.7 acceptance; a missing zip fails addon-fixture at 1.8; a hash mismatch fails addon-fixture after 2.5 writes legacyAddonSha256; an unregistered Python address failure fails test_python_api; an action-set mismatch fails public-surface.

**Acceptance.** npm run gate -- --only contract prints the smoke tests and all characterization suites from both runners; adding an action without fixture fails public-surface; deleting a route fails routes; changing an op count fails ops; test_addon_commands passes without bpy installed; test_python_api reports exactly the expected-fail behavior entries; addon-fixture zip exists/non-empty/manifest 2.1.0 at 1.8 (single-root is checked by the build script); after 2.5 its hash matches legacyAddonSha256.

## A3 测试四层由 runner 判定，规则按禁止目标

**Mechanism.** scripts/checks/test-layers.mjs 导出 LAYERS 映射，scripts/test.mjs import 同一映射，避免第二份目录名单；1.9 让 test.mjs 的 unit 模式给 Vitest 传 --exclude tests/unit/js/contract/**，contract 模式仍同时跑 tests/contract 与 tests/unit/js/contract；integration 只跑 Vitest；pytest 的 unit/integration 文件集由 python row 的整仓 pytest 覆盖。

| 层 | 扫描文件集（test-layers/文档；实际执行见上） |
|---|---|
| unit | Vitest tests/unit，排除 tests/unit/js/contract/**；pytest tests/unit/python/**（由 python row 执行） |
| contract | Vitest tests/contract/** 与 tests/unit/js/contract/**；pytest tests/contract/python/** |
| integration | Vitest tests/integration/**；pytest tests/integration/python/** |
| e2e | pytest tests/e2e/**（含 gui；marker 只区分子集）；tests/e2e/*.mjs 是 platform 行执行的 smoke 脚本，不是 pytest 收集项，但必须通过 node --check |

规则按“禁止目标”而不是“是否 import node:fs”：

- unit：允许 node:fs 读取 OS temp、tests/fixtures、自身快照；禁止读取仓库源码/工作流/配置文本（路径解析后落在 src/、runtime/、blender/、extension/（2.5 前）、config/、.github/、docs/、package.json、pyproject.toml、tsconfig*）；禁止 import lib/**；禁止 spawn scripts/check-*、scripts/gate.mjs、npm run check:*。
- contract：允许 import 公共导出、generated 产物、读 `.json/.toml/.md/.txt/.mjs` 与 tests/fixtures/**；禁止读 `.ts/.mts/.cts/.py/.yml/.yaml` 源文本；generated 白名单为 `*.generated.ts`、`blender/addon/dsh_blender_bridge/{gateway,availability}_schema.py`（2.5 前为 `extension/dsh_blender_bridge/...`）、`config/py-versions.json`。路径解析采用保守判定：先解析字符串字面量、无插值模板、path.join/path.resolve 参数、顶层 const 的初始化表达式，以及本文件内的 read 辅助函数调用点；解析结果先查 generated 白名单，再按扩展名判定，属于禁用集合即违规。无法静态证明为 `.json/.toml/.md/.txt/.mjs`、tests/fixtures/** 或 OS 临时目录的 fs.readFileSync/readFile（包括变量参数、跨文件 helper、动态拼接和 readTree 的扩展名参数）一律按源文本读取处理，不享受豁免。no-literal-count 的文件级判据：若该测试文件至少有一条按上述规则解析成功的源文本读取，则文件内 `toHaveLength(<integer>)`、`expect(<expr>.length).toBe(<integer>)`、`expect(<expr>).toBe(<integer>)` 一律违规；没有源文本读取的文件不检查数字计数；fixture 计数必须放在无源文本读取的文件，或通过显式命名常量读取；禁止 spawn gate/check 脚本。
- integration：允许 in-process app、显式 spawn 构建产物、真实 HTTP/WS；禁止依赖真实 Blender。
- e2e：允许真实 Blender/addon。

检测机制：TS/JS 用项目已有的 typescript 包建 AST，检查 ImportDeclaration、CallExpression（fs.readFileSync/readFile、child_process.spawn/exec/spawnSync、expect/toHaveLength）和字符串字面量；Python 用 scripts/checks/test_layers_py.py 的 ast 模块检查 open/Path.read_text、subprocess、assert len(...) == N，并由 test-layers.mjs 汇总为同一 JSON。contract/no-source-text 的路径解析必须实现上一段的保守规则：解析字面量、无插值模板、path.join/resolve 参数、顶层 const 初始化与本文件 read 辅助函数调用点；解析不出安全扩展名就报违规。该规则必须让 route-contract.test.ts:8（pkgPath 调用）、boundary-governance.test.ts:13（read(file) 且调用点含 .github/workflows/pr.yml）、command-contract.test.ts:14（readAddon/path.join 变量）全部命中，同时让 addon-pack.test.ts:5 的 read(relative) 放行：generated 白名单先于扩展名判定；其调用点解析到 generated gateway_schema.py 或 .json/.toml/.md/.txt/.mjs 时放行，任一调用点解析到其他 .py/.ts/.yml 时报告。test-layers.mjs 自己解析 Python：PYTHON、.venv/Scripts/python.exe、.venv/bin/python、python 依次尝试，不依赖 gate 的 requires token。test-layers --write 扫描 LAYERS 声明的所有测试目录，只生成/重写 kind:"layer" 基线并保留已有 kind:"behavior" 条目；--check 校验新违规、stale（文件不存在或规则不再命中）、过期、非法 owner、未赋值 owner，以及 A_REPAIRED_FILES 文件出现条目（当前仅 addon-pack；route-contract、boundary-governance、command-contract 不在该常量内，见下方定义）。1.2-1.8 新建或改写的测试命中规则时按规则错误处理：修规则或白名单，不写 expected-fail，不派给后续 change。合法 owner 只有四个值：alpha-2b-runtime、alpha-2c-execution、alpha-2d-blender、alpha-2e-host-release；expires 必须是 YYYY-MM-DD，--check 将早于当天的条目判为 expired。no-repo-source 只静态解析字符串字面量、无插值模板、以及 path.join/path.resolve 的参数；动态拼接或变量路径明确不在扫描范围，不能作为豁免依据。同文件 read() helper 的调用点也不在 unit 规则范围内（与 contract 规则的已知差异）；platform-paths.test.ts、win-spawn.test.ts 等通过 helper 读源码的测试由 2.1/2.5 的 A-touched 改写人工处理，并在 2.5 Step 11 扫描中确认。

expected-fail schema（tests/expected-fail.json）：

    {
      "version": 1,
      "entries": [
        {
          "id": "route-contract-source-read",
          "kind": "layer",
          "layer": "contract",
          "file": "tests/unit/js/contract/route-contract.test.ts",
          "rule": "contract/no-source-text",
          "owner": "alpha-2b-runtime",
          "expires": "2027-06-30",
          "reason": "reads runtime route source until B generates routes"
        }
      ]
    }

kind:"behavior" 条目额外要求 address（Python 地址），由 test_python_api 消费；availability 使用 corpus，不使用 behavior 条目；tests/ 下当前没有 KNOWN_FAILURES（规划/历史文档中的文字不算），也不得引入第二套豁免清单。--write 生成的完整基线可先带 owner:"UNASSIGNED"；1.9 按路径映射赋值并在 1.9 结束前清零（--check 对残留 UNASSIGNED 失败）：contract/no-source-text 与 contract/no-literal-count -> alpha-2b-runtime；no-gate-spawn 固定清单与 host/tools/package/docs -> alpha-2e-host-release；runtime/execution/jobs 与 vision -> alpha-2c-execution；blender/python 与 addon -> alpha-2d-blender。其余命中多域时按固定优先级 D > C > E 取唯一 owner，绝不派给 B；一个 entry 只能有一个 owner 字符串。A_REPAIRED_FILES 常量的定义与 tasks 1.9 完全一致：只列 1.9 Paths 中在 1.9 内实际改写、且 1.9 结束后仍然存在的现有测试文件（当前为 tests/unit/js/contract/addon-pack.test.ts；tests/integration/python/test_addon_packaging.py 虽被改写，但 integration 层没有 source-text 规则，不产生条目）；排除 route-contract（唯一新增 A-caused source-text 例外）以及 boundary-governance、command-contract（既有 source-text 条目）；新文件、被删除文件、1.9 未修改的文件都不进入；这些文件出现任何条目即失败。另有 10 个既有 check-spawn 测试的 no-gate-spawn 条目（清单见 tasks 1.9），owner 固定 alpha-2e-host-release；它们不是 source-text 例外，也不属于 A_REPAIRED_FILES。被 A 删除的文件不进入该常量，避免 --check 要求不存在的路径。route-contract.test.ts 是唯一 A-caused 的新增 source-text 例外：它不在 A_REPAIRED_FILES，保留为两条 kind:"layer" 的 expected-fail（contract/no-source-text 与 contract/no-literal-count），owner alpha-2b-runtime。boundary-governance.test.ts 与 command-contract.test.ts 的既有两条规则（no-source-text 与 no-literal-count）也保留，owner 同 alpha-2b-runtime；它们不是 A 新增的例外。

**A-touched dispositions.** 这些文件只因为 A 的移动/改名/版本/fixture/策略变化而需要处理。除 route-contract 与“既有静态违规仍保留”的 boundary-governance、command-contract 外，其余 A 造成的**事实/路径/版本断言**变化必须在 A 内落地，不得新增 expected-fail；boundary-governance、command-contract 等既有读源码测试的事实断言由 A 修，但它们原有的 contract/no-source-text 与 contract/no-literal-count 两条违规仍按路径映射 owner alpha-2b-runtime 保留，A 不得把它们变成新的豁免。route-contract 是显式的后续 owner source-text 例外；10 个 check-spawn 测试的 no-gate-spawn 基线条目不在下表、owner alpha-2e-host-release：

| 文件 | 处置 | 替代/说明 |
|---|---|---|
| tests/unit/js/contract/ci-workflow.test.ts | 删除 | 15 个 it 的去向见下表 |
| tests/unit/js/contract/release-workflow.test.ts | 删除 | 5 个 it 的去向见下表 |
| tests/unit/js/contract/addon-pack.test.ts | 改写 | 保留 package 内容/version/engines、protocol 13、zip 存在/大小、扩展目录恰一个 zip；zip 内部单根由 build-extension 构建期检查；1.9 仍断言 manifest 2.1.0，2.5 同批改为 2.1.1；删除 command_registry.py、__init__.py 的源文本断言、runtime flat shim 断言与 function-budget allowlist 形状断言；删除 runtime flat shim 时保留同一 it 内 src/tui-host.ts 与 runtime/execution/headless.ts 不存在两条断言；计数移到 tests/contract/python/test_addon_commands.py；tests/e2e 数组只移除 tests/e2e/blender/runner.py 一个元素，保留安装文档 .md 与 addon_reverse_connect.mjs 断言；runner.py 的 legacy installer 源断言删除（测试 harness 静态约束，不是产品行为）；扩展安装由 tests/e2e/addon_extension_install.mjs 真实覆盖。当前测试没有“公共导出”断言，不要新增 |
| tests/unit/js/contract/route-contract.test.ts | expected-fail | owner alpha-2b-runtime，两条 rule：contract/no-source-text 与 contract/no-literal-count；B 用生成 routes 替换后删除 |
| tests/unit/js/contract/extension-publish.test.ts | 2.5 改写 | 1.9 不动（当前没有公共导出断言，路径/版本也不变）；2.5 只改 zip 路径与 manifest/version 2.1.1 |
| tests/unit/js/contract/agents-doc.test.ts | 1.11/2.5/1.13/2.6 改写 | 1.11 删除 lint 别名断言并把 AGENTS 的 lint 命令改为 gate；2.5 把 AGENTS 的 py/extension 路径标记改为 blender；1.13 把 tests/README 从三层改为四层；2.6 把 docs/adr 从必须不存在改为 README + 15 个 ADR 存在，并同步架构指南章节 |
| tests/unit/js/contract/boundary-governance.test.ts | 1.3/1.11/2.1/2.5 改写；expected-fail 保留既有 contract/no-source-text 与 contract/no-literal-count 两条，owner alpha-2b-runtime | 1.3 把 workflow 的 check-python-imports/order 断言改为 gate；1.11 删除 check:finalization 别名断言；2.1 删除 runtime-bridge 例外断言并改为不得出现 bridge；2.5 把 pyproject root_packages 的 dsh_runtime 改为 dsh_blender_runtime |
| tests/integration/js/package-contract.test.ts | 改写 | 1.9 保留当前 extension 路径与 2.1.0；2.5 改 blender/addon 路径、2.1.1 与 zip 路径 |
| tests/unit/python/test_addon_manifest.py | 删除并拆分 | version/manifest/entry 移到 tests/contract/python/test_addon_manifest.py（测试函数内先 booted_runtime 再 import 包；只保留公共导出 entry 断言；manifest 读取 .toml，gateway_schema.py 是 generated 白名单）；package 文件清单与 line budget 移到 tests/integration/python/test_addon_packaging.py |
| tests/integration/python/test_addon_packaging.py | 改写 | 1.9 保留当前 extension 路径与 2.1.0；2.5 改 blender/addon 路径、2.1.1、zip 条目、package 清单与 line budget |
| tests/contract/addon-fixture.test.ts | 新增 | legacy zip 与 sha256 |
| tests/unit/js/contract/extension-build.test.ts、gateway-schema.test.ts、gateway-addon-boundary.test.ts、doctor-handshake.test.ts；tests/unit/js/ext-path.test.ts；tests/unit/js/provenance.test.ts | 2.5 改写 | zip/server.py/gateway_schema.py 路径改为 blender/addon；doctor hint 的 2.1.0 改为 2.1.1；open3d 与 PY_ROOT 路径改为 blender/python |
| tests/unit/js/src-backend-spawn.test.ts、backend-win-cleanup.test.ts | 2.1 改写 | 删除对 src/host/runtime-bridge.js 的 mock/import，改 import shared/platform/win-proc |
| tests/unit/js/contract/command-contract.test.ts、lifecycle-config.test.ts、security.test.ts | 2.5 改写；command-contract 的 expected-fail 保留既有 contract/no-source-text 与 contract/no-literal-count 两条，owner alpha-2b-runtime | 读 addon 源码的根路径改为 blender/addon/dsh_blender_bridge；command-contract 仍读 command_registry/protocol/server；lifecycle/security 的 readTree 根同步 |
| tests/unit/js/contract/runtime-layout.test.ts、surface-fit.test.ts、routes-generated.test.ts、runtime-fingerprint.test.ts；tests/unit/js/platform-paths.test.ts | 2.5 改写 | modules.json 副本、py/dsh_runtime 路径、_paths_live.py 路径改为 blender/python/dsh_blender_runtime；routes-generated 的 modules.json 副本同批替换 |
| tests/unit/python/** 的旧 py/ 路径（如 test_engine_compat.py、test_offline_bootstrap.py、test_runtime_layout.py、test_modules_registry.py） | 2.5 改写 | 按 A6 旧标识扫描更新到 blender/python/dsh_blender_runtime；测试失败即 A bug |

ci-workflow.test.ts 的 15 个 it 去向：

| it | 去向 |
|---|---|
| 1 safe triggers and least-privilege tokens | workflow-coverage 的 PR trigger/permissions 规则 |
| 2 pins every action to a full commit SHA | workflow-coverage 的 SHA pinning 规则 |
| 3 does not persist checkout credentials | workflow-coverage 的 checkout persist-credentials 规则 |
| 4 builds before running check:build | gate 表 build-check needs build |
| 5 build -> git diff -> finalization | gate 表 build 行的 git diff 与 finalization needs build |
| 6 stale zip before rebuild | gate 表 extension-check 在 extension-build 之前，表顺序固定 |
| 7 real virtual-gui e2e job | linux-preview/win-helper 行 + workflow-coverage job 映射 |
| 8 pinned Blender 4.2 LTS validator | workflow-coverage 的 Blender 4.2.10 + sha256 固定规则 |
| 9 exactly one extension artifact into release assets | workflow-coverage 的 release 单 zip allowlist |
| 10 manual CD inputs typed and gated | workflow-coverage 的 workflow_dispatch 输入规则 |
| 11 extension upload opt-in and token | workflow-coverage 的 release upload allowlist |
| 12 manifest/protocol against one gateway schema | release-consistency 行 |
| 13 prepack build-only | workflow-coverage 的 package.json prepack 规则 |
| 14 git out of check-build | 删除并说明：这是 check-build 的实现细节，外部可观察行为由 build-check 行覆盖，不保留源文本断言 |
| 15 git hygiene in both workflows | workflow-coverage 要求两个 workflow 都调用 gate，gate 表含 git-hygiene |

release-workflow.test.ts 的 5 个 it 去向：

| it | 去向 |
|---|---|
| 1 only workflow_dispatch | workflow-coverage 的 release trigger 规则 |
| 2 dry-run default and npm publish opt-in | workflow-coverage 的 release input/publish allowlist |
| 3 release environment and draft release | workflow-coverage 的 release job policy |
| 4 generated gateway schema not retired protocol constant | release-consistency 行（读 gateway_schema.py 与 manifest） |
| 5 npm publish from packed tarball with OIDC provenance | workflow-coverage 的 publish allowlist + package row |

**Owner.** A.

**Inputs.** Test files, expected-fail entries, runner mapping, A_REPAIRED_FILES list, repo source tree for path resolution.

**Outputs.** scripts/checks/test-layers.mjs, scripts/checks/test_layers_py.py, tests/expected-fail.json, rewritten A-touched tests.

**Failure behavior.** New violation fails and names file/rule; stale/expired/unassigned/illegal owner fails (UNASSIGNED is allowed only inside --write, not in a checked baseline); A_REPAIRED_FILES entry fails (route-contract is the sole new A-caused source-text exception; boundary-governance and command-contract have two entries each, created in 1.9 for their existing violations; the ten check-spawn tests have only no-gate-spawn baseline entries); a Python address failure not listed in behavior entries fails test_python_api; a behavior entry whose case no longer fails is stale and fails --check.

**Acceptance.** --write on the baseline produces a complete layer baseline; --check is green after 1.9; adding a unit test that reads runtime/paths.ts and asserts text fails; adding a contract test that reads runtime source and asserts expect(...).toHaveLength(29) fails; a stale or alpha-2b entry removed by B is caught; addon-pack.test.ts is in A_REPAIRED_FILES and cannot be exempted; route-contract appears exactly twice, both owner alpha-2b-runtime, rules contract/no-source-text and contract/no-literal-count; boundary-governance and command-contract each appear exactly twice with their pre-existing two rules and the same owner.

## A4 shared/platform 搬家而不是复制

**Mechanism.** 把四个平台模块整体迁入 shared/platform：

| 新路径 | 来源 | 主要导出 |
|---|---|---|
| shared/platform/http-probe.ts | runtime/backend_probe.ts | probeTcp / probeHttp / waitHttp / decideStart |
| shared/platform/win-proc.ts | runtime/win_proc.ts | winKillPids / winSamePortHolders / winPortListenerPids 及解析器 |
| shared/platform/file-guard.ts | runtime/file_guard.ts | detectFileAlias / FILE_ALIAS_KEYS / 规范化守卫 |
| shared/platform/ports.ts | runtime/ports.ts | parsePortArg / serverPidsFromProcRows / ProcRow |

依赖保持单向：ports -> win-proc；http-probe 只依赖 node:net；file-guard 只依赖 node:fs。runtime 与 src 改为 #shared/platform/*.js，删除 runtime 的四个旧文件、src/host/runtime-bridge.ts、config/exceptions.json 的 runtime-bridge 条目以及 check-structure.mjs TARGET_FILES 的 bridge 项。测试改为相对 import shared/ 源码（tests/tsconfig rootDir 是 ..）。

**Owner.** A.

**Inputs.** The four modules and their tests; the seven bridge exports; current importers.

**Outputs.** shared/platform files, updated runtime/src/test importers, deleted bridge, updated ESLint element table (2.1 configures #shared alias and removes the bridge file exception; 2.4 only broadens the lib ban to lib/** and does not touch bridge).

**Failure behavior.** A shared module importing runtime/src fails boundaries; a runtime/src relative import of shared fails and names #shared; a leftover bridge import fails typecheck; missing module tests fail.

**Acceptance.** tsc -b builds from clean lib/; grep runtime-bridge is empty; npm run gate -- --only lint is green in 2.1 (alias configured in 2.1, not 2.4); no source or test imports lib/; the four modules' unit tests still pass.

## A5 availability 只留一份实现，generated 两项

**Mechanism.** 把 src/contracts/availability.ts 与 runtime/core/availability.ts 合并到 shared/protocol/availability.ts。事实修正：两份校验器几乎等价，runtime/core/availability.ts:79-97 检查 stage/root_cause/fix/fallback.kind/fallback.summary/evidence，host src/contracts/availability.ts:92-115 也检查这些字段；唯一可观察差异是 stage 缺失时 host 在 requiredFields 循环里再报一条 “stage must be a non-empty string”，runtime 只报 “stage is missing”。canonical 规则是每个缺失字段一条消息，stage 缺失只报一条；host 的重复消息是 bug，shared 采用去重后的单条实现。

合并细节：构造函数采用 host 的宽松 fallback 归一化；校验器保留 host 的 AVAILABILITY_REQUIRED_FIELDS 驱动循环和 fallback/evidence 检查，但跳过已单独报告的 stage，保证每个缺失字段一条消息；normalizeAvailability 原样保留（HTTP 边缘兼容层，alpha-2b 删除）；isRecord/text 从 src/contracts/dynamic.ts 搬到 shared/protocol/json-util.ts，shared 不 import src。

Generator：config/availability.json 仍是唯一声明源。2.2 把 scripts/gen-availability.mjs 的 GENERATED_FILES 改为两项，顺序固定：

    shared/protocol/availability.generated.ts
    extension/dsh_blender_bridge/availability_schema.py

contents 数组固定为 [renderTs, renderPy]，按 index 映射；validateAvailabilitySchema 用 sameOrder 校验 config/availability.json#generated 与这两项完全一致。删除 src/contracts/availability.generated.ts 与 runtime/core/availability-schema.generated.ts；config 数组在 2.2 同步改为两项。2.5 只把第二项和 config 第二项改为 blender/addon/dsh_blender_bridge/availability_schema.py，第一项不变，仍为两项。不要保留三项或孤儿生成文件。

**Owner.** A.

**Inputs.** Two current implementations, config/availability.json, generator, availability corpus.

**Outputs.** shared/protocol/availability.ts, shared/protocol/json-util.ts, two generated targets, config update, deleted duplicate implementations; src/contracts/availability.ts and runtime/core/availability.ts remain as thin re-export shims in A so existing importers keep compiling (alpha-2b MUST delete both shims and change src/contracts/dynamic.ts to import shared/protocol/json-util.ts directly instead of re-exporting it, after updating the call sites). Each shim MUST be exactly one statement, `export { value, type T, ... } from '#shared/protocol/availability.js'` (all symbols in the same export list), so check-no-shims's single-line-reexport rule passes without an exception; do not add a config/exceptions.json entry and do not add implementation code.

**Failure behavior.** A corpus mismatch fails and prints case id + expected/actual; a config/generator mismatch fails `node scripts/check-availability-schema.mjs` with the exact two paths; a duplicate stage message fails the canonical test; a shared import of src fails lint/typecheck.

**Acceptance.** 1.7 corpus on runtime produces expected; 1.7 does not exempt the host duplicate, and 2.2 after the merge asserts one message from both former call sites; after 2.2 `node scripts/check-availability-schema.mjs` is green with exactly two generated files; normalizeAvailability legacy cases unchanged; no shared file imports src.

替代方案：保留 runtime 的 normalizeAvailability 在本地，只共享构造函数。否决：host 仍无法获得 normalize，且两份校验器会继续漂移。

## A6 目录移动、包改名与版本是一个原子提交

**Mechanism.** 先做不移动的准备，再在一个提交内完成移动、改名、版本、生成物、fixture 和 zip。根文档 license 链接是 P0 消费者：README.md、CONTRIBUTING.md、docs/zh/README.md、docs/zh/CONTRIBUTING.md 的 extension/、extension/LICENSE、extension/NOTICE 链接必须改为 blender/addon/、blender/addon/LICENSE、blender/addon/NOTICE，并用 check-doc-paths --enforce 与四文件 grep 验证。

移动命令（按顺序，父目录先建）：

    node -e "const fs=require('node:fs'); for (const d of ['blender/python','blender/addon']) fs.mkdirSync(d,{recursive:true})"
    git mv py/dsh_runtime blender/python/dsh_blender_runtime
    git mv extension/dsh_blender_bridge blender/addon/dsh_blender_bridge
    git mv extension/dsh_blender_bridge.zip blender/addon/dsh_blender_bridge.zip
    git mv extension/LICENSE blender/addon/LICENSE
    git mv extension/NOTICE blender/addon/NOTICE
    git mv extension/README.md blender/addon/README.md
    git mv extension/README.zh.md blender/addon/README.zh.md
    git clean -fdX extension
    rmdir extension
    git clean -fdX py
    rmdir py

不要使用 git mv extension blender/addon：blender/addon 已预建时它会把 extension 嵌套成 blender/addon/extension。移动前先把当前 2.1.0 zip 复制到 tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip（并确保 .gitignore 已允许该路径），移动后再重建 zip。

包改名：import dsh_runtime -> import dsh_blender_runtime；runtime/paths.ts 的 PY_ROOT、runtime/transport/settings.ts 的 PY_PACKAGE_DIR、core/kernel/api.ts 的 pyModuleNameOf、core/kernel/bootstrap.ts、core/evidence.ts、ext-check.ts、worker 诊断文本、tests/conftest.py 的 PACKAGE_ROOT 与 RUNTIME、pyproject.toml 的 root_packages/containers、pyrightconfig.*、check 脚本与文档同步。modules.json 的 key、K.api 地址（core.kit 等）、239 op/36 family 不变。

addon 侧：settings_manifest.PACKAGE_DIR_NAME = "dsh_blender_runtime"；settings_manifest.py、settings_apply.py 与 commands/core/screenshot.py 内所有 `dsh_runtime` 字面量/import（settings_apply.py:9/:32/:265/:290/:293/:300，settings_manifest.py:4/:13/:31/:46/:146/:148，screenshot.py:6/:65/:315；以 `git grep -n "\\bdsh_runtime\\b" -- blender/addon` 的清单为准）改为 `dsh_blender_runtime`，唯一例外是新的 stale-root 条件中用于检测旧根的 `dsh_runtime` 目录名字面量（不是整文件放行）；清理条件改为：

    if _norm(entry) != wanted and (
        os.path.isdir(os.path.join(entry, "dsh_runtime"))
        or os.path.isdir(os.path.join(entry, "dsh_blender_runtime"))
    ):
        stale.append(entry)

这同时清掉旧 py/（含 dsh_runtime）和新 blender/python（含 dsh_blender_runtime）的非当前条目；按 basename == "py" 的旧条件在新布局下不可达，禁止照抄。2.5 增加一个模拟 sys.path 含旧 py 条目的 apply 回归测试。

版本与生成物：config/gateway.json#addon.version 升到 2.1.1；scripts/gen-gateway-schema.mjs 的 GENERATED_FILES 第二项与 config/gateway.json#generated 第二项改为 blender/addon/dsh_blender_bridge/gateway_schema.py，重跑生成；blender_manifest.toml 升到 2.1.1；ADDON_VERSION 只存在于生成的 gateway_schema.py（由 protocol.py re-export），__init__.py 没有版本字面量，禁止给它加 bl_info；更新 A6 显式数组中的所有维护中 2.1.0 addon 字面量（addon-handshake/doctor/launch/classes 文案、README、AGENTS、llms、SECURITY、skills 等）；数组外不得保留用户可见的 2.1.0 addon 文案。scripts/gen-py-versions.mjs 的 PACKAGE_DIR 改为 blender/python/dsh_blender_runtime，移动后重跑 gen-py-versions 更新 config/py-versions.json；config/py-versions.json 是生成物，没有 PACKAGE_DIR 字段；其中的 9 个 2.1.0 是模块 __version__，不是 addon 版本，禁止把它们当 addon 字面量或 bump；`blender/python/dsh_blender_runtime` 下这 9 个源模块（assembly/clearance.py、core/evalharness.py、core/perf.py、core/pipeline.py、core/planner.py、core/presets.py、core/txn.py、render/calib.py、render/montage.py）的 `__version__` 同样保持 2.1.0，`gen-py-versions` 只读取它们生成 config。

版本扫描边界：1.12 与 2.5 使用同一份显式数组，但身份路径分两个阶段：1.12 用当前 extension/dsh_blender_bridge/{blender_manifest.toml,gateway_schema.py}、extension/dsh_blender_bridge.zip；2.5 Step 7 把四项身份路径（config/gateway.json 不变）与 A6 文案路径同批翻到 blender/。数组还包含 config/gateway.json、runtime/transport/gateway-schema.generated.ts，以及 A6 消费者清单中的 addon 文案文件；settings_apply.py 不含 2.1.0 字面量，不在本数组，由 old-paths 的 scoped 例外处理；settings_manifest.py 不在 allowlist，1.12 正常命中，2.5 改名后消失（runtime/classes.ts、runtime/launch/resolve.ts、runtime/transport/addon-handshake*.ts、runtime/core/engine-api/doctor-addon.ts、README.md、docs/zh/README.md、AGENTS.md、llms.txt、SECURITY.md、extension/README.md → blender/addon/README.md、docs/操作教程.md、docs/配置参考.md、docs/部署SOP.md、docs/AI-安装提示词.md、docs/宿主集成-接口契约-v2.3增补.md、docs/DSH-更新适配.md、docs/给第三方的安装清单.md、docs/architecture.md、docs/zh/SECURITY.md、tests/README.md、runtime/core/engine/lifecycle.ts、runtime/core/sessions/attach.ts、runtime/core/sessions/virtual-gui.ts、runtime/transport/settings.ts、skills/blender-modeling/SKILL.md、extension/README.zh.md（2.5 后为 blender/addon/README.zh.md））；扫描器使用显式数组，不按目录递归，缺失文件视为失败而不是静默跳过。排除 config/py-versions.json、tests/fixtures/addon/**、CHANGELOG.md、MIGRATIONS.md。旧路径检查不能只查斜杠形式。

.gitignore：删除 !extension/dsh_blender_bridge.zip，新增 !blender/addon/dsh_blender_bridge.zip 与 !tests/fixtures/addon/*.zip；否则 *.zip 会静默忽略 fixture 和新 zip。

old-paths.mjs：Node 脚本，--report 打印并 exit 0，--blocking 打印并 exit 1，并提供 --self-test 用内存夹具覆盖六种模式、分段路径、docs/architecture Superseded 放行与非 Superseded 命中、历史 tag 两形态与 allowlist（不读 git）；扫描集合固定为 git ls-files 的全部 tracked 文本，跳过二进制与 node_modules/.git/lib/coverage，任何目录根都不得缩小该集合，只有 allowlist 或 scoped 例外可以放行；模式覆盖：

- py/dsh_runtime（word boundary）
- 裸 py/（前面不是字母数字下划线点横线，避免 copy/ 误报）
- extension/dsh_blender_bridge
- extension.dsh_blender_bridge（点号 import）
- dsh_runtime（word boundary，覆盖 import/from）
- 2.1.0：仅 addon 身份文件与显式文案列表，排除 config/py-versions.json；显式列表含上方数组中的 docs 与 runtime 文案文件
- 分段路径：同一行同时出现路径段 `extension` 与 `dsh_blender_bridge.zip`，或 `py` 与 `dsh_runtime`，且位于 path.join/path.resolve/Path/pathlib 的 `/` 运算/execFileSync/git show/`legacyZip:` 的字符串实参中时，报告 segmented-old-path；单双引号均可，段可由变量或三元拼接；普通叙述句不算；allowlist 只按下述历史 tag 行放行

allowlist：CHANGELOG.md、MIGRATIONS.md、openspec/future/**、openspec/changes/**、openspec/specs/repo-gates/**、openspec/specs/repo-architecture/**、docs/planning/**、docs/adr/**、tests/fixtures/addon/**、blender/addon/dsh_blender_bridge.zip（二进制跳过）、scripts/checks/old-paths.mjs（检查器自身的模式定义）、scripts/checks/test-layers.mjs 与 scripts/checks/test_layers_py.py（同时识别迁移前后的模式定义）、tests/e2e/addon_extension_install.mjs 中两类历史 tag 行：`execFileSync('git', ['show', tag + ':extension/dsh_blender_bridge.zip'])` 与 `legacyZip: hasLegacy ? 'v3.0.6:extension/dsh_blender_bridge.zip' : null`（引号单双均可；按该行包含的该形状放行，行尾可跟 `, {` 或 `,`）；1.12 用 extension/dsh_blender_bridge/settings_apply.py，2.5 Step 7 改为 blender/addon/dsh_blender_bridge/settings_apply.py，只允许 `dsh_runtime` 出现在 stale-root 清理条件中（其余旧路径/旧包名仍阻塞）；docs/architecture.md 只允许行内同时含 “Superseded by ADR-” 的行（叙述旧事实的标记行），其余行仍阻塞。1.12 以 --report 加入 gate；2.5 改 --blocking；2.6 的 ADR 与 Superseded 行、归档后的 repo-gates/repo-architecture 主 spec 由固定 allowlist 放行，不触发 blocking。

消费者清单（2.5 同一提交）：runtime/paths.ts、runtime/transport/settings.ts、runtime/core/kernel/{api,bootstrap}.ts、runtime/core/evidence.ts、runtime/core/plan/ext-check.ts、runtime/classes.ts、runtime/launch/resolve.ts、runtime/transport/addon-handshake*.ts、runtime/core/engine-api/doctor-addon.ts、runtime/core/queue/render-passes-script.ts、runtime/execution/jobs/script/preload.ts、runtime/execution/workers/worker-start.ts、runtime/catalog/commands.ts；scripts/gen-routes、gen-gateway-schema、gen-availability、gen-py-versions、check-py-source-strings、check-runtime-layout、check-python-imports、check-python-static、check-structure、check-blender-extension、check-behavior-matrix、python_function_budget、install-smoke、build-extension、publish-extension、checks/release-consistency、checks/old-paths、stage-win-helper；config/gateway.json、availability.json、py-versions.json、exceptions.json、contracts.json、function-budget-allowlist.json、coverage-thresholds.json、coverage-baseline.json、plan-ids.json、plan-id-baseline.json；pyproject.toml、pyrightconfig.json、pyrightconfig.extension.json、pyrightconfig.python.json、package.json#files、.gitignore、.gitattributes、.github/workflows/**（gate 行/Blender 路径与 --cov 已在 2.5 前的 row 里）、tests/conftest.py、tests/contract/**、tests/BEHAVIOR_MATRIX.json、tests/BEHAVIOR_MATRIX.md、tests/unit/python/**、tests/integration/**、tests/unit/js/contract/**、tests/unit/js/ext-path.test.ts、tests/unit/js/platform-paths.test.ts、tests/unit/js/provenance.test.ts、tests/unit/js/job-queue.test.ts、tests/helpers/bpy_stub.py、tests/e2e/addon_extension_install.mjs、tests/e2e/linux_preview_see.mjs、tests/e2e/addon_presence_draw.mjs、tests/e2e/addon_reverse_connect.mjs、tests/e2e/see_modes_gui.mjs、tests/e2e/virtual_gui_session.mjs、tests/e2e/windows_ga_v0.mjs、tests/e2e/blender/native_support.py、tests/e2e/blender/native_runner.py、tests/e2e/blender/harness.py、tests/e2e/blender/package_check.py、tests/e2e/blender/native/**、runtime/core/dispatcher/index.ts、tests/fixtures/public-contract.json、scripts/gate.mjs、scripts/check-doc-paths.mjs、eslint.config.mjs；README.md:33/99/197、CONTRIBUTING.md、docs/zh/README.md:33/97/194、docs/zh/CONTRIBUTING.md、docs/zh/SECURITY.md、docs/architecture.md、docs/操作教程.md、docs/配置参考.md、docs/部署SOP.md、docs/AI-安装提示词.md、docs/宿主集成-接口契约-v2.3增补.md、docs/DSH-更新适配.md、docs/给第三方的安装清单.md、AGENTS.md、tests/README.md、llms.txt、SECURITY.md、openspec/specs/blender/python-modules/spec.md、runtime/core/engine/lifecycle.ts、runtime/core/sessions/attach.ts、runtime/core/sessions/virtual-gui.ts、runtime/transport/settings.ts、extension/README（移动到 blender/addon/README.md）、extension/README.zh.md、skills/blender-modeling/SKILL.md、scripts/checks/workflow-coverage.mjs、scripts/checks/release-consistency.mjs、scripts/ensure-build.mjs。check-structure 的两条 walk 改为 blender/python 与 blender/addon，并断言扫描文件数 > 0，否则路径写错时静默跳过行预算。

**Owner.** A.

**Inputs.** Current tree, 2.1.0 zip, config/gateway.json, py-versions generator, package.json.

**Outputs.** blender/ layout, renamed imports, 2.1.1 identity, regenerated schemas, moved py-versions, new fixture, rebuilt zip, .gitignore, old-paths checker, updated consumers.

**Failure behavior.** Any missing parent directory fails git mv; any stale dotted import fails pytest import or old-paths; a stale py-versions digest fails check:py-versions; a missing gateway generated entry fails check:gateway-schema; an ignored fixture fails git check-ignore/ls-files; a 2.1.0 in an identity file fails old-paths.

**Acceptance.** old-paths --blocking over the full git ls-files tracked text set is 0 with only the fixed allowlist and scoped exemptions; git check-ignore exits 1 for both zip paths; git ls-files lists both; import dsh_blender_runtime works from new root; pytest python, extension-unit and exit checks green; manifest and generated constants are 2.1.1; zip has one dsh_blender_bridge/ root; npm pack --dry-run contains blender paths and no old roots; 2.1.0 fixture sha matches public-contract legacyAddonSha256.

## A7 project references 是唯一 TypeScript 构建图

**Mechanism.** shared/tsconfig.json 必须显式写全 compilerOptions，不依赖根 tsconfig 的 extends 继承（根配置的 rootDir/include 不适用于 shared）：target ES2023、lib ["ES2023"]、module NodeNext、moduleResolution NodeNext、strict true、types ["node"]、declaration true、declarationDir ../lib/types/shared、outDir ../lib/shared、rootDir .、skipLibCheck true、esModuleInterop true、forceConsistentCasingInFileNames true、sourceMap true、composite true、tsBuildInfoFile ../lib/shared/tsconfig.tsbuildinfo、include **/*.ts。runtime/tsconfig.json：composite true、references [../shared]、rootDir .、outDir ../lib/runtime。根 tsconfig.json（host）：composite true、references [./shared]、rootDir src、outDir lib、declarationDir lib/types、include src。tsconfig.build.json：{"files":[],"references":[{"path":"./shared"},{"path":"./runtime"},{"path":"./tsconfig.json"}]}。tests/tsconfig.json 显式 composite:false、noEmit true、rootDir ..、include **/*.ts。scripts/tsconfig.json include 增加 scripts/gate.mjs、scripts/coverage-base.mjs、scripts/coverage-diff.mjs、scripts/check-blender-extension.mjs、scripts/stage-win-helper.mjs、scripts/checks/workflow-coverage.mjs、scripts/checks/release-consistency.mjs、scripts/checks/test-layers.mjs、scripts/checks/old-paths.mjs。

scripts/build.mjs all 只调用一次 tsc -b tsconfig.build.json，然后 build-client；不构建 extension。删除 build:runtime、build:host、typecheck:src、typecheck:runtime 四个旁路脚本；scripts/README.md 与 check-parity 注释同步。npm run typecheck 改为 node scripts/typecheck.mjs -b tsconfig.build.json && node scripts/typecheck.mjs -p tests/tsconfig.json；typecheck.mjs 识别 -b，不追加 --noEmit，不再先 build runtime。check-build.mjs 删除第二处 runtime->host 手写顺序；产物断言使用一份显式 emit 配置（target ES2023、module/moduleResolution NodeNext、strict、types ["node"]、outDir/declarationDir 指向临时目录、composite false、noEmit false），不 extends 根 composite 配置（避免 TS6379）；类型检查另用 noEmit 配置，两者不得混为一个。check-tsconfig-layout.mjs 的 PROJECTS 增加 shared；允许 tsconfig.build.json 但要求 files: [] 与完整 references；其他根 tsconfig.*.json 仍禁止。2.1 建立 references 时同步把 package 的 build/typecheck 切到 tsc -b，并把 tests/tsconfig 显式设为 composite:false（否则根 composite 继承会让 typecheck -p tests 报 TS6306），否则旧 tsc -p 会因未构建的引用失败；2.3 只删除旁路脚本、收敛 build.mjs 内部与 check-build、补齐 scripts include 并复核 tests/tsconfig 仍是 composite:false。2.1 先配置 #shared 的 ESLint alias/resolver 和 shared 元素，2.4 只删除 lib/runtime 例外并把禁止范围扩到 lib/**。

**Owner.** A.

**Inputs.** Current tsconfigs, build.mjs, typecheck.mjs, check-build.mjs, check-tsconfig-layout.mjs, package scripts.

**Outputs.** project reference graph, tsconfig.build.json, build/typecheck scripts, deleted bypasses, tests composite:false, scripts tsconfig includes.

**Failure behavior.** Referenced project not composite => TS6306; tests inheriting composite => TS6306/tsbuildinfo issues, prevented by composite:false; typecheck -b with --noEmit => TS5093/5094, prevented by no append; a source import of lib/ => ESLint/typecheck fail; a build:runtime caller => missing script/typecheck-layout fail.

**Acceptance.** rm -rf lib && npm run build runs one tsc -b + client and succeeds; tsc -b tsconfig.build.json directly produces the same artifacts; npm run typecheck does not pass --noEmit in its -b step; no build:runtime/build:host/typecheck:src/typecheck:runtime key remains; tests/tsconfig has composite:false; scripts/tsconfig includes every new script; check:tsconfig-layout and check:build pass.

风险：project references 的声明产物在冷启动时不存在，IDE 或单独 tsc -p src 可能报找不到 #shared。缓解：所有入口统一走 tsc -b；CI 与本地 gate 都从干净 lib/ 构建一次；文档写明先 build 再 IDE。

## A8 ADR 与文档的分工

**Mechanism.** 新建 docs/adr/README.md 与 15 个 ADR，编号和 slug 固定：

| ADR | 标题 | D | Implementation |
|---|---|---|---|
| 0001-ownership-directories | Ownership directories | D1 | A (directory/build foundation); B,C,D,E (ownership migration) |
| 0002-contracts-source-derived-generated | Contracts: source, derived, generated | D2 | B |
| 0003-composition-root | Composition root | D3 | B |
| 0004-request-context-gate-failure | RequestContext, declarative gate, one Failure | D4 | B |
| 0005-jobs-single-owner | Jobs have one owner | D5 | C |
| 0006-python-kernel-workflow-domains | Python kernel, workflow, domains | D6 | D |
| 0007-addon-layers | Addon layers | D7 | D |
| 0008-host-supervisor-client | Host supervisor and gateway client | D8 | E |
| 0009-build-project-references | Build with project references | D9 | A |
| 0010-test-layers-single-gate | Test layers and one gate | D10 | A |
| 0011-declarations-not-runtime | Declarations do not enter runtime | D11 | B |
| 0012-migration-one-boundary | Migrate one boundary at a time | D12 | A |
| 0013-version-and-compatibility | Version and compatibility | D13 | alpha-2a-foundation (addon 2.1.1 identity and fixture); alpha-2e-host-release (plugin alpha.2 and strict >=2.1.1 gate) |
| 0014-language-boundary-messages | Language boundary passes messages | D14 | D |
| 0015-blender-layout-package-name | Blender layout and package name | D15 | A |

每篇 Status: Accepted，正文使用六个二级标题 `## Status`、`## Context`、`## Decision`、`## Consequences`、`## Alternatives`、`## Implementation`；D1 和 D13 写多 owner。ADR 是决策记录，不是新的规则文件；规则仍写进现有文档。

**Docs.** docs/architecture.md 原位更新四单元、shared、构建图、gate、blender/ 布局；第 9 节仍成立的选择链接 ADR，被 D1-D15 取代的标 Superseded by ADR-xxxx，纯现状留在正文；第 11 节只留 archive 短说明。docs/architecture/ 保持不存在（回归检查，不执行 git mv）。docs/planning/refactor-roadmap.md 原位更新：删除 alpha-2d 的 scope/exit 中 strict >=2.1.1 host gate 与 2.1.0 rejection 的归属从句，只保留 2.1.1 settings/manifest；该 gate 的归属由 alpha-2e scope 与 :31 表达（:28 不再保留归属从句）；核对 :31 已为 “E completes the strict >=2.1.1 host gate”（不再按旧句修改）；E scope 已含 strict gate。docs/zh 更新 README 命令表、CONTRIBUTING 的 gate/build 命令、SECURITY 的 2.1.1 身份、animation-analysis 中受 gate 影响的命令。tests/README.md 写四层、expected-fail 生命周期、coverage base；AGENTS.md 命令表把 npm run gate 放首位，保留单层命令作为调试入口并注明 CI 不用。

**Future tasks.** 标记 superseded 的范围：0.1-0.12 全部由 A 的 M0 承接（0.7 的 stale Windows path 由 1.3 承接）；1.1 只有 shared/platform 部分标 Superseded by alpha-2a-foundation 2.1，shared/protocol 部分保留给 B；1.2 已标 Superseded by 2.1，保持；1.3 failure 仍归 B，加注 “A 2.2 只移动 availability，不实现 failure/result”；1.4 标 Superseded by 2.1/2.3；1.5 标 Superseded by 2.1/2.3/2.4；1.6 标 Superseded by 1.13/2.6；1.7 标 Superseded by 2.5。若某行已经是 superseded 文案，保留并只补 owner/任务号，不重复改写。

**Owner.** A.

**Inputs.** D1-D15 text, current architecture docs, roadmap, future tasks.

**Outputs.** docs/adr/README.md + 15 ADRs, updated architecture/roadmap/docs/zh/tests README/AGENTS, future task annotations.

**Failure behavior.** Missing ADR or missing Implementation owner fails 2.6 review; docs/architecture/ created fails agents-doc/check; a stale roadmap D-owner statement contradicts ADR-0013 and fails 2.6 grep; old-path checker fails on maintained docs.

**Acceptance.** Every ADR linked from index; 15 slugs exact; D13 contains both A and E; docs/architecture/ absent; docs/architecture.md no longer presents a superseded snapshot as permanent; roadmap no longer assigns strict host gate to D; docs/zh and tests/README updated; openspec validate alpha-2a-foundation --strict exits 0.

## Risks / Trade-offs

- 移动目录与包改名是一次大 diff。188 个 py + 77 个 addon py 的 import、路径字符串、config JSON、workflow 与测试断言都在一起，容易漏。缓解：old-paths.mjs 覆盖斜杠、裸 py/ 与点号 import；py-versions 重跑；移动、版本、fixture、zip、测试更新同一提交，不拆分出不可构建或假绿的中间态。
- 2.1.1 身份提前到 A，而严格兼容门在 E（D13）。在 A 与 E 之间，旧 2.1.0 addon 仍可能连上并因 import 失败。这是 alpha 内部窗口：插件版本仍是 alpha.1，未发布；E 在同一发布单元完成 >=2.1.1 门与 2.1.0 拒绝；settings schema 属 D（roadmap:31）。A 更新所有维护中的 2.1.0 文案/常量与测试，只保留 CHANGELOG、MIGRATIONS、config/py-versions 的模块 __version__、blender/python/dsh_blender_runtime 下 9 个模块的 __version__ 和 2.1.0 fixture 作为历史值。
- gate 表与 workflow 覆盖检查可能误伤。缓解：setup allowlist 固定且可审查；新增例外必须进表或改 allowlist 的同一 diff；--list 可审阅；workflow-coverage 打印 file:line。
- project references 冷启动/IDE 体验变差。缓解：统一 tsc -b；tsconfig.build.json 是唯一入口；文档写明先 build 再 IDE；错误信息指向 gate 的 typecheck 行。
- coverage 从 merge-base 计算在浅 clone 失败。缓解：无 base 时只报告不阻塞；CI coverage job fetch-depth: 0；--require 只在 CI coverage 行使用。
- expected-fail 变成永久豁免。缓解：--write 生成完整基线；--check 校验 new/stale/expired/unassigned/非法 owner；A_REPAIRED_FILES 禁止入表；route-contract 是唯一新增 A-caused source-text 例外，boundary-governance/command-contract 保留既有两条，10 个 check-spawn 测试只有 no-gate-spawn 基线；owner 按路径映射；E 的最终 gate 要求列表为空。
- 新增薄编排脚本 coverage-diff.mjs 可能被视为多一个入口。缓解：它不含 base 解析，只调用 coverage-base、diff-cover 和 check-coverage；grep 只允许 coverage-base.mjs 读取 COVERAGE_BASE_REF/merge-base。

## Migration Plan

每个阶段独立可 gate 绿、可 revert；回退单位：A0/A1 尚未提交时=丢弃工作树，A2=从 2.5 Step 0 的 checkpoint/tag 重置，A3=revert 2.5 提交之后的 diff；阶段内部不承诺逐 task commit 可回退。顺序如下。

1. A0 冻结与 gate（1.1-1.13）
   - 1.1 建 scripts/gate.mjs 与 31 行基线表，release-consistency.mjs 承接 release.yml:76-109；CI 仍可暂时保留旧步骤，但 gate 本地必须绿。
   - 1.2 接线 contract 两个 runner 与 tests/conftest.py；1.3 重写两个 workflow、删除两个 workflow 测试、加 workflow-coverage；1.4-1.8 写 characterization 与 fixture；1.9 建 test-layers/expected-fail 并处置 A-touched 测试；1.10 coverage-base/coverage-diff 与 config；1.11 删除 check:finalization 与 13 个原子别名，lint 与 check:exceptions 留到 1.13；1.12 加 old-paths report 行；1.13 文档。
   - 验收：npm run gate 绿；CI 只跑 setup + gate；--list 31/32 行；contract 两套测试可见；A-touched 文件不在 expected-fail；coverage 无 v2.6.2。
2. A1 shared 与构建图（2.1-2.4）
   - 2.1 建 shared、project refs、把 build/typecheck 切到 tsc -b、tests composite:false、#shared alias，搬四个模块，删桥；2.2 合并 availability、generator 两项；2.3 删除旁路、收敛 build.mjs 内部与 check-build、scripts include（只复核 tests composite:false）；2.4 只把 lib 禁止范围扩到 lib/**（bridge 文件例外已在 2.1 删除）。
   - 验收：clean tsc -b；grep runtime-bridge 空；availability corpus 单条消息；build.mjs 不构建 extension；lint 在 2.1 就绿。
3. A2 Blender 布局与身份（2.5）
   - 按 A6 原子提交：移动、改名、settings、py-versions、gateway generated、2.1.1、2.1.0 fixture、zip、.gitignore、consumer、old-paths blocking；2.5 内部允许 gate 红，Step 12 必须跑全表 gate（不是子集）后才绿。
   - 验收：old-paths 0；git check-ignore/ls-files 正确；pytest/addon/extension 检查绿；zip 单根 2.1.1；pack 路径正确。
4. A3 ADR 与收尾（2.6）
   - 15 ADR、architecture/roadmap/docs/zh/tests/AGENTS、future superseded、openspec validate。
   - 验收：ADR 索引完整；docs/architecture/ 不存在；roadmap 的 D13 owner 与 ADR 一致；gate 绿；validate exit 0。

A 不发布的中间状态：插件版本仍 3.1.0-alpha.1；addon 2.1.1 已存在但 host 严格门未启用。alpha-2b 从该状态开始。

## Open Questions

无。
