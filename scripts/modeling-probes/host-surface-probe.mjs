#!/usr/bin/env node
// Disposable, opt-in host experiment. Nothing here is part of the product bundle.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = path.resolve(import.meta.dirname, '../..')
const scratch = path.join(root, 'temp/modeling-probes')
const pkgName = 'dsh-modeling-surface-probe'
const [operation, target, runId] = process.argv.slice(2)
const hash = (data) => createHash('sha256').update(data).digest('hex')
const put = (name, body) =>
  fs.writeFileSync(name, typeof body === 'string' ? body : JSON.stringify(body, null, 2) + '\n', {
    flag: 'wx',
  })
const read = (name) => JSON.parse(fs.readFileSync(name, 'utf8'))
const valid = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id)

// The host only records probe events. Neither RPC nor logging accepts a user prompt or a path.
function hostPlugin() {
  const fs = require('node:fs')
  const path = require('node:path')
  const base = path.resolve(__dirname, '../skills/blender-modeling')
  const file = path.join(base, 'SKILL.md')
  const stamp = process.env.MODELING_PROBE_ID
  const record = (event) =>
    fs.appendFileSync(process.env.MODELING_PROBE_EVENTS, JSON.stringify({ stamp, event }) + '\n')
  const name = 'blender-modeling'
  const candidate = {
    name,
    description: 'Modeling probe: read this entry and its projection reference.',
    path: file,
    locator: file,
    source: 'bundled',
    provider: 'modeling-surface',
    rank: 600,
    invocation: { modelInvocable: true, userInvocable: true },
    resourceBase: { kind: 'directory', path: base.replaceAll('\\', '/') },
  }
  return {
    name: 'dsh-modeling-surface-probe',
    apply(ctx) {
      if (!stamp || !process.env.MODELING_PROBE_EVENTS) return
      record('mounted')
      ctx.inject(['skills'], (scope) => {
        scope.skills.registerProvider(() => ({
          name: 'modeling-surface',
          list: async () => {
            record('listed')
            return [candidate]
          },
          get: async () => {
            record('get')
            return {
              ...candidate,
              content: fs.readFileSync(file, 'utf8').replace(/^---[\s\S]*?\n---\r?\n/, ''),
            }
          },
        }))
        record('skills-registered')
      })
      ctx.inject(['agentPresets'], (scope) => {
        const listPresets = () =>
          Promise.resolve(scope.agentPresets.list())
            .then((list) =>
              record(
                list.some((p) => p.id === 'blender-modeling' && !p.broken)
                  ? 'preset-listed'
                  : 'preset-unavailable',
              ),
            )
            .catch(() => record('preset-unavailable'))
        ctx.on('ready', listPresets)
        setTimeout(listPresets, 2500).unref()
      })
      ctx.inject(['connection'], (scope) => {
        scope.connection.rpc.handle('/modeling-probe', async (endpoint, payload, _signal, peer) => {
          if (peer?.principal?.kind !== 'owner') return { ok: false, reason: 'forbidden' }
          if (
            endpoint !== 'read' ||
            payload?.op !== 'snapshot' ||
            Object.keys(payload).length !== 1
          )
            return { ok: false, reason: 'unsupported' }
          record('owner-read')
          return { ok: true, revision: stamp.slice(-8), title: '建模只读探针' }
        })
        record('rpc-registered')
      })
    },
  }
}

function clientPlugin(require) {
  const React = require('react')
  const el = React.createElement
  return {
    inject: ['slots', 'connection', 'sidebarRight', 'sidebarRightTabs'],
    apply(ctx) {
      function Panel() {
        const [result, update] = React.useState('正在查询')
        React.useEffect(() => {
          let live = true
          ctx.connection.rpc
            .call('/modeling-probe', 'read', { op: 'snapshot' })
            .then((v) => {
              if (live) update(v.ok ? v.title + ' · ' + v.revision : '访问被拒')
            })
            .catch(() => {
              if (live) update('查询失败')
            })
          return () => {
            live = false
          }
        }, [])
        return el('div', { 'data-modeling-probe': 'snapshot', style: { padding: 16 } }, result)
      }
      const key = 'modeling-probe'
      ctx.effect(() =>
        ctx.sidebarRightTabs.register({
          id: key,
          kind: key,
          priority: 'extension',
          title: () => 'Modeling Probe',
          guide: [
            {
              id: 'snapshot',
              order: 41,
              title: () => 'Modeling Probe',
              description: () => '读取建模测试快照',
              icon: () => el('span', null, 'M'),
            },
          ],
        }),
      )
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register({ name: 'sidebar.right.pane.tab', key }, Panel),
      )
    },
  }
}

function envFor(work) {
  const env = {}
  for (const key of [
    'PATH',
    'Path',
    'SystemRoot',
    'WINDIR',
    'ComSpec',
    'PATHEXT',
    'SystemDrive',
    'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS',
    'LANG',
    'LC_ALL',
    'OS',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const temp = path.join(work, 'tmp')
  fs.mkdirSync(temp, { recursive: true })
  for (const name of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
  ])
    env[name] = path.join(work, 'home')
  fs.mkdirSync(env.HOME, { recursive: true })
  return {
    ...env,
    TMP: temp,
    TEMP: temp,
    TMPDIR: temp,
    DSH_HOME: path.join(work, 'dsh'),
    MODELING_PROBE_ID: path.basename(work),
    MODELING_PROBE_EVENTS: path.join(work, 'events.jsonl'),
  }
}
function pack(work) {
  const src = path.join(work, 'src')
  fs.mkdirSync(path.join(src, 'lib'), { recursive: true })
  fs.cpSync(path.join(root, 'skills/blender-modeling'), path.join(src, 'skills/blender-modeling'), {
    recursive: true,
  })
  const manifest = {
    name: pkgName,
    version: '0.0.0-probe',
    private: true,
    main: 'lib/index.cjs',
    exports: {
      '.': './lib/index.cjs',
      './client': './lib/client.js',
      './package.json': './package.json',
    },
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: { inject: [], platform: 'web' } },
  }
  put(path.join(src, 'package.json'), manifest)
  put(path.join(src, 'lib/index.cjs'), `module.exports = (${hostPlugin.toString()})();\n`)
  put(
    path.join(src, 'lib/client.js'),
    `window.__ModuleLoader__.load({id:'${pkgName}',factory:${clientPlugin.toString()}});\n`,
  )
  const preset = {
    id: 'preset-modeling-probe',
    name: '@deepseek-ai/dsh-agent-preset',
    config: {
      id: 'blender-modeling',
      name: 'Modeling Probe',
      order: 50,
      plugins: ['skill', 'fs', 'registry-ptc'].map((id) => ({
        id: 'tool-' + id,
        name: '@deepseek-ai/dsh-tool-' + id,
      })),
    },
  }
  put(
    path.join(src, 'cordis.patch.yml'),
    JSON.stringify([{ insert: [{ id: pkgName, name: pkgName, config: {} }, preset] }]) + '\n',
  )
  const npm = process.env.npm_execpath || process.env.MODELING_NPM_CLI
  const result = spawnSync(
    npm ? process.execPath : 'npm',
    [
      ...(npm ? [npm] : []),
      'pack',
      '--ignore-scripts',
      '--offline',
      '--json',
      '--pack-destination',
      work,
    ],
    { cwd: src, encoding: 'utf8', windowsHide: true },
  )
  assert(result.status === 0, 'local npm pack failed; set MODELING_NPM_CLI to npm-cli.js')
  const archive = path.join(work, JSON.parse(result.stdout)[0].filename)
  const dest = path.join(work, 'node_modules', pkgName)
  fs.mkdirSync(dest, { recursive: true })
  const tar = spawnSync('tar', ['-xf', archive, '--strip-components=1', '-C', dest], {
    cwd: work,
    windowsHide: true,
  })
  assert(tar.status === 0, 'tar failed')
  const layer = read(path.join(dest, 'cordis.patch.yml'))
  put(path.join(work, 'probe.yml'), JSON.stringify(layer) + '\n')
  return hash(fs.readFileSync(archive))
}
function verify(work) {
  const summary = read(path.join(work, 'target.json'))
  assert.equal(summary.target, target)
  assert.equal(summary.runId, runId)
  assert.equal(
    summary.packageSHA256,
    hash(fs.readFileSync(path.join(work, pkgName + '-0.0.0-probe.tgz'))),
  )
  const composition = read(path.join(work, 'composition.json'))
  if (!composition.composed) throw new Error('no isolated profile composition')
  const events = fs
    .readFileSync(path.join(work, 'events.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse)
  assert(events.every((x) => x.stamp === runId))
  const seen = new Set(events.map((x) => x.event))
  const missing = [
    'mounted',
    'skills-registered',
    'preset-listed',
    'listed',
    'get',
    'rpc-registered',
    'owner-read',
  ].filter((k) => !seen.has(k))
  if (!fs.existsSync(path.join(work, 'review.json')))
    throw new Error('no independent review; missing events: ' + missing.join(','))
  const report = read(path.join(work, 'review.json'))
  for (const key of [
    'modelToolEvidence',
    'skillCallEvidence',
    'leafReadEvidence',
    'viewEvidence',
    'trustedSourceEvidence',
    'preloadEvidence',
  ]) {
    const row = report[key]
    if (!row || !valid(row.id) || !/^[a-f0-9]{64}$/.test(row.sha256)) {
      missing.push(key)
      continue
    }
    const evidence = path.join(work, row.id + '.evidence')
    if (
      !fs.lstatSync(evidence).isFile() ||
      fs.statSync(evidence).size === 0 ||
      hash(fs.readFileSync(evidence)) !== row.sha256
    )
      missing.push(key)
  }
  assert.equal(report.target, target)
  assert.equal(report.runId, runId)
  assert.equal(report.packageSHA256, summary.packageSHA256)
  assert(
    target === 'web'
      ? report.view === 'native'
      : ['native', 'controlled-local'].includes(report.view),
  )
  assert(
    ['unavailable', 'observed'].includes(report.preload) &&
      ['unavailable', 'observed'].includes(report.trustedSource),
  )
  assert(report.modelRead === true && report.leafRead === true && report.viewOpened === true)
  assert(!missing.length, 'missing ' + missing.join(','))
  console.log(
    JSON.stringify({ target, runId, status: 'ready-for-human-review', notAcceptance: true }),
  )
}
// Inspect only a named trial beneath this repository's ignored scratch area.
// The CLI control is a distinct evidence class, never a Web/Desktop UI substitute.
function frames(file) {
  const bytes = fs.readFileSync(file)
  const magic = Buffer.from([40, 181, 47, 253])
  const events = []
  let offset = bytes.indexOf(magic)
  while (offset !== -1) {
    const next = bytes.indexOf(magic, offset + magic.length)
    const frame = bytes.subarray(offset, next < 0 ? bytes.length : next)
    const value = zstdDecompressSync(frame, { maxOutputLength: 16 * 1024 * 1024 }).toString('utf8')
    for (const line of value.split('\n').filter(Boolean)) events.push(JSON.parse(line))
    offset = next
  }
  assert(events.length, 'no DSH session events')
  return events
}
function nativeReport() {
  assert(valid(target) && valid(runId), 'use --native-report <trial> <case>')
  const run = path.join(scratch, target, runId)
  for (const dir of [scratch, path.dirname(run), run, path.join(run, 'history')])
    assert(fs.lstatSync(dir).isDirectory(), 'not an isolated trial directory')
  const issued = read(path.join(run, 'issued.json'))
  const binding = fs
    .readFileSync(path.join(run, 'observed.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse)
  const startup = binding.filter(
    (e) =>
      e.picked === 'blender-modeling' &&
      e.recorded === e.picked &&
      e.composed === e.picked &&
      e.packageOrigin === true,
  )
  assert(startup.length, 'no selected native preset')
  const dir = path.join(run, 'history')
  const files = fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.jsonl.zstd'))
  assert(files.length && files.length <= 8, 'expected one isolated trial')
  const rows = files.map((f) => {
    const file = fs.realpathSync(path.join(f.parentPath, f.name))
    assert(file.startsWith(fs.realpathSync(dir) + path.sep), 'history outside probe')
    const events = frames(file),
      session = events.find((e) => e.type === 'session')
    assert(session && session.id, 'no session header')
    const marker = hash(session.id).slice(0, 12)
    const calls = events.filter((e) => e.type === 'tool/ptc-dispatch').map((e) => e.data)
    const completed = calls.filter((c) => c.isError === false)
    const has = (tool, query) => completed.some((c) => c.name === tool && query(c))
    const entry = has('skill', (c) => JSON.stringify(c.content).includes('眼前要解决什么'))
    const leaf = has(
      'read',
      (c) =>
        JSON.stringify(c.arguments).includes('projection-and-scale.md') &&
        JSON.stringify(c.content).includes('一把尺能量到哪里'),
    )
    const listed = has('blender_session', (c) => c.arguments?.action === 'list')
    const actors = binding.filter(
      (e) => e.event === 'exec' && e.session === marker && e.tool === 'blender_session',
    )
    return {
      marker,
      child: Boolean(session.parentSession),
      parent:
        typeof session.parentSession === 'string' ? hash(session.parentSession).slice(0, 12) : null,
      entry,
      leaf,
      listed,
      spawn: has('subagent', () => true),
      actorBound: actors.some((e) => e.agent === marker),
      hasParentAgent: actors.some((e) => Boolean(e.parent)),
      modelRecorded: events.some((e) => JSON.stringify(e).includes(issued.route.model)),
    }
  })
  const parent = rows.find((r) => r.spawn && !r.child),
    sub = rows.find((r) => r.child)
  console.log(
    JSON.stringify({
      kind: 'headless-control',
      sessions: rows.length,
      selected: startup.length,
      packageRead: rows.some((r) => r.entry && r.leaf),
      bothListed: !!(parent?.listed && sub?.listed),
      childLinked: !!parent && sub?.parent === parent.marker,
      distinctSessions: !!parent && !!sub && parent.marker !== sub.marker,
      actorBinding: rows.every((r) => r.actorBound),
      parentAgentObserved: rows.some((r) => r.hasParentAgent),
      modelRecorded: rows.every((r) => r.modelRecorded),
      uiVerified: false,
      grantVerified: false,
    }),
  )
}
function main() {
  if (operation === '--native-report') return nativeReport()
  assert(
    ['web', 'desktop'].includes(target) && valid(runId),
    'use --start|--verify web|desktop <new-run-id>',
  )
  const work = path.join(scratch, runId)
  if (operation === '--verify') return verify(work)
  assert.equal(operation, '--start')
  fs.mkdirSync(scratch, { recursive: true })
  fs.mkdirSync(work)
  const packageSHA256 = pack(work)
  const env = envFor(work)
  const program = process.env.MODELING_DSH_BIN || 'dsh'
  const args = []
  if (process.env.MODELING_DSH_ENTRY) {
    env.ELECTRON_RUN_AS_NODE = '1'
    args.push('--expose-internals', process.env.MODELING_DSH_ENTRY)
  }
  const result = spawnSync(program, [...args, '--version'], {
    env,
    cwd: work,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  })
  const version = result.stdout?.trim()
  assert(
    result.status === 0 && /^\d+\.\d+\.\d+[a-z0-9.-]*$/i.test(version),
    'unavailable dsh launcher',
  )
  const metadata = { target, runId, packageSHA256, version }
  put(path.join(work, 'target.json'), metadata)
  console.log(JSON.stringify(metadata))
  const profile = [...args, '--profile', target, '--patch', path.join(work, 'probe.yml')]
  const cfg = spawnSync(program, [...profile, '--dump-config'], {
    env,
    cwd: work,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  })
  const exclusive = cfg.stderr?.includes('managed exclusively by the Electron application')
  const composed =
    cfg.status === 0 && cfg.stdout.includes(pkgName) && cfg.stdout.includes('preset-modeling-probe')
  const resultInfo = { composed, exclusive, cliExit: cfg.status }
  put(path.join(work, 'composition.json'), resultInfo)
  console.log(JSON.stringify(resultInfo))
  if (!composed || target !== 'web') {
    process.exitCode = 3
    return
  }
  const child = spawn(program, [...profile, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    env,
    cwd: work,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const consume = (chunk) => {
    const line = stripVTControlCharacters(chunk.toString())
    const addr = line.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+/)?.[0]
    if (addr) console.log('Web ' + addr)
    if (/error|cannot|failed|unknown/i.test(line))
      console.error(
        'Startup diagnostic in the isolated profile; inspect locally and redact before sharing.',
      )
  }
  child.stdout.on('data', consume)
  child.stderr.on('data', consume)
  const timer = setTimeout(() => child.kill(), 600000)
  child.once('error', () => {
    clearTimeout(timer)
    process.exitCode = 3
    console.error('isolated Web launch failed')
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill())
  child.once('exit', (code) => {
    clearTimeout(timer)
    process.exitCode = code ?? 3
  })
}
try {
  main()
} catch (error) {
  console.error('probe blocked:', error.code || error.message)
  process.exitCode = 3
}
