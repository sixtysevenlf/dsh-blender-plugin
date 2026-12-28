# ADR-0016 — Local observability foundation

- Status: accepted (local-observability-foundation)
- Date: 2026-12-28

## Context

The plugin had scattered `console.*` / `print` diagnostics, no correlation between
Host, Gateway, add-on, job and worker failures, raw `/health` without trusted
readiness, and several swallowed errors. The earlier Harden prototype was
archived outside the repository and is not a baseline. This ADR records the
durable decisions for the rebuilt, purely local foundation.

## Decisions

1. **Local only, no telemetry.** 只写本机、不上报、无远端遥测。Logs, metrics, trace views, health and evidence
   collections stay on the local disk or in process memory. There is no
   OpenTelemetry/Sentry/OTel integration, no remote ingestion and no dependency
   on DSH internal logger, session, inspector or telemetry APIs. Existing
   `X-DSH-*` caller headers remain the only cross-layer identity input.
2. **Approved libraries, exact pins.** Node uses `pino@10.4.0` +
   `pino-roll@4.0.0` for structured JSONL and rotation, and
   `prom-client@15.1.3` for a private per-App metrics Registry. The existing
   `@napi-rs/keyring@2.1.3` runtime dependency is retained; these four are the
   only direct runtime dependencies. `pino-pretty@13.2.0` is dev-only
   (`devDependencies`) and serves `scripts/pretty-logs.mjs` / `npm run
   logs:pretty`; it is never installed in production or used to change the
   on-disk JSONL format. Python add-on logging uses only the Python standard
   library. `pino-roll` has no TypeScript types and is reached only through the
   isolated adapter in `shared/observability/logger.ts` via the target string
   `pino-roll`; upgrades require rerunning rotation and packaging tests.
3. **Module ownership.** `shared/observability` owns narrow event/logger
   contracts, AsyncLocalStorage context, redaction, bounded fields and the
   generic RPC wrapper; it imports only Node built-ins and approved logging
   libraries and never imports `src/` or `runtime/`. Host-specific composition
   lives in `src/host/observability` (plus `src/host/rpc-wiring.ts` for the two
   RPC channels), Gateway metrics/health/collectors/monitor live in
   `runtime/core/observability`, and the offline read-only CLI lives in
   `runtime/diagnostics`. Python add-on logging lives in
   `blender/addon/dsh_blender_bridge/log_setup.py`. Importing modules performs
   no I/O and starts no timers or transports; dependencies are injectable with
   no-op/in-memory defaults and production composition roots create the real
   implementations.
4. **JSONL event contract.** Every Node event is a single JSON object with
   `ts` (UTC ISO 8601), `level`, `event`, `service`, `pid` and available
   correlation fields (`requestId`, `addonRequestId`, `jobId`, `instanceId`,
   `sessionId`, `agentId`, `callId`, `turnId`, route/method/status/outcome/
   durationMs/errorCode). Redaction runs before truncation and covers sensitive
   key names (authorization/cookie/token/secret/password/apiKey/...), Bearer /
   `sk-` / key=value / quoted / URL query text. Bounded fields cap strings at
   8192, stack/traceback at 4000 (preserving frames and exception type),
   response raw at 512, depth 8, arrays 50 and objects 100 keys; truncation adds
   `…[truncated N chars]`, sorted deduplicated `truncatedFields` and
   `log_payload_truncated:true`. A full serialized event line (without trailing
   newline) is kept at or below 32768 bytes and never loses required base or
   correlation fields.
5. **pino-roll lifecycle and soft threshold.** Each Node writer owns an isolated
   directory: Host writes `<profile home>/logs/host/`, Gateway writes
   `<profile home>/logs/gateway/`; synchronous bootstrap/emergency raw files
   live in `<profile home>/logs/bootstrap/` (`gateway-bootstrap.log` written
   only by the Host spawn capture, `gateway-emergency.log` only by Gateway,
   `host-emergency.log` only by Host). No directory holds mixed writers or
   hand-written logs because pino-roll scans numbered suffixes and
   `limit.removeOtherLogFiles:true` removes older files. Size is passed as
   `"<maxBytes>b"` (numbers would mean MB) and is explicitly a **soft threshold**:
   a burst may exceed one batch, and SIGKILL before flush can lose asynchronous
   tails on Windows. Startup/fatal/degraded paths therefore use synchronous,
   bounded (1 MiB) emergency append with a run separator and previous-round
   retention instead of silently falling back to temp/package directories.
   Normal logging starts only after transport `ready`; close performs `flush`
   then `end()` and waits for `finish`/`close` with a timeout. Writer failure
   marks `ready:false, degraded:true, lastError` and never throws to business
   callers.
6. **Correlation and error fidelity.** Host generates/forwards `x-request-id`
   per Gateway HTTP attempt (including retries) and records a bounded attempt
   list in the Host execution context; Gateway accepts/replaces and echoes it
   and binds requestId + caller fields in AsyncLocalStorage. Gateway→addon keeps
   the wire requestId as `addonRequestId` alongside the Host `requestId`.
   `JobRecord.trace` and trajectory lines persist available IDs. Unknown
   exceptions at HTTP/tool/worker boundaries use the shared
   `failureFromUnknownWithContext` helper, preserving the original message and
   constructing the four canonical fields (`root_cause`, `fix`,
   `fallback.kind='unavailable'`, `evidence`) with registered codes; stack and
   internal codes stay in evidence/logs and never leak to clients.
7. **Trusted health and metrics.** Each Gateway App has a private
   `prom-client` Registry (no global register, no metrics route). Low-cardinality
   golden signals cover HTTP, addon, jobs/queue, workers, logs and health;
   requestId/jobId/raw path/op strings never become labels. Health collectors
   are all required: thrown/timeout/invalid collector results become
   `health_collector_failed` and make readiness false, never a healthy default.
   `/health` keeps liveness `ok:true` and adds readiness computed from
   HealthService; `/health` never sends a synchronous bpy round-trip. Readiness
   requires real bpy evidence from `BpyEvidenceCache` (not handshake/HTTP
   reachability); in-flight bpy work may keep an existing ok evidence fresh
   while engine timeout+grace detects hangs. Issue codes are fixed and
   trajectory write failures are warn-only. Monitor timers are unref'd and
   stopped with the App; `health_changed` is emitted only when the
   ready/issue-code set changes.
8. **Offline diagnostics CLI.** `runtime/diagnostics/cli.ts` compiles to
   `lib/runtime/diagnostics/cli.js` and provides `summary`, `trace <id>` and
   `collect --home <home> --out <dir>` using only Node built-ins plus local
   reader/redaction helpers. It performs no network requests, reads raw
   bootstrap files separately from structured JSONL, bounds outputs
   (`collectPerFileMaxBytes=1048576`, `collectTotalMaxBytes=10485760`,
   `summaryTailEvents=50`, `summaryTailBytes=65536`, `rawTailBytes=65536`),
   redacts again at read time, and writes a manifest with source/size/truncation
   metadata. Exit codes are 0 success, 1 I/O failure, 2 invalid arguments/home.
9. **Development viewer.** `pino-pretty@13.2.0` is available only through
   `npm run logs:pretty -- <file>` or stdin (`scripts/pretty-logs.mjs`). The
   viewer is read-only, offline, supports `--help`, fails non-zero with a reason
   for missing/unreadable input, and does not alter source bytes. JSONL remains
   the only production format and the CLI does not depend on pino-pretty.

## Consequences

- Existing response fields, raw `GatewayClient.health()`, old JobStore records,
  route/tool/wire counts (6 tools / 37 families / 246 ops / 25 registered
  commands, 26 wire / 29 routes / protocol 13) remain compatible; new fields are
  additive or stored in evidence.
- Debugging local failures no longer requires developer tools or source reading:
  a failure carries requestId/addonRequestId/jobId into local logs and the
  offline trace CLI. Developer tools remain an optional development aid.
- Rotation is bounded in practice but not a hard byte ceiling; operators must
  treat `size` as soft and use synchronous emergency logs for startup/fatal
  evidence. Strong-kill tail loss is documented rather than hidden.
- Tests must use real temporary directories for the pino-roll lifecycle, real
  HTTP/socket aborts, injectable clocks/collectors and actual stdlib Python
  tests on Windows and WSL2; no assertion may be skipped or relaxed to hide
  failures.
