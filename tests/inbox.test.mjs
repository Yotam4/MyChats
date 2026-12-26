import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { start } from './fixture.mjs'

// Who waits for an answer, and what a reply by hand stops: only DMs typed while chatting.
test('inbox: who waits, and automations after a reply by hand', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const sends = []
  let refuse = false
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    if (String(input) === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (url.pathname.endsWith('/11/messages')) {
      if (refuse) return Response.json({ error: { code: 100, message: 'no' } }, { status: 400 })
      sends.push(JSON.parse(init.body))
      return Response.json({ message_id: 'm' + sends.length })
    }
    throw Error('Network access blocked for fixture: ' + url)
  })
  const api = async (action, body) => {
    const res = await request(action, body)
    const answer = await res.json()
    assert.equal(res.status, 200, action + ': ' + JSON.stringify(answer))
    return answer
  }
  const settle = async () => {
    await Promise.allSettled(pending.splice(0))
    await drain()
  }
  const nudge = { text: 'Still looking?', after: 60 }
  const link = [{ label: 'Map', url: 'https://example.com/map' }]
  const [moon] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,updated,steps)
    values('instagram','11','Moon','comment',${['moon']},'{}','phrase','Here',50,true,now()-interval '1 hour',
      ${sql.json({ open: null, gate: null, final: { links: link, nudge } })}) returning id`
  await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,updated)
    values('instagram','11','Prices','dm',${['prices']},'{}','phrase','The prices',50,true,now()-interval '1 hour')`
  let n = 0
  const ev = (person, kind, body, media = '') => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind,
    external: 'x' + ++n,
    media,
    body,
    time: Date.now(),
  })
  const one = async (person) => (await api('workspace')).threads.find((x) => x.label === 'u' + person)
  const last = async (person) =>
    (
      await sql`select e.* from mychats.events e join mychats.threads t on t.id=e.thread
        where t.person=${person} order by e.created desc,e.id desc limit 1`
    )[0]

  // 1. A question nobody answered waits; one an automation answered, a comment and STOP don't.
  await ingest([
    ev('1', 'dm', 'Open on Saturday?'),
    ev('2', 'dm', 'prices'),
    ev('3', 'comment', 'nice', '90'),
  ])
  await ingest([ev('4', 'dm', 'STOP')])
  await settle()
  assert.ok((await one('1')).asked)
  assert.deepEqual((await one('1')).last.body, 'Open on Saturday?')
  for (const p of ['2', '3', '4']) assert.equal((await one(p)).asked, null, p)
  assert.equal((await api('workspace', { summary: true })).waiting, 1)

  // 2. "No answer needed" takes them off, undo brings them back, a new message too.
  const before = await one('1')
  await api('handled', { id: before.id, at: before.asked })
  assert.equal((await one('1')).asked, null)
  await api('handled', { id: before.id, at: before.handled })
  assert.equal((await one('1')).asked, before.asked)
  await api('handled', { id: before.id, at: before.asked })
  await new Promise((r) => setTimeout(r, 5))
  await ingest([ev('1', 'dm', 'Hello?')])
  assert.ok((await one('1')).asked > before.asked)

  // 3. A reply answers what was on screen. What came after it still waits.
  const seen = (await one('1')).asked
  await new Promise((r) => setTimeout(r, 5))
  await ingest([ev('1', 'dm', 'With a dog too?')])
  const reply = (extra) =>
    api('manual', { id: before.id, reply: 'Yes', request: randomUUID(), ...extra })
  await reply({ seen })
  await settle()
  const now = await one('1')
  assert.ok(now.asked, 'the newer question still waits')
  assert.equal(now.paused, false)
  const left = Date.parse(now.quiet_until) - Date.now()
  assert.ok(left > 28 * 60000 && left <= 30 * 60000)
  await reply({ seen: now.asked })
  await settle()
  assert.equal((await one('1')).asked, null)

  // 4. While chatting: a typed keyword is theirs to answer, a comment still gets its DM.
  await ingest([ev('1', 'dm', 'and prices?')])
  assert.equal((await last('1')).reason, 'You were chatting')
  assert.ok((await one('1')).asked)
  const count = sends.length
  await ingest([ev('1', 'comment', 'moon', '91')])
  await settle()
  assert.equal(sends.length, count + 1)
  // The nudge that is due while chatting is dropped.
  await sql`insert into mychats.events(thread,kind,external,body,occurred,rule_id,reply,status,step,lane)
    values(${before.id},'followup','f1','',now(),${moon.id},'Still looking?','queued','nudge',2)`
  await settle()
  assert.equal(
    (await sql`select reason from mychats.events where external='f1'`)[0].reason,
    'You were chatting',
  )

  // 5. Half an hour later the word is answered again, with nothing to resume.
  await sql`update mychats.threads set quiet_until=now()-interval '1 second' where id=${before.id}`
  await ingest([ev('1', 'dm', 'prices')])
  assert.equal((await last('1')).status, 'queued')
  await settle()
  // Off by hand is off until turned on.
  await api('pause', { id: before.id, paused: true })
  await ingest([ev('1', 'comment', 'moon', '92')])
  assert.equal((await last('1')).reason, 'Human takeover')
  await api('pause', { id: before.id, paused: false })
  assert.equal((await one('1')).quiet_until, null)

  // 6. A reply that did not go out puts them back; sending again takes them off.
  await api('handled', { id: before.id, at: new Date().toISOString() })
  refuse = true
  await reply({ seen: (await one('1')).last_dm })
  await settle()
  const failed = await one('1')
  assert.equal((await last('1')).status, 'failed')
  assert.ok(failed.asked)
  refuse = false
  await reply({ seen: failed.asked })
  await settle()
  assert.equal((await one('1')).asked, null)

  // 7. Past 24 hours no reply is possible: they don't wait any more.
  await ingest([ev('5', 'dm', 'Hi')])
  assert.ok((await one('5')).asked)
  await sql`update mychats.threads set last_dm=now()-interval '24 hours' where person='5'`
  assert.equal((await one('5')).asked, null)

  // 8. A DM still in the queue when the owner answers it does not go out as well.
  await ingest([ev('7', 'dm', 'prices')])
  const seven = await one('7')
  const had = sends.length
  await api('manual', { id: seven.id, reply: 'It costs 5', request: randomUUID(), seen: seven.last_dm })
  await settle()
  assert.deepEqual(
    sends.slice(had).map((s) => s.message.text),
    ['It costs 5'],
  )
  assert.equal((await one('7')).asked, null)
  assert.equal(
    (await sql`select outcome from mychats.events where thread=${seven.id} and body='prices'`)[0]
      .outcome,
    'resolved',
  )
  // "No answer needed" is no answer: what an automation has in the queue still goes out.
  await ingest([ev('9', 'dm', 'hello there'), ev('9', 'dm', 'prices')])
  const nine = await one('9')
  await api('handled', { id: nine.id, at: nine.last_dm })
  await settle()
  assert.equal(
    (await sql`select status from mychats.events where thread=${nine.id} and body='prices'`)[0].status,
    'accepted',
  )
  // A typed button title goes on, like the tap it stands for.
  await ingest([ev('10', 'dm', 'I followed')])
  const ten = await one('10')
  await sql`insert into mychats.flows(thread,rule_id,stage) values(${ten.id},${moon.id},'done')`
  await sql`update mychats.events set status='queued',reason=null,step='final',reply='The link',rule_id=${moon.id} where thread=${ten.id}`
  await api('manual', { id: ten.id, reply: 'Thanks', request: randomUUID(), seen: ten.last_dm })
  await settle()
  assert.equal(
    (await sql`select status from mychats.events where thread=${ten.id} and kind='dm'`)[0].status,
    'accepted',
  )
  // A DM Instagram refused: the list must not say it was answered.
  refuse = true
  await ingest([ev('8', 'comment', 'moon', '93')])
  await settle()
  refuse = false
  assert.equal((await one('8')).last.status, 'failed')
  // The times of a chat come back exact: "seen" covers the reply that failed.
  const { events: chat } = await api('thread', { id: before.id })
  const [exact] =
    await sql`select occurred::text as at from mychats.events where id=${chat.find((e) => e.kind === 'manual').id}`
  assert.equal(
    chat.find((e) => e.kind === 'manual').occurred.split('.')[1],
    exact.at.split('.')[1] + ':00',
  )

  // 9. Someone waiting is listed behind 600 newer messages, and their chat opens in full.
  await ingest([ev('6', 'dm', 'Anyone there?')])
  await sql`update mychats.threads set updated=now()-interval '3 hours' where person='6'`
  await sql`insert into mychats.threads(channel,account,person,destination,label)
    select 'instagram','11','b'||i,'b'||i,'b'||i from generate_series(1,600) i`
  await sql`insert into mychats.events(thread,external,kind,media,body,occurred,status,created)
    select id,'b'||person,'comment','90','nice',now(),'skipped',now()+interval '1 second' from mychats.threads where person like 'b%'`
  const old = await one('6')
  assert.ok(old?.asked)
  assert.equal(old.last.body, 'Anyone there?')
  const { events } = await api('thread', { id: old.id })
  assert.deepEqual(
    events.map((e) => e.body),
    ['Anyone there?'],
  )
})
