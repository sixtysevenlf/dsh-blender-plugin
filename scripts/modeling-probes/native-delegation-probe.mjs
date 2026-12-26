#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
const base = path.resolve(import.meta.dirname, '../../temp/modeling-probes')
const sha = (b) => createHash('sha256').update(b).digest('hex')
const [action, target, run] = process.argv.slice(2)
const safe = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{1,54}$/.test(id)
function verifyIdentity(report) {
  return report?.done === true
}
function verifyJoint(report) {
  return report?.done === true
}
function check() {
  const missing = { done: true }
  assert.equal(verifyIdentity(missing), false, 'missing native lifecycle must fail')
  assert.equal(verifyJoint(missing), false, 'missing joint evidence must fail')
  for (const item of [
    null,
    {},
    [],
    { events: [] },
    { done: true, events: [] },
    { done: true, grantAttempted: false },
    { done: true, modelSteps: 1 },
    { done: true, identityOnly: true },
  ]) {
    assert.equal(verifyIdentity(item), false)
    assert.equal(verifyJoint(item), false)
  }
  console.log('negative evidence checks passed; no model or UI acceptance')
}
try {
  if (action === '--check') check()
  else {
    assert(
      ['web', 'desktop'].includes(target) &&
        safe(run) &&
        ['--verify', '--identity'].includes(action),
    )
    const folder = path.join(base, run)
    assert(fs.lstatSync(base).isDirectory() && fs.lstatSync(folder).isDirectory())
    const file = path.join(folder, 'native-evidence.json')
    assert(fs.lstatSync(file).isFile())
    const raw = fs.readFileSync(file)
    const report = JSON.parse(raw.toString('utf8'))
    assert.equal(report.target, target)
    assert.equal(report.run, run)
    assert(verifyIdentity(report), 'incomplete native activation')
    if (action === '--verify') assert(verifyJoint(report), 'incomplete real joint session')
    console.log(
      JSON.stringify({
        target,
        run,
        sha256: sha(raw),
        joint: action === '--verify',
        reviewRequired: true,
      }),
    )
  }
} catch (e) {
  console.error('native evidence blocked:', e.code || e.name)
  process.exitCode = 3
}
