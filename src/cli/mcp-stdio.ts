import { createInterface } from 'node:readline'
import { setPaused } from '../host/backend/index.js'
import { residentGateway } from './gateway.js'
import { cliTools } from './host.js'
import { createSession } from './mcp-session.js'

function imageMode(flags: string[]) {
  if (!flags.length) return 'inline'
  const value =
    flags.length === 2 && flags[0] === '--images'
      ? flags[1]
      : flags.length === 1 && flags[0].startsWith('--images=')
        ? flags[0].slice(9)
        : undefined
  if (value !== 'inline' && value !== 'path')
    throw new Error('Usage: dsh-blender mcp [--out-dir dir] [--no-start] [--images inline|path]')
  return value
}

export async function serveMcp(
  port: number,
  outDir: string | undefined,
  noStart: boolean,
  flags: string[],
) {
  const images = imageMode(flags)
  setPaused(true)
  const gateway = residentGateway(port, !noStart)
  if (!noStart) void gateway.check().catch((error) => console.error(error.message))
  const session = createSession({
    tools: cliTools(port, outDir),
    images,
    ready: gateway.check,
    invalidate: gateway.invalidate,
  })
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
  let closed = false
  function stop() {
    closed = true
    session.close()
    lines.close()
    process.stdin.pause()
  }
  try {
    process.stdout.on('error', stop)
    lines.on('error', stop)
    await new Promise<void>((resolve) => {
      lines.once('close', resolve)
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
      lines.on('line', (line) => {
        void session.handle(line).then((reply) => {
          if (!closed && reply) process.stdout.write(JSON.stringify(reply) + '\n')
        })
      })
    })
    stop()
    // Flush already-issued replies while the client still has its read end open.
    if (!process.stdout.destroyed)
      await new Promise<void>((resolve) => process.stdout.write('', () => resolve()))
  } finally {
    stop()
    process.stdout.off('error', stop)
    lines.off('error', stop)
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}
