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

// The cases review round 1 found: each one fails without its fix.
test('catch-up edge cases: cancel mid-scan, late webhooks, unreadable history, finishing', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const settle = () => Promise.allSettled(pending.splice(0))
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const { step, control } = await import('../supabase/functions/mychats/batches.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    expires=now()+interval '50 days' where channel='instagram'`
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled)
    values('instagram','11','Guide','comment','{link}','{}','phrase','Here',1,true) returning id`
  const now = Date.now()
  const posts = {
    // 250 comments over 3 pages; the owner cancels while page 2 is read.
    30: Array.from({ length: 250 }, (_, i) => ({
      id: 'a' + i,
      p: 1000 + i,
      at: now - HOUR - i * 60000,
    })),
    // Person 2001: the rest of a long chat can't be read. 2002: replied on page 2 of a long chat. 2003: 2 days old.
    31: [2001, 2002, 2003].map((p, i) => ({ id: 'b' + i, p, at: now - (p === 2003 ? 2 * DAY : HOUR) })),
    32: [{ id: 'z1', p: 3001, at: now - HOUR }],
    // The chat list is too slow at the usual page size while this post is checked.
    33: [4001, 4002].map((p, i) => ({ id: 'd' + i, p, at: now - HOUR - i * 60000 })),
    // 5001 was answered publicly under their older comment; their newer one must not get a DM.
    34: [
      { id: 'e-new', p: 5001, at: now - HOUR },
      { id: 'e-old', p: 5001, at: now - 3 * HOUR, publicly: true },
      { id: 'e-other', p: 5002, at: now - 2 * HOUR },
    ],
  }
  let onPage = () => {}
  let throttleSends = false
  let slowList = false
  const sizes = []
  const sends = []
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (url.href === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (path === '11/media') return Response.json({ data: Object.keys(posts).map((id) => ({ id })) })
    const page = path.match(/^(\d+)\/comments$/)
    if (page) {
      const from = Number(url.searchParams.get('after') ?? 0)
      await onPage(from)
      const list = posts[page[1]]
      return Response.json({
        data: list.slice(from, from + 100).map((c) => ({
          id: c.id,
          from: { id: person(c.p), username: 'u' + c.p },
          text: 'link',
          timestamp: graphTime(c.at),
          ...(c.publicly ? { replies: { data: [{ from: { id: '11' } }] } } : {}),
        })),
        paging: from + 100 < list.length ? { cursors: { after: String(from + 100) }, next: 'x' } : {},
      })
    }
    if (path === '11/conversations') {
      sizes.push(Number(url.searchParams.get('limit')))
      if (slowList && sizes.at(-1) > 5) return new Response('<html>503</html>', { status: 503 })
      // 20 newer messages from the person; anything older is on the next page.
      const long = (p) => ({
        person: person(p),
        id: 'conv-' + p,
        more: 'p2',
        messages: Array.from({ length: 20 }, (_, k) => ({ from: person(p), at: now - k * 1000 })),
      })
      return chatList(url, [...strangers(8, now), long(2001), long(2002)])
    }
    if (path === 'conv-2001/messages')
      return Response.json({ error: { code: 100, message: 'Gone' } }, { status: 400 })
    if (path === 'conv-2002/messages') {
      assert.equal(url.searchParams.get('after'), 'p2')
      return Response.json({ data: [{ from: { id: '11' }, created_time: graphTime(now - 10 * 60000) }] })
    }
    if (path === '11/messages') {
      if (throttleSends)
        return Response.json({ error: { code: 613, message: 'rate limit' } }, { status: 400 })
      sends.push(JSON.parse(init.body).recipient.comment_id)
      return Response.json({ message_id: 'm' + sends.length })
    }
    throw Error('Network access blocked for fixture: ' + url.href)
  })
  const api = async (action, body) => {
    const r = await request(action, body)
    const data = await r.json()
    assert.equal(r.status, 200, action + ' ' + JSON.stringify(data))
    return data
  }
  const batchOf = async (id) => (await sql`select * from mychats.batches where id=${id}`)[0]

  // 1. Cancel while a page is being read: the scan stops and stays cancelled.
  const first = (await api('batch-start', { media: '30' })).id
  onPage = async (from) => {
    if (from === 100) await control(first, 'cancel')
  }
  await settle()
  await step(first)
  onPage = () => {}
  const cancelled = await batchOf(first)
  assert.equal(cancelled.status, 'cancelled')
  const [held] =
    await sql`select count(*)::int as n from mychats.events where batch=${first} and status='held'`
  assert.equal(held.n, 0, 'no comment is left held by a cancelled scan')
  // A new catch-up on the same post takes those comments back.
  const again = (await api('batch-start', { media: '30' })).id
  await settle()
  while ((await batchOf(again)).status !== 'ready') await step(again)
  assert.equal((await batchOf(again)).scanned, 250)
  await api('batch-cancel', { id: again })

  // 2. One unreadable person does not switch the DM check off; a reply on page 2 counts.
  const second = (await api('batch-start', { media: '31' })).id
  await settle()
  while ((await batchOf(second)).status !== 'ready') await step(second)
  const checked = await batchOf(second)
  assert.equal(checked.dm_check, 'ok')
  assert.equal(checked.unreadable, 1)
  const answered = Object.fromEntries(
    (await sql`select external,answered from mychats.events where batch=${second}`).map((r) => [
      r.external,
      r.answered,
    ]),
  )
  assert.deepEqual(answered, { b0: 'none', b1: 'dm', b2: 'none' })

  // 3. Meta resends the 2-day-old comment late: it stays with the catch-up (live would drop it
  //    as too late). A fresh webhook for a held comment would be answered live instead.
  const late = {
    channel: 'instagram',
    account: '11',
    person: person(2003),
    destination: person(2003),
    label: 'u2003',
    kind: 'comment',
    external: 'b2',
    media: '31',
    body: 'link',
    time: now - 2 * DAY,
  }
  await ingest([late])
  const [b2] = await sql`select status,batch from mychats.events where external='b2'`
  assert.deepEqual(b2, { status: 'held', batch: second })

  // 4. Confirm, then the worker's send finishes the batch on its own (no separate step).
  const options = {
    rule_id: rule.id,
    custom_reply: null,
    since: null,
    public_enabled: false,
    public_texts: [],
  }
  assert.equal((await api('batch-confirm', { id: second, options })).private, 2)
  await settle()
  // A webhook for a comment the owner already confirmed changes nothing.
  await ingest([{ ...late, time: Date.now() }])
  await drain()
  assert.deepEqual(sends.sort(), ['b0', 'b2'])
  assert.equal((await batchOf(second)).status, 'done')

  // 5. A catch-up where nobody needs a reply is done as soon as it is confirmed.
  await sql`insert into mychats.threads(channel,account,person,label,destination,stopped)
    values('instagram','11',${person(3001)},'u3001',${person(3001)},true)`
  const third = (await api('batch-start', { media: '32' })).id
  await settle()
  while ((await batchOf(third)).status !== 'ready') await step(third)
  assert.equal((await api('batch-confirm', { id: third, options })).private, 0)
  assert.equal((await batchOf(third)).status, 'done')
  // The cron would not wake the worker for a paused batch's queued replies.
  const cron = (await import('node:fs')).readFileSync(
    'supabase/migrations/20261217130000_catch_up.sql',
    'utf8',
  )
  assert.match(cron, /b\.status='sending'\)\)\)/)

  // 6. A chat list too slow for a full page is read in smaller ones.
  slowList = true
  const fourth = (await api('batch-start', { media: '33' })).id
  await settle()
  for (let k = 0; k < 10 && (await batchOf(fourth)).status !== 'ready'; k++) await step(fourth)
  const stalled = await batchOf(fourth)
  slowList = false
  assert.equal(stalled.status, 'ready', 'the check never stalls on a slow page')
  assert.equal(stalled.dm_check, 'ok')
  assert.ok(sizes.includes(5))
  await api('batch-cancel', { id: fourth })

  // 7. Answered publicly under one comment: no DM for their other comment on the post.
  const fifth = (await api('batch-start', { media: '34' })).id
  await settle()
  while ((await batchOf(fifth)).status !== 'ready') await step(fifth)
  const { groups } = await api('batch-preview', { id: fifth, options })
  assert.equal(groups.send.count, 1)
  assert.equal(groups.publicly.count, 2)

  // 8. A send that was throttled when the owner cancelled does not stay queued.
  throttleSends = true
  await api('batch-confirm', { id: fifth, options })
  await settle()
  await api('batch-cancel', { id: fifth })
  // The throttled send lands back in the queue after the cancel.
  await sql`update mychats.events set status='queued' where batch=${fifth} and external='e-other'`
  await drain()
  const [stuck] =
    await sql`select count(*)::int as n from mychats.events where batch=${fifth} and status='queued'`
  assert.equal(stuck.n, 0)
})
