/**
 * 6.7 blender_see 视图证据关联集成夹具。
 *
 * 使用真实 plugin.apply 六工具注册链、真实 rollout 选择器与本地假 Gateway，
 * 使用本地回环测试服务，不启动 Blender 或读取用户工程。原生链使用真实读路由与引擎，
 * 仅替换会话记录与 addon。旧的 HostContext 服务接缝另测修订竞态。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { createViewApi } from '../../../../runtime/core/engine-api/view.js'
import { callerFromRequest } from '../../../../runtime/http/caller.js'
import { callerFromExec } from '../../../../src/host/exec-context.js'
import { createViewRoutes } from '../../../../runtime/http/routes/view.js'
import type { RequestContext } from '../../../../runtime/http/context.js'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, valueSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools'
import * as plugin from '../../../../src/index.js'
import type { HostContext } from '../../../../src/host/context.js'
import { resetDnnHomeCache } from '../../../../src/features/dnn/home.js'
import { renderStructured } from '../../../../src/surfaces/core/render.js'
import { resetFrameCache } from '../../../../src/utils/frame-cache.js'
import {
  VIEW_EVIDENCE_MARKER,
  VIEW_EVIDENCE_SERVICE,
  type ViewEvidenceBinding,
  type ViewEvidenceCaptureRequest,
  type ViewEvidenceResourceRef,
  type ViewEvidenceSource,
} from '../../../../src/tools/see/presenter.js'
import { TOOL_OUTPUT_SCHEMAS } from '../../../../shared/protocol/tool-surface.generated.js'
import { createFakeContext } from '../../../helpers/fake-context.js'
import { startFakeBackend } from '../../../helpers/fake-backend.mjs'
import { encodePng } from '../../../helpers/png-writer.js'
import { pkgPath } from '../../../helpers/pkg.js'

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const VIEW_ENABLE = ['4.1', '4.2', '6.7'] as const
const TARGET: ViewEvidenceResourceRef = {
  id: '11111111-2222-4333-8444-555555555555',
  kind: 'object',
  revision: 3,
  generation: 0,
}
const PNG = encodePng({
  width: 8,
  height: 4,
  bitDepth: 8,
  colorType: 2,
  sample: (x, y, channel) => (x * 17 + y * 31 + channel * 7) % 256,
})
const PNG_SHA = createHash('sha256').update(PNG).digest('hex')
const VIEW_META = {
  mode: 'viewport',
  viewpoint: 'custom',
  width: 8,
  height: 4,
  view_matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  proj_matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1],
  from: [4, -4, 3],
  look_at: [0, 0, 1],
  lens: 35,
  ortho: false,
  ortho_scale: null,
}
const ENV_KEYS = [
  'DSH_HOME',
  'DSH_BLENDER_HOME',
  'DSH_BLENDER_PROFILE_HOME',
  'DSH_BLENDER_PROFILE',
  'DSH_BLENDER_SHARED_HOME',
  'DSH_BLENDER_WORKDIR',
  KEY,
] as const
const BASELINE = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]))
const ARTIFACT_ROOT = pkgPath('temp', 'test-artifacts', 'see-evidence-ptc')
const roots: string[] = []
const disposers: Array<() => void> = []
let backend: Awaited<ReturnType<typeof startFakeBackend>>

function jsonResponse(body: unknown, status = 200) {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(body)),
  }
}

function viewResponse(png: Uint8Array, meta: Record<string, unknown>) {
  return {
    status: 200,
    headers: {
      'content-type': 'image/png',
      'x-dsh-view': encodeURIComponent(JSON.stringify(meta)),
    },
    body: Buffer.from(png),
  }
}

function isolatedHome(): string {
  mkdirSync(ARTIFACT_ROOT, { recursive: true })
  const home = mkdtempSync(path.join(ARTIFACT_ROOT, 'h-'))
  roots.push(home)
  return home
}

function plan(profile: 'web' | 'desktop', enable: readonly string[] = VIEW_ENABLE): string {
  return JSON.stringify({ [profile]: { version: ALPHA2, enable: [...enable] } })
}

function configureEnv(home: string, profile: 'web' | 'desktop', rollout: string | undefined): void {
  delete process.env.DSH_BLENDER_HOME
  delete process.env.DSH_HOME
  process.env.DSH_BLENDER_PROFILE_HOME = home
  process.env.DSH_BLENDER_PROFILE = profile
  process.env.DSH_BLENDER_SHARED_HOME = path.join(home, 's')
  process.env.DSH_BLENDER_WORKDIR = path.join(home, 'w')
  if (rollout === undefined) delete process.env[KEY]
  else process.env[KEY] = rollout
  resetDnnHomeCache()
}

function makeAttachments() {
  const saved: Uint8Array[] = []
  let seq = 0
  const service = {
    imageLimits: { mediaTypes: ['image/png'] },
    async saveImage({ data, name }: { data: Uint8Array; name: string }) {
      seq += 1
      saved.push(Uint8Array.from(data))
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
      const width = data.byteLength >= 24 ? dv.getUint32(16) : 1
      const height = data.byteLength >= 24 ? dv.getUint32(20) : 1
      return {
        attachmentId: 'att-' + String(seq) + '-' + name,
        mediaType: 'image/png',
        bytes: data.length,
        width,
        height,
        name,
      }
    },
  }
  return { service, saved }
}

type SourceOptions = {
  target?: ViewEvidenceResourceRef
  bind?: ViewEvidenceSource['bindViewCapture']
  current?: ViewEvidenceSource['currentResource']
}

function makeSource(options: SourceOptions = {}) {
  const target = options.target ?? TARGET
  const requests: ViewEvidenceCaptureRequest[] = []
  const currentIds: string[] = []
  const bind =
    options.bind ??
    (async (request: ViewEvidenceCaptureRequest): Promise<ViewEvidenceBinding> => ({
      capture_id: request.capture_id,
      session_id: request.session_id,
      instance_id: request.instance_id,
      content_sha256: request.content_sha256,
      target: { ...target },
    }))
  const current =
    options.current ?? (async (_id: string): Promise<ViewEvidenceResourceRef> => ({ ...target }))
  const source: ViewEvidenceSource = {
    bindViewCapture(request) {
      requests.push(request)
      return bind(request)
    },
    currentResource(resourceId) {
      currentIds.push(resourceId)
      return current(resourceId)
    },
  }
  return { source, requests, currentIds }
}

interface Surface {
  home: string
  run(name: string, args: Record<string, unknown>, exec?: unknown): Promise<Record<string, unknown>>
}

function createSurface(options: {
  profile?: 'web' | 'desktop'
  rollout?: string
  attachments: ReturnType<typeof makeAttachments>['service']
  source?: ViewEvidenceSource
}): Surface {
  const profile = options.profile ?? 'web'
  const home = isolatedHome()
  configureEnv(home, profile, options.rollout)
  const fake = createFakeContext()
  ;(fake.ctx as HostContext).profileContext = { name: profile }
  ;(fake.ctx as unknown as { get: (name: string) => unknown }).get = (name: string) =>
    name === 'attachments'
      ? options.attachments
      : name === VIEW_EVIDENCE_SERVICE
        ? options.source
        : undefined
  plugin.apply(fake.ctx, { autoStart: false, tui: false, port: backend.port })
  disposers.push(() => fake.dispose())
  const tools = fake.tools
  return {
    home,
    async run(name, args, exec = {}) {
      const tool = tools.find((item) => item.name === name)
      if (!tool || typeof tool.execute !== 'function') throw new Error('missing ' + name)
      return (await (tool.execute as (args: unknown, exec: unknown) => Promise<unknown>)(
        args,
        exec,
      )) as Record<string, unknown>
    },
  }
}

function acceptSee(value: Record<string, unknown>): void {
  const schema = valueSchemaSpecToJsonSchema(TOOL_OUTPUT_SCHEMAS.blender_see)
  expect(validateJsonSchemaValue(schema, value)).toEqual([])
}

function expectAttachmentReturned(value: Record<string, unknown>): void {
  const images = renderStructured({}, value).filter(
    (block): block is { type: 'image'; attachment: Record<string, unknown> } =>
      block.type === 'image',
  )
  expect(images.map((block) => block.attachment)).toEqual([value.image])
}

function evidenceOf(value: Record<string, unknown>): Record<string, unknown> | null {
  const lines = String(value.text ?? '').split('\n')
  const line = lines.find((entry) => entry.startsWith(VIEW_EVIDENCE_MARKER))
  if (!line) return null
  return JSON.parse(line.slice(VIEW_EVIDENCE_MARKER.length)) as Record<string, unknown>
}

function attachmentIdOf(value: Record<string, unknown>): string {
  return String((value.image as Record<string, unknown> | undefined)?.attachmentId ?? '')
}

function requestsSince(
  mark: number,
): Array<{ method: string; path: string; body: Record<string, unknown> }> {
  return backend.requests.slice(mark) as Array<{
    method: string
    path: string
    body: Record<string, unknown>
  }>
}

function viewRequestSince(mark: number): Record<string, unknown> | undefined {
  return requestsSince(mark).find((entry) => entry.method === 'POST' && entry.path === '/view')
    ?.body
}

function assertNoSceneMutation(mark: number): void {
  const paths = requestsSince(mark).map((entry) => entry.path)
  expect(paths).not.toContain('/act')
  expect(paths).not.toContain('/cmd')
  expect(paths).not.toContain('/plan')
  expect(paths).not.toContain('/headless')
  expect(paths).not.toContain('/txn')
}

function readySessions(rows: Array<{ id: string; instanceId: string }>) {
  return rows.map((row) => ({
    id: row.id,
    kind: 'user-gui',
    status: 'ready',
    instanceId: row.instanceId,
    owner: { hostId: 'host-1', dshSessionId: 'ds-1', agentId: 'main' },
    agents: [],
    grants: [],
    paused: false,
  }))
}

beforeAll(async () => {
  backend = await startFakeBackend()
})

afterAll(async () => {
  await backend.close()
})

beforeEach(() => {
  resetFrameCache()
})

afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) {
    try {
      dispose()
    } catch {
      /* cleanup must not mask assertions */
    }
  }
  backend.setHandler('POST /view', null)
  backend.setHandler('POST /lease', null)
  backend.setHandler('GET /frame.png', null)
  for (const key of ENV_KEYS) {
    const value = BASELINE.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetDnnHomeCache()
  resetFrameCache()
  for (const dir of roots.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      /* best-effort temp cleanup */
    }
  }
})

describe('blender_see view evidence associations through real plugin.apply', () => {
  it.each(['web', 'desktop'] as const)(
    'keeps legacy capture off and binds real attachment content on with 6.7 (%s)',
    async (profile) => {
      backend.setHandler('POST /view', () => viewResponse(PNG, VIEW_META))
      const legacyAttachments = makeAttachments()
      const legacySource = makeSource()
      const off = createSurface({
        profile,
        rollout: undefined,
        attachments: legacyAttachments.service,
        source: legacySource.source,
      })
      const offMark = backend.requests.length
      const offOut = await off.run('blender_see', {
        viewpoint: 'viewport',
        aspect: '16:9',
        max_size: 1024,
        force: true,
      })
      acceptSee(offOut)
      expect(offOut.image).toBeTruthy()
      expectAttachmentReturned(offOut)
      expect(String(offOut.text)).not.toContain(VIEW_EVIDENCE_MARKER)
      expect(legacySource.requests).toHaveLength(0)
      const offView = viewRequestSince(offMark)
      expect(offView).toMatchObject({
        mode: 'current',
        width: 1024,
        height: 576,
        instanceId: 'inst-1',
        sessionId: 'sess-1',
      })

      const attachments = makeAttachments()
      const source = makeSource()
      const on = createSurface({
        profile,
        rollout: plan(profile),
        attachments: attachments.service,
        source: source.source,
      })
      const onMark = backend.requests.length
      const onOut = await on.run('blender_see', {
        viewpoint: 'viewport',
        aspect: '16:9',
        max_size: 1024,
        force: true,
      })
      acceptSee(onOut)
      expect(onOut.image).toBeTruthy()
      expectAttachmentReturned(onOut)
      expect(String(onOut.text)).toContain('SEE viewport')
      const onView = viewRequestSince(onMark)
      expect(onView).toEqual(offView)
      assertNoSceneMutation(onMark)
      expect(source.requests).toHaveLength(1)
      expect(source.currentIds).toEqual([TARGET.id])
      const request = source.requests[0]
      expect(request.capture_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      )
      expect(request).toMatchObject({
        session_id: 'sess-1',
        instance_id: 'inst-1',
        content_sha256: PNG_SHA,
        viewpoint: 'viewport',
        width: 8,
        height: 4,
        camera: null,
        frame: null,
      })
      expect(request.pose).toEqual({
        view_matrix: [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [0, 0, 1, 0],
          [0, 0, 0, 1],
        ],
        proj_matrix: [
          [2, 0, 0, 0],
          [0, 2, 0, 0],
          [0, 0, 2, 0],
          [0, 0, 0, 1],
        ],
        from: [4, -4, 3],
        look_at: [0, 0, 1],
        lens: 35,
        ortho: false,
        ortho_scale: null,
      })
      const evidence = evidenceOf(onOut)
      expect(evidence).toEqual({
        attributed: true,
        target: TARGET,
        viewpoint: 'viewport',
        camera: null,
        frame: null,
        pose: request.pose,
        size: { width: 8, height: 4 },
        content_sha256: PNG_SHA,
        attachment_id: attachmentIdOf(onOut),
      })
      expect(evidence).not.toHaveProperty('verdict')
      expect(evidence).not.toHaveProperty('pass')
      expect(attachments.saved).toHaveLength(1)
      expect(createHash('sha256').update(attachments.saved[0]).digest('hex')).toBe(PNG_SHA)
      expect(existsSync(path.join(on.home, 'modeling'))).toBe(false)
    },
  )

  it.each(['web', 'desktop'] as const)(
    'carries the same frame through the read route and engine without a Host service (%s)',
    async (profile) => {
      const attachments = makeAttachments()
      const off = createSurface({ profile, attachments: attachments.service })
      const [session] = readySessions([{ id: 'sess-1', instanceId: 'inst-1' }])
      const exec = { agent: { id: 'main', session: { id: 'ds-1' } } }
      session.owner = callerFromExec(exec)
      let live = session
      let fault = ''
      const ids: unknown[] = []
      const paths: string[] = []
      const engine = createViewApi({
        paths: { VIEW_PNG_WIN: path.join(off.home, 'view.png') },
        metrics: { views: 0 },
        addon: {
          async send(
            command: string,
            { spec }: { spec: Record<string, unknown> },
            _: number,
            opts: unknown,
          ) {
            expect(command).toBe('get_viewport_screenshot')
            expect(opts).toEqual({ instanceId: session.instanceId })
            expect(spec).not.toHaveProperty('view_evidence')
            expect(spec).not.toHaveProperty('revision')
            ids.push(spec.capture_id)
            paths.push(String(spec.path))
            writeFileSync(String(spec.path), PNG)
            if (fault === 'replaced') live = { ...session }
            return JSON.stringify({
              ok: true,
              mode: spec.mode,
              path: spec.path,
              width: 8,
              height: 4,
              frame: 17,
              camera: spec.mode === 'camera' ? 'CamA' : null,
              matrix: { view: VIEW_META.view_matrix, proj: VIEW_META.proj_matrix },
              spec: { ...VIEW_META, mode: spec.mode },
              objects_in_frame: ['x'.repeat(7000)],
              view_evidence: {
                capture_id: fault === 'replay' ? ids[1] : spec.capture_id,
                content_sha256: fault === 'swapped' ? '0'.repeat(64) : PNG_SHA,
                target: fault === 'unmanaged' ? null : TARGET,
              },
            })
          },
        },
      } as unknown as Parameters<typeof createViewApi>[0])
      const routes = createViewRoutes({
        engine,
        sessionRegistry: { getSession: () => live },
        pushRtt() {},
        stats: { views: 0 },
      } as unknown as Parameters<typeof createViewRoutes>[0])
      backend.setHandler(
        'POST /view',
        async (payload: Record<string, unknown>, req: IncomingMessage) => {
          let response: unknown
          await routes.view({
            payload,
            caller: callerFromRequest(req),
            query: new URL(req.url ?? '/', 'http://localhost').searchParams,
            raw(status: number, headers: unknown, body: unknown) {
              response = { status, headers, body }
            },
            json(status: number, body: unknown) {
              response = jsonResponse(body, status)
            },
          } as RequestContext)
          return response
        },
      )
      const mark = backend.requests.length
      const forged = {
        capture_id: TARGET.id,
        view_evidence: { target: { ...TARGET, revision: 42 } },
        revision: 42,
      }
      const disabled = await off.run('blender_see', forged, exec)
      expectAttachmentReturned(disabled)
      expect(evidenceOf(disabled)).toBeNull()
      expect(ids).toEqual([undefined])
      const on = createSurface({
        profile,
        rollout: plan(profile),
        attachments: attachments.service,
      })
      for (const args of [
        { viewpoint: 'viewport' },
        { viewpoint: 'camera', camera: 'CamA' },
        { viewpoint: 'custom', from: '4,-4,3', look_at: '0,0,1' },
      ]) {
        const out = await on.run('blender_see', { ...args, ...forged }, exec)
        acceptSee(out)
        expectAttachmentReturned(out)
        expect(evidenceOf(out)).toMatchObject({
          attributed: true,
          target: TARGET,
          viewpoint: args.viewpoint,
          frame: 17,
          camera: args.camera ?? null,
          pose: { from: VIEW_META.from, lens: 35 },
          size: { width: 8, height: 4 },
          attachment_id: attachmentIdOf(out),
          content_sha256: PNG_SHA,
        })
        expect(evidenceOf(out)).not.toHaveProperty('verdict')
        expect(attachments.saved.at(-1)).toStrictEqual(Uint8Array.from(PNG))
      }
      expect(evidenceOf(await on.run('blender_see', {}, exec))).toEqual({
        attributed: false,
        reason: 'deduplicated',
      })
      const forced = await on.run('blender_see', { force: true }, exec)
      expectAttachmentReturned(forced)
      expect(evidenceOf(forced)?.attributed).toBe(true)
      for (fault of ['unmanaged', 'swapped', 'replay', 'replaced']) {
        const out = await on.run('blender_see', { force: true }, exec)
        expectAttachmentReturned(out)
        expect(evidenceOf(out)?.attributed, fault).toBe(false)
        expect(evidenceOf(out)).not.toHaveProperty('target')
      }
      expect(new Set(ids).size).toBe(ids.length)
      expect(ids).not.toContain(TARGET.id)
      expect(new Set(paths).size).toBe(paths.length)
      expect(paths.slice(1).some((file) => existsSync(file))).toBe(false)
      assertNoSceneMutation(mark)
    },
  )

  it('returns explicit no-attribution evidence and ignores model-supplied attribution fields', async () => {
    backend.setHandler('POST /view', () => viewResponse(PNG, VIEW_META))
    const noSourceAttachments = makeAttachments()
    const noSource = createSurface({
      rollout: plan('web'),
      attachments: noSourceAttachments.service,
    })
    const noSourceOut = await noSource.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
      force: true,
    })
    acceptSee(noSourceOut)
    expect(noSourceOut.image).toBeTruthy()
    expect(evidenceOf(noSourceOut)).toEqual({ attributed: false, reason: 'no_source' })
    expect(evidenceOf(noSourceOut)).not.toHaveProperty('target')

    const nullAttachments = makeAttachments()
    const nullSource = makeSource({ bind: async () => null })
    const unmanaged = createSurface({
      rollout: plan('web'),
      attachments: nullAttachments.service,
      source: nullSource.source,
    })
    const forgedArgs = {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
      force: true,
      target: TARGET,
      revision: 9,
      content_sha256: 'f'.repeat(64),
      view_evidence: { attributed: true, target: TARGET, revision: 9 },
    }
    const unmanagedOut = await unmanaged.run('blender_see', forgedArgs)
    acceptSee(unmanagedOut)
    expect(unmanagedOut.image).toBeTruthy()
    expect(evidenceOf(unmanagedOut)).toEqual({ attributed: false, reason: 'not_attributed' })
    expect(evidenceOf(unmanagedOut)).not.toHaveProperty('target')

    const validAttachments = makeAttachments()
    const validSource = makeSource()
    const trusted = createSurface({
      rollout: plan('web'),
      attachments: validAttachments.service,
      source: validSource.source,
    })
    const trustedOut = await trusted.run('blender_see', forgedArgs)
    acceptSee(trustedOut)
    const evidence = evidenceOf(trustedOut)
    expect(evidence).toMatchObject({
      attributed: true,
      target: TARGET,
      content_sha256: PNG_SHA,
      attachment_id: attachmentIdOf(trustedOut),
    })
  })

  it('rejects mismatched or malformed source bindings and source failures without failing capture', async () => {
    backend.setHandler('POST /view', () => viewResponse(PNG, VIEW_META))
    const attachments = makeAttachments()
    let mode = 'valid'
    const source: ViewEvidenceSource = {
      bindViewCapture(request) {
        if (mode === 'bind_throw') throw new Error('bind down')
        if (mode === 'null') return null
        const base: ViewEvidenceBinding = {
          capture_id: request.capture_id,
          session_id: request.session_id,
          instance_id: request.instance_id,
          content_sha256: request.content_sha256,
          target: { ...TARGET },
        }
        if (mode === 'wrong_capture')
          return { ...base, capture_id: '33333333-4444-4555-8666-777777777777' }
        if (mode === 'wrong_session') return { ...base, session_id: 'sess-other' }
        if (mode === 'wrong_instance') return { ...base, instance_id: 'inst-other' }
        if (mode === 'wrong_hash') return { ...base, content_sha256: 'b'.repeat(64) }
        if (mode === 'bad_target') return { ...base, target: { ...TARGET, kind: 'scene' as never } }
        if (mode === 'extra_key')
          return { ...base, source: 'model' } as unknown as ViewEvidenceBinding
        return base
      },
      currentResource() {
        if (mode === 'current_throw') throw new Error('current down')
        if (mode === 'revision_changed') return { ...TARGET, revision: 4 }
        return { ...TARGET }
      },
    }
    const surface = createSurface({
      rollout: plan('web'),
      attachments: attachments.service,
      source,
    })
    const cases: Array<[string, string]> = [
      ['wrong_capture', 'source_rejected'],
      ['wrong_session', 'source_rejected'],
      ['wrong_instance', 'source_rejected'],
      ['wrong_hash', 'source_rejected'],
      ['bad_target', 'source_rejected'],
      ['extra_key', 'source_rejected'],
      ['bind_throw', 'source_error'],
      ['current_throw', 'source_error'],
      ['revision_changed', 'revision_changed'],
      ['null', 'not_attributed'],
    ]
    for (const [name, reason] of cases) {
      mode = name
      resetFrameCache()
      const out = await surface.run('blender_see', {
        viewpoint: 'viewport',
        aspect: '16:9',
        max_size: 1024,
        force: true,
      })
      acceptSee(out)
      expect(out.image, name).toBeTruthy()
      expect(evidenceOf(out), name).toEqual({ attributed: false, reason })
    }
  })

  it('binds the same session instance and rejects an update race between binding and revision check', async () => {
    backend.setHandler('POST /view', () => viewResponse(PNG, VIEW_META))
    backend.setHandler('POST /lease', (body: Record<string, unknown>) => {
      if (body.action === 'list')
        return jsonResponse({
          ok: true,
          sessions: readySessions([
            { id: 'sess-a', instanceId: 'inst-a' },
            { id: 'sess-b', instanceId: 'inst-b' },
          ]),
        })
      return jsonResponse({ ok: true, action: body.action })
    })
    const attachments = makeAttachments()
    let revision = 3
    let gate: () => void = () => {}
    let release: (value: ViewEvidenceResourceRef) => void = () => {}
    let currentCalls = 0
    const requests: ViewEvidenceCaptureRequest[] = []
    const source: ViewEvidenceSource = {
      bindViewCapture(request) {
        requests.push(request)
        return {
          capture_id: request.capture_id,
          session_id: request.session_id,
          instance_id: request.instance_id,
          content_sha256: request.content_sha256,
          target: { ...TARGET, revision },
        }
      },
      currentResource() {
        currentCalls += 1
        if (currentCalls === 1) {
          gate()
          return new Promise<ViewEvidenceResourceRef>((resolve) => {
            release = resolve
          })
        }
        return { ...TARGET, revision }
      },
    }
    const surface = createSurface({
      rollout: plan('web'),
      attachments: attachments.service,
      source,
    })
    const entered = new Promise<void>((resolve) => {
      gate = resolve
    })
    const mark = backend.requests.length
    const pending = surface.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
      force: true,
      session_id: 'sess-b',
    })
    await entered
    revision = 4
    release({ ...TARGET, revision: 4 })
    const raced = await pending
    acceptSee(raced)
    expect(raced.image).toBeTruthy()
    expect(evidenceOf(raced)).toEqual({ attributed: false, reason: 'revision_changed' })
    const viewBody = viewRequestSince(mark)
    expect(viewBody).toMatchObject({ sessionId: 'sess-b', instanceId: 'inst-b' })
    expect(requests[0]).toMatchObject({ session_id: 'sess-b', instance_id: 'inst-b' })
    expect(evidenceOf(raced)).not.toHaveProperty('target')

    resetFrameCache()
    const fresh = await surface.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
      force: true,
      session_id: 'sess-a',
    })
    acceptSee(fresh)
    expect(evidenceOf(fresh)).toMatchObject({
      attributed: true,
      target: { ...TARGET, revision: 4 },
      attachment_id: attachmentIdOf(fresh),
    })
  })

  describe.each([
    { label: 'viewport', args: { viewpoint: 'viewport' } },
    { label: 'camera', args: { viewpoint: 'camera', camera: 'CamA' } },
    { label: 'full', args: { full: true } },
    { label: 'custom', args: { viewpoint: 'custom', from: '4,-4,3', look_at: '0,0,1' } },
  ])('$label attachment delivery', ({ label, args }) => {
    beforeEach(() => {
      backend.setHandler('POST /view', () => viewResponse(PNG, VIEW_META))
      backend.setHandler('GET /frame.png', () => viewResponse(PNG, {}))
    })

    it('delivers the first identical frame to each GUI and keeps repeats local by default', async () => {
      const sessions = readySessions([
        { id: 'user-gui:inst-a', instanceId: 'inst-a' },
        { id: 'user-gui:inst-b', instanceId: 'inst-b' },
      ])
      backend.setHandler('POST /lease', (body: Record<string, unknown>) =>
        jsonResponse(body.action === 'list' ? { ok: true, sessions } : { ok: true }),
      )
      const attachments = makeAttachments()
      const surface = createSurface({ attachments: attachments.service })
      const mark = backend.requests.length
      const capture = (session_id: string, force = false) =>
        surface.run('blender_see', { ...args, session_id, ...(force ? { force } : {}) })
      for (const session of sessions) {
        const first = await capture(session.id)
        acceptSee(first)
        expect(String(first.text)).not.toContain('与上一张完全相同')
        expectAttachmentReturned(first)
        expect(String(first.text)).toContain('SEE ' + label)
        expect(String(first.text)).not.toContain(VIEW_EVIDENCE_MARKER)
        expect(JSON.stringify(first)).not.toContain(session.instanceId)
        if (label === 'camera') expect(String(first.text)).toContain('未改 scene.camera')
      }
      for (const session of sessions) {
        const repeated = await capture(session.id)
        expect(repeated.image).toBeUndefined()
        expect(String(repeated.text)).toContain('与上一张完全相同')
        expect(String(repeated.text)).toContain('第 2 次')
        expectAttachmentReturned(await capture(session.id, true))
      }
      expect(attachments.saved).toEqual(Array.from({ length: 4 }, () => Uint8Array.from(PNG)))
      assertNoSceneMutation(mark)
    })

    it('retries the same frame after saveImage fails and deduplicates only after delivery', async () => {
      const attachments = makeAttachments()
      const save = attachments.service.saveImage
      let attempts = 0
      attachments.service.saveImage = async (input) => {
        if (++attempts === 1) throw new Error('temporary storage failure')
        return save(input)
      }
      const surface = createSurface({ rollout: plan('web'), attachments: attachments.service })
      const missed = await surface.run('blender_see', args)
      acceptSee(missed)
      expect(missed.image).toBeUndefined()
      expect(evidenceOf(missed)).toEqual({
        attributed: false,
        reason: label === 'full' ? 'unsupported_view' : 'no_attachment',
      })
      const retry = await surface.run('blender_see', args)
      acceptSee(retry)
      expect(String(retry.text)).not.toContain('与上一张完全相同')
      expectAttachmentReturned(retry)
      expect(evidenceOf(retry)).toEqual({
        attributed: false,
        reason: label === 'full' ? 'unsupported_view' : 'no_source',
      })
      const repeated = await surface.run('blender_see', args)
      expect(repeated.image).toBeUndefined()
      expect(String(repeated.text)).toContain('与上一张完全相同')
      expect(attempts).toBe(2)
      expect(attachments.saved).toEqual([Uint8Array.from(PNG)])
    })
  })

  it.each([
    { session: 'other-conversation', agent: 'main' },
    { session: 'first-conversation', agent: 'other-agent' },
  ])('isolates GUI attachments for host caller $session / $agent', async ({ session, agent }) => {
    backend.setHandler('POST /view', () => viewResponse(PNG, VIEW_META))
    const attachments = makeAttachments()
    const surface = createSurface({
      rollout: plan('desktop'),
      profile: 'desktop',
      attachments: attachments.service,
    })
    const capture = (id: string, agentId: string, callId: string) =>
      surface.run('blender_see', {}, { agent: { id: agentId, session: { id } }, callId })
    expectAttachmentReturned(await capture('first-conversation', 'main', 'call-1'))
    const other = await capture(session, agent, 'call-2')
    expect(String(other.text)).not.toContain('与上一张完全相同')
    expectAttachmentReturned(other)
    expect(JSON.stringify(other)).not.toContain(session)
    expect(JSON.stringify(other)).not.toContain(agent)
    expect((await capture(session, agent, 'call-3')).image).toBeUndefined()
    expect(attachments.saved).toHaveLength(2)
  })

  it('isolates registrations when host caller IDs are absent', async () => {
    backend.setHandler('POST /view', () => viewResponse(PNG, VIEW_META))
    for (let i = 0; i < 2; i++) {
      const attachments = makeAttachments()
      const surface = createSurface({ attachments: attachments.service })
      const first = await surface.run('blender_see', {})
      expect(String(first.text)).not.toContain('与上一张完全相同')
      expectAttachmentReturned(first)
      expect((await surface.run('blender_see', {})).image).toBeUndefined()
      expect(attachments.saved).toHaveLength(1)
    }
  })

  it('preserves dedupe and force behavior with evidence only for newly attached images', async () => {
    backend.setHandler('POST /view', () => viewResponse(PNG, VIEW_META))
    const legacyAttachments = makeAttachments()
    const off = createSurface({
      rollout: undefined,
      attachments: legacyAttachments.service,
    })
    const offFirst = await off.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
    })
    expect(offFirst.image).toBeTruthy()
    expect(String(offFirst.text)).not.toContain(VIEW_EVIDENCE_MARKER)
    const offDup = await off.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
    })
    expect(offDup.image).toBeUndefined()
    expect(String(offDup.text)).toContain('与上一张完全相同')
    expect(String(offDup.text)).not.toContain(VIEW_EVIDENCE_MARKER)
    const offForce = await off.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
      force: true,
    })
    expect(offForce.image).toBeTruthy()
    expect(String(offForce.text)).not.toContain(VIEW_EVIDENCE_MARKER)

    resetFrameCache()
    const attachments = makeAttachments()
    const source = makeSource()
    const on = createSurface({
      rollout: plan('web'),
      attachments: attachments.service,
      source: source.source,
    })
    const first = await on.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
    })
    acceptSee(first)
    expect(first.image).toBeTruthy()
    expect(evidenceOf(first)).toMatchObject({
      attributed: true,
      attachment_id: attachmentIdOf(first),
    })
    expect(source.requests).toHaveLength(1)
    const dup = await on.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
    })
    acceptSee(dup)
    expect(dup.image).toBeUndefined()
    expect(String(dup.text)).toContain('与上一张完全相同')
    expect(evidenceOf(dup)).toEqual({ attributed: false, reason: 'deduplicated' })
    expect(source.requests).toHaveLength(1)
    const forced = await on.run('blender_see', {
      viewpoint: 'viewport',
      aspect: '16:9',
      max_size: 1024,
      force: true,
    })
    acceptSee(forced)
    expect(forced.image).toBeTruthy()
    expect(evidenceOf(forced)).toMatchObject({
      attributed: true,
      content_sha256: PNG_SHA,
      attachment_id: attachmentIdOf(forced),
    })
    expect(attachmentIdOf(forced)).not.toBe(attachmentIdOf(first))
    expect(source.requests).toHaveLength(2)
    expect(attachments.saved).toHaveLength(2)
  })

  it('keeps camera and custom captures read-only while reporting pose, camera and size', async () => {
    backend.setHandler('POST /view', (body: Record<string, unknown>) => {
      if (body.mode === 'camera')
        return viewResponse(PNG, {
          mode: 'camera',
          width: 8,
          height: 4,
          camera: String(body.camera || 'SceneCam'),
          frame: 7,
          view_matrix: [3, 0, 0, 0, 0, 3, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1],
          proj_matrix: [4, 0, 0, 0, 0, 4, 0, 0, 0, 0, 4, 0, 0, 0, 0, 1],
          from: [0, -5, 2],
          look_at: [0, 0, 0],
          lens: 50,
          ortho: false,
          ortho_scale: null,
        })
      return viewResponse(PNG, {
        ...VIEW_META,
        from: [4, -4, 3],
        look_at: [0, 0, 1],
        lens: 35,
        ortho: true,
        ortho_scale: 5,
      })
    })
    const attachments = makeAttachments()
    const source = makeSource()
    const surface = createSurface({
      rollout: plan('web'),
      attachments: attachments.service,
      source: source.source,
    })
    const cameraMark = backend.requests.length
    const camera = await surface.run('blender_see', {
      viewpoint: 'camera',
      camera: 'CamA',
      max_size: 1024,
      force: true,
    })
    acceptSee(camera)
    expect(camera.image).toBeTruthy()
    expect(String(camera.text)).toContain('SEE camera')
    expect(String(camera.text)).toContain('未改 scene.camera')
    expect(viewRequestSince(cameraMark)).toEqual({
      mode: 'camera',
      camera: 'CamA',
      max_size: 1024,
      instanceId: 'inst-1',
      sessionId: 'sess-1',
    })
    assertNoSceneMutation(cameraMark)
    expect(evidenceOf(camera)).toMatchObject({
      attributed: true,
      viewpoint: 'camera',
      camera: 'CamA',
      frame: 7,
      size: { width: 8, height: 4 },
      content_sha256: PNG_SHA,
      pose: {
        from: [0, -5, 2],
        look_at: [0, 0, 0],
        lens: 50,
        ortho: false,
      },
    })
    expect(source.requests[0]).toMatchObject({
      viewpoint: 'camera',
      camera: 'CamA',
      frame: 7,
    })

    resetFrameCache()
    const customMark = backend.requests.length
    const custom = await surface.run('blender_see', {
      viewpoint: 'custom',
      from: '4,-4,3',
      look_at: '0,0,1',
      lens: 35,
      ortho: true,
      ortho_scale: 5,
      aspect: '16:9',
      max_size: 1024,
      force: true,
    })
    acceptSee(custom)
    expect(custom.image).toBeTruthy()
    expect(String(custom.text)).toContain('SEE custom')
    expect(viewRequestSince(customMark)).toEqual({
      mode: 'viewport',
      from: '4,-4,3',
      look_at: '0,0,1',
      lens: 35,
      ortho: true,
      ortho_scale: 5,
      width: 1024,
      height: 576,
      instanceId: 'inst-1',
      sessionId: 'sess-1',
    })
    assertNoSceneMutation(customMark)
    expect(evidenceOf(custom)).toMatchObject({
      attributed: true,
      viewpoint: 'custom',
      camera: null,
      frame: null,
      size: { width: 8, height: 4 },
      content_sha256: PNG_SHA,
      pose: {
        from: [4, -4, 3],
        look_at: [0, 0, 1],
        lens: 35,
        ortho: true,
        ortho_scale: 5,
      },
    })
  })

  it('keeps full and sequence captures on their legacy shapes without fabricating attribution', async () => {
    let shot = 0
    backend.setHandler('POST /view', () => {
      shot += 1
      return viewResponse(Buffer.concat([PNG, Buffer.from([shot])]), VIEW_META)
    })
    const attachments = makeAttachments()
    const source = makeSource()
    const surface = createSurface({
      rollout: plan('web'),
      attachments: attachments.service,
      source: source.source,
    })
    const full = await surface.run('blender_see', { full: true, force: true })
    acceptSee(full)
    expect(full.image).toBeTruthy()
    expect(String(full.text)).toContain('SEE full')
    expect(evidenceOf(full)).toEqual({ attributed: false, reason: 'unsupported_view' })
    expect(source.requests).toHaveLength(0)

    const sequence = await surface.run('blender_see', {
      mode: 'sequence',
      viewpoint: 'viewport',
      seconds: 0.5,
      fps: 8,
    })
    acceptSee(sequence)
    expect(Array.isArray(sequence.images)).toBe(true)
    expect(String(sequence.text)).toContain('SEE sequence')
    expect(String(sequence.text)).not.toContain(VIEW_EVIDENCE_MARKER)
    expect(source.requests).toHaveLength(0)
  })
})
