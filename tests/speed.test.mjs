import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// A tap is answered at once: a follower gets the link in the first pass. Only a "not yet"
// after "I followed" waits, once, for Instagram to show a new follow.
test('speed: follow checks answer at once, "not yet" is checked again once', async (t) => {
  const { sql } = await start(t)
  const { drain, drainSoon, ingest, saveSecret, GATE_WAIT, RECHECK } =
    await import('../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const steps = {
    open: { text: 'Tap for the map', button: 'Send it' },
    gate: { text: 'Follow us, then tap', button: 'I followed', again: 'Not yet!' },
    final: { links: [] },
  }
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Map','comment','{map}','{}','phrase','Here is the map',50,true,${sql.json(steps)},now()-interval '1 minute')
    returning id`
  const followers = new Set()
  const byComment = new Map()
  const got = new Map()
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const body = JSON.parse(init.body)
      const person = body.recipient.comment_id
        ? byComment.get(body.recipient.comment_id)
        : body.recipient.id
      const text = body.message.text ?? body.message.attachment.payload.text
      got.set(person, [...(got.get(person) ?? []), text])
      return Response.json({ message_id: 'm' + Math.random() })
    }
    if (url.searchParams.get('fields') === 'is_user_follow_business')
      return Response.json({ is_user_follow_business: followers.has(path) })
    throw Error('Network access blocked for fixture: ' + url)
  })
  let n = 0
  const ev = (person, kind, body, extra = {}) => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind,
    external: kind[0] + ++n,
    media: kind === 'comment' ? '90' : '',
    body,
    time: Date.now(),
    ...extra,
  })
  const tap = (p, payload) => ev(p, 'tap', '', { payload: payload + ':' + rule.id })
  // Everyone comments and opens; three already follow, one follows during the wait, one never does.
  const people = ['f1', 'f2', 'f3', 'late', 'never', 'quick']
  for (const p of ['f1', 'f2', 'f3']) followers.add(p)
  const comments = people.map((p) => {
    const e = ev(p, 'comment', 'map please')
    byComment.set(e.external, p)
    return e
  })
  await ingest(comments)
  await drain()
  await ingest(people.map((p) => tap(p, 'mc:open')))
  // One pass, no waiting: followers already have the final message; the others the follow message.
  const started = Date.now()
  await drain()
  for (const p of ['f1', 'f2', 'f3']) assert.equal(got.get(p).at(-1), 'Here is the map', p)
  for (const p of ['late', 'never', 'quick']) assert.equal(got.get(p).at(-1), 'Follow us, then tap', p)
  assert.ok(Date.now() - started < GATE_WAIT, 'answered without the old wait')

  // The usual case: they follow, tap "I followed", and get the link in the same pass.
  followers.add('quick')
  await ingest([tap('quick', 'mc:followed')])
  const tapped = Date.now()
  await drain()
  assert.equal(got.get('quick').at(-1), 'Here is the map')
  assert.ok(Date.now() - tapped < GATE_WAIT, 'no wait for a follower')

  // "I followed" from two who don't follow yet: nothing is said at once; one check again later.
  await ingest([tap('late', 'mc:followed'), tap('never', 'mc:followed')])
  await drain()
  assert.equal(got.get('late').length, 2, 'no "not yet" before the second look')
  const waiting = await sql`select reason,next_attempt from mychats.events
    where kind='tap' and step='gate' and status='queued'`
  assert.equal(waiting.length, 2)
  for (const w of waiting) {
    assert.equal(w.reason, RECHECK)
    assert.ok(+w.next_attempt > Date.now() + GATE_WAIT - 2000, 'checked again after the wait')
  }
  // The worker that took the tap stays for the second look ('late' follows meanwhile).
  setTimeout(() => followers.add('late'), 1000)
  const looked = Date.now()
  await drainSoon()
  assert.ok(Date.now() - looked < GATE_WAIT + 3000, 'answered right after the second look')
  assert.equal(got.get('late').at(-1), 'Here is the map', 'followed meanwhile: the link')
  assert.equal(got.get('never').at(-1), 'Not yet!', 'still not following: "not yet", once')
  assert.equal(got.get('never').filter((m) => m === 'Not yet!').length, 1)
  const [{ queued }] = await sql`select count(*)::int as queued from mychats.events
    where kind='tap' and status='queued'`
  assert.equal(queued, 0, 'checked again only once')
})
