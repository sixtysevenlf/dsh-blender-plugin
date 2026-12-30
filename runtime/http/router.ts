// Generated router: resolve RouteSpec -> read body once -> RequestContext ->
// one gate -> handler. Matching order is ROUTE_SPECS order.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { json } from './response.js'
import { callerFromRequest, callerHeaderSnapshot } from './caller.js'
import { createContext } from './context.js'
import { BodyTooLarge, parseJsonBody, readRequestBody } from './middleware.js'
import {
  createHttpObservation,
  createObservationRegistry,
  normalizeHttpMethod,
  resolveRequestId,
  safeErrorMessage,
  safeTraceback,
} from './observation.js'
import type { FinalHttpObservation, HttpObservation, ObservationRegistry } from './observation.js'
import { FAILURE_CODES } from '#shared/protocol/failure-codes.generated.js'
import { failure, failureFromUnknownWithContext, isFailureCode } from '#shared/protocol/failure.js'
import type { Failure, FailureCode } from '#shared/protocol/failure.js'
import { runWithObservationContext } from '#shared/observability/context.js'
import { redactText } from '#shared/observability/redact.js'
import type { EventLogger } from '#shared/observability/types.js'
import type { RequestContext } from './context.js'
import type { RouteSpec } from './routes.generated.js'
import type { RouteTableEntry } from './route-handlers.js'
import type { HttpState } from './state.js'
import { bindVerifiedModeling, type DelegationChannel } from './delegation-channel.js'
import {
  hasModelingField,
  readModelingHolder,
  stripModelingHolder,
} from '../core/dispatcher/modeling.js'

export interface RouteDef {
  method?: string | null
  paths?: string[]
  exact?: string
  prefix?: string
  fn: (ctx: RequestContext) => Promise<unknown> | unknown
}

export interface RouterDeps {
  HOST: string
  PORT: number
  table: readonly RouteTableEntry[]
  state: HttpState
  gate: (spec: RouteSpec, ctx: RequestContext) => Record<string, unknown> | null
  delegation?: DelegationChannel
  events?: EventLogger
  observations?: ObservationRegistry
  onFinalize?: (obs: FinalHttpObservation) => void
  now?: () => number
}

function matches(spec: RouteSpec, req: IncomingMessage, path: string): boolean {
  if (spec.method && req.method !== spec.method) return false
  if (spec.paths) return spec.paths.includes(path)
  return path === spec.exact || Boolean(spec.prefix && path.startsWith(spec.prefix))
}

function methodAllowed(spec: RouteSpec, path: string): boolean {
  if (spec.paths) return spec.paths.includes(path)
  return path === spec.exact || Boolean(spec.prefix && path.startsWith(spec.prefix))
}

function codeFix(code: FailureCode): string {
  const spec = FAILURE_CODES[code as keyof typeof FAILURE_CODES]
  return spec ? spec.fix : 'retry once; if it persists, collect the Gateway log'
}

function evidenceFor(
  requestId: string,
  route: string,
  method: string,
  path: string,
): Record<string, unknown> {
  return { requestId, route, method, path: path.slice(0, 256) }
}

function frameworkFailure(
  code: FailureCode,
  rootCause: string,
  requestId: string,
  route: string,
  method: string,
  path: string,
): Failure {
  const fix = codeFix(code)
  return failure(
    code,
    {
      root_cause: rootCause,
      fix,
      fallback: { kind: 'unavailable', summary: fix },
      evidence: evidenceFor(requestId, route, method, path),
    },
    { ...(code === 'body_too_large' ? { http: 413 } : {}) },
  )
}

function invalidJsonFailure(error: string, obs: HttpObservation, path: string): Failure {
  const fix = codeFix('invalid_params')
  const message = redactText(error).slice(0, 256)
  return failure(
    'invalid_params',
    {
      error: 'invalid_json',
      root_cause: 'invalid JSON request body: ' + message,
      fix,
      fallback: { kind: 'unavailable', summary: fix },
      evidence: evidenceFor(obs.requestId, obs.route, obs.method, path),
    },
    { legacyAliases: true },
  )
}

function bodyReadFailure(error: unknown, obs: HttpObservation, path: string): Failure {
  const fix = codeFix('invalid_params')
  const message = safeErrorMessage(error).slice(0, 512)
  return failure(
    'invalid_params',
    {
      error: message,
      root_cause: message,
      fix,
      fallback: { kind: 'unavailable', summary: fix },
      evidence: evidenceFor(obs.requestId, obs.route, obs.method, path),
    },
    { legacyAliases: true },
  )
}

function gateFailure(raw: Record<string, unknown>, obs: HttpObservation, path: string): Failure {
  const rawCode =
    typeof raw.code === 'string' && isFailureCode(raw.code) ? raw.code : 'internal_error'
  const code = rawCode as FailureCode
  const spec = FAILURE_CODES[code as keyof typeof FAILURE_CODES]
  const errorText = typeof raw.error === 'string' && raw.error ? raw.error : undefined
  const hintText = typeof raw.hint === 'string' && raw.hint ? raw.hint : undefined
  const rootCause =
    typeof raw.root_cause === 'string' && raw.root_cause
      ? raw.root_cause
      : (errorText ?? hintText ?? code)
  const fix = typeof raw.fix === 'string' && raw.fix ? raw.fix : (hintText ?? spec.fix)
  const rawEvidence =
    raw.evidence && typeof raw.evidence === 'object' && !Array.isArray(raw.evidence)
      ? (raw.evidence as Record<string, unknown>)
      : {}
  const details: Record<string, unknown> = {
    ...raw,
    root_cause: rootCause,
    fix,
    fallback:
      raw.fallback && typeof raw.fallback === 'object' && !Array.isArray(raw.fallback)
        ? raw.fallback
        : { kind: 'unavailable', summary: fix },
    evidence: {
      ...rawEvidence,
      ...evidenceFor(obs.requestId, obs.route, obs.method, path),
    },
  }
  if (errorText !== undefined) details.error = errorText
  if (hintText !== undefined) details.hint = hintText
  return failure(code, details, {
    http: 409,
    retryable: typeof raw.retryable === 'boolean' ? raw.retryable : undefined,
    legacyAliases: true,
  })
}

function logUnhandledError(obs: HttpObservation, error: unknown): void {
  obs.logEvent('error', 'http_unhandled_error', {
    errorCode: 'internal_error',
    error: redactText(safeErrorMessage(error)).slice(0, 512),
    stack: safeTraceback(error),
  })
}

function handleUnhandledError(
  res: ServerResponse,
  error: unknown,
  obs: HttpObservation,
  path: string,
): void {
  logUnhandledError(obs, error)
  const r = res as ServerResponse & { destroyed?: boolean }
  if (!r.headersSent && r.destroyed !== true && !obs.hasResponded()) {
    const body = failureFromUnknownWithContext(error, {
      requestId: obs.requestId,
      route: obs.route,
      method: obs.method,
    })
    const status = typeof body.http === 'number' ? body.http : 500
    json(res, status, body, obs)
    return
  }
  try {
    if (!r.writableEnded && r.destroyed !== true) r.end()
    else if (r.destroyed !== true) r.end()
  } catch {
    try {
      r.destroy?.()
    } catch {
      /* ignore */
    }
  }
  void path
}

interface MatchResult {
  matched?: RouteTableEntry
  pathMatched: boolean
  pathSpec?: RouteSpec
}

function findRoute(
  table: readonly RouteTableEntry[],
  req: IncomingMessage,
  path: string,
): MatchResult {
  let pathSpec: RouteSpec | undefined
  let pathMatched = false
  for (const entry of table) {
    const spec = entry.spec
    if (!methodAllowed(spec, path)) continue
    pathMatched = true
    pathSpec ??= spec
    if (!matches(spec, req, path)) continue
    return { matched: entry, pathMatched, pathSpec: spec }
  }
  return { pathMatched, pathSpec }
}

type ProofCheck = { ok: true; payload: Record<string, unknown> } | { ok: false; error: string }

function isModelingRequest(path: string, payload: Record<string, unknown>): boolean {
  return (path === '/plan' || path === '/act') && hasModelingField(payload)
}

async function checkModelingProof(
  deps: RouterDeps,
  req: IncomingMessage,
  caller: RequestContext['caller'],
  body: string,
  payload: Record<string, unknown>,
): Promise<ProofCheck> {
  const key = req.headers['x-dsh-delegation']
  const verified =
    caller && typeof key === 'string' && key
      ? await deps.delegation?.verifyModeling(caller, key, req.method || '', req.url || '/', body)
      : null
  if (!caller || !verified) return { ok: false, error: 'unverified supervised modeling call' }
  const holder = readModelingHolder(payload)
  if (!holder.ok || holder.holder === undefined) {
    bindVerifiedModeling(caller, verified)
    return { ok: true, payload }
  }
  bindVerifiedModeling(caller, { ...verified, holder: holder.holder })
  return { ok: true, payload: stripModelingHolder(payload) }
}

async function checkLegacyProof(
  deps: RouterDeps,
  req: IncomingMessage,
  caller: RequestContext['caller'],
  body: string,
): Promise<boolean> {
  const key = req.headers['x-dsh-delegation']
  if (key === undefined) return true
  return (
    !!caller &&
    typeof key === 'string' &&
    !!(await deps.delegation?.verify(caller, key, req.method || '', req.url || '/', body))
  )
}

async function handleMatched(
  entry: RouteTableEntry,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  deps: RouterDeps,
  obs: HttpObservation,
  seqRef: { value: number },
): Promise<void> {
  let body = ''
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      body = await readRequestBody(req)
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        json(
          res,
          413,
          frameworkFailure(
            'body_too_large',
            'payload too large',
            obs.requestId,
            obs.route,
            obs.method,
            path,
          ),
          obs,
        )
        return
      }
      const failureBody = bodyReadFailure(error, obs, path)
      json(res, 400, failureBody, obs)
      return
    }
  }
  const parsed = parseJsonBody(body)
  if (!parsed.ok) {
    obs.logEvent('warn', 'http_invalid_json', {
      errorCode: 'invalid_params',
      message: redactText(parsed.error).slice(0, 256),
    })
    json(res, 400, invalidJsonFailure(parsed.error, obs, path), obs)
    return
  }
  const caller = callerFromRequest(req)
  let payload = parsed.payload
  try {
    if (isModelingRequest(path, payload)) {
      const checked = await checkModelingProof(deps, req, caller, body, payload)
      if (!checked.ok) {
        json(
          res,
          409,
          gateFailure(
            { code: 'scope_forbidden', error: checked.error, stage: 'session' },
            obs,
            path,
          ),
          obs,
        )
        return
      }
      payload = checked.payload
    } else if (!(await checkLegacyProof(deps, req, caller, body))) {
      json(
        res,
        409,
        gateFailure(
          { code: 'scope_forbidden', error: 'unverified native delegation', stage: 'session' },
          obs,
          path,
        ),
        obs,
      )
      return
    }
  } catch (error) {
    handleUnhandledError(res, error, obs, path)
    return
  }
  seqRef.value += 1
  const snapshot = callerHeaderSnapshot(req)
  const ctx = createContext(req, res, {
    id: seqRef.value,
    requestId: obs.requestId,
    observation: obs,
    caller,
    headerSnapshot: snapshot,
    route: entry.spec,
    body,
    payload,
    query: url.searchParams,
    signal: null,
    deadline: Date.now() + 30000,
    url,
    path,
  })
  try {
    const gate = deps.gate(entry.spec, ctx)
    if (gate) {
      const body = gateFailure(gate, obs, path)
      const status = typeof body.http === 'number' ? body.http : 409
      json(res, status, body, obs)
      return
    }
    await entry.fn(ctx)
  } catch (error) {
    handleUnhandledError(res, error, obs, path)
  }
}

async function handleUnmatched(
  res: ServerResponse,
  match: MatchResult,
  path: string,
  obs: HttpObservation,
): Promise<void> {
  if (match.pathMatched) {
    json(
      res,
      405,
      frameworkFailure(
        'method_not_allowed',
        'method not allowed',
        obs.requestId,
        obs.route,
        obs.method,
        path,
      ),
      obs,
    )
    return
  }
  json(
    res,
    404,
    frameworkFailure('not_found', 'not found', obs.requestId, obs.route, obs.method, path),
    obs,
  )
}

export function createRouter(deps: RouterDeps) {
  const seqRef = { value: 0 }
  const registry = deps.observations ?? createObservationRegistry()
  return async function router(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://' + deps.HOST + ':' + String(deps.PORT))
    const path = url.pathname
    deps.state.bump(path)
    const match = findRoute(deps.table, req, path)
    const route = match.matched?.spec.id ?? match.pathSpec?.id ?? 'unmatched'
    const requestId = resolveRequestId(req.headers['x-request-id'])
    const snapshot = callerHeaderSnapshot(req)
    const method = normalizeHttpMethod(req.method)
    const obs = createHttpObservation({
      requestId,
      method: req.method || method,
      route,
      logger: deps.events,
      registry,
      onFinalize: deps.onFinalize,
      now: deps.now,
      caller: callerFromRequest(req),
      callerSnapshot: snapshot,
      path,
    })
    try {
      if (typeof res.setHeader === 'function') res.setHeader('x-request-id', requestId)
    } catch {
      /* fake responses may not support headers */
    }
    const attached = obs.attachResponse(res)
    const alsContext = {
      requestId,
      hostId: snapshot.hostId,
      sessionId: snapshot.dshSessionId,
      agentId: snapshot.agentId,
      agentRole: snapshot.agentRole,
      parentAgentId: snapshot.parentAgentId,
      callId: snapshot.callId,
      turnId: snapshot.turnId,
      route,
      method,
    }
    try {
      await runWithObservationContext(alsContext, async () => {
        if (match.matched) {
          await handleMatched(match.matched, req, res, url, path, deps, obs, seqRef)
        } else {
          await handleUnmatched(res, match, path, obs)
        }
      })
    } finally {
      if (!attached && !obs.isFinalized() && obs.hasResponded()) obs.finishDetached()
    }
  }
}
