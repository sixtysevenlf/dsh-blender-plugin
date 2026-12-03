/**
 * Node module resolve hook：把上游宿主专用包名映射到本地 shim。
 *
 * 通过 node:module 的 register() 注册（Node >= 20.6；本包要求 >= 24.9）。
 * 只映射三个名字，其余解析原样交给 Node：
 *   @deepseek-ai/dsh-tools      -> ./shims/dsh-tools.mjs   （defineTool）
 *   @deepseek-ai/schemastery    -> ./shims/schemastery.mjs （形态占位）
 *   schemastery                 -> ./shims/schemastery.mjs
 */
const SHIMS = new Map([
  ['@deepseek-ai/dsh-tools', new URL('./shims/dsh-tools.mjs', import.meta.url).href],
  ['@deepseek-ai/schemastery', new URL('./shims/schemastery.mjs', import.meta.url).href],
  ['schemastery', new URL('./shims/schemastery.mjs', import.meta.url).href],
])

export async function resolve(specifier, context, nextResolve) {
  const url = SHIMS.get(specifier)
  if (url) return { url, format: 'module', shortCircuit: true }
  return nextResolve(specifier, context)
}
