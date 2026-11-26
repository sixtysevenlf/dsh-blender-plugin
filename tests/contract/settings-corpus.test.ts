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
