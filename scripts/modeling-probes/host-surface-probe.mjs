#!/usr/bin/env node
// Disposable, opt-in host experiment. Nothing here is part of the product bundle.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { nativeReport } from './multi-agent-probe.mjs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:net'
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
function probeHandler(stamp, record) {
  const denied = (code) => ({ ok: false, error: { code, message: code, details: {} } })
  return async (endpoint, payload, _signal, peer) => {
    if (peer?.principal?.kind !== 'owner') return denied('forbidden')
    if (endpoint !== 'read' || payload?.op !== 'snapshot' || Object.keys(payload).length !== 1)
      return denied('unsupported')
    record('owner-read')
    return { ok: true, value: { revision: stamp.slice(-8), title: '建模只读探针' } }
  }
}

function hostPlugin(makeHandler) {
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
      // Native RPC registers a route on the active WebServer. Both services must exist.
      ctx.inject(['connection', 'webServer'], (scope) => {
        scope.connection.rpc.handle('/modeling-probe', makeHandler(stamp, record))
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
              if (!live) return
              if (v?.ok !== true) return update('访问被拒')
              const { title, revision } = v.value ?? {}
              if (title !== '建模只读探针' || !/^[a-z0-9-]{1,8}$/.test(revision ?? ''))
                return update('快照格式异常')
              update(`${title} · ${revision}`)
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
  const keep =
    'PATH Path SystemRoot WINDIR ComSpec PATHEXT SystemDrive PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS LANG LC_ALL OS'
  for (const key of keep.split(' ')) if (process.env[key]) env[key] = process.env[key]
  const temp = path.join(work, 'tmp')
  fs.mkdirSync(temp, { recursive: true })
  for (const name of 'HOME USERPROFILE APPDATA LOCALAPPDATA XDG_CONFIG_HOME XDG_DATA_HOME'.split(
    ' ',
  ))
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
function launcher(work) {
  const env = envFor(work)
  const program = process.env.MODELING_DSH_BIN || 'dsh'
  const args = []
  if (process.env.MODELING_DSH_ENTRY) {
    env.ELECTRON_RUN_AS_NODE = '1'
    args.push('--expose-internals', process.env.MODELING_DSH_ENTRY)
  }
  const opts = { env, cwd: work, encoding: 'utf8', windowsHide: true }
  const result = spawnSync(program, [...args, '--version'], { ...opts, timeout: 15000 })
  const version = result.stdout?.trim()
  assert(
    result.status === 0 && /^\d+\.\d+\.\d+[a-z0-9.-]*$/i.test(version),
    'unavailable dsh launcher',
  )
  return { env, program, args, opts, version }
}
const webArgs = ['--host', '127.0.0.1', '--port', '0', '--no-open']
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
  put(
    path.join(src, 'lib/index.cjs'),
    `module.exports = (${hostPlugin.toString()})(${probeHandler.toString()});\n`,
  )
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
  const archive = packArchive(src, work)
  const dest = path.join(work, 'node_modules', pkgName)
  fs.mkdirSync(dest, { recursive: true })
  unpack(archive, dest, work)
  const layer = read(path.join(dest, 'cordis.patch.yml'))
  put(path.join(work, 'probe.yml'), JSON.stringify(layer) + '\n')
  return hash(fs.readFileSync(archive))
}
function packArchive(src, work) {
  const npm = process.env.npm_execpath || process.env.MODELING_NPM_CLI
  const args = ['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', work]
  if (npm) args.unshift(npm)
  const result = spawnSync(npm ? process.execPath : 'npm', args, {
    cwd: src,
    encoding: 'utf8',
    windowsHide: true,
  })
  assert(result.status === 0, 'local npm pack failed; set MODELING_NPM_CLI to npm-cli.js')
  return path.join(work, path.basename(JSON.parse(result.stdout)[0].filename))
}
function unpack(archive, dest, work) {
  const tar = spawnSync('tar', ['-xf', archive, '--strip-components=1', '-C', dest], {
    cwd: work,
    windowsHide: true,
  })
  assert(tar.status === 0, 'tar failed')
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
  if (operation === '--verify-registration') {
    for (const event of ['mounted', 'skills-registered', 'preset-listed', 'rpc-registered']) {
      assert(seen.has(event), 'missing registration: ' + event)
    }
    console.log(JSON.stringify({ target, registration: true, uiVerified: false, modelRead: false }))
    return
  }
  const required = 'mounted skills-registered preset-listed listed get rpc-registered owner-read'
  const missing = required.split(' ').filter((k) => !seen.has(k))
  if (!fs.existsSync(path.join(work, 'review.json')))
    throw new Error('no independent review; missing events: ' + missing.join(','))
  const report = read(path.join(work, 'review.json'))
  const fields =
    'modelToolEvidence skillCallEvidence leafReadEvidence viewEvidence trustedSourceEvidence preloadEvidence'
  for (const key of fields.split(' ')) {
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
// Deliberately generates data only. The user must initiate any metered inference separately.
const bindingSource = String.raw`import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
const folder=import.meta.dirname
const id='blender-modeling'
const base=path.resolve(folder,'package/skills/blender-modeling')
import {createBundledSkillProvider,parseSkillFrontmatter} from './package/lib/host/skill.js'
import {projectEntry} from './package/lib/modeling/guidance/native-catalog.js'
import {modelingSelectors} from './package/lib/modeling/rollout.js'
const entry=fs.readFileSync(path.join(base,'SKILL.md'),'utf8')
export function packageOrigin(item,policy){
  if(!policy.catalog(()=>false,()=>policy.router(()=>false,()=>true)))return false
  if(item?.provider!=='dsh-blender-plugin'||item.name!==id||'path' in item)return false
  const resource=item.resourceBase, projected=projectEntry(entry,policy)
  return resource?.kind==='directory'&&typeof resource.path==='string'&&path.isAbsolute(resource.path)&&
    path.resolve(resource.path)===base&&!!projected&&item.content===parseSkillFrontmatter(projected).body
}
export async function checkProjection(){
  for(const profile of ['web','desktop'])for(const soft of [false,true]){
    const enable=['2.1','2.2','2.3',...(soft?['2.9']:[])]
    const env={DSH_BLENDER_MODELING_ROLLOUT:JSON.stringify({[profile]:{version:'0.4.0-alpha.2',enable}})}
    const policy=modelingSelectors(profile,env)
    const {body,meta}=parseSkillFrontmatter(projectEntry(fs.readFileSync(path.join(base,'SKILL.md'),'utf8'),policy))
    const provider=createBundledSkillProvider({name:id,description:meta.description,content:body},base,null)
    const item=await provider.get((await provider.list())[0])
    if(!packageOrigin(item,policy))throw Error('projected package entry rejected')
    if(packageOrigin(item,modelingSelectors(profile,{})))throw Error('disabled catalog accepted')
    const bad=[{name:'other'},{provider:'other'},{resourceBase:{kind:'directory',path:folder}},{path:path.join(base,'SKILL.md')},{content:body+'x'}]
    for(const change of bad)if(packageOrigin({...item,...change},policy))throw Error('wrong package binding accepted')
  }
}
const tag=s=>s?createHash('sha256').update(String(s)).digest('hex').slice(0,12):null
const record=x=>fs.appendFileSync(path.join(folder,'observed.jsonl'),JSON.stringify(x)+'\n')
export const name='modeling-trial-binder'
export const inject=['agentPresets','tools','skills','workingDirectory','agents']
export function apply(ctx){
  let verified
  if(process.env.MODELING_PROBE_CHECK==='web')setTimeout(async()=>{
    const result={profile:ctx.profileContext?.name,ok:false,modelRead:false,uiVerified:false}
    let handle
    try{
      handle=await ctx.agents.create({signal:AbortSignal.timeout(8000)})
      const agent=handle.agent
      if(verified!==agent||result.profile!=='web')throw Error('unverified binding')
      const run=async code=>{
        const calls=[{type:'tool-call',id:crypto.randomUUID(),name:'run_code',arguments:JSON.stringify({description:'Check the bundled modeling entry',code})}]
        const response=await (agent.ctx.get('tools')||ctx.tools).execute({calls,agent,signal:AbortSignal.timeout(6000)})
        return response.results.length===1&&!response.results[0].isError&&JSON.stringify(response.results[0]).includes('read-confirmed')
      }
      result.entry=await run("const s=await tools.skill({name:'blender-modeling'});inspect(s.provider==='dsh-blender-plugin'&&s.content.includes('眼前要解决什么')?'read-confirmed':'wrong-entry')")
      const leaf=path.join(base,'references/foundation/projection-and-scale.md')
      if(result.entry)result.leaf=await run('const d=await tools.read({file_path:'+JSON.stringify(leaf)+'});inspect(JSON.stringify(d).includes("一把尺能量到哪里")?"read-confirmed":"wrong-leaf")')
      const logs=fs.readFileSync(path.join(folder,'observed.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
      const calls=logs.filter(x=>x.event==='exec'&&x.session===tag(agent.session.id))
      result.tools=calls.map(x=>x.tool)
      result.ok=!!(result.entry&&result.leaf&&calls.every(x=>x.ok)&&result.tools.join(',')==='skill,run_code,read,run_code')
    }catch{result.ok=false}finally{
      await handle?.dispose()
      fs.writeFileSync(path.join(folder,'native-check.json'),JSON.stringify(result),{flag:'wx'})
    }
  },3100).unref()
  ctx.on('agent/created',async({agent,source})=>{
    if(source!=='startup')return
    const registry=ctx.agentPresets
    if(!(await registry.list()).some(p=>p.id===id&&!p.broken))throw Error('missing test preset')
    const picked=await registry.select(agent,id), c=agent.ctx
    const visible=[...(c.get('tools')||ctx.tools).visible(agent).keys()]
    const svc=c.get('skills')||ctx.skills,host=ctx.workingDirectory.host(agent.session)
    const query=host?{cwd:host.cwd,host:host.id,scope:agent}:{cwd:process.cwd(),scope:agent}
    const candidates=(await svc.list(query)).filter(x=>x.name===id)
    const item=await svc.get(id,query)
    const origin=packageOrigin(item,modelingSelectors(ctx.profileContext?.name))
    const tools=visible.filter(n=>/^(?:blender_\w+|run_code|skill|read|subagent)$/.test(n)).sort()
    const composed=registry.composedPreset(c),recorded=registry.presetForSession(agent.session)
    record({source,picked,composed,recorded,tools,candidates:candidates.length,packageOrigin:origin})
    if(!origin||picked!==id||composed!==id||recorded!==id||candidates.length!==1||!tools.includes('skill'))throw Error('unexpected trial binding')
    verified=agent
  })
  ctx.on('tools/post-execute',async(e,result,next)=>{
    if(['blender_session','skill','read','run_code','subagent'].includes(e.name)){
      const a=e.agent
      record({event:'exec',tool:e.name,agent:tag(a.id||a.agentId),session:tag(a.session?.id||a.sessionId),parent:tag(a.parentAgentId||a.parent?.id||a.session?.parentAgentId),ok:!result.isError})
    }
    return next()
  })
}`
function buildOverlay(run, port, folder) {
  const url = (p) => pathToFileURL(p).href
  const bundle = fs.readFileSync(path.join(folder, 'cordis.patch.yml'), 'utf8')
  const entry = url(path.join(folder, 'lib/index.js'))
  const observer = url(path.join(run, 'bind.mjs'))
  const layer = bundle
    .replace("name: 'dsh-blender-plugin'", `name: '${entry}'`)
    .replace('      config: {}', `      config: { port: ${port}, autoStart: false, tui: false }`)
  return (
    layer.trimEnd() +
    `\n    - id: modeling-trial-binder\n      name: '${observer}'\n      config: {}\n`
  )
}
async function checkWeb(run, port) {
  const { env, program, args, version } = launcher(run)
  env.DSH_BLENDER_PROFILE_HOME = path.join(run, 'plugin')
  env.DSH_BLENDER_SHARED_HOME = path.join(run, 'shared')
  env.DSH_BLENDER_WORKDIR = path.join(run, 'work')
  env.DSH_BLENDER_GATEWAY_PORT = String(port)
  env.MODELING_PROBE_CHECK = 'web'
  for (const key of ['DSH_BLENDER_MODELING_ROLLOUT', 'DSH_PERMISSION_MODE'])
    if (process.env[key]) env[key] = process.env[key]
  args.push('--profile', 'web', '--patch', path.join(run, 'isolated.yml'), ...webArgs)
  const child = spawn(program, args, {
    env,
    cwd: run,
    windowsHide: true,
    stdio: 'ignore',
  })
  const done = new Promise((resolve) => child.once('exit', resolve).once('error', resolve))
  const file = path.join(run, 'native-check.json')
  try {
    const end = Date.now() + 30000
    while (!fs.existsSync(file) && child.exitCode === null && child.pid && Date.now() < end)
      await delay(150)
    const report = read(file)
    console.log(JSON.stringify({ version, ...report }))
    assert(report.ok && report.entry && report.leaf && report.profile === 'web')
  } finally {
    if (child.exitCode === null && child.pid) child.kill()
    await done
  }
}
async function prepareNative() {
  assert(
    valid(target) && ['control', 'agents'].includes(runId),
    'use --native-prepare <fresh-trial> control|agents',
  )
  if (operation === '--native-web-check') assert.equal(runId, 'control')
  const route =
    operation === '--native-web-check'
      ? {}
      : {
          provider: process.env.MODELING_TRIAL_PROVIDER,
          model: process.env.MODELING_TRIAL_MODEL,
          reasoningEffort: process.env.MODELING_TRIAL_EFFORT,
        }
  for (const value of Object.values(route))
    assert(
      typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,160}$/.test(value),
      'supply approved route names, never credentials',
    )
  const trial = path.join(scratch, target),
    run = path.join(trial, runId)
  fs.mkdirSync(scratch, { recursive: true })
  fs.mkdirSync(trial)
  fs.mkdirSync(run)
  for (const leaf of ['package', 'work', 'history', 'plugin', 'shared'])
    fs.mkdirSync(path.join(run, leaf))
  assert(fs.existsSync(path.join(root, 'lib/index.js')), 'build the plugin before preparing')
  const archive = packArchive(root, run)
  const folder = path.join(run, 'package')
  unpack(archive, folder, run)
  const port = await new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const chosen = server.address().port
      server.close(() => resolve(chosen))
    })
  })
  const overlay = buildOverlay(run, port, folder)
  put(path.join(run, 'bind.mjs'), bindingSource + '\n')
  await (await import(pathToFileURL(path.join(run, 'bind.mjs')).href)).checkProjection()
  put(path.join(run, 'isolated.yml'), overlay)
  const actual = fs.readFileSync(path.join(run, 'isolated.yml'), 'utf8')
  if (!actual.includes('preset-blender-all') || actual.includes('preset-modeling-probe'))
    throw new Error('trial must load the production preset layer')
  assert(actual.includes(pathToFileURL(path.join(folder, 'lib/index.js')).href))
  assert(actual.includes(pathToFileURL(path.join(run, 'bind.mjs')).href))
  put(path.join(run, 'issued.json'), {
    route,
    port,
    packageSHA256: hash(fs.readFileSync(archive)),
    entry: hash(fs.readFileSync(path.join(folder, 'skills/blender-modeling/SKILL.md'))),
    patched: hash(fs.readFileSync(path.join(run, 'isolated.yml'))),
  })
  console.log(
    JSON.stringify({ trial: target, mode: runId, port, prepared: true, modelStarted: false }),
  )
  if (operation === '--native-web-check') await checkWeb(run, port)
}
async function main() {
  if (operation === '--check-rpc') {
    const events = []
    const handle = probeHandler('trial-12345678', (event) => events.push(event))
    const read = (op, kind) => handle('read', { op }, undefined, { principal: { kind } })
    const result = await read('snapshot', 'owner')
    assert.deepEqual(result, { ok: true, value: { title: '建模只读探针', revision: '12345678' } })
    for (const rejected of [await read('snapshot', 'guest'), await read('write', 'owner')]) {
      assert(
        rejected.ok === false && rejected.error?.code && rejected.error.message && !rejected.value,
      )
    }
    assert.deepEqual(events, ['owner-read'])
    return console.log('RPC envelope checks passed (offline only)')
  }
  if (operation === '--native-prepare' || operation === '--native-web-check') return prepareNative()
  if (operation === '--native-report') return nativeReport(target, runId)
  assert(
    ['web', 'desktop'].includes(target) && valid(runId),
    'use --start|--verify web|desktop <new-run-id>',
  )
  const work = path.join(scratch, runId)
  if (operation === '--verify' || operation === '--verify-registration') return verify(work)
  assert.equal(operation, '--start')
  fs.mkdirSync(scratch, { recursive: true })
  fs.mkdirSync(work)
  const packageSHA256 = pack(work)
  const { env, program, args, opts, version } = launcher(work)
  const metadata = { target, runId, packageSHA256, version }
  put(path.join(work, 'target.json'), metadata)
  console.log(JSON.stringify(metadata))
  const profile = [...args, '--profile', target, '--patch', path.join(work, 'probe.yml')]
  const cfg = spawnSync(program, [...profile, '--dump-config'], { ...opts, timeout: 20000 })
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
  const child = spawn(program, [...profile, ...webArgs], {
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
  await main()
} catch (error) {
  console.error('probe blocked:', error.code || error.message)
  process.exitCode = 3
}
