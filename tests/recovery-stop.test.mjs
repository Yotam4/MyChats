import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

const DAY = 86400000
// Answering only the people who were missed: the post's automation goes off with the send.
test('recovery: the send can turn the automation off', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const settle = () => Promise.allSettled(pending.splice(0))
  const { saveSecret, ingest, drain } = await import('../supabase/functions/mychats/store.ts')
  const { advance } = await import('../supabase/functions/mychats/batches.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days'
    where channel='instagram'`
  const now = Date.now()
  const posts = {
    80: [
      ['a', 'חם', 1],
      ['b', 'חם', 10],
    ],
    81: [['c', 'קר', 10]],
    83: [['e', 'גל', 1]],
  }
  const captions = {}
  const sent = []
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

  const hot = await rule('Hot', 'חם', '80')
  const all = await rule('All', 'ים', '')
  const one = await check('80')
  const id = one.id[80]
  const again = { public_enabled: true, public_texts: ['שוב "חם"'] }
  const looked = await api('run-preview', { run: one.run, items: [{ id, ...again }] })
  const item = { id, answer: false, stop: hot, ...again, ...as(looked, id) }
  const send = (part, status) =>
    api('run-confirm', { run: one.run, items: [{ ...item, ...part }] }, status)
  const on = async (r) => (await sql`select enabled from mychats.rules where id=${r.id}`)[0].enabled
  // Asking people to comment again needs the owner's word that another app answers.
  await send({}, 400)
  // Only this post's own automation, as it was shown, and never one whose button is tapped.
  await send({ elsewhere: true, stop: all }, 409)
  await send({ elsewhere: true, stop: { ...hot, revision: all.revision } }, 409)
  const open = { open: { text: 'Hi', button: 'Go' }, gate: null, final: { links: [] } }
  await sql`update mychats.rules set steps=${sql.json(open)} where id=${hot.id}`
  await send({ elsewhere: true }, 400)
  await sql`update mychats.rules set steps=null where id=${hot.id}`
  assert.ok((await on(hot)) && (await on(all)), 'a refused send turns nothing off')
  // Someone comments while the result is open: the automation, still on, answers them.
  await ingest([comment('pnew', '80-new', '80', 'חם')])
  await drain()
  assert.deepEqual(sent.splice(0), [['dm', '80-new', 'Hot']])

  // A live DM still waiting for Instagram's limit: the result counts its person as answered.
  const limit = (at) =>
    sql`update mychats.channels set throttled_until=${at},public_throttled_until=${at} where channel='instagram'`
  await limit(new Date(Date.now() + 3600000))
  await ingest([comment('pq', '80-q', '80', 'חם')])
  assert.deepEqual(await send({ elsewhere: true }), { private: 1, public: 1, skipped: 0 })
  assert.equal(await on(hot), false)
  assert.ok(await on(all))
  await limit(null)
  // What was queued goes out with the automation off; a new comment gets nothing.
  await ingest([comment('pb', '80-again', '80', 'חם')])
  await drain()
  assert.deepEqual(sent.splice(0).sort(), [
    ['dm', '80-a', 'Hot'],
    ['dm', '80-q', 'Hot'],
    ['public', '80-b'],
  ])

  // An automation that is off stays off: only the people who were missed are answered.
  const two = await check('81')
  const draft = {
    name: 'Cold',
    channel: 'instagram',
    trigger: 'comment',
    media: '81',
    keywords: ['קר'],
    exclusions: [],
    mode: 'phrase',
    reply: 'Cold spring',
    priority: 50,
  }
  const cold = { id: two.id[81], draft, answer: false, ...again }
  await api('run-confirm', { run: two.run, items: [cold] }, 400)
  await api('run-confirm', { run: two.run, items: [{ ...cold, elsewhere: true }] })
  await drain()
  assert.deepEqual(sent.splice(0), [['public', '81-c']])
  const [made] = await sql`select enabled from mychats.rules where media='81'`
  assert.equal(made.enabled, false)

  // A DM that turned 7 days old while it waited becomes the public reply, as another app answers.
  const sea = await rule('Sea', 'גל', '83')
  const three = await check('83')
  const wave = { id: three.id[83], answer: false, stop: sea, elsewhere: true, ...again }
  await limit(new Date(Date.now() + 3600000))
  assert.equal((await api('run-confirm', { run: three.run, items: [wave] })).private, 1)
  await sql`update mychats.events set occurred=now()-interval '8 days' where external='83-e'`
  await limit(null)
  await drain()
  assert.deepEqual(sent.splice(0), [['public', '83-e']])

  // Turned off on the Automations page: what waits is dropped, as before.
  const [now80] = await sql`update mychats.rules set enabled=true where id=${hot.id} returning revision`
  await limit(new Date(Date.now() + 3600000))
  await sql`update mychats.rules set updated=now()-interval '1 day' where id=${hot.id}`
  await ingest([comment('pz', '80-z', '80', 'חם')])
  await api('toggle', { id: hot.id, revision: now80.revision, enabled: false })
  await limit(null)
  await drain()
  assert.deepEqual(sent.splice(0), [])
  const [dropped] = await sql`select status,reason from mychats.events where external='80-z'`
  assert.deepEqual({ ...dropped }, { status: 'skipped', reason: 'Automation turned off' })
  const [{ finishing }] = await sql`select finishing from mychats.rules where id=${hot.id}`
  assert.equal(finishing, false)
})
