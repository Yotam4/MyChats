import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from './fixture.mjs'
import { readFileSync } from 'node:fs'
import { createHmac, randomUUID } from 'node:crypto'

test('Postgres + HTTP pipeline, isolated from live providers', async (t) => {
  const { request, handler, email, user, sql, db, pending, saveSecret } = await start(t)
  let revoked = false
  const sends = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith('https://test.invalid/auth/v1/signup')) return Response.json({})
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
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
  const challenge = await handler(
    new Request(
      'https://test.invalid/mychats/hooks/instagram?hub.mode=subscribe&hub.challenge=hello&hub.verify_token=abcdefghijklmnopqrstuvwx',
    ),
  )
  assert.equal(await challenge.text(), 'hello')
  const connState = await api('connect', { channel: 'instagram' })
  assert.equal(new URL(connState.url).searchParams.get('state'), connState.state)
  const ref = await saveSecret(sql, {
    access: 'stub',
    unified: { configId: '222', businessId: '33', account: '11' },
  })
  await sql`update mychats.channels set token_secret=${ref},account='11' where channel='instagram'`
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
  const manual = { id, request: randomUUID(), reply: 'manual' }
  assert.equal((await request('manual', manual)).status, 400)
  await event('m1', 'question', true)
  await api('manual', manual)
  await Promise.all(pending.splice(0))
  assert.equal(sends[1].recipient.id, '22')
  assert.equal((await api('workspace')).threads[0].paused, true)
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
