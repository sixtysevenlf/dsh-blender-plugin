/**
 * alpha-2c 2.1: the job model is one exhaustive, pure transition table.
 */
import { describe, expect, it } from 'vitest'
import {
  JOB_STATES,
  TERMINAL_STATES,
  TRANSITION_TABLE,
  canTransition,
  isTerminalState,
  transition,
} from '../../../runtime/services/jobs/model.js'
import type { JobRecord, JobState } from '../../../runtime/services/jobs/model.js'

const LEGAL: ReadonlyArray<readonly [JobState, JobState]> = [
  ['queued', 'assigned'],
  ['queued', 'canceled'],
  ['assigned', 'running'],
  ['assigned', 'failed'],
  ['assigned', 'canceled'],
  ['running', 'completed'],
  ['running', 'failed'],
  ['running', 'canceled'],
]

function record(over: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job-1',
    kind: 'headless',
    params: { kind: 'headless' },
    state: 'queued',
    priority: 0,
    slot: null,
    owner: { hostId: 'h', dshSessionId: 'd', agentId: 'a' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: null,
    startedAt: null,
    finishedAt: null,
    pid: null,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
    ...over,
  }
}

describe('job state machine', () => {
  it('declares exactly the eight legal edges and no others', () => {
    const declared: Array<[JobState, JobState]> = []
    for (const from of JOB_STATES)
      for (const to of TRANSITION_TABLE[from]) declared.push([from, to])
    expect(declared.sort()).toEqual([...LEGAL].sort())
    for (const from of JOB_STATES) {
      for (const to of JOB_STATES) {
        expect(canTransition(from, to), from + ' -> ' + to).toBe(
          TRANSITION_TABLE[from].includes(to),
        )
      }
    }
  })

  it('applies every legal edge and appends exactly one event', () => {
    for (const [from, to] of LEGAL) {
      const base = record({ state: from, events: [] })
      const result = transition(base, to, { reason: 'test edge' }, { at: 50 })
      expect(result, from + ' -> ' + to).not.toBeNull()
      expect(result!.record.state).toBe(to)
      expect(result!.record.updatedAt).toBe(50)
      expect(result!.event).toEqual({
        at: 50,
        from,
        to,
        slot: base.slot,
        pid: base.pid,
        reason: 'test edge',
      })
      // Purity: the input is unchanged and owns no new event.
      expect(base.state).toBe(from)
      expect(base.updatedAt).toBe(1)
      expect(base.events).toEqual([])
    }
  })

  it('rejects every edge outside the table', () => {
    for (const from of JOB_STATES) {
      for (const to of JOB_STATES) {
        if (TRANSITION_TABLE[from].includes(to)) continue
        expect(transition(record({ state: from }), to, { reason: 'nope' }, { at: 2 })).toBeNull()
      }
    }
  })

  it('absorbs writes after a terminal state', () => {
    for (const terminal of TERMINAL_STATES) {
      expect(isTerminalState(terminal)).toBe(true)
      for (const to of JOB_STATES) {
        expect(
          transition(record({ state: terminal }), to, { reason: 'late' }, { at: 3 }),
          terminal + ' -> ' + to,
        ).toBeNull()
      }
    }
    expect(isTerminalState('running')).toBe(false)
  })

  it('uses meta slot/pid, including explicit clears', () => {
    const base = record({ state: 'running', slot: 'gpu', pid: 77 })
    const moved = transition(
      base,
      'completed',
      { reason: 'done', slot: null, pid: null },
      { at: 9 },
    )
    expect(moved?.record.slot).toBeNull()
    expect(moved?.record.pid).toBeNull()
    expect(moved?.event.slot).toBeNull()
    expect(moved?.event.pid).toBeNull()
  })

  it('restore is only assigned/running -> failed and clears slot/pid/tempDir', () => {
    const assigned = record({ state: 'assigned', slot: 'gpu', pid: 10, tempDir: 'C:/tmp/stage' })
    const restored = transition(
      assigned,
      'failed',
      { reason: 'ignored' },
      { at: 20, restore: 'gateway_restart' },
    )
    expect(restored?.record).toMatchObject({
      state: 'failed',
      slot: null,
      pid: null,
      tempDir: null,
      updatedAt: 20,
    })
    expect(restored?.event.reason).toBe('gateway_restart')
    expect(restored?.event.slot).toBeNull()
    expect(restored?.event.pid).toBeNull()
    // The input still carries its live-looking fields.
    expect(assigned.slot).toBe('gpu')
    expect(assigned.tempDir).toBe('C:/tmp/stage')

    const running = record({ state: 'running', slot: 'cpu', pid: 11, tempDir: 'stage' })
    expect(
      transition(running, 'failed', { reason: 'ignored' }, { at: 21, restore: 'gateway_restart' })
        ?.record.tempDir,
    ).toBeNull()
  })

  it('restore cannot take an edge the table does not allow', () => {
    const ctx = { at: 1, restore: 'gateway_restart' as const }
    expect(transition(record({ state: 'assigned' }), 'completed', { reason: 'x' }, ctx)).toBeNull()
    expect(transition(record({ state: 'queued' }), 'failed', { reason: 'x' }, ctx)).toBeNull()
    expect(transition(record({ state: 'running' }), 'canceled', { reason: 'x' }, ctx)).toBeNull()
    expect(transition(record({ state: 'completed' }), 'failed', { reason: 'x' }, ctx)).toBeNull()
  })
})
