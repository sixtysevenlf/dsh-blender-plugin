// Resolve validated request inputs into the official Tripo v3 request body. Local
// files are uploaded through the injected files service before the billable
// POST; raw local paths and upload tokens never go into task records/logs.
import {
  getCapabilitySpec,
  isFileToken,
} from './capabilities.js'
import type {
  CapabilitySpec,
  ValidatedInput,
  ValidatedTripoRequest,
} from './capabilities.js'
import { invalidRequest, TripoModuleError } from './errors.js'
import type {
  TripoFileInput,
  TripoFileTokenView,
  TripoJson,
} from './types.js'

export interface TripoFileUploadOptionsLike {
  mode?: 'auto' | 'multipart' | 'presign'
  signal?: AbortSignal
}

export interface TripoFilesUploader {
  upload(
    input: TripoFileInput,
    opts?: TripoFileUploadOptionsLike,
  ): Promise<TripoFileTokenView>
}

export interface InputReplacement {
  /** Already-uploaded token or explicit replacement value for this input slot. */
  value?: string
  /** Local backup file to upload in place of a task_id reference. */
  uploadPath?: string
  uploadWorkspaceDir?: string
}

export interface BuildSubmitBodyOptions {
  files: TripoFilesUploader
  workspaceDir: string
  signal?: AbortSignal
  /** Keyed by `field` for single inputs or `field[index]` for array entries. */
  replacements?: ReadonlyMap<string, InputReplacement>
}

export interface BuiltSubmitBody {
  body: Record<string, TripoJson>
  usedReplacements: string[]
}

export function inputSlot(field: string, index?: number): string {
  return index === undefined ? field : `${field}[${index}]`
}

function requireToken(value: unknown, field: string): string {
  if (!isFileToken(value)) {
    throw new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message: `Tripo upload for ${field} did not return a valid file_token`,
      retryable: true,
      details: { field },
    })
  }
  return value
}

async function uploadLocalFile(
  files: TripoFilesUploader,
  input: { path: string; workspaceDir: string; format?: string },
  field: string,
  signal?: AbortSignal,
): Promise<string> {
  const view = await files.upload(
    {
      path: input.path,
      workspaceDir: input.workspaceDir,
      ...(input.format !== undefined ? { format: input.format } : {}),
    },
    signal ? { signal } : undefined,
  )
  return requireToken(view.fileToken, field)
}

async function resolveOneInput(
  entry: ValidatedInput,
  field: string,
  index: number | undefined,
  options: BuildSubmitBodyOptions,
  used: string[],
): Promise<string> {
  const key = inputSlot(field, index)
  const replacement = options.replacements?.get(key)
  if (replacement !== undefined) {
    used.push(key)
    if (replacement.value !== undefined) {
      if (entry.kind === 'file_token' || entry.kind === 'task_id') {
        return requireToken(replacement.value, key)
      }
      return replacement.value
    }
    if (replacement.uploadPath !== undefined) {
      const workspaceDir = replacement.uploadWorkspaceDir
      if (typeof workspaceDir !== 'string' || workspaceDir.trim().length === 0) {
        throw invalidRequest(key, 'backup upload requires a workspaceDir')
      }
      return uploadLocalFile(
        options.files,
        { path: replacement.uploadPath, workspaceDir },
        key,
        options.signal,
      )
    }
    throw invalidRequest(key, 'invalid input replacement')
  }
  if (entry.kind === 'file') {
    const file = entry.localFile
    if (!file) {
      throw invalidRequest(key, 'local file metadata is missing')
    }
    return uploadLocalFile(
      options.files,
      {
        path: file.path,
        workspaceDir: options.workspaceDir,
        format: file.format,
      },
      key,
      options.signal,
    )
  }
  // text/url/file_token/task_id/session_id serialize as their validated value.
  if (entry.input.kind === 'text' || entry.input.kind === 'url') return entry.input.value
  return entry.value
}

async function resolveArrayInput(
  cap: CapabilitySpec,
  field: string,
  value: ValidatedInput[],
  options: BuildSubmitBodyOptions,
  used: string[],
): Promise<TripoJson> {
  const policy = cap.inputPolicy[field]
  const items: string[] = []
  for (const [index, entry] of value.entries()) {
    items.push(await resolveOneInput(entry, field, index, options, used))
  }
  if (policy?.viewOrder && policy.viewOrder.length > 0) {
    if (items.length === 1 && value[0].kind === 'task_id') {
      return [{ task_id: items[0] }]
    }
    if (items.length > policy.viewOrder.length) {
      throw invalidRequest(field, `${field} has too many views`)
    }
    return items.map((item, index) => ({ [policy.viewOrder![index]]: item }))
  }
  return items
}

/** Build the official POST body; validation must have succeeded before calling. */
export async function buildTripoSubmitBody(
  validated: ValidatedTripoRequest,
  options: BuildSubmitBodyOptions,
): Promise<BuiltSubmitBody> {
  const cap = getCapabilitySpec(validated.capability)
  if (!cap) {
    throw invalidRequest('capability', 'unknown capability for submit body')
  }
  const body: Record<string, TripoJson> = {}
  if (validated.model !== undefined) body.model = validated.model
  const used: string[] = []
  for (const [field, value] of Object.entries(validated.inputs)) {
    if (Array.isArray(value)) {
      body[field] = await resolveArrayInput(cap, field, value, options, used)
    } else {
      body[field] = await resolveOneInput(value, field, undefined, options, used)
    }
  }
  for (const [key, value] of Object.entries(validated.params)) {
    body[key] = value
  }
  return { body, usedReplacements: used }
}
