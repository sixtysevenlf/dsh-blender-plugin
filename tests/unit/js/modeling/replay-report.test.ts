import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  aggregateReplay,
  gateContentHash,
  sha256Hex,
  taskSetContentHash,
} from '../../../../scripts/modeling-replay-summary.mjs'
import gateFixture from '../../../fixtures/modeling/replay-decision-gate.json'

// 只替换读取字节的边界。清单、哈希、配对和判定均由聚合器校验，无落盘或人评记录。
const files = vi.hoisted(() => new Map<string, Buffer>())
vi.mock('node:fs', () => ({
  default: {
    readFileSync(path: string) {
      const bytes = files.get(path)
      if (!bytes) throw Object.assign(new Error(path), { code: 'ENOENT' })
      return bytes
    },
  },
}))

const synthetic = { schema_version: 1, synthetic: true }
const { policy } = gateFixture
const gate = {
  ...synthetic,
  kind: 'modeling-replay-decision-gate',
  gate_id: 'synthetic-only',
  version: 'synthetic',
  status: 'approved',
  frozen: true,
  policy,
}
const digest = gateContentHash(gate)
const environment = {
  blender_version: 'synthetic',
  model: 'synthetic',
  tool_names: ['synthetic-op', 'synthetic-py'],
  budget: { steps: 10 },
  max_rounds: 10,
}
const hosts = { 'dsh-web': 'synthetic-web', 'dsh-desktop': 'synthetic-desktop' }
const tasks = ['hard_surface', 'soft_or_mixed', 'procedural'].flatMap((category) =>
  [1, 2].map((n) => ({
    id: `synthetic-${category}-${n}`,
    category,
    title: 'synthetic',
    purpose: 'offline unit test',
    difficulty: 'synthetic',
    prompt_ref: `synthetic:${category}-${n}`,
    source: { kind: 'synthetic-isolated-test', provenance: 'memory', authorization_ref: 'test' },
    authorization: { status: 'authorized', ref: 'test' },
    redaction: { status: 'redacted', method: 'synthetic' },
    dependent_assets: [],
    old_baseline_answer: { summary: 'synthetic', artifact_ref: 'synthetic' },
    target_hosts: Object.keys(hosts),
  })),
)
const plan = {
  ...synthetic,
  kind: 'modeling-replay-task-set',
  set_id: 'synthetic-only',
  version: 'synthetic',
  authorization: { status: 'authorized' },
  status: 'frozen',
  frozen: true,
  baseline: policy.baseline_definition,
  candidate: policy.candidate_definition,
  environment_contract: { ...environment, host_versions: hosts },
  tasks,
}

function runs() {
  return tasks.flatMap(({ id }) =>
    Object.entries(hosts).flatMap(([end, host_version]) =>
      (['baseline', 'candidate'] as const).map((arm) => ({
        ...synthetic,
        kind: 'modeling-replay-run',
        record_id: `${id}-${end}-${arm}`,
        sealed_at: 'synthetic',
        task_id: id,
        end,
        arm,
        arm_definition_id: plan[arm].id,
        environment: { ...environment, host_version },
        model: environment.model,
        status: 'completed',
        status_reason: '',
        objective: { verdict: 'pass' },
        metrics: {
          rounds: arm === 'baseline' ? 8 : 4,
          wall_time_ms: 500,
          input_tokens: 120,
          output_tokens: 30,
          ops_calls: 3,
          py_calls: 0,
          py_bypasses: [] as { reason: string }[],
          rework_cycles: 0,
          human_takeovers: 0,
          crashes: 0,
        },
      })),
    ),
  )
}

function summarize(records: ReturnType<typeof runs>, reviews: object[] = []) {
  files.clear()
  function entry(path: string, value: unknown) {
    const bytes = Buffer.from(JSON.stringify(value))
    files.set(resolve(path), bytes)
    return { path, sha256: sha256Hex(bytes) }
  }
  entry('synthetic-manifest', {
    ...synthetic,
    kind: 'modeling-replay-sealed-manifest',
    manifest_id: 'synthetic-only',
    gate: entry('synthetic-gate', {
      ...gate,
      integrity: { canonicalization: 'sorted-keys-json-utf8', content_sha256: digest },
      approval: {
        status: 'approved',
        approver: { id: 'synthetic', role: 'user' },
        approved_at: 'synthetic',
        approval_ref: 'synthetic-only',
        statement: '仅用于内存单测',
        gate_content_sha256: digest,
      },
    }),
    gate_content_sha256: digest,
    task_set: entry('synthetic-plan', plan),
    task_set_content_sha256: taskSetContentHash(plan),
    records: [
      ...records.map((record) => entry(record.record_id, record)),
      ...reviews.map((review, index) => entry(`synthetic-review-${index}`, review)),
    ],
  })
  return aggregateReplay({ manifestPath: 'synthetic-manifest', allowSynthetic: true })
}

describe('9.6 合成盲评与逐端判定依据', () => {
  function reviews() {
    return tasks.flatMap(({ id }) =>
      ['r1', 'r2'].map((reviewer) => ({
        ...synthetic,
        kind: 'modeling-replay-human-review',
        review_kind: 'human_blinded_visual',
        review_id: `synthetic-${id}-${reviewer}`,
        sealed_at: 'synthetic',
        task_id: id,
        end: 'dsh-web',
        pair_id: `dsh-web:${id}`,
        reviewer: {
          id: reviewer,
          kind: 'human',
          qualification_id: 'asset-quality-reviewer',
          years_experience: 3,
          independent: true,
          conflict_of_interest: 'none',
          roles: ['external-reviewer'],
        },
        blinding: {
          blinded: true,
          randomized_order: true,
          reviewer_saw_arm_identity: false,
          arm_order: ['candidate', 'baseline'],
          opaque_labels: { baseline: 'quartz', candidate: 'cedar' },
        },
        scores: { baseline: { visual_quality: 3 }, candidate: { visual_quality: 4 } },
      })),
    )
  }

  it('汇总中可直接核对决策门的批准记录引用', () => {
    expect(summarize(runs()).gate).toMatchObject({
      content_sha256: digest,
      approval_ref: 'synthetic-only',
    })
  })

  it('合成模式遇到声明为正式的清单时直接拒绝，不打开正式封存文件', () => {
    const stub = { path: 'unavailable', sha256: sha256Hex('synthetic') }
    const manifest = {
      schema_version: 1,
      kind: 'modeling-replay-sealed-manifest',
      manifest_id: 'synthetic-negative-test',
      synthetic: false,
      gate: stub,
      task_set: stub,
      gate_content_sha256: stub.sha256,
      task_set_content_sha256: stub.sha256,
      records: [],
    }
    const manifestPath = 'synthetic-negative-manifest'
    files.clear()
    files.set(resolve(manifestPath), Buffer.from(JSON.stringify(manifest)))
    expect(() => aggregateReplay({ manifestPath, allowSynthetic: true })).toThrowError(
      expect.objectContaining({ code: 'SYNTHETIC_PROVENANCE_MISMATCH' }),
    )
  })

  it.each([
    { baseline: 'baseline', candidate: 'candidate' },
    { baseline: policy.baseline_definition.id, candidate: policy.candidate_definition.id },
  ])('直接暴露臂身份的标签 $baseline 和 $candidate 不能算盲评', (labels) => {
    const ratings = reviews()
    ratings[0].blinding.opaque_labels = labels
    expect(() => summarize(runs(), ratings)).toThrowError(
      expect.objectContaining({ code: 'REVIEW_NOT_BLINDED' }),
    )
  })

  it.each([
    { substituted_by: 'agent' },
    { objective_substitute: true },
    { review_kind: 'objective_proxy' },
  ])('未裁决分歧不能由明确声明代填的裁决记录 %j 补齐', (substitution) => {
    const ratings = reviews()
    const first = ratings[0]
    first.scores.candidate.visual_quality = 2
    const ruling = {
      ...synthetic,
      kind: 'modeling-replay-adjudication',
      adjudication_id: 'synthetic-ruling',
      sealed_at: 'synthetic',
      task_id: first.task_id,
      end: first.end,
      pair_id: first.pair_id,
      arm: 'candidate',
      adjudicator: { ...first.reviewer, id: 'r3' },
      blinded: true,
      score: 4,
      reason: 'synthetic',
    }
    expect(summarize(runs(), ratings).ends['dsh-web'].verdict).toBe('insufficient_evidence')
    const { ends } = summarize(runs(), [...ratings, ruling])
    expect(ends['dsh-web'].verdict).toBe('pass')
    expect(ends['dsh-desktop'].verdict).toBe('insufficient_evidence')
    expect(() => summarize(runs(), [...ratings, { ...ruling, ...substitution }])).toThrowError(
      expect.objectContaining({ code: 'HUMAN_REVIEW_REQUIRED' }),
    )
  })

  it('轮次减半但墙钟中位数上升时，效率目标也必须列为未达标', () => {
    const records = runs()
    for (const run of records) {
      if (run.end === 'dsh-web' && run.arm === 'candidate') run.metrics.wall_time_ms = 600
    }
    const { ends } = summarize(records)
    expect(ends['dsh-web']).toMatchObject({
      verdict: 'fail',
      guardViolations: [{ id: 'no_median_wall_time_increase_pct' }],
      goals: { efficiency: { met: false, reductions: { rounds: 0.5, wall_time_ms: -0.2 } } },
    })
    expect(ends['dsh-web'].goalFailures).toContainEqual(
      expect.objectContaining({ id: 'efficiency' }),
    )
    expect(ends['dsh-desktop'].goals.efficiency.met).toBe(true)
  })
})

describe('9.6 每端缺失或中止配对上限', () => {
  const aboveLimit = 'missing_or_aborted_above_maximum'

  function interrupt(
    records: ReturnType<typeof runs>,
    end: keyof typeof hosts,
    taskIndex: number,
    arm: 'baseline' | 'candidate',
    status: 'missing' | 'aborted',
  ) {
    const task_id = tasks[taskIndex].id
    const record = records.find((r) => r.end === end && r.task_id === task_id && r.arm === arm)!
    const reason = `synthetic ${end} ${task_id} ${arm} ${status}`
    record.status = status
    record.status_reason = reason
    record.objective.verdict = 'not_run'
    return { task_id, arm, status, reason }
  }

  it('同题双臂中止只占一个配对，完整保留两条原因和基线缺口', () => {
    const records = runs()
    const baseline = interrupt(records, 'dsh-web', 0, 'baseline', 'aborted')
    const candidate = interrupt(records, 'dsh-web', 0, 'candidate', 'aborted')
    const result = summarize(records).ends['dsh-web']
    expect(result.missingOrAborted).toEqual([baseline, candidate])
    expect(result.rows).toHaveLength(6)
    expect(result.rows[0].objective).toMatchObject({
      baseline_status: 'aborted',
      candidate_status: 'aborted',
      baseline_success: false,
      candidate_success: false,
    })
    expect(result.evidenceIssues).toContainEqual({
      id: 'baseline_missing_or_aborted',
      count: 1,
      items: [baseline],
    })
    expect(result.evidenceIssues).toContainEqual({
      id: 'paired_tasks_below_minimum',
      actual: 5,
      required: 6,
    })
    expect(result.verdict).toBe('insufficient_evidence')
    expect(result.evidenceIssues).not.toContainEqual(expect.objectContaining({ id: aboveLimit }))
  })

  it('两臂分别在不同任务中止时计为两个配对，保留候选退化导致的失败', () => {
    const records = runs()
    const baseline = interrupt(records, 'dsh-web', 0, 'baseline', 'aborted')
    const candidate = interrupt(records, 'dsh-web', 1, 'candidate', 'aborted')
    const result = summarize(records).ends['dsh-web']
    expect(result.missingOrAborted).toEqual([baseline, candidate])
    expect(result.validPairCount).toBe(4)
    expect(result.evidenceIssues).toContainEqual({ id: aboveLimit, actual: 2, required: 1 })
    expect(result.objective.regressions).toMatchObject([{ task_id: tasks[1].id }])
    expect(result.verdict).toBe('fail')
  })

  it('分端计数，同一题两端分别中止，桌面端另有一题缺失时仅该端超限', () => {
    const records = runs()
    const web = interrupt(records, 'dsh-web', 0, 'baseline', 'aborted')
    const desktop = [
      interrupt(records, 'dsh-desktop', 0, 'baseline', 'aborted'),
      interrupt(records, 'dsh-desktop', 0, 'candidate', 'aborted'),
      interrupt(records, 'dsh-desktop', 1, 'baseline', 'missing'),
    ]
    const { ends } = summarize(records)
    expect(ends['dsh-web'].missingOrAborted).toEqual([web])
    expect(ends['dsh-web'].validPairCount).toBe(5)
    expect(ends['dsh-web'].verdict).toBe('insufficient_evidence')
    expect(ends['dsh-web'].evidenceIssues).not.toContainEqual(
      expect.objectContaining({ id: aboveLimit }),
    )
    const result = ends['dsh-desktop']
    expect(result.missingOrAborted).toEqual(desktop)
    expect(result.validPairCount).toBe(4)
    expect(result.verdict).toBe('insufficient_evidence')
    expect(result.evidenceIssues).toContainEqual({
      id: 'baseline_missing_or_aborted',
      count: 2,
      items: [desktop[0], desktop[2]],
    })
    expect(result.evidenceIssues).toContainEqual({ id: aboveLimit, actual: 2, required: 1 })
  })

  it.each([
    { arm: 'baseline', verdict: 'insufficient_evidence' },
    { arm: 'candidate', verdict: 'fail' },
  ] as const)('仅 $arm 缺失时不超限，仍保留配对不足及原判定', ({ arm, verdict }) => {
    const records = runs()
    const detail = interrupt(records, 'dsh-desktop', 1, arm, 'missing')
    const result = summarize(records).ends['dsh-desktop']
    expect(result.missingOrAborted).toEqual([detail])
    expect(result.validPairCount).toBe(5)
    expect(result.evidenceIssues).not.toContainEqual(expect.objectContaining({ id: aboveLimit }))
    expect(result.evidenceIssues).toContainEqual({
      id: 'paired_tasks_below_minimum',
      actual: 5,
      required: 6,
    })
    expect(result.verdict).toBe(verdict)
  })
})

describe('9.6 无人评的合成对照', () => {
  it('两端客观全通过且轮次减半，仍分别列出全部盲评缺口，视觉分保持空值', () => {
    const report = summarize(runs())
    expect(report).toMatchObject({ evidence_class: 'synthetic-test', formal_evidence: false })
    for (const end of Object.keys(hosts)) {
      const result = report.ends[end]
      expect(result).toMatchObject({
        verdict: 'insufficient_evidence',
        validPairCount: 6,
        guardViolations: [],
        goals: {
          objective_delivery: { met: true },
          efficiency: { met: true, reductions: { rounds: 0.5 } },
          blinded_visual_quality: { met: false, baseline: null, candidate: null },
        },
        visual: { coveredSlots: 0, requiredSlots: 12, coverageRatio: 0, scorablePairs: 0 },
      })
      expect(result.evidenceIssues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'review_coverage_below_minimum', requiredSlots: 12 }),
          expect.objectContaining({ id: 'visual_scores_unavailable' }),
        ]),
      )
      expect(result.rows).toHaveLength(6)
      for (const row of result.rows) {
        expect(row.visual).toMatchObject({ reviewers: 0, baseline: null, candidate: null })
      }
    }
  })

  it.each(['baseline', 'candidate'])('另一端的同题记录不能补齐桌面端漏封的 %s', (arm) => {
    const records = runs().filter(
      (r) => !(r.task_id === tasks[0].id && r.end === 'dsh-desktop' && r.arm === arm),
    )
    expect(() => summarize(records)).toThrowError(
      expect.objectContaining({
        code: 'MISSING_SEALED_RECORD',
        details: { task_id: tasks[0].id, end: 'dsh-desktop', missing: [arm] },
      }),
    )
  })

  it.each([
    { status: 'missing', reason: '', verdict: 'not_run', code: 'STATUS_REASON_MISSING' },
    { status: 'aborted', reason: ' ', verdict: 'not_run', code: 'STATUS_REASON_MISSING' },
    {
      status: 'aborted',
      reason: 'synthetic stop',
      verdict: 'pass',
      code: 'OBJECTIVE_STATUS_MISMATCH',
    },
  ])('候选 $status 与原因或客观结果矛盾时返回 $code', ({ status, reason, verdict, code }) => {
    const records = runs()
    const candidate = records.find((r) => r.arm === 'candidate' && r.end === 'dsh-desktop')!
    Object.assign(candidate, { status, status_reason: reason, objective: { verdict } })
    expect(() => summarize(records)).toThrowError(expect.objectContaining({ code }))
  })

  it('桌面端候选误用 Web 版本时定位到具体记录和字段', () => {
    const records = runs()
    const candidate = records.find((r) => r.arm === 'candidate' && r.end === 'dsh-desktop')!
    candidate.environment.host_version = hosts['dsh-web']
    expect(() => summarize(records)).toThrowError(
      expect.objectContaining({
        code: 'ENVIRONMENT_DRIFT',
        details: { record_id: candidate.record_id, field: 'host_version' },
      }),
    )
  })

  it('接管与绕路总数持平时，另一题的改善不能抵消新增退化', () => {
    const records = runs()
    const web = records.filter((r) => r.end === 'dsh-web')
    for (const [arm, task] of [
      ['baseline', tasks[0].id],
      ['candidate', tasks[1].id],
    ]) {
      const run = web.find((r) => r.arm === arm && r.task_id === task)!
      run.metrics.human_takeovers = 1
      run.metrics.py_calls = 1
      run.metrics.py_bypasses.push({ reason: `synthetic ${task}` })
    }
    const { ends } = summarize(records)
    const result = ends['dsh-web']
    expect(result.verdict).toBe('fail')
    expect(result.efficiency).toMatchObject({
      humanTakeovers: { baseline: 1, candidate: 1 },
      pyBypasses: { baseline: 1, candidate: 1 },
    })
    expect(result.guardViolations).toEqual(
      expect.arrayContaining([
        { id: 'no_human_takeover_increase', actual: 1, limit: 0 },
        { id: 'no_py_bypass_increase', actual: 1, limit: 0 },
      ]),
    )
    expect(result.rows[1].metrics.candidate.py_bypasses).toEqual([
      { reason: `synthetic ${tasks[1].id}` },
    ])
    expect(ends['dsh-desktop'].verdict).toBe('insufficient_evidence')
  })

  it('同题两端分别中止不同臂，保留已发生成本，只有候选从通过退化的一端触发失败', () => {
    const records = runs()
    for (const r of records) {
      if (r.task_id !== tasks[0].id || r.arm !== (r.end === 'dsh-web' ? 'candidate' : 'baseline')) {
        continue
      }
      r.status = 'aborted'
      r.status_reason = `synthetic stop ${r.end}`
      r.objective.verdict = 'not_run'
      r.metrics.rounds = 2
      r.metrics.ops_calls = 1
    }
    const { ends } = summarize(records)
    for (const [end, arm] of Object.entries({
      'dsh-web': 'candidate',
      'dsh-desktop': 'baseline',
    })) {
      const result = ends[end]
      expect(result.validPairCount).toBe(5)
      expect(result.visual.requiredSlots).toBe(10)
      expect(result.missingOrAborted).toEqual([
        { task_id: tasks[0].id, arm, status: 'aborted', reason: `synthetic stop ${end}` },
      ])
      expect(result.rows[0].metrics[arm]).toMatchObject({
        rounds: 2,
        ops_calls: 1,
        total_tokens: 150,
      })
      expect(result.efficiency.opsCalls[arm]).toBe(16)
      expect(result.efficiency.crashesAndAborts[arm]).toBe(1)
    }
    expect(ends['dsh-web']).toMatchObject({
      verdict: 'fail',
      objective: { candidateSuccessRate: 5 / 6, regressions: [{ task_id: tasks[0].id }] },
    })
    expect(ends['dsh-desktop']).toMatchObject({
      verdict: 'insufficient_evidence',
      objective: { baselineSuccessRate: 5 / 6, regressions: [] },
    })
  })
})
