import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Follow-ups: the settings the server refuses, and what happens to one that is waiting when
// things change.
test('follow-ups: settings, turned off mid-wait, refusals, retries past the window', async (t) => {
  const { sql, request, email, user } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const sends = []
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
      return Response.json({ is_user_follow_business: false })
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
  const refused = async (s, why) => {
    const res = await request('save', { rule: { ...base, steps: s } })
    results.push({ case: why, status: res.status })
    return res.status
  }

  // 1. Settings: delays from the menu only; a nudge needs the opening and a link.
  assert.equal(
    await refused(
      { ...steps, gate: { ...steps.gate, remind: { text: 'x', after: 45 } } },
      'delay off the menu',
    ),
    400,
  )
  assert.equal(
    await refused(
      { ...steps, final: { ...steps.final, nudge: { text: 'x', after: 1440 } } },
      '24 h delay',
    ),
    400,
  )
  assert.equal(await refused({ ...steps, gate: null, open: null }, 'nudge without opening'), 400)
  assert.equal(
    await refused({ ...steps, final: { links: [], nudge: steps.final.nudge } }, 'nudge without links'),
    400,
  )
  assert.equal(
    await refused(
      { ...steps, gate: { ...steps.gate, remind: { text: '   ', after: 60 } } },
      'empty reminder',
    ),
    400,
  )
  assert.equal(
    await refused(
      { ...steps, final: { ...steps.final, nudge: { text: 'x'.repeat(641), after: 60 } } },
      'nudge > 640',
    ),
    400,
  )
  const saved = await api('save', { rule: { ...base, steps } })
  await api('toggle', { id: saved.id, revision: saved.revision, enabled: true })
  const rule = (await api('workspace')).rules.find((r) => r.id === saved.id)
  assert.deepEqual(rule.steps, steps, 'stored as sent')
  // An automation from before 2b (no follow-up keys) still saves and reads back unchanged.
  const old = {
    open: steps.open,
    gate: { text: 'f', button: 'b', again: 'a' },
    final: { links: steps.final.links },
  }
  const plain = await api('save', { rule: { ...base, name: 'Old', keywords: ['old'], steps: old } })
  assert.deepEqual((await api('workspace')).rules.find((r) => r.id === plain.id).steps, old)
  await sql`delete from mychats.rules where id=${plain.id}`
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
    media: kind === 'comment' ? '90' : '',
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
  const followUps = async (person) =>
    (
      await sql`select e.step,e.status,e.reason,e.outcome,e.review_note,extract(epoch from e.next_attempt-e.created)::int as wait from mychats.events e
        join mychats.threads t on t.id=e.thread where t.person=${person} and e.kind='followup' order by e.created`
    ).map((r) => ({ ...r }))
  // Someone who taps the opening and is not following: a reminder waits.
  const stuck = async (person) => {
    await ingest([ev(person, 'comment')])
    await run()
    await ingest([ev(person, 'tap', { payload: 'mc:open:' + saved.id })])
    await run()
  }

  // 2. Queued once, 60 minutes after the follow message was accepted.
  await stuck('801')
  let f = await followUps('801')
  assert.equal(f.length, 1)
  assert.equal(f[0].step, 'remind')
  assert.ok(
    f[0].wait > 3590 && f[0].wait <= 3600,
    'about 60 minutes after it was accepted: ' + f[0].wait,
  )

  // 3. Turned off while waiting: skipped, resolved, never in review.
  await sql`update mychats.rules set steps=jsonb_set(steps,'{gate,remind}','null') where id=${saved.id}`
  await due()
  await run()
  f = await followUps('801')
  assert.deepEqual(
    [f[0].status, f[0].reason, f[0].outcome, f[0].review_note],
    ['skipped', 'Follow-up turned off', 'resolved', 'Follow-up: Follow-up turned off'],
  )
  results.push({ case: 'reminder turned off mid-wait', status: f[0].reason })
  await sql`update mychats.rules set steps=${sql.json(steps)} where id=${saved.id}`

  // 4. The automation turned off while waiting.
  await stuck('802')
  await sql`update mychats.rules set enabled=false where id=${saved.id}`
  await due()
  await run()
  f = await followUps('802')
  assert.deepEqual(
    [f[0].status, f[0].reason, f[0].outcome],
    ['skipped', 'Automation turned off', 'resolved'],
  )
  results.push({ case: 'automation off mid-wait', status: f[0].reason })
  await sql`update mychats.rules set enabled=true where id=${saved.id}`

  // 5. Meta refuses the reminder: failed, never retried, nothing else queued.
  await stuck('803')
  meta = (b) =>
    b.message.attachment?.payload.text === steps.gate.remind.text
      ? Response.json({ error: { code: 10, message: 'outside window' } }, { status: 400 })
      : null
  await due()
  await run()
  meta = () => null
  f = await followUps('803')
  assert.equal(f.length, 1)
  assert.equal(f[0].status, 'failed')
  results.push({ case: 'Meta refuses', status: f[0].status })

  // 6. Throttled near the end of the window: dropped, not sent late.
  await stuck('804')
  await sql`update mychats.threads set last_dm=now()-interval '23 hours 54 minutes 30 seconds' where person='804'`
  meta = () =>
    Response.json({ error: { code: 4, message: 'Application request limit reached' } }, { status: 400 })
  await due()
  await drain()
  meta = () => null
  f = await followUps('804')
  assert.deepEqual(
    [f[0].status, f[0].reason, f[0].outcome],
    ['skipped', '24-hour window closed', 'resolved'],
  )
  results.push({ case: 'throttled past the window', status: f[0].reason })
  await sql`update mychats.channels set throttled_until=null,throttle_hits=0 where channel='instagram'`

  // 6b. Inside the last 5 minutes of the window: not sent (the send itself needs time).
  await stuck('807')
  await sql`update mychats.threads set last_dm=now()-interval '23 hours 57 minutes' where person='807'`
  await due()
  await run()
  f = await followUps('807')
  assert.deepEqual(
    [f[0].status, f[0].reason, f[0].outcome],
    ['skipped', '24-hour window closed', 'resolved'],
  )
  results.push({ case: '3 minutes left in the window', status: f[0].reason })

  // 7. A follow message that failed queues no reminder.
  meta = (b) =>
    b.message.attachment?.payload.text === steps.gate.text
      ? Response.json({ error: { code: 100, message: 'bad' } }, { status: 400 })
      : null
  await stuck('805')
  meta = () => null
  assert.equal((await followUps('805')).length, 0)
  results.push({ case: 'failed send: none queued', status: 0 })

  // 8. The same follow message accepted twice cannot queue two reminders.
  await stuck('806')
  const [again] =
    await sql`select e.* from mychats.events e join mychats.threads t on t.id=e.thread where t.person='806' and e.step='follow'`
  const [{ count }] =
    await sql`select count(*)::int from mychats.events where thread=${again.thread} and kind='followup'`
  assert.equal(count, 1)
  await sql`insert into mychats.events(thread,external,kind,body,occurred,rule_id,step,status,lane,next_attempt)
    select thread,external,kind,body,occurred,rule_id,step,status,lane,next_attempt from mychats.events
    where thread=${again.thread} and kind='followup' on conflict do nothing`
  assert.equal(
    (
      await sql`select count(*)::int as c from mychats.events where thread=${again.thread} and kind='followup'`
    )[0].c,
    1,
  )

  console.table(results)
})
