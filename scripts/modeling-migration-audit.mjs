#!/usr/bin/env node
/**
 * scripts/modeling-migration-audit.mjs — 1.33 迁移候选审计（独立、只读、可复算）。
 *
 * 输入（均为仓库真实来源）：
 *   - tests/fixtures/modeling/legacy-operator-inventory.json   1.7 的 218 条历史旧清单
 *   - tests/fixtures/modeling/operator-retirement.json         8.1 台账（保留原逐项对照与授权记录）
 *   - contracts/source/modeling.json                           62 个已声明建模动作
 *   - shared/protocol/tool-surface.generated.ts               生成的 62 项枚举/描述
 *   - blender/python/dsh_blender_runtime/generated/registry.py 生成的 48 项 P 动作声明
 *   - runtime/catalog/data.generated.ts                       生成的建模目录（48 P + 6 C）
 *   - contracts/derived/ops.json / contracts/source/dispatch.json 旧名是否仍存在的证据
 *   - blender/python/dsh_blender_runtime/modeling/actions/dispatch.py 真实公开接线集合
 *   - src/modeling/tasks/actions.ts                           H host-local 任务动作真实 handler
 *
 * 用法：
 *   node scripts/modeling-migration-audit.mjs --check   校验夹具与审计文档无漂移，退出 0/1
 *   node scripts/modeling-migration-audit.mjs --write   重新计算并写入夹具 migration_audit 与审计文档
 *   node scripts/modeling-migration-audit.mjs --print   只打印摘要 JSON
 *
 * 本脚本不授予审批、不删除/改名旧名、不激活任何替代项、不联网。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const SCRIPT_VERSION = '1.1.0'

const FILES = {
  inventory: 'tests/fixtures/modeling/legacy-operator-inventory.json',
  ledger: 'tests/fixtures/modeling/operator-retirement.json',
  declarations: 'contracts/source/modeling.json',
  toolSurface: 'shared/protocol/tool-surface.generated.ts',
  registryPy: 'blender/python/dsh_blender_runtime/generated/registry.py',
  catalogData: 'runtime/catalog/data.generated.ts',
  ops: 'contracts/derived/ops.json',
  dispatchSource: 'contracts/source/dispatch.json',
  dispatchPy: 'blender/python/dsh_blender_runtime/modeling/actions/dispatch.py',
  taskActions: 'src/modeling/tasks/actions.ts',
  pureTransport: 'src/modeling/operators/pure-transport.ts',
  hostCompute: 'src/host/modeling-compute.ts',
  recipesInit: 'blender/python/dsh_blender_runtime/modeling/recipes/__init__.py',
  recipeIntegrationTest: 'tests/integration/blender/modeling/first_party_recipes.py',
  recipeUnitTest: 'tests/unit/python/test_modeling_no_private_bypass.py',
  recipePlugin: 'src/plugin.ts',
  recipeDiscovery: 'src/modeling/operators/discovery.ts',
  recipeTransport: 'src/modeling/operators/recipe-transport.ts',
  recipeReceipt: 'src/modeling/operators/recipe-receipt.ts',
  recipeToolExecute: 'src/tools/op/execute.ts',
  recipeDispatcherModeling: 'runtime/core/dispatcher/modeling.ts',
  recipeDispatcherRecipe: 'runtime/core/dispatcher/recipe.ts',
  recipeEntry: 'blender/python/dsh_blender_runtime/modeling/recipes/entry.py',
  recipeCommon: 'blender/python/dsh_blender_runtime/modeling/recipes/common.py',
  recipeKernelTransportTest: 'tests/integration/js/modeling/kernel-transport.test.ts',
  recipeTransportTest: 'tests/integration/js/modeling/recipe-transport.test.ts',
  recipeEntryTest: 'tests/integration/blender/modeling/recipe_entry.py',
  catalogUsabilityTest: 'tests/contract/modeling/catalog-usability.test.ts',
  catalogHelpSmoke: 'tests/integration/blender/modeling/catalog_help_smoke.py',
  auditDoc: 'docs/modeling/operator-retirement-audit.md',
  ledgerDoc: 'docs/modeling/operator-retirement-ledger.md',
}
const GOLDEN_TEST = 'tests/integration/blender/modeling/legacy_geometry_semantics.py'
const GOLDEN_FIXTURE = 'tests/fixtures/modeling/legacy-geometry-golden.json'
const AUDIT_TEST_FILES = new Set([
  'tests/unit/python/test_modeling_migration_ledger.py',
  'tests/contract/modeling/retired-wave1.test.ts',
  'tests/integration/blender/modeling/retired_names_runtime.py',
  'tests/contract/modeling/migration-surface.test.ts',
])
const EVIDENCE_TEST_ROOTS = [
  'tests/unit/python',
  'tests/unit/js/modeling',
  'tests/integration/blender/modeling',
  'tests/integration/js/modeling',
  'tests/contract/modeling',
]
const REQUIRED_CHECKS = [
  'semantic_comparison',
  'result_equivalence',
  'error_contract',
  'side_effects',
  'output_structure',
  'caller_migration',
  'user_approval',
  'two_person_review',
]
const RELATIONSHIPS = [
  'public_replacement_candidate',
  'kernel_replacement_candidate',
  'partial_or_composed',
  'none',
]
const BLOCKERS = new Set([
  'no_direct_new_action',
  'partial_coverage_only',
  'public_kernel_path_gated_by_rollout_evidence',
  'pure_compute_path_gated_by_rollout_worker',
  'host_task_path_gated_by_rollout',
  'public_dispatch_unwired',
  'isolated_kernel_only',
  'pure_compute_adapter_unwired',
  'public_channel_unwired',
  'complementary_retention',
  'whole_stack_vs_single_effect',
  'recipe_production_caller_binding_missing_8_8',
  'help_actual_smoke_missing_8_9',
  'legacy_short_address_bug',
  'legacy_review_contains_failures',
  'gui_viewport_dependency',
  'selftest_helper',
])
const LOCKED_RECIPE_NAMES = [
  'blockout_base',
  'blockout_batch',
  'shape_revolve',
  'plan_build',
  'pipe_run',
]
const RECIPE_BINDING_ENTRY_APIS = {
  blockout_base: 'geometry.blockout.base',
  blockout_batch: 'geometry.blockout.batch',
  shape_revolve: 'geometry.shapegen.revolve',
  plan_build: 'workflow.plan.build',
  pipe_run: 'workflow.pipeline.run',
}
const RECIPE_BINDING_LEGACY_IDS = {
  blockout_base: 'plan.blockout_base',
  blockout_batch: 'plan.blockout_batch',
  shape_revolve: 'plan.shape_revolve',
  plan_build: 'plan.plan_build',
  pipe_run: 'plan.pipe_run',
}
const RECIPE_BINDING_TEST_FILES = [
  'tests/integration/js/modeling/kernel-transport.test.ts',
  'tests/integration/js/modeling/recipe-transport.test.ts',
  'tests/integration/blender/modeling/recipe_entry.py',
]
const GENERATOR_APIS = {
  surface_loft: 'geometry.surface.loft',
  vehicle_base: 'assembly.vehicle.base',
  vehicle_loft: 'assembly.vehicle.loft',
  vehicle_panels: 'assembly.vehicle.panels',
  vehicle_regions: 'assembly.vehicle.regions',
  shape_loft: 'geometry.shapegen.loft',
  shape_panels: 'geometry.shapegen.panels',
  shape_regions: 'geometry.shapegen.regions',
  human_base: 'assembly.human.base',
  human_head: 'assembly.human.head',
  asm_repair: 'assembly.assembly.repair',
  fix_clash: 'assembly.assembly.fix_clash',
}
const GENERATOR_NAMES = Object.keys(GENERATOR_APIS)
const PY_RUNTIME = 'blender/python/dsh_blender_runtime/'
const GENERATOR_FILES = [
  'assembly/vehicle/api.py',
  'assembly/vehicle/base.py',
  'assembly/vehicle/loft.py',
  'assembly/vehicle/panels.py',
  'assembly/human.py',
  'geometry/shapegen.py',
  'assembly/assembly/dispatch.py',
  'assembly/assembly/repair.py',
  'geometry/surface/api.py',
  'modeling/recipes/generators.py',
  'modeling/recipes/cuts.py',
  'modeling/recipes/repair.py',
  'modeling/recipes/surface.py',
].map((file) => PY_RUNTIME + file)
const RECIPE_BINDING_LINK_SPECS = [
  {
    link: 'plugin_apply',
    file: 'src/plugin.ts',
    markers: [
      "import { createRecipeTransport } from './modeling/operators/recipe-transport.js'",
      "import { composeOperatorSurface } from './modeling/operators/discovery.js'",
      'composeOperatorSurface(',
      'createRecipeTransport(binding, workflow)',
    ],
    extra: (text) =>
      /composeOperatorSurface\([\s\S]{0,400}?createRecipeTransport\(binding,\s*workflow\)/.test(
        text,
      )
        ? true
        : 'composeOperatorSurface does not receive createRecipeTransport(binding, workflow)',
  },
  {
    link: 'compose_operator_surface',
    file: 'src/modeling/operators/discovery.ts',
    markers: [
      'export function composeOperatorSurface(',
      "recipe?: ModelingOpBinding['recipe']",
      '...(recipe ? { recipe } : {})',
    ],
  },
  {
    link: 'recipe_transport',
    file: 'src/modeling/operators/recipe-transport.ts',
    markers: [
      'export const RECIPE_NAMES = [',
      'export function createRecipeTransport(',
      "path: '/act'",
      'py: true',
      "write_scope: 'exclusive'",
      'withSupervisedModelingCall(',
      'modeling: { version: 1, recipe, input }',
      'workflow.recipeActions(',
      "import { GENERATOR_PERSISTENCE, recipeReceiptValid } from './recipe-receipt.js'",
      'const protectedNames = [...RECIPE_NAMES, ...Object.keys(GENERATOR_PERSISTENCE)]',
      'protectedNames.includes(value)',
      'recipes: [...protectedNames]',
      'availableRecipes: () => [...protectedNames]',
      'const resolved = resolveCaller(exec)',
      'isLive: () => callLive(exec, resolved.caller, resolved.link)',
      'sessionId: session.id',
      'instanceId: session.instanceId',
      'if (recipeReceiptValid(recipe, input, receipt)) return toolValue(recipe, receipt)',
    ],
    extra: (text) =>
      JSON.stringify(parseQuotedList(text, /export const RECIPE_NAMES = \[([\s\S]*?)\]/)) ===
      JSON.stringify(LOCKED_RECIPE_NAMES)
        ? true
        : 'RECIPE_NAMES does not match the five locked plan names',
  },
  {
    link: 'recipe_receipt',
    file: FILES.recipeReceipt,
    markers: [
      'export const GENERATOR_PERSISTENCE = {',
      '...GENERATOR_PERSISTENCE,',
      'const allowed = WRITE_PERSISTENCE[recipe]',
      '!allowed.includes(receipt.persistence)',
      'if (receipt.op !== recipe || receipt.complete !== true) return false',
      'return validCommittedWrite(recipe, receipt, domain)',
      'if (receipt.ok === true) return validSuccess(recipe, input, receipt)',
    ],
  },
  {
    link: 'tool_execute_route',
    file: 'src/tools/op/execute.ts',
    markers: [
      'function routeRecipeOp(',
      'const recipe = dispatch.modeling.recipe',
      'recipe.recipes.includes(recipeOp)',
      'recipe.invoke(',
      '{ op: recipeOp, input, session_id: args.session_id.trim() }',
      'dispatch.exec,',
    ],
  },
  {
    link: 'gateway_modeling_recipe',
    file: 'runtime/core/dispatcher/modeling.ts',
    markers: [
      'function recipeModelingRequest(',
      'hasRecipeField(payload)',
      'validateRecipeRequest(payload)',
      'request.recipe === true',
      'isLockedRecipe(request.op)',
      'recipeInstruction(',
      'op: recipe.request.recipe',
      'input: recipe.request.input',
      'caller: bound.caller',
      'session: bound.session',
      'scope: bound.scope',
    ],
  },
  {
    link: 'gateway_recipe_envelope',
    file: 'runtime/core/dispatcher/recipe.ts',
    markers: [
      'export const LOCKED_RECIPES = [',
      'export function validateRecipeRequest(',
      'export function recipeInstruction(',
      'from dsh_blender_runtime.modeling.recipes import entry as _dsh_recipe_entry',
      '_dsh_recipe_entry.execute(',
      "'recipe write requires py:true and write_scope:exclusive'",
      'const protectedRecipes = [',
      '...LOCKED_RECIPES,',
      '(protectedRecipes as readonly string[]).includes(value)',
      'if (!isLockedRecipe(recipe))',
      "if (payload.py !== true || payload.write_scope !== 'exclusive')",
      '_dsh_recipe_entry.execute(_dsh_recipe_payload["recipe"], _dsh_recipe_payload["input"], _dsh_recipe_context)',
    ],
    extra: (text) =>
      JSON.stringify(parseQuotedList(text, /export const LOCKED_RECIPES = \[([\s\S]*?)\]/)) ===
      JSON.stringify(LOCKED_RECIPE_NAMES)
        ? true
        : 'LOCKED_RECIPES does not match the five locked plan names',
  },
  {
    link: 'python_recipe_entry',
    file: 'blender/python/dsh_blender_runtime/modeling/recipes/entry.py',
    markers: [
      'LOCKED_RECIPES = (',
      '_RECIPES = {',
      'from .common import bound_recipe_call',
      'with bound_recipe_call(normalized):',
      'normalized = common.normalize_context(context)',
      '_call_actual_api(address, api_op, data)',
      'if op not in _RECIPES:',
      '_GENERATORS = {',
      'if op not in _GENERATORS:',
      'address, api_op = _GENERATORS[op] if op in _GENERATORS else _RECIPES[op]',
      'data = _validate_input(op, payload)',
      '_reject_trust_keys(checked, "input")',
      'table = _kit.api_optional(address)',
      'return dispatch(api_op, json.dumps(payload, ensure_ascii=False))',
      'raw = _call_actual_api(address, api_op, data)',
      'return _normalize(op, raw, data)',
      '_REPAIRS = ("asm_repair", "fix_clash")',
      'for _name in _GENERATORS:',
      '_canonical = "asm_repair" if _name in _REPAIRS else _name.replace("shape_", "vehicle_")',
      '_INNER_OPS[_name] = _FAILURE_OPS[_name] = _canonical',
      'if persistence not in _WRITE_PERSISTENCE[recipe]:',
    ],
    extra: (text) => {
      const locked = parseQuotedList(text, /LOCKED_RECIPES = \(([\s\S]*?)\)/)
      if (JSON.stringify(locked) !== JSON.stringify(LOCKED_RECIPE_NAMES))
        return 'entry LOCKED_RECIPES does not match the five locked plan names'
      const map = parsePythonRecipeMap(text)
      if (!map) return 'entry _RECIPES map is missing'
      const names = Object.keys(map)
      if (JSON.stringify(names) !== JSON.stringify(LOCKED_RECIPE_NAMES))
        return 'entry _RECIPES keys do not match the five locked plan names'
      for (const name of LOCKED_RECIPE_NAMES) {
        if (map[name] !== RECIPE_BINDING_ENTRY_APIS[name])
          return 'entry _RECIPES.' + name + ' does not map to ' + RECIPE_BINDING_ENTRY_APIS[name]
      }
      return true
    },
  },
  {
    link: 'python_bound_context',
    file: 'blender/python/dsh_blender_runtime/modeling/recipes/common.py',
    markers: [
      'def bound_recipe_call(context):',
      'def normalize_context(context):',
      'contextvars.ContextVar',
      'nested recipe calls are forbidden',
      'return immediate_common.validate_trusted_context(context)',
      'self._token = _CURRENT.set(self)',
      '_CURRENT.reset(self._token)',
    ],
  },
]

/* ------------------------------------------------------------ io */

const abs = (relative) => path.join(ROOT, ...relative.split('/'))
const readText = (relative) => fs.readFileSync(abs(relative), 'utf8')
const readJson = (relative) => JSON.parse(readText(relative))
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
const BT = String.fromCharCode(96)
const code = (value) => BT + value + BT
const codeList = (list) => list.map((value) => code(value)).join('、')

/* ------------------------------------------------- per-item mapping */

const M = (newActions, relationship, basis, difference, extra, gap) => ({
  newActions,
  relationship,
  basis,
  difference: difference === undefined ? null : difference,
  extra: extra === undefined ? [] : extra,
  gap,
})

const MAPPING = {
  'plan.sculpt_scan': M(
    ['modeling_observe'],
    'partial_or_composed',
    '旧 sculpt_scan 读取基础网格、修改器列表、遮罩和体素预算用于雕刻规划；新 modeling_observe 只提供基础/求值几何观察与覆盖，不返回遮罩或体素预算。',
    null,
    [],
    '仅有 modeling_observe 的通用几何观察，未覆盖雕刻扫描专用字段（遮罩/体素预算/修改器清单组合）。',
  ),
  'plan.sculpt_setup': M(
    ['modeling_sculpt_remesh', 'modeling_sculpt_multires', 'modeling_effect_add'],
    'kernel_replacement_candidate',
    '旧 sculpt_setup 以 KEEP/VOXEL/MULTIRES/SUBDIV/DYNTOPO 多模式配置雕刻与细分，并可改全局对称；新动作拆为 modeling_sculpt_remesh、modeling_sculpt_multires 与 modeling_effect_add(subdivision) 三条独立受控路径。',
    '互补保留：旧 sculpt_setup 是多模式雕刻配置入口并可切换 DYNTOPO/全局对称；新动作分别负责体素重构（bake）、多级保留（keep_live）与通用细分效果，持久性与作用域不同。',
    ['complementary_retention'],
    'DYNTOPO 与全局对称无对应新动作；新旧路径的持久性/作用域差异需保留说明，六项验收与调用者迁移未齐。',
  ),
  'plan.sculpt_apply': M(
    ['modeling_sculpt_displace'],
    'kernel_replacement_candidate',
    '旧 sculpt_apply 按笔触、镜像路径与遮罩直接写基础网格顶点；新 modeling_sculpt_displace 以有限笔划变形基础网格，位置与半径用场景单位并受检查点保护。',
    '语义差异：旧 sculpt_apply 支持镜像路径与遮罩并直接写基础顶点；新 modeling_sculpt_displace 只接受有限笔划与 use_mask，走统一检查点/回执。',
    [],
    'modeling_sculpt_displace 有隔离内核单测与真实 Blender 适配器测试，但未与旧 sculpt_apply 逐项对照结果/错误/副作用。',
  ),
  'plan.sculpt_filter': M(
    [],
    'none',
    '旧 sculpt_filter 依赖 GUI 三维视口、切换活动对象与雕刻模式运行 mesh_filter；62 个新动作没有 mesh_filter 或 GUI 视口滤镜通道。',
    null,
    ['gui_viewport_dependency'],
    '无对应新动作；旧实现依赖 GUI 视口与模式切换，尚未有替代通道。',
  ),
  'plan.sculpt_mask': M(
    [],
    'none',
    '旧 sculpt_mask 读写 .sculpt_mask 属性且部分模式依赖 GUI 选择/上下文；新动作集合不含遮罩读写。',
    null,
    ['gui_viewport_dependency'],
    '无对应新动作；遮罩属性与 GUI 上下文无替代路径。',
  ),
  'plan.sculpt_remesh': M(
    ['modeling_sculpt_remesh'],
    'kernel_replacement_candidate',
    '旧 sculpt_remesh 的 VOXEL 直接重构、其余模式创建 REMESH 后 modifier_apply 并改活动对象；新 modeling_sculpt_remesh 在检查点保护下重建拓扑并复核回执。',
    '语义差异：旧 sculpt_remesh 会按模式创建 REMESH 后 apply 并改活动对象；新 modeling_sculpt_remesh 按 mode/voxel_size/max_cells/octree_depth 在独占写权与检查点下执行并返回修订回执。',
    [],
    'modeling_sculpt_remesh 有隔离内核与真实 Blender 适配器测试，但未与旧 sculpt_remesh 逐项对照结果/错误/副作用，旧 REMESH apply 分支差异未覆盖。',
  ),
  'plan.sculpt_selftest': M(
    [],
    'none',
    '旧 sculpt_selftest 是临时球体上的自检脚本，不属于可替代的用户能力；新动作集合不含自检入口。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标；仍需保留以免破坏既有自检。',
  ),
  'plan.sculpt_help': M(
    [],
    'none',
    '旧 sculpt_help 列出雕刻笔刷/拓扑模式限制；新动作中没有 sculpt 帮助入口，目录发现已有建模目录与可用性测试。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无对应新帮助动作；目录发现已有建模目录与可用性测试，实际 help smoke 仍缺。',
  ),
  'plan.fix_repair': M(
    ['modeling_mesh_repair'],
    'kernel_replacement_candidate',
    '旧 fix_repair 用 BMesh 合点/溶解/删松散/重算法线/补洞，写回后才判改善；新 modeling_mesh_repair 在检查点保护下按显式 actions 子集修复并复核统计与修订。',
    '语义差异：旧 fix_repair 写回后才判改善、失败回执也可能已改数据；新 modeling_mesh_repair 先校验写集/检查点并区分补偿与需恢复。',
    [],
    'modeling_mesh_repair 有隔离内核契约单测与真实 Blender 适配器测试，但未逐项对照旧修复输出与失败回执。',
  ),
  'plan.fix_decimate': M(
    ['modeling_mesh_decimate'],
    'kernel_replacement_candidate',
    '旧 fix_decimate 切换活动对象、加 Decimate 后 modifier_apply 且未校验 FINISHED；新 modeling_mesh_decimate 以 bake-only 语义按 ratio/target_tris/mode 减面并复核拓扑。',
    '语义差异：旧 fix_decimate 经临时 Decimate 修改器 apply 且不校验返回；新 modeling_mesh_decimate 明确 bake-only、受检查点保护并复核减面后拓扑。',
    [],
    'modeling_mesh_decimate 有隔离内核与适配器测试，但旧实现未校验返回值的缺陷对照与调用者迁移未完成。',
  ),
  'plan.fix_selftest': M(
    [],
    'none',
    '旧 fix_selftest 创建缺陷网格并清理的自检辅助；新动作不含 fix 自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.fix_help': M(
    [],
    'none',
    '旧 fix_help 返回修复动作与减面参数说明；新动作没有 fix 帮助入口，目录发现已有建模目录与可用性测试。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无对应新帮助动作；目录发现已有建模目录与可用性测试，实际 help smoke 仍缺。',
  ),
  'plan.uv_stats': M(
    [],
    'none',
    '旧 uv_stats 读取 UV 层与面统计；62 个新动作没有 UV 读取/统计通道。',
    null,
    [],
    '无 UV 新动作；旧读取能力保留。',
  ),
  'plan.uv_smart_project': M(
    [],
    'none',
    '旧 uv_smart_project 在编辑模式全选面做智能投影并写 UV；新动作集合不含 UV 投影。',
    null,
    [],
    '无 UV 新动作；编辑模式 UV 写入无替代。',
  ),
  'plan.uv_unwrap': M(
    [],
    'none',
    '旧 uv_unwrap 在编辑模式展开并写回 UV；新动作集合不含 UV 展开。',
    null,
    [],
    '无 UV 新动作；旧展开能力保留。',
  ),
  'plan.uv_project': M(
    [],
    'none',
    '旧 uv_project 做立方/球/柱投影覆盖 UV；新动作集合不含 UV 投影。',
    null,
    [],
    '无 UV 新动作；旧投影能力保留。',
  ),
  'plan.uv_pack': M(
    [],
    'none',
    '旧 uv_pack 逐对象进编辑模式重排 UV 岛；新动作集合不含 UV 打包。',
    null,
    [],
    '无 UV 新动作；旧打包能力保留。',
  ),
  'plan.uv_selftest': M(
    [],
    'none',
    '旧 uv_selftest 新建立方体试智能投影并清理的自检；新动作不含 UV 自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.uv_help': M(
    [],
    'none',
    '旧 uv_help 列出 UV 参数；新动作无 UV 帮助，目录发现已有建模目录与可用性测试。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无 UV 帮助新动作。',
  ),
  'plan.print_walls': M(
    [],
    'none',
    '旧 print_walls 对基础面投射射线估算壁厚；新 modeling_evaluate/observe 不计算壁厚采样。',
    null,
    [],
    '无壁厚分析新动作；旧制造检查保留。',
  ),
  'plan.print_overhang': M(
    [],
    'none',
    '旧 print_overhang 按法线/面积/平台高度估算悬垂；新动作无悬垂分析。',
    null,
    [],
    '无悬垂分析新动作。',
  ),
  'plan.print_report': M(
    [],
    'none',
    '旧 print_report 汇总壁厚与悬垂报告；新动作无打印报告通道。',
    null,
    [],
    '无打印报告新动作。',
  ),
  'plan.print_selftest': M(
    [],
    'none',
    '旧 print_selftest 建造盒体/薄片测试并清理的自检；新动作无打印自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.print_help': M(
    [],
    'none',
    '旧 print_help 列制造检查参数；新动作无打印帮助，目录发现已有建模目录与可用性测试。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无打印帮助新动作。',
  ),
  'plan.sweep_analyze': M(
    [],
    'none',
    '旧 sweep_analyze 计算路径折弯半径；新动作集合无扫掠分析。',
    null,
    [],
    '无扫掠分析新动作。',
  ),
  'plan.sweep_build': M(
    [],
    'none',
    '旧 sweep_build 沿路径平移标架新建网格对象；新动作有 loft/stack 但无路径扫掠体动作。',
    null,
    [],
    '无扫掠生成新动作；旧实现保留。',
  ),
  'plan.sweep_selftest': M(
    [],
    'none',
    '旧 sweep_selftest 创建/清理扫掠件并检查急弯拦截；新动作无扫掠自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.sweep_help': M(
    [],
    'none',
    '旧 sweep_help 返回路径/截面/弯折说明；新动作无扫掠帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无扫掠帮助新动作。',
  ),
  'plan.audit_mesh': M(
    ['modeling_evaluate', 'modeling_observe'],
    'partial_or_composed',
    '旧 audit_mesh 用 BMesh 检查拓扑、法线、自交并算世界包围盒；新 modeling_observe/modeling_evaluate 提供基础/求值几何观察与部分拓扑事实，但不做自交等完整审计。',
    null,
    [],
    'modeling_evaluate 只覆盖部分拓扑事实，未对照旧 audit_mesh 的完整检查集合与三态判定。',
  ),
  'plan.audit_scene': M(
    ['modeling_evaluate', 'modeling_observe'],
    'partial_or_composed',
    '旧 audit_scene 遍历场景网格逐项 audit_mesh；新 observe/evaluate 按单个稳定引用工作，没有场景级审计遍历动作。',
    null,
    [],
    '无场景级审计新动作；需逐对象调用且检查项不等价。',
  ),
  'plan.audit_duplicates': M(
    [],
    'none',
    '旧 audit_duplicates 按名称分组比较资源签名查同名分叉；新动作无重名/资源签名审计。',
    null,
    [],
    '无重名审计新动作。',
  ),
  'plan.audit_connectivity': M(
    ['modeling_evaluate'],
    'partial_or_composed',
    '旧 audit_connectivity 按求值世界三角面分析连通分量/浮块；新 modeling_evaluate 的拓扑事实含 components 等基础统计，但不做浮块/外部文件分支。',
    null,
    [],
    '仅有拓扑 components 事实部分重叠；外部文件追加分支与浮块判定未覆盖。',
  ),
  'plan.audit_gate': M(
    ['modeling_evaluate'],
    'partial_or_composed',
    '旧 audit_gate 按连通与可选包络给三态门；新 modeling_evaluate 只对单任务验收记录几何观察与质量判定，不含连通门/外部文件分支。',
    null,
    [],
    '评估判定与旧连通门语义不同，未做对照。',
  ),
  'plan.audit_drift': M(
    [],
    'none',
    '旧 audit_drift 采样双向形状距离并可读 OBJ/STL；新动作无漂移/形状距离比较。',
    null,
    [],
    '无漂移审计新动作。',
  ),
  'plan.audit_measure': M(
    ['modeling_observe'],
    'partial_or_composed',
    '旧 audit_measure 测世界包围盒、间隙、邻居并支持外部文件；新 modeling_observe 提供包围盒/计数观察，但不含间隙/邻居/文件分支。',
    null,
    [],
    '仅包围盒/计数部分重叠，间隙与邻居量测未覆盖。',
  ),
  'plan.audit_snap_floaters': M(
    [],
    'none',
    '旧 audit_snap_floaters 在 dry_run=false 时平移整件并更新视图层；新动作无通用变换/吸附动作。',
    null,
    [],
    '无平移吸附新动作；旧资源写能力保留。',
  ),
  'plan.audit_overlap': M(
    [],
    'none',
    '旧 audit_overlap 检查两组世界三角面相交对；新动作无重叠对检测。',
    null,
    [],
    '无重叠检测新动作。',
  ),
  'plan.audit_interference': M(
    [],
    'none',
    '旧 audit_interference 采样估计交集体积；新动作无干涉体积分析。',
    null,
    [],
    '无干涉分析新动作。',
  ),
  'plan.audit_purge_orphans': M(
    [],
    'none',
    '旧 audit_purge_orphans 遍历多类零用户数据块并移除；新动作无孤儿清理入口。',
    null,
    [],
    '无孤儿清理新动作。',
  ),
  'plan.audit_selftest': M(
    [],
    'none',
    '旧 audit_selftest 组合开放/闭合几何测试缺陷计数并清理；新动作无审计自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.audit_gate_selftest': M(
    [],
    'none',
    '旧 audit_gate_selftest 建测试块检查浮块/微隙/漂移并清理；新动作无门自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.audit_help': M(
    [],
    'none',
    '旧 audit_help 返回网格检查与连通门用法；新动作无审计帮助，目录发现已有建模目录与可用性测试。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无审计帮助新动作。',
  ),
  'plan.pipe_run': M(
    [],
    'none',
    '旧 pipe_run 按工件引用顺序调用模块 API，写集取决于步骤；新动作无多步工件管线执行器（task ledger 不等价）。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '无管线执行新动作；旧 recipe/管线保留。',
  ),
  'plan.pipe_put': M(
    [],
    'none',
    '旧 pipe_put 将值/备注/时间写入内核工件表；新 task ledger 只管理任务证据，不提供通用工件表写入。',
    null,
    [],
    '无工件表新动作。',
  ),
  'plan.pipe_get': M(
    [],
    'none',
    '旧 pipe_get 按名称与点路径读取内核工件表；新动作无工件表读取。',
    null,
    [],
    '无工件表新动作。',
  ),
  'plan.pipe_list': M(
    [],
    'none',
    '旧 pipe_list 列出当前工件与摘要；新动作无工件列表。',
    null,
    [],
    '无工件表新动作。',
  ),
  'plan.pipe_clear': M(
    [],
    'none',
    '旧 pipe_clear 按名移除工件或清空注册表；新动作无工件表清理。',
    null,
    [],
    '无工件表新动作。',
  ),
  'plan.pipe_selftest': M(
    [],
    'none',
    '旧 pipe_selftest 清空并测试工件存取与间隙模块自检；新动作无管线自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.pipe_help': M(
    [],
    'none',
    '旧 pipe_help 返回多步调用与工件引用约定；新动作无管线帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无管线帮助新动作。',
  ),
  'plan.shape_draft': M(
    ['modeling_shape_draft'],
    'kernel_replacement_candidate',
    '旧 shape_draft 按类别返回粗评估表与约束；新 modeling_shape_draft 纯计算适配器输出同一形状草稿（隔离适配器单测对照旧输出）。',
    null,
    [],
    'modeling_shape_draft 已在纯计算隔离适配器单测中与旧输出对照，但无调用者迁移、真实开发者批准与双人复核。',
  ),
  'plan.shape_draft_check': M(
    ['modeling_shape_draft_check'],
    'kernel_replacement_candidate',
    '旧 shape_draft_check 校验草稿记录与禁填信息；新 modeling_shape_draft_check 纯计算适配器做同类结构/证据检查。',
    null,
    [],
    '纯计算隔离适配器单测覆盖，但无调用者迁移与批准。',
  ),
  'plan.shape_plan': M(
    ['modeling_shape_plan'],
    'kernel_replacement_candidate',
    '旧 shape_plan 按类别读策略表返回视图/步骤/验收建议；新 modeling_shape_plan 纯计算适配器返回同类形状分析计划。',
    null,
    [],
    '纯计算隔离适配器单测对照旧输出，但无调用者迁移与批准。',
  ),
  'plan.shape_sections': M(
    [],
    'none',
    '旧 shape_sections 经短地址 vehicle 委托 sections 且解析报 AttributeError（已复验）；新动作无 vehicle 站表/截面动作。',
    null,
    ['legacy_short_address_bug', 'legacy_review_contains_failures'],
    '旧实现存在短地址解析缺陷且无对应新动作；需先决定是否修复或另立替代。',
  ),
  'plan.shape_loft': M(
    ['modeling_loft_create'],
    'partial_or_composed',
    '旧 shape_loft 经短地址 vehicle 委托 loft 且解析失败；新 modeling_loft_create 接受毫米截面环列表做放样，输入语义不同于 vehicle 站表。',
    null,
    ['legacy_short_address_bug', 'legacy_review_contains_failures'],
    '旧复验记录有短地址缺陷；受保护委托仍需结果对照，新 loft 参数/输出结构不同，仅为部分重叠。',
  ),
  'plan.shape_fit': M(
    [],
    'none',
    '旧 shape_fit 经短地址 vehicle 委托 fit 且解析失败；新动作无 vehicle 轮廓拟合。',
    null,
    ['legacy_short_address_bug', 'legacy_review_contains_failures'],
    '旧短地址缺陷未修且无对应新动作。',
  ),
  'plan.shape_search': M(
    [],
    'none',
    '旧 shape_search 由 Host 编排 Blender 内环搜索规格；新动作无搜索内环/回放动作。',
    null,
    ['legacy_review_contains_failures'],
    '无搜索新动作；旧 Host 内环保留。',
  ),
  'plan.shape_regions': M(
    [],
    'none',
    '旧 shape_regions 经短地址 vehicle 委托 regions 且解析失败；新动作无分区放样动作。',
    null,
    ['legacy_short_address_bug', 'legacy_review_contains_failures'],
    '旧复验记录有短地址缺陷；受保护的分区委托仍缺逐项对照，无独立替代动作。',
  ),
  'plan.shape_panels': M(
    [],
    'none',
    '旧 shape_panels 经短地址 vehicle 委托 panels 且解析失败；新动作无面板切分动作。',
    null,
    ['legacy_short_address_bug', 'legacy_review_contains_failures'],
    '旧复验记录有短地址缺陷；受保护的面板委托仍缺逐项对照，无独立替代动作。',
  ),
  'plan.shape_revolve': M(
    [],
    'none',
    '旧 shape_revolve 按半径/高度绕 Z 生成网格并可删同名旧件；新动作有 box/cylinder/prism/loft/stack，但没有旋转体动作。',
    null,
    [],
    '无旋转体新动作；旧实现保留。',
  ),
  'plan.shape_selftest': M(
    [],
    'none',
    '旧 shape_selftest 测试协议/旋转体/草稿校验并建删固定名件；新动作无形状自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.shape_help': M(
    ['modeling_shape_help'],
    'kernel_replacement_candidate',
    '旧 shape_help 输出分层方法与形状动作说明；新 modeling_shape_help 纯计算适配器返回同类帮助（隔离适配器单测对照旧输出）。',
    null,
    [],
    '纯计算隔离适配器单测覆盖，但无调用者迁移与批准。',
  ),
  'plan.vehicle_spec': M(
    [],
    'none',
    '旧 vehicle_spec 校验车辆参数并补默认值；新动作无车辆规格校验。',
    null,
    [],
    '无车辆规格新动作。',
  ),
  'plan.vehicle_package': M(
    [],
    'none',
    '旧 vehicle_package 按比例/尺寸规则判断规格；新 modeling_evaluate 不覆盖车辆比例规则。',
    null,
    [],
    '无车辆规则新动作。',
  ),
  'plan.vehicle_sections': M(
    [],
    'none',
    '旧 vehicle_sections 经 img 短地址读参考图且解析冲突（已复验）；新动作无车辆站表扫描。',
    null,
    ['legacy_short_address_bug', 'legacy_review_contains_failures'],
    '旧短地址缺陷未修且无对应新动作。',
  ),
  'plan.vehicle_loft': M(
    ['modeling_loft_create', 'modeling_effect_add', 'modeling_bevel_add'],
    'partial_or_composed',
    '旧 vehicle_loft 按站表建壳并添加/尝试应用倒角与细分；新动作可分别做 loft、bevel 与 effect，整段配方由 modeling/recipes 适配器承担，调用者迁移与逐项验收未齐。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '仅单步动作部分重叠；站表壳配方、apply 异常残留行为仍需对照。',
  ),
  'plan.vehicle_panels': M(
    ['modeling_boolean_add', 'modeling_boolean_cut', 'modeling_hole_cut', 'modeling_slots_cut'],
    'partial_or_composed',
    '旧 vehicle_panels 建薄板切具、apply 修改器并删切具/分离松散件；新动作提供布尔/切孔/切槽但无车辆面板配方与修改器 apply 流程。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '仅切割步骤部分重叠；面板配方与异常残留仍需对照。',
  ),
  'plan.vehicle_regions': M(
    ['modeling_loft_create'],
    'partial_or_composed',
    '旧 vehicle_regions 按区间独立放样且 side 依赖失败的 vehicle_sections；新 modeling_loft_create 只做单次放样，无区间/站表配方。',
    null,
    [
      'legacy_short_address_bug',
      'legacy_review_contains_failures',
      'recipe_production_caller_binding_missing_8_8',
    ],
    '旧短地址失败与部分残留风险未解决；新 loft 仅部分重叠。',
  ),
  'plan.vehicle_fit': M(
    [],
    'none',
    '旧 vehicle_fit 用显式站表做二维数值搜索，side 分支依赖失败的 vehicle_sections；新动作无车辆拟合搜索。',
    null,
    ['legacy_short_address_bug', 'legacy_review_contains_failures'],
    '旧短地址缺陷未修且无对应新动作。',
  ),
  'plan.vehicle_base': M(
    ['modeling_boolean_add', 'modeling_box_create', 'modeling_effect_add'],
    'partial_or_composed',
    '旧 vehicle_base 创建壳体、轮眉布尔后固化并删临时切具、可重建车轮；新动作可表达布尔/基体/效果，整段车辆壳体配方由 modeling/recipes 适配器承担，调用者迁移与逐项验收未齐。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '仅几何步骤部分重叠；车辆配方与旧同名清理行为仍需对照。',
  ),
  'plan.vehicle_selftest': M(
    [],
    'none',
    '旧 vehicle_selftest 建测试车辆并核查比例/尺寸/间隙后清理；新动作无车辆自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.vehicle_help': M(
    [],
    'none',
    '旧 vehicle_help 列出车辆规格/建壳/站表说明；新动作无车辆帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无车辆帮助新动作。',
  ),
  'plan.clear_check': M(
    [],
    'none',
    '旧 clear_check 按规则读对象对、用求值三角面查间隙与互穿；新 modeling_evaluate 的拓扑/质量规则不含对象对间隙规则。',
    null,
    [],
    '无间隙规则新动作；旧评估保留。',
  ),
  'plan.clear_selftest': M(
    [],
    'none',
    '旧 clear_selftest 建不同间隙测试盒并清理；新动作无间隙自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.clear_help': M(
    [],
    'none',
    '旧 clear_help 返回间隙规则格式与采样限制；新动作无间隙帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无间隙帮助新动作。',
  ),
  'plan.human_base': M(
    [],
    'none',
    '旧 human_base 重建同名素体、应用 Skin/细分并可重建关节标记；新动作无人体素体生成配方。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '无人体配方新动作；旧实现保留。',
  ),
  'plan.human_measure': M(
    ['modeling_observe'],
    'partial_or_composed',
    '旧 human_measure 从素体尺寸/属性/关节标记推算身高头高肩宽；新 modeling_observe 只给通用包围盒/计数，不识别关节标记或人体比例。',
    null,
    [],
    '仅通用几何观察部分重叠，人体量测语义未覆盖。',
  ),
  'plan.human_spec': M(
    [],
    'none',
    '旧 human_spec 经 img 短地址请求轮廓扫描且解析失败（已复验）；新动作无人体规格推导。',
    null,
    ['legacy_short_address_bug', 'legacy_review_contains_failures'],
    '旧短地址缺陷未修且无对应新动作。',
  ),
  'plan.human_head': M(
    [],
    'none',
    '旧 human_head 重建同名头部网格并按需尝试应用细分、清空重建标记集合；新动作无头部配方。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '无头部配方新动作；旧实现保留。',
  ),
  'plan.human_selftest': M(
    [],
    'none',
    '旧 human_selftest 建素体量测并按前缀清理；新动作无人体自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.human_help': M(
    [],
    'none',
    '旧 human_help 返回比例/素体/头部参数说明；新动作无人体帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无人体帮助新动作。',
  ),
  'plan.face_ratios': M(
    [],
    'none',
    '旧 face_ratios 由标记点算比例与相对误差（不检测图像）；62 个纯计算动作仅覆盖曲面/形状，无面部比例。',
    null,
    [],
    '无面部比例新动作。',
  ),
  'plan.face_compare': M(
    [],
    'none',
    '旧 face_compare 比较两组标记点比例与容差；新动作无面部比较。',
    null,
    [],
    '无面部比较新动作。',
  ),
  'plan.face_selftest': M(
    [],
    'none',
    '旧 face_selftest 构造比例正反例并检查偏差；新动作无面部自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.face_help': M(
    [],
    'none',
    '旧 face_help 返回输入点位与比例说明；新动作无面部帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无面部帮助新动作。',
  ),
  'plan.asm_scan': M(
    [],
    'none',
    '旧 asm_scan 按求值网格扫描穿模/包含/间隙/浮块并可追加外部文件；新 modeling_evaluate 不覆盖装配扫描规则。',
    null,
    [],
    '无装配扫描新动作；旧评估保留。',
  ),
  'plan.asm_manifest': M(
    [],
    'none',
    '旧 asm_manifest 读写装配 JSON 清单（init/添加/封存）；新动作无清单文件操作。',
    null,
    [],
    '无装配清单新动作。',
  ),
  'plan.asm_merge': M(
    [],
    'none',
    '旧 asm_merge 从外部 blend 追加零件、改名/变换/重算法线并可快照另存；新 modeling_join_world_space 只合并当前场景对象，不处理外部 blend 追加。',
    null,
    [],
    '无外部 blend 合并新动作；旧实现保留。',
  ),
  'plan.asm_repair': M(
    ['modeling_boolean_add', 'modeling_boolean_cut'],
    'partial_or_composed',
    '旧 asm_repair 规划并执行平移整件/复扫，布尔分支复制切具交给 geo.boolean；新动作可表达布尔与切割，整段装配修复配方由 modeling/recipes 适配器承担，调用者迁移与逐项验收未齐。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '仅布尔步骤部分重叠；装配修复规划、快照与平移行为仍需对照。',
  ),
  'plan.asm_export': M(
    [],
    'none',
    '旧 asm_export 合流并导出 GLB/FBX/OBJ、写清单与追加账本；新动作无装配导出。',
    null,
    [],
    '无装配导出新动作。',
  ),
  'plan.asm_gate': M(
    ['modeling_evaluate'],
    'partial_or_composed',
    '旧 asm_gate 综合网格/朝向/干涉/浮块/接口量测给装配三态；新 modeling_evaluate 只记录单对象几何观察与质量判定，不含装配接口量测。',
    null,
    [],
    '仅通用评估部分重叠；装配三态与接口量测未覆盖。',
  ),
  'plan.asm_selftest': M(
    [],
    'none',
    '旧 asm_selftest 建临时网格、写 blend/清单并测试扫描/合并/清理；新动作无装配自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.asm_help': M(
    [],
    'none',
    '旧 asm_help 返回装配步骤/清单/修复/导出说明；新动作无装配帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无装配帮助新动作。',
  ),
  'plan.blockout_base': M(
    [
      'modeling_box_create',
      'modeling_cylinder_create',
      'modeling_mirror_create',
      'modeling_bevel_add',
      'modeling_effect_add',
    ],
    'partial_or_composed',
    '旧 blockout_base 是白模模板配方：直接创建布置原语、独立镜像对象、live Bevel、reset 清理并可渲染导出；新动作提供基体/镜像/效果/倒角单步，整段模板配方由 modeling/recipes blockout 适配器承担，调用者迁移与逐项验收未齐。',
    '互补保留：旧 blockout_base 是整套白模模板与集合清理/渲染配方，镜像为独立对象、正宽度倒角保留 live Bevel；新动作是逐个稳定引用的基体/效果/倒角步骤，输出结构与持久性由调用者组合决定。',
    ['complementary_retention', 'recipe_production_caller_binding_missing_8_8'],
    '配方适配器与单步动作的模板/清理/渲染导出组合仍需逐项对照；新单步动作未覆盖完整模板组合。',
  ),
  'plan.blockout_batch': M(
    ['modeling_box_create', 'modeling_bevel_add'],
    'partial_or_composed',
    '旧 blockout_batch 逐件调用 base 并可输出图片/模型、默认清理；新动作只有单步基体/倒角，无批处理配方。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '无批处理新动作；仅单步部分重叠。',
  ),
  'plan.blockout_export': M(
    [],
    'none',
    '旧 blockout_export 从白模补图并导出 GLB/OBJ、可改选择；新动作无白模导出。',
    null,
    [],
    '无白模导出新动作。',
  ),
  'plan.blockout_turntable': M(
    [],
    'none',
    '旧 blockout_turntable 临时设相机/可见性/渲染并写转台视频或 PNG 序列；新动作无转台渲染。',
    null,
    [],
    '无转台新动作。',
  ),
  'plan.blockout_refsheet': M(
    [],
    'none',
    '旧 blockout_refsheet 临时改相机/渲染/隐藏并输出视图/拼图/JSON；新动作无参考图渲染。',
    null,
    [],
    '无参考图新动作。',
  ),
  'plan.blockout_selftest': M(
    [],
    'none',
    '旧 blockout_selftest 建测试白模并试渲染/导出/转台/参考图；新动作无白模自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.blockout_help': M(
    [],
    'none',
    '旧 blockout_help 列出白模模板/原语/渲染/导出选项；新动作无白模帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无白模帮助新动作。',
  ),
  'plan.shapesolve_solve': M(
    [],
    'none',
    '旧 shapesolve_solve 执行 setup/反复 apply、读参考图与求值网格并做敏感性重放；新动作无轮廓求解循环或参考图读取。',
    null,
    ['legacy_review_contains_failures'],
    '无轮廓求解新动作；旧 Host/求解链路保留。',
  ),
  'plan.shapesolve_selftest': M(
    [],
    'none',
    '旧 shapesolve_selftest 隐藏其他网格、建测试盒/参考 PNG 并运行反演后清理；新动作无求解自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.shapesolve_help': M(
    [],
    'none',
    '旧 shapesolve_help 返回轮廓求解输入/预算/限制；新动作无求解帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无求解帮助新动作。',
  ),
  'plan.surface_loft': M(
    ['modeling_loft_create', 'modeling_surface_spec_normalize', 'modeling_surface_mesh_data'],
    'partial_or_composed',
    '旧 surface_loft 归一化截面规格、内存放样并创建网格对象；新 modeling_surface_spec_normalize/mesh_data 只做纯计算，modeling_loft_create 直接按 rings_mm 创建，无同一 spec 配方。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '纯计算与立即放样只覆盖部分步骤；旧 spec 到对象的输出结构未对照。',
  ),
  'plan.surface_sweep': M(
    ['modeling_surface_spec_normalize', 'modeling_surface_mesh_data'],
    'partial_or_composed',
    '旧 surface_sweep 按截面/轨迹/扭转生成内存几何并创建网格对象；新纯计算适配器按 spec 输出内存网格数据但不创建对象。',
    null,
    [],
    '旧轨迹/扭转输入与对象创建未覆盖；新纯计算仅部分重叠。',
  ),
  'plan.surface_patch': M(
    ['modeling_surface_spec_normalize', 'modeling_surface_mesh_data'],
    'partial_or_composed',
    '旧 surface_patch 按控制网格采样面片并创建网格对象；新纯计算适配器输出内存网格数据但不创建对象。',
    null,
    [],
    '对象创建与规格标记未覆盖；新纯计算仅部分重叠。',
  ),
  'plan.surface_tessellate': M(
    ['modeling_surface_mesh_data'],
    'partial_or_composed',
    '旧 surface_tessellate 把求值网格/世界变换烘成新三角网格并保留源对象；新 surface_mesh_data 只按 spec 计算内存网格，不读取求值对象。',
    null,
    [],
    '求值对象烘入/保留源对象语义未覆盖。',
  ),
  'plan.surface_validate': M(
    [],
    'none',
    '旧 surface_validate 检查拓扑/曲率/自交/厚度/连续性；新纯计算适配器只做 spec normalize/mesh data，不含 validate。',
    null,
    [],
    '无曲面验证新动作。',
  ),
  'plan.surface_export': M(
    [],
    'none',
    '旧 surface_export 切选择/活动对象导出 GLB 并恢复；新动作无导出。',
    null,
    [],
    '无曲面导出新动作。',
  ),
  'plan.surface_blend': M(
    [],
    'none',
    '旧 surface_blend 当前明确返回未实现（需 OCCT）；新动作无混合曲面。',
    null,
    [],
    '旧实现未完成且无新动作。',
  ),
  'plan.surface_offset': M(
    [],
    'none',
    '旧 surface_offset 当前明确返回未实现（需 OCCT）；新动作无偏置曲面。',
    null,
    [],
    '旧实现未完成且无新动作。',
  ),
  'plan.surface_fit': M(
    [],
    'none',
    '旧 surface_fit 返回 M3_NOT_IMPLEMENTED（需点云/BRep 求解器）；新动作无曲面拟合。',
    null,
    [],
    '旧实现未完成且无新动作。',
  ),
  'plan.surface_selftest': M(
    [],
    'none',
    '旧 surface_selftest 创建放样/扫掠/面片与负例并清理；新动作无曲面自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.surface_help': M(
    [],
    'none',
    '旧 surface_help 描述规格/网格产物/未实现接口；新动作无曲面帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无曲面帮助新动作。',
  ),
  'plan.gate_plan': M(
    [],
    'none',
    '旧 gate_plan 归一化并列判据、可执行 Python 规格并可能写场景属性；新动作无门规格归一化。',
    null,
    [],
    '无门规格新动作；旧实现保留。',
  ),
  'plan.gate_run': M(
    ['modeling_evaluate'],
    'partial_or_composed',
    '旧 gate_run 加载规格逐门调用并可含 fix_repair 等写动作；新 modeling_evaluate 只记录单对象观察与判定，不执行门规格或修复。',
    null,
    [],
    '仅评估判定部分重叠；门执行与修复步骤未覆盖。',
  ),
  'plan.gate_preflight': M(
    [],
    'none',
    '旧 gate_preflight 汇总单位/对象/可用模块；新 modeling_observe 不提供模块/单位预检。',
    null,
    [],
    '无预检新动作。',
  ),
  'plan.gate_checkpoint': M(
    [],
    'none',
    '旧 gate_checkpoint 经 workflow.txn.snapshot 建文件级回退点；新内核有作用域检查点但没有文件快照公开动作。',
    null,
    [],
    '无文件快照新动作；旧实现保留。',
  ),
  'plan.gate_deliver': M(
    [],
    'none',
    '旧 gate_deliver 跑门后尝试 export.deliver（当前 K 未定义失败）；新动作无交付门。',
    null,
    [],
    '无交付门新动作；旧实现保留。',
  ),
  'plan.gate_selftest': M(
    [],
    'none',
    '旧 gate_selftest 建临时网格/倾斜件跑门与降级断言并清理；新动作无门自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.gate_help': M(
    [],
    'none',
    '旧 gate_help 列出门包来源/判据/预设/三态约定；新动作无门帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无门帮助新动作。',
  ),
  'plan.material_scan': M(
    [],
    'none',
    '旧 material_scan 读取材质节点/图像依赖/使用信息；新动作无材质通道。',
    null,
    [],
    '无材质扫描新动作。',
  ),
  'plan.material_build': M(
    [],
    'none',
    '旧 material_build 新建/复用同名材质并重建节点连线；新动作无材质构建。',
    null,
    [],
    '无材质构建新动作。',
  ),
  'plan.material_apply': M(
    [],
    'none',
    '旧 material_apply 清空/追加网格材质槽；新动作无材质指派。',
    null,
    [],
    '无材质指派新动作。',
  ),
  'plan.material_bake': M(
    [],
    'none',
    '旧 material_bake 切 Cycles 烘焙材质并写 PNG；新动作无材质烘焙。',
    null,
    [],
    '无材质烘焙新动作。',
  ),
  'plan.material_selftest': M(
    [],
    'none',
    '旧 material_selftest 建测试材质/立方体试烘焙并清理；新动作无材质自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.material_help': M(
    [],
    'none',
    '旧 material_help 返回材质扫描/节点预设/烘焙说明；新动作无材质帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无材质帮助新动作。',
  ),
  'plan.generator_save': M(
    [],
    'none',
    '旧 generator_save 保存生成器源码/元数据并追加日志；新动作无生成器存储。',
    null,
    [],
    '无生成器新动作。',
  ),
  'plan.generator_run': M(
    [],
    'none',
    '旧 generator_run 用无头子进程写脚本/回执/元数据（缓存分支有已知缺陷）；新动作无生成器运行通道。',
    null,
    ['legacy_review_contains_failures'],
    '无生成器新动作；旧缓存缺陷未迁移。',
  ),
  'plan.generator_list': M(
    [],
    'none',
    '旧 generator_list 读取生成器目录/源码并比较运行摘要；新动作无生成器列表。',
    null,
    [],
    '无生成器新动作。',
  ),
  'plan.generator_get': M(
    [],
    'none',
    '旧 generator_get 读取指定生成器源码/元数据/过期状态；新动作无生成器读取。',
    null,
    [],
    '无生成器新动作。',
  ),
  'plan.generator_diff': M(
    [],
    'none',
    '旧 generator_diff 比较当前源码与上次执行摘要；新动作无生成器比较。',
    null,
    [],
    '无生成器新动作。',
  ),
  'plan.generator_selftest': M(
    [],
    'none',
    '旧 generator_selftest 临时保存生成器并启动无头进程测试缓存/坏脚本；新动作无生成器自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'plan.generator_help': M(
    [],
    'none',
    '旧 generator_help 列出生成器注册/缓存/运行方式；新动作无生成器帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无生成器帮助新动作。',
  ),
  'plan.plan_load': M(
    [],
    'none',
    '旧 plan_load 从对象/字符串/文件加载计划并替换内核计划；新动作无计划文档加载。',
    null,
    [],
    '无计划加载新动作。',
  ),
  'plan.plan_validate': M(
    [],
    'none',
    '旧 plan_validate 派发 p_diag 读取计划并检查依赖/对象引用；新动作无计划校验。',
    null,
    [],
    '无计划校验新动作。',
  ),
  'plan.plan_order': M(
    [],
    'none',
    '旧 plan_order 对计划组件/特征计算依赖顺序与阻塞项；新动作无计划排序。',
    null,
    [],
    '无计划排序新动作。',
  ),
  'plan.plan_build': M(
    [
      'modeling_box_create',
      'modeling_cylinder_create',
      'modeling_mirror_create',
      'modeling_array_create',
    ],
    'partial_or_composed',
    '旧 plan_build 默认预演，执行时删同名 PLAN_ 件并创建原语/独立阵列/镜像副本、写构建状态；新动作可做基体/镜像/阵列单步，整段计划构建配方由 modeling/recipes plan_build 适配器承担，调用者迁移与逐项验收未齐。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '仅单步部分重叠；计划解析、清理与构建状态未迁移。',
  ),
  'plan.plan_graph': M(
    [],
    'none',
    '旧 plan_graph 把当前计划连接/特征依赖转图文本；新动作无计划图。',
    null,
    [],
    '无计划图新动作。',
  ),
  'plan.plan_status': M(
    [],
    'none',
    '旧 plan_status 汇总当前计划/诊断/顺序/构建状态；新动作无计划状态。',
    null,
    [],
    '无计划状态新动作。',
  ),
  'plan.plan_diag': M(
    [],
    'none',
    '旧 plan_diag 检查计划缺失/循环/参数问题；新动作无计划诊断。',
    null,
    [],
    '无计划诊断新动作。',
  ),
  'plan.plan_help': M(
    [],
    'none',
    '旧 plan_help 列出组件/特征/计划动作；新动作无计划帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无计划帮助新动作。',
  ),
  'plan.status': M(
    [],
    'none',
    '旧 status 汇总契约并在几何漂移时降级连接/写历史；新 task ledger 不管理契约漂移。',
    null,
    [],
    '无契约状态新动作。',
  ),
  'plan.help': M(
    [],
    'none',
    '旧 help 列出组件/连接/证据/门控方法（契约兜底）；新动作无契约帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无契约帮助新动作。',
  ),
  'plan.reset': M(
    [],
    'none',
    '旧 reset 清空并重建内核契约存储（丢证据/日志/登记）；新动作无契约重置。',
    null,
    [],
    '无契约重置新动作。',
  ),
  'plan.register_component': M(
    [],
    'none',
    '旧 register_component 按 id 登记组件/对象名称并写日志；新 task ledger 不提供契约组件登记。',
    null,
    [],
    '无契约登记新动作。',
  ),
  'plan.register_connection': M(
    [],
    'none',
    '旧 register_connection 登记连接候选/参数/限制/判定并写日志；新动作无契约连接登记。',
    null,
    [],
    '无契约登记新动作。',
  ),
  'plan.register_envelope': M(
    [],
    'none',
    '旧 register_envelope 按 id 存范围/包络上下限并写日志；新动作无包络登记。',
    null,
    [],
    '无包络登记新动作。',
  ),
  'plan.check_envelope': M(
    [],
    'none',
    '旧 check_envelope 读登记包络与对象边界逐轴判越界；新 modeling_observe 只给包围盒，不比较登记包络。',
    null,
    [],
    '无包络检查新动作。',
  ),
  'plan.check_interference': M(
    [],
    'none',
    '旧 check_interference 用包围盒筛候选并可选 BVH 检查干涉；新动作无契约干涉检查。',
    null,
    [],
    '无契约干涉新动作。',
  ),
  'plan.check_interface': M(
    [],
    'none',
    '旧 check_interface 测组件间轴向间隙/接触/侵入；新动作无接口量测。',
    null,
    [],
    '无接口检查新动作。',
  ),
  'plan.destructive_guard': M(
    [],
    'none',
    '旧 destructive_guard 按已登记连接状态返回破坏性动作许可/拒绝；新动作无契约护栏。',
    null,
    [],
    '无契约护栏新动作。',
  ),
  'plan.evidence': M(
    ['modeling_task_evidence'],
    'partial_or_composed',
    '旧 evidence 请求视图捕获/图像摘要并登记轻量几何指纹与证据；新 modeling_task_evidence 只登记与任务/验收/资源版本绑定的候选证据，不做视图捕获或指纹计算。',
    null,
    [],
    '仅证据登记语义部分重叠；视图捕获/指纹/契约日志未覆盖。',
  ),
  'plan.ledger': M(
    ['modeling_task_read'],
    'partial_or_composed',
    '旧 ledger 读取证据/重算指纹/检查漂移并可能更新连接状态；新 modeling_task_read 只读取任务节点与验收，不管理契约证据或漂移。',
    null,
    [],
    '仅读取语义部分重叠；契约漂移与连接状态更新未覆盖。',
  ),
  'plan.report': M(
    [],
    'none',
    '旧 report 按契约状态生成 Markdown 并可写文件；新动作无契约报告。',
    null,
    [],
    '无契约报告新动作。',
  ),
  'plan.verify': M(
    ['modeling_task_complete'],
    'partial_or_composed',
    '旧 verify 按输入误差/可辨识性登记三态/证据关联/历史/快照；新 modeling_task_complete 按当前验收与子任务判定完成，不做契约三态或快照。',
    null,
    [],
    '仅完成判定语义部分重叠；契约验证/历史/快照未覆盖。',
  ),
  'plan.flip': M(
    [],
    'none',
    '旧 flip 切换连接候选并置 testing、保留历史、清判定；新动作无连接候选切换。',
    null,
    [],
    '无连接切换新动作。',
  ),
  'plan.advance': M(
    [],
    'none',
    '旧 advance 推进连接状态并记录历史/日志；新动作无连接状态机。',
    null,
    [],
    '无连接推进新动作。',
  ),
  'plan.mate_check': M(
    [],
    'none',
    '旧 mate_check 基于求值网格量测接触/间隙/侵入/配合判定并追加日志；新 modeling_evaluate 不含配合规则。',
    null,
    [],
    '无配合检查新动作。',
  ),
  'plan.fit_help': M(
    [],
    'none',
    '旧 fit_help 读取装配特征 JSON 按配合/特征查询参数；新动作无装配特征帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无配合帮助新动作。',
  ),
  'plan.interference_report': M(
    [],
    'none',
    '旧 interference_report 读网格与设计意图按深度/重叠体积/豁免生成报告并追加日志；新动作无干涉报告。',
    null,
    [],
    '无干涉报告新动作。',
  ),
  'opt.analyze': M(
    ['modeling_join_world_space', 'modeling_observe'],
    'partial_or_composed',
    '旧 opt.analyze 按集合/材质/父级/UV 分组并跳过带修改器对象估算可合并数量（只读）；新 modeling_observe 只观察单对象，modeling_join_world_space 是显式合并动作，均不做优化分组分析。',
    '互补保留：opt.analyze 是只读的批处理候选分析（按集合/材质/父级/UV 分组且跳过修改器对象），新 join_world_space 是显式目标的世界坐标合并并消耗来源，两者输入粒度与输出结构不同。',
    ['complementary_retention'],
    '无优化分组分析新动作；互补保留理由需持续记录。',
  ),
  'opt.join': M(
    ['modeling_join_world_space'],
    'partial_or_composed',
    '旧 opt.join 默认 dry_run，执行时按分组另存/改选择/调用 bpy.ops.object.join 并重命名、列出失败组；新 modeling_join_world_space 要求显式 targets、修正世界坐标并明确消耗来源。',
    '互补保留：opt.join 按优化分组批量调用原生 join、支持 dry_run/另存副本并逐组报告失败；新 modeling_join_world_space 面向显式稳定引用、世界坐标修正与来源消耗，输出结构与副作用不同。',
    ['complementary_retention'],
    '无批量分组 join 新动作；新 join 与批量分组/dry_run 语义不同，互补差异需保留。',
  ),
  'opt.help': M(
    [],
    'none',
    '旧 opt.help 经会话门由 Host 返回对象精简帮助；新动作无优化帮助。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无优化帮助新动作。',
  ),
  'route.audit_clash_all': M(
    [],
    'none',
    '旧 route.audit_clash_all 是后端精确路由，等价 asm_scan 扫描穿模/包含/间隙/浮块；新 modeling_evaluate 不覆盖装配扫描规则。',
    null,
    [],
    '无装配扫描新动作。',
  ),
  'route.fix_clash': M(
    ['modeling_boolean_add', 'modeling_boolean_cut'],
    'partial_or_composed',
    '旧 route.fix_clash 是后端精确路由，等价 asm_repair（规划/平移/布尔修复）；新动作只提供布尔步骤，无装配修复配方。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '仅布尔步骤部分重叠；路由修复规划仍需对照。',
  ),
  'route.fix_interference': M(
    [],
    'none',
    '旧 route.fix_interference 只生成修复计划（拒绝 plan_only=false），等价 asm_repair 计划分支；新动作无装配修复计划。',
    null,
    [],
    '无装配修复计划新动作。',
  ),
  'route.shape_solve': M(
    [],
    'none',
    '旧 route.shape_solve 是后端精确路由，等价 shapesolve_solve 的轮廓反演循环；新动作无求解内环。',
    null,
    ['legacy_review_contains_failures'],
    '无轮廓求解新动作。',
  ),
  'route.model_preflight': M(
    [],
    'none',
    '旧 route.model_preflight 是后端精确路由，等价 gate_preflight 汇总单位/对象/模块；新动作无预检。',
    null,
    [],
    '无预检新动作。',
  ),
  'route.model_checkpoint': M(
    [],
    'none',
    '旧 route.model_checkpoint 是后端精确路由，等价 gate_checkpoint 文件级快照；新内核作用域检查点不提供该公开动作。',
    null,
    [],
    '无文件快照新动作。',
  ),
  'route.model_deliver': M(
    [],
    'none',
    '旧 route.model_deliver 是后端精确路由，等价 gate_deliver（当前 K 未定义失败）；新动作无交付门。',
    null,
    ['legacy_review_contains_failures'],
    '无交付门新动作；旧路由缺陷保留。',
  ),
  'geometry.geo.mm2u': M(
    [],
    'none',
    '旧 mm2u 按场景单位比例把毫米换为场景单位；62 个新动作内部按毫米输入转换，但没有公开单位换算动作。',
    null,
    [],
    '无单位换算新动作。',
  ),
  'geometry.geo.u2mm': M(
    [],
    'none',
    '旧 u2mm 把场景单位换为毫米；新动作内部使用毫米但不暴露反向换算。',
    null,
    [],
    '无单位换算新动作。',
  ),
  'geometry.geo.principled': M(
    [],
    'none',
    '旧 principled 按节点类型检索材质 Principled BSDF；新动作无材质节点检索。',
    null,
    [],
    '无材质节点新动作。',
  ),
  'geometry.geo.mix_rgb': M(
    [],
    'none',
    '旧 mix_rgb 向节点树创建 RGBA 混色节点并写共享树；新动作无材质节点创建。',
    null,
    [],
    '无材质节点新动作。',
  ),
  'geometry.geo.apply_mods': M(
    ['modeling_modifier_bake', 'modeling_effect_bake'],
    'public_replacement_candidate',
    '旧 apply_mods 从求值对象生成新网格、清空整栈、替换基础数据并移除零用户旧网格；新 modeling_modifier_bake 与 modeling_effect_bake 只固化指定单条效果并保留无关栈项。',
    '语义差异：旧 apply_mods 一次固化整栈并替换基础网格；新 bake 只针对指定 modifier/effect 固化，保留其它栈项，输出结构与持久性不同。',
    ['whole_stack_vs_single_effect'],
    '新 bake 只固化单条效果，不等价于整栈固化；未对照整栈结果与旧网格清理副作用。',
  ),
  'geometry.geo.bevel': M(
    ['modeling_bevel_add', 'modeling_bevel_bake', 'modeling_effect_add'],
    'public_replacement_candidate',
    '旧 geo.bevel 添加按角度 Bevel 后 apply_mods 烘入整栈；新 modeling_bevel_add 支持 keep_live/bake 显式持久性，modeling_bevel_bake 直接倒角基础几何，modeling_effect_add 提供通用效果入口。',
    '互补保留：旧 geo.bevel 是立即烘焙路径且会固化已有整栈；新 modeling_bevel_add 保留 live 可调或显式 bake，modeling_bevel_bake 不添加栈项，立即与 live 输出结构/持久性不同。',
    ['complementary_retention'],
    '旧立即烘焙与 live 互补，不按重复删除；旧整栈固化副作用未在新动作中对照。',
  ),
  'geometry.geo.shade_auto': M(
    ['modeling_shade_auto'],
    'kernel_replacement_candidate',
    '旧 geo.shade_auto 写平滑面与角度锐边，设锐边失败时回退 EDGE_SPLIT 并固化整栈；新 modeling_shade_auto 按角度标锐边并设平滑着色，受检查点/回执约束。',
    null,
    [],
    'modeling_shade_auto 有隔离内核与真实 Blender 适配器测试，但旧 EDGE_SPLIT 回退分支未对照。',
  ),
  'geometry.geo.shade_flat': M(
    ['modeling_shade_flat'],
    'kernel_replacement_candidate',
    '旧 geo.shade_flat 关闭基础网格全部面平滑（共享数据同步受影响）；新 modeling_shade_flat 设置平面着色并复查求值结果。',
    null,
    [],
    'modeling_shade_flat 有隔离内核/适配器测试，但共享数据副作用未对照。',
  ),
  'geometry.geo.recalc_normals': M(
    ['modeling_normals_recalc'],
    'kernel_replacement_candidate',
    '旧 geo.recalc_normals 用 BMesh 重算法线写回原网格；新 modeling_normals_recalc 统一基础网格法线方向并走统一回执。',
    null,
    [],
    'modeling_normals_recalc 有隔离内核/适配器测试，但未对照旧法线输出。',
  ),
  'geometry.geo.mesh_stats': M(
    ['modeling_observe'],
    'partial_or_composed',
    '旧 geo.mesh_stats 读取基础网格顶点/面/非流形边/退化面；新 modeling_observe 提供基础/求值几何计数与覆盖，但不直接给非流形/退化明细。',
    null,
    [],
    '仅基础计数部分重叠；非流形边/退化面明细未对照。',
  ),
  'geometry.geo.collection': M(
    [],
    'none',
    '旧 geo.collection 查找或新建同名集合并链接到场景根集合；新动作无集合管理。',
    null,
    [],
    '无集合管理新动作。',
  ),
  'geometry.geo.own': M(
    [],
    'none',
    '旧 geo.own 解除对象其他集合链接、链接目标集合并可写 dsh.owner；新动作无集合归属/owner 管理。',
    null,
    [],
    '无归属管理新动作。',
  ),
  'geometry.geo.assign': M(
    [],
    'none',
    '旧 geo.assign 查找/新建占位材质并替换或追加首槽；新动作无材质指派。',
    null,
    [],
    '无材质指派新动作。',
  ),
  'geometry.geo.assign_all': M(
    [],
    'none',
    '旧 geo.assign_all 逐对象 assign 可能经共享网格影响其他对象；新动作无材质指派。',
    null,
    [],
    '无材质指派新动作。',
  ),
  'geometry.geo.solid': M(
    [
      'modeling_box_create',
      'modeling_cylinder_create',
      'modeling_prism_create',
      'modeling_loft_create',
      'modeling_stack_create',
    ],
    'partial_or_composed',
    '旧 geo.solid 将输入 BMesh 转网格、创建对象并归入集合、可选立即倒角和平滑；新动作按参数创建特定基体，不接收 BMesh 输入。',
    null,
    [],
    '低层 BMesh 转对象 helper 无直接新动作；新基体仅部分覆盖输出创建。',
  ),
  'geometry.geo.box': M(
    ['modeling_box_create'],
    'public_replacement_candidate',
    '旧 geo.box 用三轴区间变形单位立方体并经 solid 创建对象、可选固化倒角；新 modeling_box_create 按毫米尺寸与中心位置创建独立长方体并返回对象/网格引用（公开接线、需显式 bake 与开关/证据门控）。',
    '语义差异：旧 box 接受轴区间并可选固化倒角；新 modeling_box_create 接受毫米长宽高与中心，只创建独立基体并返回稳定引用，不含倒角。',
    [],
    '新 box_create 参数/倒角语义与旧 box 不同，未做旧结果对照与调用者迁移。',
  ),
  'geometry.geo.cyl': M(
    ['modeling_cylinder_create'],
    'kernel_replacement_candidate',
    '旧 geo.cyl 按端点和两端半径生成圆柱/圆台并烘入顶点后交给 solid；新 modeling_cylinder_create 按毫米端点与半径创建圆柱/圆台并返回稳定引用。',
    null,
    [],
    'modeling_cylinder_create 有隔离内核/真实 Blender 适配器测试，但旧可选倒角/平滑未覆盖。',
  ),
  'geometry.geo.tube': M(
    [
      'modeling_boolean_add',
      'modeling_boolean_cut',
      'modeling_cylinder_create',
      'modeling_hole_cut',
    ],
    'partial_or_composed',
    '旧 geo.tube 创建内外圆柱、差集形成管壁并删内部切具、可选倒角/平滑；新动作可组合圆柱与布尔/切孔，但没有单一管壁动作。',
    null,
    [],
    '无管壁新动作；组合路径的切具消费/可选倒角未对照。',
  ),
  'geometry.geo.prism': M(
    ['modeling_prism_create'],
    'kernel_replacement_candidate',
    '旧 geo.prism 沿指定轴挤出平面截面并经 solid 创建实体；新 modeling_prism_create 沿轴在两个毫米位置拉伸二维轮廓。',
    null,
    [],
    'modeling_prism_create 有隔离内核/适配器测试，但未对照旧挤出结果。',
  ),
  'geometry.geo.loft': M(
    ['modeling_loft_create'],
    'kernel_replacement_candidate',
    '旧 geo.loft 连接等点数截面环、可封端并经 solid 创建单网格对象；新 modeling_loft_create 在等点数三维截面间放样，坐标为毫米。',
    null,
    [],
    'modeling_loft_create 有隔离内核/适配器测试，但未对照旧 loft 输出。',
  ),
  'geometry.geo.stack': M(
    ['modeling_stack_create'],
    'kernel_replacement_candidate',
    '旧 geo.stack 把轴向位置与平面点列转三维环再调 loft 创建实体；新 modeling_stack_create 沿轴叠放多个位置和等点数轮廓。',
    null,
    [],
    'modeling_stack_create 有隔离内核/适配器测试，但未对照旧 stack 输出。',
  ),
  'geometry.geo.boolean': M(
    ['modeling_boolean_add', 'modeling_boolean_cut'],
    'public_replacement_candidate',
    '旧 geo.boolean 对目标整栈求值并固化、默认删切具、失败可能已改场景；新 modeling_boolean_add 声明引用切割体布尔效果并默认保留输入，modeling_boolean_cut 立即执行并保留切割对象。',
    '互补保留：旧 geo.boolean 是立即固化并默认删除切具的旧路径（失败可能已改场景）；新 modeling_boolean_add 保留可调布尔并默认保留切割体、consume_cutter 需检查点，modeling_boolean_cut 立即执行但保留切具，持久性与切具处理不同。',
    ['complementary_retention'],
    '旧立即固化/切具删除语义与新 live/保留输入不同；旧失败可能已改场景的副作用未对照，互补保留。',
  ),
  'geometry.geo.hole_cut': M(
    ['modeling_hole_cut'],
    'kernel_replacement_candidate',
    '旧 geo.hole_cut 创建圆柱切具、合并/删除临时件后由 boolean 差集消费并固化目标；新 modeling_hole_cut 按中心/轴/半径/长度切孔并走统一回执。',
    null,
    [],
    'modeling_hole_cut 有隔离内核/适配器测试，但未对照旧合并/固化结果。',
  ),
  'geometry.geo.slots_cut': M(
    ['modeling_slots_cut'],
    'kernel_replacement_candidate',
    '旧 geo.slots_cut 创建盒形切具合成一件、差集后默认删切具并固化目标整栈；新 modeling_slots_cut 按每槽 XYZ 三对毫米范围切槽。',
    null,
    [],
    'modeling_slots_cut 有隔离内核/适配器测试，但旧切具删除/整栈固化副作用未对照。',
  ),
  'geometry.geo.mirror': M(
    ['modeling_mirror_create', 'modeling_effect_add'],
    'kernel_replacement_candidate',
    '旧 geo.mirror 复制基础网格在局部轴反射并翻面、新建独立对象并尝试复制 owner（不复制世界矩阵/修改器）；新 modeling_mirror_create 生成独立镜像对象保留原对象，modeling_effect_add 提供 live Mirror 效果。',
    '互补保留：旧 geo.mirror 输出独立镜像对象（复制基础网格、不复制世界矩阵/修改器）；新 live Mirror 效果保留单对象可调栈，modeling_mirror_create 生成独立对象，输出结构与持久性不同。',
    ['complementary_retention'],
    '独立对象镜像与 live 镜像互补；旧世界矩阵差异未对照。',
  ),
  'geometry.geo.linear_array': M(
    ['modeling_array_create', 'modeling_effect_add'],
    'kernel_replacement_candidate',
    '旧 geo.linear_array count 含原件、每副本独立网格并按平移左乘原世界矩阵；新 modeling_array_create 按毫米偏移生成独立阵列对象，modeling_effect_add 提供 live Array 效果。',
    '互补保留：旧 linear_array 输出多个独立网格对象（count 含原件）；新 live Array 保留单对象可调栈，modeling_array_create 生成独立对象，输出结构与持久性不同。',
    ['complementary_retention'],
    '独立对象阵列与 live 阵列互补；旧世界矩阵语义未对照。',
  ),
  'geometry.geo.join': M(
    ['modeling_join_world_space'],
    'public_replacement_candidate',
    '旧 geo.join 直接拼接局部网格、不乘世界矩阵（历史黄金记录 legacy_join_discards_world_transform）；c803649 起旧 geo.join 已修正为世界坐标合并并重置矩阵，新 modeling_join_world_space 同样保留世界变换并要求显式消耗来源。',
    '语义修正（breaking）：历史旧 join 丢弃世界变换仅拼局部坐标；现 geo.join 与 modeling_join_world_space 均以世界坐标合并，新动作要求显式 consume_sources 并提供稳定引用/tombstone。',
    [],
    '旧 join 已修正且新动作公开接线；仍缺六项验收对照、调用者迁移与用户批准/双人复核（breaking 影响需逐项记录）。',
  ),
  'geometry.geo.clear_scene': M(
    [],
    'none',
    '旧 geo.clear_scene 按名称前缀遍历删对象（未检查类型/集合/归属）；新动作无按前缀清场。',
    null,
    [],
    '无清场新动作；旧实现保留。',
  ),
  'geometry.geo.tri_count': M(
    ['modeling_observe'],
    'partial_or_composed',
    '旧 geo.tri_count 按基础多边形累加顶点数减二；新 modeling_observe 的基础观察提供三角面等计数（按对象而非全场景遍历）。',
    null,
    [],
    '仅单对象计数部分重叠；全场景遍历语义未对照。',
  ),
  'geometry.geo.bbox_all': M(
    ['modeling_observe'],
    'partial_or_composed',
    '旧 geo.bbox_all 更新视图层并汇总对象世界包围盒（默认毫米）；新 modeling_observe 提供单对象世界包围盒与计数。',
    null,
    [],
    '仅单对象包围盒部分重叠；多对象汇总/视图层更新未覆盖。',
  ),
  'geometry.geo.quick_views': M(
    [],
    'none',
    '旧 geo.quick_views 创建临时相机输出 PNG（finally 仅恢复部分设置）；新动作无快速视图渲染。',
    null,
    [],
    '无快速视图新动作。',
  ),
  'geometry.geo.help': M(
    [],
    'none',
    '旧 geo.help 构造几何帮助含各层函数名/用法；新动作无几何帮助，目录发现已有建模目录与可用性测试。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无几何帮助新动作。',
  ),
  'geometry.geo.selftest': M(
    [],
    'none',
    '旧 geo.selftest 临时改场景单位、创建测试件并调用切割/合并后清理；新动作无几何自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'geometry.geo.get': M(
    [],
    'none',
    '旧 geo.get 是 extra 查询函数，按名返回 OPS 内函数或空值（不推断同名 plan op）；新动作无此查询入口。',
    null,
    [],
    '无查询函数新动作。',
  ),
  'geometry.geo.help_text': M(
    [],
    'none',
    '旧 geo.help_text 是 extra 直接引用 geo_help，与 help 共用实现；新动作无对应帮助文本入口。',
    null,
    ['help_actual_smoke_missing_8_9'],
    '无帮助文本新动作。',
  ),
  'assembly.clearance.pairwise_clearance': M(
    [],
    'none',
    '旧 pairwise_clearance 从两组对象求值三角面建 BVH 采样间隙/检查交叠（gap_m）；新 modeling_evaluate 不提供成对间隙/交叠规则。',
    null,
    [],
    '无成对间隙新动作。',
  ),
  'assembly.assembly.fix_interference': M(
    [],
    'none',
    '旧 fix_interference 只生成修复计划（拒绝 plan_only=false），等价 asm_repair 计划分支；新动作无装配修复计划。',
    null,
    [],
    '无装配修复计划新动作。',
  ),
  'workflow.contract.fingerprint': M(
    ['modeling_observe'],
    'partial_or_composed',
    '旧 contract.fingerprint 统计基础顶点/面数/世界包围盒生成轻量摘要；新 modeling_observe 提供几何观察摘要，但不写入契约指纹存储。',
    null,
    [],
    '仅几何观察部分相似，契约指纹语义未覆盖。',
  ),
  'workflow.contract.selftest': M(
    [],
    'none',
    '旧 contract.selftest 重置契约、建临时立方体/登记/再重置并清理；新动作无契约自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'workflow.plan.selftest': M(
    [],
    'none',
    '旧 plan.selftest 调 status/diag/graph 检查回执类型（不调 build）；新动作无计划自检。',
    null,
    ['selftest_helper'],
    '自检辅助项，无替代目标。',
  ),
  'geometry.blockout._add_bevel': M(
    ['modeling_bevel_add', 'modeling_effect_add'],
    'public_replacement_candidate',
    '旧 _add_bevel 是白模私有函数：正宽度在对象上保留 live Bevel，非正宽度不添加（1.2 bevel.live 对照直接调用）；新 modeling_bevel_add 添加可调倒角（公开接线），modeling_effect_add 提供通用效果入口。',
    '互补保留：旧 _add_bevel 是白模私有 helper，只在正宽度时保留 live Bevel 且不产生统一回执/稳定引用；新 modeling_bevel_add 走公开动作、返回 modifier 引用与统一回执，并可显式选择 bake。',
    ['complementary_retention'],
    '旧私有 helper 不产生公开回执/引用；新公开 bevel_add 的等价结果与旧 1.2 黄金对照未完成，互补保留。',
  ),
  'geometry.blockout._mirror_object': M(
    ['modeling_mirror_create', 'modeling_effect_add'],
    'kernel_replacement_candidate',
    '旧 _mirror_object 是白模私有函数：复制基础网格局部 X 反射翻面、新对象矩阵 S @ matrix_world @ S，调用方另加倒角；新 modeling_mirror_create 生成独立镜像对象，modeling_effect_add 提供 live Mirror。',
    '互补保留：旧 _mirror_object 是白模私有 helper，固定局部 X 反射并复制世界矩阵对称；新独立镜像对象/live Mirror 动作作用域与持久性不同。',
    ['complementary_retention'],
    '旧私有 helper 无统一回执；新镜像动作的矩阵对称语义未对照。',
  ),
  'geometry.surface.surface_spec_normalize': M(
    ['modeling_surface_spec_normalize'],
    'kernel_replacement_candidate',
    '旧模块函数 surface_spec_normalize 校验并归一化毫米规格/控制点/离散参数；新 modeling_surface_spec_normalize 纯计算适配器输出规范与 spec_hash，不创建对象。',
    null,
    [],
    '纯计算隔离适配器单测对照旧数值夹具，但无调用者迁移与批准。',
  ),
  'geometry.surface.surface_mesh_data': M(
    ['modeling_surface_mesh_data'],
    'kernel_replacement_candidate',
    '旧模块函数 surface_mesh_data 按规格算内存顶点/面索引/统计；新 modeling_surface_mesh_data 纯计算适配器输出同类内存网格数据与内容寻址产物。',
    null,
    [],
    '纯计算隔离适配器单测对照旧数值夹具，但无调用者迁移与批准。',
  ),
  'assembly.assembly.asm_export': M(
    [],
    'none',
    '旧 asm_export 是 extra API 入口，等价 plan.asm_export 导出 GLB/FBX/OBJ 并写清单/账本；新动作无装配导出。',
    null,
    [],
    '无装配导出新动作。',
  ),
  'assembly.assembly.audit_clash_all': M(
    [],
    'none',
    '旧 audit_clash_all 是 extra API 入口，等价 plan.asm_scan 扫描穿模/包含/间隙/浮块；新 modeling_evaluate 不覆盖装配扫描规则。',
    null,
    [],
    '无装配扫描新动作。',
  ),
  'assembly.assembly.merge_gate': M(
    [],
    'none',
    '旧 merge_gate 是 extra API 入口，等价 plan.asm_gate 综合网格/朝向/干涉/浮块/接口给装配三态；新 modeling_evaluate 不含装配接口量测。',
    null,
    [],
    '无装配门新动作。',
  ),
  'assembly.assembly.fix_clash': M(
    ['modeling_boolean_add', 'modeling_boolean_cut'],
    'partial_or_composed',
    '旧 fix_clash 是 extra API 入口，等价 plan.asm_repair 的规划/平移/布尔修复；新动作只提供布尔步骤，无装配修复配方。',
    null,
    ['recipe_production_caller_binding_missing_8_8'],
    '仅布尔步骤部分重叠；装配修复规划仍需对照。',
  ),
}

/* --------------------------------------------------- source parsing */

function parseTuple(text, name) {
  const match = new RegExp(name + '\\s*=\\s*\\(([\\s\\S]*?)\\)').exec(text)
  if (!match) return []
  return [...match[1].matchAll(/"([^"]+)"/g)].map((row) => row[1])
}
function parseTaskHandlerKeys(text) {
  return [...text.matchAll(/^\s{2}(modeling_task_[a-z]+)\s*:/gm)].map((row) => row[1])
}
function parseModelingEnum(text) {
  const match = /export const MODELING_ACTION_ENUM = \[([\s\S]*?)\]/.exec(text)
  if (!match) return []
  return [...match[1].matchAll(/'([^']+)'/g)].map((row) => row[1])
}
function parseRegistryModelingActions(text) {
  const start = text.indexOf('MODELING_ACTIONS = {')
  if (start < 0) return []
  const body = text.slice(start)
  return [...body.matchAll(/^ {4}"(modeling_[a-z0-9_]+)": \{/gm)].map((row) => row[1])
}
function parsePlanCatalog(text) {
  const families = new Map()
  for (const match of text.matchAll(/f: '([^']+)',[\s\S]*?ops: \[([^\]]*)\]/g)) {
    const ops = new Set([...match[2].matchAll(/'([^']+)'/g)].map((row) => row[1]))
    const existing = families.get(match[1])
    families.set(match[1], existing ? new Set([...existing, ...ops]) : ops)
  }
  return families
}
function parseQuotedList(text, pattern) {
  const match = pattern.exec(text || '')
  if (!match) return null
  const items = match[1].trim().replace(/,$/, '').split(',')
  const names = items.map((item) => /^(["'])([a-z0-9_]+)\1$/.exec(item.trim())?.[2])
  return names.every(Boolean) && new Set(names).size === names.length ? names : null
}
function parsePythonRecipeMap(text, pattern = /^_RECIPES = \{([\s\S]*?)\n\}/m) {
  const match = pattern.exec(text || '')
  if (!match) return null
  const map = {}
  for (const line of match[1].trim().split('\n')) {
    const row = /^"([a-z0-9_]+)": \("([a-z_.]+)", "([a-z_]+)"\),$/.exec(line.trim())
    if (!row || Object.hasOwn(map, row[1])) return null
    map[row[1]] = row[2] + '.' + row[3]
  }
  return map
}

const hasAll = (text, ...markers) => markers.every((marker) => Boolean(text?.includes(marker)))

// Verify the selected implementation, including shape's delegation and both repair keys.
function generatorAdapter(source, name) {
  const py = (file) => source[PY_RUNTIME + file] || ''
  const canonical = name.replace(/^shape_/, 'vehicle_')
  const [family, op] = canonical.split('_')
  if (family === 'surface') {
    return (
      hasAll(
        source[FILES.recipeEntry],
        'if op == "surface_loft":',
        'from .surface import loft',
        'raw = loft(data, lambda: _call_actual_api(address, api_op, data))',
      ) &&
      hasAll(py('geometry/surface/api.py'), '"ops": {"loft": surface_loft,') &&
      hasAll(
        py('modeling/recipes/surface.py'),
        'OP = "surface_loft"',
        'common.normalize_context(common.active_context())',
        'raw = invoke()',
        'return common.success(OP,',
      )
    )
  }
  if (family === 'asm' || family === 'fix') {
    const dispatch = py('assembly/assembly/dispatch.py')
    return (
      (family !== 'fix' ||
        hasAll(
          dispatch,
          '"fix_clash": "repair"',
          '"fix_clash": asm_repair',
          'key = _ALIASES.get(name, name)',
        )) &&
      hasAll(
        dispatch,
        '"repair": asm_repair',
        'fn = _OPS.get(key)',
        '"dispatch": _asm_dispatch, **_OPS',
      ) &&
      hasAll(py('assembly/assembly/repair.py'), '@_recipe_repair.protected\ndef asm_repair(') &&
      hasAll(
        py('modeling/recipes/repair.py'),
        'def protected(fn):',
        'context = common.active_context()',
        'repair = _Repair(context)',
        'repair.finish(json.loads(fn(*args, **kwargs)))',
      )
    )
  }
  if (name !== canonical) {
    const shape = py('geometry/shapegen.py')
    const body = shape.split(`def ${name}(**kw):`)[1]?.split('\ndef ')[0]
    if (
      !hasAll(body, 'api = _api("assembly.vehicle")', `out = api("${op}", kw)`) ||
      !hasAll(shape, '"dispatch": shape_dispatch', 'fn = ops.get(str(op))', 'return fn(**kw)') ||
      !hasAll(
        shape.split('def shape_dispatch(')[1]?.split('fn = ops.get(str(op))')[0],
        `"${op}": ${name}`,
      )
    )
      return false
  }
  const human = family === 'human'
  const fn = name === 'human_head' ? 'head_base' : canonical
  const api = py(human ? 'assembly/human.py' : 'assembly/vehicle/api.py')
  const dispatch = api.split(`def ${family}_dispatch(`)[1]?.split('fn = ops.get(str(op))')[0]
  if (
    !hasAll(api, `"dispatch": ${family}_dispatch`, 'fn = ops.get(str(op))', 'return fn(**kw)') ||
    !hasAll(dispatch, `"${op}": ${fn}`)
  )
    return false
  const implementation = human ? api : py(`assembly/vehicle/${op === 'regions' ? 'panels' : op}.py`)
  if (op === 'panels') {
    return (
      hasAll(
        implementation,
        'if _recipe.active_context() is not None:',
        'return _dump(_cuts.cut(ob, slots=slots, separate=separate,',
      ) &&
      hasAll(
        py('modeling/recipes/cuts.py'),
        'common.normalize_context(common.active_context())',
        'op = "vehicle_panels" if cutter is None else "asm_repair"',
        'return _publish(ob, original, bm, separate, context, op, domain or {})',
      )
    )
  }
  return (
    hasAll(implementation, `@_generators.generator("${canonical}")\ndef ${fn}(`) &&
    hasAll(
      py('modeling/recipes/generators.py'),
      'def generator(op):',
      'context = common.active_context()',
      'batch = GeneratorBatch(context)',
      'batch.receipt(op, domain)',
    )
  )
}

// Blender's factory test builds six names in a prefix loop. A bare mention is not evidence.
function factoryTest(text, name) {
  const assembly = name === 'asm_repair' || name === 'fix_clash'
  const test = assembly
    ? 'test_protected_assembly_preview_and_translation'
    : name === 'surface_loft'
      ? 'test_surface_loft_preserves_spec_metadata_and_compensates'
      : 'test_generated_model_entry_and_shape_delegation'
  const body = text?.split(`def ${test}():`)[1]?.split(/\n(?:def |if __name__)/)[0]
  if (!text?.split('if __name__ == "__main__":')[1]?.includes(`\n    ${test}()`)) return false
  if (assembly)
    return hasAll(
      body,
      'for op in ("asm_repair", "fix_clash"):',
      'changed = entry.execute(op, dict(args, dry_run=False), ctx())',
      'expect_ok(changed, op, "bake")',
    )
  if (name === 'surface_loft')
    return hasAll(
      body,
      'receipt = entry.execute("surface_loft", args, ctx())',
      'expect_ok(receipt, "surface_loft", "bake")',
    )
  const op = name.split('_')[1]
  const result = { loft: 'initial', panels: 'result', regions: 'parts' }[op]
  if (result)
    return hasAll(
      body,
      'for prefix in ("vehicle", "shape"):',
      `${op} = prefix + "_${op}"`,
      `${result} = entry.execute(${op},`,
      `expect_ok(${result}, ${op}, "${op === 'panels' ? 'bake' : 'keep_live'}")`,
    )
  return hasAll(
    body,
    'for op, persistence in (',
    `("${name}", "${name === 'human_head' ? 'keep_live' : 'bake'}")`,
    'expect_ok(entry.execute(op, {"markers": False}, ctx()), op, persistence)',
  )
}

function inspectGenerators(source, publicNames, chainVerified, problems) {
  const gateway =
    parseQuotedList(
      source[FILES.recipeDispatcherRecipe],
      /^const protectedRecipes = \[\s*\.\.\.LOCKED_RECIPES,([\s\S]*?)\]/m,
    ) || []
  const receipt =
    /^export const GENERATOR_PERSISTENCE = \{([\s\S]*?)\n\} as const/m
      .exec(source[FILES.recipeReceipt])?.[1]
      .trim()
      .split('\n')
      .map((line) => line.trim()) || []
  const entry =
    parsePythonRecipeMap(source[FILES.recipeEntry], /^_GENERATORS = \{([\s\S]*?)\n\}/m) || {}
  const liveOps = parseQuotedList(
    source[FILES.recipeEntry],
    /_WRITE_PERSISTENCE\[_name\] = \(\("bake", "keep_live"\) if _canonical in \(([^)]*)\) else \("bake",\)\)/,
  )
  const transportTest = source[FILES.recipeTransportTest]
  const plans = parseQuotedList(transportTest, /^const GENERATORS = \[([\s\S]*?)\]/m) || []
  const transport = transportTest
    ?.split(
      "it('protects the generator and repair names on the same exclusive route', async () => {",
    )[1]
    ?.split('\n  })')[0]
  const identityTest = source[FILES.recipeUnitTest]
  const identity = identityTest
    ?.split('def test_modeling_recipe_inputs_cannot_supply_trust_or_run_without_scope(name):')[1]
    ?.split('\ndef ')[0]
  const identities =
    parseQuotedList(
      identityTest,
      /@pytest\.mark\.parametrize\("name", \[([^\]]*)\]\)\s*def test_modeling_recipe_inputs_cannot_supply_trust_or_run_without_scope\(name\):/,
    ) || []
  let routes = []
  try {
    routes = JSON.parse(source[FILES.dispatchSource]).routes.filter((row) => row.op === 'fix_clash')
  } catch {
    // Missing or malformed dispatch data cannot establish the backend alias.
  }
  for (const [key, keys] of Object.entries({
    protectedRecipes: gateway,
    GENERATOR_PERSISTENCE: receipt.map((line) => line.split(':')[0]),
    _GENERATORS: Object.keys(entry),
  })) {
    if (JSON.stringify(keys) !== JSON.stringify(GENERATOR_NAMES))
      problems.push(`${key}: protected names drifted`)
  }
  return GENERATOR_NAMES.map((name) => {
    const alias = name === 'fix_clash'
    const live = [
      'vehicle_loft',
      'vehicle_regions',
      'shape_loft',
      'shape_regions',
      'human_head',
    ].includes(name)
    const policy = `${name}: [${live ? "'keep_live', " : ''}'bake'],`
    const exposed = alias
      ? publicNames.includes('asm_repair') &&
        !publicNames.includes(name) &&
        routes.length === 1 &&
        routes[0].kind === 'dispatch' &&
        routes[0].match === 'exact' &&
        routes[0].addr === 'assembly.assembly' &&
        routes[0].sub === 'repair'
      : publicNames.includes(name)
    const hostLocked =
      exposed &&
      gateway.includes(name) &&
      receipt.includes(policy) &&
      receipt.filter((row) => row.startsWith(name + ':')).length === 1
    const entryLocked =
      entry[name] === GENERATOR_APIS[name] &&
      liveOps?.includes(name.replace(/^shape_/, 'vehicle_')) === live &&
      generatorAdapter(source, name)
    const tests = []
    const invoked = alias
      ? hasAll(
          transport,
          "parameters.properties.op.enum).not.toContain('fix_clash')",
          'surface.recipe!.invoke(',
          "{ op: 'fix_clash', input: { dry_run: false }, session_id: SESSION_ID }",
          "expect(receiptOf(asRecord(alias))).toMatchObject({ ok: true, committed: true, op: 'fix_clash' })",
          "expect(recipePayloadOf(gateway.actCalls.at(-1)!.code).recipe).toBe('fix_clash')",
        )
      : plans.includes(name) &&
        hasAll(
          transport,
          'for (const name of GENERATORS)',
          "surface.run('blender_op', recipeArgs(name, input), execMain())",
          'expect(receiptOf(out)).toMatchObject({ ok: true, committed: true, op: name })',
          'expect(recipePayloadOf(gateway.actCalls.at(-1)!.code)).toEqual({ recipe: name, input })',
        )
    if (invoked) tests.push(FILES.recipeTransportTest)
    if (
      identities.includes(name) &&
      hasAll(
        identity,
        'missing = entry.execute(name, {}, None)',
        'assert missing["failure"]["code"] == "caller_identity_required"',
        'denied = entry.execute(name, {"args": {"caller": "forged"}}, write_context())',
        'assert denied["failure"] == {"code": "invalid_params"',
      )
    )
      tests.push(FILES.recipeUnitTest)
    if (factoryTest(source[FILES.recipeEntryTest], name)) tests.push(FILES.recipeEntryTest)
    if (!hostLocked)
      problems.push(name + ': plan/alias, Host persistence or Gateway binding missing')
    if (!entryLocked) problems.push(name + ': fixed Python entry or adapter missing')
    if (tests.length !== 3)
      problems.push(name + ': missing transport, identity or factory test reference')
    return {
      name,
      legacy_id: (alias ? 'route.' : 'plan.') + name,
      host_locked: hostLocked,
      entry_api: GENERATOR_APIS[name],
      entry_locked: entryLocked,
      bound: chainVerified && hostLocked && entryLocked && tests.length === 3,
      runtime_executed: false,
      tests,
    }
  })
}
function readRecipeBindingTexts() {
  const files = [
    ...new Set([
      ...RECIPE_BINDING_LINK_SPECS.map((spec) => spec.file),
      ...RECIPE_BINDING_TEST_FILES,
      FILES.recipeUnitTest,
      FILES.toolSurface,
      FILES.dispatchSource,
      ...GENERATOR_FILES,
    ]),
  ]
  const texts = {}
  for (const file of files) if (fs.existsSync(abs(file))) texts[file] = readText(file)
  return texts
}
/** Static per-link and per-name check of the real recipe production binding chain. */
export function inspectRecipeProductionBinding(texts = {}) {
  const source = {}
  for (const [file, text] of Object.entries(texts || {})) {
    if (typeof text === 'string')
      source[file] = text.replace(/\r\n/g, '\n').replace(/^[ \t]*(?:#|\/\/).*$/gm, '')
  }
  const problems = []
  const chain = []
  for (const spec of RECIPE_BINDING_LINK_SPECS) {
    const text = typeof source[spec.file] === 'string' ? source[spec.file] : null
    let verified = text !== null
    if (text === null) problems.push(spec.link + ': missing file ' + spec.file)
    for (const marker of spec.markers) {
      if (text === null || !text.includes(marker)) {
        verified = false
        problems.push(spec.link + ': ' + spec.file + ' missing marker ' + marker)
      }
    }
    if (verified && typeof spec.extra === 'function') {
      const extra = spec.extra(text)
      if (extra !== true) {
        verified = false
        problems.push(spec.link + ': ' + extra)
      }
    }
    chain.push({ link: spec.link, file: spec.file, verified, markers: [...spec.markers] })
  }
  const chainVerified = chain.every((row) => row.verified)
  const hostText =
    typeof source[FILES.recipeTransport] === 'string' ? source[FILES.recipeTransport] : ''
  const gatewayText =
    typeof source[FILES.recipeDispatcherRecipe] === 'string'
      ? source[FILES.recipeDispatcherRecipe]
      : ''
  const entryText = typeof source[FILES.recipeEntry] === 'string' ? source[FILES.recipeEntry] : ''
  const hostNames = parseQuotedList(hostText, /export const RECIPE_NAMES = \[([\s\S]*?)\]/)
  const gatewayNames = parseQuotedList(gatewayText, /export const LOCKED_RECIPES = \[([\s\S]*?)\]/)
  const pythonLocked = parseQuotedList(entryText, /LOCKED_RECIPES = \(([\s\S]*?)\)/)
  const pythonMap = parsePythonRecipeMap(entryText)
  const publicNames =
    parseQuotedList(
      source[FILES.toolSurface],
      /^export const TOOL_OP_PLAN_OPS: readonly string\[\] = \[([\s\S]*?)\]/m,
    ) || []
  const names = LOCKED_RECIPE_NAMES.map((name) => {
    const tests = RECIPE_BINDING_TEST_FILES.filter((file) =>
      source[file]?.includes(file.endsWith('.py') ? `"${name}"` : `'${name}'`),
    )
    const testsOk = RECIPE_BINDING_TEST_FILES.every((file) => tests.includes(file))
    if (!testsOk)
      problems.push('test evidence for ' + name + ' must appear in all three recipe test files')
    const hostLocked = Boolean(
      hostNames?.includes(name) && gatewayNames?.includes(name) && publicNames.includes(name),
    )
    const entryLocked = Boolean(
      pythonLocked &&
      pythonMap &&
      pythonLocked.includes(name) &&
      pythonMap[name] === RECIPE_BINDING_ENTRY_APIS[name],
    )
    return {
      name,
      legacy_id: RECIPE_BINDING_LEGACY_IDS[name],
      host_locked: hostLocked,
      entry_api: RECIPE_BINDING_ENTRY_APIS[name],
      entry_locked: entryLocked,
      bound: chainVerified && hostLocked && entryLocked && testsOk,
      runtime_executed: false,
      tests,
    }
  })
  for (const row of names)
    if (!row.host_locked) problems.push(row.name + ': missing protected public plan')
  names.push(...inspectGenerators(source, publicNames, chainVerified, problems))
  const verified = problems.length === 0 && chainVerified && names.every((row) => row.bound)
  return {
    verified,
    evidence_kind: 'static_wiring_with_test_references',
    runtime_executed: false,
    chain,
    names,
    problems,
  }
}
function behaviorTestFiles() {
  const files = []
  const walk = (dir) => {
    if (!fs.existsSync(abs(dir))) return
    for (const entry of fs.readdirSync(abs(dir), { withFileTypes: true })) {
      const relative = dir + '/' + entry.name
      if (entry.isDirectory()) walk(relative)
      else if (/\.(py|ts|mjs)$/.test(entry.name) && !AUDIT_TEST_FILES.has(relative))
        files.push(relative)
    }
  }
  for (const root of EVIDENCE_TEST_ROOTS) walk(root)
  return files.sort()
}

/* --------------------------------------------------- audit builder */

export function computeAudit(recipeTexts = readRecipeBindingTexts()) {
  const inventory = readJson(FILES.inventory)
  const ledger = readJson(FILES.ledger)
  const declarations = readJson(FILES.declarations)
  const toolSurface = readText(FILES.toolSurface)
  const registryPy = readText(FILES.registryPy)
  const catalogData = readText(FILES.catalogData)
  const ops = readJson(FILES.ops)
  const dispatchSource = readJson(FILES.dispatchSource)
  const dispatchPy = readText(FILES.dispatchPy)
  const taskActions = readText(FILES.taskActions)
  const pureTransport = readText(FILES.pureTransport)
  const hostCompute = readText(FILES.hostCompute)
  const pureHostWired =
    pureTransport.includes(
      "descriptor.owner === 'C' && descriptor.tier === 'pure-compute' && descriptor.effect === 'read'",
    ) && hostCompute.includes('export async function runPureCompute')
  const recipesInit = readText(FILES.recipesInit)
  const recipeAdapterPresent =
    recipesInit.includes('OP_BLOCKOUT') &&
    recipesInit.includes('OP_REVOLVE') &&
    recipesInit.includes('OP_PLAN_BUILD')
  const recipeTestsPresent =
    fs.existsSync(abs(FILES.recipeIntegrationTest)) && fs.existsSync(abs(FILES.recipeUnitTest))
  const recipeProductionBinding = inspectRecipeProductionBinding(recipeTexts)
  const recipeProductionBindingPresent = recipeProductionBinding.verified
  const recipeById = new Map(recipeProductionBinding.names.map((row) => [row.legacy_id, row]))
  // The backend alias reaches an additional Python API key, never a public plan.fix_clash.
  const alias = recipeById.get('route.fix_clash')
  recipeById.set(alias.entry_api, alias)
  const catalogUsabilityPresent = fs.existsSync(abs(FILES.catalogUsabilityTest))
  const helpSmokePresent = fs.existsSync(abs(FILES.catalogHelpSmoke))
  const productionGaps = {
    recipe_adapter_present: recipeAdapterPresent,
    recipe_tests_present: recipeTestsPresent,
    recipe_production_caller_binding_present: recipeProductionBindingPresent,
    recipe_production_caller_binding_missing:
      recipeAdapterPresent && recipeTestsPresent && !recipeProductionBindingPresent,
    recipe_production_binding: recipeProductionBinding,
    catalog_usability_test_present: catalogUsabilityPresent,
    catalog_help_smoke_present: helpSmokePresent,
    help_actual_smoke_missing: catalogUsabilityPresent && !helpSmokePresent,
  }

  const declaredOps = declarations.actions.map((action) => action.op)
  const generatedEnum = parseModelingEnum(toolSurface)
  const registryActions = parseRegistryModelingActions(registryPy)
  const dispatchImplemented = new Set(parseTuple(dispatchPy, 'IMPLEMENTED_ACTIONS'))
  const taskHandlers = new Set(parseTaskHandlerKeys(taskActions))
  const planCatalog = parsePlanCatalog(catalogData)
  const opsList = ops.ops
  const opsFullNames = new Set(opsList.map((row) => row.full_name))
  const opsAddressPairs = new Set(opsList.map((row) => row.address + '#' + row.op))
  const routeOps = new Set((dispatchSource.routes || []).map((row) => row.op).filter(Boolean))
  const testFiles = behaviorTestFiles()
  const testTexts = new Map(testFiles.map((file) => [file, readText(file)]))

  const modelingPyFiles = []
  const walkPy = (dir) => {
    for (const entry of fs.readdirSync(abs(dir), { withFileTypes: true })) {
      const relative = dir + '/' + entry.name
      if (entry.isDirectory()) walkPy(relative)
      else if (entry.name.endsWith('.py')) modelingPyFiles.push(relative)
    }
  }
  walkPy('blender/python/dsh_blender_runtime/modeling')
  const pyTexts = new Map(modelingPyFiles.map((file) => [file, readText(file)]))

  const actionCatalog = declarations.actions.map((action) => {
    const op = action.op
    let wiring
    let wiredPublic
    let implementation
    if (action.owner === 'H' && action.tier === 'host-local') {
      wiring = taskHandlers.has(op) ? 'public_host_action' : 'host_action_unregistered'
      wiredPublic = taskHandlers.has(op)
      implementation = ['src/modeling/tasks/actions.ts', 'src/modeling/operators/descriptors.ts']
    } else if (action.owner === 'P' && action.tier === 'blender-session') {
      if (dispatchImplemented.has(op)) {
        wiring = 'public_kernel_dispatch'
        wiredPublic = true
      } else {
        wiring = 'isolated_kernel_unwired'
        wiredPublic = false
      }
      implementation = modelingPyFiles.filter((file) => pyTexts.get(file).includes(op)).sort()
      if (!implementation.length)
        implementation = ['blender/python/dsh_blender_runtime/modeling/actions/dispatch.py']
    } else if (action.owner === 'C' && action.tier === 'pure-compute') {
      wiring = pureHostWired ? 'public_pure_compute_host' : 'pure_compute_adapter_unwired'
      wiredPublic = pureHostWired
      implementation = modelingPyFiles.filter((file) => pyTexts.get(file).includes(op)).sort()
    } else {
      throw new Error('unexpected action owner/tier: ' + op)
    }
    const evidenceTests = testFiles.filter((file) => testTexts.get(file).includes(op))
    return {
      op,
      owner: action.owner,
      tier: action.tier,
      effect: action.effect,
      summary: action.summary,
      wiring,
      wired_public: wiredPublic,
      implementation,
      evidence_tests: evidenceTests,
    }
  })
  const actionByOp = new Map(actionCatalog.map((entry) => [entry.op, entry]))

  if (JSON.stringify(generatedEnum) !== JSON.stringify(declaredOps)) {
    throw new Error('tool-surface MODELING_ACTION_ENUM drifted from contracts/source/modeling.json')
  }
  if (
    JSON.stringify([...registryActions].sort()) !==
    JSON.stringify(
      actionCatalog
        .filter((a) => a.owner === 'P')
        .map((a) => a.op)
        .sort(),
    )
  ) {
    throw new Error('generated registry MODELING_ACTIONS drifted from declared P actions')
  }

  const inventoryById = new Map(inventory.operators.map((row) => [row.id, row]))
  const ledgerById = new Map(ledger.operators.map((row) => [row.id, row]))
  for (const id of Object.keys(MAPPING)) {
    if (!inventoryById.has(id)) throw new Error('mapping contains unknown legacy id: ' + id)
  }

  const legacyPresence = (record) => {
    const channel = record.channel
    const family = record.family
    const op = record.op
    const owner = record.owner
    const key = record.key
    const sourceFile = record.source.split(':')[0]
    if (channel === 'plan') {
      const familyOps = planCatalog.get(family)
      if (familyOps) {
        const candidates = new Set([op])
        if (op.startsWith(family + '_')) candidates.add(op.slice(family.length + 1))
        for (const candidate of candidates) {
          if (familyOps.has(candidate)) {
            return {
              present: true,
              surface: 'catalog',
              artifact: 'runtime/catalog/data.generated.ts#' + family + '/' + candidate,
            }
          }
        }
      }
      if (opsFullNames.has(op))
        return { present: true, surface: 'ops', artifact: 'contracts/derived/ops.json#' + op }
      return { present: false, surface: 'missing', artifact: '' }
    }
    if (channel === 'python') {
      if (opsAddressPairs.has(owner + '#' + key)) {
        return {
          present: true,
          surface: 'ops',
          artifact: 'contracts/derived/ops.json#' + owner + '.' + key,
        }
      }
      if (fs.existsSync(abs(sourceFile))) {
        const text = readText(sourceFile)
        if (new RegExp('\\b(?:def|class)\\s+' + key + '\\b').test(text)) {
          return { present: true, surface: 'source', artifact: sourceFile + '#' + key }
        }
      }
      return { present: false, surface: 'missing', artifact: '' }
    }
    if (channel === 'opt') {
      if (opsFullNames.has(op) || opsAddressPairs.has('render.perf#' + key)) {
        return { present: true, surface: 'ops', artifact: 'contracts/derived/ops.json#' + op }
      }
      if (fs.existsSync(abs(sourceFile)))
        return { present: true, surface: 'source', artifact: sourceFile + '#' + key }
      return { present: false, surface: 'missing', artifact: '' }
    }
    if (channel === 'route') {
      if (routeOps.has(op))
        return {
          present: true,
          surface: 'dispatch',
          artifact: 'contracts/source/dispatch.json#' + op,
        }
      return { present: false, surface: 'missing', artifact: '' }
    }
    return { present: false, surface: 'missing', artifact: '' }
  }

  const entries = inventory.operators.map((record) => {
    const id = record.id
    const mapping = MAPPING[id]
    if (!mapping) throw new Error('missing mapping for legacy id: ' + id)
    const ledgerEntry = ledgerById.get(id)
    if (!ledgerEntry) throw new Error('ledger missing legacy id: ' + id)
    const newActions = mapping.newActions
    for (const action of newActions) {
      if (!actionByOp.has(action)) throw new Error(id + ' references undeclared action ' + action)
    }
    if (mapping.relationship === 'none' && newActions.length !== 0)
      throw new Error(id + ' none relationship requires no actions')
    if (mapping.relationship !== 'none' && newActions.length === 0)
      throw new Error(id + ' requires at least one action')
    let relationship = mapping.relationship
    if (
      relationship === 'public_replacement_candidate' ||
      relationship === 'kernel_replacement_candidate'
    ) {
      relationship = newActions.some((op) => actionByOp.get(op).wired_public)
        ? 'public_replacement_candidate'
        : 'kernel_replacement_candidate'
    }
    const complementary = ledgerEntry.category === 'complementary_retention'
    const correction = ledgerEntry.category === 'semantic_correction'
    if (
      (complementary || correction) &&
      !(typeof mapping.difference === 'string' && mapping.difference.trim())
    ) {
      throw new Error(id + ' requires complementary/semantic difference text')
    }
    const blockers = []
    if (relationship === 'none') blockers.push('no_direct_new_action')
    else if (relationship === 'partial_or_composed') blockers.push('partial_coverage_only')
    else if (relationship === 'public_replacement_candidate') {
      const tiersIn = new Set(newActions.map((op) => actionByOp.get(op).tier))
      if (tiersIn.has('blender-session'))
        blockers.push('public_kernel_path_gated_by_rollout_evidence')
      if (tiersIn.has('pure-compute')) blockers.push('pure_compute_path_gated_by_rollout_worker')
      if (tiersIn.has('host-local')) blockers.push('host_task_path_gated_by_rollout')
    } else if (relationship === 'kernel_replacement_candidate') {
      const pure = newActions.every((op) => actionByOp.get(op).tier === 'pure-compute')
      if (pure) blockers.push('pure_compute_adapter_unwired', 'public_channel_unwired')
      else blockers.push('public_dispatch_unwired', 'isolated_kernel_only')
    }
    const recipe = recipeById.get(id)
    const recipeBlocker = 'recipe_production_caller_binding_missing_8_8'
    if (recipe && !recipe.bound) blockers.push(recipeBlocker)
    for (const extra of mapping.extra) {
      if (!BLOCKERS.has(extra)) throw new Error(id + ' uses unknown blocker ' + extra)
      if (extra === recipeBlocker && recipe?.bound) continue
      if (extra === 'help_actual_smoke_missing_8_9' && !productionGaps.help_actual_smoke_missing)
        continue
      if (!blockers.includes(extra)) blockers.push(extra)
    }
    const missingChecks = [...REQUIRED_CHECKS]
    const evidenceRefs = new Set()
    for (const action of newActions) {
      for (const file of actionByOp.get(action).evidence_tests) evidenceRefs.add(file)
    }
    if (record.golden_case) {
      evidenceRefs.add(GOLDEN_TEST)
      evidenceRefs.add(GOLDEN_FIXTURE)
    }
    if (record.review) evidenceRefs.add(FILES.inventory)
    if (!evidenceRefs.size) evidenceRefs.add(record.source.split(':')[0])
    const callers = ledgerEntry.callers || []
    const realCallers = callers.filter((caller) => ['code', 'host', 'config'].includes(caller.kind))
    const callerMigration = {
      status: callers.length ? 'not_migrated' : 'no_callers_found',
      migrated: false,
      unmigrated_real_caller_count: realCallers.length,
      unmigrated_real_caller_paths: [...new Set(realCallers.map((caller) => caller.path))].sort(),
      unmigrated_reference_count: callers.length - realCallers.length,
      callers_total: callers.length,
    }
    const presence = legacyPresence(record)
    const decisionRequired =
      (relationship === 'public_replacement_candidate' ||
        relationship === 'kernel_replacement_candidate') &&
      !complementary &&
      ledgerEntry.approval_status === 'pending_user'
    const gapNotes = []
    if (relationship === 'public_replacement_candidate') {
      gapNotes.push(
        '新动作公开接线状态：' +
          newActions.map((op) => op + '=' + actionByOp.get(op).wiring).join('、'),
      )
    } else if (relationship === 'kernel_replacement_candidate') {
      gapNotes.push(
        '仍有未公开接线动作：' +
          newActions
            .filter((op) => !actionByOp.get(op).wired_public)
            .map((op) => op + '=' + actionByOp.get(op).wiring)
            .join('、'),
      )
    }
    if (recipe?.bound) {
      const channel =
        record.channel === 'route'
          ? '后端别名'
          : record.channel === 'python'
            ? '内部 API'
            : '公开计划'
      for (const test of recipe.tests) evidenceRefs.add(test)
      gapNotes.push(
        '受信 recipe 生产绑定静态链已覆盖' +
          channel +
          ' ' +
          recipe.name +
          '（固定入口 ' +
          recipe.entry_api +
          '）；本审计未执行运行时证明，六项验收、调用者迁移与批准仍缺',
      )
    }
    if (blockers.includes(recipeBlocker)) {
      gapNotes.push(
        '生产 recipe 绑定链未通过逐环核对（' +
          (recipeProductionBinding.problems.join('；') || '未找到本项绑定') +
          '）',
      )
    }
    if (blockers.includes('help_actual_smoke_missing_8_9')) {
      gapNotes.push(
        '8.9 目录发现与 catalog-usability.test.ts 已存在，但真实 Blender 的 catalog_help_smoke.py 尚未落地',
      )
    }
    const missingReason =
      '旧项 ' +
      id +
      ' 缺少全部八项退役验收（semantic_comparison、result_equivalence、error_contract、side_effects、output_structure、caller_migration、user_approval、two_person_review）；' +
      mapping.gap +
      '；阻塞标记：' +
      blockers.join('、') +
      (gapNotes.length ? '；' + gapNotes.join('；') : '') +
      '；真实调用者未迁移（' +
      (callerMigration.unmigrated_real_caller_count === 0
        ? '无代码/宿主调用点命中'
        : callerMigration.unmigrated_real_caller_count + ' 个调用点') +
      '），审批状态 ' +
      ledgerEntry.approval_status +
      ' 且无延期记录。'
    return {
      id,
      channel: record.channel,
      owner: record.owner,
      new_actions: newActions,
      relationship,
      mapping_basis: '旧项 ' + id + '：' + mapping.basis,
      complementary_difference: mapping.difference,
      missing_checks: missingChecks,
      blockers,
      missing_reason: missingReason,
      evidence_refs: [...evidenceRefs].sort(),
      legacy_presence: presence,
      caller_migration: callerMigration,
      review: {
        status: 'not_submitted',
        approval_status: ledgerEntry.approval_status,
        approval: ledgerEntry.approval,
        deferral: ledgerEntry.deferral,
        retired: ledgerEntry.status === 'retired',
        two_person_review: 'not_started',
      },
      decision_required: decisionRequired,
    }
  })

  const missingIds = inventory.operators.map((row) => row.id).filter((id) => !MAPPING[id])
  if (missingIds.length) throw new Error('mapping missing legacy ids: ' + missingIds.join(', '))

  const decisionEntries = entries
    .filter((entry) => entry.decision_required)
    .map((entry) => ({
      id: entry.id,
      legacy_op: inventoryById.get(entry.id).op,
      channel: entry.channel,
      owner: entry.owner,
      new_actions: entry.new_actions,
      relationship: entry.relationship,
      evidence_present: entry.evidence_refs,
      missing_checks: entry.missing_checks,
      blockers: entry.blockers,
      approval_status: entry.review.approval_status,
      why_decision: entry.mapping_basis + ' ' + entry.missing_reason,
    }))
  const complementaryEntries = entries
    .filter((entry) => ledgerById.get(entry.id).category === 'complementary_retention')
    .map((entry) => ({
      id: entry.id,
      new_actions: entry.new_actions,
      relationship: entry.relationship,
      complementary_difference: entry.complementary_difference,
    }))

  const relationshipCounts = {}
  for (const relation of RELATIONSHIPS) relationshipCounts[relation] = 0
  for (const entry of entries) relationshipCounts[entry.relationship] += 1
  const surfaceCounts = {}
  for (const entry of entries)
    surfaceCounts[entry.legacy_presence.surface] =
      (surfaceCounts[entry.legacy_presence.surface] || 0) + 1
  const removedIds = entries
    .filter((entry) => !entry.legacy_presence.present)
    .map((entry) => entry.id)
  const tiers = { host_local: 0, blender_session: 0, pure_compute: 0 }
  for (const action of actionCatalog) {
    if (action.owner === 'H' && action.tier === 'host-local') tiers.host_local += 1
    else if (action.owner === 'P' && action.tier === 'blender-session') tiers.blender_session += 1
    else if (action.owner === 'C' && action.tier === 'pure-compute') tiers.pure_compute += 1
  }
  const wiredPublic = actionCatalog
    .filter((action) => action.wired_public)
    .map((action) => action.op)
  const unwiredDeclared = actionCatalog
    .filter((action) => !action.wired_public)
    .map((action) => action.op)
  const sourceFiles = [
    FILES.inventory,
    FILES.declarations,
    FILES.toolSurface,
    FILES.registryPy,
    FILES.catalogData,
    FILES.ops,
    FILES.dispatchSource,
    FILES.dispatchPy,
    FILES.taskActions,
    FILES.pureTransport,
    FILES.hostCompute,
    FILES.recipesInit,
    FILES.recipeIntegrationTest,
    FILES.recipeUnitTest,
    FILES.recipePlugin,
    FILES.recipeDiscovery,
    FILES.recipeTransport,
    FILES.recipeReceipt,
    ...GENERATOR_FILES,
    FILES.recipeToolExecute,
    FILES.recipeDispatcherModeling,
    FILES.recipeDispatcherRecipe,
    FILES.recipeEntry,
    FILES.recipeCommon,
    FILES.recipeKernelTransportTest,
    FILES.recipeTransportTest,
    FILES.recipeEntryTest,
    FILES.catalogUsabilityTest,
    FILES.catalogHelpSmoke,
  ]
  const fingerprints = {}
  for (const file of sourceFiles) {
    if (fs.existsSync(abs(file))) fingerprints[file] = sha256(readText(file))
  }
  const ledgerCore = { ...ledger }
  delete ledgerCore.migration_audit
  fingerprints[FILES.ledger + '#operators'] = sha256(JSON.stringify(ledgerCore))

  return {
    version: 1,
    task: '1.33',
    title: '旧建模算子迁移候选审计',
    generated_by: 'scripts/modeling-migration-audit.mjs',
    script_version: SCRIPT_VERSION,
    baseline: {
      inventory: FILES.inventory,
      inventory_records: inventory.operators.length,
      declaration_source: FILES.declarations,
      declaration_actions: declarations.actions.length,
      declaration_tiers: tiers,
      generated_enum_actions: generatedEnum.length,
      generated_registry_p_actions: registryActions.length,
      generated_sources: [
        FILES.toolSurface,
        FILES.registryPy,
        FILES.catalogData,
        FILES.ops,
        FILES.dispatchSource,
      ],
      dispatch_source: FILES.dispatchPy,
      wired_public_actions: wiredPublic,
      unwired_declared_actions: unwiredDeclared,
      wired_public_count: wiredPublic.length,
      unwired_declared_count: unwiredDeclared.length,
      production_gaps: productionGaps,
      source_fingerprints: fingerprints,
    },
    new_action_catalog: actionCatalog,
    legacy_retention: {
      total: entries.length,
      present: entries.length - removedIds.length,
      removed: removedIds.length,
      removed_ids: removedIds,
      by_surface: surfaceCounts,
    },
    summary: {
      entries_total: entries.length,
      by_relationship: relationshipCounts,
      decision_required: decisionEntries.length,
      complementary_retained: complementaryEntries.length,
      retired: entries.filter((entry) => entry.review.retired).length,
      approved: entries.filter((entry) => entry.review.approval_status === 'approved').length,
      deferred: entries.filter((entry) => entry.review.deferral !== null).length,
      wave1: 0,
      missing_evidence_all: entries.every(
        (entry) => entry.missing_checks.length === REQUIRED_CHECKS.length,
      ),
      legacy_removed: removedIds.length,
    },
    decision_required: decisionEntries,
    complementary_retained: complementaryEntries,
    entries,
  }
}

/* --------------------------------------------------- doc rendering */

const cell = (value) => String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ').trim()

function renderAuditDoc(audit) {
  const lines = []
  lines.push('# 旧建模算子迁移候选审计（1.33）')
  lines.push('')
  lines.push(
    '[旧建模算子清单](legacy-operator-inventory.md) · [迁移与退役台账](operator-retirement-ledger.md) · [逐项台账与审计夹具](../../tests/fixtures/modeling/operator-retirement.json) · [独立审计脚本](../../scripts/modeling-migration-audit.mjs) · [离线校验](../../tests/unit/python/test_modeling_migration_ledger.py) · [8.10 契约测试](../../tests/contract/modeling/retired-wave1.test.ts) · [运行时回归](../../tests/integration/blender/modeling/retired_names_runtime.py)',
  )
  lines.push('')
  lines.push(
    '本页对应任务 1.33（迁移候选审计）与主任务 8.11（剩余能力迁移审计、延期批准记录与用户文档），并保留主任务 8.1 的逐项台账与授权记录不变。审计只读取仓库真实来源，由 ' +
      code('node scripts/modeling-migration-audit.mjs --check') +
      ' 防漂移校验。**审批记录为空：退役集合为空，wave1 为空，未记录任何延期；模型或 Agent 不批准任何迁移。**',
  )
  lines.push('')
  lines.push('## 审计来源与复算')
  lines.push('')
  lines.push('| 项 | 值 |')
  lines.push('| --- | --- |')
  lines.push(
    '| 旧清单 | ' +
      code(audit.baseline.inventory) +
      '，' +
      audit.baseline.inventory_records +
      ' 条历史记录 |',
  )
  lines.push(
    '| 声明来源 | ' +
      code(audit.baseline.declaration_source) +
      '，' +
      audit.baseline.declaration_actions +
      ' 个动作（H host-local ' +
      audit.baseline.declaration_tiers.host_local +
      '／P blender-session ' +
      audit.baseline.declaration_tiers.blender_session +
      '／C pure-compute ' +
      audit.baseline.declaration_tiers.pure_compute +
      '） |',
  )
  lines.push(
    '| 生成投影 | tool-surface enum ' +
      audit.baseline.generated_enum_actions +
      '、Python registry P ' +
      audit.baseline.generated_registry_p_actions +
      '、目录 ' +
      audit.baseline.declaration_tiers.host_local +
      ' H + ' +
      audit.baseline.declaration_tiers.blender_session +
      ' P + ' +
      audit.baseline.declaration_tiers.pure_compute +
      ' C。场景动作由 ' +
      code(audit.baseline.dispatch_source) +
      ' 分派。三类合计公开接线 ' +
      audit.baseline.wired_public_count +
      ' 项，未公开接线 ' +
      audit.baseline.unwired_declared_count +
      ' 项 |',
  )
  lines.push(
    '| 旧名保留 | ' +
      audit.legacy_retention.total +
      ' 条全部存在（' +
      Object.entries(audit.legacy_retention.by_surface)
        .map(([key, value]) => key + ' ' + value)
        .join('／') +
      '），移除 ' +
      audit.legacy_retention.removed +
      ' 条 |',
  )
  lines.push(
    '| 关系分布 | ' +
      RELATIONSHIPS.map((key) => code(key) + ' ' + audit.summary.by_relationship[key]).join('；') +
      ' |',
  )
  lines.push(
    '| 决策与互补 | 需用户决策 ' +
      audit.summary.decision_required +
      ' 项；互补保留 ' +
      audit.summary.complementary_retained +
      ' 项 |',
  )
  lines.push(
    '| 退役/批准/延期 | retired ' +
      audit.summary.retired +
      '；approved ' +
      audit.summary.approved +
      '；deferred ' +
      audit.summary.deferred +
      '；wave1 ' +
      audit.summary.wave1 +
      ' |',
  )
  const gaps = audit.baseline.production_gaps || {}
  const recipeBinding = gaps.recipe_production_binding || {
    verified: false,
    evidence_kind: 'static_wiring_with_test_references',
    runtime_executed: false,
    chain: [],
    names: [],
    problems: ['recipe_production_binding missing'],
  }
  lines.push(
    '| 生产缺口 | 8.8 配方适配器 ' +
      (gaps.recipe_adapter_present ? '已存在' : '缺失') +
      '；配方测试 ' +
      (gaps.recipe_tests_present ? '已存在' : '缺失') +
      '；生产 caller 绑定（原五名、扩展计划和后端别名的静态接线）' +
      (gaps.recipe_production_caller_binding_present ? '已存在' : '缺失') +
      '；8.9 catalog-usability 测试 ' +
      (gaps.catalog_usability_test_present ? '已存在' : '缺失') +
      '；catalog_help_smoke.py ' +
      (gaps.catalog_help_smoke_present ? '已存在' : '缺失') +
      ' |',
  )
  lines.push('')
  lines.push('### 受信 recipe 生产绑定（静态逐环核对）')
  lines.push('')
  lines.push(
    '本审计只核对仓库内的固定生产接线与测试引用，不执行运行时、Blender、模型或网络调用；静态绑定不代表实际实跑或逐项替代验收通过。逐项核对五个历史固定计划、十一个新增受保护公开计划与后端别名 `fix_clash`。后者须经内部 API `assembly.assembly.fix_clash` 分派到 `asm_repair`，不计作公开计划。保护路径的接线不能证明其它调用者已迁移。',
  )
  lines.push('')
  lines.push('| 链路 | 文件 | 核对 | 标记数 |')
  lines.push('| --- | --- | --- | ---: |')
  for (const row of recipeBinding.chain) {
    lines.push(
      '| ' +
        code(row.link) +
        ' | ' +
        code(row.file) +
        ' | ' +
        (row.verified ? '通过' : '失败') +
        ' | ' +
        row.markers.length +
        ' |',
    )
  }
  lines.push('')
  lines.push(
    '| 受保护名 | 旧项 | Host 锁定 | 固定 API 入口 | 入口锁定 | 静态绑定 | 运行时执行 | 测试引用（仅引用，未在本审计执行） |',
  )
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const row of recipeBinding.names) {
    lines.push(
      '| ' +
        code(row.name) +
        ' | ' +
        code(row.legacy_id) +
        ' | ' +
        (row.host_locked ? '是' : '否') +
        ' | ' +
        code(row.entry_api) +
        ' | ' +
        (row.entry_locked ? '是' : '否') +
        ' | ' +
        (row.bound ? '已绑定' : '未绑定') +
        ' | ' +
        (row.runtime_executed ? '是' : '否') +
        ' | ' +
        codeList(row.tests) +
        ' |',
    )
  }
  if (recipeBinding.problems.length) {
    lines.push('')
    lines.push('绑定链问题：' + cell(recipeBinding.problems.join('；')))
  }
  lines.push('')
  lines.push('### 来源指纹（SHA-256）')
  lines.push('')
  lines.push('| 文件 | SHA-256 |')
  lines.push('| --- | --- |')
  for (const [file, digest] of Object.entries(audit.baseline.source_fingerprints)) {
    lines.push('| ' + code(file) + ' | ' + code(digest) + ' |')
  }
  lines.push('')
  lines.push('## 需用户决策的具体集合（真实有替代路径但缺批准）')
  lines.push('')
  lines.push(
    '以下 ' +
      audit.decision_required.length +
      ' 项在 ' +
      audit.baseline.declaration_actions +
      ' 个新声明动作中存在具体替代候选（公开接线 ' +
      audit.baseline.wired_public_count +
      ' 项、未公开接线 ' +
      audit.baseline.unwired_declared_count +
      ' 项），但六项语义验收、调用者迁移、真实开发者批准与双人复核均未齐备。它们全部保留旧实现，不得自动退役或把测试/孤立内核当作证据齐全；请用户逐项决定继续验证、排期、延期或保留。',
  )
  lines.push('')
  lines.push('| 旧项 | 新动作对应 | 关系 | 已有证据引用 | 缺失与阻塞 | 审批 |')
  lines.push('| --- | --- | --- | --- | --- | --- |')
  for (const row of audit.decision_required) {
    lines.push(
      '| ' +
        code(row.id) +
        ' | ' +
        (row.new_actions.length ? codeList(row.new_actions) : '无') +
        ' | ' +
        code(row.relationship) +
        ' | ' +
        codeList(row.evidence_present) +
        ' | ' +
        cell(row.blockers.join('、') + '；六项验收与调用者迁移均缺，未记录用户批准/双人复核') +
        ' | ' +
        code(row.approval_status) +
        ' |',
    )
  }
  lines.push('')
  lines.push('## 互补保留集合（不进入退役决策）')
  lines.push('')
  lines.push(
    '以下 ' +
      audit.complementary_retained.length +
      ' 项按 1.7 互补分类保留为正式能力；差异必须在描述中保留，不得按同义入口合并或删除。',
  )
  lines.push('')
  lines.push('| 旧项 | 新动作对应 | 关系 | 互补差异 | 审批 |')
  lines.push('| --- | --- | --- | --- | --- |')
  for (const row of audit.complementary_retained) {
    lines.push(
      '| ' +
        code(row.id) +
        ' | ' +
        (row.new_actions.length ? codeList(row.new_actions) : '无') +
        ' | ' +
        code(row.relationship) +
        ' | ' +
        cell(row.complementary_difference) +
        ' | ' +
        code('pending_user') +
        ' |',
    )
  }
  lines.push('')
  lines.push('## 全量逐项审计（218 项）')
  lines.push('')
  lines.push(
    '每项列出具体新动作对应、关系、互补/语义差异、缺证理由、真实调用者未迁与评审/批准状态。' +
      code('partial_or_composed') +
      ' 仅表示部分重叠或组合步骤，不等于替代。',
  )
  lines.push('')
  lines.push(
    '| # | 旧项 | 通道/owner | 新动作对应 | 关系 | 互补/语义差异 | 缺证理由 | 真实调用者未迁 | 评审/批准 |',
  )
  lines.push('| ---: | --- | --- | --- | --- | --- | --- | --- | --- |')
  audit.entries.forEach((entry, index) => {
    const callerText =
      entry.caller_migration.unmigrated_real_caller_count === 0
        ? '无代码/宿主调用点命中（参考引用 ' +
          entry.caller_migration.unmigrated_reference_count +
          '）'
        : entry.caller_migration.unmigrated_real_caller_count +
          ' 个调用点：' +
          entry.caller_migration.unmigrated_real_caller_paths
            .slice(0, 4)
            .map((p) => code(p))
            .join('、') +
          (entry.caller_migration.unmigrated_real_caller_paths.length > 4 ? ' 等' : '')
    lines.push(
      '| ' +
        (index + 1) +
        ' | ' +
        code(entry.id) +
        ' | ' +
        entry.channel +
        ' / ' +
        code(entry.owner) +
        ' | ' +
        (entry.new_actions.length ? codeList(entry.new_actions) : '无') +
        ' | ' +
        code(entry.relationship) +
        ' | ' +
        cell(entry.complementary_difference || '—') +
        ' | ' +
        cell(entry.missing_reason) +
        ' | ' +
        cell(callerText) +
        ' | ' +
        code(entry.review.status) +
        ' / ' +
        code(entry.review.approval_status) +
        '，retired=' +
        entry.review.retired +
        '，deferral=' +
        (entry.review.deferral === null ? 'null' : 'recorded') +
        ' |',
    )
  })
  lines.push('')
  lines.push('## 人工核对结果')
  lines.push('')
  lines.push(
    '- 已逐项核对 218 条旧记录与 1.7 清单一一对应，无 vision_* 混入；审计夹具 ' +
      code('migration_audit.entries') +
      ' 与 1.7 顺序一致。',
  )
  const wiredByOwner = (owner) =>
    audit.new_action_catalog.filter((item) => item.owner === owner && item.wired_public).length
  const unwiredByOwner = (owner) =>
    audit.new_action_catalog.filter((item) => item.owner === owner && !item.wired_public).length
  lines.push(
    '- 已核对 ' +
      audit.baseline.declaration_actions +
      ' 个新声明动作：' +
      wiredByOwner('H') +
      ' 个 H host-local 任务动作由 ' +
      code('src/modeling/tasks/actions.ts') +
      ' 注册（未接线 ' +
      unwiredByOwner('H') +
      '）；' +
      wiredByOwner('P') +
      ' 个 P blender-session 动作进入 ' +
      code('modeling/actions/dispatch.py') +
      ' 的 ' +
      code('IMPLEMENTED_ACTIONS') +
      '（未接线 ' +
      unwiredByOwner('P') +
      '）；' +
      wiredByOwner('C') +
      ' 个 C pure-compute 动作经 Host ' +
      code('src/modeling/operators/pure-transport.ts') +
      ' 与 ' +
      code('src/host/modeling-compute.ts') +
      ' 公开（未接线 ' +
      unwiredByOwner('C') +
      '）。',
  )
  lines.push(
    '- 已核对 8.8 与 8.9 交付物：' +
      code('first_party_recipes.py') +
      ' ' +
      (gaps.recipe_adapter_present && gaps.recipe_tests_present
        ? '与配方测试已存在'
        : '或配方测试缺失') +
      '，生产 caller 绑定（原五名、扩展计划和后端别名静态逐环核对）' +
      (gaps.recipe_production_caller_binding_present
        ? '已存在，仅表示固定接线与测试引用齐备，不执行运行时实跑'
        : '缺失（' + recipeBinding.problems.join('；') + '）') +
      '；未迁移调用者仍保持阻断；' +
      code('catalog-usability.test.ts') +
      ' ' +
      (gaps.catalog_usability_test_present ? '已存在' : '缺失') +
      '，真实 Blender 的 ' +
      code('catalog_help_smoke.py') +
      ' ' +
      (gaps.catalog_help_smoke_present ? '已存在' : '缺失') +
      '。',
  )
  lines.push(
    '- 已核对 1.7 的 18 条 ' +
      code('needs_review') +
      ' 复验记录（含短地址 AttributeError、部分写入与失败分支）与 6 条黄金夹具仍只证明旧行为；未把复验通过或旧黄金当作替代验收通过。',
  )
  lines.push(
    '- 已核对旧名保留：' +
      code('contracts/derived/ops.json') +
      '、' +
      code('runtime/catalog/data.generated.ts') +
      '、' +
      code('contracts/source/dispatch.json') +
      ' 与 ' +
      (audit.legacy_retention.by_surface.source || 0) +
      ' 个模块 helper 源文件仍可定位全部 ' +
      audit.legacy_retention.total +
      ' 条旧记录；未改名、未删除任何旧入口（行为修正以对应迁移记录为准）。',
  )
  lines.push(
    '- 已核对调用者：沿用 8.1 台账的静态调用者清单，逐项列出未迁移的真实代码/宿主调用点路径与参考引用数量；未把“无命中”当作外部无调用者。',
  )
  lines.push(
    '- 已核对批准状态：' +
      code('change_control.recorded_approvals') +
      ' 与 ' +
      code('recorded_deferrals') +
      ' 均为空；全部条目 ' +
      code('approval_status = pending_user') +
      '、' +
      code('status = pending_verification') +
      '；未伪造任何退役或延期。',
  )
  lines.push(
    '- 已复算：' +
      code('node scripts/modeling-migration-audit.mjs --check') +
      ' 校验夹具 ' +
      code('migration_audit') +
      '、本页内容与来源指纹一致，退出 0。',
  )
  lines.push('')
  lines.push('## 结论与限制')
  lines.push('')
  lines.push('- 当前可退役集合为 0，wave1 为 0；所有旧名继续保留。')
  lines.push(
    '- ' +
      audit.decision_required.length +
      ' 项存在具体替代候选但缺批准与完整证据，是用户下一步需要决策的具体集合（见上表）；在获得真实开发者批准与双人复核前，不得改其状态或移除旧名。',
  )
  lines.push(
    '- 测试通过或公开接线存在不等于六项验收证据齐全；调用者迁移、错误契约、副作用与输出结构对照仍需逐项补齐。',
  )
  lines.push(
    '- 本审计不授予审批、不激活替代项、不修改 ' +
      code('operator-migration.md') +
      '（该文件由 8.4 join owner 维护）。',
  )
  return lines.join('\n') + '\n'
}

/* --------------------------------------------------- check / write */

function diffSummary(expected, actual) {
  if (expected === undefined) return 'stored migration_audit is missing'
  if (JSON.stringify(expected) === JSON.stringify(actual)) return null
  const keys = new Set([...Object.keys(expected || {}), ...Object.keys(actual || {})])
  for (const key of keys) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(actual[key])) {
      if (key === 'entries' && Array.isArray(expected[key]) && Array.isArray(actual[key])) {
        for (
          let index = 0;
          index < Math.max(expected[key].length, actual[key].length);
          index += 1
        ) {
          if (JSON.stringify(expected[key][index]) !== JSON.stringify(actual[key][index])) {
            return (
              'entries[' +
              index +
              '] drifted: expected ' +
              JSON.stringify(expected[key][index]).slice(0, 200) +
              ' actual ' +
              JSON.stringify(actual[key][index]).slice(0, 200)
            )
          }
        }
      }
      return 'migration_audit.' + key + ' drifted'
    }
  }
  return 'migration_audit drifted'
}

export function check() {
  const audit = computeAudit()
  const ledger = readJson(FILES.ledger)
  const stored = ledger.migration_audit
  const drift = diffSummary(stored, audit)
  if (drift) return { ok: false, error: drift }
  const doc = readText(FILES.auditDoc)
  const expectedDoc = renderAuditDoc(audit)
  if (doc !== expectedDoc) {
    const docLines = doc.split('\n')
    const expectedLines = expectedDoc.split('\n')
    for (let index = 0; index < Math.max(docLines.length, expectedLines.length); index += 1) {
      if (docLines[index] !== expectedLines[index]) {
        return {
          ok: false,
          error: 'docs/modeling/operator-retirement-audit.md drifted at line ' + (index + 1),
        }
      }
    }
    return { ok: false, error: 'docs/modeling/operator-retirement-audit.md drifted' }
  }
  const ledgerDoc = readText(FILES.ledgerDoc)
  for (const token of ['operator-retirement-audit.md', '1.33', 'modeling-migration-audit.mjs']) {
    if (!ledgerDoc.includes(token))
      return { ok: false, error: 'operator-retirement-ledger.md missing token: ' + token }
  }
  return {
    ok: true,
    summary: {
      entries: audit.entries.length,
      new_actions: audit.new_action_catalog.length,
      wired_public: audit.baseline.wired_public_count,
      unwired_declared: audit.baseline.unwired_declared_count,
      decision_required: audit.summary.decision_required,
      complementary_retained: audit.summary.complementary_retained,
      retired: audit.summary.retired,
      approved: audit.summary.approved,
      deferred: audit.summary.deferred,
      legacy_removed: audit.legacy_retention.removed,
      recipe_production_caller_binding_missing:
        audit.baseline.production_gaps.recipe_production_caller_binding_missing,
      recipe_production_binding_verified:
        audit.baseline.production_gaps.recipe_production_binding.verified,
      recipe_binding_names: audit.baseline.production_gaps.recipe_production_binding.names.map(
        (row) => row.name,
      ),
      help_actual_smoke_missing: audit.baseline.production_gaps.help_actual_smoke_missing,
    },
  }
}

export function write() {
  const audit = computeAudit()
  const ledger = readJson(FILES.ledger)
  ledger.migration_audit = audit
  fs.writeFileSync(abs(FILES.ledger), JSON.stringify(ledger, null, 2) + '\n', 'utf8')
  fs.writeFileSync(abs(FILES.auditDoc), renderAuditDoc(audit), 'utf8')
  return check()
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--check')) {
    const result = check()
    console.log(JSON.stringify(result, null, 2))
    process.exitCode = result.ok ? 0 : 1
    return
  }
  if (args.includes('--write')) {
    const result = write()
    console.log(JSON.stringify(result, null, 2))
    process.exitCode = result.ok ? 0 : 1
    return
  }
  if (args.includes('--print')) {
    const audit = computeAudit()
    console.log(JSON.stringify({ summary: audit.summary, baseline: audit.baseline }, null, 2))
    return
  }
  console.log('用法: node scripts/modeling-migration-audit.mjs --check | --write | --print')
  process.exitCode = 2
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
