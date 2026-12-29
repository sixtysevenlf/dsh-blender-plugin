/**
 * One Gateway binding shared by every host-side consumer.
 *
 * The public shape (supervisor/client/endpoint()/ensureReady()) is unchanged,
 * but a holder owns the current target. A port switch replaces only that
 * target; consumers are never reconstructed. During a switch every consumer
 * write/read entry fails fast with `switch_in_progress` instead of silently
 * reaching the old or new Gateway. `health()` stays raw for supervisor probes.
 */
import { failure } from '#shared/protocol/failure.js'
import type { Failure } from '#shared/protocol/failure.js'
import { probeGatewayHealth } from '../gateway-client/index.js'
import type {
  GatewayClient,
  GatewayRequest,
  BinaryResponse,
  GatewayResult,
} from '../gateway-client/index.js'
import type {
  EnsureResult,
  GatewayEnsureFailure,
  HostSupervisor,
  SwitchInProgressFailure,
  SwitchPhase,
} from '../supervisor.js'

export interface GatewayBinding {
  readonly supervisor: HostSupervisor
  readonly client: GatewayClient
  endpoint(): ReturnType<HostSupervisor['endpoint']>
  ensureReady(): Promise<EnsureResult>
}

export interface GatewayBindingTarget {
  supervisor: HostSupervisor
  client: GatewayClient
}

export interface BindingSwitchState {
  phase: SwitchPhase
  startedAt: number
  targetPort?: number
}

/**
 * Internal holder control. Deliberately not part of GatewayBinding's public
 * shape; only the port-switch orchestration and lifecycle/tests use it.
 */
export interface GatewayBindingControl {
  target(): GatewayBindingTarget
  rawClient(): GatewayClient
  setTarget(next: GatewayBindingTarget): void
  beginSwitch(state: BindingSwitchState): void
  setSwitchPhase(phase: SwitchPhase): void
  endSwitch(): void
  switching(): BindingSwitchState | null
}

const controls = new WeakMap<GatewayBinding, GatewayBindingControl>()

export function bindingControlFor(binding: GatewayBinding): GatewayBindingControl | null {
  return controls.get(binding) ?? null
}

export function switchInProgressFailure(state: BindingSwitchState): SwitchInProgressFailure {
  const where = state.targetPort === undefined ? '' : ' to port ' + String(state.targetPort)
  return {
    ok: false,
    stage: 'config',
    code: 'switch_in_progress',
    root_cause: 'Gateway 正在切换端口' + where + '（phase=' + state.phase + '）',
    fix: '等待端口切换完成，然后重试',
    fallback: {
      kind: 'unavailable',
      summary: '端口切换进行中；本次请求未发往旧或新 Gateway。',
    },
    evidence: {
      phase: state.phase,
      startedAt: state.startedAt,
      ...(state.targetPort === undefined ? {} : { targetPort: state.targetPort }),
    },
    retryable: true,
  }
}

export function switchInProgressClientFailure(state: BindingSwitchState): Failure {
  const shape = switchInProgressFailure(state)
  return failure(
    'switch_in_progress',
    {
      root_cause: shape.root_cause,
      fix: shape.fix,
      next_action: shape.fix,
      fallback: shape.fallback,
      evidence: shape.evidence,
    },
    { stage: 'config', http: 409, retryable: true },
  )
}

export function createGatewayBinding(
  supervisor: HostSupervisor,
  client: GatewayClient,
): GatewayBinding {
  let target: GatewayBindingTarget = { supervisor, client }
  let switching: BindingSwitchState | null = null

  const proxy: GatewayClient = {
    health: (signal) => target.client.health(signal),
    probeHealth: (signal) => probeGatewayHealth(target.client, signal),
    async requestJson<T>(req: GatewayRequest, signal?: AbortSignal): Promise<GatewayResult<T>> {
      if (switching) return { ok: false, failure: switchInProgressClientFailure(switching) }
      return target.client.requestJson<T>(req, signal)
    },
    async requestNdjson<T>(
      req: GatewayRequest,
      onEvent: (event: T) => void,
      signal?: AbortSignal,
    ): Promise<GatewayResult<void>> {
      if (switching) return { ok: false, failure: switchInProgressClientFailure(switching) }
      return target.client.requestNdjson<T>(req, onEvent, signal)
    },
    async requestBytes(
      req: GatewayRequest,
      signal?: AbortSignal,
    ): Promise<GatewayResult<BinaryResponse>> {
      if (switching) return { ok: false, failure: switchInProgressClientFailure(switching) }
      return target.client.requestBytes(req, signal)
    },
  }

  const binding: GatewayBinding = {
    get supervisor() {
      return target.supervisor
    },
    get client() {
      return proxy
    },
    endpoint: () => target.supervisor.endpoint(),
    async ensureReady() {
      if (switching) {
        const failureShape: GatewayEnsureFailure = switchInProgressFailure(switching)
        return { ok: false, failure: failureShape }
      }
      return target.supervisor.ensureReady()
    },
  }

  const control: GatewayBindingControl = {
    target: () => target,
    rawClient: () => target.client,
    setTarget(next) {
      target = next
    },
    beginSwitch(state) {
      if (switching) throw new Error('switch_in_progress')
      switching = { ...state }
    },
    setSwitchPhase(phase) {
      if (switching) switching = { ...switching, phase }
    },
    endSwitch() {
      switching = null
    },
    switching: () => (switching ? { ...switching } : null),
  }
  controls.set(binding, control)
  return binding
}
