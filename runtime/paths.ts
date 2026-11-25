/**
 * 路径与常量（从 engine.mjs 外移）
 *
 * 绝对/跨 OS 路径、临时目录、addon 侧命令目录，以及路径辅助依赖的 `ENV_SETTINGS`（3.1 起）。
 * engine.mjs 具名导入并原样重导出 ⇒ 对外面逐字节不变（tmp/snap.mjs / snap_norm.mjs 对拍）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CFG, IS_WIN, IS_MAC, blenderPath } from './config.js'

/** 与 engine.mjs 同目录（runtime/） */
export const HERE = path.dirname(fileURLToPath(import.meta.url))
/**
 * Python 包根：**含 `dsh_blender_runtime/` 的目录**（`<plugin>/blender/python`），也就是要放进
 * `sys.path` 的那一条。源码树与构建产物都指向 `<plugin>/blender/python`；找不到就抛错：静默回退会让 `loadPyModuleManifest()` 在 import 期读不到
 * `modules.json`，错误会拖到第一次握手才出现。
 */
export const PY_ROOT = (() => {
  const fromSource = path.resolve(HERE, '..', 'blender', 'python')
  if (fs.existsSync(path.join(fromSource, 'dsh_blender_runtime'))) return fromSource
  const fromBuilt = path.resolve(HERE, '..', '..', 'blender', 'python')
  if (fs.existsSync(path.join(fromBuilt, 'dsh_blender_runtime'))) return fromBuilt
  throw new Error(
    '找不到 Python 包根（应含 dsh_blender_runtime/）：试过 ' + fromSource + ' 与 ' + fromBuilt,
  )
})()

/**
 * Paired live/view PNG paths: the Blender-side form follows the configured
 * Blender executable (Windows host, WSL + Windows Blender, or same-OS Linux).
 */
export const PATHS = {
  livePngWin: blenderPath(path.join(CFG.workDirWsl, 'dsh_live_viewport.png')),
  livePngWsl: path.join(CFG.workDirWsl, 'dsh_live_viewport.png'),
  viewPngWin: blenderPath(path.join(CFG.workDirWsl, 'dsh_view_capture.png')),
  viewPngWsl: path.join(CFG.workDirWsl, 'dsh_view_capture.png'),
}

export const ADDRESS = { host: CFG.addonHost, port: CFG.addonPort }
export const WIN_TMP = CFG.workDirWin
export const WSL_TMP = CFG.workDirWsl
export const LIVE_PNG_WIN = PATHS.livePngWin
export const LIVE_PNG_WSL = PATHS.livePngWsl
/**
 * 把宿主侧路径表达成「Blender 进程侧」的形式。
 * Windows：path.win32.join（反斜杠 + 盘符）；WSL：wslToWin；macOS：identity（同机同 OS）。
 * macOS 支持：原先散落的 path.win32.join 在 mac 上会产出 \Users\... 这种垃圾串，
 * 统一收到这里，避免以后再漏。
 */
export function blenderJoin(...parts: string[]): string {
  return blenderPath(path.join(...parts))
}
/**
 * Python 领域包布局。真实实现在 blender/python/dsh_blender_runtime/<domain>/，**公开模块名不变**
 * （preload / module 字段照旧）。当前布局不再有扁平 <name>.py shim：
 * 每个模块（含 generator / uv_tools）都必须登记领域并落在 blender/python/dsh_blender_runtime/<domain>/。
 *
 * 唯一映射源是 blender/python/dsh_blender_runtime/modules.json —— paths.ts / offline_bootstrap.py /
 * layout 契约测试都读同一份清单，这里不再维护第二份硬编码表。
 */
interface PyModuleManifest {
  version: number
  domains: string[]
  modules: Record<string, string>
  /** 登记在 modules.json 但不作为 `K.api` 地址的模块（装载器/守护/无模块级 API）。 */
  nonAddresses: string[]
  /** 以包形态（`<domain>/<name>/__init__.py`）落盘的模块；其余都是单文件。 */
  packages: string[]
}

function loadPyModuleManifest(): PyModuleManifest {
  const file = path.join(PY_ROOT, 'dsh_blender_runtime', 'modules.json')
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    throw new Error('读取 Python 模块清单失败：' + file + '（' + String(e) + '）', { cause: e })
  }
  const parsed = raw as Partial<PyModuleManifest>
  const domains = Array.isArray(parsed.domains) ? parsed.domains.map(String) : []
  const modules =
    parsed.modules && typeof parsed.modules === 'object'
      ? (parsed.modules as Record<string, string>)
      : {}
  if (!domains.length || !Object.keys(modules).length) {
    throw new Error('Python 模块清单格式错误：' + file)
  }
  const declared = Array.isArray(parsed.nonAddresses) ? parsed.nonAddresses.map(String) : []
  for (const name of declared) {
    if (!Object.prototype.hasOwnProperty.call(modules, name))
      throw new Error('Python 模块清单 nonAddresses 里有未登记模块：' + name + '（' + file + '）')
  }
  const nonAddresses = declared.sort()
  const packaged = Array.isArray(parsed.packages) ? parsed.packages.map(String) : []
  for (const name of packaged) {
    if (!Object.prototype.hasOwnProperty.call(modules, name))
      throw new Error('Python 模块清单 packages 里有未登记模块：' + name + '（' + file + '）')
  }
  return {
    version: Number(parsed.version) || 0,
    domains,
    modules,
    nonAddresses,
    packages: packaged.sort(),
  }
}

const PY_MANIFEST = loadPyModuleManifest()
export const PY_DOMAINS: string[] = PY_MANIFEST.domains
/** 有模块级 `API`、可作 `K.api("<domain>.<module>")` 地址的模块名（已排除 nonAddresses）。 */
export const PY_ADDRESSES: string[] = Object.keys(PY_MANIFEST.modules)
  .filter((n) => !PY_MANIFEST.nonAddresses.includes(n))
  .sort()
/** 登记了但没有模块级 API 的模块（kit / worker / offline_bootstrap / open3d_check）。 */
export const PY_NON_ADDRESSES: string[] = PY_MANIFEST.nonAddresses
export const PY_MODULE_DOMAIN: Record<string, string> = PY_MANIFEST.modules
/** modules.json 声明的包形态模块（`<domain>/<name>/__init__.py`）。 */
export const PY_PACKAGES: string[] = PY_MANIFEST.packages
export interface PyModuleEntry {
  /** 相对 dsh_blender_runtime/ 的清单键：<domain>/<name>.py 或 <domain>/<name>/__init__.py。 */
  key: string
  /** 绝对路径（文件形式）。 */
  file: string
}

/**
 * 公开模块名 → 包内入口。唯一登记源是 modules.json；入口**两种形态都接受**：
 * 单文件 `<domain>/<name>.py`，或包 `<domain>/<name>/__init__.py`。
 * 握手 manifest、versions 与 preload 共用这一条解析，避免第二份布局规则。
 */
export function pyModuleEntry(name: unknown): PyModuleEntry {
  const n = String(name == null ? '' : name)
    .trim()
    .replace(/\.py$/, '')
  const d = Object.prototype.hasOwnProperty.call(PY_MODULE_DOMAIN, n) ? PY_MODULE_DOMAIN[n] : null
  if (!d)
    throw new Error(
      '未知的 runtime Python 模块：' +
        n +
        '（modules.json 未登记；可用：' +
        pyModuleNames().join(', ') +
        '）',
    )
  const dir = path.join(PY_ROOT, 'dsh_blender_runtime', d)
  if (PY_PACKAGES.includes(n)) {
    const packaged = path.join(dir, n, '__init__.py')
    if (!fs.existsSync(packaged))
      throw new Error(
        'Python 模块 ' +
          n +
          ' 在 modules.json 里声明为包，但缺少 ' +
          packaged +
          '（应含入口 __init__.py）',
      )
    return { key: d + '/' + n + '/__init__.py', file: packaged }
  }
  const fileForm = path.join(dir, n + '.py')
  if (!fs.existsSync(fileForm))
    throw new Error(
      'Python 模块 ' +
        n +
        ' 缺少入口 ' +
        fileForm +
        '（包形态须在 modules.json 的 packages 里声明）',
    )
  return { key: d + '/' + n + '.py', file: fileForm }
}

/** 公开模块名 → blender/python/dsh_blender_runtime/<domain>/<name>.py（包模块返回其 __init__.py）。 */
export function pyModuleFile(name: unknown): string {
  return pyModuleEntry(name).file
}
/** 全部公开模块名（preload 报错时列出用；不随文件系统变化）。 */
export function pyModuleNames(): string[] {
  return Object.keys(PY_MODULE_DOMAIN).sort()
}
export function pyModuleExists(name: unknown): boolean {
  try {
    return fs.existsSync(pyModuleFile(name))
  } catch (e) {
    return false
  }
}
/** 共享内核（kit）：JSON/API 样板·单位·几何·度量·回执骨架的唯一实现 */
export const KIT_PATH = pyModuleFile('kit')
/** 几何底座（geo）：**机制层** —— 布尔/开孔/开槽/镜像/阵列/拉伸/放样/倒角/自动平滑。
 *  只给动词、不给名词（不含任何形状默认值）；与 kit 同等由 KERNEL_BOOTSTRAP 保证在场。 */
export const GEO_PATH = pyModuleFile('geo')
export const RUNNER_PATH = pyModuleFile('runner')
export const PERF_PATH = pyModuleFile('perf')
export const VIEW_PATH = pyModuleFile('view')
/** 契约层：组件/连接注册、包络/干涉/接口校验、破坏性门控、证据账本、三态判定 */
export const CONTRACT_PATH = pyModuleFile('contract')
/** 规划器：对象图 → 诊断 → 编译到 bpy → 图导出 */
export const PLANNER_PATH = pyModuleFile('planner')
export const WORKER_PATH = pyModuleFile('worker')
export const TXN_PATH = pyModuleFile('txn')
/** 内置 QC（v0.7.0）：掩膜 / IoU / 剖面 / 对照图 + 内环 measure 预置 */
export const QC_PATH = pyModuleFile('qc')
/** 渲染 harness（v0.8.8）：自动取景 + 固定三点光 + 逐张 jsonl 计时 + 预算判定 */
export const QC_RENDER_PATH = pyModuleFile('qc_render')
/** 配方库（v0.8.2）：参数组合的保存 / 套用 / 导出 */
export const PRESET_PATH = pyModuleFile('presets')
/** 网格体检（v0.9.0 接通）：audit_* 前缀 op 走这里。
 *  此前 audit.py 只存在于 preload 通道，docs 里文档化的 blender_op(op="audit_mesh") 其实没有路由。 */
export const AUDIT_PATH = pyModuleFile('audit')
/** 拼图（v0.9.0 接通）：montage op 走这里（证据分级 L2：裁切拼图给眼看的少数格） */
export const MONTAGE_PATH = pyModuleFile('montage')
/** 铰接/机构（v0.9.0）：关节实测 + 扫掠验证 + URDF/USDA 导出（motion_* 前缀 op） */
export const MOTION_PATH = pyModuleFile('motion')
/** 骨骼动画验收（3.2）：animation_* 前缀 op（report/help 走 session-read，selftest 走写门）。 */
export const ANIMATION_PATH = pyModuleFile('animation')
/** 交付导出（v0.9.0）：单位盒归一化 + 多组 OBJ/MTL + manifest(md5)（deliver_* 前缀 op） */
export const DELIVER_PATH = pyModuleFile('deliver')
/** 生成器注册表（v0.9.0 · #18 代码化建模通道的 Blender 原生轻量版）：已归入 geometry 领域包。 */
export const GENERATOR_PATH = pyModuleFile('generator')
/** 程序化雕刻（v0.9.6 · 上游整合）：sculpt_* 前缀 op 走这里。
 *  上游两家都做不到程序化雕刻（blend-ai 自述不能模拟笔触；mcp-for-blender 没有雕刻），
 *  本模块用 numpy 位移笔刷 + 拓扑准备 + 遮罩把"雕刻"变成可复算的几何操作。 */
export const SCULPT_PATH = pyModuleFile('sculpt')
/** 网格修复闭环（v0.9.6 · 上游整合）：fix_* 前缀 op —— audit 只诊断，这里负责治。 */
export const FIX_PATH = pyModuleFile('mesh_fix')
/** UV 四件套（v0.9.6 · 上游整合）：已归入 geometry 领域包。 */
export const UV_PATH = pyModuleFile('uv_tools')
/** 制造检查（v0.9.6 · 上游整合）：print_* 前缀 op（薄壁 / 悬垂 / 壳体 / 汇总）。 */
export const PRINT_PATH = pyModuleFile('printcheck')
/** 沿路径扫掠（v0.9.6 · 上游整合）：sweep_* 前缀 op（管路/线缆/轨道 + 弯折半径先算后建）。 */
export const SWEEP_PATH = pyModuleFile('sweep')
/** 材质节点图（v0.9.6）：material_* 前缀 op —— 实测 2,732 次节点连线 / 204 个脚本在重复造轮子 */
export const MATERIAL_PATH = pyModuleFile('material')
/** 渲染状态跟踪（v0.9.6）：渲染开始写磁盘标记、结束删；后端读文件秒判 busy */
export const RENDER_GUARD_PATH = pyModuleFile('render_guard')
/** 规格驱动门包（v0.9.6 · 现场反馈 #3）：一份 spec 跑完所有门（三态判定） */
export const GATE_PATH = pyModuleFile('gate')
/** 参考图量具（整合方案）：量成数字 / 裁出来放大 / 画回去 / 差分 */
export const IMG_PATH = pyModuleFile('imgtools')
/** 门标定套件：注入 8 类缺陷量门抓得住几类 + 健康基线对照 */
export const CALIB_PATH = pyModuleFile('calib')
/** 人脸比例门：landmarks → 6 个无量纲比例 → 与经典/参考比差 */
export const FACE_PATH = pyModuleFile('faceeval')
/** 人形素体（零素材）：关节坐标+半径 → Skin+Subsurf → 比例正确的假人 */
export const HUMAN_PATH = pyModuleFile('human')
/** 成对间隙门：规则表驱动的最近距离 + 互穿判定 */
export const CLEARANCE_PATH = pyModuleFile('clearance')
/** 车辆外壳：纵向剖面 → 放样成壳（解析轮眉）+ 比例门 */
export const VEHICLE_PATH = pyModuleFile('vehicle')
/** 参考图通用还原方法层：类别协议 + 通用量具/放样/拟合/分件/旋转体 */
export const SHAPE_PATH = pyModuleFile('shapegen')
/** 流水线：工件注册表 + 步骤编排 */
export const PIPELINE_PATH = pyModuleFile('pipeline')
/** 装配：manifest / 全对全分类扫描 / 合并 / 装配门 */
export const ASSEMBLY_PATH = pyModuleFile('assembly')
/** 白模：声明式 blockout + 3 视图 + GLB 导出 */
export const BLOCKOUT_PATH = pyModuleFile('blockout')
/** 同机位 QC 视觉报告（verdict-first） */
export const VISUALREPORT_PATH = pyModuleFile('visualreport')
/** 无头多视轮廓拟合（解析投影，不渲染） */
export const SHAPESOLVE_PATH = pyModuleFile('shapesolve')
/** 缺陷注入/基线回放评估（evalharness） */
export const EVALHARNESS_PATH = pyModuleFile('evalharness')
/** 曲面算法包：loft/sweep/patch/validate */
export const SURFACE_PATH = pyModuleFile('surface')
/**
 * 用户 Blender 配置目录（GPU 偏好所在）—— 无头进程默认读不到它，Cycles 会静默回落 CPU。
 * 分享版默认 null（用系统默认配置）；要继承某套配置就设 DSH_BLENDER_USER_CONFIG / 配置项 blenderUserConfig。
 */
export const USER_CONFIG_WIN = process.env.BLENDER_USER_CONFIG || CFG.blenderUserConfig || null
export const USER_SCRIPTS_WIN = process.env.BLENDER_USER_SCRIPTS || CFG.blenderUserScripts || null
/** GPU 前导：无头进程里把 Cycles 设备配好，并打印 DSH_GPU 回执（详见 README「GPU 语义」） */
/**
 * 引擎前导（v0.8.0）：默认 **EEVEE + 光追**，可选 cycles（OptiX 设备前导）/ keep（不动）。
 * 为什么默认换 EEVEE：① 它本来就是纯 GPU 渲染，走图形后端（本机 OPENGL / RTX 4060），
 *   **不依赖 compute_device_type 这类"偏好"** → 无头里不会像 Cycles 那样静默回落 CPU；
 * ② 实测（360 对象 / 350 网格 / 512×512 / 64 采样）：EEVEE+RT 预热帧 **1.35 s** vs Cycles GPU **3.13 s**（2.3×）；
 * ③ 代价：首帧着色器编译 ~16 s → 迭代请配 blender_run 热会话（编译一次，此后每帧 1.35 s）。
 * 回执标记沿用 DSH_GPU（兼容），内含 engine / backend / renderer / rt 状态。
 */
export const GPU_PRELUDE = [
  'def _dsh_engine_setup():',
  '    import bpy, json',
  '    mode = __DSH_ENGINE__',
  '    manual = __DSH_GPU_MANUAL__',
  '    info = {"mode": mode, "manual": manual}',
  '    try:',
  '        import gpu',
  '        info["backend"] = gpu.platform.backend_type_get()',
  '        info["renderer"] = gpu.platform.renderer_get()',
  '    except Exception as e:',
  '        info["backend"] = "n/a: %s" % str(e)[:60]',
  '    sc = bpy.context.scene',
  '    info["before"] = {"engine": sc.render.engine}',
  '    if mode == "keep":',
  '        info["ok"] = True',
  '        info["skipped"] = True',
  '        info["after"] = {"engine": sc.render.engine}',
  '        print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '        return',
  '    if mode == "cycles":',
  '        try:',
  '            prefs = bpy.context.preferences.addons["cycles"].preferences',
  '        except Exception as e:',
  '            info.update({"ok": False, "error": "no cycles prefs: %s" % e})',
  '            print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '            return',
  '        def snap():',
  '            try:',
  '                devs = [d.name for d in prefs.devices if d.use and d.type != "CPU"]',
  '            except Exception:',
  '                devs = []',
  '            return {"device_type": prefs.compute_device_type, "scene_device": getattr(sc.cycles, "device", None), "gpu_enabled": devs}',
  '        info["cycles_before"] = snap()',
  '        if info["cycles_before"]["device_type"] == "NONE" or not info["cycles_before"]["gpu_enabled"]:',
  '            chosen = None',
  '            errs = []',
  '            for t in ["OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"]:',
  '                try:',
  '                    prefs.compute_device_type = t',
  '                    prefs.get_devices()',
  '                    if [d for d in prefs.devices if d.type != "CPU"]:',
  '                        for d in prefs.devices:',
  '                            d.use = (d.type != "CPU")',
  '                        chosen = t',
  '                        break',
  '                except Exception as e:',
  '                    errs.append("%s: %s" % (t, e))',
  '            info["tried"] = errs',
  '            info["configured"] = chosen',
  '            if not chosen:',
  '                info["error"] = "no GPU backend available (tried OPTIX/CUDA/HIP/ONEAPI/METAL)"',
  '        try:',
  '            sc.render.engine = "CYCLES"',
  '            if info.get("configured"):',
  '                sc.cycles.device = "GPU"',
  '        except Exception as e:',
  '            info["engine_set_err"] = str(e)[:80]',
  '        info["cycles_after"] = snap()',
  '        a = info["cycles_after"]',
  '        info["fell_back_to_cpu"] = bool(a["device_type"] == "NONE" or not a["gpu_enabled"])',
  '        info["ok"] = (not info["fell_back_to_cpu"]) or (not manual)',
  '        info["after"] = {"engine": sc.render.engine}',
  '        print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '        return',
  '    ee = getattr(sc, "eevee", None)',
  '    info["before"]["rt"] = getattr(ee, "use_raytracing", None)',
  '    info["before"]["samples"] = getattr(ee, "taa_render_samples", None)',
  '    try:',
  '        # 4.2–4.9 → BLENDER_EEVEE_NEXT，5.0+ → BLENDER_EEVEE；名字不对抛 TypeError，',
  '        # 旧代码在 except 里吞掉，光追/采样静默丢失。版本门在前，失败换另一个名字。',
  '        order = ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE") if (4, 2, 0) <= bpy.app.version < (5, 0, 0) \\',
  '            else ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT")',
  '        tried, eng_err, eng_ok = [], None, False',
  '        for name in order:',
  '            tried.append(name)',
  '            try:',
  '                sc.render.engine = name',
  '                eng_ok = True',
  '                break',
  '            except (TypeError, ValueError) as exc:',
  '                eng_err = exc',
  '        if not eng_ok:',
  '            info["ok"] = False',
  '            info["error"] = "EEVEE 标识都不被接受（%s）：%s" % (" / ".join(tried), eng_err)',
  '            info["engine_tried"] = tried',
  '            info["after"] = {"engine": sc.render.engine}',
  '            print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '            return',
  '        info["engine"] = sc.render.engine',
  '        if ee is not None:',
  '            if hasattr(ee, "use_raytracing"):',
  '                ee.use_raytracing = True',
  '            if hasattr(ee, "ray_tracing_method"):',
  '                try:',
  '                    ee.ray_tracing_method = "SCREEN"',
  '                except Exception:',
  '                    pass',
  '            if hasattr(ee, "use_shadows"):',
  '                ee.use_shadows = True',
  '            for attr, val in (("shadow_ray_count", 2), ("shadow_step_count", 8)):',
  '                if hasattr(ee, attr):',
  '                    try:',
  '                        setattr(ee, attr, val)',
  '                    except Exception:',
  '                        pass',
  '            cur = getattr(ee, "taa_render_samples", 64) or 64',
  '            if hasattr(ee, "taa_render_samples") and cur < 64:',
  '                ee.taa_render_samples = 64',
  '        info["configured"] = "eevee-rt" if (ee is not None and getattr(ee, "use_raytracing", False)) else "eevee"',
  '    except Exception as e:',
  '        info["ok"] = False',
  '        info["error"] = "%s: %s" % (type(e).__name__, str(e)[:120])',
  '    info["after"] = {"engine": sc.render.engine, "rt": getattr(ee, "use_raytracing", None),',
  '                     "ray_method": str(getattr(ee, "ray_tracing_method", "")), "samples": getattr(ee, "taa_render_samples", None)}',
  '    info["fell_back_to_cpu"] = False',
  '    info.setdefault("ok", True)',
  '    print("DSH_GPU " + json.dumps(info, ensure_ascii=False))',
  '_dsh_engine_setup()',
  'del _dsh_engine_setup',
].join('\n')
/** 自定义视角出图（默认覆盖写这个文件） */
export const VIEW_PNG_WIN = PATHS.viewPngWin
export const VIEW_PNG_WSL = PATHS.viewPngWsl
/** 无头 Blender 可执行文件（WSL 侧路径；spawn 走 binfmt 直接起 Windows 进程）；找不到时由工具给出配置指引 */
export const BLENDER_EXE = CFG.blenderExe
export { PKG_ROOT } from './config.js'

/**
 * 持久内核引导：addon 的 execute_code 每次都在**全新命名空间**里跑（实测跨调用变量不保留），
 * 但 sys.modules 是同一个进程 → 用一个常驻模块 K 承载状态，实现 REPL 语义：
 *   K.x = 41        # 这次调用
 *   print(K.x + 1)  # 下次调用仍能读到
 * 同时预置 bpy / math / mathutils，省掉每次重复 import。
 */
export interface EnvSettings {
  /** 宿主侧 OS：WSL 里跑宿主、Blender 是 Windows 进程时是 `wsl`。 */
  os: 'windows' | 'wsl' | 'macos' | 'linux'
  /** WSL 发行版名（映射 UNC 时用）。 */
  distro: string
  /** 宿主 home（Windows 反斜杠形式在 Python 侧再归一）。 */
  home: string
}
/**
 * 路径事实：`blender/python/dsh_blender_runtime/_paths_live.py` 读的就是这份（`K.win_path` / `K.wsl_path` /
 * `K.blend_path` / `K.run` / `K.stage` 的 `os` 与 `distro`）。
 *
 * 3.1 起不再把 135 行 Python 拼进 `KERNEL_BOOTSTRAP`：`settings.env` 走握手通道，
 * add-on 应用后写进会话记录；无会话（无头 / worker / 作业）时由启动方把同一份字段
 * 写进脚本头。`macos` / 非 WSL 的 `linux` 是原生 POSIX —— 不做跨 OS 改写。
 */
export const ENV_SETTINGS: EnvSettings = {
  os: IS_WIN ? 'windows' : IS_MAC ? 'macos' : fs.existsSync('/mnt/c') ? 'wsl' : 'linux',
  distro: process.env.WSL_DISTRO_NAME || 'Ubuntu',
  home: process.env.HOME || process.env.USERPROFILE || '',
}
/** act 包装：异常也回传 partial stdout/stderr/traceback（v0.7.0） */
export const ACT_WRAPPER = (src: string): string =>
  [
    'import io as _dsh_io, contextlib as _dsh_ctx, traceback as _dsh_tb, json as _dsh_json',
    '_dsh_src = _dsh_json.loads(' + JSON.stringify(JSON.stringify(src)) + ')',
    '_dsh_o = _dsh_io.StringIO(); _dsh_e = _dsh_io.StringIO()',
    'def _dsh_epoch():',
    '    import bpy as _b',
    '    try:',
    '        h = 0',
    '        for _o in _b.data.objects:',
    '            for _c in _o.name:',
    '                h = (h * 131 + ord(_c)) & 4294967295',
    '            if _o.type == "MESH" and getattr(_o, "data", None) is not None:',
    '                h = (h * 131 + len(_o.data.vertices)) & 4294967295',
    '        return {"objects": len(_b.data.objects), "meshes": len(_b.data.meshes),',
    '                "materials": len(_b.data.materials), "nameHash": h}',
    '    except Exception as _e:',
    '        return {"error": str(_e)[:60]}',
    'def _dsh_epoch_json():',
    '    import json as _j',
    '    return _j.dumps(_dsh_epoch(), ensure_ascii=False)',
    'try:',
    '    with _dsh_ctx.redirect_stdout(_dsh_o), _dsh_ctx.redirect_stderr(_dsh_e):',
    '        exec(compile(_dsh_src, "<blender_py>", "exec"), globals())',
    'except BaseException as _dsh_exc:',
    '    print("DSH_ACT_ERR " + _dsh_json.dumps({"error": "%s: %s" % (type(_dsh_exc).__name__, _dsh_exc), "traceback": _dsh_tb.format_exc()[-6000:], "stdout": _dsh_o.getvalue()[-16000:], "stderr": _dsh_e.getvalue()[-8000:], "epoch": _dsh_epoch()}, ensure_ascii=False))',
    'else:',
    '    print("DSH_ACT_OK " + _dsh_json.dumps({"stdout": _dsh_o.getvalue()[-16000:], "stderr": _dsh_e.getvalue()[-8000:], "epoch": _dsh_epoch()}, ensure_ascii=False))',
  ].join('\n')
