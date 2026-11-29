// The single /job surface: canonical start/status/wait/collect/cancel/list/perf.
// submit→start and kill→cancel are normalized before the gate; the receipt
// echoes the caller's op while the surface runs the canonical one.
import type { AvailabilityFailure } from '../../core/availability.js'
import type { CallerIdentity } from '../../core/sessions/types.js'
import type { JobRecord } from './model.js'

export interface JobQueueLike {
  submit(caller: CallerIdentity, input: Record<string, unknown>): JobRecord
  status(caller: CallerIdentity, id: string): JobRecord | null
  wait(
    caller: CallerIdentity,
    id: string,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>>
  collect(caller: CallerIdentity, id: string, tail?: number): Record<string, unknown>
  cancel(caller: CallerIdentity, id: string): Record<string, unknown> | Promise<unknown>
  list(caller: CallerIdentity, filter?: Record<string, unknown>): JobRecord[]
  perf(): Record<string, unknown>
}

export interface JobSurfacePayload extends Record<string, unknown> {
  op?: string
  inputOp?: string
  id?: string
  timeout_ms?: number
  tail?: number
  state?: string
  kind?: string
  owner?: string
}

function failureResult(error: { failure: AvailabilityFailure }): Record<string, unknown> {
  return { ...error.failure, error: error.failure }
}

export class JobSurface {
  constructor(private readonly queue: JobQueueLike) {}

  async handle(
    caller: CallerIdentity,
    payload: JobSurfacePayload,
    inputOp?: string,
  ): Promise<Record<string, unknown>> {
    const op = String(payload.op || 'list')
    const echoed = inputOp || op
    try {
      if (op === 'start') {
        const params = { ...payload }
        delete params.op
        delete params.inputOp
        delete params.surface
        const job = this.queue.submit(caller, params)
        return { ok: true, op: echoed, job }
      }
      if (op === 'status') {
        const job = this.queue.status(caller, String(payload.id || ''))
        return job ? { ok: true, op: echoed, job } : { ok: false, op: echoed, code: 'queue_unknown_job' }
      }
      if (op === 'wait')
        return {
          ok: true,
          op: echoed,
          ...(await this.queue.wait(
            caller,
            String(payload.id || ''),
            Number(payload.timeout_ms) || 120000,
          )),
        }
      if (op === 'collect')
        return {
          ok: true,
          op: echoed,
          ...this.queue.collect(
            caller,
            String(payload.id || ''),
            Number(payload.tail) || 4000,
          ),
        }
      if (op === 'cancel') {
        const result = (await this.queue.cancel(caller, String(payload.id || ''))) as Record<
          string,
          unknown
        >
        return { ok: true, op: echoed, ...result }
      }
      if (op === 'list')
        return {
          ok: true,
          op: echoed,
          jobs: this.queue.list(caller, {
            state: typeof payload.state === 'string' ? payload.state : undefined,
            kind: typeof payload.kind === 'string' ? payload.kind : undefined,
            owner: typeof payload.owner === 'string' ? payload.owner : undefined,
          }),
        }
      if (op === 'perf') return { ok: true, op: echoed, perf: this.queue.perf() }
      return {
        ok: false,
        op: echoed,
        code: 'queue_unknown_op',
        error: 'unknown queue op: ' + op,
        hint: 'use start, status, wait, collect, cancel, list, or perf',
      }
    } catch (e) {
      if (e && typeof e === 'object' && 'failure' in e) {
        return { op: echoed, ...failureResult(e as { failure: AvailabilityFailure }) }
      }
      return {
        ok: false,
        op: echoed,
        code: 'queue_handler_error',
        error: e instanceof Error ? e.message : String(e),
      }
    }
  }
}
