#!/usr/bin/env node
// Read-only verifier for task 7.3 real multi-agent product evidence.
// It consumes only retained redacted summary JSON. It never launches a host, GUI,
// Blender or model request. A constructed fixture can exercise this verifier but
// never counts as joint Web/Desktop acceptance.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const TARGETS = new Set(['web', 'desktop'])
const BLENDER = [4, 2, 23]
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
const JOINT_FLAGS = [
  'pairPrepared',
  'booleanLive',
  'observeBeforeOk',
  'unauthorizedDenied',
  'grantAttempted',
  'dependencyStale',
  'realUpdate',
  'deniedAfterRevoke',
  'deleteDenied',
  'recheckUnchanged',
  'baked',
  'frozen',
  'cutterRetained',
  'cutterRestored',
  'activated',
  'started',
  'childListed',
  'inStep',
  'ended',
  'removed',
  'closed',
  'localSpawn',
  'childAttached',
  'live',
  'coupled',
  'correctPreset',
]
const EVENT_KINDS = [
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
  'cutter-return',
  'observe-frozen',
  'cutter-observe',
]
const EVENT_MAIN = new Set([
  'prepare-pair',
  'boolean-add',
  'observe-before',
  'precheck',
  'grant',
  'observe-after',
  'revoke',
  'recheck',
  'bake',
  'cutter-return',
  'observe-frozen',
  'cutter-observe',
])
const EVENT_META = new Set([
  'kind',
  'seq',
  'actor',
  'callerSession',
  'role',
  'host',
  'session',
  'instance',
  'gateway',
  'callback',
  'sha256',
  'evidence',
])
const JOINT_OP_EVENTS = [
  ['boolean-add', 'modeling_boolean_add', 'keep_live'],
  ['observe-before', 'modeling_observe', null],
  ['observe-after', 'modeling_observe', null],
  ['recheck', 'modeling_observe', null],
  ['bake', 'modeling_modifier_bake', 'bake'],
  ['observe-frozen', 'modeling_observe', null],
  ['cutter-observe', 'modeling_observe', null],
]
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

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const tag = (value) => sha256(String(value)).slice(0, 16)
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isInt = (value) => Number.isInteger(value)
const isHex = (value, length) =>
  typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value)
const isUuid = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const isRun = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{1,54}$/.test(value)
const isInstance = (value) =>
  typeof value === 'string' && (/^[0-9a-f]{32}$/i.test(value) || isUuid(value))
const isCode = (value) =>
  value === null || (typeof value === 'string' && /^[a-z][a-z0-9_]{1,80}$/.test(value))
const isSemver = (value) =>
  typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[0-9a-z.]+)?$/i.test(value)
const same = (left, right) => isDeepStrictEqual(left, right)

function need(condition, code) {
  if (!condition) {
    const error = new Error(code)
    error.code = code
    throw error
  }
}

function needRef(value, kind, revision, code, id) {
  need(isRecord(value), code)
  need(isUuid(value.id), code)
  need(value.kind === kind && value.revision === revision && value.generation === 0, code)
  if (id !== undefined) need(value.id === id, code)
}

function verifyDesktopShell(parsed, report) {
  need(isRecord(parsed.summary), 'desktop-summary-shape')
  const shell = parsed.summary
  need(
    shell.target === 'desktop' &&
      shell.mode === parsed.mode &&
      shell.run === parsed.run &&
      shell.hostVersion === parsed.hostVersion,
    'desktop-fields',
  )
  need(isSemver(parsed.electron) && shell.electron === parsed.electron, 'desktop-fields')
  need(isSemver(parsed.node) && shell.node === parsed.node, 'desktop-fields')
  need(isHex(parsed.officialSourceCommit, 40), 'desktop-fields')
  need(shell.permissionMode === parsed.permissionMode, 'desktop-fields')
  need(
    shell.stage === 'done' &&
      shell.loopback === true &&
      shell.ready === true &&
      shell.stopped === true &&
      !shell.failed,
    'desktop-fields',
  )
  need(shell.keyringIsolated === true, 'desktop-fields')
  need(shell.visibleWindow === false, 'visible-window-claim')
  need(shell.modelRequest === false, 'model-request-claim')
  need(same(shell.result, report), 'desktop-result')
  need(same(parsed.report, report), 'desktop-result')
}

function verifyEnvelope(target, parsed, report) {
  need(parsed.target === target && report.target === target, 'report-target')
  need(parsed.mode === '73' || parsed.mode === '410', 'summary-mode')
  need(report.mode === parsed.mode && report.run === parsed.run, 'report-envelope')
  need(
    isHex(parsed.packageSHA256, 64) && report.packageSHA256 === parsed.packageSHA256,
    'package-sha',
  )
  need(isSemver(parsed.hostVersion), 'host-version')
  need(isHex(report.extensionSha256, 64), 'extension-sha')
  need(
    typeof parsed.permissionMode === 'string' &&
      parsed.permissionMode.length > 0 &&
      report.permissionMode === parsed.permissionMode,
    'permission-mode',
  )
  need(
    Array.isArray(parsed.rolloutSlices) &&
      parsed.rolloutSlices.length > 0 &&
      parsed.rolloutSlices.every((slice) => typeof slice === 'string' && slice.length > 0) &&
      new Set(parsed.rolloutSlices).size === parsed.rolloutSlices.length &&
      same(report.rolloutSlices, parsed.rolloutSlices),
    'rollout-slices',
  )
  need(parsed.rolloutSlices.includes('4.10'), 'rollout-slices')
  need(
    isRecord(parsed.gateway) &&
      isInt(parsed.gateway.port) &&
      parsed.gateway.port > 0 &&
      parsed.gateway.port < 65536,
    'gateway-port',
  )
  if (target === 'web') {
    need(parsed.gateway.closed === true, 'gateway-closed')
    need(!('summary' in parsed), 'web-summary-shape')
  }
}

function verifyReportCore(target, parsed, report) {
  need(report.phase === 'finished', 'report-phase')
  need(report.stage === (report.mode === '73' ? 'finished' : 'ptc-410'), 'report-phase')
  need(report.done === true && report.baseDone === true, 'report-done')
  need(report.error === null, 'report-error')
  need(report.uiVerified === false, 'ui-claim')
  need(report.modelSteps === 0, 'no-inference')
  need(
    report.preStepGuard === true && isInt(report.preStepRejected) && report.preStepRejected >= 1,
    'pre-step',
  )
  need(report.correctPreset === true, 'preset')
  need(report.live === true && report.coupled === true && isUuid(report.parentId), 'identity')
  need(report.gatewayListed === true, 'identity')
  need(isRecord(report.tools), 'tools')
  for (const key of ['blenderOp', 'blenderPy', 'blenderSession', 'blenderInspect', 'runCode']) {
    need(report.tools[key] === true, 'tools')
  }
  need(typeof report.tools.subagent === 'boolean', 'tools')
  need(isHex(report.hostTag, 16), 'host-tag')
  need(isHex(report.gatewayTag, 16), 'gateway-tag')
  need(isInstance(report.instanceId), 'identity')
  need(report.sessionId === 'user-gui:' + report.instanceId, 'session-binding')
  need(same(report.blender, BLENDER), 'blender-version')
  need(isInt(report.blenderPid) && report.blenderPid > 0, 'bridge')
  need(report.background === false && report.bridgeBound === true, 'bridge')
  need(isHex(report.scene, 64), 'scene')
  need(report.doctor === true && report.doctorKind === 'ok', 'doctor-kind')
  need(report.doctorCalls === 1, 'doctor-once')
  need(report.testProcessStopped === true, 'process-stopped')
  need(report.disposed === true, 'disposed')
  need(typeof report.releaseExpected === 'boolean', 'released')
  if (report.releaseExpected) need(report.released === true, 'released')
  if (report.mode === '73') need(report.released === true, 'released')
  if (report.mode === '410' && !report.releaseExpected) need(report.released === null, 'released')
  need(isInt(report.readyStatusChecks) && report.readyStatusChecks >= 2, 'ready-checks')
  need(isInt(report.stableCycleMs) && report.stableCycleMs > 0, 'ready-checks')
  need(isRecord(report.checks), 'checks')
  for (const value of Object.values(report.checks)) need(value === true, 'checks')
  need(same(parsed.checks, report.checks), 'checks')
  need(Array.isArray(report.errors) && report.errors.length === 0, 'summary-errors')
  const expectedGatewayTag = tag(
    String(report.hostTag) + '|' + parsed.gateway.port + '|' + report.instanceId,
  )
  need(report.gatewayTag === expectedGatewayTag, 'gateway-tag')
  need(Array.isArray(report.toolEvents) && report.toolEvents.length > 0, 'tool-events')
  need(Array.isArray(report.events), 'events-missing')
}

function expectedToolProfile(mode, readyCount) {
  const ready = Array.from({ length: readyCount }, () => ['ready', 'blender_session', 'main'])
  if (mode === '410') {
    return [
      ['gateway', 'blender_session', 'main'],
      ...ready,
      ['doctor', 'blender_session', 'main'],
      ['attach-owner', 'blender_session', 'main'],
      ['ptc-410', 'blender_py', 'main'],
      ...PTC_OPS.map(() => ['ptc-410', 'blender_op', 'main']),
    ]
  }
  return [
    ['gateway', 'blender_session', 'main'],
    ['child-list', 'blender_session', 'subagent'],
    ...ready,
    ['doctor', 'blender_session', 'main'],
    ['attach-owner', 'blender_session', 'main'],
    ['attach-child', 'blender_session', 'subagent'],
    ['prepare-pair', 'blender_py', 'main'],
    ['boolean-add', 'blender_op', 'main'],
    ['observe-before', 'blender_py', 'main'],
    ['observe-before', 'blender_op', 'main'],
    ['unauthorized', 'blender_py', 'subagent'],
    ['precheck', 'blender_py', 'main'],
    ['grant', 'blender_session', 'main'],
    ['write', 'blender_py', 'subagent'],
    ['observe-after', 'blender_op', 'main'],
    ['revoke', 'blender_session', 'main'],
    ['denied', 'blender_py', 'subagent'],
    ['delete-denied', 'blender_py', 'subagent'],
    ['recheck', 'blender_py', 'main'],
    ['recheck', 'blender_op', 'main'],
    ['bake', 'blender_op', 'main'],
    ['cutter-return', 'blender_py', 'main'],
    ['after-return', 'blender_py', 'main'],
    ['observe-frozen', 'blender_op', 'main'],
    ['cutter-observe', 'blender_op', 'main'],
    ['cleanup', 'blender_session', 'subagent'],
    ['cleanup', 'blender_session', 'main'],
  ]
}

function verifyToolEventSchema(event, index, report, mainActor) {
  need(isRecord(event), 'tool-event-shape')
  need(event.seq === index + 1, 'tool-event-seq')
  need(
    ['blender_session', 'blender_py', 'blender_op', 'blender_inspect'].includes(event.tool),
    'tool-event-shape',
  )
  need(typeof event.stage === 'string' && event.stage.length > 0, 'tool-event-shape')
  need(event.role === 'main' || event.role === 'subagent', 'tool-event-role')
  need(event.agentMatch === (event.role === 'main' ? 'parent' : 'child'), 'tool-event-role')
  need(isHex(event.sourceTag, 16) && event.callerSessionTag === event.sourceTag, 'tool-event-role')
  need(event.callerOriginal === true, 'tool-event-original')
  need(event.hostTag === report.hostTag, 'tool-event-host')
  need(event.ok === true, 'tool-event-ok')
  need(
    [event.valueBytes, event.contentBytes, event.renderedBytes].every((n) => isInt(n) && n > 0),
    'tool-event-bytes',
  )
  if (event.role === 'main') need(event.sourceTag === mainActor, 'actor-binding')
  else need(event.sourceTag !== mainActor, 'actor-binding')
  if (event.tool === 'blender_op') {
    need(typeof event.op === 'string' && event.op.length > 0, 'tool-event-op')
    need(event.receiptOk === true && event.receiptVersion === 1, 'tool-event-op')
    need(event.failure === null || event.failure === undefined, 'tool-event-op')
    need(typeof event.renderedText === 'string' && event.renderedText.length > 0, 'tool-event-op')
    need(isRecord(event.renderedJson), 'tool-event-op')
    need(Buffer.byteLength(event.renderedText, 'utf8') === event.renderedBytes, 'tool-event-bytes')
    let rendered
    try {
      rendered = JSON.parse(event.renderedText)
    } catch {
      need(false, 'tool-event-op')
    }
    need(same(rendered, event.renderedJson), 'tool-event-op')
  } else {
    need(typeof event.text === 'string' && event.text.length > 0, 'tool-event-shape')
    need(isCode(event.envelopeCode) && isCode(event.code), 'tool-event-code')
  }
}

function verifyToolEvents(report) {
  const events = report.toolEvents
  const mainActor = tag(report.parentId)
  let subActor = null
  let readyCount = 0
  for (const [index, event] of events.entries()) {
    verifyToolEventSchema(event, index, report, mainActor)
    if (event.stage === 'ready') readyCount += 1
    if (event.role === 'subagent') {
      if (subActor === null) subActor = event.sourceTag
      need(event.sourceTag === subActor, 'actor-binding')
    }
  }
  need(readyCount >= 2 && readyCount === report.readyStatusChecks, 'ready-checks')
  const expected = expectedToolProfile(report.mode, readyCount)
  need(expected.length === events.length, 'tool-profile')
  for (let index = 0; index < expected.length; index += 1) {
    const [stage, tool, role] = expected[index]
    const event = events[index]
    need(event.stage === stage && event.tool === tool && event.role === role, 'tool-profile')
  }
  if (report.mode === '73') {
    need(subActor !== null, 'actor-binding')
    for (const stage of ['unauthorized', 'denied', 'delete-denied']) {
      const matched = events.filter((event) => event.stage === stage)
      need(matched.length === 1 && matched[0].code === 'scope_required', 'tool-event-code')
    }
    const write = events.find((event) => event.stage === 'write')
    need(
      write && write.code === null && write.tool === 'blender_py' && write.role === 'subagent',
      'tool-event-code',
    )
    for (const [stage, op, persistence] of JOINT_OP_EVENTS) {
      const matched = events.find((event) => event.stage === stage && event.tool === 'blender_op')
      need(
        matched && matched.op === op && (matched.persistence ?? null) === persistence,
        'tool-event-op',
      )
    }
  } else {
    const ops = events.filter((event) => event.stage === 'ptc-410' && event.tool === 'blender_op')
    need(ops.length === PTC_OPS.length, 'tool-profile')
    for (let index = 0; index < PTC_OPS.length; index += 1) {
      need(
        ops[index].op === PTC_OPS[index] && (ops[index].persistence ?? null) === PTC_PERSIST[index],
        'tool-event-op',
      )
    }
    need(
      events.filter((event) => event.stage === 'ptc-410' && event.tool === 'blender_py').length ===
        1,
      'tool-profile',
    )
  }
  return { mainActor, subActor }
}

function verifyPtc410(report) {
  for (const key of PTC_CHECKS) need(report.checks[key] === true, 'ptc410-checks')
  need(isRecord(report.ptc) && report.ptc.outerOk === true, 'ptc410-shape')
  const ptc = report.ptc410
  need(isRecord(ptc) && isRecord(ptc.base), 'ptc410-base')
  const base = ptc.base
  needRef(base.object, 'object', 1, 'ptc410-base')
  needRef(base.mesh, 'mesh', 1, 'ptc410-base')
  need(base.object_name === 'PtcBevelBase' && base.mesh_name === 'PtcBevelBaseMesh', 'ptc410-base')
  need(base.base_faces === 6 && base.base_vertices === 8, 'ptc410-base')
  const refs = ptc.refs
  need(isRecord(refs), 'ptc410-refs')
  needRef(refs.initial, 'object', 1, 'ptc410-refs', base.object.id)
  needRef(refs.target2, 'object', 2, 'ptc410-refs', base.object.id)
  needRef(refs.mod1, 'modifier', 1, 'ptc410-refs')
  needRef(refs.target3, 'object', 3, 'ptc410-refs', base.object.id)
  needRef(refs.mod2, 'modifier', 2, 'ptc410-refs', refs.mod1.id)
  needRef(refs.target4, 'object', 4, 'ptc410-refs', base.object.id)
  needRef(refs.bakedModifier, 'modifier', 2, 'ptc410-refs', refs.mod1.id)
  needRef(refs.bakedMesh, 'mesh', 1, 'ptc410-refs')
  need(refs.bakedMesh.id !== base.mesh.id && refs.bakedMesh.id !== base.object.id, 'ptc410-refs')
  const faces = [6, 54, 98, 98]
  need(same(ptc.faceSequence, faces) && same(report.faceSequence, faces), 'ptc410-faces')
  need(
    Array.isArray(ptc.allFaces) &&
      ptc.allFaces.length === 6 &&
      ptc.allFaces.every(isInt) &&
      same(ptc.allFaces.slice(0, 4), faces),
    'ptc410-faces',
  )
  need(ptc.observedFaces === 98 && ptc.baseAfterFaces === 98, 'ptc410-faces')
  const digests = ptc.digests
  need(isRecord(digests), 'ptc410-digests')
  for (const key of ['added', 'set', 'observed', 'baked', 'baseAfter']) {
    need(isHex(digests[key], 64), 'ptc410-digests')
  }
  need(
    digests.set === digests.observed &&
      digests.observed === digests.baked &&
      digests.baked === digests.baseAfter &&
      digests.added !== digests.set,
    'ptc410-digests',
  )
  need(
    same(ptc.persistence, { add: 'keep_live', bake: 'bake' }) && same(ptc.stackAfterBake, []),
    'ptc410-persistence',
  )
  const sizes = ptc.receiptSizes
  need(Array.isArray(sizes) && sizes.length === PTC_OPS.length, 'ptc410-receipts')
  const samples = ptc.renderedSamples
  need(isRecord(samples), 'ptc410-receipts')
  const keys = PTC_OPS.map((op, index) => index + 1 + '-' + op)
  for (const key of keys)
    need(typeof samples[key] === 'string' && samples[key].length > 0, 'ptc410-receipts')
  need(same(Object.keys(samples).sort(), [...keys].sort()), 'ptc410-receipts')
  const targetRefs = [
    refs.initial,
    refs.target2,
    refs.target3,
    refs.target3,
    refs.target4,
    refs.target4,
  ]
  const revisionMaps = [
    { [base.object.id]: 1, [base.mesh.id]: 1 },
    { [refs.target2.id]: 2, [base.mesh.id]: 1, [refs.mod1.id]: 1 },
    { [refs.target3.id]: 3, [base.mesh.id]: 1, [refs.mod2.id]: 2 },
    { [refs.target3.id]: 3, [base.mesh.id]: 1, [refs.mod2.id]: 2 },
    { [refs.target4.id]: 4, [refs.bakedMesh.id]: 1 },
    { [refs.target4.id]: 4, [refs.bakedMesh.id]: 1 },
  ]
  for (let index = 0; index < PTC_OPS.length; index += 1) {
    const size = sizes[index]
    need(
      isRecord(size) &&
        size.op === PTC_OPS[index] &&
        isInt(size.renderedBytes) &&
        size.renderedBytes > 0 &&
        isInt(size.valueBytes) &&
        size.valueBytes > 0,
      'ptc410-receipts',
    )
    const text = samples[keys[index]]
    need(Buffer.byteLength(text, 'utf8') === size.renderedBytes, 'ptc410-samples')
    let receipt
    try {
      receipt = JSON.parse(text)
    } catch {
      need(false, 'ptc410-samples')
    }
    need(isRecord(receipt), 'ptc410-samples')
    need(receipt.version === 1 && receipt.ok === true, 'ptc410-samples')
    need(
      receipt.op === PTC_OPS[index] && (receipt.persistence ?? null) === PTC_PERSIST[index],
      'ptc410-samples',
    )
    need(receipt.failure === null, 'ptc410-samples')
    need(Array.isArray(receipt.observations) && receipt.observations.length === 1, 'ptc410-samples')
    const obs = receipt.observations[0]
    need(
      isRecord(obs) && obs.view === PTC_VIEWS[index] && obs.coverage === 'complete',
      'ptc410-samples',
    )
    need(
      same(obs.target, targetRefs[index]) && same(obs.revisions, revisionMaps[index]),
      'ptc410-samples',
    )
    need(isHex(obs.digest, 64), 'ptc410-samples')
    if (index === 0) need(obs.digest !== digests.added, 'ptc410-digests')
    else if (index === 1) need(obs.digest === digests.added, 'ptc410-digests')
    else if (index === 2) need(obs.digest === digests.set, 'ptc410-digests')
    else if (index === 3) need(obs.digest === digests.observed, 'ptc410-digests')
    else if (index === 4) need(obs.digest === digests.baked, 'ptc410-digests')
    else need(obs.digest === digests.baseAfter, 'ptc410-digests')
  }
  return {
    faceSequence: [...faces],
    allFaces: [...ptc.allFaces],
    observedFaces: ptc.observedFaces,
    receipts: sizes.map((size) => size.op),
    digests: { ...digests },
    persistence: { ...ptc.persistence },
  }
}

function needGeometry(geometry, expected, code) {
  need(isRecord(geometry), code)
  need(isHex(geometry.digest, 64), code)
  need(geometry.volume === expected.volume && geometry.xMax === expected.xMax, code)
  need(geometry.cutterX === expected.cutterX, code)
  need(geometry.baseVertices === 8 && geometry.baseFaces === 6, code)
  need(Array.isArray(geometry.objects) && geometry.objects.includes('KernelTarget'), code)
  need(geometry.objects.includes('KernelCutter'), code)
  need(geometry.cutter_present === expected.cutterPresent, code)
  need(geometry.modifier_count === expected.modifierCount, code)
  need(same(geometry.modifier_types, expected.modifierTypes), code)
}

function verifyPairAndBoolean(report) {
  const pair = report.pair
  need(isRecord(pair), 'pair-shape')
  needRef(pair.target, 'object', 1, 'pair-shape')
  needRef(pair.cutter, 'object', 1, 'pair-shape')
  needRef(pair.target_mesh, 'mesh', 1, 'pair-shape')
  needRef(pair.cutter_mesh, 'mesh', 1, 'pair-shape')
  need(
    pair.target.id !== pair.cutter.id && pair.target_mesh.id !== pair.cutter_mesh.id,
    'pair-shape',
  )
  need(pair.target_name === 'KernelTarget' && pair.cutter_name === 'KernelCutter', 'pair-shape')
  need(
    pair.target_faces === 6 &&
      pair.cutter_faces === 6 &&
      pair.target_vertices === 8 &&
      pair.cutter_vertices === 8 &&
      pair.cutter_x === 1.5,
    'pair-shape',
  )
  const ids = {
    target: pair.target.id,
    targetMesh: pair.target_mesh.id,
    cutter: pair.cutter.id,
    cutterMesh: pair.cutter_mesh.id,
  }
  const added = report.booleanAdd
  need(isRecord(added), 'boolean-shape')
  need(
    isRecord(added.target) &&
      added.target.id === ids.target &&
      added.target.kind === 'object' &&
      added.target.generation === 0 &&
      added.target.revision === pair.target.revision + 1,
    'boolean-shape',
  )
  need(
    isRecord(added.modifier) &&
      isUuid(added.modifier.id) &&
      added.modifier.kind === 'modifier' &&
      added.modifier.revision === 1 &&
      added.modifier.generation === 0,
    'boolean-shape',
  )
  ids.modifier = added.modifier.id
  need(
    isRecord(added.cutter) &&
      added.cutter.id === ids.cutter &&
      added.cutter.kind === 'object' &&
      added.cutter.revision === pair.cutter.revision,
    'boolean-shape',
  )
  need(
    added.persistence === 'keep_live' &&
      added.operation === 'difference' &&
      added.consume_cutter === false &&
      added.consumed_cutter === null,
    'boolean-shape',
  )
  need(Array.isArray(added.stack) && added.stack.length === 1, 'boolean-shape')
  const entry = added.stack[0]
  need(
    isRecord(entry) &&
      entry.index === 0 &&
      entry.id === ids.modifier &&
      entry.name === 'Boolean' &&
      entry.type === 'BOOLEAN' &&
      entry.enabled === true &&
      entry.supported === true,
    'boolean-shape',
  )
  need(
    isRecord(entry.modifier) &&
      entry.modifier.id === ids.modifier &&
      entry.modifier.kind === 'modifier' &&
      entry.modifier.revision === 1 &&
      entry.modifier.generation === 0,
    'boolean-shape',
  )
  need(
    isRecord(entry.parameters) &&
      entry.parameters.operation === 'difference' &&
      entry.parameters.solver === 'EXACT' &&
      isRecord(entry.parameters.cutter) &&
      entry.parameters.cutter.id === ids.cutter &&
      entry.parameters.cutter.revision === pair.cutter.revision,
    'boolean-shape',
  )
  need(
    isHex(added.digest, 64) && same(added.counts, COUNTS) && same(added.bounds, BEFORE_BOUNDS),
    'boolean-shape',
  )
  const revisions = {
    [ids.target]: added.target.revision,
    [ids.targetMesh]: pair.target_mesh.revision,
    [ids.modifier]: added.modifier.revision,
    [ids.cutter]: pair.cutter.revision,
    [ids.cutterMesh]: pair.cutter_mesh.revision,
  }
  need(same(added.revisions, revisions), 'boolean-shape')
  return { pair, added, ids, revisions }
}

function verifyObserveBefore(report, added, revisions) {
  const before = report.observeBefore
  need(isRecord(before), 'observe-before')
  need(same(before.target, added.target), 'observe-before')
  need(before.view === 'evaluated' && before.coverage === 'complete', 'observe-before')
  need(isHex(before.digest, 64) && before.digest === added.digest, 'observe-before')
  need(
    same(before.counts, COUNTS) &&
      same(before.bounds, BEFORE_BOUNDS) &&
      same(before.revisions, revisions),
    'observe-before',
  )
  needGeometry(
    before.geometry,
    {
      volume: 6,
      xMax: 0.5,
      cutterX: 1.5,
      cutterPresent: true,
      modifierCount: 1,
      modifierTypes: ['BOOLEAN'],
    },
    'observe-before',
  )
}

function verifyWrite(report, before) {
  const write = report.write
  need(isRecord(write), 'write-shape')
  need(
    isHex(write.grant, 16) &&
      write.resource === 'KernelCutter' &&
      write.x === 0.5 &&
      write.ok === true,
    'write-shape',
  )
  needGeometry(
    write.geometry,
    {
      volume: 2,
      xMax: -0.5,
      cutterX: 0.5,
      cutterPresent: true,
      modifierCount: 1,
      modifierTypes: ['BOOLEAN'],
    },
    'write-shape',
  )
  need(write.geometry.digest !== before.geometry.digest, 'write-shape')
}

function verifyObserveAfter(report, ids, revisions) {
  const after = report.observeAfter
  const before = report.observeBefore
  need(isRecord(after), 'observe-after')
  need(same(after.target, report.booleanAdd.target), 'observe-after')
  need(after.view === 'evaluated' && after.coverage === 'complete', 'observe-after')
  need(isHex(after.digest, 64) && after.digest !== before.digest, 'stale-digest')
  need(same(after.counts, COUNTS) && same(after.bounds, AFTER_BOUNDS), 'observe-after')
  need(
    same(after.beforeDigest, before.digest) && same(after.beforeRevisions, revisions),
    'observe-after',
  )
  need(isRecord(after.revisions), 'observe-after')
  need(same(Object.keys(after.revisions).sort(), Object.keys(revisions).sort()), 'observe-after')
  const allIds = [...new Set([...Object.keys(revisions), ...Object.keys(after.revisions)])].sort()
  const delta = Object.fromEntries(
    allIds.map((id) => [id, { before: revisions[id] ?? null, after: after.revisions[id] ?? null }]),
  )
  need(same(after.revisionDelta, delta), 'revision-delta')
  const changed = allIds.filter((id) => (revisions[id] ?? null) !== (after.revisions[id] ?? null))
  need(same(after.changedDependencyIds, changed) && same(changed, [ids.cutter]), 'revision-delta')
  need(
    after.revisions[ids.cutter] > revisions[ids.cutter] &&
      after.revisions[ids.target] === revisions[ids.target],
    'revision-delta',
  )
  need(after.oldStale === true, 'revision-delta')
  const recheck = report.recheck
  need(isRecord(recheck), 'recheck')
  need(
    same(recheck.geometry, report.write.geometry) &&
      recheck.digest === after.digest &&
      same(recheck.revisions, after.revisions),
    'recheck',
  )
}

function verifyBake(report, ids) {
  const bake = report.bake
  need(isRecord(bake), 'bake-shape')
  need(bake.persistence === 'bake', 'bake-shape')
  need(
    isRecord(bake.target) &&
      bake.target.id === ids.target &&
      bake.target.kind === 'object' &&
      bake.target.generation === 0 &&
      bake.target.revision === report.observeAfter.revisions[ids.target] + 1,
    'bake-shape',
  )
  need(same(bake.beforeTarget, report.observeAfter.target), 'bake-shape')
  need(
    isRecord(bake.beforeModifier) &&
      bake.beforeModifier.id === ids.modifier &&
      bake.beforeModifier.kind === 'modifier' &&
      bake.beforeModifier.revision === report.recheck.revisions[ids.modifier] &&
      bake.beforeModifier.generation === 0,
    'bake-shape',
  )
  need(same(bake.bakedModifier, bake.beforeModifier), 'bake-shape')
  need(
    isRecord(bake.bakedMesh) &&
      isUuid(bake.bakedMesh.id) &&
      bake.bakedMesh.kind === 'mesh' &&
      bake.bakedMesh.revision === 1 &&
      bake.bakedMesh.generation === 0,
    'bake-shape',
  )
  need(![ids.target, ids.targetMesh, ids.modifier].includes(bake.bakedMesh.id), 'bake-shape')
  need(same(bake.digestBefore, report.observeAfter.digest), 'bake-digest')
  need(same(bake.digestAfter, report.observeAfter.digest), 'bake-digest')
  need(
    same(bake.revisions, {
      [ids.target]: bake.target.revision,
      [bake.bakedMesh.id]: bake.bakedMesh.revision,
    }),
    'bake-shape',
  )
  need(same(bake.counts, COUNTS) && same(bake.bounds, AFTER_BOUNDS), 'bake-shape')
  need(same(bake.stack, []), 'bake-stack')
  return bake.bakedMesh.id
}

function verifyCutterReturn(report, ids, bakedMeshId) {
  const ret = report.cutterReturn
  need(isRecord(ret), 'cutter-shape')
  need(same(ret.moveGeometry, ret.afterGeometry), 'cutter-shape')
  for (const geometry of [ret.moveGeometry, ret.afterGeometry]) {
    needGeometry(
      geometry,
      {
        volume: 2,
        xMax: -0.5,
        cutterX: 1.5,
        cutterPresent: true,
        modifierCount: 0,
        modifierTypes: [],
      },
      'cutter-shape',
    )
    need(geometry.digest === report.write.geometry.digest, 'cutter-shape')
  }
  need(ret.frozen === true && ret.cutterRetained === true, 'frozen-shape')
  const targetObs = ret.targetObs
  need(isRecord(targetObs), 'frozen-shape')
  need(same(targetObs.target, report.bake.target), 'frozen-shape')
  need(targetObs.digest === report.bake.digestAfter, 'frozen-digest')
  need(same(targetObs.revisions, report.bake.revisions), 'frozen-revisions')
  need(!Object.prototype.hasOwnProperty.call(targetObs.revisions, ids.cutter), 'frozen-revisions')
  need(same(targetObs.counts, COUNTS) && same(targetObs.bounds, AFTER_BOUNDS), 'frozen-shape')
  const cutterObs = ret.cutterObs
  need(isRecord(cutterObs), 'cutter-shape')
  need(
    isRecord(cutterObs.target) &&
      cutterObs.target.id === ids.cutter &&
      cutterObs.target.kind === 'object' &&
      cutterObs.target.generation === 0 &&
      cutterObs.target.revision === report.observeAfter.revisions[ids.cutter] + 1,
    'cutter-shape',
  )
  need(isHex(cutterObs.digest, 64) && cutterObs.digest !== ret.afterGeometry.digest, 'cutter-shape')
  need(
    same(cutterObs.revisions, {
      [ids.cutter]: cutterObs.target.revision,
      [ids.cutterMesh]: report.pair.cutter_mesh.revision,
    }),
    'cutter-shape',
  )
  need(same(cutterObs.counts, COUNTS), 'cutter-shape')
  need(bakedMeshId !== ids.target && bakedMeshId !== ids.cutter, 'cutter-shape')
}

function verifyJointDerived(report, ids) {
  const bake = report.bake
  const ret = report.cutterReturn
  need(
    same(report.versions, {
      target: {
        created: report.pair.target.revision,
        afterBoolean: report.booleanAdd.target.revision,
        afterBake: bake.target.revision,
        afterCutterReturn: ret.targetObs.target.revision,
      },
      modifier: {
        afterBoolean: report.booleanAdd.modifier.revision,
        beforeBake: bake.beforeModifier.revision,
        afterBake: 'deleted',
      },
      cutter: {
        created: report.pair.cutter.revision,
        afterSubMove: report.observeAfter.revisions[ids.cutter],
        afterReturn: ret.cutterObs.target.revision,
      },
      bakedMesh: { afterBake: bake.bakedMesh.revision },
    }),
    'versions',
  )
  const digests = {
    geometryBefore: report.observeBefore.geometry.digest,
    geometryAfterMove: report.write.geometry.digest,
    geometryAfterBakeAndReturn: ret.afterGeometry.digest,
    kernelBefore: report.observeBefore.digest,
    kernelAfterMove: report.observeAfter.digest,
    kernelAfterBake: bake.digestAfter,
    kernelAfterReturn: ret.targetObs.digest,
    cutterAfterReturn: ret.cutterObs.digest,
  }
  need(same(report.digests, digests), 'digests')
  for (const value of Object.values(digests)) need(isHex(value, 64), 'digests')
  need(digests.kernelBefore !== digests.kernelAfterMove, 'digests')
  need(
    digests.kernelAfterMove === digests.kernelAfterBake &&
      digests.kernelAfterBake === digests.kernelAfterReturn,
    'digests',
  )
  need(
    digests.geometryBefore !== digests.geometryAfterMove &&
      digests.geometryAfterMove === digests.geometryAfterBakeAndReturn,
    'digests',
  )
  need(digests.cutterAfterReturn !== digests.kernelAfterReturn, 'digests')
  const recovery = {
    cutterReturnedX: ret.afterGeometry.cutterX,
    cutterPresent: ret.afterGeometry.cutter_present,
    cutterRevision: ret.cutterObs.target.revision,
    cutterDigest: ret.cutterObs.digest,
    targetFrozenDigest: ret.targetObs.digest,
    targetFrozenRevisions: ret.targetObs.revisions,
    targetGeometryDigest: ret.afterGeometry.digest,
    targetVolume: ret.afterGeometry.volume,
    targetXMax: ret.afterGeometry.xMax,
    cutterRestored: true,
    frozen: true,
  }
  need(same(report.recovery, recovery), 'recovery')
  need(
    recovery.cutterReturnedX === 1.5 &&
      recovery.cutterPresent === true &&
      recovery.targetVolume === 2 &&
      recovery.targetXMax === -0.5 &&
      recovery.cutterRestored === true &&
      recovery.frozen === true,
    'recovery',
  )
}

function verifyGrants(report) {
  const grants = report.grants
  need(isRecord(grants), 'grants')
  need(isHex(grants.grant, 16) && grants.ok === true && grants.scope === 'exclusive', 'grants')
  need(
    Array.isArray(grants.revoked) &&
      grants.revoked.length === 1 &&
      grants.revoked[0] === grants.grant,
    'grants',
  )
  need(
    same(grants.denied, {
      unauthorized: 'scope_required',
      afterRevoke: 'scope_required',
      delete: 'scope_required',
    }),
    'grants',
  )
  need(report.write.grant === grants.grant, 'grant-link')
}

function jointEventPayload(kind, report, subActor) {
  const pair = report.pair
  const ret = report.cutterReturn
  switch (kind) {
    case 'prepare-pair':
      return {
        target: pair.target,
        target_mesh: pair.target_mesh,
        cutter: pair.cutter,
        cutter_mesh: pair.cutter_mesh,
        target_name: pair.target_name,
        cutter_name: pair.cutter_name,
        target_faces: pair.target_faces,
        cutter_faces: pair.cutter_faces,
        cutter_x: pair.cutter_x,
      }
    case 'boolean-add':
      return report.booleanAdd
    case 'observe-before':
      return report.observeBefore
    case 'unauthorized':
      return { resource: 'KernelCutter', x: 0.5, code: 'scope_required', ok: false }
    case 'precheck':
      return { geometry: report.observeBefore.geometry }
    case 'grant':
      return { to: subActor, grant: report.grants.grant, ok: true, scope: 'exclusive' }
    case 'write':
      return report.write
    case 'observe-after':
      return { ...report.observeAfter, geometry: report.write.geometry }
    case 'revoke':
      return { grant: report.grants.grant, ok: true, revoked: report.grants.revoked }
    case 'denied':
      return { resource: 'KernelCutter', x: 1.5, code: 'scope_required', ok: false }
    case 'delete-denied':
      return { resource: 'KernelTarget', code: 'scope_required', ok: false }
    case 'recheck':
      return report.recheck
    case 'bake':
      return report.bake
    case 'cutter-return':
      return { geometry: ret.moveGeometry, afterGeometry: ret.afterGeometry }
    case 'observe-frozen':
      return ret.targetObs
    default:
      return ret.cutterObs
  }
}

function eventPayload(event) {
  return Object.fromEntries(Object.entries(event).filter(([key]) => !EVENT_META.has(key)))
}

function verifyJointEvents(report, toolEvents, mainActor, subActor) {
  need(report.events.length === EVENT_KINDS.length, 'events-count')
  const last = (stage) =>
    Math.max(...toolEvents.filter((event) => event.stage === stage).map((event) => event.seq))
  const callbacks = Object.fromEntries(EVENT_KINDS.map((kind) => [kind, last(kind)]))
  for (const kind of ['cutter-return', 'observe-frozen', 'cutter-observe']) {
    callbacks[kind] = last('cutter-observe')
  }
  const expected = {
    host: report.hostTag,
    session: tag(report.sessionId),
    instance: tag(report.instanceId),
    gateway: report.gatewayTag,
  }
  const seenFiles = new Set()
  const seenHashes = new Set()
  for (let index = 0; index < EVENT_KINDS.length; index += 1) {
    const kind = EVENT_KINDS[index]
    const event = report.events[index]
    need(isRecord(event), 'event-shape')
    need(event.kind === kind && event.seq === index + 1, 'event-order')
    const isMain = EVENT_MAIN.has(kind)
    const actor = isMain ? mainActor : subActor
    need(event.actor === actor && event.callerSession === actor, 'event-actor')
    need(event.role === (isMain ? 'main' : 'subagent'), 'event-role')
    need(
      event.host === expected.host &&
        event.session === expected.session &&
        event.instance === expected.instance &&
        event.gateway === expected.gateway,
      'event-identity',
    )
    need(event.callback === callbacks[kind], 'event-callback')
    need(event.evidence === 'event-' + event.seq + '-' + kind + '.json', 'event-evidence')
    need(isHex(event.sha256, 64), 'event-hash')
    need(!seenFiles.has(event.evidence) && !seenHashes.has(event.sha256), 'event-evidence')
    seenFiles.add(event.evidence)
    seenHashes.add(event.sha256)
    const { sha256: claimed, evidence: _file, ...hashed } = event
    need(sha256(Buffer.from(JSON.stringify(hashed), 'utf8')) === claimed, 'event-hash')
    need(same(eventPayload(event), jointEventPayload(kind, report, subActor)), 'event-payload')
  }
}

function verifyJoint(target, report) {
  for (const flag of JOINT_FLAGS) need(report[flag] === true, 'joint-flag')
  need(report.jointDone === true, 'joint-flag')
  for (const key of JOINT_CHECKS) need(report.checks[key] === true, 'joint-checks')
  need(report.preStart?.linked === false && report.preStart?.role === 'subagent', 'activation')
  const detail = report.detail
  need(
    isRecord(detail) &&
      detail.local === true &&
      detail.root === true &&
      detail.published === true &&
      detail.callerLinked === true &&
      detail.originalSession === true &&
      detail.distinct === true &&
      detail.role === 'subagent' &&
      detail.depth === 1 &&
      detail.profile === target,
    'activation',
  )
  const { added, ids, revisions } = verifyPairAndBoolean(report)
  verifyObserveBefore(report, added, revisions)
  verifyWrite(report, report.observeBefore)
  verifyObserveAfter(report, ids, revisions)
  const bakedMeshId = verifyBake(report, ids)
  verifyCutterReturn(report, ids, bakedMeshId)
  verifyJointDerived(report, ids)
  verifyGrants(report)
  const { mainActor, subActor } = verifyToolEvents(report)
  verifyJointEvents(report, report.toolEvents, mainActor, subActor)
  return {
    events: { count: report.events.length, hashesRecomputed: report.events.length },
    subActor,
    pair: {
      target: report.pair.target,
      cutter: report.pair.cutter,
      targetFaces: report.pair.target_faces,
      cutterFaces: report.pair.cutter_faces,
      cutterX: report.pair.cutter_x,
    },
    boolean: {
      persistence: report.booleanAdd.persistence,
      operation: report.booleanAdd.operation,
      consumeCutter: report.booleanAdd.consume_cutter,
      modifier: report.booleanAdd.modifier,
    },
    grants: {
      grant: report.grants.grant,
      scope: report.grants.scope,
      revoked: report.grants.revoked,
      denied: report.grants.denied,
    },
    versions: report.versions,
    digests: report.digests,
    recovery: report.recovery,
    geometry: {
      before: report.observeBefore.geometry,
      afterMove: report.write.geometry,
      afterReturn: report.cutterReturn.afterGeometry,
    },
  }
}

function factsOf(target, parsed, report, bytes, toolActors, extra) {
  const facts = {
    target,
    mode: parsed.mode,
    run: parsed.run,
    sourceSha256: sha256(bytes),
    hostVersion: parsed.hostVersion,
    packageSHA256: parsed.packageSHA256,
    extensionSha256: report.extensionSha256,
    permissionMode: parsed.permissionMode,
    rolloutSlices: [...parsed.rolloutSlices],
    scene: report.scene,
    blender: [...report.blender],
    gateway: {
      port: parsed.gateway.port,
      closed: target === 'web' ? parsed.gateway.closed : null,
      stopped: target === 'desktop' ? parsed.summary.stopped : null,
    },
    doctor: { kind: report.doctorKind, calls: report.doctorCalls },
    modelSteps: report.modelSteps,
    preStepRejected: report.preStepRejected,
    uiVerified: report.uiVerified,
    release: { expected: report.releaseExpected, released: report.released },
    hostTag: report.hostTag,
    gatewayTag: report.gatewayTag,
    sessionTag: tag(report.sessionId),
    instanceTag: tag(report.instanceId),
    mainActor: toolActors.mainActor,
    subActor: toolActors.subActor,
    toolEvents: report.toolEvents.length,
    checks: report.checks,
    events: { count: report.events.length, hashesRecomputed: report.events.length },
    ...extra,
  }
  if (target === 'desktop') {
    facts.electron = parsed.electron
    facts.node = parsed.node
    facts.officialSourceCommit = parsed.officialSourceCommit
    facts.desktop = {
      visibleWindow: parsed.summary.visibleWindow,
      modelRequest: parsed.summary.modelRequest,
      keyringIsolated: parsed.summary.keyringIsolated,
      loopback: parsed.summary.loopback,
      ready: parsed.summary.ready,
      stopped: parsed.summary.stopped,
    }
  }
  return facts
}

export function verifySummary(target, run, raw) {
  need(TARGETS.has(target), 'target')
  need(isRun(run), 'run-id')
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8')
  let parsed
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    need(false, 'summary-json')
  }
  need(isRecord(parsed), 'summary-shape')
  need(parsed.target === target, 'summary-target')
  need(parsed.mode === '73' || parsed.mode === '410', 'summary-mode')
  need(parsed.run === run, 'summary-run')
  need(parsed.passed === true, 'summary-passed')
  need(Array.isArray(parsed.errors) && parsed.errors.length === 0, 'summary-errors')
  const report = parsed.report
  need(isRecord(report), 'report-missing')
  if (target === 'desktop') verifyDesktopShell(parsed, report)
  else need(!('summary' in parsed), 'web-summary-shape')
  verifyEnvelope(target, parsed, report)
  verifyReportCore(target, parsed, report)
  if (parsed.mode === '410') {
    const { mainActor, subActor } = verifyToolEvents(report)
    need(report.events.length === 0, 'events-count')
    const ptc410 = verifyPtc410(report)
    return factsOf(target, parsed, report, bytes, { mainActor, subActor }, { ptc410 })
  }
  const joint = verifyJoint(target, report)
  return factsOf(
    target,
    parsed,
    report,
    bytes,
    { mainActor: tag(report.parentId), subActor: joint.subActor },
    joint,
  )
}

export function verifyTarget(target, options) {
  need(TARGETS.has(target), 'target')
  need(
    isRecord(options) && typeof options.root === 'string' && options.root.length > 0,
    'evidence-root',
  )
  const root = path.resolve(options.root)
  let rootStat
  try {
    rootStat = fs.lstatSync(root)
  } catch {
    need(false, 'evidence-root')
  }
  need(rootStat.isDirectory(), 'evidence-root')
  const runs = options.runs
  need(
    Array.isArray(runs) && runs.length === 2 && runs.every(isRun) && runs[0] !== runs[1],
    'run-list',
  )
  const realRoot = fs.realpathSync(root)
  const facts = []
  for (const run of runs) {
    const file = path.join(root, run, target + '-summary.json')
    let stat
    try {
      stat = fs.lstatSync(file)
    } catch {
      need(false, 'missing-summary')
    }
    need(stat.isFile(), 'missing-summary')
    const realFile = fs.realpathSync(file)
    need(realFile.startsWith(realRoot + path.sep), 'missing-summary')
    facts.push(verifySummary(target, run, fs.readFileSync(file)))
  }
  const joint = facts.find((item) => item.mode === '73')
  const ptc = facts.find((item) => item.mode === '410')
  need(joint && ptc, 'run-mode-set')
  need(joint.packageSHA256 === ptc.packageSHA256, 'cross-package')
  need(joint.extensionSha256 === ptc.extensionSha256, 'cross-extension')
  need(joint.hostVersion === ptc.hostVersion, 'cross-host')
  need(joint.permissionMode === ptc.permissionMode, 'cross-mode')
  need(same(joint.rolloutSlices, ptc.rolloutSlices), 'cross-slices')
  need(
    joint.gateway.port !== ptc.gateway.port && joint.gatewayTag !== ptc.gatewayTag,
    'cross-gateway',
  )
  need(joint.sessionTag !== ptc.sessionTag && joint.scene !== ptc.scene, 'cross-run-identity')
  if (target === 'desktop') {
    need(
      joint.electron === ptc.electron &&
        joint.node === ptc.node &&
        joint.officialSourceCommit === ptc.officialSourceCommit,
      'cross-desktop',
    )
  }
  return { ok: true, target, joint, ptc410: ptc }
}

function main() {
  const [command, target, root, ...runs] = process.argv.slice(2)
  need(command === '--verify' && TARGETS.has(target) && root && runs.length === 2, 'usage')
  const result = verifyTarget(target, { root, runs })
  console.log(JSON.stringify(result))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    const code = error?.code || error?.message || 'blocked'
    console.error('multi-agent product evidence blocked: ' + code)
    process.exitCode = 3
  }
}
