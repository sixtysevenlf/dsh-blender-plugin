#!/usr/bin/env node
// @ts-check
/**
 * scripts/gen-py-versions.mjs — freeze the `__version__` of every registered
 * Python module into config/py-versions.json.
 *
 * Why: the handshake reports `versions` (disk) next to `loaded_versions`
 * (sys.modules) and `K.reload` decides `stale_tree` by comparing them. That only
 * works when a module's version is a fact of the source, not something a release
 * script invents. Every entry file therefore carries a module-level
 * `__version__ = "x.y.z"`, and this generator records it together with the
 * sha256 of the entry bytes:
 *
 *   - change a module without bumping `__version__`  -> `content changed`
 *   - bump `__version__` without regenerating        -> `version changed`
 *   - add/remove a module in modules.json            -> `unregistered module`
 *
 * Both directions fail `--check`, which check:finalization runs.
 *
 * The version is read with a static regex (never by executing Python): the
 * generator runs in the Node build, where importing bpy is impossible.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = path.resolve(HERE, '..')
export const VERSIONS_FILE = 'config/py-versions.json'
export const PACKAGE_DIR = 'py/dsh_runtime'
export const VERSIONS_SCHEMA = 1

const VERSION_RE = /^__version__\s*=\s*["']([^"'\s]+)["']\s*$/m

const fail = (message) => {
  console.error('gen-py-versions: ' + message)
  process.exit(1)
}

/** Read modules.json (name -> domain) from the package directory. */
export function readModules(root = DEFAULT_ROOT) {
  const file = path.join(root, PACKAGE_DIR, 'modules.json')
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error('cannot read ' + PACKAGE_DIR + '/modules.json: ' + String(error), {
      cause: error,
    })
  }
  const modules = parsed && typeof parsed.modules === 'object' ? parsed.modules : null
  if (!modules || Array.isArray(modules) || !Object.keys(modules).length) {
    throw new Error(PACKAGE_DIR + '/modules.json has no `modules` map')
  }
  return /** @type {Record<string, string>} */ (modules)
}

/**
 * Resolve one manifest entry: a module is `<domain>/<name>.py` today and
 * `<domain>/<name>/__init__.py` once it becomes a package. Both forms are
 * accepted so the manifest survives the view.py split (slice 2) unchanged.
 *
 * The returned `key` is relative to the package directory and always uses `/`,
 * because the host and Blender must agree on the key on every platform.
 */
export function resolveEntry(root, domain, name) {
  const pkg = path.join(root, PACKAGE_DIR)
  const asFile = { key: domain + '/' + name + '.py', file: path.join(pkg, domain, name + '.py') }
  if (fs.existsSync(asFile.file) && fs.statSync(asFile.file).isFile()) return asFile
  const asPackage = {
    key: domain + '/' + name + '/__init__.py',
    file: path.join(pkg, domain, name, '__init__.py'),
  }
  if (fs.existsSync(asPackage.file) && fs.statSync(asPackage.file).isFile()) return asPackage
  throw new Error(
    'module ' +
      name +
      ' (' +
      domain +
      ') has no entry: tried ' +
      asFile.key +
      ' and ' +
      asPackage.key,
  )
}

/** Every entry, sorted by module name; `manifestKey` includes modules.json itself. */
export function moduleEntries(root = DEFAULT_ROOT) {
  const modules = readModules(root)
  const pkg = path.join(root, PACKAGE_DIR)
  const entries = Object.keys(modules)
    .sort()
    .map((name) => {
      const domain = modules[name]
      const resolved = resolveEntry(root, domain, name)
      return { name, domain, key: resolved.key, file: resolved.file }
    })
  return [
    { name: 'modules.json', domain: '', key: 'modules.json', file: path.join(pkg, 'modules.json') },
  ].concat(entries)
}

export function readModuleVersion(file) {
  const source = fs.readFileSync(file, 'utf8')
  const match = VERSION_RE.exec(source)
  return match ? match[1] : null
}

export function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** Build the committed document: version + sha256 per registered module. */
export function buildVersions(root = DEFAULT_ROOT) {
  const modules = {}
  for (const entry of moduleEntries(root)) {
    if (entry.name === 'modules.json') continue
    const version = readModuleVersion(entry.file)
    if (!version) {
      throw new Error(entry.key + ' has no module-level __version__ = "x.y.z"')
    }
    modules[entry.name] = { version, sha256: sha256(entry.file) }
  }
  return { version: VERSIONS_SCHEMA, modules }
}

export function renderVersions(document) {
  return JSON.stringify(document, null, 2) + '\n'
}

/**
 * Compare the committed file with the tree. Returns human-readable failures;
 * an empty array means the freeze is current.
 */
export function checkVersions(root = DEFAULT_ROOT) {
  const target = path.join(root, VERSIONS_FILE)
  const expected = buildVersions(root)
  const failures = []
  if (!fs.existsSync(target)) {
    failures.push(VERSIONS_FILE + ' is missing; run `node scripts/gen-py-versions.mjs`')
    return failures
  }
  let committed
  try {
    committed = JSON.parse(fs.readFileSync(target, 'utf8'))
  } catch (error) {
    failures.push(VERSIONS_FILE + ' is not valid JSON: ' + String(error))
    return failures
  }
  if (committed.version !== VERSIONS_SCHEMA) {
    failures.push(VERSIONS_FILE + ': version must be ' + String(VERSIONS_SCHEMA))
  }
  const have = committed.modules && typeof committed.modules === 'object' ? committed.modules : {}
  for (const [name, entry] of Object.entries(expected.modules)) {
    const old = have[name]
    if (!old) {
      failures.push(name + ': unregistered module — run `node scripts/gen-py-versions.mjs`')
      continue
    }
    if (old.version !== entry.version) {
      failures.push(
        name +
          ': version changed ' +
          String(old.version) +
          ' -> ' +
          entry.version +
          ' — regenerate the freeze',
      )
    } else if (old.sha256 !== entry.sha256) {
      failures.push(
        name +
          ': content changed at __version__ = ' +
          entry.version +
          ' — bump __version__ and regenerate the freeze',
      )
    }
  }
  for (const name of Object.keys(have)) {
    if (!expected.modules[name]) failures.push(name + ': stale entry — no such registered module')
  }
  return failures.sort()
}

export function writeVersions(root = DEFAULT_ROOT) {
  const document = buildVersions(root)
  const target = path.join(root, VERSIONS_FILE)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, renderVersions(document), 'utf8')
  return document
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--check')) {
      const failures = checkVersions()
      if (failures.length) {
        for (const line of failures) console.error('gen-py-versions: ' + line)
        process.exit(1)
      }
      console.log('gen-py-versions: ' + VERSIONS_FILE + ' matches the tree')
    } else {
      const document = writeVersions()
      console.log(
        'gen-py-versions: wrote ' +
          VERSIONS_FILE +
          ' (' +
          String(Object.keys(document.modules).length) +
          ' modules)',
      )
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}
