/**
 * 1.35 closed recipe envelope for the existing authenticated /act write route.
 *
 * Locked legacy names and generator adapters are forwarded only as a separate
 * closed modeling object {version, recipe, input}; this module owns validation
 * and the fixed Python instruction. It never assembles caller-supplied trust.
 */
import type { FailureCode } from '#shared/protocol/failure.js'

export const RECIPE_PROTOCOL_VERSION = 1
export const RECIPE_RESULT_MARKER = 'MODELING_RESULT '
export const LOCKED_RECIPES = [
  'blockout_base',
  'blockout_batch',
  'shape_revolve',
  'plan_build',
  'pipe_run',
] as const
const protectedRecipes = [
  ...LOCKED_RECIPES,
  'surface_loft',
  'vehicle_base',
  'vehicle_loft',
  'vehicle_panels',
  'vehicle_regions',
  'shape_loft',
  'shape_panels',
  'shape_regions',
  'human_base',
  'human_head',
  'asm_repair',
  'fix_clash',
] as const
export type LockedRecipe = (typeof protectedRecipes)[number]

const MODELING_KEYS = ['version', 'recipe', 'input'] as const
const ACT_KEYS = ['modeling', 'sessionId', 'instanceId', 'py', 'write_scope'] as const
const OWN = Object.prototype.hasOwnProperty

export interface RecipeRequest {
  readonly recipe: LockedRecipe
  readonly input: Record<string, unknown>
  readonly sessionId: string
  readonly instanceId: string
}

export interface RecipeBoundContext {
  readonly caller: { readonly id: string; readonly role: 'main' | 'sub' }
  readonly session: { readonly id: string; readonly active: true; readonly authorized: true }
  readonly scope: { readonly id: string; readonly kind: 'exclusive' }
}

export type RecipeValidation =
  | { ok: true; request: RecipeRequest }
  | { ok: false; code: FailureCode; message: string; recipe?: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every((key) => OWN.call(value, key))
}

function validIdentifier(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false
  if (value.trim() !== value) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

export function isLockedRecipe(value: unknown): value is LockedRecipe {
  return typeof value === 'string' && (protectedRecipes as readonly string[]).includes(value)
}

export function hasRecipeField(payload: Record<string, unknown>): boolean {
  if (!OWN.call(payload, 'modeling')) return false
  const modeling = payload.modeling
  return isRecord(modeling) && OWN.call(modeling, 'recipe')
}

/** Validate the closed /act recipe envelope; /plan is rejected by the caller. */
export function validateRecipeRequest(payload: Record<string, unknown>): RecipeValidation {
  if (!exactKeys(payload, ACT_KEYS)) {
    return {
      ok: false,
      code: 'invalid_params',
      message: 'recipe request must use the closed act envelope',
    }
  }
  if (payload.py !== true || payload.write_scope !== 'exclusive') {
    return {
      ok: false,
      code: 'invalid_params',
      message: 'recipe write requires py:true and write_scope:exclusive',
    }
  }
  const modeling = payload.modeling
  if (!isRecord(modeling) || !exactKeys(modeling, MODELING_KEYS)) {
    return { ok: false, code: 'invalid_params', message: 'recipe must be a closed object' }
  }
  if (modeling.version !== RECIPE_PROTOCOL_VERSION) {
    return { ok: false, code: 'invalid_params', message: 'recipe.version must be 1' }
  }
  const recipe = modeling.recipe
  if (!isLockedRecipe(recipe)) {
    return {
      ok: false,
      code: 'unsupported',
      message: 'recipe is not a locked first-party plan name',
      ...(typeof recipe === 'string' ? { recipe } : {}),
    }
  }
  if (!isRecord(modeling.input)) {
    return { ok: false, code: 'invalid_params', message: 'recipe.input must be an object', recipe }
  }
  if (!validIdentifier(payload.sessionId) || !validIdentifier(payload.instanceId)) {
    return {
      ok: false,
      code: 'invalid_params',
      message: 'sessionId and instanceId are required',
      recipe,
    }
  }
  return {
    ok: true,
    request: {
      recipe,
      input: modeling.input,
      sessionId: payload.sessionId,
      instanceId: payload.instanceId,
    },
  }
}

/** Fixed protected Python call: recipe/input and trusted context travel as separate JSON data. */
export function recipeInstruction(request: RecipeRequest, context: RecipeBoundContext): string {
  const payloadLiteral = JSON.stringify(
    JSON.stringify({ recipe: request.recipe, input: request.input }),
  )
  const contextLiteral = JSON.stringify(JSON.stringify(context))
  return [
    'import json as _dsh_recipe_json',
    'from dsh_blender_runtime.modeling.recipes import entry as _dsh_recipe_entry',
    '_dsh_recipe_payload = _dsh_recipe_json.loads(' + payloadLiteral + ')',
    '_dsh_recipe_context = _dsh_recipe_json.loads(' + contextLiteral + ')',
    '_dsh_recipe_result = _dsh_recipe_entry.execute(_dsh_recipe_payload["recipe"], _dsh_recipe_payload["input"], _dsh_recipe_context)',
    'print("MODELING_RESULT " + _dsh_recipe_json.dumps({"op": _dsh_recipe_payload["recipe"], "result": _dsh_recipe_result}, ensure_ascii=False))',
  ].join('\n')
}
