/**
 * Per-App supervisor isolation: two supervisors sharing one home must keep
 * separate pid tables, and disposing one must not touch the other's children.
 */
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createProcessSupervisor } from '../../../runtime/capabilities/process-supervisor.js'

class FakeChild extends EventEmitter {
  pid: number
  killed: NodeJS.Signals | null = null
  constructor(pid: number) {
    super()
    this.pid = pid
  }
  kill(signal: NodeJS.Signals = 'SIGKILL'): boolean {
    this.killed = signal
    queueMicrotask(() => this.emit('close', null, signal))
    return true
  }
}

const dirs: string[] = []

function tempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-process-orphans-'))
  dirs.push(dir)
  return dir
}

function pidFile(home: string, id: string): string {
  return path.join(home, 'state', 'supervisor', 'pids', id + '.json')
}

function appSupervisor(home: string, id: string, child: FakeChild) {
  return createProcessSupervisor({
    homeDir: home,
    supervisorId: id,
    preflight: false,
    spawnImpl: () => child as never,
    killTreeImpl: async (pid: number) => {
      if (pid === child.pid) child.kill('SIGKILL')
    },
  })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('per-App process supervisors', () => {
  it('keeps two pid tables separate and dispose removes only its own file', async () => {
    const home = tempHome()
    const childA = new FakeChild(7101)
    const childB = new FakeChild(7102)
    const a = appSupervisor(home, 'app-a', childA)
    const b = appSupervisor(home, 'app-b', childB)

    a.start({ command: 'blender', args: [], timeoutMs: 0 })
    b.start({ command: 'blender', args: [], timeoutMs: 0 })
    expect(JSON.parse(fs.readFileSync(pidFile(home, 'app-a'), 'utf8')).pids).toEqual([
      expect.objectContaining({ pid: 7101 }),
    ])
    expect(JSON.parse(fs.readFileSync(pidFile(home, 'app-b'), 'utf8')).pids).toEqual([
      expect.objectContaining({ pid: 7102 }),
    ])

    await a.dispose()
    expect(fs.existsSync(pidFile(home, 'app-a'))).toBe(false)
    expect(fs.existsSync(pidFile(home, 'app-b'))).toBe(true)
    expect(childA.killed).toBe('SIGKILL')
    expect(childB.killed).toBeNull()

    // B's own live pid is never treated as an orphan.
    await expect(b.reapOrphans()).resolves.toBe(0)
    expect(childB.killed).toBeNull()

    await b.dispose()
    expect(fs.existsSync(pidFile(home, 'app-b'))).toBe(false)
    expect(childB.killed).toBe('SIGKILL')
  })
})
