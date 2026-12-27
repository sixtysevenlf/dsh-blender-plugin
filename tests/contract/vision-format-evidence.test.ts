import { describe, expect, it } from 'vitest'
import { readText } from '../helpers/docs'

const EVIDENCE = JSON.parse(readText('runtime/vision/model-evidence.json')) as {
  models: Array<Record<string, any>>
}
const DOCS = readText('docs/vision-models.md')

const FORMATS: Record<
  string,
  { id: string; format: string; sha256: string; loader: string; ops: string[] }
> = {
  tflite: {
    id: 'tflite-fully-connected',
    format: 'tflite',
    sha256: '1471a7abc0b1a21d91c62305dcb7e8e73d89fffb2f1f6e2e6e1753801c06b264',
    loader: 'readNetFromTFLite',
    ops: ['FULLY_CONNECTED', 'ReLU', 'Softmax'],
  },
  tensorflow: {
    id: 'tensorflow-square',
    format: 'tensorflow',
    sha256: 'f0f16dfbc66cd3a49dcaf363482fe11e7dc3e2ab6723094ddb0e15e250930635',
    loader: 'readNetFromTensorflow',
    ops: ['Square'],
  },
}

function evidenceEntry(id: string): Record<string, any> {
  const entry = EVIDENCE.models.find((item) => item.id === id)
  expect(entry, 'missing evidence entry: ' + id).toBeTruthy()
  return entry as Record<string, any>
}

describe('vision format evidence and docs contract', () => {
  it('records both non-ONNX loaders against the default OpenCV 5.0.0.93 baseline', () => {
    for (const fixture of Object.values(FORMATS)) {
      const entry = evidenceEntry(fixture.id)
      expect(entry.status).toBe('verified')
      expect(entry.format).toBe(fixture.format)
      expect(entry.sha256).toBe(fixture.sha256)
      expect(String(entry.source).startsWith('https://')).toBe(true)
      expect(Boolean(entry.license)).toBe(true)
      expect(entry.verifications.length).toBeGreaterThan(0)
      const verification = entry.verifications[0]
      const environment = verification.environment
      expect(environment.opencv).toBe('5.0.0.93')
      expect(environment.backend).toBe('opencv')
      expect(environment.engine).toBe('opencv.dnn')
      expect(environment.target).toBe('cpu')
      expect(environment.provider).toBeNull()
      expect(environment.dtype).toBe('float32')
      const reference = verification.reference
      expect(reference.tolerance.maxAbs > 0).toBe(true)
      expect(reference.actualDeviation.maxAbs <= reference.tolerance.maxAbs).toBe(true)
      expect(reference.inputSummary).toContain(fixture.loader)
      for (const op of fixture.ops) expect(reference.inputSummary).toContain(op)
    }
    const ir = evidenceEntry('opencv-ir-pip-wheel-candidate')
    expect(ir.format).toBe('opencv-ir')
    expect(ir.status).toBe('unsupported')
    expect(ir.verifications.length).toBe(0)
  })

  it('keeps both language sections and the pinned OpenCV baseline in the model docs', () => {
    for (const text of [
      '### 6. 格式证据（固定 OpenCV 5.0.0.93）',
      '### 6. Format evidence (pinned OpenCV 5.0.0.93)',
      'fully_connected.tflite',
      'square_net.pb',
      'readNetFromTFLite',
      'readNetFromTensorflow',
      'readNetFromModelOptimizer',
      'opencv-ir',
      'FULLY_CONNECTED',
      'Square',
      '5.0.0.93',
    ]) {
      expect(DOCS.includes(text), 'docs/vision-models.md must contain: ' + text).toBe(true)
    }
  })
})
