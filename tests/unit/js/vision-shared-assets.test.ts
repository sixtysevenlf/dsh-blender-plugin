import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as runtimeModels from '../../../runtime/vision/models.js'
import {
  DEFAULT_DNN_VALUES,
  createRuntimeConfigStore,
  writeFileAtomic,
  writeRuntimeSnapshot,
} from '../../../runtime/vision/runtime-config.js'
import { dnnPaths, ensureGpuDiyAsset } from '../../../src/features/dnn/home.js'
import {
  appendModelsYamlEntries,
  COCO80_LABELS,
  downloadDnnPins,
  resetDnnDownloadForTests,
} from '../../../src/features/dnn/download.js'
import type { DnnPin } from '../../../src/features/dnn/pins.js'
import {
  createVisionInstaller,
  installLockPath,
  managedVenvPath,
  noticesPath,
  visionStatePath,
  installLogPath,
} from '../../../runtime/vision/installer.js'
import { selfProcessStartedAt } from '../../../src/host/process-start.js'

const roots: string[] = []

function tempBase(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vision-shared-'))
  roots.push(dir)
  return dir
}

function layout(): { base: string; profile: string; shared: string } {
  const base = tempBase()
  const profile = path.join(base, 'profile')
  const shared = path.join(base, 'shared')
  fs.mkdirSync(path.join(profile, 'vision'), { recursive: true })
  fs.mkdirSync(path.join(shared, 'vision', 'models'), { recursive: true })
  return { base, profile, shared }
}

function pin(overrides: Partial<DnnPin> = {}): DnnPin {
  return {
    id: 'yolov5n',
    filename: 'yolov5n.onnx',
    url: 'https://example.test/yolov5n.onnx',
    bytes: 4,
    sha256: '87e93f89f2be0db364e8be052f79f389e6c2da239831922e24513288af522a43',
    source: 'ultralytics/yolov5 v7.0',
    license: 'GPL-3.0',
    ...overrides,
  }
}

const BODY = new Uint8Array(Buffer.from('onnx'))

async function loadSharedLock(): Promise<any | null> {
  try {
    return await import('../../../runtime/vision/shared-lock.js')
  } catch {
    return null
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function liveLockRecord(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    pid: process.pid,
    processStartedAt: selfProcessStartedAt(),
    hostId: 'host-test',
    acquiredAt: Date.now(),
    ...overrides,
  }
}

afterEach(() => {
  resetDnnDownloadForTests()
  vi.restoreAllMocks()
  while (roots.length) fs.rmSync(roots.pop() as string, { recursive: true, force: true })
})

describe('vision dual roots', () => {
  it('keeps profile runtime files private and shared models/venv assets under the shared root', () => {
    const { profile, shared } = layout()
    expect(typeof (runtimeModels as Record<string, unknown>).visionPaths).toBe('function')
    const paths = (runtimeModels as any).visionPaths(profile, shared)
    expect(paths.profileHome).toBe(path.resolve(profile))
    expect(paths.visionDir).toBe(path.join(profile, 'vision'))
    expect(paths.runtimeJson).toBe(path.join(profile, 'vision', 'runtime.json'))
    expect(paths.runtimeState).toBe(path.join(profile, 'vision', 'runtime-state.json'))
    expect(paths.sharedRoot).toBe(path.resolve(shared))
    expect(paths.sharedVisionDir).toBe(path.join(shared, 'vision'))
    expect(paths.modelsDir).toBe(path.join(shared, 'vision', 'models'))
    expect(paths.modelsYml).toBe(path.join(shared, 'vision', 'models', 'models.yml'))
    expect(paths.venvDir).toBe(path.join(shared, 'vision', 'venv'))
    expect(paths.cacheDir).toBe(path.join(shared, 'vision', 'cache'))
    expect(paths.installLock).toBe(path.join(shared, 'vision', 'install.lock'))

    const host = dnnPaths(profile, shared)
    expect(host.visionDir).toBe(path.join(profile, 'vision'))
    expect(host.runtimeJson).toBe(path.join(profile, 'vision', 'runtime.json'))
    expect(host.runtimeState).toBe(path.join(profile, 'vision', 'runtime-state.json'))
    expect(host.sharedRoot).toBe(path.resolve(shared))
    expect(host.sharedVisionDir).toBe(path.join(shared, 'vision'))
    expect(host.modelsDir).toBe(path.join(shared, 'vision', 'models'))
    expect(host.modelsYml).toBe(path.join(shared, 'vision', 'models', 'models.yml'))
    expect(host.assetPath).toBe(path.join(shared, 'vision', 'models', 'GPU-DIY.md'))
    expect(host.venvDir).toBe(path.join(shared, 'vision', 'venv'))
    expect(host.cacheDir).toBe(path.join(shared, 'vision', 'cache'))
    expect(host.installLock).toBe(path.join(shared, 'vision', 'install.lock'))
    expect(host.installState).toBe(path.join(shared, 'vision', 'install-state.json'))
    expect(host.installLog).toBe(path.join(shared, 'vision', 'install.log'))
    expect(host.noticesPath).toBe(path.join(shared, 'vision', 'THIRD_PARTY_NOTICES.md'))

    expect(runtimeModels.visionModelsDir(profile, shared)).toBe(
      path.join(shared, 'vision', 'models'),
    )
    const scan = runtimeModels.scanVisionModels(profile, shared)
    expect(scan.dir).toBe(path.join(shared, 'vision', 'models'))
    expect(runtimeModels.modelsSnapshot(profile, shared).dir).toBe(
      path.join(shared, 'vision', 'models'),
    )
  })

  it('uses the shared models dir for GPU-DIY.md and never overwrites an existing file', () => {
    const { profile, shared } = layout()
    const target = path.join(shared, 'vision', 'models', 'GPU-DIY.md')
    const created = ensureGpuDiyAsset(profile, {
      sharedRoot: shared,
      assetText: '# shared asset\n',
    })
    expect(created).toMatchObject({ ok: true, path: target, created: true })
    expect(fs.readFileSync(target, 'utf8')).toBe('# shared asset\n')
    expect(fs.existsSync(path.join(profile, 'vision', 'models', 'GPU-DIY.md'))).toBe(false)

    fs.writeFileSync(target, 'user-owned')
    const second = ensureGpuDiyAsset(profile, {
      sharedRoot: shared,
      assetText: 'replacement',
    })
    expect(second).toMatchObject({ ok: true, path: target, created: false })
    expect(fs.readFileSync(target, 'utf8')).toBe('user-owned')
  })
})

describe('profile model selection and shared model reuse', () => {
  it('defaults every profile runtime to yolov5n without auto-downloading shared models', () => {
    const { profile, shared } = layout()
    fs.writeFileSync(
      path.join(shared, 'vision', 'models', 'models.yml'),
      '%YAML:1.0\n---\nqwen-vl:\n  model: qwen.onnx\n  width: 640\n  height: 640\n  postprocessing: yolov5\n',
    )
    expect(DEFAULT_DNN_VALUES.model).toBe('yolov5n')
    const store = createRuntimeConfigStore({ homeDir: profile, env: {}, now: () => 1000 })
    store.reconcile({ workerRunning: false })
    expect(store.getState().active?.values.model).toBe('yolov5n')
    expect(fs.existsSync(path.join(profile, 'vision', 'runtime.json'))).toBe(false)
    expect(fs.existsSync(path.join(shared, 'vision', 'runtime.json'))).toBe(false)
    expect(fs.existsSync(path.join(shared, 'vision', 'models', 'qwen.onnx'))).toBe(false)
  })

  it('isolates active model selection per profile runtime.json', () => {
    const base = tempBase()
    const profileA = path.join(base, 'a')
    const profileB = path.join(base, 'b')
    const shared = path.join(base, 'shared')
    for (const p of [profileA, profileB]) fs.mkdirSync(path.join(p, 'vision'), { recursive: true })
    fs.mkdirSync(path.join(shared, 'vision', 'models'), { recursive: true })

    writeRuntimeSnapshot(profileA, {
      version: 1,
      revision: 5,
      updatedAt: new Date(5000).toISOString(),
      values: { ...DEFAULT_DNN_VALUES, model: 'yolov5s' },
    })
    const a = createRuntimeConfigStore({ homeDir: profileA, env: {}, now: () => 1000 })
    const b = createRuntimeConfigStore({ homeDir: profileB, env: {}, now: () => 1000 })
    a.reconcile({ workerRunning: false })
    b.reconcile({ workerRunning: false })
    expect(a.getState().active?.values.model).toBe('yolov5s')
    expect(b.getState().active?.values.model).toBe('yolov5n')
    expect(fs.existsSync(path.join(profileA, 'vision', 'runtime.json'))).toBe(true)
    expect(fs.existsSync(path.join(profileB, 'vision', 'runtime.json'))).toBe(false)
    expect(fs.existsSync(path.join(shared, 'vision', 'runtime.json'))).toBe(false)
  })

  it('reuses an identical shared model without copying or downloading it again', async () => {
    const { profile, shared } = layout()
    const models = path.join(shared, 'vision', 'models')
    fs.writeFileSync(path.join(models, 'yolov5n.onnx'), BODY)
    fs.writeFileSync(
      path.join(models, 'models.yml'),
      '%YAML:1.0\n---\ncustom-model:\n  model: custom.onnx\n  width: 640\n  height: 640\n  postprocessing: yolov5\n',
    )
    let fetched = 0
    const p = pin({ sha256: sha256Hex(BODY) })
    const result = await downloadDnnPins(['yolov5n'], {
      home: profile,
      sharedRoot: shared,
      env: { DSH_BLENDER_SHARED_HOME: shared },
      pins: [p],
      fetchBytes: async () => {
        fetched += 1
        return BODY
      },
    })
    expect(result.ok).toBe(true)
    expect(result.items[0]).toMatchObject({ id: 'yolov5n', state: 'already' })
    expect(fetched).toBe(0)
    expect(fs.existsSync(path.join(profile, 'vision', 'models'))).toBe(false)
    expect(fs.readFileSync(path.join(models, 'yolov5n.onnx'))).toEqual(Buffer.from(BODY))
    const yml = fs.readFileSync(path.join(models, 'models.yml'), 'utf8')
    expect(yml).toContain('custom-model:')
    expect(yml).toContain('yolov5n:')
    expect(yml.match(/^yolov5n:/gm)).toHaveLength(1)
  })

  it('requires an explicit selection to switch away from the default model', () => {
    const { profile, shared } = layout()
    fs.writeFileSync(
      path.join(shared, 'vision', 'models', 'models.yml'),
      '%YAML:1.0\n---\nyolov5s:\n  model: yolov5s.onnx\n  width: 640\n  height: 640\n  postprocessing: yolov5\n',
    )
    const store = createRuntimeConfigStore({ homeDir: profile, env: {}, now: () => 1000 })
    expect(store.getState().active?.values.model).toBe('yolov5n')
    writeRuntimeSnapshot(profile, {
      version: 1,
      revision: 7,
      updatedAt: new Date(7000).toISOString(),
      values: { ...DEFAULT_DNN_VALUES, model: 'yolov5s' },
    })
    store.reconcile({ workerRunning: false })
    expect(store.getState().active?.values.model).toBe('yolov5s')
  })
})

describe('shared manifest, labels and install.lock', () => {
  it('serializes concurrent shared manifest read-modify-write and preserves existing keys', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { profile, shared } = layout()
    const models = path.join(shared, 'vision', 'models')
    const manifest = path.join(models, 'models.yml')
    fs.writeFileSync(manifest, 'existing:\n  model: existing.onnx\n')
    const append = async (id: string, delayMs: number) => {
      await lock.withSharedVisionLock(
        shared,
        async () => {
          await new Promise((resolve) => setTimeout(resolve, delayMs))
          const before = fs.readFileSync(manifest, 'utf8')
          writeFileAtomic(manifest, appendModelsYamlEntries(before, [id]))
        },
        { timeoutMs: 2000, retryMs: 5 },
      )
    }
    await Promise.all([append('yolov5n', 15), append('yolov5s', 1), append('yolov5m', 5)])
    const yml = fs.readFileSync(manifest, 'utf8')
    expect(yml).toContain('existing:')
    for (const id of ['yolov5n', 'yolov5s', 'yolov5m']) {
      expect(yml.match(new RegExp('^' + id + ':', 'gm'))).toHaveLength(1)
    }
    expect(fs.existsSync(installLockPath(shared))).toBe(false)
    // The lock serializes read-modify-write; concurrent waiters may append in any order.
    expect(runtimeModels.listConfiguredModelIds(profile, shared).sort()).toEqual(
      ['existing', 'yolov5n', 'yolov5s', 'yolov5m'].sort(),
    )
  })

  it('writes labels and manifest atomically and never overwrites existing labels', async () => {
    const { profile, shared } = layout()
    const models = path.join(shared, 'vision', 'models')
    const p = pin({ sha256: sha256Hex(BODY) })
    const renameSpy = vi.spyOn(fs, 'renameSync')
    const result = await downloadDnnPins(['yolov5n'], {
      home: profile,
      sharedRoot: shared,
      env: { DSH_BLENDER_SHARED_HOME: shared },
      pins: [p],
      fetchBytes: async () => BODY,
    })
    expect(result.ok).toBe(true)
    const destinations = renameSpy.mock.calls.map((call) => path.resolve(String(call[1])))
    expect(destinations).toContain(path.resolve(models, 'coco80.txt'))
    expect(destinations).toContain(path.resolve(models, 'models.yml'))
    expect(fs.readdirSync(models).filter((name) => name.includes('.tmp'))).toEqual([])
    expect(
      fs.readFileSync(path.join(models, 'coco80.txt'), 'utf8').trimEnd().split(/\r?\n/),
    ).toEqual([...COCO80_LABELS])

    const { profile: p2, shared: s2 } = layout()
    const models2 = path.join(s2, 'vision', 'models')
    fs.writeFileSync(path.join(models2, 'coco80.txt'), 'custom-label\n')
    const result2 = await downloadDnnPins(['yolov5n'], {
      home: p2,
      sharedRoot: s2,
      env: { DSH_BLENDER_SHARED_HOME: s2 },
      pins: [p],
      fetchBytes: async () => BODY,
    })
    expect(result2.ok).toBe(true)
    expect(fs.readFileSync(path.join(models2, 'coco80.txt'), 'utf8')).toBe('custom-label\n')
  })

  it('holds the single shared install.lock during model download and releases it', async () => {
    const { profile, shared } = layout()
    const p = pin({ sha256: sha256Hex(BODY) })
    let releaseFetch: () => void = () => {}
    let started: () => void = () => {}
    const fetchStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    const gate = new Promise<Uint8Array>((resolve) => {
      releaseFetch = () => resolve(BODY)
    })
    const pending = downloadDnnPins(['yolov5n'], {
      home: profile,
      sharedRoot: shared,
      env: { DSH_BLENDER_SHARED_HOME: shared },
      pins: [p],
      fetchBytes: async () => {
        started()
        return await gate
      },
    })
    await fetchStarted
    const lockFile = path.join(shared, 'vision', 'install.lock')
    expect(fs.existsSync(lockFile)).toBe(true)
    expect(fs.existsSync(path.join(profile, 'vision', 'install.lock'))).toBe(false)
    const record = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
    expect(record).toMatchObject({
      version: 1,
      pid: process.pid,
      hostId: expect.any(String),
      acquiredAt: expect.any(Number),
    })
    expect(Number.isFinite(record.processStartedAt)).toBe(true)
    releaseFetch()
    const outcome = await pending
    expect(outcome.ok).toBe(true)
    expect(fs.existsSync(lockFile)).toBe(false)
  })

  it('shares install.lock between download, manifest merge and installer', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { profile, shared } = layout()
    const lockFile = installLockPath(shared)
    expect(lockFile).toBe(path.join(shared, 'vision', 'install.lock'))
    expect(lock.sharedLockPath(shared)).toBe(lockFile)
    fs.mkdirSync(path.dirname(lockFile), { recursive: true })
    fs.writeFileSync(lockFile, JSON.stringify(liveLockRecord()))

    let fetched = 0
    const p = pin({ sha256: sha256Hex(BODY) })
    const download = await downloadDnnPins(['yolov5n'], {
      home: profile,
      sharedRoot: shared,
      env: { DSH_BLENDER_SHARED_HOME: shared },
      pins: [p],
      lockTimeoutMs: 40,
      lockRetryMs: 5,
      fetchBytes: async () => {
        fetched += 1
        return BODY
      },
    })
    expect(download.ok).toBe(false)
    expect(download.code).toBe('vision_install_busy')
    expect(fetched).toBe(0)

    let runs = 0
    const installer = createVisionInstaller({
      homeDir: profile,
      sharedRoot: shared,
      platform: 'win32',
      arch: 'x64',
      env: {},
      lockTimeoutMs: 40,
      lockRetryMs: 5,
      run: async () => {
        runs += 1
        return { code: 1, stdout: '', stderr: '' }
      },
      values: () => ({ python: '', venv: '', backend: 'opencv' }),
    })
    const status = await installer.ensureInstalled()
    expect(status.status).toBe('failed')
    expect(status.error?.code).toBe('vision_install_busy')
    expect(runs).toBe(0)
    expect(fs.existsSync(lockFile)).toBe(true)
    expect(fs.existsSync(path.join(profile, 'vision', 'install.lock'))).toBe(false)
  })

  it('maps installer shared paths to the shared root and keeps profile runtime separate', () => {
    const { profile, shared } = layout()
    expect(managedVenvPath(shared)).toBe(path.join(shared, 'vision', 'venv'))
    expect(visionStatePath(shared)).toBe(path.join(shared, 'vision', 'install-state.json'))
    expect(installLogPath(shared)).toBe(path.join(shared, 'vision', 'install.log'))
    expect(noticesPath(shared)).toBe(path.join(shared, 'vision', 'THIRD_PARTY_NOTICES.md'))
    expect(installLockPath(shared)).toBe(path.join(shared, 'vision', 'install.lock'))
    expect(dnnPaths(profile, shared).runtimeJson).not.toContain(path.join(shared, 'vision'))
  })
})

describe('shared install.lock semantics', () => {
  it('writes the fixed schema atomically and only releases its own lock', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { shared } = layout()
    expect(lock.sharedLockPath(shared)).toBe(path.join(shared, 'vision', 'install.lock'))
    const handle = await lock.acquireSharedVisionLock(shared, {
      hostId: 'host-a',
      pid: 4242,
      selfProcessStartedAt: () => 1_700_000_000_000,
      now: () => 1_700_000_001_000,
    })
    const file = lock.sharedLockPath(shared)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      pid: 4242,
      processStartedAt: 1_700_000_000_000,
      hostId: 'host-a',
      acquiredAt: 1_700_000_001_000,
    })
    handle.release()
    expect(fs.existsSync(file)).toBe(false)

    const other = await lock.acquireSharedVisionLock(shared, {
      hostId: 'host-b',
      pid: 4243,
      selfProcessStartedAt: () => 1_700_000_000_000,
      now: () => 1_700_000_001_000,
    })
    fs.writeFileSync(
      file,
      JSON.stringify({ ...liveLockRecord({ pid: 9999 }), acquiredAt: 1 }),
      'utf8',
    )
    other.release()
    expect(fs.existsSync(file)).toBe(true)
  })

  it('times out with a busy error and backoff while a live process holds the lock', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { shared } = layout()
    const file = path.join(shared, 'vision', 'install.lock')
    const existing = {
      version: 1,
      pid: 5001,
      processStartedAt: 1000,
      hostId: 'holder',
      acquiredAt: 1000,
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(existing), 'utf8')
    let clock = 2000
    const sleeps: number[] = []
    let error: unknown = null
    try {
      await lock.withSharedVisionLock(
        shared,
        () => {
          throw new Error('must not run')
        },
        {
          timeoutMs: 100,
          retryMs: 20,
          maxRetryMs: 30,
          now: () => clock,
          sleep: async (ms: number) => {
            sleeps.push(ms)
            clock += ms
          },
          isProcessAlive: () => true,
          readProcessStartedAt: () => 1000,
        },
      )
    } catch (e) {
      error = e
    }
    expect(error).toBeTruthy()
    expect((error as { code?: string }).code).toBe('vision_install_busy')
    expect(sleeps.length).toBeGreaterThan(1)
    expect(sleeps.every((ms) => ms > 0)).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(existing)
  })

  it('reclaims a lock whose process is dead', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { shared } = layout()
    const file = path.join(shared, 'vision', 'install.lock')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        pid: 6001,
        processStartedAt: 1000,
        hostId: 'dead',
        acquiredAt: 1000,
      }),
    )
    const handle = await lock.acquireSharedVisionLock(shared, {
      pid: 4242,
      hostId: 'host-new',
      selfProcessStartedAt: () => 5000,
      now: () => 6000,
      isProcessAlive: () => false,
      timeoutMs: 100,
      retryMs: 10,
    })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      pid: 4242,
      hostId: 'host-new',
      processStartedAt: 5000,
    })
    handle.release()
  })

  it('reclaims a lock whose pid was reused with a different start time', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { shared } = layout()
    const file = path.join(shared, 'vision', 'install.lock')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        pid: process.pid,
        processStartedAt: 1000,
        hostId: 'old-incarnation',
        acquiredAt: 1000,
      }),
    )
    const handle = await lock.acquireSharedVisionLock(shared, {
      pid: 4242,
      hostId: 'host-new',
      selfProcessStartedAt: () => 5000,
      now: () => 6000,
      isProcessAlive: () => true,
      readProcessStartedAt: () => 9000,
      timeoutMs: 100,
      retryMs: 10,
    })
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).hostId).toBe('host-new')
    handle.release()
  })

  it('fails closed when the holder start time cannot be read or the lock is malformed', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { shared } = layout()
    const file = path.join(shared, 'vision', 'install.lock')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const existing = {
      version: 1,
      pid: 7001,
      processStartedAt: 1000,
      hostId: 'holder',
      acquiredAt: 1000,
    }
    fs.writeFileSync(file, JSON.stringify(existing))
    let error: unknown = null
    try {
      await lock.acquireSharedVisionLock(shared, {
        pid: 4242,
        hostId: 'host-new',
        selfProcessStartedAt: () => 5000,
        isProcessAlive: () => true,
        readProcessStartedAt: () => null,
        timeoutMs: 50,
        retryMs: 10,
      })
    } catch (e) {
      error = e
    }
    expect((error as { code?: string }).code).toBe('vision_install_busy')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(existing)

    fs.writeFileSync(file, '{broken')
    error = null
    try {
      await lock.acquireSharedVisionLock(shared, {
        pid: 4242,
        hostId: 'host-new',
        selfProcessStartedAt: () => 5000,
        isProcessAlive: () => true,
        readProcessStartedAt: () => 1000,
        timeoutMs: 50,
        retryMs: 10,
      })
    } catch (e) {
      error = e
    }
    expect((error as { code?: string }).code).toBe('vision_install_busy')
    expect(fs.readFileSync(file, 'utf8')).toBe('{broken')
  })

  it('quarantines stale malformed locks while failing closed on a fresh empty lock', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    expect(lock.DEFAULT_LOCK_MALFORMED_STALE_MS).toBe(30_000)
    for (const raw of ['', '{broken']) {
      const { shared } = layout()
      const file = path.join(shared, 'vision', 'install.lock')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, raw)
      const old = new Date(Date.now() - 120_000)
      fs.utimesSync(file, old, old)
      const handle = await lock.acquireSharedVisionLock(shared, {
        pid: 4242,
        hostId: 'host-new',
        selfProcessStartedAt: () => 5000,
        now: () => Date.now(),
        timeoutMs: 100,
        retryMs: 5,
      })
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
        version: 1,
        pid: 4242,
        hostId: 'host-new',
      })
      const dir = path.dirname(file)
      const quarantined = fs
        .readdirSync(dir)
        .filter((name: string) => name.startsWith('install.lock.malformed-'))
      expect(quarantined).toHaveLength(1)
      expect(fs.readFileSync(path.join(dir, quarantined[0] as string), 'utf8')).toBe(raw)
      handle.release()
      expect(fs.existsSync(file)).toBe(false)
    }

    const { shared } = layout()
    const file = path.join(shared, 'vision', 'install.lock')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '')
    await expect(
      lock.acquireSharedVisionLock(shared, {
        pid: 4242,
        hostId: 'host-new',
        selfProcessStartedAt: () => 5000,
        now: () => Date.now(),
        timeoutMs: 40,
        retryMs: 5,
      }),
    ).rejects.toMatchObject({
      code: 'vision_install_busy',
      details: { reason: 'lock_malformed' },
    })
    expect(fs.statSync(file).size).toBe(0)
    expect(
      fs
        .readdirSync(path.dirname(file))
        .filter((name: string) => name.startsWith('install.lock.malformed-')),
    ).toEqual([])
  })

  it('fails closed when its own process start time is unavailable', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { shared } = layout()
    const file = path.join(shared, 'vision', 'install.lock')
    let error: unknown = null
    try {
      await lock.acquireSharedVisionLock(shared, {
        pid: 4242,
        hostId: 'host-new',
        selfProcessStartedAt: () => null,
        timeoutMs: 50,
        retryMs: 10,
      })
    } catch (e) {
      error = e
    }
    expect(error).toBeTruthy()
    expect((error as { code?: string }).code).toBe('vision_install_busy')
    expect(fs.existsSync(file)).toBe(false)
  })

  it('serializes concurrent holders', async () => {
    const lock = await loadSharedLock()
    expect(lock).not.toBeNull()
    const { shared } = layout()
    let active = 0
    let maxActive = 0
    const order: string[] = []
    const job = (name: string, waitMs: number) =>
      lock.withSharedVisionLock(
        shared,
        async () => {
          active += 1
          maxActive = Math.max(maxActive, active)
          order.push(name + ':start')
          await new Promise((resolve) => setTimeout(resolve, waitMs))
          order.push(name + ':end')
          active -= 1
        },
        { timeoutMs: 2000, retryMs: 5 },
      )
    await Promise.all([job('a', 25), job('b', 5)])
    expect(maxActive).toBe(1)
    expect(order.indexOf('a:end')).toBeLessThan(order.indexOf('b:start'))
  })
})
