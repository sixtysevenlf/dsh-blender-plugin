// engine API：自定义视角捕获
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { winToWsl } from '../../config/platform.js'
import type { EngineApiDeps } from './index.js'

/**
 * The add-on's capture kernel returns its payload as a JSON string (see
 * render/view/capture.py and matrices.py::_j). Other callers already decode it;
 * the view API must do the same before it reads `info.path`.
 */
function parseViewInfo(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'string') return raw as Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed === null ? null : (parsed as Record<string, unknown>)
  } catch {
    throw new Error('view 失败：捕获结果不是合法 JSON')
  }
}

export function createViewApi(E: EngineApiDeps) {
  const { addon, metrics } = E
  return {
    async view(spec: Record<string, unknown> = {}, instanceId = '') {
      metrics.views++
      // 未指定输出路径时用配置里的工作目录（保证 Blender 与宿主两端都能访问）
      const spec2 = Object.assign({}, spec || {})
      // Concurrent captures must never read another draw's PNG from the shared view path.
      const ownedPath = spec2.capture_id ? E.paths.VIEW_PNG_WIN + '.' + randomUUID() + '.png' : null
      if (ownedPath) spec2.path = ownedPath
      else if (!spec2.path) spec2.path = E.paths.VIEW_PNG_WIN
      try {
        // 3.1：view 的捕获在 add-on 侧按会话包根 import（冷路径也能出图），
        // 不再需要先往目标实例注入内核。暂停时也直接走只读命令。
        const info = parseViewInfo(
          await addon.send(
            'get_viewport_screenshot',
            { spec: spec2 },
            Math.max(30000, Number(spec.timeoutMs) || 120000),
            instanceId ? { instanceId } : {},
          ),
        )
        if (!info || info.ok === false) {
          if (info && info.code === 'kernel_not_loaded')
            throw new Error(
              'view 失败：只读捕获需要共享内核；请恢复 AI 操作一次注入内核后重试（kernel_not_loaded）',
            )
          throw new Error('view 失败: ' + JSON.stringify(info).slice(0, 300))
        }
        if (typeof info.path !== 'string' || !info.path) {
          throw new Error(
            `view 失败：捕获结果缺少 path（keys=${Object.keys(info).join(',') || 'none'}）`,
          )
        }
        if (ownedPath && info.path !== ownedPath) throw new Error('view 失败：捕获路径不匹配')
        metrics.lastView = { at: Date.now(), ms: info.ms, mode: info.mode, path: info.path }
        return { png: fs.readFileSync(winToWsl(info.path)), meta: info }
      } finally {
        if (ownedPath) {
          try {
            fs.unlinkSync(winToWsl(ownedPath))
          } catch {
            // An interrupted capture may not have produced a file.
          }
        }
      }
    },
  }
}
