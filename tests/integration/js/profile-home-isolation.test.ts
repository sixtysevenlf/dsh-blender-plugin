import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as runtimeHome from '../../../runtime/home.js'
import * as dnnHome from '../../../src/features/dnn/home.js'
import { JobStore } from '../../../runtime/services/jobs/store.js'
import { createLedgerStore } from '../../../runtime/execution/ledger/state.js'
import { loadConfig } from '../../../runtime/config/load.js'
import { PKG_ROOT } from '../../helpers/pkg'

const runtime: any = runtimeHome
const dnn: any = dnnHome
const tmpDirs: string[] = []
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-profile-isolation-' + name + '-'))
  tmpDirs.push(dir)
  return dir
}

function resetEnv(): void {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  runtimeHome.resetHomeCache()
  dnnHome.resetDnnHomeCache()
}

afterEach(() => {
  resetEnv()
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

function queuedRecord(id: string, owner: string): any {
  return {
    id,
    kind: 'headless',
    params: {},
    state: 'queued',
    priority: 0,
    slot: null,
    owner: { hostId: 'host-a', dshSessionId: 's1', agentId: owner },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: null,
    startedAt: null,
    finishedAt: null,
    pid: null,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
  }
}

describe('profile home isolation', () => {
  it('keeps two profiles distinct while sharing an independent runtime root', () => {
    const root = tmp('matrix')
    const dshHome = path.join(root, '.dsh')
    const shared = path.join(root, 'shared')
    const env = { DSH_HOME: dshHome, DSH_BLENDER_SHARED_HOME: shared }
    const web = runtime.resolveProfileHome('web', env, root)
    const desktop = runtime.resolveProfileHome('desktop', env, root)
    expect(web).not.toBe(desktop)
    expect(web.startsWith(path.join(dshHome, 'dsh-blender', 'profiles'))).toBe(true)
    expect(desktop.startsWith(path.join(dshHome, 'dsh-blender', 'profiles'))).toBe(true)
    expect(runtime.resolveSharedHome(env, root).root).toBe(path.resolve(shared))
    expect(dnn.resolveSharedHome(env, root)).toEqual(runtime.resolveSharedHome(env, root))
    expect(dnn.resolveProfileHome('web', env, root)).toBe(web)
  })

  it('isolates queue snapshots and ledgers between profile homes', () => {
    const root = tmp('state')
    const dshHome = path.join(root, '.dsh')
    const legacyQueue = path.join(dshHome, 'dsh-blender', 'queue', 'queue.json')
    fs.mkdirSync(path.dirname(legacyQueue), { recursive: true })
    fs.writeFileSync(legacyQueue, '{"schema":2,"jobs":[{"id":"legacy"}]}')

    const env = { DSH_HOME: dshHome }
    const webHome = runtime.resolveProfileHome('web', env, root)
    const desktopHome = runtime.resolveProfileHome('desktop', env, root)
    fs.mkdirSync(webHome, { recursive: true })
    fs.mkdirSync(desktopHome, { recursive: true })

    process.env.DSH_BLENDER_PROFILE_HOME = webHome
    delete process.env.DSH_BLENDER_HOME
    delete process.env.DSH_HOME
    runtimeHome.resetHomeCache()
    const webStore = new JobStore({ now: () => 1000 })
    expect(webStore.queueFile).toBe(path.join(webHome, 'queue', 'queue.json'))
    const webLedger = createLedgerStore()
    expect(path.resolve(webLedger.LEDGER)).toBe(path.join(webHome, 'jobs', 'index.jsonl'))
    webStore.put(queuedRecord('job-web', 'agent-web'))

    process.env.DSH_BLENDER_PROFILE_HOME = desktopHome
    runtimeHome.resetHomeCache()
    const desktopStore = new JobStore({ now: () => 1000 })
    expect(desktopStore.queueFile).toBe(path.join(desktopHome, 'queue', 'queue.json'))
    const desktopLedger = createLedgerStore()
    expect(path.resolve(desktopLedger.LEDGER)).toBe(path.join(desktopHome, 'jobs', 'index.jsonl'))
    webLedger.ledgerState()
    desktopLedger.ledgerState()
    desktopStore.put(queuedRecord('job-desktop', 'agent-desktop'))

    const webJobs = JSON.parse(fs.readFileSync(webStore.queueFile, 'utf8')).jobs
    const desktopJobs = JSON.parse(fs.readFileSync(desktopStore.queueFile, 'utf8')).jobs
    expect(webJobs.map((j: any) => j.id)).toEqual(['job-web'])
    expect(desktopJobs.map((j: any) => j.id)).toEqual(['job-desktop'])
    expect(fs.readFileSync(legacyQueue, 'utf8')).toBe('{"schema":2,"jobs":[{"id":"legacy"}]}')
  })

  it('loads config from each profile home without reading the other profile', () => {
    const root = tmp('config')
    const env = { DSH_HOME: path.join(root, '.dsh') }
    const webHome = runtime.resolveProfileHome('web', env, root)
    const desktopHome = runtime.resolveProfileHome('desktop', env, root)
    fs.mkdirSync(webHome, { recursive: true })
    fs.mkdirSync(desktopHome, { recursive: true })
    fs.writeFileSync(
      path.join(webHome, 'dsh-blender.config.json'),
      JSON.stringify({ addonPort: 9878 }),
    )
    fs.writeFileSync(
      path.join(desktopHome, 'dsh-blender.config.json'),
      JSON.stringify({ addonPort: 9879 }),
    )
    const read = (profileHome: string) =>
      loadConfig({
        env: {
          ...env,
          DSH_BLENDER_PROFILE_HOME: profileHome,
          DSH_BLENDER_SHARED_HOME: path.join(root, 'shared'),
        },
        home: profileHome,
        pkgRoot: PKG_ROOT,
        readFile: (file) => {
          if (file === path.join(profileHome, 'dsh-blender.config.json')) {
            return fs.readFileSync(file, 'utf8')
          }
          throw new Error('ENOENT ' + file)
        },
        detectBlender: (() => ({ exe: null, from: 'test' })) as never,
      })
    expect(read(webHome).config.addonPort).toBe(9878)
    expect(read(desktopHome).config.addonPort).toBe(9879)
  })
})
