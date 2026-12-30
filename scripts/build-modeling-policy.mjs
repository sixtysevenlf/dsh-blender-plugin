#!/usr/bin/env node
/**
 * scripts/build-modeling-policy.mjs —— 生成独立安装态已批准评估策略。
 *
 * 只把脱敏批准锚、已批准规则包数据与五类高风险分类写入
 * lib/modeling/evaluation-policy-v1.json；不复制 tests、批准人账号、事件标识、
 * 原话或工作目录。每次构建先删除旧输出，任何源缺失、批准缺失或摘要不符都会
 * 失败退出，避免旧产物被 npm pack 带入安装包。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = path.resolve(HERE, '..')

export const PACKAGED_POLICY_RELATIVE_PATH = 'lib/modeling/evaluation-policy-v1.json'

const CONFIG_RELATIVE_PATH = 'config/modeling-policy-approval-v1.json'
const RULES_RELATIVE_PATH = 'tests/fixtures/modeling/evaluation-rules-v1.json'
const HIGH_RISK_RELATIVE_PATH = 'tests/fixtures/modeling/high-risk-v1.json'

const POLICY_KIND = 'dsh-modeling-evaluation-policy'
const APPROVAL_DATE = '2026-12-28'
const SOURCE_TYPE = 'developer-explicit-content-acceptance'
const USER_MESSAGE_SHA256 = '4770548093d62b812473ae71e2ed6174f7e844d80bb4d472508ac6a926a2c330'
const PACK_ID = 'evaluation-rules'
const PACK_VERSION = 'v1'
const PACK_DIGEST = 'fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a'
const HIGH_RISK_RULE_VERSION = 'high-risk-v1'
const HIGH_RISK_DIGEST = '3c99e22f55777c8f3f2586f157f8ac9ac3f532635eeffd374cdf74caa1223cce'
const CLASSIFICATION_DIGEST = '76790be809adbff35b438dbb488c6a0bbba1586f8c7ec0350117f18c790215d4'
const APPROVAL_ANCHOR_DIGEST = 'b74c6d5111587a760c5af279eab40fc570d7b6d4d82ad6390fed4a561f44e8f2'
const PRIVATE_MARKERS = [
  'sixtysevenlf',
  'ask_91a659912f7cbe496e80adef',
  '批准这五类规则和对应正文',
  'local-workspace',
  'temp/test-artifacts',
  'decision_quote',
  'approved_by',
  'decision_ref',
  'source_draft',
  'authority',
]

function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number in policy source')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']'
  }
  if (value !== null && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key]))
        .join(',') +
      '}'
    )
  }
  throw new Error('unsupported JSON value in policy source')
}

function sha256Json(value) {
  return crypto.createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireObject(value, label, requiredKeys) {
  if (!isPlainObject(value)) throw new Error(label + ' must be an object')
  const actual = Object.keys(value).sort()
  const expected = [...requiredKeys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(label + ' has unexpected or missing fields')
  }
  return value
}

function requireString(value, label, expected) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(label + ' must be a non-empty string')
  }
  if (expected !== undefined && value !== expected) {
    throw new Error(label + ' differs from approved anchor')
  }
  return value
}

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) throw new Error('missing ' + label + ': ' + filePath)
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    throw new Error('invalid JSON for ' + label + ': ' + error.message, { cause: error })
  }
}

function validateApprovalConfig(config) {
  const obj = requireObject(config, 'approval config', [
    'version',
    'approval_date',
    'source_type',
    'user_message_sha256',
    'scope',
  ])
  if (obj.version !== 1) throw new Error('approval config version must be 1')
  requireString(obj.approval_date, 'approval config approval_date', APPROVAL_DATE)
  requireString(obj.source_type, 'approval config source_type', SOURCE_TYPE)
  requireString(obj.user_message_sha256, 'approval config user_message_sha256', USER_MESSAGE_SHA256)
  const scope = requireObject(obj.scope, 'approval config scope', ['rulepack', 'high_risk'])
  const rulepack = requireObject(scope.rulepack, 'approval config rulepack', [
    'id',
    'version',
    'sha256',
  ])
  requireString(rulepack.id, 'approval config rulepack id', PACK_ID)
  requireString(rulepack.version, 'approval config rulepack version', PACK_VERSION)
  requireString(rulepack.sha256, 'approval config rulepack sha256', PACK_DIGEST)
  const highRisk = requireObject(scope.high_risk, 'approval config high_risk', [
    'rule_version',
    'content_sha256',
    'classification_sha256',
  ])
  requireString(
    highRisk.rule_version,
    'approval config high_risk rule_version',
    HIGH_RISK_RULE_VERSION,
  )
  requireString(
    highRisk.content_sha256,
    'approval config high_risk content_sha256',
    HIGH_RISK_DIGEST,
  )
  requireString(
    highRisk.classification_sha256,
    'approval config high_risk classification_sha256',
    CLASSIFICATION_DIGEST,
  )
  if (sha256Json(obj) !== APPROVAL_ANCHOR_DIGEST) {
    throw new Error('approval anchor digest mismatch')
  }
  return obj
}

function validateRulepackSource(rules) {
  if (!isPlainObject(rules)) throw new Error('rulepack source must be an object')
  if (sha256Json(rules) !== PACK_DIGEST) throw new Error('approved rule pack digest mismatch')
  if (rules.version !== 1 || rules.status !== 'active') {
    throw new Error('rulepack source must be active schema version 1')
  }
  const pack = requireObject(rules.pack, 'rulepack source pack', ['id', 'version'])
  requireString(pack.id, 'rulepack source pack id', PACK_ID)
  requireString(pack.version, 'rulepack source pack version', PACK_VERSION)
  return rules
}

function validateHighRiskSource(highRisk) {
  if (!isPlainObject(highRisk)) throw new Error('high-risk source must be an object')
  if (highRisk.version !== 1) throw new Error('high-risk source version must be 1')
  requireString(highRisk.rule_version, 'high-risk source rule_version', HIGH_RISK_RULE_VERSION)
  requireString(highRisk.status, 'high-risk source status', 'approved')
  const approval = highRisk.approval
  if (!isPlainObject(approval)) throw new Error('high-risk source approval record is required')
  requireString(approval.state, 'high-risk approval state', 'approved')
  requireString(
    approval.origin,
    'high-risk approval origin',
    'developer_explicit_content_acceptance',
  )
  for (const field of ['approved_by', 'approved_at', 'decision_ref', 'decision_quote']) {
    requireString(approval[field], 'high-risk approval ' + field)
  }
  if (
    approval.includes_exemptions !== false ||
    approval.is_individual_waiver !== false ||
    approval.self_report_replaces_record !== false
  ) {
    throw new Error('high-risk approval cannot include exemptions or be self-reported')
  }
  if (sha256Json(highRisk) !== HIGH_RISK_DIGEST) {
    throw new Error('approved high-risk fixture digest mismatch')
  }
  if (!Array.isArray(highRisk.categories) || highRisk.categories.length === 0) {
    throw new Error('high-risk source categories must be a non-empty array')
  }
  if (sha256Json(highRisk.categories) !== CLASSIFICATION_DIGEST) {
    throw new Error('approved classification digest mismatch')
  }
  return highRisk.categories
}

function writePolicyAtomically(outputPath, text) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  const tempPath = outputPath + '.tmp-' + process.pid
  try {
    fs.writeFileSync(tempPath, text, 'utf8')
    fs.renameSync(tempPath, outputPath)
  } catch (error) {
    fs.rmSync(tempPath, { force: true })
    throw error
  }
}

export function renderModelingPolicy(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT)
  const config = validateApprovalConfig(
    readJson(path.join(root, ...CONFIG_RELATIVE_PATH.split('/')), 'approval config'),
  )
  const rules = validateRulepackSource(
    readJson(path.join(root, ...RULES_RELATIVE_PATH.split('/')), 'rulepack source'),
  )
  const categories = validateHighRiskSource(
    readJson(path.join(root, ...HIGH_RISK_RELATIVE_PATH.split('/')), 'high-risk source'),
  )
  const packaged = {
    version: 1,
    kind: POLICY_KIND,
    approval: config,
    rulepack: rules,
    high_risk_categories: categories,
  }
  const text = JSON.stringify(packaged, null, 2) + '\n'
  for (const marker of PRIVATE_MARKERS) {
    if (text.includes(marker)) throw new Error('packaged policy contains private marker: ' + marker)
  }
  return {
    root,
    text,
    result: {
      output: PACKAGED_POLICY_RELATIVE_PATH,
      rulepack: PACK_DIGEST,
      high_risk: HIGH_RISK_DIGEST,
      classification: CLASSIFICATION_DIGEST,
    },
  }
}

export function buildModelingPolicy(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT)
  const outputPath = path.join(root, ...PACKAGED_POLICY_RELATIVE_PATH.split('/'))
  fs.rmSync(outputPath, { force: true })
  const rendered = renderModelingPolicy({ root })
  writePolicyAtomically(outputPath, rendered.text)
  return rendered.result
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  try {
    const result = buildModelingPolicy()
    console.log('build-modeling-policy: wrote ' + result.output)
  } catch (error) {
    console.error(
      'build-modeling-policy: ' + (error && error.message ? error.message : String(error)),
    )
    process.exit(1)
  }
}
