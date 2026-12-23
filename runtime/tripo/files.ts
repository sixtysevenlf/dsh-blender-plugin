// File upload routing for the format × mode upload matrix. Validation stays
// local (zero HTTP) until the file, mode and workspace boundary are proven.
import fs from 'node:fs'
import path from 'node:path'
import {
  filesManifest,
  formatInfo,
  isFileToken,
  normalizeFormat,
} from './capabilities.js'
import { invalidRequest, TripoModuleError } from './errors.js'
import type { TripoTransport } from './transport.js'
import type { TripoFileInput, TripoFileTokenView } from './types.js'

export type TripoFileUploadMode = 'auto' | 'multipart' | 'presign'

export interface TripoFileUploadOptions {
  mode?: TripoFileUploadMode
  signal?: AbortSignal
}

interface UploadFileInfo {
  path: string
  format: string
  kind: 'image' | 'model'
  size: number
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function containsPath(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  )
}

function requireWorkspaceDir(workspaceDir: unknown): string {
  if (typeof workspaceDir !== 'string' || workspaceDir.trim().length === 0) {
    throw invalidRequest('workspaceDir', 'workspaceDir is required')
  }
  let real: string
  try {
    real = fs.realpathSync(workspaceDir)
  } catch {
    throw invalidRequest('workspaceDir', 'workspaceDir does not exist')
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(real)
  } catch {
    throw invalidRequest('workspaceDir', 'workspaceDir is not accessible')
  }
  if (!stat.isDirectory()) {
    throw invalidRequest('workspaceDir', 'workspaceDir must be a directory')
  }
  return real
}

function startsWithBytes(header: Buffer, bytes: readonly number[]): boolean {
  return bytes.every((byte, index) => header[index] === byte)
}

function headerText(header: Buffer): string {
  return header.toString('utf8').replace(/^\uFEFF/, '').trimStart()
}

function matchesSignature(format: string, header: Buffer, size: number, filePath: string): boolean {
  const ascii = header.toString('ascii')
  switch (format) {
    case 'png':
      return startsWithBytes(header, PNG_SIGNATURE)
    case 'jpeg':
      return startsWithBytes(header, [0xff, 0xd8, 0xff])
    case 'webp':
      return (
        header.length >= 12 &&
        ascii.slice(0, 4) === 'RIFF' &&
        ascii.slice(8, 12) === 'WEBP'
      )
    case 'bmp':
      return startsWithBytes(header, [0x42, 0x4d])
    case 'tiff':
      return (
        startsWithBytes(header, [0x49, 0x49, 0x2a, 0x00]) ||
        startsWithBytes(header, [0x4d, 0x4d, 0x00, 0x2a])
      )
    case 'glb':
      return ascii.slice(0, 4) === 'glTF'
    case '3mf':
    case 'usdz':
      return startsWithBytes(header, [0x50, 0x4b, 0x03, 0x04]) || startsWithBytes(header, [0x50, 0x4b, 0x05, 0x06])
    case 'fbx': {
      const text = headerText(header)
      return text.startsWith('Kaydara FBX Binary') || text.startsWith('FBX')
    }
    case 'gltf': {
      const text = headerText(header)
      return text.startsWith('{') || text.startsWith('[')
    }
    case 'obj': {
      const text = headerText(header)
      if (/^(?:#|v\s|vn\s|vt\s|vp\s|f\s|l\s|p\s|o\s|g\s|s\s|mtllib\s|usemtl\s)/.test(text)) return true
      return header.length > 0 && !header.includes(0)
    }
    case 'stl': {
      const text = headerText(header)
      if (text.startsWith('solid') || text.startsWith('SOLID')) return true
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
    default:
      return false
  }
}

function probeUploadFile(inputPath: string, workspaceDir: string): UploadFileInfo {
  const field = 'path'
  if (typeof inputPath !== 'string' || inputPath.trim().length === 0) {
    throw invalidRequest(field, 'file path must be a non-empty string')
  }
  if (inputPath.includes('\0')) throw invalidRequest(field, 'file path contains NUL')
  if (inputPath.split(/[\\/]+/).includes('..')) {
    throw invalidRequest(field, 'file path must not contain ..')
  }
  const candidate = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(workspaceDir, inputPath)
  if (!containsPath(workspaceDir, candidate)) {
    throw invalidRequest(field, 'file path escapes the workspace')
  }
  let real: string
  try {
    real = fs.realpathSync(candidate)
  } catch {
    throw invalidRequest(field, 'file does not exist')
  }
  if (!containsPath(workspaceDir, real)) {
    throw invalidRequest(field, 'file path escapes the workspace')
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(real)
  } catch {
    throw invalidRequest(field, 'file is not accessible')
  }
  if (!stat.isFile()) throw invalidRequest(field, 'path is not a regular file')
  if (stat.size <= 0) throw invalidRequest(field, 'file is empty')
  const rawExtension = path.extname(real)
  if (!rawExtension) throw invalidRequest(field, 'file has no extension')
  const format = normalizeFormat(rawExtension)
  const matrix = formatInfo(format)
  if (!matrix) throw invalidRequest(field, `unsupported file format: ${format}`)
  const limits = filesManifest().productLimits
  const maxBytes = matrix.kind === 'image' ? limits.imageMaxBytes : limits.modelMaxBytes
  if (stat.size > maxBytes) {
    throw invalidRequest(field, `file exceeds the ${maxBytes} byte limit`)
  }
  const header = Buffer.alloc(Math.min(64, stat.size))
  let fd: number
  try {
    fd = fs.openSync(real, 'r')
  } catch {
    throw invalidRequest(field, 'file is not readable')
  }
  try {
    fs.readSync(fd, header, 0, header.length, 0)
  } catch {
    throw invalidRequest(field, 'file is not readable')
  } finally {
    fs.closeSync(fd)
  }
  if (!matchesSignature(format, header, stat.size, real)) {
    throw invalidRequest(field, `file content does not match extension ${rawExtension.toLowerCase()}`)
  }
  return {
    path: real,
    format,
    kind: matrix.kind,
    size: stat.size,
  }
}

function validateFileInput(input: unknown): UploadFileInfo {
  if (!isRecord(input)) {
    throw invalidRequest('input', 'file input must be an object')
  }
  const workspaceDir = requireWorkspaceDir(input.workspaceDir)
  const info = probeUploadFile(input.path as string, workspaceDir)
  if (input.format !== undefined) {
    if (typeof input.format !== 'string') {
      throw invalidRequest('format', 'format must be a string')
    }
    if (input.format.trim().length === 0) {
      throw invalidRequest('format', 'format must not be empty')
    }
    const declared = normalizeFormat(input.format)
    if (!formatInfo(declared)) {
      throw invalidRequest('format', `unsupported file format: ${declared}`, {
        format: declared,
      })
    }
    if (declared !== info.format) {
      throw invalidRequest(
        'format',
        `declared format ${declared} does not match file format ${info.format}`,
        { format: declared, detected: info.format },
      )
    }
  }
  return info
}

function resolveUploadMode(info: UploadFileInfo, requested: unknown): 'multipart' | 'presign' {
  const mode = requested ?? 'auto'
  if (mode !== 'auto' && mode !== 'multipart' && mode !== 'presign') {
    throw invalidRequest('mode', `unsupported upload mode: ${String(mode)}`, {
      mode: typeof mode === 'string' ? mode : null,
    })
  }
  const matrix = formatInfo(info.format)
  if (!matrix) {
    throw invalidRequest('format', `unsupported file format: ${info.format}`, {
      format: info.format,
    })
  }
  if (mode === 'multipart') {
    if (!matrix.multipart) {
      throw invalidRequest(
        'mode',
        `multipart upload is not supported for ${info.format}`,
        { format: info.format, mode },
      )
    }
    return 'multipart'
  }
  if (mode === 'presign') {
    if (!matrix.presign) {
      throw invalidRequest('mode', `presign upload is not supported for ${info.format}`, {
        format: info.format,
        mode,
      })
    }
    return 'presign'
  }
  const threshold = filesManifest().productLimits.multipartAutoThresholdBytes
  if (matrix.multipart && (matrix.kind === 'image' || info.size <= threshold)) {
    return 'multipart'
  }
  if (matrix.presign) return 'presign'
  throw invalidRequest('format', `unsupported upload format: ${info.format}`, {
    format: info.format,
  })
}

async function openFileBlob(realPath: string): Promise<Blob> {
  try {
    return await fs.openAsBlob(realPath)
  } catch {
    throw invalidRequest('path', 'file is not readable')
  }
}

function readUploadToken(data: unknown, mode: 'multipart' | 'presign'): string {
  if (isRecord(data) && isFileToken(data.file_token)) return data.file_token
  throw new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: 'Tripo upload response did not include a valid file_token',
    retryable: true,
    details: { mode },
  })
}

export class TripoFilesService {
  private readonly transport: TripoTransport

  constructor(transport: TripoTransport) {
    this.transport = transport
  }

  async upload(
    input: TripoFileInput,
    opts: TripoFileUploadOptions = {},
  ): Promise<TripoFileTokenView> {
    if (
      opts !== undefined &&
      opts !== null &&
      (typeof opts !== 'object' || Array.isArray(opts))
    ) {
      throw invalidRequest('options', 'upload options must be an object')
    }
    const info = validateFileInput(input)
    const mode = resolveUploadMode(info, opts?.mode)
    if (mode === 'multipart') {
      const manifest = filesManifest()
      const blob = await openFileBlob(info.path)
      const form = new FormData()
      form.set(manifest.multipart.formField, blob, path.basename(info.path))
      const data = await this.transport.requestJson<unknown>({
        method: 'POST',
        path: '/files',
        body: form,
        safetyClass: 'token-upload',
        timeoutClass: 'file',
        signal: opts?.signal,
      })
      return {
        fileToken: readUploadToken(data, 'multipart'),
        kind: info.kind,
        format: info.format,
        size: info.size,
        mode: 'multipart',
      }
    }
    const blob = await openFileBlob(info.path)
    const result = await this.transport.uploadPresigned({
      format: info.format,
      body: blob,
      signal: opts?.signal,
    })
    if (!isFileToken(result.fileToken)) {
      throw new TripoModuleError({
        code: 'tripo_upstream_unavailable',
        message: 'Tripo presign upload did not return a valid file_token',
        retryable: true,
        details: { mode: 'presign' },
      })
    }
    return {
      fileToken: result.fileToken,
      kind: info.kind,
      format: info.format,
      size: info.size,
      mode: 'presign',
    }
  }
}

export function createTripoFiles(transport: TripoTransport): TripoFilesService {
  return new TripoFilesService(transport)
}
