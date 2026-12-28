import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// A DM automation that asks to follow first. Typing the buttons' words before following is
// answered with the follow message (step follow, then again): still taps, never a new message,
// and a person whose own message is older than the range is not in it.
test('stats: typed taps answered with the follow check stay taps', async (t) => {
  const { sql } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const { detail, overview } = await import('../supabase/functions/mychats/stats.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const followers = new Set()
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/11/messages')) return Response.json({ message_id: 'm' + Math.random() })
    if (url.searchParams.get('fields') === 'is_user_follow_business')
      return Response.json({ is_user_follow_business: followers.has(url.pathname.split('/').at(-1)) })
    throw Error('Network access blocked for fixture: ' + url)
  })
  const steps = {
    open: { text: 'רוצים את המדריך?', button: 'כן, שלחו' },
    gate: { text: 'עקבו אחרינו ולחצו', button: 'עקבתי', again: 'עוד לא, עקבו ולחצו שוב' },
    final: { links: [{ label: 'למדריך', url: 'https://example.com/guide' }] },
  }
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Gated DM','dm','{מדריך}','{}','phrase','הנה המדריך',50,true,${sql.json(steps)},now()-interval '1 minute')
    returning id`
  let n = 0
  const ev = (person, body) => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind: 'dm',
    external: 'd' + ++n,
    media: '',
    body,
    time: Date.now(),
  })
  const step = async (...events) => {
    await ingest(events)
    for (let i = 0; i < 50; i++) {
      await sql`update mychats.events set next_attempt=now()-interval '1 second'
        where status='queued' and next_attempt>now() and kind<>'followup'`
      const [{ c }] =
        await sql`select count(*)::int as c from mychats.events where status='queued' and kind<>'followup'`
      if (!c) return
      await drain()
    }
    throw Error('queue never emptied')
  }

  // Dana asks, types the button, types "I followed" before following, then follows.
  await step(ev('1', 'מדריך'))
  await step(ev('1', 'כן, שלחו'))
  await step(ev('1', 'עקבתי'))
  followers.add('1')
  await step(ev('1', 'עקבתי'))
  // Omer asked 40 days ago and types the button today, not following yet.
  await step(ev('2', 'מדריך'))
  await sql`update mychats.events e set occurred=occurred-interval '40 days',created=created-interval '40 days'
    from mychats.threads t where t.id=e.thread and t.person='2'`
  await step(ev('2', 'כן, שלחו'))
  const steps30 =
    await sql`select e.step, e.status from mychats.events e join mychats.threads t on t.id=e.thread
    where t.person='2' and e.created > now() - interval '1 day'`
  assert.deepEqual(
    steps30.map((r) => ({ ...r })),
    [{ step: 'follow', status: 'accepted' }],
  )

  const month = await detail(sql, rule.id, '30')
  assert.deepEqual(
    {
      commented: month.commented,
      dm: month.dm,
      tapped: month.tapped,
      link: month.link,
      asked: month.asked,
      followed: month.followed,
    },
    { commented: 1, dm: 1, tapped: 1, link: 1, asked: 1, followed: 1 },
  )
  const all = await detail(sql, rule.id, 'all')
  assert.deepEqual(
    { commented: all.commented, dm: all.dm, tapped: all.tapped, link: all.link, asked: all.asked },
    { commented: 2, dm: 2, tapped: 2, link: 1, asked: 2 },
  )
  assert.deepEqual(
    (await overview(sql)).find((r) => r.id === rule.id),
    { id: rule.id, commented: 1, dm: 1, replied: 1, clicked: 0, others: 0 },
  )
})
