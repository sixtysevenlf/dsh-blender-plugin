/**
 * Filesystem probes used by the entry point: Blender executable detection,
 * work-directory writability, home layout, mount sharing and legacy directories.
 * Importing this module does no I/O; each function performs its own probe.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { errorMessage, readString } from '../core/json.js'
import { ensureHomeLayout, resolveHome, type HomeLayoutResult } from '../home.js'
import { detectBlenderExe } from '../blender-detect.js'
import { IS_MAC, IS_WIN, blenderPath, isWsl, winToWsl } from './platform.js'
import type { ConfigWarning, PathShare, ProbeResult, WorkDirInfo } from './types.js'

export { detectBlenderExe }

/** Native Linux distribution name (doctor display only). */
export function linuxDistroName(): string {
  try {
    const text = fs.readFileSync('/etc/os-release', 'utf8')
    const match = text.match(/^PRETTY_NAME="?([^"\n]+)"?/m) || text.match(/^NAME="?([^"\n]+)"?/m)
    if (match) return match[1].trim()
  } catch {
    /* fall back to the platform name, do not invent */
  }
  return 'linux'
}

/** Ask Windows for %LOCALAPPDATA% from WSL (null without interop). */
let localAppData: string | null | undefined
function winLocalAppData(): string | null {
  if (localAppData !== undefined) return localAppData
  localAppData = null
  if (IS_WIN) {
    localAppData = process.env.LOCALAPPDATA || null
    return localAppData
  }
  if (IS_MAC) return null
  try {
    const cwd = fs.existsSync('/mnt/c') ? '/mnt/c' : fs.existsSync('/mnt/d') ? '/mnt/d' : undefined
    const out = execFileSync('cmd.exe', ['/c', 'echo', '%LOCALAPPDATA%'], {
      encoding: 'utf8',
      timeout: 5000,
      cwd,
      windowsHide: true,
    }).trim()
    if (/^[A-Za-z]:\\/.test(out)) localAppData = out
  } catch {
    /* no interop (native Linux) -> os.tmpdir() */
  }
  return localAppData
}

/** Write once; mkdir success alone does not prove writability. */
export function probeWritable(dir: string): ProbeResult {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, '.dsh_write_probe_' + process.pid)
    fs.writeFileSync(probe, 'ok', 'utf8')
    fs.unlinkSync(probe)
    return { ok: true }
  } catch (error) {
    return { ok: false, why: errorMessage(error).slice(0, 200) }
  }
}

/** Host (Node) path shape: Windows as-is; WSL maps drives/UNC back; other POSIX as-is. */
function hostPathOf(p: string): string {
  if (IS_WIN) return p
  if (/^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p)) return winToWsl(p)
  return p
}

/** Raw work directory candidate (no probing); fallback lives in resolveWorkDir(). */
function resolveWorkDirRaw(options: {
  env: NodeJS.ProcessEnv
  home: string
  fileCfg: Record<string, unknown>
  configSource: (key: string) => string
  blenderExe: string | null
}): { win: string; wsl: string; from: string } {
  const deprecatedAlias = readString(options.env.DSH_BLENDER_WORKDIR)
  const fileValue = readString(options.fileCfg.workDir)
  const given = deprecatedAlias || fileValue
  if (given) {
    const host = hostPathOf(given)
    const from = deprecatedAlias
      ? 'env:DSH_BLENDER_WORKDIR(deprecated)'
      : 'config:workDir(' + options.configSource('workDir') + ')'
    return { win: blenderPath(host, options.blenderExe), wsl: host, from }
  }
  const host = options.home
  return { win: blenderPath(host, options.blenderExe), wsl: host, from: 'auto:home' }
}

/**
 * Work directory self-check and fallback: candidate -> OS tmpdir. The fallback
 * is explicit; the package directory is never used as a temporary location.
 */
export function resolveWorkDir(options: {
  env: NodeJS.ProcessEnv
  home: string
  fileCfg: Record<string, unknown>
  configSource: (key: string) => string
  blenderExe: string | null
  probe?: (dir: string) => ProbeResult
}): WorkDirInfo {
  const probe = options.probe || probeWritable
  const candidate = resolveWorkDirRaw(options)
  const result = probe(candidate.wsl)
  if (result.ok) return { ...candidate, writable: true, fallback: null }
  const tries = [{ dir: path.join(os.tmpdir(), 'dsh-blender-rt'), from: 'fallback:tmpdir' }]
  const errs = [candidate.wsl + '（' + candidate.from + '）：' + String(result.why)]
  for (const attempt of tries) {
    const retry = probe(attempt.dir)
    if (retry.ok) {
      const host = hostPathOf(attempt.dir)
      return {
        win: blenderPath(host, options.blenderExe),
        wsl: host,
        from: attempt.from,
        writable: true,
        fallback: {
          requested: candidate.wsl,
          requestedFrom: candidate.from,
          why: String(result.why),
          used: attempt.dir,
          usedFrom: attempt.from,
          errs,
        },
      }
    }
    errs.push(attempt.dir + '（' + attempt.from + '）：' + String(retry.why))
  }
  return {
    ...candidate,
    writable: false,
    fallback: {
      requested: candidate.wsl,
      requestedFrom: candidate.from,
      why: String(result.why),
      used: candidate.wsl,
      usedFrom: 'none',
      errs,
    },
  }
}

/** Home layout, created lazily on first doctor/Gateway call. */
export function homeLayout(home: string, warnings: ConfigWarning[]): HomeLayoutResult {
  const created = ensureHomeLayout(home)
  if (!created.ok) {
    warnings.push('home_unwritable: ' + created.error.path + '（' + created.error.reason + '）')
  }
  return created
}

/** Legacy dsh-blender-rt directories (read-only migration sources, never new data). */
export function legacyWorkDirs(options: { env?: NodeJS.ProcessEnv } = {}): string[] {
  void options
  const out: string[] = []
  if (IS_MAC) {
    out.push(path.join(os.homedir(), '.dsh-blender-rt'))
  } else {
    const lad = winLocalAppData()
    if (lad) out.push(hostPathOf(path.win32.join(lad, 'dsh-blender-rt')))
    out.push(path.join(os.tmpdir(), 'dsh-blender-rt'))
  }
  return out
}

interface MountEntry {
  source: string
  target: string
  fstype: string
}

let mountTable: MountEntry[] | undefined

function mountEntries(): MountEntry[] {
  if (mountTable !== undefined) return mountTable
  mountTable = []
  try {
    const octal = (s: string): string =>
      String(s).replace(/\\(040|011|012|134)/g, (m: string, o: string) =>
        String.fromCharCode(parseInt(o, 8)),
      )
    for (const line of fs.readFileSync('/proc/self/mounts', 'utf8').split('\n')) {
      const fields = line.trim().split(' ')
      if (fields.length < 3) continue
      mountTable.push({
        source: octal(fields[0]),
        target: octal(fields[1]),
        fstype: octal(fields[2]),
      })
    }
  } catch {
    mountTable = []
  }
  return mountTable
}

/**
 * Can the Windows-side Blender see this WSL path? Three-state: true / false /
 * null (cannot tell). Uses the mount table, never fs.existsSync.
 */
export function wslPathShared(
  p: unknown,
  options: { isWin?: boolean; isMac?: boolean; wsl?: boolean } = {},
): PathShare {
  const isWin = options.isWin ?? IS_WIN
  const isMac = options.isMac ?? IS_MAC
  const wsl = options.wsl ?? isWsl()
  const s = String(p || '')
  if (isWin) return { shared: true, why: 'windows' }
  if (s.charAt(0) !== '/') return { shared: null, why: 'not-absolute' }
  if (!isMac && !wsl) return { shared: true, why: 'native-linux-same-machine' }
  if (/^\/mnt\/[a-z](\/|$)/i.test(s)) return { shared: true, why: 'drvfs-drive' }
  const entries = mountEntries()
  if (!entries.length) return { shared: null, why: 'no-mount-table' }
  const root = entries.find((entry) => entry.target === '/')
  let best: MountEntry | null = null
  for (const entry of entries) {
    const target = entry.target === '/' ? '/' : entry.target.replace(/\/+$/, '')
    const hit = target === '/' ? s.charAt(0) === '/' : s === target || s.indexOf(target + '/') === 0
    if (hit && (!best || target.length > best.target.length)) best = entry
  }
  if (!best) return { shared: null, why: 'no-mount-match' }
  if (root && best.source === root.source) {
    return {
      shared: true,
      why: 'distro-root-fs',
      source: best.source,
      fstype: best.fstype,
      mount: best.target,
    }
  }
  return {
    shared: false,
    why: 'separate-mount-not-guaranteed-windows-visible',
    source: best.source,
    fstype: best.fstype,
    mount: best.target,
  }
}


export interface MigrationDoctorView {
  status: 'complete' | 'retryable' | 'not_applicable'
  retryable: boolean
  legacyPaths: { userConfig: string; sharedConfig: string }
  marker: Record<string, unknown> | null
  legacyPresent?: boolean
  markerPath?: string
  error?: string
}

/** Doctor view of legacy config paths and one-time profile migration state. */
export function migrationDoctorView(options: {
  home: string
  env?: NodeJS.ProcessEnv
  homedir?: string
}): MigrationDoctorView {
  const env = options.env || process.env
  const homedir = options.homedir || os.homedir()
  const resolution = resolveHome(env, homedir)
  const dshHome = String(env.DSH_HOME || '').trim()
  const sharedRoot = dshHome
    ? path.resolve(dshHome, 'dsh-blender')
    : path.join(homedir, '.dsh', 'dsh-blender')
  const legacyPaths = {
    userConfig: path.join(homedir, '.dsh', 'dsh-blender.config.json'),
    sharedConfig: path.join(sharedRoot, 'dsh-blender.config.json'),
  }
  if (resolution.source !== 'profile') {
    return { status: 'not_applicable', retryable: false, legacyPaths, marker: null }
  }
  const home = path.resolve(options.home || resolution.home)
  const markerPath = path.join(home, '.dsh-blender-config-migration.json')
  if (fs.existsSync(markerPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          status: 'complete',
          retryable: false,
          legacyPaths,
          marker: parsed as Record<string, unknown>,
          markerPath,
        }
      }
      return {
        status: 'retryable',
        retryable: true,
        legacyPaths,
        marker: null,
        markerPath,
        error: 'migration marker is not an object',
      }
    } catch (error) {
      return {
        status: 'retryable',
        retryable: true,
        legacyPaths,
        marker: null,
        markerPath,
        error: errorMessage(error),
      }
    }
  }
  return {
    status: 'retryable',
    retryable: true,
    legacyPaths,
    marker: null,
    markerPath,
    legacyPresent: fs.existsSync(legacyPaths.userConfig) || fs.existsSync(legacyPaths.sharedConfig),
  }
}
