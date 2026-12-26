import { describe, expect, it } from 'vitest'
import { validate, type FramePlan } from '../../../src/tools/see/validate.js'

function expectFullFrame(args: Record<string, unknown>): FramePlan {
  const plan = validate(args)
  expect(plan).toMatchObject({ kind: 'frame', viewpoint: 'viewport', full: true })
  return plan as FramePlan
}

describe('blender_see full-window area validation', () => {
  it('leaves area undefined when omitted or null so captureFull grabs the whole window', () => {
    expect(expectFullFrame({ full: true }).area).toBeUndefined()
    expect(expectFullFrame({ full: true, area: null }).area).toBeUndefined()
  })

  it('keeps explicit numeric area indices including 0', () => {
    expect(expectFullFrame({ full: true, area: 0 }).area).toBe(0)
    expect(expectFullFrame({ full: true, area: 2 }).area).toBe(2)
  })
})
