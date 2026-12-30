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
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defineTool,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ParameterSchemaSpec,
  type ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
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
import { workflowSelectors, type WorkflowSelectors } from '../../../../src/modeling/rollout.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'
import type { OperatorDomainResult } from '../../../../src/modeling/operators/types.js'

type JsonRecord = Record<string, unknown>

const PURE_OPS = MODELING_ACTION_DESCRIPTORS.filter((entry) => {
  const descriptor = entry as unknown as { owner: string; tier: string; effect: string }
  return (
    descriptor.owner === 'C' && descriptor.tier === 'pure-compute' && descriptor.effect === 'read'
  )
}).map((entry) => entry.op)

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true })
})

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('expected object')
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

function fakeLayout(
  options: { worker?: boolean; numpy?: boolean; module?: boolean } = {},
): FakeLayout {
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
    artifacts: [
      { id: 'shape-help-' + 'a'.repeat(12), kind: 'artifact', reference: 'a'.repeat(64) },
    ],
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

interface ToolView {
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
}

function defineTestTool(parameters: ParameterSchemaSpec, schema: ValueSchemaSpec): ToolView {
  return defineTool({
    name: 'blender_op',
    description: 'pure transport fixture tool',
    parameters,
    output: { schema, render: () => [] },
    execute: async () => ({}),
  } as never) as unknown as ToolView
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
    const missing = asRecord(
      await binding!.invoke({ op: 'modeling_shape_help', modeling: {} }, execMain()),
    )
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
    const tool = defineTestTool(binding!.kernel!.parameters(), binding!.kernel!.outputSchema())
    const parameters = tool.parameters
    const output = tool.output.schema
    const opEnum = asRecord(asRecord(parameters.properties).op).enum as string[]
    for (const op of PURE_OPS) expect(opEnum).toContain(op)
    expect(
      validateJsonSchemaValue(parameters, { op: 'modeling_shape_help', modeling: {} }),
    ).toEqual([])
    expect(
      validateJsonSchemaValue(parameters, { op: PURE_OPS[0], modeling: { spec: {} } }),
    ).toEqual([])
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
      artifacts: [
        { id: 'shape-help-' + 'a'.repeat(12), kind: 'artifact', reference: 'a'.repeat(64) },
      ],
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
        await binding.invoke({ op: 'modeling_shape_help', modeling: {}, [key]: 'x' }, execMain()),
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
        await binding.invoke({ op: 'modeling_shape_help', modeling: { [key]: 'x' } }, execMain()),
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

  it('preserves the domain-specific part role in a shape record without accepting caller authority', async () => {
    const compute = vi.fn(
      async (request: { op: string; input: JsonRecord }): Promise<PureComputeOutcome> => {
        const domain = successDomain(request.op)
        domain.artifacts = [
          {
            id: 'shape-draft-check-' + 'a'.repeat(12),
            kind: 'artifact',
            reference: 'a'.repeat(64),
          },
        ]
        return { ok: true, domain: domain as unknown as JsonRecord }
      },
    )
    const binding = createPureBinding(stubWorkflow({ value: true }), {
      readiness: readyFixture(),
      compute,
    })!
    const record = {
      object: {
        name: 'seat',
        class: 'furniture',
        size_class: 'C',
        size_ref: 'arms',
        confidence: 'mid',
      },
      parts: [
        {
          part: 'seat',
          role: '主体',
          form_class: 'plate',
          evidence: 'text',
          to_confirm: ['shape'],
          confidence: 'mid',
        },
      ],
    }
    const invoke = (modeling: unknown) =>
      binding.invoke({ op: 'modeling_shape_draft_check', modeling }, execMain())
    expect(asRecord(await invoke({ record })).ok).toBe(true)
    expect(compute.mock.calls[0][0].input).toEqual({ record })
    for (const altered of [
      { record, role: 'main' },
      { record: { ...record, role: 'main' } },
      { record: { ...record, parts: [{ ...record.parts[0], caller: 'main' }] } },
      { record: { ...record, parts: [{ ...record.parts[0], role: 'subagent' }] } },
    ]) {
      expect(asRecord(await invoke(altered)).ok).toBe(false)
    }
    expect(compute).toHaveBeenCalledTimes(1)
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
    expect(configured.some((entry) => entry.includes(path.join('trusted', 'python.exe')))).toBe(
      true,
    )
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

describe('packaged worker readiness and real acceptance', () => {
  it('fails closed while the worker is missing and runs the fixed worker once present', async () => {
    const workerPath = pureWorkerPath()
    const readiness = resolvePureComputeReadiness()
    if (!existsSync(workerPath)) {
      expect(readiness.ready).toBe(false)
      const compute = stubCompute()
      const binding = createPureBinding(stubWorkflow({ value: true }), { compute })
      expect(binding).toBeUndefined()
      expect(compute).not.toHaveBeenCalled()
      return
    }
    expect(readiness.ready).toBe(true)
    expect(existsSync(readiness.workerPath)).toBe(true)
    expect(readiness.pythonPath).not.toBeNull()
    expect(existsSync(readiness.pythonPath!)).toBe(true)
    const binding = createPureBinding(stubWorkflow({ value: true }))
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
