/**
 * Bounded text capture metadata shared by worker and headless logs.
 * Tail text stays compatible with the old string tails while exposing byte counts.
 */
export interface TextCapture {
  tail: string
  totalBytes: number
  capturedBytes: number
  omittedBytes: number
  truncated: boolean
  cap: number
  path: string | null
}

export function createTextCapture(cap = 4000, path: string | null = null): TextCapture {
  return { tail: '', totalBytes: 0, capturedBytes: 0, omittedBytes: 0, truncated: false, cap, path }
}

export function appendTextCapture(current: TextCapture, chunk: string): TextCapture {
  const text = String(chunk ?? '')
  const incoming = Buffer.from(text, 'utf8')
  const cap = Math.max(1, current.cap)
  const combined = Buffer.concat([Buffer.from(current.tail, 'utf8'), incoming])
  const tailBuf = combined.length > cap ? combined.subarray(combined.length - cap) : combined
  const totalBytes = current.totalBytes + incoming.length
  const capturedBytes = offloadUtf8(tailBuf).length
  const omittedBytes = Math.max(0, totalBytes - capturedBytes)
  return {
    ...current,
    tail: tailBuf.toString('utf8'),
    totalBytes,
    capturedBytes,
    omittedBytes,
    truncated: omittedBytes > 0,
  }
}

/** Drop an incomplete leading UTF-8 sequence left behind by a byte slice. */
function offloadUtf8(buf: Buffer): Buffer {
  let start = 0
  while (start < buf.length && start < 3 && (buf[start] & 0xc0) === 0x80) start += 1
  return start > 0 ? buf.subarray(start) : buf
}

export function captureMeta(c: TextCapture): {
  totalBytes: number
  capturedBytes: number
  omittedBytes: number
  truncated: boolean
  cap: number
  path: string | null
  tail: string
} {
  return {
    totalBytes: c.totalBytes,
    capturedBytes: c.capturedBytes,
    omittedBytes: c.omittedBytes,
    truncated: c.truncated,
    cap: c.cap,
    path: c.path,
    tail: c.tail,
  }
}

export interface CaptureSummary {
  totalBytes: number
  capturedBytes: number
  omittedBytes: number
  truncated: boolean
  cap: number
  path: string | null
}

export function captureSummary(c: TextCapture): CaptureSummary {
  return {
    totalBytes: c.totalBytes,
    capturedBytes: c.capturedBytes,
    omittedBytes: c.omittedBytes,
    truncated: c.truncated,
    cap: c.cap,
    path: c.path,
  }
}
