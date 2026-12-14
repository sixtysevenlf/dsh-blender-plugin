#!/usr/bin/env node
/**
 * scripts/checks/test-layers.mjs — executable test-layer policy.
 *
 * The four layers are defined here and imported by scripts/test.mjs, so the
 * runner and the checker cannot drift apart. Layer entries in
 * tests/expected-fail.json must stay empty; --check fails on every violation.
 * --write is a local diagnostic only: its output never passes the gate.
 *
 * Usage:
 *   node scripts/checks/test-layers.mjs --check
 *   node scripts/checks/test-layers.mjs --write        (local diagnostic to stdout)
 *   node scripts/checks/test-layers.mjs --self-test
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const EXPECTED = path.join(ROOT, 'tests', 'expected-fail.json')
const PY_HELPER = path.join(HERE, 'test_layers_py.py')

export const LAYERS = {
  unit: {
    vitest: ['tests/unit'],
    vitestExclude: ['tests/unit/js/contract/**'],
    python: ['tests/unit/python'],
  },
  contract: {
    vitest: ['tests/contract', 'tests/unit/js/contract'],
    vitestExclude: [],
    python: ['tests/contract/python'],
  },
  integration: {
    vitest: ['tests/integration'],
    vitestExclude: [],
    python: ['tests/integration/python'],
  },
  e2e: {
    vitest: [],
    vitestExclude: [],
    python: ['tests/e2e'],
  },
}

const SOURCE_ROOTS = [
  'src',
  'runtime',
  'blender',
  'config',
  '.github',
  'docs',
  'package.json',
  'pyproject.toml',
  'tsconfig',
]
const FORBIDDEN_EXT = new Set(['.ts', '.mts', '.cts', '.py', '.yml', '.yaml'])
const SAFE_EXT = new Set(['.json', '.toml', '.md', '.txt', '.mjs', '.js', '.cjs', '.zip'])
const READ_CALLS = new Set(['readFileSync', 'readFile'])
const SPAWN_CALLS = new Set(['spawnSync', 'spawn', 'exec', 'execSync', 'execFile', 'execFileSync'])
const ROOT_NAMES = new Set(['PKG_ROOT', 'REPO_ROOT', 'PROJECT_ROOT'])
const PATH_HELPERS = new Set(['pkgPath', 'repoPath'])

const toPosix = (value) => value.split(path.sep).join('/')
const lineOf = (source, node) =>
  source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1

function normalize(value) {
  if (!value) return null
  const absolute = path.isAbsolute(value) ? value : path.resolve(ROOT, value)
  const relative = path.relative(ROOT, absolute)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return toPosix(relative)
}

function isGenerated(file) {
  return (
    file.endsWith('.generated.ts') ||
    /^blender\/addon\/dsh_blender_bridge\/(?:gateway|availability)_schema\.py$/.test(file) ||
    file === 'config/py-versions.json'
  )
}

function isSourcePath(file) {
  return SOURCE_ROOTS.some((root) => file === root || file.startsWith(root + '/'))
}

function extname(file) {
  const index = file.lastIndexOf('.')
  return index < 0 ? '' : file.slice(index).toLowerCase()
}

function calleeName(call) {
  if (ts.isIdentifier(call.expression)) return call.expression.text
  if (ts.isPropertyAccessExpression(call.expression)) return call.expression.name.text
  return null
}

function collectImports(source) {
  const imports = new Map()
  source.statements.forEach((statement) => {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) return
    const module = ts.isStringLiteral(statement.moduleSpecifier)
      ? statement.moduleSpecifier.text
      : ''
    const clause = statement.importClause
    if (clause.name) imports.set(clause.name.text, { module, imported: 'default' })
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      clause.namedBindings.elements.forEach((element) => {
        imports.set(element.name.text, {
          module,
          imported: (element.propertyName || element.name).text,
        })
      })
    }
    if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
      imports.set(clause.namedBindings.name.text, { module, imported: '*' })
    }
  })
  return imports
}

function patternName(node) {
  return ts.isIdentifier(node) ? node.text : null
}

function collectFunctions(source) {
  const functions = new Map()
  const add = (name, node) => {
    if (!name) return
    functions.set(name, {
      params: node.parameters.map((parameter) => patternName(parameter.name)).filter(Boolean),
      body: node.body,
    })
  }
  source.statements.forEach((statement) => {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      add(statement.name.text, statement)
    }
    if (ts.isVariableStatement(statement)) {
      statement.declarationList.declarations.forEach((declaration) => {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return
        if (ts.isArrowFunction(declaration.initializer))
          add(declaration.name.text, declaration.initializer)
        if (ts.isFunctionExpression(declaration.initializer))
          add(declaration.name.text, declaration.initializer)
      })
    }
  })
  return functions
}

function collectConsts(source) {
  const consts = new Map()
  source.statements.forEach((statement) => {
    if (!ts.isVariableStatement(statement)) return
    const flags = statement.declarationList.flags
    const isConst = (flags & ts.NodeFlags.Const) !== 0
    if (!isConst) return
    statement.declarationList.declarations.forEach((declaration) => {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        consts.set(declaration.name.text, declaration.initializer)
      }
    })
  })
  return consts
}

function containsParam(node, params) {
  let found = false
  const visit = (child) => {
    if (found) return
    if (ts.isIdentifier(child) && params.has(child.text)) {
      found = true
      return
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  return found
}

function readPath(call) {
  const name = calleeName(call)
  if (!name || !READ_CALLS.has(name)) return null
  if (call.arguments.length === 0) return null
  return call.arguments[0]
}

function makeEvaluator(source, file) {
  const imports = collectImports(source)
  const consts = collectConsts(source)
  const functions = collectFunctions(source)
  const active = new Set()

  const evaluate = (node, env = {}) => {
    if (!node) return null
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
    if (ts.isTemplateExpression(node)) return null
    if (ts.isParenthesizedExpression(node)) return evaluate(node.expression, env)
    if (ts.isIdentifier(node)) {
      if (Object.prototype.hasOwnProperty.call(env, node.text)) return env[node.text]
      if (node.text === '__dirname') return path.dirname(path.join(ROOT, file))
      if (node.text === '__filename') return path.join(ROOT, file)
      if (ROOT_NAMES.has(node.text)) return ROOT
      const imported = imports.get(node.text)
      if (
        imported &&
        /helpers\/(?:pkg|docs)$/.test(imported.module) &&
        imported.imported === 'PKG_ROOT'
      ) {
        return ROOT
      }
      if (consts.has(node.text) && !active.has(node.text)) {
        active.add(node.text)
        const value = evaluate(consts.get(node.text), env)
        active.delete(node.text)
        return value
      }
      return null
    }
    if (ts.isPropertyAccessExpression(node)) {
      const name = node.name.text
      if (name === 'parent' || name === 'dir') {
        const base = evaluate(node.expression, env)
        return base ? path.dirname(base) : null
      }
      return null
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = evaluate(node.left, env)
      const right = evaluate(node.right, env)
      return left !== null && right !== null ? left + right : null
    }
    if (ts.isCallExpression(node)) {
      const name = calleeName(node)
      if (!name) return null
      if (name === 'join' || name === 'resolve') {
        const parts = node.arguments.map((argument) => evaluate(argument, env))
        if (parts.some((part) => part === null)) return null
        return name === 'join' ? path.join(...parts) : path.resolve(...parts)
      }
      if (name === 'dirname') {
        const value = evaluate(node.arguments[0], env)
        return value ? path.dirname(value) : null
      }
      if (PATH_HELPERS.has(name)) {
        const imported = imports.get(name)
        if (imported && /helpers\/(?:pkg|docs)$/.test(imported.module)) {
          const parts = node.arguments.map((argument) => evaluate(argument, env))
          if (parts.some((part) => part === null)) return null
          return path.join(ROOT, ...parts)
        }
      }
      if (functions.has(name)) {
        const helper = functions.get(name)
        if (active.size > 8) return null
        const key = name + ':' + lineOf(source, node)
        if (active.has(key)) return null
        active.add(key)
        const helperEnv = { ...env }
        node.arguments.forEach((argument, index) => {
          const param = helper.params[index]
          if (param) helperEnv[param] = evaluate(argument, env)
        })
        const result = evaluate(helper.body, helperEnv)
        active.delete(key)
        return result
      }
    }
    return null
  }

  const literalExtension = (node, depth = 0) => {
    if (!node || depth > 8) return ''
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const index = node.text.lastIndexOf('.')
      return index < 0 ? '' : node.text.slice(index).toLowerCase()
    }
    if (ts.isIdentifier(node) && consts.has(node.text)) {
      return literalExtension(consts.get(node.text), depth + 1)
    }
    if (ts.isParenthesizedExpression(node)) return literalExtension(node.expression, depth + 1)
    if (ts.isCallExpression(node)) {
      const name = calleeName(node)
      if (name === 'join' || name === 'resolve') {
        for (let index = node.arguments.length - 1; index >= 0; index -= 1) {
          const extension = literalExtension(node.arguments[index], depth + 1)
          if (extension) return extension
        }
      }
    }
    return ''
  }

  return { evaluate, functions, consts, imports, literalExtension }
}

function scanTypeScript(file, source, layer) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
  const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const { evaluate, functions, literalExtension } = makeEvaluator(parsed, file)
  const violations = []
  const counts = []
  let hasSourceRead = false

  const readHelpers = new Map()
  functions.forEach((helper, name) => {
    if (!helper.body) return
    const params = new Set(helper.params)
    let pathNode = null
    const visit = (node) => {
      if (!pathNode && ts.isCallExpression(node)) {
        const candidate = readPath(node)
        if (candidate && containsParam(candidate, params)) pathNode = candidate
      }
      ts.forEachChild(node, visit)
    }
    visit(helper.body)
    if (pathNode) readHelpers.set(name, { params: helper.params, pathNode })
  })

  const helperCallSite = (node) => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return null
    const helper = readHelpers.get(node.expression.text)
    if (!helper) return null
    const env = {}
    node.arguments.forEach((argument, index) => {
      const param = helper.params[index]
      if (param) env[param] = evaluate(argument)
    })
    return { resolved: evaluate(helper.pathNode, env), pathNode: helper.pathNode }
  }

  const report = (rule, node, detail) => {
    violations.push({
      kind: 'layer',
      layer,
      rule: layer + '/' + rule,
      file,
      line: lineOf(parsed, node),
      detail,
    })
  }

  const handleRead = (node, resolved, isHelperCall, pathNode = null) => {
    if (layer === 'unit') {
      if (isHelperCall) return
      const target = normalize(resolved)
      if (target && isSourcePath(target)) {
        report('no-repo-source', node, 'reads ' + target)
      }
      return
    }
    if (layer !== 'contract') return
    const target = resolved === null ? null : normalize(resolved)
    const inferred = target === null ? literalExtension(pathNode) : ''
    const sourceText =
      target === null
        ? !SAFE_EXT.has(inferred)
        : (FORBIDDEN_EXT.has(extname(target)) && !isGenerated(target)) ||
          (!SAFE_EXT.has(extname(target)) && !isGenerated(target))
    if (!sourceText) return
    hasSourceRead = true
    report(
      'no-source-text',
      node,
      target ? 'reads source text ' + target : 'unresolved source read',
    )
  }

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node)
      const helper = helperCallSite(node)
      if (name && READ_CALLS.has(name) && !helper) {
        const pathNode = readPath(node)
        if (pathNode) {
          const insideReadHelper = [...readHelpers.values()].some((helper) =>
            containsParam(pathNode, new Set(helper.params)),
          )
          if (!insideReadHelper) handleRead(node, evaluate(pathNode), false, pathNode)
        }
      }
      if (helper) handleRead(node, helper.resolved, true, helper.pathNode)
      if (name && SPAWN_CALLS.has(name)) {
        const strings = []
        const collect = (child) => {
          if (ts.isStringLiteral(child) || ts.isNoSubstitutionTemplateLiteral(child)) {
            strings.push(child.text)
          } else if (ts.isTemplateExpression(child)) {
            strings.push(child.head.text)
            child.templateSpans.forEach((span) => strings.push(span.literal.text))
          } else if (ts.isIdentifier(child)) {
            const resolved = evaluate(child)
            if (resolved) strings.push(toPosix(resolved))
          }
          ts.forEachChild(child, collect)
        }
        node.arguments.forEach(collect)
        const args = strings.join(' ')
        if (/(?:scripts\/check-|scripts\/gate|npm run check)/.test(args)) {
          report('no-gate-spawn', node, 'spawns ' + args)
        }
      }
      if (name === 'toBe' || name === 'toHaveLength') {
        const count = node.arguments[0]
        if (count && ts.isNumericLiteral(count)) counts.push({ node, value: count.text })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(parsed)
  if (hasSourceRead && layer === 'contract') {
    counts.forEach((count) =>
      report('no-literal-count', count.node, 'literal count ' + count.value),
    )
  }

  return { violations, hasSourceRead }
}

function scanPython(files, layer) {
  if (files.length === 0) return []
  const python = findPython()
  const result = spawnSync(python, [PY_HELPER, ROOT, layer, JSON.stringify(files)], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.status !== 0) {
    throw new Error('test_layers_py.py failed: ' + (result.stderr || result.error))
  }
  return JSON.parse(result.stdout)
}

function findPython() {
  if (process.env.PYTHON) return process.env.PYTHON
  const venv = path.join(
    ROOT,
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  )
  if (fs.existsSync(venv)) return venv
  return process.platform === 'win32' ? 'python' : 'python3'
}

function listFiles(directory) {
  const absolute = path.join(ROOT, directory)
  if (!fs.existsSync(absolute)) return []
  const found = []
  const walk = (current, relative) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const child = path.join(current, entry.name)
      const rel = relative ? relative + '/' + entry.name : entry.name
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__' || entry.name === 'node_modules') continue
        walk(child, rel)
      } else if (entry.isFile()) {
        found.push(rel)
      }
    }
  }
  walk(absolute, directory)
  return found
}

function listLayer(layer) {
  const definition = LAYERS[layer]
  const js = []
  const excluded = new Set(definition.vitestExclude || [])
  definition.vitest.forEach((directory) => {
    listFiles(directory).forEach((file) => {
      if (!file.endsWith('.test.ts') && !file.endsWith('.test.tsx')) return
      if ([...excluded].some((pattern) => file.startsWith(pattern.replace('/**', '/')))) return
      js.push(file)
    })
  })
  const python = []
  definition.python.forEach((directory) => {
    listFiles(directory).forEach((file) => {
      if (!/^test_.*\.py$/.test(path.basename(file))) return
      python.push(file)
    })
  })
  return { js: [...new Set(js)].sort(), python: [...new Set(python)].sort() }
}

export function scan() {
  const violations = []
  const files = {}
  for (const layer of Object.keys(LAYERS)) {
    const listed = listLayer(layer)
    files[layer] = listed
    listed.js.forEach((file) => {
      const result = scanTypeScript(file, undefined, layer)
      violations.push(...result.violations)
    })
    violations.push(...scanPython(listed.python, layer))
  }
  return { violations, files }
}

function readFixture(file = EXPECTED) {
  if (!fs.existsSync(file)) throw new Error(file + ': file is missing')
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(
      file + ': invalid JSON (' + String(error && error.message ? error.message : error) + ')',
      { cause: error },
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(file + ': top-level value must be an object')
  }
  if (parsed.version !== 1) {
    throw new Error(file + ': version must be 1 (got ' + JSON.stringify(parsed.version) + ')')
  }
  if (!Array.isArray(parsed.entries)) {
    throw new Error(file + ': entries must be an array')
  }
  return { version: 1, entries: parsed.entries }
}

function uniqueScans(violations) {
  const map = new Map()
  violations.forEach((violation) => {
    const key = violation.file + '::' + violation.rule
    if (!map.has(key)) {
      map.set(key, {
        kind: 'layer',
        layer: violation.layer,
        file: violation.file,
        rule: violation.rule,
        lines: [],
      })
    }
    const entry = map.get(key)
    if (!entry.lines.includes(violation.line)) entry.lines.push(violation.line)
    if (!entry.reason) entry.reason = violation.detail
  })
  return [...map.values()].sort((left, right) =>
    left.file === right.file
      ? left.rule.localeCompare(right.rule)
      : left.file.localeCompare(right.file),
  )
}

/**
 * The gate verdict is a pure function of the ledger and the scan: entries are
 * never an expected set, and any non-empty ledger fails on its own.
 */
export function evaluate(entries, violations) {
  const problems = []
  if (entries.length > 0)
    problems.push(
      'tests/expected-fail.json must have zero entries; found ' +
        entries.length +
        ' (entries never suppress a violation)',
    )
  for (const entry of uniqueScans(violations))
    problems.push(
      'violation: ' + entry.file + ' [' + entry.rule + '] line ' + entry.lines.join(','),
    )
  return problems
}

function selfTest() {
  const violation = {
    kind: 'layer',
    layer: 'unit',
    rule: 'unit/no-repo-source',
    file: 'tests/unit/js/probe.test.ts',
    line: 2,
    detail: 'reads src/constants.ts',
  }
  const matching = {
    kind: 'layer',
    layer: 'unit',
    file: 'tests/unit/js/probe.test.ts',
    rule: 'unit/no-repo-source',
    lines: [2],
  }
  const cases = [
    ['matching entry does not suppress a violation', [matching], [violation], true],
    ['a non-empty ledger fails before scanning', [matching], [], true],
    ['a clean tree with an empty ledger passes', [], [], false],
  ]
  let failures = 0
  for (const [name, entries, violations, expectProblems] of cases) {
    const problems = evaluate(entries, violations)
    const ok = expectProblems ? problems.length > 0 : problems.length === 0
    if (!ok) {
      failures += 1
      console.error('test-layers self-test failed: ' + name + ' → ' + JSON.stringify(problems))
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-test-layers-'))
  const writeFixture = (name, content) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, content, 'utf8')
    return file
  }
  try {
    const expectThrow = (name, fn, fragment) => {
      try {
        fn()
        failures += 1
        console.error('test-layers self-test failed: ' + name + ' → did not throw')
      } catch (error) {
        const message = String(error && error.message ? error.message : error)
        if (!message.includes(fragment)) {
          failures += 1
          console.error(
            'test-layers self-test failed: ' + name + ' → expected ' + fragment + ' in ' + message,
          )
        }
      }
    }
    expectThrow(
      'missing ledger fails with its path',
      () => readFixture(path.join(dir, 'missing.json')),
      'missing.json',
    )
    const wrongVersion = writeFixture(
      'wrong-version.json',
      JSON.stringify({ version: 2, entries: [] }),
    )
    expectThrow('wrong ledger version fails', () => readFixture(wrongVersion), 'version')
    const badEntries = writeFixture(
      'bad-entries.json',
      JSON.stringify({ version: 1, entries: { owner: 'x' } }),
    )
    expectThrow('non-array entries fail', () => readFixture(badEntries), 'entries')
    const notObject = writeFixture('not-object.json', '[]')
    expectThrow('non-object ledger fails', () => readFixture(notObject), 'object')
    const empty = writeFixture('empty.json', JSON.stringify({ version: 1, entries: [] }))
    const parsed = readFixture(empty)
    if (parsed.version !== 1 || parsed.entries.length !== 0) {
      failures += 1
      console.error('test-layers self-test failed: valid empty ledger did not parse')
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  if (failures > 0) {
    process.exit(1)
  }
  console.log('test-layers: self-test ok (' + (cases.length + 5) + ' cases)')
}

function main() {
  const mode = process.argv[2] || '--check'

  if (mode === '--self-test') {
    selfTest()
    return
  }

  if (mode === '--write') {
    const diagnostics = uniqueScans(scan().violations)
    console.log(JSON.stringify({ version: 1, entries: diagnostics }, null, 2))
    console.log('test-layers: diagnostic snapshot only; --check never reads it')
    process.exit(diagnostics.length > 0 ? 1 : 0)
  }

  if (mode !== '--check') {
    console.error('test-layers: expected --check, --write or --self-test')
    process.exit(2)
  }

  let existing
  try {
    existing = readFixture()
  } catch (error) {
    console.error('test-layers: ' + String(error && error.message ? error.message : error))
    process.exit(1)
  }
  if (existing.entries.length > 0) {
    console.error(
      'tests/expected-fail.json must have zero entries; found ' +
        existing.entries.length +
        ' (entries never suppress a violation)',
    )
    process.exit(1)
  }

  const entries = uniqueScans(scan().violations)
  if (entries.length > 0) {
    console.error(
      entries
        .map(
          (entry) =>
            'violation: ' + entry.file + ' [' + entry.rule + '] line ' + entry.lines.join(','),
        )
        .join('\n'),
    )
    process.exit(1)
  }
  console.log('test-layers: 0 layer entries are current')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
