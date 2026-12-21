/**
 * DNN config-card fields registered by the plugin entry.
 *
 * The schema text lives with the feature; `src/plugin.ts` only wires it into
 * the plugin `Config`. Keeping the builders here avoids importing the host
 * plugin-settings module for the docs URL from the entry file.
 */
import { DNN_DOC_URL } from '../../host/plugin-settings.js'
import type { z as zodExport } from '../../contracts/tool.js'

type Zod = NonNullable<typeof zodExport>

export function dnnFeatureField(zod: Zod) {
  return zod
    .boolean()
    .default(false)
    .experimental()
    .description('实验性：启用 OpenCV DNN 目标检测（默认关闭）')
}

export function visionDnnField(zod: Zod) {
  return zod
    .object({
      backend: zod
        .union(['opencv', 'onnxruntime'])
        .default('opencv')
        .description('opencv 开箱可用；onnxruntime 需自备 venv（GPU 见文档）'),
      device: zod
        .union(['cpu', 'auto', 'gpu'])
        .default('cpu')
        .description('opencv 后端只支持 cpu；auto/gpu 需要 onnxruntime'),
    })
    .link(DNN_DOC_URL)
}
