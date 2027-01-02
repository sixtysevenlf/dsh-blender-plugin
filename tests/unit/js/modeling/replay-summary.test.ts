import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  ENDS,
  aggregateReplay,
  gateContentHash,
  miniMaxReplayTaskSet,
  sha256Hex,
  taskSetContentHash,
  validateCandidateIntake,
  validateDecisionGate,
  validateTaskSet,
} from '../../../../scripts/modeling-replay-summary.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../../..')
const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'modeling')
const REAL_GATE = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, 'replay-decision-gate.json'), 'utf8'),
)
const REPLAY_SET = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'replay-tasks.json'), 'utf8'))
const REAL_TASKS = REPLAY_SET.original_intake ?? REPLAY_SET
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'wf28-replay-summary-'))
const BASE_CATEGORIES = [
  'hard_surface',
  'hard_surface',
  'soft_or_mixed',
  'soft_or_mixed',
  'procedural',
  'procedural',
]

let bundleSeq = 0

afterAll(() => {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true })
})

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))

function rejectionCode(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (error) {
    return (error as { code?: string }).code
  }
  return undefined
}

function approvedGate(mutator?: (gate: any) => void) {
  const gate = clone(REAL_GATE)
  gate.synthetic = true
  gate.version = '1.0.0-synthetic-test'
  gate.status = 'approved'
  gate.frozen = true
  gate.approval = {
    status: 'approved',
    approver: { id: 'synthetic-user', role: 'user' },
    approved_at: '2026-12-28T00:00:00Z',
    approval_ref: 'synthetic-test-only-approval',
    gate_content_sha256: null,
    statement: '仅用于隔离单测的合成批准记录，不是真实用户批准。',
  }
  if (mutator) mutator(gate)
  const hash = gateContentHash(gate)
  gate.integrity.content_sha256 = hash
  gate.approval.gate_content_sha256 = hash
  return gate
}

function makeTaskSet(gate: any, options: { taskCount?: number; categories?: string[] } = {}) {
  const count = options.taskCount ?? 6
  const categories = options.categories ?? BASE_CATEGORIES.slice(0, count)
  const tasks = categories.map((category, index) => ({
    id: `synth-task-${String(index + 1).padStart(2, '0')}`,
    title: `合成隔离任务 ${index + 1}`,
    category,
    difficulty: index % 3 === 0 ? 'hard' : 'medium',
    purpose: '仅用于合成聚合器单测，不构成正式回放样本。',
    target_hosts: [...ENDS],
    source: {
      kind: 'synthetic-isolated-test',
      provenance: 'isolated unit test fixture in OS temp',
      authorization_ref: 'synthetic-no-real-source',
    },
    authorization: { status: 'authorized', ref: 'synthetic-test-only', scope: 'unit-test' },
    redaction: { status: 'redacted', method: 'synthetic-no-private-content' },
    dependent_assets: [],
    old_baseline_answer: {
      summary: '合成旧基线回答，仅测试字段完整性。',
      artifact_ref: 'synthetic:old-baseline-answer',
    },
    prompt_ref: `synthetic:prompt:${index + 1}`,
  }))
  return {
    schema_version: 1,
    kind: 'modeling-replay-task-set',
    set_id: 'modeling-replay-synthetic',
    version: '1.0.0-synthetic-test',
    status: 'frozen',
    frozen: true,
    synthetic: true,
    authorization: {
      status: 'authorized',
      authorized_by: 'synthetic-user',
      authorized_at: '2026-12-28T00:00:00Z',
      scope: 'isolated synthetic test only',
      recorded_ref: 'synthetic-test-only',
    },
    baseline: { id: gate.policy.baseline_definition.id, definition: 'synthetic baseline' },
    candidate: { id: gate.policy.candidate_definition.id, definition: 'synthetic candidate' },
    environment_contract: {
      blender_version: '4.2.23',
      host_versions: { 'dsh-web': '0.4.0-alpha.1', 'dsh-desktop': '0.4.0-alpha.1' },
      model: 'independent-flash-synthetic-test',
      tool_names: [
        'blender_session',
        'blender_op',
        'blender_py',
        'blender_see',
        'blender_run',
        'blender_inspect',
      ],
      budget: { max_rounds: 12, max_tokens: 200000, max_wall_time_ms: 600000 },
      max_rounds: 12,
    },
    tasks,
  }
}

function baseEnvironment(taskSet: any, end: string) {
  const contract = taskSet.environment_contract
  return {
    blender_version: contract.blender_version,
    host_version: contract.host_versions[end],
    model: contract.model,
    tool_names: [...contract.tool_names],
    budget: clone(contract.budget),
    max_rounds: contract.max_rounds,
  }
}

function makeRun(taskSet: any, taskId: string, end: string, arm: string, options: any = {}) {
  const environment = options.environment ?? baseEnvironment(taskSet, end)
  const status = options.status ?? 'completed'
  return {
    schema_version: 1,
    kind: 'modeling-replay-run',
    record_id: options.recordId ?? `run-${end}-${taskId}-${arm}`,
    synthetic: options.synthetic ?? true,
    sealed_at: '2026-12-28T00:00:00Z',
    task_id: taskId,
    end,
    arm,
    arm_definition_id:
      options.armDefinitionId ?? (arm === 'baseline' ? taskSet.baseline.id : taskSet.candidate.id),
    model: environment.model,
    environment,
    status,
    ...(status === 'missing' || status === 'aborted'
      ? { status_reason: options.statusReason ?? '合成中止原因' }
      : {}),
    objective: {
      verdict:
        options.objectiveVerdict ??
        (status === 'missing' || status === 'aborted' ? 'not_run' : 'pass'),
      critical_failures: options.criticalFailures ?? [],
    },
    metrics: {
      rounds: 10,
      wall_time_ms: 10000,
      input_tokens: 1000,
      output_tokens: 500,
      ops_calls: 8,
      py_calls: 4,
      py_bypasses: [],
      rework_cycles: 1,
      human_takeovers: 0,
      crashes: 0,
      ...(options.metrics ?? {}),
    },
  }
}

function makeReview(
  taskId: string,
  end: string,
  reviewerId: string,
  baseScore: number,
  candScore: number,
  options: any = {},
) {
  return {
    schema_version: 1,
    kind: 'modeling-replay-human-review',
    review_id: options.reviewId ?? `review-${end}-${taskId}-${reviewerId}`,
    synthetic: options.synthetic ?? true,
    sealed_at: '2026-12-28T00:00:00Z',
    review_kind: options.reviewKind ?? 'human_blinded_visual',
    task_id: taskId,
    end,
    pair_id: options.pairId ?? `${end}:${taskId}`,
    reviewer: {
      id: reviewerId,
      kind: options.reviewerKind ?? 'human',
      qualification_id: options.qualificationId ?? 'senior-blender-modeler',
      years_experience: options.yearsExperience ?? 6,
      independent: options.independent ?? true,
      conflict_of_interest: options.conflictOfInterest ?? 'none',
      roles: options.roles ?? ['external-reviewer'],
    },
    blinding: {
      blinded: options.blinded ?? true,
      randomized_order: options.randomizedOrder ?? true,
      opaque_labels: options.opaqueLabels ?? {
        baseline: `B-${end}-${taskId}-${reviewerId}`,
        candidate: `C-${end}-${taskId}-${reviewerId}`,
      },
      arm_order: options.armOrder ?? ['candidate', 'baseline'],
      reviewer_saw_arm_identity: options.reviewerSawArmIdentity ?? false,
    },
    scores: options.scores ?? {
      baseline: { visual_quality: baseScore },
      candidate: { visual_quality: candScore },
    },
    notes: options.notes ?? '合成隔离评分，不构成正式证据。',
  }
}

function makeAdjudication(
  taskId: string,
  end: string,
  arm: string,
  adjudicatorId: string,
  score: number,
  options: any = {},
) {
  return {
    schema_version: 1,
    kind: 'modeling-replay-adjudication',
    adjudication_id: options.adjudicationId ?? `adj-${end}-${taskId}-${arm}-${adjudicatorId}`,
    synthetic: options.synthetic ?? true,
    sealed_at: '2026-12-28T00:00:00Z',
    task_id: taskId,
    end,
    pair_id: options.pairId ?? `${end}:${taskId}`,
    arm,
    adjudicator: {
      id: adjudicatorId,
      kind: 'human',
      qualification_id: options.qualificationId ?? 'asset-quality-reviewer',
      years_experience: options.yearsExperience ?? 8,
      independent: options.independent ?? true,
      conflict_of_interest: options.conflictOfInterest ?? 'none',
      roles: options.roles ?? ['external-adjudicator'],
    },
    blinded: options.blinded ?? true,
    score,
    reason: options.reason ?? '合成分歧裁决。',
  }
}

function happyParts(options: { gate?: any; taskSet?: any } = {}) {
  const gate = options.gate ?? approvedGate()
  const taskSet = options.taskSet ?? makeTaskSet(gate)
  const runs: any[] = []
  const reviews: any[] = []
  const adjudications: any[] = []
  for (const [index, task] of taskSet.tasks.entries()) {
    for (const end of task.target_hosts) {
      runs.push(
        makeRun(taskSet, task.id, end, 'baseline', {
          objectiveVerdict: index < 3 ? 'pass' : 'fail',
          metrics: {
            rounds: 10,
            wall_time_ms: 10000,
            input_tokens: 1000,
            output_tokens: 500,
            ops_calls: 8,
            py_calls: 4,
            py_bypasses: [{ reason: '合成绕路原因' }],
            rework_cycles: 1,
            human_takeovers: 1,
            crashes: 0,
          },
        }),
      )
      runs.push(
        makeRun(taskSet, task.id, end, 'candidate', {
          objectiveVerdict: 'pass',
          metrics: {
            rounds: 7,
            wall_time_ms: 7000,
            input_tokens: 700,
            output_tokens: 350,
            ops_calls: 10,
            py_calls: 2,
            py_bypasses: [],
            rework_cycles: 0,
            human_takeovers: 0,
            crashes: 0,
          },
        }),
      )
      for (const reviewerId of ['reviewer-01', 'reviewer-02']) {
        reviews.push(makeReview(task.id, end, reviewerId, 3, 4))
      }
    }
  }
  return { gate, taskSet, runs, reviews, adjudications }
}

function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

function writeBundle(parts: any, manifestMutator?: (manifest: any) => void) {
  const dir = path.join(TMP_ROOT, `bundle-${++bundleSeq}`)
  const gatePath = path.join(dir, 'gate.json')
  const taskSetPath = path.join(dir, 'tasks.json')
  writeJson(gatePath, parts.gate)
  writeJson(taskSetPath, parts.taskSet)
  const records: Array<{ path: string; sha256: string }> = []
  const allRecords = [
    ...(parts.runs ?? []),
    ...(parts.reviews ?? []),
    ...(parts.adjudications ?? []),
  ]
  for (const [index, record] of allRecords.entries()) {
    const rel = `records/record-${String(index).padStart(4, '0')}.json`
    const file = path.join(dir, rel)
    writeJson(file, record)
    records.push({ path: rel, sha256: sha256Hex(fs.readFileSync(file)) })
  }
  const manifest = {
    schema_version: 1,
    kind: 'modeling-replay-sealed-manifest',
    manifest_id: 'synthetic-manifest',
    synthetic: parts.gate.synthetic,
    gate: { path: 'gate.json', sha256: sha256Hex(fs.readFileSync(gatePath)) },
    task_set: { path: 'tasks.json', sha256: sha256Hex(fs.readFileSync(taskSetPath)) },
    gate_content_sha256: gateContentHash(parts.gate),
    task_set_content_sha256: taskSetContentHash(parts.taskSet),
    records,
  }
  if (manifestMutator) manifestMutator(manifest)
  const manifestPath = path.join(dir, 'manifest.json')
  writeJson(manifestPath, manifest)
  return { dir, gatePath, taskSetPath, manifestPath, manifest }
}

function runBundle(
  parts: any,
  options: { allowSynthetic?: boolean; manifestMutator?: (manifest: any) => void } = {},
) {
  const bundle = writeBundle(parts, options.manifestMutator)
  return aggregateReplay({
    gatePath: bundle.gatePath,
    taskSetPath: bundle.taskSetPath,
    manifestPath: bundle.manifestPath,
    allowSynthetic: options.allowSynthetic ?? true,
  })
}

function expectReject(parts: any, code: string) {
  expect(rejectionCode(() => runBundle(parts))).toBe(code)
}

describe('MiniMax-only replay registration', () => {
  it('derives the approved plan without rewriting the historical run definition', () => {
    const original = clone(REPLAY_SET)
    const current = miniMaxReplayTaskSet(REPLAY_SET)
    expect(REPLAY_SET).toStrictEqual(original)
    expect(current.tasks).toStrictEqual(original.tasks)
    expect(current.tasks).not.toBe(original.tasks)
    expect(current.version).toBe('1.0.2')
    expect(current.execution_authorization.new_charges).toBe(false)
    expect(current.execution_authorization.previous_task_set_sha256).toBe(
      taskSetContentHash(original),
    )
    expect(current.environment_contract).toStrictEqual({
      ...original.environment_contract,
      model: 'minimax/DeepSeek-Flash',
      provider_policy: {
        routes: ['minimax/DeepSeek-Flash'],
        approval_ref: 'ask_89798b9a11c3fdeb8bf47842',
        fallback: 'none',
      },
    })
    expect(validateTaskSet(current, REAL_GATE)).toBe(current)
    expect(taskSetContentHash(current)).toBe(
      '59d314c907285a30f48401f553237faf944f44304e1176a4e0c00c1f5f17f20e',
    )
  })

  it('requires the original frozen bytes and rejects changes to the derived registration', () => {
    const source = clone(REPLAY_SET)
    source.tasks[0].prompt += ' extra'
    expect(rejectionCode(() => miniMaxReplayTaskSet(source))).toBe('TASK_SET_BINDING_MISMATCH')
    const plan = miniMaxReplayTaskSet(REPLAY_SET)
    for (const patch of [
      { model: 'qoder/dfmodel' },
      { effort: 'high' },
      { provider_policy: undefined },
      { provider_policy: { ...plan.environment_contract.provider_policy, fallback: 'quota_only' } },
      { provider_policy: REPLAY_SET.environment_contract.provider_policy },
      { budget: { ...plan.environment_contract.budget, max_model_steps: 61 } },
    ]) {
      const changed = clone(plan)
      Object.assign(changed.environment_contract, patch)
      expect(rejectionCode(() => validateTaskSet(changed, REAL_GATE))).toBe(
        'TASK_SET_BINDING_MISMATCH',
      )
    }
    for (const changed of [
      { ...plan, tasks: plan.tasks.slice(1) },
      { ...plan, version: '1.0.1' },
      { ...plan, execution_authorization: { ...plan.execution_authorization, new_charges: true } },
    ]) {
      expect(rejectionCode(() => validateTaskSet(changed, REAL_GATE))).toBe(
        'TASK_SET_BINDING_MISMATCH',
      )
    }
    const otherGate = clone(REAL_GATE)
    otherGate.policy.goals[0].priority = 8
    expect(rejectionCode(() => validateTaskSet(plan, otherGate))).toBe('TASK_SET_BINDING_MISMATCH')
  })
})

describe('approved redacted replay set', () => {
  it('accepts only the two authorized routes with an explicit maximum effort and reports mixed pairs', () => {
    const routes = ['fireworks-nexus/deepseek-v4p1-flash-1214-ultrafast', 'qoder/dfmodel']
    const gate = approvedGate()
    const taskSet = makeTaskSet(gate)
    const env = {
      ...taskSet.environment_contract,
      model: routes[0],
      effort: 'max',
      provider_policy: {
        routes,
        approval_ref: 'ask_40655b7a5a081964cce0fd85',
        fallback: 'quota_only',
      },
    }
    const pairSet = { ...taskSet, environment_contract: env }
    const runs = pairSet.tasks.flatMap((task) =>
      ENDS.flatMap((end: string) =>
        ['baseline', 'candidate'].map((arm, index) =>
          makeRun(pairSet, task.id, end, arm, {
            environment: { ...baseEnvironment(pairSet, end), model: routes[index], effort: 'max' },
          }),
        ),
      ),
    )
    const report = runBundle({ gate, taskSet: pairSet, runs, reviews: [] })
    expect(report.ends['dsh-web'].providerPairs[0]).toMatchObject({
      baseline: routes[0],
      candidate: routes[1],
      mixed: true,
    })
    for (const patch of [{ model: 'other/unknown' }, { effort: 'low' }]) {
      const bad = clone(runs)
      Object.assign(bad[1].environment, patch)
      bad[1].model = bad[1].environment.model
      expectReject({ gate, taskSet: pairSet, runs: bad, reviews: [] }, 'ENVIRONMENT_DRIFT')
    }
    for (const change of [
      { routes: [...routes, 'other/unknown'] },
      { approval_ref: 'unverified' },
      { fallback: 'any_error' },
    ]) {
      const bad = clone(pairSet)
      Object.assign(bad.environment_contract.provider_policy, change)
      expect(rejectionCode(() => validateTaskSet(bad, gate))).toBe('ENVIRONMENT_CONTRACT_INVALID')
    }
    expect(REPLAY_SET.environment_contract.provider_policy).toEqual(env.provider_policy)
  })
  it('binds six historical prompts to local answer references and keeps the original intake inert', () => {
    expect(validateTaskSet(REPLAY_SET, REAL_GATE)).toBe(REPLAY_SET)
    expect(REPLAY_SET.original_intake).toBeDefined()
    expect(REPLAY_SET.gate_content_sha256).toBe(gateContentHash(REAL_GATE))
    expect(REPLAY_SET.authorization.recorded_ref).toBe('ask_cc2ce90127bcb0eb5a805af6')
    expect(REPLAY_SET.execution_authorization.ref).toBe('ask_6d9bd2f702ffa051e370e905')
    expect(REPLAY_SET.execution_authorization.new_charges).toBe(false)
    expect(REPLAY_SET.baseline.commit).toBe('235268de4e811d520290edaa566e19a8d2deb1c5')
    expect(REPLAY_SET.baseline.package_sha256).toBe(
      '55b3ac5367724aeb44296a3da32cf2ce5ffe998b16915b54d63e4384d369aec9',
    )
    expect(REPLAY_SET.tasks.map((t: any) => t.category)).toEqual(BASE_CATEGORIES)
    const prompts = new Set<string>()
    const references = new Set<string>()
    for (const task of REPLAY_SET.tasks) {
      expect(task.target_hosts).toEqual([...ENDS])
      expect(task.source.kind).toBe('historical-real-task')
      expect(task.authorization.ref).toBe(REPLAY_SET.authorization.recorded_ref)
      expect(task.prompt_ref).toBe('sha256:' + sha256Hex(task.prompt))
      expect(task.prompt.length).toBeGreaterThan(100)
      expect(task.prompt).not.toMatch(
        /mvs_|ask_|https?:|[A-Za-z]:[\\/]|候选|上次|基线|评者|历史|盲评/,
      )
      expect(task.old_baseline_answer.artifact_ref).toMatch(/^local-answer-sha256:[a-f0-9]{64}$/)
      expect(task.dependent_assets).toEqual([])
      prompts.add(task.prompt_ref)
      references.add(task.old_baseline_answer.artifact_ref)
    }
    expect(prompts.size).toBe(6)
    expect(references.size).toBe(6)
    expect(REPLAY_SET.environment_contract.max_rounds).toBe(60)
    expect(REPLAY_SET.environment_contract.budget.max_wall_time_ms).toBe(2700000)
    expect(REPLAY_SET.environment_contract.host_versions).toEqual({
      'dsh-web': '0.4.0-alpha.2',
      'dsh-desktop': '0.4.0-alpha.2',
    })
  })
})

describe('pending real replay fixtures', () => {
  it('keeps real samples empty under an approved, frozen and hash-bound gate', () => {
    expect(REAL_TASKS.status).toBe('pending_privacy_authorization')
    expect(REAL_TASKS.frozen).toBe(false)
    expect(REAL_TASKS.tasks).toEqual([])
    expect(REAL_TASKS.authorization.status).toBe('pending_privacy_authorization')
    expect(REAL_GATE.status).toBe('approved')
    expect(REAL_GATE.frozen).toBe(true)
    expect(REAL_GATE.approval.status).toBe('approved')
    expect(REAL_GATE.approval.approver.role).toBe('user')
    expect(REAL_GATE.approval.approval_ref).toBe('ask_9d5e2e67381583f2ca762dff')
    expect(REAL_GATE.approval.gate_content_sha256).toBe(REAL_GATE.integrity.content_sha256)
    expect(REAL_GATE.integrity.content_sha256).toBe(gateContentHash(REAL_GATE))
    expect(REAL_GATE.policy.goals.map((goal: any) => goal.id)).toEqual([
      'objective_delivery',
      'blinded_visual_quality',
      'efficiency',
    ])
    expect(validateDecisionGate(REAL_GATE).contentHash).toBe(REAL_GATE.integrity.content_sha256)
  })

  it('rejects the real bundle while its task set stays pending, and empty task sets', () => {
    const bundle = writeBundle({ gate: REAL_GATE, taskSet: REAL_TASKS, runs: [], reviews: [] })
    expect(
      rejectionCode(() =>
        aggregateReplay({
          gatePath: bundle.gatePath,
          taskSetPath: bundle.taskSetPath,
          manifestPath: bundle.manifestPath,
        }),
      ),
    ).toBe('TASK_SET_PENDING_PRIVACY_AUTHORIZATION')
    const pending = { ...clone(REAL_TASKS), synthetic: true }
    expect(rejectionCode(() => validateTaskSet(pending, approvedGate()))).toBe(
      'TASK_SET_PENDING_PRIVACY_AUTHORIZATION',
    )
    const empty = {
      ...clone(REAL_TASKS),
      synthetic: true,
      status: 'frozen',
      frozen: true,
      authorization: {
        status: 'authorized',
        authorized_by: 'synthetic-user',
        authorized_at: '2026-12-28T00:00:00Z',
        scope: 'isolated synthetic test only',
        recorded_ref: 'synthetic-test-only',
      },
    }
    expect(rejectionCode(() => validateTaskSet(empty, approvedGate()))).toBe('TASK_SET_EMPTY')
  })
})

describe('sealed aggregation and three-state verdicts', () => {
  it('passes both ends independently with complete synthetic evidence and no winner declaration', () => {
    const parts = happyParts()
    const result: any = runBundle(parts)
    expect(result.kind).toBe('modeling-replay-summary')
    expect(result.script_version).toBe('1.0.1')
    expect(result.evidence_class).toBe('synthetic-test')
    expect(result.formal_evidence).toBe(false)
    expect(result.gate.content_sha256).toBe(gateContentHash(parts.gate))
    expect(result.gate.version).toBe('1.0.0-synthetic-test')
    expect(result.ends['dsh-web'].verdict).toBe('pass')
    expect(result.ends['dsh-desktop'].verdict).toBe('pass')
    expect(result).not.toHaveProperty('winner')
    expect(result).not.toHaveProperty('verdict')
    expect(result.ends['dsh-web']).not.toHaveProperty('winner')
    expect(result.ends['dsh-web'].rows).toHaveLength(6)
    expect(result.ends['dsh-desktop'].rows).toHaveLength(6)
    const row = result.ends['dsh-web'].rows[0]
    expect(row).toMatchObject({
      task_id: 'synth-task-01',
      objective: { baseline: 'pass', candidate: 'pass' },
    })
    expect(row.metrics.baseline).toMatchObject({
      ops_calls: 8,
      py_calls: 4,
      rework_cycles: 1,
      human_takeovers: 1,
    })
    expect(row.metrics.candidate.py_bypasses).toEqual([])
    expect(row.metrics.baseline.py_bypasses).toEqual([{ reason: '合成绕路原因' }])
    expect(row.visual).toMatchObject({ baseline: 3, candidate: 4, reviewers: 2 })
  })

  it('is deterministic and preserves negative per-task rows instead of filtering samples', () => {
    const parts = happyParts()
    const failing = parts.runs.find(
      (run: any) =>
        run.end === 'dsh-web' && run.task_id === 'synth-task-06' && run.arm === 'candidate',
    )
    failing.objective.verdict = 'fail'
    const bundle = writeBundle(parts)
    const options = {
      gatePath: bundle.gatePath,
      taskSetPath: bundle.taskSetPath,
      manifestPath: bundle.manifestPath,
      allowSynthetic: true,
    }
    const first: any = aggregateReplay(options)
    const second: any = aggregateReplay(options)
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(first.ends['dsh-web'].verdict).toBe('pass')
    expect(first.ends['dsh-web'].rows).toHaveLength(6)
    expect(first.ends['dsh-web'].rows[5]).toMatchObject({
      task_id: 'synth-task-06',
      objective: { baseline: 'fail', candidate: 'fail' },
    })
  })

  it('rejects synthetic evidence unless explicitly run as isolated non-formal input', () => {
    const parts = happyParts()
    const bundle = writeBundle(parts)
    expect(
      rejectionCode(() =>
        aggregateReplay({
          gatePath: bundle.gatePath,
          taskSetPath: bundle.taskSetPath,
          manifestPath: bundle.manifestPath,
        }),
      ),
    ).toBe('SYNTHETIC_EVIDENCE_REJECTED')
    const result: any = aggregateReplay({
      gatePath: bundle.gatePath,
      taskSetPath: bundle.taskSetPath,
      manifestPath: bundle.manifestPath,
      allowSynthetic: true,
    })
    expect(result.formal_evidence).toBe(false)
    expect(result.evidence_class).toBe('synthetic-test')
  })

  it('fails a guard even when human reviews are missing', () => {
    const parts = happyParts()
    parts.reviews = parts.reviews.filter((review: any) => review.end !== 'dsh-web')
    const failing = parts.runs.find(
      (run: any) =>
        run.end === 'dsh-web' && run.task_id === 'synth-task-01' && run.arm === 'candidate',
    )
    failing.objective.verdict = 'fail'
    const result: any = runBundle(parts)
    expect(result.ends['dsh-web'].verdict).toBe('fail')
    expect(result.ends['dsh-desktop'].verdict).toBe('pass')
    expect(result.ends['dsh-web'].guardViolations.map((item: any) => item.id)).toContain(
      'no_new_objective_failure_on_paired_task',
    )
    expect(result.ends['dsh-web'].evidenceIssues.map((item: any) => item.id)).toContain(
      'review_coverage_below_minimum',
    )
  })

  it.each([
    ['crash increase', { crashes: 1 }, 'no_crash_or_abort_increase'],
    ['takeover increase', { human_takeovers: 2 }, 'no_human_takeover_increase'],
    [
      'py bypass increase',
      { py_bypasses: [{ reason: '合成绕路一' }, { reason: '合成绕路二' }] },
      'no_py_bypass_increase',
    ],
  ])('fails the %s guard per end', (_name, metricsPatch, guardId) => {
    const parts = happyParts()
    const candidate = parts.runs.find(
      (run: any) =>
        run.end === 'dsh-web' && run.task_id === 'synth-task-01' && run.arm === 'candidate',
    )
    Object.assign(candidate.metrics, metricsPatch)
    const result: any = runBundle(parts)
    expect(result.ends['dsh-web'].verdict).toBe('fail')
    expect(result.ends['dsh-desktop'].verdict).toBe('pass')
    expect(result.ends['dsh-web'].guardViolations.map((item: any) => item.id)).toContain(guardId)
  })

  it('fails when primary quality and efficiency goals are not met', () => {
    const parts = happyParts()
    for (const task of parts.taskSet.tasks) {
      const index = parts.taskSet.tasks.indexOf(task)
      for (const end of task.target_hosts) {
        const baseline = parts.runs.find(
          (run: any) => run.task_id === task.id && run.end === end && run.arm === 'baseline',
        )
        const candidate = parts.runs.find(
          (run: any) => run.task_id === task.id && run.end === end && run.arm === 'candidate',
        )
        candidate.objective.verdict = index < 3 ? 'pass' : 'fail'
        candidate.metrics = clone(baseline.metrics)
        for (const review of parts.reviews.filter(
          (item: any) => item.task_id === task.id && item.end === end,
        )) {
          review.scores.candidate.visual_quality = 3
        }
      }
    }
    const result: any = runBundle(parts)
    expect(result.ends['dsh-web'].verdict).toBe('fail')
    expect(result.ends['dsh-desktop'].verdict).toBe('fail')
    expect(result.ends['dsh-web'].guardViolations).toEqual([])
    expect(result.ends['dsh-web'].goalFailures.map((item: any) => item.id)).toEqual([
      'objective_delivery',
      'blinded_visual_quality',
      'efficiency',
    ])
  })

  it('fails when only the efficiency improvement goal is missed', () => {
    const parts = happyParts()
    for (const task of parts.taskSet.tasks) {
      for (const end of task.target_hosts) {
        const baseline = parts.runs.find(
          (run: any) => run.task_id === task.id && run.end === end && run.arm === 'baseline',
        )
        const candidate = parts.runs.find(
          (run: any) => run.task_id === task.id && run.end === end && run.arm === 'candidate',
        )
        candidate.metrics = clone(baseline.metrics)
      }
    }
    const result: any = runBundle(parts)
    expect(result.ends['dsh-web'].verdict).toBe('fail')
    expect(result.ends['dsh-web'].guardViolations).toEqual([])
    expect(result.ends['dsh-web'].goalFailures.map((item: any) => item.id)).toEqual(['efficiency'])
  })
})

describe('gate approval, freeze, sealed binding and pairing rejection', () => {
  it('rejects unapproved, unfrozen or unbound gates', () => {
    const proposed = approvedGate()
    proposed.status = 'proposed_unapproved'
    proposed.frozen = false
    proposed.approval.status = 'pending_user_approval'
    proposed.integrity.content_sha256 = gateContentHash(proposed)
    expect(rejectionCode(() => validateDecisionGate(proposed))).toBe('GATE_NOT_APPROVED')

    const unfrozen = approvedGate()
    unfrozen.frozen = false
    unfrozen.integrity.content_sha256 = gateContentHash(unfrozen)
    unfrozen.approval.gate_content_sha256 = unfrozen.integrity.content_sha256
    expect(rejectionCode(() => validateDecisionGate(unfrozen))).toBe('GATE_NOT_APPROVED')

    const pendingApproval = approvedGate()
    pendingApproval.approval.status = 'pending_user_approval'
    expect(rejectionCode(() => validateDecisionGate(pendingApproval))).toBe('GATE_NOT_APPROVED')
  })

  it('rejects thresholds changed after freeze even when the manifest is rehashed', () => {
    const parts = happyParts()
    const bundle = writeBundle(parts)
    const originalManifest = clone(bundle.manifest)
    const options = {
      gatePath: bundle.gatePath,
      taskSetPath: bundle.taskSetPath,
      manifestPath: bundle.manifestPath,
      allowSynthetic: true,
    }
    const changed = clone(parts.gate)
    changed.policy.goals[0].proposed_threshold.min_pp_delta = 1
    writeJson(bundle.gatePath, changed)
    expect(rejectionCode(() => aggregateReplay(options))).toBe('SEALED_HASH_DRIFT')

    const manifestAfterRehash = clone(originalManifest)
    manifestAfterRehash.gate.sha256 = sha256Hex(fs.readFileSync(bundle.gatePath))
    manifestAfterRehash.gate_content_sha256 = gateContentHash(changed)
    writeJson(bundle.manifestPath, manifestAfterRehash)
    expect(rejectionCode(() => aggregateReplay(options))).toBe('GATE_HASH_MISMATCH')

    changed.integrity.content_sha256 = gateContentHash(changed)
    writeJson(bundle.gatePath, changed)
    manifestAfterRehash.gate.sha256 = sha256Hex(fs.readFileSync(bundle.gatePath))
    manifestAfterRehash.gate_content_sha256 = gateContentHash(changed)
    writeJson(bundle.manifestPath, manifestAfterRehash)
    expect(rejectionCode(() => aggregateReplay(options))).toBe('APPROVAL_BINDING_MISMATCH')
  })

  it('rejects missing task provenance fields and silent end exclusions', () => {
    const gate = approvedGate()
    const missingRedaction = makeTaskSet(gate)
    delete (missingRedaction.tasks[0] as any).redaction
    expect(rejectionCode(() => validateTaskSet(missingRedaction, gate))).toBe('TASK_FIELD_MISSING')

    const missingSource = makeTaskSet(gate)
    delete (missingSource.tasks[0] as any).source
    expect(rejectionCode(() => validateTaskSet(missingSource, gate))).toBe('TASK_FIELD_MISSING')

    const silentExclusion = makeTaskSet(gate)
    silentExclusion.tasks[0].target_hosts = ['dsh-web']
    expect(rejectionCode(() => validateTaskSet(silentExclusion, gate))).toBe(
      'EXCLUSION_REASON_REQUIRED',
    )

    const noDesktop = makeTaskSet(gate)
    for (const task of noDesktop.tasks) {
      const entry = task as any
      entry.target_hosts = ['dsh-web']
      entry.exclusions = { 'dsh-desktop': '合成排除理由' }
    }
    expect(rejectionCode(() => validateTaskSet(noDesktop, gate))).toBe('END_UNREPRESENTED')
  })

  it('rejects missing sealed files, raw hash drift, duplicate and missing pairs', () => {
    const missingFileParts = happyParts()
    const missingFileBundle = writeBundle(missingFileParts)
    fs.rmSync(path.join(missingFileBundle.dir, missingFileBundle.manifest.records[0].path))
    expect(
      rejectionCode(() =>
        aggregateReplay({
          gatePath: missingFileBundle.gatePath,
          taskSetPath: missingFileBundle.taskSetPath,
          manifestPath: missingFileBundle.manifestPath,
          allowSynthetic: true,
        }),
      ),
    ).toBe('SEALED_FILE_MISSING')

    const driftParts = happyParts()
    const driftBundle = writeBundle(driftParts)
    const drifted = path.join(driftBundle.dir, driftBundle.manifest.records[0].path)
    fs.appendFileSync(drifted, ' ')
    expect(
      rejectionCode(() =>
        aggregateReplay({
          gatePath: driftBundle.gatePath,
          taskSetPath: driftBundle.taskSetPath,
          manifestPath: driftBundle.manifestPath,
          allowSynthetic: true,
        }),
      ),
    ).toBe('SEALED_HASH_DRIFT')

    const missingPair = happyParts()
    missingPair.runs = missingPair.runs.filter(
      (run: any) =>
        !(run.task_id === 'synth-task-01' && run.end === 'dsh-desktop' && run.arm === 'candidate'),
    )
    expectReject(missingPair, 'MISSING_SEALED_RECORD')

    const duplicatePair = happyParts()
    const duplicate = clone(
      duplicatePair.runs.find(
        (run: any) =>
          run.task_id === 'synth-task-01' && run.end === 'dsh-web' && run.arm === 'baseline',
      ),
    )
    duplicate.record_id = 'run-duplicate-baseline'
    duplicatePair.runs.push(duplicate)
    expectReject(duplicatePair, 'DUPLICATE_RUN_RECORD')
  })

  it('rejects environment drift, wrong arm definitions and unexplained py bypasses', () => {
    const envDrift = happyParts()
    const drifted = envDrift.runs.find(
      (run: any) =>
        run.task_id === 'synth-task-01' && run.end === 'dsh-web' && run.arm === 'candidate',
    )
    drifted.environment.blender_version = '5.2.6'
    expectReject(envDrift, 'ENVIRONMENT_DRIFT')

    const wrongArm = happyParts()
    const wrong = wrongArm.runs.find(
      (run: any) =>
        run.task_id === 'synth-task-01' && run.end === 'dsh-web' && run.arm === 'candidate',
    )
    wrong.arm_definition_id = 'wrong-arm'
    expectReject(wrongArm, 'ARM_DEFINITION_MISMATCH')

    const missingReason = happyParts()
    const unexplained = missingReason.runs.find(
      (run: any) =>
        run.task_id === 'synth-task-01' && run.end === 'dsh-web' && run.arm === 'candidate',
    )
    unexplained.metrics.py_bypasses = [{ reason: '   ' }]
    expectReject(missingReason, 'PY_BYPASS_REASON_MISSING')
  })
})

describe('blind human review qualification, deduplication and adjudication', () => {
  it('rejects unqualified, conflicted or non-independent reviewers and duplicate slots', () => {
    const badQualification = happyParts()
    badQualification.reviews[0].reviewer.qualification_id = 'unknown-reviewer'
    expectReject(badQualification, 'REVIEWER_NOT_QUALIFIED')

    const tooJunior = happyParts()
    tooJunior.reviews[0].reviewer.years_experience = 1
    expectReject(tooJunior, 'REVIEWER_NOT_QUALIFIED')

    const notIndependent = happyParts()
    notIndependent.reviews[0].reviewer.independent = false
    expectReject(notIndependent, 'REVIEWER_NOT_INDEPENDENT')

    const conflict = happyParts()
    conflict.reviews[0].reviewer.conflict_of_interest = 'paid-by-candidate'
    expectReject(conflict, 'REVIEWER_CONFLICT')

    const excludedRole = happyParts()
    excludedRole.reviews[0].reviewer.roles = ['implementer']
    expectReject(excludedRole, 'REVIEWER_NOT_INDEPENDENT')

    const duplicateReviewer = happyParts()
    const secondSlot = clone(duplicateReviewer.reviews[0])
    secondSlot.review_id = 'review-second-slot-same-reviewer'
    duplicateReviewer.reviews.push(secondSlot)
    expectReject(duplicateReviewer, 'DUPLICATE_REVIEWER')

    const duplicateReview = happyParts()
    const reusedId = clone(duplicateReview.reviews[0])
    reusedId.reviewer.id = 'reviewer-99'
    duplicateReview.reviews.push(reusedId)
    expectReject(duplicateReview, 'DUPLICATE_REVIEW')
  })

  it('rejects unblinded reviews and objective-score substitution', () => {
    const unblinded = happyParts()
    unblinded.reviews[0].blinding.blinded = false
    expectReject(unblinded, 'REVIEW_NOT_BLINDED')

    const sawIdentity = happyParts()
    sawIdentity.reviews[0].blinding.reviewer_saw_arm_identity = true
    expectReject(sawIdentity, 'REVIEW_NOT_BLINDED')

    const fixedOrder = happyParts()
    fixedOrder.reviews[0].blinding.randomized_order = false
    expectReject(fixedOrder, 'REVIEW_NOT_BLINDED')

    const objectiveProxy = happyParts()
    objectiveProxy.reviews[0].review_kind = 'objective_proxy'
    objectiveProxy.reviews[0].reviewer.kind = 'objective-script'
    objectiveProxy.reviews[0].scores = {
      baseline: { objective: 1 },
      candidate: { objective: 1 },
    }
    expectReject(objectiveProxy, 'HUMAN_REVIEW_REQUIRED')

    const missingVisual = happyParts()
    missingVisual.reviews[0].scores = {
      baseline: { visual_quality: null },
      candidate: { visual_quality: 4 },
    }
    expectReject(missingVisual, 'HUMAN_REVIEW_REQUIRED')

    const outOfScale = happyParts()
    outOfScale.reviews[0].scores.candidate.visual_quality = 6
    expectReject(outOfScale, 'REVIEW_SCORE_INVALID')
  })

  it('returns insufficient evidence for missing human review coverage without objective substitution', () => {
    const parts = happyParts()
    parts.reviews = parts.reviews.filter(
      (review: any) =>
        !(
          review.task_id === 'synth-task-01' &&
          review.end === 'dsh-web' &&
          review.reviewer.id === 'reviewer-02'
        ),
    )
    const result: any = runBundle(parts)
    expect(result.ends['dsh-web'].verdict).toBe('insufficient_evidence')
    expect(result.ends['dsh-desktop'].verdict).toBe('pass')
    expect(result.ends['dsh-web'].visual.coverageRatio).toBeCloseTo(11 / 12, 10)
    expect(result.ends['dsh-web'].evidenceIssues.map((item: any) => item.id)).toContain(
      'review_coverage_below_minimum',
    )
  })

  it('requires an independent adjudicator for disagreements and uses the adjudicated score', () => {
    const parts = happyParts()
    const first = parts.reviews.find(
      (review: any) =>
        review.task_id === 'synth-task-01' &&
        review.end === 'dsh-web' &&
        review.reviewer.id === 'reviewer-01',
    )
    const second = parts.reviews.find(
      (review: any) =>
        review.task_id === 'synth-task-01' &&
        review.end === 'dsh-web' &&
        review.reviewer.id === 'reviewer-02',
    )
    first.scores.baseline.visual_quality = 3
    second.scores.baseline.visual_quality = 5
    const unresolved: any = runBundle(parts)
    expect(unresolved.ends['dsh-web'].verdict).toBe('insufficient_evidence')
    expect(unresolved.ends['dsh-desktop'].verdict).toBe('pass')
    expect(unresolved.ends['dsh-web'].visual.unresolvedDisagreements).toHaveLength(1)

    const adjudicated = happyParts()
    const a = adjudicated.reviews.find(
      (review: any) =>
        review.task_id === 'synth-task-01' &&
        review.end === 'dsh-web' &&
        review.reviewer.id === 'reviewer-01',
    )
    const b = adjudicated.reviews.find(
      (review: any) =>
        review.task_id === 'synth-task-01' &&
        review.end === 'dsh-web' &&
        review.reviewer.id === 'reviewer-02',
    )
    a.scores.baseline.visual_quality = 3
    b.scores.baseline.visual_quality = 5
    adjudicated.adjudications.push(
      makeAdjudication('synth-task-01', 'dsh-web', 'baseline', 'reviewer-03', 4),
    )
    const resolved: any = runBundle(adjudicated)
    expect(resolved.ends['dsh-web'].verdict).toBe('pass')
    expect(resolved.ends['dsh-web'].visual.baselineMean).toBeCloseTo(19 / 6, 10)
    expect(resolved.ends['dsh-web'].visual.candidateMean).toBeCloseTo(4, 10)
    expect(resolved.ends['dsh-web'].rows[0].visual.baseline).toBe(4)

    const conflictedAdjudicator = happyParts()
    conflictedAdjudicator.reviews.find(
      (review: any) =>
        review.task_id === 'synth-task-01' &&
        review.end === 'dsh-web' &&
        review.reviewer.id === 'reviewer-01',
    ).scores.baseline.visual_quality = 3
    conflictedAdjudicator.reviews.find(
      (review: any) =>
        review.task_id === 'synth-task-01' &&
        review.end === 'dsh-web' &&
        review.reviewer.id === 'reviewer-02',
    ).scores.baseline.visual_quality = 5
    conflictedAdjudicator.adjudications.push(
      makeAdjudication('synth-task-01', 'dsh-web', 'baseline', 'reviewer-01', 4),
    )
    expectReject(conflictedAdjudicator, 'ADJUDICATOR_NOT_INDEPENDENT')
  })

  it('rejects reviews with mismatched pair ids or inapplicable task-end pairs', () => {
    const wrongPair = happyParts()
    wrongPair.reviews[0].pair_id = 'dsh-desktop:synth-task-01'
    expectReject(wrongPair, 'PAIRING_MISMATCH')

    const wrongEnd = happyParts()
    wrongEnd.reviews[0].end = 'dsh-desktop'
    expectReject(wrongEnd, 'PAIRING_MISMATCH')
  })
})

describe('sampling, missing handling and category sufficiency', () => {
  it('returns insufficient evidence for too few paired tasks and category gaps', () => {
    const gate = approvedGate()
    const tooFew = makeTaskSet(gate, { taskCount: 5 })
    const tooFewResult: any = runBundle(happyParts({ gate, taskSet: tooFew }))
    expect(tooFewResult.ends['dsh-web'].verdict).toBe('insufficient_evidence')
    expect(tooFewResult.ends['dsh-desktop'].verdict).toBe('insufficient_evidence')
    expect(tooFewResult.ends['dsh-web'].evidenceIssues.map((item: any) => item.id)).toContain(
      'paired_tasks_below_minimum',
    )
    expect(tooFewResult.ends['dsh-web'].evidenceIssues.map((item: any) => item.id)).toContain(
      'category_minimum_not_met',
    )

    const categoryGap = makeTaskSet(gate, {
      taskCount: 6,
      categories: [
        'hard_surface',
        'hard_surface',
        'hard_surface',
        'hard_surface',
        'hard_surface',
        'hard_surface',
      ],
    })
    const categoryResult: any = runBundle(happyParts({ gate, taskSet: categoryGap }))
    expect(categoryResult.ends['dsh-web'].verdict).toBe('insufficient_evidence')
    expect(categoryResult.ends['dsh-web'].evidenceIssues.map((item: any) => item.id)).toContain(
      'category_minimum_not_met',
    )
  })

  it('keeps explicitly missing or aborted candidate runs as non-success evidence', () => {
    const parts = happyParts()
    const candidate = parts.runs.find(
      (run: any) =>
        run.task_id === 'synth-task-06' && run.end === 'dsh-web' && run.arm === 'candidate',
    )
    candidate.status = 'missing'
    candidate.status_reason = '合成候选记录缺失原因'
    candidate.objective.verdict = 'not_run'
    candidate.metrics = {
      rounds: 0,
      wall_time_ms: 0,
      input_tokens: 0,
      output_tokens: 0,
      ops_calls: 0,
      py_calls: 0,
      py_bypasses: [],
      rework_cycles: 0,
      human_takeovers: 0,
      crashes: 0,
    }
    parts.reviews = parts.reviews.filter(
      (review: any) => !(review.task_id === 'synth-task-06' && review.end === 'dsh-web'),
    )
    const result: any = runBundle(parts)
    expect(result.ends['dsh-web'].verdict).toBe('insufficient_evidence')
    expect(result.ends['dsh-web'].validPairCount).toBe(5)
    expect(result.ends['dsh-web'].missingOrAborted).toHaveLength(1)
    expect(result.ends['dsh-web'].missingOrAborted[0]).toMatchObject({
      task_id: 'synth-task-06',
      arm: 'candidate',
      status: 'missing',
      reason: '合成候选记录缺失原因',
    })
    expect(result.ends['dsh-web'].evidenceIssues.map((item: any) => item.id)).toContain(
      'paired_tasks_below_minimum',
    )
  })

  it('returns insufficient evidence when missing or aborted pairs exceed the gate limit', () => {
    const parts = happyParts()
    for (const taskId of ['synth-task-05', 'synth-task-06']) {
      const candidate = parts.runs.find(
        (run: any) => run.task_id === taskId && run.end === 'dsh-web' && run.arm === 'candidate',
      )
      candidate.status = 'aborted'
      candidate.status_reason = '合成中止原因'
      candidate.objective.verdict = 'not_run'
      candidate.metrics = {
        rounds: 0,
        wall_time_ms: 0,
        input_tokens: 0,
        output_tokens: 0,
        ops_calls: 0,
        py_calls: 0,
        py_bypasses: [],
        rework_cycles: 0,
        human_takeovers: 0,
        crashes: 0,
      }
    }
    parts.reviews = parts.reviews.filter(
      (review: any) =>
        !(
          review.end === 'dsh-web' &&
          (review.task_id === 'synth-task-05' || review.task_id === 'synth-task-06')
        ),
    )
    const result: any = runBundle(parts)
    expect(result.ends['dsh-web'].verdict).toBe('insufficient_evidence')
    expect(result.ends['dsh-web'].missingOrAborted).toHaveLength(2)
    expect(result.ends['dsh-web'].evidenceIssues.map((item: any) => item.id)).toContain(
      'missing_or_aborted_above_maximum',
    )
  })

  it('treats a missing or aborted baseline as insufficient evidence, not a candidate win', () => {
    const parts = happyParts()
    const baseline = parts.runs.find(
      (run: any) =>
        run.task_id === 'synth-task-06' && run.end === 'dsh-web' && run.arm === 'baseline',
    )
    baseline.status = 'aborted'
    baseline.status_reason = '合成基线中止原因'
    baseline.objective.verdict = 'not_run'
    baseline.metrics = {
      rounds: 0,
      wall_time_ms: 0,
      input_tokens: 0,
      output_tokens: 0,
      ops_calls: 0,
      py_calls: 0,
      py_bypasses: [],
      rework_cycles: 0,
      human_takeovers: 0,
      crashes: 0,
    }
    parts.reviews = parts.reviews.filter(
      (review: any) => !(review.task_id === 'synth-task-06' && review.end === 'dsh-web'),
    )
    const result: any = runBundle(parts)
    expect(result.ends['dsh-web'].verdict).toBe('insufficient_evidence')
    expect(result.ends['dsh-web'].evidenceIssues.map((item: any) => item.id)).toContain(
      'baseline_missing_or_aborted',
    )
    expect(result.ends['dsh-desktop'].verdict).toBe('pass')
  })
})

describe('pending local candidate intake', () => {
  const expectedCategories = ['hard_surface', 'soft_or_mixed', 'procedural']

  it('keeps candidate intake pending, unfrozen and non-runnable under the approved gate', () => {
    expect(REAL_TASKS.status).toBe('pending_privacy_authorization')
    expect(REAL_TASKS.frozen).toBe(false)
    expect(REAL_TASKS.tasks).toEqual([])
    expect(REAL_TASKS.candidate_intake).toMatchObject({
      status: 'pending_candidate_review',
      frozen: false,
      runnable: false,
      formal_replay_authorized: false,
      authorized_scope: 'local_candidate_organization_only',
    })
    expect(REAL_TASKS.candidate_intake.authorization_ref).toBe('ask_91a659912f7cbe496e80adef')
    expect(REAL_GATE.status).toBe('approved')
    expect(REAL_GATE.frozen).toBe(true)
    expect(REAL_GATE.approval.status).toBe('approved')
    const summary = validateCandidateIntake(REAL_TASKS)
    expect(summary).toMatchObject({
      status: 'pending_candidate_review',
      frozen: false,
      runnable: false,
      candidateCount: 6,
    })
    expect(summary.categoryCounts).toEqual({
      hard_surface: 2,
      soft_or_mixed: 2,
      procedural: 2,
    })
  })

  it('lists at least two redacted candidates per category with required facts and missing raw answers', () => {
    const candidates = REAL_TASKS.candidates
    expect(Array.isArray(candidates)).toBe(true)
    expect(candidates.length).toBeGreaterThanOrEqual(6)
    for (const category of expectedCategories) {
      expect(
        candidates.filter((item: any) => item.category === category).length,
      ).toBeGreaterThanOrEqual(2)
    }
    const ids = new Set<string>()
    for (const candidate of candidates) {
      expect(candidate.candidate_id).toMatch(/^cand-(hs|sm|pr)-0[1-9]$/)
      expect(ids.has(candidate.candidate_id)).toBe(false)
      ids.add(candidate.candidate_id)
      expect(candidate.status).toBe('pending_candidate_review')
      expect(candidate.frozen).toBe(false)
      expect(candidate.runnable).toBe(false)
      expect(candidate.difficulty).toMatch(/^(medium|hard)$/)
      expect(typeof candidate.purpose).toBe('string')
      expect(candidate.purpose.length).toBeGreaterThan(10)
      expect(candidate.acceptance_requirements.length).toBeGreaterThan(0)
      expect(
        candidate.acceptance_requirements.every(
          (value: any) => typeof value === 'string' && value.trim().length > 0,
        ),
      ).toBe(true)
      expect(candidate.target_hosts).toEqual(expect.arrayContaining(['dsh-web', 'dsh-desktop']))
      expect(candidate.host_applicability).toMatchObject({
        'dsh-web': 'pending_verification',
        'dsh-desktop': 'pending_verification',
      })
      expect(candidate.reference_asset_types.length).toBeGreaterThan(0)
      expect(candidate.missing_reference_items.length).toBeGreaterThan(0)
      expect(candidate.old_delivery_evidence).toMatchObject({ raw_original_answer: 'missing' })
      expect(candidate.old_delivery_evidence.summary.length).toBeGreaterThan(10)
      expect(candidate.old_delivery_evidence.shortcomings.length).toBeGreaterThan(0)
      expect(candidate.missing_items.length).toBeGreaterThan(0)
      expect(candidate.privacy).toMatchObject({
        authorization_scope: 'local_candidate_organization_only',
      })
      expect(candidate.privacy.source_index_ref).toBe(`local-index:${candidate.candidate_id}`)
      expect(candidate.privacy.redaction.length).toBeGreaterThan(5)
      const serialized = JSON.stringify(candidate)
      expect(serialized).not.toMatch(/[A-Za-z]:[\\/]|https?:\/\/|\\\\/)
      expect(serialized).not.toContain('.blend')
    }
  })

  it('rejects tampered pending candidate status, freezing, runnable flags or premature promotion', () => {
    const code = (mutator: (copy: any) => void) => {
      const copy = clone(REAL_TASKS)
      mutator(copy)
      return rejectionCode(() => validateCandidateIntake(copy))
    }
    expect(
      code((copy) => {
        copy.candidate_intake.status = 'frozen'
      }),
    ).toBe('CANDIDATE_INTAKE_NOT_PENDING')
    expect(
      code((copy) => {
        copy.candidate_intake.frozen = true
      }),
    ).toBe('CANDIDATE_INTAKE_NOT_PENDING')
    expect(
      code((copy) => {
        copy.candidate_intake.runnable = true
      }),
    ).toBe('CANDIDATE_INTAKE_RUNNABLE_FORBIDDEN')
    expect(
      code((copy) => {
        copy.candidate_intake.formal_replay_authorized = true
      }),
    ).toBe('CANDIDATE_INTAKE_RUNNABLE_FORBIDDEN')
    expect(
      code((copy) => {
        copy.candidates[0].status = 'frozen'
      }),
    ).toBe('CANDIDATE_NOT_PENDING')
    expect(
      code((copy) => {
        copy.candidates[0].frozen = true
      }),
    ).toBe('CANDIDATE_NOT_PENDING')
    expect(
      code((copy) => {
        copy.candidates[0].runnable = true
      }),
    ).toBe('CANDIDATE_RUNNABLE_FORBIDDEN')
    expect(
      code((copy) => {
        copy.tasks = [clone(copy.candidates[0])]
      }),
    ).toBe('CANDIDATE_PROMOTED_WITHOUT_REVIEW')
  })

  it('does not treat pending candidates as formal frozen tasks', () => {
    const pending = { ...clone(REAL_TASKS), synthetic: true }
    expect(pending.tasks).toEqual([])
    expect(rejectionCode(() => validateTaskSet(pending, approvedGate()))).toBe(
      'TASK_SET_PENDING_PRIVACY_AUTHORIZATION',
    )
    const promoted = clone(REAL_TASKS)
    promoted.synthetic = true
    promoted.status = 'frozen'
    promoted.frozen = true
    promoted.authorization = {
      status: 'authorized',
      authorized_by: 'synthetic-user',
      authorized_at: '2026-12-28T00:00:00Z',
      scope: 'synthetic-test-only',
      recorded_ref: 'synthetic-test-only',
    }
    promoted.tasks = [clone(REAL_TASKS.candidates[0])]
    expect(rejectionCode(() => validateTaskSet(promoted, approvedGate()))).toBe(
      'CANDIDATE_PROMOTED_WITHOUT_REVIEW',
    )
  })
})
