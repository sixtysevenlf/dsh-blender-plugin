/**
 * 替代 schemastery / @deepseek-ai/schemastery 的占位实现。
 *
 * 上游 contracts/tool.js 在模块载入期解析 schemastery，解析失败会打印
 * “降级加载：只注册一个诊断占位工具” —— 在本适配层里这句话是误导
 * （我们不经过 plugin.js，15 个工具照常注册）。因此提供一个满足形态判定
 * （.object 是函数）的占位实现，让 schemaResolve 成功、日志干净。
 *
 * 本适配层不用 schemastery 做参数校验：入参校验由 MCP 客户端按 inputSchema 完成。
 * 这些构造器返回可调用的恒等函数，仅为兼容上游的形态探测。
 */
const passthrough = (kind) => {
  const fn = (value) => value
  fn.kind = kind
  return fn
}

export const object = (shape) => {
  const fn = passthrough('object')
  fn.shape = shape
  return fn
}
export const string = () => passthrough('string')
export const number = () => passthrough('number')
export const integer = () => passthrough('integer')
export const boolean = () => passthrough('boolean')
export const any = () => passthrough('any')
export const array = (item) => {
  const fn = passthrough('array')
  fn.item = item
  return fn
}
export const union = (list) => {
  const fn = passthrough('union')
  fn.list = list
  return fn
}
export const literal = (value) => {
  const fn = passthrough('literal')
  fn.value = value
  return fn
}
export const optional = (inner) => {
  const fn = passthrough('optional')
  fn.inner = inner
  return fn
}

const z = { object, string, number, integer, boolean, any, array, union, literal, optional }

export default z
