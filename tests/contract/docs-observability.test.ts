import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(__dirname, '..', '..')
function read(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8')
}

describe('observability documentation contract', () => {
  it('records ADR-0016 and links it from the ADR index', () => {
    const adrPath = path.join(root, 'docs/adr/0016-local-observability.md')
    expect(existsSync(adrPath)).toBe(true)
    const adr = read('docs/adr/0016-local-observability.md')
    expect(adr).toContain('pino')
    expect(adr).toContain('pino-roll')
    expect(adr).toMatch(/软阈值|soft/i)
    expect(adr).toMatch(/SIGKILL|强杀/)
    expect(adr).toMatch(/没有遥测|不上报|no telemetry/i)
    expect(read('docs/adr/README.md')).toContain('0016-local-observability')
  })

  it('documents observability module boundaries, dependencies and logging contract', () => {
    const arch = read('docs/architecture.md')
    expect(arch).toContain('shared/observability')
    expect(arch).toContain('runtime/core/observability')
    expect(arch).toContain('runtime/diagnostics')
    expect(arch).toMatch(/pino-roll|pino@10\.4\.0/)
    expect(arch).toMatch(/无遥测|不上报|no telemetry/i)
    const adr = read('docs/adr/0016-local-observability.md')
    expect(adr).toContain('pino@10.4.0')
    expect(adr).toContain('pino-roll@4.0.0')
    expect(adr).toContain('prom-client@15.1.3')
    expect(adr).toContain('pino-pretty@13.2.0')
    expect(adr).toContain('@napi-rs/keyring')
  })

  it('documents log environment variables, ranges, defaults and soft threshold', () => {
    const cfg = read('docs/配置参考.md')
    for (const key of [
      'DSH_BLENDER_LOG_LEVEL',
      'DSH_BLENDER_LOG_MAX_BYTES',
      'DSH_BLENDER_LOG_KEEP',
      'DSH_BLENDER_ADDON_LOG_DIR',
    ]) {
      expect(cfg, key).toContain(key)
    }
    expect(cfg).toContain('5000000')
    expect(cfg).toContain('1024..1073741824')
    expect(cfg).toContain('1..100')
    expect(cfg).toMatch(/软阈值/)
    expect(cfg).toMatch(/logs\/host|logs\/gateway|logs\/bootstrap/)
  })

  it('documents developer pretty viewer and production JSONL boundary', () => {
    const tut = read('docs/操作教程.md')
    expect(tut).toContain('npm run logs:pretty')
    expect(tut).toMatch(/JSONL/)
    expect(tut).toMatch(/pino-pretty/)
    expect(tut).toMatch(/生产|production/)
    expect(tut).toMatch(/SIGKILL|强杀|异步缓冲/)
    expect(tut).toMatch(/开发者工具|开发者工具仅|developer tools/i)
  })

  it('documents no telemetry and local-only diagnostics', () => {
    const arch = read('docs/architecture.md') + read('docs/adr/0016-local-observability.md')
    expect(arch).toMatch(/不上报|不向远端|无远端遥测|没有遥测/)
    expect(arch).toMatch(/OpenTelemetry|Sentry|OTel/)
    expect(arch).toMatch(/本地|local/)
  })

  it('documents Host logger and bootstrap capture troubleshooting', () => {
    const tut = read('docs/操作教程.md')
    expect(tut).toContain('logs/host')
    expect(tut).toContain('gateway-bootstrap.log')
    expect(tut).toContain('gateway-emergency.log')
    expect(tut).toContain('host-emergency.log')
    expect(tut).toMatch(/Host 排障|Host 日志|bootstrap/)
    expect(tut).toMatch(/捕获|stdout|stderr/)
    expect(tut).toContain('gateway_bootstrap_log_unavailable')
  })
  it('documents Host probe diagnostics and tool error correlation', () => {
    const tut = read('docs/操作教程.md')
    for (const token of [
      'probeHealth',
      'x-request-id',
      'attemptRequestIds',
      'tool_failed',
      'py_error',
      'httpStatus',
      'contentType',
      'rawExcerpt',
      'parseError',
      'traceback',
    ]) {
      expect(tut, token).toContain(token)
    }
    expect(tut).toMatch(/timeout|connect|malformed|unknown_occupant/)
  })
  it('documents Host RPC diagnostics and browser UI error reporting boundary', () => {
    const tut =
      read('docs/操作教程.md') +
      '\n' +
      read('docs/architecture.md') +
      '\n' +
      read('docs/配置参考.md')
    for (const token of [
      'host_rpc_completed',
      'host_rpc_registration_failed',
      'host_ui_error',
      'ui-event',
      '/dsh-blender-runtime',
      'requestId',
      '开发者工具',
      'createUiDiagnostics',
    ]) {
      expect(tut, token).toContain(token)
    }
  })
  it('documents Gateway HTTP observation, requestId and canonical errors', () => {
    const tut = read('docs/操作教程.md')
    const arch = read('docs/architecture.md')
    for (const token of [
      'logs/gateway',
      'gateway-emergency.log',
      'x-request-id',
      'http_request_completed',
      'http_unhandled_error',
      'http_invalid_json',
      'http_stream_failed',
      'http_aborted',
      'stream_failed',
      'aborted',
      'business_error',
      'invalid_json',
      'headersSent',
      'gateway_started',
      'gateway_listening',
      'gateway_stopping',
    ]) {
      expect(tut + arch, token).toContain(token)
    }
    expect(arch).toContain('runtime/http/observation.ts')
    expect(arch).toContain('HttpObservation')
    expect(arch).toContain('failureFromUnknownWithContext')
    expect(tut).toContain('gateway-bootstrap.log')
    expect(tut).toContain('host-emergency.log')
  })
  it('documents addon broker, handshake history and structured engine classification', () => {
    const tut = read('docs/操作教程.md')
    const arch = read('docs/architecture.md')
    for (const token of [
      'AddonRequestBroker',
      'GatewayChannelError',
      'classifyAddonFailure',
      'addon_request_failed',
      'addon_handshake_rejected',
      'addon_connected',
      'addon_disconnected',
      'handshakeHistory',
      'lastHandshakeFailure',
      'lastDisconnect',
      'requestId',
      'addonRequestId',
      'instanceId',
      'invalid_response',
      'ambiguous_instance',
      'lastOutcome',
      'lastErrorAt',
      'lastDiagnosis',
    ]) {
      expect(tut + arch, token).toContain(token)
    }
    expect(arch).toContain('runtime/transport/addon-requests.ts')
    expect(arch).toContain('runtime/transport/addon-errors.ts')
    expect(arch).toContain('installAddonSend')
  })
  it('documents job trace, lifecycle events, store integrity and trajectory failures', () => {
    const tut = read('docs/操作教程.md')
    const arch = read('docs/architecture.md')
    for (const token of [
      'job_submitted',
      'job_state',
      'job_finished',
      'job_promote_failed',
      'job_store_events_corrupt',
      'trajectory_write_failed',
      'trajectoryStatus',
      'JobRecord.trace',
      'promoteError',
      'queueWaitMs',
      'promoteFailures',
      'createJobQueue',
      'createAppJobQueue',
      'stats()',
    ]) {
      expect(tut + arch, token).toContain(token)
    }
    expect(arch).toContain('runtime/services/jobs/queue.ts')
    expect(arch).toContain('runtime/execution/trajectory/record.ts')
    expect(arch).toContain('JobStore')
  })
  it('documents worker RPC, capture metadata and headless spawn classification', () => {
    const tut = read('docs/操作教程.md')
    const arch = read('docs/architecture.md')
    for (const token of [
      'WorkerRpcError',
      'worker_closed',
      'worker_eof',
      'malformedLines',
      'stdoutCapture',
      'stderrCapture',
      'logCaptureFailures',
      'log_capture_failed',
      'job_spawn_failed',
      'capturedBytes',
      'omittedBytes',
      'worker_exited',
      'lastExit',
      'lastErrorAt',
    ]) {
      expect(tut + arch, token).toContain(token)
    }
    expect(arch).toContain('runtime/execution/workers/api.ts')
    expect(arch).toContain('runtime/execution/headless/process.ts')
  })
  it('documents Python runtime swallowed-error visibility', () => {
    const tut = read('docs/操作教程.md')
    for (const token of [
      'generator_save',
      'generator_list',
      'sidecar_save_failed',
      'sidecar_invalid',
      'sidecar_missing',
      'hash_failed',
      'warnings',
      'asset_list',
      'asset_scan_failed',
      'asset_collection_read_failed',
      'errors',
      'purge_orphans',
      'failed',
      'partial',
      'dsh_loop_sync',
      'progressErrors',
      'lastProgressError',
    ]) {
      expect(tut, token).toContain(token)
    }
    expect(tut).toContain('metadata_saved:false')
  })
  it('documents typed readiness presentation, TUI diagnostics and actionable failure receipts', () => {
    const tut = read('docs/操作教程.md')
    for (const token of [
      'readiness.bpy',
      'not ready',
      'unknown',
      'checkedAt',
      'degraded=true',
      'issues',
      'evidence=',
      'logPath',
      'metrics',
      '降级',
      '问题',
      'requestId',
      'addonRequestId',
      'jobId',
      'next_action',
      'attemptRequestIds',
      'gatewayFailure',
    ]) {
      expect(tut, token).toContain(token)
    }
  })
  it('documents gateway metrics and trusted health contracts', () => {
    const tut = read('docs/操作教程.md')
    const arch = read('docs/architecture.md')
    for (const token of [
      'dsh_gateway_http_requests_total',
      'dsh_gateway_http_request_duration_seconds',
      'dsh_gateway_addon_requests_total',
      'dsh_gateway_queue_oldest_wait_seconds',
      'dsh_gateway_worker_rpc_total',
      'dsh_gateway_health_issues',
      'health_collector_failed',
      'bpy_not_ready',
      'engine_inflight_overdue',
      'queue_stalled',
      'log_writer_degraded',
      'trajectory_write_failed',
      'BpyEvidenceCache',
      'HealthService',
      'refreshQueueMetrics',
      'health_changed',
      'host_state_degraded',
    ]) {
      expect(tut + arch, token).toContain(token)
    }
    expect(arch).toContain('runtime/core/observability/metrics.ts')
    expect(arch).toContain('runtime/core/observability/collectors.ts')
    expect(arch).toContain('runtime/core/observability/monitor.ts')
  })

  it('documents the offline diagnostics CLI, limits, exit codes and manifests', () => {
    const tut = read('docs/操作教程.md')
    const cfg = read('docs/配置参考.md')
    const text = tut + '\n' + cfg
    for (const token of [
      'diagnostics',
      'summary',
      'trace',
      'collect',
      '--home',
      '--out',
      '--json',
      '--limit',
      '--help',
      'lib/runtime/diagnostics/cli.js',
      'manifest.json',
      'schemaVersion',
      'collectPerFileMaxBytes',
      '1048576',
      'collectTotalMaxBytes',
      '10485760',
      'summaryTailEvents',
      'summaryTailBytes',
      '65536',
      'rawTailBytes',
      'raw',
      'unparsed',
      '.lock',
      'addon-*.log',
      'host_rpc_registration_failed',
      'host_rpc_completed',
      'host_ui_error',
      '轮转',
      '不上报',
      '离线',
    ]) {
      expect(text, token).toContain(token)
    }
    expect(text).toMatch(/exit code|退出码/i)
    expect(text).toMatch(/0.*1.*2/)
    expect(text).toMatch(/无网络|不发起网络|no network/i)
    for (const token of [
      'truncatedReason',
      'truncatedFields',
      'redactedFields',
      'structuredPolicy',
      'keep-newest',
      'params.script',
      '[REDACTED]',
      'source_payload_truncated',
      'event_budget',
      'jobs.1..jobs.50',
    ]) {
      expect(text, token).toContain(token)
    }
  })
  it('documents production dependency pins and clean-install smoke contract', () => {
    const arch = read('docs/architecture.md')
    for (const token of [
      'scripts/checks/install-smoke-contract.mjs',
      '@napi-rs/keyring@2.1.3',
      'pino@10.4.0',
      'pino-roll@4.0.0',
      'prom-client@15.1.3',
      'pino-pretty@13.2.0',
      'lib/runtime/diagnostics/cli.js',
      'log_setup.py',
      '--offline',
      'unrelated cwd',
      'JSONL',
    ]) {
      expect(arch, token).toContain(token)
    }
    expect(arch).toMatch(/never installed or loaded in production/)
    expect(arch).toMatch(/without substituting the repository/)
  })
  it('documents addon JSONL logging, traceback evidence and Python lifecycle visibility', () => {
    const tut = read('docs/操作教程.md')
    const cfg = read('docs/配置参考.md')
    for (const token of [
      'blender/addon/dsh_blender_bridge/log_setup.py',
      'addon-<pid>.log',
      'addon-<pid>.lock',
      'DSH_BLENDER_ADDON_LOG_DIR',
      'runtime/logs/addon',
      'log_state',
      'addon_log_degraded',
      'command_failed',
      'evidence.traceback',
      'execute_code',
      'dispatch_tick_failed',
      'dispatch_tick_recovered',
      'suppressed=0',
      'human_edit_sync_failed',
      'queue_reject_send_failed',
      'response_send_failed',
      'pause_report_failed',
      'presence_sync_failed',
      'gateway_connected',
      'gateway_disconnected',
      'gateway_connect_failed',
      'handshake_rejected',
      'gateway_settings_update_failed',
      'format_traceback',
      'truncatedFields',
      'log_payload_truncated',
      'fcntl/msvcrt',
      'logDir',
      'logPath',
      'lastError',
      'degraded=true',
    ]) {
      expect(tut + cfg, token).toContain(token)
    }
    expect(cfg).toMatch(/addon-<pid>\.log\.1/)
    expect(tut).toMatch(/Traceback \(most recent call last\)/)
    expect(tut).toMatch(/stderr/)
    expect(tut + cfg).toContain('不另发 `log_degraded`')
  })
})
