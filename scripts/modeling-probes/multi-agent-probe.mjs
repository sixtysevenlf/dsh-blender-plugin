#!/usr/bin/env node
// Prepare a disposable Blender dependency and evaluate redacted joint-session evidence.
// Never attach to an existing instance, invent actors, or produce approval from a local calculation.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const [operation, target, runId] = process.argv.slice(2)
const base = path.resolve(import.meta.dirname, '../../temp/modeling-probes')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fixture = String.raw`
import bpy, json, bmesh, hashlib
from pathlib import Path
assert bpy.app.background and bpy.app.factory_startup and not bpy.data.filepath
assert bpy.app.version[:2]==(4,2) and bpy.app.version_cycle=='release'
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.unit_settings.system='METRIC'
scene.unit_settings.scale_length=1

def cube(name, location, dimensions):
    bpy.ops.mesh.primitive_cube_add(size=2, location=location)
    obj=bpy.context.object
    obj.name=name
    obj.dimensions=dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return obj

target=cube('ProbeTarget',(0,0,0),(2,2,2))
cutter=cube('ProbeCutter',(1.5,0,0),(2,4,4))
cutter.display_type='WIRE'
mod=target.modifiers.new('ProbeDifference','BOOLEAN')
mod.operation='DIFFERENCE'
mod.solver='EXACT'
mod.object=cutter

def observe():
    bpy.context.view_layer.update()
    dg=bpy.context.evaluated_depsgraph_get()
    obj=target.evaluated_get(dg)
    tmp=obj.to_mesh()
    bm=bmesh.new()
    try:
        bm.from_mesh(tmp)
        pts=sorted(tuple(round(float(k),6) for k in v.co) for v in tmp.vertices)
        return {'volume':round(bm.calc_volume(),6),'xMax':max(p[0] for p in pts),
                'baseVertices':len(target.data.vertices),'digest':hashlib.sha256(json.dumps(pts).encode()).hexdigest()}
    finally:
        bm.free()
        obj.to_mesh_clear()

before=observe()
cutter.location.x=0.5
changed=observe()
assert (before['volume'],before['xMax'])==(6.0,0.5)
assert (changed['volume'],changed['xMax'])==(2.0,-0.5)
assert before['baseVertices']==changed['baseVertices']==8 and before['digest']!=changed['digest']
cutter.location.x=1.5
assert observe()==before
bpy.ops.wm.save_as_mainfile(filepath=str(Path.cwd()/'probe.blend'))
Path('control.json').write_text(json.dumps({'version':list(bpy.app.version),'before':before,'changed':changed}),encoding='utf8')
`

function prepare(work) {
  const exe = process.env.DSH_BLENDER_EXE || process.env.BLENDER_BIN
  assert(
    exe && path.isAbsolute(exe) && fs.statSync(exe).isFile(),
    'set DSH_BLENDER_EXE or BLENDER_BIN',
  )
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(work)
  const env = {}
  for (const key of [
    'PATH',
    'Path',
    'SystemRoot',
    'SystemDrive',
    'WINDIR',
    'LANG',
    'OS',
    'PATHEXT',
    'ComSpec',
  ])
    if (process.env[key]) env[key] = process.env[key]
  for (const key of [
    'BLENDER_USER_CONFIG',
    'BLENDER_USER_EXTENSIONS',
    'BLENDER_USER_SCRIPTS',
    'TEMP',
    'TMP',
    'TMPDIR',
  ]) {
    env[key] = path.join(work, key)
    fs.mkdirSync(env[key], { recursive: true })
  }
  const result = spawnSync(
    exe,
    [
      '--background',
      '--factory-startup',
      '--disable-autoexec',
      '--offline-mode',
      '--python-exit-code',
      '1',
      '--python-expr',
      fixture,
    ],
    { env, cwd: work, windowsHide: true, timeout: 90000, encoding: 'utf8' },
  )
  assert.equal(result.status, 0, 'Blender 4.2 experiment failed')
  const control = read(work, 'control.json')
  const scene = digest(fs.readFileSync(path.join(work, 'probe.blend')))
  const metadata = { target, runId, scene, control, mode: 'offline-control-only' }
  fs.writeFileSync(path.join(work, 'preparation.json'), JSON.stringify(metadata, null, 2), {
    flag: 'wx',
  })
  console.log(
    JSON.stringify({
      target,
      runId,
      version: control.version,
      before: control.before.volume,
      changed: control.changed.volume,
      restored: true,
      sessionVerified: false,
    }),
  )
}
function read(work, file) {
  const p = path.join(work, file)
  assert(fs.lstatSync(p).isFile(), 'expected regular evidence file')
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}
function ident(value) {
  return (
    typeof value === 'string' &&
    /^[a-z0-9][a-z0-9._-]{1,95}$/i.test(value) &&
    !/^unknown/i.test(value)
  )
}
function verifyRevocation(grant, revoke, denied) {
  assert(
    revoke.ok === true &&
      revoke.grant === grant.grant &&
      denied.ok === false &&
      [
        'scope_forbidden',
        'scope_required',
        'owner_required',
        'scope_conflict',
        'session_in_use',
      ].includes(denied.code) &&
      denied.resource === 'ProbeCutter' &&
      denied.x === 1.5,
    'missing revocation/denial',
  )
}
// Predicate regression only. No actor, host, Blender session or joint log is constructed.
function checkRevocation() {
  const grant = { grant: 'unit-id' }
  const revoke = { ...grant, ok: true, revoked: [grant.grant] }
  const denied = { ok: false, code: 'scope_required', resource: 'ProbeCutter', x: 1.5 }
  verifyRevocation(grant, revoke, denied)
  const accepted = []
  const reject = (label, r, d) => {
    try {
      verifyRevocation(grant, r, d)
      accepted.push(label)
    } catch (error) {
      if (error.code !== 'ERR_ASSERTION') throw error
    }
  }
  for (const revoked of [undefined, false, [], ['other'], [grant.grant, 'other']])
    reject('revoked=' + JSON.stringify(revoked), { ...revoke, revoked }, denied)
  for (const code of ['session_in_use', 'owner_required', 'scope_conflict', 'scope_forbidden'])
    reject(code, revoke, { ...denied, code })
  reject('wrong grant', { ...revoke, grant: 'other' }, denied)
  reject('wrong object', revoke, { ...denied, resource: 'ProbeTarget' })
  reject('wrong coordinate', revoke, { ...denied, x: 0.5 })
  if (accepted.length) throw new Error('unexpectedly accepted ' + accepted.join(', '))
  console.log('Revocation checks passed (offline predicate only)')
}
function verify(work) {
  const meta = read(work, 'preparation.json')
  assert(meta.runId === runId && meta.target === target && meta.mode === 'offline-control-only')
  const scene = digest(fs.readFileSync(path.join(work, 'probe.blend')))
  assert(scene === meta.scene, 'base fixture changed')
  const trace = read(work, 'joint-session.json')
  const seen = new Set()
  assert(trace.mode === 'real-dsh-gateway-blender', 'requires real supervised evidence')
  assert(
    trace.scopeSource === 'host' && trace.controlVersion === meta.control.version.join('.'),
    'scope or version mismatch',
  )
  assert(
    trace.runId === runId && trace.target === target && trace.scene === scene,
    'scope mismatch',
  )
  for (const id of ['session', 'gateway', 'instance', 'host', 'main', 'sub'])
    assert(ident(trace[id]), 'missing pseudonymous ' + id)
  assert(trace.main !== trace.sub && trace.parent === trace.main, 'identity mismatch')
  const events = trace.events
  assert.deepEqual(
    events.map((e) => e.kind),
    ['initial', 'grant', 'write', 'observe', 'revoke', 'denied', 'recheck'],
  )
  const [first, grant, write, after, revoke, denied, last] = events
  for (const [i, e] of events.entries()) {
    assert(
      e.seq === i + 1 &&
        e.session === trace.session &&
        e.host === trace.host &&
        e.gateway === trace.gateway &&
        e.instance === trace.instance,
      'different runs or unordered events',
    )
    assert(e.actor === (e === write || e === denied ? trace.sub : trace.main), 'wrong actor')
    assert(ident(e.evidence) && !seen.has(e.evidence), 'missing or duplicate event reference')
    seen.add(e.evidence)
    const source = path.join(work, e.evidence + '.evidence')
    assert(
      fs.lstatSync(source).isFile() &&
        fs.statSync(source).size > 0 &&
        digest(fs.readFileSync(source)) === e.sha256,
      'missing supporting log',
    )
  }
  assert(
    grant.to === trace.sub &&
      grant.scope === 'exclusive' &&
      grant.ok === true &&
      ident(grant.grant),
    'missing exclusive grant',
  )
  assert(
    write.ok === true &&
      write.resource === 'ProbeCutter' &&
      write.x === 0.5 &&
      write.grant === grant.grant,
    'missing authorized change',
  )
  verifyRevocation(grant, revoke, denied)
  assert.deepEqual(first.observation, meta.control.before)
  assert.deepEqual(after.observation, meta.control.changed)
  assert.deepEqual(last.observation, after.observation)
  assert(
    first.observation.digest !== last.observation.digest &&
      first.observation.volume === 6 &&
      last.observation.volume === 2,
    'dependency control mismatch',
  )
  console.log(
    JSON.stringify({ target, runId, status: 'ready-for-human-review', notAcceptance: true }),
  )
}
// Inspect only a named trial beneath this repository's ignored base area.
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
export function nativeReport(target, runId) {
  const valid = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
  const readTrial = (name) => {
    assert(fs.lstatSync(name).isFile(), 'nonregular record')
    return JSON.parse(fs.readFileSync(name, 'utf8'))
  }
  assert(valid(target) && valid(runId), 'use --native-report <trial> <case>')
  const run = path.join(base, target, runId)
  for (const dir of [base, path.dirname(run), run, path.join(run, 'history')])
    assert(fs.lstatSync(dir).isDirectory(), 'not an isolated trial directory')
  const issued = readTrial(path.join(run, 'issued.json'))
  assert(typeof issued.route?.model === 'string' && issued.route.model.length > 0)
  assert(fs.lstatSync(path.join(run, 'observed.jsonl')).isFile())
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
    const marker = digest(session.id).slice(0, 12)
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
        typeof session.parentSession === 'string'
          ? digest(session.parentSession).slice(0, 12)
          : null,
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (operation === '--check-revocation') checkRevocation()
    else {
      assert(
        ['web', 'desktop'].includes(target) && /^[a-z0-9][a-z0-9-]{0,63}$/.test(runId || ''),
        'expected --prepare or --verify, target and run id',
      )
      const work = path.join(base, runId)
      if (operation === '--prepare') prepare(work)
      else if (operation === '--verify') verify(work)
      else throw new Error('unknown operation')
    }
  } catch (error) {
    console.error('joint probe blocked:', error.code || error.message)
    process.exitCode = 3
  }
}
