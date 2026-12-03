// Addon diagnosis branches: handshake rejection, no addon, ambiguous instance.
//
// Split from doctor.ts to keep both files under the 600-line budget; these three
// branches are pure (instances/error in, diagnosis out) and share one hint table.
import type { AddonHandshakeError, AddonInstanceView } from '../../transport/addon-ws.js'

/** 握手后设置阶段的失败有自己的归因：版本对不上和"卡在导入"不能混成一句。 */
export function handshakeHint(code: string): string {
  if (code === 'ack_timeout')
    return 'addon 连上了但没在时限内确认握手设置：看 Blender 控制台是否卡在 import dsh_blender_runtime（盘符映射/权限），修好后重连。'
  if (code === 'manifest_mismatch' || code === 'settings_failed')
    return 'addon 读到的是另一份 blender/python/dsh_blender_runtime（旧副本或路径映射错误）：重装插件、重启 Blender 后重连。'
  return '旧 addon 重连会持续被拒绝；升级到 2.1.1（protocol 13）并重启 Blender。'
}

export function handshakeDiagnosis(rejection: AddonHandshakeError): Record<string, unknown> {
  const settingsStage = ['ack_timeout', 'manifest_mismatch', 'settings_failed'].includes(
    rejection.code,
  )
  return {
    kind: 'addon-handshake-rejected',
    stage: 'handshake',
    connected: false,
    tcp: true,
    ready_instances: 0,
    code: rejection.code,
    upgrade_required: rejection.upgrade_required === true,
    summary:
      'Gateway 在，但 addon 握手被拒绝：' +
      rejection.message +
      (settingsStage
        ? '这不是版本问题，而是握手设置没能落地。'
        : '这不是 addon 未启动，而是 addon 版本/协议不匹配。'),
    fix: rejection.fix,
    hint: handshakeHint(rejection.code),
    error: rejection.message,
  }
}

export function noAddonDiagnosis(instances: AddonInstanceView[]): Record<string, unknown> {
  return {
    kind: 'addon-unreachable',
    stage: 'transport',
    connected: false,
    tcp: false,
    ready_instances: 0,
    instances: instances.map((x) => x.instanceId),
    summary:
      'Gateway 在，但没有 Blender addon 连接到 Gateway —— Blender 未启动、DSH Blender Bridge 扩展未启用/未连接，或仍在握手。',
    fix: '启动 Blender 4.2.10 LTS，在 3D 视图 N 面板启用「DSH Blender Bridge」2.1.1（protocol 13），确认扩展显示已连接 Gateway；纯渲染/批处理改用 blender_run。',
    hint: 'Gateway /health 只证明 Gateway 进程存活，不代表 blender/addon/bpy 可用。',
    error: 'no addon connected to Gateway',
  }
}

export function ambiguousDiagnosis(ready: AddonInstanceView[]): Record<string, unknown> {
  return {
    kind: 'ambiguous-instance',
    stage: 'transport',
    connected: true,
    tcp: true,
    ready_instances: ready.length,
    instances: ready.map((x) => x.instanceId),
    summary:
      'Gateway 有多个 Blender 实例连接，doctor 不能替你选一个：' +
      ready.map((x) => x.instanceId).join(' / '),
    fix: '在调用里显式传 instanceId（或先停掉多余实例），再重试 doctor。',
    hint: '多实例时任何省略 instanceId 的路由都必须报 ambiguity，不能静默选第一个。',
    error: 'ambiguous addon instance',
  }
}

/**
 * Per-key settings view for one instance. doctor shows the five buckets as they
 * are — a pending main-thread key is *not* applied, and a failed `runtime` means
 * the tree never installed, so the instance cannot serve paused captures.
 */
export function settingsReport(settings: AddonInstanceView['settings']): Record<string, unknown> {
  if (!settings) return { present: false }
  const blockedBy = new Map(settings.blocked.map((row) => [row.key, row.by]))
  return {
    present: true,
    root: settings.root,
    form: settings.form,
    settings_rev: settings.settings_rev,
    epoch: settings.epoch,
    manifest_ms: Math.round(settings.manifest_ms),
    import_ms: Math.round(settings.import_ms),
    loaded_modules: Object.keys(settings.loaded_versions).length,
    stale_modules: settings.stale_tree.map((row) => row.key),
    applied: settings.applied,
    pending: settings.pending,
    ignored: settings.ignored,
    failed: settings.failed,
    blocked: settings.blocked,
    blocked_by: Object.fromEntries(blockedBy),
    manifest_mismatch: settings.manifest_mismatch,
    paused_capture: !settings.failed.some((row) => row.key === 'runtime'),
    updated_at: settings.updated_at,
  }
}
