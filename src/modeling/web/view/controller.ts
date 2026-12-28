import {
  MODELING_READ_MAX_WAIT_MS,
  callModelingRead,
  classifyModelingReadCursorUpdate,
  type ModelingReadClientConnection,
  type ModelingReadCursor,
  type ModelingReadFailure,
  type ModelingReadOpenValue,
  type ModelingReadUpdateValue,
} from '../host-read-transport-contract.js'
import { initialTaskViewState, type TaskViewState } from './state.js'
import { readOpenValue, readUpdateValue } from './validate.js'

export interface TaskViewTimer {
  schedule(fn: () => void, ms: number): unknown
  cancel(handle: unknown): void
}

export interface TaskViewControllerOptions {
  connection: ModelingReadClientConnection
  profileKey?: string
  now?: () => number
  timers?: TaskViewTimer
  pollWaitMs?: number
  reconnectBaseMs?: number
  reconnectMaxMs?: number
  minPollGapMs?: number
}

const defaultTimers: TaskViewTimer = {
  schedule: (fn, ms) => setTimeout(fn, ms),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

function failure(code: ModelingReadFailure['error']['code'], message: string) {
  return { ok: false as const, error: { code, message, details: {} } }
}

function readableError(error: ModelingReadFailure['error']): string {
  switch (error.code) {
    case 'forbidden':
      return '当前连接无权读取该会话的建模任务'
    case 'session_unavailable':
      return '当前会话不可用或已删除'
    case 'disabled':
      return '建模任务只读视图未启用'
    case 'capability_expired':
    case 'capability_invalid':
      return '读取凭据已失效，正在重新授权'
    case 'ledger_unavailable':
      return '建模任务账本暂不可用'
    case 'task_unavailable':
      return '建模任务不可用'
    case 'invalid_params':
    case 'not_found':
    case 'cursor_invalid':
      return '读取请求无效'
    default:
      return error.message || '建模只读连接不可用'
  }
}

/** Client-side read-only session controller: token stays in memory and every request is abortable. */
export class TaskViewController {
  private readonly connection: ModelingReadClientConnection
  private readonly now: () => number
  private readonly timers: TaskViewTimer
  private readonly pollWaitMs: number
  private readonly reconnectBaseMs: number
  private readonly reconnectMaxMs: number
  private readonly minPollGapMs: number
  private readonly listeners = new Set<(state: TaskViewState) => void>()
  private state: TaskViewState
  private sessionId: string | null = null
  private profileKey: string
  private token: string | null = null
  private cursor: ModelingReadCursor | null = null
  private epoch = 0
  private abort: AbortController | null = null
  private expiryTimer: unknown = null
  private reconnectTimer: unknown = null
  private retryAttempt = 0
  private disposed = false

  constructor(options: TaskViewControllerOptions) {
    this.connection = options.connection
    this.profileKey = options.profileKey ?? ''
    this.now = options.now ?? Date.now
    this.timers = options.timers ?? defaultTimers
    this.pollWaitMs = Math.min(
      Math.max(0, options.pollWaitMs ?? MODELING_READ_MAX_WAIT_MS),
      MODELING_READ_MAX_WAIT_MS,
    )
    this.reconnectBaseMs = Math.max(0, options.reconnectBaseMs ?? 1000)
    this.reconnectMaxMs = Math.max(this.reconnectBaseMs, options.reconnectMaxMs ?? 10_000)
    this.minPollGapMs = Math.max(0, options.minPollGapMs ?? 250)
    this.state = initialTaskViewState(this.profileKey)
  }

  getState(): TaskViewState {
    return this.state
  }

  subscribe(listener: (state: TaskViewState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  start(sessionId: string, profileKey?: string): void {
    const profile = profileKey ?? this.profileKey
    this.clearRun()
    this.profileKey = profile
    this.sessionId = sessionId || null
    this.retryAttempt = 0
    if (!this.sessionId) {
      this.state = {
        ...initialTaskViewState(profile),
        phase: 'unavailable',
        error: '当前会话不可用',
      }
      this.emit()
      return
    }
    this.state = { ...initialTaskViewState(profile), sessionId: this.sessionId }
    this.emit()
    void this.authorize()
  }

  setProfile(profileKey: string): void {
    if (profileKey === this.profileKey) return
    const sessionId = this.sessionId
    this.clearRun()
    this.profileKey = profileKey
    this.retryAttempt = 0
    this.state = { ...initialTaskViewState(profileKey), sessionId }
    this.emit()
    if (sessionId) void this.authorize()
  }

  stop(): void {
    this.clearRun()
    this.sessionId = null
    this.state = initialTaskViewState(this.profileKey)
    this.emit()
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(this.state)
      } catch {}
    }
  }

  private setState(patch: Partial<TaskViewState>): void {
    this.state = { ...this.state, ...patch }
    this.emit()
  }

  private clearRun(): void {
    this.epoch += 1
    if (this.abort) {
      const abort = this.abort
      this.abort = null
      try {
        abort.abort()
      } catch {}
    }
    if (this.expiryTimer !== null) {
      this.timers.cancel(this.expiryTimer)
      this.expiryTimer = null
    }
    if (this.reconnectTimer !== null) {
      this.timers.cancel(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.token = null
    this.cursor = null
  }

  private isActive(epoch: number, signal: AbortSignal): boolean {
    return !this.disposed && this.epoch === epoch && !signal.aborted && this.sessionId !== null
  }

  private async authorize(): Promise<void> {
    const sessionId = this.sessionId
    if (!sessionId || this.disposed) return
    const epoch = ++this.epoch
    if (this.abort) {
      try {
        this.abort.abort()
      } catch {}
    }
    const abort = new AbortController()
    this.abort = abort
    if (this.expiryTimer !== null) {
      this.timers.cancel(this.expiryTimer)
      this.expiryTimer = null
    }
    const result = await callModelingRead<ModelingReadOpenValue>(
      this.connection,
      'open',
      { sessionId },
      abort.signal,
    )
    if (!this.isActive(epoch, abort.signal)) return
    if (!result.ok) {
      this.disconnect(result.error)
      return
    }
    const opened = readOpenValue(result.value)
    if (!opened) {
      this.disconnect(failure('unavailable', '读取响应格式无效').error)
      return
    }
    this.token = opened.token
    this.cursor = opened.snapshot.cursor
    this.retryAttempt = 0
    this.setState({
      phase: 'live',
      snapshot: opened.snapshot,
      lastSuccessAt: this.now(),
      error: null,
    })
    this.armExpiry(epoch, opened.expiresAt)
    void this.pollLoop(epoch, abort.signal)
  }

  private armExpiry(epoch: number, expiresAt: number): void {
    if (this.expiryTimer !== null) {
      this.timers.cancel(this.expiryTimer)
      this.expiryTimer = null
    }
    const delay = Math.min(2_147_000_000, Math.max(0, expiresAt - this.now()))
    this.expiryTimer = this.timers.schedule(() => {
      this.expiryTimer = null
      if (this.disposed || this.epoch !== epoch || !this.token) return
      this.disconnect(failure('capability_expired', '读取凭据已过期，正在重新授权').error)
    }, delay)
  }

  private disconnect(error: ModelingReadFailure['error']): void {
    this.token = null
    this.cursor = null
    this.retryAttempt += 1
    if (this.abort) {
      const abort = this.abort
      this.abort = null
      try {
        abort.abort()
      } catch {}
    }
    if (this.expiryTimer !== null) {
      this.timers.cancel(this.expiryTimer)
      this.expiryTimer = null
    }
    this.setState({ phase: 'unavailable', error: readableError(error) })
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.sessionId === null) return
    if (this.reconnectTimer !== null) {
      this.timers.cancel(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const delay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * 2 ** Math.max(0, this.retryAttempt - 1),
    )
    this.reconnectTimer = this.timers.schedule(() => {
      this.reconnectTimer = null
      if (this.disposed || this.sessionId === null) return
      this.setState({ phase: 'reconnecting' })
      void this.authorize()
    }, delay)
  }

  private async pollLoop(epoch: number, signal: AbortSignal): Promise<void> {
    while (this.isActive(epoch, signal)) {
      const token = this.token
      const cursor = this.cursor
      if (!token || !cursor) return
      const startedAt = this.now()
      const result = await callModelingRead<ModelingReadUpdateValue>(
        this.connection,
        'changes',
        { token, cursor, waitMs: this.pollWaitMs },
        signal,
      )
      if (!this.isActive(epoch, signal)) return
      if (!result.ok) {
        if (result.error.code === 'cursor_invalid') {
          const resynced = await this.resyncSnapshot(epoch, signal, token)
          if (resynced) continue
          return
        }
        this.disconnect(result.error)
        return
      }
      const update = readUpdateValue(result.value)
      if (!update) {
        this.disconnect(failure('unavailable', '读取响应格式无效').error)
        return
      }
      this.acceptUpdate(update)
      const elapsed = this.now() - startedAt
      if (!update.changed && elapsed < this.minPollGapMs) {
        await this.delay(this.minPollGapMs - elapsed, signal)
      }
    }
  }

  private acceptUpdate(update: ModelingReadUpdateValue): 'accepted' | 'same' | 'stale' {
    const relation = classifyModelingReadCursorUpdate(this.cursor, update.snapshot.cursor)
    if (relation === 'stale') return 'stale'
    if (relation === 'same') {
      this.setState({ phase: 'live', error: null, lastSuccessAt: this.now() })
      return 'same'
    }
    this.cursor = update.snapshot.cursor
    this.setState({
      phase: 'live',
      snapshot: update.snapshot,
      lastSuccessAt: this.now(),
      error: null,
    })
    return 'accepted'
  }

  private async resyncSnapshot(
    epoch: number,
    signal: AbortSignal,
    token: string,
  ): Promise<boolean> {
    const result = await callModelingRead<ModelingReadUpdateValue>(
      this.connection,
      'snapshot',
      { token },
      signal,
    )
    if (!this.isActive(epoch, signal)) return false
    if (!result.ok) {
      this.disconnect(result.error)
      return false
    }
    const update = readUpdateValue(result.value)
    if (!update) {
      this.disconnect(failure('unavailable', '读取响应格式无效').error)
      return false
    }
    this.cursor = update.snapshot.cursor
    this.setState({
      phase: 'live',
      snapshot: update.snapshot,
      lastSuccessAt: this.now(),
      error: null,
    })
    return true
  }

  private delay(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0 || signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      let settled = false
      let handle: unknown = null
      const finish = (): void => {
        if (settled) return
        settled = true
        if (handle !== null) this.timers.cancel(handle)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      handle = this.timers.schedule(finish, ms)
      if (signal.aborted) finish()
      else signal.addEventListener('abort', finish, { once: true })
    })
  }
}
