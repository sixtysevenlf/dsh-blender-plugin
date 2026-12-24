# Spec Delta

## Purpose

通过现有 `blender_op` 把 TripoModule 的全部现行任务能力与必要的账户、状态、导入控制暴露给 Agent，使模型能发现并调用直接 API，同时不增加工具数量、不混淆只读与付费副作用，也不向 Agent 注入额外保存位置指令。

## ADDED Requirements

### Requirement: Tripo 算子从能力清单投影到现有工具面

Tripo 能力必须（SHALL）作为 `blender_op action=plan` 的新 `tripo` family 暴露，不得新增模型工具、addon 命令或让 Agent 直接组 HTTP 请求。任务型算子名由模块的官方能力清单投影为 `tripo_<capability>`；控制算子固定为 `tripo_status`、`tripo_catalog`、`tripo_balance`、`tripo_task_get`、`tripo_task_list`、`tripo_wait`、`tripo_import`。

#### Scenario: 目录可发现完整 Tripo 能力
- **WHEN** Agent 在 `blender_op` catalog 中查看 tripo family 或调用 `tripo_catalog`
- **THEN** 能看到上述控制算子以及清单中每个现行任务 capability 对应的 `tripo_*` 算子、模型与参数说明，包含 H/P 文本/图片/多视图、四边面/PBR、图像生成、模型/网格/动画后期处理和当前退役限制

#### Scenario: Tripo 没有新增模型工具或第二套生成入口
- **WHEN** 检查注册的模型工具、addon 命令与生成后的 `blender_op.op` 枚举
- **THEN** 模型工具仍恰为六个、addon 命令数不变，新出现的 Tripo 名字全部是 plan op；不存在让 Agent 直接填 URL/HTTP 方法的 Tripo 工具

#### Scenario: 退役或未知能力不被推荐
- **WHEN** 能力清单移除一个退役 capability/model 后运行生成器
- **THEN** catalog、op enum 与校验同步移除或拒绝它，调用旧名字得到可执行的结构化错误/最近邻建议而不是 HTTP 404

### Requirement: 只读 Tripo 控制算子不耗 credits

`tripo_status`、`tripo_catalog`、`tripo_balance`、`tripo_task_get`、`tripo_task_list` 与 `tripo_wait` 必须（SHALL）是只读、host-local、会话无关的算子，不创建任务、不写 Blender、不占写租约。它们只返回脱敏连接/余额/进度/任务视图；目录与状态查询离线可用，余额等需要认证的读取失败按模块错误返回。

#### Scenario: Blender 未连接也能发现和看进度
- **WHEN** 没有 attach 任何 Blender 会话时调用 `tripo_catalog`、`tripo_status`、`tripo_task_get` 或 `tripo_task_list`
- **THEN** 由 Gateway host-local 适配层响应并退出 0/结构化结果，不启动或查找 Blender，不产生 credits 消耗

#### Scenario: 状态和余额不含秘密
- **WHEN** 已连接或未连接时读取 `tripo_status`/`tripo_balance` 或模块错误
- **THEN** 返回 region、连接状态、余额/冻结 credits/币种或 `tripo_not_connected`，任何字段都不含 API key、Authorization 或原始上游敏感 headers

#### Scenario: 等待不变成第二个作业队列
- **WHEN** Agent 调用 `tripo_wait` 等待一个尚未完成的任务且达到有界 timeout
- **THEN** 返回该任务当前远端/本地状态与引用而非伪造完成；后台 reconciler 继续管理任务，算子不注册新的 job、不持有 Blender lease

### Requirement: 每个任务能力只有一个薄算子并复用模块校验

所有任务型算子必须（SHALL）只把 Agent 参数适配到 `TripoModule.submit`/任务接口，使用 manifest 中的 capability、模型和 options 语义；不得自行拼官方 URL、重写模型规则、复制轮询状态机或把 CLI 默认值当 API 默认值。四边面、PBR、纹理、多视图和后期处理均通过对应 capability 与参数组合暴露。

#### Scenario: 文本、图片和多视图生成调用同一模块入口
- **WHEN** Agent 分别调用 `tripo_text_to_model`、`tripo_image_to_model`、`tripo_multiview_to_model` 并给出合法模型/参数
- **THEN** 三个算子都经模块校验后提交对应 capability，返回稳定任务引用；P/H 模型选择、PBR/quad/纹理/多视图选项与官方字段对应，不出现算子自己拼的请求

#### Scenario: 后期处理接续已完成任务
- **WHEN** Agent 对已保存的 Tripo 任务产物调用 `tripo_texture_model`、`tripo_convert_model`、网格或动画处理算子
- **THEN** 算子把任务/产物引用交给模块解析输入，模块按已实现规则传 task_id 或重传本地备份；输出仍默认落当前工作区，后续任务有新的引用

#### Scenario: 模块领域错误保真透传
- **WHEN** 模块返回 `tripo_invalid_request`、`tripo_model_unsupported`、`tripo_insufficient_balance`、`tripo_output_expired`、`tripo_submission_uncertain` 或限流错误
- **THEN** 算子回执保留稳定 code、消息、可重试性与相关 task/字段证据，不改写成成功或通用 internal error，也不重新提交

### Requirement: 可计费创建必须有显式费用确认

所有会创建 Tripo 远端任务的算子必须（SHALL）在真正调用模块 `submit` 前要求调用参数 `confirm=true`。缺少或为 false 时仅返回规范化后的能力、模型/关键选项与将消耗 credits 的确认回执（建议 code `tripo_confirmation_required`），不发送创建请求、不冻结 credits；确认 true 时才提交一次并返回任务引用。确认回执本身不是任务。

#### Scenario: 未确认不扣费
- **WHEN** Agent 首次调用任一 `tripo_<capability>` 任务算子且没有 `confirm:true`
- **THEN** 调用完成参数/模型预检并返回 `tripo_confirmation_required` 及将提交的 capability/model/非敏感选项，模块创建调用数和远端 POST 数均为 0

#### Scenario: 确认后仅提交一次
- **WHEN** Agent 以同一合法参数附带 `confirm:true` 重试
- **THEN** 算子仅调用一次模块 `submit` 并返回 `queued` 任务引用与费用相关字段；若传输结果不确定则返回 `tripo_submission_uncertain`，不自动再次确认或重放

#### Scenario: 非法参数不进入确认流程
- **WHEN** 未确认的调用包含未知 capability、缺必填 model 或不兼容的 quad 组合
- **THEN** 返回对应的参数/模型错误而不是 `tripo_confirmation_required`，不会把不合法请求呈现为可确认

### Requirement: 可计费 Tripo 算子使用独立 host-effect 门类

会创建任务的 `tripo_*` 算子必须（SHALL）由声明式策略标记为 `hostEffectOps` 并在 Gateway/host 共享投影中消费：不要求 Blender GUI 会话、不附加 `write_scope`、不获取/延长 Blender 写租约，但不得列入只读、`hostLocalOps` 只读或 `sessionFree` 只读集合。其费用确认与 secret guard 在 host 侧执行；普通 Blender 写 op 与只读 Tripo op 的原门禁不变。

#### Scenario: 无 Blender 会话的已确认提交可到达 host 模块
- **WHEN** 没有 attach 的 GUI/虚拟 GUI 会话，Agent 调用一个合法且 `confirm:true` 的 `tripo_text_to_model`
- **THEN** `/plan` 不返回 `session_unavailable`、不申请写租约，请求到达 host-effect adapter 与模块，按正常提交/上游错误返回

#### Scenario: host-effect 不被策略误判为只读
- **WHEN** 检查生成的 op policy、Gateway 门控与 host `planRequestBody` 对 `tripo_text_to_model` 等提交算子的判定
- **THEN** readOnly=false、needsSession=false、无 write_scope/lease，但属于独立的 host-effect 集合且仍需 `confirm:true`；未确认调用到达 adapter 后也只返回确认回执，不发网络 POST

#### Scenario: 原有只读与写门禁不回归
- **WHEN** 以同样方式调用 `vision_analyze`、`tripo_task_get` 或普通 `audit_mesh`/Blender 写 op
- **THEN** 前两者仍按只读 host-local 无需会话与租约，普通 Blender 写 op 仍要求会话/授权/租约，不会因为名称相近或 host-effect 新分类被绕过

### Requirement: Tripo 导入是受限的普通 Blender 写算子

`tripo_import` 必须（SHALL）是要求 ready Blender 会话与写授权的普通 Blender 写 op，只接受本模块任务记录中已 `stored` 的产物引用与可选 artifact role，由既有 Blender 导入路径把本地文件载入场景。不得接受任意 URL、凭据或未经模块登记的文件路径，不得在导入算子内调用 Tripo 创建任务或重新下载到模型库。

#### Scenario: 无会话或未授权时不改场景
- **WHEN** 没有 ready 会话或未取得写 grant 时调用 `tripo_import`
- **THEN** 按既有会话/写门返回结构化拒绝，Tripo 任务、工作区文件和 Blender 场景均不改变

#### Scenario: 只导入已落盘的任务产物
- **WHEN** 对一个 `stored` 任务产物角色调用 `tripo_import`
- **THEN** 算子从模块记录解析本地路径并调用既有导入实现，成功后报告对象/集合等实际产物；对任意外部路径、远端 URL、`download_failed`/`expired` 引用返回 `tripo_artifact_unavailable` 或 `tripo_invalid_request`，不读取网络

### Requirement: Tripo 算子不改变保存位置提示或扩展模型库

Tripo 算子必须（SHALL）沿用模块默认工作区落盘，不在算子描述、错误、catalog guidance、skill 或 system/persona/preset 中增加“请保存到工作区”等指令；不得暴露模型库/云资产列表/选择 mention 或缩略图算子，也不得把 `tripo_task_list` 变成远端账户模型浏览。

#### Scenario: 安装算子不注入额外提示
- **WHEN** 生成 Tripo family 元数据并检查 Agent prompt、skills、presets 与 catalog guidance 的差异
- **THEN** 只有普通算子发现/参数说明，没有额外保存位置提示词、persona/skill/preset 修改，也没有 asset/library/cloud-history 类 Tripo op

#### Scenario: 任务查询只反映本地已有任务
- **WHEN** 用户另一个 API key 或 Tripo Studio 网页端已有模型，但本插件从未创建它们
- **THEN** `tripo_task_list` 不声称能枚举它们，也不调用 usage history 伪装成云端模型库；它只返回本模块持久记录的任务元数据
