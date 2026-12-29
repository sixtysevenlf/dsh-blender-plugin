/**
 * 注册表完整 schema 校验：在 SDK schema 之外按生成声明逐条核验对象、数组、字符串与数值约束。
 * 未知类型、无效模式、重复资源目标、额外键与非安全数值一律失败关闭。
 */
import { isDeepStrictEqual } from 'node:util'

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type JsonRecord = { [key: string]: JsonValue }
export type SchemaNode = { [key: string]: unknown }
function isJsonRecord(value: JsonValue): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function isSchemaNode(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function matchesRequired(schema: SchemaNode, value: JsonRecord): boolean {
  if (!Array.isArray(schema.required)) return true
  return schema.required.every((key) => typeof key === 'string' && Object.hasOwn(value, key))
}
function matchesObject(schema: SchemaNode, value: JsonValue): boolean {
  if (!isJsonRecord(value) || !matchesRequired(schema, value)) return false
  const properties = isSchemaNode(schema.properties) ? schema.properties : {}
  for (const key of Object.keys(properties)) {
    if (!Object.hasOwn(value, key)) continue
    const child = properties[key]
    if (!isSchemaNode(child) || !matchesSchema(child, value[key])) return false
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(value)) if (!Object.hasOwn(properties, key)) return false
  }
  return true
}
function canonicalKey(value: JsonValue): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return 's:' + JSON.stringify(value)
  if (typeof value === 'number') return 'n:' + String(value)
  if (typeof value === 'boolean') return 'b:' + String(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalKey).join(',') + ']'
  const keys = Object.keys(value).sort()
  return (
    '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalKey(value[key])).join(',') + '}'
  )
}
function uniqueItemKey(value: JsonValue): string {
  if (isJsonRecord(value)) {
    if (
      typeof value.id === 'string' &&
      typeof value.kind === 'string' &&
      typeof value.revision === 'number' &&
      typeof value.generation === 'number'
    ) {
      return 'resource:' + value.id
    }
    if (typeof value.task_id === 'string' && typeof value.acceptance_version === 'number')
      return 'task:' + value.task_id
  }
  return 'json:' + canonicalKey(value)
}
function hasUniqueItems(items: JsonValue[]): boolean {
  const seen = new Set<string>()
  for (const item of items) {
    const key = uniqueItemKey(item)
    if (seen.has(key)) return false
    seen.add(key)
  }
  return true
}
function matchesArray(schema: SchemaNode, value: JsonValue): boolean {
  if (!Array.isArray(value)) return false
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) return false
  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return false
  if (schema.uniqueItems === true && !hasUniqueItems(value)) return false
  if (isSchemaNode(schema.items))
    return value.every((entry) => matchesSchema(schema.items as SchemaNode, entry))
  return true
}
function matchesString(schema: SchemaNode, value: JsonValue): boolean {
  if (typeof value !== 'string') return false
  if (typeof schema.minLength === 'number' && value.length < schema.minLength) return false
  if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) return false
  if (typeof schema.pattern !== 'string') return true
  try {
    return new RegExp(schema.pattern).test(value)
  } catch {
    return false
  }
}
function matchesNumber(schema: SchemaNode, value: JsonValue, integer: boolean): boolean {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    Object.is(value, -0) ||
    Math.abs(value) > Number.MAX_SAFE_INTEGER
  ) {
    return false
  }
  if (integer && !Number.isSafeInteger(value)) return false
  if (typeof schema.minimum === 'number' && value < schema.minimum) return false
  if (typeof schema.maximum === 'number' && value > schema.maximum) return false
  if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) return false
  if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) return false
  return true
}
export function matchesSchema(schema: SchemaNode, value: JsonValue): boolean {
  if (Object.hasOwn(schema, 'const') && !isDeepStrictEqual(schema.const, value)) return false
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => isDeepStrictEqual(entry, value)))
    return false
  if (
    Array.isArray(schema.anyOf) &&
    !schema.anyOf.some((branch) => isSchemaNode(branch) && matchesSchema(branch, value))
  ) {
    return false
  }
  if (
    Array.isArray(schema.oneOf) &&
    schema.oneOf.filter((branch) => isSchemaNode(branch) && matchesSchema(branch, value)).length !==
      1
  ) {
    return false
  }
  switch (schema.type) {
    case 'object':
      return matchesObject(schema, value)
    case 'array':
      return matchesArray(schema, value)
    case 'string':
      return matchesString(schema, value)
    case 'number':
      return matchesNumber(schema, value, false)
    case 'integer':
      return matchesNumber(schema, value, true)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    case undefined:
      return isJsonRecord(value) ? matchesRequired(schema, value) : true
    default:
      return false
  }
}
