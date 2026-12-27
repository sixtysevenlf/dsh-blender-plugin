import { ASSET_ID_TYPE_COLLECTIONS } from './core/plan/asset/id-types.js'

/**
 * selectionstore.ts —— 「Blender 原生选中 → DSH」事件存储（v2.3）。
 *
 * 为什么需要它：v2.3 起"选中"从 DSH 面板点截图迁到 **Blender N 面板**：
 * 用户在 Blender 原生选区里选好物体 → 点「发送选中到 DSH」→ addon `POST /host/selection`
 * → Web/TUI 的客户端半边轮询 `/host/selection/latest` → 把对象名插入**当前会话草稿**
 * （不自动发送）→ `POST /host/selection/consume` 标记已消费。
 *
 * 唯一真源：`docs/宿主集成-接口契约-v2.3增补.md`。
 *
 * 纪律：
 *   · 纯内存、零 I/O、零 Blender 往返（addon 自己 POST 过来；轮询方绝不碰 Blender）。
 *   · payload 在入口**消毒**（长度 / 条数上限），不让任意字符串把面板或回执撑爆。
 *   · `consume` 只增不减；同一份选中最多被插入一次（多标签页竞争的最坏结果是重复插入，服务端不撒谎）。
 */

/** 名字条数上限（选择全部 4000 对象时也不让 payload 失控）。 */
export const MAX_SELECTION_NAMES = 200
/** 对象明细条数上限（名字之外的那份）。 */
export const MAX_SELECTION_OBJECTS = 50
/** 「选中涉及哪些集合」摘要条数上限。 */
export const MAX_SELECTION_COLLECTIONS = 50
/** 单个字符串上限。 */
export const MAX_STRING_CHARS = 200
/** 子元素（编辑模式）索引/骨骼条数上限。 */
export const MAX_SUB_INDICES = 2000
export const MAX_SUB_BONES = 500
export const MAX_SUB_POINTS = 2000
/** 子元素类型白名单（其他类型只保留 note，不猜测语义）。 */
const SUB_TYPES = new Set(['MESH', 'ARMATURE', 'CURVE', 'LATTICE', 'OTHER'])
/** asset 选择（D9）：1..20 个严格 AssetRef；标签/路径长度上限。 */
export const MAX_ASSET_SELECTION_REFS = 20
export const MAX_ASSET_TAGS = 20
export const MAX_ASSET_TAG_CHARS = 100
export const MAX_ASSET_LIBRARY_CHARS = 500
export type AssetSelectionSource = 'dsh' | 'user' | 'essentials' | 'current_file'
export type SelectionAsset = {
  source: AssetSelectionSource
  library: string | null
  id_type: string
  name: string
  tags?: string[]
}
const ASSET_SOURCES = new Set<string>(['dsh', 'user', 'essentials', 'current_file'])
const ASSET_REF_KEYS = new Set(['source', 'library', 'id_type', 'name', 'tags'])
const ASSET_SELECTION_KEYS = new Set([
  'kind',
  'count',
  'names',
  'assets',
  'objects',
  'collections',
  'active',
  'mode',
  'collection',
  'truncated',
  'sub',
])
function isAbsoluteLibrary(library: string): boolean {
  return (
    /^[A-Za-z]:[\\/]/.test(library) ||
    library.startsWith('/') ||
    /^\\\\[^\\]+\\[^\\]+/.test(library)
  )
}
type AssetSelectionResult =
  | { ok: true; assets: SelectionAsset[] }
  | { ok: false; detail: string }
/** 未消费的选中超过这个年龄只做提示，不阻止消费。 */
export const STALE_MS = 10 * 60 * 1000

export type SelectionObject = { name: string; type: string; dimensions_mm?: Array<number | null> }
export type SelectionCollection = { name: string; count: number }
export type SelectionSub = {
  type: string
  object: string
  mode: string | null
  counts: Record<string, number>
  truncated: boolean
  note?: string
  select_mode?: { vertex: boolean; edge: boolean; face: boolean }
  indices?: Record<string, number[]>
  bones?: string[]
  points?: Array<[number, number]>
}
export type SanitizedSelection = {
  kind: 'objects' | 'collection' | 'asset'
  collection: string | null
  count: number
  names: string[]
  truncated: boolean
  active: string | null
  mode: string | null
  objects: SelectionObject[]
  collections: SelectionCollection[]
  sub: SelectionSub | null
  assets?: SelectionAsset[]
}
export type SanitizedActivity = {
  state: string | null
  human_active: boolean
  agent_active: boolean
}
export type SanitizedPayload = {
  v: 1
  source: string
  sent_at: number | null
  selection: SanitizedSelection
  scene: { name: string | null; file: string | null }
  activity: SanitizedActivity | null
}
export type LastConsume = {
  seq: number
  ok: boolean | null
  how: string | null
  reason: string | null
  at: number
}
type Latest = { seq: number; received_at: number; payload: SanitizedPayload }
export type PutResult =
  { ok: true; seq: number; received_at: number } | { ok: false; error: string }
export type ConsumeResult = { ok: boolean; consumed_seq: number; error?: string }
export type SelectionSnapshot = {
  ok: true
  seq: number
  consumed_seq: number
  unconsumed: boolean
  received_at: number | null
  stale_ms: number | null
  selection: SanitizedSelection | null
  activity: SanitizedActivity | null
  scene: SanitizedPayload['scene'] | null
  last_consume: LastConsume | null
}
export type SelectionStore = {
  put: (payload: unknown) => PutResult
  snapshot: () => SelectionSnapshot
  consume: (value: unknown, meta?: unknown) => ConsumeResult
  currentSeq: () => number
  consumedSeq: () => number
}

/** 对象边界解析：非 plain object 一律当空对象（与旧 JS 的 `src.x` 读取等价）。 */
function asRec(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function cleanString(value: unknown, max = MAX_STRING_CHARS): string | null {
  if (value === null || value === undefined) return null
  const text = String(value)
  return text.length > max ? text.slice(0, max) : text
}

function cleanNames(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const item of list) {
    const name = cleanString(item)
    if (name === null || name.length === 0) continue
    out.push(name)
    if (out.length >= MAX_SELECTION_NAMES) break
  }
  return out
}

function cleanIntList(list: unknown, max: number): number[] {
  if (!Array.isArray(list)) return []
  const out: number[] = []
  for (const item of list) {
    const n = Number(item)
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) continue
    out.push(Math.trunc(n))
    if (out.length >= max) break
  }
  return out
}

function cleanCounts(value: unknown): Record<string, number> {
  const src = asRec(value)
  const out: Record<string, number> = {}
  for (const key of ['vertices', 'edges', 'faces', 'bones', 'points']) {
    const n = Number(src[key])
    if (Number.isFinite(n) && n >= 0) out[key] = Math.trunc(n)
  }
  return out
}

/**
 * 消毒 v2.4 的子元素选择（编辑模式点线面 / 骨骼 / 曲线点 / 晶格点）。
 * 保留数组但夹上限；类型不在白名单时只留 note。
 * @param sub addon 的 selection.sub
 * @returns 规范化后的子选择；结构不合法时 null
 */
export function sanitizeSubSelection(sub: unknown): SelectionSub | null {
  if (!sub || typeof sub !== 'object' || Array.isArray(sub)) return null
  const src = sub as Record<string, unknown>
  const type = typeof src.type === 'string' && SUB_TYPES.has(src.type) ? src.type : 'OTHER'
  const object = cleanString(src.object)
  if (!object) return null
  const out: SelectionSub = {
    type: type,
    object: object,
    mode: cleanString(src.mode, 40) || null,
    counts: cleanCounts(src.counts),
    truncated: src.truncated === true,
  }
  const note = cleanString(src.note, 200)
  if (note) out.note = note

  const selectMode = asRec(src.select_mode)
  if (src.select_mode && typeof src.select_mode === 'object' && !Array.isArray(src.select_mode)) {
    out.select_mode = {
      vertex: selectMode.vertex === true,
      edge: selectMode.edge === true,
      face: selectMode.face === true,
    }
  }
  const indices = asRec(src.indices)
  if (src.indices && typeof src.indices === 'object' && !Array.isArray(src.indices)) {
    const idx: Record<string, number[]> = {}
    for (const key of ['vertices', 'edges', 'faces']) {
      const raw = indices[key]
      if (!Array.isArray(raw)) continue
      idx[key] = cleanIntList(raw, MAX_SUB_INDICES)
      if (raw.length > idx[key].length) out.truncated = true
    }
    out.indices = idx
  }
  if (Array.isArray(src.bones)) {
    const bones: string[] = []
    for (const item of src.bones) {
      const name = cleanString(item)
      if (!name) continue
      bones.push(name)
      if (bones.length >= MAX_SUB_BONES) {
        out.truncated = true
        break
      }
    }
    out.bones = bones
    if (src.bones.length > bones.length) out.truncated = true
  }
  if (Array.isArray(src.points)) {
    const points: Array<[number, number]> = []
    for (const item of src.points) {
      if (!Array.isArray(item) || item.length < 2) continue
      const a = Number(item[0])
      const b = Number(item[1])
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue
      points.push([Math.trunc(a), Math.trunc(b)])
      if (points.length >= MAX_SUB_POINTS) {
        out.truncated = true
        break
      }
    }
    out.points = points
    if (src.points.length > points.length) out.truncated = true
  }
  return out
}

/** 严格清洗 kind=asset 的 selection.assets：失败整条拒绝，不截断/猜测。 */
function sanitizeAssetSelection(sel: Record<string, unknown>): AssetSelectionResult {
  for (const key of Object.keys(sel)) {
    if (!ASSET_SELECTION_KEYS.has(key)) {
      return { ok: false, detail: 'unknown selection field: ' + key }
    }
  }
  const raw = sel.assets
  if (!Array.isArray(raw)) return { ok: false, detail: 'assets must be an array' }
  if (raw.length < 1) return { ok: false, detail: 'assets must not be empty' }
  if (raw.length > MAX_ASSET_SELECTION_REFS) {
    return { ok: false, detail: 'too many assets (max 20)' }
  }
  const assets: SelectionAsset[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, detail: 'asset entry must be a plain object' }
    }
    const proto = Object.getPrototypeOf(item)
    if (proto !== Object.prototype && proto !== null) {
      return { ok: false, detail: 'asset entry must be a plain object' }
    }
    const rec = item as Record<string, unknown>
    for (const key of Object.keys(rec)) {
      if (!ASSET_REF_KEYS.has(key)) return { ok: false, detail: 'unknown asset field: ' + key }
    }
    const source = rec.source
    if (typeof source !== 'string' || !ASSET_SOURCES.has(source)) {
      return { ok: false, detail: 'invalid asset source' }
    }
    const idType = rec.id_type
    if (
      typeof idType !== 'string' ||
      !Object.prototype.hasOwnProperty.call(ASSET_ID_TYPE_COLLECTIONS, idType)
    ) {
      return { ok: false, detail: 'invalid asset id_type' }
    }
    const name = rec.name
    if (typeof name !== 'string' || name.length < 1 || name.length > MAX_STRING_CHARS) {
      return { ok: false, detail: 'invalid asset name' }
    }
    const library = rec.library
    if (library !== null && typeof library !== 'string') {
      return { ok: false, detail: 'invalid asset library' }
    }
    if (typeof library === 'string' && library.length > MAX_ASSET_LIBRARY_CHARS) {
      return { ok: false, detail: 'asset library too long' }
    }
    if (source === 'dsh' || source === 'user') {
      if (typeof library !== 'string' || library.length < 1 || !isAbsoluteLibrary(library)) {
        return { ok: false, detail: 'source ' + source + ' requires an absolute library path' }
      }
    }
    const cleaned: SelectionAsset = {
      source: source as AssetSelectionSource,
      library: library as string | null,
      id_type: idType,
      name: name,
    }
    if (rec.tags !== undefined) {
      if (!Array.isArray(rec.tags)) return { ok: false, detail: 'tags must be an array' }
      if (rec.tags.length > MAX_ASSET_TAGS) return { ok: false, detail: 'too many tags (max 20)' }
      const tags: string[] = []
      const seenTags = new Set<string>()
      for (const tag of rec.tags) {
        if (typeof tag !== 'string' || tag.length > MAX_ASSET_TAG_CHARS) {
          return { ok: false, detail: 'invalid tag' }
        }
        if (!seenTags.has(tag)) {
          seenTags.add(tag)
          tags.push(tag)
        }
      }
      cleaned.tags = tags
    }
    const key = JSON.stringify([cleaned.source, cleaned.library, cleaned.id_type, cleaned.name])
    if (seen.has(key)) continue
    seen.add(key)
    assets.push(cleaned)
  }
  return { ok: true, assets: assets }
}

function buildAssetPayload(src: Record<string, unknown>, assets: SelectionAsset[]): SanitizedPayload {
  const sel = asRec(src.selection)
  const scene = asRec(src.scene)
  const activityRec =
    src.activity && typeof src.activity === 'object' && !Array.isArray(src.activity)
      ? (src.activity as Record<string, unknown>)
      : null
  return {
    v: 1,
    source: cleanString(src.source, 40) || 'unknown',
    sent_at: Number.isFinite(Number(src.sent_at)) ? Math.trunc(Number(src.sent_at)) : null,
    selection: {
      kind: 'asset',
      collection: cleanString(sel.collection),
      count: assets.length,
      names: assets.map((asset) => asset.name),
      truncated: false,
      active: cleanString(sel.active),
      mode: cleanString(sel.mode, 40),
      objects: [],
      collections: [],
      sub: null,
      assets: assets,
    },
    scene: { name: cleanString(scene.name), file: cleanString(scene.file) },
    activity:
      activityRec === null
        ? null
        : {
            state: cleanString(activityRec.state, 20),
            human_active: activityRec.human_active === true,
            agent_active: activityRec.agent_active === true,
          },
  }
}

export type SelectionValidationResult =
  | { ok: true; payload: SanitizedPayload }
  | { ok: false; error: 'invalid_asset_selection'; detail: string }

/**
 * 校验并清洗 payload；asset 分支可结构化拒绝（供 HTTP 400 使用）。
 * 既有 objects/collection 分支保持原来的宽容截断语义。
 */
export function validateSelectionPayload(payload: unknown): SelectionValidationResult {
  const src = asRec(payload)
  const sel = asRec(src.selection)
  if (sel.kind === 'asset') {
    const result = sanitizeAssetSelection(sel)
    if (!result.ok) return { ok: false, error: 'invalid_asset_selection', detail: result.detail }
    return { ok: true, payload: buildAssetPayload(src, result.assets) }
  }
  return { ok: true, payload: sanitizeLegacySelectionPayload(payload) }
}

/**
 * 消毒 addon 推来的 payload。保留字段名（客户端文本生成依赖它们），超出部分丢弃。
 * kind=asset 非法时抛出 code=invalid_asset_selection（put 走 validateSelectionPayload 返回结构错误）。
 * @param payload addon 的 JSON body
 * @returns 可存储的规范化 payload
 */
function sanitizeLegacySelectionPayload(payload: unknown): SanitizedPayload {
  const src = asRec(payload)
  const sel = asRec(src.selection)
  const rawNameCount = Array.isArray(sel.names) ? sel.names.length : 0
  const names = cleanNames(sel.names)
  const rawCount = Number(sel.count)
  const count = Number.isFinite(rawCount) ? Math.max(0, Math.trunc(rawCount)) : rawNameCount
  const objects: SelectionObject[] = []
  if (Array.isArray(sel.objects)) {
    for (const item of sel.objects) {
      if (objects.length >= MAX_SELECTION_OBJECTS) break
      if (!item || typeof item !== 'object') continue
      const itemRec = item as Record<string, unknown>
      const name = cleanString(itemRec.name)
      if (name === null || name.length === 0) continue
      const entry: SelectionObject = {
        name: name,
        type: cleanString(itemRec.type, 32) || 'UNKNOWN',
      }
      if (Array.isArray(itemRec.dimensions_mm) && itemRec.dimensions_mm.length === 3) {
        const dims = itemRec.dimensions_mm.map((v: unknown) =>
          Number.isFinite(Number(v)) ? Math.round(Number(v) * 10) / 10 : null,
        )
        if (dims.every((v) => v !== null)) entry.dimensions_mm = dims
      }
      objects.push(entry)
    }
  }
  const scene = asRec(src.scene)
  const activityRec =
    src.activity && typeof src.activity === 'object' && !Array.isArray(src.activity)
      ? (src.activity as Record<string, unknown>)
      : null
  // v2.3：kind=objects（发选中对象）| collection（发整个集合，大装配体用）
  const kind: 'objects' | 'collection' = sel.kind === 'collection' ? 'collection' : 'objects'
  const collections: SelectionCollection[] = []
  if (Array.isArray(sel.collections)) {
    for (const item of sel.collections) {
      if (collections.length >= MAX_SELECTION_COLLECTIONS) break
      if (!item || typeof item !== 'object') continue
      const itemRec = item as Record<string, unknown>
      const name = cleanString(itemRec.name)
      if (name === null || name.length === 0) continue
      const memberCount = Number(itemRec.count)
      collections.push({
        name: name,
        count: Number.isFinite(memberCount) ? Math.max(0, Math.trunc(memberCount)) : 0,
      })
    }
  }
  return {
    v: 1,
    source: cleanString(src.source, 40) || 'unknown',
    sent_at: Number.isFinite(Number(src.sent_at)) ? Math.trunc(Number(src.sent_at)) : null,
    selection: {
      kind: kind,
      collection: cleanString(sel.collection),
      count: count,
      names: names,
      truncated: sel.truncated === true || count > names.length || rawNameCount > names.length,
      active: cleanString(sel.active),
      mode: cleanString(sel.mode, 40),
      objects: objects,
      collections: collections,
      sub: sanitizeSubSelection(sel.sub),
    },
    scene: { name: cleanString(scene.name), file: cleanString(scene.file) },
    activity:
      activityRec === null
        ? null
        : {
            state: cleanString(activityRec.state, 20),
            human_active: activityRec.human_active === true,
            agent_active: activityRec.agent_active === true,
          },
  }
}

export function sanitizeSelectionPayload(payload: unknown): SanitizedPayload {
  const result = validateSelectionPayload(payload)
  if (!result.ok) {
    const error = new Error(result.error) as Error & { code?: string; detail?: string }
    error.code = result.error
    error.detail = result.detail
    throw error
  }
  return result.payload
}

/**
 * 建一个选择事件存储（纯内存；`now` 可注入，便于单测）。
 * @param now 时钟（毫秒）
 */
export function createSelectionStore(now: () => number = () => Date.now()): SelectionStore {
  let seq = 0
  let latest: Latest | null = null
  let consumedSeq = 0
  let lastConsume: LastConsume | null = null

  /**
   * 收一份 addon 推送的选中。
   * @param payload 原始 JSON body
   */
  function put(payload: unknown): PutResult {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, error: 'invalid_payload' }
    }
    const result = validateSelectionPayload(payload)
    if (!result.ok) return { ok: false, error: result.error }
    // 空选中也接收（用户可能先清空再发；由客户端决定是否插入文本），但必须是"一个对象"。
    seq += 1
    latest = { seq: seq, received_at: now(), payload: result.payload }
    return { ok: true, seq: latest.seq, received_at: latest.received_at }
  }

  /**
   * 当前态：未消费时才有 payload（避免面板重载后把旧选中重复插入）。
   */
  function snapshot(): SelectionSnapshot {
    const unconsumed = latest !== null && latest.seq > consumedSeq
    const receivedAt = latest === null ? null : latest.received_at
    return {
      ok: true,
      seq: previousSeq(),
      consumed_seq: consumedSeq,
      unconsumed: unconsumed,
      received_at: receivedAt,
      stale_ms: receivedAt === null ? null : Math.max(0, now() - receivedAt),
      selection: unconsumed && latest !== null ? latest.payload.selection : null,
      activity: unconsumed && latest !== null ? latest.payload.activity : null,
      scene: unconsumed && latest !== null ? latest.payload.scene : null,
      last_consume: lastConsume,
    }
  }

  /**
   * 标记"已经插入草稿"。只接受 1..当前 seq 的整数；非法值原样返回当前态（幂等）。
   * `meta` 是客户端的插入结果（`{ok, how, reason}`），仅用于诊断（"按钮点了但草稿没字"）；
   * 不传也合法（老客户端 / curl）。
   * @param value 客户端回传的 seq
   * @param meta 客户端插入结果
   */
  function consume(value: unknown, meta?: unknown): ConsumeResult {
    const target = Number(value)
    if (!Number.isInteger(target) || target < 1 || target > seq) {
      return { ok: false, consumed_seq: consumedSeq, error: 'invalid_seq' }
    }
    if (target > consumedSeq) consumedSeq = target
    const m: Record<string, unknown> =
      meta !== null && typeof meta === 'object' && !Array.isArray(meta)
        ? (meta as Record<string, unknown>)
        : {}
    lastConsume = {
      seq: target,
      ok: typeof m.ok === 'boolean' ? m.ok : null,
      how: cleanString(m.how, 40),
      reason: cleanString(m.reason, 200),
      at: now(),
    }
    return { ok: true, consumed_seq: consumedSeq }
  }

  function previousSeq(): number {
    return latest === null ? 0 : latest.seq
  }

  return {
    put: put,
    snapshot: snapshot,
    consume: consume,
    currentSeq: previousSeq,
    consumedSeq: () => consumedSeq,
  }
}
