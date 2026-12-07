// @ts-check
/** Render the addon command declaration into Python and TypeScript projections. */
import fs from 'node:fs'
import path from 'node:path'
import { sourceSha256 } from './source-hash.mjs'

export const SOURCE = 'blender/addon/dsh_blender_bridge/protocol/commands.py'
export const PY_OUTPUT = 'blender/addon/dsh_blender_bridge/generated/commands.py'
export const TS_OUTPUT = 'runtime/catalog/commands.generated.ts'

const GATE_PROPERTIES = {
  polyhaven: 'dshbb_use_polyhaven',
  hyper3d: 'dshbb_use_hyper3d',
  sketchfab: 'dshbb_use_sketchfab',
  polypizza: 'dshbb_use_polypizza',
  hunyuan: 'dshbb_use_hunyuan3d',
}

function read(root, file) {
  try {
    return fs.readFileSync(path.join(root, file), 'utf8')
  } catch (error) {
    throw new Error(
      'commands: cannot read ' +
        file +
        ': ' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    )
  }
}

function callBlocks(source) {
  const start = source.indexOf('REGISTERED_COMMANDS = (')
  const end = source.indexOf('PING_COMMAND = _command(')
  if (start < 0 || end < 0) throw new Error('commands: REGISTERED_COMMANDS block not found')
  const body = source.slice(start, end)
  const blocks = []
  let index = 0
  while (true) {
    const open = body.indexOf('_command(', index)
    if (open < 0) break
    let depth = 1
    let quote = ''
    let escaped = false
    let close = -1
    for (let i = open + '_command('.length; i < body.length; i += 1) {
      const ch = body[i]
      if (quote) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === quote) quote = ''
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        continue
      }
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0) {
          close = i
          break
        }
      }
    }
    if (close < 0) throw new Error('commands: unterminated _command call')
    blocks.push(body.slice(open + '_command('.length, close))
    index = close + 1
  }
  return blocks
}

function splitArgs(text) {
  const args = []
  let current = ''
  let depth = 0
  let quote = ''
  let escaped = false
  for (const ch of text) {
    if (quote) {
      current += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1
      current += ch
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1
      current += ch
    } else if (ch === ',' && depth === 0) {
      args.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) args.push(current.trim())
  return args
}

function literal(text) {
  const value = text.trim()
  if (value === 'True') return true
  if (value === 'False') return false
  if (value === 'None') return null
  if (value.startsWith('"') || value.startsWith("'")) {
    // The declaration only uses plain quoted strings.
    return Function('"use strict"; return (' + value + ')')()
  }
  throw new Error('commands: unsupported literal ' + value)
}

function parseTuple(text) {
  const value = text.trim()
  if (!value.startsWith('(')) throw new Error('commands: expected params tuple, got ' + value)
  const inner = value.slice(1, -1).trim()
  if (!inner) return []
  return splitArgs(inner).map((item) => String(literal(item)))
}

function parse(source) {
  const metaStart = source.indexOf('COMMAND_CATALOG_METADATA = {')
  const metaMatch = /^\}\s*$/m.exec(source.slice(metaStart + 'COMMAND_CATALOG_METADATA = {'.length))
  if (metaStart < 0 || !metaMatch) throw new Error('commands: COMMAND_CATALOG_METADATA not found')
  const metaEnd = metaStart + 'COMMAND_CATALOG_METADATA = {'.length + metaMatch.index
  const metadata = {}
  const metaBody = source.slice(metaStart, metaEnd)
  for (const match of metaBody.matchAll(
    /^\s{4}"([a-z0-9_]+)":\s*\("((?:[^"\\]|\\.)*)",\s*"(read|internal)"\),/gm,
  )) {
    metadata[match[1]] = { d: JSON.parse('"' + match[2] + '"'), access: match[3] }
  }
  const schemaStart = source.indexOf('PARAM_SCHEMA = {')
  const schemaEnd = source.indexOf('\n}\n', schemaStart) + 3
  const paramSchema =
    schemaStart < 0 || schemaEnd < 3
      ? {}
      : JSON.parse(
          source
            .slice(schemaStart + 'PARAM_SCHEMA = '.length, schemaEnd)
            .replace(/\bTrue\b/g, 'true')
            .replace(/\bFalse\b/g, 'false')
            .replace(/\bNone\b/g, 'null')
            // Python allows a trailing comma before }/]; JSON does not.
            .replace(/,\s*([}\]])/g, '$1'),
        )
  const specs = callBlocks(source).map((block) => {
    const args = splitArgs(block)
    const name = String(literal(args[0]))
    let params = []
    let gate = null
    let pauseSafe = null
    let handler = name
    let network = false
    for (const arg of args.slice(1)) {
      const eq = arg.indexOf('=')
      if (eq < 0) {
        params = parseTuple(arg)
        continue
      }
      const key = arg.slice(0, eq).trim()
      const value = literal(arg.slice(eq + 1))
      if (key === 'gate') gate = value
      else if (key === 'pause_safe') pauseSafe = value
      else if (key === 'handler') handler = value
      else if (key === 'network') network = value
      else throw new Error('commands: unknown _command keyword ' + key)
    }
    const info = metadata[name] || { d: '', access: 'read' }
    const schema = paramSchema[name] || {}
    for (const param of params) {
      const rule = schema[param]
      if (
        !rule ||
        (typeof rule.type !== 'string' && !Array.isArray(rule.type)) ||
        typeof rule.required !== 'boolean'
      )
        throw new Error('commands: ' + name + '.' + param + ' needs a {type, required} schema rule')
    }
    for (const key of Object.keys(schema))
      if (!params.includes(key))
        throw new Error('commands: ' + name + '.' + key + ' is not a declared parameter')
    return {
      name,
      params,
      handler,
      gate,
      pauseSafe:
        pauseSafe === null
          ? [
              'ping',
              'describe_node_type',
              'bpy_api_lookup',
              'get_activity_state',
              'get_selection',
              'get_collections',
            ].includes(name)
          : Boolean(pauseSafe),
      network,
      d: info.d,
      access: info.access,
      schema,
    }
  })
  const pingStart = source.indexOf('PING_COMMAND = _command(')
  const pingEnd = source.indexOf('\n', pingStart)
  const pingBlock = source.slice(pingStart + 'PING_COMMAND = _command('.length, pingEnd - 1)
  const pingArgs = splitArgs(pingBlock)
  const ping = {
    name: String(literal(pingArgs[0])),
    params: [],
    handler: 'ping_response',
    gate: null,
    pauseSafe: true,
    network: false,
    d: 'liveness probe',
    access: 'internal',
  }
  return { specs, ping }
}

const pyStr = (value) => JSON.stringify(value)

function pyLiteral(value) {
  if (value === null) return 'None'
  if (value === true) return 'True'
  if (value === false) return 'False'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(pyLiteral).join(', ') + ']'
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .map(([key, item]) => JSON.stringify(key) + ': ' + pyLiteral(item))
        .join(', ') +
      '}'
    )
  throw new Error('commands: unsupported schema value ' + String(value))
}

function tsScalar(value) {
  if (Array.isArray(value)) return '[' + value.map(tsScalar).join(', ') + ']'
  if (typeof value === 'string')
    return "'" + value.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
  return String(value)
}

function tsSchema(schema) {
  const entries = Object.entries(schema || {})
  if (!entries.length) return '{}'
  const inner = entries.map(([name, rule]) => {
    const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : "'" + name + "'"
    const fields = Object.entries(rule).map(([field, value]) => field + ': ' + tsScalar(value))
    return '      ' + key + ': { ' + fields.join(', ') + ' },'
  })
  return '{\n' + inner.join('\n') + '\n    }'
}

export async function render(root) {
  const raw = read(root, SOURCE)
  const source = raw.replace(/\r\n/g, '\n')
  const { specs, ping } = parse(source)
  const registered = specs
  const wire = [...registered, ping]
  const counts = {
    registered: 25,
    wire: 26,
  }
  if (registered.length !== counts.registered)
    throw new Error('commands: expected 25 registered commands, got ' + registered.length)
  if (wire.length !== counts.wire)
    throw new Error('commands: expected 26 wire commands, got ' + wire.length)

  const specBody = (spec) =>
    'CommandSpec(name=' +
    pyStr(spec.name) +
    ', params=' +
    (spec.params.length ? '(' + spec.params.map(pyStr).join(', ') + ',)' : '()') +
    ', handler=' +
    pyStr(spec.handler) +
    ', gate=' +
    (spec.gate ? pyStr(spec.gate) : 'None') +
    ', pause_safe=' +
    (spec.pauseSafe ? 'True' : 'False') +
    ', network=' +
    (spec.network ? 'True' : 'False') +
    ', d=' +
    pyStr(spec.d) +
    ', access=' +
    pyStr(spec.access) +
    ', schema=' +
    pyLiteral(spec.schema || {}) +
    ')'

  const groups = ['base', 'polyhaven', 'hyper3d', 'sketchfab', 'polypizza', 'hunyuan']
  const groupLines = groups.map((group) => {
    const names = registered
      .filter((spec) => (group === 'base' ? !spec.gate : spec.gate === group))
      .map((spec) => pyStr(spec.name))
    return '    (' + pyStr(group) + ', (' + names.join(', ') + (names.length ? ',' : '') + ')),'
  })
  const pauseNames = wire.filter((spec) => spec.pauseSafe).map((spec) => pyStr(spec.name))

  const python = [
    '# AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '# Source: ' + SOURCE,
    '# Regenerate: node scripts/gen.mjs',
    '# source-sha256: ' + sourceSha256(source),
    '',
    '"""Generated single command declaration for the add-on wire surface."""',
    '',
    'from ..protocol.commands import CommandSpec',
    '',
    'REGISTERED_COMMAND_COUNT = 25',
    'WIRE_COMMAND_COUNT = 26',
    'GROUP_ORDER = (' + groups.map((group) => pyStr(group)).join(', ') + ',)',
    '',
    'GATE_PROPERTIES = {',
    ...Object.entries(GATE_PROPERTIES).map(
      ([key, value]) => '    ' + pyStr(key) + ': ' + pyStr(value) + ',',
    ),
    '}',
    '',
    'REGISTERED_COMMANDS = (',
    ...registered.map((spec) => '    ' + specBody(spec) + ','),
    ')',
    '',
    'PING_COMMAND = ' + specBody(ping),
    '',
    'WIRE_COMMANDS = REGISTERED_COMMANDS + (PING_COMMAND,)',
    'COMMAND_SPECS = {spec.name: spec for spec in REGISTERED_COMMANDS}',
    'WIRE_SPECS = {spec.name: spec for spec in WIRE_COMMANDS}',
    'COMMAND_NAMES = tuple(spec.name for spec in REGISTERED_COMMANDS)',
    'COMMAND_GROUPS = (',
    ...groupLines,
    ')',
    'GATED_COMMAND_GROUPS = frozenset(GROUP_ORDER[1:])',
    'PAUSE_SAFE_EXTRA = frozenset((' +
      pauseNames.join(', ') +
      (pauseNames.length ? ',' : '') +
      '))',
    'PAUSE_SAFE_COMMANDS = PAUSE_SAFE_EXTRA',
    '',
    '',
    'def wire_spec_rows():',
    '    return [',
    '        {',
    '            "name": spec.name,',
    '            "params": list(spec.params),',
    '            "gate": spec.gate,',
    '            "pause_safe": spec.pause_safe,',
    '            "network": spec.network,',
    '        }',
    '        for spec in WIRE_COMMANDS',
    '    ]',
    '',
    '',
    'def command_spec(name):',
    '    return WIRE_SPECS.get(name)',
    '',
    '',
    'def gate_property(spec):',
    '    return GATE_PROPERTIES.get(spec.gate) if spec and spec.gate else None',
    '',
    '',
    'def command_requires_network(name):',
    '    spec = WIRE_SPECS.get(name)',
    '    return bool(spec and spec.network)',
    '',
  ].join('\n')

  const tsEntries = registered.map((spec) => {
    const gate = spec.gate ? "'" + GATE_PROPERTIES[spec.gate] + "'" : 'null'
    return (
      '  ' +
      spec.name +
      ": {\n    d: '" +
      spec.d.replace(/\\/g, '\\\\').replace(/'/g, "\\'") +
      "',\n    gate: " +
      gate +
      ",\n    access: '" +
      spec.access +
      "',\n    schema: " +
      tsSchema(spec.schema) +
      ',\n  },'
    )
  })
  const ts = [
    '// AUTO-GENERATED FILE — generated by scripts/gen.mjs; do not edit.',
    '// Source: ' + SOURCE,
    '// Regenerate: node scripts/gen.mjs',
    '// source-sha256: ' + sourceSha256(source),
    '',
    'export interface CommandCatalogEntry {',
    '  d: string',
    '  gate: string | null',
    "  access: 'read' | 'internal'",
    '  schema: Record<string, unknown>',
    '}',
    '',
    'export const COMMAND_CATALOG: Record<string, CommandCatalogEntry> = {',
    ...tsEntries,
    '}',
    '',
    'export const COMMAND_CATALOG_OMISSIONS: readonly string[] = []',
    '',
  ].join('\n')

  return {
    files: [
      { file: PY_OUTPUT, content: python },
      { file: TS_OUTPUT, content: ts },
    ],
  }
}
