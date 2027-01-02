import { existsSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
  TOOL_OP_PLAN_OPS,
} from '../../../shared/protocol/tool-surface.generated.js'
import { MODELING_OP_POLICY } from '../../../shared/protocol/op-policy.generated.js'
import { MODELING_CATALOG } from '../../../runtime/catalog/data.generated.js'
import { projectPureReceipt } from '../../../src/modeling/operators/pure-projection.js'
import { pkgPath } from '../../helpers/pkg.js'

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
type RecipeBindingLink = {
  link: string
  file: string
  verified: boolean
  markers: string[]
}
type RecipeBindingName = {
  name: string
  legacy_id: string
  host_locked: boolean
  entry_api: string
  entry_locked: boolean
  bound: boolean
  runtime_executed: boolean
  tests: string[]
}
type RecipeProductionBinding = {
  verified: boolean
  evidence_kind: string
  runtime_executed: boolean
  chain: RecipeBindingLink[]
  names: RecipeBindingName[]
  problems: string[]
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
      recipe_production_binding: RecipeProductionBinding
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
const LOCKED_RECIPE_NAMES = [
  'blockout_base',
  'blockout_batch',
  'shape_revolve',
  'plan_build',
  'pipe_run',
]
const RECIPE_LEGACY_IDS: Record<string, string> = {
  blockout_base: 'plan.blockout_base',
  blockout_batch: 'plan.blockout_batch',
  shape_revolve: 'plan.shape_revolve',
  plan_build: 'plan.plan_build',
  pipe_run: 'plan.pipe_run',
}
const RECIPE_ENTRY_APIS: Record<string, string> = {
  blockout_base: 'geometry.blockout.base',
  blockout_batch: 'geometry.blockout.batch',
  shape_revolve: 'geometry.shapegen.revolve',
  plan_build: 'workflow.plan.build',
  pipe_run: 'workflow.pipeline.run',
}
const GENERATOR_APIS: Record<string, string> = {
  surface_loft: 'geometry.surface.loft',
  vehicle_base: 'assembly.vehicle.base',
  vehicle_loft: 'assembly.vehicle.loft',
  vehicle_panels: 'assembly.vehicle.panels',
  vehicle_regions: 'assembly.vehicle.regions',
  shape_loft: 'geometry.shapegen.loft',
  shape_panels: 'geometry.shapegen.panels',
  shape_regions: 'geometry.shapegen.regions',
  human_base: 'assembly.human.base',
  human_head: 'assembly.human.head',
  asm_repair: 'assembly.assembly.repair',
  fix_clash: 'assembly.assembly.fix_clash',
}
const GENERATOR_NAMES = Object.keys(GENERATOR_APIS)
const GENERATOR_IDS = GENERATOR_NAMES.map((name) =>
  name === 'fix_clash' ? 'route.fix_clash' : 'plan.' + name,
)
const RECIPE_CHAIN_LINKS = [
  'plugin_apply',
  'compose_operator_surface',
  'recipe_transport',
  'recipe_receipt',
  'tool_execute_route',
  'gateway_modeling_recipe',
  'gateway_recipe_envelope',
  'python_recipe_entry',
  'python_bound_context',
]
const RECIPE_TEST_FILES = [
  'tests/integration/js/modeling/kernel-transport.test.ts',
  'tests/integration/js/modeling/recipe-transport.test.ts',
  'tests/integration/blender/modeling/recipe_entry.py',
]
const GENERATOR_TEST_FILES = [
  'tests/integration/js/modeling/recipe-transport.test.ts',
  'tests/unit/python/test_modeling_no_private_bypass.py',
  'tests/integration/blender/modeling/recipe_entry.py',
]
const PY_RUNTIME = 'blender/python/dsh_blender_runtime/'
const GENERATOR_SOURCES = [
  'assembly/vehicle/api.py',
  'assembly/vehicle/base.py',
  'assembly/vehicle/loft.py',
  'assembly/vehicle/panels.py',
  'assembly/human.py',
  'geometry/shapegen.py',
  'assembly/assembly/dispatch.py',
  'assembly/assembly/repair.py',
  'geometry/surface/api.py',
  'modeling/recipes/generators.py',
  'modeling/recipes/cuts.py',
  'modeling/recipes/repair.py',
  'modeling/recipes/surface.py',
].map((file) => PY_RUNTIME + file)
const FORMER_RECIPE_BLOCKED_IDS = [
  'plan.vehicle_loft',
  'plan.vehicle_panels',
  'plan.vehicle_regions',
  'plan.vehicle_base',
  'plan.human_base',
  'plan.human_head',
  'plan.asm_repair',
  'plan.surface_loft',
  'route.fix_clash',
  'assembly.assembly.fix_clash',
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

function expectedRecipeProductionBinding(): RecipeProductionBinding {
  return {
    verified: true,
    evidence_kind: 'static_wiring_with_test_references',
    runtime_executed: false,
    chain: [
      {
        link: 'plugin_apply',
        file: 'src/plugin.ts',
        verified: true,
        markers: [
          "import { createRecipeTransport } from './modeling/operators/recipe-transport.js'",
          "import { composeOperatorSurface } from './modeling/operators/discovery.js'",
          'composeOperatorSurface(',
          'createRecipeTransport(binding, workflow)',
        ],
      },
      {
        link: 'compose_operator_surface',
        file: 'src/modeling/operators/discovery.ts',
        verified: true,
        markers: [
          'export function composeOperatorSurface(',
          "recipe?: ModelingOpBinding['recipe']",
          '...(recipe ? { recipe } : {})',
        ],
      },
      {
        link: 'recipe_transport',
        file: 'src/modeling/operators/recipe-transport.ts',
        verified: true,
        markers: [
          'export const RECIPE_NAMES = [',
          'export function createRecipeTransport(',
          "path: '/act'",
          'py: true',
          "write_scope: 'exclusive'",
          'withSupervisedModelingCall(',
          'modeling: { version: 1, recipe, input }',
          'workflow.recipeActions(',
          "import { GENERATOR_PERSISTENCE, recipeReceiptValid } from './recipe-receipt.js'",
          'const protectedNames = [...RECIPE_NAMES, ...Object.keys(GENERATOR_PERSISTENCE)]',
          'protectedNames.includes(value)',
          'recipes: [...protectedNames]',
          'availableRecipes: () => [...protectedNames]',
          'const resolved = resolveCaller(exec)',
          'isLive: () => callLive(exec, resolved.caller, resolved.link)',
          'sessionId: session.id',
          'instanceId: session.instanceId',
          'if (recipeReceiptValid(recipe, input, receipt)) return toolValue(recipe, receipt)',
        ],
      },
      {
        link: 'recipe_receipt',
        file: 'src/modeling/operators/recipe-receipt.ts',
        verified: true,
        markers: [
          'export const GENERATOR_PERSISTENCE = {',
          '...GENERATOR_PERSISTENCE,',
          'const allowed = WRITE_PERSISTENCE[recipe]',
          '!allowed.includes(receipt.persistence)',
          'if (receipt.op !== recipe || receipt.complete !== true) return false',
          'return validCommittedWrite(recipe, receipt, domain)',
          'if (receipt.ok === true) return validSuccess(recipe, input, receipt)',
        ],
      },
      {
        link: 'tool_execute_route',
        file: 'src/tools/op/execute.ts',
        verified: true,
        markers: [
          'function routeRecipeOp(',
          'const recipe = dispatch.modeling.recipe',
          'recipe.recipes.includes(recipeOp)',
          'recipe.invoke(',
          '{ op: recipeOp, input, session_id: args.session_id.trim() }',
          'dispatch.exec,',
        ],
      },
      {
        link: 'gateway_modeling_recipe',
        file: 'runtime/core/dispatcher/modeling.ts',
        verified: true,
        markers: [
          'function recipeModelingRequest(',
          'hasRecipeField(payload)',
          'validateRecipeRequest(payload)',
          'request.recipe === true',
          'isLockedRecipe(request.op)',
          'recipeInstruction(',
          'op: recipe.request.recipe',
          'input: recipe.request.input',
          'caller: bound.caller',
          'session: bound.session',
          'scope: bound.scope',
        ],
      },
      {
        link: 'gateway_recipe_envelope',
        file: 'runtime/core/dispatcher/recipe.ts',
        verified: true,
        markers: [
          'export const LOCKED_RECIPES = [',
          'export function validateRecipeRequest(',
          'export function recipeInstruction(',
          'from dsh_blender_runtime.modeling.recipes import entry as _dsh_recipe_entry',
          '_dsh_recipe_entry.execute(',
          "'recipe write requires py:true and write_scope:exclusive'",
          'const protectedRecipes = [',
          '...LOCKED_RECIPES,',
          '(protectedRecipes as readonly string[]).includes(value)',
          'if (!isLockedRecipe(recipe))',
          "if (payload.py !== true || payload.write_scope !== 'exclusive')",
          '_dsh_recipe_entry.execute(_dsh_recipe_payload["recipe"], _dsh_recipe_payload["input"], _dsh_recipe_context)',
        ],
      },
      {
        link: 'python_recipe_entry',
        file: 'blender/python/dsh_blender_runtime/modeling/recipes/entry.py',
        verified: true,
        markers: [
          'LOCKED_RECIPES = (',
          '_RECIPES = {',
          'from .common import bound_recipe_call',
          'with bound_recipe_call(normalized):',
          'normalized = common.normalize_context(context)',
          '_call_actual_api(address, api_op, data)',
          'if op not in _RECIPES:',
          '_GENERATORS = {',
          'if op not in _GENERATORS:',
          'address, api_op = _GENERATORS[op] if op in _GENERATORS else _RECIPES[op]',
          'data = _validate_input(op, payload)',
          '_reject_trust_keys(checked, "input")',
          'table = _kit.api_optional(address)',
          'return dispatch(api_op, json.dumps(payload, ensure_ascii=False))',
          'raw = _call_actual_api(address, api_op, data)',
          'return _normalize(op, raw, data)',
          '_REPAIRS = ("asm_repair", "fix_clash")',
          'for _name in _GENERATORS:',
          '_canonical = "asm_repair" if _name in _REPAIRS else _name.replace("shape_", "vehicle_")',
          '_INNER_OPS[_name] = _FAILURE_OPS[_name] = _canonical',
          'if persistence not in _WRITE_PERSISTENCE[recipe]:',
        ],
      },
      {
        link: 'python_bound_context',
        file: 'blender/python/dsh_blender_runtime/modeling/recipes/common.py',
        verified: true,
        markers: [
          'def bound_recipe_call(context):',
          'def normalize_context(context):',
          'contextvars.ContextVar',
          'nested recipe calls are forbidden',
          'return immediate_common.validate_trusted_context(context)',
          'self._token = _CURRENT.set(self)',
          '_CURRENT.reset(self._token)',
        ],
      },
    ],
    names: [...LOCKED_RECIPE_NAMES, ...GENERATOR_NAMES].map((name) => ({
      name,
      legacy_id: RECIPE_LEGACY_IDS[name] ?? GENERATOR_IDS[GENERATOR_NAMES.indexOf(name)],
      host_locked: true,
      entry_api: RECIPE_ENTRY_APIS[name] ?? GENERATOR_APIS[name],
      entry_locked: true,
      bound: true,
      runtime_executed: false,
      tests: LOCKED_RECIPE_NAMES.includes(name) ? RECIPE_TEST_FILES : GENERATOR_TEST_FILES,
    })),
    problems: [],
  }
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
  const recipeProductionBindingPresent = true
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
    recipe_production_binding: expectedRecipeProductionBinding(),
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
  const reviews = new Map(audit.entries.map((entry) => [entry.id, entry.review]))
  for (const row of ledgerValue.operators) {
    const review = reviews.get(row.id)
    if (
      !review ||
      row.approval_status !== review.approval_status ||
      !isDeepStrictEqual(row.approval, review.approval) ||
      (row.status === 'retired') !== review.retired
    ) {
      throw new Error('operator approval or retirement does not match its audit: ' + row.id)
    }
    if (row.wave === 'wave1' || row.wave === 'later') {
      if (row.approval_status !== 'approved' || row.approval === null) {
        throw new Error('wave assigned without approval for this operator: ' + row.id)
      }
    }
    if (!isDeepStrictEqual(row.deferral, review.deferral)) {
      throw new Error('operator deferral does not match its audit: ' + row.id)
    }
  }
  if (
    approvals !== ledgerValue.operators.filter((row) => row.approval !== null).length ||
    audit.summary.approved !== approvals
  ) {
    throw new Error('approval records disagree with operator approvals')
  }
  if (
    deferrals !== ledgerValue.operators.filter((row) => row.deferral !== null).length ||
    audit.summary.deferred !== deferrals
  ) {
    throw new Error('deferral summary disagrees with recorded deferrals')
  }
}

function projectCandidate(op: string, fields: Record<string, unknown>) {
  return projectPureReceipt({
    version: 1,
    ok: true,
    op,
    domain: { ok: true, complete: true, op, ...fields },
  })
}

const surfaceOp = 'modeling_surface_mesh_data'
const helpOp = 'modeling_shape_help'
const triangle = {
  verts: 3,
  verts_mm: [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ],
  faces: [[0, 1, 2]],
  tris: 1,
}

describe('8.10 pure replacement output contracts', () => {
  it('preserves the full 100 × 100 patch with every face index in range', () => {
    const verts_mm = Array.from({ length: 10000 }, (_, i) => [i % 100, Math.floor(i / 100), 0])
    const faces = Array.from({ length: 9801 }, (_, i) => {
      const a = i + Math.floor(i / 99)
      return [a, a + 1, a + 101, a + 100]
    })
    const mesh = { verts: verts_mm.length, tris: faces.length * 2, verts_mm, faces }
    const pure = projectCandidate(surfaceOp, mesh).pure as typeof mesh
    expect(pure.faces.every((face) => face.every((i) => i < pure.verts_mm.length))).toBe(true)
    expect(pure.verts_mm).toHaveLength(10000)
    expect(pure.faces).toHaveLength(9801)
    expect(isDeepStrictEqual(pure, mesh)).toBe(true)
  })

  it('keeps the shape help domain version separate from the receipt version', () => {
    const receipt = projectCandidate(helpOp, { version: 2, module: 'shapegen.py' })
    expect(receipt.version).toBe(1)
    expect(receipt.pure).toEqual({ version: 2, module: 'shapegen.py' })
    for (const version of ['2', -1, 1.2, Infinity, '/private']) {
      expect(projectCandidate(helpOp, { version }).pure).not.toHaveProperty('version')
    }
    expect(projectCandidate(helpOp, { version: 2, op: surfaceOp }).pure).not.toHaveProperty(
      'version',
    )
    expect(projectCandidate('modeling_shape_plan', { version: 2 }).pure).not.toHaveProperty(
      'version',
    )
  })

  it('omits both geometry arrays if either is incomplete, unsafe or outside the worker budget', () => {
    const tooMany = Array.from({ length: 32769 }, () => [0, 0, 0])
    for (const bad of [
      { verts: 4 },
      { tris: 2 },
      { verts_mm: undefined },
      {
        verts_mm: [
          [0, 0, 0],
          [0, 1],
          [1, 0, 0],
        ],
      },
      {
        verts_mm: [
          [0, 0, 0],
          [1, NaN, 0],
          [0, 1, 0],
        ],
      },
      {
        verts_mm: [
          [0, 0, 0],
          ['/private', 0, 0],
          [0, 1, 0],
        ],
      },
      { verts: tooMany.length, verts_mm: tooMany },
      { tris: 65537, faces: Array.from({ length: 65537 }, () => [0, 1, 2]) },
      { faces: [[0, 1, 3]] },
      { faces: [[0, 1, -1]] },
      { faces: [[0, 1, 1.5]] },
      { faces: [[0, 1, 1]] },
      { faces: [[0, 1, 'token=private']] },
      { faces: [[0, 1]] },
      { faces: undefined },
      { truncated: true },
      { complete: false },
      { op: helpOp },
    ]) {
      const pure = projectCandidate(surfaceOp, { ...triangle, ...bad }).pure
      expect(pure).toHaveProperty('truncated', true)
      expect(pure).not.toHaveProperty('verts_mm')
      expect(pure).not.toHaveProperty('faces')
    }
  })

  it('retains the inclusive mesh limit without relaxing metadata or general array safeguards', () => {
    const verts_mm = Array.from({ length: 32768 }, (_, i) => [i, 0, 0])
    const fields = { ...triangle, verts: verts_mm.length, verts_mm, faces: [[0, 1, 32767]] }
    const pure = projectCandidate(surfaceOp, {
      ...fields,
      meta: { path: '/private', token: 'private', label: 'safe', items: verts_mm },
    }).pure
    expect(pure).toHaveProperty('verts_mm.length', 32768)
    expect(pure).toHaveProperty('faces', fields.faces)
    expect(pure).toHaveProperty('meta.label', 'safe')
    expect(pure).not.toHaveProperty('meta.token')
    expect(pure).not.toHaveProperty('meta.path')
    expect(pure).toHaveProperty('meta.items.length', 8192)
    expect(pure).toHaveProperty('truncated', true)
    expect(projectCandidate(helpOp, { items: verts_mm }).pure).toHaveProperty('items.length', 8192)
  })
})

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

  it('does not count an unrelated record as approval for a different legacy operator', () => {
    const copy = structuredClone(ledger)
    const [first, second] = copy.operators
    copy.change_control.recorded_approvals.push({ operator_id: first.id, scope: 'retirement' })
    second.wave = 'wave1'
    second.status = 'retired'
    second.approval_status = 'approved'
    second.approval = { operator_id: second.id, scope: 'retirement' }
    expect(() => assertWave1Gate(copy)).toThrow(/approval|retirement/)
  })

  it('keeps a candidate out of wave1 when only a different operator has a review', () => {
    const copy = structuredClone(ledger)
    const [first, second] = copy.operators
    copy.change_control.recorded_approvals.push({ operator_id: first.id, scope: 'retirement' })
    second.wave = 'wave1'
    expect(() => assertWave1Gate(copy)).toThrow(/approval|wave/)
  })

  it('rejects a pending row with an unrecorded deferral even if its audit is unchanged', () => {
    const copy = structuredClone(ledger)
    copy.operators[0].deferral = { scope: 'deferral', operator_id: copy.operators[0].id }
    expect(() => assertWave1Gate(copy)).toThrow(/deferral/)
  })

  it('rejects a nonzero deferral summary without any actual decision', () => {
    const copy = structuredClone(ledger)
    const audit = copy.migration_audit as Audit
    audit.summary.deferred = 1
    expect(() => assertWave1Gate(copy)).toThrow(/deferral/)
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

  it('verifies the real production recipe binding per chain link and records the five locked names separately', () => {
    const audit = auditOrThrow()
    const gaps = audit.baseline.production_gaps
    expect(gaps.recipe_adapter_present).toBe(true)
    expect(gaps.recipe_tests_present).toBe(true)
    expect(gaps.recipe_production_caller_binding_present).toBe(true)
    expect(gaps.recipe_production_caller_binding_missing).toBe(false)
    const binding = gaps.recipe_production_binding
    expect(binding).toBeDefined()
    expect(binding.verified).toBe(true)
    expect(binding.evidence_kind).toBe('static_wiring_with_test_references')
    expect(binding.runtime_executed).toBe(false)
    expect(binding.problems).toEqual([])
    expect(binding.chain.map((row) => row.link)).toEqual(RECIPE_CHAIN_LINKS)
    for (const row of binding.chain) {
      expect(row.verified, row.link).toBe(true)
      expect(row.markers.length, row.link).toBeGreaterThan(0)
      expect(existsSync(pkgPath(row.file)), row.file).toBe(true)
      const text = readText(row.file)
      for (const marker of row.markers) expect(text, row.link + ' ' + marker).toContain(marker)
    }
    const originals = binding.names.slice(0, LOCKED_RECIPE_NAMES.length)
    expect(originals.map((row) => row.name)).toEqual(LOCKED_RECIPE_NAMES)
    for (const row of originals) {
      expect(row.legacy_id).toBe(RECIPE_LEGACY_IDS[row.name])
      expect(row.entry_api).toBe(RECIPE_ENTRY_APIS[row.name])
      expect(row.host_locked, row.name).toBe(true)
      expect(row.entry_locked, row.name).toBe(true)
      expect(row.bound, row.name).toBe(true)
      expect(row.runtime_executed, row.name).toBe(false)
      expect(row.tests).toEqual(RECIPE_TEST_FILES)
      for (const file of RECIPE_TEST_FILES) {
        expect(existsSync(pkgPath(file)), file).toBe(true)
        expect(readText(file), row.name + ' in ' + file).toContain(row.name)
      }
    }
    const generators = binding.names.slice(LOCKED_RECIPE_NAMES.length)
    expect(generators.map((row) => row.name)).toEqual(GENERATOR_NAMES)
    expect(generators.map((row) => row.legacy_id)).toEqual(GENERATOR_IDS)
    for (const row of generators) {
      expect(row.entry_api).toBe(GENERATOR_APIS[row.name])
      expect(row.host_locked && row.entry_locked && row.bound, row.name).toBe(true)
      expect(row.runtime_executed).toBe(false)
      expect(row.tests).toEqual(GENERATOR_TEST_FILES)
      expect(TOOL_OP_PLAN_OPS.includes(row.name)).toBe(row.name !== 'fix_clash')
    }
    expect(generators.filter((row) => TOOL_OP_PLAN_OPS.includes(row.name))).toHaveLength(11)
    const hostNames = readText('src/modeling/operators/recipe-transport.ts')
    const gatewayNames = readText('runtime/core/dispatcher/recipe.ts')
    const entry = readText('blender/python/dsh_blender_runtime/modeling/recipes/entry.py')
    for (const name of LOCKED_RECIPE_NAMES) {
      expect(hostNames).toContain("'" + name + "'")
      expect(gatewayNames).toContain("'" + name + "'")
      expect(entry).toContain('"' + name + '"')
    }
    expect(entry).toContain('with bound_recipe_call(normalized):')
    expect(entry).toContain('_call_actual_api(address, api_op, data)')
    const byId = new Map(audit.entries.map((entryRow) => [entryRow.id, entryRow]))
    const blocked = audit.entries
      .filter((entryRow) =>
        entryRow.blockers.includes('recipe_production_caller_binding_missing_8_8'),
      )
      .map((entryRow) => entryRow.id)
      .sort()
    expect(blocked).toEqual([])
    const boundIds = [
      ...Object.values(RECIPE_LEGACY_IDS),
      ...GENERATOR_IDS,
      'assembly.assembly.fix_clash',
    ]
    expect(boundIds).toEqual(expect.arrayContaining(FORMER_RECIPE_BLOCKED_IDS))
    for (const id of boundIds) {
      const row = byId.get(id)
      expect(row, id).toBeDefined()
      expect(row?.blockers, id).not.toContain('recipe_production_caller_binding_missing_8_8')
      expect(row?.missing_reason, id).toContain('受信 recipe 生产绑定静态链已覆盖')
      expect(row?.missing_reason, id).toContain('本审计未执行运行时证明')
    }
    expect(byId.get('route.fix_clash')?.missing_reason).toContain('后端别名')
    expect(byId.get('assembly.assembly.fix_clash')?.missing_reason).toContain('内部 API')
    for (const id of ['plan.shape_loft', 'plan.shape_panels', 'plan.shape_regions']) {
      expect(byId.get(id)?.blockers).toEqual(
        expect.arrayContaining(['legacy_short_address_bug', 'legacy_review_contains_failures']),
      )
    }
    for (const entryRow of audit.entries) {
      expect(entryRow.missing_reason, entryRow.id).not.toContain('bound_recipe_call 仅在测试中出现')
      expect(entryRow.missing_reason, entryRow.id).not.toContain('生产入口仍回退旧路径')
    }
    const doc = readText('docs/modeling/operator-retirement-audit.md')
    const tiers = audit.baseline.declaration_tiers
    expect(doc).toContain(
      `目录 ${tiers.host_local} H + ${tiers.blender_session} P + ${tiers.pure_compute} C`,
    )
    expect(doc).toContain(`三类合计公开接线 ${audit.baseline.wired_public_count} 项`)
    expect(doc).toContain('受信 recipe 生产绑定（静态逐环核对）')
    expect(doc).toContain('不执行运行时')
    expect(doc).toContain('静态绑定不代表实际实跑')
    expect(doc).not.toContain('bound_recipe_call 仅在测试中出现')
    expect(doc).not.toContain('生产入口仍回退旧路径')
    for (const name of [...LOCKED_RECIPE_NAMES, ...GENERATOR_NAMES])
      expect(doc, name).toContain(name)
    expect(doc).not.toContain('不在该五个绑定名内')
    expect(doc).not.toContain('生产 caller 绑定与逐项验收未齐')
  })

  it('detects broken production recipe binding links in mutated copies', async () => {
    const mod = (await import('../../../scripts/modeling-migration-audit.mjs')) as {
      computeAudit: (texts: Record<string, string>) => Audit
      inspectRecipeProductionBinding?: (
        texts: Record<string, string | undefined>,
      ) => RecipeProductionBinding
    }
    expect(typeof mod.inspectRecipeProductionBinding).toBe('function')
    const inspect = mod.inspectRecipeProductionBinding as (
      texts: Record<string, string | undefined>,
    ) => RecipeProductionBinding
    const files = [
      'src/plugin.ts',
      'src/modeling/operators/discovery.ts',
      'src/modeling/operators/recipe-transport.ts',
      'src/tools/op/execute.ts',
      'runtime/core/dispatcher/modeling.ts',
      'runtime/core/dispatcher/recipe.ts',
      'blender/python/dsh_blender_runtime/modeling/recipes/entry.py',
      'blender/python/dsh_blender_runtime/modeling/recipes/common.py',
      'src/modeling/operators/recipe-receipt.ts',
      'shared/protocol/tool-surface.generated.ts',
      'contracts/source/dispatch.json',
      ...GENERATOR_SOURCES,
      ...RECIPE_TEST_FILES,
      ...GENERATOR_TEST_FILES,
    ]
    const base = Object.fromEntries(files.map((file) => [file, readText(file)]))
    const baseline = inspect({ ...base })
    expect(baseline.verified).toBe(true)
    expect(baseline.problems).toEqual([])
    expect(baseline).toEqual(expectedRecipeProductionBinding())
    const mutate = (file: string, change: (text: string) => string) => ({
      ...base,
      [file]: change(base[file]),
    })
    for (const { link, file, markers } of baseline.chain) {
      for (const marker of markers) {
        const result = inspect(mutate(file, (text) => text.replaceAll(marker, '')))
        expect(result.verified, marker).toBe(false)
        expect(result.chain.find((row) => row.link === link)?.verified, marker).toBe(false)
        expect(
          result.names.some((row) => row.bound),
          marker,
        ).toBe(false)
      }
    }
    const entry = PY_RUNTIME + 'modeling/recipes/entry.py'
    const receipt = 'src/modeling/operators/recipe-receipt.ts'
    const surface = 'shared/protocol/tool-surface.generated.ts'
    const invalid = (file: string, marker: string, name: string, replacement = '') => {
      const texts = mutate(file, (text) => text.replace(marker, replacement))
      expect(texts[file], marker).not.toBe(base[file])
      const result = inspect(texts)
      expect(result.verified, marker).toBe(false)
      expect(result.problems.length, marker).toBeGreaterThan(0)
      expect(result.names.find((row) => row.name === name)?.bound, marker).toBe(false)
      return texts
    }
    for (const name of GENERATOR_NAMES) {
      invalid(receipt, `  ${name}: [`, name, `  ${name}: ['invalid', `)
      invalid('runtime/core/dispatcher/recipe.ts', `  '${name}',`, name, `  // '${name}',`)
      invalid(entry, `    "${name}": (`, name, `    # "${name}": (`)
      invalid(GENERATOR_TEST_FILES[1], `"${name}"`, name, `"${name}_unused"`)
      if (name !== 'fix_clash') {
        invalid(surface, `  '${name}',`, name)
        invalid(GENERATOR_TEST_FILES[0], `  '${name}',`, name)
      }
    }
    invalid(surface, "  'asm_repair',", 'fix_clash', "  'asm_repair',\n  'fix_clash',")
    invalid('contracts/source/dispatch.json', '"op": "fix_clash"', 'fix_clash', '"op": "other"')
    invalid(GENERATOR_TEST_FILES[0], "not.toContain('fix_clash')", 'fix_clash')
    invalid(GENERATOR_TEST_FILES[0], 'recipeArgs(name, input)', 'vehicle_base')
    invalid(GENERATOR_TEST_FILES[1], 'missing = entry.execute(name, {}, None)', 'human_base')
    invalid(GENERATOR_TEST_FILES[2], 'for prefix in ("vehicle", "shape"):', 'shape_loft')
    invalid(GENERATOR_TEST_FILES[2], 'panels = prefix + "_panels"', 'vehicle_panels')
    invalid(GENERATOR_TEST_FILES[2], 'expect_ok(parts, regions, "keep_live")', 'shape_regions')
    invalid(GENERATOR_TEST_FILES[2], 'expect_ok(changed, op, "bake")', 'fix_clash')
    invalid(GENERATOR_TEST_FILES[2], 'expect_ok(receipt, "surface_loft", "bake")', 'surface_loft')
    invalid(GENERATOR_TEST_FILES[2], '("human_head", "keep_live")', 'human_head')
    invalid(
      entry,
      'raw = loft(data, lambda: _call_actual_api(address, api_op, data))',
      'surface_loft',
    )
    invalid(
      entry,
      '"shape_loft": ("geometry.shapegen", "loft")',
      'shape_loft',
      '"shape_loft": ("assembly.vehicle", "loft")',
    )
    invalid(PY_RUNTIME + 'geometry/shapegen.py', 'out = api("panels", kw)', 'shape_panels')
    invalid(PY_RUNTIME + 'assembly/assembly/dispatch.py', '"fix_clash": "repair"', 'fix_clash')
    invalid(PY_RUNTIME + 'assembly/assembly/repair.py', '@_recipe_repair.protected', 'asm_repair')
    invalid(
      PY_RUNTIME + 'assembly/vehicle/panels.py',
      '_cuts.cut(ob, slots=slots',
      'vehicle_panels',
    )
    invalid(PY_RUNTIME + 'assembly/human.py', '@_generators.generator("human_head")', 'human_head')
    for (const file of files) {
      const missing = inspect({ ...base, [file]: undefined })
      expect(missing.verified, file).toBe(false)
      expect(missing.problems.length, file).toBeGreaterThan(0)
    }
    const broken = invalid(
      PY_RUNTIME + 'assembly/vehicle/base.py',
      '@_generators.generator("vehicle_base")',
      'vehicle_base',
    )
    const audit = mod.computeAudit(broken)
    const blocked = audit.entries.filter((row) =>
      row.blockers.includes('recipe_production_caller_binding_missing_8_8'),
    )
    expect(blocked.map((row) => row.id)).toEqual(['plan.vehicle_base'])
    expect(blocked[0].missing_reason).toContain('生产 recipe 绑定链未通过逐环核对')
    expect(audit.baseline.production_gaps.recipe_production_caller_binding_missing).toBe(true)
    expect(audit.summary).toEqual(auditOrThrow().summary)
    const cases: Array<[string, Record<string, string>, string, string?]> = [
      [
        'plugin wiring',
        mutate('src/plugin.ts', (t) =>
          t.replace('createRecipeTransport(binding, workflow)', 'undefined'),
        ),
        'plugin_apply',
      ],
      [
        'surface merge',
        mutate('src/modeling/operators/discovery.ts', (t) =>
          t.replace('...(recipe ? { recipe } : {})', ''),
        ),
        'compose_operator_surface',
      ],
      [
        'host route',
        mutate('src/modeling/operators/recipe-transport.ts', (t) =>
          t.replace("path: '/act'", "path: '/plan'"),
        ),
        'recipe_transport',
      ],
      [
        'host write scope',
        mutate('src/modeling/operators/recipe-transport.ts', (t) =>
          t.replace("write_scope: 'exclusive'", "write_scope: 'resources'"),
        ),
        'recipe_transport',
      ],
      [
        'host proof',
        mutate('src/modeling/operators/recipe-transport.ts', (t) =>
          t.replace('withSupervisedModelingCall(', 'directCall('),
        ),
        'recipe_transport',
      ],
      [
        'host five names',
        mutate('src/modeling/operators/recipe-transport.ts', (t) =>
          t.replace("  'pipe_run',\n", ''),
        ),
        'recipe_transport',
        'pipe_run',
      ],
      [
        'tool execute route',
        mutate('src/tools/op/execute.ts', (t) => t.replace('recipe.invoke(', 'legacyPlan(')),
        'tool_execute_route',
      ],
      [
        'gateway recipe validation',
        mutate('runtime/core/dispatcher/modeling.ts', (t) =>
          t.replace('validateRecipeRequest(payload)', 'legacyPayload(payload)'),
        ),
        'gateway_modeling_recipe',
      ],
      [
        'gateway locked names',
        mutate('runtime/core/dispatcher/recipe.ts', (t) => t.replace("  'shape_revolve',\n", '')),
        'gateway_recipe_envelope',
        'shape_revolve',
      ],
      [
        'gateway instruction',
        mutate('runtime/core/dispatcher/recipe.ts', (t) =>
          t.replace(
            'from dsh_blender_runtime.modeling.recipes import entry as _dsh_recipe_entry',
            'from dsh_blender_runtime.modeling.recipes import legacy as _dsh_recipe_entry',
          ),
        ),
        'gateway_recipe_envelope',
      ],
      [
        'python bound call',
        mutate('blender/python/dsh_blender_runtime/modeling/recipes/entry.py', (t) =>
          t.replace('with bound_recipe_call(normalized):', 'with direct_call(normalized):'),
        ),
        'python_recipe_entry',
      ],
      [
        'python fixed api',
        mutate('blender/python/dsh_blender_runtime/modeling/recipes/entry.py', (t) =>
          t.replace(
            '"shape_revolve": ("geometry.shapegen", "revolve")',
            '"shape_revolve": ("legacy.geometry", "revolve")',
          ),
        ),
        'python_recipe_entry',
        'shape_revolve',
      ],
      [
        'python bound context',
        mutate('blender/python/dsh_blender_runtime/modeling/recipes/common.py', (t) =>
          t.replace('def bound_recipe_call(context):', 'def legacy_call(context):'),
        ),
        'python_bound_context',
      ],
      [
        'test evidence name',
        mutate('tests/integration/blender/modeling/recipe_entry.py', (t) =>
          t.replaceAll('pipe_run', 'legacy_pipe'),
        ),
        '',
        'pipe_run',
      ],
    ]
    for (const [label, texts, link, name] of cases) {
      const result = inspect(texts)
      expect(result.verified, label).toBe(false)
      expect(result.runtime_executed, label).toBe(false)
      expect(result.problems.length, label).toBeGreaterThan(0)
      if (link)
        expect(result.chain.find((row) => row.link === link)?.verified, label + ' ' + link).toBe(
          false,
        )
      if (name)
        expect(result.names.find((row) => row.name === name)?.bound, label + ' ' + name).toBe(false)
    }
  })
})
