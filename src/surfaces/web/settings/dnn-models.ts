/**
 * Generic model metadata and legacy YOLOv5 preset display (tasks 6.7/6.8).
 * Pure rendering: never downloads weights, never treats an unverified/candidate
 * snapshot as ready, and keeps legacy preset license/source/confirmation.
 */
import { asArray, asRecord } from '../../../contracts/dynamic.js'
import type { ReactLike } from '../context.js'
import {
  dnnFormatBytes,
  dnnModelOptions,
  type DnnModelOption,
} from '../../../features/dnn/client.js'
import { dnnPinReport } from '../../../features/dnn/pins.js'

type Element = ReturnType<ReactLike['createElement']>

let react: ReactLike

export function bindDnnModels(React: ReactLike): void {
  react = React
}

export type ModelVerification = 'verified' | 'unverified' | 'unsupported'

export interface ModelMetadataRow {
  id: string
  version: string
  task: string
  adapterId: string
  adapterVersion: number | string | null
  format: string
  source: string
  verification: ModelVerification
  configured: boolean
}

export interface LegacyPresetRow extends DnnModelOption {
  filename: string
  source: string
  license: string
  bytes: number | null
  sizeText: string
  sha256: string | null
  verified: boolean
  requiresConfirmation: true
}

function statusRecord(status: unknown): Record<string, unknown> {
  return asRecord(status)
}

function collectEntries(status: unknown): unknown[] {
  const s = statusRecord(status)
  const out: unknown[] = []
  const pushList = (value: unknown): void => {
    for (const item of asArray(value)) out.push(item)
  }
  pushList(asRecord(asRecord(s.dnn).models).entries)
  const dnnCatalog = asRecord(asRecord(asRecord(s.dnn).models).catalog)
  pushList(dnnCatalog.entries)
  const catalog = asRecord(asRecord(s.models).catalog)
  pushList(catalog.entries)
  const runtimeCatalog = asRecord(asRecord(s.runtime).models)
  pushList(runtimeCatalog.entries)
  pushList(asRecord(runtimeCatalog.catalog).entries)
  pushList(s.configuredModels)
  const dnnModels = asRecord(asRecord(s.dnn).models)
  pushList(dnnModels.configuredModels)
  pushList(dnnModels.manifests)
  return out
}

function verificationFromEntry(entry: Record<string, unknown>): ModelVerification {
  const level = String(
    entry.status ??
      asRecord(entry.verification).level ??
      entry.verificationLevel ??
      (typeof entry.verification === 'string' ? entry.verification : ''),
  ).toLowerCase()
  if (level === 'verified') return 'verified'
  if (level === 'unsupported') return 'unsupported'
  return 'unverified'
}

export function modelMetadataList(status: unknown): ModelMetadataRow[] {
  const s = statusRecord(status)
  const dnnModels = asRecord(asRecord(s.dnn).models)
  const configuredId = String(dnnModels.configured || asRecord(s.models).configured || '')
  const rows: ModelMetadataRow[] = []
  const seen = new Set<string>()
  for (const raw of collectEntries(s)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = asRecord(raw)
    const id = String(entry.id || entry.model || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    const adapter = asRecord(entry.adapter)
    const sourceRaw = String(entry.source || 'manifest')
    const source = sourceRaw === 'models.yml' || entry.legacy === true ? 'legacy' : sourceRaw
    const legacy = source === 'legacy'
    const adapterVersionRaw = adapter.version ?? entry.adapterVersion ?? (legacy ? 1 : null)
    const adapterVersion =
      typeof adapterVersionRaw === 'number' && Number.isFinite(adapterVersionRaw)
        ? adapterVersionRaw
        : adapterVersionRaw === null || adapterVersionRaw === undefined
          ? null
          : String(adapterVersionRaw)
    rows.push({
      id,
      version: String(entry.version || 'unknown'),
      task: String(entry.task || (legacy ? 'object_detection' : 'unknown')),
      adapterId: String(
        adapter.id || entry.adapterId || (legacy ? 'detect.yolov5_raw' : 'unknown'),
      ),
      adapterVersion,
      format: String(entry.format || 'unknown'),
      source,
      verification: verificationFromEntry(entry),
      configured: configuredId === id,
    })
  }
  return rows
}

export function modelVerificationLabel(status: ModelVerification): {
  status: ModelVerification
  label: string
  color: string
  readyGreen: boolean
} {
  if (status === 'verified') {
    return { status, label: '已验证', color: '#2da44e', readyGreen: true }
  }
  if (status === 'unsupported') {
    return { status, label: '不支持', color: '#d33', readyGreen: false }
  }
  return {
    status,
    label: '未验证（快照未验不作为可用）',
    color: '#9a6700',
    readyGreen: false,
  }
}

export function legacyPresetRows(status: unknown): LegacyPresetRow[] {
  const s = statusRecord(status)
  const downloadable = new Map<string, Record<string, unknown>>()
  for (const raw of asArray(s.downloadable)) {
    const item = asRecord(raw)
    const id = String(item.id || '')
    if (id) downloadable.set(id, item)
  }
  const pins = dnnPinReport()
  const options = dnnModelOptions()
  return options.map((option) => {
    const pin = pins.find((item) => item.id === option.id)
    const statusRow = downloadable.get(option.id) ?? {}
    const bytesRaw = statusRow.bytes ?? pin?.bytes ?? null
    const bytes = typeof bytesRaw === 'number' && Number.isFinite(bytesRaw) ? bytesRaw : null
    const sha = statusRow.sha256 ?? pin?.sha256 ?? null
    return {
      ...option,
      filename: String(statusRow.filename || pin?.filename || option.id + '.onnx'),
      source: String(statusRow.source || pin?.source || 'ultralytics/yolov5 v7.0'),
      license: String(statusRow.license || pin?.license || 'GPL-3.0'),
      bytes,
      sizeText: bytes !== null ? dnnFormatBytes(bytes) : '大小未采集',
      sha256: typeof sha === 'string' && sha ? sha : null,
      verified: statusRow.verified === true || pin?.verified === true,
      requiresConfirmation: true,
    }
  })
}

export interface DnnModelsPanelProps {
  status?: unknown
  models?: readonly ModelMetadataRow[]
  disabled?: boolean
  onOpenDownload?(): void
}

export function DnnModelsPanel(props: DnnModelsPanelProps): Element {
  const rows: readonly ModelMetadataRow[] = props.models ?? modelMetadataList(props.status)
  const presets = legacyPresetRows(props.status)
  const modelRows: Element[] = []
  if (rows.length === 0) {
    modelRows.push(
      react.createElement(
        'div',
        { key: 'models-empty', style: { fontSize: 11, color: 'var(--dsh-text-secondary, #888)' } },
        '当前快照未发现通用模型清单或 legacy 条目；documents 中的 model.json 需放入共享模型目录后由后端发现。',
      ),
    )
  }
  for (const row of rows) {
    const badge = modelVerificationLabel(row.verification)
    modelRows.push(
      react.createElement(
        'div',
        {
          key: 'model-' + row.id,
          style: {
            borderTop: '1px solid var(--dsh-border, rgba(127,127,127,.15))',
            padding: '5px 0',
            fontSize: 11,
            lineHeight: 1.5,
          },
        },
        react.createElement(
          'div',
          { style: { display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' } },
          react.createElement('span', { style: { fontWeight: 600 } }, row.id + ' @ ' + row.version),
          react.createElement('span', { style: { color: badge.color } }, badge.label),
          row.configured
            ? react.createElement('span', { style: { color: '#6e7781' } }, '当前配置模型')
            : null,
        ),
        react.createElement(
          'div',
          null,
          'task=' +
            row.task +
            ' · adapter=' +
            row.adapterId +
            (row.adapterVersion !== null ? '@' + String(row.adapterVersion) : '') +
            ' · format=' +
            row.format +
            ' · source=' +
            row.source,
        ),
      ),
    )
  }
  const presetRows = presets.map((preset) =>
    react.createElement(
      'div',
      {
        key: 'preset-' + preset.id,
        style: { fontSize: 11, lineHeight: 1.5, padding: '3px 0' },
      },
      preset.label +
        ' · source=' +
        preset.source +
        ' · license=' +
        preset.license +
        ' · ' +
        preset.filename +
        ' · ' +
        preset.sizeText +
        (preset.sha256 ? ' · sha256=' + preset.sha256 : ' · sha256 未采集') +
        ' · 下载需人工确认',
    ),
  )
  return react.createElement(
    'section',
    { 'data-dnn-models': 'true', style: { marginTop: 10, fontSize: 12 } },
    react.createElement(
      'div',
      { style: { fontWeight: 600 } },
      '模型与任务（通用 manifest / legacy 预设）',
    ),
    react.createElement(
      'div',
      {
        style: {
          fontSize: 11,
          marginTop: 4,
          lineHeight: 1.6,
          color: 'var(--dsh-text-secondary, #888)',
        },
      },
      '展示后端报告的真实 task / adapter / format 与三态验证结果；快照未验证或候选不作为可用；不会自动下载模型或权重。',
    ),
    ...modelRows,
    react.createElement(
      'div',
      { style: { fontWeight: 600, marginTop: 8 } },
      '旧预设（YOLOv5 v7.0，GPL-3.0，来源 ultralytics/yolov5 v7.0）',
    ),
    react.createElement(
      'div',
      { style: { fontSize: 11, color: 'var(--dsh-text-secondary, #888)' } },
      '旧 YOLOv5 预设仍保留；下载前必须在确认弹窗人工确认，不自动下载。',
    ),
    ...presetRows,
    props.onOpenDownload
      ? react.createElement(
          'button',
          {
            type: 'button',
            disabled: !!props.disabled,
            onClick: () => props.onOpenDownload?.(),
            style: { marginTop: 6, fontSize: 11 },
          },
          '查看预设下载确认…',
        )
      : null,
  )
}
