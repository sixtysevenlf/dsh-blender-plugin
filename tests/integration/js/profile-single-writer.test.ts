import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it } from 'vitest'
import * as plugin from '../../../src/index.js'
import { createFakeContext } from '../../helpers/fake-context.js'
import * as runtimeHome from '../../../runtime/home.js'
import { resetDnnHomeCache } from '../../../src/features/dnn/home.js'
import { hostIdentity } from '../../../src/host/backend/host-id.js'

const runtime: any = runtimeHome
const tmpDirs: string[] = []
const disposers: Array<() => void> = []
const ENV_KEYS = [
  'DSH_BLENDER_HOME',
  'DSH_BLENDER_PROFILE_HOME',
  'DSH_BLENDER_SHARED_HOME',
  'DSH_BLENDER_PROFILE',
  'DSH_HOME',
]
const savedEnv: Record<string, string | undefined> = {}
for (const key of ENV_KEYS) savedEnv[key] = process.env[key]

function tmp(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-profile-lock-' + name + '-'))
  tmpDirs.push(dir)
  return dir
}

function setEnv(next: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    const value = next[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  runtimeHome.resetHomeCache()
  resetDnnHomeCache()
}

afterEach(() => {
  while (disposers.length) {
    try {
      disposers.pop()!()
    } catch {
      // best effort test cleanup
    }
  }
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  runtimeHome.resetHomeCache()
  resetDnnHomeCache()
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

async function loadProcessStart(): Promise<any | null> {
  try {
    return await import('../../../src/host/process-start.js')
  } catch {
    return null
  }
}

async function selfStartedAt(): Promise<number> {
  const mod = await loadProcessStart()
  if (mod) {
    if (typeof mod.selfProcessStartedAt === 'function') return mod.selfProcessStartedAt()
    if (typeof mod.readProcessStartedAt === 'function') {
      const value = mod.readProcessStartedAt(process.pid)
      if (typeof value === 'number') return value
    }
  }
  return Date.now()
}

async function loadLockModule(): Promise<any | null> {
  try {
    return await import('../../../src/host/profile-lock.js')
  } catch {
    return null
  }
}

function profileHomeFor(env: NodeJS.ProcessEnv, profile: string): string {
  return runtime.resolveProfileHome(profile, env, os.homedir())
}

function lockPathIn(home: string): string {
  return path.join(home, '.dsh-blender-profile.lock')
}

function readLock(file: string): any {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function writeLock(file: string, lock: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(lock))
}

function applyProfile(profile: string, port: number): ReturnType<typeof createFakeContext> {
  const fake = createFakeContext()
  ;(fake.ctx as any).profileContext = { name: profile }
  plugin.apply(fake.ctx as any, { autoStart: false, tui: false, port })
  disposers.push(fake.dispose)
  return fake
}

describe('profile single-writer lock', () => {
  it('acquires an identity lock in apply even when autoStart is false and releases on dispose', async () => {
    const root = tmp('acquire')
    setEnv({ DSH_HOME: path.join(root, '.dsh') })
    const home = profileHomeFor(process.env, 'web')
    const lockPath = lockPathIn(home)
    const fake = applyProfile('web', 45993)
    expect(fake.tools).toHaveLength(6)
    expect(fs.existsSync(lockPath)).toBe(true)
    const lock = readLock(lockPath)
    expect(lock).toMatchObject({
      version: 1,
      pid: process.pid,
      hostId: hostIdentity(),
      processStartedAt: await selfStartedAt(),
    })
    expect(typeof lock.token).toBe('string')
    expect(lock.token.length).toBeGreaterThan(0)
    expect(fake.ctx.profileContext).toEqual({ name: 'web' })
    const disposer = disposers.pop()!
    disposer()
    expect(fs.existsSync(lockPath)).toBe(false)
  })

  it('fails closed for another live host before migrating config or exposing tools', async () => {
    const root = tmp('locked')
    const dshHome = path.join(root, '.dsh')
    setEnv({ DSH_HOME: dshHome })
    const home = profileHomeFor(process.env, 'web')
    fs.mkdirSync(path.join(dshHome, 'dsh-blender'), { recursive: true })
    fs.writeFileSync(
      path.join(dshHome, 'dsh-blender', 'dsh-blender.config.json'),
      JSON.stringify({ features: { dnn: true } }),
    )
    const lockPath = lockPathIn(home)
    const started = await selfStartedAt()
    writeLock(lockPath, {
      version: 1,
      hostId: 'other-host',
      pid: process.pid,
      processStartedAt: started,
      token: 'other-token',
    })
    const before = fs.readFileSync(lockPath, 'utf8')
    const fake = createFakeContext()
    ;(fake.ctx as any).profileContext = { name: 'web' }
    expect(() =>
      plugin.apply(fake.ctx as any, { autoStart: false, tui: false, port: 45994 }),
    ).toThrow(/profile_in_use/)
    expect(fake.tools).toHaveLength(0)
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(before)
    expect(fs.existsSync(path.join(home, 'dsh-blender.config.json'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.dsh-blender-config-migration.json'))).toBe(false)
  })

  it('waits for a bounded reload and releases only the lock token it owns', async () => {
    const root = tmp('reload')
    setEnv({ DSH_HOME: path.join(root, '.dsh') })
    const home = profileHomeFor(process.env, 'web')
    const lockPath = lockPathIn(home)
    const first = applyProfile('web', 45995)
    const lock1 = readLock(lockPath)
    const worker = new Worker(
      `const fs = process.getBuiltinModule('node:fs');
       const { workerData } = process.getBuiltinModule('node:worker_threads');
       setTimeout(() => { try { fs.unlinkSync(workerData) } catch {} }, 80)`,
      { eval: true, workerData: lockPath },
    )
    try {
      const second = applyProfile('web', 45996)
      expect(second.tools).toHaveLength(6)
      expect(fs.existsSync(lockPath)).toBe(true)
      const lock2 = readLock(lockPath)
      expect(lock2.hostId).toBe(hostIdentity())
      expect(lock2.token).toBeTruthy()
      expect(lock2.token).not.toBe(lock1.token)
      // The first instance lost ownership in the simulated reload; disposing it
      // must not delete the second instance's lock.
      first.dispose()
      expect(fs.existsSync(lockPath)).toBe(true)
      expect(readLock(lockPath).token).toBe(lock2.token)
      second.dispose()
      expect(fs.existsSync(lockPath)).toBe(false)
      await new Promise<void>((resolve) => worker.once('exit', () => resolve()))
    } finally {
      await worker.terminate().catch(() => {})
    }
  }, 15000)

  it('recovers from dead pid and pid reuse, but fails closed when the start time cannot be read', async () => {
    const root = tmp('stale')
    setEnv({ DSH_HOME: path.join(root, '.dsh') })
    const home = profileHomeFor(process.env, 'web')
    const lockPath = lockPathIn(home)

    const dead = spawnSync(process.execPath, ['-e', '']).pid!
    writeLock(lockPath, {
      version: 1,
      hostId: 'dead-host',
      pid: dead,
      processStartedAt: 123,
      token: 'dead-token',
    })
    applyProfile('web', 45997)
    expect(readLock(lockPath).pid).toBe(process.pid)
    expect(readLock(lockPath).token).not.toBe('dead-token')
    disposers.pop()!()
    expect(fs.existsSync(lockPath)).toBe(false)

    // Same pid as a live process but a different start time means pid reuse;
    // the stale lock is recovered.
    writeLock(lockPath, {
      version: 1,
      hostId: 'previous-host',
      pid: process.pid,
      processStartedAt: (await selfStartedAt()) - 60000,
      token: 'previous-token',
    })
    const afterReuse = applyProfile('web', 45998)
    expect(afterReuse.tools).toHaveLength(6)
    expect(readLock(lockPath).token).not.toBe('previous-token')
    disposers.pop()!()
    expect(fs.existsSync(lockPath)).toBe(false)

    // If the process start time cannot be queried, an occupied lock is never
    // treated as stale.
    writeLock(lockPath, {
      version: 1,
      hostId: 'other-host',
      pid: process.pid,
      processStartedAt: await selfStartedAt(),
      token: 'occupied-token',
    })
    const lockModule = await loadLockModule()
    expect(lockModule).toBeTruthy()
    const result = lockModule.acquireProfileLock({
      home,
      hostId: 'this-host',
      pid: process.pid,
      processStartedAt: await selfStartedAt(),
      readProcessStartedAt: () => null,
      reloadWaitMs: 10,
    })
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'profile_in_use' },
    })
    expect(readLock(lockPath).token).toBe('occupied-token')
    fs.rmSync(lockPath, { force: true })
  })

  it('does not create or require a lock for explicit or legacy homes', async () => {
    const root = tmp('no-lock')
    const explicit = path.join(root, 'explicit')
    const dshHome = path.join(root, '.dsh')
    setEnv({ DSH_BLENDER_HOME: explicit, DSH_HOME: dshHome })
    const explicitCtx = createFakeContext()
    plugin.apply(explicitCtx.ctx as any, { autoStart: false, tui: false, port: 45999 })
    disposers.push(explicitCtx.dispose)
    expect(fs.existsSync(lockPathIn(explicit))).toBe(false)
    expect(fs.existsSync(lockPathIn(path.join(dshHome, 'dsh-blender')))).toBe(false)
    disposers.pop()!()

    setEnv({ DSH_HOME: dshHome })
    const legacyCtx = createFakeContext()
    plugin.apply(legacyCtx.ctx as any, { autoStart: false, tui: false, port: 46000 })
    disposers.push(legacyCtx.dispose)
    expect(fs.existsSync(lockPathIn(path.join(dshHome, 'dsh-blender')))).toBe(false)
    disposers.pop()!()
  })
})
