/**
 * Read-only host-side projection of the model directory for DNN probe display.
 *
 * The Python one-shot probe remains the semantic authority for manifest schema,
 * adapter resolution, format loaders and labels validation. This module gives
 * runtime callers/tests a bounded, side-effect-free summary built on the same
 * host model-catalog scan: it never loads a model, starts a worker, creates a
 * session, registers an EP, allocates a GPU or writes runtime state. Entries
 * are advisory (`unverified`), never treated as executable/verified.
 */
import {
  scanModelCatalog,
  type ModelCatalogDiagnostic,
  type ModelCatalogScanOptions,
} from './model-catalog.js'

export interface ProbeModelIssue {
  manifest: string
  model: string | null
  code: string
  message: string
  field: string
  details: Record<string, unknown>
}

export interface ProbeModelEntry {
  id: string
  format: string | null
  task: string | null
  adapter: { id: string; version: number } | null
  manifest: string | null
  verification: 'unverified'
}

export interface ProbeModelSummary {
  dir: string
  exists: boolean
  manifests: number
  valid: ProbeModelEntry[]
  issues: ProbeModelIssue[]
  legacyModelsYml: boolean
  verification: 'unverified'
}

function issueFromDiagnostic(
  diagnostic: ModelCatalogDiagnostic,
  scan: ModelCatalogScanSnapshot,
): ProbeModelIssue {
  const manifest = diagnostic.manifest ?? ''
  const owner = scan.entries.find(
    (entry) => entry.source === 'manifest' && (entry.manifestPath ?? '') === manifest,
  )
  return {
    manifest,
    model: owner && owner.state === 'unconfigured' ? owner.id : null,
    code: diagnostic.code,
    message: diagnostic.message,
    field: diagnostic.field ?? 'manifest',
    details: {
      ...(manifest ? { manifest } : {}),
      ...(diagnostic.field ? { field: diagnostic.field } : {}),
      ...(diagnostic.actual !== undefined ? { actual: diagnostic.actual } : {}),
      ...(diagnostic.limit !== undefined ? { limit: diagnostic.limit } : {}),
    },
  }
}

interface ModelCatalogScanSnapshot {
  entries: Array<{
    id: string
    source: 'manifest' | 'models.yml'
    state: 'unchecked' | 'unconfigured'
    manifestPath: string | null
  }>
}

/**
 * Scan the shared models directory without touching any model bytes.
 * `legacyIds` may be supplied by callers that already read models.yml keys.
 */
export function probeModelDirectory(
  modelsDir: string,
  options: ModelCatalogScanOptions = {},
): ProbeModelSummary {
  const scan = scanModelCatalog(modelsDir, options)
  const snapshot: ModelCatalogScanSnapshot = { entries: scan.entries }
  const valid: ProbeModelEntry[] = scan.entries
    .filter((entry) => entry.source === 'manifest' && entry.state === 'unchecked')
    .map((entry) => ({
      id: entry.id,
      format: entry.format,
      task: entry.task,
      adapter: entry.adapter,
      manifest: entry.manifestPath,
      verification: 'unverified' as const,
    }))
  const issues = scan.diagnostics.map((diagnostic) => issueFromDiagnostic(diagnostic, snapshot))
  return {
    dir: scan.dir,
    exists: scan.exists,
    manifests: scan.manifestCandidates,
    valid,
    issues,
    legacyModelsYml: scan.modelsYml,
    verification: 'unverified',
  }
}

/** Project the summary into the same probe check shape used by probe.py/dnn.probe. */
export function projectProbeModelCheck(
  summary: ProbeModelSummary,
  dnnEnabled: boolean,
): {
  id: 'model_manifest'
  label: string
  status: 'pass' | 'warn' | 'fail'
  detail: string
  fix: string
  details: Record<string, unknown>
} {
  const details: Record<string, unknown> = {
    discovered: summary.manifests,
    valid: summary.valid,
    issues: summary.issues,
    legacyModelsYml: summary.legacyModelsYml,
    verification: 'unverified',
  }
  if (summary.issues.length > 0) {
    return {
      id: 'model_manifest',
      label: 'model manifest',
      status: dnnEnabled ? 'fail' : 'warn',
      detail:
        '发现 ' +
        String(summary.manifests) +
        ' 个 model.json，' +
        String(summary.valid.length) +
        ' 个有效，' +
        String(summary.issues.length) +
        ' 个问题',
      fix: '修正 model.json/引用文件/资产/adapter/格式问题；详见 details.issues',
      details,
    }
  }
  if (summary.manifests > 0) {
    return {
      id: 'model_manifest',
      label: 'model manifest',
      status: 'pass',
      detail:
        '发现 ' +
        String(summary.manifests) +
        ' 个有效 model.json manifest：' +
        summary.valid.map((item) => item.id).join(', '),
      fix: '',
      details,
    }
  }
  return {
    id: 'model_manifest',
    label: 'model manifest',
    status: 'warn',
    detail: '未发现 model.json manifest；legacy models.yml 单独校验',
    fix: '如需通用模型，添加 model.json manifest；见 docs/vision-models.md',
    details,
  }
}
