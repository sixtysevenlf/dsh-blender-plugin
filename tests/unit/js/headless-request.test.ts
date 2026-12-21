import { describe, expect, it } from 'vitest'
import {
  HeadlessRequestError,
  normalizeHeadlessRequest,
  tokenizeCommandArgs,
} from '../../../runtime/execution/headless/request.js'

describe('canonical headless request', () => {
  it('normalizes snake_case public inputs and idempotently keeps camelCase legacy inputs', () => {
    const publicOpts = normalizeHeadlessRequest({
      kind: 'headless',
      script_file: 'a b.py',
      out_json: 'r.json',
      include_noise: true,
      factory_startup: false,
      timeout_ms: 12345,
      run_id: 'run-7',
      hard_exit: false,
      workdir: 'temp/w',
      args: '--probe "two words"',
      expect: '{"minNewObjects":1}',
      shots: '[{"name":"iso"}]',
      env: '{"PROBE":"v1"}',
      gpu: false,
      caller: { x: 1 },
    })
    const legacy = normalizeHeadlessRequest({
      scriptFile: 'a b.py',
      outJson: 'r.json',
      includeNoise: true,
      factoryStartup: false,
      timeoutMs: 12345,
      runId: 'run-7',
      hardExit: false,
      workdir: 'temp/w',
      args: ['--probe', 'two words'],
      expect: { minNewObjects: 1 },
      shots: [{ name: 'iso' }],
      env: { PROBE: 'v1' },
      gpu: false,
    })
    expect(publicOpts).toEqual(legacy)
    expect(publicOpts.kind).toBeUndefined()
    expect(publicOpts.caller).toBeUndefined()
    expect(publicOpts.args).toEqual(['--probe', 'two words'])
    expect(publicOpts.expect).toEqual({ minNewObjects: 1 })
    expect(publicOpts.shots).toEqual([{ name: 'iso' }])
    expect(publicOpts.env).toEqual({ PROBE: 'v1' })
  })
  it('tokenizes documented command-line strings without splitting quotes', () => {
    expect(tokenizeCommandArgs('--probe "two words" --x \'a b\' plain')).toEqual([
      '--probe',
      'two words',
      '--x',
      'a b',
      'plain',
    ])
    expect(tokenizeCommandArgs('')).toEqual([])
    expect(tokenizeCommandArgs('""')).toEqual([''])
    expect(() => tokenizeCommandArgs('--bad "unterminated')).toThrow(HeadlessRequestError)
  })
  it('rejects invalid shapes with invalid_params before spawn', () => {
    for (const raw of [
      { args: {} },
      { args: 7 },
      { timeout_ms: 'soon' },
      { hard_exit: 'no' },
      { env: '[1,2]' },
      { expect: '[]' },
      { shots: '42' },
      { gpu: {} },
    ]) {
      expect(() => normalizeHeadlessRequest(raw as Record<string, unknown>)).toThrowError(/./)
      try {
        normalizeHeadlessRequest(raw as Record<string, unknown>)
      } catch (e) {
        expect((e as HeadlessRequestError).code).toBe('invalid_params')
      }
    }
    expect(normalizeHeadlessRequest({ args: undefined }).args).toEqual([])
  })
})
