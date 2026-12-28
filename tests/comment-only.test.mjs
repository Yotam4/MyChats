import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// An automation without a message only replies under the comment: no DM, nothing in review.
test('comment-only automations: one public reply per person and post, never a DM', async (t) => {
  const { sql, request, email, user } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`

  const versions = ['תודה שכתבת לנו 💙', 'כיף שאתם איתנו 🙏']
  const log = []
  let failPublic = false
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input))
    if (String(input) === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    const path = url.pathname.replace('/v27.0/', '')
    if (path === '11/messages') {
      const body = JSON.parse(init.body)
      log.push(['dm', body.recipient.comment_id ?? body.recipient.id])
      return Response.json({ message_id: 'm' + log.length })
    }
    const reply = path.match(/^(.+)\/replies$/)
    if (reply && init.method === 'POST') {
      if (failPublic) return Response.json({ error: { code: 100, message: 'deleted' } }, { status: 400 })
      log.push(['public', reply[1], JSON.parse(init.body).message])
      return Response.json({ id: 'r' + log.length })
    }
    throw Error('Network access blocked for fixture: ' + url)
  })
  const call = async (action, body) => {
    const res = await request(action, body)
    return { status: res.status, body: await res.json() }
  }
  const base = {
    name: 'Thanks',
    channel: 'instagram',
    trigger: 'comment',
    media: '',
    keywords: [],
    exclusions: [],
    mode: 'any',
    endings: false,
    priority: 50,
    reply: '',
    steps: null,
    public_replies: versions,
  }
  // 1. Saving: an empty message needs a comment trigger, a public reply, and no steps.
  assert.equal((await call('save', { rule: { ...base, public_replies: [] } })).status, 400)
  assert.equal((await call('save', { rule: { ...base, trigger: 'dm' } })).status, 400)
  const links = [{ label: 'Link', url: 'https://example.com' }]
  const steps = { open: null, gate: null, final: { links, nudge: null } }
  assert.equal((await call('save', { rule: { ...base, steps } })).status, 400)
  const saved = await call('save', { rule: base })
  assert.equal(saved.status, 200)
  assert.equal((await call('toggle', { ...saved.body, enabled: true })).status, 200)
  const id = saved.body.id
  await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,updated)
    values('instagram','11','Moon','comment',${['ירח']},'{}','phrase','הנה הקישור',50,true,now()-interval '1 minute')`
  await sql`update mychats.rules set updated=now()-interval '1 minute'`

  let n = 0
  const ev = (person, body, media = '90', kind = 'comment') => ({
    channel: 'instagram',
    account: '11',
    person,
    destination: person,
    label: 'u' + person,
    kind,
    external: 'c' + ++n,
    media: kind === 'comment' ? media : '',
    body,
    time: Date.now(),
  })
  const send = async (...list) => {
    const from = log.length
    await ingest(list)
    for (let i = 0; i < 5; i++) await drain()
    return log.slice(from)
  }
  const row = async (e) =>
    (
      await sql`select status,reason,outcome,action,reply from mychats.events where external=${e.external}`
    )[0]

  // 2. One public reply, no DM. A second comment on the post gets nothing; another post does.
  const first = ev('a', 'איזה יופי')
  const got = await send(first)
  assert.deepEqual(
    got.map((l) => l.slice(0, 2)),
    [['public', first.external]],
  )
  assert.ok(versions.includes(got[0][2]))
  const repeat = ev('a', 'וואו')
  assert.deepEqual(await send(repeat), [])
  const quiet = await row(repeat)
  assert.equal(quiet.reason, 'Already replied on this media')
  assert.equal(quiet.outcome, 'resolved', 'nothing to review')
  assert.equal((await send(ev('a', 'וואו', '91'))).length, 1)

  // 3. A keyword comment gets its DM, also after a public reply, and then no public one.
  const asked = ev('a', 'ירח')
  assert.deepEqual(await send(asked), [['dm', asked.external]])
  const other = ev('b', 'ירח')
  assert.deepEqual(await send(other), [['dm', other.external]])
  assert.deepEqual(await send(ev('b', 'תודה')), [])

  // 4. Two comments that arrive together: one reply.
  assert.equal((await send(ev('c', 'יפה'), ev('c', 'מהמם'))).length, 1)

  // 5. Opted out: nothing. A reply Instagram refuses stays out of review.
  await send(ev('d', 'עצור', '', 'dm'))
  assert.deepEqual(await send(ev('d', 'יפה')), [])
  failPublic = true
  const lost = ev('e', 'יפה')
  await send(lost)
  failPublic = false
  const failed = await row(lost)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.outcome, 'resolved')

  // 6. Stats: people who got a reply, and why the rest did not.
  const [mine] = (await call('stats-overview', {})).body.rules.filter((r) => r.id === id)
  assert.deepEqual({ ...mine }, { id, commented: 5, dm: 0, replied: 2, clicked: 0, others: 0 })
  const { body: stats } = await call('stats', { id, range: '30' })
  assert.equal(stats.commented, 5)
  assert.equal(stats.replied, 2)
  assert.equal(stats.dm, 0)
  assert.equal(
    stats.skipped.reduce((sum, s) => sum + s.people, 0),
    3,
    JSON.stringify(stats.skipped),
  )

  // 7. A catch-up sends DMs: this automation cannot be picked for one.
  const [batch] = await sql`insert into mychats.batches(media,status) values('90','ready') returning id`
  const options = {
    rule_id: id,
    custom_reply: null,
    since: null,
    public_enabled: false,
    public_texts: [],
  }
  const refused = await call('batch-preview', { id: batch.id, options })
  assert.equal(refused.status, 400)
  assert.match(JSON.stringify(refused.body), /sends no DM/)

  // 8. Turned into comment-only while a follow check waits: no empty message goes out.
  const gated = {
    open: { text: 'לשלוח?', button: 'כן' },
    gate: { text: 'עקבו', button: 'עקבתי', again: 'עוד לא' },
    final: { links, nudge: null },
  }
  const [flowRule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps,updated)
    values('instagram','11','Gated','comment',${['מפה']},'{}','phrase','הנה',50,true,${sql.json(gated)},now()-interval '1 minute') returning id`
  await send(ev('f', 'מפה'))
  const tap = { ...ev('f', 'כן', '', 'tap'), payload: 'mc:open:' + flowRule.id }
  await ingest([tap])
  await sql`update mychats.rules set steps=null,reply='',public_replies=${versions} where id=${flowRule.id}`
  assert.deepEqual(await send(), [])
  assert.equal((await row(tap)).status, 'skipped')

  // 9. After a public reply, a keyword comment gets the DM without a second public reply.
  await sql`update mychats.rules set public_replies=${['אצלך בפרטי']} where name='Moon'`
  assert.equal((await send(ev('g', 'יפה', '95'))).length, 1)
  const moon = ev('g', 'ירח', '95')
  assert.deepEqual(await send(moon), [['dm', moon.external]])
  const fresh = ev('h', 'ירח', '95')
  assert.deepEqual(
    (await send(fresh)).map((l) => l.slice(0, 2)),
    [
      ['dm', fresh.external],
      ['public', fresh.external],
    ],
    'someone without one still gets both',
  )

  // 10. A DM still waiting when its automation becomes public-only does not go out, nor does
  // the public reply that announces it.
  const waiting = ev('i', 'ירח', '96')
  await ingest([waiting])
  await sql`update mychats.rules set reply='' where name='Moon'`
  assert.deepEqual(await send(), [])
  assert.equal((await row(waiting)).status, 'skipped')
  await sql`update mychats.rules set reply='הנה הקישור' where name='Moon'`

  // 11. A public reply is no DM: a catch-up still sends the DM their earlier comment missed.
  await send(ev('j', 'יפה', '97'))
  const [person] = await sql`select id from mychats.threads where person='j'`
  const [late] = await sql`insert into mychats.batches(media,status) values('97','ready') returning id`
  await sql`insert into mychats.events(thread,external,kind,media,body,occurred,status,batch,answered)
    values(${person.id},'missed','comment','97','ירח',now()-interval '1 hour','held',${late.id},'none')`
  const [{ id: moonId }] = await sql`select id from mychats.rules where name='Moon'`
  const plan = await call('batch-preview', { id: late.id, options: { ...options, rule_id: moonId } })
  assert.equal(plan.body.groups.send?.count, 1, JSON.stringify(plan.body))

  // Past the 7 days a DM is allowed only a public reply is left, and they already have one.
  await sql`update mychats.events set occurred=now()-interval '8 days' where external='missed'`
  const old = await call('batch-preview', {
    id: late.id,
    options: { ...options, rule_id: moonId, public_enabled: true, public_texts: ['סליחה על האיחור'] },
  })
  assert.equal(old.body.groups.public, undefined, JSON.stringify(old.body))
  assert.equal(old.body.groups.publicly?.count, 1)

  // 12. Turned off while its replies wait: skipped, and nothing to review.
  await sql`update mychats.channels set public_throttled_until=now()+interval '1 hour' where channel='instagram'`
  const held = ev('k', 'יפה', '98')
  assert.deepEqual(await send(held), [])
  const [{ revision }] = await sql`select revision from mychats.rules where id=${id}`
  assert.equal((await call('toggle', { id, revision, enabled: false })).status, 200)
  const off = await row(held)
  assert.equal(off.status, 'skipped')
  assert.equal(off.outcome, 'resolved')
})
