// @ts-check
/**
 * Render the Tripo v3 manifest projection (single source of truth).
 *
 * Source: contracts/source/tripo.json
 * Output: runtime/tripo/capabilities.generated.ts
 *
 * The generator validates structure and provenance so that a malformed source
 * fails generation instead of silently producing an unusable runtime table.
 */
import fs from 'node:fs'
import path from 'node:path'
import * as prettier from 'prettier'
import { sourceSha256 } from './source-hash.mjs'

export const SOURCE = 'contracts/source/tripo.json'
export const TS_OUTPUT = 'runtime/tripo/capabilities.generated.ts'

const RETRY_CLASSES = ['billable-submit', 'safe-read', 'token-upload']
const CATEGORIES = {
  'async-task': 20,
  'mask-session': 4,
  'task-query': 2,
  'file-upload': 2,
  account: 2,
}
const METHODS = ['GET', 'POST']

const fail = (message) => {
  throw new Error('tripo: ' + message)
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function readSource(root) {
  const file = path.join(root, SOURCE)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    fail('cannot read ' + SOURCE + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  let config
  try {
    config = JSON.parse(raw)
  } catch (error) {
    fail(SOURCE + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error)))
  }
  return { raw, config }
}

function assertPath(value, at) {
  if (!isNonEmptyString(value)) fail(at + ' must be a non-empty string')
  if (!value.startsWith('/')) fail(at + ' must start with /')
  if (value.includes('//') || /\s/.test(value) || value.includes('?') || value.includes('#'))
    fail(at + ' contains invalid characters')
  if (value.split('/').includes('..')) fail(at + ' must not contain ..')
  const placeholders = [...value.matchAll(/\{([^}]*)\}/g)]
  for (const match of placeholders) {
    if (!/^[a-z_][a-z0-9_]*$/.test(match[1])) fail(at + ' has an invalid path placeholder')
  }
  const stripped = value.replace(/\{[a-z_][a-z0-9_]*\}/g, 'param')
  if (!/^\/[a-z0-9][a-z0-9._/-]*$/i.test(stripped)) fail(at + ' is not a valid API path')
}

function assertStringArray(value, at, { nonEmpty = false } = {}) {
  if (!Array.isArray(value)) fail(at + ' must be an array')
  if (nonEmpty && value.length === 0) fail(at + ' must not be empty')
  if (value.some((entry) => !isNonEmptyString(entry))) fail(at + ' must contain non-empty strings')
  if (new Set(value).size !== value.length) fail(at + ' must not contain duplicates')
}

export function validateConfig(config) {
  if (!isRecord(config)) fail('top level must be an object')
  if (config.schemaVersion !== 1) fail('schemaVersion must be 1')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(config.docsAsOf || '')))
    fail('docsAsOf must be an ISO date (YYYY-MM-DD)')
  if (!isNonEmptyString(config.baseUrl) || !config.baseUrl.startsWith('https://'))
    fail('baseUrl must be an https URL')

  if (!Array.isArray(config.sources) || config.sources.length === 0)
    fail('sources must be a non-empty array')
  const sourceUrls = new Set()
  for (const [index, source] of config.sources.entries()) {
    const at = `sources[${index}]`
    if (!isRecord(source)) fail(at + ' must be an object')
    if (!isNonEmptyString(source.id)) fail(at + '.id must be a non-empty string')
    if (!isNonEmptyString(source.title)) fail(at + '.title must be a non-empty string')
    if (!isNonEmptyString(source.url) || !source.url.startsWith('https://'))
      fail(at + '.url must be an https URL')
    if (sourceUrls.has(source.url)) fail(at + '.url duplicates another source')
    sourceUrls.add(source.url)
  }

  if (!Array.isArray(config.operations) || config.operations.length === 0)
    fail('operations must be a non-empty array')
  const operationIds = new Set()
  const methodPaths = new Set()
  const categoryCounts = new Map()
  const capabilityIds = new Set()
  for (const [index, op] of config.operations.entries()) {
    const at = `operations[${index}]`
    if (!isRecord(op)) fail(at + ' must be an object')
    if (!isNonEmptyString(op.id)) fail(at + '.id must be a non-empty string')
    if (operationIds.has(op.id)) fail(at + '.id duplicates ' + op.id)
    operationIds.add(op.id)
    if (!isNonEmptyString(op.group)) fail(at + '.group must be a non-empty string')
    if (!isNonEmptyString(op.entry)) fail(at + '.entry must be a non-empty string')
    if (!METHODS.includes(op.method)) fail(at + '.method must be GET or POST')
    assertPath(op.path, at + '.path')
    const methodPath = op.method + ' ' + op.path
    if (methodPaths.has(methodPath)) fail(at + ' duplicates ' + methodPath)
    methodPaths.add(methodPath)
    if (!RETRY_CLASSES.includes(op.retryClass))
      fail(at + '.retryClass must be one of ' + RETRY_CLASSES.join(', '))
    if (!isNonEmptyString(op.category) || !(op.category in CATEGORIES))
      fail(at + '.category must be one of ' + Object.keys(CATEGORIES).join(', '))
    categoryCounts.set(op.category, (categoryCounts.get(op.category) || 0) + 1)
    if (op.taskCapability !== null && !isNonEmptyString(op.taskCapability))
      fail(at + '.taskCapability must be a string or null')
    if (op.taskCapability) {
      if (capabilityIds.has(op.taskCapability))
        fail(at + '.taskCapability duplicates ' + op.taskCapability)
      capabilityIds.add(op.taskCapability)
    }
    assertStringArray(op.sourceUrls, at + '.sourceUrls', { nonEmpty: true })
    for (const url of op.sourceUrls) {
      if (!sourceUrls.has(url)) fail(at + '.sourceUrls references unknown source ' + url)
    }
    if (op.taskCapability === null && op.entry === 'submit')
      fail(at + ' has entry submit but no taskCapability')
  }
  for (const [category, expected] of Object.entries(CATEGORIES)) {
    const actual = categoryCounts.get(category) || 0
    if (actual !== expected)
      fail(`category ${category} must have ${expected} operations, got ${actual}`)
  }
  if (config.operations.length !== 30)
    fail(`operations must have exactly 30 entries, got ${config.operations.length}`)

  if (config.models !== undefined) {
    if (!Array.isArray(config.models)) fail('models must be an array')
    const modelIds = new Set()
    for (const [index, model] of config.models.entries()) {
      const at = `models[${index}]`
      if (!isRecord(model)) fail(at + ' must be an object')
      if (!isNonEmptyString(model.id)) fail(at + '.id must be a non-empty string')
      if (modelIds.has(model.id)) fail(at + '.id duplicates ' + model.id)
      modelIds.add(model.id)
      if (typeof model.selectable !== 'boolean') fail(at + '.selectable must be boolean')
      if (!isNonEmptyString(model.billing)) fail(at + '.billing must be a non-empty string')
      assertStringArray(model.sourceUrls, at + '.sourceUrls', { nonEmpty: true })
      for (const url of model.sourceUrls) {
        if (!sourceUrls.has(url)) fail(at + '.sourceUrls references unknown source ' + url)
      }
    }
  }

  if (config.capabilities !== undefined) {
    if (!Array.isArray(config.capabilities)) fail('capabilities must be an array')
    const seen = new Set()
    for (const [index, cap] of config.capabilities.entries()) {
      const at = `capabilities[${index}]`
      if (!isRecord(cap)) fail(at + ' must be an object')
      if (!isNonEmptyString(cap.id)) fail(at + '.id must be a non-empty string')
      if (seen.has(cap.id)) fail(at + '.id duplicates ' + cap.id)
      seen.add(cap.id)
      if (!capabilityIds.has(cap.id)) fail(at + '.id has no matching operation taskCapability')
      for (const key of ['inputPolicy', 'outcome', 'validation', 'billing']) {
        if (!isRecord(cap[key])) fail(at + '.' + key + ' must be an object')
      }
      assertStringArray(cap.sourceUrls, at + '.sourceUrls', { nonEmpty: true })
      for (const url of cap.sourceUrls) {
        if (!sourceUrls.has(url)) fail(at + '.sourceUrls references unknown source ' + url)
      }
    }
    // Families are authored incrementally; every declared capability must map
    // to an operation, while coverage of all 20 is asserted by tests.
  }
}

function renderTs(config, hash) {
  const capabilityIds = config.operations
    .map((op) => op.taskCapability)
    .filter((id) => typeof id === 'string')
  const operationIds = config.operations.map((op) => op.id)
  const modelIds = (config.models || []).map((model) => model.id)
  const quote = (value) => JSON.stringify(value)
  return [
    '// AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '// Source: ' + SOURCE,
    '// Regenerate: node scripts/gen.mjs',
    '// source-sha256: ' + hash,
    '',
    'export const TRIPO_SOURCE_PATH = ' + quote(SOURCE),
    'export const TRIPO_SOURCE_SHA256 = ' + quote(hash),
    'export const TRIPO_DOCS_AS_OF = ' + quote(config.docsAsOf),
    'export const TRIPO_BASE_URL = ' + quote(config.baseUrl),
    '',
    'export const TRIPO_CAPABILITY_IDS = [' + capabilityIds.map(quote).join(', ') + '] as const',
    'export type TripoCapabilityId = (typeof TRIPO_CAPABILITY_IDS)[number]',
    'export const TRIPO_OPERATION_IDS = [' + operationIds.map(quote).join(', ') + '] as const',
    'export const TRIPO_MODEL_IDS = [' + modelIds.map(quote).join(', ') + '] as const',
    '',
    'export const TRIPO_MANIFEST = ' + JSON.stringify(config, null, 2) + ' as const',
    '',
  ].join('\n')
}

async function prettierOptions(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, '.prettierrc.json'), 'utf8'))
  } catch {
    return {}
  }
}

export async function render(root) {
  const { raw, config } = readSource(root)
  validateConfig(config)
  const hash = sourceSha256(raw)
  const options = await prettierOptions(root)
  const ts = await prettier.format(renderTs(config, hash), {
    ...options,
    parser: 'typescript',
    filepath: path.join(root, TS_OUTPUT),
  })
  return { files: [{ file: TS_OUTPUT, content: ts }] }
}
