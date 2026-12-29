# Spec Delta

## ADDED Requirements

### Requirement: Python 运行时治理测试固定公开地址域、唯一内部 modeling 包与四层导入契约

`tests/integration/python/test_runtime_layout.py` MUST 保留 7 个公开地址域、`generated`、公开 `DOMAINS` 与 43 个模块，只额外允许唯一内部 `modeling` 包并校验生成的 `INTERNAL_DOMAINS` 为 `['modeling']`，拒绝任意其它文件夹。`tests/integration/js/contract/boundary-governance.test.ts` MUST 将 runtime import-linter 分层固定为原 5 应用域 → `modeling` → `workflow` → `kernel`，其余 3 契约与限制不变。`tests/integration/python/test_python_layers.py` MUST 同步精确四层、保留五应用域互不 import 并补强 `modeling` 不得直接反向引用应用域，且 MUST NOT 修改生产、放宽断言或新增豁免。本任务 MUST 先提交预期失败，待原 4.3 精确 Verify 通过后复验。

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

#### Scenario: 旧层契约测试同步四层与 modeling 反向依赖守卫
- **WHEN** `tests/integration/python/test_python_layers.py` 断言 `pyproject.toml` 的 runtime layers 精确为 `["animation | assembly | export | geometry | render", "modeling", "workflow", "kernel"]`
- **THEN** 该测试与 `npm run check:python-imports`（3/3 契约 kept）通过，原五应用域互不 import、`exhaustive_ignores = ["_migration"]` 与属性通道退役检查保持
- **WHEN** `modeling` 通过绝对或相对导入直接引用任一应用域
- **THEN** 测试失败并指出路径与目标模块
- **WHEN** 实现该任务
- **THEN** 只改 `tests/integration/python/test_python_layers.py`，不修改生产、放宽断言、新增豁免或改动其它治理测试

### Requirement: 只读投影、传输与面板只经受控稳定选择器逐级启用

`src/modeling/rollout.ts` MUST 保留既有 `modelingSelectors` 与 `operatorSelectors` 键、行为及矩阵行定义，并增加只读投影、传输、面板三个稳定惰性选择器；三者 MUST 在 `4.1＋4.2＋3.6＋3.7` 之上按 `3.8`、`3.9`、`3.10` 逐级累计启用。Web 与 Desktop MUST 仅接受精确 `0.4.0-alpha.2` 且互相独立、默认关闭、每次调用重判；原有 `0.4.0-alpha.1` MUST 保留现有矩阵适用，新选择器 MUST 仅在准确 `0.4.0-alpha.2` 执行；旧矩阵约束 MUST NOT 放宽。旗标与分支 MUST 只驻留 `rollout.ts`，外部 MUST 只经两回调稳定选择器消费；ESLint MUST 覆盖新键且不新增 `tools`→`modeling` 边。

#### Scenario: 既有矩阵与选择器不回归
- **WHEN** 读取既有矩阵与 `modelingSelectors`／`operatorSelectors`
- **THEN** 既有键（preset／catalog／router／preload／softNorms 与 operators／taskActions／taskInvocation）、行定义、版本、默认关闭和双目标独立性保持不变；原有 `0.4.0-alpha.1` 保留现有矩阵适用，新选择器仅在准确 `0.4.0-alpha.2` 执行

#### Scenario: 只读三片逐级启用
- **WHEN** 单端仅启用 `4.1`＋`4.2`＋`3.6`＋`3.7` 且版本精确为 `0.4.0-alpha.2`
- **THEN** 只读投影、传输、面板选择器均保持旧路径
- **WHEN** 依次追加 `3.8`、`3.9`、`3.10`
- **THEN** 仅对应及已满足的累计选择器开启，另一目标保持旧路径；缺片只关闭依赖它的选择器

#### Scenario: 错误版本、内部切片与外部越界失败关闭
- **WHEN** 使用非精确 `0.4.0-alpha.2`、非法格式或包含 `3.1`–`3.5`、`3.11`–`3.14` 等未暴露内部切片
- **THEN** 选择器保持旧路径或拒绝；外部读取／构造策略、按选择器结果分支或 import `src/modeling` 被 ESLint 拒绝，且 `tools`→`modeling` 边未被放宽

### Requirement: SDK 用户侧 4.9／4.10／6.7 提供各自惰性开关且新路径全部默认关闭

`src/modeling/rollout.ts` MUST 为后续 `4.9`、`4.10`、`6.7` 的 SDK 用户侧各自提供稳定惰性选择器，其依赖与显式开关 MUST 以主变更对应任务为准。所有新路径（含 SDK 用户侧）MUST 默认关闭，MUST NOT 有任何 P 动作默认打开，MUST NOT 读取硬编码布尔旗标；只有受控开启且具备实现与真实路由时才可启用，未具备实现或真实路由时 MUST 保持旧路径且不暴露未实现动作。原有 `0.4.0-alpha.1` 保留现有矩阵适用，新选择器仅在准确 `0.4.0-alpha.2` 执行。旗标 MUST NOT 散落到 `rollout.ts` 之外，外部 MUST NOT 读取、构造或按选择器结果分支。

#### Scenario: 所有新路径默认关闭且不暴露未实现动作
- **WHEN** 未显式受控开启，或 P 动作缺少实现或真实路由
- **THEN** 选择器与任何 P 动作均保持关闭并走旧路径，不暴露未实现动作，不读取硬编码布尔旗标

#### Scenario: 受控开启且具备实现与真实路由
- **WHEN** 主变更对应任务定义的显式开关与依赖满足，且实现与真实路由存在
- **THEN** 才走候选路径，本变更不新增主项未声明的依赖
- **WHEN** 使用 `0.4.0-alpha.1` 或非精确 `0.4.0-alpha.2`
- **THEN** 新选择器不执行，原有 `0.4.0-alpha.1` 保留现有矩阵适用

#### Scenario: 外部越界
- **WHEN** 选择器被外部读取、构造或用于条件分支
- **THEN** ESLint 报告 `no-restricted-syntax`

### Requirement: 账本唯一路径纯函数统一 invoker-bridge 与 3.8 read-api 读取路径

`src/modeling/tasks/ledger-path.ts` MUST 承载 profile 与 root 哈希的唯一账本路径纯函数供 `3.8`／`3.9` 只读复用；`invoker-bridge.ts` 与 `3.8` 新建的 `read-api.ts` MUST 使用同一实现且不保留第二份算法，1.3 依赖 `3.8` 就绪且仅抽取该纯路径函数。路径 MUST 与既有 `ledger-<sha256('dsh-modeling-tasks-v1\0' + profile + '\0' + rootId)>.db` 及 `<home>/modeling/tasks` 布局完全兼容，同 profile 与 root 稳定，不同 profile 或 root 隔离。

#### Scenario: 路径兼容与隔离
- **WHEN** 以相同 profile 与 rootId 调用旧桥与新路径函数
- **THEN** 得到相同目录与 `ledger-<sha256>.db` 文件名；改变 profile 或 rootId 得到不同且稳定的路径，不同 profile 或 root 的账本互不访问

#### Scenario: 3.8 read-api 复用同一函数
- **WHEN** 3.8 新建的 `read-api.ts` 定位账本读取路径
- **THEN** 仅调用 `ledger-path.ts` 的同一纯路径函数，不保留第二份路径算法，原投影、排序、游标与断连断言保持不变

### Requirement: 账本路径无创建副作用并拒绝非法输入与路径泄露

账本路径计算 MUST NOT 创建目录、文件或产生任何写副作用；非法 profile、空或占位 rootId、非绝对 home 或含路径穿越的 home MUST 被拒绝，且文件名 MUST NOT 拼接 profile、rootId 或 home 原文。日志、回执、错误与后续投影 MUST NOT 泄露 profile、rootId、home、绝对路径或密钥。账本 schema、DDL 与其它任务模块 MUST NOT 改变。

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

### Requirement: 分树并行、工作树内串行与单任务单提交

每个工作树内同一时刻 MUST 只执行一个任务，一次提交 MUST 只包含一个任务且只改该任务 `Scope:` 声明的路径。1.2 与 1.3 不依赖 Python 域，可与 1.1 分树并行；本变更 MUST NOT 擅自增加全局串行限制。1.1 MUST 先提交预期失败并在原 4.3 精确 Verify 通过后复验；1.3 依赖 3.8 就绪；1.4 MUST 在原 4.1、4.2、3.6、3.7 精确 Verify 通过后执行，不以勾选状态为前置。任务勾选权 MUST 归开发者，未经明确授权 MUST NOT 勾选；MUST NOT 扩大原主项 Scope、修改原任务或实现、联网、推送或伪造真实双端／真实 Blender 证据。

#### Scenario: 分树并行、工作树内串行与授权门
- **WHEN** 1.2 或 1.3 在独立工作树与 1.1 并行
- **THEN** 允许并行，且各工作树内同一时刻只执行一个任务、一次提交只含一个任务
- **WHEN** 依赖未通过（3.8 未就绪或原 4.3／4.1／4.2／3.6／3.7 精确 Verify 未通过）或开发者未明确授权勾选
- **THEN** 不开始依赖它的任务、不勾选任务、不移动或复制原主项写面
- **WHEN** 发现原任务 Scope 或接口冲突
- **THEN** 停下并报告任务 id 与冲突路径，不擅自扩大 Scope

### Requirement: Gateway /plan 与 /act 只接受封闭 modeling 受信请求

Gateway MUST 仅通过既有 `/plan` 与 `/act` 接受封闭 modeling 请求：读为 `{modeling:{version:1,op,input},sessionId,instanceId}`，写额外固定 `py:true,write_scope:'exclusive'`。仅现有 9 个已登记 P 动作可按读写效果分别走 `/plan` 或 `/act`，顶层与 `modeling` 键均 MUST 闭合，MUST NOT 接受 `code`、`force`、`wait/lease`、`dry_run`、`alias` 或任务自报身份；legacy `/plan` 的 `modeling_*` MUST 被拒绝且不得别名调用。其它请求、未启用路径、vision 与 H 旧路径 MUST 不变。

#### Scenario: /plan 只读 modeling 请求
- **WHEN** Host caller 完整、会话与 instanceId 匹配且已授权，/plan 收到闭合读请求（已登记 P 读动作、version 为 1、input 为对象）
- **THEN** 仅走真实 session read 门控（无写锁、不占 py 锁），以固定模块调用返回 `{ok:true,op,result:domain}`
- **WHEN** 请求含 `code`、`force`、`waitMs`、`lease`、`holder`、`dry_run`、`alias` 等额外字段，或版本／op／读写效果错误，或携带 legacy `modeling_*` 的普通 /plan
- **THEN** 返回既有明确失败 envelope，不调用旧路由、别名或引擎

#### Scenario: /act 只写 modeling 请求
- **WHEN** Host caller 完整、会话与 instanceId 匹配，/act 收到闭合写请求且外层固定 `py:true`、`write_scope:'exclusive'`
- **THEN** 经既有 py 互斥与 exclusive scope 门控执行固定模块调用并返回 `{ok:true,op,result:domain}`
- **WHEN** 缺少 `py:true`、`write_scope:'exclusive'`、sessionId 或 instanceId，或出现 `code`、`force`、`waitMs`、`dry_run` 等字段
- **THEN** 结构化拒绝，不执行任意 Python 或未登记动作

### Requirement: 受信路由复用 Host 门控依赖且失败不回落重放

1.6 MUST 复用真实 app 的既有 Host 门控依赖（完整 Host caller、`SessionRegistry`、`LeaseStore`），直接未获授权 HTTP 或缺失 caller／sessionId／instanceId MUST 被拒绝；MUST NOT 新增路由、秘密、不安全特殊头、全局旗标或改 Gateway 授权。读 MUST 走原 `/plan` 真实 session read 且严格绑定 `instanceId`、无写锁；写 MUST 走原 `/act` 既有 py 互斥与固定 exclusive scope。两者 MUST 仅以固定模块名与 JSON 序列化载荷调用 `dsh_blender_runtime.modeling.actions.dispatch.execute(op,input)`，MUST NOT 拼接动态 Python；成功统一 `{ok:true,op,result:domain}`，失败返回既有明确失败 envelope，MUST NOT 回落或重放。

#### Scenario: 直接 HTTP 与未授权请求失败关闭
- **WHEN** 请求缺少完整 Host caller、未授权会话／instance 或未启用路径
- **THEN** 被结构化拒绝，不激活 modeling、不新增全局旗标、秘密、特殊头或路由，既有 /plan、/act raw py、vision 与其它请求保持原语义

#### Scenario: 固定序列化调用与失败不重放
- **WHEN** 读或写进入固定调用
- **THEN** 仅将 op/input 作为 JSON 序列化数据交给 `dsh_blender_runtime.modeling.actions.dispatch.execute(op,input)`，不拼接动态 Python
- **WHEN** Python 执行、传输或结果解析失败
- **THEN** 返回既有明确失败 envelope，不回落旧路径、不重放写入

### Requirement: Python modeling.actions 固定分派并核对生成声明

`blender/python/dsh_blender_runtime/modeling/actions/{__init__,dispatch}.py` MUST 依据 4.4–4.8 实际 API 提供 `dispatch.execute(op,input)`，仅支持生成声明中现有 9 个 P 动作并核对声明；读 MUST 不修改资源，写 MUST 在写入前拒绝越权、非法参数或未实现操作，返回 JSON 安全域对象或明确失败。MUST NOT 开放未实现操作、复制实验原型或绕过既有权限；单元测试与真实 Blender 4.2.23 集成夹具 MUST 验证读不写、越权写拒绝与声明核对。

#### Scenario: 只支持现有 9 个 P 动作且写前拒绝
- **WHEN** `dispatch.execute(op,input)` 收到未登记、未实现或越权写入请求
- **THEN** 在写入前返回明确失败，不开放未实现操作或绕过权限
- **WHEN** 收到已声明 P 读动作
- **THEN** 读取不修改资源并返回 JSON 安全域对象；真实 Blender 4.2.23 夹具验证声明核对与读写边界

### Requirement: Host→Gateway 受信 kernel 装配校验会话权限版本与回执

`src/modeling/operators/kernel-transport.ts`、`src/tools/op/{index,execute,plan}.ts`、`src/contracts/tool.ts`、`src/plugin.ts` 与 `src/modeling/tasks/invoker-bridge.ts` MUST 为 P 动作提供 Host→Gateway 受信装配，校验真实会话、读写权限、当前版本与回执；MUST 等待 1.4、1.6、1.7 完成，原 4.10 再做端到端；MUST NOT 重复实现插件组合根或开关，MUST NOT 新增工具／API／路由或破坏 H 旧路径。

#### Scenario: 真实会话、权限、版本与回执校验
- **WHEN** 1.4、1.6、1.7 完成且 1.8 接入 Host→Gateway 传输
- **THEN** 仅以真实会话、读写权限、当前版本与回执校验通过 P 动作，原 4.10 再做端到端
- **WHEN** 校验失败或试图新增工具／API／路由、重复组合根／开关或破坏 H 旧路径
- **THEN** 请求失败关闭或被检查拒绝，夹具测试不冒充真实双端或真实 Blender 证据

### Requirement: 1.6–1.8 顺序与旧路径保持

1.6 与 1.7 为独立任务，可在不同工作树并行；1.8 MUST 等待 1.4、1.6、1.7 完成，原 4.10 再做端到端。1.6–1.8 MUST 保持原 H 旧路径、六工具与既有请求语义，MUST NOT 新增路由、手改生成物、放宽既有 Gate、新增秘密或全局旗标或勾选任务；每个工作树内仍 MUST 串行、一任务一提交。

#### Scenario: 独立任务、依赖与旧路径
- **WHEN** 1.6 或 1.7 在独立工作树并行推进
- **THEN** 允许并行且各自工作树内串行、一任务一提交；1.8 等待 1.4、1.6、1.7 完成
- **WHEN** 任一任务试图新增路由、手改生成物、放宽既有 Gate、新增秘密或全局旗标或勾选任务
- **THEN** 拒绝该改动并报告冲突路径

### Requirement: 受监督 Host↔Gateway modeling 调用复用一次性 IPC 凭据

1.9 MUST 仅对 modeling 的 `/plan`、`/act` 请求由受信 Host 从闭包真实上下文显式标记并提供活跃校验函数，复用现有受监督 child IPC（`bindChildChannel` 与真实会话 `DelegationChannel`）的一次性请求凭据。单个 ticket MUST 绑定 `hostId/agentId/sessionId/role/turn/call/method/path/实际 body`，有效期 5s，断连或退出时清空，且 MUST 单次消费、不可重放或跨模式串用。活跃校验函数 MUST 在签发与消费时重新校验，取消或断连后 MUST NOT 使用。MUST NOT 新增公开路由、工具或长效密钥；凭据 MUST NOT 写入模型参数、回执、URL、日志或磁盘。

#### Scenario: 一次性 ticket 绑定与生命周期
- **WHEN** 受信 Host 为 modeling 请求签发 ticket，且请求的 caller、method、path 或实际 body 任一变化
- **THEN** Gateway 证明校验失败；同一 ticket 仅可使用一次，过期（5s）、断连、退出或活跃校验返回 false 后不可再使用，且不能把旧 delegation 凭据与 modeling 凭据互相串用
- **WHEN** 模型参数、回执、URL、日志或磁盘中出现凭据
- **THEN** 检查失败；凭据只存在于请求头与受监督 IPC 内存中

#### Scenario: 显式标记与旧路径隔离
- **WHEN** 未经过受信 wrapper 显式标记的 modeling `/plan` 或 `/act` 请求到达 Gateway
- **THEN** 不签发证明并被拒绝；非 modeling 请求、旧 `/act` raw py、`/plan` 非 modeling 与旧 delegation 逻辑保持原语义

### Requirement: main 直接证明且 sub 复用真实委派并提供最小 wrapper

main MUST 直接证明本次 modeling 调用且 MUST NOT 映射为假子／父关系；sub MUST 同时复用真实活跃委派并在 Gateway 沿用旧验证关系。Host MUST 暴露最小受信 wrapper `withSupervisedModelingCall({ isLive, link? }, run)` 供 1.8 接入，其中 `isLive` 为闭包活跃校验函数，`link` 仅 sub 传真实活跃委派且 main 禁止传入。

#### Scenario: main 直接证明与 sub 复用旧验证关系
- **WHEN** main 通过 `withSupervisedModelingCall({ isLive }, run)` 发起 modeling 请求
- **THEN** proof 直接证明本次调用，不包含也不生成子／父身份，不调用 `bindNativeRelation`；传入 `link` 或伪造子／父关系 MUST 被拒绝
- **WHEN** sub 通过 `withSupervisedModelingCall({ isLive, link }, run)` 发起 modeling 请求且 `link` 为真实活跃委派
- **THEN** Gateway 沿用旧 `binding` 校验并绑定原生关系，继续受既有成员与授权门控；缺少真实活跃委派、caller 不匹配或已结束 MUST 被拒绝

### Requirement: gateway-client 与 delegationHeader 兼容 modeling holder 与 /plan

`src/gateway-client/index.ts` MUST 保留普通请求自动注入 `holder` 的行为，并在 modeling 特定路径把 Host 自动添加的 `holder` 绑定到 IPC 证明；`src/contracts/exec-context.ts` 的 `delegationHeader` MUST 覆盖 modeling `/plan` 与 `/act`，使真实 sub 读不再缺授权，同时 MUST NOT 为非 modeling `/plan` 或旧路径新增证明头。Gateway MUST 在证明校验通过后由受信内部提取 `holder` 并传给原 lease gate，同时保持 modeling 输入为闭合 envelope；未经验证的输入 `holder` MUST 一律拒绝，模型自报或无证明伪造 MUST 失败，普通请求 MUST NOT 被破坏。

#### Scenario: 真实客户端 modeling 读写兼容 holder
- **WHEN** 真实 `createGatewayClient` 在受信 wrapper 内发起 modeling 读或写请求，客户端自动添加 `holder`
- **THEN** `holder` 被实际 body 指纹绑定到 IPC 证明，Gateway 证明通过后提取并传入原 lease gate，封闭 envelope 校验通过且读写、锁与冲突语义保持
- **WHEN** 直接 HTTP 请求在无有效证明时携带 `holder`，或模型自报 `holder`
- **THEN** 请求被拒绝且不进入 lease gate、不产生状态变更

#### Scenario: sub modeling 读覆盖 /plan 且旧路径不变
- **WHEN** 真实 sub 在活跃委派下经受信 wrapper 发起 modeling `/plan` 读
- **THEN** `delegationHeader` 为 modeling `/plan` 签发证明，Gateway 沿用旧关系校验并授权；非 modeling `/plan`、`/job`、`/health` 等旧路径不发送 modeling 证明
- **WHEN** 运行既有 gateway-client 与 delegation 回归
- **THEN** 普通请求的 `holder` 注入、旧允许路径与旧 delegation 行为保持不变

### Requirement: Gateway modeling 强制证明并拒绝裸 HTTP caller 头

Gateway MUST 仅对 modeling 的 `/plan`、`/act` 请求强制要求受监督 IPC 证明；即使请求携带完整且 owner／matching 的 HTTP caller 头，缺少有效证明也 MUST 被拒绝。Router MUST 在门控前完成证明校验并同步绑定已验证调用，Middleware MUST 原子校验 caller identity、scope 与锁，且 MUST NOT 在取消或断连后使用凭据。证明 MUST 单次消费、不可重放或跨方法／路径／body／caller 串用；失败 MUST 返回既有明确失败 envelope。旧 `/act` raw py、`/plan` 非 modeling 与旧 delegation 逻辑 MUST 保持原样。

#### Scenario: 裸完整 HTTP caller 头被拒绝
- **WHEN** 直接 HTTP 请求携带完整 Host caller 头、匹配会话与 instanceId，但无有效 modeling 证明、使用旧 delegation 证明、重放已用 ticket 或篡改 method／path／body／caller
- **THEN** Gateway 在门控前拒绝，不调用 modeling 引擎、不获取锁、不改变会话或租约状态
- **WHEN** 证明有效但请求随后在 caller、scope、session、py 互斥或 lease 门控失败
- **THEN** 返回既有结构化拒绝，且不回落旧路径或重放写入

#### Scenario: 旧路径与非 modeling 请求不变
- **WHEN** 运行旧 `/act` raw py、非 modeling `/plan`、vision、catalog 与旧 delegation 证明请求
- **THEN** 原授权、执行与错误语义保持不变，不要求 modeling 证明、不新增公开路由或秘密

### Requirement: 1.9 集成测试使用真实客户端、同进程 Router 与真实临时 child IPC

1.9 的集成测试 MUST 使用真实 `createGatewayClient`、同进程 Router 与真实临时 child IPC，仅限本地回环，MUST NOT 去除 auth 或把 mock 凭据当真实。有效请求 MUST 经真实 IPC 测试 fixture 正式签发后继续覆盖读、写、锁、冲突与权限；拒绝案例 MUST 保留确切语义，MUST NOT 把旧成功测试简单改成拒绝。测试 MUST 先提交预期失败再提交实现，且 MUST 覆盖 main 直接证明、sub 真实活跃委派、ticket 绑定与一次性／过期／断连、裸 HTTP caller 头拒绝、holder 绑定与未验证 holder 拒绝、旧路径不变，以及真实 wrapper 签名 `withSupervisedModelingCall({ isLive, link? }, run)`。

#### Scenario: 有效请求正式签发后继续验证读写锁冲突权限
- **WHEN** 测试经真实临时 child IPC 绑定通道并由 fixture 正式签发 ticket
- **THEN** 真实 `createGatewayClient` 的 modeling 读写成功路径、py 互斥、lease 冲突、授权与会话错误均继续被验证，而非退化为仅断言拒绝
- **WHEN** 请求缺少证明、证明被篡改／重放／串用、holder 未验证或 caller 不匹配
- **THEN** 仍按原拒绝语义失败，且测试明确区分证明失败与 envelope／授权／锁失败

#### Scenario: 真实环境边界与旧路径回归
- **WHEN** 运行 1.9 的测试与既有回归
- **THEN** 测试仅使用本地回环与项目内临时 IPC，不联网、不操作用户工程、不伪造真实双端或真实 Blender 证据；旧 delegation、gateway-client、路由门控与 modeling 既有测试保持通过

### Requirement: Python 调用上下文独立于动作输入

受监督的 `modeling` 调用 MUST 在原会话授权、租约及适用的写锁全部通过后才绑定 `dispatch.bound_call(context)`。上下文 MUST 来自已核验的实际调用，MUST NOT 从动作输入读取身份、范围、检查点或用户确认。固定分派 `execute(op,input)` 在无绑定、绑定已退出或输入不合法时 MUST 拒绝，读权限 MUST NOT 执行写入。

#### Scenario: 写调用与范围失效
- **WHEN** 已授权写动作获得互斥后执行或抛出异常
- **THEN** 仅该次调用持有已授范围，退出后不保留调用上下文，异常不会触发重放，超时继续保锁
- **WHEN** 在获得互斥前后发生撤销或暂停，或调用者仅有读权限
- **THEN** Gateway 不发出写入，内核拒绝缺少有效写范围的操作

### Requirement: 脚本与视图证据独立受控注入

宿主 MUST 经既有插件注册链传递惰性选择器，MUST NOT 从工具层引用建模策略实现。脚本和图像证据 MUST 分别由各自选择器控制，选择器缺失时保留原工具行为。

#### Scenario: 两个工具在两个 profile 分别启用
- **WHEN** 仅一个精确版本的有效 profile 显式开启一项且具备其前置
- **THEN** 对应工具才会调用候选行为，另一工具和另一 profile 维持原样，关闭后重新调用也回到旧路径，六工具及其原始顺序不变

### Requirement: 已批准评估规则可在独立安装中验证并加载

构建 MUST 从原规则与已审分类制作最小运行数据。开发和安装两种加载路径 MUST 绑定相同的开发者批准内容、规则版本和分类摘要。安装 MUST NOT 依赖测试目录、读取原仓库、收录审批原话或自动赋予缺陷豁免。缺失、篡改、过期或越权的材料 MUST 被拒绝，待校准值 MUST 仍为未知。

#### Scenario: 安装后独立运行
- **WHEN** 在不含测试目录的全新解包位置用 Python 或 Blender 加载交付策略
- **THEN** 取得与开发源相同的五类高风险和规则摘要，校准空位继续降级或给出通用建议

#### Scenario: 修改或删除批准材料
- **WHEN** 删除批准记录、篡改风险分类或规则、重算随附摘要，或试图将批准用于个别豁免
- **THEN** 构建或运行时明确拒绝，不能以旧缓存、模型声明或其它目录中的文件补足授权

### Requirement: 正式内核执行须受资源协调与局部恢复保护

已验证 Gateway 写调用进入固定 Python 分派后 MUST 在修改前按真实依赖重新派生写集、核验写权和资源健康并申请本次作用范围，MUST NOT 以调用者提供的写集或全场景回滚替代。每次提交 MUST 核验实际结果，失败 MUST 补偿或保留待恢复状态。

#### Scenario: 成功、异常和恢复冲突
- **WHEN** 已授权的 live 修改或固化成功
- **THEN** 新修订和真实观察相符，本次短期协调锁及不再需要的检查点释放
- **WHEN** 动作部分写入后抛错且无法安全补偿
- **THEN** 返回待恢复状态，保存重开仍阻止旧证据冒充当前，其他资源的提交不受损害

### Requirement: 交付判定只使用获准分类

宿主聚合 MUST 核实五类风险的版本和内容，MUST NOT 用自报版本号或可变调用参数替换已批准分类，MUST 保留原始 finding 和人工决定来源。

#### Scenario: 分类数据被替换
- **WHEN** 调用携带错误版本、内容不符或弱化分类的同名策略
- **THEN** 正式交付被阻断，有效批准数据的已支持行为和三态判定保持不变

### Requirement: 受信求值应产生版本化评估证据

只读评估 MUST 从受管理资源与当前真实求值构造既有证据结构，MUST 绑定资源、依赖、几何、覆盖、提取器与已批准规则版本，MUST NOT 接受模型自述的通过结论或猜测未声明用途。

#### Scenario: 同一开口几何对应不同明确用途
- **WHEN** 任务明确承诺可打印而观察到真实开放边界
- **THEN** 记录定位及高风险 finding 并阻断，普通展示语境不自动触发同一高风险分类
- **WHEN** 必要覆盖不足、规则未知、资源失效或求值失败
- **THEN** 保留失败或降级原因，禁止报告全面通过

### Requirement: 跨端只读契约使用唯一 TypeScript 根文件归属

面板与传输声明 MUST 各有且只有一个 TypeScript 根工程。浏览器产物 MUST 实际包含被引用的纯协议与面板实现，MUST NOT 携带服务端授权、账本或数据库实现。

#### Scenario: 实际生产打包与类型检查
- **WHEN** 运行布局检查、Web 类型检查并构建客户端
- **THEN** 没有重复归属，源映射包含完整面板及共用协议，服务端实现被隔离

### Requirement: 几何节点增量操作须遵守统一受信分派

系统 MUST 仅在显式开启和实现齐备时通过既有工具提供声明过的操作。写入 MUST 绑定资源修订、写集、真实授权与局部恢复，MUST NOT 将共享意图当作授权。

#### Scenario: 两个对象共享同一棵图
- **WHEN** 用有效对象及节点树引用分别设置实例控制并取样
- **THEN** 两个对象分别产生可追踪的求值样本，过期引用与未经声明的共享图写入被拒绝

### Requirement: 新增提示与目录变更须保留既有契约

系统 MUST 保留闭合回执及旧调用语义，MUST 在安全呈现中给出顶层参数位置说明，并逐项核对上游新增的资产目录。

#### Scenario: 调用将建模对象放在旧参数容器
- **WHEN** 已启用动作缺少顶层建模对象
- **THEN** 回执表示参数无效，用户能看到修正位置，载荷不被回显，动作不执行

#### Scenario: 对照合流后的上游
- **WHEN** 从空动作投影移除私有域声明
- **THEN** 恢复上游完整基线，原目录无删除，历史摘要仍可核查

### Requirement: 评估证据按真实主会话隔离

任务服务和只读视图 MUST 从受信身份解析相同的评估作用域。系统 MUST NOT 用任务请求、视图参数或历史事件重建可信证据与实时修订。

#### Scenario: 两个根会话的同名证据
- **WHEN** 一端登记评估，随后同名任务从另一端或不同根会话查询
- **THEN** 未登记的一侧无法取得该档案，原侧在真实资源失效或规则版本改变后也无法用旧证完成任务

### Requirement: 真实评估只在获权内核上运行

评估 MUST 仅经现有只读会话及其真实授权执行，MUST 绑定当前目标、依赖、覆盖、规则和验收版本。未覆盖或无法再核验的内容 MUST NOT 被视作已通过。

#### Scenario: 评估后再修改可调参数
- **WHEN** 用户在有效会话中完成真实几何观察，随后对象或共享依赖修订推进
- **THEN** 重新检查时旧证据不可继续完成父任务，未经重新授权不得复用上次会话身份

### Requirement: 新建基体必须绑定本次真实创建的资源

系统 MUST 只在有效独占授权下按明确尺寸和位置创建几何，MUST 返回新建对象、网格的身份和真实求值。受信调用以外 MUST NOT 接受调用者自报的资源归属或写权限。

#### Scenario: 空场景中从长方体进入可调修改
- **WHEN** 已启用基体创建并明确输入尺寸
- **THEN** 得到可用于后续修改的初始对象引用与对应网格，旧对象修订不被篡改，失败时只清理本次创建的内容

### Requirement: 纯计算程序接入后必须位于原运行时各层之上

1.1 的四层是接入纯计算前的基线。引入 1.34 的固定计算程序后，系统 MUST 仅将 `pure_modeling` 添加为最上层。原四层的相对顺序以及应用域互相隔离、唯一内部建模域和未放宽的 `exhaustive_ignores` MUST 保持。计算程序 MUST NOT 成为公开可寻址模块。

#### Scenario: 审计当前安装中的计算入口
- **WHEN** 同一安装包含纯计算程序及建模内核
- **THEN** 三套分层检查均验证精确五层，同时禁止下层反向导入计算程序。只读计算不注册 Blender 场景动作。

### Requirement: 已迁移能力只能通过匹配执行条件的入口对外提供

系统 MUST 由统一声明生成动作和帮助，并按真实实现、已启用分片和调用者权限选择路径。纯计算 MUST 不使用 Blender 会话或伪造场景引用。建模写 MUST 按实际作用范围保护资源，创建、复制和合并须核对全部身份。

#### Scenario: 在同一工具使用独立计算、立即写和可调效果
- **WHEN** 用户显式开启相应分片且真实实现就绪
- **THEN** 计算不申请写租约，立即几何与可调效果具有不同持久性和可核实的回执；关闭分片后不得从替代路径继续调用

### Requirement: 质量证据必须进入真实交付判定

系统 MUST 使用可信评估档案和当前来源判定交付。系统 MUST NOT 由任务卡完成、单次观察、旧缓存或模型声明推导交付通过。

#### Scenario: 证据过期或评估覆盖不足
- **WHEN** 当前对象修订已改变、可信来源消失、规则不匹配或评估只覆盖部分要求
- **THEN** 交付保持阻断，保留可解释的历史与原因，不能追加自授的例外

### Requirement: 逐项迁移与授权控制

系统 MUST 区分第一方实际调用、已验证替代、待核对和互补保留，MUST NOT 在缺少所需真实批准时变更旧入口的退役状态。

#### Scenario: 旧接口仍有未迁移的使用者
- **WHEN** 同一功能存在正式入口但缺少逐项对照、调用方迁移或批准
- **THEN** 清单中给出缺口，不以生成声明充当退役决议

### Requirement: 正式首方配方继承受保护调用的独占授权

首方建模配方在显式启用后 MUST 绑定正式 Gateway 验证后的当前会话和独占写入范围。系统 MUST NOT 把未经核实的参数或授权缺失当成可退回旧自动固化的条件。

#### Scenario: 复用旧计划名创建可编辑白模
- **WHEN** 启用相应切片并用有权的真实会话调用首方白模配方
- **THEN** 原公开名称继续可用，可调步骤保留修改器；越权、无关联、缺件或失败时不再私自 apply
