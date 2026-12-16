import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveHome as resolveRuntimeHome } from '../../../runtime/home.js'
import * as runtimeHome from '../../../runtime/home.js'
import * as dnnHomeModule from '../../../src/features/dnn/home.js'
import {
  ensureDnnModelsDir,
  ensureGpuDiyAsset,
  GPU_DIY_FILENAME,
  dnnPaths,
  resetDnnHomeCache,
  resolveDnnHome,
} from '../../../src/features/dnn/home.js'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-blender-dnn-home-'))
  tempDirs.push(dir)
  return dir
}

function dual(): { home: string; shared: string } {
  const base = tempDir()
  const home = path.join(base, 'profile')
  const shared = path.join(base, 'shared')
  fs.mkdirSync(path.join(home, 'vision'), { recursive: true })
  fs.mkdirSync(path.join(shared, 'vision', 'models'), { recursive: true })
  return { home, shared }
}

afterEach(() => {
  resetDnnHomeCache()
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('host dnn home', () => {
  it('resolves DSH_BLENDER_HOME -> DSH_HOME/dsh-blender -> ~/.dsh/dsh-blender like runtime/home', () => {
    const homedir = path.join(tempDir(), 'user')
    const cases = [
      { env: { DSH_BLENDER_HOME: path.join(homedir, 'explicit') }, homedir },
      { env: { DSH_HOME: path.join(homedir, 'dsh') }, homedir },
      { env: {}, homedir },
      { env: { DSH_BLENDER_HOME: '  ', DSH_HOME: '  ' }, homedir },
    ]
    for (const c of cases) {
      const host = resolveDnnHome(c.env, c.homedir)
      const runtime = resolveRuntimeHome(c.env, c.homedir)
      expect(host.home).toBe(runtime.home)
      expect(host.source).toBe(runtime.source)
      expect(host.requestedFrom).toBe(runtime.requestedFrom)
    }
  })

  it('splits profile-private runtime paths from shared vision assets', () => {
    const { home, shared } = dual()
    const p = dnnPaths(home, shared)
    expect(p.home).toBe(path.resolve(home))
    expect(p.visionDir).toBe(path.join(home, 'vision'))
    expect(p.runtimeJson).toBe(path.join(home, 'vision', 'runtime.json'))
    expect(p.runtimeState).toBe(path.join(home, 'vision', 'runtime-state.json'))
    expect(p.sharedRoot).toBe(path.resolve(shared))
    expect(p.sharedVisionDir).toBe(path.join(shared, 'vision'))
    expect(p.modelsDir).toBe(path.join(shared, 'vision', 'models'))
    expect(p.modelsYml).toBe(path.join(shared, 'vision', 'models', 'models.yml'))
    expect(p.assetPath).toBe(path.join(shared, 'vision', 'models', GPU_DIY_FILENAME))
    expect(p.venvDir).toBe(path.join(shared, 'vision', 'venv'))
    expect(p.cacheDir).toBe(path.join(shared, 'vision', 'cache'))
    expect(p.installLock).toBe(path.join(shared, 'vision', 'install.lock'))
    expect(p.installState).toBe(path.join(shared, 'vision', 'install-state.json'))
    expect(p.installLog).toBe(path.join(shared, 'vision', 'install.log'))
    expect(p.noticesPath).toBe(path.join(shared, 'vision', 'THIRD_PARTY_NOTICES.md'))
    expect(p.probeScriptSuffix).toBe(path.join('runtime', 'vision', 'worker', 'probe.py'))
  })

  it('creates the shared models directory idempotently', () => {
    const { home, shared } = dual()
    const first = ensureDnnModelsDir(home, shared)
    expect(first).toBe(path.join(shared, 'vision', 'models'))
    expect(fs.statSync(first).isDirectory()).toBe(true)
    fs.writeFileSync(path.join(first, 'keep.txt'), 'keep')
    expect(ensureDnnModelsDir(home, shared)).toBe(first)
    expect(fs.existsSync(path.join(home, 'vision', 'models'))).toBe(false)
    expect(fs.readFileSync(path.join(first, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('copies GPU-DIY.md into shared models only when missing and never overwrites a user file', () => {
    const { home, shared } = dual()
    const modelsDir = ensureDnnModelsDir(home, shared)
    const target = path.join(modelsDir, GPU_DIY_FILENAME)
    const assetText = '# GPU DIY\n\n## 中文\n\n## English\n'
    const created = ensureGpuDiyAsset(home, { sharedRoot: shared, assetText })
    expect(created).toMatchObject({ ok: true, created: true, path: target })
    expect(fs.readFileSync(target, 'utf8')).toBe(assetText)

    fs.writeFileSync(target, 'my own notes')
    const skipped = ensureGpuDiyAsset(home, { sharedRoot: shared, assetText: 'replacement' })
    expect(skipped).toMatchObject({ ok: true, created: false, path: target })
    expect(fs.readFileSync(target, 'utf8')).toBe('my own notes')
  })

  it('reports a structured failure instead of throwing when the asset is unreadable', () => {
    const { home, shared } = dual()
    const result = ensureGpuDiyAsset(home, {
      sharedRoot: shared,
      readAsset: () => {
        throw new Error('boom')
      },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('gpu_diy_asset_unavailable')
      expect(result.message).toContain('boom')
    }
  })

  it('ships a bilingual GPU-DIY asset in shared models', () => {
    const { home, shared } = dual()
    const result = ensureGpuDiyAsset(home, { sharedRoot: shared })
    expect(result.ok).toBe(true)
    const text = fs.readFileSync(path.join(shared, 'vision', 'models', GPU_DIY_FILENAME), 'utf8')
    expect(text).toContain('## 中文')
    expect(text).toContain('## English')
    expect(text).toContain(
      'https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md',
    )
    expect(text).toContain('vision.venv')
    expect(text).toContain('vision.dnn.backend')
    expect(text).toContain('vision.dnn.device')
  })

  it('mirrors profile resolution, profile home and shared root from runtime/home', () => {
    const root = tempDir()
    const env = { DSH_HOME: path.join(root, '.dsh') }
    const profileEnv = { ...env, DSH_BLENDER_PROFILE_HOME: path.join(root, 'profile') }
    const host = dnnHomeModule.resolveDnnHome(profileEnv, root)
    const runtime = resolveRuntimeHome(profileEnv, root)
    expect(host).toEqual(runtime)
    expect(host.source).toBe('profile')
    expect(dnnHomeModule.resolveProfileHome('web', env, root)).toBe(
      runtimeHome.resolveProfileHome('web', env, root),
    )
    expect(
      dnnHomeModule.resolveSharedHome(
        { ...env, DSH_BLENDER_SHARED_HOME: path.join(root, 'shared') },
        root,
      ),
    ).toEqual(
      runtimeHome.resolveSharedHome(
        { ...env, DSH_BLENDER_SHARED_HOME: path.join(root, 'shared') },
        root,
      ),
    )
    expect(dnnHomeModule.encodeProfileDir('桌面/../CON')).toBe(
      runtimeHome.encodeProfileDir('桌面/../CON'),
    )
  })
})
