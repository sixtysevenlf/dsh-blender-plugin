import { describe, expect, it } from 'vitest'
import { parseWinProcessLookup } from '../../../shared/platform/win-proc.js'

const WINDOWS_RECORD = {
  ProcessId: 4242,
  ParentProcessId: 4000,
  CommandLine:
    '"DeepSeek Harness.exe" C:\\profile\\node_modules\\dsh-blender-plugin\\lib\\runtime\\server.js --port 29877',
  ExecutablePath: 'D:\\apps\\DeepSeek Harness.exe',
  startedAt: '2026-12-30T17:38:57.7152300Z',
}

describe('parseWinProcessLookup (CIM process identity)', () => {
  it('returns a found identity with raw command line, executable and normalized start epoch', () => {
    expect(parseWinProcessLookup(JSON.stringify(WINDOWS_RECORD))).toEqual({
      state: 'found',
      info: {
        pid: 4242,
        parentPid: 4000,
        commandLine: WINDOWS_RECORD.CommandLine,
        executablePath: WINDOWS_RECORD.ExecutablePath,
        startedAt: Date.parse('2026-12-30T17:38:57.715Z'),
      },
    })
  })

  it('treats empty successful output as the process being absent', () => {
    expect(parseWinProcessLookup('')).toEqual({ state: 'absent' })
    expect(parseWinProcessLookup('  \r\n ')).toEqual({ state: 'absent' })
  })

  it('distinguishes unknown or malformed output from absence', () => {
    for (const text of [
      'not-json',
      '[]',
      '{}',
      JSON.stringify({ ...WINDOWS_RECORD, ProcessId: 0 }),
    ]) {
      expect(parseWinProcessLookup(text)).toMatchObject({ state: 'unknown' })
    }
  })

  it('keeps a found process with unavailable optional metadata instead of dropping it', () => {
    const result = parseWinProcessLookup(
      JSON.stringify({
        ProcessId: 9,
        ParentProcessId: null,
        CommandLine: null,
        ExecutablePath: null,
        startedAt: null,
      }),
    )
    expect(result).toEqual({
      state: 'found',
      info: { pid: 9, parentPid: null, commandLine: '', executablePath: '', startedAt: null },
    })
  })
})
