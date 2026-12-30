import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { workflowSelectors } from '../../../../src/modeling/rollout.js'
import { createEvaluationRuntime } from '../../../../src/modeling/tasks/evaluation-runtime.js'
import { evaluationEvidenceRef } from '../../../../src/modeling/tasks/evaluation-evidence.js'

const target = {
  id: '11111111-1234-4333-b456-123456789012',
  kind: 'object',
  revision: 1,
  generation: 0,
}
const input = { target, task_id: 'body', acceptance_version: 1 }
const args = { op: 'modeling_evaluate', session_id: 'user-gui:one', modeling: input }
const scope = { profile: 'web' as const, sessionId: 'root', rootId: 'root' }
const exec = { agent: { id: 'root', session: { id: 'root' } } }
const extractor = { extractor_id: 'observe-evaluated', version: '4.6' }
const pack = { pack_id: 'evaluation-rules', version: 'v1', digest: 'e'.repeat(64) }
const revisions = { entries: [target] }
function bundle(role: 'observation' | 'verdict', content: string) {
  const id = 'test-' + role
  const base = { revisions, coverage: { status: 'complete', covered: ['geometry'], gaps: [] } }
  const payload_json = JSON.stringify(
    role === 'observation'
      ? {
          ...base,
          observation_id: id,
          target,
          view: 'evaluated',
          digest: content,
          extractor,
          data: {},
        }
      : { ...base, rule_version: pack, extractor_versions: [extractor], state: 'degraded' },
  )
  const digest = createHash('sha256').update(payload_json).digest('hex')
  return {
    type: 'dsh.modeling.evaluation.evidence',
    version: 1,
    role,
    digest,
    payload_json,
    binding: {
      rule_version: pack,
      revisions,
      extractor_versions: [extractor],
      coverage: 'complete',
      geometry_sha256: null,
      verdict_digest: role === 'verdict' ? digest : null,
    },
    record: {
      id,
      kind: role === 'verdict' ? 'receipt' : 'observation',
      ref: evaluationEvidenceRef(role, digest),
      digest,
      resources: [{ resourceId: target.id, kind: 'object', generation: 0, revision: 1 }],
      ruleVersion: `evaluation-rules:v1:${pack.digest}`,
      acceptanceVersion: 1,
      coverage: 'complete',
    },
  }
}
function receipt(content = 'a'.repeat(64)) {
  const geometry = bundle('observation', content)
  return {
    version: 1,
    op: args.op,
    ok: true,
    targets: [target],
    affected: [],
    failure: null,
    observations: [
      {
        target,
        view: 'evaluated',
        coverage: 'complete',
        revisions: { [target.id]: 1 },
        digest: content,
      },
    ],
    domain: {
      ok: true,
      complete: true,
      committed: false,
      assessment: {
        task_id: 'body',
        acceptance_version: 1,
        geometry,
        verdict: bundle('verdict', content),
        delivery: 'blocked',
      },
    },
  }
}
function fixture() {
  const plan = {
    web: { version: '0.4.0-alpha.2', enable: ['4.1', '4.2', '4.9', '4.10', '3.6', '3.7', '6.9'] },
  }
  const env = { DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify(plan) }
  const invoke = vi.fn(async (_args: unknown, _exec: unknown): Promise<unknown> => receipt())
  const kernel = { ops: [args.op], invoke, render: () => [] }
  const runtime = createEvaluationRuntime('web', workflowSelectors('web', env), kernel)
  return { runtime, invoke, env }
}

describe('evaluation runtime', () => {
  it('presents the bound evidence and quality decision without exposing evaluation payloads', async () => {
    const { runtime } = fixture()
    const result = await runtime.kernel.invoke(args, exec)
    const text = JSON.stringify(runtime.kernel.render(result))
    expect(text).toContain('degraded')
    expect(text).toContain('blocked')
    expect(text).toContain('test-observation')
    expect(text).toContain('revision_vector')
    expect(text).not.toContain('payload_json')
    expect(text).not.toContain('extractor_versions')
    const forged = structuredClone(result) as { domain: { evaluation: Record<string, unknown> } }
    forged.domain.evaluation.evidence = { id: 'private-canary' }
    expect(JSON.stringify(runtime.kernel.render(forged))).not.toContain('private-canary')
  })
  it('archives only completed kernel observations and rechecks using the current exec', async () => {
    const { runtime, invoke, env } = fixture()
    expect(runtime.resolver.providerFor(scope)).toBeUndefined()
    const result = await runtime.kernel.invoke(args, exec)
    expect(result).toMatchObject({
      ok: true,
      domain: {
        evaluation: {
          delivery: 'blocked',
          verdict: 'degraded',
          evidence: { id: 'test-observation' },
        },
      },
    })
    expect(JSON.stringify(result)).not.toContain('payload_json')
    const current = await runtime.resolver.resolveForCall(scope, exec)
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(invoke).toHaveBeenLastCalledWith(args, exec)
    expect(current?.resolveEvidence('body', 'test-observation')?.coverage).toBe('complete')
    expect(current?.resolveEvidence('body', 'test-verdict')).toBeUndefined()
    expect(
      await runtime.resolver.resolveForCall(
        { ...scope, rootId: 'other', sessionId: 'other' },
        exec,
      ),
    ).toBeUndefined()
    invoke.mockResolvedValueOnce(receipt('b'.repeat(64)))
    const changed = await runtime.resolver.resolveForCall(scope, exec)
    expect(changed?.resolveEvidence('body', 'test-observation')).toBeUndefined()
    invoke.mockRejectedValueOnce(new Error('disconnected'))
    const offline = await runtime.resolver.resolveForCall(scope, exec)
    expect(offline?.currentResource(target.id)).toBeUndefined()
    env.DSH_BLENDER_MODELING_ROLLOUT = '{}'
    expect(await runtime.resolver.resolveForCall(scope, exec)).toBeUndefined()
    expect(current?.resolveEvidence('body', 'test-observation')).toBeUndefined()
  })
  it('does not trust forged input, invalid digests, wrong task or mismatched geometry', async () => {
    const { runtime, invoke } = fixture()
    for (const mutate of [
      (v: ReturnType<typeof receipt>) => {
        v.domain.assessment.task_id = 'other'
      },
      (v: ReturnType<typeof receipt>) => {
        v.domain.assessment.geometry.digest = 'f'.repeat(64)
      },
      (v: ReturnType<typeof receipt>) => {
        v.observations[0].digest = 'c'.repeat(64)
      },
    ]) {
      const bad = receipt()
      mutate(bad)
      invoke.mockResolvedValueOnce(bad)
      expect(await runtime.kernel.invoke(args, exec)).toMatchObject({ ok: false })
      expect(await runtime.resolver.resolveForCall(scope, exec)).toBeUndefined()
    }
    expect(
      await runtime.kernel.invoke({ ...args, modeling: { ...input, verdict: 'pass' } }, exec),
    ).toMatchObject({ ok: false })
    expect(await runtime.kernel.invoke(args, {})).toMatchObject({ ok: false })
    expect(await runtime.resolver.resolveForCall(scope, exec)).toBeUndefined()
  })
})
