// Structured add-on channel error + classification shared by transport and engine.
export interface GatewayChannelErrorDetails {
  instanceId?: string
  instanceIds?: string[]
  requestId?: string
  addonRequestId?: string
  retryable?: boolean
  fix?: string
  evidence?: Record<string, unknown>
  cause?: unknown
  rootCause?: string
  root_cause?: string
}

export class GatewayChannelError extends Error {
  stage: string
  code: string
  instanceId?: string
  instanceIds?: string[]
  requestId?: string
  addonRequestId?: string
  retryable?: boolean
  fix?: string
  evidence?: Record<string, unknown>
  cause?: unknown
  rootCause?: string
  root_cause?: string

  constructor(
    stage: string,
    code: string,
    message: string,
    instanceIdsOrDetails?: string[] | GatewayChannelErrorDetails,
    details?: GatewayChannelErrorDetails,
  ) {
    super(message)
    this.name = 'GatewayChannelError'
    this.stage = stage
    this.code = code
    if (Array.isArray(instanceIdsOrDetails)) {
      this.instanceIds = instanceIdsOrDetails.slice()
    } else if (instanceIdsOrDetails && typeof instanceIdsOrDetails === 'object') {
      Object.assign(this, instanceIdsOrDetails)
    }
    if (details && typeof details === 'object') Object.assign(this, details)
  }
}

const TRANSPORT_CODES = new Set([
  'addon_timeout',
  'connection_closed',
  'addon_disconnected',
  'instance_disconnected',
  'addon_write_failed',
  'addon_connect_failed',
  'handshake_failed',
  'ambiguous_instance',
  'invalid_response',
  'gateway_closed',
  'no_addon',
  'instance_not_found',
])

const RETRYABLE_CODES = new Set([
  'addon_timeout',
  'connection_closed',
  'addon_disconnected',
  'instance_disconnected',
  'addon_write_failed',
  'addon_connect_failed',
  'handshake_failed',
  'gateway_closed',
  'invalid_response',
])

const FIX_BY_CODE: Record<string, string> = {
  addon_timeout: 'check the addon main thread or raise the timeout; inspect the Gateway log',
  addon_write_failed: 'check the addon WebSocket connection and retry',
  addon_disconnected: 'wait for Blender add-on to reconnect, then retry',
  instance_disconnected: 'wait for the Blender instance to reconnect, then retry',
  gateway_closed: 'restart the Gateway and retry',
  no_addon: 'start Blender and connect DSH Blender Bridge 2.2.0 (protocol 13)',
  ambiguous_instance: 'pass an explicit instanceId for the target Blender instance',
  instance_not_found: 'use a connected ready instanceId from the addon registry',
  invalid_response: 'check the add-on protocol/version and the Gateway log',
  handshake_failed: 'check the add-on version and reconnect',
}

export function defaultRetryableForCode(code: string): boolean {
  return RETRYABLE_CODES.has(code)
}

export function defaultFixForCode(code: string): string | undefined {
  return FIX_BY_CODE[code]
}

export function makeChannelError(
  stage: string,
  code: string,
  message: string,
  details: GatewayChannelErrorDetails = {},
): GatewayChannelError {
  const retryable = details.retryable ?? defaultRetryableForCode(code)
  const fix = details.fix ?? defaultFixForCode(code)
  return new GatewayChannelError(stage, code, message, {
    ...details,
    retryable,
    ...(fix ? { fix } : {}),
  })
}

export interface AddonFailureClassification {
  kind: 'transport' | 'timeout' | 'business'
  transport: boolean
  timeout: boolean
  code?: string
  stage?: string
  retryable?: boolean
}

/** Classify by structured GatewayChannelError fields only (never message regex). */
export function classifyAddonFailure(error: unknown): AddonFailureClassification {
  const err =
    error && typeof error === 'object'
      ? (error as Partial<GatewayChannelError> & { name?: string; message?: string })
      : null
  const isChannel =
    error instanceof GatewayChannelError ||
    (err !== null && (err.name === 'GatewayChannelError' || typeof err.code === 'string'))
  if (!isChannel) {
    return { kind: 'business', transport: false, timeout: false }
  }
  const code = typeof err!.code === 'string' ? err!.code : ''
  const stage = typeof err!.stage === 'string' ? err!.stage : ''
  const timeout = code.includes('timeout')
  const transport =
    timeout ||
    TRANSPORT_CODES.has(code) ||
    stage === 'transport' ||
    (err!.retryable === true &&
      stage !== 'bpy' &&
      stage !== 'session' &&
      stage !== 'config' &&
      stage !== 'handshake')
  return {
    kind: timeout ? 'timeout' : transport ? 'transport' : 'business',
    transport,
    timeout,
    ...(code ? { code } : {}),
    ...(stage ? { stage } : {}),
    ...(typeof err!.retryable === 'boolean' ? { retryable: err!.retryable } : {}),
  }
}
