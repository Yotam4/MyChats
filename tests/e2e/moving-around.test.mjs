import test from 'node:test'
import assert from 'node:assert/strict'
import { browserApp, origin } from './browser.mjs'

test('Moving around: Back, reload, unsent replies and clashing automations', async (t) => {
  const { email, page, settle, sql } = await browserApp(t)
  // The helper says yes to every question: here some get a no, and what they asked is read.
  let answer = true
  let asked = []
  page.removeAllListeners('dialog')
  page.on('dialog', (d) => {
    asked.push([d.type(), d.message()])
    return answer ? d.accept() : d.dismiss()
  })
  // The Inbox button carries how many wait.
  const btn = (name) =>
    page.getByRole('button', name === 'Inbox' ? { name: /^Inbox/ } : { name, exact: true })
  const click = async (name) => {
    await btn(name).click()
    await settle()
  }
  const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor()
  const field = (name) => page.getByLabel(name, { exact: true })
  const back = async () => {
    await page.goBack()
    await settle()
  }
  const { saveSecret } = await import('../../supabase/functions/mychats/store.ts')
  const ref = await saveSecret(sql, { access: 'token', unified: { account: '11' } })
  await sql`update mychats.channels set token_secret=${ref},account='11',label='@ela.maayan',
    fields='messages,comments,messaging_postbacks',verified_at=now(),received_at=now(),
    expires=now()+interval '50 days' where channel='instagram'`
  const person = async (label, ago) => {
    const [row] =
      await sql`insert into mychats.threads(channel,account,person,destination,label,last_dm,updated)
      values('instagram','11',${label},${label},${label},now(),now()-make_interval(mins => ${ago})) returning id`
    await sql`insert into mychats.events(thread,kind,external,body,occurred,created,status)
      values(${row.id},'dm',${'m-' + label},${'Hi from ' + label},now()-make_interval(mins => ${ago}),now()-make_interval(mins => ${ago}),'skipped')`
  }
  await person('noa', 5)
  await person('omer', 9)
  await sql`insert into mychats.rules(channel,account,name,trigger,media,keywords,exclusions,mode,reply,priority,enabled)
    values('instagram','11','Hot springs','comment','25',${['spring']},'{}','phrase','Here you go',50,true)`

  await page.goto(origin)
  await page.locator('[name=email]').fill(email)
  await page.locator('[name=password]').fill('fixture-password')
  await click('Sign in')
  await heading('Automations')

  await t.test('Back returns to the page before, and a reload stays on the page', async () => {
    await click('Inbox')
    await heading('Inbox')
    await click('Activity')
    await heading('Activity')
    await back()
    await heading('Inbox')
    await page.reload()
    await heading('Inbox')
    await back()
    await heading('Automations')
  })

  await t.test('Back closes what is open first, and asks before losing an edit', async () => {
    const dialog = page.getByRole('dialog')
    await page.locator('.autoOpen', { hasText: 'Hot springs' }).click()
    await dialog.waitFor()
    await back()
    await dialog.waitFor({ state: 'detached' })
    await heading('Automations')
    // Closed by hand: its entry is gone too, so the next Back is not a dead press.
    await page.locator('.autoOpen', { hasText: 'Hot springs' }).click()
    await click('Close')
    await dialog.waitFor({ state: 'detached' })
    await click('Inbox')
    await back()
    await heading('Automations')
    await click('Edit')
    await field('Automation name').fill('Renamed')
    answer = false
    await back()
    assert.equal(await field('Automation name').inputValue(), 'Renamed', 'they kept editing')
    // Reloading asks as well.
    asked = []
    await page.evaluate(() => location.reload())
    await page.waitForTimeout(300)
    assert.equal(asked[0]?.[0], 'beforeunload')
    assert.equal(await field('Automation name').inputValue(), 'Renamed')
    answer = true
    await back()
    await dialog.waitFor({ state: 'detached' })
    await heading('Automations')
  })

  await t.test('A new message never swaps the open conversation; replies keep', async () => {
    await click('Inbox')
    const open = page.locator('.thread header strong')
    await page.locator('.thread header strong', { hasText: 'noa' }).waitFor()
    await person('gal', 0)
    await click('Refresh')
    await click('Everyone')
    await page.locator('.contacts button').first().filter({ hasText: 'gal' }).waitFor()
    assert.equal(await open.textContent(), 'noa')
    await field('Your reply').fill('Open on Saturday')
    await page.locator('.contacts button', { hasText: 'omer' }).click()
    assert.equal(await field('Your reply').inputValue(), '')
    await click('Automations')
    await click('Inbox')
    await page.locator('.contacts button', { hasText: 'noa' }).click()
    assert.equal(await field('Your reply').inputValue(), 'Open on Saturday')
  })

  await t.test('Going live says who gets it, and which automation already answers', async () => {
    await sql`insert into mychats.rules(channel,account,name,trigger,media,keywords,exclusions,mode,reply,priority,enabled)
      values('instagram','11','Second list','comment','25',${['spring pool', 'pool']},'{}','phrase','Hello',50,false),
            ('instagram','11','Everything else','comment','',${['pool']},'{}','phrase','Hello',50,false)`
    await click('Automations')
    await click('Refresh')
    answer = false
    const said = async (name) => {
      asked = []
      await page.getByRole('switch', { name: 'Enable ' + name }).click()
      return asked[0][1]
    }
    const twice = await said('Second list')
    assert.match(twice, /with “spring pool”, “pool” on the post you picked will get a real DM/)
    assert.match(twice, /“Hot springs” is live and already answers “spring pool” on this post/)
    const alone = await said('Everything else')
    assert.match(alone, /on every post, new posts too, will get a real DM/)
    assert.doesNotMatch(alone, /already answers/)
  })

  await t.test('Switching the trigger there and back asks for the post again', async () => {
    answer = true
    await page
      .locator('.ruleRow', { hasText: 'Hot springs' })
      .getByRole('button', { name: 'Edit' })
      .click()
    await page.getByRole('navigation', { name: 'Steps' }).getByRole('button').first().click()
    await field('When someone').selectOption('dm')
    await field('When someone').selectOption('comment')
    await page.getByText('Choose a post, or all posts.').waitFor()
    await page.getByRole('navigation', { name: 'Steps' }).getByRole('button').last().click()
    assert.ok(await btn('Publish changes').isDisabled())
    await click('Show the problem')
    await field('Post or Reel').selectOption('')
    await page.getByRole('navigation', { name: 'Steps' }).getByRole('button').last().click()
    // Wider than what is live: it says so before publishing.
    answer = false
    asked = []
    await click('Publish changes')
    assert.match(asked[0][1], /on every post, new posts too/)
    const [row] = await sql`select media from mychats.rules where name='Hot springs'`
    assert.equal(row.media, '25')
    answer = true
  })

  await t.test('Back over saved replies asks before losing an edit', async () => {
    await page.getByRole('navigation', { name: 'Steps' }).getByRole('button').nth(1).click()
    await sql`insert into mychats.saved_replies(body) values('On our way')`
    await click('Saved replies')
    const sheet = page.getByRole('dialog', { name: 'Saved replies', exact: true })
    await sheet.getByRole('button', { name: /^Edit/ }).first().click()
    await sheet.locator('textarea').first().fill('On our way to you')
    answer = false
    asked = []
    await back()
    assert.equal(asked.length, 1)
    assert.equal(await sheet.locator('textarea').first().inputValue(), 'On our way to you')
    answer = true
    await back()
    await sheet.waitFor({ state: 'hidden' })
    await back()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
  })

  await t.test('Back while a request runs leaves the editor open until it is done', async () => {
    await page
      .locator('.ruleRow', { hasText: 'Second list' })
      .getByRole('button', { name: 'Edit' })
      .click()
    let release
    const held = new Promise((r) => (release = r))
    await page.route('**/save', async (r) => (await held, r.fallback()))
    asked = []
    await btn('Save').click()
    await page.goBack()
    await page.waitForTimeout(100)
    assert.ok(await field('Automation name').count(), 'still open')
    assert.equal(asked.length, 0)
    release()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await settle()
    await page.unroute('**/save')
    await heading('Automations')
  })

  await t.test('Erasing the open conversation opens the next one', async () => {
    await click('Inbox')
    const name = page.locator('.thread header strong')
    const first = await name.textContent()
    await click('More')
    await click('Erase this chat')
    await page.waitForFunction((was) => {
      const now = document.querySelector('.thread header strong')?.textContent
      return now && now !== was
    }, first)
    assert.equal(await page.locator('.contacts button', { hasText: first }).count(), 0)
  })

  await t.test('Enter sends once; a reply that is too long stays', async () => {
    let sent = 0
    await page.route('**/manual', (r) => (sent++, r.fallback()))
    await field('Your reply').fill('א'.repeat(600))
    await field('Your reply').press('Enter')
    assert.equal(sent, 0)
    await field('Your reply').fill('Yes, open')
    await field('Your reply').press('Shift+Enter')
    assert.equal(sent, 0)
    await field('Your reply').press('Enter')
    await settle()
    await page.waitForFunction(() => !document.querySelector('.thread textarea')?.value)
    assert.equal(sent, 1)
  })

  await t.test('On a phone: the list, then one chat over the whole screen', async () => {
    await person('dana', 2)
    // Older messages the page doesn't hold come above: the newest stays in view.
    await sql`insert into mychats.events(thread,kind,external,body,occurred,created,status)
      select t.id,'dm','old-'||i,'Old message '||i,now()-interval '1 day',now()-interval '1 day'-make_interval(mins=>i),'skipped'
      from mychats.threads t, generate_series(1,60) i where t.label='dana'`
    await click('Automations')
    await page.setViewportSize({ width: 390, height: 844 })
    await click('Inbox')
    const chat = page.locator('.thread')
    assert.equal(await chat.count(), 0, 'nothing opens by itself')
    const row = page.locator('.contacts button', { hasText: 'dana' })
    await row.click()
    await chat.getByText('Hi from dana').waitFor()
    assert.deepEqual(
      await chat.evaluate((e) => [e.getBoundingClientRect().top, e.getBoundingClientRect().height]),
      [0, 844],
    )
    await chat.getByText('Old message 60', { exact: true }).waitFor()
    const gap = () =>
      page.locator('.history').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight)
    assert.ok((await gap()) < 2, 'opens at the newest message')
    // The page under the chat is out of reach, and focus moves with the chat.
    assert.equal(await page.getByRole('button', { name: 'Automations' }).count(), 0)
    const focused = () => page.evaluate(() => document.activeElement?.textContent ?? '')
    assert.match(await focused(), /Hi from dana/)
    await back()
    await chat.waitFor({ state: 'detached' })
    await heading('Inbox')
    assert.match(await focused(), /^dana/)
    // "No answer needed" takes them off the list, and Undo brings them back.
    await row.click()
    await click('No answer needed')
    await chat.waitFor({ state: 'detached' })
    assert.equal(await row.count(), 0)
    assert.equal(await focused(), 'Inbox')
    await click('Undo')
    await row.waitFor()
    // An answer takes them off too, and opens nothing else.
    await row.click()
    await field('Your reply').fill('Yes')
    await click('Send reply')
    await chat.getByText('Automations won’t answer their messages for 30 minutes.').waitFor()
    await click('Keep off')
    await chat.getByText('Automations are off for this person.').waitFor()
    await click('Turn on')
    await click('Back to inbox')
    assert.equal(await row.count(), 0)
    await click('Everyone')
    await row.getByText('You answered').waitFor()
    await page.setViewportSize({ width: 1440, height: 960 })
  })

  await t.test('Turning an automation off can be undone', async () => {
    await click('Automations')
    const toggle = page.getByRole('switch', { name: 'Enable Hot springs' })
    await toggle.click()
    await page.locator('.ruleRow.off', { hasText: 'Hot springs' }).waitFor()
    await click('Undo')
    await page.locator('.ruleRow:not(.off)', { hasText: 'Hot springs' }).waitFor()
    await click('Inbox')
  })

  await t.test('Back or Forward to a page that can’t load keeps page and address together', async () => {
    await click('Automations')
    await page.route('**/workspace', (r) => r.abort())
    const together = async () => {
      await page.waitForTimeout(700)
      assert.match(page.url(), /#automations$/)
      await heading('Automations')
    }
    await page.goBack()
    await together()
    await page.unroute('**/workspace')
    await back()
    await heading('Inbox')
    await click('Automations')
    await click('Channels')
    await back()
    await heading('Automations')
  })
})
