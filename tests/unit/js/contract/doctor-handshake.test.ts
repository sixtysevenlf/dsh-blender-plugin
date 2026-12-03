/**
 * doctor rendering for the two settings-stage rejections (protocol 13).
 *
 * `ack_timeout` and `manifest_mismatch` are not version problems: the add-on is
 * the right version but could not apply/verify the tree. doctor must say that,
 * otherwise the fix text sends people to reinstall a matching add-on.
 */
import { describe, expect, it } from 'vitest'

import {
  handshakeDiagnosis,
  handshakeHint,
  settingsReport,
} from '../../../../runtime/core/engine-api/doctor-addon.js'

const rejection = (code: string) => ({
  stage: 'handshake' as const,
  code,
  message: 'host says ' + code,
  fix: 'fix: reinstall the add-on',
  upgrade_required: false,
  at: 1,
})

describe('doctor handshake diagnosis', () => {
  it('explains an ack timeout as a stalled import, not a version mismatch', () => {
    const view = handshakeDiagnosis(rejection('ack_timeout'))
    expect(view.kind).toBe('addon-handshake-rejected')
    expect(view.code).toBe('ack_timeout')
    expect(String(view.summary)).toContain('握手设置没能落地')
    expect(String(view.hint)).toContain('确认握手设置')
    expect(String(view.hint)).toContain('import dsh_blender_runtime')
    // The version advice must not be the first thing someone reads.
    expect(String(view.hint)).not.toContain('升级到 2.1.1')
  })

  it('attributes a manifest mismatch to a second copy of the tree', () => {
    const view = handshakeDiagnosis(rejection('manifest_mismatch'))
    expect(String(view.summary)).toContain('握手设置没能落地')
    expect(String(view.hint)).toContain('另一份 blender/python/dsh_blender_runtime')
  })

  it('keeps the upgrade advice for an actual version/protocol rejection', () => {
    const view = handshakeDiagnosis({
      ...rejection('unsupported_protocol'),
      upgrade_required: true,
    })
    expect(view.upgrade_required).toBe(true)
    expect(String(view.summary)).toContain('addon 版本/协议不匹配')
    expect(handshakeHint('unsupported_protocol')).toContain('升级到 2.1.1')
  })
})

describe('doctor settings report', () => {
  const view = (overrides: Record<string, unknown> = {}) => ({
    root: 'D:/plugin/py',
    form: 'drive' as const,
    manifest_mismatch: [],
    stale_tree: [],
    manifest_ms: 22.4,
    import_ms: 131.6,
    settings_rev: 3,
    epoch: 7,
    applied: ['runtime', 'engine'],
    pending: ['capture'],
    ignored: [{ key: 'env', reason: '宿主未下发 env' }],
    failed: [],
    blocked: [],
    loaded_versions: { one: '1.0.0', two: '1.0.0' },
    updated_at: 42,
    ...overrides,
  })

  it('reports every settings bucket and rounds the millisecond fields', () => {
    const report = settingsReport(view() as never)
    expect(report).toMatchObject({
      present: true,
      manifest_ms: 22,
      import_ms: 132,
      loaded_modules: 2,
      applied: ['runtime', 'engine'],
      pending: ['capture'],
      settings_rev: 3,
      epoch: 7,
      paused_capture: true,
    })
    expect(report.ignored).toEqual([{ key: 'env', reason: '宿主未下发 env' }])
  })

  it('lists blocked keys with the key they depend on and stale modules', () => {
    const report = settingsReport(
      view({
        blocked: [{ key: 'engine', by: 'runtime' }],
        stale_tree: [{ key: 'core/audit', disk: '2.2.0', loaded: '2.1.1' }],
        failed: [{ key: 'runtime', error: 'module file missing for core/x.py' }],
      }) as never,
    )
    expect(report.blocked_by).toEqual({ engine: 'runtime' })
    expect(report.stale_modules).toEqual(['core/audit'])
    // A failed runtime means the tree never installed: no paused captures.
    expect(report.paused_capture).toBe(false)
  })

  it('renders an instance without settings as absent, not as healthy', () => {
    expect(settingsReport(null)).toEqual({ present: false })
  })
})
