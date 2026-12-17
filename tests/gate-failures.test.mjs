import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// The follow check when things go wrong: a check stuck mid-send, a read that times out or
// meets a Meta outage, a refusal for one person, a link whose send is unknown, and a check
// that outlives a newer comment.
test('follow gate: stalled checks, failed reads, unknown links, steps that started over', async (t) => {
  const { sql } = await start(t)
  const { drain, ingest, saveSecret, sweepStalled } =
    await import('../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const steps = {
    open: { text: 'Tap for the guide', button: 'Send me the guide' },
    gate: { text: 'Follow us, then tap', button: 'I followed', again: 'Not yet' },
    final: { links: [{ label: 'Guide', url: 'https://example.com/guide' }] },
  }
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Guide','comment','{guide}','{}','phrase','Here',50,true,${sql.json(steps)},now()-interval '1 minute')
    returning id`
  const OPEN = 'mc:open:' + rule.id
  const FOLLOWED = 'mc:followed:' + rule.id

  // How Instagram answers each person's follow read, and which DMs to them fail.
  const reads = new Map()
  const failSends = new Set()
  const throttleOnce = new Set()
  const byComment = new Map()
  const sent = new Map()
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const body = JSON.parse(init.body)
      const person = body.recipient.comment_id
        ? byComment.get(body.recipient.comment_id)
        : body.recipient.id
      if (failSends.has(person)) return new Response('upstream', { status: 500 })
      if (throttleOnce.has(person) && !body.recipient.comment_id) {
        throttleOnce.delete(person)
        // A new comment arrives while this send is in flight.
        await sql`update mychats.flows f set started=clock_timestamp()
          from mychats.threads t where t.id=f.thread and t.person=${person}`
        return Response.json({ error: { code: 4 } }, { status: 400 })
      }
      const p = body.message.attachment?.payload
      const kind = p?.buttons[0].url ? 'link' : (p?.text ?? body.message.text)
      if (!sent.has(person)) sent.set(person, [])
      sent.get(person).push(kind)
      return Response.json({ message_id: 'm' + Math.random() })
    }
    if (url.searchParams.get('fields') === 'is_user_follow_business') {
      const answer = reads.get(path) ?? 'no'
      if (answer === 'yes' || answer === 'no')
        return Response.json({ is_user_follow_business: answer === 'yes' })
      if (answer === 'network') throw new TypeError('fetch failed')
      if (answer === 'outage') return Response.json({ error: { code: 1 } }, { status: 500 })
      return Response.json({ error: { code: Number(answer) } }, { status: 400 })
    }
    throw Error('Network access blocked for fixture: ' + url)
  })

  let n = 0
  const ev = (person, kind, body, extra = {}) => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'p' + person,
    kind,
    external: kind + ++n,
    media: kind === 'comment' ? (extra.media ?? '77') : '',
    body,
    time: Date.now(),
    ...extra,
  })
  const comment = async (person, media) => {
    const e = ev(person, 'comment', 'guide', media ? { media } : {})
    byComment.set(e.external, person)
    await ingest([e])
  }
  const tap = (person, payload, title) => ingest([ev(person, 'tap', title, { payload })])
  // Checks after "I followed" wait a few seconds for Instagram: run them now.
  const due = () => sql`update mychats.events set next_attempt=now() where status='queued'`
  const checks = async (person) =>
    await sql`select e.status,e.step,e.reason,e.attempts from mychats.events e
      join mychats.threads t on t.id=e.thread
      where t.person=${person} and e.kind='tap' order by e.created, e.id`
  const issue = async () =>
    (await sql`select follow_issue from mychats.channels where channel='instagram'`)[0].follow_issue
  const opened = async (person) => {
    await comment(person)
    await drain()
    await tap(person, OPEN, 'Send me the guide')
  }
  const results = []

  // 1. A check stuck mid-send (the worker stopped): the person is not blocked forever.
  await opened('401')
  await sql`update mychats.events e set status='sending',claimed=now()-interval '3 minutes'
    from mychats.threads t where t.id=e.thread and t.person='401' and e.step='gate'`
  await tap('401', FOLLOWED, 'I followed')
  assert.equal((await checks('401')).at(-1).reason, 'Already checking')
  await sweepStalled()
  assert.equal((await checks('401'))[0].status, 'failed')
  reads.set('401', 'yes')
  await tap('401', FOLLOWED, 'I followed')
  await due()
  await drain()
  assert.deepEqual(sent.get('401'), ['Tap for the guide', 'link'])
  results.push({ case: 'check stuck mid-send', after: 'swept, next tap gets the link' })

  // 2. A read that times out, or meets a Meta outage, is tried again: no warning, no message.
  for (const [person, answer] of [
    ['402', 'network'],
    ['403', 'outage'],
  ]) {
    reads.set(person, answer)
    await opened(person)
    await drain()
    const [check] = await checks(person)
    assert.equal(check.status, 'queued')
    assert.equal(check.step, 'gate')
    assert.equal(check.attempts, 1)
    assert.deepEqual(sent.get(person), ['Tap for the guide'])
    assert.equal(await issue(), null)
    // Instagram answers again: the retry reads them as following.
    reads.set(person, 'yes')
    await due()
    await drain()
    assert.deepEqual(sent.get(person), ['Tap for the guide', 'link'])
    results.push({ case: 'read ' + answer, after: 'retried, then the link' })
  }

  // 3. A refusal about this person alone: the follow message, never the link, no warning.
  reads.set('404', '100')
  await opened('404')
  await drain()
  assert.deepEqual(sent.get('404'), ['Tap for the guide', 'Follow us, then tap'])
  assert.equal(await issue(), null)
  results.push({ case: 'read refused (100)', after: 'follow message, no warning' })
  // A permission answer: the same for the person, and the owner is warned.
  reads.set('405', '10')
  await opened('405')
  await drain()
  assert.deepEqual(sent.get('405'), ['Tap for the guide', 'Follow us, then tap'])
  assert.match(await issue(), /\(10\)/)
  results.push({ case: 'read blocked (10)', after: 'follow message, owner warned' })
  await sql`update mychats.channels set follow_issue=null`

  // 4. The link's send ends unknown (Meta may have delivered it): no second link.
  reads.set('406', 'yes')
  await opened('406')
  failSends.add('406')
  await drain()
  failSends.delete('406')
  const [unknown] = await checks('406')
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.step, 'final')
  await tap('406', FOLLOWED, 'I followed')
  assert.equal((await checks('406')).at(-1).reason, 'Link already sent')
  results.push({ case: 'link send unknown', after: 'next tap: Link already sent' })

  // 5. A check queued before a newer comment: skipped, the new steps are untouched.
  reads.set('407', 'yes')
  await opened('407')
  await sql`update mychats.flows f set started=now()+interval '1 second'
    from mychats.threads t where t.id=f.thread and t.person='407'`
  await drain()
  const [stale] = await checks('407')
  assert.equal(stale.status, 'skipped')
  assert.equal(stale.reason, 'Steps started over')
  assert.deepEqual(sent.get('407'), ['Tap for the guide'])
  const [flow] = await sql`select f.stage from mychats.flows f join mychats.threads t on t.id=f.thread
    where t.person='407'`
  assert.equal(flow.stage, 'gating')
  results.push({ case: 'check older than a new comment', after: 'skipped' })

  // 6. A check waiting to retry when they comment again: the new opening's first tap counts.
  reads.set('408', 'network')
  await opened('408')
  await drain()
  assert.equal((await checks('408'))[0].status, 'queued')
  await comment('408', '78')
  await drain()
  assert.equal((await checks('408'))[0].reason, 'Steps started over')
  reads.set('408', 'yes')
  await tap('408', OPEN, 'Send me the guide')
  await drain()
  assert.deepEqual(sent.get('408'), ['Tap for the guide', 'Tap for the guide', 'link'])
  results.push({ case: 'retry pending, new comment', after: 'new tap gets the link' })

  // 7. The link's send is throttled while a new comment restarts the steps: not sent later.
  reads.set('409', 'yes')
  await opened('409')
  throttleOnce.add('409')
  await drain()
  const [late] = await checks('409')
  assert.equal(late.status, 'skipped')
  assert.equal(late.step, 'gate')
  assert.equal(late.reason, 'Steps started over')
  await sql`update mychats.channels set throttled_until=null,throttle_hits=0 where channel='instagram'`
  results.push({ case: 'throttled link, steps restarted', after: 'skipped, not resent' })

  if (process.env.GATE_TABLE) console.table(results)
})
