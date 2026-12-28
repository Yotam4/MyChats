import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// A follow-gated Reel with both follow-ups on and 300 commenters. Each group checks one path of
// spec § 7; nobody may get a reminder or a nudge twice.
test('follow-ups: 300 commenters, one reminder and one nudge at most, each only when wanted', async (t) => {
  const { sql, handler } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const steps = {
    open: { text: 'היי! לחצו למטה ואשלח לכם את המפה', button: 'שלחו לי את המפה' },
    gate: {
      text: 'כמעט! עקבו אחרינו ואז לחצו למטה',
      button: 'עקבתי ✅',
      again: 'עוד לא רואים את המעקב. עקבו ונסו שוב',
      remind: { text: 'רק מזכירים 🙂 עקבו אחרינו ולחצו על הכפתור, ונשלח לכם את הקישור', after: 60 },
    },
    final: {
      links: [{ label: 'למפה', url: 'https://example.com/map' }],
      nudge: { text: 'הקישור עדיין מחכה לך 👇', after: 180 },
    },
  }
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Trail map','comment','{מפה}','{}','phrase','הנה המפה',50,true,${sql.json(steps)},now()-interval '1 minute')
    returning id`
  const OPEN = 'mc:open:' + rule.id
  const FOLLOWED = 'mc:followed:' + rule.id

  const followers = new Set()
  const byComment = new Map()
  const got = new Map() // person -> kinds received, in order
  const linkOf = new Map() // person -> the tracked link they got
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const body = JSON.parse(init.body)
      const person = body.recipient.comment_id
        ? byComment.get(body.recipient.comment_id)
        : body.recipient.id
      const p = body.message.attachment?.payload
      const b = p?.buttons[0]
      const kind = !p
        ? 'text'
        : b.payload === OPEN
          ? 'opening'
          : b.payload === FOLLOWED
            ? {
                [steps.gate.text]: 'follow',
                [steps.gate.again]: 'again',
                [steps.gate.remind.text]: 'REMIND',
              }[p.text]
            : b.url
              ? p.text === steps.final.nudge.text
                ? 'NUDGE'
                : 'link'
              : '?'
      if (b?.url) {
        assert.match(b.url, /\/functions\/v1\/mychats\/l\/[0-9A-Za-z]{8}$/, 'tracked')
        if (kind === 'link') linkOf.set(person, b.url)
      }
      if (!got.has(person)) got.set(person, [])
      got.get(person).push(kind)
      return Response.json({ message_id: 'm' + Math.random() })
    }
    if (url.searchParams.get('fields') === 'is_user_follow_business')
      return Response.json({ is_user_follow_business: followers.has(path) })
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
    const e = ev(p, 'comment', 'מפה בבקשה', { media })
    byComment.set(e.external, p)
    return e
  }
  const tapOpen = (p) => ev(p, 'tap', steps.open.button, { payload: OPEN })
  const tapFollowed = (p) => ev(p, 'tap', steps.gate.button, { payload: FOLLOWED })
  // Everything due now; follow-ups wait for their time (we move the clock with `later`).
  async function run() {
    for (let i = 0; i < 200; i++) {
      await sql`update mychats.events set next_attempt=now()-interval '1 second'
        where status='queued' and kind<>'followup' and next_attempt>now()`
      const [{ c }] = await sql`select count(*)::int as c from mychats.events
        where status='queued' and (next_attempt is null or next_attempt<=now())`
      if (!c) return
      await drain()
    }
    throw Error('queue never emptied')
  }
  // `minutes` pass for the follow-ups (and for everyone's reply window).
  async function later(minutes) {
    const gap = minutes + ' minutes'
    await sql`update mychats.events set next_attempt=next_attempt-${gap}::interval,occurred=occurred-${gap}::interval
      where status='queued' and kind='followup'`
    await sql`update mychats.threads set last_dm=last_dm-${gap}::interval where last_dm is not null`
    await run()
  }
  const click = (p, ua = 'Mozilla/5.0 (iPhone) Instagram 312.0') =>
    handler(
      new Request(linkOf.get(p).replace('https://test.invalid/functions/v1', 'https://test.invalid'), {
        headers: { 'user-agent': ua },
      }),
    )

  const ids = (from, count) => Array.from({ length: count }, (_, i) => String(from + i))
  const G = {
    'follower, clicks': ids(1000, 60),
    'follower, never clicks': ids(1100, 40),
    'follows meanwhile, no tap': ids(2000, 25),
    'never follows': ids(2100, 25),
    'never follows, then follows + taps after reminder': ids(2200, 15),
    'follows + taps before reminder': ids(3000, 30),
    'window closes first': ids(4000, 30),
    'comments again mid-wait': ids(5000, 20),
    'never taps the opening': ids(6000, 20),
    'follower, link preview bot only': ids(7000, 35),
  }
  for (const p of [
    ...G['follower, clicks'],
    ...G['follower, never clicks'],
    ...G['follower, link preview bot only'],
  ])
    followers.add(p)
  const everyone = Object.values(G).flat()
  assert.equal(everyone.length, 300)

  // 1. 300 comments; everyone but one group taps the opening message.
  await ingest(everyone.map((p) => comment(p)))
  await run()
  await ingest(everyone.filter((p) => !G['never taps the opening'].includes(p)).map(tapOpen))
  await run()
  await later(1) // follow checks are done

  // 2. Before the reminder is due: some follow and tap; some follow without tapping; some
  //    clicks (and a bot that is not a click); a window that will close; new comments.
  for (const p of G['follower, clicks']) assert.equal((await click(p)).status, 302)
  for (const p of G['follower, link preview bot only']) await click(p, 'facebookexternalhit/1.1')
  G['follows + taps before reminder'].forEach((p) => followers.add(p))
  await ingest(G['follows + taps before reminder'].map(tapFollowed))
  await run()
  await later(1)
  G['follows meanwhile, no tap'].forEach((p) => followers.add(p))
  const closing = G['window closes first']
  await sql`update mychats.threads set last_dm=now()-interval '23 hours 30 minutes' where person in ${sql(closing)}`
  await ingest(G['comments again mid-wait'].map((p) => comment(p, '91')))
  await run()

  // 3. 60 minutes: reminders. 4. Later a group follows and taps. 5. 180 more: nudges.
  await later(60)
  G['never follows, then follows + taps after reminder'].forEach((p) => followers.add(p))
  await ingest(G['never follows, then follows + taps after reminder'].map(tapFollowed))
  await run()
  await later(1)
  await later(180)
  await later(180) // nudges for those who got the link from a reminder

  const expect = {
    'follower, clicks': 'opening link',
    'follower, never clicks': 'opening link NUDGE',
    'follows meanwhile, no tap': 'opening follow link NUDGE',
    'never follows': 'opening follow REMIND',
    'never follows, then follows + taps after reminder': 'opening follow REMIND link NUDGE',
    'follows + taps before reminder': 'opening follow link NUDGE',
    'window closes first': 'opening follow',
    'comments again mid-wait': 'opening follow opening',
    'never taps the opening': 'opening',
    'follower, link preview bot only': 'opening link NUDGE',
  }
  const results = []
  for (const [group, people] of Object.entries(G)) {
    const seen = new Map()
    for (const p of people) {
      const k = (got.get(p) ?? []).join(' ')
      seen.set(k, (seen.get(k) ?? 0) + 1)
    }
    results.push({
      group,
      people: people.length,
      got: [...seen.keys()].join(' | '),
      expected: expect[group],
    })
  }
  console.table(results)
  for (const r of results) assert.equal(r.got, r.expected, r.group)

  // Nobody twice; skips are logged as resolved, never left for review.
  for (const [p, kinds] of got) {
    assert.ok(kinds.filter((k) => k === 'REMIND').length <= 1, p)
    assert.ok(kinds.filter((k) => k === 'NUDGE').length <= 1, p)
  }
  const skips = await sql`select reason,outcome,count(*)::int as n from mychats.events
    where kind='followup' and status='skipped' group by reason,outcome order by reason`
  console.table(skips.map((r) => ({ ...r })))
  assert.ok(skips.every((r) => r.outcome === 'resolved'))
  const by = Object.fromEntries(skips.map((r) => [r.reason, r.n]))
  assert.equal(by['Clicked the link'], 60)
  assert.equal(by['Already got the link'], 30)
  assert.equal(by['24-hour window closed'], 30)
  assert.equal(by['Steps started over'], 20)
  // Follow-ups never touched the private-reply budget or the review queue.
  const [{ open }] =
    await sql`select count(*)::int as open from mychats.events where kind='followup' and outcome='open'
      and status not in ('queued','sending','accepted')`
  assert.equal(open, 0)

  // Stats: people, once per step, as each group's path above says.
  const { detail, overview } = await import('../supabase/functions/mychats/stats.ts')
  const stats = await detail(sql, rule.id, '30')
  console.table([
    { ...stats, choices: JSON.stringify(stats.choices), links: JSON.stringify(stats.links) },
  ])
  assert.deepEqual(
    { ...stats },
    {
      commented: 300,
      dm: 300,
      replied: 300,
      tapped: 280,
      // 60 + 40 + 35 followers, 25 meanwhile, 30 before and 15 after the reminder.
      link: 205,
      // The link-preview bot is not a person clicking.
      clicked: 60,
      asked: 145,
      followed: 70,
      public: 0,
      reminders: 40,
      nudges: 145,
      others: 0,
      nudge_clicked: 0,
      choices: [{ choice: 0, people: 205, clicked: 60 }],
      links: [{ url: 'https://example.com/map', people: 60, clicks: 60 }],
      skipped: [],
    },
  )
  assert.deepEqual(await overview(sql), [
    { id: rule.id, commented: 300, dm: 300, replied: 300, clicked: 60, others: 0 },
  ])
  // A range before any of it: nothing.
  await sql`update mychats.events set created=created-interval '8 days',occurred=occurred-interval '8 days'`
  assert.equal((await detail(sql, rule.id, '7')).commented, 0)
  assert.equal((await detail(sql, rule.id, 'all')).clicked, 60)
})
