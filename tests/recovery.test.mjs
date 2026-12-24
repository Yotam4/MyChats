import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Recovery on a post without an automation: a comment from the last 7 days gets the DM, an older
// one is asked in public to comment again, and that new comment is answered by itself.
const DAY = 86400000
test('recovery: a DM within 7 days, "comment again" after, and the new comment is answered', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const settle = () => Promise.allSettled(pending.splice(0))
  const { saveSecret, ingest, drain } = await import('../supabase/functions/mychats/store.ts')
  const { advance } = await import('../supabase/functions/mychats/batches.ts')
  const { parseEvents } = await import('../supabase/functions/mychats/engine.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days'
    where channel='instagram'`
  const now = Date.now()
  const posts = {
    50: [
      ['new', 'אל המעיין', 1],
      ['old1', 'אל המעיין ❤️', 10],
      ['old2', 'מעיין', 20],
      ['luck', 'בהצלחה!', 2],
      ['edge', 'אל המעיין', 6],
    ],
    51: [['x', 'wow', 1]],
    52: [['y', 'wow', 1]],
  }
  const dms = []
  const publics = []
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (path === '11/media')
      return Response.json({
        data: Object.entries(posts).map(([id, l]) => ({ id, comments_count: l.length })),
      })
    const page = path.match(/^(\d+)\/comments$/)
    if (page)
      return Response.json({
        data: posts[page[1]].map(([who, text, days]) => ({
          id: page[1] + '-' + who,
          from: { id: 'p' + who, username: who },
          text,
          timestamp: new Date(now - days * DAY).toISOString(),
        })),
      })
    if (path === '11/conversations') return Response.json({ data: [] })
    if (path === '11/messages') {
      dms.push(JSON.parse(init.body))
      return Response.json({ message_id: 'm' + dms.length })
    }
    if (path.endsWith('/replies')) {
      publics.push([path.split('/')[0], JSON.parse(init.body).message])
      return Response.json({ id: 'r' + publics.length })
    }
    throw Error('blocked ' + url.href)
  })
  const api = async (action, body, status = 200) => {
    const r = await request(action, body)
    const data = await r.json()
    await settle()
    assert.equal(r.status, status, action + ' ' + JSON.stringify(data))
    return data
  }

  const { run } = await api('run-start', { posts: ['50'] })
  // Another post can be checked while the first one runs; the same post cannot.
  const other = await api('run-start', { posts: ['51'] })
  await api('run-start', { posts: ['50'] }, 409)
  for (let i = 0; i < 4; i++) await advance()
  const [{ id }] = await sql`select id from mychats.batches where run=${run} and status='ready'`
  const shown = (await api('workspace', { summary: true })).batches
  assert.deepEqual(new Set(shown.map((b) => b.run)), new Set([run, other.run]))
  assert.deepEqual(shown.find((b) => b.id === id).found, { answered: 0, missed: 5 })

  const draft = {
    name: 'אל המעיין',
    channel: 'instagram',
    trigger: 'comment',
    media: '50',
    keywords: ['אל המעיין', 'מעיין'],
    exclusions: [],
    mode: 'phrase',
    endings: true,
    reply: 'היי, הנה הקישור',
    priority: 50,
    steps: {
      open: null,
      gate: null,
      final: { links: [{ label: 'לאל המעיין', url: 'https://www.elamaayan.com/' }] },
    },
    public_replies: [],
  }
  const again = 'אפשר לכתוב שוב "אל המעיין" ונשלח לך הודעה'
  const item = { id, draft, answer: true, public_enabled: true, public_texts: [again] }
  const preview = (await api('run-preview', { run, items: [item] })).previews[id]
  assert.deepEqual(preview.people, { missed: 4, answered: 0, other: 1 })
  assert.equal(preview.groups.send.count, 2)
  assert.equal(preview.groups.public.count, 2)
  assert.equal((await sql`select id from mychats.rules`).length, 0, 'looking saves nothing')

  // Asking people to comment again while nobody would answer them is refused, whole.
  const refused = await api('run-confirm', { run, items: [{ ...item, answer: false }] }, 400)
  assert.match(refused.error, /Turn on “Answer new comments” first/)
  // An automation of another post is refused too.
  await api('run-confirm', { run, items: [{ ...item, draft: { ...draft, media: '51' } }] }, 409)
  assert.equal((await sql`select id from mychats.rules`).length, 0)
  assert.equal(dms.length + publics.length, 0)

  // Instagram is slowing us down while the owner sends: the DMs wait.
  await sql`update mychats.channels set throttled_until=now()+interval '1 hour' where channel='instagram'`
  assert.deepEqual(await api('run-confirm', { run, items: [item] }), {
    private: 2,
    public: 2,
    skipped: 1,
  })
  const [rule] = await sql`select * from mychats.rules`
  assert.equal(rule.enabled, true)
  // Meanwhile one comment turns 7 days old: no DM any more, "comment again" instead.
  await sql`update mychats.events set occurred=now()-interval '7 days 1 minute' where external='50-edge'`
  await sql`update mychats.channels set throttled_until=null where channel='instagram'`
  await drain()
  await drain()
  assert.deepEqual(
    dms.map((m) => m.recipient.comment_id),
    ['50-new'],
  )
  assert.equal(dms[0].message.attachment.payload.buttons[0].title, 'לאל המעיין')
  assert.deepEqual(publics.map((p) => p[0]).sort(), ['50-edge', '50-old1', '50-old2'])
  assert.ok(publics.every((p) => p[1] === again))
  await advance()
  assert.equal((await sql`select status from mychats.batches where id=${id}`)[0].status, 'done')

  // They answer under our reply: that is a new comment, so it gets the DM.
  const change = (cid, from, text, parent_id) => ({
    field: 'comments',
    value: { id: cid, from, text, parent_id, media: { id: '50', media_product_type: 'FEED' } },
  })
  const hook = (...changes) =>
    parseEvents('instagram', {
      object: 'instagram',
      entry: [{ id: '11', time: Math.floor(Date.now() / 1000), changes }],
    })
  const before = await sql`select id from mychats.threads`
  await sql`update mychats.rules set updated=now()-interval '1 minute'`
  await ingest(
    hook(
      change('n1', { id: 'pold1', username: 'old1' }, '@ela.maayan אל המעיין', '50-old1'),
      // Friends talking, and our own reply (three ways it can arrive): nothing at all.
      change('n2', { id: 'pfriend', username: 'friend' }, '@old1 איזה יופי', '50-old1'),
      change('n3', { id: '11', username: 'ela.maayan' }, again, '50-old1'),
      change('n4', { id: 'scoped', username: 'ela.maayan' }, again, '50-old1'),
      change('n5', { id: 'scoped', self_ig_scoped_id: 'scoped' }, again, '50-old1'),
    ),
  )
  await drain()
  assert.deepEqual(
    dms.map((m) => m.recipient.comment_id),
    ['50-new', 'n1'],
  )
  assert.equal((await sql`select id from mychats.threads`).length, before.length)
  // "Any comment" answers comments, not the talk under them.
  await sql`update mychats.rules set mode='any',keywords='{}'`
  await ingest(hook(change('n6', { id: 'pfriend', username: 'friend' }, 'hello', '50-old1')))
  await ingest(hook(change('n7', { id: 'pfriend', username: 'friend' }, 'hello')))
  await drain()
  assert.equal(dms.at(-1).recipient.comment_id, 'n7')
  assert.equal(dms.length, 3)

  // A post whose own automation is off: sending turns that one on, and makes no second one.
  const [off] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,media)
    values('instagram','11','Off','comment','{wow}','{}','phrase','Old text',1,false,'51') returning *`
  const [second] = await sql`select id from mychats.batches where run=${other.run}`
  const mine = {
    id: second.id,
    answer: true,
    public_enabled: true,
    public_texts: ['wow?'],
    draft: { ...draft, id: off.id, revision: off.revision, media: '51', keywords: ['wow'] },
  }
  const stale = { ...mine, draft: { ...mine.draft, revision: user } }
  await api('run-confirm', { run: other.run, items: [stale] }, 409)
  await api('run-confirm', { run: other.run, items: [mine] })
  await drain()
  const [after] = await sql`select * from mychats.rules where id=${off.id}`
  assert.equal(after.enabled, true)
  assert.equal(after.reply, draft.reply)
  assert.equal((await sql`select id from mychats.rules`).length, 2)
  assert.equal(dms.at(-1).recipient.comment_id, '51-x')
})
