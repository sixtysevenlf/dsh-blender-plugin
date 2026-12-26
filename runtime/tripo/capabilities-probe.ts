import fs from 'node:fs'
import path from 'node:path'
import { invalidRequest } from './errors.js'
import { MANIFEST, normalizeFormat, formatInfo } from './capabilities-core.js'

export interface LocalFileInfo {
  path: string
  relativePath: string
  format: string
  kind: 'image' | 'model'
  size: number
}

export interface ProbeOptions {
  field?: string
  formats?: readonly string[]
  maxBytes?: number
  fileKind?: 'image' | 'model'
  allowedExtensions?: readonly string[]
  lowercaseExtensionOnly?: boolean
  rejectExtensions?: readonly string[]
}

export function containsPath(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

export function sniffFormat(header: Buffer, size: number): string | 'text' | 'unknown' {
  if (header.length === 0) return 'unknown'
  const starts = (bytes: number[]) => bytes.every((byte, index) => header[index] === byte)
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (starts([0xff, 0xd8, 0xff])) return 'jpeg'
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'webp'
  if (starts([0x42, 0x4d])) return 'bmp'
  if (starts([0x49, 0x49, 0x2a, 0x00]) || starts([0x4d, 0x4d, 0x00, 0x2a])) return 'tiff'
  if (header.subarray(0, 4).toString('ascii') === 'glTF') return 'glb'
  if (starts([0x50, 0x4b, 0x03, 0x04])) return 'zip'
  const text = header
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
  if (text.startsWith('Kaydara FBX Binary') || text.startsWith('FBX')) return 'fbx'
  if (text.startsWith('solid') || text.startsWith('SOLID')) return 'stl'
  if (text.startsWith('ply')) return 'ply'
  if (text.startsWith('PXR-USDC') || text.startsWith('#usda') || text.startsWith('USDA'))
    return 'usd'
  if (text.startsWith('{') || text.startsWith('[')) return 'text'
  if (size >= 84 && header.length >= 4) {
    // binary STL: 80-byte header + uint32 triangle count + 50 bytes per triangle
    // Header sniffing only has the first bytes, so recognise the 4-byte count later.
    return 'unknown'
  }
  if (!header.includes(0)) return 'text'
  return 'unknown'
}

export function signatureMatches(
  format: string,
  header: Buffer,
  size: number,
  filePath: string,
): boolean {
  const sig = sniffFormat(header, size)
  const textFormats = new Set(['gltf', 'obj'])
  if (format === 'png') return sig === 'png'
  if (format === 'jpeg') return sig === 'jpeg'
  if (format === 'webp') return sig === 'webp'
  if (format === 'bmp') return sig === 'bmp'
  if (format === 'tiff') return sig === 'tiff'
  if (format === 'glb') return sig === 'glb'
  if (format === '3mf' || format === 'usdz') return sig === 'zip'
  if (format === 'fbx') return sig === 'fbx'
  if (format === 'stl') {
    if (sig === 'stl') return true
    if (size >= 84) {
      try {
        const fd = fs.openSync(filePath, 'r')
        try {
          const count = Buffer.alloc(4)
          fs.readSync(fd, count, 0, 4, 80)
          const triangles = count.readUInt32LE(0)
          if (84 + triangles * 50 === size) return true
        } finally {
          fs.closeSync(fd)
        }
      } catch {
        return false
      }
    }
    return false
  }
  if (format === 'ply') return sig === 'ply'
  if (format === 'usd') return sig === 'usd'
  if (textFormats.has(format)) return sig === 'text'
  return false
}

export interface ProbedFileTarget {
  workspaceReal: string
  real: string
  stat: fs.Stats
}

export function resolveProbedFile(
  inputPath: string,
  workspaceDir: string,
  field: string,
): ProbedFileTarget {
  if (typeof inputPath !== 'string' || inputPath.trim().length === 0) {
    throw invalidRequest(field, 'file path must be a non-empty string')
  }
  if (inputPath.includes('\0')) throw invalidRequest(field, 'file path contains NUL')
  const segments = inputPath.split(/[\\/]+/)
  if (segments.includes('..')) throw invalidRequest(field, 'file path must not contain ..')
  const workspaceReal = fs.realpathSync(workspaceDir)
  const candidate = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(workspaceReal, inputPath)
  if (!containsPath(workspaceReal, candidate)) {
    throw invalidRequest(field, 'file path escapes the workspace')
  }
  let real: string
  try {
    real = fs.realpathSync(candidate)
  } catch {
    throw invalidRequest(field, 'file does not exist')
  }
  if (!containsPath(workspaceReal, real)) {
    throw invalidRequest(field, 'file path escapes the workspace')
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(real)
  } catch {
    throw invalidRequest(field, 'file is not readable')
  }
  if (!stat.isFile()) throw invalidRequest(field, 'path is not a regular file')
  if (stat.size <= 0) throw invalidRequest(field, 'file is empty')
  return { workspaceReal, real, stat }
}

export function validateProbedFormat(
  real: string,
  options: ProbeOptions,
  field: string,
): {
  rawExt: string
  format: string
  info: { kind: 'image' | 'model'; multipart: boolean; presign: boolean }
} {
  const rawExt = path.extname(real)
  if (!rawExt) throw invalidRequest(field, 'file has no extension')
  const originalExt = rawExt.slice(1)
  if (options.lowercaseExtensionOnly && originalExt !== originalExt.toLowerCase()) {
    throw invalidRequest(field, 'file extension must be lowercase')
  }
  if (options.rejectExtensions?.some((ext) => ext.toLowerCase() === rawExt.toLowerCase())) {
    throw invalidRequest(field, `file extension ${rawExt.toLowerCase()} is not supported`)
  }
  if (options.allowedExtensions && options.allowedExtensions.length > 0) {
    const lower = rawExt.toLowerCase()
    if (!options.allowedExtensions.some((ext) => ext.toLowerCase() === lower)) {
      throw invalidRequest(field, `file extension ${lower} is not supported`)
    }
  }
  const format = normalizeFormat(originalExt)
  const info = formatInfo(format)
  if (!info) throw invalidRequest(field, `unsupported file format: ${format}`)
  if (options.formats && options.formats.length > 0 && !options.formats.includes(format)) {
    throw invalidRequest(field, `file format ${format} is not accepted for ${field}`)
  }
  if (options.fileKind && info.kind !== options.fileKind) {
    throw invalidRequest(field, `file kind ${info.kind} is not accepted for ${field}`)
  }
  if (format === 'gltf' || format === 'obj') {
    // text formats are checked below through the header signature
  } else if (info.kind === 'image' && !['jpeg', 'png', 'webp', 'bmp', 'tiff'].includes(format)) {
    throw invalidRequest(field, `unsupported image format: ${format}`)
  }
  return { rawExt, format, info }
}

export function probeLocalFile(
  inputPath: string,
  workspaceDir: string,
  options: ProbeOptions = {},
): LocalFileInfo {
  const field = options.field ?? 'file'
  const { workspaceReal, real, stat } = resolveProbedFile(inputPath, workspaceDir, field)
  const { rawExt, format, info } = validateProbedFormat(real, options, field)
  const maxBytes =
    options.maxBytes ??
    (info.kind === 'image'
      ? MANIFEST.nonTask.files.productLimits.imageMaxBytes
      : MANIFEST.nonTask.files.productLimits.modelMaxBytes)
  if (stat.size > maxBytes) {
    throw invalidRequest(field, `file exceeds the ${maxBytes} byte limit`)
  }
  const header = Buffer.alloc(Math.min(64, stat.size))
  const fd = fs.openSync(real, 'r')
  try {
    fs.readSync(fd, header, 0, header.length, 0)
  } finally {
    fs.closeSync(fd)
  }
  if (!signatureMatches(format, header, stat.size, real)) {
    throw invalidRequest(field, `file content does not match extension ${rawExt.toLowerCase()}`)
  }
  return {
    path: real,
    relativePath: path.relative(workspaceReal, real).split(path.sep).join('/'),
    format,
    kind: info.kind,
    size: stat.size,
  }
}
