import { readFile } from 'node:fs/promises'
import { text as readStream } from 'node:stream/consumers'
import {
  ToolArgsError,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ToolDefinition,
} from '@deepseek-ai/dsh-tools'

export function resolveTool(tools: Map<string, ToolDefinition>, name: string): ToolDefinition {
  const tool = tools.get(name) ?? tools.get('blender_' + name)
  if (!tool) throw new Error('Unknown tool: ' + name)
  return tool
}

function typeNames(schema: JsonSchemaNode): string[] {
  return schema.oneOf?.flatMap(typeNames) ?? [schema.type ?? 'json']
}

export function toolHelp(tool: ToolDefinition): string {
  const schema: JsonSchemaNode = tool.parameters
  return [
    tool.name,
    tool.description,
    ...Object.entries(schema.properties ?? {}).map(
      ([name, prop]) =>
        '  --' +
        name +
        ' <' +
        typeNames(prop).join('|') +
        '>' +
        (schema.required?.includes(name) ? ' (required)' : '') +
        '  ' +
        (prop.description ?? ''),
    ),
  ].join('\n')
}

function parseValue(value: string, schema: JsonSchemaNode): unknown {
  const types = typeNames(schema)
  if (types.includes('boolean') && (value === 'true' || value === 'false')) return value === 'true'
  if (types.includes('string')) return value
  if (types.includes('integer') || types.includes('number')) {
    if (
      /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) &&
      Number.isFinite(Number(value))
    )
      return Number(value)
    return value // The host validator supplies the type diagnostic.
  }
  if (types.includes('boolean')) return value
  return JSON.parse(value)
}

function takeValue(inline: string | undefined, tokens: string[], flag: string): string {
  if (inline !== undefined) return inline
  if (!tokens.length || tokens[0].startsWith('--')) throw new Error('Missing value for --' + flag)
  return tokens.shift()!
}

function splitFlag(token: string): [string, string | undefined] {
  if (!token.startsWith('--')) throw new Error('Unexpected argument: ' + token)
  const at = token.indexOf('=')
  return at < 0 ? [token.slice(2), undefined] : [token.slice(2, at), token.slice(at + 1)]
}

export function globalOptions(argv: string[]) {
  const tokens = [...argv],
    rest: string[] = []
  let json = false,
    noStart = false,
    outDir: string | undefined
  while (tokens.length) {
    const token = tokens.shift()!
    if (token === '--json') json = true
    else if (token === '--no-start') noStart = true
    else if (token === '--out-dir' || token.startsWith('--out-dir='))
      outDir = takeValue(splitFlag(token)[1], tokens, 'out-dir')
    else rest.push(token)
  }
  return { json, noStart, outDir, rest }
}

async function readInput(file: string): Promise<string> {
  return file === '-' ? readStream(process.stdin) : readFile(file, 'utf8')
}

export async function parseToolArgs(tool: ToolDefinition, argv: string[], read = readInput) {
  const schema: JsonSchemaNode = tool.parameters
  const props = schema.properties ?? {}
  const flags: Record<string, unknown> = Object.create(null)
  let inputFile: string | undefined
  const tokens = [...argv]
  while (tokens.length) {
    const [flag, inline] = splitFlag(tokens.shift()!)
    if (flag === 'input') {
      inputFile = takeValue(inline, tokens, flag)
      continue
    }
    const negative = flag.startsWith('no-')
    const key = negative ? flag.slice(3) : flag
    if (!Object.hasOwn(props, key)) throw new Error('Unknown flag: --' + flag)
    const types = typeNames(props[key])
    if (negative) {
      if (!types.includes('boolean') || inline !== undefined)
        throw new Error('Invalid flag: --' + flag)
      flags[key] = false
    } else if (
      types.includes('boolean') &&
      inline === undefined &&
      (!tokens.length || tokens[0].startsWith('--'))
    )
      flags[key] = true
    else flags[key] = parseValue(takeValue(inline, tokens, flag), props[key])
  }
  const input: unknown =
    inputFile === undefined ? {} : JSON.parse((await read(inputFile)).replace(/^\uFEFF/, ''))
  const args: unknown =
    input && typeof input === 'object' && !Array.isArray(input) ? { ...input, ...flags } : input
  return validateToolArgs(tool, args)
}

export function toolInputSchema(tool: ToolDefinition): JsonSchemaNode {
  return { ...tool.parameters, additionalProperties: false }
}

export function validateToolArgs(tool: ToolDefinition, args: unknown) {
  const violations = validateJsonSchemaValue(toolInputSchema(tool), args, '')
  if (violations.length) throw new ToolArgsError(violations)
  return args
}
