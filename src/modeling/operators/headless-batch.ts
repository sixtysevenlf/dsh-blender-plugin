import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { kernelRuntimePaths } from '../../tools/op/plan.js'
import { toolError } from '../../tools/errors.js'
import type { HeadlessBatchBinding } from '../../tools/run/execute.js'
import { resolveCaller } from './kernel-transport.js'
import { actionDescriptor, fullSchema, isPlainRecord, validateArguments } from './registry.js'
import { matchesSchema } from './registry-facts.js'
import { snapshotJson, isJsonRecord, type JsonRecord, type JsonValue } from './invoker-snapshot.js'

// A narrow subset of the current P binding. A declaration by itself never enables an operation.
const supported = new Set([
  'modeling_box_create',
  'modeling_cylinder_create',
  'modeling_stack_create',
  'modeling_prism_create',
  'modeling_observe',
  'modeling_bevel_add',
  'modeling_bevel_set',
  'modeling_modifier_list',
  'modeling_modifier_bake',
])
const jobKeys = new Set(['op', 'kind', 'action', 'args', 'outdir', 'timeout_ms', 'priority'])
const stepId = /^[A-Za-z][A-Za-z0-9_]{0,31}$/
const fail = (message: string) =>
  toolError('invalid_params', {
    message,
    next_action: '用 blender_run(action="help") 查看批次契约。',
  })

interface PriorStep {
  op: string
  input: JsonRecord
}

function boundRef(value: JsonValue, previous: Map<string, PriorStep>, isModifier = false): boolean {
  if (!isJsonRecord(value) || Object.keys(value).length !== 1 || typeof value.$ref !== 'string')
    return false
  const [id, ...fields] = value.$ref.split('.')
  const source = previous.get(id)
  if (!source) return false
  const tail = fields.join('.')
  const bevel = source.op === 'modeling_bevel_add' || source.op === 'modeling_bevel_set'
  if (isModifier) {
    if (tail === 'modifier') return bevel && source.input.persistence !== 'bake'
    const hasStack =
      bevel || source.op === 'modeling_modifier_list' || source.op === 'modeling_modifier_bake'
    return hasStack && /^stack\.(?:0|[1-9]\d{0,2})\.modifier$/.test(tail)
  }
  if (source.op.endsWith('_create')) return tail === 'affected.0' || tail === 'created.object'
  if (source.op === 'modeling_observe') {
    const targets = source.input.targets
    return (
      Array.isArray(targets) &&
      /^targets\.(?:0|[1-9]\d?)$/.test(tail) &&
      Number(fields[1]) < targets.length
    )
  }
  if (source.op === 'modeling_modifier_list') return tail === 'targets.0'
  return tail === 'affected.0' || tail === 'targets.0'
}

function stepArgs(op: string, input: JsonRecord, previous: Map<string, PriorStep>): boolean {
  if (op.endsWith('_create')) return validateArguments(op, input)
  const schema = fullSchema(op)
  if (!schema || !isPlainRecord(schema.properties) || !Array.isArray(schema.required)) return false
  const properties = { ...schema.properties }
  for (const [key, value] of Object.entries(input)) {
    const node = properties[key]
    if (!Object.hasOwn(properties, key) || !isPlainRecord(node)) return false
    if (key === 'targets') {
      if (
        !Array.isArray(value) ||
        !value.length ||
        value.length > 32 ||
        !value.every((v) => boundRef(v, previous))
      )
        return false
      properties[key] = { ...node, items: {}, uniqueItems: true }
    } else if (key === 'target' || key === 'modifier') {
      if (!boundRef(value, previous, key === 'modifier')) return false
      properties[key] = {}
    }
  }
  // Defer concrete resource revisions to Blender. Retain the generated root and scalar constraints.
  return matchesSchema({ ...schema, properties }, input)
}

function validateSteps(plan: JsonValue, allowed: readonly string[]): string[] | null {
  if (!isJsonRecord(plan) || Object.keys(plan).length !== 1 || !Array.isArray(plan.steps))
    return null
  if (!plan.steps.length || plan.steps.length > 32) return null
  const ids = new Map<string, PriorStep>(),
    used = new Set<string>()
  for (const step of plan.steps) {
    if (!isJsonRecord(step) || Object.keys(step).length !== 3 || !isJsonRecord(step.input))
      return null
    const { id, op, input } = step
    if (
      typeof id !== 'string' ||
      !stepId.test(id) ||
      ids.has(id) ||
      typeof op !== 'string' ||
      !allowed.includes(op)
    )
      return null
    if (!stepArgs(op, input, ids)) return null
    ids.set(id, { op, input })
    used.add(op)
  }
  return [...used]
}

function validRoot(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !path.isAbsolute(value) ||
    value !== value.trim()
  )
    return false
  if (
    Array.from(value).some((char) => char.charCodeAt(0) < 32) ||
    /^[\\/]{2}/.test(value) ||
    value.split(/[\\/]/).includes('..')
  )
    return false
  return (
    path.resolve(value) !== path.parse(value).root &&
    (process.platform !== 'win32' || /^[a-zA-Z]:[\\/]/.test(value))
  )
}

/** Snapshot the input before any I/O. Only the fixed local entry receives plan data, never caller Python. */
export function createBatchBinding(
  active: () => readonly string[],
  exists: (file: string) => boolean = existsSync,
): HeadlessBatchBinding | undefined {
  const dir = path.dirname(kernelRuntimePaths().kernelPath)
  const scriptFile = path.join(dir, 'batch_entry.py')
  const files = [scriptFile, path.join(dir, 'batch.py')]
  const initiallyAllowed = new Set(active().filter((name) => supported.has(name)))
  const names = () =>
    files.every(exists)
      ? active().filter((op) => {
          const d = actionDescriptor(op)
          return (
            initiallyAllowed.has(op) &&
            d?.owner === 'P' &&
            d.tier === 'blender-session' &&
            (d.roles as readonly string[]).includes('main')
          )
        })
      : []
  if (!names().some((n) => n.endsWith('_create'))) return undefined
  return {
    names,
    prepare(raw, exec) {
      const caller = resolveCaller(exec)?.caller
      if (!caller || caller.role !== 'main')
        return toolError('scope_forbidden', {
          message: '后台建模批次需要有效主会话。',
          next_action: '返回主会话提交。',
        })
      const captured = snapshotJson(raw)
      if (!captured.ok || !isJsonRecord(captured.value)) return fail('批次只接收无损 JSON。')
      const args = captured.value
      if (
        args.kind !== 'headless' ||
        args.op !== 'modeling_batch' ||
        (args.action !== undefined && args.action !== 'submit') ||
        Object.keys(args).some((k) => !jobKeys.has(k))
      )
        return fail('后台建模批次不能混入脚本、文件或其他执行选项。')
      if (!validRoot(args.outdir))
        return fail('outdir 应为本机绝对目录，不能为根目录或包含上级路径。')
      if (!args.args || Buffer.byteLength(JSON.stringify(args.args)) > 16384)
        return fail('批次需要 1–32 个步骤且计划不超过 16 KiB。')
      const used = validateSteps(args.args, names())
      if (!used) return fail('动作未启用、参数不匹配、步骤重复或引用无效。')
      const id = randomUUID()
      const subdir = 'modeling-' + id
      const payload = JSON.stringify({
        caller_id: caller.id,
        job_id: id,
        allowed_ops: used,
        plan: args.args,
      })
      return {
        request: {
          action: 'submit',
          kind: 'headless',
          outdir: path.join(args.outdir, subdir),
          script_file: scriptFile,
          bootstrap: true,
          factory_startup: true,
          env: { DSH_MODELING_BATCH: payload },
          ...(args.timeout_ms !== undefined ? { timeout_ms: args.timeout_ms } : {}),
          ...(args.priority !== undefined ? { priority: args.priority } : {}),
        },
        resultDir: subdir + '/result',
        stillAllowed: () => {
          const fresh = resolveCaller(exec)?.caller
          const allowed = names()
          return (
            fresh?.role === 'main' &&
            fresh.id === caller.id &&
            used.every((op) => allowed.includes(op))
          )
        },
      }
    },
  }
}
