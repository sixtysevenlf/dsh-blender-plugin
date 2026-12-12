import { describe, expect, it } from 'vitest'
import * as dnn from '../../../src/features/dnn/client.js'

function candidate(overrides: any = {}) {
  return {
    features: { dnn: true },
    vision: {
      python: '',
      venv: 'C:/venvs/onnx',
      model: 'yolov5s',
      dnn: { backend: 'onnxruntime', device: 'auto' },
      ...overrides,
    },
  }
}

describe('dnn config card pure helpers', () => {
  it('offers five preset models in n/s/m/l/x order and defaults to yolov5n', () => {
    expect(dnn.DNN_MODEL_IDS).toEqual(['yolov5n', 'yolov5s', 'yolov5m', 'yolov5l', 'yolov5x'])
    expect(dnn.dnnModelOptions().map((m: any) => m.id)).toEqual(dnn.DNN_MODEL_IDS)
    expect(dnn.dnnDefaultSelection()).toEqual(['yolov5n'])
  })

  it('builds the nested runtime.json candidate from a wrapped doctor active config', () => {
    const values = {
      dnn: true,
      python: 'C:/py/python.exe',
      venv: '',
      model: 'yolov5m',
      backend: 'onnxruntime',
      device: 'gpu',
    }
    const status = {
      features: { dnn: true },
      config: { active: { revision: 12, values } },
    }
    expect(dnn.dnnCandidateFromStatus(status)).toEqual({
      features: { dnn: true },
      vision: {
        python: 'C:/py/python.exe',
        venv: '',
        model: 'yolov5m',
        dnn: { backend: 'onnxruntime', device: 'gpu' },
      },
    })
    // Older/flat payloads (host status fallback) still work.
    expect(
      dnn.dnnCandidateFromStatus({ features: { dnn: true }, config: { active: values } }),
    ).toEqual({
      features: { dnn: true },
      vision: {
        python: 'C:/py/python.exe',
        venv: '',
        model: 'yolov5m',
        dnn: { backend: 'onnxruntime', device: 'gpu' },
      },
    })
  })

  it('locks only the features.dnn switch (not the other DNN fields) under an env lock', () => {
    expect(dnn.dnnControlState({ envLocked: true }, false, true)).toEqual({
      switchDisabled: true,
      fieldDisabled: false,
    })
    expect(dnn.dnnControlState({ envLocked: false }, true, true)).toEqual({
      switchDisabled: true,
      fieldDisabled: true,
    })
    expect(dnn.dnnControlState(null, false, false)).toEqual({
      switchDisabled: true,
      fieldDisabled: false,
    })
  })

  it('uses the effective feature flag from status so an env lock wins over the saved snapshot', () => {
    const status = {
      features: { dnn: false, source: 'env', locked: true },
      saved: {
        features: { dnn: true },
        vision: {
          python: '',
          venv: '',
          model: 'yolov5n',
          dnn: { backend: 'opencv', device: 'cpu' },
        },
      },
      config: {
        active: {
          dnn: true,
          python: '',
          venv: '',
          model: 'yolov5s',
          backend: 'opencv',
          device: 'cpu',
        },
      },
    }
    const candidate = dnn.dnnCandidateFromStatus(status)
    expect(candidate.features.dnn).toBe(false)
    expect(candidate.vision.model).toBe('yolov5s')
  })

  it('falls back to CPU-only defaults when no snapshot exists', () => {
    expect(dnn.dnnCandidateFromStatus(null)).toEqual({
      features: { dnn: false },
      vision: { python: '', venv: '', model: 'yolov5n', dnn: { backend: 'opencv', device: 'cpu' } },
    })
  })

  it('rejects the opencv + non-cpu combination before sending apply', () => {
    const bad = {
      features: { dnn: true },
      vision: { python: '', venv: '', model: 'yolov5n', dnn: { backend: 'opencv', device: 'gpu' } },
    }
    expect(dnn.dnnCandidateInvalidReason(bad)).toContain('opencv')
    expect(dnn.dnnCandidateInvalidReason(candidate())).toBeNull()
    expect(
      dnn.dnnCandidateInvalidReason({ features: { dnn: true }, vision: { model: '../evil' } }),
    ).toContain('模型')
  })

  it('wraps apply/cancel-pending/rollback/download/probe payloads', () => {
    expect(dnn.dnnApplyPayload(candidate())).toEqual({ op: 'apply', candidate: candidate() })
    expect(dnn.dnnRpcPayload('cancel-pending')).toEqual({ op: 'cancel-pending' })
    expect(dnn.dnnRpcPayload('rollback')).toEqual({ op: 'rollback' })
    expect(dnn.dnnRpcPayload('probe', { candidate: candidate() })).toEqual({
      op: 'probe',
      candidate: candidate(),
    })
    expect(dnn.dnnRpcPayload('download', { ids: ['yolov5n'] })).toEqual({
      op: 'download',
      ids: ['yolov5n'],
    })
  })

  it('renders idle / pending / switching / failed / env-locked status text', () => {
    expect(dnn.dnnStatusText(null)).toContain('读取')
    expect(dnn.dnnStatusText({ envLocked: true, config: {} })).toContain('DSH_BLENDER_DNN')
    expect(
      dnn.dnnStatusText({
        config: { activeRevision: 12, pendingRevision: null, phase: 'idle' },
      }),
    ).toContain('已生效')
    expect(
      dnn.dnnStatusText({
        config: { activeRevision: 12, pendingRevision: 13, phase: 'pending' },
      }),
    ).toContain('待应用')
    expect(
      dnn.dnnStatusText({
        config: { activeRevision: 12, pendingRevision: 13, phase: 'pending' },
      }),
    ).toContain('13')
    expect(
      dnn.dnnStatusText({
        config: {
          activeRevision: 12,
          pendingRevision: 13,
          phase: 'switching',
          waitingFor: { op: 'vision_detect' },
        },
      }),
    ).toContain('切换中')
    expect(
      dnn.dnnStatusText({
        config: {
          activeRevision: 12,
          pendingRevision: 13,
          phase: 'failed',
          lastSwitchError: { code: 'dnn_config_switch_failed', message: 'worker exited' },
        },
      }),
    ).toContain('失败')
    expect(
      dnn.dnnStatusText({
        config: {
          activeRevision: 12,
          pendingRevision: 13,
          phase: 'failed',
          lastSwitchError: { code: 'dnn_config_switch_failed', message: 'worker exited' },
        },
      }),
    ).toContain('worker exited')
  })

  it('shows the download prompt only when DNN is enabled with no ONNX model present', () => {
    expect(
      dnn.dnnDownloadPromptVisible({ features: { dnn: true }, models: { onnxCount: 0 } }),
    ).toBe(true)
    expect(
      dnn.dnnDownloadPromptVisible({ features: { dnn: true }, models: { onnxCount: 1 } }),
    ).toBe(false)
    expect(
      dnn.dnnDownloadPromptVisible({ features: { dnn: false }, models: { onnxCount: 0 } }),
    ).toBe(false)
    expect(dnn.dnnDownloadPromptVisible(null)).toBe(false)
  })

  it('summarizes probe results and explains failures', () => {
    const ok = { ok: true, summary: { pass: 7, warn: 1, fail: 0 }, checks: [] }
    expect(dnn.dnnProbeSummary(ok)).toEqual({ pass: 7, warn: 1, fail: 0, ok: true })
    expect(dnn.dnnProbeText(ok)).toContain('警告')
    const bad = {
      ok: false,
      summary: { pass: 3, warn: 0, fail: 2 },
      checks: [
        {
          id: 'import_cv2',
          status: 'fail',
          detail: 'No module named cv2',
          fix: 'pip install opencv-python',
        },
      ],
    }
    expect(dnn.dnnProbeText(bad)).toContain('不可用')
    expect(dnn.dnnProbeText(bad)).toContain('2')
    expect(dnn.dnnProbeChecksText(bad)).toContain('pip install opencv-python')
  })

  it('gates rollback and cancel-pending from status revisions', () => {
    expect(dnn.dnnCanRollback({ config: { previousRevision: 11 } })).toBe(true)
    expect(dnn.dnnCanRollback({ config: { previousRevision: null } })).toBe(false)
    expect(dnn.dnnCanRollback(null)).toBe(false)
    expect(dnn.dnnCanCancelPending({ config: { pendingRevision: 13 } })).toBe(true)
    expect(dnn.dnnCanCancelPending({ config: { pendingRevision: null } })).toBe(false)
  })

  it('describes a download selection and rejects an empty one', () => {
    expect(dnn.dnnDownloadSelectionText(['yolov5n'])).toContain('yolov5n')
    expect(dnn.dnnDownloadSelectionText([])).toContain('至少')
    expect(dnn.dnnDownloadSelectionText(['yolov5n', 'yolov5x'])).toContain('2')
  })

  it('keeps the switch on and the warning after refusing the download prompt', () => {
    const status = {
      features: { dnn: true },
      models: { onnxCount: 0 },
      config: { activeRevision: 12, pendingRevision: null, phase: 'idle' },
    }
    const form = dnn.dnnCandidateFromStatus(status)
    expect(form.features.dnn).toBe(true)
    // "暂不下载" only closes the modal: the form and the persisted status keep
    // features.dnn=true, and the warning plus the download entry stay visible.
    expect(dnn.dnnFormUpdate(form, {}).features.dnn).toBe(true)
    expect(dnn.dnnDownloadPromptVisible(status)).toBe(true)
  })

  it('does not claim applied while a pending switch is busy', () => {
    const pending = {
      config: {
        activeRevision: 12,
        pendingRevision: 13,
        phase: 'pending',
        waitingFor: { op: 'vision_detect' },
      },
    }
    expect(dnn.dnnStatusText(pending)).not.toContain('已生效')
    expect(dnn.dnnCanCancelPending(pending)).toBe(true)
    expect(dnn.dnnCanRollback(pending)).toBe(false)
  })

  it('preserves a non-preset vision.model instead of coercing it to yolov5n', () => {
    const fromSaved = dnn.dnnCandidateFromStatus({
      saved: {
        features: { dnn: true },
        vision: {
          python: '',
          venv: '',
          model: 'my-detector_v2',
          dnn: { backend: 'opencv', device: 'cpu' },
        },
      },
    })
    expect(fromSaved.vision.model).toBe('my-detector_v2')

    const fromActive = dnn.dnnCandidateFromStatus({
      config: {
        active: {
          dnn: true,
          python: '',
          venv: '',
          model: 'yolov5s-custom',
          backend: 'opencv',
          device: 'cpu',
        },
      },
    })
    expect(fromActive.vision.model).toBe('yolov5s-custom')

    // Missing/blank model still falls back to the documented default.
    expect(dnn.dnnCandidateFromStatus({ config: { active: { model: '  ' } } }).vision.model).toBe(
      'yolov5n',
    )
    expect(dnn.dnnCandidateFromStatus(null).vision.model).toBe('yolov5n')
  })

  it('applies the pending form after a download so the next vision_detect really uses the model', () => {
    const status = {
      features: { dnn: false },
      models: { onnxCount: 0 },
      config: {
        activeRevision: 12,
        pendingRevision: null,
        phase: 'idle',
        active: {
          dnn: false,
          python: '',
          venv: '',
          model: 'yolov5n',
          backend: 'opencv',
          device: 'cpu',
        },
      },
    }
    const untouched = dnn.dnnCandidateFromStatus(status)
    expect(dnn.dnnShouldApplyAfterDownload(untouched, status)).toBe(false)
    expect(dnn.dnnShouldApplyAfterDownload(null, status)).toBe(false)

    // The download modal opens right when the switch is turned on: that form is
    // not saved yet, so a successful download must apply it.
    const switchOn = dnn.dnnFormUpdate(untouched, { dnn: true })
    expect(switchOn.features.dnn).toBe(true)
    expect(dnn.dnnShouldApplyAfterDownload(switchOn, status)).toBe(true)

    const otherModel = dnn.dnnFormUpdate(untouched, { model: 'yolov5x' })
    expect(dnn.dnnShouldApplyAfterDownload(otherModel, status)).toBe(true)

    const invalid = { features: { dnn: true }, vision: { model: '../evil' } }
    expect(dnn.dnnShouldApplyAfterDownload(invalid, status)).toBe(false)
  })

  it('exposes the experimental copy and the fixed docs URL', () => {
    expect(dnn.DNN_DOCS_URL).toBe(
      'https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md',
    )
    expect(dnn.DNN_EXPERIMENTAL_TEXT).toContain('实验性')
    expect(dnn.DNN_EXPERIMENTAL_TEXT).toContain('GPL-3.0')
    expect(dnn.DNN_EXPERIMENTAL_TEXT).toContain('CPU')
  })
})
