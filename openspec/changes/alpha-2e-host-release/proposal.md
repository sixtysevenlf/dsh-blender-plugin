# Proposal

> 状态：已激活（2026-12-09，D 归档后从 `openspec/future/` 移入；2026-12-14 因实现验证发现 3 个 CRITICAL、5 个 WARNING、3 个 SUGGESTION 和 2 个 CI 失败，重开修复轮 R1；2026-12-14 再次复核发现 3 个 CRITICAL、8 个 WARNING、8 个 SUGGESTION，重开修复轮 R2；2026-12-14 第三次复核发现 3 个 WARNING、2 个 SUGGESTION，重开修复轮 R3，仅重开既有受影响任务、不新增 task；2026-12-14 第四次复核发现 1 个 WARNING、1 个 SUGGESTION，重开修复轮 R4，仅重开既有任务 8.9、8.13，不新增 task；2026-12-15 第五次复核发现 1 个 WARNING、1 个 SUGGESTION，重开修复轮 R5，仅重开既有任务 8.9、8.13，不新增 task；2026-12-15 第六次复核确认 R5 黑名单仍有同类假阳性，重开修复轮 R6，改用显式归属模型，仅重开既有任务 8.9、8.13，不新增 task；2026-12-15 第七次复核确认 R6 误报已修复，但句末句号导致已锚定版本漏检且 design 正则有笔误，重开修复轮 R7，仅重开既有任务 8.9，不新增 task）。本文件按当前代码事实重写，替代 2026-11-15 的 parked 版本。

## Why

D 已经把 Gateway、Blender 侧和生成 contract 层收口，但 host 仍是 alpha.1 的形态：工具边界用 `ANY_SCHEMA` + `renderOne`，`vTool` 把输入/输出类型擦成 `Record<string, unknown>`；6 个工具、TUI 和 DNN 各自直接调用 3 套 HTTP primitive，`ensureBackend` 在 11 个工具和 2 个 lifecycle 位置重复出现；`src/client/index.js` 仍是 3578 行手写 JS，`src/host/dnn-*` 仍有 2155 行；`package.json#files` 仍把 `tests`、`docs` 打进 tarball，install smoke 依赖包内测试 fixture 且不在 gate；C 阶段的 `/job` 别名、surface 回显、schema-v1 importer 和 `.legacy-*` marker 仍在；`tests/expected-fail.json` 还有 22 条，全部属于 E。E 是 roadmap 的最后一个边界，也是唯一把 alpha.2 交付出去、并让“Host 侧一个 HTTP client、输出被校验、包内只含运行文件、干净安装可加载”这四条退出条件同时成立的机会。

## Dependencies

Depends on `alpha-2d-blender` (archived 2026-12-09); A/B/C are archived and their gates are green. E is the only active change and MUST NOT run in parallel with another change because `contracts/` and generated files are shared.

## What Changes

- **Host 进程与 HTTP 边界收口**：新增 `src/supervisor.ts`，独占 Gateway 进程的 spawn、健康检查、端口归属（`GATEWAY_IN_USE`）、watchdog、重启和退出清理，吸收 13 个 `ensureBackend` 调用点；新增 `src/gateway-client/`，独占 Host 侧 Gateway HTTP（request、NDJSON、二进制 frame/view、lease headers、Result/Failure 解码、timeout/abort）。DNN 外部模型下载不是 Gateway 调用，不走 gateway-client；健康探针由 supervisor 通过 `gateway-client.health` 使用同一客户端。web UI 的浏览器 `fetchJSON` 保留为显式例外，不进入 Host client。
- **工具边界类型化**：从 `contracts/source/tools.json` 生成参数/动作/输出声明到 `shared/protocol/tool-surface.generated.ts`；6 个工具拆为 `schema.ts` / `execute.ts` / `present.ts`，显式声明 S/O，输出 schema 为成功 `{text, image?, images?}`（仅 `blender_op` 可带 `PlanReceipt` envelope）与 `{text, envelope: ToolFailureEnvelope}` 的联合；`toolError` 只接受注册过的 failure code 并经 `failure()` 构造。每个工具的 action 枚举来自该工具的 `actions`；只有 `blender_op.op` 使用 catalog 的 239 条（221 Python + 18 host-only），不使用 `ops.json` 的 353 条原始集合，也不新增 `contracts/derived/commands.json`。
- **/job 动作规范化**：host 只发 `start` / `cancel`；删除 `surface` 输入、`JobSurface.inputOp` 回显和 C 的 `submit`/`kill` 归一化别名。`blender_run` 模型的 `submit` 动作保持不变。
- **Web/TUI/DNN 收口**：把 `src/client/index.js` 迁到 `src/surfaces/web/*.ts`，共享文本/状态选择下沉到 `src/surfaces/core/`；保留 `src/tui/` 和 `src/ui/cards.ts` 的现有位置，只让它们依赖 core；新增 `esbuild` devDependency，用可保留 `window.__ModuleLoader__.load({factory})` 包装的单文件 CJS 构建替换手写拷贝。DNN 的 state/probe/download/card 移到 `src/features/dnn/`，删除 `src/host/dnn-*`；client 仍通过 loader 注入的模块加载。web 的 `fetchJSON` 保留为浏览器 transport，只服务 UI 状态，不进入 gateway-client 或 Host 边界。
- **发布包显式 allowlist**：`package.json#files` 只列 `lib`（`.js` / 生成的 `.d.ts` / `.js.map` / `client.js`）、`blender/python`、`blender/addon/dsh_blender_bridge.zip`、`runtime/vision/worker/**/*.py`、`runtime/vision/requirements.lock`、`runtime/vision/assets/GPU-DIY.md`、`vendor/win-hidden-desktop` 的 helper exe 和 `build.json`、`skills`，以及根 `README` / `LICENSE` / `CHANGELOG` / `MIGRATIONS` / `cordis.patch.yml` / 配置示例；显式排除 `client.next.js`、`lib/surfaces/web`、`*.obj`、`*.pyc`、`__pycache__` 和 `*.tsbuildinfo`。排除 tests、docs 源、contracts 源和 TS 实现源（`.ts`/`.tsx`）。install smoke 保留 dev helper（`tests/helpers/fake-ws-addon.mjs`，不进包），加载 entry、在 vm 加载 client、检查生成资产，并成为 `smoke-install` gate 行。
- **C 收尾**：删除 schema-v1 queue restore、legacy ledger import、`.legacy-queue-v1` / `.legacy-import-v1` marker 及对应测试；保留 `DSH_QUEUE_STATE`、`legacyWorkDirs()` 和“每个 workDir 的 queue.json 只复制一次”的兼容语义。
- **发布与门禁**：插件升到 `3.1.0-alpha.2`；`contracts/source/protocol.json` 增加 `addon.minimumVersion: "2.1.1"`，handshake 和 launch 共用生成的比较逻辑，protocol 13 的 2.1.0 addon 明确拒绝并给出升级动作；CHANGELOG / MIGRATIONS / README / AGENTS / llms / architecture 的版本与最终目录同步；计数/版本改为生成片段，不新建 `docs/reference` 树；清理 `tests/expected-fail.json` 的 22 条并删除豁免机制。
- **BREAKING（内部/发布面）**：插件内部 host 模块、工具 schema、web 构建产物路径改变；发布 tarball 不再包含 tests/docs；protocol 13 但版本 2.1.0 的 addon 不再被接受。6 tools / 36 families / 239 ops / 25 registered commands（26 wire）/ 29 HTTP contract paths / protocol 13 / addon 2.1.1 均不变。

## 修复轮 R1（2026-12-14）

对已实现树的独立验证发现 3 个 CRITICAL、5 个 WARNING、3 个 SUGGESTION，以及 PR CI 的 coverage 与 Blender rows 两个失败。R1 不改变 E 的能力边界，只重开受影响任务并同步 design/spec/proposal；完整证据与建议见 `local-workspace/reports/alpha-2e-host-release-verification.md`。

R1 必须同时满足：

- 关闭 C1（`blender_op` 的 help/loop/opt/preset 成功输出不满足 output schema）、C2（Node expected-fail 仍可压制 violation）、C3（Python 第二套 behavior 豁免）。
- 关闭 W1（坏 NDJSON throw）、W2（release workflow 直跑 smoke）、W3（supervisor lifecycle 与 alpha.1 的差异）、W4（transport Failure 被改写成通用 backend_error）、W5（supervisor/gateway-client 的 design 边表偏差）。
- 关闭 S1（`/view` 多注入 holder）、S2（addon README/LICENSE 未在 allowlist）、S3（job-surface 注释仍描述 legacy alias）。
- 修复 CI-1：Web 源级测试与 coverage；不降低阈值、不永久排除 `src/surfaces/web`、不以 Playwright 替代当前 coverage gate。Playwright 是后续浏览器 E2E 层。
- 修复 CI-2：`linux-preview` 删除 stale `getLastBackendFailure` 诊断，加有界 shutdown；不得用强杀或吞异常掩盖 shutdown 回归。

R1 的非目标与约束：

- 不新增 capability、tool、op、family、route 或 wire command；6/36/239/25/26/29/13 计数不变；protocol 13 与 addon 2.1.1 不变。
- 不新增 runtime dependency；不手改 generated 文件；不新增 expected-fail/第二套 owner；不降低 coverage 阈值；不新增 per-file ESLint waiver。
- R1 保持 behavior-preserving：supervisor 恢复 alpha.1 可观察的 lifecycle 语义（`autoStart=false` watchdog、spawn 后 health 重试、restart budget 耗尽清理）；W5 修实现以符合 D1/D5，不修改边表迁就实现。
- 验证 PR #133 保持原始 E 提交的证据；R1 修复在单独分支/PR，最终结果不得混写为 E 基线。

## 修复轮 R2（2026-12-14）

再次独立复核（基准 HEAD `a0f9054f`，报告 `local-workspace/reports/alpha-2e-host-release-verification-r2.md`）发现 3 个 CRITICAL、8 个 WARNING、8 个 SUGGESTION；CI 绿色并未覆盖这些路径。R2 不改变 E 的能力边界，只关闭这些缺口、重开受影响任务并同步修订 design/specs/proposal/tasks。

R2 必须同时满足：

- 关闭 C1（`GATEWAY_IN_USE` 未注册，端口冲突时工具抛未注册 code）、C2（`stop()` 与 in-flight `ensureReady`/watchdog 竞态，disposer 不等待 stop，reload 顺序）、C3（E2E 失败/缺资产路径 `process.exit(0)` 使 linux-preview 假绿）。
- 关闭 W1（`endpoint()` 无生产消费者，调用点仍传 port / 使用 `clientFor(port)`）、W2（空 addon version 返回 `invalid_field` 而非 `unsupported_addon_version`）、W3（clean-install smoke 未真正加载 entry/client factory）、W4（vendor helper 在干净检出被 skip 成功）、W5（task 4.2 的诊断测试不存在）、W6（`session doctor` 对空/坏/非 2xx 退化为 text success）、W7（release workflow 默认版本仍是 alpha.1，release-consistency 不扫活跃来源）、W8（E2E happy path 的 stop 无界）。
- 关闭 S1（`test-layers` ledger 形状/缺失校验不严格）、S2（restart budget 记账偏离 alpha.1）、S3（任务 Scope/Evidence 记录不一致）、S4（design D1 的 `requestNdjson` 返回类型不一致）、S5（E2E finally 残留检查不进 summary/exitCode）、S6（`job-surface-next.test.ts` 注释仍声称 legacy alias）、S7（stop-wait 测试脆弱、`backend-owner-reload` 未迁到 `createSupervisor`）、S8（`requestNdjson` 无生产 consumer/坏行不 cancel、`retrySpawnDuringWait` 缺 already-running probe guard）。
- S3/S4 的文档/记录同步可以在本轮 OpenSpec 修订中直接完成；其余修复必须有修复前会失败的测试或 gate 自检，并在完成后更新对应任务 Evidence。

R2 的非目标与约束：

- 不新增 capability、tool、op、family、route 或 wire command；6/36/239/25/26/29/13 计数不变；protocol 13 与 addon 2.1.1 不变。
- 不新增 runtime dependency；不手改 generated 文件；不新增 expected-fail/第二套 owner；不降低 coverage 阈值；不新增 per-file ESLint waiver 或未登记依赖边。
- 不改变正常路径行为；唯一保留的收紧是 D1 已记录的“端口监听但 `/health` 非 JSON/不可识别时拒绝并返回 `GATEWAY_IN_USE`”。W1 的修复通过 composition-root binding 让 `endpoint()` 成为生产地址来源，不通过新增边迁就实现；若无法在现有 D5 边表内完成，停下来提交 design review。
- 不修改 #133 的原始 run/branch；R2 修复仍在修复分支/PR 上进行，最终结果另记为 R2。

## 修复轮 R3（2026-12-14）

第三次复核（基准 HEAD `4d4117d3`，报告 `local-workspace/reports/alpha-2e-host-release-verification-r3.md`）确认 R2 修复大体到位，同时发现 3 个 WARNING 与 2 个 SUGGESTION。R3 不新增 task、不改变 E 的能力边界，只重开受影响的既有任务并同步修订 proposal/design/specs/tasks；本修订直接修正文档路径 S2。

R3 必须同时满足：

- 关闭 R3-W1（重叠 reload/dispose 竞态）：旧 supervisor 的 `stop()` 未 settle 时创建新 binding，新 binding 又先 `stop()`，旧 stop 完成后 `gatewayBindingFor(port)` 返回 `undefined` 并在 registry 留下已停止 supervisor；必须保证后续 reload/`plugin.apply` 得到可用 binding/supervisor，且不并行 spawn。
- 关闭 R3-W2（release-consistency 活跃版本漏扫）：补齐 package-lock 根版本、全部活跃安装/版本文档、skills、GUI e2e 版本断言等来源，并对活跃文档中的 addon 版本漂移失败；历史 CHANGELOG/MIGRATIONS 段落继续显式排除且不误报。
- 关闭 R3-W3（install-smoke 诊断测试形式）：`tests/integration/js/install-smoke-diagnosis.test.ts` 必须使用 fixture tarball 删除 GPU-DIY/client/zip 等资产并断言结构化失败、缺失路径和修复方向、无未处理 ENOENT；只对内存文件数组调用纯函数不算满足。
- 关闭 R3-S1（初始 autoStart 成功 budget 残留）：初始 `autoStart` 的 `ensureReady` 成功时恢复 alpha.1 的 `noteGatewayRestartSuccess()` 行为，清空已有 restart budget；普通工具 ensure 成功仍不得重置 budget。
- R3-S2（design D14.8 及 proposal/tasks Impact 中行为矩阵路径写成 `tests/fixtures/BEHAVIOR_MATRIX.json`）由本轮 OpenSpec 修订直接改为实际路径 `tests/BEHAVIOR_MATRIX.json`；不得据此改动代码或新增错误路径文件。

R3 的非目标与约束：

- 不新增 task，不新增 capability/tool/op/family/route/wire command；6/36/239/25/26/29/13 计数、protocol 13、addon 2.1.1 不变。
- 不新增 runtime dependency；不手改 generated 文件；不新增 expected-fail/owner 豁免；不降低 coverage 阈值；不新增 ESLint 依赖边或 per-file waiver；不新增 production-only hook。
- 只重开既有任务 4.2、8.2、8.4、8.7、8.9、8.11、8.13；其余任务保持关闭。
- 不修改 #133 的原始 run/branch；R3 修复仍在修复分支/PR #134 上进行，结果单独记录，不自动归档。

## 修复轮 R4（2026-12-14）

第四次复核（基准 HEAD `983a690a`，报告 `local-workspace/reports/alpha-2e-host-release-verification-r4.md`）发现 1 个 WARNING 与 1 个 SUGGESTION：W2 的活跃文档 addon 版本扫描仍只识别紧邻 `addon` 的写法，8 行实际引用单独改为 `2.1.0` 时 release-consistency 仍通过；任务记录残留 `R3 (open)` 标签且 8.13 Evidence 未记录最新 HEAD 的 CI run。R4 不新增 task、不改变 E 的能力边界或正常路径行为，只重开既有任务 8.9、8.13（8.13 作为 R4 最终验收）并同步修订 proposal/design/specs/tasks。

R4 必须同时满足：

- 关闭 W2 残留：扩展 `scripts/checks/release-consistency.mjs`，识别活跃文档中不紧邻 `addon` 的 addon 版本写法（包括 `addon version is 2.1.1`、`**v2.1.1 / protocol 13**`、`v2.1.1+` 等实际引用）；把 `local-workspace/reports/alpha-2e-host-release-verification-r4.md` 列出的 8 行逐一改为 `2.1.0` 时必须失败并列出源文件；历史 `CHANGELOG.md`/`MIGRATIONS.md`、Blender/DSH 等其他组件版本不得误报。补逐行 synthetic test，先在修复前复现失败。
- S1 的记录同步由本轮 OpenSpec 修订直接处理：7 处 `R3 (open)` 标签改为 `R3 (closed)`，8.13 标题改为最终验收并补记最新 run `49319788884`；Pi 完成后更新 8.9/8.13 的 R4 Evidence 并重新勾选。

R4 的非目标与约束：

- 不新增 capability、task、tool、op、family、route 或 wire command；任务总数仍为 52，6/36/239/25/26/29/13 计数、protocol 13、addon 2.1.1 不变。
- 不新增运行时或测试依赖，不手改 generated 文件，不新增 expected-fail/owner 豁免、coverage 例外或 ESLint 边/waiver。
- 只改 `scripts/checks/release-consistency.mjs`、`tests/integration/js/contract/release-consistency.test.ts` 及 tasks 记录；不改变运行时行为、工具输出、协议或打包内容；只重开既有任务 8.9、8.13，其余任务保持关闭。
- 不修改 #133 的原始 run/branch；R4 修复仍在 `fix/alpha-2e-r1` / PR #134 上进行，结果单独记录，不自动归档。

## 修复轮 R5（2026-12-15）

第五次复核（基准 HEAD `cac44e90`，报告 `local-workspace/reports/alpha-2e-host-release-verification-r5.md`）确认 R4 的 8 行漏扫与原 S1 记录同步已修复，同时发现 1 个 WARNING 与 1 个 SUGGESTION：`scripts/checks/release-consistency.mjs` 的 `PROTOCOL_VERSION_PATTERN` 在含 `addon` 的行上会把任意“版本 + protocol”误报为 addon 版本（如 `addon supports Blender 4.2.23 / protocol 13` 报 actual 4.2.23、`plugin 3.1.0-alpha.2 / protocol 13` 报 actual 3.1.0-alpha.2）；tasks.md 中 8.9/8.13 已勾选但仍保留 `R4 (open)` 行，8.13 R4 Evidence 未记录当前 HEAD `cac44e90` 的 run `49327885642`。R5 不新增 task、不改变 E 的能力边界或运行时行为，只重开既有任务 8.9、8.13（8.13 作为 R5 最终验收）并同步修订 proposal/design/specs/tasks。

R5 必须同时满足：

- 关闭 W1 假阳性：收紧 `scripts/checks/release-consistency.mjs` 的协议相邻版本检测，不得把 Blender/DSH/plugin/Node 等其他组件版本（含 `... / protocol 13` 或 `... protocol 13` 写法）误报为 addon 版本；保留现有 8 行非紧邻 addon 写法与 35 行活跃引用漂移检测；补覆盖上述合成输入的误报测试，先复现修复前失败。
- 关闭 S1 记录同步：本轮 OpenSpec 修订把 `R4 (open)` 行改为 `R4 (closed)`，8.13 标题更新为 R2/R3/R4/R5 最终验收并补记最新 run `49327885642`；Pi 完成后更新 8.9/8.13 的 R5 Evidence 并重新勾选。

R5 的非目标与约束：

- 不新增 capability、task、tool、op、family、route 或 wire command；任务总数仍为 52，6/36/239/25/26/29/13 计数、protocol 13、addon 2.1.1 不变。
- 不新增运行时或测试依赖，不手改 generated 文件，不新增 expected-fail/owner 豁免、coverage 例外或 ESLint 边/waiver。
- 只改 `scripts/checks/release-consistency.mjs`、`tests/integration/js/contract/release-consistency.test.ts` 及 tasks 记录；不改变运行时行为、工具输出、协议或打包内容；只重开既有任务 8.9、8.13，其余任务保持关闭。
- 不修改 #133 的原始 run/branch；R5 修复仍在 `fix/alpha-2e-r1` / PR #134 上进行，结果单独记录，不自动归档。

## 修复轮 R6（2026-12-15）

第六次复核（基准 HEAD `97dd8733`，报告 `local-workspace/reports/alpha-2e-host-release-verification-r6.md`）确认 R5 报告列出的示例已修复，但 R5 的组件名黑名单只检查版本前一个 token，仍把 `Blender version 4.2.23 / protocol 13`、`Electron 35.0.0 / protocol 13`、`Vite 6.0.0 / protocol 13` 等同类输入误报为 addon 版本；`repo-packaging` 的“其他组件版本不被误报”要求仍未真正满足。R6 决定更换判定模型：从“行内含 addon 即把协议相邻版本都当 addon、再用组件名黑名单排除”改为“显式 addon 归属锚点 + 有限连接窗口（allowlist），默认不归类”。R6 不新增 task、不改变 E 的能力边界或运行时行为，只重开既有任务 8.9、8.13（8.13 作为 R6 最终验收）并同步修订 proposal/design/specs/tasks。

R6 必须同时满足：

- 关闭 W1 残余：按 design D18.1 以归属锚点（`addon` 与本仓 addon 制品名 `DSH Blender Bridge`、`dsh_blender_bridge.zip`/`blender/addon/dsh_blender_bridge.zip`、`Blender 扩展包`）和有限连接窗口判定 addon 版本；版本与最近锚点之间出现其他组件名、未知内容词或其他版本时不归类为 addon；删除 R5 的组件名黑名单逻辑。`addon supports Blender 4.2.23 / protocol 13`、`addon supports Blender version 4.2.23 / protocol 13`、`addon supports Electron 35.0.0 / protocol 13`、`addon supports Vite 6.0.0 / protocol 13` 等输入 MUST NOT 产生 `active-addon-version` 错误；当前 35 处活跃 addon 引用（含 8 行非紧邻写法）逐行漂移仍全部被检出。
- 先补修复前会失败的误报与正例测试，并按 D18.2 保持 8 行与 35/35 逐行漂移覆盖；完成后由 Pi 更新 8.9/8.13 的 R6 Evidence 并重新勾选。
- `repo-packaging` 增补 addon 版本归属的 requirement/scenarios；不新增 capability、task、tool、op、family、route 或 wire command，任务总数仍为 52，6/36/239/25/26/29/13 计数、protocol 13、addon 2.1.1 不变；不新增依赖、generated 手改、waiver/expected-fail/coverage 例外；不改运行时、协议、文档正文或打包内容；只重开 8.9、8.13；不改 #133，不自动归档。

## 修复轮 R7（2026-12-15）

第七次复核（基准 HEAD `6d3186c4`，报告 `local-workspace/reports/alpha-2e-host-release-verification-r7.md`）确认 R6 的原误报 WARNING 已修复，但发现 1 个新 WARNING 与 1 个 SUGGESTION：`ADDON_VERSION_TOKEN_PATTERN` 的尾随边界拒绝句末 `.`，导致 `addon v2.1.0.`、`addon version is 2.1.0.` 漏检；design D18.1 的版本 token 正则把可选 `+` 写成必选 `+`。R7 只重开既有任务 8.9，不重开 8.13（R6 的最终验收与 full gate/CI 证据仍有效），不新增 task，不改变 E 的能力边界或运行时行为。

R7 必须同时满足：

- 按 design D19.1 调整 `scripts/checks/release-consistency.mjs` 的版本 token 尾部边界，使 `addon v2.1.0.`、`addon version is 2.1.0.` 被检出并列出源文件；`addon v2.1.1.` 不误报；不截断匹配更长版本（如 `2.1.1.2`）；保持现有 10 条反例、6 条正例、8 行真实引用与 35/35 sweep。
- 按 D19.2 只运行目标测试、`VERSION=3.1.0-alpha.2 node scripts/checks/release-consistency.mjs`、一次 35 行 sweep 和 `openspec validate alpha-2e-host-release --strict`；不要求 full gate、smoke-install、coverage gate、linux-preview 或等待/重跑 CI，除非目标检查失败并证明需要更大范围验证。
- D18.1 的正则笔误由本轮 OpenSpec 修订直接改为 `\+?`（可选 `+`），并新增句末标点 scenario（requirements 仍 20、scenarios 增至 83）；任务总数仍为 52，只重开 8.9。
- 不新增 capability/task/tool/op/family/route/wire command，不新增依赖、waiver、expected-fail、coverage 例外；不改运行时、协议、文档正文或打包内容；不改 #133，不自动归档。

## Capabilities

### New Capabilities

- `repo-packaging`：发布包的内容边界、自足安装、client 构建产物与版本一致性。

### Modified Capabilities

- `repo-architecture`：host 的 Gateway 生命周期与 HTTP 访问各自只有一个所有者。
- `repo-gates`：package/allowlist 与 clean-install smoke 成为 gate 行，expected-fail 归零并移除豁免。
- `blender/tool-surface`：工具参数/输出显式 schema，失败统一走注册 envelope。
- `blender/gateway`：protocol 13 的 addon 最低版本收紧到 2.1.1。

Web/TUI/DNN 的移动是行为保持的实现重构，`blender/agent-presence-ui` 与 `blender/plugin-home` 的现有要求已覆盖其可观察行为，因此不写 delta；`blender/availability` 已经要求单一 Failure 构造器，E 实现它但不改要求。

## Impact

- **代码**：`src/supervisor.ts`、`src/gateway-client/**`、`src/tools/**`、`src/contracts/tool.ts`、`src/host/**`、`src/headless/**`、`src/tui/**`、`src/client/**`、`src/surfaces/**`、`src/features/dnn/**`、`src/plugin-lifecycle.ts`、`src/constants.ts`、`runtime/http/**`、`runtime/services/jobs/**`、`runtime/transport/addon-handshake.ts`、`runtime/launch/resolve.ts`、`scripts/**`、`contracts/source/**`、`shared/protocol/**`、`package.json`。
- **测试**：`tests/{unit,integration,contract}/**`、`tests/expected-fail.json`、`tests/README.md`、`tests/BEHAVIOR_MATRIX.json`、`tests/fixtures/route-matrix.rows.json`。
- **文档**：`README.md`、`docs/zh/README.md`、`docs/architecture.md`、`AGENTS.md`、`llms.txt`、`CHANGELOG.md`、`MIGRATIONS.md`、`docs/planning/refactor-roadmap.md`、`openspec/future/README.md`。
- **依赖**：新增一个 devDependency（`esbuild`）；无新增运行时依赖。
- **不做**：不新增 4.0 能力、不改变 Gateway 协议语义、不新增 op/family/route/wire command、不重写 docs 正文、不把 `runtime/vision` 搬进 `lib`。
