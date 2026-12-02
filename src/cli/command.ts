import { PLUGIN_VERSION } from '../constants.js'
import { errorMessage } from '../contracts/dynamic.js'
import { resolveHttpPort, setPaused } from '../host/backend/index.js'
import { globalOptions, parseToolArgs, resolveTool, toolHelp } from './arguments.js'
import { GatewayError, readyGateway, stopGateway } from './gateway.js'
import { cliExec, cliTools } from './host.js'
import { renderOutput, toolExitCode, toolOutput } from './output.js'

interface Invocation {
  tool: string
  failureExit: number
}

function helpText(tools: ReturnType<typeof cliTools>, name?: string): string {
  if (name) return toolHelp(resolveTool(tools, name))
  return [
    'dsh-blender <tool> [--input file|-] [--json] [--out-dir dir] [--no-start]',
    ...tools.keys(),
    'dsh-blender gateway start|status|stop',
    'dsh-blender help <tool>',
  ].join('\n')
}

async function dispatch(argv: string[], call: Invocation) {
  const { json, noStart, outDir, rest } = globalOptions(argv)
  const [name = 'help', ...flags] = rest
  if (name === '--version' && flags.length === 0)
    return {
      exitCode: 0,
      output: json ? JSON.stringify({ version: PLUGIN_VERSION }) : PLUGIN_VERSION,
    }
  const port = resolveHttpPort()
  if (name === 'gateway') {
    call.tool = name
    const [action] = flags
    if (flags.length !== 1 || !['start', 'stop', 'status'].includes(action))
      throw new Error('Usage: dsh-blender gateway start|status|stop')
    call.failureExit = 3
    const health = await readyGateway(port, action === 'start')
    const result = action === 'stop' ? await stopGateway(port, health) : health
    return { exitCode: 0, output: JSON.stringify(result, null, json ? undefined : 2) }
  }
  const tools = cliTools(port, outDir)
  const help = name === 'help' || name === '--help'
  if (help || (flags.length === 1 && flags[0] === '--help')) {
    if (help && flags.length > 1) throw new Error('Usage: dsh-blender help [tool]')
    const message = helpText(tools, help ? flags[0] : name)
    return { exitCode: 0, output: json ? JSON.stringify({ help: message }) : message }
  }
  call.tool = name.startsWith('blender_') ? name : 'blender_' + name
  const definition = resolveTool(tools, name)
  const args = await parseToolArgs(definition, flags)
  call.failureExit = 3
  await readyGateway(port, !noStart)
  // If the Gateway disappears after preflight, never launch an attached child.
  setPaused(true)
  call.failureExit = 1
  const output = toolOutput(call.tool, await definition.execute(args, cliExec()))
  return { exitCode: toolExitCode(output), output: renderOutput(output, json) }
}

export async function runCli(argv: string[]) {
  const call = { tool: '', failureExit: 2 }
  try {
    const { exitCode, output } = await dispatch(argv, call)
    return { exitCode, stdout: output + '\n', stderr: '' }
  } catch (error) {
    const exitCode = call.failureExit
    const message = errorMessage(error)
    if (!argv.includes('--json')) return { exitCode, stdout: '', stderr: message + '\n' }
    const code =
      error instanceof GatewayError ? error.code : exitCode === 2 ? 'INVALID_ARGS' : 'tool_error'
    const fix =
      error instanceof GatewayError
        ? error.fix
        : exitCode === 2
          ? 'Run dsh-blender help <tool>.'
          : 'Check the tool arguments and Gateway.'
    const output = {
      ok: false,
      tool: call.tool,
      text: message,
      images: [],
      error: { code, message, fix },
      result: null,
    }
    return { exitCode, stdout: JSON.stringify(output) + '\n', stderr: '' }
  }
}
