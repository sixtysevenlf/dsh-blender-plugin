import { describe, expect, it } from 'vitest'
import type { ReactLike } from '../../../src/surfaces/web/context.js'
import {
  DnnModelsPanel,
  bindDnnModels,
  legacyPresetRows,
  modelMetadataList,
  modelVerificationLabel,
} from '../../../src/surfaces/web/settings/dnn-models.js'

interface FakeElement {
  type: unknown
  props: Record<string, unknown> | null
  children: unknown[]
}

function makeReact(): { react: ReactLike } {
  const react = {
    createElement: (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ) => {
      const element = { type, props, children }
      if (typeof type === 'function') {
        return (type as (value: Record<string, unknown>) => unknown)({
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        })
      }
      return element
    },
  }
  return { react: react as unknown as ReactLike }
}

function textOf(value: unknown): string {
  const parts: string[] = []
  const walk = (entry: unknown): void => {
    if (entry === null || entry === undefined) return
    if (typeof entry === 'string' || typeof entry === 'number') {
      parts.push(String(entry))
      return
    }
    if (Array.isArray(entry)) {
      entry.forEach(walk)
      return
    }
    if (typeof entry === 'object' && 'children' in entry) {
      walk((entry as unknown as FakeElement).children)
    }
  }
  walk(value)
  return parts.join(' ')
}

describe('DNN generic model metadata and legacy presets UI (task 6.7)', () => {
  it('shows real task/adapter/format and three-state verification without promoting candidates', () => {
    const status = {
      dnn: {
        models: {
          catalog: {
            entries: [
              {
                id: 'mobilenet-v2',
                version: '1.0.0',
                task: 'classification',
                format: 'onnx',
                adapter: { id: 'classification.topk', version: 1 },
                source: 'manifest',
                status: 'verified',
              },
              {
                id: 'youtu-reid',
                version: '1.0.0',
                task: 'embedding',
                format: 'onnx',
                adapter: { id: 'embedding.pooled_vector', version: 1 },
                source: 'manifest',
                verification: { level: 'verified' },
              },
              {
                id: 'fcn-resnet50',
                version: '1.0.0',
                task: 'semantic_segmentation',
                format: 'onnx',
                adapter: { id: 'semantic_segmentation.argmax', version: 1 },
                source: 'manifest',
                status: 'unverified',
              },
              {
                id: 'yunet',
                version: '2023mar',
                task: 'face_detection',
                format: 'onnx',
                adapter: { id: 'face.yunet_landmarks', version: 1 },
                source: 'manifest',
                status: 'unsupported',
              },
              { id: 'legacy-yolo', version: 'v7', source: 'legacy', format: 'onnx' },
              {
                id: 'weird-model',
                version: 'x',
                task: 'custom_task',
                format: 'tflite',
                adapter: { id: 'custom.adapter', version: 2 },
                source: 'manifest',
              },
              {
                id: 'candidate-model',
                version: '1',
                task: 'object_detection',
                format: 'onnx',
                adapter: { id: 'detect.boxes_postprocessed', version: 1 },
                source: 'manifest',
                status: 'candidate',
              },
            ],
          },
        },
      },
    }
    const list = modelMetadataList(status)
    expect(list).toHaveLength(7)
    const byId = new Map(list.map((item) => [item.id, item]))
    expect(byId.get('mobilenet-v2')).toMatchObject({
      task: 'classification',
      adapterId: 'classification.topk',
      adapterVersion: 1,
      format: 'onnx',
      verification: 'verified',
    })
    expect(byId.get('youtu-reid')).toMatchObject({
      task: 'embedding',
      adapterId: 'embedding.pooled_vector',
      verification: 'verified',
    })
    expect(byId.get('fcn-resnet50')).toMatchObject({
      task: 'semantic_segmentation',
      adapterId: 'semantic_segmentation.argmax',
      verification: 'unverified',
    })
    expect(byId.get('yunet')).toMatchObject({
      task: 'face_detection',
      adapterId: 'face.yunet_landmarks',
      verification: 'unsupported',
    })
    expect(byId.get('legacy-yolo')).toMatchObject({
      task: 'object_detection',
      adapterId: 'detect.yolov5_raw',
      adapterVersion: 1,
      format: 'onnx',
      source: 'legacy',
      verification: 'unverified',
    })
    expect(byId.get('weird-model')).toMatchObject({
      task: 'custom_task',
      adapterId: 'custom.adapter',
      adapterVersion: 2,
      format: 'tflite',
      verification: 'unverified',
    })
    expect(byId.get('candidate-model')).toMatchObject({ verification: 'unverified' })
    expect(modelVerificationLabel('verified')).toMatchObject({ label: '已验证', readyGreen: true })
    expect(modelVerificationLabel('unverified')).toMatchObject({ readyGreen: false })
    expect(modelVerificationLabel('unverified').label).toContain('未验证')
    expect(modelVerificationLabel('unsupported')).toMatchObject({ readyGreen: false })
    expect(modelVerificationLabel('unsupported').label).toContain('不支持')
  })

  it('keeps legacy YOLOv5 presets with license/source and explicit download confirmation', () => {
    const rows = legacyPresetRows({})
    expect(rows).toHaveLength(5)
    for (const row of rows) {
      expect(row.id).toMatch(/^yolov5[nslmx]$/)
      expect(row.license).toBe('GPL-3.0')
      expect(row.source).toBe('ultralytics/yolov5 v7.0')
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(row.bytes).toBeGreaterThan(0)
      expect(row.requiresConfirmation).toBe(true)
    }
    const statusRows = legacyPresetRows({
      downloadable: [
        {
          id: 'yolov5n',
          source: 'custom-source',
          license: 'custom',
          sha256: 'a'.repeat(64),
          bytes: 1,
          verified: true,
        },
      ],
    })
    expect(statusRows).toHaveLength(5)
    expect(statusRows[0]).toMatchObject({
      id: 'yolov5n',
      source: 'custom-source',
      license: 'custom',
      requiresConfirmation: true,
    })
  })

  it('renders model metadata and legacy preset licensing/confirmation entries', () => {
    const { react } = makeReact()
    bindDnnModels(react)
    let opened = 0
    const text = textOf(
      DnnModelsPanel({
        status: {
          dnn: {
            models: {
              configured: 'mobilenet-v2',
              catalog: {
                entries: [
                  {
                    id: 'mobilenet-v2',
                    version: '1.0.0',
                    task: 'classification',
                    format: 'onnx',
                    adapter: { id: 'classification.topk', version: 1 },
                    status: 'verified',
                  },
                  {
                    id: 'fcn-resnet50',
                    version: '1.0.0',
                    task: 'semantic_segmentation',
                    format: 'onnx',
                    adapter: { id: 'semantic_segmentation.argmax', version: 1 },
                    status: 'unverified',
                  },
                  {
                    id: 'yunet',
                    version: '2023mar',
                    task: 'face_detection',
                    format: 'onnx',
                    adapter: { id: 'face.yunet_landmarks', version: 1 },
                    status: 'unsupported',
                  },
                  {
                    id: 'weird-model',
                    task: 'custom_task',
                    format: 'tflite',
                    adapter: { id: 'custom.adapter', version: 2 },
                  },
                ],
              },
            },
          },
        },
        onOpenDownload: () => {
          opened++
        },
      }) as unknown as FakeElement,
    )
    expect(text).toContain('classification.topk')
    expect(text).toContain('semantic_segmentation.argmax')
    expect(text).toContain('face.yunet_landmarks')
    expect(text).toContain('custom_task')
    expect(text).toContain('custom.adapter')
    expect(text).toContain('tflite')
    expect(text).toContain('已验证')
    expect(text).toContain('未验证')
    expect(text).toContain('不支持')
    expect(text).toContain('YOLOv5')
    expect(text).toContain('GPL-3.0')
    expect(text).toContain('ultralytics/yolov5 v7.0')
    expect(text).toContain('确认')
    expect(opened).toBe(0)
  })
})
