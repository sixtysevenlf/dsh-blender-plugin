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
import { createHash } from 'node:crypto'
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
import { composeOperatorSurface } from '../../../../src/modeling/operators/discovery.js'
import { buildKernelModelingOpParameters } from '../../../../src/contracts/modeling-op.js'
import { operatorSelectors } from '../../../../src/modeling/rollout.js'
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

describe('shape instructions in the mounted pure tool', () => {
  it('prefers enabled operations without mutating original artifact content or user input', async () => {
    const enabled = { value: true }
    const binding = createPureBinding(stubWorkflow(enabled))!
    const names = ['shape_draft', 'shape_draft_check', 'shape_plan', 'shape_help']
    const hint = 'shape_plan shape_help shape_draft_check'
    for (const op of ['shape_help', 'shape_draft', 'shape_plan']) {
      const modeling = op === 'shape_draft' ? { hint, object_class: 'shape_plan' } : {}
      const result = asRecord(await binding.invoke({ op: 'modeling_' + op, modeling }, execMain()))
      expect(result.ok).toBe(true)
      const original = structuredClone(result)
      const raw = asRecord(result.domain)
      const shown = asRecord(renderedReceipt(binding, result).pure)
      if (op === 'shape_help') {
        expect(shown.version).toBe(2)
        expect(shown.ops).toEqual(
          (raw.ops as string[]).map((v) => (names.includes(v) ? 'modeling_' + v : v)),
        )
        expect(shown.draft_stage).toContain('modeling_shape_draft')
      }
      if (op === 'shape_draft') {
        expect(shown.hint_echo).toBe(hint)
        expect(shown.warning).toBe(raw.warning)
        expect(shown.unknown_class).toEqual(raw.unknown_class)
        expect(shown.record).toEqual(raw.record)
        expect(shown.next).toContain('modeling_shape_draft_check')
        expect(JSON.stringify(shown.tables)).toContain('modeling_shape_plan')
        expect(JSON.stringify(shown.iteration)).toContain('modeling_shape_plan')
      } else {
        expect((shown.steps as string[])[0]).toContain('modeling_shape_draft_check')
        expect((shown.steps as string[])[0]).not.toContain('modeling_modeling_')
      }
      expect(result).toStrictEqual(original)
      enabled.value = false
      expect(renderedReceipt(binding, result)).toStrictEqual(projectPureReceipt(result))
      enabled.value = true
    }
  })
})

describe('public shape input compatibility', () => {
  const draft = 'modeling_shape_draft'
  const check = 'modeling_shape_draft_check'
  const plan = 'modeling_shape_plan'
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

  it.each(['web', 'desktop'] as const)(
    'exposes the mounted input formats on %s without opening unrelated branches',
    (profile) => {
      const env = {
        DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
          [profile]: { version: '0.4.0-alpha.2', enable: ['4.1', '4.2', '8.7'] },
        }),
      }
      const pure = createPureBinding(workflowSelectors(profile, env), {
        readiness: readyFixture(),
      })!
      const surface = composeOperatorSurface(
        undefined,
        pure,
        operatorSelectors(profile, env),
      )!.kernel!
      for (const kernel of [pure.kernel!, surface]) {
        const tool = defineTestTool(
          buildKernelModelingOpParameters([], kernel),
          kernel.outputSchema(),
        )
        const validate = (op: string, modeling: JsonRecord) =>
          validateJsonSchemaValue(tool.parameters, { op, modeling })
        expect(validate(draft, { object_class: 5 })).toEqual([])
        expect(validate(draft, { object_class: 0, hint: '' })).toEqual([])
        expect(validate(check, { record: JSON.stringify(record) })).toEqual([])
        expect(validate(check, { record })).toEqual([])
        expect(validate(plan, { object_class: '' })).toEqual([])
        for (const bad of [
          { object_class: true },
          { object_class: 5, family: 'x' },
          { hint: 5 },
          { record: 5 },
          { record: [] },
          { spec: '{}' },
        ]) {
          expect(validate(draft, bad)).not.toEqual([])
        }
      }
    },
  )

  it('normalizes empty values before the frozen invoker and preserves numeric types and zero', async () => {
    const binding = createPureBinding(stubWorkflow({ value: true }))!
    const invoke = async (op: string, modeling: JsonRecord) =>
      asRecord(await binding.invoke({ op, modeling }, execMain()))
    expect(await invoke(plan, { object_class: '', family: 'solid' })).toStrictEqual(
      await invoke(plan, { family: 'solid' }),
    )
    expect(await invoke(draft, { hint: '' })).toStrictEqual(await invoke(draft, {}))
    expect(await invoke(draft, { object_class: 0 })).toStrictEqual(await invoke(draft, {}))
    const [numeric, text] = await Promise.all([
      invoke(draft, { object_class: 5, hint: '' }),
      invoke(draft, { object_class: '5' }),
    ])
    for (const [v, expected] of [
      [numeric, 5],
      [text, '5'],
    ] as const) {
      expect(v).toMatchObject({
        ok: true,
        domain: { committed: false, unknown_class: { object_class: expected } },
      })
      expect(renderedReceipt(binding, v)).toMatchObject({
        pure: { unknown_class: { object_class: expected } },
      })
    }
    expect(numeric.artifacts).not.toEqual(text.artifacts)
  })

  it('returns every issue on the original unfilled skeleton in object and JSON form', async () => {
    const binding = createPureBinding(stubWorkflow({ value: true }))!
    const initial = asRecord(
      await binding.invoke({ op: draft, modeling: { object_class: 'furniture' } }, execMain()),
    )
    const input = asRecord(initial.domain).record
    const fields = [
      'object.name',
      'object.size_class',
      'object.size_ref',
      'object.confidence',
      'parts[0].part',
      'parts[0].role',
      'parts[0].form_class',
      'parts[0].evidence',
      'parts[0].to_confirm',
      'parts[0].confidence',
    ]
    const invoke = async (value: unknown) =>
      asRecord(await binding.invoke({ op: check, modeling: { record: value } }, execMain()))
    for (const value of [input, JSON.stringify(input)]) {
      const result = await invoke(value)
      expect(result).toMatchObject({
        ok: false,
        failure: { code: 'invalid_params', scene_changed: false },
        domain: { stage: asRecord(initial.domain).stage, stats: { parts: 1, main: 0 } },
      })
      const domain = asRecord(result.domain)
      const errors = domain.errors as string[]
      const stats = asRecord(domain.stats)
      // Full ordered diagnostics from legacy shape_draft_check(shape_draft('furniture').record).
      const diagnostics = [
        domain.stage,
        errors,
        domain.warnings,
        stats.parts,
        stats.main,
        stats.forms,
        stats.feature_rows,
      ]
      expect(createHash('sha256').update(JSON.stringify(diagnostics)).digest('hex')).toBe(
        '04969a624a793b17666e9c81cd49970e62bb57ebc944d3dc560a3a2879c2bfc2',
      )
      expect(errors.map((item) => item.split(' ')[0])).toEqual(fields)
      expect(asRecord(renderedReceipt(binding, result).pure).errors).toEqual(errors)
    }
    const good = await invoke(record)
    expect(good.ok).toBe(true)
    expect(await invoke(JSON.stringify(record))).toStrictEqual(good)
  })

  it('enforces the entire UTF-8 worker request budget for both public record encodings', async () => {
    const limit = 512 * 1024
    const bytes = (form: unknown) =>
      Buffer.byteLength(JSON.stringify({ op: check, input: { record: form } }), 'utf8')
    const used = bytes({ ...record, memo: '草稿' })
    const exact = { ...record, memo: '草稿' + 'x'.repeat(limit - used) }
    const over = { ...exact, memo: exact.memo + 'x' }
    expect(bytes(exact)).toBe(limit)
    expect(bytes(over)).toBe(limit + 1)
    expect(Buffer.byteLength(JSON.stringify(over))).toBeLessThan(limit)
    const binding = createPureBinding(stubWorkflow({ value: true }))!
    const invoke = async (raw: unknown) =>
      binding.invoke({ op: check, modeling: { record: raw } }, execMain())
    for (const form of [exact, JSON.stringify(exact)]) {
      expect(await invoke(form)).toMatchObject({ ok: true, domain: { errors: [] } })
    }
    for (const form of [over, JSON.stringify(over)]) {
      expect(await invoke(form)).toMatchObject({
        ok: false,
        op: check,
        failure: { code: 'invalid_params', scene_changed: false },
      })
    }
  })

  it('rejects a numeric plan on the mounted surface before starting a worker', async () => {
    const compute = stubCompute()
    const pure = createPureBinding(stubWorkflow({ value: true }), {
      readiness: readyFixture(),
      compute,
    })!
    const composed = composeOperatorSurface(undefined, pure, operatorSelectors('web', {}))!
    const call = { op: plan, modeling: { object_class: 123 } }
    expect(await composed.invoke(call, execMain())).toMatchObject({
      ok: false,
      op: plan,
      failure: { code: 'invalid_params', scene_changed: false },
    })
    expect(compute).not.toHaveBeenCalled()
  })

  it('checks decoded inputs before computing and never grants authority to a form field', async () => {
    const compute = stubCompute()
    const binding = createPureBinding(stubWorkflow({ value: true }), {
      readiness: readyFixture(),
      compute,
    })!
    const deny = async (op: string, modeling: JsonRecord) => {
      const result = await binding.invoke({ op, modeling }, execMain())
      expect(result).toMatchObject({
        ok: false,
        failure: { code: 'invalid_params', scene_changed: false },
      })
    }
    for (const value of [
      '{',
      '[]',
      'false',
      'null',
      '"{}"',
      '{"prototype":{}}',
      '{"a":1e400}',
      '{"n":-0}',
      ' '.repeat(524289) + '{}',
    ])
      await deny(check, { record: value })
    for (const value of [
      { role: null },
      { parts: [{ role: 'subagent' }] },
      { parts: [{ role: 'main' }] },
      { parts: [{ role: null, caller: 'main' }] },
      { parts: [{ role: { value: '主体' } }] },
      { parts: [{ role: null, decision_grant: {} }] },
      { 'parts.[]': { role: '主体' } },
      { parts: { '[]': { role: '主体' } } },
    ]) {
      await deny(check, { record: value })
      await deny(check, { record: JSON.stringify(value) })
    }
    for (const v of [true, null, -0, Number.NaN, Infinity, 2 ** 53, [], {}])
      await deny(draft, { object_class: v })
    await deny(plan, { object_class: 123 })
    await deny(draft, { object_class: 3, hint: 4 })
    await deny('modeling_surface_mesh_data', { spec: '{}' })
    expect(compute).not.toHaveBeenCalled()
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
