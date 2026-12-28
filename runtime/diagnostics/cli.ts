#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CollectIoError, runCollect } from './collect.js'
import { formatCollectHuman, formatSummaryHuman, formatTraceHuman } from './format.js'
import {
  COLLECT_PER_FILE_MAX_BYTES,
  COLLECT_TOTAL_MAX_BYTES,
  RAW_TAIL_BYTES,
  SUMMARY_TAIL_BYTES,
  SUMMARY_TAIL_EVENTS,
  TRACE_DEFAULT_LIMIT,
  TRACE_MAX_LIMIT,
} from './policy.js'
import { resolveHome } from '../home.js'
import { runSummary } from './summary.js'
import { runTrace } from './trace.js'

export interface CliEnv {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  homedir?: string
  cwd?: string
}

interface ParsedArgs {
  command?: string
  positionals: string[]
  home?: string
  out?: string
  limit?: string
  json: boolean
  help: boolean
  error?: string
}

const TRACE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const URL_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//

function helpText(): string {
  return (
    [
      'dsh-blender diagnostics CLI (offline, read-only, no network)',
      '',
      'Usage:',
      '  diagnostics summary [--home <profile-home>] [--json]',
      '  diagnostics trace <id> [--home <profile-home>] [--limit <1..5000>] [--json]',
      '  diagnostics collect [--home <profile-home>] --out <dir> [--json]',
      '  diagnostics --help',
      '',
      'Commands:',
      '  summary        Offline snapshot: log paths, recent problems, queue summary, raw bootstrap tails',
      '  trace <id>     Merge Host/Gateway/addon/job/trajectory events matching a requestId/addonRequestId/jobId',
      '  collect        Write a bounded redacted evidence pack + manifest.json to a local --out directory',
      '',
      'Options:',
      '  --home <dir>   Profile home directory (default: resolved from DSH_BLENDER_HOME/DSH_HOME/~/.dsh)',
      '  --out <dir>    Local output directory for collect (required; URLs/network targets rejected)',
      '  --limit <n>    Maximum trace events to print, 1..5000 (default 500)',
      '  --json         Print machine-readable JSON',
      '  --help         Show this help and exit 0',
      '',
      `Limits: collectPerFileMaxBytes=${COLLECT_PER_FILE_MAX_BYTES} collectTotalMaxBytes=${COLLECT_TOTAL_MAX_BYTES} summaryTailEvents=${SUMMARY_TAIL_EVENTS} summaryTailBytes=${SUMMARY_TAIL_BYTES} rawTailBytes=${RAW_TAIL_BYTES}`,
      'Exit codes: 0 success; 1 command I/O failure; 2 invalid arguments or home',
      'Offline only: never probes ports, never calls the Gateway, never sends telemetry or network requests.',
    ].join('\n') + '\n'
  )
}

function parseValue(args: string[], index: number): { value?: string; next: number } {
  const token = args[index]
  const eq = token.indexOf('=')
  if (eq >= 0) return { value: token.slice(eq + 1), next: index + 1 }
  const value = args[index + 1]
  if (value === undefined) return { next: index + 1 }
  return { value, next: index + 2 }
}

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = { positionals: [], json: false, help: false }
  for (let i = 0; i < args.length;) {
    const token = args[i]
    if (token === '--help' || token === '-h') {
      parsed.help = true
      i++
      continue
    }
    if (token === '--json') {
      parsed.json = true
      i++
      continue
    }
    if (token.startsWith('--')) {
      const name = token.includes('=') ? token.slice(0, token.indexOf('=')) : token
      if (!['--home', '--out', '--limit'].includes(name)) {
        return { ...parsed, error: `unknown option: ${name}` }
      }
      const { value, next } = parseValue(args, i)
      if (value === undefined || value === '')
        return { ...parsed, error: `${name} requires a value` }
      if (name === '--home') parsed.home = value
      else if (name === '--out') parsed.out = value
      else parsed.limit = value
      i = next
      continue
    }
    if (token.startsWith('-')) return { ...parsed, error: `unknown option: ${token}` }
    parsed.positionals.push(token)
    i++
  }
  parsed.command = parsed.positionals.shift()
  return parsed
}

function validateCommon(parsed: ParsedArgs): string | undefined {
  if (!parsed.command) return 'missing command (expected summary, trace <id>, or collect)'
  if (!['summary', 'trace', 'collect'].includes(parsed.command)) {
    return `unknown command: ${parsed.command}`
  }
  return undefined
}

function validateForCommand(parsed: ParsedArgs): string | undefined {
  const extra = parsed.positionals.length
  if (parsed.command === 'summary') {
    if (extra > 0) return `summary does not accept arguments: ${parsed.positionals.join(' ')}`
    if (parsed.out !== undefined) return 'summary does not accept --out'
    if (parsed.limit !== undefined) return 'summary does not accept --limit'
    return undefined
  }
  if (parsed.command === 'trace') {
    if (extra !== 1) return 'trace requires exactly one <id> argument'
    const id = parsed.positionals[0]
    if (!TRACE_ID_RE.test(id)) return 'trace id must be 1..128 characters matching [A-Za-z0-9._:-]'
    if (parsed.out !== undefined) return 'trace does not accept --out'
    if (parsed.limit !== undefined) {
      const n = Number(parsed.limit)
      if (!Number.isInteger(n) || n < 1 || n > TRACE_MAX_LIMIT) {
        return `--limit must be an integer between 1 and ${TRACE_MAX_LIMIT}`
      }
    }
    return undefined
  }
  if (extra > 0)
    return `collect does not accept positional arguments: ${parsed.positionals.join(' ')}`
  if (parsed.limit !== undefined) return 'collect does not accept --limit'
  if (parsed.out === undefined) return 'collect requires --out <dir>'
  if (URL_RE.test(parsed.out))
    return 'collect --out must be a local directory, not a URL/network target'
  return undefined
}

function resolveAndValidateHome(
  parsed: ParsedArgs,
  cliEnv: CliEnv,
): { home?: string; error?: string } {
  const env = cliEnv.env ?? process.env
  const cwd = cliEnv.cwd ?? process.cwd()
  const resolved = parsed.home
    ? path.resolve(cwd, parsed.home)
    : resolveHome(env as NodeJS.ProcessEnv, cliEnv.homedir ?? os.homedir()).home
  try {
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) return { error: `home is not a directory: ${resolved}` }
  } catch {
    return { error: `home does not exist or is not readable: ${resolved}` }
  }
  return { home: resolved }
}

function printPayload(json: boolean, payload: unknown, human: string): void {
  if (json) process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
  else process.stdout.write(human)
}

export function main(argv: string[], cliEnv: CliEnv = {}): number {
  const parsed = parseArgs(argv)
  if (parsed.help) {
    process.stdout.write(helpText())
    return 0
  }
  const parseError = parsed.error ?? validateCommon(parsed) ?? validateForCommand(parsed)
  if (parseError) {
    process.stderr.write(`diagnostics: ${parseError}\n`)
    process.stderr.write('Run with --help for usage.\n')
    return 2
  }
  const homeResult = resolveAndValidateHome(parsed, cliEnv)
  if (!homeResult.home) {
    process.stderr.write(`diagnostics: ${homeResult.error}\n`)
    return 2
  }
  const home = homeResult.home
  const env = cliEnv.env ?? process.env
  const envInput = { env, homedir: cliEnv.homedir ?? os.homedir() }
  try {
    if (parsed.command === 'summary') {
      const summary = runSummary(home, envInput)
      printPayload(parsed.json, summary, formatSummaryHuman(summary))
      return 0
    }
    if (parsed.command === 'trace') {
      const limit = parsed.limit === undefined ? TRACE_DEFAULT_LIMIT : Number(parsed.limit)
      const trace = runTrace(parsed.positionals[0], home, { ...envInput, limit })
      printPayload(parsed.json, trace, formatTraceHuman(trace))
      return 0
    }
    const out = path.resolve(cliEnv.cwd ?? process.cwd(), parsed.out as string)
    const result = runCollect(home, out, envInput)
    printPayload(parsed.json, result, formatCollectHuman(result))
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(
      `diagnostics: ${parsed.command} failed${error instanceof CollectIoError ? ' (I/O)' : ''}: ${message}\n`,
    )
    return 1
  }
}

const isMain = (() => {
  try {
    const entry = process.argv[1]
    if (!entry) return false
    const a = path.resolve(entry)
    const b = path.resolve(fileURLToPath(import.meta.url))
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  } catch {
    return false
  }
})()

if (isMain) {
  process.exitCode = main(process.argv.slice(2))
}
