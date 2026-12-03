import { asRecord, isRecord } from '../contracts/dynamic.js'
import { toolInputSchema } from './arguments.js'
import { callManager, type RequestId, type SessionOptions } from './mcp-calls.js'
import {
  badParams,
  discovery,
  initialize,
  isId,
  modernResult,
  requestRevision,
  RpcError,
} from './mcp-protocol.js'

export function createSession(options: SessionOptions) {
  const calls = callManager(options)
  const tools = [...options.tools.values()].map((def) => ({
    name: def.name,
    description: def.description,
    inputSchema: toolInputSchema(def),
  }))
  let client: string | undefined
  async function dispatch(method: string, id: RequestId, params: Record<string, unknown>) {
    const revision = requestRevision(params)
    if (method === 'initialize') {
      const result = initialize(params)
      client = String(asRecord(params.clientInfo).name)
      return result
    }
    if (method === 'server/discover') {
      if (!revision) badParams()
      return modernResult(discovery(), true)
    }
    if (method === 'ping' && !revision) return {}
    if (method !== 'tools/list' && method !== 'tools/call')
      throw new RpcError(-32601, 'Method not found')
    if (!revision && client === undefined)
      throw new RpcError(-32600, 'Initialize the session first')
    if (method === 'tools/list') {
      if (params.cursor !== undefined && typeof params.cursor !== 'string') badParams()
      return revision ? modernResult({ tools }, true) : { tools }
    }
    const def = typeof params.name === 'string' ? options.tools.get(params.name) : undefined
    if (!def || (params.arguments !== undefined && !isRecord(params.arguments))) badParams()
    const result = await calls.call(
      id,
      def,
      params.arguments ?? {},
      revision?.client ?? client ?? '',
    )
    return result && revision ? modernResult(result, false) : result
  }
  async function handle(line: string) {
    let id: RequestId | null = null
    try {
      let request: unknown
      try {
        request = JSON.parse(line)
      } catch {
        throw new RpcError(-32700, 'Parse error')
      }
      if (!isRecord(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string')
        throw new RpcError(-32600, 'Invalid Request')
      if (!Object.hasOwn(request, 'id')) {
        const target = asRecord(request.params).requestId
        if (request.method === 'notifications/cancelled' && isId(target)) calls.cancel(target)
        return
      }
      if (!isId(request.id)) throw new RpcError(-32600, 'Invalid request id')
      id = request.id
      if (calls.has(id)) throw new RpcError(-32600, 'Duplicate active request id')
      if (request.params !== undefined && !isRecord(request.params)) badParams()
      const result = await dispatch(request.method, id, asRecord(request.params))
      if (result !== undefined) return { jsonrpc: '2.0', id, result }
    } catch (error) {
      const { code, message, data } =
        error instanceof RpcError ? error : new RpcError(-32603, 'Internal error')
      return { jsonrpc: '2.0', id, error: { code, message, data } }
    }
  }
  return { handle, close: calls.close }
}
