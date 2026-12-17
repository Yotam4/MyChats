import test from 'node:test'
import assert from 'node:assert/strict'
import { merge, type Workspace } from '../app/shared.tsx'

const at = (m: number) => new Date(Date.UTC(2026, 11, 17, 10, m)).toISOString()
const event = (id: string, m: number, status = 'queued') =>
  ({ id, thread: 't1', created: at(m), status }) as Workspace['events'][number]
const thread = (id: string, m: number) => ({ id, updated: at(m) }) as Workspace['threads'][number]
const ws = (events: Workspace['events'], threads: Workspace['threads']) =>
  ({ events, threads, rules: [], connections: [] }) as unknown as Workspace

test('a poll updates changed rows in place, adds new ones and keeps the order', () => {
  const screen = ws([event('b', 2), event('a', 1)], [thread('t1', 1), thread('t0', 0)])
  const poll = ws([event('a', 1, 'accepted'), event('c', 3)], [thread('t0', 5)])
  const next = merge(screen, poll)
  assert.deepEqual(
    next.events.map((e) => [e.id, e.status]),
    [
      ['c', 'queued'],
      ['b', 'queued'],
      ['a', 'accepted'],
    ],
  )
  assert.deepEqual(
    next.threads.map((t) => t.id),
    ['t0', 't1'],
  )
})
test('the merged list keeps the 500-event cap of a full load', () => {
  const many = Array.from({ length: 500 }, (_, i) => event('old' + i, -i - 1))
  const next = merge(ws(many, []), ws([event('new', 9)], []))
  assert.equal(next.events.length, 500)
  assert.equal(next.events[0].id, 'new')
  assert.equal(next.events.at(-1)!.id, 'old498')
})
