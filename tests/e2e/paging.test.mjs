import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin } from './browser.mjs'
import { connect } from '../post-fixture.mjs'

test('Recovery and Inbox open off-page records with an operator session', async (t) => {
  const fixture = await browserApp(t)
  const { page, sql, db, email, newPage, seen, settle } = fixture
  await connect(fixture)
  await db.exec(`
 insert into mychats.threads(channel,account,person,label,destination,updated)
 select 'instagram','11',i,'Traveler '||i,i,now()-i*interval '1 minute' from generate_series(1,101) i;
 insert into mychats.events(thread,external,kind,body,occurred,status)
 select id,person,'comment','Request '||person||' · '||repeat('x',260)||'long detail',updated,'skipped' from mychats.threads;
 insert into mychats.rules(name,channel,trigger,account,media,keywords,exclusions,reply,priority,mode,updated)
 select 'Automation '||i,'instagram','comment','11',i,array['Hey'],'{}','Test',9,'exact',now()-i*interval '1 minute' from generate_series(1,101) i;`)
  const btn = (p, name) => p.getByRole('button', { name, exact: true })
  const signIn = async (tab, url) => {
    await tab.goto(url)
    await tab.locator('[name=email]').fill(email)
    await tab.locator('[name=password]').fill('fixture-password')
    await btn(tab, 'Sign in').click()
  }
  await signIn(page, origin)
  await btn(page, 'Next page').click()
  await page.getByText('Automation 25', { exact: true }).waitFor()
  const filter = page.getByPlaceholder('Search automations')
  await filter.fill('Automation 9')
  await filter.fill('Automation 101')
  await page.getByText('Automation 101', { exact: true }).waitFor()
  assert.equal(await page.locator('.ruleRow').count(), 1)
  await btn(page, 'Activity').click()
  await btn(page, 'Next page').click()
  await page.getByText('Page 2', { exact: true }).waitFor()
  await btn(page, 'Previous page').click()
  await page.getByText('Page 1', { exact: true }).waitFor()
  await btn(page, 'Recovery').click()
  await page.getByPlaceholder('Search request, contact, post ID or reason').fill('Request 101')
  const row = page.locator('.ruleRow').filter({ hasText: 'Traveler 101' })
  await btn(row, 'Review').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText(/long detail/).waitFor()
  const url = page.url()
  assert.match(url, /\?case=[\da-f-]{36}$/)
  assert.ok(!url.includes('Traveler'))
  await page.reload()
  await dialog.getByText(/Request 101/).waitFor()
  await btn(page, 'View Instagram thread in Inbox').click()
  await page
    .locator('.history')
    .getByText(/Request 101/)
    .waitFor()
  await page.goBack()
  await dialog.getByText(/Request 101/).waitFor()
  for (const [lang, width] of [
    ['he-IL', 320],
    ['en-US', 390],
  ]) {
    const tab = await newPage(lang, width)
    await signIn(tab, url)
    const detail = tab.getByRole('dialog')
    await detail.getByText(/Request 101/).waitFor()
    assert.ok(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await tab.reload()
    await detail.getByText(/Request 101/).waitFor()
    await btn(tab, 'View Instagram thread in Inbox').click()
    await tab
      .locator('.history')
      .getByText(/Request 101/)
      .waitFor()
    assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await tab.goBack()
    await detail.waitFor()
    await tab.close()
  }
  await sql`delete from mychats.events where external='101'`
  await page.reload()
  await page.getByRole('alert').filter({ hasText: 'unavailable' }).waitFor()
  await settle()
  assert.equal(seen.sends.length, 0)
})
