#!/usr/bin/env node
// Prepare a disposable Blender dependency and evaluate redacted joint-session evidence.
// Never attach to an existing instance, invent actors, or produce approval from a local calculation.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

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
try {
  assert(
    ['web', 'desktop'].includes(target) && /^[a-z0-9][a-z0-9-]{0,63}$/.test(runId || ''),
    'expected --prepare or --verify, target and run id',
  )
  const work = path.join(base, runId)
  if (operation === '--prepare') prepare(work)
  else if (operation === '--verify') verify(work)
  else throw new Error('unknown operation')
} catch (error) {
  console.error('joint probe blocked:', error.code || error.message)
  process.exitCode = 3
}
