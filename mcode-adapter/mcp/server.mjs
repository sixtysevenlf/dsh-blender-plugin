#!/usr/bin/env node
/**
 * mcode-blender-plugin —— dsh-blender-plugin v3.0.6 的 MiniMax Code 适配层（stdio MCP）。
 *
 * 做法：不重写上游工具。上游宿主侧只有两处碰 DSH 包
 * （lib/contracts/tool.js 的 defineTool、lib/host/context.js 的类型），
 * 工具层全部通过 ctx.effect() + ctx.tools.register() 注册，执行时用 HTTP 打本机后端
 * （lib/runtime/server.js，默认 127.0.0.1:9877）。因此这里：
 *
 *   1. 用 node:module 的 resolve hook 把 @deepseek-ai/dsh-tools / schemastery 映射到本地 shim；
 *   2. 用一个最小 ctx（effect / tools.register / get('attachments')）接管注册；
 *   3. 把注册到的 15 个工具原样暴露成 MCP 工具，参数表转成 JSON Schema；
 *   4. 用工具自带的 output.render() 把回执转成 MCP content，图片走假 attachments 服务捕获的 PNG。
 *
 * 上游后端进程由 registerLifecycle() 自动拉起并看护（与 DSH 宿主下行为一致）；
 * 后端是 detached 子进程，本进程退出后仍然存活，下次启动按端口探活直接复用。
 *
 * stdout 只承载 JSON-RPC；所有日志走 stderr。
 */
import { register } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = path.resolve(HERE, '..')
const PAYLOAD = process.env.MCODE_BLENDER_PAYLOAD
  ? path.resolve(process.env.MCODE_BLENDER_PAYLOAD)
  : path.join(PKG_ROOT, 'vendor', 'dsh-blender-plugin')

const SERVER_NAME = 'mcode-blender-plugin'
const SERVER_VERSION = '0.1.0'
const UPSTREAM_VERSION = '3.0.6'
const MIN_NODE = [24, 9, 0]
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

// stdout 留给 JSON-RPC：上游或依赖里任何 console.log 都改道 stderr，否则会打断协议流。
console.log = (...args) => {
  try {
    console.error('[mcode-blender] (console.log 已改道 stderr)', ...args)
  } catch {
    /* 忽略 */
  }
}
const log = (...args) => {
  try {
    console.error('[mcode-blender]', ...args)
  } catch {
    /* 忽略 */
  }
}

function nodeTooOld() {
  const [major, minor, patch] = String(process.versions.node)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0)
  if (major !== MIN_NODE[0]) return major < MIN_NODE[0]
  if (minor !== MIN_NODE[1]) return minor < MIN_NODE[1]
  return patch < MIN_NODE[2]
}

/* ── 上游运行时状态 ─────────────────────────────────────────────── */

let tools = []
let attachments = null
let effects = new Map()
let backendPort = null
let upstreamVersion = UPSTREAM_VERSION

function degraded(reason) {
  log('DEGRADED: ' + reason)
  tools = [
    {
      name: 'blender_setup_error',
      description: '诊断：mcode-blender-plugin 未能加载上游运行时。调用它只回报原因与修法。',
      parameters: {
        reason: { type: 'string', description: '任意值；仅用于触发诊断输出' },
      },
      output: { render: (_args, value) => [{ type: 'text', text: String(value) }] },
      timeoutMs: 10000,
      async execute() {
        return reason
      },
    },
  ]
}

/* ── 假宿主 ctx ─────────────────────────────────────────────────── */

function pngSize(buf) {
  // PNG 签名 8 字节；IHDR 的宽/高是偏移 16 / 20 的 4 字节大端
  if (!buf || buf.length < 24) return { width: 0, height: 0 }
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    return { width: 0, height: 0 }
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

function makeAttachments() {
  const store = new Map()
  let seq = 0
  const service = {
    imageLimits: { mediaTypes: ['image/png', 'image/jpeg', 'image/webp'] },
    async saveImage(input) {
      const data = Buffer.isBuffer(input.data) ? input.data : Buffer.from(input.data)
      const mediaType = String(input.mediaType || 'image/png')
      const name = String(input.name || 'frame.png')
      const id = 'mcode-' + String(process.pid) + '-' + String(++seq)
      const { width, height } = pngSize(data)
      store.set(id, { data, mediaType, name, width, height })
      while (store.size > 16) store.delete(store.keys().next().value)
      return { attachmentId: id, mediaType, bytes: data.length, width, height, name }
    },
  }
  return { service, store }
}

function makeCtx() {
  const list = []
  const eff = new Map()
  const att = makeAttachments()
  const ctx = {
    effect(fn, key) {
      const disposer = fn()
      if (typeof key === 'string') eff.set(key, disposer)
      return disposer
    },
    tools: {
      register(tool) {
        list.push(tool)
        return () => {
          const i = list.indexOf(tool)
          if (i >= 0) list.splice(i, 1)
        }
      },
    },
    get(name) {
      return name === 'attachments' ? att.service : undefined
    },
    logger: { info() {}, warn() {}, error() {} },
    __tools: list,
    __effects: eff,
    __attachments: att,
  }
  return ctx
}

/* ── 启动 ───────────────────────────────────────────────────────── */

let readyResolve
const ready = new Promise((resolve) => {
  readyResolve = resolve
})

async function boot() {
  if (nodeTooOld()) {
    degraded(
      'Node.js ' +
        process.versions.node +
        ' 太旧：上游 dsh-blender-plugin v' +
        UPSTREAM_VERSION +
        ' 要求 >= ' +
        MIN_NODE.join('.') +
        '。请升级 Node 后重启 MiniMax Code。',
    )
    return
  }
  const libDir = path.join(PAYLOAD, 'lib')
  if (
    !existsSync(path.join(libDir, 'tools', 'index.js')) ||
    !existsSync(path.join(libDir, 'runtime', 'server.js'))
  ) {
    degraded(
      '未找到上游运行时：' +
        PAYLOAD +
        '\n先运行 node scripts/build-package.mjs 生成插件包，或用 MCODE_BLENDER_PAYLOAD 指向已解压的 dsh-blender-plugin@' +
        UPSTREAM_VERSION +
        '。',
    )
    return
  }

  // 上游在模块载入期读环境变量（constants.js 的 HOLDER 等），必须在 import 之前设置。
  if (!process.env.DSH_BLENDER_HOLDER) process.env.DSH_BLENDER_HOLDER = 'mcode-' + String(process.pid)
  const cfg = path.join(PAYLOAD, 'dsh-blender.config.json')
  if (!process.env.DSH_BLENDER_CONFIG && existsSync(cfg)) process.env.DSH_BLENDER_CONFIG = cfg

  // 把 DSH 专用包名映射到本地 shim（必须在 import 上游之前注册）
  register('./resolve-hook.mjs', import.meta.url)

  const imp = (rel) => import(pathToFileURL(path.join(libDir, rel)).href)
  const [toolsMod, lifecycleMod, backendMod, constsMod] = await Promise.all([
    imp('tools/index.js'),
    imp('plugin-lifecycle.js'),
    imp('host/backend/index.js'),
    imp('constants.js'),
  ])

  backendPort = backendMod.resolveHttpPort()
  const ctx = makeCtx()
  toolsMod.registerTools(ctx, backendPort)
  lifecycleMod.registerLifecycle(ctx, backendPort, true)
  tools = ctx.__tools
  attachments = ctx.__attachments
  effects = ctx.__effects
  upstreamVersion = String(constsMod.PLUGIN_VERSION || UPSTREAM_VERSION)
  log(
    'ready · upstream v' +
      upstreamVersion +
      ' · backend 127.0.0.1:' +
      String(backendPort) +
      ' · ' +
      String(tools.length) +
      ' tools · payload ' +
      PAYLOAD,
  )
  log('tools: ' + tools.map((t) => t.name).join(', '))
}

/* ── MCP 映射 ───────────────────────────────────────────────────── */

const TYPE_MAP = {
  string: 'string',
  text: 'string',
  integer: 'integer',
  number: 'number',
  boolean: 'boolean',
  json: 'object',
}

function toInputSchema(parameters) {
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(parameters || {})) {
    if (!spec || typeof spec !== 'object') continue
    const type = TYPE_MAP[spec.type] || 'string'
    const prop = { type }
    let description = typeof spec.description === 'string' ? spec.description : ''
    if (type === 'object') {
      prop.additionalProperties = true
      description = description
        ? description + '（JSON 对象；上游同时接受 JSON 字符串）'
        : 'JSON 对象（上游同时接受 JSON 字符串）'
    }
    if (description) prop.description = description
    if (Array.isArray(spec.enum)) prop.enum = spec.enum
    if (spec.items && typeof spec.items === 'object') prop.items = spec.items
    if (spec.default !== undefined) prop.default = spec.default
    properties[key] = prop
    if (spec.required === true) required.push(key)
  }
  const schema = { type: 'object', properties }
  if (required.length > 0) schema.required = required
  return schema
}

function safeJson(value) {
  try {
    const s = JSON.stringify(value, null, 2)
    return s === undefined ? String(value) : s
  } catch {
    return String(value)
  }
}

function toContent(tool, args, value) {
  let blocks = null
  const render = tool && tool.output && tool.output.render
  if (typeof render === 'function') {
    try {
      blocks = render(args, value)
    } catch (e) {
      log('output.render 失败：' + (e && e.message ? e.message : String(e)))
    }
  }
  if (!Array.isArray(blocks)) {
    blocks = [{ type: 'text', text: typeof value === 'string' ? value : safeJson(value) }]
  }
  const content = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text') {
      content.push({ type: 'text', text: String(block.text === undefined ? '' : block.text) })
      continue
    }
    if (block.type === 'image') {
      const ref = block.attachment
      const id = ref && typeof ref === 'object' ? ref.attachmentId : ref
      const rec = typeof id === 'string' && attachments ? attachments.store.get(id) : null
      if (rec) {
        content.push({ type: 'image', data: rec.data.toString('base64'), mimeType: rec.mediaType })
      } else {
        content.push({ type: 'text', text: '[图片未随回执返回：' + String(id === undefined ? 'unknown' : id) + ']' })
      }
    }
  }
  if (content.length === 0) content.push({ type: 'text', text: safeJson(value) })
  return content
}

function isFailure(value) {
  return !!(
    value &&
    typeof value === 'object' &&
    value.envelope &&
    typeof value.envelope === 'object' &&
    value.envelope.ok === false
  )
}

const inflight = new Map()

async function callTool(id, name, args) {
  const tool = tools.find((t) => t.name === name)
  if (!tool) {
    return { content: [{ type: 'text', text: '未知工具：' + String(name) }], isError: true }
  }
  const ac = new AbortController()
  const timeoutMs = Number(tool.timeoutMs) > 0 ? Number(tool.timeoutMs) : 600000
  const timer = setTimeout(() => ac.abort(new Error('工具超时 ' + String(timeoutMs) + 'ms')), timeoutMs)
  if (id !== undefined && id !== null) inflight.set(id, ac)
  try {
    const value = await tool.execute(args && typeof args === 'object' ? args : {}, { signal: ac.signal })
    return { content: toContent(tool, args, value), isError: isFailure(value) }
  } catch (e) {
    const message = e && e.message ? e.message : String(e)
    return { content: [{ type: 'text', text: '工具执行异常：' + message }], isError: true }
  } finally {
    clearTimeout(timer)
    if (id !== undefined && id !== null) inflight.delete(id)
  }
}

/* ── JSON-RPC over stdio ────────────────────────────────────────── */

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}
function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handle(msg) {
  const id = msg.id
  const method = msg.method
  const params = msg.params
  if (typeof method !== 'string') {
    if (id !== undefined) replyError(id, -32600, 'invalid request')
    return
  }
  if (method.startsWith('notifications/')) {
    if (method === 'notifications/cancelled') {
      const ac = params && params.requestId !== undefined ? inflight.get(params.requestId) : null
      if (ac) ac.abort(new Error('client cancelled'))
    }
    return
  }
  await ready
  switch (method) {
    case 'initialize': {
      const want = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      reply(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(want) ? want : '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions:
          'dsh-blender-plugin v' +
          upstreamVersion +
          ' 适配层：' +
          String(tools.length) +
          ' 个 Blender 工具。不确定用哪个 op 时先查 blender_rt_plan(op="catalog")。',
      })
      return
    }
    case 'ping':
      reply(id, {})
      return
    case 'tools/list':
      reply(id, {
        tools: tools.map((t) => ({
          name: t.name,
          description: String(t.description || ''),
          inputSchema: toInputSchema(t.parameters),
        })),
      })
      return
    case 'tools/call': {
      const name = params && typeof params.name === 'string' ? params.name : ''
      const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      reply(id, await callTool(id, name, args))
      return
    }
    default:
      if (id !== undefined) replyError(id, -32601, 'method not found: ' + method)
  }
}

let buffer = ''
function drain() {
  let nl
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      replyError(null, -32700, 'parse error')
      continue
    }
    void handle(msg).catch((e) => {
      log('handler error: ' + (e && e.stack ? e.stack : String(e)))
      if (msg && msg.id !== undefined) replyError(msg.id, -32603, 'internal error')
    })
  }
}

let shuttingDown = false
function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  for (const [key, disposer] of effects) {
    try {
      if (typeof disposer === 'function') disposer()
    } catch (e) {
      log('dispose 失败：' + key + ' · ' + (e && e.message ? e.message : String(e)))
    }
  }
  log('shutdown（后端进程按上游语义保留运行）')
  process.exit(code)
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  drain()
})
process.stdin.on('end', () => {
  const rest = buffer.trim()
  buffer = ''
  if (rest) {
    try {
      void handle(JSON.parse(rest))
    } catch {
      /* 残帧不是合法 JSON：忽略 */
    }
  }
  shutdown(0)
})
process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
process.on('uncaughtException', (e) => log('uncaughtException: ' + (e && e.stack ? e.stack : String(e))))
process.on('unhandledRejection', (e) => log('unhandledRejection: ' + (e && e.stack ? e.stack : String(e))))

boot()
  .catch((e) => degraded('启动失败：' + (e && e.stack ? e.stack : String(e))))
  .finally(() => readyResolve())
