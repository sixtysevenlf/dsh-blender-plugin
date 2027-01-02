# 真实建模任务回放协议与已批准决策门（9.3）

> **输入已冻结，尚无正式评分。** 用户于 2026-12-28 批准 `v1.0.0-proposed` 的全部阈值、样本策略和评者策略，批准引用为 `ask_9d5e2e67381583f2ca762dff`。门的内容摘要为 `c5afd5e7c5a25a0f5456a1a8141ea80caa48364249a16fe14f61eb454cb5735f`。2026-12-29 固定六项脱敏输入，首版任务集摘要为 `d18afe7ce78a1cc8af01ac189424a1af9ee4fd1af2e2c99926d5aebb0078a711`。保留历史任务集 `1.0.1`，摘要为 `eee1cf7288bac38091f5785c72e0321d484b0b77bb2f211273ae5343934a31e7`。正式回放开始前，用户指定改用 MiniMax 的 DeepSeek Flash。两端两组均使用 `1.0.2`，摘要为 `59d314c907285a30f48401f553237faf944f44304e1176a4e0c00c1f5f17f20e`。每端六对，两端共二十四次正式执行。此前的一对 Web 试验均达步数上限，单独保留，不能冲抵正式样本。

本协议对应[任务 9.3](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)。[持久证据目录](replay-evidence/v1/README.md)分别收录正式基线、候选和独立人评。输入冻结不代表运行、验收或推荐切换已经完成。

## 1. 当前状态与不可越过的边界

| 对象 | 当前状态 | 说明 |
| --- | --- | --- |
| [已批准决策门](../../tests/fixtures/modeling/replay-decision-gate.json) | `approved` · `frozen: true` | 用户本人 2026-12-28 批准原方案并冻结；批准记录绑定内容哈希 `c5afd5e7…`，冻结后改阈值即失效 |
| [冻结来源](../../tests/fixtures/modeling/replay-tasks.json) | `1.0.1` → `1.0.2` · 6 项 | 每类 2 项，适用 Web、Desktop。按第 2.7 节重建并校验 1.0.2，模型只接收选定的 `task.prompt` 和必要运行反馈 |
| 初次征集的历史记录 | `original_intake` | 只用于检验未经授权的候选无法直接执行。该快照的缺失项与权限只描述当时状态 |
| 正式执行 | 待独立封存 | 基线包、预算、主机构建和输入已固定，候选包须在候选首轮前核对。任何中止保留原始原因 |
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

### 2.7 已批准的脱敏输入及历史来源

- `ask_6d9bd2f702ffa051e370e905` 授权按已有额度运行剩余批次，无新增收费。`ask_cc2ce90127bcb0eb5a805af6` 授权把六份通用文字发给 Qoder，并允许把脱敏说明与结果纳入最终评审分支。仅在本机查阅对应项目的交付回答。
- 任务为开放轮式赛车、深空天线、窗边静物、深海鲸群、山间瀑布和连续尺度缩放。原始素材全部排除，纹理、光照与环境用本地程序化方法构建。每项提示独立校验 UTF-8 摘要。旧回答、归档及评分字段不得进入模型提示。
- `local-answer-sha256` 是本地会话标识、一个零字节、回答标识拼接后计算的 SHA-256。可用受控本地定位表复核，不提交会话标识或回答原文。旧回答只记录当时交付，不能证明本轮通过。
- [重构前发布版](https://github.com/sixtysevenlf/dsh-blender-plugin/releases/tag/v3.1.0-alpha.2)指向 `235268de4e811d520290edaa566e19a8d2deb1c5`，官方包与本机归档 SHA-256 同为 `55b3ac5367724aeb44296a3da32cf2ce5ffe998b16915b54d63e4384d369aec9`。
- 保留 `ask_40655b7a5a081964cce0fd85` 对应的 `1.0.1` 历史策略和原始输入。原策略允许 Fireworks 额度耗尽时转用 Qoder。它只供核对旧资料，不能用于这轮正式执行。
- 2026-12-30，用户在 `ask_89798b9a11c3fdeb8bf47842` 中指定“用minimax的deepseekflash”。用[聚合脚本](../../scripts/modeling-replay-summary.mjs)导出的 `miniMaxReplayTaskSet` 读取上表 `1.0.1` 文件解析后的对象。它先核对原摘要，复制后更新版本、提供方记录、授权范围与路由，再核对整份 `1.0.2` 摘要。用 `validateTaskSet` 和已批准决策门复核，封存清单引用派生结果。历史任务授权、六份提示与全部判定门保持原样。
- 只使用 `minimax/DeepSeek-Flash`，按 MiniMax [官方模型矩阵](https://platform.minimaxi.com/docs/guides/text-models-matrix.md)以模型 ID `DeepSeek-Flash` 和 `reasoning_effort=max` 执行。只用已有额度，无法核实订阅来源、额度耗尽或无法维持该路由时停止。不得自动切换提供方或转用按量计费。逐次核对真实模型、推理档及两侧 `providerPairs`。
- 统一使用 DSH `0.4.0-alpha.2` 和 Blender `4.2.23` 构建 `d0cbe84903e8`。每次最多 60 个模型步骤、45 分钟、8 次全幅预览、6 次原生窗口预览。两端使用相同六工具，运行前检查真实宿主和隔离场景。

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

- 单测分别校验已批准的真实任务集和 `original_intake` 的历史拒绝行为，检查六个独立提示、六个回答出处、两端配对、预算及授权引用。其余测试材料均标记为合成数据，不进入正式证据目录。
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
3. 用户已批准六个任务的脱敏文字和结果，允许按现有额度运行正式批次。原始对话、原工程、外部图片、支付和第三方素材均未纳入。
4. 正式候选运行前必须固定候选包和提交，并逐端完成运行环境预检。正式基线封存前不运行候选。
5. 全部验收结束后才更新原评审分支。独立人评、异常裁决和最终推荐仍需实际证据。

相关：[启用和回退](rollout-and-rollback.md) · [持久证据包占位说明](replay-evidence/v1/README.md) · [决策门夹具](../../tests/fixtures/modeling/replay-decision-gate.json) · [回放集夹具](../../tests/fixtures/modeling/replay-tasks.json) · [隔离单测](../../tests/unit/js/modeling/replay-summary.test.ts)
