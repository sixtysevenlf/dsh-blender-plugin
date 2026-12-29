# 建模评估与交付门使用说明（6.10）

本说明对应[任务 6.10](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)：把已封存的评估结果、例外声明与可信人工决定汇总成**只读结构化交付门聚合**，供只读投影与后续调用方消费。它不写账本、不自动完成任务、不放宽既有 `gate_deliver`，也不新增 `pass_with_risk` 绕过三态。

相关契约：[高风险缺陷分类策略 v1](high-risk-policy.md) · [高风险分类 fixture](../../tests/fixtures/modeling/high-risk-v1.json) · [规则包 fixture](../../tests/fixtures/modeling/evaluation-rules-v1.json) · [可信决定契约 fixture](../../tests/fixtures/modeling/human-decision-contract.json) · [交付聚合实现](../../src/modeling/tasks/delivery-gate.ts) · [评估判定转换](../../src/modeling/tasks/evaluation-delivery.ts) · [交付上下文提供器](../../src/modeling/tasks/delivery-provider.ts) · [评估运行时](../../src/modeling/tasks/evaluation-runtime.ts) · [投影实现](../../src/modeling/tasks/projection.ts) · [单元测试](../../tests/unit/js/modeling/delivery-gate.test.ts) · [评估交付单测](../../tests/unit/js/modeling/evaluation-delivery.test.ts) · [联合夹具](../../tests/integration/js/modeling/delivery-runtime.test.ts)。

## Alpha 3 现场复核流程

1. 在验收前明确对象和判据。让 `gate_plan` 接收同一个 `spec`，例如 `{"scope":{"objects":["Body","Lid"]},"gates":[{"id":"mesh","op":"audit_mesh","args":{"objects":["Body","Lid"]},"pass_if":"clean == True"}]}`。保存计划原样返回的 `scope_lock`，检查 `scope_audit`。复查时用原 `spec` 和原锁调用 `gate_run` 或 `gate_deliver`。若从 50 件筛到 40 件，列出原始失败项并重测全部 50 件。`exceptions` 中的对象、理由 `reason`、证据 `evidence` 和来源 `source` 只说明例外，无法授予审批。范围锁能核对同一份计划，不能识别调用者丢掉原锁后另起的独立计划。
2. 固定相机、分辨率、参考裁框和阈值，用 `visualreport_report` 同时提交 `ref`、当前 `render` 和上版 `before`。用 `registration={"max_shift_px":8}` 允许小幅整数平移，上限 48 像素。一起查看 `raw_metrics`、`metrics`、偏移、缺失与多余像素、`views[].localization` 及 `iteration.summary`。根据最差区域修正几何后同条件重测。混合变化、无变化或无法比较时如实记录。
3. 提前留出检查视角。若参考图左半为正面、右半为侧面，各 180×150 像素，可用 `ref_box_px=[0,0,180,150]` 和 `review={"fitting_views":["render"],"declared_check_views":["side"],"check_views":[{"name":"side","path":"D:/Blender/side.png","ref_box_px":[180,0,360,150]}]}` 检查独立侧视图。缺少视角、复用图或声明和实测不符时检查 `review.coverage` 与 `review.independence`。单 Agent 只能做客观自检，无法证明此前未看过这张图，也不能替代真人盲评。以 `verdict` 判断质量，`ok` 仅说明报告是否成功生成。
4. 文件定稿时从可信产出记录固定预期清单，交付前重新读取。OBJ/STL 导出使用 `deliver_verify(path_or_dir=交付目录,manifest=本次清单路径)`，连同 OBJ 引用的 MTL 一起核实。其他格式用 `deliver_verify(path_or_dir=交付目录,required_files=预期清单)`，清单中每一项均为 `{"path":"预览/front.png","bytes":正整数字节数,"sha256":"64 位十六进制摘要"}` 这种结构。可同时列出 `.blend`、`.glb`、`.fbx`、图片和报告。只传目录内相对路径，勿与显式 `manifest` 混用。逐项看 `consistency` 和 `rejected`。清单遗漏的文件不在这次证明范围，重算一份清单覆盖旧预期也无法发现替换。
5. 另有校验命令时要读取其真实退出状态。可经 `external_checks` 留下诊断，例如 `[{"name":"final-check","status":"failed","exit_code":1}]`。该入口不执行命令。超时、非零、缺失结果和手填成功都不能作为通过证据。核对文件成功只说明本次比对一致，模型质量、人工决定和发布授权仍要单独确认。

## 1. 职责与边界

- **6.0** 已批准 `high-risk-v1` 五类高风险分类；交付聚合只消费该稳定版本，不私改分类或阈值。改类必须评审、递增规则版本并同步批准 fixture。
- **6.1／6.4** 负责 Observation、Coverage、Verdict、例外声明与 DecisionGrant 验证语义；本模块在 Host 侧对账本证据与当前状态重新复查，不把模型自报的 `confirmed`／`accepted`／`user_accepted` 等布尔当真实来源。
- **6.8** 规则包提供版本与显式待校准空位；本模块要求每条评估记录声明并匹配当前规则版本 `expectedRuleVersion`，未知或缺失按 fail closed 处理。
- **3.8** 投影保持既有树、验收摘要、状态、阻塞、证据归属、过期／重开事件与 `summary` 字段不变，只在任务节点增加 `delivery`，在快照增加 `deliveryGate` 只读汇总。
- **3.14** 可信用户决定服务是唯一签发方；交付聚合只接受真实 `VerifiedHumanDecisionReference`（由 `isVerifiedHumanDecisionReference` 识别）或经 `verifyDecisionGrant` 实际验证的 RS256 DecisionGrant 尝试。
- **评估与账本**已接入受监督的 `modeling_evaluate` 只读动作。提交证据、检查任务和完成任务时，Host 在当前真实调用权限内重新核对目标、依赖、验收版本和规则。1.31 起，`evaluation-delivery.ts` 把已核验的判定 bundle 映射为 `DeliveryEvaluationRecord`，`delivery-provider.ts` 汇总成只读 `DeliveryProjectionContext`，`read-api.ts` 将其传入 `buildProjectionSnapshot`；`createEvaluationRuntime` 的 `resolver.providerFor`／`deliveryFor` 只在真实会话根与当前 epoch 内提供新鲜来源。只读面板不得借用旧 exec 或伪造 owner：拿不到实时来源时，证据区分“未核验”（`evidence-missing`／无交付上下文）与“已失效”（`resource-unavailable`／`rule-version`），交付门保持 `blocked` 且仍显示已记录的 finding 与覆盖缺口；换源、跨根、跨 profile、任务重新打开与撤销均拒绝沿用旧通过。

不在本任务范围：修改 Python 评估器、DNN 分级模型、账本写动作、`gate_deliver` 实现、自动完成或切换正式推荐。

## 2. 可消费的输入契约

`aggregateDeliveryGate(input)` 是纯函数入口；`DeliveryGateInput` 字段：

| 字段 | 说明 |
| --- | --- |
| `task` | `taskId`、可选 `sessionId`、当前 `acceptanceVersion` 与可选 `requirements`；默认 `requiresEvaluatedGeometry: true`、`requiresWatertightOrPrintable: false`、`requiresNonemptyDeliverable: true`、`scope: null` |
| `expectedRuleVersion` | 当前有效评估规则版本；缺失即 `delivery-context-missing`，不得通过 |
| `highRiskPolicy` | 默认 `APPROVED_HIGH_RISK_V1`（`high-risk-v1`） |
| `currentResources` | 当前资源修订表 `resourceId -> revision` 或 `ResourceStamp`；逐条核对评估记录与账本证据资源戳 |
| `evaluations` | 结构化评估记录数组，每条须绑定账本证据 id 与摘要 |
| `ledgerEvidence` | 当前任务账本证据（`DerivedEvidence` 形状）；用于核对 id、digest、freshness、验收版本、规则版本、覆盖与资源 |
| `decisions` | 可信决定来源 `source`、`now`、`verifiedReferences` 与／或按 findingId 索引的 `attempts` |
| `stage` | `final`（默认）或 `intermediate`；仅非高风险待确认声明在中间阶段可 deferred |
| `optionalEvidence` | 可选截图等软规范证据数量；缺失只记录 `required: false`，不阻断 |
| `sanitizeText` | 可选输出脱敏函数；投影传入既有 `redactProjectionText` |

结构化评估记录（`DeliveryEvaluationRecord`）字段：`evidenceId`、`digest`、`taskId`、`acceptanceVersion`、`ruleVersion`、`highRiskRuleVersion`、`geometrySha256`、`resources`、`coverage`、`verdict`、`requiredRules`、`requiredCoverage?`、`results`、`findings`、`declarations?`。每条 `results` 含 `ruleId`、`outcome`、`coverage`、`findings`；finding 含 `findingId`、`ruleId`、`code`、`message`、`locator { kind, data }`；声明含 `findingId`、`locator`、`reason`、`impact`、`stage`、`revisions`、`ruleVersion`、`geometrySha256`。

### 2.1 逐项复查与 fail closed

1. **账本绑定**：`evidenceId` 必须存在于 `ledgerEvidence` 且 `digest` 一致，资源戳集合一致；缺失或摘要不符记 `evidence-binding-mismatch`。
2. **新鲜度**：账本证据必须 `fresh: true` 且无 `staleReasons`；过期记 `evidence-stale` 并保留原始过期原因。即使记录自称 pass，当前有效结论也降为 `degraded`，不得显示干净通过。
3. **当前验收版本**：记录、账本证据与任务当前 `acceptanceVersion` 必须一致，否则 `acceptance-version-mismatch`。
4. **规则版本**：记录与账本证据必须等于 `expectedRuleVersion`，且 `highRiskRuleVersion` 等于当前高风险策略版本；否则 `rule-version-mismatch`／`high-risk-version-mismatch`。
5. **资源**：每条资源戳按当前 `currentResources` 核对 revision，若双方给出 kind／generation 也一并核对；缺失 `resource-unavailable`，不一致 `resource-revision-mismatch`。
6. **覆盖**：记录与账本证据覆盖必须为 `complete`；缺口进入 `coverageGaps` 并记 `coverage-incomplete`／`coverage-degraded`。`requiredRules` 与 `requiredCoverage` 逐项核对，缺项记 `required-rule-missing`／`required-coverage-missing`。
7. **原始 verdict 不轻信**：按 `results`、`findings`、覆盖与必需项重新计算记录 verdict；与记录自带 `verdict` 不符记 `verdict-mismatch`；规则结果与 findings／覆盖不自洽记 `evaluation-invalid`；同规则冲突结果记 `rule-conflict`。`evaluations` 为空或上下文缺失时状态为 `blocked`、`verdictState` 为 `unavailable`。
8. **未知证据**：未知 finding code 不当作低风险，记 `classification-unknown` 并阻断；未匹配声明只展示，不豁免任何 finding。

### 2.2 高风险分类与真实接受来源

按 `high-risk-v1` 五类分类（`non-finite-coordinates`、`evaluation-unavailable`、`watertight-printability-promise-violated`、`inconsistent-solid-orientation`、`unusable-evaluated-geometry`）及事实 code 归类：

- 承诺型类别仅在 `requiresWatertightOrPrintable: true` 时适用；不承诺水密时，对应 finding 为 `not_high_risk`，仍需声明或修复，不得当作不存在。
- 非承诺型按 `requiresEvaluatedGeometry` 或 `requiresNonemptyDeliverable` 适用；适用时为 `high_risk`。
- 高风险必须有可信来源且绑定当前 `sessionId`、`taskId`、`findingId`、`geometrySha256`、`highRiskRuleVersion`、`scope` 且未过期的决定：
  - `decisions.source.status` 必须为 `available`，否则 `decision-source-unavailable`；
  - `verifiedReferences` 中仅接受 `isVerifiedHumanDecisionReference` 为真的真实对象，普通对象、伪造布尔或仅账本 `decision/referenced` 引用均不接受（`decision-untrusted`）；
  - `attempts[findingId]` 必须通过 `verifyDecisionGrant` 的 RS256 签名、请求摘要、完整绑定与有效期检查，且 sidecar 元数据与 claims 一致；失败记 `decision-invalid`／`decision-unavailable`；
  - 绑定不符记 `decision-binding-mismatch`，过期记 `decision-expired`。
- **接受不等于干净通过**：即使高风险已由有效决定接受，原 finding、`risk: high_risk`、`accepted: true`、接受来源与 `riskDisclosure` 始终保留；`verdictState` 仍为原始 `fail`，`clean` 固定为 `false`，仅 `status` 可按规则放行为 `released`。未接受时 `blocked: true` 且 `high-risk-unaccepted`。

### 2.3 声明、三态与软规范

- 非高风险 finding 的声明若位置、资源修订、规则版本或几何指纹任一变化即 `stale`，记 `exception-stale` 并阻断；`declared_pending` 在最终阶段阻断（`declaration-pending`），仅在 `intermediate` 可 `deferred`；无声明记 `finding-unresolved`。
- 高风险 finding 不接受声明代替可信决定。
- 输出状态固定三态：`blocked`／`deferred`／`released`；`verdictState` 固定 `pass`／`fail`／`degraded`／`unavailable`。仅当 `status === 'released' && verdictState === 'pass'` 且无 finding、无覆盖缺口、无阻断时 `clean === true`。
- 截图／图片是软规范：`optionalEvidence.images.missing` 可报告，但固定 `required: false`、`effect: 'not-required'`，不进入阻断原因，不因缺图误拦证据充分的任务；同时有图也绝不由图片本身产生 pass。

## 3. 示例输出

以下为高风险 finding 已由真实可信引用接受时的结构（`released` 但 `clean: false`、`verdictState: fail`，原 finding 与风险披露保留）：

```json
{
  "schemaVersion": 1,
  "taskId": "wheel",
  "acceptanceVersion": 2,
  "status": "released",
  "clean": false,
  "verdictState": "fail",
  "ruleVersion": "evaluation-rules-v1",
  "highRiskRuleVersion": "high-risk-v1",
  "reasons": ["high-risk-accepted"],
  "rules": [
    {
      "ruleId": "coverage-required",
      "outcome": "pass",
      "required": true,
      "coverage": { "status": "complete", "covered": ["evaluated-topology"], "gaps": [] },
      "findings": []
    },
    {
      "ruleId": "evaluated-view-required",
      "outcome": "fail",
      "required": true,
      "coverage": { "status": "complete", "covered": ["evaluated-topology"], "gaps": [] },
      "findings": [
        {
          "findingId": "finding-1",
          "ruleId": "evaluated-view-required",
          "code": "non-finite-coordinates",
          "message": "求值顶点包含非有限坐标",
          "locator": { "kind": "vertex", "data": { "index": 3, "axis": "x" } }
        }
      ]
    }
  ],
  "requiredRules": ["coverage-required", "evaluated-view-required"],
  "missingRules": [],
  "missingCoverage": [],
  "coverage": { "status": "complete", "covered": ["evaluated-topology"], "gaps": [] },
  "coverageGaps": [],
  "findings": [
    {
      "findingId": "finding-1",
      "ruleId": "evaluated-view-required",
      "code": "non-finite-coordinates",
      "message": "求值顶点包含非有限坐标",
      "locator": { "kind": "vertex", "data": { "index": 3, "axis": "x" } },
      "risk": "high_risk",
      "categoryId": "non-finite-coordinates",
      "applicable": true,
      "declaration": null,
      "accepted": true,
      "acceptance": {
        "decisionId": "decision-finding-1",
        "originEvent": "user-event-finding-1",
        "userId": "user-1",
        "sessionId": "root-session-1",
        "taskId": "wheel",
        "scope": "delivery:wheel",
        "geometrySha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "ruleVersion": "high-risk-v1",
        "expiresAt": 1800003600,
        "verifiedBy": "verified-reference"
      },
      "blocked": false,
      "deferred": false,
      "reasons": ["high-risk-accepted"],
      "riskDisclosure": "original-high-risk-finding-retained; high-risk accepted by verified decision decision-finding-1"
    }
  ],
  "declarations": [],
  "decisionSource": { "status": "available", "target": "web", "reason": "verified-host-source" },
  "decisionErrors": [],
  "evidence": { "ledgerIds": ["ev-eval-1"], "usedIds": ["ev-eval-1"], "staleIds": [] },
  "optionalEvidence": {
    "images": { "present": 0, "missing": true, "required": false, "effect": "not-required" }
  },
  "geometrySha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

无数据（例如投影未收到 `delivery` 上下文）时输出 `status: "blocked"`、`clean: false`、`verdictState: "unavailable"`，原因至少含 `delivery-context-missing` 与 `delivery-evidence-missing`；不会显示干净通过。

## 4. 投影接入与后续调用界面

`buildProjectionSnapshot(derived, scope, options?)` 新增可选参数 `ProjectionBuildOptions = { delivery?: DeliveryProjectionContext }`：

```ts
const snapshot = buildProjectionSnapshot(derived, scope, {
  delivery: {
    expectedRuleVersion: 'evaluation-rules-v1',
    evaluationsByTask: { 'wheel': [evaluationRecord] },
    requirementsByTask: { 'wheel': { requiresWatertightOrPrintable: true, scope: 'delivery:wheel' } },
    decisions: { source, now, verifiedReferences },
    stage: 'final',
  },
})
```

- 任务节点新增 `delivery`（完整结构化聚合），快照新增 `deliveryGate`（`status`、`clean`、任务计数与汇总原因）。既有 `summary`、树、游标、只读语义与事件序列保持不变。
- `readTaskProjection` 只消费获得授权的只读上下文：请求新增可选 `delivery`，原样传给 `buildProjectionSnapshot(derived, scope, { delivery })`；只读传输经同一已登记作用域的 `resolver.deliveryFor` 获取上下文。模型的调用回执、任务里的字符串引用和上一次缓存均不能充当实时修订来源。缺少当前评估或人工决定时，交付门保留 `blocked` 或 `unavailable`。
- 只读快照继续保留任务节点 `delivery` 与快照 `deliveryGate`；任务范围裁剪时 `deliveryGate` 按裁剪后的子树重算，避免把其它任务的汇总带入。
- 受监督评估自身报告 `blocked`／`deferred` 时，即使载荷看似完整，交付门也会保留 `evaluation-delivery-blocked`／`evaluation-delivery-deferred` 原因，不能显示干净通过。
- 宿主把受监督的评估记录汇入 `DeliveryProjectionContext`，逐项比对验收版本、规则、资源修订和账本 `EvidenceRecord.id/digest`。同一任务存在多份评估时，有效记录仍可查看。任一记录缺少来源或解析失败都会分别以 `evaluation-source-missing` 或 `evaluation-invalid` 阻断交付。账本 `ref`、旧快照和模型自报的决定都不能代替当前证明。
- 任务完成操作会用当前调用身份重新核验。只读侧栏展示上次真实核验，断开连接后只保留历史显示。没有可核验的人工决定时，高风险缺陷仍阻断交付。原有 `gate_deliver` 继续独立检查。

### 真实求值和账本操作

在 `0.4.0-alpha.2` 的目标 profile 同时开启 `4.1`、`4.2`、`3.6`、`3.7`、`4.9`、`4.10`、`6.9`。使用当前会话与已有对象的真实引用。以下函数在 PTC 中接收已核对的会话、任务和目标。

```js
async function recordGeometry(session, task, target) {
  const input = { task_id: task.id, acceptance_version: task.acceptance_version }
  const result = await tools.blender_op({
    op: 'modeling_evaluate', session_id: session, modeling: { target, ...input },
  })
  if (!result.ok) return result.failure
  const { evidence, verdict, delivery, coverage } = result.domain.evaluation
  if (!evidence) return { verdict, delivery, coverage }
  const saved = await tools.blender_op({
    op: 'modeling_task_evidence', modeling: { ...input, evidence },
  })
  return { saved: saved.ok, verdict, delivery, coverage, evidence_id: evidence.id }
}
```

这里登记的证据仅说明几何已取样。即使 `saved` 为真，`verdict` 仍可能为 `degraded`，`delivery` 仍可能为 `blocked`。主任务的最终交付必须另行核对所需检查与授权。
- 输出中的所有文本（finding message、locator 文本、声明理由等）经投影既有 `redactProjectionText` 脱敏，不把绝对路径或凭据带入只读快照。

## 5. 验证

```text
node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/delivery-gate.test.ts
node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/evaluation-delivery.test.ts
node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/delivery-runtime.test.ts
node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-projection.test.ts
node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-read-transport.test.ts
node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/evaluation_action.py
```

单元测试覆盖：无数据 fail closed、验收版本／规则版本／资源／覆盖逐项复查、账本绑定与摘要、规则冲突与伪造 verdict、批准高风险分类与未知 code、真实可信引用与 RS256 Grant、伪造布尔与未验证引用拒绝、接受后保留原 finding 与风险披露、声明最终阻断／中间 deferred／stale 阻断、软规范缺图不误阻、投影兼容与脱敏。

`evaluation-delivery.test.ts` 覆盖真实 Python 判定载荷到交付门记录的映射、缺失来源／几何指纹／结果／必需规则时失败关闭、受监督评估 blocked／deferred 不得干净通过、旧验收版本／错任务／旧资源／旧规则与过期账本证据阻断、真实用户决定接受与伪造／过期／错绑拒绝，以及几何观察与最终质量的区别。`delivery-runtime.test.ts` 用真实 `createEvaluationRuntime`、`createTaskInvokerBridge`、`registerModelingReadTransport`、临时 SQLite 账本和真实用户决定服务覆盖：完整有效证据经任务提交与只读传输得到 `released`／`clean`；真实 degraded 载荷保留规则、覆盖缺口与阻断原因；高风险 finding 仅在有效用户决定下按规则放行且保留原 finding 与披露；缺来源、伪造／过期／错绑决定、跨根／跨 profile、换源、撤销与任务重新打开均保守阻断，视图在无实时来源时明确区分未核验与已失效并保留已有问题。该联合测试是本地夹具，不构成正式双端或真实 Blender 证据；真实评估契约由 Blender 4.2 的 `evaluation_action.py` 验证。

## 6. 9.2 双端实测记录与已知边界

2026-12-29 使用同一开发包 `dsh-blender-plugin-3.1.0-alpha.2.tgz`（SHA-256 `11d3f0777fb934ceba54aefe3d91a76bec8754fc18ba90c40d23de572d096a6b`，源码 `f488b89`），分别在隔离 profile 中运行真实 DSH Web 与 DSH Desktop `0.4.0-alpha.2`（Desktop 为官方 `DesktopHostProcess`，无可见窗口），连接真实 Blender 4.2.23（build `d0cbe84903e8`，工厂空场景、随包 addon、随机 Gateway 端口、只读权限）：

- 通过正式 `blender_op` 入口执行基体创建（`modeling_box_create`）、live 参数（`modeling_bevel_add`，`keep_live`）、真实 `modeling_evaluate`、`modeling_task_evidence`、子卡完成与父汇总；父在子完成前完成被 `modeling_task_blocked` 拒绝且账本字节不变。真实规则包下评估 `coverage=partial`、`verdict=degraded`、`delivery=blocked`，证据规则令牌为 `evaluation-rules:v1:fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a`。
- 经 ops 合法修改 live 参数（`modeling_bevel_set` 角度阈值 100°→95°，对象修订 2→3）后，旧证据 stale（`resource-unavailable`、`rule-version`），同授权域 owner 只读 RPC 快照任务为 `stale_done`、交付门 `blocked`；子／父完成分别被 `modeling_evidence_missing`／`modeling_task_blocked` 拒绝且账本不变。
- 主会话 `modeling_task_reopen` 后重建评估证据并再次完成子卡与父汇总；真实 SQLite 账本事件 13 条、seq 连续、`task/created`=2、`task/reopened`=1、`task/accepted`=4，旧证据保留。随后经公开 `blender_py` 删除未保存对象，只读快照证据 `resource-unavailable`、任务 `stale_done`、交付门 `blocked`，账本无半写。
- 两端脱敏汇总（工作区专用证据目录别名 `<wf29-evidence>/9.2-eval-reopen/`）：`web-summary.json`（SHA-256 `a1750eca79aadf851b9d179998542df4c3c35146d7dc3ff45eff5fdcd61e878d`）与 `desktop-summary.json`（SHA-256 `bf3d027e81db8bb0ee47796af7194acddcfc3437817d676c251ce67ea60e10e8`）。
- **已知边界（失败关闭）**：`blender/python/dsh_blender_runtime/kernel/act.py` 将 `execute_code` 的 stdout 截断为最后 16000 字符。`modeling_evaluate` 回执行随评估几何数据增长；实测带实际倒角（2mm、1 段、30°）时约 16608 字符，会被截断导致 Gateway 结果标记缺失、Host 映射为 `unsupported`。上述双端实测使用不改变评估网格的角度阈值 live 参数（回执行 13044 字符）完成新鲜度与重开路径；更大的评估回执在修复该输出上限前仍失败关闭。
- 本次实测验证真实评估证据的登记、新鲜度、重开与只读交付门；真实规则包的显式待校准缺口使交付门保持 `blocked`，未验证干净 `released` 通过。

### 6.1 受监督建模整条回执的修复复测

`aabf88e` 原生归档的 SHA-256 为 `5536dc67d5625cae4fbc40f2d93e392c921a57800fa1cf462f717f09fe016570`。同一独立 SDK 测试分别加载旧包与修复包，走受监督 Gateway 和随包 Python 执行封装，由隔离 Blender 4.2.23 执行。两种配置下，100 mm 方块使用 2 mm、1 段、30° 活动倒角，从 6 面变为 26 面。旧包保留末尾 16,000 字符，结果标记为 0，返回 `unsupported`。新包完整返回 16,637 个 ASCII 字符，唯一标记可解析，评估保持 `degraded`，交付保持 `blocked`。此处测量的是内核标准输出，数值随输入、任务和对象标识变化。

仅授权后的建模读写分支传递内部结果模式，保留不超过 1 MiB 的 UTF-8 输出。超限时返回失败，普通 `blender_py` 仍保留末尾 16,000 字符。写入可能已发生，遇到结果未知应先重读资源和检查点，切勿按未写入直接重放。

随后使用该归档分别安装到官方 Web 与 Desktop `0.4.0-alpha.2`，均在隔离 profile、`read-only`、零推理环境下经正式 `blender_op` 调用。活动倒角宽度从 2 改为 4 mm，角度保持 30°，求值前后均为 26 面。修订 2 → 3，两个端各自的几何证据摘要都随之变化。每端 5 次 owner 只读查询分别显示子任务 `done → stale_done → stale_done → done → stale_done`。每端均有 13 条连续事件、1 次重开和 4 次接受，4 组拒绝前后的账本内容保持一致。未保存对象消失后显示 `resource-unavailable`。各次评估的公开紧凑回执为 3,776 字节，与上面的内核输出分别统计。

两端各 16 项检查均为真。Web 首次隔离安装缺少 SDK 依赖，补齐本地 peer 依赖后在新目录重测。最终脱敏摘要的 SHA-256 为 Web `1fa27e33bd95e1977491be246382f62822d83d7b0f5c4c505775d7be0fba3ac1`、Desktop `15aa5a1ff346341d4d7eefefa6e29a56167cbd6f3ffcf977a9ec4d07f4660a90`。上述查询使用真实只读 RPC，桌面窗口可见性另验。
