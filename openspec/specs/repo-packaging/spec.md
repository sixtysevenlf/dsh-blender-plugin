# repo-packaging Specification

## Purpose

让发布包成为一个显式、可枚举、安装后自足的运行产物：只包含运行所需的文件，客户端与生成资产可加载，版本与最低 addon 要求一致。

## Requirements

### Requirement: 发布包内容由 allowlist 决定

发布包的文件集合 MUST 完全由 `package.json#files` 的 allowlist 决定。allowlist SHALL 包含 `lib` 的 JS、生成的 `.d.ts`、source map 和 `client.js`，`blender/python`，addon zip 及 npm 会随 zip 一起带入的 `blender/addon/README.md`、`LICENSE`，`runtime/vision/worker/**/*.py`、`runtime/vision/requirements.lock`、`runtime/vision/assets/GPU-DIY.md`，`vendor/win-hidden-desktop` 的 helper exe 与 `build.json`、`skills` 和声明的根文件；MUST NOT 包含 tests、docs 源、contracts 源或 TS 实现源（`.ts`/`.tsx`）。`lib/**/*.d.ts` 是允许的生成类型声明，不视为 TS 实现源。

#### Scenario: tarball 只含 allowlist 路径

- **WHEN** 执行 `npm pack --dry-run`
- **THEN** 输出中的每个路径都匹配 allowlist（包括 addon 的 README/LICENSE），且不存在 `tests/`、`docs/`、`contracts/`、TS 实现源、`obj/`、`*.obj`、`*.pyc`、`__pycache__`、`*.tsbuildinfo`、`client.next.js` 或 `lib/surfaces/web`

#### Scenario: 运行资产缺失使包检查失败

- **WHEN** `runtime/vision/assets/GPU-DIY.md` 或 allowlist 中的另一个运行资产被删除
- **THEN** package-contract 或 install smoke 失败并指出缺失路径，而不是把安装标记为成功

### Requirement: 安装包是自足的

从 tarball 干净安装后，插件 entry SHALL 可解析并实际加载（不能只做语法检查），`exports["./client"]` SHALL 在 vm 中 materialize 安装目录的 factory 并暴露 `apply`、`inject`、`__selftest`；addon zip、vision worker、requirements lock、GPU-DIY 和 vendor helper SHALL 存在。smoke 必须从临时安装 prefix 读取 entry/client，不得读取仓库 `lib/`；vendor helper 缺失时 MUST 失败或由 gate 明确 blocked，MUST NOT 在干净检出静默跳过并成功。缺失时 MUST 返回可诊断失败，MUST NOT 依赖包内测试 fixture 或隐式网络下载。

#### Scenario: 干净安装加载 entry 与 client

- **WHEN** 在空目录安装 tarball 并加载 entry 和 `./client`
- **THEN** entry 注册成功，client 的 `apply`、`inject`、`__selftest` 可用

#### Scenario: 缺少 helper 时给出结构化诊断

- **WHEN** 安装包缺少声明过的 vision 或 vendor 资产
- **THEN** doctor/smoke 返回包含缺失路径和修复方向的失败，而不是抛出未处理的 ENOENT

#### Scenario: helper 缺失不会在干净检出被跳过

- **WHEN** tarball 或运行 smoke 的 gate 环境缺少 vendor helper
- **THEN** smoke/install gate 失败或明确 blocked 并指出缺失的 helper，不把 skip 当作成功

### Requirement: client export 是构建产物

`exports["./client"]` MUST 指向由 `src/surfaces/web` 构建出的单文件 CJS bundle；构建 MUST 在 build/prepack 中执行。bundle MUST NOT 依赖 Node builtins，MUST NOT 在 import 时发请求或读文件，MUST 保留 `window.__ModuleLoader__.load({ id, factory })` 包装并只通过 factory 注入的 `require` 获取 React。

#### Scenario: 源改变但未重建时 gate 失败

- **WHEN** `src/surfaces/web` 改变而 `lib/client.js` 未重新构建
- **THEN** `build-check` gate 行失败并指出 `lib/client.js` 需要重建

#### Scenario: bundle 在 web harness 中加载

- **WHEN** 在 mock `window.__ModuleLoader__` 和 mock React 的 vm 中加载 `lib/client.js`
- **THEN** bundle 注册一次 factory、返回 `apply`/`inject`/`__selftest`，且不出现 ESM 或 Node builtin 引用

### Requirement: 发布版本与兼容下限一致

发布包 MUST 声明插件 `3.1.0-alpha.2`，并与活跃版本来源一致：`package.json`、`package-lock.json` 根版本、`src/constants.ts`、生成的 gateway schema、addon manifest、protocol 契约、release workflow 默认值、workflow-coverage、`tests/BEHAVIOR_MATRIX.json`、路由矩阵，以及活跃 README/docs/skills/GUI e2e 版本断言（清单见 D15.2）。活跃文档中的 addon 引用（含不紧邻写法）MUST 为 `2.1.1`（`2.1.0` 漂移失败）；历史 CHANGELOG/MIGRATIONS 可显式排除并记录理由。release workflow 默认 version MUST 从 `package.json` 推导或同步，MUST NOT 硬编码 `3.1.0-alpha.1`；生成协议 MUST 声明 addon `2.1.1`、protocol `13` 和最低 `2.1.1`。

#### Scenario: 版本漂移使 release consistency 失败

- **WHEN** 任一活跃版本来源（包括锁文件、活跃文档、skills 和 GUI e2e 版本断言）仍写 `3.1.0-alpha.1`，或活跃文档中的 addon 仍写 `2.1.0`
- **THEN** release-consistency gate 失败并列出来源文件；历史 CHANGELOG/MIGRATIONS 段落的旧版本字样不误报

#### Scenario: 活跃文档与锁文件的版本漂移被检查

- **WHEN** release-consistency 读取活跃来源清单
- **THEN** 清单覆盖 `package.json`、`package-lock.json` 根版本、`src/constants.ts`、生成 gateway schema、addon manifest、protocol 契约、release workflow 默认值、workflow-coverage、`tests/BEHAVIOR_MATRIX.json`、路由矩阵、所有列出的活跃 README/docs/skills/GUI e2e 断言；每个来源的 synthetic 漂移都失败并命名该来源，历史 `CHANGELOG.md`/`MIGRATIONS.md` 段落仍不误报

#### Scenario: 非紧邻写法的 addon 版本漂移被检查

- **WHEN** 活跃文档中的 addon 版本引用（包括 `addon version is 2.1.1`、`**v2.1.1 / protocol 13**`、`v2.1.1+` 等不紧邻 `addon` 的写法）被单独改为 `2.1.0`，而其他活跃位置仍为 `2.1.1`
- **THEN** release-consistency gate 失败并列出该源文件；Blender/DSH 等其他组件版本和历史 CHANGELOG/MIGRATIONS 段落不误报

#### Scenario: 其他组件版本不被误报为 addon 版本

- **WHEN** 活跃文档的一行同时含 `addon` 与其他组件版本（如 `Blender 4.2.23 / protocol 13`、`Blender version 4.2.23 / protocol 13`、`plugin 3.1.0-alpha.2 / protocol 13`、`Electron 35.0.0 / protocol 13`、`Vite 6.0.0 / protocol 13`、`DSH 2.1.0` 或未知组件 `Foo 1.2.3 / protocol 13`）
- **THEN** release-consistency 不把这些其他组件版本报成 addon 漂移；真实 addon `2.1.0` 漂移仍失败并列出源文件

#### Scenario: workflow 默认版本漂移被检查

- **WHEN** release workflow 的 version 默认值仍是 `3.1.0-alpha.1` 或与 `package.json` 不一致
- **THEN** release-consistency gate 失败并指出 workflow 文件；workflow 从 package 推导或同步到当前版本

#### Scenario: 生成的 protocol 契约声明最低 addon 版本

- **WHEN** 检查生成的 protocol 契约和 tarball 的插件版本
- **THEN** addon 最低版本为 `2.1.1`，protocol 为 `13`，插件版本为 `3.1.0-alpha.2`

### Requirement: addon 版本归属由显式归属上下文决定

release-consistency MUST 仅在版本被 addon 制品锚点（`addon`、`DSH Blender Bridge`、`dsh_blender_bridge.zip` 或 `Blender 扩展包`）通过有限连接词/标点窗口直接限定时，才把该版本归类为 addon 版本。窗口内出现其他组件名、未知内容词或其他版本时 MUST NOT 归类为 addon；归属不明的版本 MUST NOT 报 `active-addon-version`。协议相邻版本 MUST 使用该归属判定，MUST NOT 依赖有限组件名黑名单。当前 35 处活跃 addon 引用（含 8 行非紧邻写法）MUST 全部可归属并逐行检出 `2.1.0` 漂移。

#### Scenario: addon 归属锚点后的版本漂移被检出

- **WHEN** 活跃文档的 35 处 `2.1.1` 引用（含 `addon version is 2.1.1`、`**v2.1.1 / protocol 13**`、`v2.1.1+` 等 8 行非紧邻写法，以及 `DSH Blender Bridge`、`dsh_blender_bridge.zip`、`Blender 扩展包` 锚点后的版本）逐行改为 `2.1.0`
- **THEN** release-consistency 对每一行失败并列出源文件；其他组件版本和历史 CHANGELOG/MIGRATIONS 段落不误报

#### Scenario: 句末标点不阻止锚点后的版本检出

- **WHEN** 活跃文档以 `addon v2.1.0.` 或 `addon version is 2.1.0.` 的句末句号写法写出与 manifest 不一致的 addon 版本，而 manifest 仍为 `2.1.1`
- **THEN** release-consistency 失败并列出源文件与 `2.1.0`，句末标点不使版本漏检；`addon v2.1.1.` 不误报，其他组件版本仍不归类为 addon

#### Scenario: 归属窗口含其他组件或其他版本时不归类

- **WHEN** 一行同时含 `addon` 与 `addon supports Blender 4.2.23 / protocol 13`、`addon supports Blender version 4.2.23 / protocol 13`、`addon supports Electron 35.0.0 / protocol 13`、`addon supports Vite 6.0.0 / protocol 13`、`addon supports Foo 1.2.3 / protocol 13`，或混合行 `addon version is 2.1.1 and Blender 4.2.23 / protocol 13`、`addon is compatible with DSH 2.1.0; plugin 3.1.0-alpha.2 / protocol 13`
- **THEN** 这些其他组件/未知组件版本不产生 `active-addon-version` 错误；混合行中真实 addon `2.1.1` 仍被识别，将 `2.1.1` 改为 `2.1.0` 仍失败并列出源文件
