/** Selection payload -> draft text, plus the two write channels. */
import type { InputActions, SelectionDeps } from '../context.js'
import type { FallbackLike } from './types.js'
import { selectionMessageText, subSelectionText } from '../../core/selection.js'
import { errText, readDraftInfo } from './transport.js'
import { asRecord } from '../../../contracts/dynamic.js'

export interface SelectionApi {
  subSelectionText(selection: unknown): string | null
  selectionMessageText(payload: unknown): string | null
  applySelectionToDraft(
    deps: SelectionDeps,
    payload: unknown,
  ): Promise<{ ok: boolean; how?: string; reason?: string; text?: string }>
}

async function applySelectionToDraft(
  deps: SelectionDeps,
  payload: unknown,
): Promise<{ ok: boolean; how?: string; reason?: string; text?: string }> {
  const message = selectionMessageText(payload)
  if (!message) {
    const kind = asRecord(asRecord(payload).selection).kind
    const reason =
      kind === 'asset'
        ? '没有可插入的资产引用（空选中）'
        : '没有对象名可插入（空选中）'
    return { ok: false, reason: reason }
  }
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
