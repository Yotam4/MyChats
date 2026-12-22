import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

test('saved replies: save, order, edit, delete, and what automations already say', async (t) => {
  const { sql, request, email, user } = await start(t)
  await sql`insert into mychats.operators(email) values(${email})`
  t.mock.method(globalThis, 'fetch', async (input) => {
    if (String(input) === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    throw Error('Network access blocked for fixture: ' + input)
  })
  const call = async (action, body, status = 200) => {
    const r = await request(action, body)
    const data = await r.json()
    assert.equal(r.status, status, JSON.stringify(data))
    return data
  }
  const bodies = (l) => l.saved.map((s) => s.body)
  const A = 'שלחנו לך הודעה בפרטי 📩'
  const B = 'בדקו את ההודעות 🙂'
  const C = 'תודה! הנה המדריך למעיינות.\nשמרו אותו לטיול הבא 🌿'
  const D = 'זה מה שכדאי לקחת 🎒'
  const steps = {
    open: { text: 'היי', button: 'מדריך', more: [{ id: 1, button: 'ציוד', reply: D, links: [] }] },
    gate: null,
    final: { links: [] },
  }
  await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,public_replies,steps)
    values('instagram','11','מדריך','comment','{מדריך}','{}','phrase',${C},1,false,${[A, B]},${sql.json(steps)})`

  // Nothing saved yet: what the automations say is offered.
  let l = await call('saved')
  assert.deepEqual(l, { saved: [], suggested: [A, B, C, D] })
  // Saving keeps the written order, trims, and takes them out of the suggestions.
  l = await call('saved-add', { texts: [' ' + B + ' ', C] })
  assert.deepEqual(bodies(l), [B, C])
  assert.deepEqual(l.suggested, [A, D])
  // Saving one again only moves it up.
  l = await call('saved-add', { texts: [C] })
  assert.deepEqual(bodies(l), [C, B])
  // Picking one moves it up next time.
  const id = (body) => l.saved.find((s) => s.body === body).id
  await call('saved-used', { id: id(B) })
  l = await call('saved')
  assert.deepEqual(bodies(l), [B, C])
  // An edit changes the saved text only; the automation keeps its own.
  l = await call('saved-edit', { id: id(B), text: 'Sent! Check your DMs' })
  assert.deepEqual(bodies(l), ['Sent! Check your DMs', C])
  assert.deepEqual(l.suggested, [A, B, D])
  const [rule] = await sql`select public_replies from mychats.rules`
  assert.deepEqual(rule.public_replies, [A, B])
  // No twins, no empty or unsendable texts.
  assert.match(
    (await call('saved-edit', { id: id(C), text: 'Sent! Check your DMs' }, 400)).error,
    /already/,
  )
  await call('saved-add', { texts: ['  '] }, 400)
  await call('saved-add', { texts: ['א'.repeat(501)] }, 400)
  const gone = id(C)
  l = await call('saved-delete', { id: gone })
  assert.deepEqual(bodies(l), ['Sent! Check your DMs'])
  assert.match((await call('saved-edit', { id: gone, text: 'x' }, 400)).error, /deleted/)
  // The list is capped; saving again what is already there still works at the cap.
  await sql`insert into mychats.saved_replies(body) select 'r'||g from generate_series(1,199) g`
  assert.match((await call('saved-add', { texts: ['one more'] }, 400)).error, /200/)
  await call('saved-add', { texts: ['r5'] })
  // Only a signed-in operator.
  assert.equal((await request('saved', {}, {})).status, 401)
  await sql`delete from mychats.operators`
  assert.equal((await request('saved')).status, 403)
})
