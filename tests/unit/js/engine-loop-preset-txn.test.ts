import { describe, expect, it, vi } from 'vitest'
import { createLoopApi } from '../../../runtime/core/engine-api/loop.js'
import { createPresetApi } from '../../../runtime/execution/preset.js'
import { createTxnApi } from '../../../runtime/execution/txn.js'

function fakeAddon(): { send: ReturnType<typeof vi.fn> } {
  return { send: vi.fn(async () => ({ result: 'LOOP {"ok":true}\n' })) }
}

describe('engine loop and execution dispatchers', () => {
  it('builds every loop command', async () => {
    const addon = fakeAddon()
    const loop = createLoopApi({ addon, kernelBootstrap: 'BOOT' } as never)
    const calls = [
      () => loop.loopStart({ name: 'probe' }),
      () => loop.loopStatus(3),
      () => loop.loopStop(),
      () => loop.loopBench(10),
      () => loop.loopBoard(5, false),
      () => loop.loopExport({ path: '/tmp/x.json', top: 2, includeVariants: true, note: 'n' }),
      () => loop.loopHelp(),
    ]
    for (const call of calls) await call()
    expect(addon.send).toHaveBeenCalledTimes(calls.length)
    const codes = addon.send.mock.calls.map((call) => String((call[1] as { code: string }).code))
    expect(codes.some((code) => code.includes('kernel.runner') && code.includes('"status"'))).toBe(
      true,
    )
    expect(codes.some((code) => code.includes('"bench"'))).toBe(true)
    expect(codes.some((code) => code.includes('"board"'))).toBe(true)
    expect(codes.some((code) => code.includes('"export"') && code.includes('/tmp/x.json'))).toBe(
      true,
    )
    expect(codes.some((code) => code.includes('"help"'))).toBe(true)
  })

  it('builds preset and txn dispatchers', async () => {
    const addon = fakeAddon()
    const preset = createPresetApi({ addon, kernelBootstrap: 'BOOT' } as never)
    const txn = createTxnApi({ addon, kernelBootstrap: 'BOOT' } as never)
    await preset.presetCall('save', { name: 'p' })
    await txn.txnCall('snapshot', { label: 's' })
    const codes = addon.send.mock.calls.map((call) => String((call[1] as { code: string }).code))
    expect(codes[0]).toContain('workflow.presets')
    expect(codes[1]).toContain('workflow.txn')
  })
})
