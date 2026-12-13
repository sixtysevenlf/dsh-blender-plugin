/** Selection payload -> draft text, plus the two write channels. */
import { asArray, asRecord, text } from '../../../contracts/dynamic.js'
import type { InputActions, SelectionDeps } from '../context.js'
import type { FallbackLike } from './types.js'
import { SELECTION_DRAFT_NAME_LIMIT, SUB_DRAFT_INDEX_LIMIT } from './constants.js'
import { errText, readDraftInfo } from './transport.js'

export interface SelectionApi {
  subSelectionText(selection: unknown): string | null
  selectionMessageText(payload: unknown): string | null
  applySelectionToDraft(
    deps: SelectionDeps,
    payload: unknown,
  ): Promise<{ ok: boolean; how?: string; reason?: string; text?: string }>
}

function subSelectionText(selection: unknown): string | null {
  const sub = asRecord(selection).sub
  if (!sub || typeof sub !== 'object') return null
  const s = asRecord(sub)
  const type = text(s.type)
  const objectName = text(s.object)
  const counts = asRecord(s.counts)
  const more = s.truncated === true
  if (type === 'MESH') {
    const vertices = Number(counts.vertices || 0)
    const edges = Number(counts.edges || 0)
    const faces = Number(counts.faces || 0)
    let message =
      'Blender 编辑模式（网格）「' +
      objectName +
      '」：已选 ' +
      vertices +
      ' 顶点 / ' +
      edges +
      ' 边 / ' +
      faces +
      ' 面。'
    const indices = asRecord(s.indices)
    const labels: Record<string, string> = {
      vertices: '顶点索引',
      edges: '边索引',
      faces: '面索引',
    }
    const parts: string[] = []
    for (const key of Object.keys(labels)) {
      const values = asArray(indices[key]).map(String)
      if (!values.length) continue
      let shown = values.slice(0, SUB_DRAFT_INDEX_LIMIT).join(',')
      if (values.length > SUB_DRAFT_INDEX_LIMIT || more) shown += '…'
      parts.push(labels[key] + '：' + shown)
    }
    if (parts.length) message += parts.join('；') + '。'
    return message + '用 bpy / BMesh 精确修改这些元素；用户说"这些点/线/面"时指它们。'
  }
  if (type === 'ARMATURE') {
    const bones = asArray(s.bones).map(String)
    const boneCount = Number(counts.bones || bones.length)
    let head =
      'Blender 骨骼（骨架）「' +
      objectName +
      '」' +
      (text(s.mode) === 'POSE' ? '姿势模式' : '编辑模式') +
      '：已选 ' +
      boneCount +
      ' 根'
    if (bones.length) {
      head += '：' + bones.slice(0, SUB_DRAFT_INDEX_LIMIT).join('、')
      if (bones.length > SUB_DRAFT_INDEX_LIMIT || more) head += '…'
    }
    return (
      head +
      "。用 bpy.data.objects['" +
      objectName +
      '\'].pose.bones[...] 精确定位；用户说"这些骨骼"时指它们。'
    )
  }
  if (type === 'CURVE' || type === 'LATTICE') {
    const points = asArray(s.points)
    const count = Number(counts.points || points.length)
    const label = type === 'CURVE' ? '曲线/曲面控制点' : '晶格控制点'
    let message =
      'Blender ' + label + '「' + objectName + '」：' + text(s.mode) + '，已选 ' + count + ' 个'
    if (points.length) {
      const sample = points
        .slice(0, SUB_DRAFT_INDEX_LIMIT)
        .map((point) =>
          Array.isArray(point) ? String(point[0]) + ':' + String(point[1]) : String(point),
        )
      message += '：' + sample.join('、')
      if (points.length > SUB_DRAFT_INDEX_LIMIT || more) message += '…'
    }
    return message + '。元素用 (spline_index, point_index) 定位；用户说"这些点"时指它们。'
  }
  if (type === 'OTHER') {
    return (
      'Blender ' +
      (text(s.mode) || '编辑模式') +
      '（对象「' +
      objectName +
      '」）：' +
      (text(s.note) || '子元素暂未展开，请用 Python 读当前选择集') +
      '。'
    )
  }
  return null
}

function selectionMessageText(payload: unknown): string | null {
  const selection = asRecord(asRecord(payload).selection)
  if (!selection || Object.keys(selection).length === 0) return null
  const kind = selection.kind === 'collection' ? 'collection' : 'objects'
  const names = asArray(selection.names)
    .filter((name) => typeof name === 'string' && name.length > 0)
    .map(String)
  const count = typeof selection.count === 'number' ? selection.count : names.length

  if (kind === 'collection') {
    const collection =
      typeof selection.collection === 'string' && selection.collection.length > 0
        ? selection.collection
        : null
    if (!collection) return null
    const shown = names.slice(0, SELECTION_DRAFT_NAME_LIMIT)
    let head = 'Blender 集合：' + collection + '（' + count + ' 件'
    if (shown.length) {
      head += '，前 ' + shown.length + ' 件：' + shown.join('、')
      if (selection.truncated || count > shown.length || names.length > shown.length) head += '…'
    }
    head +=
      "）。集合成员用 bpy.data.collections['" +
      collection +
      '\'].objects 取；用户说"这个集合/这批"时指它。'
    return head
  }

  const subText = subSelectionText(selection)
  if (subText) return subText
  if (!names.length) return null
  const shown = names.slice(0, SELECTION_DRAFT_NAME_LIMIT)
  let message = 'Blender 选中：' + shown.join('、')
  if (selection.truncated || count > shown.length || names.length > shown.length) {
    message += '（共 ' + count + ' 件，只列前 ' + shown.length + ' 件）'
  }
  message += '。'
  if (selection.active) message += '活动对象：' + selection.active + '。'
  if (selection.mode) message += '模式：' + selection.mode + '。'
  if (Array.isArray(selection.collections) && selection.collections.length && count > 1) {
    const summary = asArray(selection.collections)
      .slice(0, 4)
      .map((item) => {
        const row = asRecord(item)
        return String(row.name) + '(' + Number(row.count || 0) + ')'
      })
    message += '涉及集合：' + summary.join('、') + '。'
  }
  return message + '用户说"这个/这些"时指它们；对象名在 bpy.data.objects 里可直接用。'
}

async function applySelectionToDraft(
  deps: SelectionDeps,
  payload: unknown,
): Promise<{ ok: boolean; how?: string; reason?: string; text?: string }> {
  const message = selectionMessageText(payload)
  if (!message) return { ok: false, reason: '没有对象名可插入（空选中）' }
  const sessionId = deps.sessionId
  const actions: InputActions | null = deps.inputActions || null
  const fallback: FallbackLike | null = (deps.fallbackInput as FallbackLike) || null
  if (!sessionId) return { ok: false, reason: '未取得 sessionId —— 不能写入草稿', text: message }
  if (!actions && !fallback)
    return { ok: false, reason: '未取得 inputActions —— 无法写入草稿', text: message }
  if (actions) {
    let wrote = false
    for (let attempt = 0; attempt < 2 && !wrote; attempt++) {
      try {
        wrote = actions.insertText(message, actions.captureInsertion()) === true
      } catch {
        wrote = false
      }
    }
    if (!wrote) return { ok: false, reason: '文本插入被拒（草稿正在变或已锁定）', text: message }
    return { ok: true, how: 'actions', text: message }
  }
  const info = readDraftInfo(fallback)
  if (!info.readable) return { ok: false, reason: '备用通道读不到当前草稿', text: message }
  if (info.draft.length > 0)
    return { ok: false, reason: '草稿已有内容，备用通道不覆盖', text: message }
  try {
    if (typeof fallback?.setDraft !== 'function') throw new Error('setDraft unavailable')
    fallback.setDraft(message)
  } catch (error) {
    return { ok: false, reason: '文本写入失败：' + errText(error), text: message }
  }
  return { ok: true, how: 'fallback', text: message }
}

export function createSelection(): SelectionApi {
  return { subSelectionText, selectionMessageText, applySelectionToDraft }
}
