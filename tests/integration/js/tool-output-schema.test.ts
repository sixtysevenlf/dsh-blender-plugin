import { describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import * as plugin from '../../../src/index'
import { TOOL_NAMES, type ToolName } from '../../../src/tools/action-sets.js'
import { createFakeContext } from '../../helpers/fake-context'
import { startFakeBackend } from '../../helpers/fake-backend.mjs'

interface RegisteredTool {
  name: ToolName
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown[] }
}

async function applyWithFakeGateway(): Promise<{
  tools: RegisteredTool[]
  close(): Promise<void>
}> {
  const gateway = await startFakeBackend()
  const fake = createFakeContext()
  plugin.apply(fake.ctx, { autoStart: false, tui: false, port: gateway.port })
  const tools = fake.tools.filter((tool) => (TOOL_NAMES as readonly string[]).includes(tool.name))
  return {
    tools: tools as unknown as RegisteredTool[],
    async close() {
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

describe('tool output schemas at the registry boundary', () => {
  it('rejects a wrong success shape and does not let render re-validate', async () => {
    const applied = await applyWithFakeGateway()
    try {
      const session = toolNamed(applied.tools, 'blender_session')
      const wrong = { ok: true, region: {}, plugin: { version: 'x' } }
      expect(validateJsonSchemaValue(session.output.schema, wrong).length).toBeGreaterThan(0)
      // present/render is a pure projection: the registry validates first, so a
      // schema-invalid value must not make render throw a second error.
      expect(() => session.output.render({}, wrong)).not.toThrow()
    } finally {
      await applied.close()
    }
  })

  it('accepts the flat failure envelope and rejects a nested error object', async () => {
    const applied = await applyWithFakeGateway()
    try {
      const session = toolNamed(applied.tools, 'blender_session')
      const flat = {
        text: 'failed',
        envelope: {
          ok: false,
          code: 'backend_unreachable',
          error: 'backend_unreachable',
          hint: 'start the Gateway',
          stage: 'transport',
          http: 503,
          retryable: true,
          message: 'failed',
          next_action: 'retry',
        },
      }
      expect(validateJsonSchemaValue(session.output.schema, flat)).toEqual([])

      const nested = {
        text: 'failed',
        envelope: { ok: false, error: { message: 'nested' } },
      }
      expect(validateJsonSchemaValue(session.output.schema, nested).length).toBeGreaterThan(0)
    } finally {
      await applied.close()
    }
  })

  it('accepts blender_op text-only success for help/loop/opt/preset and the plan receipt', async () => {
    const applied = await applyWithFakeGateway()
    try {
      const op = toolNamed(applied.tools, 'blender_op')
      // help/loop/opt/preset return only {text} (images optional); they must not
      // be forced to carry a PlanReceipt envelope.
      for (const action of ['help', 'loop', 'opt', 'preset'] as const) {
        expect(
          validateJsonSchemaValue(op.output.schema, { text: action + ' output' }),
          action + ' text-only success',
        ).toEqual([])
      }
      const ref = {
        attachmentId: 'att-1',
        mediaType: 'image/png',
        bytes: 68,
        width: 1,
        height: 1,
      }
      expect(
        validateJsonSchemaValue(op.output.schema, {
          text: 'loop output',
          image: ref,
          images: [ref],
        }),
      ).toEqual([])
      // plan returns a receipt-bearing success; the receipt has no `ok` field.
      const receipt = {
        text: 'planned',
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
      expect(validateJsonSchemaValue(op.output.schema, receipt)).toEqual([])
      // Both success shapes stay closed and text stays mandatory.
      expect(validateJsonSchemaValue(op.output.schema, { text: 'x', extra: true })).not.toEqual([])
      expect(validateJsonSchemaValue(op.output.schema, { envelope: receipt.envelope })).not.toEqual(
        [],
      )
    } finally {
      await applied.close()
    }
  })

  it('keeps text mandatory in both branches', async () => {
    const applied = await applyWithFakeGateway()
    try {
      for (const tool of applied.tools) {
        const withoutText = {
          envelope: {
            ok: false,
            code: 'backend_unreachable',
            error: 'backend_unreachable',
            hint: 'hint',
            stage: 'transport',
            http: 503,
            retryable: true,
            message: 'failed',
            next_action: 'retry',
          },
        }
        expect(
          validateJsonSchemaValue(tool.output.schema, withoutText).length,
          tool.name + ' must require text',
        ).toBeGreaterThan(0)
      }
    } finally {
      await applied.close()
    }
  })
})
