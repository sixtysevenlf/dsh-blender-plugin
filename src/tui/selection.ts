import { asArray, asRecord, text } from '../contracts/dynamic.js'
import { CHIP_KEY } from './constants.js'
import { selectionMessageText, subSelectionText } from '../surfaces/core/selection.js'

export { selectionMessageText, subSelectionText }
import { uiGetJson, uiPostJson } from './gateway.js'
import { bridge } from './state.js'
import type { ChipService, SelectionState, TuiGateway } from './types.js'

/** v2.4 子元素选中（网格点/边/面、骨骼、曲线/晶格控制点）→ 文本。逐字对齐 lib/client.js 的 subSelectionText。 */
export function selectionChipTitle(sel: unknown): string {
  const s = asRecord(sel)
  const clip = (v: unknown, n = 24) => {
    const t = String(v == null ? '' : v)
    return t.length > n ? t.slice(0, n - 1) + '…' : t
  }
  if (s.kind === 'asset') {
    const assets = asArray(s.assets)
    const first = asRecord(assets[0])
    const names = asArray(s.names)
    const count =
      typeof s.count === 'number' && Number.isFinite(s.count)
        ? s.count
        : assets.length || names.length
    if (count === 1) {
      const name = clip(names[0] || first.name, 20)
      const source = text(first.source) || 'unknown'
      return 'Blender 资产 · ' + (name || '1 件') + '（' + source + '）'
    }
    return 'Blender 资产 · ' + String(Number(count) || 0) + ' 件'
  }
  if (s.kind === 'collection')
    return 'Blender 集合 · ' + clip(s.collection) + '（' + String(Number(s.count) || 0) + ' 件）'
  const sub = asRecord(s.sub)
  if (sub.type) return 'Blender 子元素 · ' + clip(sub.object)
  const names = asArray(s.names)
  const count = typeof s.count === 'number' ? s.count : names.length
  return count === 1 && names[0]
    ? 'Blender 选中 · ' + clip(names[0])
    : 'Blender 选中 · ' + String(count) + ' 件'
}

/**
 * 一次轮询（导出给自检）：取未消费的选中 → 挂 chip → consume。
 * 与 Web 桥同一套 CAS 语义：成功才 consume(ok:true)；挂不上不消费、下一 tick 重试，第 3 次失败
 * consume(ok:false, reason)；空选中直接 consume(ok:false)（没有可重试的东西）。
 */
export async function selectionTick(deps: {
  gateway: TuiGateway
  chips: ChipService
  notify?: (text: string, color: string) => void
  state: SelectionState
}): Promise<void> {
  const { gateway, chips, notify, state } = deps
  const body = await uiGetJson(gateway.client, '/host/selection/latest')
  if (!body || body.ok !== true || body.unconsumed !== true || !body.selection) return
  const seq = Number(body.seq) || 0
  if (seq <= state.lastSeq) return
  const selection = body.selection
  const txt = selectionMessageText({ selection: selection })
  const done = async (ok: boolean, extra: Record<string, unknown>) => {
    state.lastSeq = seq
    state.fails = 0
    bridge.lastSeq = seq
    bridge.lastOk = ok
    bridge.lastReason = ok ? null : text(extra.reason)
    bridge.lastAt = Date.now()
    await uiPostJson(
      gateway.client,
      '/host/selection/consume',
      Object.assign({ seq: seq, ok: ok }, extra),
    )
  }
  if (!txt) {
    const reason =
      asRecord(selection).kind === 'asset'
        ? '没有可插入的资产引用（空选中）'
        : '没有对象名可插入（空选中）'
    await done(false, { reason: reason })
    return
  }
  let staged: boolean
  try {
    staged =
      chips.attachContext({
        key: CHIP_KEY,
        title: selectionChipTitle(selection),
        content: txt,
      }) === true
  } catch {
    staged = false
  }
  if (staged) {
    await done(true, { how: 'tui-chip' })
    if (notify) notify('已接收 Blender 选中 · 挂到下一条消息（未发送）', 'success')
    return
  }
  state.fails = (state.fails || 0) + 1
  const reason = '输入框没挂上 Blender 选中（没有绑定的会话，或被宿主拒绝）'
  if (state.fails === 1 && notify) notify('Blender 选中没挂上：' + reason, 'warning')
  if (state.fails >= 3) await done(false, { reason: reason })
}
