/** @-mention source: ref splitting, scene candidates and the codec. */
import { asArray, asRecord, text } from '../../../contracts/dynamic.js'
import type { Obj } from '../context.js'
import type { TransportApi } from './transport.js'

const REF_KINDS: Record<string, true> = { object: true, material: true, collection: true }

export interface MentionsApi {
  splitRef(ref: unknown): { kind: string; name: string }
  sceneItemCandidates(req: unknown): Promise<Obj[]>
  onPickItem(pick: unknown): {
    insert: {
      source: string
      ref: string
      label: string
      appearance: string
      clipboardText: string
    }
  }
  blenderCodec: { clipboardText(ref: unknown): string; serialize(ref: unknown): Promise<string> }
}

function splitRef(ref: unknown): { kind: string; name: string } {
  const value = text(ref)
  const index = value.indexOf(':')
  if (index > 0) {
    const kind = value.slice(0, index)
    if (REF_KINDS[kind] === true) return { kind, name: value.slice(index + 1) }
  }
  return { kind: 'object', name: value }
}

async function sceneItemCandidates(req: unknown, transport: TransportApi): Promise<Obj[]> {
  try {
    const query = typeof asRecord(req).query === 'string' ? String(asRecord(req).query) : ''
    const result = await transport.fetchJSON(
      transport.backend() + '/host/scene-items?q=' + encodeURIComponent(query),
    )
    if (!result.ok) return []
    const body = asRecord(result.body)
    if (body.ok !== true) return []
    const out: Obj[] = []
    const groups: Array<[string, string, string, string]> = [
      ['objects', '对象', 'object', 'file'],
      ['materials', '材质', 'material', 'file'],
      ['collections', '集合', 'collection', 'folder'],
    ]
    for (const [field, section, prefix, icon] of groups) {
      for (const item of asArray(body[field])) {
        const row = asRecord(item)
        if (!row.name) continue
        const name = String(row.name)
        out.push({
          name,
          label: name,
          description: field === 'objects' ? text(row.type) || 'OBJECT' : section,
          icon,
          section,
          value: prefix + ':' + name,
        })
      }
    }
    return out
  } catch {
    return []
  }
}

function onPickItem(pick: unknown): {
  insert: {
    source: string
    ref: string
    label: string
    appearance: string
    clipboardText: string
  }
} {
  const candidate = asRecord(asRecord(pick).candidate)
  const ref =
    typeof candidate.value === 'string' && candidate.value ? candidate.value : text(candidate.name)
  const parts = splitRef(ref)
  return {
    insert: {
      source: 'blender',
      ref,
      label: parts.name,
      appearance: 'file',
      clipboardText: '@' + parts.name,
    },
  }
}

const blenderCodec = {
  clipboardText(ref: unknown): string {
    return '@' + splitRef(ref).name
  },
  serialize(ref: unknown): Promise<string> {
    const parts = splitRef(ref)
    return Promise.resolve(
      '<blender-' + parts.kind + '>' + parts.name + '</blender-' + parts.kind + '>',
    )
  },
}

export function createMentions(transport: TransportApi): MentionsApi {
  return {
    splitRef,
    sceneItemCandidates: (req) => sceneItemCandidates(req, transport),
    onPickItem,
    blenderCodec,
  }
}
