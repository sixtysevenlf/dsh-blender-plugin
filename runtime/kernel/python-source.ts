import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { blenderPath } from '../config/platform.js'
import { moduleNameOf, readPyManifest } from '../paths/manifest.js'
import { ACT, BOOT } from '../../shared/protocol/boot.generated.js'

export interface PySource {
  pyImportExpr(addr: unknown): string
  pyPreloadExpr(addrs: readonly unknown[]): string
}

/** Build the two preload expressions once the runtime paths are known. */
export function createPySource(input: {
  pyRoot: string
  blenderExe: string | null
  isWsl: boolean
}): PySource {
  const manifest = readPyManifest(
    JSON.parse(
      fs.readFileSync(path.join(input.pyRoot, 'dsh_blender_runtime', 'modules.json'), 'utf8'),
    ),
  )
  const preload = (addrs: readonly unknown[]): string => {
    const names = addrs.map((a) => moduleNameOf(manifest, a))
    if (!names.length) throw new Error('preload 列表为空')
    return (
      'import sys;sys.path.insert(0,' +
      JSON.stringify(blenderPath(input.pyRoot, input.blenderExe, input.isWsl)) +
      ');import ' +
      names.join(', ')
    )
  }
  return { pyImportExpr: (addr) => preload([addr]), pyPreloadExpr: preload }
}

import type { EnvSettings } from '../paths/create.js'

export type { EnvSettings }

export interface BootPayload {
  runtime_dir: string
  win_tmp: string
  env: EnvSettings
}

export interface PythonInvoker {
  readonly runtimeDir: string
  readonly bootSourcePath: string
  readonly actSourcePath: string
  boot(payload: BootPayload): string
  act(code: string, payload: BootPayload): string
}

const sha256 = (text: string): string =>
  crypto.createHash('sha256').update(text, 'utf8').digest('hex')

/** Hash the LF-normalized source; Windows checkouts must not change the digest. */
export function sourceDigest(text: string): string {
  return sha256(text.replace(/\r\n?/g, '\n'))
}

function repoFile(pyRoot: string, relative: string): string {
  const full = path.resolve(pyRoot, '..', '..', relative)
  if (!fs.existsSync(full)) throw new Error(`Python source missing: ${relative}`)
  return full
}

function verifiedSource(pyRoot: string, relative: string, expected: string): string {
  const text = fs.readFileSync(repoFile(pyRoot, relative), 'utf8')
  const actual = sourceDigest(text)
  if (actual !== expected) {
    throw new Error(
      `Python source drifted: ${relative} sha256 ${actual} != generated ${expected}; run node scripts/gen.mjs`,
    )
  }
  return text
}

function pyLiteral(value: string): string {
  // JSON string literal containing the JSON payload: Python's json.loads reads it.
  return JSON.stringify(JSON.stringify(value))
}

/**
 * Build fixed Python prefixes for the two entry points. The only dynamic part is
 * one JSON string literal; the runtime imports its own kernel/boot.py or
 * kernel/act.py, so no Python implementation is embedded in TypeScript.
 */
export function createPythonInvoker(input: {
  pyRoot: string
  blenderExe: string | null
  isWsl: boolean
}): PythonInvoker {
  verifiedSource(input.pyRoot, BOOT.path, BOOT.sha256)
  verifiedSource(input.pyRoot, ACT.path, ACT.sha256)
  const runtimeDir = blenderPath(input.pyRoot, input.blenderExe, input.isWsl)

  const entry = (module: string, call: string): string[] => [
    'import sys as _dsh_sys, json as _dsh_json',
    `if ${JSON.stringify(runtimeDir)} not in _dsh_sys.path:`,
    `    _dsh_sys.path.insert(0, ${JSON.stringify(runtimeDir)})`,
    `from dsh_blender_runtime.kernel import ${module} as _dsh_${module}`,
    call,
  ]

  return {
    runtimeDir,
    bootSourcePath: BOOT.path,
    actSourcePath: ACT.path,
    boot: (payload) =>
      entry(
        'boot',
        `_dsh_boot.invoke(_dsh_json.loads(${pyLiteral(JSON.stringify(payload))}), globals())`,
      ).join('\n'),
    act: (code, payload) =>
      entry(
        'act',
        `_dsh_act.main(_dsh_json.loads(${pyLiteral(
          JSON.stringify({ code, boot: payload }),
        )}))`,
      ).join('\n'),
  }
}
