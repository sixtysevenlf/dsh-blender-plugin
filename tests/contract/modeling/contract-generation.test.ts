import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { assertSupportedJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type { JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_ROOT, GENERATED, generate } from '../../../scripts/gen.mjs'
import { pkgPath } from '../../helpers/pkg'

type Param = { type: string; required: boolean; const?: unknown; default?: unknown }
type Action = {
  op: string
  owner: string
  tier: string
  effect: string
  roles: string[]
  summary: string
  parameters: Record<string, Param>
  errors: string[]
  requireOneOf?: string[]
  requiresWhenConsuming?: Record<string, unknown>
}
type Source = {
  version: number
  status: string
  tool: string
  types: Record<string, unknown>
  actions: Action[]
  errors: { existing: string[]; domain: Record<string, unknown> }
}
type File = { file: string; content: string }
type Gen = { ok: boolean; stale: unknown[]; files: File[] }
type J = Record<string, unknown>
type CatalogAddition = { family: string; op: string }
type Baseline = {
  sourceCommit?: string
  fileCount: number
  aggregateSha256: string
  method: string
}
type SignatureChange = { full_name: string; oldSignature: string; newSignature: string }
type SignatureBaseline = {
  opsFile: string
  fileCount: number
  aggregateSha256: string
  internalSha256: string
  oldOpsSha256: string
  newOpsSha256: string
  method: string
  changes: SignatureChange[]
}
type Fixture = {
  source: {
    sha256: string
    beforeSculptDirectionSha256: string
    tool: string
    counts: Record<string, number>
  }
  baseline: Baseline & { sourceCommit: string; catalogAdditions: CatalogAddition[] }
  supervisedAct: {
    previousActSha256: string
    actSha256: string
    previousManifestSha256: string
    manifestSha256: string
    aggregateSha256: string
    internalSha256: string
  }
  signatureBaseline: SignatureBaseline
  previousBaseline: Baseline
  assetBaseline: Baseline & { catalogAdditions: CatalogAddition[]; internalSha256: string }
  internalDomains: {
    field: string
    values: string[]
    baseline: Baseline
    changedFiles: string[]
  }
  python: {
    counts: {
      publicDomains: number
      modules: number
      compatDomains: number
      compatDomainMap: number
      compatModuleMap: number
      addresses: number
      modelingActions: number
      importlinterContracts: number
      internalDomainsFieldLines: number
    }
  }
  projections: Record<string, string>
  exports: Record<string, string>
  controlled: { hostLocal: string; blenderSession: string }
  rejections: string[]
}

type PythonSource = {
  target: {
    domains: string[]
    nonAddresses: string[]
    packages: string[]
    packageRoot: Record<string, string>
    internalDomains?: unknown
  }
  compat: {
    domains: string[]
    domainMap: Record<string, string>
    moduleMap: Record<string, string>
  }
  modules: Record<string, { targetDomain: string; legacyDomain: string; legacyModule: string }>
}

const PY_REGISTRY = 'blender/python/dsh_blender_runtime/generated/registry.py'
const PY_ADDRESSES = 'contracts/derived/addresses.json'
const PY_ADDRESSES_TS = 'shared/protocol/addresses.generated.ts'
const PY_OPS = 'contracts/derived/ops.json'
const PUBLIC_PY_DOMAINS = [
  'kernel',
  'workflow',
  'geometry',
  'assembly',
  'render',
  'export',
  'animation',
]
const COMPAT_PY_DOMAINS = ['core', 'geometry', 'assembly', 'render', 'export', 'animation']

const readJson = (file: string) => JSON.parse(fs.readFileSync(pkgPath(file), 'utf8'))
const fixture = readJson('tests/fixtures/modeling/contract-generation.json') as Fixture
const realText = fs.readFileSync(pkgPath('contracts/source/modeling.json'), 'utf8')
const realSource = JSON.parse(realText) as Source
const toolsSource = readJson('contracts/source/tools.json') as {
  tools: Array<{ name: string; actions: string[] }>
}
const publicContract = readJson('tests/fixtures/public-contract.json') as J
const generatedFiles = GENERATED as string[]
const lf = (text: string) => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const sourceSha = (text: string) => sha256(lf(text))

const eq = (actual: unknown, expected: unknown, label = 'value') =>
  expect(actual, label).toEqual(expected)
const obj = (v: unknown, atLabel: string): J => {
  expect(v !== null && typeof v === 'object' && !Array.isArray(v), atLabel).toBe(true)
  return v as J
}
const arr = (v: unknown, atLabel: string): unknown[] => {
  expect(Array.isArray(v), atLabel).toBe(true)
  return v as unknown[]
}
const pr = (v: unknown, key: string) => obj(obj(v, key).properties, key)[key]
const itm = (v: unknown) => obj(v, 'items').items
const filesMap = (files: File[]) => new Map(files.map((e) => [e.file, e.content]))
const contentOf = (files: Map<string, string>, file: string) => {
  const content = files.get(file)
  expect(content, 'missing generated file ' + file).toBeDefined()
  return content ?? ''
}
const countsOf = (actions: Action[]) => ({
  total: actions.length,
  hostLocal: actions.filter((a) => a.owner === 'H' && a.tier === 'host-local').length,
  blenderSession: actions.filter((a) => a.owner === 'P' && a.tier === 'blender-session').length,
  ...(actions.some((a) => a.owner === 'C')
    ? { pureCompute: actions.filter((a) => a.owner === 'C' && a.tier === 'pure-compute').length }
    : {}),
})
const words = (text: string) => text.split(' ')
const pairs = (text: string) => text.split(' ').map((entry) => entry.split(':'))

let isolatedRoot = DEFAULT_ROOT

function copyFromDisk(root: string, relative: string) {
  const source = pkgPath(...relative.split('/'))
  const target = path.join(root, ...relative.split('/'))
  if (!fs.existsSync(source)) {
    fs.rmSync(target, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(source, target)
}

function copyDirFromDisk(root: string, relative: string) {
  const source = pkgPath(...relative.split('/'))
  const target = path.join(root, ...relative.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.cpSync(source, target, { recursive: true, force: true })
}

function makeIsolatedRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-modeling-gen-'))
  try {
    const prefix = root.replaceAll('\\', '/') + '/'
    execFileSync(
      'git',
      [
        'checkout-index',
        '--prefix=' + prefix,
        '--',
        'blender/addon/dsh_blender_bridge/protocol/commands.py',
      ],
      { cwd: DEFAULT_ROOT, stdio: 'pipe' },
    )
    copyDirFromDisk(root, 'contracts/source')
    copyDirFromDisk(root, 'blender/python')
    for (const file of [
      '.prettierrc.json',
      'package.json',
      'README.md',
      'docs/zh/README.md',
      'docs/architecture.md',
      'AGENTS.md',
      'llms.txt',
      'tests/fixtures/addon/dsh_blender_bridge-2.1.0.zip',
    ]) {
      copyFromDisk(root, file)
    }
    for (const file of generatedFiles) copyFromDisk(root, file)
    return root
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true })
    throw error
  }
}

beforeAll(() => {
  isolatedRoot = makeIsolatedRoot()
})

afterAll(() => {
  if (isolatedRoot !== DEFAULT_ROOT) fs.rmSync(isolatedRoot, { recursive: true, force: true })
})
const CATALOG_KEYS = words('op owner tier effect roles summary errors')
const POLICY_KEYS = words('owner tier effect roles')
const PYTHON_KEYS = words('op owner tier effect roles summary errors')
const PYTHON_ROW_KEYS = words('effect errors op owner roles status summary tier')

let realGeneration: Promise<Gen> | undefined
const loadReal = () => (realGeneration ??= generate(isolatedRoot, { check: true }) as Promise<Gen>)
async function loadRender(): Promise<(root: string, text: string) => Promise<File[]>> {
  const module = await import('../../../scripts/gen.mjs')
  const render = Reflect.get(module, 'renderContracts')
  expect(typeof render, 'scripts/gen.mjs must export renderContracts(root, text)').toBe('function')
  return render as (root: string, text: string) => Promise<File[]>
}
async function renderPythonRegistryWith(
  mutate?: (config: PythonSource) => void,
): Promise<Map<string, string>> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-modeling-py-'))
  try {
    fs.cpSync(isolatedRoot, root, { recursive: true })
    const file = path.join(root, 'contracts', 'source', 'python.json')
    const config = JSON.parse(fs.readFileSync(file, 'utf8')) as PythonSource
    mutate?.(config)
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8')
    const module = await import('../../../scripts/gen/python-registry.mjs')
    const render = Reflect.get(module, 'render') as (root: string) => Promise<{ files: File[] }>
    return filesMap((await render(root)).files)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}
const normalizePythonRegistry = (text: string) =>
  text
    .replace(/^# source-sha256: [0-9a-f]{64}\n/m, '')
    .replace('INTERNAL_DOMAINS = ["modeling"]\n\n', '')
function aggregateSha(files: File[]): string {
  const rows: [string, string][] = files.map((e) => [e.file, sha256(e.content)])
  rows.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return sha256(JSON.stringify(rows))
}
// Pin every new file first, then reconstruct the historical set by undoing only
// the two copies of the act.py hash in the verified boot manifest.
function checkActBaselines(files: File[], key: 'internalSha256' | 'aggregateSha256') {
  const current = fixture.supervisedAct
  expect(current, 'missing supervised act baseline').toBeDefined()
  eq(aggregateSha(files), current[key], 'all current projections')
  const bootPath = 'shared/protocol/boot.generated.ts'
  const boot = files.filter((row) => row.file === bootPath)
  eq(boot.length, 1, 'unique boot manifest')
  const text = boot[0].content
  eq(sha256(text), current.manifestSha256, 'current boot manifest')
  eq(text.split(current.actSha256).length, 3, 'act identity appears twice')
  const original = text.replaceAll(current.actSha256, current.previousActSha256)
  eq(sha256(original), current.previousManifestSha256, 'historical boot manifest')
  const oldFiles = files.map((row) =>
    row.file === bootPath ? { file: bootPath, content: original } : row,
  )
  eq(aggregateSha(oldFiles), fixture.assetBaseline[key], 'all historical projections')
}
function restoreSignedOps(files: File[]): File[] {
  const signed = fixture.signatureBaseline
  expect(signed, 'missing signature baseline').toBeDefined()
  eq(files.length, signed.fileCount, 'signed file count')
  eq(files.map((entry) => entry.file).sort(), [...generatedFiles].sort(), 'signed generated files')
  const ops = files.filter((entry) => entry.file === signed.opsFile)
  eq(ops.length, 1, 'unique signed ops projection')
  const raw = ops[0].content
  eq(sha256(raw), signed.newOpsSha256, 'new ops digest')
  expect(raw.endsWith('\n'), 'new ops trailing newline').toBe(true)
  expect(raw.includes('\r'), 'new ops LF newlines').toBe(false)
  const currentDoc = obj(JSON.parse(raw), 'current ops')
  const currentRows = arr(currentDoc.ops, 'current ops rows').map((row) =>
    obj(row, 'current ops row'),
  )
  eq(raw, JSON.stringify(currentDoc, null, 2) + '\n', 'new ops canonical JSON')
  const historicalDoc = obj(JSON.parse(raw), 'historical ops')
  const historicalRows = arr(historicalDoc.ops, 'historical ops rows').map((row) =>
    obj(row, 'historical ops row'),
  )
  eq(historicalRows.length, currentRows.length, 'ops row count')
  const declared = signed.changes.map((change) => change.full_name)
  eq(new Set(declared).size, declared.length, 'declared signature names are unique')
  for (const change of signed.changes) {
    expect(change.newSignature, change.full_name + ' extension').not.toBe(change.oldSignature)
    const matches = currentRows.filter((row) => row.full_name === change.full_name)
    eq(matches.length, 1, 'unique ops row ' + change.full_name)
    const index = currentRows.indexOf(matches[0])
    const row = matches[0]
    const historicalRow = historicalRows[index]
    eq(Object.keys(historicalRow), Object.keys(row), change.full_name + ' keys')
    for (const [field, value] of Object.entries(row))
      if (field !== 'signature')
        eq(historicalRow[field], value, change.full_name + '.' + field + ' untouched')
    eq(row.signature, change.newSignature, change.full_name + ' new signature')
    historicalRow.signature = change.oldSignature
    eq(historicalRow.signature, change.oldSignature, change.full_name + ' old signature')
  }
  const changed = currentRows
    .map((row, index) =>
      JSON.stringify(row) === JSON.stringify(historicalRows[index]) ? '' : String(row.full_name),
    )
    .filter(Boolean)
    .sort()
  eq(changed, [...declared].sort(), 'exact changed ops rows')
  const historicalRaw = JSON.stringify(historicalDoc, null, 2) + '\n'
  expect(historicalRaw.endsWith('\n'), 'historical ops trailing newline').toBe(true)
  expect(historicalRaw.includes('\r'), 'historical ops LF newlines').toBe(false)
  eq(sha256(historicalRaw), signed.oldOpsSha256, 'historical ops digest')
  return files.map((entry) =>
    entry.file === signed.opsFile ? { file: signed.opsFile, content: historicalRaw } : entry,
  )
}
function checkSignedActBaseline(files: File[], key: 'internalSha256' | 'aggregateSha256'): File[] {
  const signed = fixture.signatureBaseline
  expect(signed, 'missing signature baseline').toBeDefined()
  eq(aggregateSha(files), signed[key], 'new ' + key)
  return restoreSignedOps(files)
}
function sdkSchema(value: unknown, atLabel: string): JsonSchemaNode {
  const schema = obj(value, atLabel)
  assertSupportedJsonSchema(schema)
  return schema
}
const bad = (schema: JsonSchemaNode, value: unknown) =>
  expect(validateJsonSchemaValue(schema, value).length, 'expected violation').toBeGreaterThan(0)
function readRenderedTs(source: string): J {
  const index = source.indexOf('\n// Modeling-Source: ')
  expect(index, 'rendered TypeScript must append a Modeling-Source section').toBeGreaterThan(-1)
  const output = ts.transpileModule(source.slice(index + 1), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports: J = {}
  vm.runInNewContext(output, { exports }, { timeout: 1000 })
  return JSON.parse(JSON.stringify(exports)) as J
}
function trailingJsonAssignment(source: string, name: string): unknown {
  const marker = '\n' + name + ' = '
  const index = source.lastIndexOf(marker)
  expect(index, name + ' must be the final Python assignment').toBeGreaterThan(-1)
  return JSON.parse(source.slice(index + marker.length).trim())
}
function provenance(content: string, comment: '//' | '#'): string {
  expect(content).toContain('\n' + comment + ' Modeling-Source: contracts/source/modeling.json')
  const match = new RegExp('\n' + comment + ' modeling-source-sha256: ([0-9a-f]{64})').exec(content)
  expect(match, 'modeling provenance sha line').not.toBeNull()
  return match?.[1] ?? ''
}
function snapshotGenerated() {
  return {
    stats: generatedFiles.map((file) => {
      const stat = fs.statSync(pkgPath(...file.split('/')))
      return [file, stat.size, stat.mtimeMs] as const
    }),
    watched: [
      fs.readFileSync(pkgPath('shared', 'protocol', 'tool-surface.generated.ts'), 'utf8'),
      fs.readFileSync(pkgPath('contracts', 'derived', 'counts.json'), 'utf8'),
    ],
  }
}
function closedSchema(value: unknown, action: Action) {
  const schema = sdkSchema(value, action.op + ' SDK schema')
  eq(schema.type, 'object', action.op)
  eq(schema.additionalProperties, false, action.op)
  const names = Object.keys(action.parameters)
  eq(Object.keys(obj(schema.properties, action.op)).sort(), [...names].sort(), action.op)
  const required = names.filter((name) => action.parameters[name].required)
  eq([...(arr(schema.required, action.op) as string[])].sort(), [...required].sort(), action.op)
  return { schema, names, required }
}
function checkRow(row: unknown, action: Action, keys: string[]) {
  const entry = obj(row, action.op + ' row')
  for (const key of keys) eq(entry[key], action[key as keyof Action], action.op + '.' + key)
  eq(entry.status, 'declaration-only', action.op + '.status')
  return entry
}

type ExtraRejection = [string, (source: Source) => void, RegExp?]
const boolAction = (s: Source) => s.actions.find((a) => a.op === 'modeling_boolean_add')!
const revisionParam = (s: Source) =>
  s.actions.flatMap((a) => Object.values(a.parameters)).find((p) => p.type === 'revision')!
const constParam = (s: Source) =>
  s.actions.flatMap((a) => Object.values(a.parameters)).find((p) => Object.hasOwn(p, 'const'))!
const extraRejections: ExtraRejection[] = [
  ['unresolved target list', (s) => (s.types.targets = 'unresolved target list')],
  ['non-string nested enum', (s) => (obj(s.types.evidence, 'evidence').kind = [42])],
  ['empty nested enum', (s) => (obj(s.types.evidence, 'evidence').kind = [])],
  [
    'duplicate nested enum',
    (s) => (obj(s.types.evidence, 'evidence').kind = ['observation', 'observation']),
  ],
  [
    'recursive type cycle',
    (s) => (obj(s.types.resource, 'resource').id = 'resource'),
    /cycle|circular|recursive/i,
  ],
  ['array owner', (s) => (s.actions[0].owner = ['H'] as unknown as string)],
  [
    'task action assigned to blender session',
    (s) => ((s.actions[0].owner = 'P'), (s.actions[0].tier = 'blender-session')),
  ],
  [
    'unregistered existing error',
    (s) => (
      s.errors.existing.push('fake_not_registered'),
      s.actions[0].errors.push('fake_not_registered')
    ),
  ],
  [
    'consume cutter default true',
    (s) => (obj(boolAction(s).parameters.consume_cutter, 'c').default = true),
  ],
  ['missing consumption constraint', (s) => delete boolAction(s).requiresWhenConsuming],
  [
    'disabled consumption scope',
    (s) => (boolAction(s).requiresWhenConsuming!.requiresScope = false),
  ],
  ['non-bake consumption', (s) => (boolAction(s).requiresWhenConsuming!.persistence = 'keep_live')],
  [
    'revision default beyond safe integer',
    (s) => (revisionParam(s).default = Number.MAX_SAFE_INTEGER + 1),
  ],
  [
    'const default conflict',
    (s) => {
      const parameter = constParam(s)
      parameter.default = arr(s.types[parameter.type], 'enum').find(
        (value) => value !== parameter.const,
      )
    },
  ],
]

describe('modeling contract generation', () => {
  it('limits optional field records and nested vector data and rejects unauthorised mutation of the compute tier', async () => {
    const { parseModeling } = await import(
      pathToFileURL(path.join(DEFAULT_ROOT, 'scripts', 'gen', 'modeling.mjs')).href
    )
    const src = structuredClone(realSource)
    const parse = (s: typeof src) => parseModeling(JSON.stringify(s), new Set(src.errors.existing))
    const model = parse(src)
    expect(model.counts).toEqual({ total: 62, hostLocal: 8, blenderSession: 48, pureCompute: 6 })
    expect(Object.keys(model.pythonActions)).toHaveLength(fixture.python.counts.modelingActions)
    expect(model.validation.modeling_effect_add.properties.parameters).toMatchObject({
      additionalProperties: false,
      required: [],
    })
    expect(model.validation.modeling_loft_create.properties.rings_mm.items.items).toMatchObject({
      minItems: 3,
      maxItems: 3,
      items: { type: 'number' },
    })
    for (const patch of [
      { effect: 'write' },
      { owner: 'H', tier: 'host-local' },
      { owner: 'P', tier: 'blender-session' },
    ]) {
      const bad = structuredClone(src)
      Object.assign(bad.actions.at(-1)!, patch)
      expect(() => parse(bad)).toThrow()
    }
    for (const desc of [
      { $array: 'gn_number', minItems: 3, maxItems: 1 },
      { $array: 'missing', minItems: 1 },
      { $fields: { axis: 'text' }, required: ['owner'] },
      { $fields: { constructor: 'text' }, required: [] },
      { $array: 'gn_number', minItems: 2, open: true },
    ]) {
      const bad = structuredClone(src)
      bad.types.bad_descriptor = desc
      expect(() => parse(bad)).toThrow()
    }
  })

  it('projects signed finite GN values and only the named native graph failures', async () => {
    const render = await loadRender()
    const source = structuredClone(realSource)
    source.types.gn_number = 'finite number'
    const descriptor = { owner: 'P', retryable: false, description: 'GN test' }
    for (const code of ['input_is_linked', 'out_of_range']) source.errors.domain[code] = descriptor
    const item = source.actions.find((entry) => entry.op === 'modeling_bevel_add')!
    item.parameters.probe = { type: 'gn_number', required: false, default: -0.25 }
    await expect(render(isolatedRoot, JSON.stringify(source))).resolves.toHaveLength(
      fixture.baseline.fileCount,
    )
    source.errors.domain.unknown_graph_error = descriptor
    await expect(render(isolatedRoot, JSON.stringify(source))).rejects.toThrow(
      /invalid domain error/,
    )
    delete source.errors.domain.unknown_graph_error
    source.errors.domain.input_is_linked = { ...descriptor, owner: 'H' }
    await expect(render(isolatedRoot, JSON.stringify(source))).rejects.toThrow(/owner/)
  })

  it('preserves the entire previous declaration apart from optional sculpt direction', () => {
    const previous = structuredClone(realSource)
    const stroke = obj(previous.types.sculpt_stroke, 'sculpt_stroke')
    const fields = obj(stroke.$fields, 'sculpt_stroke.$fields')
    eq(fields.direction, 'point_data')
    eq(stroke.required, ['points', 'radius'])
    delete fields.direction
    eq(
      sourceSha(JSON.stringify(previous, null, 2) + '\n'),
      fixture.source.beforeSculptDirectionSha256,
    )
  })

  it('projects every frozen declaration-only action into all five generated surfaces', async () => {
    const result = await loadReal()
    eq(result.ok, true)
    eq(result.stale, [])
    eq(result.files.length, fixture.baseline.fileCount)
    eq(result.files.map((e) => e.file).sort(), [...generatedFiles].sort())
    const files = filesMap(result.files)
    const actions = realSource.actions
    const ops = actions.map((action) => action.op)
    eq(realSource.version, 1)
    eq(realSource.status, 'declaration-only')
    eq(realSource.tool, fixture.source.tool)
    eq(sourceSha(realText), fixture.source.sha256)
    eq(countsOf(actions), fixture.source.counts)

    const P = fixture.projections
    const E = fixture.exports
    const surface = (await import('../../../shared/protocol/tool-surface.generated.js')) as J
    const policyModule = (await import('../../../shared/protocol/op-policy.generated.js')) as J
    const catalogModule = (await import('../../../runtime/catalog/data.generated.js')) as J
    eq(Reflect.get(surface, E.actionEnum), ops)
    const sc = obj(Reflect.get(surface, E.actionSchemas), 'schemas')
    const va = obj(Reflect.get(surface, E.validation), 'validation')
    eq(Reflect.get(surface, E.errorCatalog), realSource.errors)
    eq(Object.keys(sc), ops)
    eq(Object.keys(va), ops)
    const codes = new Set([...realSource.errors.existing, ...Object.keys(realSource.errors.domain)])
    const catalog = arr(Reflect.get(catalogModule, E.catalog), 'catalog').map((r) => obj(r, 'row'))
    const policy = obj(Reflect.get(policyModule, E.opPolicy), 'policy')
    eq(
      catalog.map((row) => row.op),
      ops,
    )
    eq(Object.keys(policy), ops)
    eq(Reflect.get(surface, 'MODELING_ACTION_DESCRIPTORS'), catalog)

    for (const action of actions) {
      const { schema, names, required } = closedSchema(sc[action.op], action)
      const properties = obj(schema.properties, action.op)
      for (const name of names) {
        const parameter = action.parameters[name]
        const property = obj(properties[name], action.op + '.' + name)
        eq(typeof property.type, 'string', action.op + '.' + name)
        if (Object.hasOwn(parameter, 'const')) eq(property.const, parameter.const, action.op)
        if (Object.hasOwn(parameter, 'default')) eq(property.default, parameter.default, action.op)
      }
      const rich = obj(va[action.op], action.op + ' validation')
      eq(rich.type, 'object', action.op)
      eq(rich.additionalProperties, false, action.op)
      eq(Object.keys(obj(rich.properties, action.op)).sort(), [...names].sort(), action.op)
      eq([...(arr(rich.required, action.op) as string[])].sort(), [...required].sort(), action.op)
      checkRow(
        catalog.find((row) => row.op === action.op),
        action,
        CATALOG_KEYS,
      )
      const entry = checkRow(policy[action.op], action, POLICY_KEYS)
      eq(entry.requireOneOf, action.requireOneOf, action.op)
      eq(entry.requiresWhenConsuming, action.requiresWhenConsuming, action.op)
      for (const code of action.errors) eq(codes.has(code), true, action.op + ' ' + code)
    }

    const scCreate = sc.modeling_task_create
    const vaCreate = va.modeling_task_create
    eq(obj(pr(itm(pr(pr(scCreate, 'requirements'), 'budgets')), 'limit'), 'l').type, 'number')
    eq(obj(pr(itm(pr(pr(vaCreate, 'requirements'), 'budgets')), 'limit'), 'l').minimum, 0)
    eq(obj(pr(vaCreate, 'requirements'), 'r').additionalProperties, false)
    const scObserve = sc.modeling_observe
    eq(obj(pr(scObserve, 'view'), 'v').enum, realSource.types.view)
    const resourceKind = obj(realSource.types.resource, 'r').kind
    eq(obj(pr(itm(pr(scObserve, 'targets')), 'kind'), 'k').enum, resourceKind)
    eq(obj(pr(va.modeling_observe, 'targets'), 't').minItems, 1)
    eq(obj(pr(va.modeling_observe, 'targets'), 't').uniqueItems, true)
    eq(obj(pr(sc.modeling_modifier_bake, 'persistence'), 'p').const, 'bake')
    eq(obj(pr(sc.modeling_boolean_add, 'consume_cutter'), 'c').default, false)
    eq(obj(pr(va.modeling_bevel_add, 'width_mm'), 'w').exclusiveMinimum, 0)
    eq(obj(pr(va.modeling_bevel_add, 'angle_deg'), 'a').maximum, 180)
    eq(obj(pr(va.modeling_bevel_add, 'segments'), 's').minimum, 1)
    eq(obj(pr(va.modeling_task_assign, 'acceptance_version'), 'v').minimum, 1)
    const evidence = pr(va.modeling_task_evidence, 'evidence')
    eq(obj(itm(pr(evidence, 'revision_vector')), 'rv').type, 'object')
    eq(obj(pr(evidence, 'content_sha256'), 'sha').pattern, '^[0-9a-f]{64}$')
    const booleanAdd = actions.find((action) => action.op === 'modeling_boolean_add')!
    eq(obj(va.modeling_boolean_add, 'b').requiresWhenConsuming, booleanAdd.requiresWhenConsuming)
    eq(Object.hasOwn(obj(sc.modeling_boolean_add, 'b'), 'requiresWhenConsuming'), false)
    const bevelSet = actions.find((action) => action.op === 'modeling_bevel_set')!
    eq(
      obj(va.modeling_bevel_set, 'b').anyOf,
      bevelSet.requireOneOf?.map((name) => ({ required: [name] })),
    )
    eq(Object.hasOwn(obj(sc.modeling_bevel_set, 'b'), 'anyOf'), false)

    const resource = { id: 'r', kind: 'object', revision: 1, generation: 0 }
    const observeSdk = sdkSchema(scObserve, 'observe SDK')
    const validObserve = { targets: [resource], view: 'base' }
    eq(validateJsonSchemaValue(observeSdk, validObserve), [])
    bad(observeSdk, { ...validObserve, view: 'other' })
    bad(observeSdk, { ...validObserve, extra: true })
    bad(observeSdk, { targets: [resource] })
    const bake = sdkSchema(sc.modeling_modifier_bake, 'bake SDK')
    const bakeInput = { target: resource, modifier: resource }
    eq(validateJsonSchemaValue(bake, { ...bakeInput, persistence: 'bake' }), [])
    bad(bake, { ...bakeInput, persistence: 'keep_live' })
    // SDK does not execute requireOneOf; MODELING_ACTION_VALIDATION owns that rule.
    eq(validateJsonSchemaValue(sdkSchema(sc.modeling_bevel_set, 'bevel SDK'), bakeInput), [])

    eq(
      Reflect.get(surface, 'TOOL_NAMES'),
      toolsSource.tools.map((tool) => tool.name),
    )
    const actionSets = obj(Reflect.get(surface, 'TOOL_ACTION_SETS'), 'TOOL_ACTION_SETS')
    for (const tool of toolsSource.tools) eq(actionSets[tool.name], tool.actions, tool.name)
    const families = arr(Reflect.get(catalogModule, 'PLAN_CATALOG'), 'c').map((f) => obj(f, 'f'))
    eq(families.length, Number(publicContract.families))
    const legacyOps = families.flatMap((f) => arr(f.ops, 'o').map((op) => String(f.prefix) + op))
    eq(legacyOps.length, Number(publicContract.ops))
    const legacyLists = [
      arr(Reflect.get(surface, 'TOOL_OP_PLAN_OPS'), 'plan ops'),
      ...words(
        'PLAN_READ_ONLY_OPS PLAN_HOST_LOCAL_OPS PLAN_SESSION_FREE_OPS PLAN_SESSION_READ_OPS',
      ).map((name) => arr(Reflect.get(policyModule, name), name)),
      legacyOps,
    ]
    for (const list of legacyLists) for (const op of ops) eq(list.includes(op), false)

    const pyContent = contentOf(files, P.pythonRegistry)
    eq(/^def\s/m.test(pyContent), false)
    expect(pyContent.trimEnd().split('\n').length).toBeLessThanOrEqual(1000)
    const pyActions = obj(trailingJsonAssignment(pyContent, E.pythonActions), 'python')
    const pActions = actions.filter((action) => action.owner === 'P')
    eq(
      Object.keys(pyActions),
      pActions.map((action) => action.op),
    )
    for (const action of actions) if (action.owner !== 'P') eq(pyActions[action.op], undefined)
    for (const action of pActions) {
      const entry = checkRow(pyActions[action.op], action, PYTHON_KEYS)
      eq(Object.keys(entry).sort(), PYTHON_ROW_KEYS)
    }

    const counts = obj(JSON.parse(contentOf(files, P.counts)), 'counts')
    eq(counts.modeling, countsOf(actions))
    const countText =
      'tools:tools families:families ops:ops contractPaths:routes routeDefs:routeDefs ' +
      'commands:commands wireCommands:wireCommands protocol:protocol addonVersion:addon ' +
      'legacyAddonVersion:legacyAddon legacyAddonSha256:legacyAddonSha256'
    for (const [countKey, fixtureKey] of pairs(countText))
      eq(counts[countKey], publicContract[fixtureKey], countKey)
    const realHash = sourceSha(realText)
    for (const file of [P.toolSurface, P.catalog, P.opPolicy])
      eq(provenance(contentOf(files, file), '//'), realHash, file)
    eq(provenance(pyContent, '#'), realHash)
  })

  it('keeps pure renderContracts equal to generate and the fixture baseline for an empty action set', async () => {
    const render = await loadRender()
    const result = await loadReal()
    const renderedReal = await render(isolatedRoot, realText)
    eq(renderedReal.map((e) => e.file).sort(), [...generatedFiles].sort())
    eq(renderedReal.map((e) => e.file).sort(), result.files.map((e) => e.file).sort())
    const realMap = filesMap(result.files)
    for (const entry of renderedReal) eq(entry.content, realMap.get(entry.file), entry.file)
    const before = snapshotGenerated()
    const empty = structuredClone(realSource)
    empty.actions = []
    const renderedEmpty = await render(isolatedRoot, JSON.stringify(empty, null, 2))
    const internal = fixture.internalDomains
    eq(renderedEmpty.length, fixture.baseline.fileCount)
    eq(renderedEmpty.length, internal.baseline.fileCount)
    const historicalEmpty = checkSignedActBaseline(renderedEmpty, 'internalSha256')
    checkActBaselines(historicalEmpty, 'internalSha256')
    expect(fixture.assetBaseline.internalSha256).not.toBe(fixture.assetBaseline.aggregateSha256)
    expect(internal.baseline.aggregateSha256).not.toBe(fixture.baseline.aggregateSha256)
    eq(snapshotGenerated(), before)
    const emptyMap = filesMap(renderedEmpty)
    for (const file of Object.values(fixture.projections)) {
      if (file === fixture.projections.counts) continue
      eq(contentOf(realMap, file).startsWith(contentOf(emptyMap, file)), true, file)
    }
    const strip = (value: unknown) => {
      const copy = { ...obj(value, 'counts') }
      delete copy.modeling
      return copy
    }
    const realCounts = JSON.parse(contentOf(realMap, fixture.projections.counts))
    const emptyCounts = JSON.parse(contentOf(emptyMap, fixture.projections.counts))
    eq(strip(realCounts), strip(emptyCounts))
  })

  it('reads target.internalDomains from python.json and registers INTERNAL_DOMAINS without exposing a new addressable domain', async () => {
    const realPython = readJson('contracts/source/python.json') as PythonSource
    eq(realPython.target.domains, PUBLIC_PY_DOMAINS, 'public domains')
    eq(Object.keys(realPython.modules).length, fixture.python.counts.modules, 'public modules')
    eq(realPython.compat.domains, COMPAT_PY_DOMAINS, 'compat domains')
    eq(
      Object.keys(realPython.compat.domainMap).length,
      fixture.python.counts.compatDomainMap,
      'compat domainMap',
    )
    eq(
      Object.keys(realPython.compat.moduleMap).length,
      fixture.python.counts.compatModuleMap,
      'compat moduleMap',
    )
    eq(Object.hasOwn(realPython.modules, 'modeling'), false, 'modeling is not a public module')

    const without = await renderPythonRegistryWith((config) => {
      delete config.target.internalDomains
    })
    const withInternal = await renderPythonRegistryWith((config) => {
      config.target.internalDomains = ['modeling']
    })

    const oldRegistry = contentOf(without, PY_REGISTRY)
    const newRegistry = contentOf(withInternal, PY_REGISTRY)
    expect(oldRegistry).not.toContain('INTERNAL_DOMAINS')
    expect(newRegistry).toContain('\nINTERNAL_DOMAINS = ["modeling"]\n')
    expect(newRegistry).toContain('\nDOMAINS = ' + JSON.stringify(PUBLIC_PY_DOMAINS) + '\n')
    expect(newRegistry).not.toContain("'modeling.")
    expect(newRegistry).not.toContain("'domain': 'modeling'")
    eq(
      (newRegistry.match(/'module':/g) ?? []).length,
      fixture.python.counts.modules,
      'registry modules',
    )
    eq(normalizePythonRegistry(newRegistry), normalizePythonRegistry(oldRegistry))

    for (const file of [PY_ADDRESSES, PY_ADDRESSES_TS, PY_OPS]) {
      eq(contentOf(withInternal, file), contentOf(without, file), file)
    }
    const addresses = obj(JSON.parse(contentOf(withInternal, PY_ADDRESSES)), 'addresses')
    eq(addresses.domains, PUBLIC_PY_DOMAINS, 'addresses domains')
    eq(
      Object.keys(obj(addresses.addresses, 'addresses')).length,
      fixture.python.counts.addresses,
      'addresses count',
    )
    eq(
      Object.keys(obj(addresses.modules, 'modules')).length,
      fixture.python.counts.modules,
      'addresses modules',
    )
    expect(JSON.stringify(addresses)).not.toContain('modeling')
  })

  it('rejects malformed target.internalDomains values instead of widening public domains', async () => {
    for (const value of [
      [],
      ['geometry'],
      ['modeling', 'geometry'],
      ['modeling', 'modeling'],
      'modeling',
      [1],
      ['modeling', ''],
    ]) {
      await expect(
        renderPythonRegistryWith((config) => {
          config.target.internalDomains = value
        }),
        JSON.stringify(value),
      ).rejects.toThrow(/target\.internalDomains/)
    }
  })

  it('reaches the asset-library dev baseline by removing only target.internalDomains and changes only the python registry', async () => {
    const internal = fixture.internalDomains
    const realPythonText = fs.readFileSync(pkgPath('contracts/source/python.json'), 'utf8')
    const realPython = JSON.parse(realPythonText) as PythonSource
    eq(realPython.target.domains, PUBLIC_PY_DOMAINS, 'public domains')
    eq(realPython.target.internalDomains, internal.values, internal.field)
    eq(Object.keys(realPython.modules).length, fixture.python.counts.modules, 'public modules')

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-modeling-revert-'))
    let renderedReverted: File[]
    try {
      fs.cpSync(isolatedRoot, root, { recursive: true })
      const file = path.join(root, 'contracts', 'source', 'python.json')
      const raw = fs.readFileSync(file, 'utf8')
      const config = JSON.parse(raw) as PythonSource
      eq(config.target.internalDomains, internal.values, 'isolated internalDomains')
      const fieldLine = '    "internalDomains": ' + JSON.stringify(internal.values) + ',\n'
      expect(raw.split(fieldLine).length - 1, 'single new field line').toBe(
        fixture.python.counts.internalDomainsFieldLines,
      )
      const reverted = raw.replace(fieldLine, '')
      const revertedConfig = JSON.parse(reverted) as PythonSource
      eq(Object.hasOwn(revertedConfig.target, 'internalDomains'), false)
      fs.writeFileSync(file, reverted, 'utf8')
      const render = await loadRender()
      const empty = structuredClone(realSource)
      empty.actions = []
      renderedReverted = await render(root, JSON.stringify(empty, null, 2))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
    eq(renderedReverted.length, fixture.baseline.fileCount)
    eq(renderedReverted.length, fixture.assetBaseline.fileCount)
    const historicalReverted = checkSignedActBaseline(renderedReverted, 'aggregateSha256')
    checkActBaselines(historicalReverted, 'aggregateSha256')

    const render = await loadRender()
    const empty = structuredClone(realSource)
    empty.actions = []
    const renderedNew = await render(isolatedRoot, JSON.stringify(empty, null, 2))
    eq(renderedNew.length, internal.baseline.fileCount)
    const historicalNew = checkSignedActBaseline(renderedNew, 'internalSha256')
    checkActBaselines(historicalNew, 'internalSha256')

    const oldMap = filesMap(renderedReverted)
    const newMap = filesMap(renderedNew)
    eq([...newMap.keys()].sort(), [...oldMap.keys()].sort())
    const changed = [...oldMap.keys()].filter(
      (file) => contentOf(newMap, file) !== contentOf(oldMap, file),
    )
    eq(changed.sort(), [...internal.changedFiles].sort())
    eq(changed, [PY_REGISTRY])

    const oldRegistry = contentOf(oldMap, PY_REGISTRY)
    const newRegistry = contentOf(newMap, PY_REGISTRY)
    expect(newRegistry).toContain('\nINTERNAL_DOMAINS = ' + JSON.stringify(internal.values) + '\n')
    eq(normalizePythonRegistry(newRegistry), normalizePythonRegistry(oldRegistry))
    const oldHash = /^# source-sha256: ([0-9a-f]{64})$/m.exec(oldRegistry)?.[1]
    const newHash = /^# source-sha256: ([0-9a-f]{64})$/m.exec(newRegistry)?.[1]
    eq(newHash, sourceSha(realPythonText))
    expect(oldHash).toMatch(/^[0-9a-f]{64}$/)
    expect(oldHash).not.toBe(newHash)

    const realResult = await loadReal()
    eq(realResult.ok, true)
    eq(realResult.stale, [])
    const realGenerated = contentOf(filesMap(realResult.files), PY_REGISTRY)
    expect(realGenerated).toContain(
      '\nINTERNAL_DOMAINS = ' + JSON.stringify(internal.values) + '\n',
    )
    expect(realGenerated).toContain('# source-sha256: ' + sourceSha(realPythonText))
    expect(realGenerated).toContain('# Modeling-Source: contracts/source/modeling.json')
    expect((realGenerated.match(/"op": "modeling_/g) ?? []).length).toBe(
      fixture.python.counts.modelingActions,
    )
    const realAddresses = readJson(PY_ADDRESSES) as {
      domains: string[]
      addresses: Record<string, string>
      modules: Record<string, unknown>
    }
    eq(realAddresses.domains, PUBLIC_PY_DOMAINS)
    eq(Object.keys(realAddresses.addresses).length, fixture.python.counts.addresses)
    eq(Object.keys(realAddresses.modules).length, fixture.python.counts.modules)
    expect(JSON.stringify(realAddresses)).not.toContain('modeling')
  })

  it('projects controlled host-local and blender-session declarations without polluting legacy output', async () => {
    const render = await loadRender()
    const result = await loadReal()
    const realMap = filesMap(result.files)
    const P = fixture.projections
    const E = fixture.exports
    const hostOp = fixture.controlled.hostLocal
    const pOp = fixture.controlled.blenderSession
    const controlled = structuredClone(realSource)
    const hostTemplate = realSource.actions.find((a) => a.op === 'modeling_task_read')!
    const pTemplate = realSource.actions.find((a) => a.op === 'modeling_observe')!
    const hostAction: Action = { ...structuredClone(hostTemplate), op: hostOp }
    const pAction: Action = { ...structuredClone(pTemplate), op: pOp }
    controlled.actions.push(hostAction, pAction)
    const text = JSON.stringify(controlled, null, 2)
    const ops = controlled.actions.map((action) => action.op)
    const before = snapshotGenerated()
    const rendered = await render(isolatedRoot, text)
    eq(snapshotGenerated(), before)
    const map = filesMap(rendered)
    eq(rendered.map((e) => e.file).sort(), [...generatedFiles].sort())

    const tool = readRenderedTs(contentOf(map, P.toolSurface))
    eq(tool[E.actionEnum], ops)
    const sc = obj(tool[E.actionSchemas], 'schemas')
    const va = obj(tool[E.validation], 'validation')
    eq(tool[E.errorCatalog], realSource.errors)
    eq(Object.keys(sc), ops)
    eq(Object.keys(va), ops)
    const hostSchema = closedSchema(sc[hostOp], hostAction).schema
    const pSchema = closedSchema(sc[pOp], pAction).schema
    eq(obj(pr(hostSchema, 'task_id'), 'id').type, 'string')
    eq(obj(pr(pSchema, 'targets'), 't').type, 'array')
    eq(obj(pr(pSchema, 'view'), 'v').enum, realSource.types.view)
    eq(obj(pr(va[pOp], 'view'), 'v').enum, realSource.types.view)

    const catalog = arr(readRenderedTs(contentOf(map, P.catalog))[E.catalog], 'catalog')
    eq(
      catalog.map((row) => obj(row, 'row').op),
      ops,
    )
    eq(
      tool.MODELING_ACTION_DESCRIPTORS,
      catalog.map((row) => obj(row, 'row')),
    )
    checkRow(
      catalog.find((row) => obj(row, 'row').op === hostOp),
      hostAction,
      CATALOG_KEYS.slice(0, 5),
    )
    checkRow(
      catalog.find((row) => obj(row, 'row').op === pOp),
      pAction,
      CATALOG_KEYS.slice(0, 5),
    )
    const policy = obj(readRenderedTs(contentOf(map, P.opPolicy))[E.opPolicy], 'policy')
    eq(Object.keys(policy), ops)
    checkRow(policy[hostOp], hostAction, POLICY_KEYS)
    checkRow(policy[pOp], pAction, POLICY_KEYS)
    const py = obj(
      trailingJsonAssignment(contentOf(map, P.pythonRegistry), E.pythonActions),
      'python',
    )
    eq(
      Object.keys(py),
      controlled.actions.filter((a) => a.owner === 'P').map((a) => a.op),
    )
    eq(py[hostOp], undefined)
    checkRow(py[pOp], pAction, PYTHON_KEYS)

    const counts = obj(JSON.parse(contentOf(map, P.counts)), 'counts')
    const realCounts = obj(JSON.parse(contentOf(realMap, P.counts)), 'real counts')
    eq(counts.modeling, countsOf(controlled.actions))
    const strip = (value: J) => {
      const copy = { ...value }
      delete copy.modeling
      return copy
    }
    eq(strip(counts), strip(realCounts))
    const controlledHash = sourceSha(text)
    for (const file of [P.toolSurface, P.catalog, P.opPolicy])
      eq(provenance(contentOf(map, file), '//'), controlledHash, file)
    eq(provenance(contentOf(map, P.pythonRegistry), '#'), controlledHash)
    const extended = new Set(Object.values(P))
    for (const [file, content] of realMap)
      if (!extended.has(file)) eq(contentOf(map, file), content, file)
    const prefix = (content: string, marker: string) => content.slice(0, content.indexOf(marker))
    for (const file of [P.toolSurface, P.catalog, P.opPolicy]) {
      const marker = '\n// Modeling-Source: '
      expect(contentOf(map, file).indexOf(marker), file).toBeGreaterThan(-1)
      eq(prefix(contentOf(map, file), marker), prefix(contentOf(realMap, file), marker), file)
    }
    const pyMarker = '\n# Modeling-Source: '
    expect(contentOf(map, P.pythonRegistry).indexOf(pyMarker)).toBeGreaterThan(-1)
    eq(
      prefix(contentOf(map, P.pythonRegistry), pyMarker),
      prefix(contentOf(realMap, P.pythonRegistry), pyMarker),
    )
  })

  it('rejects the seven invalid declaration classes without writing generated files', async () => {
    const render = await loadRender()
    const mutations: Record<string, (source: Source) => void> = {
      'duplicate-action': (s) => {
        s.actions.push(structuredClone(s.actions[0]))
      },
      'wrong-version': (s) => {
        s.version = 9
      },
      'unknown-type': (s) => {
        s.actions[0].parameters.task_id.type = 'not_a_type'
      },
      'unregistered-owner': (s) => {
        s.actions[0].owner = 'Z'
      },
      'invalid-role': (s) => {
        s.actions[0].roles = ['admin']
      },
      'unregistered-error': (s) => {
        s.actions[0].errors.push('modeling_unregistered_error')
      },
      'protected-parameter': (s) => {
        s.actions[0].parameters.actor = { type: 'id', required: false }
      },
    }
    const before = snapshotGenerated()
    for (const name of fixture.rejections) {
      const mutate = mutations[name]
      expect(mutate, 'missing rejection case ' + name).toBeDefined()
      const copy = structuredClone(realSource)
      mutate?.(copy)
      await expect(
        Promise.resolve().then(() => render(isolatedRoot, JSON.stringify(copy, null, 2))),
        name,
      ).rejects.toThrow()
    }
    eq(snapshotGenerated(), before)
  })

  it.each(extraRejections)(
    'extra rejection: %s',
    async (name: string, mutate: (source: Source) => void, pattern?: RegExp) => {
      const render = await loadRender()
      const before = snapshotGenerated()
      const copy = structuredClone(realSource)
      mutate(copy)
      const pending = Promise.resolve().then(() =>
        render(isolatedRoot, JSON.stringify(copy, null, 2)),
      )
      await expect(pending, name).rejects.toThrow(pattern ?? /./)
      eq(snapshotGenerated(), before)
    },
  )

  it('pins the refreshed generated signatures and restores the historical ops bytes by reversing only the five extensions', async () => {
    const signed = fixture.signatureBaseline
    expect(signed, 'missing signature baseline').toBeDefined()
    eq(signed.opsFile, PY_OPS)
    eq(signed.fileCount, fixture.baseline.fileCount)
    eq(signed.method, fixture.baseline.method)
    eq(signed.internalSha256, 'cd439fc4c730f05f84c97d0a2e426ec36f147e58f40d95b7c41a7d55efb7c2bc')
    eq(signed.aggregateSha256, 'b2f03bf3053d993eefb58bfcb06a6518ed64eb8e36b0b7d94f29be28cd85ce3b')
    eq(signed.oldOpsSha256, '9da3eba1b242285be26e0d8d45b224328173a553804f445ce94829aa0883046c')
    eq(signed.newOpsSha256, '5a740affe035dbc8ae1a1031532c5577ebe45450a5aeed96ce47ce1916c76252')
    eq(
      signed.changes.map((change) => change.full_name).sort(),
      ['deliver_verify', 'gate_deliver', 'gate_plan', 'gate_run', 'visualreport_report'],
      'exact five signature extensions',
    )
    const result = await loadReal()
    const restored = restoreSignedOps(result.files)
    eq(restored.length, fixture.baseline.fileCount)
    eq(restored.map((entry) => entry.file).sort(), [...generatedFiles].sort())
    const ops = restored.filter((entry) => entry.file === PY_OPS)
    eq(ops.length, 1, 'unique restored ops projection')
    eq(sha256(ops[0].content), signed.oldOpsSha256, 'restored ops digest')
  })

  it('pins the dev baseline and aligns the Vision, Tripo and Modeling public contracts', async () => {
    const baseline = fixture.baseline
    eq(baseline.sourceCommit, '06ae144f9a1ae27522d90ff32699f1ede1f8fb99')
    eq(baseline.fileCount, 23)
    eq(baseline.aggregateSha256, 'a382f148c568c1bfd28af70a80c8b613aeb48abfeba15c2d456447f86e64ca89')
    expect(typeof baseline.method, 'baseline.method').toBe('string')
    const previous = fixture.previousBaseline
    eq(previous.fileCount, 22)
    eq(previous.aggregateSha256, '2374a05c1b308dbfc8db61e9efd84848dd1ca4178115c685063c16ef2faafe33')
    eq(previous.method, baseline.method)
    eq(
      fixture.internalDomains.baseline.aggregateSha256,
      'e055763239acfe32d2f38206446e25a1422fd9f649089b66748d94e7acc71ce3',
    )
    const asset = fixture.assetBaseline
    eq(asset.sourceCommit, '58e9719355db3465d81fd572d8c8b84bea2771d5')
    eq(asset.fileCount, 23)
    eq(asset.method, baseline.method)
    eq(asset.aggregateSha256, '6e180cab51e21b218ad6de6846d34a890f073f57c8b97e7737a1dcb07009fc26')
    eq(asset.internalSha256, '591a3e62542127e06a934beccd525644b181c31698c29323214a0086a572c3c9')
    const python = readJson('contracts/source/python.json') as PythonSource
    eq(python.modules.asset, { targetDomain: 'workflow' })
    eq(Object.hasOwn(python.compat.moduleMap, 'asset'), false)

    const surface = (await import('../../../shared/protocol/tool-surface.generated.js')) as J
    const policyModule = (await import('../../../shared/protocol/op-policy.generated.js')) as J
    const catalogModule = (await import('../../../runtime/catalog/data.generated.js')) as J
    const tripoProjection = (await import('../../../runtime/tripo/capabilities.generated.js')) as J
    const tripoCore = (await import('../../../runtime/tripo/capabilities-core.js')) as J
    const tripoCatalog = (await import('../../../runtime/tripo/capabilities.js')) as J
    const E = fixture.exports

    const toolNames = arr(Reflect.get(surface, 'TOOL_NAMES'), 'TOOL_NAMES').map(String)
    const contractToolNames = arr(publicContract.toolNames, 'publicContract.toolNames').map(String)
    eq(new Set(toolNames), new Set(contractToolNames), 'public contract tool names')
    eq(toolNames.length, Number(publicContract.tools), 'public contract tools')
    const families = arr(Reflect.get(catalogModule, 'PLAN_CATALOG'), 'PLAN_CATALOG').map((f) =>
      obj(f, 'family'),
    )
    eq(families.length, Number(publicContract.families), 'public contract families')
    const legacyOps = families.flatMap((f) => arr(f.ops, 'ops').map((op) => String(f.prefix) + op))
    eq(legacyOps.length, Number(publicContract.ops), 'public contract ops')

    const planOps = arr(Reflect.get(surface, 'TOOL_OP_PLAN_OPS'), 'TOOL_OP_PLAN_OPS')
    const paramSchemas = obj(Reflect.get(surface, 'TOOL_PARAM_SCHEMAS'), 'TOOL_PARAM_SCHEMAS')
    const opEnum = arr(
      obj(obj(obj(paramSchemas, 'params').blender_op, 'blender_op').op, 'op').enum,
      'blender_op.op.enum',
    )
    const readOnlyOps = arr(Reflect.get(policyModule, 'PLAN_READ_ONLY_OPS'), 'PLAN_READ_ONLY_OPS')
    const hostLocalOps = arr(
      Reflect.get(policyModule, 'PLAN_HOST_LOCAL_OPS'),
      'PLAN_HOST_LOCAL_OPS',
    )
    const sessionFreeOps = arr(
      Reflect.get(policyModule, 'PLAN_SESSION_FREE_OPS'),
      'PLAN_SESSION_FREE_OPS',
    )
    const sessionReadOps = arr(
      Reflect.get(policyModule, 'PLAN_SESSION_READ_OPS'),
      'PLAN_SESSION_READ_OPS',
    )
    const modelingOps = arr(Reflect.get(surface, E.actionEnum), E.actionEnum).map(String)
    const modelingCatalog = arr(Reflect.get(catalogModule, E.catalog), E.catalog).map((row) =>
      obj(row, 'modeling row'),
    )
    const modelingPolicy = obj(Reflect.get(policyModule, E.opPolicy), E.opPolicy)

    const visionOp = 'vision_infer'
    expect(planOps, 'TOOL_OP_PLAN_OPS').toContain(visionOp)
    expect(opEnum, 'blender_op op enum').toContain(visionOp)
    expect(legacyOps, 'PLAN_CATALOG').toContain(visionOp)
    expect(hostLocalOps, 'PLAN_HOST_LOCAL_OPS').toContain(visionOp)
    expect(sessionFreeOps, 'PLAN_SESSION_FREE_OPS').toContain(visionOp)
    const isSessionFree = Reflect.get(policyModule, 'isSessionFreePlanOp') as (
      op: string,
    ) => boolean
    const isReadOnlyRouteOp = Reflect.get(policyModule, 'isReadOnlyRouteOp') as (
      route: string,
      op: string,
    ) => boolean
    const planGateMode = Reflect.get(policyModule, 'planGateMode') as (
      op: string,
      dryRun: boolean,
    ) => J
    eq(isSessionFree(visionOp), true)
    eq(isReadOnlyRouteOp('plan', visionOp), true)
    eq(planGateMode(visionOp, false), {
      readOnly: true,
      sessionRead: false,
      needsSession: false,
    })
    eq(modelingOps.includes(visionOp), false, 'vision_infer is not a modeling op')
    eq(
      modelingCatalog.some((row) => row.op === visionOp),
      false,
      'vision_infer is not a modeling op',
    )
    eq(Object.hasOwn(modelingPolicy, visionOp), false, 'vision_infer is not a modeling op')

    const tripoText = fs.readFileSync(pkgPath('contracts/source/tripo.json'), 'utf8')
    const tripoSource = JSON.parse(tripoText) as {
      docsAsOf: string
      baseUrl: string
      operations: Array<{ id: string; category: string; taskCapability: string | null }>
      models: Array<{ id: string }>
    }
    const tripoSourcePath = String(Reflect.get(tripoProjection, 'TRIPO_SOURCE_PATH'))
    const tripoSourceSha = String(Reflect.get(tripoProjection, 'TRIPO_SOURCE_SHA256'))
    const tripoDocsAsOf = String(Reflect.get(tripoProjection, 'TRIPO_DOCS_AS_OF'))
    const tripoBaseUrl = String(Reflect.get(tripoProjection, 'TRIPO_BASE_URL'))
    const tripoCapabilityIds = arr(
      Reflect.get(tripoProjection, 'TRIPO_CAPABILITY_IDS'),
      'TRIPO_CAPABILITY_IDS',
    ).map(String)
    const tripoOperationIds = arr(
      Reflect.get(tripoProjection, 'TRIPO_OPERATION_IDS'),
      'TRIPO_OPERATION_IDS',
    ).map(String)
    const tripoModelIds = arr(
      Reflect.get(tripoProjection, 'TRIPO_MODEL_IDS'),
      'TRIPO_MODEL_IDS',
    ).map(String)
    eq(tripoSourcePath, 'contracts/source/tripo.json')
    eq(tripoSourceSha, sourceSha(tripoText))
    eq(tripoDocsAsOf, tripoSource.docsAsOf)
    eq(tripoBaseUrl, tripoSource.baseUrl)
    eq(
      tripoOperationIds,
      tripoSource.operations.map((op) => op.id),
    )
    eq(
      tripoCapabilityIds,
      tripoSource.operations.flatMap((op) => (op.taskCapability ? [op.taskCapability] : [])),
    )
    eq(
      tripoModelIds,
      tripoSource.models.map((model) => model.id),
    )
    const manifest = Reflect.get(tripoProjection, 'TRIPO_MANIFEST')
    eq(Reflect.get(tripoCore, 'MANIFEST'), manifest)
    eq(
      arr(Reflect.get(tripoCore, 'OPERATIONS'), 'OPERATIONS').map((op) => obj(op, 'op').id),
      tripoOperationIds,
    )
    eq(
      [...(Reflect.get(tripoCore, 'CAPABILITIES') as Map<string, unknown>).keys()],
      tripoCapabilityIds,
    )
    eq([...(Reflect.get(tripoCore, 'MODELS') as Map<string, unknown>).keys()], tripoModelIds)
    const view = (Reflect.get(tripoCatalog, 'buildCatalogView') as () => J)()
    eq(view.sourcePath, tripoSourcePath)
    eq(view.sourceSha256, tripoSourceSha)
    eq(view.docsAsOf, tripoDocsAsOf)
    eq(
      arr(view.operations, 'catalog operations').map((op) => obj(op, 'op').id),
      tripoOperationIds,
    )
    eq(
      arr(view.capabilities, 'catalog capabilities').map((cap) => obj(cap, 'cap').id),
      tripoCapabilityIds,
    )
    eq(
      arr(view.models, 'catalog models').map((model) => obj(model, 'model').id),
      tripoModelIds,
    )

    const asyncCapabilities = tripoSource.operations
      .filter((op) => op.category === 'async-task' && op.taskCapability)
      .map((op) => op.taskCapability as string)
    const asyncOperations = tripoSource.operations
      .filter((op) => op.category === 'async-task')
      .map((op) => op.id)
    const planTables = [
      planOps,
      opEnum,
      legacyOps,
      readOnlyOps,
      hostLocalOps,
      sessionFreeOps,
      sessionReadOps,
    ]
    for (const id of [...asyncCapabilities, ...asyncOperations]) {
      for (const table of planTables) eq(table.includes(id), false, id)
      eq(modelingOps.includes(id), false, id)
    }

    const modelingTotal = fixture.source.counts.total
    eq(modelingOps.length, modelingTotal, 'modeling action count')
    eq(new Set(modelingOps).size, modelingTotal, 'modeling actions are distinct')
    for (const op of modelingOps) {
      for (const table of planTables) eq(table.includes(op), false, op)
    }
  })

  it('records the Vision and asset catalog additions against the frozen legacy operator inventory', async () => {
    const inventory = readJson('tests/fixtures/modeling/legacy-operator-inventory.json') as {
      baseline: string
      operators: Array<{ channel: string; family: string; op: string }>
      excluded: Array<{ family: string; ops: string[] }>
    }
    eq(inventory.baseline, '2f08157b4f4e4748cd9fee3e6b01df456bf559a2', 'inventory baseline')
    const key = ([family, op]: [string, string]) => family + '\u0000' + op
    const historical = [
      ...inventory.operators
        .filter((entry) => entry.channel === 'plan')
        .map((entry): [string, string] => [entry.family, entry.op]),
      ...inventory.excluded.flatMap((entry) =>
        entry.ops.map((op): [string, string] => [entry.family, op]),
      ),
    ]
    const catalogModule = (await import('../../../runtime/catalog/data.generated.js')) as J
    const actual = arr(Reflect.get(catalogModule, 'PLAN_CATALOG'), 'PLAN_CATALOG').flatMap(
      (family) => {
        const row = obj(family, 'family')
        return arr(row.ops, 'ops').map((op): [string, string] => [
          String(row.f),
          String(row.prefix) + String(op),
        ])
      },
    )
    const historicalKeys = historical.map(key)
    const actualKeys = actual.map(key)
    eq(new Set(historicalKeys).size, historicalKeys.length, 'historical pairs must be unique')
    eq(new Set(actualKeys).size, actualKeys.length, 'PLAN_CATALOG pairs must be unique')
    const actualSet = new Set(actualKeys)
    const historicalSet = new Set(historicalKeys)
    eq(
      historical.filter((pair) => !actualSet.has(key(pair))),
      [],
      'PLAN_CATALOG must not remove historical plan operators',
    )
    const additions: CatalogAddition[] = actual
      .filter((pair) => !historicalSet.has(key(pair)))
      .map(([family, op]) => ({ family, op }))
    const expected: CatalogAddition[] = [{ family: 'vision', op: 'vision_infer' }]
    eq(fixture.baseline.catalogAdditions, expected, 'frozen Vision addition')
    const assetOps = ['save', 'list', 'get', 'import', 'selftest', 'help'].map((name) => ({
      family: 'asset',
      op: 'asset_' + name,
    }))
    eq(additions, [...expected, ...assetOps], 'exact cumulative catalog additions')
    eq(fixture.assetBaseline.catalogAdditions, additions, 'fixture.assetBaseline.catalogAdditions')
  })
})
