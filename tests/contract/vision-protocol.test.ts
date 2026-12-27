import { describe, expect, it } from 'vitest'
import {
  ALL_OPS,
  BUILTIN_OPS,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  REQUEST_TIMEOUT_MS,
  STAGES,
  VISION_ERROR_CODES,
  VISION_OPS,
} from '../../runtime/vision/protocol.generated.js'

import sourceJson from '../../contracts/source/vision.json'

const source = sourceJson as {
  version: number
  frame: { maxBytes: number }
  timeouts: { requestMs: number }
  stages: string[]
  builtinOps: string[]
  visionOps: string[]
  errorCodes: string[]
}

describe('vision protocol projection', () => {
  it('renders the TypeScript constants from the single source', () => {
    expect(PROTOCOL_VERSION).toBe(source.version)
    expect(MAX_FRAME_BYTES).toBe(source.frame.maxBytes)
    expect(REQUEST_TIMEOUT_MS).toBe(source.timeouts.requestMs)
    expect([...STAGES]).toEqual(source.stages)
    expect([...BUILTIN_OPS]).toEqual(source.builtinOps)
    expect([...VISION_OPS]).toEqual(source.visionOps)
    expect([...ALL_OPS]).toEqual([...source.builtinOps, ...source.visionOps])
    expect([...VISION_ERROR_CODES]).toEqual(source.errorCodes)
  })

  it('declares vision_infer in the single vision protocol source', () => {
    expect(source.visionOps).toContain('infer')
    expect([...VISION_OPS]).toContain('infer')
  })
})
