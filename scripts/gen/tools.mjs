// @ts-check
/**
 * scripts/gen/tools.mjs — render shared/protocol/tool-surface.generated.ts from
 * contracts/source/tools.json (the six model tools and their action sets).
 */
import fs from 'node:fs'
import path from 'node:path'
import * as prettier from 'prettier'
import { sourceSha256 } from './source-hash.mjs'
import { loadModeling, modelingProvenance, tsConst } from './modeling.mjs'

export const SOURCE = 'contracts/source/tools.json'
export const OUTPUT = 'shared/protocol/tool-surface.generated.ts'
const ERRORS = 'contracts/source/errors.json'
const CATALOG = 'contracts/source/catalog.json'

const fail = (message) => {
  throw new Error('tools: ' + message)
}

function readJson(root, file) {
  let raw
  try {
    raw = fs.readFileSync(path.join(root, file), 'utf8')
  } catch (error) {
    fail('cannot read ' + file + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  try {
    return { raw, config: JSON.parse(raw) }
  } catch (error) {
    fail(file + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error)))
  }
}

function validate(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config))
    fail('top level must be an object')
  if (config.version !== 1) fail('version must be 1')
  if (!Array.isArray(config.tools) || config.tools.length === 0)
    fail('tools must be a non-empty array')
  if (!config.failure || typeof config.failure !== 'object')
    fail('failure must be an object schema')
  const names = new Set()
  for (const [index, tool] of config.tools.entries()) {
    const at = 'tools[' + index + ']'
    if (!tool || typeof tool !== 'object' || Array.isArray(tool)) fail(at + ' must be an object')
    if (typeof tool.name !== 'string' || !tool.name) fail(at + ': name must be a non-empty string')
    if (names.has(tool.name)) fail(at + ': duplicate tool ' + tool.name)
    names.add(tool.name)
    if (!Array.isArray(tool.actions)) fail(at + ': actions must be an array')
    const actions = new Set()
    for (const action of tool.actions) {
      if (typeof action !== 'string' || !action)
        fail(at + ': actions entries must be non-empty strings')
      if (actions.has(action)) fail(at + ': duplicate action ' + action)
      actions.add(action)
    }
    if (tool.opSubactions !== undefined) {
      if (typeof tool.opSubactions !== 'object' || Array.isArray(tool.opSubactions))
        fail(at + ': opSubactions must be an object')
      for (const key of Object.keys(tool.opSubactions)) {
        if (key !== 'loop' && key !== 'opt' && key !== 'preset')
          fail(at + ': opSubactions only allows loop/opt/preset, got ' + key)
        const values = tool.opSubactions[key]
        if (!Array.isArray(values) || values.length === 0)
          fail(at + ': opSubactions.' + key + ' must be a non-empty array')
        for (const op of values) {
          if (typeof op !== 'string' || !op)
            fail(at + ': opSubactions.' + key + ' entries must be non-empty strings')
        }
      }
    }
    if (!tool.parameters || typeof tool.parameters !== 'object' || Array.isArray(tool.parameters))
      fail(at + ': parameters must be an object')
    if (!tool.output || typeof tool.output !== 'object' || Array.isArray(tool.output))
      fail(at + ': output must be an object')
    if (!tool.output.success || typeof tool.output.success !== 'object')
      fail(at + ': output.success must be an object schema')
    const success = /** @type {Record<string, any>} */ (tool.output.success)
    /** Success alternatives: a single object shape or a oneOf of object shapes. */
    const branches = Array.isArray(success.oneOf) ? success.oneOf : [success]
    if (!Array.isArray(branches) || (Array.isArray(success.oneOf) && branches.length < 2))
      fail(at + ': output.success.oneOf must have at least two branches')
    const envelopes = branches.filter(
      (branch) =>
        branch && typeof branch === 'object' && branch.properties && branch.properties.envelope,
    )
    if (tool.name !== 'blender_op' && envelopes.length > 0)
      fail(at + ': only blender_op may declare a success envelope')
    for (const branch of branches) {
      if (
        !branch ||
        typeof branch !== 'object' ||
        branch.type !== 'object' ||
        branch.additionalProperties !== false
      )
        fail(at + ': each success branch must be a closed object schema')
      if (!branch.properties || !branch.properties.text || branch.properties.text.required !== true)
        fail(at + ': each success branch must require text')
    }
    if (tool.name === 'blender_op') {
      if (envelopes.length !== 1)
        fail(at + ': blender_op success must have exactly one receipt-bearing branch')
      const receipt = /** @type {Record<string, any>} */ (envelopes[0])
      if (receipt.properties.envelope.required !== true)
        fail(at + ': the receipt-bearing branch must require envelope')
      const envelope = receipt.properties.envelope
      const contract = envelope.properties && envelope.properties.contract
      if (!contract || contract.const !== 'receipt.v2')
        fail(at + ': the receipt envelope must declare contract const receipt.v2')
      if (envelope.properties.ok !== undefined)
        fail(at + ': a success receipt must not declare envelope.ok')
      if (branches.length !== 2)
        fail(at + ': blender_op success must be text-only + receipt-bearing')
    } else if (Array.isArray(success.oneOf)) {
      fail(at + ': only blender_op may use a oneOf success')
    }
  }
}

/** Keep the generated file small: the 63 failure codes appear exactly once. */
function failureSchema(config, codes) {
  const schema = JSON.parse(JSON.stringify(config.failure))
  const envelope = schema.properties && schema.properties.envelope
  if (!envelope || !envelope.properties || !envelope.properties.code)
    fail('failure schema must declare properties.envelope.properties.code')
  envelope.properties.code.enum = codes
  return schema
}

function catalogOps(root) {
  const { config } = readJson(root, CATALOG)
  const ops = []
  for (const family of config.families || []) {
    for (const op of family.opOrder || []) ops.push((family.prefix || '') + op)
  }
  if (!ops.length) fail('catalog has no opOrder entries')
  return ops
}

/** Gateway-local catalog aliases are not PLAN_CATALOG entries but are real public op values. */
const GATEWAY_META_OPS = ['catalog', 'catalog_help', 'help_all']

/** Public catalog names + meta ops union the fixed loop/opt/preset subactions. */
function opEnum(tool, ops) {
  const union = [...new Set([...ops, ...GATEWAY_META_OPS])]
  for (const values of Object.values(tool.opSubactions || {})) {
    for (const op of values) if (!union.includes(op)) union.push(op)
  }
  return union
}

/** Expand the one shared closed AttachmentRef definition into each success output branch. */
function expandRefs(value, attachmentRef) {
  if (Array.isArray(value)) return value.map((v) => expandRefs(v, attachmentRef))
  if (!value || typeof value !== 'object') return value
  if (value.$ref !== undefined) {
    if (value.$ref !== 'AttachmentRef' || !attachmentRef)
      fail('unknown schema $ref ' + String(value.$ref))
    return JSON.parse(JSON.stringify(attachmentRef))
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, expandRefs(v, attachmentRef)]),
  )
}

function expandConfig(config) {
  return {
    ...config,
    tools: config.tools.map((tool) => ({
      ...tool,
      parameters: expandRefs(tool.parameters, config.attachmentRef),
      output: { ...tool.output, success: expandRefs(tool.output.success, config.attachmentRef) },
    })),
  }
}

export function errorCodes(root) {
  const { config } = readJson(root, ERRORS)
  const codes = (config.codes || []).map((entry) => entry.code)
  if (!codes.length) fail(ERRORS + ' has no codes')
  return codes
}

const quote = (value) => JSON.stringify(value)

function renderCode(config, hash, ops, codes, modeling) {
  const names = config.tools.map((tool) => tool.name)
  const params = {}
  const outputs = {}
  for (const tool of config.tools) {
    const toolParams = JSON.parse(JSON.stringify(tool.parameters))
    if (tool.actions.length > 0) {
      const action =
        toolParams.action && typeof toolParams.action === 'object'
          ? toolParams.action
          : { type: 'string' }
      action.enum = tool.actions
      toolParams.action = action
    } else {
      delete toolParams.action
    }
    if (tool.name === 'blender_op') {
      if (!toolParams.op) fail('blender_op must declare an op parameter')
      toolParams.op.enum = opEnum(tool, ops)
    }
    params[tool.name] = toolParams
    outputs[tool.name] = { oneOf: [tool.output.success, failureSchema(config, codes)] }
  }
  const lines = [
    '// AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '// Source: ' + SOURCE,
    '// Regenerate: node scripts/gen.mjs',
    '// source-sha256: ' + hash,
    "import type { ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'",
    '',
    '/**',
    ' * Public tool surface: names, actions, parameter schemas and success/failure',
    ' * output unions. defineTool compiles these specs; the runtime never carries a',
    ' * second raw-JSON-Schema copy.',
    ' */',
    'export const TOOL_NAMES = [' + names.map(quote).join(', ') + '] as const',
    '',
    'export type ToolName = (typeof TOOL_NAMES)[number]',
    '',
    'export const TOOL_SCHEMA_VERSION = ' + quote('v1') + ' as const',
    '',
    'export const TOOL_ACTION_SETS: Record<ToolName, readonly string[]> = {',
    ...config.tools.map(
      (tool) => '  ' + quote(tool.name) + ': [' + tool.actions.map(quote).join(', ') + '],',
    ),
    '}',
    '',
    'export const TOOL_OP_PLAN_OPS: readonly string[] = ' +
      JSON.stringify([...new Set([...ops, ...GATEWAY_META_OPS])]) +
      ' as const',
    '',
    "export const TOOL_OP_SUBACTIONS: Readonly<Record<'loop' | 'opt' | 'preset', readonly string[]>> = " +
      JSON.stringify(
        config.tools.find((tool) => tool.name === 'blender_op')?.opSubactions || {},
        null,
        2,
      ) +
      ' as const',
    '',
    'export const TOOL_PARAM_SCHEMAS = ' +
      JSON.stringify(params, null, 2) +
      ' as const satisfies Record<ToolName, ParameterSchemaSpec>',
    '',
    'export const TOOL_OUTPUT_SCHEMAS = ' +
      JSON.stringify(outputs, null, 2) +
      ' as const satisfies Record<ToolName, ValueSchemaSpec>',
    '',
  ]
  if (modeling.actions.length) {
    lines.push(
      ...modelingProvenance(modeling, '//'),
      '',
      tsConst('MODELING_ACTION_ENUM', modeling.enum),
      '',
      tsConst('MODELING_ACTION_SCHEMAS', modeling.schemas),
      '',
      tsConst('MODELING_ACTION_VALIDATION', modeling.validation),
      '',
      tsConst('MODELING_ERROR_CATALOG', modeling.errorCatalog),
      '',
      tsConst('MODELING_ACTION_DESCRIPTORS', modeling.catalog),
      '',
    )
  }
  return lines.join('\n')
}

async function prettierOptions(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, '.prettierrc.json'), 'utf8'))
  } catch {
    return {}
  }
}

export async function render(root, modeling = loadModeling(root, new Set(errorCodes(root)))) {
  const { raw, config: sourceConfig } = readJson(root, SOURCE)
  const config = expandConfig(sourceConfig)
  validate(config)
  const hash = sourceSha256(raw)
  const ops = catalogOps(root)
  const codes = errorCodes(root)
  const options = await prettierOptions(root)
  const content = await prettier.format(renderCode(config, hash, ops, codes, modeling), {
    ...options,
    parser: 'typescript',
    filepath: path.join(root, OUTPUT),
  })
  return { files: [{ file: OUTPUT, content }], tools: config.tools.length }
}
