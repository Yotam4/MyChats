import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin } from './browser.mjs'
import { connect, catalogueFixture } from '../post-fixture.mjs'
test('Post workspace, saved gate, duplicate, sign-in and browser history', async (t) => {
  const app = await browserApp(t)
  const { page, seen, newPage, email, settle, sql } = app
  await connect(app)
  const provider = catalogueFixture()
  seen.catalogue = provider.read
  const button = (p, name) => p.getByRole('button', { name, exact: true })
  const click = (name) => button(page, name).click()
  const login = async (p, url) => {
    await p.goto(url)
    await p.locator('[name=email]').fill(email)
    await p.locator('[name=password]').fill('fixture-password')
    await button(p, 'Sign in').click()
    await button(p, 'Automations').waitFor()
  }
  const capture = async (p, file) => {
    if (process.env.MYCHATS_MOCK_SCREENS)
      await p.screenshot({
        path: process.env.MYCHATS_MOCK_SCREENS + '/' + file + '.png',
        fullPage: true,
      })
  }
  await login(page, origin)
  await click('Browse posts')
  await page.locator('.postCard').first().waitFor()
  assert.equal(await page.locator('.postCard').count(), 20)
  await capture(page, 'posts')
  await page.getByRole('searchbox', { name: 'Search loaded posts' }).fill('Older spring')
  assert.equal(await page.locator('.postCard').count(), 0)
  await click('Load older posts')
  await page.locator('.postCard').filter({ hasText: 'Older spring' }).click()
  await page
    .getByText(/Full caption 51/)
    .first()
    .waitFor()
  const postUrl = page.url()
  assert.match(postUrl, /\?post=[a-f0-9-]{36}$/)
  assert.equal(
    await page.getByRole('link', { name: 'View on Instagram' }).getAttribute('href'),
    'https://www.instagram.com/p/test51/',
  )
  await page.reload()
  await page
    .getByText(/Full caption 51/)
    .first()
    .waitFor()
  await click('Review comment history')
  await click('Scan comments')
  await button(page, 'Start over').waitFor()
  assert.match(page.url(), /\?history=/)
  assert.match(await page.locator('.preview').innerText(), /Not evidenced/)
  assert.equal(await page.getByText('Import first page').count(), 0)
  assert.equal((await sql`select 1 from mychats.events`).length, 0)
  assert.equal(app.pending.length, 0)
  await page.goBack()
  await page
    .getByText(/Full caption 51/)
    .first()
    .waitFor()
  await click('New automation')
  const picker = page.getByLabel('Post or Reel', { exact: true })
  assert.equal(await picker.inputValue(), '10051')
  await page.getByLabel('Automation name').fill('Campaign A')
  await page.getByLabel('Keywords', { exact: true }).fill('spring')
  await page.getByRole('switch', { name: 'Require a follow' }).click()
  await page.getByLabel('Non-follower prompt').fill('One last step!')
  await click('Use map example')
  await page.getByLabel('Website URL').fill('https://example.test/map')
  await page.getByRole('checkbox', { name: 'Reuse message A' }).uncheck()
  await page.getByRole('checkbox', { name: 'Reuse request B' }).uncheck()
  const after = 'Thanks for following the trail!'
  const again = 'Give it a moment and check again.'
  await page.getByLabel('Message after following').fill(after)
  await page.getByLabel('Repeat follow request').fill(again)
  await click('Save rule')
  await settle()
  await click('Edit')
  await page.getByRole('dialog').waitFor()
  const ruleUrl = page.url()
  assert.match(ruleUrl, /\?automation=[a-f0-9-]{36}$/)
  await page.reload()
  assert.equal(await page.getByLabel('Non-follower prompt').inputValue(), 'One last step!')
  assert.equal(await page.getByLabel('Message after following').inputValue(), after)
  assert.equal(await page.getByLabel('Repeat follow request').inputValue(), again)
  assert.equal(await picker.inputValue(), '10051')
  await page.goBack()
  await page
    .getByText(/Full caption 51/)
    .first()
    .waitFor()
  assert.equal(page.url(), postUrl)
  await click('Duplicate to another post')
  await page.getByRole('dialog').waitFor()
  assert.ok(await button(page, 'Save rule').isDisabled())
  await picker.selectOption('10000')
  await page.getByLabel('Automation name').fill('Campaign B')
  await click('Save rule')
  await settle()
  const saved =
    await sql`select name,enabled,media,follow_gate,follow_prompt,after_follow_reply,still_not_following_prompt,unlock_title,unlock_url from mychats.rules order by name`
  assert.equal(saved.length, 2)
  assert.deepEqual(
    saved.map((row) => row.media),
    ['10051', '10000'],
  )
  for (const row of saved) {
    assert.equal(row.enabled, false)
    assert.equal(row.follow_prompt, 'One last step!')
    assert.equal(row.after_follow_reply, after)
    assert.equal(row.still_not_following_prompt, again)
    assert.equal(row.unlock_title, 'Open the map')
    assert.equal(row.unlock_url, 'https://example.test/map')
  }
  await click('All automations')
  await t.test('Pause A without changing B and block both if verification disappears', async () => {
    const toggle = (suffix) => page.getByRole('switch', { name: 'Enable Campaign ' + suffix })
    assert.ok(await toggle('A').isDisabled())
    app.env.MYCHATS_FOLLOW_UNLOCK_ACCOUNT = '11'
    app.env.MYCHATS_FOLLOW_WEBSITE_BUTTON = 'true'
    await click('Refresh')
    await settle()
    for (const suffix of ['A', 'B', 'A']) {
      await toggle(suffix).click()
      await settle()
    }
    await page.reload()
    assert.equal(await toggle('A').getAttribute('aria-checked'), 'false')
    assert.equal(await toggle('B').getAttribute('aria-checked'), 'true')
    delete app.env.MYCHATS_FOLLOW_UNLOCK_ACCOUNT
    delete app.env.MYCHATS_FOLLOW_WEBSITE_BUTTON
    await click('Refresh')
    await page.getByText('Blocked', { exact: true }).waitFor()
    await toggle('B').click()
    await settle()
    assert.equal((await sql`select 1 from mychats.rules where enabled`).length, 0)
    assert.equal(seen.sends.length, 0)
  })
  await click('New automation')
  await page.getByLabel('Keywords', { exact: true }).fill('spring')
  await page.getByText(/Possible overlap/).waitFor()
  await click('Close')
  for (const [lang, width] of [
    ['he-IL', 320],
    ['en-US', 390],
  ]) {
    const tab = await newPage(lang, width)
    await login(tab, postUrl)
    await tab
      .getByText(/Full caption 51/)
      .first()
      .waitFor()
    assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await capture(tab, 'detail-' + width)
    await button(tab, 'Edit').click()
    await tab.getByRole('dialog').waitFor()
    await tab.reload()
    await tab.getByRole('dialog').waitFor()
    assert.ok(await tab.locator('.builder').evaluate((el) => el.scrollWidth <= el.clientWidth))
    await tab.goBack()
    await tab
      .getByText(/Full caption 51/)
      .first()
      .waitFor()
    await tab.close()
  }
  await page.goto(origin + '?post=00000000-0000-4000-8000-000000000000')
  await page.getByText(/deleted or isn’t available/).waitFor()
  assert.equal(seen.sends.length, 0)
})
