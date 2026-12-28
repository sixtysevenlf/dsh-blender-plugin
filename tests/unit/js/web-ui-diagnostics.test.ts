import { describe, expect, it } from 'vitest'
import { createUiDiagnostics } from '../../../src/surfaces/web/ui-diagnostics.js'
import { createData } from '../../../src/surfaces/web/data.js'

function fakeTarget() {
  const listeners = new Map<string, Set<(event: any) => void>>()
  return {
    addEventListener(type: string, listener: (event: any) => void) {
      const set = listeners.get(type) || new Set()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type: string, listener: (event: any) => void) {
      listeners.get(type)?.delete(listener)
    },
    emit(type: string, event: any) {
      for (const listener of [...(listeners.get(type) || [])]) listener(event)
    },
    count() {
      let total = 0
      for (const set of listeners.values()) total += set.size
      return total
    },
  }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('browser createUiDiagnostics', () => {
  it('creates valid IDs, reuses IDs, redacts payload and NEVER rejects on RPC failures', async () => {
    const calls: any[] = []
    const rpc = async (channel: string, endpoint: string, payload: any) => {
      calls.push({ channel, endpoint, payload })
      return { ok: true, value: { logged: true, requestId: payload.clientRequestId } }
    }
    const d = createUiDiagnostics({ getRpc: () => rpc, uuid: () => 'fixed-uuid' })
    expect(d.createRequestId()).toBe('ui-fixed-uuid')
    const out = await d.reportUiError({
      view: 'presence',
      action: 'load',
      phase: 'rpc',
      errorName: 'Error',
      message: 'boom token=secret123',
      stack: 'Error: boom token=secret123\n    at app.js:1:1',
      clientRequestId: 'ui-fixed-uuid',
    })
    expect(out).toMatchObject({ logged: true, requestId: 'ui-fixed-uuid' })
    expect(calls[0]).toMatchObject({ channel: '/dsh-blender', endpoint: 'ui-event' })
    expect(calls[0].payload.clientRequestId).toBe('ui-fixed-uuid')
    expect(JSON.stringify(calls[0].payload)).not.toContain('secret123')

    const unavailable = createUiDiagnostics({ getRpc: () => null })
    await expect(
      unavailable.reportUiError({
        view: 'presence',
        action: 'load',
        phase: 'rpc',
        errorName: 'Error',
        message: 'x',
      }),
    ).resolves.toMatchObject({ logged: false, reason: 'rpc_unavailable' })

    const failing = createUiDiagnostics({
      getRpc: () => async () => ({ ok: false, error: { code: 'x', message: 'down' } }),
    })
    await expect(
      failing.reportUiError({
        view: 'presence',
        action: 'load',
        phase: 'rpc',
        errorName: 'Error',
        message: 'x',
      }),
    ).resolves.toMatchObject({ logged: false, reason: 'report_failed' })

    const throwing = createUiDiagnostics({
      getRpc: () => async () => {
        throw new Error('boom')
      },
    })
    await expect(
      throwing.reportUiError({
        view: 'presence',
        action: 'load',
        phase: 'rpc',
        errorName: 'Error',
        message: 'x',
      }),
    ).resolves.toMatchObject({ logged: false, reason: 'report_failed' })
  })

  it('deduplicates concurrent/same signature within 5s and allows after window', async () => {
    let now = 1000
    const calls: any[] = []
    const d = createUiDiagnostics({
      now: () => now,
      getRpc: () => async (_c, _e, payload: any) => {
        calls.push(payload)
        return { ok: true, value: { logged: true, requestId: payload.clientRequestId } }
      },
    })
    const base = {
      view: 'presence',
      action: 'poll',
      phase: 'rpc' as const,
      errorName: 'Error',
    }
    await Promise.all([
      d.reportUiError({ ...base, message: 'failed req-1 at 2026-12-29T01:00:00Z' }),
      d.reportUiError({ ...base, message: 'failed req-2 at 2026-12-29T01:00:01Z' }),
    ])
    expect(calls).toHaveLength(1)
    now += 4000
    await d.reportUiError({ ...base, message: 'failed req-3 at 2026-12-29T01:00:02Z' })
    expect(calls).toHaveLength(1)
    now += 2000
    await d.reportUiError({ ...base, message: 'failed req-4 at 2026-12-29T01:00:03Z' })
    expect(calls).toHaveLength(2)
  })

  it('installs global handlers once, notifies then reports, survives notify throw, and disposes', async () => {
    const target = fakeTarget()
    const notes: string[] = []
    const calls: any[] = []
    let uuid = 0
    const d = createUiDiagnostics({
      target: target as never,
      uuid: () => `id-${++uuid}`,
      notify: (text) => notes.push(text),
      getRpc: () => async (_c, _e, payload: any) => {
        calls.push(payload)
        return { ok: true, value: { logged: true, requestId: payload.clientRequestId } }
      },
    })
    const remove1 = d.installGlobalErrorHandlers()
    const remove2 = d.installGlobalErrorHandlers()
    expect(target.count()).toBe(2)
    target.emit('error', {
      error: new Error('global boom token=secret123'),
      message: 'global boom',
    })
    await flush()
    expect(notes[0]).toContain('global boom')
    expect(notes[0]).toContain('ui-id-1')
    expect(calls[0].clientRequestId).toBe('ui-id-1')
    expect(calls[0].phase).toBe('unhandled')
    expect(JSON.stringify(calls[0])).not.toContain('secret123')

    target.emit('unhandledrejection', { reason: new Error('reject boom') })
    await flush()
    expect(calls[1].phase).toBe('promise')
    expect(notes[1]).toContain('ui-id-2')

    const throwing = createUiDiagnostics({
      target: fakeTarget() as never,
      notify: () => {
        throw new Error('notify rejected')
      },
      getRpc: () => async (_c, _e, payload: any) => {
        calls.push(payload)
        return { ok: true, value: { logged: true, requestId: payload.clientRequestId } }
      },
    })
    expect(() => throwing.installGlobalErrorHandlers()).not.toThrow()
    remove1()
    remove2()
    expect(target.count()).toBe(0)
    d.dispose()
    remove1()
  })

  it('no notify global handler still reports without claiming display', async () => {
    const target = fakeTarget()
    const calls: any[] = []
    const d = createUiDiagnostics({
      target: target as never,
      uuid: () => 'only-report',
      getRpc: () => async (_c, _e, payload: any) => {
        calls.push(payload)
        return { ok: true, value: { logged: true, requestId: payload.clientRequestId } }
      },
    })
    d.installGlobalErrorHandlers()
    target.emit('error', { error: new Error('quiet boom') })
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0].clientRequestId).toBe('ui-only-report')
    d.dispose()
  })
})

describe('UI notifyError integration', () => {
  it('shows error with same requestId before reporting and still reports if notify throws', async () => {
    const data = createData()
    const events: string[] = []
    const calls: any[] = []
    data.setPresenceRpc(async (_c, endpoint, payload: any) => {
      if (endpoint === 'ui-event') {
        calls.push(payload)
        events.push('report')
        return { ok: true, value: { logged: true, requestId: payload.clientRequestId } }
      }
      return { ok: true, value: {} }
    })
    data.notifyError(
      {
        fallbackInput: {
          notify: (_level: string, text: string) => {
            events.push('notify:' + text)
            throw new Error('notify failed')
          },
        },
      },
      'Blender 选中未写入草稿：bridge_error',
    )
    await flush()
    expect(events[0]).toContain('Blender 选中未写入草稿：bridge_error')
    expect(events[0]).toMatch(/ui-[A-Za-z0-9._:-]+/)
    expect(calls).toHaveLength(1)
    expect(events[0]).toContain(calls[0].clientRequestId)
  })

  it('keeps legacy no-RPC notifyError message exact', () => {
    const data = createData()
    const calls: unknown[] = []
    data.notifyError(
      { fallbackInput: { notify: (...args: unknown[]) => calls.push(args) } },
      'legacy error',
    )
    expect(calls).toEqual([['error', 'legacy error']])
  })
})
