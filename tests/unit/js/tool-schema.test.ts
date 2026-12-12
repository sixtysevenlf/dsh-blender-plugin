import { describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import * as plugin from '../../../src/index'
import { TOOL_ACTION_SETS, TOOL_NAMES, type ToolName } from '../../../src/tools/action-sets.js'
import { T } from '../../../src/constants.js'
import { createFakeContext } from '../../helpers/fake-context'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'

interface RegisteredTool {
  name: ToolName
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown[] }
  execute(args: unknown, exec: unknown): Promise<unknown>
  isConcurrencySafe?: boolean | (() => boolean)
  timeoutMs?: number
}

interface Applied {
  tools: RegisteredTool[]
  requests: Array<{ method: string; path: string }>
  dispose(): Promise<void>
}

async function applyWithFakeGateway(): Promise<Applied> {
  const gateway = await startFakeBackend()
  const fake = createFakeContext()
  plugin.apply(fake.ctx, { autoStart: false, tui: false, port: gateway.port })
  const tools = fake.tools.filter((tool) => (TOOL_NAMES as readonly string[]).includes(tool.name))
  return {
    tools: tools as unknown as RegisteredTool[],
    requests: gateway.requests,
    async dispose() {
      fake.dispose()
      await gateway.close()
    },
  }
}

function toolNamed(tools: RegisteredTool[], name: ToolName): RegisteredTool {
  const found = tools.find((tool) => tool.name === name)
  if (!found) throw new Error('missing tool ' + name)
  return found
}

function failureEnvelope(code: string): Record<string, unknown> {
  return {
    text: 'failed',
    envelope: {
      ok: false,
      code,
      error: code,
      hint: 'fix it',
      stage: 'transport',
      http: 503,
      retryable: true,
      message: 'failed',
      next_action: 'retry',
    },
  }
}

function planReceipt(): Record<string, unknown> {
  return {
    text: 'ok',
    envelope: {
      contract: 'receipt.v2',
      op: 'object.create',
      verdict: 'pass',
      summary: 'created',
      top_defects: [],
      next: [],
      images: [],
      provenance: { ms: 1 },
    },
  }
}

describe('tool parameter schemas', () => {
  it('rejects an unknown action with the available actions and makes no request', async () => {
    const applied = await applyWithFakeGateway()
    try {
      const session = toolNamed(applied.tools, 'blender_session')
      const violations = validateJsonSchemaValue(session.parameters, {
        action: 'definitely_not_an_action',
      })
      expect(violations.length).toBeGreaterThan(0)
      // The DSH validator names the property and lists every allowed action.
      expect(violations.join(' ')).toContain('action')
      expect(violations.join(' ')).toContain('list')

      await expect(
        session.execute(
          { action: 'definitely_not_an_action' },
          { signal: new AbortController().signal },
        ),
      ).rejects.toThrow(/action/)
      expect(applied.requests).toHaveLength(0)
    } finally {
      await applied.dispose()
    }
  })

  it('declares the action enum only for tools that have actions', async () => {
    const applied = await applyWithFakeGateway()
    try {
      for (const tool of applied.tools) {
        const properties = (tool.parameters as Record<string, unknown>).properties as
          Record<string, Record<string, unknown>> | undefined
        const action = properties?.action
        const actions = TOOL_ACTION_SETS[tool.name]
        if (!actions || actions.length === 0) {
          expect(action, tool.name + ' must not declare action').toBeUndefined()
          continue
        }
        expect(action?.enum, tool.name + ' action enum').toEqual([...actions])
      }
    } finally {
      await applied.dispose()
    }
  })

  it('preserves isConcurrencySafe and timeoutMs for all six tools', async () => {
    const applied = await applyWithFakeGateway()
    try {
      const expected: Record<string, [boolean, number]> = {
        blender_session: [true, T.txn],
        blender_op: [false, T.opt],
        blender_py: [false, T.act],
        blender_see: [true, T.watch],
        blender_run: [false, T.headless],
        blender_inspect: [true, T.cmd],
      }
      const validArgs: Record<string, Record<string, unknown>> = {
        blender_session: { action: 'list' },
        blender_op: { action: 'plan', op: 'gate' },
        blender_py: {},
        blender_see: {},
        blender_run: {},
        blender_inspect: {},
      }
      for (const tool of applied.tools) {
        // defineTool wraps the predicate with argument validation, so call it with
        // one valid argument set instead of an empty object.
        const safe =
          typeof tool.isConcurrencySafe === 'function'
            ? (tool.isConcurrencySafe as (args?: unknown) => boolean)(validArgs[tool.name])
            : tool.isConcurrencySafe
        expect(safe, tool.name + ' isConcurrencySafe').toBe(expected[tool.name][0])
        expect(tool.timeoutMs, tool.name + ' timeoutMs').toBe(expected[tool.name][1])
      }
    } finally {
      await applied.dispose()
    }
  })

  it('compiles every tool output as a success/failure union', async () => {
    const applied = await applyWithFakeGateway()
    try {
      expect(applied.tools).toHaveLength(6)
      for (const tool of applied.tools) {
        const schema = tool.output.schema as Record<string, unknown>
        expect(Array.isArray(schema.oneOf), tool.name + ' oneOf').toBe(true)
        expect((schema.oneOf as unknown[]).length, tool.name + ' branches').toBe(2)
      }
    } finally {
      await applied.dispose()
    }
  })

  it('rejects an unregistered failure code and accepts a registered one', async () => {
    const applied = await applyWithFakeGateway()
    try {
      const session = toolNamed(applied.tools, 'blender_session')
      const bad = failureEnvelope('definitely_not_a_registered_code')
      expect(validateJsonSchemaValue(session.output.schema, bad).length).toBeGreaterThan(0)
      const good = failureEnvelope('backend_unreachable')
      expect(validateJsonSchemaValue(session.output.schema, good)).toEqual([])
    } finally {
      await applied.dispose()
    }
  })

  it('accepts a PlanReceipt only on blender_op success', async () => {
    const applied = await applyWithFakeGateway()
    try {
      const op = toolNamed(applied.tools, 'blender_op')
      const session = toolNamed(applied.tools, 'blender_session')
      const value = planReceipt()
      expect(validateJsonSchemaValue(op.output.schema, value)).toEqual([])
      expect(validateJsonSchemaValue(session.output.schema, value).length).toBeGreaterThan(0)
    } finally {
      await applied.dispose()
    }
  })
})
