import { describe, expect, it } from 'vitest'
import { compareAddonVersion } from '../../../runtime/transport/addon-version.js'
import { validateHandshake } from '../../../runtime/transport/addon-handshake.js'

const base = {
  protocol: 13,
  instanceId: 'inst-1',
  kind: 'user-gui',
  version: '2.1.1',
  project: '',
  capabilities: [],
}

describe('compareAddonVersion', () => {
  it('orders numeric segments and normalises a missing patch', () => {
    expect(compareAddonVersion('2.1.0', '2.1.1')).toBe(-1)
    expect(compareAddonVersion('2.1.1', '2.1.1')).toBe(0)
    expect(compareAddonVersion('2.1.10', '2.1.1')).toBe(1)
    expect(compareAddonVersion('2.1', '2.1.0')).toBe(0)
    expect(compareAddonVersion('2.1', '2.1.1')).toBe(-1)
  })

  it('rejects empty, non-numeric, prerelease and too many segments', () => {
    for (const value of ['', '2', '2.x', '2.1.1-beta', '2.1.1.0', '+2.1.1']) {
      expect(compareAddonVersion(value, '2.1.1')).toBe(-1)
    }
  })
})

describe('addon minimum version gate', () => {
  it('rejects 2.1.0 with unsupported_addon_version and names 2.1.1', () => {
    const result = validateHandshake({ ...base, version: '2.1.0' })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected rejection')
    expect(result.code).toBe('unsupported_addon_version')
    expect(result.upgrade_required).toBe(true)
    expect(result.message).toContain('2.1.1')
  })

  it('treats missing, non-string, empty and blank versions as malformed versions', () => {
    const missing = { ...base } as Record<string, unknown>
    delete missing.version
    for (const version of [undefined, null, 42, '', '   ']) {
      const input = version === undefined ? missing : { ...base, version }
      const result = validateHandshake(input)
      expect(result.ok, String(version)).toBe(false)
      if (result.ok) continue
      expect(result.code, String(version)).toBe('unsupported_addon_version')
      expect(result.upgrade_required, String(version)).toBe(true)
      expect(result.message, String(version)).toContain('2.1.1')
    }
  })

  it('accepts 2.1.1 and still rejects protocol 12', () => {
    expect(validateHandshake(base).ok).toBe(true)
    const oldProtocol = validateHandshake({ ...base, protocol: 12 })
    expect(oldProtocol.ok).toBe(false)
    if (!oldProtocol.ok) expect(oldProtocol.code).toBe('unsupported_protocol')
  })

  it('accepts an optional targetId and rejects malformed identifiers', () => {
    const withTarget = validateHandshake({ ...base, targetId: 'target-01' })
    expect(withTarget.ok).toBe(true)
    if (withTarget.ok) expect(withTarget.handshake.targetId).toBe('target-01')
    for (const targetId of ['', ' bad', 'bad target', 'x'.repeat(129), 42]) {
      const result = validateHandshake({ ...base, targetId })
      expect(result.ok, String(targetId)).toBe(false)
      if (!result.ok) expect(result.code).toBe('invalid_field')
    }
  })
})
