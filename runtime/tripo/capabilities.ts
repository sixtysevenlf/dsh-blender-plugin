// Declarative validation and catalog projection entry: re-exports the stable public surface.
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
export { buildCatalogView, outputSelectorsFor } from './capabilities-catalog.js'
