import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import vm from 'node:vm'
import { pkgPath } from '../../helpers/pkg'
import { createWebPlugin } from '../../../src/surfaces/web/index.js'

/** Minimal React surface: the parity checks call data/components metadata only. */
const react = {
  createElement: () => null,
  useState: (value: unknown) => [value, () => {}] as const,
  useEffect: () => {},
  useRef: (value: unknown) => ({ current: value }),
}

const source = fs.readFileSync(pkgPath('lib', 'client.js'), 'utf8')

function loadOld(): Record<string, any> {
  let registration: any = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (def: any) => {
          registration = def
        },
      },
    },
    console,
    fetch: async () => ({ ok: false, status: 0, json: async () => ({}) }),
    localStorage: { getItem: () => null, setItem: () => {} },
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  return registration.factory((id: string) => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  }).__selftest
}

const oldApi = loadOld()
const newApi = createWebPlugin(react as any).__selftest

const selectionFixtures: unknown[] = [
  { kind: 'objects', names: ['Cube', 'Suzanne'], count: 2, active: 'Cube', mode: 'OBJECT' },
  { kind: 'objects', names: ['Cube'], count: 1, truncated: true },
  { kind: 'collection', collection: 'Parts', names: ['a', 'b'], count: 2 },
  {
    kind: 'objects',
    names: ['Mesh'],
    count: 1,
    sub: {
      type: 'MESH',
      object: 'Mesh',
      mode: 'EDIT',
      counts: { vertices: 2, edges: 1, faces: 0 },
      indices: { vertices: [0, 5], edges: [3], faces: [] },
    },
  },
  {
    kind: 'objects',
    names: ['Rig'],
    count: 1,
    sub: {
      type: 'ARMATURE',
      object: 'Rig',
      mode: 'POSE',
      counts: { bones: 2 },
      bones: ['spine', 'head'],
    },
  },
  { kind: 'collection', names: [], count: 0 },
]

describe('web slice parity with the legacy bundle', () => {
  it('keeps the legacy selftest surface', () => {
    for (const key of Object.keys(oldApi)) expect(newApi).toHaveProperty(key)
    const plugin = createWebPlugin(react as any)
    expect(plugin.apply).toBeTypeOf('function')
    expect(plugin.inject).toEqual(['slots', 'sidebarRight', 'sidebarRightTabs'])
  })

  it('keeps ref/mention behavior identical', () => {
    for (const ref of ['material:Oak', 'Cube', 'collection:Set']) {
      expect(newApi.splitRef(ref)).toEqual(oldApi.splitRef(ref))
    }
    const pick = { candidate: { value: 'object:Cube', name: 'Cube' } }
    expect(newApi.onPickItem(pick)).toEqual(oldApi.onPickItem(pick))
    expect(newApi.blenderCodec.clipboardText('material:Oak')).toBe(
      oldApi.blenderCodec.clipboardText('material:Oak'),
    )
  })

  it('keeps selection draft text identical', () => {
    for (const fixture of selectionFixtures) {
      expect(newApi.selectionMessageText(fixture)).toEqual(oldApi.selectionMessageText(fixture))
    }
  })

  it('keeps presence rows and virtual-gui counts identical', () => {
    const body = {
      presence: {
        sessions: [
          {
            id: 's1',
            kind: 'virtual-gui',
            instanceId: 'inst-1',
            agents: [
              {
                id: 'a1',
                shortId: 'a',
                displayName: 'A',
                color: '#fff',
                view: { viewpoint: 'front' },
              },
            ],
          },
        ],
      },
      virtualGui: { total: 2, userGui: 1, virtualGui: 1, enabled: true, ready: true, missing: [] },
    }
    expect(newApi.presenceRowsFromState(body)).toEqual(oldApi.presenceRowsFromState(body))
    expect(newApi.virtualGuiCounts(body)).toEqual(oldApi.virtualGuiCounts(body))
    expect(newApi.formatPresenceTime(0)).toBe(oldApi.formatPresenceTime(0))
  })

  it('keeps DNN status/probe formatting identical', () => {
    const status = {
      available: true,
      connected: true,
      selected: { id: 'yolov5s', path: '/tmp/weights.pt' },
      applied: { id: 'yolov5s', path: '/tmp/weights.pt' },
      candidates: [{ id: 'yolov5n', path: '/tmp/w.pt' }],
      download: { state: 'idle', progress: 0 },
    }
    expect(newApi.dnnStatusText(status)).toBe(oldApi.dnnStatusText(status))
    expect(newApi.dnnProbeText({ ok: true, checks: [] })).toBe(
      oldApi.dnnProbeText({ ok: true, checks: [] }),
    )
    expect(newApi.dnnFormatBytes(1024)).toBe(oldApi.dnnFormatBytes(1024))
    expect(newApi.dnnErrorText({ ok: false, error: 'boom' })).toBe(
      oldApi.dnnErrorText({ ok: false, error: 'boom' }),
    )
  })
})
