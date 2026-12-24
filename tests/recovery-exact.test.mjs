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
  await rule('Price', 'מחיר', '')
  const check = async (...list) => {
    const { run } = await api('run-start', { posts: list })
    for (let i = 0; i < 6; i++) await advance()
    const ids = await sql`select id,media,caption,status from mychats.batches where run=${run}`
    assert.ok(ids.every((b) => b.status === 'ready'))
    return { run, id: Object.fromEntries(ids.map((b) => [b.media, b.id])), ids }
  }
  const nothing = { only: null, public_enabled: false, public_texts: [], expect: { send: 0, public: 0 } }

  // A post with nobody to answer sends nothing, even while another automation would match there.
  // On post 60 only its own automation, the one shown, answers.
  const one = await check('60', '61')
  const hot = { id: one.id[60], only: own, public_enabled: false, public_texts: [] }
  const seen = (await api('run-preview', { run: one.run, items: [hot] })).previews[one.id[60]]
  assert.deepEqual(seen.people, { missed: 1, answered: 0, other: 1 })
  const items = [
    { ...hot, expect: { send: 1, public: 0 } },
    { id: one.id[61], ...nothing },
  ]
  // The automation changed, was turned off, or reaches more people than shown: refused, whole.
  await sql`update mychats.rules set revision=gen_random_uuid() where id=${own.id}`
  await api('run-confirm', { run: one.run, items }, 409)
  await sql`update mychats.rules set revision=${own.revision},enabled=false where id=${own.id}`
  await api('run-confirm', { run: one.run, items }, 409)
  await sql`update mychats.rules set enabled=true where id=${own.id}`
  await api(
    'run-confirm',
    { run: one.run, items: [{ ...hot, ...{ expect: nothing.expect } }, items[1]] },
    409,
  )
  assert.equal((await api('run-confirm', { run: one.run, items })).private, 1)
  await drain()
  assert.deepEqual(sent, [['dm', '60-a', 'Hot']])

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
        only: late,
        public_enabled: true,
        public_texts: ['שוב "חם"'],
        expect: { send: 0, public: 1 },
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
  assert.deepEqual(sent.slice(1), [['dm', '62-again', 'Late']])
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
    only: null,
    public_enabled: false,
    public_texts: [],
  }
  const now63 = (await api('run-preview', { run: three.run, items: [cold] })).previews[three.id[63]]
  assert.equal(now63.people.missed, 2)
  // A teammate set one up meanwhile: no second one is made.
  const theirs = await rule('Theirs', 'קר', '63')
  const go = { run: three.run, items: [{ ...cold, expect: { send: 2, public: 0 } }] }
  await api('run-confirm', go, 409)
  await sql`delete from mychats.rules where id=${theirs.id}`
  assert.equal((await api('run-confirm', go)).private, 2)

  // DM histories are read for one post at a time, whoever asks.
  posts[64] = Array.from({ length: 12 }, (_, i) => ['g' + i, 'x', 1])
  posts[61] = Array.from({ length: 12 }, (_, i) => ['h' + i, 'x', 1])
  most = 0
  const four = await api('run-start', { posts: ['64', '61'] })
  const both = await sql`select id from mychats.batches where run=${four.run}`
  for (let i = 0; i < 4; i++) await Promise.all(both.map((b) => step(b.id)))
  assert.ok(most <= 4, most + ' lookups at once')
})
