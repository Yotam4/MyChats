import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin } from './browser.mjs'
import { connect, catalogueFixture } from '../post-fixture.mjs'
test('A rate limit preserves loaded posts and the final page stays bounded', async (t) => {
  const app = await browserApp(t)
  const { page, email, seen } = app
  await connect(app)
  const provider = catalogueFixture()
  let limited = true
  seen.catalogue = (url) => {
    if (limited && url.searchParams.get('after') === '50') {
      limited = false
      return Response.json({}, { status: 429, headers: { 'retry-after': '1' } })
    }
    return provider.read(url)
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(origin)
  await page.locator('[name=email]').fill(email)
  await page.locator('[name=password]').fill('fixture-password')
  await button('Sign in').click()
  await button('Browse posts').click()
  const more = button('Load older posts')
  const cards = page.locator('.postCard')
  await more.click()
  const retry = button('Retry posts')
  await retry.waitFor()
  assert.ok(await retry.isDisabled())
  assert.equal(await cards.count(), 20)
  assert.equal(provider.requests.length, 1)
  await retry.click()
  await cards.filter({ hasText: 'Older spring' }).waitFor()
  for (let i = 3; i <= 44; i++) {
    await more.click()
    await page.getByText(new RegExp('Loaded ' + (i * 50 - 2) + ' ·')).waitFor()
    assert.ok((await cards.count()) <= 20)
  }
  assert.equal(await more.count(), 0)
  assert.equal(provider.requests.length, 44)
  await page.getByRole('searchbox', { name: 'Search loaded posts' }).fill('Trail 2199')
  assert.equal(await cards.count(), 1)
  await cards.first().focus()
  await page.keyboard.press('Enter')
  await page
    .getByText(/Full caption 2199/)
    .first()
    .waitFor()
  // The post header arrives before the scoped rules read. Verify both
  // before the shared fixture closes its database.
  await page.getByRole('heading', { name: 'No saved automations' }).waitFor()
  assert.equal(provider.requests.length, 45)
  assert.equal(seen.sends.length, 0)
})
