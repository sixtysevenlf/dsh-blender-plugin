import { createHash, randomUUID } from 'node:crypto'
import { bindNativeRelation, type NativeRelation } from '../core/sessions/native-delegation.js'
import type { CallerIdentity } from '../core/sessions/types.js'

type Sender = (data: Record<string, unknown>) => void
type Pending = (data: unknown) => void
function text(v: unknown): v is string {
  return typeof v === 'string' && !!v.trim() && v.length <= 256 && !v.includes('|')
}
function binding(value: unknown, c: CallerIdentity) {
  if (!value || typeof value !== 'object') return
  const { parentId, childId, runId } = value as Record<string, unknown>
  if (!text(parentId) || !text(childId) || !text(runId) || parentId === childId) return
  const parent = c.role === 'main' && c.agentId === parentId && !c.parentAgentId
  const child = c.role === 'subagent' && c.agentId === childId && c.parentAgentId === parentId
  if (c.dshSessionId !== c.agentId || (!parent && !child)) return
  return { parentId, childId, runId, live: true }
}
/** One verifier per Gateway App. No IPC channel means no cross-session capability. */
export class DelegationChannel {
  private send?: Sender
  private readonly proofs = new Map<string, NativeRelation>()
  private readonly pending = new Map<string, Pending>()
  connect(sender: Sender) {
    this.close()
    this.send = sender
  }
  close() {
    this.send = undefined
    for (const p of this.proofs.values()) p.live = false
    this.proofs.clear()
    for (const finish of this.pending.values()) finish(undefined)
    this.pending.clear()
  }
  receive(value: unknown) {
    if (!value || typeof value !== 'object') return
    const msg = value as Record<string, unknown>
    if (msg.kind === 'binding' && text(msg.id)) this.pending.get(msg.id)?.(msg.proof)
    if (msg.kind === 'ended' && text(msg.runId)) {
      const link = this.proofs.get(msg.runId)
      if (link) link.live = false
      this.proofs.delete(msg.runId)
    }
  }
  async verify(
    c: CallerIdentity,
    key: string,
    method: string,
    path: string,
    body: string,
  ): Promise<boolean> {
    const send = this.send
    if (!send || !text(key) || this.pending.size >= 256) return false
    const id = randomUUID()
    const digest = createHash('sha256')
      .update(
        JSON.stringify([
          c.hostId,
          c.dshSessionId,
          c.agentId,
          c.role,
          c.parentAgentId ?? '',
          c.callId ?? '',
          c.turnId ?? '',
          method,
          path,
          body,
        ]),
      )
      .digest('hex')
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => finish(undefined), 2000)
      const finish = (v: unknown) => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        const info = binding(v, c)
        if (!info || this.send !== send) return resolve(false)
        const link = this.proofs.get(info.runId) ?? info
        if (!link.live || link.parentId !== info.parentId || link.childId !== info.childId)
          return resolve(false)
        this.proofs.set(info.runId, link)
        bindNativeRelation(c, link)
        resolve(true)
      }
      this.pending.set(id, finish)
      try {
        send({ kind: 'check', id, key, digest })
      } catch {
        finish(undefined)
      }
    })
  }
}
