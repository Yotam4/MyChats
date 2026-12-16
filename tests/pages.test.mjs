import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'
import { connect } from './post-fixture.mjs'
test('Account scoped operator pages handle timestamp ties, filters, guards and off-page detail', async (t) => {
  const fixture = await start(t)
  const { sql, db, email, user, request } = fixture
  await sql`insert into mychats.operators(email) values(${email})`
  await connect(fixture)
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'https://test.invalid/auth/v1/user')
    return Response.json({ email, id: user, email_confirmed_at: new Date() })
  })
  await db.exec(`
 create function pg_temp.seed(text) returns uuid language sql immutable as $$ select overlay(overlay(md5($1) placing '4' from 13) placing '8' from 17)::uuid $$;
 insert into mychats.rules(id,channel,account,name,trigger,media,mode,keywords,exclusions,reply,priority,updated)
 select pg_temp.seed('rule'||i)::uuid,'instagram','11','Campaign '||i,'comment',i,'exact',array['map','מפה'],'{}','private',i%3,now()-(i%4)*interval '1 microsecond'
 from generate_series(1,79) i;
 insert into mychats.threads(id,channel,account,person,label,destination)
 select pg_temp.seed('person'||i)::uuid,'instagram','11',i,'Guest '||i,i from generate_series(1,79) i;
 insert into mychats.events(id,thread,external,kind,media,body,occurred,created,status)
 select pg_temp.seed('case'||i)::uuid,pg_temp.seed('person'||(case when i<80 then i else 1 end))::uuid,i,'comment',i,'Request '||i||repeat('x',240),now(),now()-(i%4)*interval '1 microsecond','skipped'
 from generate_series(1,158) i;`)
  const get = async (body, action = 'browse') => {
    const result = await request(action, body)
    if (result.status !== 200) assert.fail(JSON.stringify([body, await result.text()]))
    return result.json()
  }
  async function all(view, field, count, filters = {}) {
    const unique = new Set()
    let after
    do {
      const page = await get({ view, ...filters, after })
      assert.ok(page[field].length <= 24)
      for (const row of page[field]) {
        assert.ok(!unique.has(row.id))
        unique.add(row.id)
        if (view === 'Activity') assert.ok(!('body' in row))
        if (view === 'Recovery') assert.equal(row.body.length, 180)
        if (view === 'Automations') assert.ok(!('reply' in row))
      }
      after = page.next
    } while (after)
    assert.equal(unique.size, count)
    return [...unique].at(-1)
  }
  const id = await all('Recovery', 'events', 158)
  const item = await get({ id }, 'case')
  assert.ok(item.body.length > 240)
  assert.equal(item.related, false)
  await all('Recovery', 'events', 1, { media: '99' })
  await all('Recovery', 'events', 0, { state: 'closed' })
  await all('Activity', 'events', 158)
  await all('Activity', 'events', 0, { state: 'accepted' })
  await all('Inbox', 'threads', 79)
  await all('Inbox', 'threads', 1, { query: 'Guest 79' })
  const conversation = await get({ view: 'Inbox', query: 'Guest 1' })
  const thread = conversation.threads.find((t) => t.label === 'Guest 1').id
  await all('Messages', 'events', 80, { thread })
  await all('Automations', 'rules', 79)
  await all('Automations', 'rules', 1, { media: '79' })
  await all('Automations', 'rules', 1, { query: 'Campaign 79' })
  assert.equal((await request('case', { id }, {})).status, 401)
  assert.equal((await request('browse', { view: 'Activity' }, {})).status, 401)
  assert.equal(
    (await request('browse', { view: 'Inbox', after: { time: 'not a date', id } })).status,
    400,
  )
  await sql`update mychats.channels set account='someone-else' where channel='instagram'`
  assert.equal((await request('case', { id })).status, 404)
  assert.equal((await request('browse', { view: 'Messages', thread })).status, 404)
  await all('Automations', 'rules', 0)
  await all('Recovery', 'events', 0)
})
