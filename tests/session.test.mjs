import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { start } from './fixture.mjs'

test('sign-in lasts until sign-out and never reveals who is an operator', async (t) => {
  const { request, sql, email, user, session, bearer } = await start(t)
  await sql`insert into mychats.operators(email) values(${email})`
  const fake = (claims) => 'fake.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fake'
  let rotations = 0
  let refreshFails = false
  let authDown = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://test.invalid/auth/v1/user')
      return Response.json({ email, email_confirmed_at: new Date(), id: user })
    if (url.endsWith('/token?grant_type=password')) {
      const { password } = JSON.parse(init.body)
      if (password !== 'correct-horse-battery')
        return Response.json({ error_code: 'invalid_credentials' }, { status: 400 })
      return Response.json({
        access_token: bearer.slice(7),
        refresh_token: 'refresh-0',
        user: { email_confirmed_at: new Date() },
      })
    }
    if (url.endsWith('/token?grant_type=refresh_token')) {
      if (authDown === 502) return new Response('<html>Bad gateway</html>', { status: 502 })
      if (authDown) return Response.json({ msg: 'rate limited' }, { status: authDown })
      const { refresh_token } = JSON.parse(init.body)
      if (refreshFails || refresh_token !== 'refresh-' + rotations)
        return Response.json({ error_code: 'refresh_token_not_found' }, { status: 400 })
      rotations++
      return Response.json({
        access_token: fake({ session_id: session }),
        refresh_token: 'refresh-' + rotations,
      })
    }
    throw Error('Network access blocked for fixture')
  })
  const json = async (r) => ({ status: r.status, body: await r.json() })
  const results = []
  const note = (step, r) => results.push({ step, status: r.status, answer: r.body.error ?? 'ok' })

  // Login returns a refresh token alongside the access token.
  const login = await json(await request('login', { email, password: 'correct-horse-battery' }))
  note('login', login)
  assert.equal(login.status, 200)
  assert.equal(login.body.refresh, 'refresh-0')

  // A wrong password and an unknown email get the same answer.
  const wrong = await json(await request('login', { email, password: 'wrong-password-1' }))
  const stranger = await json(
    await request('login', { email: 'stranger@example.test', password: 'correct-horse-battery' }),
  )
  note('wrong password', wrong)
  note('unknown email', stranger)
  assert.deepEqual(stranger, wrong)
  assert.equal(wrong.status, 401)

  // New passwords need 12 characters.
  const short = await request('signup', { email, password: 'eleven-char' })
  note('signup, 11 characters', await json(short))
  assert.equal(short.status, 400)

  // Refresh rotates the pair, as many times as needed (no 7-day limit).
  let refresh = login.body.refresh
  for (let i = 0; i < 3; i++) {
    const r = await json(await request('refresh', { refresh }, {}))
    assert.equal(r.status, 200)
    assert.notEqual(r.body.refresh, refresh)
    refresh = r.body.refresh
    if (i === 2) note('refresh ×3', r)
  }
  // A used (rotated-away) token is refused.
  const reused = await json(await request('refresh', { refresh: 'refresh-0' }, {}))
  note('reuse old refresh token', reused)
  assert.equal(reused.status, 401)

  // Removing someone from the operators table ends their sign-in at the next refresh.
  await sql`delete from mychats.operators where email=${email}`
  const removed = await json(await request('refresh', { refresh }, {}))
  note('refresh after removal', removed)
  assert.equal(removed.status, 403)
  await sql`insert into mychats.operators(email) values(${email})`
  // An Auth rate limit or outage is not a sign-out: the browser keeps the session.
  authDown = 429
  assert.equal((await request('refresh', { refresh }, {})).status, 429)
  authDown = 502
  const outage = await json(await request('refresh', { refresh }, {}))
  note('refresh during Auth outage', outage)
  assert.equal(outage.status, 503)
  authDown = 0
  refreshFails = true
  assert.equal((await request('refresh', { refresh }, {})).status, 401)

  // Stale delete / pause / erase say nothing changed instead of pretending to succeed.
  for (const [action, body] of [
    ['delete', { id: randomUUID(), revision: randomUUID() }],
    ['pause', { id: randomUUID(), paused: true }],
    ['erase', { id: randomUUID() }],
  ]) {
    const r = await json(await request(action, body))
    note(action + ', already gone', r)
    assert.equal(r.status, 400)
    assert.match(r.body.error, /Nothing changed/)
  }
  if (process.env.SESSION_TABLE) console.table(results)
})
