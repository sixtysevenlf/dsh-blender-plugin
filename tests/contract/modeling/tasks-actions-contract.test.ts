import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { failureCodeSpec } from '../../../shared/protocol/failure-codes.generated.js'
import { MODELING_OP_POLICY } from '../../../shared/protocol/op-policy.generated.js'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
  MODELING_ERROR_CATALOG,
} from '../../../shared/protocol/tool-surface.generated.js'
import { registerTaskActions } from '../../../src/modeling/operators/descriptors.js'
import { createOperatorRegistry } from '../../../src/modeling/operators/registry.js'
import { operatorSelectors } from '../../../src/modeling/rollout.js'
import type { WithTaskSession } from '../../../src/modeling/tasks/actions.js'
import { TOOL_ACTION_SETS, TOOL_NAMES } from '../../../src/tools/action-sets.js'
import { PKG_ROOT } from '../../helpers/pkg.js'

interface PublicContract {
  tools: number
  toolNames: string[]
  toolActions: Record<string, string[]>
}

interface GenerationFixture {
  source: {
    counts: {
      total: number
      hostLocal: number
      blenderSession: number
    }
  }
}

interface ErrorDomainEntry {
  owner: string
  retryable: boolean
  description: string
}

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(path.join(PKG_ROOT, relativePath), 'utf8')) as T
}

const publicContract = readJson<PublicContract>('tests/fixtures/public-contract.json')
const generation = readJson<GenerationFixture>(
  'tests/fixtures/modeling/contract-generation.json',
)
const ALPHA2 = '0.4.0-alpha.2'
const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const TASK_ENABLE = ['4.1', '4.2', '3.6']
const EXPECTED_HOST_OPS = [
  'modeling_task_read',
  'modeling_task_create',
  'modeling_task_assign',
  'modeling_task_progress',
  'modeling_task_evidence',
  'modeling_task_complete',
  'modeling_task_reopen',
  'modeling_task_revise',
]
const hostDescriptors = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) => entry.owner === 'H' && entry.tier === 'host-local',
)
const sessionDescriptors = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) => entry.owner === 'P' && entry.tier === 'blender-session',
)
const forbiddenBind: WithTaskSession = () => {
  throw new Error('task action registration must not bind a session')
}

function envFor(
  profile: 'web' | 'desktop',
  enable: string[],
  version = ALPHA2,
): NodeJS.ProcessEnv {
  return { [KEY]: JSON.stringify({ [profile]: { version, enable } }) }
}

function registryFor(profile: 'web' | 'desktop', env: NodeJS.ProcessEnv) {
  const registry = createOperatorRegistry()
  registerTaskActions(registry, operatorSelectors(profile, env), forbiddenBind)
  return registry
}

describe('任务账本控制动作契约', () => {
  it('保持六工具与冻结声明计数，并逐项注册已实现的八个 H host-local 动作', () => {
    expect([...TOOL_NAMES].sort()).toEqual([...publicContract.toolNames].sort())
    expect(TOOL_NAMES).toHaveLength(publicContract.tools)
    expect(TOOL_ACTION_SETS.blender_op).toEqual(publicContract.toolActions.blender_op)
    expect(MODELING_ACTION_ENUM).toHaveLength(generation.source.counts.total)
    expect(hostDescriptors).toHaveLength(generation.source.counts.hostLocal)
    expect(sessionDescriptors).toHaveLength(generation.source.counts.blenderSession)
    expect(hostDescriptors.map((entry) => entry.op)).toEqual(EXPECTED_HOST_OPS)

    const registry = registryFor('web', envFor('web', TASK_ENABLE))
    expect(registry.discover().map((entry) => entry.op)).toEqual(EXPECTED_HOST_OPS)
    expect(registry.discover({ owner: 'H', tier: 'host-local' })).toHaveLength(
      generation.source.counts.hostLocal,
    )
    expect(registry.discover({ owner: 'P' })).toEqual([])
    expect(registry.discover({ tier: 'blender-session' })).toEqual([])
    expect(registry.discover({ effect: 'read' }).map((entry) => entry.op)).toEqual([
      'modeling_task_read',
    ])
    expect(registry.discover({ family: 'task' }).map((entry) => entry.op)).toEqual(
      EXPECTED_HOST_OPS,
    )
    expect(registry.discover({ tag: 'missing' })).toEqual([])
    for (const descriptor of sessionDescriptors) {
      expect(registry.describe(descriptor.op), descriptor.op).toBeUndefined()
    }
  })

  it('注册描述与生成 schema、校验、策略和错误目录逐项一致', () => {
    const registry = registryFor('web', envFor('web', TASK_ENABLE))
    const domainCatalog = MODELING_ERROR_CATALOG.domain as Record<string, ErrorDomainEntry>
    const existing = new Set<string>(MODELING_ERROR_CATALOG.existing as readonly string[])
    const policies = MODELING_OP_POLICY as unknown as Record<string, Record<string, unknown>>
    const schemas = MODELING_ACTION_SCHEMAS as unknown as Record<string, Record<string, unknown>>
    const validations = MODELING_ACTION_VALIDATION as unknown as Record<
      string,
      Record<string, unknown>
    >
    for (const descriptor of hostDescriptors) {
      const description = registry.describe(descriptor.op)
      expect(description, descriptor.op).toBeDefined()
      if (!description) continue
      expect(description.op).toBe(descriptor.op)
      expect(description.summary).toBe(descriptor.summary)
      expect(description.owner).toBe('H')
      expect(description.tier).toBe('host-local')
      expect(description.effect).toBe(descriptor.effect)
      expect(description.roles).toEqual([...descriptor.roles])
      expect(description.family).toBe('task')
      expect(description.tags).toEqual([])
      expect(description.policy).toEqual(policies[descriptor.op])
      expect(description.input.sdk).toEqual(schemas[descriptor.op])
      expect(description.input.validation).toEqual(validations[descriptor.op])
      expect(description.persistence).toEqual([])
      expect(description.errors.map((entry) => entry.code)).toEqual([...descriptor.errors])
      for (const code of descriptor.errors) {
        const described = description.errors.find((entry) => entry.code === code)
        expect(described, descriptor.op + ':' + code).toBeDefined()
        const domain = domainCatalog[code]
        if (domain) {
          expect(described).toEqual({
            code,
            source: 'domain',
            owner: domain.owner,
            retryable: domain.retryable,
            description: domain.description,
          })
          expect(domain.owner).toBe('H')
        } else {
          expect(existing.has(code), descriptor.op + ':' + code).toBe(true)
          const shared = failureCodeSpec(code)
          expect(shared, descriptor.op + ':' + code).not.toBeNull()
          expect(described?.source).toBe('shared')
          expect(described?.retryable).toBe(shared?.retryable)
          expect(described?.description).toBe(shared?.fix)
        }
      }
    }
  })

  it('仅在目标端完整启用 4.1、4.2 与 3.6 时注册，两端独立且错误版本关闭', () => {
    const offEnvs: NodeJS.ProcessEnv[] = [
      {},
      envFor('web', ['4.1', '4.2']),
      envFor('web', ['4.1', '3.6']),
      envFor('web', ['4.2', '3.6']),
      envFor('web', ['3.6']),
      envFor('web', TASK_ENABLE, '0.4.0-alpha.20'),
      envFor('web', TASK_ENABLE, 'next'),
      { [KEY]: JSON.stringify({ web: { version: ALPHA2, enable: TASK_ENABLE, extra: true } }) },
      { [KEY]: JSON.stringify({ web: { version: ALPHA2, enable: ['4.1', '4.2', '3.1'] } }) },
      { [KEY]: JSON.stringify({ web: { version: ALPHA2, enable: '4.1' } }) },
    ]
    for (const env of offEnvs) {
      expect(registryFor('web', env).discover(), JSON.stringify(env)).toEqual([])
    }
    const webOnly = envFor('web', TASK_ENABLE)
    expect(registryFor('web', webOnly).discover()).toHaveLength(
      generation.source.counts.hostLocal,
    )
    expect(registryFor('desktop', webOnly).discover()).toEqual([])
    expect(registryFor('desktop', envFor('desktop', TASK_ENABLE)).discover()).toHaveLength(
      generation.source.counts.hostLocal,
    )
    expect(registryFor('web', { [KEY]: 'not-json' }).discover()).toEqual([])
    expect(registryFor('desktop', {}).discover()).toEqual([])
  })
})
