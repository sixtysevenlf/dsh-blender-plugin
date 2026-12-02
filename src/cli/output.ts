import { GatewayError } from './gateway.js'
import { asRecord, asArray, errorMessage } from '../contracts/dynamic.js'

export function toolOutput(tool: string, result: unknown) {
  const raw = asRecord(result),
    envelope = asRecord(raw.envelope)
  const detail = asRecord(envelope.error)
  const error =
    typeof detail.code === 'string' ? { ...detail, fix: envelope.fix ?? detail.next_action } : null
  const images = [raw.image, ...asArray(raw.images)]
    .map((ref) => asRecord(ref).attachmentId)
    .filter((id): id is string => typeof id === 'string')
  return { ok: !error, tool, text: String(raw.text ?? ''), images, error, result }
}

export function renderOutput(output: ReturnType<typeof toolOutput>, json: boolean): string {
  return json
    ? JSON.stringify(output)
    : [output.text, ...output.images.map((file) => 'IMAGE ' + file)].join('\n')
}

export function toolExitCode(output: ReturnType<typeof toolOutput>): number {
  if (output.ok) return 0
  const code = asRecord(output.error).code
  return ['gateway_unreachable', 'backend_unreachable', 'GATEWAY_IN_USE'].includes(String(code))
    ? 3
    : 1
}

export function failureOutput(tool: string, error: unknown, exitCode: number) {
  const message = errorMessage(error)
  const code =
    error instanceof GatewayError ? error.code : exitCode === 2 ? 'INVALID_ARGS' : 'tool_error'
  const fix =
    error instanceof GatewayError
      ? error.fix
      : exitCode === 2
        ? 'Run dsh-blender help <tool>.'
        : 'Check the tool arguments and Gateway.'
  return {
    ok: false,
    tool,
    text: message,
    images: [],
    error: { code, message, fix },
    result: null,
  }
}
