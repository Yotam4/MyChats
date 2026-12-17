import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'

// An opening message with a button, then the link with link buttons. Taps arrive as postbacks.
test('steps: opening message, tap, link buttons, typed replies, fallbacks and budgets', async (t) => {
  const { sql, request, email, user, pending } = await start(t)
  const settle = () => Promise.allSettled(pending.splice(0))
  const { drain, ingest, saveSecret, DM_BUDGET } = await import('../supabase/functions/mychats/store.ts')
  await sql`insert into mychats.operators(email) values(${email})`
  const ref = await saveSecret(sql, { access: 'token' })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    verified_at=now(),expires=now()+interval '50 days' where channel='instagram'`

  const sends = []
  let rejectTemplates = false
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input)
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (url.endsWith('/11/messages')) {
      const body = JSON.parse(init.body)
      if (rejectTemplates && body.recipient.comment_id && body.message.attachment)
        return Response.json({ error: { code: 100, message: 'Invalid parameter' } }, { status: 400 })
      sends.push(body)
      return Response.json({ message_id: 'm' + sends.length })
    }
    throw Error('Network access blocked for fixture: ' + url)
  })
  const api = async (action, body = {}) => {
    const res = await request(action, body)
    const data = await res.json()
    if (res.status !== 200) throw Error(action + ': ' + data.error)
    return data
  }
  const base = {
    name: 'Spring guide',
    channel: 'instagram',
    trigger: 'comment',
    media: '',
    keywords: ['link', 'מדריך'],
    exclusions: [],
    mode: 'phrase',
    endings: false,
    priority: 50,
    reply: 'Here is the guide',
  }
  const steps = {
    open: { text: 'Tap below and I will send it', button: 'Send me the link' },
    gate: null,
    final: { links: [{ label: 'Guide', url: 'https://example.com/guide' }] },
  }

  // 1. Validation: Meta's limits and the channel rules.
  const refused = async (rule) => (await request('save', { rule })).status
  assert.equal(
    await refused({
      ...base,
      steps: { ...steps, gate: { text: 'f', button: 'b', again: 'a' }, open: null },
    }),
    400,
  )
  assert.equal(await refused({ ...base, channel: 'tiktok', trigger: 'dm', steps }), 400)
  assert.equal(
    await refused({
      ...base,
      steps: { ...steps, final: { links: [{ label: 'x', url: 'http://a.b' }] } },
    }),
    400,
  )
  assert.equal(
    await refused({ ...base, steps: { ...steps, open: { text: 'x', button: 'a'.repeat(21) } } }),
    400,
  )
  assert.equal(
    await refused({ ...base, steps: { ...steps, open: { text: 'x'.repeat(641), button: 'b' } } }),
    400,
  )
  const fourLinks = Array.from({ length: 4 }, (_, i) => ({ label: 'L' + i, url: 'https://a.b/' + i }))
  assert.equal(await refused({ ...base, steps: { ...steps, final: { links: fourLinks } } }), 400)
  // Steps with no buttons and no links are the one-message automation.
  const plain = await api('save', {
    rule: { ...base, name: 'Plain', steps: { open: null, gate: null, final: { links: [] } } },
  })
  const ws0 = await api('workspace')
  assert.equal(ws0.rules.find((r) => r.id === plain.id).steps, null)
  await sql`delete from mychats.rules where id=${plain.id}`

  // Links that would pass Instagram's 1,000-byte text limit once written into the text.
  const longLinks = Array.from({ length: 3 }, (_, i) => ({
    label: 'L' + i,
    url: 'https://example.com/' + 'x'.repeat(400) + i,
  }))
  assert.equal(await refused({ ...base, steps: { ...steps, final: { links: longLinks } } }), 400)
  // A plain automation keeps the 1,000-byte reply even when the editor sends empty steps.
  const long = await api('save', {
    rule: {
      ...base,
      name: 'Long',
      reply: 'y'.repeat(900),
      steps: { open: null, gate: null, final: { links: [] } },
    },
  })
  await sql`delete from mychats.rules where id=${long.id}`

  // 2. Save, go live. Buttons need the tap webhook: a connection from before must reconnect.
  const saved = await api('save', { rule: { ...base, steps } })
  const early = await request('toggle', { id: saved.id, revision: saved.revision, enabled: true })
  assert.match((await early.json()).error, /Reconnect Instagram/)
  await sql`update mychats.channels set fields='messages,comments,messaging_postbacks' where channel='instagram'`
  await api('toggle', { id: saved.id, revision: saved.revision, enabled: true })
  const rule = (await api('workspace')).rules.find((r) => r.id === saved.id)
  assert.deepEqual(rule.steps, steps)
  await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${rule.id}`

  let n = 0
  const comment = (person, body = 'link please') =>
    ingest([
      {
        channel: 'instagram',
        account: '11',
        person,
        destination: person,
        label: 'p' + person,
        kind: 'comment',
        external: 'c' + ++n,
        media: '77',
        body,
        time: Date.now(),
      },
    ])
  const dm = (person, body, kind = 'dm', payload) =>
    ingest([
      {
        channel: 'instagram',
        account: '11',
        person,
        destination: person,
        label: '',
        kind,
        external: (kind === 'tap' ? 'pb' : 'd') + ++n,
        media: '',
        body,
        time: Date.now(),
        ...(payload ? { payload } : {}),
      },
    ])
  const tap = (person, payload = 'mc:open:' + rule.id, title = 'Send me the link') =>
    dm(person, title, 'tap', payload)
  const flow = async (person) =>
    (
      await sql`select f.stage,f.taps from mychats.flows f join mychats.threads t on t.id=f.thread where t.person=${person}`
    )[0]
  const last = async (person) =>
    (
      await sql`select e.kind,e.step,e.status,e.reason,e.reply from mychats.events e join mychats.threads t on t.id=e.thread
        where t.person=${person} order by e.created desc, e.id desc limit 1`
    )[0]
  const results = []
  const note = async (what, person) => {
    const e = await last(person)
    results.push({ what, kind: e.kind, step: e.step ?? '', status: e.status, reason: e.reason ?? '' })
  }

  // 3. A comment gets the opening message with a postback button, as a private reply.
  await comment('201')
  await drain()
  assert.equal(sends.length, 1)
  assert.deepEqual(sends[0].recipient, { comment_id: 'c1' })
  assert.deepEqual(sends[0].message.attachment.payload, {
    template_type: 'button',
    text: 'Tap below and I will send it',
    buttons: [{ type: 'postback', title: 'Send me the link', payload: 'mc:open:' + rule.id }],
  })
  assert.deepEqual(await flow('201'), { stage: 'opened', taps: 0 })
  await note('comment', '201')

  // 4. The tap gets the link with its link button, as a normal DM.
  await tap('201')
  await drain()
  assert.equal(sends.length, 2)
  assert.deepEqual(sends[1].recipient, { id: '201' })
  // The link button goes through our redirect, which knows the real link.
  const [btn] = sends[1].message.attachment.payload.buttons
  assert.equal(sends[1].message.attachment.payload.buttons.length, 1)
  assert.equal(btn.type, 'web_url')
  assert.equal(btn.title, 'Guide')
  assert.match(btn.url, /^https:\/\/test\.invalid\/functions\/v1\/mychats\/l\/[0-9A-Za-z]{8}$/)
  const [code] = await sql`select url,clicks from mychats.links where code=${btn.url.slice(-8)}`
  assert.deepEqual({ ...code }, { url: 'https://example.com/guide', clicks: 0 })
  assert.equal(sends[1].message.attachment.payload.text, 'Here is the guide')
  assert.deepEqual(await flow('201'), { stage: 'done', taps: 0 })
  await note('tap', '201')

  // 5. Meta retries the same postback: one link only. A second tap: no second link.
  const [mid] = await sql`select external from mychats.events where kind='tap' limit 1`
  await ingest([
    {
      channel: 'instagram',
      account: '11',
      person: '201',
      destination: '201',
      label: '',
      kind: 'tap',
      external: mid.external,
      media: '',
      body: 'Send me the link',
      time: Date.now(),
      payload: 'mc:open:' + rule.id,
    },
  ])
  await tap('201')
  await drain()
  assert.equal(sends.length, 2)
  assert.equal((await last('201')).reason, 'Link already sent')
  // A tap after the link needs nothing from the owner: it stays out of review.
  const quiet =
    await sql`select outcome,review_note from mychats.events where kind='tap' and reason='Link already sent'`
  assert.ok(quiet.length)
  for (const e of quiet)
    assert.deepEqual(e, { outcome: 'resolved', review_note: 'Tap: Link already sent' })
  await note('tap again', '201')

  // A link that failed does not count as sent: the next tap sends it.
  await comment('211')
  await drain()
  await tap('211')
  await sql`update mychats.events e set status='failed',reason='test' from mychats.threads t
    where t.id=e.thread and t.person='211' and e.step='final'`
  await tap('211')
  await drain()
  assert.equal((await last('211')).status, 'accepted')
  assert.equal((await last('211')).step, 'final')
  // A link still waiting when they comment again does not end the steps that comment started.
  await comment('213')
  await drain()
  await sql`update mychats.channels set throttled_until=now()+interval '1 hour' where channel='instagram'`
  await tap('213')
  await sql`update mychats.flows f set started=now()+interval '1 second' from mychats.threads t
    where t.id=f.thread and t.person='213'`
  await sql`update mychats.channels set throttled_until=null where channel='instagram'`
  await drain()
  assert.equal((await last('213')).status, 'accepted')
  assert.equal((await flow('213')).stage, 'opened')
  // Typing the button before the opening went out is an ordinary DM.
  await sql`update mychats.channels set throttled_until=now()+interval '1 hour' where channel='instagram'`
  await comment('212')
  await dm('212', 'Send me the link')
  assert.equal((await last('212')).reason, 'No matching rule')
  await sql`update mychats.channels set throttled_until=null where channel='instagram'`
  await drain()

  // 6. Typing the button's words works like tapping it.
  await comment('202', 'מדריך')
  await drain()
  const beforeTyped = sends.length
  await dm('202', 'send me the LINK!')
  await drain()
  assert.equal(sends.length, beforeTyped + 1)
  assert.equal(sends.at(-1).message.attachment.payload.text, 'Here is the guide')
  const typed = await last('202')
  assert.equal(typed.kind, 'dm')
  assert.equal(typed.step, 'final')
  await note('typed the button', '202')
  // Other words are ordinary DMs (no DM automation: no reply).
  await dm('202', 'thanks!')
  assert.equal((await last('202')).reason, 'No matching rule')

  // 7. A button that is not ours, and a tap after the automation was turned off.
  await tap('203', 'GET_STARTED', 'Get started')
  assert.equal((await last('203')).reason, 'Not a MyChats button')
  await comment('204')
  await drain()
  const live = (await api('workspace')).rules.find((r) => r.id === rule.id)
  await api('toggle', { id: live.id, revision: live.revision, enabled: false })
  await tap('204')
  await drain()
  assert.equal((await last('204')).reason, 'Automation turned off')
  // The person asked and got nothing: the owner sees it in review.
  const [missed] =
    await sql`select e.outcome from mychats.events e join mychats.threads t on t.id=e.thread
    where t.person='204' and e.kind='tap'`
  assert.equal(missed.outcome, 'open')
  await note('tap, automation off', '204')
  const off = (await api('workspace')).rules.find((r) => r.id === rule.id)
  await api('toggle', { id: off.id, revision: off.revision, enabled: true })
  await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${rule.id}`

  // 8. Opted-out people and human takeover: a tap gets nothing.
  await comment('205')
  await drain()
  await sql`update mychats.threads set paused=true where person='205'`
  await tap('205')
  assert.equal((await last('205')).reason, 'Human takeover')

  // 9. Instagram refuses buttons in a private reply: the opening goes as text, and so do the next.
  rejectTemplates = true
  const before = sends.length
  await comment('206')
  await drain()
  assert.equal(sends.length, before + 1)
  assert.equal(
    sends.at(-1).message.text,
    'Tap below and I will send it\n\nReply "Send me the link" to get it',
  )
  const [chan] = await sql`select buttons_rejected from mychats.channels where channel='instagram'`
  assert.ok(chan.buttons_rejected)
  await note('buttons refused: text instead', '206')
  rejectTemplates = false
  await comment('207')
  await drain()
  assert.match(sends.at(-1).message.text, /Reply "Send me the link" to get it$/)
  // They reply with the words and still get the link (DMs keep their buttons).
  await dm('207', 'Send me the link')
  await drain()
  assert.ok(sends.at(-1).message.attachment)
  await note('typed after text opening', '207')
  await sql`update mychats.channels set buttons_rejected=null`
  // A refused link (say, one bad URL) falls back for that message only, not the channel.
  const links = await api('save', {
    rule: {
      ...base,
      name: 'Links only',
      keywords: ['atlas'],
      steps: { open: null, gate: null, final: steps.final },
    },
  })
  await api('toggle', { id: links.id, revision: links.revision, enabled: true })
  await sql`update mychats.rules set updated=now()-interval '1 minute' where id=${links.id}`
  rejectTemplates = true
  await comment('214', 'atlas')
  await drain()
  rejectTemplates = false
  assert.match(
    sends.at(-1).message.text,
    /^Here is the guide\n\nGuide: https:\/\/test\.invalid\/functions\/v1\/mychats\/l\/[0-9A-Za-z]{8}$/,
  )
  // The inbox keeps the owner's own link.
  const [kept] = await sql`select e.reply from mychats.events e join mychats.threads t on t.id=e.thread
    where t.person='214' and e.kind='comment'`
  assert.equal(kept.reply, 'Here is the guide\n\nGuide: https://example.com/guide')
  const [after] = await sql`select buttons_rejected from mychats.channels where channel='instagram'`
  assert.equal(after.buttons_rejected, null)
  await note('link refused: text, channel unflagged', '214')

  // 10. Budgets: 740 private replies this hour hold back comments, not taps.
  await comment('208')
  await drain()
  const [filler] = await sql`select id from mychats.threads where person='208'`
  await sql`insert into mychats.events(thread,external,kind,body,occurred,status,claimed)
    select ${filler.id},'past-'||i,'comment','',now(),'accepted',now()-interval '5 minutes'
    from generate_series(1, 740) i`
  const sent = sends.length
  await comment('209')
  await tap('208')
  await drain()
  assert.equal(sends.length, sent + 1)
  assert.deepEqual(sends.at(-1).recipient, { id: '208' })
  assert.equal((await last('209')).status, 'queued')
  await note('tap with 740 replies this hour', '208')
  await note('comment with 740 replies this hour', '209')
  assert.ok(DM_BUDGET > 740)
  await sql`delete from mychats.events where external like 'past-%'`
  await drain()

  // 11. A live edit waits as a draft with its steps; publish copies them.
  const current = (await api('workspace')).rules.find((r) => r.id === rule.id)
  const edited = {
    ...base,
    id: current.id,
    revision: current.revision,
    steps: { ...steps, open: { text: 'New opening', button: 'Get it' } },
  }
  const draft = await api('save', { rule: edited })
  let ws = await api('workspace')
  assert.equal(ws.rules.find((r) => r.id === rule.id).steps.open.text, 'Tap below and I will send it')
  assert.equal(ws.rules.find((r) => r.id === rule.id).draft.steps.open.text, 'New opening')
  await api('publish', { id: rule.id, revision: draft.revision })
  ws = await api('workspace')
  assert.equal(ws.rules.find((r) => r.id === rule.id).steps.open.button, 'Get it')

  // 12. An automation from before steps still sends one plain message.
  const old =
    await sql`insert into mychats.rules(channel,account,name,trigger,keywords,exclusions,mode,reply,priority,enabled,updated)
    values('instagram','11','Old','comment','{map}','{}','phrase','The map',90,true,now()-interval '1 minute') returning id`
  await comment('210', 'map')
  await drain()
  assert.deepEqual(sends.at(-1).message, { text: 'The map' })
  assert.equal((await last('210')).step, null)
  assert.equal(old.length, 1)

  // Activity carries the step and buttons.
  ws = await api('workspace')
  const opening = ws.events.find((e) => e.step === 'open')
  assert.equal(opening.message.buttons[0].title, 'Send me the link')
  await settle()
  if (process.env.STEPS_TABLE) console.table(results)
})
