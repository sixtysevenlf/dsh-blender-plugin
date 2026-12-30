/**
 * Pure schema conversion and disjoint-branch merging for the modeling SDK
 * surface. No modeling policy or runtime modules are imported here; generated
 * raw schemas are converted to the @deepseek-ai/dsh-tools author subset.
 */
import type { ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'

export type RawSchema = Record<string, unknown>
type Property = ValueSchemaSpec & { required?: true }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    const body = keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',')
    return '{' + body + '}'
  }
  return JSON.stringify(value)
}

export function required<T extends ValueSchemaSpec>(schema: T): T & { required: true } {
  return { ...schema, required: true }
}

export function union(branches: ValueSchemaSpec[]): ValueSchemaSpec {
  if (branches.length < 2) throw new Error('modeling schema oneOf needs at least two branches')
  return { oneOf: branches as [ValueSchemaSpec, ValueSchemaSpec, ...ValueSchemaSpec[]] }
}

export function nullable(inner: ValueSchemaSpec): ValueSchemaSpec {
  return union([inner, { type: 'null' }])
}

export function stringEnum(values: readonly string[]): ValueSchemaSpec {
  return { type: 'string', enum: [...values] }
}

export function closedObject(properties: Record<string, Property>): ValueSchemaSpec {
  return { type: 'object', additionalProperties: false, properties }
}

export function openObject(properties: Record<string, Property> = {}): ValueSchemaSpec {
  if (Object.keys(properties).length === 0) return { type: 'object', additionalProperties: true }
  return { type: 'object', additionalProperties: true, properties }
}

function assertNodeKeys(node: RawSchema, allowed: readonly string[]): void {
  for (const key of Object.keys(node)) {
    if (!allowed.includes(key)) throw new Error('unsupported modeling parameter schema key: ' + key)
  }
}

function copyAnnotations(source: RawSchema, target: Record<string, unknown>): void {
  for (const key of ['description', 'title', 'default'] as const) {
    if (Object.hasOwn(source, key)) target[key] = source[key]
  }
}

function convertPropertyMap(node: RawSchema): ParameterSchemaSpec {
  const rawProperties = node.properties
  if (rawProperties === undefined) return {}
  if (!isRecord(rawProperties)) throw new Error('modeling parameter properties must be an object')
  const rawRequired = new Set(
    Array.isArray(node.required)
      ? node.required.filter((name): name is string => typeof name === 'string')
      : [],
  )
  const properties: Record<string, Property> = {}
  for (const [key, child] of Object.entries(rawProperties)) {
    if (!isRecord(child)) throw new Error('modeling parameter property must be an object: ' + key)
    const converted = convertValueSchema(child)
    properties[key] = rawRequired.has(key) ? required(converted) : converted
  }
  return properties as ParameterSchemaSpec
}

function convertScalar(node: RawSchema, type: string): ValueSchemaSpec {
  assertNodeKeys(node, ['type', 'enum', 'const', 'description', 'title', 'default'])
  const out: Record<string, unknown> = { type }
  if (Array.isArray(node.enum)) out.enum = [...node.enum]
  if (Object.hasOwn(node, 'const')) out.const = node.const
  copyAnnotations(node, out)
  return out as unknown as ValueSchemaSpec
}

function convertObject(node: RawSchema): ValueSchemaSpec {
  assertNodeKeys(node, [
    'type',
    'properties',
    'required',
    'additionalProperties',
    'description',
    'title',
    'default',
  ])
  if (node.additionalProperties !== false && node.additionalProperties !== true) {
    throw new Error('modeling parameter object must declare additionalProperties')
  }
  const out: Record<string, unknown> = {
    type: 'object',
    additionalProperties: node.additionalProperties,
  }
  const properties = convertPropertyMap(node)
  if (Object.keys(properties).length > 0) out.properties = properties
  copyAnnotations(node, out)
  return out as unknown as ValueSchemaSpec
}

function convertArray(node: RawSchema): ValueSchemaSpec {
  assertNodeKeys(node, ['type', 'items', 'description', 'title', 'default'])
  const out: Record<string, unknown> = { type: 'array' }
  if (Object.hasOwn(node, 'items')) {
    if (!isRecord(node.items)) throw new Error('modeling parameter array items must be an object')
    out.items = convertValueSchema(node.items)
  }
  copyAnnotations(node, out)
  return out as unknown as ValueSchemaSpec
}

export function convertValueSchema(node: RawSchema): ValueSchemaSpec {
  if (Array.isArray(node.oneOf)) {
    assertNodeKeys(node, ['oneOf', 'description', 'title', 'default'])
    const branches = node.oneOf.map((child) => {
      if (!isRecord(child)) throw new Error('modeling parameter oneOf branch must be an object')
      return convertValueSchema(child)
    })
    const converted = union(branches) as unknown as Record<string, unknown>
    copyAnnotations(node, converted)
    return converted as unknown as ValueSchemaSpec
  }
  const type = node.type
  if (type === 'object') return convertObject(node)
  if (type === 'array') return convertArray(node)
  if (
    type === 'string' ||
    type === 'number' ||
    type === 'integer' ||
    type === 'boolean' ||
    type === 'null'
  ) {
    return convertScalar(node, type)
  }
  if (type === undefined) {
    assertNodeKeys(node, ['description', 'title', 'default'])
    const out: Record<string, unknown> = {}
    copyAnnotations(node, out)
    return out as unknown as ValueSchemaSpec
  }
  throw new Error('unsupported modeling parameter schema type: ' + String(type))
}

export function convertObjectSchema(node: RawSchema): ValueSchemaSpec {
  return convertObject(node)
}

function rawProperties(schema: RawSchema): Record<string, RawSchema> {
  const raw = schema.properties
  if (!isRecord(raw)) return {}
  const out: Record<string, RawSchema> = {}
  for (const [key, value] of Object.entries(raw)) if (isRecord(value)) out[key] = value
  return out
}

function rawRequired(schema: RawSchema): string[] {
  return Array.isArray(schema.required)
    ? schema.required.filter((key): key is string => typeof key === 'string')
    : []
}

function scalarValues(schema: RawSchema): unknown[] | null {
  if (Object.hasOwn(schema, 'const')) return [schema.const]
  if (Array.isArray(schema.enum)) return [...schema.enum]
  return null
}

function mergeScalar(left: RawSchema, right: RawSchema): RawSchema | null {
  const type = left.type
  if (type !== right.type) return null
  if (
    type !== 'string' &&
    type !== 'number' &&
    type !== 'integer' &&
    type !== 'boolean' &&
    type !== 'null'
  ) {
    return null
  }
  const leftValues = scalarValues(left)
  const rightValues = scalarValues(right)
  if (leftValues === null || rightValues === null) return { type }
  const values: unknown[] = []
  for (const value of [...leftValues, ...rightValues]) {
    if (!values.some((entry) => canonicalJson(entry) === canonicalJson(value))) values.push(value)
  }
  if (values.length === 1) return { type, const: values[0] }
  return { type, enum: values }
}

function mergeObjectSchema(left: RawSchema, right: RawSchema): RawSchema {
  const leftProps = rawProperties(left)
  const rightProps = rawProperties(right)
  const properties: Record<string, RawSchema> = { ...leftProps }
  for (const [key, value] of Object.entries(rightProps)) {
    properties[key] = Object.hasOwn(properties, key)
      ? mergeSchemaValue(properties[key], value)
      : value
  }
  const leftRequired = rawRequired(left)
  const rightRequired = rawRequired(right)
  const requiredKeys = leftRequired.filter((key) => rightRequired.includes(key))
  const out: RawSchema = {
    type: 'object',
    additionalProperties:
      left.additionalProperties === false && right.additionalProperties === false ? false : true,
  }
  if (Object.keys(properties).length > 0) out.properties = properties
  if (requiredKeys.length > 0) out.required = requiredKeys
  return out
}

function mergeArraySchema(left: RawSchema, right: RawSchema): RawSchema {
  const out: RawSchema = { type: 'array' }
  if (isRecord(left.items) && isRecord(right.items)) {
    out.items = mergeSchemaValue(left.items, right.items)
  }
  return out
}

export function mergeSchemaValue(left: RawSchema, right: RawSchema): RawSchema {
  if (canonicalJson(left) === canonicalJson(right)) return left
  const scalar = mergeScalar(left, right)
  if (scalar) return scalar
  if (left.type === 'object' && right.type === 'object') return mergeObjectSchema(left, right)
  if (left.type === 'array' && right.type === 'array') return mergeArraySchema(left, right)
  if (typeof left.type === 'string' && typeof right.type === 'string' && left.type !== right.type) {
    return { oneOf: [left, right] }
  }
  return {}
}

export function mergeBranchSchemas(schemas: readonly RawSchema[]): RawSchema {
  if (schemas.length === 0) throw new Error('modeling branch merge needs at least one schema')
  let merged: RawSchema | null = null
  for (const schema of schemas) {
    if (schema.type !== 'object' || schema.additionalProperties !== false) {
      throw new Error('modeling branch schema must be a closed object')
    }
    merged = merged === null ? schema : mergeObjectSchema(merged, schema)
  }
  return merged as RawSchema
}
