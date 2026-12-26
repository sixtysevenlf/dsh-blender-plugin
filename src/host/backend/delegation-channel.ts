import { createHash, randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import type { CallerInfo } from '../../contracts/exec-context.js'
import type { Delegation } from '../native-delegation.js'

export function fingerprint(c: CallerInfo, method: string, path: string, body: string) {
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
export function createTicketStore() {
  const tickets = new Map<string, { link: Delegation; digest: string; until: number }>()
  return {
    issue(link: Delegation, c: CallerInfo, method: string, path: string, body: string) {
      const now = Date.now()
      for (const [key, t] of tickets) if (now >= t.until) tickets.delete(key)
      if (!link.live() || tickets.size >= 256)
        throw Error('inactive or saturated delegation channel')
      const key = randomUUID()
      tickets.set(key, { link, digest: fingerprint(c, method, path, body), until: now + 5000 })
      return key
    },
    take(key: string, digest: string) {
      const ticket = tickets.get(key)
      tickets.delete(key)
      if (ticket && Date.now() < ticket.until && ticket.digest === digest && ticket.link.live())
        return ticket.link
      return undefined
    },
    clear() {
      tickets.clear()
    },
  }
}
const channels = new Map<number, { hostId: string; store: ReturnType<typeof createTicketStore> }>()
export function issueDelegation(
  port: number,
  link: Delegation,
  caller: CallerInfo,
  method: string,
  path: string,
  body: string,
) {
  const channel = channels.get(port)
  if (!channel || channel.hostId !== caller.hostId) throw Error('no matching supervised Gateway')
  return channel.store.issue(link, caller, method, path, body)
}
export function bindChildChannel(child: ChildProcess, port: number, hostId: string) {
  if (!child.connected || !child.send) return
  const channel = { hostId, store: createTicketStore() }
  const registered = new Map<Delegation, void | (() => void)>()
  let closed = false
  channels.set(port, channel)
  const cleanup = () => {
    if (closed) return
    closed = true
    child.off('message', receive)
    for (const remove of registered.values()) remove?.()
    registered.clear()
    channel.store.clear()
    if (channels.get(port) === channel) channels.delete(port)
    if (child.connected) {
      try {
        child.disconnect()
      } catch {
        /* Already closed by the parent. */
      }
    }
  }
  const send = (msg: Record<string, unknown>) => {
    if (!child.connected || closed) return
    try {
      child.send(msg, (err) => {
        if (err) cleanup()
      })
    } catch {
      cleanup()
    }
  }
  child.once('exit', cleanup)
  child.once('disconnect', cleanup)
  child.once('error', cleanup)
  function receive(message: unknown) {
    if (!message || typeof message !== 'object') return
    const { kind, id, key, digest } = message as Record<string, unknown>
    if (
      kind !== 'check' ||
      typeof id !== 'string' ||
      typeof key !== 'string' ||
      typeof digest !== 'string'
    )
      return
    const link = channels.get(port) === channel ? channel.store.take(key, digest) : undefined
    if (!link) {
      send({ kind: 'binding', id })
      return
    }
    const { parentId, childId, runId } = link
    if (!registered.has(link)) {
      registered.set(
        link,
        link.onEnd(() => {
          registered.delete(link)
          send({ kind: 'ended', runId })
        }),
      )
    }
    send({ kind: 'binding', id, proof: { parentId, childId, runId } })
  }
  child.on('message', receive)
}
