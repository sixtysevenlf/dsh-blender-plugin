# Spec Delta

## ADDED Requirements

### Requirement: Python 运行时治理测试固定公开地址域、唯一内部 modeling 包与四层导入契约

`tests/integration/python/test_runtime_layout.py` MUST 保留 7 个公开地址域、`generated`、公开 `DOMAINS` 与 43 个模块，只额外允许唯一内部 `modeling` 包并校验生成的 `INTERNAL_DOMAINS` 为 `['modeling']`，拒绝任意其它文件夹。`tests/integration/js/contract/boundary-governance.test.ts` MUST 将 runtime import-linter 分层固定为原 5 应用域 → `modeling` → `workflow` → `kernel`，其余 3 契约与限制不变。本任务 MUST 先提交预期失败，待原 4.3 精确 Verify 通过后复验。

#### Scenario: 只允许唯一内部 modeling 包
- **WHEN** 生成的 Python 注册表登记 7 个公开地址域（`kernel`、`workflow`、`geometry`、`assembly`、`render`、`export`、`animation`）与唯一内部 `modeling` 包，`INTERNAL_DOMAINS` 为 `['modeling']`，且运行时包目录仅含 7 个公开域、`generated` 与 `modeling`
- **THEN** 布局测试通过，公开 `DOMAINS` 仍为 7 个、公开 `MODULES` 仍为 43 个
- **WHEN** 运行时包目录出现任何其它文件夹，或内部域被加入公开可寻址域
- **THEN** 布局测试失败并指出非法目录或公开域变化

#### Scenario: 四层导入契约与其余限制不变
- **WHEN** `pyproject.toml` 的 runtime layers 精确为 `["animation | assembly | export | geometry | render", "modeling", "workflow", "kernel"]`
- **THEN** 边界治理测试与 `npm run check:python-imports` 通过，其余 3 个契约及 assets／panels／`exhaustive`／`exhaustive_ignores` 断言保持
- **WHEN** 分层顺序、公开域集合或其它契约被放宽或改动
- **THEN** 边界治理测试失败

#### Scenario: 预期失败先于原 4.3 复验
- **WHEN** 提交 1.1 的测试改动且原 4.3 尚未通过
- **THEN** 两个测试因缺少唯一内部 modeling 包、`INTERNAL_DOMAINS` 与四层声明而失败，不得被当作通过
- **WHEN** 原 4.3 的精确 Verify 通过后重新运行
- **THEN** 两个测试与 `npm run check:python-imports` 退出 0

### Requirement: 只读投影、传输与面板只经受控稳定选择器逐级启用

`src/modeling/rollout.ts` MUST 保留既有 `modelingSelectors` 与 `operatorSelectors` 键、行为及矩阵行定义，并增加只读投影、传输、面板三个稳定惰性选择器；三者 MUST 在 `4.1＋4.2＋3.6＋3.7` 之上按 `3.8`、`3.9`、`3.10` 逐级累计启用。Web 与 Desktop MUST 仅接受精确 `0.4.0-alpha.2` 且互相独立、默认关闭、每次调用重判；旧矩阵约束 MUST NOT 放宽。旗标与分支 MUST 只驻留 `rollout.ts`，外部 MUST 只经两回调稳定选择器消费；ESLint MUST 覆盖新键且不新增 `tools`→`modeling` 边。

#### Scenario: 既有矩阵与选择器不回归
- **WHEN** 读取既有矩阵与 `modelingSelectors`／`operatorSelectors`
- **THEN** 既有键（preset／catalog／router／preload／softNorms 与 operators／taskActions／taskInvocation）、行定义、版本、默认关闭和双目标独立性保持不变

#### Scenario: 只读三片逐级启用
- **WHEN** 单端仅启用 `4.1`＋`4.2`＋`3.6`＋`3.7` 且版本精确为 `0.4.0-alpha.2`
- **THEN** 只读投影、传输、面板选择器均保持旧路径
- **WHEN** 依次追加 `3.8`、`3.9`、`3.10`
- **THEN** 仅对应及已满足的累计选择器开启，另一目标保持旧路径；缺片只关闭依赖它的选择器

#### Scenario: 错误版本、内部切片与外部越界失败关闭
- **WHEN** 使用非精确 `0.4.0-alpha.2`、非法格式或包含 `3.1`–`3.5`、`3.11`–`3.14` 等未暴露内部切片
- **THEN** 选择器保持旧路径或拒绝；外部读取／构造策略、按选择器结果分支或 import `src/modeling` 被 ESLint 拒绝，且 `tools`→`modeling` 边未被放宽

### Requirement: SDK 用户侧 4.9／4.10／6.7 提供各自惰性开关

`src/modeling/rollout.ts` MUST 为后续 `4.9`、`4.10`、`6.7` 的 SDK 用户侧各自提供稳定惰性选择器，其依赖、无 P 默认打开与显式开关 MUST 以主变更对应任务为准。无 P 侧建模声明或真实路由时 MUST 默认打开且行为等同旧路径、不暴露未实现动作；存在 P 侧声明或实现时 MUST 默认关闭并由显式开关开启。旗标 MUST NOT 散落到 `rollout.ts` 之外，外部 MUST NOT 读取、构造或按选择器结果分支。

#### Scenario: 无 P 默认打开且行为等同旧路径
- **WHEN** `4.9`／`4.10`／`6.7` 的 P 侧声明或真实路由不存在
- **THEN** 对应 SDK 用户侧惰性选择器默认打开且不暴露未实现动作，行为等同旧路径

#### Scenario: 有 P 时显式开关与依赖见主项
- **WHEN** P 侧存在声明或实现
- **THEN** 选择器默认关闭，只有主变更对应任务定义的依赖与显式开关均满足时才走候选路径，本变更不新增主项未声明的依赖
- **WHEN** 选择器被外部读取、构造或用于条件分支
- **THEN** ESLint 报告 `no-restricted-syntax`

### Requirement: 账本唯一路径提取为无副作用纯函数供只读复用

`src/modeling/tasks/ledger-path.ts` MUST 承载 profile 与 root 哈希的唯一账本路径纯函数供 `3.8`／`3.9` 只读复用，`invoker-bridge.ts` MUST 使用同一实现且不保留第二份算法。路径 MUST 与既有 `ledger-<sha256('dsh-modeling-tasks-v1\0' + profile + '\0' + rootId)>.db` 及 `<home>/modeling/tasks` 完全兼容，同输入稳定、不同 profile 或 root 隔离。路径计算 MUST NOT 创建目录或文件，非法 profile、空／占位 rootId、非绝对或路径穿越 home MUST 被拒绝；日志、回执、错误与投影 MUST NOT 泄露 profile、rootId、home、绝对路径或密钥；账本 schema／DDL 与其它模块 MUST NOT 改变。

#### Scenario: 路径兼容与隔离
- **WHEN** 以相同 profile 与 rootId 调用旧桥与新路径函数
- **THEN** 得到相同目录与 `ledger-<sha256>.db` 文件名；改变 profile 或 rootId 得到不同且稳定的路径，不同 profile 或 root 的账本互不访问

#### Scenario: 无创建副作用
- **WHEN** 在 home 目录尚不存在时调用路径函数
- **THEN** 不创建 home、modeling、tasks 目录或任何账本文件

#### Scenario: 拒绝非法输入与路径泄露
- **WHEN** 传入非法 profile、空／占位 rootId、非绝对 home 或路径穿越 home
- **THEN** 被拒绝且不拼接原文；回执、错误与日志不含 profile、rootId、home、绝对路径或密钥

### Requirement: 后续 4.10 的安全 SDK 与注册依赖接线限 9 个 P 冻结声明和已完成真实路由

`src/contracts/modeling-op.ts`、`src/modeling/operators/adapters.ts`、`src/modeling/tasks/invoker-bridge.ts`、`src/tools/op/{index,execute,present}.ts`、`src/plugin.ts` 与 `src/modeling/rollout.ts` MUST 为后续 4.10 提供安全 SDK 与注册依赖接线，仅覆盖现有 9 个 P 冻结声明及已完成真实路由，并明确 session、读写策略权限与当前版本。未注册、未实现、未完成路由或超出 9 个声明的动作 MUST NOT 进入模型可见枚举、建模分支或处理器。接线 MUST NOT 绕过 Gateway、会话、租约或授权，MUST NOT 新增工具、API 或路由，MUST NOT 信任模型参数中的身份、会话、权限或版本。

#### Scenario: 仅暴露已注册且已完成真实路由的 9 个 P 声明
- **WHEN** P 动作属于现有 9 个冻结声明（`modeling_observe`、`modeling_modifier_list`、`modeling_bevel_add`、`modeling_bevel_set`、`modeling_modifier_move`、`modeling_modifier_enable`、`modeling_modifier_remove`、`modeling_modifier_bake`、`modeling_boolean_add`）、已完成真实路由并已注册，且对应 SDK 选择器显式开启
- **THEN** 该动作按生成表进入模型可见接线，明确 session 要求、读写策略权限（effect、roles、写范围／消费约束）与当前版本（声明与回执版本 1，工具版本前缀不变），调用经 Gateway／会话授权路径
- **WHEN** 动作未注册、未实现、未完成真实路由或不在 9 个冻结声明内
- **THEN** 不追加到 op enum 或 modeling 分支，不调用处理器，不新增工具或 API

#### Scenario: 权限、会话与版本不可伪造
- **WHEN** 调用缺少活动且已授权会话、角色不允许、写范围不足或版本不匹配，或模型参数伪造身份／会话／权限／版本
- **THEN** 结构化拒绝，无状态变更，不绕过 Gateway，回执不泄露 secrets 或绝对路径

#### Scenario: 旧表面与夹具声明
- **WHEN** 运行既有六工具、旧 blender_op、H 账本动作与输出 schema 回归
- **THEN** 全部保持通过；测试只作为集成宿主夹具证据，不冒充真实双端或真实 Blender 证据

### Requirement: 顺序与单任务单提交

任务 MUST 按 1.1 → 1.2 → 1.3 → 1.4 顺序执行，一次提交 MUST 只包含一个任务且只改该任务 `Scope:` 声明的路径。1.1 MUST 先提交预期失败并在原 4.3 精确 Verify 通过后复验；1.4 MUST 在原 4.1、4.2、3.6、3.7 精确 Verify 通过后执行，不以勾选状态为前置。任务勾选权 MUST 归开发者，未经明确授权 MUST NOT 勾选；MUST NOT 扩大原主项 Scope、修改原任务或实现、联网、推送或伪造真实双端／真实 Blender 证据。

#### Scenario: 顺序与授权门
- **WHEN** 前一个任务的精确 Verify 尚未通过，或开发者未明确授权勾选
- **THEN** 不开始依赖它的任务、不勾选任务、不移动或复制原主项写面
- **WHEN** 发现原任务 Scope 或接口冲突
- **THEN** 停下并报告任务 id 与冲突路径，不擅自扩大 Scope
