#!/usr/bin/env node
// @ts-check
/**
 * Validate runtime/vision/model-evidence.json (schema version 1).
 *
 * Evidence is data, never a guarantee: an unverified skeleton is valid, while a
 * verified record must bind a real weight SHA-256, exact environment and
 * reference tolerance/deviation evidence. --require-verified exits non-zero
 * until at least one complete verified record exists.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_FILE = path.resolve(HERE, '..', 'runtime', 'vision', 'model-evidence.json')
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const TOP_KEYS = new Set(['schemaVersion', 'models'])
const MODEL_KEYS = new Set([
  'id',
  'version',
  'task',
  'adapter',
  'format',
  'source',
  'license',
  'sha256',
  'status',
  'verifications',
])
const ENV_KEYS = new Set([
  'os',
  'arch',
  'backend',
  'engine',
  'target',
  'device',
  'provider',
  'dtype',
  'opencv',
  'onnxruntime',
])
const REFERENCE_KEYS = new Set([
  'runtime',
  'version',
  'tolerance',
  'actualDeviation',
  'inputSummary',
  'resultSummary',
])
const STATUSES = new Set(['verified', 'unverified', 'unsupported'])

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function unknownKeys(value, allowed) {
  return Object.keys(value).filter((key) => !allowed.has(key))
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Validate an evidence document. Returns { ok, errors, verified }.
 * @param {unknown} value
 */
export function validateVisionModelEvidence(value) {
  /** @type {string[]} */
  const errors = []
  const add = (message) => errors.push(message)
  if (!isRecord(value)) {
    return { ok: false, errors: ['evidence document must be a JSON object'], verified: 0 }
  }
  const topUnknown = unknownKeys(value, TOP_KEYS)
  if (topUnknown.length) add('unknown top-level field(s): ' + topUnknown.join(', '))
  if (value.schemaVersion !== 1) add('schemaVersion must be the integer 1')
  if (!Array.isArray(value.models)) {
    add('models must be an array')
    return { ok: false, errors, verified: 0 }
  }
  const seenIds = new Set()
  let verifiedCount = 0
  for (const [index, model] of value.models.entries()) {
    const at = 'models[' + String(index) + ']'
    if (!isRecord(model)) {
      add(at + ' must be an object')
      continue
    }
    const modelUnknown = unknownKeys(model, MODEL_KEYS)
    if (modelUnknown.length) add(at + ' has unknown field(s): ' + modelUnknown.join(', '))
    for (const key of MODEL_KEYS) {
      if (!(key in model)) add(at + '.' + key + ' is required')
    }
    const id = model.id
    if (typeof id !== 'string' || !ID_RE.test(id)) add(at + '.id is not a valid model id')
    else if (seenIds.has(id)) add(at + '.id is a duplicate model id: ' + id)
    else seenIds.add(id)
    for (const key of ['version', 'task', 'format', 'license']) {
      if (key in model && !nonEmptyString(model[key]))
        add(at + '.' + key + ' must be a non-empty string')
    }
    if ('source' in model) {
      if (typeof model.source !== 'string' || !/^https:\/\/\S+$/.test(model.source)) {
        add(at + '.source must be an official https URL')
      }
    }
    if ('adapter' in model) {
      const adapter = model.adapter
      if (!isRecord(adapter)) add(at + '.adapter must be an object')
      else {
        const adapterUnknown = unknownKeys(adapter, new Set(['id', 'version']))
        if (adapterUnknown.length)
          add(at + '.adapter has unknown field(s): ' + adapterUnknown.join(', '))
        if (typeof adapter.id !== 'string' || !ID_RE.test(adapter.id))
          add(at + '.adapter.id is not valid')
        if (!Number.isInteger(adapter.version) || adapter.version < 1)
          add(at + '.adapter.version must be a positive integer')
      }
    }
    if ('sha256' in model) {
      const sha = model.sha256
      if (sha !== null && (typeof sha !== 'string' || !SHA256_RE.test(sha))) {
        add(at + '.sha256 must be null or 64 lowercase hex characters')
      }
    }
    const status = model.status
    if (!STATUSES.has(status)) add(at + '.status must be verified|unverified|unsupported')
    if (!Array.isArray(model.verifications)) {
      add(at + '.verifications must be an array')
    } else {
      if (status === 'verified') {
        if (typeof model.sha256 !== 'string' || !SHA256_RE.test(model.sha256))
          add(at + '.sha256 is required for verified records')
        if (model.verifications.length === 0)
          add(at + '.verifications must contain at least one verification entry')
        else verifiedCount += 1
      }
      for (const [vIndex, entry] of model.verifications.entries()) {
        const vat = at + '.verifications[' + String(vIndex) + ']'
        if (!isRecord(entry)) {
          add(vat + ' must be an object')
          continue
        }
        const entryUnknown = unknownKeys(entry, new Set(['environment', 'reference']))
        if (entryUnknown.length) add(vat + ' has unknown field(s): ' + entryUnknown.join(', '))
        for (const key of ['environment', 'reference']) {
          if (!(key in entry)) add(vat + '.' + key + ' is required')
        }
        if ('environment' in entry)
          validateEnvironment(entry.environment, vat + '.environment', add)
        if ('reference' in entry) validateReference(entry.reference, vat + '.reference', add)
      }
    }
  }
  return { ok: errors.length === 0, errors, verified: verifiedCount }
}

function validateEnvironment(environment, at, add) {
  if (!isRecord(environment)) {
    add(at + ' must be an object')
    return
  }
  const unknown = unknownKeys(environment, ENV_KEYS)
  if (unknown.length) add(at + ' has unknown field(s): ' + unknown.join(', '))
  for (const key of ENV_KEYS) {
    if (!(key in environment)) add(at + '.' + key + ' is required')
  }
  for (const key of ['os', 'arch', 'backend', 'engine', 'device', 'dtype', 'opencv']) {
    if (key in environment && !nonEmptyString(environment[key]))
      add(at + '.' + key + ' must be a non-empty string')
  }
  for (const key of ['target', 'provider', 'onnxruntime']) {
    if (key in environment && environment[key] !== null && !nonEmptyString(environment[key]))
      add(at + '.' + key + ' must be null or a non-empty string')
  }
  const backend = environment.backend
  if (backend === 'opencv') {
    if (environment.provider !== null) add(at + '.provider must be null for opencv')
    if (!nonEmptyString(environment.target)) add(at + '.target must be non-empty for opencv')
    if (environment.onnxruntime !== null) add(at + '.onnxruntime must be null for opencv')
  } else if (backend === 'onnxruntime') {
    if (environment.target !== null) add(at + '.target must be null for onnxruntime')
    if (!nonEmptyString(environment.provider))
      add(at + '.provider must be a non-empty string for onnxruntime')
    if (!nonEmptyString(environment.onnxruntime))
      add(at + '.onnxruntime must record the exact version for onnxruntime')
  } else if (backend !== undefined) {
    add(at + '.backend must be opencv or onnxruntime')
  }
}

function validateReference(reference, at, add) {
  if (!isRecord(reference)) {
    add(at + ' must be an object')
    return
  }
  const unknown = unknownKeys(reference, REFERENCE_KEYS)
  if (unknown.length) add(at + ' has unknown field(s): ' + unknown.join(', '))
  for (const key of REFERENCE_KEYS) {
    if (!(key in reference)) add(at + '.' + key + ' is required')
  }
  for (const key of ['runtime', 'version', 'inputSummary', 'resultSummary']) {
    if (key in reference && !nonEmptyString(reference[key]))
      add(at + '.' + key + ' must be a non-empty string')
  }
  const tolerance = reference.tolerance
  const deviation = reference.actualDeviation
  if (!isRecord(tolerance) || Object.keys(tolerance).length === 0) {
    add(at + '.tolerance must be a non-empty object of positive numbers')
  } else {
    for (const [key, limit] of Object.entries(tolerance)) {
      if (!finiteNumber(limit) || limit <= 0) add(at + '.tolerance.' + key + ' must be > 0')
    }
  }
  if (!isRecord(deviation) || Object.keys(deviation).length === 0) {
    add(at + '.actualDeviation must be a non-empty object')
  } else if (isRecord(tolerance)) {
    for (const [key, value] of Object.entries(deviation)) {
      if (!finiteNumber(value) || value < 0) add(at + '.actualDeviation.' + key + ' must be >= 0')
    }
    for (const [key, limit] of Object.entries(tolerance)) {
      const actual = deviation[key]
      if (!finiteNumber(actual)) {
        add(at + '.actualDeviation.' + key + ' is required for tolerance ' + key)
      } else if (finiteNumber(limit) && actual > limit) {
        add(
          at +
            '.actualDeviation.' +
            key +
            ' (' +
            String(actual) +
            ') exceeds tolerance (' +
            String(limit) +
            ')',
        )
      }
    }
  }
}

function main() {
  const args = process.argv.slice(2)
  let file = DEFAULT_FILE
  let requireVerified = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--require-verified') requireVerified = true
    else if (arg === '--file') {
      const value = args[index + 1]
      if (!value) {
        console.error('check-vision-model-evidence: --file needs a path')
        process.exit(2)
      }
      file = path.resolve(value)
      index += 1
    } else {
      console.error('check-vision-model-evidence: unknown argument ' + arg)
      process.exit(2)
    }
  }
  let data
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    console.error(
      'check-vision-model-evidence: cannot read ' + file + ': ' + String(error?.message ?? error),
    )
    process.exit(1)
  }
  const result = validateVisionModelEvidence(data)
  if (!result.ok) {
    for (const error of result.errors) console.error('check-vision-model-evidence: ' + error)
    process.exit(1)
  }
  if (requireVerified && result.verified === 0) {
    console.error(
      'check-vision-model-evidence: --require-verified needs at least one complete verified record',
    )
    process.exit(1)
  }
  console.log(
    'check-vision-model-evidence: OK (' +
      String(data.models.length) +
      ' records, ' +
      String(result.verified) +
      ' verified)',
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
