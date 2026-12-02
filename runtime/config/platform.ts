/**
 * Platform and path-shape helpers. Pure module: importing it performs no I/O.
 *
 * The WSL probe reads /proc/version lazily on first call, so a test (or a
 * second runtime) can import this module without touching the filesystem.
 */
import fs from 'node:fs'

export const IS_WIN = process.platform === 'win32'
/** macOS: the host and Blender share one OS, so there is no Windows/WSL path split. */
export const IS_MAC = process.platform === 'darwin'

/** WSL distribution name (used for UNC); diagnostics only on non-WSL platforms. */
export const DISTRO = process.env.WSL_DISTRO_NAME || 'Ubuntu'

export function detectWsl(
  platform: string,
  env: Record<string, string | undefined> | undefined,
  procVersion: unknown,
): boolean {
  if (platform === 'win32' || platform === 'darwin') return false
  const e = env || {}
  if (e.WSL_DISTRO_NAME || e.WSL_INTEROP) return true
  return /microsoft|wsl/i.test(String(procVersion || ''))
}

let wsl: boolean | undefined

/**
 * True only when actually running inside WSL. Environment variables win; the
 * /proc/version fallback covers systemd services that do not inherit them.
 */
export function isWsl(): boolean {
  if (wsl === undefined) {
    let procVersion: string
    try {
      procVersion = fs.readFileSync('/proc/version', 'utf8')
    } catch {
      procVersion = ''
    }
    wsl = detectWsl(process.platform, process.env, procVersion)
  }
  return wsl
}

/** Windows path -> WSL path (D:\a\b -> /mnt/d/a/b; UNC -> /...; unchanged on Windows). */
export function winToWsl(p: unknown): string {
  const s = String(p || '')
  if (IS_WIN || IS_MAC) return s
  const m = s.match(/^([A-Za-z]):[\\/](.*)$/)
  if (m) return '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/')
  const u = s.match(/^\\\\wsl(?:\.localhost)?\\[^\\]+\\(.*)$/i)
  if (u) return '/' + u[1].replace(/\\/g, '/')
  return s
}

/**
 * Host path -> path usable by the Blender process.
 * Windows: backslashes; WSL: /mnt/x -> X:\..., internal -> \\wsl.localhost\<distro>\...;
 * native Linux and macOS: identity.
 */
export function wslToWin(
  p: unknown,
  platform: NodeJS.Platform = process.platform,
  wsl: boolean = isWsl(),
): string {
  const s = String(p || '')
  if (platform === 'darwin') return s
  if (platform === 'win32') return s.replace(/\//g, '\\')
  if (!wsl) return s
  const m = s.match(/^\/mnt\/([a-z])\/(.*)$/i)
  if (m) return m[1].toUpperCase() + ':' + '\\' + m[2].replace(/\//g, '\\')
  if (s.startsWith('/')) return '\\\\wsl.localhost\\' + DISTRO + s.replace(/\//g, '\\')
  return s
}

export function blenderUsesWindowsPaths(
  platform: string,
  wsl: boolean,
  blenderExe: unknown,
): boolean {
  if (platform === 'win32') return true
  if (platform === 'darwin') return false
  if (!wsl) return false
  const exe = String(blenderExe || '')
  return /.exe$/i.test(exe) || /^[A-Za-z]:[\\/]/.test(exe)
}

/** Host path -> Blender-side path, driven by the detected Blender executable. */
export function blenderPath(
  p: unknown,
  blenderExe: unknown,
  wsl: boolean = isWsl(),
  platform: NodeJS.Platform = process.platform,
): string {
  const s = String(p || '')
  if (blenderUsesWindowsPaths(platform, wsl, blenderExe)) {
    return wslToWin(s, platform, wsl)
  }
  return s
}
