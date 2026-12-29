/** 按目标端返回 1.3 实测结论对应的薄适配；两端当前均不可取得可验证的专项用户事件。 */
import { createDesktopHostUserSource } from './host-user-source-desktop.js'
import { createWebHostUserSource } from './host-user-source-web.js'
import type { HostTarget, TrustedUserEventSource } from './human-decisions.js'

export function createHostUserSource(target: HostTarget): TrustedUserEventSource {
  return target === 'web' ? createWebHostUserSource() : createDesktopHostUserSource()
}
