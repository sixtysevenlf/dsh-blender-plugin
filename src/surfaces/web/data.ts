/**
 * Browser transport and data logic for the Blender web surface.
 *
 * Composition only: each concern lives in data/*.ts; no React here and every
 * fetch folds failures into a value instead of throwing.
 */
import { asRecord } from '../../contracts/dynamic.js'
import { createMentions, type MentionsApi } from './data/mentions.js'
import { createSelection, type SelectionApi } from './data/selection.js'
import { createSessionFallback, type SessionApi } from './data/session.js'
import { createTransport, type TransportApi } from './data/transport.js'
import {
  createUiDiagnostics,
  showAndReportUiError,
  type UiDiagnostics,
  type UiErrorInput,
  type UiReportResult,
} from './ui-diagnostics.js'

export * from './data/constants.js'

export interface DataApi extends TransportApi, SelectionApi, MentionsApi, SessionApi {
  uiDiagnostics: UiDiagnostics
  createUiRequestId(): string
  reportUiError(input: UiErrorInput): Promise<UiReportResult>
  installUiDiagnostics(): () => void
  disposeUiDiagnostics(): void
  setUiDiagnosticsNotify(notify: ((text: string) => void) | null): void
}

export function createData(): DataApi {
  const transport = createTransport()
  const diagnostics = createUiDiagnostics({ getRpc: () => transport.getPresenceRpc() })
  const legacyNotifyError = transport.notifyError
  const notifyError = (deps: unknown, message: string): void => {
    const text = String(message ?? '')
    if (!transport.getPresenceRpc()) {
      legacyNotifyError(deps, text)
      return
    }
    const record = asRecord(deps)
    const input = asRecord(record.fallbackInput)
    const notify =
      typeof input.notify === 'function'
        ? (display: string) => {
            ;(input.notify as (level: string, text: string) => void)('error', display)
          }
        : undefined
    showAndReportUiError(diagnostics, {
      view: 'selection',
      action: 'notify',
      phase: 'event',
      errorName: 'Error',
      message: text,
      notify,
    })
  }
  return {
    ...transport,
    ...createSelection(),
    ...createMentions(transport),
    ...createSessionFallback(transport),
    notifyError,
    uiDiagnostics: diagnostics,
    createUiRequestId: () => diagnostics.createRequestId(),
    reportUiError: (input) => diagnostics.reportUiError(input),
    installUiDiagnostics: () => diagnostics.installGlobalErrorHandlers(),
    disposeUiDiagnostics: () => diagnostics.dispose(),
    setUiDiagnosticsNotify: (fn) => {
      if (typeof diagnostics.setNotify === 'function') diagnostics.setNotify(fn)
    },
  }
}
