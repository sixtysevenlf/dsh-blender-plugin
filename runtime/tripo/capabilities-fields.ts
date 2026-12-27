import { invalidRequest, isTripoErrorCode, TripoModuleError } from './errors.js'
import type { TripoCapabilityId as PublicCapabilityId, TripoInput, TripoJson } from './types.js'
import {
  isRecord,
  cloneJson,
  cloneJsonStrict,
  isFileToken,
  isPublicHttpUrl,
} from './capabilities-core.js'
import type { JsonObject, FieldSpec, Condition, RuleSpec } from './capabilities-core.js'
import type { LocalFileInfo } from './capabilities-probe.js'

export interface ValidatedInput {
  field: string
  arrayIndex?: number
  input: TripoInput
  kind: TripoInput['kind']
  value: string
  localFile?: LocalFileInfo
  upstreamTaskTypes?: readonly string[]
  sessionTaskTypes?: readonly string[]
}

export interface ValidatedTripoRequest {
  capability: PublicCapabilityId
  model?: string
  params: Record<string, TripoJson>
  inputs: Record<string, ValidatedInput | ValidatedInput[]>
  outputDir: string
  outcome: {
    kind: 'files' | 'data' | 'files-and-data' | 'none'
    fileRoles: string[]
    dataFields: string[]
  }
}

export function evalCondition(
  condition: Condition | undefined,
  model: string | undefined,
  params: Record<string, unknown>,
): boolean {
  if (!condition) return true
  if (condition.all) return condition.all.every((entry) => evalCondition(entry, model, params))
  if (condition.any) return condition.any.some((entry) => evalCondition(entry, model, params))
  if (condition.not) return !evalCondition(condition.not, model, params)
  if (condition.modelIn) return Boolean(model && condition.modelIn.includes(model))
  if (condition.param) {
    const raw = condition.param === 'model' ? model : params[condition.param]
    if (condition.present === true) return raw !== undefined
    if (condition.absent === true) return raw === undefined
    if (condition.eq !== undefined) return raw === condition.eq
    if (condition.neq !== undefined) return raw !== condition.neq
    if (condition.in) return Array.isArray(condition.in) && condition.in.includes(raw)
    if (condition.nonEmpty === true) {
      if (typeof raw === 'string') return raw.trim().length > 0
      if (Array.isArray(raw)) return raw.length > 0
      return false
    }
    return raw !== undefined
  }
  return false
}

export function rejectRule(rule: RuleSpec): never {
  const reject = rule.reject ?? {}
  const code = reject.code && isTripoErrorCode(reject.code) ? reject.code : 'tripo_invalid_request'
  throw new TripoModuleError({
    code,
    message: reject.message || `invalid request for rule ${rule.id ?? 'unknown'}`,
    details: {
      field: reject.field ?? 'request',
      ruleId: rule.id ?? null,
    },
  })
}

export function validateNumber(value: unknown, field: string, spec: FieldSpec): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidRequest(field, `${field} must be a finite number`)
  }
  if (spec.type === 'integer' && !Number.isInteger(value)) {
    throw invalidRequest(field, `${field} must be an integer`)
  }
  if (spec.min !== undefined && value < spec.min) {
    throw invalidRequest(field, `${field} must be >= ${spec.min}`)
  }
  if (spec.max !== undefined && value > spec.max) {
    throw invalidRequest(field, `${field} must be <= ${spec.max}`)
  }
  if (spec.exclusiveMin !== undefined && value <= spec.exclusiveMin) {
    throw invalidRequest(field, `${field} must be > ${spec.exclusiveMin}`)
  }
}

export function validateStringFieldValue(
  value: unknown,
  field: string,
  spec: FieldSpec,
): TripoJson {
  if (typeof value !== 'string') throw invalidRequest(field, `${field} must be a string`)
  if (spec.minLength !== undefined && value.length < spec.minLength) {
    throw invalidRequest(field, `${field} must have at least ${spec.minLength} characters`)
  }
  if (spec.maxLength !== undefined && value.length > spec.maxLength) {
    throw invalidRequest(field, `${field} must have at most ${spec.maxLength} characters`)
  }
  return value
}

export function validateEnumFieldValue(value: unknown, field: string, spec: FieldSpec): TripoJson {
  if (typeof value !== 'string' || !Array.isArray(spec.values) || !spec.values.includes(value)) {
    throw invalidRequest(field, `${field} must be one of ${(spec.values ?? []).join(', ')}`)
  }
  return value
}

export function validateFieldArrayBounds(value: unknown[], field: string, spec: FieldSpec): void {
  if (spec.minItems !== undefined && value.length < spec.minItems) {
    throw invalidRequest(field, `${field} must have at least ${spec.minItems} items`)
  }
  if (spec.maxItems !== undefined && value.length > spec.maxItems) {
    throw invalidRequest(field, `${field} must have at most ${spec.maxItems} items`)
  }
}

export function validateStringArrayField(
  value: unknown,
  field: string,
  spec: FieldSpec,
): TripoJson {
  if (!Array.isArray(value)) throw invalidRequest(field, `${field} must be an array`)
  validateFieldArrayBounds(value, field, spec)
  const out: string[] = []
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'string') {
      throw invalidRequest(field, `${field}[${index}] must be a string`)
    }
    const itemSpec = spec.items ?? {}
    if (itemSpec.minLength !== undefined && entry.length < itemSpec.minLength) {
      throw invalidRequest(field, `${field}[${index}] is too short`)
    }
    if (itemSpec.maxLength !== undefined && entry.length > itemSpec.maxLength) {
      throw invalidRequest(field, `${field}[${index}] is too long`)
    }
    out.push(entry)
  }
  return out
}

export function validateNumberArrayField(
  value: unknown,
  field: string,
  spec: FieldSpec,
): TripoJson {
  if (!Array.isArray(value)) throw invalidRequest(field, `${field} must be an array`)
  validateFieldArrayBounds(value, field, spec)
  return value.map((entry, index) => {
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      throw invalidRequest(field, `${field}[${index}] must be a finite number`)
    }
    return entry
  })
}

export function validateObjectArrayEntry(
  entry: unknown,
  index: number,
  field: string,
  properties: Record<string, FieldSpec>,
  allowedProps: Set<string>,
  uniqueBy: string | undefined,
  seen: Set<string>,
): TripoJson {
  if (!isRecord(entry)) throw invalidRequest(field, `${field}[${index}] must be an object`)
  for (const key of Object.keys(entry)) {
    if (allowedProps.size > 0 && !allowedProps.has(key)) {
      throw invalidRequest(`${field}[${index}].${key}`, `unknown field ${key}`)
    }
  }
  const out: { [key: string]: TripoJson } = {}
  for (const [key, propSpec] of Object.entries(properties)) {
    const raw = entry[key]
    if (raw === undefined) {
      if (propSpec.required) {
        throw invalidRequest(`${field}[${index}].${key}`, `missing required field ${key}`)
      }
      continue
    }
    out[key] = validateFieldValue(raw, `${field}[${index}].${key}`, propSpec)
  }
  if (uniqueBy) {
    const uniqueValue = out[uniqueBy]
    if (typeof uniqueValue === 'string') {
      if (seen.has(uniqueValue)) {
        throw invalidRequest(field, `${field} contains duplicate ${uniqueBy}: ${uniqueValue}`)
      }
      seen.add(uniqueValue)
    }
  }
  return out
}

export function validateObjectArrayField(
  value: unknown,
  field: string,
  spec: FieldSpec,
): TripoJson {
  if (!Array.isArray(value)) throw invalidRequest(field, `${field} must be an array`)
  validateFieldArrayBounds(value, field, spec)
  const properties = spec.properties ?? spec.items?.properties ?? {}
  const allowedProps = new Set(Object.keys(properties))
  const uniqueBy = spec.uniqueBy
  const seen = new Set<string>()
  return value.map((entry, index) =>
    validateObjectArrayEntry(entry, index, field, properties, allowedProps, uniqueBy, seen),
  )
}

export function validateFieldValue(value: unknown, field: string, spec: FieldSpec): TripoJson {
  switch (spec.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw invalidRequest(field, `${field} must be a boolean`)
      return value
    case 'string':
      return validateStringFieldValue(value, field, spec)
    case 'enum':
      return validateEnumFieldValue(value, field, spec)
    case 'integer':
    case 'number':
      validateNumber(value, field, spec)
      return value as number
    case 'string[]':
      return validateStringArrayField(value, field, spec)
    case 'number[]':
      return validateNumberArrayField(value, field, spec)
    case 'object': {
      if (!isRecord(value)) throw invalidRequest(field, `${field} must be an object`)
      return cloneJsonStrict(value, field, new WeakSet<object>())
    }
    case 'object[]':
      return validateObjectArrayField(value, field, spec)
    default:
      return cloneJson(value as TripoJson)
  }
}

export function validateImageSize(value: string, field: string, spec: JsonObject): void {
  const sizeSpec = isRecord(spec.size) ? spec.size : {}
  const keywords = Array.isArray(sizeSpec.keywords) ? (sizeSpec.keywords as unknown[]) : []
  const fixed = Array.isArray(sizeSpec.fixedSizes) ? (sizeSpec.fixedSizes as unknown[]) : []
  const presets = Array.isArray(sizeSpec.presets) ? (sizeSpec.presets as unknown[]) : []
  const defaultValue = typeof sizeSpec.default === 'string' ? sizeSpec.default : undefined
  const custom = sizeSpec.custom
  if (
    keywords.includes(value) ||
    fixed.includes(value) ||
    presets.includes(value) ||
    value === defaultValue
  ) {
    return
  }
  const match = /^(\d+)x(\d+)$/.exec(value)
  if (!match) throw invalidRequest(field, `${field} is not a supported size value`)
  if (custom === false)
    throw invalidRequest(field, `${field} only accepts fixed sizes/keywords for this model`)
  const width = Number(match[1])
  const height = Number(match[2])
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw invalidRequest(field, `${field} must use positive integer WxH pixels`)
  }
  if (isRecord(custom)) {
    if (typeof custom.maxEdge === 'number' && (width > custom.maxEdge || height > custom.maxEdge)) {
      throw invalidRequest(field, `${field} exceeds max edge ${custom.maxEdge}`)
    }
    if (
      typeof custom.multipleOf === 'number' &&
      (width % custom.multipleOf !== 0 || height % custom.multipleOf !== 0)
    ) {
      throw invalidRequest(field, `${field} edges must be multiples of ${custom.multipleOf}`)
    }
    const longEdge = Math.max(width, height)
    const shortEdge = Math.min(width, height)
    if (
      typeof custom.maxLongShortRatio === 'number' &&
      longEdge / shortEdge > custom.maxLongShortRatio
    ) {
      throw invalidRequest(field, `${field} aspect ratio exceeds ${custom.maxLongShortRatio}:1`)
    }
    const pixels = width * height
    if (typeof custom.pixelMin === 'number' && pixels < custom.pixelMin) {
      throw invalidRequest(field, `${field} has fewer than ${custom.pixelMin} pixels`)
    }
    if (typeof custom.pixelMax === 'number' && pixels > custom.pixelMax) {
      throw invalidRequest(field, `${field} has more than ${custom.pixelMax} pixels`)
    }
    const ratio = width / height
    if (typeof custom.aspectMin === 'number' && ratio < custom.aspectMin) {
      throw invalidRequest(field, `${field} aspect ratio is below the model minimum`)
    }
    if (typeof custom.aspectMax === 'number' && ratio > custom.aspectMax) {
      throw invalidRequest(field, `${field} aspect ratio is above the model maximum`)
    }
  }
}

export function validateTexturePromptImageRef(
  value: unknown,
  field: string,
  fail: (message: string) => never,
): void {
  if (!isRecord(value)) fail(`${field} must be an object with url or file_token`)
  const keys = Object.keys(value)
  if (keys.length !== 1) fail(`${field} must contain exactly one of url or file_token`)
  const key = keys[0]
  if (key === 'url') {
    if (typeof value.url !== 'string' || !isPublicHttpUrl(value.url)) {
      fail(`${field}.url must be a public http(s) URL`)
    }
    return
  }
  if (key === 'file_token') {
    if (!isFileToken(value.file_token)) fail(`${field}.file_token is not a valid file_token`)
    return
  }
  fail(`${field} must contain exactly one of url or file_token`)
}

export function validateTexturePromptImageView(
  value: unknown,
  field: string,
  fail: (message: string) => never,
): void {
  if (typeof value === 'string') {
    if (!isPublicHttpUrl(value) && !isFileToken(value)) {
      fail(`${field} must be a public http(s) URL or valid file_token`)
    }
    return
  }
  if (!isRecord(value)) fail(`${field} must be an image reference`)
  const keys = Object.keys(value)
  if (keys.length !== 1) fail(`${field} must contain exactly one image reference`)
  const key = keys[0]
  if (key === 'url' || key === 'file_token') {
    validateTexturePromptImageRef(value, field, fail)
    return
  }
  if (key === 'object') {
    const object = value.object
    if (!isRecord(object)) fail(`${field}.object must be an object`)
    const objectKeys = Object.keys(object)
    if (objectKeys.length !== 2 || !objectKeys.includes('bucket') || !objectKeys.includes('key')) {
      fail(`${field}.object must contain exactly bucket and key`)
    }
    if (
      typeof object.bucket !== 'string' ||
      object.bucket.trim().length === 0 ||
      typeof object.key !== 'string' ||
      object.key.trim().length === 0
    ) {
      fail(`${field}.object requires non-empty bucket and key strings`)
    }
    return
  }
  fail(`${field} must be a URL, file_token, {url}, {file_token} or {object}`)
}

export function validateTexturePromptImages(
  value: unknown,
  fail: (message: string) => never,
): void {
  if (!Array.isArray(value) || value.length === 0) {
    fail('texture_prompt.images must be a non-empty array')
  }
  const items = value as unknown[]
  const allViewKey = items.every((entry) => isRecord(entry))
  const allPositional = items.every((entry) => entry === null || typeof entry === 'string')
  if (!allViewKey && !allPositional) {
    fail('texture_prompt.images must not mix view-key and positional forms')
  }
  if (allViewKey) {
    if (items.length < 2) {
      fail('texture_prompt.images must provide at least 2 views')
    }
    const allowedViews = new Set(['front', 'left', 'back', 'right'])
    const seenViews = new Set<string>()
    for (const [index, entry] of items.entries()) {
      const record = entry as Record<string, unknown>
      const keys = Object.keys(record)
      if (keys.length !== 1 || !allowedViews.has(keys[0])) {
        fail(
          'texture_prompt.images view-key entries must each contain exactly one of front, left, back, right',
        )
      }
      const view = keys[0]
      if (seenViews.has(view)) {
        fail(`texture_prompt.images contains duplicate ${view} view`)
      }
      seenViews.add(view)
      validateTexturePromptImageView(record[view], `texture_prompt.images[${index}].${view}`, fail)
    }
    if (!seenViews.has('front')) {
      fail('texture_prompt.images view-key form requires a front view')
    }
    if (seenViews.size < 2) {
      fail('texture_prompt.images must provide at least 2 views')
    }
    return
  }
  if (items.length !== 4) {
    fail('texture_prompt.images positional form must contain exactly 4 items')
  }
  let presentViews = 0
  for (const [index, entry] of items.entries()) {
    if (entry === null || entry === '') continue
    const field = `texture_prompt.images[${index}]`
    if (typeof entry !== 'string') fail(`${field} must be a string, null or empty string`)
    if (!isPublicHttpUrl(entry) && !isFileToken(entry)) {
      fail(`${field} must be a public http(s) URL or valid file_token`)
    }
    presentViews += 1
  }
  if (items[0] === null || items[0] === '') {
    fail('texture_prompt.images positional form requires a front view')
  }
  if (presentViews < 2) {
    fail('texture_prompt.images must provide at least 2 views')
  }
}

export function validateTexturePromptShape(
  raw: Record<string, unknown>,
  field: string,
  fail: (message: string) => never,
): void {
  const allowed = new Set(['text', 'image', 'images', 'style_image'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) fail(`${field} contains unknown field ${key}`)
  }
  if (raw.text !== undefined) {
    if (typeof raw.text !== 'string' || raw.text.trim().length === 0) {
      fail(`${field}.text must be a non-empty string`)
    }
  }
  if (raw.image !== undefined) {
    validateTexturePromptImageRef(raw.image, `${field}.image`, fail)
  }
  if (raw.images !== undefined) {
    validateTexturePromptImages(raw.images, fail)
  }
  if (raw.style_image !== undefined) {
    validateTexturePromptImageRef(raw.style_image, `${field}.style_image`, fail)
  }
}
