import { describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_SCHEMAS,
} from '../../../shared/protocol/tool-surface.generated.js'
import { MODELING_OP_POLICY } from '../../../shared/protocol/op-policy.generated.js'
import { MODELING_CATALOG } from '../../../runtime/catalog/data.generated.js'

const target = {
  id: '889d1b71-6fa4-4eb2-be06-e5eb89ebc03e',
  kind: 'object',
  revision: 3,
  generation: 0,
}
const tree = { ...target, id: '20f5977a-0c17-4dea-b172-b03865dbdd29', kind: 'node_tree' }
const calls: Record<string, Record<string, unknown>> = {
  catalog: { query: 'Grid' },
  inspect: { target: tree },
  sample: { target, tree },
  create: { target },
  add: { target: tree, node_type: 'GeometryNodeMeshGrid' },
  property: { target: tree, node: 'n1', property: 'operation', choice: 'ADD' },
  default: { target: tree, node: 'n1', socket: 'Value', value: -0.5 },
  connect: { target: tree, source: 'n1:output:Mesh', destination: 'n2:input:Geometry' },
  expose: {
    target: tree,
    name: 'Height',
    socket_type: 'NodeSocketFloat',
    direction: 'INPUT',
    minimum: -1,
    maximum: 2,
  },
  attach: { target, tree },
  value: { target, tree, identifier: 'c1', value: -0.25 },
}
const graphOps = MODELING_ACTION_DESCRIPTORS.filter((d) => d.op.startsWith('modeling_gn_'))
const schemas = MODELING_ACTION_SCHEMAS as unknown as Record<string, JsonSchemaNode>

describe('5.10 incremental GN surface', () => {
  it('binds exact typed actions to registered P effects in the catalog and policy', () => {
    expect(graphOps.map((d) => d.op)).toEqual(
      Object.keys(calls).map((name) => 'modeling_gn_' + name),
    )
    for (const d of graphOps) {
      const name = d.op.slice('modeling_gn_'.length)
      const effect = ['catalog', 'inspect', 'sample'].includes(name) ? 'read' : 'write'
      const meta = { owner: 'P', tier: 'blender-session', roles: ['main', 'sub'], effect }
      expect(d).toMatchObject(meta)
      expect(MODELING_OP_POLICY[d.op]).toMatchObject(meta)
      expect(MODELING_CATALOG.find((x) => x.op === d.op)).toEqual(d)
      expect(validateJsonSchemaValue(schemas[d.op], calls[name])).toEqual([])
      for (const extra of [{ caller: 'main' }, { scope: 'exclusive' }, { code: 'pass' }]) {
        expect(validateJsonSchemaValue(schemas[d.op], { ...calls[name], ...extra })).not.toEqual([])
      }
    }
  })
  it('keeps graph state selections on the closed, authorized node property surface', () => {
    const schema = schemas.modeling_gn_property
    for (const edit of [
      { node: 'n1', property: 'n1:input:Value_001', choice: 'DISCONNECTED' },
      { node: 'n1', property: 'node_state', choice: 'REMOVED' },
    ]) {
      const input = { target: tree, ...edit, shared: true }
      expect(validateJsonSchemaValue(schema, input)).toEqual([])
      for (const extra of [{ source: 'a' }, { scope: 'exclusive' }, { shared: 1 }]) {
        expect(validateJsonSchemaValue(schema, { ...input, ...extra })).not.toEqual([])
      }
    }
    expect(MODELING_OP_POLICY.modeling_gn_property).toMatchObject({
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
    })
  })
  it('rejects unsupported sockets, directions and stringified numeric controls', () => {
    const expose = schemas.modeling_gn_expose
    expect(expose).toBeDefined()
    for (const change of [{ socket_type: 'RNA' }, { direction: 'BOTH' }, { minimum: '0' }]) {
      expect(validateJsonSchemaValue(expose, { ...calls.expose, ...change })).not.toEqual([])
    }
    expect(
      validateJsonSchemaValue(schemas.modeling_gn_value, { ...calls.value, value: '1' }),
    ).not.toEqual([])
    expect(graphOps.find((x) => String(x.op) === 'modeling_gn_default')?.errors).toEqual(
      expect.arrayContaining(['input_is_linked', 'out_of_range']),
    )
  })
})
