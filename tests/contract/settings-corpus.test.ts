import { describe, expect, it } from 'vitest'
import corpus from '../fixtures/settings-corpus.json'
import { validateSettings } from '../../runtime/transport/settings.js'

describe('settings schema corpus', () => {
  for (const testCase of corpus.cases) {
    it(testCase.id, () => {
      const result = validateSettings(testCase.payload)
      expect(result.ok, testCase.id).toBe(testCase.valid)
      if (!result.ok && testCase.path) expect(result.key).toBe(testCase.path)
    })
  }
})


describe('settings assets corpus extension', () => {
  const base = structuredClone(
    corpus.cases.find((testCase) => testCase.valid)!.payload as Record<string, unknown>,
  )
  const payloadWith = (assets: unknown): Record<string, unknown> => ({
    ...structuredClone(base),
    assets,
  })

  it('accepts assets.root and keeps the old payload valid', () => {
    expect(validateSettings(payloadWith({ root: '/tmp/dsh-assets' })).ok).toBe(true)
    expect(validateSettings(structuredClone(base)).ok).toBe(true)
  })

  it('rejects missing/non-string/empty root and extra assets fields', () => {
    for (const assets of [
      {},
      { root: 123 },
      { root: '' },
      { root: '/tmp/dsh-assets', extra: 1 },
    ]) {
      const result = validateSettings(payloadWith(assets))
      expect(result.ok, JSON.stringify(assets)).toBe(false)
      if (!result.ok) expect(result.key).toContain('settings.assets')
    }
  })
})
