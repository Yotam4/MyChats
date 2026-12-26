import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// One worker sends to many people at once, and keeps what one-at-a-time sending promised.
test('many at once: no double, a person in order, exact limits, one pause, calm catch-up', async (t) => {
  const { sql, db, saveSecret } = await start(t)
  const { drain, drainSoon, AT_ONCE, SHARE, CATCH_UP_SHARE, LIVE_BUDGET } =
    await import('../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    expires=now()+interval '50 days' where channel='instagram'`
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled)
    values('instagram','11','R','comment','{link}','{}','phrase','Here',1,true) returning id,revision`
  // The hosted project's network extension, which wakes the next worker.
  await db.exec(`create schema net; create table net.calls(url text);
    create function net.http_post(url text, headers jsonb, body jsonb) returns bigint language sql as
    $$ insert into net.calls values(url); select 1::bigint $$;
    update mychats.runtime set endpoint='https://test.invalid/recover'`)
  const wakes = async () => (await sql`select count(*)::int as n from net.calls`)[0].n

  // Fake Instagram: slow enough for sends to overlap (taking 20 messages takes ~0.4 s here).
  let open = 0
  let most = 0
  let refuse = false
  let log = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const { recipient, message } = JSON.parse(init.body)
    const to = recipient.comment_id ?? recipient.id
    open++
    most = Math.max(most, open)
    log.push('start ' + to + ' ' + message.text)
    await new Promise((done) => setTimeout(done, 1000))
    open--
    log.push('end ' + to + ' ' + message.text)
    if (refuse) return Response.json({ error: { code: 613, message: 'limit' } }, { status: 400 })
    return Response.json({ message_id: 'm' + Math.random() })
  })
  const reset = async () => {
    log = []
    most = 0
    await sql`delete from mychats.events`
  }
  const people = async (n, prefix) =>
    (
      await sql`insert into mychats.threads(channel,account,person,label,destination,last_dm)
        select 'instagram','11',${prefix}::text||i,'p',${prefix}::text||i,now() from generate_series(1,${n}::int) i returning id`
    ).map((r) => r.id)
  const queue = (threads, kind, { text = 'Here', lane = 0, batch = null, ago = 0 } = {}) =>
    sql`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,status,lane,batch)
      select id,${kind + text + ':'}::text||id,${kind},'m','link',now()-${ago}::int*interval '1 second',
        ${rule.id},${rule.revision},${text},'queued',${lane},${batch} from unnest(${threads}::uuid[]) id`
  const count = async (status) =>
    (await sql`select count(*)::int as n from mychats.events where status=${status}`)[0].n
  const starts = () => log.filter((l) => l.startsWith('start'))

  // 1. More than a share waits: many at once, nobody twice, and the next worker is woken.
  await queue(await people(SHARE + 5, 'a'), 'dm')
  await drain()
  assert.equal(most, AT_ONCE)
  assert.equal(starts().length, SHARE)
  assert.equal(new Set(starts()).size, SHARE, 'nobody twice')
  assert.equal(await wakes(), 1)
  await drain()
  assert.equal(await count('accepted'), SHARE + 5)
  assert.equal(await wakes(), 1, 'nothing left: no more workers')

  // 2. One person with two messages gets them one after the other, oldest first; two workers.
  await reset()
  const pair = await people(3, 'b')
  await queue(pair, 'dm', { text: 'second' })
  await queue(pair, 'dm', { text: 'first', ago: 5 })
  await Promise.all([drain(), drain()])
  for (const p of ['b1', 'b2', 'b3'])
    assert.deepEqual(
      log.filter((l) => l.includes(' ' + p + ' ')),
      ['start ' + p + ' first', 'end ' + p + ' first', 'start ' + p + ' second', 'end ' + p + ' second'],
    )

  // A send whose worker stopped does not hold the person's next message for long.
  await sql`update mychats.events set status='sending',claimed=now()-interval '10 seconds' where reply='first'`
  await sql`update mychats.events set status='queued' where reply='second'`
  log = []
  await drain()
  assert.equal(starts().length, 0, 'may still be sending')
  await sql`update mychats.events set claimed=now()-interval '50 seconds' where status='sending'`
  await drain()
  assert.equal(starts().length, 3)

  // 3. Five private replies are left this hour: exactly five go out, from two workers.
  await reset()
  await queue(await people(LIVE_BUDGET - 5, 'c'), 'comment')
  await sql`update mychats.events set status='accepted',claimed=now()-interval '5 minutes'`
  await queue(await people(30, 'd'), 'comment')
  await Promise.all([drain(), drain()])
  assert.equal(starts().length, 5)
  assert.equal(await count('queued'), 25)

  // 4. Meta refuses many at once: one pause of a minute, counted once, and all wait their turn.
  await reset()
  await queue(await people(30, 'e'), 'dm')
  refuse = true
  await drain()
  const [paused] = await sql`select throttle_hits,throttled_until from mychats.channels
    where channel='instagram'`
  assert.equal(paused.throttle_hits, 1, 'one pause, not one per message')
  const wait = +paused.throttled_until - Date.now()
  assert.ok(wait > 50000 && wait <= 60000, 'a minute, not fifteen')
  assert.ok(starts().length <= AT_ONCE, 'nothing new starts once refused')
  assert.equal(await count('queued'), 30, 'none lost')
  refuse = false
  await sql`update mychats.channels set throttled_until=null,throttle_hits=0`
  await sql`update mychats.events set next_attempt=null`
  log = []
  await drain()
  assert.equal(new Set(starts()).size, 30)

  // 5. Catch-up stays calm: one at a time, a few a run, and it wakes nobody.
  await reset()
  const before = await wakes()
  const [batch] = await sql`insert into mychats.batches(media,status) values('m','sending') returning id`
  await queue(await people(CATCH_UP_SHARE + 5, 'f'), 'comment', { lane: 1, batch: batch.id })
  await drain()
  assert.equal(most, 1)
  assert.equal(starts().length, CATCH_UP_SHARE)
  assert.equal(await wakes(), before)

  // 6. A follow check due soon keeps a worker around, but not past its share: the next one goes on.
  await reset()
  const crowd = await people(SHARE * 2 + 5, 'g')
  await queue(crowd, 'dm')
  await sql`insert into mychats.events(thread,external,kind,body,occurred,rule_id,step,status,next_attempt)
    values(${crowd[0]},'check','tap','',now(),${rule.id},'gate','queued',now()+interval '8 seconds')`
  const woken = await wakes()
  await drainSoon()
  assert.equal(starts().length, SHARE)
  assert.equal(await wakes(), woken + 1)
  assert.equal(open, 0)
})
