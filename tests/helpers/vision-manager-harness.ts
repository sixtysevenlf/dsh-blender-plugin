// Minimal fake worker harness shared by the vision admission/writer tests.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PROTOCOL_VERSION } from '../../runtime/vision/protocol.js'
import { createRuntimeConfigStore } from '../../runtime/vision/runtime-config.js'
import { createVisionManager } from '../../runtime/vision/manager.js'
import type {
  VisionChildProcess,
  VisionLaunch,
  VisionManager,
  VisionSpawn,
} from '../../runtime/vision/manager.js'

type Handler = (frame: Record<string, unknown>, child: FakeChild) => void

export class FakeChild extends EventEmitter implements VisionChildProcess {
  pid: number
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  frames: Record<string, unknown>[] = []
  killed = false
  exited = false
  writeResult = true
  constructor(pid: number, onFrame: Handler) {
    super()
    this.pid = pid
    this.stdin.on('data', (buf: Buffer) => {
      for (const line of buf.toString('utf8').split('\n')) {
        if (!line.trim()) continue
        const frame = JSON.parse(line) as Record<string, unknown>
        this.frames.push(frame)
        onFrame(frame, this)
      }
    })
  }
  reply(frame: unknown): void {
    this.stdout.write(JSON.stringify(frame) + '\n')
  }
  exit(code: number | null = 0): void {
    if (this.exited) return
    this.exited = true
    this.emit('exit', code, null)
  }
  kill(): boolean {
    this.killed = true
    this.exit(null)
    return true
  }
}

export interface VisionHarness {
  home: string
  manager: VisionManager
  behavior: {
    ops: Record<string, Handler>
    onHello?: (f: Record<string, unknown>, c: FakeChild) => boolean
  }
  child(): FakeChild
}

export function makeVisionHarness(): VisionHarness {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vision-harness-'))
  const behavior: VisionHarness['behavior'] = { ops: {} }
  const children: FakeChild[] = []
  const spawn: VisionSpawn = (command, _args) => {
    if (command === 'taskkill.exe') return new FakeChild(0, () => {})
    const child = new FakeChild(1000 + children.length, (frame, c) => {
      if (frame.op === 'hello') {
        if (behavior.onHello?.(frame, c)) return
        c.reply({ id: frame.id, ok: true, result: { protocolVersion: PROTOCOL_VERSION } })
        return
      }
      if (frame.op === 'shutdown') {
        c.exit(0)
        return
      }
      behavior.ops[String(frame.op)]?.(frame, c)
    })
    const write = child.stdin.write.bind(child.stdin)
    child.stdin.write = ((chunk: unknown): boolean => {
      write(chunk)
      return child.writeResult
    }) as never
    children.push(child)
    return child
  }
  const launch = (): VisionLaunch => ({
    command: 'python',
    args: ['-u', 'main.py'],
    cwd: home,
    env: {},
    python: 'python',
    pythonSource: 'managed',
  })
  const manager = createVisionManager({
    homeDir: home,
    store: createRuntimeConfigStore({ homeDir: home, env: {} }),
    spawn,
    launch,
    idleReapMs: 10_000,
    shutdownGraceMs: 1_000,
    forceKillWaitMs: 200,
  })
  return {
    home,
    manager,
    behavior,
    child(): FakeChild {
      const last = children[children.length - 1]
      if (!last) throw new Error('no worker child')
      return last
    },
  }
}
