/**
 * 纯帮助 op 的本地静态离线帮助。
 *
 * 这些 * _help 算子在 Gateway /plan 中本来是只读 op，但无 Gateway 或没有 ready GUI
 * 会话时仍会被会话门拦住。这里为既有可信目录中明确列出的 9 个纯帮助 op 提供本地
 * 快照：家族说明、算子签名、示例与可执行条件，全部来自
 * contracts/source/catalog.json 与 contracts/derived/ops.json；不访问 Blender 场景，
 * 不渲染、不读写文件，也不冒充 Gateway /plan 的实时结果。
 *
 * 仅当调用本身是纯帮助（无参数、无会话绑定）且原路径不可用时才由 execute.ts 回退到这里；
 * 实际场景算子（如 img_digest）与未知 op（如 ext_help）绝不进入该分支。
 */
export interface OfflineHelpOp {
  readonly name: string
  readonly signature: string
}

export interface OfflineHelpFamily {
  readonly op: string
  readonly family: string
  readonly prefix: string
  readonly requiresSession: boolean
  readonly writeScope: string
  readonly when: string
  readonly not: string
  readonly example: string
  readonly key: string
  readonly ops: readonly OfflineHelpOp[]
}

const FAMILY_LIST: readonly OfflineHelpFamily[] = [
  {
    op: 'audit_help',
    family: 'audit',
    prefix: 'audit_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '装配体检与出厂门：连通 / 干涉 / 包络 / 漂移 / 量测 / 重复件 / 浮块',
    not: '主观"像不像"（那走 qc_*）；**别目测代替体检** —— 用 audit_*（summary_only 瘦身）；**装配口径**：连通门是「单体船」口径（默认 0.3 mm）—— 222 个独立零件的正常装配必然被报浮空；多零件请调 micro_gap_mm（1–2 mm）或走 gate_plan(preset="assembly")',
    example:
      'blender_op(op="audit_scene", args={}) → "audit_mesh"(objects=[...]) → "audit_gate"(scope="COL_Geo", envelope=[[min],[max]])',
    key: '相接口径 micro_gap_mm 默认 0.3（3D 打印口径）；带设计间隙的装配件按工艺给 1–2；audit_interference/overlap 支持 file= 跨 .blend；回执太大时加 summary_only=true / top_k=N（实测 40 对象场景 9,176→1,148 字符，判定不变）',
    ops: [
      {
        name: 'audit_mesh',
        signature:
          '(objects=None, scope=None, envelope=None, eps_area=1e-9, self_intersect=True, max_issues=20, min_dist=1e-6, summary_only=False, island_split=False, min_island_verts=0)',
      },
      {
        name: 'audit_scene',
        signature:
          '(envelope=None, limit=40, eps_area=1e-9, summary_only=False, top_k=None, self_intersect=False)',
      },
      {
        name: 'audit_duplicates',
        signature: '(limit=30, top_k=None)',
      },
      {
        name: 'audit_connectivity',
        signature:
          '(objects=None, scope=None, include_hidden=False, visible_frac=VISIBLE_SPAN_FRACTION, micro_gap_mm=MICRO_GAP_MM, precision=5, limit=24, max_tris=None, file=None, per_object=False)',
      },
      {
        name: 'audit_gate',
        signature:
          '(objects=None, scope=None, include_hidden=False, envelope=None, visible_frac=VISIBLE_SPAN_FRACTION, micro_gap_mm=MICRO_GAP_MM, max_floater_span_fraction=None, max_tris=None, file=None)',
      },
      {
        name: 'audit_drift',
        signature: '(a, b, samples=20000, seed=24233, normalize=True, fast=True)',
      },
      {
        name: 'audit_measure',
        signature:
          '(objects=None, scope=None, include_hidden=False, neighbors=True, k=4, max_pairs=200, file=None)',
      },
      {
        name: 'audit_snap_floaters',
        signature:
          '(objects=None, scope=None, dry_run=True, visible_frac=VISIBLE_SPAN_FRACTION, micro_gap_mm=MICRO_GAP_MM, overlap_mm=0.05, apply_parented=False, max_tris=None)',
      },
      {
        name: 'audit_overlap',
        signature:
          '(a=None, b=None, file_a=None, file_b=None, objects_a=None, objects_b=None, limit=200, include_hidden=False, max_tris=None)',
      },
      {
        name: 'audit_interference',
        signature:
          '(a=None, b=None, file_a=None, file_b=None, objects_a=None, objects_b=None, samples=INTERFERENCE_SAMPLES, seed=0, limit=200, include_hidden=False, material_mm3=MATERIAL_VOLUME_MM3, max_tris=None, rays=1)',
      },
      {
        name: 'audit_purge_orphans',
        signature: '()',
      },
      {
        name: 'audit_selftest',
        signature: '()',
      },
      {
        name: 'audit_gate_selftest',
        signature: '()',
      },
      {
        name: 'audit_help',
        signature: '()',
      },
    ],
  },
  {
    op: 'blockout_help',
    family: 'blockout',
    prefix: 'blockout_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '给视频模型/下游做基础白模：声明式 parts（mm/锚点/模板）→ 低模 + 3 视图 + GLB；或批量 N 件',
    not: '不是高模/雕刻/材质入口；细节仍走 recipe/vehicle/human 现有通路',
    example:
      'op="blockout_base", args={name:"robot", parts:[{id:"torso",prim:"box",size_mm:[300,180,420],at_mm:[0,0,900]}], render:{views:"auto3",res:[512,512]}, export:{glb:"D:/out/robot.glb"}}',
    key: '默认 Workbench、无审计、单白材质；热会话单件目标 ≤2.5 s；GLB 走 export_scene.gltf（exporter 未启用时自动 addon_enable）',
    ops: [
      {
        name: 'blockout_base',
        signature:
          '(name=None, template="none", units="mm", anchor="bottom", parts=None, landmarks=None, collection=None, render=None, export=None, audit=False, reset=False, bevel_mm=DEFAULT_BEVEL_MM, template_scale=1.0, outdir=None)',
      },
      {
        name: 'blockout_batch',
        signature:
          '(models=None, outdir=None, export=None, collection=None, cleanup=True, render=None)',
      },
      {
        name: 'blockout_export',
        signature:
          '(objects=None, name=None, collection=None, glb=None, obj=None, export=None, render=None, outdir=None)',
      },
      {
        name: 'blockout_turntable',
        signature:
          '(objects=None, collection=None, name=None, out_dir=None, frames=96, fps=24, res=None, elev_deg=15, distance=1.6, background="white", fmt="mp4", orbit_deg=360)',
      },
      {
        name: 'blockout_refsheet',
        signature:
          '(objects=None, collection=None, out_dir=None, name=None, views=None, res=None, ortho=True, background="white", turntable=None)',
      },
      {
        name: 'blockout_selftest',
        signature: '()',
      },
      {
        name: 'blockout_help',
        signature: '()',
      },
    ],
  },
  {
    op: 'material_help',
    family: 'material',
    prefix: 'material_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '要材质：程序化材质（金属拉丝 / 漆面 / 锈 / 玻璃 / 布料 / 木纹 / 混凝土 / 自发光 / 全息），或把程序化材质**烘成贴图**交付',
    not: '只是换个纯色（改 BSDF 默认值就行）；也不是贴图库（那走 PolyHaven 集成）；**别手搭节点树** —— material_build(preset=…)',
    example:
      'op="material_build", args={name:"M-hull", preset:"metal_brushed", params:{base_color:[0.35,0.38,0.42], scale:24}} → "material_apply"(objects=["P01"]) → "material_bake"(bake_type="AO", resolution:1024)',
    key: 'preset 写错回允许列表；bake 前必须先有 UV（会指路 uv_smart_project）；bake 走 Cycles、结束自动还原引擎；OBJ/MTL 交付要带材质就得先 bake',
    ops: [
      {
        name: 'material_scan',
        signature: '(materials=None, objects=None, scope="ACTIVE")',
      },
      {
        name: 'material_build',
        signature:
          '(name, preset="metal_paint", params=None, use_backface_culling=False, blend_method=None)',
      },
      {
        name: 'material_apply',
        signature: '(material, objects=None, scope="ACTIVE", slot=0, replace=True)',
      },
      {
        name: 'material_bake',
        signature:
          '(objects=None, scope="ACTIVE", bake_type="DIFFUSE", resolution=1024, samples=16, margin=8, outdir=None, prefix=None, save=True, use_clear=True, set_active=True)',
      },
      {
        name: 'material_selftest',
        signature: '()',
      },
      {
        name: 'material_help',
        signature: '()',
      },
    ],
  },
  {
    op: 'deliver_help',
    family: 'deliver',
    prefix: 'deliver_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '交付导出：单位盒归一化 + 多组 OBJ/MTL + manifest(md5)',
    not: '中间产物（直接 blender_run 里 export 就行）；**别手写导出** —— deliver_export→verify（manifest md5）',
    example: 'blender_op(op="deliver_export", args={objects:["COL_Geo"]}) → "deliver_verify"',
    key: '要 GLB/FBX 用 blender_inspect export_scene（addon v1.7 起）',
    ops: [
      {
        name: 'deliver_export',
        signature:
          '(dir=None, objects=None, scope=None, name="model", fmt="obj", normalize=True, target_half_extent=1.0, per_part_materials=True, manifest=True, units_note=True, include_hidden=False, require_gate=False, gate_spec=None, gate_preset=None, gate_overrides=None, force_gate=False, gate_reason="")',
      },
      {
        name: 'deliver_verify',
        signature: '(path_or_dir=None, manifest="auto")',
      },
      {
        name: 'deliver_help',
        signature: '()',
      },
    ],
  },
  {
    op: 'asm_help',
    family: 'assembly',
    prefix: 'asm_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '多会话/多零件要合并：先生成 manifest（md5/接口帧/允许交叠），再全对全扫描、合并、过装配门',
    not: '不是单件网格体检（audit_*）；**别手工 append 零件** —— asm_merge 按 id 序 + 接口帧落位',
    example:
      'op="asm_manifest", args={action:"validate", path:"D:/proj/assembly.json"} → op="asm_scan", args={manifest:"D:/proj/assembly.json"} → op="asm_merge", args={manifest:"D:/proj/assembly.json", dry_run:true} → op="asm_merge"(dry_run:false) → op="asm_gate"',
    key: 'verdict 三态；hidden_ok=声明内隐藏交叠（不过报）、clash=真穿模、contained=完全包含、unresolved=证据不足；asm_gate 用 manifest 连接图判浮空，export_allowed 只在 pass',
    ops: [
      {
        name: 'asm_scan',
        signature:
          '(scope=None, objects=None, file=None, manifest=None, spec=None, limit=0, max_pairs=20000, depth_eps_mm=0.2, contact_eps_mm=0.3, report_gap_mm=5.0, summary_only=False, use_contract=True, floor_mm3=1.0, include_hidden=False, budget_ms=0)',
      },
      {
        name: 'asm_manifest',
        signature:
          '(action="show", path=None, assembly=None, units="mm", coord=None, part=None, interfaces=None, interface=None, allow=None, allow_pair=None, manifest=None, force=False, compute_md5=True, check_files=True, check_md5=True, note=None)',
      },
      {
        name: 'asm_merge',
        signature:
          '(manifest=None, out_blend=None, dry_run=True, transform_policy="manifest", snap_tol_mm=2.0, recalc_normals=True, snapshot=True, gate=True, gate_spec=None, strict=True, verify_files=True, verify_md5=True, name_prefix=None, include_hidden=False)',
      },
      {
        name: 'asm_repair',
        signature:
          '(manifest=None, scope=None, objects=None, spec=None, dry_run=True, max_move_mm=50.0, allow_boolean=False, snapshot=True, max_rounds=3, clearance_mm=0.5, policy=None)',
      },
      {
        name: 'asm_export',
        signature:
          '(manifest=None, scope=None, objects=None, out_dir=None, name="assembly", formats=["glb", "fbx", "obj"], merge=False, dry_run=False, include_receipt=True, ledger=True, verify=True)',
      },
      {
        name: 'asm_gate',
        signature:
          '(scope=None, objects=None, manifest=None, spec=None, require=None, summary_only=True, shots=False, strict=True, depth_eps_mm=0.2, contact_eps_mm=0.3, report_gap_mm=5.0, max_pairs=20000, tolerance_mm=0.5, include_hidden=False, use_contract=True, budget_ms=0)',
      },
      {
        name: 'asm_selftest',
        signature: '()',
      },
      {
        name: 'asm_help',
        signature: '()',
      },
    ],
  },
  {
    op: 'qc_render_help',
    family: 'qc_render',
    prefix: 'qc_render_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '要对照图 / 多视角 / 逐部件配色图（自动取景 + 临时三点光 + 逐张 md5）',
    not: '只是"改一步看一眼"→ 用 blender_see（约 100 ms，别开渲染）',
    example:
      'blender_op(op="qc_render_views", args={views:[{name:"front", from:[7,-7,5], look_at:[0,0,0], lens:50}], res:[1280,720], samples:64, outdir:"D:/DSH/blender/out/qc"})',
    key: '长渲染加 asJob=true 转作业层；ref_path 给了就逐张算 IoU；主体 <5% 画面会给 subject_too_small',
    ops: [
      {
        name: 'qc_render_views',
        signature: '(args=None)',
      },
      {
        name: 'qc_render_catalog',
        signature: '()',
      },
      {
        name: 'qc_render_help',
        signature: '()',
      },
    ],
  },
  {
    op: 'gate_help',
    family: 'gate',
    prefix: 'gate_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '把**一个项目的验收判据固化下来、一次跑完**（替掉"每个项目重写一遍门脚本"）',
    not: '不是单点体检（只查一项用 audit_mesh / print_report）；也不做渲染对照（那是 qc_*）；**别自写判据** —— gate_plan→gate_run 读 verdict 三态',
    example:
      'op="gate_plan", args={spec_path:"D:/proj/gate.json"} → op="gate_run", args={spec_path:"D:/proj/gate.json", out_json:"D:/proj/gate_out.json"}；或 op="gate_run", args={preset:"assembly"}',
    key: 'verdict **三态**（pass/fail/degraded），**ok 只在 pass 时为 true**（degraded 不等于通过）；preflight=开工体检卡；checkpoint=拓扑改动前文件级回退点；deliver=先过门再导出（不过不写盘）；spec 支持 .json / .py / 内联 dict / preset',
    ops: [
      {
        name: 'gate_plan',
        signature: '(spec=None, spec_path=None, preset=None)',
      },
      {
        name: 'gate_run',
        signature:
          '(spec=None, spec_path=None, preset=None, detail=False, out_json=None, stop_on_fail=False, overrides=None)',
      },
      {
        name: 'gate_preflight',
        signature: '()',
      },
      {
        name: 'gate_checkpoint',
        signature: '(label=None, note="")',
      },
      {
        name: 'gate_deliver',
        signature:
          '(dir=None, objects=None, scope=None, name="model", fmt="obj", spec=None, spec_path=None, preset=None, overrides=None, allow_degraded=False, force=False, reason="", verify=True, **kw)',
      },
      {
        name: 'gate_selftest',
        signature: '()',
      },
      {
        name: 'gate_help',
        signature: '()',
      },
    ],
  },
  {
    op: 'uv_help',
    family: 'uv',
    prefix: 'uv_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '要贴图、要交付带 UV 的 OBJ/MTL，或减面之后 UV 乱了',
    not: '纯几何验证阶段不必展开 UV；**别手动摆 UV** —— uv_smart_project/unwrap/pack',
    example:
      'blender_op(op="uv_smart_project", args={objects:["Body"], angle_limit:66}) → "uv_stats" → "uv_pack"',
    key: '判据：有 UV 层 且 零面积 UV 面=0；method 传错会回"允许列表"',
    ops: [
      {
        name: 'uv_stats',
        signature: '(objects=None, scope="ACTIVE")',
      },
      {
        name: 'uv_smart_project',
        signature:
          '(objects=None, scope="ACTIVE", angle_limit=66.0, island_margin=0.02, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)',
      },
      {
        name: 'uv_unwrap',
        signature:
          '(objects=None, scope="ACTIVE", method=None, margin=0.001, fill_holes=True, correct_aspect=True, use_subsurf_data=False)',
      },
      {
        name: 'uv_project',
        signature:
          '(objects=None, scope="ACTIVE", type="CUBE", correct_aspect=True, scale_to_bounds=False, cube_size=1.0)',
      },
      {
        name: 'uv_pack',
        signature:
          '(objects=None, scope="ACTIVE", margin=0.001, rotate=True, margin_method=None, shape_method=None, scale=True)',
      },
      {
        name: 'uv_selftest',
        signature: '()',
      },
      {
        name: 'uv_help',
        signature: '()',
      },
    ],
  },
  {
    op: 'img_help',
    family: 'img',
    prefix: 'img_',
    requiresSession: true,
    writeScope: 'exclusive',
    when: '参考图看不清细节 / 要量它：轮廓尺寸、长宽比、主要直线角度、指定点取色；或把量到的东西画回图上、把两张图做差分',
    not: '不是"看图"本身（看图仍要 read_image/blender_see）；它是量具，负责把像素变成数字；**别用眼睛估尺寸** —— 用 img_* 量',
    example:
      'op="img_scan", args={path:"D:/ref/front.png"} → op="img_crop", args={path:…, x:20, y:30, w:200, h:160, scale:2} → op="img_diff", args={a:"render.png", b:"ref.png"}',
    key: '协议：**看图必须产出数字**（写进 spec.py），否则算白看；每次 ≤2 张图且带明确问题；先 crop 到 ROI 再放大；判"像不像"用 img_diff 的 IoU 不靠肉眼；像素↔毫米要标定。img_digest 一次给可确认数字表+原生裁剪图册+可读性；img_probe/img_measure 按需量测；img_calib 多视逐视标定',
    ops: [
      {
        name: 'img_scan',
        signature:
          '(path, rois=None, invert=False, threshold=None, top_lines=5, sample_points=None)',
      },
      {
        name: 'img_rectify',
        signature:
          '(path=None, quad=None, out=None, out_w=None, out_h=None, aspect=None, known_w_mm=None, invert=False, threshold=None)',
      },
      {
        name: 'img_crop',
        signature: '(path, x, y, w, h, scale=2.0, out=None, label=None)',
      },
      {
        name: 'img_annotate',
        signature: '(path, lines=None, boxes=None, crosses=None, grid=None, out=None, thickness=2)',
      },
      {
        name: 'img_diff',
        signature: '(a, b, out=None, align=True, invert_a=False, invert_b=False)',
      },
      {
        name: 'img_digest',
        signature:
          '(path, views=None, known_len=None, scale_bar=True, rois=None, invert=False, threshold=None, max_px=16000000, out_dir=None, crop_max_px=900, attach=1)',
      },
      {
        name: 'img_probe',
        signature:
          '(image_id=None, path=None, op="scan_y", roi=None, y_px=None, x_px=None, p1_px=None, p2_px=None)',
      },
      {
        name: 'img_measure',
        signature:
          '(image_id=None, path=None, px_per_mm=None, targets=None, pairs=None, out_dir=None)',
      },
      {
        name: 'img_calib',
        signature: '(views=None, shared=None, auto_ortho=False, assert_same_scale=False)',
      },
      {
        name: 'img_selftest',
        signature: '()',
      },
      {
        name: 'img_help',
        signature: '()',
      },
    ],
  },
]

const FAMILIES: Readonly<Record<string, OfflineHelpFamily>> = Object.fromEntries(
  FAMILY_LIST.map((entry) => [entry.op, entry]),
)

const OFFLINE_LIMITS: Readonly<Record<string, readonly string[]>> = {
  audit_help: [
    '实时场景/网格体检、连通分量、干涉与量测结果离线不可得；需要 ready GUI 会话执行对应 audit_* 算子。',
  ],
  blockout_help: [
    '模板/图元实际清单、渲染、转台与参考图产物离线不可得；blockout_base/batch 等会写场景或文件。',
  ],
  material_help: [
    'PRESETS 实际可选列表、材质节点扫描与 bake 贴图结果离线不可得；bake 需要 UV 并走 Cycles。',
  ],
  deliver_help: [
    '导出文件、manifest md5 与 deliver_verify 的逐项结果离线不可得；deliver_export 会写盘。',
  ],
  asm_help: ['manifest 校验、全对全扫描、合并与出厂门结果离线不可得；asm_merge 可能写 .blend。'],
  qc_render_help: [
    '当前渲染设备实测（device_info）、视角目录/菜单与出图结果离线不可得；qc_render_views 会渲染。',
  ],
  gate_help: [
    'preset 实际内容、规格执行回执与 verdict 离线不可得；gate_run 等需要真实会话与场景。',
  ],
  uv_help: ['当前对象 UV 层统计与投影/打包结果离线不可得；UV 算子会临时进 EDIT 模式并修改选择。'],
  img_help: [
    '参考图量测、img_digest 摘要与裁剪图等结果离线不可得；img_digest 等实际算子仍走原会话路径。',
  ],
}

const SCENE_EXAMPLES: Readonly<Record<string, string>> = {
  audit_help: 'audit_mesh',
  blockout_help: 'blockout_base',
  material_help: 'material_build',
  deliver_help: 'deliver_export',
  asm_help: 'asm_scan',
  qc_render_help: 'qc_render_views',
  gate_help: 'gate_run',
  uv_help: 'uv_smart_project',
  img_help: 'img_digest',
}

export const OFFLINE_HELP_OPS: readonly string[] = Object.freeze(Object.keys(FAMILIES))
const OFFLINE_HELP_SET: ReadonlySet<string> = new Set(OFFLINE_HELP_OPS)
const PURE_HELP_KEYS: ReadonlySet<string> = new Set(['action', 'op', 'args'])

/** 仅精确命中既有纯帮助 op 名单；未知名称（例如 ext_help）永远返回 false。 */
export function isOfflineHelpOp(op: unknown): boolean {
  return typeof op === 'string' && OFFLINE_HELP_SET.has(op)
}

export function offlineHelpFamily(op: unknown): OfflineHelpFamily | null {
  if (!isOfflineHelpOp(op)) return null
  return FAMILIES[String(op)] ?? null
}

/**
 * 只有纯帮助调用才允许离线回退：不携带非空 args，也不携带 session_id / write_scope /
 * attach_images 等任何会改变语义的既有顶层参数。
 */
export function isPureOfflineHelpCall(
  op: unknown,
  argsIn: Record<string, unknown>,
  payload: Record<string, unknown>,
): boolean {
  if (!isOfflineHelpOp(op)) return false
  if (Object.keys(payload).length > 0) return false
  for (const key of Object.keys(argsIn)) {
    if (!PURE_HELP_KEYS.has(key)) return false
  }
  return true
}

export function offlineHelpText(op: unknown): string | null {
  const entry = offlineHelpFamily(op)
  if (!entry) return null
  const sceneExample =
    SCENE_EXAMPLES[entry.op] ?? entry.ops.find((item) => item.name !== entry.op)?.name ?? entry.op
  const limits = OFFLINE_LIMITS[entry.op] ?? []
  const lines = [
    'blender_op 静态离线帮助 · ' + entry.op,
    '说明: 当前没有可用的 Gateway 或 ready GUI 会话；以下为既有可信目录的本地静态快照，不是 Gateway /plan 实时结果。',
    '来源: contracts/source/catalog.json（家族目录）+ contracts/derived/ops.json（算子签名）；不访问场景、不渲染、不读写文件。',
    '',
    '家族: ' +
      entry.family +
      '（' +
      entry.prefix +
      '） · requires_session=' +
      String(entry.requiresSession) +
      ' · write_scope=' +
      entry.writeScope,
    '适用: ' + entry.when,
    '不适用: ' + entry.not,
    '示例: ' + entry.example,
    '要点: ' + entry.key,
    '',
    '目录与参数（' + String(entry.ops.length) + ' op）:',
    ...entry.ops.map((item) =>
      item.name === entry.op
        ? '  - ' +
          item.name +
          item.signature +
          '  # 纯帮助：离线只读可读；有 ready GUI 会话时走原路径返回实时帮助'
        : '  - ' +
          item.name +
          item.signature +
          '  # 需 Gateway + ready GUI 会话；本次离线帮助不放行',
    ),
    '',
    '可执行条件:',
    '  - 本帮助 op: 仅 action=plan / op=' +
      entry.op +
      ' 且不带非空 args、session_id 等参数时，在 Gateway 不可达或无 ready GUI 会话下返回本静态帮助。',
    '  - 同族实际场景算子（例如 ' +
      sceneExample +
      '）: 仍需 Gateway 可达 + ready GUI 会话（requires_session=true），写类按 write_scope=exclusive 申请授权，人类暂停时拒绝；不能从本帮助分支执行。',
    '  - 有 ready GUI 会话时: 同一帮助 op 保持原 Gateway /plan 路径，以实时回执为准。',
    '',
    '离线限制:',
    ...limits.map((line) => '  - ' + line),
  ]
  return lines.join('\n')
}

export function offlineHelpResult(op: unknown): { text: string } | null {
  const text = offlineHelpText(op)
  return text === null ? null : { text }
}
