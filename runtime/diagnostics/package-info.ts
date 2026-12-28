import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_PARENT_WALK = 6

/** Read the package version from the nearest local package.json (never from env/network). */
export function resolvePluginVersion(moduleUrl: string = import.meta.url): string {
  try {
    let dir = path.dirname(fileURLToPath(moduleUrl))
    for (let i = 0; i < MAX_PARENT_WALK; i++) {
      const candidate = path.join(dir, 'package.json')
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          name?: unknown
          version?: unknown
        }
        if (parsed.name === 'dsh-blender-plugin' && typeof parsed.version === 'string') {
          return parsed.version
        }
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {
    /* version metadata is best-effort */
  }
  return 'unknown'
}
