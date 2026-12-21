import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Posts that wait their turn can be cancelled before Instagram is read at all.
test('a waiting post can be cancelled before it is read', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const { saveSecret } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    expires=now()+interval '50 days' where channel='instagram'`
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (url.href === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (path === '11/media')
      return Response.json({ data: ['1', '2', '3', '4', '5'].map((id) => ({ id, comments_count: 3 })) })
    if (path.endsWith('/comments')) return new Response('down', { status: 503 })
    throw Error('blocked ' + url.href)
  })
  const r = await request('run-start', { posts: ['1', '2', '3', '4', '5'] })
  const { run } = await r.json()
  await Promise.allSettled(pending.splice(0))
  const before = await sql`select status from mychats.batches where run=${run}`
  assert.equal(before.filter((b) => b.status === 'waiting').length, 2)
  assert.equal((await request('run-cancel', { run })).status, 200)
  const after = await sql`select status from mychats.batches where run=${run}`
  assert.ok(after.every((b) => b.status === 'cancelled'))
  // Instagram's outage only delayed reading; the post can be caught up again.
  assert.equal((await request('batch-start', { media: '1' })).status, 200)
  await Promise.allSettled(pending.splice(0))
})
