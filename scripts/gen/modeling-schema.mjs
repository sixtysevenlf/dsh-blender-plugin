// @ts-check
/**
 * scripts/gen/modeling-schema.mjs — derive the SDK-safe and full validation
 * schemas from the modeling.json type table and action declarations.
 *
 * One recursive expansion feeds both projections. Full validation keeps every
 * constraint; the SDK projection keeps only keywords accepted by
 * @deepseek-ai/dsh-tools assertSupportedJsonSchema and, when a parameter
 * declares const, keeps const instead of also emitting enum.
 */

const fail = (message) => {
  throw new Error('modeling-schema: ' + message)
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const clone = (value) => JSON.parse(JSON.stringify(value))
const MAX_SAFE = Number.MAX_SAFE_INTEGER
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SAFE_NAME = /^[a-z][a-z0-9_]*$/

function safeFieldName(name, at) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name) || DANGEROUS_KEYS.has(name)) {
    fail(at + ': invalid field name')
  }
  return name
}

const ARRAY_DESCRIPTORS = new Map([
  ['array of budget, may be empty; no inferred hard caps', { type: 'budget', minItems: 0 }],
  [
    'nonempty ordered list of distinct resource references',
    {
      type: 'resource',
      minItems: 1,
      uniqueItems: true,
    },
  ],
  ['nonempty resource references', { type: 'resource', minItems: 1, uniqueItems: true }],
  ['nonempty set of evidence identifiers', { type: 'id', minItems: 1, uniqueItems: true }],
])

function scalarSchema(descriptor) {
  switch (descriptor) {
    case 'nonempty ASCII opaque identifier, [a-zA-Z0-9._:-]+':
      return { type: 'string', minLength: 1, pattern: '^[a-zA-Z0-9._:-]+$' }
    case 'uuid':
      return {
        type: 'string',
        pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
      }
    case 'nonempty Unicode text':
      return { type: 'string', minLength: 1 }
    case 'boolean only':
      return { type: 'boolean' }
    case 'integer >= 0':
      return { type: 'integer', minimum: 0, maximum: MAX_SAFE }
    case 'positive safe integer, exact last observed revision':
      return { type: 'integer', minimum: 1, maximum: MAX_SAFE }
    case 'finite number > 0, millimetres':
      return { type: 'number', exclusiveMinimum: 0 }
    case 'finite number in [0,180], degrees':
      return { type: 'number', minimum: 0, maximum: 180 }
    case 'positive integer, additionally limited by runtime descriptor':
      return { type: 'integer', minimum: 1, maximum: MAX_SAFE }
    case 'lowercase hex SHA-256':
      return { type: 'string', pattern: '^[0-9a-f]{64}$' }
    case 'finite number':
      return { type: 'number' }
    case 'nonnegative finite number':
      return { type: 'number', minimum: 0 }
    default:
      return null
  }
}

function enumSchema(values, at) {
  if (!Array.isArray(values) || values.length === 0) fail(at + ': enum must not be empty')
  if (values.some((entry) => typeof entry !== 'string')) fail(at + ': enum entries must be strings')
  if (new Set(values).size !== values.length) fail(at + ': enum has duplicate entries')
  return { type: 'string', enum: [...values] }
}

function objectSchema(fields, types, stack, at) {
  const names = Object.keys(fields)
  if (names.length === 0) fail(at + ': object type must not be empty')
  const properties = {}
  for (const name of names) {
    safeFieldName(name, at + '.' + name)
    properties[name] = describe(fields[name], types, stack, at + '.' + name)
  }
  return { type: 'object', additionalProperties: false, required: names, properties }
}

function listSchema(descriptor, types, stack, at) {
  const { $array, minItems, maxItems, uniqueItems } = descriptor
  const allowed = new Set(['$array', 'minItems', 'maxItems', 'uniqueItems'])
  if (
    Object.keys(descriptor).some((k) => !allowed.has(k)) ||
    typeof $array !== 'string' ||
    !Number.isSafeInteger(minItems) ||
    minItems < 0 ||
    (maxItems !== undefined && (!Number.isSafeInteger(maxItems) || maxItems < minItems)) ||
    (uniqueItems !== undefined && uniqueItems !== true)
  )
    fail(at + ': invalid array descriptor')
  const items = resolveType($array, types, stack, at + '[]')
  return {
    type: 'array',
    minItems,
    ...(maxItems === undefined ? {} : { maxItems }),
    ...(uniqueItems ? { uniqueItems: true } : {}),
    items,
  }
}

function recordSchema(descriptor, types, stack, at) {
  const { $fields, required } = descriptor
  if (
    Object.keys(descriptor).length !== 2 ||
    !isObject($fields) ||
    !Array.isArray(required) ||
    new Set(required).size !== required.length ||
    required.some((k) => typeof k !== 'string' || !Object.hasOwn($fields, k))
  )
    fail(at + ': invalid optional fields')
  return { ...objectSchema($fields, types, stack, at), required: [...required] }
}

function describe(descriptor, types, stack, at) {
  if (descriptor === 'bounded data object') return { type: 'object', additionalProperties: true }
  if (isObject(descriptor) && Object.hasOwn(descriptor, '$array'))
    return listSchema(descriptor, types, stack, at)
  if (isObject(descriptor) && Object.hasOwn(descriptor, '$fields'))
    return recordSchema(descriptor, types, stack, at)
  if (Array.isArray(descriptor)) return enumSchema(descriptor, at)
  if (isObject(descriptor)) return objectSchema(descriptor, types, stack, at)
  if (typeof descriptor !== 'string' || !descriptor) fail(at + ': invalid type descriptor')
  const scalar = scalarSchema(descriptor)
  if (scalar) return scalar
  const array = ARRAY_DESCRIPTORS.get(descriptor)
  if (array) {
    const { type, ...constraints } = array
    return { type: 'array', ...constraints, items: resolveType(type, types, stack, at + '[]') }
  }
  if (Object.hasOwn(types, descriptor)) return resolveType(descriptor, types, stack, at)
  fail(at + ': unknown type descriptor: ' + descriptor)
}

export function resolveType(name, types, stack = [], at = name) {
  if (!Object.hasOwn(types, name)) fail(at + ': unknown modeling type: ' + name)
  if (stack.includes(name)) fail('circular type reference: ' + [...stack, name].join(' -> '))
  return describe(types[name], types, [...stack, name], at)
}

function actionSchema(action, types) {
  const names = Object.keys(action.parameters)
  const properties = {}
  for (const name of names) {
    const parameter = action.parameters[name]
    const property = { ...resolveType(parameter.type, types) }
    if (Object.hasOwn(parameter, 'const')) property.const = parameter.const
    if (Object.hasOwn(parameter, 'default')) property.default = parameter.default
    properties[name] = property
  }
  const schema = {
    type: 'object',
    additionalProperties: false,
    required: names.filter((name) => action.parameters[name].required),
    properties,
  }
  if (action.requireOneOf) schema.anyOf = action.requireOneOf.map((name) => ({ required: [name] }))
  if (action.requiresWhenConsuming) {
    schema.requiresWhenConsuming = clone(action.requiresWhenConsuming)
  }
  return schema
}

const SDK_KEYS = [
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'default',
]

function sdkProjection(node) {
  if (!isObject(node)) return node
  const result = {}
  for (const key of SDK_KEYS) {
    if (!Object.hasOwn(node, key)) continue
    if (key === 'enum' && Object.hasOwn(node, 'const')) continue
    const value = node[key]
    if (key === 'properties') {
      result.properties = Object.fromEntries(
        Object.entries(value).map(([name, schema]) => [name, sdkProjection(schema)]),
      )
    } else if (key === 'items') {
      result.items = sdkProjection(value)
    } else if (Array.isArray(value)) {
      result[key] = [...value]
    } else if (isObject(value)) {
      result[key] = clone(value)
    } else {
      result[key] = value
    }
  }
  return result
}

export function deriveSchemas(source) {
  const schemas = {}
  const validation = {}
  for (const action of source.actions) {
    const full = actionSchema(action, source.types)
    validation[action.op] = full
    schemas[action.op] = sdkProjection(full)
  }
  return { schemas, validation }
}

export function matchesSchema(schema, value) {
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false
  if (Object.hasOwn(schema, 'const') && value !== schema.const) return false
  switch (schema.type) {
    case 'object': {
      if (!isObject(value)) return false
      for (const name of schema.required || []) {
        if (!Object.hasOwn(value, name)) return false
      }
      for (const [name, child] of Object.entries(value)) {
        if (!schema.properties || !Object.hasOwn(schema.properties, name)) {
          if (schema.additionalProperties === false) return false
          continue
        }
        if (!matchesSchema(schema.properties[name], child)) return false
      }
      return true
    }
    case 'array':
      return (
        Array.isArray(value) &&
        (schema.minItems === undefined || value.length >= schema.minItems) &&
        (schema.maxItems === undefined || value.length <= schema.maxItems) &&
        (schema.uniqueItems !== true ||
          new Set(value.map((entry) => JSON.stringify(entry))).size === value.length) &&
        (!schema.items || value.every((entry) => matchesSchema(schema.items, entry)))
      )
    case 'string':
      return (
        typeof value === 'string' &&
        (schema.minLength === undefined || value.length >= schema.minLength) &&
        (!schema.pattern || new RegExp(schema.pattern).test(value))
      )
    case 'number':
    case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value)) return false
      if (schema.type === 'integer' && !Number.isSafeInteger(value)) return false
      if (schema.minimum !== undefined && value < schema.minimum) return false
      if (schema.maximum !== undefined && value > schema.maximum) return false
      if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) return false
      return true
    case 'boolean':
      return typeof value === 'boolean'
    default:
      return false
  }
}
