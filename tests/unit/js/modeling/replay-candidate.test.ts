import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  taskSetContentHash,
  validateTaskSet,
} from '../../../../scripts/modeling-replay-summary.mjs'

const fixtures = join(import.meta.dirname, '../../../fixtures/modeling')
const gate = JSON.parse(readFileSync(join(fixtures, 'replay-decision-gate.json'), 'utf8'))
const plan = JSON.parse(readFileSync(join(fixtures, 'replay-tasks.json'), 'utf8'))

describe('9.5 候选与基线共用的配对计划', () => {
  it.each([
    ['缺失', undefined],
    ['沿用基线', plan.baseline],
  ])('拒绝候选定义%s', (_, candidate) => {
    expect(() => validateTaskSet({ ...plan, candidate }, gate)).toThrowError(
      expect.objectContaining({ code: 'TASK_SET_ARM_MISMATCH' }),
    )
  })

  it('同类任务数量不变也不能重复一题替换另一题', () => {
    const duplicate = structuredClone(plan)
    duplicate.tasks[1].id = duplicate.tasks[0].id
    expect(() => validateTaskSet(duplicate, gate)).toThrowError(
      expect.objectContaining({ code: 'DUPLICATE_TASK_ID' }),
    )
  })

  it.each(['dsh-web', 'dsh-desktop'])('拒绝同时指定且排除 %s 的矛盾配对', (end) => {
    const contradictory = structuredClone(plan)
    contradictory.tasks[0].exclusions = { [end]: 'synthetic exclusion' }
    expect(() => validateTaskSet(contradictory, gate)).toThrowError(
      expect.objectContaining({ code: 'TASK_INVALID' }),
    )
  })

  it.each(['dsh-web', 'dsh-desktop'])('另一端版本齐备也不能补齐 %s 的空版本', (end) => {
    const incomplete = structuredClone(plan)
    incomplete.environment_contract.host_versions[end] = ' '
    expect(() => validateTaskSet(incomplete, gate)).toThrowError(
      expect.objectContaining({ code: 'ENVIRONMENT_CONTRACT_INVALID' }),
    )
  })

  it('工具总数相同也不能重复一个工具挤掉另一个', () => {
    const duplicate = structuredClone(plan)
    const tools = duplicate.environment_contract.tool_names
    tools[1] = tools[0]
    expect(() => validateTaskSet(duplicate, gate)).toThrowError(
      expect.objectContaining({ code: 'ENVIRONMENT_CONTRACT_INVALID' }),
    )
  })

  it('候选单独增加预览预算或缩减样本会改变基线任务集摘要', () => {
    const hash = taskSetContentHash(validateTaskSet(plan, gate))
    const morePreviews = structuredClone(plan)
    morePreviews.environment_contract.budget.max_full_frame_previews += 1
    expect(taskSetContentHash(morePreviews)).not.toBe(hash)
    expect(taskSetContentHash({ ...plan, tasks: plan.tasks.slice(1) })).not.toBe(hash)
  })
})
