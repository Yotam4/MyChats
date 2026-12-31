import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// A real follower whose follow Instagram is slow to show: checked again by itself after a
// "not yet", and the link on the third tap at the latest. And replies under a comment.
test('recheck: a slow follow still gets the link, once, and replies get nothing', async (t) => {
  const { sql } = await start(t)
  const { drain, drainSoon, ingest, saveSecret, sweepStalled } =
    await import('../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const steps = {
    open: { text: 'לחצו ואשלח', button: 'שלחו לי' },
    gate: { text: 'עקבו ולחצו', button: 'עקבתי ✅', again: 'עוד לא רואים' },
    final: { links: [{ label: 'למפה', url: 'https://example.com/map' }] },
  }
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Springs','comment','{חם}','{}','phrase','הנה המפה',50,true,${sql.json(steps)},now()-interval '1 minute')
    returning id`
  const answers = new Map() // person -> true | false | an error code | 'slow'
  const reads = new Map()
  const byComment = new Map()
  const got = new Map()
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const { recipient, message } = JSON.parse(init.body)
      const person = byComment.get(recipient.comment_id) ?? recipient.id
      const p = message.attachment.payload
      got.set(person, [...(got.get(person) ?? []), p.buttons[0].url ? 'link' : p.text])
      return Response.json({ message_id: 'm' + Math.random() })
    }
    if (url.searchParams.get('fields') === 'is_user_follow_business') {
      reads.set(path, (reads.get(path) ?? 0) + 1)
      const a = answers.get(path) ?? false
      if (typeof a === 'function') return await a()
      if (a === 'network') throw new TypeError('fetch failed')
      if (typeof a === 'boolean') return Response.json({ is_user_follow_business: a })
      return Response.json({ error: { code: a, error_subcode: 33 } }, { status: 400 })
    }
    throw Error('Network access blocked for fixture: ' + url)
  })
  let n = 0
  const ev = (person, kind, extra = {}) => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind,
    external: kind[0] + ++n,
    media: kind === 'comment' ? '90' : '',
    body: kind === 'comment' ? 'חם' : '',
    time: Date.now(),
    ...extra,
  })
  // Everything but the rechecks, which wait for `pass`.
  const run = async () => {
    for (let i = 0; i < 20; i++) {
      await sql`update mychats.events set next_attempt=now() where status='queued' and kind<>'followup'`
      const [{ c }] =
        await sql`select count(*)::int as c from mychats.events where status='queued' and kind<>'followup'`
      if (!c) return
      await drain()
    }
    throw Error('queue never emptied')
  }
  const comment = async (p) => {
    const e = ev(p, 'comment')
    byComment.set(e.external, p)
    await ingest([e])
    await run()
  }
  const tap = async (p, what) => {
    await ingest([ev(p, 'tap', { payload: 'mc:' + what + ':' + rule.id })])
    await run()
  }
  const told = async (p) => {
    await comment(p)
    await tap(p, 'open')
    await tap(p, 'followed')
  }
  const recheck = async (p) => {
    const rows =
      await sql`select e.*,extract(epoch from e.next_attempt-now())/60 as mins from mychats.events e
      join mychats.threads t on t.id=e.thread where t.person=${p} and e.kind='followup' order by e.created`
    assert.ok(rows.length <= 1, 'one recheck a run')
    return rows[0]
  }
  // `mins` pass since their last "not yet", and the recheck is due.
  const pass = async (p, mins) => {
    await sql`update mychats.flows f set updated=now()-${mins + ' minutes'}::interval from mychats.threads t
      where t.id=f.thread and t.person=${p}`
    await sql`update mychats.events e set next_attempt=now() from mychats.threads t
      where t.id=e.thread and t.person=${p} and e.kind='followup' and e.status='queued'`
    await drain()
  }
  const ASKED = ['לחצו ואשלח', 'עקבו ולחצו', 'עוד לא רואים']

  // 1. Instagram shows the follow after a while: the link goes out by itself, once.
  await told('1')
  assert.deepEqual(got.get('1'), ASKED)
  assert.ok(Math.abs((await recheck('1')).mins - 1.15) < 0.3, 'first look a minute later')
  await pass('1', 1)
  assert.deepEqual(got.get('1'), ASKED, 'still no: nothing is said')
  assert.ok(Math.abs((await recheck('1')).mins - 1.15) < 0.3)
  await pass('1', 20)
  assert.ok(Math.abs((await recheck('1')).mins - 22.5) < 2.7, 'looks get rarer')
  answers.set('1', true)
  await pass('1', 40)
  assert.deepEqual(got.get('1'), [...ASKED, 'link'])
  assert.deepEqual([(await recheck('1')).status, (await recheck('1')).step], ['accepted', 'final'])
  await tap('1', 'followed')
  await pass('1', 60)
  assert.deepEqual(got.get('1'), [...ASKED, 'link'], 'never twice')

  // 2. Never follows: it gives up quietly after 6 hours. Another tap starts it again.
  await told('2')
  await pass('2', 5 * 60)
  assert.ok(Math.abs((await recheck('2')).mins - 67.5) < 7.7, 'an hour apart at most')
  await pass('2', 6 * 60 + 1)
  let r = await recheck('2')
  assert.deepEqual([r.status, r.reason, r.outcome], ['skipped', 'Still not following', 'resolved'])
  await tap('2', 'followed')
  assert.equal((await recheck('2')).status, 'queued')
  // The third tap: the link, though Instagram still says no. It isn't even asked.
  const asked = reads.get('2')
  await tap('2', 'followed')
  assert.deepEqual(got.get('2'), [...ASKED, 'עוד לא רואים', 'link'])
  assert.equal(reads.get('2'), asked)
  await pass('2', 10)
  assert.equal((await recheck('2')).reason, 'Already got the link')
  assert.equal(got.get('2').length, 5)

  // 3. What Instagram said is kept: a "no" and an error are told apart.
  answers.set('3', 100)
  await told('3')
  const notes = async (p) =>
    (
      await sql`select e.review_note from mychats.events e join mychats.threads t on t.id=e.thread
        where t.person=${p} and e.step='again' order by e.created`
    ).map((e) => e.review_note)
  assert.deepEqual(await notes('3'), ['Follow check: Instagram error 100/33'])
  assert.deepEqual(await notes('1'), ['Follow check: Instagram said not following'])
  answers.set('3', 'network')
  await pass('3', 3)
  assert.equal((await recheck('3')).status, 'queued', 'no answer: looks again later')
  answers.set('3', 100)
  await pass('3', 400)
  assert.match((await recheck('3')).review_note, /error 100\/33/)

  // 4. Someone the old limit of 5 taps had silenced: their next tap gets the link.
  await told('4')
  await sql`update mychats.flows f set stage='quiet',taps=5 from mychats.threads t where t.id=f.thread and t.person='4'`
  await tap('4', 'followed')
  assert.equal(got.get('4').at(-1), 'link')

  // 5. A tap while a recheck is being made is still answered.
  await told('5')
  await sql`update mychats.events e set status='sending',claimed=now()-interval '1 minute' from mychats.threads t
    where t.id=e.thread and t.person='5' and e.kind='followup'`
  answers.set('5', true)
  await tap('5', 'followed')
  assert.equal(got.get('5').at(-1), 'link')
  // A recheck whose worker stopped goes on.
  await told('6')
  await sql`update mychats.events e set status='sending',claimed=now()-interval '3 minutes' from mychats.threads t
    where t.id=e.thread and t.person='6' and e.kind='followup'`
  await sweepStalled()
  assert.equal((await recheck('6')).status, 'queued')

  // 6. Nothing after they opted out, or once they started over with a new comment.
  answers.set('6', true)
  await ingest([ev('6', 'dm', { body: 'STOP' })])
  await pass('6', 5)
  assert.equal((await recheck('6')).status, 'skipped')
  await told('7')
  answers.set('7', true)
  const again = ev('7', 'comment', { media: '91' })
  byComment.set(again.external, '7')
  await ingest([again])
  await run()
  await sql`update mychats.events set next_attempt=now() where kind='followup' and status='queued'`
  await drain()
  assert.deepEqual(got.get('7'), [...ASKED, ASKED[0]])
  assert.equal((await recheck('7')).reason, 'Steps started over')

  // 7. The owner answered them in the chat meanwhile: the link they asked for still comes.
  await told('8')
  await sql`update mychats.threads set quiet_until=now()+interval '5 minutes' where person='8'`
  answers.set('8', true)
  await pass('8', 2)
  assert.equal(got.get('8').at(-1), 'link')

  // 8. They comment again while Instagram is being asked: one link, from the new steps.
  await told('a')
  answers.set('a', async () => {
    const e = ev('a', 'comment', { media: '93' })
    byComment.set(e.external, 'a')
    await ingest([e])
    return Response.json({ is_user_follow_business: true })
  })
  await pass('a', 2)
  answers.set('a', true)
  await run()
  await tap('a', 'open')
  assert.deepEqual(got.get('a'), [...ASKED, ASKED[0], 'link'])

  // 9. Meta asks to slow down on a recheck: only rechecks wait, live replies go on.
  await told('b')
  await told('c')
  answers.set('b', () => Response.json({ error: { code: 4 } }, { status: 400 }))
  await pass('b', 2)
  assert.ok((await recheck('b')).mins > 14)
  assert.ok((await recheck('c')).mins > 14)
  assert.deepEqual((await recheck('b')).status, 'queued')
  await comment('d')
  assert.deepEqual(got.get('d'), [ASKED[0]])
  // A tap that has to wait behind a recheck in flight does not keep the database busy.
  await sql`update mychats.events e set status='sending',claimed=now() from mychats.threads t
    where t.id=e.thread and t.person='c' and e.kind='followup'`
  await ingest([ev('c', 'tap', { payload: 'mc:followed:' + rule.id })])
  const before = Date.now()
  setTimeout(
    () => sql`update mychats.events set status='queued' where status='sending'`.then(() => {}),
    1500,
  )
  answers.set('c', true)
  await drainSoon()
  assert.equal(got.get('c').at(-1), 'link')
  assert.ok(Date.now() - before < 5000)

  // 10. The access was revoked: the owner is told, though nothing was being sent.
  answers.set('b', () => Response.json({ error: { code: 190 } }, { status: 401 }))
  await pass('b', 3)
  const [{ issue }] = await sql`select issue from mychats.channels where channel='instagram'`
  assert.match(issue, /Reconnect/)
  await sql`update mychats.channels set issue=null where channel='instagram'`

  // 11. A reply under a comment, keyword or not, gets nothing and leaves no trace.
  await ingest([ev('9', 'comment', { parent: 'c1' }), ev('1', 'comment', { parent: 'c1', media: '92' })])
  await drain()
  assert.equal(got.get('9'), undefined)
  assert.equal((await sql`select 1 from mychats.threads where person='9'`).length, 0)
  assert.equal((await sql`select 1 from mychats.events where media='92'`).length, 0)
})
