import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Follow-ups racing taps and checks, and the paths that queue none (review round 1, PR #9).
test('follow-ups: races with taps, restarted waits, nudge paths', async (t) => {
  const { sql, request, email, user } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const sends = []
  let following = false
  let meta = () => null
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    if (String(input) === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (url.pathname.endsWith('/11/messages')) {
      const body = JSON.parse(init.body)
      const answer = meta(body)
      if (answer) return answer
      sends.push(body)
      return Response.json({ message_id: 'm' + sends.length })
    }
    if (url.searchParams.get('fields') === 'is_user_follow_business')
      return following === 'blocked'
        ? Response.json({ error: { code: 10, message: 'no permission' } }, { status: 400 })
        : Response.json({ is_user_follow_business: following })
    throw Error('Network access blocked for fixture: ' + url)
  })
  const api = async (action, body = {}) => {
    const res = await request(action, body)
    const data = await res.json()
    if (res.status !== 200) throw Error(action + ': ' + data.error)
    return data
  }
  const base = {
    name: 'Map',
    channel: 'instagram',
    trigger: 'comment',
    media: '',
    keywords: ['map'],
    exclusions: [],
    mode: 'phrase',
    endings: false,
    priority: 50,
    reply: 'Here is the map',
  }
  const steps = {
    open: { text: 'Tap below', button: 'Send it' },
    gate: {
      text: 'Follow us first',
      button: 'I followed',
      again: 'Not yet',
      remind: { text: 'Still want it? Follow us', after: 60 },
    },
    final: {
      links: [{ label: 'Map', url: 'https://example.com/map' }],
      nudge: { text: 'Your link is waiting', after: 30 },
    },
  }
  const results = []
  const saved = await api('save', { rule: { ...base, steps } })
  await api('toggle', { id: saved.id, revision: saved.revision, enabled: true })
  await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${saved.id}`
  let n = 0
  const ev = (person, kind, extra = {}) => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind,
    external: kind[0] + ++n,
    media: kind === 'comment' ? '9' + n : '',
    body: kind === 'comment' ? 'map' : 'Send it',
    time: Date.now(),
    ...extra,
  })
  const run = async () => {
    for (let i = 0; i < 50; i++) {
      await sql`update mychats.events set next_attempt=now()-interval '1 second' where status='queued' and kind<>'followup' and next_attempt>now()`
      const [{ c }] =
        await sql`select count(*)::int as c from mychats.events where status='queued' and (next_attempt is null or next_attempt<=now())`
      if (!c) return
      await drain()
    }
  }
  const due = () =>
    sql`update mychats.events set next_attempt=now()-interval '1 second' where status='queued' and kind='followup'`
  const rows = async (person, where = sql`true`) =>
    (
      await sql`select e.id,e.kind,e.step,e.status,e.reason,extract(epoch from e.next_attempt-now())::int as wait
        from mychats.events e join mychats.threads t on t.id=e.thread where t.person=${person} and ${where}
        order by e.created`
    ).map((r) => ({ ...r }))
  const followUps = (person) => rows(person, sql`e.kind='followup' and e.external not like 'recheck:%'`)
  const comment = async (person) => {
    await ingest([ev(person, 'comment')])
    await run()
  }
  const tap = (person, payload) => ingest([ev(person, 'tap', { payload })])
  const stuck = async (person) => {
    await comment(person)
    await tap(person, 'mc:open:' + saved.id)
    await run()
  }
  const sentTo = (person) =>
    sends
      .filter((s) => s.recipient.id === person || s.recipient.comment_id)
      .map((s) => s.message.attachment?.payload.text ?? s.message.text)

  // 1. "Not yet" starts the reminder's wait again: it never lands right after they tapped.
  await stuck('901')
  await sql`update mychats.events e set next_attempt=now()+interval '2 minutes' from mychats.threads t
    where t.id=e.thread and t.person='901' and e.kind='followup'`
  await tap('901', 'mc:followed:' + saved.id)
  await run()
  let f = await followUps('901')
  assert.equal(f.length, 1)
  assert.ok(f[0].wait > 3500, 'waits a full hour again after "Not yet": ' + f[0].wait)
  results.push({ case: '"not yet" restarts the wait', result: f[0].wait + ' s' })

  // 2. The third tap gets the link, follow or not: the reminder is no longer needed.
  await stuck('902')
  for (let i = 0; i < 3; i++) {
    await tap('902', 'mc:followed:' + saved.id)
    await run()
  }
  await due()
  await run()
  f = await followUps('902')
  assert.deepEqual([f[0].status, f[0].reason], ['skipped', 'Already got the link'])
  results.push({ case: 'link on the third tap', result: f[0].reason })

  // 3. A tap is being checked: the reminder waits for it, and never doubles "follow us".
  await stuck('903')
  await tap('903', 'mc:followed:' + saved.id)
  await due()
  await drain() // the check is not due yet (5 s); the reminder is
  f = await followUps('903')
  // It waits for the check's answer, a few seconds, instead of being lost.
  assert.equal(f[0].status, 'queued')
  assert.ok(f[0].wait > 5 && f[0].wait <= 15, 'waits for the check: ' + f[0].wait)
  // The check answers "Not yet": the reminder's hour starts again from there.
  await run()
  f = await followUps('903')
  assert.equal(f.length, 1)
  assert.equal(f[0].status, 'queued')
  assert.ok(f[0].wait > 3500, 'a full hour after "Not yet": ' + f[0].wait)
  // The same while the check is being sent (its step is then "again").
  await stuck('904')
  await tap('904', 'mc:followed:' + saved.id)
  await sql`update mychats.events e set step='again',status='sending' from mychats.threads t
    where t.id=e.thread and t.person='904' and e.step='gate'`
  await due()
  await drain()
  f = await followUps('904')
  assert.equal(f[0].status, 'queued')
  assert.ok(f[0].wait <= 15, 'waits for the check being sent: ' + f[0].wait)
  assert.equal(sentTo('904').filter((t) => t === steps.gate.remind.text).length, 0)
  await sql`update mychats.events e set status='skipped' from mychats.threads t
    where t.id=e.thread and t.person='904' and e.kind='followup'`
  results.push({ case: 'reminder while a tap is checked', result: 'waits, then restarts' })

  // 4. A tap while the reminder is being sent is not answered: the reminder checks the follow.
  await stuck('905')
  await sql`update mychats.events e set status='sending' from mychats.threads t
    where t.id=e.thread and t.person='905' and e.kind='followup'`
  await tap('905', 'mc:followed:' + saved.id)
  const [answered] = await rows('905', sql`e.kind='tap'`).then((r) => r.slice(-1))
  assert.deepEqual([answered.status, answered.reason], ['skipped', 'Already checking'])
  results.push({ case: 'tap while the reminder is sent', result: answered.reason })

  // 5. The reminder sent the link meanwhile: a check that was waiting sends nothing more.
  await stuck('906')
  following = true
  await tap('906', 'mc:followed:' + saved.id)
  await sql`update mychats.events e set step='final',status='accepted' from mychats.threads t
    where t.id=e.thread and t.person='906' and e.kind='followup'`
  const before = sends.length
  await run()
  const [check] = await rows('906', sql`e.kind='tap'`).then((r) => r.slice(-1))
  assert.deepEqual([check.status, check.reason], ['skipped', 'Link already sent'])
  assert.equal(sends.length, before, 'one link, not two')
  results.push({ case: 'check after the reminder sent the link', result: check.reason })

  // 6. The nudge turned off while waiting.
  await stuck('907') // following: the link goes after the opening, and the nudge waits
  f = await followUps('907')
  assert.equal(f.at(-1).step, 'nudge')
  await sql`update mychats.rules set steps=jsonb_set(steps,'{final,nudge}','null') where id=${saved.id}`
  await due()
  await run()
  f = await followUps('907')
  assert.deepEqual([f.at(-1).status, f.at(-1).reason], ['skipped', 'Follow-up turned off'])
  await sql`update mychats.rules set steps=${sql.json(steps)} where id=${saved.id}`
  results.push({ case: 'nudge turned off mid-wait', result: f.at(-1).reason })

  // 7. A click from an earlier run does not cancel the new run's nudge.
  await stuck('908')
  await sql`update mychats.links l set first_click=now(),clicks=1 from mychats.events e, mychats.threads t
    where e.id=l.event and t.id=e.thread and t.person='908'`
  await sql`update mychats.events e set status='skipped' from mychats.threads t
    where t.id=e.thread and t.person='908' and e.kind='followup'`
  await new Promise((r) => setTimeout(r, 20))
  await stuck('908') // a new comment starts the steps over
  await due()
  await run()
  f = await followUps('908')
  assert.deepEqual([f.at(-1).step, f.at(-1).status], ['nudge', 'accepted'])
  assert.equal(sentTo('908').at(-1), steps.final.nudge.text)
  results.push({ case: 'old click, new run', result: 'nudge sent' })

  // 8. The link went untracked (Meta refused our redirect): nothing to count, so no nudge.
  meta = (b) =>
    JSON.stringify(b).includes('/l/')
      ? Response.json({ error: { code: 100, message: 'bad url' } }, { status: 400 })
      : null
  await stuck('909')
  meta = () => null
  assert.equal(sentTo('909').at(-1), 'Here is the map')
  assert.equal((await followUps('909')).length, 0)
  results.push({ case: 'untracked link', result: 'no nudge' })

  // 9. Follow status refused while reminding: the reminder goes, and the owner is warned.
  following = 'blocked'
  await sql`update mychats.channels set follow_issue=null where channel='instagram'`
  await comment('910')
  // The opening tap needs a check, which is refused too: the person gets "follow us".
  await tap('910', 'mc:open:' + saved.id)
  await run()
  await sql`update mychats.channels set follow_issue=null where channel='instagram'`
  await due()
  await run()
  f = await followUps('910')
  assert.deepEqual([f[0].step, f[0].status], ['remind', 'accepted'])
  const [{ follow_issue }] =
    await sql`select follow_issue from mychats.channels where channel='instagram'`
  assert.match(follow_issue, /\(10\)/)
  results.push({ case: 'follow status refused', result: 'reminder sent, owner warned' })

  console.table(results)
})
