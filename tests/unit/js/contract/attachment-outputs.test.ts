import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { validateJsonSchemaValue, valueSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools'
import * as plugin from '../../../../src/index'
import { renderStructured } from '../../../../src/surfaces/core/render'
import {
  TOOL_OUTPUT_SCHEMAS,
  type ToolName,
} from '../../../../shared/protocol/tool-surface.generated.js'
import { createFakeContext, type CapturedTool } from '../../../helpers/fake-context'
import { TINY_PNG, startFakeBackend } from '../../../helpers/fake-backend.mjs'

let backend: Awaited<ReturnType<typeof startFakeBackend>>
let fake: ReturnType<typeof createFakeContext>
let tools: CapturedTool[]
const tmpDirs: string[] = []

function tool(name: string): CapturedTool {
  const t = tools.find((x) => x.name === name)
  if (!t) throw new Error('missing tool ' + name)
  return t
}

async function run(name: string, args: unknown): Promise<Record<string, any>> {
  return (await (tool(name).execute as any)(args, {})) as Record<string, any>
}

function accept(name: ToolName, value: Record<string, unknown>): void {
  const schema = valueSchemaSpecToJsonSchema(TOOL_OUTPUT_SCHEMAS[name])
  expect(validateJsonSchemaValue(schema, value), name).toEqual([])
}

function imageBlocks(value: Record<string, unknown>) {
  return renderStructured({}, value).filter((b: any) => b.type === 'image') as Array<{
    type: 'image'
    attachment: Record<string, unknown>
  }>
}

function expectRefShape(ref: Record<string, unknown>, label: string): void {
  expect(ref, label).toBeTruthy()
  expect(typeof ref.attachmentId, label).toBe('string')
  expect(ref.mediaType, label).toBe('image/png')
  expect(typeof ref.bytes, label).toBe('number')
  expect(typeof ref.width, label).toBe('number')
  expect(typeof ref.height, label).toBe('number')
  for (const key of Object.keys(ref))
    expect(
      ['attachmentId', 'mediaType', 'bytes', 'width', 'height', 'name'],
      label + ' closed ref',
    ).toContain(key)
}

beforeAll(async () => {
  backend = await startFakeBackend()
  fake = createFakeContext()
  let seq = 0
  const attachments = {
    imageLimits: { mediaTypes: ['image/png'] },
    async saveImage({ data, name }: { data: Uint8Array; name: string }) {
      seq++
      return {
        attachmentId: 'att-' + seq + '-' + name,
        mediaType: 'image/png',
        bytes: data.length,
        width: 1,
        height: 1,
        name,
      }
    },
  }
  fake.ctx.get = ((name: string) => (name === 'attachments' ? attachments : undefined)) as any
  plugin.apply(fake.ctx, { autoStart: false, tui: false, port: backend.port })
  tools = fake.tools
})

afterAll(async () => {
  fake.dispose()
  await backend.close()
  for (const dir of tmpDirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 10 })
})

describe('real attachment producers pass the DSH output validator', () => {
  it('see viewport, camera, custom and full each return a closed AttachmentRef', async () => {
    const viewport = await run('blender_see', { force: true })
    accept('blender_see', viewport)
    expectRefShape(viewport.image, 'viewport')
    expect(imageBlocks(viewport)).toEqual([{ type: 'image', attachment: viewport.image }])

    const camera = await run('blender_see', { viewpoint: 'camera', force: true })
    accept('blender_see', camera)
    expectRefShape(camera.image, 'camera')
    expect(imageBlocks(camera)[0]?.attachment).toEqual(camera.image)

    const custom = await run('blender_see', {
      viewpoint: 'custom',
      from: '4,-4,3',
      look_at: '0,0,1',
      force: true,
    })
    accept('blender_see', custom)
    expectRefShape(custom.image, 'custom')
    expect(imageBlocks(custom)[0]?.attachment).toEqual(custom.image)

    const full = await run('blender_see', { full: true, force: true })
    accept('blender_see', full)
    expectRefShape(full.image, 'full')
    expect(imageBlocks(full)[0]?.attachment).toEqual(full.image)
  })

  it('see sequence returns multiple distinct refs as images[]', async () => {
    let n = 0
    backend.setHandler('POST /view', (_body: any) => {
      n++
      const meta = { mode: 'viewport', width: 560, height: 315 }
      return {
        status: 200,
        headers: {
          'content-type': 'image/png',
          'x-dsh-view': encodeURIComponent(JSON.stringify(meta)),
        },
        body: Buffer.concat([TINY_PNG, Buffer.from([n])]),
      }
    })
    try {
      const out = await run('blender_see', {
        mode: 'sequence',
        viewpoint: 'viewport',
        seconds: 0.5,
        fps: 8,
      })
      accept('blender_see', out)
      expect(Array.isArray(out.images)).toBe(true)
      expect(out.images.length).toBeGreaterThan(1)
      for (const [i, ref] of out.images.entries()) expectRefShape(ref, 'sequence[' + i + ']')
      const blocks = imageBlocks(out)
      expect(blocks).toHaveLength(out.images.length)
      blocks.forEach((block, i) => expect(block.attachment).toEqual(out.images[i]))
      expect(out.image).toBeUndefined()
    } finally {
      backend.setHandler('POST /view')
    }
  })

  it('blender_py defaults to see=true and attaches the frame as a real ref', async () => {
    const out = await run('blender_py', { code: 'print(1)', max_size: 544, force: true })
    accept('blender_py', out)
    expect(out.text).toContain('PY ok')
    expectRefShape(out.image, 'py default see')
    expect(imageBlocks(out)[0]?.attachment).toEqual(out.image)
  })

  it('blender_op plan attach_images returns refs inside a receipt-bearing success', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-attach-producer-'))
    tmpDirs.push(dir)
    const pngPath = path.join(dir, 'probe.png')
    fs.writeFileSync(pngPath, TINY_PNG)
    backend.setHandler('POST /plan', () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(
        JSON.stringify({
          ok: true,
          ms: 5,
          result: { ok: true, verdict: 'pass', summary: 'fake plan', images: [pngPath] },
        }),
      ),
    }))
    try {
      const out = await run('blender_op', {
        action: 'plan',
        op: 'img_digest',
        args: { attach_images: true },
      })
      accept('blender_op', out)
      expect(out.envelope?.contract).toBe('receipt.v2')
      expect(Array.isArray(out.images)).toBe(true)
      expect(out.images).toHaveLength(1)
      expectRefShape(out.images[0], 'plan images[0]')
      const blocks = imageBlocks(out)
      expect(blocks).toHaveLength(1)
      expect(blocks[0]?.attachment).toEqual(out.images[0])
    } finally {
      backend.setHandler('POST /plan')
    }
  })
})
