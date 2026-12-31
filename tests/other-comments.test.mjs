import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// "Reply to other comments too": one automation sends its DM to comments with the keywords and
// a public reply to the rest, except questions.
test('other comments: a public reply without a DM, from the same automation', async (t) => {
  const { sql, request, email, user } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const thanks = ['תודה רבה 💙', 'איזה כיף שאתם פה 🏞️']
  const log = []
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    if (String(input) === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const { recipient } = JSON.parse(init.body)
      log.push(['dm', recipient.comment_id ?? recipient.id])
      return Response.json({ message_id: 'm' + log.length })
    }
    const reply = path.match(/^(.+)\/replies$/)
    if (reply && init.method === 'POST') {
      log.push(['public', reply[1], JSON.parse(init.body).message])
      return Response.json({ id: 'r' + log.length })
    }
    throw Error('Network access blocked for fixture: ' + url)
  })
  const call = async (action, body) => {
    const res = await request(action, body)
    return { status: res.status, body: await res.json() }
  }
  const base = {
    name: 'ים אל ים',
    channel: 'instagram',
    trigger: 'comment',
    media: '90',
    keywords: ['אל המעיין', 'מעיין'],
    exclusions: ['ספאם'],
    mode: 'phrase',
    endings: true,
    priority: 50,
    reply: 'הנה המסלול',
    steps: null,
    public_replies: ['אצלך בפרטי 🏞️'],
    other_replies: thanks,
  }
  const stored = async (id) =>
    (await sql`select other_replies,draft from mychats.rules where id=${id}`)[0]

  // 1. Kept only next to a DM for the keywords, and never too long.
  assert.equal((await call('save', { rule: { ...base, other_replies: ['א'.repeat(301)] } })).status, 400)
  for (const change of [{ mode: 'any', keywords: [] }, { reply: '' }]) {
    const odd = await call('save', { rule: { ...base, ...change } })
    assert.deepEqual((await stored(odd.body.id)).other_replies, [])
  }
  // 2. Turned on for a live automation: a draft first, then published.
  let saved = await call('save', { rule: { ...base, other_replies: undefined } })
  const id = saved.body.id
  assert.equal((await call('toggle', { ...saved.body, enabled: true })).status, 200)
  await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${id}`
  let n = 0
  const ev = (person, body, more = {}) => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind: 'comment',
    external: 'c' + ++n,
    media: '90',
    body,
    time: Date.now(),
    ...more,
  })
  const send = async (...list) => {
    const from = log.length
    await ingest(list)
    for (let i = 0; i < 5; i++) await drain()
    return log.slice(from)
  }
  const kinds = (sent) => sent.map((l) => l.slice(0, 2))
  const row = async (e) =>
    (
      await sql`select status,reason,outcome,action,step from mychats.events where external=${e.external} and kind='comment'`
    )[0]
  assert.deepEqual(await send(ev('z', 'מלכים')), [], 'off: nothing')
  const [{ revision }] = await sql`select revision from mychats.rules where id=${id}`
  saved = await call('save', { rule: { ...base, id, revision } })
  assert.deepEqual((await stored(id)).draft.other_replies, thanks)
  assert.deepEqual(await send(ev('z', 'מלכים')), [], 'a draft answers nobody')
  assert.equal((await call('publish', saved.body)).status, 200)
  assert.deepEqual((await stored(id)).other_replies, thanks)

  // 3. No keyword: the public reply only. The keyword: the DM and its own public reply.
  const first = ev('a', 'מלכים')
  const got = await send(first)
  assert.deepEqual(kinds(got), [['public', first.external]])
  assert.ok(thanks.includes(got[0][2]))
  assert.equal((await row(first)).step, 'other')
  const asked = ev('b', 'אל המעיין')
  assert.deepEqual(await send(asked), [
    ['dm', asked.external],
    ['public', asked.external, 'אצלך בפרטי 🏞️'],
  ])
  assert.equal((await send(ev('c', '🔥'))).length, 1, 'an emoji is a comment too')

  // 4. One public reply per person, but the DM still comes when they write the word.
  assert.deepEqual(await send(ev('a', 'חולה')), [])
  const later = ev('a', 'מעיין')
  assert.deepEqual(await send(later), [['dm', later.external]])
  assert.deepEqual(await send(ev('b', 'תודה')), [])

  // 5. Questions are left for the owner, in either direction of the mark.
  for (const body of ['כמה ימים זה לוקח?', 'متى؟']) {
    const q = ev('q' + n, body)
    assert.deepEqual(await send(q), [])
    assert.equal((await row(q)).reason, 'A question, left for you')
  }
  // A question with the word still gets the DM.
  assert.equal((await send(ev('d', 'אפשר מעיין?')))[0][0], 'dm')

  // 6. Nothing for a blocked word, another post, a reply under a comment, or someone who opted out.
  assert.deepEqual(await send(ev('e', 'ספאם')), [])
  assert.deepEqual(await send(ev('e', 'יפה', { media: '91' })), [])
  assert.deepEqual(await send(ev('e', 'יפה', { parent: 'x1' })), [])
  await send(ev('f', 'עצור', { kind: 'dm', media: '' }))
  assert.deepEqual(await send(ev('f', 'יפה')), [])

  // 7. Stats: the others are not people who asked for the DM.
  const [mine] = (await call('stats-overview', {})).body.rules.filter((r) => r.id === id)
  assert.deepEqual(mine, { id, commented: 3, dm: 3, replied: 3, clicked: 0, others: 2 })
  const { body: stats } = await call('stats', { id, range: '30' })
  assert.deepEqual([stats.commented, stats.dm, stats.public, stats.others], [3, 3, 2, 2])
  assert.deepEqual(stats.skipped, [])

  // 8. Another automation that catches the comment goes first.
  await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,updated)
    values('instagram','11','All','comment',${['מפה']},'{}','phrase','המפה',50,true,now()-interval '1 minute')`
  const map = ev('g', 'מפה')
  assert.deepEqual(await send(map), [['dm', map.external]])

  // A post with its own automation goes by that one: the switch on one for all posts stays out.
  await sql`update mychats.rules set other_replies=${thanks},exclusions=${['מחיר']} where name='All'`
  assert.equal((await send(ev('i', 'יפה', { media: '95' }))).length, 1)
  assert.deepEqual(await send(ev('i', 'מחיר', { media: '96' })), [])
  await sql`update mychats.rules set other_replies='{}' where id=${id}`
  assert.deepEqual(await send(ev('i', 'יפה')), [])
  assert.deepEqual(await send(ev('j', 'ספאם')), [])
  await sql`update mychats.rules set other_replies=${thanks} where id=${id}`

  // 9. Switched off while one waits (Instagram slowed public replies down): it does not go out.
  await sql`update mychats.channels set public_throttled_until=now()+interval '1 hour' where channel='instagram'`
  const held = ev('h', 'יפה')
  assert.deepEqual(await send(held), [])
  await sql`update mychats.rules set other_replies='{}' where id=${id}`
  await sql`update mychats.channels set public_throttled_until=null where channel='instagram'`
  assert.deepEqual(await send(), [])
  const off = await row(held)
  assert.deepEqual([off.status, off.outcome], ['skipped', 'resolved'])
})
