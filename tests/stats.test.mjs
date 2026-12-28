import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Stats in people. A DM automation with an opening button: typing the button's words is a tap,
// not a second message. Why people got no DM: their own reason, once each.
test('stats: typed taps are taps, repeats count once, reasons for no DM', async (t) => {
  const { sql } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const { detail, overview } = await import('../supabase/functions/mychats/stats.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/11/messages')) return Response.json({ message_id: 'm' + Math.random() })
    throw Error('Network access blocked for fixture: ' + url)
  })
  const steps = {
    open: { text: 'רוצים את המדריך?', button: 'כן, שלחו' },
    gate: null,
    final: { links: [{ label: 'למדריך', url: 'https://example.com/guide' }] },
  }
  const [dm] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Guide DM','dm','{מדריך}','{}','phrase','הנה המדריך',50,true,${sql.json(steps)},now()-interval '1 minute')
    returning id`
  const [post] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,updated)
    values('instagram','11','Map comments','comment','{מפה}','{}','phrase','הנה המפה',50,true,now()-interval '1 minute')
    returning id`
  let n = 0
  const ev = (person, kind, body, media = '') => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind,
    external: kind[0] + ++n,
    media,
    body,
    time: Date.now(),
  })
  const step = async (...events) => {
    await ingest(events)
    for (let i = 0; i < 5; i++) await drain()
  }

  // Dana asks, types the button's words, then types them again: one person, one tap step.
  await step(ev('1', 'dm', 'אפשר את המדריך?'))
  await step(ev('1', 'dm', 'כן, שלחו'))
  await step(ev('1', 'dm', 'כן, שלחו'))
  // Omer asks twice: two messages, one person.
  await step(ev('2', 'dm', 'מדריך'))
  await step(ev('2', 'dm', 'מדריך שוב'))
  // Lior opted out before asking; Gal is with a person.
  await step(ev('3', 'dm', 'stop'))
  await step(ev('3', 'dm', 'מדריך'))
  await sql`insert into mychats.threads(channel,account,person,label,destination,paused)
    values('instagram','11','4','u4','4',true)`
  await step(ev('4', 'dm', 'מדריך'))

  const guide = await detail(sql, dm.id, '30')
  assert.deepEqual(
    { commented: guide.commented, dm: guide.dm, tapped: guide.tapped, link: guide.link },
    { commented: 4, dm: 2, tapped: 1, link: 1 },
  )
  assert.deepEqual(guide.skipped, [
    { reason: 'Human takeover', people: 1 },
    { reason: 'Opted out', people: 1 },
  ])

  // Comments: Noa comments twice on one post (the second gets no DM, she still got one).
  await step(ev('5', 'comment', 'מפה', '90'))
  await step(ev('5', 'comment', 'מפה בבקשה', '90'))
  const map = await detail(sql, post.id, '30')
  assert.deepEqual(
    { commented: map.commented, dm: map.dm, skipped: map.skipped },
    { commented: 1, dm: 1, skipped: [] },
  )

  const all = Object.fromEntries((await overview(sql)).map((r) => [r.id, r]))
  assert.deepEqual(all[dm.id], { id: dm.id, commented: 4, dm: 2, replied: 2, clicked: 0, others: 0 })
  assert.deepEqual(all[post.id], { id: post.id, commented: 1, dm: 1, replied: 1, clicked: 0, others: 0 })
})
