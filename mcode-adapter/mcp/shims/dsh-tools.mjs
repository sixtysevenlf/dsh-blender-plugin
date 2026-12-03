/**
 * 替代 @deepseek-ai/dsh-tools 的最小实现。
 *
 * 上游 contracts/tool.js 的 vTool() 只用 defineTool() 做运行期校验并原样返回工具定义
 * （见 vendor/dsh-blender-plugin/lib/contracts/tool.js）。这里保留同样的契约：
 * name 必须是非空字符串、execute 必须是函数，其余字段原样透传给 MCP 层。
 */
export function defineTool(options) {
  if (!options || typeof options !== 'object') {
    throw new TypeError('defineTool: options must be an object')
  }
  if (typeof options.name !== 'string' || options.name.length === 0) {
    throw new TypeError('defineTool: options.name must be a non-empty string')
  }
  if (typeof options.execute !== 'function') {
    throw new TypeError('defineTool: options.execute must be a function')
  }
  return options
}

export default { defineTool }
