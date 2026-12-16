import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin, secret } from './browser.mjs'

test('Instagram follow status through sign-in, Unified Login and Inbox', async (t) => {
  const { page, newPage, email, seen, profile, settle, request, handler, event } = await browserApp(t)
  const channel = 'instagram'
  const verify = 'fixture-webhook-challenge'
  const config = { appId: '111', configId: '123456', secret, verify }
  assert.equal((await request('configure', { channel, config })).status, 200)
  const hook = 'https://test.invalid/mychats/hooks/instagram'
  const verified = await handler(
    new Request(hook + '?hub.mode=subscribe&hub.challenge=ok&hub.verify_token=' + verify),
  )
  assert.equal(await verified.text(), 'ok')

  const button = (tab, name) => tab.getByRole('button', { name, exact: true })
  async function signIn(tab) {
    await tab.goto(origin)
    await tab.locator('[name=email]').fill(email)
    await tab.locator('[name=password]').fill('fixture-password')
    await button(tab, 'Sign in').click()
    await button(tab, 'Inbox').waitFor()
  }
  const status = (tab, text) => tab.locator('.followStatus').getByText(text, { exact: true }).waitFor()
  const inbound = (entry) =>
    event(channel, { object: channel, entry: [{ id: '11', time: Date.now(), ...entry }] })
  const comment = (id, username) =>
    inbound({
      changes: [
        {
          field: 'comments',
          value: { id: 'c' + id, from: { id, username }, media: { id: '25' }, text: 'Map?' },
        },
      ],
    })
  const dm = (mid) =>
    inbound({
      messaging: [
        {
          sender: { id: '22' },
          recipient: { id: '11' },
          timestamp: Date.now(),
          message: { mid, text: 'שלום' },
        },
      ],
    })
  const answer = (value) => {
    profile.reply = () => Response.json({ is_user_follow_business: value })
  }
  await signIn(page)
  await button(page, 'Channels').click()
  await button(page, 'Continue with Meta').click()
  await page.getByRole('link', { name: 'Allow' }).click()
  await page.getByRole('heading', { name: '@ela.maayan' }).waitFor()
  await settle()
  assert.equal(seen.exchanges.length, 1)
  assert.deepEqual(seen.registered, ['messages,comments'])

  await comment('22', 'trail_reader')
  await button(page, 'Inbox').click()
  await status(page, 'Could not verify')
  assert.equal(profile.reads, 0)
  const refresh = button(page, 'Refresh follow status')
  assert.equal(await refresh.count(), 0)

  answer(true)
  await dm('first')
  await button(page, 'Refresh').click()
  await status(page, 'Follows')
  assert.equal(profile.reads, 1)
  await button(page, 'Refresh').click()
  await settle()
  assert.equal(profile.reads, 1, 'unchanged workspace refresh must not poll Meta')

  answer(false)
  await refresh.click()
  await status(page, 'Does not follow')
  profile.reply = () =>
    Response.json({ error: { code: 100, message: 'synthetic-private' } }, { status: 403 })
  await refresh.click()
  await status(page, 'Could not verify')
  assert.doesNotMatch(await page.locator('body').innerText(), /synthetic-private|synthetic-system-user/)
  answer(true)
  await dm('second')
  await button(page, 'Refresh').click()
  await status(page, 'Follows')
  assert.equal(profile.reads, 4)

  const mobile = await newPage('he-IL', 390)
  await signIn(mobile)
  await button(mobile, 'Inbox').click()
  await status(mobile, 'עוקב')
  const retry = button(mobile, 'רענון מצב המעקב')
  answer(false)
  await retry.click()
  await status(mobile, 'לא עוקב')
  profile.reply = () => Response.json({ is_business_follow_user: true })
  await retry.click()
  await status(mobile, 'לא ניתן לאמת')
  assert.equal(await mobile.locator('.followStatus').getAttribute('dir'), 'rtl')
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await mobile.close()

  // A delayed answer must not move from one contact to another.
  await comment('23', 'new_reader')
  await button(page, 'Refresh').click()
  const contact = (name) => page.locator('.contacts button').filter({ hasText: name })
  await contact('new_reader').waitFor()
  await status(page, 'Could not verify')
  const { promise, resolve } = Promise.withResolvers()
  profile.reply = () => promise
  const started = page.waitForRequest((r) => r.url().endsWith('/instagram-follow'))
  const ended = page.waitForResponse((r) => r.url().endsWith('/instagram-follow'))
  await contact('trail_reader').click()
  await started
  await contact('new_reader').click()
  resolve(Response.json({ is_user_follow_business: true }))
  await (await ended).finished()
  await status(page, 'Could not verify')
  assert.equal(await refresh.count(), 0)
  assert.deepEqual(seen.sends, [])
  assert.deepEqual((await (await request('workspace')).json()).rules, [])
})
