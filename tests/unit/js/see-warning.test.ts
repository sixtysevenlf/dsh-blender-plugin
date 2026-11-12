import { describe, expect, it } from 'vitest'
import { appendCaptureWarning, formatViewText } from '../../../src/tools/see/presenter.js'

// issue #98: when the GPU readback is broken the backend renders through
// render.opengl and says so. The host used to keep only the structured
// frame_looks_empty note, so that sentence never reached the caller — the model
// saw a normal-looking receipt for a picture taken by a different path.

const view = (meta: Record<string, unknown>) => ({
  png: new Uint8Array(1024),
  ms: 12,
  hash: 'abc123',
  meta,
})

describe('see receipt carries the capture notes', () => {
  it('shows the readback fallback in the view text', () => {
    const t = formatViewText(
      'viewport',
      { width: 640, height: 360 },
      view({
        fallback_from: 'GPU 读回与清屏色不符：期望 [25, 153, 51, 255]，得到 [64, 64, 64, 255]',
        warning: 'GPU 离屏读回不可用 → 已改用同会话 render.opengl 出图；它不复现 overlays',
      }) as never,
      {},
    )
    expect(t).toContain('fallback=')
    expect(t).toContain('读回')
  })

  it('appends a plain-sentence warning instead of dropping it', () => {
    const t = appendCaptureWarning(
      'SEE viewport · 640x360',
      'GPU 离屏读回不可用 → 已改用同会话 render.opengl 出图；它不复现 overlays',
    )
    expect(t).toContain('render.opengl')
    expect(t).toContain('overlays')
  })

  it('still renders the structured empty-frame note', () => {
    const t = appendCaptureWarning('SEE camera · 640x360', {
      code: 'frame_looks_empty',
      why: '画面里几乎只剩底色',
      hint: '把相机往后挪一点',
    })
    expect(t).toContain('frame_looks_empty')
    expect(t).toContain('把相机往后挪一点')
  })

  it('leaves the text alone when there is nothing to say', () => {
    const base = 'SEE camera · 640x360'
    expect(appendCaptureWarning(base, null)).toBe(base)
    expect(appendCaptureWarning(base, '')).toBe(base)
    expect(appendCaptureWarning(base, { code: 'other' })).toBe(base)
  })
})
