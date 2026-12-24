import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'
import { chatList, strangers } from './chats.mjs'

// A viral post during an outage: 2,500 comments, some already answered by ManyChat, by hand,
// publicly or live in MyChats. Catch-up must answer everyone else exactly once.
const HOUR = 3600000
const DAY = 24 * HOUR
const person = (p) => String(100000 + p)
const graphTime = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+0000')
const words = ['link', 'לינק', 'קישור בבקשה', 'LINK 🙏', 'אפשר לינק?']

test('catch-up answers a viral post once per person, after live replies', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const settle = () => Promise.allSettled(pending.splice(0))
  const { drain, ingest, PUBLIC_BUDGET } = await import('../supabase/functions/mychats/store.ts')
  const { step, advance } = await import('../supabase/functions/mychats/batches.ts')
  const { saveSecret } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    expires=now()+interval '50 days' where channel='instagram'`
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,media)
    values('instagram','11','Spring guide','comment','{link,לינק,קישור}','{}','phrase','Here is the guide',1,true,'25')
    returning id,revision`
  const now = Date.now()
  const timing = {}
  let mark = Date.now()
  const lap = (name) => {
    timing[name] = Date.now() - mark + ' ms'
    mark = Date.now()
  }

  // Post 25: comments 1..2300 in the last 6.4 days by people 1..2000 (people 1..300 commented
  // twice), comments 2301..2500 older than 7 days by people 2001..2200 (one each).
  const comments = []
  for (let i = 1; i <= 2500; i++) {
    const recent = i <= 2300
    comments.push({
      id: 'c' + i,
      p: recent ? ((i - 1) % 2000) + 1 : i - 300,
      at: recent ? now - HOUR - i * 4 * 60000 : now - 8 * DAY - i * 60000,
      text: i % 25 === 0 && i <= 1000 ? 'וואו איזה מקום' : words[i % words.length],
    })
  }
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k)
  const dmByManyChat = new Set(range(1001, 1040))
  const answeredPublicly = new Set(range(1101, 1130))
  const optedOut = range(1201, 1220)
  const withPerson = range(1221, 1225)
  const repliedInMyChats = range(1301, 1310)
  const skippedDuringOutage = range(1401, 1415)
  // The account's own replies in the comment list are never answered.
  for (let k = 1; k <= 5; k++)
    comments.push({ id: 'own' + k, p: null, at: now - k * HOUR, text: 'Sent you a DM!' })
  comments.sort((a, b) => b.at - a.at)
  const byPerson = new Map(comments.filter((c) => c.p).map((c) => [person(c.p), c]))

  const thread = async (p, extra = {}) =>
    (
      await sql`insert into mychats.threads(channel,account,person,label,destination,stopped,paused)
      values('instagram','11',${person(p)},${'user' + p},${person(p)},${!!extra.stopped},${!!extra.paused})
      returning id`
    )[0].id
  for (const p of optedOut) await thread(p, { stopped: true })
  for (const p of withPerson) await thread(p, { paused: true })
  for (const p of repliedInMyChats) {
    const id = await thread(p)
    await sql`insert into mychats.events(thread,external,kind,media,body,occurred,reply,status,claimed,rule_id)
      values(${id},${'earlier' + p},'comment','25','link',now()-interval '6 days','Here is the guide','accepted',now()-interval '6 days',${rule.id})`
  }
  for (const p of skippedDuringOutage) {
    const id = await thread(p)
    await sql`insert into mychats.events(thread,external,kind,media,body,occurred,reply,status,reason,rule_id)
      values(${id},${'c' + p},'comment','25','link',${new Date(comments.find((c) => c.id === 'c' + p).at)},
        'Here is the guide','skipped','Reply expired',${rule.id})`
  }
  // Person 1501's comment was answered live while the scan ran.
  {
    const id = await thread(1501)
    await sql`insert into mychats.events(thread,external,kind,media,body,occurred,reply,status,claimed,rule_id)
      values(${id},'c1501','comment','25','link',now(),'Here is the guide','accepted',now(),${rule.id})`
  }

  // Fake Graph API.
  let hour = 0
  const privateSent = [] // { comment, hour }
  const publicSent = [] // { comment, text, hour }
  let lookups = 0
  // ManyChat answered these after the comment; person 1041 only got a DM long before. The account
  // also wrote to 60 people who never commented, just now.
  const chats = [
    ...strangers(60, now - HOUR),
    ...[...dmByManyChat].map((p) => ({
      person: person(p),
      messages: [{ from: '11', at: byPerson.get(person(p)).at + 60000 }],
    })),
    { person: person(1041), messages: [{ from: '11', at: byPerson.get(person(1041)).at - DAY }] },
  ]
  let small = []
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (url.href === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (path === '11/media')
      return Response.json({ data: ['25', '26', '27'].map((id) => ({ id, caption: 'post ' + id })) })
    const page = path.match(/^(\d+)\/comments$/)
    if (page) {
      const list = page[1] === '25' ? comments : page[1] === '27' ? small : []
      const from = Number(url.searchParams.get('after') ?? 0)
      const data = list.slice(from, from + 100).map((c) => ({
        id: c.id,
        from: c.p ? { id: person(c.p), username: 'user' + c.p } : { id: '11', username: 'ela.maayan' },
        text: c.text,
        timestamp: graphTime(c.at),
        ...(answeredPublicly.has(c.p) ? { replies: { data: [{ from: { id: '11' } }] } } : {}),
      }))
      const more = from + 100 < list.length
      return Response.json({
        data,
        paging: more ? { cursors: { after: String(from + 100) }, next: 'https://next' } : {},
      })
    }
    if (path === '11/conversations') {
      lookups++
      // While post 27 is checked, Instagram hides DM history.
      if (small.length)
        return Response.json({ error: { code: 10, message: 'Permission denied' } }, { status: 400 })
      return chatList(url, chats)
    }
    if (path === '11/messages') {
      privateSent.push({ comment: JSON.parse(init.body).recipient.comment_id, hour })
      return Response.json({ message_id: 'm' + privateSent.length })
    }
    const reply = path.match(/^(.+)\/replies$/)
    if (reply && init.method === 'POST') {
      publicSent.push({ comment: reply[1], text: JSON.parse(init.body).message, hour })
      return Response.json({ id: 'r' + publicSent.length })
    }
    throw Error('Network access blocked for fixture: ' + url.href)
  })
  const api = async (action, body) => {
    const r = await request(action, body)
    const data = await r.json()
    assert.equal(r.status, 200, action + ' ' + JSON.stringify(data))
    return data
  }

  // Scan and check, the way the one-minute worker does it.
  const { id } = await api('batch-start', { media: '25' })
  await settle()
  assert.equal((await request('batch-start', { media: '25' })).status, 409, 'one catch-up per post')
  let steps = 0
  for (;;) {
    await step(id)
    steps++
    const [b] = await sql`select status from mychats.batches where id=${id}`
    if (b.status === 'ready') break
    assert.ok(steps < 60, 'scan and check finish')
  }
  lap('scan + check')
  const [batch] = await sql`select * from mychats.batches where id=${id}`
  assert.equal(batch.scanned, 2505)
  assert.equal(batch.dm_check, 'ok')
  // The account's chat list is read once, in pages: not once per person.
  assert.ok(lookups <= 8, lookups + ' chat pages')
  assert.equal(batch.checked, batch.people)

  const options = {
    rule_id: rule.id,
    custom_reply: null,
    since: null,
    public_enabled: true,
    public_texts: [
      'Sent you the guide! Can’t see it? DM us “link” 💧',
      'Missed you earlier, sorry! Message us “link” and we’ll send it',
      'Here for the guide? DM us the word “link”',
    ],
  }
  const { groups } = await api('batch-preview', { id, options })
  const counts = Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, g.count]))
  // Worked out from the data above, not from the code:
  //   1,999 people with a recent comment (person 1501 was answered live) and 200 older ones.
  //   answered: 40 DM'd by ManyChat + 10 answered in MyChats. publicly: 30. out: 20 + 5.
  //   nomatch: 40 comments (multiples of 25 up to 1,000); 12 of those people (25…300) also have
  //   an older matching comment, which gets the reply. repeat: 300 second comments − 12 = 288.
  //   send: 2,000 − 1 − 50 − 30 − 25 − 28 = 1,866. public: 200.
  const expected = {
    send: 1866,
    public: 200,
    answered: 50,
    publicly: 30,
    out: 25,
    nomatch: 40,
    repeat: 288,
  }
  assert.deepEqual(counts, expected)
  assert.ok(groups.answered.sample.some((s) => s.note === 'Already got a DM from you'))
  assert.ok(groups.answered.sample.some((s) => s.note === 'Already got a reply from MyChats'))
  // An earlier start time moves older comments out.
  const later = await api('batch-preview', {
    id,
    options: { ...options, since: new Date(now - 3 * DAY).toISOString() },
  })
  assert.ok(later.groups.before.count > 1000)
  assert.equal(later.groups.public, undefined)

  // Held comments are not activity yet.
  const ws = await api('workspace', {})
  assert.ok(!ws.events.some((e) => e.status === 'held'))
  assert.equal(ws.batches[0].status, 'ready')
  assert.equal(ws.batches[0].counts['held:private'], 2499)

  lap('preview + workspace')
  // Confirm, then send under a fake clock: each "hour" frees the hourly budget.
  const confirmed = await api('batch-confirm', { id, options })
  await settle()
  assert.deepEqual(confirmed, { private: 1866, public: 200, skipped: 433 })
  assert.equal((await request('batch-confirm', { id, options })).status, 409, 'confirm once')
  const sentBefore = () => privateSent.length + publicSent.length
  let liveAt = null
  let paused = false
  for (let rounds = 0; ; rounds++) {
    assert.ok(rounds < 400, 'sending finishes')
    await settle()
    if (hour === 1 && liveAt === null) {
      // A new comment arrives mid catch-up: it goes out next.
      await ingest([
        {
          channel: 'instagram',
          account: '11',
          person: person(5000),
          destination: person(5000),
          label: 'new.fan',
          kind: 'comment',
          external: 'live-1',
          media: '25',
          body: 'link',
          time: Date.now(),
        },
      ])
      liveAt = privateSent.length
    }
    if (hour === 2 && !paused) {
      paused = true
      await api('batch-pause', { id })
      const at = sentBefore()
      await drain()
      assert.equal(sentBefore(), at, 'nothing sends while paused')
      assert.equal((await request('batch-pause', { id })).status, 409)
      await api('batch-resume', { id })
      await settle()
    }
    const before = sentBefore()
    await drain()
    if (liveAt !== null && privateSent.length > liveAt)
      assert.equal(privateSent[liveAt].comment, 'live-1', 'live comment first')
    const [{ n }] = await sql`select count(*)::int as n from mychats.events where status='queued'`
    if (!n) break
    if (sentBefore() === before) {
      hour++
      await sql`update mychats.events set claimed=claimed-interval '1 hour' where claimed is not null`
    }
  }
  await settle()
  await advance()
  lap('send')

  // Exactly once: every planned comment, no comment twice, no person twice on the post.
  const privateComments = privateSent.map((s) => s.comment)
  assert.equal(new Set(privateComments).size, privateComments.length)
  assert.equal(privateComments.length, 1866 + 1)
  const repliedPeople = privateComments
    .filter((c) => c !== 'live-1')
    .map((c) => comments.find((x) => x.id === c).p)
  assert.equal(new Set(repliedPeople).size, 1866, 'one DM per person')
  assert.ok(!privateComments.some((c) => ['c1501', 'c1001', 'c1101'].includes(c)))
  assert.ok(privateComments.includes('c1401'), 'comment skipped during the outage is answered')
  assert.ok(privateComments.includes('c1041'), 'a DM before the comment is not an answer')
  assert.equal(publicSent.length, 200)
  assert.equal(new Set(publicSent.map((s) => s.comment)).size, 200)
  assert.deepEqual(
    options.public_texts.map((text) => publicSent.filter((s) => s.text === text).length),
    [67, 67, 66],
  )
  const perHour = (list) => list.reduce((m, s) => ((m[s.hour] = (m[s.hour] ?? 0) + 1), m), {})
  const privateHours = perHour(privateSent)
  const publicHours = perHour(publicSent)
  for (const n of Object.values(privateHours)) assert.ok(n <= 741)
  for (const n of Object.values(publicHours)) assert.ok(n <= PUBLIC_BUDGET)
  const [done] = await sql`select status from mychats.batches where id=${id}`
  assert.equal(done.status, 'done')
  const after = await api('workspace', {})
  assert.equal(after.batches[0].counts['accepted:private'], 1866)
  assert.equal(after.batches[0].counts['accepted:public'], 200)
  assert.ok(
    !after.events.some((e) => e.status === 'skipped' && e.reason === 'Replied to their newer comment'),
  )
  // Stats count the catch-up in people: the 200 older ones were answered in public only (no
  // DM), and the 28 people whose only comment had none of the words are not in the numbers.
  const stats = await api('stats', { id: rule.id, range: 'all' })
  const [own] = await sql`select
      count(distinct thread) filter (where status='accepted' and action='private')::int as dm,
      count(distinct thread) filter (where coalesce(reason not in ('No matching words','Before the start time'), true))::int as commented
    from mychats.events where rule_id=${rule.id} and kind='comment'`
  assert.equal(stats.dm, own.dm)
  assert.equal(stats.commented, own.commented)
  assert.ok(stats.dm >= 1866)
  assert.ok(stats.public >= 200)
  assert.ok(stats.skipped.some((r) => r.reason === 'Public reply only' && r.people === 200))
  assert.ok(!stats.skipped.some((r) => r.reason === 'No matching words'))
  const noMatchOnly = await sql`select distinct thread from mychats.events where rule_id=${rule.id}
    and kind='comment' except select distinct thread from mychats.events where rule_id=${rule.id}
    and kind='comment' and coalesce(reason <> 'No matching words', true)`
  assert.equal(noMatchOnly.length, 28)
  // Scanning the post again holds those comments for review (reason cleared, automation kept):
  // still not in the numbers.
  await sql`update mychats.events set status='held',reason=null where rule_id=${rule.id}
    and reason='No matching words'`
  const again = await api('stats', { id: rule.id, range: 'all' })
  assert.equal(again.commented, stats.commented)
  await sql`update mychats.events set status='skipped',reason='No matching words' where rule_id=${rule.id}
    and status='held'`

  // Post 27: Instagram hides DM history, a live comment leaves the catch-up, cancel skips the rest.
  small = range(1, 6).map((k) => ({
    id: 's' + k,
    p: 3000 + k,
    at: now - k * HOUR,
    text: 'link',
  }))
  await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled)
    values('instagram','11','Any post','comment','{link}','{}','phrase','Here you go',0,true)`
  const second = (await api('batch-start', { media: '27' })).id
  await settle()
  await step(second)
  await ingest([
    {
      channel: 'instagram',
      account: '11',
      person: person(3001),
      destination: person(3001),
      label: 'user3001',
      kind: 'comment',
      external: 's1',
      media: '27',
      body: 'link',
      time: Date.now(),
    },
  ])
  await step(second)
  const [hidden] = await sql`select status,dm_check from mychats.batches where id=${second}`
  assert.deepEqual(hidden, { status: 'ready', dm_check: 'unavailable' })
  const custom = {
    ...options,
    rule_id: null,
    custom_reply: 'Sorry for the wait!',
    public_enabled: false,
  }
  // Hold sending (as a rate limit would) so the cancel lands before anything goes out.
  await sql`update mychats.channels set throttled_until=now()+interval '1 hour' where channel='instagram'`
  assert.equal((await api('batch-confirm', { id: second, options: custom })).private, 5)
  await settle()
  await api('batch-cancel', { id: second })
  await sql`update mychats.channels set throttled_until=null where channel='instagram'`
  const sentSmall = privateSent.length
  await drain()
  assert.deepEqual(
    privateSent.slice(sentSmall).map((s) => s.comment),
    ['s1'],
    'only the live one',
  )
  const [left] =
    await sql`select count(*)::int as n from mychats.events where batch=${second} and reason='Catch-up cancelled'`
  assert.equal(left.n, 5)

  if (process.env.CATCHUP_TABLE)
    console.table({
      ...Object.fromEntries(Object.entries(expected).map(([k, v]) => ['preview ' + k, v])),
      'DM history lookups': lookups,
      'scan + check steps': steps,
      'private replies sent': privateSent.length - 1,
      'public replies posted': publicSent.length,
      'hours to send (fake clock)': hour + 1,
      'private per hour': JSON.stringify(privateHours),
      ...timing,
      'public per hour': JSON.stringify(publicHours),
    })
})
