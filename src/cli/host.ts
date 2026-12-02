import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { HostContext } from '../host/context.js'
import { registerTools } from '../tools/index.js'

export function attachmentService(
  directory = process.env.DSH_BLENDER_CLI_OUT || path.join(os.tmpdir(), 'dsh-blender-cli'),
) {
  return {
    imageLimits: { mediaTypes: ['image/png'] },
    async saveImage({
      data,
      mediaType,
      name,
    }: {
      data: Uint8Array
      mediaType: string
      name: string
    }) {
      const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      const width = bytes.readUInt32BE(16),
        height = bytes.readUInt32BE(20)
      const attachmentId = path.resolve(directory, randomUUID() + '-' + path.basename(name))
      await mkdir(path.dirname(attachmentId), { recursive: true })
      await writeFile(attachmentId, bytes, { flag: 'wx' })
      return { attachmentId, name, mediaType, bytes: data.length, width, height }
    },
  }
}

export function cliTools(port: number, directory?: string) {
  const tools = new Map<string, ToolDefinition>()
  const attachments = attachmentService(directory)
  const ctx = {
    effect: (fn: () => unknown) => fn(),
    tools: { register: (def: ToolDefinition) => tools.set(def.name, def), guard: () => undefined },
    get: (name: string) => (name === 'attachments' ? attachments : undefined),
  }
  registerTools(ctx as unknown as HostContext, port)
  return tools
}

export function cliExec(): ToolRunContext {
  return toolExec(
    'cli:' + (process.env.DSH_BLENDER_CLI_AGENT || 'user'),
    process.env.DSH_BLENDER_CLI_SESSION || 'cli-' + String(process.ppid),
  )
}

export function toolExec(id: string, sessionId: string, signal?: AbortSignal): ToolRunContext {
  return {
    agent: { id, role: 'main', session: { id: sessionId } },
    signal,
  } as unknown as ToolRunContext
}
