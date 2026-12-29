// @ts-check
/**
 * scripts/gen/modeling.mjs — load, validate and project contracts/source/modeling.json.
 *
 * The source is parsed once per render chain. Every projection (schemas, catalog,
 * op-policy, Python declarations, counts, provenance) derives from this model;
 * no action name, count or error table is duplicated here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { deriveSchemas, matchesSchema, resolveType } from './modeling-schema.mjs'
import { sourceSha256 } from './source-hash.mjs'

export const SOURCE = 'contracts/source/modeling.json'

const fail = (message) => {
  throw new Error('modeling: ' + message)
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const clone = (value) => JSON.parse(JSON.stringify(value))
const SAFE_NAME = /^[a-z][a-z0-9_]*$/
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const PROTECTED_PARAMS = new Set([
  'actor',
  'role',
  'user_accepted',
  'decision_grant',
  'public_key',
  'agent_id',
])
const ROLES = new Set(['main', 'sub'])
const EFFECTS = new Set(['read', 'write'])
const OWNER_TIERS = { H: 'host-local', P: 'blender-session', C: 'pure-compute' }
const HOST_PREFIX = 'modeling_task_'
const TOP_KEYS = [
  'version',
  'status',
  'owner',
  'tool',
  'prefix',
  'guidance',
  'types',
  'actions',
  'errors',
  'receipt',
  'decision',
]
const ACTION_KEYS = [
  'op',
  'owner',
  'tier',
  'effect',
  'roles',
  'summary',
  'parameters',
  'errors',
  'requireOneOf',
  'requiresWhenConsuming',
]
const PARAM_KEYS = ['type', 'required', 'const', 'default']

function objectAt(value, at) {
  if (!isObject(value)) fail(at + ' must be an object')
  return value
}
function arrayAt(value, at) {
  if (!Array.isArray(value)) fail(at + ' must be an array')
  return value
}
function stringAt(value, at) {
  if (typeof value !== 'string' || !value.trim()) fail(at + ' must be a non-empty string')
  return value
}
function closedKeys(value, allowed, at) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(at + ': unexpected field ' + key)
  }
}
function safeName(name, at) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name) || DANGEROUS_KEYS.has(name)) {
    fail(at + ' has an invalid name')
  }
  return name
}
function safeKey(key, at) {
  if (typeof key !== 'string' || !key || DANGEROUS_KEYS.has(key)) fail(at + ' has a forbidden key')
  return key
}

function validateEnvelope(source) {
  closedKeys(source, TOP_KEYS, 'source')
  for (const key of TOP_KEYS) if (!Object.hasOwn(source, key)) fail('source is missing ' + key)
  if (source.version !== 1) fail('version must be 1')
  if (source.status !== 'declaration-only') fail('status must be declaration-only')
  if (source.owner !== 'I') fail('owner must be I')
  if (source.tool !== 'blender_op') fail('tool must be blender_op')
  if (source.prefix !== 'modeling_') fail('prefix must be modeling_')
  const guidance = objectAt(source.guidance, 'guidance')
  closedKeys(guidance, ['owner', 'preset', 'skill', 'entry', 'resources', 'kinds'], 'guidance')
  for (const key of ['owner', 'preset', 'skill', 'entry'])
    stringAt(guidance[key], 'guidance.' + key)
  for (const key of ['resources', 'kinds']) {
    const list = arrayAt(guidance[key], 'guidance.' + key)
    if (!list.length) fail('guidance.' + key + ' must not be empty')
    const seen = new Set()
    for (const entry of list) {
      stringAt(entry, 'guidance.' + key + ' entry')
      if (seen.has(entry)) fail('guidance.' + key + ' has duplicate entry ' + entry)
      seen.add(entry)
    }
  }
  const receipt = objectAt(source.receipt, 'receipt')
  if (receipt.version !== 1) fail('receipt.version must be 1')
  const decision = objectAt(source.decision, 'decision')
  if (decision.version !== 1) fail('decision.version must be 1')
}

function validateErrors(errors, allowedCodes) {
  const data = objectAt(errors, 'errors')
  closedKeys(data, ['existing', 'domain'], 'errors')
  const existing = arrayAt(data.existing, 'errors.existing')
  if (!existing.length) fail('errors.existing must not be empty')
  const registered = new Set()
  for (const code of existing) {
    stringAt(code, 'errors.existing entry')
    safeKey(code, 'errors.existing')
    if (registered.has(code)) fail('duplicate error code ' + code)
    if (!allowedCodes.has(code)) fail('errors.existing uses unregistered base error ' + code)
    registered.add(code)
  }
  const domain = objectAt(data.domain, 'errors.domain')
  for (const [code, rawError] of Object.entries(domain)) {
    const graphFailure = code === 'input_is_linked' || code === 'out_of_range'
    if (!graphFailure && !/^modeling_[a-z_]+$/.test(code)) fail('invalid domain error code ' + code)
    if (registered.has(code)) fail('duplicate error code ' + code)
    const entry = objectAt(rawError, 'errors.domain.' + code)
    closedKeys(entry, ['owner', 'retryable', 'description'], 'errors.domain.' + code)
    if (!['H', 'P', 'I'].includes(entry.owner)) fail('errors.domain.' + code + '.owner is invalid')
    if (graphFailure && entry.owner !== 'P') fail('errors.domain.' + code + '.owner must be P')
    if (typeof entry.retryable !== 'boolean')
      fail('errors.domain.' + code + '.retryable must be boolean')
    stringAt(entry.description, 'errors.domain.' + code + '.description')
    registered.add(code)
  }
  return registered
}

function validateTypes(types) {
  const data = objectAt(types, 'types')
  const names = Object.keys(data)
  if (!names.length) fail('types must not be empty')
  for (const name of names) {
    safeName(name, 'types.' + name)
    resolveType(name, data)
  }
  return data
}

function validateParameter(name, raw, at, types) {
  safeName(name, at)
  if (PROTECTED_PARAMS.has(name)) fail(at + ' is a protected parameter')
  const parameter = objectAt(raw, at)
  closedKeys(parameter, PARAM_KEYS, at)
  if (typeof parameter.type !== 'string' || !Object.hasOwn(types, parameter.type))
    fail(at + '.type is not registered: ' + parameter.type)
  if (typeof parameter.required !== 'boolean') fail(at + '.required must be boolean')
  const base = resolveType(parameter.type, types)
  if (Object.hasOwn(parameter, 'const') && !matchesSchema(base, parameter.const))
    fail(at + '.const does not match type ' + parameter.type)
  if (Object.hasOwn(parameter, 'default') && !matchesSchema(base, parameter.default))
    fail(at + '.default does not match type ' + parameter.type)
  if (
    Object.hasOwn(parameter, 'const') &&
    Object.hasOwn(parameter, 'default') &&
    JSON.stringify(parameter.const) !== JSON.stringify(parameter.default)
  )
    fail(at + ' const and default conflict')
}

function validateParameters(action, at, types) {
  const parameters = objectAt(action.parameters, at + '.parameters')
  const names = Object.keys(parameters)
  if (!names.length && action.op !== 'modeling_shape_help')
    fail(at + '.parameters must not be empty')
  for (const name of names)
    validateParameter(name, parameters[name], at + '.parameters.' + name, types)
  return parameters
}

function validateRoles(roles, at) {
  const list = arrayAt(roles, at)
  if (!list.length) fail(at + ' must not be empty')
  const seen = new Set()
  for (const role of list) {
    if (typeof role !== 'string' || !ROLES.has(role)) fail(at + ' has unregistered role ' + role)
    if (seen.has(role)) fail(at + ' has duplicate role ' + role)
    seen.add(role)
  }
  if (!seen.has('main')) fail(at + ' must include main')
}

function validateOwnership(action, at, prefix) {
  const op = stringAt(action.op, at + '.op')
  if (!/^modeling_[a-z]+(?:_[a-z]+)*$/.test(op)) fail(at + '.op is invalid: ' + op)
  if (!op.startsWith(prefix)) fail(at + '.op must start with ' + prefix)
  const pure = /^modeling_(?:shape|surface)_/.test(op)
  const owner = op.startsWith(HOST_PREFIX) ? 'H' : pure ? 'C' : 'P'
  if (pure && action.effect !== 'read') fail(at + ' pure computations must be read-only')
  if (action.owner !== owner) fail(at + '.owner must be ' + owner + ' for ' + op)
  const tier = OWNER_TIERS[owner]
  if (action.tier !== tier) fail(at + '.tier must be ' + tier)
  return op
}

function validateActionErrors(errors, registered, at) {
  const list = arrayAt(errors, at + '.errors')
  if (!list.length) fail(at + '.errors must not be empty')
  const seen = new Set()
  for (const code of list) {
    if (typeof code !== 'string' || !registered.has(code))
      fail(at + ' uses unregistered error ' + code)
    if (seen.has(code)) fail(at + ' duplicate error ' + code)
    seen.add(code)
  }
}

function validateRequireOneOf(action, parameters, at) {
  if (!Object.hasOwn(action, 'requireOneOf')) return
  const list = arrayAt(action.requireOneOf, at + '.requireOneOf')
  if (!list.length) fail(at + '.requireOneOf must not be empty')
  const seen = new Set()
  for (const name of list) {
    if (typeof name !== 'string' || !Object.hasOwn(parameters, name))
      fail(at + '.requireOneOf names unknown parameter ' + name)
    if (seen.has(name)) fail(at + ' duplicate requireOneOf ' + name)
    seen.add(name)
  }
}

function validateConsumption(action, parameters, at, types) {
  const hasParameter = Object.hasOwn(parameters, 'consume_cutter')
  const hasConstraint = Object.hasOwn(action, 'requiresWhenConsuming')
  if (hasParameter) {
    const parameter = parameters.consume_cutter
    if (parameter.type !== 'bool') fail(at + '.parameters.consume_cutter must be bool')
    if (parameter.required !== false) fail(at + '.parameters.consume_cutter must be optional')
    if (parameter.default !== false) fail(at + '.parameters.consume_cutter.default must be false')
  }
  if (hasParameter && !hasConstraint)
    fail(at + '.requiresWhenConsuming is required with consume_cutter')
  if (hasConstraint && !hasParameter) fail(at + '.requiresWhenConsuming requires consume_cutter')
  if (!hasConstraint) return
  const consume = objectAt(action.requiresWhenConsuming, at + '.requiresWhenConsuming')
  closedKeys(
    consume,
    ['persistence', 'requiresScope', 'requiresCheckpoint'],
    at + '.requiresWhenConsuming',
  )
  if (consume.persistence !== 'bake') fail(at + '.requiresWhenConsuming.persistence must be bake')
  if (!Array.isArray(types.persistence) || !types.persistence.includes('bake'))
    fail('types.persistence must include bake')
  if (consume.requiresScope !== true) fail(at + '.requiresWhenConsuming.requiresScope must be true')
  if (consume.requiresCheckpoint !== true)
    fail(at + '.requiresWhenConsuming.requiresCheckpoint must be true')
}

function validateAction(rawAction, index, context) {
  const at = 'actions[' + index + ']'
  const action = objectAt(rawAction, at)
  closedKeys(action, ACTION_KEYS, at)
  const op = validateOwnership(action, at, context.prefix)
  if (context.ops.has(op)) fail('duplicate action ' + op)
  context.ops.add(op)
  validateRoles(action.roles, at + '.roles')
  if (!EFFECTS.has(action.effect)) fail(at + '.effect must be read or write')
  stringAt(action.summary, at + '.summary')
  validateActionErrors(action.errors, context.registered, at)
  const parameters = validateParameters(action, at, context.types)
  validateRequireOneOf(action, parameters, at)
  validateConsumption(action, parameters, at, context.types)
}

/** Validate the full modeling declaration; extra fields and unknown keys are closed. */
export function validateModeling(raw, allowedCodes) {
  const source = objectAt(raw, 'source')
  validateEnvelope(source)
  const registered = validateErrors(source.errors, allowedCodes)
  const types = validateTypes(source.types)
  const actions = arrayAt(source.actions, 'actions')
  const context = { types, registered, prefix: source.prefix, ops: new Set() }
  for (const [index, action] of actions.entries()) validateAction(action, index, context)
  return source
}

export function parseModeling(text, allowedCodes) {
  if (typeof text !== 'string') fail('source text must be a string')
  let source
  try {
    source = JSON.parse(text)
  } catch (error) {
    fail(SOURCE + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error)))
  }
  const codes = allowedCodes instanceof Set ? allowedCodes : new Set(allowedCodes || [])
  if (!codes.size) fail('real error table is empty')
  validateModeling(source, codes)
  const { schemas, validation } = deriveSchemas(source)
  const errorCatalog = clone(source.errors)
  const catalog = source.actions.map((action) => ({
    op: action.op,
    owner: action.owner,
    tier: action.tier,
    effect: action.effect,
    roles: [...action.roles],
    summary: action.summary,
    errors: [...action.errors],
    status: source.status,
  }))
  const actionsByOp = new Map(source.actions.map((action) => [action.op, action]))
  const policy = Object.fromEntries(
    catalog.map((row) => {
      const action = actionsByOp.get(row.op)
      if (!action) fail('catalog row has no action ' + row.op)
      const entry = {
        owner: row.owner,
        tier: row.tier,
        effect: row.effect,
        roles: [...row.roles],
        status: row.status,
      }
      if (action.requireOneOf) entry.requireOneOf = [...action.requireOneOf]
      if (action.requiresWhenConsuming) {
        entry.requiresWhenConsuming = clone(action.requiresWhenConsuming)
      }
      return [row.op, entry]
    }),
  )
  const pythonActions = Object.fromEntries(
    catalog
      .filter((row) => row.owner === 'P')
      .map((row) => [row.op, { ...row, roles: [...row.roles], errors: [...row.errors] }]),
  )
  const pureCompute = source.actions.filter((a) => a.tier === 'pure-compute').length
  const counts = {
    total: source.actions.length,
    hostLocal: source.actions.filter((a) => a.owner === 'H' && a.tier === 'host-local').length,
    blenderSession: source.actions.filter((a) => a.owner === 'P' && a.tier === 'blender-session')
      .length,
    ...(pureCompute ? { pureCompute } : {}),
  }
  return {
    source,
    sha256: sourceSha256(text),
    actions: source.actions,
    types: source.types,
    errors: errorCatalog,
    errorCatalog,
    enum: source.actions.map((action) => action.op),
    schemas,
    validation,
    catalog,
    policy,
    pythonActions,
    counts,
  }
}

export function loadModeling(root, allowedCodes) {
  let text
  try {
    text = fs.readFileSync(path.join(root, SOURCE), 'utf8')
  } catch (error) {
    fail('cannot read ' + SOURCE + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  return parseModeling(text, allowedCodes)
}

export function modelingProvenance(model, comment) {
  return [
    comment + ' Modeling-Source: ' + SOURCE,
    comment + ' modeling-source-sha256: ' + model.sha256,
  ]
}

export function tsConst(name, value) {
  return 'export const ' + name + ' = ' + JSON.stringify(value, null, 2) + ' as const'
}
