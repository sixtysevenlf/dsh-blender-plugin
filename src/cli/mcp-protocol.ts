import { PLUGIN_VERSION } from '../constants.js'
import { asRecord, isRecord } from '../contracts/dynamic.js'

const versions = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const serverInfo = { name: 'dsh-blender', version: PLUGIN_VERSION }
const capabilities = { tools: { listChanged: false } }
const instructions =
  'Use blender_op(op="catalog") to discover operations. Prefer a connected Blender GUI for interactive work; use headless jobs when requested.'
const prefix = 'io.modelcontextprotocol/'

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}
export function badParams(): never {
  throw new RpcError(-32602, 'Invalid params')
}
export function isId(value: unknown): value is string | number {
  return typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value))
}
export function initialize(params: Record<string, unknown>) {
  const { protocolVersion, clientInfo } = params
  if (
    typeof protocolVersion !== 'string' ||
    !isRecord(params.capabilities) ||
    !isRecord(clientInfo) ||
    typeof clientInfo.name !== 'string' ||
    typeof clientInfo.version !== 'string'
  )
    badParams()
  return {
    protocolVersion: versions.includes(protocolVersion) ? protocolVersion : versions[0],
    capabilities,
    serverInfo,
    instructions,
  }
}

export function requestRevision(params: Record<string, unknown>) {
  if (params._meta !== undefined && !isRecord(params._meta)) badParams()
  const meta = asRecord(params._meta)
  const version = meta[prefix + 'protocolVersion']
  if (version === undefined) return
  if (version !== versions[0])
    throw new RpcError(-32022, 'Unsupported protocol version', {
      supported: versions,
      requested: version,
    })
  const info = meta[prefix + 'clientInfo']
  if (
    info !== undefined &&
    (!isRecord(info) || typeof info.name !== 'string' || typeof info.version !== 'string')
  )
    badParams()
  if (!isRecord(meta[prefix + 'clientCapabilities'])) badParams()
  return { client: String(asRecord(info).name ?? '') }
}

export function discovery() {
  return { supportedVersions: versions, capabilities, instructions }
}
export function modernResult(result: object, cacheable: boolean) {
  return {
    ...result,
    resultType: 'complete',
    ...(cacheable ? { ttlMs: 0, cacheScope: 'private' } : {}),
    _meta: { [prefix + 'serverInfo']: serverInfo },
  }
}
