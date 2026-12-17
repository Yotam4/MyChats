import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// Catch-up with an automation that has steps sends its opening message, with the button,
// and starts each person's steps. A custom reply stays plain text.
test('steps: catch-up sends the opening message and starts the steps', async (t) => {
  const { sql, user } = await start(t)
  const { drain, ingest, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  const { confirm } = await import('../supabase/functions/mychats/batches.ts')
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    expires=now()+interval '50 days' where channel='instagram'`
  const steps = {
    open: { text: 'Sorry for the wait! Tap below', button: 'Send me the link' },
    gate: null,
    final: { links: [{ label: 'Guide', url: 'https://example.com/guide' }] },
  }
  const [rule] =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,steps)
    values('instagram','11','Guide','comment','{link}','{}','phrase','Here',1,true,${sql.json(steps)}) returning id`
  const sends = []
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    if (String(input).endsWith('/11/messages')) {
      sends.push(JSON.parse(init.body))
      return Response.json({ message_id: 'm' + sends.length })
    }
    throw Error('Network access blocked for fixture: ' + input)
  })
  async function batch(media, people) {
    const [b] =
      await sql`insert into mychats.batches(media,status) values(${media},'ready') returning id`
    for (const p of people) {
      const [th] = await sql`insert into mychats.threads(channel,account,person,label,destination)
        values('instagram','11',${p},${'p' + p},${p})
        on conflict(channel,account,person) do update set label=excluded.label returning id`
      await sql`insert into mychats.events(thread,external,kind,media,body,occurred,status,batch,answered)
        values(${th.id},${media + '-' + p},'comment',${media},'link',now()-interval '2 hours','held',${b.id},'none')`
    }
    return b.id
  }
  const options = { since: null, public_enabled: false, public_texts: [] }

  // An automation with an opening message: every queued reply is the opening, with its button.
  const first = await batch('40', ['301', '302', '303'])
  // 302 already tapped through an older opening: the catch-up starts them over.
  const [t302] = await sql`select id from mychats.threads where person='302'`
  await sql`insert into mychats.flows(thread,rule_id,stage,taps) values(${t302.id},${rule.id},'done',3)`
  // An automation that is off would ignore every tap on its button.
  await sql`update mychats.rules set enabled=false where id=${rule.id}`
  await assert.rejects(
    confirm(first, { ...options, rule_id: rule.id, custom_reply: null }, user),
    /Turn this automation on first/,
  )
  await sql`update mychats.rules set enabled=true where id=${rule.id}`
  const result = await confirm(first, { ...options, rule_id: rule.id, custom_reply: null }, user)
  assert.equal(result.private, 3)
  await drain()
  assert.equal(sends.length, 3)
  for (const s of sends) {
    assert.ok(s.recipient.comment_id)
    assert.equal(s.message.attachment.payload.text, 'Sorry for the wait! Tap below')
    assert.equal(s.message.attachment.payload.buttons[0].payload, 'mc:open:' + rule.id)
  }
  const flows = await sql`select stage,taps from mychats.flows where rule_id=${rule.id}`
  assert.equal(flows.length, 3)
  assert.ok(flows.every((f) => f.stage === 'opened' && f.taps === 0))
  const queued = await sql`select step,message from mychats.events where batch=${first}`
  assert.ok(queued.every((e) => e.step === 'open' && e.message.buttons.length === 1))
  // The comments are older than the confirm, but the opening went out after it: typing the
  // button's words still gets the link.
  await ingest([
    {
      channel: 'instagram',
      account: '11',
      person: '301',
      destination: '301',
      label: '',
      kind: 'dm',
      external: 'typed-301',
      media: '',
      body: 'send me the link',
      time: Date.now(),
    },
  ])
  await drain()
  assert.equal(sends.length, 4)
  assert.deepEqual(sends.at(-1).recipient, { id: '301' })
  assert.equal(sends.at(-1).message.attachment.payload.text, 'Here')

  // A custom reply: plain text, no steps started.
  const second = await batch('41', ['304'])
  await confirm(second, { ...options, rule_id: null, custom_reply: 'Sorry we missed you' }, user)
  await drain()
  assert.deepEqual(sends.at(-1).message, { text: 'Sorry we missed you' })
  const [plain] = await sql`select step,message from mychats.events where batch=${second}`
  assert.equal(plain.step, null)
  assert.equal(plain.message, null)
  const [t304] = await sql`select id from mychats.threads where person='304'`
  assert.equal((await sql`select 1 from mychats.flows where thread=${t304.id}`).length, 0)
})
