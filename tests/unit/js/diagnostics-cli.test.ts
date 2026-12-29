import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { main } from '../../../runtime/diagnostics/cli.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..', '..', '..')
const CLI = path.join(ROOT, 'lib', 'runtime', 'diagnostics', 'cli.js')
const LIMITS = {
  collectPerFileMaxBytes: 1048576,
  collectTotalMaxBytes: 10485760,
  summaryTailEvents: 50,
  summaryTailBytes: 65536,
  rawTailBytes: 65536,
}

const roots: string[] = []
afterEach(() => {
  while (roots.length) {
    try {
      fs.rmSync(roots.pop()!, { recursive: true, force: true })
    } catch {
      /* best-effort temp cleanup */
    }
  }
})

function tempDir(prefix = 'dsh-diag-cli-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function baseEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('DSH_BLENDER_') || key === 'DSH_HOME') continue
    env[key] = value
  }
  // Never read the developer's real ~/.dsh shared addon logs from a unit test.
  return { ...env, DSH_BLENDER_SHARED_HOME: tempDir('dsh-diag-cli-shared-'), ...overrides }
}

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
}

function writeJsonl(file: string, rows: Array<Record<string, unknown>>): void {
  writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''))
}

interface RunResult {
  status: number | null
  stdout: string
  stderr: string
}

function runCliInProcess(
  args: string[],
  options: { env?: Record<string, string>; cwd?: string } = {},
): RunResult {
  let stdout = ''
  let stderr = ''
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')
    return true
  }) as never)
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')
    return true
  }) as never)
  try {
    const status = main(args, {
      env: baseEnv(options.env),
      cwd: options.cwd ?? ROOT,
      homedir: os.homedir(),
    })
    return { status, stdout, stderr }
  } finally {
    outSpy.mockRestore()
    errSpy.mockRestore()
  }
}

function runCli(
  args: string[],
  options: { env?: Record<string, string>; extraNodeArgs?: string[]; cwd?: string } = {},
): RunResult {
  if (options.extraNodeArgs) {
    const r = spawnSync(process.execPath, [...options.extraNodeArgs, CLI, ...args], {
      cwd: options.cwd ?? ROOT,
      encoding: 'utf8',
      env: baseEnv(options.env),
      timeout: 30000,
    })
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
  }
  return runCliInProcess(args, options)
}

function event(
  ts: string,
  service: string,
  level: string,
  name: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return { ts, level, event: name, service, pid: 4242, ...fields }
}

describe('diagnostics CLI', () => {
  it('prints help with commands/options/limits/exit codes', () => {
    const r = runCli(['--help'])
    expect(r.status).toBe(0)
    const out = r.stdout
    expect(out).toContain('summary')
    expect(out).toContain('trace')
    expect(out).toContain('collect')
    expect(out).toContain('--home')
    expect(out).toContain('--out')
    expect(out).toContain('--json')
    expect(out).toContain('--limit')
    expect(out).toContain('--help')
    expect(out).toMatch(/exit codes?:?\s*0/i)
    expect(out).toContain('1048576')
    expect(out).toContain('10485760')
    expect(out).toContain('65536')
  })

  it('summarizes an offline profile home without a running Gateway', () => {
    const home = tempDir()
    const json = runCli(['summary', '--home', home, '--json'])
    expect(json.status, json.stderr).toBe(0)
    const parsed = JSON.parse(json.stdout) as Record<string, any>
    expect(parsed.command).toBe('summary')
    expect(parsed.offline).toBe(true)
    expect(String(parsed.offlineNotice)).toMatch(/离线/)
    expect(String(parsed.offlineNotice)).toMatch(/实时健康/)
    expect(parsed.paths.hostLogDir).toContain(path.join(home, 'logs', 'host'))
    expect(parsed.paths.gatewayLogDir).toContain(path.join(home, 'logs', 'gateway'))
    expect(parsed.paths.bootstrapDir).toContain(path.join(home, 'logs', 'bootstrap'))
    expect(parsed.paths.addonLogBaseDir).toContain(path.join('runtime', 'logs', 'addon'))
    expect(parsed.paths.queueDir).toContain(path.join(home, 'queue'))
    expect(parsed.queue.available).toBe(false)
    expect(Array.isArray(parsed.notes)).toBe(true)
    expect(parsed.notes.join('\n')).toMatch(/缺失|missing/i)

    const human = runCli(['summary', '--home', home])
    expect(human.status, human.stderr).toBe(0)
    expect(human.stdout).toContain('离线')
    expect(human.stdout).toContain(path.join(home, 'logs', 'host'))
    expect(human.stdout).toMatch(/queue/i)
  })

  it('separates raw bootstrap/emergency text from structured warn/error stats', () => {
    const home = tempDir()
    writeJsonl(path.join(home, 'logs', 'host', 'host.1.log'), [
      event('2026-12-29T01:00:00.000Z', 'host', 'info', 'host_started', { port: 29877 }),
      event('2026-12-29T01:00:01.000Z', 'host', 'error', 'host_rpc_registration_failed', {
        channel: '/dsh-blender-runtime',
        stage: 'resolve',
        errorName: 'Error',
        message: 'runtime module missing',
      }),
    ])
    writeJsonl(path.join(home, 'logs', 'gateway', 'gateway.3.log'), [
      event('2026-12-29T01:00:02.000Z', 'gateway', 'warn', 'http_request_completed', {
        requestId: 'req-gw-1',
        status: 404,
        outcome: 'http_error',
      }),
    ])
    const bootstrapFile = path.join(home, 'logs', 'bootstrap', 'gateway-bootstrap.log')
    writeFile(
      bootstrapFile,
      [
        '--- [2026-12-28T23:00:00.000Z] host pid=1 port=29877 gateway bootstrap ---',
        'FATAL previous run: Address already in use (EADDRINUSE) PREVIOUS_RUN_CAUSE',
        '--- [2026-12-29T01:00:00.000Z] host pid=2 port=29877 gateway bootstrap ---',
        'FATAL current run: EACCES CURRENT_RUN_CAUSE',
        'level=error event=bogus_raw_should_not_count',
      ].join('\n') + '\n',
    )
    writeFile(
      path.join(home, 'logs', 'bootstrap', 'gateway-emergency.log'),
      'GATEWAY_EMERGENCY_MARKER listen EADDRINUSE\n',
    )
    writeFile(
      path.join(home, 'logs', 'bootstrap', 'host-emergency.log'),
      'HOST_EMERGENCY_MARKER fatal host startup\n',
    )

    const json = runCli(['summary', '--home', home, '--json'])
    expect(json.status, json.stderr).toBe(0)
    const parsed = JSON.parse(json.stdout) as Record<string, any>
    const bootstrap = parsed.bootstrap as Array<Record<string, any>>
    expect(bootstrap.length).toBe(3)
    const gw = bootstrap.find((b) => b.relativePath === 'gateway-bootstrap.log')
    expect(gw).toBeTruthy()
    expect(gw!.format).toBe('raw')
    expect(gw!.unparsed).toBe(true)
    expect(String(gw!.tail)).toContain('PREVIOUS_RUN_CAUSE')
    expect(String(gw!.tail)).toContain('CURRENT_RUN_CAUSE')
    expect(bootstrap.some((b) => String(b.tail).includes('GATEWAY_EMERGENCY_MARKER'))).toBe(true)
    expect(bootstrap.some((b) => String(b.tail).includes('HOST_EMERGENCY_MARKER'))).toBe(true)

    expect(parsed.structuredCounts.error).toBe(1)
    expect(parsed.structuredCounts.warn).toBe(1)
    const events = (parsed.recentProblems as Array<Record<string, any>>).map((e) => e.event)
    expect(events).toContain('host_rpc_registration_failed')
    expect(events).toContain('http_request_completed')
    expect(events).not.toContain('bogus_raw_should_not_count')
    expect(JSON.stringify(parsed.recentProblems)).not.toContain('FATAL previous run')

    const human = runCli(['summary', '--home', home])
    expect(human.status, human.stderr).toBe(0)
    expect(human.stdout).toMatch(/raw/i)
    expect(human.stdout).toMatch(/unparsed/i)
    expect(human.stdout).toContain('PREVIOUS_RUN_CAUSE')
    expect(human.stdout).toContain('host_rpc_registration_failed')
  })

  it('recursively discovers addon instance logs, ignores locks, and reports relative paths', () => {
    const home = tempDir()
    const addonBase = path.join(tempDir(), 'addon-logs')
    const instDir = path.join(addonBase, 'inst-abc')
    writeJsonl(path.join(instDir, 'addon-123.log'), [
      event('2026-12-29T02:00:02.000Z', 'addon', 'info', 'gateway_connected', {
        instanceId: 'inst-abc',
        requestId: 'r-addon-1',
      }),
    ])
    writeJsonl(path.join(instDir, 'addon-123.log.1'), [
      event('2026-12-29T02:00:01.000Z', 'addon', 'error', 'command_failed', {
        instanceId: 'inst-abc',
        requestId: 'r-addon-1',
        errorCode: 'internal_error',
      }),
    ])
    writeFile(
      path.join(instDir, 'addon-123.lock'),
      JSON.stringify(
        event('2026-12-29T02:00:03.000Z', 'addon', 'error', 'LOCK_FAKE_EVENT', {
          requestId: 'r-addon-1',
          secret: 'LOCK_SECRET_VALUE',
        }),
      ) + '\n',
    )
    writeFile(path.join(instDir, 'notes.txt'), 'LOCK_SECRET_VALUE\n')
    const env = { DSH_BLENDER_ADDON_LOG_DIR: addonBase }

    const summary = runCli(['summary', '--home', home, '--json'], { env })
    expect(summary.status, summary.stderr).toBe(0)
    const parsed = JSON.parse(summary.stdout) as Record<string, any>
    const addonSource = (parsed.sources as Array<Record<string, any>>).find(
      (s) => s.kind === 'addon',
    )
    expect(addonSource).toBeTruthy()
    expect(addonSource!.path).toBe(addonBase)
    const rels = (addonSource!.files as Array<Record<string, any>>).map((f) => f.relativePath)
    expect(rels).toContain('inst-abc/addon-123.log')
    expect(rels).toContain('inst-abc/addon-123.log.1')
    expect(rels.some((r) => r.includes('.lock'))).toBe(false)
    expect(JSON.stringify(parsed)).not.toContain('LOCK_SECRET_VALUE')
    expect(JSON.stringify(parsed)).not.toContain('LOCK_FAKE_EVENT')

    const human = runCli(['summary', '--home', home], { env })
    expect(human.status, human.stderr).toBe(0)
    expect(human.stdout).toContain('inst-abc/addon-123.log')
    expect(human.stdout).not.toContain('LOCK_FAKE_EVENT')

    const trace = runCli(['trace', 'r-addon-1', '--home', home, '--json'], { env })
    expect(trace.status, trace.stderr).toBe(0)
    const t = JSON.parse(trace.stdout) as Record<string, any>
    const traceEvents = t.events as Array<Record<string, any>>
    expect(traceEvents.length).toBe(2)
    expect(traceEvents.map((e) => e.event)).toEqual(['command_failed', 'gateway_connected'])
    expect(traceEvents.every((e) => e.service === 'addon')).toBe(true)
    expect(JSON.stringify(t)).not.toContain('LOCK_FAKE_EVENT')
  })

  it('keeps summary structured problems and bootstrap raw tails bounded', () => {
    const home = tempDir()
    const hostRows: Array<Record<string, unknown>> = []
    hostRows.push(
      event('2026-12-29T00:00:00.000Z', 'host', 'warn', 'OLD_WARN_BEYOND_TAIL', {
        message: 'old gap',
      }),
    )
    for (let i = 0; i < 90; i++) {
      hostRows.push(
        event(
          new Date(Date.parse('2026-12-29T01:00:00.000Z') + i * 1000).toISOString(),
          'host',
          i % 10 === 9 ? 'error' : 'warn',
          `RECENT_WARN_${String(i).padStart(2, '0')}`,
          { requestId: `req-tail-${i}`, message: 'x'.repeat(800) },
        ),
      )
    }
    writeJsonl(path.join(home, 'logs', 'host', 'host.1.log'), hostRows)

    const rawPrefix = 'OLD_RAW_PREFIX\n'
    const rawTail = 'RAW_TAIL_MARKER password=hunter2\n'
    const padding = 'z'.repeat(LIMITS.rawTailBytes + 2048)
    writeFile(
      path.join(home, 'logs', 'bootstrap', 'gateway-emergency.log'),
      rawPrefix + padding + rawTail,
    )

    const r = runCli(['summary', '--home', home, '--json'])
    expect(r.status, r.stderr).toBe(0)
    const parsed = JSON.parse(r.stdout) as Record<string, any>
    const recent = parsed.recentProblems as Array<Record<string, any>>
    expect(recent.length).toBe(LIMITS.summaryTailEvents)
    expect(recent[0].event).toBe('RECENT_WARN_89')
    expect(JSON.stringify(recent)).not.toContain('OLD_WARN_BEYOND_TAIL')
    const hostSource = (parsed.sources as Array<Record<string, any>>).find(
      (s) => s.kind === 'host',
    )!
    expect(hostSource.bytesIncluded).toBeLessThanOrEqual(LIMITS.summaryTailBytes)
    expect(hostSource.truncated).toBe(true)
    const bootstrap = (parsed.bootstrap as Array<Record<string, any>>).find(
      (b) => b.relativePath === 'gateway-emergency.log',
    )!
    expect(bootstrap.bytesIncluded).toBeLessThanOrEqual(LIMITS.rawTailBytes)
    expect(bootstrap.originalBytes).toBeGreaterThan(LIMITS.rawTailBytes)
    expect(bootstrap.truncated).toBe(true)
    expect(String(bootstrap.tail)).toContain('RAW_TAIL_MARKER')
    expect(String(bootstrap.tail)).not.toContain('OLD_RAW_PREFIX')
    expect(String(bootstrap.tail)).not.toContain('hunter2')
    expect(String(bootstrap.tail)).toContain('[REDACTED]')
  })

  it('traces requestId across Host/Gateway/addon/job/trajectory with independent attempts', () => {
    const home = tempDir()
    const addonBase = path.join(tempDir(), 'addon-logs')
    const t0 = '2026-12-29T03:00:00.000Z'
    writeJsonl(path.join(home, 'logs', 'host', 'host.1.log'), [
      event(t0, 'host', 'info', 'host_rpc_completed', {
        requestId: 'req-rpc-1',
        endpoint: 'web',
        op: 'fetch',
        outcome: 'success',
        durationMs: 12,
      }),
      event('2026-12-29T03:00:00.100Z', 'host', 'error', 'host_ui_error', {
        requestId: 'req-rpc-1',
        source: 'web-ui',
        message: 'web panel failed',
      }),
      event('2026-12-29T03:00:00.200Z', 'host', 'error', 'host_ui_error', {
        requestId: 'ui-local-1',
        source: 'web-ui',
        message: 'local render error',
      }),
      event('2026-12-29T03:00:02.000Z', 'host', 'error', 'tool_failed', {
        requestId: 'req-attempt-2',
        errorCode: 'internal_error',
        outcome: 'failure',
        evidence: {
          requestId: 'req-attempt-2',
          attemptRequestIds: ['req-attempt-1', 'req-attempt-2'],
        },
      }),
      event('2026-12-29T03:00:02.100Z', 'host', 'error', 'host_rpc_registration_failed', {
        channel: '/dsh-blender-runtime',
        stage: 'register',
        errorName: 'Error',
        message: 'REGFailed_MARKER',
      }),
    ])
    const gwRows = [
      event('2026-12-29T03:00:01.000Z', 'gateway', 'info', 'http_request_completed', {
        requestId: 'req-attempt-1',
        instanceId: 'inst-1',
        method: 'POST',
        route: 'plan',
        status: 200,
        outcome: 'success',
        durationMs: 15,
      }),
      event('2026-12-29T03:00:02.050Z', 'gateway', 'warn', 'http_request_completed', {
        requestId: 'req-attempt-2',
        method: 'POST',
        route: 'plan',
        status: 500,
        outcome: 'http_error',
        durationMs: 25,
        errorCode: 'internal_error',
      }),
      event('2026-12-29T03:00:02.060Z', 'gateway', 'error', 'addon_request_failed', {
        requestId: 'req-attempt-2',
        addonRequestId: 'addon-attempt-2',
        instanceId: 'inst-1',
        jobId: 'job-1',
        code: 'addon_timeout',
        stage: 'transport',
      }),
    ]
    writeJsonl(path.join(home, 'logs', 'gateway', 'gateway.1.log'), gwRows)
    // Rotated duplicate line must be deduped in the timeline.
    writeJsonl(path.join(home, 'logs', 'gateway', 'gateway.2.log'), [gwRows[1]])
    writeJsonl(path.join(addonBase, 'inst-1', 'addon-123.log'), [
      event('2026-12-29T03:00:02.070Z', 'addon', 'error', 'command_failed', {
        requestId: 'addon-attempt-2',
        addonRequestId: 'addon-attempt-2',
        instanceId: 'inst-1',
        jobId: 'job-1',
        errorCode: 'internal_error',
      }),
    ])
    writeFile(
      path.join(addonBase, 'inst-1', 'addon-123.lock'),
      JSON.stringify({ event: 'LOCK_TRACE_FAKE', requestId: 'req-attempt-2' }) + '\n',
    )
    writeJsonl(path.join(home, 'queue', 'events.jsonl'), [
      {
        type: 'job_submitted',
        jobId: 'job-1',
        kind: 'render',
        state: 'queued',
        at: Date.parse('2026-12-29T03:00:01.500Z'),
        requestId: 'req-attempt-2',
      },
      {
        type: 'job_finished',
        jobId: 'job-1',
        kind: 'render',
        state: 'failed',
        outcome: 'failed',
        errorCode: 'job_execution_failed',
        durationMs: 500,
        at: Date.parse('2026-12-29T03:00:02.200Z'),
        requestId: 'req-attempt-2',
      },
    ])
    writeFile(
      path.join(home, 'queue', 'queue.json'),
      JSON.stringify({
        schema: 2,
        jobs: [
          {
            id: 'job-1',
            kind: 'render',
            state: 'failed',
            params: {},
            priority: 0,
            slot: null,
            owner: { dshSessionId: 's1' },
            createdAt: Date.parse('2026-12-29T03:00:01.400Z'),
            updatedAt: Date.parse('2026-12-29T03:00:02.200Z'),
            finishedAt: Date.parse('2026-12-29T03:00:02.200Z'),
            trace: { requestId: 'req-attempt-2', submittedAt: 1 },
            error: { code: 'job_execution_failed', root_cause: 'worker exited' },
            events: [],
            logs: { stdout: '', stderr: '' },
          },
        ],
      }),
    )
    writeJsonl(path.join(home, 'trajectory', 'blender_rt-20261229.jsonl'), [
      {
        t: '2026-12-29T03:00:02.250Z',
        route: 'plan',
        op: 'render',
        ms: 120,
        ok: false,
        err: 'plan failed',
        requestId: 'req-attempt-2',
        jobId: 'job-1',
        args_head: 'secret=Bearer abc',
      },
    ])
    writeFile(
      path.join(home, 'logs', 'bootstrap', 'gateway-bootstrap.log'),
      'RAW_BOOTSTRAP_TEXT req-attempt-2\n',
    )
    const env = { DSH_BLENDER_ADDON_LOG_DIR: addonBase }

    const rpc = JSON.parse(
      runCli(['trace', 'req-rpc-1', '--home', home, '--json'], { env }).stdout,
    ) as Record<string, any>
    expect(rpc.events.map((e: any) => e.event)).toEqual(['host_rpc_completed', 'host_ui_error'])
    expect(rpc.events.every((e: any) => e.requestId === 'req-rpc-1')).toBe(true)

    const localOnly = JSON.parse(
      runCli(['trace', 'ui-local-1', '--home', home, '--json'], { env }).stdout,
    ) as Record<string, any>
    expect(localOnly.events.length).toBe(1)
    expect(localOnly.events[0].event).toBe('host_ui_error')
    expect(localOnly.events.some((e: any) => e.event === 'host_rpc_completed')).toBe(false)

    const attempt1 = JSON.parse(
      runCli(['trace', 'req-attempt-1', '--home', home, '--json'], { env }).stdout,
    ) as Record<string, any>
    expect(attempt1.events.length).toBe(1)
    expect(attempt1.events[0].requestId).toBe('req-attempt-1')
    expect(JSON.stringify(attempt1)).not.toContain('req-attempt-2')

    const attempt2 = JSON.parse(
      runCli(['trace', 'req-attempt-2', '--home', home, '--json'], { env }).stdout,
    ) as Record<string, any>
    const names = (attempt2.events as Array<Record<string, any>>).map((e) => e.event)
    expect(names).toContain('tool_failed')
    expect(names).toContain('http_request_completed')
    expect(names).toContain('addon_request_failed')
    expect(names).toContain('command_failed')
    expect(names).toContain('job_submitted')
    expect(names).toContain('job_finished')
    expect(names).toContain('trajectory')
    expect(names).toContain('job_record')
    expect(names).not.toContain('host_rpc_registration_failed')
    expect(names).not.toContain('LOCK_TRACE_FAKE')
    expect(names.filter((n) => n === 'http_request_completed').length).toBe(1)
    const services = new Set((attempt2.events as Array<Record<string, any>>).map((e) => e.service))
    for (const svc of ['host', 'gateway', 'addon', 'job', 'trajectory']) {
      expect(services.has(svc), svc).toBe(true)
    }
    const times = (attempt2.events as Array<{ tsMs: number }>).map((e) => e.tsMs)
    expect([...times].sort((a, b) => a - b)).toEqual(times)
    const notes = (attempt2.notes as string[]).join('\n')
    expect(notes).toMatch(/轮转|rotated/i)
    expect(notes).toMatch(/bootstrap/i)
    expect(notes).toMatch(/未纳入|raw/i)
    expect(notes).toContain('host_rpc_registration_failed')
    expect(notes).toMatch(/不参与/)
    expect(JSON.stringify(attempt2)).not.toContain('REGFailed_MARKER')

    const jobTrace = JSON.parse(
      runCli(['trace', 'job-1', '--home', home, '--json'], { env }).stdout,
    ) as Record<string, any>
    expect(
      (jobTrace.events as Array<Record<string, any>>).some(
        (e) => e.event === 'job_state' || e.event === 'job_finished',
      ),
    ).toBe(true)
    expect(
      (jobTrace.events as Array<Record<string, any>>).some((e) => e.event === 'command_failed'),
    ).toBe(true)

    const limited = JSON.parse(
      runCli(['trace', 'req-attempt-2', '--home', home, '--json', '--limit', '2'], { env }).stdout,
    ) as Record<string, any>
    expect(limited.events.length).toBe(2)
    expect(limited.truncated).toBe(true)

    const none = runCli(['trace', 'req-does-not-exist', '--home', home, '--json'], { env })
    expect(none.status, none.stderr).toBe(0)
    const noneJson = JSON.parse(none.stdout) as Record<string, any>
    expect(noneJson.events).toEqual([])
    expect(String(noneJson.notes.join('\n'))).toMatch(/no matching|没有匹配/)
    const humanNone = runCli(['trace', 'req-does-not-exist', '--home', home], { env })
    expect(humanNone.status).toBe(0)
    expect(humanNone.stdout).toMatch(/no matching|没有匹配/)
  })

  it('collects a bounded redacted evidence pack with manifest and makes no network calls', () => {
    const home = tempDir()
    const addonBase = path.join(tempDir(), 'addon-logs')
    writeJsonl(path.join(home, 'logs', 'host', 'host.1.log'), [
      event('2026-12-29T04:00:00.000Z', 'host', 'error', 'tool_failed', {
        requestId: 'req-collect-1',
        authorization: 'Bearer SUPER_SECRET_TOKEN_123',
        apiKey: 'sk-collect-secret-456789',
        message: 'password=hunter2 failed',
      }),
    ])
    writeJsonl(path.join(home, 'logs', 'gateway', 'gateway.1.log'), [
      event('2026-12-29T04:00:01.000Z', 'gateway', 'warn', 'http_request_completed', {
        requestId: 'req-collect-1',
        status: 502,
        outcome: 'http_error',
        raw: 'token=GATEWAY_SECRET_VALUE',
      }),
    ])
    writeJsonl(path.join(addonBase, 'inst-c', 'addon-77.log'), [
      event('2026-12-29T04:00:02.000Z', 'addon', 'error', 'command_failed', {
        requestId: 'req-collect-1',
        instanceId: 'inst-c',
        message: 'secret=ADDON_SECRET_VALUE',
      }),
    ])
    writeFile(path.join(addonBase, 'inst-c', 'addon-77.lock'), 'LOCK_SECRET_NEVER_COLLECT\n')
    writeFile(
      path.join(home, 'logs', 'bootstrap', 'gateway-bootstrap.log'),
      '--- [2026-12-28T23:00:00.000Z] ---\nPREVIOUS_RUN_CAUSE password=hunter2\n--- [2026-12-29T04:00:00.000Z] ---\nCURRENT_RUN_CAUSE\n',
    )
    writeFile(
      path.join(home, 'logs', 'bootstrap', 'host-emergency.log'),
      'HOST_EMERGENCY password=hostsecret\n',
    )
    writeFile(
      path.join(home, 'queue', 'queue.json'),
      JSON.stringify({
        schema: 2,
        jobs: [
          {
            id: 'job-c1',
            kind: 'headless',
            state: 'failed',
            params: { apiKey: 'sk-job-secret-999999' },
            trace: { requestId: 'req-collect-1' },
            createdAt: 1,
            updatedAt: 2,
            logs: { stdout: '', stderr: '' },
            events: [],
          },
        ],
      }) + '\n',
    )
    writeJsonl(path.join(home, 'queue', 'events.jsonl'), [
      {
        type: 'job_finished',
        jobId: 'job-c1',
        outcome: 'failed',
        errorCode: 'job_execution_failed',
        at: Date.parse('2026-12-29T04:00:03.000Z'),
        requestId: 'req-collect-1',
      },
    ])
    writeJsonl(path.join(home, 'trajectory', 'blender_rt-20261229.jsonl'), [
      {
        t: '2026-12-29T04:00:04.000Z',
        route: 'plan',
        op: 'render',
        ms: 20,
        ok: false,
        err: 'secret=trajsecret',
        requestId: 'req-collect-1',
        args_head: 'Bearer TRAJ_SECRET',
      },
    ])

    const guardDir = tempDir('dsh-diag-net-')
    const guardFile = path.join(guardDir, 'net-hits.txt')
    const preload = path.join(guardDir, 'guard.mjs')
    writeFile(
      preload,
      `
import fs from 'node:fs'
import net from 'node:net'
import http from 'node:http'
import https from 'node:https'
const hits = []
const record = (name) => { hits.push(name); throw new Error('network forbidden: ' + name) }
net.connect = record
net.createConnection = record
net.Socket.prototype.connect = record
http.request = record
http.get = record
https.request = record
https.get = record
globalThis.fetch = record
process.on('exit', () => {
  if (hits.length) fs.writeFileSync(process.env.DIAG_NET_GUARD_FILE, hits.join(','))
})
`,
    )
    const out = path.join(tempDir(), 'evidence-out')
    const env = {
      DSH_BLENDER_ADDON_LOG_DIR: addonBase,
      DIAG_NET_GUARD_FILE: guardFile,
    }
    const r = runCli(['collect', '--home', home, '--out', out, '--json'], {
      env,
      extraNodeArgs: ['--import', pathToFileURLForImport(preload)],
    })
    expect(r.status, r.stderr).toBe(0)
    expect(fs.existsSync(guardFile)).toBe(false)
    const result = JSON.parse(r.stdout) as Record<string, any>
    expect(result.command).toBe('collect')
    expect(result.manifestPath).toBe(path.join(out, 'manifest.json'))

    const manifestPath = path.join(out, 'manifest.json')
    expect(fs.existsSync(manifestPath)).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, any>
    expect(manifest.schemaVersion).toBe(1)
    expect(typeof manifest.generatedAt).toBe('string')
    expect(manifest.platform).toBe(process.platform)
    expect(manifest.node).toBe(process.version)
    expect(manifest.pluginVersion).toBe('3.1.0-alpha.2')
    expect(manifest.exitStatus).toBe(0)
    expect(manifest.policy).toEqual(LIMITS)
    const sources = manifest.sources as Array<Record<string, any>>
    expect(sources.some((s) => s.source === 'host')).toBe(true)
    expect(sources.some((s) => s.source === 'gateway')).toBe(true)
    expect(sources.some((s) => s.source === 'addon')).toBe(true)
    expect(sources.some((s) => s.source === 'bootstrap')).toBe(true)
    expect(sources.some((s) => s.source === 'trajectory')).toBe(true)
    const bootSources = sources.filter((s) => s.source === 'bootstrap')
    expect(bootSources.length).toBeGreaterThanOrEqual(2)
    for (const s of bootSources) {
      expect(s.format).toBe('raw')
      expect(typeof s.bytes).toBe('number')
      expect(typeof s.originalBytes).toBe('number')
      expect(typeof s.truncated).toBe('boolean')
      expect(typeof s.mtime).toBe('string')
    }
    const outputFiles = new Set<string>()
    const manifestText = fs.readFileSync(manifestPath, 'utf8')
    for (const s of sources) {
      expect(s.included).toBe(true)
      expect(s.skipped).toBe(false)
      expect(typeof s.path).toBe('string')
      expect(typeof s.format).toBe('string')
      expect(s.bytes).toBeLessThanOrEqual(LIMITS.collectPerFileMaxBytes)
      const target = path.join(out, s.outputFile)
      expect(fs.existsSync(target), s.outputFile).toBe(true)
      outputFiles.add(path.resolve(target))
      const content = fs.readFileSync(target, 'utf8')
      const stat = fs.statSync(target)
      expect(stat.size).toBe(s.bytes)
      expect(content).not.toContain('SUPER_SECRET_TOKEN_123')
      expect(content).not.toContain('sk-collect-secret-456789')
      expect(content).not.toContain('hunter2')
      expect(content).not.toContain('GATEWAY_SECRET_VALUE')
      expect(content).not.toContain('ADDON_SECRET_VALUE')
      expect(content).not.toContain('hostsecret')
      expect(content).not.toContain('TRAJ_SECRET')
      expect(content).not.toContain('trajsecret')
      expect(content).not.toContain('LOCK_SECRET_NEVER_COLLECT')
    }
    expect(manifestText).not.toContain('SUPER_SECRET_TOKEN_123')
    expect(manifestText).not.toContain('hunter2')
    const hostOut = sources.find((s) => s.source === 'host')!
    const hostContent = fs.readFileSync(path.join(out, hostOut.outputFile), 'utf8')
    expect(hostContent).toContain('[REDACTED]')
    const bootContent = fs.readFileSync(
      path.join(out, bootSources.find((s) => s.path.endsWith('gateway-bootstrap.log'))!.outputFile),
      'utf8',
    )
    expect(bootContent).toContain('PREVIOUS_RUN_CAUSE')
    expect(bootContent).toContain('CURRENT_RUN_CAUSE')
    expect(bootContent).toContain('[REDACTED]')
    expect(outputFiles.size).toBe(sources.length)
    // lock file must not be copied anywhere
    const allFiles: string[] = []
    const walk = (dir: string): void => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name)
        if (ent.isDirectory()) walk(full)
        else allFiles.push(path.resolve(full))
      }
    }
    walk(out)
    expect(allFiles.some((f) => f.endsWith('.lock'))).toBe(false)
  })

  it('enforces collect per-file/total caps with accurate truncation and skip metadata', () => {
    const home = tempDir()
    const addonBase = path.join(tempDir(), 'addon-logs')
    const env = { DSH_BLENDER_ADDON_LOG_DIR: addonBase }
    // One oversized host log (> 1 MiB) with many small JSONL lines.
    const hostFile = path.join(home, 'logs', 'host', 'host.1.log')
    const hostLines: string[] = []
    let hostSize = 0
    let i = 0
    while (hostSize < LIMITS.collectPerFileMaxBytes + 200000) {
      const line = JSON.stringify(
        event(
          new Date(Date.parse('2026-12-29T05:00:00.000Z') + i).toISOString(),
          'host',
          'info',
          `host_big_${i}`,
          { requestId: `req-big-${i}`, pad: 'a'.repeat(7000) },
        ),
      )
      hostLines.push(line)
      hostSize += Buffer.byteLength(line, 'utf8') + 1
      i++
    }
    writeFile(hostFile, hostLines.join('\n') + '\n')
    expect(fs.statSync(hostFile).size).toBeGreaterThan(LIMITS.collectPerFileMaxBytes)

    // Oversized bootstrap raw source (> 64 KiB) with tail marker.
    writeFile(
      path.join(home, 'logs', 'bootstrap', 'gateway-emergency.log'),
      'BOOT_HEAD_MARKER\n' + 'b'.repeat(LIMITS.rawTailBytes + 4096) + '\nBOOT_TAIL_MARKER\n',
    )
    // Many addon files to exceed the total 10 MiB package budget.
    for (let f = 0; f < 11; f++) {
      const file = path.join(addonBase, `inst-${f}`, `addon-${100 + f}.log`)
      const lines: string[] = []
      let size = 0
      let n = 0
      while (size < LIMITS.collectPerFileMaxBytes) {
        const line = JSON.stringify(
          event(
            new Date(Date.parse('2026-12-29T06:00:00.000Z') + n).toISOString(),
            'addon',
            'info',
            `addon_big_${f}_${n}`,
            { requestId: `req-addon-${f}-${n}`, pad: 'c'.repeat(7000) },
          ),
        )
        lines.push(line)
        size += Buffer.byteLength(line, 'utf8') + 1
        n++
      }
      writeFile(file, lines.join('\n') + '\n')
    }

    const out = path.join(tempDir(), 'big-out')
    const r = runCli(['collect', '--home', home, '--out', out, '--json'], { env })
    expect(r.status, r.stderr).toBe(0)
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) as Record<
      string,
      any
    >
    expect(manifest.policy).toEqual(LIMITS)
    const sources = manifest.sources as Array<Record<string, any>>
    const host = sources.find((s) => s.source === 'host')!
    expect(host.originalBytes).toBe(fs.statSync(hostFile).size)
    expect(host.bytes).toBeLessThanOrEqual(LIMITS.collectPerFileMaxBytes)
    expect(host.bytesIncluded).toBeLessThanOrEqual(LIMITS.collectPerFileMaxBytes)
    expect(host.truncated).toBe(true)
    expect(host.included).toBe(true)

    const boot = sources.find(
      (s) => s.source === 'bootstrap' && s.path.endsWith('gateway-emergency.log'),
    )!
    expect(boot.format).toBe('raw')
    expect(boot.bytes).toBeLessThanOrEqual(LIMITS.rawTailBytes)
    expect(boot.originalBytes).toBeGreaterThan(LIMITS.rawTailBytes)
    expect(boot.truncated).toBe(true)
    const bootText = fs.readFileSync(path.join(out, boot.outputFile), 'utf8')
    expect(bootText).toContain('BOOT_TAIL_MARKER')
    expect(bootText).not.toContain('BOOT_HEAD_MARKER')

    // Every produced file (including manifest) stays within per-file and total limits.
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name)
        if (ent.isDirectory()) walk(full)
        else files.push(full)
      }
    }
    walk(out)
    let total = 0
    for (const f of files) {
      const size = fs.statSync(f).size
      total += size
      if (path.basename(f) !== 'manifest.json') {
        expect(size, path.basename(f)).toBeLessThanOrEqual(LIMITS.collectPerFileMaxBytes)
      }
    }
    expect(total).toBeLessThanOrEqual(LIMITS.collectTotalMaxBytes)

    const included = sources.filter((s) => s.included)
    const skipped = sources.filter((s) => !s.included)
    expect(skipped.length).toBeGreaterThan(0)
    expect(skipped.every((s) => !!s.skippedReason)).toBe(true)
    expect(skipped.every((s) => s.bytes === 0 && s.skipped === true)).toBe(true)
    expect(included.reduce((sum, s) => sum + s.bytes, 0)).toBeLessThanOrEqual(
      LIMITS.collectTotalMaxBytes,
    )
    // No half files in output beyond manifest and declared outputs.
    const declared = new Set(
      sources.filter((s) => s.included).map((s) => path.resolve(out, s.outputFile)),
    )
    declared.add(path.resolve(out, 'manifest.json'))
    for (const f of files) expect(declared.has(path.resolve(f)), f).toBe(true)
  })

  it('uses exit code 2 for invalid args/home and 1 for unwritable collect target with no partial manifest', () => {
    const home = tempDir()
    const fileAsHome = path.join(home, 'not-a-dir')
    writeFile(fileAsHome, 'x')
    for (const args of [
      ['bogus'],
      ['summary', '--home', path.join(home, 'missing')],
      ['summary', '--home', fileAsHome],
      ['trace', '--home', home],
      ['trace', 'bad id', '--home', home],
      ['trace', 'a'.repeat(129), '--home', home],
      ['trace', 'r-1', '--home', home, '--limit', '0'],
      ['trace', 'r-1', '--home', home, '--limit', '5001'],
      ['trace', 'r-1', '--home', home, '--limit', 'abc'],
      ['trace', 'r-1', '--home', home, '--unknown'],
      ['collect', '--home', home],
      ['collect', '--home', home, '--out', 'http://example.com/out'],
      ['summary', '--home'],
    ]) {
      const r = runCli(args)
      expect(r.status, args.join(' ')).toBe(2)
      expect(r.stderr.length).toBeGreaterThan(0)
    }

    const blocker = path.join(home, 'blocker-file')
    writeFile(blocker, 'not a directory')
    const outUnderFile = path.join(blocker, 'out')
    const failed = runCli(['collect', '--home', home, '--out', outUnderFile])
    expect(failed.status).toBe(1)
    expect(failed.stderr.length).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(outUnderFile, 'manifest.json'))).toBe(false)
    expect(fs.existsSync(blocker)).toBe(true)
    expect(fs.readFileSync(blocker, 'utf8')).toBe('not a directory')

    const outIsFile = path.join(home, 'out-is-file')
    writeFile(outIsFile, 'file')
    const failed2 = runCli(['collect', '--home', home, '--out', outIsFile])
    expect(failed2.status).toBe(1)
    expect(fs.statSync(outIsFile).isFile()).toBe(true)
  })

  it('bounds queue jobs to newest entries and reports structured truncation in manifest', () => {
    const home = tempDir()
    const out = path.join(tempDir(), 'queue-bounds-out')
    const jobs = Array.from({ length: 69 }, (_, i) => ({
      id: `job-${i}`,
      kind: i % 3 === 0 ? 'render' : 'headless',
      state: i === 68 ? 'completed' : 'failed',
      params: { label: `job-${i}` },
      createdAt: i,
      updatedAt: i + 1,
      logs: {
        stdout: i === 68 ? 'NEWEST_STDOUT_MARKER\n' : `stdout-${i}`,
        stderr: '',
      },
      events: [],
    }))
    const queueFile = path.join(home, 'queue', 'queue.json')
    writeFile(queueFile, JSON.stringify({ schema: 2, jobs }, null, 2) + '\n')

    const r = runCli(['collect', '--home', home, '--out', out, '--json'])
    expect(r.status, r.stderr).toBe(0)
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) as Record<
      string,
      any
    >
    const entry = (manifest.sources as Array<Record<string, any>>).find(
      (source) => source.source === 'queue',
    )!
    expect(entry.truncated).toBe(true)
    expect(String(entry.truncatedReason)).toMatch(/array/i)
    expect(entry.truncatedFields).toContain('jobs')
    expect(entry.originalBytes).toBe(fs.statSync(queueFile).size)
    const outFile = path.join(out, entry.outputFile)
    expect(entry.bytesIncluded).toBe(fs.statSync(outFile).size)
    expect(entry.bytes).toBe(fs.statSync(outFile).size)

    const payload = JSON.parse(fs.readFileSync(outFile, 'utf8')) as Record<string, any>
    expect(Array.isArray(payload.jobs)).toBe(true)
    expect(payload.jobs.length).toBeLessThanOrEqual(51)
    const jobsText = JSON.stringify(payload.jobs)
    expect(jobsText).toContain('job-68')
    expect(jobsText).toContain('NEWEST_STDOUT_MARKER')
    expect(jobsText).toMatch(/…\[truncated 19 items\]/)
    expect(payload.jobs.some((job: Record<string, any>) => job && job.id === 'job-0')).toBe(false)
  })

  it('redacts short params.script and reports nested structured truncation metadata', () => {
    const home = tempDir()
    const out = path.join(tempDir(), 'script-redaction-out')
    const privateMarker = 'PRIVATE_SHORT_SCRIPT_MARKER_7f21c9'
    const script = `import bpy\nprint("${privateMarker}")\n`
    const manyKeys = Object.fromEntries(Array.from({ length: 105 }, (_, i) => [`k${i}`, `v${i}`]))
    const queueFile = path.join(home, 'queue', 'queue.json')
    writeFile(
      queueFile,
      JSON.stringify({
        schema: 2,
        jobs: [
          {
            id: 'job-script',
            kind: 'headless',
            state: 'completed',
            params: {
              script,
              longNote: 'x'.repeat(9000),
              values: Array.from({ length: 60 }, (_, i) => `v${i}`),
              many: manyKeys,
            },
            createdAt: 1,
            updatedAt: 2,
            logs: { stdout: 'ok\n', stderr: '' },
            events: [],
          },
        ],
      }) + '\n',
    )

    const r = runCli(['collect', '--home', home, '--out', out, '--json'])
    expect(r.status, r.stderr).toBe(0)
    const manifestPath = path.join(out, 'manifest.json')
    const manifestText = fs.readFileSync(manifestPath, 'utf8')
    const manifest = JSON.parse(manifestText) as Record<string, any>
    const entry = (manifest.sources as Array<Record<string, any>>).find(
      (source) => source.source === 'queue',
    )!
    const outFile = path.join(out, entry.outputFile)
    const queueText = fs.readFileSync(outFile, 'utf8')
    expect(queueText).not.toContain(privateMarker)
    expect(queueText).not.toContain('import bpy')
    expect(manifestText).not.toContain(privateMarker)
    expect(entry.truncated).toBe(true)
    expect(String(entry.truncatedReason)).toMatch(/string|array|keys/i)
    expect(entry.truncatedFields).toContain('jobs.0.params.longNote')
    expect(entry.truncatedFields).toContain('jobs.0.params.values')
    expect(entry.truncatedFields).toContain('jobs.0.params.many')
    expect(Array.isArray(entry.redactedFields)).toBe(true)
    expect(
      (entry.redactedFields as string[]).some((field) => field.endsWith('.params.script')),
    ).toBe(true)
    expect(entry.originalBytes).toBe(fs.statSync(queueFile).size)
    expect(entry.bytesIncluded).toBe(fs.statSync(outFile).size)

    const payload = JSON.parse(queueText) as Record<string, any>
    expect(payload.jobs[0].params.script).toBe('[REDACTED]')
    expect(payload.jobs[0].params.values.length).toBeLessThanOrEqual(51)
    expect(Object.keys(payload.jobs[0].params.many).length).toBeLessThanOrEqual(100)
    expect(payload.jobs[0].params.longNote).toMatch(/…\[truncated \d+ chars\]/)
  })

  it('resolves redaction and nested truncation paths against output array coordinates', () => {
    const home = tempDir()
    const out = path.join(tempDir(), 'output-coordinate-paths-out')
    const jobs = Array.from({ length: 55 }, (_, i) => ({
      id: `job-${i}`,
      kind: 'headless',
      state: i >= 50 ? 'completed' : 'failed',
      params:
        i >= 50
          ? {
              script: `PRIVATE_TAIL_SCRIPT_${i}_MARKER`,
              longNote: 'x'.repeat(9000),
              values: Array.from({ length: 60 }, (_, j) => `value-${j}`),
            }
          : { label: `old-${i}` },
      createdAt: i,
      updatedAt: i + 1,
      logs: { stdout: '', stderr: '' },
      events: [],
    }))
    const queueFile = path.join(home, 'queue', 'queue.json')
    writeFile(queueFile, JSON.stringify({ schema: 2, jobs }, null, 2) + '\n')

    const r = runCli(['collect', '--home', home, '--out', out, '--json'])
    expect(r.status, r.stderr).toBe(0)
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) as Record<
      string,
      any
    >
    const entry = (manifest.sources as Array<Record<string, any>>).find(
      (source) => source.source === 'queue',
    )!
    const payload = JSON.parse(fs.readFileSync(path.join(out, entry.outputFile), 'utf8')) as Record<
      string,
      any
    >
    const resolvePath = (root: unknown, field: string): unknown => {
      let current: any = root
      for (const part of field.split('.')) current = current?.[part]
      return current
    }

    expect(payload.jobs[0]).toMatch(/^…\[truncated 5 items\]$/)
    expect(entry.truncatedFields).toContain('jobs')
    expect(entry.redactedFields).toContain('jobs.46.params.script')
    expect(entry.redactedFields).toContain('jobs.50.params.script')
    expect(entry.redactedFields).not.toContain('jobs.45.params.script')
    expect(entry.redactedFields).not.toContain('jobs.0.params.script')
    for (const field of entry.redactedFields as string[]) {
      expect(field, 'path must skip marker coordinate').not.toMatch(/^jobs\.0\./)
      expect(resolvePath(payload, field), field).toBe('[REDACTED]')
    }
    for (const outputIndex of [46, 47, 48, 49, 50]) {
      expect(entry.truncatedFields).toContain(`jobs.${outputIndex}.params.longNote`)
      expect(entry.truncatedFields).toContain(`jobs.${outputIndex}.params.values`)
      const longValue = resolvePath(payload, `jobs.${outputIndex}.params.longNote`)
      expect(longValue, `jobs.${outputIndex}.params.longNote`).toMatch(/…\[truncated \d+ chars\]/)
      const values = resolvePath(payload, `jobs.${outputIndex}.params.values`)
      expect(Array.isArray(values), `jobs.${outputIndex}.params.values`).toBe(true)
      expect(JSON.stringify(values), `jobs.${outputIndex}.params.values`).toMatch(
        /…\[truncated 10 items\]/,
      )
    }
    for (const field of entry.truncatedFields as string[]) {
      if (field === 'jobs') continue
      const value = resolvePath(payload, field)
      expect(value, field).toBeDefined()
      expect(JSON.stringify(value), field).toMatch(/…\[truncated /)
    }
    expect(fs.readFileSync(path.join(out, entry.outputFile), 'utf8')).not.toContain(
      'PRIVATE_TAIL_SCRIPT_',
    )
  })

  it('records source_payload_truncated reason for JSONL rows with upstream truncation flags', () => {
    const home = tempDir()
    const out = path.join(tempDir(), 'jsonl-source-reason-out')
    const trajectoryFile = path.join(home, 'trajectory', 'blender_rt-20261229.jsonl')
    writeJsonl(trajectoryFile, [
      {
        t: '2026-12-29T04:00:00.000Z',
        route: 'plan',
        op: 'render',
        ok: true,
        requestId: 'req-source-truncated',
        args_head: 'a'.repeat(300),
        args_truncated: true,
        log_payload_truncated: true,
        truncatedFields: ['args_head'],
      },
    ])

    const r = runCli(['collect', '--home', home, '--out', out, '--json'])
    expect(r.status, r.stderr).toBe(0)
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) as Record<
      string,
      any
    >
    const entry = (manifest.sources as Array<Record<string, any>>).find(
      (source) => source.source === 'trajectory',
    )!
    expect(entry.truncated).toBe(true)
    expect(String(entry.truncatedReason)).toContain('source_payload_truncated')
    expect(entry.truncatedFields).toContain('args_head')
    expect(entry.originalBytes).toBe(fs.statSync(trajectoryFile).size)
    expect(entry.bytesIncluded).toBe(fs.statSync(path.join(out, entry.outputFile)).size)
    const outLine = JSON.parse(
      fs.readFileSync(path.join(out, entry.outputFile), 'utf8').trim().split('\n')[0],
    ) as Record<string, any>
    expect(outLine.log_payload_truncated).toBe(true)
    expect(outLine.truncatedFields).toContain('args_head')
    expect(String(outLine.args_head)).toHaveLength(300)
  })

  it('records event_budget reason when enforceEventBudget trims a JSONL row', () => {
    const home = tempDir()
    const out = path.join(tempDir(), 'jsonl-event-budget-out')
    const trajectoryFile = path.join(home, 'trajectory', 'blender_rt-20261229.jsonl')
    const largeFields: Record<string, string> = {}
    for (let i = 0; i < 40; i++)
      largeFields[`field${i}`] = String(i).padStart(2, '0') + 'b'.repeat(1200)
    writeJsonl(trajectoryFile, [
      {
        t: '2026-12-29T04:00:01.000Z',
        route: 'plan',
        op: 'render',
        ok: true,
        requestId: 'req-event-budget',
        ...largeFields,
      },
    ])

    const r = runCli(['collect', '--home', home, '--out', out, '--json'])
    expect(r.status, r.stderr).toBe(0)
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')) as Record<
      string,
      any
    >
    const entry = (manifest.sources as Array<Record<string, any>>).find(
      (source) => source.source === 'trajectory',
    )!
    expect(entry.truncated).toBe(true)
    expect(String(entry.truncatedReason)).toContain('event_budget')
    expect(Array.isArray(entry.truncatedFields)).toBe(true)
    expect((entry.truncatedFields as string[]).length).toBeGreaterThan(0)
    const outputText = fs.readFileSync(path.join(out, entry.outputFile), 'utf8').trim()
    expect(Buffer.byteLength(outputText, 'utf8')).toBeLessThanOrEqual(32768)
    const outLine = JSON.parse(outputText.split('\n')[0]) as Record<string, any>
    expect(outLine.log_payload_truncated).toBe(true)
    expect(Array.isArray(outLine.truncatedFields)).toBe(true)
    expect((outLine.truncatedFields as string[]).length).toBeGreaterThan(0)
  })
})

function pathToFileURLForImport(file: string): string {
  // Node --import accepts a file URL or path; on Windows absolute paths need file://.
  const normalized = file.replace(/\\/g, '/')
  return normalized.startsWith('/') ? 'file://' + normalized : 'file:///' + normalized
}
