import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as runtimeHome from '../../../runtime/home.js'
import * as dnnHome from '../../../src/features/dnn/home.js'
import * as spawnModule from '../../../src/host/backend/spawn.js'
import { PKG_ROOT } from '../../helpers/pkg'

const runtime: any = runtimeHome
const dnn: any = dnnHome
const spawn: any = spawnModule

const tmpDirs: string[] = []
function tmp(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-profile-home-' + name + '-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  runtimeHome.resetHomeCache()
  dnnHome.resetDnnHomeCache()
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

async function loadProfileModule(): Promise<any | null> {
  try {
    return await import('../../../src/host/profile.js')
  } catch {
    return null
  }
}

describe('profile-aware home resolution', () => {
  it('resolves env > profile > dsh_home > default with matching mirror modules', () => {
    const homedir = path.join(tmp('matrix'), 'user')
    const cases = [
      {
        env: {
          DSH_BLENDER_HOME: path.join(homedir, 'explicit'),
          DSH_BLENDER_PROFILE_HOME: path.join(homedir, 'profile'),
        },
        source: 'env',
      },
      {
        env: { DSH_BLENDER_PROFILE_HOME: path.join(homedir, 'profile'), DSH_HOME: '/dsh' },
        source: 'profile',
      },
      { env: { DSH_HOME: path.join(homedir, 'dsh') }, source: 'dsh_home' },
      { env: {}, source: 'default' },
    ]
    for (const entry of cases) {
      const host = runtime.resolveHome(entry.env, homedir)
      const mirrored = dnn.resolveDnnHome(entry.env, homedir)
      expect(host.source).toBe(entry.source)
      expect(mirrored).toEqual(host)
    }
  })

  it('derives profile homes under DSH_HOME/dsh-blender/profiles without scanning', () => {
    const root = tmp('profiles')
    const env = { DSH_HOME: path.join(root, '.dsh') }
    const web = runtime.resolveProfileHome('web', env, root)
    const desktop = runtime.resolveProfileHome('desktop', env, root)
    expect(web).toBe(
      path.join(
        path.join(root, '.dsh', 'dsh-blender'),
        'profiles',
        runtime.encodeProfileDir('web'),
      ),
    )
    expect(web).not.toBe(desktop)
    expect(dnn.resolveProfileHome('web', env, root)).toBe(web)

    // Existing files under profiles/ never turn a missing profile identity into a guess.
    fs.mkdirSync(web, { recursive: true })
    fs.mkdirSync(desktop, { recursive: true })
    const legacy = runtime.resolveHome(env, root)
    expect(legacy.source).toBe('dsh_home')
    expect(legacy.home).toBe(path.join(root, '.dsh', 'dsh-blender'))
  })

  it('keeps the shared root independent from profile home and explicit home', () => {
    const root = tmp('shared')
    const shared = path.join(root, 'custom-shared')
    const env = {
      DSH_HOME: path.join(root, '.dsh'),
      DSH_BLENDER_SHARED_HOME: shared,
    }
    const defaultProfile = runtime.resolveProfileHome('web', env, root)
    expect(defaultProfile.startsWith(path.join(root, '.dsh', 'dsh-blender', 'profiles'))).toBe(
      true,
    )
    expect(runtime.resolveSharedHome(env, root).root).toBe(path.resolve(shared))
    expect(dnn.resolveSharedHome(env, root).root).toBe(path.resolve(shared))

    const explicit = runtime.resolveHome(
      { ...env, DSH_BLENDER_HOME: path.join(root, 'explicit') },
      root,
    )
    expect(explicit.source).toBe('env')
    expect(explicit.home).toBe(path.resolve(path.join(root, 'explicit')))
    expect(runtime.resolveSharedHome({ ...env, DSH_BLENDER_HOME: path.join(root, 'explicit') }, root).root).toBe(
      path.resolve(shared),
    )
    // Changing the shared override must not move the profile home.
    expect(runtime.resolveProfileHome('web', env, root)).toBe(defaultProfile)
  })

  it('encodes profile identifiers into a single safe collision-free segment', () => {
    const encode = runtime.encodeProfileDir
    expect(typeof encode).toBe('function')
    expect(typeof dnn.encodeProfileDir).toBe('function')
    const inputs = [
      'web',
      'Web',
      '  web  ',
      'CON',
      'con',
      'NUL',
      'COM1',
      'lpt9',
      'a/b',
      'a\\b',
      '..',
      '../escape',
      '...',
      '',
      '   ',
      '桌面',
      'e\u0301',
      '\u00e9',
      'x'.repeat(200),
    ]
    const seen = new Map<string, string>()
    for (const input of inputs) {
      const dir = encode(input)
      expect(typeof dir).toBe('string')
      expect(dir).toMatch(/^[a-z0-9._-]+-[0-9a-f]{8}$/)
      expect(dir).not.toContain('/')
      expect(dir).not.toContain('\\')
      expect(dir).not.toContain(':')
      expect(dir).not.toBe('.')
      expect(dir).not.toBe('..')
      expect(dir.length).toBeLessThanOrEqual(49)
      expect(dir).not.toMatch(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|-|$)/i)
      expect(encode(input)).toBe(dir)
      expect(dnn.encodeProfileDir(input)).toBe(dir)
      const previous = seen.get(dir)
      if (previous !== undefined) expect(previous).toBe(input)
      seen.set(dir, input)
    }
    expect(encode('web')).not.toBe(encode('Web'))
    expect(encode('e\u0301')).not.toBe(encode('\u00e9'))
  })
})

describe('host profile resolution and Gateway environment', () => {
  it('prefers explicit DSH_BLENDER_HOME and treats it as non-profile', async () => {
    const mod = await loadProfileModule()
    expect(mod).toBeTruthy()
    const root = tmp('host-explicit')
    const explicit = path.join(root, 'explicit')
    const resolved = mod.resolveHostProfile({
      profileContext: { name: 'web' },
      env: { DSH_BLENDER_HOME: explicit, DSH_HOME: path.join(root, '.dsh') },
      homedir: root,
    })
    expect(resolved).toMatchObject({
      source: 'env',
      home: path.resolve(explicit),
      profileMode: false,
      legacy: false,
    })
    expect(resolved.sharedRoot).toBe(path.join(root, '.dsh', 'dsh-blender'))
  })

  it('derives profile mode from host profileContext and injects profile/shared env', async () => {
    const mod = await loadProfileModule()
    expect(mod).toBeTruthy()
    const root = tmp('host-profile')
    const env: NodeJS.ProcessEnv = {
      DSH_HOME: path.join(root, '.dsh'),
      DSH_BLENDER_SHARED_HOME: path.join(root, 'shared'),
    }
    const resolved = mod.resolveHostProfile({
      profileContext: { name: 'web', dir: path.join(root, '.dsh', 'profiles', 'web') },
      env,
      homedir: root,
    })
    expect(resolved).toMatchObject({
      profile: 'web',
      source: 'profile',
      profileMode: true,
      legacy: false,
      sharedRoot: path.resolve(path.join(root, 'shared')),
    })
    expect(resolved.home).toBe(
      path.join(
        path.join(root, '.dsh', 'dsh-blender'),
        'profiles',
        runtime.encodeProfileDir('web'),
      ),
    )
    const target: NodeJS.ProcessEnv = { ...env }
    mod.applyProfileEnvironment(resolved, target)
    expect(target.DSH_BLENDER_PROFILE_HOME).toBe(resolved.home)
    expect(target.DSH_BLENDER_SHARED_HOME).toBe(resolved.sharedRoot)
    expect(target.DSH_BLENDER_PROFILE).toBe('web')
    expect(target.DSH_BLENDER_HOME).toBeUndefined()
  })

  it('falls back to legacy without profile identity and never scans profiles dirs', async () => {
    const mod = await loadProfileModule()
    expect(mod).toBeTruthy()
    const root = tmp('host-legacy')
    const dshHome = path.join(root, '.dsh')
    fs.mkdirSync(path.join(dshHome, 'dsh-blender', 'profiles', 'web-12345678'), {
      recursive: true,
    })
    const resolved = mod.resolveHostProfile({ env: { DSH_HOME: dshHome }, homedir: root })
    expect(resolved).toMatchObject({
      source: 'dsh_home',
      home: path.join(dshHome, 'dsh-blender'),
      profileMode: false,
      legacy: true,
    })
    expect(resolved.profile).toBeNull()
  })

  it('passes hostId, profile home and shared root to the Gateway child environment', () => {
    const builder = spawn.gatewayChildEnv
    expect(typeof builder).toBe('function')
    const root = tmp('child-env')
    const profileHome = path.join(root, 'profile')
    const shared = path.join(root, 'shared')
    const env = builder({
      PATH: 'keep',
      DSH_HOST_ID: 'host-injected',
      DSH_BLENDER_PROFILE: 'web',
      DSH_BLENDER_PROFILE_HOME: profileHome,
      DSH_BLENDER_SHARED_HOME: shared,
    })
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(env.PATH).toBe('keep')
    expect(env.DSH_HOST_ID).toBe('host-injected')
    expect(env.DSH_BLENDER_PROFILE_HOME).toBe(profileHome)
    expect(env.DSH_BLENDER_SHARED_HOME).toBe(shared)
    expect(env.DSH_BLENDER_HOME).toBeUndefined()
  })

  it('reports profile source, shared root and legacy paths for doctor diagnostics', () => {
    const root = tmp('doctor-home')
    const profileHome = path.join(root, 'profile-home')
    const shared = path.join(root, 'shared-root')
    fs.mkdirSync(profileHome, { recursive: true })
    fs.writeFileSync(
      path.join(profileHome, 'dsh-blender.config.json'),
      JSON.stringify({ features: { dnn: true } }),
    )
    const env = {
      DSH_HOME: path.join(root, '.dsh'),
      DSH_BLENDER_PROFILE_HOME: profileHome,
      DSH_BLENDER_SHARED_HOME: shared,
      DSH_BLENDER_PROFILE: 'web',
    }
    const resolved: any = runtime.homeProfileView(env, root)
    expect(resolved).toMatchObject({
      source: 'profile',
      profile: 'web',
      home: profileHome,
      sharedRoot: path.resolve(shared),
      legacy: false,
    })
    expect(resolved.legacyPaths).toMatchObject({
      userConfig: path.join(root, '.dsh', 'dsh-blender.config.json'),
      sharedConfig: path.join(root, '.dsh', 'dsh-blender', 'dsh-blender.config.json'),
    })

    const legacyEnv = { DSH_HOME: path.join(root, '.dsh') }
    const legacy: any = runtime.homeProfileView(legacyEnv, root)
    expect(legacy).toMatchObject({
      source: 'dsh_home',
      profile: null,
      home: path.join(root, '.dsh', 'dsh-blender'),
      sharedRoot: path.join(root, '.dsh', 'dsh-blender'),
      legacy: true,
    })
    expect(legacy.legacyPaths.userConfig).toBe(
      path.join(root, '.dsh', 'dsh-blender.config.json'),
    )
  })
})
