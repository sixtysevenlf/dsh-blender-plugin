import { describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { executeRun } from '../../../../src/tools/run/execute.js'

const request = {
  action: 'submit',
  kind: 'headless',
  op: 'modeling_batch',
  outdir: path.resolve('specimen'),
  args: {
    steps: [
      {
        id: 'body',
        op: 'modeling_box_create',
        input: { length_mm: 50, width_mm: 25, height_mm: 10, persistence: 'bake' },
      },
    ],
  },
}
const main = {
  agent: { id: 'agent', session: { id: 'session', header: { origin: 'main' } } },
  signal: new AbortController().signal,
}
function target() {
  const post = vi.fn(async () => ({
    ok: true,
    value: { ok: true, job: { id: 'job-batch', state: 'queued', kind: 'headless' } },
  }))
  const ready = vi.fn(async () => ({ ok: true }))
  return {
    post,
    ready,
    api: { client: { requestJson: post }, ensureReady: ready } as unknown as GatewayBinding,
  }
}

describe('closed batch submission', () => {
  it('never sends a caller script through disabled or legacy batch mode', async () => {
    const q = target()
    const out = await executeRun(q.api, { ...request, script: 'raise Exception()' })
    expect(q.post).not.toHaveBeenCalled()
    expect(q.ready).not.toHaveBeenCalled()
    expect(out).toMatchObject({ envelope: { ok: false } })
  })
  it('uses the enabled authenticated path only and checks again after waiting', async () => {
    const q = target()
    const batch = {
      names: () => ['modeling_box_create'],
      prepare: vi.fn(() => ({
        request: { kind: 'headless', script_file: 'fixed.py', outdir: request.outdir },
        resultDir: 'test/result',
        stillAllowed: () => false,
      })),
    }
    const reply = await executeRun(q.api, request, main, batch)
    expect(batch.prepare).toHaveBeenCalledOnce()
    expect(q.ready).toHaveBeenCalledOnce()
    expect(q.post).not.toHaveBeenCalled()
    expect(reply).toMatchObject({ envelope: { ok: false } })
  })
  it('keeps old single-script requests asynchronous', async () => {
    const q = target()
    expect(await executeRun(q.api, { kind: 'headless', script: 'print(1)' })).toMatchObject({
      text: expect.stringContaining('job-batch'),
    })
    expect(q.post).toHaveBeenCalledOnce()
  })
})
