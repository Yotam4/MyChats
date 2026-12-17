import { chromium, devices } from 'playwright'
import { existsSync, readFileSync } from 'node:fs'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { start } from '../fixture.mjs'

export const origin = 'https://mychats-psi.vercel.app/'
const api = 'https://dvjqnqmxkwhqnqtoihkd.supabase.co/functions/v1/mychats/'
const auth = 'https://test.invalid/auth/v1/'
const headers = Object.fromEntries(
  JSON.parse(readFileSync('vercel.json'))
    .headers.find((h) => h.source === '/(.*)')
    .headers.map((h) => [h.key, h.value]),
)
export const secret = 'fixture-signature-secret'
export async function browserApp(t, { android = false } = {}) {
  const fixture = await start(t)
  const { email, sql, user, bearer, db, handler, pending, request } = fixture
  await db.exec(readFileSync('supabase/migrations/20261214084503_first_operator.sql', 'utf8'))
  await sql`insert into mychats.operators(email) values(${email})`
  const browser = await chromium.launch({
    chromiumSandbox: process.env.CHROMIUM_SANDBOX === '1',
    executablePath:
      process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
  })
  const seen = { sends: [], registered: [], errors: [], emails: [], exchanges: [], consents: [] }
  const profile = { reads: 0, reply: () => Response.json({}) }
  const recovery = { code: randomUUID(), saves: 0, logouts: 0 }
  const recoveryBearer =
    'Bearer fake.' +
    Buffer.from(
      JSON.stringify({
        session_id: fixture.session,
        amr: [{ method: 'recovery' }],
      }),
    ).toString('base64url') +
    '.fake'
  const json = (data) => Response.json(data)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    url = String(url)
    const { origin: host, pathname, searchParams } = new URL(url)
    if (url.startsWith(auth)) {
      if (pathname.endsWith('/verify')) {
        assert.equal(searchParams.get('redirect_to'), origin + 'reset-password')
        return Response.redirect(origin + 'reset-password?error=expired', 303)
      }
      if (pathname.endsWith('/recover')) {
        assert.equal(searchParams.get('redirect_to'), origin + 'reset-password')
        const body = JSON.parse(init.body)
        assert.equal(body.email, email)
        recovery.challenge = body.code_challenge
        return json({})
      }
      if (url === auth + 'token?grant_type=pkce') {
        const body = JSON.parse(init.body)
        assert.ok(body.auth_code === recovery.code)
        assert.ok(
          createHash('sha256').update(body.code_verifier).digest('base64url') === recovery.challenge,
        )
        return json({ access_token: recoveryBearer.slice(7) })
      }
      if (init.headers.authorization === recoveryBearer) {
        if (url === auth + 'logout?scope=local') {
          recovery.logouts++
          return json({})
        }
        if (url === auth + 'user') {
          if (init.method === 'PUT') recovery.saves++
          return json({ email, email_confirmed_at: new Date(), id: user })
        }
      }
      if (url.startsWith(auth + 'signup?') || url.startsWith(auth + 'resend?')) {
        seen.emails.push({
          path: pathname,
          redirect: searchParams.get('redirect_to'),
          ...JSON.parse(init.body),
        })
        return json({})
      }
      if (url === auth + 'token?grant_type=password')
        return json({ access_token: bearer.slice(7), user: { email_confirmed_at: new Date() } })
      if (url === auth + 'user' && init.headers.authorization === bearer)
        return json({ email, email_confirmed_at: new Date(), id: user })
      if (url === auth + 'logout?scope=local') return json({})
    }
    if (host === 'https://graph.facebook.com' && pathname.startsWith('/v27.0/')) {
      if (searchParams.get('fields') === 'is_user_follow_business') {
        profile.reads++
        if (
          pathname !== '/v27.0/22' ||
          searchParams.size !== 1 ||
          init.method !== 'GET' ||
          init.redirect !== 'error' ||
          new Headers(init.headers).get('authorization') !== 'Bearer synthetic-system-user'
        )
          seen.errors.push('Unexpected profile request or grant')
        return profile.reply()
      }
      if (pathname.endsWith('/oauth/access_token') && searchParams.get('client_id') === '111') {
        seen.exchanges.push([searchParams.get('code'), searchParams.get('redirect_uri')])
        return json({ access_token: 'synthetic-system-user', expires_in: 5184000 })
      }
      if (pathname.endsWith('/me') && searchParams.get('fields') === 'client_business_id')
        return json({ id: '999', client_business_id: '99999' })
      if (pathname.endsWith('/me/assigned_instagram_accounts') && !searchParams.size) {
        if (seen.noAssignment) return json({ data: [] })
        if (seen.denyAssignment)
          return Response.json(
            { error: { code: 100, message: 'Permission denied for instagram_basic (provider detail)' } },
            { status: 400 },
          )
        return json({ data: [{ id: '11' }] })
      }
      if (pathname.endsWith('/11') && searchParams.get('fields') === 'id,username')
        return json({ id: '11', username: 'ela.maayan' })
      if (pathname.endsWith('/11/subscribed_apps')) {
        if (seen.denySubscription)
          return Response.json({ error: { code: 100, message: 'provider detail' } }, { status: 400 })
        seen.registered.push(init.body.get('subscribed_fields'))
        return json({ success: true })
      }
      if (seen.catalogue && init.method === 'GET' && searchParams.get('fields')?.includes('media_type'))
        return seen.catalogue(new URL(url))
      if (pathname.endsWith('/25') && searchParams.get('fields')?.includes('media_type'))
        return json({
          id: '25',
          owner: { id: '11' },
          caption: 'Hidden spring',
          media_product_type: 'REELS',
        })
      if (pathname.endsWith('/11/media'))
        return json({
          data: [
            {
              id: '25',
              caption: 'Hidden spring',
              owner: { id: '11' },
              comments_count: 4,
              media_type: 'VIDEO',
              thumbnail_url: 'https://mock.cdninstagram.com/thumb',
              timestamp: '2026-07-01T12:00:00Z',
            },
          ],
        })
      if (pathname.endsWith('/10051/comments'))
        return json({
          data: [
            {
              id: '551',
              from: { id: '994' },
              text: 'Past request',
              timestamp: new Date(Date.now() - 2 * 86400000).toISOString(),
              replies: { data: [] },
            },
          ],
        })
      if (pathname.endsWith('/25/comments'))
        return json({
          data: [
            {
              id: '123',
              from: { id: '303', username: 'past_reader' },
              text: 'Old question',
              timestamp: new Date(Date.now() - 86400000),
            },
          ],
        })
      if (pathname.endsWith('/11/messages')) {
        seen.sends.push(JSON.parse(init.body))
        return json({ message_id: 'receipt' })
      }
    }
    if (host === 'https://graph.facebook.com') {
      if (pathname.endsWith('/oauth/access_token')) return json({ access_token: 'fb-fixture' })
      if (pathname.endsWith('/33'))
        return json({ id: '33', name: 'Trail Test Page', access_token: 'fb-page' })
      if (pathname.endsWith('/33/subscribed_apps')) {
        seen.registered.push(init.body.get('subscribed_fields'))
        return json({ success: true })
      }
      if (pathname.endsWith('/33/messages')) {
        seen.sends.push(JSON.parse(init.body))
        return json({ message_id: 'fb-receipt' })
      }
    }
    if (host === 'https://business-api.tiktok.com') {
      const body = JSON.parse(init.body)
      if (pathname.endsWith('/tt_user/oauth2/token/')) {
        seen.exchanges.push([body.auth_code, body.redirect_uri])
        return json({
          code: 0,
          data: {
            access_token: 'tt-short',
            refresh_token: 'tt-renew',
            open_id: 'open-tt-123',
            scope: 'message.list.send,message.list.read',
            expires_in: 86400,
          },
        })
      }
      if (pathname.endsWith('/business/webhook/update/')) {
        seen.registered.push([body.event_type, body.callback_url])
        return json({ code: 0 })
      }
      if (pathname.endsWith('/business/message/send/')) {
        seen.sends.push(body)
        return json({ code: 0, data: { message: { message_id: 'receipt' } } })
      }
    }
    seen.errors.push('Unexpected backend request ' + host)
    throw Error('No external network in tests')
  })
  const intercept = async (route) => {
    const req = route.request(),
      url = new URL(req.url())
    try {
      if (req.url() === 'https://mock.cdninstagram.com/thumb')
        return route.fulfill({ path: 'public/mark.svg' })
      if (req.url().startsWith(origin)) {
        const file = ['/', '/reset-password'].includes(url.pathname)
          ? 'index.html'
          : url.pathname.slice(1)
        if (!/^(assets\/[a-zA-Z0-9_.-]+|index\.html|mark\.svg)$/.test(file))
          throw Error('Unexpected asset')
        return await route.fulfill({ path: 'dist/' + file, headers })
      }
      if (req.url().startsWith(api)) {
        const r = await handler(
          new Request(req.url(), {
            method: req.method(),
            body: req.postData() ?? undefined,
            headers: await req.allHeaders(),
          }),
        )
        // PGlite runs all sockets in one PostgreSQL session. Finish the worker before another request.
        await Promise.all(pending.splice(0))
        if (r.status >= 500)
          seen.errors.push('Unexpected backend failure ' + url.pathname.split('/').at(-1))
        return await route.fulfill({
          status: r.status,
          headers: Object.fromEntries(r.headers),
          body: await r.text(),
        })
      }
      if (['https://www.tiktok.com', 'https://www.facebook.com'].includes(url.origin)) {
        seen.consents.push(url)
        const state = url.searchParams.get('state')
        assert.match(state, /^[a-f0-9-]{36}$/)
        assert.equal(url.searchParams.get('redirect_uri'), origin)
        return await route.fulfill({
          contentType: 'text/html',
          body:
            '<a href="' +
            origin +
            '?state=' +
            state +
            '&code=approved">Allow</a> <a href="' +
            origin +
            '?state=' +
            state +
            '&error=access_denied">Deny</a> <a href="' +
            origin +
            '?state=wrong&code=bad">Mismatch</a>',
        })
      }
      throw Error('Unexpected browser request ' + url.origin)
    } catch (e) {
      seen.errors.push(e.message)
      await route.abort().catch(() => {})
    }
  }
  const newPage = async (locale = 'en-US', width = 1440) => {
    const page = await browser.newPage({
      locale,
      ...(android ? devices['Pixel 7'] : { viewport: { width, height: 960 } }),
      serviceWorkers: 'block',
    })
    page.setDefaultTimeout(5500)
    page.on('pageerror', (e) => seen.errors.push(e.message))
    page.on('dialog', (d) => d.accept())
    await page.context().route('**/*', intercept)
    return page
  }
  const page = await newPage()
  const idle = () => page.getByRole('progressbar').waitFor({ state: 'hidden' })
  const settle = async () => {
    await idle()
    await Promise.all(pending.splice(0))
  }
  const event = async (channel, data) => {
    const time = Math.floor(Date.now() / 1000)
    const tt = channel === 'tiktok'
    const signature = createHmac('sha256', secret)
      .update((tt ? time + '.' : '') + JSON.stringify(data))
      .digest('hex')
    const response = await request(
      'hooks/' + channel,
      data,
      tt
        ? { 'tiktok-signature': 't=' + time + ',s=' + signature }
        : { 'x-hub-signature-256': 'sha256=' + signature },
    )
    assert.equal(response.status, 200, await response.text())
    await settle()
  }
  t.after(async () => {
    await browser.close()
    assert.deepEqual(seen.errors, [])
  })
  return { ...fixture, page, newPage, newBrowserPage: newPage, profile, seen, settle, event, recovery }
}
