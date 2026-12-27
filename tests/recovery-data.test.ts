import test from 'node:test'
import assert from 'node:assert/strict'
import { drawn, itemFor, keep, planFor, setupFor, type Preview, type Ws } from '../app/recoveryData'
import type { Batch } from '../app/shared'

const rule = (part: Partial<Ws>) =>
  ({
    id: 'r1',
    revision: 'v1',
    name: 'One',
    channel: 'instagram',
    trigger: 'comment',
    media: '1',
    keywords: ['חם'],
    exclusions: [],
    mode: 'phrase',
    endings: true,
    reply: 'Here',
    steps: null,
    public_replies: [],
    enabled: true,
    ...part,
  }) as unknown as Ws
const batch = { id: 'b1', media: '1', caption: '', asked: 'חם' } as unknown as Batch
const setup = { draft: null, answer: true, publicOn: true, texts: null }
const preview = (rules: Preview['rules']) => ({ rules }) as Preview

test('Send waits until each live message on the screen is the one that goes out', () => {
  const live = rule({})
  const plan = planFor([live], batch, setup)
  assert.equal(plan.live?.id, 'r1')
  assert.ok(drawn([live], plan, preview([{ id: 'r1', revision: 'v1', send: 1 }])))
  // The post's own live automation was published again: the screen still shows the old text.
  assert.ok(!drawn([live], plan, preview([{ id: 'r1', revision: 'v2', send: 1 }])))
  assert.ok(!drawn([rule({ enabled: false })], plan, preview([{ id: 'r1', revision: 'v1', send: 1 }])))
  assert.ok(!drawn([live], plan, preview([{ id: 'other', revision: 'v1', send: 1 }])))
  // The post's own switched off automation is being written here.
  const off = rule({ enabled: false })
  const own = planFor([off], batch, { ...setup, draft: off })
  assert.ok(drawn([off], own, preview([{ id: 'r1', revision: 'v1', send: 1 }])))
})

test('A post where nobody gets anything saves nothing and names only live automations', () => {
  const off = rule({ enabled: false })
  const plan = planFor([off], batch, { ...setup, draft: off, publicOn: false })
  const rules = [
    { id: 'r1', revision: 'v1', send: 0 },
    { id: 'r2', revision: 'v1', send: 0 },
  ]
  const item = itemFor(batch, plan, { send: 0, public: 3, at: '', rules })
  assert.equal(item.draft, null)
  assert.equal(item.answer, false)
  assert.deepEqual(item.only, [{ id: 'r2', revision: 'v1' }])
  // With someone to send to, it is saved and named.
  assert.equal(itemFor(batch, plan, { send: 1, public: 0, at: '', rules }).only?.length, 2)
})

test('Answering new comments starts as the post is, and turning it off reaches the server', () => {
  const live = rule({})
  const off = rule({ enabled: false })
  const open = { open: { text: 'Hi', button: 'Go' }, gate: null, final: { links: [] } }
  assert.equal(setupFor([], batch).answer, true, 'a post without an automation')
  assert.equal(setupFor([live], batch).answer, true)
  const mine = setupFor([off], batch)
  assert.deepEqual([mine.answer, mine.publicOn], [false, false], 'the owner turned it off')
  assert.equal(setupFor([rule({ enabled: false, steps: open })], batch).answer, true, 'taps need it')

  const shown = { send: 1, public: 2, at: '', rules: [{ id: 'r1', revision: 'v1', send: 1 }] }
  const kept = setupFor([live], batch)
  const on = itemFor(batch, planFor([live], batch, kept), shown)
  assert.deepEqual(
    [on.answer, on.public_enabled, 'stop' in on, 'elsewhere' in on],
    [true, true, false, false],
  )
  const stopping = planFor([live], batch, { ...kept, answer: false })
  const stop = itemFor(batch, stopping, shown)
  assert.equal(stop.answer, false)
  assert.deepEqual(stop.stop, { id: 'r1', revision: 'v1' })
  assert.equal(stop.elsewhere, true, 'asked to comment again, answered by another app')
  // Nobody to answer: the screen shows no switch, so nothing is turned off.
  const nobody = itemFor(batch, stopping, { ...shown, send: 0, public: 0 })
  assert.deepEqual([nobody.answer, 'stop' in nobody], [true, false])

  // Only old comments and no public reply: nothing goes out, so nothing is turned off.
  const quiet = planFor([live], batch, { ...kept, answer: false, publicOn: false })
  assert.equal('stop' in itemFor(batch, quiet, { ...shown, send: 0 }), false)

  // Not from here: it covers all posts, its button is still tapped, or another one takes over.
  for (const rules of [
    [rule({ media: '' })],
    [rule({ steps: open })],
    [live, rule({ id: 'r2', media: '' })],
  ]) {
    const plan = planFor(rules, batch, { ...kept, answer: false })
    assert.ok(plan.lock)
    assert.deepEqual([plan.answer, plan.stops], [true, false])
  }
  // One for all posts that asks for another word does not answer this post.
  assert.equal(planFor([live, rule({ id: 'r2', media: '', keywords: ['מחיר'] })], batch, kept).lock, '')

  // Turned on or off on the Automations page meanwhile: the switch follows, the texts stay.
  const wrote = { ...mine, texts: ['שלי'] }
  assert.equal(keep([off], batch, wrote), wrote)
  assert.deepEqual(
    [keep([live], batch, wrote).answer, keep([live], batch, wrote).texts],
    [true, ['שלי']],
  )
  assert.equal(keep([off], batch, { ...kept, draft: null }).answer, false)
  // Its text was edited from here: the choices stay as they were made.
  const chose = { ...kept, answer: false, publicOn: false }
  assert.equal(keep([live], batch, chose), chose)
  assert.equal(keep([rule({ revision: 'v2' })], batch, chose), chose)
  const noPublic = { ...kept, publicOn: false }
  assert.equal(keep([rule({ revision: 'v2' })], batch, noPublic), noPublic)
  // Nor when a second automation came and went.
  const locked = keep([live, rule({ id: 'r2', media: '' })], batch, chose)
  assert.deepEqual([locked.answer, locked.publicOn], [true, false])
})
