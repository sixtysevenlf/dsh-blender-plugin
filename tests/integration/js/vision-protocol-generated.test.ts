import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PKG_ROOT } from '../../helpers/pkg'

describe('vision generated protocol copies', () => {
  it('keeps Python and the TypeScript facade as projections of the source', () => {
    const source = JSON.parse(
      fs.readFileSync(path.join(PKG_ROOT, 'contracts/source/vision.json'), 'utf8'),
    ) as { version: number; frame: { maxBytes: number }; visionOps: string[] }
    const py = fs.readFileSync(
      path.join(PKG_ROOT, 'runtime/vision/worker/protocol_generated.py'),
      'utf8',
    )
    expect(py).toContain('PROTOCOL_VERSION = ' + String(source.version))
    expect(py).toContain('MAX_FRAME_BYTES = ' + String(source.frame.maxBytes))
    for (const op of source.visionOps) expect(py).toContain(JSON.stringify(op))
    const protocol = fs.readFileSync(
      path.join(PKG_ROOT, 'runtime/vision/worker/protocol.py'),
      'utf8',
    )
    expect(protocol).toContain('from protocol_generated import')
    expect(protocol).not.toContain('PROTOCOL_VERSION = 1')
    const ts = fs.readFileSync(path.join(PKG_ROOT, 'runtime/vision/protocol.ts'), 'utf8')
    expect(ts).toContain("from './protocol.generated.js'")
    expect(ts).not.toContain('PROTOCOL_VERSION = 1')
  })
})
