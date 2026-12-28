# 真实建模任务回放协议与已批准决策门（9.3）

> **状态：决策门已批准并冻结，正式回放集仍为空集。** 用户本人于 2026-12-28 批准原方案 `v1.0.0-proposed` 的全部阈值、样本策略与评者策略并冻结（批准引用 `ask_9d5e2e67381583f2ca762dff`，内容哈希 `c5afd5e7c5a25a0f5456a1a8141ea80caa48364249a16fe14f61eb454cb5735f`）。正式回放集仍为空集（`tasks: []`）并标记 `pending_privacy_authorization`，未冻结，尚无正式样本、评分、胜出版本或验收结论。用户另授权先以已有模型额度运行一对试验（pilot），再决定余下批次；该授权只覆盖一对，不批准其余任务、批量运行或版本胜出。实现者不自行更改已冻结阈值，也不代作用户批准或验收。

本文件只覆盖[任务 9.3](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md) 的协议、已批准冻结的门、聚合工具与待授权夹具；不执行 9.4 基线、9.5 候选、9.6 报告或 9.11 正式推荐切换，也不勾选任务或归档 change。预注册门的设计约束见[回放与评分的设计约定](../../openspec/changes/rebuild-agent-modeling-workflow/design.md)，证据持久化位置见[持久证据包占位说明](replay-evidence/v1/README.md)。

## 1. 当前状态与不可越过的边界

| 对象 | 当前状态 | 说明 |
| --- | --- | --- |
| [已批准决策门](../../tests/fixtures/modeling/replay-decision-gate.json) | `approved` · `frozen: true` | 用户本人 2026-12-28 批准原方案并冻结；批准记录绑定内容哈希 `c5afd5e7…`，冻结后改阈值即失效 |
| [回放集夹具](../../tests/fixtures/modeling/replay-tasks.json) | `pending_privacy_authorization` · `frozen: false` · `tasks: []` | 正式回放集为空；未读取或纳入未授权私有历史、原始场景正文或用户配置 |
| 本地候选集整理 | `pending_candidate_review` · 6 项脱敏候选（每类 2 项）· `frozen: false` · `runnable: false` | 用户授权仅限本地整理；源索引保存在 gitignored 本地目录，tracked 文件只含脱敏候选与 pending 状态 |
| 真实基线／候选运行 | 未运行 | 9.3 不实际运行基线或候选，不产生正式证据；用户授权的一对试验（pilot）不属于 9.4／9.5 正式封存 |
| 人评记录 | 无 | 单测只使用 OS 临时目录中的合成隔离样本，并标记 `synthetic: true` |
| 版本胜出／正式推荐 | 未声明 | 聚合器逐端只输出三态结论，不输出胜出方，也不切换推荐 |

禁止事项：不得为了填样本读取未授权的私有历史会话、原始场景正文、模型项目、用户配置、浏览器文件或密钥；不得虚构旧任务、原始回答、真实批准人或评者；不得把合成单测样本或本地 pending 候选混入正式证据；不得在批准前修改阈值、样本数、评者要求或宣布通过；不得联网、外发、提交密钥或做远程操作。

## 2. 已批准冻结的决策门

以下数值来自[决策门夹具](../../tests/fixtures/modeling/replay-decision-gate.json) 的 `policy`，聚合脚本只读取该版本化门，不在代码中硬编码阈值。这些数值已获用户批准并冻结；冻结后修改必须重新取得批准。

### 2.1 主要质量与效率目标及优先序

| 优先级 | 目标 | 口径 | 门槛（已冻结） |
| --- | --- | --- | --- |
| 1 | `objective_delivery` 客观交付 | 每端已完成封存且 `objective.verdict == pass` 的任务比例；`degraded`、`fail`、`missing`、`aborted` 都不算成功 | 候选较基线至少 +5 个百分点；若基线已达 95%，候选需不低于基线且不低于 95% |
| 2 | `blinded_visual_quality` 盲化视觉人评 | 真实合格独立评者对双端输出的 1–5 整数视觉质量均值；禁止客观指标代填 | 候选较基线至少 +0.25；若基线已达 4.5，候选需不低于基线且不低于 4.5 |
| 3 | `efficiency` 效率 | 有效配对上的中位轮次、墙钟耗时或总 token | 至少一项相对基线下降 ≥20%，且三项都不得退化 |

三项主要目标必须全部满足，且所有不可退化守卫通过，才可能为 `pass`。质量目标优先于效率，效率改善不能抵消质量退化。

### 2.2 不可退化守卫（上限均为 0，已冻结）

| 守卫 | 拒绝条件（超过已冻结上限） |
| --- | --- |
| `no_new_objective_failure_on_paired_task` | 基线客观 `pass` 的同一任务在候选变成非 `pass` |
| `no_objective_success_rate_regression` | 候选客观成功率相对基线下降超过 0 个百分点 |
| `no_visual_mean_regression` | 候选盲评视觉均值相对基线下降超过 0 点 |
| `no_median_rounds_increase` | 候选中位轮次相对基线增加超过 0 轮 |
| `no_median_wall_time_increase_pct` | 候选中位墙钟耗时相对基线增加超过 0% |
| `no_median_token_increase_pct` | 候选中位总 token 相对基线增加超过 0% |
| `no_crash_or_abort_increase` | 有效任务端配对上的崩溃正增量之和超过 0；缺失／中止另按采样策略处理 |
| `no_human_takeover_increase` | 有效任务端配对上的真人接管正增量之和超过 0 |
| `no_py_bypass_increase` | 有效任务端配对上的 `py` 绕路次数正增量之和超过 0 |
| `all_py_bypasses_have_reason` | 存在未记录原因的 `py` 绕路；读取阶段即拒绝，不允许空原因 |
| `sealed_environment_and_pairing_match` | 封存哈希漂移、环境或臂定义不符、跨端配对缺失；读取阶段即拒绝 |

守卫按“正增量之和”统计，避免某些任务的改善掩盖另一些任务的退化。

### 2.3 每端最小配对样本、缺失与中止处理（已冻结）

- 每端至少 **6 个有效配对**（同一任务在同一端同时有已封存的基线记录和候选记录，且两者都不是 `missing`／`aborted`）。
- 类别下限：硬表面 `hard_surface` ≥2、软外观／混合 `soft_or_mixed` ≥2、程序化 `procedural` ≥2。
- 每端最多允许 **1 个**显式封存的缺失或中止配对；缺失或中止必须有 `status_reason`，逐任务保留，不得删除或当作成功。
- 候选缺失或中止计入未成功；基线缺失或中止直接使该端为 `insufficient_evidence`，不得把它当作候选改善。
- 有效配对数不足 6、缺失／中止超过 1、或某类别低于下限：该端为 `insufficient_evidence`。
- 计划内的基线或候选记录文件根本没有封存、文件缺失或哈希漂移：聚合器直接拒绝（非零退出），不得用“缺失”掩盖漏封存。
- 两端都必须有配对任务；某任务不适用于某端时，任务集必须写非空 `exclusions[端]` 理由，禁止静默漏配。所有真实任务需列出：来源与授权引用、难度、用途、适用目标宿主、脱敏方式、依赖资产、旧基线回答、类别与提示引用。

### 2.4 真实人评评者数量、资格、独立性与去重（已冻结）

- 每个“端 × 有效配对”至少 **2 名**合格独立评者，最低总覆盖率 **100%**。
- 资格：`senior-blender-modeler` 或 `asset-quality-reviewer`，且相关经验 ≥3 年。
- 独立性与利益冲突：必须声明独立、无利益冲突（`conflict_of_interest: none`），角色不得含 `implementer`、`candidate-author`、`prompt-author`。
- 身份：正式证据只保存脱敏评者代号、资格与独立性声明；真实身份留在受控本地。
- 去重：同一评者不得在同一“任务 × 端”重复计数；重复评者代号或重复评审 ID 均被拒绝；不足 2 名有效评者或覆盖率不足时不得以客观分、Agent 评分或自述代填，结论为 `insufficient_evidence`。
- 评者必须是真实人类（`reviewer.kind: human`）；`objective_proxy`、缺少视觉分或空分记录直接拒绝。

### 2.5 双端盲评与分歧裁决（已冻结）

- 模式：`dual-arm-randomized-opaque`。每个“任务 × 端”的基线／候选输出由独立协调人（非实现者、非评者）赋予不同不透明标签，并随机呈现顺序；评者看到的两份材料不得含臂身份、版本、预设名、历史或审判预期；全部评分封存后才解盲。
- 评分：视觉质量 1–5 整数；每条评审记录同时保存两臂的封存评分、随机顺序、不透明标签、盲化标记与评者资格。
- 分歧：同一“任务 × 端 × 臂”的有效评者分差 `max - min > 1` 即触发裁决。裁决者必须是额外的合格独立评者，且不得是原评者之一；裁决分替代该臂该配对的最终人评分，未触发时取有效评者算术平均。
- 缺失裁决：存在未裁决分歧时不得给 `pass`；若守卫未失败，该端为 `insufficient_evidence`。

### 2.6 逐端输出与优先级

- 每端只允许 `pass`／`fail`／`insufficient_evidence` 三态，独立判断；没有总胜出方，没有自动推荐切换。
- 优先级：任一守卫违反 → `fail`（即使人评缺失也保留失败）；否则证据不足（有效配对、缺失／中止、类别、覆盖率、未裁决分歧、无可用视觉分）→ `insufficient_evidence`；否则任一主要目标未达 → `fail`；全部满足 → `pass`。
- 全部负面发现与逐任务行必须保留，不得按结果删样本、改权重或事后放宽门。

### 2.7 本地脱敏候选集（pending_candidate_review，不是冻结样本）

- 用户决定 `ask_91a659912f7cbe496e80adef` 仅批准在当前工作区本地整理脱敏候选集；`authorized_scope` 固定为 `local_candidate_organization_only`，`formal_replay_authorized` 固定为 `false`，决策门此后由用户另行批准冻结，该批准不改变候选的 pending 状态。
- tracked [回放集夹具](../../tests/fixtures/modeling/replay-tasks.json) 的 `candidates` 含 6 项脱敏候选：硬表面 2 项、软外观／混合 2 项、程序化 2 项。每项列出脱敏代号、难度、用途、验收要求、两端适用性（均为 `pending_verification`）、参考资产种类、缺失参考项、旧交付／证据摘要与不足、缺失项；无原始回答时按事实标为 `missing`，不编造旧回答或旧任务。
- 候选只存在于 `candidate_intake` 与 `candidates`，`tasks` 仍为空。候选状态、冻结标记、可运行标记任一被改为冻结或可运行，或候选被提前移入 `tasks`，均被拒绝（`CANDIDATE_INTAKE_NOT_PENDING`、`CANDIDATE_INTAKE_RUNNABLE_FORBIDDEN`、`CANDIDATE_NOT_PENDING`、`CANDIDATE_RUNNABLE_FORBIDDEN`、`CANDIDATE_PROMOTED_WITHOUT_REVIEW`）；少于每类 2 项也被拒绝（`CANDIDATE_CATEGORY_MINIMUM`）。
- 可识别项目名、路径、文件哈希与商业／识别性备注只保存在 gitignored 的 `local-workspace/replay-candidates/source-index.json`；该文件不提交、不外发，也不进入证据包。tracked 候选只引用 `local-index:<candidate_id>`。
- 候选提升为正式任务前必须另行取得授权、补齐或按事实确认缺失项、完成两端与目标 Blender 4.2.23 LTS 复核，并由用户或明确授权产品负责人批准决策门与冻结任务集。除用户授权的一对试验外不运行正式回放，不把候选标为已冻结或任何版本胜出。

## 3. 双端盲评与封存流程

1. **授权与脱敏（先于一切真实数据）**：用户明确授权具体历史任务、场景与对话范围；在受控本地完成脱敏，只把脱敏任务表、授权引用与哈希写入版本化任务集。无授权时保持空集 `pending_privacy_authorization`。
2. **批准并冻结门与协议**：用户或明确授权的产品负责人审阅本提案，批准后把真实批准人角色、时间、批准引用与陈述写入决策门，并将 `status` 改为 `approved`、`frozen: true`；`approval.gate_content_sha256` 与 `integrity.content_sha256` 绑定冻结内容哈希。本步已于 2026-12-28 由用户本人完成；冻结后改动阈值必须重新批准。
3. **固定任务集与环境**：固定基线定义、候选定义、同任务同环境合同（Blender 版本、两端宿主版本、独立 Flash 模型、六工具名单、预算、最大轮数）及类别配额；为不适用端写排除理由。
4. **分别运行并封存原始记录**：9.4 在重构前发布版本、9.5 在候选构建上分别对 DSH Web 与 DSH Desktop 运行独立 Flash 会话；每个任务每端每臂写一条封存运行记录（模型／宿主／插件版本、状态、目标判定、轮次、墙钟、token、ops 调用、py 调用与每条绕路原因、返工、人工接管、崩溃、缺失／中止原因）。把决策门、任务集与所有原始记录的 SHA-256 写入封存清单。
5. **双端盲评**：独立协调人按“任务 × 端”生成随机顺序与不透明标签；至少 2 名合格独立评者在不知道臂身份的材料上分别评 1–5 分；评者代号、资格、独立性声明、盲化元数据与评分一起封存；评者不得接触基线／候选运行标识或对方分数。
6. **分歧裁决**：聚合前识别分差 >1 的配对；由额外合格独立评者盲化复核并封存裁决分与理由。原评者不得自裁。
7. **只读聚合**：用[聚合脚本](../../scripts/modeling-replay-summary.mjs)读取封存清单及原始文件，校验哈希、环境、臂定义、跨端配对、评者资格去重、覆盖与分歧，逐端计算三态结论并输出全部逐任务行。脚本不动态挑样本、不改门、不写正式证据、不联网。
8. **人工复核与后续任务**：真实证据包后续按 9.4／9.5／9.6 持久化到 [v1 证据包说明](replay-evidence/v1/README.md)所指位置；只有两端均 `pass` 且 9.11 其他证据门满足才可讨论正式推荐。当前提案不代作任何验收。

## 4. 聚合脚本与封存输入

[脚本](../../scripts/modeling-replay-summary.mjs)只接受显式传入的本地封存文件，不联网、不写正式证据；`--out` 仅写出调用者指定的摘要 JSON。

```text
node scripts/modeling-replay-summary.mjs --gate <gate.json> --tasks <tasks.json> --manifest <manifest.json>
```

合成测试必须显式加 `--allow-synthetic`（库调用为 `allowSynthetic: true`）；输出标记 `evidence_class: "synthetic-test"`、`formal_evidence: false`，不得作为正式证据。真实运行不得带该开关，遇到任何 `synthetic: true` 的清单、门、任务集或记录立即拒绝。

封存清单（`modeling-replay-sealed-manifest`）字段：`schema_version: 1`、`manifest_id`、`synthetic`、`gate: { path, sha256 }`、`task_set: { path, sha256 }`、`gate_content_sha256`、`task_set_content_sha256`、`records: [{ path, sha256 }]`。所有相对路径必须留在清单目录内；任何原始文件缺失或内容哈希变化都拒绝。

决策门内容哈希采用键排序的紧凑 UTF-8 JSON（`sorted-keys-json-utf8`），覆盖 `schema_version`、`kind`、`gate_id`、`version`、`synthetic` 与 `policy`。冻结后改阈值会使 `integrity.content_sha256` 不匹配；即使重算清单，也仍会与批准绑定的哈希不一致。批准状态、批准记录或冻结标记不完整同样拒绝。

原始记录种类：

| `kind` | 关键内容 |
| --- | --- |
| `modeling-replay-run` | `record_id`、`task_id`、`end`、`arm`、`arm_definition_id`、`model`、`environment`、`status`、缺失／中止 `status_reason`、`objective`、`metrics`（轮次、耗时、token、ops、py、每条绕路原因、返工、接管、崩溃） |
| `modeling-replay-human-review` | `review_id`、`review_kind: human_blinded_visual`、`task_id`、`end`、`pair_id: "<end>:<task_id>"`、`reviewer` 资格与独立性、`blinding`、两臂 `scores.*.visual_quality` |
| `modeling-replay-adjudication` | `adjudication_id`、`task_id`、`end`、`pair_id`、`arm`、`adjudicator`、`blinded`、`score`、`reason` |

主要拒绝码（CLI 非零退出并输出 JSON 错误）：`GATE_NOT_APPROVED`、`GATE_HASH_MISMATCH`、`APPROVAL_BINDING_MISMATCH`、`TASK_SET_PENDING_PRIVACY_AUTHORIZATION`、`TASK_SET_NOT_FROZEN`、`TASK_SET_EMPTY`、`TASK_FIELD_MISSING`、`EXCLUSION_REASON_REQUIRED`、`END_UNREPRESENTED`、`SEALED_FILE_MISSING`、`SEALED_HASH_DRIFT`、`SEALED_BINDING_MISMATCH`、`MISSING_SEALED_RECORD`、`DUPLICATE_RUN_RECORD`、`ENVIRONMENT_DRIFT`、`ARM_DEFINITION_MISMATCH`、`PY_BYPASS_REASON_MISSING`、`REVIEWER_NOT_QUALIFIED`、`REVIEWER_NOT_INDEPENDENT`、`REVIEWER_CONFLICT`、`DUPLICATE_REVIEWER`、`DUPLICATE_REVIEW`、`REVIEW_NOT_BLINDED`、`HUMAN_REVIEW_REQUIRED`、`REVIEW_SCORE_INVALID`、`ADJUDICATOR_NOT_INDEPENDENT`、`PAIRING_MISMATCH`、`SYNTHETIC_EVIDENCE_REJECTED`、`CANDIDATE_INTAKE_NOT_PENDING`、`CANDIDATE_INTAKE_RUNNABLE_FORBIDDEN`、`CANDIDATE_NOT_PENDING`、`CANDIDATE_RUNNABLE_FORBIDDEN`、`CANDIDATE_PROMOTED_WITHOUT_REVIEW`、`CANDIDATE_CATEGORY_MINIMUM`。

## 5. 证据隔离与可复现验证

- 单测只读取真实夹具以确认正式回放集保持 pending／空集、决策门保持已批准且哈希绑定，其余样本全部在 OS 临时目录合成并标记 `synthetic: true`，不写入版本化证据目录，也不混入正式证据。
- 隔离单测覆盖：未批准／未冻结门、冻结后改阈值、空集／pending 授权、缺字段、静默排除、封存缺失／漂移／重复、跨端缺配对、环境与臂漂移、无原因 `py` 绕路、评者资格／独立性／重复、未盲化与客观分代填、覆盖率不足、分歧无裁决与独立裁决、守卫失败优先、质量与效率目标未达、样本类别不足、缺失／中止处理、合成证据隔离，以及 pending 候选不可被误判为冻结／可运行或提前提升为正式任务。
- 验证命令：

```text
node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/replay-summary.test.ts
npm run typecheck:test
npm run format:check
```

## 6. 用户或授权产品负责人决定的事项

1. **已决定（2026-12-28）**：用户本人批准本协议及全部阈值、守卫上限、每端最小配对数、缺失／中止容忍、评者数量／资格与分歧裁决规则，按原方案冻结；批准引用 `ask_9d5e2e67381583f2ca762dff`。
2. **已决定（2026-12-28）**：批准人为用户本人，批准记录已写入决策门并绑定冻结内容哈希。
3. **部分决定**：用户授权先以已有模型额度运行一对试验（pilot），只发送脱敏任务描述与运行所需反馈，不外发私有对话、原场景、密钥或未授权资产；其余历史任务范围、脱敏方式与素材清单仍未授权，正式回放集继续保持空集 `pending_privacy_authorization`。
4. **未决**：确认 9.4 基线构建、9.5 候选构建与各端环境合同后再进入正式运行；在此之前不勾选 9.3 完成、不归档、不宣称任何版本胜出。
5. **未决**：审阅本地 pending 候选集（6 项脱敏候选）及其缺失项；决定哪些候选在补齐授权／脱敏／复核后可进入正式任务集。

相关：[启用和回退](rollout-and-rollback.md) · [持久证据包占位说明](replay-evidence/v1/README.md) · [决策门夹具](../../tests/fixtures/modeling/replay-decision-gate.json) · [回放集夹具](../../tests/fixtures/modeling/replay-tasks.json) · [隔离单测](../../tests/unit/js/modeling/replay-summary.test.ts)
