import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'
import { chatList, strangers } from './chats.mjs'

// The big "אל המעיין" post, 24 Dec 2026: Instagram ignores the request for one person's chat and
// returns the account's newest ones, so everyone looked answered and Recovery found 8 people.
const DAY = 86400000
test('recovery: only a DM in the person’s own chat, after their comment, counts', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const settle = () => Promise.allSettled(pending.splice(0))
  const { saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const { step } = await import('../supabase/functions/mychats/batches.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    expires=now()+interval '50 days' where channel='instagram'`
  const now = Date.now()
  const comment = (id, days, publicly) => ({ id, days, publicly })
  const posts = {
    80: [
      comment('nothing', 10),
      comment('got-dm', 10),
      comment('dm-before', 10),
      comment('public-only', 10, true),
      comment('public-and-dm', 10, true),
      comment('they-wrote', 10),
      comment('fresh', 1),
      // Gets a DM while the list is being read: their chat jumps to the top.
      comment('meanwhile', 10),
    ],
    81: [comment('cancelled', 10)],
    82: [
      { ...comment('public-and-dm', 10, true), key: 'older' },
      { ...comment('public-and-dm', 1), key: 'newer' },
    ],
    83: [comment('nothing', 10)],
    84: [comment('nothing', 10)],
  }
  const dm = (person, days, from = '11') => ({ person, messages: [{ from, at: now - days * DAY }] })
  const chats = [
    // The account wrote to 60 other people since: none of them commented.
    ...strangers(60, now - DAY / 2),
    dm('got-dm', 9),
    dm('dm-before', 11),
    dm('public-and-dm', 9.5),
    dm('they-wrote', 9, 'they-wrote'),
    dm('meanwhile', 12),
    // Long before the post: never needed.
    ...strangers(1000, now - 60 * DAY).map((c, i) => ({ ...c, person: 'old-' + i })),
  ]
  let pages = 0
  let onChats = async () => {}
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (path === '11/media') return Response.json({ data: Object.keys(posts).map((id) => ({ id })) })
    const page = path.match(/^(\d+)\/comments$/)
    if (page)
      return Response.json({
        data: posts[page[1]].map((c) => ({
          id: page[1] + '-' + (c.key ?? c.id),
          from: { id: c.id, username: c.id },
          text: 'אל המעיין',
          timestamp: new Date(now - c.days * DAY).toISOString(),
          ...(c.publicly ? { replies: { data: [{ from: { id: '11' } }] } } : {}),
        })),
      })
    if (path === '11/conversations') {
      pages++
      await onChats(url)
      return chatList(url, chats, true)
    }
    throw Error('blocked ' + url.href)
  })
  const open = async (media) => {
    const r = await request('batch-start', { media })
    const { id } = await r.json()
    assert.equal(r.status, 200)
    await settle()
    return id
  }
  const batchOf = async (id) => (await sql`select * from mychats.batches where id=${id}`)[0]

  // The list is read over two turns: the outage after its first page keeps the place.
  onChats = async (url) => {
    if (url.searchParams.get('after')) throw Error('timed out')
  }
  const id = await open('80')
  for (let k = 0; k < 3; k++) await step(id)
  const half = await batchOf(id)
  assert.equal(half.status, 'checking')
  assert.ok(JSON.parse(half.cursor).after, 'keeps its place')
  assert.equal(half.people, 6, 'people with a public reply are done already')
  assert.equal(half.checked, 0)
  const early = await sql`select external from mychats.events where batch=${id} and answered='none'`
  assert.equal(early.length, 0, 'nobody is called missed before the list reached their comment')

  // Behind the page being read, someone's old chat gets a DM, and 40 other chats move up after it.
  let moved = false
  onChats = async (url) => {
    if (!url.searchParams.get('after') || moved) return
    moved = true
    chats.find((c) => c.person === 'meanwhile').messages[0].at = Date.now()
    for (const c of chats.filter((c) => c.person.startsWith('old-')).slice(0, 40))
      c.messages[0].at = Date.now() + 1000
  }
  pages = 0
  while ((await batchOf(id)).status !== 'ready') await step(id)
  const done = await batchOf(id)
  assert.equal(done.checked, done.people)
  assert.equal(done.dm_check, 'ok')
  // 3 pages to the oldest comment, then the 41 chats that moved. The whole list is 43 pages.
  assert.ok(pages <= 13, 'stops at the oldest comment: ' + pages)
  const answered = Object.fromEntries(
    (await sql`select external,answered from mychats.events where batch=${id}`).map((r) => [
      r.external.slice(3),
      r.answered,
    ]),
  )
  assert.deepEqual(answered, {
    nothing: 'none',
    'got-dm': 'dm',
    'dm-before': 'none',
    'public-only': 'public',
    'public-and-dm': 'public',
    'they-wrote': 'none',
    fresh: 'none',
    meanwhile: 'dm',
  })

  // Answered in public and by DM, then commented again: still answered.
  const again = await open('82')
  while ((await batchOf(again)).status !== 'ready') await step(again)
  const options = {
    rule_id: null,
    custom_reply: 'הנה הקישור',
    since: null,
    public_enabled: false,
    public_texts: [],
  }
  const preview = await (await request('batch-preview', { id: again, options })).json()
  assert.equal(preview.groups.publicly.count, 2)
  assert.equal(preview.groups.send, undefined)

  // A list that ends before the oldest comment may lack some DMs: the review says so.
  // What moved while it was read is still looked at again, in a later step.
  const kept = chats.splice(0)
  chats.push(...strangers(30, now - DAY), dm('nothing', 12))
  let last = false
  onChats = async (url) => {
    if (last) throw Error('timed out')
    if (!url.searchParams.get('after')) return
    last = true
    chats.at(-1).messages[0].at = Date.now()
  }
  const bare = await open('83')
  for (let k = 0; k < 3; k++) await step(bare)
  assert.equal((await batchOf(bare)).status, 'checking')
  onChats = async () => {}
  while ((await batchOf(bare)).status !== 'ready') await step(bare)
  assert.equal((await batchOf(bare)).dm_check, 'unavailable')
  const [{ answered: moved83 }] = await sql`select answered from mychats.events where batch=${bare}`
  assert.equal(moved83, 'dm')
  chats.splice(0, chats.length, ...kept)

  // A page that never comes back stops the check with a reason, and nobody is called missed.
  onChats = async () => {
    throw Error('timed out')
  }
  const stuck = await open('84')
  for (let k = 0; k < 14; k++) await step(stuck)
  const failed = await batchOf(stuck)
  assert.equal(failed.status, 'failed')
  assert.match(failed.issue, /didn’t return your chats/)
  const [{ n }] =
    await sql`select count(*)::int as n from mychats.events where batch=${stuck} and answered='none'`
  assert.equal(n, 0)

  // Cancelled while a page is read: it stays cancelled, and nothing is marked.
  const second = await open('81')
  onChats = async () => {
    if ((await batchOf(second)).status === 'checking') await request('batch-cancel', { id: second })
  }
  await step(second)
  await step(second)
  assert.equal((await batchOf(second)).status, 'cancelled')
})
