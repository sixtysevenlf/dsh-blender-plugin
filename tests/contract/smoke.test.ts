import { describe, expect, it } from 'vitest'

import { PLUGIN_VERSION } from '../../runtime/engine'

describe('contract smoke', () => {
  it('imports the runtime public entry and returns the plugin version', () => {
    expect(typeof PLUGIN_VERSION).toBe('string')
    expect(PLUGIN_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  })
})
