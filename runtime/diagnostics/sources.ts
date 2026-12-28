import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveSharedHome } from '../home.js'

export type SourceKind =
  'host' | 'gateway' | 'addon' | 'bootstrap' | 'queue' | 'events' | 'trajectory'

export type SourceFormat = 'jsonl' | 'raw' | 'json'

export interface DiagnosticsPaths {
  home: string
  hostLogDir: string
  gatewayLogDir: string
  bootstrapDir: string
  addonLogBaseDir: string
  queueDir: string
  queueFile: string
  eventsFile: string
  trajectoryDir: string
  sharedRoot: string
}

export interface DiscoveredFile {
  path: string
  relativePath: string
  name: string
  size: number
  mtimeMs: number | null
  format: SourceFormat
}

export interface SourceListing {
  kind: SourceKind
  path: string
  exists: boolean
  format: SourceFormat
  files: DiscoveredFile[]
  size: number
  latestFile: string | null
  latestMtimeMs: number | null
  error?: string
}

export interface Discovery {
  paths: DiagnosticsPaths
  listings: Record<SourceKind, SourceListing>
  notes: string[]
  missingSources: string[]
}

export interface DiagnosticsEnvInput {
  env?: Record<string, string | undefined>
  homedir?: string
}

export function resolveDiagnosticsPaths(
  home: string,
  input: DiagnosticsEnvInput = {},
): DiagnosticsPaths {
  const env = input.env ?? process.env
  const homedir = input.homedir ?? os.homedir()
  const sharedRoot = resolveSharedHome(env, homedir).root
  const explicitAddon = (env.DSH_BLENDER_ADDON_LOG_DIR ?? '').trim()
  const addonLogBaseDir = explicitAddon
    ? path.resolve(explicitAddon)
    : path.join(sharedRoot, 'runtime', 'logs', 'addon')
  const queueDir = path.join(home, 'queue')
  return {
    home,
    hostLogDir: path.join(home, 'logs', 'host'),
    gatewayLogDir: path.join(home, 'logs', 'gateway'),
    bootstrapDir: path.join(home, 'logs', 'bootstrap'),
    addonLogBaseDir,
    queueDir,
    queueFile: path.join(queueDir, 'queue.json'),
    eventsFile: path.join(queueDir, 'events.jsonl'),
    trajectoryDir: path.join(home, 'trajectory'),
    sharedRoot,
  }
}

function statFile(file: string, relativePath: string, format: SourceFormat): DiscoveredFile | null {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return null
    return {
      path: file,
      relativePath,
      name: path.basename(file),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      format,
    }
  } catch {
    return null
  }
}

function sortFiles(files: DiscoveredFile[]): DiscoveredFile[] {
  return files.sort((a, b) => {
    const am = a.mtimeMs ?? 0
    const bm = b.mtimeMs ?? 0
    return am - bm || a.relativePath.localeCompare(b.relativePath)
  })
}

function makeListing(
  kind: SourceKind,
  dir: string,
  format: SourceFormat,
  files: DiscoveredFile[],
  exists: boolean,
  error?: string,
): SourceListing {
  const sorted = sortFiles(files)
  const size = sorted.reduce((sum, file) => sum + file.size, 0)
  let latestFile: string | null = null
  let latestMtimeMs: number | null = null
  for (const file of sorted) {
    if (file.mtimeMs !== null && (latestMtimeMs === null || file.mtimeMs >= latestMtimeMs)) {
      latestMtimeMs = file.mtimeMs
      latestFile = file.relativePath
    }
  }
  return {
    kind,
    path: dir,
    exists,
    format,
    files: sorted,
    size,
    latestFile,
    latestMtimeMs,
    ...(error ? { error } : {}),
  }
}

function listLogDir(
  dir: string,
  format: SourceFormat,
): {
  exists: boolean
  files: DiscoveredFile[]
  error?: string
} {
  try {
    const stat = fs.statSync(dir)
    if (!stat.isDirectory()) return { exists: false, files: [], error: 'not a directory' }
    const files: DiscoveredFile[] = []
    for (const name of fs.readdirSync(dir)) {
      if (!/\.log(?:\.\d+)?$/.test(name)) continue
      const found = statFile(path.join(dir, name), name, format)
      if (found) files.push(found)
    }
    return { exists: true, files }
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ENOENT') return { exists: false, files: [] }
    return {
      exists: false,
      files: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function listInstanceDir(base: string, instance: string, files: DiscoveredFile[]): void {
  const dir = path.join(base, instance)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!/^addon-.*\.log(?:\.\d+)?$/.test(name)) continue
    const found = statFile(path.join(dir, name), `${instance}/${name}`, 'jsonl')
    if (found) files.push(found)
  }
}

function listAddonFiles(base: string): {
  exists: boolean
  files: DiscoveredFile[]
  error?: string
} {
  try {
    const stat = fs.statSync(base)
    if (!stat.isDirectory()) return { exists: false, files: [], error: 'not a directory' }
    const files: DiscoveredFile[] = []
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      listInstanceDir(base, entry.name, files)
    }
    return { exists: true, files }
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ENOENT') return { exists: false, files: [] }
    return {
      exists: false,
      files: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function listBootstrapFiles(dir: string): {
  exists: boolean
  files: DiscoveredFile[]
  error?: string
} {
  try {
    const stat = fs.statSync(dir)
    if (!stat.isDirectory()) return { exists: false, files: [], error: 'not a directory' }
    const files: DiscoveredFile[] = []
    for (const name of fs.readdirSync(dir)) {
      const found = statFile(path.join(dir, name), name, 'raw')
      if (found) files.push(found)
    }
    return { exists: true, files }
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ENOENT') return { exists: false, files: [] }
    return {
      exists: false,
      files: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function listTrajectoryFiles(dir: string): {
  exists: boolean
  files: DiscoveredFile[]
  error?: string
} {
  try {
    const stat = fs.statSync(dir)
    if (!stat.isDirectory()) return { exists: false, files: [], error: 'not a directory' }
    const files: DiscoveredFile[] = []
    for (const name of fs.readdirSync(dir)) {
      if (!/\.jsonl$/.test(name)) continue
      const found = statFile(path.join(dir, name), name, 'jsonl')
      if (found) files.push(found)
    }
    return { exists: true, files }
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ENOENT') return { exists: false, files: [] }
    return {
      exists: false,
      files: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function queueFileListing(paths: DiagnosticsPaths): SourceListing {
  const file = statFile(paths.queueFile, 'queue.json', 'json')
  return makeListing(
    'queue',
    paths.queueDir,
    'json',
    file ? [file] : [],
    fs.existsSync(paths.queueDir),
  )
}

function eventsListing(paths: DiagnosticsPaths): SourceListing {
  const files: DiscoveredFile[] = []
  for (const name of ['events.jsonl', 'events.jsonl.1']) {
    const found = statFile(path.join(paths.queueDir, name), name, 'jsonl')
    if (found) files.push(found)
  }
  return makeListing('events', paths.queueDir, 'jsonl', files, fs.existsSync(paths.queueDir))
}

function pushMissing(
  listing: SourceListing,
  files: DiscoveredFile[] | null,
  notes: string[],
  missing: string[],
): void {
  if (!listing.exists) {
    const reason = listing.error ? ` (${listing.error})` : ' (missing)'
    notes.push(`缺失来源 ${listing.kind}: ${listing.path}${reason}`)
    missing.push(`${listing.kind}: ${listing.path}`)
    return
  }
  if (files && files.length === 0) notes.push(`来源 ${listing.kind} 无可读文件: ${listing.path}`)
}

export function discoverSources(home: string, input: DiagnosticsEnvInput = {}): Discovery {
  const paths = resolveDiagnosticsPaths(home, input)
  const notes: string[] = []
  const missingSources: string[] = []
  const hostRaw = listLogDir(paths.hostLogDir, 'jsonl')
  const gatewayRaw = listLogDir(paths.gatewayLogDir, 'jsonl')
  const addonRaw = listAddonFiles(paths.addonLogBaseDir)
  const bootstrapRaw = listBootstrapFiles(paths.bootstrapDir)
  const trajectoryRaw = listTrajectoryFiles(paths.trajectoryDir)
  const listings: Record<SourceKind, SourceListing> = {
    host: makeListing(
      'host',
      paths.hostLogDir,
      'jsonl',
      hostRaw.files,
      hostRaw.exists,
      hostRaw.error,
    ),
    gateway: makeListing(
      'gateway',
      paths.gatewayLogDir,
      'jsonl',
      gatewayRaw.files,
      gatewayRaw.exists,
      gatewayRaw.error,
    ),
    addon: makeListing(
      'addon',
      paths.addonLogBaseDir,
      'jsonl',
      addonRaw.files,
      addonRaw.exists,
      addonRaw.error,
    ),
    bootstrap: makeListing(
      'bootstrap',
      paths.bootstrapDir,
      'raw',
      bootstrapRaw.files,
      bootstrapRaw.exists,
      bootstrapRaw.error,
    ),
    queue: queueFileListing(paths),
    events: eventsListing(paths),
    trajectory: makeListing(
      'trajectory',
      paths.trajectoryDir,
      'jsonl',
      trajectoryRaw.files,
      trajectoryRaw.exists,
      trajectoryRaw.error,
    ),
  }
  pushMissing(listings.host, hostRaw.files, notes, missingSources)
  pushMissing(listings.gateway, gatewayRaw.files, notes, missingSources)
  pushMissing(listings.addon, addonRaw.files, notes, missingSources)
  pushMissing(listings.bootstrap, bootstrapRaw.files, notes, missingSources)
  pushMissing(listings.queue, null, notes, missingSources)
  if (!listings.events.exists && listings.events.path !== listings.queue.path) {
    pushMissing(listings.events, null, notes, missingSources)
  }
  if (listings.events.exists && listings.events.files.length === 0) {
    notes.push(`来源 events 无可读文件: ${paths.eventsFile}`)
  }
  pushMissing(listings.trajectory, trajectoryRaw.files, notes, missingSources)
  return { paths, listings, notes, missingSources }
}
