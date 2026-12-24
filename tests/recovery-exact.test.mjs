import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

const DAY = 86400000
// The send does what the result showed, or refuses.
test('recovery: sends only what the result showed', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const settle = () => Promise.allSettled(pending.splice(0))
  const { saveSecret, ingest, drain } = await import('../supabase/functions/mychats/store.ts')
  const { advance, step } = await import('../supabase/functions/mychats/batches.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days'
    where channel='instagram'`
  const now = Date.now()
  const posts = {
    60: [
      ['a', 'חם', 1],
      ['b', 'מחיר', 1],
    ],
    61: [['c', 'מחיר', 1]],
    62: [['d', 'חם', 9]],
    63: [['e', 'קר', 1]],
    64: [['f', 'קר', 1]],
    // One person on two posts, most recently on the one nobody wrote a DM for.
    70: [
      ['k', 'מחיר', 1],
      ['q', 'ירח', 1],
    ],
    71: [['k', 'מחיר', 2]],
    72: [
      ['s', 'שמש', 10],
      ['u', 'כוכב', 10],
    ],
  }
  const captions = { 62: 'x'.repeat(300) + ' תגיבו "חם"' }
  const sent = []
  let busy = 0
  let most = 0
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (path === '11/media')
      return Response.json({
        data: Object.entries(posts).map(([id, l]) => ({
          id,
          caption: captions[id] ?? '',
          comments_count: l.length,
        })),
      })
    const page = path.match(/^(\d+)\/comments$/)
    if (page)
      return Response.json({
        data: posts[page[1]].map(([who, text, days]) => ({
          id: page[1] + '-' + who,
          from: { id: 'p' + who, username: who },
          text,
          timestamp: new Date(now - days * DAY).toISOString(),
        })),
      })
    if (path === '11/conversations') {
      most = Math.max(most, ++busy)
      await new Promise((r) => setTimeout(r, 30))
      busy--
      return Response.json({ data: [] })
    }
    if (path === '11/messages') {
      const b = JSON.parse(init.body)
      sent.push(['dm', b.recipient.comment_id, b.message.text])
      return Response.json({ message_id: 'm' + sent.length })
    }
    if (path.endsWith('/replies')) {
      sent.push(['public', path.split('/')[0]])
      return Response.json({ id: 'r' + sent.length })
    }
    throw Error('blocked ' + url.href)
  })
  const api = async (action, body, status = 200) => {
    const r = await request(action, body)
    const data = await r.json()
    await settle()
    assert.equal(r.status, status, action + ' ' + JSON.stringify(data))
    return data
  }
  const rule = async (name, word, media) =>
    (
      await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,media,updated)
      values('instagram','11',${name},'comment',${[word]},'{}','phrase',${name},50,true,${media},now()-interval '1 day') returning id,revision`
    )[0]
  const own = await rule('Hot', 'חם', '60')
  const price = await rule('Price', 'מחיר', '')
  const check = async (...list) => {
    const { run } = await api('run-start', { posts: list })
    for (let i = 0; i < 6; i++) await advance()
    const ids = await sql`select id,media,caption,status from mychats.batches where run=${run}`
    assert.ok(ids.every((b) => b.status === 'ready'))
    return { run, id: Object.fromEntries(ids.map((b) => [b.media, b.id])), ids }
  }
  // What the app sends back: the counts and automations the preview showed.
  const as = ({ previews, at }, id) => ({
    only: previews[id].rules.filter((r) => r.revision).map(({ id, revision }) => ({ id, revision })),
    expect: {
      send: previews[id].groups.send?.count ?? 0,
      public: previews[id].groups.public?.count ?? 0,
      at,
    },
  })
  const plain = { public_enabled: false, public_texts: [], answer: true }

  // Two automations answer on post 60: the preview names both, and each person gets their own.
  const one = await check('60', '61')
  const both60 = [
    { id: one.id[60], main: own.id, ...plain },
    { id: one.id[61], ...plain },
  ]
  const looked = await api('run-preview', { run: one.run, items: both60 })
  const first = looked.previews[one.id[60]]
  assert.deepEqual(first.people, { missed: 2, answered: 0, other: 0 })
  assert.deepEqual(new Set(first.rules.map((r) => r.id)), new Set([own.id, price.id]))
  const items = both60.map((b) => ({ ...b, ...as(looked, b.id) }))
  // An automation changed or reaches more people than shown: refused, whole. A post shown as
  // reaching nobody sends nothing, even while an automation matches there.
  await sql`update mychats.rules set revision=gen_random_uuid() where id=${own.id}`
  await api('run-confirm', { run: one.run, items }, 409)
  await sql`update mychats.rules set revision=${own.revision} where id=${own.id}`
  const none = { only: [], expect: { send: 0, public: 0, at: looked.at } }
  await api('run-confirm', { run: one.run, items: [items[0], { ...items[1], ...none }] }, 409)
  await api('run-confirm', { run: one.run, items: [{ ...items[0], only: [price] }, items[1]] }, 409)
  // One shown automation was turned off meanwhile: refused, not quietly skipped.
  await sql`update mychats.rules set enabled=false where id=${price.id}`
  await api('run-confirm', { run: one.run, items }, 409)
  await sql`update mychats.rules set enabled=true where id=${price.id}`
  assert.equal(sent.length, 0)
  assert.equal((await api('run-confirm', { run: one.run, items })).private, 3)
  await drain()
  assert.deepEqual(sent.splice(0).sort(), [
    ['dm', '60-a', 'Hot'],
    ['dm', '60-b', 'Price'],
    ['dm', '61-c', 'Price'],
  ])

  // Post 62: an old comment waits for its public reply while its person comments again. They get
  // the DM, not a "comment again" on top. The caption's word is kept however long the caption is.
  const two = await check('62')
  assert.match(two.ids[0].caption, /תגיבו "חם"$/)
  const late = await rule('Late', 'חם', '62')
  await sql`update mychats.channels set public_throttled_until=now()+interval '1 hour' where channel='instagram'`
  await api('run-confirm', {
    run: two.run,
    items: [
      {
        id: two.id[62],
        only: [late],
        answer: true,
        public_enabled: true,
        public_texts: ['שוב "חם"'],
        expect: { send: 0, public: 1, at: new Date().toISOString() },
      },
    ],
  })
  const comment = (person, external, media, body) => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: person,
    kind: 'comment',
    external,
    media,
    body,
    time: Date.now(),
  })
  await ingest([comment('pd', '62-again', '62', 'חם')])
  await drain()
  await sql`update mychats.channels set public_throttled_until=null where channel='instagram'`
  await drain()
  assert.deepEqual(sent.splice(0), [['dm', '62-again', 'Late']])
  const [quiet] = await sql`select status,outcome from mychats.events where external='62-d'`
  assert.deepEqual({ ...quiet }, { status: 'skipped', outcome: 'resolved' })

  // Post 63: someone comments while the result waits, and an old webhook arrives late. Both are
  // in the result, not lost.
  const three = await check('63')
  await ingest([comment('pnew', '63-new', '63', 'קר'), comment('pe', '63-e', '63', 'קר')])
  const draft = {
    name: 'Cold',
    channel: 'instagram',
    trigger: 'comment',
    media: '63',
    keywords: ['קר'],
    exclusions: [],
    mode: 'phrase',
    endings: true,
    reply: 'Cold spring',
    priority: 50,
    steps: null,
    public_replies: [],
  }
  const cold = {
    id: three.id[63],
    draft,
    answer: true,
    public_enabled: false,
    public_texts: [],
  }
  const now63 = (await api('run-preview', { run: three.run, items: [cold] })).previews[three.id[63]]
  assert.equal(now63.people.missed, 2)
  // A teammate set one up meanwhile: no second one is made.
  const theirs = await rule('Theirs', 'קר', '63')
  await sql`update mychats.events set created=now()-interval '1 minute' where batch=${three.id[63]}`
  const at = new Date().toISOString()
  // Someone more comments between the look and the tap: they are answered too, not a refusal.
  await sql`delete from mychats.rules where id=${theirs.id}`
  await ingest([comment('pmore', '63-more', '63', 'קר')])
  const back = await rule('Theirs', 'קר', '63')
  const go = { run: three.run, items: [{ ...cold, expect: { send: 2, public: 0, at } }] }
  await api('run-confirm', go, 409)
  await sql`delete from mychats.rules where id=${back.id}`
  await api('run-confirm', { ...go, items: [{ ...cold, expect: { send: 1, public: 0, at } }] }, 409)
  assert.equal((await api('run-confirm', go)).private, 3)

  // Post 70 waits for its DM to be written, so it is left out: the person on both posts counts for
  // post 71, and the send does what the result said.
  sent.length = 0
  const moon = { ...draft, name: 'Moon', media: '70', keywords: ['ירח'], reply: '…' }
  const five = await check('70', '71')
  const seventy = { id: five.id[70], draft: moon, ...plain }
  const next = { id: five.id[71], main: price.id, ...plain }
  const apart = await api('run-preview', {
    run: five.run,
    items: [seventy, next],
    dropped: [five.id[70]],
  })
  assert.equal(apart.previews[five.id[71]].groups.send.count, 1)
  assert.ok(apart.previews[five.id[70]].rules.some((r) => r.id === five.id[70]))
  const alone = { ...next, ...as(apart, five.id[71]) }
  assert.equal(
    (await api('run-confirm', { run: five.run, items: [alone], dropped: [five.id[70]] })).private,
    1,
  )
  await drain()
  assert.deepEqual(sent.splice(0), [['dm', '71-k', 'Price']])

  // Post 72: two automations, both comments too old for a DM. The public reply names one word, so
  // the other person is shown on their own line, never as someone who wrote something else.
  const sun = await rule('Sun', 'שמש', '72')
  await rule('Star', 'כוכב', '72')
  const six = await check('72')
  const old72 = {
    id: six.id[72],
    main: sun.id,
    answer: true,
    public_enabled: true,
    public_texts: ['שוב "שמש"'],
  }
  const seen72 = (await api('run-preview', { run: six.run, items: [old72] })).previews[six.id[72]]
  assert.equal(seen72.groups.public.count, 1)
  assert.equal(seen72.groups.late.count, 1)
  assert.deepEqual(seen72.people, { missed: 1, answered: 0, other: 0 })

  // The chat list is read for one post at a time, whoever asks.
  posts[64] = Array.from({ length: 12 }, (_, i) => ['g' + i, 'x', 1])
  posts[61] = Array.from({ length: 12 }, (_, i) => ['h' + i, 'x', 1])
  most = 0
  const four = await api('run-start', { posts: ['64', '61'] })
  const both = await sql`select id from mychats.batches where run=${four.run}`
  for (let i = 0; i < 4; i++) await Promise.all(both.map((b) => step(b.id)))
  assert.equal(most, 1, 'chat pages read at once')
})
