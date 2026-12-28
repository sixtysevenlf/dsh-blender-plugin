import type { ServerResponse, IncomingMessage } from 'node:http'
import { errorMessage, errorField } from '../core/json.js'
import { failureFromUnknownWithContext } from '#shared/protocol/failure.js'
import type { HttpObservation } from './observation.js'
import { safeErrorMessage, safeTraceback } from './observation.js'
import { redactText } from '#shared/observability/redact.js'

function responseHeaders(
  extra: Record<string, string>,
  obs?: HttpObservation,
): Record<string, string> {
  return {
    ...extra,
    ...(obs ? { 'x-request-id': obs.requestId } : {}),
  }
}

function canWrite(res: ServerResponse): boolean {
  const r = res as ServerResponse & { destroyed?: boolean }
  return !res.headersSent && !res.writableEnded && r.destroyed !== true
}

function json(res: ServerResponse, code: number, obj: unknown, obs?: HttpObservation): void {
  if (obs && obs.hasResponded()) return
  if (obs) obs.recordResponse(code, obj)
  if (!canWrite(res)) return
  obs?.recordResponse(code, obj)
  const body = JSON.stringify(obj)
  res.writeHead(
    code,
    responseHeaders(
      {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
      obs,
    ),
  )
  res.end(body)
}

function rawResponse(
  res: ServerResponse,
  code: number,
  headers: Record<string, string>,
  body?: string | Buffer,
  obs?: HttpObservation,
): void {
  if (obs && obs.hasResponded()) return
  let parsed: unknown
  if (typeof body === 'string' && body.trim().startsWith('{')) {
    try {
      parsed = JSON.parse(body)
    } catch {
      parsed = undefined
    }
  }
  if (obs) obs.recordResponse(code, parsed)
  if (!canWrite(res)) return
  res.writeHead(code, responseHeaders(headers, obs))
  res.end(body)
}

function streamFailureBody(error: unknown, obs?: HttpObservation): Record<string, unknown> {
  const body = failureFromUnknownWithContext(error, {
    requestId: obs?.requestId,
    route: obs?.route,
    method: obs?.method,
    http: 200,
  })
  const evidence =
    body.evidence && typeof body.evidence === 'object' && !Array.isArray(body.evidence)
      ? { ...(body.evidence as Record<string, unknown>), reason: 'stream_failed' }
      : { reason: 'stream_failed' }
  return { ...body, evidence }
}

function logStreamFailed(obs: HttpObservation | undefined, error: unknown, code: string): void {
  if (!obs) return
  obs.logEvent('error', 'http_stream_failed', {
    outcome: 'stream_failed',
    errorCode: code,
    message: redactText(safeErrorMessage(error)).slice(0, 512),
    stack: safeTraceback(error),
  })
}

async function streamJson(
  res: ServerResponse,
  producer: () => Promise<unknown>,
  hbMs = 15000,
  obs?: HttpObservation,
): Promise<unknown> {
  const t0 = Date.now()
  obs?.startStream(hbMs)
  if (canWrite(res)) {
    res.writeHead(
      200,
      responseHeaders(
        {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-dsh-stream': '1',
        },
        obs,
      ),
    )
  }
  let done = false
  const hb = setInterval(() => {
    if (done) return
    try {
      res.write(JSON.stringify({ heartbeat: true, elapsedMs: Date.now() - t0 }) + '\n')
      obs?.markStreamProgress()
    } catch (error) {
      done = true
      clearInterval(hb)
      obs?.markStreamFailure(error, 'internal_error')
      logStreamFailed(obs, error, 'internal_error')
    }
  }, hbMs)
  const finishStream = (): void => {
    done = true
    clearInterval(hb)
  }
  const writeTerminal = (obj: unknown): void => {
    if (res.writableEnded || (res as ServerResponse & { destroyed?: boolean }).destroyed) return
    try {
      res.write(JSON.stringify(obj) + '\n')
    } catch (error) {
      obs?.markStreamFailure(error, 'internal_error')
      logStreamFailed(obs, error, 'internal_error')
    }
  }
  let obj: unknown
  let failed: unknown = null
  try {
    obj = await producer()
  } catch (error) {
    failed = error
    obj = streamFailureBody(error, obs)
  }
  finishStream()
  if (failed !== null) {
    const code =
      obj && typeof obj === 'object' && typeof (obj as { code?: unknown }).code === 'string'
        ? (obj as { code: string }).code
        : 'internal_error'
    obs?.markStreamFailure(failed, code)
    logStreamFailed(obs, failed, code)
  } else {
    obs?.recordStreamResult(obj)
  }
  if (canWrite(res) || res.headersSent) {
    writeTerminal(obj)
  }
  try {
    if (!res.writableEnded) res.end()
  } catch (error) {
    obs?.markStreamFailure(error, 'internal_error')
    logStreamFailed(obs, error, 'internal_error')
  }
  return obj
}

function readBody(req: IncomingMessage, limit = 1 << 22): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0
    let settled = false
    const chunks: Buffer[] = []
    const onData = (c: Buffer) => {
      n += c.length
      if (n > limit) {
        if (settled) return
        settled = true
        req.off('data', onData)
        reject(new Error('body too large'))
        try {
          req.resume()
        } catch {
          /* drain is best effort */
        }
        return
      }
      chunks.push(c)
    }
    req.on('data', onData)
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
  })
}
// CORS 控制浏览器对响应的读取，不是身份验证，也不阻止非浏览器客户端伪造 Origin。
const HOST_ORIGIN_RE = /^(http:\/\/(127\.0\.0\.1|localhost)(:\d+)?|dsh-app:\/\/app)$/
function hostCorsHeaders(origin: unknown): Record<string, string> {
  const h: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  }
  if (origin && HOST_ORIGIN_RE.test(String(origin)))
    h['Access-Control-Allow-Origin'] = String(origin)
  return h
}
function hostErrText(e: unknown): string {
  return errorMessage(e)
}
/** `@` 提及的 limit：夹到 [1,1000]，默认 200（旧 viewstore 口径，路由还在用）。 */
function clampItemsLimit(v: unknown, dflt = 200): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return dflt
  return Math.max(1, Math.min(1000, Math.round(n)))
}
function hostNormEmpty(v: unknown): unknown {
  return v === '' || v == null ? null : v
}

export {
  json,
  rawResponse,
  streamJson,
  readBody,
  hostCorsHeaders,
  hostErrText,
  clampItemsLimit,
  hostNormEmpty,
  streamFailureBody,
  errorField,
}
