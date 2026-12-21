import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import vm from 'node:vm'
import { pkgPath } from '../../../helpers/pkg'

const EXTERNAL_ID = 'dsh-blender-plugin'
const SOURCE = fs.readFileSync(pkgPath('lib', 'client.js'), 'utf8')

function loadBundle(relative: string, source: string) {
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
  vm.runInNewContext(source, sandbox, { filename: relative })
  return { source, registration }
}

const react = {
  createElement: () => null,
  useState: (value: unknown) => [value, () => {}] as const,
  useEffect: () => {},
  useRef: (value: unknown) => ({ current: value }),
}

function materialize(registration: any) {
  return registration.factory((id: string) => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  })
}

describe('client bundle contract', () => {
  it('registers a factory under the package id', () => {
    const { registration } = loadBundle('lib/client.js', SOURCE)
    expect(registration.id).toBe(EXTERNAL_ID)
    expect(registration.factory).toBeTypeOf('function')
  })

  it('materializes the documented apply / inject surface', () => {
    const { registration } = loadBundle('lib/client.js', SOURCE)
    const exported = materialize(registration)
    expect(exported.apply).toBeTypeOf('function')
    expect(exported.inject).toContain('slots')
    expect(exported.__selftest.DEFAULT_BACKEND).toBeUndefined()
    expect(exported.__selftest.LS_BACKEND_KEY).toBeUndefined()
    expect(exported.__selftest.splitRef('material:Oak')).toEqual({ kind: 'material', name: 'Oak' })
    expect(exported.__selftest.splitRef('Cube')).toEqual({ kind: 'object', name: 'Cube' })
    expect(
      exported.__selftest.onPickItem({ candidate: { value: 'object:Cube', name: 'Cube' } }),
    ).toMatchObject({ insert: { ref: 'object:Cube', clipboardText: '@Cube' } })
  })

  it('has no ESM syntax, Node builtins or top-level await', () => {
    const { source } = loadBundle('lib/client.js', SOURCE)
    expect(source).not.toMatch(/^\s*(import|export)\s/m)
    expect(source).not.toMatch(
      /require\(['"](?:node:)?(?:fs|path|net|http|https|child_process)['"]\)/,
    )
    expect(source).not.toMatch(/^await\s/m)
  })

  it('has no default backend port constant or browser backend override', () => {
    const { source } = loadBundle('lib/client.js', SOURCE)
    expect(source).not.toMatch(/127\.0\.0\.1:\d+/)
    expect(source).not.toContain('DEFAULT_BACKEND')
    expect(source).not.toContain('__DSH_BLENDER_BACKEND__')
    expect(source).not.toContain('dsh-blender-plugin:backend')
    expect(source).not.toContain('LS_BACKEND_KEY')
  })
})
