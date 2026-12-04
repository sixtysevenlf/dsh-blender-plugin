#!/usr/bin/env node
/**
 * stdio MCP 冒烟：拉起插件包里的 mcp/server.mjs，走 initialize → tools/list，
 * 可选再调一个工具（默认不调，避免动用户的 Blender）。
 *
 *   node scripts/mcp-smoke.mjs [--dir <插件包目录>] [--call <工具名>] [--args '<JSON>'] [--timeout <ms>]
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const dir = path.resolve(arg('dir', path.join(REPO, 'dist', 'mcode-blender-plugin')))
const callName = arg('call', '')
const callArgs = arg('args', '{}')
const callTimeout = Number(arg('timeout', '180000'))

const server = path.join(dir, 'mcp', 'server.mjs')
const child = spawn(process.execPath, [server], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })

let buf = ''
const pending = new Map()
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message + ' (code ' + msg.error.code + ')'))
      else p.resolve(msg.result)
    }
  }
})
child.stderr.setEncoding('utf8')
child.stderr.on('data', (c) => process.stderr.write('[server] ' + c))
child.on('exit', (code) => {
  if (pending.size > 0) for (const p of pending.values()) p.reject(new Error('server exited: ' + String(code)))
})

let nextId = 1
function request(method, params, timeoutMs) {
  const id = nextId++
  const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  const timer = setTimeout(() => {
    if (pending.has(id)) {
      pending.delete(id)
      reject(new Error('timeout: ' + method))
    }
  }, timeoutMs)
  return promise.finally(() => clearTimeout(timer))
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
}

let failed = false
try {
  const init = await request(
    'initialize',
    { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mcp-smoke', version: '0.1.0' } },
    60000,
  )
  notify('notifications/initialized', {})
  console.log('serverInfo: ' + JSON.stringify(init.serverInfo) + ' · protocol ' + String(init.protocolVersion))

  const list = await request('tools/list', {}, 60000)
  const names = list.tools.map((t) => t.name)
  console.log('tools: ' + String(names.length))
  for (const n of names) console.log('  - ' + n)
  const sample = list.tools.find((t) => t.name === 'blender_rt_plan') || list.tools[0]
  if (sample) console.log('sample inputSchema (' + sample.name + '): ' + JSON.stringify(sample.inputSchema, null, 2).slice(0, 900))

  if (callName) {
    const res = await request('tools/call', { name: callName, arguments: JSON.parse(callArgs) }, callTimeout)
    const text = (res.content || [])
      .map((c) => (c.type === 'text' ? c.text : '[' + c.type + ' ' + String(c.mimeType || '') + ' ' + String((c.data || '').length) + ' b64 chars]'))
      .join('\n')
    console.log('call ' + callName + ' isError=' + String(res.isError === true))
    console.log(text.slice(0, 4000))
  }
} catch (e) {
  failed = true
  console.error('✗ ' + (e && e.message ? e.message : String(e)))
} finally {
  child.stdin.end()
}

await new Promise((r) => setTimeout(r, 300))
process.exit(failed ? 1 : 0)
