import fs from 'node:fs'
import path from 'node:path'
import { toAttachment, type AttachmentRef } from '../../../../src/utils/image.js'

const ROOT = path.resolve(__dirname, '../../../..')
export function sourceTools(): {
  tools: Array<{ name: string; actions: string[]; opSubactions?: Record<string, string[]> }>
} {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts/source/tools.json'), 'utf8')) as {
    tools: Array<{ name: string; actions: string[]; opSubactions?: Record<string, string[]> }>
  }
}
export async function actualAttachmentRef(): Promise<AttachmentRef> {
  const saved = {
    attachmentId: 'att_probe_001',
    mediaType: 'image/png',
    bytes: 68,
    width: 1,
    height: 1,
    name: 'probe.png',
  }
  const host = {
    get: (name: string) =>
      name === 'attachments'
        ? {
            imageLimits: { mediaTypes: ['image/png'] },
            saveImage: async (_input: unknown) => saved,
          }
        : undefined,
  }
  const r = await toAttachment(host, new Uint8Array([137, 80, 78, 71]), 'probe.png')
  if (!r.ref) throw new Error('real toAttachment projection failed: ' + String(r.why))
  return r.ref
}
