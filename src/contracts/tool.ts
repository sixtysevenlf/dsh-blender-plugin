import { createRequire } from 'node:module'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {
  InferArgs,
  InferValue,
  ParameterSchemaSpec,
  ToolDefinition,
  ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import type zt from '@deepseek-ai/schemastery'
import { PLUGIN_VERSION } from '../constants.js'
import { callerFromExec, EXEC_CTX } from '../host/exec-context.js'
import { isRecord } from './dynamic.js'
import { activeDelegation } from '../host/native-delegation.js'
import { issueDelegation } from '../host/backend/delegation-channel.js'
import { losslessSanitize } from './lossless.js'
import { cardPresenters } from '../ui/cards.js'
import {
  buildKernelModelingOpOutputSchema,
  buildKernelModelingOpParameters,
  buildModelingOpOutputSchema,
  buildModelingOpParameters,
  legalModelingOps,
  type KernelModelingSurface,
  type ModelingOpToolSpec,
} from './modeling-op.js'
import {
  TOOL_OUTPUT_SCHEMAS,
  TOOL_PARAM_SCHEMAS,
  type ToolName,
} from '#shared/protocol/tool-surface.generated.js'

/** Parsed arguments inferred from the generated parameter schema. */
export type ToolArgs<N extends ToolName> = InferArgs<(typeof TOOL_PARAM_SCHEMAS)[N]>
/** Canonical success/failure union inferred from the generated output schema. */
export type ToolOutput<N extends ToolName> = InferValue<(typeof TOOL_OUTPUT_SCHEMAS)[N]>

/** What one tool author provides: schemas are injected by vTool from the generated map. */
export interface ToolSpec<N extends ToolName> {
  description: string
  execute(args: ToolArgs<N>, exec?: unknown): Promise<unknown> | unknown
  render(args: ToolArgs<N>, value: ToolOutput<N>): unknown
  isConcurrencySafe?: () => boolean
  timeoutMs?: number
}

export type { ModelingOpToolSpec }

type AnyExecute = (args: never, exec?: unknown) => Promise<unknown> | unknown
type AnyRender = (args: never, value: never) => unknown

interface WrappedToolMeta {
  isConcurrencySafe?: () => boolean
  timeoutMs?: number
}

/**
 * Shared return-channel wrapper: the host exec context, the lossless sanitize
 * gate and the "note goes into text only" rule live here, not in each tool.
 */
function wrapExecute(execute: AnyExecute): (args: unknown, exec: unknown) => Promise<unknown> {
  return async (args: unknown, exec: unknown) => {
    const signal = isRecord(exec) && exec.signal instanceof AbortSignal ? exec.signal : undefined
    const caller = callerFromExec(exec)
    const agent = isRecord(exec) ? exec.agent : undefined
    const target =
      isRecord(args) && args.action === 'grant' && typeof args.target_agent_id === 'string'
        ? args.target_agent_id
        : undefined
    const link = activeDelegation(agent, caller.role === 'subagent' ? undefined : target)
    const proof = link
      ? (port: number, method: string, path: string, body: string) =>
          issueDelegation(port, link, caller, method, path, body)
      : undefined
    const raw = await EXEC_CTX.run({ signal, caller, proof }, () =>
      execute((isRecord(args) ? args : {}) as never, exec),
    )
    const { value, fixes } = losslessSanitize(raw)
    if (fixes.length) {
      const note =
        '⚠️ 回执已消毒 ' +
        String(fixes.length) +
        ' 处非 lossless-JSON 值（宿主门会拒收 undefined/NaN/Infinity/-0）：' +
        fixes.slice(0, 6).join(' · ') +
        (fixes.length > 6 ? ' …等' : '')
      // Schema: success objects are closed. The only legal channel for the note is
      // the required human text field; never add a second key.
      if (isRecord(value) && typeof value.text === 'string')
        value.text += String.fromCharCode(10) + note
      console.warn('[dsh-blender] ' + note)
    }
    return value
  }
}

/**
 * Wrap one tool definition with the plugin's shared behaviour.
 *
 * Parameters and the success/failure output union come from the generated
 * tool-surface map; the tool author supplies only description/execute/render and
 * the existing concurrency/timeout metadata. The version prefix, card presenters,
 * exec context and lossless sanitize gate are preserved from v2.x.
 */
function defineWrappedTool(
  name: ToolName,
  description: string,
  parameters: unknown,
  outputSchema: unknown,
  render: AnyRender,
  execute: AnyExecute,
  meta: WrappedToolMeta,
): ToolDefinition {
  const options: Record<string, unknown> = {
    name,
    description: '[v' + PLUGIN_VERSION + '] ' + description,
    parameters,
    output: { schema: outputSchema, render },
    ...cardPresenters({ name }),
    ...(meta.isConcurrencySafe ? { isConcurrencySafe: meta.isConcurrencySafe } : {}),
    ...(meta.timeoutMs !== undefined ? { timeoutMs: meta.timeoutMs } : {}),
    execute: wrapExecute(execute),
  }
  return defineTool(options as never)
}

export const vTool = <N extends ToolName>(name: N, spec: ToolSpec<N>): ToolDefinition =>
  defineWrappedTool(
    name,
    spec.description,
    TOOL_PARAM_SCHEMAS[name],
    TOOL_OUTPUT_SCHEMAS[name],
    spec.render,
    spec.execute,
    spec,
  )

/**
 * Dedicated modeling surface on blender_op: enabled and registered H host-local
 * actions are appended to the legacy op enum, each gets a closed modeling
 * parameter branch, and the output union gains closed OperatorReceipt v1 roots.
 * With no legal registration the original vTool definition is returned unchanged.
 */
export function vModelingOpTool(ops: readonly string[], spec: ModelingOpToolSpec): ToolDefinition {
  const legal = legalModelingOps(ops)
  if (legal.length === 0) return vTool('blender_op', spec)
  return defineWrappedTool(
    'blender_op',
    spec.description,
    buildModelingOpParameters(legal),
    buildModelingOpOutputSchema(legal),
    spec.render,
    spec.execute,
    spec,
  )
}

/**
 * 1.8 controlled kernel surface: H host-local ops still pass through
 * legalModelingOps, while P ops can only come from the trusted kernel surface.
 * With no legal op the original legacy tool is returned unchanged.
 */
export function vKernelModelingOpTool(
  hostOps: readonly string[],
  kernel: KernelModelingSurface,
  spec: ModelingOpToolSpec,
): ToolDefinition {
  const legalHost = legalModelingOps(hostOps)
  if (legalHost.length === 0 && kernel.legalOps().length === 0) return vTool('blender_op', spec)
  return defineWrappedTool(
    'blender_op',
    spec.description,
    buildKernelModelingOpParameters(legalHost, kernel),
    buildKernelModelingOpOutputSchema(legalHost, kernel),
    spec.render,
    spec.execute,
    spec,
  )
}

export interface DiagnosticToolSpec {
  name: string
  description: string
  parameters: ParameterSchemaSpec
  output: { schema: ValueSchemaSpec; render(args: unknown, value: unknown): unknown }
  execute(args: Record<string, unknown>, exec?: unknown): Promise<unknown> | unknown
  isConcurrencySafe?: () => boolean
  timeoutMs?: number
}

/**
 * Degraded-mode placeholder: explicit schemas, never part of TOOL_NAMES or the
 * generated output map. Only src/tools/schema-diagnostic.ts may use it.
 */
export function vDiagnosticTool(spec: DiagnosticToolSpec): ToolDefinition {
  const options: Record<string, unknown> = {
    name: spec.name,
    description: '[v' + PLUGIN_VERSION + '] ' + spec.description,
    parameters: spec.parameters,
    output: spec.output,
    ...(spec.isConcurrencySafe ? { isConcurrencySafe: spec.isConcurrencySafe } : {}),
    ...(spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
    execute: wrapExecute(spec.execute),
  }
  return defineTool(options as never)
}

/**
 * schemastery 的包名在不同 DSH 版本间是**有 scope / 无 scope 两种形态**（schemastery ↔
 * @deepseek-ai/schemastery；cordis 同理），静态 import 无法条件化，只能运行期解析。
 *
 * v1.0.1（issue #10 修复）—— 解析顺序与失败语义都改了：
 *   ① **顺序**：ESM await import() 优先，失败再退回 createRequire。
 *      旧版只走 createRequire：在"宿主只提供带 scope 的名字"的 profile 里，该 require 在
 *      多插件共存时的 DSH module-resolution 拦截下解析失败（现场 3/3 复现，见 issue #10 的
 *      bundle 二分表），而 ESM loader 正是宿主自己走的那条路 —— 所以先试它。
 *   ② **失败语义**：顶层不再 throw。旧版在模块载入期抛错 ⇒ 宿主只回一句 failed to import
 *      （真因被吞）、entry 的 fiber 始终 undefined ⇒ **六个模型工具整体消失、后端也不起**，
 *      且现象与真因不在同一层，极难定位。现在改为**降级加载**：注册一个只回报原因的占位工具
 *      （见下面 DEGRADED 分支），其余工具不注册，但报错可读、插件不会消失。
 *   ③ **诊断**：走了哪条通道、试过哪些名字，进 __internals.schemaResolve，并在 op=status /
 *      op=doctor 里可见（这类"静默整体消失"必须留下可读的现场）。
 */
const SM_NAMES: string[] = ['@deepseek-ai/schemastery', 'schemastery']
export const schemaResolve: { z?: typeof zt; via?: string; error?: string; tried: string[] } = {
  tried: [],
}
/** 只取错误的首行 + 截断：诊断要能一行说完，不要把整个 stack 塞进状态输出 */
const smErrLine = (e: unknown): string =>
  String((isRecord(e) && (e.code || e.message)) || e)
    .split('\n')[0]
    .slice(0, 120)
/** 形态判定：能拿到带 .object() 的那一层才算可用（拿不到就是不认，不赌） */
const smPick = (m: unknown): typeof zt | undefined => {
  const candidate = isRecord(m) ? (m.default ?? m) : m
  if (
    (isRecord(candidate) || typeof candidate === 'function') &&
    typeof (candidate as { object?: unknown }).object === 'function'
  )
    return candidate as unknown as typeof zt
  return undefined
}
for (const id of SM_NAMES) {
  try {
    const m: unknown = await import(/* webpackIgnore: true */ id)
    const hit = smPick(m)
    if (hit) {
      schemaResolve.z = hit
      schemaResolve.via = 'esm:' + id
      break
    }
    schemaResolve.tried.push(id + '(esm:no-object)')
  } catch (e) {
    schemaResolve.tried.push(id + '(esm:' + smErrLine(e) + ')')
  }
}
if (!schemaResolve.z) {
  try {
    const req = createRequire(import.meta.url)
    for (const id of SM_NAMES) {
      try {
        const m: unknown = req(id)
        const hit = smPick(m)
        if (hit) {
          schemaResolve.z = hit
          schemaResolve.via = 'cjs:' + id
          break
        }
        schemaResolve.tried.push(id + '(cjs:no-object)')
      } catch (e) {
        schemaResolve.tried.push(id + '(cjs:' + smErrLine(e) + ')')
      }
    }
  } catch (e) {
    schemaResolve.tried.push('createRequire(' + smErrLine(e) + ')')
  }
}
if (!schemaResolve.z) {
  schemaResolve.error =
    'schemastery 解析失败，已尝试：' +
    schemaResolve.tried.join(' / ') +
    '。宿主需提供 schemastery —— 有 scope 的 @deepseek-ai/schemastery 或无 scope 的 schemastery 任一即可。'
  console.error(
    '[dsh-blender] ' +
      schemaResolve.error +
      '（降级加载：只注册一个诊断占位工具，不会再出现"六个模型工具整体消失且真因被吞"）',
  )
}
export const z = schemaResolve.z
