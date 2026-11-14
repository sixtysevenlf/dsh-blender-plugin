// 配方库 API 调用
// @imports
import { extractLoop } from '../core/output/index.js'
import { KERNEL_BOOTSTRAP } from '../core/kernel/index.js'

export interface PresetDeps {
  addon: import('../transport/probes.js').AddonClient
  /** 3.1：不再需要预注入；脚本里用 K.api("core.presets")。 */
}

export function createPresetApi(E: PresetDeps) {
  const { addon } = E
  /** 配方库：save / list / get / delete / apply / export / import / help */
  async function presetCall(op: unknown, payload: unknown): Promise<unknown> {
    const body =
      'print("LOOP " + K.api("core.presets")["dispatch"](' +
      JSON.stringify(String(op || 'list')) +
      ', _json.dumps(_json.loads(' +
      JSON.stringify(JSON.stringify(payload || {})) +
      '))))'
    return extractLoop(
      await addon.send(
        'execute_code',
        { code: KERNEL_BOOTSTRAP + '\nimport json as _json\n' + body },
        300000,
      ),
    )
  }
  return { presetCall }
}
