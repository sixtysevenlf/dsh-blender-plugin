# 高风险缺陷分类策略 v1

> 状态：**approved / reviewed**，稳定版本 `high-risk-v1`。本策略按开发者明确内容验收记录发布为 6.4 的开发依据；范围仅限五类规则及对应正文，不含任何豁免或其它政策，不实现或开启 6.4 高风险门，不改变功能旗标，技术任务勾选仍由主代理与开发者处理。

关联：[策略数据 fixture](../../tests/fixtures/modeling/high-risk-v1.json) · [结构与状态测试](../../tests/unit/python/test_modeling_high_risk_policy.py) · [评估规范](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-evaluation/spec.md) · [交付门如何复核证据与例外](evaluation-guide.md) · [接口冻结草案](interface-freeze-v1.md) · [任务 6.0](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)

## 批准记录与版本

| 项 | 值 |
| --- | --- |
| 稳定规则版本 | `high-risk-v1` |
| 状态 / 稳定性 | `approved` / `reviewed` |
| 批准人 | 开发者 `sixtysevenlf` |
| 批准日期 | `2026-12-28` |
| 事件引用 | `ask_91a659912f7cbe496e80adef` |
| 原话 | “批准这五类规则和对应正文” |
| 用途 | 作为 6.4 的开发依据 |
| 批准范围 | **仅限这五类规则及对应正文**（`high-risk-v1`） |
| 不含 | 任何豁免或其它政策 |
| 个别风险豁免 | **不适用**。本批准不得用作任何个别风险豁免；每个高风险 finding 仍须修复，或取得宿主从真实用户事件签发的有效 `HumanDecisionRef` 后按该绑定范围放行并持续披露 |
| 任务勾选 | 仍由主代理与开发者处理，本记录不代勾（`task_checked=false`） |
| 记录可替换性 | Agent 自报、普通文本、工具参数或模型自述不得替换本记录 |

### 原草案来源记录

| 项 | 值 |
| --- | --- |
| 原草案版本 | `high-risk-v1.draft.1` |
| 草案正文 SHA-256 | `740492E9601027CC47C5278868DC2FB647EE24A794CF6964EBF5EAF49775DF8A` |
| 原策略 JSON SHA-256 | `70D65FFA77287D407BFCAE06901242067015FC4272E99046091E105313451557` |
| 原草案临时暂存路径 | `temp/test-artifacts/skills/blender-modeling/references/rules/high-risk-v1.md` |
| 原字节保存路径 | `local-workspace/risk-approval/high-risk-v1-original.md` |

五类政策正文语义保持原样；已登记稳定版本 `high-risk-v1`、开发者批准记录、明确边界与来源摘要。最终技能正文已发布到 `skills/blender-modeling/references/rules/high-risk-v1.md`，按 `kind: method` 经 2.2 目录白名单登记（`stability: reviewed`，仅保留版本与已审阅标志，不包含审批人、事件引用或审批原话）；知识目录短索引位于 `references/foundation/README.md`。

## 分类原则

1. 只按**明确用途**与**可观察求值证据**分类，不按审美、风格或主观印象打分。
2. 观察事实使用精确布尔或拓扑事实；**不自造阈值**，不把面数、比例或未校准指标写成硬门槛。
3. 合理开放边界、普通极点、四边面比例与风格化法线**不得普遍判为高风险**。
4. 高风险必须修复，或取得宿主从真实用户事件签发的有效 `HumanDecisionRef`；Agent 自标、普通文本、预算或 main 自述均不构成接受。
5. 未知、规则缺失或覆盖不足**单列 `degraded`**，不能当作低风险或可豁免项。

## 高风险类别

| id | 标题 | 适用性 | 可观察判定与定位证据 | 反例（不判高风险） | 依据 | 归属 |
| --- | --- | --- | --- | --- | --- | --- |
| `non-finite-coordinates` | 求值几何含非有限坐标 | 任何需读取、测量、导出或交付求值几何的任务；不要求额外承诺 | 完整修改器与节点栈求值后的任一顶点坐标分量为 NaN 或 ±Inf；定位到资源引用、顶点索引与坐标分量 | 有限坐标的低模轮廓折线或风格化着色；仅观察基础网格且 live 栈未求值属 `degraded` | 非有限坐标使测量、导出与后续求值不可用；评估规范要求高风险不得被自标例外或预算掩盖 | P 线评估提取（6.2/6.3）；规则由建模评估领域负责人维护 |
| `evaluation-unavailable` | 完整求值栈无法求值 | 需要完整求值产物进行测量、验收或交付的任务 | 求值时依赖或求值器报错，或未产生所求求值几何（区别于覆盖缺口）；定位到资源引用、修订与错误码或失败位置 | 规则未实现或仅取得基础网格属覆盖不足 `degraded`；普通网格面数较高属风格或预算事实 | 验收读取完整求值栈并与资源版本绑定；无法求值则无法核对或交付，必须阻断而非假报通过 | P 线评估提取（6.2/6.3）；规则由建模评估领域负责人维护 |
| `watertight-printability-promise-violated` | 违背明示水密或打印性承诺 | **仅当**任务要求明确承诺水密实体、可 3D 打印或可制造封闭交付件 | 完整求值交付件存在边界边或非流形边（任何非零数量均记录为精确观察事实）；定位到边索引与端点坐标 | 展示用开放布片、未封闭中间态、明确保留开口的壳体；普通极点、四边面比例或面数高低 | 违背任务明示的水密或打印性承诺会使封闭实体或制造交付不可用；评估规范要求高风险须修复或真实用户接受 | P 线评估提取（6.2/6.3）；规则由建模评估领域负责人维护 |
| `inconsistent-solid-orientation` | 明示封闭实体的面朝向不一致 | **仅当**任务要求明确承诺水密实体、可 3D 打印或可制造封闭实体 | 明示封闭实体或打印件的完整求值网格中，相邻面共享边朝向不一致，内外关系不成立；定位到共享边与相邻面索引 | 开放布片法线朝向、双面显示材质、风格化自定义法线或着色偏好；未明示封闭实体承诺 | 封闭实体或打印件需要一致的内外朝向才能可靠切片与制造；评估规范列出严重法线错误为高风险示例 | P 线评估提取（6.2/6.3）；规则由建模评估领域负责人维护 |
| `unusable-evaluated-geometry` | 所求交付几何为空或全部退化 | 任务要求交付非空可用网格或实体几何；明确只要空对象、占位或非几何产物时不适用 | 完整求值后的所求交付件面数为零或顶点数为零；或所有面面积均为零；定位到资源引用、求值统计、面索引与顶点坐标 | 低面数但面面积非零的简化模型；单个退化面或局部松散元素应先作为客观事实按语境处理，不自动升级 | 空或全退化几何无法用于后续测量、渲染或制造交付；评估规范要求严重损坏交付可用性的问题标为高风险 | P 线评估提取（6.2/6.3）；规则由建模评估领域负责人维护 |

每个类别的 `version` 与 fixture 的 `rule_version` 一致，均为 `high-risk-v1`。每个类别的处置均为 `high_risk_block`：先修复；否则仅在取得绑定当前几何指纹与规则版本的有效 `HumanDecisionRef` 后按该范围放行，并持续披露原 finding、风险与接受引用。

## 一般风格事实与未知覆盖

- **一般风格事实**：处置为 `not_high_risk`。包括普通极点分布、四边面与三角面比例、未承诺水密或打印时的合理开放边界、低模轮廓折线、风格化着色或法线偏好、面数高低与预算取舍。它们保留为客观事实供语境判断，不得仅凭这些事实普遍判为高风险，也不用自造阈值定罪。
- **未知或覆盖不足**：处置为 `degraded`，`is_low_risk` 与 `waivable` 均为 `false`。规则缺失、检查未实现或仅取得基础网格时必须说明缺口；不得把未知当作低风险，不得由 Agent 自标例外或预算豁免，也不得据此报告全面 `pass`。

## 归属、版本与变更流程

| 项 | 约定 |
| --- | --- |
| 规则归属 | 建模评估领域负责人（P 线 evaluation） |
| 交付策略 | 版本化交付策略；稳定版本 `high-risk-v1` |
| 观察提取归属 | P 线求值观察提取（6.2/6.3） |
| 门消费归属 | 6.4 高风险门只消费已批准的规则版本，不私改分类 |
| 变更流程 | 改类必须评审、递增 `rule_version`，并同步 fixture、本文与 `tests/unit/python/test_modeling_high_risk_policy.py` |
| 内容验收 | 本次已记录开发者对五类规则及对应正文的明确内容验收；后续改类、范围外内容或再次发布仍须开发者明确内容验收并记录授权 |

## 测试与实现边界

- 本地测试严格固定批准记录（批准人、日期、事件引用、原话、用途、边界）、稳定版本 `high-risk-v1`、五类分类的规范化摘要与参数、原草案版本与摘要，防止版本或分类漂移，并验证批准不可作为个别豁免、真实记录不可被自报替换。
- 2.2 目录在冻结的三个 kind 内，仅允许 `references/rules/high-risk-v1.md` 与后续 `budget-calibration.md` 以现有 `method` 类型登记；`high-risk-v1.md` 已发布并在 `references/foundation/README.md` 增加短索引，未新增第 4 个 kind、未改冻结哈希、未放宽未知目录；`budget-calibration.md` 当前不存在，未伪造导航。
- 本次未写高风险门代码（6.4），不签发或消费 `DecisionGrant` / `HumanDecisionRef`，不调整功能旗标或历史断言；原草案原字节保留在 `local-workspace/risk-approval/high-risk-v1-original.md`。

## 独立安装态策略打包（任务 1.12）

独立安装后包内没有 `tests/`，交付策略不再从源仓库 fixture 读取；构建阶段把脱敏批准锚、已批准规则数据与五类分类正文写入 `lib/modeling/evaluation-policy-v1.json`，作为唯一可加载的已批准策略来源：

- 脱敏批准锚位于 [`config/modeling-policy-approval-v1.json`](../../config/modeling-policy-approval-v1.json)，只保留批准日期 `2026-12-28`、来源类型 `developer-explicit-content-acceptance`、用户消息摘要与三项规范摘要；不包含批准人账号、事件标识、原话或工作目录。
- 构建入口 [`scripts/build-modeling-policy.mjs`](../../scripts/build-modeling-policy.mjs) 在每次构建开始时先删除旧输出，再校验批准锚、规则包摘要、高风险分类摘要与完整批准记录；任一源缺失、被改写或批准记录缺失都会失败退出，不留下可供打包的旧产物。
- 运行时 [`approved_policy.py`](../../blender/python/dsh_blender_runtime/modeling/evaluation/approved_policy.py) 只从包根固定位置加载，不接受调用方传入的路径、信任开关或授权布尔值；缺失策略、批准锚／规则／分类摘要不符、版本过期或字段被改写均以 `EvaluationValidationError` 失败关闭。开发仓库仍从源 fixture 加载并校验完整批准记录；独立安装目录没有 `pyproject.toml`，只使用包内已批准策略，不读取 cwd、源仓库或网络。
- 打包策略的独立安装、隔离 Python 与 Blender 加载、篡改／删除失败关闭由 [`test_modeling_packaged_policy.py`](../../tests/integration/python/test_modeling_packaged_policy.py) 覆盖。
