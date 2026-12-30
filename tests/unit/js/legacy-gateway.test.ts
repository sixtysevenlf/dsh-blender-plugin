import { describe, expect, it, vi } from 'vitest'
import { createLegacyGatewayRetirer } from '../../../src/host/backend/legacy-gateway.js'
import type { LegacyProcessProbe } from '../../../src/host/backend/legacy-gateway.js'
import type { WinProcessInfo, WinProcessLookup } from '../../../shared/platform/win-proc.js'

const PORT = 29877
const SCRIPT =
  'C:\\Users\\user\\.dsh\\profiles\\desktop\\node_modules\\dsh-blender-plugin\\lib\\runtime\\server.js'
const EXE = 'D:\\app\\harness\\DeepSeek Harness.exe'
const START = 1_800_000_000_000
const LEGACY = { ok: true, backend: { pid: 5151, rssMB: 1, uptimeMs: 10 } }

function proc(
  pid: number,
  startedAt: number,
  commandLine = '"' + EXE + '" "' + SCRIPT + '" --port ' + PORT,
): WinProcessInfo {
  return { pid, parentPid: 700, commandLine, executablePath: EXE, startedAt }
}
function found(info: WinProcessInfo): WinProcessLookup {
  return { state: 'found', info }
}

function make() {
  let candidate: WinProcessInfo | null = proc(5151, START)
  let parent: WinProcessInfo | null = null
  const terminate = vi.fn(() => {
    candidate = null
    return true
  })
  const sleep = vi.fn(async () => {})
  const probe: LegacyProcessProbe = {
    listeners: vi.fn(() => [5151]),
    read: vi.fn((pid: number): WinProcessLookup => {
      if (pid === 5151) return candidate ? found(candidate) : { state: 'absent' }
      if (pid === 700) return parent ? found(parent) : { state: 'absent' }
      return { state: 'absent' }
    }),
    terminate,
  }
  const retirer = createLegacyGatewayRetirer({
    platform: 'win32',
    expectedScript: SCRIPT,
    expectedExecutable: EXE,
    maxWaitMs: 200,
    pollIntervalMs: 50,
    sleep,
    probe,
  })
  return {
    probe,
    terminate,
    sleep,
    retirer,
    setCandidate(info: WinProcessInfo | null) {
      candidate = info
    },
    setParent(info: WinProcessInfo | null) {
      parent = info
    },
  }
}

describe('legacy v3.0.6 Gateway retirement verifier', () => {
  it('retires a verified orphan by PID and confirms it is gone', async () => {
    const f = make()
    expect(await f.retirer({ port: PORT, health: LEGACY })).toEqual({
      ok: true,
      pid: 5151,
      alreadyExited: false,
    })
    expect(f.terminate).toHaveBeenCalledTimes(1)
    expect(f.terminate).toHaveBeenCalledWith(5151)
    expect(f.probe.listeners).toHaveBeenCalledWith(PORT)
  })

  it('accepts an already-exited legacy candidate without terminating a different listener', async () => {
    const f = make()
    f.setCandidate(null)
    expect(await f.retirer({ port: PORT, health: LEGACY })).toEqual({
      ok: true,
      pid: 5151,
      alreadyExited: true,
    })
    expect(f.terminate).not.toHaveBeenCalled()
  })

  it('accepts exit between identity verification and termination without issuing a kill', async () => {
    const f = make()
    let reads = 0
    ;(f.probe.read as any).mockImplementation((pid: number): WinProcessLookup => {
      if (pid !== 5151) return { state: 'absent' }
      reads += 1
      return reads === 1 ? found(proc(5151, START)) : { state: 'absent' }
    })
    expect(await f.retirer({ port: PORT, health: LEGACY })).toEqual({
      ok: true,
      pid: 5151,
      alreadyExited: true,
    })
    expect(f.terminate).not.toHaveBeenCalled()
  })

  it('waits through a bounded poll when the verified process exits shortly after termination', async () => {
    const f = make()
    let reads = 0
    ;(f.probe.read as any).mockImplementation((pid: number): WinProcessLookup => {
      if (pid !== 5151) return { state: 'absent' }
      reads += 1
      return reads <= 3 ? found(proc(5151, START)) : { state: 'absent' }
    })
    expect(await f.retirer({ port: PORT, health: LEGACY })).toEqual({
      ok: true,
      pid: 5151,
      alreadyExited: false,
    })
    expect(f.terminate).toHaveBeenCalledTimes(1)
    expect(f.sleep).toHaveBeenCalledTimes(1)
  })

  it('treats a later process reusing the creator PID as an orphan', async () => {
    const f = make()
    f.setParent(proc(700, START + 1000, 'new unrelated process'))
    expect(await f.retirer({ port: PORT, health: LEGACY })).toEqual({
      ok: true,
      pid: 5151,
      alreadyExited: false,
    })
    expect(f.terminate).toHaveBeenCalledWith(5151)
  })

  it('refuses to kill when the original parent is still alive', async () => {
    const f = make()
    f.setParent(proc(700, START - 5000, 'old host'))
    expect(await f.retirer({ port: PORT, health: LEGACY })).toMatchObject({
      ok: false,
      code: 'legacy_owner_alive',
      evidence: { pid: 5151, parentPid: 700 },
    })
    expect(f.terminate).not.toHaveBeenCalled()
  })

  it('requires a legacy PID in health and never uses the current host PID', async () => {
    for (const health of [
      { ok: true },
      { ok: true, backend: { pid: String(5151) } },
      { ok: true, backend: { pid: 0 } },
      { ok: true, backend: { pid: process.pid } },
    ]) {
      const f = make()
      expect(await f.retirer({ port: PORT, health })).toMatchObject({
        ok: false,
        code: 'legacy_identity_unavailable',
      })
      expect(f.probe.listeners).not.toHaveBeenCalled()
      expect(f.terminate).not.toHaveBeenCalled()
    }
  })

  it.each([
    [
      'not an OS listener',
      (f: any) => (f.probe.listeners as any).mockReturnValue([999]),
      'legacy_process_mismatch',
    ],
    [
      'wrong script',
      (_f: any, g: any) =>
        g.setCandidate(
          proc(5151, START, '"' + EXE + '" "C:\\other\\lib\\runtime\\gateway.js" --port ' + PORT),
        ),
      'legacy_process_mismatch',
    ],
    [
      'wrong port',
      (_f: any, g: any) =>
        g.setCandidate(proc(5151, START, '"' + EXE + '" "' + SCRIPT + '" --port 29878')),
      'legacy_process_mismatch',
    ],
    [
      'wrong executable',
      (_f: any, g: any) =>
        g.setCandidate({ ...proc(5151, START), executablePath: 'C:\\other\\node.exe' }),
      'legacy_process_mismatch',
    ],
    [
      'missing start identity',
      (_f: any, g: any) => g.setCandidate({ ...proc(5151, START), startedAt: null }),
      'legacy_probe_failed',
    ],
  ] as const)('does not terminate on %s', async (_name, arrange, code) => {
    const f = make()
    arrange(f, f)
    const result = await f.retirer({ port: PORT, health: LEGACY })
    expect(result).toMatchObject({ ok: false, code })
    expect(f.terminate).not.toHaveBeenCalled()
  })

  it.each(['candidate', 'parent', 'parent-start'] as const)(
    'fails closed when process evidence is unknown: %s',
    async (which) => {
      const f = make()
      if (which === 'candidate')
        (f.probe.read as any).mockReturnValue({ state: 'unknown', detail: 'probe denied' })
      if (which === 'parent')
        (f.probe.read as any).mockImplementation((pid: number) =>
          pid === 5151 ? found(proc(5151, START)) : { state: 'unknown', detail: 'parent denied' },
        )
      if (which === 'parent-start')
        f.setParent({ ...proc(700, START - 1000, 'host'), startedAt: null })
      expect(await f.retirer({ port: PORT, health: LEGACY })).toMatchObject({
        ok: false,
        code: 'legacy_probe_failed',
      })
      expect(f.terminate).not.toHaveBeenCalled()
    },
  )

  it('fails closed when the listener probe throws', async () => {
    const f = make()
    ;(f.probe.listeners as any).mockImplementation(() => {
      throw new Error('netstat unavailable')
    })
    expect(await f.retirer({ port: PORT, health: LEGACY })).toMatchObject({
      ok: false,
      code: 'legacy_probe_failed',
    })
    expect(f.terminate).not.toHaveBeenCalled()
  })

  it('does not terminate a PID whose generation changed at the final check', async () => {
    const f = make()
    let reads = 0
    ;(f.probe.read as any).mockImplementation((pid: number): WinProcessLookup => {
      if (pid !== 5151) return { state: 'absent' }
      reads += 1
      return found(reads === 1 ? proc(5151, START) : proc(5151, START + 1000))
    })
    expect(await f.retirer({ port: PORT, health: LEGACY })).toMatchObject({
      ok: false,
      code: 'legacy_process_mismatch',
      detail: expect.stringContaining('changed'),
    })
    expect(f.terminate).not.toHaveBeenCalled()
  })

  it('bounds the wait when termination is refused and the process remains', async () => {
    const f = make()
    f.terminate.mockReturnValue(false)
    const result = await f.retirer({ port: PORT, health: LEGACY })
    expect(result).toMatchObject({
      ok: false,
      code: 'legacy_reclaim_failed',
      evidence: { pid: 5151, lastState: 'found', terminateReported: false },
    })
    expect(f.terminate).toHaveBeenCalledTimes(1)
    expect(f.sleep).toHaveBeenCalledTimes(4)
  })

  it('does not mistake transient missing metadata on the same generation for exit', async () => {
    const f = make()
    let reads = 0
    ;(f.probe.read as any).mockImplementation((pid: number): WinProcessLookup => {
      if (pid !== 5151) return { state: 'absent' }
      reads += 1
      if (reads <= 2) return found(proc(5151, START))
      if (reads === 3) return found({ ...proc(5151, START), commandLine: '', executablePath: '' })
      return { state: 'absent' }
    })
    expect(await f.retirer({ port: PORT, health: LEGACY })).toEqual({
      ok: true,
      pid: 5151,
      alreadyExited: false,
    })
    expect(f.sleep).toHaveBeenCalledTimes(1)
  })

  it('fails closed for an unverified platform without probing or killing', async () => {
    const probe: LegacyProcessProbe = {
      listeners: vi.fn(() => [5151]),
      read: vi.fn(() => found(proc(5151, START))),
      terminate: vi.fn(() => true),
    }
    const retirer = createLegacyGatewayRetirer({ platform: 'linux', probe })
    expect(await retirer({ port: PORT, health: LEGACY })).toMatchObject({
      ok: false,
      code: 'legacy_reclaim_unsupported',
    })
    expect(probe.listeners).not.toHaveBeenCalled()
    expect(probe.terminate).not.toHaveBeenCalled()
  })
})
