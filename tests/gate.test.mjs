import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// A Reel with a follow-gated automation and 300 commenters:
// 180 already follow, 70 follow after one or two taps (20 of them type "עקבתי"),
// 30 never follow and keep tapping, 10 opted out, 10 hit the cap and come back on another Reel.
test('follow gate: 300 commenters, one link each, on the third tap at the latest', async (t) => {
  const { sql, pending } = await start(t)
  const { drain, ingest, saveSecret, GATE_TAPS } = await import('../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const steps = {
    open: { text: 'היי! לחצו למטה ואשלח לכם את המדריך', button: 'שלחו לי את המדריך' },
    gate: {
      text: 'המדריך מיועד לעוקבים שלנו. עקבו אחרי @ela.maayan ולחצו כאן',
      button: 'עקבתי ✓',
      again: 'עוד לא רואים את המעקב. עקבו ונסו שוב',
    },
    final: { links: [{ label: 'למדריך', url: 'https://example.com/guide' }] },
  }
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Spring guide','comment','{מדריך,link}','{}','phrase','הנה המדריך',50,true,${sql.json(steps)},now()-interval '1 minute')
    returning id`
  const OPEN = 'mc:open:' + rule.id
  const FOLLOWED = 'mc:followed:' + rule.id

  const followers = new Set()
  const blocked = new Set()
  const byComment = new Map()
  const sent = new Map() // person -> list of kinds
  let profileReads = 0
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const body = JSON.parse(init.body)
      const person = body.recipient.comment_id
        ? byComment.get(body.recipient.comment_id)
        : body.recipient.id
      const p = body.message.attachment?.payload
      const kind = !p
        ? 'text'
        : p.buttons[0].payload === OPEN
          ? 'opening'
          : p.buttons[0].payload === FOLLOWED
            ? p.text === steps.gate.text
              ? 'follow'
              : 'again'
            : p.buttons[0].url
              ? 'link'
              : '?'
      if (!sent.has(person)) sent.set(person, [])
      sent.get(person).push(kind)
      return Response.json({ message_id: 'm' + Math.random() })
    }
    if (url.searchParams.get('fields') === 'is_user_follow_business') {
      profileReads++
      if (blocked.has(path))
        return Response.json(
          { error: { code: 230, message: 'User consent is required to access user profile' } },
          { status: 400 },
        )
      return Response.json({ is_user_follow_business: followers.has(path) })
    }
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
    media: '',
    body,
    time: Date.now(),
    ...extra,
  })
  const comment = (p, media = '90') => {
    const e = ev(p, 'comment', 'מדריך בבקשה', { media })
    byComment.set(e.external, p)
    return e
  }
  const tapOpen = (p) => ev(p, 'tap', steps.open.button, { payload: OPEN })
  const tapFollowed = (p) => ev(p, 'tap', steps.gate.button, { payload: FOLLOWED })
  const typed = (p) => ev(p, 'dm', 'עקבתי')
  // Run everything due, follow checks included (they wait 5 s after a tap).
  async function run() {
    for (let i = 0; i < 200; i++) {
      await sql`update mychats.events set next_attempt=now()-interval '1 second'
        where status='queued' and kind<>'followup' and next_attempt>now()`
      const [{ c }] = await sql`select count(*)::int as c from mychats.events
        where status='queued' and kind<>'followup'`
      if (!c) return
      await drain()
    }
    throw Error('queue never emptied')
  }
  const ids = (from, count) => Array.from({ length: count }, (_, i) => String(from + i))
  const already = ids(1000, 180)
  const oneTap = ids(2000, 35)
  const twoTaps = ids(3000, 35)
  const never = ids(4000, 30)
  const optedOut = ids(5000, 10)
  const restart = ids(6000, 10)
  already.forEach((p) => followers.add(p))

  // Opted-out people said STOP before commenting.
  await ingest(optedOut.map((p) => ev(p, 'dm', 'STOP')))
  // 300 comments within a few minutes.
  const everyone = [...already, ...oneTap, ...twoTaps, ...never, ...optedOut, ...restart]
  await ingest(everyone.map((p) => comment(p)))
  await run()
  // Everyone taps the opening message; 20 followers double-tap it in the same second.
  const doubles = already.slice(0, 20)
  await ingest([...everyone.filter((p) => !optedOut.includes(p)).map(tapOpen), ...doubles.map(tapOpen)])
  await run()
  // They follow, then tap "I followed" (20 type it instead).
  oneTap.forEach((p) => followers.add(p))
  await ingest([
    ...oneTap.slice(0, 20).map(typed),
    ...oneTap.slice(20).map(tapFollowed),
    ...twoTaps.map(tapFollowed),
    ...never.map(tapFollowed),
    ...restart.map(tapFollowed),
  ])
  await run()
  // The second group follows only after the "not yet" message.
  twoTaps.forEach((p) => followers.add(p))
  await ingest([...twoTaps.map(tapFollowed), ...never.map(tapFollowed), ...restart.map(tapFollowed)])
  await run()
  // The rest keep tapping without following: 7 taps in all, one tap at a time.
  for (let i = 0; i < 5; i++) {
    await ingest([...never.map(tapFollowed), ...restart.map(tapFollowed)])
    await run()
  }

  // The restart group comments on another Reel, follows, and taps through again.
  await ingest(restart.map((p) => comment(p, '91')))
  await run()
  const [flowAfterComment] =
    await sql`select stage,taps from mychats.flows f join mychats.threads t on t.id=f.thread where t.person=${restart[0]}`
  assert.deepEqual(flowAfterComment, { stage: 'opened', taps: 0 })
  restart.forEach((p) => followers.add(p))
  await ingest(restart.map(tapOpen))
  await run()

  const count = (p, kind) => (sent.get(p) ?? []).filter((k) => k === kind).length
  const reasons = async (people, reason) =>
    (
      await sql`select count(*)::int as c from mychats.events e join mychats.threads t on t.id=e.thread
        where t.person = any(${people}::text[]) and e.reason=${reason}`
    )[0].c
  const table = []
  const row = (group, people) =>
    table.push({
      group,
      people: people.length,
      openings: people.reduce((a, p) => a + count(p, 'opening'), 0),
      follow: people.reduce((a, p) => a + count(p, 'follow'), 0),
      again: people.reduce((a, p) => a + count(p, 'again'), 0),
      links: people.reduce((a, p) => a + count(p, 'link'), 0),
    })
  row('already follow', already)
  row('follow after 1 tap', oneTap)
  row('follow after 2 taps', twoTaps)
  row('never follow', never)
  row('opted out', optedOut)
  row('third tap, then new comment', restart)

  // Followers: one opening, one link, never a follow message.
  for (const p of already) {
    assert.equal(count(p, 'opening'), 1, p)
    assert.equal(count(p, 'link'), 1, p)
    assert.equal(count(p, 'follow') + count(p, 'again'), 0, p)
  }
  assert.equal(await reasons(doubles, 'Already checking'), 20)
  for (const p of oneTap) assert.deepEqual(sent.get(p), ['opening', 'follow', 'link'], p)
  for (const p of twoTaps) assert.deepEqual(sent.get(p), ['opening', 'follow', 'again', 'link'], p)
  // Never: the follow message, "not yet" twice, and the link on the third tap. Then silence.
  for (const p of never) {
    assert.deepEqual(
      sent.get(p),
      ['opening', 'follow', ...Array(GATE_TAPS - 1).fill('again'), 'link'],
      p,
    )
  }
  assert.equal(await reasons(never, 'Link already sent'), 30 * (7 - GATE_TAPS))
  // Capped and repeated taps need nothing from the owner: none waits in review.
  const [review] = await sql`select count(*)::int as n from mychats.events
    where kind='tap' and status='skipped' and outcome='open'`
  assert.equal(review.n, 0)
  for (const p of optedOut) assert.equal(sent.get(p), undefined)
  // Their STOP message and their comment.
  assert.equal(await reasons(optedOut, 'Opted out'), 20)
  // The third tap, then a new comment starts over: a second opening and the link.
  for (const p of restart)
    assert.deepEqual(
      sent.get(p),
      ['opening', 'follow', ...Array(GATE_TAPS - 1).fill('again'), 'link', 'opening', 'link'],
      p,
    )
  // Nothing left half-done, and each link went out once.
  const [{ open }] = await sql`select count(*)::int as open from mychats.events where kind<>'followup'
      and status in ('queued','sending','unknown','failed')`
  assert.equal(open, 0)
  const typedRows =
    await sql`select count(*)::int as c from mychats.events where kind='dm' and step in ('gate','final','again','follow')`
  assert.equal(typedRows[0].c, 20)

  // Instagram refuses to show follow status: the person gets the follow message, never the link,
  // and the owner sees a warning until a check works again.
  const late = '7001'
  blocked.add(late)
  followers.add(late)
  await ingest([comment(late, '92')])
  await run()
  await ingest([tapOpen(late)])
  await run()
  assert.deepEqual(sent.get(late), ['opening', 'follow'])
  let [chan] = await sql`select follow_issue from mychats.channels where channel='instagram'`
  assert.match(chan.follow_issue, /230/)
  blocked.delete(late)
  await ingest([tapFollowed(late)])
  await run()
  assert.deepEqual(sent.get(late), ['opening', 'follow', 'link'])
  ;[chan] = await sql`select follow_issue from mychats.channels where channel='instagram'`
  assert.equal(chan.follow_issue, null)

  // Turning the automation off silences taps that are waiting.
  const late2 = '7002'
  await ingest([comment(late2, '93')])
  await run()
  await ingest([tapOpen(late2)])
  await sql`update mychats.rules set enabled=false where id=${rule.id}`
  await run()
  assert.deepEqual(sent.get(late2), ['opening'])

  await Promise.allSettled(pending.splice(0))
  table.push({ group: 'profile reads', people: profileReads })
  if (process.env.GATE_TABLE) console.table(table)
})
