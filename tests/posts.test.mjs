import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'
import { connect, catalogueFixture } from './post-fixture.mjs'
test('Owned catalogue, signed pages and isolated activation', async (t) => {
  const fixture = await start(t)
  const { sql, request, user, email, pending } = fixture
  await sql`insert into mychats.operators(email) values(${email})`
  await connect(fixture)
  const provider = catalogueFixture()
  let respond = provider.read
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, id: user, email_confirmed_at: new Date() })
    const u = new URL(url)
    assert.equal(u.origin, 'https://graph.facebook.com')
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'error')
    assert.equal(u.searchParams.has('access_token'), false)
    return respond(u)
  })
  const read = async (body = {}) => {
    const response = await request('catalogue', body)
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.doesNotMatch(text, /never-forward|synthetic-system-user|tracking=private/)
    return JSON.parse(text)
  }
  assert.equal((await request('catalogue', {}, {})).status, 401)
  const first = await read()
  assert.equal(first.items.length, 49)
  assert.equal(first.excluded, 1)
  assert.equal(first.items[0].caption.includes('Full caption'), false)
  assert.equal((await read({ cursor: { ...first.next, after: '75' } })).issue, 'cursor')
  assert.equal(provider.requests.length, 1)
  const ids = new Set(first.items.map((x) => x.id))
  let page = first
  while (page.next) {
    page = await read({ cursor: page.next })
    page.items.forEach((x) => ids.add(x.id))
    assert.ok(provider.requests.length <= 44)
  }
  assert.equal(provider.requests.length, 44)
  assert.equal(ids.size, 2198)
  const detail = await read({ media: '10051', remember: true })
  assert.equal(detail.items[0].caption, provider.item(51).caption)
  assert.equal(detail.items[0].url, 'https://www.instagram.com/p/test51/')
  assert.equal((await read({ ref: detail.ref })).items[0].id, '10051')
  const [refs] = await sql`select count(*)::int as n from mychats.post_refs`
  assert.equal(refs.n, 1)
  respond = () =>
    Response.json({ error: { code: 4 } }, { status: 429, headers: { 'retry-after': '20' } })
  assert.deepEqual(await read(), { issue: 'limited', wait: 20 })
  respond = () => Response.json({ error: { code: 190 } })
  assert.equal((await read()).issue, 'permission')
  respond = () => Response.json({ ...provider.item(51), owner: { id: 'other' } })
  assert.equal((await read({ ref: detail.ref })).issue, 'missing')
  respond = () => Response.json({}, { status: 404 })
  assert.equal((await read({ ref: detail.ref })).issue, 'missing')
  respond = () =>
    Response.json({ data: [provider.item(1)], paging: { next: 'unsafe', cursors: { after: '50' } } })
  assert.equal((await read({ cursor: first.next })).issue, 'cursor')
  const rule = {
    channel: 'instagram',
    trigger: 'comment',
    name: 'test',
    media: '10051',
    mode: 'phrase',
    priority: 10,
    keywords: ['map'],
    exclusions: [],
    reply: 'Here',
  }
  const save = async (r) => assert.equal((await request('save', { rule: r })).status, 200)
  await save(rule)
  const target = (await (await request('workspace')).json()).rules[0]
  assert.equal((await request('toggle', { ...target, enabled: true })).status, 422)
  const check = async (media) => (await (await request('conflicts', { ...rule, media })).json()).count
  assert.equal(await check('10051'), 1)
  assert.equal(await check('10052'), 0)
  await save({ ...rule, media: '' })
  assert.equal(await check('10052'), 1)
  assert.equal(await check('10051'), 2)
  respond = async (u) => {
    await sql`update mychats.channels set generation=gen_random_uuid() where channel='instagram'`
    return provider.read(u)
  }
  assert.equal((await read({ ref: detail.ref })).issue, 'permission')
  assert.equal((await read({ cursor: first.next })).issue, 'cursor')
  await sql`update mychats.channels set account='999' where channel='instagram'`
  assert.equal((await read({ ref: detail.ref })).issue, 'missing')
  assert.equal((await request('rule', { id: target.id })).status, 404)
  assert.equal(pending.length, 0)
})
