import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { validateToolArgs } from './arguments.js'
import { toolExec } from './host.js'
import { failureOutput, renderOutput, toolExitCode, toolOutput } from './output.js'
import { parallelSafe, scheduler } from './mcp-scheduler.js'

export interface SessionOptions {
  tools: Map<string, ToolDefinition>
  ready(): Promise<unknown>
  invalidate?(): void
  images: 'inline' | 'path'
}
export type RequestId = string | number

async function content(output: ReturnType<typeof toolOutput>, mode: SessionOptions['images']) {
  const images =
    mode === 'inline'
      ? await Promise.all(
          output.images.map(async (file) => ({
            type: 'image',
            data: await readFile(file, 'base64'),
            mimeType: 'image/png',
          })),
        )
      : []
  return {
    isError: !output.ok,
    content: [{ type: 'text', text: renderOutput(output, false) }, ...images],
    structuredContent: output,
  }
}

async function execute(
  options: SessionOptions,
  def: ToolDefinition,
  args: unknown,
  agent: string,
  session: string,
  signal: AbortSignal,
) {
  const deadline = new AbortController()
  const timed = AbortSignal.any([signal, deadline.signal])
  const timer = def.timeoutMs
    ? setTimeout(
        () => deadline.abort(new Error('TOOL_TIMEOUT after ' + def.timeoutMs + 'ms')),
        def.timeoutMs,
      )
    : undefined
  try {
    await options.ready()
    timed.throwIfAborted()
    const result = await def.execute(args, toolExec(agent, session, timed))
    timed.throwIfAborted()
    const output = toolOutput(def.name, result)
    if (toolExitCode(output) === 3) options.invalidate?.()
    return await content(output, options.images)
  } catch (error) {
    const output = failureOutput(
      def.name,
      deadline.signal.aborted ? deadline.signal.reason : error,
      1,
    )
    if (deadline.signal.aborted) output.error.code = 'TOOL_TIMEOUT'
    return content(output, 'path')
  } finally {
    clearTimeout(timer)
  }
}

export function callManager(options: SessionOptions) {
  const pending = new Map<RequestId, AbortController>()
  const schedule = scheduler()
  const session = process.env.DSH_BLENDER_CLI_SESSION || 'mcp-' + randomUUID()
  async function call(id: RequestId, def: ToolDefinition, args: unknown, client: string) {
    try {
      validateToolArgs(def, args)
    } catch (error) {
      return content(failureOutput(def.name, error, 2), 'path')
    }
    const ctrl = new AbortController()
    pending.set(id, ctrl)
    const agent = 'mcp:' + (process.env.DSH_BLENDER_CLI_AGENT || client || 'client')
    try {
      const result = await schedule(parallelSafe(def, args), ctrl.signal, () =>
        execute(options, def, args, agent, session, ctrl.signal),
      )
      return ctrl.signal.aborted ? undefined : result
    } finally {
      pending.delete(id)
    }
  }
  return {
    call,
    has: (id: RequestId) => pending.has(id),
    cancel: (id: RequestId) => pending.get(id)?.abort(),
    close() {
      for (const ctrl of pending.values()) ctrl.abort()
    },
  }
}
