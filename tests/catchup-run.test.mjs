import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Catch up on everything after a weekend outage: six posts, a few hundred comments each, two
// automations (one for a post, one for any post). Posts wait their turn, the owner drops one,
// and the rest send together.
const HOUR = 3600000
const DAY = 24 * HOUR
const person = (p) => String(100000 + p)
const graphTime = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+0000')

test('catch up on everything: queued reading, one review, send and control together', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const settle = () => Promise.allSettled(pending.splice(0))
  const { saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const { advance } = await import('../supabase/functions/mychats/batches.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    expires=now()+interval '50 days' where channel='instagram'`
  const [guide] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,media)
    values('instagram','11','Spring guide','comment','{מדריך,guide}','{}','phrase','Here is the guide',1,true,'41')
    returning id`
  const [link] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled)
    values('instagram','11','Send a link','comment','{}','{}','any','Here is the link',1,true) returning id`
  const now = Date.now()
  // Post 41: 260 comments, every 10th says something else. 42-45: 120 each, all recent.
  // Post 46: 80 comments older than 7 days. Each person comments once on each post.
  const posts = {}
  const add = (post, count, base, at, text) =>
    (posts[post] = Array.from({ length: count }, (_, i) => ({
      id: post + '-' + i,
      p: base + i,
      at: at(i),
      text: text(i),
    })))
  add(
    '41',
    260,
    1000,
    (i) => now - HOUR - i * 60000,
    (i) => (i % 10 === 0 ? 'וואו איזה יופי' : 'מדריך בבקשה'),
  )
  for (const post of ['42', '43', '44', '45'])
    add(
      post,
      120,
      Number(post) * 1000,
      (i) => now - 2 * HOUR - i * 60000,
      () => 'link please',
    )
  add(
    '46',
    80,
    46000,
    (i) => now - 8 * DAY - i * 60000,
    () => 'link',
  )
  let lookups = 0
  const scanned = new Set()
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (url.href === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (path === '11/media')
      return Response.json({
        data: Object.entries(posts).map(([id, list]) => ({ id, comments_count: list.length })),
      })
    const page = path.match(/^(\d+)\/comments$/)
    if (page) {
      scanned.add(page[1])
      const from = Number(url.searchParams.get('after') ?? 0)
      const list = posts[page[1]]
      return Response.json({
        data: list.slice(from, from + 100).map((c) => ({
          id: c.id,
          from: { id: person(c.p), username: 'u' + c.p },
          text: c.text,
          timestamp: graphTime(c.at),
        })),
        paging: from + 100 < list.length ? { cursors: { after: String(from + 100) }, next: 'x' } : {},
      })
    }
    if (path === '11/conversations') {
      lookups++
      const p = Number(url.searchParams.get('user_id')) - 100000
      // Ten people on post 42 already got a DM after their comment.
      const at = p >= 42000 && p < 42010 ? now : null
      return Response.json({
        data: at ? [{ messages: { data: [{ from: { id: '11' }, created_time: graphTime(at) }] } }] : [],
      })
    }
    // Meta is slowing the account down, so replies stay queued while the run is controlled.
    if (path === '11/messages' || path.endsWith('/replies'))
      return Response.json({ error: { code: 4, message: 'Too many calls' } }, { status: 400 })
    throw Error('Network access blocked for fixture: ' + url.href)
  })
  const api = async (action, body) => {
    const r = await request(action, body)
    const data = await r.json()
    await settle()
    assert.equal(r.status, 200, action + ' ' + JSON.stringify(data))
    return data
  }

  // Post 45 already has its own catch-up open: the run leaves it out.
  const single = (await api('batch-start', { media: '45' })).id
  await settle()
  const started = await api('run-start', { posts: ['41', '42', '43', '44', '45', '46'] })
  assert.deepEqual(started.busy, ['45'])
  assert.equal((await request('run-start', { posts: ['42'] })).status, 409, 'one run at a time')
  assert.equal((await request('run-start', { posts: ['99'] })).status, 400, 'only recent posts')
  await settle()
  const run = started.run
  const states = async () =>
    Object.fromEntries(
      (await sql`select media,status from mychats.batches where run=${run}`).map((b) => [
        b.media,
        b.status,
      ]),
    )
  // The first wake-up let three posts start reading; the other two wait their turn.
  const first = await states()
  assert.equal(Object.values(first).filter((s) => s === 'waiting').length, 2, JSON.stringify(first))
  assert.ok(!scanned.has('44') && !scanned.has('46'), 'waiting posts are not read yet')

  let wakes = 0
  for (;;) {
    await advance()
    wakes++
    const s = await states()
    if (Object.values(s).every((x) => x === 'ready')) break
    assert.ok(wakes < 40, 'the run finishes reading: ' + JSON.stringify(s))
    const reading = Object.values(s).filter((x) => x === 'scanning' || x === 'checking').length
    assert.ok(reading <= 3, 'at most three posts read at once')
  }
  // Everyone without a public reply is looked up once (260 + 4 × 120 + 80, plus post 45's own).
  const [{ people }] =
    await sql`select sum(people)::int as people from mychats.batches where run=${run} or id=${single}`
  assert.ok(lookups <= people, lookups + ' lookups for ' + people + ' people')

  const ids = Object.fromEntries(
    (await sql`select media,id from mychats.batches where run=${run}`).map((b) => [b.media, b.id]),
  )
  const options = (rule, word) => ({
    rule_id: rule,
    custom_reply: null,
    since: null,
    public_enabled: true,
    public_texts: ['Sorry we missed you! DM us “' + word + '”'],
  })
  const items = [
    { id: ids['41'], options: options(guide.id, 'מדריך') },
    ...['42', '43', '44', '46'].map((m) => ({ id: ids[m], options: options(link.id, 'link') })),
  ]
  const { previews } = await api('run-preview', { run, items })
  const count = (m, g) => previews[ids[m]].groups[g]?.count ?? 0
  // Worked out from the data: 26 of post 41's comments don't match; 10 on post 42 were answered.
  assert.equal(count('41', 'send'), 234)
  assert.equal(count('41', 'nomatch'), 26)
  assert.equal(count('42', 'send'), 110)
  assert.equal(count('42', 'answered'), 10)
  assert.equal(count('43', 'send'), 120)
  assert.equal(count('46', 'public'), 80)
  assert.equal(count('46', 'send'), 0)
  // A batch from outside the run is refused.
  assert.equal(
    (await request('run-preview', { run, items: [{ id: single, options: options(link.id, 'x') }] }))
      .status,
    409,
  )

  // The owner drops post 44 and sends the rest.
  const sent = await api('run-confirm', { run, items: items.filter((i) => i.id !== ids['44']) })
  assert.deepEqual(sent, { private: 234 + 110 + 120, public: 80, skipped: 26 + 10 })
  const after = await states()
  assert.equal(after['44'], 'cancelled')
  assert.ok(
    ['41', '42', '43', '46'].every((m) => after[m] === 'sending'),
    JSON.stringify(after),
  )
  const [{ held }] =
    await sql`select count(*)::int as held from mychats.events where batch=${ids['44']} and status in ('held','queued')`
  assert.equal(held, 0, 'nothing of a dropped post stays waiting')
  const [{ queued }] = await sql`select count(*)::int as queued from mychats.events
    where batch = any(${Object.values(ids)}::uuid[]) and status='queued'`
  assert.equal(queued, 234 + 110 + 120 + 80)
  // Public texts are per post: post 46 asks for its own word.
  const [pub] =
    await sql`select reply from mychats.events where batch=${ids['46']} and status='queued' limit 1`
  assert.equal(pub.reply, 'Sorry we missed you! DM us “link”')
  assert.equal((await request('run-confirm', { run, items })).status, 409, 'sent only once')

  // Pause all, resume all, cancel the rest: every post moves together.
  await api('run-pause', { run })
  assert.ok(Object.values(await states()).filter((s) => s === 'paused').length === 4)
  assert.equal((await request('run-pause', { run })).status, 409)
  await api('run-resume', { run })
  assert.ok(Object.values(await states()).filter((s) => s === 'sending').length === 4)
  await api('run-cancel', { run })
  const end = await states()
  assert.ok(
    Object.values(end).every((s) => s === 'cancelled'),
    JSON.stringify(end),
  )
  const [{ left }] = await sql`select count(*)::int as left from mychats.events
    where batch = any(${Object.values(ids)}::uuid[]) and status in ('held','queued')`
  assert.equal(left, 0)
  // The single post's catch-up was never touched, and a new run can start now.
  const [own] = await sql`select status,run from mychats.batches where id=${single}`
  assert.equal(own.run, null)
  assert.notEqual(own.status, 'cancelled')
  assert.equal((await request('run-cancel', { run })).status, 409)
  await api('run-start', { posts: ['42'] })

  // The workspace lists each batch with its run.
  const ws = await api('workspace', {})
  assert.ok(ws.batches.some((b) => b.run === run))
})
