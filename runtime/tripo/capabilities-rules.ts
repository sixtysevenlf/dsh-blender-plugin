import { invalidRequest, TripoModuleError } from './errors.js'
import { isRecord } from './capabilities-core.js'
import type { JsonObject, CapabilitySpec, RuleSpec } from './capabilities-core.js'
import {
  evalCondition,
  rejectRule,
  validateImageSize,
  validateTexturePromptShape,
} from './capabilities-fields.js'

export function ruleFail(field: string, rule: RuleSpec): (message: string) => never {
  return (message: string): never => {
    throw new TripoModuleError({
      code: 'tripo_invalid_request',
      message,
      details: { field, ruleId: rule.id ?? null },
    })
  }
}

export function validateMutuallyExclusiveObjectRule(
  validator: JsonObject,
  params: Record<string, unknown>,
  rule: RuleSpec,
): void {
  const field = String(validator.field ?? '')
  const raw = params[field]
  if (raw === undefined) return
  const fail = ruleFail(field, rule)
  if (!isRecord(raw)) fail(`${field} must be an object`)
  const keys = Array.isArray(validator.keys) ? (validator.keys as string[]) : []
  const present = keys.filter((key) => (raw as JsonObject)[key] !== undefined)
  if (present.length !== 1) fail(`${field} requires exactly one of ${keys.join(', ')}`)
  if (
    validator.styleImageOnlyWith !== undefined &&
    (raw as JsonObject).style_image !== undefined &&
    present[0] !== validator.styleImageOnlyWith
  ) {
    fail('style_image is only allowed with text mode')
  }
  const allowExtra = Array.isArray(validator.allowExtra)
    ? (validator.allowExtra as unknown[]).filter((key): key is string => typeof key === 'string')
    : []
  for (const key of Object.keys(raw as JsonObject)) {
    if (!keys.includes(key) && !allowExtra.includes(key)) {
      fail(`${field} contains unknown field ${key}`)
    }
  }
  if (field === 'texture_prompt') {
    validateTexturePromptShape(raw as Record<string, unknown>, field, fail)
  }
}

export function validateConstrainedParam(
  constrain: NonNullable<RuleSpec['constrain']>,
  params: Record<string, unknown>,
  rule: RuleSpec,
): void {
  const raw = params[constrain.field]
  if (raw === undefined) return
  const fail = ruleFail(constrain.field, rule)
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    fail(`${constrain.field} must be a finite number`)
  }
  if (constrain.min !== undefined && (raw as number) < constrain.min) {
    fail(`${constrain.field} must be >= ${constrain.min} for this request`)
  }
  if (constrain.max !== undefined && (raw as number) > constrain.max) {
    fail(`${constrain.field} must be <= ${constrain.max} for this request`)
  }
  if (constrain.exclusiveMin !== undefined && (raw as number) <= constrain.exclusiveMin) {
    fail(`${constrain.field} must be > ${constrain.exclusiveMin}`)
  }
  if (constrain.values && !constrain.values.includes(String(raw))) {
    fail(`${constrain.field} must be one of ${constrain.values.join(', ')}`)
  }
}

export function applyRules(
  cap: CapabilitySpec,
  model: string | undefined,
  params: Record<string, unknown>,
): void {
  for (const rule of cap.validation.rules) {
    if (rule.type === 'imageSize') {
      if (!evalCondition(rule.when, model, params)) continue
      if (params.size !== undefined) {
        const value = params.size
        if (typeof value !== 'string') throw invalidRequest('size', 'size must be a string')
        validateImageSize(value, 'size', (rule.spec ?? {}) as JsonObject)
      }
      continue
    }
    if (rule.validator) {
      if (!evalCondition(rule.when, model, params)) continue
      if (rule.validator.type === 'objectMutuallyExclusiveOneOf') {
        validateMutuallyExclusiveObjectRule(rule.validator, params, rule)
      }
      continue
    }
    if (rule.requireBoth) {
      if (!evalCondition(rule.when, model, params)) continue
      const missing = rule.requireBoth.find((field) => params[field] === undefined)
      if (missing) rejectRule(rule)
      continue
    }
    if (!evalCondition(rule.when, model, params)) continue
    if (rule.reject) rejectRule(rule)
    if (rule.constrain) validateConstrainedParam(rule.constrain, params, rule)
  }
}
