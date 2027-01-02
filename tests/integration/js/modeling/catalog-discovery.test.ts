import { describe, expect, it, vi } from 'vitest'
import { executeOp, type ModelingDispatch } from '../../../../src/tools/op/execute.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import type { HostContext } from '../../../../src/host/context.js'

function setup() {
  const ready = vi.fn(async () => ({ ok: false }))
  const binding = { ensureReady: ready } as unknown as GatewayBinding
  const invoke = vi.fn()
  const legal = ['modeling_task_read', 'modeling_gn_inspect', 'modeling_shape_plan']
  let current = [...legal]
  const dispatch: ModelingDispatch = {
    legal,
    modeling: { ops: legal, invoke, render: () => [], availableOps: () => current },
  }
  const run = (args: Record<string, unknown>) =>
    executeOp({} as HostContext, binding, args, dispatch) as Promise<{ text: string }>
  return {
    run,
    ready,
    invoke,
    change: (ops: string[]) => {
      current = ops
    },
  }
}

describe('active shape instructions in class, handoff and catalog results', () => {
  it('uses only the currently available names for instructions and retains the real inventory', async () => {
    const legal = [
      'modeling_shape_draft',
      'modeling_shape_draft_check',
      'modeling_shape_plan',
      'modeling_shape_help',
    ]
    let current = legal
    const source = {
      ok: true,
      op: 'catalog',
      text: 'blender_op(op="shape_draft", args={object_class:"vehicle"}) → shape_draft_check → shape_plan → shape_loft',
      classes: 12,
      provenance: { verdict: 'current' },
      ops: ['shape_draft', 'shape_loft'],
    }
    const gateway = {
      ensureReady: async () => ({ ok: true }),
      client: { requestJson: async () => ({ ok: true, value: { ok: true, result: source } }) },
    } as unknown as GatewayBinding
    const dispatch: ModelingDispatch = {
      legal,
      modeling: { ops: legal, availableOps: () => current, invoke: vi.fn(), render: () => [] },
    }
    const lookup = async (args: Record<string, unknown>) => {
      const response = (await executeOp(
        {} as HostContext,
        gateway,
        { op: 'catalog', args },
        dispatch,
      )) as { text: string }
      return JSON.parse(response.text.slice(response.text.indexOf('\n') + 1))
    }
    for (const args of [{ class: 'recon' }, { classes: true }, { handoff: true }]) {
      const value = await lookup(args)
      expect(value.text).toContain('op="modeling_shape_draft", modeling={')
      expect(value.text).toContain('modeling_shape_draft_check → modeling_shape_plan → shape_loft')
      expect(value.ops).toEqual(source.ops)
      expect(value.provenance).toEqual(source.provenance)
    }
    current = ['modeling_shape_plan']
    expect((await lookup({ class: 'recon' })).text).toContain(
      'shape_draft_check → modeling_shape_plan → shape_loft',
    )
    current = []
    expect(await lookup({ classes: true })).toEqual(source)
    expect(source.text).toContain('op="shape_draft", args=')
  })
})

describe('blender_op active modeling discovery', () => {
  it('does not acquire a session or call a handler for a directory lookup', async () => {
    const { run, change, ready, invoke } = setup()
    const list = { op: 'catalog', args: { family: 'modeling' } }
    expect((await run({ action: 'help', args: { family: 'modeling' } })).text).toContain('family')
    const current = JSON.parse((await run(list)).text)
    expect(current.actions.map((d: { op: string }) => d.op)).toEqual([
      'modeling_task_read',
      'modeling_gn_inspect',
      'modeling_shape_plan',
    ])
    const detail = JSON.parse(
      (
        await run({
          op: 'catalog',
          args: JSON.stringify({ family: 'modeling', op: 'modeling_gn_inspect' }),
        })
      ).text,
    )
    expect(detail.actions[0].input.required).toEqual(['target'])
    change(['modeling_shape_plan', 'modeling_join_world_space'])
    expect((await run(list)).text).not.toContain('modeling_gn_inspect')
    expect((await run(list)).text).not.toContain('modeling_join_world_space')
    expect((await run({ action: 'help', args: { family: 'modeling' } })).text).toContain('modeling')
    expect(ready).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalled()
  })
  it('rejects misrouted authority and does not reflect an unlisted name', async () => {
    const { run, invoke, ready } = setup()
    const hidden = 'private-payload-canary'
    const result = await run({ op: 'catalog', args: { family: 'modeling', op: hidden } })
    expect(JSON.parse(result.text).actions).toEqual([])
    expect(JSON.stringify(result)).not.toContain(hidden)
    expect(
      JSON.stringify(await run({ op: 'catalog', args: { family: 'modeling', callback: hidden } })),
    ).toContain('invalid_params')
    expect(invoke).not.toHaveBeenCalled()
    expect(ready).not.toHaveBeenCalled()
  })
})
