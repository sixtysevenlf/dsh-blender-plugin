// Incremental Server-Sent Events parser for mask session messages.
// Handles arbitrary chunk boundaries (including split CRLF and UTF-8),
// comments/pings, multiline data, empty-line dispatch, and flushes a trailing
// event when the stream ends without a final blank line.

export interface TripoSseRawEvent {
  event: string
  data: string
}

export type TripoSseListener = (event: TripoSseRawEvent) => void

export class TripoSseParser {
  private readonly decoder = new TextDecoder()
  private buffer = ''
  private eventName = ''
  private dataLines: string[] = []
  private completed = false
  private started = false
  private readonly onEvent: TripoSseListener

  constructor(onEvent: TripoSseListener) {
    this.onEvent = onEvent
  }

  push(chunk: string | Uint8Array): void {
    if (this.completed) return
    let text: string
    if (typeof chunk === 'string') {
      text = chunk
    } else {
      text = this.decoder.decode(chunk, { stream: true })
    }
    if (!this.started) {
      this.started = true
      if (text.startsWith('\uFEFF')) text = text.slice(1)
    }
    this.buffer += text
    this.consume(false)
  }

  end(): void {
    if (this.completed) return
    this.completed = true
    const tail = this.decoder.decode()
    if (tail) this.buffer += tail
    this.consume(true)
    if (this.buffer.length > 0) {
      const line = this.buffer
      this.buffer = ''
      this.processLine(line)
    }
    this.dispatch()
  }

  private consume(atEnd: boolean): void {
    for (;;) {
      let lineEnd = -1
      let separatorLength = 0
      for (let index = 0; index < this.buffer.length; index += 1) {
        const char = this.buffer[index]
        if (char === '\n') {
          lineEnd = index
          separatorLength = 1
          break
        }
        if (char === '\r') {
          if (index === this.buffer.length - 1 && !atEnd) {
            // Wait: this CR may be the first half of a CRLF split across chunks.
            return
          }
          lineEnd = index
          separatorLength = this.buffer[index + 1] === '\n' ? 2 : 1
          break
        }
      }
      if (lineEnd === -1) return
      const line = this.buffer.slice(0, lineEnd)
      this.buffer = this.buffer.slice(lineEnd + separatorLength)
      this.processLine(line)
    }
  }

  private processLine(line: string): void {
    if (line.length === 0) {
      this.dispatch()
      return
    }
    if (line.startsWith(':')) return // comment / keep-alive ping
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') {
      this.eventName = value
    } else if (field === 'data') {
      this.dataLines.push(value)
    }
    // id/retry/unknown fields are ignored.
  }

  private dispatch(): void {
    if (this.dataLines.length === 0) {
      this.eventName = ''
      return
    }
    const eventName = this.eventName || 'message'
    const data = this.dataLines.join('\n')
    this.eventName = ''
    this.dataLines = []
    this.onEvent({ event: eventName, data })
  }
}

/** Parse one complete SSE text (useful for fixtures and tests). */
export function parseTripoSseText(text: string): TripoSseRawEvent[] {
  const events: TripoSseRawEvent[] = []
  const parser = new TripoSseParser((event) => events.push(event))
  parser.push(text)
  parser.end()
  return events
}
