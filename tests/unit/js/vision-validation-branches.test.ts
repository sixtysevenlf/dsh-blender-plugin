import { describe, expect, it } from 'vitest'
import { validateDnnExecutionProfile } from '../../../src/features/dnn/config.js'
import { validateProbeExecutionProfile } from '../../../src/features/dnn/probe.js'

const EXISTING_FILE = process.cwd() + '/package.json'

describe('DNN executionProfile validation rejection branches', () => {
  it('covers host probe profile validation branches', () => {
    const bad: unknown[] = [
      { schemaVersion: 1, kind: 'ort-builtin', provider: 'CPUExecutionProvider', options: [] },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { 'bad key': 1 },
      },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { n: Number.NaN },
      },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { s: 'x'.repeat(257) },
      },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { d: [1] },
      },
      { schemaVersion: 1, kind: 'ort-builtin', provider: '' },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: [],
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { bad: 1 },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { epVendor: '' },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { deviceType: '' },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { ordinal: 256 },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: '',
        epName: 'ep',
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: '',
      },
      {
        schemaVersion: 1,
        kind: 'opencv',
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CPU',
        extra: 1,
      },
      { schemaVersion: 1, kind: 'opencv', engine: '', backend: 'OpenCV', target: 'CPU' },
      'not-an-object',
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { huge: BigInt(1) },
      },
      { schemaVersion: 2, kind: 'ort-builtin', provider: 'CPUExecutionProvider' },
      { schemaVersion: 1, kind: 'unknown', provider: 'CPUExecutionProvider' },
    ]
    for (const raw of bad) {
      expect(validateProbeExecutionProfile(raw).ok).toBe(false)
    }
    expect(
      validateProbeExecutionProfile({
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { flag: true, count: 4, text: 'ok' },
      }).ok,
    ).toBe(true)
    expect(
      validateProbeExecutionProfile({
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { epVendor: 'Vendor', deviceType: 'GPU', ordinal: 0 },
        options: { arena: true },
      }).ok,
    ).toBe(true)
    expect(
      validateProbeExecutionProfile({
        schemaVersion: 1,
        kind: 'opencv',
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CUDA',
      }).ok,
    ).toBe(true)
    expect(validateProbeExecutionProfile(null)).toMatchObject({ ok: true, value: null })
  })

  it('covers settings config profile validation branches', () => {
    const bad: unknown[] = [
      { schemaVersion: 1, kind: 'ort-builtin', provider: 'CPUExecutionProvider', options: [] },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { 'bad key': 1 },
      },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { n: Number.NaN },
      },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { s: 'x'.repeat(257) },
      },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { s: 'a\u0000b' },
      },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { d: [1] },
      },
      { schemaVersion: 1, kind: 'ort-builtin', provider: '' },
      { schemaVersion: 1, kind: 'ort-builtin', provider: 'CPUExecutionProvider', extra: 1 },
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { 'bad key': 1 },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: '/definitely/missing/vendor-ep.so',
        registrationName: 'r',
        epName: 'ep',
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: [],
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { bad: 1 },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { epVendor: '' },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { deviceType: '' },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { ordinal: 256 },
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        extra: 1,
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: '',
        epName: 'ep',
      },
      {
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: '',
      },
      {
        schemaVersion: 1,
        kind: 'opencv',
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CPU',
        extra: 1,
      },
      { schemaVersion: 1, kind: 'opencv', engine: '', backend: 'OpenCV', target: 'CPU' },
      'not-an-object',
      {
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'CPUExecutionProvider',
        options: { huge: BigInt(1) },
      },
      { schemaVersion: 2, kind: 'ort-builtin', provider: 'CPUExecutionProvider' },
      { schemaVersion: 1, kind: 'unknown', provider: 'CPUExecutionProvider' },
    ]
    for (const raw of bad) {
      expect(validateDnnExecutionProfile(raw).ok).toBe(false)
    }
    expect(validateDnnExecutionProfile(null)).toMatchObject({ ok: true, value: null })
    expect(
      validateDnnExecutionProfile({
        schemaVersion: 1,
        kind: 'ort-builtin',
        provider: 'UnknownExecutionProvider',
        options: { flag: true, count: 4, text: 'ok' },
      }).ok,
    ).toBe(true)
    expect(
      validateDnnExecutionProfile({
        schemaVersion: 1,
        kind: 'ort-plugin',
        libraryPath: EXISTING_FILE,
        registrationName: 'r',
        epName: 'ep',
        deviceSelector: { epVendor: 'Vendor', deviceType: 'GPU', ordinal: 0 },
        options: { arena: true },
      }).ok,
    ).toBe(true)
    expect(
      validateDnnExecutionProfile({
        schemaVersion: 1,
        kind: 'opencv',
        engine: 'opencv.dnn',
        backend: 'OpenCV',
        target: 'CUDA',
      }).ok,
    ).toBe(true)
  })
})
