/**
 * 9.1 双端混合建模黄金闭环验收：汽车外壳类硬表面子任务。
 *
 * 本测试校验冻结的原创车壳规格 fixture、报告中的结构化双端真实运行证据，以及
 * 证据被篡改/缺失时的失败关闭。真实运行由隔离的官方 DSH Web 0.4.0-alpha.2 与
 * 官方 DSH Desktop 0.4.0-alpha.2 分别安装同一 3.1.0-alpha.2 打包插件与 Gateway，
 * 在 blender-modeling 会话内以无模型推理的本地验收扩展经公开 tools.execute/run_code
 * 驱动真实 Blender 4.2.23 (d0cbe84903e8)；不使用付费模型回放，也不以单端成功代替双端。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pkgPath } from '../../../helpers/pkg'

type Json = Record<string, unknown>

const FIXTURE_PATH = pkgPath('tests', 'fixtures', 'modeling', 'golden-hard-surface-task.json')
const REPORT_PATH = pkgPath('docs', 'modeling', 'golden-task-report.md')
const FENCE = String.fromCharCode(96).repeat(3)
const CHECK_KEYS = [
  'bridgeBound',
  'doctor',
  'doctorOnce',
  'attached',
  'catalogSelected',
  'expectedOps',
  'noPyWrites',
  'receiptsOk',
  'geometryChecks',
  'evaluationExpected',
  'evidenceSubmitted',
  'taskCompleted',
  'taskReadDone',
  'imagesCaptured',
  'rolloutConfigured',
  'noInference',
  'preStepRejected',
]
const END_KEYS = [
  'target',
  'hostVersion',
  'packageSHA256',
  'blender',
  'blenderBuild',
  'permissionMode',
  'preset',
  'tools',
  'doctor',
  'modelSteps',
  'preStepRejected',
  'gatewayClosed',
  'rolloutSlices',
  'ops',
  'modelingOps',
  'pyCalls',
  'catalogCalls',
  'seeCalls',
  'timing',
  'images',
  'observations',
  'stacks',
  'tuning',
  'bakeTrail',
  'evaluation',
  'task',
  'checks',
  'artifacts',
]
const OBSERVATION_KEYS = [
  'bodyCreated',
  'canopyCreated',
  'wheelFrontCreated',
  'wheelRearCreated',
  'ducktailCreated',
  'base',
  'bodyLive',
  'canopyLive',
  'ducktailLive',
  'bodyTuned',
  'bodyBaked',
  'bodyBakedBase',
  'canopyBaked',
  'ducktailBaked',
]

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function sha256Hex(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}
function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}
function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(label + ' must be a finite number')
  }
  return value
}

function loadFixture(): Json {
  const raw = readFileSync(FIXTURE_PATH, 'utf8')
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed)) throw new Error('fixture must be an object')
  return parsed
}

function validateFixture(fixture: Json): void {
  expect(fixture.schema_version).toBe(1)
  expect(fixture.kind).toBe('modeling-golden-hard-surface-task')
  expect(fixture.id).toBe('golden-car-shell-v1')
  expect(typeof fixture.title).toBe('string')
  expect(String(fixture.title)).toContain('原创')
  expect(String(fixture.originality)).toMatch(/无品牌|原创/)
  expect(fixture.targets).toEqual(['dsh-web', 'dsh-desktop'])

  const pkg = fixture.package as Json
  expect(pkg.name).toBe('dsh-blender-plugin')
  expect(pkg.version).toBe('3.1.0-alpha.2')
  expect(pkg.sha256).toBe('11d3f0777fb934ceba54aefe3d91a76bec8754fc18ba90c40d23de572d096a6b')
  expect(pkg.source_commit).toBe('f488b89')

  const env = fixture.environment as Json
  expect(env.host_version).toBe('0.4.0-alpha.2')
  expect(env.blender_version).toBe('4.2.23')
  expect(env.blender_build).toBe('d0cbe84903e8')
  expect(env.preset).toBe('blender-modeling')
  expect(env.model_inference).toBe(false)
  expect(env.rollout_slices).toEqual([
    '2.1',
    '2.2',
    '2.3',
    '2.8',
    '2.9',
    '3.6',
    '3.7',
    '4.1',
    '4.2',
    '4.9',
    '4.10',
    '6.7',
    '6.9',
    '8.2',
    '8.3',
  ])

  const units = fixture.units as Json
  expect(units.length).toBe('mm')
  expect(units.angle).toBe('deg')

  const spec = fixture.spec as Json
  const body = spec.body_shell as Json
  expect(body.op).toBe('modeling_stack_create')
  expect(body.axis).toBe('X')
  expect(body.cap).toBe(true)
  const sections = body.sections_mm as unknown[]
  expect(Array.isArray(sections)).toBe(true)
  expect(sections.length).toBe(2)
  for (const section of sections) {
    expect(isRecord(section)).toBe(true)
    expect((section as Json).points).toHaveLength(3)
  }
  const canopy = spec.canopy as Json
  expect(canopy.op).toBe('modeling_stack_create')
  expect((canopy.sections_mm as unknown[]).length).toBe(2)
  for (const section of canopy.sections_mm as unknown[]) {
    expect((section as Json).points).toHaveLength(4)
  }
  const wheels = spec.wheels as Json[]
  expect(wheels).toHaveLength(2)
  expect(wheels.map((w) => w.name)).toEqual(['WheelFront', 'WheelRear'])
  expect(wheels[0].center_x_mm).toBe(1350)
  expect(wheels[1].center_x_mm).toBe(-1300)
  for (const wheel of wheels) {
    const radius = finiteNumber(wheel.radius_mm, 'wheel.radius_mm')
    const centerZ = finiteNumber(wheel.center_z_mm, 'wheel.center_z_mm')
    expect(radius).toBe(300)
    expect(wheel.segments).toBe(12)
    expect(centerZ - radius).toBe(0)
    expect(finiteNumber(wheel.y0_mm, 'wheel.y0_mm')).toBeLessThan(-800)
    expect(finiteNumber(wheel.y1_mm, 'wheel.y1_mm')).toBeGreaterThan(800)
  }
  const duck = spec.ducktail as Json
  expect(duck.op).toBe('modeling_stack_create')
  expect(duck.axis).toBe('Y')
  expect((duck.sections_mm as unknown[]).length).toBe(2)
  for (const section of duck.sections_mm as unknown[]) {
    expect((section as Json).points).toHaveLength(4)
  }

  const effects = spec.effects as Json
  const bodyBevel = effects.body_bevel as Json
  expect(bodyBevel.effect).toBe('bevel')
  expect(bodyBevel.initial).toEqual({ width_mm: 10, segments: 1, angle_deg: 30 })
  expect(bodyBevel.tuned).toEqual({ width_mm: 18 })
  expect(bodyBevel.persistence).toBe('keep_live')
  expect((effects.canopy_bevel as Json).parameters).toEqual({
    width_mm: 6,
    segments: 1,
    angle_deg: 30,
  })
  expect((effects.ducktail_bevel as Json).parameters).toEqual({
    width_mm: 6,
    segments: 1,
    angle_deg: 30,
  })

  const views = spec.views as Json[]
  expect(views).toHaveLength(4)
  expect(views.map((v) => v.id)).toEqual(fixture.expected_see_ids)
  for (const view of views) {
    expect(view.viewpoint).toBe('custom')
    expect(typeof view.from).toBe('string')
    expect(typeof view.look_at).toBe('string')
    expect(view.expected_size).toEqual([1024, 576])
  }

  const budgets = spec.budgets as Json[]
  expect(
    budgets.some(
      (b) =>
        b.kind === 'hard' &&
        b.metric === 'triangle-count' &&
        b.unit === 'count' &&
        Number(b.limit) === 4000,
    ),
  ).toBe(true)
  const requirements = spec.requirements as Json
  expect(same(requirements.budgets, budgets)).toBe(true)

  const geometry = fixture.geometry_checks as Json
  const bounds = geometry.bounds_mm as Json
  const min = bounds.min as number[]
  const max = bounds.max as number[]
  const size = bounds.size as number[]
  expect(max.map((v, i) => Number((v - min[i]).toFixed(3)))).toEqual(size)
  expect(size).toEqual([4200, 1571.4, 647.1])
  expect(geometry.triangles_max).toBe(4000)
  expect(geometry.evaluation_payload_limit_chars).toBe(16000)

  const evaluation = fixture.evaluation_expectation as Json
  expect(evaluation.verdict).toBe('degraded')
  expect(evaluation.delivery).toBe('blocked')
  expect(evaluation.coverage).toBe('partial')
  expect(evaluation.findings).toBe(0)
  expect(evaluation.geometry_evidence_coverage).toBe('complete')
  expect(String(evaluation.note)).toMatch(/degraded/)
  expect(String(evaluation.note)).toMatch(/16000/)

  const expectedOps = fixture.expected_ops as string[]
  expect(same(expectedOps, spec.expected_ops)).toBe(true)
  expect(expectedOps).toHaveLength(25)
  expect(expectedOps[0]).toBe('modeling_task_create')
  expect(expectedOps).toContain('modeling_stack_create')
  expect(expectedOps).toContain('modeling_effect_add')
  expect(expectedOps).toContain('modeling_effect_set')
  expect(expectedOps).toContain('modeling_observe')
  expect(expectedOps).toContain('modeling_evaluate')
  expect(expectedOps).toContain('modeling_effect_bake')
  expect(expectedOps).toContain('modeling_task_evidence')
  expect(expectedOps).toContain('modeling_task_complete')
  expect(expectedOps[expectedOps.length - 1]).toBe('modeling_task_read')
  expect(expectedOps).not.toContain('blender_py')
  expect((fixture.forbidden_standard_path as string[]).some((v) => v.includes('blender_py'))).toBe(
    true,
  )
  const catalogRequired = spec.catalog_required_ops as string[]
  expect(catalogRequired).toContain('modeling_effect_add')
  expect(catalogRequired).toContain('modeling_stack_create')
  expect(catalogRequired).toContain('modeling_evaluate')
  expect(spec.progress_notes).toHaveLength(2)

  const reportMeta = fixture.report as Json
  expect(reportMeta.path).toBe('docs/modeling/golden-task-report.md')
  expect(reportMeta.evidence_root).toBe('$EVIDENCE_ROOT')
  expect(reportMeta.evidence_json_marker).toBe('golden-task-evidence')
}

function parseReportEvidence(markdown: string): Json {
  const pattern = new RegExp(FENCE + 'json\\s+golden-task-evidence\\s*\\n([\\s\\S]*?)\\n' + FENCE)
  const match = markdown.match(pattern)
  if (!match) throw new Error('report evidence block missing')
  const parsed: unknown = JSON.parse(match[1])
  if (!isRecord(parsed)) throw new Error('report evidence must be an object')
  return parsed
}

function validateEnd(
  end: unknown,
  target: 'web' | 'desktop',
  fixture: Json,
  problems: string[],
): void {
  const need = (cond: boolean, label: string) => {
    if (!cond) problems.push(target + ':' + label)
  }
  if (!isRecord(end)) {
    problems.push(target + ':missing')
    return
  }
  for (const key of END_KEYS) need(Object.hasOwn(end, key), 'field-' + key)
  need(end.target === target, 'target')
  const env = fixture.environment as Json
  const pkg = fixture.package as Json
  const expectation = fixture.evaluation_expectation as Json
  need(end.hostVersion === env.host_version, 'hostVersion')
  need(end.packageSHA256 === pkg.sha256, 'packageSHA256')
  need(same(end.blender, [4, 2, 23]), 'blender')
  need(end.blenderBuild === env.blender_build, 'blenderBuild')
  need(end.preset === env.preset, 'preset')
  need(same(end.rolloutSlices, env.rollout_slices), 'rolloutSlices')
  need(
    end.permissionMode === (target === 'web' ? 'danger-full-access' : 'read-only'),
    'permissionMode',
  )
  need(isRecord(end.tools), 'tools')
  if (isRecord(end.tools)) {
    for (const tool of [
      'blenderOp',
      'blenderPy',
      'blenderSee',
      'blenderSession',
      'blenderInspect',
      'runCode',
    ]) {
      need(end.tools[tool] === true, 'tool-' + tool)
    }
  }
  need(end.doctor === true, 'doctor')
  need(end.modelSteps === 0, 'modelSteps')
  need(typeof end.preStepRejected === 'number' && end.preStepRejected >= 1, 'preStepRejected')
  need(end.gatewayClosed === true, 'gatewayClosed')
  need(end.pyCalls === 0, 'pyCalls')
  need(end.catalogCalls === 3, 'catalogCalls')
  need(end.seeCalls === 4, 'seeCalls')
  const expectedOps = fixture.expected_ops as string[]
  need(same(end.modelingOps, expectedOps), 'modelingOps')
  need(Array.isArray(end.ops) && same(end.ops, expectedOps), 'ops')

  const timing = end.timing
  need(isRecord(timing), 'timing')
  if (isRecord(timing)) {
    need(typeof timing.runCodeMs === 'number' && timing.runCodeMs > 0, 'runCodeMs')
    need(typeof timing.codeBytes === 'number' && timing.codeBytes > 1000, 'codeBytes')
    need(typeof timing.renderedBytes === 'number' && timing.renderedBytes > 0, 'renderedBytes')
    need(typeof timing.valueBytes === 'number' && timing.valueBytes > 0, 'valueBytes')
    need(timing.toolCallCount === 32, 'toolCallCount')
    need(timing.modelingOpCount === expectedOps.length, 'modelingOpCount')
    need(timing.pyCallCount === 0, 'timingPy')
    need(
      Array.isArray(timing.stepTimings) && timing.stepTimings.length === timing.toolCallCount,
      'stepTimings',
    )
  }

  const checks = end.checks
  need(isRecord(checks), 'checks')
  if (isRecord(checks)) {
    need(same(Object.keys(checks).sort(), [...CHECK_KEYS].sort()), 'checkKeys')
    for (const key of CHECK_KEYS) need(checks[key] === true, 'check-' + key)
  }

  const images = end.images
  const viewIds = fixture.expected_see_ids as string[]
  need(Array.isArray(images) && images.length === viewIds.length, 'imagesCount')
  if (Array.isArray(images)) {
    need(
      same(
        images.map((i) => (isRecord(i) ? i.id : null)),
        viewIds,
      ),
      'imageIds',
    )
    const hashes = new Set<string>()
    for (const image of images) {
      if (!isRecord(image)) {
        need(false, 'imageShape')
        continue
      }
      need(image.saved === true, 'imageSaved-' + String(image.id))
      need(sha256Hex(image.sha256), 'imageSha-' + String(image.id))
      if (sha256Hex(image.sha256)) hashes.add(String(image.sha256))
      need(typeof image.bytes === 'number' && image.bytes > 1000, 'imageBytes-' + String(image.id))
      need(image.width === 1024 && image.height === 576, 'imageSize-' + String(image.id))
      need(image.mediaType === 'image/png', 'imageMedia-' + String(image.id))
      need(image.attachmentShaMatches === true, 'imageAttachmentSha-' + String(image.id))
      need(image.viewEvidenceReason === 'no_source', 'imageViewEvidence-' + String(image.id))
      need(
        typeof image.file === 'string' &&
          image.file.startsWith('$EVIDENCE_ROOT/') &&
          !image.file.includes('\\') &&
          image.file.endsWith('.png'),
        'imageFile-' + String(image.id),
      )
    }
    need(hashes.size === viewIds.length, 'imagesDistinct')
  }

  const observations = end.observations
  need(isRecord(observations), 'observations')
  if (isRecord(observations)) {
    need(same(Object.keys(observations).sort(), [...OBSERVATION_KEYS].sort()), 'observationKeys')
    for (const key of OBSERVATION_KEYS) {
      const obs = observations[key]
      need(isRecord(obs) && sha256Hex(obs.digest), 'obsDigest-' + key)
      if (!isRecord(obs)) continue
      need(obs.coverage === 'complete', 'obsCoverage-' + key)
      need(obs.empty === false, 'obsEmpty-' + key)
      need(isRecord(obs.counts), 'obsCounts-' + key)
      need(isRecord(obs.bounds), 'obsBounds-' + key)
      if (isRecord(obs.counts)) {
        need(typeof obs.counts.triangles === 'number' && obs.counts.triangles > 0, 'obsTris-' + key)
        need(typeof obs.counts.vertices === 'number' && obs.counts.vertices > 0, 'obsVerts-' + key)
      }
    }
    const baked = observations.bodyBaked as Json
    const tuned = observations.bodyTuned as Json
    const live = observations.bodyLive as Json
    need(isRecord(baked) && isRecord(tuned) && isRecord(live), 'obsCore')
    if (isRecord(baked) && isRecord(tuned) && isRecord(live)) {
      need(baked.digest === tuned.digest, 'bakePreservesDigest')
      need(tuned.digest !== live.digest, 'tweakChangesDigest')
      need(same(baked.counts, tuned.counts), 'bakePreservesCounts')
      need(same(baked.bounds, tuned.bounds), 'bakePreservesBounds')
      const geometry = fixture.geometry_checks as Json
      const expectedBounds = geometry.bounds_mm as Json
      const tolerance = Number(expectedBounds.tolerance_mm)
      const bounds = baked.bounds as Json
      need(
        Array.isArray(bounds.min) && Array.isArray(bounds.max) && Array.isArray(bounds.size),
        'boundsShape',
      )
      if (Array.isArray(bounds.min) && Array.isArray(bounds.max) && Array.isArray(bounds.size)) {
        const expMin = expectedBounds.min as number[]
        const expMax = expectedBounds.max as number[]
        const expSize = expectedBounds.size as number[]
        // Observations are in Blender scene units (metres); fixture bounds are millimetres.
        const bMin = (bounds.min as number[]).map((v) => v * 1000)
        const bMax = (bounds.max as number[]).map((v) => v * 1000)
        const bSize = (bounds.size as number[]).map((v) => v * 1000)
        need(
          bMin.every((v, i) => Math.abs(v - expMin[i]) <= tolerance),
          'boundsMin',
        )
        need(
          bMax.every((v, i) => Math.abs(v - expMax[i]) <= tolerance),
          'boundsMax',
        )
        need(
          bSize.every((v, i) => Math.abs(v - expSize[i]) <= tolerance * 2),
          'boundsSize',
        )
        need(Math.abs(bMin[1] + bMax[1]) <= 2, 'boundsSymmetry')
      }
      const counts = baked.counts as Json
      need(counts.boundary_edges === 0 && counts.loose_edges === 0, 'topologyClean')
      need(
        typeof counts.triangles === 'number' && counts.triangles <= Number(geometry.triangles_max),
        'budgetWithin',
      )
      const pinned = geometry.expected as Json
      if (isRecord(pinned)) {
        if (isRecord(pinned.counts)) need(same(counts, pinned.counts), 'pinnedCounts')
        if (isRecord(pinned.digests)) {
          need((pinned.digests as Json).tuned === tuned.digest, 'pinnedTunedDigest')
          need((pinned.digests as Json).baked === baked.digest, 'pinnedBakedDigest')
          need((pinned.digests as Json).live === live.digest, 'pinnedLiveDigest')
        }
      }
    }
  }

  const stacks = end.stacks
  need(isRecord(stacks), 'stacks')
  if (isRecord(stacks)) {
    need(same(stacks.bodyLive, ['bevel']), 'stackBodyLive')
    need(same(stacks.canopyLive, ['bevel']), 'stackCanopyLive')
    need(same(stacks.ducktailLive, ['bevel']), 'stackDuckLive')
    need(same(stacks.bodyBaked, []), 'stackBodyBaked')
    need(same(stacks.canopyBaked, []), 'stackCanopyBaked')
    need(same(stacks.ducktailBaked, []), 'stackDuckBaked')
  }
  need(isRecord(end.tuning), 'tuning')
  if (isRecord(end.tuning)) {
    const changed = end.tuning.changed as string[]
    need(Array.isArray(changed) && changed.includes('width_mm'), 'tuningChanged')
  }
  need(Array.isArray(end.bakeTrail) && end.bakeTrail.length === 3, 'bakeTrail')
  if (Array.isArray(end.bakeTrail)) {
    need(
      same(
        end.bakeTrail.map((b) => (isRecord(b) ? b.target : null)),
        ['body', 'canopy', 'ducktail'],
      ),
      'bakeTrailTargets',
    )
  }

  const evaluation = end.evaluation
  need(isRecord(evaluation), 'evaluation')
  if (isRecord(evaluation)) {
    need(evaluation.verdict === expectation.verdict, 'verdict')
    need(evaluation.delivery === expectation.delivery, 'delivery')
    need(evaluation.coverage === expectation.coverage, 'coverage')
    need(evaluation.findingsCount === expectation.findings, 'findings')
    need(evaluation.declarationsCount === 0, 'declarations')
    need(
      typeof evaluation.evidenceId === 'string' &&
        evaluation.evidenceId.startsWith('eval-') &&
        evaluation.evidenceId.endsWith('-geometry'),
      'evidenceId',
    )
    need(evaluation.evidenceCoverage === expectation.geometry_evidence_coverage, 'evidenceCoverage')
    need(
      evaluation.evidenceRuleVersion ===
        'evaluation-rules:v1:fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a',
      'ruleVersion',
    )
  }
  const task = end.task
  need(isRecord(task), 'task')
  if (isRecord(task)) {
    need(typeof task.id === 'string' && task.id.length >= 8, 'taskId')
    need(task.acceptanceVersion === 1, 'taskVersion')
    need(task.done === true, 'taskDone')
    need(task.staleDone === false, 'taskStaleDone')
    need(task.completionPresent === true, 'taskCompletion')
    need(task.evidenceFresh === true, 'taskEvidenceFresh')
    need(
      Array.isArray(task.evidenceIds) &&
        task.evidenceIds.length === 1 &&
        isRecord(evaluation) &&
        task.evidenceIds[0] === evaluation.evidenceId,
      'taskEvidenceIds',
    )
  }
  const artifacts = end.artifacts
  need(isRecord(artifacts), 'artifacts')
  if (isRecord(artifacts)) {
    for (const key of ['runRoot', 'resultFile', 'hostLog', 'imagesDir', 'trial']) {
      const value = artifacts[key]
      need(
        typeof value === 'string' && value.startsWith('$EVIDENCE_ROOT/') && !value.includes('\\'),
        'artifact-' + key,
      )
    }
  }
}

function validateEvidence(fixture: Json, evidence: Json): string[] {
  const problems: string[] = []
  if (evidence.schema_version !== 1) problems.push('schema_version')
  if (evidence.kind !== 'modeling-golden-evidence') problems.push('kind')
  if (evidence.task_id !== fixture.id) problems.push('task_id')
  const ends = evidence.ends
  if (!isRecord(ends)) return [...problems, 'ends']
  validateEnd(ends.web, 'web', fixture, problems)
  validateEnd(ends.desktop, 'desktop', fixture, problems)
  if (isRecord(ends.web) && isRecord(ends.desktop)) {
    const web = ends.web
    const desktop = ends.desktop
    const webObs = web.observations as Json
    const deskObs = desktop.observations as Json
    if (isRecord(webObs) && isRecord(deskObs)) {
      for (const key of OBSERVATION_KEYS) {
        const a = webObs[key] as Json
        const b = deskObs[key] as Json
        if (!isRecord(a) || !isRecord(b) || a.digest !== b.digest)
          problems.push('cross-digest-' + key)
        if (isRecord(a) && isRecord(b) && !same(a.counts, b.counts))
          problems.push('cross-counts-' + key)
        if (isRecord(a) && isRecord(b) && !same(a.bounds, b.bounds))
          problems.push('cross-bounds-' + key)
      }
    }
    const webEval = web.evaluation as Json
    const deskEval = desktop.evaluation as Json
    if (isRecord(webEval) && isRecord(deskEval)) {
      for (const key of [
        'verdict',
        'delivery',
        'coverage',
        'evidenceCoverage',
        'evidenceRuleVersion',
        'findingsCount',
      ]) {
        if (!same(webEval[key], deskEval[key])) problems.push('cross-eval-' + key)
      }
    }
    if (web.packageSHA256 !== desktop.packageSHA256) problems.push('cross-package')
    if (web.hostVersion !== desktop.hostVersion) problems.push('cross-host')
    if (!same(web.modelingOps, desktop.modelingOps)) problems.push('cross-ops')
    if (web.task && desktop.task && isRecord(web.task) && isRecord(desktop.task)) {
      if (web.task.id === desktop.task.id) problems.push('cross-task-id-must-differ')
    }
    if (isRecord(web.timing) && isRecord(desktop.timing)) {
      if (!(Number(web.timing.runCodeMs) > 0) || !(Number(desktop.timing.runCodeMs) > 0))
        problems.push('cross-timing')
    }
  }
  return problems
}

function loadReportEvidence(): { markdown: string; evidence: Json } {
  const markdown = readFileSync(REPORT_PATH, 'utf8')
  return { markdown, evidence: parseReportEvidence(markdown) }
}

describe('9.1 golden hard-surface car-shell task fixture', () => {
  it('freezes an original, layered, measurable car-shell specification with fixed geometry and budget checks', () => {
    const fixture = loadFixture()
    validateFixture(fixture)
  })

  it('pins the verified package, official host, Blender build and rollout slices', () => {
    const fixture = loadFixture()
    const pkg = fixture.package as Json
    expect(pkg.sha256).toBe('11d3f0777fb934ceba54aefe3d91a76bec8754fc18ba90c40d23de572d096a6b')
    expect((fixture.environment as Json).host_version).toBe('0.4.0-alpha.2')
    expect((fixture.environment as Json).blender_build).toBe('d0cbe84903e8')
    expect((fixture.spec as Json).views).toHaveLength(4)
    expect((fixture.expected_ops as string[]).length).toBe(25)
  })
})

describe('9.1 dual-end golden task evidence in report', () => {
  it('records both DSH Web and DSH Desktop real runs with matching receipts, images, evidence and ledger task', () => {
    const fixture = loadFixture()
    const { markdown, evidence } = loadReportEvidence()
    expect(validateEvidence(fixture, evidence)).toEqual([])
    expect(markdown).toContain('DSH Web')
    expect(markdown).toContain('DSH Desktop')
    expect(markdown).toContain('0.4.0-alpha.2')
    expect(markdown).toContain('4.2.23')
    expect(markdown).toContain('d0cbe84903e8')
    expect(markdown).toContain('$EVIDENCE_ROOT')
    expect(markdown).toContain('no_source')
    expect(markdown).toContain('11d3f0777fb934ceba54aefe3d91a76bec8754fc18ba90c40d23de572d096a6b')
    expect(markdown).toMatch(/无推理|未启动正式历史模型回放/)
  })

  it('rejects tampered, incomplete, single-end or fabricated evidence', () => {
    const fixture = loadFixture()
    const { evidence } = loadReportEvidence()
    const clone = (): Json => JSON.parse(JSON.stringify(evidence)) as Json
    const mutate = (fn: (copy: Json) => void): string[] => {
      const copy = clone()
      fn(copy)
      return validateEvidence(fixture, copy)
    }
    expect(
      mutate((c) => {
        delete (c.ends as Json).desktop
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;((c.ends as Json).web as Json).packageSHA256 = '0'.repeat(64)
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;((c.ends as Json).web as Json).pyCalls = 1
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;(((c.ends as Json).web as Json).modelingOps as string[]).reverse()
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;((((c.ends as Json).web as Json).observations as Json).bodyBaked as Json).digest =
          '1'.repeat(64)
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;(((c.ends as Json).web as Json).task as Json).done = false
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;(((c.ends as Json).web as Json).task as Json).evidenceFresh = false
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;(((c.ends as Json).web as Json).evaluation as Json).verdict = 'pass'
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;(((c.ends as Json).desktop as Json).images as unknown[]).pop()
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;(((c.ends as Json).web as Json).images as Json[])[0].attachmentShaMatches = false
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;(((c.ends as Json).desktop as Json).checks as Json).noPyWrites = false
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;((((c.ends as Json).web as Json).observations as Json).bodyBaked as Json).counts = {
          boundary_edges: 2,
        }
      }).length,
    ).toBeGreaterThan(0)
    expect(
      mutate((c) => {
        ;(((c.ends as Json).web as Json).stacks as Json).bodyBaked = ['bevel']
      }).length,
    ).toBeGreaterThan(0)
  })

  it('keeps fixture and report paths portable and redacts run identifiers', () => {
    const fixtureRaw = readFileSync(FIXTURE_PATH, 'utf8')
    expect(fixtureRaw).not.toMatch(/[A-Za-z]:[\\/]/)
    const { markdown } = loadReportEvidence()
    expect(markdown).not.toMatch(/[A-Za-z]:[\\/]/)
    expect(markdown).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
    expect(markdown).toContain('$EVIDENCE_ROOT')
    expect(markdown).toContain('可信已保存车壳几何文件')
  })

  it('rejects a report whose structured evidence block is missing', () => {
    const fixture = loadFixture()
    const { markdown } = loadReportEvidence()
    const stripped = markdown.replace(FENCE + 'json golden-task-evidence', FENCE + 'json other')
    expect(() => parseReportEvidence(stripped)).toThrow()
    expect(fixture.kind).toBe('modeling-golden-hard-surface-task')
  })
})
