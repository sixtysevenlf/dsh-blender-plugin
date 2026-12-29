/**
 * 1.29 pure-computation transport fixture tests.
 *
 * Exercises the real rollout selector, generated C/pure-compute descriptors,
 * real callerFromExec, a real independent OperatorRegistry/Invoker/Receipt and
 * the Host process boundary. Offline cases use an injected readiness/compute
 * double to prove closed/missing paths never execute; the acceptance case uses
 * the real fixed Python worker and never starts Blender, a GUI or a Gateway.
 *
 * This fixture is not real dual-end or real Blender evidence.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { createPureBinding } from '../../../../src/modeling/operators/pure-transport.js'
import { projectPureReceipt } from '../../../../src/modeling/operators/pure-projection.js'
import {
  purePythonCandidates,
  pureRuntimeModulePaths,
  pureWorkerPath,
  resolvePureComputeReadiness,
  runPureCompute,
  type PureComputeOutcome,
  type PureComputeReadiness,
} from '../../../../src/host/modeling-compute.js'
import { runBoundedProcess } from '../../../../src/host/process-start.js'
import {
  modelingMatrix,
  workflowSelectors,
  type WorkflowSelectors,
} from '../../../../src/modeling/rollout.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'
import type { OperatorDomainResult } from '../../../../src/modeling/operators/types.js'

type JsonRecord = Record<string, unknown>

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const PURE_OPS = MODELING_ACTION_DESCRIPTORS.filter((entry) => {
  const descriptor = entry as unknown as { owner: string; tier: string; effect: string }
  return descriptor.owner === 'C' && descriptor.tier === 'pure-compute' && descriptor.effect === 'read'
}).map((entry) => entry.op)

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true })
})

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected object')
  return value as JsonRecord
}

function tempRoot(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dsh-pure-transport-'))
  roots.push(dir)
  return dir
}

function write(file: string, text = ''): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

interface FakeLayout {
  root: string
  here: string
  worker: string
  blenderExe: string
  python: string
  numpy: string
  modules: string[]
}

function fakeLayout(options: { worker?: boolean; numpy?: boolean; module?: boolean } = {}): FakeLayout {
  const root = tempRoot()
  const pkg = path.join(root, 'pkg')
  const here = path.join(pkg, 'src')
  mkdirSync(here, { recursive: true })
  const worker = pureWorkerPath(here)
  if (options.worker !== false) write(worker, '#!/usr/bin/env python3\nprint("{}")\n')
  const blenderDir = path.join(root, 'blender')
  const blenderExe = path.join(blenderDir, 'blender.exe')
  write(blenderExe, '')
  const pythonRoot = path.join(blenderDir, '4.2', 'python')
  const python = path.join(
    pythonRoot,
    'bin',
    process.platform === 'win32' ? 'python.exe' : 'python3.11',
  )
  write(python, '')
  const numpy = path.join(pythonRoot, 'Lib', 'site-packages', 'numpy', '__init__.py')
  if (options.numpy !== false) write(numpy, '')
  const modules = pureRuntimeModulePaths(here)
  for (const [index, file] of modules.entries()) {
    if (options.module === false && index === 0) continue
    write(file, '')
  }
  return { root, here, worker, blenderExe, python, numpy, modules }
}

function readyFixture(): PureComputeReadiness {
  return {
    ready: true,
    workerPath: '/fake/pure_modeling.py',
    pythonPath: '/fake/python',
  }
}

function successDomain(op: string): OperatorDomainResult {
  return {
    ok: true,
    committed: false,
    complete: true,
    op,
    targets: [],
    affected: [],
    persistence: null,
    observations: [],
    artifacts: [{ id: 'shape-help-123456789012', kind: 'artifact', reference: 'a'.repeat(64) }],
    failure: null,
    help: 'shape methods',
    plan: { steps: [1, 2] },
    token: 'sk-1234567890abcdef',
    path: '/etc/passwd',
  }
}

function stubCompute() {
  return vi.fn(async (request: { op: string; input: JsonRecord }): Promise<PureComputeOutcome> => ({
    ok: true,
    domain: successDomain(request.op) as unknown as JsonRecord,
  }))
}

function stubWorkflow(enabled: { value: boolean }): WorkflowSelectors {
  return {
    pureActions: <A, B>(legacy: () => A, candidate: () => B): A | B =>
      enabled.value ? candidate() : legacy(),
  } as unknown as WorkflowSelectors
}

function execMain(): JsonRecord {
  return {
    agent: {
      id: 'root',
      options: { subagentDepth: 0 },
      session: { id: 'root', header: { id: 'root', origin: 'main', delegationDepth: 0 } },
    },
    signal: new AbortController().signal,
    callId: 'call-pure',
  }
}

function alpha2Env(profile: 'web' | 'desktop'): NodeJS.ProcessEnv {
  const enable = modelingMatrix.slices
    .filter((row) => (row.versions[profile] as readonly string[]).includes(ALPHA2))
    .map((row) => row.id)
  return { [KEY]: JSON.stringify({ [profile]: { version: ALPHA2, enable } }) }
}

function renderedReceipt(binding: { render(value: unknown): unknown }, value: unknown): JsonRecord {
  const blocks = binding.render(value) as Array<{ type: string; text: string }>
  expect(Array.isArray(blocks)).toBe(true)
  expect(blocks[0]?.type).toBe('text')
  return asRecord(JSON.parse(blocks[0]!.text))
}

describe('pure descriptor selection and selector gating', () => {
  it('derives exactly six C / pure-compute / read ops from the generated descriptors', () => {
    expect(PURE_OPS).toHaveLength(6)
    for (const op of PURE_OPS) {
      const descriptor = MODELING_ACTION_DESCRIPTORS.find((entry) => entry.op === op)
      expect(descriptor).toBeDefined()
      expect(descriptor?.owner).toBe('C')
      expect(descriptor?.tier).toBe('pure-compute')
      expect(descriptor?.effect).toBe('read')
    }
  })

  it('exposes pureActions as an independent exact alpha.2 selector that defaults off', () => {
    const routes = [() => 'legacy', () => 'candidate'] as const
    for (const target of ['web', 'desktop'] as const) {
      const selectors = workflowSelectors(target, {}) as unknown as {
        pureActions?: (...args: typeof routes) => string
      }
      expect(typeof selectors.pureActions).toBe('function')
      expect(selectors.pureActions!(...routes)).toBe('legacy')
      const other = target === 'web' ? 'desktop' : 'web'
      const env = alpha2Env(target)
      expect(
        (workflowSelectors(target, env) as unknown as {
          pureActions: (...args: typeof routes) => string
        }).pureActions(...routes),
      ).toBe('candidate')
      expect(
        (workflowSelectors(other, env) as unknown as {
          pureActions: (...args: typeof routes) => string
        }).pureActions(...routes),
      ).toBe('legacy')
      for (const version of ['0.4.0-alpha.1', '0.4.0-alpha.3', '0.4.0-alpha.2+local', '0.4.0-alpha.2 ']) {
        const badEnv = { [KEY]: JSON.stringify({ [target]: { version, enable: [] } }) }
        expect(
          (workflowSelectors(target, badEnv) as unknown as {
            pureActions: (...args: typeof routes) => string
          }).pureActions(...routes),
          version,
        ).toBe('legacy')
      }
    }
  })
})

describe('pure binding exposure, validation and render', () => {
  it('is closed without the workflow property or readiness and never exposes or executes', async () => {
    const enabled = { value: true }
    const compute = stubCompute()
    expect(
      createPureBinding(workflowSelectors('web', {}) as unknown as WorkflowSelectors, {
        readiness: readyFixture(),
        compute,
      }),
    ).toBeUndefined()
    expect(
      createPureBinding(stubWorkflow(enabled), {
        readiness: { ...readyFixture(), ready: false },
        compute,
      }),
    ).toBeUndefined()
    const flag = { ready: true }
    const readiness = {
      get ready() {
        return flag.ready
      },
      workerPath: '/fake/pure_modeling.py',
      pythonPath: '/fake/python',
    } as PureComputeReadiness
    const binding = createPureBinding(stubWorkflow(enabled), { readiness, compute })
    expect(binding).toBeDefined()
    flag.ready = false
    const missing = asRecord(await binding!.invoke({ op: PURE_OPS[0], modeling: {} }, execMain()))
    expect(missing.ok).toBe(false)
    expect(asRecord(missing.failure).code).toBe('unsupported')
    expect(compute).not.toHaveBeenCalled()
  })

  it('exposes the generated six ops and validates closed SDK schemas', () => {
    const enabled = { value: true }
    const binding = createPureBinding(stubWorkflow(enabled), {
      readiness: readyFixture(),
      compute: stubCompute(),
    })
    expect(binding?.ops).toEqual(PURE_OPS)
    expect(binding?.kernel?.legalOps()).toEqual(PURE_OPS)
    const parameters = binding!.kernel!.parameters() as unknown as JsonSchemaNode
    const output = binding!.kernel!.outputSchema() as unknown as JsonSchemaNode
    const opEnum = asRecord(asRecord(parameters.properties).op).enum as string[]
    for (const op of PURE_OPS) expect(opEnum).toContain(op)
    const validArgs = { op: PURE_OPS[0], modeling: {} }
    expect(validateJsonSchemaValue(parameters, validArgs)).toEqual([])
    expect(
      validateJsonSchemaValue(parameters, { op: 'modeling_surface_nope', modeling: {} }),
    ).not.toEqual([])
    const result = {
      version: 1,
      ok: true,
      op: PURE_OPS[0],
      targets: [],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [{ id: 'shape-help-123456789012', kind: 'artifact', reference: 'a'.repeat(64) }],
      failure: null,
      domain: successDomain(PURE_OPS[0]),
      summary: {
        ok: true,
        op: PURE_OPS[0],
        persistence: null,
        targets: 0,
        affected: 0,
        observations: 0,
        artifacts: 1,
        failure: null,
      },
    }
    expect(validateJsonSchemaValue(output, result)).toEqual([])
  })

  it('uses real callerFromExec, the unified invoker/receipt and safe render for a pure read', async () => {
    const enabled = { value: true }
    const compute = stubCompute()
    const binding = createPureBinding(stubWorkflow(enabled), {
      readiness: readyFixture(),
      compute,
    })!
    const args = { op: 'modeling_shape_help', modeling: {} }
    const rejected = asRecord(await binding.invoke(args, {}))
    expect(rejected.ok).toBe(false)
    expect(asRecord(rejected.failure).code).toBe('caller_identity_required')
    expect(compute).not.toHaveBeenCalled()
    const result = asRecord(await binding.invoke(args, execMain()))
    expect(result.version).toBe(1)
    expect(result.ok).toBe(true)
    expect(result.op).toBe('modeling_shape_help')
    expect(result.persistence).toBeNull()
    expect(result.targets).toEqual([])
    expect(result.affected).toEqual([])
    expect(result.observations).toEqual([])
    expect(asRecord(result.summary).ok).toBe(true)
    expect(asRecord(result.summary).artifacts).toBe(1)
    expect(compute).toHaveBeenCalledTimes(1)
    expect(compute.mock.calls[0]?.[0]?.op).toBe('modeling_shape_help')
    expect(compute.mock.calls[0]?.[0]?.input).toEqual({})
    const rendered = renderedReceipt(binding, result)
    expect(rendered.ok).toBe(true)
    expect(asRecord(rendered.pure).help).toBe('shape methods')
    expect(asRecord(asRecord(rendered.pure).plan).steps).toEqual([1, 2])
    const text = JSON.stringify(rendered)
    expect(text).not.toContain('/etc/passwd')
    expect(text).not.toContain('sk-1234567890abcdef')
    expect(asRecord(projectPureReceipt(result).pure).help).toBe('shape methods')
  })

  it('rejects unknown actions, session fields and dangerous parameters without executing', async () => {
    const enabled = { value: true }
    const compute = stubCompute()
    const binding = createPureBinding(stubWorkflow(enabled), {
      readiness: readyFixture(),
      compute,
    })!
    const unknown = asRecord(
      await binding.invoke({ op: 'modeling_surface_nope', modeling: {} }, execMain()),
    )
    expect(unknown.ok).toBe(false)
    expect(asRecord(unknown.failure).code).toBe('unsupported')
    const topLevelForbidden = [
      'session_id',
      'sessionId',
      'instance_id',
      'instanceId',
      'write_scope',
      'dry_run',
      'code',
      'path',
      'python',
      'worker_path',
      'args',
      'force',
      'session',
      'caller',
    ]
    for (const key of topLevelForbidden) {
      const rejected = asRecord(
        await binding.invoke(
          { op: 'modeling_shape_help', modeling: {}, [key]: 'x' },
          execMain(),
        ),
      )
      expect(rejected.ok, key).toBe(false)
      expect(asRecord(rejected.failure).code, key).toBe('invalid_params')
    }
    const nestedForbidden = [
      'session_id',
      'sessionId',
      'instance_id',
      'write_scope',
      'dry_run',
      'code',
      'script',
      'path',
      'python',
      'executable',
      'timeout',
      'owner',
      'caller',
      'scope',
      'decision_grant',
      'trusted_context',
      'worker',
      'command',
      'env',
      'cwd',
      'force',
    ]
    for (const key of nestedForbidden) {
      const rejected = asRecord(
        await binding.invoke(
          { op: 'modeling_shape_help', modeling: { [key]: 'x' } },
          execMain(),
        ),
      )
      expect(rejected.ok, key).toBe(false)
      expect(asRecord(rejected.failure).code, key).toBe('invalid_params')
    }
    for (const args of [
      { op: 'modeling_shape_help', modeling: [] },
      { op: 'modeling_shape_help', modeling: { op: 'modeling_shape_help' } },
      { op: 'modeling_shape_help', modeling: {}, action: 'loop' },
      { op: PURE_OPS[0] },
    ]) {
      const rejected = asRecord(await binding.invoke(args, execMain()))
      expect(rejected.ok).toBe(false)
      expect(asRecord(rejected.failure).code).toBe('invalid_params')
    }
    expect(compute).not.toHaveBeenCalled()
  })

  it('rechecks the switch on every call and never executes after closing', async () => {
    const enabled = { value: true }
    const compute = stubCompute()
    const binding = createPureBinding(stubWorkflow(enabled), {
      readiness: readyFixture(),
      compute,
    })!
    const args = { op: 'modeling_shape_help', modeling: {} }
    expect(asRecord(await binding.invoke(args, execMain())).ok).toBe(true)
    expect(compute).toHaveBeenCalledTimes(1)
    enabled.value = false
    expect(binding.kernel?.legalOps()).toEqual([])
    const closed = asRecord(await binding.invoke(args, execMain()))
    expect(closed.ok).toBe(false)
    expect(asRecord(closed.failure).code).toBe('unsupported')
    expect(compute).toHaveBeenCalledTimes(1)
    enabled.value = true
    expect(asRecord(await binding.invoke(args, execMain())).ok).toBe(true)
    expect(compute).toHaveBeenCalledTimes(2)
  })
})

describe('offline readiness and Host process boundary protections', () => {
  it('resolves the packaged worker and DSH_BLENDER_EXE adjacent python with numpy', () => {
    const layout = fakeLayout()
    const readiness = resolvePureComputeReadiness({
      env: { DSH_BLENDER_EXE: layout.blenderExe },
      here: layout.here,
    })
    expect(readiness.ready).toBe(true)
    expect(readiness.workerPath).toBe(layout.worker)
    expect(readiness.pythonPath).toBe(layout.python)
    expect(existsSync(layout.numpy)).toBe(true)
  })

  it('fails closed when the worker, numpy, runtime modules or trusted python are missing', () => {
    const noWorker = fakeLayout({ worker: false })
    expect(
      resolvePureComputeReadiness({
        env: { DSH_BLENDER_EXE: noWorker.blenderExe },
        here: noWorker.here,
      }).ready,
    ).toBe(false)
    const noNumpy = fakeLayout({ numpy: false })
    expect(
      resolvePureComputeReadiness({
        env: { DSH_BLENDER_EXE: noNumpy.blenderExe },
        here: noNumpy.here,
      }).ready,
    ).toBe(false)
    const noModule = fakeLayout({ module: false })
    expect(
      resolvePureComputeReadiness({
        env: { DSH_BLENDER_EXE: noModule.blenderExe },
        here: noModule.here,
      }).ready,
    ).toBe(false)
    const noPython = fakeLayout()
    expect(
      resolvePureComputeReadiness({
        env: {},
        here: noPython.here,
      }).ready,
    ).toBe(false)
  })

  it('builds platform-specific python candidates and never reads a caller-supplied path', () => {
    const exe = path.join(tempRoot(), 'blender', 'blender.exe')
    const current = purePythonCandidates({ DSH_BLENDER_EXE: exe })
    expect(current[0]).toBe(
      path.join(
        path.dirname(exe),
        '4.2',
        'python',
        'bin',
        process.platform === 'win32' ? 'python.exe' : 'python3.11',
      ),
    )
    const posix = purePythonCandidates({ DSH_BLENDER_EXE: exe }, 'linux')
    expect(posix.some((entry) => entry.endsWith('python3.11'))).toBe(true)
    const configured = purePythonCandidates({
      DSH_BLENDER_EXE: exe,
      DSH_BLENDER_PYTHON: path.join(tempRoot(), 'trusted', 'python.exe'),
    })
    expect(configured.some((entry) => entry.includes(path.join('trusted', 'python.exe')))).toBe(true)
  })

  it('bounds timeout, cancellation, output size, exit codes and avoids a shell', async () => {
    const ok = await runBoundedProcess({
      file: process.execPath,
      args: ['-e', 'process.stdin.resume();process.stdin.on("end",()=>process.stdout.write("ok"))'],
      input: 'x',
      timeoutMs: 5000,
      maxStdoutBytes: 1024,
    })
    expect(ok.ok).toBe(true)
    expect(ok.stdout).toBe('ok')
    const timedOut = await runBoundedProcess({
      file: process.execPath,
      args: ['-e', 'setTimeout(()=>{}, 5000)'],
      timeoutMs: 150,
      maxStdoutBytes: 1024,
    })
    expect(timedOut.ok).toBe(false)
    expect(timedOut.code).toBe('timeout')
    const controller = new AbortController()
    const pending = runBoundedProcess({
      file: process.execPath,
      args: ['-e', 'setTimeout(()=>{}, 5000)'],
      timeoutMs: 5000,
      maxStdoutBytes: 1024,
      signal: controller.signal,
    })
    controller.abort()
    const cancelled = await pending
    expect(cancelled.ok).toBe(false)
    expect(cancelled.code).toBe('cancelled')
    const limited = await runBoundedProcess({
      file: process.execPath,
      args: ['-e', 'process.stdout.write("x".repeat(4096))'],
      timeoutMs: 5000,
      maxStdoutBytes: 64,
    })
    expect(limited.ok).toBe(false)
    expect(limited.code).toBe('output_limit')
    const nonzero = await runBoundedProcess({
      file: process.execPath,
      args: ['-e', 'process.exit(2)'],
      timeoutMs: 5000,
      maxStdoutBytes: 1024,
    })
    expect(nonzero.ok).toBe(false)
    expect(nonzero.code).toBe('nonzero_exit')
    expect(nonzero.exitCode).toBe(2)
    const missing = await runBoundedProcess({
      file: path.join(tempRoot(), 'missing-executable'),
      args: [],
      timeoutMs: 1000,
      maxStdoutBytes: 1024,
    })
    expect(missing.ok).toBe(false)
    expect(missing.code).toBe('spawn_failed')
    const literal = 'a; echo pwned'
    const noShell = await runBoundedProcess({
      file: process.execPath,
      args: ['-e', 'process.stdout.write(process.argv[1])', literal],
      timeoutMs: 5000,
      maxStdoutBytes: 1024,
    })
    expect(noShell.ok).toBe(true)
    expect(noShell.stdout).toBe(literal)
  })

  it('rejects compute when readiness is not ready', async () => {
    const outcome = await runPureCompute({
      op: 'modeling_shape_help',
      input: {},
      readiness: { ready: false, workerPath: '', pythonPath: null },
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.code).toBe('unsupported')
  })
})

describe('real worker acceptance', () => {
  it('preflights the packaged worker and bundled python with numpy', () => {
    const readiness = resolvePureComputeReadiness()
    expect(readiness.ready).toBe(true)
    expect(existsSync(readiness.workerPath)).toBe(true)
    expect(readiness.pythonPath).not.toBeNull()
    expect(existsSync(readiness.pythonPath!)).toBe(true)
  })

  it('computes through the real fixed worker and real selector without a session or gateway', async () => {
    const workflow = workflowSelectors('web', alpha2Env('web'))
    const binding = createPureBinding(workflow)
    expect(binding).toBeDefined()
    expect(binding?.ops).toEqual(PURE_OPS)
    expect(binding?.kernel?.legalOps()).toEqual(PURE_OPS)
    const result = asRecord(
      await binding!.invoke({ op: 'modeling_shape_help', modeling: {} }, execMain()),
    )
    expect(result.ok).toBe(true)
    expect(result.persistence).toBeNull()
    expect(result.targets).toEqual([])
    expect(result.affected).toEqual([])
    expect(Array.isArray(result.artifacts)).toBe(true)
    const rendered = renderedReceipt(binding!, result)
    expect(rendered.op).toBe('modeling_shape_help')
    expect(rendered.pure).toBeDefined()
    const outcome = await runPureCompute({ op: 'modeling_shape_help', input: {} })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.domain.ok).toBe(true)
      expect(outcome.domain.complete).toBe(true)
      expect(outcome.domain.targets).toEqual([])
      expect(outcome.domain.affected).toEqual([])
      expect(outcome.domain.persistence).toBeNull()
    }
  })
})
