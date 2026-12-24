import test from 'node:test'
import assert from 'node:assert/strict'
import { drawn, itemFor, planFor, type Preview, type Ws } from '../app/recoveryData'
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
