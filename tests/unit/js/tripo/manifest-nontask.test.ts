import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { TRIPO_MANIFEST } from '../../../../runtime/tripo/capabilities.generated.js'

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const oracle = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/fixtures/tripo/official-oracle.json'), 'utf8'),
) as { nonTask: Record<string, any> }

describe('Tripo non-task manifest', () => {
  it('matches the handwritten oracle for sessions, queries, files and account', () => {
    expect(TRIPO_MANIFEST.nonTask).toMatchObject(oracle.nonTask)
  })

  it('classifies non-task retry classes without pretending they are submit tasks', () => {
    const byEntry = new Map(TRIPO_MANIFEST.operations.map((op) => [op.id, op]))
    expect(byEntry.get('mask_sessions.open')?.retryClass).toBe('billable-submit')
    expect(byEntry.get('mask_sessions.send')?.retryClass).toBe('billable-submit')
    expect(byEntry.get('mask_sessions.finish')?.retryClass).toBe('billable-submit')
    expect(byEntry.get('mask_sessions.get')?.retryClass).toBe('safe-read')
    expect(byEntry.get('tasks.get')?.retryClass).toBe('safe-read')
    expect(byEntry.get('tasks.list')?.retryClass).toBe('safe-read')
    expect(byEntry.get('files.upload')?.retryClass).toBe('token-upload')
    expect(byEntry.get('files.presign')?.retryClass).toBe('token-upload')
    expect(byEntry.get('account.balance')?.retryClass).toBe('safe-read')
    expect(byEntry.get('account.usage')?.retryClass).toBe('safe-read')
  })

  it('declares the four mask-session endpoints, statuses, send variants and finish fields', () => {
    const sessions = TRIPO_MANIFEST.nonTask.maskSessions
    expect(sessions.taskType).toBe('segment_mask_session')
    expect(sessions.statuses).toEqual(['ready', 'awaiting_confirm', 'closed'])
    expect(sessions.open.path).toBe('/mesh/segment-mask/sessions')
    expect(sessions.open.imageKinds).toEqual(['file_token', 'url'])
    expect(sessions.open.defaultAutoAnalyze).toBe(true)
    expect(sessions.open.responseFields).toEqual([
      'session_id',
      'status',
      'turn_count',
      'max_turns',
      'max_masks',
      'final_mask_version',
      'expires_at',
      'created_at',
      'masks',
      'messages',
    ])
    expect(sessions.send.path).toBe('/mesh/segment-mask/sessions/{session_id}/messages')
    expect(Object.keys(sessions.send.resultTypes)).toEqual([
      'reply',
      'mask',
      'mask_failed',
      'limit_reached',
    ])
    expect(sessions.send.resultTypes.mask).toContain('mask_url')
    expect(sessions.send.resultTypes.reply).toEqual(['type', 'assistant_reply'])
    expect(sessions.send.limitReasons).toEqual(['max_masks', 'max_turns'])
    for (const type of ['reply', 'mask', 'mask_failed', 'limit_reached', 'error']) {
      expect(sessions.send.streamEvents.terminal).toContain(type)
    }
    expect(sessions.send.streamEvents.progress).toBe('progress')
    expect(sessions.send.streamEvents.heartbeatSeconds).toBe(15)
    expect(sessions.get.path).toBe('/mesh/segment-mask/sessions/{session_id}')
    expect(sessions.finish.path).toBe('/mesh/segment-mask/sessions/{session_id}/finish')
    expect(sessions.finish.responseFields).toEqual([
      'session_id',
      'task_status',
      'mask_version',
      'mask_url',
      'masks',
      'llm_turns',
      'charged_credits',
    ])
    expect(sessions.finish.maskVersion).toEqual({
      type: 'positive-integer',
      nullable: true,
      omittedMeans: 'cancelled',
    })
    expect(sessions.limits).toMatchObject({
      maxMasks: 8,
      maxTurns: 20,
      expiresMinutes: 20,
      holdCredits: 200,
      creditsPerMask: 15,
      creditsPerTurn: 4,
      maxChargeCredits: 200,
    })
  })

  it('declares task query and batch query contracts with retention and legacy status handling', () => {
    const tasks = TRIPO_MANIFEST.nonTask.tasks
    expect(tasks.get.path).toBe('/tasks/{task_id}')
    expect(tasks.get.canonicalStatuses).toEqual([
      'queued',
      'running',
      'success',
      'failed',
      'cancelled',
    ])
    expect(tasks.get.legacyFailedStatuses).toEqual(['banned', 'expired'])
    expect(tasks.get.unknownStatusNonTerminal).toBe(true)
    expect(tasks.get.responseFields).toEqual(
      expect.arrayContaining([
        'task_id',
        'type',
        'status',
        'progress',
        'output',
        'error_code',
        'error_message',
        'credits_consumed',
        'cost_amount',
        'currency',
        'files_expired',
        'files_expire_at',
        'created_at',
        'completed_at',
      ]),
    )
    expect(tasks.get.retention).toEqual({
      days: 7,
      expiredOutputOmitted: true,
      expireAtFormula: '(UTC creation date + 8 days)T00:00:00Z',
    })
    expect(tasks.list.path).toBe('/tasks/list')
    expect(tasks.list.requestFields).toEqual(['task_ids'])
    expect(tasks.list.minItems).toBe(1)
    expect(tasks.list.maxItems).toBe(100)
    expect(tasks.list.responseFields).toEqual(['tasks', 'missed'])
    expect(tasks.list.readOnly).toBe(true)
  })

  it('declares the two upload matrices, aliases and product limits', () => {
    const files = TRIPO_MANIFEST.nonTask.files
    expect(files.productLimits).toEqual({
      imageMaxBytes: 20971520,
      modelMaxBytes: 157286400,
      multipartAutoThresholdBytes: 62914560,
    })
    expect(files.aliases).toEqual({ jpg: 'jpeg' })
    expect(files.multipart).toMatchObject({
      method: 'POST',
      path: '/files',
      formField: 'file',
      responseFields: ['file_token'],
    })
    expect(files.presign).toMatchObject({
      method: 'POST',
      path: '/files/presign',
      requestFields: ['format'],
      responseFields: ['presigned_url', 'file_token', 'expires_in'],
      putMethod: 'PUT',
      putAuthorization: false,
    })
    expect(files.presign.formats).toEqual([
      'jpeg',
      'png',
      'webp',
      'bmp',
      'tiff',
      'glb',
      'gltf',
      'fbx',
      'obj',
      'stl',
      '3mf',
      'usdz',
    ])
    expect(files.multipart.formats).toEqual(['jpeg', 'png', 'glb', 'gltf', 'fbx', 'obj', 'stl'])
    for (const format of ['webp', 'bmp', 'tiff', '3mf', 'usdz'] as const) {
      expect(files.formats[format]).toMatchObject({ multipart: false, presign: true })
    }
    for (const format of ['jpeg', 'png', 'glb', 'gltf', 'fbx', 'obj', 'stl'] as const) {
      expect(files.formats[format]).toMatchObject({ multipart: true, presign: true })
    }
  })

  it('declares account balance/usage whitelists and rejects leaked asset fields', () => {
    const account = TRIPO_MANIFEST.nonTask.account
    expect(account.balance).toMatchObject({
      method: 'GET',
      path: '/account/balance',
      free: true,
      responseFields: ['balance', 'frozen', 'currency', 'balance_amount', 'frozen_amount'],
    })
    expect(account.usage.method).toBe('GET')
    expect(account.usage.path).toBe('/account/usage/history')
    expect(account.usage.queryFields).toEqual(['start_time', 'end_time', 'page_size', 'cursor'])
    expect(account.usage.constraints).toEqual({
      rfc3339WithOffset: true,
      endAfterStart: true,
      maxRangeDays: 31,
      pageSizeMin: 1,
      pageSizeMax: 100,
      cursorNonEmptyString: true,
    })
    expect(account.usage.itemWhitelist).toEqual([
      'task_id',
      'type',
      'model_version',
      'status',
      'created_at',
      'completed_at',
      'credits_consumed',
      'cost_amount',
      'currency',
    ])
    expect(account.usage.pageFields).toEqual(['items', 'has_more', 'next_cursor'])
    for (const field of [
      'prompt',
      'input',
      'output',
      'thumbnail',
      'download_url',
      'model_url',
      'generated_image_url',
    ]) {
      expect(account.usage.forbiddenFields).toContain(field)
      expect(account.usage.itemWhitelist).not.toContain(field)
    }
  })

})
