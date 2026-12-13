import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import vm from 'node:vm'
import { pkgPath } from '../../../helpers/pkg'

const EXTERNAL_ID = 'dsh-blender-plugin'
const OLD_SOURCE = fs.readFileSync(pkgPath('lib', 'client.js'), 'utf8')
const NEXT_SOURCE = fs.readFileSync(pkgPath('lib', 'client.next.js'), 'utf8')
const BUNDLES = [
  { name: 'lib/client.js', source: OLD_SOURCE },
  { name: 'lib/client.next.js', source: NEXT_SOURCE },
] as const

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

describe.each(BUNDLES)('client bundle contract ($name)', ({ name, source }) => {
  it('registers a factory under the package id', () => {
    const { registration } = loadBundle(name, source)
    expect(registration.id).toBe(EXTERNAL_ID)
    expect(registration.factory).toBeTypeOf('function')
  })

  it('materializes the documented apply / inject surface', () => {
    const { registration } = loadBundle(name, source)
    const exported = materialize(registration)
    expect(exported.apply).toBeTypeOf('function')
    expect(exported.inject).toContain('slots')
    expect(exported.__selftest.DEFAULT_BACKEND).toBe('http://127.0.0.1:39877')
    expect(exported.__selftest.splitRef('material:Oak')).toEqual({ kind: 'material', name: 'Oak' })
    expect(exported.__selftest.splitRef('Cube')).toEqual({ kind: 'object', name: 'Cube' })
    expect(
      exported.__selftest.onPickItem({ candidate: { value: 'object:Cube', name: 'Cube' } }),
    ).toMatchObject({ insert: { ref: 'object:Cube', clipboardText: '@Cube' } })
  })

  it('has no ESM syntax, Node builtins or top-level await', () => {
    expect(source).not.toMatch(/^\s*(import|export)\s/m)
    expect(source).not.toMatch(
      /require\(['"](?:node:)?(?:fs|path|net|http|https|child_process)['"]\)/,
    )
    expect(source).not.toMatch(/^await\s/m)
  })
})

describe('new bundle parity', () => {
  it('exports every public key and selftest key of the legacy bundle', () => {
    const old = materialize(loadBundle('lib/client.js', OLD_SOURCE).registration)
    const next = materialize(loadBundle('lib/client.next.js', NEXT_SOURCE).registration)
    for (const key of Object.keys(old)) expect(next).toHaveProperty(key)
    for (const key of Object.keys(old.__selftest)) expect(next.__selftest).toHaveProperty(key)
  })
})
