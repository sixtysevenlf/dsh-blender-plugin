// First import: sets DSH_BLENDER_HOME before the runtime modules below load.
import { PASS_HOME as HOME_DIR } from '../../helpers/pass-home'

import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SpawnJobExecutor } from '../../../runtime/services/jobs/executors/index.js'
import { buildJobArgs } from '../../../runtime/services/jobs/executors/spawn.js'
import { blenderPath } from '../../../runtime/config/platform.js'
import type { JobRecord } from '../../../runtime/services/jobs/model.js'

afterAll(() => {
  fs.rmSync(HOME_DIR, { recursive: true, force: true })
})

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pass-exec-'))
}

function job(params: Record<string, unknown>): JobRecord {
  return {
    id: 'job-passes',
    kind: 'render',
    params: { kind: 'render', ...params },
    state: 'assigned',
    priority: 0,
    slot: 'gpu',
    owner: { hostId: 'h', dshSessionId: 'ds', agentId: 'main' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: 1,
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

describe('render passes: fixed executor entry (5.2)', () => {
  it('writes render_passes.py + render-config.json and runs only that entry', () => {
    const dir = tempDir()
    const outdir = path.join(dir, 'out')
    const built = buildJobArgs(
      job({
        file: 'C:/scenes/room.blend',
        passes: ['beauty', 'depth'],
        frames: [1, 2],
        resolution: [64, 48],
        samples: 8,
        engine: 'CYCLES',
        format: 'PNG',
        outdir,
      }),
      dir,
      (p) => blenderPath(p, null, false),
    )
    const scriptPath = path.join(dir, 'render_passes.py')
    const configPath = path.join(dir, 'render-config.json')
    expect(fs.existsSync(scriptPath)).toBe(true)
    expect(fs.existsSync(configPath)).toBe(true)
    const script = fs.readFileSync(scriptPath, 'utf8')
    expect(script).toContain('PASSES_DONE')
    expect(script).toContain('PASSES_ERROR')
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    expect(config).toMatchObject({
      passes: ['beauty', 'depth'],
      frames: [1, 2],
      outdir,
      resolution: [64, 48],
      samples: 8,
      engine: 'CYCLES',
      format: 'PNG',
    })
    expect(config.manifestVersion).toBeGreaterThanOrEqual(1)
    // -b --factory-startup <file> --python <fixed script> -- <config>
    // The scene path goes through the same host-to-Blender mapping as render
    // jobs: on Windows that is a backslash form, on WSL a Windows path.
    expect(built.args.slice(0, 3)).toEqual([
      '-b',
      '--factory-startup',
      blenderPath('C:/scenes/room.blend', null, false),
    ])
    expect(built.args).toContain('--python')
    expect(built.args[built.args.indexOf('--python') + 1]).toBe(scriptPath)
    expect(built.args[built.args.indexOf('--python') + 2]).toBe('--')
    expect(built.args[built.args.length - 1]).toBe(configPath)
    expect(built.args).not.toContain('--python-expr')
    // A Python crash must fail the job, and only the bundled entry may run.
    expect(built.args).toContain('--python-exit-code')
    expect(built.args[built.args.indexOf('--python-exit-code') + 1]).toBe('2')
    expect(built.args).toContain('--disable-autoexec')
    // The pass script owns the frame loop; -a would render without manifests.
    expect(built.args).not.toContain('-a')
    expect(built.outdir).toBe(outdir)
  })

  it('never forwards caller Python into the pass entry', () => {
    const dir = tempDir()
    const built = buildJobArgs(
      job({
        file: 'C:/scenes/room.blend',
        passes: ['depth'],
        outdir: path.join(dir, 'out'),
        script: 'print("caller code")',
        script_file: 'C:/evil/caller.py',
      }),
      dir,
    )
    const script = fs.readFileSync(path.join(dir, 'render_passes.py'), 'utf8')
    expect(script).not.toContain('caller code')
    expect(script).not.toContain('evil')
    expect(built.args).not.toContain('C:/evil/caller.py')
    expect(fs.existsSync(path.join(dir, 'job.py'))).toBe(false)
  })

  it('keeps the legacy render command when passes is absent', () => {
    const dir = tempDir()
    const built = buildJobArgs(
      job({ file: 'C:/scenes/room.blend', frames: [1, 2], outdir: path.join(dir, 'out') }),
      dir,
    )
    expect(built.args).toContain('--python-expr')
    expect(built.args).not.toContain('--python')
    expect(built.args.slice(-5)).toEqual(['-s', '1', '-e', '2', '-a'])
    expect(fs.existsSync(path.join(dir, 'render_passes.py'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'render-config.json'))).toBe(false)
  })

  it('rejects an empty or malformed pass list instead of silently rendering legacy', async () => {
    const executor = new SpawnJobExecutor({ blenderExe: 'C:/blender.exe', tempRoot: tempDir() })
    for (const passes of [[], ['beauty', 3], ['  ']]) {
      const handle = executor.start(job({ file: 'C:/scenes/room.blend', passes }))
      expect(handle.pid).toBeNull()
      const result = await handle.done
      expect(result.error?.code).toBe('render_config_invalid')
      expect(result.error?.stage).toBe('config')
      expect(result.exitCode).toBeNull()
    }
  })

  it('falls back to a per-job render dir when no outdir or output is given', () => {
    const dir = tempDir()
    const built = buildJobArgs(job({ passes: ['alpha'] }), dir)
    expect(built.outdir).toBe(path.join(HOME_DIR, 'queue', 'staging', 'renders', 'job-passes'))
    expect(fs.existsSync(built.outdir as string)).toBe(true)
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'render-config.json'), 'utf8'))
    expect(config.outdir).toBe(built.outdir)
    fs.rmSync(built.outdir as string, { recursive: true, force: true })
  })
})

describe('render resolution parameter (issue #110)', () => {
  const file = 'C:/scenes/room.blend'

  it('applies a JSON-string resolution on both render paths instead of dropping it', () => {
    const legacy = buildJobArgs(job({ file, resolution: '[256, 128]' }), tempDir())
    const prelude = legacy.args[legacy.args.indexOf('--python-expr') + 1]
    expect(prelude).toContain('s.render.resolution_x=256\ns.render.resolution_y=128')

    const dir = tempDir()
    buildJobArgs(job({ file, passes: ['beauty'], resolution: '[256, 128]' }), dir)
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'render-config.json'), 'utf8'))
    expect(config.resolution).toEqual([256, 128])
  })

  it('rejects an unusable resolution before Blender starts', async () => {
    const executor = new SpawnJobExecutor({ blenderExe: 'C:/blender.exe', tempRoot: tempDir() })
    for (const resolution of ['256x128', '[256]', [256], [0, 128], [256, 'tall'], { w: 256 }]) {
      for (const passes of [undefined, ['beauty']]) {
        const handle = executor.start(job({ file, passes, resolution }))
        expect(handle.pid).toBeNull()
        const result = await handle.done
        expect(result.error?.code).toBe('invalid_params')
        expect(result.error?.stage).toBe('config')
        expect(result.error?.evidence).toMatchObject({ param: 'resolution' })
      }
    }
  })
})
