import { createHash, randomUUID } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { EXEC_CTX } from '../../contracts/exec-context.js'
import type { CallerInfo } from '../../contracts/exec-context.js'
import type { Delegation } from '../native-delegation.js'

export interface ModelingCallSubject {
  /** Re-evaluated at ticket issue and consumption; false after cancellation or end. */
  live(): boolean
  /** Real active delegation for a subagent; omitted for main. */
  link?: Delegation
}

export interface SupervisedModelingCallGuard {
  /** Closure liveness check for this exact Host call. */
  isLive(): boolean
  /** Real active delegation for a subagent; forbidden for main. */
  link?: Delegation
}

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

type Ticket =
  | { kind: 'delegation'; link: Delegation; digest: string; until: number }
  | { kind: 'modeling'; subject: ModelingCallSubject; digest: string; until: number }

function pruneTickets(tickets: Map<string, Ticket>, now: number) {
  for (const [key, ticket] of tickets) if (now >= ticket.until) tickets.delete(key)
}

export function createTicketStore() {
  const tickets = new Map<string, Ticket>()
  const add = (ticket: Ticket) => {
    const key = randomUUID()
    tickets.set(key, ticket)
    return key
  }
  return {
    issue(link: Delegation, c: CallerInfo, method: string, path: string, body: string) {
      const now = Date.now()
      pruneTickets(tickets, now)
      if (!link.live() || tickets.size >= 256)
        throw Error('inactive or saturated delegation channel')
      return add({
        kind: 'delegation',
        link,
        digest: fingerprint(c, method, path, body),
        until: now + 5000,
      })
    },
    issueModeling(
      subject: ModelingCallSubject,
      c: CallerInfo,
      method: string,
      path: string,
      body: string,
    ) {
      const now = Date.now()
      pruneTickets(tickets, now)
      if (!subject.live() || tickets.size >= 256)
        throw Error('inactive or saturated modeling channel')
      return add({
        kind: 'modeling',
        subject,
        digest: fingerprint(c, method, path, body),
        until: now + 5000,
      })
    },
    take(key: string, digest: string) {
      const ticket = tickets.get(key)
      tickets.delete(key)
      if (
        ticket?.kind === 'delegation' &&
        Date.now() < ticket.until &&
        ticket.digest === digest &&
        ticket.link.live()
      )
        return ticket.link
      return undefined
    },
    takeModeling(key: string, digest: string) {
      const ticket = tickets.get(key)
      tickets.delete(key)
      if (
        ticket?.kind === 'modeling' &&
        Date.now() < ticket.until &&
        ticket.digest === digest &&
        ticket.subject.live()
      )
        return ticket.subject
      return undefined
    },
    clear() {
      tickets.clear()
    },
  }
}

const channels = new Map<number, { hostId: string; store: ReturnType<typeof createTicketStore> }>()

function validModelingSubject(subject: ModelingCallSubject, caller: CallerInfo): boolean {
  if (!caller.hostId || !caller.dshSessionId || !caller.agentId) return false
  if (caller.role === 'main') return !subject.link && !caller.parentAgentId
  if (caller.role !== 'subagent' || !subject.link || !caller.parentAgentId) return false
  if (caller.dshSessionId !== caller.agentId) return false
  return (
    subject.link.live() &&
    subject.link.parentId === caller.parentAgentId &&
    subject.link.childId === caller.agentId
  )
}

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

export function issueModelingCall(
  port: number,
  subject: ModelingCallSubject,
  caller: CallerInfo,
  method: string,
  path: string,
  body: string,
) {
  const channel = channels.get(port)
  if (!channel || channel.hostId !== caller.hostId) throw Error('no matching supervised Gateway')
  if (!validModelingSubject(subject, caller)) throw Error('invalid supervised modeling call')
  return channel.store.issueModeling(subject, caller, method, path, body)
}

function guardLive(guard: SupervisedModelingCallGuard, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false
  try {
    return guard.isLive() === true
  } catch {
    return false
  }
}

function validCallerForModeling(caller: CallerInfo, link?: Delegation): boolean {
  if (!caller.hostId || !caller.dshSessionId || !caller.agentId) return false
  if (caller.agentId === 'unknown-agent' || caller.dshSessionId === 'unknown-session') return false
  if (caller.role === 'main') return !link && !caller.parentAgentId
  if (caller.role !== 'subagent' || !link || !caller.parentAgentId) return false
  if (caller.dshSessionId !== caller.agentId) return false
  return link.live() && link.parentId === caller.parentAgentId && link.childId === caller.agentId
}

export function withSupervisedModelingCall<T>(guard: SupervisedModelingCallGuard, run: () => T): T {
  const store = EXEC_CTX.getStore()
  const caller = store?.caller
  if (!store || !caller || typeof guard?.isLive !== 'function')
    throw Error('invalid supervised modeling call')
  if (!validCallerForModeling(caller, guard.link)) throw Error('invalid supervised modeling call')
  const live = () => guardLive(guard, store.signal)
  if (!live()) throw Error('inactive supervised modeling call')
  const subject: ModelingCallSubject = {
    live,
    ...(guard.link ? { link: guard.link } : {}),
  }
  const modelingProof = (port: number, method: string, path: string, body: string) =>
    issueModelingCall(port, subject, caller, method, path, body)
  return EXEC_CTX.run({ ...store, modelingProof }, run)
}

interface CheckState {
  current(): boolean
  take(key: string, digest: string): Delegation | undefined
  takeModeling(key: string, digest: string): ModelingCallSubject | undefined
  send(msg: Record<string, unknown>): void
  track(link: Delegation): { parentId: string; childId: string; runId: string }
}

function handleChannelCheck(state: CheckState, message: unknown): void {
  if (!message || typeof message !== 'object') return
  const { kind, id, key, digest, mode } = message as Record<string, unknown>
  if (
    kind !== 'check' ||
    typeof id !== 'string' ||
    typeof key !== 'string' ||
    typeof digest !== 'string'
  )
    return
  if (mode === 'modeling') {
    const subject = state.current() ? state.takeModeling(key, digest) : undefined
    if (!subject) {
      state.send({ kind: 'binding', id })
      return
    }
    if (subject.link) {
      const { parentId, childId, runId } = state.track(subject.link)
      state.send({
        kind: 'binding',
        id,
        proof: { kind: 'modeling', role: 'subagent', parentId, childId, runId },
      })
      return
    }
    state.send({ kind: 'binding', id, proof: { kind: 'modeling', role: 'main' } })
    return
  }
  const link = state.current() ? state.take(key, digest) : undefined
  if (!link) {
    state.send({ kind: 'binding', id })
    return
  }
  const { parentId, childId, runId } = state.track(link)
  state.send({ kind: 'binding', id, proof: { parentId, childId, runId } })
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
  const track = (link: Delegation) => {
    if (!registered.has(link)) {
      const { runId } = link
      registered.set(
        link,
        link.onEnd(() => {
          registered.delete(link)
          send({ kind: 'ended', runId })
        }),
      )
    }
    return { parentId: link.parentId, childId: link.childId, runId: link.runId }
  }
  const checkState: CheckState = {
    current: () => channels.get(port) === channel,
    take: (key, digest) => channel.store.take(key, digest),
    takeModeling: (key, digest) => channel.store.takeModeling(key, digest),
    send: (msg) => send(msg),
    track,
  }
  function receive(message: unknown) {
    handleChannelCheck(checkState, message)
  }
  child.once('exit', cleanup)
  child.once('disconnect', cleanup)
  child.once('error', cleanup)
  child.on('message', receive)
}
