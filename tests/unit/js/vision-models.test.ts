import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  MODELS_YML,
  listConfiguredModelIds,
  modelsSnapshot,
  scanModelFiles,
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
