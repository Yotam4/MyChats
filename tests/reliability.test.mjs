import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Throttling, retries and lanes, against a fake Graph API.
test('sending survives Meta throttling and outages without double replies', async (t) => {
  const { sql, saveSecret } = await start(t)
  const { drain } = await import('../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    expires=now()+interval '50 days' where channel='instagram'`
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled)
    values('instagram','11','R','comment','{link}','{}','phrase','Here',1,true) returning id,revision`
  let person = 0
  async function queue(external, { lane = 0, age = 0 } = {}) {
    const [thread] = await sql`insert into mychats.threads(channel,account,person,label,destination)
      values('instagram','11',${String(++person)},'p',${String(person)}) returning id`
    await sql`insert into mychats.events(thread,external,kind,media,body,occurred,created,rule_id,revision,reply,status,lane)
      values(${thread.id},${external},'comment','25','link',now(),now()-make_interval(secs => ${age}),
        ${rule.id},${rule.revision},'Here','queued',${lane})`
  }
  const row = async (external) =>
    (
      await sql`select status,reason,attempts,next_attempt from mychats.events where external=${external}`
    )[0]
  const due = (external) =>
    sql`update mychats.events set next_attempt=now()-interval '1 second' where external=${external}`
  const open = () =>
    sql`update mychats.channels set throttled_until=now()-interval '1 second' where channel='instagram'`

  // The fake Graph API answers with a script, one response per send.
  let script = []
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (!url.endsWith('/11/messages')) throw Error('Network access blocked for fixture')
    const next = script.shift() ?? 'ok'
    const comment = JSON.parse(init.body).recipient.comment_id
    if (next === 'ok') {
      sent.push(comment)
      return Response.json({ message_id: 'm-' + comment })
    }
    if (next === 'throttle')
      return Response.json(
        { error: { code: 613, message: 'Calls to this api have exceeded the rate limit.' } },
        { status: 400 },
      )
    if (next === 'throttle-header')
      return Response.json(
        { error: { code: 4 } },
        {
          status: 400,
          headers: {
            'x-business-use-case-usage': JSON.stringify({
              11: [{ type: 'instagram', estimated_time_to_regain_access: 30 }],
            }),
          },
        },
      )
    if (next === 'outage') return new Response('<html>502</html>', { status: 502 })
    if (next === 'gateway-timeout') return new Response('<html>504</html>', { status: 504 })
    if (next === 'transient')
      return Response.json({ error: { code: 2, is_transient: true } }, { status: 400 })
    if (next === 'too-many') return Response.json({}, { status: 429 })
    if (next === 'abort') throw new DOMException('The operation timed out.', 'TimeoutError')
    throw Error('unknown script step ' + next)
  })
  const results = []
  const record = async (step, external) => {
    const r = await row(external)
    results.push({ step, external, status: r.status, attempts: r.attempts, reason: r.reason ?? '' })
    return r
  }

  // 1. Throttled (613): the reply goes back to the queue and the channel pauses.
  await queue('c-throttle')
  script = ['throttle']
  await drain()
  let r = await record('613 throttle', 'c-throttle')
  assert.equal(r.status, 'queued')
  assert.ok(+r.next_attempt > Date.now() + 50000, 'waits about a minute')
  const [paused] =
    await sql`select throttled_until,throttle_hits from mychats.channels where channel='instagram'`
  assert.equal(paused.throttle_hits, 1)
  // Nothing goes out while the channel is paused, live replies included.
  await queue('c-blocked')
  await drain()
  assert.deepEqual(sent, [])
  assert.equal((await row('c-blocked')).status, 'queued')
  // Once the pause ends, both send and the hit counter resets.
  await open()
  await due('c-throttle')
  await drain()
  r = await record('after pause', 'c-throttle')
  assert.equal(r.status, 'accepted')
  assert.equal(r.reason, null)
  assert.deepEqual(sent, ['c-throttle', 'c-blocked'])
  assert.equal((await sql`select throttle_hits from mychats.channels`)[0].throttle_hits, 0)

  // 2. Meta's own estimate wins over the default backoff.
  await queue('c-estimate')
  script = ['throttle-header']
  await drain()
  r = await record('throttle with estimate', 'c-estimate')
  assert.ok(+r.next_attempt > Date.now() + 29 * 60000, 'waits Meta’s 30 minutes')
  await open()
  await due('c-estimate')
  await drain()

  // 3. An outage (502) is retried at 1 then 5 minutes, then marked failed.
  await queue('c-outage')
  script = ['outage', 'outage', 'outage']
  for (let i = 0; i < 3; i++) {
    await drain()
    r = await record('502 #' + (i + 1), 'c-outage')
    await due('c-outage')
  }
  assert.equal(r.status, 'failed')
  assert.equal(r.attempts, 3)
  assert.match(r.reason, /after 3 tries/)
  assert.ok(!sent.includes('c-outage'))

  // 4. A timeout mid-send may have reached Meta: never retried (no double DMs).
  await queue('c-abort')
  script = ['abort']
  await drain()
  r = await record('timeout during send', 'c-abort')
  assert.equal(r.status, 'unknown')
  await due('c-abort')
  await drain()
  assert.equal((await row('c-abort')).status, 'unknown')

  // 4b. A 504 may come after Meta delivered the reply: unknown, never retried.
  await queue('c-504')
  script = ['gateway-timeout']
  await drain()
  r = await record('504 after send', 'c-504')
  assert.equal(r.status, 'unknown')
  assert.equal(r.next_attempt, null)
  // 4c. Meta's is_transient flag retries; a bare HTTP 429 throttles.
  await queue('c-transient')
  script = ['transient', 'ok']
  await drain()
  r = await record('is_transient', 'c-transient')
  assert.equal(r.status, 'queued')
  await due('c-transient')
  await drain()
  assert.equal((await row('c-transient')).status, 'accepted')
  await queue('c-429')
  script = ['too-many']
  await drain()
  r = await record('HTTP 429, no code', 'c-429')
  assert.equal(r.status, 'queued')
  assert.ok(+r.next_attempt > Date.now())
  await open()
  await due('c-429')
  await drain()

  // 5. Live replies overtake an older catch-up backlog.
  sent.length = 0
  await queue('c-old-1', { lane: 1, age: 600 })
  await queue('c-old-2', { lane: 1, age: 500 })
  await queue('c-live', { lane: 0, age: 0 })
  await drain()
  assert.deepEqual(sent, ['c-live', 'c-old-1', 'c-old-2'])

  // 6. Hourly budget: catch-up stops at 700 sends, live keeps going until 740.
  const [filler] = await sql`select thread from mychats.events where external='c-live'`
  await sql`insert into mychats.events(thread,external,kind,body,occurred,status,claimed)
    select ${filler.thread},'past-'||i,'comment','',now(),'accepted',now()-interval '10 minutes'
    from generate_series(1, 700 - (select count(*)::int from mychats.events where status='accepted')) i`
  sent.length = 0
  await queue('c-budget-catchup', { lane: 1, age: 60 })
  await queue('c-budget-live')
  await drain()
  assert.deepEqual(sent, ['c-budget-live'])
  assert.equal((await row('c-budget-catchup')).status, 'queued')
  results.push({
    step: '700 sent this hour',
    external: 'c-budget-catchup',
    status: 'queued',
    attempts: 0,
    reason: 'waits for budget',
  })

  // Live replies continue to 740 this hour, then wait too.
  await sql`insert into mychats.events(thread,external,kind,body,occurred,status,claimed)
    select ${filler.thread},'past-live-'||i,'comment','',now(),'accepted',now()-interval '10 minutes'
    from generate_series(1, 740 - (select count(*)::int from mychats.events where status in ('accepted','sending','unknown') and claimed > now()-interval '1 hour')) i`
  sent.length = 0
  await queue('c-live-capped')
  await drain()
  assert.deepEqual(sent, [])
  assert.equal((await row('c-live-capped')).status, 'queued')
  results.push({
    step: '740 sent this hour',
    external: 'c-live-capped',
    status: 'queued',
    attempts: 0,
    reason: 'live waits too',
  })
  if (process.env.RELIABILITY_TABLE) console.table(results)
})
