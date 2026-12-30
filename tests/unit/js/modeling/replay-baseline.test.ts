import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  taskSetContentHash,
  validateDecisionGate,
  validateTaskSet,
} from '../../../../scripts/modeling-replay-summary.mjs'

const fixtures = join(import.meta.dirname, '../../../fixtures/modeling')
const gate = JSON.parse(readFileSync(join(fixtures, 'replay-decision-gate.json'), 'utf8'))
const plan = JSON.parse(readFileSync(join(fixtures, 'replay-tasks.json'), 'utf8'))

describe('9.4 基线回放前的冻结输入核验', () => {
  it('将批准的门与协议指定的 1.0.1 任务集分别对照独立摘要', () => {
    const { contentHash } = validateDecisionGate(gate)
    expect(gate.version).toBe('1.0.0-proposed')
    expect(contentHash).toBe('c5afd5e7c5a25a0f5456a1a8141ea80caa48364249a16fe14f61eb454cb5735f')
    const validated = validateTaskSet(plan, gate)
    expect(validated.gate_content_sha256).toBe(contentHash)
    expect(validated.version).toBe('1.0.1')
    expect(taskSetContentHash(validated)).toBe(
      'eee1cf7288bac38091f5785c72e0321d484b0b77bb2f211273ae5343934a31e7',
    )
  })

  it('拒绝将候选定义用作重构前基线', () => {
    const swapped = { ...plan, baseline: plan.candidate }
    expect(() => validateTaskSet(swapped, gate)).toThrowError(
      expect.objectContaining({ code: 'TASK_SET_ARM_MISMATCH' }),
    )
  })

  it.each(['artifact_ref', 'summary'])('拒绝仅一项旧回答缺少 %s 的整组输入', (field) => {
    const incomplete = structuredClone(plan)
    incomplete.tasks.at(-1).old_baseline_answer[field] = '  '
    expect(() => validateTaskSet(incomplete, gate)).toThrowError(
      expect.objectContaining({ code: 'TASK_FIELD_MISSING' }),
    )
  })

  it('整组获准时仍拒绝单项缺少授权引用', () => {
    const incomplete = structuredClone(plan)
    delete incomplete.tasks.at(-1).authorization.ref
    expect(() => validateTaskSet(incomplete, gate)).toThrowError(
      expect.objectContaining({ code: 'TASK_NOT_AUTHORIZED' }),
    )
  })
})
