import fs from 'node:fs'
import path from 'node:path'
import { invalidRequest, unsupportedCapability, unsupportedModel } from './errors.js'
import type {
  TripoCallContext,
  TripoCapabilityId as PublicCapabilityId,
  TripoInput,
  TripoJson,
  TripoPreparedView,
  TripoRequest,
} from './types.js'
import {
  CAPABILITIES,
  MODELS,
  isRecord,
  cloneJson,
  normalizeFormat,
  isUuid,
  isFileToken,
  isPublicHttpUrl,
} from './capabilities-core.js'
import type { InputPolicySpec, CapabilitySpec } from './capabilities-core.js'
import { probeLocalFile } from './capabilities-probe.js'
import { validateFieldValue } from './capabilities-fields.js'
import type { ValidatedInput, ValidatedTripoRequest } from './capabilities-fields.js'
import { applyRules } from './capabilities-rules.js'

export function validateUrlInputFormat(
  label: string,
  value: string,
  policy: InputPolicySpec,
  params: Record<string, unknown>,
): void {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return
  }
  const rawExt = path.posix.extname(url.pathname).replace(/^\./, '')
  if (!rawExt) return
  const extWithDot = '.' + rawExt.toLowerCase()
  if (policy.lowercaseExtensionOnly && rawExt !== rawExt.toLowerCase()) {
    throw invalidRequest(label, 'file extension must be lowercase')
  }
  if (policy.rejectExtensions?.some((ext) => ext.toLowerCase() === extWithDot)) {
    throw invalidRequest(label, `file extension ${extWithDot} is not supported`)
  }
  if (
    policy.allowedExtensions &&
    policy.allowedExtensions.length > 0 &&
    !policy.allowedExtensions.some((ext) => ext.toLowerCase() === extWithDot)
  ) {
    throw invalidRequest(label, `file extension ${extWithDot} is not supported`)
  }
  const segType = typeof params.seg_type === 'string' ? params.seg_type : undefined
  const formats = (segType && policy.formatsBySegType?.[segType]) || policy.formats || undefined
  if (formats && formats.length > 0) {
    const normalized = normalizeFormat(rawExt)
    if (!formats.includes(normalized)) {
      throw invalidRequest(
        label,
        `input format ${normalized} is not accepted for ${segType ? `seg_type=${segType}` : label}`,
      )
    }
  }
}

export function validateFileInputItem(
  field: string,
  label: string,
  raw: Record<string, unknown>,
  policy: InputPolicySpec,
  workspaceDir: string,
  params: Record<string, unknown>,
  arrayIndex: number | undefined,
): ValidatedInput {
  const filePath = raw.path
  if (typeof filePath !== 'string') {
    throw invalidRequest(label, `${label}.path must be a string`)
  }
  const segType = typeof params.seg_type === 'string' ? params.seg_type : undefined
  const formats = (segType && policy.formatsBySegType?.[segType]) || policy.formats || undefined
  const maxBytes = (segType && policy.maxBytesBySegType?.[segType]) || policy.maxBytes || undefined
  const localFile = probeLocalFile(filePath, workspaceDir, {
    field: label,
    formats,
    maxBytes,
    fileKind: policy.fileKind,
    allowedExtensions: policy.allowedExtensions,
    lowercaseExtensionOnly: policy.lowercaseExtensionOnly,
    rejectExtensions: policy.rejectExtensions,
  })
  return {
    field,
    arrayIndex,
    input: { kind: 'file', path: filePath },
    kind: 'file',
    value: localFile.path,
    localFile,
    upstreamTaskTypes: policy.taskIdUpstreamTypes,
  }
}

export function validateStringInputValue(
  label: string,
  field: string,
  kind: string,
  value: string,
  policy: InputPolicySpec,
  params: Record<string, unknown>,
): void {
  switch (kind) {
    case 'text': {
      if (policy.minLength !== undefined && value.length < policy.minLength) {
        throw invalidRequest(label, `${label} must have at least ${policy.minLength} characters`)
      }
      if (policy.maxLength !== undefined && value.length > policy.maxLength) {
        throw invalidRequest(label, `${label} must have at most ${policy.maxLength} characters`)
      }
      if (value.trim().length === 0) throw invalidRequest(label, `${label} must not be empty`)
      return
    }
    case 'url': {
      if (!isPublicHttpUrl(value)) {
        throw invalidRequest(label, `${label} must be a public http(s) URL`)
      }
      validateUrlInputFormat(label, value, policy, params)
      return
    }
    case 'file_token': {
      if (!isFileToken(value)) throw invalidRequest(label, `${label} is not a valid file_token`)
      return
    }
    case 'task_id': {
      if (policy.taskIdAllowed === false) {
        throw invalidRequest(label, `task_id is not accepted for ${field}`)
      }
      if (!isUuid(value)) throw invalidRequest(label, `${label} is not a valid task_id`)
      return
    }
    case 'session_id': {
      if (!isUuid(value)) throw invalidRequest(label, `${label} is not a valid session_id`)
      return
    }
    default:
      return
  }
}

export function validateInputItem(
  field: string,
  raw: unknown,
  policy: InputPolicySpec,
  workspaceDir: string,
  params: Record<string, unknown>,
  arrayIndex?: number,
): ValidatedInput {
  const label = arrayIndex === undefined ? field : `${field}[${arrayIndex}]`
  if (!isRecord(raw)) throw invalidRequest(label, `${label} must be an input object`)
  const kind = raw.kind
  const allowedKinds = new Set(['text', 'url', 'file', 'file_token', 'task_id', 'session_id'])
  if (typeof kind !== 'string' || !allowedKinds.has(kind)) {
    throw invalidRequest(label, `${label}.kind is not a supported input kind`)
  }
  if (!policy.accepts.includes(kind)) {
    throw invalidRequest(label, `input kind ${kind} is not accepted for ${field}`)
  }
  if (kind === 'file') {
    return validateFileInputItem(field, label, raw, policy, workspaceDir, params, arrayIndex)
  }
  const value = raw.value
  if (typeof value !== 'string') throw invalidRequest(label, `${label}.value must be a string`)
  validateStringInputValue(label, field, kind, value, policy, params)
  return {
    field,
    arrayIndex,
    input: { kind, value } as TripoInput,
    kind: kind as TripoInput['kind'],
    value,
    upstreamTaskTypes: policy.taskIdUpstreamTypes,
    sessionTaskTypes: policy.sessionTaskTypes,
  }
}

export function resolveOutputBaseDir(workspaceReal: string, outputDir?: string): string {
  let base = workspaceReal
  if (outputDir !== undefined) {
    if (typeof outputDir !== 'string' || outputDir.trim().length === 0) {
      throw invalidRequest('outputDir', 'outputDir must be a non-empty string')
    }
    base = path.isAbsolute(outputDir)
      ? path.resolve(outputDir)
      : path.resolve(workspaceReal, outputDir)
  }
  let existing = base
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing)
    if (parent === existing) break
    existing = parent
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(existing)
  } catch {
    throw invalidRequest('outputDir', 'outputDir is not accessible')
  }
  if (!stat.isDirectory()) throw invalidRequest('outputDir', 'outputDir parent is not a directory')
  try {
    fs.accessSync(existing, fs.constants.W_OK)
  } catch {
    throw invalidRequest('outputDir', 'outputDir is not writable')
  }
  return base
}

export function requireWorkspace(context: TripoCallContext): string {
  if (
    !isRecord(context) ||
    typeof context.workspaceDir !== 'string' ||
    !context.workspaceDir.trim()
  ) {
    throw invalidRequest('context.workspaceDir', 'context.workspaceDir is required')
  }
  let real: string
  try {
    real = fs.realpathSync(context.workspaceDir)
  } catch {
    throw invalidRequest('context.workspaceDir', 'context.workspaceDir does not exist')
  }
  if (!fs.statSync(real).isDirectory()) {
    throw invalidRequest('context.workspaceDir', 'context.workspaceDir must be a directory')
  }
  return real
}

export function resolveValidatedModel(
  cap: CapabilitySpec,
  request: TripoRequest,
): string | undefined {
  if (request.model !== undefined && typeof request.model !== 'string') {
    throw invalidRequest('model', 'model must be a string')
  }
  if (cap.modelAllowed === false) {
    if (request.model !== undefined) {
      throw invalidRequest('model', 'model is not accepted for this capability')
    }
    return undefined
  }
  if (cap.models.length === 0) return undefined
  if (request.model === undefined) {
    if (cap.modelRequired === true) throw invalidRequest('model', 'model is required')
    return cap.defaultModel
  }
  const modelSpec = MODELS.get(request.model)
  if (!modelSpec || !modelSpec.selectable) {
    const retired = modelSpec?.params?.retired === true || modelSpec?.params?.retiring === true
    throw unsupportedModel(
      'model',
      retired ? `model ${request.model} is retired/retiring` : `unknown model: ${request.model}`,
      { model: request.model, reason: retired ? 'retired' : 'unknown' },
    )
  }
  if (!cap.models.includes(request.model)) {
    throw unsupportedModel('model', `model ${request.model} is not supported for ${cap.id}`, {
      model: request.model,
      allowed: [...cap.models],
    })
  }
  return request.model
}

export function validateArrayInputField(
  field: string,
  raw: unknown[],
  policy: InputPolicySpec,
  model: string | undefined,
  workspaceReal: string,
  rawParams: Record<string, unknown>,
): ValidatedInput[] {
  if (policy.array !== true) {
    throw invalidRequest(field, `array input is not allowed for ${field}`)
  }
  const singleTaskIdArray =
    policy.taskIdSingleOnly === true &&
    raw.length === 1 &&
    isRecord(raw[0]) &&
    raw[0].kind === 'task_id'
  if (!singleTaskIdArray) {
    const maxItems =
      (model !== undefined ? policy.maxItemsByModel?.[model] : undefined) ??
      policy.maxItems ??
      undefined
    const minItems = policy.minItems ?? 1
    if (raw.length < minItems) {
      throw invalidRequest(field, `${field} must have at least ${minItems} items`)
    }
    if (maxItems !== undefined && raw.length > maxItems) {
      throw invalidRequest(field, `${field} must have at most ${maxItems} items`)
    }
  }
  const items = raw.map((entry, index) =>
    validateInputItem(field, entry, policy, workspaceReal, rawParams, index),
  )
  const hasTaskId = items.some((item) => item.kind === 'task_id')
  if (hasTaskId) {
    if (policy.taskIdSingleOnly === true && items.length !== 1) {
      throw invalidRequest(field, 'task_id input must be the only item in the array')
    }
    if (policy.taskIdCannotMix === true && items.some((item) => item.kind !== 'task_id')) {
      throw invalidRequest(field, 'task_id cannot be mixed with image inputs')
    }
  }
  return items
}

export function validateRequestInputs(
  cap: CapabilitySpec,
  rawInputs: Record<string, unknown>,
  model: string | undefined,
  workspaceReal: string,
  rawParams: Record<string, unknown>,
): Record<string, ValidatedInput | ValidatedInput[]> {
  for (const key of Object.keys(rawInputs)) {
    if (!Object.prototype.hasOwnProperty.call(cap.inputPolicy, key)) {
      throw invalidRequest(key, `unknown input field: ${key}`)
    }
  }
  const validatedInputs: Record<string, ValidatedInput | ValidatedInput[]> = {}
  for (const [field, policy] of Object.entries(cap.inputPolicy)) {
    const raw = rawInputs[field]
    if (raw === undefined) {
      if (policy.required === true) {
        throw invalidRequest(field, `missing required input: ${field}`)
      }
      continue
    }
    if (Array.isArray(raw)) {
      validatedInputs[field] = validateArrayInputField(
        field,
        raw,
        policy,
        model,
        workspaceReal,
        rawParams,
      )
    } else {
      if (policy.array === true) {
        throw invalidRequest(field, `${field} must be an array`)
      }
      validatedInputs[field] = validateInputItem(field, raw, policy, workspaceReal, rawParams)
    }
  }
  return validatedInputs
}

export function validateRequestParams(
  cap: CapabilitySpec,
  request: TripoRequest,
  model: string | undefined,
): Record<string, TripoJson> {
  if (request.params !== undefined && !isRecord(request.params)) {
    throw invalidRequest('params', 'params must be an object')
  }
  const rawParamObject = (request.params ?? {}) as Record<string, unknown>
  for (const key of Object.keys(rawParamObject)) {
    if (Object.prototype.hasOwnProperty.call(cap.inputPolicy, key)) {
      throw invalidRequest(key, `source field ${key} must be passed in inputs`)
    }
    if (!Object.prototype.hasOwnProperty.call(cap.validation.fields, key)) {
      throw invalidRequest(key, `unknown parameter: ${key}`)
    }
  }
  const validatedParams: Record<string, TripoJson> = {}
  for (const [field, spec] of Object.entries(cap.validation.fields)) {
    const raw = rawParamObject[field]
    if (raw === undefined) {
      if (spec.required === true) {
        throw invalidRequest(field, `missing required parameter: ${field}`)
      }
      continue
    }
    if (spec.models && spec.models.length > 0 && (!model || !spec.models.includes(model))) {
      throw invalidRequest(field, `${field} is not supported for model ${model ?? 'default'}`)
    }
    validatedParams[field] = validateFieldValue(raw, field, spec)
  }
  return validatedParams
}

export function validateTripoRequest(
  request: TripoRequest,
  context: TripoCallContext,
): ValidatedTripoRequest {
  if (!isRecord(request)) throw invalidRequest('request', 'request must be an object')
  const capabilityId = request.capability
  if (typeof capabilityId !== 'string' || !CAPABILITIES.has(capabilityId)) {
    throw unsupportedCapability('capability', `unsupported capability: ${String(capabilityId)}`, {
      capability: typeof capabilityId === 'string' ? capabilityId : null,
    })
  }
  const cap = CAPABILITIES.get(capabilityId) as CapabilitySpec
  const workspaceReal = requireWorkspace(context)
  const model = resolveValidatedModel(cap, request)
  if (request.inputs !== undefined && !isRecord(request.inputs)) {
    throw invalidRequest('inputs', 'inputs must be an object')
  }
  const rawInputs = (request.inputs ?? {}) as Record<string, unknown>
  const rawParams: Record<string, unknown> = isRecord(request.params) ? request.params : {}
  const validatedInputs = validateRequestInputs(cap, rawInputs, model, workspaceReal, rawParams)
  const validatedParams = validateRequestParams(cap, request, model)
  // Rules see both request sources under their shared field namespace:
  // inputPolicy fields (input/inputs/prompt/ref_image...) and params.
  const ruleContext: Record<string, unknown> = { ...rawInputs, ...validatedParams }
  applyRules(cap, model, ruleContext)
  const outputDir = resolveOutputBaseDir(workspaceReal, request.outputDir)
  return {
    capability: capabilityId as PublicCapabilityId,
    model,
    params: validatedParams,
    inputs: validatedInputs,
    outputDir,
    outcome: {
      kind: cap.outcome.kind,
      fileRoles: cap.outcome.files.map((entry) => entry.role),
      dataFields: cap.outcome.data.map((entry) => entry.field),
    },
  }
}

export function summarizeInput(input: ValidatedInput, label: string): string {
  switch (input.kind) {
    case 'text':
      return `text(${input.value.length} chars)`
    case 'url': {
      try {
        return `url(${new URL(input.value).host})`
      } catch {
        return 'url'
      }
    }
    case 'file':
      return `file(${input.localFile?.format ?? 'unknown'}, ${input.localFile?.size ?? 0} bytes)`
    case 'file_token':
      return `file_token(${label})`
    case 'task_id':
      return `task_id(${input.value})`
    case 'session_id':
      return `session_id(${input.value})`
    default:
      return input.kind
  }
}

export function prepareRequest(
  request: TripoRequest,
  context: TripoCallContext,
): TripoPreparedView {
  const validated = validateTripoRequest(request, context)
  const cap = CAPABILITIES.get(validated.capability) as CapabilitySpec
  const summaries: TripoPreparedView['inputs'] = []
  for (const [field, value] of Object.entries(validated.inputs)) {
    if (Array.isArray(value)) {
      for (const [index, input] of value.entries()) {
        summaries.push({
          field: `${field}[${index}]`,
          kind: input.kind,
          summary: summarizeInput(input, `${field}[${index}]`),
        })
      }
    } else {
      summaries.push({
        field,
        kind: value.kind,
        summary: summarizeInput(value, field),
      })
    }
  }
  return {
    capability: validated.capability,
    ...(validated.model !== undefined ? { model: validated.model } : {}),
    params: cloneJson(validated.params as TripoJson) as Record<string, TripoJson>,
    inputs: summaries,
    outputs: {
      kind: cap.outcome.kind,
      fileRoles: [...validated.outcome.fileRoles],
      dataFields: [...validated.outcome.dataFields],
    },
    outputDir: validated.outputDir,
  }
}
