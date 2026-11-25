import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JobQueue, QueueError } from '../../../runtime/core/queue/manager.js'
import { MemoryJobStore, JsonJobStore } from '../../../runtime/core/queue/store.js'
import type { JobExecutor, JobHandle, JobRecord } from '../../../runtime/core/queue/types.js'
import { JobSurface, callerFromHeaders } from '../../../runtime/core/queue/handler.js'
import { SpawnJobExecutor, buildJobArgs } from '../../../runtime/core/queue/spawn-executor.js'
import type { CallerIdentity } from '../../../runtime/core/sessions/types.js'
import { createPySource } from '../../../runtime/kernel/python-source.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
const PY_ROOT = createRuntimeEnv().paths.PY_ROOT

const { pyPreloadExpr } = createPySource({ pyRoot: PY_ROOT, blenderExe: null, isWsl: false })

const main = (over: Partial<CallerIdentity> = {}): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
  ...over,
})
const sub = (over: Partial<CallerIdentity> = {}): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-sub',
  parentAgentId: 'agent-main',
  role: 'subagent',
  ...over,
})
const other = (): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-2',
  agentId: 'agent-other',
  role: 'main',
})

interface Start {
  job: JobRecord
  resolve: (r: Awaited<JobHandle['done']>) => void
  cancel: ReturnType<typeof vi.fn>
}

class FakeExecutor implements JobExecutor {
  starts: Start[] = []
  start(job: JobRecord): JobHandle {
    let resolve!: Start['resolve']
    const done = new Promise<Awaited<JobHandle['done']>>((r) => {
      resolve = r
    })
    const cancel = vi.fn()
    this.starts.push({ job, resolve, cancel })
    return { pid: 1000 + this.starts.length, done, cancel }
  }
  finish(index = 0, exitCode = 0): void {
    this.starts[index].resolve({ exitCode, signal: null, stdout: 'ok', stderr: '' })
  }
}

function setup(
  over: { capacity?: Record<string, number>; reserved?: number; store?: MemoryJobStore } = {},
) {
  const executor = new FakeExecutor()
  const store = over.store || new MemoryJobStore()
  let id = 0
  const queue = new JobQueue({
    executor,
    store,
    capacity: over.capacity,
    reservedGpu: () => over.reserved || 0,
    id: () => 'job-' + ++id,
    now: () => 1000 + id,
  })
  return { queue, executor, store }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('3.1 job queue', () => {
  it('submit returns one job id immediately and uses it for later operations', () => {
    const { queue, executor } = setup()
    const job = queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    expect(job.id).toMatch(/^job-/)
    expect(['queued', 'assigned', 'running']).toContain(job.state)
    expect(executor.starts).toHaveLength(1)
    expect(queue.status(job.id)?.id).toBe(job.id)
    expect(queue.list().map((j) => j.id)).toEqual([job.id])
  })

  it('rejects a render script and an unknown kind', () => {
    const { queue } = setup()
    expect(() => queue.submit(main(), { kind: 'render', script: 'print(1)' })).toThrow(QueueError)
    expect(() => queue.submit(main(), { kind: 'other' })).toThrow(QueueError)
  })

  it('does not oversell the GPU slot, while headless uses a CPU slot', async () => {
    const { queue, executor } = setup()
    const first = queue.submit(main(), { kind: 'render', file: 'a.blend', frames: '1' })
    const second = queue.submit(main(), { kind: 'render', file: 'b.blend', frames: '1' })
    const cpu = queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    expect(executor.starts).toHaveLength(2)
    expect(queue.status(first.id)?.state).toBe('running')
    expect(queue.status(second.id)?.state).toBe('queued')
    expect(queue.status(cpu.id)?.state).toBe('running')
    executor.finish(0)
    await Promise.resolve()
    expect(queue.status(second.id)?.state).toBe('running')
    expect(queue.perf().slots).toMatchObject({
      gpu: { used: 1, total: 1 },
      cpu: { used: 1, total: 2 },
    })
  })

  it('rejects a full pending queue with QUEUE_FULL instead of waiting', () => {
    const { queue } = setup({ capacity: { pending: 2 } })
    queue.submit(main(), { kind: 'render', file: 'a.blend' })
    queue.submit(main(), { kind: 'render', file: 'b.blend' })
    const t0 = performance.now()
    try {
      queue.submit(main(), { kind: 'render', file: 'c.blend' })
      throw new Error('expected queue full')
    } catch (e) {
      const elapsedMs = performance.now() - t0
      expect(e).toBeInstanceOf(QueueError)
      expect((e as QueueError).failure.code).toBe('QUEUE_FULL')
      expect((e as QueueError).failure.evidence.limit).toBe(2)
      // 3.6：队列满的决策是立即返回，不等待队列空位（queue 预算 ≤3s，决策 ≤100ms）。
      expect(elapsedMs).toBeLessThan(100)
    }
  })

  it('records every transition and keeps terminal states immutable', async () => {
    const { queue, executor } = setup()
    const job = queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    executor.finish(0)
    await Promise.resolve()
    const done = queue.status(job.id)
    expect(done?.state).toBe('completed')
    expect(done?.events.map((e) => e.to)).toEqual(['queued', 'assigned', 'running', 'completed'])
    executor.starts[0].resolve({ exitCode: 7, signal: null, stdout: '', stderr: '' })
    expect(queue.status(job.id)?.state).toBe('completed')
  })

  it('marks a running job failed after a Gateway restart and never replays it', () => {
    const store = new MemoryJobStore()
    const first = setup({ store })
    const job = first.queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    expect(first.queue.status(job.id)?.state).toBe('running')
    const executor = new FakeExecutor()
    const second = new JobQueue({ executor, store, id: () => 'job-2' })
    const restored = second.status(job.id)
    expect(restored?.state).toBe('failed')
    expect(restored?.error?.code).toBe('gateway_restart')
    expect(restored?.events.map((e) => e.to)).toContain('failed')
    expect(executor.starts).toHaveLength(0)
  })

  it('cancels a running job once and keeps the canceled state', () => {
    const { queue, executor } = setup()
    const job = queue.submit(main(), { kind: 'render', file: 'a.blend' })
    const first = queue.cancel(main(), job.id)
    expect(first.canceled).toBe(true)
    expect(queue.status(job.id)?.state).toBe('canceled')
    expect(executor.starts[0].cancel).toHaveBeenCalledTimes(1)
    const again = queue.cancel(main(), job.id)
    expect(again.alreadyFinished).toBe(true)
    expect(queue.status(job.id)?.state).toBe('canceled')
  })

  it('restricts cancel to the owner, its parent, and the main agent', () => {
    const { queue } = setup()
    const job = queue.submit(sub(), { kind: 'render', file: 'a.blend' })
    expect(() => queue.cancel(other(), job.id)).toThrow(QueueError)
    expect(queue.status(job.id)?.state).not.toBe('canceled')
    expect(queue.cancel(main(), job.id).canceled).toBe(true)
  })

  it('explains quota and admits another owner instead of starving', () => {
    const { queue, executor } = setup({ capacity: { ownerQuota: 1 } })
    queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    const blocked = queue.submit(main(), { kind: 'headless', script: 'print(2)' })
    const otherJob = queue.submit(other(), { kind: 'headless', script: 'print(3)' })
    expect(queue.status(blocked.id)?.state).toBe('queued')
    expect(queue.status(blocked.id)?.decision?.reason).toBe('quota')
    expect(executor.starts.map((s) => s.job.id)).toContain(otherJob.id)
  })

  it('admits a higher priority job at the next slot boundary', async () => {
    const { queue, executor } = setup({ capacity: { gpu: 1, ownerQuota: 8 } })
    queue.submit(main(), { kind: 'render', file: 'running.blend' })
    const low = queue.submit(main(), { kind: 'render', file: 'low.blend', priority: 0 })
    const high = queue.submit(main(), { kind: 'render', file: 'high.blend', priority: 10 })
    expect(queue.status(low.id)?.state).toBe('queued')
    expect(queue.status(high.id)?.state).toBe('queued')
    executor.finish(0)
    await Promise.resolve()
    expect(queue.status(high.id)?.state).toBe('running')
    expect(queue.status(high.id)?.decision?.reason).toBe('priority')
    expect(queue.status(low.id)?.state).toBe('queued')
  })

  it('ties resource admission to a virtual-gui GPU reservation', () => {
    const { queue, executor } = setup({ reserved: 1 })
    const job = queue.submit(main(), { kind: 'render', file: 'a.blend' })
    expect(queue.status(job.id)?.state).toBe('queued')
    expect(queue.status(job.id)?.decision?.reason).toBe('virtual_gui')
    expect(executor.starts).toHaveLength(0)
  })

  it('times a bounded wait out without canceling the job', async () => {
    vi.useFakeTimers()
    const { queue } = setup()
    const job = queue.submit(main(), { kind: 'render', file: 'a.blend' })
    const pending = queue.wait(main(), job.id, 1000)
    await vi.advanceTimersByTimeAsync(1200)
    const result = await pending
    expect(result.waitTimedOut).toBe(true)
    expect(queue.status(job.id)?.state).toBe('running')
  })
})

describe('3.1 internal queue surface', () => {
  it('covers render and headless submission through one handler', async () => {
    vi.useFakeTimers()
    const { queue } = setup()
    const surface = new JobSurface(queue)
    const render = await surface.handle(main(), {
      op: 'submit',
      kind: 'render',
      file: 'scene.blend',
    })
    const headless = await surface.handle(main(), {
      op: 'submit',
      kind: 'headless',
      script: 'print(1)',
    })
    expect(render.ok).toBe(true)
    expect(headless.ok).toBe(true)
    const list = await surface.handle(main(), { op: 'list' })
    expect((list.jobs as JobRecord[]).map((j) => j.kind).sort()).toEqual(['headless', 'render'])
    const perf = await surface.handle(main(), { op: 'perf' })
    expect(perf.perf).toMatchObject({ capacity: { gpu: 1, cpu: 2, pending: 64 } })
  })

  it('returns a structured ownership failure instead of throwing', async () => {
    const { queue } = setup()
    const surface = new JobSurface(queue)
    const job = queue.submit(sub(), { kind: 'render', file: 'scene.blend' })
    const denied = await surface.handle(other(), { op: 'cancel', id: job.id })
    expect(denied.ok).toBe(false)
    expect(denied.code).toBe('job_ownership_denied')
    expect(denied.stage).toBe('queue')
  })

  it('reads caller identity from the DSH headers and rejects an unknown op', async () => {
    const caller = callerFromHeaders({
      'x-dsh-host-id': 'host-a',
      'x-dsh-session-id': 'dsh-1',
      'x-dsh-agent-id': 'agent-main',
      'x-dsh-agent-role': 'main',
    })
    expect(caller).toEqual({
      hostId: 'host-a',
      dshSessionId: 'dsh-1',
      agentId: 'agent-main',
      role: 'main',
    })
    const { queue } = setup()
    const result = await new JobSurface(queue).handle(caller, { op: 'nope' })
    expect(result.ok).toBe(false)
    expect(result.code).toBe('queue_unknown_op')
  })
})

describe('3.1 queue executor command shape', () => {
  const record = (kind: 'render' | 'headless', params: Record<string, unknown>): JobRecord => ({
    id: 'job-x',
    kind,
    params,
    state: 'running',
    priority: 0,
    slot: kind === 'render' ? 'gpu' : 'cpu',
    owner: { hostId: 'h', dshSessionId: 'd', agentId: 'a' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: 1,
    startedAt: 1,
    finishedAt: null,
    pid: null,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
  })

  it('render uses the fixed declarative entry and never a caller script', () => {
    const { args } = buildJobArgs(
      record('render', { file: 'scene.blend', resolution: [64, 64], frames: [1, 2] }),
      os.tmpdir(),
    )
    expect(args).toContain('--python-expr')
    expect(args).not.toContain('--python')
    expect(args.join(' ')).toContain('s.render.resolution_x=64')
    expect(args.slice(-5)).toEqual(['-s', '1', '-e', '2', '-a'])
  })

  it('render without resolution still defines the scene alias and cannot exit 0 on Python errors', () => {
    const { args } = buildJobArgs(
      record('render', {
        file: 'scene.blend',
        engine: 'CYCLES',
        samples: 2,
        format: 'PNG',
        frames: [1, 1],
      }),
      os.tmpdir(),
    )
    const expr = args[args.indexOf('--python-expr') + 1]
    // Every declarative field writes through `s`; without resolution that alias
    // used to be missing, so samples/format raised NameError and Blender exited 0.
    expect(expr).toContain('s=bpy.context.scene')
    expect(expr).toContain('s.cycles.samples=2')
    expect(args[args.indexOf('--python-exit-code') + 1]).toBe('2')
  })

  it('parses negative frame ranges and rejects the strings that used to be misread', () => {
    const { args } = buildJobArgs(
      record('render', { file: 'scene.blend', frames: '-5--1' }),
      os.tmpdir(),
    )
    expect(args.slice(-5)).toEqual(['-s', '-5', '-e', '-1', '-a'])
    for (const frames of ['1-2-3', '3-']) {
      const bad = record('render', { file: 'scene.blend', frames })
      expect(() => buildJobArgs(bad, os.tmpdir())).toThrow(/frames/)
    }
  })

  it('render with camera + frames previews an animation without a GUI session', () => {
    const { args } = buildJobArgs(
      record('render', {
        file: 'scene.blend',
        camera: 'Camera',
        frames: [3, 7],
        resolution: [160, 90],
        samples: 4,
      }),
      os.tmpdir(),
    )
    const expr = args[args.indexOf('--python-expr') + 1]
    expect(expr).toContain('s.camera=bpy.data.objects.get("Camera")')
    expect(args.slice(-5)).toEqual(['-s', '3', '-e', '7', '-a'])
    expect(args).not.toContain('--python')
  })

  it('render without output writes under the writable workDir and collects that outdir', () => {
    const { args, outdir } = buildJobArgs(
      record('render', { resolution: [64, 64], frames: [1, 1] }),
      os.tmpdir(),
    )
    expect(outdir).toBeTruthy()
    expect(outdir!.includes(path.join('renders', 'job-x'))).toBe(true)
    expect(args.join(' ')).toContain('s.render.filepath=')
    expect(fs.existsSync(outdir!)).toBe(true)
    fs.rmSync(outdir!, { recursive: true, force: true })
  })

  it('render with an explicit output collects artifacts from its parent directory', () => {
    const output = path.join(os.tmpdir(), 'dsh-render-out-' + process.pid, 'frame-')
    const { outdir } = buildJobArgs(record('render', { output }), os.tmpdir())
    expect(outdir).toBe(path.dirname(output))
    fs.rmSync(outdir!, { recursive: true, force: true })
  })

  it('headless runs blender -b with a script file and no GUI session', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queue-args-'))
    const { args } = buildJobArgs(record('headless', { script: 'print("HEADLESS {}\\n")' }), dir)
    expect(args).toEqual(['-b', '--factory-startup', '--python', path.join(dir, 'job.py')])
    expect(fs.readFileSync(path.join(dir, 'job.py'), 'utf8')).toContain('HEADLESS')
  })

  it('headless preload imports addresses before the script and rejects bare names', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queue-args-'))
    const { args } = buildJobArgs(
      record('headless', { script: 'print(1)', preload: 'render.view, core.perf' }),
      dir,
      undefined,
      pyPreloadExpr,
    )
    const expr = args[args.indexOf('--python-expr') + 1]
    expect(expr).toContain('sys.path.insert(0,')
    expect(expr).toContain('import dsh_blender_runtime.render.view, dsh_blender_runtime.core.perf')
    expect(args.indexOf('--python-expr')).toBeLessThan(args.indexOf('--python'))
    // A bare name (or an injection attempt) is rejected before Blender starts.
    expect(() =>
      buildJobArgs(
        record('headless', { script: 'print(1)', preload: 'numpy, os' }),
        dir,
        undefined,
        pyPreloadExpr,
      ),
    ).toThrow(/<domain>\.<module>/)
  })

  it('headless out_json persists the HEADLESS marker instead of ignoring the param', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queue-out-'))
    const outJson = path.join(root, 'nested', 'out.json')
    const child = new EventEmitter() as any
    child.pid = 4242
    child.kill = () => {}
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    let spawnArgs: string[] = []
    const executor = new SpawnJobExecutor({
      blenderExe: 'blender',
      tempRoot: root,
      pyPreloadExpr,
      spawnImpl: ((_exe: string, args: string[]) => {
        spawnArgs = args
        process.nextTick(() => {
          child.stdout.emit('data', Buffer.from('HEADLESS {"ok":true,"value":7}\n'))
          child.emit('close', 0, null)
        })
        return child
      }) as any,
    })
    const handle = executor.start(
      record('headless', { script: 'print(1)', out_json: outJson, preload: 'render.view' }),
    )
    const result = await handle.done
    expect(spawnArgs).toContain('--python-expr')
    expect(result.parsed).toEqual({ ok: true, value: 7 })
    expect(JSON.parse(fs.readFileSync(outJson, 'utf8'))).toEqual({
      ok: true,
      exitCode: 0,
      result: { ok: true, value: 7 },
    })
  })

  it('attributes a missing Blender executable to stage spawn', async () => {
    const missing = path.join(os.tmpdir(), 'missing-blender-' + process.pid)
    const executor = new SpawnJobExecutor({ blenderExe: missing })
    const handle = executor.start(record('headless', { script: 'print(1)' }))
    const result = await handle.done
    expect(result.error?.code).toBe('blender_exe_missing')
    expect(result.error?.stage).toBe('spawn')
    expect(result.error?.evidence.blenderExe).toBe(missing)
  })

  // issue #99: `//render/frame_####` is Blender-relative. It must reach Blender
  // untouched and the collector must walk <dir of the .blend>/render instead of
  // running path.dirname("//render/frame_####") -> "/" -> EPERM on C:\.
  it('resolves a // output against the .blend directory and passes it verbatim', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rel-out-'))
    const scene = path.join(dir, 'scene.blend')
    const { args, outdir } = buildJobArgs(
      record('render', { file: scene, output: '//render/frame_####' }),
      os.tmpdir(),
    )
    expect(outdir).toBe(path.join(dir, 'render'))
    expect(fs.existsSync(outdir!)).toBe(true)
    const expr = args[args.indexOf('--python-expr') + 1]
    expect(expr).toContain('s.render.filepath="//render/frame_####"')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('maps the scene path into the Blender-side form but keeps the host form for collection', () => {
    const toWin = (p: string): string => '\\\\wsl.localhost\\Ubuntu' + p.replace(/\//g, '\\')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-map-'))
    const scene = path.join(dir, 'scene.blend')
    const mapped = buildJobArgs(
      record('render', { file: scene, frames: [1, 1] }),
      os.tmpdir(),
      toWin,
    )
    expect(mapped.args).toContain(toWin(scene))
    const identity = buildJobArgs(
      record('render', { file: scene, frames: [1, 1] }),
      os.tmpdir(),
      (p) => p,
    )
    expect(identity.args).toContain(scene)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('attributes an unusable output directory to stage config, not to the executable', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bad-out-'))
    const blocker = path.join(dir, 'blocker')
    fs.writeFileSync(blocker, 'not a directory', 'utf8')
    const executor = new SpawnJobExecutor({ blenderExe: 'blender' })
    const handle = executor.start(
      record('render', { output: path.join(blocker, 'sub', 'frame_####') }),
    )
    const result = await handle.done
    expect(result.error?.code).toBe('render_output_invalid')
    expect(result.error?.stage).toBe('config')
    expect(String(result.error?.root_cause)).toContain(path.join(blocker, 'sub'))
    expect(String(result.error?.root_cause)).toMatch(/ENOTDIR|EEXIST|EPERM|EACCES|ENOENT/)
    expect(String(result.error?.fix)).not.toContain('DSH_BLENDER_EXE')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('3.1 job queue persistence', () => {
  it('keeps the render cache state so a restart can clean its staging dir', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queue-cache-'))
    const file = path.join(dir, 'queue.json')
    const store = new JsonJobStore(file)
    const row = {
      id: 'job-c',
      kind: 'render',
      params: { file: 'scene.blend', frames: [1, 1] },
      state: 'running',
      slot: 'gpu',
      owner: { hostId: 'h', dshSessionId: 'd', agentId: 'a' },
      cache: {
        keys: ['k1'],
        frames: [1],
        scene: { path: 'scene.blend', size: 10, mtimeMs: 20 },
        stagingDir: path.join(dir, 'staging'),
        userOutdir: null,
        hit: false,
        corrupt: false,
      },
    }
    fs.writeFileSync(file, JSON.stringify({ version: 1, jobs: [row] }))
    const [loaded] = store.load()
    expect(loaded.cache).toEqual(row.cache)
    expect(loaded.state).toBe('running')
  })

  it('quarantines a corrupt state file instead of failing the Gateway', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queue-'))
    const file = path.join(dir, 'queue.json')
    fs.writeFileSync(file, '{not json')
    const store = new JsonJobStore(file)
    expect(store.load()).toEqual([])
    expect(fs.readdirSync(dir).some((name) => name.includes('.corrupt-'))).toBe(true)
  })

  it('round-trips jobs and reports a corrupt file without touching it silently', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queue-'))
    const file = path.join(dir, 'queue.json')
    const store = new JsonJobStore(file)
    const job = {
      id: 'job-1',
      kind: 'render',
      params: {},
      state: 'completed',
      priority: 0,
      slot: 'gpu',
      owner: { hostId: 'h', dshSessionId: 'd', agentId: 'a' },
      createdAt: 1,
      updatedAt: 2,
      assignedAt: 1,
      startedAt: 1,
      finishedAt: 2,
      pid: null,
      decision: null,
      result: { exitCode: 0, signal: null, ms: 1 },
      artifacts: ['out.png'],
      logs: { stdout: 'ok', stderr: '' },
      error: null,
      events: [],
    } satisfies JobRecord
    store.save([job])
    expect(store.load()).toHaveLength(1)
    expect(store.load()[0].artifacts).toEqual(['out.png'])
  })
})

describe('3.2 engine requests are resolved before Blender starts', () => {
  const record = (params: Record<string, unknown>): JobRecord => ({
    id: 'job-eng',
    kind: 'render',
    params,
    state: 'running',
    priority: 0,
    slot: 'gpu',
    owner: { hostId: 'h', dshSessionId: 'd', agentId: 'a' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: 1,
    startedAt: 1,
    finishedAt: null,
    pid: null,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
  })
  const exprOf = (params: Record<string, unknown>): string => {
    const { args } = buildJobArgs(record(params), os.tmpdir())
    return args[args.indexOf('--python-expr') + 1]
  }

  it.each(['eevee', 'BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT', 'blender_eevee_next'])(
    'turns engine=%s into a version gate, never one literal',
    (engine) => {
      const expr = exprOf({ engine, samples: 8, frames: [1, 1] })
      // 4.2-4.9 renamed the identifier, 5.0 renamed it back: a literal loses
      // raytracing/samples on the other segment (PR #96 fixed three sites).
      expect(expr).toContain(
        's.render.engine=("BLENDER_EEVEE_NEXT" if (4, 2, 0) <= bpy.app.version',
      )
      expect(expr).not.toContain('s.render.engine="BLENDER_EEVEE_NEXT"')
      expect(expr).toContain('s.eevee.taa_render_samples=8')
    },
  )

  it.each([
    ['CYCLES', 's.render.engine="CYCLES"'],
    ['blender_workbench', 's.render.engine="BLENDER_WORKBENCH"'],
    ['BLENDER_WORKBENCH', 's.render.engine="BLENDER_WORKBENCH"'],
    ['cycles', 's.render.engine="CYCLES"'],
  ])('passes engine=%s through as a literal', (engine, want) => {
    const expr = exprOf({ engine, frames: [1, 1] })
    expect(expr).toContain(want)
    expect(expr).not.toContain('bpy.app.version')
  })

  it('keeps the scene engine when the field is absent', () => {
    expect(exprOf({ frames: [1, 1] })).not.toContain('s.render.engine=')
  })

  it('rejects an unknown engine before spawning and lists what is accepted', async () => {
    const executor = new SpawnJobExecutor({ blenderExe: 'blender' })
    const handle = executor.start(record({ engine: 'VULKAN_RT', frames: [1, 1] }))
    const result = await handle.done
    expect(result.error?.code).toBe('invalid_params')
    expect(result.error?.stage).toBe('config')
    expect(String(result.error?.root_cause)).toContain('VULKAN_RT')
    expect(String(result.error?.root_cause)).toContain('BLENDER_WORKBENCH')
    expect(result.error?.evidence).toMatchObject({ param: 'engine' })
    expect(String(result.error?.fix)).toContain('engine')
  })

  it('still names frames when the frame range is the bad parameter', async () => {
    const executor = new SpawnJobExecutor({ blenderExe: 'blender' })
    const handle = executor.start(
      record({ file: 'C:/tmp/s.blend', output: '//r/f_####', frames: 'x' }),
    )
    const result = await handle.done
    expect(result.error?.code).toBe('invalid_params')
    expect(result.error?.evidence).toMatchObject({ param: 'frames' })
    expect(String(result.error?.fix)).toContain('frames')
  })
})
