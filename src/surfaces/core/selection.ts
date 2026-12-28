/**
 * Shared selection payload -> draft text.
 *
 * One implementation for the TUI host picker and the Web bundle; the two used
 * to carry byte-identical copies. Draft limits live here so both surfaces agree.
 */
import { asArray, asRecord, text } from '../../contracts/dynamic.js'

export const SELECTION_DRAFT_NAME_LIMIT = 24
export const SUB_DRAFT_INDEX_LIMIT = 12

const ASSET_SOURCE_LABELS: Record<string, string> = {
  dsh: 'DSH 托管库',
  user: '用户库',
  essentials: 'Essentials 内置库',
  current_file: '当前文件',
}

export function subSelectionText(selection: unknown): string | null {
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

export function selectionMessageText(payload: unknown): string | null {
  const selection = asRecord(asRecord(payload).selection)
  if (!selection || Object.keys(selection).length === 0) return null
  const kind =
    selection.kind === 'collection'
      ? 'collection'
      : selection.kind === 'asset'
        ? 'asset'
        : 'objects'
  const names = asArray(selection.names)
    .filter((name) => typeof name === 'string' && name.length > 0)
    .map(String)
  const count = typeof selection.count === 'number' ? selection.count : names.length

  if (kind === 'asset') {
    const entries = asArray(selection.assets)
      .map((item) => {
        const row = asRecord(item)
        const name = typeof row.name === 'string' ? row.name : ''
        const rawSource = typeof row.source === 'string' ? row.source : ''
        const label = ASSET_SOURCE_LABELS[rawSource] || rawSource || '未知来源'
        return { name, label }
      })
      .filter((entry) => entry.name.length > 0)
    if (!entries.length && names.length) {
      for (const name of names) entries.push({ name, label: '未知来源' })
    }
    if (!entries.length) return null
    const assetCount = Number.isFinite(count) && count > 0 ? count : entries.length
    const shown = entries.slice(0, SELECTION_DRAFT_NAME_LIMIT)
    const listing = shown.map((entry) => entry.name + '（' + entry.label + '）').join('、')
    const more =
      selection.truncated === true || assetCount > shown.length || entries.length > shown.length
    let message: string
    if (assetCount === 1 && entries.length === 1) {
      message = 'Blender 资产：' + listing + '。'
    } else {
      message = 'Blender 资产：' + String(assetCount) + ' 件（' + listing
      if (more) message += '，只列前 ' + String(shown.length) + ' 件…'
      message += '）。'
    }
    const plural = assetCount > 1
    message +=
      '请用 asset_import 导入' +
      (plural ? '（最多 20 个）' : '') +
      '或用 asset_get 查看详情；用户说"' +
      (plural ? '这些资产' : '这个资产') +
      '"时指' +
      (plural ? '它们' : '它') +
      '。'
    return message
  }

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
