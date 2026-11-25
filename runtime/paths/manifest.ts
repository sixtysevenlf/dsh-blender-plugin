/** Pure parser for blender/python/dsh_blender_runtime/modules.json. */
export interface PyModuleManifest {
  version: number
  domains: string[]
  modules: Record<string, string>
  /** Registered modules without a module-level API (loader/daemon helpers). */
  nonAddresses: string[]
  /** Modules stored as packages (`<domain>/<name>/__init__.py`); the rest are single files. */
  packages: string[]
}

export function readPyManifest(raw: unknown, file = 'modules.json'): PyModuleManifest {
  const parsed = (raw || {}) as Partial<PyModuleManifest>
  const domains = Array.isArray(parsed.domains) ? parsed.domains.map(String) : []
  const modules =
    parsed.modules && typeof parsed.modules === 'object'
      ? (parsed.modules as Record<string, string>)
      : {}
  if (!domains.length || !Object.keys(modules).length) {
    throw new Error('Python 模块清单格式错误：' + file)
  }
  const declared = Array.isArray(parsed.nonAddresses) ? parsed.nonAddresses.map(String) : []
  for (const name of declared) {
    if (!Object.prototype.hasOwnProperty.call(modules, name))
      throw new Error('Python 模块清单 nonAddresses 里有未登记模块：' + name + '（' + file + '）')
  }
  const packaged = Array.isArray(parsed.packages) ? parsed.packages.map(String) : []
  for (const name of packaged) {
    if (!Object.prototype.hasOwnProperty.call(modules, name))
      throw new Error('Python 模块清单 packages 里有未登记模块：' + name + '（' + file + '）')
  }
  return {
    version: Number(parsed.version) || 0,
    domains,
    modules,
    nonAddresses: declared.sort(),
    packages: packaged.sort(),
  }
}

export function pyAddressNames(manifest: PyModuleManifest): string[] {
  return Object.keys(manifest.modules)
    .filter((name) => !manifest.nonAddresses.includes(name))
    .sort()
}

export function pyModuleNames(manifest: PyModuleManifest): string[] {
  return Object.keys(manifest.modules).sort()
}
