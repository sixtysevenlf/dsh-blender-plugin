import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { pkgPath } from '../../../helpers/pkg'

const expected = [
  'src/modeling/web/host-read-transport-contract.ts',
  ...['component', 'controller', 'state', 'validate'].map(
    (name) => `src/modeling/web/view/${name}.ts`,
  ),
].sort()

function checkBrowserSources(files: string[]) {
  const names = files.map((file) => file.replaceAll('\\', '/'))
  const modeling = names
    .filter((file) => file.includes('/src/modeling/'))
    .map((file) => file.slice(file.lastIndexOf('/src/') + 1))
  expect(modeling.sort()).toEqual(expected)
  expect(names.some((file) => file.includes('/src/modeling/tasks/'))).toBe(false)
  expect(names.some((file) => file.includes('/src/host/'))).toBe(false)
}

it('keeps the same client-safe modeling modules in the web project and production browser map', () => {
  const config = ts.getParsedCommandLineOfConfigFile(
    pkgPath('tsconfig.web.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
      },
    },
  )
  if (!config) throw new Error('Web TypeScript configuration is unavailable')
  expect(config.errors).toEqual([])
  const program = ts.createProgram(config.fileNames, config.options)
  checkBrowserSources(program.getSourceFiles().map((source) => source.fileName))
  const file = pkgPath('lib', 'client.js.map')
  const map = JSON.parse(readFileSync(file, 'utf8')) as { sources: string[] }
  checkBrowserSources(map.sources.map((name) => path.resolve(path.dirname(file), name)))
  expect(readFileSync(pkgPath('lib', 'client.js'), 'utf8')).not.toContain('node:sqlite')
})
