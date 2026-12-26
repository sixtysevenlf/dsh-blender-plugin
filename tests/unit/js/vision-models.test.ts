import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  MAX_MANIFEST_BYTES,
  MAX_MODEL_CANDIDATES,
  MAX_REFERENCED_FILE_BYTES,
  MAX_TOTAL_REFERENCED_BYTES,
  MODEL_MANIFEST_FILENAME,
  MODELS_YML,
  listConfiguredModelIds,
  modelsSnapshot,
  scanModelFiles,
  scanVisionCatalog,
  scanVisionModels,
  visionModelsDir,
} from '../../../runtime/vision/models.js'

const homes: string[] = []

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vision-models-'))
  homes.push(dir)
  return dir
}

function dual(): { profile: string; shared: string } {
  const root = tempRoot()
  const profile = path.join(root, 'profile')
  const shared = path.join(root, 'shared')
  fs.mkdirSync(profile, { recursive: true })
  fs.mkdirSync(shared, { recursive: true })
  return { profile, shared }
}

function modelsDir(shared: string): string {
  const dir = path.join(shared, 'vision', 'models')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

afterEach(() => {
  while (homes.length > 0) {
    const dir = homes.pop() as string
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('vision models directory', () => {
  it('resolves the models dir under the shared root, not the profile home', () => {
    const { profile, shared } = dual()
    expect(visionModelsDir(profile, shared)).toBe(path.join(shared, 'vision', 'models'))
    expect(visionModelsDir(profile, shared)).not.toContain(profile)
  })

  it('returns an empty scan when the shared directory is missing', () => {
    const { profile, shared } = dual()
    const scan = scanVisionModels(profile, shared)
    expect(scan.dir).toBe(path.join(shared, 'vision', 'models'))
    expect(scan.exists).toBe(false)
    expect(scan.modelsYml).toBe(false)
    expect(scan.onnxCount).toBe(0)
    expect(scan.files).toEqual([])
    expect(scan.names).toEqual([])
  })

  it('scans .onnx files recursively in shared models and case-insensitively', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    fs.writeFileSync(path.join(dir, 'yolov5n.onnx'), 'x')
    fs.mkdirSync(path.join(dir, 'custom'))
    fs.writeFileSync(path.join(dir, 'custom', 'MyModel.ONNX'), 'xx')
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'nope')
    const files = scanModelFiles(dir)
    expect(files.map((f) => f.relativePath).sort()).toEqual(['custom/MyModel.ONNX', 'yolov5n.onnx'])
    expect(files.find((f) => f.relativePath === 'yolov5n.onnx')?.size).toBe(1)
    const scan = scanVisionModels(profile, shared)
    expect(scan.exists).toBe(true)
    expect(scan.onnxCount).toBe(2)
    expect(scan.names.sort()).toEqual(['MyModel', 'yolov5n'])
  })

  it('reports shared models.yml presence and a bounded snapshot', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    fs.writeFileSync(path.join(dir, MODELS_YML), 'yolov5n:\n  model: yolov5n.onnx\n')
    fs.writeFileSync(path.join(dir, 'yolov5n.onnx'), 'x')
    const snapshot = modelsSnapshot(profile, shared)
    expect(snapshot).toEqual({
      dir,
      modelsYml: true,
      onnxCount: 1,
      names: ['yolov5n'],
    })
  })

  it('does not throw when a model directory is unreadable', () => {
    const { shared } = dual()
    modelsDir(shared)
    expect(() => scanModelFiles(path.join(shared, 'vision', 'models', 'missing'))).not.toThrow()
    expect(scanModelFiles(path.join(shared, 'vision', 'models', 'missing'))).toEqual([])
  })
})

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'mobilenet-v2',
    version: '1.0.0',
    format: 'onnx',
    files: { model: 'mobilenetv2.onnx' },
    task: 'classification',
    adapter: { id: 'classification.topk', version: 1 },
    io: {
      inputs: [
        { name: 'input', dtype: 'float32', layout: 'NCHW', shape: [1, 3, 224, 224], role: 'image' },
      ],
      outputs: [
        { name: 'logits', dtype: 'float32', layout: 'NC', shape: [1, 1000], role: 'logits' },
      ],
    },
    ...overrides,
  }
}

function writeManifest(
  dir: string,
  name: string,
  value: Record<string, unknown>,
  files: Record<string, string | number> = { 'mobilenetv2.onnx': 'x' },
): string {
  const base = path.join(dir, name)
  fs.mkdirSync(base, { recursive: true })
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(base, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, typeof content === 'number' ? Buffer.alloc(content) : content)
  }
  const manifestPath = path.join(base, MODEL_MANIFEST_FILENAME)
  fs.writeFileSync(manifestPath, JSON.stringify(value))
  return manifestPath
}

describe('host model catalog discovery', () => {
  it('publishes manifest and legacy metadata as unchecked advisory entries', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    fs.writeFileSync(path.join(dir, MODELS_YML), 'yolov5n:\n  model: yolov5n.onnx\n')
    fs.writeFileSync(path.join(dir, 'yolov5n.onnx'), 'x')
    writeManifest(dir, 'mobilenet-v2', manifest({ format: 'tflite' }), {
      'mobilenetv2.onnx': 'x',
    })
    const scan = scanVisionCatalog(profile, shared)
    expect(scan.manifestCandidates).toBe(1)
    expect(scan.diagnostics).toEqual([])
    const byId = new Map(scan.entries.map((entry) => [entry.id, entry]))
    expect(byId.get('mobilenet-v2')).toMatchObject({
      id: 'mobilenet-v2',
      version: '1.0.0',
      format: 'tflite',
      task: 'classification',
      adapter: { id: 'classification.topk', version: 1 },
      source: 'manifest',
      state: 'unchecked',
      verification: 'unverified',
    })
    expect(byId.get('yolov5n')).toMatchObject({
      id: 'yolov5n',
      source: 'models.yml',
      state: 'unchecked',
      verification: 'unverified',
    })
  })

  it('marks malformed or unknown manifest entries unconfigured with diagnostics', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    const broken = path.join(dir, 'broken')
    fs.mkdirSync(broken, { recursive: true })
    fs.writeFileSync(path.join(broken, MODEL_MANIFEST_FILENAME), '{not json')
    writeManifest(dir, 'unknown-field', manifest({ id: 'unknown-field', mystery: true }))
    writeManifest(dir, 'unknown-format', manifest({ id: 'unknown-format', format: 'mystery' }))
    const scan = scanVisionCatalog(profile, shared)
    const byId = new Map(scan.entries.map((entry) => [entry.id, entry]))
    expect(byId.get('broken/model.json')).toMatchObject({ state: 'unconfigured' })
    expect(byId.get('unknown-field')).toMatchObject({ state: 'unconfigured' })
    expect(byId.get('unknown-format')).toMatchObject({
      state: 'unchecked',
      format: 'mystery',
      verification: 'unverified',
    })
    expect(scan.diagnostics.map((item) => item.field)).toEqual(
      expect.arrayContaining(['manifest', 'mystery']),
    )
    for (const diagnostic of scan.diagnostics) {
      expect(diagnostic.code).toBe('vision_model_unconfigured')
    }
  })

  it('reports the 256 candidate limit explicitly instead of truncating', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    for (let index = 0; index < MAX_MODEL_CANDIDATES; index += 1) {
      const sub = path.join(dir, 'm' + String(index))
      fs.mkdirSync(sub, { recursive: true })
      fs.writeFileSync(path.join(sub, MODEL_MANIFEST_FILENAME), '{}')
    }
    const ok = scanVisionCatalog(profile, shared, {
      statSize: (candidate) => (path.basename(candidate) === MODEL_MANIFEST_FILENAME ? 2 : 1),
    })
    expect(ok.manifestCandidates).toBe(MAX_MODEL_CANDIDATES)
    expect(ok.diagnostics.length).toBe(MAX_MODEL_CANDIDATES)

    const extra = path.join(dir, 'm' + String(MAX_MODEL_CANDIDATES))
    fs.mkdirSync(extra, { recursive: true })
    fs.writeFileSync(path.join(extra, MODEL_MANIFEST_FILENAME), '{}')
    const over = scanVisionCatalog(profile, shared)
    expect(over.manifestCandidates).toBe(MAX_MODEL_CANDIDATES + 1)
    expect(over.entries.filter((entry) => entry.source === 'manifest')).toEqual([])
    expect(over.diagnostics).toEqual([
      expect.objectContaining({
        code: 'vision_model_unconfigured',
        field: 'manifestCandidates',
        actual: MAX_MODEL_CANDIDATES + 1,
        limit: MAX_MODEL_CANDIDATES,
      }),
    ])
  })

  it('enforces manifest and referenced file size limits with actual/limit diagnostics', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    writeManifest(dir, 'too-big-manifest', manifest({ id: 'too-big-manifest' }))
    writeManifest(dir, 'too-big-model', manifest({ id: 'too-big-model' }))
    writeManifest(
      dir,
      'too-big-total',
      manifest({
        id: 'too-big-total',
        files: { model: 'a.bin', weights: 'b.bin', config: 'c.bin' },
      }),
      { 'a.bin': 'x', 'b.bin': 'x', 'c.bin': 'x' },
    )
    const scan = scanVisionCatalog(profile, shared, {
      statSize: (candidate) => {
        const normalized = candidate.replace(/\\/g, '/')
        if (normalized.endsWith('too-big-manifest/model.json')) return MAX_MANIFEST_BYTES + 1
        if (normalized.endsWith('too-big-model/model.json')) return 100
        if (normalized.endsWith('too-big-model/mobilenetv2.onnx'))
          return MAX_REFERENCED_FILE_BYTES + 1
        if (normalized.endsWith('too-big-total/model.json')) return 100
        if (normalized.endsWith('too-big-total/a.bin')) return MAX_REFERENCED_FILE_BYTES
        if (normalized.endsWith('too-big-total/b.bin')) return MAX_REFERENCED_FILE_BYTES
        if (normalized.endsWith('too-big-total/c.bin')) return 1
        return 1
      },
    })
    expect(scan.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'vision_model_unconfigured',
          field: 'manifest',
          actual: MAX_MANIFEST_BYTES + 1,
          limit: MAX_MANIFEST_BYTES,
        }),
        expect.objectContaining({
          code: 'vision_model_unconfigured',
          field: 'files.model',
          actual: MAX_REFERENCED_FILE_BYTES + 1,
          limit: MAX_REFERENCED_FILE_BYTES,
        }),
        expect.objectContaining({
          code: 'vision_model_unconfigured',
          field: 'files',
          actual: MAX_TOTAL_REFERENCED_BYTES + 1,
          limit: MAX_TOTAL_REFERENCED_BYTES,
        }),
      ]),
    )
    const byManifest = new Map(scan.entries.map((entry) => [entry.manifestPath, entry]))
    expect(byManifest.get('too-big-manifest/model.json')?.state).toBe('unconfigured')
    const byId = new Map(scan.entries.map((entry) => [entry.id, entry]))
    expect(byId.get('too-big-model')?.state).toBe('unconfigured')
    expect(byId.get('too-big-total')?.state).toBe('unconfigured')
  })
})

describe('listConfiguredModelIds', () => {
  it('returns [] when shared models.yml is missing', () => {
    const { profile, shared } = dual()
    expect(listConfiguredModelIds(profile, shared)).toEqual([])
    const root = tempRoot()
    expect(listConfiguredModelIds(profile, path.join(root, 'nope'))).toEqual([])
  })

  it('reads top-level ids while skipping comments, directives and nested keys', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    fs.writeFileSync(
      path.join(dir, MODELS_YML),
      [
        '%YAML:1.0',
        '---',
        '# comment',
        'yolov5n:',
        '  model: yolov5n.onnx',
        '  width: 640',
        'my-detector:   # inline comment',
        '  model: custom/my.onnx',
        '  labels: labels.txt',
        '   ',
        '...',
        '',
      ].join('\n'),
    )
    expect(listConfiguredModelIds(profile, shared)).toEqual(['yolov5n', 'my-detector'])
  })

  it('deduplicates duplicate keys but keeps first-seen order', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    fs.writeFileSync(
      path.join(dir, MODELS_YML),
      'b:\n  model: b.onnx\na:\n  model: a.onnx\nb:\n  model: b2.onnx\n',
    )
    expect(listConfiguredModelIds(profile, shared)).toEqual(['b', 'a'])
  })

  it('ignores keys that are not valid model ids', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    fs.writeFileSync(
      path.join(dir, MODELS_YML),
      'bad/id:\n  model: x.onnx\nyolov5n:\n  model: y.onnx\n: empty\n',
    )
    expect(listConfiguredModelIds(profile, shared)).toEqual(['yolov5n'])
  })

  it('returns [] for an empty or unreadable shared models.yml', () => {
    const { profile, shared } = dual()
    const dir = modelsDir(shared)
    fs.writeFileSync(path.join(dir, MODELS_YML), '')
    expect(listConfiguredModelIds(profile, shared)).toEqual([])
    fs.rmSync(path.join(dir, MODELS_YML))
    fs.mkdirSync(path.join(dir, MODELS_YML))
    expect(listConfiguredModelIds(profile, shared)).toEqual([])
  })
})
