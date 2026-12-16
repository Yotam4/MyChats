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
  let followReads = 0
  let followResponse = () => Response.json({})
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
    if (url.endsWith('/22?fields=is_user_follow_business')) {
      followReads++
      return followResponse()
    }
    if (url.endsWith('/11/subscribed_apps')) {
      if (rejectSubscription)
        return Response.json({ error: { code: 100, message: 'private' } }, { status: 400 })
      subscriptions++
      return Response.json({ success: true })
    }
    if (url.includes('/25?fields=id%2Ccaption')) return Response.json({ id: '25', owner: { id: '11' } })
    if (revoked && url.includes('/11/media?'))
      return Response.json({ error: { code: 190 } }, { status: 400 })
    if (url.includes('/11/media?')) return Response.json({ data: [{ id: '25', owner: { id: '11' } }] })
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
  const deniedBody = await denied.json()
  assert.match(deniedBody.error, /Instagram assignment lookup failed \(Meta 100\)/)
  assert.equal(deniedBody.loginIssue, 'instagram_access')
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
    const replay = await (await request('callback', callback)).json()
    assert.match(replay.error, /Expired connection/)
    assert.equal(replay.loginIssue, 'instagram_state')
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
  async function event(mid, body, dm = false) {
    const obj = {
      object: 'instagram',
      entry: [
        {
          id: '11',
          time: Date.now() + 1000,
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
                    value: { id: mid, from: { id: '22' }, media: { id: '25' }, text: body },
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
  assert.equal(ws.rules[0].accepted, 1)
  const id = ws.threads[0].id
  const follow = 'instagram-follow'
  const check = async (expected, thread = id) =>
    assert.deepEqual(await api(follow, { id: thread }), { follows: expected })
  await check(null) // A public comment and our outbound private reply are not consent.
  assert.equal(followReads, 0)
  const manual = { id, request: randomUUID(), reply: 'manual' }
  assert.equal((await request('manual', manual)).status, 400)
  await event('m1', 'question', true)
  await t.test('Only the operator can check a current Instagram DM by internal thread ID', async () => {
    assert.equal((await request(follow, { id }, {})).status, 401)
    assert.equal((await request(follow, { id, username: 'not_a_lookup' })).status, 400)
    assert.equal((await request(follow, { id: 'not-a-uuid' })).status, 400)
    await check(null, randomUUID())
    await sql`delete from mychats.operators where email=${email}`
    assert.equal((await request(follow, { id })).status, 403)
    await sql`insert into mychats.operators(email) values(${email})`
    await sql`update mychats.threads set account='other' where id=${id}`
    await check(null)
    await sql`update mychats.threads set account='11',channel='facebook' where id=${id}`
    await check(null)
    await sql`update mychats.threads set channel='instagram',person='invalid/path' where id=${id}`
    await check(null)
    await sql`update mychats.threads set person='22' where id=${id}`
    await sql`update mychats.channels set label='@other' where channel='instagram'`
    await check(null)
    await sql`update mychats.channels set label='@ela.maayan' where channel='instagram'`
    const [saved] = await sql`select token_secret from mychats.channels where channel='instagram'`
    for (const grant of [{ access: 'page' }, { access: 'wrong', unified: { account: 'other' } }]) {
      const [temp] = await sql`select vault.create_secret(${JSON.stringify(grant)}) as ref`
      await sql`update mychats.channels set token_secret=${temp.ref} where channel='instagram'`
      await check(null)
      await sql`update mychats.channels set token_secret=${saved.token_secret} where channel='instagram'`
      await sql`delete from vault.secrets where id=${temp.ref}`
    }
    await sql`update mychats.channels set expires=now() where channel='instagram'`
    await check(null)
    await sql`update mychats.channels set expires=${connected.expires} where channel='instagram'`
    assert.equal(followReads, 0)
  })
  await t.test(
    'Only an explicit profile boolean counts and failures stay private and read-only',
    async () => {
      const snapshot = await api('workspace')
      const logs = ['warn', 'log', 'error'].map((name) => t.mock.method(console, name, () => {}))
      try {
        for (const [body, expected] of [
          [{ is_user_follow_business: true }, true],
          [{ is_user_follow_business: false, is_business_follow_user: true }, false],
          [{ is_user_follow_business: 'false' }, null],
          [{ is_user_follow_business: 0 }, null],
          [{ is_business_follow_user: false }, null],
          [{ id: 'another', is_user_follow_business: false }, null],
          [{ error: { code: 190, message: 'private' }, is_user_follow_business: false }, null],
        ]) {
          followResponse = () => Response.json(body)
          await check(expected)
        }
        followResponse = () => Response.json({ is_user_follow_business: false }, { status: 429 })
        await check(null)
        followResponse = () => new Response('not-json')
        await check(null)
        followResponse = () => {
          throw new Error('private')
        }
        await check(null)
        assert.equal(followReads, 10)
        assert.deepEqual(await api('workspace'), snapshot)
        assert.equal(sends.length, 1)
        for (const log of logs) assert.equal(log.mock.calls.length, 0)
      } finally {
        for (const log of logs) log.mock.restore()
      }
      followResponse = async () => {
        await sql`update mychats.channels set generation=gen_random_uuid() where channel='instagram'`
        return Response.json({ is_user_follow_business: true })
      }
      await check(null)
      assert.equal(followReads, 11)
    },
  )
  await api('manual', manual)
  await Promise.all(pending.splice(0))
  assert.equal(sends[1].recipient.id, '22')
  assert.equal((await api('workspace')).threads[0].paused, true)
  await event('m2', 'STOP', true)
  await check(null)
  assert.equal((await request('manual', { ...manual, request: randomUUID() })).status, 400)
  const scan = await api('discover', { media: '25' })
  assert.equal(scan.added, 1)
  const afterScan = await api('workspace')
  const candidate = afterScan.events.find((e) => e.reason === 'Imported for review')
  assert.equal(candidate.status, 'skipped')
  assert.equal(afterScan.threads.find((x) => x.id === candidate.thread).last_dm, null)
  await check(null, candidate.thread)
  assert.equal(followReads, 11)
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
  revoked = true
  assert.equal((await request('media')).status, 422)
  assert.match(
    (await api('workspace')).connections.find((x) => x.channel === 'instagram').issue,
    /Reconnect/,
  )
  await api('disconnect', { channel: 'instagram' })
  const final = await api('workspace')
  assert.equal(final.rules[0].enabled, false)
  assert.equal(final.threads.length, 0)
})
