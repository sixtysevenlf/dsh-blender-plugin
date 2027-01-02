#!/usr/bin/env node
/**
 * scripts/modeling-replay-summary.mjs — 9.3 真实回放聚合器（只读封存输入）。
 *
 * 本脚本只做四件事：
 *   1. 校验已批准、已冻结的决策门与任务集绑定，以及封存清单中的 SHA-256；
 *   2. 校验同任务同环境、跨端配对、缺失/中止的显式封存原因；
 *   3. 校验盲化人评的评者资格、独立性与去重，处理分歧裁决和覆盖率；
 *   4. 逐端输出 pass / fail / insufficient_evidence，保留全部负面行。
 *
 * 它不挑选样本、不改门、不写正式证据、不声明版本胜出，也不联网。
 * 合成测试数据必须显式传 --allow-synthetic / allowSynthetic: true，输出固定标记为非正式。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const SCRIPT_VERSION = '1.0.1'
export const ENDS = ['dsh-web', 'dsh-desktop']
export const CATEGORIES = ['hard_surface', 'soft_or_mixed', 'procedural']
const VERDICTS = ['pass', 'fail', 'insufficient_evidence']
const RUN_ARMS = ['baseline', 'candidate']
const RUN_STATUSES = ['completed', 'failed', 'aborted', 'missing']
const OBJECTIVE_VERDICTS = ['pass', 'fail', 'degraded', 'not_run']
const EPS = 1e-9

const USAGE =
  '用法: node scripts/modeling-replay-summary.mjs --gate <gate.json> --tasks <tasks.json> ' +
  '--manifest <manifest.json> [--allow-synthetic] [--out <summary.json>]'

export class ReplayInputError extends Error {
  constructor(code, message, details) {
    super(code + ': ' + message)
    this.name = 'ReplayInputError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

function fail(code, message, details) {
  throw new ReplayInputError(code, message, details)
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const isNonNegativeNumber = (value) => isFiniteNumber(value) && value >= 0
const isNonNegativeInt = (value) => Number.isInteger(value) && value >= 0
const isPositiveInt = (value) => Number.isInteger(value) && value > 0
const clone = (value) => JSON.parse(JSON.stringify(value))

/* ------------------------------------------------------------ hashing */

export function canonicalJson(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    return (
      '[' + value.map((item) => canonicalJson(item === undefined ? null : item)).join(',') + ']'
    )
  }
  if (isObject(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    return (
      '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
    )
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError('canonicalJson does not accept non-finite numbers')
  }
  return JSON.stringify(value)
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function gateContentHash(gate) {
  return sha256Hex(
    canonicalJson({
      schema_version: gate.schema_version,
      kind: gate.kind,
      gate_id: gate.gate_id,
      version: gate.version,
      synthetic: gate.synthetic,
      policy: gate.policy,
    }),
  )
}

export function taskSetContentHash(taskSet) {
  return sha256Hex(canonicalJson(taskSet))
}

/* ------------------------------------------------------- gate policy */

function validateGatePolicy(policy) {
  if (!isObject(policy)) fail('GATE_INVALID', 'policy must be an object')
  if (policy.protocol_version !== undefined && !isNonEmptyString(policy.protocol_version)) {
    fail('GATE_INVALID', 'policy.protocol_version must be a non-empty string')
  }
  if (
    !Array.isArray(policy.ends) ||
    policy.ends.length !== ENDS.length ||
    ENDS.some((end) => !policy.ends.includes(end))
  ) {
    fail('GATE_INVALID', 'policy.ends must contain dsh-web and dsh-desktop')
  }
  for (const key of ['baseline_definition', 'candidate_definition']) {
    const def = policy[key]
    if (!isObject(def) || !isNonEmptyString(def.id) || !isNonEmptyString(def.definition)) {
      fail('GATE_INVALID', 'policy.' + key + ' requires id and definition')
    }
  }

  if (!Array.isArray(policy.goals) || policy.goals.length !== 3) {
    fail('GATE_INVALID', 'policy.goals must declare exactly the three primary goals')
  }
  const goals = new Map()
  for (const goal of policy.goals) {
    if (!isObject(goal) || !isNonEmptyString(goal.id) || !isPositiveInt(goal.priority)) {
      fail('GATE_INVALID', 'each goal requires id and positive integer priority')
    }
    if (goals.has(goal.id)) fail('GATE_INVALID', 'duplicate goal: ' + goal.id)
    goals.set(goal.id, goal)
  }
  const requiredGoals = ['objective_delivery', 'blinded_visual_quality', 'efficiency']
  for (const id of requiredGoals) {
    if (!goals.has(id)) fail('GATE_INVALID', 'missing goal: ' + id)
  }
  const priorities = requiredGoals.map((id) => goals.get(id).priority)
  if (!(priorities[0] < priorities[1] && priorities[1] < priorities[2])) {
    fail('GATE_INVALID', 'goal priorities must follow quality-first order 1 < 2 < 3')
  }
  const objectiveThreshold = goals.get('objective_delivery').proposed_threshold
  if (
    !isObject(objectiveThreshold) ||
    !isNonNegativeNumber(objectiveThreshold.min_pp_delta) ||
    !isNonNegativeNumber(objectiveThreshold.saturated_floor) ||
    objectiveThreshold.saturated_floor > 1
  ) {
    fail(
      'GATE_INVALID',
      'objective_delivery threshold requires min_pp_delta and saturated_floor in [0,1]',
    )
  }
  const visualThreshold = goals.get('blinded_visual_quality').proposed_threshold
  if (
    !isObject(visualThreshold) ||
    !isNonNegativeNumber(visualThreshold.min_mean_delta) ||
    !isNonNegativeNumber(visualThreshold.saturated_floor)
  ) {
    fail(
      'GATE_INVALID',
      'blinded_visual_quality threshold requires min_mean_delta and saturated_floor',
    )
  }
  const efficiencyThreshold = goals.get('efficiency').proposed_threshold
  if (
    !isObject(efficiencyThreshold) ||
    !isNonNegativeNumber(efficiencyThreshold.min_relative_reduction) ||
    efficiencyThreshold.min_relative_reduction > 1
  ) {
    fail('GATE_INVALID', 'efficiency threshold requires min_relative_reduction in [0,1]')
  }

  const requiredGuards = [
    'no_new_objective_failure_on_paired_task',
    'no_objective_success_rate_regression',
    'no_visual_mean_regression',
    'no_median_rounds_increase',
    'no_median_wall_time_increase_pct',
    'no_median_token_increase_pct',
    'no_crash_or_abort_increase',
    'no_human_takeover_increase',
    'no_py_bypass_increase',
    'all_py_bypasses_have_reason',
    'sealed_environment_and_pairing_match',
  ]
  if (!Array.isArray(policy.guards)) fail('GATE_INVALID', 'policy.guards must be an array')
  const guards = new Map()
  for (const guard of policy.guards) {
    if (
      !isObject(guard) ||
      !isNonEmptyString(guard.id) ||
      !isNonNegativeNumber(guard.proposed_limit)
    ) {
      fail('GATE_INVALID', 'each guard requires id and non-negative proposed_limit')
    }
    if (guards.has(guard.id)) fail('GATE_INVALID', 'duplicate guard: ' + guard.id)
    guards.set(guard.id, guard)
  }
  for (const id of requiredGuards) {
    if (!guards.has(id)) fail('GATE_INVALID', 'missing guard: ' + id)
  }

  const sampling = policy.sampling
  if (
    !isObject(sampling) ||
    !isPositiveInt(sampling.min_paired_tasks_per_end) ||
    !isNonNegativeInt(sampling.max_missing_or_aborted_per_end) ||
    !isObject(sampling.category_minimums) ||
    CATEGORIES.some((category) => !isNonNegativeInt(sampling.category_minimums[category]))
  ) {
    fail('GATE_INVALID', 'sampling requires paired minimum, missing maximum and category minimums')
  }
  for (const key of ['missing_or_aborted_policy', 'pairing', 'representativeness', 'exclusions']) {
    if (!isNonEmptyString(sampling[key])) fail('GATE_INVALID', 'sampling.' + key + ' is required')
  }

  const reviewers = policy.reviewers
  if (
    !isObject(reviewers) ||
    !isPositiveInt(reviewers.min_reviewers_per_task_end) ||
    !isFiniteNumber(reviewers.min_review_coverage_ratio) ||
    reviewers.min_review_coverage_ratio <= 0 ||
    reviewers.min_review_coverage_ratio > 1 ||
    !Array.isArray(reviewers.qualification_ids) ||
    reviewers.qualification_ids.length === 0 ||
    reviewers.qualification_ids.some((item) => !isNonEmptyString(item)) ||
    new Set(reviewers.qualification_ids).size !== reviewers.qualification_ids.length ||
    !isNonNegativeNumber(reviewers.min_years_experience) ||
    reviewers.require_independent !== true ||
    reviewers.require_conflict_declaration !== true ||
    !Array.isArray(reviewers.excluded_roles) ||
    reviewers.excluded_roles.some((item) => !isNonEmptyString(item)) ||
    !isNonEmptyString(reviewers.identity_storage) ||
    !isNonEmptyString(reviewers.missing_policy)
  ) {
    fail('GATE_INVALID', 'reviewers policy is incomplete or invalid')
  }

  const blinding = policy.blinding
  const scale = blinding && blinding.score_scale
  const disagreement = blinding && blinding.disagreement
  if (
    !isObject(blinding) ||
    !isNonEmptyString(blinding.mode) ||
    blinding.require_randomized_order !== true ||
    blinding.require_opaque_labels !== true ||
    blinding.require_reviewer_unaware_of_arm !== true ||
    !isNonEmptyString(blinding.arm_key_custodian) ||
    !isObject(scale) ||
    !Number.isInteger(scale.min) ||
    !Number.isInteger(scale.max) ||
    scale.min >= scale.max ||
    scale.integer !== true ||
    !isNonEmptyString(scale.dimension) ||
    !isObject(disagreement) ||
    !isNonNegativeNumber(disagreement.trigger_range_gt) ||
    !isNonEmptyString(disagreement.adjudicator) ||
    !isNonEmptyString(disagreement.resolution) ||
    !isNonEmptyString(disagreement.missing_adjudication_policy)
  ) {
    fail('GATE_INVALID', 'blinding and disagreement policy are incomplete or invalid')
  }

  const verdicts = policy.verdicts
  if (
    !isObject(verdicts) ||
    !Array.isArray(verdicts.allowed) ||
    verdicts.allowed.length !== VERDICTS.length ||
    VERDICTS.some((verdict) => !verdicts.allowed.includes(verdict)) ||
    verdicts.per_end_only !== true ||
    !isNonEmptyString(verdicts.no_winner)
  ) {
    fail('GATE_INVALID', 'verdicts policy must allow only per-end pass/fail/insufficient_evidence')
  }

  return {
    objective: {
      minPpDelta: objectiveThreshold.min_pp_delta,
      saturatedFloor: objectiveThreshold.saturated_floor,
    },
    visual: {
      minMeanDelta: visualThreshold.min_mean_delta,
      saturatedFloor: visualThreshold.saturated_floor,
    },
    efficiency: { minRelativeReduction: efficiencyThreshold.min_relative_reduction },
    guardLimit: (id) => guards.get(id).proposed_limit,
    sampling: {
      minPairedTasksPerEnd: sampling.min_paired_tasks_per_end,
      maxMissingOrAborted: sampling.max_missing_or_aborted_per_end,
      categoryMinimums: { ...sampling.category_minimums },
    },
    reviewers: {
      minPerTaskEnd: reviewers.min_reviewers_per_task_end,
      minCoverageRatio: reviewers.min_review_coverage_ratio,
      qualificationIds: [...reviewers.qualification_ids],
      minYearsExperience: reviewers.min_years_experience,
      requireIndependent: reviewers.require_independent,
      requireConflictDeclaration: reviewers.require_conflict_declaration,
      excludedRoles: [...reviewers.excluded_roles],
    },
    blinding: {
      requireRandomizedOrder: blinding.require_randomized_order,
      requireOpaqueLabels: blinding.require_opaque_labels,
      requireReviewerUnaware: blinding.require_reviewer_unaware_of_arm,
      scoreScale: { min: scale.min, max: scale.max, dimension: scale.dimension },
      triggerRangeGt: disagreement.trigger_range_gt,
    },
  }
}

export function validateDecisionGate(gate, options = {}) {
  const allowSynthetic = options.allowSynthetic === true
  if (!isObject(gate)) fail('GATE_INVALID', 'gate must be an object')
  if (gate.schema_version !== 1 || gate.kind !== 'modeling-replay-decision-gate') {
    fail('GATE_INVALID', 'unsupported gate schema or kind')
  }
  if (!isNonEmptyString(gate.gate_id) || !isNonEmptyString(gate.version)) {
    fail('GATE_INVALID', 'gate requires gate_id and version')
  }
  if (typeof gate.synthetic !== 'boolean') fail('GATE_INVALID', 'gate.synthetic must be boolean')
  if (gate.status !== 'approved' || gate.frozen !== true) {
    fail('GATE_NOT_APPROVED', 'decision gate must be approved and frozen before aggregation')
  }
  if (!isObject(gate.approval) || gate.approval.status !== 'approved') {
    fail('GATE_NOT_APPROVED', 'decision gate requires an approved approval record')
  }
  if (gate.synthetic && !allowSynthetic) {
    fail('SYNTHETIC_EVIDENCE_REJECTED', 'synthetic gate requires explicit allowSynthetic test mode')
  }
  const config = validateGatePolicy(gate.policy)
  const expected = gateContentHash(gate)
  if (
    !isObject(gate.integrity) ||
    gate.integrity.canonicalization !== 'sorted-keys-json-utf8' ||
    gate.integrity.content_sha256 !== expected
  ) {
    fail('GATE_HASH_MISMATCH', 'gate policy content no longer matches its frozen content hash')
  }
  const approval = gate.approval
  const approverOk =
    isObject(approval.approver) &&
    isNonEmptyString(approval.approver.id) &&
    ['user', 'authorized_product_owner'].includes(approval.approver.role)
  if (
    !approverOk ||
    !isNonEmptyString(approval.approved_at) ||
    !isNonEmptyString(approval.approval_ref) ||
    !isNonEmptyString(approval.statement)
  ) {
    fail(
      'GATE_NOT_APPROVED',
      'approval record needs a real approver role, reference, time and statement',
    )
  }
  if (approval.gate_content_sha256 !== expected) {
    fail('APPROVAL_BINDING_MISMATCH', 'approval does not bind the frozen gate content hash')
  }
  return { config, contentHash: expected }
}

/* ------------------------------------------------------ task set */

const ORIGINAL_SET_HASH = 'eee1cf7288bac38091f5785c72e0321d484b0b77bb2f211273ae5343934a31e7'
const MINIMAX_SET_HASH = '59d314c907285a30f48401f553237faf944f44304e1176a4e0c00c1f5f17f20e'
const MINIMAX_MODEL = 'minimax/DeepSeek-Flash'
const MINIMAX_APPROVAL = 'ask_89798b9a11c3fdeb8bf47842'

/** Derive the two-arm registration before the first formal run. The source stays immutable. */
export function miniMaxReplayTaskSet(frozenV101) {
  if (taskSetContentHash(frozenV101) !== ORIGINAL_SET_HASH) {
    fail('TASK_SET_BINDING_MISMATCH', 'expected the approved 1.0.1 source')
  }
  const plan = clone(frozenV101)
  plan.version = '1.0.2'
  Object.assign(plan.execution_authorization, {
    provider_change_at: '2026-12-30T14:57:52.391Z',
    provider_approval_ref: MINIMAX_APPROVAL,
    previous_task_set_sha256: ORIGINAL_SET_HASH,
  })
  plan.authorization.scope =
    '仅向 MiniMax DeepSeek-Flash 提供六项脱敏文字及必要运行反馈。仅用已有额度，不得新增收费。原始对话、场景、照片和第三方贴图不得外发。'
  plan.environment_contract.model = MINIMAX_MODEL
  plan.environment_contract.provider_policy = {
    routes: [MINIMAX_MODEL],
    approval_ref: MINIMAX_APPROVAL,
    fallback: 'none',
  }
  if (taskSetContentHash(plan) !== MINIMAX_SET_HASH) {
    fail('TASK_SET_BINDING_MISMATCH', 'registration differs from the approved MiniMax plan')
  }
  return plan
}

function verifyMiniMaxRegistration(taskSet, gate) {
  const env = taskSet.environment_contract
  const current =
    taskSet.version === '1.0.2' ||
    env?.model === MINIMAX_MODEL ||
    env?.provider_policy?.approval_ref === MINIMAX_APPROVAL ||
    taskSet.execution_authorization?.provider_approval_ref === MINIMAX_APPROVAL
  if (!current) return false
  if (
    taskSetContentHash(taskSet) !== MINIMAX_SET_HASH ||
    taskSet.gate_content_sha256 !== gateContentHash(gate)
  ) {
    fail('TASK_SET_BINDING_MISMATCH', 'MiniMax registration or decision gate drifted')
  }
  validateDecisionGate(gate)
  return true
}

function validateEnvironmentContract(contract, miniMax) {
  if (
    !isObject(contract) ||
    !isNonEmptyString(contract.blender_version) ||
    !isObject(contract.host_versions) ||
    ENDS.some((end) => !isNonEmptyString(contract.host_versions[end])) ||
    !isNonEmptyString(contract.model) ||
    !Array.isArray(contract.tool_names) ||
    contract.tool_names.length === 0 ||
    contract.tool_names.some((tool) => !isNonEmptyString(tool)) ||
    new Set(contract.tool_names).size !== contract.tool_names.length ||
    !isObject(contract.budget) ||
    Object.keys(contract.budget).length === 0 ||
    !isPositiveInt(contract.max_rounds)
  ) {
    fail('ENVIRONMENT_CONTRACT_INVALID', 'task set environment_contract is incomplete')
  }
  // The exact, hash-bound 1.0.2 plan has one route. Keep historical two-route reports readable.
  if (!miniMax && Object.hasOwn(contract, 'provider_policy')) {
    const policy = contract.provider_policy
    const routes = ['fireworks-nexus/deepseek-v4p1-flash-1214-ultrafast', 'qoder/dfmodel']
    if (
      !isObject(policy) ||
      policy.approval_ref !== 'ask_40655b7a5a081964cce0fd85' ||
      policy.fallback !== 'quota_only' ||
      contract.model !== routes[0] ||
      contract.effort !== 'max' ||
      !Array.isArray(policy.routes) ||
      canonicalJson(policy.routes) !== canonicalJson(routes)
    ) {
      fail('ENVIRONMENT_CONTRACT_INVALID', 'provider policy does not match the approved routes')
    }
  }
}

function validateTaskDefinition(task, taskSetSynthetic) {
  if (!isObject(task)) fail('TASK_FIELD_MISSING', 'task must be an object')
  for (const field of ['id', 'title', 'difficulty', 'purpose', 'prompt_ref']) {
    if (!isNonEmptyString(task[field])) {
      fail('TASK_FIELD_MISSING', 'task is missing required field: ' + field)
    }
  }
  if (!CATEGORIES.includes(task.category)) {
    fail('TASK_INVALID', 'task ' + task.id + ' has invalid category')
  }
  if (
    !Array.isArray(task.target_hosts) ||
    task.target_hosts.length === 0 ||
    new Set(task.target_hosts).size !== task.target_hosts.length ||
    task.target_hosts.some((end) => !ENDS.includes(end))
  ) {
    fail('TASK_INVALID', 'task ' + task.id + ' has invalid target_hosts')
  }
  if (task.exclusions !== undefined && !isObject(task.exclusions)) {
    fail('TASK_INVALID', 'task ' + task.id + ' exclusions must be an object')
  }
  const exclusions = task.exclusions ?? {}
  for (const end of ENDS) {
    if (task.target_hosts.includes(end)) {
      if (exclusions[end] !== undefined) {
        fail('TASK_INVALID', 'task ' + task.id + ' excludes a targeted end: ' + end)
      }
    } else if (!isNonEmptyString(exclusions[end])) {
      fail(
        'EXCLUSION_REASON_REQUIRED',
        'task ' + task.id + ' excludes ' + end + ' without a reason',
      )
    }
  }
  if (!isObject(task.source)) fail('TASK_FIELD_MISSING', 'task ' + task.id + ' is missing source')
  if (
    !isNonEmptyString(task.source.provenance) ||
    !isNonEmptyString(task.source.authorization_ref)
  ) {
    fail(
      'TASK_FIELD_MISSING',
      'task ' + task.id + ' source requires provenance and authorization_ref',
    )
  }
  const expectedKind = taskSetSynthetic ? 'synthetic-isolated-test' : 'historical-real-task'
  if (task.source.kind !== expectedKind) {
    fail('TASK_SOURCE_KIND_INVALID', 'task ' + task.id + ' source kind must be ' + expectedKind)
  }
  if (!isObject(task.authorization)) {
    fail('TASK_FIELD_MISSING', 'task ' + task.id + ' is missing authorization')
  }
  if (task.authorization.status !== 'authorized' || !isNonEmptyString(task.authorization.ref)) {
    fail('TASK_NOT_AUTHORIZED', 'task ' + task.id + ' is not authorized')
  }
  if (!isObject(task.redaction)) {
    fail('TASK_FIELD_MISSING', 'task ' + task.id + ' is missing redaction')
  }
  if (task.redaction.status !== 'redacted' || !isNonEmptyString(task.redaction.method)) {
    fail('TASK_FIELD_MISSING', 'task ' + task.id + ' requires completed redaction method')
  }
  if (!Array.isArray(task.dependent_assets)) {
    fail('TASK_FIELD_MISSING', 'task ' + task.id + ' is missing dependent_assets array')
  }
  for (const asset of task.dependent_assets) {
    if (!isObject(asset) || !isNonEmptyString(asset.description)) {
      fail(
        'TASK_FIELD_MISSING',
        'task ' + task.id + ' dependent_assets entries require description',
      )
    }
  }
  if (
    !isObject(task.old_baseline_answer) ||
    !isNonEmptyString(task.old_baseline_answer.summary) ||
    !isNonEmptyString(task.old_baseline_answer.artifact_ref)
  ) {
    fail(
      'TASK_FIELD_MISSING',
      'task ' + task.id + ' requires old_baseline_answer summary and artifact_ref',
    )
  }
}

export function validateCandidateIntake(taskSet) {
  if (!isObject(taskSet)) fail('TASK_SET_INVALID', 'task set must be an object')
  const intake = taskSet.candidate_intake
  if (intake === undefined) return null
  if (!isObject(intake)) fail('CANDIDATE_INTAKE_INVALID', 'candidate_intake must be an object')
  if (intake.status !== 'pending_candidate_review') {
    fail('CANDIDATE_INTAKE_NOT_PENDING', 'candidate intake must remain pending_candidate_review')
  }
  if (intake.frozen !== false) {
    fail('CANDIDATE_INTAKE_NOT_PENDING', 'pending candidate intake must not be frozen')
  }
  if (intake.runnable !== false) {
    fail('CANDIDATE_INTAKE_RUNNABLE_FORBIDDEN', 'pending candidate intake must not be runnable')
  }
  if (intake.formal_replay_authorized !== false) {
    fail(
      'CANDIDATE_INTAKE_RUNNABLE_FORBIDDEN',
      'local candidate organization must not authorize formal replay',
    )
  }
  if (
    intake.authorized_scope !== 'local_candidate_organization_only' ||
    !isNonEmptyString(intake.authorization_ref) ||
    !isNonEmptyString(intake.local_source_index)
  ) {
    fail(
      'CANDIDATE_INTAKE_INVALID',
      'candidate intake requires local authorization reference and source index',
    )
  }
  if (!Array.isArray(taskSet.candidates) || taskSet.candidates.length === 0) {
    fail('CANDIDATE_INTAKE_EMPTY', 'pending candidate intake has no redacted candidates')
  }
  const taskIds = new Set()
  if (Array.isArray(taskSet.tasks)) {
    for (const task of taskSet.tasks) {
      if (isObject(task)) {
        if (isNonEmptyString(task.id)) taskIds.add(task.id)
        if (isNonEmptyString(task.candidate_id)) taskIds.add(task.candidate_id)
      }
    }
  }
  const ids = new Set()
  const categoryCounts = Object.fromEntries(CATEGORIES.map((category) => [category, 0]))
  for (const candidate of taskSet.candidates) {
    if (!isObject(candidate)) fail('CANDIDATE_INVALID', 'candidate must be an object')
    if (
      !isNonEmptyString(candidate.candidate_id) ||
      !/^cand-(hs|sm|pr)-[0-9]{2}$/.test(candidate.candidate_id)
    ) {
      fail('CANDIDATE_INVALID', 'candidate_id must be an opaque cand-hs/sm/pr code')
    }
    const id = candidate.candidate_id
    if (ids.has(id)) fail('DUPLICATE_CANDIDATE_ID', 'duplicate candidate id: ' + id)
    ids.add(id)
    if (!CATEGORIES.includes(candidate.category)) {
      fail('CANDIDATE_INVALID', 'candidate ' + id + ' has invalid category')
    }
    if (candidate.status !== 'pending_candidate_review') {
      fail('CANDIDATE_NOT_PENDING', 'candidate ' + id + ' must remain pending_candidate_review')
    }
    if (candidate.frozen !== false) {
      fail('CANDIDATE_NOT_PENDING', 'candidate ' + id + ' must not be frozen')
    }
    if (candidate.runnable !== false) {
      fail('CANDIDATE_RUNNABLE_FORBIDDEN', 'candidate ' + id + ' must not be runnable')
    }
    if (taskIds.has(id)) {
      fail(
        'CANDIDATE_PROMOTED_WITHOUT_REVIEW',
        'candidate ' + id + ' cannot be promoted into tasks while pending',
      )
    }
    if (!isNonEmptyString(candidate.difficulty) || !isNonEmptyString(candidate.purpose)) {
      fail('CANDIDATE_INVALID', 'candidate ' + id + ' requires difficulty and purpose')
    }
    for (const field of [
      'acceptance_requirements',
      'target_hosts',
      'reference_asset_types',
      'missing_reference_items',
      'missing_items',
    ]) {
      if (
        !Array.isArray(candidate[field]) ||
        candidate[field].length === 0 ||
        candidate[field].some((item) => !isNonEmptyString(item))
      ) {
        fail(
          'CANDIDATE_INVALID',
          'candidate ' + id + ' field ' + field + ' must be non-empty strings',
        )
      }
    }
    if (
      new Set(candidate.target_hosts).size !== candidate.target_hosts.length ||
      candidate.target_hosts.some((end) => !ENDS.includes(end))
    ) {
      fail('CANDIDATE_INVALID', 'candidate ' + id + ' target_hosts is invalid')
    }
    if (
      !isObject(candidate.host_applicability) ||
      ENDS.some((end) => !isNonEmptyString(candidate.host_applicability[end]))
    ) {
      fail('CANDIDATE_INVALID', 'candidate ' + id + ' host_applicability must list both ends')
    }
    const evidence = candidate.old_delivery_evidence
    if (
      !isObject(evidence) ||
      !isNonEmptyString(evidence.status) ||
      !isNonEmptyString(evidence.summary) ||
      !Array.isArray(evidence.shortcomings) ||
      evidence.shortcomings.length === 0 ||
      evidence.shortcomings.some((item) => !isNonEmptyString(item)) ||
      !isNonEmptyString(evidence.raw_original_answer)
    ) {
      fail('CANDIDATE_INVALID', 'candidate ' + id + ' old_delivery_evidence is incomplete')
    }
    const privacy = candidate.privacy
    if (
      !isObject(privacy) ||
      privacy.source_index_ref !== 'local-index:' + id ||
      !isNonEmptyString(privacy.redaction) ||
      privacy.authorization_scope !== 'local_candidate_organization_only'
    ) {
      fail('CANDIDATE_INVALID', 'candidate ' + id + ' privacy metadata is incomplete')
    }
    categoryCounts[candidate.category] += 1
  }
  for (const category of CATEGORIES) {
    if (categoryCounts[category] < 2) {
      fail(
        'CANDIDATE_CATEGORY_MINIMUM',
        'candidate intake needs at least two candidates for ' + category,
        {
          category,
          actual: categoryCounts[category],
          required: 2,
        },
      )
    }
  }
  if (
    intake.candidate_count !== undefined &&
    intake.candidate_count !== taskSet.candidates.length
  ) {
    fail('CANDIDATE_INTAKE_INVALID', 'candidate_count does not match candidates array')
  }
  if (isObject(intake.category_counts)) {
    for (const category of CATEGORIES) {
      if (intake.category_counts[category] !== categoryCounts[category]) {
        fail('CANDIDATE_INTAKE_INVALID', 'category_counts mismatch for ' + category)
      }
    }
  }
  return {
    status: intake.status,
    frozen: intake.frozen,
    runnable: intake.runnable,
    formal_replay_authorized: intake.formal_replay_authorized,
    candidateCount: taskSet.candidates.length,
    categoryCounts,
  }
}

export function validateTaskSet(taskSet, gate) {
  if (!isObject(taskSet)) fail('TASK_SET_INVALID', 'task set must be an object')
  if (taskSet.schema_version !== 1 || taskSet.kind !== 'modeling-replay-task-set') {
    fail('TASK_SET_INVALID', 'unsupported task set schema or kind')
  }
  if (!isNonEmptyString(taskSet.set_id) || !isNonEmptyString(taskSet.version)) {
    fail('TASK_SET_INVALID', 'task set requires set_id and version')
  }
  if (typeof taskSet.synthetic !== 'boolean' || typeof gate?.synthetic !== 'boolean') {
    fail('TASK_SET_INVALID', 'task set and gate require boolean synthetic markers')
  }
  if (taskSet.synthetic !== gate.synthetic) {
    fail('SYNTHETIC_PROVENANCE_MISMATCH', 'task set and gate synthetic provenance differ')
  }
  validateCandidateIntake(taskSet)
  const authorization = taskSet.authorization
  if (!isObject(authorization) || authorization.status !== 'authorized') {
    if (isObject(authorization) && authorization.status === 'pending_privacy_authorization') {
      fail(
        'TASK_SET_PENDING_PRIVACY_AUTHORIZATION',
        'task set is pending privacy authorization and must stay empty',
      )
    }
    fail('TASK_SET_NOT_AUTHORIZED', 'task set has no authorization')
  }
  if (taskSet.status !== 'frozen' || taskSet.frozen !== true) {
    fail('TASK_SET_NOT_FROZEN', 'task set must be frozen before aggregation')
  }
  if (!Array.isArray(taskSet.tasks) || taskSet.tasks.length === 0) {
    fail('TASK_SET_EMPTY', 'task set has no authorized real samples')
  }
  if (!isObject(gate.policy)) fail('GATE_INVALID', 'gate policy is required')
  if (
    !isObject(taskSet.baseline) ||
    taskSet.baseline.id !== gate.policy.baseline_definition?.id ||
    !isObject(taskSet.candidate) ||
    taskSet.candidate.id !== gate.policy.candidate_definition?.id
  ) {
    fail('TASK_SET_ARM_MISMATCH', 'task set arm definitions must match the gate definitions')
  }
  const miniMax = verifyMiniMaxRegistration(taskSet, gate)
  validateEnvironmentContract(taskSet.environment_contract, miniMax)
  const seen = new Set()
  for (const task of taskSet.tasks) {
    validateTaskDefinition(task, taskSet.synthetic)
    if (seen.has(task.id)) fail('DUPLICATE_TASK_ID', 'duplicate task id: ' + task.id)
    seen.add(task.id)
  }
  for (const end of ENDS) {
    if (!taskSet.tasks.some((task) => task.target_hosts.includes(end))) {
      fail('END_UNREPRESENTED', 'target end has no paired task or written exclusion reason: ' + end)
    }
  }
  return taskSet
}

/* --------------------------------------------------- record validation */

function environmentMismatch(environment, contract, end) {
  if (!isObject(environment)) return 'environment'
  if (environment.blender_version !== contract.blender_version) return 'blender_version'
  if (environment.host_version !== contract.host_versions[end]) return 'host_version'
  const policy = contract.provider_policy
  if (policy) {
    if (!policy.routes.includes(environment.model)) return 'model'
    if (environment.effort !== contract.effort) return 'effort'
  } else if (environment.model !== contract.model) return 'model'
  if (
    !Array.isArray(environment.tool_names) ||
    environment.tool_names.length !== contract.tool_names.length ||
    [...environment.tool_names].sort().join('|') !== [...contract.tool_names].sort().join('|')
  ) {
    return 'tool_names'
  }
  if (canonicalJson(environment.budget) !== canonicalJson(contract.budget)) return 'budget'
  if (environment.max_rounds !== contract.max_rounds) return 'max_rounds'
  return null
}

function validateMetrics(metrics, recordId) {
  if (!isObject(metrics)) fail('METRICS_INVALID', 'run ' + recordId + ' metrics missing')
  for (const field of [
    'rounds',
    'input_tokens',
    'output_tokens',
    'ops_calls',
    'py_calls',
    'rework_cycles',
    'human_takeovers',
    'crashes',
  ]) {
    if (!isNonNegativeInt(metrics[field])) {
      fail(
        'METRICS_INVALID',
        'run ' + recordId + ' metric ' + field + ' must be a non-negative integer',
      )
    }
  }
  if (!isNonNegativeNumber(metrics.wall_time_ms)) {
    fail('METRICS_INVALID', 'run ' + recordId + ' metric wall_time_ms must be non-negative')
  }
  if (!Array.isArray(metrics.py_bypasses)) {
    fail('METRICS_INVALID', 'run ' + recordId + ' py_bypasses must be an array')
  }
  for (const [index, bypass] of metrics.py_bypasses.entries()) {
    if (!isObject(bypass) || !isNonEmptyString(bypass.reason)) {
      fail(
        'PY_BYPASS_REASON_MISSING',
        'run ' + recordId + ' py_bypasses[' + index + '] must record a reason',
      )
    }
  }
}

function validateRunRecord(record, taskSet, gate) {
  if (!isObject(record)) fail('RUN_INVALID', 'run record must be an object')
  if (!isNonEmptyString(record.record_id)) fail('RUN_INVALID', 'run record requires record_id')
  if (!isNonEmptyString(record.sealed_at)) fail('RUN_INVALID', 'run record requires sealed_at')
  if (
    !isNonEmptyString(record.task_id) ||
    !ENDS.includes(record.end) ||
    !RUN_ARMS.includes(record.arm)
  ) {
    fail('RUN_INVALID', 'run record has invalid task, end or arm')
  }
  const task = taskSet.tasks.find((item) => item.id === record.task_id)
  if (!task) fail('TASK_NOT_IN_SET', 'run references task outside the frozen task set')
  if (!task.target_hosts.includes(record.end)) {
    fail('RUN_TASK_END_NOT_APPLICABLE', 'run uses an end excluded for its task')
  }
  const definition =
    record.arm === 'baseline' ? gate.policy.baseline_definition : gate.policy.candidate_definition
  if (record.arm_definition_id !== definition.id) {
    fail(
      'ARM_DEFINITION_MISMATCH',
      'run ' + record.record_id + ' arm definition does not match the gate',
    )
  }
  const mismatch = environmentMismatch(record.environment, taskSet.environment_contract, record.end)
  if (mismatch) {
    fail('ENVIRONMENT_DRIFT', 'run ' + record.record_id + ' drifted field: ' + mismatch, {
      record_id: record.record_id,
      field: mismatch,
    })
  }
  if (record.model !== record.environment.model) {
    fail('ENVIRONMENT_DRIFT', 'run ' + record.record_id + ' model differs from environment')
  }
  if (!RUN_STATUSES.includes(record.status)) {
    fail('RUN_INVALID', 'run ' + record.record_id + ' has invalid status')
  }
  if (
    !isObject(record.objective) ||
    !OBJECTIVE_VERDICTS.includes(record.objective.verdict) ||
    (record.objective.critical_failures !== undefined &&
      !Array.isArray(record.objective.critical_failures))
  ) {
    fail('RUN_INVALID', 'run ' + record.record_id + ' objective is invalid')
  }
  if (record.status === 'missing' || record.status === 'aborted') {
    if (!isNonEmptyString(record.status_reason)) {
      fail('STATUS_REASON_MISSING', 'run ' + record.record_id + ' needs an explicit status reason')
    }
    if (record.objective.verdict !== 'not_run') {
      fail(
        'OBJECTIVE_STATUS_MISMATCH',
        'run ' + record.record_id + ' missing/aborted objective must be not_run',
      )
    }
  } else {
    if (record.objective.verdict === 'not_run') {
      fail(
        'OBJECTIVE_STATUS_MISMATCH',
        'run ' + record.record_id + ' completed/failed objective cannot be not_run',
      )
    }
    if (record.status === 'failed' && record.objective.verdict === 'pass') {
      fail('OBJECTIVE_STATUS_MISMATCH', 'failed run cannot have a passing objective verdict')
    }
  }
  validateMetrics(record.metrics, record.record_id)
}

function validateReviewer(reviewer, config, label) {
  if (!isObject(reviewer) || !isNonEmptyString(reviewer.id)) {
    fail('REVIEWER_NOT_QUALIFIED', label + ' requires a reviewer id')
  }
  if (reviewer.kind !== 'human') {
    fail(
      'HUMAN_REVIEW_REQUIRED',
      label + ' must be a real human, not an objective or agent substitute',
    )
  }
  if (!config.reviewers.qualificationIds.includes(reviewer.qualification_id)) {
    fail('REVIEWER_NOT_QUALIFIED', label + ' qualification is not accepted by the gate')
  }
  if (
    !isFiniteNumber(reviewer.years_experience) ||
    reviewer.years_experience < config.reviewers.minYearsExperience
  ) {
    fail('REVIEWER_NOT_QUALIFIED', label + ' does not meet the minimum experience')
  }
  if (config.reviewers.requireIndependent && reviewer.independent !== true) {
    fail('REVIEWER_NOT_INDEPENDENT', label + ' must be independent')
  }
  if (config.reviewers.requireConflictDeclaration && reviewer.conflict_of_interest !== 'none') {
    fail('REVIEWER_CONFLICT', label + ' did not declare no conflict of interest')
  }
  if (
    !Array.isArray(reviewer.roles) ||
    reviewer.roles.some((role) => config.reviewers.excludedRoles.includes(role))
  ) {
    fail('REVIEWER_NOT_INDEPENDENT', label + ' has an excluded implementation or authoring role')
  }
}

function validateBlinding(blinding, config, label, taskSet) {
  if (!isObject(blinding)) fail('REVIEW_NOT_BLINDED', label + ' is missing blinding metadata')
  if (blinding.blinded !== true || blinding.reviewer_saw_arm_identity !== false) {
    fail('REVIEW_NOT_BLINDED', label + ' must be blinded and hide arm identity')
  }
  if (config.blinding.requireRandomizedOrder && blinding.randomized_order !== true) {
    fail('REVIEW_NOT_BLINDED', label + ' requires randomized presentation order')
  }
  if (config.blinding.requireOpaqueLabels) {
    const labels = blinding.opaque_labels
    if (
      !isObject(labels) ||
      !isNonEmptyString(labels.baseline) ||
      !isNonEmptyString(labels.candidate) ||
      labels.baseline === labels.candidate
    ) {
      fail('REVIEW_NOT_BLINDED', label + ' requires distinct opaque labels for both arms')
    }
    const identities = RUN_ARMS.flatMap((arm) => [arm, taskSet[arm].id.toLowerCase()])
    if (RUN_ARMS.some((arm) => identities.includes(labels[arm].trim().toLowerCase()))) {
      fail('REVIEW_NOT_BLINDED', label + ' labels must not identify either arm')
    }
  }
  const order = blinding.arm_order
  if (
    !Array.isArray(order) ||
    order.length !== 2 ||
    order[0] === order[1] ||
    RUN_ARMS.some((arm) => !order.includes(arm))
  ) {
    fail('REVIEW_NOT_BLINDED', label + ' requires a randomized two-arm presentation order')
  }
}

function validateScore(score, config, label, requiredCode) {
  if (score === undefined || score === null) {
    fail(requiredCode, label + ' requires a human visual score; objective scores cannot substitute')
  }
  const { min, max } = config.blinding.scoreScale
  if (!Number.isInteger(score) || score < min || score > max) {
    fail(
      'REVIEW_SCORE_INVALID',
      label + ' score must be an integer within [' + min + ',' + max + ']',
    )
  }
}

function rejectReviewSubstitution(record) {
  if (
    record.review_kind === 'objective_proxy' ||
    record.substituted_by !== undefined ||
    record.objective_substitute !== undefined
  ) {
    fail('HUMAN_REVIEW_REQUIRED', 'objective or agent scores cannot substitute for human review')
  }
}

function validateReviewRecord(record, taskSet, config) {
  if (!isObject(record)) fail('REVIEW_INVALID', 'human review record must be an object')
  if (!isNonEmptyString(record.review_id)) fail('REVIEW_INVALID', 'review requires review_id')
  if (!isNonEmptyString(record.sealed_at)) fail('REVIEW_INVALID', 'review requires sealed_at')
  if (record.review_kind !== 'human_blinded_visual') {
    fail('HUMAN_REVIEW_REQUIRED', 'review must be a human blinded visual review')
  }
  rejectReviewSubstitution(record)
  if (!isNonEmptyString(record.task_id) || !ENDS.includes(record.end)) {
    fail('REVIEW_INVALID', 'review has invalid task or end')
  }
  const task = taskSet.tasks.find((item) => item.id === record.task_id)
  if (!task) fail('TASK_NOT_IN_SET', 'review references task outside the frozen task set')
  if (!task.target_hosts.includes(record.end)) {
    fail('REVIEW_TASK_END_NOT_APPLICABLE', 'review uses an end excluded for its task')
  }
  if (record.pair_id !== record.end + ':' + record.task_id) {
    fail('PAIRING_MISMATCH', 'review pair_id must match its end and task')
  }
  validateReviewer(record.reviewer, config, 'review ' + record.review_id)
  validateBlinding(record.blinding, config, 'review ' + record.review_id, taskSet)
  if (
    !isObject(record.scores) ||
    !isObject(record.scores.baseline) ||
    !isObject(record.scores.candidate)
  ) {
    fail('HUMAN_REVIEW_REQUIRED', 'review requires scores for both baseline and candidate arms')
  }
  for (const arm of RUN_ARMS) {
    validateScore(
      record.scores[arm].visual_quality,
      config,
      'review ' + record.review_id + ' ' + arm,
      'HUMAN_REVIEW_REQUIRED',
    )
  }
}

function validateAdjudicationRecord(record, taskSet, config) {
  if (!isObject(record)) fail('ADJUDICATION_INVALID', 'adjudication record must be an object')
  if (!isNonEmptyString(record.adjudication_id)) {
    fail('ADJUDICATION_INVALID', 'adjudication requires adjudication_id')
  }
  if (!isNonEmptyString(record.sealed_at))
    fail('ADJUDICATION_INVALID', 'adjudication requires sealed_at')
  if (
    !isNonEmptyString(record.task_id) ||
    !ENDS.includes(record.end) ||
    !RUN_ARMS.includes(record.arm)
  ) {
    fail('ADJUDICATION_INVALID', 'adjudication has invalid task, end or arm')
  }
  const task = taskSet.tasks.find((item) => item.id === record.task_id)
  if (!task) fail('TASK_NOT_IN_SET', 'adjudication references task outside the frozen task set')
  if (!task.target_hosts.includes(record.end)) {
    fail('REVIEW_TASK_END_NOT_APPLICABLE', 'adjudication uses an end excluded for its task')
  }
  if (record.pair_id !== record.end + ':' + record.task_id) {
    fail('PAIRING_MISMATCH', 'adjudication pair_id must match its end and task')
  }
  rejectReviewSubstitution(record)
  validateReviewer(record.adjudicator, config, 'adjudication ' + record.adjudication_id)
  if (record.blinded !== true) {
    fail('REVIEW_NOT_BLINDED', 'adjudication must remain blinded')
  }
  validateScore(
    record.score,
    config,
    'adjudication ' + record.adjudication_id,
    'REVIEW_SCORE_INVALID',
  )
  if (!isNonEmptyString(record.reason)) {
    fail('ADJUDICATION_INVALID', 'adjudication requires a reason')
  }
}

/* ------------------------------------------------------ sealed loading */

function parseJsonBytes(bytes, label, code) {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    fail(
      code,
      label + ' is not valid JSON: ' + (error instanceof Error ? error.message : String(error)),
    )
  }
}

function readSealedFile(filePath, expectedSha256, label) {
  let bytes
  try {
    bytes = fs.readFileSync(filePath)
  } catch (error) {
    if (error && error.code === 'ENOENT') fail('SEALED_FILE_MISSING', label + ' is missing')
    fail('SEALED_FILE_UNREADABLE', label + ' cannot be read')
  }
  const actual = sha256Hex(bytes)
  if (expectedSha256 !== undefined && actual !== expectedSha256) {
    fail('SEALED_HASH_DRIFT', label + ' content hash differs from the sealed manifest', {
      expected: expectedSha256,
      actual,
    })
  }
  return { bytes, sha256: actual }
}

function sameResolvedPath(left, right) {
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function resolveInside(baseDir, relativePath, label) {
  if (!isNonEmptyString(relativePath) || path.isAbsolute(relativePath)) {
    fail('MANIFEST_INVALID', label + ' must be a relative path')
  }
  const resolved = path.resolve(baseDir, relativePath)
  const relative = path.relative(baseDir, resolved)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    fail('MANIFEST_INVALID', label + ' escapes the sealed bundle directory')
  }
  return resolved
}

function validateManifestShape(manifest) {
  if (!isObject(manifest)) fail('MANIFEST_INVALID', 'manifest must be an object')
  if (manifest.schema_version !== 1 || manifest.kind !== 'modeling-replay-sealed-manifest') {
    fail('MANIFEST_INVALID', 'unsupported manifest schema or kind')
  }
  if (!isNonEmptyString(manifest.manifest_id))
    fail('MANIFEST_INVALID', 'manifest requires manifest_id')
  if (typeof manifest.synthetic !== 'boolean') {
    fail('MANIFEST_INVALID', 'manifest.synthetic must be boolean')
  }
  for (const key of ['gate', 'task_set']) {
    const entry = manifest[key]
    if (!isObject(entry) || !isNonEmptyString(entry.path) || !isNonEmptyString(entry.sha256)) {
      fail('MANIFEST_INVALID', 'manifest.' + key + ' requires relative path and sha256')
    }
  }
  if (!isNonEmptyString(manifest.gate_content_sha256)) {
    fail('MANIFEST_INVALID', 'manifest requires gate_content_sha256')
  }
  if (!isNonEmptyString(manifest.task_set_content_sha256)) {
    fail('MANIFEST_INVALID', 'manifest requires task_set_content_sha256')
  }
  if (
    !Array.isArray(manifest.records) ||
    manifest.records.some(
      (entry) =>
        !isObject(entry) || !isNonEmptyString(entry.path) || !isNonEmptyString(entry.sha256),
    )
  ) {
    fail('MANIFEST_INVALID', 'manifest.records must list sealed relative paths and sha256 values')
  }
}

function loadSealedBundle(options) {
  const allowSynthetic = options.allowSynthetic === true
  if (!isNonEmptyString(options.manifestPath)) {
    fail('MANIFEST_INVALID', 'manifestPath is required')
  }
  const manifestPath = path.resolve(options.manifestPath)
  const manifestDir = path.dirname(manifestPath)
  const manifestBytes = readSealedFile(manifestPath, undefined, 'manifest').bytes
  const manifestSha256 = sha256Hex(manifestBytes)
  const manifest = parseJsonBytes(manifestBytes, 'manifest', 'MANIFEST_INVALID')
  validateManifestShape(manifest)
  if (allowSynthetic && !manifest.synthetic) {
    fail('SYNTHETIC_PROVENANCE_MISMATCH', 'formal evidence cannot use synthetic test mode')
  }

  const declaredGatePath = resolveInside(manifestDir, manifest.gate.path, 'manifest.gate.path')
  const declaredTaskSetPath = resolveInside(
    manifestDir,
    manifest.task_set.path,
    'manifest.task_set.path',
  )
  const gatePath = options.gatePath ? path.resolve(options.gatePath) : declaredGatePath
  const taskSetPath = options.taskSetPath ? path.resolve(options.taskSetPath) : declaredTaskSetPath
  if (!sameResolvedPath(gatePath, declaredGatePath)) {
    fail('MANIFEST_PATH_MISMATCH', '--gate path differs from the sealed manifest binding')
  }
  if (!sameResolvedPath(taskSetPath, declaredTaskSetPath)) {
    fail('MANIFEST_PATH_MISMATCH', '--tasks path differs from the sealed manifest binding')
  }

  const gateFile = readSealedFile(gatePath, manifest.gate.sha256, 'gate')
  const gate = parseJsonBytes(gateFile.bytes, 'gate', 'GATE_INVALID')
  if (manifest.synthetic !== gate.synthetic) {
    fail('SYNTHETIC_PROVENANCE_MISMATCH', 'manifest and gate synthetic markers differ')
  }
  const { config, contentHash } = validateDecisionGate(gate, { allowSynthetic })
  if (manifest.gate_content_sha256 !== contentHash) {
    fail('SEALED_BINDING_MISMATCH', 'manifest gate_content_sha256 differs from the frozen gate')
  }

  const taskSetFile = readSealedFile(taskSetPath, manifest.task_set.sha256, 'task_set')
  const taskSet = parseJsonBytes(taskSetFile.bytes, 'task_set', 'TASK_SET_INVALID')
  if (manifest.synthetic !== taskSet.synthetic) {
    fail('SYNTHETIC_PROVENANCE_MISMATCH', 'manifest and task set synthetic markers differ')
  }
  validateTaskSet(taskSet, gate)
  const taskSetContent = taskSetContentHash(taskSet)
  if (manifest.task_set_content_sha256 !== taskSetContent) {
    fail(
      'SEALED_BINDING_MISMATCH',
      'manifest task_set_content_sha256 differs from the frozen task set',
    )
  }

  const seenPaths = new Set()
  const records = []
  for (const [index, entry] of manifest.records.entries()) {
    const recordPath = resolveInside(
      manifestDir,
      entry.path,
      'manifest.records[' + index + '].path',
    )
    if (seenPaths.has(recordPath)) fail('MANIFEST_INVALID', 'duplicate sealed record path')
    seenPaths.add(recordPath)
    const file = readSealedFile(recordPath, entry.sha256, 'sealed record ' + index)
    const record = parseJsonBytes(file.bytes, 'sealed record ' + index, 'SEALED_RECORD_INVALID')
    if (!isObject(record) || typeof record.synthetic !== 'boolean') {
      fail('SEALED_RECORD_INVALID', 'sealed record ' + index + ' lacks boolean synthetic marker')
    }
    if (record.synthetic !== manifest.synthetic) {
      fail('SYNTHETIC_PROVENANCE_MISMATCH', 'sealed record synthetic marker differs from manifest')
    }
    records.push(record)
  }

  return {
    gate,
    taskSet,
    config,
    manifest,
    records,
    hashes: {
      manifest_sha256: manifestSha256,
      gate_file_sha256: gateFile.sha256,
      gate_content_sha256: contentHash,
      task_set_file_sha256: taskSetFile.sha256,
      task_set_content_sha256: taskSetContent,
    },
  }
}

/* ---------------------------------------------------- record indexing */

function buildIndex(bundle) {
  const { gate, taskSet, config, records } = bundle
  const runs = new Map()
  const reviews = new Map()
  const adjudications = new Map()
  const seenIds = new Set()

  for (const record of records) {
    if (!isObject(record) || !isNonEmptyString(record.kind)) {
      fail('SEALED_RECORD_KIND_INVALID', 'sealed record has no kind')
    }
    if (record.kind === 'modeling-replay-run') {
      validateRunRecord(record, taskSet, gate)
      if (seenIds.has(record.record_id)) {
        fail('DUPLICATE_RECORD_ID', 'duplicate sealed record id: ' + record.record_id)
      }
      seenIds.add(record.record_id)
      const key = record.task_id + '|' + record.end + '|' + record.arm
      if (runs.has(key)) {
        fail('DUPLICATE_RUN_RECORD', 'duplicate sealed run for ' + key)
      }
      runs.set(key, record)
    } else if (record.kind === 'modeling-replay-human-review') {
      validateReviewRecord(record, taskSet, config)
      if (seenIds.has(record.review_id)) {
        fail('DUPLICATE_REVIEW', 'duplicate review id: ' + record.review_id)
      }
      seenIds.add(record.review_id)
      const pairKey = record.task_id + '|' + record.end
      const list = reviews.get(pairKey) ?? []
      if (list.some((item) => item.reviewer.id === record.reviewer.id)) {
        fail('DUPLICATE_REVIEWER', 'reviewer counted twice for ' + pairKey)
      }
      list.push(record)
      reviews.set(pairKey, list)
    } else if (record.kind === 'modeling-replay-adjudication') {
      validateAdjudicationRecord(record, taskSet, config)
      if (seenIds.has(record.adjudication_id)) {
        fail('DUPLICATE_ADJUDICATION', 'duplicate adjudication id: ' + record.adjudication_id)
      }
      seenIds.add(record.adjudication_id)
      const key = record.task_id + '|' + record.end + '|' + record.arm
      if (adjudications.has(key)) {
        fail('DUPLICATE_ADJUDICATION', 'duplicate adjudication for ' + key)
      }
      adjudications.set(key, record)
    } else {
      fail('SEALED_RECORD_KIND_INVALID', 'unsupported sealed record kind: ' + record.kind)
    }
  }

  for (const task of taskSet.tasks) {
    for (const end of task.target_hosts) {
      const pairKey = task.id + '|' + end
      const baseline = runs.get(pairKey + '|baseline')
      const candidate = runs.get(pairKey + '|candidate')
      if (!baseline || !candidate) {
        fail('MISSING_SEALED_RECORD', 'planned task-end pair lacks baseline or candidate record', {
          task_id: task.id,
          end,
          missing: [!baseline ? 'baseline' : null, !candidate ? 'candidate' : null].filter(Boolean),
        })
      }
      const pairInvalid = isMissingOrAborted(baseline) || isMissingOrAborted(candidate)
      const pairReviews = reviews.get(pairKey) ?? []
      if (pairInvalid && pairReviews.length > 0) {
        fail(
          'REVIEW_PAIR_NOT_SCORABLE',
          'missing/aborted run pair cannot carry human visual reviews',
        )
      }
      for (const arm of RUN_ARMS) {
        const adjudication = adjudications.get(pairKey + '|' + arm)
        if (!adjudication) continue
        if (pairInvalid) {
          fail(
            'ADJUDICATION_PAIR_NOT_SCORABLE',
            'missing/aborted run pair cannot carry adjudication',
          )
        }
        if (pairReviews.some((review) => review.reviewer.id === adjudication.adjudicator.id)) {
          fail('ADJUDICATOR_NOT_INDEPENDENT', 'adjudicator must differ from all original reviewers')
        }
      }
    }
  }

  return { runs, reviews, adjudications }
}

/* ------------------------------------------------------- aggregation */

const isMissingOrAborted = (run) => run.status === 'missing' || run.status === 'aborted'
const isRunSuccess = (run) => run.status === 'completed' && run.objective.verdict === 'pass'

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function sumBy(runs, getter) {
  return runs.reduce((sum, run) => sum + getter(run), 0)
}

function positivePerPairIncrease(baselineRuns, candidateRuns, getter) {
  let increase = 0
  for (let index = 0; index < baselineRuns.length; index += 1) {
    increase += Math.max(0, getter(candidateRuns[index]) - getter(baselineRuns[index]))
  }
  return increase
}

function summarizeMetrics(run) {
  const metrics = run.metrics
  return {
    rounds: metrics.rounds,
    wall_time_ms: metrics.wall_time_ms,
    input_tokens: metrics.input_tokens,
    output_tokens: metrics.output_tokens,
    total_tokens: metrics.input_tokens + metrics.output_tokens,
    ops_calls: metrics.ops_calls,
    py_calls: metrics.py_calls,
    py_bypasses: clone(metrics.py_bypasses),
    rework_cycles: metrics.rework_cycles,
    human_takeovers: metrics.human_takeovers,
    crashes: metrics.crashes,
  }
}

function relativeIncreasePct(baseline, candidate) {
  if (baseline === null || candidate === null) return null
  if (baseline === 0) return candidate > 0 ? 100 : 0
  return ((candidate - baseline) / baseline) * 100
}

function relativeReduction(baseline, candidate) {
  if (baseline === null || candidate === null) return null
  if (baseline === 0) return candidate === 0 ? 0 : -1
  return (baseline - candidate) / baseline
}

function aggregateEnd(end, bundle, index) {
  const { taskSet, config } = bundle
  const tasks = taskSet.tasks.filter((task) => task.target_hosts.includes(end))
  const rows = []
  const missingOrAborted = []
  const objectiveRegressions = []
  const unresolvedDisagreements = []
  const validPairsByCategory = Object.fromEntries(CATEGORIES.map((category) => [category, 0]))
  const allBaseline = []
  const allCandidate = []
  const validBaseline = []
  const validCandidate = []
  let validPairCount = 0
  let baselineSuccessCount = 0
  let candidateSuccessCount = 0
  let coveredSlots = 0
  let scorablePairs = 0
  let visualBaselineSum = 0
  let visualCandidateSum = 0

  for (const task of tasks) {
    const pairKey = task.id + '|' + end
    const baseline = index.runs.get(pairKey + '|baseline')
    const candidate = index.runs.get(pairKey + '|candidate')
    allBaseline.push(baseline)
    allCandidate.push(candidate)

    const pairMissing = []
    if (isMissingOrAborted(baseline)) {
      pairMissing.push({
        task_id: task.id,
        arm: 'baseline',
        status: baseline.status,
        reason: baseline.status_reason,
      })
    }
    if (isMissingOrAborted(candidate)) {
      pairMissing.push({
        task_id: task.id,
        arm: 'candidate',
        status: candidate.status,
        reason: candidate.status_reason,
      })
    }
    const pairValid = pairMissing.length === 0
    if (pairValid) {
      validPairCount += 1
      validPairsByCategory[task.category] += 1
      validBaseline.push(baseline)
      validCandidate.push(candidate)
    } else {
      missingOrAborted.push(...pairMissing)
    }

    const baselineSuccess = isRunSuccess(baseline)
    const candidateSuccess = isRunSuccess(candidate)
    if (baselineSuccess) baselineSuccessCount += 1
    if (candidateSuccess) candidateSuccessCount += 1
    if (baselineSuccess && !candidateSuccess) {
      objectiveRegressions.push({
        task_id: task.id,
        baseline: baseline.objective.verdict,
        candidate: candidate.objective.verdict,
        candidate_status: candidate.status,
      })
    }

    let visual = {
      reviewers: 0,
      baseline: null,
      candidate: null,
      adjudicated: { baseline: false, candidate: false },
      rawScores: { baseline: [], candidate: [] },
    }
    if (pairValid) {
      const pairReviews = index.reviews.get(pairKey) ?? []
      coveredSlots += Math.min(pairReviews.length, config.reviewers.minPerTaskEnd)
      const rawScores = {
        baseline: pairReviews.map((review) => review.scores.baseline.visual_quality),
        candidate: pairReviews.map((review) => review.scores.candidate.visual_quality),
      }
      const finals = { baseline: null, candidate: null }
      const adjudicated = { baseline: false, candidate: false }
      if (pairReviews.length >= config.reviewers.minPerTaskEnd) {
        for (const arm of RUN_ARMS) {
          const scores = rawScores[arm]
          const range = Math.max(...scores) - Math.min(...scores)
          if (range > config.blinding.triggerRangeGt + EPS) {
            const adjudication = index.adjudications.get(pairKey + '|' + arm)
            if (adjudication) {
              finals[arm] = adjudication.score
              adjudicated[arm] = true
            } else {
              unresolvedDisagreements.push({
                task_id: task.id,
                end,
                arm,
                scores: [...scores],
                range,
              })
            }
          } else {
            finals[arm] = mean(scores)
          }
        }
      }
      visual = {
        reviewers: pairReviews.length,
        baseline: finals.baseline,
        candidate: finals.candidate,
        adjudicated,
        rawScores,
      }
      if (finals.baseline !== null && finals.candidate !== null) {
        scorablePairs += 1
        visualBaselineSum += finals.baseline
        visualCandidateSum += finals.candidate
      }
    }

    rows.push({
      task_id: task.id,
      category: task.category,
      objective: {
        baseline: baseline.objective.verdict,
        candidate: candidate.objective.verdict,
        baseline_status: baseline.status,
        candidate_status: candidate.status,
        baseline_success: baselineSuccess,
        candidate_success: candidateSuccess,
      },
      metrics: { baseline: summarizeMetrics(baseline), candidate: summarizeMetrics(candidate) },
      visual,
    })
  }

  const baselineRate = baselineSuccessCount / tasks.length
  const candidateRate = candidateSuccessCount / tasks.length
  const medianOf = (runs, getter) => median(runs.map(getter))
  const baselineMedianRounds = medianOf(validBaseline, (run) => run.metrics.rounds)
  const candidateMedianRounds = medianOf(validCandidate, (run) => run.metrics.rounds)
  const baselineMedianWall = medianOf(validBaseline, (run) => run.metrics.wall_time_ms)
  const candidateMedianWall = medianOf(validCandidate, (run) => run.metrics.wall_time_ms)
  const baselineMedianTokens = medianOf(
    validBaseline,
    (run) => run.metrics.input_tokens + run.metrics.output_tokens,
  )
  const candidateMedianTokens = medianOf(
    validCandidate,
    (run) => run.metrics.input_tokens + run.metrics.output_tokens,
  )

  const crashesAndAborts = (run) => run.metrics.crashes + (run.status === 'aborted' ? 1 : 0)
  const baselineCrashes = sumBy(allBaseline, crashesAndAborts)
  const candidateCrashes = sumBy(allCandidate, crashesAndAborts)
  const baselineTakeovers = sumBy(allBaseline, (run) => run.metrics.human_takeovers)
  const candidateTakeovers = sumBy(allCandidate, (run) => run.metrics.human_takeovers)
  const baselinePyBypasses = sumBy(allBaseline, (run) => run.metrics.py_bypasses.length)
  const candidatePyBypasses = sumBy(allCandidate, (run) => run.metrics.py_bypasses.length)
  const baselineOps = sumBy(allBaseline, (run) => run.metrics.ops_calls)
  const candidateOps = sumBy(allCandidate, (run) => run.metrics.ops_calls)
  const baselinePy = sumBy(allBaseline, (run) => run.metrics.py_calls)
  const candidatePy = sumBy(allCandidate, (run) => run.metrics.py_calls)
  const baselineRework = sumBy(allBaseline, (run) => run.metrics.rework_cycles)
  const candidateRework = sumBy(allCandidate, (run) => run.metrics.rework_cycles)

  const visualBaselineMean = scorablePairs > 0 ? visualBaselineSum / scorablePairs : null
  const visualCandidateMean = scorablePairs > 0 ? visualCandidateSum / scorablePairs : null
  const guardLimit = config.guardLimit
  const guardViolations = []

  const objectiveRegressionLimit = guardLimit('no_new_objective_failure_on_paired_task')
  if (objectiveRegressions.length > objectiveRegressionLimit + EPS) {
    guardViolations.push({
      id: 'no_new_objective_failure_on_paired_task',
      actual: objectiveRegressions.length,
      limit: objectiveRegressionLimit,
      tasks: objectiveRegressions.map((item) => item.task_id),
    })
  }
  const rateDeclinePp = (baselineRate - candidateRate) * 100
  if (rateDeclinePp > guardLimit('no_objective_success_rate_regression') + EPS) {
    guardViolations.push({
      id: 'no_objective_success_rate_regression',
      actual: rateDeclinePp,
      limit: guardLimit('no_objective_success_rate_regression'),
    })
  }
  if (visualBaselineMean !== null && visualCandidateMean !== null) {
    const visualDecline = visualBaselineMean - visualCandidateMean
    if (visualDecline > guardLimit('no_visual_mean_regression') + EPS) {
      guardViolations.push({
        id: 'no_visual_mean_regression',
        actual: visualDecline,
        limit: guardLimit('no_visual_mean_regression'),
      })
    }
  }
  const roundsDelta =
    baselineMedianRounds === null || candidateMedianRounds === null
      ? null
      : candidateMedianRounds - baselineMedianRounds
  if (roundsDelta !== null && roundsDelta > guardLimit('no_median_rounds_increase') + EPS) {
    guardViolations.push({
      id: 'no_median_rounds_increase',
      actual: roundsDelta,
      limit: guardLimit('no_median_rounds_increase'),
    })
  }
  const wallIncrease = relativeIncreasePct(baselineMedianWall, candidateMedianWall)
  if (
    wallIncrease !== null &&
    wallIncrease > guardLimit('no_median_wall_time_increase_pct') + EPS
  ) {
    guardViolations.push({
      id: 'no_median_wall_time_increase_pct',
      actual: wallIncrease,
      limit: guardLimit('no_median_wall_time_increase_pct'),
    })
  }
  const tokenIncrease = relativeIncreasePct(baselineMedianTokens, candidateMedianTokens)
  if (tokenIncrease !== null && tokenIncrease > guardLimit('no_median_token_increase_pct') + EPS) {
    guardViolations.push({
      id: 'no_median_token_increase_pct',
      actual: tokenIncrease,
      limit: guardLimit('no_median_token_increase_pct'),
    })
  }
  const validCrashesAndAborts = (run) => run.metrics.crashes
  const crashIncrease = positivePerPairIncrease(
    validBaseline,
    validCandidate,
    validCrashesAndAborts,
  )
  if (crashIncrease > guardLimit('no_crash_or_abort_increase') + EPS) {
    guardViolations.push({
      id: 'no_crash_or_abort_increase',
      actual: crashIncrease,
      limit: guardLimit('no_crash_or_abort_increase'),
    })
  }
  const takeoverIncrease = positivePerPairIncrease(
    validBaseline,
    validCandidate,
    (run) => run.metrics.human_takeovers,
  )
  if (takeoverIncrease > guardLimit('no_human_takeover_increase') + EPS) {
    guardViolations.push({
      id: 'no_human_takeover_increase',
      actual: takeoverIncrease,
      limit: guardLimit('no_human_takeover_increase'),
    })
  }
  const pyBypassIncrease = positivePerPairIncrease(
    validBaseline,
    validCandidate,
    (run) => run.metrics.py_bypasses.length,
  )
  if (pyBypassIncrease > guardLimit('no_py_bypass_increase') + EPS) {
    guardViolations.push({
      id: 'no_py_bypass_increase',
      actual: pyBypassIncrease,
      limit: guardLimit('no_py_bypass_increase'),
    })
  }
  const unexplainedBypasses = sumBy(
    allCandidate,
    (run) => run.metrics.py_bypasses.filter((bypass) => !isNonEmptyString(bypass.reason)).length,
  )
  if (unexplainedBypasses > guardLimit('all_py_bypasses_have_reason') + EPS) {
    guardViolations.push({
      id: 'all_py_bypasses_have_reason',
      actual: unexplainedBypasses,
      limit: guardLimit('all_py_bypasses_have_reason'),
    })
  }

  const evidenceIssues = []
  if (validPairCount < config.sampling.minPairedTasksPerEnd) {
    evidenceIssues.push({
      id: 'paired_tasks_below_minimum',
      actual: validPairCount,
      required: config.sampling.minPairedTasksPerEnd,
    })
  }
  // 每端每题对应一个配对，missingOrAborted 则保留各臂的独立原因。
  const missingOrAbortedPairCount = tasks.length - validPairCount
  if (missingOrAbortedPairCount > config.sampling.maxMissingOrAborted) {
    evidenceIssues.push({
      id: 'missing_or_aborted_above_maximum',
      actual: missingOrAbortedPairCount,
      required: config.sampling.maxMissingOrAborted,
    })
  }
  const baselineMissing = missingOrAborted.filter((item) => item.arm === 'baseline')
  if (baselineMissing.length > 0) {
    evidenceIssues.push({
      id: 'baseline_missing_or_aborted',
      count: baselineMissing.length,
      items: baselineMissing,
    })
  }
  for (const category of CATEGORIES) {
    const required = config.sampling.categoryMinimums[category]
    const actual = validPairsByCategory[category]
    if (actual < required) {
      evidenceIssues.push({
        id: 'category_minimum_not_met',
        category,
        actual,
        required,
      })
    }
  }
  const requiredSlots = validPairCount * config.reviewers.minPerTaskEnd
  const coverageRatio = requiredSlots > 0 ? coveredSlots / requiredSlots : 0
  if (coverageRatio + EPS < config.reviewers.minCoverageRatio) {
    evidenceIssues.push({
      id: 'review_coverage_below_minimum',
      actual: coverageRatio,
      required: config.reviewers.minCoverageRatio,
      coveredSlots,
      requiredSlots,
    })
  }
  if (unresolvedDisagreements.length > 0) {
    evidenceIssues.push({
      id: 'unresolved_disagreement',
      count: unresolvedDisagreements.length,
      items: unresolvedDisagreements,
    })
  }
  if (scorablePairs === 0) {
    evidenceIssues.push({ id: 'visual_scores_unavailable', actual: scorablePairs, required: 1 })
  }

  const objectiveGoalMet =
    candidateRate - baselineRate >= config.objective.minPpDelta / 100 - EPS ||
    (baselineRate >= config.objective.saturatedFloor - EPS && candidateRate >= baselineRate - EPS)
  const visualGoalMet =
    visualBaselineMean !== null &&
    visualCandidateMean !== null &&
    (visualCandidateMean - visualBaselineMean >= config.visual.minMeanDelta - EPS ||
      (visualBaselineMean >= config.visual.saturatedFloor - EPS &&
        visualCandidateMean >= visualBaselineMean - EPS))
  const reductions = {
    rounds: relativeReduction(baselineMedianRounds, candidateMedianRounds),
    wall_time_ms: relativeReduction(baselineMedianWall, candidateMedianWall),
    total_tokens: relativeReduction(baselineMedianTokens, candidateMedianTokens),
  }
  const efficiencyReductions = Object.values(reductions)
  const efficiencyGoalMet =
    efficiencyReductions.every((value) => value !== null && value >= 0) &&
    efficiencyReductions.some((value) => value >= config.efficiency.minRelativeReduction - EPS)
  const goalResults = {
    objective_delivery: {
      met: objectiveGoalMet,
      baseline: baselineRate,
      candidate: candidateRate,
      min_pp_delta: config.objective.minPpDelta,
      saturated_floor: config.objective.saturatedFloor,
    },
    blinded_visual_quality: {
      met: visualGoalMet,
      baseline: visualBaselineMean,
      candidate: visualCandidateMean,
      min_mean_delta: config.visual.minMeanDelta,
      saturated_floor: config.visual.saturatedFloor,
    },
    efficiency: {
      met: efficiencyGoalMet,
      reductions,
      min_relative_reduction: config.efficiency.minRelativeReduction,
    },
  }
  const goalFailures = Object.entries(goalResults)
    .filter(([, goal]) => !goal.met)
    .map(([id, goal]) => ({ id, detail: goal }))

  let verdict = 'pass'
  if (guardViolations.length > 0) verdict = 'fail'
  else if (evidenceIssues.length > 0) verdict = 'insufficient_evidence'
  else if (goalFailures.length > 0) verdict = 'fail'

  return {
    verdict,
    plannedTaskCount: tasks.length,
    providerPairs: tasks.map((task, i) => ({
      task_id: task.id,
      baseline: allBaseline[i].model,
      candidate: allCandidate[i].model,
      mixed: allBaseline[i].model !== allCandidate[i].model,
    })),
    validPairCount,
    missingOrAborted,
    categoryCounts: validPairsByCategory,
    objective: {
      baselineSuccessCount,
      candidateSuccessCount,
      baselineSuccessRate: baselineRate,
      candidateSuccessRate: candidateRate,
      regressions: objectiveRegressions,
    },
    efficiency: {
      baselineMedianRounds,
      candidateMedianRounds,
      baselineMedianWallTimeMs: baselineMedianWall,
      candidateMedianWallTimeMs: candidateMedianWall,
      baselineMedianTotalTokens: baselineMedianTokens,
      candidateMedianTotalTokens: candidateMedianTokens,
      opsCalls: { baseline: baselineOps, candidate: candidateOps },
      pyCalls: { baseline: baselinePy, candidate: candidatePy },
      pyBypasses: { baseline: baselinePyBypasses, candidate: candidatePyBypasses },
      reworkCycles: { baseline: baselineRework, candidate: candidateRework },
      humanTakeovers: { baseline: baselineTakeovers, candidate: candidateTakeovers },
      crashesAndAborts: { baseline: baselineCrashes, candidate: candidateCrashes },
    },
    visual: {
      coverageRatio,
      requiredReviewersPerPair: config.reviewers.minPerTaskEnd,
      coveredSlots,
      requiredSlots,
      scorablePairs,
      baselineMean: visualBaselineMean,
      candidateMean: visualCandidateMean,
      unresolvedDisagreements,
    },
    guardViolations,
    evidenceIssues,
    goals: goalResults,
    goalFailures,
    rows,
  }
}

export function aggregateReplay(options = {}) {
  const bundle = loadSealedBundle(options)
  const index = buildIndex(bundle)
  const ends = {}
  for (const end of ENDS) {
    ends[end] = aggregateEnd(end, bundle, index)
  }
  const synthetic = bundle.gate.synthetic === true
  return {
    schema_version: 1,
    kind: 'modeling-replay-summary',
    script_version: SCRIPT_VERSION,
    evidence_class: synthetic ? 'synthetic-test' : 'formal',
    formal_evidence: !synthetic,
    gate: {
      gate_id: bundle.gate.gate_id,
      version: bundle.gate.version,
      status: bundle.gate.status,
      approval_ref: bundle.gate.approval.approval_ref,
      content_sha256: bundle.hashes.gate_content_sha256,
      file_sha256: bundle.hashes.gate_file_sha256,
    },
    task_set: {
      set_id: bundle.taskSet.set_id,
      version: bundle.taskSet.version,
      status: bundle.taskSet.status,
      file_sha256: bundle.hashes.task_set_file_sha256,
      content_sha256: bundle.hashes.task_set_content_sha256,
    },
    manifest: {
      manifest_id: bundle.manifest.manifest_id,
      file_sha256: bundle.hashes.manifest_sha256,
    },
    ends,
    notes: [
      '本工具只聚合已封存输入，不挑选样本、不改门、不声明版本胜出，也不切换正式推荐。',
      ...(synthetic ? ['synthetic-test 输出仅用于隔离单测，不是正式回放证据。'] : []),
    ],
  }
}

/* --------------------------------------------------------------- CLI */

export function parseCliArgs(argv) {
  const args = {
    gatePath: null,
    taskSetPath: null,
    manifestPath: null,
    outPath: null,
    allowSynthetic: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      args.help = true
    } else if (arg === '--allow-synthetic') {
      args.allowSynthetic = true
    } else if (arg === '--gate' || arg === '--tasks' || arg === '--manifest' || arg === '--out') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) fail('CLI_USAGE', arg + ' requires a value')
      index += 1
      if (arg === '--gate') args.gatePath = value
      if (arg === '--tasks') args.taskSetPath = value
      if (arg === '--manifest') args.manifestPath = value
      if (arg === '--out') args.outPath = value
    } else {
      fail('CLI_USAGE', 'unknown argument: ' + arg)
    }
  }
  if (!args.help && (!args.gatePath || !args.taskSetPath || !args.manifestPath)) {
    fail('CLI_USAGE', '--gate, --tasks and --manifest are required')
  }
  return args
}

export function main(argv = process.argv.slice(2)) {
  try {
    const args = parseCliArgs(argv)
    if (args.help) {
      process.stdout.write(USAGE + '\n')
      return 0
    }
    const result = aggregateReplay({
      gatePath: args.gatePath,
      taskSetPath: args.taskSetPath,
      manifestPath: args.manifestPath,
      allowSynthetic: args.allowSynthetic,
    })
    const text = JSON.stringify(result, null, 2) + '\n'
    if (args.outPath) {
      const target = path.resolve(args.outPath)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, text, 'utf8')
    } else {
      process.stdout.write(text)
    }
    return 0
  } catch (error) {
    const payload =
      error instanceof ReplayInputError
        ? {
            error: {
              code: error.code,
              message: error.message,
              ...(error.details !== undefined ? { details: error.details } : {}),
            },
          }
        : {
            error: {
              code: 'UNEXPECTED_ERROR',
              message: error instanceof Error ? error.message : String(error),
            },
          }
    process.stderr.write(JSON.stringify(payload) + '\n')
    return error instanceof ReplayInputError && error.code === 'CLI_USAGE' ? 2 : 1
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) process.exitCode = main()
