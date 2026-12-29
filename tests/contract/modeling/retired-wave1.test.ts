import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
} from '../../../shared/protocol/tool-surface.generated.js'
import { MODELING_OP_POLICY } from '../../../shared/protocol/op-policy.generated.js'
import { MODELING_CATALOG } from '../../../runtime/catalog/data.generated.js'
import { pkgPath } from '../../helpers/pkg.js'

type JsonRecord = Record<string, unknown>
type InventoryRow = {
  id: string
  channel: string
  family: string
  op: string
  owner: string
  key?: string
  classification: string
  binding: string
  source: string
}
type AuditEntry = {
  id: string
  channel: string
  owner: string
  new_actions: string[]
  relationship: string
  mapping_basis: string
  complementary_difference: string | null
  missing_checks: string[]
  blockers: string[]
  missing_reason: string
  evidence_refs: string[]
  legacy_presence: { present: boolean; surface: string; artifact: string }
  caller_migration: { status: string; migrated: boolean; unmigrated_real_caller_count: number }
  review: {
    status: string
    approval_status: string
    approval: unknown
    deferral: unknown
    retired: boolean
    two_person_review: string
  }
  decision_required: boolean
}
type DecisionRow = {
  id: string
  new_actions: string[]
  relationship: string
  evidence_present: string[]
  missing_checks: string[]
  blockers: string[]
  approval_status: string
  why_decision: string
}
type Audit = {
  version: number
  task: string
  baseline: {
    declaration_actions: number
    declaration_tiers: { host_local: number; blender_session: number; pure_compute: number }
    wired_public_count: number
    unwired_declared_count: number
    wired_public_actions: string[]
    unwired_declared_actions: string[]
    production_gaps: {
      recipe_adapter_present: boolean
      recipe_tests_present: boolean
      recipe_production_caller_binding_present: boolean
      recipe_production_caller_binding_missing: boolean
      catalog_usability_test_present: boolean
      catalog_help_smoke_present: boolean
      help_actual_smoke_missing: boolean
    }
  }
  new_action_catalog: Array<{
    op: string
    owner: string
    tier: string
    effect: string
    wired_public: boolean
    wiring: string
    implementation: string[]
    evidence_tests: string[]
  }>
  legacy_retention: { total: number; present: number; removed: number; removed_ids: string[] }
  summary: {
    entries_total: number
    decision_required: number
    complementary_retained: number
    retired: number
    approved: number
    deferred: number
    wave1: number
    missing_evidence_all: boolean
  }
  decision_required: DecisionRow[]
  complementary_retained: Array<{
    id: string
    new_actions: string[]
    complementary_difference: string
  }>
  entries: AuditEntry[]
}
type LedgerOperator = {
  id: string
  status: string
  wave: string
  approval_status: string
  approval: unknown
  deferral: unknown
  category: string
}
type Ledger = {
  change_control: { recorded_approvals: unknown[]; recorded_deferrals: unknown[] }
  operators: LedgerOperator[]
  migration_audit?: Audit
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(pkgPath(file), 'utf8')) as T
const readText = (file: string): string => readFileSync(pkgPath(file), 'utf8')

const ledger = readJson<Ledger>('tests/fixtures/modeling/operator-retirement.json')
const inventory = readJson<{ operators: InventoryRow[] }>(
  'tests/fixtures/modeling/legacy-operator-inventory.json',
)
const modeling = readJson<{
  actions: Array<{ op: string; owner: string; tier: string; effect: string }>
}>('contracts/source/modeling.json')
const ops = readJson<{
  ops: Array<{ family: string; op: string; full_name: string; address: string }>
}>('contracts/derived/ops.json')
const dispatchSource = readJson<{ routes: Array<{ op?: string }> }>(
  'contracts/source/dispatch.json',
)
const dispatchPy = readText('blender/python/dsh_blender_runtime/modeling/actions/dispatch.py')

const REQUIRED_CHECKS = [
  'semantic_comparison',
  'result_equivalence',
  'error_contract',
  'side_effects',
  'output_structure',
  'caller_migration',
  'user_approval',
  'two_person_review',
]
const EXPECTED_DECISION_IDS = [
  'plan.sculpt_apply',
  'plan.sculpt_remesh',
  'plan.fix_repair',
  'plan.fix_decimate',
  'plan.shape_draft',
  'plan.shape_draft_check',
  'plan.shape_plan',
  'plan.shape_help',
  'geometry.geo.apply_mods',
  'geometry.geo.shade_auto',
  'geometry.geo.shade_flat',
  'geometry.geo.recalc_normals',
  'geometry.geo.box',
  'geometry.geo.cyl',
  'geometry.geo.prism',
  'geometry.geo.loft',
  'geometry.geo.stack',
  'geometry.geo.hole_cut',
  'geometry.geo.slots_cut',
  'geometry.geo.join',
  'geometry.surface.surface_spec_normalize',
  'geometry.surface.surface_mesh_data',
]
const EXPECTED_COMPLEMENTARY = [
  'plan.sculpt_setup',
  'plan.blockout_base',
  'opt.analyze',
  'opt.join',
  'geometry.geo.bevel',
  'geometry.geo.boolean',
  'geometry.geo.mirror',
  'geometry.geo.linear_array',
  'geometry.blockout._add_bevel',
  'geometry.blockout._mirror_object',
]

function auditOrThrow(): Audit {
  const audit = ledger.migration_audit
  if (!audit) throw new Error('migration_audit missing from operator-retirement.json')
  return audit
}

function dispatchImplemented(): Set<string> {
  const match = /IMPLEMENTED_ACTIONS\s*=\s*\(([\s\S]*?)\)/.exec(dispatchPy)
  if (!match) return new Set()
  return new Set([...match[1].matchAll(/"([^"]+)"/g)].map((row) => row[1]))
}

function taskHandlerKeys(): Set<string> {
  const text = readText('src/modeling/tasks/actions.ts')
  return new Set([...text.matchAll(/^\s{2}(modeling_task_[a-z]+)\s*:/gm)].map((row) => row[1]))
}

function pureHostWired(): boolean {
  const transport = readText('src/modeling/operators/pure-transport.ts')
  const compute = readText('src/host/modeling-compute.ts')
  return (
    transport.includes(
      "descriptor.owner === 'C' && descriptor.tier === 'pure-compute' && descriptor.effect === 'read'",
    ) && compute.includes('export async function runPureCompute')
  )
}

function productionRecipeBindingPresent(): boolean {
  const root = pkgPath('blender/python/dsh_blender_runtime')
  const skip = path.join(root, 'modeling', 'recipes')
  const walk = (dir: string): boolean => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (full === skip) continue
        if (walk(full)) return true
      } else if (entry.name.endsWith('.py')) {
        if (/\bbound_recipe_call\s*\(/.test(readFileSync(full, 'utf8'))) return true
      }
    }
    return false
  }
  return walk(root)
}

function expectedProductionGaps() {
  const recipesInit = readText('blender/python/dsh_blender_runtime/modeling/recipes/__init__.py')
  const recipeAdapterPresent =
    recipesInit.includes('OP_BLOCKOUT') &&
    recipesInit.includes('OP_REVOLVE') &&
    recipesInit.includes('OP_PLAN_BUILD')
  const recipeTestsPresent =
    existsSync(pkgPath('tests/integration/blender/modeling/first_party_recipes.py')) &&
    existsSync(pkgPath('tests/unit/python/test_modeling_no_private_bypass.py'))
  const recipeProductionBindingPresent = productionRecipeBindingPresent()
  const catalogUsabilityTestPresent = existsSync(
    pkgPath('tests/contract/modeling/catalog-usability.test.ts'),
  )
  const catalogHelpSmokePresent = existsSync(
    pkgPath('tests/integration/blender/modeling/catalog_help_smoke.py'),
  )
  return {
    recipe_adapter_present: recipeAdapterPresent,
    recipe_tests_present: recipeTestsPresent,
    recipe_production_caller_binding_present: recipeProductionBindingPresent,
    recipe_production_caller_binding_missing:
      recipeAdapterPresent && recipeTestsPresent && !recipeProductionBindingPresent,
    catalog_usability_test_present: catalogUsabilityTestPresent,
    catalog_help_smoke_present: catalogHelpSmokePresent,
    help_actual_smoke_missing: catalogUsabilityTestPresent && !catalogHelpSmokePresent,
  }
}

function parsePlanFamilies(): Map<string, Set<string>> {
  const text = readText('runtime/catalog/data.generated.ts')
  const families = new Map<string, Set<string>>()
  for (const match of text.matchAll(/f: '([^']+)',[\s\S]*?ops: \[([^\]]*)\]/g)) {
    const names = new Set([...match[2].matchAll(/'([^']+)'/g)].map((row) => row[1]))
    const existing = families.get(match[1])
    families.set(match[1], existing ? new Set([...existing, ...names]) : names)
  }
  return families
}

function legacyStillPresent(row: InventoryRow, planFamilies: Map<string, Set<string>>): boolean {
  const sourceFile = row.source.split(':')[0]
  if (row.channel === 'plan') {
    const familyOps = planFamilies.get(row.family)
    if (familyOps) {
      if (familyOps.has(row.op)) return true
      if (
        row.op.startsWith(row.family + '_') &&
        familyOps.has(row.op.slice(row.family.length + 1))
      ) {
        return true
      }
    }
    return ops.ops.some((entry) => entry.full_name === row.op)
  }
  if (row.channel === 'python') {
    if (ops.ops.some((entry) => entry.address === row.owner && entry.op === row.key)) return true
    const text = readText(sourceFile)
    return new RegExp('\\b(?:def|class)\\s+' + String(row.key) + '\\b').test(text)
  }
  if (row.channel === 'opt') {
    if (
      ops.ops.some(
        (entry) =>
          entry.full_name === row.op || (entry.address === 'render.perf' && entry.op === row.key),
      )
    ) {
      return true
    }
    return readText(sourceFile).length > 0
  }
  if (row.channel === 'route') {
    return dispatchSource.routes.some((route) => route.op === row.op)
  }
  return false
}

function assertWave1Gate(ledgerValue: Ledger): void {
  const control = ledgerValue.change_control
  const approvals = control.recorded_approvals.length
  const deferrals = control.recorded_deferrals.length
  for (const operator of ledgerValue.operators) {
    if (operator.status === 'retired') {
      if (
        approvals === 0 ||
        operator.approval_status !== 'approved' ||
        operator.approval === null
      ) {
        throw new Error('retired without real approval: ' + operator.id)
      }
      if (operator.deferral !== null)
        throw new Error('deferral cannot be retirement approval: ' + operator.id)
    }
    if ((operator.wave === 'wave1' || operator.wave === 'later') && approvals === 0) {
      throw new Error('wave assigned without approval: ' + operator.id)
    }
  }
  const audit = ledgerValue.migration_audit
  if (!audit) throw new Error('migration_audit missing')
  if (
    approvals === 0 &&
    (audit.summary.retired !== 0 || audit.summary.approved !== 0 || audit.summary.wave1 !== 0)
  ) {
    throw new Error('audit claims retirement or approval while approvals are empty')
  }
  for (const entry of audit.entries) {
    if (entry.review.retired || entry.review.approval !== null || entry.review.deferral !== null) {
      throw new Error('audit entry carries unapproved retirement/approval/deferral: ' + entry.id)
    }
    if (entry.review.approval_status !== 'pending_user') {
      throw new Error('audit entry approval status drifted: ' + entry.id)
    }
  }
  if (deferrals !== 0 && audit.summary.deferred !== deferrals) {
    throw new Error('deferral summary disagrees with recorded deferrals')
  }
}

describe('8.10 retired wave1 gate — approval is empty, so no old name may be retired', () => {
  it('keeps retirement, approval, deferral and wave1 sets empty', () => {
    const audit = auditOrThrow()
    expect(ledger.change_control.recorded_approvals).toEqual([])
    expect(ledger.change_control.recorded_deferrals).toEqual([])
    expect(audit.summary.retired).toBe(0)
    expect(audit.summary.approved).toBe(0)
    expect(audit.summary.deferred).toBe(0)
    expect(audit.summary.wave1).toBe(0)
    expect(audit.summary.missing_evidence_all).toBe(true)
    expect(ledger.operators).toHaveLength(218)
    for (const operator of ledger.operators) {
      expect(operator.status).toBe('pending_verification')
      expect(operator.approval_status).toBe('pending_user')
      expect(operator.approval).toBeNull()
      expect(operator.deferral).toBeNull()
      expect(operator.wave).not.toBe('wave1')
      expect(operator.wave).not.toBe('later')
    }
    expect(() => assertWave1Gate(ledger)).not.toThrow()
  })

  it('rejects a fabricated wave1 retirement or approval in a fixture copy', () => {
    const broken = structuredClone(ledger)
    const operator = broken.operators[0]
    operator.status = 'retired'
    operator.wave = 'wave1'
    expect(() => assertWave1Gate(broken)).toThrow(
      /retired without real approval|wave assigned without approval/,
    )

    const brokenAudit = structuredClone(ledger)
    const audit = brokenAudit.migration_audit as Audit
    audit.entries[0].review.retired = true
    expect(() => assertWave1Gate(brokenAudit)).toThrow(/unapproved retirement/)
  })

  it('keeps every legacy name present in generated surfaces and marks none removed', () => {
    const audit = auditOrThrow()
    const planFamilies = parsePlanFamilies()
    expect(audit.legacy_retention.total).toBe(218)
    expect(audit.legacy_retention.present).toBe(218)
    expect(audit.legacy_retention.removed).toBe(0)
    expect(audit.legacy_retention.removed_ids).toEqual([])
    expect(inventory.operators).toHaveLength(218)
    expect(audit.entries).toHaveLength(218)
    expect(audit.entries.map((entry) => entry.id)).toEqual(inventory.operators.map((row) => row.id))
    for (const row of inventory.operators) {
      expect(legacyStillPresent(row, planFamilies), row.id).toBe(true)
    }
    for (const entry of audit.entries) {
      expect(entry.legacy_presence.present, entry.id).toBe(true)
      expect(entry.review.retired, entry.id).toBe(false)
      expect(entry.caller_migration.migrated, entry.id).toBe(false)
    }
  })

  it('keeps the 62 declared/generated actions exact and matches real dispatch wiring', () => {
    const audit = auditOrThrow()
    expect(modeling.actions).toHaveLength(62)
    expect(MODELING_ACTION_ENUM).toEqual(modeling.actions.map((action) => action.op))
    expect(MODELING_ACTION_DESCRIPTORS).toHaveLength(62)
    expect(audit.baseline.declaration_actions).toBe(62)
    expect(audit.baseline.declaration_tiers).toEqual({
      host_local: 8,
      blender_session: 48,
      pure_compute: 6,
    })
    const implemented = dispatchImplemented()
    const taskHandlers = taskHandlerKeys()
    const pureWired = pureHostWired()
    const pOps = modeling.actions
      .filter((action) => action.owner === 'P')
      .map((action) => action.op)
    for (const op of implemented) expect(pOps, 'unexpected dispatch op ' + op).toContain(op)
    expect(audit.new_action_catalog.map((item) => item.op)).toEqual(
      modeling.actions.map((action) => action.op),
    )
    const wired: string[] = []
    const unwired: string[] = []
    for (const action of modeling.actions) {
      const descriptor = MODELING_ACTION_DESCRIPTORS.find((item) => item.op === action.op)
      expect(descriptor, action.op).toMatchObject({
        owner: action.owner,
        tier: action.tier,
        effect: action.effect,
      })
      expect(Reflect.get(MODELING_OP_POLICY, action.op)).toMatchObject({
        owner: action.owner,
        tier: action.tier,
        effect: action.effect,
      })
      expect(Reflect.get(MODELING_ACTION_SCHEMAS, action.op)).toBeDefined()
      expect(Reflect.get(MODELING_ACTION_VALIDATION, action.op)).toBeDefined()
      const item = audit.new_action_catalog.find((entry) => entry.op === action.op)
      expect(item, action.op).toBeDefined()
      const expectedWired =
        action.owner === 'H'
          ? taskHandlers.has(action.op)
          : action.owner === 'P'
            ? implemented.has(action.op)
            : pureWired
      expect(item?.wired_public, action.op).toBe(expectedWired)
      const expectedWiring =
        action.owner === 'H'
          ? expectedWired
            ? 'public_host_action'
            : 'host_action_unregistered'
          : action.owner === 'P'
            ? expectedWired
              ? 'public_kernel_dispatch'
              : 'isolated_kernel_unwired'
            : expectedWired
              ? 'public_pure_compute_host'
              : 'pure_compute_adapter_unwired'
      expect(item?.wiring, action.op).toBe(expectedWiring)
      if (expectedWired) wired.push(action.op)
      else unwired.push(action.op)
    }
    expect(audit.baseline.wired_public_count).toBe(wired.length)
    expect(audit.baseline.unwired_declared_count).toBe(unwired.length)
    expect(wired.length + unwired.length).toBe(62)
    expect([...audit.baseline.wired_public_actions].sort()).toEqual([...wired].sort())
    expect([...audit.baseline.unwired_declared_actions].sort()).toEqual([...unwired].sort())
    expect(audit.baseline.production_gaps).toEqual(expectedProductionGaps())
    expect(MODELING_CATALOG).toHaveLength(62)
    for (const action of modeling.actions) {
      expect(
        MODELING_CATALOG.some((entry) => entry.op === action.op),
        action.op,
      ).toBe(true)
    }
  })

  it('lists the exact decision-required set with concrete actions and pending user approval', () => {
    const audit = auditOrThrow()
    expect(audit.decision_required).toHaveLength(22)
    expect(audit.decision_required.map((row) => row.id).sort()).toEqual(
      [...EXPECTED_DECISION_IDS].sort(),
    )
    expect(audit.summary.decision_required).toBe(22)
    const byId = new Map(audit.entries.map((entry) => [entry.id, entry]))
    for (const row of audit.decision_required) {
      expect(row.new_actions.length, row.id).toBeGreaterThan(0)
      for (const action of row.new_actions) expect(MODELING_ACTION_ENUM).toContain(action)
      expect(['public_replacement_candidate', 'kernel_replacement_candidate']).toContain(
        row.relationship,
      )
      expect(row.evidence_present.length, row.id).toBeGreaterThan(0)
      expect([...row.missing_checks].sort()).toEqual([...REQUIRED_CHECKS].sort())
      expect(row.blockers.length, row.id).toBeGreaterThan(0)
      expect(row.approval_status).toBe('pending_user')
      expect(row.why_decision).toContain(row.id)
      const entry = byId.get(row.id)
      expect(entry?.decision_required).toBe(true)
      expect(entry?.review.approval).toBeNull()
      expect(entry?.review.deferral).toBeNull()
      expect(entry?.review.retired).toBe(false)
    }
    expect(
      audit.entries
        .filter((entry) => entry.decision_required)
        .map((entry) => entry.id)
        .sort(),
    ).toEqual([...EXPECTED_DECISION_IDS].sort())
  })

  it('keeps complementary capabilities and DNN vision names intact', () => {
    const audit = auditOrThrow()
    expect(audit.complementary_retained).toHaveLength(10)
    expect(audit.complementary_retained.map((row) => row.id).sort()).toEqual(
      [...EXPECTED_COMPLEMENTARY].sort(),
    )
    for (const row of audit.complementary_retained) {
      expect(row.complementary_difference.length, row.id).toBeGreaterThan(20)
    }
    const geoOps = ops.ops
      .filter((entry) => entry.address === 'geometry.geo')
      .map((entry) => entry.op)
    for (const name of ['bevel', 'boolean', 'mirror', 'linear_array', 'join']) {
      expect(geoOps, name).toContain(name)
    }
    const blockoutCommon = readText(
      'blender/python/dsh_blender_runtime/geometry/blockout/common.py',
    )
    expect(blockoutCommon).toContain('def _add_bevel')
    expect(blockoutCommon).toContain('def _mirror_object')
    for (const op of [
      'modeling_bevel_add',
      'modeling_boolean_add',
      'modeling_effect_add',
      'modeling_mirror_create',
      'modeling_array_create',
    ]) {
      expect(MODELING_ACTION_ENUM, op).toContain(op)
    }
    const toolSurface = readText('shared/protocol/tool-surface.generated.ts')
    const opPolicy = readText('shared/protocol/op-policy.generated.ts')
    expect(toolSurface).toContain('vision_detect')
    expect(toolSurface).toContain('vision_infer')
    expect(opPolicy).toContain('vision_detect')
    expect(opPolicy).toContain('vision_infer')
    expect(audit.entries.some((entry) => entry.id.startsWith('vision'))).toBe(false)
  })
})
