import type { Config } from '../../runtime/config/types.js'

/** Minimal runtime Config for unit tests that only read a few fields. */
export function testConfig(over: Partial<Config> = {}): Config {
  return {
    addonHost: '127.0.0.1',
    addonPort: 9876,
    httpPort: 39877,
    gatewayPort: 39877,
    launchAgentUrl: 'http://127.0.0.1:9878',
    holder: 'test-holder',
    leaseTtlMs: 600000,
    workDirWin: '/tmp/dsh-work',
    workDirWsl: '/tmp/dsh-work',
    workDirFallback: null,
    workDirWritable: true,
    blenderExe: null,
    blenderUserConfig: null,
    blenderUserScripts: null,
    workerPort: 9879,
    features: {
      virtualGui: 'on',
      source: 'test',
      virtualGuiMax: 2,
      virtualGuiMaxSource: 'test',
      dnn: false,
      dnnSource: 'test',
      dnnLocked: false,
      dnnWarning: null,
    },
    cache: { render: undefined },
    fileConfig: {},
    source: {
      configFile: null,
      configLayers: [],
      configSources: {},
      workDir: 'test',
      blenderExe: 'test',
      home: { ok: true } as unknown as Config['source']['home'],
      warnings: [],
    },
    ...over,
  }
}
