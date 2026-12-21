import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ACT, BOOT } from '../../../shared/protocol/boot.generated.js'
import { createPythonInvoker, sourceDigest } from '../../../runtime/kernel/python-source.js'

// The host no longer carries Python source strings. The generated manifest is
// the characterization: every entry point hashes its committed .py file, so a
// source edit without regeneration fails here before Blender sees the drift.
function payloadOf(code: string): unknown {
  const match = code.match(/_dsh_json\.loads\(("(?:\\.|[^"\\])*")\)/)
  if (!match) throw new Error('missing json.loads payload')
  return JSON.parse(JSON.parse(match[1]))
}

describe('kernel boot/act characterization', () => {
  it('hashes the committed boot source', () => {
    expect(sourceDigest(fs.readFileSync(BOOT.path, 'utf8'))).toBe(BOOT.sha256)
  })

  it('hashes the committed act source', () => {
    expect(sourceDigest(fs.readFileSync(ACT.path, 'utf8'))).toBe(ACT.sha256)
  })

  it('embeds the boot and act payloads as JSON objects', () => {
    const invoker = createPythonInvoker({
      pyRoot: path.resolve(__dirname, '../../../blender/python'),
      blenderExe: null,
      isWsl: false,
    })
    const boot = payloadOf(
      invoker.boot({ runtime_dir: '/r', win_tmp: '', env: { os: 'linux', distro: '', home: '' } }),
    ) as {
      runtime_dir: string
    }
    expect(boot.runtime_dir).toBe('/r')
    const act = payloadOf(
      invoker.act('print(1)', {
        runtime_dir: '/r',
        win_tmp: '',
        env: { os: 'linux', distro: '', home: '' },
      }),
    ) as {
      code: string
    }
    expect(act.code).toBe('print(1)')
  })

  it('keeps the entry points under the runtime package', () => {
    expect(BOOT.path).toMatch(/^blender\/python\/dsh_blender_runtime\/kernel\/boot\.py$/)
    expect(ACT.path).toMatch(/^blender\/python\/dsh_blender_runtime\/kernel\/act\.py$/)
  })
})
