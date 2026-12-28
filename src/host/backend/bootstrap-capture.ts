import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { resolveHostProfile } from '../profile.js'

export const BOOTSTRAP_CAPTURE_MAX_BYTES = 1024 * 1024

export function gatewayBootstrapLogPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = resolveHostProfile({ profileContext: null, env }).home
  return path.join(home, 'logs', 'bootstrap', 'gateway-bootstrap.log')
}

export function appendBoundedBootstrap(
  file: string,
  text: string,
  maxBytes = BOOTSTRAP_CAPTURE_MAX_BYTES,
): void {
  let existing = ''
  try {
    if (existsSync(file)) existing = readFileSync(file, 'utf8')
  } catch {
    existing = ''
  }
  if (existing.length + text.length > maxBytes) {
    try {
      if (existing) copyFileSync(file, file + '.previous')
    } catch {
      // previous-round retention is best effort
    }
    const tail = (existing + text).slice(-maxBytes)
    writeFileSync(file, tail, 'utf8')
    return
  }
  if (existing.length === 0) {
    const stats = statSync(file, { throwIfNoEntry: false })
    if (!stats) {
      writeFileSync(file, text, 'utf8')
      return
    }
  }
  appendFileSync(file, text, 'utf8')
}

export interface BootstrapCapture {
  file: string
  append(text: string): void
}

export function openBootstrapCapture(
  port: number,
  env: NodeJS.ProcessEnv = process.env,
): BootstrapCapture {
  const file = gatewayBootstrapLogPath(env)
  mkdirSync(path.dirname(file), { recursive: true })
  const separator = `\n--- [${new Date().toISOString()}] host pid=${process.pid} port=${port} gateway bootstrap ---\n`
  appendBoundedBootstrap(file, separator)
  return {
    file,
    append: (text: string) => appendBoundedBootstrap(file, text),
  }
}
