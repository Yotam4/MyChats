import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { start } from './fixture.mjs'

test('Only a one-use PKCE recovery for a confirmed operator can change a password', async (t) => {
  const { email, user, sql, request, session } = await start(t)
  await sql`insert into mychats.operators(email) values(${email})`
  const reset = 'https://mychats-psi.vercel.app/reset-password'
  const auth = 'https://test.invalid/auth/v1/'
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const data = { email, challenge, redirect_to: 'https://other.invalid' }
  const ask = (payload = data) => request('password-request', payload, {})
  const password = randomUUID()
  const rotation = (params = {}) =>
    request('password-reset', { code: randomUUID(), verifier, password, ...params }, {})
  const used = new Set()
  let returned = 'http://localhost:3000/'
  let method = 'recovery'
  let sent = 0,
    updates = 0,
    logouts = 0,
    rejectPassword = false
  function access() {
    const claims = { session_id: session, amr: [{ method }] }
    return 'fake.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fake'
  }
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = String(input)
    const route = new URL(url)
    assert.ok(url.startsWith(auth))
    if (route.pathname.endsWith('/verify')) {
      assert.equal(init.redirect, 'manual')
      assert.equal(route.searchParams.get('redirect_to'), reset)
      return Response.redirect(returned, 303)
    }
    if (route.pathname.endsWith('/recover')) {
      assert.equal(route.searchParams.get('redirect_to'), reset)
      assert.deepEqual(JSON.parse(init.body), {
        email,
        code_challenge: challenge,
        code_challenge_method: 's256',
      })
      sent++
      return Response.json({})
    }
    if (url === auth + 'token?grant_type=pkce') {
      const { auth_code, code_verifier } = JSON.parse(init.body)
      if (used.has(auth_code) || code_verifier !== verifier)
        return Response.json({ error: 'expired' }, { status: 400 })
      used.add(auth_code)
      return Response.json({ access_token: access() })
    }
    assert.ok(init.headers.authorization === 'Bearer ' + access())
    if (url === auth + 'logout?scope=local') {
      logouts++
      return new Response(null, { status: 204 })
    }
    assert.equal(url, auth + 'user')
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body)
      assert.deepEqual(Object.keys(body), ['password'])
      assert.ok(body.password === password)
      if (rejectPassword) return Response.json({}, { status: 422 })
      updates++
    }
    return Response.json({ email, id: user, email_confirmed_at: new Date() })
  })

  assert.equal((await ask()).status, 503)
  returned = reset + '/other'
  assert.equal((await ask()).status, 503)
  returned = reset + '?error=access_denied'
  const stranger = await ask({ ...data, email: 'other@example.test' })
  assert.equal(stranger.status, 200)
  assert.equal(sent, 0)
  const accepted = await ask()
  assert.equal(accepted.status, 200)
  assert.deepEqual(await accepted.json(), await stranger.json())
  assert.equal(sent, 1)
  assert.equal((await request('workspace', {}, { authorization: 'Bearer ' + access() })).status, 403)
  assert.equal((await rotation({ password: 'short' })).status, 400)
  assert.equal((await rotation({ verifier: 'a'.repeat(43) })).status, 400)
  method = 'password'
  assert.equal((await rotation()).status, 403)
  method = 'recovery'
  await sql`delete from mychats.operators where email=${email}`
  assert.equal((await rotation()).status, 403)
  await sql`insert into mychats.operators(email) values(${email})`
  rejectPassword = true
  assert.equal((await rotation()).status, 400)
  rejectPassword = false
  assert.equal(updates, 0)
  const code = randomUUID()
  const response = await rotation({ code, email: 'other@example.test' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
  assert.equal((await rotation({ code })).status, 400)
  assert.equal(updates, 1)
  assert.equal(logouts, 4)
})
