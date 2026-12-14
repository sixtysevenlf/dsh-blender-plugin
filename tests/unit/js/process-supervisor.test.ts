/**
 * alpha-2c 3.1: ProcessSupervisor owns preflight, timeout, log ring, cancel,
 * orphan cleanup and a per-instance pid table.
 */
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProcessSupervisor } from '../../../runtime/capabilities/process-supervisor.js'
import type { ProcessSpec } from '../../../runtime/capabilities/process-supervisor.js'

class FakeChild extends EventEmitter {
  pid: number | undefined
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  killed = false
  constructor(pid: number) {
    super()
    this.pid = pid
  }
  kill(): boolean {
    this.killed = true
    return true
  }
  unref(): void {}
  close(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.emit('close', code, signal)
  }
  fail(error: unknown): void {
    this.emit('error', error)
  }
}

const roots: string[] = []
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-supervisor-'))
  roots.push(home)
  return home
}

function spec(over: Partial<ProcessSpec> = {}): ProcessSpec {
  return {
    command: process.execPath,
    args: ['-e', ''],
    timeoutMs: 0,
    ...over,
  }
}

function supervisor(
  home: string,
  over: {
    id?: string
    spawnImpl?: (
      command: string,
      args: readonly string[],
      options: Record<string, unknown>,
    ) => FakeChild
    killTreeImpl?: (pid: number) => Promise<void>
    disposeTimeoutMs?: number
  } = {},
) {
  return createProcessSupervisor({
    homeDir: home,
    supervisorId: over.id || 'sup-a',
    now: () => 1000,
    spawnImpl: (over.spawnImpl || (() => new FakeChild(100))) as never,
    killTreeImpl: over.killTreeImpl,
    disposeTimeoutMs: over.disposeTimeoutMs,
  })
}

function pidFile(home: string, id: string): string {
  return path.join(home, 'state', 'supervisor', 'pids', id + '.json')
}

describe('ProcessSupervisor', () => {
  it('captures stdout/stderr and resolves after close with exit code', async () => {
    const home = tempHome()
    const child = new FakeChild(111)
    const sup = supervisor(home, { spawnImpl: () => child })
    const handle = sup.start(spec())
    expect(handle.pid).toBe(111)
    expect(fs.existsSync(pidFile(home, 'sup-a'))).toBe(true)
    child.stdout.emit('data', 'hello ')
    child.stderr.emit('data', 'warn')
    child.stdout.emit('data', 'world')
    child.close(0)
    const result = await handle.done
    expect(result).toMatchObject({
      code: 0,
      signal: null,
      timedOut: false,
      canceled: false,
      stdout: 'hello world',
      stderr: 'warn',
      failure: null,
    })
    expect(fs.existsSync(pidFile(home, 'sup-a'))).toBe(true)
  })

  it('keeps only the tail of each log up to the cap', async () => {
    const home = tempHome()
    const child = new FakeChild(112)
    const sup = supervisor(home, { spawnImpl: () => child })
    const handle = sup.start(spec({ logCap: 5 }))
    child.stdout.emit('data', 'abcdefgh')
    child.stderr.emit('data', '1234567')
    child.close(0)
    const result = await handle.done
    expect(result.stdout).toBe('defgh')
    expect(result.stderr).toBe('34567')
  })

  it('classifies a missing executable before spawning', async () => {
    const home = tempHome()
    const spawnImpl = vi.fn()
    const sup = supervisor(home, { spawnImpl: spawnImpl as never })
    const handle = sup.start(spec({ command: path.join(home, 'missing-blender.exe') }))
    const result = await handle.done
    expect(result.failure).toMatchObject({
      stage: 'spawn',
      code: 'spawn_executable_missing',
      evidence: { code: 'ENOENT' },
    })
    expect(handle.pid).toBeNull()
    expect(spawnImpl).not.toHaveBeenCalled()
  })

  it('times out by killing the tree and resolves after close', async () => {
    const home = tempHome()
    const child = new FakeChild(113)
    const killed: number[] = []
    const sup = supervisor(home, {
      spawnImpl: () => child,
      killTreeImpl: async (pid) => {
        killed.push(pid)
        child.close(null, 'SIGKILL')
      },
    })
    const result = await sup.start(spec({ timeoutMs: 20 })).done
    expect(killed).toEqual([113])
    expect(result.timedOut).toBe(true)
    expect(result.failure?.code).toBe('spawn_timeout')
  })

  it('cancel kills the tree and resolves only after the child exits', async () => {
    const home = tempHome()
    const child = new FakeChild(114)
    const killed: number[] = []
    let closed = false
    const sup = supervisor(home, {
      spawnImpl: () => child,
      killTreeImpl: async (pid) => {
        killed.push(pid)
        closed = true
        child.close(null, 'SIGKILL')
      },
    })
    const handle = sup.start(spec())
    await handle.cancel()
    expect(closed).toBe(true)
    expect(killed).toEqual([114])
    const result = await handle.done
    expect(result.canceled).toBe(true)
  })

  it('classifies EACCES from a spawn error', async () => {
    const home = tempHome()
    const child = new FakeChild(0)
    child.pid = undefined
    const sup = supervisor(home, { spawnImpl: () => child })
    const handle = sup.start(spec())
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    child.fail(error)
    const result = await handle.done
    expect(result.failure).toMatchObject({
      code: 'spawn_executable_denied',
      evidence: { code: 'EACCES' },
    })
  })

  it('bounds dispose when a child never emits close', async () => {
    const home = tempHome()
    const child = new FakeChild(334)
    const sup = supervisor(home, {
      spawnImpl: () => child,
      killTreeImpl: async () => {},
      disposeTimeoutMs: 50,
    })
    sup.start(spec())
    const outcome = await Promise.race([
      sup.dispose().then(() => 'done'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 200)),
    ])
    expect(outcome).toBe('done')
  })

  it('reaps only its own pid table and dispose is idempotent', async () => {
    const home = tempHome()
    const fakeA = new FakeChild(221)
    const fakeB = new FakeChild(222)
    const killed: number[] = []
    const killTreeImpl = async (pid: number) => {
      killed.push(pid)
      if (pid === 221) fakeA.close(null, 'SIGKILL')
      if (pid === 222) fakeB.close(null, 'SIGKILL')
    }
    const spawnA = () => fakeA
    const spawnB = () => fakeB
    const a = supervisor(home, { id: 'sup-a', spawnImpl: spawnA, killTreeImpl })
    const b = supervisor(home, { id: 'sup-b', spawnImpl: spawnB, killTreeImpl })
    const handleA = a.start(spec())
    b.start(spec())

    // B's startup reap must not touch A's live pid.
    expect(await b.reapOrphans()).toBe(0)
    expect(killed).toEqual([])
    expect(fakeA.killed).toBe(false)
    expect(JSON.parse(fs.readFileSync(pidFile(home, 'sup-a'), 'utf8')).pids[0].pid).toBe(221)
    void handleA

    await a.dispose()
    expect(killed).toEqual([221])
    expect(fs.existsSync(pidFile(home, 'sup-a'))).toBe(false)

    await b.dispose()
    expect(killed).toEqual([221, 222])

    // A stale file that B did not create in this process is reaped by B alone.
    fs.mkdirSync(path.dirname(pidFile(home, 'sup-b')), { recursive: true })
    fs.writeFileSync(
      pidFile(home, 'sup-b'),
      JSON.stringify({ supervisorId: 'sup-b', pids: [{ pid: 333, startedAt: 1, command: 'x' }] }),
    )
    expect(await b.reapOrphans()).toBe(1)
    expect(killed).toEqual([221, 222, 333])
    await b.dispose()
    expect(fs.existsSync(pidFile(home, 'sup-b'))).toBe(false)
  })
})
