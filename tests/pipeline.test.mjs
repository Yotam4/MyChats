import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'
import { readFileSync } from 'node:fs'
import { createHmac, randomUUID } from 'node:crypto'

test('Postgres + HTTP pipeline, isolated from live providers', async (t) => {
  const { request, handler, email, user, sql, db, pending } = await start(t)
  let revoked = false
  let username
  let profileId = '11'
  let subscriptions = 0
  let rejectSubscription = false
  let denyAssignment = false
  let profileReads = 0
  const sends = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith('https://test.invalid/auth/v1/signup')) return Response.json({})
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (url.startsWith('https://graph.facebook.com/v27.0/oauth/access_token?'))
      return Response.json({ access_token: randomUUID(), expires_in: 5184000 })
    if (url.endsWith('/me?fields=client_business_id')) return Response.json({ client_business_id: '33' })
    if (url.endsWith('/me/assigned_instagram_accounts')) {
      if (denyAssignment)
        return Response.json(
          { error: { code: 100, message: 'Permission denied for instagram_basic' } },
          { status: 400 },
        )
      return Response.json({ data: [{ id: '11' }] })
    }
    if (url.endsWith('/11?fields=id,username')) {
      profileReads++
      return Response.json({ id: profileId, username })
    }
    if (url.endsWith('/11/subscribed_apps')) {
      if (rejectSubscription)
        return Response.json({ error: { code: 100, message: 'private' } }, { status: 400 })
      subscriptions++
      return Response.json({ success: true })
    }
    if (revoked && url.includes('/11/media?'))
      return Response.json({ error: { code: 190 } }, { status: 400 })
    if (url.includes('/11/media?')) return Response.json({ data: [{ id: '25' }] })
    if (url.includes('/25/comments?'))
      return Response.json({
        data: [
          {
            id: '123',
            from: { id: '303' },
            text: 'link',
            timestamp: new Date(Date.now() - 3 * 86400000),
          },
        ],
      })
    if (url.endsWith('/11/messages')) {
      sends.push(JSON.parse(init.body))
      return Response.json({ message_id: 'receipt' })
    }
    throw Error('Network access blocked for fixture')
  })
  assert.equal((await request('workspace')).status, 403)
  await db.exec(readFileSync('supabase/migrations/20261214084503_first_operator.sql', 'utf8'))
  const invite = 'private-setup-code'
  const { createHash } = await import('node:crypto')
  await sql`update mychats.runtime set invite_hash=${createHash('sha256').update(invite).digest('hex')},invite_until=now()+interval '5 minutes'`
  const claim = { email, password: 'not-a-real-password', invite }
  assert.equal((await request('signup', { ...claim, invite: 'wrong' })).status, 403)
  assert.equal((await request('signup', claim)).status, 200)
  assert.equal((await request('signup', claim)).status, 403)
  const api = async (action, body) => {
    const r = await request(action, body)
    const data = await r.json()
    assert.equal(r.status, 200, action + ' ' + JSON.stringify(data))
    return data
  }
  const secret = 'test-signing-key'
  const legacySubmission = await request('configure', {
    channel: 'instagram',
    config: { appId: '111', secret, verify: randomUUID() },
  })
  assert.equal(legacySubmission.status, 400)
  await api('configure', {
    channel: 'instagram',
    config: { appId: '111', configId: '222', secret, verify: 'abcdefghijklmnopqrstuvwx' },
  })
  const blocked = await request('connect', { channel: 'instagram', verified_at: new Date() })
  assert.equal(blocked.status, 409)
  assert.match((await blocked.json()).error, /Verify the Instagram webhook/)
  assert.equal((await sql`select count(*)::int n from mychats.states`)[0].n, 0)
  const challenge = await handler(
    new Request(
      'https://test.invalid/mychats/hooks/instagram?hub.mode=subscribe&hub.challenge=hello&hub.verify_token=abcdefghijklmnopqrstuvwx',
    ),
  )
  assert.equal(await challenge.text(), 'hello')
  const instagram = async () =>
    (await api('workspace')).connections.find((c) => c.channel === 'instagram')
  const sample = { object: 'instagram', entry: [{ id: '4488', changes: [] }] }
  const signature = createHmac('sha256', secret).update(JSON.stringify(sample)).digest('hex')
  const signed = await request('hooks/instagram', sample, {
    'x-hub-signature-256': 'sha256=' + signature,
  })
  assert.equal(signed.status, 200)
  const before = await instagram()
  assert.ok(before.verified_at && before.signed_at)
  assert.equal(before.received_at, null)
  assert.equal(before.connected, false)
  assert.equal(before.account, null)
  assert.equal(before.label, null)
  const grant = async () => {
    const { url, state } = await api('connect', { channel: 'instagram' })
    assert.equal(new URL(url).searchParams.get('state'), state)
    return { channel: 'instagram', state, code: randomUUID() }
  }
  const countSecrets = async () => (await sql`select count(*)::int as n from vault.secrets`)[0].n
  const initialCount = await countSecrets()
  denyAssignment = true
  const log = t.mock.method(console, 'warn', () => {})
  const denied = await request('callback', await grant())
  assert.equal(denied.status, 422)
  assert.match((await denied.json()).error, /Instagram assignment lookup failed \(Meta 100\)/)
  assert.equal(log.mock.calls.length, 1)
  assert.deepEqual(JSON.parse(log.mock.calls[0].arguments[0]), {
    event: 'instagram_login_failed',
    stage: 'account_lookup',
    status: 400,
    code: 100,
    subcode: null,
    category: 'permission',
    permission_mentions: ['instagram_basic'],
    access_mentions: [],
    portfolio: 'id_present',
  })
  assert.equal(profileReads, 0)
  assert.equal(subscriptions, 0)
  assert.equal(sends.length, 0)
  assert.equal(await countSecrets(), initialCount)
  assert.deepEqual(await instagram(), before)
  log.mock.resetCalls()
  denyAssignment = false
  for (const other of ['el.amaayan', 'personal_example']) {
    username = other
    const callback = { ...(await grant()), expectedHandle: other }
    const rejected = await request('callback', callback)
    assert.equal(rejected.status, 400)
    assert.match((await rejected.json()).error, /Only @ela\.maayan /)
    assert.match((await (await request('callback', callback)).json()).error, /Expired connection/)
    assert.deepEqual(await instagram(), before)
    assert.equal(await countSecrets(), initialCount)
    assert.equal(subscriptions, 0)
  }
  username = 'ela.maayan'
  profileId = '12'
  const mismatched = await request('callback', await grant())
  assert.equal(mismatched.status, 400)
  assert.match((await mismatched.json()).error, /profile ID did not match/)
  assert.equal(await countSecrets(), initialCount)
  assert.deepEqual(await instagram(), before)
  assert.equal(subscriptions, 0)
  profileId = '11'
  rejectSubscription = true
  const failed = await request('callback', await grant())
  assert.equal(failed.status, 422)
  const { error } = await failed.json()
  assert.match(error, /Webhook subscription failed \(Meta 100\)/)
  assert.doesNotMatch(error, /private/)
  assert.equal(log.mock.calls.length, 1)
  assert.equal(JSON.parse(log.mock.calls[0].arguments[0]).stage, 'account_subscription')
  log.mock.restore()
  assert.equal(await countSecrets(), initialCount)
  assert.deepEqual(await instagram(), before)
  assert.equal(subscriptions, 0)
  rejectSubscription = false
  await api('callback', await grant())
  assert.equal(subscriptions, 1)
  assert.equal(await countSecrets(), initialCount + 1)
  const connected = await instagram()
  assert.equal(connected.label, '@ela.maayan')
  assert.equal(connected.account, '11')
  assert.equal(connected.connected, true)
  assert.equal(sends.length, 0)
  await api('save', {
    rule: {
      name: 'QA test',
      channel: 'instagram',
      trigger: 'comment',
      media: '25',
      mode: 'phrase',
      keywords: ['link', 'קישור'],
      exclusions: ['cancel'],
      reply: 'Test',
      priority: 9,
    },
  })
  const first = (await api('workspace')).rules[0]
  assert.equal(first.enabled, false)
  await api('toggle', { ...first, enabled: true })
  async function event(mid, body, dm = false, from = '22', at = Date.now() + 1000) {
    const obj = {
      object: 'instagram',
      entry: [
        {
          id: '11',
          time: at,
          ...(dm
            ? {
                messaging: [
                  {
                    sender: { id: '22' },
                    recipient: { id: '11' },
                    timestamp: Date.now(),
                    message: { mid, text: body },
                  },
                ],
              }
            : {
                changes: [
                  {
                    field: 'comments',
                    value: { id: mid, from: { id: from }, media: { id: '25' }, text: body },
                  },
                ],
              }),
        },
      ],
    }
    const sig = createHmac('sha256', secret).update(JSON.stringify(obj)).digest('hex')
    const res = await request('hooks/instagram', obj, { 'x-hub-signature-256': 'sha256=' + sig })
    assert.equal(res.status, 200, await res.text())
    await Promise.all(pending.splice(0))
  }
  assert.equal((await request('hooks/instagram', {})).status, 403)
  await event('comment-1', 'קישור')
  await event('comment-1', 'קישור')
  await event('comment-2', 'link!')
  assert.deepEqual(sends, [{ recipient: { comment_id: 'comment-1' }, message: { text: 'Test' } }])
  const ws = await api('workspace')
  const summary = await api('workspace', { summary: true })
  assert.deepEqual(summary.rules, ws.rules)
  assert.deepEqual(summary.events, [])
  assert.deepEqual(summary.threads, [])
  assert.equal(ws.events.length, 2)
  const [stats] = (await api('stats-overview')).rules
  assert.deepEqual(stats, { id: ws.rules[0].id, commented: 1, dm: 1, replied: 1, clicked: 0, others: 0 })
  const id = ws.threads[0].id
  const manual = { id, request: randomUUID(), reply: 'manual' }
  assert.equal((await request('manual', manual)).status, 400)
  await event('m1', 'question', true)
  await api('manual', manual)
  await Promise.all(pending.splice(0))
  assert.equal(sends[1].recipient.id, '22')
  // A reply by hand leaves their automations on.
  assert.equal((await api('workspace')).threads[0].paused, false)
  await event('m2', 'STOP', true)
  assert.equal((await request('manual', { ...manual, request: randomUUID() })).status, 400)
  const scan = await api('discover', { media: '25' })
  assert.equal(scan.added, 1)
  const afterScan = await api('workspace')
  const candidate = afterScan.events.find((e) => e.reason === 'Imported for review')
  assert.equal(candidate.status, 'skipped')
  assert.equal(afterScan.threads.find((x) => x.id === candidate.thread).last_dm, null)
  await api('review', { id: candidate.id, outcome: 'resolved', note: 'Handled elsewhere' })
  assert.equal((await api('discover', { media: '25' })).known, 1)
  assert.equal((await api('workspace')).events.find((e) => e.id === candidate.id).outcome, 'resolved')
  assert.equal(sends.length, 2)
  const { discover } = await import('../supabase/functions/mychats/store.ts')
  const batch = Array.from({ length: 100 }, (_, i) => ({
    id: 'fixture-' + i,
    from: { id: String(1000 + (i % 5)) },
    timestamp: new Date(Date.now() - 86400000).toISOString(),
    text: 'link',
  }))
  assert.deepEqual(await discover('11', '25', batch), { scanned: 100, added: 100, skipped: 0, known: 0 })
  assert.equal((await discover('11', '25', batch)).known, 100)
  const full = await api('workspace')
  assert.equal(full.threads.length, 7)
  assert.equal(full.events.filter((e) => e.reason === 'Imported for review').length, 101)
  assert.equal(sends.length, 2)
  // Draft → publish: editing a live automation keeps it live.
  const fields = (r) => ({
    id: r.id,
    revision: r.revision,
    name: r.name,
    channel: r.channel,
    trigger: r.trigger,
    media: r.media,
    mode: r.mode,
    endings: r.endings,
    keywords: r.keywords,
    exclusions: r.exclusions,
    reply: r.reply,
    priority: r.priority,
  })
  const reason = async (mid) =>
    (await sql`select reason from mychats.events where external=${mid}`)[0].reason
  const live = (await api('workspace')).rules.find((r) => r.name === 'QA test')
  assert.equal(live.enabled, true)
  const savedDraft = await api('save', { rule: { ...fields(live), keywords: ['מפה'], reply: 'Map' } })
  assert.equal(savedDraft.id, live.id)
  assert.notEqual(savedDraft.revision, live.revision)
  let edited = (await api('workspace')).rules.find((r) => r.id === live.id)
  assert.equal(edited.enabled, true)
  assert.deepEqual(edited.keywords, ['link', 'קישור'])
  assert.deepEqual(edited.draft.keywords, ['מפה'])
  await event('comment-d1', 'הקישור', false, '44')
  assert.equal(sends.at(-1).message.text, 'Test')
  await event('comment-d2', 'מפה', false, '55')
  assert.equal(await reason('comment-d2'), 'No matching rule')
  // A reply queued by the live version.
  const [thread44] = await sql`select id from mychats.threads where person='44'`
  await sql`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,status)
    values(${thread44.id},'queued-old','comment','77','link',now(),${live.id},${live.revision},'Queued before publish','queued')`
  assert.equal((await request('publish', { id: live.id, revision: live.revision })).status, 400)
  const liveSince = (await sql`select updated from mychats.rules where id=${live.id}`)[0].updated
  await api('publish', { id: edited.id, revision: edited.revision })
  // Publishing never moves the live-since time: a comment made just before still matches.
  assert.equal(
    +(await sql`select updated from mychats.rules where id=${live.id}`)[0].updated,
    +liveSince,
  )
  const published = (await api('workspace')).rules.find((r) => r.id === live.id)
  assert.equal(published.enabled, true)
  assert.equal(published.draft, null)
  assert.deepEqual(published.keywords, ['מפה'])
  const { drain } = await import('../supabase/functions/mychats/store.ts')
  await drain()
  assert.equal(sends.at(-1).message.text, 'Queued before publish')
  await event('comment-d3', 'המפה', false, '66')
  assert.equal(sends.at(-1).message.text, 'Map')
  // Discard keeps the live version; turning off cancels queued replies.
  await api('save', { rule: { ...fields(published), reply: 'Discard me' } })
  edited = (await api('workspace')).rules.find((r) => r.id === live.id)
  await api('discard', { id: edited.id, revision: edited.revision })
  edited = (await api('workspace')).rules.find((r) => r.id === live.id)
  assert.equal(edited.draft, null)
  assert.equal(edited.reply, 'Map')
  // A live automation keeps its channel; changing it needs the automation off.
  const onIg = (await api('workspace')).rules.find((r) => r.id === live.id)
  const moved = await request('save', {
    rule: { ...fields(onIg), channel: 'facebook', trigger: 'dm', media: '' },
  })
  assert.match((await moved.json()).error, /Turn the automation off/)
  // A stale revision when turning off says the rule changed, not that the channel is broken.
  const stale = await request('toggle', { id: edited.id, revision: live.revision, enabled: false })
  assert.match((await stale.json()).error, /Rule changed/)
  await sql`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,status)
    values(${thread44.id},'queued-off','comment','78','link',now(),${live.id},${edited.revision},'Never','queued')`
  await api('toggle', { id: edited.id, revision: edited.revision, enabled: false })
  assert.equal(await reason('queued-off'), 'Automation turned off')
  // A draft from an older format asks to be discarded instead of failing.
  const legacy = (await api('workspace')).rules.find((r) => r.id === live.id)
  await sql`update mychats.rules set draft='{"name":"old"}'::jsonb where id=${live.id}`
  const broken = await request('publish', { id: legacy.id, revision: legacy.revision })
  assert.match((await broken.json()).error, /out of date/)
  await sql`update mychats.rules set draft=null where id=${live.id}`
  // Saving an automation that is off edits it directly.
  const off = (await api('workspace')).rules.find((r) => r.id === live.id)
  await api('save', { rule: { ...fields(off), reply: 'Direct' } })
  const direct = (await api('workspace')).rules.find((r) => r.id === live.id)
  assert.equal(direct.reply, 'Direct')
  assert.equal(direct.draft, null)
  await api('toggle', { id: direct.id, revision: direct.revision, enabled: true })
  assert.equal(sends.length, 5)
  // Reply lateness is an operator setting: 24 h by default, 1 h to 7 days.
  assert.equal((await api('workspace')).settings.reply_window_hours, 24)
  assert.equal((await request('settings', { reply_window_hours: 0 })).status, 400)
  assert.equal((await request('settings', { reply_window_hours: 169 })).status, 400)
  await sql`update mychats.rules set updated=now()-interval '3 hours' where id=${live.id}`
  const twoHoursAgo = Date.now() - 2 * 3600000
  await event('late-24h', 'מפה', false, '77', twoHoursAgo)
  assert.equal(sends.length, 6)
  assert.equal(sends.at(-1).message.text, 'Direct')
  await api('settings', { reply_window_hours: 1 })
  assert.equal((await api('workspace')).settings.reply_window_hours, 1)
  await event('late-1h', 'מפה', false, '88', twoHoursAgo)
  assert.equal(await reason('late-1h'), 'Delayed event')
  // A reply queued under a longer window expires once the window shrinks.
  const [thread88] = await sql`select id from mychats.threads where person='88'`
  await sql`insert into mychats.events(thread,external,kind,media,body,occurred,rule_id,revision,reply,status)
    values(${thread88.id},'queued-late','comment','79','link',now()-interval '2 hours',${live.id},${direct.revision},'Late','queued')`
  await drain()
  assert.equal(await reason('queued-late'), 'Reply expired')
  await api('settings', { reply_window_hours: 24 })
  assert.equal(sends.length, 6)
  // The poll asks only for what changed since its last answer.
  const loaded = await api('workspace')
  assert.ok(loaded.cursor)
  const since = new Date()
  await new Promise((r) => setTimeout(r, 20))
  const quiet = await api('workspace', { since })
  assert.deepEqual([quiet.events.length, quiet.threads.length, !!quiet.full], [0, 0, false])
  const [touched] = await sql`select id,thread from mychats.events where external='late-1h'`
  await api('review', { id: touched.id, outcome: 'resolved', note: 'Answered by hand' })
  await api('pause', { id: thread44.id, paused: true })
  const delta = await api('workspace', { since })
  assert.deepEqual(
    delta.events.map((e) => [e.id, e.outcome]),
    [[touched.id, 'resolved']],
  )
  assert.deepEqual(delta.threads.map((x) => x.id).sort(), [touched.thread, thread44.id].sort())
  assert.equal(delta.threads.find((x) => x.id === thread44.id).paused, true)
  // Too much changed at once: the answer asks for a full reload instead.
  await sql`insert into mychats.events(thread,external,kind,body,occurred,status)
    select ${thread44.id},'bulk-'||i,'manual','',now(),'accepted' from generate_series(1,500) i`
  assert.equal((await api('workspace', { since })).full, true)
  assert.equal((await request('workspace', { since: 'yesterday-ish' })).status, 400)
  revoked = true
  assert.equal((await request('media')).status, 422)
  assert.match(
    (await api('workspace')).connections.find((x) => x.channel === 'instagram').issue,
    /Reconnect/,
  )
  const draft = {
    name: 'Any',
    channel: 'instagram',
    trigger: 'comment',
    media: '',
    exclusions: [],
    reply: 'Hi',
    priority: 1,
  }
  assert.equal((await request('save', { rule: { ...draft, mode: 'phrase', keywords: [] } })).status, 400)
  await api('save', { rule: { ...draft, mode: 'any', keywords: [], endings: true } })
  const saved = (await api('workspace')).rules.find((r) => r.name === 'Any')
  assert.equal(saved.mode, 'any')
  assert.equal(saved.endings, true)
  await api('disconnect', { channel: 'instagram' })
  const final = await api('workspace')
  assert.ok(final.rules.every((r) => !r.enabled))
  assert.equal(final.threads.length, 0)
})
