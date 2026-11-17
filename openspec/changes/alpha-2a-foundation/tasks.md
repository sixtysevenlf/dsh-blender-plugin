# Tasks

19 个顶层任务，A 拥有全部；1.x 是 A0 冻结与 gate，2.x 是 A1-A3。按顺序执行，每个任务结束时 npm run gate 不得有 failed：通常 exit 0；本机缺少 MSVC 时只允许 win-helper-build/e2e/check 三行 blocked（exit 3），其余 local:true 行必须 passed（1.1 之前不存在 gate，用其 Verify 直接命令；1.9 的两个阶段内部与 2.5 的 1-12 步内部允许中间红；任务结束必须无 failed，跨任务边界只有 2.5 允许中间态，见该任务头）。Paths 是预期的修改集合；Steps 需要的文件若未列，必须在同一 task 内把该文件加入 Paths 并记录到 fix log，否则停止并报告 lead；不得静默越界修改未列文件。commands 是 argv 字符串示例，默认 bash 语法；gate 表内部 argv 跨平台，Windows 使用等价 PowerShell/Git Bash 写法，verify 是任务级验收命令。depends 是硬依赖；同层可并行的任务在 depends 中写 none 或前置任务。

通用约束：不改产品行为；不新增 npm 依赖；不提交；不跑真实 Blender 的发布流程；local-workspace/ 只写 audit 日志；openspec validate 必须 exit 0；所有路径相对仓库根；开始前先运行 npm run setup:dev 建立 .venv（gate 的 requires:venv 行依赖它）。

## 1. A0 冻结与单一 gate

- [x] 1.1 建 gate 表与 release-consistency，31 行基线可跑

  Goal: scripts/gate.mjs 成为唯一 row 声明；release.yml:76-109 的版本一致性变成可本地执行的一行；npm run gate 可用。

  Depends on: none.

  Paths: scripts/gate.mjs; scripts/checks/release-consistency.mjs; scripts/check-blender-extension.mjs; scripts/stage-win-helper.mjs; scripts/tsconfig.json (只追加本任务脚本); tests/e2e/win_hidden_desktop.mjs; package.json (只加 gate script); config/plan-ids.json (把 docs/planning 与 docs/adr 加入历史扫描豁免); scripts/check-doc-paths.mjs (docs/planning、docs/adr、MIGRATIONS.md 的历史引用/孤儿跳过); tests/unit/js/contract/doc-paths-gates.test.ts (历史豁免后的 24 extended / 0 orphan / 5 missing 期望；当前 checker 26/1/14（测试期望仍是 25/0/7），5 条 missing 全在 docs/宿主集成-接口契约-v2.3增补.md); config/doc-links-baseline.json (按 --write-baseline 重写); scripts/build-win-helper.mjs (含空格路径下 cmd /c build.bat 的 cwd 修复); tests/unit/js/contract/ 不新增测试。

  Steps:

  1. 读 .github/workflows/release.yml:76-109 与 package.json:118-180，把版本规则抄成 release-consistency.mjs 的可导出纯函数，并提供可执行 main（直接 `node scripts/checks/release-consistency.mjs` 执行，不依赖 import 副作用）：VERSION 非空且匹配 /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/（与 release.yml:83 逐字符一致）；package.json version 等于 VERSION；src/constants.ts 的 PLUGIN_VERSION 等于 VERSION；extension/dsh_blender_bridge/gateway_schema.py 的 ADDON_PROTOCOL_VERSION 等于 config/gateway.json addon.protocol；blender_manifest.toml 的 version 等于 config/gateway.json addon.version；全部通过打印 VERSION OK。VERSION 缺失/为空 exit 1；任一不等 exit 1 并打印字段名、期望、实际。路径常量集中在 PATHS 对象，2.5 只改这个对象。
  2. 在 scripts/gate.mjs 写 ROWS 常量：字段严格为 id/title/commands/layer/local/runsOn/network/timeoutMs/requires/needs/writes；commands 是 string[][]。design.md A1 的 32 行表是 2.5 后的最终形态，不是 1.1 字面来源；按该表逐行套用 Row edits 回退到 1.1：去掉 old-paths 行，lint 不含 workflow-coverage/test-layers，typecheck 用现行命令（node scripts/typecheck.mjs -p runtime/tsconfig.json; node scripts/build.mjs runtime; node scripts/typecheck.mjs; node scripts/typecheck.mjs -p tests/tsconfig.json），format 不含 shared，build 从 1.1 起就是完整四段：node scripts/gen-routes.mjs; node scripts/gen-gateway-schema.mjs; node scripts/ensure-build.mjs --force; git diff --exit-code -- runtime/core/dispatcher/routes.generated.ts runtime/transport/gateway-schema.generated.ts extension/dsh_blender_bridge/gateway_schema.py（ensure-build --force 写 lib/.build-ok，后续 ensureBuild 才会复用），writes 含两份 TS generated、当前 extension 的 gateway_schema.py 与 lib/，matrix 与 linux-preview 的 needs 为 [build]；extension-build 与 coverage-python 用旧 extension 路径；unit/integration/contract 的 needs 为空，contract 的 requires 在 1.1 为 []（1.2 加入 python-contract 后才改为 venv），coverage-js 不加 build，coverage-check 引用尚未创建的 coverage-diff.mjs 仅作 local:false 占位；win-helper-build 的 requires 为 msvc，win-helper-e2e/check 通过 needs 继承；old-paths 到 1.12 才加入，不在 1.1 表里，得到 1.1 的 31 行。直接写 argv 命令，不调用 npm run lint、npm run check:finalization 等组合别名。1.1 的 format commands 精确为 `node node_modules/prettier/bin/prettier.cjs --check {src,tests,scripts,runtime}/**/*.{ts,mts,cts,js,mjs,cjs,json} *.{ts,json,yml,yaml} *.mjs .prettierrc.json .github/**/*.{yml,yaml}`（每个 glob 是一个 argv token，不带 shell 引号；spawn 不经 shell）；2.1 才在第一个 glob 加 shared。
  3. 实现 validateTable：重复 id、未知 needs/requires、needs 环、local 与 network 同时 true、writes 绝对路径或 ../、writes 已跟踪但同 row 没有 git diff --exit-code，任一项 exit 2 并列出全部错误。同时实现 --self-test：用内存中的坏表/好表断言重复 id、未知 needs、依赖环、local+network、越界 writes、tracked write 无 git diff 各自 exit 2，以及 passed/failed/blocked 到 0/1/3 的映射、needs 含 failed 时 blocked、--only 选中 runsOn 不匹配行时 blocked、缺 requires 时 blocked，以及 writes 只在首行前清理一次且不删 tracked 路径（用临时目录/内存记录断言）；不写仓库文件、不启动行，exit 0 表示自测通过。
  4. 实现选择与执行：默认只选 local:true 且 runsOn 含当前平台的行，平台不匹配的 local 行直接跳过；--only 显式选中但 runsOn 不匹配时 blocked。先解析 --only（id[,id] 与 = 形式，重复取并集），按 needs 先于依赖行的拓扑顺序展开闭包并执行；同层按表顺序；needs 含 failed/blocked 时本行 blocked；缺少 requires 时 blocked。requires 检测按 design A1：venv 用 PYTHON 或 .venv/bin/python（Windows .venv/Scripts/python.exe）；blender 用 BLENDER_BIN、DSH_BLENDER_EXE 或 .cache/blender-4.2.10/blender；msvc 用 PATH 上的 cl 或 vswhere 找到的 VS Build Tools cl；每个候选必须存在且可执行，缺失 blocked 并打印候选。命令首 token python/blender 替换为解析出的解释器/可执行文件；requires:venv 的行把解析出的解释器写入子进程 PYTHON，供 node 脚本使用（coverage-diff 优先 process.env.PYTHON）；requires:blender 的行把解析出的路径写入 BLENDER_BIN 与 DSH_BLENDER_EXE，供 check-blender-extension 与 linux-preview e2e 使用。执行命令用 spawn(argv, shell:false)，捕获 stdout/stderr 到行缓冲，超时杀进程树；唯一例外是 win32 的 npm token：通过 process.env.ComSpec /d /s /c 执行并按 Windows 规则引用固定表参数。passed/failed/blocked 映射退出码 0/1/3；遇到 failed 停止后续行；只有 blocked 时继续无依赖行，最终 exit 3；全 passed exit 0。
  5. 实现 --list：输出 JSON {version:1, rows:[...]}，字段完整，exit 0。实现默认运行与 --only 运行前的一次性 writes 清理：只在第一行之前删除 selected rows 中未跟踪或 ignored 的 writes 路径，行与行之间不清理；需要消费前一行产物的 row 用 needs 表达；tracked 路径不得出现在未配对 git diff 的 row。
  6. 创建两个薄 helper 供平台行使用：scripts/check-blender-extension.mjs 复用现有 CI 的 Blender 4.2.10 validator 行为（验证 blender/addon 或 extension 下的 zip，路径常量 2.5 更新；不在本地伪造无效 zip 负例）；scripts/stage-win-helper.mjs 把 native/win-hidden-desktop/out 复制到 vendor/win-hidden-desktop（先清空目标），使 check:win-helper --packed 可执行。同时修正 tests/e2e/win_hidden_desktop.mjs 的默认 helper 路径：从 tools/win-hidden-desktop/out/dsh-blender-hidden-desktop.exe 改为一个字符串常量 native/win-hidden-desktop/out/dsh-blender-hidden-desktop.exe 再 resolve（不要拆成 join 的多个段，否则 Verify 的连续串检查会误报）；保留 --helper 显式覆盖。给 --json 写入补 mkdirSync(path.dirname(jsonPath), { recursive: true })，与 linux_preview_see.mjs 对齐；两者/该脚本都不改变产品行为，不新增依赖。把 scripts/gate.mjs、scripts/checks/release-consistency.mjs、scripts/check-blender-extension.mjs、scripts/stage-win-helper.mjs 追加到 scripts/tsconfig.json include（只追加本任务文件，不重写数组）。
  7. package.json 增加 gate: "node scripts/gate.mjs"；不改其他 script。
  8. 首次运行 npm run gate 前先 git add -A 暂存本任务改动（gate 的 build 行做 index-vs-worktree 比较；不 commit），再按失败逐行修命令（只允许改 gate 表或补缺失脚本，不改产品代码）；把 baseline 通过所需的 setup 前置（venv、node_modules）写进 1.13 文档。
  9. 在 gate 表顶部注释与 1.13 文档写明：每个 task 跑 gate 前先 `git add -A` 暂存本任务改动（不 commit，最终提交由 lead 执行）；gate 的 git diff 行比较 index 与 worktree，CI 比较提交后的树。不要把未暂存改动当成产品失败。
   10. 在 1.1 就把 config/plan-ids.json 的 skipDirs 增加 docs/planning 与 docs/adr，并在 scripts/check-doc-paths.mjs 增加 HISTORICAL_DOC_REFS = MIGRATIONS.md、docs/planning/**、docs/adr/**：从 extendedDocs 与 extendedSet 中排除这些文档（因此不计 extendedCount、不检查 orphan/幽灵路径），relative-link 检查循环跳过它们；normal 文档仍全检。否则 docs/planning/refactor-roadmap.md 会让 1.1 的 lint 行从第一次 gate 就红；1.12 复用同一历史集合，不重复实现。同时把 tests/unit/js/contract/doc-paths-gates.test.ts:73/:75/:82 的 25/0/7 改为 24/0/5，:84-92 的期望列表删除两条 MIGRATIONS.md 条目。实现后 extendedCount 从 26 降到 24、orphan 从 1 降到 0、missingRefs 从 14 降到 5；运行 node scripts/check-doc-paths.mjs --write-baseline 重写 config/doc-links-baseline.json，再以 --enforce 证明 24/0/5；重写后必须把该文件的 review.reason 改为当前 5 条 missing 的说明（全在 docs/宿主集成-接口契约-v2.3增补.md），不要保留旧的 seven missing refs 文本，--write-baseline 会原样保留旧 review。

  Verify:

      node scripts/gate.mjs --list
      npm run gate
      node scripts/gate.mjs --only contract
      node scripts/gate.mjs --self-test
      node scripts/check-plan-ids.mjs --enforce
      node scripts/check-doc-paths.mjs --enforce
      VERSION=3.1.0-alpha.1 node scripts/checks/release-consistency.mjs
      env -u VERSION node scripts/checks/release-consistency.mjs; test $? -eq 1
      VERSION= node scripts/checks/release-consistency.mjs; test $? -eq 1
      VERSION=9.9.9 node scripts/checks/release-consistency.mjs; test $? -eq 1
      node scripts/gate.mjs --list | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s); if(!j.rows.some(r=>r.id==='release-consistency')) process.exit(1); console.log('row ok')})"
      node -e "const t=require('node:fs').readFileSync('tests/e2e/win_hidden_desktop.mjs','utf8'); if(!t.includes('native/win-hidden-desktop/out/dsh-blender-hidden-desktop.exe')) process.exit(1)"

  Acceptance: --list 恰好 31 行 id 唯一；--self-test 对六类坏表分别 exit 2，且对状态映射、blocked 选择与 writes 清理断言通过；check-plan-ids --enforce 与 check-doc-paths --enforce 在 docs/planning、docs/adr、MIGRATIONS 的历史文档存在时 exit 0，且 check-doc-paths 输出 24 extended / 0 orphan / 5 missing；npm run gate 无 failed（本机无 MSVC 时 win-helper-build/e2e/check 三行 blocked、exit 3，其余 local:true passed，fix log 记录该环境差异；有 MSVC 时必须全 passed）；--only contract 只跑 contract 及其 needs；win-helper-e2e 与 linux-preview 两条平台行的 writes 都在 local-workspace/audit 下且 git check-ignore 命中，仓库根不出现 e2e JSON；release-consistency 在 VERSION 正确时打印 VERSION OK、缺失/为空/不等时 exit 1；win_hidden_desktop.mjs 默认 helper 指向 native/win-hidden-desktop/out；表中不存在 npm run lint 或 npm run check:finalization。

- [x] 1.2 接线 contract 两个 runner，提升 booted_runtime

  Goal: tests/contract 与 tests/contract/python 被 runner 收集；Python contract 可 import 包而不拉起 bpy；tests/conftest.py 提供全仓共享的 booted_runtime。

  Depends on: 1.1.

  Paths: vitest.config.ts; scripts/test.mjs; scripts/gate.mjs (contract 行加 python-contract); package.json (test:python-contract); tests/conftest.py; tests/unit/python/conftest.py; tests/contract/smoke.test.ts; tests/contract/python/test_smoke.py; tests/contract/python/test_addon_commands.py.

  Steps:

  1. vitest.config.ts include 增加 tests/contract/**/*.test.ts；保留 tests/unit 与 tests/integration；exclude 不变。
  2. scripts/test.mjs：runJs 的 contract 分支改为同时跑 tests/contract 与 tests/unit/js/contract；VALID 增加 python-contract；新增 runPythonContract() 执行 PYTHON -m pytest tests/contract/python；main 的 switch 增加该 mode；package.json 增加 test:python-contract: "node scripts/test.mjs python-contract"。同时把 scripts/gate.mjs 的 contract 行 commands 改为 [["node","scripts/test.mjs","contract"],["node","scripts/test.mjs","python-contract"]]，并把该行 requires 由 [] 改为 venv；这是 1.2 对 1.1 基线的唯一 row 修改。`--` 之后的 token 只追加给 Vitest（`vitest run <dir> <filters...>`，按 vitest 文件名子串语义）；contract 模式的 pytest 永远跑整个 tests/contract/python，不接收任何过滤器；python/python-contract/extension-unit/e2e 模式出现 `--` 参数时 console.error + exit 2，不得静默忽略。
  3. 把 tests/unit/python/conftest.py 的 booted_runtime、bpy_stub、dsh_rt_kernel、offline_bootstrap 加载逻辑合并进既有的 tests/conftest.py；当前 tests/conftest.py 只有 ROOT/HELPERS sys.path、没有 fixture，合并时保留这两行，不声称保留不存在的 fixture。ROOT 用 Path(__file__).resolve().parents[1]（tests 的上一级是仓库根），PACKAGE_ROOT = ROOT / "py"（2.5 改为 ROOT / "blender/python"），RUNTIME = PACKAGE_ROOT / "dsh_runtime"（2.5 改为 dsh_blender_runtime）。不要用 parents[2] 或 parents[3]。fake bpy 的安装只能发生在测试显式请求 booted_runtime 时，不得 autouse 或在模块导入时安装；tests/e2e 不请求它，因此仍使用真实 Blender。tests/unit/python/conftest.py 的内容全部迁入 tests/conftest.py 后删除该文件。
  4. 确认 pyproject.toml testpaths 仍只有 tests/unit/python 与 tests/integration/python；不加入 tests/contract/python。npm run test:python 不重复收集 contract。
  5. tests/contract/smoke.test.ts 只断言 vitest 能 import runtime 公共入口并返回版本；tests/contract/python/test_smoke.py 断言 pytest 能 import dsh_runtime 且 Path(dsh_runtime.__file__).resolve() 位于 PACKAGE_ROOT 下；booted_runtime 不负责返回路径。
  6. test_addon_commands.py 把 ROOT/"extension/dsh_blender_bridge" 插入 sys.path，直接 import command_registry；该模块纯数据、顶部不 import bpy，不 import 包 __init__。加载后断言 REGISTERED_COMMAND_COUNT=25、WIRE_COMMAND_COUNT=26、COMMAND_NAMES/WIRE_COMMANDS 集合、每个 spec.handler 是非空且唯一的属性名字符串；contract 层不 import server.py（它 import bpy），因此不断言 handler 可解析；解析行为由既有 addon unit 测试覆盖。测试结束从 sys.modules 删除 command_registry。2.5 只改路径常量。
  7. test_python_api.py 由 1.6 创建；本任务只保证 booted_runtime、python-contract mode 与 test_addon_commands 可运行。仓库当前没有 KNOWN_FAILURES；不得引入第二套豁免清单。

  Verify:

      node scripts/test.mjs contract -- smoke
      node scripts/test.mjs python-contract
      node scripts/test.mjs python
      node -e "const cp=require('node:child_process'); const r=cp.spawnSync(process.execPath,['scripts/test.mjs','python-contract','--','x'],{stdio:'pipe'}); if(r.status!==2) process.exit(1)"
      python -c "import pathlib; p=pathlib.Path('tests/conftest.py'); t=p.read_text(); assert 'parents[1]' in t; assert 'HELPERS' in t; assert 'booted_runtime' in t"

  Acceptance: contract 输出包含 tests/contract 与 tests/unit/js/contract；gate 的 contract 行同时含两个 test.mjs 模式；python-contract 只跑 tests/contract/python；python 模式不收集 tests/contract/python；test_addon_commands 在没有 bpy 的 venv 里通过且只断言 handler 字符串；test_python_api 的创建与行为测试留给 1.6。

- [x] 1.3 重写两个 workflow，新增 workflow-coverage，删除两个 workflow 测试

  Goal: CI 只跑 setup + gate；workflow 的策略由 scripts/checks/workflow-coverage.mjs 断言，不再由读 YAML 的 vitest 断言。

  Depends on: 1.1, 1.2.

  Paths: .github/workflows/pr.yml; .github/workflows/release.yml; scripts/checks/workflow-coverage.mjs; scripts/tsconfig.json (只追加本任务脚本); scripts/gate.mjs (lint 行加 workflow-coverage); tests/unit/js/contract/ci-workflow.test.ts (删除); tests/unit/js/contract/release-workflow.test.ts (删除); tests/unit/js/contract/boundary-governance.test.ts.

  Steps:

  1. 重写 pr.yml 为 4 个 job：gate（ubuntu，checkout、setup-node 24、npm ci --legacy-peer-deps、node scripts/setup-dev.mjs、npm run gate）；windows-gate（windows，同样 setup 后 npm run gate -- --only win-helper-build,win-helper-e2e,win-helper-check）；blender-gate（ubuntu，setup、sudo apt-get install xvfb libgl1 libegl1 libxkbcommon0 libxi6 libxxf86vm1 libxfixes3 libxrender1 libsm6 libice6 libxrandr2 libxinerama1 libxcursor1 libgomp1、缓存/下载 Blender 4.2.10 并校验 sha256，export BLENDER_BIN=$PWD/.cache/blender-4.2.10/blender 与 DSH_BLENDER_EXE=$BLENDER_BIN，再 npm run gate -- --only blender-validate,linux-preview）；coverage-gate（ubuntu，fetch-depth 0、git fetch --no-tags origin main:refs/remotes/origin/main、setup-node 24、npm ci --legacy-peer-deps、node scripts/setup-dev.mjs（pytest-cov 由 setup-dev 安装进 venv，不对 system Python 执行 pip install）、npm run gate -- --only coverage-js,coverage-python）。coverage-check 在 1.10 创建 coverage-diff.mjs 后才加入本 job；1.3 不选它，否则 CI 会因缺口脚本失败。所有 job 加 timeout-minutes；top-level permissions contents: read；action 全部 pin 40 位 SHA；checkout persist-credentials: false。
  2. 删除 pr.yml 的 addon job、extension job、windows-helper job、linux-preview-see 旧 job 与 static-and-tests 旧步骤；这些行为已由 gate 行覆盖。保留 pull_request、workflow_dispatch 与 push: main 三个触发器（全部只调 gate-only job；push main 是合并后验证，不是旁路）。Blender 下载仍是 setup（非 gate 命令），但版本校验和 sha256 固定写在 workflow。
  3. 重写 release.yml，保留现有四个 workflow_dispatch 输入：version（required string）、dry_run（boolean，default true）、publish_npm（boolean，default false）、publish_extension（boolean，default false）。保留现有 draft/publish 安全门：draft-release 的 Require main branch、Check tag and release do not exist；publish-extension 的 Refuse a prerelease marketplace upload 与 Require the extension upload token。沿用现有 action 40 位 SHA 与 Blender 4.2.10 sha256 字面量，不写占位符；新增 action 必须 pin 40 位 SHA。
     - verify job：checkout fetch-depth 0、git fetch --no-tags origin main:refs/remotes/origin/main、setup node/python、node scripts/setup-dev.mjs、下载 Blender 4.2.10 并校验 sha256，export BLENDER_BIN 与 DSH_BLENDER_EXE；gate 步骤 env: VERSION: ${{ inputs.version }}，先运行 npm run gate（全部 local 行，恢复发布前 typecheck/lint/format/test），再运行 npm run gate -- --only release-consistency,parity,blender-validate,coverage-js,coverage-python（1.10 创建 coverage-diff.mjs 后再把 coverage-check 加入这一行）；保留现有 Clean-install smoke 步骤 `npm run smoke:install`，作为 gate 后 allowlist 的 verify 检查；verify 只验证，不生成发布资产。
     - windows-helper job：运行 npm run gate -- --only win-helper-build,win-helper-e2e，然后 stage 步骤用 node scripts/stage-win-helper.mjs（从 native/win-hidden-desktop/out 到 vendor），再 npm run check:win-helper -- --packed，上传 win-hidden-desktop artifact；package needs: [verify, windows-helper]。
     - package job：checkout/setup/install、下载 win-hidden-desktop artifact、npm run gate -- --only package、再 npm run check:win-helper（release windows-helper/package allowlist 中的 post-gate 检查）；然后保留 release-assets 生成：mkdir -p release-assets、npm pack --json --pack-destination release-assets、cp extension/dsh_blender_bridge.zip release-assets/、sha256sum 生成 SHA256SUMS、printf extension-release-notes.md、tar -tzf 校验 vendor 文件、cat SHA256SUMS、upload-artifact release-assets。
     - draft-release needs: [verify, package]，if: ${{ !inputs.dry_run }}，environment: release，gh release create ... release/*.tgz release/*.zip release/SHA256SUMS。
     - publish-extension needs: [verify, package]，if: ${{ !inputs.dry_run && inputs.publish_extension }}，environment: release，下载 artifact 到 release/（与现 workflow 一致；zip 与 notes 都在该目录），require BLENDER_EXTENSIONS_TOKEN，npm run publish:extension -- --zip release/dsh_blender_bridge.zip --extension-id dsh_blender_bridge --manifest extension/dsh_blender_bridge/blender_manifest.toml --notes-file release/extension-release-notes.md。
     - publish-npm needs: [verify, package, draft-release]，if: ${{ !inputs.dry_run && inputs.publish_npm }}，environment: release，permissions id-token: write，下载 artifact 到 release/，按版本选择 NPM_TAG（含 - 用 alpha，否则 latest），执行 npm publish ./release/*.tgz --access public --provenance --tag "$NPM_TAG"。
  4. 删除 tests/unit/js/contract/ci-workflow.test.ts 与 release-workflow.test.ts；按 design.md A3 的两张去向表逐条确认已有承接：15 个 it 中 14 个（1-13、15）有 workflow-coverage/gate/release-consistency 承接，第 14 个（git out of check-build）明确删除并说明；5 个 release it 全部有承接。release-workflow.test.ts 的 NPM_TAG/--tag 断言必须由 workflow-coverage 的 publish 规则承接。boundary-governance.test.ts 把“workflow 含 check:python-imports 且在 lint 之后”改为“workflow 含 npm run gate”，保留 package.json 的 check:python-imports 调试别名与 AGENTS/scripts README 断言。
  5. 写 scripts/checks/workflow-coverage.mjs：不使用 YAML 依赖；先合并反斜杠续行，再按未加引号的 && 与 ; 切分命令；随后对每条命令按未加引号的 | 拆成 pipeline stage 逐段做 argv-prefix 校验：引号内不切分，管道不是命令边界，但每个 stage 都必须匹配 allowlist（echo ... | sha256sum -c -、tar -tzf ... | grep -E ... 因此按 stage 通过）；任何 stage 不在 allowlist 即失败；`(cd ...)` 去外层括号后递归校验；行首的 if/then/else/fi、`[[ ]]`、`[ ]`、变量赋值不是命令；if/elif 去掉关键字后校验其条件命令，`[ ]`/`[[ ]]` 内的 test 语法整段视为控制流；分支体内的 echo/printf/exit/set/true/false/cd 是控制命令，不要求在 allowlist 中，但不能豁免其后的 gate/build 命令）；解析 name/run/uses/env/needs/permissions；实现 design.md A1 的 gate invocation、allowlist、PR 策略、release 策略、package 策略、static 策略六组规则；release 规则必须显式断言 publish-npm job 有 id-token: write、npm publish 命令含 --provenance 与 --tag "$NPM_TAG"、NPM_TAG 按预发布选 alpha 否则 latest；这些断言是 release-workflow.test.ts:40-49 的替代；错误打印文件:行号；退出 1。allowlist 按 argv 前缀匹配（允许附加参数，npm ci 允许 --legacy-peer-deps，python -m pip install 允许 -r 文件），setup allowlist 包含 npm ci、npm install、python -m pip install、node scripts/setup-dev.mjs、node scripts/stage-win-helper.mjs、python -c 且第三段以 import cv2 开头（其余 python -c 失败）、sudo apt-get、git fetch --no-tags origin main:refs/remotes/origin/main、mkdir -p .cache、curl -fsSL、sha256sum -c、tar -xJf、.cache/blender-4.2.10/blender --version、BLENDER_BIN/DSH_BLENDER_EXE export、New-Item、echo/printf/exit/set/true/false/cd（控制命令）；condition allowlist 包含 git rev-parse、gh release view；release verify allowlist 包含 npm run smoke:install；release windows-helper 与 package allowlist 包含 npm run check:win-helper（argv 前缀允许无附加参数）；release package 的 fragment allowlist 只作用于 “Pack npm tarball and checksums” step，按未加引号的 &&/; 切分后的片段固定为 mkdir、npm pack --json --pack-destination、cp（仅 release-assets）、cd release-assets、sha256sum、printf、tar -tzf、grep、cat（引号内的分号不切分）；upload-artifact 是 action，不是 run 命令；release publish allowlist 精确包含 npm publish、gh release、`npm run publish:extension --` 与 gh 命令；`echo ... | sha256sum -c -`、`tar ... | grep` 的每个 stage 分别匹配 `echo`/`sha256sum -c`/`tar -tzf`/`grep`。gate 调用必须是 npm run gate 或 npm run gate -- --only <ids>；任何裸 node scripts/coverage-diff.mjs 都是失败。实现 --self-test：用内存字符串夹具覆盖引号内 ;/&&、反斜杠续行、if/then/else/fi、管道 stage、括号子 shell、未知 row id、tag-pin action、publish job 缺 gate、publish 缺 --provenance、publish 缺 id-token: write、prerelease 版本选 alpha tag；正常运行时先跑同一套自测，自测失败 exit 1。
  6. 把 workflow-coverage 加入 gate 的 lint 行，位置在 check-tsconfig-layout 之后（1.9 才把 test-layers 放在其后）；失败通过 lint 行暴露。把 scripts/checks/workflow-coverage.mjs 追加到 scripts/tsconfig.json include（只追加本任务文件）。
  7. 用 node scripts/checks/workflow-coverage.mjs 自检；把 pr.yml/release.yml 中每一条剩余 run 命令逐条归类为 setup、gate、发布三类。

  Verify:

      node scripts/checks/workflow-coverage.mjs
      node scripts/checks/workflow-coverage.mjs --self-test
      node scripts/gate.mjs --list
      ! git grep -n -E "npm run (lint|check:finalization|test:unit|test:integration|test:contract|build)" -- .github/workflows

  Acceptance: 两个 workflow 中没有被 workflow-coverage 判为越界的命令；PR 触发器为 pull_request、workflow_dispatch、push: main，且全部只调 gate-only job，release 只有 workflow_dispatch；所有 uses 是 40 位 SHA；两个已删测试不在 tests/unit/js/contract；gate --list 的 lint 行包含 workflow-coverage；workflow-coverage 对故意新增的 npm run build 报 file:line；验证后按“改写正确版本 → git add -A → 追加故意违规 → 运行 workflow-coverage → git restore --worktree -- .github/workflows”的顺序从 index 还原；不得在未暂存正确版本时 restore；workflow-coverage --self-test exit 0；正常模式在 workflow 的 --only 引用不存在的 gate row id 时 exit 1（用内存/临时夹具验证，不删除真实 gate 表）；publish 缺 --provenance、publish 缺 id-token: write 或 prerelease 选 latest tag 时自测失败 exit 1；workflow 含 `git fetch --no-tags origin main:refs/remotes/origin/main` 时必须通过，缺少 `--no-tags` 或 refspec 不同时必须 exit 1。

- [x] 1.4 固定 action 集合，创建 public-contract.json 临时形状

  Goal: 六工具、action、families/ops 从公开导出与 fixture 固定，不再读源码文本。

  Depends on: 1.2.

  Paths: src/tools/action-sets.ts; src/tools/session/index.ts; src/tools/op/index.ts; src/tools/run/index.ts; src/tools/run/execute.ts; src/tools/session/execute.ts; scripts/check-structure.mjs (TARGET_FILES 加 action-sets); tests/contract/public-surface.test.ts; tests/fixtures/public-contract.json.

  Steps:

  1. 新建 src/tools/action-sets.ts：

         export const TOOL_NAMES = ["blender_inspect","blender_op","blender_py","blender_run","blender_see","blender_session"] as const;
         export type ToolName = (typeof TOOL_NAMES)[number];
         export const TOOL_ACTION_SETS: Record<ToolName, readonly string[]> = { ... };

     数组值使用 design.md A2 的 fixture 临时形状；blender_py/blender_see/blender_inspect 为空数组。
  2. 改 5 处 ACTIONS：src/tools/{op,run,session}/index.ts 的 schema 描述改用 TOOL_ACTION_SETS.blender_op、TOOL_ACTION_SETS.blender_run、TOOL_ACTION_SETS.blender_session（具名属性，不用 TOOL_NAMES[i] 索引）；src/tools/run/execute.ts 删除本地 ACTIONS 数组，改用 TOOL_ACTION_SETS.blender_run；src/tools/session/execute.ts 删除本地 Set，改用 new Set(TOOL_ACTION_SETS.blender_session)。py/see/inspect 没有 action 参数，不改。不改变参数 schema、handler、返回；action 成员集合保持现状。scripts/check-structure.mjs 的 TARGET_FILES 加入 src/tools/action-sets.ts。
  3. 创建 tests/fixtures/public-contract.json，字段与 design.md A2 临时形状完全一致（tools/toolNames/toolActions/routes/routeDefs/families/ops/commands/wireCommands/protocol/addon/addonTarget）。
  4. public-surface.test.ts import TOOL_NAMES、TOOL_ACTION_SETS 与 fixture；断言 fixture 的 toolNames 等于 [...TOOL_NAMES]，toolActions 等于 TOOL_ACTION_SETS 的浅拷贝，tools 等于 6，六个名字排序后与列表一致；不读 .ts 文本，不 import 工具执行内部。
  5. 交叉检查 capability.lock.json：tools 数组与 fixture 的 toolNames 一致；families_count/ops_count 与 fixture 的 families/ops 总数一致；family 名集合与 capability.lock 的 families[].f 一致；每个 family 的 op 计数与 capability.lock 的 families[].ops 相同，总和 239。fixture 不承载 family 明细，不要给它加字段；assert 失败信息同时打印两份来源路径。
  6. 记录 capability.lock.json 是 catalog 明细 fixture，public-contract 是公开 surface fixture；在 public-surface.test.ts 顶部注释这一点，测试断言二者重叠字段一致，不声称唯一计数来源。

  Verify:

      node scripts/test.mjs contract -- public-surface
      node scripts/test.mjs unit -- tests/unit/js
      node scripts/typecheck.mjs -p tests/tsconfig.json

  Acceptance: public-surface 通过且不出现 fs.readFileSync 源文本；把 TOOL_ACTION_SETS 某个数组加一项后 public-surface 与 execute.ts 的运行时校验同时变化（不得只改一边）；capability.lock 工具名/计数与 fixture 对拍通过；git diff 只涉及 action-sets.ts、op/run/session 三个 index.ts、run/execute.ts、session/execute.ts、check-structure.mjs、public-surface.test.ts 与 public-contract.json。

- [x] 1.5 固定 routes 与 RouteDefs

  Goal: 29 条契约路径与 23 个 RouteDef 由公开导出固定，routeDefs 进入 fixture。

  Depends on: 1.4.

  Paths: tests/contract/routes.test.ts; tests/fixtures/public-contract.json (routeDefs 已存在，不新增字段).

  Steps:

  1. 从 runtime/http/routes/index.ts import CONTRACT_ROUTES 与 createRoutes；从 fixture 读 routes=29、routeDefs=23。
  2. 用 `createRoutes({} as unknown as HttpRouteDeps)` 构造（只检查路由表，不调用任何 handler，也不读 runtime 状态；该 cast 仅用于形状检查）；断言 CONTRACT_ROUTES 是 29 个唯一路径；createRoutes 返回 23 个 RouteDef；每个 CONTRACT_ROUTES 路径被某 RouteDef 的 paths 数组、exact 或 prefix 覆盖（paths 覆盖 22 条，/host 的 exact/prefix 覆盖 7 条）；RouteDef 字段只断言 method/paths/exact/prefix 的存在性，不复制 gate 元数据。
  3. 测试文件名与收集路径固定；不写 toHaveLength(29) 这种裸字面量，计数从 fixture 读。

  Verify:

      node scripts/test.mjs contract -- routes

  Acceptance: routes 通过；把 createRoutes 的一个 RouteDef 删除后测试失败并打印缺失路径；fixture 的 routeDefs 缺失时失败。

- [x] 1.6 固定 ops、addon 命令与 Python API

  Goal: 36/239 与 25/26 由公开导出固定；Python 域地址可枚举；已知失败只有一套 expected-fail。

  Depends on: 1.2, 1.4.

  Paths: tests/contract/ops.test.ts; tests/contract/python/test_addon_commands.py; tests/contract/python/test_python_api.py (本任务创建); tests/expected-fail.json (本任务创建 version 1 并填 behavior 条目).

  Steps:

  1. ops.test.ts 从 runtime/engine.ts 的公开 re-export 取 PLAN_CATALOG；断言 family 名集合、每个 family 的 op 名唯一性、总数 239；不读 catalog/data.ts 源文本。
  2. 与 capability.lock.json 交叉检查：ops 总数、family 名集合与 per-family 计数逐项一致；fixture 只对拍 ops 总数，不要求 family 明细；命令计数不在这里断言，留给 test_addon_commands。
  3. test_addon_commands.py 已由 1.2 建；本任务补全命令名与 handler 非空/唯一断言（不解析 server 属性），并与 config/gateway.json addon.protocol=13 对照。
  4. 创建 tests/contract/python/test_python_api.py：对 py/dsh_runtime/modules.json 的每个地址执行 import + API 存在 + help/selftest JSON + 失败信封；已知失败写 tests/expected-fail.json 的 kind:"behavior" 条目：id、address、owner=alpha-2d-blender（behavior 条目固定 D）、expires、reason；测试只按该文件断言，不再维护 KNOWN_FAILURES 或任何第二套豁免。1.9 的 --write 必须保留这些 behavior 条目。
  5. 与 1.4/1.8 的 fixture 做重叠计数对拍：ops 239 同时对照 capability.lock 与 public-contract；命令 25/26 对照 command_registry 常量，不写进 capability.lock。

  Verify:

      node scripts/test.mjs contract -- ops
      node scripts/test.mjs python-contract
      ! git grep -q "KNOWN_FAILURES" -- tests

  Acceptance: ops 与 capability.lock 明细一致；addon 命令在无 bpy 下通过且 handler 断言只检查非空字符串；test_python_api 只报 expected-fail 中的 behavior 条目，这些条目的 owner 只能是 alpha-2d-blender；仓库 tests/ 下无 KNOWN_FAILURES（阴性断言）。

- [x] 1.7 建 availability corpus 并在 runtime 上固定

  Goal: availability 的 canonical 行为由 runtime 的公开入口固定；host 的重复 stage 消息不写成通过，也不进 expected-fail，留给 2.2 合并后断言。

  Depends on: 1.2.

  Paths: tests/fixtures/availability-corpus.json; tests/contract/availability.test.ts.

  Steps:

  1. 用 config/availability.json 的 9 个 stage、requiredFields、fallbackKinds 构造 corpus：正常、stage 缺失、root_cause 缺失、fix 缺失、fallback 缺失、evidence 缺失、unknown fallback kind、legacy execute_code 别名、legacy execute-code 别名；每条有 id、input、expected（ok、messages 按字段、stage 归一化结果、legacy 归一化结果）。
  2. canonical expected 采用“每个缺失字段一条消息”，stage 缺失只记一条 "stage is missing"。
  3. availability.test.ts 只 import runtime/core/availability.js（网关侧真实入口；runtime/engine.ts 不导出 availability，也不要为它新增导出，否则会触发 config/facades.json 的 check-no-shims），读取 corpus，逐案深比较；本任务不测试 host 的重复消息，不写 expected-fail。
  4. 不修改 src/contracts/availability.ts 或 runtime/core/availability.ts；本任务只加测试与 fixture。
  5. 把 corpus 的 case id 列表写入测试失败信息，失败时打印 case id、expected、actual。

  Verify:

      node scripts/test.mjs contract -- availability

  Acceptance: runtime 全部 corpus 通过；没有 host 重复消息的 expected-fail 条目；availability.test.ts 显式断言 corpus 的 case id 集合与 fixture 一致；本任务不使用 1.9 的 expected-fail 来检查 corpus。

- [x] 1.8 完成 fixture，新增 2.1.0 legacy addon fixture

  Goal: 临时 fixture 有 addonTarget 2.1.1；2.1.0 zip 作为负向 fixture 被跟踪；fixture 与 capability.lock 的重叠字段全部对拍。

  Depends on: 1.4, 1.5, 1.6.

  Paths: tests/fixtures/public-contract.json; tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip; tests/contract/addon-fixture.test.ts; .gitignore (只加 fixture 例外); package.json (files 增加 fixture 否定规则).

  Steps:

  1. 检查 public-contract.json 的临时形状完整：tools/toolNames/toolActions/routes/routeDefs/families/ops/commands/wireCommands/protocol/addon=2.1.0/addonTarget=2.1.1；不提前写 legacy 字段（2.5 写）。
  2. 从当前 extension/dsh_blender_bridge.zip 复制到 tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip；在 .gitignore 的 *.zip 规则后加 !tests/fixtures/addon/*.zip（保留原 !extension/dsh_blender_bridge.zip，2.5 再替换）；在 package.json#files 的 tests 段加入 "!tests/fixtures/addon/*.zip"（放在 tests 之后、其他 tests 否定规则旁边），否则 npm pack 会把 2.1.0 fixture 当成第二个 zip；执行 git add tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip，使 ls-files 可验证（不提交）。
  3. 校验 zip 含 blender_manifest.toml 且版本 2.1.0；zip 内部单根由 build-extension 构建期检查，不在本任务重复实现；用 node:crypto 计算 sha256 并记录在 2.5 要填的 legacyAddonSha256；本任务先不写字段。
  4. addon-fixture.test.ts 断言 zip 存在、非空、manifest 版本 2.1.0；不扫描测试源码判断“是否正向样本”，不重复断言 zip 单根（构建脚本已覆盖）。
  5. 交叉检查 fixture 与 capability.lock 的重叠字段：fixture.tools === cap.tools_count；fixture.toolNames 与 cap.tools 数组逐项相等；fixture.toolActions 的键集合等于 cap.tools；fixture.families === cap.families_count；fixture.ops === cap.ops_count === sum(cap.families[].ops)。fixture 不承载 family 明细；在测试里打印两份路径。

  Verify:

      git ls-files --error-unmatch tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip
      node scripts/test.mjs contract -- addon-fixture
      node -e "const z=require('node:fs').readFileSync('tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip'); console.log(z.length)"

  Acceptance: git add 成功（被忽略会拒绝）且 ls-files 命中；fixture manifest 2.1.0、非空；addon-fixture 通过且不声称单根；capability.lock 重叠字段对拍通过；npm pack --dry-run 的 tarball 中 zip 只有 extension/dsh_blender_bridge.zip 一个（fixture 被 files 否定规则排除）。

- [x] 1.9 建 test-layers 与 expected-fail，处置 A-touched 测试

  Goal: 四层由 runner 判定，AST 规则可执行；现有违规有完整基线；A 自己造成的违规在本任务修复/删除/expected-fail。

  执行分两阶段，但仍是单个 task、单个提交：1.9a 建扫描器/规则并 `--write` 出完整基线；1.9b 给基线归 owner、修 A-touched 测试、切 unit/contract。两阶段之间 gate 允许红，1.9 结束时必须绿；不要在一个步骤里同时改扫描器和 150 个存量测试。

  Depends on: 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8.

  Paths: scripts/checks/test-layers.mjs; scripts/checks/test_layers_py.py; tests/expected-fail.json; tests/unit/js/contract/addon-pack.test.ts; tests/unit/python/test_addon_manifest.py (删除); tests/contract/python/test_addon_manifest.py (新增); tests/integration/python/test_addon_packaging.py; scripts/test.mjs (import LAYERS 并让 unit 模式排除 contract); scripts/tsconfig.json (只追加本任务脚本); scripts/gate.mjs (lint 行加 test-layers).

  Steps:

  1. test-layers.mjs 导出 LAYERS 并让 scripts/test.mjs import 它（把 scripts/checks/test-layers.mjs 追加到 scripts/tsconfig.json include，只追加本任务文件；不要加 test_layers_py.py，tsc 不检查 .py）：unit=vitest tests/unit 排除 tests/unit/js/contract + pytest tests/unit/python；contract=vitest tests/contract + tests/unit/js/contract + pytest tests/contract/python；integration=vitest tests/integration + pytest tests/integration/python；e2e=pytest tests/e2e（含 gui，marker 只区分子集，不分层）。四个 layer 的路径集合就是 --write 的扫描范围。scripts/test.mjs 的 unit 模式必须给 Vitest 传 `tests/unit --exclude tests/unit/js/contract/**`；contract 模式同时跑 `tests/contract` 与 `tests/unit/js/contract`；integration 行为不变；pytest 的 unit/integration 仍由 python row 的整仓 pytest 覆盖；LAYERS 用于 test.mjs 的目录参数与 test-layers 扫描，不再存在“unit 行重复跑 contract”的歧义。
  2. test-layers.mjs 自己解析 Python 解释器（PYTHON、.venv/Scripts/python.exe、.venv/bin/python、python 依次尝试），不依赖 gate 的 requires；用 typescript 包建 AST 检测，规则按层归属，不得用一套路径集合套所有层：
     - unit/no-repo-source（仅 unit）：fs.readFileSync/readFile 的路径解析落在 src/、runtime/、blender/ 或 extension/（迁移前后等价）、config/、.github/、docs/、package.json、pyproject.toml、tsconfig* 即违规；tests/fixtures/** 与 node:os 临时目录放行。路径解析只接受字符串字面量、无插值模板、path.join/path.resolve 的静态参数；变量或动态拼接明确不在扫描范围，不得作为豁免。同文件 read() helper 的调用点也不在 unit 规则内；依赖 helper 读源码的 platform-paths、win-spawn 等测试由 2.1/2.5 的 A-touched 改写处理，并在 2.5 Step 11 扫描确认。
     - contract/no-source-text（仅 contract）：按解析后的扩展名判定，读 .ts/.mts/.cts/.py/.yml/.yaml 即违规；.json/.toml/.md/.txt/.mjs 放行；generated 白名单为 *.generated.ts、blender/addon/dsh_blender_bridge/{gateway,availability}_schema.py（2.5 前为 extension/dsh_blender_bridge/...）、config/py-versions.json。解析规则：展开字符串字面量、无插值模板、path.join/path.resolve 参数、顶层 const 初始化，以及本文件 read 辅助函数的字面量调用点；解析不出安全扩展名的 fs.readFileSync/readFile（变量参数、跨文件 helper、动态拼接、readTree 的扩展名参数）一律按源文本处理。该规则必须让 route-contract.test.ts:8、boundary-governance.test.ts:13（调用点含 .github/workflows/pr.yml）、command-contract.test.ts:14 命中，同时让 addon-pack.test.ts:5 的 read(relative) 放行。generated 白名单必须先于扩展名判定：本文件 read 辅助函数的任一调用点解析到 generated 白名单（含 gateway_schema.py）或 .json/.toml/.md/.txt/.mjs 时放行；任一调用点解析到其他 .py/.ts/.yml 等禁用扩展名时报告。addon-pack 改写后只读 package.json、.toml、.md、.mjs、generated gateway_schema.py 与 addon_reverse_connect.mjs，故不产生 source-text 条目。
     - contract/no-literal-count（仅 contract）：文件级判据：文件内至少有一条按 no-source-text 解析成功的源文本读取时，`toHaveLength(<integer>)`、`expect(<expr>.length).toBe(<integer>)`、`expect(<expr>).toBe(<integer>)` 一律违规；没有源文本读取的文件不检查数字计数。fixture 计数必须放在无源文本读取的文件。
     - */no-gate-spawn（所有层）：child_process 调 scripts/check-*、gate 或 npm run check。
     - 迁移前 addon 根是 extension/dsh_blender_bridge，迁移后是 blender/addon/dsh_blender_bridge；规则必须同时识别两者，不能在 1.9 只写 blender。Python 用 ast 检 open/Path.read_text/subprocess/assert len==N。
  3. 实现 --write：扫描所有测试文件，只生成/重写 kind:"layer" 完整基线并保留已有 kind:"behavior" 条目；对已存在且 file+rule 未变的条目保留原 owner/expires，只为新条目写 owner:"UNASSIGNED"。因此 Step 9 的第二次 --write 不会把 Step 4 赋好的 owner 重置。实现 --check：新违规、stale（文件不存在或规则不再命中）、过期、非法 owner、未赋值 owner、A_REPAIRED_FILES 出现条目，任一 exit 1。合法 owner 固定为 alpha-2b-runtime、alpha-2c-execution、alpha-2d-blender、alpha-2e-host-release 四值的一个字符串，不能是数组或空值；expires 为 YYYY-MM-DD，早于当天即 expired。A_REPAIRED_FILES 只列 1.9 Paths 中在 1.9 内实际改写、且 1.9 结束后仍存在的现有测试文件（当前为 tests/unit/js/contract/addon-pack.test.ts）；tests/integration/python/test_addon_packaging.py 虽在 1.9 Paths 且被改写，但 integration 层没有 source-text 规则，不产生 layer 条目；删除文件、新文件、1.9 未修改的文件不进入；route-contract（新增 A-caused 例外）以及 boundary-governance、command-contract（既有豁免）不进入。
  4. 首次 --write 后按确定规则赋值（只允许上述四个 owner，按 file+rule 而不是路径重叠决定）：contract/no-source-text 与 contract/no-literal-count -> alpha-2b-runtime（B 用生成物替换源文本读取）；runtime/execution/jobs 与 vision 相关 -> alpha-2c-execution；blender/python 与 addon 相关 -> alpha-2d-blender；host/tools/package/docs 相关 -> alpha-2e-host-release；unit/no-repo-source 先按路径映射；若路径命中多个域，按固定优先级 D > C > E 取唯一 owner，绝不再派给 B；一个 entry 只能有一个 owner 字符串。UNASSIGNED 只允许存在于 --write 的中间状态；无法归类的存量必须按最近路径映射定 owner 或在 fix log 记录后人工指定，1.9 结束前清零，不伪造 owner。1.2-1.8 新建或改写的测试若命中规则，视为规则错误：修规则或加白名单，不得写 expected-fail，也不得把 owner 派给后续 change。既有测试命中 */no-gate-spawn 的固定清单是 tests/unit/js/contract/{behavior-matrix,doc-paths-gates,exceptions-registry,function-budget-registry,plan-ids-gates,ports-gate,python-static-scope,routes-generated,tsconfig-layout}.test.ts 与 tests/unit/js/check-git-hygiene.test.ts；这些条目 owner 固定 alpha-2e-host-release，不由 --write 或路径映射自选。它们是 checker/gate 测试的基线，不是 source-text 例外；route-contract 仍是唯一 A-caused source-text 例外。固定路径映射：src/tools、src/contracts、src/plugin*、src/host 的 host/tools/package/docs 域 -> E；runtime/execution/jobs 与 runtime/vision -> C；runtime 其余目录 -> E；tests/unit/python 与 tests/contract/python 按被测模块域；tests/unit/js 与 tests/integration 按 import 源路径域；仍无法归类时按最近路径域并写 fix log。
  5. 改写 addon-pack.test.ts：保留 package 内容（npm pack 不含 BEHAVIOR_MATRIX）、manifest 2.1.0（2.5 改 2.1.1）、package version/engines、protocol 13、zip 存在/大小、扩展目录恰一个 zip；zip 内部单根由 build-extension 构建期检查，不在测试重复。删除读 command_registry.py、__init__.py 源文本的断言，以及 function-budget allowlist 形状 it；删除 runtime flat shim 断言时保留同一 it 内 src/tui-host.ts 与 runtime/execution/headless.ts 不存在的两条断言；计数移到 tests/contract/python/test_addon_commands.py；runner.py 的 legacy installer 源断言删除（测试 harness 静态约束，不是产品行为）；扩展安装由 tests/e2e/addon_extension_install.mjs 真实覆盖。对 tests/e2e 路径数组只删除 tests/e2e/blender/runner.py 一个元素，保留该 it 内 7 个安装文档 .md 断言与 addon_reverse_connect.mjs 断言。原“公共导出”断言在当前测试中不存在，不要新增。
  6. route-contract.test.ts 不改写：在 expected-fail 写两条 kind:"layer"、layer:"contract"、owner:"alpha-2b-runtime"、expires:"2027-06-30" 的条目，rule 分别为 contract/no-source-text（读 app.ts/routes/health.ts/plan-dispatch.ts）与 contract/no-literal-count（:62 的 29、:63 的 29、:114 的 36、:115 的 239 四处字面量），reason 说明等 B 生成 routes；测试本身保留，但不得进入 A_REPAIRED_FILES。另为 boundary-governance.test.ts 与 command-contract.test.ts 各写入两条 expected-fail（no-source-text 与 no-literal-count），owner alpha-2b-runtime、expires:"2027-06-30"；tests/expected-fail.json 在 1.6 才创建，此前没有这些条目，它们对应测试的现有违规，不是 A 新增的违规。
  7. extension-publish.test.ts 在 1.9 完全不动（当前没有公共导出断言，路径/版本也未变）；2.5 同批改为 blender/addon 路径与 2.1.1，不新增源文本断言。
  8. package-contract.test.ts、test_addon_packaging.py 在 1.9 保持当前 extension 路径与 2.1.0，2.5 同批改为 blender/addon 与 2.1.1。agents-doc.test.ts 不在 1.9 修改；它的 AGENTS 路径标记在 2.5 改，tests/README 三层断言在 1.13 改，docs/adr 与架构章节在 2.6 改。把 tests/unit/python/test_addon_manifest.py 的 version/manifest/entry 检查移到新 tests/contract/python/test_addon_manifest.py（只读 .toml 与公共导出，不读 .py 源文本），把 package 文件清单与 line budget 移到 tests/integration/python/test_addon_packaging.py，然后删除旧文件。新 contract 测试不得在模块顶层 import 包：测试函数先请求 booted_runtime，再在函数体内 importlib.import_module("extension.dsh_blender_bridge")（2.5 后 blender.addon 路径）；manifest 测试直接 tomllib.loads 读 .toml，不依赖包导入。entry 只保留 callable(pkg.register)、callable(pkg.unregister)、pkg.register is registration.register、pkg.unregister is registration.unregister；增加 assert not hasattr(pkg, "bl_info")（导入后的公共属性，不读源文本）；删除读 __init__.py/registration.py 源文本的 register/unregister 计数与 __main__ 断言。
  9. 确认 tests/unit/python 没有 KNOWN_FAILURES 或其他第二套豁免清单（当前为零）；1.6 的 behavior 条目是唯一豁免。完成 Step 5-8 的 A-touched 修复/删除后重新运行 node scripts/checks/test-layers.mjs --write，重新生成基线并确认 addon-pack.test.ts 的 A_REPAIRED_FILES 条目不在 expected-fail 中；随后 --check 必须绿。
  10. 把 node scripts/checks/test-layers.mjs --check 加入 gate 的 lint 行，位置在 workflow-coverage 之后；不新增 row。

  Verify:

      node scripts/checks/test-layers.mjs --write
      node scripts/checks/test-layers.mjs --check
      node scripts/test.mjs unit
      node scripts/test.mjs contract
      node scripts/test.mjs python-contract

  Acceptance: --check 绿；新增一个读 runtime/paths.ts 的 unit 测试后 --check 报 file:rule；新增一个有源文本读取的 contract 测试中 expect(...).toHaveLength(29) 报 no-literal-count；A_REPAIRED_FILES 中的 addon-pack.test.ts 不出现在 expected-fail；route-contract、boundary-governance、command-contract 各恰有两条 owner alpha-2b-runtime（no-source-text 与 no-literal-count）；上述 10 个既有 check-spawn 测试各恰有一条 no-gate-spawn 条目、owner alpha-2e-host-release；addon-pack 除 generated gateway_schema.py 外不再读 .py 源文本（command_registry.py/__init__.py/runner.py 已删除）。

- [x] 1.10 coverage base 单一解析器，移除 v2.6.2

  Goal: 只有 scripts/coverage-base.mjs 解析 base；pr/release 通过它调用 diff-cover；check-coverage 不解析 base。

  Depends on: 1.3.

  Paths: scripts/coverage-base.mjs; scripts/coverage-diff.mjs; scripts/check-coverage.mjs; scripts/tsconfig.json (只追加本任务脚本); .github/workflows/pr.yml; .github/workflows/release.yml; config/coverage-thresholds.json; config/coverage-baseline.json; package.json (test:coverage 不变；必要时加 coverage:diff); config/coverage-move-manifest.json (只更新 note，不修改 generatedFrom).

  Steps:

  1. coverage-base.mjs：若 COVERAGE_BASE_REF 非空用它，否则执行 git merge-base origin/main HEAD；用 git rev-parse --verify REF^{commit} 验证；成功打印 commit；无 base 时默认打印诊断并 exit 0，带 --require 时 exit 1。只此文件允许出现 COVERAGE_BASE_REF 与 merge-base。
  2. 把 scripts/coverage-base.mjs 与 scripts/coverage-diff.mjs 追加到 scripts/tsconfig.json include（只追加本任务文件）；coverage-diff.mjs 调用 coverage-base.mjs --require；把输出的 commit 传给 `${process.env.PYTHON ?? 'python'} -m diff_cover.diff_cover_tool coverage/cobertura-coverage.xml --compare-branch=<commit> --json-report coverage/diff-cover.json`；然后调用 check-coverage.mjs。不自己解析 base。coverage/cobertura-coverage.xml 由 CI 的 coverage-js 行生成；1.10 的本地 Verify 不要求在干净树生成该文件。
  3. 删除 check-coverage.mjs 的 headCommit 与 `spawnSync("git", ["rev-parse", "HEAD"])`（当前存在，不是“当前没有”），让它读取 coverage/coverage-summary.json、coverage/diff-cover.json、coverage/python-coverage.json，以及合法的策略输入 config/coverage-thresholds.json、config/coverage-baseline.json；没有 diff-cover.json 或 changed lines 为空时按现有阈值失败并打印原因。check-coverage 不解析 base、不调用 git。删除 check-coverage 内对 check-behavior-matrix.mjs 的 spawn，避免与 matrix 行重复；矩阵只由 matrix 行执行。result 对象的 commit 字段保留键但置 null（下游按可选字段读取），不要直接删键；在 1.10 Verify 加 `! git grep -q "headCommit" -- scripts/check-coverage.mjs`。
  4. workflow 保持 1.3 的 gate-only 形状：pr.yml 的 coverage-gate 调用 npm run gate -- --only coverage-js,coverage-python,coverage-check；release.yml 的 verify 调用 npm run gate -- --only release-consistency,parity,blender-validate,coverage-js,coverage-python,coverage-check（保留 1.3 的另外三个 local:false 行，不把它们缩成只有 coverage 三项）。删除旧的 COVERAGE_BASE_REF: v2.6.2 环境变量、git rev-parse 与 diff-cover 行。`coverage-check` 的 gate 行（已由 A1 表定义为 node scripts/coverage-diff.mjs）负责解析 base 与调用 check-coverage；workflow 不直接调用 coverage-diff.mjs。
  5. config/coverage-thresholds.json 与 config/coverage-baseline.json 把两处 against 的值由 "v2.6.2" 改为 "merge-base"（保留嵌套字段，不删除键），并把 coverage-thresholds.json 的 policy 文本里的历史测量句改为 “against the prior release tag”（保留 7724 changed / 2495 missing，不写成 merge-base，也不写 v2.6.2）；config/coverage-move-manifest.json 的 generatedFrom 保留历史起点，note 改为 “baseline re-measured against the prior release tag; generatedFrom is a historical provenance record, not the current gate base”，不得再声称 diff 覆盖 v2.6.2..HEAD）；在 coverage-thresholds.json 顶层与 coverage-baseline.json 顶层分别增加 owner:"alpha-2c-execution"、expires:"2026-12-31"（文档字段，不声称 gate 会读取过期；不得嵌套在 against/policy 内）。config/coverage-move-manifest.json 保留 generatedFrom:"v2.6.2..8299acf" 作为历史来源，只把 note 改为上述文本；不改 generatedFrom，也不把它纳入 v2.6.2 扫描。
  6. 记录 1.13 需要汇总的 coverage 说明；本任务不改 tests/README.md 或 docs（不在 Paths）。

  Verify:

      node scripts/coverage-base.mjs
      COVERAGE_BASE_REF=HEAD node scripts/coverage-base.mjs
      COVERAGE_BASE_REF=does-not-exist node scripts/coverage-base.mjs --require; test $? -eq 1
      ! git grep -q "headCommit" -- scripts/check-coverage.mjs
      node --check scripts/coverage-diff.mjs
      node --check scripts/check-coverage.mjs
      ! git grep -q "v2.6.2" -- .github config scripts ':!config/coverage-move-manifest.json'
      node -e "const m=require('./config/coverage-move-manifest.json'); if(!/prior release tag/.test(m.note) || m.generatedFrom!=='v2.6.2..8299acf') process.exit(1)"

  Acceptance: 无 COVERAGE_BASE_REF 且无 origin/main 时默认 exit 0，--require exit 1；COVERAGE_BASE_REF=HEAD 打印 HEAD commit；coverage-diff 的 diff_cover 参数为 coverage/cobertura-coverage.xml（由 CI 的 coverage-js 行生成；本地不要求该文件存在）；pr coverage-gate 通过 npm run gate -- --only coverage-js,coverage-python,coverage-check 调用，release verify 通过 npm run gate -- --only release-consistency,parity,blender-validate,coverage-js,coverage-python,coverage-check 调用，workflow 中没有裸 node scripts/coverage-diff.mjs；在 .github/config/scripts 范围内，v2.6.2 只出现在 config/coverage-move-manifest.json 的历史字段且被扫描排除；check-coverage.mjs 不出现 git/merge-base/COVERAGE_BASE_REF，且不再 spawn check-behavior-matrix。

- [x] 1.11 删除组合 npm 别名，gate 只走 row

  Goal: gate 不再依赖 lint/check:finalization 组合别名；原有 16 个 unique check 命令全部由 row 直接执行；workflow-coverage 与 test-layers 也直接挂在 row。lint 与 check:exceptions 因文档引用暂留到 1.13。

  Depends on: 1.1, 1.3, 1.9.

  Paths: package.json; AGENTS.md (lint -> gate); tests/unit/js/contract/agents-doc.test.ts; tests/unit/js/contract/boundary-governance.test.ts; tests 中断言 npm script 的测试（只改 A-touched 与 agents-doc/boundary-governance）；docs 命令表不在本任务修改（1.13 统一改）.

  Steps:

  1. 按 design.md A1 的映射核对 gate 表：check-any/check-exceptions/check-plan-ids/check-doc-paths/check-ports/check-tsconfig-layout -> lint；check-routes/check-function-budget/check-no-shims/check-runtime-layout/check-gateway-schema/check-availability/gen-py-versions --check/check-py-source-strings -> finalization；check-structure -> structure；typecheck:scripts -> typecheck-scripts。doc-paths 只在 lint，不在 finalization；check-build 与 git-hygiene 是独立 row，不计入 16。
  2. 删除 package.json 的 check:finalization 组合别名；lint 保留到 1.13（文档仍引用它，1.13 改完文档后与 check:exceptions 一起删）。
  3. 删除已被 row 直接执行的 13 个原子别名：check:any、check:plan-ids、check:doc-paths、check:routes、check:function-budget、check:no-shims、check:runtime-layout、check:gateway-schema、check:availability、check:py-versions、check:py-source-strings、check:structure、typecheck:scripts。check:ports 与 check:tsconfig-layout 不是 npm script（lint 链直接跑 node 脚本），不要按别名删除。保留 lint 与 check:exceptions 到 1.13：docs/architecture.md:380 仍引用 check:exceptions（check-doc-paths 会命中），且 AGENTS/agents-doc 的 lint 同步需要与 1.13 文档批一起收口；:462-463 是跨行 code span，不是 1.11 的红灯理由。1.13 先改文档再删这两个别名。保留 check:build、check:git-hygiene、check:extension、check:win-helper、test:parity、check:python-static、check:python-imports、check:coverage 作为调试入口（gate 不调用它们）。
  4. 删除 package.json test 中对已删别名的引用；先运行 `git grep -n -E "npm run (lint|check:finalization|check:any|check:routes|check:structure|typecheck:scripts)" -- tests`，只改 addon-pack.test.ts（A_REPAIRED_FILES）与 agents-doc.test.ts、boundary-governance.test.ts（后两者均在本任务 Paths）；不得为 npm script 断言新增 expected-fail（该 schema 只有 layer/behavior，表达不了这种断言）。agents-doc.test.ts 删除“claims lint only when package.json defines the script”用例，把“documents build/typecheck/test/lint/pack”中的 lint 换成 gate；AGENTS.md 的 lint 命令改为 gate。boundary-governance.test.ts 删除 check:finalization 别名断言（该别名已删除）。
  5. 运行 node scripts/checks/workflow-coverage.mjs 与 npm run gate，确认没有 row 依赖被删别名。

  Verify:

      node -e "const p=require('./package.json'); const gone=['check:finalization','check:any','check:plan-ids','check:doc-paths','check:routes','check:function-budget','check:no-shims','check:runtime-layout','check:gateway-schema','check:availability','check:py-versions','check:py-source-strings','check:structure','typecheck:scripts']; const kept=['lint','check:exceptions','check:build','check:git-hygiene','check:extension','check:win-helper','test:parity','check:python-static','check:python-imports','check:coverage']; for (const k of gone) if (p.scripts[k]) { console.error('still present: '+k); process.exit(1) } for (const k of kept) if (!p.scripts[k]) { console.error('missing: '+k); process.exit(1) } console.log('aliases ok')"
      node scripts/gate.mjs --list
      npm run gate
      ! git grep -n -E "npm run (lint|check:finalization|check:any|check:routes|check:structure|typecheck:scripts)" -- .github package.json

  Acceptance: check:finalization 与 13 个原子别名不存在；lint 与 check:exceptions 暂时保留（1.13 删除）；8 个保留调试入口（含 test:parity）加暂留的 lint/check:exceptions 仍在 package.json；16 个原 check 命令都由 gate row 的 node 脚本直接执行（package 行的 npm pack 不是 check 命令，不在“全是 node 脚本”之列）；CI 无 npm run lint/check:finalization；AGENTS 不再引用已删别名；agents-doc 通过；gate 绿。

- [x] 1.12 新增 old-paths row，覆盖裸 py/ 与点号 import

  Goal: 2.5 的目录移动有一个可执行、跨平台的旧路径检查器。

  Depends on: 1.1, 1.3.

  Paths: scripts/checks/old-paths.mjs; scripts/check-doc-paths.mjs; scripts/gate.mjs; scripts/tsconfig.json (只追加本任务脚本); package.json (若加调试别名).

  Steps:

  1. 写 old-paths.mjs：扫描集合固定为 git ls-files 的全部 tracked 文本，跳过二进制、node_modules、.git、lib、coverage，任何目录根都不得缩小集合，只有 allowlist 或 scoped 例外可以放行；把逐行分类与 allowlist/scoped 判定写成纯函数，并提供 --self-test：用内存夹具覆盖六种模式、分段路径、docs/architecture 的 Superseded 行（放行）、非 Superseded 行（命中）、历史 tag 两形态（放行）、docs/adr 与 docs/planning allowlist；--self-test 不读 git，exit 0。实现 design.md A6 的六个模式：py/dsh_runtime（词边界）、裸 py/（前面不是字母数字下划线点横线）、extension/dsh_blender_bridge、extension.dsh_blender_bridge（点号）、dsh_runtime（词边界）、分段路径（同一行同时出现路径段 `extension` 与 `dsh_blender_bridge.zip`，或 `py` 与 `dsh_runtime`，且位于 path.join/path.resolve/Path/pathlib 的 `/` 运算/execFileSync/git show/`legacyZip:` 的字符串实参中；单双引号均可，段可由变量或三元拼接；普通叙述句不算）；2.1.0 只扫显式数组（内容以 design.md A6 的完整文件列表为准，含 addon 身份文件、docs/runtime 文案、skills/blender-modeling/SKILL.md、tests/README.md；脚本内建，不按目录递归）；1.12 的身份路径用当前 extension/dsh_blender_bridge/{blender_manifest.toml,gateway_schema.py} 与 extension/dsh_blender_bridge.zip，2.5 Step 7 再与 A6 文案路径同批翻到 blender/。排除 config/py-versions.json、tests/fixtures/addon/**、CHANGELOG、MIGRATIONS；数组中缺失文件必须失败，不静默跳过。
  2. allowlist 固定为 CHANGELOG.md、MIGRATIONS.md、openspec/future/、openspec/changes/、openspec/specs/repo-gates/、openspec/specs/repo-architecture/、docs/planning/、docs/adr/、tests/fixtures/addon/、blender/addon/dsh_blender_bridge.zip（二进制跳过）、scripts/checks/old-paths.mjs（检查器自身的模式定义）、scripts/checks/test-layers.mjs 与 scripts/checks/test_layers_py.py（必须同时写迁移前后两种模式）、tests/e2e/addon_extension_install.mjs 中两类历史 tag 行：`execFileSync('git', ['show', tag + ':extension/dsh_blender_bridge.zip'])` 与 `legacyZip: hasLegacy ? 'v3.0.6:extension/dsh_blender_bridge.zip' : null`（引号单双均可；按该行包含的该形状放行，行尾可跟 `, {` 或 `,`）；1.12 用 extension/dsh_blender_bridge/settings_apply.py，2.5 Step 7 改为 blender/addon/dsh_blender_bridge/settings_apply.py，只放行 stale-root 清理条件中的 `dsh_runtime`（按 token 上下文，不是整文件放行）；docs/architecture.md 只允许行内同时含 “Superseded by ADR-” 的标记行，其余行仍命中。报告打印文件:行:模式:内容。分段路径只在该行的字符串实参同时含两个段时报告（path.join/path.resolve/Path/pathlib 的 `/` 运算/execFileSync/git show/legacyZip），普通叙述句不误报。
  3. --report 总是 exit 0；--blocking 有命中 exit 1；默认 --report。allowlist 不是整目录放行：临时文件放在 openspec/specs/old-path-probe/probe.md（不在两个 repo spec 路径下）时必须命中并 exit 1；放在 openspec/specs/repo-gates/ 或 repo-architecture/ 下才放行。gate 增加 old-paths 行，commands 为 node scripts/checks/old-paths.mjs --report，layer static，local true，runsOn ubuntu/windows，network false，timeout 120000，requires/needs 空，writes 空。2.5 改为 --blocking。旧路径检查必须用 git ls-files，临时文件只有先进入 index（git add -N 或 -f）才会被扫描；1.12 的临时负例用 git add -f 后运行再 reset。--self-test 必须覆盖六种模式、分段路径、docs/architecture 的 Superseded 放行与非 Superseded 命中、历史 tag 两形态与 docs/adr/docs/planning allowlist，且不依赖 git。
  4. 把 scripts/checks/old-paths.mjs 追加到 scripts/tsconfig.json include（只追加本任务文件，不重写数组）；2.3 最后复核全部脚本都在 include。
  5. 复用 1.1 已加的 scripts/check-doc-paths.mjs historical 例外（HISTORICAL_DOC_REFS = MIGRATIONS.md、docs/planning/**、docs/adr/**：跳过 relative-link 目标存在性、幽灵路径引用与 orphan 入链检查）；docs/architecture.md 只跳过同时含 “Superseded by ADR-” 的行；PATH_ROOTS 增加 blender。MIGRATIONS.md:103 的链接仍在 2.5 改成新 zip 路径；本任务不改链接。

  Verify:

      node scripts/checks/old-paths.mjs --report
      node scripts/checks/old-paths.mjs --self-test
      printf 'extension.dsh_blender_bridge\n' > local-workspace/audit/old-path-probe.txt
      git add -f local-workspace/audit/old-path-probe.txt
      node scripts/checks/old-paths.mjs --blocking; test $? -eq 1
      git reset -- local-workspace/audit/old-path-probe.txt
      rm -f local-workspace/audit/old-path-probe.txt
      node -e "const fs=require('fs'),cp=require('child_process'); const d='openspec/specs/old-path-probe'; fs.mkdirSync(d,{recursive:true}); fs.writeFileSync(d+'/probe.md','py/dsh_runtime\n'); cp.execFileSync('git',['add','-f',d+'/probe.md']); let code=0; try{cp.execFileSync(process.execPath,['scripts/checks/old-paths.mjs','--blocking'],{stdio:'ignore'})}catch(e){code=e.status} finally{cp.execFileSync('git',['reset','--',d+'/probe.md']); fs.rmSync(d,{recursive:true,force:true})} if(code!==1)process.exit(1); console.log('non-allowlisted spec path fails')"
      node scripts/gate.mjs --list | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);if(!j.rows.some(r=>r.id==='old-paths'))process.exit(1);console.log('row ok')})"

  Acceptance: --report 在当前树 exit 0 并列出命中的历史文件；--blocking 对一份临时含 extension.dsh_blender_bridge 的文本 exit 1；分段 path.join 写法也能命中；裸 py/ 能命中 py/dsh_runtime 但不误报 copy/；docs/adr 下的旧 token 被 allowlist，docs/architecture.md 只有含 “Superseded by ADR-” 的行被放行，归档后的 openspec/specs/repo-gates 与 repo-architecture 两个主 spec 被 allowlist；tests/e2e/addon_extension_install.mjs 的两类历史 tag 行被放行；openspec/specs 下两个 repo spec 路径被放行，而其他 spec 路径的临时文件仍 exit 1（不是整目录放行）；check-doc-paths 对同一组 historical docs 也跳过幽灵路径；gate 有 old-paths 行。1.12 结束时 --blocking 仍为 1 是预期，不得为让它变绿而提前把 gate 行改成 --blocking；模式切换只在 2.5 Step 7。

- [x] 1.13 文档：gate、四层、coverage、fixture

  Goal: 人类与后续 agent 只读制品即可执行 gate 与测试，不再从 workflow 猜命令。

  Depends on: 1.1-1.12.

  Paths: AGENTS.md; tests/README.md; docs/architecture.md (CI/gate、测试层、coverage policy、Exceptions 小节与含已删命令的行); CONTRIBUTING.md; scripts/README.md; docs/zh/CONTRIBUTING.md; docs/zh/README.md (命令表); README.md (命令表); package.json (删除 lint/check:exceptions); config/facades.json (note 中的 check:no-shims 文案); scripts/gen-routes.mjs; scripts/gen-gateway-schema.mjs; scripts/gen-availability.mjs; scripts/check-no-shims.mjs; scripts/check-structure.mjs; tests/unit/js/contract/agents-doc.test.ts.

  Steps:

  1. 把 1.11 已改成 npm run gate 的 §1 表格行移到表首（行数不变）；行内补“exit 0/1/3；--list；--only id[,id]”；保留 npm run test:unit 等单层命令并注明“调试用，CI 不直接用”；§1 不得净增行。
  2. tests/README.md 写四层定义（runner 收集范围）、expected-fail schema 与生命周期（--write/--check、owner/expires、A_REPAIRED_FILES 禁止，route-contract 例外）、contract fixture 与 capability.lock 的分工、coverage-base/coverage-diff、python-contract 模式。
  3. docs/architecture.md 的 CI 小节改为“一个 gate 表 + workflow 只做 setup/gate”；测试层小节改为四层；§8 Coverage policy 的历史测量句 `against v2.6.2` 改为 “against the prior release tag”（与 1.10 同一口径，保留 7724/2495 的事实语义）；:527 同一句同样改，不写成 merge-base；不重写架构正文（2.6 再做）。
  4. docs/zh/CONTRIBUTING.md 与 docs/zh/README.md 的命令表同步；README.md 的命令表同步；中英文保持同一组命令。
  5. 在 docs 中明确旧路径检查器 1.12 是 report，2.5 切 blocking；不要提前声称已 blocking。

  6. agents-doc.test.ts 的 tests README 断言从三层改为四层（与 tests/README.md 同批）：把 `stays within the 80-line budget and describes three layers` 改为 120 行预算、四层（Unit/Contract/Integration/End-to-end），删除 `not** a fourth layer` 断言；lint 别名断言与 AGENTS 的 lint 命令已在 1.11 处理，不改 AGENTS 路径标记与 docs/adr 断言，它们分别在 2.5 与 2.6 处理。AGENTS.md 必须保持 ≤120 行；本步骤只移动已有 gate 行，不得净增。若移动后超限，压缩同表其他行或删冗余，不得改 agents-doc.test.ts 的 120 上限。

  7. 已删命令清理：先执行 `git grep -n -E "npm run (lint|check:finalization|check:any|check:exceptions|check:plan-ids|check:doc-paths|check:routes|check:function-budget|check:no-shims|check:runtime-layout|check:gateway-schema|check:availability|check:py-versions|check:py-source-strings|check:structure|typecheck:scripts)" -- . ':!openspec/archive' ':!openspec/changes' ':!openspec/future' ':!docs/planning' ':!CHANGELOG.md' ':!MIGRATIONS.md'`，再执行一次裸名扫描 `git grep -n -E "(^|[^A-Za-z0-9:_-])(check:finalization|check:any|check:exceptions|check:plan-ids|check:doc-paths|check:routes|check:function-budget|check:no-shims|check:runtime-layout|check:gateway-schema|check:availability|check:py-versions|check:py-source-strings|check:structure|typecheck:scripts)([^A-Za-z0-9:_-]|$)" -- CONTRIBUTING.md scripts/README.md docs/architecture.md`；命中行按语义改为 npm run gate 或直接 node 脚本路径；CONTRIBUTING.md、scripts/README.md、docs/architecture.md 的 §Exceptions、config/facades.json 的 note 与 scripts/*.mjs 注释一并改。docs/architecture.md 有两处跨行：:462-463 是 `npm run\ncheck:exceptions`，:374-375 是 `npm run\ncheck:function-budget`；两处的第二行只有命令名、没有 npm run 前缀，正则抓不到，必须分别人工合并/改写两行。然后删除 package.json 的 lint 与 check:exceptions 别名；这是 1.11 推迟到这里的两项。

  Verify:

      git grep -n "npm run gate" -- AGENTS.md tests/README.md docs/architecture.md docs/zh/CONTRIBUTING.md docs/zh/README.md
      ! git grep -n -E "v2.6.2|npm run lint|check:finalization" -- AGENTS.md tests/README.md docs/architecture.md docs/zh CONTRIBUTING.md scripts/README.md
      ! git grep -n -E "(^|[^A-Za-z0-9:_-])(check:finalization|check:exceptions|check:any|check:plan-ids|check:doc-paths|check:routes|check:function-budget|check:no-shims|check:runtime-layout|check:gateway-schema|check:availability|check:py-versions|check:py-source-strings|check:structure|typecheck:scripts)([^A-Za-z0-9:_-]|$)" -- CONTRIBUTING.md scripts/README.md docs/architecture.md
      node -e "const p=require('./package.json'); for (const k of ['lint','check:exceptions']) if (p.scripts[k]) process.exit(1)"
      node -e "const t=require('node:fs').readFileSync('docs/architecture.md','utf8'); if(t.includes('check:exceptions')) process.exit(1)"
      node -e "const t=require('node:fs').readFileSync('AGENTS.md','utf8'); if(t.split('\n').length-1>120) process.exit(1)"
      npm run gate

  Acceptance: AGENTS.md、tests/README.md、docs/architecture.md、docs/zh/CONTRIBUTING.md、docs/zh/README.md 五份文档的命令表提到 gate（README.md 只要求命令表与英文同步，不要求出现 gate 行）；四层与 expected-fail 有唯一说明；docs/architecture.md 的相关小节（CI/gate、测试层、coverage policy）中 v2.6.2 无命中；CONTRIBUTING.md、scripts/README.md 与 docs 中 16 个已删 npm 命令（lint、check:finalization、check:any、check:exceptions、check:plan-ids、check:doc-paths、check:routes、check:function-budget、check:no-shims、check:runtime-layout、check:gateway-schema、check:availability、check:py-versions、check:py-source-strings、check:structure、typecheck:scripts）无命中，包括 scripts/README.md 中不带 npm run 前缀的裸名；package.json 中 lint 与 check:exceptions 已删除；中英文命令一致。

## 2. A1-A3 结构迁移

- [x] 2.1 建 shared 与 project references，搬平台模块，删 runtime-bridge

  Goal: shared 成为跨进程原语归属；src/runtime 不再 import lib；TypeScript 从 clean 树可 tsc -b；#shared 在 2.1 就配好 ESLint。

  Depends on: 1.1-1.13.

  Paths: shared/tsconfig.json; shared/platform/http-probe.ts; shared/platform/win-proc.ts; shared/platform/file-guard.ts; shared/platform/ports.ts; scripts/ensure-build.mjs; tests/unit/js/win-spawn.test.ts; tests/unit/js/ports.test.ts; tests/unit/js/lifecycle-ports-wiring.test.ts; tests/integration/js/backend-probe.test.ts; scripts/check-tsconfig-layout.mjs; tsconfig.build.json; tsconfig.json; runtime/tsconfig.json; tests/tsconfig.json; vitest.config.ts; scripts/build.mjs; scripts/typecheck.mjs; scripts/check-build.mjs; scripts/gate.mjs (typecheck/format/lint 行); package.json (imports/build/typecheck); eslint.config.mjs; scripts/check-any.mjs; scripts/check-function-budget.mjs; config/coverage-thresholds.json (shared 加入 coverage include 后复核/调整 floor); runtime/backend_probe.ts (删); runtime/win_proc.ts (删); runtime/file_guard.ts (删); runtime/ports.ts (删); src/host/runtime-bridge.ts (删); src/host/backend/index.ts; src/host/backend/process-scan.ts; src/host/backend/spawn.ts; runtime 与 tests 中引用 runtime/{backend_probe,win_proc,file_guard,ports} 的全部文件（用 `git grep -l -E "runtime/(backend_probe|win_proc|file_guard|ports)" -- runtime tests` 枚举并写入 fix log，不扩大到其他文件）; docs/architecture.md; CONTRIBUTING.md; docs/zh/CONTRIBUTING.md; config/exceptions.json; scripts/check-structure.mjs; tests/unit/js/contract/boundary-governance.test.ts; tests/unit/js/src-backend-spawn.test.ts; tests/unit/js/backend-win-cleanup.test.ts.

  Steps:

  1. 建 shared/tsconfig.json，显式写全 compilerOptions（不 extends 根配置）：target ES2023、lib ["ES2023"]、module NodeNext、moduleResolution NodeNext、strict true、types ["node"]、declaration true、declarationDir ../lib/types/shared、outDir ../lib/shared、rootDir .、skipLibCheck true、esModuleInterop true、forceConsistentCasingInFileNames true、sourceMap true、composite true、tsBuildInfoFile ../lib/shared/tsconfig.tsbuildinfo、include **/*.ts；runtime/tsconfig.json 加 composite true、references [../shared] 与 tsBuildInfoFile ../lib/runtime/tsconfig.tsbuildinfo；根 tsconfig.json 加 composite true、references [./shared] 与 tsBuildInfoFile lib/tsconfig.tsbuildinfo；新建 tsconfig.build.json（files: []、references [shared, runtime, tsconfig.json]）。
  2. package.json 增加 imports 映射 "#shared/*.js" 到 types lib/types/shared/*.d.ts、default lib/shared/*.js；build 改为 gen-routes && gen-gateway-schema && node scripts/build.mjs all；scripts/build.mjs 的 all 改为一次 tsc -b tsconfig.build.json + buildClient；typecheck 改为 node scripts/typecheck.mjs -b tsconfig.build.json && node scripts/typecheck.mjs -p tests/tsconfig.json；scripts/typecheck.mjs 识别 -b 且不追加 --noEmit；tests/tsconfig.json 显式 composite:false、noEmit true、rootDir ..；scripts/tsconfig.json 不在本任务修改，2.3 统一 include 全部新脚本；scripts/check-build.mjs 的 tsc -p 改为 tsc -b，临时 tsconfig 不 extends 根 composite；gate 表 typecheck 行改为 -b 命令，format 行加 shared/**；unit/integration/contract/coverage-js 四行的 needs 加 build；lint 行保持 1.3 已加入的 workflow-coverage，不重复添加。2.3 再删除旁路脚本、build.mjs 旧 target 代码与 check-tsconfig 清理。
  3. 把 runtime/backend_probe.ts、runtime/win_proc.ts、runtime/file_guard.ts、runtime/ports.ts 移到 shared/platform/ 对应文件；导出名不变；所有 runtime/src 消费改为 #shared/platform/*.js；tests 改为相对 import shared/ 源码。
  4. 删除 src/host/runtime-bridge.ts；src/host/backend/index.ts、process-scan.ts、spawn.ts 改为直接 #shared/platform/*.js（不得 import runtime 或 lib）；删除 config/exceptions.json 的 runtime-bridge 条目；check-structure.mjs TARGET_FILES 删除 bridge，并把 shared 加入 line-budget 的 walkSource 集合（scripts/check-structure.mjs:289-291 现有 walk，不假设存在 WALK_ROOTS 常量）；TARGET_FILES 只加入具体文件 shared/platform/{http-probe,win-proc,file-guard,ports}.ts（TARGET_FILES 是精确数组，禁止放 glob；availability/json-util 归 2.2）；把 docs/architecture.md:418/:468 与 CONTRIBUTING.md:127、docs/zh/CONTRIBUTING.md:116 的 “仅 runtime-bridge 例外” 改为 shared/platform 说明，删除该例外。
  5. vitest.config.ts 的 coverage.include 增加 `shared/**/*.ts`；eslint.config.mjs 的 TS_FILES 加入 shared/**/*.ts，elements/boundaries 增加 shared 元素并允许 src/runtime 从 #shared 导入（shared 只允许 node: 内置与 shared 内部相对导入，禁止 import src/runtime）；scripts/check-any.mjs、scripts/check-function-budget.mjs 与 format 命令的扫描集合加入 shared；src/runtime 的 no-restricted-imports 仍禁止 lib/runtime/**，但 bridge 例外文件已不存在；2.4 再扩到 lib/**。shared 加入 coverage 后重跑 coverage 并复核 config/coverage-thresholds.json 的 floor，若被稀释则按新分母调整而不是删除 shared。
  6. scripts/check-tsconfig-layout.mjs 的 PROJECTS 增加 shared，允许 tsconfig.build.json 并要求 files: [] 与三 references；其他根 tsconfig.*.json 仍禁止。scripts/ensure-build.mjs 的 NEED 列表加入 lib/shared/platform/{http-probe,win-proc,file-guard,ports}.js，删除已搬走的 lib/runtime/file_guard.js 与 lib/runtime/backend_probe.js；WATCH_DIRS 加入 shared，WATCH_FILES 加入 shared/tsconfig.json。不要把 shared/**/*.ts 放进 NEED（NEED 是精确文件存在检查，glob 永不成立）。
  7. boundary-governance.test.ts 删除 `files: ['src/host/runtime-bridge.ts']` 例外断言，改为断言 eslint.config.mjs 不含 runtime-bridge；其 workflow/check:finalization 断言分别在 1.3 与 1.11 已改。src-backend-spawn.test.ts 与 backend-win-cleanup.test.ts 删除对 src/host/runtime-bridge.js 的 vi.mock/import，改 import shared/platform/win-proc；win-spawn/ports/lifecycle-ports-wiring/backend-probe 测试的 mock/源路径同步改到 #shared/platform。

  Verify:

      rm -rf lib
      node node_modules/typescript/bin/tsc -b tsconfig.build.json
      node scripts/typecheck.mjs -b tsconfig.build.json
      test -z "$(git ls-files --others --exclude-standard | grep -E 'tsbuildinfo|lib/.*\.d\.ts$')"
      node -e "import('./scripts/ensure-build.mjs').then(m=>{if(!m.artifactsExist())process.exit(1)})"
      npm run gate -- --only typecheck,lint,unit
      ! git grep -n "runtime-bridge" -- src runtime shared
      ! git grep -n -E "from ['\"][^'\"]*lib/(runtime|shared)" -- src runtime shared
      node -e "const fs=require('node:fs'),path=require('node:path'); let bad=[]; (function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name); if(e.isDirectory()){if(['lib','node_modules','.git','coverage','.venv'].includes(e.name))continue; w(p)} else if(e.name.endsWith('.tsbuildinfo')) bad.push(p)}})('.'); if(bad.length){console.error(bad.join('\n'));process.exit(1)}"

  Acceptance: clean lib 后 tsc -b 成功，且 lib/ 之外没有 tsbuildinfo 或未跟踪的 .d.ts 产物（用 node 遍历断言，因为 lib/ 被 gitignore，git ls-files --others 看不到；不要求整树 git status 为空，因为 task 改动按约定已暂存）；ensure-build 的 artifactsExist() 在构建后为 true；bridge 文件与 import 无命中；#shared 在 eslint 与 tsc 都解析；unit 绿；shared 中无 src import；2.1 结束时 npm run gate 绿。

- [x] 2.2 合并 availability，生成物改为两项

  Goal: availability 只有一份实现；generated 目标固定为 shared 的 TS 与 addon 的 Python；host 的重复 stage 消息消失。

  Depends on: 2.1.

  Paths: shared/protocol/availability.ts; shared/protocol/json-util.ts; shared/protocol/availability.generated.ts; extension/dsh_blender_bridge/availability_schema.py; src/contracts/dynamic.ts (仅搬 isRecord/text 并 re-export); src/contracts/availability.ts (改为单语句 re-export); src/contracts/availability.generated.ts (删); runtime/core/availability.ts (改为 re-export); runtime/core/availability-schema.generated.ts (删); config/availability.json; scripts/gen-availability.mjs; scripts/check-availability-schema.mjs; scripts/check-structure.mjs (TARGET_FILES 加 shared/protocol 三文件); 所有 import 这两份实现的 src/runtime 文件; tests/contract/availability.test.ts; tests/unit/js/contract/availability-schema.test.ts; tests/unit/js/contract/availability-stage.test.ts.

  Steps:

  1. 合并校验器：保留 host 的 AVAILABILITY_REQUIRED_FIELDS 循环与 fallback/evidence 检查；对 stage 只报 "stage is missing" 一条，循环跳过已报告字段；保证每个缺失字段一条消息。normalizeAvailability 原样搬入 shared，保留 LEGACY_STAGE_ALIASES 与 execute_code/execute-code 归一化。把 isRecord/text 的实现从 src/contracts/dynamic.ts 搬到 shared/protocol/json-util.ts，并让 src/contracts/dynamic.ts 重新导出这两个符号（现有导入点不改）；shared 不 import src。
  2. src/contracts/availability.ts 与 runtime/core/availability.ts 保留为 re-export 薄壳，公共符号从 #shared/protocol/availability.js 转出；每个文件必须恰好一条语句 `export { value, type T, ... } from '#shared/protocol/availability.js'`（所有符号放同一个 export list），以通过 check-no-shims 的 single-line-reexport 规则，不新增例外；删除重复实现体，不删除这两个入口文件，避免现有测试/调用点断裂。不存在“删掉或保留”的二选一；本任务一律保留薄壳。删除 src/contracts/availability.generated.ts 与 runtime/core/availability-schema.generated.ts；新代码直接 import shared。薄壳的最终删除归 alpha-2b，并在 future tasks 记录。
  3. scripts/gen-availability.mjs：GENERATED_FILES 改为 ["shared/protocol/availability.generated.ts","extension/dsh_blender_bridge/availability_schema.py"]；contents 固定 [renderTs, renderPy]；renderTs 生成 shared 路径，renderPy 生成 addon 路径；validate 用 sameOrder 校验 config/availability.json#generated 与两项完全一致；main --check 保持。
  4. config/availability.json#generated 改为两项同序；重跑 node scripts/gen-availability.mjs；运行 node scripts/check-availability-schema.mjs 验证，不运行已删除的 npm 别名 check:availability。
  5. 在 scripts/check-structure.mjs 的 TARGET_FILES 加入 shared/protocol/availability.ts、shared/protocol/json-util.ts、shared/protocol/availability.generated.ts（精确文件；TARGET_FILES 不接受 glob）。
  6. availability.test.ts 对 corpus 断言 host 与 runtime 共用实现后每个缺失字段一条消息；更新 availability-schema.test.ts 与 availability-stage.test.ts 的 generated 路径/常量导入；1.7 没有 host behavior 条目，因此本任务只更新测试，不删除 expected-fail。
  Verify:

      rm -rf lib && node node_modules/typescript/bin/tsc -b tsconfig.build.json
      node scripts/gen-availability.mjs --check
      node scripts/check-availability-schema.mjs
      node scripts/test.mjs contract -- availability
      node scripts/checks/test-layers.mjs --check

  Acceptance: GENERATED_FILES 恰两项且与 config 同序；旧的两份 TS generated 文件不存在；Python 生成物仍在 extension（2.5 再移动）；corpus 每个缺失字段一条消息；host 与 runtime 两个入口都只报一条；expected-fail 中没有 availability 条目且 --check 绿。

- [x] 2.3 收敛 build/typecheck，删除旁路脚本

  Goal: build.mjs all 只做 tsc -b + build-client，不构建 extension；typecheck 用 -b 且不追加 --noEmit；旁路脚本删除；tests/tsconfig 复核为 composite:false；scripts tsconfig 包含新脚本。

  Depends on: 2.1, 2.2.

  Paths: scripts/build.mjs; scripts/typecheck.mjs; scripts/check-build.mjs; scripts/check-tsconfig-layout.mjs; scripts/check-parity.mjs; package.json; tests/tsconfig.json; scripts/tsconfig.json; scripts/README.md; tests/unit/js/contract/tsconfig-layout.test.ts.

  Steps:

  1. build.mjs：2.1 已把 all 改为一次 tsc -b + buildClient；本任务删除旧 runtime->host compile 函数与单目标分支，只保留 all 与 buildClient；不构建 extension。
  2. typecheck.mjs：删除“先 build runtime”的隐式逻辑与旧 -p runtime 分支；确认 -b 直接执行 tsc -b 且不追加 --noEmit；-p 模式仍可 noEmit。
  3. check-build.mjs：2.1 已把 tsc -p 改为 tsc -b；本任务删除残留手写顺序，产物断言使用显式 emit 临时 tsconfig（target ES2023、module/moduleResolution NodeNext、strict、types ["node"]、outDir/declarationDir 指向临时目录、composite false、noEmit false），不 extends 根 composite 配置；类型检查另用 noEmit 配置。保留 @ts-nocheck、runtime .mjs、build-client --check 检查。
  4. package.json 删除 build:runtime、build:host、typecheck:src、typecheck:runtime；检查 scripts/README、check-parity、docs 引用并同步。
  5. 确认 2.1 已设置 tests/tsconfig.json composite:false、noEmit true、rootDir ..、include **/*.ts（2.3 只复核，不重复修改）；2.3 是 scripts/tsconfig.json include 的最后复核者：把 design.md A7 列出的 9 个新脚本加入，并确认 1.1/1.3/1.9/1.10/1.12 已追加的脚本都在 include；只补充遗漏，不重写、不删除既有条目。
  6. check-tsconfig-layout.mjs：只更新 R3 的 package -p targets 与 build 引用检查；它不读 py/extension 路径，不要在本任务声称同步这些路径。确认 2.1 已加入的 PROJECTS shared 仍在，不重复添加；tsconfig.build.json 只允许 solution 形状。ensure-build.mjs 的 NEED/WATCH 更新归 2.1，不在本任务。同步 tests/unit/js/contract/tsconfig-layout.test.ts：把 “rejects a build reference that points at a missing file” 的 fixture 从 fake scripts/build.mjs 的 TARGETS 改为 package.json 的 scripts（如 typecheck: "tsc -p missing/tsconfig.json"），仍期望 R3 与 missing/tsconfig.json；不要保留依赖已删除 TARGETS 的断言。
  7. npm run gate 全绿；特别检查 typecheck 行与 build 行。

  Verify:

      rm -rf lib
      npm run build
      node -e "const t=require('node:fs').readFileSync('scripts/build.mjs','utf8'); if (/\bTARGETS\b|\bcompile\s*\(|build:extension/.test(t)) process.exit(1)"
      node scripts/typecheck.mjs -b tsconfig.build.json
      node scripts/check-build.mjs
      node scripts/check-tsconfig-layout.mjs
      node -e "const p=require('./package.json'); for (const k of ['build:runtime','build:host','typecheck:src','typecheck:runtime']) if (p.scripts[k]) process.exit(1)"

  Acceptance: build 只执行一次 tsc -b + client；typecheck 的 -b 步骤无 --noEmit；四个旁路 script 不存在；tests/tsconfig composite:false；scripts tsconfig 覆盖新脚本；check-build 的产物断言临时 tsconfig 显式声明 target/module/moduleResolution/strict/types 与 outDir/declarationDir，composite:false 且 noEmit:false，不 extends 根 composite；类型检查的 noEmit 配置单独存在；check-build 与 layout 绿；gate 绿。

- [ ] 2.4 ESLint 边界收敛到 lib/**

  Goal: src/runtime 不得 import 任何 lib/ 路径；shared 元素、#shared 与 bridge 文件例外的删除已在 2.1 完成，本任务只把 lib 禁止范围扩到 lib/**。

  Depends on: 2.1, 2.3.

  Paths: eslint.config.mjs 的 boundaries/no-restricted-imports 规则（只改规则，不新增文件）；docs/architecture.md 的边界段（2.1 已写一半）.

  Steps:

  1. 不重新处理 bridge 文件例外：2.1 Step 7 已删除并在 boundary-governance.test.ts 断言 eslint.config.mjs 不含 runtime-bridge；本步只运行 `git grep -n "runtime-bridge" -- eslint.config.mjs` 确认无命中，若命中则说明 2.1 未完成，停止并报告 lead（不要在这里重新引入/删除该例外）。
  2. 把禁止组从 lib/runtime/** 扩到 lib/**，错误消息改为“src/runtime 不得 import lib/：构建产物只能由 Node 运行时加载，源码用 #shared 或相对源码”。
  3. 确认 shared 元素的 import 规则允许 node: 内置与 shared 内部相对；禁止 shared import src/runtime。
  4. 跑 eslint 与 unit；把任何新失败按 A 负责修复（改 import），不写 expected-fail。

  Verify:

      node node_modules/eslint/bin/eslint.js src runtime shared tests/contract scripts/checks
      npm run gate -- --only lint,unit

  Acceptance: 注入 import "../../lib/runtime/x.js" 后 eslint 报错；bridge 例外不存在且 `git grep runtime-bridge -- eslint.config.mjs` 无命中；shared 不能被 src/runtime 反向 import；lint 绿。

- [ ] 2.5 原子迁移 blender/、改包名、升 2.1.1、重建 zip

  Goal: blender/python 与 blender/addon 成为唯一布局；包名 dsh_blender_runtime；addon 身份 2.1.1；2.1.0 只作为 legacy fixture；所有消费者同批更新。

  2.5 是单个原子提交，内部 1-12 步允许旧路径/旧包名仍存在、gate 可红；只在 Step 12 和提交前要求 gate 绿。不要把 2.5 拆成多个提交，也不要在中间步骤要求 old-paths --blocking 为 0。因为 1.1-2.4 尚未提交，Step 0 必须先建 checkpoint：lead 在 2.5 开始时提交（或 tag）1.1-2.4 的当前树，2.5 自己的提交只包含本任务 diff；若中途失败，git reset --hard <checkpoint> 能保留前面全部工作。没有 checkpoint 不得执行 7 个 git mv。

  Depends on: 2.1-2.4.

  Paths: 按 design.md A6 的消费者清单与机械 rename 规则逐项执行；清单外发现真实路径/版本消费者时，可就地修并写入 fix log，同时把文件加入 A6 清单，不得扩大工具/协议等行为变更；移动后的 blender/python/**、blender/addon/**、删除的 extension/** 与 py/**；关键新增 tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip（1.8 已建）与 blender/addon/dsh_blender_bridge.zip；tests/unit/js/contract/boundary-governance.test.ts 的 pyproject root_packages 断言随包名改。A6 清单本轮补齐的无主文件必须在本任务修完：.gitattributes、CONTRIBUTING.md、docs/部署SOP.md、docs/AI-安装提示词.md、docs/DSH-更新适配.md、docs/给第三方的安装清单.md、docs/zh/CONTRIBUTING.md、docs/zh/SECURITY.md、tests/README.md、tests/unit/js/ext-path.test.ts、tests/unit/js/platform-paths.test.ts、tests/unit/js/provenance.test.ts、tests/unit/js/job-queue.test.ts、tests/helpers/bpy_stub.py、tests/e2e/addon_extension_install.mjs、tests/e2e/linux_preview_see.mjs、tests/e2e/addon_presence_draw.mjs、tests/e2e/addon_reverse_connect.mjs、tests/e2e/see_modes_gui.mjs、tests/e2e/virtual_gui_session.mjs、tests/e2e/windows_ga_v0.mjs、tests/e2e/blender/native_support.py、tests/e2e/blender/native_runner.py、tests/e2e/blender/harness.py、tests/e2e/blender/package_check.py、tests/e2e/blender/native/**、runtime/core/dispatcher/index.ts、tests/fixtures/public-contract.json、tests/contract/addon-fixture.test.ts、tests/contract/python/test_addon_manifest.py、tests/unit/js/contract/addon-pack.test.ts 的 installDocs 数组、.gitignore、MIGRATIONS.md、config/coverage-thresholds.json、config/contracts.json、config/plan-ids.json、config/plan-id-baseline.json、config/function-budget-allowlist.json、tests/unit/python/test_addon_session_settings.py、scripts/check-blender-extension.mjs、openspec/specs/blender/python-modules/spec.md、scripts/gen-routes.mjs、scripts/gen-gateway-schema.mjs、scripts/gen-availability.mjs、scripts/gen-py-versions.mjs、scripts/check-py-source-strings.mjs、scripts/check-runtime-layout.mjs、scripts/check-python-imports.mjs、scripts/check-python-static.mjs、scripts/check-structure.mjs、scripts/check-availability-schema.mjs、scripts/check-behavior-matrix.mjs、scripts/python_function_budget.py、scripts/install-smoke.mjs、scripts/build-extension.mjs、scripts/publish-extension.mjs、scripts/stage-win-helper.mjs、scripts/checks/release-consistency.mjs、scripts/checks/workflow-coverage.mjs、scripts/check-doc-paths.mjs、scripts/checks/old-paths.mjs、scripts/ensure-build.mjs、eslint.config.mjs、package.json；2.6 不再做这些文件的路径替换。

  Steps:

  0. 建立 checkpoint：确认工作树只含 1.1-2.4 的预期改动，`git add -A` 后由 lead 提交为 checkpoint（或至少 `git tag a2a-before-2.5`）；记录 commit/tag。没有 checkpoint 就停止并报告 lead。随后 2.5 的 `git add -A` + 最终提交只应增加本任务 diff。
  1. 准备：复制当前 2.1.0 zip 到 tests/fixtures/addon/（1.8 已做），确认 .gitignore 允许 fixture；记录 sha256。
  2. 移动（严格按序）：

         node -e "const fs=require('node:fs'); for (const d of ['blender/python','blender/addon']) fs.mkdirSync(d,{recursive:true})"
         git mv py/dsh_runtime blender/python/dsh_blender_runtime
         git mv extension/dsh_blender_bridge blender/addon/dsh_blender_bridge
         git mv extension/dsh_blender_bridge.zip blender/addon/dsh_blender_bridge.zip
         git mv extension/LICENSE blender/addon/LICENSE
         git mv extension/NOTICE blender/addon/NOTICE
         git mv extension/README.md blender/addon/README.md
         git mv extension/README.zh.md blender/addon/README.zh.md
         git clean -fdX extension   # 删除被 .gitignore 覆盖的 __pycache__；只作用于 extension/
         rmdir extension
         git clean -fdX py          # 同上：py/ 下只应剩被忽略的 __pycache__
         rmdir py

     不用 git mv extension blender/addon。
  3. 包改名：import dsh_runtime -> dsh_blender_runtime；更新 runtime/paths.ts、runtime/transport/settings.ts、runtime/core/kernel/{api,bootstrap}.ts、runtime/core/evidence.ts、runtime/core/plan/ext-check.ts、runtime/classes.ts、runtime/launch/resolve.ts、runtime/transport/addon-handshake*.ts、runtime/core/engine-api/doctor-addon.ts、runtime/core/queue/render-passes-script.ts、runtime/execution/jobs/script/preload.ts、runtime/execution/workers/worker-start.ts、runtime/catalog/commands.ts、runtime/core/engine/lifecycle.ts、runtime/core/sessions/attach.ts、runtime/core/sessions/virtual-gui.ts；tests/conftest.py 的 PACKAGE_ROOT = ROOT/"blender/python"、RUNTIME = .../"dsh_blender_runtime"；tests/contract/** 的 sys.path 插入路径与 import；pyproject.toml root_packages/containers、pyrightconfig.*、check 脚本与文档。scripts/build-extension.mjs 的 EXTENSION_DIR/PACKAGE_DIR/ZIP_PATH/ROOT_EXTRAS 改为 blender/addon；scripts/publish-extension.mjs、install-smoke、stage-win-helper 的路径常量同批。tests/unit/js/contract/boundary-governance.test.ts 的 pyproject root_packages 断言把 dsh_runtime 改为 dsh_blender_runtime；tests/unit/js/job-queue.test.ts:390 的 `import dsh_runtime.render.view, dsh_runtime.core.perf` 改为 `dsh_blender_runtime`；tests/e2e/blender/native_runner.py:49 的 `repo/"py"`、:50 的 `repo/"py"/"dsh_runtime"`、:55 的 `repo/"py"` 改为 `repo/"blender"/"python"` 与 `repo/"blender"/"python"/"dsh_blender_runtime"`（pathlib `/` 形态）；scripts/python_function_budget.py:12 的两个 base `py/dsh_runtime` 与 `extension` 改为 `blender/python/dsh_blender_runtime` 与 `blender/addon`，任一缺失必须 exit 1，不得静默 skip；scripts/check-blender-extension.mjs 的检测根改为 `blender/addon`；openspec/specs/blender/python-modules/spec.md 的两处 `dsh_runtime` 改为 `dsh_blender_runtime`（2.6 只复核）；tests/e2e/blender/native/*.py 的 `dsh_runtime.<domain>` 断言改新包名；runtime/core/dispatcher/index.ts:6 注释改新地址。
  4. settings：settings_manifest.PACKAGE_DIR_NAME = "dsh_blender_runtime"；settings_apply.py、settings_manifest.py 与 commands/core/screenshot.py 的所有 `dsh_runtime` 字面量/import 改为新名（settings_apply.py:9/:32/:265/:290/:293/:300，settings_manifest.py:4/:13/:31/:46/:146/:148，screenshot.py:6/:65/:315；以移动前的 `git grep -n "\\bdsh_runtime\\b" -- extension/dsh_blender_bridge` 清单为准），唯一例外是新 stale-root 条件中用于检测旧根的 `dsh_runtime` 目录名字面量；`blender/python/dsh_blender_runtime/**` 内的所有 `dsh_runtime` 字面量与 import（含 `_paths_live.py:299-317` 的包前缀、`_migration.py:27` 的提示文案、`offline_bootstrap.py` 的 import、各 `_impl` 的 `from dsh_runtime`）改为 `dsh_blender_runtime`；移动前用 `git grep -n "\\bdsh_runtime\\b" -- py extension/dsh_blender_bridge` 取清单，移动后同一清单在 `blender/python` 与 `blender/addon` 下除 stale-root 一行外必须为空；新的条件严格按 design A6：_norm(entry) != wanted && (isdir(entry/dsh_runtime) || isdir(entry/dsh_blender_runtime))，不是“entry 不等于当前安装根”的模糊表述；新增回归测试到 tests/unit/python/test_addon_session_settings.py：函数 test_cleanup_removes_stale_package_roots，构造含旧 py/ 条目、新 blender/python 条目与当前 root 的 sys.path，断言前两者被清理且当前 root 保留。
  5. 生成物：config/gateway.json#addon.version=2.1.1；gen-gateway-schema.mjs GENERATED_FILES 第二项与 config/gateway.json#generated 第二项改为 blender/addon/dsh_blender_bridge/gateway_schema.py；重跑 `node scripts/gen-gateway-schema.mjs`，然后 `git add -A`（git mv 后 index 里有旧内容；生成物必须先 stage），再以 `git diff --exit-code -- runtime/transport/gateway-schema.generated.ts blender/addon/dsh_blender_bridge/gateway_schema.py` 验证生成物，不运行已删除的 npm 别名 check:gateway-schema。config/availability.json#generated 第二项与 gen-availability.mjs 的 GENERATED_FILES 第二项改为 blender/addon/dsh_blender_bridge/availability_schema.py；重跑 gen-availability；node scripts/check-availability-schema.mjs 绿（两项仍按原顺序）。scripts/gen-py-versions.mjs 的 PACKAGE_DIR 改为 blender/python/dsh_blender_runtime，重跑 gen-py-versions 更新 config/py-versions.json；config/py-versions.json 本身没有 PACKAGE_DIR 字段，9 个模块 __version__ 保持 2.1.0。config/coverage-thresholds.json#python.scope 的 10 条 `extension/dsh_blender_bridge/...` 前缀改为 `blender/addon/...`；check-coverage 的 python 段按 scope endsWith 匹配，不改会静默失败。本步的 git diff 只证明 worktree 与 index 一致；生成物相对 HEAD 的可重现性由 Step 12 的 gate 与 CI 在已提交树上验证。
  6. 身份：blender_manifest.toml version=2.1.1；ADDON_VERSION 只由生成的 gateway_schema.py 提供（protocol.py re-export），__init__.py 没有版本字面量，禁止添加 bl_info；config/gateway.json addon.version=2.1.1；更新 addon 文案/常量（runtime doctor/handshake/launch/classes、runtime/core/engine/lifecycle.ts、runtime/core/sessions/attach.ts、runtime/core/sessions/virtual-gui.ts、runtime/transport/settings.ts、README、AGENTS、llms、SECURITY、skills、docs/DSH-更新适配.md、docs/给第三方的安装清单.md、tests/README.md、extension/README.zh.md（2.5 后为 blender/addon/README.zh.md））；排除 config/py-versions.json 与 blender/python/dsh_blender_runtime 下 9 个模块文件（assembly/clearance.py、core/evalharness.py、core/perf.py、core/pipeline.py、core/planner.py、core/presets.py、core/txn.py、render/calib.py、render/montage.py）的 __version__（这 9 个源文件版本保持 2.1.0，不 bump）。
  7. 版本/路径消费者：.gitignore 改为 !blender/addon/dsh_blender_bridge.zip 与 !tests/fixtures/addon/*.zip；gate 表 extension-build/blender-validate/coverage-python/old-paths 行按 design.md A1 的最终值更新，build 行的 git diff 加入 blender/addon/dsh_blender_bridge/gateway_schema.py；old-paths 改 --blocking；AGENTS.md 的 py/dsh_runtime 与 extension/dsh_blender_bridge 标记改为 blender/python 与 blender/addon，并同步 agents-doc.test.ts 的同一组标记；README.md:33/99/197、docs/zh/README.md:33/97/194 的 6 处 zip 路径；README.md:222-225、CONTRIBUTING.md:178-179、docs/zh/README.md:218-221、docs/zh/CONTRIBUTING.md:162-164 的 extension/、extension/LICENSE、extension/NOTICE 文本和链接都改为 blender/addon/、blender/addon/LICENSE、blender/addon/NOTICE（docs/zh 链接保持 ../../ 前缀）；同步根文档中的扩展目录措辞：CONTRIBUTING.md:19、docs/zh/CONTRIBUTING.md:17 的 extension/（Blender side）改为 blender/；CONTRIBUTING.md:98、docs/zh/CONTRIBUTING.md:91 的目录改为 blender/addon/；CONTRIBUTING.md:117、docs/zh/CONTRIBUTING.md:108 的包路径改为 blender/addon/dsh_blender_bridge；README.md:99、docs/zh/README.md:97 的 extension/ 目录文本改为 blender/addon/（zip 文件名不变）；blender/addon/dsh_blender_bridge/commands/core/screenshot.py 的旧包名与错误文案；.gitattributes 的 zip 行；CONTRIBUTING.md、docs/部署SOP.md、docs/AI-安装提示词.md、docs/DSH-更新适配.md、docs/给第三方的安装清单.md、tests/README.md 的 py/zip 路径；tests/unit/js/contract/addon-pack.test.ts 的 installDocs 数组中的 extension/README.md 改为 blender/addon/README.md；tests/contract/python/test_addon_manifest.py 的版本断言改 2.1.1；docs/zh/CONTRIBUTING.md 的 py 路径与 docs/zh/SECURITY.md 的 extension 路径；docs/architecture、docs/操作教程、docs/配置参考、宿主集成文档、AGENTS、llms、SECURITY、skills 的路径与 import 名；docs/adr 留到 2.6 创建，2.5 不写 ADR；package.json files 的 py/extension -> blender；pyproject/pyright；workflow 的 --cov=extension -> --cov=blender/addon（gate 表行即可）；release-consistency PATHS、workflow-coverage 的 release package/publish allowlist 与 Blender 路径从 extension 改为 blender/addon；tests/e2e/addon_extension_install.mjs 与 tests/e2e/blender/native_support.py 的旧路径（但 addon_extension_install.mjs 中 `git show <tag>:extension/...` 与 `legacyZip: "v3.0.6:..."` 两类历史 tag 行保留不动）；MIGRATIONS.md:103 的旧 zip 链接改为 blender/addon/dsh_blender_bridge.zip（历史代码路径文本走 1.12 的 historical 例外）；extension/README.md 与 README.zh.md 移动到 blender/addon 后修正相对链接（check-doc-paths 不扫该目录，必须手工修）。scripts/checks/old-paths.mjs 中的四项 addon 身份路径（config/gateway.json 不变；manifest、gateway_schema.py、zip）与 A6 文案路径同批从 extension/ 翻到 blender/；1.12 的数组不得静默跳过缺失文件。
  8. fixture：public-contract.json 的 addon 改 2.1.1，新增 legacyAddon:"2.1.0" 与 legacyAddonSha256:<步骤 1 的 sha256>，删除 addonTarget；addon-fixture.test.ts 断言 sha256；capability.lock 与 fixture 的重叠计数再次对拍；1.4/1.6 的交叉检查仍绿。
  9. zip：node scripts/build-extension.mjs 重建 blender/addon/dsh_blender_bridge.zip；确认单根 dsh_blender_bridge/、manifest 2.1.1；然后 git add blender/addon/dsh_blender_bridge.zip，再运行 git diff --exit-code -- blender/addon/dsh_blender_bridge.zip。git mv 已把旧 2.1.0 blob 放进 index，重建后必须把新 zip 也 stage，git diff 才是 index-vs-worktree 的干净比较；最终提交仍由 lead 执行。本步骤只证明新 zip 已 stage 且 worktree 与 index 一致，不声称验证 HEAD 内容；内容可重现由 CI 在已提交树上运行 extension-check（build-extension --check）证明。2.5 结束后由 lead 在验收后提交并打 tag；2.6 开工前必须确认该 tag/commit 存在。
  10. check-structure、check-runtime-layout、check-py-source-strings、check-behavior-matrix、check-python-imports、check-python-static、check-doc-paths 的路径同步；check-structure 的两条 walk 改为 blender/python 与 blender/addon，并断言扫描文件数 > 0；增加可注入 root 的负例：空目录必须 exit 1，不得静默成功；check-doc-paths 的 PATH_ROOTS 删除 py、extension，加入 blender。check-tsconfig-layout 不读 py/extension，不要在这一步改它。
  11. 全仓旧标识扫描（本机可能没有 rg，统一用 git grep）：git grep -n -E "py/dsh_runtime|extension/dsh_blender_bridge|extension\\.dsh_blender_bridge|(^|[^[:alnum:]_])dsh_runtime([^[:alnum:]_]|$)|2\\.1\\.0" -- src runtime tests scripts config openspec/specs blender AGENTS.md README.md .github docs/操作教程.md docs/配置参考.md docs/architecture.md docs/部署SOP.md docs/AI-安装提示词.md docs/宿主集成-接口契约-v2.3增补.md docs/DSH-更新适配.md docs/给第三方的安装清单.md docs/zh/README.md docs/zh/CONTRIBUTING.md docs/zh/SECURITY.md tests/README.md skills blender/addon/README.zh.md；逐条判定 A 负责并更新，至少覆盖 tests/unit/js/contract/{addon-pack,command-contract,extension-build,extension-publish,gateway-schema,gateway-addon-boundary,doctor-handshake,lifecycle-config,security,runtime-layout,surface-fit,routes-generated,runtime-fingerprint}、tests/unit/js/{ext-path,platform-paths,provenance,job-queue}.test.ts、tests/helpers/bpy_stub.py、tests/e2e/blender/{native_runner.py,native/**}、tests/e2e/{addon_extension_install,linux_preview_see,addon_presence_draw,addon_reverse_connect,see_modes_gui,virtual_gui_session,windows_ga_v0}.mjs、tests/e2e/blender/{harness.py,package_check.py}、runtime/core/dispatcher/index.ts、tests/unit/python 的旧路径测试、tests/integration/js/package-contract、tests/integration/python/test_addon_packaging、tests/contract/python/test_addon_manifest.py。合法保留、不更新：tests/fixtures/public-contract.json 的 legacyAddon/legacyAddonSha256、tests/fixtures/addon/** 的文件名与断言、docs/planning/**、CHANGELOG.md、MIGRATIONS.md、blender/python/dsh_blender_runtime 的 9 个模块文件（assembly/clearance.py、core/evalharness.py、core/perf.py、core/pipeline.py、core/planner.py、core/presets.py、core/txn.py、render/calib.py、render/montage.py）的 __version__与 config/py-versions.json 的模块 __version__、blender/addon/dsh_blender_bridge/settings_apply.py 的 stale-root 条件 `dsh_runtime`、tests/e2e/addon_extension_install.mjs 的两类历史 tag 行。其余 2.1.0 必须更新。运行 unit、contract、python、extension-unit；任何因旧路径/旧版本失败的测试必须在 2.5 当批修复，不得 expected-fail。
  12. 跑完整 `npm run gate`（不是子集）；所有 local:false 行（parity、blender-validate、linux-preview、coverage-js、coverage-python、coverage-check、release-consistency）在默认运行中是 skipped，不产生 blocked，在 Windows 上不得用 --only 选中它们并期望 passed；本机缺 MSVC 时 win-helper 三行允许 blocked；其余所有 local:true 行必须 passed；同时检查 tests/e2e/*.mjs 与 harness 的旧路径由 old-paths 覆盖。逐项修到绿。

  Verify:

      node scripts/checks/old-paths.mjs --blocking
      node scripts/check-doc-paths.mjs --enforce
      ! git grep -n 'extension/' -- README.md CONTRIBUTING.md docs/zh/README.md docs/zh/CONTRIBUTING.md
      node -e "const fs=require('node:fs'),cp=require('node:child_process'); for(const f of fs.readdirSync('tests/e2e').filter(x=>x.endsWith('.mjs'))) cp.execFileSync(process.execPath,['--check','tests/e2e/'+f],{stdio:'inherit'})"
      git ls-files blender/addon/dsh_blender_bridge.zip tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip
      node scripts/gen-py-versions.mjs --check
      node scripts/gen-availability.mjs --check
      node scripts/gen-gateway-schema.mjs && git diff --exit-code -- runtime/transport/gateway-schema.generated.ts blender/addon/dsh_blender_bridge/gateway_schema.py
      node scripts/test.mjs contract
      VERSION=3.1.0-alpha.1 npm run gate -- --only release-consistency
      # release-consistency 在 Windows 上同样必须 passed；下一行 parity/blender-validate/coverage-python 允许 blocked（exit 3），勿当失败
      VERSION=3.1.0-alpha.1 npm run gate -- --only parity,blender-validate,coverage-python
      npm run gate
      node scripts/gate.mjs --list | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s); const r=j.rows.find(x=>x.id==='linux-preview'); if(!r)process.exit(1)})"
      node -e "const p=require('./tests/fixtures/public-contract.json'); if(p.addon!=='2.1.1'||!p.legacyAddonSha256) process.exit(1)"

  Acceptance: checkpoint commit/tag 存在且 2.5 的 diff 只含本任务；根文档 README/CONTRIBUTING 与 docs/zh 的 license 链接不含 extension/；old-paths --blocking 为 0（allowlist 外）；两个 zip 未被忽略且被跟踪；config/availability.json 的两项 generated 与 py-versions/gateway generated 均绿；manifest/identity 2.1.1；2.1.0 fixture sha 匹配；zip 单根 2.1.1（构建脚本检查）；pack 含 blender 路径且不含 py/、extension/；无裸 py/、extension.dsh_blender_bridge、dsh_runtime import；openspec/specs 无旧包名；check-structure 空 walk root 负例 exit 1；本地 gate 的 local:true 行除本机缺少 MSVC 导致 win-helper-build/e2e/check 三行 blocked 外全 passed；release-consistency 在 ubuntu 与 windows 的 --only 显式运行都必须 passed（纯 Node，无 Blender/venv 依赖）；parity/blender-validate/coverage-python 三条 local:false 行在 Windows 上因 runsOn 不匹配只允许 blocked，在 Linux 上缺 Blender/venv 时也只允许 blocked，不允许 failed，并由 ubuntu CI 覆盖；完整 gate 无 failed，允许这三行 blocked（exit 3）以及按需 --only 选中的 local:false 行 blocked。

- [ ] 2.6 固化 D1-D15 ADR，更新 roadmap/docs/future tasks

  Goal: 后续 change 只引用 ADR；D13 明确 A+E 双 owner；roadmap 的 strict host gate 归 E；future tasks 中已被 A 覆盖的标 superseded。

  Depends on: 2.1-2.5.

  Paths: docs/adr/README.md; docs/adr/*.md（15 篇）; docs/architecture.md; docs/planning/refactor-roadmap.md; docs/zh/README.md; docs/zh/CONTRIBUTING.md; docs/zh/SECURITY.md; docs/zh/animation-analysis.md (若命令受影响); tests/README.md; AGENTS.md; openspec/future/alpha-2-contract-first-runtime/tasks.md; openspec/future/alpha-2d-blender/proposal.md; openspec/specs/blender/python-modules/spec.md (2.5 更新；2.6 只复核 dsh_runtime -> dsh_blender_runtime); tests/unit/js/contract/agents-doc.test.ts.

  Paths 说明：archive 输入是三个 delta（openspec/changes/alpha-2a-foundation/specs/repo-gates/spec.md、.../repo-architecture/spec.md、.../blender/python-modules/spec.md），本任务只读并校验它们已被跟踪；archive 产物（openspec/specs/repo-gates/spec.md、openspec/specs/repo-architecture/spec.md 与 openspec/changes/archive/**）由下方 lead-only archive 段产生，不在本任务编辑范围；2.6 不修改任何 delta。

  Steps:

  1. 建 docs/adr/README.md 索引；按 design.md A8 的 15 个 slug 写 ADR，每篇 Status/Context/Decision/Consequences/Alternatives/Implementation；在 docs/architecture.md 的 ADR 小节链接 docs/adr/README.md，使索引本身不是 orphan；D1 写 A-E 全 owner；D13 写 alpha-2a-foundation（addon 2.1.1 identity/fixture）与 alpha-2e-host-release（plugin alpha.2/strict >=2.1.1 gate）两个完整 change 名，其他按 owner map。
  2. docs/architecture.md 更新四单元、shared、build 图、gate、blender 布局；第 9 节被 D1-D15 取代的选择标 Superseded by ADR-xxxx，纯现状留正文；第 11 节只留指向 archive 的短说明；确认 docs/architecture/ 不存在。
  3. roadmap：scope/exit 的改写已在本 planning diff 完成，本任务只核对并修残留：删除 :28 的 strict gate/2.1.0 rejection 归属从句（本 planning diff 已删），alpha-2d exit 只留 2.1.1 settings/manifest；alpha-2e scope 含“plugin alpha.2 + strict >=2.1.1 host gate”；2.1.0 rejection 的归属由 :31 与 proposal:34 表达，不要求写进 :29 scope；核对 :31 已为 “E completes the strict >=2.1.1 host gate”，不再按旧句修改；openspec/future/alpha-2d-blender/proposal.md:34/:56 把 strict >=2.1.1 host gate / 2.1.0 rejection 归 E（ADR-0013），D 只留 settings/manifest/2.1.1；:13 只保留现状描述，不写成 D 的交付。
  4. docs/zh 四个文件校对：路径已由 2.5 更新，本任务只改 README 命令表、CONTRIBUTING 的 gate/build 命令、SECURITY 的 2.1.1 身份、animation-analysis 中受 gate 影响的命令；与英文版同义，不再重复路径替换。
  5. tests/README.md 与 AGENTS.md 最终校对：gate 首位、四层、expected-fail、coverage base、blender/ 布局；复核 openspec/specs/blender/python-modules/spec.md:10/:25 已由 2.5 改为 dsh_blender_runtime（该文件不在 old-paths allowlist；历史文本为 docs/planning/**、docs/adr/**、openspec/changes/**、openspec/future/**，归档后的 repo-gates/repo-architecture 主 spec 由各自窄 allowlist 放行，python-modules 不在此列）；运行全仓 2.1.0 扫描，确认除 CHANGELOG/MIGRATIONS/blender/python/dsh_blender_runtime 下 9 个模块文件的模块版本（assembly/clearance.py、core/evalharness.py、core/perf.py、core/pipeline.py、core/planner.py、core/presets.py、core/txn.py、render/calib.py、render/montage.py）/config/py-versions 模块版本/2.1.0 fixture/历史 tag/docs/planning/**/docs/adr/**/openspec/changes/**/openspec/future/** 外无残留。把 agents-doc.test.ts 的 docs/adr 规则从“必须不存在”改为“README + 15 个 ADR 存在”，并同步架构指南章节；AGENTS.md 必须 ≤120 行；本任务的编辑净增 0 行，若新增内容必须删除等量旧行，避免卡在零余量；当前 AGENTS.md 恰 120 行（agents-doc 上限也是 120），新增前先删等量旧行，不要依赖写后压缩。tests/README 四层断言已由 1.13 完成，2.6 只做最终校对。
  6. openspec/future/alpha-2-contract-first-runtime/tasks.md：0.1、0.2、…、0.12 逐个标 Superseded by alpha-2a-foundation M0（0.7 由 1.3 承接；不得只写一个区间）；1.1 只有 shared/platform 部分标 Superseded by 2.1，shared/protocol 部分保留给 B；1.2 保持已 superseded；1.3 failure 仍归 B 并加注 A 2.2 不实现 failure；1.4 标 2.1/2.3；1.5 标 2.1/2.3/2.4；1.6 标 1.13/2.6；1.7 标 2.5。
  7. 运行 openspec validate alpha-2a-foundation --strict，修到 exit 0；运行 git add -A 与 git diff --cached --check。

  Verify:

      git add -A
      npm run gate
      node -e "const fs=require('node:fs'); const want=['0001-ownership-directories','0002-contracts-source-derived-generated','0003-composition-root','0004-request-context-gate-failure','0005-jobs-single-owner','0006-python-kernel-workflow-domains','0007-addon-layers','0008-host-supervisor-client','0009-build-project-references','0010-test-layers-single-gate','0011-declarations-not-runtime','0012-migration-one-boundary','0013-version-and-compatibility','0014-language-boundary-messages','0015-blender-layout-package-name']; const heads=['## Status','## Context','## Decision','## Consequences','## Alternatives','## Implementation']; const idx=fs.readFileSync('docs/adr/README.md','utf8'); for (const w of want){const p='docs/adr/'+w+'.md'; if(!fs.existsSync(p)) process.exit(1); const t=fs.readFileSync(p,'utf8'); for(const h of heads) if(!t.includes(h)) process.exit(1); if(!idx.includes(w)) process.exit(1)} if(!/alpha-2a-foundation/.test(fs.readFileSync('docs/adr/0013-version-and-compatibility.md','utf8'))||!/alpha-2e-host-release/.test(fs.readFileSync('docs/adr/0013-version-and-compatibility.md','utf8'))) process.exit(1); console.log('adrs ok')"
      test ! -d docs/architecture
      ! git grep -q -E "(alpha-2d|\bD\b).*(2\.1\.0 reject(ed|ion)|strict.*2\.1\.1.*host gate)" -- docs/planning/refactor-roadmap.md openspec/future/alpha-2d-blender/proposal.md
      git grep -q -E "alpha-2e-host-release.*strict.*2\.1\.1.*host gate" -- docs/planning/refactor-roadmap.md
      git grep -q -E "strict .*host gate.*alpha-2e-host-release" -- openspec/future/alpha-2d-blender/proposal.md
      ! git grep -q -E "2\.1\.0 reject(ed|ion)" -- openspec/future/alpha-2d-blender/proposal.md
      node scripts/checks/old-paths.mjs --blocking
      ! git grep -n -E "\\bdsh_runtime\\b" -- openspec/specs/blender/python-modules/spec.md
      git grep -n "dsh_blender_runtime" -- openspec/specs/blender/python-modules/spec.md
      git grep -n "npm run gate" -- docs/zh/README.md docs/zh/CONTRIBUTING.md
      git grep -n "Superseded by alpha-2a-foundation" -- openspec/future/alpha-2-contract-first-runtime/tasks.md
      node -e "const t=require('fs').readFileSync('openspec/future/alpha-2-contract-first-runtime/tasks.md','utf8').split('\n'); for(let i=1;i<=12;i++){const a='- [ ] 0.'+i+' ', b='- [x] 0.'+i+' '; if(!t.some(l=>(l.startsWith(a)||l.startsWith(b))&&l.includes('Superseded by alpha-2a-foundation'))){console.error('missing 0.'+i);process.exit(1)}} console.log('0.x marked')"
      node scripts/check-doc-paths.mjs --enforce
      node scripts/test.mjs contract -- agents-doc
      openspec validate alpha-2a-foundation --strict
      git add -A
      git diff --cached --check

  Acceptance: 15 个 ADR slug 齐全且索引链接；D13 同时含 A 与 E；每篇六节齐全；docs/architecture/ 不存在；roadmap 与 alpha-2d proposal 的 strict gate 只归 E，D 只留 settings/manifest，且无 “2.1.0 rejected” 归 D；docs/zh 四处校对，README/CONTRIBUTING 的 gate 命令可执行；future 0.x/1.4/1.5/1.6/1.7 标 superseded，1.1 拆分，1.3 留 B；主 spec 的 dsh_runtime 两处已改；全仓 2.1.0 只出现在合法保留位置；old-paths --blocking 通过（只是 fixed allowlist：docs/adr、Superseded 行、历史 tag 等）；check-doc-paths --enforce 通过；agents-doc contract 测试通过；validate exit 0；git diff --cached --check 无输出；archive 及归档后检查列在 “Archive (lead-only...)” 段，在验收后执行，不属于本任务的 checkbox 验收。

  Archive (lead-only, after this task is accepted; not part of the 2.6 checkbox):

  0. 2.6 通过后由实施者勾选；若 archive 命令本身失败（change 尚未移入 archive/），先回退该勾选并在 fix log 记录失败原因，修好 delta/主 spec 后重跑并重新勾选；archive 成功后的 gate/validate 失败不要回退勾选，按 Step 10 修 delta/主 spec 后重跑；archive 会把 tasks.md 移入 openspec/changes/archive/，之后不再编辑该文件。

  1. `git add -A`：先把新 delta、docs 与归档前的工作树全部放进 index；随后 `git ls-files --error-unmatch openspec/changes/alpha-2a-foundation/specs/repo-gates/spec.md openspec/changes/alpha-2a-foundation/specs/repo-architecture/spec.md openspec/changes/alpha-2a-foundation/specs/blender/python-modules/spec.md` 必须三个都成功，否则先纳入规划提交；old-paths 用 `git ls-files`，未跟踪的 delta 不会被扫描。
  2. `openspec validate alpha-2a-foundation --strict`：归档前必须 exit 0。
  3. `openspec archive alpha-2a-foundation --yes`：不要加 `--skip-specs`。该 flag 跳过本 change 的全部 spec 更新，会让 repo-gates 与 repo-architecture 两个新 capability 不落盘，也会让 blender/python-modules 的 MODIFIED delta 失效。archive 一次应用三个 delta：新建 openspec/specs/repo-gates/spec.md 与 openspec/specs/repo-architecture/spec.md，并把 blender/python-modules 的 MODIFIED requirement 写入主 spec；2.5 已写入相同内容，因此该条是幂等 no-op。若 archive 报 MODIFIED 不一致，修 delta 与主 spec 后重试，不得用 `--skip-specs` 绕过。
  4. `git add -A`：stage archive 产物与三个主 spec。
  5. `npm run gate`：完整 gate，不是子集；归档后的 repo-gates/repo-architecture 主 spec 只由 fixed allowlist 放行，old-paths --blocking 必须绿。
  6. `git add -A`；`git diff --cached --check`：把 gate 可能重写的生成物 stage 后检查 whitespace。
  7. `node scripts/checks/old-paths.mjs --blocking`；`openspec validate --all --strict`：前者验证归档后的 spec 文本只按 allowlist 放行，后者要求全部主 spec 通过（含 Purpose 非 TBD）。
  8. `test -f openspec/specs/repo-gates/spec.md; test -f openspec/specs/repo-architecture/spec.md; test -f openspec/specs/blender/python-modules/spec.md; test ! -d openspec/changes/alpha-2a-foundation`。
  9. `! git grep -n "TBD - created by archiving" -- openspec/specs`：archive 生成的主 spec 不得留 TBD Purpose。
  10. 记录归档 commit/tag 与上述命令输出；archive 后不要回头把 2.6 的 checkbox 当成未完成；若任一检查失败，修 delta/主 spec 后重跑，不得用 skip 绕过。
