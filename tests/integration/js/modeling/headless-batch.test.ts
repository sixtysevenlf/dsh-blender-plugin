import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { createBatchBinding } from '../../../../src/modeling/operators/headless-batch.js'
import { executeRun } from '../../../../src/tools/run/execute.js'

const box = {
  id: 'body',
  op: 'modeling_box_create',
  input: { name: '整件', length_mm: 80, width_mm: 35, height_mm: 30, persistence: 'bake' },
}
const read = {
  id: 'observe',
  op: 'modeling_observe',
  input: { targets: [{ $ref: 'body.affected.0' }], view: 'evaluated' },
}
const req = {
  action: 'submit',
  kind: 'headless',
  op: 'modeling_batch',
  args: { steps: [box, read] },
  outdir: path.resolve('temp/test-artifacts/headless-batch'),
}
const session = {
  agent: { id: 'batch-main', session: { id: 'batch-main', header: { origin: 'main' } } },
  signal: new AbortController().signal,
}
const active = () => [
  'modeling_box_create',
  'modeling_observe',
  'modeling_bevel_add',
  'modeling_task_read',
  'modeling_evaluate',
]
function fixture(ops = active) {
  const post = vi.fn(async (_req: { body: Record<string, unknown> }) => ({
    ok: true,
    value: { ok: true, job: { id: 'job-batch', state: 'queued', kind: 'headless' } },
  }))
  const ready = vi.fn(async () => ({ ok: true }))
  const gateway = { ensureReady: ready, client: { requestJson: post } } as unknown as GatewayBinding
  const binding = createBatchBinding(ops, () => true)
  return {
    post,
    ready,
    run: (v: Record<string, unknown>, caller: unknown = session) =>
      executeRun(gateway, v, caller, binding),
  }
}

describe('protected job channel for a single factory scene', () => {
  it('uses the packaged entry, fresh output and a closed allowed list', async () => {
    const { run, post } = fixture()
    const reply = await run(req)
    expect(reply).toMatchObject({ text: expect.stringContaining('job-batch') })
    expect(post).toHaveBeenCalledOnce()
    const job = post.mock.calls[0][0].body
    expect(job).toMatchObject({
      op: 'start',
      kind: 'headless',
      factory_startup: true,
      bootstrap: true,
    })
    expect(job).not.toHaveProperty('script')
    expect(job).not.toHaveProperty('file')
    expect(path.basename(String(job.script_file))).toBe('batch_entry.py')
    expect(path.dirname(String(job.outdir))).toBe(req.outdir)
    const data = JSON.parse((job.env as Record<string, string>).DSH_MODELING_BATCH)
    expect(data.plan).toEqual(req.args)
    expect(data.caller_id).toBe(session.agent.id)
    expect(data.allowed_ops).toEqual(
      expect.arrayContaining(['modeling_box_create', 'modeling_observe']),
    )
    expect(data.allowed_ops).not.toContain('modeling_task_read')
    expect(data.allowed_ops).not.toContain('modeling_evaluate')
    expect(await run(req)).toMatchObject({ text: expect.stringContaining('job-batch') })
    expect(post.mock.calls[1][0].body.outdir).not.toEqual(job.outdir)
  })
  it('rejects untrusted callers, mixed runtime controls and invalid or unregistered steps before readiness', async () => {
    const { ready, post, run } = fixture()
    for (const caller of [
      null,
      {},
      { agent: { id: 'x', session: { id: 'x', header: { origin: 'subagent' } } } },
      { ...session, signal: AbortSignal.abort() },
    ]) {
      expect(await run(req, caller)).toMatchObject({ envelope: { ok: false } })
    }
    for (const overlay of [
      { env: {} },
      { script: 'print(1)' },
      { file: 'alien.blend' },
      { factory_startup: false },
      { script_file: 'attack.py' },
      { outdir: '../relative' },
      { kind: 'render' },
      { bootstrap: false },
      { args: { steps: [box], caller_id: 'fake' } },
    ]) {
      expect(await run({ ...req, ...overlay })).toMatchObject({ envelope: { ok: false } })
    }
    for (const steps of [
      [],
      [box, box],
      [read, box],
      [{ ...box, op: 'modeling_modifier_bake' }],
      [{ ...box, op: 'modeling_task_read' }],
      [{ ...box, id: '../a' }],
      [{ ...box, input: { ...box.input, scope: 'exclusive' } }],
      [box, { ...read, input: { ...read.input, targets: [{ $ref: 'body.__proto__' }] } }],
      Array.from({ length: 33 }, (_, i) => ({ ...box, id: 'a' + i })),
    ]) {
      expect(await run({ ...req, args: { steps } })).toMatchObject({ envelope: { ok: false } })
    }
    expect(ready).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })
  it('discards the request if the operator surface is revoked while the Gateway starts', async () => {
    let ops = active()
    const q = fixture(() => ops)
    q.ready.mockImplementation(async () => {
      ops = []
      return { ok: true }
    })
    expect(await q.run(req)).toMatchObject({ envelope: { ok: false } })
    expect(q.post).not.toHaveBeenCalled()
  })
  it('does not expose a batch without the local packaged implementation', () => {
    expect(createBatchBinding(active, () => false)).toBeUndefined()
    expect(
      createBatchBinding(
        () => [],
        () => true,
      ),
    ).toBeUndefined()
  })
  it('rejects no-op changes and invalid references before readiness or posting', async () => {
    const { ready, post, run } = fixture(() => [...active(), 'modeling_bevel_set'])
    const bevelAdd = {
      id: 'bevel',
      op: 'modeling_bevel_add',
      input: {
        target: { $ref: 'body.affected.0' },
        width_mm: 5,
        segments: 2,
        angle_deg: 30,
        persistence: 'bake',
      },
    }
    const invalidSteps: unknown[][] = [
      [
        box,
        bevelAdd,
        {
          id: 'tune',
          op: 'modeling_bevel_set',
          input: { target: { $ref: 'bevel.affected.0' }, modifier: { $ref: 'bevel.modifier' } },
        },
      ],
      [
        box,
        {
          id: 'observe',
          op: 'modeling_observe',
          input: {
            targets: [{ $ref: 'body.affected.0' }, { $ref: 'body.affected.0' }],
            view: 'evaluated',
          },
        },
      ],
      [
        box,
        {
          id: 'observe',
          op: 'modeling_observe',
          input: { targets: [{ $ref: 'body.affected.1' }], view: 'base' },
        },
      ],
      [
        box,
        bevelAdd,
        {
          id: 'tune',
          op: 'modeling_bevel_set',
          input: {
            target: { $ref: 'bevel.affected.0' },
            modifier: { $ref: 'body.modifier' },
            width_mm: 3,
          },
        },
      ],
      [
        box,
        read,
        {
          id: 'tune',
          op: 'modeling_bevel_set',
          input: {
            target: { $ref: 'body.affected.0' },
            modifier: { $ref: 'observe.stack.0.modifier' },
            width_mm: 3,
          },
        },
      ],
    ]
    for (const steps of invalidSteps) {
      expect(await run({ ...req, args: { steps } })).toMatchObject({ envelope: { ok: false } })
    }
    expect(ready).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })
})
