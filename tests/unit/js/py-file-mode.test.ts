import { describe, expect, it, vi } from 'vitest'
import { createActApi } from '../../../runtime/core/engine-api/act.js'
describe('blender_py file mode code generation', () => {
  it('calls existing K.paths.run for file mode and leaves inline code verbatim', async () => {
    const seen: string[] = []
    const addon = {
      send: vi.fn(async () => ({ result: 'DSH_ACT_OK {"stdout":"ok","stderr":""}' })),
    }
    const pythonInvoker = {
      act: vi.fn((src: string) => {
        seen.push(src)
        return 'wrapped:' + src
      }),
    }
    const api = createActApi({ addon, pythonInvoker, bootPayload: {}, paths: {} } as never)
    await api.act('ignored', 1000, 'C:/work/a b.py')
    expect(seen[0]).toBe('K.paths.run("C:/work/a b.py")')
    expect(seen[0]).not.toContain('K.run(')
    await api.act('print(1)', 1000, null)
    expect(seen[1]).toBe('print(1)')
    await api.act('ignored', 1000, 'from-file.py')
    expect(seen[2]).toBe('K.paths.run("from-file.py")')
  })
})
