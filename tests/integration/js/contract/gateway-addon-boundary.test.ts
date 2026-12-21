import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const root = new URL('../../../../', import.meta.url)
const handshake = {
  instanceId: 'inst-1',
  kind: 'user-gui',
  version: '2.1.1',
  protocol: 13,
  project: 'demo.blend',
  capabilities: ['see', 'op'],
}

describe('3.1 addon Gateway boundary', () => {
  it('keeps the addon free of inbound listeners', async () => {
    const source = await readFile(
      new URL('blender/addon/dsh_blender_bridge/server.py', root),
      'utf8',
    )
    expect(source).not.toMatch(/\bsocket\.socket\s*\(/)
    expect(source).not.toMatch(/\.bind\s*\(/)
    expect(source).not.toMatch(/\.listen\s*\(/)
    // A socket accept takes no arguments; `dispatcher.accept(text, send)` is a
    // queue hand-off, not an inbound listener.
    expect(source).not.toMatch(/\.accept\s*\(\s*\)/)
    expect(source).not.toContain('SO_REUSEADDR')
  })

  it('rejects protocol 11 and 12 and accepts protocol 13', async () => {
    const mod: any = await import('../../../../runtime/transport/addon-ws.js')
    expect(typeof mod.validateHandshake).toBe('function')
    for (const protocol of [11, 12]) {
      expect(mod.validateHandshake({ ...handshake, protocol })).toMatchObject({
        ok: false,
        stage: 'handshake',
        code: 'unsupported_protocol',
        upgrade_required: true,
      })
    }
    expect(mod.validateHandshake(handshake)).toMatchObject({ ok: true })
  })
})
