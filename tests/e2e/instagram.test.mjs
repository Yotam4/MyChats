import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin, secret } from './browser.mjs'

test('Instagram Unified Login in Android Chrome emulation', async (t) => {
  const { page, newBrowserPage, email, request, handler, seen, settle, sql } = await browserApp(t, {
    android: true,
  })
  const channel = 'instagram'
  const verify = 'fixture-webhook-challenge'
  const config = { appId: '111', configId: '123456', secret, verify }
  assert.equal((await request('configure', { channel, config })).status, 200)
  const hook = 'https://test.invalid/mychats/hooks/instagram'
  const challenge = await handler(
    new Request(hook + '?hub.mode=subscribe&hub.challenge=ok&hub.verify_token=' + verify),
  )
  assert.equal(await challenge.text(), 'ok')
  const button = (tab, name) => tab.getByRole('button', { name, exact: true })
  const signIn = async (tab) => {
    await tab.goto(origin)
    await tab.locator('[name=email]').fill(email)
    await tab.locator('[name=password]').fill('fixture-password')
    await button(tab, 'Sign in').click()
    await button(tab, 'Channels').click()
  }
  const begin = async (label = 'Continue with Meta') => {
    await button(page, label).click()
    const allow = page.getByRole('link', { name: 'Allow' })
    await allow.waitFor()
    assert.equal(new URL(page.url()).pathname, '/dialog/oauth')
    return allow
  }
  const finish = async (allow, status) => {
    const response = page.waitForResponse((r) => r.url().endsWith('/callback'))
    await allow.click()
    assert.equal((await response).status(), status)
    await button(page, 'Channels').waitFor()
    await settle()
    assert.equal(page.url(), origin)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('oauth')), null)
  }
  const stored = async () => {
    const [row] = await sql`select account, token_secret is not null as saved,
      exists(select 1 from vault.secrets where id = token_secret) as in_vault
      from mychats.channels where channel='instagram'`
    return { ...row }
  }
  const empty = { account: null, saved: false, in_vault: false }
  const connected = { account: '11', saved: true, in_vault: true }
  const alert = page.getByRole('alert')
  const capture = async (name) => {
    if (process.env.MYCHATS_MOCK_SCREENS)
      await page.screenshot({ path: process.env.MYCHATS_MOCK_SCREENS + '/' + name + '.png' })
  }
  const profile = (tab) => tab.getByRole('heading', { name: '@ela.maayan', exact: true })
  await signIn(page)
  assert.match(await page.evaluate(() => navigator.userAgent), /Android/)

  await t.test('Reopening developer settings keeps the registration and hides credentials', async () => {
    await button(page, 'Developer settings').waitFor()
    await page.reload()
    await page.getByText(/Developer settings saved/).waitFor()
    await button(page, 'Developer settings').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText(/Developer settings are saved/).waitFor()
    assert.equal(await dialog.locator('[name=secret]').inputValue(), '')
    assert.notEqual(await dialog.getByLabel(/^Verification token/).inputValue(), verify)
    assert.ok(await button(page, 'Replace configuration').isVisible())
    await capture('settings')
    await button(page, 'Close').click()
    await button(page, 'Continue with Meta').waitFor()
    const ws = await (await request('workspace', { view: 'Channels' })).json()
    const ig = ws.connections.find((c) => c.channel === channel)
    assert.ok(ig.configured && ig.verified_at && !ig.connected)
    assert.ok(!JSON.stringify(ws).includes(secret))
    assert.ok(!JSON.stringify(ws).includes(verify))
  })

  await t.test('Expired return stops before token exchange and offers a fresh login', async () => {
    const allow = await begin()
    await sql`update mychats.states set expires=now()-interval '1 second' where channel='instagram'`
    await finish(allow, 400)
    assert.match(await alert.innerText(), /expired or was already used/)
    assert.equal(seen.exchanges.length, 0)
    assert.deepEqual(await stored(), empty)
  })

  await t.test(
    'Meta 100 on assignment persists as an actionable notice without saving a grant',
    async () => {
      seen.denyAssignment = true
      await finish(await begin(), 422)
      assert.match(await alert.innerText(), /instagram_basic/)
      assert.doesNotMatch(await page.locator('body').innerText(), /provider detail/)
      await button(page, 'Refresh').click()
      await settle()
      await page.reload()
      assert.match(await alert.innerText(), /Meta 100/)
      await capture('meta-100')
      assert.equal(
        await page.evaluate(() => sessionStorage.getItem('instagramIssue')),
        'instagram_access',
      )
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      const retry = await button(page, 'Continue with Meta').boundingBox()
      assert.ok(retry && retry.y + retry.height <= page.viewportSize().height)
      assert.equal(seen.exchanges.length, 1)
      assert.deepEqual(seen.registered, [])
      assert.deepEqual(await stored(), empty)
      seen.denyAssignment = false
    },
  )

  await t.test('A separate browser cannot redeem the return or inherit a session', async () => {
    const allow = await begin()
    const valid = await allow.getAttribute('href')
    const other = await newBrowserPage()
    await other.goto(valid)
    assert.match(await other.getByRole('alert').innerText(), /same tab/)
    assert.equal(other.url(), origin)
    assert.equal(await other.evaluate(() => sessionStorage.length), 0)
    await other.close()
    assert.equal(seen.exchanges.length, 1)
    assert.deepEqual(await stored(), empty)
    await finish(allow, 200)
    await profile(page).waitFor()
    assert.equal(await alert.count(), 0)
    assert.deepEqual(await stored(), connected)
    assert.deepEqual(seen.registered, ['messages,comments'])
  })

  await t.test('A mismatched return does not consume the valid login pending in this tab', async () => {
    const allow = await begin('Reconnect Instagram')
    const valid = await allow.getAttribute('href')
    await page.getByRole('link', { name: 'Mismatch' }).click()
    await page.getByText(/cancelled or expired/).waitFor()
    assert.equal(seen.exchanges.length, 2)
    assert.deepEqual(await stored(), connected)
    await page.goto(valid)
    await page.getByText(/Account authorized/).waitFor()
    await settle()
    assert.equal(page.url(), origin)
    assert.equal(await alert.count(), 0)
    assert.deepEqual(await stored(), connected)
    assert.deepEqual(seen.registered, ['messages,comments', 'messages,comments'])
  })

  await t.test(
    'Reload and a fresh operator login read the saved account from the workspace',
    async () => {
      await page.reload()
      await button(page, 'Channels').click()
      await profile(page).waitFor()
      await capture('connected')
      const fresh = await newBrowserPage()
      await signIn(fresh)
      await profile(fresh).waitFor()
      await fresh.close()
      const ws = await (await request('workspace')).json()
      assert.deepEqual(
        ws.connections.filter((c) => c.connected).map((c) => c.channel),
        ['instagram'],
      )
      assert.equal(JSON.stringify(ws).includes('synthetic-system-user'), false)
      assert.equal(seen.exchanges.length, 3)
      assert.equal(seen.sends.length, 0)
    },
  )

  await t.test('A denied reconnect preserves the working grant', async () => {
    seen.denyAssignment = true
    await finish(await begin('Reconnect Instagram'), 422)
    assert.match(await alert.innerText(), /reconnect failed/)
    await profile(page).waitFor()
    assert.deepEqual(await stored(), connected)
    assert.equal(seen.registered.length, 2)
    assert.deepEqual(seen.sends, [])
    await button(page, 'Dismiss').click()
    assert.equal(await alert.count(), 0)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('instagramIssue')), null)
  })
  await t.test('Missing assignment keeps the verified profile after reload', async () => {
    seen.denyAssignment = false
    seen.noAssignment = true
    await finish(await begin('Reconnect Instagram'), 400)
    await page.reload()
    await profile(page).waitFor()
    assert.match(await alert.innerText(), /share only @ela\.maayan/)
    assert.deepEqual(await stored(), connected)
    assert.equal(seen.registered.length, 2)
    assert.equal(seen.sends.length, 0)
  })

  await t.test(
    'A late webhook denial keeps the last grant and actionable guidance on reload',
    async () => {
      seen.noAssignment = false
      seen.denySubscription = true
      const grant = () =>
        sql`select md5(token_secret::text) as ref from mychats.channels where channel='instagram'`
      const before = (await grant())[0].ref
      await finish(await begin('Reconnect Instagram'), 422)
      await page.reload()
      await profile(page).waitFor()
      assert.match(await alert.innerText(), /messages and comments/)
      await capture('subscription')
      assert.doesNotMatch(await alert.innerText(), /provider detail/)
      assert.equal((await grant())[0].ref, before)
      seen.denySubscription = false
    },
  )
  await t.test('Network loss after a successful callback retries only the workspace read', async () => {
    const allow = await begin('Reconnect Instagram')
    const attempts = seen.exchanges.length
    await page.route('**/mychats/workspace', (route) => route.abort(), { times: 1 })
    await allow.click()
    const retry = button(page, 'Reload workspace')
    await retry.waitFor()
    assert.equal(await button(page, 'Sign in').count(), 0)
    assert.deepEqual(await stored(), connected)
    await capture('saved-retry')
    await retry.click()
    await profile(page).waitFor()
    assert.equal(seen.exchanges.length, attempts + 1)
    assert.equal(await alert.count(), 0)
    assert.equal(await page.evaluate(() => sessionStorage.getItem('oauth')), null)
    assert.equal(seen.sends.length, 0)
  })
})
