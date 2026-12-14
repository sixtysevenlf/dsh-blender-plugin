import { gzipSync } from 'node:zlib'
import fs from 'node:fs'

/** Minimal ustar writer for test fixtures; paths are short (<100 bytes). */
export function writeTarGz(file: string, entries: Array<[string, Buffer]>): void {
  const chunks: Buffer[] = []
  for (const [name, content] of entries) {
    if (Buffer.byteLength(name) > 100) throw new Error('fixture path too long: ' + name)
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
    header.write(
      Math.floor(Date.now() / 1000)
        .toString(8)
        .padStart(11, '0') + '\0',
      136,
      12,
      'ascii',
    )
    header.write('        ', 148, 8, 'ascii')
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let sum = 0
    for (const byte of header) sum += byte
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
    chunks.push(header, content, Buffer.alloc((512 - (content.length % 512)) % 512))
  }
  chunks.push(Buffer.alloc(1024))
  fs.writeFileSync(file, gzipSync(Buffer.concat(chunks)))
}
