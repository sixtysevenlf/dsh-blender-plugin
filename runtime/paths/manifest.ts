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

/** `<domain>.<module>` address -> full module name; unknown/invalid addresses throw. */
export function moduleNameOf(manifest: PyModuleManifest, addr: unknown): string {
  const s = String(addr ?? '').trim()
  const parts = s.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1])
    throw new Error(
      'Python 模块地址要写成 "<domain>.<module>"（例："render.qc"），收到：' + JSON.stringify(addr),
    )
  const [domain, name] = parts
  if (name.endsWith('_impl')) throw new Error('Python 模块地址不能指向实现包：' + s)
  if (manifest.nonAddresses.includes(name))
    throw new Error(
      'Python 模块 ' +
        s +
        ' 不是地址模块（modules.json nonAddresses）：它没有模块级 API，不能 K.api/preload。',
    )
  if (manifest.modules[name] !== domain)
    throw new Error(
      '未知的 Python 模块地址：' +
        s +
        '（modules.json 未登记；可用：' +
        Object.keys(manifest.modules)
          .filter((n) => !n.endsWith('_impl'))
          .sort()
          .map((n) => manifest.modules[n] + '.' + n)
          .join(', ') +
        '）',
    )
  return 'dsh_blender_runtime.' + domain + '.' + name
}
