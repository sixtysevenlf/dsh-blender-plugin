import type { ToolArgs, ToolOutput } from '../../contracts/tool.js'

export const TOOL_NAME = 'blender_see' as const
export type Args = ToolArgs<typeof TOOL_NAME>
export type Output = ToolOutput<typeof TOOL_NAME>

export const DESCRIPTION =
  '【看 GUI】只服务 GUI 会话：viewpoint=viewport（当前视口）/ camera（当前帧相机）/ custom（from+look_at 自定义机位），mode=frame（默认单帧）或 sequence（固定机位序列帧，只 viewport/custom）。' +
  '固定档位 aspect=1:1（544/768/1024/1280）、4:3（640/960/1280）、16:9（1024/1152/1280），默认 16:9+1024；只给 aspect 取该比例最小档；非法值直接报错不夹取。' +
  'camera 只取当前帧求值（不改 scene.camera / 帧 / 选择 / 用户视口）；PANO 不支持、DOF/运动模糊只给 preview_only。' +
  'sequence 不执行 code、不改场景、失败不回落无头 worker。headless 渲染请用 blender_run(kind=render)。'
