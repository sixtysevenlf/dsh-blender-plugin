import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { repoPath } from '../../../helpers/docs'

const read = (relative: string): string => fs.readFileSync(repoPath(relative), 'utf8')

describe('final-state addon pack invariants', () => {
  it('uses a positive allowlist and keeps docs/tests out of the npm package', () => {
    const pkg = JSON.parse(read('package.json')) as { files: string[] }
    expect(pkg.files).toContain('lib/index.js')
    expect(pkg.files).toContain('lib/client.js')
    expect(pkg.files).toContain('blender/python/**')
    expect(pkg.files).toContain('runtime/vision/worker/**/*.py')
    expect(pkg.files).toContain('runtime/vision/model-evidence.json')
    expect(pkg.files).toContain('runtime/vision/runtime-locks/*.json')
    expect(pkg.files).toContain('runtime/vision/assets/GPU-DIY.md')
    expect(pkg.files).toContain('runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md')
    expect(pkg.files).toContain('vendor/win-hidden-desktop/dsh-blender-hidden-desktop.exe')
    expect(pkg.files).toContain('vendor/win-hidden-desktop/build.json')
    // npm auto-includes these next to the addon zip; the allowlist declares them.
    expect(pkg.files).toContain('blender/addon/README.md')
    expect(pkg.files).toContain('blender/addon/LICENSE')
    expect(pkg.files).toContain('!lib/client.next.js')
    expect(pkg.files).toContain('!lib/surfaces/web/**')
    expect(pkg.files.some((entry) => entry === 'docs')).toBe(false)
    expect(pkg.files.some((entry) => entry === 'tests')).toBe(false)
    expect(pkg.files.some((entry) => entry.startsWith('!tests/'))).toBe(false)
  })

  it('keeps package metadata and the add-on manifest on the same release', () => {
    const pkg = JSON.parse(read('package.json')) as { version: string; engines?: { node?: string } }
    expect(pkg.version).toBe('3.1.0-alpha.2')
    expect(pkg.engines?.node).toBe('^24.22.3 || >=26.13.1')
    const manifest = read('blender/addon/dsh_blender_bridge/blender_manifest.toml')
    expect(manifest).toContain('version = "2.1.1"')
    expect(read('blender/addon/dsh_blender_bridge/gateway_schema.py')).toContain(
      'ADDON_PROTOCOL_VERSION = 13',
    )
  })

  it('ships the zip package and no legacy single-file addon entry', () => {
    const zip = repoPath('blender', 'addon', 'dsh_blender_bridge.zip')
    expect(fs.existsSync(zip)).toBe(true)
    expect(fs.statSync(zip).size).toBeGreaterThan(1000)
    expect(fs.existsSync(repoPath('blender', 'addon', 'dsh_blender_bridge.py'))).toBe(false)
  })

  it('ships exactly one Blender extension package and no legacy single-file entry', () => {
    const zips = fs
      .readdirSync(repoPath('blender', 'addon'))
      .filter((name) => name.endsWith('.zip'))
      .sort()
    expect(zips).toEqual(['dsh_blender_bridge.zip'])
    expect(fs.existsSync(repoPath('blender', 'addon', 'dsh_blender_bridge.py'))).toBe(false)
    const manifest = read('blender/addon/dsh_blender_bridge/blender_manifest.toml')
    expect(manifest).toContain('type = "add-on"')
    expect(manifest).toContain('blender_version_min = "4.2.0"')
  })

  it('installs the add-on as a Blender extension, never through the legacy Add-ons installer', () => {
    const installDocs: Array<[string, string]> = [
      ['README.md', read('README.md')],
      ['docs/zh/README.md', read('docs/zh/README.md')],
      ['blender/addon/README.md', read('blender/addon/README.md')],
      ['docs/操作教程.md', read('docs/操作教程.md')],
      ['docs/给第三方的安装清单.md', read('docs/给第三方的安装清单.md')],
      ['docs/部署SOP.md', read('docs/部署SOP.md')],
      ['docs/AI-安装提示词.md', read('docs/AI-安装提示词.md')],
      ['tests/e2e/addon_reverse_connect.mjs', read('tests/e2e/addon_reverse_connect.mjs')],
    ]
    for (const [path, text] of installDocs.slice(0, 7)) {
      expect(text, path + ' must use Extensions ▸ Install from Disk').toMatch(
        /Preferences\s*(?:>|▸)\s*Extensions\s*(?:>|▸)\s*Install from Disk/,
      )
      expect(text, path + ' must not document Add-ons ▸ Install').not.toMatch(
        /Preferences\s*(?:>|▸)\s*Add-ons\s*(?:>|▸)\s*Install/,
      )
    }
    {
      const [path, text] = installDocs[7]
      expect(text, path + ' must not use the legacy add-on installer').not.toContain(
        'preferences.addon_install',
      )
      expect(text, path + ' must not enable the legacy module name').not.toContain(
        'addon_utils.enable("dsh_blender_bridge"',
      )
    }
  })

  it('has no runtime flat shims and no retired host entry files', () => {
    const flat = fs.readdirSync(repoPath('runtime')).filter((f) => f.endsWith('.py'))
    expect(flat).toEqual([])
    expect(fs.existsSync(repoPath('src', 'tui-host.ts'))).toBe(false)
    expect(fs.existsSync(repoPath('runtime', 'execution', 'headless.ts'))).toBe(false)
  })
})
