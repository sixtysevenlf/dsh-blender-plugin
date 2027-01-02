import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  VIEW_EVIDENCE_MARKER,
  VIEW_EVIDENCE_SERVICE,
  createViewEvidenceHook,
  formatViewEvidenceLine,
  resolveTrustedViewEvidence,
  viewContentSha256,
  type ViewEvidenceBinding,
  type ViewEvidenceCaptureFacts,
  type ViewEvidenceCaptureRequest,
  type ViewEvidenceOutcome,
  type ViewEvidenceResourceRef,
  type ViewEvidenceSource,
} from '../../../../src/tools/see/presenter.js'
import { encodePng } from '../../../helpers/png-writer.js'

const TARGET: ViewEvidenceResourceRef = {
  id: '11111111-2222-4333-8444-555555555555',
  kind: 'object',
  revision: 3,
  generation: 0,
}
const RACED_TARGET: ViewEvidenceResourceRef = { ...TARGET, revision: 4 }
const CAPTURE_ID = '22222222-3333-4444-8555-666666666666'
const REQUEST: ViewEvidenceCaptureRequest = {
  capture_id: CAPTURE_ID,
  session_id: 'sess-1',
  instance_id: 'inst-1',
  content_sha256: 'a'.repeat(64),
  viewpoint: 'custom',
  width: 8,
  height: 4,
  camera: null,
  frame: null,
  pose: {
    view_matrix: [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ],
    proj_matrix: null,
    from: [4, -4, 3],
    look_at: [0, 0, 1],
    lens: 35,
    ortho: false,
    ortho_scale: null,
  },
}
const ATTACHMENT = {
  attachmentId: 'att-1',
  mediaType: 'image/png',
  bytes: 100,
  width: 8,
  height: 4,
  name: 'see.png',
}

function png(): Uint8Array {
  return encodePng({
    width: 8,
    height: 4,
    bitDepth: 8,
    colorType: 2,
    sample: (x, y, channel) => (x * 17 + y * 31 + channel * 7) % 256,
  })
}

function sha(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function makeBinding(overrides: Partial<ViewEvidenceBinding> = {}): ViewEvidenceBinding {
  return {
    capture_id: REQUEST.capture_id,
    session_id: REQUEST.session_id,
    instance_id: REQUEST.instance_id,
    content_sha256: REQUEST.content_sha256,
    target: { ...TARGET },
    ...overrides,
  }
}

function ctxFor(source: unknown): unknown {
  return {
    get(name: string) {
      return name === VIEW_EVIDENCE_SERVICE ? source : undefined
    },
  }
}

function makeSource(overrides: Partial<ViewEvidenceSource> = {}) {
  const bindImpl =
    overrides.bindViewCapture ?? (async (_request: ViewEvidenceCaptureRequest) => makeBinding())
  const currentImpl = overrides.currentResource ?? (async (_id: string) => ({ ...TARGET }))
  const bind = vi.fn((request: ViewEvidenceCaptureRequest) => bindImpl(request))
  const current = vi.fn((id: string) => currentImpl(id))
  const source: ViewEvidenceSource = {
    bindViewCapture: bind,
    currentResource: current,
  }
  return { source, bind, current }
}

function parseLine(line: unknown): Record<string, unknown> {
  expect(typeof line).toBe('string')
  const text = String(line)
  expect(text.startsWith(VIEW_EVIDENCE_MARKER)).toBe(true)
  return JSON.parse(text.slice(VIEW_EVIDENCE_MARKER.length)) as Record<string, unknown>
}

function baseFacts(overrides: Partial<ViewEvidenceCaptureFacts> = {}): ViewEvidenceCaptureFacts {
  return {
    viewpoint: 'custom',
    full: false,
    png: png(),
    meta: {
      width: 8,
      height: 4,
      view_matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      from: [4, -4, 3],
      look_at: [0, 0, 1],
      lens: 35,
      ortho: false,
      ortho_scale: null,
    },
    dedupe: { dup: false, repeats: 0 },
    attachment: ATTACHMENT,
    sessionId: 'sess-1',
    instanceId: 'inst-1',
    ...overrides,
  }
}

describe('blender_see view evidence trust boundary', () => {
  it('hashes the exact PNG bytes supplied to the attachment service', () => {
    const bytes = png()
    expect(viewContentSha256(bytes)).toBe(sha(bytes))
    expect(viewContentSha256(new Uint8Array([1, 2, 3]))).not.toBe(sha(bytes))
  })

  it('accepts only a source binding that matches the actual capture and current trusted revision', async () => {
    const { source, bind, current } = makeSource()
    const outcome = await resolveTrustedViewEvidence(
      ctxFor(source),
      REQUEST,
      ATTACHMENT.attachmentId,
    )
    expect(outcome).toEqual({
      attributed: true,
      target: TARGET,
      viewpoint: REQUEST.viewpoint,
      camera: null,
      frame: null,
      pose: REQUEST.pose,
      size: { width: 8, height: 4 },
      content_sha256: REQUEST.content_sha256,
      attachment_id: ATTACHMENT.attachmentId,
    })
    expect(bind).toHaveBeenCalledTimes(1)
    expect(bind.mock.calls[0][0]).toEqual(REQUEST)
    expect(current).toHaveBeenCalledTimes(1)
    expect(current).toHaveBeenCalledWith(TARGET.id)
  })

  it('returns explicit no-attribution outcomes when no trusted source or attachment exists', async () => {
    expect(await resolveTrustedViewEvidence(undefined, REQUEST, 'att-1')).toEqual({
      attributed: false,
      reason: 'no_source',
    })
    expect(
      await resolveTrustedViewEvidence(
        {
          get() {
            throw new Error('boom')
          },
        },
        REQUEST,
        'att-1',
      ),
    ).toEqual({ attributed: false, reason: 'no_source' })
    expect(
      await resolveTrustedViewEvidence(ctxFor({ bindViewCapture: 1 }), REQUEST, 'att-1'),
    ).toEqual({ attributed: false, reason: 'no_source' })

    const { source, bind } = makeSource()
    expect(await resolveTrustedViewEvidence(ctxFor(source), REQUEST, '')).toEqual({
      attributed: false,
      reason: 'no_attachment',
    })
    expect(bind).not.toHaveBeenCalled()
  })

  it('declines unmanaged targets without fabricating a resource reference', async () => {
    const current = vi.fn(async () => ({ ...TARGET }))
    const source: ViewEvidenceSource = {
      bindViewCapture: async () => null,
      currentResource: current,
    }
    expect(await resolveTrustedViewEvidence(ctxFor(source), REQUEST, 'att-1')).toEqual({
      attributed: false,
      reason: 'not_attributed',
    })
    expect(current).not.toHaveBeenCalled()
  })

  it('rejects forged, malformed or mismatched source bindings before checking revisions', async () => {
    const cases: Array<[string, unknown]> = [
      ['wrong capture id', makeBinding({ capture_id: '33333333-4444-4555-8666-777777777777' })],
      ['wrong session', makeBinding({ session_id: 'sess-2' })],
      ['wrong instance', makeBinding({ instance_id: 'inst-2' })],
      ['wrong hash', makeBinding({ content_sha256: 'b'.repeat(64) })],
      ['bad target id', makeBinding({ target: { ...TARGET, id: 'bad' } })],
      ['bad target kind', makeBinding({ target: { ...TARGET, kind: 'scene' as never } })],
      ['zero revision', makeBinding({ target: { ...TARGET, revision: 0 } })],
      ['fractional revision', makeBinding({ target: { ...TARGET, revision: 1.5 } })],
      ['negative generation', makeBinding({ target: { ...TARGET, generation: -1 } })],
      ['target extra key', { ...makeBinding(), target: { ...TARGET, extra: 1 } }],
      ['binding extra key', { ...makeBinding(), source: 'self' }],
      ['string binding', 'trusted'],
      ['array binding', []],
    ]
    for (const [name, bad] of cases) {
      const current = vi.fn(async () => ({ ...TARGET }))
      const source: ViewEvidenceSource = {
        bindViewCapture: async () => bad as ViewEvidenceBinding,
        currentResource: current,
      }
      expect(await resolveTrustedViewEvidence(ctxFor(source), REQUEST, 'att-1'), name).toEqual({
        attributed: false,
        reason: 'source_rejected',
      })
      expect(current, name).not.toHaveBeenCalled()
    }
  })

  it('rejects revision races, missing current resources and source failures', async () => {
    const raced = makeSource({ currentResource: async () => ({ ...RACED_TARGET }) })
    expect(await resolveTrustedViewEvidence(ctxFor(raced.source), REQUEST, 'att-1')).toEqual({
      attributed: false,
      reason: 'revision_changed',
    })
    const missing = makeSource({ currentResource: async () => null })
    expect(await resolveTrustedViewEvidence(ctxFor(missing.source), REQUEST, 'att-1')).toEqual({
      attributed: false,
      reason: 'revision_changed',
    })
    const wrongKind = makeSource({ currentResource: async () => ({ ...TARGET, kind: 'mesh' }) })
    expect(await resolveTrustedViewEvidence(ctxFor(wrongKind.source), REQUEST, 'att-1')).toEqual({
      attributed: false,
      reason: 'revision_changed',
    })
    const bindThrows = makeSource({
      bindViewCapture: async () => {
        throw new Error('down')
      },
    })
    expect(await resolveTrustedViewEvidence(ctxFor(bindThrows.source), REQUEST, 'att-1')).toEqual({
      attributed: false,
      reason: 'source_error',
    })
    const currentThrows = makeSource({
      currentResource: async () => {
        throw new Error('down')
      },
    })
    expect(
      await resolveTrustedViewEvidence(ctxFor(currentThrows.source), REQUEST, 'att-1'),
    ).toEqual({ attributed: false, reason: 'source_error' })
  })

  it('hook returns explicit non-attribution for full, deduplicated, unattached and scope-less captures', async () => {
    const { source, bind } = makeSource()
    const hook = createViewEvidenceHook(ctxFor(source))
    expect(parseLine(await hook(baseFacts({ full: true })))).toEqual({
      attributed: false,
      reason: 'unsupported_view',
    })
    expect(parseLine(await hook(baseFacts({ dedupe: { dup: true, repeats: 1 } })))).toEqual({
      attributed: false,
      reason: 'deduplicated',
    })
    expect(parseLine(await hook(baseFacts({ attachment: null })))).toEqual({
      attributed: false,
      reason: 'no_attachment',
    })
    expect(parseLine(await hook(baseFacts({ sessionId: '' })))).toEqual({
      attributed: false,
      reason: 'missing_scope',
    })
    expect(parseLine(await hook(baseFacts({ instanceId: '' })))).toEqual({
      attributed: false,
      reason: 'missing_scope',
    })
    expect(bind).not.toHaveBeenCalled()
  })

  it('hook binds actual PNG hash/size and camera metadata only through the trusted source', async () => {
    const bytes = png()
    const facts = baseFacts({
      viewpoint: 'camera',
      png: bytes,
      meta: {
        width: 999,
        height: 999,
        view_matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        proj_matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1],
        from: [4, -4, 3],
        look_at: [0, 0, 1],
        lens: 35,
        ortho: false,
        ortho_scale: null,
        camera: 'CamA',
        frame: 7,
      },
    })
    const { source, bind } = makeSource({
      bindViewCapture: async (request) =>
        makeBinding({
          capture_id: request.capture_id,
          session_id: request.session_id,
          instance_id: request.instance_id,
          content_sha256: request.content_sha256,
        }),
    })
    const evidence = parseLine(await createViewEvidenceHook(ctxFor(source))(facts))
    expect(evidence).toMatchObject({
      attributed: true,
      target: TARGET,
      viewpoint: 'camera',
      camera: 'CamA',
      frame: 7,
      size: { width: 8, height: 4 },
      content_sha256: sha(bytes),
      attachment_id: ATTACHMENT.attachmentId,
      pose: {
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
      },
    })
    expect(bind).toHaveBeenCalledTimes(1)
    expect(bind.mock.calls[0][0]).toMatchObject({
      capture_id: expect.any(String),
      session_id: 'sess-1',
      instance_id: 'inst-1',
      content_sha256: sha(bytes),
      viewpoint: 'camera',
      width: 8,
      height: 4,
      camera: 'CamA',
      frame: 7,
    })
  })

  it('checks the native capture token, scope, PNG, pose and delivered attachment independently', async () => {
    const bytes = png()
    const binding = makeBinding({ content_sha256: sha(bytes) })
    const attachment = { ...ATTACHMENT, bytes: bytes.length }
    const facts = {
      ...baseFacts(),
      captureId: CAPTURE_ID,
      attachment,
      meta: {
        ...baseFacts().meta,
        mode: 'viewport',
        viewpoint: 'custom',
        frame: 9,
        proj_matrix: REQUEST.pose.view_matrix,
        view_evidence: binding,
      },
    }
    const hook = createViewEvidenceHook(undefined)
    expect(parseLine(await hook(facts))).toMatchObject({
      attributed: true,
      target: TARGET,
      frame: 9,
      content_sha256: sha(bytes),
      attachment_id: attachment.attachmentId,
    })
    for (const patch of [
      { captureId: undefined },
      { captureId: TARGET.id },
      { sessionId: 'other' },
      { instanceId: 'other' },
      { png: Uint8Array.from([...bytes, 42]) },
      { attachment: { ...attachment, width: 7 } },
      { attachment: { ...attachment, bytes: 1 } },
      { attachment: { ...attachment, mediaType: 'image/jpeg' } },
      { meta: { ...facts.meta, view_matrix: [0] } },
      { meta: { ...facts.meta, mode: 'render' } },
      { meta: { ...facts.meta, viewpoint: 'camera' } },
      { meta: { ...facts.meta, width: 7 } },
      { meta: { ...facts.meta, view_evidence: { ...binding, target: RACED_TARGET, pass: true } } },
    ]) {
      const result = parseLine(await hook({ ...facts, ...patch }))
      expect(result.attributed).toBe(false)
      expect(result).not.toHaveProperty('target')
    }
  })

  it('formats a lossless evidence line that never claims a quality pass', () => {
    const unattributed = parseLine(
      formatViewEvidenceLine({ attributed: false, reason: 'no_source' }),
    )
    expect(unattributed).toEqual({ attributed: false, reason: 'no_source' })
    expect(unattributed).not.toHaveProperty('target')
    const attributed: ViewEvidenceOutcome = {
      attributed: true,
      target: TARGET,
      viewpoint: 'viewport',
      camera: null,
      frame: null,
      pose: REQUEST.pose,
      size: { width: 8, height: 4 },
      content_sha256: 'a'.repeat(64),
      attachment_id: 'att-1',
    }
    const parsed = parseLine(formatViewEvidenceLine(attributed))
    expect(parsed).toEqual(attributed)
    expect(parsed).not.toHaveProperty('verdict')
    expect(parsed).not.toHaveProperty('pass')
  })
})
