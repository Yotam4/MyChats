import test from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { readFileSync } from 'node:fs'
import { createHmac, randomUUID } from 'node:crypto'

test('Postgres + HTTP pipeline, isolated from live providers', async (t) => {
  const db = new PGlite()
  // The hosted extensions are outside this test. Emulate Vault with a disposable table.
  await db.exec(`
  create role anon; create role authenticated;
  create schema vault;create table vault.secrets(id uuid primary key, decrypted_secret text);
  create view vault.decrypted_secrets as select * from vault.secrets;
  create function vault.create_secret(s text) returns uuid language sql as $$ insert into vault.secrets values(gen_random_uuid(),s) returning id $$;
  create schema auth;create table auth.sessions(id uuid,user_id uuid);
 `)
  const migration = readFileSync('supabase/migrations/20261214083121_mychats.sql', 'utf8')
  await db.exec(
    migration
      .split('create extension')[0]
      .replace("encode(extensions.gen_random_bytes(32),'hex')", "'worker'"),
  )
  await db.exec(readFileSync('supabase/migrations/20261214085206_review_outcomes.sql', 'utf8'))
  const socket = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 3 })
  await socket.start()
  const conn = socket.getServerConn()
  const session = randomUUID(),
    user = randomUUID(),
    email = 'qa@example.test'
  const bearer =
    'Bearer fake.' + Buffer.from(JSON.stringify({ session_id: session })).toString('base64url') + '.fake'
  let handler
  const pending = []
  const env = {
    SUPABASE_DB_URL: 'postgres://postgres@' + conn + '/postgres',
    SUPABASE_URL: 'https://test.invalid',
    SUPABASE_ANON_KEY: 'fixture',
  }
  globalThis.Deno = {
    env: { get: (name) => env[name] },
    serve: (f) => {
      handler = f
    },
  }
  globalThis.EdgeRuntime = { waitUntil: (p) => pending.push(p) }
  const sends = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith('https://test.invalid/auth/v1/signup')) return Response.json({})
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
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
  await import('../supabase/functions/mychats/index.ts')
  const { sql, saveSecret } = await import('../supabase/functions/mychats/store.ts')
  t.after(async () => {
    await sql.end({ timeout: 1 })
    await socket.stop()
    await db.close()
  })
  const request = (action, body = {}, headers = { authorization: bearer }) =>
    handler(
      new Request('https://test.invalid/mychats/' + action, {
        method: 'POST',
        headers: { origin: 'https://mychats-psi.vercel.app', ...headers },
        body: JSON.stringify(body),
      }),
    )
  await sql`insert into auth.sessions values(${session},${user})`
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
  await api('configure', {
    channel: 'instagram',
    config: { appId: '111', secret, verify: 'abcdefghijklmnopqrstuvwx' },
  })
  const connState = await api('connect', { channel: 'instagram' })
  assert.equal(new URL(connState.url).searchParams.get('state'), connState.state)
  const ref = await saveSecret(sql, { access: 'stub' })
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
  await api('disconnect', { channel: 'instagram' })
  const final = await api('workspace')
  assert.equal(final.rules[0].enabled, false)
  assert.equal(final.threads.length, 0)
})
