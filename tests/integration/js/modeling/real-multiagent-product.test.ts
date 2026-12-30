/**
 * 7.3 real multi-agent product evidence verifier regression.
 *
 * The fixtures below are explicitly synthetic. They only exercise the verifier's
 * rejection arithmetic (missing evidence, cross-end confusion, modified summaries,
 * broken actor/grant/revision/freeze relations). They are NOT joint Web/Desktop
 * evidence and never stand in for the documented command run against the retained
 * original summaries.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  verifySummary,
  verifyTarget,
} from '../../../../scripts/modeling-probes/multi-agent-product.mjs'
import { pkgPath } from '../../../helpers/pkg.js'

const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'real-multiagent-product')
const SCRIPT = pkgPath('scripts', 'modeling-probes', 'multi-agent-product.mjs')
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const tag = (value: unknown) => sha(String(value)).slice(0, 16)
const hex = (seed: string) => sha(seed)
const SLICES = ['2.1', '2.2', '2.3', '2.8', '2.9', '4.1', '4.2', '3.6', '3.7', '4.9', '4.10']
const HOST = '0.4.0-alpha.2'
const ELECTRON = '44.11.5'
const NODE = '24.22.3'
const COMMIT = '22f5e5ba5fe4990824a6d5101e75d752763d9ac0'
const PKG = hex('package')
const EXT = hex('extension')
const PTC_OPS = [
  'modeling_observe',
  'modeling_bevel_add',
  'modeling_bevel_set',
  'modeling_observe',
  'modeling_modifier_bake',
  'modeling_observe',
]
const PTC_VIEWS = ['base', 'evaluated', 'evaluated', 'evaluated', 'evaluated', 'base']
const PTC_PERSIST = [null, 'keep_live', null, null, 'bake', null]
const JOINT_CHECKS = [
  'bridgeBound',
  'doctor',
  'doctorOnce',
  'parentAttached',
  'childAttached',
  'pairPrepared',
  'booleanLive',
  'observeBefore',
  'unauthorizedDenied',
  'dependencyStale',
  'realUpdate',
  'deniedAfterRevoke',
  'recheckUnchanged',
  'deleteDenied',
  'baked',
  'frozen',
  'cutterRetained',
  'cutterRestored',
  'released',
  'activation',
  'noInference',
  'preStepRejected',
]
const PTC_CHECKS = [
  'ptc410',
  'bridgeBound',
  'doctor',
  'doctorOnce',
  'attached',
  'receiptsComplete',
  'revisionsAndDependencies',
  'noInference',
  'preStepRejected',
]
const COUNTS = {
  vertices: 8,
  edges: 12,
  faces: 6,
  triangles: 12,
  boundary_edges: 0,
  loose_edges: 0,
  objects: 1,
  instances: 0,
}
const BEFORE_BOUNDS = { min: [-1, -1, -1], max: [0.5, 1, 1], size: [1.5, 2, 2] }
const AFTER_BOUNDS = { min: [-1, -1, -1], max: [-0.5, 1, 1], size: [0.5, 2, 2] }
const OBJECTS = ['KernelCutter', 'KernelTarget', 'ProbeCutter', 'ProbeTarget']

type Json = Record<string, any>

function idsFor(target: string, kind: 'joint' | 'ptc') {
  const n = (target === 'web' ? '1' : '2') + (kind === 'ptc' ? '9' : '0')
  const id = (tail: string) => '00000000-0000-4000-8000-' + n + tail
  return {
    target: id('0000000001'),
    targetMesh: id('0000000002'),
    cutter: id('0000000003'),
    cutterMesh: id('0000000004'),
    modifier: id('0000000005'),
    bakedMesh: id('0000000006'),
    instance: id('0000000007'),
    parent: id('0000000008'),
    ptcObject: id('0000000009'),
    ptcMesh: id('0000000010'),
    ptcModifier: id('0000000011'),
    ptcBaked: id('0000000012'),
  }
}

function ref(id: string, kind: string, revision: number) {
  return { id, kind, revision, generation: 0 }
}

function geometry(overrides: Json) {
  return {
    volume: 6,
    xMax: 0.5,
    baseVertices: 8,
    baseFaces: 6,
    digest: hex('geo-before'),
    cutterX: 1.5,
    objects: [...OBJECTS],
    cutter_present: true,
    modifier_count: 1,
    modifier_types: ['BOOLEAN'],
    ...overrides,
  }
}

function makeToolEvents(
  target: string,
  kind: 'joint' | 'ptc',
  specs: Array<[string, string, Json?]>,
): Json[] {
  const ids = idsFor(target, kind)
  const hostTag = tag('host-' + target)
  const mainActor = tag(ids.parent)
  const subActor = tag('sub-' + target)
  let seq = 0
  return specs.map(([stage, tool, extra = {}]) => {
    seq += 1
    const isMain = (extra.role || 'main') === 'main'
    const base: Json = {
      seq,
      stage,
      tool,
      sourceTag: isMain ? mainActor : subActor,
      callerSessionTag: isMain ? mainActor : subActor,
      callerOriginal: true,
      role: isMain ? 'main' : 'subagent',
      hostTag,
      agentMatch: isMain ? 'parent' : 'child',
      ok: true,
      valueBytes: 32,
      contentBytes: 32,
      renderedBytes: 32,
    }
    if (tool === 'blender_op') {
      const renderedText = JSON.stringify({ ok: true, op: extra.op })
      return {
        ...base,
        op: extra.op,
        receiptVersion: 1,
        receiptOk: true,
        persistence: extra.persistence ?? null,
        failure: null,
        targets: [],
        affected: [],
        observations: [],
        artifacts: [],
        domain: null,
        renderedText,
        renderedJson: JSON.parse(renderedText),
        renderedBytes: Buffer.byteLength(renderedText, 'utf8'),
      }
    }
    return { ...base, text: 'ok', envelopeCode: null, code: extra.code ?? null }
  })
}

function jointToolSpecs(): Array<[string, string, Json?]> {
  return [
    ['gateway', 'blender_session'],
    ['child-list', 'blender_session', { role: 'subagent' }],
    ['ready', 'blender_session'],
    ['ready', 'blender_session'],
    ['doctor', 'blender_session'],
    ['attach-owner', 'blender_session'],
    ['attach-child', 'blender_session', { role: 'subagent' }],
    ['prepare-pair', 'blender_py'],
    ['boolean-add', 'blender_op', { op: 'modeling_boolean_add', persistence: 'keep_live' }],
    ['observe-before', 'blender_py'],
    ['observe-before', 'blender_op', { op: 'modeling_observe' }],
    ['unauthorized', 'blender_py', { code: 'scope_required', role: 'subagent' }],
    ['precheck', 'blender_py'],
    ['grant', 'blender_session'],
    ['write', 'blender_py', { role: 'subagent' }],
    ['observe-after', 'blender_op', { op: 'modeling_observe' }],
    ['revoke', 'blender_session'],
    ['denied', 'blender_py', { code: 'scope_required', role: 'subagent' }],
    ['delete-denied', 'blender_py', { code: 'scope_required', role: 'subagent' }],
    ['recheck', 'blender_py'],
    ['recheck', 'blender_op', { op: 'modeling_observe' }],
    ['bake', 'blender_op', { op: 'modeling_modifier_bake', persistence: 'bake' }],
    ['cutter-return', 'blender_py'],
    ['after-return', 'blender_py'],
    ['observe-frozen', 'blender_op', { op: 'modeling_observe' }],
    ['cutter-observe', 'blender_op', { op: 'modeling_observe' }],
    ['cleanup', 'blender_session', { role: 'subagent' }],
    ['cleanup', 'blender_session', { role: 'main' }],
  ]
}

function buildJointSummary(target: string, run: string) {
  const ids = idsFor(target, 'joint')
  const port = target === 'web' ? 51001 : 52001
  const instanceId = ids.instance
  const sessionId = 'user-gui:' + instanceId
  const hostTag = tag('host-' + target)
  const gatewayTag = tag(hostTag + '|' + port + '|' + instanceId)
  const sessionTag = tag(sessionId)
  const instanceTag = tag(instanceId)
  const mainActor = tag(ids.parent)
  const subActor = tag('sub-' + target)
  const grant = tag('grant-' + target)
  const toolEvents = makeToolEvents(target, 'joint', jointToolSpecs())
  const beforeRevisions: Json = {
    [ids.target]: 2,
    [ids.targetMesh]: 1,
    [ids.modifier]: 1,
    [ids.cutter]: 1,
    [ids.cutterMesh]: 1,
  }
  const afterRevisions: Json = { ...beforeRevisions, [ids.cutter]: 2 }
  const kBefore = hex('kernel-before')
  const kAfter = hex('kernel-after')
  const kCutter = hex('kernel-cutter')
  const geoBefore = hex('geometry-before')
  const geoMove = hex('geometry-move')
  const pair = {
    target: ref(ids.target, 'object', 1),
    target_mesh: ref(ids.targetMesh, 'mesh', 1),
    cutter: ref(ids.cutter, 'object', 1),
    cutter_mesh: ref(ids.cutterMesh, 'mesh', 1),
    target_name: 'KernelTarget',
    cutter_name: 'KernelCutter',
    target_faces: 6,
    cutter_faces: 6,
    target_vertices: 8,
    cutter_vertices: 8,
    cutter_x: 1.5,
  }
  const booleanAdd = {
    target: ref(ids.target, 'object', 2),
    modifier: ref(ids.modifier, 'modifier', 1),
    cutter: ref(ids.cutter, 'object', 1),
    persistence: 'keep_live',
    operation: 'difference',
    consume_cutter: false,
    consumed_cutter: null,
    stack: [
      {
        index: 0,
        id: ids.modifier,
        modifier: ref(ids.modifier, 'modifier', 1),
        name: 'Boolean',
        type: 'BOOLEAN',
        enabled: true,
        supported: true,
        parameters: {
          operation: 'difference',
          cutter: ref(ids.cutter, 'object', 1),
          solver: 'EXACT',
        },
      },
    ],
    digest: kBefore,
    counts: { ...COUNTS },
    bounds: { ...BEFORE_BOUNDS },
    revisions: beforeRevisions,
  }
  const observeBefore = {
    target: ref(ids.target, 'object', 2),
    view: 'evaluated',
    coverage: 'complete',
    digest: kBefore,
    counts: { ...COUNTS },
    bounds: { ...BEFORE_BOUNDS },
    revisions: beforeRevisions,
    geometry: geometry({ digest: geoBefore }),
  }
  const write = {
    grant,
    resource: 'KernelCutter',
    x: 0.5,
    geometry: geometry({
      volume: 2,
      xMax: -0.5,
      digest: geoMove,
      cutterX: 0.5,
    }),
    ok: true,
  }
  const observeAfter = {
    target: ref(ids.target, 'object', 2),
    view: 'evaluated',
    coverage: 'complete',
    digest: kAfter,
    counts: { ...COUNTS },
    bounds: { ...AFTER_BOUNDS },
    revisions: afterRevisions,
    beforeDigest: kBefore,
    beforeRevisions,
    revisionDelta: Object.fromEntries(
      [...Object.keys(beforeRevisions)]
        .sort()
        .map((id) => [id, { before: beforeRevisions[id], after: afterRevisions[id] }]),
    ),
    changedDependencyIds: [ids.cutter],
    oldStale: true,
  }
  const recheck = { geometry: write.geometry, digest: kAfter, revisions: afterRevisions }
  const bake = {
    target: ref(ids.target, 'object', 3),
    beforeTarget: ref(ids.target, 'object', 2),
    beforeModifier: ref(ids.modifier, 'modifier', 1),
    bakedModifier: ref(ids.modifier, 'modifier', 1),
    bakedMesh: ref(ids.bakedMesh, 'mesh', 1),
    persistence: 'bake',
    digestBefore: kAfter,
    digestAfter: kAfter,
    revisions: { [ids.target]: 3, [ids.bakedMesh]: 1 },
    counts: { ...COUNTS },
    bounds: { ...AFTER_BOUNDS },
    stack: [],
  }
  const moveGeometry = geometry({
    volume: 2,
    xMax: -0.5,
    digest: geoMove,
    cutterX: 1.5,
    modifier_count: 0,
    modifier_types: [],
  })
  const cutterReturn = {
    moveGeometry,
    afterGeometry: structuredClone(moveGeometry),
    targetObs: {
      target: ref(ids.target, 'object', 3),
      digest: kAfter,
      revisions: { [ids.target]: 3, [ids.bakedMesh]: 1 },
      counts: { ...COUNTS },
      bounds: { ...AFTER_BOUNDS },
    },
    cutterObs: {
      target: ref(ids.cutter, 'object', 3),
      digest: kCutter,
      revisions: { [ids.cutter]: 3, [ids.cutterMesh]: 1 },
      counts: { ...COUNTS },
    },
    frozen: true,
    cutterRetained: true,
  }
  const versions = {
    target: { created: 1, afterBoolean: 2, afterBake: 3, afterCutterReturn: 3 },
    modifier: { afterBoolean: 1, beforeBake: 1, afterBake: 'deleted' },
    cutter: { created: 1, afterSubMove: 2, afterReturn: 3 },
    bakedMesh: { afterBake: 1 },
  }
  const digests = {
    geometryBefore: geoBefore,
    geometryAfterMove: geoMove,
    geometryAfterBakeAndReturn: geoMove,
    kernelBefore: kBefore,
    kernelAfterMove: kAfter,
    kernelAfterBake: kAfter,
    kernelAfterReturn: kAfter,
    cutterAfterReturn: kCutter,
  }
  const recovery = {
    cutterReturnedX: 1.5,
    cutterPresent: true,
    cutterRevision: 3,
    cutterDigest: kCutter,
    targetFrozenDigest: kAfter,
    targetFrozenRevisions: { [ids.target]: 3, [ids.bakedMesh]: 1 },
    targetGeometryDigest: geoMove,
    targetVolume: 2,
    targetXMax: -0.5,
    cutterRestored: true,
    frozen: true,
  }
  const grants = {
    grant,
    ok: true,
    scope: 'exclusive',
    revoked: [grant],
    denied: {
      unauthorized: 'scope_required',
      afterRevoke: 'scope_required',
      delete: 'scope_required',
    },
  }
  const checks = Object.fromEntries(JOINT_CHECKS.map((key) => [key, true]))
  const report: Json = {
    target,
    mode: '73',
    run,
    packageSHA256: PKG,
    permissionMode: target === 'web' ? 'danger-full-access' : 'read-only',
    rolloutSlices: [...SLICES],
    phase: 'finished',
    stage: 'finished',
    uiVerified: false,
    modelSteps: 0,
    preStepGuard: true,
    preStepRejected: 1,
    correctPreset: true,
    tools: {
      blenderOp: true,
      blenderPy: true,
      blenderSession: true,
      blenderInspect: true,
      subagent: false,
      runCode: true,
    },
    live: true,
    coupled: true,
    hostTag,
    sessionId,
    instanceId,
    gatewayTag,
    blender: [4, 2, 23],
    blenderPid: 4242,
    background: false,
    bridgeBound: true,
    extensionSha256: EXT,
    doctor: true,
    doctorKind: 'ok',
    doctorCalls: 1,
    scene: hex('scene-' + target + run),
    toolEvents,
    events: [],
    checks,
    errors: [],
    disposed: true,
    released: true,
    releaseExpected: target === 'web',
    testProcessStopped: true,
    done: true,
    error: null,
    parentId: ids.parent,
    gatewayListed: true,
    localSpawn: true,
    preStart: { linked: false, role: 'subagent' },
    started: true,
    detail: {
      local: true,
      root: true,
      published: true,
      callerLinked: true,
      role: 'subagent',
      originalSession: true,
      distinct: true,
      depth: 1,
      profile: target,
    },
    activated: true,
    childListed: true,
    inStep: true,
    readyStatusChecks: 2,
    stableCycleMs: 1500,
    childAttached: true,
    pair,
    pairPrepared: true,
    booleanLive: true,
    booleanAdd,
    observeBeforeOk: true,
    observeBefore,
    unauthorizedDenied: true,
    grantAttempted: true,
    write,
    dependencyStale: true,
    realUpdate: true,
    observeAfter,
    deniedAfterRevoke: true,
    deleteDenied: true,
    recheckUnchanged: true,
    recheck,
    baked: true,
    bake,
    frozen: true,
    cutterRetained: true,
    cutterRestored: true,
    cutterReturn,
    versions,
    digests,
    recovery,
    grants,
    jointDone: true,
    ended: true,
    removed: true,
    closed: true,
    baseDone: true,
  }
  const callbacks: Json = {}
  const last = (stage: string) =>
    Math.max(...toolEvents.filter((event) => event.stage === stage).map((event) => event.seq))
  for (const kind of [
    'prepare-pair',
    'boolean-add',
    'observe-before',
    'unauthorized',
    'precheck',
    'grant',
    'write',
    'observe-after',
    'revoke',
    'denied',
    'delete-denied',
    'recheck',
    'bake',
  ])
    callbacks[kind] = last(kind)
  for (const kind of ['cutter-return', 'observe-frozen', 'cutter-observe'])
    callbacks[kind] = last('cutter-observe')
  const eventBase = (kind: string, role: string) => {
    const isMain = role === 'main'
    return {
      kind,
      seq: report.events.length + 1,
      actor: isMain ? mainActor : subActor,
      callerSession: isMain ? mainActor : subActor,
      role: isMain ? 'main' : 'subagent',
      host: hostTag,
      session: sessionTag,
      instance: instanceTag,
      gateway: gatewayTag,
    }
  }
  const addEvent = (kind: string, role: string, payload: Json) => {
    const base = { ...eventBase(kind, role), ...payload, callback: callbacks[kind] }
    const bytes = JSON.stringify(base)
    report.events.push({
      ...base,
      sha256: sha(bytes),
      evidence: 'event-' + base.seq + '-' + kind + '.json',
    })
  }
  addEvent('prepare-pair', 'main', {
    target: pair.target,
    target_mesh: pair.target_mesh,
    cutter: pair.cutter,
    cutter_mesh: pair.cutter_mesh,
    target_name: pair.target_name,
    cutter_name: pair.cutter_name,
    target_faces: pair.target_faces,
    cutter_faces: pair.cutter_faces,
    cutter_x: pair.cutter_x,
  })
  addEvent('boolean-add', 'main', booleanAdd)
  addEvent('observe-before', 'main', observeBefore)
  addEvent('unauthorized', 'subagent', {
    resource: 'KernelCutter',
    x: 0.5,
    code: 'scope_required',
    ok: false,
  })
  addEvent('precheck', 'main', { geometry: observeBefore.geometry })
  addEvent('grant', 'main', { to: subActor, grant, ok: true, scope: 'exclusive' })
  addEvent('write', 'subagent', write)
  addEvent('observe-after', 'main', { ...observeAfter, geometry: write.geometry })
  addEvent('revoke', 'main', { grant, ok: true, revoked: [grant] })
  addEvent('denied', 'subagent', {
    resource: 'KernelCutter',
    x: 1.5,
    code: 'scope_required',
    ok: false,
  })
  addEvent('delete-denied', 'subagent', {
    resource: 'KernelTarget',
    code: 'scope_required',
    ok: false,
  })
  addEvent('recheck', 'main', recheck)
  addEvent('bake', 'main', bake)
  addEvent('cutter-return', 'main', {
    geometry: cutterReturn.moveGeometry,
    afterGeometry: cutterReturn.afterGeometry,
  })
  addEvent('observe-frozen', 'main', cutterReturn.targetObs)
  addEvent('cutter-observe', 'main', cutterReturn.cutterObs)
  return wrapSummary(target, '73', run, port, report, true)
}

function wrapSummary(
  target: string,
  mode: string,
  run: string,
  port: number,
  report: Json,
  closed: boolean,
) {
  const common = {
    target,
    mode,
    run,
    hostVersion: HOST,
    packageSHA256: PKG,
    permissionMode: report.permissionMode,
    rolloutSlices: [...SLICES],
    gateway: target === 'web' ? { port, closed } : { port },
    checks: report.checks,
    errors: [],
    passed: true,
    report,
  }
  if (target === 'web') return common
  return {
    ...common,
    electron: ELECTRON,
    node: NODE,
    officialSourceCommit: COMMIT,
    summary: {
      target,
      mode,
      run,
      hostVersion: HOST,
      electron: ELECTRON,
      node: NODE,
      permissionMode: report.permissionMode,
      keyringIsolated: true,
      visibleWindow: false,
      modelRequest: false,
      stage: 'done',
      loopback: true,
      ready: true,
      stopped: true,
      result: report,
    },
  }
}

function buildPtcSummary(target: string, run: string) {
  const ids = idsFor(target, 'ptc')
  const port = target === 'web' ? 51002 : 52002
  const instanceId = ids.instance
  const sessionId = 'user-gui:' + instanceId
  const hostTag = tag('host-' + target)
  const gatewayTag = tag(hostTag + '|' + port + '|' + instanceId)
  const baseDigest = hex('ptc-base')
  const added = hex('ptc-added')
  const set = hex('ptc-set')
  const specs: Array<[string, string, Json?]> = [
    ['gateway', 'blender_session'],
    ['ready', 'blender_session'],
    ['ready', 'blender_session'],
    ['doctor', 'blender_session'],
    ['attach-owner', 'blender_session'],
    ['ptc-410', 'blender_py'],
    ...PTC_OPS.map(
      (op, i) =>
        ['ptc-410', 'blender_op', { op, persistence: PTC_PERSIST[i], receiptOk: true }] as [
          string,
          string,
          Json,
        ],
    ),
  ]
  const toolEvents = makeToolEvents(target, 'ptc', specs)
  const refs = {
    initial: ref(ids.ptcObject, 'object', 1),
    target2: ref(ids.ptcObject, 'object', 2),
    mod1: ref(ids.ptcModifier, 'modifier', 1),
    target3: ref(ids.ptcObject, 'object', 3),
    mod2: ref(ids.ptcModifier, 'modifier', 2),
    target4: ref(ids.ptcObject, 'object', 4),
    bakedModifier: ref(ids.ptcModifier, 'modifier', 2),
    bakedMesh: ref(ids.ptcBaked, 'mesh', 1),
  }
  const targetRefs = [
    refs.initial,
    refs.target2,
    refs.target3,
    refs.target3,
    refs.target4,
    refs.target4,
  ]
  const digests = [baseDigest, added, set, set, set, set]
  const revisions = [
    { [ids.ptcObject]: 1, [ids.ptcMesh]: 1 },
    { [ids.ptcObject]: 2, [ids.ptcMesh]: 1, [ids.ptcModifier]: 1 },
    { [ids.ptcObject]: 3, [ids.ptcMesh]: 1, [ids.ptcModifier]: 2 },
    { [ids.ptcObject]: 3, [ids.ptcMesh]: 1, [ids.ptcModifier]: 2 },
    { [ids.ptcObject]: 4, [ids.ptcBaked]: 1 },
    { [ids.ptcObject]: 4, [ids.ptcBaked]: 1 },
  ]
  const renderedSamples: Json = {}
  const receiptSizes: Json[] = []
  for (let i = 0; i < PTC_OPS.length; i += 1) {
    const text = JSON.stringify({
      version: 1,
      ok: true,
      op: PTC_OPS[i],
      persistence: PTC_PERSIST[i],
      failure: null,
      targets: [targetRefs[i]],
      affected: i === 1 || i === 2 || i === 4 ? [targetRefs[i]] : [],
      observations: [
        {
          target: targetRefs[i],
          view: PTC_VIEWS[i],
          digest: digests[i],
          coverage: 'complete',
          revisions: revisions[i],
        },
      ],
      artifacts: [{ id: 'obs-' + ids.ptcObject, reference: digests[i] }],
    })
    renderedSamples[i + 1 + '-' + PTC_OPS[i]] = text
    receiptSizes.push({
      op: PTC_OPS[i],
      renderedBytes: Buffer.byteLength(text, 'utf8'),
      valueBytes: 200,
    })
    if (toolEvents[6 + i].tool !== 'blender_op') throw Error('bad synthetic event order')
    toolEvents[6 + i].renderedText = text
    toolEvents[6 + i].renderedJson = JSON.parse(text)
    toolEvents[6 + i].renderedBytes = Buffer.byteLength(text, 'utf8')
    toolEvents[6 + i].receiptOk = true
    toolEvents[6 + i].persistence = PTC_PERSIST[i]
  }
  const ptc410 = {
    base: {
      object: refs.initial,
      mesh: ref(ids.ptcMesh, 'mesh', 1),
      object_name: 'PtcBevelBase',
      mesh_name: 'PtcBevelBaseMesh',
      base_faces: 6,
      base_vertices: 8,
    },
    faceSequence: [6, 54, 98, 98],
    allFaces: [6, 54, 98, 98, 98, 98],
    observedFaces: 98,
    baseAfterFaces: 98,
    refs,
    digests: {
      added,
      set,
      observed: set,
      baked: set,
      baseAfter: set,
    },
    persistence: { add: 'keep_live', bake: 'bake' },
    stackAfterBake: [],
    receiptSizes,
    renderedSamples,
  }
  const checks = Object.fromEntries(PTC_CHECKS.map((key) => [key, true]))
  const report: Json = {
    target,
    mode: '410',
    run,
    packageSHA256: PKG,
    permissionMode: target === 'web' ? 'danger-full-access' : 'read-only',
    rolloutSlices: [...SLICES],
    phase: 'finished',
    stage: 'ptc-410',
    uiVerified: false,
    modelSteps: 0,
    preStepGuard: true,
    preStepRejected: 1,
    correctPreset: true,
    tools: {
      blenderOp: true,
      blenderPy: true,
      blenderSession: true,
      blenderInspect: true,
      subagent: false,
      runCode: true,
    },
    live: true,
    coupled: true,
    hostTag,
    sessionId,
    instanceId,
    gatewayTag,
    blender: [4, 2, 23],
    blenderPid: 4243,
    background: false,
    bridgeBound: true,
    extensionSha256: EXT,
    doctor: true,
    doctorKind: 'ok',
    doctorCalls: 1,
    scene: hex('scene-' + target + run),
    toolEvents,
    events: [],
    checks,
    errors: [],
    disposed: true,
    released: target === 'web' ? true : null,
    releaseExpected: target === 'web',
    testProcessStopped: true,
    done: true,
    error: null,
    parentId: ids.parent,
    gatewayListed: true,
    readyStatusChecks: 2,
    stableCycleMs: 1500,
    ptc: { outerOk: true, text: '' },
    ptc410,
    faceSequence: [6, 54, 98, 98],
    baseDone: true,
  }
  return wrapSummary(target, '410', run, port, report, true)
}

function mutate(base: Json, change: (summary: Json) => void, reseal = false) {
  const summary = structuredClone(base)
  change(summary)
  const report = summary.report
  if (reseal && Array.isArray(report.events)) {
    for (const event of report.events) {
      const { sha256: _old, evidence: _file, ...rest } = event
      event.sha256 = sha(JSON.stringify(rest))
    }
  }
  summary.checks = report.checks
  if (summary.target === 'desktop') summary.summary.result = report
  return summary
}

function tempRoot(label: string) {
  const dir = path.join(ARTIFACT_ROOT, label + '-' + Date.now() + '-' + Math.random())
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function writeSummary(root: string, run: string, target: string, summary: Json) {
  const dir = path.join(root, run)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, target + '-summary.json')
  fs.writeFileSync(file, JSON.stringify(summary))
  return file
}

function expectReject(summary: Json, target = 'web', run = 'synth-w73') {
  expect(() => verifySummary(target, run, JSON.stringify(summary))).toThrow()
}

describe('7.3 real multi-agent product evidence verifier (synthetic regression, not joint acceptance)', () => {
  const webJoint = buildJointSummary('web', 'synth-w73')
  const webPtc = buildPtcSummary('web', 'synth-w410')
  const desktopJoint = buildJointSummary('desktop', 'synth-d73')
  const desktopPtc = buildPtcSummary('desktop', 'synth-d410')

  it('accepts an internally consistent constructed pair for each endpoint (verifier arithmetic only)', () => {
    for (const [target, joint, ptc] of [
      ['web', webJoint, webPtc],
      ['desktop', desktopJoint, desktopPtc],
    ] as const) {
      const jointRun = joint.run
      const ptcRun = ptc.run
      const report = verifySummary(target, jointRun, JSON.stringify(joint))
      expect(report.mode).toBe('73')
      expect(report.sourceSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(report.events.hashesRecomputed).toBe(16)
      const ptcReport = verifySummary(target, ptcRun, JSON.stringify(ptc))
      expect(ptcReport.mode).toBe('410')
      expect(ptcReport.ptc410.faceSequence).toEqual([6, 54, 98, 98])
    }
  })

  it('rejects missing evidence, invalid roots and wrong run sets', () => {
    const root = tempRoot('missing')
    expect(() => verifyTarget('web', { root, runs: ['synth-w73', 'synth-w410'] })).toThrow(
      /missing-summary/,
    )
    writeSummary(root, 'synth-w73', 'web', webJoint)
    expect(() => verifyTarget('web', { root, runs: ['synth-w73', 'synth-w410'] })).toThrow(
      /missing-summary/,
    )
    expect(() =>
      verifyTarget('web', { root: path.join(root, 'absent'), runs: ['a', 'b'] }),
    ).toThrow(/evidence-root/)
    expect(() => verifyTarget('web', { root, runs: ['synth-w73', 'synth-w73'] })).toThrow(
      /run-list/,
    )
  })

  it('rejects a summary from the other endpoint in either direction', () => {
    const root = tempRoot('cross-end')
    writeSummary(root, 'synth-w73', 'web', desktopJoint)
    writeSummary(root, 'synth-w410', 'web', desktopPtc)
    expect(() => verifyTarget('web', { root, runs: ['synth-w73', 'synth-w410'] })).toThrow(
      /summary-target/,
    )
    const wrongFile = tempRoot('cross-file')
    writeSummary(wrongFile, 'synth-w73', 'web', desktopJoint)
    writeSummary(wrongFile, 'synth-w410', 'web', webPtc)
    expect(() =>
      verifyTarget('web', { root: wrongFile, runs: ['synth-w73', 'synth-w410'] }),
    ).toThrow(/summary-target|web-summary-shape/)
  })

  it('rejects summary status, cross-run package/extension and mode mismatches', () => {
    expectReject(mutate(webJoint, (s) => (s.passed = false)))
    expectReject(mutate(webJoint, (s) => (s.errors = ['x'])))
    expectReject(mutate(webJoint, (s) => (s.report.checks.doctor = false)))
    const root = tempRoot('cross-run')
    const changedPackage = mutate(webPtc, (s) => {
      s.packageSHA256 = hex('other')
      s.report.packageSHA256 = hex('other')
    })
    writeSummary(root, 'synth-w73', 'web', webJoint)
    writeSummary(root, 'synth-w410', 'web', changedPackage)
    expect(() => verifyTarget('web', { root, runs: ['synth-w73', 'synth-w410'] })).toThrow(
      /cross-package/,
    )
    const changedExt = mutate(webPtc, (s) => (s.report.extensionSha256 = hex('other-ext')))
    const root2 = tempRoot('cross-run-ext')
    writeSummary(root2, 'synth-w73', 'web', webJoint)
    writeSummary(root2, 'synth-w410', 'web', changedExt)
    expect(() => verifyTarget('web', { root: root2, runs: ['synth-w73', 'synth-w410'] })).toThrow(
      /cross-extension/,
    )
    const root3 = tempRoot('modes')
    writeSummary(root3, 'synth-w73', 'web', webJoint)
    writeSummary(
      root3,
      'synth-w73b',
      'web',
      mutate(webJoint, (s) => {
        s.run = 'synth-w73b'
        s.report.run = 'synth-w73b'
      }),
    )
    expect(() => verifyTarget('web', { root: root3, runs: ['synth-w73', 'synth-w73b'] })).toThrow(
      /run-mode-set/,
    )
  })

  it('rejects forged, missing or reordered event hashes and payloads', () => {
    expectReject(mutate(webJoint, (s) => (s.report.events[0].sha256 = hex('forged'))))
    expectReject(mutate(webJoint, (s) => s.report.events.pop()))
    expectReject(mutate(webJoint, (s) => s.report.events.reverse()))
    expectReject(
      mutate(
        webJoint,
        (s) => {
          s.report.events[3].actor = s.report.events[0].actor
        },
        true,
      ),
    )
    expectReject(
      mutate(
        webJoint,
        (s) => {
          s.report.events[13].callback = 1
        },
        true,
      ),
    )
  })

  it('rejects actor, profile, grant and revocation changes even when events are resealed', () => {
    expectReject(
      mutate(webJoint, (s) => {
        s.report.toolEvents.find((e: Json) => e.stage === 'prepare-pair').role = 'subagent'
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.toolEvents.find((e: Json) => e.stage === 'unauthorized').code = 'session_in_use'
      }),
    )
    expectReject(
      mutate(
        webJoint,
        (s) => {
          s.report.grants.scope = 'object:KernelTarget'
        },
        true,
      ),
    )
    expectReject(
      mutate(
        webJoint,
        (s) => {
          s.report.grants.revoked = []
          s.report.events[8].revoked = []
        },
        true,
      ),
    )
    expectReject(
      mutate(
        webJoint,
        (s) => {
          s.report.events[9].code = 'session_in_use'
        },
        true,
      ),
    )
    expectReject(
      mutate(
        webJoint,
        (s) => {
          s.report.events[10].code = 'owner_required'
        },
        true,
      ),
    )
  })

  it('rejects lost dependency staleness, unchanged cutter revisions and broken write geometry', () => {
    expectReject(
      mutate(webJoint, (s) => {
        s.report.observeAfter.digest = s.report.observeBefore.digest
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.observeAfter.revisions[s.report.pair.cutter.id] = 1
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.observeAfter.changedDependencyIds = []
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.recheck.digest = s.report.observeBefore.digest
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.write.geometry.volume = 6
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.observeBefore.geometry.cutterX = 0.5
      }),
    )
  })

  it('rejects a bake that changes the digest, keeps a stack or fails to freeze the target', () => {
    expectReject(mutate(webJoint, (s) => (s.report.bake.digestAfter = hex('different-bake'))))
    expectReject(mutate(webJoint, (s) => (s.report.bake.stack = [{ type: 'BOOLEAN' }])))
    expectReject(mutate(webJoint, (s) => (s.report.bake.persistence = 'keep_live')))
    expectReject(
      mutate(webJoint, (s) => {
        s.report.cutterReturn.targetObs.digest = hex('not-frozen')
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.cutterReturn.targetObs.revisions[s.report.pair.cutter.id] = 3
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.cutterReturn.targetObs.target.revision = 2
      }),
    )
  })

  it('rejects cutter loss, stale cutter observation and wrong recovered cutter state', () => {
    expectReject(
      mutate(webJoint, (s) => {
        s.report.cutterReturn.afterGeometry.cutter_present = false
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.cutterReturn.afterGeometry.cutterX = 0.5
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.cutterReturn.cutterObs.digest = s.report.write.geometry.digest
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.cutterReturn.cutterObs.target.revision = 2
      }),
    )
    expectReject(
      mutate(webJoint, (s) => {
        s.report.recovery.targetVolume = 6
      }),
    )
  })

  it('rejects doctor, inference, release, scene, version and identity violations', () => {
    expectReject(mutate(webJoint, (s) => (s.report.doctorCalls = 2)))
    expectReject(mutate(webJoint, (s) => (s.report.doctorKind = 'not-reported')))
    expectReject(
      mutate(webJoint, (s) => {
        const dup = { ...s.report.toolEvents[4], seq: 5 }
        s.report.toolEvents.splice(5, 0, dup)
      }),
    )
    expectReject(mutate(webJoint, (s) => (s.report.modelSteps = 1)))
    expectReject(mutate(webJoint, (s) => (s.report.preStepRejected = 0)))
    expectReject(mutate(webJoint, (s) => (s.report.released = false)))
    expectReject(mutate(webJoint, (s) => (s.report.scene = 'not-a-hash')))
    expectReject(mutate(webJoint, (s) => (s.report.blender = [4, 3, 0])))
    expectReject(mutate(webJoint, (s) => (s.report.sessionId = 'user-gui:other')))
    expectReject(mutate(webJoint, (s) => (s.report.gatewayTag = hex('other-gateway').slice(0, 16))))
    const desktopHidden = mutate(desktopJoint, (s) => {
      s.summary.visibleWindow = true
      s.report.uiVerified = true
    })
    expectReject(desktopHidden, 'desktop', 'synth-d73')
    const desktopModel = mutate(desktopJoint, (s) => {
      s.summary.modelRequest = true
    })
    expectReject(desktopModel, 'desktop', 'synth-d73')
  })

  it('rejects 4.10 PTC receipt, face sequence, digest and version tampering', () => {
    expectReject(mutate(webPtc, (s) => (s.report.ptc410.faceSequence = [6, 54, 98, 54])))
    expectReject(mutate(webPtc, (s) => s.report.ptc410.receiptSizes.pop()))
    expectReject(
      mutate(webPtc, (s) => {
        s.report.ptc410.renderedSamples['1-modeling_observe'] += ' '
      }),
    )
    expectReject(
      mutate(webPtc, (s) => (s.report.ptc410.digests.added = s.report.ptc410.digests.set)),
    )
    expectReject(mutate(webPtc, (s) => (s.report.ptc410.persistence.add = 'bake')))
    expectReject(mutate(webPtc, (s) => (s.report.ptc410.refs.target2.revision = 1)))
    expectReject(
      mutate(webPtc, (s) => {
        s.report.toolEvents.find((e: Json) => e.tool === 'blender_op').receiptOk = false
      }),
    )
    expectReject(mutate(webPtc, (s) => (s.report.released = false)))
    expectReject(
      mutate(desktopPtc, (s) => (s.summary.modelRequest = true)),
      'desktop',
      'synth-d410',
    )
  })

  it('verifies a consistent pair from disk and exits 3 for missing, wrong-end or altered input', () => {
    const root = tempRoot('cli')
    writeSummary(root, 'synth-w73', 'web', webJoint)
    writeSummary(root, 'synth-w410', 'web', webPtc)
    const ok = spawnSync(
      process.execPath,
      [SCRIPT, '--verify', 'web', root, 'synth-w73', 'synth-w410'],
      { encoding: 'utf8', windowsHide: true },
    )
    expect(ok.status, ok.stderr).toBe(0)
    const parsed = JSON.parse(ok.stdout)
    expect(parsed.ok).toBe(true)
    expect(parsed.target).toBe('web')
    expect(parsed.joint.run).toBe('synth-w73')
    expect(parsed.ptc410.run).toBe('synth-w410')
    expect(parsed.joint.sourceSha256).toBe(
      sha(fs.readFileSync(path.join(root, 'synth-w73', 'web-summary.json'))),
    )

    const missingRoot = tempRoot('cli-missing')
    const missing = spawnSync(
      process.execPath,
      [SCRIPT, '--verify', 'web', missingRoot, 'synth-w73', 'synth-w410'],
      { encoding: 'utf8', windowsHide: true },
    )
    expect(missing.status).toBe(3)
    expect(missing.stderr).toMatch(/missing-summary/)

    const wrongRoot = tempRoot('cli-wrong-end')
    writeSummary(wrongRoot, 'synth-w73', 'web', desktopJoint)
    writeSummary(wrongRoot, 'synth-w410', 'web', desktopPtc)
    const wrong = spawnSync(
      process.execPath,
      [SCRIPT, '--verify', 'web', wrongRoot, 'synth-w73', 'synth-w410'],
      { encoding: 'utf8', windowsHide: true },
    )
    expect(wrong.status).toBe(3)
    expect(wrong.stderr).toMatch(/summary-target/)

    const alteredRoot = tempRoot('cli-altered')
    writeSummary(
      alteredRoot,
      'synth-w73',
      'web',
      mutate(webJoint, (s) => (s.report.frozen = false)),
    )
    writeSummary(alteredRoot, 'synth-w410', 'web', webPtc)
    const altered = spawnSync(
      process.execPath,
      [SCRIPT, '--verify', 'web', alteredRoot, 'synth-w73', 'synth-w410'],
      { encoding: 'utf8', windowsHide: true },
    )
    expect(altered.status).toBe(3)
  })
})
