/**
 * 1.35 Host transport for locked first-party recipe names on the supervised
 * /act write route. Slice 8.8 is an independent opt-in: disabled returns
 * undefined (legacy path preserved); enabled routes the existing protected public
 * names through the closed {version, recipe, input} envelope, reusing the real
 * Host caller proof, session resolution, lease/py lock and exclusive scope.
 * Degraded/missing runtime or transport failure fails closed and never falls
 * back to the legacy write path.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { GatewayBinding } from '../../host/gateway-binding.js'
import {
  withSupervisedModelingCall,
  type SupervisedModelingCallGuard,
} from '../../host/backend/delegation-channel.js'
import type { RecipeModelingBinding } from '../../tools/op/execute.js'
import { KERNEL_ACT_TIMEOUT_MS, kernelRuntimePaths } from '../../tools/op/plan.js'
import { planEnvelope } from '../../tools/op/plan-response.js'
import { requireReadySession } from '../../tools/shared/session.js'
import type { WorkflowSelectors } from '../rollout.js'
import {
  failureDomain,
  mapGatewayFailure,
  resolveCaller,
  resolveKernelReadiness,
} from './kernel-transport.js'
import { isPlainRecord } from './registry.js'
import { GENERATOR_PERSISTENCE, recipeReceiptValid } from './recipe-receipt.js'

export const RECIPE_NAMES = [
  'blockout_base',
  'blockout_batch',
  'shape_revolve',
  'plan_build',
  'pipe_run',
] as const
const protectedNames = [...RECIPE_NAMES, ...Object.keys(GENERATOR_PERSISTENCE)]
type RecipeName = (typeof RECIPE_NAMES)[number] | keyof typeof GENERATOR_PERSISTENCE
const DRY_RUN_ALLOWED = new Set<RecipeName>(['plan_build', 'pipe_run', 'asm_repair', 'fix_clash'])
const FORBIDDEN_INPUT_KEYS = new Set([
  'caller',
  'session',
  'scope',
  'trusted',
  'trusted_context',
  'context',
  'authorization',
  'authorized',
  'identity',
  'agent',
  'agent_id',
  'role',
  'owner',
  'callback',
  'callbacks',
  'callback_url',
  'executor',
  'delegate',
  'handler',
  'hook',
  'hooks',
  'on_complete',
  'on_error',
  'write_scope',
  'checkpoint',
  'decision_grant',
  'public_key',
  'user_accepted',
  'grant',
  'grant_token',
  'human_decision',
])

function hasForbiddenInputKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasForbiddenInputKey)
  if (!isPlainRecord(value)) return false
  return Object.entries(value).some(
    ([key, item]) => FORBIDDEN_INPUT_KEYS.has(key) || hasForbiddenInputKey(item),
  )
}

function isRecipeName(value: unknown): value is RecipeName {
  return typeof value === 'string' && protectedNames.includes(value)
}

function recipeDisabled(): undefined {
  return undefined
}

function recipeEnabled(): true {
  return true
}

function recipeEntryPath(): string {
  const { kernelPath } = kernelRuntimePaths()
  return path.join(path.dirname(path.dirname(kernelPath)), 'recipes', 'entry.py')
}

function requiredRecipeFiles(): string[] {
  const { kernelPath } = kernelRuntimePaths()
  const modeling = path.dirname(path.dirname(kernelPath))
  return [
    'recipes/entry.py',
    'recipes/__init__.py',
    'recipes/common.py',
    'recipes/replacement.py',
    'recipes/generators.py',
    'recipes/cuts.py',
    'recipes/repair.py',
    'recipes/surface.py',
    '../geometry/surface/objects.py',
    '../assembly/vehicle/base.py',
    '../assembly/vehicle/loft.py',
    '../assembly/vehicle/panels.py',
    '../assembly/human.py',
    '../assembly/assembly/repair.py',
    'recipes/blockout.py',
    'recipes/revolve.py',
    'recipes/plan_build.py',
    '../geometry/blockout/ops.py',
    '../geometry/blockout/api.py',
    '../geometry/shapegen.py',
    '../workflow/plan.py',
    '../workflow/pipeline.py',
    '../kernel/kit.py',
    'actions/protected_effects.py',
    'immediate/common.py',
    'immediate/primitives.py',
    'effects/spec.py',
    'effects/args.py',
    'effects/handlers.py',
  ].map((relative) => path.join(modeling, relative))
}

function recipeDispatcherPath(): string {
  const { gatewayPath } = kernelRuntimePaths()
  return path.join(path.dirname(gatewayPath), 'core', 'dispatcher', 'recipe.js')
}

/** Require the real packaged Gateway recipe dispatcher, kernel and Python entry. */
export function resolveRecipeReadiness(): boolean {
  const kernel = resolveKernelReadiness()
  if (
    !kernel.ready ||
    !kernel.ops.includes('modeling_box_create') ||
    !kernel.ops.includes('modeling_effect_add') ||
    !kernel.ops.includes('modeling_boolean_cut') ||
    !kernel.ops.includes('modeling_slots_cut')
  )
    return false
  if (!existsSync(recipeEntryPath())) return false
  if (!requiredRecipeFiles().every((file) => existsSync(file))) return false
  const dispatcher = recipeDispatcherPath()
  if (!existsSync(dispatcher)) return false
  try {
    const text = readFileSync(dispatcher, 'utf8')
    return text.includes('recipeInstruction') && protectedNames.every((name) => text.includes(name))
  } catch {
    return false
  }
}

function toolValue(recipe: string, receipt: Record<string, unknown>): Record<string, unknown> {
  return {
    text: JSON.stringify(receipt, null, 1),
    envelope: planEnvelope(recipe, receipt),
  }
}

function rejected(recipe: string, code: string): Record<string, unknown> {
  return toolValue(recipe, {
    ...(failureDomain(code) as unknown as Record<string, unknown>),
    op: recipe,
  })
}

function unknownOutcome(recipe: string): Record<string, unknown> {
  return toolValue(recipe, {
    ...(failureDomain(
      'modeling_recovery_required',
      'unknown',
      'needs_recovery',
    ) as unknown as Record<string, unknown>),
    op: recipe,
  })
}

function callLive(
  exec: unknown,
  caller: { readonly id: string; readonly role: 'main' | 'sub' },
  link: NonNullable<ReturnType<typeof resolveCaller>>['link'],
): boolean {
  const signal = isPlainRecord(exec) ? exec.signal : undefined
  if (signal instanceof AbortSignal && signal.aborted) return false
  if (caller.role === 'sub') return link !== null && link.live()
  return link === null
}

async function resolveSession(
  binding: GatewayBinding,
  requested: string | null,
): Promise<{ id: string; instanceId: string } | null> {
  try {
    const ready = await requireReadySession(binding, undefined, requested ?? undefined)
    if (!ready.ok) return null
    const id = String(ready.session.id || '')
    const instanceId = String(ready.instanceId || '')
    return id && instanceId ? { id, instanceId } : null
  } catch {
    return null
  }
}

type Invocation =
  | { ok: true; recipe: RecipeName; input: Record<string, unknown>; sessionId: string | null }
  | { ok: false; value: Record<string, unknown> }

function validateInvocation(rawArgs: unknown): Invocation {
  const args = isPlainRecord(rawArgs) ? rawArgs : {}
  const recipe = typeof args.op === 'string' ? args.op : ''
  if (!isRecipeName(recipe)) return { ok: false, value: rejected(recipe, 'unsupported') }
  if (!isPlainRecord(args.input)) return { ok: false, value: rejected(recipe, 'invalid_params') }
  let input = args.input
  if (Object.hasOwn(GENERATOR_PERSISTENCE, recipe) && Object.hasOwn(input, 'args')) {
    const nested = input.args
    if (!isPlainRecord(nested) || Object.keys(nested).some((key) => Object.hasOwn(input, key))) {
      return { ok: false, value: rejected(recipe, 'invalid_params') }
    }
    input = { ...input, ...nested }
    delete input.args
  }
  if (Object.hasOwn(input, 'dry_run')) {
    if (typeof input.dry_run !== 'boolean')
      return { ok: false, value: rejected(recipe, 'invalid_params') }
    if (input.dry_run && !DRY_RUN_ALLOWED.has(recipe)) {
      return { ok: false, value: rejected(recipe, 'invalid_params') }
    }
  }
  const checked = { ...input }
  if ((recipe === 'asm_repair' || recipe === 'fix_clash') && Object.hasOwn(input, 'scope')) {
    const names = Array.isArray(input.scope) ? input.scope : [input.scope]
    if (!names.length || !names.every((item) => typeof item === 'string' && item.trim())) {
      return { ok: false, value: rejected(recipe, 'invalid_params') }
    }
    delete checked.scope
  }
  if (hasForbiddenInputKey(checked)) return { ok: false, value: rejected(recipe, 'invalid_params') }
  if (recipe === 'blockout_batch' && input.cleanup !== false) {
    return { ok: false, value: rejected(recipe, 'invalid_params') }
  }
  const sessionId =
    typeof args.session_id === 'string' && args.session_id.trim() ? args.session_id.trim() : null
  return { ok: true, recipe, input, sessionId }
}

function buildRecipeBinding(
  binding: GatewayBinding,
  workflow: WorkflowSelectors,
): RecipeModelingBinding {
  return {
    recipes: [...protectedNames],
    availableRecipes: () => [...protectedNames],
    async invoke(rawArgs, exec) {
      // Capability loss takes precedence over per-recipe validation, including batch cleanup.
      const op = typeof rawArgs.op === 'string' ? rawArgs.op : ''
      if (
        !isRecipeName(op) ||
        workflow.recipeActions(recipeDisabled, recipeEnabled) !== true ||
        !resolveRecipeReadiness()
      ) {
        return rejected(op, 'unsupported')
      }
      const parsed = validateInvocation(rawArgs)
      if (!parsed.ok) return parsed.value
      const { recipe, input, sessionId } = parsed
      const resolved = resolveCaller(exec)
      if (!resolved) return rejected(recipe, 'caller_identity_required')
      const session = await resolveSession(binding, sessionId)
      if (!session) return rejected(recipe, sessionId ? 'session_not_ready' : 'session_required')
      const body = {
        modeling: { version: 1, recipe, input },
        sessionId: session.id,
        instanceId: session.instanceId,
        py: true,
        write_scope: 'exclusive',
      }
      let reply: Record<string, unknown>
      try {
        const guard: SupervisedModelingCallGuard = {
          isLive: () => callLive(exec, resolved.caller, resolved.link),
          ...(resolved.link ? { link: resolved.link } : {}),
        }
        const result = await withSupervisedModelingCall(guard, () =>
          binding.client.requestJson<Record<string, unknown>>({
            method: 'POST',
            path: '/act',
            body,
            timeoutMs: KERNEL_ACT_TIMEOUT_MS,
          }),
        )
        reply = result.ok
          ? isPlainRecord(result.value)
            ? result.value
            : { ok: false, code: 'backend_error' }
          : { ...result.failure }
      } catch {
        return unknownOutcome(recipe)
      }
      if (reply.ok === true && reply.op === recipe && isPlainRecord(reply.result)) {
        const receipt = reply.result as unknown as Record<string, unknown>
        if (recipeReceiptValid(recipe, input, receipt)) return toolValue(recipe, receipt)
        return unknownOutcome(recipe)
      }
      const mapped = mapGatewayFailure(recipe, 'write', reply)
      return toolValue(recipe, {
        ...(mapped as unknown as Record<string, unknown>),
        op: recipe,
      })
    },
    render(value) {
      const record = isPlainRecord(value) ? value : {}
      const blocks: Array<{ type: 'text'; text: string }> = []
      if (isPlainRecord(record.envelope))
        blocks.push({ type: 'text', text: JSON.stringify(record.envelope) })
      blocks.push({ type: 'text', text: typeof record.text === 'string' ? record.text : '' })
      return blocks
    },
  }
}

/** Create the recipe transport only when slice 8.8 is enabled for this target. */
export function createRecipeTransport(
  binding: GatewayBinding,
  workflow: WorkflowSelectors,
): RecipeModelingBinding | undefined {
  return workflow.recipeActions(
    () => undefined,
    () => buildRecipeBinding(binding, workflow),
  )
}
