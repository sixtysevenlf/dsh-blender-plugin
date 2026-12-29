import { describe, expect, it } from 'vitest'
import { hostIdentity as rawHostIdentity } from '../../../src/host/backend/host-id.js'

type Adapter = {
  platform: NodeJS.Platform
  readFileSync?: (path: string, encoding: 'utf8') => string
  execFileSync?: (
    file: string,
    args: string[],
    options?: { encoding?: 'utf8'; timeout?: number; windowsHide?: boolean },
  ) => string
  clockTicksPerSecond?: number
}

async function loadProcessStart(): Promise<any | null> {
  try {
    return await import('../../../src/host/process-start.js')
  } catch {
    return null
  }
}

function linuxStat(pid: number, ticks: number, comm = 'node'): string {
  const fields: string[] = ['S']
  while (fields.length < 20) fields.push('0')
  fields[19] = String(ticks)
  return String(pid) + ' (' + comm + ') ' + fields.join(' ') + ' 0 0\n'
}

function linuxAdapter(stat: string): Adapter {
  return {
    platform: 'linux',
    clockTicksPerSecond: 100,
    readFileSync: (file) => {
      if (file === '/proc/123/stat') return stat
      if (file === '/proc/stat') return 'cpu  1 2 3\nbtime 1700000000\n'
      throw new Error('ENOENT ' + file)
    },
    execFileSync: () => {
      throw new Error('unexpected exec on linux')
    },
  }
}

function expectHostIdentity(): (env: NodeJS.ProcessEnv, options?: unknown) => string {
  return rawHostIdentity as unknown as (env: NodeJS.ProcessEnv, options?: unknown) => string
}

describe('readProcessStartedAt', () => {
  it('reads Linux /proc/<pid>/stat with btime and floors to whole seconds', async () => {
    const mod = await loadProcessStart()
    expect(mod).toBeTruthy()
    expect(typeof mod.readProcessStartedAt).toBe('function')
    // 1000 ticks at 100 Hz = 10 s after btime.
    expect(mod.readProcessStartedAt(123, linuxAdapter(linuxStat(123, 1000)))).toBe(1700000010000)
    // 150 ticks = 1.5 s -> floor to 1 s (still an epoch-ms value on a second boundary).
    expect(mod.readProcessStartedAt(123, linuxAdapter(linuxStat(123, 150)))).toBe(1700000001000)
    // The comm field may contain spaces and parentheses.
    expect(mod.readProcessStartedAt(123, linuxAdapter(linuxStat(123, 1000, 'my worker (x)')))).toBe(
      1700000010000,
    )
  })

  it('reads macOS ps lstart and floors to whole seconds', async () => {
    const mod = await loadProcessStart()
    expect(mod).toBeTruthy()
    const calls: Array<{ file: string; args: string[]; timeout?: number }> = []
    const lstart = 'Wed Nov  5 10:00:00 2025'
    const adapter: Adapter = {
      platform: 'darwin',
      readFileSync: () => {
        throw new Error('unexpected read on darwin')
      },
      execFileSync: (file, args, options) => {
        calls.push({ file, args, timeout: options?.timeout })
        return lstart + '\n'
      },
    }
    const expected = Math.floor(new Date(lstart).getTime() / 1000) * 1000
    expect(mod.readProcessStartedAt(123, adapter)).toBe(expected)
    expect(calls[0].file).toBe('ps')
    expect(calls[0].args).toEqual(['-p', '123', '-o', 'lstart='])
    // POSIX ps keeps the original 5s boundary; only Windows PowerShell gets 15s.
    expect(calls[0].timeout).toBe(5000)
    expect(mod.readProcessStartedAt(123, { ...adapter, platform: 'freebsd' })).toBe(expected)
    expect(calls[1].timeout).toBe(5000)
  })

  it('reads Windows StartTime through the process API and floors fractional seconds', async () => {
    const mod = await loadProcessStart()
    expect(mod).toBeTruthy()
    const calls: Array<{ file: string; args: string[]; timeout?: number }> = []
    const adapter: Adapter = {
      platform: 'win32',
      readFileSync: () => {
        throw new Error('unexpected read on win32')
      },
      execFileSync: (file, args, options) => {
        calls.push({ file, args, timeout: options?.timeout })
        return '2025-11-05T10:00:00.9876543Z\n'
      },
    }
    expect(mod.readProcessStartedAt(123, adapter)).toBe(Date.UTC(2025, 10, 5, 10, 0, 0))
    expect(calls[0].args.join(' ')).toContain('123')
    expect(calls[0].args.join(' ')).toContain('Get-Process')
    // Heavy CI parallel unit runs can make PowerShell startup slow; keep a
    // generous timeout so process-start lookup does not flake into fail-closed.
    expect(calls[0].timeout).toBe(15000)
  })

  it('returns null when Windows or POSIX process-start probes time out', async () => {
    const mod = await loadProcessStart()
    expect(mod).toBeTruthy()
    for (const platform of ['win32', 'darwin'] as const) {
      let observedTimeout: number | undefined
      const timeoutError = Object.assign(new Error('spawnSync timed out'), {
        code: 'ETIMEDOUT',
      })
      const adapter: Adapter = {
        platform,
        readFileSync: () => '',
        execFileSync: (_file, _args, options) => {
          observedTimeout = options?.timeout
          throw timeoutError
        },
      }
      expect(mod.readProcessStartedAt(123, adapter)).toBeNull()
      expect(observedTimeout).toBe(platform === 'win32' ? 15000 : 5000)
    }
  })

  it('fails closed (null) on invalid pid, malformed output or query failure', async () => {
    const mod = await loadProcessStart()
    expect(mod).toBeTruthy()
    for (const pid of [0, -1, 1.5, NaN]) {
      expect(mod.readProcessStartedAt(pid, linuxAdapter(linuxStat(123, 1000)))).toBeNull()
    }
    expect(mod.readProcessStartedAt(123, linuxAdapter('garbage'))).toBeNull()
    const failing: Adapter = {
      platform: 'linux',
      readFileSync: () => {
        throw new Error('EACCES')
      },
      execFileSync: () => {
        throw new Error('boom')
      },
    }
    expect(mod.readProcessStartedAt(123, failing)).toBeNull()
    const failingPs: Adapter = {
      platform: 'darwin',
      readFileSync: () => '',
      execFileSync: () => {
        throw new Error('ps failed')
      },
    }
    expect(mod.readProcessStartedAt(123, failingPs)).toBeNull()
    const failingWin: Adapter = {
      platform: 'win32',
      readFileSync: () => '',
      execFileSync: () => {
        throw new Error('powershell failed')
      },
    }
    expect(mod.readProcessStartedAt(123, failingWin)).toBeNull()
  })
})

describe('hostIdentity process-cycle identity', () => {
  it('prefers DSH_HOST_ID and never falls back to host-pid-<pid>', () => {
    const hostIdentity = expectHostIdentity()
    expect(hostIdentity({ DSH_HOST_ID: 'injected-host' } as NodeJS.ProcessEnv)).toBe(
      'injected-host',
    )
    const generated = hostIdentity({ DSH_BLENDER_PROFILE: 'web' } as NodeJS.ProcessEnv, {
      pid: 123,
      readStartedAt: () => 1700000000000,
    })
    expect(generated).toMatch(/^host-[0-9a-f]{12}$/)
    expect(generated).not.toContain('host-pid-')
    expect(generated).not.toContain(String(process.pid))
  })

  it('is stable across plugin reloads and differs across processes or pid reuse', () => {
    const hostIdentity = expectHostIdentity()
    const opts = (pid: number, startedAt: number) => ({
      pid,
      readStartedAt: () => startedAt,
    })
    const env = { DSH_BLENDER_PROFILE: 'web' } as NodeJS.ProcessEnv
    const first = hostIdentity(env, opts(100, 1700000000000))
    const reload = hostIdentity(env, opts(100, 1700000000000))
    const otherProcess = hostIdentity(env, opts(101, 1700000000000))
    const reusedPid = hostIdentity(env, opts(100, 1700000100000))
    expect(reload).toBe(first)
    expect(otherProcess).not.toBe(first)
    expect(reusedPid).not.toBe(first)
    expect(reusedPid).not.toBe(otherProcess)
  })

  it('fails closed when the process start time cannot be read', () => {
    const hostIdentity = expectHostIdentity()
    expect(() =>
      hostIdentity({} as NodeJS.ProcessEnv, { pid: 123, readStartedAt: () => null }),
    ).toThrow(/process_start_unavailable/)
  })
})
