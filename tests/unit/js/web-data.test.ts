import { afterEach, describe, expect, it } from 'vitest'
import { createData } from '../../../src/surfaces/web/data.js'
import {
  createTransport,
  errText,
  readDraftInfo,
  serviceOf,
  notifyError,
  stripTrailingSlashes,
} from '../../../src/surfaces/web/data/transport.js'
import { createMentions } from '../../../src/surfaces/web/data/mentions.js'
import { createSelection } from '../../../src/surfaces/web/data/selection.js'
import { createSessionFallback } from '../../../src/surfaces/web/data/session.js'
import type { WebCtx } from '../../../src/surfaces/web/context.js'
import type { TransportApi } from '../../../src/surfaces/web/data/transport.js'

const originalWindow = (globalThis as unknown as { window?: unknown }).window

function setWindow(value: unknown): void {
  ;(globalThis as unknown as { window?: unknown }).window = value
}

afterEach(() => {
  setWindow(originalWindow)
})

function transport(overrides: Partial<TransportApi> = {}): TransportApi {
  return {
    getPresenceRpc: () => null,
    setPresenceRpc: () => {},
    webRpc: async () => ({ ok: false, status: 0, body: null, error: 'rpc unavailable' }),
    errText,
    serviceOf,
    notifyError,
    readDraftInfo,
    ...overrides,
  }
}

describe('web transport helpers', () => {
  it('trims trailing slashes and stringifies', () => {
    expect(stripTrailingSlashes('http://x///')).toBe('http://x')
    expect(stripTrailingSlashes(undefined)).toBe('')
    expect(stripTrailingSlashes('/')).toBe('')
  })

  it('formats every error shape', () => {
    expect(errText(null)).toBe('未知错误')
    expect(errText('boom')).toBe('boom')
    expect(errText({ message: 'bad' })).toBe('bad')
    expect(errText(42)).toBe('42')
  })

  it('resolves services through get or direct properties', () => {
    expect(serviceOf({ get: (name: string) => (name === 'x' ? 1 : 0) }, 'x')).toBe(1)
    expect(serviceOf({ x: 2 }, 'x')).toBe(2)
    expect(
      serviceOf(
        {
          get: () => {
            throw new Error('no')
          },
        },
        'x',
      ),
    ).toBeUndefined()
    expect(serviceOf(null, 'x')).toBeUndefined()
  })

  it('reads a draft snapshot only when the store is readable', () => {
    expect(readDraftInfo({ state: { getSnapshot: () => ({ draft: 'hello' }) } })).toEqual({
      readable: true,
      draft: 'hello',
    })
    expect(readDraftInfo({ state: { getSnapshot: () => ({}) } })).toEqual({
      readable: false,
      draft: '',
    })
    expect(
      readDraftInfo({
        state: {
          getSnapshot: () => {
            throw new Error('no')
          },
        },
      }),
    ).toEqual({ readable: false, draft: '' })
    expect(readDraftInfo(null)).toEqual({ readable: false, draft: '' })
  })

  it('notifies through the fallback input and stays silent on failure', () => {
    const calls: Array<[string, string]> = []
    notifyError(
      { fallbackInput: { notify: (level: string, text: string) => calls.push([level, text]) } },
      'oops',
    )
    expect(calls).toEqual([['error', 'oops']])
    expect(() =>
      notifyError(
        {
          fallbackInput: {
            notify: () => {
              throw new Error('no')
            },
          },
        },
        'x',
      ),
    ).not.toThrow()
    expect(() => notifyError(null, 'x')).not.toThrow()
  })
})

describe('web host RPC transport', () => {
  it('calls the bound host RPC web endpoint and returns its value as the body', async () => {
    const calls: unknown[] = []
    const api = createTransport()
    api.setPresenceRpc(async (channel, endpoint, payload) => {
      calls.push([channel, endpoint, payload])
      return { ok: true, value: { presence: { sessions: [] }, virtualGui: {} } }
    })
    const result = await api.webRpc('host-state')
    expect(calls).toEqual([['/dsh-blender', 'web', { op: 'host-state' }]])
    expect(result).toEqual({
      ok: true,
      status: 200,
      body: { presence: { sessions: [] }, virtualGui: {} },
      error: null,
    })
  })

  it('passes op payloads and surfaces structured host failures', async () => {
    const calls: unknown[] = []
    const api = createTransport()
    api.setPresenceRpc(async (channel, endpoint, payload) => {
      calls.push([channel, endpoint, payload])
      return {
        ok: false,
        error: { code: 'gateway_unreachable', message: 'Gateway 不可达', details: {} },
      }
    })
    const result = await api.webRpc('scene-items', { q: 'cu' })
    expect(calls).toEqual([['/dsh-blender', 'web', { op: 'scene-items', q: 'cu' }]])
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Gateway 不可达')
  })

  it('reports a missing RPC and folds thrown RPC calls into values', async () => {
    const missing = await createTransport().webRpc('selection-latest')
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('DSH 连接服务不可用')

    const api = createTransport()
    api.setPresenceRpc(async () => {
      throw new Error('offline')
    })
    const thrown = await api.webRpc('selection-consume', { seq: 1, ok: true })
    expect(thrown).toEqual({ ok: false, status: 0, body: null, error: 'offline' })
  })

  it('never reads localStorage, window globals or direct fetch for backend resolution', async () => {
    let touched = 0
    setWindow({
      fetch: async () => {
        touched += 1
        return new Response('{}')
      },
      localStorage: {
        getItem: () => {
          touched += 1
          return 'http://127.0.0.1:39877'
        },
      },
      __DSH_BLENDER_BACKEND__: 'http://127.0.0.1:39877',
    })
    const api = createTransport()
    api.setPresenceRpc(async () => ({ ok: true, value: { ok: true } }))
    await api.webRpc('host-state')
    expect(touched).toBe(0)
    expect('backend' in api).toBe(false)
    expect('setConfiguredBackend' in api).toBe(false)
    expect('resolveConfiguredBackend' in api).toBe(false)
    expect('fetchJSON' in api).toBe(false)
    expect('postJSON' in api).toBe(false)
  })
})

describe('web transport facade', () => {
  it('stores and clears the bound host RPC', () => {
    const api = createTransport()
    const rpc = async () => null
    expect(api.getPresenceRpc()).toBeNull()
    api.setPresenceRpc(rpc)
    expect(api.getPresenceRpc()).toBe(rpc)
    api.setPresenceRpc(null)
    expect(api.getPresenceRpc()).toBeNull()
  })
})

describe('web mentions', () => {
  it('splits known ref prefixes and falls back to object', () => {
    const api = createMentions(transport())
    expect(api.splitRef('object:Cube')).toEqual({ kind: 'object', name: 'Cube' })
    expect(api.splitRef('material:Wood')).toEqual({ kind: 'material', name: 'Wood' })
    expect(api.splitRef('collection:Set')).toEqual({ kind: 'collection', name: 'Set' })
    expect(api.splitRef('other:Cube')).toEqual({ kind: 'object', name: 'other:Cube' })
    expect(api.splitRef('')).toEqual({ kind: 'object', name: '' })
  })

  it('maps scene items through the bound host RPC web endpoint', async () => {
    const calls: unknown[] = []
    const tr = createTransport()
    tr.setPresenceRpc(async (channel, endpoint, payload) => {
      calls.push([channel, endpoint, payload])
      return {
        ok: true,
        value: {
          ok: true,
          objects: [{ name: 'Cube', type: 'MESH' }, { missing: true }],
          materials: [{ name: 'Wood' }],
          collections: [{ name: 'Set' }],
        },
      }
    })
    const api = createMentions(tr)
    const rows = await api.sceneItemCandidates({ query: 'cu' })
    expect(calls).toEqual([['/dsh-blender', 'web', { op: 'scene-items', q: 'cu' }]])
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ name: 'Cube', value: 'object:Cube', section: '对象' })
    expect(rows[1]).toMatchObject({ name: 'Wood', value: 'material:Wood', section: '材质' })
    expect(rows[2]).toMatchObject({ name: 'Set', value: 'collection:Set', section: '集合' })
  })

  it('returns an empty list for failures and thrown RPCs', async () => {
    const failed = createMentions(
      transport({
        webRpc: async () => ({ ok: false, status: 0, body: null, error: 'x' }),
      }),
    )
    expect(await failed.sceneItemCandidates({})).toEqual([])

    const rejected = createMentions(
      transport({
        webRpc: async () => {
          throw new Error('x')
        },
      }),
    )
    expect(await rejected.sceneItemCandidates({ query: 'x' })).toEqual([])

    const notOk = createMentions(
      transport({
        webRpc: async () => ({ ok: true, status: 200, body: { ok: false }, error: null }),
      }),
    )
    expect(await notOk.sceneItemCandidates({})).toEqual([])
  })

  it('builds the pick insert and codec output', () => {
    const api = createMentions(transport())
    expect(api.onPickItem({ candidate: { value: 'material:Wood', name: 'Wood' } }).insert).toEqual({
      source: 'blender',
      ref: 'material:Wood',
      label: 'Wood',
      appearance: 'file',
      clipboardText: '@Wood',
    })
    expect(api.onPickItem({ candidate: { name: 'Cube' } }).insert.ref).toBe('Cube')
    expect(api.blenderCodec.clipboardText('object:Cube')).toBe('@Cube')
    return expect(api.blenderCodec.serialize('collection:Set')).resolves.toBe(
      '<blender-collection>Set</blender-collection>',
    )
  })
})

describe('web selection bridge', () => {
  const api = createSelection()

  it('requires a non-empty message', async () => {
    expect(await api.applySelectionToDraft({}, null)).toEqual({
      ok: false,
      reason: '没有对象名可插入（空选中）',
    })
  })

  it('requires a session and a write channel', async () => {
    const payload = { selection: { kind: 'objects', names: ['Cube'] } }
    expect(await api.applySelectionToDraft({}, payload)).toMatchObject({
      ok: false,
      reason: '未取得 sessionId —— 不能写入草稿',
    })
    expect(await api.applySelectionToDraft({ sessionId: 's' }, payload)).toMatchObject({
      ok: false,
      reason: '未取得 inputActions —— 无法写入草稿',
    })
  })

  it('writes through inputActions and retries once', async () => {
    let attempts = 0
    const result = await api.applySelectionToDraft(
      {
        sessionId: 's',
        inputActions: {
          captureInsertion: () => ({}),
          insertText: () => {
            attempts += 1
            return attempts === 2
          },
        },
      },
      { selection: { kind: 'objects', names: ['Cube'] } },
    )
    expect(attempts).toBe(2)
    expect(result).toMatchObject({ ok: true, how: 'actions' })
  })

  it('fails when inputActions rejects both attempts', async () => {
    const result = await api.applySelectionToDraft(
      {
        sessionId: 's',
        inputActions: {
          captureInsertion: () => ({}),
          insertText: () => {
            throw new Error('locked')
          },
        },
      },
      { selection: { kind: 'objects', names: ['Cube'] } },
    )
    expect(result).toMatchObject({ ok: false, reason: '文本插入被拒（草稿正在变或已锁定）' })
  })

  it('writes through the fallback only when the draft is empty', async () => {
    const writes: string[] = []
    const base = {
      sessionId: 's',
      fallbackInput: {
        state: { getSnapshot: () => ({ draft: '' }) },
        setDraft: (text: string) => writes.push(text),
      },
    }
    const payload = { selection: { kind: 'objects', names: ['Cube'] } }
    expect((await api.applySelectionToDraft(base, payload)).ok).toBe(true)
    expect(writes).toHaveLength(1)

    expect(
      await api.applySelectionToDraft(
        {
          sessionId: 's',
          fallbackInput: { state: { getSnapshot: () => ({ draft: 'busy' }) } },
        },
        payload,
      ),
    ).toMatchObject({ ok: false, reason: '草稿已有内容，备用通道不覆盖' })

    expect(
      await api.applySelectionToDraft({ sessionId: 's', fallbackInput: { state: {} } }, payload),
    ).toMatchObject({ ok: false, reason: '备用通道读不到当前草稿' })
  })

  it('reports unreadable and throwing fallback writes', async () => {
    const payload = { selection: { kind: 'objects', names: ['Cube'] } }
    expect(
      await api.applySelectionToDraft(
        {
          sessionId: 's',
          fallbackInput: { state: { getSnapshot: () => ({ draft: '' }) } },
        },
        payload,
      ),
    ).toMatchObject({ ok: false, reason: '文本写入失败：setDraft unavailable' })

    expect(
      await api.applySelectionToDraft(
        {
          sessionId: 's',
          fallbackInput: {
            state: { getSnapshot: () => ({ draft: '' }) },
            setDraft: () => {
              throw new Error('locked')
            },
          },
        },
        payload,
      ),
    ).toMatchObject({ ok: false, reason: '文本写入失败：locked' })
  })

  it('passes collection and object payloads to the shared formatter', () => {
    expect(
      api.selectionMessageText({
        selection: { kind: 'collection', collection: 'Set', names: ['A', 'B'], count: 2 },
      }),
    ).toContain('Blender 集合：Set')
    expect(api.selectionMessageText({ selection: { kind: 'objects', names: [] } })).toBeNull()
    expect(
      api.selectionMessageText({
        selection: {
          kind: 'objects',
          names: ['Cube'],
          active: 'Cube',
          mode: 'OBJECT',
          collections: [{ name: 'Scene', count: 1 }],
          count: 1,
        },
      }),
    ).toContain('活动对象：Cube')
  })
})

describe('web session fallback', () => {
  it('finds the conversation input through sessions.scope', () => {
    const input = { for: () => ({ setDraft: () => {} }) }
    const ctx = {
      get: (name: string) =>
        name === 'sessions'
          ? {
              scope: () => ({
                get: (key: string) => (key === 'conversation' ? { input } : null),
              }),
            }
          : null,
    } as unknown as WebCtx
    const api = createSessionFallback(transport())
    const result = api.sessionFallback(ctx, 's1')
    expect(result.blenderSessionId).toBe('s1')
    expect(result.blenderInput).toBeTruthy()
  })

  it('returns no input when the host shape is missing or throws', () => {
    const api = createSessionFallback(transport())
    expect(api.sessionFallback(null, 's1').blenderInput).toBeNull()
    expect(
      api.sessionFallback(
        {
          get: () => {
            throw new Error('no')
          },
        } as unknown as WebCtx,
        's1',
      ).blenderInput,
    ).toBeNull()
  })
})

describe('createData merges every slice', () => {
  it('exposes RPC transport, selection, mentions and session methods', () => {
    const data = createData()
    expect(typeof data.webRpc).toBe('function')
    expect('backend' in data).toBe(false)
    expect('fetchJSON' in data).toBe(false)
    expect(typeof data.applySelectionToDraft).toBe('function')
    expect(typeof data.splitRef).toBe('function')
    expect(typeof data.sessionFallback).toBe('function')
  })
})
