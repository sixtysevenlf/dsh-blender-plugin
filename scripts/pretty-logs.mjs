#!/usr/bin/env node
/**
 * Development-only pretty viewer for local JSONL diagnostics logs.
 *
 * This script is read-only: it reads a JSONL file or stdin and prints human
 * readable lines through pino-pretty. It never changes source logs and never
 * opens a network connection. Production packages keep JSONL as the on-disk
 * format and do not install pino-pretty.
 */
import { existsSync, readFileSync } from 'node:fs'
import { prettyFactory } from 'pino-pretty'

const USAGE = `pretty-logs — development viewer for JSONL diagnostics

Usage:
  npm run logs:pretty -- <log-file>
  npm run logs:pretty -- --help
  cat <log-file> | npm run logs:pretty

Options:
  -h, --help    Show this help and exit 0

Notes:
  - Reads a single JSONL log file, or stdin when no file argument is given.
  - Source log bytes are never modified; production logging stays JSONL.
`

function parseArgs(argv) {
  const files = []
  let help = false
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') help = true
    else if (arg.startsWith('-')) return { error: 'unknown option: ' + arg }
    else files.push(arg)
  }
  if (files.length > 1) return { error: 'expected at most one log file' }
  return { help, file: files[0] }
}

function readInput(file) {
  if (!file) return readFileSync(0, 'utf8')
  if (!existsSync(file)) throw new Error(`file not found: ${file}`)
  return readFileSync(file, 'utf8')
}

function main() {
  const parsed = parseArgs(process.argv.slice(2))
  if (parsed.error) {
    process.stderr.write('pretty-logs: ' + parsed.error + '\n')
    process.exitCode = 1
    return
  }
  if (parsed.help) {
    process.stdout.write(USAGE)
    return
  }
  let content
  try {
    content = readInput(parsed.file)
  } catch (error) {
    process.stderr.write(
      'pretty-logs: cannot read input: ' + (error?.message || String(error)) + '\n',
    )
    process.exitCode = 1
    return
  }
  const pretty = prettyFactory({
    colorize: false,
    translateTime: 'SYS:standard',
    messageKey: 'event',
  })
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      process.stdout.write(line + '\n')
      continue
    }
    process.stdout.write(pretty(event) + '\n')
  }
}

main()
