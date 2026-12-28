/**
 * 5.10 GN dual-end retained evidence verifier regression.
 *
 * The fixtures below are redacted, structurally trimmed copies of the retained
 * Web `g29c-web` and Desktop `g29d-desktop` summaries. Absolute paths were
 * replaced (`<redacted>` / `probe.blend`) and host session/instance/parent
 * identifiers were replaced with deterministic synthetic equivalents (derived
 * tags recomputed). Resource IDs, revisions, observations, receipts and
 * failure codes are retained. The Desktop fixture omits the duplicated
 * `summary.result` copy and reconstructs it as the same report object on load.
 *
 * The original summaries had SHA-256
 *   web:     7bc191f9e8635f97456dcee1a2819cfb7bcfc226306a31a465ba19ac1d15f3a5
 *   desktop: 4e195e81d9c8ef608ca03ecdab6f1174142401a4e594586c872f8b189bedcd81
 *
 * This test is self-contained: it never reads an external evidence path,
 * launches a host or Blender, retries, or accepts a Web pass as Desktop
 * acceptance. Both ends are verified separately and as one same-package pair.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import { pkgPath } from '../../../helpers/pkg.js'

type Json = Record<string, any>
type GnTarget = 'web' | 'desktop'

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const hex = (seed: string) => sha256(seed)

const BUNDLED_EXTENSION_SHA256 = sha256(
  fs.readFileSync(pkgPath('blender', 'addon', 'dsh_blender_bridge.zip')),
)
const EXPECTED_PACKAGE_SHA256 = 'b8c0daea87e2931f51027ef923297dc490693a2998e2185fb663bb0299461d97'
const EXPECTED_EXTENSION_SHA256 = 'babe3356e430f73c1b34b5550df3f602b34ea05e89cde0d1d007e5a90dde35e4'
const EXPECTED_HOST_VERSION = '0.4.0-alpha.2'
const EXPECTED_BLENDER = [4, 2, 23]
const EXPECTED_SLICES = [
  '2.1',
  '2.2',
  '2.3',
  '2.8',
  '2.9',
  '4.1',
  '4.2',
  '3.6',
  '3.7',
  '4.9',
  '4.10',
  '5.10',
]
const EXPECTED_RUNS: Record<GnTarget, string> = {
  web: 'g29c-web',
  desktop: 'g29d-desktop',
}
const GN_ACTIONS = [
  'modeling_gn_catalog',
  'modeling_gn_inspect',
  'modeling_gn_sample',
  'modeling_gn_create',
  'modeling_gn_add',
  'modeling_gn_property',
  'modeling_gn_default',
  'modeling_gn_connect',
  'modeling_gn_expose',
  'modeling_gn_attach',
  'modeling_gn_value',
]
const EXPECTED_CHECKS = [
  'bridgeBound',
  'doctor',
  'doctorOnce',
  'attached',
  'gnScenario',
  'gnReceiptField',
  'gnPyBaseAdoptOnly',
  'gnInstanceSamples',
  'gnNegativeDenials',
  'gnRevisions',
  'rolloutConfigured',
  'noInference',
  'preStepRejected',
]
const EXPECTED_OPS = [
  'modeling_gn_catalog',
  'modeling_gn_catalog',
  'modeling_gn_create',
  'modeling_gn_add',
  'modeling_gn_inspect',
  'modeling_gn_add',
  'modeling_gn_inspect',
  'modeling_gn_add',
  'modeling_gn_inspect',
  'modeling_gn_inspect',
  'modeling_gn_inspect',
  'modeling_gn_property',
  'modeling_gn_default',
  'modeling_gn_default',
  'modeling_gn_default',
  'modeling_gn_default',
  'modeling_gn_inspect',
  'modeling_gn_inspect',
  'modeling_gn_expose',
  'modeling_gn_expose',
  'modeling_gn_inspect',
  'modeling_gn_inspect',
  'modeling_gn_inspect',
  'modeling_gn_connect',
  'modeling_gn_connect',
  'modeling_gn_connect',
  'modeling_gn_inspect',
  'modeling_gn_inspect',
  'modeling_gn_sample',
  'modeling_gn_attach',
  'modeling_gn_sample',
  'modeling_gn_property',
  'modeling_gn_default',
  'modeling_gn_sample',
  'modeling_gn_default',
  'modeling_gn_value',
  'modeling_gn_default',
  'modeling_gn_sample',
  'modeling_gn_value',
  'modeling_gn_value',
  'modeling_gn_inspect',
  'modeling_gn_value',
  'modeling_gn_inspect',
  'modeling_gn_sample',
  'modeling_gn_sample',
]
const EXPECTED_ACTION_COUNTS: Record<string, number> = {
  modeling_gn_catalog: 2,
  modeling_gn_inspect: 14,
  modeling_gn_sample: 6,
  modeling_gn_create: 1,
  modeling_gn_add: 3,
  modeling_gn_property: 2,
  modeling_gn_default: 7,
  modeling_gn_connect: 3,
  modeling_gn_expose: 2,
  modeling_gn_attach: 1,
  modeling_gn_value: 4,
}
const EXPECTED_NODES = {
  grid: 'n1',
  setpos: 'n2',
  math: 'n3',
  all: ['group_input', 'group_output', 'n1', 'n2', 'n3'],
}
const EXPECTED_PORTS = {
  gridVX: 'Vertices X',
  gridVY: 'Vertices Y',
  gridSizeX: 'Size X',
  gridSizeY: 'Size Y',
  gridMesh: 'Mesh',
  setposGeomIn: 'Geometry',
  setposGeomOut: 'Geometry',
  outGeom: 'Socket_0',
  inSpan: 'Socket_1',
  mathValue: 'Value',
}
const EXPECTED_CONTROLS = {
  geometry: {
    identifier: 'Socket_0',
    bpy_identifier: 'Socket_0',
    name: 'Geometry',
    socket_type: 'NodeSocketGeometry',
    direction: 'OUTPUT',
    default_value: null,
    min_value: null,
    max_value: null,
  },
  span: {
    identifier: 'Socket_1',
    bpy_identifier: 'Socket_1',
    name: 'Span',
    socket_type: 'NodeSocketFloat',
    direction: 'INPUT',
    default_value: 2,
    min_value: 0.5,
    max_value: 12,
  },
  readback: { host: 2.5, peer: 5 },
}
const DIGESTS = {
  base: '8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a',
  host: '64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9',
  peer: '9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1',
}
const EXPECTED_FAILURE_CODES: Record<string, string> = {
  sharedScope: 'scope_forbidden',
  inputIsLinked: 'input_is_linked',
  outOfRangeValue: 'out_of_range',
  outOfRangeDefault: 'out_of_range',
  staleValue: 'modeling_revision_conflict',
  staleInspect: 'modeling_revision_conflict',
}
const PINNED: Record<GnTarget, Json> = {
  web: {
    scene: '37737de154286a8a076feb65e68b88c1cd26d783a1222ccede9f99dc920d544c',
    treeId: 'e888a799-f8b2-402c-9de0-a73a66ce78b0',
    hostObjectId: 'd4306b4d-b3d6-4aed-b1f0-907446e611ac',
    hostMeshId: 'f4eb7734-7f03-4625-8015-8fc0b2ef934a',
    hostModifierId: '77c4b8d6-b211-45b4-8e1a-ab4efafd1883',
    peerObjectId: '2a5ac7b8-676c-476e-8a71-9498d87a13af',
    peerMeshId: '3dffff67-41d8-4921-9cdf-56174d92142c',
    peerModifierId: '9ce48e7e-16f0-4efd-bbd5-83858da201a9',
    gatewayPort: 1878,
    permissionMode: 'danger-full-access',
    pyBytes: 1827,
    releaseExpected: true,
    released: true,
    gatewayClosed: true,
    hostLog: 'runs/g29c-web/web.log',
    resultFile: 'runs/g29c-web/result.json',
  },
  desktop: {
    scene: '22324f012b97788c0be2216c92768897fb393cd2e6cddd51c70495b34921e9a0',
    treeId: '3be6fb77-36c5-4512-b597-a52bf1af780c',
    hostObjectId: '77f28801-059c-4bba-b6b7-08bd70aef0d8',
    hostMeshId: '8ce4159b-f3c1-4590-8640-11877c1aef32',
    hostModifierId: 'f7a8a0a3-1624-4e0e-b33c-be0586c3792b',
    peerObjectId: '981e3201-c142-4a69-a3c7-f9eab337172f',
    peerMeshId: '3cf3e12e-e476-4e1e-b462-980c54041283',
    peerModifierId: '673bbdc8-9a78-432d-8dce-167a5580cf73',
    gatewayPort: 8070,
    permissionMode: 'read-only',
    pyBytes: 1831,
    releaseExpected: false,
    released: null,
    gatewayClosed: null,
    desktopLog: 'runs/g29d-desktop/desktop.log',
    resultFile: 'runs/g29d-desktop/result.json',
  },
}

const REAL_WEB_SUMMARY_JSON = String.raw`{"target":"web","mode":"gn","run":"g29c-web","hostVersion":"0.4.0-alpha.2","packageSHA256":"b8c0daea87e2931f51027ef923297dc490693a2998e2185fb663bb0299461d97","tgz":{"path":"<redacted>","bytes":4122631},"permissionMode":"danger-full-access","rolloutSlices":["2.1","2.2","2.3","2.8","2.9","4.1","4.2","3.6","3.7","4.9","4.10","5.10"],"runRoot":"runs/g29c-web","trial":"trials/g29c-web","gateway":{"port":1878,"closed":true},"hostLog":"runs/g29c-web/web.log","resultFile":"runs/g29c-web/result.json","checks":{"bridgeBound":true,"doctor":true,"doctorOnce":true,"attached":true,"gnScenario":true,"gnReceiptField":true,"gnPyBaseAdoptOnly":true,"gnInstanceSamples":true,"gnNegativeDenials":true,"gnRevisions":true,"rolloutConfigured":true,"noInference":true,"preStepRejected":true},"errors":[],"passed":true,"report":{"target":"web","mode":"gn","run":"g29c-web","packageSHA256":"b8c0daea87e2931f51027ef923297dc490693a2998e2185fb663bb0299461d97","permissionMode":"danger-full-access","rolloutSlices":["2.1","2.2","2.3","2.8","2.9","4.1","4.2","3.6","3.7","4.9","4.10","5.10"],"phase":"finished","stage":"ptc-gn","modelSteps":0,"preStepGuard":true,"preStepRejected":1,"correctPreset":true,"tools":{"blenderOp":true,"blenderPy":true,"blenderSession":true,"blenderInspect":true,"subagent":false,"runCode":true},"live":true,"coupled":true,"hostTag":"00000000000000a1","sessionId":"user-gui:000000000000000000000000000000a1","instanceId":"000000000000000000000000000000a1","gatewayTag":"3534bf517b1b80d9","blender":[4,2,23],"blenderPid":12572,"background":false,"bridgeBound":true,"extensionSha256":"babe3356e430f73c1b34b5550df3f602b34ea05e89cde0d1d007e5a90dde35e4","doctor":true,"doctorKind":"ok","scene":"37737de154286a8a076feb65e68b88c1cd26d783a1222ccede9f99dc920d544c","toolEvents":[{"seq":1,"stage":"gateway","tool":"blender_session","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":216,"contentBytes":232,"renderedBytes":204,"text":"SESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":2,"stage":"ready","tool":"blender_session","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":426,"contentBytes":442,"renderedBytes":409,"text":"SESSION status\ngateway  up\naddon    disconnected · ready_instances=0\nbpy      ready\naddonError 没有 Blender addon 连接到 Gateway（应为 13 协议）；先启动 Blender 并确认扩展已连接。\nSESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":3,"stage":"ready","tool":"blender_session","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":457,"contentBytes":473,"renderedBytes":440,"text":"SESSION status\ngateway  up\naddon    connected · ready_instances=1 · instance=000000000000000000000000000000a1\nbpy      ready\naddonError addon timeout: no reply to execute_code within 2000ms (instance=000000000000000000000000000000a1)\nSESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":4,"stage":"ready","tool":"blender_session","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":347,"contentBytes":363,"renderedBytes":331,"text":"SESSION status\ngateway  up\naddon    connected · ready_instances=1 · instance=000000000000000000000000000000a1\nbpy      ready\nSESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":5,"stage":"ready","tool":"blender_session","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":347,"contentBytes":363,"renderedBytes":331,"text":"SESSION status\ngateway  up\naddon    connected · ready_instances=1 · instance=000000000000000000000000000000a1\nbpy      ready\nSESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":6,"stage":"doctor","tool":"blender_session","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":6858,"contentBytes":6874,"renderedBytes":6108,"text":"SESSION doctor · ok=true\nvirtual-gui enabled · reason=prerequisites_missing\n{\"ok\":true,\"addon\":{\"kind\":\"ok\",\"tcp\":true,\"connected\":true,\"instanceId\":\"000000000000000000000000000000a1\",\"ready_instances\":1,\"ping\":true,\"ping_ms\":37,\"roundTripMs\":80,\"summary\":\"通道健康：Gateway WebSocket + bpy 往返都通\",\"protocol\":13,\"protocol_label\":\"Gateway WebSocket (protocol 13)\",\"protocol_from\":\"gateway\",\"fix\":\"无需处理\",\"region\":{\"window\":[2560,1411],\"views\":[{\"region\":[0,130,2115,1248],\"area\":[0,130,2115,1248],\"shading\":\"SOLID\"}]},\"settings\":{\"present\":true,\"root\":\"<redacted>\",\"form\":\"drive\",\"settings_rev\":0,\"epoch\":1,\"manifest_ms\":328,\"import_ms\":0,\"loaded_modules\":0,\"stale_modules\":[],\"applied\":[\"runtime\",\"assets\",\"env\",\"diagnostics\",\"features\",\"engine\",\"capture\"],\"pending\":[],\"ignored\":[],\"failed\":[],\"blocked\":[],\"blocked_by\":{},\"manifest_mismatch\":[],\"paused_capture\":true,\"updated_at\":1798477212691}},\"readiness\":{\"gateway\":{\"live\":true},\"addon\":{\"connected\":true,\"ready_instances\":1,\"instanceId\":\"000000000000000000000000000000a1\",\"handshake_error\":null,\"kind\":null},\"bpy\":{\"ok\":true,\"error\":null},\"instanceId\":\"000000000000000000000000000000a1\",\"ready\":true},\"metrics\":{\"calls\":6,\"errors\":2,\"timeouts\":2,\"inflight\":0,\"lastCmd\":\"ping\",\"lastCmdAt\":1798477214464,\"lastOkAt\":1798477214501,\"lastError\":\"addon timeout: no reply to execute_code within 2000ms (instance=000000000000000000000000000000a1)\",\"lastDiagnosis\":null,\"views\":0,\"headlessRuns\":0,\"lastHeadlessMs\":null,\"workerStarts\":0,\"workerExecs\":0,\"lastErrorAt\":1798477210703,\"aiPausedAt\":null,\"lastCmdAgeMs\":54},\"virtualGui\":{\"platform\":\"win32\",\"provider\":\"win-hidden-desktop\",\"provider_implemented\":true,\"feature\":\"auto\",\"feature_source\":\"default:v0\",\"enabled\":true,\"preview\":false,\"hardware_gl\":false,\"ready\":false,\"needs_approval\":true,\"prerequisites\":[{\"id\":\"win-hidden-desktop-helper\",\"label\":\"Windows hidden-desktop helper\",\"check\":\"bundled dsh-blender-hidden-desktop helper is present\",\"install\":\"install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3)\",\"needsRoot\":false,\"ok\":false,\"detail\":\"hidden-desktop helper not found (checked <redacted>, <redacted>)\"},{\"id\":\"blender\",\"label\":\"Blender 4.2.10 LTS\",\"check\":\"DSH_BLENDER_EXE or auto-detected blender.exe exists\",\"install\":\"set DSH_BLENDER_EXE or install Blender 4.2.10 LTS\",\"needsRoot\":false,\"ok\":true,\"detail\":\"<redacted>\"}],\"missing\":[\"win-hidden-desktop-helper\"],\"reason\":\"prerequisites_missing\",\"fix\":\"install the missing prerequisites: Windows hidden-desktop helper (install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3))\",\"installPlans\":[{\"id\":\"win-hidden-desktop-helper\",\"label\":\"Windows hidden-desktop helper\",\"ok\":false,\"needsRoot\":false,\"supported\":false,\"oneClick\":null,\"command\":\"install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3)\",\"steps\":[{\"description\":\"install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3)\",\"command\":\"install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3)\"}],\"reason\":\"the helper ships with the 3.1 package; there is no separate installer\"},{\"id\":\"blender\",\"label\":\"Blender 4.2.10 LTS\",\"ok\":true,\"needsRoot\":false,\"supported\":false,\"oneClick\":null,\"command\":\"set DSH_BLENDER_EXE or install Blender 4.2.10 LTS\",\"steps\":[{\"description\":\"set DSH_BLENDER_EXE or install Blender 4.2.10 LTS\",\"command\":\"set DSH_BLENDER_EXE or install Blender 4.2.10 LTS\"}],\"reason\":\"install Blender 4.2.10 LTS or set DSH_BLENDER_EXE\"}]},\"vision\":{\"experimental\":true,\"docs\":[\"docs/vision-custom-backend.md\",\"<redacted>\"],\"features\":{\"dnn\":false,\"source\":\"default\",\"locked\":false},\"config\":{\"home\":{\"home\":\"<redacted>\",\"source\":\"profile\",\"requestedFrom\":\"DSH_BLENDER_PROFILE_HOME=<redacted>\",\"layout\":{\"ok\":true}},\"profile\":{\"home\":\"<redacted>\",\"source\":\"profile\",\"requestedFrom\":\"DSH_BLENDER_PROFILE_HOME=<redacted>\",\"profile\":\"web\",\"sharedRoot\":\"<redacted>\",\"legacy\":false,\"legacyPaths\":{\"userConfig\":\"<redacted>\",\"sharedConfig\":\"<redacted>\"}},\"vision\":{\"profileHome\":\"<redacted> …","envelopeCode":null,"code":null},{"seq":7,"stage":"attach-owner","tool":"blender_session","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":203,"contentBytes":219,"renderedBytes":191,"text":"SESSION attach ok\nsession=user-gui:000000000000000000000000000000a1 · kind=user-gui · status=ready · instance=000000000000000000000000000000a1 · owner=00000000-0000-4000-8000-0000000000a1","envelopeCode":null,"code":null},{"seq":8,"stage":"ptc-gn","tool":"blender_py","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":404,"contentBytes":420,"renderedBytes":353,"text":"PY ok · 56ms\nstdout: GN_BASE {\"v\":[4,2,23],\"f\":\"probe.blend\",\"o\":[\"ProbeCutter\",\"ProbeTarget\"],\"n\":2,\"a\":[\"GnHost\",[\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"object\",1,0],[\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\",\"mesh\",1,0],6,8],\"b\":[\"GnPeer\",[\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"object\",1,0],[\"3dffff67-41d8-4921-9cdf-56174d92142c\",\"mesh\",1,0],6,8]}\n","envelopeCode":null,"code":null},{"seq":9,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":5851,"contentBytes":6571,"renderedBytes":5688,"op":"modeling_gn_catalog","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["catalog","search"],"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":10,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2823,"contentBytes":3111,"renderedBytes":2660,"op":"modeling_gn_catalog","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["catalog","search"],"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":11,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2854,"contentBytes":1613,"renderedBytes":1418,"op":"modeling_gn_create","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["object_id","tree_ref","modifier_ref"],"targets":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":1,"generation":0}],"affected":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":1,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":1},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":12,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3368,"contentBytes":2011,"renderedBytes":1758,"op":"modeling_gn_add","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":1,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":2,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":2},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":13,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":1728,"contentBytes":1234,"renderedBytes":1063,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":2,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":14,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3290,"contentBytes":2095,"renderedBytes":1824,"op":"modeling_gn_add","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":2,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":3,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":3},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":15,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":1933,"contentBytes":1428,"renderedBytes":1235,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":3,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":16,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3133,"contentBytes":1946,"renderedBytes":1689,"op":"modeling_gn_add","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":3,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":4,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":4},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":17,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2098,"contentBytes":1606,"renderedBytes":1389,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":4,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":18,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2171,"contentBytes":1876,"renderedBytes":1599,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":4,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":19,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":1784,"contentBytes":1609,"renderedBytes":1358,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":4,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":20,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2657,"contentBytes":1397,"renderedBytes":1226,"op":"modeling_gn_property","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["node","property","choice"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":4,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":5,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":5},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":21,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2686,"contentBytes":1391,"renderedBytes":1222,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":5,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":6,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":6},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":22,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2686,"contentBytes":1391,"renderedBytes":1222,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":6,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":7,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":7},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":23,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2674,"contentBytes":1391,"renderedBytes":1222,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":7,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":8,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":8},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":24,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2671,"contentBytes":1391,"renderedBytes":1222,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":8,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":9,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":9},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":25,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2171,"contentBytes":1876,"renderedBytes":1599,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":9,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":26,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":1787,"contentBytes":1607,"renderedBytes":1356,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":9,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":27,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2809,"contentBytes":1541,"renderedBytes":1352,"op":"modeling_gn_expose","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["interface","seeded"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":9,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":10,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":10},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":28,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2966,"contentBytes":1554,"renderedBytes":1363,"op":"modeling_gn_expose","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["interface","seeded"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":10,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":11,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":11},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":29,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":1443,"contentBytes":1122,"renderedBytes":953,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":11,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":30,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":1406,"contentBytes":1127,"renderedBytes":956,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":11,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":31,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2025,"contentBytes":1858,"renderedBytes":1581,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":11,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":32,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2682,"contentBytes":1439,"renderedBytes":1264,"op":"modeling_gn_connect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["from","to","link"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":11,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":12,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":12},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":33,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2804,"contentBytes":1453,"renderedBytes":1278,"op":"modeling_gn_connect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["from","to","link"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":12,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":13,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":13},"digest":"00555d89df740a66b51b5fadd345f0b0d867606c32cbb390e0f6532334e0f649","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-3.5,-0.5,0],"max":[-2.5,0.5,0],"size":[1,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"00555d89df740a66b51b5fadd345f0b0d867606c32cbb390e0f6532334e0f649"}]},{"seq":34,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2791,"contentBytes":1450,"renderedBytes":1275,"op":"modeling_gn_connect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["from","to","link"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":13,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":14},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":35,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2810,"contentBytes":1886,"renderedBytes":1639,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":36,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2172,"contentBytes":1876,"renderedBytes":1599,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":37,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3779,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0}],"affected":[],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":14},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":38,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3139,"contentBytes":1722,"renderedBytes":1515,"op":"modeling_gn_attach","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree_ref","object_id","modifier_ref"],"targets":[{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":1,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0}],"affected":[{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":2,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0},{"id":"9ce48e7e-16f0-4efd-bbd5-83858da201a9","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"2a5ac7b8-676c-476e-8a71-9498d87a13af":2,"3dffff67-41d8-4921-9cdf-56174d92142c":1,"9ce48e7e-16f0-4efd-bbd5-83858da201a9":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":14},"digest":"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[2,-0.5,0],"max":[4,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"observation","reference":"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f"}]},{"seq":39,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3779,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0}],"affected":[],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":14},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":40,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":743,"contentBytes":532,"renderedBytes":445,"op":"modeling_gn_property","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"scope_forbidden","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"scope_forbidden","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":41,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":4665,"contentBytes":2195,"renderedBytes":1954,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0}],"affected":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":2,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},{"id":"9ce48e7e-16f0-4efd-bbd5-83858da201a9","kind":"modifier","revision":1,"generation":0},{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}},{"target":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"2a5ac7b8-676c-476e-8a71-9498d87a13af":2,"3dffff67-41d8-4921-9cdf-56174d92142c":1,"9ce48e7e-16f0-4efd-bbd5-83858da201a9":1,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15},"digest":"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[2,-0.5,0],"max":[4,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},{"id":"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"observation","reference":"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f"}]},{"seq":42,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3779,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":43,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":725,"contentBytes":530,"renderedBytes":443,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"input_is_linked","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"input_is_linked","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":44,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":731,"contentBytes":520,"renderedBytes":433,"op":"modeling_gn_value","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"out_of_range","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":45,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":724,"contentBytes":524,"renderedBytes":437,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"out_of_range","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":46,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3779,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":47,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2900,"contentBytes":1537,"renderedBytes":1350,"op":"modeling_gn_value","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["identifier","value","object_id","modifier_ref"],"targets":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0}],"affected":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":3,"generation":0},{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":3,"generation":0}],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":3,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":3,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":3,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15},"digest":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4.25,-0.5,0],"max":[-1.75,0.5,0],"size":[2.5,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9"}]},{"seq":48,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":2886,"contentBytes":1535,"renderedBytes":1348,"op":"modeling_gn_value","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["identifier","value","object_id","modifier_ref"],"targets":[{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":2,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0}],"affected":[{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":3,"generation":0},{"id":"9ce48e7e-16f0-4efd-bbd5-83858da201a9","kind":"modifier","revision":2,"generation":0}],"observations":[{"target":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":3,"generation":0},"view":"evaluated","revisions":{"2a5ac7b8-676c-476e-8a71-9498d87a13af":3,"3dffff67-41d8-4921-9cdf-56174d92142c":1,"9ce48e7e-16f0-4efd-bbd5-83858da201a9":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15},"digest":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[0.5,-0.5,0],"max":[5.5,0.5,0],"size":[5,1,0]},"empty":false}}],"artifacts":[{"id":"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"observation","reference":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1"}]},{"seq":49,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3080,"contentBytes":2064,"renderedBytes":1799,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":50,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":740,"contentBytes":548,"renderedBytes":461,"op":"modeling_gn_value","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"modeling_revision_conflict","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":51,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":935,"contentBytes":552,"renderedBytes":465,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"modeling_revision_conflict","gnPresent":true,"gnPlace":"domain.gn","gnKeys":["error"],"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":52,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3813,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":3,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":3,"generation":0},"view":"evaluated","revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":3,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":3,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15},"digest":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4.25,-0.5,0],"max":[-1.75,0.5,0],"size":[2.5,1,0]},"empty":false}}],"artifacts":[{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9"}]},{"seq":53,"stage":"ptc-gn","tool":"blender_op","sourceTag":"8bf0ba5bdf79ac3e","callerSessionTag":"8bf0ba5bdf79ac3e","callerOriginal":true,"role":"main","hostTag":"00000000000000a1","agentMatch":"parent","ok":true,"valueBytes":3787,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":3,"generation":0},{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[{"target":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":3,"generation":0},"view":"evaluated","revisions":{"2a5ac7b8-676c-476e-8a71-9498d87a13af":3,"3dffff67-41d8-4921-9cdf-56174d92142c":1,"9ce48e7e-16f0-4efd-bbd5-83858da201a9":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15},"digest":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[0.5,-0.5,0],"max":[5.5,0.5,0],"size":[5,1,0]},"empty":false}}],"artifacts":[{"id":"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"observation","reference":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1"}]}],"checks":{"bridgeBound":true,"doctor":true,"doctorOnce":true,"attached":true,"gnScenario":true,"gnReceiptField":true,"gnPyBaseAdoptOnly":true,"gnInstanceSamples":true,"gnNegativeDenials":true,"gnRevisions":true,"rolloutConfigured":true,"noInference":true,"preStepRejected":true},"errors":[],"disposed":true,"released":true,"releaseExpected":true,"testProcessStopped":true,"done":true,"error":null,"rolloutConfigured":true,"parentId":"00000000-0000-4000-8000-0000000000a1","gatewayListed":true,"readyStatusChecks":4,"stableCycleMs":1500,"doctorCalls":1,"ptc":{"outerOk":true,"text":"{\"ok\":true,\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"base\":{\"version\":[4,2,23],\"filepath\":\"probe.blend\",\"objects_before\":[\"ProbeCutter\",\"ProbeTarget\"],\"base_count\":2,\"host\":{\"name\":\"GnHost\",\"object\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":1,\"generation\":0},\"mesh\":{\"id\":\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\",\"kind\":\"mesh\",\"revision\":1,\"generation\":0},\"faces\":6,\"vertices\":8},\"peer\":{\"name\":\"GnPeer\",\"object\":{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":1,\"generation\":0},\"mesh\":{\"id\":\"3dffff67-41d8-4921-9cdf-56174d92142c\",\"kind\":\"mesh\",\"revision\":1,\"generation\":0},\"faces\":6,\"vertices\":8}},\"nodes\":{\"grid\":\"n1\",\"setpos\":\"n2\",\"math\":\"n3\",\"all\":[\"group_input\",\"group_output\",\"n1\",\"n2\",\"n3\"]},\"ports\":{\"gridVX\":\"Vertices X\",\"gridVY\":\"Vertices Y\",\"gridSizeX\":\"Size X\",\"gridSizeY\":\"Size Y\",\"gridMesh\":\"Mesh\",\"setposGeomIn\":\"Geometry\",\"setposGeomOut\":\"Geometry\",\"outGeom\":\"Socket_0\",\"inSpan\":\"Socket_1\",\"mathValue\":\"Value\"},\"controls\":{\"geometry\":{\"identifier\":\"Socket_0\",\"bpy_identifier\":\"Socket_0\",\"name\":\"Geometry\",\"socket_type\":\"NodeSocketGeometry\",\"direction\":\"OUTPUT\",\"default_value\":null,\"min_value\":null,\"max_value\":null},\"span\":{\"identifier\":\"Socket_1\",\"bpy_identifier\":\"Socket_1\",\"name\":\"Span\",\"socket_type\":\"NodeSocketFloat\",\"direction\":\"INPUT\",\"default_value\":2,\"min_value\":0.5,\"max_value\":12},\"readback\":{\"host\":2.5,\"peer\":5}},\"samples\":{\"baseline\":{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"modifier\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0},\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4,-0.5,0],\"max\":[-2,0.5,0],\"size\":[2,1,0]},\"controls\":{\"Socket_1\":2},\"artifact\":{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":14}},\"preDenial\":{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"modifier\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0},\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4,-0.5,0],\"max\":[-2,0.5,0],\"size\":[2,1,0]},\"controls\":{\"Socket_1\":2},\"artifact\":{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":14}},\"sharedWrite\":{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"modifier\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4,-0.5,0],\"max\":[-2,0.5,0],\"size\":[2,1,0]},\"controls\":{\"Socket_1\":2},\"artifact\":{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}},\"postFailure\":{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"modifier\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4,-0.5,0],\"max\":[-2,0.5,0],\"size\":[2,1,0]},\"controls\":{\"Socket_1\":2},\"artifact\":{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}},\"host\":{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"modifier\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":3,\"generation\":0},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"digest\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4.25,-0.5,0],\"max\":[-1.75,0.5,0],\"size\":[2.5,1,0]},\"controls\":{\"Socket_1\":2.5},\"artifact\":{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":3,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":3,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}},\"peer\":{\"target\":{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"modifier\":{\"id\":\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"digest\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[0.5,-0.5,0],\"max\":[5.5,0.5,0],\"size\":[5,1,0]},\"controls\":{\"Socket_1\":5},\"artifact\":{\"id\":\"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"observation\",\"reference\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"2a5ac7b8-676c-476e-8a71-9498d87a13af\":3,\"3dffff67-41d8-4921-9cdf-56174d92142c\":1,\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}}},\"failures\":{\"sharedScope\":{\"op\":\"modeling_gn_property\",\"code\":\"scope_forbidden\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"shared node tree write requires an explicit shared scope\",\"domainHasGn\":false,\"domainError\":null},\"inputIsLinked\":{\"op\":\"modeling_gn_default\",\"code\":\"input_is_linked\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"input socket 'Size X' (Size X) is linked\",\"domainHasGn\":false,\"domainError\":null},\"outOfRangeValue\":{\"op\":\"modeling_gn_value\",\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"Span=99.0 is out of range; legal domain: >= 0.5 and <= 12.0\",\"domainHasGn\":false,\"domainError\":null},\"outOfRangeDefault\":{\"op\":\"modeling_gn_default\",\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"Vertices X=0 is out of range; legal domain: >= 1\",\"domainHasGn\":false,\"domainError\":null},\"staleValue\":{\"op\":\"modeling_gn_value\",\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"resource revision mismatch\",\"domainHasGn\":false,\"domainError\":null},\"staleInspect\":{\"op\":\"modeling_gn_inspect\",\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"resource revision mismatch\",\"domainHasGn\":true,\"domainError\":{\"code\":\"modeling_revision_conflict\",\"expected_revision\":14,\"current_revision\":15},\"error\":{\"code\":\"modeling_revision_conflict\",\"expected_revision\":14,\"current_revision\":15}}},\"revisions\":{\"writes\":[{\"label\":\"add-GeometryNodeMeshGrid\",\"treeBefore\":1,\"treeAfter\":2},{\"label\":\"add-GeometryNodeSetPosition\",\"treeBefore\":2,\"treeAfter\":3},{\"label\":\"add-ShaderNodeMath\",\"treeBefore\":3,\"treeAfter\":4},{\"label\":\"property-multiply\",\"treeBefore\":4,\"treeAfter\":5},{\"label\":\"default-vx\",\"treeBefore\":5,\"treeAfter\":6},{\"label\":\"default-vy\",\"treeBefore\":6,\"treeAfter\":7},{\"label\":\"default-sizey\",\"treeBefore\":7,\"treeAfter\":8},{\"label\":\"default-math-value\",\"treeBefore\":8,\"treeAfter\":9},{\"label\":\"expose-geometry\",\"treeBefore\":9,\"treeAfter\":10},{\"label\":\"expose-span\",\"treeBefore\":10,\"treeAfter\":11},{\"label\":\"connect-grid-setpos\",\"treeBefore\":11,\"treeAfter\":12},{\"label\":\"connect-setpos-output\",\"treeBefore\":12,\"treeAfter\":13},{\"label\":\"connect-span-sizex\",\"treeBefore\":13,\"treeAfter\":14},{\"label\":\"default-shared\",\"treeBefore\":14,\"treeAfter\":15}],\"create\":{\"objectBefore\":1,\"objectAfter\":2,\"treeRevision\":1,\"modifierRevision\":1},\"exposeSpan\":{\"treeBefore\":10,\"treeAfter\":11,\"modifierBefore\":1,\"modifierAfter\":2},\"attach\":{\"peerBefore\":1,\"peerAfter\":2,\"treeBefore\":14,\"treeAfter\":14,\"modifierRevision\":1},\"values\":{\"host\":{\"objectBefore\":2,\"objectAfter\":3,\"modifierBefore\":2,\"modifierAfter\":3},\"peer\":{\"objectBefore\":2,\"objectAfter\":3,\"modifierBefore\":1,\"modifierAfter\":2}},\"stale\":{\"treeBeforeShared\":14,\"treeCurrent\":15,\"valueExpected\":2,\"valueCurrent\":3,\"inspectExpected\":14,\"inspectCurrent\":15},\"failures\":{\"treeRevisionStable\":true,\"postFailureDigestStable\":true,\"staleValueTargetRevision\":2,\"staleValueCurrentRevision\":3},\"final\":{\"tree\":15,\"host\":3,\"peer\":3,\"hostModifier\":3,\"peerModifier\":2,\"staleTree\":14}},\"pyPayload\":{\"baseOnly\":true,\"lines\":29,\"bytes\":1827},\"steps\":[{\"step\":\"base\",\"detail\":{\"host\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":1,\"generation\":0},\"peer\":{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":1,\"generation\":0},\"pyBytes\":1827}},{\"step\":\"catalog-grid\",\"detail\":{\"hits\":12,\"total\":14,\"hit\":\"GeometryNodeMeshGrid\"}},{\"step\":\"catalog-math\",\"detail\":{\"hits\":4,\"choices\":16}},{\"step\":\"create\",\"detail\":{\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":1,\"generation\":0},\"host\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"hostModifier\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}}},{\"step\":\"nodes\",\"detail\":{\"grid\":\"n1\",\"setpos\":\"n2\",\"math\":\"n3\",\"all\":[\"group_input\",\"group_output\",\"n1\",\"n2\",\"n3\"]}"},"ptcGn":{"ok":true,"opsCount":45,"ops":["modeling_gn_catalog","modeling_gn_catalog","modeling_gn_create","modeling_gn_add","modeling_gn_inspect","modeling_gn_add","modeling_gn_inspect","modeling_gn_add","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_property","modeling_gn_default","modeling_gn_default","modeling_gn_default","modeling_gn_default","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_expose","modeling_gn_expose","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_connect","modeling_gn_connect","modeling_gn_connect","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_sample","modeling_gn_attach","modeling_gn_sample","modeling_gn_property","modeling_gn_default","modeling_gn_sample","modeling_gn_default","modeling_gn_value","modeling_gn_default","modeling_gn_sample","modeling_gn_value","modeling_gn_value","modeling_gn_inspect","modeling_gn_value","modeling_gn_inspect","modeling_gn_sample","modeling_gn_sample"],"pyCalls":1,"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"nodes":{"grid":"n1","setpos":"n2","math":"n3","all":["group_input","group_output","n1","n2","n3"]},"ports":{"gridVX":"Vertices X","gridVY":"Vertices Y","gridSizeX":"Size X","gridSizeY":"Size Y","gridMesh":"Mesh","setposGeomIn":"Geometry","setposGeomOut":"Geometry","outGeom":"Socket_0","inSpan":"Socket_1","mathValue":"Value"},"controls":{"geometry":{"identifier":"Socket_0","bpy_identifier":"Socket_0","name":"Geometry","socket_type":"NodeSocketGeometry","direction":"OUTPUT","default_value":null,"min_value":null,"max_value":null},"span":{"identifier":"Socket_1","bpy_identifier":"Socket_1","name":"Span","socket_type":"NodeSocketFloat","direction":"INPUT","default_value":2,"min_value":0.5,"max_value":12},"readback":{"host":2.5,"peer":5}},"failures":{"sharedScope":{"op":"modeling_gn_property","code":"scope_forbidden","scene_changed":false,"recovery":"rejected_before_write","detail":"shared node tree write requires an explicit shared scope","domainHasGn":false,"domainError":null},"inputIsLinked":{"op":"modeling_gn_default","code":"input_is_linked","scene_changed":false,"recovery":"rejected_before_write","detail":"input socket 'Size X' (Size X) is linked","domainHasGn":false,"domainError":null},"outOfRangeValue":{"op":"modeling_gn_value","code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write","detail":"Span=99.0 is out of range; legal domain: >= 0.5 and <= 12.0","domainHasGn":false,"domainError":null},"outOfRangeDefault":{"op":"modeling_gn_default","code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write","detail":"Vertices X=0 is out of range; legal domain: >= 1","domainHasGn":false,"domainError":null},"staleValue":{"op":"modeling_gn_value","code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write","detail":"resource revision mismatch","domainHasGn":false,"domainError":null},"staleInspect":{"op":"modeling_gn_inspect","code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write","detail":"resource revision mismatch","domainHasGn":true,"domainError":{"code":"modeling_revision_conflict","expected_revision":14,"current_revision":15},"error":{"code":"modeling_revision_conflict","expected_revision":14,"current_revision":15}}},"samples":{"baseline":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":14}},"preDenial":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":14}},"sharedWrite":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15}},"postFailure":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15}},"host":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":3,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":3,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"digest":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4.25,-0.5,0],"max":[-1.75,0.5,0],"size":[2.5,1,0]},"controls":{"Socket_1":2.5},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":3,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":3,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15}},"peer":{"target":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":3,"generation":0},"modifier":{"id":"9ce48e7e-16f0-4efd-bbd5-83858da201a9","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"digest":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[0.5,-0.5,0],"max":[5.5,0.5,0],"size":[5,1,0]},"controls":{"Socket_1":5},"artifact":{"id":"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"observation","reference":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"2a5ac7b8-676c-476e-8a71-9498d87a13af":3,"3dffff67-41d8-4921-9cdf-56174d92142c":1,"9ce48e7e-16f0-4efd-bbd5-83858da201a9":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15}}},"pyPayload":{"baseOnly":true,"lines":29,"bytes":1827},"steps":[{"step":"base","detail":{"host":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":1,"generation":0},"peer":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":1,"generation":0},"pyBytes":1827}},{"step":"catalog-grid","detail":{"hits":12,"total":14,"hit":"GeometryNodeMeshGrid"}},{"step":"catalog-math","detail":{"hits":4,"choices":16}},{"step":"create","detail":{"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":1,"generation":0},"host":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"hostModifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0}}},{"step":"nodes","detail":{"grid":"n1","setpos":"n2","math":"n3","all":["group_input","group_output","n1","n2","n3"]}},{"step":"grid-ports","detail":{"vx":{"id":"Vertices X","handle":"n1:input:Vertices X","type":"NodeSocketInt"},"vy":{"id":"Vertices Y","handle":"n1:input:Vertices Y","type":"NodeSocketInt"},"sizeX":{"id":"Size X","handle":"n1:input:Size X","type":"NodeSocketFloatDistance"},"sizeY":{"id":"Size Y","handle":"n1:input:Size Y","type":"NodeSocketFloatDistance"},"mesh":{"id":"Mesh","handle":"n1:output:Mesh","type":"NodeSocketGeometry"}}},{"step":"math-props","detail":{"operation":"ADD","valueId":"Value","valueHandle":"n3:input:Value"}},{"step":"defaults","detail":{"grid":{"vx":3,"vy":2,"sizeY":1},"math":{"operation":"MULTIPLY","value":2}}},{"step":"expose","detail":{"geometry":{"identifier":"Socket_0","bpy_identifier":"Socket_0","name":"Geometry","socket_type":"NodeSocketGeometry","direction":"OUTPUT","default_value":null,"min_value":null,"max_value":null},"span":{"identifier":"Socket_1","bpy_identifier":"Socket_1","name":"Span","socket_type":"NodeSocketFloat","direction":"INPUT","default_value":2,"min_value":0.5,"max_value":12},"seededValue":2,"hostModifierRevision":2}},{"step":"links","detail":{"links":["group_input:output:Socket_1->n1:input:Size X","n1:output:Mesh->n2:input:Geometry","n2:output:Geometry->group_output:input:Socket_0"],"counts":{"nodes":5,"links":3,"interfaces":2,"users":1}}},{"step":"sample-baseline","detail":{"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2}}},{"step":"attach","detail":{"peer":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":2,"generation":0},"peerModifier":{"id":"9ce48e7e-16f0-4efd-bbd5-83858da201a9","kind":"modifier","revision":1,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0}}},{"step":"deny-shared","detail":{"code":"scope_forbidden","detail":"shared node tree write requires an explicit shared scope"}},{"step":"shared-allowed","detail":{"treeRevision":15}},{"step":"deny-linked","detail":{"code":"input_is_linked","detail":"input socket 'Size X' (Size X) is linked"}},{"step":"deny-range","detail":{"value":"out_of_range","default":"out_of_range"}},{"step":"values","detail":{"host":2.5,"peer":5,"treeRevision":15}},{"step":"stale-rejections","detail":{"treeBeforeShared":14,"treeCurrent":15,"valueExpected":2,"valueCurrent":3,"inspectExpected":14,"inspectCurrent":15}}],"base":{"version":[4,2,23],"filepath":"probe.blend","objects_before":["ProbeCutter","ProbeTarget"],"base_count":2,"host":{"name":"GnHost","object":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":1,"generation":0},"mesh":{"id":"f4eb7734-7f03-4625-8015-8fc0b2ef934a","kind":"mesh","revision":1,"generation":0},"base_faces":6,"base_vertices":8},"peer":{"name":"GnPeer","object":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":1,"generation":0},"mesh":{"id":"3dffff67-41d8-4921-9cdf-56174d92142c","kind":"mesh","revision":1,"generation":0},"base_faces":6,"base_vertices":8}},"revisions":{"writes":[{"label":"add-GeometryNodeMeshGrid","treeBefore":1,"treeAfter":2},{"label":"add-GeometryNodeSetPosition","treeBefore":2,"treeAfter":3},{"label":"add-ShaderNodeMath","treeBefore":3,"treeAfter":4},{"label":"property-multiply","treeBefore":4,"treeAfter":5},{"label":"default-vx","treeBefore":5,"treeAfter":6},{"label":"default-vy","treeBefore":6,"treeAfter":7},{"label":"default-sizey","treeBefore":7,"treeAfter":8},{"label":"default-math-value","treeBefore":8,"treeAfter":9},{"label":"expose-geometry","treeBefore":9,"treeAfter":10},{"label":"expose-span","treeBefore":10,"treeAfter":11},{"label":"connect-grid-setpos","treeBefore":11,"treeAfter":12},{"label":"connect-setpos-output","treeBefore":12,"treeAfter":13},{"label":"connect-span-sizex","treeBefore":13,"treeAfter":14},{"label":"default-shared","treeBefore":14,"treeAfter":15}],"create":{"objectBefore":1,"objectAfter":2,"treeRevision":1,"modifierRevision":1},"exposeSpan":{"treeBefore":10,"treeAfter":11,"modifierBefore":1,"modifierAfter":2},"attach":{"peerBefore":1,"peerAfter":2,"treeBefore":14,"treeAfter":14,"modifierRevision":1},"values":{"host":{"objectBefore":2,"objectAfter":3,"modifierBefore":2,"modifierAfter":3},"peer":{"objectBefore":2,"objectAfter":3,"modifierBefore":1,"modifierAfter":2}},"stale":{"treeBeforeShared":14,"treeCurrent":15,"valueExpected":2,"valueCurrent":3,"inspectExpected":14,"inspectCurrent":15},"failures":{"treeRevisionStable":true,"postFailureDigestStable":true,"staleValueTargetRevision":2,"staleValueCurrentRevision":3},"final":{"tree":15,"host":3,"peer":3,"hostModifier":3,"peerModifier":2,"staleTree":14}},"allSuccessHaveGn":true,"pyBaseAdoptOnly":true,"instanceSamplesDiffer":true,"negativeDenialsOk":true,"revisionsOk":true,"receiptSizes":[{"index":1,"op":"modeling_gn_catalog","renderedBytes":5688,"valueBytes":5851,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":2,"op":"modeling_gn_catalog","renderedBytes":2660,"valueBytes":2823,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":3,"op":"modeling_gn_create","renderedBytes":1418,"valueBytes":2854,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":4,"op":"modeling_gn_add","renderedBytes":1758,"valueBytes":3368,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":5,"op":"modeling_gn_inspect","renderedBytes":1063,"valueBytes":1728,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":6,"op":"modeling_gn_add","renderedBytes":1824,"valueBytes":3290,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":7,"op":"modeling_gn_inspect","renderedBytes":1235,"valueBytes":1933,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":8,"op":"modeling_gn_add","renderedBytes":1689,"valueBytes":3133,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":9,"op":"modeling_gn_inspect","renderedBytes":1389,"valueBytes":2098,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":10,"op":"modeling_gn_inspect","renderedBytes":1599,"valueBytes":2171,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":11,"op":"modeling_gn_inspect","renderedBytes":1358,"valueBytes":1784,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":12,"op":"modeling_gn_property","renderedBytes":1226,"valueBytes":2657,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":13,"op":"modeling_gn_default","renderedBytes":1222,"valueBytes":2686,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":14,"op":"modeling_gn_default","renderedBytes":1222,"valueBytes":2686,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":15,"op":"modeling_gn_default","renderedBytes":1222,"valueBytes":2674,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":16,"op":"modeling_gn_default","renderedBytes":1222,"valueBytes":2671,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":17,"op":"modeling_gn_inspect","renderedBytes":1599,"valueBytes":2171,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":18,"op":"modeling_gn_inspect","renderedBytes":1356,"valueBytes":1787,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":19,"op":"modeling_gn_expose","renderedBytes":1352,"valueBytes":2809,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":20,"op":"modeling_gn_expose","renderedBytes":1363,"valueBytes":2966,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":21,"op":"modeling_gn_inspect","renderedBytes":953,"valueBytes":1443,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":22,"op":"modeling_gn_inspect","renderedBytes":956,"valueBytes":1406,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":23,"op":"modeling_gn_inspect","renderedBytes":1581,"valueBytes":2025,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":24,"op":"modeling_gn_connect","renderedBytes":1264,"valueBytes":2682,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":25,"op":"modeling_gn_connect","renderedBytes":1278,"valueBytes":2804,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":26,"op":"modeling_gn_connect","renderedBytes":1275,"valueBytes":2791,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":27,"op":"modeling_gn_inspect","renderedBytes":1639,"valueBytes":2810,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":28,"op":"modeling_gn_inspect","renderedBytes":1599,"valueBytes":2172,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":29,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3779,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":30,"op":"modeling_gn_attach","renderedBytes":1515,"valueBytes":3139,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":31,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3779,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":32,"op":"modeling_gn_property","renderedBytes":445,"valueBytes":743,"gnPresent":false,"gnPlace":null,"failureCode":"scope_forbidden"},{"index":33,"op":"modeling_gn_default","renderedBytes":1954,"valueBytes":4665,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":34,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3779,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":35,"op":"modeling_gn_default","renderedBytes":443,"valueBytes":725,"gnPresent":false,"gnPlace":null,"failureCode":"input_is_linked"},{"index":36,"op":"modeling_gn_value","renderedBytes":433,"valueBytes":731,"gnPresent":false,"gnPlace":null,"failureCode":"out_of_range"},{"index":37,"op":"modeling_gn_default","renderedBytes":437,"valueBytes":724,"gnPresent":false,"gnPlace":null,"failureCode":"out_of_range"},{"index":38,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3779,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":39,"op":"modeling_gn_value","renderedBytes":1350,"valueBytes":2900,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":40,"op":"modeling_gn_value","renderedBytes":1348,"valueBytes":2886,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":41,"op":"modeling_gn_inspect","renderedBytes":1799,"valueBytes":3080,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":42,"op":"modeling_gn_value","renderedBytes":461,"valueBytes":740,"gnPresent":false,"gnPlace":null,"failureCode":"modeling_revision_conflict"},{"index":43,"op":"modeling_gn_inspect","renderedBytes":465,"valueBytes":935,"gnPresent":true,"gnPlace":"domain.gn","failureCode":"modeling_revision_conflict"},{"index":44,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3813,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":45,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3787,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null}],"renderedSamples":{"1-modeling_gn_catalog":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_catalog\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_catalog\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"search\":{\"degraded\":false,\"truncated\":true,\"total\":14,\"returned\":12,\"limit\":12,\"offset\":0,\"query\":\"grid\",\"hits\":[{\"description_missing\":false,\"score\":6,\"id\":\"GeometryNodeMeshGrid\",\"label\":\"Grid\",\"description\":\"Generate a planar mesh on the XY plane\",\"category\":\"geometry\",\"keywords\":[\"grid\",\"lattice\",\"plane\",\"custom\"],\"matched_fields\":[\"id\",\"keywords\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeDistributePointsInGrid\",\"label\":\"Distribute Points in Grid\",\"description\":\"Generate points inside a volume grid\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"density_random\",\"random\",\"density_grid\",\"grid\"],\"matched_fields\":[\"description\",\"id\",\"keywords\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"mode\":[\"DENSITY_RANDOM\",\"DENSITY_GRID\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeGetNamedGrid\",\"label\":\"Get Named Grid\",\"description\":\"Get volume grid from a volume geometry with the specified name\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"float\",\"int\",\"integer\",\"boolean\",\"vector\",\"rotation\",\"matrix\",\"string\",\"menu\",\"rgba\",\"color\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"INT\",\"BOOLEAN\",\"VECTOR\",\"ROTATION\",\"MATRIX\",\"STRING\",\"MENU\",\"RGBA\",\"OBJECT\",\"IMAGE\",\"GEOMETRY\",\"COLLECTION\",\"TEXTURE\",\"MATERIAL\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeGridToMesh\",\"label\":\"Grid to Mesh\",\"description\":\"Generate a mesh on the \\\"surface\\\" of a volume grid\",\"category\":\"geometry\",\"keywords\":[\"custom\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeMeshToDensityGrid\",\"label\":\"Mesh to Density Grid\",\"description\":\"Create a filled volume grid from a mesh\",\"category\":\"geometry\",\"keywords\":[\"custom\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeMeshToSDFGrid\",\"label\":\"Mesh to SDF Grid\",\"description\":\"Create a signed distance volume grid from a mesh\",\"category\":\"geometry\",\"keywords\":[\"custom\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodePointsToSDFGrid\",\"label\":\"Points to SDF Grid\",\"description\":\"Create a signed distance volume grid from points\",\"category\":\"geometry\",\"keywords\":[\"custom\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeSDFGridBoolean\",\"label\":\"SDF Grid Boolean\",\"description\":\"Cut, subtract, or join multiple SDF volume grid inputs\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"intersect\",\"union\",\"difference\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"operation\":[\"INTERSECT\",\"UNION\",\"DIFFERENCE\"]}},{\"description_missing\":true,\"score\":4,\"id\":\"GeometryNodeSampleGrid\",\"label\":\"Sample Grid\",\"description\":\"\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"float\",\"int\",\"integer\",\"boolean\",\"vector\",\"rotation\",\"matrix\",\"string\",\"menu\",\"rgba\",\"color\"],\"matched_fields\":[\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"INT\",\"BOOLEAN\",\"VECTOR\",\"ROTATION\",\"MATRIX\",\"STRING\",\"MENU\",\"RGBA\",\"OBJECT\",\"IMAGE\",\"GEOMETRY\",\"COLLECTION\",\"TEXTURE\",\"MATERIAL\"],\"interpolation_mode\":[\"NEAREST\",\"TRILINEAR\",\"TRIQUADRATIC\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeSampleGridIndex\",\"label\":\"Sample Grid Index\",\"description\":\"Retrieve volume grid values at specific voxels\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"float\",\"int\",\"integer\",\"boolean\",\"vector\",\"rotation\",\"matrix\",\"string\",\"menu\",\"rgba\",\"color\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"INT\",\"BOOLEAN\",\"VECTOR\",\"ROTATION\",\"MATRIX\",\"STRING\",\"MENU\",\"RGBA\",\"OBJECT\",\"IMAGE\",\"GEOMETRY\",\"COLLECTION\",\"TEXTURE\",\"MATERIAL\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeStoreNamedGrid\",\"label\":\"Store Named Grid\",\"description\":\"Store grid data in a volume geometry with the specified name\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"float\",\"int\",\"integer\",\"float_vector\",\"vector\",\"float_color\",\"color\",\"byte_color\",\"byte color\",\"byte\",\"string\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"INT\",\"FLOAT_VECTOR\",\"FLOAT_COLOR\",\"BYTE_COLOR\",\"STRING\",\"BOOLEAN\",\"FLOAT2\",\"INT8\",\"INT32_2D\",\"QUATERNION\",\"FLOAT4X4\"]}},{\"description_missing\":false,\"score\":3,\"id\":\"GeometryNodeDistributePointsInVolume\",\"label\":\"Distribute Points in Volume\",\"description\":\"Generate points inside a volume\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"density_random\",\"random\",\"density_grid\",\"grid\"],\"matched_fields\":[\"keywords\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"mode\":[\"DENSITY_RANDOM\",\"DENSITY_GRID\"]}}]},\"catalog\":{\"available\":true,\"degraded\":false,\"schema_version\":1,\"candidates\":237,\"creatable\":234,\"missing_descriptions\":40,\"excluded\":3,\"blender_version\":\"4.2.23 LTS\",\"version_identity\":\"4.2.23 LTS|release|d0cbe84903e8\"}}}","2-modeling_gn_catalog":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_catalog\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_catalog\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"search\":{\"degraded\":false,\"truncated\":false,\"total\":4,\"returned\":4,\"limit\":12,\"offset\":0,\"query\":\"multiply\",\"hits\":[{\"description_missing\":true,\"score\":4,\"id\":\"FunctionNodeMatrixMultiply\",\"label\":\"Multiply Matrices\",\"description\":\"\",\"category\":\"function\",\"keywords\":[\"custom\"],\"matched_fields\":[\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":3,\"id\":\"ShaderNodeMath\",\"label\":\"Math\",\"description\":\"Perform math operations\",\"category\":\"shader_math\",\"keywords\":[\"math\",\"arithmetic\",\"operation\",\"custom\",\"add\",\"subtract\",\"multiply\",\"divide\",\"multiply_add\",\"multiply add\",\"power\",\"logarithm\"],\"matched_fields\":[\"keywords\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"operation\":[\"ADD\",\"SUBTRACT\",\"MULTIPLY\",\"DIVIDE\",\"MULTIPLY_ADD\",\"POWER\",\"LOGARITHM\",\"SQRT\",\"INVERSE_SQRT\",\"ABSOLUTE\",\"EXPONENT\",\"MINIMUM\",\"MAXIMUM\",\"LESS_THAN\",\"GREATER_THAN\",\"SIGN\"]}},{\"description_missing\":false,\"score\":3,\"id\":\"ShaderNodeMix\",\"label\":\"Mix\",\"description\":\"Mix values by a factor\",\"category\":\"shader_math\",\"keywords\":[\"custom\",\"float\",\"vector\",\"rgba\",\"color\",\"rotation\",\"uniform\",\"non_uniform\",\"non-uniform\",\"mix\",\"darken\",\"multiply\"],\"matched_fields\":[\"keywords\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"VECTOR\",\"RGBA\",\"ROTATION\"],\"factor_mode\":[\"UNIFORM\",\"NON_UNIFORM\"],\"blend_type\":[\"MIX\",\"DARKEN\",\"MULTIPLY\",\"BURN\",\"LIGHTEN\",\"SCREEN\",\"DODGE\",\"ADD\",\"OVERLAY\",\"SOFT_LIGHT\",\"LINEAR_LIGHT\",\"DIFFERENCE\",\"EXCLUSION\",\"SUBTRACT\",\"DIVIDE\",\"HUE\"]}},{\"description_missing\":false,\"score\":3,\"id\":\"ShaderNodeVectorMath\",\"label\":\"Vector Math\",\"description\":\"Perform vector math operation\",\"category\":\"shader_math\",\"keywords\":[\"vector math\",\"vector\",\"operation\",\"custom\",\"add\",\"subtract\",\"multiply\",\"divide\",\"multiply_add\",\"multiply add\",\"cross_product\",\"cross product\"],\"matched_fields\":[\"keywords\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"operation\":[\"ADD\",\"SUBTRACT\",\"MULTIPLY\",\"DIVIDE\",\"MULTIPLY_ADD\",\"CROSS_PRODUCT\",\"PROJECT\",\"REFLECT\",\"REFRACT\",\"FACEFORWARD\",\"DOT_PRODUCT\",\"DISTANCE\",\"LENGTH\",\"SCALE\",\"NORMALIZE\",\"ABSOLUTE\"]}}]},\"catalog\":{\"available\":true,\"degraded\":false,\"schema_version\":1,\"candidates\":237,\"creatable\":234,\"missing_descriptions\":40,\"excluded\":3,\"blender_version\":\"4.2.23 LTS\",\"version_identity\":\"4.2.23 LTS|release|d0cbe84903e8\"}}}","3-modeling_gn_create":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_create\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_create\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":1,\"generation\":0}],\"affected\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":1,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":1}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"modifier_ref\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},\"tree_ref\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":1,\"generation\":0}}}}","4-modeling_gn_add":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":1,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":2,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":2}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[{\"handle\":\"n1:input:Size X\",\"type\":\"NodeSocketFloatDistance\",\"linked\":false},{\"handle\":\"n1:input:Size Y\",\"type\":\"NodeSocketFloatDistance\",\"linked\":false},{\"handle\":\"n1:input:Vertices X\",\"type\":\"NodeSocketInt\",\"linked\":false},{\"handle\":\"n1:input:Vertices Y\",\"type\":\"NodeSocketInt\",\"linked\":false}],\"outputs\":[{\"handle\":\"n1:output:Mesh\",\"id\":\"Mesh\",\"name\":\"Mesh\",\"type\":\"NodeSocketGeometry\",\"linked\":false},{\"handle\":\"n1:output:UV Map\",\"type\":\"NodeSocketVector\",\"linked\":false}]}}}}","5-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":2,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]}],\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":2,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"modifier_ref\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}}]}}}","6-modeling_gn_add":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":2,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":3,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":3}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[{\"handle\":\"n2:input:Geometry\",\"id\":\"Geometry\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"linked\":false},{\"handle\":\"n2:input:Selection\",\"id\":\"Selection\",\"name\":\"Selection\",\"type\":\"NodeSocketBool\",\"linked\":false},{\"handle\":\"n2:input:Position\",\"id\":\"Position\",\"name\":\"Position\",\"type\":\"NodeSocketVector\",\"linked\":false},{\"handle\":\"n2:input:Offset\",\"id\":\"Offset\",\"name\":\"Offset\",\"type\":\"NodeSocketVectorTranslation\",\"linked\":false}],\"outputs\":[{\"handle\":\"n2:output:Geometry\",\"id\":\"Geometry\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"linked\":false}]}}}}","7-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":3,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]},{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[\"n2:input:Geometry\",\"n2:input:Selection\",\"n2:input:Position\",\"n2:input:Offset\"],\"outputs\":[\"n2:output:Geometry\"]}],\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":3,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"modifier_ref\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}}]}}}","8-modeling_gn_add":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":3,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":4}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[{\"handle\":\"n3:input:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"linked\":false},{\"handle\":\"n3:input:Value_001\",\"id\":\"Value_001\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"linked\":false},{\"handle\":\"n3:input:Value_002\",\"id\":\"Value_002\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"linked\":false}],\"outputs\":[{\"handle\":\"n3:output:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"linked\":false}]}}}}","9-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]},{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[\"n2:input:Geometry\",\"n2:input:Selection\",\"n2:input:Position\",\"n2:input:Offset\"],\"outputs\":[\"n2:output:Geometry\"]},{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[\"n3:input:Value\",\"n3:input:Value_001\",\"n3:input:Value_002\"],\"outputs\":[\"n3:output:Value\"]}],\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":4,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"modifier_ref\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}}]}}}","10-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[{\"handle\":\"n1:input:Size X\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Size Y\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Vertices X\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":2,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":3},{\"handle\":\"n1:input:Vertices Y\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":3,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":3}],\"outputs\":[{\"handle\":\"n1:output:Mesh\",\"id\":\"Mesh\",\"name\":\"Mesh\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false},{\"handle\":\"n1:output:UV Map\",\"type\":\"NodeSocketVector\",\"kind\":\"VECTOR\",\"direction\":\"output\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]}]},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":4,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","11-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[{\"handle\":\"n3:input:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0.5},{\"handle\":\"n3:input:Value_001\",\"id\":\"Value_001\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0.5},{\"handle\":\"n3:input:Value_002\",\"id\":\"Value_002\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":2,\"enabled\":false,\"multi_input\":false,\"linked\":false,\"default\":0.5}],\"outputs\":[{\"handle\":\"n3:output:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0}]},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":4,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","12-modeling_gn_property":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_property\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_property\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":5,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":5}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"node\":\"n3\"}}}","13-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":5,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":6,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":6}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"value\":3}}}","14-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":6,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":7,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":7}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"value\":2}}}","15-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":7,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":8,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":8}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"value\":1}}}","16-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":8,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":9,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":9}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"value\":2}}}","17-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":9,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[{\"handle\":\"n1:input:Size X\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Size Y\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Vertices X\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":2,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":3},{\"handle\":\"n1:input:Vertices Y\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":3,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":2}],\"outputs\":[{\"handle\":\"n1:output:Mesh\",\"id\":\"Mesh\",\"name\":\"Mesh\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false},{\"handle\":\"n1:output:UV Map\",\"type\":\"NodeSocketVector\",\"kind\":\"VECTOR\",\"direction\":\"output\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]}]},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":9,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","18-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":9,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[{\"handle\":\"n3:input:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":2},{\"handle\":\"n3:input:Value_001\",\"id\":\"Value_001\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0.5},{\"handle\":\"n3:input:Value_002\",\"id\":\"Value_002\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":2,\"enabled\":false,\"multi_input\":false,\"linked\":false,\"default\":0.5}],\"outputs\":[{\"handle\":\"n3:output:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0}]},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":9,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","19-modeling_gn_expose":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_expose\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_expose\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":9,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":10,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":10}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"interface\":{\"identifier\":\"Socket_0\",\"bpy_identifier\":\"Socket_0\",\"name\":\"Geometry\",\"socket_type\":\"NodeSocketGeometry\",\"direction\":\"OUTPUT\"}}}}","20-modeling_gn_expose":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_expose\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_expose\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":10,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":11}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"interface\":{\"identifier\":\"Socket_1\",\"bpy_identifier\":\"Socket_1\",\"name\":\"Span\",\"socket_type\":\"NodeSocketFloat\",\"direction\":\"INPUT\",\"default_value\":2}}}}","21-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[{\"handle\":\"group_output:input:Socket_0\",\"id\":\"Socket_0\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false},{\"handle\":\"group_output:input:__extend__\",\"id\":\"__extend__\",\"type\":\"NodeSocketVirtual\",\"kind\":\"CUSTOM\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false}]},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":11,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","22-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[{\"handle\":\"group_input:output:Socket_1\",\"id\":\"Socket_1\",\"name\":\"Span\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0},{\"handle\":\"group_input:output:__extend__\",\"id\":\"__extend__\",\"type\":\"NodeSocketVirtual\",\"kind\":\"CUSTOM\",\"direction\":\"output\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false}]},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":11,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","23-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[{\"handle\":\"n2:input:Geometry\",\"id\":\"Geometry\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false},{\"handle\":\"n2:input:Selection\",\"id\":\"Selection\",\"name\":\"Selection\",\"type\":\"NodeSocketBool\",\"kind\":\"BOOLEAN\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":true},{\"handle\":\"n2:input:Position\",\"id\":\"Position\",\"name\":\"Position\",\"type\":\"NodeSocketVector\",\"kind\":\"VECTOR\",\"direction\":\"input\",\"index\":2,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]},{\"handle\":\"n2:input:Offset\",\"id\":\"Offset\",\"name\":\"Offset\",\"type\":\"NodeSocketVectorTranslation\",\"kind\":\"VECTOR\",\"direction\":\"input\",\"index\":3,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]}],\"outputs\":[{\"handle\":\"n2:output:Geometry\",\"id\":\"Geometry\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false}]},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":11,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","24-modeling_gn_connect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":12,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":12}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"from\":\"n1:output:Mesh\",\"to\":\"n2:input:Geometry\"}}}","25-modeling_gn_connect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":12,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":13,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"00555d89df740a66b51b5fadd345f0b0d867606c32cbb390e0f6532334e0f649\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":13}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"00555d89df740a66b51b5fadd345f0b0d867606c32cbb390e0f6532334e0f649\"}],\"gn\":{\"handles\":{\"from\":\"n2:output:Geometry\",\"to\":\"group_output:input:Socket_0\"}}}","26-modeling_gn_connect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":13,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":14}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"from\":\"group_input:output:Socket_1\",\"to\":\"n1:input:Size X\"}}}","27-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:Socket_1\",\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:Socket_0\",\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]},{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[\"n2:input:Geometry\",\"n2:input:Selection\",\"n2:input:Position\",\"n2:input:Offset\"],\"outputs\":[\"n2:output:Geometry\"]},{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[\"n3:input:Value\",\"n3:input:Value_001\",\"n3:input:Value_002\"],\"outputs\":[\"n3:output:Value\"]}],\"links\":[{\"from\":\"group_input:output:Socket_1\",\"to\":\"n1:input:Size X\"},{\"from\":\"n1:output:Mesh\",\"to\":\"n2:input:Geometry\"},{\"from\":\"n2:output:Geometry\",\"to\":\"group_output:input:Socket_0\"}],\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":14,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"modifier_ref\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}}]}}}","28-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[{\"handle\":\"n1:input:Size X\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":true,\"default\":1},{\"handle\":\"n1:input:Size Y\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Vertices X\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":2,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":3},{\"handle\":\"n1:input:Vertices Y\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":3,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":2}],\"outputs\":[{\"handle\":\"n1:output:Mesh\",\"id\":\"Mesh\",\"name\":\"Mesh\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":true},{\"handle\":\"n1:output:UV Map\",\"type\":\"NodeSocketVector\",\"kind\":\"VECTOR\",\"direction\":\"output\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]}]},\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":14,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","29-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":14}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":14,\"generation\":0}}}}","30-modeling_gn_attach":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_attach\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_attach\",\"persistence\":null,\"targets\":2,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":1,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0},{\"id\":\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f\",\"coverage\":\"complete\",\"revisions\":{\"2a5ac7b8-676c-476e-8a71-9498d87a13af\":2,\"3dffff67-41d8-4921-9cdf-56174d92142c\":1,\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":14}}],\"artifacts\":[{\"id\":\"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"observation\",\"reference\":\"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f\"}],\"gn\":{\"handles\":{\"modifier_ref\":{\"id\":\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},\"tree_ref\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}}}}","31-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":14}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":14,\"generation\":0}}}}","32-modeling_gn_property":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_property\",\"persistence\":null,\"failure\":{\"code\":\"scope_forbidden\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_property\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"scope_forbidden\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","33-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":5,\"observations\":2,\"artifacts\":2,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},{\"id\":\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}},{\"target\":{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f\",\"coverage\":\"complete\",\"revisions\":{\"2a5ac7b8-676c-476e-8a71-9498d87a13af\":2,\"3dffff67-41d8-4921-9cdf-56174d92142c\":1,\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\":1,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},{\"id\":\"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"observation\",\"reference\":\"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f\"}],\"gn\":{\"handles\":{\"value\":3}}}","34-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":15,\"generation\":0}}}}","35-modeling_gn_default":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":{\"code\":\"input_is_linked\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"input_is_linked\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","36-modeling_gn_value":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_value\",\"persistence\":null,\"failure\":{\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_value\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","37-modeling_gn_default":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":{\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","38-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":2,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":15,\"generation\":0}}}}","39-modeling_gn_value":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_value\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_value\",\"persistence\":null,\"targets\":2,\"affected\":2,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":3,\"generation\":0},{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":3,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":3,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":3,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\"}],\"gn\":{\"handles\":{\"modifier_ref\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":3,\"generation\":0},\"identifier\":\"Socket_1\",\"value\":2.5}}}","40-modeling_gn_value":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_value\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_value\",\"persistence\":null,\"targets\":2,\"affected\":2,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":3,\"generation\":0},{\"id\":\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\",\"coverage\":\"complete\",\"revisions\":{\"2a5ac7b8-676c-476e-8a71-9498d87a13af\":3,\"3dffff67-41d8-4921-9cdf-56174d92142c\":1,\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}}],\"artifacts\":[{\"id\":\"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"observation\",\"reference\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\"}],\"gn\":{\"handles\":{\"modifier_ref\":{\"id\":\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"identifier\":\"Socket_1\",\"value\":5}}}","41-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:Socket_1\",\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:Socket_0\",\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]},{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[\"n2:input:Geometry\",\"n2:input:Selection\",\"n2:input:Position\",\"n2:input:Offset\"],\"outputs\":[\"n2:output:Geometry\"]},{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[\"n3:input:Value\",\"n3:input:Value_001\",\"n3:input:Value_002\"],\"outputs\":[\"n3:output:Value\"]}],\"links\":[{\"from\":\"group_input:output:Socket_1\",\"to\":\"n1:input:Size X\"},{\"from\":\"n1:output:Mesh\",\"to\":\"n2:input:Geometry\"},{\"from\":\"n2:output:Geometry\",\"to\":\"group_output:input:Socket_0\"}],\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":15,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"modifier_ref\":{\"id\":\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\",\"kind\":\"modifier\",\"revision\":3,\"generation\":0}},{\"object_id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"modifier_ref\":{\"id\":\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}}]}}}","42-modeling_gn_value":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_value\",\"persistence\":null,\"failure\":{\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_value\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","43-modeling_gn_inspect":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":{\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","44-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":3,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\",\"coverage\":\"complete\",\"revisions\":{\"d4306b4d-b3d6-4aed-b1f0-907446e611ac\":3,\"f4eb7734-7f03-4625-8015-8fc0b2ef934a\":1,\"77c4b8d6-b211-45b4-8e1a-ab4efafd1883\":3,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}}],\"artifacts\":[{\"id\":\"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac\",\"kind\":\"observation\",\"reference\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":15,\"generation\":0}}}}","45-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":3,\"generation\":0},{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\",\"coverage\":\"complete\",\"revisions\":{\"2a5ac7b8-676c-476e-8a71-9498d87a13af\":3,\"3dffff67-41d8-4921-9cdf-56174d92142c\":1,\"9ce48e7e-16f0-4efd-bbd5-83858da201a9\":2,\"e888a799-f8b2-402c-9de0-a73a66ce78b0\":15}}],\"artifacts\":[{\"id\":\"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af\",\"kind\":\"observation\",\"reference\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"e888a799-f8b2-402c-9de0-a73a66ce78b0\",\"revision\":15,\"generation\":0}}}}"},"summary":{"ok":true,"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"base":{"version":[4,2,23],"filepath":"probe.blend","objects_before":["ProbeCutter","ProbeTarget"],"base_count":2,"host":{"name":"GnHost","object":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":1,"generation":0},"mesh":{"id":"f4eb7734-7f03-4625-8015-8fc0b2ef934a","kind":"mesh","revision":1,"generation":0},"faces":6,"vertices":8},"peer":{"name":"GnPeer","object":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":1,"generation":0},"mesh":{"id":"3dffff67-41d8-4921-9cdf-56174d92142c","kind":"mesh","revision":1,"generation":0},"faces":6,"vertices":8}},"nodes":{"grid":"n1","setpos":"n2","math":"n3","all":["group_input","group_output","n1","n2","n3"]},"ports":{"gridVX":"Vertices X","gridVY":"Vertices Y","gridSizeX":"Size X","gridSizeY":"Size Y","gridMesh":"Mesh","setposGeomIn":"Geometry","setposGeomOut":"Geometry","outGeom":"Socket_0","inSpan":"Socket_1","mathValue":"Value"},"controls":{"geometry":{"identifier":"Socket_0","bpy_identifier":"Socket_0","name":"Geometry","socket_type":"NodeSocketGeometry","direction":"OUTPUT","default_value":null,"min_value":null,"max_value":null},"span":{"identifier":"Socket_1","bpy_identifier":"Socket_1","name":"Span","socket_type":"NodeSocketFloat","direction":"INPUT","default_value":2,"min_value":0.5,"max_value":12},"readback":{"host":2.5,"peer":5}},"samples":{"baseline":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":14}},"preDenial":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":14}},"sharedWrite":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15}},"postFailure":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":2,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15}},"host":{"target":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":3,"generation":0},"modifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":3,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"digest":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4.25,-0.5,0],"max":[-1.75,0.5,0],"size":[2.5,1,0]},"controls":{"Socket_1":2.5},"artifact":{"id":"obs-d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"observation","reference":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"d4306b4d-b3d6-4aed-b1f0-907446e611ac":3,"f4eb7734-7f03-4625-8015-8fc0b2ef934a":1,"77c4b8d6-b211-45b4-8e1a-ab4efafd1883":3,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15}},"peer":{"target":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":3,"generation":0},"modifier":{"id":"9ce48e7e-16f0-4efd-bbd5-83858da201a9","kind":"modifier","revision":2,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":15,"generation":0},"digest":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[0.5,-0.5,0],"max":[5.5,0.5,0],"size":[5,1,0]},"controls":{"Socket_1":5},"artifact":{"id":"obs-2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"observation","reference":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"2a5ac7b8-676c-476e-8a71-9498d87a13af":3,"3dffff67-41d8-4921-9cdf-56174d92142c":1,"9ce48e7e-16f0-4efd-bbd5-83858da201a9":2,"e888a799-f8b2-402c-9de0-a73a66ce78b0":15}}},"failures":{"sharedScope":{"op":"modeling_gn_property","code":"scope_forbidden","scene_changed":false,"recovery":"rejected_before_write","detail":"shared node tree write requires an explicit shared scope","domainHasGn":false,"domainError":null},"inputIsLinked":{"op":"modeling_gn_default","code":"input_is_linked","scene_changed":false,"recovery":"rejected_before_write","detail":"input socket 'Size X' (Size X) is linked","domainHasGn":false,"domainError":null},"outOfRangeValue":{"op":"modeling_gn_value","code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write","detail":"Span=99.0 is out of range; legal domain: >= 0.5 and <= 12.0","domainHasGn":false,"domainError":null},"outOfRangeDefault":{"op":"modeling_gn_default","code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write","detail":"Vertices X=0 is out of range; legal domain: >= 1","domainHasGn":false,"domainError":null},"staleValue":{"op":"modeling_gn_value","code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write","detail":"resource revision mismatch","domainHasGn":false,"domainError":null},"staleInspect":{"op":"modeling_gn_inspect","code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write","detail":"resource revision mismatch","domainHasGn":true,"domainError":{"code":"modeling_revision_conflict","expected_revision":14,"current_revision":15},"error":{"code":"modeling_revision_conflict","expected_revision":14,"current_revision":15}}},"revisions":{"writes":[{"label":"add-GeometryNodeMeshGrid","treeBefore":1,"treeAfter":2},{"label":"add-GeometryNodeSetPosition","treeBefore":2,"treeAfter":3},{"label":"add-ShaderNodeMath","treeBefore":3,"treeAfter":4},{"label":"property-multiply","treeBefore":4,"treeAfter":5},{"label":"default-vx","treeBefore":5,"treeAfter":6},{"label":"default-vy","treeBefore":6,"treeAfter":7},{"label":"default-sizey","treeBefore":7,"treeAfter":8},{"label":"default-math-value","treeBefore":8,"treeAfter":9},{"label":"expose-geometry","treeBefore":9,"treeAfter":10},{"label":"expose-span","treeBefore":10,"treeAfter":11},{"label":"connect-grid-setpos","treeBefore":11,"treeAfter":12},{"label":"connect-setpos-output","treeBefore":12,"treeAfter":13},{"label":"connect-span-sizex","treeBefore":13,"treeAfter":14},{"label":"default-shared","treeBefore":14,"treeAfter":15}],"create":{"objectBefore":1,"objectAfter":2,"treeRevision":1,"modifierRevision":1},"exposeSpan":{"treeBefore":10,"treeAfter":11,"modifierBefore":1,"modifierAfter":2},"attach":{"peerBefore":1,"peerAfter":2,"treeBefore":14,"treeAfter":14,"modifierRevision":1},"values":{"host":{"objectBefore":2,"objectAfter":3,"modifierBefore":2,"modifierAfter":3},"peer":{"objectBefore":2,"objectAfter":3,"modifierBefore":1,"modifierAfter":2}},"stale":{"treeBeforeShared":14,"treeCurrent":15,"valueExpected":2,"valueCurrent":3,"inspectExpected":14,"inspectCurrent":15},"failures":{"treeRevisionStable":true,"postFailureDigestStable":true,"staleValueTargetRevision":2,"staleValueCurrentRevision":3},"final":{"tree":15,"host":3,"peer":3,"hostModifier":3,"peerModifier":2,"staleTree":14}},"pyPayload":{"baseOnly":true,"lines":29,"bytes":1827},"steps":[{"step":"base","detail":{"host":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":1,"generation":0},"peer":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":1,"generation":0},"pyBytes":1827}},{"step":"catalog-grid","detail":{"hits":12,"total":14,"hit":"GeometryNodeMeshGrid"}},{"step":"catalog-math","detail":{"hits":4,"choices":16}},{"step":"create","detail":{"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":1,"generation":0},"host":{"id":"d4306b4d-b3d6-4aed-b1f0-907446e611ac","kind":"object","revision":2,"generation":0},"hostModifier":{"id":"77c4b8d6-b211-45b4-8e1a-ab4efafd1883","kind":"modifier","revision":1,"generation":0}}},{"step":"nodes","detail":{"grid":"n1","setpos":"n2","math":"n3","all":["group_input","group_output","n1","n2","n3"]}},{"step":"grid-ports","detail":{"vx":{"id":"Vertices X","handle":"n1:input:Vertices X","type":"NodeSocketInt"},"vy":{"id":"Vertices Y","handle":"n1:input:Vertices Y","type":"NodeSocketInt"},"sizeX":{"id":"Size X","handle":"n1:input:Size X","type":"NodeSocketFloatDistance"},"sizeY":{"id":"Size Y","handle":"n1:input:Size Y","type":"NodeSocketFloatDistance"},"mesh":{"id":"Mesh","handle":"n1:output:Mesh","type":"NodeSocketGeometry"}}},{"step":"math-props","detail":{"operation":"ADD","valueId":"Value","valueHandle":"n3:input:Value"}},{"step":"defaults","detail":{"grid":{"vx":3,"vy":2,"sizeY":1},"math":{"operation":"MULTIPLY","value":2}}},{"step":"expose","detail":{"geometry":{"identifier":"Socket_0","bpy_identifier":"Socket_0","name":"Geometry","socket_type":"NodeSocketGeometry","direction":"OUTPUT","default_value":null,"min_value":null,"max_value":null},"span":{"identifier":"Socket_1","bpy_identifier":"Socket_1","name":"Span","socket_type":"NodeSocketFloat","direction":"INPUT","default_value":2,"min_value":0.5,"max_value":12},"seededValue":2,"hostModifierRevision":2}},{"step":"links","detail":{"links":["group_input:output:Socket_1->n1:input:Size X","n1:output:Mesh->n2:input:Geometry","n2:output:Geometry->group_output:input:Socket_0"],"counts":{"nodes":5,"links":3,"interfaces":2,"users":1}}},{"step":"sample-baseline","detail":{"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2}}},{"step":"attach","detail":{"peer":{"id":"2a5ac7b8-676c-476e-8a71-9498d87a13af","kind":"object","revision":2,"generation":0},"peerModifier":{"id":"9ce48e7e-16f0-4efd-bbd5-83858da201a9","kind":"modifier","revision":1,"generation":0},"tree":{"id":"e888a799-f8b2-402c-9de0-a73a66ce78b0","kind":"node_tree","revision":14,"generation":0}}},{"step":"deny-shared","detail":{"code":"scope_forbidden","detail":"shared node tree write requires an explicit shared scope"}},{"step":"shared-allowed","detail":{"treeRevision":15}},{"step":"deny-linked","detail":{"code":"input_is_linked","detail":"input socket 'Size X' (Size X) is linked"}},{"step":"deny-range","detail":{"value":"out_of_range","default":"out_of_range"}},{"step":"values","detail":{"host":2.5,"peer":5,"treeRevision":15}},{"step":"stale-rejections","detail":{"treeBeforeShared":14,"treeCurrent":15,"valueExpected":2,"valueCurrent":3,"inspectExpected":14,"inspectCurrent":15}}]}},"baseDone":true,"finishedAt":"2026-12-28T17:00:18.424Z"}}`
const REAL_DESKTOP_SUMMARY_JSON = String.raw`{"target":"desktop","mode":"gn","run":"g29d-desktop","hostVersion":"0.4.0-alpha.2","electron":"44.11.5","node":"24.22.3","officialSourceCommit":"22f5e5ba5fe4990824a6d5101e75d752763d9ac0","packageSHA256":"b8c0daea87e2931f51027ef923297dc490693a2998e2185fb663bb0299461d97","tgz":{"path":"<redacted>","bytes":4122631},"permissionMode":"read-only","rolloutSlices":["2.1","2.2","2.3","2.8","2.9","4.1","4.2","3.6","3.7","4.9","4.10","5.10"],"runRoot":"runs/g29d-desktop","trial":"trials/g29d-desktop","gateway":{"port":8070},"desktopLog":"runs/g29d-desktop/desktop.log","resultFile":"runs/g29d-desktop/result.json","checks":{"bridgeBound":true,"doctor":true,"doctorOnce":true,"attached":true,"gnScenario":true,"gnReceiptField":true,"gnPyBaseAdoptOnly":true,"gnInstanceSamples":true,"gnNegativeDenials":true,"gnRevisions":true,"rolloutConfigured":true,"noInference":true,"preStepRejected":true},"errors":[],"passed":true,"summary":{"target":"desktop","mode":"gn","run":"g29d-desktop","hostVersion":"0.4.0-alpha.2","electron":"44.11.5","node":"24.22.3","permissionMode":"read-only","keyringIsolated":true,"visibleWindow":false,"modelRequest":false,"stage":"done","loopback":true,"ready":true,"stopped":true},"report":{"target":"desktop","mode":"gn","run":"g29d-desktop","packageSHA256":"b8c0daea87e2931f51027ef923297dc490693a2998e2185fb663bb0299461d97","permissionMode":"read-only","rolloutSlices":["2.1","2.2","2.3","2.8","2.9","4.1","4.2","3.6","3.7","4.9","4.10","5.10"],"phase":"finished","stage":"ptc-gn","modelSteps":0,"preStepGuard":true,"preStepRejected":1,"correctPreset":true,"tools":{"blenderOp":true,"blenderPy":true,"blenderSession":true,"blenderInspect":true,"subagent":false,"runCode":true},"live":true,"coupled":true,"hostTag":"00000000000000a2","sessionId":"user-gui:000000000000000000000000000000a2","instanceId":"000000000000000000000000000000a2","gatewayTag":"8d5013c13d663b81","blender":[4,2,23],"blenderPid":17412,"background":false,"bridgeBound":true,"extensionSha256":"babe3356e430f73c1b34b5550df3f602b34ea05e89cde0d1d007e5a90dde35e4","doctor":true,"doctorKind":"ok","scene":"22324f012b97788c0be2216c92768897fb393cd2e6cddd51c70495b34921e9a0","toolEvents":[{"seq":1,"stage":"gateway","tool":"blender_session","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":216,"contentBytes":232,"renderedBytes":204,"text":"SESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":2,"stage":"ready","tool":"blender_session","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":426,"contentBytes":442,"renderedBytes":409,"text":"SESSION status\ngateway  up\naddon    disconnected · ready_instances=0\nbpy      ready\naddonError 没有 Blender addon 连接到 Gateway（应为 13 协议）；先启动 Blender 并确认扩展已连接。\nSESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":3,"stage":"ready","tool":"blender_session","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":457,"contentBytes":473,"renderedBytes":440,"text":"SESSION status\ngateway  up\naddon    connected · ready_instances=1 · instance=000000000000000000000000000000a2\nbpy      ready\naddonError addon timeout: no reply to execute_code within 2000ms (instance=000000000000000000000000000000a2)\nSESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":4,"stage":"ready","tool":"blender_session","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":347,"contentBytes":363,"renderedBytes":331,"text":"SESSION status\ngateway  up\naddon    connected · ready_instances=1 · instance=000000000000000000000000000000a2\nbpy      ready\nSESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":5,"stage":"ready","tool":"blender_session","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":347,"contentBytes":363,"renderedBytes":331,"text":"SESSION status\ngateway  up\naddon    connected · ready_instances=1 · instance=000000000000000000000000000000a2\nbpy      ready\nSESSION list · 0 个会话\n没有可见会话：在 Blender N 面板点 Connect 后 blender_session action=attach（多实例必须带 instance_id），或经用户同意 action=start kind=virtual-gui。","envelopeCode":null,"code":null},{"seq":6,"stage":"doctor","tool":"blender_session","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":6850,"contentBytes":6866,"renderedBytes":6108,"text":"SESSION doctor · ok=true\nvirtual-gui enabled · reason=prerequisites_missing\n{\"ok\":true,\"addon\":{\"kind\":\"ok\",\"tcp\":true,\"connected\":true,\"instanceId\":\"000000000000000000000000000000a2\",\"ready_instances\":1,\"ping\":true,\"ping_ms\":35,\"roundTripMs\":77,\"summary\":\"通道健康：Gateway WebSocket + bpy 往返都通\",\"protocol\":13,\"protocol_label\":\"Gateway WebSocket (protocol 13)\",\"protocol_from\":\"gateway\",\"fix\":\"无需处理\",\"region\":{\"window\":[2560,1411],\"views\":[{\"region\":[0,130,2115,1248],\"area\":[0,130,2115,1248],\"shading\":\"SOLID\"}]},\"settings\":{\"present\":true,\"root\":\"<redacted>\",\"form\":\"drive\",\"settings_rev\":0,\"epoch\":1,\"manifest_ms\":375,\"import_ms\":16,\"loaded_modules\":0,\"stale_modules\":[],\"applied\":[\"runtime\",\"assets\",\"env\",\"diagnostics\",\"features\",\"engine\",\"capture\"],\"pending\":[],\"ignored\":[],\"failed\":[],\"blocked\":[],\"blocked_by\":{},\"manifest_mismatch\":[],\"paused_capture\":true,\"updated_at\":1798477403429}},\"readiness\":{\"gateway\":{\"live\":true},\"addon\":{\"connected\":true,\"ready_instances\":1,\"instanceId\":\"000000000000000000000000000000a2\",\"handshake_error\":null,\"kind\":null},\"bpy\":{\"ok\":true,\"error\":null},\"instanceId\":\"000000000000000000000000000000a2\",\"ready\":true},\"metrics\":{\"calls\":6,\"errors\":2,\"timeouts\":2,\"inflight\":0,\"lastCmd\":\"ping\",\"lastCmdAt\":1798477405254,\"lastOkAt\":1798477405289,\"lastError\":\"addon timeout: no reply to execute_code within 2000ms (instance=000000000000000000000000000000a2)\",\"lastDiagnosis\":null,\"views\":0,\"headlessRuns\":0,\"lastHeadlessMs\":null,\"workerStarts\":0,\"workerExecs\":0,\"lastErrorAt\":1798477401181,\"aiPausedAt\":null,\"lastCmdAgeMs\":52},\"virtualGui\":{\"platform\":\"win32\",\"provider\":\"win-hidden-desktop\",\"provider_implemented\":true,\"feature\":\"auto\",\"feature_source\":\"default:v0\",\"enabled\":true,\"preview\":false,\"hardware_gl\":false,\"ready\":false,\"needs_approval\":true,\"prerequisites\":[{\"id\":\"win-hidden-desktop-helper\",\"label\":\"Windows hidden-desktop helper\",\"check\":\"bundled dsh-blender-hidden-desktop helper is present\",\"install\":\"install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3)\",\"needsRoot\":false,\"ok\":false,\"detail\":\"hidden-desktop helper not found (checked <redacted>, <redacted>)\"},{\"id\":\"blender\",\"label\":\"Blender 4.2.10 LTS\",\"check\":\"DSH_BLENDER_EXE or auto-detected blender.exe exists\",\"install\":\"set DSH_BLENDER_EXE or install Blender 4.2.10 LTS\",\"needsRoot\":false,\"ok\":true,\"detail\":\"<redacted>\"}],\"missing\":[\"win-hidden-desktop-helper\"],\"reason\":\"prerequisites_missing\",\"fix\":\"install the missing prerequisites: Windows hidden-desktop helper (install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3))\",\"installPlans\":[{\"id\":\"win-hidden-desktop-helper\",\"label\":\"Windows hidden-desktop helper\",\"ok\":false,\"needsRoot\":false,\"supported\":false,\"oneClick\":null,\"command\":\"install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3)\",\"steps\":[{\"description\":\"install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3)\",\"command\":\"install a 3.1 build that ships the hidden-desktop helper (task 5.2/5.3)\"}],\"reason\":\"the helper ships with the 3.1 package; there is no separate installer\"},{\"id\":\"blender\",\"label\":\"Blender 4.2.10 LTS\",\"ok\":true,\"needsRoot\":false,\"supported\":false,\"oneClick\":null,\"command\":\"set DSH_BLENDER_EXE or install Blender 4.2.10 LTS\",\"steps\":[{\"description\":\"set DSH_BLENDER_EXE or install Blender 4.2.10 LTS\",\"command\":\"set DSH_BLENDER_EXE or install Blender 4.2.10 LTS\"}],\"reason\":\"install Blender 4.2.10 LTS or set DSH_BLENDER_EXE\"}]},\"vision\":{\"experimental\":true,\"docs\":[\"docs/vision-custom-backend.md\",\"<redacted>\"],\"features\":{\"dnn\":false,\"source\":\"default\",\"locked\":false},\"config\":{\"home\":{\"home\":\"<redacted>\",\"source\":\"profile\",\"requestedFrom\":\"DSH_BLENDER_PROFILE_HOME=<redacted>\",\"layout\":{\"ok\":true}},\"profile\":{\"home\":\"<redacted>\",\"source\":\"profile\",\"requestedFrom\":\"DSH_BLENDER_PROFILE_HOME=<redacted>\",\"profile\":\"desktop\",\"sharedRoot\":\"<redacted>\",\"legacy\":false,\"legacyPaths\":{\"userConfig\":\"<redacted>\",\"sharedConfig\":\"<redacted>\"}},\"vision\":{\"profileHome\":\"<redacted> …","envelopeCode":null,"code":null},{"seq":7,"stage":"attach-owner","tool":"blender_session","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":203,"contentBytes":219,"renderedBytes":191,"text":"SESSION attach ok\nsession=user-gui:000000000000000000000000000000a2 · kind=user-gui · status=ready · instance=000000000000000000000000000000a2 · owner=00000000-0000-4000-8000-0000000000a2","envelopeCode":null,"code":null},{"seq":8,"stage":"ptc-gn","tool":"blender_py","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":404,"contentBytes":420,"renderedBytes":353,"text":"PY ok · 82ms\nstdout: GN_BASE {\"v\":[4,2,23],\"f\":\"probe.blend\",\"o\":[\"ProbeCutter\",\"ProbeTarget\"],\"n\":2,\"a\":[\"GnHost\",[\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"object\",1,0],[\"8ce4159b-f3c1-4590-8640-11877c1aef32\",\"mesh\",1,0],6,8],\"b\":[\"GnPeer\",[\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"object\",1,0],[\"3cf3e12e-e476-4e1e-b462-980c54041283\",\"mesh\",1,0],6,8]}\n","envelopeCode":null,"code":null},{"seq":9,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":5851,"contentBytes":6571,"renderedBytes":5688,"op":"modeling_gn_catalog","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["catalog","search"],"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":10,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2823,"contentBytes":3111,"renderedBytes":2660,"op":"modeling_gn_catalog","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["catalog","search"],"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":11,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2854,"contentBytes":1613,"renderedBytes":1418,"op":"modeling_gn_create","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["object_id","tree_ref","modifier_ref"],"targets":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":1,"generation":0}],"affected":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":1,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":1},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":12,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3368,"contentBytes":2011,"renderedBytes":1758,"op":"modeling_gn_add","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":1,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":2,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":2},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":13,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":1728,"contentBytes":1234,"renderedBytes":1063,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":2,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":14,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3290,"contentBytes":2095,"renderedBytes":1824,"op":"modeling_gn_add","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":2,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":3,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":3},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":15,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":1933,"contentBytes":1428,"renderedBytes":1235,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":3,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":16,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3133,"contentBytes":1946,"renderedBytes":1689,"op":"modeling_gn_add","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":3,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":4,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":4},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":17,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2098,"contentBytes":1606,"renderedBytes":1389,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":4,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":18,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2171,"contentBytes":1876,"renderedBytes":1599,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":4,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":19,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":1784,"contentBytes":1609,"renderedBytes":1358,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":4,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":20,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2657,"contentBytes":1397,"renderedBytes":1226,"op":"modeling_gn_property","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["node","property","choice"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":4,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":5,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":5},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":21,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2686,"contentBytes":1391,"renderedBytes":1222,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":5,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":6,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":6},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":22,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2686,"contentBytes":1391,"renderedBytes":1222,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":6,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":7,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":7},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":23,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2674,"contentBytes":1391,"renderedBytes":1222,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":7,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":8,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":8},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":24,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2671,"contentBytes":1391,"renderedBytes":1222,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":8,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":9,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":9},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":25,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2171,"contentBytes":1876,"renderedBytes":1599,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":9,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":26,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":1787,"contentBytes":1607,"renderedBytes":1356,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":9,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":27,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2809,"contentBytes":1541,"renderedBytes":1352,"op":"modeling_gn_expose","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["interface","seeded"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":9,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":10,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":10},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":28,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2966,"contentBytes":1554,"renderedBytes":1363,"op":"modeling_gn_expose","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["interface","seeded"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":10,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":11,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":11},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":29,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":1443,"contentBytes":1122,"renderedBytes":953,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":11,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":30,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":1406,"contentBytes":1127,"renderedBytes":956,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":11,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":31,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2025,"contentBytes":1858,"renderedBytes":1581,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":11,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":32,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2682,"contentBytes":1439,"renderedBytes":1264,"op":"modeling_gn_connect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["from","to","link"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":11,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":12,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":12},"digest":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06","coverage":"complete","data":{"space":"world","counts":{"vertices":0,"edges":0,"faces":0,"triangles":0,"boundary_edges":0,"loose_edges":0,"objects":1,"instances":0},"bounds":null,"empty":true}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06"}]},{"seq":33,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2804,"contentBytes":1453,"renderedBytes":1278,"op":"modeling_gn_connect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["from","to","link"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":12,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":13,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":13},"digest":"00555d89df740a66b51b5fadd345f0b0d867606c32cbb390e0f6532334e0f649","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-3.5,-0.5,0],"max":[-2.5,0.5,0],"size":[1,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"00555d89df740a66b51b5fadd345f0b0d867606c32cbb390e0f6532334e0f649"}]},{"seq":34,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2791,"contentBytes":1450,"renderedBytes":1275,"op":"modeling_gn_connect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["from","to","link"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":13,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":14},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":35,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2810,"contentBytes":1886,"renderedBytes":1639,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":36,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2172,"contentBytes":1876,"renderedBytes":1599,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","node"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":37,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3779,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0}],"affected":[],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":14},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":38,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3139,"contentBytes":1722,"renderedBytes":1515,"op":"modeling_gn_attach","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree_ref","object_id","modifier_ref"],"targets":[{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":1,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0}],"affected":[{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":2,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0},{"id":"673bbdc8-9a78-432d-8dce-167a5580cf73","kind":"modifier","revision":1,"generation":0}],"observations":[{"target":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"981e3201-c142-4a69-a3c7-f9eab337172f":2,"3cf3e12e-e476-4e1e-b462-980c54041283":1,"673bbdc8-9a78-432d-8dce-167a5580cf73":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":14},"digest":"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[2,-0.5,0],"max":[4,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-981e3201-c142-4a69-a3c7-f9eab337172f","kind":"observation","reference":"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f"}]},{"seq":39,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3779,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0}],"affected":[],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":14},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":40,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":743,"contentBytes":532,"renderedBytes":445,"op":"modeling_gn_property","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"scope_forbidden","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"scope_forbidden","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":41,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":4665,"contentBytes":2195,"renderedBytes":1954,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["socket","socket_id","name","value"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0}],"affected":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},{"id":"673bbdc8-9a78-432d-8dce-167a5580cf73","kind":"modifier","revision":1,"generation":0},{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":2,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}},{"target":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"981e3201-c142-4a69-a3c7-f9eab337172f":2,"3cf3e12e-e476-4e1e-b462-980c54041283":1,"673bbdc8-9a78-432d-8dce-167a5580cf73":1,"3be6fb77-36c5-4512-b597-a52bf1af780c":15},"digest":"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[2,-0.5,0],"max":[4,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},{"id":"obs-981e3201-c142-4a69-a3c7-f9eab337172f","kind":"observation","reference":"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f"}]},{"seq":42,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3779,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":43,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":725,"contentBytes":530,"renderedBytes":443,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"input_is_linked","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"input_is_linked","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":44,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":731,"contentBytes":520,"renderedBytes":433,"op":"modeling_gn_value","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"out_of_range","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":45,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":724,"contentBytes":524,"renderedBytes":437,"op":"modeling_gn_default","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"out_of_range","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":46,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3779,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"}]},{"seq":47,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2900,"contentBytes":1537,"renderedBytes":1350,"op":"modeling_gn_value","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["identifier","value","object_id","modifier_ref"],"targets":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0}],"affected":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":3,"generation":0},{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":3,"generation":0}],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":3,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":3,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":3,"3be6fb77-36c5-4512-b597-a52bf1af780c":15},"digest":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4.25,-0.5,0],"max":[-1.75,0.5,0],"size":[2.5,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9"}]},{"seq":48,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":2886,"contentBytes":1535,"renderedBytes":1348,"op":"modeling_gn_value","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["identifier","value","object_id","modifier_ref"],"targets":[{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":2,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0}],"affected":[{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":3,"generation":0},{"id":"673bbdc8-9a78-432d-8dce-167a5580cf73","kind":"modifier","revision":2,"generation":0}],"observations":[{"target":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":3,"generation":0},"view":"evaluated","revisions":{"981e3201-c142-4a69-a3c7-f9eab337172f":3,"3cf3e12e-e476-4e1e-b462-980c54041283":1,"673bbdc8-9a78-432d-8dce-167a5580cf73":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15},"digest":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[0.5,-0.5,0],"max":[5.5,0.5,0],"size":[5,1,0]},"empty":false}}],"artifacts":[{"id":"obs-981e3201-c142-4a69-a3c7-f9eab337172f","kind":"observation","reference":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1"}]},{"seq":49,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3080,"contentBytes":2064,"renderedBytes":1799,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","nodes","links","interfaces","users","counts","truncated"],"targets":[{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[],"artifacts":[]},{"seq":50,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":740,"contentBytes":548,"renderedBytes":461,"op":"modeling_gn_value","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"modeling_revision_conflict","gnPresent":false,"gnPlace":null,"gnKeys":null,"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":51,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":935,"contentBytes":552,"renderedBytes":465,"op":"modeling_gn_inspect","receiptVersion":1,"receiptOk":false,"persistence":null,"failure":{"code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write"},"failureCode":"modeling_revision_conflict","gnPresent":true,"gnPlace":"domain.gn","gnKeys":["error"],"targets":[],"affected":[],"observations":[],"artifacts":[]},{"seq":52,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3813,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":3,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":3,"generation":0},"view":"evaluated","revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":3,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":3,"3be6fb77-36c5-4512-b597-a52bf1af780c":15},"digest":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4.25,-0.5,0],"max":[-1.75,0.5,0],"size":[2.5,1,0]},"empty":false}}],"artifacts":[{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9"}]},{"seq":53,"stage":"ptc-gn","tool":"blender_op","sourceTag":"6223be27f2002ca1","callerSessionTag":"6223be27f2002ca1","callerOriginal":true,"role":"main","hostTag":"00000000000000a2","agentMatch":"parent","ok":true,"valueBytes":3787,"contentBytes":1263,"renderedBytes":1110,"op":"modeling_gn_sample","receiptVersion":1,"receiptOk":true,"persistence":null,"failure":null,"failureCode":null,"gnPresent":true,"gnPlace":"domain.gn","gnKeys":["tree","sample"],"targets":[{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":3,"generation":0},{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0}],"affected":[],"observations":[{"target":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":3,"generation":0},"view":"evaluated","revisions":{"981e3201-c142-4a69-a3c7-f9eab337172f":3,"3cf3e12e-e476-4e1e-b462-980c54041283":1,"673bbdc8-9a78-432d-8dce-167a5580cf73":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15},"digest":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1","coverage":"complete","data":{"space":"world","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[0.5,-0.5,0],"max":[5.5,0.5,0],"size":[5,1,0]},"empty":false}}],"artifacts":[{"id":"obs-981e3201-c142-4a69-a3c7-f9eab337172f","kind":"observation","reference":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1"}]}],"checks":{"bridgeBound":true,"doctor":true,"doctorOnce":true,"attached":true,"gnScenario":true,"gnReceiptField":true,"gnPyBaseAdoptOnly":true,"gnInstanceSamples":true,"gnNegativeDenials":true,"gnRevisions":true,"rolloutConfigured":true,"noInference":true,"preStepRejected":true},"errors":[],"disposed":true,"released":null,"releaseExpected":false,"testProcessStopped":true,"done":true,"error":null,"rolloutConfigured":true,"parentId":"00000000-0000-4000-8000-0000000000a2","gatewayListed":true,"readyStatusChecks":4,"stableCycleMs":1500,"doctorCalls":1,"ptc":{"outerOk":true,"text":"{\"ok\":true,\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"base\":{\"version\":[4,2,23],\"filepath\":\"probe.blend\",\"objects_before\":[\"ProbeCutter\",\"ProbeTarget\"],\"base_count\":2,\"host\":{\"name\":\"GnHost\",\"object\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":1,\"generation\":0},\"mesh\":{\"id\":\"8ce4159b-f3c1-4590-8640-11877c1aef32\",\"kind\":\"mesh\",\"revision\":1,\"generation\":0},\"faces\":6,\"vertices\":8},\"peer\":{\"name\":\"GnPeer\",\"object\":{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":1,\"generation\":0},\"mesh\":{\"id\":\"3cf3e12e-e476-4e1e-b462-980c54041283\",\"kind\":\"mesh\",\"revision\":1,\"generation\":0},\"faces\":6,\"vertices\":8}},\"nodes\":{\"grid\":\"n1\",\"setpos\":\"n2\",\"math\":\"n3\",\"all\":[\"group_input\",\"group_output\",\"n1\",\"n2\",\"n3\"]},\"ports\":{\"gridVX\":\"Vertices X\",\"gridVY\":\"Vertices Y\",\"gridSizeX\":\"Size X\",\"gridSizeY\":\"Size Y\",\"gridMesh\":\"Mesh\",\"setposGeomIn\":\"Geometry\",\"setposGeomOut\":\"Geometry\",\"outGeom\":\"Socket_0\",\"inSpan\":\"Socket_1\",\"mathValue\":\"Value\"},\"controls\":{\"geometry\":{\"identifier\":\"Socket_0\",\"bpy_identifier\":\"Socket_0\",\"name\":\"Geometry\",\"socket_type\":\"NodeSocketGeometry\",\"direction\":\"OUTPUT\",\"default_value\":null,\"min_value\":null,\"max_value\":null},\"span\":{\"identifier\":\"Socket_1\",\"bpy_identifier\":\"Socket_1\",\"name\":\"Span\",\"socket_type\":\"NodeSocketFloat\",\"direction\":\"INPUT\",\"default_value\":2,\"min_value\":0.5,\"max_value\":12},\"readback\":{\"host\":2.5,\"peer\":5}},\"samples\":{\"baseline\":{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"modifier\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0},\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4,-0.5,0],\"max\":[-2,0.5,0],\"size\":[2,1,0]},\"controls\":{\"Socket_1\":2},\"artifact\":{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":14}},\"preDenial\":{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"modifier\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0},\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4,-0.5,0],\"max\":[-2,0.5,0],\"size\":[2,1,0]},\"controls\":{\"Socket_1\":2},\"artifact\":{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":14}},\"sharedWrite\":{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"modifier\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4,-0.5,0],\"max\":[-2,0.5,0],\"size\":[2,1,0]},\"controls\":{\"Socket_1\":2},\"artifact\":{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}},\"postFailure\":{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"modifier\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4,-0.5,0],\"max\":[-2,0.5,0],\"size\":[2,1,0]},\"controls\":{\"Socket_1\":2},\"artifact\":{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}},\"host\":{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"modifier\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":3,\"generation\":0},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"digest\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[-4.25,-0.5,0],\"max\":[-1.75,0.5,0],\"size\":[2.5,1,0]},\"controls\":{\"Socket_1\":2.5},\"artifact\":{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":3,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":3,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}},\"peer\":{\"target\":{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"modifier\":{\"id\":\"673bbdc8-9a78-432d-8dce-167a5580cf73\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},\"digest\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\",\"counts\":{\"vertices\":6,\"edges\":7,\"faces\":2,\"triangles\":4,\"boundary_edges\":6,\"loose_edges\":0,\"objects\":1,\"instances\":0},\"bounds\":{\"min\":[0.5,-0.5,0],\"max\":[5.5,0.5,0],\"size\":[5,1,0]},\"controls\":{\"Socket_1\":5},\"artifact\":{\"id\":\"obs-981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"observation\",\"reference\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\"},\"report\":{\"verdict\":\"pass\",\"complete\":true,\"realizedSupported\":true,\"realizedVertices\":6,\"realizedFaces\":2,\"instances\":0},\"revisions\":{\"981e3201-c142-4a69-a3c7-f9eab337172f\":3,\"3cf3e12e-e476-4e1e-b462-980c54041283\":1,\"673bbdc8-9a78-432d-8dce-167a5580cf73\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}}},\"failures\":{\"sharedScope\":{\"op\":\"modeling_gn_property\",\"code\":\"scope_forbidden\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"shared node tree write requires an explicit shared scope\",\"domainHasGn\":false,\"domainError\":null},\"inputIsLinked\":{\"op\":\"modeling_gn_default\",\"code\":\"input_is_linked\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"input socket 'Size X' (Size X) is linked\",\"domainHasGn\":false,\"domainError\":null},\"outOfRangeValue\":{\"op\":\"modeling_gn_value\",\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"Span=99.0 is out of range; legal domain: >= 0.5 and <= 12.0\",\"domainHasGn\":false,\"domainError\":null},\"outOfRangeDefault\":{\"op\":\"modeling_gn_default\",\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"Vertices X=0 is out of range; legal domain: >= 1\",\"domainHasGn\":false,\"domainError\":null},\"staleValue\":{\"op\":\"modeling_gn_value\",\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"resource revision mismatch\",\"domainHasGn\":false,\"domainError\":null},\"staleInspect\":{\"op\":\"modeling_gn_inspect\",\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\",\"detail\":\"resource revision mismatch\",\"domainHasGn\":true,\"domainError\":{\"code\":\"modeling_revision_conflict\",\"expected_revision\":14,\"current_revision\":15},\"error\":{\"code\":\"modeling_revision_conflict\",\"expected_revision\":14,\"current_revision\":15}}},\"revisions\":{\"writes\":[{\"label\":\"add-GeometryNodeMeshGrid\",\"treeBefore\":1,\"treeAfter\":2},{\"label\":\"add-GeometryNodeSetPosition\",\"treeBefore\":2,\"treeAfter\":3},{\"label\":\"add-ShaderNodeMath\",\"treeBefore\":3,\"treeAfter\":4},{\"label\":\"property-multiply\",\"treeBefore\":4,\"treeAfter\":5},{\"label\":\"default-vx\",\"treeBefore\":5,\"treeAfter\":6},{\"label\":\"default-vy\",\"treeBefore\":6,\"treeAfter\":7},{\"label\":\"default-sizey\",\"treeBefore\":7,\"treeAfter\":8},{\"label\":\"default-math-value\",\"treeBefore\":8,\"treeAfter\":9},{\"label\":\"expose-geometry\",\"treeBefore\":9,\"treeAfter\":10},{\"label\":\"expose-span\",\"treeBefore\":10,\"treeAfter\":11},{\"label\":\"connect-grid-setpos\",\"treeBefore\":11,\"treeAfter\":12},{\"label\":\"connect-setpos-output\",\"treeBefore\":12,\"treeAfter\":13},{\"label\":\"connect-span-sizex\",\"treeBefore\":13,\"treeAfter\":14},{\"label\":\"default-shared\",\"treeBefore\":14,\"treeAfter\":15}],\"create\":{\"objectBefore\":1,\"objectAfter\":2,\"treeRevision\":1,\"modifierRevision\":1},\"exposeSpan\":{\"treeBefore\":10,\"treeAfter\":11,\"modifierBefore\":1,\"modifierAfter\":2},\"attach\":{\"peerBefore\":1,\"peerAfter\":2,\"treeBefore\":14,\"treeAfter\":14,\"modifierRevision\":1},\"values\":{\"host\":{\"objectBefore\":2,\"objectAfter\":3,\"modifierBefore\":2,\"modifierAfter\":3},\"peer\":{\"objectBefore\":2,\"objectAfter\":3,\"modifierBefore\":1,\"modifierAfter\":2}},\"stale\":{\"treeBeforeShared\":14,\"treeCurrent\":15,\"valueExpected\":2,\"valueCurrent\":3,\"inspectExpected\":14,\"inspectCurrent\":15},\"failures\":{\"treeRevisionStable\":true,\"postFailureDigestStable\":true,\"staleValueTargetRevision\":2,\"staleValueCurrentRevision\":3},\"final\":{\"tree\":15,\"host\":3,\"peer\":3,\"hostModifier\":3,\"peerModifier\":2,\"staleTree\":14}},\"pyPayload\":{\"baseOnly\":true,\"lines\":29,\"bytes\":1831},\"steps\":[{\"step\":\"base\",\"detail\":{\"host\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":1,\"generation\":0},\"peer\":{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":1,\"generation\":0},\"pyBytes\":1831}},{\"step\":\"catalog-grid\",\"detail\":{\"hits\":12,\"total\":14,\"hit\":\"GeometryNodeMeshGrid\"}},{\"step\":\"catalog-math\",\"detail\":{\"hits\":4,\"choices\":16}},{\"step\":\"create\",\"detail\":{\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":1,\"generation\":0},\"host\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"hostModifier\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}}},{\"step\":\"nodes\",\"detail\":{\"grid\":\"n1\",\"setpos\":\"n2\",\"math\":\"n3\",\"all\":[\"group_input\",\"group_output\",\"n1\",\"n2\",\"n"},"ptcGn":{"ok":true,"opsCount":45,"ops":["modeling_gn_catalog","modeling_gn_catalog","modeling_gn_create","modeling_gn_add","modeling_gn_inspect","modeling_gn_add","modeling_gn_inspect","modeling_gn_add","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_property","modeling_gn_default","modeling_gn_default","modeling_gn_default","modeling_gn_default","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_expose","modeling_gn_expose","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_connect","modeling_gn_connect","modeling_gn_connect","modeling_gn_inspect","modeling_gn_inspect","modeling_gn_sample","modeling_gn_attach","modeling_gn_sample","modeling_gn_property","modeling_gn_default","modeling_gn_sample","modeling_gn_default","modeling_gn_value","modeling_gn_default","modeling_gn_sample","modeling_gn_value","modeling_gn_value","modeling_gn_inspect","modeling_gn_value","modeling_gn_inspect","modeling_gn_sample","modeling_gn_sample"],"pyCalls":1,"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"nodes":{"grid":"n1","setpos":"n2","math":"n3","all":["group_input","group_output","n1","n2","n3"]},"ports":{"gridVX":"Vertices X","gridVY":"Vertices Y","gridSizeX":"Size X","gridSizeY":"Size Y","gridMesh":"Mesh","setposGeomIn":"Geometry","setposGeomOut":"Geometry","outGeom":"Socket_0","inSpan":"Socket_1","mathValue":"Value"},"controls":{"geometry":{"identifier":"Socket_0","bpy_identifier":"Socket_0","name":"Geometry","socket_type":"NodeSocketGeometry","direction":"OUTPUT","default_value":null,"min_value":null,"max_value":null},"span":{"identifier":"Socket_1","bpy_identifier":"Socket_1","name":"Span","socket_type":"NodeSocketFloat","direction":"INPUT","default_value":2,"min_value":0.5,"max_value":12},"readback":{"host":2.5,"peer":5}},"failures":{"sharedScope":{"op":"modeling_gn_property","code":"scope_forbidden","scene_changed":false,"recovery":"rejected_before_write","detail":"shared node tree write requires an explicit shared scope","domainHasGn":false,"domainError":null},"inputIsLinked":{"op":"modeling_gn_default","code":"input_is_linked","scene_changed":false,"recovery":"rejected_before_write","detail":"input socket 'Size X' (Size X) is linked","domainHasGn":false,"domainError":null},"outOfRangeValue":{"op":"modeling_gn_value","code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write","detail":"Span=99.0 is out of range; legal domain: >= 0.5 and <= 12.0","domainHasGn":false,"domainError":null},"outOfRangeDefault":{"op":"modeling_gn_default","code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write","detail":"Vertices X=0 is out of range; legal domain: >= 1","domainHasGn":false,"domainError":null},"staleValue":{"op":"modeling_gn_value","code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write","detail":"resource revision mismatch","domainHasGn":false,"domainError":null},"staleInspect":{"op":"modeling_gn_inspect","code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write","detail":"resource revision mismatch","domainHasGn":true,"domainError":{"code":"modeling_revision_conflict","expected_revision":14,"current_revision":15},"error":{"code":"modeling_revision_conflict","expected_revision":14,"current_revision":15}}},"samples":{"baseline":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":14}},"preDenial":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":14}},"sharedWrite":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15}},"postFailure":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15}},"host":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":3,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":3,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"digest":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4.25,-0.5,0],"max":[-1.75,0.5,0],"size":[2.5,1,0]},"controls":{"Socket_1":2.5},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":3,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":3,"3be6fb77-36c5-4512-b597-a52bf1af780c":15}},"peer":{"target":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":3,"generation":0},"modifier":{"id":"673bbdc8-9a78-432d-8dce-167a5580cf73","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"digest":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[0.5,-0.5,0],"max":[5.5,0.5,0],"size":[5,1,0]},"controls":{"Socket_1":5},"artifact":{"id":"obs-981e3201-c142-4a69-a3c7-f9eab337172f","kind":"observation","reference":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"981e3201-c142-4a69-a3c7-f9eab337172f":3,"3cf3e12e-e476-4e1e-b462-980c54041283":1,"673bbdc8-9a78-432d-8dce-167a5580cf73":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15}}},"pyPayload":{"baseOnly":true,"lines":29,"bytes":1831},"steps":[{"step":"base","detail":{"host":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":1,"generation":0},"peer":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":1,"generation":0},"pyBytes":1831}},{"step":"catalog-grid","detail":{"hits":12,"total":14,"hit":"GeometryNodeMeshGrid"}},{"step":"catalog-math","detail":{"hits":4,"choices":16}},{"step":"create","detail":{"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":1,"generation":0},"host":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"hostModifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}}},{"step":"nodes","detail":{"grid":"n1","setpos":"n2","math":"n3","all":["group_input","group_output","n1","n2","n3"]}},{"step":"grid-ports","detail":{"vx":{"id":"Vertices X","handle":"n1:input:Vertices X","type":"NodeSocketInt"},"vy":{"id":"Vertices Y","handle":"n1:input:Vertices Y","type":"NodeSocketInt"},"sizeX":{"id":"Size X","handle":"n1:input:Size X","type":"NodeSocketFloatDistance"},"sizeY":{"id":"Size Y","handle":"n1:input:Size Y","type":"NodeSocketFloatDistance"},"mesh":{"id":"Mesh","handle":"n1:output:Mesh","type":"NodeSocketGeometry"}}},{"step":"math-props","detail":{"operation":"ADD","valueId":"Value","valueHandle":"n3:input:Value"}},{"step":"defaults","detail":{"grid":{"vx":3,"vy":2,"sizeY":1},"math":{"operation":"MULTIPLY","value":2}}},{"step":"expose","detail":{"geometry":{"identifier":"Socket_0","bpy_identifier":"Socket_0","name":"Geometry","socket_type":"NodeSocketGeometry","direction":"OUTPUT","default_value":null,"min_value":null,"max_value":null},"span":{"identifier":"Socket_1","bpy_identifier":"Socket_1","name":"Span","socket_type":"NodeSocketFloat","direction":"INPUT","default_value":2,"min_value":0.5,"max_value":12},"seededValue":2,"hostModifierRevision":2}},{"step":"links","detail":{"links":["group_input:output:Socket_1->n1:input:Size X","n1:output:Mesh->n2:input:Geometry","n2:output:Geometry->group_output:input:Socket_0"],"counts":{"nodes":5,"links":3,"interfaces":2,"users":1}}},{"step":"sample-baseline","detail":{"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2}}},{"step":"attach","detail":{"peer":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":2,"generation":0},"peerModifier":{"id":"673bbdc8-9a78-432d-8dce-167a5580cf73","kind":"modifier","revision":1,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0}}},{"step":"deny-shared","detail":{"code":"scope_forbidden","detail":"shared node tree write requires an explicit shared scope"}},{"step":"shared-allowed","detail":{"treeRevision":15}},{"step":"deny-linked","detail":{"code":"input_is_linked","detail":"input socket 'Size X' (Size X) is linked"}},{"step":"deny-range","detail":{"value":"out_of_range","default":"out_of_range"}},{"step":"values","detail":{"host":2.5,"peer":5,"treeRevision":15}},{"step":"stale-rejections","detail":{"treeBeforeShared":14,"treeCurrent":15,"valueExpected":2,"valueCurrent":3,"inspectExpected":14,"inspectCurrent":15}}],"base":{"version":[4,2,23],"filepath":"probe.blend","objects_before":["ProbeCutter","ProbeTarget"],"base_count":2,"host":{"name":"GnHost","object":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":1,"generation":0},"mesh":{"id":"8ce4159b-f3c1-4590-8640-11877c1aef32","kind":"mesh","revision":1,"generation":0},"base_faces":6,"base_vertices":8},"peer":{"name":"GnPeer","object":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":1,"generation":0},"mesh":{"id":"3cf3e12e-e476-4e1e-b462-980c54041283","kind":"mesh","revision":1,"generation":0},"base_faces":6,"base_vertices":8}},"revisions":{"writes":[{"label":"add-GeometryNodeMeshGrid","treeBefore":1,"treeAfter":2},{"label":"add-GeometryNodeSetPosition","treeBefore":2,"treeAfter":3},{"label":"add-ShaderNodeMath","treeBefore":3,"treeAfter":4},{"label":"property-multiply","treeBefore":4,"treeAfter":5},{"label":"default-vx","treeBefore":5,"treeAfter":6},{"label":"default-vy","treeBefore":6,"treeAfter":7},{"label":"default-sizey","treeBefore":7,"treeAfter":8},{"label":"default-math-value","treeBefore":8,"treeAfter":9},{"label":"expose-geometry","treeBefore":9,"treeAfter":10},{"label":"expose-span","treeBefore":10,"treeAfter":11},{"label":"connect-grid-setpos","treeBefore":11,"treeAfter":12},{"label":"connect-setpos-output","treeBefore":12,"treeAfter":13},{"label":"connect-span-sizex","treeBefore":13,"treeAfter":14},{"label":"default-shared","treeBefore":14,"treeAfter":15}],"create":{"objectBefore":1,"objectAfter":2,"treeRevision":1,"modifierRevision":1},"exposeSpan":{"treeBefore":10,"treeAfter":11,"modifierBefore":1,"modifierAfter":2},"attach":{"peerBefore":1,"peerAfter":2,"treeBefore":14,"treeAfter":14,"modifierRevision":1},"values":{"host":{"objectBefore":2,"objectAfter":3,"modifierBefore":2,"modifierAfter":3},"peer":{"objectBefore":2,"objectAfter":3,"modifierBefore":1,"modifierAfter":2}},"stale":{"treeBeforeShared":14,"treeCurrent":15,"valueExpected":2,"valueCurrent":3,"inspectExpected":14,"inspectCurrent":15},"failures":{"treeRevisionStable":true,"postFailureDigestStable":true,"staleValueTargetRevision":2,"staleValueCurrentRevision":3},"final":{"tree":15,"host":3,"peer":3,"hostModifier":3,"peerModifier":2,"staleTree":14}},"allSuccessHaveGn":true,"pyBaseAdoptOnly":true,"instanceSamplesDiffer":true,"negativeDenialsOk":true,"revisionsOk":true,"receiptSizes":[{"index":1,"op":"modeling_gn_catalog","renderedBytes":5688,"valueBytes":5851,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":2,"op":"modeling_gn_catalog","renderedBytes":2660,"valueBytes":2823,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":3,"op":"modeling_gn_create","renderedBytes":1418,"valueBytes":2854,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":4,"op":"modeling_gn_add","renderedBytes":1758,"valueBytes":3368,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":5,"op":"modeling_gn_inspect","renderedBytes":1063,"valueBytes":1728,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":6,"op":"modeling_gn_add","renderedBytes":1824,"valueBytes":3290,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":7,"op":"modeling_gn_inspect","renderedBytes":1235,"valueBytes":1933,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":8,"op":"modeling_gn_add","renderedBytes":1689,"valueBytes":3133,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":9,"op":"modeling_gn_inspect","renderedBytes":1389,"valueBytes":2098,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":10,"op":"modeling_gn_inspect","renderedBytes":1599,"valueBytes":2171,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":11,"op":"modeling_gn_inspect","renderedBytes":1358,"valueBytes":1784,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":12,"op":"modeling_gn_property","renderedBytes":1226,"valueBytes":2657,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":13,"op":"modeling_gn_default","renderedBytes":1222,"valueBytes":2686,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":14,"op":"modeling_gn_default","renderedBytes":1222,"valueBytes":2686,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":15,"op":"modeling_gn_default","renderedBytes":1222,"valueBytes":2674,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":16,"op":"modeling_gn_default","renderedBytes":1222,"valueBytes":2671,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":17,"op":"modeling_gn_inspect","renderedBytes":1599,"valueBytes":2171,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":18,"op":"modeling_gn_inspect","renderedBytes":1356,"valueBytes":1787,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":19,"op":"modeling_gn_expose","renderedBytes":1352,"valueBytes":2809,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":20,"op":"modeling_gn_expose","renderedBytes":1363,"valueBytes":2966,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":21,"op":"modeling_gn_inspect","renderedBytes":953,"valueBytes":1443,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":22,"op":"modeling_gn_inspect","renderedBytes":956,"valueBytes":1406,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":23,"op":"modeling_gn_inspect","renderedBytes":1581,"valueBytes":2025,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":24,"op":"modeling_gn_connect","renderedBytes":1264,"valueBytes":2682,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":25,"op":"modeling_gn_connect","renderedBytes":1278,"valueBytes":2804,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":26,"op":"modeling_gn_connect","renderedBytes":1275,"valueBytes":2791,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":27,"op":"modeling_gn_inspect","renderedBytes":1639,"valueBytes":2810,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":28,"op":"modeling_gn_inspect","renderedBytes":1599,"valueBytes":2172,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":29,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3779,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":30,"op":"modeling_gn_attach","renderedBytes":1515,"valueBytes":3139,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":31,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3779,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":32,"op":"modeling_gn_property","renderedBytes":445,"valueBytes":743,"gnPresent":false,"gnPlace":null,"failureCode":"scope_forbidden"},{"index":33,"op":"modeling_gn_default","renderedBytes":1954,"valueBytes":4665,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":34,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3779,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":35,"op":"modeling_gn_default","renderedBytes":443,"valueBytes":725,"gnPresent":false,"gnPlace":null,"failureCode":"input_is_linked"},{"index":36,"op":"modeling_gn_value","renderedBytes":433,"valueBytes":731,"gnPresent":false,"gnPlace":null,"failureCode":"out_of_range"},{"index":37,"op":"modeling_gn_default","renderedBytes":437,"valueBytes":724,"gnPresent":false,"gnPlace":null,"failureCode":"out_of_range"},{"index":38,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3779,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":39,"op":"modeling_gn_value","renderedBytes":1350,"valueBytes":2900,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":40,"op":"modeling_gn_value","renderedBytes":1348,"valueBytes":2886,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":41,"op":"modeling_gn_inspect","renderedBytes":1799,"valueBytes":3080,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":42,"op":"modeling_gn_value","renderedBytes":461,"valueBytes":740,"gnPresent":false,"gnPlace":null,"failureCode":"modeling_revision_conflict"},{"index":43,"op":"modeling_gn_inspect","renderedBytes":465,"valueBytes":935,"gnPresent":true,"gnPlace":"domain.gn","failureCode":"modeling_revision_conflict"},{"index":44,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3813,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null},{"index":45,"op":"modeling_gn_sample","renderedBytes":1110,"valueBytes":3787,"gnPresent":true,"gnPlace":"domain.gn","failureCode":null}],"renderedSamples":{"1-modeling_gn_catalog":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_catalog\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_catalog\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"search\":{\"degraded\":false,\"truncated\":true,\"total\":14,\"returned\":12,\"limit\":12,\"offset\":0,\"query\":\"grid\",\"hits\":[{\"description_missing\":false,\"score\":6,\"id\":\"GeometryNodeMeshGrid\",\"label\":\"Grid\",\"description\":\"Generate a planar mesh on the XY plane\",\"category\":\"geometry\",\"keywords\":[\"grid\",\"lattice\",\"plane\",\"custom\"],\"matched_fields\":[\"id\",\"keywords\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeDistributePointsInGrid\",\"label\":\"Distribute Points in Grid\",\"description\":\"Generate points inside a volume grid\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"density_random\",\"random\",\"density_grid\",\"grid\"],\"matched_fields\":[\"description\",\"id\",\"keywords\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"mode\":[\"DENSITY_RANDOM\",\"DENSITY_GRID\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeGetNamedGrid\",\"label\":\"Get Named Grid\",\"description\":\"Get volume grid from a volume geometry with the specified name\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"float\",\"int\",\"integer\",\"boolean\",\"vector\",\"rotation\",\"matrix\",\"string\",\"menu\",\"rgba\",\"color\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"INT\",\"BOOLEAN\",\"VECTOR\",\"ROTATION\",\"MATRIX\",\"STRING\",\"MENU\",\"RGBA\",\"OBJECT\",\"IMAGE\",\"GEOMETRY\",\"COLLECTION\",\"TEXTURE\",\"MATERIAL\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeGridToMesh\",\"label\":\"Grid to Mesh\",\"description\":\"Generate a mesh on the \\\"surface\\\" of a volume grid\",\"category\":\"geometry\",\"keywords\":[\"custom\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeMeshToDensityGrid\",\"label\":\"Mesh to Density Grid\",\"description\":\"Create a filled volume grid from a mesh\",\"category\":\"geometry\",\"keywords\":[\"custom\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeMeshToSDFGrid\",\"label\":\"Mesh to SDF Grid\",\"description\":\"Create a signed distance volume grid from a mesh\",\"category\":\"geometry\",\"keywords\":[\"custom\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodePointsToSDFGrid\",\"label\":\"Points to SDF Grid\",\"description\":\"Create a signed distance volume grid from points\",\"category\":\"geometry\",\"keywords\":[\"custom\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeSDFGridBoolean\",\"label\":\"SDF Grid Boolean\",\"description\":\"Cut, subtract, or join multiple SDF volume grid inputs\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"intersect\",\"union\",\"difference\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"operation\":[\"INTERSECT\",\"UNION\",\"DIFFERENCE\"]}},{\"description_missing\":true,\"score\":4,\"id\":\"GeometryNodeSampleGrid\",\"label\":\"Sample Grid\",\"description\":\"\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"float\",\"int\",\"integer\",\"boolean\",\"vector\",\"rotation\",\"matrix\",\"string\",\"menu\",\"rgba\",\"color\"],\"matched_fields\":[\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"INT\",\"BOOLEAN\",\"VECTOR\",\"ROTATION\",\"MATRIX\",\"STRING\",\"MENU\",\"RGBA\",\"OBJECT\",\"IMAGE\",\"GEOMETRY\",\"COLLECTION\",\"TEXTURE\",\"MATERIAL\"],\"interpolation_mode\":[\"NEAREST\",\"TRILINEAR\",\"TRIQUADRATIC\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeSampleGridIndex\",\"label\":\"Sample Grid Index\",\"description\":\"Retrieve volume grid values at specific voxels\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"float\",\"int\",\"integer\",\"boolean\",\"vector\",\"rotation\",\"matrix\",\"string\",\"menu\",\"rgba\",\"color\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"INT\",\"BOOLEAN\",\"VECTOR\",\"ROTATION\",\"MATRIX\",\"STRING\",\"MENU\",\"RGBA\",\"OBJECT\",\"IMAGE\",\"GEOMETRY\",\"COLLECTION\",\"TEXTURE\",\"MATERIAL\"]}},{\"description_missing\":false,\"score\":4,\"id\":\"GeometryNodeStoreNamedGrid\",\"label\":\"Store Named Grid\",\"description\":\"Store grid data in a volume geometry with the specified name\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"float\",\"int\",\"integer\",\"float_vector\",\"vector\",\"float_color\",\"color\",\"byte_color\",\"byte color\",\"byte\",\"string\"],\"matched_fields\":[\"description\",\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"INT\",\"FLOAT_VECTOR\",\"FLOAT_COLOR\",\"BYTE_COLOR\",\"STRING\",\"BOOLEAN\",\"FLOAT2\",\"INT8\",\"INT32_2D\",\"QUATERNION\",\"FLOAT4X4\"]}},{\"description_missing\":false,\"score\":3,\"id\":\"GeometryNodeDistributePointsInVolume\",\"label\":\"Distribute Points in Volume\",\"description\":\"Generate points inside a volume\",\"category\":\"geometry\",\"keywords\":[\"custom\",\"density_random\",\"random\",\"density_grid\",\"grid\"],\"matched_fields\":[\"keywords\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"mode\":[\"DENSITY_RANDOM\",\"DENSITY_GRID\"]}}]},\"catalog\":{\"available\":true,\"degraded\":false,\"schema_version\":1,\"candidates\":237,\"creatable\":234,\"missing_descriptions\":40,\"excluded\":3,\"blender_version\":\"4.2.23 LTS\",\"version_identity\":\"4.2.23 LTS|release|d0cbe84903e8\"}}}","2-modeling_gn_catalog":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_catalog\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_catalog\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"search\":{\"degraded\":false,\"truncated\":false,\"total\":4,\"returned\":4,\"limit\":12,\"offset\":0,\"query\":\"multiply\",\"hits\":[{\"description_missing\":true,\"score\":4,\"id\":\"FunctionNodeMatrixMultiply\",\"label\":\"Multiply Matrices\",\"description\":\"\",\"category\":\"function\",\"keywords\":[\"custom\"],\"matched_fields\":[\"id\",\"label\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"]}},{\"description_missing\":false,\"score\":3,\"id\":\"ShaderNodeMath\",\"label\":\"Math\",\"description\":\"Perform math operations\",\"category\":\"shader_math\",\"keywords\":[\"math\",\"arithmetic\",\"operation\",\"custom\",\"add\",\"subtract\",\"multiply\",\"divide\",\"multiply_add\",\"multiply add\",\"power\",\"logarithm\"],\"matched_fields\":[\"keywords\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"operation\":[\"ADD\",\"SUBTRACT\",\"MULTIPLY\",\"DIVIDE\",\"MULTIPLY_ADD\",\"POWER\",\"LOGARITHM\",\"SQRT\",\"INVERSE_SQRT\",\"ABSOLUTE\",\"EXPONENT\",\"MINIMUM\",\"MAXIMUM\",\"LESS_THAN\",\"GREATER_THAN\",\"SIGN\"]}},{\"description_missing\":false,\"score\":3,\"id\":\"ShaderNodeMix\",\"label\":\"Mix\",\"description\":\"Mix values by a factor\",\"category\":\"shader_math\",\"keywords\":[\"custom\",\"float\",\"vector\",\"rgba\",\"color\",\"rotation\",\"uniform\",\"non_uniform\",\"non-uniform\",\"mix\",\"darken\",\"multiply\"],\"matched_fields\":[\"keywords\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"data_type\":[\"FLOAT\",\"VECTOR\",\"RGBA\",\"ROTATION\"],\"factor_mode\":[\"UNIFORM\",\"NON_UNIFORM\"],\"blend_type\":[\"MIX\",\"DARKEN\",\"MULTIPLY\",\"BURN\",\"LIGHTEN\",\"SCREEN\",\"DODGE\",\"ADD\",\"OVERLAY\",\"SOFT_LIGHT\",\"LINEAR_LIGHT\",\"DIFFERENCE\",\"EXCLUSION\",\"SUBTRACT\",\"DIVIDE\",\"HUE\"]}},{\"description_missing\":false,\"score\":3,\"id\":\"ShaderNodeVectorMath\",\"label\":\"Vector Math\",\"description\":\"Perform vector math operation\",\"category\":\"shader_math\",\"keywords\":[\"vector math\",\"vector\",\"operation\",\"custom\",\"add\",\"subtract\",\"multiply\",\"divide\",\"multiply_add\",\"multiply add\",\"cross_product\",\"cross product\"],\"matched_fields\":[\"keywords\"],\"properties\":{\"type\":[\"CUSTOM\"],\"bl_static_type\":[\"CUSTOM\"],\"operation\":[\"ADD\",\"SUBTRACT\",\"MULTIPLY\",\"DIVIDE\",\"MULTIPLY_ADD\",\"CROSS_PRODUCT\",\"PROJECT\",\"REFLECT\",\"REFRACT\",\"FACEFORWARD\",\"DOT_PRODUCT\",\"DISTANCE\",\"LENGTH\",\"SCALE\",\"NORMALIZE\",\"ABSOLUTE\"]}}]},\"catalog\":{\"available\":true,\"degraded\":false,\"schema_version\":1,\"candidates\":237,\"creatable\":234,\"missing_descriptions\":40,\"excluded\":3,\"blender_version\":\"4.2.23 LTS\",\"version_identity\":\"4.2.23 LTS|release|d0cbe84903e8\"}}}","3-modeling_gn_create":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_create\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_create\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":1,\"generation\":0}],\"affected\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":1,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":1}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"modifier_ref\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},\"tree_ref\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":1,\"generation\":0}}}}","4-modeling_gn_add":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":1,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":2,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":2}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[{\"handle\":\"n1:input:Size X\",\"type\":\"NodeSocketFloatDistance\",\"linked\":false},{\"handle\":\"n1:input:Size Y\",\"type\":\"NodeSocketFloatDistance\",\"linked\":false},{\"handle\":\"n1:input:Vertices X\",\"type\":\"NodeSocketInt\",\"linked\":false},{\"handle\":\"n1:input:Vertices Y\",\"type\":\"NodeSocketInt\",\"linked\":false}],\"outputs\":[{\"handle\":\"n1:output:Mesh\",\"id\":\"Mesh\",\"name\":\"Mesh\",\"type\":\"NodeSocketGeometry\",\"linked\":false},{\"handle\":\"n1:output:UV Map\",\"type\":\"NodeSocketVector\",\"linked\":false}]}}}}","5-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":2,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]}],\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":2,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"modifier_ref\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}}]}}}","6-modeling_gn_add":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":2,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":3,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":3}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[{\"handle\":\"n2:input:Geometry\",\"id\":\"Geometry\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"linked\":false},{\"handle\":\"n2:input:Selection\",\"id\":\"Selection\",\"name\":\"Selection\",\"type\":\"NodeSocketBool\",\"linked\":false},{\"handle\":\"n2:input:Position\",\"id\":\"Position\",\"name\":\"Position\",\"type\":\"NodeSocketVector\",\"linked\":false},{\"handle\":\"n2:input:Offset\",\"id\":\"Offset\",\"name\":\"Offset\",\"type\":\"NodeSocketVectorTranslation\",\"linked\":false}],\"outputs\":[{\"handle\":\"n2:output:Geometry\",\"id\":\"Geometry\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"linked\":false}]}}}}","7-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":3,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]},{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[\"n2:input:Geometry\",\"n2:input:Selection\",\"n2:input:Position\",\"n2:input:Offset\"],\"outputs\":[\"n2:output:Geometry\"]}],\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":3,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"modifier_ref\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}}]}}}","8-modeling_gn_add":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_add\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":3,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":4}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[{\"handle\":\"n3:input:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"linked\":false},{\"handle\":\"n3:input:Value_001\",\"id\":\"Value_001\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"linked\":false},{\"handle\":\"n3:input:Value_002\",\"id\":\"Value_002\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"linked\":false}],\"outputs\":[{\"handle\":\"n3:output:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"linked\":false}]}}}}","9-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]},{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[\"n2:input:Geometry\",\"n2:input:Selection\",\"n2:input:Position\",\"n2:input:Offset\"],\"outputs\":[\"n2:output:Geometry\"]},{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[\"n3:input:Value\",\"n3:input:Value_001\",\"n3:input:Value_002\"],\"outputs\":[\"n3:output:Value\"]}],\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":4,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"modifier_ref\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}}]}}}","10-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[{\"handle\":\"n1:input:Size X\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Size Y\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Vertices X\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":2,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":3},{\"handle\":\"n1:input:Vertices Y\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":3,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":3}],\"outputs\":[{\"handle\":\"n1:output:Mesh\",\"id\":\"Mesh\",\"name\":\"Mesh\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false},{\"handle\":\"n1:output:UV Map\",\"type\":\"NodeSocketVector\",\"kind\":\"VECTOR\",\"direction\":\"output\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]}]},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":4,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","11-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[{\"handle\":\"n3:input:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0.5},{\"handle\":\"n3:input:Value_001\",\"id\":\"Value_001\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0.5},{\"handle\":\"n3:input:Value_002\",\"id\":\"Value_002\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":2,\"enabled\":false,\"multi_input\":false,\"linked\":false,\"default\":0.5}],\"outputs\":[{\"handle\":\"n3:output:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0}]},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":4,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","12-modeling_gn_property":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_property\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_property\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":4,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":5,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":5}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"node\":\"n3\"}}}","13-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":5,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":6,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":6}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"value\":3}}}","14-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":6,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":7,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":7}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"value\":2}}}","15-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":7,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":8,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":8}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"value\":1}}}","16-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":8,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":9,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":9}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"value\":2}}}","17-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":9,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[{\"handle\":\"n1:input:Size X\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Size Y\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Vertices X\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":2,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":3},{\"handle\":\"n1:input:Vertices Y\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":3,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":2}],\"outputs\":[{\"handle\":\"n1:output:Mesh\",\"id\":\"Mesh\",\"name\":\"Mesh\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false},{\"handle\":\"n1:output:UV Map\",\"type\":\"NodeSocketVector\",\"kind\":\"VECTOR\",\"direction\":\"output\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]}]},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":9,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","18-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":9,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[{\"handle\":\"n3:input:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":2},{\"handle\":\"n3:input:Value_001\",\"id\":\"Value_001\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0.5},{\"handle\":\"n3:input:Value_002\",\"id\":\"Value_002\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":2,\"enabled\":false,\"multi_input\":false,\"linked\":false,\"default\":0.5}],\"outputs\":[{\"handle\":\"n3:output:Value\",\"id\":\"Value\",\"name\":\"Value\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0}]},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":9,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","19-modeling_gn_expose":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_expose\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_expose\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":9,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":10,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":10}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"interface\":{\"identifier\":\"Socket_0\",\"bpy_identifier\":\"Socket_0\",\"name\":\"Geometry\",\"socket_type\":\"NodeSocketGeometry\",\"direction\":\"OUTPUT\"}}}}","20-modeling_gn_expose":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_expose\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_expose\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":10,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":11}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"interface\":{\"identifier\":\"Socket_1\",\"bpy_identifier\":\"Socket_1\",\"name\":\"Span\",\"socket_type\":\"NodeSocketFloat\",\"direction\":\"INPUT\",\"default_value\":2}}}}","21-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[{\"handle\":\"group_output:input:Socket_0\",\"id\":\"Socket_0\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false},{\"handle\":\"group_output:input:__extend__\",\"id\":\"__extend__\",\"type\":\"NodeSocketVirtual\",\"kind\":\"CUSTOM\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false}]},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":11,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","22-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[{\"handle\":\"group_input:output:Socket_1\",\"id\":\"Socket_1\",\"name\":\"Span\",\"type\":\"NodeSocketFloat\",\"kind\":\"VALUE\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":0},{\"handle\":\"group_input:output:__extend__\",\"id\":\"__extend__\",\"type\":\"NodeSocketVirtual\",\"kind\":\"CUSTOM\",\"direction\":\"output\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false}]},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":11,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","23-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[{\"handle\":\"n2:input:Geometry\",\"id\":\"Geometry\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false},{\"handle\":\"n2:input:Selection\",\"id\":\"Selection\",\"name\":\"Selection\",\"type\":\"NodeSocketBool\",\"kind\":\"BOOLEAN\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":true},{\"handle\":\"n2:input:Position\",\"id\":\"Position\",\"name\":\"Position\",\"type\":\"NodeSocketVector\",\"kind\":\"VECTOR\",\"direction\":\"input\",\"index\":2,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]},{\"handle\":\"n2:input:Offset\",\"id\":\"Offset\",\"name\":\"Offset\",\"type\":\"NodeSocketVectorTranslation\",\"kind\":\"VECTOR\",\"direction\":\"input\",\"index\":3,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]}],\"outputs\":[{\"handle\":\"n2:output:Geometry\",\"id\":\"Geometry\",\"name\":\"Geometry\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":false}]},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":11,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","24-modeling_gn_connect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":11,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":12,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":12}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"203abaf4dd06aec19cd5dc0da54a4b6a9a99601426576baec0fb5c400c958d06\"}],\"gn\":{\"handles\":{\"from\":\"n1:output:Mesh\",\"to\":\"n2:input:Geometry\"}}}","25-modeling_gn_connect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":12,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":13,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"00555d89df740a66b51b5fadd345f0b0d867606c32cbb390e0f6532334e0f649\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":13}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"00555d89df740a66b51b5fadd345f0b0d867606c32cbb390e0f6532334e0f649\"}],\"gn\":{\"handles\":{\"from\":\"n2:output:Geometry\",\"to\":\"group_output:input:Socket_0\"}}}","26-modeling_gn_connect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_connect\",\"persistence\":null,\"targets\":1,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":13,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":14}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"from\":\"group_input:output:Socket_1\",\"to\":\"n1:input:Size X\"}}}","27-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:Socket_1\",\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:Socket_0\",\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]},{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[\"n2:input:Geometry\",\"n2:input:Selection\",\"n2:input:Position\",\"n2:input:Offset\"],\"outputs\":[\"n2:output:Geometry\"]},{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[\"n3:input:Value\",\"n3:input:Value_001\",\"n3:input:Value_002\"],\"outputs\":[\"n3:output:Value\"]}],\"links\":[{\"from\":\"group_input:output:Socket_1\",\"to\":\"n1:input:Size X\"},{\"from\":\"n1:output:Mesh\",\"to\":\"n2:input:Geometry\"},{\"from\":\"n2:output:Geometry\",\"to\":\"group_output:input:Socket_0\"}],\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":14,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"modifier_ref\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}}]}}}","28-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"node\":{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[{\"handle\":\"n1:input:Size X\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":true,\"default\":1},{\"handle\":\"n1:input:Size Y\",\"type\":\"NodeSocketFloatDistance\",\"kind\":\"VALUE\",\"direction\":\"input\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":1},{\"handle\":\"n1:input:Vertices X\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":2,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":3},{\"handle\":\"n1:input:Vertices Y\",\"type\":\"NodeSocketInt\",\"kind\":\"INT\",\"direction\":\"input\",\"index\":3,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":2}],\"outputs\":[{\"handle\":\"n1:output:Mesh\",\"id\":\"Mesh\",\"name\":\"Mesh\",\"type\":\"NodeSocketGeometry\",\"kind\":\"GEOMETRY\",\"direction\":\"output\",\"index\":0,\"enabled\":true,\"multi_input\":false,\"linked\":true},{\"handle\":\"n1:output:UV Map\",\"type\":\"NodeSocketVector\",\"kind\":\"VECTOR\",\"direction\":\"output\",\"index\":1,\"enabled\":true,\"multi_input\":false,\"linked\":false,\"default\":[0,0,0]}]},\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":14,\"generation\":0,\"name\":\"GnAcceptance\"}}}}","29-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":14}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":14,\"generation\":0}}}}","30-modeling_gn_attach":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_attach\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_attach\",\"persistence\":null,\"targets\":2,\"affected\":3,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":1,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0},{\"id\":\"673bbdc8-9a78-432d-8dce-167a5580cf73\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f\",\"coverage\":\"complete\",\"revisions\":{\"981e3201-c142-4a69-a3c7-f9eab337172f\":2,\"3cf3e12e-e476-4e1e-b462-980c54041283\":1,\"673bbdc8-9a78-432d-8dce-167a5580cf73\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":14}}],\"artifacts\":[{\"id\":\"obs-981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"observation\",\"reference\":\"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f\"}],\"gn\":{\"handles\":{\"modifier_ref\":{\"id\":\"673bbdc8-9a78-432d-8dce-167a5580cf73\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},\"tree_ref\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}}}}","31-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":14}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":14,\"generation\":0}}}}","32-modeling_gn_property":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_property\",\"persistence\":null,\"failure\":{\"code\":\"scope_forbidden\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_property\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"scope_forbidden\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","33-modeling_gn_default":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":1,\"affected\":5,\"observations\":2,\"artifacts\":2,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":14,\"generation\":0}],\"affected\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0},{\"id\":\"673bbdc8-9a78-432d-8dce-167a5580cf73\",\"kind\":\"modifier\",\"revision\":1,\"generation\":0},{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}},{\"target\":{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f\",\"coverage\":\"complete\",\"revisions\":{\"981e3201-c142-4a69-a3c7-f9eab337172f\":2,\"3cf3e12e-e476-4e1e-b462-980c54041283\":1,\"673bbdc8-9a78-432d-8dce-167a5580cf73\":1,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"},{\"id\":\"obs-981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"observation\",\"reference\":\"cf1639bdc5ee6b168ad8a043e9f8d7998992e6b6abfae4d9d0f71afd9234167f\"}],\"gn\":{\"handles\":{\"value\":3}}}","34-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":15,\"generation\":0}}}}","35-modeling_gn_default":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":{\"code\":\"input_is_linked\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"input_is_linked\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","36-modeling_gn_value":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_value\",\"persistence\":null,\"failure\":{\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_value\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","37-modeling_gn_default":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_default\",\"persistence\":null,\"failure\":{\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_default\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"out_of_range\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","38-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":2,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":15,\"generation\":0}}}}","39-modeling_gn_value":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_value\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_value\",\"persistence\":null,\"targets\":2,\"affected\":2,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":3,\"generation\":0},{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":3,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":3,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":3,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\"}],\"gn\":{\"handles\":{\"modifier_ref\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":3,\"generation\":0},\"identifier\":\"Socket_1\",\"value\":2.5}}}","40-modeling_gn_value":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_value\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_value\",\"persistence\":null,\"targets\":2,\"affected\":2,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":2,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":3,\"generation\":0},{\"id\":\"673bbdc8-9a78-432d-8dce-167a5580cf73\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}],\"observations\":[{\"target\":{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\",\"coverage\":\"complete\",\"revisions\":{\"981e3201-c142-4a69-a3c7-f9eab337172f\":3,\"3cf3e12e-e476-4e1e-b462-980c54041283\":1,\"673bbdc8-9a78-432d-8dce-167a5580cf73\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}}],\"artifacts\":[{\"id\":\"obs-981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"observation\",\"reference\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\"}],\"gn\":{\"handles\":{\"modifier_ref\":{\"id\":\"673bbdc8-9a78-432d-8dce-167a5580cf73\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0},\"identifier\":\"Socket_1\",\"value\":5}}}","41-modeling_gn_inspect":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":1,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":null},\"targets\":[{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[],\"artifacts\":[],\"gn\":{\"handles\":{\"nodes\":[{\"handle\":\"group_input\",\"type\":\"NodeGroupInput\",\"outputs\":[\"group_input:output:Socket_1\",\"group_input:output:__extend__\"]},{\"handle\":\"group_output\",\"type\":\"NodeGroupOutput\",\"inputs\":[\"group_output:input:Socket_0\",\"group_output:input:__extend__\"]},{\"handle\":\"n1\",\"type\":\"GeometryNodeMeshGrid\",\"name\":\"Grid\",\"inputs\":[\"n1:input:Size X\",\"n1:input:Size Y\",\"n1:input:Vertices X\",\"n1:input:Vertices Y\"],\"outputs\":[\"n1:output:Mesh\",\"n1:output:UV Map\"]},{\"handle\":\"n2\",\"type\":\"GeometryNodeSetPosition\",\"inputs\":[\"n2:input:Geometry\",\"n2:input:Selection\",\"n2:input:Position\",\"n2:input:Offset\"],\"outputs\":[\"n2:output:Geometry\"]},{\"handle\":\"n3\",\"type\":\"ShaderNodeMath\",\"name\":\"Math\",\"inputs\":[\"n3:input:Value\",\"n3:input:Value_001\",\"n3:input:Value_002\"],\"outputs\":[\"n3:output:Value\"]}],\"links\":[{\"from\":\"group_input:output:Socket_1\",\"to\":\"n1:input:Size X\"},{\"from\":\"n1:output:Mesh\",\"to\":\"n2:input:Geometry\"},{\"from\":\"n2:output:Geometry\",\"to\":\"group_output:input:Socket_0\"}],\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":15,\"generation\":0,\"name\":\"GnAcceptance\"},\"users\":[{\"object_id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"modifier_ref\":{\"id\":\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\",\"kind\":\"modifier\",\"revision\":3,\"generation\":0}},{\"object_id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"modifier_ref\":{\"id\":\"673bbdc8-9a78-432d-8dce-167a5580cf73\",\"kind\":\"modifier\",\"revision\":2,\"generation\":0}}]}}}","42-modeling_gn_value":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_value\",\"persistence\":null,\"failure\":{\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_value\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","43-modeling_gn_inspect":"{\"version\":1,\"ok\":false,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"failure\":{\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"},\"summary\":{\"ok\":false,\"op\":\"modeling_gn_inspect\",\"persistence\":null,\"targets\":0,\"affected\":0,\"observations\":0,\"artifacts\":0,\"failure\":{\"code\":\"modeling_revision_conflict\",\"scene_changed\":false,\"recovery\":\"rejected_before_write\"}},\"targets\":[],\"affected\":[],\"observations\":[],\"artifacts\":[]}","44-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":3,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\",\"coverage\":\"complete\",\"revisions\":{\"77f28801-059c-4bba-b6b7-08bd70aef0d8\":3,\"8ce4159b-f3c1-4590-8640-11877c1aef32\":1,\"f7a8a0a3-1624-4e0e-b33c-be0586c3792b\":3,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}}],\"artifacts\":[{\"id\":\"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8\",\"kind\":\"observation\",\"reference\":\"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":15,\"generation\":0}}}}","45-modeling_gn_sample":"{\"version\":1,\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"failure\":null,\"summary\":{\"ok\":true,\"op\":\"modeling_gn_sample\",\"persistence\":null,\"targets\":2,\"affected\":0,\"observations\":1,\"artifacts\":1,\"failure\":null},\"targets\":[{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":3,\"generation\":0},{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"kind\":\"node_tree\",\"revision\":15,\"generation\":0}],\"affected\":[],\"observations\":[{\"target\":{\"id\":\"981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"object\",\"revision\":3,\"generation\":0},\"view\":\"evaluated\",\"digest\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\",\"coverage\":\"complete\",\"revisions\":{\"981e3201-c142-4a69-a3c7-f9eab337172f\":3,\"3cf3e12e-e476-4e1e-b462-980c54041283\":1,\"673bbdc8-9a78-432d-8dce-167a5580cf73\":2,\"3be6fb77-36c5-4512-b597-a52bf1af780c\":15}}],\"artifacts\":[{\"id\":\"obs-981e3201-c142-4a69-a3c7-f9eab337172f\",\"kind\":\"observation\",\"reference\":\"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1\"}],\"gn\":{\"handles\":{\"tree\":{\"id\":\"3be6fb77-36c5-4512-b597-a52bf1af780c\",\"revision\":15,\"generation\":0}}}}"},"summary":{"ok":true,"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"base":{"version":[4,2,23],"filepath":"probe.blend","objects_before":["ProbeCutter","ProbeTarget"],"base_count":2,"host":{"name":"GnHost","object":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":1,"generation":0},"mesh":{"id":"8ce4159b-f3c1-4590-8640-11877c1aef32","kind":"mesh","revision":1,"generation":0},"faces":6,"vertices":8},"peer":{"name":"GnPeer","object":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":1,"generation":0},"mesh":{"id":"3cf3e12e-e476-4e1e-b462-980c54041283","kind":"mesh","revision":1,"generation":0},"faces":6,"vertices":8}},"nodes":{"grid":"n1","setpos":"n2","math":"n3","all":["group_input","group_output","n1","n2","n3"]},"ports":{"gridVX":"Vertices X","gridVY":"Vertices Y","gridSizeX":"Size X","gridSizeY":"Size Y","gridMesh":"Mesh","setposGeomIn":"Geometry","setposGeomOut":"Geometry","outGeom":"Socket_0","inSpan":"Socket_1","mathValue":"Value"},"controls":{"geometry":{"identifier":"Socket_0","bpy_identifier":"Socket_0","name":"Geometry","socket_type":"NodeSocketGeometry","direction":"OUTPUT","default_value":null,"min_value":null,"max_value":null},"span":{"identifier":"Socket_1","bpy_identifier":"Socket_1","name":"Span","socket_type":"NodeSocketFloat","direction":"INPUT","default_value":2,"min_value":0.5,"max_value":12},"readback":{"host":2.5,"peer":5}},"samples":{"baseline":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":14}},"preDenial":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":14}},"sharedWrite":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15}},"postFailure":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":2,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15}},"host":{"target":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":3,"generation":0},"modifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":3,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"digest":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[-4.25,-0.5,0],"max":[-1.75,0.5,0],"size":[2.5,1,0]},"controls":{"Socket_1":2.5},"artifact":{"id":"obs-77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"observation","reference":"64bd201f82575c023f4e754297e5e29d3ec5232469cc75d6bc0bb825105841b9"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"77f28801-059c-4bba-b6b7-08bd70aef0d8":3,"8ce4159b-f3c1-4590-8640-11877c1aef32":1,"f7a8a0a3-1624-4e0e-b33c-be0586c3792b":3,"3be6fb77-36c5-4512-b597-a52bf1af780c":15}},"peer":{"target":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":3,"generation":0},"modifier":{"id":"673bbdc8-9a78-432d-8dce-167a5580cf73","kind":"modifier","revision":2,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":15,"generation":0},"digest":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1","counts":{"vertices":6,"edges":7,"faces":2,"triangles":4,"boundary_edges":6,"loose_edges":0,"objects":1,"instances":0},"bounds":{"min":[0.5,-0.5,0],"max":[5.5,0.5,0],"size":[5,1,0]},"controls":{"Socket_1":5},"artifact":{"id":"obs-981e3201-c142-4a69-a3c7-f9eab337172f","kind":"observation","reference":"9c63a78bdcc8b9b4f6069dc85f3a2862a5ce7c2eb027775e63c83f5666d79cb1"},"report":{"verdict":"pass","complete":true,"realizedSupported":true,"realizedVertices":6,"realizedFaces":2,"instances":0},"revisions":{"981e3201-c142-4a69-a3c7-f9eab337172f":3,"3cf3e12e-e476-4e1e-b462-980c54041283":1,"673bbdc8-9a78-432d-8dce-167a5580cf73":2,"3be6fb77-36c5-4512-b597-a52bf1af780c":15}}},"failures":{"sharedScope":{"op":"modeling_gn_property","code":"scope_forbidden","scene_changed":false,"recovery":"rejected_before_write","detail":"shared node tree write requires an explicit shared scope","domainHasGn":false,"domainError":null},"inputIsLinked":{"op":"modeling_gn_default","code":"input_is_linked","scene_changed":false,"recovery":"rejected_before_write","detail":"input socket 'Size X' (Size X) is linked","domainHasGn":false,"domainError":null},"outOfRangeValue":{"op":"modeling_gn_value","code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write","detail":"Span=99.0 is out of range; legal domain: >= 0.5 and <= 12.0","domainHasGn":false,"domainError":null},"outOfRangeDefault":{"op":"modeling_gn_default","code":"out_of_range","scene_changed":false,"recovery":"rejected_before_write","detail":"Vertices X=0 is out of range; legal domain: >= 1","domainHasGn":false,"domainError":null},"staleValue":{"op":"modeling_gn_value","code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write","detail":"resource revision mismatch","domainHasGn":false,"domainError":null},"staleInspect":{"op":"modeling_gn_inspect","code":"modeling_revision_conflict","scene_changed":false,"recovery":"rejected_before_write","detail":"resource revision mismatch","domainHasGn":true,"domainError":{"code":"modeling_revision_conflict","expected_revision":14,"current_revision":15},"error":{"code":"modeling_revision_conflict","expected_revision":14,"current_revision":15}}},"revisions":{"writes":[{"label":"add-GeometryNodeMeshGrid","treeBefore":1,"treeAfter":2},{"label":"add-GeometryNodeSetPosition","treeBefore":2,"treeAfter":3},{"label":"add-ShaderNodeMath","treeBefore":3,"treeAfter":4},{"label":"property-multiply","treeBefore":4,"treeAfter":5},{"label":"default-vx","treeBefore":5,"treeAfter":6},{"label":"default-vy","treeBefore":6,"treeAfter":7},{"label":"default-sizey","treeBefore":7,"treeAfter":8},{"label":"default-math-value","treeBefore":8,"treeAfter":9},{"label":"expose-geometry","treeBefore":9,"treeAfter":10},{"label":"expose-span","treeBefore":10,"treeAfter":11},{"label":"connect-grid-setpos","treeBefore":11,"treeAfter":12},{"label":"connect-setpos-output","treeBefore":12,"treeAfter":13},{"label":"connect-span-sizex","treeBefore":13,"treeAfter":14},{"label":"default-shared","treeBefore":14,"treeAfter":15}],"create":{"objectBefore":1,"objectAfter":2,"treeRevision":1,"modifierRevision":1},"exposeSpan":{"treeBefore":10,"treeAfter":11,"modifierBefore":1,"modifierAfter":2},"attach":{"peerBefore":1,"peerAfter":2,"treeBefore":14,"treeAfter":14,"modifierRevision":1},"values":{"host":{"objectBefore":2,"objectAfter":3,"modifierBefore":2,"modifierAfter":3},"peer":{"objectBefore":2,"objectAfter":3,"modifierBefore":1,"modifierAfter":2}},"stale":{"treeBeforeShared":14,"treeCurrent":15,"valueExpected":2,"valueCurrent":3,"inspectExpected":14,"inspectCurrent":15},"failures":{"treeRevisionStable":true,"postFailureDigestStable":true,"staleValueTargetRevision":2,"staleValueCurrentRevision":3},"final":{"tree":15,"host":3,"peer":3,"hostModifier":3,"peerModifier":2,"staleTree":14}},"pyPayload":{"baseOnly":true,"lines":29,"bytes":1831},"steps":[{"step":"base","detail":{"host":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":1,"generation":0},"peer":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":1,"generation":0},"pyBytes":1831}},{"step":"catalog-grid","detail":{"hits":12,"total":14,"hit":"GeometryNodeMeshGrid"}},{"step":"catalog-math","detail":{"hits":4,"choices":16}},{"step":"create","detail":{"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":1,"generation":0},"host":{"id":"77f28801-059c-4bba-b6b7-08bd70aef0d8","kind":"object","revision":2,"generation":0},"hostModifier":{"id":"f7a8a0a3-1624-4e0e-b33c-be0586c3792b","kind":"modifier","revision":1,"generation":0}}},{"step":"nodes","detail":{"grid":"n1","setpos":"n2","math":"n3","all":["group_input","group_output","n1","n2","n3"]}},{"step":"grid-ports","detail":{"vx":{"id":"Vertices X","handle":"n1:input:Vertices X","type":"NodeSocketInt"},"vy":{"id":"Vertices Y","handle":"n1:input:Vertices Y","type":"NodeSocketInt"},"sizeX":{"id":"Size X","handle":"n1:input:Size X","type":"NodeSocketFloatDistance"},"sizeY":{"id":"Size Y","handle":"n1:input:Size Y","type":"NodeSocketFloatDistance"},"mesh":{"id":"Mesh","handle":"n1:output:Mesh","type":"NodeSocketGeometry"}}},{"step":"math-props","detail":{"operation":"ADD","valueId":"Value","valueHandle":"n3:input:Value"}},{"step":"defaults","detail":{"grid":{"vx":3,"vy":2,"sizeY":1},"math":{"operation":"MULTIPLY","value":2}}},{"step":"expose","detail":{"geometry":{"identifier":"Socket_0","bpy_identifier":"Socket_0","name":"Geometry","socket_type":"NodeSocketGeometry","direction":"OUTPUT","default_value":null,"min_value":null,"max_value":null},"span":{"identifier":"Socket_1","bpy_identifier":"Socket_1","name":"Span","socket_type":"NodeSocketFloat","direction":"INPUT","default_value":2,"min_value":0.5,"max_value":12},"seededValue":2,"hostModifierRevision":2}},{"step":"links","detail":{"links":["group_input:output:Socket_1->n1:input:Size X","n1:output:Mesh->n2:input:Geometry","n2:output:Geometry->group_output:input:Socket_0"],"counts":{"nodes":5,"links":3,"interfaces":2,"users":1}}},{"step":"sample-baseline","detail":{"digest":"8aa34fa601f454ac3ef709e5ef8276f70e031ef2ff6a14c187b9557c658d1f1a","bounds":{"min":[-4,-0.5,0],"max":[-2,0.5,0],"size":[2,1,0]},"controls":{"Socket_1":2}}},{"step":"attach","detail":{"peer":{"id":"981e3201-c142-4a69-a3c7-f9eab337172f","kind":"object","revision":2,"generation":0},"peerModifier":{"id":"673bbdc8-9a78-432d-8dce-167a5580cf73","kind":"modifier","revision":1,"generation":0},"tree":{"id":"3be6fb77-36c5-4512-b597-a52bf1af780c","kind":"node_tree","revision":14,"generation":0}}},{"step":"deny-shared","detail":{"code":"scope_forbidden","detail":"shared node tree write requires an explicit shared scope"}},{"step":"shared-allowed","detail":{"treeRevision":15}},{"step":"deny-linked","detail":{"code":"input_is_linked","detail":"input socket 'Size X' (Size X) is linked"}},{"step":"deny-range","detail":{"value":"out_of_range","default":"out_of_range"}},{"step":"values","detail":{"host":2.5,"peer":5,"treeRevision":15}},{"step":"stale-rejections","detail":{"treeBeforeShared":14,"treeCurrent":15,"valueExpected":2,"valueCurrent":3,"inspectExpected":14,"inspectCurrent":15}}]}},"baseDone":true,"finishedAt":"2026-12-28T17:03:28.842Z"}}`
const REAL_WEB_SUMMARY = JSON.parse(REAL_WEB_SUMMARY_JSON) as Json
const REAL_DESKTOP_SUMMARY = JSON.parse(REAL_DESKTOP_SUMMARY_JSON) as Json
if (
  REAL_DESKTOP_SUMMARY.summary &&
  typeof REAL_DESKTOP_SUMMARY.summary === 'object' &&
  !('result' in REAL_DESKTOP_SUMMARY.summary)
) {
  REAL_DESKTOP_SUMMARY.summary.result = REAL_DESKTOP_SUMMARY.report
}

// __GN_PTC_VERIFIER_START__
const GN_ACTION_SET = new Set(GN_ACTIONS)
const EXPECTED_ACTION_COUNTS_SORTED = Object.keys(EXPECTED_ACTION_COUNTS).sort()
const BASE_RECEIPT_KEYS = [
  'version',
  'ok',
  'op',
  'persistence',
  'failure',
  'summary',
  'targets',
  'affected',
  'observations',
  'artifacts',
]
const EXPECTED_FAILURE_BY_INDEX: Record<number, string> = {
  32: 'scope_forbidden',
  35: 'input_is_linked',
  36: 'out_of_range',
  37: 'out_of_range',
  42: 'modeling_revision_conflict',
  43: 'modeling_revision_conflict',
}
const EXPECTED_FAILURES: Record<string, { op: string; code: string; detail: string }> = {
  sharedScope: {
    op: 'modeling_gn_property',
    code: 'scope_forbidden',
    detail: 'shared node tree write requires an explicit shared scope',
  },
  inputIsLinked: {
    op: 'modeling_gn_default',
    code: 'input_is_linked',
    detail: "input socket 'Size X' (Size X) is linked",
  },
  outOfRangeValue: {
    op: 'modeling_gn_value',
    code: 'out_of_range',
    detail: 'Span=99.0 is out of range; legal domain: >= 0.5 and <= 12.0',
  },
  outOfRangeDefault: {
    op: 'modeling_gn_default',
    code: 'out_of_range',
    detail: 'Vertices X=0 is out of range; legal domain: >= 1',
  },
  staleValue: {
    op: 'modeling_gn_value',
    code: 'modeling_revision_conflict',
    detail: 'resource revision mismatch',
  },
  staleInspect: {
    op: 'modeling_gn_inspect',
    code: 'modeling_revision_conflict',
    detail: 'resource revision mismatch',
  },
}
const EXPECTED_WRITE_LABELS = [
  'add-GeometryNodeMeshGrid',
  'add-GeometryNodeSetPosition',
  'add-ShaderNodeMath',
  'property-multiply',
  'default-vx',
  'default-vy',
  'default-sizey',
  'default-math-value',
  'expose-geometry',
  'expose-span',
  'connect-grid-setpos',
  'connect-setpos-output',
  'connect-span-sizex',
  'default-shared',
]
const EXPECTED_LINKS = [
  { from: 'group_input:output:Socket_1', to: 'n1:input:Size X' },
  { from: 'n1:output:Mesh', to: 'n2:input:Geometry' },
  { from: 'n2:output:Geometry', to: 'group_output:input:Socket_0' },
]
const EXPECTED_INSPECT_NODES = [
  {
    handle: 'group_input',
    type: 'NodeGroupInput',
    outputs: ['group_input:output:Socket_1', 'group_input:output:__extend__'],
  },
  {
    handle: 'group_output',
    type: 'NodeGroupOutput',
    inputs: ['group_output:input:Socket_0', 'group_output:input:__extend__'],
  },
  {
    handle: 'n1',
    type: 'GeometryNodeMeshGrid',
    name: 'Grid',
    inputs: ['n1:input:Size X', 'n1:input:Size Y', 'n1:input:Vertices X', 'n1:input:Vertices Y'],
    outputs: ['n1:output:Mesh', 'n1:output:UV Map'],
  },
  {
    handle: 'n2',
    type: 'GeometryNodeSetPosition',
    inputs: ['n2:input:Geometry', 'n2:input:Selection', 'n2:input:Position', 'n2:input:Offset'],
    outputs: ['n2:output:Geometry'],
  },
  {
    handle: 'n3',
    type: 'ShaderNodeMath',
    name: 'Math',
    inputs: ['n3:input:Value', 'n3:input:Value_001', 'n3:input:Value_002'],
    outputs: ['n3:output:Value'],
  },
]

function need(condition: unknown, code: string): asserts condition {
  if (!condition) {
    const error = new Error(code) as Error & { code?: string }
    error.code = code
    throw error
  }
}

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isInt = (value: unknown): value is number => Number.isInteger(value)
const isHex = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length === length && /^[0-9a-f]+$/.test(value)
const isUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const isSemver = (value: unknown): value is string =>
  typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[0-9a-z.]+)?$/i.test(value)
const isInstance = (value: unknown): value is string =>
  typeof value === 'string' && (/^[0-9a-f]{32}$/i.test(value) || isUuid(value))
const isCode = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && /^[a-z][a-z0-9_]{1,80}$/.test(value))
const same = (left: unknown, right: unknown): boolean => isDeepStrictEqual(left, right)
const tag = (value: unknown) => sha256(String(value)).slice(0, 16)
const ref = (id: string, kind: string, revision: number) => ({
  id,
  kind,
  revision,
  generation: 0,
})

function needRef(value: unknown, kind: string, revision: number, code: string, id?: string): void {
  need(isRecord(value), code)
  need(isUuid(value.id), code)
  need(value.kind === kind && value.revision === revision && value.generation === 0, code)
  if (id !== undefined) need(value.id === id, code)
}

function parseGnSummary(raw: string | Buffer | Json): Json {
  if (Buffer.isBuffer(raw)) return parseGnSummary(raw.toString('utf8'))
  if (typeof raw !== 'string') {
    need(isRecord(raw), 'summary-json')
    return raw
  }
  const text: string = raw
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    need(false, 'summary-json')
  }
  need(isRecord(parsed), 'summary-shape')
  return parsed
}

function verifyDesktopShell(parsed: Json, report: Json): void {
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
  need(typeof parsed.desktopLog === 'string' && parsed.desktopLog.length > 0, 'desktop-shape')
  need(!('hostLog' in parsed), 'desktop-shape')
}

function verifyWebEnvelope(parsed: Json): void {
  for (const key of ['summary', 'electron', 'node', 'officialSourceCommit', 'desktopLog']) {
    need(!(key in parsed), 'web-summary-shape')
  }
  need(typeof parsed.hostLog === 'string' && parsed.hostLog.length > 0, 'web-summary-shape')
}

function verifyEnvelope(target: GnTarget, parsed: Json, report: Json): void {
  const pinned = PINNED[target]
  need(parsed.mode === 'gn', 'summary-mode')
  need(report.target === target, 'report-target')
  need(report.mode === parsed.mode && report.run === parsed.run, 'report-envelope')
  need(
    isHex(parsed.packageSHA256, 64) && report.packageSHA256 === parsed.packageSHA256,
    'package-sha',
  )
  need(parsed.packageSHA256 === EXPECTED_PACKAGE_SHA256, 'package-pin')
  need(isSemver(parsed.hostVersion) && parsed.hostVersion === EXPECTED_HOST_VERSION, 'host-version')
  need(
    isHex(report.extensionSha256, 64) &&
      report.extensionSha256 === BUNDLED_EXTENSION_SHA256 &&
      report.extensionSha256 === EXPECTED_EXTENSION_SHA256,
    'extension-sha',
  )
  need(
    typeof parsed.permissionMode === 'string' &&
      parsed.permissionMode.length > 0 &&
      report.permissionMode === parsed.permissionMode &&
      parsed.permissionMode === pinned.permissionMode,
    'permission-mode',
  )
  need(
    Array.isArray(parsed.rolloutSlices) &&
      parsed.rolloutSlices.length > 0 &&
      parsed.rolloutSlices.every(
        (slice: unknown) => typeof slice === 'string' && slice.length > 0,
      ) &&
      new Set(parsed.rolloutSlices).size === parsed.rolloutSlices.length &&
      same(report.rolloutSlices, parsed.rolloutSlices) &&
      same(parsed.rolloutSlices, EXPECTED_SLICES),
    'rollout-slices',
  )
  need(
    isRecord(parsed.gateway) &&
      isInt(parsed.gateway.port) &&
      parsed.gateway.port > 0 &&
      parsed.gateway.port < 65536 &&
      parsed.gateway.port === pinned.gatewayPort,
    'gateway-port',
  )
  if (target === 'web') need(parsed.gateway.closed === true, 'gateway-closed')
  else need(!('closed' in parsed.gateway), 'gateway-release')
  need(
    isRecord(parsed.tgz) && isInt(parsed.tgz.bytes) && parsed.tgz.bytes === 4122631,
    'package-size',
  )
  need(typeof parsed.tgz.path === 'string' && parsed.tgz.path.length > 0, 'package-shape')
  need(
    parsed.runRoot === `runs/${parsed.run}` && parsed.trial === `trials/${parsed.run}`,
    'summary-paths',
  )
  if (target === 'web') {
    need(
      parsed.hostLog === pinned.hostLog && parsed.resultFile === pinned.resultFile,
      'summary-paths',
    )
  } else {
    need(
      parsed.desktopLog === pinned.desktopLog && parsed.resultFile === pinned.resultFile,
      'summary-paths',
    )
  }
  need(isRecord(report.checks), 'checks')
  for (const value of Object.values(report.checks)) need(value === true, 'checks')
  need(same(parsed.checks, report.checks), 'checks')
  need(same(Object.keys(report.checks).sort(), [...EXPECTED_CHECKS].sort()), 'checks')
}

function verifyReportCore(target: GnTarget, parsed: Json, report: Json): void {
  const pinned = PINNED[target]
  need(report.phase === 'finished' && report.stage === 'ptc-gn', 'report-phase')
  need(report.done === true && report.baseDone === true, 'report-done')
  need(report.error === null, 'report-error')
  need(report.modelSteps === 0, 'no-inference')
  need(
    report.preStepGuard === true && isInt(report.preStepRejected) && report.preStepRejected >= 1,
    'pre-step',
  )
  need(report.correctPreset === true, 'preset')
  need(report.rolloutConfigured === true, 'rollout')
  need(report.live === true && report.coupled === true && report.bridgeBound === true, 'bridge')
  need(report.doctor === true && report.doctorKind === 'ok', 'doctor-kind')
  need(report.doctorCalls === 1, 'doctor-once')
  need(isUuid(report.parentId), 'identity')
  need(report.gatewayListed === true, 'identity')
  need(isRecord(report.tools), 'tools')
  for (const key of ['blenderOp', 'blenderPy', 'blenderSession', 'blenderInspect', 'runCode']) {
    need(report.tools[key] === true, 'tools')
  }
  need(report.tools.subagent === false, 'tools')
  need(isHex(report.hostTag, 16), 'host-tag')
  need(isHex(report.gatewayTag, 16), 'gateway-tag')
  need(isInstance(report.instanceId), 'identity')
  need(report.sessionId === 'user-gui:' + report.instanceId, 'session-binding')
  const expectedGatewayTag = tag(
    String(report.hostTag) + '|' + parsed.gateway.port + '|' + report.instanceId,
  )
  need(report.gatewayTag === expectedGatewayTag, 'gateway-tag')
  need(same(report.blender, EXPECTED_BLENDER), 'blender-version')
  need(isInt(report.blenderPid) && report.blenderPid > 0, 'bridge')
  need(report.background === false, 'bridge')
  need(isHex(report.scene, 64) && report.scene === pinned.scene, 'scene')
  need(report.readyStatusChecks === 4, 'ready-checks')
  need(isInt(report.stableCycleMs) && report.stableCycleMs > 0, 'ready-checks')
  need(report.disposed === true, 'disposed')
  need(report.testProcessStopped === true, 'process-stopped')
  if (target === 'web') {
    need(report.releaseExpected === true && report.released === true, 'released')
  } else {
    need(report.releaseExpected === false && report.released === null, 'released')
  }
  need(Array.isArray(report.errors) && report.errors.length === 0, 'report-errors')
  need(Array.isArray(report.toolEvents), 'tool-events')
}

function verifyToolEvents(
  report: Json,
  parsed: Json,
  target: GnTarget,
): { opEvents: Json[]; doctorCount: number; pyCount: number; opCount: number; readyCount: number } {
  void target
  const events = report.toolEvents
  const readyCount = report.readyStatusChecks
  need(readyCount === 4, 'ready-checks')
  const expectedProfile: Array<[string, string]> = [
    ['gateway', 'blender_session'],
    ...Array.from({ length: readyCount }, () => ['ready', 'blender_session'] as [string, string]),
    ['doctor', 'blender_session'],
    ['attach-owner', 'blender_session'],
    ['ptc-gn', 'blender_py'],
    ...Array.from({ length: 45 }, () => ['ptc-gn', 'blender_op'] as [string, string]),
  ]
  need(Array.isArray(events) && events.length === expectedProfile.length, 'tool-profile')
  const mainActor = tag(report.parentId)
  const opEvents: Json[] = []
  let doctorCount = 0
  let pyCount = 0
  let opCount = 0
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    need(isRecord(event), 'tool-event-shape')
    need(event.seq === index + 1, 'tool-event-seq')
    const [stage, tool] = expectedProfile[index]
    need(event.stage === stage && event.tool === tool, 'tool-profile')
    need(event.role === 'main' && event.agentMatch === 'parent', 'tool-event-role')
    need(
      isHex(event.sourceTag, 16) &&
        event.sourceTag === mainActor &&
        event.callerSessionTag === event.sourceTag,
      'actor-binding',
    )
    need(event.callerOriginal === true, 'tool-event-original')
    need(event.hostTag === report.hostTag, 'tool-event-host')
    need(event.ok === true, 'tool-event-ok')
    need(
      [event.valueBytes, event.contentBytes, event.renderedBytes].every(
        (value: unknown) => isInt(value) && value > 0,
      ),
      'tool-event-bytes',
    )
    if (tool === 'blender_op') {
      need(typeof event.op === 'string' && GN_ACTION_SET.has(event.op), 'gn-action')
      need(event.receiptVersion === 1, 'tool-event-op')
      need(typeof event.receiptOk === 'boolean', 'tool-event-op')
      need(event.persistence === null, 'tool-event-op')
      need(event.failure === null || isRecord(event.failure), 'tool-event-op')
      need(isCode(event.failureCode), 'tool-event-op')
      need(typeof event.gnPresent === 'boolean', 'tool-event-op')
      need(event.gnPlace === null || event.gnPlace === 'domain.gn', 'tool-event-op')
      need(
        event.gnKeys === null ||
          (Array.isArray(event.gnKeys) &&
            event.gnKeys.every((key: unknown) => typeof key === 'string')),
        'tool-event-op',
      )
      for (const key of ['targets', 'affected', 'observations', 'artifacts']) {
        need(Array.isArray(event[key]), 'tool-event-op')
      }
      opEvents.push(event)
      opCount += 1
    } else {
      need(typeof event.text === 'string' && event.text.length > 0, 'tool-event-shape')
      need(event.envelopeCode === null && event.code === null, 'tool-event-code')
      if (stage === 'doctor') {
        doctorCount += 1
        need(
          event.text.includes('SESSION doctor') && event.text.includes('"kind":"ok"'),
          'doctor-text',
        )
      }
      if (tool === 'blender_py') {
        pyCount += 1
        need(
          event.stage === 'ptc-gn' &&
            event.text.includes('PY ok') &&
            event.text.includes('GN_BASE ') &&
            event.text.includes('"v":[4,2,23]') &&
            event.text.includes('"f":"probe.blend"'),
          'py-init',
        )
      }
    }
  }
  need(doctorCount === 1, 'doctor-once')
  need(pyCount === 1, 'py-count')
  need(opCount === 45, 'ops-count')
  const pyIndex = readyCount + 3
  need(
    isRecord(events[pyIndex]) &&
      events[pyIndex].stage === 'ptc-gn' &&
      events[pyIndex].tool === 'blender_py',
    'tool-profile',
  )
  need(
    events.slice(0, pyIndex).every((event: Json) => event.tool === 'blender_session'),
    'tool-profile',
  )
  need(
    events
      .slice(pyIndex + 1)
      .every((event: Json) => event.tool === 'blender_op' && event.stage === 'ptc-gn'),
    'tool-profile',
  )
  void parsed
  return { opEvents, doctorCount, pyCount, opCount, readyCount }
}

function verifyTree(tree: Json, target: GnTarget): void {
  const pinned = PINNED[target]
  need(isRecord(tree), 'gn-tree')
  need(same(Object.keys(tree).sort(), ['generation', 'id', 'kind', 'revision']), 'gn-tree')
  need(isUuid(tree.id) && tree.id === pinned.treeId, 'gn-tree')
  need(tree.kind === 'node_tree' && tree.revision === 15 && tree.generation === 0, 'gn-tree')
}

function verifyBase(base: Json, target: GnTarget): void {
  const pinned = PINNED[target]
  need(isRecord(base), 'gn-base')
  need(
    same(Object.keys(base).sort(), [
      'base_count',
      'filepath',
      'host',
      'objects_before',
      'peer',
      'version',
    ]),
    'gn-base',
  )
  need(same(base.version, EXPECTED_BLENDER), 'gn-base')
  need(
    typeof base.filepath === 'string' && /(?:^|[\\/])probe\.blend$/.test(base.filepath),
    'gn-base',
  )
  need(same(base.objects_before, ['ProbeCutter', 'ProbeTarget']), 'gn-base')
  need(base.base_count === 2, 'gn-base')
  for (const [side, name, objectId, meshId] of [
    ['host', 'GnHost', pinned.hostObjectId, pinned.hostMeshId],
    ['peer', 'GnPeer', pinned.peerObjectId, pinned.peerMeshId],
  ] as const) {
    const part = base[side]
    need(isRecord(part), 'gn-base')
    need(
      same(Object.keys(part).sort(), ['base_faces', 'base_vertices', 'mesh', 'name', 'object']),
      'gn-base',
    )
    need(part.name === name, 'gn-base')
    needRef(part.object, 'object', 1, 'gn-base', objectId)
    needRef(part.mesh, 'mesh', 1, 'gn-base', meshId)
    need(part.base_faces === 6 && part.base_vertices === 8, 'gn-base')
  }
  need(base.host.object.id !== base.peer.object.id, 'gn-base')
  need(base.host.mesh.id !== base.peer.mesh.id, 'gn-base')
}

function verifyFailures(failures: Json): void {
  need(isRecord(failures), 'failure-set')
  need(same(Object.keys(failures).sort(), Object.keys(EXPECTED_FAILURES).sort()), 'failure-set')
  for (const [name, expected] of Object.entries(EXPECTED_FAILURES)) {
    const failure = failures[name]
    need(isRecord(failure), 'failure-shape')
    need(
      failure.op === expected.op &&
        failure.code === expected.code &&
        failure.detail === expected.detail,
      'failure-code',
    )
    need(
      failure.scene_changed === false && failure.recovery === 'rejected_before_write',
      'failure-shape',
    )
    if (name === 'staleInspect') {
      need(failure.domainHasGn === true, 'failure-shape')
      need(isRecord(failure.domainError), 'failure-stale')
      need(
        same(failure.domainError, {
          code: 'modeling_revision_conflict',
          expected_revision: 14,
          current_revision: 15,
        }),
        'failure-stale',
      )
      need(isRecord(failure.error), 'failure-stale')
      need(
        same(failure.error, {
          code: 'modeling_revision_conflict',
          expected_revision: 14,
          current_revision: 15,
        }),
        'failure-stale',
      )
    } else {
      need(failure.domainHasGn === false && failure.domainError === null, 'failure-shape')
      need(failure.error === undefined, 'failure-shape')
    }
  }
}

function verifySamples(samples: Json, tree: Json, base: Json, target: GnTarget): Json {
  const pinned = PINNED[target]
  need(isRecord(samples), 'sample-set')
  need(
    same(Object.keys(samples).sort(), [
      'baseline',
      'host',
      'peer',
      'postFailure',
      'preDenial',
      'sharedWrite',
    ]),
    'sample-set',
  )
  const hostId = pinned.hostObjectId
  const hostMesh = pinned.hostMeshId
  const hostMod = pinned.hostModifierId
  const peerId = pinned.peerObjectId
  const peerMesh = pinned.peerMeshId
  const peerMod = pinned.peerModifierId
  const treeId = tree.id
  need(base.host.object.id === hostId && base.peer.object.id === peerId, 'gn-base')
  const counts = {
    vertices: 6,
    edges: 7,
    faces: 2,
    triangles: 4,
    boundary_edges: 6,
    loose_edges: 0,
    objects: 1,
    instances: 0,
  }
  const baselineBounds = { min: [-4, -0.5, 0], max: [-2, 0.5, 0], size: [2, 1, 0] }
  const hostBounds = { min: [-4.25, -0.5, 0], max: [-1.75, 0.5, 0], size: [2.5, 1, 0] }
  const peerBounds = { min: [0.5, -0.5, 0], max: [5.5, 0.5, 0], size: [5, 1, 0] }
  type SampleExpectation = {
    targetId: string
    targetRevision: number
    meshId: string
    modifierId: string
    modifierRevision: number
    treeRevision: number
    digest: string
    bounds: Json
    control: number
  }
  const checkSample = (name: string, expected: SampleExpectation): void => {
    const sample = samples[name]
    need(isRecord(sample), 'sample-shape')
    need(
      same(Object.keys(sample).sort(), [
        'artifact',
        'bounds',
        'controls',
        'counts',
        'digest',
        'modifier',
        'report',
        'revisions',
        'target',
        'tree',
      ]),
      'sample-shape',
    )
    needRef(sample.target, 'object', expected.targetRevision, 'sample-revisions', expected.targetId)
    needRef(
      sample.modifier,
      'modifier',
      expected.modifierRevision,
      'sample-revisions',
      expected.modifierId,
    )
    needRef(sample.tree, 'node_tree', expected.treeRevision, 'sample-revisions', treeId)
    need(sample.digest === expected.digest, 'sample-digest')
    need(same(sample.counts, counts), 'sample-counts')
    need(same(sample.bounds, expected.bounds), 'sample-bounds')
    need(same(sample.controls, { Socket_1: expected.control }), 'instance-values')
    need(
      same(sample.artifact, {
        id: 'obs-' + expected.targetId,
        kind: 'observation',
        reference: expected.digest,
      }),
      'sample-artifact',
    )
    need(
      same(sample.report, {
        verdict: 'pass',
        complete: true,
        realizedSupported: true,
        realizedVertices: 6,
        realizedFaces: 2,
        instances: 0,
      }),
      'sample-report',
    )
    const revisions: Record<string, number> = {
      [expected.targetId]: expected.targetRevision,
      [expected.meshId]: 1,
      [expected.modifierId]: expected.modifierRevision,
      [treeId]: expected.treeRevision,
    }
    need(same(sample.revisions, revisions), 'sample-revisions')
  }
  checkSample('baseline', {
    targetId: hostId,
    targetRevision: 2,
    meshId: hostMesh,
    modifierId: hostMod,
    modifierRevision: 2,
    treeRevision: 14,
    digest: DIGESTS.base,
    bounds: baselineBounds,
    control: 2,
  })
  checkSample('preDenial', {
    targetId: hostId,
    targetRevision: 2,
    meshId: hostMesh,
    modifierId: hostMod,
    modifierRevision: 2,
    treeRevision: 14,
    digest: DIGESTS.base,
    bounds: baselineBounds,
    control: 2,
  })
  checkSample('sharedWrite', {
    targetId: hostId,
    targetRevision: 2,
    meshId: hostMesh,
    modifierId: hostMod,
    modifierRevision: 2,
    treeRevision: 15,
    digest: DIGESTS.base,
    bounds: baselineBounds,
    control: 2,
  })
  checkSample('postFailure', {
    targetId: hostId,
    targetRevision: 2,
    meshId: hostMesh,
    modifierId: hostMod,
    modifierRevision: 2,
    treeRevision: 15,
    digest: DIGESTS.base,
    bounds: baselineBounds,
    control: 2,
  })
  checkSample('host', {
    targetId: hostId,
    targetRevision: 3,
    meshId: hostMesh,
    modifierId: hostMod,
    modifierRevision: 3,
    treeRevision: 15,
    digest: DIGESTS.host,
    bounds: hostBounds,
    control: 2.5,
  })
  checkSample('peer', {
    targetId: peerId,
    targetRevision: 3,
    meshId: peerMesh,
    modifierId: peerMod,
    modifierRevision: 2,
    treeRevision: 15,
    digest: DIGESTS.peer,
    bounds: peerBounds,
    control: 5,
  })
  need(same(samples.baseline, samples.preDenial), 'sample-stability')
  need(same(samples.sharedWrite, samples.postFailure), 'sample-stability')
  need(samples.host.target.id !== samples.peer.target.id, 'instance-values')
  need(samples.host.modifier.id !== samples.peer.modifier.id, 'instance-values')
  need(samples.host.digest !== samples.peer.digest, 'instance-values')
  need(samples.host.controls.Socket_1 !== samples.peer.controls.Socket_1, 'instance-values')
  need(
    samples.host.controls.Socket_1 === 2.5 && samples.peer.controls.Socket_1 === 5,
    'instance-values',
  )
  need(same(samples.host.tree, samples.peer.tree), 'sample-revisions')
  return {
    hostId,
    hostMesh,
    hostMod,
    peerId,
    peerMesh,
    peerMod,
    treeId,
    counts,
    baselineBounds,
    hostBounds,
    peerBounds,
  }
}

function verifyRevisions(revisions: Json): void {
  need(isRecord(revisions), 'revisions')
  need(
    same(Object.keys(revisions).sort(), [
      'attach',
      'create',
      'exposeSpan',
      'failures',
      'final',
      'stale',
      'values',
      'writes',
    ]),
    'revisions',
  )
  const writes = revisions.writes
  need(Array.isArray(writes) && writes.length === 14, 'revisions')
  for (let index = 0; index < EXPECTED_WRITE_LABELS.length; index += 1) {
    const write = writes[index]
    need(
      isRecord(write) &&
        same(Object.keys(write).sort(), ['label', 'treeAfter', 'treeBefore']) &&
        write.label === EXPECTED_WRITE_LABELS[index] &&
        write.treeBefore === index + 1 &&
        write.treeAfter === index + 2,
      'revisions',
    )
  }
  need(
    same(revisions.create, {
      objectBefore: 1,
      objectAfter: 2,
      treeRevision: 1,
      modifierRevision: 1,
    }),
    'revisions',
  )
  need(
    same(revisions.exposeSpan, {
      treeBefore: 10,
      treeAfter: 11,
      modifierBefore: 1,
      modifierAfter: 2,
    }),
    'revisions',
  )
  need(
    same(revisions.attach, {
      peerBefore: 1,
      peerAfter: 2,
      treeBefore: 14,
      treeAfter: 14,
      modifierRevision: 1,
    }),
    'revisions',
  )
  need(
    same(revisions.values, {
      host: { objectBefore: 2, objectAfter: 3, modifierBefore: 2, modifierAfter: 3 },
      peer: { objectBefore: 2, objectAfter: 3, modifierBefore: 1, modifierAfter: 2 },
    }),
    'revisions',
  )
  need(
    same(revisions.stale, {
      treeBeforeShared: 14,
      treeCurrent: 15,
      valueExpected: 2,
      valueCurrent: 3,
      inspectExpected: 14,
      inspectCurrent: 15,
    }),
    'revisions',
  )
  need(
    same(revisions.failures, {
      treeRevisionStable: true,
      postFailureDigestStable: true,
      staleValueTargetRevision: 2,
      staleValueCurrentRevision: 3,
    }),
    'revisions',
  )
  need(
    same(revisions.final, {
      tree: 15,
      host: 3,
      peer: 3,
      hostModifier: 3,
      peerModifier: 2,
      staleTree: 14,
    }),
    'revisions',
  )
}

function normalizeBase(base: Json): Json {
  return {
    version: base.version,
    filepath: base.filepath,
    objects_before: base.objects_before,
    base_count: base.base_count,
    host: {
      name: base.host.name,
      object: base.host.object,
      mesh: base.host.mesh,
      faces: base.host.base_faces,
      vertices: base.host.base_vertices,
    },
    peer: {
      name: base.peer.name,
      object: base.peer.object,
      mesh: base.peer.mesh,
      faces: base.peer.base_faces,
      vertices: base.peer.base_vertices,
    },
  }
}

function verifySummary(g: Json): void {
  const summary = g.summary
  need(isRecord(summary), 'gn-summary')
  need(summary.ok === true, 'gn-summary')
  need(
    same(Object.keys(summary).sort(), [
      'base',
      'controls',
      'failures',
      'nodes',
      'ok',
      'ports',
      'pyPayload',
      'revisions',
      'samples',
      'steps',
      'tree',
    ]),
    'gn-summary',
  )
  need(same(summary.tree, g.tree), 'gn-summary')
  need(same(summary.base, normalizeBase(g.base)), 'gn-summary')
  for (const key of [
    'nodes',
    'ports',
    'controls',
    'samples',
    'failures',
    'revisions',
    'pyPayload',
    'steps',
  ]) {
    need(same(summary[key], g[key]), 'gn-summary')
  }
}

function verifySteps(steps: Json, g: Json, sampleFacts: Json): void {
  const hostId = sampleFacts.hostId
  const peerId = sampleFacts.peerId
  const treeId = g.tree.id
  const hostMod = sampleFacts.hostMod
  const peerMod = sampleFacts.peerMod
  const expectedSteps = [
    {
      step: 'base',
      detail: {
        host: ref(hostId, 'object', 1),
        peer: ref(peerId, 'object', 1),
        pyBytes: g.pyPayload.bytes,
      },
    },
    { step: 'catalog-grid', detail: { hits: 12, total: 14, hit: 'GeometryNodeMeshGrid' } },
    { step: 'catalog-math', detail: { hits: 4, choices: 16 } },
    {
      step: 'create',
      detail: {
        tree: ref(treeId, 'node_tree', 1),
        host: ref(hostId, 'object', 2),
        hostModifier: ref(hostMod, 'modifier', 1),
      },
    },
    { step: 'nodes', detail: EXPECTED_NODES },
    {
      step: 'grid-ports',
      detail: {
        vx: { id: 'Vertices X', handle: 'n1:input:Vertices X', type: 'NodeSocketInt' },
        vy: { id: 'Vertices Y', handle: 'n1:input:Vertices Y', type: 'NodeSocketInt' },
        sizeX: {
          id: 'Size X',
          handle: 'n1:input:Size X',
          type: 'NodeSocketFloatDistance',
        },
        sizeY: {
          id: 'Size Y',
          handle: 'n1:input:Size Y',
          type: 'NodeSocketFloatDistance',
        },
        mesh: { id: 'Mesh', handle: 'n1:output:Mesh', type: 'NodeSocketGeometry' },
      },
    },
    {
      step: 'math-props',
      detail: { operation: 'ADD', valueId: 'Value', valueHandle: 'n3:input:Value' },
    },
    {
      step: 'defaults',
      detail: {
        grid: { vx: 3, vy: 2, sizeY: 1 },
        math: { operation: 'MULTIPLY', value: 2 },
      },
    },
    {
      step: 'expose',
      detail: {
        geometry: EXPECTED_CONTROLS.geometry,
        span: EXPECTED_CONTROLS.span,
        seededValue: 2,
        hostModifierRevision: 2,
      },
    },
    {
      step: 'links',
      detail: {
        links: [
          'group_input:output:Socket_1->n1:input:Size X',
          'n1:output:Mesh->n2:input:Geometry',
          'n2:output:Geometry->group_output:input:Socket_0',
        ],
        counts: { nodes: 5, links: 3, interfaces: 2, users: 1 },
      },
    },
    {
      step: 'sample-baseline',
      detail: {
        digest: DIGESTS.base,
        bounds: sampleFacts.baselineBounds,
        controls: { Socket_1: 2 },
      },
    },
    {
      step: 'attach',
      detail: {
        peer: ref(peerId, 'object', 2),
        peerModifier: ref(peerMod, 'modifier', 1),
        tree: ref(treeId, 'node_tree', 14),
      },
    },
    {
      step: 'deny-shared',
      detail: {
        code: 'scope_forbidden',
        detail: 'shared node tree write requires an explicit shared scope',
      },
    },
    { step: 'shared-allowed', detail: { treeRevision: 15 } },
    {
      step: 'deny-linked',
      detail: { code: 'input_is_linked', detail: "input socket 'Size X' (Size X) is linked" },
    },
    { step: 'deny-range', detail: { value: 'out_of_range', default: 'out_of_range' } },
    { step: 'values', detail: { host: 2.5, peer: 5, treeRevision: 15 } },
    {
      step: 'stale-rejections',
      detail: {
        treeBeforeShared: 14,
        treeCurrent: 15,
        valueExpected: 2,
        valueCurrent: 3,
        inspectExpected: 14,
        inspectCurrent: 15,
      },
    },
  ]
  need(Array.isArray(steps) && steps.length === expectedSteps.length, 'gn-steps')
  for (let index = 0; index < expectedSteps.length; index += 1) {
    const actual = steps[index]
    need(isRecord(actual), 'gn-steps')
    need(
      same(Object.keys(actual).sort(), ['detail', 'step']) &&
        actual.step === expectedSteps[index].step &&
        same(actual.detail, expectedSteps[index].detail),
      'gn-steps',
    )
  }
}

function verifyReceipts(g: Json, opEvents: Json[], sampleFacts: Json): Json {
  const receipts = g.receiptSizes
  need(Array.isArray(receipts) && receipts.length === 45, 'receipts-count')
  need(isRecord(g.renderedSamples), 'rendered-samples')
  const expectedKeys = g.ops.map((op: string, index: number) => `${index + 1}-${op}`)
  need(same(Object.keys(g.renderedSamples).sort(), [...expectedKeys].sort()), 'rendered-samples')
  for (let index = 0; index < 45; index += 1) {
    const op = g.ops[index]
    const key = expectedKeys[index]
    const size = receipts[index]
    need(isRecord(size), 'receipt-shape')
    need(
      same(Object.keys(size).sort(), [
        'failureCode',
        'gnPlace',
        'gnPresent',
        'index',
        'op',
        'renderedBytes',
        'valueBytes',
      ]),
      'receipt-shape',
    )
    need(size.index === index + 1 && size.op === op, 'receipt-match')
    need(
      isInt(size.renderedBytes) &&
        size.renderedBytes > 0 &&
        isInt(size.valueBytes) &&
        size.valueBytes > 0,
      'receipt-shape',
    )
    const event = opEvents[index]
    need(isRecord(event) && event.op === op, 'receipt-match')
    need(
      event.renderedBytes === size.renderedBytes && event.valueBytes === size.valueBytes,
      'receipt-bytes',
    )
    const sampleText = g.renderedSamples[key]
    need(typeof sampleText === 'string', 'rendered-samples')
    let receipt: unknown
    try {
      receipt = JSON.parse(sampleText)
    } catch {
      need(false, 'receipt-shape')
    }
    need(isRecord(receipt), 'receipt-shape')
    const expectedFailureCode = EXPECTED_FAILURE_BY_INDEX[index + 1] ?? null
    const receiptOk = expectedFailureCode === null
    need(
      receipt.version === 1 && receipt.op === op && receipt.persistence === null,
      'receipt-match',
    )
    need(receipt.ok === receiptOk, 'receipt-failure')
    if (receiptOk) {
      need(isRecord(receipt.gn), 'receipt-gn')
      if (op === 'modeling_gn_catalog') {
        need(same(Object.keys(receipt.gn).sort(), ['catalog', 'search']), 'receipt-gn')
        need(
          Array.isArray(event.gnKeys) && same([...event.gnKeys].sort(), ['catalog', 'search']),
          'receipt-gn',
        )
      } else {
        need(
          same(Object.keys(receipt.gn), ['handles']) &&
            isRecord(receipt.gn.handles) &&
            Object.keys(receipt.gn.handles).length > 0,
          'receipt-gn',
        )
      }
    } else need(!('gn' in receipt), 'receipt-shape')
    const expectedReceiptKeys = (
      receiptOk ? [...BASE_RECEIPT_KEYS, 'gn'] : BASE_RECEIPT_KEYS
    ).sort()
    need(same(Object.keys(receipt).sort(), expectedReceiptKeys), 'receipt-shape')
    if (receiptOk) {
      need(receipt.failure === null, 'receipt-failure')
    } else {
      need(
        same(receipt.failure, {
          code: expectedFailureCode,
          scene_changed: false,
          recovery: 'rejected_before_write',
        }),
        'receipt-failure',
      )
    }
    for (const keyName of ['targets', 'affected', 'artifacts']) {
      need(
        Array.isArray(receipt[keyName]) && same(receipt[keyName], event[keyName]),
        'receipt-match',
      )
    }
    need(
      Array.isArray(receipt.observations) &&
        Array.isArray(event.observations) &&
        receipt.observations.length === event.observations.length,
      'receipt-match',
    )
    for (
      let observationIndex = 0;
      observationIndex < event.observations.length;
      observationIndex += 1
    ) {
      const rawObservation = event.observations[observationIndex]
      need(isRecord(rawObservation) && isRecord(rawObservation.data), 'receipt-match')
      const { data: _data, ...projected } = rawObservation
      need(same(receipt.observations[observationIndex], projected), 'receipt-match')
    }
    const summary = receipt.summary
    need(isRecord(summary), 'receipt-summary')
    need(
      same(Object.keys(summary).sort(), [
        'affected',
        'artifacts',
        'failure',
        'observations',
        'ok',
        'op',
        'persistence',
        'targets',
      ]),
      'receipt-summary',
    )
    need(
      summary.ok === receiptOk && summary.op === op && summary.persistence === null,
      'receipt-summary',
    )
    need(
      summary.targets === receipt.targets.length &&
        summary.affected === receipt.affected.length &&
        summary.observations === receipt.observations.length &&
        summary.artifacts === receipt.artifacts.length,
      'receipt-summary',
    )
    need(same(summary.failure, receipt.failure), 'receipt-summary')
    need(event.receiptOk === receiptOk, 'receipt-failure')
    need(same(event.failure, receipt.failure), 'receipt-failure')
    need(
      event.failureCode === expectedFailureCode && size.failureCode === expectedFailureCode,
      'receipt-failure',
    )
    const expectedDomainGn = receiptOk || index + 1 === 43
    need(size.gnPresent === expectedDomainGn && event.gnPresent === expectedDomainGn, 'receipt-gn')
    if (expectedDomainGn) {
      need(event.gnPlace === 'domain.gn' && size.gnPlace === 'domain.gn', 'receipt-gn')
      need(
        Array.isArray(event.gnKeys) &&
          event.gnKeys.length > 0 &&
          event.gnKeys.every((key: unknown) => typeof key === 'string' && key.length > 0),
        'receipt-gn',
      )
      if (!receiptOk) need(same(event.gnKeys, ['error']), 'receipt-gn')
    } else {
      need(event.gnPlace === null && size.gnPlace === null && event.gnKeys === null, 'receipt-gn')
    }
    need(Buffer.byteLength(sampleText, 'utf8') === size.renderedBytes, 'receipt-bytes')
    need(!/[A-Za-z]:[\\/]/.test(sampleText), 'receipt-path')
  }
  const receiptAt = (n: number): Json =>
    JSON.parse(g.renderedSamples[`${n}-${EXPECTED_OPS[n - 1]}`]) as Json
  const hostId = sampleFacts.hostId
  const hostMesh = sampleFacts.hostMesh
  const hostMod = sampleFacts.hostMod
  const peerId = sampleFacts.peerId
  const peerMesh = sampleFacts.peerMesh
  const peerMod = sampleFacts.peerMod
  const treeId = sampleFacts.treeId
  const observation = (targetId: string, revision: number, digest: string, revisions: Json) => ({
    target: ref(targetId, 'object', revision),
    view: 'evaluated',
    digest,
    coverage: 'complete',
    revisions,
  })
  const baselineRevisions15 = {
    [hostId]: 2,
    [hostMesh]: 1,
    [hostMod]: 2,
    [treeId]: 15,
  }
  const hostRevisions = { [hostId]: 3, [hostMesh]: 1, [hostMod]: 3, [treeId]: 15 }
  const peerRevisions = { [peerId]: 3, [peerMesh]: 1, [peerMod]: 2, [treeId]: 15 }
  const sample38 = receiptAt(38)
  need(
    same(sample38.targets, [ref(hostId, 'object', 2), ref(treeId, 'node_tree', 15)]) &&
      same(sample38.affected, []) &&
      same(sample38.observations, [observation(hostId, 2, DIGESTS.base, baselineRevisions15)]) &&
      same(sample38.artifacts, [
        { id: 'obs-' + hostId, kind: 'observation', reference: DIGESTS.base },
      ]) &&
      same(sample38.gn, {
        handles: { tree: { id: treeId, revision: 15, generation: 0 } },
      }),
    'receipt-match',
  )
  const value39 = receiptAt(39)
  need(
    same(value39.targets, [ref(hostId, 'object', 2), ref(treeId, 'node_tree', 15)]) &&
      same(value39.affected, [ref(hostId, 'object', 3), ref(hostMod, 'modifier', 3)]) &&
      same(value39.observations, [observation(hostId, 3, DIGESTS.host, hostRevisions)]) &&
      same(value39.artifacts, [
        { id: 'obs-' + hostId, kind: 'observation', reference: DIGESTS.host },
      ]) &&
      same(value39.gn, {
        handles: {
          modifier_ref: ref(hostMod, 'modifier', 3),
          identifier: 'Socket_1',
          value: 2.5,
        },
      }),
    'receipt-instance',
  )
  const value40 = receiptAt(40)
  need(
    same(value40.targets, [ref(peerId, 'object', 2), ref(treeId, 'node_tree', 15)]) &&
      same(value40.affected, [ref(peerId, 'object', 3), ref(peerMod, 'modifier', 2)]) &&
      same(value40.observations, [observation(peerId, 3, DIGESTS.peer, peerRevisions)]) &&
      same(value40.artifacts, [
        { id: 'obs-' + peerId, kind: 'observation', reference: DIGESTS.peer },
      ]) &&
      same(value40.gn, {
        handles: {
          modifier_ref: ref(peerMod, 'modifier', 2),
          identifier: 'Socket_1',
          value: 5,
        },
      }),
    'receipt-instance',
  )
  const inspect41 = receiptAt(41)
  need(
    same(inspect41.targets, [ref(treeId, 'node_tree', 15)]) &&
      same(inspect41.gn, {
        handles: {
          nodes: EXPECTED_INSPECT_NODES,
          links: EXPECTED_LINKS,
          tree: { id: treeId, revision: 15, generation: 0, name: 'GnAcceptance' },
          users: [
            { object_id: hostId, modifier_ref: ref(hostMod, 'modifier', 3) },
            { object_id: peerId, modifier_ref: ref(peerMod, 'modifier', 2) },
          ],
        },
      }),
    'receipt-inspect',
  )
  const sample44 = receiptAt(44)
  need(
    same(sample44.targets, [ref(hostId, 'object', 3), ref(treeId, 'node_tree', 15)]) &&
      same(sample44.affected, []) &&
      same(sample44.observations, [observation(hostId, 3, DIGESTS.host, hostRevisions)]) &&
      same(sample44.artifacts, [
        { id: 'obs-' + hostId, kind: 'observation', reference: DIGESTS.host },
      ]) &&
      same(sample44.gn, {
        handles: { tree: { id: treeId, revision: 15, generation: 0 } },
      }),
    'receipt-match',
  )
  const sample45 = receiptAt(45)
  need(
    same(sample45.targets, [ref(peerId, 'object', 3), ref(treeId, 'node_tree', 15)]) &&
      same(sample45.affected, []) &&
      same(sample45.observations, [observation(peerId, 3, DIGESTS.peer, peerRevisions)]) &&
      same(sample45.artifacts, [
        { id: 'obs-' + peerId, kind: 'observation', reference: DIGESTS.peer },
      ]) &&
      same(sample45.gn, {
        handles: { tree: { id: treeId, revision: 15, generation: 0 } },
      }),
    'receipt-match',
  )
  return { receiptSizes: receipts }
}

function verifyGn(target: GnTarget, parsed: Json, report: Json): Json {
  const { opEvents, doctorCount, pyCount, opCount, readyCount } = verifyToolEvents(
    report,
    parsed,
    target,
  )
  need(isRecord(report.ptc), 'ptc-shape')
  need(report.ptc.outerOk === true, 'ptc-shape')
  need(
    typeof report.ptc.text === 'string' &&
      report.ptc.text.startsWith('{"ok":true,"tree":') &&
      ['"base":', '"nodes":', '"steps":', '"pyPayload":', '"samples":'].every((marker) =>
        report.ptc.text.includes(marker),
      ),
    'ptc-shape',
  )
  const g = report.ptcGn
  need(isRecord(g), 'gn-missing')
  need('summary' in g, 'gn-summary')
  need(
    same(Object.keys(g).sort(), [
      'allSuccessHaveGn',
      'base',
      'controls',
      'failures',
      'instanceSamplesDiffer',
      'negativeDenialsOk',
      'nodes',
      'ok',
      'ops',
      'opsCount',
      'ports',
      'pyBaseAdoptOnly',
      'pyCalls',
      'pyPayload',
      'receiptSizes',
      'renderedSamples',
      'revisions',
      'revisionsOk',
      'samples',
      'steps',
      'summary',
      'tree',
    ]),
    'gn-shape',
  )
  need(g.ok === true, 'gn-shape')
  need(g.opsCount === 45, 'ops-count')
  need(Array.isArray(g.ops) && g.ops.length === 45, 'ops-count')
  for (const op of g.ops) need(typeof op === 'string' && GN_ACTION_SET.has(op), 'gn-action')
  need(same(g.ops, EXPECTED_OPS), 'gn-actions')
  const actionCounts: Record<string, number> = {}
  for (const op of g.ops) actionCounts[op] = (actionCounts[op] ?? 0) + 1
  need(
    same(Object.keys(actionCounts).sort(), EXPECTED_ACTION_COUNTS_SORTED) &&
      same(actionCounts, EXPECTED_ACTION_COUNTS),
    'gn-actions',
  )
  need(g.pyCalls === 1, 'py-count')
  need(isRecord(g.pyPayload), 'py-payload')
  need(same(Object.keys(g.pyPayload).sort(), ['baseOnly', 'bytes', 'lines']), 'py-payload')
  need(g.pyPayload.baseOnly === true, 'py-base-only')
  need(g.pyBaseAdoptOnly === true, 'py-base-only')
  need(isInt(g.pyPayload.lines) && g.pyPayload.lines === 29, 'py-payload')
  need(isInt(g.pyPayload.bytes) && g.pyPayload.bytes === PINNED[target].pyBytes, 'py-payload')
  need(
    Array.isArray(g.steps) &&
      isRecord(g.steps[0]) &&
      g.steps[0].step === 'base' &&
      isRecord(g.steps[0].detail) &&
      g.steps[0].detail.pyBytes === g.pyPayload.bytes,
    'py-payload',
  )
  for (const key of [
    'allSuccessHaveGn',
    'pyBaseAdoptOnly',
    'instanceSamplesDiffer',
    'negativeDenialsOk',
    'revisionsOk',
  ]) {
    need(g[key] === true, 'gn-flags')
  }
  verifyTree(g.tree, target)
  need(same(g.nodes, EXPECTED_NODES), 'gn-nodes')
  need(same(g.ports, EXPECTED_PORTS), 'gn-ports')
  need(same(g.controls, EXPECTED_CONTROLS), 'gn-controls')
  verifyBase(g.base, target)
  verifyFailures(g.failures)
  const sampleFacts = verifySamples(g.samples, g.tree, g.base, target)
  verifyRevisions(g.revisions)
  verifySteps(g.steps, g, sampleFacts)
  verifySummary(g)
  const receiptFacts = verifyReceipts(g, opEvents, sampleFacts)
  const identity = {
    hostTag: report.hostTag,
    gatewayTag: report.gatewayTag,
    instanceId: report.instanceId,
    sessionId: report.sessionId,
    parentId: report.parentId,
  }
  const resources = {
    treeId: g.tree.id,
    hostObjectId: g.base.host.object.id,
    hostMeshId: g.base.host.mesh.id,
    hostModifierId: g.samples.host.modifier.id,
    peerObjectId: g.base.peer.object.id,
    peerMeshId: g.base.peer.mesh.id,
    peerModifierId: g.samples.peer.modifier.id,
  }
  const digests = {
    base: g.samples.baseline.digest,
    host: g.samples.host.digest,
    peer: g.samples.peer.digest,
  }
  const failureCodes = Object.fromEntries(
    Object.entries(g.failures).map(([key, value]) => [key, (value as Json).code]),
  )
  const shell =
    target === 'desktop'
      ? {
          electron: parsed.electron,
          node: parsed.node,
          officialSourceCommit: parsed.officialSourceCommit,
          stopped: parsed.summary.stopped,
          loopback: parsed.summary.loopback,
          ready: parsed.summary.ready,
          keyringIsolated: parsed.summary.keyringIsolated,
          visibleWindow: parsed.summary.visibleWindow,
          modelRequest: parsed.summary.modelRequest,
        }
      : null
  return {
    target,
    run: parsed.run,
    mode: parsed.mode,
    hostVersion: parsed.hostVersion,
    packageSHA256: parsed.packageSHA256,
    extensionSha256: report.extensionSha256,
    permissionMode: parsed.permissionMode,
    rolloutSlices: [...parsed.rolloutSlices],
    gatewayPort: parsed.gateway.port,
    gatewayClosed: target === 'web' ? parsed.gateway.closed === true : null,
    blender: [...report.blender],
    scene: report.scene,
    doctorCalls: report.doctorCalls,
    doctorKind: report.doctorKind,
    modelSteps: report.modelSteps,
    preStepGuard: report.preStepGuard,
    preStepRejected: report.preStepRejected,
    correctPreset: report.correctPreset,
    readyStatusChecks: report.readyStatusChecks,
    stableCycleMs: report.stableCycleMs,
    checks: { ...report.checks },
    tools: { ...report.tools },
    disposed: report.disposed,
    released: report.released,
    releaseExpected: report.releaseExpected,
    testProcessStopped: report.testProcessStopped,
    gatewayListed: report.gatewayListed,
    toolEvents: {
      total: report.toolEvents.length,
      ready: readyCount,
      doctor: doctorCount,
      py: pyCount,
      op: opCount,
    },
    opsCount: g.opsCount,
    ops: [...g.ops],
    actions: [...GN_ACTIONS],
    actionCounts,
    pyCalls: g.pyCalls,
    pyPayload: { ...g.pyPayload },
    flags: {
      allSuccessHaveGn: g.allSuccessHaveGn,
      pyBaseAdoptOnly: g.pyBaseAdoptOnly,
      instanceSamplesDiffer: g.instanceSamplesDiffer,
      negativeDenialsOk: g.negativeDenialsOk,
      revisionsOk: g.revisionsOk,
    },
    tree: { ...g.tree },
    nodes: g.nodes,
    ports: g.ports,
    controls: g.controls,
    base: g.base,
    samples: g.samples,
    failures: g.failures,
    failureCodes,
    revisions: g.revisions,
    steps: g.steps,
    receiptSizes: receiptFacts.receiptSizes,
    renderedSamplesCount: Object.keys(g.renderedSamples).length,
    identity,
    resources,
    digests,
    shell,
  }
}

function verifyParsedSummary(target: GnTarget, run: string, parsed: Json): Json {
  need(parsed.target === target, 'summary-target')
  need(parsed.run === run, 'summary-run')
  need(parsed.passed === true, 'summary-passed')
  need(Array.isArray(parsed.errors) && parsed.errors.length === 0, 'summary-errors')
  const report = parsed.report
  need(isRecord(report), 'report-missing')
  if (target === 'desktop') verifyDesktopShell(parsed, report)
  else verifyWebEnvelope(parsed)
  verifyEnvelope(target, parsed, report)
  verifyReportCore(target, parsed, report)
  return verifyGn(target, parsed, report)
}

function verifyGnSummary(target: GnTarget, run: string, raw: string | Buffer | Json): Json {
  need(target === 'web' || target === 'desktop', 'target')
  need(typeof run === 'string' && run.length > 0, 'run-id')
  need(run === EXPECTED_RUNS[target], 'run-mismatch')
  const parsed = parseGnSummary(raw)
  return verifyParsedSummary(target, run, parsed)
}

function verifyGnPair(webRaw: string | Buffer | Json, desktopRaw: string | Buffer | Json): Json {
  const webParsed = parseGnSummary(webRaw)
  const desktopParsed = parseGnSummary(desktopRaw)
  const web = verifyParsedSummary('web', EXPECTED_RUNS.web, webParsed)
  const desktop = verifyParsedSummary('desktop', EXPECTED_RUNS.desktop, desktopParsed)
  need(web.packageSHA256 === desktop.packageSHA256, 'cross-package')
  need(web.extensionSha256 === desktop.extensionSha256, 'cross-extension')
  need(web.hostVersion === desktop.hostVersion, 'cross-host')
  need(same(web.rolloutSlices, desktop.rolloutSlices), 'cross-slices')
  need(same(web.blender, desktop.blender), 'cross-blender')
  need(web.target === 'web' && desktop.target === 'desktop', 'cross-target')
  need(web.run !== desktop.run, 'cross-identity')
  need(web.scene !== desktop.scene, 'cross-identity')
  need(web.gatewayPort !== desktop.gatewayPort, 'cross-identity')
  need(web.identity.instanceId !== desktop.identity.instanceId, 'cross-identity')
  need(web.identity.sessionId !== desktop.identity.sessionId, 'cross-identity')
  need(web.identity.parentId !== desktop.identity.parentId, 'cross-identity')
  need(web.identity.hostTag !== desktop.identity.hostTag, 'cross-identity')
  need(web.identity.gatewayTag !== desktop.identity.gatewayTag, 'cross-identity')
  for (const key of [
    'treeId',
    'hostObjectId',
    'hostMeshId',
    'hostModifierId',
    'peerObjectId',
    'peerMeshId',
    'peerModifierId',
  ]) {
    need(web.resources[key] !== desktop.resources[key], 'cross-identity')
  }
  need(
    web.releaseExpected === true && web.released === true && web.gatewayClosed === true,
    'cross-release',
  )
  need(
    desktop.releaseExpected === false &&
      desktop.released === null &&
      desktop.gatewayClosed === null &&
      desktop.shell &&
      desktop.shell.stopped === true &&
      desktop.shell.loopback === true &&
      desktop.shell.ready === true &&
      desktop.disposed === true &&
      desktop.testProcessStopped === true,
    'cross-release',
  )
  return {
    ok: true,
    packageSHA256: web.packageSHA256,
    extensionSha256: web.extensionSha256,
    hostVersion: web.hostVersion,
    web,
    desktop,
  }
}
// __GN_PTC_VERIFIER_END__

function cloneSummary(base: Json): Json {
  const copy = structuredClone(base) as Json
  if (base.summary && base.summary.result === base.report) copy.summary.result = copy.report
  return copy
}

function expectError(run: () => unknown, code: string): void {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught, 'expected rejection ' + code).toBeInstanceOf(Error)
  expect((caught as { code?: string }).code, (caught as Error).message).toBe(code)
}

function rejectOn(
  target: GnTarget,
  base: Json,
  change: (summary: Json) => void,
  code: string,
): void {
  const copy = cloneSummary(base)
  change(copy)
  expectError(() => verifyGnSummary(target, EXPECTED_RUNS[target], copy), code)
}

const webReject = (change: (summary: Json) => void, code: string) =>
  rejectOn('web', REAL_WEB_SUMMARY, change, code)
const desktopReject = (change: (summary: Json) => void, code: string) =>
  rejectOn('desktop', REAL_DESKTOP_SUMMARY, change, code)

function pairReject(
  changeWeb: (summary: Json) => void,
  changeDesktop: (summary: Json) => void,
  code: string,
): void {
  const web = cloneSummary(REAL_WEB_SUMMARY)
  const desktop = cloneSummary(REAL_DESKTOP_SUMMARY)
  changeWeb(web)
  changeDesktop(desktop)
  expectError(() => verifyGnPair(web, desktop), code)
}

describe('GN dual-end retained evidence verifier', () => {
  it('accepts Web g29c-web and Desktop g29d-desktop evidence with pinned same-package facts', () => {
    expect(BUNDLED_EXTENSION_SHA256).toBe(EXPECTED_EXTENSION_SHA256)
    const web = verifyGnSummary('web', EXPECTED_RUNS.web, REAL_WEB_SUMMARY_JSON)
    const webBuffered = verifyGnSummary(
      'web',
      EXPECTED_RUNS.web,
      Buffer.from(REAL_WEB_SUMMARY_JSON, 'utf8'),
    )
    expect(webBuffered).toEqual(web)
    const desktopJson = JSON.stringify(REAL_DESKTOP_SUMMARY)
    const desktop = verifyGnSummary('desktop', EXPECTED_RUNS.desktop, desktopJson)
    const desktopBuffered = verifyGnSummary(
      'desktop',
      EXPECTED_RUNS.desktop,
      Buffer.from(desktopJson, 'utf8'),
    )
    expect(desktopBuffered).toEqual(desktop)

    expect(web).toMatchObject({
      target: 'web',
      run: 'g29c-web',
      mode: 'gn',
      hostVersion: EXPECTED_HOST_VERSION,
      packageSHA256: EXPECTED_PACKAGE_SHA256,
      extensionSha256: EXPECTED_EXTENSION_SHA256,
      permissionMode: 'danger-full-access',
      gatewayPort: 1878,
      gatewayClosed: true,
      scene: PINNED.web.scene,
      doctorCalls: 1,
      doctorKind: 'ok',
      modelSteps: 0,
      preStepGuard: true,
      preStepRejected: 1,
      correctPreset: true,
      readyStatusChecks: 4,
      disposed: true,
      released: true,
      releaseExpected: true,
      testProcessStopped: true,
      gatewayListed: true,
      opsCount: 45,
      pyCalls: 1,
      renderedSamplesCount: 45,
    })
    expect(web.blender).toEqual(EXPECTED_BLENDER)
    expect(web.rolloutSlices).toEqual(EXPECTED_SLICES)
    expect(web.toolEvents).toEqual({ total: 53, ready: 4, doctor: 1, py: 1, op: 45 })
    expect(web.actions).toEqual(GN_ACTIONS)
    expect(web.actionCounts).toEqual(EXPECTED_ACTION_COUNTS)
    expect(web.pyPayload).toEqual({ baseOnly: true, lines: 29, bytes: 1827 })
    expect(web.flags).toEqual({
      allSuccessHaveGn: true,
      pyBaseAdoptOnly: true,
      instanceSamplesDiffer: true,
      negativeDenialsOk: true,
      revisionsOk: true,
    })
    expect(web.nodes).toEqual(EXPECTED_NODES)
    expect(web.ports).toEqual(EXPECTED_PORTS)
    expect(web.controls).toEqual(EXPECTED_CONTROLS)
    expect(web.tree).toEqual({
      id: PINNED.web.treeId,
      kind: 'node_tree',
      revision: 15,
      generation: 0,
    })
    expect(web.resources).toEqual({
      treeId: PINNED.web.treeId,
      hostObjectId: PINNED.web.hostObjectId,
      hostMeshId: PINNED.web.hostMeshId,
      hostModifierId: PINNED.web.hostModifierId,
      peerObjectId: PINNED.web.peerObjectId,
      peerMeshId: PINNED.web.peerMeshId,
      peerModifierId: PINNED.web.peerModifierId,
    })
    expect(web.digests).toEqual(DIGESTS)
    expect(web.samples.host.controls).toEqual({ Socket_1: 2.5 })
    expect(web.samples.peer.controls).toEqual({ Socket_1: 5 })
    expect(web.samples.baseline.digest).toBe(DIGESTS.base)
    expect(web.samples.host.digest).toBe(DIGESTS.host)
    expect(web.samples.peer.digest).toBe(DIGESTS.peer)
    expect(web.failureCodes).toEqual(EXPECTED_FAILURE_CODES)
    expect(web.revisions.final).toEqual({
      tree: 15,
      host: 3,
      peer: 3,
      hostModifier: 3,
      peerModifier: 2,
      staleTree: 14,
    })
    expect(web.receiptSizes).toHaveLength(45)
    expect(web.steps).toHaveLength(18)
    expect(web.shell).toBeNull()

    expect(desktop).toMatchObject({
      target: 'desktop',
      run: 'g29d-desktop',
      mode: 'gn',
      hostVersion: EXPECTED_HOST_VERSION,
      packageSHA256: EXPECTED_PACKAGE_SHA256,
      extensionSha256: EXPECTED_EXTENSION_SHA256,
      permissionMode: 'read-only',
      gatewayPort: 8070,
      gatewayClosed: null,
      scene: PINNED.desktop.scene,
      doctorCalls: 1,
      doctorKind: 'ok',
      modelSteps: 0,
      preStepGuard: true,
      preStepRejected: 1,
      correctPreset: true,
      readyStatusChecks: 4,
      disposed: true,
      released: null,
      releaseExpected: false,
      testProcessStopped: true,
      gatewayListed: true,
      opsCount: 45,
      pyCalls: 1,
      renderedSamplesCount: 45,
    })
    expect(desktop.blender).toEqual(EXPECTED_BLENDER)
    expect(desktop.rolloutSlices).toEqual(EXPECTED_SLICES)
    expect(desktop.toolEvents).toEqual({ total: 53, ready: 4, doctor: 1, py: 1, op: 45 })
    expect(desktop.actions).toEqual(GN_ACTIONS)
    expect(desktop.actionCounts).toEqual(EXPECTED_ACTION_COUNTS)
    expect(desktop.pyPayload).toEqual({ baseOnly: true, lines: 29, bytes: 1831 })
    expect(desktop.flags).toEqual({
      allSuccessHaveGn: true,
      pyBaseAdoptOnly: true,
      instanceSamplesDiffer: true,
      negativeDenialsOk: true,
      revisionsOk: true,
    })
    expect(desktop.nodes).toEqual(EXPECTED_NODES)
    expect(desktop.ports).toEqual(EXPECTED_PORTS)
    expect(desktop.controls).toEqual(EXPECTED_CONTROLS)
    expect(desktop.tree).toEqual({
      id: PINNED.desktop.treeId,
      kind: 'node_tree',
      revision: 15,
      generation: 0,
    })
    expect(desktop.resources).toEqual({
      treeId: PINNED.desktop.treeId,
      hostObjectId: PINNED.desktop.hostObjectId,
      hostMeshId: PINNED.desktop.hostMeshId,
      hostModifierId: PINNED.desktop.hostModifierId,
      peerObjectId: PINNED.desktop.peerObjectId,
      peerMeshId: PINNED.desktop.peerMeshId,
      peerModifierId: PINNED.desktop.peerModifierId,
    })
    expect(desktop.digests).toEqual(DIGESTS)
    expect(desktop.samples.host.controls).toEqual({ Socket_1: 2.5 })
    expect(desktop.samples.peer.controls).toEqual({ Socket_1: 5 })
    expect(desktop.failureCodes).toEqual(EXPECTED_FAILURE_CODES)
    expect(desktop.revisions.final).toEqual({
      tree: 15,
      host: 3,
      peer: 3,
      hostModifier: 3,
      peerModifier: 2,
      staleTree: 14,
    })
    expect(desktop.receiptSizes).toHaveLength(45)
    expect(desktop.steps).toHaveLength(18)
    expect(desktop.shell).toEqual({
      electron: '44.11.5',
      node: '24.22.3',
      officialSourceCommit: '22f5e5ba5fe4990824a6d5101e75d752763d9ac0',
      stopped: true,
      loopback: true,
      ready: true,
      keyringIsolated: true,
      visibleWindow: false,
      modelRequest: false,
    })
  })

  it('verifies the same-package pair while keeping each end distinct', () => {
    const pair = verifyGnPair(REAL_WEB_SUMMARY_JSON, JSON.stringify(REAL_DESKTOP_SUMMARY))
    expect(pair.ok).toBe(true)
    expect(pair.packageSHA256).toBe(EXPECTED_PACKAGE_SHA256)
    expect(pair.extensionSha256).toBe(EXPECTED_EXTENSION_SHA256)
    expect(pair.hostVersion).toBe(EXPECTED_HOST_VERSION)
    expect(pair.web.target).toBe('web')
    expect(pair.desktop.target).toBe('desktop')
    expect(pair.web.run).toBe('g29c-web')
    expect(pair.desktop.run).toBe('g29d-desktop')
    expect(pair.web.gatewayClosed).toBe(true)
    expect(pair.desktop.gatewayClosed).toBeNull()
    expect(pair.web.released).toBe(true)
    expect(pair.web.releaseExpected).toBe(true)
    expect(pair.desktop.released).toBeNull()
    expect(pair.desktop.releaseExpected).toBe(false)
    expect(pair.web.scene).not.toBe(pair.desktop.scene)
    expect(pair.web.identity.instanceId).not.toBe(pair.desktop.identity.instanceId)
    expect(pair.web.identity.sessionId).not.toBe(pair.desktop.identity.sessionId)
    expect(pair.web.identity.parentId).not.toBe(pair.desktop.identity.parentId)
    expect(pair.web.identity.hostTag).not.toBe(pair.desktop.identity.hostTag)
    expect(pair.web.identity.gatewayTag).not.toBe(pair.desktop.identity.gatewayTag)
    expect(pair.web.gatewayPort).not.toBe(pair.desktop.gatewayPort)
    expect(pair.web.resources.treeId).not.toBe(pair.desktop.resources.treeId)
    expect(pair.web.resources.hostObjectId).not.toBe(pair.desktop.resources.hostObjectId)
    expect(pair.web.resources.peerObjectId).not.toBe(pair.desktop.resources.peerObjectId)
    expect(pair.web.resources.hostModifierId).not.toBe(pair.desktop.resources.hostModifierId)
    expect(pair.web.resources.peerModifierId).not.toBe(pair.desktop.resources.peerModifierId)
    expect(pair.desktop.shell.stopped).toBe(true)
    expect(pair.desktop.shell.loopback).toBe(true)
    expect(pair.desktop.shell.ready).toBe(true)
    expect(pair.desktop.shell.visibleWindow).toBe(false)
    expect(pair.desktop.shell.modelRequest).toBe(false)
  })

  it('rejects missing or tampered envelope, package, version, doctor, inference and release fields', () => {
    webReject((s) => {
      delete s.report
    }, 'report-missing')
    webReject((s) => {
      delete s.report.ptcGn
    }, 'gn-missing')
    webReject((s) => {
      s.passed = false
    }, 'summary-passed')
    webReject((s) => {
      s.errors = ['x']
    }, 'summary-errors')
    webReject((s) => {
      s.report.errors = ['x']
    }, 'report-errors')
    webReject((s) => {
      s.target = 'desktop'
    }, 'summary-target')
    webReject((s) => {
      s.report.target = 'desktop'
    }, 'report-target')
    webReject((s) => {
      s.mode = '73'
    }, 'summary-mode')
    webReject((s) => {
      s.report.run = 'other'
    }, 'report-envelope')
    webReject((s) => {
      s.run = 'other'
    }, 'summary-run')
    webReject((s) => {
      s.packageSHA256 = hex('other')
    }, 'package-sha')
    webReject((s) => {
      s.packageSHA256 = hex('other')
      s.report.packageSHA256 = hex('other')
    }, 'package-pin')
    webReject((s) => {
      s.hostVersion = '0.4.0-alpha.3'
    }, 'host-version')
    webReject((s) => {
      s.report.extensionSha256 = hex('other')
    }, 'extension-sha')
    webReject((s) => {
      s.report.blender = [4, 3, 0]
    }, 'blender-version')
    webReject((s) => {
      s.tgz.bytes = 1
    }, 'package-size')
    webReject((s) => {
      s.permissionMode = 'read-only'
      s.report.permissionMode = 'read-only'
    }, 'permission-mode')
    webReject((s) => {
      s.rolloutSlices = s.rolloutSlices.filter((x: string) => x !== '5.10')
      s.report.rolloutSlices = [...s.rolloutSlices]
    }, 'rollout-slices')
    webReject((s) => {
      s.report.scene = hex('other')
    }, 'scene')
    webReject((s) => {
      s.report.doctorCalls = 2
    }, 'doctor-once')
    webReject((s) => {
      s.report.doctorKind = 'fail'
    }, 'doctor-kind')
    webReject((s) => {
      s.report.checks.doctorOnce = false
    }, 'checks')
    webReject((s) => {
      delete s.report.checks.gnRevisions
    }, 'checks')
    webReject((s) => {
      s.report.modelSteps = 1
    }, 'no-inference')
    webReject((s) => {
      s.report.preStepRejected = 0
    }, 'pre-step')
    webReject((s) => {
      s.report.correctPreset = false
    }, 'preset')
    webReject((s) => {
      s.report.tools.blenderPy = false
    }, 'tools')
    webReject((s) => {
      s.report.tools.subagent = true
    }, 'tools')
    webReject((s) => {
      s.report.released = false
    }, 'released')
    webReject((s) => {
      s.report.releaseExpected = false
      s.report.released = null
    }, 'released')
    webReject((s) => {
      s.gateway.closed = false
    }, 'gateway-closed')
    webReject((s) => {
      s.report.disposed = false
    }, 'disposed')
    webReject((s) => {
      s.report.testProcessStopped = false
    }, 'process-stopped')
    webReject((s) => {
      s.report.gatewayTag = hex('gw').slice(0, 16)
    }, 'gateway-tag')
    webReject((s) => {
      s.report.sessionId = 'user-gui:other'
    }, 'session-binding')
    webReject((s) => {
      s.summary = {}
    }, 'web-summary-shape')
    webReject((s) => {
      s.desktopLog = 'runs/x/desktop.log'
    }, 'web-summary-shape')
    webReject((s) => {
      s.electron = '44.11.5'
    }, 'web-summary-shape')
    expectError(() => verifyGnSummary('web', EXPECTED_RUNS.web, '{bad'), 'summary-json')
    expectError(() => verifyGnSummary('web', 'other', REAL_WEB_SUMMARY_JSON), 'run-mismatch')
    expectError(
      () => verifyGnSummary('desktop', EXPECTED_RUNS.desktop, REAL_WEB_SUMMARY_JSON),
      'summary-target',
    )
    expectError(
      () => verifyGnSummary('web', EXPECTED_RUNS.web, REAL_DESKTOP_SUMMARY),
      'summary-target',
    )

    desktopReject((s) => {
      s.summary.stopped = false
    }, 'desktop-fields')
    desktopReject((s) => {
      s.summary.loopback = false
    }, 'desktop-fields')
    desktopReject((s) => {
      s.summary.ready = false
    }, 'desktop-fields')
    desktopReject((s) => {
      s.summary.visibleWindow = true
    }, 'visible-window-claim')
    desktopReject((s) => {
      s.summary.modelRequest = true
    }, 'model-request-claim')
    desktopReject((s) => {
      s.summary.keyringIsolated = false
    }, 'desktop-fields')
    desktopReject((s) => {
      s.summary.result = { ...s.report, done: false }
    }, 'desktop-result')
    desktopReject((s) => {
      delete s.summary
    }, 'desktop-summary-shape')
    desktopReject((s) => {
      s.electron = 'not-semver'
    }, 'desktop-fields')
    desktopReject((s) => {
      s.officialSourceCommit = 'bad'
    }, 'desktop-fields')
    desktopReject((s) => {
      delete s.desktopLog
    }, 'desktop-shape')
    desktopReject((s) => {
      s.hostLog = 'runs/g29d-desktop/web.log'
    }, 'desktop-shape')
    desktopReject((s) => {
      s.report.released = true
    }, 'released')
    desktopReject((s) => {
      s.report.releaseExpected = true
      s.report.released = true
    }, 'released')
    desktopReject((s) => {
      s.report.releaseExpected = true
      s.report.released = null
    }, 'released')
    desktopReject((s) => {
      s.gateway.closed = true
    }, 'gateway-release')
    desktopReject((s) => {
      s.report.disposed = false
    }, 'disposed')
    desktopReject((s) => {
      s.report.testProcessStopped = false
    }, 'process-stopped')
    desktopReject((s) => {
      s.report.scene = REAL_WEB_SUMMARY.report.scene
    }, 'scene')
    desktopReject((s) => {
      s.packageSHA256 = hex('other')
      s.report.packageSHA256 = hex('other')
    }, 'package-pin')
    desktopReject((s) => {
      s.permissionMode = 'danger-full-access'
      s.summary.permissionMode = 'danger-full-access'
      s.report.permissionMode = 'danger-full-access'
    }, 'permission-mode')
  })

  it('rejects tool profile, PY count, action coverage and receipt tampering', () => {
    webReject((s) => {
      s.report.toolEvents.pop()
    }, 'tool-profile')
    webReject((s) => {
      const event = s.report.toolEvents[8]
      s.report.toolEvents.splice(8, 0, { ...event })
      s.report.toolEvents.forEach((e: Json, i: number) => {
        e.seq = i + 1
      })
    }, 'tool-profile')
    webReject((s) => {
      const py = s.report.toolEvents[7]
      const op = s.report.toolEvents[8]
      s.report.toolEvents[7] = op
      s.report.toolEvents[8] = py
      s.report.toolEvents.forEach((e: Json, i: number) => {
        e.seq = i + 1
      })
    }, 'tool-profile')
    webReject((s) => {
      s.report.toolEvents[7].text = 'PY ok\nstdout: OTHER'
    }, 'py-init')
    webReject((s) => {
      s.report.ptcGn.pyCalls = 2
    }, 'py-count')
    webReject((s) => {
      s.report.ptcGn.pyPayload.baseOnly = false
    }, 'py-base-only')
    webReject((s) => {
      s.report.ptcGn.pyBaseAdoptOnly = false
    }, 'py-base-only')
    webReject((s) => {
      s.report.ptcGn.pyPayload.bytes = 1
    }, 'py-payload')
    webReject((s) => {
      s.report.ptcGn.steps[0].detail.pyBytes = 1
    }, 'py-payload')
    desktopReject((s) => {
      s.report.ptcGn.pyPayload.bytes = 1827
    }, 'py-payload')
    webReject((s) => {
      s.report.ptcGn.opsCount = 44
    }, 'ops-count')
    webReject((s) => {
      s.report.ptcGn.ops[44] = 'modeling_gn_unknown'
    }, 'gn-action')
    webReject((s) => {
      s.report.ptcGn.ops[44] = 'modeling_gn_catalog'
    }, 'gn-actions')
    webReject((s) => {
      s.report.ptcGn.receiptSizes.pop()
    }, 'receipts-count')
    webReject((s) => {
      delete s.report.ptcGn.renderedSamples['45-modeling_gn_sample']
    }, 'rendered-samples')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'])
      receipt.op = 'modeling_gn_value'
      s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'] = JSON.stringify(receipt)
    }, 'receipt-match')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'])
      receipt.extra = true
      s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'] = JSON.stringify(receipt)
    }, 'receipt-shape')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'])
      delete receipt.gn
      s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'] = JSON.stringify(receipt)
    }, 'receipt-gn')
    webReject((s) => {
      s.report.ptcGn.receiptSizes[0].renderedBytes = 1
    }, 'receipt-bytes')
    webReject((s) => {
      s.report.ptcGn.receiptSizes[0].gnPresent = false
    }, 'receipt-gn')
    webReject((s) => {
      s.report.toolEvents[8].op = 'modeling_gn_value'
    }, 'receipt-match')
    webReject((s) => {
      s.report.toolEvents[8].renderedBytes = 1
    }, 'receipt-bytes')
    webReject((s) => {
      s.report.toolEvents[8].valueBytes = 1
    }, 'receipt-bytes')
    webReject((s) => {
      s.report.toolEvents[8].targets = [
        { id: hex('x'), kind: 'object', revision: 1, generation: 0 },
      ]
    }, 'receipt-match')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'])
      receipt.summary.targets = 1
      s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'] = JSON.stringify(receipt)
    }, 'receipt-summary')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['35-modeling_gn_default'])
      receipt.failure.code = 'out_of_range'
      s.report.ptcGn.renderedSamples['35-modeling_gn_default'] = JSON.stringify(receipt)
    }, 'receipt-failure')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['35-modeling_gn_default'])
      receipt.gn = { handles: {} }
      s.report.ptcGn.renderedSamples['35-modeling_gn_default'] = JSON.stringify(receipt)
    }, 'receipt-shape')
    webReject((s) => {
      s.report.toolEvents[8 + 31].failureCode = 'out_of_range'
    }, 'receipt-failure')
    webReject((s) => {
      s.report.ptcGn.receiptSizes[31].failureCode = 'out_of_range'
    }, 'receipt-failure')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['39-modeling_gn_value'])
      receipt.gn.handles.value = 3.5
      s.report.ptcGn.renderedSamples['39-modeling_gn_value'] = JSON.stringify(receipt)
    }, 'receipt-instance')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['40-modeling_gn_value'])
      receipt.gn.handles.value = 6
      s.report.ptcGn.renderedSamples['40-modeling_gn_value'] = JSON.stringify(receipt)
    }, 'receipt-instance')
    webReject((s) => {
      const receipt = JSON.parse(s.report.ptcGn.renderedSamples['41-modeling_gn_inspect'])
      receipt.gn.handles.users[0].modifier_ref.revision = 4
      s.report.ptcGn.renderedSamples['41-modeling_gn_inspect'] = JSON.stringify(receipt)
    }, 'receipt-inspect')
    webReject((s) => {
      const text = s.report.ptcGn.renderedSamples['1-modeling_gn_catalog']
      s.report.ptcGn.renderedSamples['1-modeling_gn_catalog'] = text.replace('Grid', 'C:/x')
    }, 'receipt-path')
    webReject((s) => {
      s.report.toolEvents[8].gnKeys = null
    }, 'receipt-gn')
    webReject((s) => {
      s.report.toolEvents[8].receiptOk = false
    }, 'receipt-failure')
    webReject((s) => {
      s.report.ptcGn.allSuccessHaveGn = false
    }, 'gn-flags')
    webReject((s) => {
      s.report.ptcGn.instanceSamplesDiffer = false
    }, 'gn-flags')
    webReject((s) => {
      s.report.ptcGn.negativeDenialsOk = false
    }, 'gn-flags')
    webReject((s) => {
      s.report.ptcGn.revisionsOk = false
    }, 'gn-flags')
  })

  it('rejects scene, instance values, sample revisions and denial tampering', () => {
    webReject((s) => {
      s.report.ptcGn.tree.revision = 14
    }, 'gn-tree')
    webReject((s) => {
      s.report.ptcGn.tree.id = hex('tree')
    }, 'gn-tree')
    webReject((s) => {
      s.report.ptcGn.nodes.grid = 'n9'
    }, 'gn-nodes')
    webReject((s) => {
      s.report.ptcGn.ports.gridVX = 'X'
    }, 'gn-ports')
    webReject((s) => {
      s.report.ptcGn.controls.span.max_value = 20
    }, 'gn-controls')
    webReject((s) => {
      s.report.ptcGn.controls.span.min_value = 0
    }, 'gn-controls')
    webReject((s) => {
      s.report.ptcGn.controls.readback.peer = 2.5
    }, 'gn-controls')
    webReject((s) => {
      s.report.ptcGn.base.host.base_faces = 5
    }, 'gn-base')
    webReject((s) => {
      s.report.ptcGn.base.filepath = 'other.blend'
    }, 'gn-base')
    webReject((s) => {
      s.report.ptcGn.base.host.object.id = s.report.ptcGn.base.peer.object.id
    }, 'gn-base')
    webReject((s) => {
      s.report.ptcGn.samples.peer.controls.Socket_1 = 2.5
    }, 'instance-values')
    webReject((s) => {
      s.report.ptcGn.samples.host.controls.Socket_1 = 2.4
    }, 'instance-values')
    desktopReject((s) => {
      s.report.ptcGn.samples.host.controls.Socket_1 = 2.4
    }, 'instance-values')
    webReject((s) => {
      s.report.ptcGn.samples.host.digest = s.report.ptcGn.samples.peer.digest
    }, 'sample-digest')
    webReject((s) => {
      s.report.ptcGn.samples.host.target.revision = 2
    }, 'sample-revisions')
    webReject((s) => {
      s.report.ptcGn.samples.peer.modifier.revision = 1
    }, 'sample-revisions')
    webReject((s) => {
      s.report.ptcGn.samples.baseline.tree.revision = 15
    }, 'sample-revisions')
    webReject((s) => {
      s.report.ptcGn.samples.sharedWrite.tree.revision = 14
    }, 'sample-revisions')
    webReject((s) => {
      s.report.ptcGn.samples.host.bounds.size[0] = 3
    }, 'sample-bounds')
    webReject((s) => {
      s.report.ptcGn.samples.host.counts.vertices = 5
    }, 'sample-counts')
    webReject((s) => {
      s.report.ptcGn.samples.host.artifact.reference = hex('other')
    }, 'sample-artifact')
    webReject((s) => {
      s.report.ptcGn.samples.host.report.complete = false
    }, 'sample-report')
    webReject((s) => {
      s.report.ptcGn.samples.host.revisions[s.report.ptcGn.base.host.object.id] = 2
    }, 'sample-revisions')
    webReject((s) => {
      s.report.ptcGn.samples.postFailure.digest = hex('changed')
    }, 'sample-digest')
    webReject((s) => {
      s.report.ptcGn.samples.preDenial.digest = hex('changed')
    }, 'sample-digest')
    webReject((s) => {
      delete s.report.ptcGn.samples.host
    }, 'sample-set')
    webReject((s) => {
      s.report.ptcGn.samples.extra = s.report.ptcGn.samples.host
    }, 'sample-set')
    webReject((s) => {
      s.report.ptcGn.revisions.final.tree = 14
    }, 'revisions')
    webReject((s) => {
      s.report.ptcGn.revisions.writes[13].label = 'default-other'
    }, 'revisions')
    webReject((s) => {
      s.report.ptcGn.revisions.writes[5].treeBefore = 4
    }, 'revisions')
    webReject((s) => {
      s.report.ptcGn.revisions.failures.treeRevisionStable = false
    }, 'revisions')
    webReject((s) => {
      s.report.ptcGn.revisions.stale.inspectCurrent = 14
    }, 'revisions')
    webReject((s) => {
      s.report.ptcGn.failures.sharedScope.code = 'scope_required'
    }, 'failure-code')
    webReject((s) => {
      s.report.ptcGn.failures.inputIsLinked.op = 'modeling_gn_value'
    }, 'failure-code')
    webReject((s) => {
      s.report.ptcGn.failures.sharedScope.detail = 'x'
    }, 'failure-code')
    webReject((s) => {
      s.report.ptcGn.failures.sharedScope.scene_changed = true
    }, 'failure-shape')
    webReject((s) => {
      s.report.ptcGn.failures.sharedScope.recovery = 'applied'
    }, 'failure-shape')
    webReject((s) => {
      s.report.ptcGn.failures.sharedScope.domainHasGn = true
    }, 'failure-shape')
    webReject((s) => {
      s.report.ptcGn.failures.staleInspect.domainError.expected_revision = 13
    }, 'failure-stale')
    webReject((s) => {
      s.report.ptcGn.failures.staleInspect.domainError.current_revision = 14
    }, 'failure-stale')
    webReject((s) => {
      s.report.ptcGn.failures.staleInspect.error.expected_revision = 13
    }, 'failure-stale')
    webReject((s) => {
      delete s.report.ptcGn.failures.staleValue
    }, 'failure-set')
    webReject((s) => {
      s.report.ptcGn.failures.extra = s.report.ptcGn.failures.sharedScope
    }, 'failure-set')
    webReject((s) => {
      s.report.ptcGn.failures.staleInspect.domainError = null
    }, 'failure-stale')
    desktopReject((s) => {
      s.report.ptcGn.failures.staleInspect.domainError.current_revision = 14
    }, 'failure-stale')
  })

  it('rejects missing or forged GN structure, summary and steps', () => {
    webReject((s) => {
      s.report.ptcGn.summary.tree.revision = 14
    }, 'gn-summary')
    webReject((s) => {
      s.report.ptcGn.summary.base.host.faces = 5
    }, 'gn-summary')
    webReject((s) => {
      s.report.ptcGn.summary.nodes.grid = 'n9'
    }, 'gn-summary')
    webReject((s) => {
      s.report.ptcGn.summary.controls.span.max_value = 20
    }, 'gn-summary')
    webReject((s) => {
      s.report.ptcGn.summary.ok = false
    }, 'gn-summary')
    webReject((s) => {
      delete s.report.ptcGn.summary
    }, 'gn-summary')
    webReject((s) => {
      s.report.ptcGn.steps.pop()
    }, 'gn-steps')
    webReject((s) => {
      s.report.ptcGn.steps[10].detail.digest = hex('other')
    }, 'gn-steps')
    webReject((s) => {
      s.report.ptcGn.steps[11].detail.peer.revision = 3
    }, 'gn-steps')
    webReject((s) => {
      s.report.ptcGn.steps[17].detail.treeCurrent = 14
    }, 'gn-steps')
    webReject((s) => {
      s.report.ptcGn.steps[12].detail.code = 'scope_required'
    }, 'gn-steps')
    webReject((s) => {
      s.report.ptcGn.steps[15].detail.default = 'input_is_linked'
    }, 'gn-steps')
    webReject((s) => {
      s.report.ptcGn.steps[0].detail.peer.revision = 2
    }, 'gn-steps')
  })

  it('rejects cross-end impersonation, mixed release evidence and forged pairs', () => {
    expectError(() => verifyGnPair(REAL_WEB_SUMMARY_JSON, REAL_WEB_SUMMARY_JSON), 'summary-target')
    expectError(
      () => verifyGnPair(REAL_DESKTOP_SUMMARY_JSON, REAL_DESKTOP_SUMMARY_JSON),
      'summary-target',
    )
    expectError(
      () => verifyGnPair(REAL_DESKTOP_SUMMARY_JSON, REAL_WEB_SUMMARY_JSON),
      'summary-target',
    )
    pairReject(
      () => {},
      (s) => {
        s.packageSHA256 = hex('other')
        s.report.packageSHA256 = hex('other')
      },
      'package-pin',
    )
    pairReject(
      () => {},
      (s) => {
        s.report.scene = REAL_WEB_SUMMARY.report.scene
      },
      'scene',
    )
    pairReject(
      () => {},
      (s) => {
        s.report.released = true
      },
      'released',
    )
    pairReject(
      () => {},
      (s) => {
        s.report.releaseExpected = true
        s.report.released = true
      },
      'released',
    )
    pairReject(
      () => {},
      (s) => {
        s.gateway.closed = true
      },
      'gateway-release',
    )
    pairReject(
      (s) => {
        s.gateway.closed = false
      },
      () => {},
      'gateway-closed',
    )
    pairReject(
      (s) => {
        s.report.released = false
      },
      () => {},
      'released',
    )
    pairReject(
      (s) => {
        s.summary = {}
      },
      () => {},
      'web-summary-shape',
    )
    pairReject(
      () => {},
      (s) => {
        s.summary.stopped = false
      },
      'desktop-fields',
    )
    pairReject(
      () => {},
      (s) => {
        s.summary.result = { ...s.report, done: false }
      },
      'desktop-result',
    )
    pairReject(
      () => {},
      (s) => {
        const newInstance = REAL_WEB_SUMMARY.report.instanceId
        const newSession = REAL_WEB_SUMMARY.report.sessionId
        const newHostTag = REAL_WEB_SUMMARY.report.hostTag
        s.report.instanceId = newInstance
        s.report.sessionId = newSession
        s.report.hostTag = newHostTag
        s.report.gatewayTag = sha256(newHostTag + '|' + s.gateway.port + '|' + newInstance).slice(
          0,
          16,
        )
        for (const event of s.report.toolEvents) event.hostTag = newHostTag
      },
      'cross-identity',
    )
  })
})
