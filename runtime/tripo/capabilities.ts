// Declarative validation and catalog projection entry: owns catalog projection and re-exports validators.
import {
  TRIPO_DOCS_AS_OF,
  TRIPO_SOURCE_PATH,
  TRIPO_SOURCE_SHA256,
} from './capabilities.generated.js'
import type { TripoCapabilityId } from './capabilities.generated.js'
import { unsupportedCapability } from './errors.js'
import type {
  TripoCatalogCapability,
  TripoCatalogModel,
  TripoCatalogOperation,
  TripoCatalogView,
  TripoJson,
} from './types.js'
import { MANIFEST, CAPABILITIES, OPERATIONS, cloneJson } from './capabilities-core.js'
import type { FileOutcomeSpec, DataOutcomeSpec, CapabilitySpec } from './capabilities-core.js'

function catalogOperations(): TripoCatalogOperation[] {
  return OPERATIONS.map((op) => ({
    id: op.id,
    group: op.group,
    method: op.method as 'GET' | 'POST',
    path: op.path,
    entry: op.entry,
    ...(op.taskCapability ? { taskCapability: op.taskCapability as TripoCapabilityId } : {}),
    sourceUrls: [...op.sourceUrls],
    retryClass: op.retryClass as TripoCatalogOperation['retryClass'],
  }))
}

function catalogModels(): TripoCatalogModel[] {
  return MANIFEST.models.map((model) => ({
    id: model.id,
    selectable: model.selectable,
    params: cloneJson(model.params as TripoJson),
    billing: model.billing,
    sourceUrls: [...model.sourceUrls],
  }))
}

function catalogCapabilities(): TripoCatalogCapability[] {
  return MANIFEST.capabilities.map((cap) => ({
    id: cap.id,
    inputPolicy: cloneJson(cap.inputPolicy as unknown as TripoJson),
    outcome: cloneJson(cap.outcome as unknown as TripoJson),
    validation: cloneJson(cap.validation as unknown as TripoJson),
    billing: cloneJson(cap.billing as unknown as TripoJson),
    sourceUrls: [...cap.sourceUrls],
  }))
}

export function buildCatalogView(query?: {
  group?: string
  capability?: string
  model?: string
}): TripoCatalogView {
  let operations = catalogOperations()
  let models = catalogModels()
  let capabilities = catalogCapabilities()
  if (query?.capability !== undefined) {
    const id = query.capability
    operations = operations.filter(
      (op) => op.taskCapability === id || op.id === id || op.entry === id,
    )
    capabilities = capabilities.filter((cap) => cap.id === id)
    const cap = MANIFEST.capabilities.find((entry) => entry.id === id)
    const allowed = new Set(cap?.models ?? [])
    models = models.filter((model) => allowed.has(model.id))
  }
  if (query?.group !== undefined) {
    const group = query.group
    operations = operations.filter((op) => op.group === group)
    capabilities = capabilities.filter((cap) => {
      const spec = MANIFEST.capabilities.find((entry) => entry.id === cap.id)
      return spec?.group === group
    })
  }
  if (query?.model !== undefined) {
    const modelId = query.model
    models = models.filter((model) => model.id === modelId)
    capabilities = capabilities.filter((cap) => {
      const spec = MANIFEST.capabilities.find((entry) => entry.id === cap.id)
      return (
        spec?.models.includes(modelId) ||
        (modelId === 'default' && spec?.models.includes('default'))
      )
    })
    const capIds = new Set(capabilities.map((cap) => cap.id))
    operations = operations.filter((op) => !op.taskCapability || capIds.has(op.taskCapability))
  }
  return {
    docsAsOf: TRIPO_DOCS_AS_OF,
    sourcePath: TRIPO_SOURCE_PATH,
    sourceSha256: TRIPO_SOURCE_SHA256,
    operations,
    models,
    capabilities,
  }
}

export function outputSelectorsFor(capabilityId: string): {
  files: readonly FileOutcomeSpec[]
  data: readonly DataOutcomeSpec[]
  kind: CapabilitySpec['outcome']['kind']
} {
  const cap = CAPABILITIES.get(capabilityId)
  if (!cap) throw unsupportedCapability('capability', `unsupported capability: ${capabilityId}`)
  return { files: cap.outcome.files, data: cap.outcome.data, kind: cap.outcome.kind }
}

export {
  listCapabilities,
  getCapabilitySpec,
  listModels,
  getModelSpec,
  getOperationSpec,
  getInputFieldSpecs,
  normalizeFormat,
  formatInfo,
  filesManifest,
  isUuid,
  isFileToken,
  isPublicHttpUrl,
} from './capabilities-core.js'
export type {
  FieldSpec,
  InputPolicySpec,
  FileOutcomeSpec,
  DataOutcomeSpec,
  CapabilitySpec,
  ModelSpec,
} from './capabilities-core.js'
export { probeLocalFile } from './capabilities-probe.js'
export type { LocalFileInfo, ProbeOptions } from './capabilities-probe.js'
export type { ValidatedInput, ValidatedTripoRequest } from './capabilities-fields.js'
export { requireWorkspace, validateTripoRequest, prepareRequest } from './capabilities-request.js'
