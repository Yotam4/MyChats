import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// A trail Reel whose opening message offers three choices: the map, the gear list and
// parking (no link). Follow first; a nudge after the link.
test('choice buttons: each choice once, the tapped one after the follow, old buttons still work', async (t) => {
  const { sql } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`
  const steps = {
    open: {
      text: 'היי! מה לשלוח לך? 👇',
      button: 'מפת המסלול',
      more: [
        {
          id: 1,
          button: 'רשימת ציוד',
          reply: 'זה מה שכדאי לקחת 🎒',
          links: [{ label: 'לרשימה', url: 'https://example.com/gear' }],
        },
        { id: 2, button: 'איפה חונים', reply: 'חונים בחניון הכחול ליד הכניסה', links: [] },
      ],
    },
    gate: {
      text: 'כמעט! עקבו אחרינו ואז לחצו למטה',
      button: 'עקבתי ✅',
      again: 'עוד לא רואים את המעקב. עקבו ונסו שוב',
    },
    final: {
      links: [{ label: 'למפה', url: 'https://example.com/map' }],
      nudge: { text: 'הקישור עדיין מחכה לך 👇', after: 60 },
    },
  }
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Trail kit','comment','{מסלול}','{}','phrase','הנה המפה של המסלול 👇',50,true,${sql.json(steps)},now()-interval '1 minute')
    returning id`
  const OPEN = (n) => 'mc:open:' + rule.id + (n ? ':' + n : '')
  const FOLLOWED = 'mc:followed:' + rule.id

  // Runs while a follow check is out with Instagram.
  let checkHook = async () => {}
  // Runs while a message is out with Instagram.
  let sendHook = async () => {}
  const followers = new Set()
  const byComment = new Map()
  const sent = new Map() // person -> messages
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const body = JSON.parse(init.body)
      const person = body.recipient.comment_id
        ? byComment.get(body.recipient.comment_id)
        : body.recipient.id
      const p = body.message.attachment?.payload
      const refused = await sendHook(person, p?.text ?? body.message.text)
      if (refused) return refused
      if (!sent.has(person)) sent.set(person, [])
      sent
        .get(person)
        .push({ text: p?.text ?? body.message.text, buttons: (p?.buttons ?? []).map((b) => b.title) })
      return Response.json({ message_id: 'm' + Math.random() })
    }
    if (url.searchParams.get('fields') === 'is_user_follow_business') {
      await checkHook(path)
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
    const e = ev(p, 'comment', 'מסלול בבקשה', { media })
    byComment.set(e.external, p)
    return e
  }
  const tap = (p, choice) => ev(p, 'tap', 'x', { payload: OPEN(choice) })
  // Run what is due now; follow checks wait a few seconds, follow-ups an hour (not run here).
  async function run() {
    for (let i = 0; i < 100; i++) {
      await sql`update mychats.events set next_attempt=now()-interval '1 second'
        where status='queued' and next_attempt>now() and kind<>'followup'`
      const [{ c }] =
        await sql`select count(*)::int as c from mychats.events where status='queued' and kind<>'followup'`
      if (!c) return
      await drain()
    }
    throw Error('queue never emptied')
  }
  const texts = (p) => (sent.get(p) ?? []).map((m) => m.text)
  const step = async (...evs) => {
    for (const e of evs) {
      await ingest([e])
      await run()
    }
  }

  // Dana already follows. Noa doesn't yet. Omer follows and types a title instead of tapping.
  followers.add('100')
  followers.add('300')
  await step(comment('100'), comment('200'), comment('300'))
  for (const p of ['100', '200', '300'])
    assert.deepEqual(sent.get(p)[0].buttons, ['מפת המסלול', 'רשימת ציוד', 'איפה חונים'])

  // Dana: gear first (after the follow check), then the map at once, gear again stays quiet,
  // then parking. Each reply once.
  await step(tap('100', 1), tap('100', 0), tap('100', 1), tap('100', 2))
  assert.deepEqual(texts('100').slice(1), [
    'זה מה שכדאי לקחת 🎒',
    'הנה המפה של המסלול 👇',
    'חונים בחניון הכחול ליד הכניסה',
  ])
  assert.deepEqual(sent.get('100')[1].buttons, ['לרשימה'])
  const [quiet] =
    await sql`select reason,outcome from mychats.events e join mychats.threads t on t.id=e.thread
    where t.person='100' and e.kind='tap' and e.status='skipped'`
  assert.deepEqual({ ...quiet }, { reason: 'Link already sent', outcome: 'resolved' })

  // Noa taps the map: asked to follow. She taps gear instead (counts as "I followed"):
  // not yet. She follows and taps "I followed": she gets gear, the newest choice.
  await step(tap('200', 0), tap('200', 1))
  assert.deepEqual(texts('200').slice(1), [steps.gate.text, steps.gate.again])
  followers.add('200')
  await step(ev('200', 'tap', 'עקבתי ✅', { payload: FOLLOWED }))
  assert.equal(texts('200').at(-1), 'זה מה שכדאי לקחת 🎒')
  // Now that she follows, the map goes out at once, without another check.
  followers.delete('200')
  await step(tap('200', 0))
  assert.equal(texts('200').at(-1), 'הנה המפה של המסלול 👇')

  // Omer types "איפה חונים?" as a DM: that's the parking button.
  await step(ev('300', 'dm', 'איפה חונים?'))
  assert.equal(texts('300').at(-1), 'חונים בחניון הכחול ליד הכניסה')

  // The nudge waits once per person, with the links of the last reply that had links.
  const nudges =
    await sql`select t.person,e.choice from mychats.events e join mychats.threads t on t.id=e.thread
    where e.kind='followup' and e.step='nudge' and e.status='queued' order by t.person`
  assert.deepEqual(
    nudges.map((r) => [r.person, r.choice ?? 0]),
    [
      ['100', 0],
      ['200', 0],
    ],
  )
  // Noa's nudge is due: it carries the map's link.
  await sql`update mychats.events e set next_attempt=now()-interval '1 second' from mychats.threads t
    where t.id=e.thread and t.person='200' and e.kind='followup'`
  await drain()
  assert.deepEqual(sent.get('200').at(-1), { text: 'הקישור עדיין מחכה לך 👇', buttons: ['למפה'] })

  // The owner removes the gear list (the middle button): an old gear button gets nothing and
  // goes to review; an old parking button still gets parking, not the next choice along.
  const fewer = { ...steps, open: { ...steps.open, more: steps.open.more.slice(1) } }
  await sql`update mychats.rules set steps=${sql.json(fewer)} where id=${rule.id}`
  await step(comment('400'))
  followers.add('400')
  await step(tap('400', 1))
  const [gone] =
    await sql`select reason,outcome from mychats.events e join mychats.threads t on t.id=e.thread
    where t.person='400' and e.kind='tap'`
  assert.deepEqual({ ...gone }, { reason: 'Button no longer in this automation', outcome: 'open' })
  await step(tap('400', 2))
  assert.equal(texts('400').at(-1), 'חונים בחניון הכחול ליד הכניסה')
  // A button sent before choices existed (no :n) is still the map.
  await step(tap('400', 0))
  assert.equal(texts('400').at(-1), 'הנה המפה של המסלול 👇')

  // A tap on another choice while the follow check is out with Instagram: the check sends
  // the first choice, then the newer one goes out too, once.
  await sql`update mychats.rules set steps=${sql.json(steps)} where id=${rule.id}`
  await step(comment('500'))
  checkHook = async (person) => {
    if (person !== '500') return
    checkHook = async () => {}
    followers.add('500')
    await ingest([tap('500', 2)])
  }
  await step(tap('500', 1))
  await run()
  assert.deepEqual(texts('500').slice(1), ['זה מה שכדאי לקחת 🎒', 'חונים בחניון הכחול ליד הכניסה'])
  const [during] = await sql`select reason from mychats.events e join mychats.threads t on t.id=e.thread
    where t.person='500' and e.kind='tap' and e.status='skipped'`
  assert.equal(during.reason, 'Already checking')

  // A tap on another choice while the first one's link is out with Instagram (the check
  // is done): it goes out after it, once, not twice.
  await step(comment('600'))
  followers.add('600')
  sendHook = async (person, text) => {
    if (person !== '600' || text !== 'זה מה שכדאי לקחת 🎒') return
    sendHook = async () => {}
    await ingest([tap('600', 2)])
    await drain()
  }
  await step(tap('600', 1))
  await run()
  assert.deepEqual(texts('600').slice(1), ['זה מה שכדאי לקחת 🎒', 'חונים בחניון הכחול ליד הכניסה'])

  // The same, but Instagram refuses A's send once (an outage): sent again, it is still A, then B.
  await step(comment('700'))
  followers.add('700')
  sendHook = async (person, text) => {
    if (person !== '700' || text !== 'זה מה שכדאי לקחת 🎒') return
    sendHook = async () => {}
    await ingest([tap('700', 2)])
    // A 503 from Meta's edge: the request never reached the API, so it is sent again.
    return new Response('Service Unavailable', { status: 503 })
  }
  await step(tap('700', 1))
  await run()
  assert.deepEqual(texts('700').slice(1), ['זה מה שכדאי לקחת 🎒', 'חונים בחניון הכחול ליד הכניסה'])

  // After the steps, typing a reply they already got is a DM like any other: it goes to the
  // DM automation for that word, not swallowed as a repeat tap.
  await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,updated)
    values('instagram','11','Parking DM','dm','{חונים}','{}','phrase','החניה פתוחה מ-6 בבוקר',50,true,now()-interval '1 minute')`
  await step(ev('500', 'dm', 'איפה חונים'))
  assert.equal(texts('500').at(-1), 'החניה פתוחה מ-6 בבוקר')

  // A new comment (on another Reel) starts over: the choice from before no longer waits.
  const choiceOf = async (p) =>
    (
      await sql`select f.choice from mychats.flows f join mychats.threads t on t.id=f.thread
      where t.person=${p}`
    )[0].choice
  assert.notEqual(await choiceOf('500'), 0)
  await ingest([comment('500', '91')])
  assert.equal(await choiceOf('500'), 0)

  console.table(
    [...sent].map(([person, msgs]) => ({
      person,
      messages: msgs.map((m) => m.text.slice(0, 18)).join(' | '),
    })),
  )
  const { detail } = await import('../supabase/functions/mychats/stats.ts')
  const stats = await detail(sql, rule.id, '30')
  // Stats count people per choice: the map went to 100, 200, 400; the gear list to 100, 200,
  // 500, 600, 700; parking to all but 200. Person 500's typed "איפה חונים" belongs to Parking DM.
  assert.deepEqual(
    { ...stats, choices: stats.choices.map((c) => [c.choice, c.people]) },
    {
      commented: 7,
      dm: 7,
      replied: 7,
      tapped: 7,
      link: 7,
      clicked: 0,
      asked: 1,
      followed: 1,
      public: 0,
      reminders: 0,
      nudges: 1,
      others: 0,
      nudge_clicked: 0,
      choices: [
        [0, 3],
        [1, 5],
        [2, 6],
      ],
      links: [],
      skipped: [],
    },
  )
})
