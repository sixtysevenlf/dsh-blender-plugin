import { createHash, randomUUID } from 'node:crypto'
import { bindNativeRelation, type NativeRelation } from '../core/sessions/native-delegation.js'
import type { CallerIdentity } from '../core/sessions/types.js'

type Sender = (data: Record<string, unknown>) => void
type Pending = (data: unknown) => void
function text(v: unknown): v is string {
  return typeof v === 'string' && !!v.trim() && v.length <= 256 && !v.includes('|')
}
function digestOf(c: CallerIdentity, method: string, path: string, body: string): string {
  return createHash('sha256')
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
}
function binding(value: unknown, c: CallerIdentity): NativeRelation | undefined {
  if (!value || typeof value !== 'object') return
  const { parentId, childId, runId } = value as Record<string, unknown>
  if (!text(parentId) || !text(childId) || !text(runId) || parentId === childId) return
  const parent = c.role === 'main' && c.agentId === parentId && !c.parentAgentId
  const child = c.role === 'subagent' && c.agentId === childId && c.parentAgentId === parentId
  if (c.dshSessionId !== c.agentId || (!parent && !child)) return
  return { parentId, childId, runId, live: true }
}
function isModelingProof(value: unknown): boolean {
  return (
    !!value && typeof value === 'object' && (value as Record<string, unknown>).kind === 'modeling'
  )
}
type ModelingBinding =
  | { role: 'main' }
  | { role: 'subagent'; parentId: string; childId: string; runId: string; live: boolean }
function modelingProof(value: unknown, c: CallerIdentity): ModelingBinding | undefined {
  if (!value || typeof value !== 'object') return
  const raw = value as Record<string, unknown>
  if (raw.kind !== 'modeling') return
  if (raw.role === 'main') {
    if (c.role !== 'main' || c.parentAgentId) return
    if ('parentId' in raw || 'childId' in raw || 'runId' in raw) return
    return { role: 'main' }
  }
  if (raw.role !== 'subagent' || c.role !== 'subagent') return
  const info = binding(value, c)
  if (!info) return
  return { role: 'subagent', ...info }
}

export interface VerifiedModelingCall {
  readonly role: 'main' | 'subagent'
  readonly holder?: string
  live(): boolean
}
const verifiedModeling = new WeakMap<CallerIdentity, VerifiedModelingCall>()
export function bindVerifiedModeling(c: CallerIdentity, call: VerifiedModelingCall): void {
  verifiedModeling.set(c, call)
}
export function verifiedModelingCall(c: CallerIdentity | null): VerifiedModelingCall | undefined {
  if (!c) return undefined
  const call = verifiedModeling.get(c)
  return call?.live() ? call : undefined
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
    const digest = digestOf(c, method, path, body)
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => finish(undefined), 2000)
      const finish = (v: unknown) => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        const info = binding(v, c)
        if (!info || isModelingProof(v) || this.send !== send) return resolve(false)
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
  async verifyModeling(
    c: CallerIdentity,
    key: string,
    method: string,
    path: string,
    body: string,
  ): Promise<VerifiedModelingCall | null> {
    const send = this.send
    if (!send || !text(key) || this.pending.size >= 256) return null
    const id = randomUUID()
    const digest = digestOf(c, method, path, body)
    return new Promise<VerifiedModelingCall | null>((resolve) => {
      const timer = setTimeout(() => finish(undefined), 2000)
      const finish = (v: unknown) => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        if (this.send !== send) return resolve(null)
        const info = modelingProof(v, c)
        if (!info) return resolve(null)
        if (info.role === 'main') {
          return resolve({ role: 'main', live: () => this.send === send })
        }
        const link = this.proofs.get(info.runId) ?? info
        if (!link.live || link.parentId !== info.parentId || link.childId !== info.childId)
          return resolve(null)
        this.proofs.set(info.runId, link)
        bindNativeRelation(c, link)
        resolve({ role: 'subagent', live: () => this.send === send && link.live })
      }
      this.pending.set(id, finish)
      try {
        send({ kind: 'check', id, key, digest, mode: 'modeling' })
      } catch {
        finish(undefined)
      }
    })
  }
}
