import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as jobsStore from '../../../runtime/services/jobs/store.js'
import * as ledgerModule from '../../../runtime/execution/ledger/state.js'
import * as probeModule from '../../../runtime/config/probe.js'
import { resetHomeCache } from '../../../runtime/home.js'

const tmpDirs: string[] = []
function tmp(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-home-migration-' + name + '-'))
  tmpDirs.push(dir)
  return dir
}

const ENV_KEYS = [
  'DSH_BLENDER_HOME',
  'DSH_BLENDER_PROFILE_HOME',
  'DSH_BLENDER_SHARED_HOME',
  'DSH_BLENDER_PROFILE',
  'DSH_HOME',
]
const savedEnv: Record<string, string | undefined> = {}
for (const key of ENV_KEYS) savedEnv[key] = process.env[key]

function resetEnv(): void {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  resetHomeCache()
}

afterEach(() => {
  resetEnv()
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

async function loadMigration(): Promise<any | null> {
  try {
    return await import('../../../src/host/config-migration.js')
  } catch {
    return null
  }
}

function fixture(now = 1760000000000) {
  const root = tmp('fixture')
  const homedir = path.join(root, 'user')
  const dshHome = path.join(root, '.dsh')
  const legacySharedDir = path.join(dshHome, 'dsh-blender')
  const legacyUser = path.join(homedir, '.dsh', 'dsh-blender.config.json')
  const legacyShared = path.join(legacySharedDir, 'dsh-blender.config.json')
  const home = path.join(legacySharedDir, 'profiles', 'web-12345678')
  fs.mkdirSync(path.dirname(legacyUser), { recursive: true })
  fs.mkdirSync(legacySharedDir, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  const env: NodeJS.ProcessEnv = { DSH_HOME: dshHome }
  return {
    root,
    homedir,
    dshHome,
    legacySharedDir,
    legacyUser,
    legacyShared,
    home,
    env,
    now,
    options: { home, env, homedir, now: () => now },
  }
}

describe('legacy config migration', () => {
  it('merges recognized non-port keys once: shared overrides user, profile keys stay', async () => {
    const migration = await loadMigration()
    expect(migration).toBeTruthy()
    const f = fixture()
    fs.writeFileSync(
      path.join(f.home, 'dsh-blender.config.json'),
      JSON.stringify({ features: { dnn: true }, vision: { model: 'mine' } }),
    )
    fs.writeFileSync(
      f.legacyUser,
      JSON.stringify({
        features: { dnn: false, virtualGui: 'off', invalidFlag: 'x' },
        cache: { render: { maxEntries: 4 } },
        vision: { python: '/u/py', model: 'yolov5s' },
        blenderExe: '/b/blender',
        gatewayPort: 39877,
        httpPort: 39877,
        workerPort: 9879,
        addonHost: '127.0.0.1',
        addonPort: 9876,
        unknownKey: 1,
        removedThing: true,
      }),
    )
    fs.writeFileSync(
      f.legacyShared,
      JSON.stringify({
        features: { dnn: false, virtualGui: 'on', bogus: true },
        cache: { render: { maxEntries: 12, maxBytes: 1, ttlDays: 99 } },
        vision: {
          model: 'yolov5m',
          venv: 'relative/venv',
          dnn: { backend: 'onnxruntime', device: 'auto' },
        },
        gatewayPort: 40123,
        mystery: 2,
      }),
    )
    const userBytes = fs.readFileSync(f.legacyUser, 'utf8')
    const sharedBytes = fs.readFileSync(f.legacyShared, 'utf8')

    const result = migration.migrateLegacyConfig(f.options)
    expect(result).toMatchObject({ ok: true, status: 'migrated' })
    const config = JSON.parse(fs.readFileSync(path.join(f.home, 'dsh-blender.config.json'), 'utf8'))
    expect(config).toEqual({
      features: { dnn: true, virtualGui: 'on' },
      cache: { render: { maxEntries: 12 } },
      vision: {
        python: '/u/py',
        model: 'mine',
        dnn: { backend: 'onnxruntime', device: 'auto' },
      },
      blenderExe: '/b/blender',
    })
    expect(config).not.toHaveProperty('gatewayPort')
    expect(config).not.toHaveProperty('httpPort')
    expect(config).not.toHaveProperty('workerPort')
    expect(config).not.toHaveProperty('addonHost')
    expect(config).not.toHaveProperty('addonPort')

    const markerPath = path.join(f.home, '.dsh-blender-config-migration.json')
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
    expect(marker).toMatchObject({
      version: 1,
      completedAt: f.now,
      sources: [f.legacyUser, f.legacyShared],
    })
    expect(new Set(marker.ignoredPortKeys)).toEqual(
      new Set(['gatewayPort', 'httpPort', 'workerPort', 'addonHost', 'addonPort']),
    )
    for (const key of [
      'features.invalidFlag',
      'features.bogus',
      'cache.render.maxBytes',
      'cache.render.ttlDays',
      'vision.venv',
      'unknownKey',
      'removedThing',
      'mystery',
    ]) {
      expect(marker.ignoredKeys).toContain(key)
    }
    // Legacy files are read-only inputs.
    expect(fs.readFileSync(f.legacyUser, 'utf8')).toBe(userBytes)
    expect(fs.readFileSync(f.legacyShared, 'utf8')).toBe(sharedBytes)
  })

  it('writes a completion marker with empty sources even without legacy files', async () => {
    const migration = await loadMigration()
    expect(migration).toBeTruthy()
    const f = fixture()
    const result = migration.migrateLegacyConfig(f.options)
    expect(result).toMatchObject({ ok: true, status: 'migrated' })
    const marker = JSON.parse(
      fs.readFileSync(path.join(f.home, '.dsh-blender-config-migration.json'), 'utf8'),
    )
    expect(marker).toMatchObject({
      version: 1,
      completedAt: f.now,
      sources: [],
      ignoredPortKeys: [],
      ignoredKeys: [],
    })
  })

  it('seeds a new profile once; later edits/deletes of old files have no effect', async () => {
    const migration = await loadMigration()
    expect(migration).toBeTruthy()
    const f = fixture()
    fs.writeFileSync(f.legacyShared, JSON.stringify({ features: { dnn: true } }))
    expect(migration.migrateLegacyConfig(f.options)).toMatchObject({ ok: true, status: 'migrated' })
    const configPath = path.join(f.home, 'dsh-blender.config.json')
    const first = fs.readFileSync(configPath, 'utf8')

    fs.writeFileSync(f.legacyShared, JSON.stringify({ features: { dnn: false } }))
    const second = migration.migrateLegacyConfig(f.options)
    expect(second).toMatchObject({ ok: true, status: 'already_migrated' })
    expect(fs.readFileSync(configPath, 'utf8')).toBe(first)
    expect(JSON.parse(first)).toEqual({ features: { dnn: true } })

    fs.rmSync(f.legacyShared)
    expect(migration.migrateLegacyConfig(f.options)).toMatchObject({
      ok: true,
      status: 'already_migrated',
    })
    expect(fs.readFileSync(configPath, 'utf8')).toBe(first)
  })

  it('does not mark completion on parse/write failure and retries without losing profile keys', async () => {
    const migration = await loadMigration()
    expect(migration).toBeTruthy()
    const f = fixture()
    fs.writeFileSync(f.legacyShared, '{broken json')
    const failed = migration.migrateLegacyConfig(f.options)
    expect(failed).toMatchObject({ ok: false, status: 'retryable' })
    expect(fs.existsSync(path.join(f.home, '.dsh-blender-config-migration.json'))).toBe(false)
    expect(fs.existsSync(path.join(f.home, 'dsh-blender.config.json'))).toBe(false)

    // Doctor sees the unmarked profile with legacy files as retryable, not complete.
    const doctor: any = (probeModule as any).migrationDoctorView
    expect(typeof doctor).toBe('function')
    const before = doctor({
      home: f.home,
      env: { ...f.env, DSH_BLENDER_PROFILE_HOME: f.home },
      homedir: f.homedir,
    })
    expect(before).toMatchObject({ status: 'retryable', retryable: true })
    expect(before.legacyPaths.userConfig).toBe(f.legacyUser)
    expect(before.legacyPaths.sharedConfig).toBe(f.legacyShared)

    fs.writeFileSync(
      f.legacyShared,
      JSON.stringify({ features: { dnn: true }, gatewayPort: 39877 }),
    )
    fs.writeFileSync(
      path.join(f.home, 'dsh-blender.config.json'),
      JSON.stringify({ vision: { model: 'mine' } }),
    )
    const retried = migration.migrateLegacyConfig(f.options)
    expect(retried).toMatchObject({ ok: true, status: 'migrated' })
    expect(
      JSON.parse(fs.readFileSync(path.join(f.home, 'dsh-blender.config.json'), 'utf8')),
    ).toEqual({ vision: { model: 'mine' }, features: { dnn: true } })
    const after = doctor({
      home: f.home,
      env: { ...f.env, DSH_BLENDER_PROFILE_HOME: f.home },
      homedir: f.homedir,
    })
    expect(after).toMatchObject({ status: 'complete', retryable: false })
    expect(after.marker.ignoredPortKeys).toContain('gatewayPort')
  })

  it('reports not_applicable for explicit and legacy homes', async () => {
    const migration = await loadMigration()
    expect(migration).toBeTruthy()
    const doctor: any = (probeModule as any).migrationDoctorView
    expect(typeof doctor).toBe('function')
    const f = fixture()
    const explicit = doctor({
      home: f.home,
      env: { DSH_BLENDER_HOME: f.home, DSH_HOME: f.dshHome },
      homedir: f.homedir,
    })
    expect(explicit).toMatchObject({ status: 'not_applicable', retryable: false })
    const legacy = doctor({
      home: path.join(f.dshHome, 'dsh-blender'),
      env: { DSH_HOME: f.dshHome },
      homedir: f.homedir,
    })
    expect(legacy).toMatchObject({ status: 'not_applicable', retryable: false })
  })

  it('ignores invalid legacy option shapes and reports invalid config/marker states', async () => {
    const migration = await loadMigration()
    expect(migration).toBeTruthy()
    const f = fixture()
    fs.writeFileSync(
      f.legacyUser,
      JSON.stringify({
        blenderExe: '   ',
        leaseTtlMs: 0,
        features: {
          dnn: 'yes',
          virtualGui: '',
          virtualGuiMax: 0,
          extra: true,
        },
        cache: {
          other: true,
          render: { maxEntries: 0, maxBytes: 1, ttlDays: 99, extra: true },
        },
        vision: {
          python: 7,
          venv: 'relative/venv',
          model: 'bad model!',
          extra: true,
          dnn: { backend: 'opencv', device: 'auto', extra: true },
        },
      }),
    )
    fs.writeFileSync(
      f.legacyShared,
      JSON.stringify({ features: 'bad', vision: { dnn: { device: 'auto' } } }),
    )
    const migrated = migration.migrateLegacyConfig(f.options)
    expect(migrated).toMatchObject({ ok: true, status: 'migrated' })
    expect(
      JSON.parse(fs.readFileSync(path.join(f.home, 'dsh-blender.config.json'), 'utf8')),
    ).toEqual({ vision: { dnn: { device: 'auto' } } })
    expect(migrated.marker.ignoredKeys).toEqual(
      expect.arrayContaining([
        'blenderExe',
        'leaseTtlMs',
        'features.dnn',
        'features.virtualGui',
        'features.virtualGuiMax',
        'features.extra',
        'cache.other',
        'cache.render.maxEntries',
        'cache.render.maxBytes',
        'cache.render.ttlDays',
        'cache.render.extra',
        'vision.python',
        'vision.venv',
        'vision.model',
        'vision.extra',
        'vision.dnn.device',
        'vision.dnn.extra',
        'features',
      ]),
    )

    const profileInvalid = fixture()
    fs.writeFileSync(path.join(profileInvalid.home, 'dsh-blender.config.json'), '[]')
    expect(migration.migrateLegacyConfig(profileInvalid.options)).toMatchObject({
      ok: false,
      status: 'retryable',
      error: { code: 'profile_config_invalid' },
    })

    const legacyInvalid = fixture()
    fs.writeFileSync(legacyInvalid.legacyUser, '[]')
    expect(migration.migrateLegacyConfig(legacyInvalid.options)).toMatchObject({
      ok: false,
      status: 'retryable',
      error: { code: 'legacy_config_invalid' },
    })

    const markerInvalid = fixture()
    fs.writeFileSync(
      path.join(markerInvalid.home, '.dsh-blender-config-migration.json'),
      '{broken json',
    )
    expect(migration.migrateLegacyConfig(markerInvalid.options)).toMatchObject({
      ok: true,
      status: 'already_migrated',
      marker: null,
    })
  })
})

describe('profile mode disables legacy queue/jobs copying', () => {
  it('does not copy legacyWorkDirs queue/jobs into profile home, keeps the old copy behavior elsewhere', () => {
    const f = fixture()
    const legacyDir = path.join(f.root, 'legacy-work')
    const legacyQueue = path.join(legacyDir, 'state', 'queue.json')
    const legacyLedger = path.join(legacyDir, 'jobs', 'index.jsonl')
    fs.mkdirSync(path.dirname(legacyQueue), { recursive: true })
    fs.mkdirSync(path.dirname(legacyLedger), { recursive: true })
    fs.writeFileSync(legacyQueue, '{"version":2,"jobs":[]}')
    fs.writeFileSync(legacyLedger, '{"id":"job-old"}\n')

    process.env.DSH_BLENDER_PROFILE_HOME = f.home
    delete process.env.DSH_BLENDER_HOME
    delete process.env.DSH_HOME
    resetHomeCache()
    const profileQueue = path.join(f.home, 'queue', 'queue.json')
    const profileLedger = path.join(f.home, 'jobs', 'index.jsonl')
    expect(jobsStore.migrateLegacyQueueState(profileQueue, [legacyDir])).toEqual([])
    expect(fs.existsSync(profileQueue)).toBe(false)
    const migrateLedger = (ledgerModule as any).migrateLegacyLedger
    expect(typeof migrateLedger).toBe('function')
    migrateLedger(profileLedger, [legacyDir])
    expect(fs.existsSync(profileLedger)).toBe(false)

    // Explicit home keeps the old copy behavior.
    const explicitHome = path.join(f.root, 'explicit-home')
    process.env.DSH_BLENDER_HOME = explicitHome
    delete process.env.DSH_BLENDER_PROFILE_HOME
    resetHomeCache()
    const explicitQueue = path.join(explicitHome, 'queue', 'queue.json')
    const explicitLedger = path.join(explicitHome, 'jobs', 'index.jsonl')
    expect(jobsStore.migrateLegacyQueueState(explicitQueue, [legacyDir])).toMatchObject([
      { result: 'copied' },
    ])
    expect(fs.existsSync(explicitQueue)).toBe(true)
    migrateLedger(explicitLedger, [legacyDir])
    expect(fs.existsSync(explicitLedger)).toBe(true)
    // The legacy files themselves are never modified or deleted.
    expect(fs.readFileSync(legacyQueue, 'utf8')).toBe('{"version":2,"jobs":[]}')
    expect(fs.readFileSync(legacyLedger, 'utf8')).toBe('{"id":"job-old"}\n')
    // Legacy vision/runtime.json is not auto-distributed.
    const legacyVision = path.join(f.dshHome, 'dsh-blender', 'vision', 'runtime.json')
    fs.mkdirSync(path.dirname(legacyVision), { recursive: true })
    fs.writeFileSync(legacyVision, '{"version":1}')
    expect(fs.existsSync(path.join(f.home, 'vision', 'runtime.json'))).toBe(false)
    expect(fs.readFileSync(legacyVision, 'utf8')).toBe('{"version":1}')
  })
})
