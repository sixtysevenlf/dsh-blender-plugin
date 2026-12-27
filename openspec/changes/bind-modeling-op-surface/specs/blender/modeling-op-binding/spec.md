# Spec Delta

## ADDED Requirements

### Requirement: 建模新算子面只经受控选择器启用

`src/modeling/rollout.ts` MUST 通过 `operatorSelectors` 惰性选择 `operators`（4.1、4.2）、`taskActions`（再加 3.6）和 `taskInvocation`（再加 3.7）。保留矩阵已有版本，仅为这四个切片增加精确版本 `0.4.0-alpha.2`，3.1 至 3.5 不单独开放。Web 与 Desktop MUST 独立选择且默认关闭，每次调用重新判定。缺少前置只关闭依赖它的选择器。版本不匹配或格式非法时 MUST 保持旧路径。ESLint MUST 对新选择器沿用已有边界检查，不得新增 `tools` 到 `modeling` 的依赖。

#### Scenario: 默认关闭与显式开启
- **WHEN** 某端未配置或未启用所需切片
- **THEN** 选择器调用旧回调且不调用候选回调
- **WHEN** 计划在单端启用某选择器所需的全部切片且版本精确为 `0.4.0-alpha.2`
- **THEN** 仅该端该选择器开启，另一目标保持旧回调

#### Scenario: 缺片只影响依赖它的选择器
- **WHEN** 计划仅启用 4.1 与 4.2 且版本精确为 `0.4.0-alpha.2`
- **THEN** `operators` 开启，`taskActions` 与 `taskInvocation` 保持关闭，已满足的 `operators` 不被否定
- **WHEN** 计划再启用 3.6
- **THEN** `taskActions` 开启，`taskInvocation` 仍等待 3.7

#### Scenario: 错误版本与内部切片失败关闭
- **WHEN** 计划使用非精确 `0.4.0-alpha.2` 版本、非法格式或包含 3.1 等未暴露内部切片
- **THEN** 计划被拒绝或保持关闭，不激活任何候选，3.1 的 `0.4.0-alpha.2` 请求仍被拒绝

#### Scenario: 外部模块不得读取或分支
- **WHEN** 外部模块读取环境或矩阵、构造策略对象，或按新选择器结果写条件分支
- **THEN** ESLint 报告 `no-restricted-syntax`；当 `src/tools` 试图 import `src/modeling` 时边界规则拒绝

### Requirement: blender_op 旧表面保持且仅附加启用并已注册动作

`vModelingOpTool` MUST 沿用 `wrapExecute`、调用上下文、委派、消毒、呈现器与超时并发设置，保留 `blender_op` 全部旧参数、`action=plan`、旧输出及枚举。仅将该端已启用、已注册且在生成表中的动作追加到顶层 `op`。`modeling` MUST 由 `MODELING_ACTION_SCHEMAS` 转成闭合 `oneOf`，分支以动作名及摘要说明，禁止内部重复 `op` 或任意 JSON 兜底。同构分支须合并并确认无歧义。`OperatorInvoker` 仍须精确校验对应动作。输出 MUST 追加闭合的结构化 `OperatorReceipt` v1。空注册或关闭时走旧路径。不得改动旧静态夹具或生成物。

#### Scenario: 旧参数与旧输出不变
- **WHEN** 调用方使用既有 `action`、`op`、`args` 与旧合法成功或失败输出形状
- **THEN** 参数校验、执行路径与输出校验保持原行为，`action=plan` 仍可用

#### Scenario: 仅追加启用且已注册的动作
- **WHEN** 某动作已运行期注册且在生成表中，但该端未启用或注册表为空
- **THEN** 该动作不追加到 `op` enum，工具回旧路径
- **WHEN** 某动作在生成表中且该端启用，但运行期未注册
- **THEN** 该动作不追加到 `op` enum

#### Scenario: 闭合 modeling 字段与逐动作校验
- **WHEN** 调用方经 `modeling` 字段传入新动作参数或携带未知字段、重叠 json 形状
- **THEN** 顶层 `op` 唯一标识动作，`modeling` 只接受与生成表对应的闭合参数对象分支，分支描述含 op 名与摘要且无内部 op 常量，实际语义由 `OperatorInvoker` 精确判定并拒绝畸形或越权输入

#### Scenario: 结构化回执
- **WHEN** 新动作成功或失败返回结果
- **THEN** 输出匹配闭合的 `OperatorReceipt` v1 分支且不改变旧输出分支的合法形状

### Requirement: 账本验收支持可选结构化需求与来源原文

任务账本验收版本 MUST 支持可选的结构化 `requirements`，其六项 MUST 为 `goal`、`constraints`、`delivery`、`acceptance`、`parameters` 与 `budgets`；每条预算 MUST 为闭合对象，含 `kind`（`hard` 或 `planned`）、`metric`、`unit`、`scope`、非负有限 `limit` 与 `source` 文本。验收版本 MUST 支持可选的 `sourceText` 作为变更来源原文，并与既有 `source` 枚举分离。旧 V1 事件 MUST 保持可读且派生结果不变。新字段出现时 MUST 严格校验、深复制并保留在历史中，缺失、未知字段或非法值 MUST 被拒绝。模型提供的 `sourceText` 与预算来源 MUST 视为不可信文本，MUST NOT 构成人工决定、用户批准或豁免。本变更 MUST NOT 修改 SQLite DDL 或迁移；回退关开关 MUST 保留数据。

#### Scenario: 旧 V1 事件保持可读
- **WHEN** 读取或派生不含 `requirements` 与 `sourceText` 的既有 V1 事件
- **THEN** 解析成功且派生状态、证据与历史与变更前一致

#### Scenario: 新字段严格校验与深复制
- **WHEN** 事件携带完整合法的新字段
- **THEN** 事件被解析、深复制并保留在验收历史中，修改调用方对象或派生结果不影响历史
- **WHEN** 新字段缺失必需项、含未知字段、预算 `limit` 为负或非有限数、`kind` 非 `hard`/`planned` 或文本为空
- **THEN** 事件被严格拒绝，不进入派生状态

#### Scenario: 模型来源不可信
- **WHEN** 模型在需求或 `sourceText` 中声称用户已批准、已豁免或已完成
- **THEN** 该文本仅作为不可信描述保存，不产生 `HumanDecisionRef`、人工决定或完成判定

### Requirement: 组合根一次接入且不新增工具或反向依赖

原变更 4.2、3.6、3.7 的精确 `Verify:` 通过后，`src/plugin.ts`、`src/plugin-surfaces.ts` 与 `src/tools/index.ts` MUST 在既有组合根中把 profile 私有 home 与一次受控建立的建模接入点传给 `registerOp`，且 MUST 只在启用时经惰性选择器建立。该接入 MUST NOT 新增模型工具、MUST NOT 引入 `src/tools` 到 `src/modeling` 的反向依赖、MUST NOT 修改 DNN／Tripo、Gateway、真实身份规则、旧静态 fixture 或生成物，且 MUST NOT 开启 P 类动作。验证 MUST 通过实际 `apply` 后的 SDK 调用进行，MUST 分别覆盖 Web 与 Desktop profile，并 MUST 明确集成宿主夹具不是真实双端真机。

#### Scenario: 组合根传递私有 home 与接入点
- **WHEN** 插件在原变更 4.2、3.6、3.7 精确 Verify 通过后于某 profile 执行 `apply`
- **THEN** 组合根把该 profile 的私有 home 与一次受控建立的接入点经 `plugin-surfaces.ts`、`tools/index.ts` 传给 `registerOp`，不新增工具且不产生 `tools`→`modeling` 导入

#### Scenario: 分 profile 实际调用
- **WHEN** 集成测试以 Web 与 Desktop profile 分别在集成宿主夹具中执行真实 `apply` 后经 SDK 调用 `blender_op`
- **THEN** 默认关闭时走旧路径，显式开启且动作已注册时新动作可见并返回 `OperatorReceipt` v1；测试与说明写明该夹具不是真实双端真机

#### Scenario: 边界不扩大
- **WHEN** 检查组合根改动
- **THEN** DNN／Tripo、Gateway、真实身份规则、P 类动作、旧静态 fixture 与生成物均未改变，原变更任务写面未被移动或复制

### Requirement: 受信证据来源缺失只阻断依赖证据的路径且不重放新写入

当所需选择器未启用、运行期注册为空或版本不精确时，新路径 MUST 保持旧路径或拒绝激活。受信证据来源缺失时，系统 MUST 只阻断依赖证据的提交与完成，其他已授权读写 MUST 仍按规则运行；MUST NOT 把模型提供的证据载荷、`sourceText` 或预算当作受信来源，且 MUST NOT 用旧回调重放已经执行的新写入。

#### Scenario: 受信证据来源缺失
- **WHEN** 受信证据 provider 或真实证据来源不可用
- **THEN** 依赖证据的提交与完成被阻断，其他已授权读写仍按规则运行

#### Scenario: 不把证据载荷当受信
- **WHEN** 模型提交自述证据、来源原文或预算数值
- **THEN** 系统不将其视为已验证证据、用户同意或人工决定

#### Scenario: 候选执行后异常不重放
- **WHEN** 新路径候选已开始执行后抛出异常
- **THEN** 不回退调用旧回调重放写入，保留真实失败状态
