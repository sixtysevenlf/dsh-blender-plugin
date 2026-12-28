import { createHash, createPublicKey, verify } from 'node:crypto'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { describe, expect, it } from 'vitest'
import { pkgPath } from '../../helpers/pkg'

type Row = Record<string, unknown>
function row(v: unknown): asserts v is Row {
  assert(v && typeof v === 'object' && !Array.isArray(v), 'object expected')
}
function strings(v: unknown): asserts v is string[] {
  assert(
    Array.isArray(v) &&
      v.length &&
      v.every((x) => typeof x === 'string' && x.length) &&
      new Set(v).size === v.length,
    'non-empty unique list',
  )
}
function text(v: unknown): asserts v is string {
  assert(typeof v === 'string' && v.trim().length, 'missing string')
}
function complete(obj: unknown, keys: string[]): asserts obj is Row {
  row(obj)
  for (const key of keys) assert(Object.hasOwn(obj, key), 'missing ' + key)
}
const digest = (b: string | Buffer) => createHash('sha256').update(b).digest('hex')
const source = () => fs.readFileSync(pkgPath('contracts', 'source', 'modeling.json'), 'utf8')
const vectors = () =>
  fs.readFileSync(pkgPath('tests', 'fixtures', 'modeling', 'human-decision-contract.json'), 'utf8')
const doc = () => fs.readFileSync(pkgPath('docs', 'modeling', 'interface-freeze-v1.md'), 'utf8')
const errors = JSON.parse(
  fs.readFileSync(pkgPath('contracts', 'source', 'errors.json'), 'utf8'),
) as { codes: { code: string }[] }
const catalog = JSON.parse(
  fs.readFileSync(pkgPath('contracts', 'source', 'catalog.json'), 'utf8'),
) as { families: { prefix: string; opOrder: string[] }[] }
const published = new Set(catalog.families.flatMap((f) => f.opOrder.map((k) => f.prefix + k)))

// Independent v1 release expectations. A new digest alone cannot approve a changed signature.
const signatures: Record<string, string> = {
  task_read: 'task_id:id',
  task_create: 'requirements:task_requirements parent_id?:id mandatory?:bool',
  task_assign: 'task_id:id acceptance_version:revision assignee:id',
  task_progress: 'task_id:id acceptance_version:revision state:progress note:text',
  task_evidence: 'task_id:id acceptance_version:revision evidence:evidence',
  task_complete: 'task_id:id acceptance_version:revision evidence_ids:evidence_ids',
  task_reopen: 'task_id:id acceptance_version:revision reason:text',
  task_revise:
    'task_id:id acceptance_version:revision requirements:task_requirements reason:text source:text',
  observe: 'targets:targets view:view',
  modifier_list: 'target:resource',
  bevel_add:
    'target:resource width_mm:length_mm segments:segments angle_deg:angle_deg persistence:persistence',
  bevel_set:
    'target:resource modifier:resource width_mm?:length_mm segments?:segments angle_deg?:angle_deg',
  modifier_move: 'target:resource modifier:resource index:index',
  modifier_enable: 'target:resource modifier:resource enabled:bool',
  modifier_remove: 'target:resource modifier:resource',
  modifier_bake: 'target:resource modifier:resource persistence:persistence',
  boolean_add:
    'target:resource cutter:resource operation:boolean_operation persistence:persistence consume_cutter?:bool',
}

const graphSignatures: Record<string, string> = {
  gn_catalog: 'query?:text',
  gn_inspect: 'target:resource node?:text',
  gn_sample: 'target:resource tree:resource',
  gn_create: 'target:resource name?:text',
  gn_add: 'target:resource node_type:text shared?:bool',
  gn_property: 'target:resource node:text property:text choice:text shared?:bool',
  gn_default: 'target:resource node:text socket:text value:gn_number shared?:bool',
  gn_connect: 'target:resource source:text destination:text shared?:bool',
  gn_expose:
    'target:resource name:text socket_type:gn_socket direction:gn_direction default_value?:gn_number minimum?:gn_number maximum?:gn_number shared?:bool',
  gn_attach: 'target:resource tree:resource',
  gn_value: 'target:resource tree:resource identifier:text value:gn_number',
}

const evaluateSignatures: Record<string, string> = {
  evaluate: 'target:resource task_id:id acceptance_version:revision',
}

const primitiveSignatures: Record<string, string> = {
  box_create:
    'length_mm:length_mm width_mm:length_mm height_mm:length_mm x_mm?:gn_number y_mm?:gn_number z_mm?:gn_number name?:text persistence:persistence',
}

const boxCreateErrors = [
  'invalid_params',
  'caller_identity_required',
  'scope_forbidden',
  'session_required',
  'session_not_ready',
  'unsupported',
  'scope_conflict',
  'modeling_recovery_required',
  'modeling_resource_missing',
  'modeling_revision_conflict',
]

const resources = `contact-and-support hard-surface-and-shading hard-surface-judgement
hard-surface-live-iteration independent-review mixed-assembly modeling-task-hygiene
organic-soft-procedural procedural-geometry-nodes procedural-gn-iteration projection-and-scale
reference-reconstruction registration surface-sections task-init-and-review topology-intent-and-exceptions`.split(
  /\s+/,
)
const inheritedErrors =
  'invalid_params caller_identity_required scope_forbidden scope_conflict session_required session_not_ready unsupported'.split(
    ' ',
  )
const owners = {
  H: 'task_missing task_stale task_blocked evidence_missing decision_unavailable',
  P: 'resource_missing revision_conflict coverage_incomplete invalid_order recovery_required decision_invalid',
}
const extraDomainCodes = ['input_is_linked', 'out_of_range'] as const
function inspectActionErrors(key: string, actual: string[]) {
  const expected = inheritedErrors.slice(0, 3)
  if (key.startsWith('task_')) {
    expected.push('modeling_task_missing')
    if (key !== 'task_read') expected.push('modeling_task_stale')
    if (['task_evidence', 'task_complete'].includes(key)) expected.push('modeling_evidence_missing')
    if (key === 'task_complete')
      expected.push('modeling_task_blocked', 'modeling_decision_unavailable')
  } else if (key.startsWith('gn_')) {
    expected.push(
      ...inheritedErrors.slice(4),
      'modeling_resource_missing',
      'modeling_revision_conflict',
    )
    if (['gn_catalog', 'gn_inspect', 'gn_sample'].includes(key)) {
      if (key === 'gn_sample') expected.push('modeling_coverage_incomplete')
    } else {
      expected.push('scope_conflict', 'modeling_recovery_required')
      if (key === 'gn_default') expected.push('input_is_linked', 'out_of_range')
      if (['gn_expose', 'gn_value'].includes(key)) expected.push('out_of_range')
    }
  } else if (key === 'evaluate') {
    expected.push(
      ...inheritedErrors.slice(4),
      'modeling_resource_missing',
      'modeling_revision_conflict',
      'modeling_coverage_incomplete',
    )
  } else {
    expected.push(
      ...inheritedErrors.slice(4),
      'modeling_resource_missing',
      'modeling_revision_conflict',
    )
    if (key === 'observe') expected.push('modeling_coverage_incomplete')
    if (!['observe', 'modifier_list'].includes(key))
      expected.push('scope_conflict', 'modeling_recovery_required')
    if (['modifier_move', 'modifier_bake', 'boolean_add'].includes(key))
      expected.push('modeling_invalid_order')
  }
  assert.deepEqual([...actual].sort(), expected.sort(), 'error mapping: ' + key)
}

function inspectTaskTypes(types: Row) {
  assert.equal(types.budgets, 'array of budget, may be empty; no inferred hard caps')
  assert.equal(types.targets, 'nonempty ordered list of distinct resource references')
  assert.deepEqual(types.resource, {
    id: 'uuid',
    kind: ['object', 'mesh', 'material', 'modifier', 'node_tree', 'scene_setting'],
    revision: 'revision',
    generation: 'index',
  })
  assert.deepEqual(types.budget, {
    kind: ['hard', 'planned'],
    metric: 'text',
    unit: 'text',
    scope: 'text',
    limit: 'nonnegative finite number',
    source: 'text',
  })
  assert.deepEqual(types.task_requirements, {
    goal: 'text',
    constraints: 'text',
    delivery: 'text',
    acceptance: 'text',
    parameters: 'text',
    budgets: 'budgets',
  })
  assert.deepEqual(types.evidence, {
    id: 'id',
    kind: ['observation', 'artifact', 'receipt', 'image'],
    reference: 'id',
    content_sha256: 'lowercase hex SHA-256',
    revision_vector: 'nonempty resource references',
    rule_version: 'id',
    coverage: ['complete', 'partial', 'unavailable'],
  })
  assert.equal(types.evidence_ids, 'nonempty set of evidence identifiers')
  assert.deepEqual(types.progress, ['in_progress', 'blocked', 'needs_recovery'])
  assert.deepEqual(types.boolean_operation, ['difference', 'union', 'intersect'])
  assert.equal(types.gn_number, 'finite number')
  assert.deepEqual(types.gn_socket, ['NodeSocketInt', 'NodeSocketFloat', 'NodeSocketGeometry'])
  assert.deepEqual(types.gn_direction, ['INPUT', 'OUTPUT'])
}

function action(a: unknown, ids: Set<string>, codes: Set<string>, types: Row) {
  complete(a, ['op', 'owner', 'tier', 'effect', 'roles', 'parameters', 'errors', 'summary'])
  text(a.op)
  text(a.summary)
  const expectedKeys = ['effect', 'errors', 'op', 'owner', 'parameters', 'roles', 'summary', 'tier']
  if (a.op === 'modeling_bevel_set') expectedKeys.push('requireOneOf')
  if (a.op === 'modeling_boolean_add') expectedKeys.push('requiresWhenConsuming')
  assert.deepEqual(Object.keys(a).sort(), expectedKeys.sort(), 'action keys: ' + a.op)
  strings(a.roles)
  strings(a.errors)
  row(a.parameters)
  assert(
    /^modeling_[a-z]+(?:_[a-z]+)*$/.test(a.op) && !published.has(a.op),
    'invalid name or collision',
  )
  assert(!ids.has(a.op), 'duplicate action')
  ids.add(a.op)
  const host = a.op.startsWith('modeling_task_')
  assert.equal(a.owner, host ? 'H' : 'P')
  assert.equal(a.tier, host ? 'host-local' : 'blender-session')
  assert(
    ['read', 'write'].includes(String(a.effect)) &&
      a.roles.every((x) => ['main', 'sub'].includes(x)),
  )
  assert(Object.keys(a.parameters).length > 0, 'missing parameters')
  for (const [key, p] of Object.entries(a.parameters)) {
    assert(
      /^[a-z][a-z0-9_]*$/.test(key) &&
        !['actor', 'role', 'user_accepted', 'decision_grant', 'public_key', 'agent_id'].includes(
          key,
        ),
      'protected parameter',
    )
    complete(p, ['type', 'required'])
    text(p.type)
    assert(Object.hasOwn(types, p.type), 'unknown type')
    assert.equal(typeof p.required, 'boolean')
  }
  const mainOnly = [
    'task_create',
    'task_assign',
    'task_complete',
    'task_reopen',
    'task_revise',
  ].map((name) => 'modeling_' + name)
  assert.deepEqual(a.roles, mainOnly.includes(a.op) ? ['main'] : ['main', 'sub'])
  const key = a.op.slice('modeling_'.length)
  const expectedSignature = Object.hasOwn(signatures, key)
    ? signatures[key]
    : Object.hasOwn(graphSignatures, key)
      ? graphSignatures[key]
      : Object.hasOwn(evaluateSignatures, key)
        ? evaluateSignatures[key]
        : Object.hasOwn(primitiveSignatures, key)
          ? primitiveSignatures[key]
          : undefined
  assert(expectedSignature !== undefined, 'unexpected action ' + key)
  assert.equal(
    a.effect,
    [
      'task_read',
      'observe',
      'modifier_list',
      'gn_catalog',
      'gn_inspect',
      'gn_sample',
      'evaluate',
    ].includes(key)
      ? 'read'
      : 'write',
  )
  const actual = Object.entries(a.parameters).map(([name, p]) => {
    row(p)
    return `${name}${p.required ? '' : '?'}:${p.type}`
  })
  if (key === 'evaluate' || key === 'box_create')
    assert.deepEqual(actual, expectedSignature.split(' '), 'ordered signature: ' + key)
  assert.deepEqual(actual.sort(), expectedSignature.split(' ').sort(), 'signature mismatch: ' + key)
  if (host && a.op !== 'modeling_task_create') {
    const task = a.parameters.task_id
    complete(task, ['type', 'required'])
    assert.equal(task.required, true)
    assert.equal(task.type, 'id')
  }
  if (a.op === 'modeling_bevel_set')
    assert.deepEqual(a.requireOneOf, ['width_mm', 'segments', 'angle_deg'])
  if (a.op === 'modeling_modifier_bake') {
    const p = a.parameters.persistence
    complete(p, ['const'])
    assert.equal(p.const, 'bake')
  }
  if (a.op === 'modeling_boolean_add') {
    const p = a.parameters.consume_cutter
    complete(p, ['default'])
    assert.equal(p.default, false)
    assert.deepEqual(a.requiresWhenConsuming, {
      persistence: 'bake',
      requiresScope: true,
      requiresCheckpoint: true,
    })
  }
  if (a.op === 'modeling_box_create') {
    for (const name of ['x_mm', 'y_mm', 'z_mm']) {
      const coord: unknown = a.parameters[name]
      complete(coord, ['default'])
      assert.equal(coord.default, 0, name + ' default')
    }
    const persistence = a.parameters.persistence
    complete(persistence, ['const'])
    assert.equal(persistence.const, 'bake')
    assert.deepEqual(a.errors, boxCreateErrors, 'box_create errors match bevel_add order')
  }
  for (const code of a.errors) assert(codes.has(code), 'unknown error ' + code)
  inspectActionErrors(key, a.errors)
}
function inspectReceipt(r: unknown) {
  complete(r, [
    'version',
    'owner',
    'required',
    'targets',
    'affected',
    'persistence',
    'observations',
    'artifacts',
    'failure',
    'scene_changed',
    'recovery',
    'constraints',
  ])
  assert.equal(r.version, 1)
  assert.equal(r.owner, 'I')
  strings(r.constraints)
  for (const k of ['targets', 'affected', 'persistence', 'artifacts']) text(r[k])
  assert.deepEqual(r.required, [
    'version',
    'ok',
    'op',
    'targets',
    'affected',
    'persistence',
    'observations',
    'artifacts',
    'failure',
  ])
  assert.deepEqual(r.observations, ['target', 'view', 'revisions', 'digest', 'coverage', 'data'])
  assert.deepEqual(r.failure, ['code', 'scene_changed', 'recovery'])
  assert.deepEqual(r.scene_changed, [false, true, 'unknown'])
  assert.deepEqual(r.recovery, ['rejected_before_write', 'compensated', 'needs_recovery'])
}
function inspectDecision(d: unknown) {
  complete(d, [
    'version',
    'owner',
    'alg',
    'issuer',
    'audience',
    'type',
    'binding',
    'request',
    'claims',
    'reference',
    'canonical',
    'encoding',
    'publicMaterial',
    'transport',
    'expectedDecision',
    'constraints',
  ])
  assert.equal(d.version, 1)
  assert.equal(d.owner, 'H')
  assert.equal(d.alg, 'RS256')
  assert.equal(d.type, 'DecisionGrant')
  assert.equal(d.issuer, 'dsh.modeling.host')
  assert.equal(d.audience, 'dsh.modeling.evaluation')
  for (const k of ['encoding', 'canonical', 'transport', 'publicMaterial', 'expectedDecision'])
    text(d[k])
  strings(d.constraints)
  const binding = [
    'user_id',
    'session_id',
    'task_id',
    'finding_id',
    'geometry_sha256',
    'rule_version',
    'scope',
  ]
  assert.deepEqual(d.binding, binding)
  assert.deepEqual(d.claims, [
    'v',
    'iss',
    'aud',
    'decision_id',
    'request_sha256',
    ...binding,
    'iat',
    'exp',
  ])
  assert.deepEqual(d.request, ['v', 'op', 'decision_id', ...binding, 'input_sha256'])
  assert.deepEqual(d.reference, ['decision_id', 'origin_event', ...binding, 'expires_at'])
}
function validate(data: unknown) {
  complete(data, [
    'version',
    'owner',
    'status',
    'tool',
    'prefix',
    'guidance',
    'types',
    'actions',
    'errors',
    'receipt',
    'decision',
  ])
  assert.equal(data.version, 1)
  assert.equal(data.owner, 'I')
  assert.equal(data.status, 'declaration-only')
  assert.equal(data.tool, 'blender_op')
  assert.equal(data.prefix, 'modeling_')
  complete(data.guidance, ['owner', 'preset', 'skill', 'resources', 'entry', 'kinds'])
  assert.equal(data.guidance.owner, 'H')
  assert.equal(data.guidance.entry, 'skills/blender-modeling/SKILL.md')
  assert.deepEqual(data.guidance.kinds, ['foundation', 'method', 'recipe'])
  assert.equal(data.guidance.preset, 'blender-modeling')
  assert.equal(data.guidance.skill, 'blender-modeling')
  strings(data.guidance.resources)
  assert.deepEqual([...data.guidance.resources].sort(), [...resources].sort())
  row(data.types)
  inspectTaskTypes(data.types)
  assert.deepEqual(data.types.view, ['base', 'evaluated'])
  assert.deepEqual(data.types.persistence, ['keep_live', 'bake'])
  complete(data.errors, ['existing', 'domain'])
  strings(data.errors.existing)
  row(data.errors.domain)
  assert.deepEqual([...data.errors.existing].sort(), [...inheritedErrors].sort())
  const entries = Object.entries(owners).flatMap(([owner, list]) =>
    list.split(' ').map((name) => ['modeling_' + name, owner]),
  )
  for (const code of extraDomainCodes) entries.push([code, 'P'])
  const assigned = Object.fromEntries(entries)
  assert.deepEqual(Object.keys(data.errors.domain).sort(), Object.keys(assigned).sort())
  const inherited = new Set(errors.codes.map((x) => x.code))
  for (const id of data.errors.existing) assert(inherited.has(id), 'unregistered base error')
  for (const [key, err] of Object.entries(data.errors.domain)) {
    assert(
      (key.startsWith('modeling_')
        ? /^modeling_[a-z_]+$/.test(key)
        : (extraDomainCodes as readonly string[]).includes(key)) && !inherited.has(key),
    )
    complete(err, ['owner', 'description', 'retryable'])
    text(err.description)
    assert(['H', 'P', 'I'].includes(String(err.owner)))
    assert.equal(typeof err.retryable, 'boolean')
    assert.equal(err.owner, assigned[key])
    assert.equal(err.retryable, ['modeling_task_stale', 'modeling_revision_conflict'].includes(key))
  }
  const unprefixed = Object.keys(data.errors.domain)
    .filter((code) => !code.startsWith('modeling_'))
    .sort()
  assert.deepEqual(unprefixed, [...extraDomainCodes].sort())
  for (const code of unprefixed) {
    const domainEntry: Row = data.errors.domain[code] as Row
    assert.equal(domainEntry.owner, 'P', code)
    assert.equal(domainEntry.retryable, false, code)
  }
  const codes = new Set([...Object.keys(data.errors.domain), ...data.errors.existing])
  const ids = new Set<string>()
  assert(Array.isArray(data.actions) && data.actions.length > 0)
  const expectedOrder = [
    ...Object.keys(signatures),
    ...Object.keys(graphSignatures),
    ...Object.keys(evaluateSignatures),
    ...Object.keys(primitiveSignatures),
  ].map((name) => 'modeling_' + name)
  assert.deepEqual(
    data.actions.map((item: Row) => item.op),
    expectedOrder,
    'action order',
  )
  for (const item of data.actions) action(item, ids, codes, data.types)
  assert.deepEqual([...ids].sort(), [...expectedOrder].sort())
  inspectReceipt(data.receipt)
  inspectDecision(data.decision)
  return ids
}

// Only a public test-vector oracle. No application signing, key lookup, or runtime acceptance.
function checkVectors() {
  const v = JSON.parse(vectors())
  const d = JSON.parse(source()).decision
  const key = createPublicKey({ key: v.publicJwk, format: 'jwk' })
  expect(key.asymmetricKeyType).toBe('rsa')
  expect(key.asymmetricKeyDetails?.modulusLength).toBeGreaterThanOrEqual(2048)
  expect(Object.keys(v.publicJwk).sort()).toEqual(['e', 'kty', 'n'])
  expect(v.publicJwk.kty).toBe('RSA')
  const enc = (part: Record<string, string | number>) =>
    Buffer.from(JSON.stringify(part, Object.keys(part).sort()), 'utf8').toString('base64url')
  const request = JSON.stringify(v.request, Object.keys(v.request).sort())
  expect(Object.keys(v.request).sort()).toEqual([...d.request].sort())
  expect(v.request.decision_id).toEqual(expect.any(String))
  expect(v.request.decision_id).toBe(v.expected.decision_id)
  for (const name of d.binding) expect(v.request[name]).toBe(v.expected[name])
  expect(digest(request)).toBe(v.expected.request_sha256)
  expect(v.expected.iss).toBe(d.issuer)
  expect(v.expected.aud).toBe(d.audience)
  expect(Object.keys(v.expected).sort()).toEqual([...d.claims].sort())
  expect(Object.keys(v.reference).sort()).toEqual([...d.reference].sort())
  expect(v.reference.decision_id).toBe(v.request.decision_id)
  expect(v.reference.expires_at).toBeGreaterThanOrEqual(v.expected.exp)
  for (const field of d.binding) expect(v.reference[field]).toBe(v.request[field])
  const cases = new Set<string>()
  for (const sample of v.samples) {
    expect(cases.has(sample.id)).toBe(false)
    cases.add(sample.id)
    const [head, payload, signature] = sample.token.split('.')
    const h = JSON.parse(Buffer.from(head, 'base64url').toString())
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString())
    expect(sample.token).toBe(`${enc(h)}.${enc(p)}.${signature}`)
    const signed = verify(
      'RSA-SHA256',
      Buffer.from(`${head}.${payload}`),
      key,
      Buffer.from(signature, 'base64url'),
    )
    expect(signed, sample.id).toBe(sample.signatureValid)
    expect(signed).toBe(sample.id !== 'bad-signature')
    if (sample.id === 'wrong-decision_id') expect(p.decision_id).not.toBe(v.request.decision_id)
    expect(h).toEqual(sample.header)
    expect(p).toEqual({ ...v.expected, ...sample.overrides })
    expect(sample.accept, sample.id).toBe(sample.id === 'valid')
    if (sample.id === 'valid') {
      expect(signed).toBe(true)
      expect(h).toEqual({ alg: d.alg, kid: v.kid, typ: d.type })
      expect(p.iat).toBeLessThanOrEqual(v.now)
      expect(p.exp).toBeGreaterThan(v.now)
    } else if (sample.id === 'bad-signature') expect(signed).toBe(false)
    else if (sample.id === 'expired') expect(p.exp).toBeLessThanOrEqual(v.now)
    else if (sample.id === 'not-yet-valid') expect(p.iat).toBeGreaterThan(v.now)
    else if (sample.id === 'wrong-key') expect(h.kid).not.toBe(v.kid)
    else if (sample.id === 'wrong-alg') expect(h.alg).not.toBe(d.alg)
    else {
      const field = sample.id.slice('wrong-'.length)
      expect(d.claims).toContain(field)
      expect(p[field]).not.toBe(v.expected[field])
    }
  }
  for (const name of [
    'valid',
    'wrong-alg',
    'wrong-key',
    'bad-signature',
    'expired',
    'not-yet-valid',
    'wrong-aud',
    'wrong-iss',
    'wrong-request_sha256',
    'wrong-decision_id',
    'wrong-v',
    ...d.binding.map((k: string) => 'wrong-' + k),
  ])
    expect(cases.has(name), name).toBe(true)
}

function inspectErrorDocs(domain: Row, md: string) {
  const lines = md
    .split('\n')
    .filter((line) => /^\| `[a-z][a-z0-9_]*` \|/.test(line) && !/\| (read|write) \|/.test(line))
  const expected = Object.entries(domain).map(([code, e]) => {
    row(e)
    const retry = e.retryable ? '可重读后再决定' : '不可自动重试'
    return `| \`${code}\` | ${e.owner} | ${e.description} | ${retry} |`
  })
  assert.deepEqual(lines.sort(), expected.sort())
}

describe('modeling v1 declaration freeze', () => {
  it('validates the authoritative input and the independent documentation digest', () => {
    const data = JSON.parse(source()),
      ids = validate(data),
      md = doc()
    expect(md).toContain(digest(source()))
    expect(md).toContain(digest(vectors()))
    expect(md).toContain('0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe')
    expect(md).toContain('## 2026-12-26 · 两侧独立复核')
    expect(md).toContain('17 个动作共 54 个参数，Host 8 个动作、Python 9 个动作。')
    for (const a of data.actions) {
      const parameters = Object.entries(a.parameters)
        .map(([k, p]) => {
          const x = p as { type: string; required: boolean }
          return `${k}${x.required ? '' : '?'}:${x.type}`
        })
        .join(', ')
      expect(md).toContain(
        `| \`${a.op}\` | ${a.owner} | ${a.effect} | \`${parameters}\` | ${a.summary} |`,
      )
    }
    inspectErrorDocs(data.errors.domain, md)
    for (const code of data.errors.existing) expect(md).toContain('`' + code + '`')
    for (const id of data.guidance.resources) expect(md).toContain('`' + id + '`')
    expect(ids.size).toBe(data.actions.length)
  })
  it('rejects incomplete, ambiguous, unowned and undeclared contracts', () => {
    const data = JSON.parse(source())
    const mutate = (change: (x: typeof data) => void) => {
      const copy = structuredClone(data)
      change(copy)
      expect(() => validate(copy)).toThrow()
    }
    mutate((x) => delete x.receipt)
    mutate((x) => delete x.actions[0].parameters)
    mutate((x) => x.actions.push(x.actions[0]))
    mutate((x) => x.actions[0].errors.push('invented_error'))
    mutate((x) => (x.actions[0].owner = 'other'))
    mutate((x) => (x.version = 9))
    mutate((x) => (x.actions[0].parameters.actor = { type: 'string', required: false }))
    mutate((x) => (x.actions[0].parameters.task_id.type = 'not_a_type'))
    mutate((x) => x.decision.binding.pop())
    mutate((x) => delete x.decision.version)
    mutate((x) => delete x.decision.reference)
    mutate((x) => delete x.decision.encoding)
    mutate((x) => (x.decision.request = []))
    mutate(
      (x) => (x.decision.request = x.decision.request.filter((k: string) => k !== 'decision_id')),
    )
    mutate((x) => (x.decision.claims = x.decision.claims.filter((k: string) => k !== 'iss')))
    mutate((x) => delete x.receipt.observations)
    mutate((x) => (x.receipt.scene_changed = [false, true]))
    mutate((x) => (x.actions[0].parameters.task_id.required = false))
    mutate((x) => x.actions.find((a: Row) => a.op === 'modeling_task_complete').roles.push('sub'))
  })
  it('protects all v1 parameter names, types and mandatory flags independently of the digest', () => {
    const data = JSON.parse(source())
    for (const definition of data.actions) {
      for (const key of Object.keys(definition.parameters)) {
        for (const change of ['missing', 'required', 'type']) {
          const copy = structuredClone(data)
          const params = copy.actions.find((a: Row) => a.op === definition.op).parameters
          if (change === 'missing') delete params[key]
          if (change === 'required') params[key].required = !params[key].required
          if (change === 'type') params[key].type = params[key].type === 'text' ? 'id' : 'text'
          expect(() => validate(copy), `${definition.op}.${key}: ${change}`).toThrow()
        }
      }
    }
  })
  it.each(['evidence', 'task_requirements', 'resource', 'budget'])(
    'checks every field of the %s structure',
    (name) => {
      const data = JSON.parse(source())
      for (const key of Object.keys(data.types[name])) {
        const copy = structuredClone(data)
        delete copy.types[name][key]
        expect(() => validate(copy), `${name}.${key}`).toThrow()
        copy.types[name][key] = 'invalid-type'
        expect(() => validate(copy), `${name}.${key}`).toThrow()
      }
    },
  )
  it.each([
    'modeling_task_read',
    'modeling_task_progress',
    'modeling_task_evidence',
    'modeling_observe',
  ])('preserves the declared sub role for %s', (op) => {
    const copy = JSON.parse(source())
    copy.actions.find((a: Row) => a.op === op).roles = ['main']
    expect(() => validate(copy)).toThrow()
  })
  it('rejects changes to operation effects, unknown actions and additional parameters', () => {
    for (const change of ['effect', 'newAction', 'extraParam']) {
      const copy = JSON.parse(source())
      const target = copy.actions.find((a: Row) => a.op === 'modeling_task_complete')
      if (change === 'effect') target.effect = 'read'
      if (change === 'newAction') copy.actions.push({ ...target, op: 'modeling_task_other' })
      if (change === 'extraParam') target.parameters.approval = { type: 'bool', required: false }
      expect(() => validate(copy), change).toThrow()
    }
  })
  it.each([
    'budgets',
    'owner',
    'resource',
    'entry',
    'kind',
    'error',
    'assignment',
    'retry',
    'action',
  ])('rejects drift in the v1 %s declaration even with a refreshed digest', (field) => {
    const x = JSON.parse(source())
    if (field === 'budgets') delete x.types.budgets
    if (field === 'owner') delete x.guidance.owner
    if (field === 'resource') x.guidance.resources.pop()
    if (field === 'entry') x.guidance.entry = 'other/SKILL.md'
    if (field === 'kind') x.guidance.kinds.pop()
    if (field === 'error') delete x.errors.domain.modeling_decision_invalid
    if (field === 'assignment') x.errors.domain.modeling_decision_invalid.owner = 'H'
    if (field === 'retry') x.errors.domain.modeling_task_stale.retryable = false
    if (field === 'action') x.actions[0].errors.pop()
    expect(() => validate(x)).toThrow()
  })
  it('rejects a drift in documented error ownership', () => {
    const changed = doc().replace(
      '`modeling_decision_invalid` | P',
      '`modeling_decision_invalid` | H',
    )
    expect(changed).not.toBe(doc())
    expect(() => inspectErrorDocs(JSON.parse(source()).errors.domain, changed)).toThrow()
  })
  it('checks public interoperability vectors without a signing key', checkVectors)
  it('requires the additive graph action union with exact signatures, types, order and owned errors', () => {
    const data = JSON.parse(source())
    const actions: Row[] = data.actions
    const initialCount = Object.keys(signatures).length
    assert.equal(initialCount, 17)
    assert.deepEqual(
      actions.slice(0, initialCount).map((a) => a.op),
      Object.keys(signatures).map((k) => 'modeling_' + k),
    )
    const graph = actions.slice(initialCount, initialCount + Object.keys(graphSignatures).length)
    assert.deepEqual(
      graph.map((a) => a.op),
      Object.keys(graphSignatures).map((k) => 'modeling_' + k),
      'graph action union and order',
    )
    assert.equal(actions.length, 30)
    assert.deepEqual(
      actions.slice(28, 29).map((a) => a.op),
      Object.keys(evaluateSignatures).map((k) => 'modeling_' + k),
    )
    assert.deepEqual(
      actions.slice(29).map((a) => a.op),
      Object.keys(primitiveSignatures).map((k) => 'modeling_' + k),
    )
    const baseRead = (actions.find((a) => a.op === 'modeling_modifier_list') as Row)
      .errors as string[]
    const baseWrite = (actions.find((a) => a.op === 'modeling_bevel_add') as Row).errors as string[]
    const expectedErrors: Record<string, string[]> = {
      gn_catalog: baseRead,
      gn_inspect: baseRead,
      gn_sample: [...baseRead, 'modeling_coverage_incomplete'],
      gn_create: baseWrite,
      gn_add: baseWrite,
      gn_property: baseWrite,
      gn_default: [...baseWrite, 'input_is_linked', 'out_of_range'],
      gn_connect: baseWrite,
      gn_expose: [...baseWrite, 'out_of_range'],
      gn_attach: baseWrite,
      gn_value: [...baseWrite, 'out_of_range'],
    }
    const readKeys = ['gn_catalog', 'gn_inspect', 'gn_sample']
    for (const a of graph) {
      const key = String(a.op).slice('modeling_'.length)
      assert.equal(a.owner, 'P', key)
      assert.equal(a.tier, 'blender-session', key)
      assert.deepEqual(a.roles, ['main', 'sub'], key)
      assert.equal(a.effect, readKeys.includes(key) ? 'read' : 'write', key)
      assert.deepEqual(
        Object.keys(a).sort(),
        ['effect', 'errors', 'op', 'owner', 'parameters', 'roles', 'summary', 'tier'],
        'action keys: ' + key,
      )
      const actual = Object.entries(a.parameters as Row).map(([name, p]) => {
        row(p)
        return `${name}${p.required ? '' : '?'}:${p.type}`
      })
      assert.deepEqual(
        actual.sort(),
        graphSignatures[key].split(' ').sort(),
        'graph signature ' + key,
      )
      assert.deepEqual(
        [...(a.errors as string[])].sort(),
        [...expectedErrors[key]].sort(),
        'graph errors: ' + key,
      )
    }
    assert.equal(data.types.gn_number, 'finite number')
    assert.deepEqual(data.types.gn_socket, [
      'NodeSocketInt',
      'NodeSocketFloat',
      'NodeSocketGeometry',
    ])
    assert.deepEqual(data.types.gn_direction, ['INPUT', 'OUTPUT'])
    const expectedDomain = [
      'modeling_task_missing',
      'modeling_task_stale',
      'modeling_task_blocked',
      'modeling_evidence_missing',
      'modeling_resource_missing',
      'modeling_revision_conflict',
      'modeling_coverage_incomplete',
      'modeling_invalid_order',
      'modeling_recovery_required',
      'modeling_decision_unavailable',
      'modeling_decision_invalid',
      'input_is_linked',
      'out_of_range',
    ].sort()
    const domain = data.errors.domain as Record<string, Row>
    assert.deepEqual(Object.keys(domain).sort(), expectedDomain)
    assert.deepEqual(
      Object.keys(domain)
        .filter((code) => !code.startsWith('modeling_'))
        .sort(),
      ['input_is_linked', 'out_of_range'],
    )
    for (const code of ['input_is_linked', 'out_of_range']) {
      complete(domain[code], ['owner', 'description', 'retryable'])
      text(domain[code].description)
      assert.equal(domain[code].owner, 'P', code)
      assert.equal(domain[code].retryable, false, code)
    }
    assert.doesNotThrow(() => validate(data))
  })
  it('documents the expanded union and retains the original digest and historical review text', () => {
    const data = JSON.parse(source())
    const md = doc()
    expect(md).toContain('0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe')
    expect(md).toContain('62931862f703a315e8475a2cc5232712574ef0ceecec835a69e2b16760f0396d')
    expect(md).toContain('## 2026-12-26 · 两侧独立复核')
    expect(md).toContain('17 个动作共 54 个参数，Host 8 个动作、Python 9 个动作。')
    expect(md).toContain(digest(source()))
    for (const a of data.actions.slice(17)) {
      const parameters = Object.entries(a.parameters)
        .map(([k, p]) => {
          const x = p as { type: string; required: boolean }
          return `${k}${x.required ? '' : '?'}:${x.type}`
        })
        .join(', ')
      expect(md).toContain(`| \`${a.op}\` | ${a.owner} | ${a.effect} | \`${parameters}\` |`)
    }
    for (const code of ['input_is_linked', 'out_of_range']) expect(md).toContain('`' + code + '`')
  })
  it('rejects graph union drift even with a refreshed digest', () => {
    const data = JSON.parse(source())
    const mutate = (change: (x: typeof data) => void, label: string) => {
      const copy = structuredClone(data)
      change(copy)
      expect(() => validate(copy), label).toThrow()
    }
    const byOp = (x: typeof data, op: string) => x.actions.find((a: Row) => a.op === op)
    mutate((x) => x.actions.pop(), 'missing graph action')
    mutate((x) => {
      const i = x.actions.findIndex((a: Row) => a.op === 'modeling_gn_add')
      const j = x.actions.findIndex((a: Row) => a.op === 'modeling_gn_property')
      ;[x.actions[i], x.actions[j]] = [x.actions[j], x.actions[i]]
    }, 'graph order')
    mutate((x) => delete byOp(x, 'modeling_gn_default').parameters.shared, 'missing shared')
    mutate(
      (x) => (byOp(x, 'modeling_gn_expose').parameters.minimum.required = true),
      'minimum required',
    )
    mutate((x) => (byOp(x, 'modeling_gn_value').parameters.value.type = 'text'), 'value type')
    mutate((x) => (byOp(x, 'modeling_gn_catalog').effect = 'write'), 'catalog effect')
    mutate((x) => (byOp(x, 'modeling_gn_add').roles = ['main']), 'graph roles')
    mutate((x) => (byOp(x, 'modeling_gn_attach').owner = 'H'), 'graph owner')
    mutate((x) => (byOp(x, 'modeling_gn_attach').tier = 'host-local'), 'graph tier')
    mutate((x) => {
      const a = byOp(x, 'modeling_gn_default')
      a.errors = a.errors.filter((c: string) => c !== 'input_is_linked')
    }, 'missing input_is_linked')
    mutate(
      (x) => byOp(x, 'modeling_gn_expose').errors.push('input_is_linked'),
      'unexpected input_is_linked',
    )
    mutate(
      (x) => byOp(x, 'modeling_gn_catalog').errors.push('modeling_coverage_incomplete'),
      'read coverage',
    )
    mutate((x) => byOp(x, 'modeling_gn_sample').errors.pop(), 'sample coverage')
    mutate(
      (x) => byOp(x, 'modeling_gn_property').errors.push('modeling_invalid_order'),
      'graph order error',
    )
    mutate((x) => (x.types.gn_number = 'number'), 'gn_number')
    mutate((x) => x.types.gn_socket.pop(), 'gn_socket')
    mutate((x) => (x.types.gn_direction = ['INPUT']), 'gn_direction')
    mutate((x) => (x.errors.domain.input_is_linked.owner = 'H'), 'input_is_linked owner')
    mutate((x) => (x.errors.domain.out_of_range.retryable = true), 'out_of_range retryable')
    mutate((x) => delete x.errors.domain.out_of_range, 'missing out_of_range')
    mutate((x) => {
      x.errors.domain.extra_domain = { owner: 'P', retryable: false, description: 'x' }
    }, 'third non-prefix domain code')
  })

  it('appends the single read-only evaluation action after the graph union with ordered parameters and observe errors', () => {
    const data = JSON.parse(source())
    const actions: Row[] = data.actions
    const initial = Object.keys(signatures).map((k) => 'modeling_' + k)
    const graph = Object.keys(graphSignatures).map((k) => 'modeling_' + k)
    const evaluation = Object.keys(evaluateSignatures).map((k) => 'modeling_' + k)
    const primitive = Object.keys(primitiveSignatures).map((k) => 'modeling_' + k)
    assert.equal(initial.length, 17)
    assert.equal(graph.length, 11)
    assert.equal(evaluation.length, 1)
    assert.equal(primitive.length, 1)
    assert.equal(actions.length, 30)
    assert.deepEqual(
      actions.map((a) => a.op),
      [...initial, ...graph, ...evaluation, ...primitive],
      'evaluation and base primitive appended after the unchanged initial and graph slices',
    )
    const evaluate = actions[28]
    assert.deepEqual(Object.keys(evaluate).sort(), [
      'effect',
      'errors',
      'op',
      'owner',
      'parameters',
      'roles',
      'summary',
      'tier',
    ])
    assert.equal(evaluate.op, 'modeling_evaluate')
    assert.equal(evaluate.owner, 'P')
    assert.equal(evaluate.tier, 'blender-session')
    assert.equal(evaluate.effect, 'read')
    assert.deepEqual(evaluate.roles, ['main', 'sub'])
    assert.deepEqual(
      Object.entries(evaluate.parameters as Row).map(([name, p]) => {
        row(p)
        return `${name}${p.required ? '' : '?'}:${p.type}`
      }),
      ['target:resource', 'task_id:id', 'acceptance_version:revision'],
    )
    const observe = actions.find((a) => a.op === 'modeling_observe') as Row
    assert.deepEqual(
      [...(evaluate.errors as string[])].sort(),
      [...(observe.errors as string[])].sort(),
      'evaluation errors equal observe errors',
    )
    assert.doesNotThrow(() => validate(data))
    const md = doc()
    expect(md).toContain(
      '| `modeling_evaluate` | P | read | `target:resource, task_id:id, acceptance_version:revision` | 为指定任务与验收版本记录当前对象的几何观察及独立质量判定 |',
    )
    expect(md).toContain('0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe')
    expect(md).toContain('6822cebdbaa20648effed4920871b1c6f47455ed2f4c038b861f2cad00dcaa1b')
    expect(md).toContain('## 2026-12-28 · 增量图动作并集')
  })
  it('rejects evaluation action drift in ownership, ordered signature and error ownership', () => {
    const data = JSON.parse(source())
    const mutate = (change: (x: typeof data) => void, label: string) => {
      const copy = structuredClone(data)
      change(copy)
      expect(() => validate(copy), label).toThrow()
    }
    const evaluate = (x: typeof data) => x.actions[28]
    mutate((x) => x.actions.splice(28, 1), 'missing evaluate')
    mutate((x) => {
      const action = evaluate(x)
      x.actions[28] = x.actions[27]
      x.actions[27] = action
    }, 'evaluate not appended last')
    mutate((x) => {
      const params = evaluate(x).parameters as Record<string, Row>
      evaluate(x).parameters = {
        task_id: params.task_id,
        target: params.target,
        acceptance_version: params.acceptance_version,
      }
    }, 'evaluate parameter order')
    mutate((x) => (evaluate(x).owner = 'H'), 'evaluate owner')
    mutate((x) => (evaluate(x).tier = 'host-local'), 'evaluate tier')
    mutate((x) => (evaluate(x).effect = 'write'), 'evaluate effect')
    mutate((x) => (evaluate(x).roles = ['main']), 'evaluate roles')
    mutate((x) => delete (evaluate(x).parameters as Row).acceptance_version, 'missing acceptance')
    mutate(
      (x) => (((evaluate(x).parameters as Row).task_id as Row).required = false),
      'optional task',
    )
    mutate((x) => (((evaluate(x).parameters as Row).target as Row).type = 'text'), 'target type')
    mutate(
      (x) => ((evaluate(x).parameters as Row).conclusion = { type: 'text', required: false }),
      'conclusion parameter',
    )
    mutate(
      (x) =>
        (evaluate(x).errors = (evaluate(x).errors as string[]).filter(
          (code) => code !== 'modeling_coverage_incomplete',
        )),
      'missing coverage error',
    )
    mutate((x) => (evaluate(x).errors as string[]).push('scope_conflict'), 'extra write error')
    mutate((x) => (evaluate(x).errors as string[]).push('out_of_range'), 'extra graph error')
  })
  it('appends the single base-primitive creation action after evaluation with ordered parameters, defaults and bevel_add errors', () => {
    const data = JSON.parse(source())
    const actions: Row[] = data.actions
    const initial = Object.keys(signatures).map((k) => 'modeling_' + k)
    const graph = Object.keys(graphSignatures).map((k) => 'modeling_' + k)
    const evaluation = Object.keys(evaluateSignatures).map((k) => 'modeling_' + k)
    const primitive = Object.keys(primitiveSignatures).map((k) => 'modeling_' + k)
    assert.equal(actions.length, 30)
    assert.deepEqual(
      actions.map((a) => a.op),
      [...initial, ...graph, ...evaluation, ...primitive],
      'base primitive appended last after the unchanged earlier slices',
    )
    const box = actions[29]
    assert.deepEqual(Object.keys(box).sort(), [
      'effect',
      'errors',
      'op',
      'owner',
      'parameters',
      'roles',
      'summary',
      'tier',
    ])
    assert.equal(box.op, 'modeling_box_create')
    assert.equal(box.owner, 'P')
    assert.equal(box.tier, 'blender-session')
    assert.equal(box.effect, 'write')
    assert.deepEqual(box.roles, ['main', 'sub'])
    assert.deepEqual(
      Object.entries(box.parameters as Row).map(([name, p]) => {
        row(p)
        return `${name}${p.required ? '' : '?'}:${p.type}`
      }),
      [
        'length_mm:length_mm',
        'width_mm:length_mm',
        'height_mm:length_mm',
        'x_mm?:gn_number',
        'y_mm?:gn_number',
        'z_mm?:gn_number',
        'name?:text',
        'persistence:persistence',
      ],
    )
    const params = box.parameters as Record<string, Row>
    for (const name of ['x_mm', 'y_mm', 'z_mm']) assert.equal(params[name].default, 0, name)
    assert.equal(params.persistence.const, 'bake')
    const bevel = actions.find((a) => a.op === 'modeling_bevel_add') as Row
    assert.deepEqual(box.errors, bevel.errors, 'box_create errors match bevel_add order')
    assert.doesNotThrow(() => validate(data))
    const md = doc()
    expect(md).toContain(
      '| `modeling_box_create` | P | write | `length_mm:length_mm, width_mm:length_mm, height_mm:length_mm, x_mm?:gn_number, y_mm?:gn_number, z_mm?:gn_number, name?:text, persistence:persistence` | 按毫米尺寸与中心位置新建长方体，返回独立的对象和网格引用 |',
    )
    expect(md).toContain('dbf95f60598ca950cb54f0bf47ea677b65ade2db86e5549f3916ace029bae401')
    expect(md).toContain('## 2026-12-29 · 单一基体创建动作')
    expect(md).toContain('0ea8875bce2466ed7d86a26806fc0a85e778d9f72c4ee2618f1fce8e176683fe')
    expect(md).toContain('62931862f703a315e8475a2cc5232712574ef0ceecec835a69e2b16760f0396d')
    expect(md).toContain('6822cebdbaa20648effed4920871b1c6f47455ed2f4c038b861f2cad00dcaa1b')
    expect(md).toContain('43b1f1e60e008a9ddd985de875b30b7e9999caa96c7b5d45414464e7960bbe3f')
    expect(md).toContain('## 2026-12-28 · 增量图动作并集')
    expect(md).toContain('## 2026-12-29 · 单一只读评估动作')
  })
  it('rejects base-primitive action drift in order, ownership, signature, defaults, bake intent and errors', () => {
    const data = JSON.parse(source())
    const mutate = (change: (x: typeof data) => void, label: string) => {
      const copy = structuredClone(data)
      change(copy)
      expect(() => validate(copy), label).toThrow()
    }
    const box = (x: typeof data) => x.actions[29]
    mutate((x) => x.actions.pop(), 'missing box_create')
    mutate((x) => {
      const action = box(x)
      x.actions[29] = x.actions[28]
      x.actions[28] = action
    }, 'box_create not appended last')
    mutate((x) => {
      const params = box(x).parameters as Record<string, Row>
      box(x).parameters = {
        width_mm: params.width_mm,
        length_mm: params.length_mm,
        height_mm: params.height_mm,
        x_mm: params.x_mm,
        y_mm: params.y_mm,
        z_mm: params.z_mm,
        name: params.name,
        persistence: params.persistence,
      }
    }, 'box_create parameter order')
    mutate((x) => (box(x).owner = 'H'), 'box_create owner')
    mutate((x) => (box(x).tier = 'host-local'), 'box_create tier')
    mutate((x) => (box(x).effect = 'read'), 'box_create effect')
    mutate((x) => (box(x).roles = ['main']), 'box_create roles')
    mutate((x) => (box(x).roles = ['sub', 'main']), 'box_create roles order')
    mutate((x) => delete (box(x).parameters as Row).length_mm, 'missing length_mm')
    mutate(
      (x) => (((box(x).parameters as Row).width_mm as Row).required = false),
      'optional width_mm',
    )
    mutate((x) => (((box(x).parameters as Row).height_mm as Row).type = 'text'), 'height_mm type')
    mutate((x) => (((box(x).parameters as Row).x_mm as Row).required = true), 'required x_mm')
    mutate((x) => (((box(x).parameters as Row).x_mm as Row).default = 1), 'x_mm default')
    mutate((x) => (((box(x).parameters as Row).y_mm as Row).default = -1), 'y_mm default')
    mutate((x) => (((box(x).parameters as Row).z_mm as Row).default = '0'), 'z_mm default type')
    mutate((x) => (((box(x).parameters as Row).name as Row).required = true), 'required name')
    mutate((x) => (((box(x).parameters as Row).name as Row).type = 'id'), 'name type')
    mutate(
      (x) => (((box(x).parameters as Row).persistence as Row).const = 'keep_live'),
      'persistence const',
    )
    mutate(
      (x) => delete ((box(x).parameters as Row).persistence as Row).const,
      'missing persistence const',
    )
    mutate(
      (x) => (((box(x).parameters as Row).persistence as Row).required = false),
      'optional persistence',
    )
    mutate(
      (x) => ((box(x).parameters as Row).owner = { type: 'text', required: false }),
      'owner parameter',
    )
    mutate(
      (x) => ((box(x).parameters as Row).target = { type: 'resource', required: true }),
      'target parameter',
    )
    mutate(
      (x) => ((box(x).parameters as Row).scope = { type: 'text', required: false }),
      'scope parameter',
    )
    mutate(
      (x) => ((box(x).parameters as Row).caller = { type: 'text', required: false }),
      'caller parameter',
    )
    mutate(
      (x) =>
        (box(x).errors = (box(x).errors as string[]).filter((code) => code !== 'scope_conflict')),
      'missing scope_conflict',
    )
    mutate((x) => (box(x).errors as string[]).push('modeling_invalid_order'), 'extra invalid_order')
    mutate((x) => (box(x).errors as string[]).push('out_of_range'), 'extra graph error')
    mutate((x) => {
      const errors = [...(box(x).errors as string[])]
      ;[errors[6], errors[8]] = [errors[8], errors[6]]
      box(x).errors = errors
    }, 'box_create error order')
  })
})
