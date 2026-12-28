import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { finishPlanResponse } from '../../../src/tools/op/plan-response.js'
import { toWslPath } from '../../../src/utils/image.js'
import type { HostContext } from '../../../src/host/context.js'

const hoisted = vi.hoisted(() => ({
  unlinkArgs: [] as string[],
  failPaths: new Set<string>(),
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    unlinkSync: (target: fs.PathLike, ...args: unknown[]) => {
      const key = String(target)
      hoisted.unlinkArgs.push(key)
      if (hoisted.failPaths.has(key)) {
        const err = new Error('EACCES: permission denied, unlink ' + key) as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      }
      return (actual.unlinkSync as (...a: unknown[]) => unknown)(target, ...args)
    },
  }
})

const tmpDirs: string[] = []
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  hoisted.unlinkArgs.length = 0
  hoisted.failPaths.clear()
})

function makePng(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-asset-plan-response-'))
  tmpDirs.push(dir)
  const file = path.join(dir, name)
  fs.writeFileSync(file, PNG)
  return file
}

interface CtxOptions {
  failSave?: boolean
  noAttachments?: boolean
}

function makeCtx(options: CtxOptions = {}) {
  const saved: Array<{ data: Uint8Array; mediaType: string; name: string }> = []
  const ctx = {
    get(name: string) {
      if (name !== 'attachments' || options.noAttachments) return undefined
      return {
        imageLimits: { mediaTypes: ['image/png'] },
        async saveImage(input: { data: Uint8Array; mediaType: string; name: string }) {
          saved.push(input)
          if (options.failSave) throw new Error('saveImage exploded')
          return {
            attachmentId: 'att-' + String(saved.length),
            mediaType: 'image/png',
            bytes: input.data.length,
            width: 1,
            height: 1,
            name: input.name,
          }
        },
      }
    },
  }
  return { ctx: ctx as unknown as HostContext, saved }
}

describe('finishPlanResponse asset_get attachments and temp cleanup', () => {
  it('attaches by default with max=1 and unlinks all temporary images on success', async () => {
    const first = makePng('one.png')
    const second = makePng('two.png')
    const { ctx, saved } = makeCtx()
    const out = await finishPlanResponse(
      ctx,
      'asset_get',
      { ok: true, verdict: 'pass', summary: 'asset', images: [first, second] },
      {},
    )
    expect(saved).toHaveLength(1)
    expect(Array.isArray(out.images)).toBe(true)
    expect((out.images as unknown[]).length).toBe(1)
    expect((out.envelope as Record<string, unknown>).contract).toBe('receipt.v2')
    expect(fs.existsSync(first)).toBe(false)
    expect(fs.existsSync(second)).toBe(false)
  })

  it('cleans returned temp paths even when reading one image fails', async () => {
    const missing = path.join(path.dirname(makePng('seed.png')), 'missing.png')
    const valid = makePng('valid.png')
    const { ctx, saved } = makeCtx()
    const out = await finishPlanResponse(
      ctx,
      'asset_get',
      { ok: true, verdict: 'pass', summary: 'asset', images: [missing, valid] },
      {},
    )
    expect(saved).toHaveLength(1)
    expect((out.images as unknown[]).length).toBe(1)
    expect(fs.existsSync(valid)).toBe(false)
    expect(fs.existsSync(missing)).toBe(false)
  })

  it('cleans temp paths even when saveImage fails and keeps the receipt successful', async () => {
    const image = makePng('save-fail.png')
    const { ctx, saved } = makeCtx({ failSave: true })
    const out = await finishPlanResponse(
      ctx,
      'asset_get',
      { ok: true, verdict: 'pass', summary: 'asset', images: [image] },
      {},
    )
    expect(saved).toHaveLength(1)
    expect(out.text).toContain('asset_get')
    expect(out.images).toBeUndefined()
    expect(fs.existsSync(image)).toBe(false)
  })

  it('cleans temp paths with explicit attach_images=false without attaching', async () => {
    const image = makePng('explicit-off.png')
    const { ctx, saved } = makeCtx()
    const out = await finishPlanResponse(
      ctx,
      'asset_get',
      { ok: true, verdict: 'pass', summary: 'asset', images: [image] },
      { attach_images: false },
    )
    expect(saved).toHaveLength(0)
    expect(out.images).toBeUndefined()
    expect(fs.existsSync(image)).toBe(false)
  })

  it('handles no images without errors', async () => {
    const { ctx, saved } = makeCtx()
    const out = await finishPlanResponse(
      ctx,
      'asset_get',
      { ok: true, verdict: 'pass', summary: 'asset' },
      {},
    )
    expect(saved).toHaveLength(0)
    expect(out.images).toBeUndefined()
    expect(out.text).toContain('asset_get')
  })

  it('records unlink failure as diagnostic only while keeping success and attachments', async () => {
    const failing = makePng('cannot-delete.png')
    const other = makePng('can-delete.png')
    hoisted.failPaths.add(String(failing))
    const { ctx, saved } = makeCtx()
    const out = await finishPlanResponse(
      ctx,
      'asset_get',
      { ok: true, verdict: 'pass', summary: 'asset', images: [failing, other] },
      {},
    )
    expect(saved).toHaveLength(1)
    expect(Array.isArray(out.images)).toBe(true)
    expect((out.images as unknown[]).length).toBe(1)
    expect(out.text).toContain('asset_get')
    expect(out.text).toContain('清理失败')
    expect(fs.existsSync(failing)).toBe(true)
    expect(fs.existsSync(other)).toBe(false)
  })

  it('maps Windows-shaped temp paths through toWslPath for best-effort unlink', async () => {
    const windowsPath = 'C:\\Temp\\dsh-asset-windows-shape.png'
    hoisted.unlinkArgs.length = 0
    const { ctx, saved } = makeCtx()
    const out = await finishPlanResponse(
      ctx,
      'asset_get',
      { ok: true, verdict: 'pass', summary: 'asset', images: [windowsPath] },
      { attach_images: false },
    )
    expect(saved).toHaveLength(0)
    expect(out.text).toContain('asset_get')
    expect(hoisted.unlinkArgs).toContain(toWslPath(windowsPath))
  })

  it('keeps other ops default max=2 attachment behavior and does not clean their files', async () => {
    const one = makePng('digest-1.png')
    const two = makePng('digest-2.png')
    const three = makePng('digest-3.png')
    const { ctx, saved } = makeCtx()
    const out = await finishPlanResponse(
      ctx,
      'img_digest',
      { ok: true, verdict: 'pass', summary: 'digest', images: [one, two, three] },
      {},
    )
    expect(saved).toHaveLength(2)
    expect((out.images as unknown[]).length).toBe(2)
    expect(fs.existsSync(one)).toBe(true)
    expect(fs.existsSync(two)).toBe(true)
    expect(fs.existsSync(three)).toBe(true)
  })
})
