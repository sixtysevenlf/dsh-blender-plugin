/**
 * 账本路径唯一纯函数：按 profile 与 rootId 计算 <home>/modeling/tasks/ledger-<sha256>.db。
 * 不读写文件系统、不创建目录；非法输入以固定错误消息拒绝，不拼接或回显原文。
 */
import { createHash } from 'node:crypto'
import path from 'node:path'

const LEDGER_HASH_DOMAIN = 'dsh-modeling-tasks-v1'
const PROFILES = new Set(['web', 'desktop'])
const PLACEHOLDER_IDS = new Set(['unknown-agent', 'unknown-session'])
const URI_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

export type LedgerPathErrorCode = 'invalid_home' | 'invalid_profile' | 'invalid_root'

export class LedgerPathError extends Error {
  readonly code: LedgerPathErrorCode

  constructor(code: LedgerPathErrorCode, message: string) {
    super(message)
    this.name = 'LedgerPathError'
    this.code = code
  }
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function validProfile(value: unknown): value is string {
  return typeof value === 'string' && PROFILES.has(value)
}

function validRoot(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > 256 || value.trim() !== value) return false
  if (PLACEHOLDER_IDS.has(value) || hasControl(value)) return false
  if (value.includes('/') || value.includes('\\')) return false
  return !value.split(/[\\/]+/).includes('..')
}

export function isValidLedgerHome(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > 4096 || value.trim().length === 0) return false
  if (hasControl(value) || URI_SCHEME.test(value)) return false
  if (!path.isAbsolute(value)) return false
  return !value.split(/[\\/]+/).includes('..')
}

/** 3.7 调用桥、3.8 read-api 与后续只读传输共用的唯一账本路径函数。 */
export function resolveLedgerFile(home: string, profile: string, rootId: string): string {
  if (!validProfile(profile)) {
    throw new LedgerPathError('invalid_profile', 'ledger profile is not valid')
  }
  if (!validRoot(rootId)) {
    throw new LedgerPathError('invalid_root', 'ledger root is not valid')
  }
  if (!isValidLedgerHome(home)) {
    throw new LedgerPathError('invalid_home', 'ledger home is not valid')
  }
  const digest = createHash('sha256')
    .update(LEDGER_HASH_DOMAIN + '\0' + profile + '\0' + rootId)
    .digest('hex')
  return path.join(path.resolve(home), 'modeling', 'tasks', 'ledger-' + digest + '.db')
}
