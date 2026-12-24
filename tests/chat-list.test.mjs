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
    ...strangers(200, now - 60 * DAY).map((c, i) => ({ ...c, person: 'old-' + i })),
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
          id: page[1] + '-' + c.id,
          from: { id: c.id, username: c.id },
          text: 'אל המעיין',
          timestamp: new Date(now - c.days * DAY).toISOString(),
          ...(c.publicly ? { replies: { data: [{ from: { id: '11' } }] } } : {}),
        })),
      })
    if (path === '11/conversations') {
      pages++
      await onChats(url)
      return chatList(url, chats)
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
  assert.equal(half.cursor, '25')
  assert.equal(half.people, 8, 'people with a public reply are checked too')
  assert.equal(half.checked, 0)
  const early = await sql`select external from mychats.events where batch=${id} and answered='none'`
  assert.equal(early.length, 0, 'nobody is called missed before the list reached their comment')

  onChats = async (url) => {
    // The list is about to end: someone's old chat gets a DM and moves to the top.
    if (url.searchParams.get('after') === '50') chats.find((c) => c.person === 'meanwhile').moved = true
    if (!url.searchParams.get('after') && chats.some((c) => c.moved)) chats.push(dm('meanwhile', 0))
  }
  pages = 0
  while ((await batchOf(id)).status !== 'ready') await step(id)
  const done = await batchOf(id)
  assert.equal(done.checked, done.people)
  assert.equal(done.dm_check, 'ok')
  assert.ok(pages <= 3, 'stops at the oldest comment: ' + pages)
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
    'public-and-dm': 'dm',
    'they-wrote': 'none',
    fresh: 'none',
    meanwhile: 'dm',
  })

  // Cancelled while a page is read: it stays cancelled, and nothing is marked.
  const second = await open('81')
  onChats = async () => {
    if ((await batchOf(second)).status === 'checking') await request('batch-cancel', { id: second })
  }
  await step(second)
  await step(second)
  assert.equal((await batchOf(second)).status, 'cancelled')
})
