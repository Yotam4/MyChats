import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// "Reply publicly too": a comment that gets the private reply also gets one public reply under it,
// picked from the automation's versions. Never twice per person per post, never for a DM.
test('public replies: one per first comment, after the DM, from the listed versions', async (t) => {
  const { sql, request, email, user } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`

  const versions = ['שלחנו לך הודעה בפרטי 📩', 'בדקו את ההודעות 🙂', 'Check your DMs']
  const log = [] // in send order: ['dm', comment] / ['public', comment, text]
  let failPublic = false // or 'deleted' | 'throttle' | 'spam'
  const dmFail = new Map() // comment id -> 'transient' | 'refused'
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    if (String(input) === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const body = JSON.parse(init.body)
      const fail = dmFail.get(body.recipient.comment_id)
      if (fail === 'transient')
        return Response.json(
          { error: { code: 2, is_transient: true, message: 'Try again' } },
          { status: 500 },
        )
      if (fail === 'refused')
        return Response.json({ error: { code: 10, message: 'Not allowed' } }, { status: 400 })
      log.push(['dm', body.recipient.comment_id ?? body.recipient.id])
      return Response.json({ message_id: 'm' + log.length })
    }
    const reply = path.match(/^(.+)\/replies$/)
    if (reply && init.method === 'POST') {
      if (failPublic) {
        const code = { deleted: 100, throttle: 4, spam: 368 }[failPublic]
        return Response.json({ error: { code, message: failPublic } }, { status: 400 })
      }
      log.push(['public', reply[1], JSON.parse(init.body).message])
      return Response.json({ id: 'r' + log.length })
    }
    throw Error('Network access blocked for fixture: ' + url)
  })

  const insert = (name, trigger, keyword, public_replies) =>
    sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,public_replies,updated)
      values('instagram','11',${name},${trigger},${[keyword]},'{}','phrase','הנה המדריך',50,true,${public_replies},now()-interval '1 minute')
      returning id`
  await insert('With public', 'comment', 'מדריך', versions)
  await insert('Without public', 'comment', 'מפה', [])
  await insert('DM rule', 'dm', 'מדריך', versions) // a DM rule can't carry one, even if stored

  let n = 0
  const ev = (person, kind, body, media = '90') => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind,
    external: kind[0] + ++n,
    media: kind === 'comment' ? media : '',
    body,
    time: Date.now(),
  })
  async function run() {
    for (let i = 0; i < 50; i++) {
      await sql`update mychats.events set next_attempt=now()-interval '1 second'
        where status='queued' and next_attempt>now()`
      // Public replies paused by Instagram stay queued on purpose: don't wait for them.
      const [{ c }] = await sql`select count(*)::int as c from mychats.events e, mychats.channels ch
        where e.status='queued' and (e.next_attempt is null or e.next_attempt<=now())
          and ch.channel='instagram' and not (e.action='public' and coalesce(ch.public_throttled_until > now(), false))`
      if (!c) return
      await drain()
    }
    throw Error('queue never emptied')
  }
  const publicFor = (comment) => log.filter((l) => l[0] === 'public' && l[1] === comment)

  // 1. Twelve people comment; each gets the DM, then one public reply from the list.
  const first = Array.from({ length: 12 }, (_, i) => ev('p' + i, 'comment', 'אפשר מדריך?'))
  await ingest(first)
  await run()
  for (const c of first) {
    const pub = publicFor(c.external)
    assert.equal(pub.length, 1, 'one public reply for ' + c.external)
    assert.ok(versions.includes(pub[0][2]), 'text from the list')
    const dmAt = log.findIndex((l) => l[0] === 'dm' && l[1] === c.external)
    const pubAt = log.findIndex((l) => l[0] === 'public' && l[1] === c.external)
    assert.ok(dmAt >= 0 && dmAt < pubAt, 'the DM goes first')
  }

  // 2. The same people comment again on the same post: no DM, no public reply.
  const again = first.slice(0, 4).map((c) => ev(c.person, 'comment', 'מדריך שוב'))
  // 3. A rule with no versions, a DM, an opted-out person, a paused person.
  const plain = ev('q1', 'comment', 'מפה')
  const dm = ev('q2', 'dm', 'מדריך')
  const optedIn = ev('q3', 'comment', 'מדריך', '91')
  const pausedIn = ev('q4', 'comment', 'מדריך', '91')
  await ingest([ev('q3', 'dm', 'עצור'), ev('q4', 'dm', 'נציג')])
  await run()
  const before = log.length
  await ingest([...again, plain, dm, optedIn, pausedIn])
  await run()
  const after = log.slice(before)
  assert.equal(
    after.filter((l) => l[0] === 'public').length,
    0,
    'no public reply: ' + JSON.stringify(after),
  )
  assert.equal(
    after.filter((l) => l[0] === 'dm' && again.some((c) => c.external === l[1])).length,
    0,
    'no second DM',
  )
  assert.equal(after.filter((l) => l[0] === 'dm' && l[1] === plain.external).length, 1, 'plain rule DMs')

  // 4. A failed public reply resolves quietly: it never lands in review, and the DM stands.
  failPublic = 'deleted'
  const lost = ev('z1', 'comment', 'מדריך', '92')
  await ingest([lost])
  await run()
  const [row] = await sql`select status,outcome,review_note from mychats.events
    where external=${lost.external} and kind='public'`
  assert.equal(row.status, 'failed')
  assert.equal(row.outcome, 'resolved')
  assert.match(row.review_note, /^Public reply: /)
  const [{ dms }] = await sql`select count(*)::int as dms from mychats.events
    where external=${lost.external} and kind='comment' and status='accepted'`
  assert.equal(dms, 1)

  // 5. The public reply waits for its DM. A DM that fails for a moment holds it back; a DM
  // that is refused means no public reply ("we sent you a DM" would be untrue).
  failPublic = false
  const slow = ev('z2', 'comment', 'מדריך', '93')
  const refused = ev('z3', 'comment', 'מדריך', '93')
  dmFail.set(slow.external, 'transient')
  dmFail.set(refused.external, 'refused')
  await ingest([slow, refused])
  await drain()
  assert.equal(publicFor(slow.external).length, 0, 'no public reply before its DM')
  dmFail.delete(slow.external)
  await run()
  const dmAt = log.findIndex((l) => l[0] === 'dm' && l[1] === slow.external)
  const pubAt = log.findIndex((l) => l[0] === 'public' && l[1] === slow.external)
  assert.ok(dmAt >= 0 && dmAt < pubAt, 'sent once the DM was accepted')
  assert.equal(publicFor(refused.external).length, 0, 'no public reply without a DM')
  const [dropped] = await sql`select status,outcome from mychats.events
    where external=${refused.external} and kind='public'`
  assert.deepEqual({ ...dropped }, { status: 'skipped', outcome: 'resolved' })

  // 6. Instagram slows public replies down (a throttle, then a spam block): only public replies
  // pause. DMs keep going.
  for (const [mode, hours] of [
    ['throttle', 0],
    ['spam', 1],
  ]) {
    failPublic = mode
    const hit = ev('t-' + mode, 'comment', 'מדריך', '94')
    await ingest([hit])
    await run()
    const [c] =
      await sql`select throttled_until,public_throttled_until from mychats.channels where channel='instagram'`
    assert.equal(c.throttled_until, null, 'DMs are not paused')
    assert.ok(+c.public_throttled_until > Date.now(), 'public replies paused')
    if (hours)
      assert.ok(+c.public_throttled_until > Date.now() + 50 * 60000, 'a spam block pauses for an hour')
    const next = ev('n-' + mode, 'comment', 'מדריך', '94')
    await ingest([next])
    await run()
    assert.ok(
      log.some((l) => l[0] === 'dm' && l[1] === next.external),
      'the DM went out meanwhile',
    )
    assert.equal(publicFor(next.external).length, 0)
    failPublic = false
    await sql`update mychats.channels set public_throttled_until=now()-interval '1 second'`
    await run()
    assert.equal(publicFor(hit.external).length, 1, 'sent after the pause')
    assert.equal(publicFor(next.external).length, 1)
  }

  // A spam block that never lifts: give that reply up after a few tries, quietly.
  failPublic = 'spam'
  const stuck = ev('t-stuck', 'comment', 'מדריך', '95')
  await ingest([stuck])
  for (let i = 0; i < 5; i++) {
    await run()
    await sql`update mychats.channels set public_throttled_until=now()-interval '1 second'`
  }
  const [gaveUp] = await sql`select status,outcome,attempts from mychats.events
    where external=${stuck.external} and kind='public'`
  assert.deepEqual({ ...gaveUp }, { status: 'failed', outcome: 'resolved', attempts: 3 })
  failPublic = false

  // The automation's "got the DM" is people answered (DMs), not public replies too.
  const res = await request('stats-overview', {})
  const [{ id, dms: answered }] =
    await sql`select r.id, count(distinct e.thread)::int as dms from mychats.events e
    join mychats.rules r on r.id=e.rule_id where r.name='With public' and e.status='accepted' and e.action='private'
    group by r.id`
  assert.equal((await res.json()).rules.find((r) => r.id === id).dm, answered)

  // 7. Save API: versions only on comment automations, within Meta's limits.
  const base = {
    name: 'Guide',
    channel: 'instagram',
    trigger: 'comment',
    media: '',
    keywords: ['guide'],
    exclusions: [],
    mode: 'phrase',
    endings: false,
    priority: 50,
    reply: 'Here',
  }
  const save = async (rule) => {
    const res = await request('save', { rule })
    return { status: res.status, body: await res.json() }
  }
  const ok = await save({ ...base, public_replies: ['a', 'b'] })
  assert.equal(ok.status, 200)
  const [savedComment] = await sql`select public_replies from mychats.rules where id=${ok.body.id}`
  assert.deepEqual(savedComment.public_replies, ['a', 'b'])
  const asDm = await save({ ...base, trigger: 'dm', public_replies: ['a'] })
  assert.equal(asDm.status, 200)
  const [savedDm] = await sql`select public_replies from mychats.rules where id=${asDm.body.id}`
  assert.deepEqual(savedDm.public_replies, [], 'stripped for a DM trigger')
  assert.equal((await save({ ...base, public_replies: Array(21).fill('x') })).status, 400)
  assert.equal((await save({ ...base, public_replies: ['x'.repeat(301)] })).status, 400)
  assert.equal((await save({ ...base, public_replies: Array(20).fill('x'.repeat(300)) })).status, 200)
})
