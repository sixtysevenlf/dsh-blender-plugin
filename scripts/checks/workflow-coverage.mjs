#!/usr/bin/env node
/**
 * scripts/checks/workflow-coverage.mjs — every PR/release workflow command is
 * either dependency setup or a gate row.
 *
 * The parser is line oriented and deliberately dependency-free: it tracks job
 * and step blocks by indentation, merges backslash continuations, splits shell
 * lines on unquoted && / ; and then on unquoted | into pipeline stages, and
 * checks every stage against a fixed allowlist. A command outside the
 * allowlist is a failure naming file:line.
 *
 * Usage: node scripts/checks/workflow-coverage.mjs [--self-test]
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ROWS } from '../gate.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PR_FILE = '.github/workflows/pr.yml'
const RELEASE_FILE = '.github/workflows/release.yml'
const ROW_IDS = new Set(ROWS.map((row) => row.id))
const SHA = /^[^\s@]+@[0-9a-f]{40}$/
const BLENDER_SHA = 'bea0eb3146be13eae6225409a117b215184f41b7f79e799f97cb3abb8f6dc404'
const BLENDER_WIN_SHA = '82e791475779a7342424a480bdde9a20b43710da9264c60346125aa16cd910cb'
const BLENDER_APT = [
  'xvfb',
  'libgl1',
  'libegl1',
  'libxkbcommon0',
  'libxi6',
  'libxxf86vm1',
  'libxfixes3',
  'libxrender1',
  'libsm6',
  'libice6',
  'libxrandr2',
  'libxinerama1',
  'libxcursor1',
  'libgomp1',
]

/* --------------------------------------------------------------- parsing */

function parseKeyValue(line) {
  const match = line.trim().match(/^([A-Za-z0-9_.-]+):\s*(.*)$/)
  return match ? { key: match[1], value: match[2] } : null
}

function parseMap(lines, start, indent) {
  const map = {}
  for (let index = start; index < lines.length; index += 1) {
    const raw = lines[index]
    if (!raw.trim()) continue
    const current = raw.match(/^ */)[0].length
    if (current < indent) break
    if (current > indent) continue
    const entry = parseKeyValue(raw)
    if (entry) map[entry.key] = entry.value.replace(/^['"]|['"]$/g, '')
  }
  return map
}

function parseList(lines, start, indent, inline) {
  const value = inline.trim()
  if (value.startsWith('[') && value.endsWith(']')) {
    return value
      .slice(1, -1)
      .split(',')
      .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean)
  }
  const list = []
  for (let index = start; index < lines.length; index += 1) {
    const raw = lines[index]
    if (!raw.trim()) continue
    const current = raw.match(/^ */)[0].length
    if (current < indent) break
    if (current > indent) continue
    const item = raw.trim().match(/^-\s*(.+)$/)
    if (item) list.push(item[1].replace(/^['"]|['"]$/g, ''))
  }
  return list
}

function parseStep(lines, start) {
  const first = lines[start]
  const match = first.match(/^\s*-\s*([A-Za-z0-9_.-]+):\s*(.*)$/)
  const step = {
    line: start + 1,
    name: null,
    uses: null,
    run: null,
    if: null,
    env: {},
    with: {},
  }
  if (!match) return { step, next: start + 1 }
  const key = match[1]
  let value = stripComments(match[2]).trimEnd()
  let index = start + 1
  const stepIndent = first.match(/^ */)[0].length
  if (key === 'name') step.name = value
  if (key === 'uses') step.uses = value
  if (key === 'if') step.if = value
  if (key === 'env' || key === 'with') {
    const map = parseMap(lines, index, stepIndent + 2)
    if (key === 'env') step.env = map
    else step.with = map
  }
  if (key === 'run') {
    if (value === '|' || value === '>' || value === '|-' || value === '>-') {
      const block = []
      for (; index < lines.length; index += 1) {
        const raw = lines[index]
        if (!raw.trim()) {
          block.push('')
          continue
        }
        const current = raw.match(/^ */)[0].length
        if (current <= stepIndent + 1) break
        block.push(raw)
      }
      const nonEmpty = block.filter((line) => line.trim())
      const minIndent = nonEmpty.length
        ? Math.min(...nonEmpty.map((line) => line.match(/^ */)[0].length))
        : 0
      step.run = block.map((line) => line.slice(minIndent)).join('\n')
    } else {
      step.run = value
    }
  }
  for (; index < lines.length; index += 1) {
    const raw = lines[index]
    if (!raw.trim()) continue
    const current = raw.match(/^ */)[0].length
    if (current < stepIndent) break
    if (current === stepIndent && /^\s*-\s+/.test(raw)) break
    const entry = parseKeyValue(raw)
    if (!entry || current !== stepIndent + 2) continue
    if (entry.key === 'name' && !step.name) step.name = entry.value
    if (entry.key === 'uses') step.uses = stripComments(entry.value).trimEnd()
    if (entry.key === 'if') step.if = entry.value
    if (entry.key === 'env' || entry.key === 'with') {
      const map = parseMap(lines, index + 1, stepIndent + 4)
      if (entry.key === 'env') step.env = map
      else step.with = map
    }
    if (entry.key === 'run') {
      if (['|', '>', '|-', '>-'].includes(entry.value)) {
        const block = []
        let cursor = index + 1
        for (; cursor < lines.length; cursor += 1) {
          const line = lines[cursor]
          if (!line.trim()) {
            block.push('')
            continue
          }
          const lineIndent = line.match(/^ */)[0].length
          if (lineIndent <= current) break
          block.push(line)
        }
        const nonEmpty = block.filter((line) => line.trim())
        const minIndent = nonEmpty.length
          ? Math.min(...nonEmpty.map((line) => line.match(/^ */)[0].length))
          : 0
        step.run = block.map((line) => line.slice(minIndent)).join('\n')
        index = cursor - 1
      } else {
        step.run = entry.value
      }
    }
  }
  return { step, next: index }
}

export function parseWorkflow(text, file) {
  const lines = text.split(/\r?\n/)
  const jobsIndex = lines.findIndex((line) => /^jobs:\s*$/.test(line))
  const header = jobsIndex >= 0 ? lines.slice(0, jobsIndex) : lines
  const triggers = []
  const permissions = {}
  const inputs = {}
  const onIndex = header.findIndex((line) => /^on:\s*$/.test(line))
  if (onIndex >= 0) {
    for (let index = onIndex + 1; index < header.length; index += 1) {
      const raw = header[index]
      if (!raw.trim() || raw.trim().startsWith('#')) continue
      const indent = raw.match(/^ */)[0].length
      if (indent === 0) break
      if (indent !== 2) continue
      const entry = parseKeyValue(raw)
      if (!entry) continue
      const trigger = { name: entry.key, line: index + 1, branches: [] }
      if (entry.key === 'pull_request' || entry.key === 'push') {
        for (let cursor = index + 1; cursor < header.length; cursor += 1) {
          const branchLine = header[cursor]
          if (!branchLine.trim()) continue
          const branchIndent = branchLine.match(/^ */)[0].length
          if (branchIndent <= 2) break
          const branches = branchLine.match(/^\s*branches:\s*\[(.*)\]\s*$/)
          if (branches) {
            trigger.branches = branches[1]
              .split(',')
              .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
          }
        }
      }
      if (entry.key === 'workflow_dispatch') {
        const inputsIndex = header.findIndex(
          (line, index2) => index2 > index && /^\s{4}inputs:\s*$/.test(line),
        )
        if (inputsIndex >= 0) {
          for (let cursor = inputsIndex + 1; cursor < header.length; cursor += 1) {
            const rawInput = header[cursor]
            if (!rawInput.trim()) continue
            const indent2 = rawInput.match(/^ */)[0].length
            if (indent2 <= 4) break
            const inputMatch = rawInput.match(/^\s{6}([A-Za-z0-9_-]+):\s*$/)
            if (!inputMatch) continue
            const fields = {}
            for (let fieldIndex = cursor + 1; fieldIndex < header.length; fieldIndex += 1) {
              const fieldLine = header[fieldIndex]
              if (!fieldLine.trim()) continue
              const fieldIndent = fieldLine.match(/^ */)[0].length
              if (fieldIndent <= 6) break
              const field = parseKeyValue(fieldLine)
              if (field) fields[field.key] = field.value.replace(/^['"]|['"]$/g, '')
            }
            inputs[inputMatch[1]] = fields
          }
        }
      }
      triggers.push(trigger)
    }
  }
  const permissionIndex = header.findIndex((line) => /^permissions:\s*$/.test(line))
  if (permissionIndex >= 0) Object.assign(permissions, parseMap(header, permissionIndex + 1, 2))

  const jobs = []
  if (jobsIndex >= 0) {
    const jobStarts = []
    for (let index = jobsIndex + 1; index < lines.length; index += 1) {
      if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[index])) jobStarts.push(index)
    }
    for (let jobIndex = 0; jobIndex < jobStarts.length; jobIndex += 1) {
      const start = jobStarts[jobIndex]
      const end = jobIndex + 1 < jobStarts.length ? jobStarts[jobIndex + 1] : lines.length
      const name = lines[start].trim().replace(/:$/, '')
      const job = {
        name,
        line: start + 1,
        runsOn: '',
        timeoutMinutes: null,
        needs: [],
        environment: false,
        permissions: {},
        if: null,
        steps: [],
      }
      let stepsIndex = -1
      for (let index = start + 1; index < end; index += 1) {
        const raw = lines[index]
        if (!raw.trim()) continue
        const indent = raw.match(/^ */)[0].length
        if (indent !== 4) continue
        const entry = parseKeyValue(raw)
        if (!entry) continue
        if (entry.key === 'steps') {
          stepsIndex = index
          break
        }
        if (entry.key === 'runs-on') job.runsOn = entry.value
        if (entry.key === 'timeout-minutes') job.timeoutMinutes = Number(entry.value)
        if (entry.key === 'if') job.if = entry.value
        if (entry.key === 'needs') job.needs = parseList(lines, index + 1, 6, entry.value)
        if (entry.key === 'environment') job.environment = true
        if (entry.key === 'permissions') {
          job.permissions = parseMap(lines, index + 1, 6)
        }
      }
      if (stepsIndex >= 0) {
        let index = stepsIndex + 1
        while (index < end) {
          const raw = lines[index]
          if (!raw.trim()) {
            index += 1
            continue
          }
          const indent = raw.match(/^ */)[0].length
          if (indent === 6 && /^\s*-\s+/.test(raw)) {
            const parsed = parseStep(lines.slice(0, end), index)
            job.steps.push(parsed.step)
            index = parsed.next
            continue
          }
          if (indent < 6) break
          index += 1
        }
      }
      jobs.push(job)
    }
  }
  return { file, triggers, permissions, inputs, jobs }
}

/* -------------------------------------------------------------- commands */

function stripComments(line) {
  let out = ''
  let quote = null
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quote) {
      out += char
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      out += char
      continue
    }
    if (char === '#' && (index === 0 || /\s/.test(line[index - 1]))) break
    out += char
  }
  return out
}

function mergeContinuations(line) {
  const physical = line.split('\n')
  const merged = []
  let buffer = ''
  for (const raw of physical) {
    const clean = stripComments(raw).replace(/\s+$/, '')
    if (!clean.trim()) continue
    if (buffer) buffer += ' ' + clean.trim()
    else buffer = clean.trim()
    if (buffer.endsWith('\\')) {
      buffer = buffer.slice(0, -1).trimEnd()
      continue
    }
    merged.push(buffer)
    buffer = ''
  }
  if (buffer) merged.push(buffer)
  return merged
}

function splitUnquoted(text, separators) {
  const parts = []
  let current = ''
  let quote = null
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      current += char
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === '\\') {
      current += char
      if (index + 1 < text.length) current += text[++index]
      continue
    }
    const separator = separators.find((candidate) => text.startsWith(candidate, index))
    if (separator) {
      parts.push(current)
      current = ''
      index += separator.length - 1
      continue
    }
    current += char
  }
  parts.push(current)
  return parts.map((part) => part.trim()).filter(Boolean)
}

function stripParens(fragment) {
  let value = fragment.trim()
  while (value.startsWith('(')) value = value.slice(1).trim()
  while (value.endsWith(')')) value = value.slice(0, -1).trim()
  return value
}

function tokenize(fragment) {
  const tokens = []
  let current = ''
  let quote = null
  let started = false
  for (let index = 0; index < fragment.length; index += 1) {
    const char = fragment[index]
    if (quote) {
      if (char === quote) quote = null
      else current += char
      started = true
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) {
        tokens.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
    started = true
  }
  if (started) tokens.push(current)
  return tokens
}

function extractCommands(runText) {
  const commands = []
  for (const logical of mergeContinuations(runText)) {
    for (const fragment of splitUnquoted(logical, ['&&', ';'])) {
      for (const stage of splitUnquoted(stripParens(fragment), ['|'])) {
        const clean = stripParens(stage)
        const tokens = tokenize(clean)
        if (tokens.length > 0) commands.push(tokens)
      }
    }
  }
  return commands
}

/* ------------------------------------------------------------- allowlist */

const CONTROL = new Set([
  'then',
  'else',
  'fi',
  'do',
  'done',
  'set',
  'true',
  'false',
  'exit',
  'echo',
  'printf',
  'cd',
])
const EXPORT_VARS = new Set(['BLENDER_BIN', 'DSH_BLENDER_EXE'])

const SETUP = [
  ['npm', 'ci'],
  ['npm', 'install'],
  ['python', '-m', 'pip', 'install'],
  ['node', 'scripts/setup-dev.mjs'],
  ['node', 'scripts/stage-win-helper.mjs'],
  ['sudo', 'apt-get'],
  ['mkdir', '-p', '.cache'],
  ['git', 'fetch', '--no-tags', 'origin', 'main:refs/remotes/origin/main'],
  ['curl', '-fsSL'],
  ['sha256sum', '-c'],
  ['tar', '-xJf'],
  ['.cache/blender-4.2.23/blender', '--version'],
  ['python', '-m', 'zipfile'],
  ['New-Item'],
]

const PACKAGE_FRAGMENTS = [
  ['mkdir', '-p', 'release-assets'],
  ['npm', 'pack', '--json', '--pack-destination'],
  ['cp', 'blender/addon/dsh_blender_bridge.zip', 'release-assets/'],
  ['cd', 'release-assets'],
  ['sha256sum'],
  ['printf'],
  ['tar', '-tzf'],
  ['grep'],
  ['cat'],
]

const PUBLISH = [
  ['npm', 'publish'],
  ['gh', 'release'],
  ['npm', 'run', 'publish:extension', '--'],
]

const CONDITION = [
  ['git', 'rev-parse'],
  ['gh', 'release', 'view'],
]

function matches(tokens, entry) {
  return entry.every((token, index) => tokens[index] === token)
}

function isSetup(tokens) {
  if (matches(tokens, ['mkdir', '-p']) && String(tokens[2] || '').startsWith('.cache')) return true
  if (
    tokens[0] === 'python' &&
    tokens[1] === '-c' &&
    String(tokens[2] || '').startsWith('import cv2')
  ) {
    return true
  }
  return SETUP.some((entry) => matches(tokens, entry))
}

function isPublish(tokens) {
  return PUBLISH.some((entry) => matches(tokens, entry))
}

function isPackageFragment(tokens) {
  return PACKAGE_FRAGMENTS.some((entry) => matches(tokens, entry))
}

function isControl(tokens) {
  const first = tokens[0]
  if (CONTROL.has(first)) return true
  if (first === 'if' || first === 'elif') {
    const rest = tokens.slice(1)
    if (rest[0] === '[' || rest[0] === '[[') return true
    return CONDITION.some((entry) => matches(rest, entry))
  }
  if (first === 'for' || first === 'while') return true
  if (first === 'export' && tokens.length > 1) {
    const name = tokens[1].split('=')[0]
    return EXPORT_VARS.has(name)
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(first)) return true
  if (first === 'ARGS+=' || first === 'ARGS=') return true
  return false
}

function gateIds(tokens) {
  const rest = tokens.slice(3)
  if (rest.length === 0) return { valid: true, ids: [] }
  if (rest[0] !== '--') return { valid: false, ids: [] }
  const args = rest.slice(1)
  if (args.length === 1 && args[0] === '--only') return { valid: false, ids: [] }
  if (args.length === 2 && args[0] === '--only') {
    return {
      valid: true,
      ids: args[1]
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    }
  }
  return { valid: false, ids: [] }
}

function checkWorkflowCommands(workflow) {
  const errors = []
  for (const job of workflow.jobs) {
    const releaseJob = [
      'verify',
      'windows-helper',
      'package',
      'draft-release',
      'publish-extension',
      'publish-npm',
    ].includes(job.name)
    const publishJob = job.name === 'publish-extension' || job.name === 'publish-npm'
    for (const step of job.steps) {
      if (!step.run) continue
      const isPackageStep = step.name === 'Pack npm tarball and checksums'
      for (const tokens of extractCommands(step.run)) {
        const location = workflow.file + ':' + step.line
        if (tokens[0] === 'npm' && tokens[1] === 'run' && tokens[2] === 'gate') {
          const gate = gateIds(tokens)
          if (!gate.valid) {
            errors.push(location + ': malformed gate invocation: ' + tokens.join(' '))
            continue
          }
          for (const id of gate.ids) {
            if (!ROW_IDS.has(id)) errors.push(location + ': unknown gate row id ' + id)
          }
          continue
        }
        if (isControl(tokens)) continue
        if (isPackageStep) {
          if (isPackageFragment(tokens)) continue
          errors.push(
            location + ': command outside the release package allowlist: ' + tokens.join(' '),
          )
          continue
        }
        if (publishJob && isPublish(tokens)) continue
        if (playbookAllows(job, releaseJob, tokens)) continue
        if (isSetup(tokens)) continue
        errors.push(location + ': command outside the setup/gate allowlist: ' + tokens.join(' '))
      }
    }
  }
  return errors
}

function playbookAllows(job, releaseJob, tokens) {
  if (!releaseJob) return false
  if (job.name === 'draft-release' && matches(tokens, ['gh', 'release', 'create'])) return true
  if (
    (job.name === 'windows-helper' || job.name === 'package') &&
    matches(tokens, ['npm', 'run', 'check:win-helper'])
  ) {
    return true
  }
  return false
}

/* --------------------------------------------------------------- policies */

export function checkPr(workflow) {
  const errors = []
  const names = workflow.jobs.map((job) => job.name)
  const triggerNames = workflow.triggers.map((trigger) => trigger.name)
  if (!triggerNames.includes('pull_request')) {
    errors.push(workflow.file + ': missing pull_request trigger')
  }
  for (const trigger of workflow.triggers) {
    if (!['pull_request', 'workflow_dispatch', 'push'].includes(trigger.name)) {
      errors.push(workflow.file + ':' + trigger.line + ': unexpected trigger ' + trigger.name)
    }
    if (trigger.name === 'push' && !trigger.branches.includes('main')) {
      errors.push(workflow.file + ':' + trigger.line + ': push must target main')
    }
  }
  if (workflow.permissions.contents !== 'read') {
    errors.push(workflow.file + ': top-level permissions must be contents: read')
  }
  for (const job of workflow.jobs) {
    if (!Number.isInteger(job.timeoutMinutes) || job.timeoutMinutes <= 0) {
      errors.push(workflow.file + ':' + job.line + ': job ' + job.name + ' needs timeout-minutes')
    }
    for (const step of job.steps) {
      if (!step.uses) continue
      if (!SHA.test(step.uses)) {
        errors.push(
          workflow.file +
            ':' +
            step.line +
            ': action is not pinned to a 40-character SHA: ' +
            step.uses,
        )
      }
      if (
        step.uses.startsWith('actions/checkout@') &&
        step.with['persist-credentials'] !== 'false'
      ) {
        errors.push(
          workflow.file + ':' + step.line + ': checkout must set persist-credentials: false',
        )
      }
    }
  }
  for (const required of ['gate', 'windows-gate', 'blender-gate', 'coverage-gate']) {
    if (!names.includes(required)) errors.push(workflow.file + ': missing job ' + required)
  }
  const gate = workflow.jobs.find((job) => job.name === 'gate')
  if (gate && !hasGateCommand(gate, [])) {
    errors.push(workflow.file + ': gate job must run npm run gate')
  }
  if (gate && !gate.needs.includes('windows-gate')) {
    errors.push(workflow.file + ': gate must need windows-gate before running smoke-install')
  }
  const gateHelper = gate?.steps.find(
    (step) =>
      step.uses &&
      step.uses.startsWith('actions/download-artifact@') &&
      String(step.with.name) === 'win-hidden-desktop' &&
      String(step.with.path).replace(/\/$/, '') === 'vendor/win-hidden-desktop',
  )
  if (gate && !gateHelper) {
    errors.push(
      workflow.file +
        ': gate must download the windows-helper artifact into vendor/win-hidden-desktop',
    )
  }
  const windows = workflow.jobs.find((job) => job.name === 'windows-gate')
  if (
    windows &&
    !hasGateCommand(windows, [
      'win-helper-build',
      'win-helper-e2e',
      'win-helper-check',
      'blender-native-animation',
    ])
  ) {
    errors.push(
      workflow.file + ': windows-gate must run the win-helper rows and blender-native-animation',
    )
  }
  if (windows) {
    const text = runText(windows)
    if (!text.includes('blender-4.2.23')) {
      errors.push(workflow.file + ': windows-gate must download Blender 4.2.23')
    }
    if (!text.includes(BLENDER_WIN_SHA)) {
      errors.push(workflow.file + ': windows-gate must verify the Blender sha256')
    }
    const helperUpload = windows.steps.find(
      (step) =>
        step.uses &&
        step.uses.startsWith('actions/upload-artifact@') &&
        String(step.with.name) === 'win-hidden-desktop',
    )
    if (!helperUpload) {
      errors.push(workflow.file + ': windows-gate must upload the windows-helper artifact')
    }
  }
  const blender = workflow.jobs.find((job) => job.name === 'blender-gate')
  if (blender) {
    if (
      !hasGateCommand(blender, ['blender-validate', 'linux-preview', 'blender-native-animation'])
    ) {
      errors.push(
        workflow.file +
          ': blender-gate must run blender-validate,linux-preview,blender-native-animation',
      )
    }
    const text = runText(blender)
    for (const packageName of BLENDER_APT) {
      if (!text.includes(packageName)) {
        errors.push(workflow.file + ': blender-gate must install ' + packageName)
      }
    }
    if (!text.includes('blender-4.2.23')) {
      errors.push(workflow.file + ': blender-gate must download Blender 4.2.23')
    }
    if (!text.includes(BLENDER_SHA)) {
      errors.push(workflow.file + ': blender-gate must verify the Blender sha256')
    }
  }
  const coverage = workflow.jobs.find((job) => job.name === 'coverage-gate')
  if (coverage && !hasGateCommand(coverage, ['coverage-js', 'coverage-python', 'coverage-check'])) {
    errors.push(
      workflow.file + ': coverage-gate must run coverage-js,coverage-python,coverage-check',
    )
  }
  return errors
}

function runText(job) {
  return job.steps.map((step) => step.run || '').join('\n')
}

function hasGateCommand(job, expected) {
  for (const step of job.steps) {
    if (!step.run) continue
    for (const tokens of extractCommands(step.run)) {
      if (tokens[0] !== 'npm' || tokens[1] !== 'run' || tokens[2] !== 'gate') continue
      const gate = gateIds(tokens)
      if (!gate.valid) continue
      if (expected.length === 0 && gate.ids.length === 0) return true
      if (expected.length > 0 && expected.every((id) => gate.ids.includes(id))) {
        return true
      }
    }
  }
  return false
}

export function checkRelease(workflow) {
  const errors = []
  const triggerNames = workflow.triggers.map((trigger) => trigger.name)
  if (triggerNames.length !== 1 || triggerNames[0] !== 'workflow_dispatch') {
    errors.push(workflow.file + ': release must be workflow_dispatch only')
  }
  const version = workflow.inputs.version || {}
  const dryRun = workflow.inputs.dry_run || {}
  const publishNpm = workflow.inputs.publish_npm || {}
  const publishExtension = workflow.inputs.publish_extension || {}
  if (version.type !== 'string' || version.required !== 'true') {
    errors.push(workflow.file + ': version input must be a required string')
  }
  if (
    dryRun.type !== 'boolean' ||
    dryRun.required !== 'true' ||
    String(dryRun.default) !== 'true'
  ) {
    errors.push(workflow.file + ': dry_run must be a required boolean defaulting to true')
  }
  for (const [name, input] of [
    ['publish_npm', publishNpm],
    ['publish_extension', publishExtension],
  ]) {
    if (
      input.type !== 'boolean' ||
      input.required !== 'true' ||
      String(input.default) !== 'false'
    ) {
      errors.push(workflow.file + ': ' + name + ' must be a required boolean defaulting to false')
    }
  }
  if (workflow.permissions.contents !== 'read') {
    errors.push(workflow.file + ': top-level permissions must be contents: read')
  }
  const jobs = new Map(workflow.jobs.map((job) => [job.name, job]))
  for (const job of workflow.jobs) {
    if (!Number.isInteger(job.timeoutMinutes) || job.timeoutMinutes <= 0) {
      errors.push(workflow.file + ':' + job.line + ': job ' + job.name + ' needs timeout-minutes')
    }
    for (const step of job.steps) {
      if (!step.uses) continue
      if (!SHA.test(step.uses)) {
        errors.push(
          workflow.file +
            ':' +
            step.line +
            ': action is not pinned to a 40-character SHA: ' +
            step.uses,
        )
      }
      if (
        step.uses.startsWith('actions/checkout@') &&
        step.with['persist-credentials'] !== 'false'
      ) {
        errors.push(
          workflow.file + ':' + step.line + ': checkout must set persist-credentials: false',
        )
      }
    }
  }
  const verify = jobs.get('verify')
  if (!verify) {
    errors.push(workflow.file + ': missing verify job')
  } else {
    const gateEnv = verify.steps.find(
      (step) =>
        step.run &&
        extractCommands(step.run).some((tokens) => matches(tokens, ['npm', 'run', 'gate'])),
    )
    if (!gateEnv) {
      errors.push(workflow.file + ': verify must run npm run gate')
    } else if (gateEnv.env.VERSION !== '${{ inputs.version }}') {
      errors.push(workflow.file + ': verify gate step must export VERSION from inputs.version')
    }
    const requiredRows = [
      'release-consistency',
      'parity',
      'smoke-install',
      'blender-validate',
      'coverage-js',
      'coverage-python',
      'coverage-check',
    ]
    if (!hasGateCommand(verify, requiredRows)) {
      errors.push(
        workflow.file + ': verify must run the release-only gate rows ' + requiredRows.join(','),
      )
    }
    if (!hasGateCommand(verify, [])) {
      errors.push(workflow.file + ': verify must run the full local gate')
    }
    if (runText(verify).includes('npm run smoke:install')) {
      errors.push(
        workflow.file +
          ': verify must run the smoke-install gate row, not npm run smoke:install directly',
      )
    }
    if (!verify.needs.includes('windows-helper')) {
      errors.push(workflow.file + ': verify must need windows-helper before running smoke-install')
    }
    const helperDownload = verify.steps.find(
      (step) =>
        step.uses &&
        step.uses.startsWith('actions/download-artifact@') &&
        String(step.with.name) === 'win-hidden-desktop' &&
        String(step.with.path).replace(/\/$/, '') === 'vendor/win-hidden-desktop',
    )
    if (!helperDownload) {
      errors.push(
        workflow.file +
          ': verify must download the windows-helper artifact into vendor/win-hidden-desktop',
      )
    }
  }
  for (const name of ['windows-helper', 'package']) {
    const job = jobs.get(name)
    if (!job) {
      errors.push(workflow.file + ': missing job ' + name)
      continue
    }
    if (job.name === 'windows-helper') {
      if (!hasGateCommand(job, ['win-helper-build', 'win-helper-e2e'])) {
        errors.push(workflow.file + ': windows-helper must run win-helper-build,win-helper-e2e')
      }
    }
    if (job.name === 'package' && !hasGateCommand(job, ['package'])) {
      errors.push(workflow.file + ': package must run the package row')
    }
    if (!runText(job).includes('npm run check:win-helper')) {
      errors.push(workflow.file + ': ' + name + ' must keep check:win-helper')
    }
  }
  const packStep = workflow.jobs
    .find((job) => job.name === 'package')
    ?.steps.find((step) => step.name === 'Pack npm tarball and checksums')
  if (!packStep) {
    errors.push(workflow.file + ': missing Pack npm tarball and checksums step')
  } else {
    const text = packStep.run || ''
    for (const required of [
      'npm pack --json --pack-destination',
      'sha256sum',
      'tar -tzf',
      'cat ',
    ]) {
      if (!text.includes(required)) {
        errors.push(workflow.file + ': package step must include ' + required)
      }
    }
  }
  for (const name of ['draft-release', 'publish-extension', 'publish-npm']) {
    const job = jobs.get(name)
    if (!job) {
      errors.push(workflow.file + ': missing job ' + name)
      continue
    }
    if (!job.needs.includes('verify') || !job.needs.includes('package')) {
      errors.push(workflow.file + ': ' + name + ' must need verify and package')
    }
    if (!job.environment) {
      errors.push(workflow.file + ': ' + name + ' must use environment: release')
    }
    if (!job.if || !job.if.includes('!inputs.dry_run')) {
      errors.push(workflow.file + ': ' + name + ' must be gated by !inputs.dry_run')
    }
  }
  const draft = jobs.get('draft-release')
  if (draft && !stepNamed(draft, 'Require main branch')) {
    errors.push(workflow.file + ': draft-release must keep the main-branch gate')
  }
  if (draft && !stepNamed(draft, 'Check tag and release do not exist')) {
    errors.push(workflow.file + ': draft-release must keep the tag/release check')
  }
  const extension = jobs.get('publish-extension')
  if (extension) {
    if (!extension.if.includes('inputs.publish_extension')) {
      errors.push(workflow.file + ': publish-extension must be gated by inputs.publish_extension')
    }
    if (!stepNamed(extension, 'Refuse a prerelease marketplace upload')) {
      errors.push(workflow.file + ': publish-extension must keep the prerelease refusal')
    }
    if (!stepNamed(extension, 'Require the extension upload token')) {
      errors.push(workflow.file + ': publish-extension must keep the token gate')
    }
  }
  const npm = jobs.get('publish-npm')
  if (npm) {
    if (!npm.needs.includes('draft-release')) {
      errors.push(workflow.file + ': publish-npm must need draft-release')
    }
    if (npm.permissions['id-token'] !== 'write') {
      errors.push(workflow.file + ': publish-npm must set id-token: write')
    }
    const text = runText(npm)
    if (!text.includes('--provenance')) {
      errors.push(workflow.file + ': npm publish must carry --provenance')
    }
    if (!text.includes('--tag "${NPM_TAG}"')) {
      errors.push(workflow.file + ': npm publish must carry --tag "${NPM_TAG}"')
    }
    if (!text.includes('NPM_TAG=alpha') || !text.includes('NPM_TAG=latest')) {
      errors.push(
        workflow.file + ': publish-npm must select alpha for prereleases and latest otherwise',
      )
    }
    if (!text.includes('if [[ "${VERSION}" == *-* ]]')) {
      errors.push(workflow.file + ': publish-npm must branch on a prerelease version')
    }
  }
  return errors
}

function stepNamed(job, name) {
  return job.steps.some((step) => step.name === name)
}

function checkPackagePolicy() {
  const errors = []
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  if (pkg.scripts.prepack !== 'npm run build') {
    errors.push('package.json: prepack must be exactly npm run build')
  }
  const counts = {}
  for (const row of ROWS) counts[row.id] = (counts[row.id] || 0) + 1
  if (counts['git-hygiene'] !== 1) errors.push('scripts/gate.mjs: expected one git-hygiene row')
  if (counts['build-check'] !== 1) errors.push('scripts/gate.mjs: expected one build-check row')
  if (existsSync(path.join(ROOT, 'docs', 'architecture'))) {
    errors.push('docs/architecture/: the architecture guide lives at docs/architecture.md')
  }
  return errors
}

/* --------------------------------------------------------------- self-test */

const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'
const SETUP_NODE = 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1'
const DOWNLOAD_ARTIFACT = 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333'
const UPLOAD_ARTIFACT = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9'

export function fixturePr() {
  return `name: PR gate
on:
  pull_request:
  workflow_dispatch:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  gate:
    needs:
      - windows-gate
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - name: Download the Windows hidden-desktop helper
        uses: ${DOWNLOAD_ARTIFACT}
        with:
          name: win-hidden-desktop
          path: vendor/win-hidden-desktop
      - uses: ${SETUP_NODE}
        with:
          node-version: '24'
      - name: Install dependencies
        run: npm ci --legacy-peer-deps
      - name: Set up development environment
        run: node scripts/setup-dev.mjs
      - name: Gate
        run: npm run gate
  windows-gate:
    runs-on: windows-latest
    timeout-minutes: 30
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - name: Setup
        run: |
          mkdir -p .cache
          curl -fsSL https://mirrors.ocf.berkeley.edu/blender/release/Blender4.2/blender-4.2.23-windows-x64.zip -o .cache/blender-4.2.23-windows-x64.zip
          echo "${BLENDER_WIN_SHA}  .cache/blender-4.2.23-windows-x64.zip" | sha256sum -c -
          mkdir -p .cache/blender-4.2.23
          python -m zipfile -e .cache/blender-4.2.23-windows-x64.zip .cache/blender-4.2.23
      - name: Gate
        run: npm run gate -- --only win-helper-build,win-helper-e2e,win-helper-check,blender-native-animation
      - name: Upload the packaged helper
        uses: ${UPLOAD_ARTIFACT}
        with:
          name: win-hidden-desktop
          path: vendor/win-hidden-desktop/
  blender-gate:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - name: Setup
        run: |
          sudo apt-get update
          sudo apt-get install -y --no-install-recommends xvfb libgl1 libegl1 libxkbcommon0 libxi6 libxxf86vm1 libxfixes3 libxrender1 libsm6 libice6 libxrandr2 libxinerama1 libxcursor1 libgomp1
          mkdir -p .cache
          curl -fsSL https://mirrors.ocf.berkeley.edu/blender/release/Blender4.2/blender-4.2.23-linux-x64.tar.xz -o /tmp/blender-4.2.23.tar.xz
          echo "${BLENDER_SHA}  /tmp/blender-4.2.23.tar.xz" | sha256sum -c -
          mkdir -p .cache/blender-4.2.23
          tar -xJf /tmp/blender-4.2.23.tar.xz -C .cache/blender-4.2.23 --strip-components=1
          export BLENDER_BIN=$PWD/.cache/blender-4.2.23/blender
          export DSH_BLENDER_EXE=$BLENDER_BIN
      - name: Gate
        run: npm run gate -- --only blender-validate,linux-preview,blender-native-animation
  coverage-gate:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - name: Gate
        run: npm run gate -- --only coverage-js,coverage-python,coverage-check
`
}

export function fixtureRelease() {
  return `name: Manual CD
on:
  workflow_dispatch:
    inputs:
      version:
        required: true
        default: '3.1.0-alpha.2.1'
        type: string
      dry_run:
        required: true
        default: true
        type: boolean
      publish_npm:
        required: true
        default: false
        type: boolean
      publish_extension:
        required: true
        default: false
        type: boolean
permissions:
  contents: read
jobs:
  verify:
    needs:
      - windows-helper
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - name: Download the Windows hidden-desktop helper
        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: win-hidden-desktop
          path: vendor/win-hidden-desktop
      - name: Set up development environment
        run: node scripts/setup-dev.mjs
      - name: Gate
        env:
          VERSION: \${{ inputs.version }}
        run: |
          npm run gate
          npm run gate -- --only release-consistency,parity,smoke-install,blender-validate,coverage-js,coverage-python,coverage-check
  windows-helper:
    runs-on: windows-latest
    timeout-minutes: 20
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - name: Gate
        run: npm run gate -- --only win-helper-build,win-helper-e2e
      - name: Stage
        run: node scripts/stage-win-helper.mjs
      - name: Check
        run: npm run check:win-helper -- --packed
  package:
    needs: [verify, windows-helper]
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - name: Gate
        run: npm run gate -- --only package
      - name: Check
        run: npm run check:win-helper
      - name: Pack npm tarball and checksums
        run: |
          mkdir -p release-assets
          npm pack --json --pack-destination release-assets
          cp blender/addon/dsh_blender_bridge.zip release-assets/
          (cd release-assets && sha256sum * > SHA256SUMS)
          printf 'Release %s.\\n' "\${{ inputs.version }}" > release-assets/extension-release-notes.md
          tar -tzf release-assets/*.tgz | grep -E '^package/vendor/win-hidden-desktop/dsh-blender-hidden-desktop\\.exe$'
          cat release-assets/SHA256SUMS
  draft-release:
    needs: [verify, package]
    if: \${{ !inputs.dry_run }}
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment:
      name: release
    steps:
      - name: Require main branch
        run: |
          if [ "\${GITHUB_REF_NAME}" != "main" ]; then
            exit 1
          fi
      - name: Check tag and release do not exist
        run: |
          if git rev-parse "refs/tags/v\${VERSION}" >/dev/null 2>&1; then
            exit 1
          fi
          if gh release view "v\${VERSION}" >/dev/null 2>&1; then
            exit 1
          fi
  publish-extension:
    needs: [verify, package]
    if: \${{ !inputs.dry_run && inputs.publish_extension }}
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment:
      name: release
    steps:
      - name: Refuse a prerelease marketplace upload
        run: exit 1
      - name: Require the extension upload token
        run: |
          if [ -z "$BLENDER_EXTENSIONS_TOKEN" ]; then
            exit 1
          fi
      - name: Upload extension version
        run: |
          npm run publish:extension -- \\
            --zip release/dsh_blender_bridge.zip \\
            --notes-file release/extension-release-notes.md
  publish-npm:
    needs: [verify, package, draft-release]
    if: \${{ !inputs.dry_run && inputs.publish_npm }}
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment:
      name: release
    permissions:
      contents: read
      id-token: write
    steps:
      - name: Publish tarball
        env:
          VERSION: \${{ inputs.version }}
        run: |
          if [[ "\${VERSION}" == *-* ]]; then
            NPM_TAG=alpha
          else
            NPM_TAG=latest
          fi
          npm publish ./release/*.tgz --access public --provenance --tag "\${NPM_TAG}"
`
}

function selfTest() {
  const failures = []
  const check = (name, condition) => {
    if (!condition) failures.push(name)
  }
  const pr = parseWorkflow(fixturePr(), 'fixture-pr.yml')
  const release = parseWorkflow(fixtureRelease(), 'fixture-release.yml')

  check('valid PR passes', checkPr(pr).length === 0)
  check('valid release passes', checkRelease(release).length === 0)

  const quoted = extractCommands(`python -c "import cv2; print(cv2.__version__)" && npm run gate`)
  check(
    'quoted separators stay inside argv',
    quoted.length === 2 && quoted[0][2] === 'import cv2; print(cv2.__version__)',
  )
  const quotedAnd = extractCommands('node -e "a && b"')
  check('quoted && stays inside argv', quotedAnd.length === 1 && quotedAnd[0][2] === 'a && b')
  const continued = extractCommands('npm run gate -- \\\n  --only typecheck,format')
  check('backslash continuation merges', continued.length === 1 && continued[0].length === 6)
  const ifBlock = extractCommands('if [ -z "$X" ]; then\n  echo no\nelse\n  exit 1\nfi')
  check('if/branch control is not a failure', checkTokens(ifBlock))
  const pipeline = extractCommands('echo "x" | sha256sum -c -')
  check(
    'pipeline stages are checked',
    pipeline.length === 2 && isControl(pipeline[0]) && isSetup(pipeline[1]),
  )
  const subshell = extractCommands('(cd release-assets && sha256sum * > SHA256SUMS)')
  check(
    'parenthesized subshell recurses',
    subshell.length === 2 && subshell[0][0] === 'cd' && subshell[1][0] === 'sha256sum',
  )

  const unknown = parseWorkflow(fixturePr(), 'fixture-pr.yml')
  const unknownStep = unknown.jobs[0].steps.find((step) => step.name === 'Gate')
  unknownStep.run = 'npm run gate -- --only does-not-exist'
  check(
    'unknown row id fails',
    checkWorkflowCommands(unknown).some((error) => error.includes('unknown gate row id')),
  )

  const unpinned = parseWorkflow(fixturePr(), 'fixture-pr.yml')
  unpinned.jobs[0].steps[0].uses = 'actions/checkout@v4'
  check(
    'unpinned action fails',
    checkPr(unpinned).some((error) => error.includes('40-character SHA')),
  )

  const noGate = parseWorkflow(fixtureRelease(), 'fixture-release.yml')
  const verifyGate = noGate.jobs
    .find((job) => job.name === 'verify')
    .steps.find((step) => step.name === 'Gate')
  verifyGate.run = 'npm run smoke:install'
  check(
    'release without a gate step fails',
    checkRelease(noGate).some((error) => error.includes('verify must run npm run gate')),
  )

  const directSmoke = parseWorkflow(fixtureRelease(), 'fixture-release.yml')
  const directVerify = directSmoke.jobs.find((job) => job.name === 'verify')
  const directGate = directVerify.steps.find((step) => step.name === 'Gate')
  directGate.run = directGate.run.replace('smoke-install,', '')
  directVerify.steps.push({
    name: 'Clean-install smoke',
    run: 'npm run smoke:install',
    line: 1,
    env: {},
  })
  check(
    'direct smoke step fails',
    checkRelease(directSmoke).some((error) => error.includes('smoke-install gate row')),
  )

  const noProvenance = parseWorkflow(fixtureRelease(), 'fixture-release.yml')
  const npmJob = noProvenance.jobs.find((job) => job.name === 'publish-npm')
  npmJob.steps[0].run = npmJob.steps[0].run.replace(' --provenance', '')
  check(
    'publish without --provenance fails',
    checkRelease(noProvenance).some((error) => error.includes('--provenance')),
  )

  const noOidc = parseWorkflow(fixtureRelease(), 'fixture-release.yml')
  const oidcJob = noOidc.jobs.find((job) => job.name === 'publish-npm')
  oidcJob.permissions = { contents: 'read' }
  check(
    'publish without id-token: write fails',
    checkRelease(noOidc).some((error) => error.includes('id-token: write')),
  )

  const wrongTag = parseWorkflow(fixtureRelease(), 'fixture-release.yml')
  const tagJob = wrongTag.jobs.find((job) => job.name === 'publish-npm')
  tagJob.steps[0].run = tagJob.steps[0].run.replace('NPM_TAG=alpha', 'NPM_TAG=latest')
  check(
    'prerelease selecting latest fails',
    checkRelease(wrongTag).some((error) => error.includes('alpha for prereleases')),
  )

  if (failures.length > 0) {
    console.error('workflow-coverage self-test failed: ' + failures.join(', '))
    process.exit(1)
  }
  console.log('workflow-coverage self-test OK')
}

function checkTokens(commands) {
  return commands.every((tokens) => isControl(tokens))
}

/* ------------------------------------------------------------------ main */

function main() {
  const argv = process.argv.slice(2)
  selfTest()
  if (argv.includes('--self-test')) process.exit(0)
  const errors = []
  for (const file of [PR_FILE, RELEASE_FILE]) {
    const full = path.join(ROOT, file)
    if (!existsSync(full)) {
      errors.push(file + ': missing workflow')
      continue
    }
    const workflow = parseWorkflow(readFileSync(full, 'utf8'), file)
    errors.push(...checkWorkflowCommands(workflow))
    errors.push(...(file === PR_FILE ? checkPr(workflow) : checkRelease(workflow)))
  }
  errors.push(...checkPackagePolicy())
  if (errors.length > 0) {
    for (const error of errors) console.error('workflow-coverage: ' + error)
    process.exit(1)
  }
  console.log('workflow-coverage: OK')
}

function isMain() {
  if (!process.argv[1]) return false
  return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
}

if (isMain()) {
  try {
    main()
  } catch (error) {
    console.error('workflow-coverage: ' + String(error && error.message ? error.message : error))
    process.exit(1)
  }
}
