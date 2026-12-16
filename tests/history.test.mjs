import test from 'node:test'
import assert from 'node:assert/strict'
import { historyFixture } from './history-fixture.mjs'
import { HistoryScan } from '../supabase/functions/mychats/history.ts'

test('read-only post preview via authenticated Edge handler, without an automation', async (t) => {
  const { request, sql, before, initial, pending, reads, setMode, counters } = await historyFixture(t)
  let batches = 0
  const read = async (body) => {
    if (body.evidence) batches++
    const response = await request('preview', body)
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.ok(!JSON.stringify(data).includes('do-not-forward'))
    return data
  }
  const walk = async (scan) => {
    for (let i = 0; i < 90; i++) {
      await scan.advance(read)
      if (scan.complete || scan.issue) return
    }
    assert.fail('Unbounded pagination')
  }
  assert.equal((await request('preview', { account: '11' })).status, 400)
  assert.equal((await request('preview', { account: '11', media: '99' })).status, 400)
  assert.equal((await request('preview', { account: '11', media: '25' }, {})).status, 401)
  const scan = new HistoryScan('11', '25')
  await walk(scan)
  assert.equal(scan.issue, 'limited')
  assert.equal(scan.rows.size, 648)
  assert.equal(scan.complete, false)
  assert.equal(scan.summary().public.none, 0)
  assert.equal(scan.summary().dm.unknown, 648)
  await walk(scan)
  assert.equal(scan.issue, 'timeout')
  assert.equal(scan.phase, 'replies')
  assert.equal(scan.rows.size, 1802)
  await walk(scan)
  assert.equal(scan.complete, true)
  assert.equal(scan.duplicates, 2)
  assert.equal(batches, 19)
  assert.equal(reads.filter(([p]) => p.endsWith('/comments')).length, 38)
  assert.equal(
    new Set(reads.filter(([p]) => p.endsWith('/comments')).map(([, after]) => after)).size,
    37,
  )
  assert.deepEqual(
    reads.slice(-3).map((x) => x[1]),
    ['r1', 'r1', 'r2'],
  )
  assert.deepEqual(scan.summary(), {
    public: { replied: 2, none: 1798, unknown: 2 },
    dm: { replied: 600, none: 1199, unknown: 3 },
    expired: 1,
    missingTime: 1,
    hidden: 1,
    missingAuthor: 1,
  })
  assert.equal(scan.rows.get('1802').dm, 'replied')
  assert.equal(scan.rows.get('1700').dm, 'unknown')
  assert.equal(scan.rows.get('5').public, 'none')
  assert.equal(scan.rows.get('2').dm, 'unknown')
  assert.equal(scan.replyRows, 5)
  await t.test('an embedded brand reply on page two belongs to one expired parent', async () => {
    const expired = new HistoryScan('11', '29')
    await expired.advance(read)
    assert.equal(expired.phase, 'replies')
    assert.equal(expired.summary().public.replied, 0)
    await walk(expired)
    assert.deepEqual(reads.at(-1), ['/v27.0/290/replies', 'r1'])
    assert.equal(expired.complete, true)
    assert.equal(expired.summary().expired, 2)
    assert.deepEqual(expired.summary().public, { replied: 1, none: 1, unknown: 0 })
    assert.equal(expired.rows.get('290').public, 'replied')
    assert.equal(expired.rows.size, 2)
    assert.equal(expired.replyRows, 4)
  })
  await t.test('creator-owned Collab and unproven ownership never enter the scan', async () => {
    const { items } = await (await request('media', { readOnly: true })).json()
    assert.deepEqual(
      items.filter((p) => !p.owned).map((p) => p.id),
      ['27', '28'],
    )
    assert.equal(items[0].headline, 1943)
    const from = reads.length
    for (const post of ['27', '28']) {
      const blocked = new HistoryScan('11', post)
      await walk(blocked)
      assert.equal(blocked.issue, 'ownership')
      assert.equal(blocked.complete, false)
      assert.equal(blocked.restartRequired, true)
      assert.equal(blocked.rows.size, 0)
    }
    assert.equal(reads.length, from)
  })
  await t.test(
    'permission loss on either stream keeps partial results unknown and requires restarting',
    async () => {
      for (const post of ['26', '30']) {
        const interrupted = new HistoryScan('11', post)
        await walk(interrupted)
        assert.equal(interrupted.issue, 'permission')
        assert.equal(interrupted.complete, false)
        assert.equal(interrupted.restartRequired, true)
        assert.deepEqual(
          reads.at(-1),
          post === '26' ? ['/v27.0/26/comments', 'lost'] : ['/v27.0/300/replies', 'r1'],
        )
        assert.equal(interrupted.summary().public.replied, post === '26' ? 1 : 0)
        assert.equal(interrupted.summary().public.none, 0)
        assert.equal(interrupted.summary().public.unknown, 1)
        assert.equal(interrupted.summary().dm.unknown, interrupted.rows.size)
        const before = reads.length
        await interrupted.advance(read)
        assert.equal(reads.length, before)
      }
    },
  )
  for (const fault of ['broken', 'cycle', 'mismatch', 'denied']) {
    setMode(fault)
    const partial = new HistoryScan('11', '25')
    await walk(partial)
    assert.equal(partial.complete, false)
    assert.equal(partial.issue, fault === 'denied' ? 'permission' : 'cursor')
    assert.equal(partial.summary().dm.none, 0)
  }
  setMode('cycle')
  const { next } = await read({ account: '11', media: '25' })
  assert.equal(
    (await read({ account: '11', media: '25', cursor: { ...next, root: '42' } })).issue,
    'cursor',
  )
  const { local } = await read({ account: '11', media: '25' })
  await sql`update mychats.channels set generation=gen_random_uuid() where channel='instagram'`
  assert.equal(
    (await read({ account: '11', media: '25', cursor: local, evidence: [{ id: '1', person: '1' }] }))
      .issue,
    'cursor',
  )
  assert.deepEqual(await before(), initial)
  assert.equal(pending.length, 0)
  assert.deepEqual(counters(), { writes: 0, unexpected: 0 })
})

test('Sparse cursors pause at ten pages, resume once and reject real cycles', async () => {
  const scan = new HistoryScan('11', '25')
  const cursor = (after) => ({ root: '', after, proof: 'proof-' + after })
  const comment = { id: '1', person: '12', at: '2026-01-01', public: 'none' }
  await scan.advance(async () => ({
    comments: [comment],
    local: cursor('local'),
    next: cursor('1'),
  }))
  for (let i = 1; i <= 10; i++) {
    assert.equal(scan.issue, undefined)
    await scan.advance(async ({ cursor: step }) => {
      assert.deepEqual(step, cursor(String(i)))
      return { comments: i % 2 ? [] : [comment], next: cursor(String(i + 1)) }
    })
  }
  assert.equal(scan.issue, 'stalled')
  assert.equal(scan.restartRequired, false)
  assert.equal(scan.complete, false)
  assert.equal(scan.duplicates, 5)
  assert.equal(scan.summary().public.unknown, 1)
  await scan.advance(async ({ cursor: step }) => {
    assert.deepEqual(step, cursor('11'))
    return { comments: [{ ...comment, id: '2' }] }
  })
  await scan.advance(async ({ evidence }) => ({
    dm: evidence.map(({ id }) => ({ id, state: 'none' })),
  }))
  assert.equal(scan.complete, true)
  assert.equal(scan.summary().dm.none, 2)

  const cycle = new HistoryScan('11', '25')
  for (const after of ['A', 'B', 'A']) {
    await cycle.advance(async () => ({ comments: [], local: cursor('local'), next: cursor(after) }))
  }
  assert.equal(cycle.issue, 'cursor')
  assert.equal(cycle.restartRequired, true)
  assert.equal(cycle.complete, false)
})

test('incomplete DM evidence resumes the same batch without rediscovering comments', async () => {
  const scan = new HistoryScan('11', '25')
  const comments = Array.from({ length: 101 }, (_, i) => ({
    id: String(i + 1),
    person: '23',
    at: '2022-02-01',
    public: 'none',
  }))
  await scan.advance(async () => ({ comments, local: { root: '', after: 'local', proof: 'fixture' } }))
  const answer = async ({ evidence }) => ({ dm: evidence.map(({ id }) => ({ id, state: 'none' })) })
  await scan.advance(answer)
  let interrupted
  await scan.advance(async (body) => {
    interrupted = body
    return { dm: [] }
  })
  assert.equal(scan.issue, 'unavailable')
  assert.equal(scan.complete, false)
  assert.equal(scan.summary().dm.unknown, 101)
  let retried
  await scan.advance(async (body) => {
    retried = body
    return answer(body)
  })
  assert.deepEqual(retried, interrupted)
  assert.deepEqual(retried.evidence, [{ id: '101', person: '23' }])
  assert.equal(scan.complete, true)
  assert.equal(scan.summary().dm.none, 101)
})
