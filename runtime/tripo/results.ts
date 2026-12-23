// Manifest-driven extraction of successful task results. Only official
// selectors from the capability outcome are read; unknown fields/URLs are
// ignored and data is restricted to the JSON whitelist with a bounded size.
import {
  getCapabilitySpec,
} from './capabilities.js'
import type {
  DataOutcomeSpec,
  FileOutcomeSpec,
} from './capabilities.js'
import { TripoModuleError } from './errors.js'
import type {
  TripoCapabilityId,
  TripoJson,
} from './types.js'

const MAX_INLINE_DATA_BYTES = 262_144

export interface TripoExtractedArtifact {
  role: string
  url: string
  required: boolean
  extensions?: readonly string[]
  basename?: string
  allowNoExtension?: boolean
  preserveAsIs?: boolean
}

export interface TripoExtractedResult {
  capability: TripoCapabilityId
  outcomeKind: 'files' | 'data' | 'files-and-data' | 'none'
  artifacts: TripoExtractedArtifact[]
  missingRequired: string[]
  filesExpired: boolean
  data?: TripoJson
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isPublicHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === 'http:' || url.protocol === 'https:'
}

/** Read an official dotted selector rooted at the task body (e.g. output.X). */
export function selectTripoOutput(source: unknown, selector: string): unknown {
  let current: unknown = source
  for (const part of selector.split('.')) {
    if (!isRecord(current)) return undefined
    current = current[part]
  }
  return current
}

function validateDataValue(spec: DataOutcomeSpec, value: unknown): value is TripoJson {
  switch (spec.type) {
    case 'boolean':
      return typeof value === 'boolean'
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'string':
      if (typeof value !== 'string') return false
      if (spec.values && spec.values.length > 0 && !spec.values.includes(value)) return false
      return true
    case 'number[]':
      return (
        Array.isArray(value) &&
        value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
      )
    case 'string[]':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    default:
      return false
  }
}

function malformedData(capability: string, field: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: `Tripo ${capability} result is missing or has invalid data field ${field}`,
    retryable: true,
    details: { capability, field },
  })
}

function unwrapTaskBody(input: unknown): Record<string, unknown> {
  if (
    isRecord(input) &&
    isRecord(input.data) &&
    Object.prototype.hasOwnProperty.call(input, 'code') &&
    !Object.prototype.hasOwnProperty.call(input, 'status')
  ) {
    return input.data
  }
  return isRecord(input) ? input : {}
}

export function extractTripoTaskResult(
  capability: TripoCapabilityId,
  rawInput: unknown,
): TripoExtractedResult {
  const cap = getCapabilitySpec(capability)
  if (!cap) {
    throw new TripoModuleError({
      code: 'tripo_capability_unsupported',
      message: `unsupported capability: ${capability}`,
      retryable: false,
      details: { capability },
    })
  }
  const task = unwrapTaskBody(rawInput)
  const filesExpired = task.files_expired === true
  const artifacts: TripoExtractedArtifact[] = []
  const missingRequired: string[] = []
  for (const file of cap.outcome.files as readonly FileOutcomeSpec[]) {
    const value = selectTripoOutput(task, file.selector)
    if (isPublicHttpUrl(value)) {
      artifacts.push({
        role: file.role,
        url: value,
        required: file.required,
        ...(file.extensions ? { extensions: file.extensions } : {}),
        ...(file.basename !== undefined ? { basename: file.basename } : {}),
        ...(file.allowNoExtension !== undefined
          ? { allowNoExtension: file.allowNoExtension }
          : {}),
        ...(file.preserveAsIs !== undefined ? { preserveAsIs: file.preserveAsIs } : {}),
      })
    } else if (file.required) {
      missingRequired.push(file.role)
    }
  }

  const dataObject: Record<string, TripoJson> = {}
  let hasData = false
  for (const spec of cap.outcome.data as readonly DataOutcomeSpec[]) {
    const value = selectTripoOutput(task, spec.selector)
    if (value === undefined) {
      if (spec.required) throw malformedData(capability, spec.field)
      continue
    }
    if (!validateDataValue(spec, value)) {
      if (spec.required) throw malformedData(capability, spec.field)
      continue
    }
    dataObject[spec.field] = value
    hasData = true
  }
  if (hasData) {
    const serialized = JSON.stringify(dataObject)
    if (serialized === undefined || Buffer.byteLength(serialized, 'utf8') > MAX_INLINE_DATA_BYTES) {
      throw new TripoModuleError({
        code: 'tripo_upstream_unavailable',
        message: `Tripo ${capability} inline result data exceeds the bounded size`,
        retryable: true,
        details: { capability, field: 'data' },
      })
    }
  }
  return {
    capability,
    outcomeKind: cap.outcome.kind,
    artifacts,
    missingRequired,
    filesExpired,
    ...(hasData ? { data: dataObject } : {}),
  }
}
