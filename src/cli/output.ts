import { asRecord, asArray } from '../contracts/dynamic.js'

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
