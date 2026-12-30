import { describe, expect, it, vi } from 'vitest'
import { PLAN_CATALOG } from '../../../runtime/catalog/index.js'
import { localAssetOp } from '../../../runtime/core/plan/asset/index.js'

interface LocalDeps {
  runHeadless: (opts: Record<string, unknown>) => Promise<unknown>
  dshRoot?: string
  jobStart?: (...args: unknown[]) => unknown
  headlessJob?: (...args: unknown[]) => unknown
}

const DSH_ROOT = 'C:/Users/me/.dsh/profiles/default/dsh-blender/assets'

function makeDeps(receipt: unknown, root = DSH_ROOT) {
  const runHeadless = vi.fn(async () => receipt)
  const deps: LocalDeps = {
    runHeadless,
    dshRoot: root,
    jobStart: vi.fn(() => {
      throw new Error('jobStart must not be called')
    }),
    headlessJob: vi.fn(() => {
      throw new Error('headlessJob must not be called')
    }),
  }
  return { deps, runHeadless }
}

function lastHeadlessOpts(runHeadless: ReturnType<typeof vi.fn>): Record<string, any> {
  expect(runHeadless).toHaveBeenCalledTimes(1)
  return runHeadless.mock.calls[0][0] as Record<string, any>
}

const OK_LIST_RESULT = {
  ok: true,
  source: 'dsh',
  items: [],
  total: 0,
  limit: 50,
  offset: 0,
  libraries: [DSH_ROOT],
}

describe('localAssetOp: asset_help is local and static', () => {
  it('serves six projected ops with help and never calls headless', async () => {
    const { deps, runHeadless } = makeDeps({ ok: true, result: OK_LIST_RESULT })
    const out = (await localAssetOp('asset_help', {}, deps)) as Record<string, any>
    expect(out).toBeTruthy()
    expect(out.ok).toBe(true)
    expect(out.family).toBe('asset')
    expect(out.ops && typeof out.ops === 'object' && !Array.isArray(out.ops)).toBe(true)
    const family = PLAN_CATALOG.find((entry) => entry.f === 'asset')
    expect(family).toBeTruthy()
    const projected = family!.ops.map((op) => family!.prefix + op)
    expect(projected).toEqual([
      'asset_save',
      'asset_list',
      'asset_get',
      'asset_import',
      'asset_selftest',
      'asset_help',
    ])
    const entries = out.ops as Record<string, Record<string, unknown>>
    expect(Object.keys(entries)).toEqual(projected)
    for (const name of projected) {
      const entry = entries[name]
      expect(entry).toBeTruthy()
      expect(typeof entry.help).toBe('string')
      expect(String(entry.help).trim().length).toBeGreaterThan(0)
      expect(typeof entry.args).toBe('string')
      expect(String(entry.args).trim().length).toBeGreaterThan(0)
    }
    expect(JSON.stringify(out)).not.toContain('asset_import_asset')
    expect(runHeadless).not.toHaveBeenCalled()
    expect(deps.jobStart).not.toHaveBeenCalled()
    expect(deps.headlessJob).not.toHaveBeenCalled()
  })
})

describe('localAssetOp: miss paths return undefined to planCallInner', () => {
  it('does not handle current_file, write ops, or unknown ops', async () => {
    const cases: Array<[string, unknown]> = [
      ['asset_list', { source: 'current_file' }],
      [
        'asset_get',
        {
          ref: {
            source: 'current_file',
            library: null,
            id_type: 'OBJECT',
            name: 'LiveThing',
          },
        },
      ],
      ['asset_save', { object: 'Chair' }],
      [
        'asset_import',
        {
          ref: {
            source: 'dsh',
            library: 'C:/lib/Chair.blend',
            id_type: 'OBJECT',
            name: 'Chair',
          },
        },
      ],
      ['asset_selftest', {}],
      ['status', {}],
      ['vision_status', {}],
      ['asset_unknown', {}],
    ]
    for (const [op, payload] of cases) {
      const { deps, runHeadless } = makeDeps({ ok: true, result: OK_LIST_RESULT })
      const out = await localAssetOp(op, payload, deps)
      expect(out, op).toBeUndefined()
      expect(runHeadless, op).not.toHaveBeenCalled()
      expect(deps.jobStart, op).not.toHaveBeenCalled()
      expect(deps.headlessJob, op).not.toHaveBeenCalled()
    }
  })
})

describe('localAssetOp: file-library list/get headless invocation', () => {
  it('runs asset_list through K.api("workflow.asset")["dispatch"] with mapped env and 60s timeout', async () => {
    const { deps, runHeadless } = makeDeps({ ok: true, result: OK_LIST_RESULT })
    const payload = { source: 'dsh', query: 'chair', limit: 10 }
    const out = await localAssetOp('asset_list', payload, deps)
    expect(out).toEqual(OK_LIST_RESULT)
    const opts = lastHeadlessOpts(runHeadless)
    expect(opts.timeoutMs).toBe(60000)
    expect(opts.env).toMatchObject({ DSH_ASSET_ROOT: DSH_ROOT })
    expect(opts.useUserConfig).not.toBe(true)
    expect(opts.factoryStartup).not.toBe(false)
    expect(typeof opts.script).toBe('string')
    expect(opts.script).toContain('K.api("workflow.asset")["dispatch"]')
    expect(opts.script).toContain('"list"')
    expect(opts.script).toContain('HEADLESS')
    expect(opts.script).toContain('json')
    expect(opts.script).toContain('chair')
    expect(deps.jobStart).not.toHaveBeenCalled()
    expect(deps.headlessJob).not.toHaveBeenCalled()
  })

  it('runs asset_get for file refs with the same narrow port contract', async () => {
    const result = {
      ok: true,
      ref: {
        source: 'dsh',
        library: 'C:/lib/Chair.blend',
        id_type: 'OBJECT',
        name: 'Chair',
      },
      thumbnail: { available: false, reason: 'missing' },
    }
    const { deps, runHeadless } = makeDeps({ ok: true, result })
    const payload = {
      ref: {
        source: 'dsh',
        library: 'C:/lib/Chair.blend',
        id_type: 'OBJECT',
        name: 'Chair',
      },
    }
    const out = await localAssetOp('asset_get', payload, deps)
    expect(out).toEqual(result)
    const opts = lastHeadlessOpts(runHeadless)
    expect(opts.timeoutMs).toBe(60000)
    expect(opts.env).toMatchObject({ DSH_ASSET_ROOT: DSH_ROOT })
    expect(opts.useUserConfig).not.toBe(true)
    expect(opts.factoryStartup).not.toBe(false)
    expect(opts.script).toContain('K.api("workflow.asset")["dispatch"]')
    expect(opts.script).toContain('"get"')
    expect(opts.script).toContain('HEADLESS')
    expect(opts.script).toContain('Chair')
  })

  it('forces user config for user and all list sources and user get refs', async () => {
    for (const source of ['user', 'all']) {
      const { deps, runHeadless } = makeDeps({
        ok: true,
        result: { ...OK_LIST_RESULT, source },
      })
      await localAssetOp('asset_list', { source, limit: 5 }, deps)
      const opts = lastHeadlessOpts(runHeadless)
      expect(opts.timeoutMs).toBe(60000)
      expect(opts.env).toMatchObject({ DSH_ASSET_ROOT: DSH_ROOT })
      expect(opts.useUserConfig).toBe(true)
      expect(opts.factoryStartup).toBe(false)
      expect(opts.script).toContain('"list"')
    }
    const getResult = {
      ok: true,
      ref: {
        source: 'user',
        library: 'C:/Users/me/assets/Chair.blend',
        id_type: 'OBJECT',
        name: 'Chair',
      },
      thumbnail: { available: false, reason: 'missing' },
    }
    const { deps, runHeadless } = makeDeps({ ok: true, result: getResult })
    await localAssetOp(
      'asset_get',
      {
        ref: {
          source: 'user',
          library: 'C:/Users/me/assets/Chair.blend',
          id_type: 'OBJECT',
          name: 'Chair',
        },
      },
      deps,
    )
    const getOpts = lastHeadlessOpts(runHeadless)
    expect(getOpts.useUserConfig).toBe(true)
    expect(getOpts.factoryStartup).toBe(false)
  })
})

describe('localAssetOp: headless failures map to structured errors, never empty lists', () => {
  it('maps timed-out receipts to asset_query_timeout with stage timeout', async () => {
    const { deps } = makeDeps({
      ok: false,
      timedOut: true,
      timeoutMs: 60000,
      result: null,
      resultJson: null,
      stdout: '',
      stderr: '',
      exitCode: null,
    })
    const out = (await localAssetOp('asset_list', { source: 'dsh' }, deps)) as Record<string, any>
    expect(out.ok).toBe(false)
    expect(out.error).toBe('asset_query_timeout')
    expect(out.stage).toBe('timeout')
    expect(typeof out.hint).toBe('string')
    expect(out.hint.trim().length).toBeGreaterThan(0)
    expect(out.items).toBeUndefined()
  })

  it('keeps blender_exe_missing locatable for missing executables', async () => {
    const receipt = {
      ok: false,
      status: 'blender_exe_missing',
      error: { code: 'blender_exe_missing', stage: 'spawn', root_cause: 'Blender not found' },
      result: null,
      resultJson: null,
      stdout: '',
      stderr: 'Blender not found',
      exitCode: null,
    }
    const { deps } = makeDeps(receipt)
    const out = (await localAssetOp('asset_list', { source: 'dsh' }, deps)) as Record<string, any>
    expect(out.ok).toBe(false)
    expect(out.error).toBe('blender_exe_missing')
    expect(typeof out.stage).toBe('string')
    expect(out.stage.length).toBeGreaterThan(0)
    expect(typeof out.hint).toBe('string')
    expect(out.hint.trim().length).toBeGreaterThan(0)
    expect(out.items).toBeUndefined()

    const rejectingRun = vi.fn(async () => {
      throw Object.assign(new Error('Blender executable missing'), {
        code: 'blender_exe_missing',
      })
    })
    const rejectingOut = (await localAssetOp(
      'asset_get',
      {
        ref: {
          source: 'dsh',
          library: 'C:/lib/Chair.blend',
          id_type: 'OBJECT',
          name: 'Chair',
        },
      },
      { runHeadless: rejectingRun, dshRoot: DSH_ROOT },
    )) as Record<string, any>
    expect(rejectingOut.ok).toBe(false)
    expect(rejectingOut.error).toBe('blender_exe_missing')
    expect(typeof rejectingOut.stage).toBe('string')
    expect(rejectingOut.stage.length).toBeGreaterThan(0)
    expect(typeof rejectingOut.hint).toBe('string')
    expect(rejectingOut.hint.trim().length).toBeGreaterThan(0)
  })

  it('maps script errors and illegal receipts to structured failures', async () => {
    const scriptError = {
      ok: false,
      exitCode: 1,
      result: null,
      resultJson: null,
      resultParseError: null,
      stdout: '',
      stderr: 'Traceback (most recent call last): boom',
      lastException: 'RuntimeError: boom',
      traceback: 'Traceback ...',
      failure_hint: 'script failed',
    }
    const { deps } = makeDeps(scriptError)
    const failed = (await localAssetOp('asset_list', { source: 'dsh' }, deps)) as Record<
      string,
      any
    >
    expect(failed.ok).toBe(false)
    expect(typeof failed.error).toBe('string')
    expect(failed.error.length).toBeGreaterThan(0)
    expect(typeof failed.stage).toBe('string')
    expect(failed.stage.length).toBeGreaterThan(0)
    expect(typeof failed.hint).toBe('string')
    expect(failed.hint.trim().length).toBeGreaterThan(0)
    expect(failed.items).toBeUndefined()

    const invalidReceipts: unknown[] = [
      { ok: true, result: null, resultJson: null },
      { ok: true, result: 'not-an-object', resultJson: null },
      { ok: true, result: { items: [] } },
      { ok: true, result: [], resultJson: null },
      { ok: true, result: { ok: 'yes', items: [] } },
    ]
    for (const receipt of invalidReceipts) {
      const { deps: badDeps } = makeDeps(receipt)
      const out = (await localAssetOp('asset_list', { source: 'dsh' }, badDeps)) as Record<
        string,
        any
      >
      expect(out.ok, JSON.stringify(receipt)).toBe(false)
      expect(typeof out.error, JSON.stringify(receipt)).toBe('string')
      expect(String(out.error).length).toBeGreaterThan(0)
      expect(typeof out.stage, JSON.stringify(receipt)).toBe('string')
      expect(typeof out.hint, JSON.stringify(receipt)).toBe('string')
      expect(String(out.hint).length).toBeGreaterThan(0)
      expect(out.items, JSON.stringify(receipt)).toBeUndefined()
    }
  })

  it('preserves domain failures returned in a successful headless result', async () => {
    const domain = {
      ok: false,
      error: 'invalid_params',
      stage: 'list',
      hint: 'asset_list limit must be an integer in 1..200',
    }
    const { deps } = makeDeps({ ok: true, result: domain })
    const out = await localAssetOp('asset_list', { source: 'dsh', limit: 0 }, deps)
    expect(out).toMatchObject(domain)
  })
})
