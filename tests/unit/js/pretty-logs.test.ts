import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = process.cwd()
const script = path.join(root, 'scripts', 'pretty-logs.mjs')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  scripts?: Record<string, string>
}
const dirs: string[] = []
afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()!
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup errors
    }
  }
})

function run(args: string[], input?: string) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
    timeout: 20000,
  })
}

describe('pretty-logs development viewer', () => {
  it('pins pino-pretty in devDependencies only and exact runtime deps', () => {
    expect(pkg.devDependencies?.['pino-pretty']).toBe('13.2.0')
    expect(pkg.dependencies?.['pino-pretty']).toBeUndefined()
    expect(pkg.dependencies?.['@napi-rs/keyring']).toBe('2.1.3')
    expect(pkg.dependencies?.pino).toBe('10.4.0')
    expect(pkg.dependencies?.['pino-roll']).toBe('4.0.0')
    expect(pkg.scripts?.['logs:pretty']).toBe('node scripts/pretty-logs.mjs')
    expect(pkg.scripts).toBeTruthy()
  })

  it('formats a JSONL fixture to human-readable output without changing source bytes', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dsh-pretty-'))
    dirs.push(dir)
    const file = path.join(dir, 'sample.log')
    const lines = [
      JSON.stringify({
        ts: '2026-12-28T00:00:00.000Z',
        level: 'info',
        event: 'gateway_started',
        service: 'gateway',
        pid: 42,
        port: 29877,
      }),
      JSON.stringify({
        ts: '2026-12-28T00:00:01.000Z',
        level: 'error',
        event: 'addon_request_failed',
        service: 'gateway',
        pid: 42,
        requestId: 'req-abc',
        errorCode: 'addon_timeout',
      }),
    ]
    const source = lines.join('\n') + '\n'
    writeFileSync(file, source, 'utf8')
    const res = run([file])
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('gateway_started')
    expect(res.stdout).toContain('addon_request_failed')
    expect(res.stdout).toMatch(/2026-12-28|00:00:00/)
    expect(res.stdout).toMatch(/INFO|info/)
    expect(res.stdout).not.toContain('"event":"gateway_started"')
    expect(readFileSync(file, 'utf8')).toBe(source)
  })

  it('reads stdin when no file is passed', () => {
    const line = JSON.stringify({
      ts: '2026-12-28T00:00:02.000Z',
      level: 'warn',
      event: 'stdin_event',
      service: 'host',
      pid: 7,
    })
    const res = run([], line + '\n')
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('stdin_event')
    expect(res.stdout).toMatch(/WARN|warn/)
  })

  it('supports --help with exit 0', () => {
    const res = run(['--help'])
    expect(res.status).toBe(0)
    expect(res.stdout + res.stderr).toContain('pretty-logs')
    expect(res.stdout + res.stderr).toContain('logs:pretty')
  })

  it('exits non-zero with a reason when the file is missing or unreadable', () => {
    const res = run(['does-not-exist-observability.jsonl'])
    expect(res.status).not.toBe(0)
    expect(res.stderr + res.stdout).toMatch(/not found|不存在|ENOENT|unreadable|读取/i)
  })

  it('script is read-only and has no network imports', () => {
    const source = readFileSync(script, 'utf8')
    expect(source).not.toMatch(/node:(?:http|https|http2|net|dgram|tls)|fetch\s*\(|XMLHttpRequest/)
    expect(source).not.toMatch(/writeFile|appendFile|createWriteStream|rename|unlink/)
  })
})
