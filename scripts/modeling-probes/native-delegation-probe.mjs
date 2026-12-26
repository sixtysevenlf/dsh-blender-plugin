#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
const base = path.resolve(import.meta.dirname, '../../temp/modeling-probes')
const sha = (b) => createHash('sha256').update(b).digest('hex')
const [action, target, run] = process.argv.slice(2)
const safe = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{1,54}$/.test(id)
const token = (value) => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value)
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
function verifyIdentity(r) {
  const d = r?.detail
  return !!(
    r?.done === true &&
    r.live &&
    r.coupled &&
    r.correctPreset &&
    r.started &&
    r.activated &&
    r.inStep &&
    r.localSpawn &&
    r.parentListed &&
    r.childListed &&
    r.closed &&
    r.ended &&
    r.removed &&
    r.disposed &&
    r.modelSteps === 0 &&
    r.uiVerified === false &&
    !r.error &&
    !r.stageError &&
    r.preStart?.linked === false &&
    r.preStart.role === 'subagent' &&
    d?.local &&
    d.root &&
    d.published &&
    d.callerLinked &&
    d.originalSession &&
    d.distinct &&
    d.depth === 1 &&
    d.role === 'subagent' &&
    d.profile === r.target &&
    r[r.target] === true &&
    digest(r.packageSHA256) &&
    ['parent', 'child'].every((source, i) =>
      r.events?.some(
        (e) =>
          e.source === source &&
          e.role === (i ? 'subagent' : 'main') &&
          e.linked === !!i &&
          e.sameOwnerSession === !i &&
          e.ok &&
          e.identityMatches &&
          e.hostMatches,
      ),
    )
  )
}
const order = ['initial', 'grant', 'write', 'observe', 'revoke', 'denied', 'recheck']
const tools = [
  'blender_py',
  'blender_session',
  'blender_py',
  'blender_inspect',
  'blender_session',
  'blender_py',
  'blender_py',
]
function verifyJoint(r) {
  if (
    !verifyIdentity(r) ||
    !r.grantAttempted ||
    !r.jointDone ||
    !r.restored ||
    !r.released ||
    !r.bridgeBound ||
    !r.childAttached ||
    r.background !== false ||
    r.doctor !== true ||
    !r.testProcessStopped ||
    r.blender?.join('.') !== '4.2.23' ||
    !digest(r.scene) ||
    !digest(r.extension)
  )
    return false
  if (!Array.isArray(r.steps) || r.steps.length !== order.length || !Array.isArray(r.receipts))
    return false
  const [first, grant, write, view, revoke, denied, last] = r.steps
  if (
    !token(first?.actor) ||
    !token(write?.actor) ||
    first.actor === write.actor ||
    !token(grant?.grant) ||
    !token(r.gateway)
  )
    return false
  if (
    !r.steps.every((event, i) => {
      const child = i === 2 || i === 5
      const receipt = r.receipts[event.callback - 1]
      return (
        event.kind === order[i] &&
        event.seq === i + 1 &&
        event.callback === first.callback + i &&
        digest(event.sha256) &&
        event.actor === (child ? write.actor : first.actor) &&
        event.callerSession === event.actor &&
        event.role === (child ? 'subagent' : 'main') &&
        event.gateway === r.gateway &&
        ['host', 'session', 'instance'].every(
          (key) => token(event[key]) && event[key] === first[key],
        ) &&
        receipt?.original === true &&
        receipt.source === event.actor &&
        receipt.callerSession === event.callerSession &&
        receipt.host === first.host &&
        receipt.role === event.role &&
        receipt.stage === order[i] &&
        receipt.tool === tools[i] &&
        receipt.ok === true &&
        receipt.resultCode === (i === 5 ? 'scope_required' : null)
      )
    })
  )
    return false
  const callbacks = r.receipts.slice(first.callback - 4, first.callback + 9)
  const sequence = [
    'doctor',
    'attach',
    'attach',
    'py',
    'grant',
    'py',
    'get_object_info',
    'revoke',
    'py',
    'py',
    'py',
    'detach',
    'release',
  ]
  if (
    callbacks.length !== sequence.length ||
    !callbacks.every((item, i) => {
      const holder = [2, 5, 8, 11].includes(i) ? write : first
      return (
        item.action === sequence[i] &&
        item.source === holder.actor &&
        item.callerSession === holder.callerSession &&
        item.host === first.host &&
        item.role === holder.role &&
        item.original === true &&
        item.ok === true &&
        item.resultCode === (i === 8 ? 'scope_required' : null) &&
        item.scopeRequired === (i === 8)
      )
    })
  )
    return false
  const a = first.observation,
    b = write.observation
  if (
    !digest(a?.digest) ||
    !digest(b?.digest) ||
    a.digest === b.digest ||
    a.baseVertices !== 8 ||
    b.baseVertices !== 8 ||
    a.volume !== 6 ||
    b.volume !== 2 ||
    a.xMax !== 0.5 ||
    b.xMax !== -0.5
  )
    return false
  return (
    first.cutterX === 1.5 &&
    grant.ok === true &&
    grant.scope === 'exclusive' &&
    grant.to === write.actor &&
    write.ok === true &&
    write.resource === 'ProbeCutter' &&
    write.x === 0.5 &&
    write.grant === grant.grant &&
    view.evidenceSource === 'get_object_info' &&
    view.vertices === 8 &&
    JSON.stringify(view.box) === '[[-1,-1,-1],[-0.5,1,1]]' &&
    revoke.ok === true &&
    revoke.grant === grant.grant &&
    Array.isArray(revoke.revoked) &&
    revoke.revoked.length === 1 &&
    revoke.revoked[0] === grant.grant &&
    denied.ok === false &&
    denied.code === 'scope_required' &&
    denied.resource === 'ProbeCutter' &&
    denied.x === 1.5 &&
    last.cutterX === 0.5 &&
    JSON.stringify(last.observation) === JSON.stringify(b) &&
    JSON.stringify(r.restoration) === JSON.stringify({ ...a, cutterX: 1.5 })
  )
}
function verifyFiles(folder, r) {
  const bytes = (name) => {
    const file = path.join(folder, name)
    assert(fs.lstatSync(file).isFile())
    return fs.readFileSync(file)
  }
  const meta = JSON.parse(bytes('preparation.json').toString('utf8'))
  assert(meta.target === r.target && meta.runId === r.run && meta.mode === 'offline-control-only')
  assert(meta.scene === r.scene && sha(bytes('probe.blend')) === r.scene)
  assert.deepEqual(JSON.parse(bytes('control.json').toString('utf8')), meta.control)
  assert.deepEqual(meta.control.version, r.blender)
  assert.equal(
    r.extension,
    sha(
      fs.readFileSync(
        path.resolve(import.meta.dirname, '../../blender/addon/dsh_blender_bridge.zip'),
      ),
    ),
  )
  const bridge = JSON.parse(bytes('bridge.json').toString('utf8'))
  assert(
    bridge.connected === true && bridge.background === false && bridge.instance && bridge.pid > 0,
  )
  assert.deepEqual(bridge.version, r.blender)
  assert.equal(sha(bridge.instance).slice(0, 16), r.steps[0].instance)
  assert.equal(sha('user-gui:' + bridge.instance).slice(0, 16), r.steps[0].session)
  assert.deepEqual(meta.control.before, r.steps[0].observation)
  assert.deepEqual(meta.control.changed, r.steps[2].observation)
  for (const { sha256, ...event } of r.steps) {
    const source = bytes(event.kind + '.evidence')
    assert.equal(sha(source), sha256)
    assert.deepEqual(JSON.parse(source.toString('utf8')), event)
  }
  // Re-evaluate negatives against the actual run in memory. Do not create sample traces.
  for (const change of [
    (x) => (x.steps[4].revoked = []),
    (x) => (x.steps[5].code = 'session_in_use'),
    (x) => (x.steps[2].callerSession = x.steps[0].callerSession),
    (x) => (x.steps[3].box[1][0] = 0.5),
    (x) => (x.restoration.volume = 2),
    (x) => (x.receipts[x.steps[5].callback - 1].resultCode = null),
    (x) => x.steps.pop(),
    (x) => (x.closed = false),
  ]) {
    const copy = structuredClone(r)
    change(copy)
    assert.equal(verifyJoint(copy), false)
  }
}
function check() {
  const missing = { done: true }
  assert.equal(verifyIdentity(missing), false, 'missing native lifecycle must fail')
  assert.equal(verifyJoint(missing), false, 'missing joint evidence must fail')
  for (const item of [
    null,
    {},
    [],
    { events: [] },
    { done: true, events: [] },
    { done: true, grantAttempted: false },
    { done: true, modelSteps: 1 },
    { done: true, identityOnly: true },
  ]) {
    assert.equal(verifyIdentity(item), false)
    assert.equal(verifyJoint(item), false)
  }
  console.log('negative evidence checks passed; no model or UI acceptance')
}
try {
  if (action === '--check') check()
  else {
    assert(
      ['web', 'desktop'].includes(target) &&
        safe(run) &&
        ['--verify', '--identity'].includes(action),
    )
    const folder = path.join(base, run)
    assert(fs.lstatSync(base).isDirectory() && fs.lstatSync(folder).isDirectory())
    const file = path.join(folder, 'native-evidence.json')
    assert(fs.lstatSync(file).isFile())
    const raw = fs.readFileSync(file)
    const report = JSON.parse(raw.toString('utf8'))
    assert.equal(report.target, target)
    assert.equal(report.run, run)
    assert(verifyIdentity(report), 'incomplete native activation')
    if (action === '--verify') {
      assert(verifyJoint(report), 'incomplete real joint session')
      verifyFiles(folder, report)
    }
    console.log(
      JSON.stringify({
        target,
        run,
        sha256: sha(raw),
        joint: action === '--verify',
        reviewRequired: true,
      }),
    )
  }
} catch (e) {
  console.error('native evidence blocked:', e.code || e.name)
  process.exitCode = 3
}
