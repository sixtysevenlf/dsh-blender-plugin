import { expect, it, vi } from 'vitest'
import { guidanceService } from '../../../../src/modeling/guidance/service.js'
import { createPreloader } from '../../../../src/modeling/guidance/preload.js'
import type { Kind } from '../../../../src/modeling/guidance/catalog.js'

function book(id: string, kind: Kind = 'foundation', tags = ['mixed']) {
  return {
    id,
    kind,
    tags,
    path: 'references/foundation/' + id + '.md',
    title: id,
    applies_to: 'prototype',
    not_for: 'testing',
    stability: 'draft',
  }
}
const docs = [
  book('zeta'),
  book('alpha'),
  book('beta', 'foundation', ['scale', 'mixed']),
  book('method', 'method'),
  book('recipe', 'recipe'),
]
const contents = vi.fn((id: string) => '图' + id)
const service = guidanceService(docs, contents)

it('only maps explicit tags to unique sorted foundation IDs, never titles or prose', () => {
  expect(service.query([])).toEqual([])
  expect(service.query(['prototype', 'alpha', 'mix', 'recipe'])).toEqual([])
  expect(service.query(['scale', 'mixed', 'mixed'])).toEqual(['alpha', 'beta', 'zeta'])
  expect(service.query(['mixed', 'scale'])).toEqual(service.query(['scale', 'mixed']))
  expect(service.read('method')).toBeUndefined()
  expect(service.read('recipe')).toBeUndefined()
  expect(service.read('../alpha')).toBeUndefined()
})

it('serializes concurrent requests per session and honors explicit reads', async () => {
  const inject = vi.fn(async () => true)
  const send = createPreloader(service, { available: true, inject })
  const req = { session: {}, tags: ['mixed'], alreadyRead: ['alpha'] }
  const results = await Promise.all([send(req), send(req)])
  expect(results.map((r) => r.loaded)).toEqual([['beta', 'zeta'], []])
  expect((await send({ ...req, alreadyRead: [] })).loaded).toEqual([])
  expect((await send({ ...req, session: {}, alreadyRead: [] })).loaded).toEqual([
    'alpha',
    'beta',
    'zeta',
  ])
  expect(inject).toHaveBeenCalledTimes(5)
})

it('applies UTF-8 and item limits across requests and never truncates an article', async () => {
  const inject = vi.fn(async () => true)
  const adapter = { available: true as const, inject }
  const session = {}
  const send = createPreloader(service, adapter, { maxDocuments: 3, maxBytes: 14 })
  expect((await send({ session, tags: ['scale'] })).loaded).toEqual(['beta'])
  expect((await send({ session, tags: ['mixed'] })).loaded).toEqual(['zeta'])
  expect((await send({ session, tags: ['mixed'] })).loaded).toEqual([])
  const single = createPreloader(service, adapter, { maxDocuments: 1, maxBytes: 100 })
  expect((await single({ session, tags: ['mixed'] })).loaded).toEqual(['alpha'])
  expect((await single({ session, tags: ['scale'] })).loaded).toEqual([])
  expect(() =>
    createPreloader(service, adapter, { maxDocuments: NaN, maxBytes: Infinity }),
  ).toThrow()
})

it('reports no success for an unavailable adapter, missing file, exception or negative acknowledgement', async () => {
  const req = { session: {}, tags: ['scale'] }
  const read = vi.fn(() => 'text')
  const disabled = createPreloader(guidanceService(docs, read), { available: false })
  expect(await disabled(req)).toMatchObject({ status: 'unavailable', loaded: [] })
  expect(read).not.toHaveBeenCalled()
  const inject = vi
    .fn()
    .mockRejectedValueOnce(new Error('not available'))
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true)
  const send = createPreloader(service, { available: true, inject })
  for (let i = 0; i < 2; i++)
    expect(await send(req)).toMatchObject({ status: 'unavailable', loaded: [] })
  expect(await send(req)).toMatchObject({ status: 'loaded', loaded: ['beta'] })
  const missing = guidanceService(docs, () => {
    throw Error('missing')
  })
  expect(await createPreloader(missing, { available: true, inject })(req)).toMatchObject({
    status: 'unavailable',
    loaded: [],
  })
  expect(inject).toHaveBeenCalledTimes(3)
})
