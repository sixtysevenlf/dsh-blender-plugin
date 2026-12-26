import { describe, expect, it } from 'vitest'
import { NODE_RANGE, isSupportedNodeVersion } from '../../../../scripts/setup-dev.mjs'

describe('setup-dev Node.js version range', () => {
  it('mirrors upstream DSH engines.node', () => {
    expect(NODE_RANGE).toBe('^24.22.3 || >=26.13.1')
  })

  it.each([
    '24.22.3',
    '24.22.4',
    '24.24.0',
    '24.99.0',
    '26.13.1',
    '26.13.2',
    '26.99.0',
    '27.0.0',
    '30.1.2',
  ])('accepts supported version %s', (version) => {
    expect(isSupportedNodeVersion(version)).toBe(true)
  })

  it.each([
    '22.20.1',
    '23.11.0',
    '24.9.0',
    '24.21.9',
    '24.22.2',
    '25.0.0',
    '25.99.0',
    '26.0.0',
    '26.6.12',
    '26.13.0',
  ])('rejects unsupported version %s', (version) => {
    expect(isSupportedNodeVersion(version)).toBe(false)
  })

  it('rejects missing or unparsable versions', () => {
    for (const version of ['', 'not-a-version', null, undefined]) {
      expect(isSupportedNodeVersion(version)).toBe(false)
    }
  })
})
