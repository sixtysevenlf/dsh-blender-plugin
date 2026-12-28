import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('host RPC dependency direction', () => {
  it('keeps dependency direction acyclic', () => {
    const ui = fs.readFileSync(path.resolve('src/host/ui-diagnostics.ts'), 'utf8')
    const wiring = fs.readFileSync(path.resolve('src/host/rpc-wiring.ts'), 'utf8')
    expect(ui).not.toContain('virtual-gui-permission')
    expect(wiring).toContain('virtual-gui-permission')
    expect(wiring).toContain('ui-diagnostics')
  })
})
