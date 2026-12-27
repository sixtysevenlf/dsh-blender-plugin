// Gateway wiring helpers for the Tripo host module. The module instance is
// shared between the engine deps surface and the App, and only the App starts
// or disposes its background services (reconciler/mask streams/downloads).
import { createTripoModule } from './module.js'
import type { TripoModuleOptions } from './module.js'
import type { TripoModule } from './types.js'

/** Internal runtime type shared by Gateway engine deps and App lifecycle. */
export type TripoRuntime = TripoModule

export interface WireTripoOptions {
  home: string
  env?: Record<string, string | undefined>
  /** Pre-built module injection (tests/fakes); bypasses default vault/transport. */
  tripo?: TripoRuntime
  /** Forwarded to createTripoModule for production defaults or fake injection. */
  tripoOptions?: Partial<TripoModuleOptions>
}

/**
 * Resolve the one Tripo module instance owned by a Gateway App. Production
 * defaults use the profile home + process env (OS keyring vault + real transport);
 * tests inject a prebuilt module or fake vault/transport/env via tripoOptions.
 */
export function resolveGatewayTripo(options: WireTripoOptions): TripoRuntime {
  if (options.tripo) return options.tripo
  const merged: TripoModuleOptions = {
    home: options.home,
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.tripoOptions ?? {}),
  }
  return createTripoModule(merged)
}

export function wireTripo(options: WireTripoOptions): TripoRuntime {
  return resolveGatewayTripo(options)
}

export function createTripoRuntime(options: TripoModuleOptions): TripoRuntime {
  return createTripoModule(options)
}
